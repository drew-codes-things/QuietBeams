export function createRateLimiter(minimumGapMilliseconds, now = () => globalThis.performance.now()) {
  let lastAllowed = -Infinity;
  return function isAllowed() {
    const current = now();
    if (current - lastAllowed < minimumGapMilliseconds) return false;
    lastAllowed = current;
    return true;
  };
}
