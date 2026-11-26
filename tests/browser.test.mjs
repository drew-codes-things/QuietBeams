import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMITS } from '../js/engine.js';
import { PRESETS } from '../js/presets.js';
import { settingsFromPreset } from '../js/settings.js';
import { WCAG_LUMINANCE_STEP, MAX_FLASHES_PER_SECOND, worstFlashesPerSecond, largestStep } from './flashcounter.mjs';
import { withTimeout, CHECK_TIMEOUT_MS, makeScratchDirectory, killProcessGroup, HIDE_START_SCREEN } from './chrome.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shotsDirectory = join(root, 'shots');
const WEB_PORT = 8765;
const DEBUG_PORT = 9333;
const SAMPLE_FPS = 30;
const RUN_SECONDS = 20;
const STRICT_STEP = 0.005;
const STRICT_MAX_FLASHES = 2;
const DESKTOP = { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false };
const PRESET_KEY_SETTLE_MS = 300;
const HELD_KEY_PRESSES = 30;
const HELD_KEY_INTERVAL_MS = 33;
const PANEL_SETTLE_MS = 450;
const PANEL_MIN_GAP_MS = 390;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };

const children = [];
const spawnQuiet = (command, args) => {
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  children.push(child);
  return child;
};

async function waitForHttp(url) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      await sleep(100);
    }
  }
  throw new Error(`no response from ${url}`);
}

async function connect() {
  const targets = await (await waitForHttp(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const problems = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') {
      problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(message.params.args.map((arg) => arg.value).join(' '));
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return { send, problems, socket };
}

const results = [];
let failures = 0;
async function check(name, run) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try {
    const detail = await withTimeout(Promise.resolve().then(run), CHECK_TIMEOUT_MS, name);
    results.push(`ok   ${name}${detail ? `  ${detail}` : ''}`);
    console.log(results[results.length - 1]);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
    console.log(results[results.length - 1]);
  }
}

async function main() {
  mkdirSync(shotsDirectory, { recursive: true });
  spawnQuiet('python3', ['-m', 'http.server', String(WEB_PORT), '--bind', '127.0.0.1', '--directory', root]);
  const profile = makeScratchDirectory('quiet-beams-chrome-');
  spawnQuiet('google-chrome', [
    '--headless=new', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
  ]);
  await waitForHttp(`http://127.0.0.1:${WEB_PORT}/index.html`);
  const { send, problems, socket } = await connect();
  await send('Runtime.enable');
  await send('Page.enable');

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const open = async (viewport, query = '?test=1') => {
    await send('Emulation.setDeviceMetricsOverride', viewport);
    await send('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/index.html${query}` });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await sleep(100);
      if (!(await evaluate('Boolean(globalThis.quietBeamsTest)').catch(() => false))) continue;
      await evaluate(HIDE_START_SCREEN);
      return;
    }
    throw new Error('test hook never appeared');
  };
  const shoot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shotsDirectory, name), Buffer.from(data, 'base64'));
  };
  const measure = async (settings) => {
    const series = await evaluate(`(() => { quietBeamsTest.prepare(${JSON.stringify(settings)}); return quietBeamsTest.run(${RUN_SECONDS}, ${SAMPLE_FPS}); })()`);
    return series;
  };
  const assertSafe = (series, label) => {
    const wcag = worstFlashesPerSecond(series, SAMPLE_FPS, WCAG_LUMINANCE_STEP);
    const strict = worstFlashesPerSecond(series, SAMPLE_FPS, STRICT_STEP);
    assert.ok(wcag <= MAX_FLASHES_PER_SECOND, `${label}: ${wcag} flashes per second at the WCAG step`);
    assert.ok(strict <= STRICT_MAX_FLASHES, `${label}: ${strict} flashes per second at step ${STRICT_STEP}`);
    return `range ${largestStep(series).toFixed(4)}, flashes/s ${wcag} (WCAG step) ${strict} (step ${STRICT_STEP})`;
  };

  await open(DESKTOP);

  for (const preset of PRESETS) {
    await check(`real canvas pixels, ${preset.id} defaults`, async () => {
      const series = await measure(settingsFromPreset(preset.id));
      await shoot(`${preset.id}.png`);
      return assertSafe(series, preset.id);
    });
  }

  for (const preset of PRESETS) {
    await check(`real canvas pixels, ${preset.id} at slider extremes`, async () => {
      const settings = { ...settingsFromPreset(preset.id), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max };
      return assertSafe(await measure(settings), preset.id);
    });
  }

  for (const motion of ['sweep', 'fan', 'orbit', 'drift', 'wave']) {
    await check(`real canvas pixels, party ${motion} across palettes at extremes`, async () => {
      let worst = '';
      for (const palette of ['cool', 'vivid', 'warm', 'aurora']) {
        const settings = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, motion, palette };
        const series = await evaluate(`(() => { quietBeamsTest.prepare(${JSON.stringify(settings)}); return quietBeamsTest.run(10, ${SAMPLE_FPS}); })()`);
        worst = assertSafe(series, `${motion}/${palette}`);
      }
      return worst;
    });
  }

  await check('adjust panel opens and screenshot taken', async () => {
    await evaluate("document.getElementById('adjust-toggle').click()");
    assert.equal(await evaluate("document.getElementById('adjust').hidden"), false);
    assert.equal(await evaluate("document.getElementById('adjust-toggle').getAttribute('aria-expanded')"), 'true');
    await measure(settingsFromPreset('autistic'));
    await shoot('adjust-open.png');
  });

  await check('every button and control has an accessible name', async () => {
    const unnamed = await evaluate(`[...document.querySelectorAll('button, input, select')].filter((el) => !(el.getAttribute('aria-label') || el.labels?.length || el.textContent.trim())).map((el) => el.id || el.outerHTML)`);
    assert.deepEqual(unnamed, []);
  });

  await check('keyboard shortcuts switch preset and toggle pause', async () => {
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }))");
    assert.equal(await evaluate("document.querySelector('#presets [aria-pressed=true]').dataset.preset"), 'adhd');
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))");
    assert.ok(['Play', 'Pause'].includes(await evaluate("document.getElementById('play-pause').textContent")));
  });

  await check('settings are remembered after reload', async () => {
    await sleep(PRESET_KEY_SETTLE_MS);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }))");
    await open(DESKTOP);
    assert.equal(await evaluate("document.querySelector('#presets [aria-pressed=true]').dataset.preset"), 'focus');
  });

  await check('sound is off after reload even if it was on', async () => {
    assert.equal(await evaluate("document.getElementById('sound').checked"), false);
  });

  await check('service worker caches the app for offline use', async () => {
    await evaluate('navigator.serviceWorker.ready.then(() => true)');
    const cached = await evaluate("caches.keys().then(async (names) => (await Promise.all(names.map((name) => caches.open(name).then((cache) => cache.keys())))).flat().length)");
    assert.ok(cached >= 10, `only ${cached} cached entries`);
  });

  await check('prefers-reduced-motion starts paused on the Calm preset', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await evaluate('localStorage.clear()');
    await open(DESKTOP);
    assert.equal(await evaluate("document.getElementById('play-pause').textContent"), 'Play');
    assert.equal(await evaluate("document.querySelector('#presets [aria-pressed=true]').dataset.preset"), 'calm');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  });

  await check('phone viewport has no horizontal scroll and screenshot taken', async () => {
    await evaluate('localStorage.clear()');
    await open(PHONE);
    await measure(settingsFromPreset('autistic'));
    const overflow = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    assert.equal(overflow, 0);
    await shoot('phone.png');
  });

  const keyDown = (key, code, windowsVirtualKeyCode, autoRepeat) => send('Input.dispatchKeyEvent', {
    type: 'keyDown', key, code, windowsVirtualKeyCode, text: key.length === 1 ? key : undefined, autoRepeat,
  });
  const holdKey = async (key, code, windowsVirtualKeyCode, presses = HELD_KEY_PRESSES) => {
    for (let press = 0; press < presses; press += 1) {
      await keyDown(key, code, windowsVirtualKeyCode, press > 0);
      await sleep(HELD_KEY_INTERVAL_MS);
    }
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };
  const tapKey = async (key, code, windowsVirtualKeyCode, presses, intervalMs) => {
    for (let press = 0; press < presses; press += 1) {
      await keyDown(key, code, windowsVirtualKeyCode, false);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
      await sleep(intervalMs);
    }
  };
  const watchPanel = () => evaluate(`globalThis.panelChanges = []; new MutationObserver(() => panelChanges.push(performance.now())).observe(document.getElementById('controls'), { attributes: true, attributeFilter: ['hidden'] }); true`);
  const smallestGap = (times) => Math.min(Infinity, ...times.slice(1).map((time, index) => time - times[index]));

  for (const motionPreference of ['no-preference', 'reduce']) {
    await check(`holding H hides the controls once, and tapping H is limited to one change per 400 ms (${motionPreference})`, async () => {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motionPreference }] });
      await open(DESKTOP);
      await watchPanel();
      await holdKey('h', 'KeyH', 72);
      await sleep(PANEL_SETTLE_MS);
      const heldChanges = await evaluate('panelChanges.length');
      assert.equal(heldChanges, 1, `${heldChanges} panel changes while H was held`);
      await open(DESKTOP);
      await watchPanel();
      await tapKey('h', 'KeyH', 72, 30, 40);
      const times = await evaluate('panelChanges');
      assert.ok(times.length >= 2, `only ${times.length} panel changes from the taps`);
      assert.ok(smallestGap(times) >= PANEL_MIN_GAP_MS, `two panel changes only ${smallestGap(times).toFixed(0)} ms apart`);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      return `held ${heldChanges}, taps ${times.length} changes, smallest gap ${smallestGap(times).toFixed(0)} ms`;
    });
  }

  await check('holding F asks for fullscreen once, and a rejected exit is handled', async () => {
    await open(DESKTOP);
    await evaluate("globalThis.fullscreenCalls = 0; HTMLElement.prototype.requestFullscreen = function () { fullscreenCalls += 1; return Promise.resolve(); }; true");
    await holdKey('f', 'KeyF', 70);
    const held = await evaluate('fullscreenCalls');
    assert.equal(held, 1, `${held} fullscreen requests while F was held`);
    await sleep(PANEL_SETTLE_MS);
    const tapStarted = Date.now();
    await tapKey('f', 'KeyF', 70, 20, 40);
    const tapElapsedMs = Date.now() - tapStarted;
    const tapped = await evaluate('fullscreenCalls');
    assert.ok(tapped <= 1 + Math.ceil(tapElapsedMs / PANEL_MIN_GAP_MS), `${tapped} requests from 20 taps in ${tapElapsedMs} ms`);
    await open(DESKTOP);
    await evaluate("globalThis.unhandled = 0; addEventListener('unhandledrejection', () => { unhandled += 1; }); Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => document.body }); document.exitFullscreen = () => Promise.reject(new Error('refused')); true");
    await tapKey('f', 'KeyF', 70, 1, 300);
    assert.equal(await evaluate('unhandled'), 0);
    return `held ${held}, tapped ${tapped}`;
  });

  await check('holding a digit or M acts once', async () => {
    await open(DESKTOP);
    await evaluate("globalThis.saves = 0; const original = Storage.prototype.setItem; Storage.prototype.setItem = function (...args) { saves += 1; return original.apply(this, args); }; true");
    await holdKey('2', 'Digit2', 50);
    assert.equal(await evaluate('saves'), 1);
    const before = await evaluate("document.getElementById('sound').checked");
    await holdKey('m', 'KeyM', 77);
    assert.notEqual(await evaluate("document.getElementById('sound').checked"), before);
    await evaluate("document.getElementById('sound').checked && document.getElementById('sound').click(); true");
  });

  await check('the frame loop survives an exception in one frame', async () => {
    await open(DESKTOP);
    await evaluate("quietBeamsTest.prepare(JSON.parse(localStorage.getItem('quiet-beams.settings.v1') || '{}')); true");
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); true");
    await evaluate(`(() => { const prototype = CanvasRenderingContext2D.prototype; const original = prototype.fillRect; let thrown = false; globalThis.fills = 0; prototype.fillRect = function (...args) { fills += 1; if (!thrown && fills === 5) { thrown = true; throw new Error('injected frame failure'); } return original.apply(this, args); }; return true; })()`);
    await sleep(800);
    const fills = await evaluate('fills');
    assert.ok(fills > 20, `only ${fills} frames were drawn after the failure`);
    const expected = problems.filter((problem) => /injected frame failure|Frame failed/.test(problem));
    assert.ok(expected.length >= 1, 'the failure was not logged');
    problems.splice(0, problems.length, ...problems.filter((problem) => !expected.includes(problem)));
    return `${fills} frames after the failure`;
  });

  await check('a hostile stored palette does not brick the app', async () => {
    await open(DESKTOP);
    try {
      await evaluate(`localStorage.setItem('quiet-beams.settings.v1', '{"preset":"party","palette":["vivid"],"motion":["fan"],"speed":"1.5"}')`);
      await open(DESKTOP);
      assert.equal(await evaluate("document.querySelectorAll('#presets button').length"), PRESETS.length);
      const label = await evaluate("document.getElementById('play-pause').textContent");
      await evaluate("document.getElementById('play-pause').click()");
      assert.notEqual(await evaluate("document.getElementById('play-pause').textContent"), label);
    } finally {
      await evaluate('localStorage.clear()');
    }
  });

  await check('pausing fades the sound out and resuming brings it back', async () => {
    await open(DESKTOP);
    await evaluate("globalThis.fadeTargets = []; const original = AudioParam.prototype.setTargetAtTime; AudioParam.prototype.setTargetAtTime = function (value, time, constant) { fadeTargets.push(value); return original.call(this, value, time, constant); }; true");
    await evaluate("document.getElementById('sound').click(); true");
    await sleep(100);
    assert.ok((await evaluate('fadeTargets')).some((value) => value > 0), 'the sound never faded in');
    await evaluate('fadeTargets.length = 0; true');
    await tapKey(' ', 'Space', 32, 1, 0);
    assert.ok((await evaluate('fadeTargets')).includes(0), 'pausing did not fade the sound out');
    await evaluate('fadeTargets.length = 0; true');
    await sleep(PANEL_MIN_GAP_MS + 100);
    await tapKey(' ', 'Space', 32, 1, 0);
    assert.ok((await evaluate('fadeTargets')).some((value) => value > 0), 'resuming did not bring the sound back');
    await evaluate("document.getElementById('sound').click(); true");
  });

  await check('no console errors or exceptions in the page', async () => {
    assert.deepEqual(problems, []);
  });

  socket.close();
  console.log(`\n${results.length - failures} passed, ${failures} failed`);
}

main()
  .catch((error) => {
    failures += 1;
    console.error(error);
  })
  .finally(() => {
    children.forEach((child) => killProcessGroup(child, 'SIGKILL'));
    process.exit(failures === 0 ? 0 : 1);
  });
