export const WCAG_LUMINANCE_STEP = 0.1;
export const MAX_FLASHES_PER_SECOND = 3;

export function findSwings(series, framesPerSecond, minimumStep) {
  const swings = [];
  let extreme = series[0];
  let direction = 0;
  for (let index = 1; index < series.length; index += 1) {
    const value = series[index];
    if (direction === 0) {
      if (Math.abs(value - extreme) >= minimumStep) {
        direction = Math.sign(value - extreme);
        extreme = value;
        swings.push(index / framesPerSecond);
      }
    } else if ((value - extreme) * direction > 0) {
      extreme = value;
    } else if ((extreme - value) * direction >= minimumStep) {
      direction = -direction;
      extreme = value;
      swings.push(index / framesPerSecond);
    }
  }
  return swings;
}

export function worstFlashesPerSecond(series, framesPerSecond, minimumStep) {
  const swings = findSwings(series, framesPerSecond, minimumStep);
  let worst = 0;
  for (let first = 0; first < swings.length; first += 1) {
    let inWindow = 0;
    while (first + inWindow < swings.length && swings[first + inWindow] - swings[first] < 1) inWindow += 1;
    worst = Math.max(worst, Math.ceil(inWindow / 2));
  }
  return worst;
}

export function largestStep(series) {
  return Math.max(...series) - Math.min(...series);
}
