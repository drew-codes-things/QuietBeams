import assert from 'node:assert/strict';
import { LIMITS, MOTIONS, createScene, paletteColor, srgbToLinear, stepScene, buildFrame, estimateLuminance } from '../js/engine.js';
import { PALETTES, PRESETS } from '../js/presets.js';
import { resolveLook, sanitizeSettings, settingsFromPreset, loadSettings, saveSettings, STORAGE_KEY } from '../js/settings.js';
import { WCAG_LUMINANCE_STEP, MAX_FLASHES_PER_SECOND, worstFlashesPerSecond, largestStep, findSwings } from './flashcounter.mjs';

const FRAMES_PER_SECOND = 60;
const SETTLE_SECONDS = 10;
const MEASURE_SECONDS = 40;
const STRICT_STEP = 0.0005;
const STRICT_MAX_FLASHES = 2;
const MAX_LINEAR_RED_SHARE = 0.7;
const WARMTH_STEPS = 20;
const PALETTE_STEPS = 200;
const results = [];
let failures = 0;

function check(name, run) {
  try {
    run();
    results.push(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
}

function simulate(settings, seconds = MEASURE_SECONDS) {
  const look = resolveLook(settings);
  const scene = createScene(PALETTES, look);
  const dt = 1 / FRAMES_PER_SECOND;
  for (let index = 0; index < SETTLE_SECONDS * FRAMES_PER_SECOND; index += 1) stepScene(scene, look, dt);
  const series = [];
  for (let index = 0; index < seconds * FRAMES_PER_SECOND; index += 1) {
    stepScene(scene, look, dt);
    series.push(estimateLuminance(buildFrame(scene)));
  }
  return series;
}

function assertSafe(series, label) {
  const wcag = worstFlashesPerSecond(series, FRAMES_PER_SECOND, WCAG_LUMINANCE_STEP);
  assert.ok(wcag <= MAX_FLASHES_PER_SECOND, `${label}: ${wcag} flashes per second at the WCAG step`);
  const strict = worstFlashesPerSecond(series, FRAMES_PER_SECOND, STRICT_STEP);
  assert.ok(strict <= STRICT_MAX_FLASHES, `${label}: ${strict} flashes per second at the strict step`);
  assert.ok(largestStep(series) < WCAG_LUMINANCE_STEP, `${label}: luminance range ${largestStep(series)} reaches the WCAG step`);
}

check('counter detects a 5 Hz square wave as unsafe (sanity)', () => {
  const series = Array.from({ length: 120 }, (_, index) => (Math.floor(index / 6) % 2 === 0 ? 0 : 0.5));
  assert.ok(worstFlashesPerSecond(series, FRAMES_PER_SECOND, WCAG_LUMINANCE_STEP) > MAX_FLASHES_PER_SECOND);
  assert.ok(findSwings(series, FRAMES_PER_SECOND, WCAG_LUMINANCE_STEP).length > 10);
});

check('counter accepts a steady signal', () => {
  const series = new Array(120).fill(0.2);
  assert.equal(worstFlashesPerSecond(series, FRAMES_PER_SECOND, WCAG_LUMINANCE_STEP), 0);
});

const speedExtremes = [LIMITS.speed.min, LIMITS.speed.max];
const brightnessExtremes = [LIMITS.brightness.min, LIMITS.brightness.max];
const beamExtremes = [LIMITS.beams.min, LIMITS.beams.max];

for (const preset of PRESETS) {
  for (const speed of speedExtremes) {
    for (const brightness of brightnessExtremes) {
      for (const beams of beamExtremes) {
        const settings = { ...settingsFromPreset(preset.id), speed, brightness, beams };
        check(`${preset.id} speed ${speed} brightness ${brightness} beams ${beams}`, () => {
          assertSafe(simulate(settings), preset.id);
        });
      }
    }
  }
}

for (const motion of MOTIONS) {
  for (const palette of Object.keys(PALETTES)) {
    const settings = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, motion, palette };
    check(`party at maximum with motion ${motion} and palette ${palette}`, () => {
      assertSafe(simulate(settings, 20), `${motion}/${palette}`);
    });
  }
}

check('cycling through every preset every 2 seconds stays under the limit', () => {
  const scene = createScene(PALETTES, resolveLook(settingsFromPreset('calm')));
  const dt = 1 / FRAMES_PER_SECOND;
  const series = [];
  for (let round = 0; round < 6; round += 1) {
    for (const preset of PRESETS) {
      const look = resolveLook(settingsFromPreset(preset.id));
      for (let index = 0; index < 2 * FRAMES_PER_SECOND; index += 1) {
        stepScene(scene, look, dt);
        series.push(estimateLuminance(buildFrame(scene)));
      }
    }
  }
  assertSafe(series, 'preset cycling');
});

check('a single huge frame time step cannot jump the scene', () => {
  const look = resolveLook(settingsFromPreset('party'));
  const scene = createScene(PALETTES, look);
  const before = estimateLuminance(buildFrame(scene));
  stepScene(scene, look, 30);
  const after = estimateLuminance(buildFrame(scene));
  assert.ok(Math.abs(after - before) < WCAG_LUMINANCE_STEP);
});

check('every preset sits inside the slider ranges and pulse caps', () => {
  for (const preset of PRESETS) {
    assert.ok(preset.speed >= LIMITS.speed.min && preset.speed <= LIMITS.speed.max, preset.id);
    assert.ok(preset.brightness >= LIMITS.brightness.min && preset.brightness <= LIMITS.brightness.max, preset.id);
    assert.ok(preset.beams >= LIMITS.beams.min && preset.beams <= LIMITS.beams.max, preset.id);
    assert.ok(preset.pulseHz * LIMITS.speed.max >= 0 && Math.min(preset.pulseHz * LIMITS.speed.max, LIMITS.pulseHz.max) <= MAX_FLASHES_PER_SECOND / 2, preset.id);
    assert.ok(preset.pulseDepth <= LIMITS.pulseDepth.max, preset.id);
    assert.ok(preset.hueRate <= LIMITS.hueRate.max, preset.id);
    assert.ok(Object.hasOwn(PALETTES, preset.palette), preset.id);
    assert.ok(MOTIONS.includes(preset.motion), preset.id);
  }
});

check('no palette contains saturated red', () => {
  for (const [id, stops] of Object.entries(PALETTES)) {
    for (const [red, green, blue] of stops) {
      const saturatedRed = red > 200 && green < 60 && blue < 60;
      assert.ok(!saturatedRed, `${id} has ${red},${green},${blue}`);
    }
  }
});

check('red stays under its share of the light in linear light at every warmth and palette position', () => {
  const look = resolveLook(settingsFromPreset('party'));
  for (const id of Object.keys(PALETTES)) {
    const scene = createScene(PALETTES, { ...look, palette: id });
    for (let step = 0; step <= WARMTH_STEPS; step += 1) {
      scene.warmth = -1 + (2 * step) / WARMTH_STEPS;
      for (let position = 0; position < PALETTE_STEPS; position += 1) {
        const [red, green, blue] = paletteColor(scene, position / PALETTE_STEPS).map(srgbToLinear);
        const share = red / (red + green + blue);
        assert.ok(share <= MAX_LINEAR_RED_SHARE + 1e-9, `${id} warmth ${scene.warmth.toFixed(1)} position ${position / PALETTE_STEPS} has a linear red share of ${share.toFixed(3)}`);
      }
    }
  }
});

check('sanitizeSettings clamps hostile input into range', () => {
  const clean = sanitizeSettings({ preset: 'nope', speed: 999, brightness: -5, beams: 1e9, palette: '__proto__', motion: 'strobe', sound: 'yes' });
  assert.equal(clean.speed, LIMITS.speed.max);
  assert.equal(clean.brightness, LIMITS.brightness.min);
  assert.equal(clean.beams, LIMITS.beams.max);
  assert.ok(Object.hasOwn(PALETTES, clean.palette));
  assert.ok(MOTIONS.includes(clean.motion));
  assert.equal(clean.sound, false);
  assert.deepEqual(sanitizeSettings(null), sanitizeSettings({}));
  assert.equal(sanitizeSettings({ speed: 'abc' }).speed, settingsFromPreset('calm').speed);
});

check('storage failures never throw', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(loadSettings(broken), null);
  assert.equal(saveSettings(settingsFromPreset('calm'), broken), false);
  const memory = new Map();
  const working = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  assert.equal(saveSettings(settingsFromPreset('adhd'), working), true);
  assert.equal(loadSettings(working).preset, 'adhd');
  memory.set(STORAGE_KEY, '{not json');
  assert.equal(loadSettings(working), null);
});

console.log(results.join('\n'));
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
