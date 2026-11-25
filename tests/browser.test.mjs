import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMITS } from '../js/engine.js';
import { PRESETS } from '../js/presets.js';
import { settingsFromPreset } from '../js/settings.js';
import { WCAG_LUMINANCE_STEP, MAX_FLASHES_PER_SECOND, worstFlashesPerSecond, largestStep } from './flashcounter.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shotsDirectory = join(root, 'shots');
const WEB_PORT = 8765;
const DEBUG_PORT = 9333;
const SAMPLE_FPS = 30;
const RUN_SECONDS = 20;
const STRICT_STEP = 0.005;
const STRICT_MAX_FLASHES = 2;
const DESKTOP = { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };

const children = [];
const spawnQuiet = (command, args) => {
  const child = spawn(command, args, { stdio: 'ignore' });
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
  try {
    const detail = await run();
    results.push(`ok   ${name}${detail ? `  ${detail}` : ''}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
}

async function main() {
  mkdirSync(shotsDirectory, { recursive: true });
  spawnQuiet('python3', ['-m', 'http.server', String(WEB_PORT), '--bind', '127.0.0.1', '--directory', root]);
  const profile = mkdtempSync(join(tmpdir(), 'quiet-beams-chrome-'));
  spawnQuiet('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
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
      if (await evaluate('Boolean(globalThis.quietBeamsTest)').catch(() => false)) return;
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

  await check('real canvas pixels, party motion and palette sweep at extremes', async () => {
    let worst = '';
    for (const motion of ['sweep', 'fan', 'orbit', 'drift', 'wave']) {
      for (const palette of ['cool', 'vivid', 'warm', 'aurora']) {
        const settings = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, motion, palette };
        const series = await evaluate(`(() => { quietBeamsTest.prepare(${JSON.stringify(settings)}); return quietBeamsTest.run(10, ${SAMPLE_FPS}); })()`);
        worst = assertSafe(series, `${motion}/${palette}`);
      }
    }
    return worst;
  });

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

  await check('no console errors or exceptions in the page', async () => {
    assert.deepEqual(problems, []);
  });

  socket.close();
  console.log(results.join('\n'));
  console.log(`\n${results.length - failures} passed, ${failures} failed`);
}

main()
  .catch((error) => {
    failures += 1;
    console.log(results.join('\n'));
    console.error(error);
  })
  .finally(() => {
    children.forEach((child) => child.kill());
    process.exit(failures === 0 ? 0 : 1);
  });
