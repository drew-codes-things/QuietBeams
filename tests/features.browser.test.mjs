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
const CAP_PIXEL_TOLERANCE = 1.08;
const RECORD_STYLE_SETTLE_MS = 600;
const RECORD_MILLISECONDS = 3200;
const SAMPLE_INTERVAL_MS = 33;
const CHIME_WAIT_MS = 1500;
const CHIME_FREQUENCIES = [523.25, 659.25];
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const IPHONE_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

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
  assert.equal(await evaluate("document.querySelectorAll('#styles button').length"), STYLES.length);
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
  assert.deepEqual(names, ['Look', 'Music and sound', 'Picture style options', 'Calm helpers', 'Timers', 'Watch together', 'My presets', 'Record a clip']);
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

const isIdle = () => evaluate("document.getElementById('app').classList.contains('idle')");
const centreOf = (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({ block: 'center' }); const rect = node.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()`);
const FAKE_MICROPHONE = "navigator.mediaDevices.getUserMedia = async () => { const context = new AudioContext(); const tone = context.createOscillator(); const out = context.createMediaStreamDestination(); tone.connect(out); tone.start(); return out.stream; }; true";

await check('clear controls: the main bar buttons say what they do and how to bring things back', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  const bar = await evaluate("[...document.querySelectorAll('.actions button')].filter((button) => button.closest('#controls')).map((button) => button.textContent)");
  assert.deepEqual(bar, ['Pause', 'Adjust', 'Music', 'Calm down', 'Record', 'Watch together', 'Full screen', 'Hide everything', 'Hide controls']);
  assert.match(await evaluate("document.getElementById('hide-everything').title"), /H\b.*Controls button/);
  assert.match(await evaluate("document.getElementById('hide-controls').title"), /H\b.*Controls button/);
  assert.match(await evaluate("document.getElementById('calm-down').title"), /Calm preset.*music/);
});

await check('clear controls: every Adjust heading shows an arrow that turns, a pointer and a hover change', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.getElementById('adjust-toggle').click(); true");
  const arrowTurns = "[...document.querySelectorAll('.group summary')].map((summary) => getComputedStyle(summary, '::before').transform)";
  const before = await evaluate(arrowTurns);
  await evaluate("document.querySelectorAll('.group').forEach((group) => { group.open = !group.open; }); true");
  await sleep(400);
  const after = await evaluate(arrowTurns);
  await evaluate("document.querySelectorAll('.group').forEach((group) => { group.open = !group.open; }); true");
  const looks = (await evaluate(`[...document.querySelectorAll('.group summary')].map((summary) => {
    const arrow = getComputedStyle(summary, '::before');
    return { name: summary.textContent, arrow: arrow.content !== 'none' && arrow.width !== 'auto', cursor: getComputedStyle(summary).cursor };
  })`)).map((look, index) => ({ ...look, turns: before[index] !== after[index] }));
  for (const look of looks) {
    assert.ok(look.arrow, `${look.name} has no arrow`);
    assert.ok(look.turns, `${look.name} arrow does not turn when opened`);
    assert.equal(look.cursor, 'pointer', `${look.name} cursor`);
  }
  const plain = await evaluate("getComputedStyle(document.querySelector('.group:nth-of-type(3) summary')).backgroundColor");
  const point = await centreOf('.group:nth-of-type(3) summary');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await sleep(300);
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.group:nth-of-type(3) summary')).backgroundColor"), plain, 'no hover change');
});

await check('clear controls: opening Adjust with no source running opens Music and sound', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.getElementById('adjust-toggle').click(); true");
  assert.equal(await evaluate("document.getElementById('music-group').open"), true);
});

await check('clear controls: the start screen shows on a first visit, one click starts the microphone, and Music brings it back', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP, '?test=1', { keepStartScreen: true });
  assert.equal(await evaluate("document.getElementById('start').hidden"), false, 'no start screen on a first visit');
  assert.equal(await evaluate("document.querySelector('[data-sound-choice=display]').hidden"), false, 'computer sound card hidden on desktop');
  await evaluate(FAKE_MICROPHONE);
  await evaluate("document.querySelector('[data-sound-choice=mic]').click(); true");
  for (let attempt = 0; attempt < 30 && !(await evaluate("document.getElementById('start').hidden")); attempt += 1) await sleep(100);
  assert.equal(await evaluate("document.getElementById('start').hidden"), true, 'start screen stayed open');
  assert.equal(await evaluate("document.getElementById('source').value"), 'mic');
  assert.match(await evaluate("document.getElementById('source-status').textContent"), /microphone/);
  await open(DESKTOP, '?test=1', { keepStartScreen: true });
  assert.equal(await evaluate("document.getElementById('start').hidden"), true, 'the remembered choice did not skip the start screen');
  await evaluate("document.getElementById('music-open').click(); true");
  assert.equal(await evaluate("document.getElementById('start').hidden"), false, 'Music did not bring the start screen back');
  await evaluate("document.querySelector('[data-sound-choice=builtin]').click(); true");
  assert.equal(await evaluate("document.getElementById('start').hidden"), true);
});

await check('clear controls: More sound choices opens Adjust with Music and sound in view and the source picker focused', async () => {
  await evaluate('localStorage.clear()');
  await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_AGENT });
  await open(PHONE, '?test=1', { keepStartScreen: true });
  await send('Emulation.setUserAgentOverride', { userAgent: '' });
  assert.equal(await evaluate("document.querySelector('[data-sound-choice=display]').hidden"), true, 'computer sound card shown on a phone');
  await evaluate("document.getElementById('start-more').click(); true");
  const state = await evaluate(`(() => {
    const group = document.getElementById('music-group');
    const rect = group.querySelector('summary').getBoundingClientRect();
    return { start: document.getElementById('start').hidden, adjust: document.getElementById('adjust').hidden, open: group.open, focus: document.activeElement.id, top: rect.top, bottom: rect.bottom, height: innerHeight };
  })()`);
  assert.equal(state.start, true);
  assert.equal(state.adjust, false);
  assert.equal(state.open, true);
  assert.equal(state.focus, 'source');
  assert.ok(state.top >= 0 && state.bottom <= state.height, `Music and sound heading out of view (${state.top} to ${state.bottom})`);
});

await check('clear controls: auto hide waits while Adjust is open or the pointer is on the controls, wheel and scroll count, and Ambient explains it once', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.querySelector('#styles [data-style=ambient]').click(); true");
  await evaluate("document.activeElement.blur(); document.getElementById('adjust-toggle').click(); true");
  await sleep(4400);
  assert.equal(await isIdle(), false, 'hid while Adjust was open');
  await evaluate("document.getElementById('adjust-toggle').click(); document.activeElement.blur(); true");
  const bar = await centreOf('#preset-summary');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x, y: bar.y });
  await sleep(4400);
  assert.equal(await isIdle(), false, 'hid with the pointer on the controls');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 60 });
  for (let second = 0; second < 3; second += 1) {
    await sleep(1500);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 60, deltaX: 0, deltaY: 40 });
  }
  for (let second = 0; second < 3; second += 1) {
    await sleep(1500);
    await evaluate("document.getElementById('controls').dispatchEvent(new Event('scroll')); true");
  }
  assert.equal(await isIdle(), false, 'hid while the wheel and scrolling were in use');
  await sleep(4400);
  assert.equal(await isIdle(), true, 'never hid once everything was still');
  assert.match(await evaluate("document.getElementById('autohide-note').hidden ? '' : document.getElementById('autohide-note').textContent"), /Controls hide when the mouse is still\. Move the mouse or press H/);
  await evaluate("document.querySelector('#styles [data-style=lasers]').click(); true");
  assert.equal(await evaluate("document.getElementById('autohide-note').hidden"), true);
  await evaluate("document.querySelector('#styles [data-style=ambient]').click(); true");
  assert.equal(await evaluate("document.getElementById('autohide-note').hidden"), true, 'the note came back a second time');
});

await check('clear controls: Ring bars with no sound show a hint that goes when sound starts or the style changes', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  const hint = () => evaluate("document.getElementById('ring-hint').hidden ? null : document.getElementById('ring-hint').textContent");
  assert.equal(await hint(), null);
  await evaluate("document.querySelector('#styles [data-style=rings]').click(); true");
  assert.equal(await hint(), 'Ring bars move with sound. Press Music to choose what to listen to.');
  await evaluate("document.getElementById('sound').click(); true");
  assert.equal(await hint(), null, 'hint stayed with the built-in sound on');
  await evaluate("document.getElementById('sound').click(); true");
  assert.notEqual(await hint(), null);
  await evaluate("document.querySelector('#styles [data-style=lasers]').click(); true");
  assert.equal(await hint(), null);
});

const tabAndRead = async () => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  return evaluate("document.activeElement.closest('#start') ? 'inside' : (document.activeElement.id || document.activeElement.tagName)");
};
const luminanceOf = ([red, green, blue]) => [red, green, blue].map((channel) => {
  const unit = channel / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}).reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
const contrastBetween = (first, second) => {
  const [light, dark] = [luminanceOf(first), luminanceOf(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};
const channelsOf = (css) => css.match(/[\d.]+/g).slice(0, 3).map(Number);

await check('clear controls: the start dialog is modal, keeps Tab inside and hides the page behind it from the keyboard', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP, '?test=1', { keepStartScreen: true });
  assert.equal(await evaluate("document.getElementById('start').hidden"), false);
  assert.equal(await evaluate("document.getElementById('start').getAttribute('aria-modal')"), 'true');
  assert.equal(await evaluate("document.getElementById('controls').inert"), true, 'the controls stayed reachable behind the dialog');
  const trail = [];
  for (let index = 0; index < 14; index += 1) trail.push(await tabAndRead());
  assert.ok(trail.every((place) => place === 'inside'), `Tab left the dialog: ${trail.join(' > ')}`);
  await press('Escape', 'Escape', 27);
  assert.equal(await evaluate("document.getElementById('start').hidden"), true);
  assert.equal(await evaluate("document.getElementById('controls').inert"), false, 'the controls stayed inert after the dialog closed');
});

await check('clear controls: Escape closes the strobe warning, the page behind it is inert and focus goes back to the strobe slider', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.querySelector('#presets [data-preset=party]').click(); document.getElementById('adjust-toggle').click(); true");
  await sleep(500);
  const slideFocused = () => evaluate("(() => { const strobe = document.getElementById('strobe'); strobe.focus(); strobe.value = '0.5'; strobe.dispatchEvent(new Event('input')); return true; })()");
  const focusId = () => evaluate("document.activeElement === document.body ? 'body' : document.activeElement.id");
  await slideFocused();
  assert.equal(await evaluate("document.getElementById('strobe-warning').hidden"), false);
  assert.equal(await evaluate("document.getElementById('controls').inert"), true, 'the page behind the warning stayed active');
  await press('Escape', 'Escape', 27);
  assert.equal(await evaluate("document.getElementById('strobe-warning').hidden"), true, 'Escape did not close the warning');
  assert.equal(await evaluate("Number(document.getElementById('strobe').value)"), 0);
  assert.equal(await evaluate("document.getElementById('controls').inert"), false);
  assert.equal(await focusId(), 'strobe', 'focus was lost after Escape');
  await slideFocused();
  await evaluate("document.getElementById('strobe-cancel').click(); true");
  assert.equal(await focusId(), 'strobe', 'focus was lost after Cancel');
});

await check('clear controls: digit keys and H do nothing to the page behind an open strobe warning', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.querySelector('#presets [data-preset=party]').click(); document.getElementById('adjust-toggle').click(); true");
  await sleep(500);
  await evaluate("(() => { const strobe = document.getElementById('strobe'); strobe.focus(); strobe.value = '0.5'; strobe.dispatchEvent(new Event('input')); return true; })()");
  assert.equal(await evaluate("document.getElementById('strobe-warning').hidden"), false);
  const pressOnDocument = (key) => evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true })); true`);
  await pressOnDocument('3');
  await sleep(300);
  await pressOnDocument('h');
  await sleep(300);
  assert.equal(await evaluate("document.querySelector('#presets [aria-pressed=true]').dataset.preset"), 'party', 'a digit key changed the preset behind the warning');
  assert.equal(await evaluate("document.getElementById('controls').hidden"), false, 'H hid the controls behind the warning');
  assert.equal(await evaluate("document.getElementById('strobe-warning').hidden"), false);
});

await check('clear controls: H still stops the strobe while the Music dialog is open and leaves the page alone', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate('quietBeamsTest.setLowPower(true)');
  await evaluate("document.querySelector('#presets [data-preset=party]').click(); document.getElementById('adjust-toggle').click(); true");
  await sleep(500);
  await evaluate("(() => { const strobe = document.getElementById('strobe'); strobe.value = '1'; strobe.dispatchEvent(new Event('input')); document.getElementById('strobe-ok').click(); return true; })()");
  await evaluate("document.getElementById('adjust-close').click(); true");
  await sleep(500);
  const flashes = () => evaluate('quietBeamsTest.strobeFlashes()');
  const before = await flashes();
  for (let attempt = 0; attempt < 100 && (await flashes()) - before < 2; attempt += 1) await sleep(100);
  assert.ok((await flashes()) - before >= 2, 'the strobe never flashed');
  await evaluate("document.getElementById('music-open').click(); true");
  assert.equal(await evaluate("document.getElementById('start').hidden"), false);
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); true");
  await sleep(300);
  const mark = await flashes();
  await sleep(3000);
  assert.equal(await flashes() - mark, 0, 'the strobe kept flashing behind the dialog');
  assert.equal(await evaluate("Number(document.getElementById('strobe').value)"), 0);
  assert.equal(await evaluate("document.getElementById('controls').hidden"), false, 'H hid the controls behind the dialog');
  assert.equal(await evaluate("document.getElementById('start').hidden"), false);
});

await check('clear controls: H stops the strobe from a dropdown but still types in a text box', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.querySelector('#presets [data-preset=party]').click(); document.getElementById('adjust-toggle').click(); true");
  await sleep(500);
  await evaluate("(() => { const strobe = document.getElementById('strobe'); strobe.value = '1'; strobe.dispatchEvent(new Event('input')); document.getElementById('strobe-ok').click(); return true; })()");
  const strobe = () => evaluate("Number(document.getElementById('strobe').value)");
  const pressH = (id) => evaluate(`(() => { const target = document.getElementById('${id}'); target.focus(); target.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); return true; })()`);
  assert.equal(await strobe(), 1);
  await pressH('custom-name');
  assert.equal(await strobe(), 1, 'H in a text box changed the strobe');
  await pressH('palette');
  assert.equal(await strobe(), 0, 'H in a dropdown did not stop the strobe');
  assert.match(await evaluate("document.querySelector('.keys').textContent"), /H hide controls and stop the strobe, except while typing in a box/);
});

await check('clear controls: the Record button keeps 4.5 to 1 contrast while recording', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate("document.getElementById('record').setAttribute('aria-pressed', 'true'); true");
  await sleep(RECORD_STYLE_SETTLE_MS);
  const { text, fill } = await evaluate("({ text: getComputedStyle(document.getElementById('record')).color, fill: getComputedStyle(document.getElementById('record'), '::before').backgroundColor })");
  const contrast = contrastBetween(channelsOf(text), channelsOf(fill));
  await evaluate("document.getElementById('record').setAttribute('aria-pressed', 'false'); true");
  assert.ok(contrast >= 4.5, `Record text ${text} on ${fill} is ${contrast.toFixed(2)} to 1`);
  return `${contrast.toFixed(2)} to 1`;
});

await check('strobe: off by default, warns before the first use, only in Party and Seeking, and Calm down or H turns it off', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  const slide = (value) => evaluate(`(() => { const strobe = document.getElementById('strobe'); strobe.value = '${value}'; strobe.dispatchEvent(new Event('input')); return true; })()`);
  const strobe = () => evaluate("Number(document.getElementById('strobe').value)");
  assert.equal(await evaluate("document.getElementById('strobe').disabled"), true, 'strobe allowed on Calm');
  await evaluate("document.querySelector('#presets [data-preset=party]').click(); true");
  assert.equal(await evaluate("document.getElementById('strobe').disabled"), false);
  assert.equal(await strobe(), 0);
  await slide(0.5);
  assert.equal(await evaluate("document.getElementById('strobe-warning').hidden"), false, 'no warning');
  assert.match(await evaluate("document.getElementById('strobe-warning').textContent"), /Strobe flashes can trigger seizures in people with photosensitive epilepsy\. Only turn it on if everyone watching is comfortable with it\./);
  assert.equal(await strobe(), 0, 'strobe turned on before OK');
  await evaluate("document.getElementById('strobe-cancel').click(); true");
  assert.equal(await strobe(), 0);
  await slide(0.5);
  await evaluate("document.getElementById('strobe-ok').click(); true");
  assert.equal(await strobe(), 0.5);
  await slide(1);
  assert.equal(await evaluate("document.getElementById('strobe-warning').hidden"), true, 'warned twice');
  assert.equal(await strobe(), 1);
  await evaluate("document.getElementById('calm-down').click(); true");
  assert.equal(await strobe(), 0, 'Calm down left the strobe on');
  await evaluate("document.querySelector('#presets [data-preset=party]').click(); true");
  await slide(1);
  await sleep(450);
  await press('h', 'KeyH', 72);
  assert.equal(await strobe(), 0, 'H left the strobe on');
});

await check('follow the music: the switch works on Party and Seeking only and cannot be forced on elsewhere', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  const state = () => evaluate("({ checked: document.getElementById('follow-music').checked, disabled: document.getElementById('follow-music').disabled })");
  for (const id of ['calm', 'autistic', 'adhd', 'audhd', 'focus']) {
    await evaluate(`document.querySelector('#presets [data-preset=${id}]').click(); true`);
    assert.deepEqual(await state(), { checked: false, disabled: true }, id);
  }
  for (const id of ['party', 'seeking']) {
    await evaluate(`document.querySelector('#presets [data-preset=${id}]').click(); true`);
    assert.deepEqual(await state(), { checked: true, disabled: false }, id);
  }
  await evaluate("document.querySelector('#presets [data-preset=calm]').click(); true");
  await evaluate("quietBeamsTest.prepare({ preset: 'calm', followMusic: true }); true");
  assert.deepEqual(await state(), { checked: false, disabled: true }, 'forced on Calm');
});

await check('strobe: a saved strobe is off after a reload, and a saved preset with a strobe asks first', async () => {
  const partyStrobe = { ...settingsFromPreset('party'), strobe: 1 };
  const custom = [{ id: 'custom-a', name: 'Rave', settings: partyStrobe }];
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate(`localStorage.setItem('quiet-beams.settings.v1', ${JSON.stringify(JSON.stringify(partyStrobe))}); localStorage.setItem('quiet-beams.custom.v1', ${JSON.stringify(JSON.stringify(custom))}); true`);
  await open(DESKTOP);
  const flashes = () => evaluate('quietBeamsTest.strobeFlashes()');
  const warningShown = () => evaluate("!document.getElementById('strobe-warning').hidden");
  const strobe = () => evaluate("Number(document.getElementById('strobe').value)");
  const flashesBefore = await flashes();
  await sleep(4000);
  assert.equal(await strobe(), 0, 'the saved strobe was restored');
  assert.equal(await flashes() - flashesBefore, 0, 'the saved strobe flashed with no warning');
  assert.equal(await warningShown(), false);
  await evaluate("document.querySelector('#custom-presets [data-custom]').click(); true");
  assert.equal(await warningShown(), true, 'no warning for a saved preset with a strobe');
  assert.equal(await strobe(), 0, 'the strobe came on before OK');
  await evaluate("document.getElementById('strobe-ok').click(); true");
  assert.equal(await strobe(), 1);
  assert.equal(await warningShown(), false);
  await evaluate("document.querySelector('#presets [data-preset=calm]').click(); true");
  await evaluate("document.querySelector('#custom-presets [data-custom]').click(); true");
  assert.equal(await warningShown(), false, 'asked a second time after OK');
  assert.equal(await strobe(), 1);
});

await check('strobe: the flash stays inside the brightness cap', async () => {
  await evaluate('localStorage.clear()');
  await open(DESKTOP);
  await evaluate('quietBeamsTest.setLowPower(false)');
  const cappedBrightness = 0.4;
  const settings = { ...settingsFromPreset('party'), style: 'show', brightness: cappedBrightness, reaction: 0, strobe: 1 };
  await evaluate(`quietBeamsTest.prepare(${JSON.stringify(settings)})`);
  const flashesBefore = await evaluate('quietBeamsTest.strobeFlashes()');
  const { peak } = await evaluate('quietBeamsTest.cellRun(10, 60, null, null, [0.1], false, [null])');
  const flashes = (await evaluate('quietBeamsTest.strobeFlashes()')) - flashesBefore;
  const capLuminance = cappedBrightness ** LINEAR_LIGHT_EXPONENT;
  assert.ok(flashes >= 2, `only ${flashes} strobe flashes in 10 s`);
  assert.ok(peak <= capLuminance * CAP_PIXEL_TOLERANCE, `peak ${peak.toFixed(4)} above the cap ${capLuminance.toFixed(4)}`);
  return `${flashes} flashes, peak ${peak.toFixed(3)}, cap ${capLuminance.toFixed(3)}`;
});

browser.close();
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
