import { findSwings, worstFlashesPerSecond } from './flashcounter.mjs';

export const FLASH_LIMIT = 3;

function cellSeries(frames, cell, series) {
  for (let index = 0; index < frames.length; index += 1) series[index] = frames[index][cell];
  return series;
}

function swingFramesPerCell(frames, cellCount, minimumStep) {
  const swings = [];
  const series = new Float32Array(frames.length);
  for (let cell = 0; cell < cellCount; cell += 1) swings.push(findSwings(cellSeries(frames, cell, series), 1, minimumStep));
  return swings;
}

function flashesInWindow(swingFrames, startFrame, windowFrames) {
  let inside = 0;
  for (const frame of swingFrames) {
    if (frame >= startFrame + windowFrames) break;
    if (frame >= startFrame) inside += 1;
  }
  return Math.ceil(inside / 2);
}

function windowShares(counts, columns, rows, windowColumns, windowRows) {
  const sums = new Int32Array((columns + 1) * (rows + 1));
  const sumsAtLimit = new Int32Array((columns + 1) * (rows + 1));
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const count = counts[row * columns + column];
      const here = (row + 1) * (columns + 1) + column + 1;
      const above = row * (columns + 1) + column + 1;
      const left = (row + 1) * (columns + 1) + column;
      const diagonal = row * (columns + 1) + column;
      sums[here] = (count > FLASH_LIMIT ? 1 : 0) + sums[above] + sums[left] - sums[diagonal];
      sumsAtLimit[here] = (count >= FLASH_LIMIT ? 1 : 0) + sumsAtLimit[above] + sumsAtLimit[left] - sumsAtLimit[diagonal];
    }
  }
  let over = 0;
  let atLimit = 0;
  const area = windowColumns * windowRows;
  const total = (table, row, column) => table[(row + windowRows) * (columns + 1) + column + windowColumns]
    - table[row * (columns + 1) + column + windowColumns]
    - table[(row + windowRows) * (columns + 1) + column]
    + table[row * (columns + 1) + column];
  for (let row = 0; row + windowRows <= rows; row += 1) {
    for (let column = 0; column + windowColumns <= columns; column += 1) {
      over = Math.max(over, total(sums, row, column) / area);
      atLimit = Math.max(atLimit, total(sumsAtLimit, row, column) / area);
    }
  }
  return { over, atLimit };
}

function crowdedWindowStarts(swings, windowFrames, frameCount) {
  const starts = new Set();
  const crowd = 2 * FLASH_LIMIT - 1;
  for (const cellSwings of swings) {
    for (let first = 0; first + crowd <= cellSwings.length; first += 1) {
      const last = cellSwings[first + crowd - 1];
      if (last - cellSwings[first] >= windowFrames) continue;
      const earliest = Math.max(0, last - windowFrames + 1);
      const latest = Math.min(cellSwings[first], frameCount - windowFrames);
      for (let start = earliest; start <= latest; start += 1) starts.add(start);
    }
  }
  return starts;
}

export function analyseCells(frames, framesPerSecond, columns, rows, windowColumns, windowRows, minimumStep) {
  const cellCount = columns * rows;
  const swings = swingFramesPerCell(frames, cellCount, minimumStep);
  const windowFrames = Math.round(framesPerSecond);
  let worstShareOverLimit = 0;
  let worstShareAtLimit = 0;
  const counts = new Uint8Array(cellCount);
  for (const start of crowdedWindowStarts(swings, windowFrames, frames.length)) {
    for (let cell = 0; cell < cellCount; cell += 1) counts[cell] = flashesInWindow(swings[cell], start, windowFrames);
    const shares = windowShares(counts, columns, rows, windowColumns, windowRows);
    worstShareOverLimit = Math.max(worstShareOverLimit, shares.over);
    worstShareAtLimit = Math.max(worstShareAtLimit, shares.atLimit);
  }
  let worstCell = 0;
  const series = new Float32Array(frames.length);
  for (let cell = 0; cell < cellCount; cell += 1) {
    worstCell = Math.max(worstCell, worstFlashesPerSecond(cellSeries(frames, cell, series), framesPerSecond, minimumStep));
  }
  return { worstCell, worstShareOverLimit, worstShareAtLimit };
}
