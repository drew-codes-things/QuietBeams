import assert from 'node:assert/strict';
import { connect as connectTcp } from 'node:net';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRelay, createRoomCode, DEFAULT_LIMITS } from '../relay/relay.mjs';
import { LIMITS } from '../js/engine.js';
import { settingsFromPreset } from '../js/settings.js';
import { MAX_MESSAGE_BYTES, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, SYNCED_FIELDS, pickSyncedSettings } from '../js/syncprotocol.js';
import { maskedFrame, openSocket } from './wsclient.mjs';

const ORIGIN = 'http://allowed.test';
const FIRST_PORT = 19310;
const CODES_TO_DRAW = 2000;
const BACKLOG_CEILING_BYTES = 64 * 1024;
const results = [];
let failures = 0;
let nextPort = FIRST_PORT;

async function check(name, run) {
  try {
    await run();
    results.push(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.stack}`);
  }
  console.log(results[results.length - 1]);
}

async function withRelay(limits, run) {
  const logs = [];
  const relay = createRelay({ origins: [ORIGIN], limits, log: (line) => logs.push(line) });
  const port = nextPort;
  nextPort += 1;
  await relay.listen(port, '127.0.0.1');
  const sockets = [];
  const open = async (options) => {
    const socket = await openSocket(port, options);
    sockets.push(socket);
    return socket;
  };
  try {
    await run({ relay, port, open, logs });
  } finally {
    sockets.forEach((socket) => socket.end?.());
    await relay.close();
  }
}

const validState = (overrides = {}) => ({
  type: 'state',
  settings: pickSyncedSettings(settingsFromPreset('party')),
  playing: true,
  clock: { time: 12.5, hue: 0.25, pulse: 0.5, rate: 1, hueRate: 0.01, pulseRate: 1.2, speedBoost: 1, scale: 1 },
  ...overrides,
});

async function hostAndFollower(open) {
  const host = await open();
  host.sendJson({ type: 'host' });
  const room = await host.next();
  const follower = await open();
  follower.sendJson({ type: 'join', code: room.code });
  const joined = await follower.next();
  await follower.next();
  const count = await host.next();
  return { host, follower, room, joined, count };
}

await check('room codes are 10 characters from the 32 character alphabet and never repeat in 2000 draws', () => {
  const codes = new Set();
  for (let index = 0; index < CODES_TO_DRAW; index += 1) {
    const code = createRoomCode();
    assert.equal(code.length, ROOM_CODE_LENGTH);
    assert.ok([...code].every((letter) => ROOM_CODE_ALPHABET.includes(letter)), code);
    codes.add(code);
  }
  assert.equal(codes.size, CODES_TO_DRAW);
  assert.equal(ROOM_CODE_ALPHABET.length, 32);
});

await check('a host gets a room, a follower joins it and both see the count', () => withRelay({}, async ({ open, relay }) => {
  const { room, joined, count } = await hostAndFollower(open);
  assert.equal(room.type, 'room');
  assert.equal(room.role, 'host');
  assert.equal(room.count, 1);
  assert.deepEqual(joined, { type: 'room', code: room.code, role: 'follower', count: 2 });
  assert.deepEqual(count, { type: 'count', count: 2 });
  assert.equal(relay.stats().rooms, 1);
}));

await check('the host state reaches followers with unknown fields dropped and values clamped', () => withRelay({}, async ({ open }) => {
  const { host, follower } = await hostAndFollower(open);
  const hostile = validState({ note: 'hello there', settings: { ...pickSyncedSettings(settingsFromPreset('party')), brightness: 5, speed: 99, beams: 1000, strobe: true, sound: true, volume: 1 }, clock: { time: 1e12, hue: 7.25, pulse: -0.25, rate: 50, hueRate: 3, pulseRate: 30, speedBoost: 4, scale: 7, extra: 1 } });
  host.sendJson(hostile);
  const relayed = await follower.next();
  assert.deepEqual(Object.keys(relayed).sort(), ['clock', 'playing', 'settings', 'type']);
  assert.deepEqual(Object.keys(relayed.settings).sort(), [...SYNCED_FIELDS].sort());
  assert.equal(relayed.settings.brightness, LIMITS.brightness.max);
  assert.equal(relayed.settings.speed, LIMITS.speed.max);
  assert.equal(relayed.settings.beams, LIMITS.beams.max);
  assert.equal(relayed.clock.rate, LIMITS.speed.max);
  assert.equal(relayed.clock.hueRate, LIMITS.hueRate.max);
  assert.equal(relayed.clock.pulseRate, LIMITS.pulseHz.max);
  assert.equal(relayed.clock.speedBoost, 1 + LIMITS.reactionSpeed.max);
  assert.equal(relayed.clock.scale, 1);
  assert.equal(relayed.clock.hue, 0.25);
  assert.equal(relayed.clock.pulse, 0.75);
  assert.ok(relayed.clock.time <= 1e6);
}));

await check('free text never passes through the relay (no chat or message board)', () => withRelay({}, async ({ open }) => {
  const { host, follower } = await hostAndFollower(open);
  const words = 'visit evil example';
  host.sendJson(validState({ settings: { ...pickSyncedSettings(settingsFromPreset('calm')), preset: words, palette: words, motion: words, style: words, ringShape: words } }));
  const relayed = await follower.next();
  assert.ok(!JSON.stringify(relayed).includes('evil'), JSON.stringify(relayed));
  host.sendJson({ type: 'chat', text: words });
  const closed = await host.closed();
  assert.equal(closed.code, 1008);
  const ended = await follower.next();
  assert.deepEqual(ended, { type: 'ended', reason: 'host-left' });
}));

await check('a follower cannot send state, and is closed for trying', () => withRelay({}, async ({ open }) => {
  const { host, follower } = await hostAndFollower(open);
  follower.sendJson(validState());
  assert.equal((await follower.closed()).code, 1008);
  assert.deepEqual(await host.next(), { type: 'count', count: 1 });
}));

await check('bad input closes the connection with the right code', () => withRelay({}, async ({ open }) => {
  const cases = [
    ['a message over 2 KB', maskedFrame(0x1, JSON.stringify({ type: 'host', pad: 'x'.repeat(MAX_MESSAGE_BYTES) })), 1009],
    ['a declared 64 bit length', maskedFrame(0x1, 'x', { lengthOverride: 70000 }), 1009],
    ['a binary frame', maskedFrame(0x2, '{"type":"host"}'), 1003],
    ['an unmasked frame', maskedFrame(0x1, '{"type":"host"}', { masked: false }), 1002],
    ['a fragmented message', maskedFrame(0x1, '{"type":', { fin: false }), 1008],
    ['invalid UTF-8', maskedFrame(0x1, Buffer.from([0x7b, 0xff, 0xfe, 0x7d])), 1007],
    ['broken JSON', maskedFrame(0x1, '{"type":"host"'), 1008],
    ['a JSON array', maskedFrame(0x1, '["host"]'), 1008],
    ['an unknown type', maskedFrame(0x1, '{"type":"broadcast"}'), 1008],
    ['a join with a malformed code', maskedFrame(0x1, '{"type":"join","code":"<script>"}'), 1008],
    ['state with a text clock', maskedFrame(0x1, JSON.stringify(validState({ clock: { time: 'soon' } }))), 1008],
  ];
  for (const [label, bytes, code] of cases) {
    const socket = await open();
    socket.sendRaw(bytes);
    const closed = await socket.closed();
    assert.equal(closed.code, code, `${label}: closed with ${closed.code} ${closed.reason}`);
  }
}));

await check('a second host or join on the same connection is refused', () => withRelay({}, async ({ open }) => {
  const host = await open();
  host.sendJson({ type: 'host' });
  await host.next();
  host.sendJson({ type: 'host' });
  assert.equal((await host.closed()).code, 1008);
}));

await check('the Origin header must be on the allow list, and only /sync upgrades', () => withRelay({}, async ({ open }) => {
  assert.deepEqual(await open({ origin: null }), { refused: 403 });
  assert.deepEqual(await open({ origin: 'https://evil.example' }), { refused: 403 });
  assert.deepEqual(await open({ origin: 'http://allowed.test.evil.example' }), { refused: 403 });
  assert.deepEqual(await open({ path: '/other' }), { refused: 404 });
  assert.deepEqual(await open({ key: 'short' }), { refused: 400 });
  const allowed = await open();
  assert.equal(typeof allowed.send, 'function');
}));

await check('plain HTTP requests get 426 on /sync and 404 elsewhere', () => withRelay({}, async ({ port }) => {
  assert.equal((await fetch(`http://127.0.0.1:${port}/sync`)).status, 426);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
}));

await check('a room holds at most 8 people', () => withRelay({}, async ({ open }) => {
  const host = await open();
  host.sendJson({ type: 'host' });
  const { code } = await host.next();
  for (let index = 0; index < 7; index += 1) {
    const follower = await open();
    follower.sendJson({ type: 'join', code });
    assert.equal((await follower.next()).role, 'follower');
  }
  const ninth = await open();
  ninth.sendJson({ type: 'join', code });
  assert.deepEqual(await ninth.next(), { type: 'error', reason: 'full' });
}));

await check('joining an unknown room says so without revealing anything', () => withRelay({}, async ({ open }) => {
  const socket = await open();
  socket.sendJson({ type: 'join', code: '0000000000' });
  assert.deepEqual(await socket.next(), { type: 'error', reason: 'no-room' });
}));

await check('a flood of messages on one connection is closed by the per connection rate limit', () => withRelay({}, async ({ open }) => {
  const { host, follower } = await hostAndFollower(open);
  for (let index = 0; index < DEFAULT_LIMITS.messageBurst + 10; index += 1) host.sendJson(validState());
  const closed = await host.closed();
  assert.equal(closed.code, 1008);
  assert.equal(closed.reason, 'too many messages');
  let delivered = 0;
  for (let message = await follower.next(); message && message.type === 'state'; message = await follower.next()) delivered += 1;
  assert.ok(delivered <= DEFAULT_LIMITS.messageBurst, `${delivered} messages relayed`);
}));

await check('a host may send 5 states a second for 3 seconds without being closed', () => withRelay({}, async ({ open }) => {
  const { host, follower } = await hostAndFollower(open);
  for (let index = 0; index < 15; index += 1) {
    host.sendJson(validState());
    await sleep(200);
  }
  let delivered = 0;
  while (follower.pending()) {
    await follower.next();
    delivered += 1;
  }
  assert.equal(delivered, 15);
}));

await check('per IP: at most 16 open connections, other addresses unaffected', () => withRelay({ connectionsPerIpPerWindow: 100 }, async ({ open }) => {
  const as = (ip) => ({ headers: { 'X-Forwarded-For': ip } });
  for (let index = 0; index < DEFAULT_LIMITS.maxConnectionsPerIp; index += 1) assert.equal(typeof (await open(as('203.0.113.5'))).send, 'function');
  assert.deepEqual(await open(as('203.0.113.5')), { refused: 429 });
  assert.equal(typeof (await open(as('198.51.100.7'))).send, 'function');
}));

await check('per IP: new connections, new rooms and join attempts are limited per minute', () => withRelay({ connectionsPerIpPerWindow: 6, roomsPerIpPerWindow: 2, joinsPerIpPerWindow: 3 }, async ({ open }) => {
  const as = { headers: { 'X-Forwarded-For': '192.0.2.9' } };
  const first = await open(as);
  first.sendJson({ type: 'host' });
  assert.equal((await first.next()).role, 'host');
  const second = await open(as);
  second.sendJson({ type: 'host' });
  assert.equal((await second.next()).role, 'host');
  const third = await open(as);
  third.sendJson({ type: 'host' });
  assert.deepEqual(await third.next(), { type: 'error', reason: 'slow-down' });
  const guesser = await open(as);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    guesser.sendJson({ type: 'join', code: `000000000${attempt}` });
    assert.deepEqual(await guesser.next(), { type: 'error', reason: 'no-room' });
  }
  guesser.sendJson({ type: 'join', code: '0000000009' });
  assert.deepEqual(await guesser.next(), { type: 'error', reason: 'slow-down' });
  await open(as);
  await open(as);
  assert.deepEqual(await open(as), { refused: 429 });
}));

await check('a total connection cap refuses new connections with 503', () => withRelay({ maxConnections: 5 }, async ({ open }) => {
  for (let index = 0; index < 5; index += 1) await open();
  assert.deepEqual(await open(), { refused: 503 });
}));

await check('a room cap answers busy', () => withRelay({ maxRooms: 2 }, async ({ open }) => {
  for (let index = 0; index < 2; index += 1) {
    const host = await open();
    host.sendJson({ type: 'host' });
    assert.equal((await host.next()).role, 'host');
  }
  const third = await open();
  third.sendJson({ type: 'host' });
  assert.deepEqual(await third.next(), { type: 'error', reason: 'busy' });
}));

await check('rooms expire after their lifetime and everyone is told', () => withRelay({ roomLifetimeMs: 400 }, async ({ open, relay }) => {
  const { host, follower } = await hostAndFollower(open);
  assert.deepEqual(await follower.next(), { type: 'ended', reason: 'expired' });
  assert.deepEqual(await host.next(), { type: 'ended', reason: 'expired' });
  assert.equal((await follower.closed()).code, 1000);
  assert.equal(relay.stats().rooms, 0);
}));

await check('the default room lifetime is 6 hours', () => {
  assert.equal(DEFAULT_LIMITS.roomLifetimeMs, 6 * 60 * 60 * 1000);
});

await check('a room ends when the host leaves and its code stops working', () => withRelay({}, async ({ open, relay }) => {
  const { host, follower, room } = await hostAndFollower(open);
  host.sendJson({ type: 'leave' });
  assert.deepEqual(await follower.next(), { type: 'ended', reason: 'host-left' });
  assert.equal(relay.stats().rooms, 0);
  const late = await open();
  late.sendJson({ type: 'join', code: room.code });
  assert.deepEqual(await late.next(), { type: 'error', reason: 'no-room' });
}));

await check('a room ends when the host disconnects without saying goodbye', () => withRelay({}, async ({ open, relay }) => {
  const { host, follower } = await hostAndFollower(open);
  host.end();
  assert.deepEqual(await follower.next(), { type: 'ended', reason: 'host-left' });
  assert.equal(relay.stats().rooms, 0);
}));

await check('a follower leaving updates the count and leaves the room open', () => withRelay({}, async ({ open, relay }) => {
  const { host, follower } = await hostAndFollower(open);
  follower.sendJson({ type: 'leave' });
  assert.deepEqual(await host.next(), { type: 'count', count: 1 });
  assert.equal(relay.stats().rooms, 1);
}));

await check('a connection that never hosts or joins is closed', () => withRelay({ joinTimeoutMs: 300 }, async ({ open }) => {
  const idle = await open();
  const closed = await idle.closed();
  assert.equal(closed.code, 1008);
}));

await check('the relay pings to keep connections alive and closes silent ones', () => withRelay({ keepaliveMs: 150 }, async ({ open, relay }) => {
  const { host } = await hostAndFollower(open);
  await sleep(500);
  assert.ok(host.pings >= 2, `${host.pings} pings`);
  assert.equal(relay.stats().connections, 2);
}));

await check('only counts are logged, never codes, addresses or messages', () => withRelay({}, async ({ open, relay, logs }) => {
  const { host, room } = await hostAndFollower(open);
  host.sendJson(validState());
  await sleep(100);
  relay.logCounts();
  assert.ok(logs.length >= 1);
  for (const line of logs) {
    assert.match(line, /^rooms \d+, connections \d+, rooms opened \d+, refused \d+, closed for abuse \d+, addresses \d+$/);
    assert.ok(!line.includes(room.code));
    assert.ok(!line.includes('127.0.0.1'));
  }
}));

await check('a follower that stops reading is closed once its backlog passes the limit', () => withRelay({ messagesPerSecond: 100000, messageBurst: 100000 }, async ({ open, relay, port }) => {
  const serverSockets = [];
  relay.server.prependListener('upgrade', (request, socket) => serverSockets.push(socket));
  const host = await open();
  host.sendJson({ type: 'host' });
  const { code } = await host.next();
  const stalled = connectTcp(port, '127.0.0.1');
  await new Promise((resolve) => stalled.once('connect', resolve));
  stalled.write(`GET /sync HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nOrigin: ${ORIGIN}\r\n\r\n`);
  await sleep(100);
  stalled.write(maskedFrame(0x1, JSON.stringify({ type: 'join', code })));
  await sleep(100);
  stalled.pause();
  const followerSocket = serverSockets[1];
  const state = JSON.stringify(validState());
  for (let round = 0; round < 40 && !followerSocket.destroyed && followerSocket.writableLength < BACKLOG_CEILING_BYTES * 4; round += 1) {
    for (let index = 0; index < 2000; index += 1) host.send(state);
    await sleep(100);
  }
  await sleep(1500);
  assert.ok(followerSocket.writableLength < BACKLOG_CEILING_BYTES * 2 || followerSocket.destroyed, `backlog ${followerSocket.writableLength} bytes`);
  assert.equal(relay.stats().connections, 1, 'the stalled follower is still connected');
  stalled.destroy();
}));

await check('addresses inside one IPv6 /64 share one set of limits, other prefixes do not', () => withRelay({ maxConnectionsPerIp: 3 }, async ({ open }) => {
  const from = (address) => open({ headers: { 'X-Forwarded-For': address } });
  const inside = [await from('2001:db8:1:1::1'), await from('2001:db8:1:1:aaaa::2'), await from('2001:db8:1:1:ffff:ffff:ffff:ffff')];
  assert.ok(inside.every((socket) => !socket.refused));
  assert.equal((await from('2001:db8:1:1::9')).refused, 429);
  assert.ok(!(await from('2001:db8:1:2::1')).refused);
  assert.ok(!(await from('2001:db8:1::5')).refused);
}));

await check('each IPv4 address keeps its own limits', () => withRelay({ maxConnectionsPerIp: 1 }, async ({ open }) => {
  const from = (address) => open({ headers: { 'X-Forwarded-For': address } });
  assert.ok(!(await from('203.0.113.9')).refused);
  assert.ok(!(await from('203.0.113.10')).refused);
  assert.equal((await from('203.0.113.9')).refused, 429);
}));

await check('every form of an IPv4 mapped IPv6 address shares the limits of its IPv4 address', () => withRelay({ maxConnectionsPerIp: 1 }, async ({ open }) => {
  const from = (address) => open({ headers: { 'X-Forwarded-For': address } });
  assert.ok(!(await from('198.51.100.1')).refused);
  assert.equal((await from('::ffff:198.51.100.1')).refused, 429, 'dotted mapped form');
  assert.equal((await from('::ffff:c633:6401')).refused, 429, 'hex mapped form');
  assert.ok(!(await from('::ffff:c633:6402')).refused, 'a different IPv4 address in hex form');
  assert.ok(!(await from('::ffff:198.51.100.3')).refused, 'a different IPv4 address in dotted form');
}));

await check('the count line reports how many distinct addresses were seen', () => withRelay({}, async ({ open, relay, logs }) => {
  await open({ headers: { 'X-Forwarded-For': '203.0.113.1' } });
  await open({ headers: { 'X-Forwarded-For': '203.0.113.2' } });
  await open({ headers: { 'X-Forwarded-For': '2001:db8:1:1::1' } });
  await open({ headers: { 'X-Forwarded-For': '2001:db8:1:1::2' } });
  relay.logCounts();
  assert.match(logs[logs.length - 1], /addresses 3$/);
}));

console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
