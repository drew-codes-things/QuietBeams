import assert from 'node:assert/strict';
import { CLOCK_NUDGE, LIMITS, MOTIONS, createScene, setScreenAspects, stepScene, buildFrame } from '../js/engine.js';
import { createCrossingLimiter, measureCrossings, lightWidthFor, passLasts, staysWithinPassLimit } from '../js/crossings.js';
import { PALETTES, PRESETS } from '../js/presets.js';
import { resolveLook, settingsFromPreset } from '../js/settings.js';

const WIDE_ASPECT = 16 / 9;
const PORTRAIT_ASPECT = 9 / 16;
const COLUMNS = 64;
const ROWS = 36;
const CELL_OFFSET = 0.37;
const SETTLE_SECONDS = 8;
const MEASURE_SECONDS = 40;
const PASS_LIMIT = 3;
const BEAM_REACH = 2.1;
const MAX_JUMP = 0.4;
const results = [];
let failures = 0;

function check(name, run) {
  try {
    const detail = run();
    results.push(`ok   ${name}${detail ? `  ${detail}` : ''}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
}

function recordPasses(scene, aspect, previous, passes, time, dt) {
  const frame = buildFrame(scene);
  const present = new Set();
  for (const beam of frame.beams) {
    if (beam.intensity < 0.02 * LIMITS.brightness.max) continue;
    const key = `${beam.motion}:${beam.slot}`;
    present.add(key);
    const before = previous.get(key) || new Float32Array(COLUMNS * ROWS).fill(NaN);
    const next = new Float32Array(COLUMNS * ROWS);
    for (let row = 0; row < ROWS; row += 1) {
      for (let column = 0; column < COLUMNS; column += 1) {
        const cell = row * COLUMNS + column;
        const offsetX = ((column + CELL_OFFSET) / COLUMNS) * aspect - beam.x * aspect;
        const offsetY = (row + CELL_OFFSET) / ROWS - beam.y;
        const along = offsetX * beam.dx + offsetY * beam.dy;
        const across = offsetX * beam.dy - offsetY * beam.dx;
        const onBeam = along > 0 && along < BEAM_REACH;
        next[cell] = onBeam ? across : NaN;
        if (onBeam && before[cell] === before[cell] && before[cell] * across < 0 && Math.abs(before[cell]) < MAX_JUMP) {
          passes[cell].push({ time, lasts: passLasts(Math.abs(across - before[cell]) / dt, lightWidthFor(aspect, scene.thickness)) });
        }
      }
    }
    previous.set(key, next);
  }
  for (const key of [...previous.keys()]) if (!present.has(key)) previous.delete(key);
}

function worstWindow(passes) {
  let violatingCells = 0;
  for (const events of passes) {
    const times = Float32Array.from(events, (event) => event.time);
    const lasts = Float32Array.from(events, (event) => event.lasts);
    if (!staysWithinPassLimit(times, lasts, events.length, 1, PASS_LIMIT)) violatingCells += 1;
  }
  return { violatingCells };
}

function measure(settings, { fps = 60, changesAt = null, seconds = MEASURE_SECONDS, aspects = [WIDE_ASPECT], follow = undefined } = {}) {
  let current = settings;
  let look = resolveLook(current);
  const scene = createScene(PALETTES, look);
  setScreenAspects(scene, aspects[0], aspects[1] ?? null);
  const dt = 1 / fps;
  for (let index = 0; index < SETTLE_SECONDS * fps; index += 1) stepScene(scene, { ...look, follow }, dt);
  const grids = aspects.map((aspect) => ({ aspect, previous: new Map(), passes: Array.from({ length: COLUMNS * ROWS }, () => []) }));
  let slowest = 1;
  for (let index = 0; index < seconds * fps; index += 1) {
    const change = changesAt ? changesAt(index * dt) : null;
    if (change) {
      current = change;
      look = resolveLook(current);
    }
    stepScene(scene, { ...look, follow }, dt);
    slowest = Math.min(slowest, scene.limiter.timeScale);
    for (const { aspect, previous, passes } of grids) recordPasses(scene, aspect, previous, passes, index * dt, dt);
  }
  const violatingCells = grids.reduce((total, { passes }) => total + worstWindow(passes).violatingCells, 0);
  return { violatingCells, slowest };
}

function assertCalm(report, label) {
  assert.equal(report.violatingCells, 0, `${label}: ${report.violatingCells} spots saw more than ${PASS_LIMIT} separate beam passes in one second`);
  return `slowest time scale ${report.slowest.toFixed(2)}`;
}

const partyMaximum = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max };

for (const motion of MOTIONS) {
  check(`beam passes, ${motion} at party maximums`, () => assertCalm(measure({ ...partyMaximum, motion }), motion));
}

for (const preset of PRESETS) {
  for (const motion of ['wave', 'fan']) {
    check(`beam passes, ${preset.id} preset with ${motion}`, () => assertCalm(measure({ ...settingsFromPreset(preset.id), motion, speed: LIMITS.speed.max, beams: 12 }), `${preset.id}/${motion}`));
  }
}

for (const fps of [10, 30, 144, 240]) {
  check(`beam passes, wave at party maximums at ${fps} fps`, () => assertCalm(measure({ ...partyMaximum, motion: 'wave' }, { fps, seconds: 25 }), `${fps} fps`));
}

check('moving the Beams slider keeps every existing beam where it is', () => {
  const look = resolveLook({ ...settingsFromPreset('party'), beams: 12 });
  const scene = createScene(PALETTES, look);
  for (let index = 0; index < 600; index += 1) stepScene(scene, look, 1 / 60);
  const before = buildFrame(scene).beams.filter((beam) => beam.slot < 3).map(({ slot, x, y, dx, dy }) => ({ slot, x, y, dx, dy }));
  const fewer = resolveLook({ ...settingsFromPreset('party'), beams: 3 });
  const frozen = { ...scene, time: scene.time };
  const probe = createScene(PALETTES, fewer);
  probe.time = frozen.time;
  probe.hue = scene.hue;
  const after = buildFrame(probe).beams.filter((beam) => beam.slot < 3).map(({ slot, x, y, dx, dy }) => ({ slot, x, y, dx, dy }));
  assert.deepEqual(after, before);
});

check('beam passes, wave at thickness 0.5 at party maximums', () => assertCalm(measure({ ...partyMaximum, motion: 'wave', thickness: 0.5 }), 'thin wave'));

const PORTRAIT_SIZES = { 'phone portrait 360x740': 360 / 740, 'tall 1080x1920': 1080 / 1920, 'tablet portrait 768x1024': 768 / 1024, 'square': 1 };
for (const [name, aspect] of Object.entries(PORTRAIT_SIZES)) {
  for (const motion of MOTIONS) {
    check(`beam passes, ${motion} at party maximums, ${name}`, () => assertCalm(measure({ ...partyMaximum, motion }, { aspects: [aspect] }), `${motion}/${name}`));
  }
}

for (const motion of MOTIONS) {
  check(`beam passes on a wide screen and the 9:16 recording together, ${motion}`, () => assertCalm(measure({ ...partyMaximum, motion }, { aspects: [WIDE_ASPECT, PORTRAIT_ASPECT] }), `${motion}/recording`));
}

const PARALLEL_LINE_COUNT = 2;
const PARALLEL_SPACING = 0.04;
const BEAM_SPEED = 0.15;
const PROBE_FPS = 60;

function parallelLinesMoving(step) {
  return Array.from({ length: PARALLEL_LINE_COUNT }, (_, key) => ({ key, x: 0.1 + key * PARALLEL_SPACING + step * BEAM_SPEED / PROBE_FPS, y: 0.5, dx: 0, dy: 1, weight: 1 }));
}

function wantedScaleAfterApproach(limiter) {
  for (let step = 0; step < 20; step += 1) measureCrossings(limiter, parallelLinesMoving(step), { realDt: 1 / PROBE_FPS, sceneDt: 1 / PROBE_FPS, sceneSecondsPerRealSecond: 1 });
  return limiter.wanted;
}

check('a fresh limiter lets two beams arrive in one second', () => {
  assert.equal(wantedScaleAfterApproach(createCrossingLimiter(PARALLEL_LINE_COUNT)), 1);
});

check('a cautious limiter counts one pass already in the window, so the same two beams slow time', () => {
  const wanted = wantedScaleAfterApproach(createCrossingLimiter(PARALLEL_LINE_COUNT, WIDE_ASPECT, { cautious: true }));
  assert.ok(wanted < 1, `wanted time scale ${wanted}`);
});

check('narrower than full width beams count as narrower passes, thin or very thick', () => {
  assert.ok(lightWidthFor(WIDE_ASPECT, 0.5) < lightWidthFor(WIDE_ASPECT, 1));
  assert.ok(lightWidthFor(WIDE_ASPECT, 1.25) < lightWidthFor(WIDE_ASPECT, 1.5));
  assert.ok(lightWidthFor(WIDE_ASPECT, 2) < lightWidthFor(WIDE_ASPECT, 1.6));
  assert.ok(lightWidthFor(WIDE_ASPECT, 1.6) < lightWidthFor(WIDE_ASPECT, 1.5));
});

const FASTEST_FOLLOW = Object.freeze({ speedBoost: 1 + LIMITS.reactionSpeed.max, nudges: { time: CLOCK_NUDGE.max, hue: CLOCK_NUDGE.max, pulse: CLOCK_NUDGE.max } });
for (const [name, aspect] of [['wide', WIDE_ASPECT], ['phone portrait 360x740', 360 / 740]]) {
  for (const motion of MOTIONS) {
    check(`beam passes while following a host at full speed boost and the fastest clock nudge, ${motion}, ${name}`, () => assertCalm(measure({ ...partyMaximum, motion }, { aspects: [aspect], follow: FASTEST_FOLLOW }), `${motion}/${name}/following`));
  }
}

const drags = {
  'beams 12 to 3 once': { settings: { ...settingsFromPreset('party'), beams: 12 }, changesAt: (time) => (Math.abs(time - 5) < 1e-6 ? { ...settingsFromPreset('party'), beams: 3 } : null) },
  'beams 16 to 1 and back every 1.5 s': { settings: { ...settingsFromPreset('party'), beams: 16 }, changesAt: (time) => (Math.abs((time / 1.5) - Math.round(time / 1.5)) < 1e-3 ? { ...settingsFromPreset('party'), beams: Math.round(time / 1.5) % 2 ? 1 : 16 } : null) },
  'party and calm clicked every 100 ms': { settings: settingsFromPreset('party'), changesAt: (time) => (Math.abs((time / 0.1) - Math.round(time / 0.1)) < 1e-3 ? settingsFromPreset(Math.round(time / 0.1) % 2 ? 'calm' : 'party') : null) },
};
for (const [name, { settings, changesAt }] of Object.entries(drags)) {
  for (const motion of ['fan', 'wave']) {
    check(`beam passes while ${name}, ${motion}`, () => assertCalm(measure({ ...settings, motion }, { changesAt: changesAt && ((time) => { const next = changesAt(time); return next ? { ...next, motion } : null; }), seconds: 25 }), `${name}/${motion}`));
  }
}

console.log(results.join('\n'));
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
