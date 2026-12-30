// #8797 — browser-klientens fetch med rækkeloft-alarm, uden at alarmen ligger i første
// indlæsning. Kaldet går direkte videre til fetch og svaret returneres med det samme;
// alarm-modulet (med Sentry-rapporteringen) hentes først efter første svar og vurderer
// svaret bagefter. Alarmen kan derfor aldrig forsinke, ændre eller vælte et kald.
// Siden har ikke brug for modulet, så fejler hentningen, genindlæses siden ikke (#10001).
import { importWithoutReload } from "./chunkErrors.js";
import type { RowCapObserver } from "./supabaseRowCapAlarm.ts";

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// Fejler hentningen, prøves den igen ved et senere svar, men aldrig i ring: højst så
// mange forsøg pr. sideindlæsning og mindst så lang tid imellem dem.
export const ALARM_LOAD_ATTEMPTS = 5;
export const ALARM_RETRY_PAUSE_MS = 60_000;

const loadBrowserObserver = (): Promise<RowCapObserver> =>
  importWithoutReload(() => import("./supabaseRowCapAlarm.ts")).then((m) => m.createBrowserRowCapObserver());

/** fetch til createClient({ global: { fetch } }). */
export function createLazyRowCapAlarmFetch(
  baseFetch: FetchLike = (input, init) => globalThis.fetch(input, init),
  loadObserver: () => Promise<RowCapObserver> = loadBrowserObserver,
  now: () => number = () => performance.now(),
): FetchLike {
  let observer: Promise<RowCapObserver | null> | null = null;
  let attempts = 0;
  let nextAttemptAt = -Infinity;

  const getObserver = () => {
    if (observer || attempts >= ALARM_LOAD_ATTEMPTS || now() < nextAttemptAt) return observer;
    attempts += 1;
    observer = Promise.resolve().then(loadObserver).catch(() => {
      // best-effort: alarmen er et driftssignal; et modul der ikke kunne hentes må ikke røre kaldet.
      observer = null;
      nextAttemptAt = now() + ALARM_RETRY_PAUSE_MS;
      return null;
    });
    return observer;
  };

  return async function supabaseFetchWithLazyRowCapAlarm(input, init) {
    const response = await baseFetch(input, init);
    // best-effort: heller ikke en fejl i selve alarmen må nå siden.
    getObserver()?.then((observe) => observe?.(input, init, response)).catch(() => {});
    return response;
  };
}
