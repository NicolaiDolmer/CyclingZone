import type { QueryClient, QueryFunction, QueryKey } from "@tanstack/react-query";

// #8389 / #9392: reglen for sider, der viser det sidst sete med det samme og henter det friske bagefter.
//
// - Et besøg henter ALTID siden frisk. Eneste undtagelse er et svar, der netop er hentet på forhånd
//   til dette besøg (prefetchPages.ts): det er hentet, da spilleren gik mod linket, og bruges én gang.
// - En handling må kun bygge på det friske svar: `ensureFresh` venter på det, før den sender noget.

/** Så længe tæller en forudhentning som besøgets eget friske svar. */
export const PREFETCH_USABLE_MS = 10_000;

const prefetchedAt = new WeakMap<QueryClient, Map<string, number>>();

function marks(client: QueryClient): Map<string, number> {
  let map = prefetchedAt.get(client);
  if (!map) prefetchedAt.set(client, map = new Map());
  return map;
}

/** Husk, at siden er hentet på forhånd fra `at`. */
export function markPrefetched(client: QueryClient, key: QueryKey, at = Date.now()): void {
  marks(client).set(JSON.stringify(key), at);
}

/**
 * Det tidspunkt, besøgets svar mindst skal være fra. Normalt nu; er siden lige hentet på forhånd,
 * dens starttidspunkt. Mærket bruges op, så næste besøg igen henter frisk. En forudhentning, der er
 * fejlet, tæller ikke: siden henter selv og viser først en fejl, hvis dens eget forsøg fejler.
 */
export function visitStart(client: QueryClient, key: QueryKey, now = Date.now()): number {
  const map = marks(client);
  const id = JSON.stringify(key);
  const at = map.get(id);
  map.delete(id);
  if (at === undefined || now - at > PREFETCH_USABLE_MS) return now;
  const state = client.getQueryState(key);
  const alreadyFailed = state?.fetchStatus === "idle" && state.errorUpdatedAt >= at && state.dataUpdatedAt < at;
  return alreadyFailed ? now : at;
}

/** Er det huskede svar hentet til dette besøg (eller senere)? */
export function isFresh(client: QueryClient, key: QueryKey, notBefore: number): boolean {
  const state = client.getQueryState(key);
  return state?.data !== undefined && !state.isInvalidated && state.dataUpdatedAt >= notBefore;
}

/** Vent på besøgets friske svar. false = det kunne ikke hentes, og handlingen må ikke sendes. */
export async function ensureFresh<T>(
  client: QueryClient,
  { queryKey, queryFn }: { queryKey: QueryKey; queryFn: QueryFunction<T> },
  notBefore: number,
): Promise<boolean> {
  // To forsøg: det første kan være slået sammen med en læsning, som en genindlæsning afbryder.
  for (let attempt = 0; attempt < 2 && !isFresh(client, queryKey, notBefore); attempt += 1) {
    try {
      await client.fetchQuery({ queryKey, queryFn, staleTime: 0, retry: false, networkMode: "always" });
    } catch {
      // best-effort: svaret nedenfor siger, om der kom et frisk svar.
    }
  }
  return isFresh(client, queryKey, notBefore);
}

/** Ret det huskede svar efter et gem, uden at det kommer til at se nyere ud, end det er. */
export function patchData<T>(client: QueryClient, queryKey: QueryKey, patch: (data: T) => T): void {
  const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt;
  client.setQueryData<T>(queryKey, (data) => (data === undefined ? undefined : patch(data)), { updatedAt });
}
