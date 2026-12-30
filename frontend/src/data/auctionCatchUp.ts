const JOIN_DELAY_MS = 500;
const JOIN_SPREAD_MS = 3000;
const JOIN_READ_MIN_INTERVAL_MS = 10_000;

/** Recover changes missed before a confirmed Postgres join or rejoin. */
export function createAuctionCatchUp({ current, busy, read }: {
  current: () => boolean;
  busy: () => boolean;
  read: () => void;
}) {
  const visibility = typeof document === "undefined" ? undefined : document;
  let join = 0;
  let pending = false;
  let due: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRead = -Infinity;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    due = undefined;
  }

  function clear() {
    clearTimer();
    pending = false;
    visibility?.removeEventListener("visibilitychange", onVisibilityChange);
  }

  function schedule() {
    if (!pending || !current() || visibility?.hidden || timer !== undefined) return;
    const now = Date.now();
    // An older read can outlast the first window. Spread again when it settles.
    if (due === undefined || due <= now) {
      due = Math.max(now + JOIN_DELAY_MS, lastRead + JOIN_READ_MIN_INTERVAL_MS) + Math.random() * JOIN_SPREAD_MS;
    }
    timer = setTimeout(() => {
      timer = undefined;
      if (!current() || visibility?.hidden || busy()) return;
      clear();
      lastRead = Date.now();
      read();
    }, due - now);
  }

  function onVisibilityChange() {
    if (visibility?.hidden) clearTimer();
    else schedule();
  }

  return {
    channelReady() {
      if (!current()) return;
      join += 1;
      pending = true;
      visibility?.addEventListener("visibilitychange", onVisibilityChange);
      schedule();
    },
    isPending: () => pending,
    beginRead: () => join,
    completeRead(readJoin: number) {
      if (readJoin === join) clear();
    },
    settledRead: schedule,
    dispose: clear,
  };
}
