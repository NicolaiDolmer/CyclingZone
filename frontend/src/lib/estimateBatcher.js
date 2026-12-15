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
export function failureBackoffMs(consecutiveFailures) {
  const n = Math.max(1, consecutiveFailures);
  return Math.min(FAILURE_BACKOFF_MAX_MS, FAILURE_BACKOFF_BASE_MS * 2 ** (n - 1));
}

/**
 * @param {object} deps
 * @param {(ids: string[]) => Promise<{ok: boolean, data?: any, retryAt?: number|null}>} deps.fetchBatch
 * @param {(data: any) => void} deps.onSuccess  kaldes med serverens svar
 * @param {() => number} [deps.now]
 * @param {(fn: () => void, ms: number) => any} [deps.setTimer]
 */
export function createEstimateBatcher({
  fetchBatch,
  onSuccess,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
}) {
  const requested = new Set(); // hentet eller i gang
  const pending = new Set();   // venter på næste batch
  const retryNotBefore = new Map(); // id -> epoch ms
  const failureCount = new Map();   // id -> fejl i træk
  let timer = null;
  let active = true; // false efter dispose (unmount); activate() genaktiverer (StrictMode)

  async function flush() {
    timer = null;
    while (active && pending.size > 0) {
      const batch = [...pending].slice(0, BATCH_MAX);
      batch.forEach((id) => pending.delete(id));
      let result;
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

  function request(riderIds) {
    let added = false;
    const t = now();
    for (const id of riderIds ?? []) {
      if (!id || requested.has(id)) continue;
      const blockedUntil = retryNotBefore.get(id);
      if (blockedUntil != null && blockedUntil > t) continue; // negativ cache
      requested.add(id);
      pending.add(id);
      added = true;
    }
    if (added && !timer) timer = setTimer(flush, BATCH_DELAY_MS);
  }

  function activate() { active = true; }

  function dispose() {
    active = false;
    if (timer != null) clearTimeout(timer);
    timer = null;
    // Ikke-afsendte id'er skal kunne bestilles igen efter en (StrictMode-)genmount.
    pending.forEach((id) => requested.delete(id));
    pending.clear();
  }

  return { request, flush, dispose, activate };
}
