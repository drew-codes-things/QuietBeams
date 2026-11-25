import { LIMITS, MOTIONS, clamp } from './engine.js';
import { PALETTES, PRESETS, DEFAULT_PRESET_ID } from './presets.js';

export const STORAGE_KEY = 'quiet-beams.settings.v1';

const snap = (value, { min, max, step }) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return clamp(Math.round(value / step) * step, min, max);
};

const isKnownKey = (table, value) => typeof value === 'string' && Object.hasOwn(table, value);

export const findPreset = (id) => PRESETS.find((preset) => preset.id === id) || PRESETS.find((preset) => preset.id === DEFAULT_PRESET_ID);

export function settingsFromPreset(id, sound = false) {
  const preset = findPreset(id);
  return {
    preset: preset.id,
    speed: preset.speed,
    brightness: preset.brightness,
    palette: preset.palette,
    beams: preset.beams,
    motion: preset.motion,
    sound: Boolean(sound),
  };
}

export function sanitizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = settingsFromPreset(typeof source.preset === 'string' ? source.preset : undefined);
  const speed = snap(source.speed, LIMITS.speed);
  const brightness = snap(source.brightness, LIMITS.brightness);
  const beams = snap(source.beams, LIMITS.beams);
  return {
    preset: base.preset,
    speed: speed === null ? base.speed : speed,
    brightness: brightness === null ? base.brightness : brightness,
    beams: beams === null ? base.beams : beams,
    palette: isKnownKey(PALETTES, source.palette) ? source.palette : base.palette,
    motion: typeof source.motion === 'string' && MOTIONS.includes(source.motion) ? source.motion : base.motion,
    sound: source.sound === true,
  };
}

export function resolveLook(settings) {
  const preset = findPreset(settings.preset);
  return {
    speed: settings.speed,
    brightness: settings.brightness,
    beams: settings.beams,
    palette: settings.palette,
    motion: settings.motion,
    pulseHz: Math.min(preset.pulseHz, LIMITS.pulseHz.max),
    pulseDepth: Math.min(preset.pulseDepth, LIMITS.pulseDepth.max),
    softness: preset.softness,
    hueRate: Math.min(preset.hueRate, LIMITS.hueRate.max),
    background: preset.background,
  };
}

export function loadSettings(storage = globalThis.localStorage) {
  try {
    const text = storage.getItem(STORAGE_KEY);
    return text ? sanitizeSettings(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
