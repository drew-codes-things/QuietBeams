import { LIMITS, MOTIONS, STYLES, clampStep, createScene, limiterScale, readClock, requestClockJump, setScreenAspects, stepScene } from './engine.js';
import { PALETTES, PALETTE_LABELS, MOTION_LABELS, PRESETS, PRESET_BUTTON_ORDER, REDUCED_MOTION_PRESET_ID, STYLE_LABELS, RING_SHAPE_LABELS } from './presets.js';
import { resizeKeepingPicture, trailAlpha } from './render.js';
import { createRenderer } from './renderer.js';
import { createAudio } from './audio.js';
import { existingAudioHub, getAudioHub, resumeAudioIfStopped, unlockAudio } from './audiocontext.js';
import { createFeatureReader, describeDisplayAudioSupport } from './analysis.js';
import { SOURCE_IDS, SOURCE_LABELS, SourceError, SourceSupersededError, createAudioInput } from './audioinput.js';
import { ImageError, decodeImageFile, prepareImage } from './media.js';
import { createRateLimiter } from './ratelimit.js';
import { createPhraseWatcher, nextInCycle, phraseChanged } from './automode.js';
import { createRecordingUi } from './recordui.js';
import { FOCUS_BREAK_MINUTES, FOCUS_WORK_MINUTES, SESSION_CHOICES, focusPhase, formatClock, sessionFade } from './timers.js';
import { addSelect, addSlider, formatValue } from './fields.js';
import { createJumpBudget, createRateMeter, isHeldBackByOwnLimiter, mayJumpClock, steerClock } from './sync.js';
import { SYNCED_FIELDS, pickSyncedSettings } from './syncprotocol.js';
import { createTogether } from './together.js';
import {
  KEPT_ACROSS_PRESETS, REDUCED_MOTION_REACTION_CAP, addCustomPreset, styleAfterPreset, findPreset, loadCustomPresets, loadSettings, resolveLook, saveCustomPresets, saveSettings, sanitizeSettings, settingsFromPreset,
} from './settings.js';

const MAX_PIXEL_RATIO = 2;
const LOW_POWER_PIXEL_RATIO = 1;
const LOW_POWER_CORES = 4;
const SLOW_FRAME_SECONDS = 0.02;
const MAX_COUNTED_FRAME_SECONDS = 0.25;
const SLOW_FRAME_WINDOW_SECONDS = 3;
const PHONE_AGENT = /android|iphone|ipad|ipod|mobile/i;
const SPEED_KEY_STEP = LIMITS.speed.step;
const BRIGHTNESS_KEY_STEP = LIMITS.brightness.step;
const SLIDER_GROUPS = Object.freeze({
  'group-look': [
    { key: 'speed', label: 'Speed' },
    { key: 'brightness', label: 'Brightness' },
    { key: 'beams', label: 'Beams' },
    { key: 'reaction', label: 'Reaction strength (how much the music moves the light)' },
    { key: 'warmth', label: 'Warmth (cool to warm)' },
    { key: 'thickness', label: 'Beam thickness' },
    { key: 'motionAmount', label: 'Motion amount' },
    { key: 'dimness', label: 'Background dimness (1 is pure black)' },
    { key: 'strobe', label: 'Strobe, Party and Seeking only (at most one flash a second)' },
  ],
  'group-sound': [{ key: 'volume', label: 'Sound volume limit' }],
  'group-style': [
    { key: 'ringBars', label: 'Ring bar count' },
    { key: 'ringSmoothing', label: 'Ring smoothing' },
    { key: 'ringGlow', label: 'Ring glow' },
    { key: 'bgBlur', label: 'Background blur' },
    { key: 'bgDim', label: 'Background dimming' },
  ],
});
const SLIDER_KEYS = Object.values(SLIDER_GROUPS).flat().map((entry) => entry.key);
const CHECKBOXES = Object.freeze({ predictable: 'predictable', freezeColours: 'freeze-colours', particles: 'particles', autoHide: 'auto-hide', followMusic: 'follow-music' });
const AUTO_LEVEL_SOURCES = Object.freeze(['mic', 'display']);
const SOURCE_CHIPS = Object.freeze({ builtin: 'Built-in', mic: 'Live: mic', display: 'Live: computer sound', file: 'Live: music file' });
const AUTO_PALETTES = Object.freeze(Object.keys(PALETTES));
const PANEL_CHANGE_GAP_MS = 400;
const PAUSE_CHANGE_GAP_MS = 400;
const FULLSCREEN_CHANGE_GAP_MS = 400;
const SOUND_KEY_GAP_MS = 400;
const PRESET_KEY_GAP_MS = 250;
const RESIZE_DEBOUNCE_MS = 150;
const IMAGE_BLUR_DEBOUNCE_MS = 250;
const MIN_PAINT_SECONDS = 0.0145;
const IDLE_HIDE_MS = 4000;
const FULLSCREEN_IDLE_MS = 3000;
const FILL_HINT_MS = 9000;
const EXIT_CONTROL_MS = 3000;
const TIMER_TICK_MS = 1000;
const SESSION_DARK_FADE = 0.002;
const REPEATABLE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const CALM_DOWN_DIMNESS = 0.2;
const CUE_VISIBLE_MS = 8000;
const SOUND_CHOICE_KEY = 'quiet-beams.sound-choice.v1';
const SOUND_CHOICES = Object.freeze(['display', 'mic', 'builtin']);
const ACTIVITY_EVENTS = Object.freeze(['pointermove', 'pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll']);
const STOPPED_CLOCK = Object.freeze({ rate: 0, hueRate: 0, pulseRate: 0 });
const FOLLOWED_CONTROLS = '#presets button, #styles button, #palette, #motion, #ring-shape, #custom-presets [data-custom], #custom-save';
const FOLLOWED_CHECKBOXES = Object.entries(CHECKBOXES).filter(([key]) => SYNCED_FIELDS.includes(key)).map(([, id]) => id);

const byId = (id) => document.getElementById(id);
const MODAL_IDS = Object.freeze(['start', 'strobe-warning']);
const BEHIND_MODAL_IDS = Object.freeze(['controls', 'show-controls']);
const FOCUSABLE_IN_MODAL = 'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const stage = byId('stage');
const appRoot = byId('app');
const audio = createAudio();
const audioInput = createAudioInput();
const reducedMotionQuery = globalThis.matchMedia('(prefers-reduced-motion: reduce)');
const media = { background: null, centre: null };
const sourceBitmaps = { background: null };

const savedSettings = loadSettings();
let settings = savedSettings || settingsFromPreset(reducedMotionQuery.matches ? REDUCED_MOTION_PRESET_ID : undefined);
settings.sound = false;
settings.strobe = 0;
let customPresets = loadCustomPresets();
let activeCustomId = null;
let paused = reducedMotionQuery.matches;
let lastTimestamp = null;
let resizeTimer = null;
let blurTimer = null;
let idleTimer = null;
let exitTimer = null;
let cueTimer = null;
let lastFrameError = null;
let pendingSeconds = 0;
let lowPower = (navigator.hardwareConcurrency || LOW_POWER_CORES + 1) <= LOW_POWER_CORES;
let slowSeconds = 0;
let audioUnlocked = false;
let sessionStartedAt = performance.now();
let sessionFinished = false;
let focusStartedAt = null;
let lastFocusPhase = null;
let featureReader = null;
let featureReaderHub = null;
let featureReaderLifts = false;
const phraseWatcher = createPhraseWatcher();
let autoHideExplained = false;
let strobeAccepted = false;
let pendingStrobe = 0;
let ownSettings = null;
let strobeHeldOff = false;
let pausedByUser = false;
let strobeOpener = null;
let strobeAsksConsentOnly = false;
let consentBeforeFollowing = false;
const mayChangePanel = createRateLimiter(PANEL_CHANGE_GAP_MS);
const mayChangePause = createRateLimiter(PAUSE_CHANGE_GAP_MS);
const mayChangeFullscreen = createRateLimiter(FULLSCREEN_CHANGE_GAP_MS);
const maySwitchSoundByKey = createRateLimiter(SOUND_KEY_GAP_MS);
const maySwitchPresetByKey = createRateLimiter(PRESET_KEY_GAP_MS);
let lastClockJumpAt = -Infinity;
let lastFollowedChangeAt = -Infinity;
const clockRates = createRateMeter();
const clockJumps = createJumpBudget();

const presetAllowsFollowMusic = () => findPreset(settings.preset).followMusic === true;
const currentFade = () => sessionFade((performance.now() - sessionStartedAt) / 1000, sessionMinutes());
const ownPresetBansStrobe = () => Boolean(ownSettings) && !findPreset(ownSettings.preset).strobeAllowed;
const strobeAwaitsConsent = () => Boolean(ownSettings) && !strobeAccepted;
const strobeBannedHere = () => strobeHeldOff || ownPresetBansStrobe() || strobeAwaitsConsent();
const offersStrobeConsent = () => isFollowing() && !reducedMotionQuery.matches && settings.strobe > 0 && !strobeHeldOff && !ownPresetBansStrobe() && !strobeAccepted;
const currentLook = () => {
  const look = resolveLook(settings, { reducedMotion: reducedMotionQuery.matches, fade: currentFade() });
  return { ...look, strobe: strobeBannedHere() ? 0 : look.strobe, lowPower };
};
let scene = createScene(PALETTES, currentLook());
const renderer = createRenderer(stage, () => media);
const recording = createRecordingUi({ byId, stage, getMedia: () => media, repaint: () => recording.paint(scene, 1) });
const together = createTogether({
  byId, hostState, followSettings, followPlaying, startFollowing, stopFollowing, onRoleChange: syncControls, onLinkJoinFailed: showStartScreenWith,
});
const isFollowing = () => together.isFollowing();

function sessionMinutes() {
  return Number(byId('session-minutes').value) || 0;
}

const withOwnLocalFields = (own) => ({ ...settings, ...pickSyncedSettings(own), followMusic: own.followMusic });

function persist() {
  saveSettings(ownSettings ? withOwnLocalFields(ownSettings) : settings);
}

function resizeStage() {
  const ratio = Math.min(globalThis.devicePixelRatio || 1, lowPower ? LOW_POWER_PIXEL_RATIO : MAX_PIXEL_RATIO);
  const width = Math.max(1, Math.round(stage.clientWidth * ratio));
  const height = Math.max(1, Math.round(stage.clientHeight * ratio));
  if (width === stage.width && height === stage.height) return;
  renderer.resize(width, height);
  if (paused) paintFrame(1);
}

function scheduleResize() {
  globalThis.clearTimeout(resizeTimer);
  resizeTimer = globalThis.setTimeout(resizeStage, RESIZE_DEBOUNCE_MS);
}

function readFeatures(step) {
  const hub = existingAudioHub();
  if (!hub) return {};
  const autoLevel = AUTO_LEVEL_SOURCES.includes(audioInput.activeKind());
  if (featureReaderHub !== hub || featureReaderLifts !== autoLevel) {
    featureReader = createFeatureReader(hub.analyser, hub.context.sampleRate, undefined, { autoLevel });
    featureReaderHub = hub;
    featureReaderLifts = autoLevel;
  }
  return featureReader(step);
}

function trackScreenAspects() {
  const recordCanvas = recording.recordCanvas();
  setScreenAspects(scene, stage.width / stage.height, recordCanvas ? recordCanvas.width / recordCanvas.height : null);
}

function paintFrame(fadeAlpha) {
  renderer.paint(scene, fadeAlpha);
  recording.paint(scene, fadeAlpha);
}

export function advance(elapsedSeconds, features) {
  const frameSeconds = clampStep(elapsedSeconds);
  pendingSeconds += frameSeconds;
  if (pendingSeconds + frameSeconds / 2 < MIN_PAINT_SECONDS) return;
  const step = clampStep(pendingSeconds);
  pendingSeconds = 0;
  trackScreenAspects();
  stepScene(scene, { ...currentLook(), follow: followHostClock() }, step, features || readFeatures(step));
  clockRates.record(performance.now() / 1000, scene.rates, step);
  paintFrame(trailAlpha(step));
}

function followHostClock() {
  const now = performance.now();
  const target = together.clockTarget(now);
  if (!target) return undefined;
  const steering = steerClock(readClock(scene), target, { pulseMatters: target.pulseMatters });
  const mayJump = mayJumpClock({ needsJump: steering.needsJump, now, lastJumpAt: lastClockJumpAt, lastSettingsChangeAt: lastFollowedChangeAt, heldBack: isHeldBackByOwnLimiter(limiterScale(scene), target.scale) });
  if (!mayJump) return steering.follow;
  if (clockJumps.isSpentBy(now)) {
    together.followLookOnly();
    return undefined;
  }
  if (requestClockJump(scene, () => together.clockTarget(performance.now()) || target)) {
    lastClockJumpAt = now;
    clockJumps.record(now);
  }
  return steering.follow;
}

function measuredClock() {
  const clock = readClock(scene);
  const rates = clockRates.rates(performance.now() / 1000, { time: clock.rate, hue: clock.hueRate, pulse: clock.pulseRate });
  return { ...clock, rate: rates.time, hueRate: rates.hue, pulseRate: rates.pulse };
}

function hostState() {
  if (document.hidden) return null;
  return { settings: pickSyncedSettings(settings), playing: !paused, clock: { ...measuredClock(), ...(paused ? STOPPED_CLOCK : {}) } };
}

const sameSynced = (first, second) => JSON.stringify(pickSyncedSettings(first)) === JSON.stringify(pickSyncedSettings(second));

function followSettings(synced) {
  const next = sanitizeSettings({ ...settings, ...synced });
  if (!sameSynced(next, settings)) lastFollowedChangeAt = performance.now();
  activeCustomId = null;
  settings = next;
  syncControls();
}

function setPausedState(value) {
  if (paused === value) return;
  paused = value;
  lastTimestamp = null;
  syncControls();
  syncSound();
}

function followPlaying(playing) {
  if (!playing) {
    setPausedState(true);
    return;
  }
  const hostMayStart = !reducedMotionQuery.matches && !pausedByUser && !sessionFinished;
  if (hostMayStart) setPausedState(false);
}

function startFollowing() {
  if (!byId('strobe-warning').hidden) closeStrobeWarning();
  consentBeforeFollowing = strobeAccepted;
  strobeAccepted = false;
  clockJumps.reset();
  lastClockJumpAt = -Infinity;
  ownSettings = settings;
  activeCustomId = null;
  pausedByUser = false;
}

function stopFollowing() {
  strobeHeldOff = false;
  if (strobeAsksConsentOnly && !byId('strobe-warning').hidden) closeStrobeWarning();
  strobeAccepted = consentBeforeFollowing;
  if (!ownSettings) return;
  settings = sanitizeSettings({ ...withOwnLocalFields(ownSettings), strobe: 0 });
  ownSettings = null;
  pausedByUser = false;
  persist();
  syncControls();
}

function lockFollowedControls() {
  const locked = isFollowing();
  document.querySelectorAll(FOLLOWED_CONTROLS).forEach((control) => { control.disabled = locked; });
  SLIDER_KEYS.filter((key) => SYNCED_FIELDS.includes(key)).forEach((key) => { byId(key).disabled = locked; });
  FOLLOWED_CHECKBOXES.forEach((id) => { byId(id).disabled = locked; });
}

function reportFrameFailure(error) {
  if (lastFrameError === error.message) return;
  lastFrameError = error.message;
  console.error('Frame failed, continuing with the next frame', error);
}

function watchFrameTime(elapsed) {
  if (lowPower || elapsed === 0) return;
  const counted = Math.min(elapsed, MAX_COUNTED_FRAME_SECONDS);
  slowSeconds = counted > SLOW_FRAME_SECONDS ? slowSeconds + counted : Math.max(0, slowSeconds - counted);
  if (slowSeconds < SLOW_FRAME_WINDOW_SECONDS) return;
  lowPower = true;
  resizeStage();
}

function tick(timestamp) {
  globalThis.requestAnimationFrame(tick);
  const elapsed = lastTimestamp === null ? 0 : (timestamp - lastTimestamp) / 1000;
  lastTimestamp = timestamp;
  if (paused || document.hidden) return;
  watchFrameTime(elapsed);
  try {
    advance(elapsed);
    followTheMusic(elapsed);
  } catch (error) {
    reportFrameFailure(error);
  }
}

function followTheMusic(elapsedSeconds) {
  if (!settings.followMusic || !presetAllowsFollowMusic() || settings.predictable || isFollowing()) return;
  if (!phraseChanged(phraseWatcher, scene.reaction.level, elapsedSeconds)) return;
  settings = sanitizeSettings({ ...settings, motion: nextInCycle(MOTIONS, settings.motion), palette: nextInCycle(AUTO_PALETTES, settings.palette) });
  activeCustomId = null;
  persist();
  syncControls();
}

function renderPresetButtons() {
  const container = byId('presets');
  PRESET_BUTTON_ORDER.map((id) => PRESETS.findIndex((preset) => preset.id === id)).forEach((index) => {
    const preset = PRESETS[index];
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.preset = preset.id;
    button.textContent = preset.label;
    button.setAttribute('aria-label', `${preset.label} preset, key ${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => choosePreset(preset.id));
    container.append(button);
  });
  const styles = byId('styles');
  STYLES.forEach((id) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.style = id;
    button.textContent = STYLE_LABELS[id];
    button.setAttribute('aria-label', `${STYLE_LABELS[id]} picture style`);
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => changeStyle(id));
    styles.append(button);
  });
}

function renderCustomPresets() {
  const container = byId('custom-presets');
  container.replaceChildren();
  customPresets.forEach((entry) => {
    const row = document.createElement('span');
    row.className = 'custom-row';
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.dataset.custom = entry.id;
    apply.textContent = entry.name;
    apply.setAttribute('aria-pressed', String(entry.id === activeCustomId));
    apply.addEventListener('click', () => chooseCustomPreset(entry.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Delete ${entry.name}`);
    remove.addEventListener('click', () => deleteCustomPreset(entry.id));
    row.append(apply, remove);
    container.append(row);
  });
}

function configureFields() {
  Object.entries(SLIDER_GROUPS).forEach(([containerId, entries]) => {
    entries.forEach((entry) => addSlider(byId(containerId), entry, changeSetting));
  });
  const look = byId('group-look');
  addSelect(look, { id: 'palette', label: 'Colours', labels: PALETTE_LABELS, ids: Object.keys(PALETTES) }, (value) => changeSetting('palette', value));
  addSelect(look, { id: 'motion', label: 'Motion', labels: MOTION_LABELS, ids: MOTIONS }, (value) => changeSetting('motion', value));
  const ring = byId('ring-shape');
  Object.entries(RING_SHAPE_LABELS).forEach(([id, label]) => ring.append(new Option(label, id)));
  ring.addEventListener('change', () => changeSetting('ringShape', ring.value));
  Object.entries(CHECKBOXES).forEach(([key, id]) => byId(id).addEventListener('change', (event) => changeSetting(key, event.target.checked)));
  byId('sound').addEventListener('change', (event) => setSound(event.target.checked));
  const sessionSelect = byId('session-minutes');
  SESSION_CHOICES.forEach((minutes) => sessionSelect.append(new Option(minutes ? `${minutes} minutes` : 'Off', String(minutes))));
  sessionSelect.addEventListener('change', restartSession);
  const source = byId('source');
  SOURCE_IDS.filter((id) => id !== 'display' || displayAudioOffered()).forEach((id) => source.append(new Option(SOURCE_LABELS[id], id)));
  source.addEventListener('change', describeSource);
}

function syncControls() {
  byId('reaction').max = reducedMotionQuery.matches ? REDUCED_MOTION_REACTION_CAP : LIMITS.reaction.max;
  SLIDER_KEYS.forEach((key) => {
    const shown = key === 'reaction' && reducedMotionQuery.matches ? Math.min(settings.reaction, REDUCED_MOTION_REACTION_CAP) : settings[key];
    byId(key).value = shown;
    byId(`${key}-value`).textContent = formatValue(shown);
  });
  Object.entries(CHECKBOXES).forEach(([key, id]) => { byId(id).checked = settings[key]; });
  byId('palette').value = settings.palette;
  byId('motion').value = settings.motion;
  byId('ring-shape').value = settings.ringShape;
  byId('sound').checked = settings.sound;
  document.querySelectorAll('#presets button').forEach((button) => {
    button.setAttribute('aria-pressed', String(!activeCustomId && button.dataset.preset === settings.preset));
  });
  document.querySelectorAll('#styles button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.style === settings.style));
  });
  document.querySelectorAll('#custom-presets [data-custom]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.custom === activeCustomId));
  });
  if (!settings.autoHide || settings.style !== 'ambient') byId('autohide-note').hidden = true;
  syncRingHint();
  byId('preset-summary').textContent = findPreset(settings.preset).summary;
  const playButton = byId('play-pause');
  playButton.textContent = paused ? 'Play' : 'Pause';
  playButton.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  audio.setVolume(settings.volume);
  lockFollowedControls();
  byId('strobe').disabled = isFollowing() || !findPreset(settings.preset).strobeAllowed;
  byId('follow-music').disabled = isFollowing() || !presetAllowsFollowMusic();
  byId('together-strobe-note').hidden = !offersStrobeConsent();
  byId('together-strobe-allow').hidden = !offersStrobeConsent();
  together.notifyChange();
}

function unlockAudioOnFirstTap() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  unlockAudio();
}

function syncSound() {
  const audible = settings.sound && !paused && !document.hidden;
  if (audible) audio.play(findPreset(settings.preset).soundKind);
  else audio.stop();
}

function choosePreset(id) {
  if (isFollowing()) return;
  const kept = Object.fromEntries(KEPT_ACROSS_PRESETS.map((key) => [key, settings[key]]));
  activeCustomId = null;
  settings = { ...settingsFromPreset(id, settings.sound), ...kept, style: styleAfterPreset(settings.style, id) };
  persist();
  syncControls();
  syncSound();
}

function chooseCustomPreset(id) {
  if (isFollowing()) return;
  const entry = customPresets.find((candidate) => candidate.id === id);
  if (!entry) return;
  activeCustomId = id;
  const wantsStrobe = entry.settings.strobe > 0 && findPreset(entry.settings.preset).strobeAllowed && !strobeAccepted;
  settings = { ...entry.settings, sound: settings.sound, strobe: wantsStrobe ? 0 : entry.settings.strobe };
  persist();
  syncControls();
  syncSound();
  if (wantsStrobe) askBeforeStrobe(entry.settings.strobe);
}

function saveCustomPreset() {
  const name = byId('custom-name').value;
  customPresets = addCustomPreset(customPresets, name, settings);
  activeCustomId = customPresets[customPresets.length - 1].id;
  saveCustomPresets(customPresets);
  byId('custom-name').value = '';
  renderCustomPresets();
  syncControls();
}

function deleteCustomPreset(id) {
  customPresets = customPresets.filter((entry) => entry.id !== id);
  if (activeCustomId === id) activeCustomId = null;
  saveCustomPresets(customPresets);
  renderCustomPresets();
  syncControls();
}

function changeSetting(key, value) {
  if (isFollowing() && SYNCED_FIELDS.includes(key)) return;
  if (key === 'strobe' && value > 0 && !strobeAccepted) {
    askBeforeStrobe(value);
    return;
  }
  activeCustomId = null;
  settings = sanitizeSettings({ ...settings, [key]: value });
  persist();
  syncControls();
  if (key === 'bgBlur') scheduleImageBlur();
}

function changeStyle(style) {
  if (isFollowing()) return;
  activeCustomId = null;
  const turnsOnAutoHide = style === 'ambient' && !settings.autoHide;
  settings = sanitizeSettings({ ...settings, style, autoHide: style === 'ambient' });
  persist();
  syncControls();
  if (turnsOnAutoHide) explainAutoHideOnce();
  showControlsBriefly();
}

function explainAutoHideOnce() {
  if (autoHideExplained) return;
  autoHideExplained = true;
  byId('autohide-note').hidden = false;
}

function syncRingHint() {
  byId('ring-hint').hidden = settings.style !== 'rings' || settings.sound || audioInput.activeKind() !== 'builtin';
}

function askBeforeStrobe(value, { consentOnly = false } = {}) {
  pendingStrobe = value;
  strobeAsksConsentOnly = consentOnly;
  byId('strobe').value = settings.strobe;
  const warning = byId('strobe-warning');
  if (!warning.hidden) return;
  strobeOpener = document.activeElement;
  warning.hidden = false;
  syncModalBackground();
  byId('strobe-cancel').focus();
}

function closeStrobeWarning() {
  byId('strobe-warning').hidden = true;
  syncModalBackground();
  syncControls();
  const back = [strobeOpener, byId('together-leave'), byId('play-pause')].find((element) => element && element !== document.body && element.getClientRects().length > 0);
  strobeOpener = null;
  back?.focus();
}

function acceptStrobe() {
  strobeAccepted = true;
  closeStrobeWarning();
  if (!strobeAsksConsentOnly) changeSetting('strobe', pendingStrobe);
}

const openModal = () => MODAL_IDS.map(byId).find((modal) => !modal.hidden) || null;

function syncModalBackground() {
  const behind = openModal() !== null;
  BEHIND_MODAL_IDS.forEach((id) => { byId(id).inert = behind; });
}

function keepTabInside(event, modal) {
  const items = [...modal.querySelectorAll(FOCUSABLE_IN_MODAL)].filter((item) => item.getClientRects().length > 0);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const leaving = event.shiftKey ? document.activeElement === first : document.activeElement === last;
  const outside = !modal.contains(document.activeElement);
  if (!leaving && !outside) return;
  event.preventDefault();
  (event.shiftKey && !outside ? last : first).focus();
}

function stopStrobe() {
  strobeAccepted = false;
  if (!isFollowing()) {
    if (settings.strobe > 0) changeSetting('strobe', 0);
    return;
  }
  strobeHeldOff = true;
  consentBeforeFollowing = false;
  ownSettings = { ...ownSettings, strobe: 0 };
  persist();
  syncControls();
}

function calmDown() {
  if (isFollowing()) together.leave();
  strobeAccepted = false;
  const gentle = settingsFromPreset('calm', settings.sound);
  const kept = Object.fromEntries(KEPT_ACROSS_PRESETS.map((key) => [key, settings[key]]));
  activeCustomId = null;
  settings = sanitizeSettings({ ...gentle, ...kept, style: styleAfterPreset(settings.style, 'calm'), reaction: 0, dimness: CALM_DOWN_DIMNESS, predictable: true, particles: false });
  persist();
  syncControls();
  syncSound();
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
  pausedByUser = paused;
  lastTimestamp = null;
  if (!paused && sessionFinished) restartSession();
  syncControls();
  syncSound();
}

const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
const canRequestFullscreen = () => Boolean(appRoot.requestFullscreen || appRoot.webkitRequestFullscreen);
const isFilledWindow = () => appRoot.classList.contains('filled');
const isFullView = () => Boolean(fullscreenElement()) || isFilledWindow();

function requestElementFullscreen() {
  return appRoot.requestFullscreen ? appRoot.requestFullscreen() : appRoot.webkitRequestFullscreen();
}

function exitElementFullscreen() {
  return document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
}

function setFilledWindow(filled) {
  appRoot.classList.toggle('filled', filled);
  byId('exit-fill').hidden = true;
  const hint = byId('fill-hint');
  hint.hidden = !filled;
  hint.textContent = 'Full screen is not available in this browser, so the picture now fills the window. Tap the picture to show the exit button. For true full screen, use Share, then Add to Home Screen, and open Quiet Beams from there.';
  if (filled) globalThis.setTimeout(() => { hint.hidden = true; }, FILL_HINT_MS);
  syncFullscreenLabel();
}

function toggleFullscreen() {
  if (!mayChangeFullscreen()) return;
  if (isFilledWindow()) {
    setFilledWindow(false);
    return;
  }
  if (fullscreenElement()) {
    exitElementFullscreen()?.catch((error) => console.warn('Fullscreen change was refused', error));
    return;
  }
  if (!canRequestFullscreen()) {
    setFilledWindow(true);
    return;
  }
  requestElementFullscreen()?.then(lockOrientation).catch((error) => console.warn('Fullscreen change was refused', error));
}

function lockOrientation() {
  const orientation = globalThis.screen?.orientation;
  if (!orientation?.lock) return;
  orientation.lock(orientation.type.split('-')[0]).catch((error) => console.debug('Orientation lock is not available', error));
}

function syncFullscreenLabel() {
  const full = isFullView();
  byId('fullscreen').setAttribute('aria-label', full ? 'Exit full screen' : 'Enter full screen');
  byId('fullscreen').textContent = full ? 'Exit full screen' : 'Full screen';
  if (!full) byId('exit-fill').hidden = true;
  showControlsBriefly();
}

function showExitControl() {
  if (!isFullView()) return;
  const button = byId('exit-fill');
  button.hidden = false;
  globalThis.clearTimeout(exitTimer);
  exitTimer = globalThis.setTimeout(() => { button.hidden = true; }, EXIT_CONTROL_MS);
}

function setControlsHidden(hidden) {
  if (byId('controls').hidden === hidden || !mayChangePanel()) return;
  byId('controls').hidden = hidden;
  byId('show-controls').hidden = !hidden;
  if (!hidden) appRoot.classList.remove('bare');
  if (hidden) byId('show-controls').focus();
  else byId('play-pause').focus();
}

function hideEverything() {
  if (byId('controls').hidden) return;
  appRoot.classList.add('bare');
  setControlsHidden(true);
}

function setAdjustOpen(open) {
  const panel = byId('adjust');
  if (panel.hidden !== open) return true;
  if (!mayChangePanel()) return false;
  panel.hidden = !open;
  byId('adjust-toggle').setAttribute('aria-expanded', String(open));
  if (open && audioInput.activeKind() === 'builtin') byId('music-group').open = true;
  showControlsBriefly();
  return true;
}

function toggleAdjust() {
  setAdjustOpen(byId('adjust').hidden);
}

function openMusicGroup() {
  if (!setAdjustOpen(true)) return;
  const group = byId('music-group');
  group.open = true;
  group.scrollIntoView({ block: 'start' });
  byId('source').focus({ preventScroll: true });
}

function controlsInUse() {
  const controls = byId('controls');
  return !byId('adjust').hidden || !byId('start').hidden || controls.matches(':hover') || controls.querySelector(':focus-visible') !== null;
}

function hideControlsWhenStill() {
  if (controlsInUse()) showControlsBriefly();
  else appRoot.classList.add('idle');
}

function openTogetherPanel() {
  if (!setAdjustOpen(true)) return;
  const group = byId('together-group');
  group.open = true;
  group.scrollIntoView({ block: 'nearest' });
}

function showControlsBriefly() {
  appRoot.classList.remove('idle');
  globalThis.clearTimeout(idleTimer);
  if (!settings.autoHide && !fullscreenElement()) return;
  idleTimer = globalThis.setTimeout(hideControlsWhenStill, fullscreenElement() ? FULLSCREEN_IDLE_MS : IDLE_HIDE_MS);
}

function rememberedSoundChoice() {
  try {
    const choice = globalThis.localStorage.getItem(SOUND_CHOICE_KEY);
    return SOUND_CHOICES.includes(choice) ? choice : null;
  } catch (error) {
    console.warn('Could not read the remembered sound choice', error);
    return null;
  }
}

function rememberSoundChoice(choice) {
  try {
    globalThis.localStorage.setItem(SOUND_CHOICE_KEY, choice);
  } catch (error) {
    console.warn('Could not remember the sound choice', error);
  }
}

function soundChoiceCards() {
  return [...byId('start').querySelectorAll('[data-sound-choice]')].filter((card) => !card.hidden);
}

function showStartScreen() {
  byId('start').hidden = false;
  syncModalBackground();
  byId('start-status').textContent = '';
  const remembered = rememberedSoundChoice();
  const cards = soundChoiceCards();
  (cards.find((card) => card.dataset.soundChoice === remembered) || cards[0]).focus();
}

function showStartScreenWith(message) {
  showStartScreen();
  byId('start-status').textContent = message;
}

function closeStartScreen() {
  byId('start').hidden = true;
  syncModalBackground();
}

async function pickSoundChoice(choice) {
  byId('start-status').textContent = '';
  byId('source').value = choice;
  describeSource();
  await chooseSource();
  if (audioInput.activeKind() !== choice) {
    byId('start-status').textContent = byId('source-status').textContent;
    return;
  }
  rememberSoundChoice(choice);
  closeStartScreen();
}

function hostFromStartScreen() {
  closeStartScreen();
  byId('together').click();
}

function joinFromStartScreen() {
  closeStartScreen();
  openTogetherPanel();
  byId('together-join-code').focus({ preventScroll: true });
}

function openMoreSoundChoices() {
  closeStartScreen();
  openMusicGroup();
}

function nudge(key, direction, step) {
  changeSetting(key, settings[key] + direction * step);
}

function displayAudioOffered() {
  const phone = PHONE_AGENT.test(navigator.userAgent);
  return !phone && Boolean(navigator.mediaDevices?.getDisplayMedia);
}

function describeSource() {
  const kind = byId('source').value;
  const support = describeDisplayAudioSupport(navigator.userAgent, navigator.userAgentData?.platform || navigator.platform || '');
  const notes = {
    builtin: 'The beams follow the built-in calm sound when it is on. Turn off the other sources by choosing this.',
    mic: 'The beams follow your microphone. Nothing is recorded or sent anywhere. Needs your permission.',
    display: support.text,
    file: 'Pick a music file from this device. It plays here in the page and is never uploaded.',
  };
  byId('source-help').textContent = notes[kind];
  byId('music-file').hidden = kind !== 'file';
  byId('file-player').hidden = kind !== 'file' || audioInput.activeKind() !== 'file';
  byId('source-start').hidden = kind === 'builtin' || kind === 'file';
  byId('source-start').textContent = kind === 'mic' ? 'Start the microphone' : 'Choose a tab, window or screen to listen to';
  syncRingHint();
  showSourceChip();
}

function showSourceChip() {
  const kind = audioInput.activeKind();
  const chip = byId('source-chip');
  chip.textContent = SOURCE_CHIPS[kind] || SOURCE_CHIPS.builtin;
  chip.dataset.live = String(kind !== 'builtin');
}

function reportSource(message) {
  byId('source-status').textContent = message;
}

async function startSource(runner, successMessage) {
  byId('source-start').disabled = true;
  try {
    await runner();
    reportSource(successMessage);
  } catch (error) {
    if (error instanceof SourceSupersededError) return;
    reportSource(error instanceof SourceError ? error.message : `Could not start that source (${error.message}).`);
    byId('source').value = 'builtin';
  } finally {
    byId('source-start').disabled = false;
  }
  describeSource();
}

function chooseSourceKind() {
  const kind = byId('source').value;
  if (kind === 'builtin') {
    chooseSource();
    return;
  }
  if (kind === 'file' && audioInput.activeKind() !== 'file') audioInput.stop();
  describeSource();
}

async function chooseSource() {
  const kind = byId('source').value;
  if (kind === 'builtin') {
    audioInput.stop();
    reportSource('Using the built-in sound only.');
    describeSource();
    return;
  }
  if (kind === 'mic') await startSource(() => audioInput.startMic({ includeInRecording: byId('include-mic').checked }), 'Listening to the microphone.');
  if (kind === 'display') await startSource(() => audioInput.startDisplay(), 'Listening to the shared sound. The shared picture was discarded.');
}

async function chooseMusicFile() {
  const [file] = byId('music-file').files;
  await startSource(() => audioInput.startFile(file, byId('file-player')), file ? `Playing ${file.name}` : '');
}

async function loadPicture(kind, file) {
  try {
    const bitmap = await decodeImageFile(file);
    if (kind === 'background') {
      sourceBitmaps.background = bitmap;
      media.background = prepareImage(bitmap, settings.bgBlur);
    } else {
      media.centre = prepareImage(bitmap, 0);
    }
    byId('image-status').textContent = 'Picture loaded. It stays on this device.';
    if (paused) paintFrame(1);
  } catch (error) {
    byId('image-status').textContent = error instanceof ImageError ? error.message : `The picture could not be used (${error.message}).`;
  }
}

function scheduleImageBlur() {
  globalThis.clearTimeout(blurTimer);
  blurTimer = globalThis.setTimeout(() => {
    if (sourceBitmaps.background) media.background = prepareImage(sourceBitmaps.background, settings.bgBlur);
  }, IMAGE_BLUR_DEBOUNCE_MS);
}

function clearPictures() {
  media.background = null;
  media.centre = null;
  sourceBitmaps.background = null;
  byId('background-file').value = '';
  byId('centre-file').value = '';
  byId('image-status').textContent = 'Pictures removed.';
}

function restartSession() {
  sessionStartedAt = performance.now();
  sessionFinished = false;
  byId('timer-status').textContent = '';
}

function toggleFocusTimer() {
  const button = byId('focus-toggle');
  const running = focusStartedAt === null;
  focusStartedAt = running ? performance.now() : null;
  lastFocusPhase = null;
  button.setAttribute('aria-pressed', String(running));
  if (!running) byId('timer-status').textContent = '';
}

function updateTimers() {
  if (sessionMinutes() && !sessionFinished && currentFade() === 0 && (paused || scene.fade <= SESSION_DARK_FADE)) {
    sessionFinished = true;
    paused = true;
    syncControls();
    syncSound();
    byId('timer-status').textContent = 'Session finished. Press Play to start another.';
  }
  if (focusStartedAt === null) return;
  const state = focusPhase((performance.now() - focusStartedAt) / 1000, FOCUS_WORK_MINUTES, FOCUS_BREAK_MINUTES);
  const label = state.phase === 'work' ? 'Focus time' : 'Break time';
  byId('timer-status').textContent = `${label}, ${formatClock(state.secondsLeft)} left`;
  const key = `${state.cycle}:${state.phase}`;
  if (key === lastFocusPhase) return;
  lastFocusPhase = key;
  byId('timer-announce').textContent = state.phase === 'work' ? 'Focus time has started.' : 'Time for a gentle break.';
  globalThis.clearTimeout(cueTimer);
  cueTimer = globalThis.setTimeout(() => { byId('timer-announce').textContent = ''; }, CUE_VISIBLE_MS);
  if (settings.sound) audio.chime();
}

const KEY_ACTIONS = {
  ' ': togglePause,
  f: toggleFullscreen,
  m: () => maySwitchSoundByKey() && setSound(!settings.sound),
  h: () => {
    stopStrobe();
    setControlsHidden(!byId('controls').hidden);
  },
  ArrowUp: () => nudge('brightness', 1, BRIGHTNESS_KEY_STEP),
  ArrowDown: () => nudge('brightness', -1, BRIGHTNESS_KEY_STEP),
  ArrowRight: () => nudge('speed', 1, SPEED_KEY_STEP),
  ArrowLeft: () => nudge('speed', -1, SPEED_KEY_STEP),
};

const NATIVE_SPACE_SELECTOR = 'a[href], input, select, textarea, summary, audio, video, [role="button"], [contenteditable]';

function handleKey(event) {
  if (event.key === 'Escape' && !byId('start').hidden) {
    closeStartScreen();
    return;
  }
  if (event.key === 'Escape' && !byId('strobe-warning').hidden) {
    closeStrobeWarning();
    return;
  }
  const modal = openModal();
  if (event.key === 'Tab' && modal) {
    keepTabInside(event, modal);
    return;
  }
  const target = event.target;
  const unmodified = !event.ctrlKey && !event.metaKey && !event.altKey;
  if (modal) {
    const inTextBox = target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox';
    if (event.key.toLowerCase() === 'h' && unmodified && !inTextBox) stopStrobe();
    return;
  }
  if (event.key.toLowerCase() === 'h' && unmodified && target instanceof HTMLSelectElement) {
    stopStrobe();
    return;
  }
  const typing = target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox');
  const onButton = target instanceof HTMLButtonElement;
  const keepsNativeSpace = event.key === ' ' && !onButton && target instanceof Element && target.closest(NATIVE_SPACE_SELECTOR) !== null;
  if (keepsNativeSpace) return;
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

function wireControls() {
  byId('play-pause').addEventListener('click', togglePause);
  byId('adjust-toggle').addEventListener('click', toggleAdjust);
  byId('adjust-close').addEventListener('click', toggleAdjust);
  byId('music-open').addEventListener('click', showStartScreen);
  byId('start-more').addEventListener('click', openMoreSoundChoices);
  byId('start-host').addEventListener('click', hostFromStartScreen);
  byId('start-join').addEventListener('click', joinFromStartScreen);
  soundChoiceCards().forEach((card) => card.addEventListener('click', () => pickSoundChoice(card.dataset.soundChoice)));
  ['pointerdown', 'touchend', 'click', 'keydown'].forEach((name) => document.addEventListener(name, unlockAudioOnFirstTap, { capture: true, passive: true }));
  byId('fullscreen').addEventListener('click', toggleFullscreen);
  byId('hide-controls').addEventListener('click', () => setControlsHidden(true));
  byId('hide-everything').addEventListener('click', hideEverything);
  byId('show-controls').addEventListener('click', () => setControlsHidden(false));
  byId('exit-fill').addEventListener('click', toggleFullscreen);
  stage.addEventListener('dblclick', toggleFullscreen);
  stage.addEventListener('click', showExitControl);
  byId('calm-down').addEventListener('click', calmDown);
  byId('strobe-ok').addEventListener('click', acceptStrobe);
  byId('strobe-cancel').addEventListener('click', closeStrobeWarning);
  byId('together-strobe-allow').addEventListener('click', () => askBeforeStrobe(settings.strobe, { consentOnly: true }));
  byId('record').addEventListener('click', recording.toggle);
  byId('source-start').addEventListener('click', chooseSource);
  byId('source').addEventListener('change', chooseSourceKind);
  byId('music-file').addEventListener('change', chooseMusicFile);
  byId('include-mic').addEventListener('change', (event) => audioInput.setIncludeMic(event.target.checked));
  byId('background-file').addEventListener('change', (event) => loadPicture('background', event.target.files[0]));
  byId('centre-file').addEventListener('change', (event) => loadPicture('centre', event.target.files[0]));
  byId('clear-images').addEventListener('click', clearPictures);
  byId('focus-toggle').addEventListener('click', toggleFocusTimer);
  byId('custom-save').addEventListener('click', saveCustomPreset);
  audioInput.setEndedHandler((message) => {
    reportSource(message);
    byId('source').value = 'builtin';
    describeSource();
  });
  ACTIVITY_EVENTS.forEach((name) => document.addEventListener(name, showControlsBriefly, { capture: true, passive: true }));
}

function start() {
  renderPresetButtons();
  configureFields();
  renderCustomPresets();
  byId('start').querySelector('[data-sound-choice=display]').hidden = !displayAudioOffered();
  describeSource();
  syncControls();
  resizeStage();
  wireControls();
  together.wire(openTogetherPanel);
  if (!rememberedSoundChoice() && !globalThis.location.hash) showStartScreen();
  document.addEventListener('keydown', handleKey);
  const modalWatcher = new MutationObserver(syncModalBackground);
  MODAL_IDS.forEach((id) => modalWatcher.observe(byId(id), { attributes: true, attributeFilter: ['hidden'] }));
  syncModalBackground();
  document.addEventListener('fullscreenchange', syncFullscreenLabel);
  document.addEventListener('webkitfullscreenchange', syncFullscreenLabel);
  document.addEventListener('visibilitychange', () => {
    lastTimestamp = null;
    if (!document.hidden) resumeAudioIfStopped();
    syncSound();
  });
  globalThis.addEventListener('resize', scheduleResize);
  reducedMotionQuery.addEventListener('change', (event) => {
    if (!event.matches) return;
    paused = true;
    syncControls();
    syncSound();
  });
  globalThis.setInterval(updateTimers, TIMER_TICK_MS);
  registerOfflineSupport();
  globalThis.requestAnimationFrame(tick);
  if (new URLSearchParams(globalThis.location.search).has('test')) {
    import('./testhook.js').then((hook) => hook.installTestHook({
      stage, advance, applySettings, setPaused, setLowPower, resetScene, getScene: () => scene, recordCanvas: () => recording.recordCanvas(), getAudioHub, together,
      followState: () => ({ lastClockJumpAt, lastFollowedChangeAt, scale: limiterScale(scene), lowPower: scene.lowPower, target: together.clockTarget(performance.now()) }),
    })).catch((error) => console.warn('The test hook is not available on this copy', error));
  }
}

function setLowPower(value) {
  lowPower = value;
  resizeStage();
}

function applySettings(raw) {
  settings = sanitizeSettings(raw);
  activeCustomId = null;
  syncControls();
}

function resetScene() {
  scene = createScene(PALETTES, currentLook());
  pendingSeconds = 0;
}

function setPaused(value) {
  paused = value;
  syncControls();
}

start();
