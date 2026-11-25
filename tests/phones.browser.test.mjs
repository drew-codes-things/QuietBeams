import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { STYLES } from '../js/engine.js';
import { launchChrome, withTimeout, CHECK_TIMEOUT_MS } from './chrome.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'shots');
const WEB_PORT = 8770;
const DEBUG_PORT = 9338;
const SIZES = [[360, 740], [390, 844], [430, 932]];
const MIN_TARGET = 43.5;
const FRAME_SAMPLE_MS = 3000;
const SETTLE_MS = 1500;
const PRESS_TRANSITION_SETTLE_MS = 400;
const IPHONE_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const MEDIAN_FRAME_LIMIT_MS = 40;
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

mkdirSync(shots, { recursive: true });
const browser = await launchChrome(root, WEB_PORT, DEBUG_PORT);
const { send, evaluate, open } = browser;

const phone = (width, height) => ({ width, height, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0 } });
async function openPhone(width, height, query = '?test=1') {
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await open(phone(width, height), query);
}
const tap = async (selector) => {
  const box = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({ block: 'center' }); const rect = node.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [box] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(PRESS_TRANSITION_SETTLE_MS);
};
const targetReport = (width) => evaluate(`(() => {
  const bad = [];
  const visible = (node) => { const rect = node.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden'; };
  const nodes = [...document.querySelectorAll('button, select, summary, input[type=range], input[type=text], input[type=file], a.button, label.switch')].filter(visible);
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width < ${MIN_TARGET} || rect.height < ${MIN_TARGET}) bad.push(node.id || node.textContent.trim().slice(0, 24) + ' ' + Math.round(rect.width) + 'x' + Math.round(rect.height));
    if (rect.left < -0.5 || rect.right > ${width} + 0.5) bad.push((node.id || node.textContent.trim().slice(0, 24)) + ' outside the screen');
  }
  return { count: nodes.length, bad };
})()`);

for (const [portraitWidth, portraitHeight] of SIZES) {
  for (const [width, height] of [[portraitWidth, portraitHeight], [portraitHeight, portraitWidth]]) {
    const label = `${width}x${height} ${width < height ? 'portrait' : 'landscape'}`;
    await check(`phone ${label}: no horizontal scroll, touch targets of 44 px, a scrolling Adjust sheet and a tappable Pause`, async () => {
      await evaluate('localStorage.clear()').catch(() => {});
      await openPhone(width, height);
      assert.equal(await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
      let report = await targetReport(width);
      assert.deepEqual(report.bad, [], 'main controls');
      const before = await evaluate("document.getElementById('play-pause').textContent");
      await tap('#play-pause');
      assert.notEqual(await evaluate("document.getElementById('play-pause').textContent"), before, 'a touch tap did not toggle Pause');
      await sleep(450);
      await tap('#adjust-toggle');
      assert.equal(await evaluate("document.getElementById('adjust').hidden"), false);
      await evaluate("document.querySelectorAll('.group').forEach((node) => { node.open = true; }); true");
      await sleep(100);
      report = await targetReport(width);
      assert.deepEqual(report.bad, [], 'adjust controls');
      const sheet = await evaluate(`(() => {
        const panel = document.getElementById('adjust');
        const style = getComputedStyle(panel);
        const owner = style.overflowY === 'auto' || style.overflowY === 'scroll' ? panel : document.getElementById('controls');
        owner.scrollTop = owner.scrollHeight;
        const rect = owner.getBoundingClientRect();
        return { fixed: style.position, overflow: getComputedStyle(owner).overflowY, scrollable: owner.scrollHeight > owner.clientHeight, atEnd: owner.scrollTop + owner.clientHeight >= owner.scrollHeight - 1, top: rect.top, bottom: rect.bottom, height: innerHeight, pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      })()`);
      assert.ok(sheet.scrollable && sheet.atEnd, 'the panel does not scroll inside itself');
      assert.ok(sheet.top >= 0 && sheet.bottom <= sheet.height + 1, `panel runs off the screen (${sheet.top} to ${sheet.bottom} of ${sheet.height})`);
      assert.equal(sheet.pageScroll, 0);
      if (width < 720) assert.equal(sheet.fixed, 'fixed', 'the Adjust panel is not a bottom sheet');
      return `${report.count} controls checked, sheet ${sheet.fixed}`;
    });
  }
}

const frameStats = (milliseconds) => evaluate(`new Promise((resolve) => {
  const gaps = [];
  let last = null;
  const end = performance.now() + ${milliseconds};
  const step = (now) => {
    if (last !== null) gaps.push(now - last);
    last = now;
    if (now < end) requestAnimationFrame(step);
    else {
      gaps.sort((a, b) => a - b);
      const median = gaps[Math.floor(gaps.length / 2)];
      resolve({ frames: gaps.length, median, p95: gaps[Math.floor(gaps.length * 0.95)], fps: 1000 / median, lowPower: document.getElementById('stage').width <= innerWidth });
    }
  };
  requestAnimationFrame(step);
})`);

for (const [width, height] of [[360, 740], [390, 844], [430, 932], [844, 390]]) {
  await check(`phone ${width}x${height}: frame times in each style stay near 30 to 60 fps`, async () => {
    await evaluate('localStorage.clear()').catch(() => {});
    await openPhone(width, height);
    await evaluate("document.getElementById('play-pause').textContent === 'Play' && document.getElementById('play-pause').click(); true");
    const lines = [];
    for (const style of STYLES) {
      await evaluate(`document.querySelector('#styles [data-style=${style}]').click()`);
      await sleep(SETTLE_MS);
      const stats = await frameStats(FRAME_SAMPLE_MS);
      assert.ok(stats.median <= MEDIAN_FRAME_LIMIT_MS, `${style}: median frame ${stats.median.toFixed(1)} ms`);
      const cost = await evaluate(`(() => { quietBeamsTest.prepare(Object.assign(JSON.parse(localStorage.getItem('quiet-beams.settings.v1')), { style: '${style}' })); const start = performance.now(); quietBeamsTest.run(2, 60); return (performance.now() - start) / 120; })()`);
      lines.push(`${style} median ${stats.median.toFixed(1)} ms p95 ${stats.p95.toFixed(1)} ms ${stats.fps.toFixed(0)} fps, draw cost ${cost.toFixed(1)} ms per frame`);
    }
    return lines.join('; ');
  });
}

await check('phone 390x844: screenshots of each style for the README', async () => {
  await evaluate('localStorage.clear()').catch(() => {});
  await openPhone(390, 844);
  for (const style of STYLES) {
    await evaluate(`(() => { quietBeamsTest.prepare({ preset: 'seeking', style: '${style}', reaction: 0.6, particles: true }); quietBeamsTest.run(3, 30); document.getElementById('hide-everything').click(); return true; })()`);
    await sleep(700);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, `phone-${style}.png`), Buffer.from(data, 'base64'));
    await evaluate("document.getElementById('show-controls').click(); true");
    await sleep(500);
  }
});

await check('on a phone the computer and tab sound option is not offered, and the mic option explains itself', async () => {
  await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_AGENT });
  await openPhone(390, 844);
  const options = await evaluate("[...document.querySelectorAll('#source option')].map((node) => node.value)");
  assert.deepEqual(options, ['builtin', 'mic', 'file']);
  await evaluate("(() => { const source = document.getElementById('source'); source.value = 'mic'; source.dispatchEvent(new Event('change')); return true; })()");
  assert.match(await evaluate("document.getElementById('source-help').textContent"), /microphone/i);
  await send('Emulation.setUserAgentOverride', { userAgent: '' });
});

await check('the first tap unlocks audio and returning to the tab resumes it', async () => {
  await openPhone(390, 844);
  await evaluate("globalThis.unlocks = 0; const original = AudioContext.prototype.resume; AudioContext.prototype.resume = function () { unlocks += 1; return original.call(this); }; true");
  await tap('#play-pause');
  assert.notEqual(await evaluate("quietBeamsTest.audioHub() === null"), true, 'no audio hub after the first tap');
  const state = await evaluate('quietBeamsTest.audioHub().context.state');
  assert.ok(['running', 'suspended'].includes(state), state);
  await evaluate("quietBeamsTest.audioHub().context.suspend().then(() => true)");
  await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await sleep(300);
  assert.equal(await evaluate('quietBeamsTest.audioHub().context.state'), 'running');
  assert.ok((await evaluate('unlocks')) >= 1, 'returning to the tab did not ask the audio context to resume');
});

await check('the home screen files are present and the manifest names the app and start page', async () => {
  const manifest = await evaluate("fetch('manifest.webmanifest').then((response) => response.json())");
  assert.equal(manifest.name, 'Quiet Beams');
  assert.equal(manifest.start_url, './');
  assert.ok(['fullscreen', 'standalone'].includes(manifest.display));
  for (const icon of manifest.icons) assert.equal((await evaluate(`fetch(${JSON.stringify(icon.src)}).then((response) => response.status)`)), 200, icon.src);
  assert.equal(await evaluate("fetch('apple-touch-icon.png').then((response) => response.status)"), 200);
  assert.equal(await evaluate("Boolean(document.querySelector('link[rel=apple-touch-icon]'))"), true);
});

browser.close();
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
