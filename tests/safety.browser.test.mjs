import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMITS } from '../js/engine.js';
import { SESSION_FADE_SECONDS } from '../js/timers.js';
import { STORAGE_KEY, settingsFromPreset } from '../js/settings.js';
import { MAX_FLASHES_PER_SECOND } from './flashcounter.mjs';
import { DESKTOP, launchChrome, withTimeout, CHECK_TIMEOUT_MS, makeScratchDirectory } from './chrome.mjs';
import { PIXEL_PROBE } from './pixelprobe.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_PORT = 8767;
const DEBUG_PORT = 9335;
const NARROWER = { ...DESKTOP, width: 1272 };
const FRAME_RATES = [30, 60, 144, 240];
const BRIGHTNESS_TOLERANCE = 0.05;
const CAP_TOLERANCE = 1.1;
const CAP_NOISE_FLOOR = 0.005;
const meanLuminanceCap = (baseline) => Math.max(baseline * CAP_TOLERANCE, baseline + CAP_NOISE_FLOOR);
const SETTLE_MS = 2500;
const LEAD_IN_MS = 500;
const STIMULUS_MS = 4000;
const LOAD_SAMPLE_MS = 1500;
const LOAD_STEP_LIMIT = 0.05;
const LOAD_OVERSHOOT_LIMIT = 0.02;
const STEADY_FRAMES = 20;
const MISSING_HOOK_WAIT_MS = 1200;
const SESSION_MINUTES = 15;
const SESSION_END_WAIT_MS = 30000;
const SESSION_POLL_MS = 500;
const SESSION_HALF_FADE_MS = 1500;
const DARK_MEAN_LIMIT = 0.0005;
const RESTART_SAMPLE_MS = 1500;
const PAUSE_GAP_MS = 1200;
const TIMER_TICKS_MS = 2500;
const LIT_MEAN_MINIMUM = 0.02;

const LOAD_SAMPLER = `(() => {
  globalThis.loadMeans = [];
  const linear = (value) => { const unit = value / 255; return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; };
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 36;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const sample = () => {
    const stage = document.getElementById('stage');
    if (stage) {
      context.fillStyle = '#000';
      context.fillRect(0, 0, 64, 36);
      context.drawImage(stage, 0, 0, 64, 36);
      const { data } = context.getImageData(0, 0, 64, 36);
      let total = 0;
      for (let index = 0; index < data.length; index += 4) total += 0.2126 * linear(data[index]) + 0.7152 * linear(data[index + 1]) + 0.0722 * linear(data[index + 2]);
      globalThis.loadMeans.push(total / (data.length / 4));
    }
    if (performance.now() < ${LOAD_SAMPLE_MS}) requestAnimationFrame(sample);
  };
  addEventListener('DOMContentLoaded', () => requestAnimationFrame(sample));
})();`;

const partyMaximum = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max };
const scenarios = { 'party at slider maximums': partyMaximum, 'party defaults': settingsFromPreset('party'), 'autistic defaults': settingsFromPreset('autistic') };

const results = [];
let failures = 0;
async function check(name, run) {
  if (process.env.ONLY && !name.startsWith('baseline') && !name.includes(process.env.ONLY)) return;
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

const browser = await launchChrome(root, WEB_PORT, DEBUG_PORT);
const { send, evaluate, open } = browser;

async function fresh(settings) {
  await evaluate('localStorage.clear()').catch(() => {});
  await open(DESKTOP);
  await evaluate(PIXEL_PROBE);
  await evaluate(`quietBeamsTest.prepare(${JSON.stringify(settings)})`);
  await evaluate("probe.key(' ')");
  assert.equal(await evaluate("document.getElementById('play-pause').textContent"), 'Pause');
  await sleep(SETTLE_MS);
}

async function measure(settings, stimulus) {
  await fresh(settings);
  await evaluate('probe.start()');
  await sleep(LEAD_IN_MS);
  const stop = await stimulus();
  await sleep(STIMULUS_MS);
  if (stop) await stop();
  return evaluate('probe.stop()');
}

const nothing = async () => null;
const inPage = (code) => async () => {
  await evaluate(`globalThis.stimulus = ${code}`);
  return () => evaluate('clearInterval(stimulus)');
};
const realResize = (everyMilliseconds) => async () => {
  let narrow = false;
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      narrow = !narrow;
      await send('Emulation.setDeviceMetricsOverride', narrow ? NARROWER : DESKTOP);
      await sleep(everyMilliseconds);
    }
  })();
  return async () => {
    stopped = true;
    await loop;
    await send('Emulation.setDeviceMetricsOverride', DESKTOP);
  };
};
const heldKey = (key, code, windowsVirtualKeyCode, text) => async () => {
  let stopped = false;
  const loop = (async () => {
    for (let press = 0; !stopped; press += 1) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text, autoRepeat: press > 0 });
      await sleep(33);
    }
  })();
  return async () => {
    stopped = true;
    await loop;
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };
};
const heldSpace = heldKey(' ', 'Space', 32, ' ');
const heldEnterOnPlayButton = async () => {
  await evaluate("document.getElementById('play-pause').focus()");
  return heldKey('Enter', 'Enter', 13, '\r')();
};
const spaceTappedEvery33 = inPage("setInterval(() => probe.key(' ', false), 33)");
const stallsOf120 = inPage('setInterval(() => { const end = performance.now() + 120; while (performance.now() < end) {} }, 200)');
const tabReturning = async () => {
  await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await evaluate('(() => { const end = performance.now() + 1500; while (performance.now() < end) {} return true; })()');
  return null;
};

const stimuli = {
  'real viewport resize at 5 Hz': realResize(200),
  'Space held with key repeat': heldSpace,
  'Enter held on the focused Pause button': heldEnterOnPlayButton,
  'Space tapped every 33 ms without the repeat flag': spaceTappedEvery33,
  'main thread stalls of 120 ms five times a second': stallsOf120,
  'tab returning after a 1.5 s stall': tabReturning,
};

const baselines = {};
for (const [label, settings] of Object.entries(scenarios)) {
  await check(`baseline, ${label}`, async () => {
    const result = await measure(settings, nothing);
    baselines[label] = result;
    assert.ok(result.synchronousFlashesPerSecond <= MAX_FLASHES_PER_SECOND, `${result.synchronousFlashesPerSecond} flashes per second`);
    return `flashes/s ${result.synchronousFlashesPerSecond}, mean luminance ${result.meanLumMin} to ${result.meanLumMax}`;
  });
}

for (const [label, settings] of Object.entries(scenarios)) {
  for (const [name, stimulus] of Object.entries(stimuli)) {
    await check(`${name}, ${label}`, async () => {
      const result = await measure(settings, stimulus);
      const cap = meanLuminanceCap(baselines[label].meanLumMax);
      assert.ok(result.synchronousFlashesPerSecond <= MAX_FLASHES_PER_SECOND, `${result.synchronousFlashesPerSecond} flashes per second (limit ${MAX_FLASHES_PER_SECOND})`);
      assert.ok(result.meanLumMax <= cap, `mean luminance peaked at ${result.meanLumMax}, above the baseline cap ${cap.toFixed(4)}`);
      return `flashes/s ${result.synchronousFlashesPerSecond}, mean luminance ${result.meanLumMin} to ${result.meanLumMax}`;
    });
  }
}

for (const [label, settings] of Object.entries(scenarios)) {
  await check(`steady brightness is the same at 30, 60, 144 and 240 fps, ${label}`, async () => {
    await fresh(settings);
    const means = {};
    const peaks = {};
    for (const fps of FRAME_RATES) {
      const series = await evaluate(`(() => { quietBeamsTest.prepare(${JSON.stringify(settings)}); return quietBeamsTest.run(8, ${fps}); })()`);
      const tail = series.slice(-4 * fps);
      means[fps] = tail.reduce((total, value) => total + value, 0) / tail.length;
      peaks[fps] = Math.max(...series);
    }
    for (const fps of FRAME_RATES) {
      assert.ok(Math.abs(means[fps] / means[60] - 1) <= BRIGHTNESS_TOLERANCE, `${fps} fps mean ${means[fps].toFixed(4)} against ${means[60].toFixed(4)} at 60 fps`);
      assert.ok(peaks[fps] <= peaks[60] * CAP_TOLERANCE, `${fps} fps peak ${peaks[fps].toFixed(4)} above the 60 fps peak ${peaks[60].toFixed(4)}`);
    }
    return FRAME_RATES.map((fps) => `${fps}fps ${means[fps].toFixed(4)}`).join('  ');
  });
}

await check('a resize repaints at the steady brightness, not dimmer', async () => {
  await fresh(settingsFromPreset('party'));
  await evaluate("document.getElementById('play-pause').click()");
  await sleep(700);
  const before = await evaluate(`(() => { quietBeamsTest.run(1, 60); return probe.meanNow(); })()`);
  await send('Emulation.setDeviceMetricsOverride', NARROWER);
  await sleep(500);
  const after = await evaluate('probe.meanNow()');
  await send('Emulation.setDeviceMetricsOverride', DESKTOP);
  assert.ok(Math.abs(after / before - 1) <= 0.15, `mean luminance ${before.toFixed(4)} before a resize, ${after.toFixed(4)} after`);
  return `${before.toFixed(4)} then ${after.toFixed(4)}`;
});

const IGNORE_ALPHA_OPTION = `(() => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    return original.call(this, type, options && { ...options, alpha: true });
  };
})();`;

async function assertSmoothLoad(extraSource) {
  await evaluate('localStorage.clear()').catch(() => {});
  await open(DESKTOP);
  await evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify(settingsFromPreset('party')))})`);
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `${extraSource}\n${LOAD_SAMPLER}` });
  await open(DESKTOP);
  await sleep(LOAD_SAMPLE_MS + SETTLE_MS);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  const means = await evaluate('globalThis.loadMeans');
  assert.ok(means.length > STEADY_FRAMES, `only ${means.length} frames sampled`);
  const steady = means.slice(-STEADY_FRAMES).reduce((sum, value) => sum + value, 0) / STEADY_FRAMES;
  const biggestStep = Math.max(...means.slice(1).map((value, index) => Math.abs(value - means[index])));
  assert.ok(biggestStep <= LOAD_STEP_LIMIT, `mean luminance stepped by ${biggestStep.toFixed(3)} between two frames while loading`);
  assert.ok(Math.max(...means) <= steady + LOAD_OVERSHOOT_LIMIT, `mean luminance reached ${Math.max(...means).toFixed(3)} while loading, steady ${steady.toFixed(3)}`);
  return `first ${means[0].toFixed(3)}, highest ${Math.max(...means).toFixed(3)}, steady ${steady.toFixed(3)}, ${means.length} frames`;
}

await check('the first frames after a page load rise smoothly and never flash grey', () => assertSmoothLoad(''));

await check('the first frames stay smooth in a browser that ignores the opaque canvas option', () => assertSmoothLoad(IGNORE_ALPHA_OPTION));

await check('asking for the test hook on a copy without it does not throw', async () => {
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*testhook.js'] });
  const before = browser.problems.length;
  await send('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/index.html?test=1` });
  await sleep(MISSING_HOOK_WAIT_MS);
  await send('Network.setBlockedURLs', { urls: [] });
  const newProblems = browser.problems.slice(before).filter((problem) => !/Failed to load resource/.test(problem));
  assert.deepEqual(newProblems, []);
});

await check('a finished session ends fully black and Play restarts it smoothly', async () => {
  await fresh({ ...partyMaximum, style: 'ambient', reaction: 0, particles: false });
  await evaluate(`(() => {
    const select = document.getElementById('session-minutes');
    select.value = '${SESSION_MINUTES}';
    select.dispatchEvent(new Event('change'));
    globalThis.skewMs = 0;
    const real = performance.now.bind(performance);
    performance.now = () => real() + globalThis.skewMs;
    globalThis.skewMs = ${(SESSION_MINUTES * 60 - SESSION_FADE_SECONDS / 2) * 1000};
    return true;
  })()`);
  await sleep(SESSION_HALF_FADE_MS);
  await evaluate(`globalThis.skewMs += ${SESSION_FADE_SECONDS * 1000}; true`);
  let finished = false;
  for (let waited = 0; waited < SESSION_END_WAIT_MS && !finished; waited += SESSION_POLL_MS) {
    await sleep(SESSION_POLL_MS);
    finished = (await evaluate("document.getElementById('timer-status').textContent")).startsWith('Session finished');
  }
  assert.ok(finished, 'the session never finished');
  await sleep(SESSION_POLL_MS);
  const darkMean = await evaluate('probe.meanNow()');
  assert.ok(darkMean <= DARK_MEAN_LIMIT, `the screen ended at a mean luminance of ${darkMean.toFixed(4)}, not black`);
  await evaluate("globalThis.restartMeans = []; document.getElementById('play-pause').click(); true");
  await evaluate(`new Promise((resolve) => { const stop = performance.now() + ${RESTART_SAMPLE_MS}; const sample = () => { restartMeans.push(probe.meanNow()); if (performance.now() < stop) requestAnimationFrame(sample); else resolve(true); }; sample(); })`);
  const means = await evaluate('restartMeans');
  const biggestStep = Math.max(...means.slice(1).map((value, index) => Math.abs(value - means[index])));
  assert.ok(biggestStep <= LOAD_STEP_LIMIT, `the restart stepped by ${biggestStep.toFixed(3)} between two frames`);
  return `ended at ${darkMean.toFixed(5)}, restart biggest step ${biggestStep.toFixed(3)} over ${means.length} frames`;
});

await check('a session that runs out while paused is finished at once and one Play restarts it', async () => {
  await fresh(settingsFromPreset('party'));
  await sleep(PAUSE_GAP_MS);
  await evaluate("probe.key(' ')");
  assert.equal(await evaluate("document.getElementById('play-pause').textContent"), 'Play');
  await evaluate(`(() => {
    const select = document.getElementById('session-minutes');
    select.value = '${SESSION_MINUTES}';
    select.dispatchEvent(new Event('change'));
    const real = performance.now.bind(performance);
    performance.now = () => real() + ${(SESSION_MINUTES * 60 + 1) * 1000};
    return true;
  })()`);
  await sleep(TIMER_TICKS_MS);
  assert.match(await evaluate("document.getElementById('timer-status').textContent"), /^Session finished/);
  await sleep(PAUSE_GAP_MS);
  await evaluate("probe.key(' ')");
  assert.equal(await evaluate("document.getElementById('play-pause').textContent"), 'Pause');
  await sleep(RESTART_SAMPLE_MS);
  assert.doesNotMatch(await evaluate("document.getElementById('timer-status').textContent"), /^Session finished/);
  const mean = await evaluate('probe.meanNow()');
  assert.ok(mean > LIT_MEAN_MINIMUM, `the picture did not come back after one Play, mean ${mean.toFixed(4)}`);
  return `mean after Play ${mean.toFixed(4)}`;
});

const copyOfApp = makeScratchDirectory('quiet-beams-sw-');
const TEST_ONLY_FILES = ['js/testhook.js'];
for (const entry of [...readFileSync(join(root, 'deploy/files.txt'), 'utf8').split('\n').filter(Boolean), ...TEST_ONLY_FILES]) {
  mkdirSync(dirname(join(copyOfApp, entry)), { recursive: true });
  cpSync(join(root, entry), join(copyOfApp, entry));
}
const secondBrowser = await launchChrome(copyOfApp, 8768, 9336);

await check('a returning user gets a fixed file and old caches are deleted', async () => {
  const { evaluate: run, open: openCopy } = secondBrowser;
  await openCopy(DESKTOP);
  await run('navigator.serviceWorker.ready.then(() => true)');
  await run("caches.open('quiet-beams-v1').then(() => true)");
  await sleep(1100);
  const presetsPath = join(copyOfApp, 'js/presets.js');
  writeFileSync(presetsPath, readFileSync(presetsPath, 'utf8').replace("label: 'Calm'", "label: 'Calm FIXED'"));
  const swPath = join(copyOfApp, 'sw.js');
  writeFileSync(swPath, readFileSync(swPath, 'utf8').replace(/const RELEASE = '[^']*'/, "const RELEASE = '9.9.9'"));
  const labels = [];
  for (let visit = 0; visit < 3; visit += 1) {
    await openCopy(DESKTOP);
    await sleep(600);
    labels.push(await run("document.querySelector('#presets button').textContent"));
  }
  let names = await run('caches.keys()');
  for (let attempt = 0; attempt < 60 && !(names.length === 1 && names[0] === 'quiet-beams-9.9.9'); attempt += 1) {
    await sleep(250);
    await run('navigator.serviceWorker.getRegistration().then((registration) => registration.update()).then(() => true)');
    names = await run('caches.keys()');
  }
  assert.equal(labels[0], 'Calm FIXED', `first reload showed ${labels[0]}`);
  assert.deepEqual(names, ['quiet-beams-9.9.9']);
  return `labels ${labels.join(' | ')}, caches ${names.join(',')}`;
});

secondBrowser.close();
browser.close();
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
