export const LIMITER_COLUMNS = 64;
export const LIMITER_ROWS = 36;
const CELLS = LIMITER_COLUMNS * LIMITER_ROWS;
const FULL_WIDTH_THICKNESS = 1.5;
const THICK_WIDTH_FALLOFF = 6;
const DEFAULT_ASPECT = 16 / 9;
const BEAM_REACH = 2.1;
const MAX_JUMP = 0.4;
const MIN_VISIBLE_WEIGHT = 0.05;
export const MERGE_SECONDS = 0.12;
export const LIGHT_WIDTH = 0.03;
const MIN_SPEED = 1e-4;
export const WINDOW_SECONDS = 1;
export const MAX_PASSES_PER_WINDOW = 2;
export const MIN_TIME_SCALE = 0.1;
const LOOKAHEAD_SECONDS = 3;
const MAX_ARRIVALS = 10;
const PAST_EVENTS = 4;
const SCALE_STEPS = 10;
const SLOW_DOWN_SECONDS = 0.25;
const SPEED_UP_SECONDS = 4;
const NEVER = -1e9;

const CANDIDATE_SCALES = Array.from({ length: SCALE_STEPS }, (_, step) => MIN_TIME_SCALE ** (step / (SCALE_STEPS - 1)));

export function createCrossingLimiter(keyCount, aspect = DEFAULT_ASPECT, { cautious = false } = {}) {
  const state = {
    keyCount,
    aspect,
    thickness: 1,
    perpendicular: new Float32Array(keyCount * CELLS).fill(NaN),
    live: new Uint8Array(keyCount),
    past: new Float32Array(CELLS * PAST_EVENTS).fill(NEVER),
    pastLasts: new Float32Array(CELLS * PAST_EVENTS),
    arrivalLasts: new Float32Array(CELLS * MAX_ARRIVALS),
    pastNext: new Uint8Array(CELLS),
    arrivals: new Float32Array(CELLS * MAX_ARRIVALS),
    arrivalCount: new Uint8Array(CELLS),
    clock: 0,
    timeScale: 1,
    wanted: 1,
    passLimit: MAX_PASSES_PER_WINDOW,
  };
  if (cautious) assumeRecentPass(state);
  return state;
}

function assumeRecentPass(state) {
  for (let cell = 0; cell < CELLS; cell += 1) recordEvent(state, cell, MERGE_SECONDS);
}

function forgetBeam(state, key) {
  state.perpendicular.fill(NaN, key * CELLS, (key + 1) * CELLS);
  state.live[key] = 0;
}

export function restartFromScale(state, scale) {
  const startingScale = Number.isFinite(scale) ? Math.min(1, Math.max(MIN_TIME_SCALE, scale)) : state.timeScale;
  state.timeScale = startingScale;
  state.wanted = startingScale;
  state.perpendicular.fill(NaN);
  state.live.fill(0);
  state.past.fill(NEVER);
  state.pastNext.fill(0);
  state.arrivalCount.fill(0);
}

const thicknessWidthShare = (thickness) => (thickness <= FULL_WIDTH_THICKNESS ? thickness / FULL_WIDTH_THICKNESS : (FULL_WIDTH_THICKNESS / thickness) ** THICK_WIDTH_FALLOFF);

export const lightWidthFor = (aspect, thickness = 1) => LIGHT_WIDTH * Math.min(1, aspect) * thicknessWidthShare(thickness);

export function passLasts(perpendicularSpeed, lightWidth = LIGHT_WIDTH) {
  return Math.max(MERGE_SECONDS, lightWidth / Math.max(perpendicularSpeed, MIN_SPEED));
}

function sortByTime(times, lasts, count) {
  for (let index = 1; index < count; index += 1) {
    const time = times[index];
    const last = lasts[index];
    let at = index - 1;
    while (at >= 0 && times[at] > time) {
      times[at + 1] = times[at];
      lasts[at + 1] = lasts[at];
      at -= 1;
    }
    times[at + 1] = time;
    lasts[at + 1] = last;
  }
}

const distinctStarts = new Float32Array(MAX_ARRIVALS + PAST_EVENTS);

export function staysWithinPassLimit(times, lasts, count, window = WINDOW_SECONDS, limit = MAX_PASSES_PER_WINDOW) {
  sortByTime(times, lasts, count);
  let distinct = 0;
  for (let index = 0; index < count; index += 1) {
    const dark = index === 0 ? Infinity : times[index] - times[index - 1];
    if (dark >= (lasts[index] + (index === 0 ? 0 : lasts[index - 1])) / 2) distinctStarts[distinct++] = times[index];
  }
  for (let first = 0; first + limit < distinct; first += 1) {
    if (distinctStarts[first + limit] - distinctStarts[first] < window) return false;
  }
  return true;
}

function recordEvent(state, cell, lasts) {
  const slot = cell * PAST_EVENTS + state.pastNext[cell];
  state.past[slot] = state.clock;
  state.pastLasts[slot] = lasts;
  state.pastNext[cell] = (state.pastNext[cell] + 1) % PAST_EVENTS;
}

function addArrival(state, cell, seconds, speed) {
  const count = state.arrivalCount[cell];
  if (count >= MAX_ARRIVALS) return;
  state.arrivals[cell * MAX_ARRIVALS + count] = seconds;
  state.arrivalLasts[cell * MAX_ARRIVALS + count] = speed;
  state.arrivalCount[cell] = count + 1;
}

function trackBeam(state, line, realDt, sceneDt) {
  const row = line.key * CELLS;
  const originX = line.x * state.aspect;
  let cell = 0;
  for (let gy = 0; gy < LIMITER_ROWS; gy += 1) {
    const offsetY = (gy + 0.5) / LIMITER_ROWS - line.y;
    for (let gx = 0; gx < LIMITER_COLUMNS; gx += 1, cell += 1) {
      const offsetX = ((gx + 0.5) / LIMITER_COLUMNS) * state.aspect - originX;
      const along = offsetX * line.dx + offsetY * line.dy;
      const across = offsetX * line.dy - offsetY * line.dx;
      const before = state.perpendicular[row + cell];
      const onBeam = along > 0 && along < BEAM_REACH;
      if (onBeam && before === before && Math.abs(before) < MAX_JUMP) {
        if (before * across < 0) recordEvent(state, cell, passLasts(Math.abs(across - before) / realDt, lightWidthFor(state.aspect, state.thickness)));
        else if (sceneDt > 0) {
          const velocity = (across - before) / sceneDt;
          if (across * velocity < 0) {
            const arrival = -across / velocity;
            if (arrival < LOOKAHEAD_SECONDS) addArrival(state, cell, arrival, Math.abs(velocity));
          }
        }
      }
      state.perpendicular[row + cell] = onBeam ? across : NaN;
    }
  }
  state.live[line.key] = 1;
}

const timesScratch = new Float32Array(MAX_ARRIVALS + PAST_EVENTS);
const lastsScratch = new Float32Array(MAX_ARRIVALS + PAST_EVENTS);

function cellAllowsScale(state, cell, realSecondsPerSceneSecond) {
  const arrivals = state.arrivalCount[cell];
  let total = 0;
  for (let slot = 0; slot < PAST_EVENTS; slot += 1) {
    const age = state.clock - state.past[cell * PAST_EVENTS + slot];
    if (age >= WINDOW_SECONDS) continue;
    timesScratch[total] = -age;
    lastsScratch[total++] = state.pastLasts[cell * PAST_EVENTS + slot];
  }
  if (total + arrivals <= state.passLimit) return true;
  for (let index = 0; index < arrivals; index += 1) {
    timesScratch[total] = state.arrivals[cell * MAX_ARRIVALS + index] * realSecondsPerSceneSecond;
    lastsScratch[total++] = passLasts(state.arrivalLasts[cell * MAX_ARRIVALS + index] / realSecondsPerSceneSecond, lightWidthFor(state.aspect, state.thickness));
  }
  return staysWithinPassLimit(timesScratch, lastsScratch, total, WINDOW_SECONDS, state.passLimit);
}

export function reservePassForStrobe(state, reserved) {
  state.passLimit = MAX_PASSES_PER_WINDOW - (reserved ? 1 : 0);
}

function everyCellAllows(state, realSecondsPerSceneSecond) {
  for (let cell = 0; cell < CELLS; cell += 1) {
    if (!cellAllowsScale(state, cell, realSecondsPerSceneSecond)) return false;
  }
  return true;
}

function chooseScale(state, sceneSecondsPerRealSecond) {
  if (sceneSecondsPerRealSecond <= 0) return 1;
  for (const candidate of CANDIDATE_SCALES) {
    if (everyCellAllows(state, 1 / (sceneSecondsPerRealSecond * candidate))) return candidate;
  }
  return MIN_TIME_SCALE;
}

export function measureCrossings(state, lines, { realDt, sceneDt, sceneSecondsPerRealSecond, thickness = 1 }) {
  state.clock += realDt;
  state.thickness = thickness;
  state.arrivalCount.fill(0);
  const present = new Uint8Array(state.keyCount);
  for (const line of lines) {
    if (line.weight < MIN_VISIBLE_WEIGHT) continue;
    present[line.key] = 1;
    trackBeam(state, line, realDt, sceneDt);
  }
  for (let key = 0; key < state.keyCount; key += 1) {
    if (state.live[key] && !present[key]) forgetBeam(state, key);
  }
  state.wanted = chooseScale(state, sceneSecondsPerRealSecond);
}

export function steerTimeScale(state, dt) {
  const seconds = state.wanted < state.timeScale ? SLOW_DOWN_SECONDS : SPEED_UP_SECONDS;
  state.timeScale += (state.wanted - state.timeScale) * (1 - Math.exp(-dt / seconds));
}
