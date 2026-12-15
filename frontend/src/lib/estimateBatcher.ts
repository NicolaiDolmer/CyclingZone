// estimateBatcher — dedup + batching + negativ cache for scouting-estimater (#9369).
//
// Hooket slettede tidligere batchens id'er fra "allerede bedt om"-sættet ved
// ENHVER fejl. Fordi ScoutablePotentiale kalder requestEstimates([id]) ved
// hvert render, gav en fejlende server (429, 5xx, netværk) en ny POST ved hvert
// render: forstærker af en rate-limit-byge, ikke en retry med fornuft.
//
// Nu huskes et fejlet id med et "ikke før"-tidspunkt (negativ cache). Et kald
// inden for vinduet er en no-op; efter vinduet kan id'et hentes igen, så en
// senere genhentning stadig er mulig. 429 respekterer serverens retryAt;
// øvrige fejl bruger en stigende backoff med loft.

export const BATCH_DELAY_MS = 25;
export const BATCH_MAX = 400; // server capper på 500 — hold os under med margin
export const FAILURE_BACKOFF_BASE_MS = 5_000;
export const FAILURE_BACKOFF_MAX_MS = 5 * 60_000;

/** Backoff-vindue (ms) efter den n'te fejl i træk (n >= 1). */
export function failureBackoffMs(consecutiveFailures: number): number {
  const n = Math.max(1, consecutiveFailures);
  return Math.min(FAILURE_BACKOFF_MAX_MS, FAILURE_BACKOFF_BASE_MS * 2 ** (n - 1));
}

export interface BatchResult {
  ok: boolean;
  data?: any; // serverens svar er utypet (apiFetch.data: unknown)
  retryAt?: number | null;
}

export interface EstimateBatcherDeps {
  fetchBatch: (ids: string[]) => Promise<BatchResult>;
  /** kaldes med serverens svar */
  onSuccess: (data: any) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

export function createEstimateBatcher({
  fetchBatch,
  onSuccess,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
}: EstimateBatcherDeps) {
  const requested = new Set<string>(); // hentet eller i gang
  const pending = new Set<string>();   // venter på næste batch
  const retryNotBefore = new Map<string, number>(); // id -> epoch ms
  const failureCount = new Map<string, number>();   // id -> fejl i træk
  const deferred = new Set<string>(); // bestilt under backoff; hentes når vinduet udløber
  let timer: unknown = null;
  let deferTimer: unknown = null;
  let active = true; // false efter dispose (unmount); activate() genaktiverer (StrictMode)

  async function flush(): Promise<void> {
    timer = null;
    while (active && pending.size > 0) {
      const batch = [...pending].slice(0, BATCH_MAX);
      batch.forEach((id) => pending.delete(id));
      let result: BatchResult;
      try {
        result = await fetchBatch(batch);
      } catch {
        result = { ok: false };
      }
      if (!active) return;
      if (!result?.ok || !result.data?.estimates) {
        const t = now();
        for (const id of batch) {
          const n = (failureCount.get(id) ?? 0) + 1;
          failureCount.set(id, n);
          const until = Math.max(t + failureBackoffMs(n), result?.retryAt ?? 0);
          retryNotBefore.set(id, until);
          requested.delete(id); // tillad genhentning, men først efter vinduet
        }
        return;
      }
      for (const id of batch) { failureCount.delete(id); retryNotBefore.delete(id); }
      onSuccess(result.data);
    }
  }

  function request(riderIds?: Array<string | null | undefined> | null) {
    let added = false;
    const t = now();
    for (const id of riderIds ?? []) {
      if (!id || requested.has(id)) continue;
      const blockedUntil = retryNotBefore.get(id);
      if (blockedUntil != null && blockedUntil > t) {
        deferred.add(id); // negativ cache: ingen POST nu, men bestillingen glemmes ikke
        continue;
      }
      requested.add(id);
      pending.add(id);
      added = true;
    }
    if (added && !timer) timer = setTimer(flush, BATCH_DELAY_MS);
    scheduleDeferred();
  }

  function scheduleDeferred() {
    if (deferTimer != null || deferred.size === 0) return;
    let earliest = Infinity;
    for (const id of deferred) earliest = Math.min(earliest, retryNotBefore.get(id) ?? 0);
    deferTimer = setTimer(releaseDeferred, Math.max(0, earliest - now()) + BATCH_DELAY_MS);
  }

  function releaseDeferred() {
    deferTimer = null;
    if (!active) return;
    const t = now();
    const due: string[] = [];
    for (const id of deferred) {
      if ((retryNotBefore.get(id) ?? 0) <= t) { deferred.delete(id); due.push(id); }
    }
    request(due);
    scheduleDeferred();
  }

  function activate() { active = true; }

  function dispose() {
    active = false;
    if (timer != null) clearTimeout(timer as ReturnType<typeof setTimeout>);
    if (deferTimer != null) clearTimeout(deferTimer as ReturnType<typeof setTimeout>);
    timer = null;
    deferTimer = null;
    deferred.clear();
    // Ikke-afsendte id'er skal kunne bestilles igen efter en (StrictMode-)genmount.
    pending.forEach((id) => requested.delete(id));
    pending.clear();
  }

  return { request, flush, dispose, activate };
}
