export const AUTO_MIN_GAP_SECONDS = 20;
const SHORT_SECONDS = 2;
const LONG_SECONDS = 12;
const PHRASE_JUMP = 0.12;
const QUIET_LEVEL = 0.05;

export function createPhraseWatcher() {
  return { short: 0, long: 0, sinceChange: 0 };
}

export function phraseChanged(watcher, level, elapsedSeconds) {
  const dt = Math.max(0, elapsedSeconds);
  const value = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  watcher.short += (value - watcher.short) * (1 - Math.exp(-dt / SHORT_SECONDS));
  watcher.long += (value - watcher.long) * (1 - Math.exp(-dt / LONG_SECONDS));
  watcher.sinceChange += dt;
  const rested = watcher.sinceChange >= AUTO_MIN_GAP_SECONDS;
  const audible = Math.max(watcher.short, watcher.long) >= QUIET_LEVEL;
  if (!rested || !audible || Math.abs(watcher.short - watcher.long) < PHRASE_JUMP) return false;
  watcher.sinceChange = 0;
  return true;
}

export function nextInCycle(choices, current) {
  return choices[(choices.indexOf(current) + 1) % choices.length];
}
