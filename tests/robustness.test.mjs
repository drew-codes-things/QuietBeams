import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, MOTIONS, clampStep, createScene, stepScene, buildFrame } from '../js/engine.js';
import { PALETTES } from '../js/presets.js';
import { resolveLook, sanitizeSettings, settingsFromPreset } from '../js/settings.js';
import { createRateLimiter } from '../js/ratelimit.js';
import { drawFrame, trailAlpha } from '../js/render.js';
import { buildSeamlessNoise, createAudio } from '../js/audio.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
let failures = 0;

async function check(name, run) {
  try {
    await run();
    results.push(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
}

const partyMaximum = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max };

function recordingContext() {
  const calls = { fillAlphas: [], strokeAlphas: [] };
  const context = {
    globalAlpha: 1,
    set fillStyle(value) {
      calls.fillAlphas.push(Number(/,\s*([\d.e-]+)\)$/.exec(value)[1]));
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      calls.strokeAlphas.push(this.globalAlpha);
    },
  };
  return { context, calls };
}

function depositPerFade(frame, fade) {
  const { context, calls } = recordingContext();
  drawFrame(context, 1280, 720, frame, fade);
  return calls.strokeAlphas.reduce((total, alpha) => total + alpha, 0);
}

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

await check('rate limiter allows one call per gap and counts the first call', () => {
  let clock = 1000;
  const allowed = createRateLimiter(400, () => clock);
  assert.equal(allowed(), true);
  clock += 399;
  assert.equal(allowed(), false);
  clock += 1;
  assert.equal(allowed(), true);
  clock += 10;
  assert.equal(allowed(), false);
});

await check('a held key at 30 ms spacing passes at most 2.5 changes per second', () => {
  let clock = 0;
  const allowed = createRateLimiter(400, () => clock);
  let passed = 0;
  for (let tick = 0; tick < 1000 / 30; tick += 1) {
    clock = tick * 30;
    if (allowed()) passed += 1;
  }
  assert.ok(passed <= 3, `${passed} passed in one second`);
});

await check('a zero elapsed frame deposits and fades nothing', () => {
  const scene = createScene(PALETTES, resolveLook(partyMaximum));
  assert.equal(trailAlpha(0), 0);
  assert.equal(depositPerFade(buildFrame(scene), trailAlpha(0)), 0);
});

await check('beam deposit divided by the fade factor does not depend on frame time', () => {
  const scene = createScene(PALETTES, resolveLook(partyMaximum));
  const frame = buildFrame(scene);
  const reference = depositPerFade(frame, trailAlpha(1 / 60)) / trailAlpha(1 / 60);
  for (const fps of [30, 144, 240]) {
    const fade = trailAlpha(1 / fps);
    const perFade = depositPerFade(frame, fade) / fade;
    assert.ok(Math.abs(perFade / reference - 1) < 0.01, `${fps} fps: ${perFade} against ${reference}`);
  }
});

await check('a full repaint deposits the steady state picture', () => {
  const scene = createScene(PALETTES, resolveLook(partyMaximum));
  const frame = buildFrame(scene);
  const steady = depositPerFade(frame, trailAlpha(1 / 60)) / trailAlpha(1 / 60);
  assert.ok(Math.abs(depositPerFade(frame, 1) / steady - 1) < 0.01);
});

await check('the trail is fed the clamped step, so a 120 ms stall fades like 100 ms', () => {
  assert.equal(clampStep(0.12), clampStep(0.1));
  assert.equal(trailAlpha(clampStep(5)), trailAlpha(0.1));
});

await check('NaN, Infinity and negative elapsed times never reach the scene', () => {
  const look = resolveLook(partyMaximum);
  for (const bad of [NaN, Infinity, -Infinity, -1, undefined]) {
    const scene = createScene(PALETTES, look);
    stepScene(scene, look, bad);
    const frame = buildFrame(scene);
    assert.ok(Number.isFinite(scene.time) && Number.isFinite(scene.hue) && Number.isFinite(scene.pulsePhase), String(bad));
    assert.ok(frame.beams.every((beam) => Number.isFinite(beam.x + beam.y + beam.dx + beam.dy + beam.intensity)), String(bad));
  }
});

await check('colour cycling never exceeds the cap, even at speed 1.5', () => {
  const look = resolveLook({ ...partyMaximum, speed: 1.5 });
  const scene = createScene(PALETTES, look);
  for (let frame = 0; frame < 600; frame += 1) stepScene(scene, look, 1 / 60);
  let travelled = 0;
  for (let frame = 0; frame < 600; frame += 1) {
    const previous = scene.hue;
    stepScene(scene, look, 1 / 60);
    travelled += (scene.hue - previous + 1) % 1;
  }
  assert.ok(travelled / 10 <= LIMITS.hueRate.max + 1e-9, `${travelled / 10} turns per second`);
});

await check('beam count easing does not move a beam along the palette', () => {
  const still = { ...partyMaximum, beams: 3 };
  const look = resolveLook({ ...still, preset: 'autistic' });
  const scene = createScene(PALETTES, look);
  const firstColour = buildFrame(scene).beams[0].color;
  const target = resolveLook({ ...still, preset: 'autistic', beams: 12 });
  for (let frame = 0; frame < 240; frame += 1) {
    stepScene(scene, target, 1 / 60);
    const colour = buildFrame(scene).beams[0].color;
    colour.forEach((channel, index) => assert.ok(Math.abs(channel - firstColour[index]) < 1e-6, `frame ${frame}`));
  }
});

await check('switching motion style never swings a beam more than 2 degrees per frame', () => {
  let worst = 0;
  for (const from of MOTIONS) {
    for (const to of MOTIONS) {
      if (from === to) continue;
      for (const startTime of [0, 3, 7]) {
        const scene = createScene(PALETTES, resolveLook({ ...partyMaximum, motion: from }));
        scene.time = startTime;
        const target = resolveLook({ ...partyMaximum, motion: to });
        let previous = buildFrame(scene).beams;
        for (let frame = 0; frame < 480; frame += 1) {
          stepScene(scene, target, 1 / 60);
          const current = buildFrame(scene).beams;
          for (const beam of current) {
            const before = previous.find((candidate) => candidate.motion === beam.motion && candidate.slot === beam.slot);
            if (!before) continue;
            const turn = Math.abs(Math.atan2(beam.dy, beam.dx) - Math.atan2(before.dy, before.dx));
            worst = Math.max(worst, Math.min(turn, 2 * Math.PI - turn));
          }
          previous = current;
        }
      }
    }
  }
  assert.ok((worst * 180) / Math.PI < 2, `${(worst * 180) / Math.PI} degrees`);
});

await check('motion crossfade keeps total beam brightness equal to the settled value', () => {
  const steady = { ...settingsFromPreset('focus'), beams: 12 };
  const scene = createScene(PALETTES, resolveLook({ ...steady, motion: 'orbit' }));
  const settled = buildFrame(scene).beams.reduce((total, beam) => total + beam.intensity, 0);
  const target = resolveLook({ ...steady, motion: 'fan' });
  for (let frame = 0; frame < 300; frame += 1) {
    stepScene(scene, target, 1 / 60);
    const total = buildFrame(scene).beams.reduce((sum, beam) => sum + beam.intensity, 0);
    assert.ok(Math.abs(total / settled - 1) < 0.05, `frame ${frame}: ${total} against ${settled}`);
  }
});

await check('hostile stored values are rejected field by field', () => {
  const calm = settingsFromPreset('calm');
  const clean = sanitizeSettings({ preset: ['party'], palette: ['vivid'], motion: ['fan'], speed: '1.5', brightness: [0.8], beams: true, sound: 1 });
  assert.equal(clean.preset, calm.preset);
  assert.equal(clean.palette, calm.palette);
  assert.equal(clean.motion, calm.motion);
  assert.equal(clean.speed, calm.speed);
  assert.equal(clean.brightness, calm.brightness);
  assert.equal(clean.beams, calm.beams);
  assert.equal(clean.sound, false);
  assert.deepEqual(sanitizeSettings([1, 2]), sanitizeSettings({}));
  assert.equal(typeof sanitizeSettings({ palette: ['vivid'] }).palette, 'string');
});

await check('the noise loop has no seam: first and last samples are as close as neighbours', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const loop = buildSeamlessNoise(8000, seededRandom(seed));
    let largestStep = 0;
    for (let index = 1; index < loop.length; index += 1) largestStep = Math.max(largestStep, Math.abs(loop[index] - loop[index - 1]));
    const seamJump = Math.abs(loop[0] - loop[loop.length - 1]);
    assert.ok(seamJump <= largestStep, `seed ${seed}: seam ${seamJump} against largest step ${largestStep}`);
    assert.equal(loop.length, 8000 * 4);
  }
});

await check('the crossfaded noise keeps its level', () => {
  const loop = buildSeamlessNoise(8000, seededRandom(9));
  const rms = (from, to) => Math.sqrt(loop.slice(from, to).reduce((total, value) => total + value * value, 0) / (to - from));
  const body = rms(8000, 24000);
  const seam = rms(0, 4000);
  assert.ok(seam / body > 0.5 && seam / body < 1.5, `${seam} against ${body}`);
});

function fakeAudioContext() {
  const log = { gainReads: 0, cancels: 0, targets: [], stops: [] };
  const makeParam = () => ({
    get value() {
      log.gainReads += 1;
      return 0;
    },
    set value(next) {
      log.lastSet = next;
    },
    cancelScheduledValues() {
      log.cancels += 1;
    },
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    setTargetAtTime(value, time, constant) {
      log.targets.push({ value, time, constant });
    },
  });
  const node = () => ({ connect: (next) => next, frequency: makeParam(), detune: makeParam(), gain: makeParam(), start() {}, stop(time) { log.stops.push(time); } });
  class FakeContext {
    constructor() {
      this.currentTime = 10;
      this.state = 'running';
      this.sampleRate = 8000;
      this.destination = {};
    }

    resume() {}

    createGain() {
      return node();
    }

    createBiquadFilter() {
      return { ...node(), type: '' };
    }

    createOscillator() {
      return node();
    }

    createBufferSource() {
      return node();
    }

    createBuffer(channels, length) {
      return { copyToChannel() {}, length };
    }
  }
  return { FakeContext, log };
}

await check('audio fades never read gain.value mid ramp and never cancel the ramp', () => {
  const { FakeContext, log } = fakeAudioContext();
  const context = new FakeContext();
  const audio = createAudio(() => ({ context, master: context.createGain() }));
  audio.play('pad');
  audio.play('noise');
  audio.stop();
  audio.stop();
  assert.equal(log.gainReads, 0);
  assert.equal(log.cancels, 0);
  assert.ok(log.targets.some((target) => target.value === 0), 'no fade to silence was scheduled');
  assert.ok(log.stops.length > 0);
});

await check('asking for the sound that is already playing does not restart it', () => {
  const { FakeContext, log } = fakeAudioContext();
  const context = new FakeContext();
  const audio = createAudio(() => ({ context, master: context.createGain() }));
  audio.play('pad');
  const targetsAfterFirst = log.targets.length;
  audio.play('pad');
  assert.equal(log.targets.length, targetsAfterFirst);
});

function loadServiceWorker(version, { network, cacheNames = [] }) {
  const listeners = {};
  const stores = new Map(cacheNames.map((name) => [name, new Map()]));
  const deleted = [];
  const openCache = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return Promise.resolve({
      addAll: () => Promise.resolve(),
      put: (key, response) => {
        store.set(key, response);
        return Promise.resolve();
      },
      match: (key) => Promise.resolve(store.get(key)),
    });
  };
  const caches = {
    open: openCache,
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name) => {
      deleted.push(name);
      stores.delete(name);
      return Promise.resolve(true);
    },
  };
  const selfObject = { addEventListener: (type, listener) => { listeners[type] = listener; }, location: { origin: 'https://example.test' }, skipWaiting: () => Promise.resolve(), clients: { claim: () => Promise.resolve() } };
  const source = readFileSync(join(root, 'sw.js'), 'utf8').replace(/const RELEASE = '[^']*'/, `const RELEASE = '${version}'`);
  runInNewContext(source, { self: selfObject, caches, fetch: network, URL, Request: class { constructor(url) { this.url = url; } } });
  return { listeners, stores, deleted };
}

function dispatchFetch(worker, url) {
  let answer;
  worker.listeners.fetch({ request: { method: 'GET', url }, respondWith: (promise) => { answer = promise; } });
  return answer;
}

await check('service worker serves the network copy first, so a fix reaches a returning user', async () => {
  const worker = loadServiceWorker('9.9.9', { network: async () => ({ ok: true, body: 'new', clone() { return this; } }) });
  const served = await dispatchFetch(worker, 'https://example.test/js/app.js?x=1');
  assert.equal(served.body, 'new');
  assert.equal(worker.stores.get('quiet-beams-9.9.9').get('https://example.test/js/app.js').body, 'new');
});

await check('service worker falls back to the cache when offline', async () => {
  let online = true;
  const worker = loadServiceWorker('9.9.9', { network: async () => { if (!online) throw new Error('offline'); return { ok: true, body: 'copy', clone() { return this; } }; } });
  await dispatchFetch(worker, 'https://example.test/index.html');
  online = false;
  const served = await dispatchFetch(worker, 'https://example.test/index.html?test=1');
  assert.equal(served.body, 'copy');
  await assert.rejects(dispatchFetch(worker, 'https://example.test/never-cached.js'));
});

await check('service worker ignores other origins and non-GET requests', () => {
  const worker = loadServiceWorker('9.9.9', { network: async () => ({ ok: true, clone() { return this; } }) });
  assert.equal(dispatchFetch(worker, 'https://other.test/x.js'), undefined);
  let answered = false;
  worker.listeners.fetch({ request: { method: 'POST', url: 'https://example.test/x' }, respondWith: () => { answered = true; } });
  assert.equal(answered, false);
});

await check('service worker deletes every older cache on activate and keeps the current one', async () => {
  const worker = loadServiceWorker('2.0.0', { network: async () => ({ ok: true, clone() { return this; } }), cacheNames: ['quiet-beams-v1', 'quiet-beams-1.0.1', 'quiet-beams-2.0.0', 'unrelated-cache'] });
  let finished;
  worker.listeners.activate({ waitUntil: (promise) => { finished = promise; } });
  await finished;
  assert.deepEqual(worker.deleted.sort(), ['quiet-beams-1.0.1', 'quiet-beams-v1']);
});

await check('the service worker cache name changes with the package version', () => {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  assert.match(readFileSync(join(root, 'sw.js'), 'utf8'), new RegExp(`const RELEASE = '${version.replaceAll('.', '\\.')}'`));
  assert.notEqual(version, '1.0.0');
});

console.log(results.join('\n'));
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
