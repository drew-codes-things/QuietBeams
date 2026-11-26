import { createServer } from 'node:http';
import { isIPv6 } from 'node:net';
import { randomBytes } from 'node:crypto';
import { MAX_MESSAGE_BYTES, MAX_ROOM_SIZE, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, SYNC_PATH, parseClientMessage } from '../js/syncprotocol.js';
import { CLOSE_CODES, acceptKeyFor, completeUpgrade, createPeer, refuseUpgrade } from './websocket.mjs';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const CODE_MASK = ROOM_CODE_ALPHABET.length - 1;

export const DEFAULT_LIMITS = Object.freeze({
  maxConnections: 500,
  maxRooms: 200,
  maxRoomSize: MAX_ROOM_SIZE,
  maxConnectionsPerIp: 16,
  maxMessageBytes: MAX_MESSAGE_BYTES,
  maxBacklogBytes: 64 * 1024,
  messagesPerSecond: 10,
  messageBurst: 20,
  windowMs: MINUTE_MS,
  connectionsPerIpPerWindow: 30,
  roomsPerIpPerWindow: 10,
  joinsPerIpPerWindow: 20,
  roomLifetimeMs: 6 * HOUR_MS,
  joinTimeoutMs: 15000,
  keepaliveMs: 30000,
  countLogMs: 10 * MINUTE_MS,
});

export function createRoomCode(random = randomBytes) {
  return [...random(ROOM_CODE_LENGTH)].map((byte) => ROOM_CODE_ALPHABET[byte & CODE_MASK]).join('');
}

function createTokenBucket(perSecond, burst, now) {
  let tokens = burst;
  let last = now();
  return () => {
    const current = now();
    tokens = Math.min(burst, tokens + ((current - last) / 1000) * perSecond);
    last = current;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

const IPV6_GROUPS = 8;
const IPV6_PREFIX_GROUPS = 4;
const IPV6_GROUP_DIGITS = 4;

function expandIpv6(address) {
  const [head, tail] = address.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail === undefined ? [] : tail.split(':').filter(Boolean);
  const missing = tail === undefined ? 0 : IPV6_GROUPS - headGroups.length - tailGroups.length;
  return [...headGroups, ...Array(missing).fill('0'), ...tailGroups];
}

const MAPPED_IPV4_PREFIX = /^(?:0{1,4}:){5}ffff$/i;
const MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const HEX_GROUP_BASE = 16;
const BYTE_SHIFT = 8;

function mappedIpv4Of(plain) {
  const dotted = MAPPED_DOTTED.exec(plain);
  if (dotted) return dotted[1];
  const groups = expandIpv6(plain);
  if (groups.length !== IPV6_GROUPS || plain.includes('.') || !MAPPED_IPV4_PREFIX.test(groups.slice(0, 6).join(':'))) return null;
  const [high, low] = groups.slice(6).map((group) => parseInt(group, HEX_GROUP_BASE));
  return [high >> BYTE_SHIFT, high & 0xff, low >> BYTE_SHIFT, low & 0xff].join('.');
}

function limitKeyFor(address) {
  const plain = address.split('%')[0];
  if (!isIPv6(plain)) return address;
  const mapped = mappedIpv4Of(plain);
  if (mapped) return mapped;
  if (plain.includes('.')) return address;
  const prefix = expandIpv6(plain).slice(0, IPV6_PREFIX_GROUPS).map((group) => group.padStart(IPV6_GROUP_DIGITS, '0').toLowerCase());
  return `${prefix.join(':')}::/64`;
}

function clientAddress(request, ipHeader) {
  const direct = request.socket.remoteAddress || 'unknown';
  const forwarded = request.headers[ipHeader];
  if (!LOOPBACK_ADDRESSES.has(direct) || typeof forwarded !== 'string') return limitKeyFor(direct);
  const hops = forwarded.split(',').map((hop) => hop.trim()).filter(Boolean);
  return limitKeyFor(hops.length ? hops[hops.length - 1] : direct);
}

export function createRelay({ origins, ipHeader = 'x-forwarded-for', limits: overrides = {}, log = (line) => console.log(line), now = () => Date.now() }) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const allowedOrigins = new Set(origins);
  const clients = new Set();
  const rooms = new Map();
  const addresses = new Map();
  const counters = { refused: 0, closedForAbuse: 0, roomsOpened: 0 };
  let lastCountLine = '';

  function addressState(ip) {
    if (!addresses.has(ip)) addresses.set(ip, { connections: 0, connects: [], rooms: [], joins: [] });
    return addresses.get(ip);
  }

  function withinWindow(list, allowed) {
    const cutoff = now() - limits.windowMs;
    while (list.length && list[0] <= cutoff) list.shift();
    if (list.length >= allowed) return false;
    list.push(now());
    return true;
  }

  function sweepAddresses() {
    const cutoff = now() - limits.windowMs;
    for (const [ip, state] of addresses) {
      const recent = [...state.connects, ...state.rooms, ...state.joins].some((time) => time > cutoff);
      if (state.connections === 0 && !recent) addresses.delete(ip);
    }
  }

  const send = (client, message) => client.peer.sendText(JSON.stringify(message));
  const membersOf = (room) => [room.host, ...room.followers];

  function broadcastCount(room) {
    const count = 1 + room.followers.size;
    for (const member of membersOf(room)) send(member, { type: 'count', count });
  }

  function endRoom(room, reason) {
    if (!rooms.has(room.code)) return;
    rooms.delete(room.code);
    clearTimeout(room.expiry);
    for (const member of membersOf(room)) {
      member.room = null;
      if (member === room.host && reason === 'host-left') continue;
      send(member, { type: 'ended', reason });
      member.peer.close(CLOSE_CODES.normal, reason);
    }
  }

  function leaveRoom(client) {
    const room = client.room;
    if (!room) return;
    client.room = null;
    if (room.host === client) {
      endRoom(room, 'host-left');
      return;
    }
    room.followers.delete(client);
    broadcastCount(room);
  }

  function refuseMessage(client, reason) {
    send(client, { type: 'error', reason });
  }

  function abuse(client, reason) {
    counters.closedForAbuse += 1;
    client.peer.close(CLOSE_CODES.policy, reason);
  }

  function openRoom(client) {
    if (rooms.size >= limits.maxRooms) return refuseMessage(client, 'busy');
    if (!withinWindow(addressState(client.ip).rooms, limits.roomsPerIpPerWindow)) return refuseMessage(client, 'slow-down');
    let code = createRoomCode();
    while (rooms.has(code)) code = createRoomCode();
    const room = { code, host: client, followers: new Set(), expiry: null };
    room.expiry = setTimeout(() => endRoom(room, 'expired'), limits.roomLifetimeMs);
    room.expiry.unref?.();
    rooms.set(code, room);
    client.room = room;
    counters.roomsOpened += 1;
    return send(client, { type: 'room', code, role: 'host', count: 1 });
  }

  function joinRoom(client, code) {
    if (!withinWindow(addressState(client.ip).joins, limits.joinsPerIpPerWindow)) return refuseMessage(client, 'slow-down');
    const room = rooms.get(code);
    if (!room) return refuseMessage(client, 'no-room');
    if (1 + room.followers.size >= limits.maxRoomSize) return refuseMessage(client, 'full');
    room.followers.add(client);
    client.room = room;
    send(client, { type: 'room', code, role: 'follower', count: 1 + room.followers.size });
    return broadcastCount(room);
  }

  function relayState(client, message) {
    const room = client.room;
    if (!room || room.host !== client) return abuse(client, 'only the host sends state');
    const text = JSON.stringify(message);
    for (const follower of room.followers) follower.peer.sendText(text);
    return undefined;
  }

  function handleText(client, text) {
    const message = parseClientMessage(text);
    if (!message) return abuse(client, 'invalid message');
    if (message.type === 'leave') {
      leaveRoom(client);
      return client.peer.close(CLOSE_CODES.normal, 'left');
    }
    if (message.type === 'state') return relayState(client, message);
    if (message.type === 'ping') return client.room ? send(client, { type: 'pong' }) : abuse(client, 'not in a room');
    if (client.room) return abuse(client, 'already in a room');
    return message.type === 'host' ? openRoom(client) : joinRoom(client, message.code);
  }

  function admit(request, socket, head) {
    const ip = clientAddress(request, ipHeader);
    const refuse = (status, reason) => {
      counters.refused += 1;
      refuseUpgrade(socket, status, reason);
    };
    const path = new URL(request.url || '/', 'http://relay.invalid').pathname;
    if (path !== `/${SYNC_PATH}`) return refuse(404, 'Not Found');
    if (!allowedOrigins.has(request.headers.origin)) return refuse(403, 'Forbidden');
    const acceptKey = acceptKeyFor(request);
    if (!acceptKey) return refuse(400, 'Bad Request');
    if (clients.size >= limits.maxConnections) return refuse(503, 'Service Unavailable');
    const state = addressState(ip);
    if (state.connections >= limits.maxConnectionsPerIp || !withinWindow(state.connects, limits.connectionsPerIpPerWindow)) return refuse(429, 'Too Many Requests');
    completeUpgrade(socket, acceptKey);
    state.connections += 1;
    const client = { ip, room: null, alive: true, peer: null };
    const mayReceive = createTokenBucket(limits.messagesPerSecond, limits.messageBurst, now);
    client.peer = createPeer(socket, {
      maxPayloadBytes: limits.maxMessageBytes,
      maxBacklogBytes: limits.maxBacklogBytes,
      onFrame: () => {
        client.alive = true;
        if (mayReceive()) return true;
        abuse(client, 'too many messages');
        return false;
      },
      onText: (text) => handleText(client, text),
      onClose: () => {
        clients.delete(client);
        state.connections -= 1;
        clearTimeout(client.joinTimer);
        leaveRoom(client);
      },
    });
    client.joinTimer = setTimeout(() => {
      if (!client.room) client.peer.close(CLOSE_CODES.policy, 'no room');
    }, limits.joinTimeoutMs);
    client.joinTimer.unref?.();
    clients.add(client);
    if (head?.length) client.peer.feed(head);
    return undefined;
  }

  function keepAlive() {
    for (const client of clients) {
      if (!client.alive) {
        client.peer.close(CLOSE_CODES.policy, 'no answer');
        continue;
      }
      client.alive = false;
      client.peer.ping();
    }
    sweepAddresses();
  }

  function logCounts() {
    const line = `rooms ${rooms.size}, connections ${clients.size}, rooms opened ${counters.roomsOpened}, refused ${counters.refused}, closed for abuse ${counters.closedForAbuse}, addresses ${addresses.size}`;
    if (line !== lastCountLine) log(line);
    lastCountLine = line;
  }

  const server = createServer((request, response) => {
    const body = request.url?.startsWith(`/${SYNC_PATH}`) ? 'Upgrade Required\n' : 'Not Found\n';
    response.writeHead(body.startsWith('Upgrade') ? 426 : 404, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) });
    response.end(body);
  });
  const handleUpgrade = (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    admit(request, socket, head);
  };
  server.on('upgrade', handleUpgrade);
  server.on('clientError', (error, socket) => socket.destroy());

  const timers = [setInterval(keepAlive, limits.keepaliveMs), setInterval(logCounts, limits.countLogMs)];
  timers.forEach((timer) => timer.unref?.());

  return {
    server,
    listen: (port, host) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve(server.address());
      });
    }),
    close: () => new Promise((resolve) => {
      timers.forEach(clearInterval);
      for (const room of [...rooms.values()]) endRoom(room, 'closed');
      for (const client of clients) client.peer.close(CLOSE_CODES.normal, 'closed');
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
    handleUpgrade,
    stats: () => ({ rooms: rooms.size, connections: clients.size, addresses: addresses.size, ...counters }),
    logCounts,
  };
}
