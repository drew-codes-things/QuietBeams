import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMITS } from '../js/engine.js';
import { STORAGE_KEY, settingsFromPreset } from '../js/settings.js';
import { PLAYING_APPLY_GAP_MS, SETTINGS_APPLY_GAP_MS } from '../js/sync.js';
import { createRelay } from '../relay/relay.mjs';
import { MAX_FLASHES_PER_SECOND } from './flashcounter.mjs';
import { DESKTOP, launchChrome, withTimeout, CHECK_TIMEOUT_MS } from './chrome.mjs';
import { PIXEL_PROBE } from './pixelprobe.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'shots');
const WEB_PORT = 19300;
const HOST_DEBUG_PORT = 19301;
const FOLLOWER_DEBUG_PORT = 19302;
const NO_RELAY_WEB_PORT = 19303;
const NO_RELAY_DEBUG_PORT = 19304;
const ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const SYNC_SETTLE_MS = 30000;
const CLOCK_POLL_MS = 250;
const SYNC_VIEW = Object.freeze({ width: 640, height: 360, deviceScaleFactor: 1, mobile: false });
const STIMULUS_MS = 4000;
const LEAD_IN_MS = 500;
const CLOCK_TOLERANCE = 0.15;
const FRAME_TOLERANCE = 0.2;
const CONTROL_SHARE = 0.4;
const CONTROL_LEAD_MS = 3000;
const FRAME_PAIRS = 5;
const FRAME_PAIR_GAP_MS = 300;
const GRAB_WITH_CLOCK = '({ grid: grabGrid(), clock: quietBeamsTest.clock() })';
const CAP_TOLERANCE = 1.1;
const CHANNEL_SLACK = 3;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } };
const MIN_TARGET = 43.5;
const CONTENT_TYPES = Object.freeze({ '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain' });

const GRID_WIDTH = 128;
const GRID_HEIGHT = 72;
const BLOCK_SIZE = 8;

const GRID = `globalThis.grabGrid = () => {
  const width = ${GRID_WIDTH}, height = ${GRID_HEIGHT};
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(document.getElementById('stage'), 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const linear = (value) => { const unit = value / 255; return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; };
  const light = [];
  for (let index = 0; index < data.length; index += 4) light.push(0.2126 * linear(data[index]) + 0.7152 * linear(data[index + 1]) + 0.0722 * linear(data[index + 2]));
  return light;
};
globalThis.brightestChannel = () => {
  const stage = document.getElementById('stage');
  const canvas = document.createElement('canvas');
  canvas.width = stage.width;
  canvas.height = stage.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(stage, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let highest = 0;
  for (let index = 0; index < data.length; index += 4) highest = Math.max(highest, data[index], data[index + 1], data[index + 2]);
  return highest;
};
globalThis.cspViolations = globalThis.cspViolations || [];
document.addEventListener('securitypolicyviolation', (event) => globalThis.cspViolations.push(event.violatedDirective));
true;`;

const results = [];
let failures = 0;
async function check(name, run) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try {
    const detail = await withTimeout(Promise.resolve().then(run), CHECK_TIMEOUT_MS, name);
    results.push(`ok   ${name}${detail ? `  ${detail}` : ''}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
  console.log(results[results.length - 1]);
}

async function serveFile(request, response) {
  const path = normalize(decodeURIComponent(new URL(request.url, ORIGIN).pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, path.endsWith('/') ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    response.end(body);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain' });
    response.end('Not Found\n');
  }
}

const relay = createRelay({ origins: [ORIGIN], log: () => {}, limits: { connectionsPerIpPerWindow: 1000, roomsPerIpPerWindow: 1000, joinsPerIpPerWindow: 1000, maxConnectionsPerIp: 64 } });
const site = createServer(serveFile);
site.on('upgrade', relay.handleUpgrade);
await new Promise((resolve) => site.listen(WEB_PORT, '127.0.0.1', resolve));

const hostBrowser = await launchChrome(root, WEB_PORT, HOST_DEBUG_PORT, { serve: false });
const followerBrowser = await launchChrome(root, WEB_PORT, FOLLOWER_DEBUG_PORT, { serve: false });
const host = hostBrowser.evaluate;
const follower = followerBrowser.evaluate;

async function waitUntil(evaluate, expression, label, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await evaluate(expression).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`${label} did not happen within ${timeout} ms`);
}

async function openPage(browser, { viewport = DESKTOP, query = '?test=1', storedSettings = null, reducedMotion = false } = {}) {
  await browser.send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' }] });
  await browser.open(viewport, '?test=1');
  await browser.evaluate('localStorage.clear(); true');
  if (storedSettings) await browser.evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify(storedSettings))}); true`);
  await browser.send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  await browser.open(viewport, query);
  await browser.evaluate('quietBeamsTest.setLowPower(true)');
  await browser.evaluate(PIXEL_PROBE);
  await browser.evaluate(GRID);
}

async function startHosting(settings = settingsFromPreset('party'), viewport = DESKTOP) {
  await openPage(hostBrowser, { storedSettings: settings, viewport });
  await host("document.getElementById('together').click(); true");
  await waitUntil(host, "document.getElementById('together-chip').textContent === 'Watching together, 1 person'", 'hosting');
  const link = await host("document.getElementById('together-link').value");
  return new URL(link).hash.slice('#sync='.length);
}

async function joinAsFollower(code, options = {}) {
  await openPage(followerBrowser, { ...options, query: `?test=1#sync=${code}` });
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining');
}

async function leaveBoth() {
  await follower("document.getElementById('together-leave').hidden || document.getElementById('together-leave').click(); true").catch(() => {});
  await host("document.getElementById('together-leave').click(); true").catch(() => {});
  await sleep(300);
}

async function waitForClocksToMeet() {
  const end = Date.now() + SYNC_SETTLE_MS;
  let reading;
  do {
    const [hostClock, followerClock] = await Promise.all([host('quietBeamsTest.clock()'), follower('quietBeamsTest.clock()')]);
    const settled = await follower('quietBeamsTest.dip() > 0.99');
    reading = { clockGap: Math.abs(hostClock.time - followerClock.time), hostClock, followerClock };
    if (settled && reading.clockGap < CLOCK_TOLERANCE) return reading;
    await sleep(CLOCK_POLL_MS);
  } while (Date.now() < end);
  return reading;
}

const meanOf = (values) => values.reduce((total, value) => total + value, 0) / values.length;
function blocksOf(grid) {
  const columns = GRID_WIDTH / BLOCK_SIZE;
  const rows = GRID_HEIGHT / BLOCK_SIZE;
  const blocks = new Array(columns * rows).fill(0);
  grid.forEach((value, index) => {
    const block = Math.floor(Math.floor(index / GRID_WIDTH) / BLOCK_SIZE) * columns + Math.floor((index % GRID_WIDTH) / BLOCK_SIZE);
    blocks[block] += value / (BLOCK_SIZE * BLOCK_SIZE);
  });
  return blocks;
}

const medianOf = (values) => [...values].sort((first, second) => first - second)[Math.floor(values.length / 2)];
const meanAbsoluteGap = (first, second) => meanOf(first.map((value, index) => Math.abs(value - second[index])));

async function measureFollower(stimulus) {
  await follower('probe.start(); true');
  await sleep(LEAD_IN_MS);
  await host(`globalThis.stimulus = ${stimulus}; true`);
  await sleep(STIMULUS_MS);
  await host('clearInterval(globalThis.stimulus); true');
  return follower('probe.stop()');
}

await check('with sync off nothing connects to the relay', async () => {
  await openPage(hostBrowser);
  await sleep(1500);
  const stats = relay.stats();
  assert.equal(stats.connections, 0);
  assert.equal(stats.roomsOpened, 0);
  assert.equal(await host("document.getElementById('together-bar').hidden"), true);
  assert.equal(await host("document.getElementById('together').hidden"), false);
});

await check('the host gets a 10 character room code and a link, under the content security policy with the WebSocket host named', async () => {
  const code = await startHosting();
  assert.match(code, /^[0-9A-Z]{10}$/);
  assert.match(await host("document.getElementById('together-code').textContent"), /^Room code [0-9A-Z]{5}-[0-9A-Z]{5}$/);
  assert.equal(await host('document.getElementById(\'adjust\').hidden'), false);
  assert.equal(await host("document.getElementById('together-group').open"), true);
  assert.deepEqual(await host('globalThis.cspViolations'), []);
  const csp = await host('document.querySelector(\'meta[http-equiv="Content-Security-Policy"]\').content');
  assert.match(csp, /connect-src 'self' wss:\/\/quietbeams\.drew-gnr\.xyz;/);
  await leaveBoth();
  return code;
});

await check('a follower opening the link follows: two people, own look controls paused, a note and Stop following', async () => {
  const code = await startHosting();
  await joinAsFollower(code, { storedSettings: settingsFromPreset('autistic') });
  await waitUntil(host, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'host count');
  assert.equal(await follower("document.getElementById('together-follow-note').hidden"), false);
  assert.equal(await follower("document.getElementById('together-leave').textContent"), 'Stop following');
  assert.equal(await follower("document.querySelector('#presets button').disabled"), true);
  assert.equal(await follower("document.getElementById('brightness').disabled"), true);
  assert.equal(await follower("document.getElementById('volume').disabled"), false);
  assert.equal(await follower("document.getElementById('calm-down').disabled"), false);
  await waitUntil(follower, "document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset === 'party'", 'party on the follower');
  await host("document.querySelector('[data-preset=\"seeking\"]').click(); true");
  await waitUntil(follower, "document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset === 'seeking'", 'seeking on the follower', 3000);
  await follower("document.querySelector('[data-preset=\"calm\"]').click(); probe.key('1'); true");
  await sleep(300);
  assert.equal(await follower("document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset"), 'seeking', 'the follower changed its own look while following');
  await follower("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset === 'autistic'", 'own settings back');
  const stored = JSON.parse(await follower(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`));
  assert.equal(stored.preset, 'autistic', 'the host settings were saved over the follower settings');
  await waitUntil(host, "document.getElementById('together-chip').textContent === 'Watching together, 1 person'", 'host count back to 1');
  await leaveBoth();
});

for (const [label, settings] of [['party, lasers', settingsFromPreset('party')], ['adhd, ambient wallpaper', { ...settingsFromPreset('adhd'), style: 'ambient' }], ['seeking, ring bars', { ...settingsFromPreset('seeking'), style: 'rings' }]]) {
  await check(`two pages in sync draw the same picture, ${label}`, async () => {
    const code = await startHosting(settings, SYNC_VIEW);
    await sleep(3000);
    await joinAsFollower(code, { storedSettings: settingsFromPreset('calm'), viewport: SYNC_VIEW });
    const joinedAt = Date.now();
    const { clockGap, hostClock, followerClock } = await waitForClocksToMeet();
    assert.ok(clockGap < CLOCK_TOLERANCE, `scene clocks still differ by ${clockGap.toFixed(3)} after ${SYNC_SETTLE_MS} ms (host ${hostClock.time.toFixed(2)}, follower ${followerClock.time.toFixed(2)}), ${JSON.stringify(await follower('quietBeamsTest.syncStats()'))}`);
    const meetSeconds = (Date.now() - joinedAt) / 1000;
    const earlier = await host('grabGrid()');
    await sleep(CONTROL_LEAD_MS);
    const pairs = [];
    for (let index = 0; index < FRAME_PAIRS; index += 1) {
      const [hostShot, followerShot] = await Promise.all([host(GRAB_WITH_CLOCK), follower(GRAB_WITH_CLOCK)]);
      const hostBlocks = blocksOf(hostShot.grid);
      const hostMean = meanOf(hostBlocks);
      pairs.push({
        gap: meanAbsoluteGap(hostBlocks, blocksOf(followerShot.grid)) / hostMean,
        control: meanAbsoluteGap(hostBlocks, blocksOf(earlier)) / hostMean,
        clocks: [hostShot.clock.time - followerShot.clock.time, hostShot.clock.hue - followerShot.clock.hue, hostShot.clock.pulse - followerShot.clock.pulse].map((value) => Number(value.toFixed(3))),
      });
      await sleep(FRAME_PAIR_GAP_MS);
    }
    const gap = medianOf(pairs.map((pair) => pair.gap));
    const control = medianOf(pairs.map((pair) => pair.control));
    const [hostState, followerState] = await Promise.all([host('quietBeamsTest.syncStats()'), follower('quietBeamsTest.syncStats()')]);
    assert.equal(hostState.lowPower, followerState.lowPower, 'one page switched to low power drawing');
    assert.ok(gap < FRAME_TOLERANCE, `the follower frame differs by a median ${(gap * 100).toFixed(1)} percent of the mean light (host 3 s earlier ${(control * 100).toFixed(1)} percent), gaps ${JSON.stringify(pairs.map((pair) => [Number(pair.gap.toFixed(3)), ...pair.clocks]))}`);
    assert.ok(gap < control * CONTROL_SHARE, `the follower frame (${(gap * 100).toFixed(1)} percent) is not much closer than the host 3 s earlier (${(control * 100).toFixed(1)} percent)`);
    await leaveBoth();
    return `clocks met after ${meetSeconds.toFixed(1)} s with a gap of ${clockGap.toFixed(3)}, frame gap ${(gap * 100).toFixed(1)} percent, host 3 s earlier ${(control * 100).toFixed(1)} percent`;
  });
}

await check('a follower that cannot keep exact time follows the look and play and pause only, and says so', async () => {
  const code = await startHosting(settingsFromPreset('party'));
  await joinAsFollower(code, { storedSettings: settingsFromPreset('calm') });
  assert.equal(await follower("document.getElementById('together-time-note').hidden"), true);
  await follower('quietBeamsTest.followLookOnly(); true');
  assert.equal(await follower("document.getElementById('together-time-note').hidden"), false);
  assert.equal(await follower('quietBeamsTest.syncStats().target'), null, 'the clock is still being chased');
  await host("document.querySelector('[data-preset=\"seeking\"]').click(); true");
  await waitUntil(follower, "document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset === 'seeking'", 'the look still followed', 3000);
  await host("document.getElementById('play-pause').click(); true");
  await waitUntil(follower, "document.getElementById('play-pause').textContent === 'Play'", 'pause still followed', 3000);
  await follower("document.getElementById('together-leave').click(); true");
  assert.equal(await follower("document.getElementById('together-time-note').hidden"), true);
  await leaveBoth();
});

await check('flashing checks on the follower: steady, Party and Calm every 100 ms, play and pause every 100 ms, joining late', async () => {
  const code = await startHosting(settingsFromPreset('party'));
  await sleep(4000);
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('calm') });
  await follower('probe.start(); true');
  await follower(`location.hash = '#sync=${code}'; true`);
  await sleep(SYNC_SETTLE_MS);
  const joining = await follower('probe.stop()');
  const steady = await measureFollower('null');
  const before = await follower('quietBeamsTest.syncStats()');
  const presets = await measureFollower("setInterval(() => { globalThis.flip = !globalThis.flip; document.querySelector(globalThis.flip ? '[data-preset=\"calm\"]' : '[data-preset=\"party\"]').click(); }, 100)");
  const afterPresets = await follower('quietBeamsTest.syncStats()');
  await sleep(1500);
  const playPause = await measureFollower("setInterval(() => document.getElementById('play-pause').dispatchEvent(new MouseEvent('click')), 100)");
  const afterPlay = await follower('quietBeamsTest.syncStats()');
  const cap = steady.meanLumMax * CAP_TOLERANCE;
  for (const [name, result] of [['joining late', joining], ['steady', steady], ['party and calm every 100 ms', presets], ['play and pause every 100 ms', playPause]]) {
    assert.ok(result.synchronousFlashesPerSecond <= MAX_FLASHES_PER_SECOND, `${name}: ${result.synchronousFlashesPerSecond} flashes per second`);
    if (name !== 'joining late') assert.ok(result.meanLumMax <= cap, `${name}: mean light peaked at ${result.meanLumMax}, above ${cap.toFixed(4)}`);
  }
  const settingChanges = afterPresets.settingsApplied - before.settingsApplied;
  const playChanges = afterPlay.playingApplied - afterPresets.playingApplied;
  assert.ok(settingChanges <= (STIMULUS_MS + LEAD_IN_MS) / SETTINGS_APPLY_GAP_MS + 1, `${settingChanges} setting changes applied`);
  assert.ok(playChanges <= (STIMULUS_MS + LEAD_IN_MS) / PLAYING_APPLY_GAP_MS + 1, `${playChanges} play or pause changes applied`);
  await leaveBoth();
  return `flashes/s joining ${joining.synchronousFlashesPerSecond}, steady ${steady.synchronousFlashesPerSecond}, presets ${presets.synchronousFlashesPerSecond}, play/pause ${playPause.synchronousFlashesPerSecond}; changes applied ${settingChanges} settings, ${playChanges} play/pause`;
});

await check('a hostile host cannot push past the follower caps: values clamped, unknown fields dropped, pixels under the brightness cap', async () => {
  const { openSocket } = await import('./wsclient.mjs');
  const rawHost = await openSocket(WEB_PORT, { origin: ORIGIN });
  rawHost.sendJson({ type: 'host' });
  const { code } = await rawHost.next();
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('calm'), query: `?test=1#sync=${code}` });
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining a raw host');
  const hostile = {
    type: 'state', playing: true, evil: 'text',
    settings: { ...settingsFromPreset('party'), brightness: 9, speed: 50, beams: 999, motionAmount: 7, dimness: -3, palette: 'blood', sound: true, volume: 1, strobe: 1 },
    clock: { time: 5, hue: 0.2, pulse: 0.1, rate: 90, hueRate: 5, pulseRate: 40, speedBoost: 30, scale: 5 },
  };
  const expected = { brightness: String(LIMITS.brightness.max), speed: String(LIMITS.speed.max), beams: String(LIMITS.beams.max), motionAmount: String(LIMITS.motionAmount.max), dimness: String(LIMITS.dimness.min), palette: 'vivid', sound: false };
  const shownSettings = "({ brightness: document.getElementById('brightness').value, speed: document.getElementById('speed').value, beams: document.getElementById('beams').value, motionAmount: document.getElementById('motionAmount').value, dimness: document.getElementById('dimness').value, palette: document.getElementById('palette').value, sound: document.getElementById('sound').checked })";
  for (let index = 0; index < 5; index += 1) {
    rawHost.sendJson(hostile);
    await sleep(200);
  }
  await sleep(1000);
  assert.deepEqual(await follower(shownSettings), expected, 'through the relay');
  rawHost.sendJson({ ...hostile, settings: settingsFromPreset('calm') });
  await waitUntil(follower, "document.getElementById('palette').value === 'ocean'", 'calm through the relay');
  for (let index = 0; index < 20; index += 1) await follower(`quietBeamsTest.receiveSync(${JSON.stringify(JSON.stringify(hostile))}); true`);
  await sleep(4000);
  assert.deepEqual(await follower(shownSettings), expected, 'straight into the page');
  const clock = await follower('quietBeamsTest.clock()');
  assert.ok(clock.rate <= LIMITS.speed.max + 1e-6, `scene rate ${clock.rate}`);
  assert.ok(clock.pulseRate <= LIMITS.pulseHz.max + 1e-6 && clock.hueRate <= LIMITS.hueRate.max + 1e-6);
  const brightest = await follower('brightestChannel()');
  assert.ok(brightest <= Math.round(LIMITS.brightness.max * 255) + CHANNEL_SLACK, `a pixel channel reached ${brightest}`);
  await follower('quietBeamsTest.receiveSync(\'{"type":"ended","reason":"visit evil.example"}\'); true');
  assert.equal(await follower("document.getElementById('together-bar').hidden"), false, 'a malformed end message was obeyed');
  await follower("document.getElementById('together-leave').click(); true");
  rawHost.end();
  return `brightest channel ${brightest}, rate ${clock.rate.toFixed(3)}`;
});

await check('reduced motion on the follower wins: it stays paused while the host plays until the follower presses Play', async () => {
  const code = await startHosting(settingsFromPreset('party'));
  await joinAsFollower(code, { reducedMotion: true });
  await sleep(3000);
  assert.equal(await follower("document.getElementById('play-pause').textContent"), 'Play');
  const first = await follower('quietBeamsTest.clock().time');
  await sleep(1500);
  assert.equal(await follower('quietBeamsTest.clock().time'), first, 'the follower scene moved without the follower pressing Play');
  assert.equal(await follower("document.getElementById('reaction').max"), '0.2');
  await follower("document.getElementById('play-pause').click(); true");
  await sleep(1500);
  assert.ok((await follower('quietBeamsTest.clock().time')) > first, 'Play did not start the follower');
  await host("document.getElementById('play-pause').click(); true");
  await waitUntil(follower, "document.getElementById('play-pause').textContent === 'Play'", 'host pause reaching the follower');
  await host("document.getElementById('play-pause').click(); true");
  await sleep(2000);
  assert.equal(await follower("document.getElementById('play-pause').textContent"), 'Play', 'the host restarted motion on a reduced motion follower');
  await leaveBoth();
});

await check('Calm down on a follower stops following and calms the picture', async () => {
  const code = await startHosting(settingsFromPreset('party'));
  await joinAsFollower(code);
  await follower("document.getElementById('calm-down').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'leaving on Calm down');
  assert.equal(await follower("document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset"), 'calm');
  await waitUntil(host, "document.getElementById('together-chip').textContent === 'Watching together, 1 person'", 'host count');
  await leaveBoth();
});

await check('when the host leaves the follower is told and gets its own settings back', async () => {
  const code = await startHosting(settingsFromPreset('party'));
  await joinAsFollower(code, { storedSettings: settingsFromPreset('focus') });
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-status').textContent.startsWith('The host stopped sharing')", 'the end message');
  assert.equal(await follower("document.getElementById('together-bar').hidden"), true);
  assert.ok(await follower("document.getElementById('together-notice').getClientRects().length") > 0, 'the end message is not visible on the page');
  assert.equal(await follower('location.hash'), '');
  await waitUntil(follower, "document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset === 'focus'", 'own settings back');
});

await check('a link to a room that ended says so on the page and opens the start screen', async () => {
  await followerBrowser.send('Page.navigate', { url: 'about:blank' });
  await sleep(150);
  await followerBrowser.open(DESKTOP, '?test=1#sync=ABCDEFGHJK', { keepStartScreen: true });
  await waitUntil(follower, "document.getElementById('together-status').textContent.startsWith('That room')", 'the no-room message');
  const report = await follower(`({ noticeBoxes: document.getElementById('together-notice').getClientRects().length, notice: document.getElementById('together-notice').textContent, startHidden: document.getElementById('start').hidden, startStatus: document.getElementById('start-status').textContent })`);
  assert.ok(report.noticeBoxes > 0, 'the message is not on the page');
  assert.match(report.notice, /That room was not found/);
  assert.equal(report.startHidden, false, 'the start screen did not open');
  assert.match(report.startStatus, /That room was not found/);
});

await check('focus lands on Leave after Watch together and on Watch together after Leave', async () => {
  await openPage(hostBrowser, { storedSettings: settingsFromPreset('calm') });
  const focusId = () => host("document.activeElement === document.body ? 'body' : document.activeElement.id");
  await host("document.getElementById('together').focus(); document.getElementById('together').click(); true");
  await waitUntil(host, "document.getElementById('together-chip').textContent === 'Watching together, 1 person'", 'hosting');
  await sleep(300);
  assert.equal(await focusId(), 'together-leave');
  await host("document.getElementById('together-leave').click(); true");
  await sleep(300);
  assert.equal(await focusId(), 'together');
});

await check('a ninth person is told the room is full', async () => {
  const code = await startHosting();
  const { openSocket } = await import('./wsclient.mjs');
  const extras = [];
  for (let index = 0; index < 7; index += 1) {
    const socket = await openSocket(WEB_PORT, { origin: ORIGIN });
    socket.sendJson({ type: 'join', code });
    await socket.next();
    extras.push(socket);
  }
  await openPage(followerBrowser, { query: `?test=1#sync=${code}` });
  await waitUntil(follower, "document.getElementById('together-status').textContent.startsWith('That room is full')", 'the full message');
  extras.forEach((socket) => socket.end());
  await leaveBoth();
});

await check('the phone bottom sheet shows the chip, Leave, the code and the link inside the screen with 44 px targets', async () => {
  await hostBrowser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await startHostingOnPhone();
  const report = await host(`(() => {
    const nodes = ['together-chip', 'together-leave', 'together-code', 'together-link', 'together-copy'].map((id) => document.getElementById(id));
    return nodes.map((node) => { node.scrollIntoView({ block: 'nearest' }); const rect = node.getBoundingClientRect(); return { id: node.id, left: rect.left, right: rect.right, height: rect.height, shown: rect.width > 0 }; });
  })()`);
  for (const entry of report) {
    assert.ok(entry.shown, `${entry.id} is not shown`);
    assert.ok(entry.left >= -0.5 && entry.right <= PHONE.width + 0.5, `${entry.id} is outside the screen`);
  }
  for (const id of ['together-leave', 'together-copy']) assert.ok(report.find((entry) => entry.id === id).height >= MIN_TARGET, `${id} is shorter than 44 px`);
  assert.equal(await host('document.documentElement.scrollWidth <= window.innerWidth'), true);
  mkdirSync(shots, { recursive: true });
  const { data } = await hostBrowser.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, 'phone-together.png'), Buffer.from(data, 'base64'));
  await hostBrowser.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await leaveBoth();
});

async function startHostingOnPhone() {
  await openPage(hostBrowser, { viewport: PHONE, storedSettings: settingsFromPreset('calm') });
  await host("document.getElementById('together').click(); true");
  await waitUntil(host, "document.getElementById('together-chip').textContent === 'Watching together, 1 person'", 'hosting on a phone');
}

const partyStrobe = { ...settingsFromPreset('party'), style: 'show', speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, reaction: LIMITS.reaction.max };
const flashesOver = async (page, milliseconds) => {
  const before = await page('quietBeamsTest.strobeFlashes()');
  await sleep(milliseconds);
  return (await page('quietBeamsTest.strobeFlashes()')) - before;
};
const waitForFlashes = async (page, count, timeout = 20000) => {
  const before = await page('quietBeamsTest.strobeFlashes()');
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if ((await page('quietBeamsTest.strobeFlashes()')) - before >= count) return true;
    await sleep(100);
  }
  return false;
};
const turnStrobeOn = async (page) => {
  await page("(() => { const strobe = document.getElementById('strobe'); strobe.value = '1'; strobe.dispatchEvent(new Event('input')); return true; })()");
  await page("document.getElementById('strobe-ok').click(); true");
  await waitUntil(page, "Number(document.getElementById('strobe').value) === 1", 'the strobe turning on');
};
const noteShown = (page) => page("!document.getElementById('together-strobe-note').hidden");
const allowStrobeHere = async () => {
  await follower("document.getElementById('together-strobe-allow').click(); true");
  await follower("document.getElementById('strobe-ok').click(); true");
};
const activeId = (page) => page("document.activeElement === document.body ? 'body' : document.activeElement.id");

await check('strobe at Party maximums on the host reaches a Party follower only after it allows it, and never a Calm follower', async () => {
  for (const [ownPreset, shouldStrobe] of [['calm', false], ['party', true]]) {
    const code = await startHosting(partyStrobe);
    await turnStrobeOn(host);
    await joinAsFollower(code, { storedSettings: settingsFromPreset(ownPreset) });
    await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", `${ownPreset} follower receiving the strobe setting`, 15000);
    assert.ok(await waitForFlashes(host, 2), 'the host never flashed');
    assert.equal(await flashesOver(follower, 4000), 0, `a ${ownPreset} follower strobed with no consent`);
    assert.equal(await follower("!document.getElementById('strobe-warning').hidden"), false, 'the warning opened by itself');
    assert.equal(await noteShown(follower), shouldStrobe, `${ownPreset} note`);
    if (shouldStrobe) {
      assert.match(await follower("document.getElementById('together-strobe-note').textContent"), /The host turned on the strobe\. It is off on this device\./);
      await follower("document.getElementById('together-strobe-allow').click(); true");
      assert.equal(await follower("!document.getElementById('strobe-warning').hidden"), true, 'Allow strobe here did not open the warning');
      assert.equal(await flashesOver(follower, 3000), 0, 'the strobe came on before OK');
      await follower("document.getElementById('strobe-ok').click(); true");
      assert.ok(await waitForFlashes(follower, 2), 'the allowed strobe never flashed');
      assert.equal(await noteShown(follower), false);
    }
    await leaveBoth();
  }
});

await check('H on a follower keeps the strobe off after following ends and withdraws consent for the next room', async () => {
  const code = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('party') });
  await turnStrobeOn(follower);
  await follower(`location.hash = '#sync=${code}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining');
  await waitUntil(follower, "document.getElementById('strobe').disabled", 'following locks the strobe slider');
  assert.equal(await flashesOver(follower, 4000), 0, 'consent given before the room carried into it');
  await allowStrobeHere();
  assert.ok(await waitForFlashes(follower, 2), 'the allowed follower did not strobe');
  await follower("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); true");
  assert.equal(await flashesOver(follower, 3000), 0, 'H did not stop the strobe while following');
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'the follower leaving');
  assert.equal(await follower("Number(document.getElementById('strobe').value)"), 0, 'the strobe came back when following ended');
  assert.equal(await flashesOver(follower, 3000), 0, 'the strobe flashed again after following ended');
  const second = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await follower(`location.hash = '#sync=${second}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining the second room');
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the second host strobe arriving', 15000);
  assert.equal(await flashesOver(follower, 5000), 0, 'the strobe came back in the next room with no question');
  assert.equal(await noteShown(follower), true);
  await leaveBoth();
});

await check('allowing the strobe in one room does not carry into the next, and consent given before a room is kept after it', async () => {
  const first = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('party') });
  await follower(`location.hash = '#sync=${first}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining');
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the host strobe arriving', 15000);
  await allowStrobeHere();
  assert.ok(await waitForFlashes(follower, 2), 'the allowed follower did not strobe');
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'the follower leaving');
  const second = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await follower(`location.hash = '#sync=${second}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining the second room');
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the second host strobe arriving', 15000);
  assert.equal(await flashesOver(follower, 5000), 0, 'the allow from the first room carried into the second');
  await leaveBoth();
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('party') });
  await turnStrobeOn(follower);
  const quiet = await startHosting(settingsFromPreset('party'));
  await follower(`location.hash = '#sync=${quiet}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining a quiet room');
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'leaving the quiet room');
  assert.equal(await follower("Number(document.getElementById('strobe').value)"), 0, 'the own strobe restarted by itself when the room ended');
  assert.equal(await flashesOver(follower, 3000), 0, 'the own strobe flashed when the room ended');
  await follower("(() => { const strobe = document.getElementById('strobe'); strobe.value = '1'; strobe.dispatchEvent(new Event('input')); return true; })()");
  assert.equal(await follower("!document.getElementById('strobe-warning').hidden"), false, 'the warning asked again although consent was kept');
  assert.equal(await follower("Number(document.getElementById('strobe').value)"), 1);
  assert.ok(await waitForFlashes(follower, 2), 'the own strobe did not come back when asked for');
});

await check('H stops the strobe while the Music dialog is open, for a follower who allowed it', async () => {
  const code = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await joinAsFollower(code, { storedSettings: settingsFromPreset('party') });
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the host strobe arriving', 15000);
  await allowStrobeHere();
  assert.ok(await waitForFlashes(follower, 2), 'the allowed follower did not strobe');
  await follower("document.getElementById('music-open').click(); true");
  assert.equal(await follower("document.getElementById('start').hidden"), false);
  await follower("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })); true");
  await sleep(300);
  assert.equal(await flashesOver(follower, 3000), 0, 'the strobe kept flashing behind the dialog');
  assert.equal(await follower("document.getElementById('controls').hidden"), false);
  await leaveBoth();
});

await check('an own strobe warning left open while joining a room closes and never grants the host strobe', async () => {
  const code = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('party') });
  await follower("document.getElementById('adjust-toggle').click(); true");
  await sleep(500);
  await follower("(() => { const strobe = document.getElementById('strobe'); strobe.focus(); strobe.value = '0.5'; strobe.dispatchEvent(new Event('input')); return true; })()");
  assert.equal(await follower("!document.getElementById('strobe-warning').hidden"), true);
  await follower(`location.hash = '#sync=${code}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining');
  assert.equal(await follower("document.getElementById('strobe-warning').hidden"), true, 'the own warning stayed open in the room');
  assert.equal(await follower("document.getElementById('controls').inert"), false);
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the host strobe arriving', 15000);
  assert.equal(await flashesOver(follower, 4000), 0, 'the host strobe played without consent');
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'leaving');
  assert.equal(await follower("Number(document.getElementById('strobe').value)"), 0);
  await leaveBoth();
});

await check('the Follow the music switch is locked while following a Party host', async () => {
  const code = await startHosting(settingsFromPreset('party'));
  await joinAsFollower(code, { storedSettings: settingsFromPreset('party') });
  assert.equal(await follower("document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset"), 'party');
  assert.equal(await follower("document.getElementById('follow-music').disabled"), true, 'the switch can be changed while following a Party host');
  await leaveBoth();
  assert.equal(await follower("document.getElementById('follow-music').disabled"), false);
});

await check('a follower keeps its own Follow the music after following a Calm host', async () => {
  const code = await startHosting(settingsFromPreset('calm'));
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('party') });
  const switchState = () => follower("({ checked: document.getElementById('follow-music').checked, disabled: document.getElementById('follow-music').disabled })");
  assert.deepEqual(await switchState(), { checked: true, disabled: false });
  await follower(`location.hash = '#sync=${code}'; true`);
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining');
  await waitUntil(follower, "document.querySelector('#presets [aria-pressed=\"true\"]')?.dataset.preset === 'calm'", 'taking the host preset');
  assert.equal((await switchState()).disabled, true, 'the switch can be changed while following');
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'leaving');
  assert.deepEqual(await switchState(), { checked: true, disabled: false });
  assert.equal(await follower("JSON.parse(localStorage.getItem('quiet-beams.settings.v1')).followMusic"), true, 'the saved setting lost Follow the music');
});

await check('the strobe warning opened by Allow strobe here closes when following ends and never turns on the own strobe', async () => {
  const code = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await joinAsFollower(code, { storedSettings: settingsFromPreset('party') });
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the host strobe arriving', 15000);
  await follower("document.getElementById('together-strobe-allow').click(); true");
  await follower("document.getElementById('strobe-cancel').click(); true");
  assert.notEqual(await activeId(follower), 'body', 'focus fell to the page after Cancel');
  await follower("document.getElementById('together-strobe-allow').click(); true");
  assert.equal(await follower("!document.getElementById('strobe-warning').hidden"), true);
  await host("document.getElementById('together-leave').click(); true");
  await waitUntil(follower, "document.getElementById('together-bar').hidden", 'the follower leaving');
  assert.equal(await follower("document.getElementById('strobe-warning').hidden"), true, 'the warning stayed open after following ended');
  assert.equal(await follower("document.getElementById('controls').inert"), false);
  await follower("document.getElementById('strobe-ok').click(); true");
  assert.equal(await follower("Number(document.getElementById('strobe').value)"), 0, 'OK turned on the own strobe');
  assert.equal(await flashesOver(follower, 3000), 0);
});

await check('a reduced motion follower is not offered the strobe', async () => {
  const code = await startHosting(partyStrobe);
  await turnStrobeOn(host);
  await openPage(followerBrowser, { storedSettings: settingsFromPreset('party'), reducedMotion: true, query: `?test=1#sync=${code}` });
  await waitUntil(follower, "document.getElementById('together-chip').textContent === 'Watching together, 2 people'", 'joining');
  await waitUntil(follower, "Number(document.getElementById('strobe').value) === 1", 'the host strobe arriving', 15000);
  assert.equal(await noteShown(follower), false, 'the note was shown');
  assert.equal(await follower("document.getElementById('together-strobe-allow').hidden"), true, 'Allow strobe here was offered');
  await leaveBoth();
});

await check('no console errors or exceptions on either page', async () => {
  const problems = [...hostBrowser.problems, ...followerBrowser.problems].filter((problem) => !/Failed to load resource/.test(problem));
  assert.deepEqual(problems, []);
});

hostBrowser.close();
followerBrowser.close();
await relay.close();
site.close();
site.closeAllConnections?.();

const noRelay = await launchChrome(root, NO_RELAY_WEB_PORT, NO_RELAY_DEBUG_PORT);

await check('with the relay down the visualiser runs as before and Watch together explains it is unavailable', async () => {
  await noRelay.open(DESKTOP, '?test=1#sync=ABCDEFGHJK');
  await waitUntil(noRelay.evaluate, "document.getElementById('together-status').textContent.startsWith('Watch together is not available right now')", 'the unavailable message', 9000);
  const first = await noRelay.evaluate('quietBeamsTest.clock().time');
  await sleep(1000);
  assert.ok((await noRelay.evaluate('quietBeamsTest.clock().time')) > first, 'the picture stopped');
  assert.equal(await noRelay.evaluate('location.hash'), '');
  await noRelay.evaluate("document.getElementById('together').click(); true");
  await waitUntil(noRelay.evaluate, "document.getElementById('together-status').textContent.startsWith('Watch together is not available right now')", 'the unavailable message after pressing the button', 9000);
  assert.equal(await noRelay.evaluate("document.getElementById('together').hidden"), false);
  assert.equal(await noRelay.evaluate("document.querySelector('#presets button').disabled"), false);
});

await check('offline, Watch together says it needs the internet and nothing else changes', async () => {
  await noRelay.open(DESKTOP);
  await noRelay.send('Network.enable');
  await noRelay.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(200);
  await noRelay.evaluate("document.getElementById('together').click(); true");
  const status = await noRelay.evaluate("document.getElementById('together-status').textContent");
  await noRelay.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  assert.match(status, /^You are offline/);
  const problems = noRelay.problems.filter((problem) => !/Failed to load resource|WebSocket/.test(problem));
  assert.deepEqual(problems, []);
});

noRelay.close();
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
