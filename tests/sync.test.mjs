import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLOCK_NUDGE, LIMITS, buildFrame, createScene, effectiveBrightness, estimateLuminance, limiterScale, readClock, requestClockJump, setScreenAspects, stepScene } from '../js/engine.js';
import { MIN_TIME_SCALE } from '../js/crossings.js';
import { PALETTES } from '../js/presets.js';
import { REDUCED_MOTION_REACTION_CAP, resolveLook, sanitizeSettings, settingsFromPreset } from '../js/settings.js';
import {
  JUMP_ERRORS, SETTINGS_APPLY_GAP_MS, HELD_BACK_JUMP_GAP_MS, JUMP_BUDGET, JUMP_GAP_MS, createJumpBudget, RATE_WINDOW_SECONDS, SETTLE_BEFORE_JUMP_MS, createRateMeter, isHeldBackByOwnLimiter, mayJumpClock, STALE_CLOCK_SECONDS, codeFromHash, createLatestGate, projectClock, roomLinkFor, steerClock, syncUrlFor, wrappedGap,
} from '../js/sync.js';
import {
  MAX_MESSAGE_BYTES, MAX_ROOM_SIZE, SYNCED_FIELDS, cleanClock, cleanState, cleanSyncedSettings, formatRoomCode, normalizeRoomCode, parseClientMessage, parseServerMessage, pickSyncedSettings,
} from '../js/syncprotocol.js';
import { createTogether } from '../js/together.js';
import { MAX_FLASHES_PER_SECOND, WCAG_LUMINANCE_STEP, worstFlashesPerSecond } from './flashcounter.mjs';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const FPS = 60;
const DT = 1 / FPS;
const STRICT_STEP = 0.005;
const STRICT_MAX_FLASHES = 2;
const HEARTBEAT_SECONDS = 1;
const LATENCY_SECONDS = 0.08;
const CLOCK_TOLERANCE = 0.15;
const WIDE_ASPECT = 16 / 9;
const results = [];
let failures = 0;

function check(name, run) {
  try {
    run();
    results.push(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
}

const partyMaximum = { ...settingsFromPreset('party'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max };
const stateOf = (settings, clock, playing = true) => ({ type: 'state', settings: pickSyncedSettings(settings), playing, clock });

function createFakeTimers() {
  let current = 0;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => current,
    setTimer: (callback, wait) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: current + wait, callback });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    advanceTo(time) {
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= time).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        current = due[1].at;
        due[1].callback();
      }
      current = time;
    },
  };
}

function simulateFollowing({ hostSettings, followerSettings = settingsFromPreset('calm'), seconds = 30, hostWarmup = 20, hostChangesAt = null, followerAspect = WIDE_ASPECT, reducedMotion = false }) {
  const timers = createFakeTimers();
  let hostCurrent = hostSettings;
  const hostScene = createScene(PALETTES, resolveLook(hostCurrent));
  setScreenAspects(hostScene, WIDE_ASPECT);
  for (let index = 0; index < hostWarmup * FPS; index += 1) stepScene(hostScene, resolveLook(hostCurrent), DT);
  let followed = followerSettings;
  const followerScene = createScene(PALETTES, resolveLook(followed, { reducedMotion }));
  setScreenAspects(followerScene, followerAspect);
  let lastSettingsChangeAt = -Infinity;
  const gate = createLatestGate(SETTINGS_APPLY_GAP_MS, (synced) => {
    const next = sanitizeSettings({ ...followed, ...synced });
    if (JSON.stringify(pickSyncedSettings(next)) !== JSON.stringify(pickSyncedSettings(followed))) lastSettingsChangeAt = timers.now();
    followed = next;
  }, timers);
  const inFlight = [];
  let sample = null;
  let lastJump = -Infinity;
  let clockNow = 0;
  const series = [];
  const errors = [];
  let jumps = 0;
  let highestBrightness = 0;
  for (let index = 0; index < seconds * FPS; index += 1) {
    const now = index * DT;
    clockNow = now;
    timers.advanceTo(now * 1000);
    const change = hostChangesAt ? hostChangesAt(now) : null;
    if (change) hostCurrent = change;
    stepScene(hostScene, resolveLook(hostCurrent), DT);
    const sendsNow = change || index % (HEARTBEAT_SECONDS * FPS) === 0;
    if (sendsNow) inFlight.push({ arrives: now + LATENCY_SECONDS, text: JSON.stringify(stateOf(hostCurrent, readClock(hostScene))) });
    while (inFlight.length && inFlight[0].arrives <= now) {
      const message = parseServerMessage(inFlight.shift().text);
      gate.push(message.settings);
      sample = { clock: message.clock, receivedAt: now };
    }
    let follow;
    if (sample) {
      const target = projectClock(sample.clock, now - sample.receivedAt + LATENCY_SECONDS, true);
      const steering = steerClock(readClock(followerScene), target, { pulseMatters: sample.clock.pulseRate > 0 });
      follow = steering.follow;
      const mayJump = mayJumpClock({ needsJump: steering.needsJump, now: now * 1000, lastJumpAt: lastJump * 1000, lastSettingsChangeAt, heldBack: isHeldBackByOwnLimiter(limiterScale(followerScene), sample.clock.scale) });
      if (mayJump && requestClockJump(followerScene, () => projectClock(sample.clock, clockNow - sample.receivedAt + LATENCY_SECONDS, true))) {
        lastJump = now;
        jumps += 1;
      }
    }
    stepScene(followerScene, { ...resolveLook(followed, { reducedMotion }), follow }, DT);
    series.push(estimateLuminance(buildFrame(followerScene)));
    highestBrightness = Math.max(highestBrightness, effectiveBrightness(followerScene));
    errors.push(Math.abs(hostScene.time - followerScene.time));
  }
  return { hostScene, followerScene, series, errors, jumps, highestBrightness, followed, applied: gate.applied() };
}

const LATE_JOIN_SECONDS = 45;

const beamGap = (first, second) => Math.max(...first.beams.map((beam, index) => {
  const other = second.beams[index];
  return Math.max(Math.abs(beam.x - other.x), Math.abs(beam.y - other.y), Math.abs(beam.dx - other.dx), Math.abs(beam.dy - other.dy));
}));

check('room codes are normalised: lower case, dashes, spaces and look-alike letters', () => {
  assert.equal(normalizeRoomCode('abcde-fghjk'), 'ABCDEFGHJK');
  assert.equal(normalizeRoomCode(' 0o1il 23456 '), '0011123456');
  assert.equal(formatRoomCode('ABCDEFGHJK'), 'ABCDE-FGHJK');
  for (const bad of ['', 'ABCDEFGHJ', 'ABCDEFGHJKM', 'ABCDEFGHJU', '<script>', 12345, null, 'A'.repeat(500)]) assert.equal(normalizeRoomCode(bad), null, String(bad));
});

check('links carry the code in the hash and the relay is the sync path on the same origin', () => {
  const live = new URL('https://quietbeams.drew-gnr.xyz/?test=1#old');
  assert.equal(syncUrlFor(live), 'wss://quietbeams.drew-gnr.xyz/sync');
  assert.equal(syncUrlFor(new URL('http://127.0.0.1:19300/index.html')), 'ws://127.0.0.1:19300/sync');
  assert.equal(syncUrlFor(new URL('https://example.org/beams/index.html')), 'wss://example.org/beams/sync');
  assert.equal(roomLinkFor(live, 'ABCDEFGHJK'), 'https://quietbeams.drew-gnr.xyz/#sync=ABCDEFGHJK');
  assert.equal(codeFromHash('#sync=abcde-fghjk'), 'ABCDEFGHJK');
  assert.equal(codeFromHash('#sync=ABCDE%2DFGHJK'), 'ABCDEFGHJK');
  for (const hash of ['', '#', '#sync=', '#sync=nope', '#other=ABCDEFGHJK', '#sync=ABCDEFGHJK&x=1']) assert.equal(codeFromHash(hash), null, hash);
});

check('changing the ring bars during a clock jump hold does not end the dark hold early', () => {
  const look = resolveLook({ ...settingsFromPreset('party'), style: 'rings', ringBars: 64 });
  const scene = createScene(PALETTES, look);
  for (let index = 0; index < 3 * FPS; index += 1) stepScene(scene, look, DT);
  assert.ok(requestClockJump(scene, () => ({ time: 500, hue: 0.3, pulse: 0.2, scale: 1 })));
  while (scene.pendingChange) stepScene(scene, look, DT);
  for (let index = 0; index < FPS / 4; index += 1) stepScene(scene, look, DT);
  const holdBefore = scene.dipHold;
  assert.ok(holdBefore > 0.5, `the hold was ${holdBefore} s`);
  const changed = { ...look, ringBars: 32 };
  const framesAfterChange = Math.round(holdBefore * FPS * 0.9);
  for (let index = 0; index < framesAfterChange; index += 1) {
    stepScene(scene, changed, DT);
    assert.ok(scene.dipHold > 0, `the dark hold ended ${(index * DT).toFixed(2)} s after the ring change, ${holdBefore.toFixed(2)} s were left`);
  }
  assert.equal(scene.ringLook.bars, 32);
});

check('a malformed percent escape in the link reads as no code instead of throwing', () => {
  for (const hash of ['#sync=%', '#sync=%E0%A4%A', '#sync=%ZZ', '#sync=ABCDE%']) assert.equal(codeFromHash(hash), null, hash);
});

check('synced settings are clamped to the slider ranges and unknown or local fields are dropped', () => {
  const hostile = { ...partyMaximum, brightness: 9, speed: -4, beams: 1e9, warmth: 'hot', palette: 'blood red', motion: 'strobe', style: '<img>', sound: true, volume: 1, reaction: 1, autoHide: true, strobe: true, __proto__: { polluted: true } };
  const clean = cleanSyncedSettings(hostile);
  assert.deepEqual(Object.keys(clean).sort(), [...SYNCED_FIELDS].sort());
  assert.equal(clean.brightness, LIMITS.brightness.max);
  assert.equal(clean.speed, LIMITS.speed.min);
  assert.equal(clean.beams, LIMITS.beams.max);
  assert.equal(clean.warmth, settingsFromPreset('party').warmth);
  assert.ok(Object.hasOwn(PALETTES, clean.palette));
  assert.equal(clean.motion, 'fan');
  assert.equal(clean.style, 'lasers');
  for (const field of ['sound', 'volume', 'reaction', 'autoHide', 'bgBlur', 'bgDim', 'followMusic', 'polluted']) assert.ok(!Object.hasOwn(clean, field), field);
  assert.equal(clean.strobe, 0, 'a strobe that is not a number was kept');
  assert.equal(cleanSyncedSettings({ ...partyMaximum, strobe: 9 }).strobe, LIMITS.strobe.max);
  assert.equal(cleanSyncedSettings('party'), null);
  assert.equal(cleanSyncedSettings([1, 2]), null);
});

check('every synced number equals what the matching slider could be set to', () => {
  const values = { speed: 0.537, brightness: 0.333, beams: 7.4, warmth: 0.26, motionAmount: 0.71, thickness: 1.23, dimness: 0.44, ringBars: 61, ringSmoothing: 0.35, ringGlow: 0.95 };
  const clean = cleanSyncedSettings({ ...settingsFromPreset('adhd'), ...values });
  for (const [key, value] of Object.entries(values)) {
    const { min, max, step } = LIMITS[key];
    const steps = (clean[key] - min) / step;
    assert.ok(clean[key] >= min && clean[key] <= max, `${key} ${clean[key]} outside ${min} to ${max}`);
    assert.ok(Math.abs(steps - Math.round(steps)) < 1e-6 || clean[key] === max, `${key} ${clean[key]} from ${value} is not on a slider step`);
  }
});

check('clock values are checked: numbers only, rates capped, phases wrapped', () => {
  assert.equal(cleanClock({ time: '1', hue: 0, pulse: 0, rate: 1, hueRate: 0, pulseRate: 0, speedBoost: 1, scale: 1 }), null);
  assert.equal(cleanClock({ time: 1, hue: 0, pulse: 0, rate: 1, hueRate: 0, pulseRate: 0, speedBoost: 1 }), null);
  assert.equal(cleanClock(null), null);
  const clock = cleanClock({ time: -5, hue: 3.5, pulse: -0.25, rate: 99, hueRate: 1, pulseRate: 60, speedBoost: 9, scale: 0 });
  assert.deepEqual(clock, { time: 0, hue: 0.5, pulse: 0.75, rate: LIMITS.speed.max, hueRate: LIMITS.hueRate.max, pulseRate: LIMITS.pulseHz.max, speedBoost: 1 + LIMITS.reactionSpeed.max, scale: MIN_TIME_SCALE });
  assert.equal(cleanClock({ time: 1, hue: 0, pulse: 0, rate: 1, hueRate: 0, pulseRate: 0, speedBoost: 0.2, scale: 1 }).speedBoost, 1);
});

check('state messages need a boolean playing flag, settings and a clock', () => {
  const clock = { time: 1, hue: 0, pulse: 0, rate: 1, hueRate: 0, pulseRate: 0, speedBoost: 1, scale: 1 };
  assert.equal(cleanState({ settings: partyMaximum, playing: 'yes', clock }), null);
  assert.equal(cleanState({ settings: null, playing: true, clock }), null);
  assert.equal(cleanState({ settings: partyMaximum, playing: true }), null);
  assert.deepEqual(Object.keys(cleanState({ settings: partyMaximum, playing: false, clock, extra: 'text' })).sort(), ['clock', 'playing', 'settings', 'type']);
});

check('client and server messages are parsed strictly and nothing else gets through', () => {
  assert.deepEqual(parseClientMessage('{"type":"host","name":"me"}'), { type: 'host' });
  assert.deepEqual(parseClientMessage('{"type":"join","code":"abcde-fghjk"}'), { type: 'join', code: 'ABCDEFGHJK' });
  for (const text of ['', 'null', '[]', '"host"', '{"type":"chat","text":"hi"}', '{"type":"join","code":"x"}', `{"type":"host","pad":"${'x'.repeat(MAX_MESSAGE_BYTES)}"}`, '{"type":"constructor"}', '{"type":"__proto__"}']) {
    assert.equal(parseClientMessage(text), null, text.slice(0, 40));
  }
  assert.deepEqual(parseServerMessage('{"type":"count","count":3}'), { type: 'count', count: 3 });
  for (const text of [`{"type":"count","count":${MAX_ROOM_SIZE + 1}}`, '{"type":"count","count":0}', '{"type":"count","count":1.5}', '{"type":"ended","reason":"click evil.example"}', '{"type":"error","reason":"anything"}', '{"type":"room","code":"ABCDEFGHJK","role":"admin","count":1}']) {
    assert.equal(parseServerMessage(text), null, text);
  }
});

check('the receive gate applies at most one change per 500 ms and always ends on the latest', () => {
  const timers = createFakeTimers();
  const applied = [];
  const gate = createLatestGate(SETTINGS_APPLY_GAP_MS, (value) => applied.push({ value, at: timers.now() }), timers);
  for (let tick = 0; tick < 30; tick += 1) {
    timers.advanceTo(tick * 100);
    gate.push(tick % 2 ? 'calm' : 'party');
  }
  timers.advanceTo(10000);
  const before = applied.length;
  gate.push('calm');
  timers.advanceTo(10100);
  gate.push('party');
  assert.equal(applied.length, before + 1, 'repeating the current value is not a change and does not hold back the next one');
  assert.equal(applied[applied.length - 1].at, 10100);
  applied.splice(before);
  const gaps = applied.slice(1).map((entry, index) => entry.at - applied[index].at);
  assert.ok(gaps.every((gap) => gap >= SETTINGS_APPLY_GAP_MS), `gaps ${gaps.join(',')}`);
  assert.ok(applied.length <= 7, `${applied.length} changes applied in 3 seconds`);
  assert.equal(applied[applied.length - 1].value, 'calm');
  timers.advanceTo(20000);
  gate.push('calm');
  gate.push('party');
  gate.cancel();
  timers.advanceTo(30000);
  assert.equal(applied[applied.length - 1].value, 'calm', 'a cancelled change waiting in the gate is dropped');
});

check('clock steering nudges by at most 10 percent and asks for a jump only on a big gap', () => {
  const here = { time: 10, hue: 0.5, pulse: 0.5 };
  assert.deepEqual(steerClock(here, { time: 10, hue: 0.5, pulse: 0.5, speedBoost: 1.2 }).follow, { speedBoost: 1.2, nudges: { time: 1, hue: 1, pulse: 1 } });
  const ahead = steerClock(here, { time: 10.3, hue: 0.52, pulse: 0.6, rate: 1 });
  assert.ok(!ahead.needsJump);
  for (const rate of Object.values(ahead.follow.nudges)) assert.ok(rate > 1 && rate <= CLOCK_NUDGE.max, String(rate));
  const behind = steerClock(here, { time: 9.7, hue: 0.49, pulse: 0.45, rate: 1 });
  for (const rate of Object.values(behind.follow.nudges)) assert.ok(rate < 1 && rate >= CLOCK_NUDGE.min, String(rate));
  assert.ok(steerClock(here, { time: 10 + JUMP_ERRORS.time + 0.1, hue: 0.5, pulse: 0.5 }).needsJump);
  assert.ok(steerClock(here, { time: 10, hue: 0.5 + JUMP_ERRORS.hue + 0.01, pulse: 0.5 }).needsJump);
  assert.ok(!steerClock(here, { time: 10, hue: 0.5, pulse: 0.95 }, { pulseMatters: false }).needsJump);
  assert.ok(Math.abs(wrappedGap(0.05, 0.95) - 0.1) < 1e-9);
  assert.ok(Math.abs(projectClock({ time: 5, hue: 0.9, pulse: 0.5, rate: 1.2, hueRate: 0.02, pulseRate: 1 }, 10, true).hue - 0.1) < 1e-9);
  assert.equal(projectClock({ time: 5, hue: 0, pulse: 0, rate: 1.2, hueRate: 0, pulseRate: 0 }, 10, false).time, 5);
  assert.ok(STALE_CLOCK_SECONDS > HEARTBEAT_SECONDS * 2);
});

check('the host measures its clock rates against the wall clock, so slow or capped frames do not make followers run ahead', () => {
  const meter = createRateMeter();
  const fallback = { time: 9, hue: 9, pulse: 9 };
  assert.deepEqual(meter.rates(0, fallback), fallback);
  for (let frame = 0; frame <= 20; frame += 1) meter.record(frame * 0.8, { time: 1.2, hue: 0.1, pulse: 0.5 }, 0.1);
  const slow = meter.rates(16, fallback);
  assert.ok(Math.abs(slow.time - 0.15) < 1e-9 && Math.abs(slow.hue - 0.0125) < 1e-9 && Math.abs(slow.pulse - 0.0625) < 1e-9, JSON.stringify(slow));
  const steady = createRateMeter();
  for (let frame = 0; frame <= 120; frame += 1) steady.record(frame / 60, { time: 0.7, hue: 0.05, pulse: 0.3 }, 1 / 60);
  const smooth = steady.rates(2, fallback);
  assert.ok(Math.abs(smooth.time - 0.7) < 0.01, JSON.stringify(smooth));
  assert.deepEqual(steady.rates(2 + RATE_WINDOW_SECONDS + 1, fallback), fallback);
});

check('a follower that would need a third clock jump within two minutes stops chasing the clock', () => {
  assert.equal(JUMP_GAP_MS, 20000);
  assert.deepEqual({ ...JUMP_BUDGET }, { jumps: 3, windowMs: 120000 });
  const budget = createJumpBudget();
  assert.equal(budget.isSpentBy(0), false);
  budget.record(0);
  assert.equal(budget.isSpentBy(JUMP_GAP_MS), false);
  budget.record(JUMP_GAP_MS);
  assert.equal(budget.isSpentBy(2 * JUMP_GAP_MS), true);
  assert.equal(budget.isSpentBy(JUMP_BUDGET.windowMs + 1), false, 'a jump older than two minutes still counted');
  budget.reset();
  assert.equal(budget.isSpentBy(2 * JUMP_GAP_MS), false);
});

check('clock jumps wait until the look has settled and are spaced out, more widely while the own limiter is slower than the host', () => {
  const base = { needsJump: true, now: 100000, lastJumpAt: -Infinity, lastSettingsChangeAt: 0, heldBack: false };
  assert.equal(mayJumpClock(base), true);
  assert.equal(mayJumpClock({ ...base, needsJump: false }), false);
  assert.equal(mayJumpClock({ ...base, lastSettingsChangeAt: base.now - SETTLE_BEFORE_JUMP_MS + 1 }), false);
  assert.equal(mayJumpClock({ ...base, lastJumpAt: base.now - JUMP_GAP_MS + 1 }), false);
  assert.equal(mayJumpClock({ ...base, lastJumpAt: base.now - JUMP_GAP_MS }), true);
  assert.equal(mayJumpClock({ ...base, heldBack: true, lastJumpAt: base.now - JUMP_GAP_MS }), false);
  assert.equal(mayJumpClock({ ...base, heldBack: true, lastJumpAt: base.now - HELD_BACK_JUMP_GAP_MS }), true);
  assert.equal(isHeldBackByOwnLimiter(0.5, 0.9), true);
  assert.equal(isHeldBackByOwnLimiter(0.46, 0.47), false);
});

check('the engine clamps clock nudges, so a hostile rate cannot speed a scene past the caps', () => {
  const look = resolveLook(partyMaximum);
  const scene = createScene(PALETTES, look);
  for (let index = 0; index < 10 * FPS; index += 1) stepScene(scene, { ...look, follow: { speedBoost: 100, nudges: { time: 100, hue: 100, pulse: 100 } } }, DT);
  assert.ok(scene.rates.time <= LIMITS.speed.max + 1e-9, `scene rate ${scene.rates.time}`);
  assert.ok(scene.rates.hue <= LIMITS.hueRate.max + 1e-9, `hue rate ${scene.rates.hue}`);
  assert.ok(scene.rates.pulse <= LIMITS.pulseHz.max + 1e-9, `pulse rate ${scene.rates.pulse}`);
  const calm = resolveLook(settingsFromPreset('calm'));
  const slow = createScene(PALETTES, calm);
  for (let index = 0; index < 10 * FPS; index += 1) stepScene(slow, { ...calm, follow: { speedBoost: 'x', nudges: { time: 100, hue: 'x', pulse: NaN } } }, DT);
  assert.ok(slow.rates.time <= calm.speed * CLOCK_NUDGE.max + 1e-6, `calm rate ${slow.rates.time}`);
  const gentle = resolveLook({ ...partyMaximum, motionAmount: LIMITS.motionAmount.min });
  const held = createScene(PALETTES, gentle);
  for (let index = 0; index < 10 * FPS; index += 1) stepScene(held, { ...gentle, follow: { speedBoost: 100, nudges: { time: CLOCK_NUDGE.max } } }, DT);
  assert.ok(held.rates.time <= LIMITS.speed.max * LIMITS.motionAmount.min + 1e-6, `rate ${held.rates.time} above what the motion amount slider allows`);
});

check('the scene needs no random numbers: two scenes on the same settings and clock draw the same beams', () => {
  const realRandom = Math.random;
  Math.random = () => { throw new Error('the scene used Math.random'); };
  try {
    const look = resolveLook(settingsFromPreset('adhd'));
    const first = createScene(PALETTES, look);
    const second = createScene(PALETTES, look);
    for (let index = 0; index < 5 * FPS; index += 1) {
      stepScene(first, look, DT);
      stepScene(second, look, DT);
    }
    assert.equal(beamGap(buildFrame(first), buildFrame(second)), 0);
  } finally {
    Math.random = realRandom;
  }
  for (const file of ['engine.js', 'crossings.js', 'render.js', 'renderer.js', 'styles.js', 'sync.js', 'syncprotocol.js', 'together.js']) {
    assert.ok(!readFileSync(join(projectRoot, 'js', file), 'utf8').includes('Math.random'), `${file} uses Math.random`);
  }
});

check('a clock jump dips the light first and moves the clock only when it is nearly dark', () => {
  const look = resolveLook(settingsFromPreset('party'));
  const scene = createScene(PALETTES, look);
  for (let index = 0; index < 5 * FPS; index += 1) stepScene(scene, look, DT);
  assert.ok(requestClockJump(scene, () => ({ time: 500, hue: 0.3, pulse: 0.2 })));
  assert.ok(!requestClockJump(scene, () => ({ time: 900, hue: 0, pulse: 0 })), 'a second jump is refused while one is pending');
  let dipWhenMoved = null;
  for (let index = 0; index < 3 * FPS; index += 1) {
    const before = scene.time;
    stepScene(scene, look, DT);
    if (dipWhenMoved === null && scene.time - before > 1) dipWhenMoved = scene.dip;
  }
  assert.ok(dipWhenMoved !== null && dipWhenMoved < 0.15, `the clock moved at dip ${dipWhenMoved}`);
  assert.ok(scene.time > 500 && scene.time < 505);
  assert.ok(scene.dip > 0.9, `the light came back to ${scene.dip}`);
});

for (const [label, settings] of [['party at slider maximums', partyMaximum], ['party defaults', settingsFromPreset('party')], ['adhd defaults', settingsFromPreset('adhd')], ['calm defaults', settingsFromPreset('calm')]]) {
  check(`a follower joining late catches up with the host and then draws the same beams, ${label}`, () => {
    const run = simulateFollowing({ hostSettings: settings, seconds: LATE_JOIN_SECONDS });
    const tail = run.errors.slice(-5 * FPS);
    assert.ok(Math.max(...tail) < CLOCK_TOLERANCE, `clock gap in the last 5 s up to ${Math.max(...tail).toFixed(3)} scene seconds`);
    assert.ok(run.jumps <= 2, `${run.jumps} jumps`);
    const gap = beamGap(buildFrame(run.hostScene), buildFrame(run.followerScene));
    assert.ok(gap < 0.05, `beam positions differ by ${gap.toFixed(3)}`);
    const hostLight = estimateLuminance(buildFrame(run.hostScene));
    const followerLight = estimateLuminance(buildFrame(run.followerScene));
    assert.ok(Math.abs(followerLight / hostLight - 1) < 0.05, `light ${followerLight.toFixed(4)} against ${hostLight.toFixed(4)}`);
  });
}

for (const [label, hostChangesAt] of [
  ['party and calm every 100 ms', (time) => (Math.abs(time / 0.1 - Math.round(time / 0.1)) < 1e-6 ? settingsFromPreset(Math.round(time / 0.1) % 2 ? 'calm' : 'party') : null)],
  ['brightness minimum and maximum every 100 ms', (time) => (Math.abs(time / 0.1 - Math.round(time / 0.1)) < 1e-6 ? { ...partyMaximum, brightness: Math.round(time / 0.1) % 2 ? LIMITS.brightness.min : LIMITS.brightness.max } : null)],
  ['every style in turn every 100 ms', (time) => (Math.abs(time / 0.1 - Math.round(time / 0.1)) < 1e-6 ? { ...partyMaximum, style: ['lasers', 'ambient', 'rings'][Math.round(time / 0.1) % 3] } : null)],
]) {
  check(`a host flipping ${label} does not flash on the follower`, () => {
    const run = simulateFollowing({ hostSettings: settingsFromPreset('party'), hostChangesAt, seconds: 20 });
    const measured = run.series.slice(4 * FPS);
    const wcag = worstFlashesPerSecond(measured, FPS, WCAG_LUMINANCE_STEP);
    const strict = worstFlashesPerSecond(measured, FPS, STRICT_STEP);
    assert.ok(wcag <= MAX_FLASHES_PER_SECOND, `${wcag} flashes per second`);
    assert.ok(strict <= STRICT_MAX_FLASHES, `${strict} flashes per second at the strict step`);
    assert.ok(run.applied <= 20 * 1000 / SETTINGS_APPLY_GAP_MS + 1, `${run.applied} changes applied`);
    assert.ok(run.highestBrightness <= LIMITS.brightness.max + 1e-9, `brightness ${run.highestBrightness}`);
  });
}

check('a follower on a portrait phone stays inside its own limiter and never jumps while held back', () => {
  const run = simulateFollowing({ hostSettings: { ...partyMaximum, motion: 'sweep' }, followerAspect: 9 / 19.5, seconds: 40 });
  const wcag = worstFlashesPerSecond(run.series.slice(4 * FPS), FPS, WCAG_LUMINANCE_STEP);
  assert.ok(wcag <= MAX_FLASHES_PER_SECOND, `${wcag} flashes per second`);
  assert.ok(run.followerScene.rates.time <= LIMITS.speed.max + 1e-9);
});

check('a reduced motion follower keeps its reaction cap and no particles whatever the host sends', () => {
  const run = simulateFollowing({ hostSettings: { ...partyMaximum, reaction: 1, particles: true }, reducedMotion: true, seconds: 5 });
  const look = resolveLook(run.followed, { reducedMotion: true });
  assert.ok(look.reaction <= REDUCED_MOTION_REACTION_CAP);
  assert.equal(look.particles, false);
});

check('a link join refused while offline does not make a later failed host attempt open the start screen', () => {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, { hidden: false, textContent: '', value: '', handlers: {}, addEventListener(name, handler) { this.handlers[name] = handler; }, setAttribute() {}, select() {}, focus() {} });
    return elements.get(id);
  };
  const sockets = [];
  class FakeSocket {
    static OPEN = 1;
    constructor() { this.listeners = {}; this.readyState = 0; sockets.push(this); }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    close() {}
    send() {}
  }
  const location = new URL('http://127.0.0.1/#sync=ABCDEFGHJK');
  const failedLinks = [];
  const saved = { WebSocket: Object.getOwnPropertyDescriptor(globalThis, 'WebSocket'), navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), document: Object.getOwnPropertyDescriptor(globalThis, 'document'), addEventListener: Object.getOwnPropertyDescriptor(globalThis, 'addEventListener') };
  const online = { onLine: false };
  Object.defineProperty(globalThis, 'WebSocket', { value: FakeSocket, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: online, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: { activeElement: null }, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'addEventListener', { value: () => {}, configurable: true, writable: true });
  try {
    const together = createTogether({
      byId, hostState: () => null, followSettings: () => {}, followPlaying: () => {}, startFollowing: () => {}, stopFollowing: () => {}, onRoleChange: () => {}, onLinkJoinFailed: (message) => failedLinks.push(message), location, history: { replaceState: () => {} },
    });
    together.wire(() => {});
    assert.equal(sockets.length, 0, 'a socket opened while offline');
    online.onLine = true;
    location.hash = '';
    byId('together').handlers.click();
    assert.equal(sockets.length, 1);
    sockets[0].listeners.error();
    assert.deepEqual(failedLinks, [], 'the start screen was asked to open for a host attempt');
  } finally {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

console.log(results.join('\n'));
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
