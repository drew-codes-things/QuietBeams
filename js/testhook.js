import { relativeLuminance } from './engine.js';

const SAMPLE_WIDTH = 64;
const SAMPLE_HEIGHT = 36;
const WARMUP_SECONDS = 10;
const FAST_FORWARD_FPS = 30;
const CELL_COLUMNS = 128;
const CELL_ROWS = 72;
const WINDOW_WIDTH_SHARE = 341 / 1280;
const WINDOW_HEIGHT_SHARE = 256 / 720;
const WCAG_STEP = 0.1;
const STRICT_CELL_STEP = 0.05;

function meanLuminance(sampleContext, source) {
  sampleContext.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const { data } = sampleContext.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  let total = 0;
  for (let index = 0; index < data.length; index += 4) {
    total += relativeLuminance(data[index], data[index + 1], data[index + 2]);
  }
  return total / (data.length / 4);
}

export function installTestHook({ stage, advance, applySettings, setPaused, setLowPower, resetScene, recordCanvas, getAudioHub, getScene }) {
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
    fastForward(seconds) {
      const frames = Math.round(seconds * FAST_FORWARD_FPS);
      for (let index = 0; index < frames; index += 1) advance(1 / FAST_FORWARD_FPS);
    },
    run(seconds, framesPerSecond, featuresAt, changesAt) {
      const series = [];
      const total = Math.round(seconds * framesPerSecond);
      for (let index = 0; index < total; index += 1) {
        const change = changesAt ? changesAt(index / framesPerSecond) : null;
        if (change) applySettings(change);
        advance(1 / framesPerSecond, featuresAt ? featuresAt(index / framesPerSecond) : undefined);
        series.push(meanLuminance(sampleContext, stage));
      }
      return series;
    },
    setLowPower,
    async cellRun(seconds, framesPerSecond, featuresAt, changesAt, steps = [WCAG_STEP, STRICT_CELL_STEP], measureRecording = false) {
      const { analyseCells } = await import('../tests/cellflash.mjs');
      const cells = document.createElement('canvas');
      cells.width = CELL_COLUMNS;
      cells.height = CELL_ROWS;
      const cellContext = cells.getContext('2d', { willReadFrequently: true });
      cellContext.imageSmoothingQuality = 'high';
      const frames = [];
      const total = Math.round(seconds * framesPerSecond);
      for (let index = 0; index < total; index += 1) {
        const change = changesAt ? changesAt(index / framesPerSecond) : null;
        if (change) applySettings(change);
        advance(1 / framesPerSecond, featuresAt ? featuresAt(index / framesPerSecond) : undefined);
        cellContext.drawImage(measureRecording ? recordCanvas() : stage, 0, 0, CELL_COLUMNS, CELL_ROWS);
        const { data } = cellContext.getImageData(0, 0, CELL_COLUMNS, CELL_ROWS);
        const light = new Float32Array(CELL_COLUMNS * CELL_ROWS);
        for (let cell = 0; cell < light.length; cell += 1) light[cell] = relativeLuminance(data[cell * 4], data[cell * 4 + 1], data[cell * 4 + 2]);
        frames.push(light);
      }
      const windowColumns = Math.round(CELL_COLUMNS * WINDOW_WIDTH_SHARE);
      const windowRows = Math.round(CELL_ROWS * WINDOW_HEIGHT_SHARE);
      let peak = 0;
      for (const light of frames) for (const value of light) if (value > peak) peak = value;
      const reports = steps.map((step) => ({ step, ...analyseCells(frames, framesPerSecond, CELL_COLUMNS, CELL_ROWS, windowColumns, windowRows, step) }));
      return { peak, reports };
    },
    sampleRecording() {
      const canvas = recordCanvas();
      return canvas ? meanLuminance(sampleContext, canvas) : null;
    },
    audioHub: () => getAudioHub(),
    reaction: () => ({ ...getScene().reaction }),
  };
}
