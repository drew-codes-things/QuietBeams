import { backgroundColor, buildShowFrame, effectiveBrightness, paletteColor, reactionBoosts } from './engine.js';
import { drawCover, imageAlpha } from './media.js';
import { capLight, drawFrame } from './render.js';

const GOLDEN_FRACTION = 0.381966;
const BLOB_COUNT = 5;
const BLOB_ALPHA = 0.38;
const SHIMMER_COUNT = 18;
const SHIMMER_ALPHA = 0.12;
const SMALL_SCREEN_WIDTH = 700;
const PARTICLES_LARGE = 48;
const PARTICLES_SMALL = 24;
const PARTICLES_LOW_POWER = 12;
const BLOBS_LOW_POWER = 3;
const RING_BARS_LOW_POWER_LIMIT = 48;
const PARTICLE_ALPHA = 0.45;
const RING_GLOW_PASSES = Object.freeze([
  { widthScale: 7, alpha: 0.05 },
  { widthScale: 3, alpha: 0.12 },
  { widthScale: 1, alpha: 0.55 },
]);
const RING_RADIUS_SHARE = 0.22;
const RING_LENGTH_SHARE = 0.14;
const RING_PULSE = 0.04;
const IDLE_AMPLITUDE = 0.07;
const IDLE_WOBBLE = 0.03;
const CENTRE_IMAGE_SHARE = 0.86;
const CENTRE_IMAGE_PULSE = 0.03;
const BACKGROUND_ZOOM = 0.02;
const FULL_TURN = Math.PI * 2;
const MAX_SMOOTHING_PASSES = 4;
const NO_TRAIL = 1;
const HAZE_ALPHA = 0.1;
const HAZE_DEPTH = 0.6;
const EMITTER_ALPHA = 0.6;
const FLOOR_TOP = 0.68;
const FLOOR_ALPHA = 0.1;
const FLOOR_COLUMNS = 14;
const FLOOR_ROWS = 7;

const wrap = (value) => value - Math.floor(value);
const hash = (index, salt) => wrap(Math.sin(index * 127.1 + salt * 311.7) * 43758.5453);
const rgba = (color, alpha) => `rgba(${color.map(Math.round).join(', ')}, ${alpha})`;

function paintBackground(context, width, height, scene, media) {
  const [red, green, blue] = backgroundColor(scene);
  context.globalCompositeOperation = 'source-over';
  context.globalAlpha = 1;
  context.fillStyle = `rgb(${red}, ${green}, ${blue})`;
  context.fillRect(0, 0, width, height);
  if (!media.background) return;
  const boosts = reactionBoosts(scene);
  context.globalAlpha = imageAlpha(media.background, effectiveBrightness(scene), scene.bgDim);
  drawCover(context, media.background.canvas, width, height, 1 + BACKGROUND_ZOOM * (boosts.brightness - 1) * 5);
  context.globalAlpha = 1;
}

function drawParticles(context, width, height, scene, lowPower) {
  if (scene.particleLevel < 0.001) return;
  const roomy = width < SMALL_SCREEN_WIDTH ? PARTICLES_SMALL : PARTICLES_LARGE;
  const count = lowPower ? PARTICLES_LOW_POWER : roomy;
  const shortSide = Math.min(width, height);
  const brightness = effectiveBrightness(scene);
  context.globalCompositeOperation = 'lighter';
  for (let index = 0; index < count; index += 1) {
    const drift = 0.012 * (0.4 + hash(index, 3));
    const x = wrap(hash(index, 1) + 0.03 * Math.sin(scene.time * 0.1 + index));
    const y = wrap(hash(index, 2) - scene.time * drift);
    const twinkle = 0.5 + 0.5 * Math.sin(scene.time * 0.25 + index * 1.7);
    context.globalAlpha = Math.min(1, scene.particleLevel * brightness * PARTICLE_ALPHA * twinkle);
    context.fillStyle = rgba(paletteColor(scene, index * GOLDEN_FRACTION + scene.hue), 1);
    context.beginPath();
    context.arc(x * width, y * height, shortSide * (0.002 + 0.003 * hash(index, 4)), 0, FULL_TURN);
    context.fill();
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
}

export function drawAmbient(context, width, height, scene, media) {
  const lowPower = scene.lowPower;
  paintBackground(context, width, height, scene, media);
  const shortSide = Math.min(width, height);
  const brightness = effectiveBrightness(scene);
  const boosts = reactionBoosts(scene);
  context.globalCompositeOperation = 'lighter';
  const blobs = lowPower ? BLOBS_LOW_POWER : BLOB_COUNT;
  for (let index = 0; index < blobs; index += 1) {
    const x = 0.5 + 0.38 * Math.sin(scene.time * (0.05 + 0.02 * index) + index * 1.7);
    const y = 0.5 + 0.34 * Math.sin(scene.time * (0.04 + 0.017 * index) + index * 2.3);
    const radius = shortSide * (0.55 + 0.08 * index) * (1 + 0.5 * (boosts.spread - 1));
    const color = paletteColor(scene, index * GOLDEN_FRACTION + scene.hue);
    const gradient = context.createRadialGradient(x * width, y * height, 0, x * width, y * height, radius);
    gradient.addColorStop(0, rgba(color, brightness * BLOB_ALPHA));
    gradient.addColorStop(1, rgba(color, 0));
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
  }
  const shimmer = scene.reaction.treble * scene.reactionStrength;
  for (let index = 0; index < SHIMMER_COUNT; index += 1) {
    const x = wrap(hash(index, 7) + 0.02 * Math.sin(scene.time * 0.2 + index));
    const y = wrap(hash(index, 8) + 0.02 * Math.cos(scene.time * 0.17 + index));
    context.globalAlpha = Math.min(1, shimmer * SHIMMER_ALPHA * brightness * 2);
    context.fillStyle = rgba(paletteColor(scene, index * GOLDEN_FRACTION + scene.hue + 0.5), 1);
    context.beginPath();
    context.arc(x * width, y * height, shortSide * 0.006, 0, FULL_TURN);
    context.fill();
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
  drawParticles(context, width, height, scene, lowPower);
  capLight(context, width, height, brightness);
}

export function ringAmplitudes(scene, count, smoothing) {
  const half = Math.max(1, count / 2);
  const source = scene.ringSpectrum;
  const strength = scene.reactionStrength;
  const values = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const folded = index < half ? index : count - 1 - index;
    const sample = source[Math.min(source.length - 1, Math.floor((folded / half) * source.length))] || 0;
    const idle = IDLE_AMPLITUDE + IDLE_WOBBLE * Math.sin(scene.time * 0.5 + folded * 0.35);
    values[index] = idle + sample * strength;
  }
  const passes = Math.round(smoothing * MAX_SMOOTHING_PASSES);
  let current = values;
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Float32Array(count);
    for (let index = 0; index < count; index += 1) {
      next[index] = (current[(index + count - 1) % count] + 2 * current[index] + current[(index + 1) % count]) / 4;
    }
    current = next;
  }
  return current;
}

function traceSmoothClosed(context, points) {
  const last = points.length - 1;
  const middle = (first, second) => [(first[0] + second[0]) / 2, (first[1] + second[1]) / 2];
  const start = middle(points[last], points[0]);
  context.beginPath();
  context.moveTo(start[0], start[1]);
  for (let index = 0; index < points.length; index += 1) {
    const next = middle(points[index], points[(index + 1) % points.length]);
    context.quadraticCurveTo(points[index][0], points[index][1], next[0], next[1]);
  }
  context.closePath();
}

function traceSmoothOpen(context, points) {
  context.beginPath();
  context.moveTo(points[0][0], points[0][1]);
  for (let index = 1; index < points.length - 1; index += 1) {
    const next = [(points[index][0] + points[index + 1][0]) / 2, (points[index][1] + points[index + 1][1]) / 2];
    context.quadraticCurveTo(points[index][0], points[index][1], next[0], next[1]);
  }
  context.lineTo(points[points.length - 1][0], points[points.length - 1][1]);
}

function ringGradient(context, scene, width) {
  const gradient = context.createLinearGradient(width * 0.2, 0, width * 0.8, 0);
  const stops = 5;
  for (let index = 0; index <= stops; index += 1) {
    const mirrored = Math.abs(index / stops - 0.5) * 2;
    gradient.addColorStop(index / stops, rgba(paletteColor(scene, mirrored * 0.6 + scene.hue), 1));
  }
  return gradient;
}

function shapeGeometry(shape, width, height, count, amplitudes, scene) {
  const shortSide = Math.min(width, height);
  const strength = scene.reactionStrength;
  const cx = width / 2;
  const cy = height / 2;
  if (shape === 'circle') {
    const radius = shortSide * RING_RADIUS_SHARE * (1 + RING_PULSE * strength * scene.reaction.bass);
    const length = shortSide * RING_LENGTH_SHARE;
    const bars = [];
    const tips = [];
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * FULL_TURN;
      const sin = Math.sin(angle);
      const cos = -Math.cos(angle);
      const reach = amplitudes[index] * length;
      bars.push([[cx + sin * radius, cy + cos * radius], [cx + sin * (radius + reach), cy + cos * (radius + reach)]]);
      tips.push([cx + sin * (radius + reach), cy + cos * (radius + reach)]);
    }
    return { bars, tips, closed: true, radius, cx, cy };
  }
  const span = width * 0.42;
  const length = height * 0.3;
  const baseline = shape === 'line' ? 0 : length * 0.05;
  const bars = [];
  const top = [];
  const bottom = [];
  for (let index = 0; index < count; index += 1) {
    const offset = ((index + 0.5) / count) * 2 - 1;
    const x = cx + offset * span;
    const reach = amplitudes[index] * length;
    bars.push([[x, cy - baseline], [x, cy - baseline - reach]]);
    bars.push([[x, cy + baseline], [x, cy + baseline + reach]]);
    top.push([x, cy - baseline - reach]);
    bottom.push([x, cy + baseline + reach]);
  }
  return { bars: shape === 'line' ? [] : bars, tips: top, mirrorTips: shape === 'line' ? null : bottom, closed: false, radius: 0, cx, cy };
}

function drawCentreImage(context, scene, geometry, media, brightness) {
  if (!media.centre || geometry.radius === 0) return;
  const radius = geometry.radius * CENTRE_IMAGE_SHARE * (1 + CENTRE_IMAGE_PULSE * scene.reactionStrength * scene.reaction.bass);
  context.save();
  context.beginPath();
  context.arc(geometry.cx, geometry.cy, radius, 0, FULL_TURN);
  context.clip();
  context.globalAlpha = imageAlpha(media.centre, brightness, 0);
  context.translate(geometry.cx - radius, geometry.cy - radius);
  drawCover(context, media.centre.canvas, radius * 2, radius * 2);
  context.restore();
}

export function drawRings(context, width, height, scene, media) {
  paintBackground(context, width, height, scene, media);
  const shortSide = Math.min(width, height);
  const brightness = effectiveBrightness(scene);
  drawParticles(context, width, height, scene, scene.lowPower);
  const count = scene.lowPower ? Math.min(scene.ringLook.bars, RING_BARS_LOW_POWER_LIMIT) : scene.ringLook.bars;
  const amplitudes = ringAmplitudes(scene, count, scene.ringSmoothing);
  const geometry = shapeGeometry(scene.ringLook.shape, width, height, count, amplitudes, scene);
  context.globalCompositeOperation = 'lighter';
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = ringGradient(context, scene, width);
  const baseWidth = shortSide * 0.004;
  const glow = 0.3 + 0.7 * scene.ringGlow;
  const passes = scene.lowPower ? RING_GLOW_PASSES.slice(1) : RING_GLOW_PASSES;
  passes.forEach((pass, passIndex) => {
    context.globalAlpha = Math.min(1, brightness * pass.alpha * 2 * (passIndex === passes.length - 1 ? 1 : glow));
    context.lineWidth = baseWidth * pass.widthScale;
    if (geometry.closed) traceSmoothClosed(context, geometry.tips);
    else traceSmoothOpen(context, geometry.tips);
    context.stroke();
    if (geometry.mirrorTips) {
      traceSmoothOpen(context, geometry.mirrorTips);
      context.stroke();
    }
  });
  context.globalAlpha = Math.min(1, brightness * 0.5);
  context.lineWidth = Math.max(1, (shortSide * 0.5 * FULL_TURN * RING_RADIUS_SHARE) / count * 0.5);
  for (const [from, to] of geometry.bars) {
    context.beginPath();
    context.moveTo(from[0], from[1]);
    context.lineTo(to[0], to[1]);
    context.stroke();
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
  drawCentreImage(context, scene, geometry, media, brightness);
  capLight(context, width, height, brightness);
}

function drawHaze(context, width, height, scene, brightness, beams) {
  const haze = context.createLinearGradient(0, 0, 0, height * HAZE_DEPTH);
  haze.addColorStop(0, rgba(paletteColor(scene, scene.hue), brightness * HAZE_ALPHA));
  haze.addColorStop(1, rgba(paletteColor(scene, scene.hue), 0));
  context.fillStyle = haze;
  context.fillRect(0, 0, width, height * HAZE_DEPTH);
  const radius = Math.min(width, height) * 0.006;
  for (const beam of beams) {
    context.globalAlpha = Math.min(1, brightness * EMITTER_ALPHA);
    context.fillStyle = rgba(beam.color, 1);
    context.beginPath();
    context.arc(beam.x * width, Math.max(0, beam.y) * height, radius, 0, FULL_TURN);
    context.fill();
  }
  context.globalAlpha = 1;
}

function drawFloorGrid(context, width, height, scene, brightness) {
  const horizon = height * FLOOR_TOP;
  const centre = width / 2;
  context.strokeStyle = rgba(paletteColor(scene, scene.hue + 0.5), Math.min(1, brightness * FLOOR_ALPHA));
  context.lineWidth = 1;
  context.beginPath();
  for (let column = 0; column <= FLOOR_COLUMNS; column += 1) {
    const spread = (column / FLOOR_COLUMNS - 0.5) * 2;
    context.moveTo(centre + spread * width * 0.15, horizon);
    context.lineTo(centre + spread * width * 1.2, height);
  }
  for (let row = 1; row <= FLOOR_ROWS; row += 1) {
    const y = horizon + (height - horizon) * (row / FLOOR_ROWS) ** 2;
    context.moveTo(0, y);
    context.lineTo(width, y);
  }
  context.stroke();
}

export function drawShow(context, width, height, scene) {
  const frame = buildShowFrame(scene);
  drawFrame(context, width, height, frame, NO_TRAIL);
  const brightness = effectiveBrightness(scene);
  context.globalCompositeOperation = 'lighter';
  drawHaze(context, width, height, scene, brightness, frame.beams);
  drawFloorGrid(context, width, height, scene, brightness);
  context.globalCompositeOperation = 'source-over';
  capLight(context, width, height, frame.lightCap);
}
