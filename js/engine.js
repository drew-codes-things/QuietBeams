import { WINDOW_SECONDS, createCrossingLimiter, measureCrossings, reservePassForStrobe, restartFromScale, steerTimeScale } from './crossings.js';

export const LIMITS = Object.freeze({
  speed: Object.freeze({ min: 0.1, max: 1.2, step: 0.05 }),
  brightness: Object.freeze({ min: 0.1, max: 0.8, step: 0.05 }),
  beams: Object.freeze({ min: 1, max: 16, step: 1 }),
  pulseHz: Object.freeze({ max: 1.2 }),
  pulseDepth: Object.freeze({ max: 0.3 }),
  hueRate: Object.freeze({ max: 0.02 }),
  reaction: Object.freeze({ min: 0, max: 1, step: 0.05 }),
  strobe: Object.freeze({ min: 0, max: 1, step: 0.05 }),
  warmth: Object.freeze({ min: -1, max: 1, step: 0.1 }),
  motionAmount: Object.freeze({ min: 0.2, max: 1, step: 0.1 }),
  thickness: Object.freeze({ min: 0.5, max: 2, step: 0.1 }),
  dimness: Object.freeze({ min: 0, max: 1, step: 0.1 }),
  volume: Object.freeze({ min: 0.1, max: 1, step: 0.05 }),
  ringBars: Object.freeze({ min: 16, max: 128, step: 8 }),
  ringSmoothing: Object.freeze({ min: 0, max: 1, step: 0.1 }),
  ringGlow: Object.freeze({ min: 0, max: 1, step: 0.1 }),
  bgBlur: Object.freeze({ min: 0, max: 24, step: 1 }),
  bgDim: Object.freeze({ min: 0, max: 0.9, step: 0.05 }),
  reactionBrightness: Object.freeze({ max: 0.2 }),
  reactionSpeed: Object.freeze({ max: 0.3 }),
  reactionSpread: Object.freeze({ max: 0.4 }),
});

export const STYLES = Object.freeze(['lasers', 'ambient', 'rings', 'show']);
export const SPECTRUM_POINTS = 128;

export const MOTIONS = Object.freeze(['sweep', 'fan', 'orbit', 'drift', 'wave']);
const SHOW_KEY_OFFSET = MOTIONS.length * LIMITS.beams.max;
const LIMITER_KEYS = SHOW_KEY_OFFSET + LIMITS.beams.max;

const SMOOTHING_SECONDS = 1.2;
const MAX_STEP_SECONDS = 0.1;
const BASE_BEAM_WIDTH = 0.012;
const REFERENCE_ASPECT = 16 / 9;
const GLOW_WIDTH_EQUIVALENT = 1.35;
const BEAM_LENGTH = 1.3;
const GOLDEN_FRACTION = 0.381966;
const REACTION_ATTACK_SECONDS = 0.35;
const REACTION_RELEASE_SECONDS = 1;
const REACTION_MAX_SLEW_PER_SECOND = 0.8;
const DIP_SECONDS = 0.25;
const DIP_SWITCH_LEVEL = 0.12;
const QUALITY_DIP_WEIGHT = 0.5;
const RING_SECONDS = 1;
const RING_MAX_SLEW_PER_SECOND = 0.5;
const BASS_SHARE = 0.12;
const LEVEL_SHARE = 0.08;
const MAX_RED_SHARE = 0.7;
const WARM_GREEN_CUT = 0.1;
const WARM_BLUE_CUT = 0.3;
const SHOW_EMITTERS = 5;
const SHOW_EMITTER_Y = -0.02;
const SHOW_EDGE_MARGIN = 0.1;
const SHOW_BEAM_WIDTH = 0.004;
const SHOW_INTENSITY = 1.5;
export const STROBE_MAX_HZ = 1;
const STROBE_DECAY_SECONDS = 0.06;
const STROBE_BEAT_LEVEL = 0.6;
const STROBE_OFF_BEAT_WAIT = 2;
export const CLOCK_NUDGE = Object.freeze({ min: 0.9, max: 1.1 });
const STEADY_CLOCK = Object.freeze({ time: 1, hue: 1, pulse: 1 });
const EXTRA_LOOK = Object.freeze({
  reaction: 0, warmth: 0, motionAmount: 1, thickness: 1, dimness: 0, style: 'lasers', fade: 1, strobe: 0,
  ringGlow: 0.5, ringSmoothing: 0.6, bgDim: 0.5, particles: false,
});

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const clampStep = (elapsedSeconds) => (Number.isFinite(elapsedSeconds) ? clamp(elapsedSeconds, 0, MAX_STEP_SECONDS) : 0);
const lerp = (from, to, amount) => from + (to - from) * amount;
const wrap = (value) => value - Math.floor(value);

export function srgbToLinear(channel) {
  const unit = channel / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(red, green, blue) {
  return 0.2126 * srgbToLinear(red) + 0.7152 * srgbToLinear(green) + 0.0722 * srgbToLinear(blue);
}

function sampleStops(stops, position) {
  const scaled = wrap(position) * stops.length;
  const index = Math.floor(scaled);
  const mix = scaled - index;
  const first = stops[index % stops.length];
  const second = stops[(index + 1) % stops.length];
  return [lerp(first[0], second[0], mix), lerp(first[1], second[1], mix), lerp(first[2], second[2], mix)];
}

const hashUnit = (index, salt) => wrap(Math.sin(index * 127.1 + salt * 311.7) * 43758.5453);

const GEOMETRY = {
  sweep(unit, time) {
    const angle = -Math.PI / 2 + (unit - 0.5) * 0.6 + 0.45 * Math.sin(time * 0.3 + unit * 1.2);
    return { x: 0.1 + 0.8 * unit, y: 1.05, angle };
  },
  fan(unit, time) {
    const spread = 1.2 + 0.5 * Math.sin(time * 0.4);
    const angle = -Math.PI / 2 + (unit - 0.5) * spread + 0.35 * Math.sin(time * 0.25);
    return { x: 0.5, y: 1.08, angle };
  },
  orbit(unit, time) {
    const around = Math.PI * 2 * unit + time * 0.2;
    const x = 0.5 + 0.48 * Math.cos(around);
    const y = 0.5 + 0.48 * Math.sin(around);
    const targetX = 0.5 + 0.1 * Math.sin(time * 0.3);
    const targetY = 0.5 + 0.1 * Math.cos(time * 0.27);
    return { x, y, angle: Math.atan2(targetY - y, targetX - x) };
  },
  drift(unit, time, index) {
    const x = 0.5 + 0.45 * Math.sin(time * (0.07 + 0.05 * hashUnit(index, 1)) + 6.28 * hashUnit(index, 2));
    const y = 0.5 + 0.4 * Math.sin(time * (0.06 + 0.05 * hashUnit(index, 3)) + 6.28 * hashUnit(index, 4));
    const angle = Math.PI * Math.sin(time * (0.05 + 0.04 * hashUnit(index, 5)) + 6.28 * hashUnit(index, 6));
    return { x, y, angle };
  },
  wave(unit, time) {
    return { x: -0.05, y: 0.08 + 0.84 * unit, angle: 0.5 * Math.sin(time * 0.4 + unit * 3) };
  },
};

function showGeometry(index, time) {
  const emitter = index % SHOW_EMITTERS;
  const row = Math.floor(index / SHOW_EMITTERS);
  const rows = Math.ceil(LIMITS.beams.max / SHOW_EMITTERS);
  const fan = 0.22 + 0.16 * Math.sin(time * 0.35);
  const sweep = 0.45 * Math.sin(time * 0.3 + emitter * 1.1);
  const x = SHOW_EDGE_MARGIN + (1 - 2 * SHOW_EDGE_MARGIN) * (emitter / (SHOW_EMITTERS - 1));
  return { x, y: SHOW_EMITTER_Y, angle: Math.PI / 2 + sweep + (row - (rows - 1) / 2) * fan };
}

export function createScene(palettes, look) {
  const motionWeights = Object.fromEntries(MOTIONS.map((id) => [id, id === look.motion ? 1 : 0]));
  const paletteWeights = Object.fromEntries(Object.keys(palettes).map((id) => [id, id === look.palette ? 1 : 0]));
  const full = { ...EXTRA_LOOK, ...look };
  return {
    palettes,
    reactionStrength: full.reaction,
    warmth: full.warmth,
    motionAmount: full.motionAmount,
    thickness: full.thickness,
    dimness: full.dimness,
    fade: full.fade,
    ringGlow: full.ringGlow,
    ringSmoothing: full.ringSmoothing,
    bgDim: full.bgDim,
    particleLevel: full.particles ? 1 : 0,
    styleWeights: Object.fromEntries(STYLES.map((id) => [id, id === full.style ? 1 : 0])),
    reaction: { bass: 0, level: 0, treble: 0 },
    spectrum: new Float32Array(SPECTRUM_POINTS),
    ringSpectrum: new Float32Array(SPECTRUM_POINTS),
    ringFirstStage: new Float32Array(SPECTRUM_POINTS),
    dip: 1,
    dipTarget: 1,
    dipHold: 0,
    pendingHold: 0,
    heldClock: null,
    pendingChange: null,
    ringLook: { shape: look.ringShape || 'circle', bars: look.ringBars || 64 },
    lowPower: Boolean(look.lowPower),
    time: 0,
    limiter: createCrossingLimiter(LIMITER_KEYS),
    recordLimiter: null,
    hue: 0,
    pulsePhase: 0,
    strobeSince: 0,
    strobeArmed: 0,
    strobeGlow: 0,
    strobeFlashes: 0,
    rates: { time: 0, hue: 0, pulse: 0 },
    speed: look.speed,
    brightness: look.brightness,
    pulseHz: look.pulseHz,
    pulseDepth: look.pulseDepth,
    softness: look.softness,
    hueRate: look.hueRate,
    countFloat: look.beams,
    background: [...look.background],
    motionWeights,
    paletteWeights,
  };
}

function approach(scene, key, target, amount) {
  scene[key] = lerp(scene[key], target, amount);
}

const unitOrZero = (value) => (Number.isFinite(value) ? clamp(value, 0, 1) : 0);

function followFeature(current, target, dt) {
  const seconds = target > current ? REACTION_ATTACK_SECONDS : REACTION_RELEASE_SECONDS;
  const next = current + (target - current) * (1 - Math.exp(-dt / seconds));
  const limit = REACTION_MAX_SLEW_PER_SECOND * dt;
  return clamp(next, current - limit, current + limit);
}

function followRing(current, target, dt) {
  const next = current + (target - current) * (1 - Math.exp(-dt / RING_SECONDS));
  const limit = RING_MAX_SLEW_PER_SECOND * dt;
  return clamp(next, current - limit, current + limit);
}

function followFeatures(scene, features, dt) {
  for (const band of ['bass', 'level', 'treble']) {
    scene.reaction[band] = followFeature(scene.reaction[band], unitOrZero(features[band]), dt);
  }
  const incoming = features.spectrum || [];
  for (let index = 0; index < scene.spectrum.length; index += 1) {
    scene.spectrum[index] = followFeature(scene.spectrum[index], unitOrZero(incoming[index]), dt);
    scene.ringFirstStage[index] = followRing(scene.ringFirstStage[index], unitOrZero(incoming[index]), dt);
    scene.ringSpectrum[index] = followRing(scene.ringSpectrum[index], scene.ringFirstStage[index], dt);
  }
}

export function reactionBoosts(scene) {
  const strength = clamp(scene.reactionStrength, 0, 1);
  const { bass, level } = scene.reaction;
  return {
    brightness: 1 + strength * clamp(BASS_SHARE * bass + LEVEL_SHARE * level, 0, LIMITS.reactionBrightness.max),
    speed: 1 + strength * clamp(LIMITS.reactionSpeed.max * level, 0, LIMITS.reactionSpeed.max),
    spread: 1 + strength * clamp(LIMITS.reactionSpread.max * bass, 0, LIMITS.reactionSpread.max),
  };
}

export function requestDippedChange(scene, apply, holdDarkSeconds = 0) {
  if (scene.pendingChange) return;
  scene.pendingChange = apply;
  scene.pendingHold = holdDarkSeconds;
  scene.dipTarget = 0;
}

function driveDip(scene, look, dt) {
  const ringVisible = scene.styleWeights.rings > 0.05;
  const qualityVisible = scene.styleWeights.rings > QUALITY_DIP_WEIGHT || scene.styleWeights.ambient > QUALITY_DIP_WEIGHT;
  const wantsRing = { shape: look.ringShape || scene.ringLook.shape, bars: look.ringBars || scene.ringLook.bars };
  const ringChanged = wantsRing.shape !== scene.ringLook.shape || wantsRing.bars !== scene.ringLook.bars;
  const qualityChanged = Boolean(look.lowPower) !== scene.lowPower;
  if (ringChanged && !ringVisible) scene.ringLook = wantsRing;
  if (qualityChanged && !qualityVisible) scene.lowPower = Boolean(look.lowPower);
  if ((ringChanged && ringVisible) || (qualityChanged && qualityVisible)) {
    requestDippedChange(scene, () => {
      scene.ringLook = wantsRing;
      scene.lowPower = Boolean(look.lowPower);
    });
  }
  scene.dip = lerp(scene.dip, scene.dipTarget, 1 - Math.exp(-dt / DIP_SECONDS));
  if (scene.pendingChange && scene.dip < DIP_SWITCH_LEVEL) {
    scene.pendingChange();
    scene.pendingChange = null;
    scene.dipHold = Math.max(scene.dipHold, scene.pendingHold);
    scene.pendingHold = 0;
  } else if (scene.dipHold > 0) {
    scene.dipHold -= dt;
  }
  if (scene.dipHold <= 0) scene.heldClock = null;
  scene.dipTarget = scene.pendingChange || scene.dipHold > 0 ? 0 : 1;
}

export function setScreenAspects(scene, stageAspect, recordAspect = null) {
  scene.limiter.aspect = stageAspect;
  if (recordAspect === null) scene.recordLimiter = null;
  else if (scene.recordLimiter) scene.recordLimiter.aspect = recordAspect;
  else scene.recordLimiter = createCrossingLimiter(LIMITER_KEYS, recordAspect, { cautious: true });
}

function activeLimiters(scene) {
  return scene.recordLimiter ? [scene.limiter, scene.recordLimiter] : [scene.limiter];
}

export const limiterScale = (scene) => Math.min(...activeLimiters(scene).map((limiter) => limiter.timeScale));

const nudgeOf = (rates, key) => (Number.isFinite(rates[key]) ? clamp(rates[key], CLOCK_NUDGE.min, CLOCK_NUDGE.max) : 1);

export function readClock(scene) {
  return { time: scene.time, hue: scene.hue, pulse: scene.pulsePhase, rate: scene.rates.time, hueRate: scene.rates.hue, pulseRate: scene.rates.pulse, speedBoost: reactionBoosts(scene).speed, scale: limiterScale(scene) };
}

function setClock(scene, target) {
  scene.time = target.time;
  scene.hue = wrap(target.hue);
  scene.pulsePhase = wrap(target.pulse);
}

export function requestClockJump(scene, clockNow) {
  if (scene.pendingChange) return false;
  requestDippedChange(scene, () => {
    const target = clockNow();
    setClock(scene, target);
    activeLimiters(scene).forEach((limiter) => restartFromScale(limiter, target.scale));
    scene.heldClock = clockNow;
  }, WINDOW_SECONDS);
  return true;
}

const MAX_SPEED_BOOST = 1 + LIMITS.reactionSpeed.max;

function baseSceneRate(scene, boosts, followedBoost) {
  const speedBoost = Number.isFinite(followedBoost) ? clamp(followedBoost, 1, MAX_SPEED_BOOST) : boosts.speed;
  return Math.min(scene.speed * speedBoost, LIMITS.speed.max) * scene.motionAmount;
}

export function stepScene(scene, look, elapsedSeconds, features = {}) {
  const dt = clampStep(elapsedSeconds);
  const amount = 1 - Math.exp(-dt / SMOOTHING_SECONDS);
  const extras = { ...EXTRA_LOOK, ...look };
  approach(scene, 'reactionStrength', clamp(extras.reaction, 0, 1), amount);
  approach(scene, 'warmth', clamp(extras.warmth, -1, 1), amount);
  approach(scene, 'motionAmount', clamp(extras.motionAmount, LIMITS.motionAmount.min, 1), amount);
  approach(scene, 'thickness', clamp(extras.thickness, LIMITS.thickness.min, LIMITS.thickness.max), amount);
  approach(scene, 'dimness', clamp(extras.dimness, 0, 1), amount);
  approach(scene, 'ringGlow', clamp(extras.ringGlow, 0, 1), amount);
  approach(scene, 'ringSmoothing', clamp(extras.ringSmoothing, 0, 1), amount);
  approach(scene, 'bgDim', clamp(extras.bgDim, 0, LIMITS.bgDim.max), amount);
  approach(scene, 'particleLevel', extras.particles ? 1 : 0, amount);
  for (const id of STYLES) scene.styleWeights[id] = lerp(scene.styleWeights[id], id === extras.style ? 1 : 0, amount);
  approach(scene, 'fade', clamp(extras.fade, 0, 1), amount);
  driveDip(scene, extras, dt);
  followFeatures(scene, features, dt);
  const boosts = reactionBoosts(scene);
  approach(scene, 'speed', clamp(look.speed, LIMITS.speed.min, LIMITS.speed.max), amount);
  approach(scene, 'brightness', clamp(look.brightness, LIMITS.brightness.min, LIMITS.brightness.max), amount);
  approach(scene, 'pulseHz', clamp(look.pulseHz, 0, LIMITS.pulseHz.max), amount);
  approach(scene, 'pulseDepth', clamp(look.pulseDepth, 0, LIMITS.pulseDepth.max), amount);
  approach(scene, 'softness', look.softness, amount);
  approach(scene, 'hueRate', clamp(look.hueRate, 0, LIMITS.hueRate.max), amount);
  approach(scene, 'countFloat', clamp(look.beams, LIMITS.beams.min, LIMITS.beams.max), amount);
  look.background.forEach((channel, index) => {
    scene.background[index] = lerp(scene.background[index], channel, amount);
  });
  for (const id of MOTIONS) {
    scene.motionWeights[id] = lerp(scene.motionWeights[id], id === look.motion ? 1 : 0, amount);
  }
  for (const id of Object.keys(scene.paletteWeights)) {
    scene.paletteWeights[id] = lerp(scene.paletteWeights[id], id === look.palette ? 1 : 0, amount);
  }
  const nudges = { ...STEADY_CLOCK, ...look.follow?.nudges };
  const fastestAllowed = LIMITS.speed.max * scene.motionAmount;
  const timeNudge = nudgeOf(nudges, 'time');
  const sceneSecondsPerRealSecond = Math.min(baseSceneRate(scene, boosts, look.follow?.speedBoost) * Math.max(timeNudge, 1), fastestAllowed);
  const sceneBefore = scene.time;
  const limiters = activeLimiters(scene);
  if (scene.heldClock) setClock(scene, scene.heldClock());
  else scene.time += dt * sceneSecondsPerRealSecond * Math.min(...limiters.map((limiter) => limiter.timeScale)) * Math.min(timeNudge, 1);
  const lines = beamLines(scene);
  const strobe = clamp(extras.strobe, 0, LIMITS.strobe.max);
  for (const limiter of limiters) {
    reservePassForStrobe(limiter, strobe > 0);
    measureCrossings(limiter, lines, { realDt: dt, sceneDt: scene.time - sceneBefore, sceneSecondsPerRealSecond, thickness: scene.thickness });
    steerTimeScale(limiter, dt);
  }
  driveStrobe(scene, strobe, dt);
  const hueRate = Math.min(scene.speed * scene.hueRate * nudgeOf(nudges, 'hue'), LIMITS.hueRate.max);
  const pulseHz = Math.min(scene.pulseHz * scene.speed * nudgeOf(nudges, 'pulse'), LIMITS.pulseHz.max);
  if (!scene.heldClock) {
    scene.hue = wrap(scene.hue + dt * hueRate);
    scene.pulsePhase = wrap(scene.pulsePhase + dt * pulseHz);
  }
  if (dt > 0) scene.rates = { time: (scene.time - sceneBefore) / dt, hue: hueRate, pulse: pulseHz };
}

function driveStrobe(scene, strength, dt) {
  scene.strobeSince += dt;
  scene.strobeGlow *= Math.exp(-dt / STROBE_DECAY_SECONDS);
  scene.strobeArmed = strength > 0 ? scene.strobeArmed + dt : 0;
  if (strength <= 0 || scene.strobeArmed < WINDOW_SECONDS) return;
  const gap = 1 / (STROBE_MAX_HZ * strength);
  const onBeat = scene.reaction.bass >= STROBE_BEAT_LEVEL;
  if (scene.strobeSince < gap || (!onBeat && scene.strobeSince < gap * STROBE_OFF_BEAT_WAIT)) return;
  scene.strobeSince = 0;
  scene.strobeGlow = strength;
  scene.strobeFlashes += 1;
}

export function linearToSrgb(light) {
  const unit = light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055;
  return unit * 255;
}

function limitRedShare(color) {
  const [red, green, blue] = color.map(srgbToLinear);
  const total = red + green + blue;
  if (total <= 0 || red / total <= MAX_RED_SHARE) return color;
  const others = green + blue;
  const wantedOthers = (red * (1 - MAX_RED_SHARE)) / MAX_RED_SHARE;
  if (others <= 0) return [color[0], linearToSrgb(wantedOthers / 2), linearToSrgb(wantedOthers / 2)];
  const lift = wantedOthers / others;
  return [color[0], linearToSrgb(green * lift), linearToSrgb(blue * lift)];
}

function applyWarmth(color, warmth) {
  const [red, green, blue] = color;
  const warmed = warmth >= 0
    ? [red, green * (1 - WARM_GREEN_CUT * warmth), blue * (1 - WARM_BLUE_CUT * warmth)]
    : [red * (1 + WARM_BLUE_CUT * warmth), green * (1 + WARM_GREEN_CUT * warmth), blue];
  return limitRedShare(warmed);
}

function blendedColor(scene, position) {
  let red = 0;
  let green = 0;
  let blue = 0;
  let total = 0;
  for (const [id, weight] of Object.entries(scene.paletteWeights)) {
    if (weight < 0.001) continue;
    const color = sampleStops(scene.palettes[id], position);
    red += color[0] * weight;
    green += color[1] * weight;
    blue += color[2] * weight;
    total += weight;
  }
  return applyWarmth([red / total, green / total, blue / total], scene.warmth);
}

export const paletteColor = (scene, position) => blendedColor(scene, wrap(position));

export function effectiveBrightness(scene) {
  const boosted = Math.min(scene.brightness * reactionBoosts(scene).brightness, LIMITS.brightness.max);
  return boosted * scene.fade * scene.dip;
}

export function backgroundColor(scene) {
  const keep = (1 - scene.dimness) * scene.fade;
  return scene.background.map((channel) => Math.round(channel * keep));
}

export function pulseFactor(scene) {
  const depth = clamp(scene.pulseDepth, 0, LIMITS.pulseDepth.max);
  return 1 - depth * 0.5 * (1 + Math.sin(Math.PI * 2 * scene.pulsePhase));
}

const beamUnit = (index) => wrap(0.5 + index * GOLDEN_FRACTION);

function beamLines(scene) {
  const lines = [];
  for (let index = 0; index < LIMITS.beams.max; index += 1) {
    const level = clamp(scene.countFloat - index, 0, 1);
    if (level < 0.001) break;
    MOTIONS.forEach((id, motionIndex) => {
      const motionWeight = scene.motionWeights[id];
      if (motionWeight < 0.001) return;
      const shape = GEOMETRY[id](beamUnit(index), scene.time, index);
      lines.push({ key: motionIndex * LIMITS.beams.max + index, x: shape.x, y: shape.y, dx: Math.cos(shape.angle), dy: Math.sin(shape.angle), weight: level * motionWeight * scene.styleWeights.lasers });
    });
    const show = showGeometry(index, scene.time);
    lines.push({ key: SHOW_KEY_OFFSET + index, x: show.x, y: show.y, dx: Math.cos(show.angle), dy: Math.sin(show.angle), weight: level * scene.styleWeights.show });
  }
  return lines;
}

export function buildShowFrame(scene) {
  const beams = [];
  const intensity = effectiveBrightness(scene) * pulseFactor(scene) * SHOW_INTENSITY;
  const width = SHOW_BEAM_WIDTH * scene.thickness * reactionBoosts(scene).spread;
  for (let index = 0; index < LIMITS.beams.max; index += 1) {
    const level = clamp(scene.countFloat - index, 0, 1);
    if (level < 0.001) break;
    const shape = showGeometry(index, scene.time);
    beams.push({
      slot: index,
      motion: 'show',
      x: shape.x,
      y: shape.y,
      dx: Math.cos(shape.angle),
      dy: Math.sin(shape.angle),
      color: blendedColor(scene, wrap(index * GOLDEN_FRACTION + scene.hue)),
      intensity: level * intensity,
      width,
    });
  }
  return { beams, background: backgroundColor(scene), lightCap: effectiveBrightness(scene) };
}

export function buildFrame(scene) {
  const beams = [];
  const pulse = pulseFactor(scene);
  const brightness = effectiveBrightness(scene);
  const width = BASE_BEAM_WIDTH * scene.softness * scene.thickness * reactionBoosts(scene).spread;
  for (let index = 0; index < LIMITS.beams.max; index += 1) {
    const level = clamp(scene.countFloat - index, 0, 1);
    if (level < 0.001) break;
    const unit = beamUnit(index);
    const color = blendedColor(scene, wrap(index * GOLDEN_FRACTION + scene.hue));
    for (const id of MOTIONS) {
      const weight = scene.motionWeights[id];
      if (weight < 0.001) continue;
      const shape = GEOMETRY[id](unit, scene.time, index);
      beams.push({
        slot: index,
        motion: id,
        x: shape.x,
        y: shape.y,
        dx: Math.cos(shape.angle),
        dy: Math.sin(shape.angle),
        color,
        intensity: level * weight * brightness * pulse,
        width,
      });
    }
  }
  return { beams, background: backgroundColor(scene), lightCap: brightness };
}

export function estimateLuminance(frame) {
  const [red, green, blue] = frame.background;
  let total = relativeLuminance(red, green, blue);
  const diagonal = Math.hypot(REFERENCE_ASPECT, 1);
  const areaPerWidth = GLOW_WIDTH_EQUIVALENT * BEAM_LENGTH * diagonal / REFERENCE_ASPECT;
  for (const beam of frame.beams) {
    const [r, g, b] = beam.color;
    total += beam.intensity * beam.width * areaPerWidth * relativeLuminance(r, g, b);
  }
  return total;
}
