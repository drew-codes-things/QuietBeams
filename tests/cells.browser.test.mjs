import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, MOTIONS, STYLES } from '../js/engine.js';
import { PRESETS } from '../js/presets.js';
import { settingsFromPreset } from '../js/settings.js';
import { DESKTOP, launchChrome, withTimeout, CHECK_TIMEOUT_MS } from './chrome.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_PORT = 8771;
const DEBUG_PORT = 9341;
const WIDE = { width: 2560, height: 1440, deviceScaleFactor: 1, mobile: false };
const SECONDS = 14;
const FLASH_LIMIT = 3;
const STRICT_STEP = 0.05;
const WORST_SWEEP_PHASE_SECONDS = 14;
const THIN_WAVE_SECONDS = 20;
const THIN_WAVE_CELL_SIZES = [10, 8];
const LATE_WAVE_SKIP_SECONDS = 20;
const LATER_WAVE_SKIP_SECONDS = 60;
const SLIDER_JUMP_SECONDS = 1.5;
const FULL_HD = { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false };
const LATE_WAVE_CELL_SIZES = [8];
const PORTRAIT_VIEWPORTS = [[360, 740], [390, 844], [540, 960], [768, 1024], [1080, 1920]].map(([width, height]) => ({ width, height, deviceScaleFactor: 1, mobile: false }));

const KICKS_AND_NOISE = `(t) => ({
  bass: Math.floor(t * 4) % 2,
  level: 0.9,
  treble: Math.abs(Math.sin(t * 37)),
  spectrum: Float32Array.from({ length: 128 }, (_, index) => Math.abs(Math.sin(t * 31 + index * 1.7))),
})`;

const everyHundredMilliseconds = (alternatives) => `(t) => {
  const tick = Math.round(t * 10);
  return Math.abs(t * 10 - tick) < 1e-6 ? ${JSON.stringify(alternatives)}[tick % ${alternatives.length}] : null;
}`;

const partyMaximum = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max };
const scenarios = [];
const add = (name, settings, options = {}) => scenarios.push({ name, settings, fps: 60, seconds: SECONDS, ...options });

for (const motion of MOTIONS) add(`${motion} at party maximums`, { ...partyMaximum, motion });
for (const preset of PRESETS) add(`${preset.id} preset with wave at maximum speed`, { ...settingsFromPreset(preset.id), motion: 'wave', speed: LIMITS.speed.max });
for (const fps of [10, 240]) add(`wave at party maximums, ${fps} fps`, { ...partyMaximum, motion: 'wave' }, { fps });
for (const preset of PRESETS) for (const style of STYLES) add(`${preset.id} preset, ${style}, kicks and noise`, { ...settingsFromPreset(preset.id), style }, { features: KICKS_AND_NOISE });
add('show at party maximums, reaction 1, kicks and noise', { ...partyMaximum, style: 'show', reaction: LIMITS.reaction.max }, { features: KICKS_AND_NOISE });
add('strobe at maximum with Laser show at party maximums, reaction 1, kicks and noise', { ...partyMaximum, style: 'show', reaction: LIMITS.reaction.max, strobe: 1 }, { features: KICKS_AND_NOISE });
const followedMusic = { ...partyMaximum, style: 'lasers', reaction: LIMITS.reaction.max };
const followedChanges = [{ ...followedMusic, motion: 'orbit', palette: 'aurora' }, { ...followedMusic, motion: 'drift', palette: 'warm' }];
add('follow the music at party maximums, a new motion and palette every 20 s, kicks and noise', followedMusic, {
  features: KICKS_AND_NOISE,
  seconds: 45,
  changes: `(t) => (Math.abs(t - 10) < 1e-6 ? ${JSON.stringify(followedChanges[0])} : Math.abs(t - 30) < 1e-6 ? ${JSON.stringify(followedChanges[1])} : null)`,
});
add('ring bars mirrored, 16 bars, smoothing 0', { ...partyMaximum, style: 'rings', ringShape: 'wide', ringBars: 16, ringSmoothing: 0 }, { features: KICKS_AND_NOISE });
add('ring bars mirrored, 16 bars, smoothing 0, 2560x1440', { ...partyMaximum, style: 'rings', ringShape: 'wide', ringBars: 16, ringSmoothing: 0 }, { features: KICKS_AND_NOISE, viewport: WIDE, seconds: 8 });
add('beams slider 12 to 3 once', { ...settingsFromPreset('party'), beams: 12, motion: 'fan' }, { changes: `(t) => (Math.abs(t - 5) < 1e-6 ? ${JSON.stringify({ ...settingsFromPreset('party'), beams: 3, motion: 'fan' })} : null)` });
add('beams slider 16 to 1 and back', { ...settingsFromPreset('party'), beams: 16, motion: 'fan' }, {
  changes: `(t) => (Math.abs(t / 1.5 - Math.round(t / 1.5)) < 1e-3 ? ({ ...${JSON.stringify(settingsFromPreset('party'))}, motion: 'fan', beams: Math.round(t / 1.5) % 2 ? 1 : 16 }) : null)`,
});
add('party and calm clicked every 100 ms', settingsFromPreset('party'), { changes: everyHundredMilliseconds([settingsFromPreset('calm'), settingsFromPreset('party')]) });

for (const viewport of PORTRAIT_VIEWPORTS) {
  add(`sweep at party maximums, ${viewport.width}x${viewport.height}, worst phase`, { ...partyMaximum, motion: 'sweep' }, { viewport, skipSeconds: WORST_SWEEP_PHASE_SECONDS, seconds: 16 });
}

const thinWave = { ...partyMaximum, motion: 'wave', thickness: 0.5 };
const thinWaveOptions = { seconds: THIN_WAVE_SECONDS, cellSizes: THIN_WAVE_CELL_SIZES };
add('wave at thickness 0.5, recording 9:16 from 1280x720, no countdown', thinWave, { ...thinWaveOptions, record: 'vertical' });
add('wave at thickness 0.5 on a 2560x1080 stage', thinWave, { ...thinWaveOptions, viewport: { width: 2560, height: 1080, deviceScaleFactor: 1, mobile: false } });
add('wave at thickness 0.5, recording 16:9 from 390x844, no countdown', thinWave, { ...thinWaveOptions, record: 'wide', viewport: PORTRAIT_VIEWPORTS[1] });
add('wave at thickness 0.5 on a 1920x1080 stage', thinWave, { ...thinWaveOptions, viewport: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false } });

for (const thickness of [0.9, 1, 1.2]) {
  add(`wave at thickness ${thickness}, recording 9:16 from 1280x720, 20 to 40 s`, { ...partyMaximum, motion: 'wave', thickness }, { record: 'vertical', skipSeconds: LATE_WAVE_SKIP_SECONDS, seconds: THIN_WAVE_SECONDS, cellSizes: LATE_WAVE_CELL_SIZES });
}

for (const thickness of [1.2, 1.3]) {
  add(`wave at thickness ${thickness}, recording 9:16 from 1280x720, 60 to 80 s`, { ...partyMaximum, motion: 'wave', thickness }, { record: 'vertical', skipSeconds: LATER_WAVE_SKIP_SECONDS, seconds: THIN_WAVE_SECONDS, cellSizes: LATE_WAVE_CELL_SIZES });
}

const jumpingThickness = { ...partyMaximum, motion: 'wave', thickness: 1.2 };
add('wave at thickness jumping between 1.2 and 1.3 every 1.5 s, recording 9:16 from 1280x720', jumpingThickness, {
  record: 'vertical',
  skipSeconds: LATE_WAVE_SKIP_SECONDS,
  seconds: THIN_WAVE_SECONDS,
  cellSizes: LATE_WAVE_CELL_SIZES,
  changes: `(t) => (Math.abs(t / ${SLIDER_JUMP_SECONDS} - Math.round(t / ${SLIDER_JUMP_SECONDS})) < 1e-3 ? ({ ...${JSON.stringify(jumpingThickness)}, thickness: Math.round(t / ${SLIDER_JUMP_SECONDS}) % 2 ? 1.3 : 1.2 }) : null)`,
});

for (const thickness of [1.6, 2]) {
  for (const skipSeconds of [0, LATER_WAVE_SKIP_SECONDS]) {
    add(`wave at thickness ${thickness} on a 1920x1080 stage, ${skipSeconds} to ${skipSeconds + THIN_WAVE_SECONDS} s`, { ...partyMaximum, motion: 'wave', thickness }, { viewport: FULL_HD, skipSeconds, seconds: THIN_WAVE_SECONDS, cellSizes: LATE_WAVE_CELL_SIZES });
  }
}

const thinToThick = { ...partyMaximum, motion: 'wave', thickness: 1 };
add('wave at thickness jumping between 1 and 2 every 1.5 s on a 1920x1080 stage, 60 to 80 s', thinToThick, {
  viewport: FULL_HD,
  skipSeconds: LATER_WAVE_SKIP_SECONDS,
  seconds: THIN_WAVE_SECONDS,
  cellSizes: LATE_WAVE_CELL_SIZES,
  changes: `(t) => (Math.abs(t / ${SLIDER_JUMP_SECONDS} - Math.round(t / ${SLIDER_JUMP_SECONDS})) < 1e-3 ? ({ ...${JSON.stringify(thinToThick)}, thickness: Math.round(t / ${SLIDER_JUMP_SECONDS}) % 2 ? 2 : 1 }) : null)`,
});

const results = [];
let failures = 0;
async function check(name, run) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try {
    const detail = await withTimeout(Promise.resolve().then(run), CHECK_TIMEOUT_MS, name);
    results.push(`ok   ${name}  ${detail}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
  console.log(results[results.length - 1]);
}

const browser = await launchChrome(root, WEB_PORT, DEBUG_PORT);
const { evaluate, open } = browser;

const startRecording = (aspect) => `(() => {
  const countdown = document.getElementById('record-countdown');
  if (countdown.checked) countdown.click();
  const choice = document.getElementById('record-aspect');
  choice.value = '${aspect}';
  choice.dispatchEvent(new Event('change'));
  document.getElementById('record').click();
  return true;
})()`;

async function measure({ settings, fps, seconds, features, changes, viewport = DESKTOP, skipSeconds = 0, record = null, cellSizes = [null] }) {
  await evaluate('localStorage.clear()').catch(() => {});
  await open(viewport);
  await evaluate('quietBeamsTest.setLowPower(false)');
  await evaluate(`quietBeamsTest.prepare(${JSON.stringify(settings)})`);
  if (skipSeconds) await evaluate(`quietBeamsTest.fastForward(${skipSeconds})`);
  if (record) await evaluate(startRecording(record));
  return evaluate(`quietBeamsTest.cellRun(${seconds}, ${fps}, ${features || 'null'}, ${changes || 'null'}, [0.1, ${STRICT_STEP}], ${Boolean(record)}, ${JSON.stringify(cellSizes)})`);
}

for (const scenario of scenarios) {
  await check(scenario.name, async () => {
    const { grids, peak } = await measure(scenario);
    const summaries = grids.map(({ cellSize, columns, rows, reports }) => {
      const [wcag, strict] = reports;
      const grid = cellSize ? `${cellSize}px squares` : `${columns}x${rows} cells`;
      const summary = `${grid}: worst spot ${wcag.worstCell}/s (strict ${strict.worstCell}/s), share above ${FLASH_LIMIT}: ${(wcag.worstShareOverLimit * 100).toFixed(2)} percent (strict ${(strict.worstShareOverLimit * 100).toFixed(2)}), peak ${peak.toFixed(2)}`;
      assert.ok(wcag.worstCell <= FLASH_LIMIT, `a spot flashed ${wcag.worstCell} times in one second: ${summary}`);
      assert.equal(wcag.worstShareOverLimit, 0, summary);
      assert.equal(strict.worstShareOverLimit, 0, `at the strict step: ${summary}`);
      return summary;
    });
    return summaries.join(' | ');
  });
}

console.log(`\n${results.length - failures} passed, ${failures} failed`);
browser.close();
process.exit(failures === 0 ? 0 : 1);
