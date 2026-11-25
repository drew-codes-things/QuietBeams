const MAX_LEVEL = 0.12;
const FADE_SECONDS = 1.5;
const FADE_TIME_CONSTANT = FADE_SECONDS / 5;
const STOP_DELAY_SECONDS = FADE_SECONDS * 1.5;
const SEAM_CROSSFADE_SECONDS = 0.5;
const BROWN_WARMUP_SAMPLES = 2000;
const PAD_FREQUENCIES = Object.freeze([110, 164.81, 220.4]);
const NOISE_SECONDS = 4;
const BROWN_STEP = 0.02;
const BROWN_GAIN = 3.5;

function brownSamples(count, random) {
  const samples = new Float32Array(count);
  let last = 0;
  for (let index = -BROWN_WARMUP_SAMPLES; index < count; index += 1) {
    last = (last + BROWN_STEP * (random() * 2 - 1)) / (1 + BROWN_STEP);
    if (index >= 0) samples[index] = last * BROWN_GAIN;
  }
  return samples;
}

export function buildSeamlessNoise(sampleRate, random = Math.random) {
  const length = Math.round(sampleRate * NOISE_SECONDS);
  const overlap = Math.round(sampleRate * SEAM_CROSSFADE_SECONDS);
  const raw = brownSamples(length + overlap, random);
  const loop = raw.slice(0, length);
  for (let index = 0; index < overlap; index += 1) {
    const angle = (Math.PI / 2) * (index / overlap);
    loop[index] = raw[index] * Math.sin(angle) + raw[length + index] * Math.cos(angle);
  }
  return loop;
}

function buildBrownNoise(context) {
  const samples = buildSeamlessNoise(context.sampleRate);
  const buffer = context.createBuffer(1, samples.length, context.sampleRate);
  buffer.copyToChannel(samples, 0);
  return buffer;
}

function buildPad(context, output) {
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 700;
  const swell = context.createGain();
  swell.gain.value = 0.7;
  const lfo = context.createOscillator();
  lfo.frequency.value = 0.07;
  const lfoDepth = context.createGain();
  lfoDepth.gain.value = 0.25;
  lfo.connect(lfoDepth).connect(swell.gain);
  const sources = PAD_FREQUENCIES.map((frequency, index) => {
    const oscillator = context.createOscillator();
    oscillator.type = index === 0 ? 'sine' : 'triangle';
    oscillator.frequency.value = frequency;
    oscillator.detune.value = (index - 1) * 4;
    oscillator.connect(filter);
    return oscillator;
  });
  filter.connect(swell).connect(output);
  return [lfo, ...sources];
}

function buildNoise(context, output) {
  const source = context.createBufferSource();
  source.buffer = buildBrownNoise(context);
  source.loop = true;
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 900;
  source.connect(filter).connect(output);
  return [source];
}

const BUILDERS = Object.freeze({ pad: buildPad, noise: buildNoise });

export function createAudio() {
  let context = null;
  let current = null;

  function fadeOutCurrent() {
    if (!current) return;
    const { gain, sources } = current;
    const now = context.currentTime;
    gain.gain.setTargetAtTime(0, now, FADE_TIME_CONSTANT);
    sources.forEach((source) => source.stop(now + STOP_DELAY_SECONDS));
    current = null;
  }

  function play(kind) {
    if (current && current.kind === kind) return true;
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) return false;
    context = context || new AudioContextClass();
    if (context.state === 'suspended') context.resume();
    fadeOutCurrent();
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(context.destination);
    const sources = BUILDERS[kind](context, gain);
    sources.forEach((source) => source.start());
    gain.gain.setTargetAtTime(MAX_LEVEL, context.currentTime, FADE_TIME_CONSTANT);
    current = { gain, sources, kind };
    return true;
  }

  function stop() {
    fadeOutCurrent();
  }

  return { play, stop };
}
