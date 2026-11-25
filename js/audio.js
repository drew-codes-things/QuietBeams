const MAX_LEVEL = 0.12;
const FADE_SECONDS = 1.5;
const PAD_FREQUENCIES = Object.freeze([110, 164.81, 220.4]);
const NOISE_SECONDS = 4;
const BROWN_STEP = 0.02;
const BROWN_GAIN = 3.5;

function buildBrownNoise(context) {
  const length = context.sampleRate * NOISE_SECONDS;
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let last = 0;
  for (let index = 0; index < length; index += 1) {
    const white = Math.random() * 2 - 1;
    last = (last + BROWN_STEP * white) / (1 + BROWN_STEP);
    samples[index] = last * BROWN_GAIN;
  }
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
    const stopAt = context.currentTime + FADE_SECONDS;
    gain.gain.cancelScheduledValues(context.currentTime);
    gain.gain.setValueAtTime(gain.gain.value, context.currentTime);
    gain.gain.linearRampToValueAtTime(0, stopAt);
    sources.forEach((source) => source.stop(stopAt + 0.05));
    current = null;
  }

  function play(kind) {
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
    gain.gain.linearRampToValueAtTime(MAX_LEVEL, context.currentTime + FADE_SECONDS);
    current = { gain, sources };
    return true;
  }

  function stop() {
    fadeOutCurrent();
  }

  return { play, stop };
}
