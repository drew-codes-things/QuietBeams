const BASS_RANGE_HZ = Object.freeze([20, 150]);
const TREBLE_RANGE_HZ = Object.freeze([4000, 12000]);
const LEVEL_RANGE_HZ = Object.freeze([20, 12000]);
const PEAK_FLOOR = 0.15;
const AUTO_LEVEL_PEAK_FLOOR = 0.02;
const PEAK_DECAY_SECONDS = 8;
const SPECTRUM_RANGE_HZ = Object.freeze([40, 9000]);
const BYTE_MAX = 255;

export const ZERO_FEATURES = Object.freeze({ bass: 0, level: 0, treble: 0, spectrum: new Float32Array(0) });

function bandMean(bins, sampleRate, fftSize, [lowHz, highHz]) {
  const binHz = sampleRate / fftSize;
  const first = Math.max(0, Math.floor(lowHz / binHz));
  const last = Math.min(bins.length - 1, Math.ceil(highHz / binHz));
  if (last < first) return 0;
  let total = 0;
  for (let index = first; index <= last; index += 1) total += bins[index];
  return total / (last - first + 1) / BYTE_MAX;
}

export function resampleSpectrum(bins, sampleRate, fftSize, count) {
  const binHz = sampleRate / fftSize;
  const logLow = Math.log(SPECTRUM_RANGE_HZ[0]);
  const logHigh = Math.log(SPECTRUM_RANGE_HZ[1]);
  const output = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const from = Math.exp(logLow + ((logHigh - logLow) * index) / count);
    const to = Math.exp(logLow + ((logHigh - logLow) * (index + 1)) / count);
    const first = Math.min(bins.length - 1, Math.floor(from / binHz));
    const last = Math.min(bins.length - 1, Math.max(first, Math.floor(to / binHz)));
    let peak = 0;
    for (let bin = first; bin <= last; bin += 1) peak = Math.max(peak, bins[bin]);
    output[index] = peak / BYTE_MAX;
  }
  return output;
}

function liftSpectrum(spectrum, gain) {
  const lift = Math.max(1, gain);
  for (let index = 0; index < spectrum.length; index += 1) spectrum[index] = Math.min(1, spectrum[index] * lift);
}

export function createFeatureReader(analyser, sampleRate, spectrumSize = 128, { autoLevel = false } = {}) {
  const bins = new Uint8Array(analyser.frequencyBinCount);
  const floor = autoLevel ? AUTO_LEVEL_PEAK_FLOOR : PEAK_FLOOR;
  const peaks = { bass: floor, level: floor, treble: floor };
  return function readFeatures(elapsedSeconds) {
    analyser.getByteFrequencyData(bins);
    const raw = {
      bass: bandMean(bins, sampleRate, analyser.fftSize, BASS_RANGE_HZ),
      level: bandMean(bins, sampleRate, analyser.fftSize, LEVEL_RANGE_HZ),
      treble: bandMean(bins, sampleRate, analyser.fftSize, TREBLE_RANGE_HZ),
    };
    const decay = Math.exp(-Math.max(0, elapsedSeconds) / PEAK_DECAY_SECONDS);
    const result = { spectrum: resampleSpectrum(bins, sampleRate, analyser.fftSize, spectrumSize) };
    for (const band of Object.keys(raw)) {
      peaks[band] = Math.max(floor, raw[band], peaks[band] * decay);
      result[band] = Math.min(1, raw[band] / peaks[band]);
    }
    if (autoLevel) liftSpectrum(result.spectrum, PEAK_FLOOR / peaks.level);
    return result;
  };
}

export function describeDisplayAudioSupport(userAgent = '', platform = '') {
  const agent = userAgent.toLowerCase();
  const system = `${platform} ${agent}`.toLowerCase();
  const chromium = /(chrome|chromium|edg\/|crios)/.test(agent) && !/(opr\/|opera)/.test(agent);
  const windows = system.includes('win');
  const chromeOs = system.includes('cros');
  const mac = system.includes('mac');
  const linux = system.includes('linux') && !system.includes('android');
  const android = system.includes('android');
  const iphone = /(iphone|ipad|ipod)/.test(agent);
  if (!chromium) return { system: false, tab: false, text: 'This browser cannot share computer or tab sound. Use the microphone or a music file, or open this page in Chrome or Edge.' };
  if (windows || chromeOs) return { system: true, tab: true, text: 'Chrome and Edge on this system can share all computer sound, or the sound of one tab. Pick "Entire screen" and tick "Share system audio", or pick a tab and tick "Share tab audio".' };
  if (mac || linux) return { system: false, tab: true, text: 'Chrome and Edge on this system share the sound of one tab only. Pick a tab and tick "Share tab audio". Whole-computer sound is not available here.' };
  if (android || iphone) return { system: false, tab: false, text: 'Phones and tablets cannot share computer or tab sound. Use the microphone or a music file.' };
  return { system: false, tab: true, text: 'Chrome and Edge can share the sound of one tab. Whole-computer sound works on Windows and ChromeOS only.' };
}
