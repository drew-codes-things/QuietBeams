import { LIMITS, MOTIONS, clampStep, createScene, stepScene, buildFrame } from './engine.js';
import { PALETTES, PALETTE_LABELS, MOTION_LABELS, PRESETS, REDUCED_MOTION_PRESET_ID } from './presets.js';
import { drawFrame, resizeKeepingPicture, trailAlpha } from './render.js';
import { createAudio } from './audio.js';
import { createRateLimiter } from './ratelimit.js';
import { findPreset, loadSettings, resolveLook, saveSettings, sanitizeSettings, settingsFromPreset } from './settings.js';

const MAX_PIXEL_RATIO = 1.5;
const SPEED_KEY_STEP = LIMITS.speed.step;
const BRIGHTNESS_KEY_STEP = LIMITS.brightness.step;
const SLIDERS = ['speed', 'brightness', 'beams'];
const PANEL_CHANGE_GAP_MS = 400;
const PAUSE_CHANGE_GAP_MS = 400;
const FULLSCREEN_CHANGE_GAP_MS = 400;
const SOUND_KEY_GAP_MS = 400;
const PRESET_KEY_GAP_MS = 250;
const RESIZE_DEBOUNCE_MS = 150;
const MIN_PAINT_SECONDS = 0.0145;
const REPEATABLE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const byId = (id) => document.getElementById(id);
const stage = byId('stage');
const context = stage.getContext('2d');
const audio = createAudio();
const reducedMotionQuery = globalThis.matchMedia('(prefers-reduced-motion: reduce)');

const savedSettings = loadSettings();
let settings = savedSettings || settingsFromPreset(reducedMotionQuery.matches ? REDUCED_MOTION_PRESET_ID : undefined);
settings.sound = false;
let paused = reducedMotionQuery.matches;
let scene = createScene(PALETTES, resolveLook(settings));
let lastTimestamp = null;
let resizeTimer = null;
let lastFrameError = null;
let pendingSeconds = 0;
const mayChangePanel = createRateLimiter(PANEL_CHANGE_GAP_MS);
const mayChangePause = createRateLimiter(PAUSE_CHANGE_GAP_MS);
const mayChangeFullscreen = createRateLimiter(FULLSCREEN_CHANGE_GAP_MS);
const maySwitchSoundByKey = createRateLimiter(SOUND_KEY_GAP_MS);
const maySwitchPresetByKey = createRateLimiter(PRESET_KEY_GAP_MS);

function persist() {
  saveSettings(settings);
}

function resizeStage() {
  const ratio = Math.min(globalThis.devicePixelRatio || 1, MAX_PIXEL_RATIO);
  const width = Math.max(1, Math.round(stage.clientWidth * ratio));
  const height = Math.max(1, Math.round(stage.clientHeight * ratio));
  if (width === stage.width && height === stage.height) return;
  resizeKeepingPicture(stage, width, height);
  if (paused) paintFrame(1);
}

function scheduleResize() {
  globalThis.clearTimeout(resizeTimer);
  resizeTimer = globalThis.setTimeout(resizeStage, RESIZE_DEBOUNCE_MS);
}

function paintFrame(fadeAlpha) {
  drawFrame(context, stage.width, stage.height, buildFrame(scene), fadeAlpha);
}

export function advance(elapsedSeconds) {
  pendingSeconds += clampStep(elapsedSeconds);
  if (pendingSeconds < MIN_PAINT_SECONDS) return;
  const step = clampStep(pendingSeconds);
  pendingSeconds = 0;
  stepScene(scene, resolveLook(settings), step);
  paintFrame(trailAlpha(step));
}

function reportFrameFailure(error) {
  if (lastFrameError === error.message) return;
  lastFrameError = error.message;
  console.error('Frame failed, continuing with the next frame', error);
}

function tick(timestamp) {
  globalThis.requestAnimationFrame(tick);
  const elapsed = lastTimestamp === null ? 0 : (timestamp - lastTimestamp) / 1000;
  lastTimestamp = timestamp;
  if (paused) return;
  try {
    advance(elapsed);
  } catch (error) {
    reportFrameFailure(error);
  }
}

function renderPresetButtons() {
  const container = byId('presets');
  PRESETS.forEach((preset, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.preset = preset.id;
    button.textContent = preset.label;
    button.setAttribute('aria-label', `${preset.label} preset, key ${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => choosePreset(preset.id));
    container.append(button);
  });
}

function fillSelect(select, labels, ids) {
  ids.forEach((id) => {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = labels[id];
    select.append(option);
  });
}

function configureSliders() {
  SLIDERS.forEach((key) => {
    const input = byId(key);
    input.min = LIMITS[key].min;
    input.max = LIMITS[key].max;
    input.step = LIMITS[key].step;
    input.addEventListener('input', () => changeSetting(key, Number(input.value)));
  });
  fillSelect(byId('palette'), PALETTE_LABELS, Object.keys(PALETTES));
  fillSelect(byId('motion'), MOTION_LABELS, MOTIONS);
  byId('palette').addEventListener('change', (event) => changeSetting('palette', event.target.value));
  byId('motion').addEventListener('change', (event) => changeSetting('motion', event.target.value));
  byId('sound').addEventListener('change', (event) => setSound(event.target.checked));
}

function syncControls() {
  SLIDERS.forEach((key) => {
    byId(key).value = settings[key];
    byId(`${key}-value`).textContent = Number(settings[key].toFixed(2));
  });
  byId('palette').value = settings.palette;
  byId('motion').value = settings.motion;
  byId('sound').checked = settings.sound;
  document.querySelectorAll('#presets button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.preset === settings.preset));
  });
  byId('preset-summary').textContent = findPreset(settings.preset).summary;
  const playButton = byId('play-pause');
  playButton.textContent = paused ? 'Play' : 'Pause';
  playButton.setAttribute('aria-label', paused ? 'Play' : 'Pause');
}

function syncSound() {
  const audible = settings.sound && !paused && !document.hidden;
  if (audible) audio.play(findPreset(settings.preset).soundKind);
  else audio.stop();
}

function choosePreset(id) {
  settings = settingsFromPreset(id, settings.sound);
  persist();
  syncControls();
  syncSound();
}

function changeSetting(key, value) {
  settings = sanitizeSettings({ ...settings, [key]: value });
  persist();
  syncControls();
}

function setSound(enabled) {
  settings = { ...settings, sound: enabled };
  syncSound();
  persist();
  syncControls();
}

function togglePause() {
  if (!mayChangePause()) return;
  paused = !paused;
  lastTimestamp = null;
  syncControls();
  syncSound();
}

function toggleFullscreen() {
  if (!mayChangeFullscreen()) return;
  const app = byId('app');
  const change = document.fullscreenElement ? document.exitFullscreen() : app.requestFullscreen?.();
  change?.catch((error) => console.warn('Fullscreen change was refused', error));
}

function syncFullscreenLabel() {
  const label = document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen';
  byId('fullscreen').setAttribute('aria-label', label);
  byId('fullscreen').textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
}

function setControlsHidden(hidden) {
  if (byId('controls').hidden === hidden || !mayChangePanel()) return;
  byId('controls').hidden = hidden;
  byId('show-controls').hidden = !hidden;
  if (hidden) byId('show-controls').focus();
  else byId('play-pause').focus();
}

function toggleAdjust() {
  if (!mayChangePanel()) return;
  const panel = byId('adjust');
  const open = panel.hidden;
  panel.hidden = !open;
  byId('adjust-toggle').setAttribute('aria-expanded', String(open));
}

function nudge(key, direction, step) {
  changeSetting(key, settings[key] + direction * step);
}

const KEY_ACTIONS = {
  ' ': togglePause,
  f: toggleFullscreen,
  m: () => maySwitchSoundByKey() && setSound(!settings.sound),
  h: () => setControlsHidden(!byId('controls').hidden),
  ArrowUp: () => nudge('brightness', 1, BRIGHTNESS_KEY_STEP),
  ArrowDown: () => nudge('brightness', -1, BRIGHTNESS_KEY_STEP),
  ArrowRight: () => nudge('speed', 1, SPEED_KEY_STEP),
  ArrowLeft: () => nudge('speed', -1, SPEED_KEY_STEP),
};

function handleKey(event) {
  const target = event.target;
  const typing = target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox');
  const onButton = target instanceof HTMLButtonElement;
  if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
  const action = KEY_ACTIONS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (event.repeat && !REPEATABLE_KEYS.has(event.key)) {
    if (action || event.key === 'Enter') event.preventDefault();
    return;
  }
  const digit = Number(event.key);
  if (digit >= 1 && digit <= PRESETS.length) {
    if (maySwitchPresetByKey()) choosePreset(PRESETS[digit - 1].id);
    return;
  }
  if (!action) return;
  if (onButton && event.key === ' ') return;
  if (target instanceof HTMLInputElement && target.type === 'range' && event.key.startsWith('Arrow')) return;
  event.preventDefault();
  action();
}

function registerOfflineSupport() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

function start() {
  renderPresetButtons();
  configureSliders();
  syncControls();
  resizeStage();
  byId('play-pause').addEventListener('click', togglePause);
  byId('adjust-toggle').addEventListener('click', toggleAdjust);
  byId('fullscreen').addEventListener('click', toggleFullscreen);
  byId('hide-controls').addEventListener('click', () => setControlsHidden(true));
  byId('show-controls').addEventListener('click', () => setControlsHidden(false));
  document.addEventListener('keydown', handleKey);
  document.addEventListener('fullscreenchange', syncFullscreenLabel);
  document.addEventListener('visibilitychange', () => {
    lastTimestamp = null;
    syncSound();
  });
  globalThis.addEventListener('resize', scheduleResize);
  reducedMotionQuery.addEventListener('change', (event) => {
    if (!event.matches) return;
    paused = true;
    syncControls();
    syncSound();
  });
  registerOfflineSupport();
  globalThis.requestAnimationFrame(tick);
  if (new URLSearchParams(globalThis.location.search).has('test')) {
    import('./testhook.js').then((hook) => hook.installTestHook({ stage, context, advance, getScene: () => scene, applySettings, setPaused, resetScene }));
  }
}

function applySettings(raw) {
  settings = sanitizeSettings(raw);
  syncControls();
}

function resetScene() {
  scene = createScene(PALETTES, resolveLook(settings));
  pendingSeconds = 0;
}

function setPaused(value) {
  paused = value;
  syncControls();
}

start();
