import { apiFetch, type ApiFetchContext, type ApiFetchResult } from "./apiFetch.ts";
import { timeoutSignal } from "./timeoutSignal.ts";

// #8389: plan saves share one queue across pages, so a request that never gets an answer (a phone that
// lost its connection) would hold every later save. After this long it ends as any other network error.
export const PLAN_SAVE_TIMEOUT_MS = 30_000;

export async function planSaveFetch(url: string, options: RequestInit, ctx?: ApiFetchContext): Promise<ApiFetchResult> {
  const limit = timeoutSignal(PLAN_SAVE_TIMEOUT_MS);
  const lost: ApiFetchResult = { ok: false, status: 0, networkError: true, data: null };
  try {
    const result = await apiFetch(url, { ...options, signal: limit.signal }, ctx);
    // Cut off while the answer was being read: we do not know what was saved, so it is not a success.
    return limit.signal.aborted ? lost : result;
  } catch (error) {
    if (limit.signal.aborted) return lost;
    throw error;
  } finally { limit.dispose(); }
}
