import { CLOCK_NUDGE, clamp } from './engine.js';
import { MAX_MESSAGE_BYTES, SYNC_PATH, normalizeRoomCode } from './syncprotocol.js';

export const SETTINGS_APPLY_GAP_MS = 500;
export const PLAYING_APPLY_GAP_MS = 1000;
export const CLOCK_ACCEPT_GAP_MS = 250;
export const JUMP_GAP_MS = 20000;
export const JUMP_BUDGET = Object.freeze({ jumps: 3, windowMs: 120000 });
export const HELD_BACK_JUMP_GAP_MS = 30000;
export const SETTLE_BEFORE_JUMP_MS = 4500;
const HELD_BACK_SHARE = 0.9;
export const STALE_CLOCK_SECONDS = 3;
export const JUMP_ERRORS = Object.freeze({ time: 0.4, hue: 0.03, pulse: 0.2 });
const NUDGE_GAINS = Object.freeze({ time: 0.2, hue: 2, pulse: 0.5 });
const CONNECT_TIMEOUT_MS = 6000;
const LATENCY_SAMPLES = 5;
const MAX_ONE_WAY_SECONDS = 0.5;
const HASH_KEY = 'sync';
export const RATE_WINDOW_SECONDS = 1.5;
const MIN_RATE_SPAN_SECONDS = 0.25;

const wrapUnit = (value) => value - Math.floor(value);
export const wrappedGap = (target, current) => wrapUnit(target - current + 0.5) - 0.5;

export function projectClock(clock, ageSeconds, playing) {
  const age = playing ? Math.max(0, ageSeconds) : 0;
  return {
    time: clock.time + clock.rate * age,
    hue: wrapUnit(clock.hue + clock.hueRate * age),
    pulse: wrapUnit(clock.pulse + clock.pulseRate * age),
    rate: playing ? clock.rate : 0,
    speedBoost: clock.speedBoost,
    scale: clock.scale,
  };
}

export function createRateMeter(windowSeconds = RATE_WINDOW_SECONDS) {
  let samples = [];
  let travelled = { time: 0, hue: 0, pulse: 0 };
  return {
    record(nowSeconds, rates, stepSeconds) {
      travelled = {
        time: travelled.time + rates.time * stepSeconds,
        hue: travelled.hue + rates.hue * stepSeconds,
        pulse: travelled.pulse + rates.pulse * stepSeconds,
      };
      samples.push({ at: nowSeconds, ...travelled });
      samples = samples.filter((sample) => nowSeconds - sample.at <= windowSeconds);
    },
    rates(nowSeconds, fallback) {
      const recent = samples.filter((sample) => nowSeconds - sample.at <= windowSeconds);
      if (recent.length < 2) return fallback;
      const first = recent[0];
      const span = nowSeconds - first.at;
      if (span < MIN_RATE_SPAN_SECONDS) return fallback;
      const last = recent[recent.length - 1];
      return { time: (last.time - first.time) / span, hue: (last.hue - first.hue) / span, pulse: (last.pulse - first.pulse) / span };
    },
  };
}

const nudgeFor = (error, gain) => clamp(1 + error * gain, CLOCK_NUDGE.min, CLOCK_NUDGE.max);

export function steerClock(sceneClock, target, { pulseMatters = true } = {}) {
  const errors = {
    time: target.time - sceneClock.time,
    hue: wrappedGap(target.hue, sceneClock.hue),
    pulse: pulseMatters ? wrappedGap(target.pulse, sceneClock.pulse) : 0,
  };
  const needsJump = Object.keys(JUMP_ERRORS).some((key) => Math.abs(errors[key]) > JUMP_ERRORS[key]);
  const nudges = { time: nudgeFor(errors.time, NUDGE_GAINS.time), hue: nudgeFor(errors.hue, NUDGE_GAINS.hue), pulse: nudgeFor(errors.pulse, NUDGE_GAINS.pulse) };
  return { errors, needsJump, follow: { speedBoost: target.speedBoost, nudges } };
}

export function createLatencyEstimator() {
  const roundTrips = [];
  return {
    add(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return;
      roundTrips.push(seconds);
      if (roundTrips.length > LATENCY_SAMPLES) roundTrips.shift();
    },
    oneWay() {
      if (!roundTrips.length) return 0;
      const sorted = [...roundTrips].sort((first, second) => first - second);
      return Math.min(sorted[Math.floor(sorted.length / 2)] / 2, MAX_ONE_WAY_SECONDS);
    },
  };
}

export function createJumpBudget({ jumps, windowMs } = JUMP_BUDGET) {
  let times = [];
  const recentAt = (now) => times.filter((time) => now - time < windowMs);
  return {
    record(now) {
      times = [...recentAt(now), now];
    },
    isSpentBy(now) {
      return recentAt(now).length + 1 >= jumps;
    },
    reset() {
      times = [];
    },
  };
}

export const isHeldBackByOwnLimiter = (ownScale, hostScale) => ownScale < hostScale * HELD_BACK_SHARE;

export function mayJumpClock({ needsJump, now, lastJumpAt, lastSettingsChangeAt, heldBack }) {
  if (!needsJump || now - lastSettingsChangeAt < SETTLE_BEFORE_JUMP_MS) return false;
  return now - lastJumpAt >= (heldBack ? HELD_BACK_JUMP_GAP_MS : JUMP_GAP_MS);
}

const sameJson = (first, second) => JSON.stringify(first) === JSON.stringify(second);

export function createLatestGate(gapMilliseconds, apply, { now = () => globalThis.performance.now(), setTimer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout } = {}) {
  let lastApplied = -Infinity;
  let current = { value: undefined };
  let pending = null;
  let timer = null;
  let applied = 0;
  const flush = () => {
    timer = null;
    if (pending === null) return;
    const { value } = pending;
    pending = null;
    if (sameJson(value, current.value)) return;
    current = { value };
    lastApplied = now();
    applied += 1;
    apply(value);
  };
  return {
    push(value) {
      if (pending === null && sameJson(value, current.value)) return;
      pending = { value };
      const wait = lastApplied + gapMilliseconds - now();
      if (wait <= 0) {
        clearTimer(timer);
        flush();
        return;
      }
      if (timer === null) timer = setTimer(flush, wait);
    },
    cancel() {
      clearTimer(timer);
      timer = null;
      pending = null;
      current = { value: undefined };
    },
    applied: () => applied,
  };
}

export function syncUrlFor(location) {
  const url = new URL(SYNC_PATH, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.hash = '';
  url.search = '';
  return url.href;
}

export function roomLinkFor(location, code) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = `${HASH_KEY}=${code}`;
  return url.href;
}

export function codeFromHash(hash) {
  const match = /^#?sync=([^&]*)$/.exec(hash || '');
  if (!match) return null;
  try {
    return normalizeRoomCode(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

export function connectToRelay(url, { onOpen, onMessage, onClose }, WebSocketImpl = globalThis.WebSocket) {
  let socket;
  let finished = false;
  let opened = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    onClose(opened);
  };
  const timeout = setTimeout(() => {
    socket?.close();
    finish();
  }, CONNECT_TIMEOUT_MS);
  try {
    socket = new WebSocketImpl(url);
  } catch (error) {
    console.warn('Watch together could not open a connection', error);
    queueMicrotask(finish);
    return { send: () => false, close: () => {} };
  }
  socket.addEventListener('open', () => {
    opened = true;
    clearTimeout(timeout);
    onOpen();
  });
  socket.addEventListener('message', (event) => onMessage(event.data));
  socket.addEventListener('close', finish);
  socket.addEventListener('error', finish);
  return {
    send(message) {
      const text = JSON.stringify(message);
      if (finished || socket.readyState !== WebSocketImpl.OPEN || text.length > MAX_MESSAGE_BYTES) return false;
      socket.send(text);
      return true;
    },
    close() {
      finished = true;
      clearTimeout(timeout);
      socket.close();
    },
  };
}
