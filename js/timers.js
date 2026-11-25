export const SESSION_FADE_SECONDS = 60;
export const SESSION_CHOICES = Object.freeze([0, 15, 30, 60]);
export const FOCUS_WORK_MINUTES = 25;
export const FOCUS_BREAK_MINUTES = 5;
const SECONDS_PER_MINUTE = 60;

export function sessionFade(elapsedSeconds, minutes) {
  if (!minutes) return 1;
  const remaining = minutes * SECONDS_PER_MINUTE - elapsedSeconds;
  if (remaining <= 0) return 0;
  if (remaining >= SESSION_FADE_SECONDS) return 1;
  const unit = remaining / SESSION_FADE_SECONDS;
  return unit * unit * (3 - 2 * unit);
}

export function focusPhase(elapsedSeconds, workMinutes = FOCUS_WORK_MINUTES, breakMinutes = FOCUS_BREAK_MINUTES) {
  const workSeconds = workMinutes * SECONDS_PER_MINUTE;
  const cycleSeconds = workSeconds + breakMinutes * SECONDS_PER_MINUTE;
  const position = elapsedSeconds % cycleSeconds;
  const working = position < workSeconds;
  return {
    phase: working ? 'work' : 'break',
    cycle: Math.floor(elapsedSeconds / cycleSeconds),
    secondsLeft: Math.ceil((working ? workSeconds : cycleSeconds) - position),
  };
}

export function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  return `${minutes}:${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}`;
}
