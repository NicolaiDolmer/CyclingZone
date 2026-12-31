const JOIN_DELAY_MS = 500;
const JOIN_SPREAD_MS = 3000;
const JOIN_READ_MIN_INTERVAL_MS = 10_000;
const FALLBACK_DELAY_MS = 5000;
const RETRY_MAX_MS = 60_000;

/** Recover missed changes after a Postgres join, with REST fallback for a lost channel. */
export function createAuctionCatchUp({ current, busy, read }: {
  current: () => boolean;
  busy: () => boolean;
  read: () => Promise<boolean | void>;
}) {
  const visibility = typeof document === "undefined" ? undefined : document;
  let join = 0;
  let pending = false;
  let awaitingJoin = false;
  let fallbackTimer = false;
  let reading = false;
  let resumed = false;
  let retryingRead = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRead = -Infinity;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    fallbackTimer = false;
  }

  function clear() {
    clearTimer();
    pending = false;
    resumed = false;
    retryingRead = false;
    failures = 0;
    visibility?.removeEventListener("visibilitychange", onVisibilityChange);
  }

  const canRead = () => current() && !visibility?.hidden && globalThis.navigator?.onLine !== false;
  function schedule() {
    if (!pending || !canRead() || reading || timer !== undefined) return;
    const now = Date.now();
    const delay = failures
      ? Math.min(JOIN_READ_MIN_INTERVAL_MS * 2 ** (failures - 1), RETRY_MAX_MS - JOIN_SPREAD_MS)
      : awaitingJoin || retryingRead ? FALLBACK_DELAY_MS : JOIN_DELAY_MS;
    fallbackTimer = (awaitingJoin || retryingRead) && failures === 0;
    // One device's own network returned: read at once, as the page did before the catch-up.
    const due = resumed ? now : Math.max(now + delay, lastRead + JOIN_READ_MIN_INTERVAL_MS) + Math.random() * JOIN_SPREAD_MS;
    timer = setTimeout(async () => {
      timer = undefined;
      fallbackTimer = false;
      if (!canRead() || busy()) return;
      resumed = false;
      const attempt = join;
      lastRead = Date.now();
      reading = true;
      try {
        if (await read() === false && pending && attempt === join) failures += 1;
      } catch {
        if (pending && attempt === join) failures += 1;
      } finally {
        reading = false;
        schedule();
      }
    }, due - now);
  }

  function onVisibilityChange() {
    if (visibility?.hidden) clearTimer();
    else schedule();
  }

  function requestRead() {
    join += 1;
    pending = true;
    visibility?.addEventListener("visibilitychange", onVisibilityChange);
    schedule();
  }

  return {
    channelReady() {
      if (!current()) return false;
      const recovering = awaitingJoin;
      awaitingJoin = false;
      retryingRead = false;
      if (fallbackTimer) clearTimer();
      requestRead();
      return recovering;
    },
    channelLost(offline = false) {
      if (!current() || (awaitingJoin && !offline)) return false;
      awaitingJoin = true;
      if (offline) {
        clearTimer();
        resumed = false;
      }
      requestRead();
      return true;
    },
    /** A read outside the recovery failed. The channel's state is unchanged, so each new failure counts. */
    readFailed() {
      if (!current() || pending) return;
      retryingRead = true;
      requestRead();
    },
    isPending: () => pending,
    beginRead: () => join,
    completeRead(readJoin: number) {
      if (readJoin === join) clear();
    },
    settledRead: schedule,
    networkResumed() {
      if (!pending || !current()) return;
      resumed = true;
      failures = 0;
      clearTimer();
      schedule();
    },
    dispose() {
      join += 1;
      awaitingJoin = false;
      clear();
    },
  };
}
