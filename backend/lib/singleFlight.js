/**
 * Wrap a job so it never overlaps itself in this process (#9307). A call made while
 * the previous one is still running is skipped, not queued; an error is rethrown
 * to the caller and releases the guard.
 */
export function singleFlight(fn, { onSkip = () => {} } = {}) {
  let running = false;
  return async (...args) => {
    if (running) { onSkip(); return undefined; }
    running = true;
    try {
      return await fn(...args);
    } finally {
      running = false;
    }
  };
}
