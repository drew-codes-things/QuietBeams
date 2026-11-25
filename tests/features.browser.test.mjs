import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMITS, STYLES } from '../js/engine.js';
import { PRESETS } from '../js/presets.js';
import { settingsFromPreset } from '../js/settings.js';
import { MAX_FLASHES_PER_SECOND, WCAG_LUMINANCE_STEP, worstFlashesPerSecond } from './flashcounter.mjs';
import { DESKTOP, launchChrome, withTimeout, CHECK_TIMEOUT_MS, makeScratchDirectory } from './chrome.mjs';
import { PAGE_SIGNALS, gradientPng, kickWav } from './signals.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'shots');
const WEB_PORT = 8769;
const DEBUG_PORT = 9337;
const SAMPLE_FPS = 30;
const RUN_SECONDS = 12;
const STRICT_STEP = 0.005;
const STRICT_MAX_FLASHES = 2;
const LINEAR_LIGHT_EXPONENT = 2.2;
const CAP_TOLERANCE = (1 + LIMITS.reactionBrightness.max) ** LINEAR_LIGHT_EXPONENT * (1 + LIMITS.reactionSpread.max);
const RECORD_MILLISECONDS = 3200;
const SAMPLE_INTERVAL_MS = 33;
const CHIME_WAIT_MS = 1500;
const CHIME_FREQUENCIES = [523.25, 659.25];
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };

const results = [];
let failures = 0;
async function check(name, run) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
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

const scratch = makeScratchDirectory('quiet-beams-fixtures-');
const wavPath = join(scratch, 'kick.wav');
const pngPath = join(scratch, 'picture.png');
writeFileSync(wavPath, kickWav(8));
writeFileSync(pngPath, gradientPng());
mkdirSync(shots, { recursive: true });

const browser = await launchChrome(root, WEB_PORT, DEBUG_PORT);
const { send, evaluate, open, problems } = browser;

const setFiles = async (selector, path) => {
  const { root: documentNode } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: documentNode.nodeId, selector });
  await send('DOM.setFileInputFiles', { files: [path], nodeId });
};
const shoot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
};
const runSeries = (settings, signal, seconds = RUN_SECONDS) => evaluate(`(() => { quietBeamsTest.prepare(${JSON.stringify(settings)}); return quietBeamsTest.run(${seconds}, ${SAMPLE_FPS}, testSignals.${signal}); })()`);
const press = async (key, code, windowsVirtualKeyCode) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text: key.length === 1 ? key : undefined });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
};

await open(DESKTOP);
await evaluate(PAGE_SIGNALS);

for (const style of STYLES) {
  for (const preset of PRESETS) {
    await check(`real pixels, ${style}, ${preset.id}: kick and noise bursts at full reaction stay under 3 flashes per second and inside the cap`, async () => {
      const base = { ...settingsFromPreset(preset.id), style };
      const quiet = await runSeries({ ...base, reaction: 0 }, 'quiet');
      const quietPeak = Math.max(...quiet);
      let detail = '';
      for (const signal of ['kick', 'burst']) {
        const series = await runSeries({ ...base, reaction: 1 }, signal);
        const wcag = worstFlashesPerSecond(series, SAMPLE_FPS, WCAG_LUMINANCE_STEP);
        const strict = worstFlashesPerSecond(series, SAMPLE_FPS, STRICT_STEP);
        assert.ok(wcag <= MAX_FLASHES_PER_SECOND, `${signal}: ${wcag} flashes per second at the WCAG step`);
        assert.ok(strict <= STRICT_MAX_FLASHES, `${signal}: ${strict} flashes per second at step ${STRICT_STEP}`);
        assert.ok(Math.max(...series) <= quietPeak * CAP_TOLERANCE, `${signal}: peak ${Math.max(...series).toFixed(4)} above ${(quietPeak * CAP_TOLERANCE).toFixed(4)}`);
        detail += `${signal} ${strict}/s peak ${Math.max(...series).toFixed(3)} (quiet ${quietPeak.toFixed(3)}); `;
      }
      return detail;
    });
  }
}

await check('the style picker switches style, crossfades and takes screenshots of all three styles', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate(PAGE_SIGNALS);
  assert.equal(await evaluate("document.querySelectorAll('#styles button').length"), 3);
  await setFiles('#background-file', pngPath);
  await setFiles('#centre-file', pngPath);
  await sleep(500);
  for (const [style, shotName] of [['lasers', 'style-lasers.png'], ['ambient', 'style-ambient.png'], ['rings', 'style-rings.png']]) {
    const settings = { ...settingsFromPreset('seeking'), style, reaction: 0.6, particles: true };
    await evaluate(`(() => { quietBeamsTest.prepare(${JSON.stringify(settings)}); quietBeamsTest.run(3, 30, testSignals.kick); return true; })()`);
    await evaluate("document.getElementById('hide-controls').click()");
    await sleep(450);
    await shoot(shotName);
    await evaluate("document.getElementById('show-controls').click()");
    await sleep(450);
  }
  await evaluate("document.querySelector('#styles [data-style=ambient]').click()");
  assert.equal(await evaluate("document.querySelector('#styles [aria-pressed=true]').dataset.style"), 'ambient');
  assert.equal(await evaluate("document.getElementById('auto-hide').checked"), true);
});

await check('controls auto hide after 4 seconds without movement in ambient and come back on movement', async () => {
  await sleep(4400);
  assert.equal(await evaluate("document.getElementById('app').classList.contains('idle')"), true);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 200 });
  await sleep(200);
  assert.equal(await evaluate("document.getElementById('app').classList.contains('idle')"), false);
});

await check('custom presets can be saved, survive a reload and be deleted', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.getElementById('custom-name').value = 'Evening'; document.getElementById('custom-save').click(); true");
  assert.equal(await evaluate("document.querySelectorAll('#custom-presets [data-custom]').length"), 1);
  await open(DESKTOP);
  assert.equal(await evaluate("document.querySelector('#custom-presets [data-custom]').textContent"), 'Evening');
  await evaluate("document.querySelector('#custom-presets [aria-label^=Delete]').click(); true");
  assert.equal(await evaluate("document.querySelectorAll('#custom-presets [data-custom]').length"), 0);
});

await check('Space keeps its native job on checkboxes and summaries and still toggles play elsewhere', async () => {
  await open(DESKTOP);
  await evaluate("document.getElementById('adjust-toggle').click(); document.querySelectorAll('details.group, .group').forEach((node) => { if (node.tagName === 'DETAILS') node.open = true; }); true");
  const pressSpace = () => evaluate("(() => { const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(event); return event.defaultPrevented; })()");
  await evaluate("document.querySelector('.group summary').focus(); true");
  assert.equal(await evaluate('document.activeElement.tagName'), 'SUMMARY');
  assert.equal(await pressSpace(), false, 'Space was swallowed on a summary');
  await evaluate("document.getElementById('sound').focus(); true");
  assert.equal(await evaluate('document.activeElement.type'), 'checkbox');
  assert.equal(await pressSpace(), false, 'Space was swallowed on a checkbox');
  await evaluate('document.activeElement.blur(); true');
  assert.equal(await evaluate("(() => { const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }); document.body.dispatchEvent(event); return event.defaultPrevented; })()"), true, 'Space no longer toggles play');
});

await check('the focus timer chime stays silent while Sound is unticked and plays its two notes when it is ticked', async () => {
  const notesAfter = async (soundOn) => {
    await open(DESKTOP);
    await evaluate(`(() => {
      globalThis.notes = [];
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) { globalThis.notes.push(this.frequency.value); return start.apply(this, args); };
      quietBeamsTest.audioHub();
      const box = document.getElementById('sound');
      if (box.checked !== ${soundOn}) box.click();
      globalThis.notes.length = 0;
      document.getElementById('focus-toggle').click();
      return true;
    })()`);
    await sleep(CHIME_WAIT_MS);
    return evaluate('globalThis.notes');
  };
  assert.deepEqual(await notesAfter(false), [], 'the chime played with Sound unticked');
  assert.deepEqual(await notesAfter(true), CHIME_FREQUENCIES);
});

await check('every control group exists and every new input has an accessible name', async () => {
  const names = await evaluate("[...document.querySelectorAll('.group summary')].map((node) => node.textContent)");
  assert.deepEqual(names, ['Look', 'Music and sound', 'Picture style options', 'Calm helpers', 'Timers', 'My presets', 'Record a clip']);
  const unnamed = await evaluate(`[...document.querySelectorAll('button, input, select')].filter((el) => !(el.getAttribute('aria-label') || el.labels?.length || el.textContent.trim())).map((el) => el.id || el.outerHTML)`);
  assert.deepEqual(unnamed, []);
});

await check('a music file drives the beams and the source picker explains browser support', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("(() => { const source = document.getElementById('source'); source.value = 'display'; source.dispatchEvent(new Event('change')); return true; })()");
  const help = await evaluate("document.getElementById('source-help').textContent");
  assert.match(help, /Chrome|Edge|browser/);
  await evaluate("(() => { const source = document.getElementById('source'); source.value = 'file'; source.dispatchEvent(new Event('change')); return true; })()");
  await setFiles('#music-file', wavPath);
  let peak = 0;
  for (let attempt = 0; attempt < 40 && peak < 0.05; attempt += 1) {
    await sleep(150);
    peak = (await evaluate('quietBeamsTest.reaction()')).bass;
  }
  assert.ok(peak >= 0.05, `bass reaction never rose above ${peak}`);
  return `bass reaction ${peak.toFixed(2)}`;
});

await check('recording 3 seconds gives a video with the right size, a moving picture and non-zero audio, with no flashes', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("(() => { const source = document.getElementById('source'); source.value = 'file'; source.dispatchEvent(new Event('change')); return true; })()");
  await setFiles('#music-file', wavPath);
  await sleep(800);
  await evaluate("(() => { document.getElementById('record-aspect').value = 'square'; document.getElementById('record-length').value = '0'; document.getElementById('record-countdown').checked = false; return true; })()");
  const formatText = await evaluate("document.getElementById('record-format').textContent");
  await evaluate("globalThis.lastClip = null; document.addEventListener('quietbeams:clip', (event) => { lastClip = event.detail; }, { once: true }); document.getElementById('record').click()");
  await evaluate(`globalThis.recSeries = []; globalThis.recTimer = setInterval(() => { const value = quietBeamsTest.sampleRecording(); if (value !== null) recSeries.push(value); }, ${SAMPLE_INTERVAL_MS}); true`);
  await sleep(RECORD_MILLISECONDS);
  await evaluate("clearInterval(recTimer); document.getElementById('record').click(); true");
  for (let attempt = 0; attempt < 60 && (await evaluate("document.getElementById('preview').hidden")); attempt += 1) await sleep(250);
  assert.equal(await evaluate("document.getElementById('preview').hidden"), false, 'no preview appeared');
  const info = await evaluate(`(async () => {
    const video = document.getElementById('preview-video');
    const blob = lastClip;
    await new Promise((resolve) => { if (video.readyState >= 1) resolve(); else video.addEventListener('loadedmetadata', resolve, { once: true }); });
    let rms = -1;
    try {
      const context = new AudioContext();
      const buffer = await context.decodeAudioData(await blob.arrayBuffer());
      const data = buffer.getChannelData(0);
      let total = 0;
      for (let index = 0; index < data.length; index += 1) total += data[index] * data[index];
      rms = Math.sqrt(total / data.length);
    } catch (error) { rms = -2; }
    return { type: blob.type, size: blob.size, width: video.videoWidth, height: video.videoHeight, duration: video.duration, rms, samples: recSeries.length, series: recSeries, download: document.getElementById('preview-download').download };
  })()`);
  assert.equal(info.width, 1080);
  assert.equal(info.height, 1080);
  assert.ok(info.size > 10000, `blob only ${info.size} bytes`);
  assert.ok(info.rms > 0.001, `audio rms ${info.rms}`);
  assert.ok(info.samples > 15, `only ${info.samples} recorded frames sampled`);
  assert.ok(/\.(mp4|webm)$/.test(info.download));
  const wcag = worstFlashesPerSecond(info.series, info.samples / (RECORD_MILLISECONDS / 1000), WCAG_LUMINANCE_STEP);
  const strict = worstFlashesPerSecond(info.series, info.samples / (RECORD_MILLISECONDS / 1000), STRICT_STEP);
  assert.ok(wcag <= MAX_FLASHES_PER_SECOND && strict <= STRICT_MAX_FLASHES, `recorded picture flashes ${wcag}/${strict}`);
  await evaluate("document.getElementById('preview-close').click(); true");
  return `${formatText} ${info.type}, ${info.width}x${info.height}, ${info.size} bytes, audio rms ${info.rms.toFixed(3)}, flashes ${wcag}/${strict} over ${info.samples} sampled frames`;
});

await check('recording shows a red dot and timer, a countdown, and honours the length limit', async () => {
  await evaluate("(() => { document.getElementById('record-aspect').value = 'vertical'; document.getElementById('record-length').value = '15'; document.getElementById('record-countdown').checked = true; return true; })()");
  await evaluate("document.getElementById('record').click()");
  await sleep(300);
  assert.equal(await evaluate("document.getElementById('countdown').hidden"), false);
  assert.equal(await evaluate("document.getElementById('countdown').textContent"), '3');
  await sleep(3200);
  assert.equal(await evaluate("document.getElementById('recording-badge').hidden"), false);
  await sleep(1300);
  assert.match(await evaluate("document.getElementById('recording-time').textContent"), /^0:0[1-9]$/);
  await evaluate("document.getElementById('record').click(); true");
  for (let attempt = 0; attempt < 60 && (await evaluate("document.getElementById('preview').hidden")); attempt += 1) await sleep(250);
  const size = await evaluate("(() => { const video = document.getElementById('preview-video'); return new Promise((resolve) => { const done = () => resolve([video.videoWidth, video.videoHeight]); if (video.readyState >= 1) done(); else video.addEventListener('loadedmetadata', done, { once: true }); }); })()");
  assert.deepEqual(size, [1080, 1920]);
  await evaluate("document.getElementById('preview-close').click(); true");
});

await check('F, the button and a double click all go full screen, with the webkit fallback names', async () => {
  await open(DESKTOP);
  await evaluate("globalThis.requests = []; HTMLElement.prototype.requestFullscreen = function () { requests.push('standard'); return Promise.resolve(); }; true");
  await press('f', 'KeyF', 70);
  await sleep(450);
  await evaluate("document.getElementById('fullscreen').click()");
  await sleep(450);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 200, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 200, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 200, button: 'left', clickCount: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 200, button: 'left', clickCount: 2 });
  await sleep(100);
  assert.deepEqual(await evaluate('requests'), ['standard', 'standard', 'standard']);
  await open(DESKTOP);
  await evaluate("globalThis.requests = []; delete HTMLElement.prototype.requestFullscreen; delete Element.prototype.requestFullscreen; Element.prototype.webkitRequestFullscreen = function () { requests.push('webkit'); return undefined; }; true");
  await press('f', 'KeyF', 70);
  assert.deepEqual(await evaluate('requests'), ['webkit']);
});

await check('without element fullscreen (iPhone) the picture fills the window, hints at Add to Home Screen and offers an exit', async () => {
  await open(PHONE);
  await evaluate("delete Element.prototype.requestFullscreen; delete Element.prototype.webkitRequestFullscreen; true");
  await evaluate("document.getElementById('fullscreen').click()");
  assert.equal(await evaluate("document.getElementById('app').classList.contains('filled')"), true, 'window did not fill');
  assert.match(await evaluate("document.getElementById('fill-hint').textContent"), /Home Screen/);
  assert.equal(await evaluate("getComputedStyle(document.getElementById('controls')).display"), 'none');
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 300 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(200);
  assert.equal(await evaluate("document.getElementById('exit-fill').hidden"), false, 'exit control hidden after a tap');
  await sleep(600);
  await evaluate("document.getElementById('exit-fill').click()");
  assert.equal(await evaluate("document.getElementById('app').classList.contains('filled')"), false, 'window did not unfill');
  assert.equal(await evaluate("getComputedStyle(document.getElementById('controls')).display !== 'none'"), true);
});

await check('the page has no inline script or style and the strict policy raised no violations', async () => {
  await open(DESKTOP);
  const inline = await evaluate("document.querySelectorAll('script:not([src]), [style], [onclick]').length");
  assert.equal(inline, 0);
  assert.deepEqual(problems.filter((problem) => /Content Security Policy|Refused to/.test(problem)), []);
});

await check('phone layout has no horizontal scroll with the adjust panel open', async () => {
  await open(PHONE);
  await evaluate("document.getElementById('adjust-toggle').click(); document.querySelectorAll('.group').forEach((node) => { node.open = true; }); true");
  assert.equal(await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
  await sleep(500);
  await shoot('phone-adjust.png');
});

browser.close();
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
