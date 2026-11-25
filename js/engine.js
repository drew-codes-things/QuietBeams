export const LIMITS = Object.freeze({
  speed: Object.freeze({ min: 0.1, max: 1.5, step: 0.05 }),
  brightness: Object.freeze({ min: 0.1, max: 0.8, step: 0.05 }),
  beams: Object.freeze({ min: 1, max: 16, step: 1 }),
  pulseHz: Object.freeze({ max: 1.5 }),
  pulseDepth: Object.freeze({ max: 0.3 }),
  hueRate: Object.freeze({ max: 0.02 }),
});

export const MOTIONS = Object.freeze(['sweep', 'fan', 'orbit', 'drift', 'wave']);

const SMOOTHING_SECONDS = 1.2;
const MAX_STEP_SECONDS = 0.1;
const BASE_BEAM_WIDTH = 0.012;
const REFERENCE_ASPECT = 16 / 9;
const GLOW_WIDTH_EQUIVALENT = 1.35;
const BEAM_LENGTH = 1.3;

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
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

export function createScene(palettes, look) {
  const motionWeights = Object.fromEntries(MOTIONS.map((id) => [id, id === look.motion ? 1 : 0]));
  const paletteWeights = Object.fromEntries(Object.keys(palettes).map((id) => [id, id === look.palette ? 1 : 0]));
  return {
    palettes,
    time: 0,
    hue: 0,
    pulsePhase: 0,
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

export function stepScene(scene, look, elapsedSeconds) {
  const dt = clamp(elapsedSeconds, 0, MAX_STEP_SECONDS);
  const amount = 1 - Math.exp(-dt / SMOOTHING_SECONDS);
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
  scene.time += dt * scene.speed;
  scene.hue = wrap(scene.hue + dt * scene.speed * scene.hueRate);
  const pulseHz = Math.min(scene.pulseHz * scene.speed, LIMITS.pulseHz.max);
  scene.pulsePhase = wrap(scene.pulsePhase + dt * pulseHz);
}

function blendedGeometry(scene, unit, index) {
  let x = 0;
  let y = 0;
  let dx = 0;
  let dy = 0;
  let total = 0;
  for (const id of MOTIONS) {
    const weight = scene.motionWeights[id];
    if (weight < 0.001) continue;
    const shape = GEOMETRY[id](unit, scene.time, index);
    x += shape.x * weight;
    y += shape.y * weight;
    dx += Math.cos(shape.angle) * weight;
    dy += Math.sin(shape.angle) * weight;
    total += weight;
  }
  const length = Math.hypot(dx, dy) || 1;
  return { x: x / total, y: y / total, dx: dx / length, dy: dy / length };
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
  return [red / total, green / total, blue / total];
}

export function pulseFactor(scene) {
  const depth = clamp(scene.pulseDepth, 0, LIMITS.pulseDepth.max);
  return 1 - depth * 0.5 * (1 + Math.sin(Math.PI * 2 * scene.pulsePhase));
}

export function buildFrame(scene) {
  const beams = [];
  const layoutCount = Math.max(1, scene.countFloat);
  const pulse = pulseFactor(scene);
  for (let index = 0; index < LIMITS.beams.max; index += 1) {
    const level = clamp(scene.countFloat - index, 0, 1);
    if (level < 0.001) break;
    const unit = Math.min(1, (index + 0.5) / layoutCount);
    const geometry = blendedGeometry(scene, unit, index);
    beams.push({
      ...geometry,
      color: blendedColor(scene, unit + scene.hue),
      intensity: level * scene.brightness * pulse,
      width: BASE_BEAM_WIDTH * scene.softness,
    });
  }
  return { beams, background: scene.background.map(Math.round) };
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
