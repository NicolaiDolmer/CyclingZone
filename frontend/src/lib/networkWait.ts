// Vent kort på, at nettet kommer tilbage (CYCLINGZONE-56).
//
// Et kald afgør det, aldrig navigator.onLine: den siger også "online", når
// telefonen har wifi uden forbindelse. Browserens "online"-event bruges kun til
// at prøve før tid.
import { documentIsStillLoadable } from "./chunkErrors.js";

export const NETWORK_WAIT_MS = 8000;
const PAUSES_MS = [500, 1000, 1500, 2000];

type Timer = unknown;
type OnlineTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export type NetworkWaitOptions = {
  fetchFn?: typeof fetch | null;
  url?: string;
  target?: OnlineTarget;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
};

/**
 * Uret starter ved kaldet. `waitForNetwork()` svarer true, så snart et kald får
 * svar (uanset status), og false, når tiden er gået. Kald altid `stop()`.
 */
export function startNetworkWait({
  fetchFn,
  url = typeof window === "undefined" ? undefined : window.location.href,
  target = typeof window === "undefined" ? undefined : window,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}: NetworkWaitOptions) {
  let expired = false;
  let cameOnline = false;
  let wake = () => {};
  let expire = () => {};
  const deadline = new Promise<false>((resolve) => { expire = () => resolve(false); });
  const deadlineTimer = setTimer(() => { expired = true; expire(); wake(); }, NETWORK_WAIT_MS);
  const onOnline = () => { cameOnline = true; wake(); };
  target?.addEventListener("online", onOnline);

  const pause = async (ms: number) => {
    if (!cameOnline && !expired) {
      let timer: Timer;
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimer(resolve, ms);
      });
      clearTimer(timer);
    }
    cameOnline = false;
  };

  return {
    async waitForNetwork(): Promise<boolean> {
      if (!fetchFn || !url) return false;
      for (let attempt = 0; !expired; attempt += 1) {
        await pause(PAUSES_MS[Math.min(attempt, PAUSES_MS.length - 1)]);
        if (expired) break;
        const reachable = documentIsStillLoadable({
          fetchFn, url, timers: { set: setTimer, clear: clearTimer },
        });
        if (await Promise.race([reachable, deadline])) return true;
      }
      return false;
    },
    stop() {
      clearTimer(deadlineTimer);
      target?.removeEventListener("online", onOnline);
    },
  };
}
