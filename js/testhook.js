import { relativeLuminance } from './engine.js';

const SAMPLE_WIDTH = 64;
const SAMPLE_HEIGHT = 36;
const WARMUP_SECONDS = 10;

function meanLuminance(sampleContext, source) {
  sampleContext.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const { data } = sampleContext.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  let total = 0;
  for (let index = 0; index < data.length; index += 4) {
    total += relativeLuminance(data[index], data[index + 1], data[index + 2]);
  }
  return total / (data.length / 4);
}

export function installTestHook({ stage, advance, applySettings, setPaused, resetScene, recordCanvas, getAudioHub, getScene }) {
  const sample = document.createElement('canvas');
  sample.width = SAMPLE_WIDTH;
  sample.height = SAMPLE_HEIGHT;
  const sampleContext = sample.getContext('2d', { willReadFrequently: true });

  globalThis.quietBeamsTest = {
    prepare(rawSettings) {
      setPaused(true);
      applySettings(rawSettings);
      resetScene();
      const frames = Math.round(WARMUP_SECONDS * 30);
      for (let index = 0; index < frames; index += 1) advance(1 / 30);
    },
    run(seconds, framesPerSecond, featuresAt) {
      const series = [];
      const total = Math.round(seconds * framesPerSecond);
      for (let index = 0; index < total; index += 1) {
        advance(1 / framesPerSecond, featuresAt ? featuresAt(index / framesPerSecond) : undefined);
        series.push(meanLuminance(sampleContext, stage));
      }
      return series;
    },
    sampleRecording() {
      const canvas = recordCanvas();
      return canvas ? meanLuminance(sampleContext, canvas) : null;
    },
    audioHub: () => getAudioHub(),
    reaction: () => ({ ...getScene().reaction }),
  };
}
