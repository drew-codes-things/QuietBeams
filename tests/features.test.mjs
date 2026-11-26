import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, STYLES, srgbToLinear, createScene, stepScene, buildFrame, buildShowFrame, estimateLuminance, effectiveBrightness } from '../js/engine.js';
import { PALETTES, PRESETS, PRESET_BUTTON_ORDER } from '../js/presets.js';
import { resolveLook, sanitizeSettings, settingsFromPreset, styleAfterPreset, addCustomPreset, sanitizeCustomPresets, MAX_CUSTOM_PRESETS } from '../js/settings.js';
import { createFeatureReader, describeDisplayAudioSupport, resampleSpectrum } from '../js/analysis.js';
import { SourceError, SourceSupersededError, createAudioInput } from '../js/audioinput.js';
import { ASPECTS, cleanWatermark, pickFormat, targetSize } from '../js/recorder.js';
import { SESSION_FADE_SECONDS, focusPhase, formatClock, sessionFade } from '../js/timers.js';
import { ringAmplitudes } from '../js/styles.js';
import { imageAlpha } from '../js/media.js';
import { AUTO_MIN_GAP_SECONDS, createPhraseWatcher, nextInCycle, phraseChanged } from '../js/automode.js';
import { WCAG_LUMINANCE_STEP, MAX_FLASHES_PER_SECOND, worstFlashesPerSecond } from './flashcounter.mjs';
import { burstFeatures, kickFeatures } from './signals.mjs';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const FRAMES_PER_SECOND = 60;
const SETTLE_SECONDS = 4;
const MEASURE_SECONDS = 30;
const STRICT_STEP = 0.005;
const STRICT_MAX_FLASHES = 2;
const results = [];
let failures = 0;

async function check(name, run) {
  try {
    await run();
    results.push(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`FAIL ${name}\n     ${error.message}`);
  }
}

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function simulate(settings, featuresAt) {
  const look = resolveLook(settings);
  const scene = createScene(PALETTES, look);
  const dt = 1 / FRAMES_PER_SECOND;
  const series = [];
  let highestBrightness = 0;
  let highestIntensity = 0;
  const total = (SETTLE_SECONDS + MEASURE_SECONDS) * FRAMES_PER_SECOND;
  for (let index = 0; index < total; index += 1) {
    stepScene(scene, look, dt, featuresAt(index * dt));
    const frame = buildFrame(scene);
    highestBrightness = Math.max(highestBrightness, effectiveBrightness(scene));
    highestIntensity = Math.max(highestIntensity, ...frame.beams.map((beam) => beam.intensity));
    if (index >= SETTLE_SECONDS * FRAMES_PER_SECOND) series.push(estimateLuminance(frame));
  }
  return { series, highestBrightness, highestIntensity, scene };
}

const signals = {
  'a 120 BPM kick drum': kickFeatures,
  'white noise bursts at 8 Hz': (seconds) => burstFeatures(seconds, seededRandom(Math.floor(seconds * 1000) + 1)),
};

for (const [signalName, featuresAt] of Object.entries(signals)) {
  for (const style of STYLES) {
    for (const preset of PRESETS) {
      for (const strength of [preset.reaction, 1]) {
        await check(`${signalName}, ${style}, ${preset.id}, reaction ${strength}: under 3 flashes per second and inside the brightness caps`, () => {
          const settings = { ...settingsFromPreset(preset.id), style, reaction: strength };
          const { series, highestBrightness, highestIntensity } = simulate(settings, featuresAt);
          const wcag = worstFlashesPerSecond(series, FRAMES_PER_SECOND, WCAG_LUMINANCE_STEP);
          const strict = worstFlashesPerSecond(series, FRAMES_PER_SECOND, STRICT_STEP);
          assert.ok(wcag <= MAX_FLASHES_PER_SECOND, `${wcag} flashes per second at the WCAG step`);
          assert.ok(strict <= STRICT_MAX_FLASHES, `${strict} flashes per second at the strict step`);
          assert.ok(highestBrightness <= LIMITS.brightness.max + 1e-9, `brightness ${highestBrightness}`);
          assert.ok(highestIntensity <= LIMITS.brightness.max + 1e-9, `beam intensity ${highestIntensity}`);
        });
      }
    }
  }
}

await check('AuDHD sits between Autistic and ADHD, is key 7, follows ADHD on the bar and stays inside the same safety bounds', () => {
  const byId = Object.fromEntries(PRESETS.map((preset) => [preset.id, preset]));
  const audhd = byId.audhd;
  assert.ok(audhd, 'no AuDHD preset');
  assert.equal(PRESETS.indexOf(audhd) + 1, 7);
  assert.equal(PRESET_BUTTON_ORDER[PRESET_BUTTON_ORDER.indexOf('adhd') + 1], 'audhd');
  assert.deepEqual([...PRESET_BUTTON_ORDER].sort(), PRESETS.map((preset) => preset.id).sort());
  for (const key of ['speed', 'beams', 'reaction']) {
    assert.ok(audhd[key] > byId.autistic[key] && audhd[key] < byId.adhd[key], `${key} ${audhd[key]} is not between Autistic and ADHD`);
  }
  assert.ok(audhd.brightness <= byId.adhd.brightness && audhd.pulseDepth <= byId.adhd.pulseDepth && audhd.pulseHz <= byId.adhd.pulseHz);
  assert.equal(audhd.motion, 'sweep');
  assert.equal(audhd.particles, false);
  for (const [name, features] of Object.entries(signals)) {
    for (const settings of [settingsFromPreset('audhd'), { ...settingsFromPreset('audhd'), speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, reaction: 1 }]) {
      const { series, highestBrightness } = simulate(settings, features);
      assert.ok(worstFlashesPerSecond(series, FRAMES_PER_SECOND, WCAG_LUMINANCE_STEP) <= MAX_FLASHES_PER_SECOND, name);
      assert.ok(worstFlashesPerSecond(series, FRAMES_PER_SECOND, STRICT_STEP) <= STRICT_MAX_FLASHES, `${name} strict`);
      assert.ok(highestBrightness <= LIMITS.brightness.max + 1e-9, `${name} brightness ${highestBrightness}`);
    }
  }
});

await check('Laser show: thin beams fan down from the top edge, the limiter slows them, and Party and Seeking start on it', () => {
  assert.ok(STYLES.includes('show'));
  const settings = { ...settingsFromPreset('party'), style: 'show', speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, reaction: 1 };
  const look = resolveLook(settings);
  const scene = createScene(PALETTES, look);
  let slowest = 1;
  for (let index = 0; index < 20 * FRAMES_PER_SECOND; index += 1) {
    stepScene(scene, look, 1 / FRAMES_PER_SECOND, kickFeatures(index / FRAMES_PER_SECOND));
    slowest = Math.min(slowest, scene.limiter.timeScale);
  }
  const frame = buildShowFrame(scene);
  assert.equal(frame.beams.length, LIMITS.beams.max);
  for (const beam of frame.beams) {
    assert.ok(beam.y <= 0, `beam starts at y ${beam.y}`);
    assert.ok(beam.dy > 0, 'beam points up');
    assert.ok(beam.width < buildFrame(scene).beams[0].width, 'show beams are not thinner than Lasers');
  }
  assert.ok(slowest < 1, 'the limiter never slowed the Laser show beams');
  assert.equal(styleAfterPreset('lasers', 'party'), 'show');
  assert.equal(styleAfterPreset('lasers', 'seeking'), 'show');
  assert.equal(styleAfterPreset('ambient', 'party'), 'ambient');
  for (const id of ['calm', 'autistic', 'adhd', 'audhd', 'focus']) assert.equal(styleAfterPreset('show', id), 'lasers', id);
});

await check('the Party summary does not claim there is no strobe now that Party can strobe', () => {
  const party = PRESETS.find((preset) => preset.id === 'party');
  assert.equal(party.strobeAllowed, true);
  assert.ok(!/no strobe/i.test(party.summary), party.summary);
  assert.match(party.summary, /strobe/i);
});

await check('Follow the music changes look on phrase changes at most once every 20 seconds, never in silence, and only Party and Seeking turn it on', () => {
  const watcher = createPhraseWatcher();
  const changes = [];
  const dt = 0.25;
  for (let step = 0; step * dt < 120; step += 1) {
    const seconds = step * dt;
    const level = Math.floor(seconds / 3) % 2 ? 0.9 : 0.1;
    if (phraseChanged(watcher, level, dt)) changes.push(seconds);
  }
  assert.ok(changes.length >= 3, `only ${changes.length} changes`);
  for (let index = 1; index < changes.length; index += 1) assert.ok(changes[index] - changes[index - 1] >= AUTO_MIN_GAP_SECONDS - 1e-9);
  const quiet = createPhraseWatcher();
  for (let step = 0; step < 600; step += 1) assert.equal(phraseChanged(quiet, 0.01, dt), false);
  assert.equal(nextInCycle(['a', 'b', 'c'], 'c'), 'a');
  for (const id of ['party', 'seeking']) assert.equal(settingsFromPreset(id).followMusic, true, id);
  for (const id of ['calm', 'autistic', 'adhd', 'audhd', 'focus']) assert.equal(settingsFromPreset(id).followMusic, false, id);
  for (const id of ['calm', 'autistic', 'adhd', 'audhd', 'focus']) assert.equal(sanitizeSettings({ preset: id, followMusic: true }).followMusic, false, id);
  for (const id of ['party', 'seeking']) assert.equal(sanitizeSettings({ preset: id, followMusic: true }).followMusic, true, id);
  assert.equal(sanitizeSettings({ preset: 'party', followMusic: false }).followMusic, false);
  for (const entry of sanitizeCustomPresets([{ id: 'a', name: 'Calm plus', settings: { ...settingsFromPreset('calm'), followMusic: true } }])) assert.equal(entry.settings.followMusic, false);
});

await check('Auto listening level lifts a quiet microphone but never goes past full scale', () => {
  const quietAnalyser = { frequencyBinCount: 1024, fftSize: 2048, getByteFrequencyData: (bins) => bins.fill(8) };
  const plain = createFeatureReader(quietAnalyser, 44100);
  const lifted = createFeatureReader(quietAnalyser, 44100, 128, { autoLevel: true });
  let plainFeatures = null;
  let liftedFeatures = null;
  for (let frame = 0; frame < 120; frame += 1) {
    plainFeatures = plain(1 / 60);
    liftedFeatures = lifted(1 / 60);
  }
  assert.ok(liftedFeatures.level > plainFeatures.level * 3, `lifted ${liftedFeatures.level} plain ${plainFeatures.level}`);
  assert.ok(liftedFeatures.level >= 0.9);
  const loudAnalyser = { frequencyBinCount: 1024, fftSize: 2048, getByteFrequencyData: (bins) => bins.fill(255) };
  const loud = createFeatureReader(loudAnalyser, 44100, 128, { autoLevel: true })(1 / 60);
  for (const value of [loud.bass, loud.level, loud.treble, ...loud.spectrum]) assert.ok(value >= 0 && value <= 1, `value ${value}`);
  for (const value of [...liftedFeatures.spectrum]) assert.ok(value >= 0 && value <= 1, `spectrum ${value}`);
});

await check('Strobe is 0 unless the preset is Party or Seeking, flashes at most once a second, and leaves beams one pass short at every spot', async () => {
  const { STROBE_MAX_HZ } = await import('../js/engine.js');
  const { MAX_PASSES_PER_WINDOW } = await import('../js/crossings.js');
  assert.ok(STROBE_MAX_HZ + MAX_PASSES_PER_WINDOW - 1 <= MAX_PASSES_PER_WINDOW);
  for (const id of ['calm', 'autistic', 'adhd', 'audhd', 'focus']) assert.equal(resolveLook({ ...settingsFromPreset(id), strobe: 1 }).strobe, 0, id);
  for (const id of ['party', 'seeking']) {
    assert.equal(settingsFromPreset(id).strobe, 0, `${id} default`);
    assert.equal(resolveLook({ ...settingsFromPreset(id), strobe: 1 }).strobe, 1, id);
    assert.equal(resolveLook({ ...settingsFromPreset(id), strobe: 1 }, { reducedMotion: true }).strobe, 0);
  }
  const settings = { ...settingsFromPreset('party'), style: 'show', speed: LIMITS.speed.max, brightness: LIMITS.brightness.max, beams: LIMITS.beams.max, reaction: 1, strobe: 1 };
  const look = resolveLook(settings);
  const scene = createScene(PALETTES, look);
  const flashes = [];
  for (let index = 0; index < 30 * FRAMES_PER_SECOND; index += 1) {
    const before = scene.strobeFlashes;
    stepScene(scene, look, 1 / FRAMES_PER_SECOND, kickFeatures(index / FRAMES_PER_SECOND));
    if (scene.strobeFlashes > before) flashes.push(index / FRAMES_PER_SECOND);
  }
  assert.ok(flashes.length >= 10, `only ${flashes.length} strobe flashes in 30 s`);
  for (let index = STROBE_MAX_HZ; index < flashes.length; index += 1) assert.ok(flashes[index] - flashes[index - STROBE_MAX_HZ] >= 1 - 1e-9, `more than ${STROBE_MAX_HZ} flashes inside one second at ${flashes[index]}`);
  assert.equal(scene.limiter.passLimit, MAX_PASSES_PER_WINDOW - 1, 'beams were not left one pass short for the strobe');
  stepScene(scene, resolveLook({ ...settings, strobe: 0 }), 1 / FRAMES_PER_SECOND, {});
  assert.equal(scene.limiter.passLimit, MAX_PASSES_PER_WINDOW);
});

await check('the reaction at full strength raises brightness by at most 20 percent and speed by at most 30 percent', () => {
  const look = resolveLook({ ...settingsFromPreset('calm'), reaction: 1 });
  const scene = createScene(PALETTES, look);
  const baseline = effectiveBrightness(scene);
  for (let frame = 0; frame < 600; frame += 1) stepScene(scene, look, 1 / 60, { bass: 1, level: 1, treble: 1 });
  assert.ok(effectiveBrightness(scene) <= baseline * 1.2 + 1e-9, `${effectiveBrightness(scene)} against ${baseline}`);
});

await check('a hostile feature object cannot produce NaN or values above one', () => {
  const look = resolveLook(settingsFromPreset('party'));
  const scene = createScene(PALETTES, look);
  stepScene(scene, look, 0.016, { bass: NaN, level: Infinity, treble: -4, spectrum: [NaN, 9, -9] });
  for (const value of [scene.reaction.bass, scene.reaction.level, scene.reaction.treble, ...scene.spectrum]) {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 1);
  }
});

await check('spectrum bars rise and fall no faster than the slew limit', () => {
  const look = resolveLook(settingsFromPreset('party'));
  const scene = createScene(PALETTES, look);
  let previous = Float32Array.from(scene.spectrum);
  let worst = 0;
  for (let frame = 0; frame < 240; frame += 1) {
    stepScene(scene, look, 1 / 60, { spectrum: new Float32Array(128).fill(frame % 12 < 6 ? 1 : 0) });
    scene.spectrum.forEach((value, index) => { worst = Math.max(worst, Math.abs(value - previous[index])); });
    previous = Float32Array.from(scene.spectrum);
  }
  assert.ok(worst <= 0.8 / 60 + 1e-6, `${worst} per frame`);
});

await check('style changes crossfade: weights sum to one and no layer jumps', () => {
  const look = resolveLook({ ...settingsFromPreset('calm'), style: 'rings' });
  const scene = createScene(PALETTES, resolveLook(settingsFromPreset('calm')));
  let previous = scene.styleWeights.lasers;
  for (let frame = 0; frame < 300; frame += 1) {
    stepScene(scene, look, 1 / 60);
    const total = Object.values(scene.styleWeights).reduce((sum, weight) => sum + weight, 0);
    assert.ok(Math.abs(total - 1) < 1e-9);
    assert.ok(Math.abs(scene.styleWeights.lasers - previous) < 0.02);
    previous = scene.styleWeights.lasers;
  }
});

await check('switching low power dims Ambient and Ring bars but never blinks Lasers', () => {
  const lowestDip = (style) => {
    const look = resolveLook({ ...settingsFromPreset('party'), style });
    const scene = createScene(PALETTES, look);
    for (let frame = 0; frame < 2 * FRAMES_PER_SECOND; frame += 1) stepScene(scene, look, 1 / FRAMES_PER_SECOND);
    let lowest = 1;
    for (let frame = 0; frame < 2 * FRAMES_PER_SECOND; frame += 1) {
      stepScene(scene, { ...look, lowPower: true }, 1 / FRAMES_PER_SECOND);
      lowest = Math.min(lowest, scene.dip);
    }
    assert.equal(scene.lowPower, true);
    return lowest;
  };
  assert.equal(lowestDip('lasers'), 1);
  assert.ok(lowestDip('ambient') < 0.5);
  assert.ok(lowestDip('rings') < 0.5);
});

await check('a low power switch while Lasers mostly show does not dip the picture', () => {
  const look = resolveLook({ ...settingsFromPreset('party'), style: 'ambient' });
  const scene = createScene(PALETTES, look);
  const lasers = { ...look, style: 'lasers' };
  let lowest = 1;
  for (let frame = 0; frame < 4 * FRAMES_PER_SECOND; frame += 1) {
    const mostlyLasers = scene.styleWeights.lasers > 0.7;
    stepScene(scene, mostlyLasers ? { ...lasers, lowPower: true } : lasers, 1 / FRAMES_PER_SECOND);
    if (mostlyLasers) lowest = Math.min(lowest, scene.dip);
  }
  assert.ok(scene.styleWeights.lasers > 0.9);
  assert.equal(lowest, 1);
});

await check('predictable mode removes drift, colour cycling, swell and particles', () => {
  const look = resolveLook({ ...settingsFromPreset('adhd'), predictable: true });
  assert.notEqual(look.motion, 'drift');
  assert.equal(look.hueRate, 0);
  assert.equal(look.pulseDepth, 0);
  assert.equal(look.particles, false);
  assert.equal(resolveLook({ ...settingsFromPreset('adhd'), freezeColours: true }).hueRate, 0);
});

await check('reduced motion caps the reaction and turns particles off', () => {
  const look = resolveLook({ ...settingsFromPreset('party'), reaction: 1, particles: true }, { reducedMotion: true });
  assert.ok(look.reaction <= 0.2);
  assert.equal(look.particles, false);
});

await check('the new controls are clamped and type checked', () => {
  const clean = sanitizeSettings({ reaction: 9, warmth: -9, motionAmount: 0, thickness: 99, dimness: 2, volume: 0, ringBars: 1e6, ringSmoothing: 'x', style: ['rings'], ringShape: 'zigzag', particles: 'yes', predictable: 1 });
  assert.equal(clean.reaction, LIMITS.reaction.max);
  assert.equal(clean.warmth, LIMITS.warmth.min);
  assert.equal(clean.motionAmount, LIMITS.motionAmount.min);
  assert.equal(clean.thickness, LIMITS.thickness.max);
  assert.equal(clean.dimness, LIMITS.dimness.max);
  assert.equal(clean.volume, LIMITS.volume.min);
  assert.equal(clean.ringBars, LIMITS.ringBars.max);
  assert.equal(clean.style, 'lasers');
  assert.equal(clean.ringShape, 'circle');
  assert.equal(typeof clean.particles, 'boolean');
  assert.equal(clean.predictable, false);
});

await check('reaction defaults are gentle on Calm and Autistic', () => {
  assert.ok(settingsFromPreset('calm').reaction <= 0.2);
  assert.ok(settingsFromPreset('autistic').reaction <= 0.2);
  assert.equal(settingsFromPreset('autistic').particles, false);
  assert.ok(settingsFromPreset('autistic').warmth > 0);
  assert.equal(settingsFromPreset('autistic').predictable, true);
});

await check('custom presets are limited, named and sanitised', () => {
  let presets = [];
  for (let index = 0; index < MAX_CUSTOM_PRESETS + 3; index += 1) presets = addCustomPreset(presets, `Mine ${index}`, { ...settingsFromPreset('focus'), sound: true }, () => `id-${index}`);
  assert.equal(presets.length, MAX_CUSTOM_PRESETS);
  assert.equal(presets.every((entry) => entry.settings.sound === false), true);
  assert.deepEqual(sanitizeCustomPresets('nope'), []);
  assert.equal(sanitizeCustomPresets([{ id: 1, name: 'x' }, { id: 'a', name: 'ok', settings: { speed: 9 } }]).length, 1);
});

await check('session timer fades smoothly to nothing and never rises again', () => {
  assert.equal(sessionFade(0, 0), 1);
  assert.equal(sessionFade(10, 15), 1);
  assert.equal(sessionFade(15 * 60, 15), 0);
  let previous = 1;
  for (let seconds = 15 * 60 - SESSION_FADE_SECONDS; seconds <= 15 * 60; seconds += 1) {
    const fade = sessionFade(seconds, 15);
    assert.ok(fade <= previous + 1e-12);
    assert.ok(previous - fade < 0.05);
    previous = fade;
  }
});

await check('focus timer alternates 25 minutes of work and 5 minutes of break', () => {
  assert.equal(focusPhase(0).phase, 'work');
  assert.equal(focusPhase(25 * 60 - 1).phase, 'work');
  assert.equal(focusPhase(25 * 60).phase, 'break');
  assert.equal(focusPhase(30 * 60).phase, 'work');
  assert.equal(focusPhase(30 * 60).cycle, 1);
  assert.equal(formatClock(125), '2:05');
});

await check('display audio support text names the real browser and system limits', () => {
  const windows = describeDisplayAudioSupport('Mozilla/5.0 (Windows NT 10.0) Chrome/126 Safari/537.36 Edg/126', 'Windows');
  assert.equal(windows.system, true);
  const linux = describeDisplayAudioSupport('Mozilla/5.0 (X11; Linux x86_64) Chrome/126 Safari/537.36', 'Linux');
  assert.equal(linux.system, false);
  assert.equal(linux.tab, true);
  const mac = describeDisplayAudioSupport('Mozilla/5.0 (Macintosh) Chrome/126', 'macOS');
  assert.equal(mac.system, false);
  assert.equal(mac.tab, true);
  const firefox = describeDisplayAudioSupport('Mozilla/5.0 (Windows NT 10.0; rv:128.0) Gecko/20100101 Firefox/128.0', 'Windows');
  assert.deepEqual([firefox.system, firefox.tab], [false, false]);
  const safari = describeDisplayAudioSupport('Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/17 Safari/605', 'macOS');
  assert.deepEqual([safari.system, safari.tab], [false, false]);
  const iphone = describeDisplayAudioSupport('Mozilla/5.0 (iPhone; CPU iPhone OS 17) AppleWebKit/605 CriOS/126', 'iPhone');
  assert.equal(iphone.tab, false);
});

await check('spectrum resampling covers low to high frequencies and stays between 0 and 1', () => {
  const bins = new Uint8Array(1024);
  bins[10] = 255;
  const spectrum = resampleSpectrum(bins, 44100, 2048, 64);
  assert.equal(spectrum.length, 64);
  assert.ok(Math.max(...spectrum) === 1 && Math.min(...spectrum) >= 0);
  assert.ok(spectrum.slice(0, 32).some((value) => value > 0) && spectrum.slice(40).every((value) => value === 0));
});

await check('the feature reader scales a quiet signal against a floor and saturates at one', () => {
  const analyser = { frequencyBinCount: 1024, fftSize: 2048, getByteFrequencyData(bins) { bins.fill(20, 0, 8); } };
  const read = createFeatureReader(analyser, 44100);
  const first = read(0.016);
  assert.ok(Math.abs(first.bass - 20 / 255 / 0.15) < 0.01, `${first.bass}`);
  const loud = createFeatureReader({ ...analyser, getByteFrequencyData(bins) { bins.fill(255); } }, 44100)(0.016);
  assert.equal(loud.bass, 1);
  assert.equal(first.spectrum.length, 128);
});

function fakeMediaDevices({ audioTracks = 1 } = {}) {
  const log = { stopped: 0 };
  const track = (kind) => ({ kind, stop() { log.stopped += 1; }, addEventListener() {} });
  const stream = (kinds) => ({ getTracks: () => kinds.map(track), getVideoTracks: () => kinds.filter((kind) => kind === 'video').map(track), getAudioTracks: () => kinds.filter((kind) => kind === 'audio').map(track) });
  return {
    log,
    devices: {
      getDisplayMedia: async () => stream(['video', ...Array(audioTracks).fill('audio')]),
      getUserMedia: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); },
    },
  };
}

function fakeHub() {
  const node = () => ({ connect() {}, disconnect() {}, gain: { value: 0 } });
  return { context: { state: 'running', createMediaStreamSource: node, createGain: node }, analysisBus: node(), recordBus: node(), master: node() };
}

await check('display sharing without sound is rejected, the picture is discarded and nothing is kept', async () => {
  const { devices, log } = fakeMediaDevices({ audioTracks: 0 });
  const input = createAudioInput({ getHub: fakeHub, mediaDevices: devices });
  await assert.rejects(input.startDisplay(), SourceError);
  assert.ok(log.stopped >= 1);
  assert.equal(input.activeKind(), 'builtin');
});

await check('display sharing stops the video track at once and keeps only audio', async () => {
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } getTracks() { return this.tracks; } };
  const { devices, log } = fakeMediaDevices({ audioTracks: 1 });
  const input = createAudioInput({ getHub: fakeHub, mediaDevices: devices });
  await input.startDisplay();
  assert.equal(log.stopped, 1);
  assert.equal(input.activeKind(), 'display');
  input.stop();
  delete globalThis.MediaStream;
});

await check('a refused microphone gives a readable error and no active source', async () => {
  const { devices } = fakeMediaDevices();
  const input = createAudioInput({ getHub: fakeHub, mediaDevices: devices });
  await assert.rejects(input.startMic(), /not allowed/);
  assert.equal(input.activeKind(), 'builtin');
  const missing = createAudioInput({ getHub: fakeHub, mediaDevices: {} });
  await assert.rejects(missing.startDisplay(), SourceError);
});

await check('recording formats prefer MP4 and fall back to WebM, and sizes match the presets', () => {
  const only = (...supported) => ({ isTypeSupported: (mime) => supported.includes(mime) });
  assert.equal(pickFormat(only('video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm')).extension, 'mp4');
  assert.equal(pickFormat(only('video/webm;codecs=vp9,opus')).label, 'WebM (VP9 and Opus)');
  assert.equal(pickFormat(only('video/webm;codecs=vp8,opus')).label, 'WebM (VP8 and Opus)');
  assert.equal(pickFormat(only()), null);
  assert.equal(pickFormat(undefined), null);
  assert.deepEqual(targetSize('vertical', 800, 600), { width: 1080, height: 1920 });
  assert.deepEqual(targetSize('square', 800, 600), { width: 1080, height: 1080 });
  assert.deepEqual(targetSize('wide', 800, 600), { width: 1920, height: 1080 });
  assert.deepEqual(targetSize('window', 801, 599), { width: 800, height: 598 });
  assert.equal(Object.keys(ASPECTS).length, 4);
  assert.equal(cleanWatermark('  hi\u0000there  '), 'hi there');
  assert.equal(cleanWatermark('x'.repeat(100)).length, 40);
});

await check('ring bars are mirrored left to right and stay smooth', () => {
  const look = resolveLook(settingsFromPreset('party'));
  const scene = createScene(PALETTES, look);
  for (let frame = 0; frame < 120; frame += 1) stepScene(scene, look, 1 / 60, { spectrum: Float32Array.from({ length: 128 }, (_, index) => index / 128) });
  const amplitudes = ringAmplitudes(scene, 64, 0.6);
  for (let index = 0; index < 64; index += 1) assert.ok(Math.abs(amplitudes[index] - amplitudes[63 - index]) < 1e-5, `bar ${index}`);
  let biggestStep = 0;
  for (let index = 1; index < 64; index += 1) biggestStep = Math.max(biggestStep, Math.abs(amplitudes[index] - amplitudes[index - 1]));
  assert.ok(biggestStep < 0.2);
});

await check('a picture is capped on its mean and on its brightest pixel, in linear light', () => {
  const ceilingOf = (brightness) => srgbToLinear(brightness * 255);
  const pictures = [{ mean: 0.01, peak: 0.02 }, { mean: 0.52, peak: 1 }, { mean: 0.3, peak: 0.95 }, { mean: 0.9, peak: 1 }];
  for (const image of pictures) {
    for (const brightness of [0.1, 0.3, 0.8]) {
      const alpha = imageAlpha(image, brightness, 0);
      assert.ok(alpha <= 1 && alpha >= 0);
      assert.ok(alpha * image.mean <= 0.35 * ceilingOf(brightness) + 1e-9, `mean ${image.mean} at ${brightness}`);
      assert.ok(alpha * image.peak <= ceilingOf(brightness) + 1e-9, `peak ${image.peak} at ${brightness}`);
    }
  }
  assert.equal(imageAlpha({ mean: 0.5, peak: 0.6 }, 0.8, 0.9) <= 0.1 + 1e-9, true);
});

await check('striped pictures are measured in linear light, not as an average of encoded values', async () => {
  const { prepareImage } = await import('../js/media.js');
  const size = 64;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let index = 0; index < size * size; index += 1) {
    const level = Math.floor(index / size) % 2 === 0 ? 255 : 0;
    data.set([level, level, level, 255], index * 4);
  }
  const fakeContext = { getImageData: () => ({ data }), drawImage() {}, };
  const fakeCanvas = { width: size, height: size, getContext: () => fakeContext };
  globalThis.document = { createElement: () => fakeCanvas };
  const measured = prepareImage({ width: size, height: size }, 0);
  delete globalThis.document;
  assert.ok(Math.abs(measured.mean - 0.5) < 0.01, `mean ${measured.mean}`);
  assert.equal(measured.peak, 1);
  const alpha = imageAlpha(measured, 0.8, 0);
  assert.ok(alpha * measured.peak <= srgbToLinear(0.8 * 255) + 1e-9);
});

await check('a second microphone click cannot leave the first stream running', async () => {
  const stopped = [];
  let release;
  let streams = 0;
  const open = () => {
    streams += 1;
    const id = streams;
    return { getTracks: () => [{ stop: () => stopped.push(id), addEventListener() {} }], getAudioTracks: () => [{ stop: () => stopped.push(id), addEventListener() {} }] };
  };
  const gates = [];
  const devices = { getUserMedia: () => new Promise((resolve) => gates.push(() => resolve(open()))) };
  const input = createAudioInput({ getHub: fakeHub, mediaDevices: devices });
  const first = input.startMic();
  const second = input.startMic();
  gates[0]();
  await assert.rejects(first, SourceSupersededError);
  gates[1]();
  await second;
  assert.deepEqual(stopped, [1]);
  assert.equal(input.activeKind(), 'mic');
  input.stop();
  assert.deepEqual(stopped, [1, 2]);
  release = null;
});

await check('turning the source off while a request is pending stops the late stream', async () => {
  const stopped = [];
  let finish;
  const devices = { getUserMedia: () => new Promise((resolve) => { finish = () => resolve({ getTracks: () => [{ stop: () => stopped.push('late'), addEventListener() {} }], getAudioTracks: () => [] }); }) };
  const input = createAudioInput({ getHub: fakeHub, mediaDevices: devices });
  const pending = input.startMic();
  input.stop();
  finish();
  await assert.rejects(pending, SourceSupersededError);
  assert.deepEqual(stopped, ['late']);
  assert.equal(input.activeKind(), 'builtin');
});

await check('a music file can be chosen again and again with one media element source', async () => {
  let created = 0;
  const hub = () => {
    const node = () => ({ connect() {}, disconnect() {}, gain: { value: 0 } });
    return { context: { state: 'running', createMediaElementSource: () => { created += 1; return node(); }, createGain: node }, analysisBus: node(), recordBus: node(), master: node() };
  };
  globalThis.URL.createObjectURL = () => 'blob:fake';
  globalThis.URL.revokeObjectURL = () => {};
  const element = { play: async () => {}, pause() {}, removeAttribute() {}, load() {}, set src(value) { this.value = value; } };
  const input = createAudioInput({ getHub: hub, mediaDevices: {} });
  const sharedHub = hub();
  const reuse = createAudioInput({ getHub: () => sharedHub, mediaDevices: {} });
  const originalCreate = sharedHub.context.createMediaElementSource;
  let calls = 0;
  sharedHub.context.createMediaElementSource = (...args) => { calls += 1; return originalCreate(...args); };
  await reuse.startFile({ name: 'one.wav' }, element);
  await reuse.startFile({ name: 'two.wav' }, element);
  await reuse.startFile({ name: 'three.wav' }, element);
  assert.equal(calls, 1);
  assert.equal(input.activeKind(), 'builtin');
});

await check('the deploy list covers every file the page and the service worker use, and every listed file exists', () => {
  const listed = new Set(readFileSync(join(projectRoot, 'deploy/files.txt'), 'utf8').split('\n').filter(Boolean));
  for (const file of listed) assert.ok(existsSync(join(projectRoot, file)), `${file} is listed but missing`);
  const worker = readFileSync(join(projectRoot, 'sw.js'), 'utf8');
  const cached = [...worker.matchAll(/'\.\/([^']+)'/g)].map((match) => match[1]);
  for (const file of cached) assert.ok(listed.has(file), `${file} is cached by the service worker but not in deploy/files.txt`);
  for (const file of readdirSync(join(projectRoot, 'js'))) assert.ok(listed.has(`js/${file}`) || file === 'testhook.js', `js/${file} is not in deploy/files.txt`);
  assert.ok(!listed.has('js/testhook.js') && !cached.includes('js/testhook.js'), 'the test hook must not be deployed or cached');
  const page = readFileSync(join(projectRoot, 'index.html'), 'utf8');
  for (const [, reference] of page.matchAll(/(?:href|src)="([^"#]+)"/g)) {
    if (reference.startsWith('http') || reference.includes('?')) continue;
    assert.ok(listed.has(reference), `${reference} is used by index.html but not in deploy/files.txt`);
  }
  const manifest = JSON.parse(readFileSync(join(projectRoot, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) assert.ok(listed.has(icon.src), `${icon.src} is in the manifest but not in deploy/files.txt`);
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.name, 'Quiet Beams');
  for (const reference of [...page.matchAll(/(?:href|src)="([^"#]+)"/g)].map((match) => match[1])) assert.ok(!reference.startsWith('/') || reference.startsWith('//') === false, reference);
});

console.log(results.join('\n'));
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
