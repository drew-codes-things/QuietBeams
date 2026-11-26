import { LIMITS, MOTIONS, STYLES, clamp } from './engine.js';
import { PALETTES, PRESETS, DEFAULT_PRESET_ID, RING_SHAPE_LABELS } from './presets.js';

export const STORAGE_KEY = 'quiet-beams.settings.v1';
export const CUSTOM_STORAGE_KEY = 'quiet-beams.custom.v1';
export const MAX_CUSTOM_PRESETS = 12;
export const MAX_CUSTOM_NAME_LENGTH = 24;

const NUMBER_FIELDS = Object.freeze(['speed', 'brightness', 'beams', 'reaction', 'strobe', 'warmth', 'motionAmount', 'thickness', 'dimness', 'volume', 'ringBars', 'ringSmoothing', 'ringGlow', 'bgBlur', 'bgDim']);
const BOOLEAN_FIELDS = Object.freeze(['predictable', 'freezeColours', 'particles', 'autoHide', 'followMusic']);
const STYLE_DEFAULTS = Object.freeze({
  style: 'lasers', ringShape: 'circle', ringBars: 64, ringSmoothing: 0.6, ringGlow: 0.5, bgBlur: 8, bgDim: 0.5, autoHide: false,
});
const NEUTRAL_DEFAULTS = Object.freeze({ motionAmount: 1, thickness: 1, dimness: 0, volume: 1, freezeColours: false, strobe: 0 });
export const KEPT_ACROSS_PRESETS = Object.freeze(['style', 'ringShape', 'ringBars', 'ringSmoothing', 'ringGlow', 'bgBlur', 'bgDim', 'autoHide', 'volume', 'predictable', 'freezeColours']);
export const REDUCED_MOTION_REACTION_CAP = 0.2;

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
    reaction: preset.reaction,
    warmth: preset.warmth,
    particles: preset.particles,
    predictable: preset.predictable,
    followMusic: preset.followMusic === true,
    ...NEUTRAL_DEFAULTS,
    ...STYLE_DEFAULTS,
  };
}

const PRESET_LED_STYLES = Object.freeze(['lasers', 'show']);

export function styleAfterPreset(currentStyle, presetId) {
  return PRESET_LED_STYLES.includes(currentStyle) ? findPreset(presetId).style || STYLE_DEFAULTS.style : currentStyle;
}

export function sanitizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = settingsFromPreset(typeof source.preset === 'string' ? source.preset : undefined);
  const clean = { preset: base.preset, sound: source.sound === true };
  for (const field of NUMBER_FIELDS) {
    const snapped = snap(source[field], LIMITS[field]);
    clean[field] = snapped === null ? base[field] : snapped;
  }
  for (const field of BOOLEAN_FIELDS) clean[field] = typeof source[field] === 'boolean' ? source[field] : base[field];
  clean.followMusic = clean.followMusic && findPreset(clean.preset).followMusic === true;
  clean.palette = isKnownKey(PALETTES, source.palette) ? source.palette : base.palette;
  clean.motion = typeof source.motion === 'string' && MOTIONS.includes(source.motion) ? source.motion : base.motion;
  clean.style = typeof source.style === 'string' && STYLES.includes(source.style) ? source.style : base.style;
  clean.ringShape = isKnownKey(RING_SHAPE_LABELS, source.ringShape) ? source.ringShape : base.ringShape;
  return clean;
}

export function resolveLook(settings, { reducedMotion = false, fade = 1 } = {}) {
  const preset = findPreset(settings.preset);
  const steady = settings.predictable;
  const frozen = settings.predictable || settings.freezeColours;
  const motion = steady && settings.motion === 'drift' ? 'sweep' : settings.motion;
  return {
    speed: settings.speed,
    brightness: settings.brightness,
    beams: settings.beams,
    palette: settings.palette,
    motion,
    pulseHz: Math.min(preset.pulseHz, LIMITS.pulseHz.max),
    pulseDepth: steady ? 0 : Math.min(preset.pulseDepth, LIMITS.pulseDepth.max),
    softness: preset.softness,
    hueRate: frozen ? 0 : Math.min(preset.hueRate, LIMITS.hueRate.max),
    background: preset.background,
    reaction: reducedMotion ? Math.min(settings.reaction, REDUCED_MOTION_REACTION_CAP) : settings.reaction,
    strobe: preset.strobeAllowed && !reducedMotion ? settings.strobe : 0,
    warmth: settings.warmth,
    motionAmount: settings.motionAmount,
    thickness: settings.thickness,
    dimness: settings.dimness,
    style: settings.style,
    ringShape: settings.ringShape,
    ringBars: settings.ringBars,
    ringSmoothing: settings.ringSmoothing,
    ringGlow: settings.ringGlow,
    bgBlur: settings.bgBlur,
    bgDim: settings.bgDim,
    particles: settings.particles && !reducedMotion && !steady,
    fade,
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

export function sanitizeCustomPresets(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.name === 'string')
    .slice(0, MAX_CUSTOM_PRESETS)
    .map((entry) => ({ id: entry.id.slice(0, 32), name: entry.name.trim().slice(0, MAX_CUSTOM_NAME_LENGTH) || 'My preset', settings: sanitizeSettings(entry.settings) }));
}

export function loadCustomPresets(storage = globalThis.localStorage) {
  try {
    const text = storage.getItem(CUSTOM_STORAGE_KEY);
    return text ? sanitizeCustomPresets(JSON.parse(text)) : [];
  } catch {
    return [];
  }
}

export function saveCustomPresets(presets, storage = globalThis.localStorage) {
  try {
    storage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(presets));
    return true;
  } catch {
    return false;
  }
}

export function addCustomPreset(presets, name, settings, makeId = () => `custom-${Date.now().toString(36)}`) {
  const entry = { id: makeId(), name: String(name).trim().slice(0, MAX_CUSTOM_NAME_LENGTH) || 'My preset', settings: sanitizeSettings({ ...settings, sound: false }) };
  return [...presets, entry].slice(-MAX_CUSTOM_PRESETS);
}
