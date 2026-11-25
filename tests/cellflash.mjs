import { findSwings } from './flashcounter.mjs';

export const WINDOW_STEP_SECONDS = 0.25;
export const FLASH_LIMIT = 3;

function swingTimesPerCell(frames, framesPerSecond, cellCount, minimumStep) {
  const times = [];
  const series = new Float32Array(frames.length);
  for (let cell = 0; cell < cellCount; cell += 1) {
    for (let index = 0; index < frames.length; index += 1) series[index] = frames[index][cell];
    times.push(findSwings(series, framesPerSecond, minimumStep));
  }
  return times;
}

function flashesInSecond(swings, start) {
  let inside = 0;
  for (const time of swings) {
    if (time >= start + 1) break;
    if (time >= start) inside += 1;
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

export function analyseCells(frames, framesPerSecond, columns, rows, windowColumns, windowRows, minimumStep) {
  const cellCount = columns * rows;
  const swings = swingTimesPerCell(frames, framesPerSecond, cellCount, minimumStep);
  const duration = frames.length / framesPerSecond;
  let worstCell = 0;
  let worstShareOverLimit = 0;
  let worstShareAtLimit = 0;
  const counts = new Uint8Array(cellCount);
  for (let start = 0; start + 1 <= duration; start += WINDOW_STEP_SECONDS) {
    for (let cell = 0; cell < cellCount; cell += 1) {
      counts[cell] = flashesInSecond(swings[cell], start);
      if (counts[cell] > worstCell) worstCell = counts[cell];
    }
    const shares = windowShares(counts, columns, rows, windowColumns, windowRows);
    worstShareOverLimit = Math.max(worstShareOverLimit, shares.over);
    worstShareAtLimit = Math.max(worstShareAtLimit, shares.atLimit);
  }
  return { worstCell, worstShareOverLimit, worstShareAtLimit };
}
