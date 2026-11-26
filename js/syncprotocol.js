import { LIMITS, clamp } from './engine.js';
import { MIN_TIME_SCALE } from './crossings.js';
import { sanitizeSettings } from './settings.js';

export const SYNC_PATH = 'sync';
export const MAX_MESSAGE_BYTES = 2048;
export const MAX_ROOM_SIZE = 8;
export const ROOM_CODE_LENGTH = 10;
export const ROOM_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_SCENE_TIME = 1e6;
export const SYNCED_FIELDS = Object.freeze([
  'preset', 'speed', 'brightness', 'beams', 'palette', 'motion', 'warmth', 'motionAmount', 'thickness', 'dimness',
  'style', 'ringShape', 'ringBars', 'ringSmoothing', 'ringGlow', 'particles', 'predictable', 'freezeColours', 'strobe',
]);
const END_REASONS = Object.freeze(['host-left', 'expired', 'closed']);
const ERROR_REASONS = Object.freeze(['no-room', 'full', 'busy', 'slow-down', 'invalid']);
const ROLES = Object.freeze(['host', 'follower']);

const CODE_LOOKALIKES = Object.freeze({ O: '0', I: '1', L: '1' });
const CODE_SEPARATORS = /[\s-]/g;
const CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);
const CODE_GROUP = ROOM_CODE_LENGTH / 2;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const wrapUnit = (value) => value - Math.floor(value);

export function normalizeRoomCode(text) {
  if (typeof text !== 'string' || text.length > ROOM_CODE_LENGTH * 2) return null;
  const code = text.toUpperCase().replace(CODE_SEPARATORS, '').replace(/[OIL]/g, (letter) => CODE_LOOKALIKES[letter]);
  return CODE_PATTERN.test(code) ? code : null;
}

export const formatRoomCode = (code) => `${code.slice(0, CODE_GROUP)}-${code.slice(CODE_GROUP)}`;

export function pickSyncedSettings(settings) {
  return Object.fromEntries(SYNCED_FIELDS.map((field) => [field, settings[field]]));
}

export function cleanSyncedSettings(raw) {
  if (!isPlainObject(raw)) return null;
  return pickSyncedSettings(sanitizeSettings(raw));
}

export function cleanClock(raw) {
  if (!isPlainObject(raw)) return null;
  const { time, hue, pulse, rate, hueRate, pulseRate, speedBoost, scale } = raw;
  if (![time, hue, pulse, rate, hueRate, pulseRate, speedBoost, scale].every(isFiniteNumber)) return null;
  return {
    time: clamp(time, 0, MAX_SCENE_TIME),
    hue: wrapUnit(hue),
    pulse: wrapUnit(pulse),
    rate: clamp(rate, 0, LIMITS.speed.max),
    hueRate: clamp(hueRate, 0, LIMITS.hueRate.max),
    pulseRate: clamp(pulseRate, 0, LIMITS.pulseHz.max),
    speedBoost: clamp(speedBoost, 1, 1 + LIMITS.reactionSpeed.max),
    scale: clamp(scale, MIN_TIME_SCALE, 1),
  };
}

export function cleanState(raw) {
  if (!isPlainObject(raw) || typeof raw.playing !== 'boolean') return null;
  const settings = cleanSyncedSettings(raw.settings);
  const clock = cleanClock(raw.clock);
  if (!settings || !clock) return null;
  return { type: 'state', settings, playing: raw.playing, clock };
}

const isRoomSize = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_ROOM_SIZE;

function readJson(text) {
  if (typeof text !== 'string' || text.length > MAX_MESSAGE_BYTES) return null;
  try {
    const value = JSON.parse(text);
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}

const CLIENT_MESSAGES = Object.freeze({
  host: () => ({ type: 'host' }),
  leave: () => ({ type: 'leave' }),
  ping: () => ({ type: 'ping' }),
  join: (raw) => {
    const code = normalizeRoomCode(raw.code);
    return code ? { type: 'join', code } : null;
  },
  state: cleanState,
});

const SERVER_MESSAGES = Object.freeze({
  room: (raw) => {
    const code = normalizeRoomCode(raw.code);
    if (!code || !ROLES.includes(raw.role) || !isRoomSize(raw.count)) return null;
    return { type: 'room', code, role: raw.role, count: raw.count };
  },
  count: (raw) => (isRoomSize(raw.count) ? { type: 'count', count: raw.count } : null),
  pong: () => ({ type: 'pong' }),
  state: cleanState,
  ended: (raw) => (END_REASONS.includes(raw.reason) ? { type: 'ended', reason: raw.reason } : null),
  error: (raw) => (ERROR_REASONS.includes(raw.reason) ? { type: 'error', reason: raw.reason } : null),
});

function parseWith(table, text) {
  const raw = readJson(text);
  if (!raw || typeof raw.type !== 'string' || !Object.hasOwn(table, raw.type)) return null;
  return table[raw.type](raw);
}

export const parseClientMessage = (text) => parseWith(CLIENT_MESSAGES, text);
export const parseServerMessage = (text) => parseWith(SERVER_MESSAGES, text);
