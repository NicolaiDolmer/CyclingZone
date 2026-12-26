import { hashKey, type QueryClient, type QueryFunction, type QueryKey } from "@tanstack/react-query";

// #8389 / #9392: reglen for sider, der viser det sidst sete med det samme og henter det friske bagefter.
//
// - Et besøg henter ALTID siden frisk. Eneste undtagelse er et svar, der netop er hentet på forhånd
//   til dette besøg (prefetchPages.ts): det er hentet, da spilleren gik mod linket, og bruges én gang.
// - En handling må kun bygge på det friske svar: `ensureFresh` venter på det, før den sender noget.
// - Rækkefølgen afgøres af et løbenummer, aldrig af enhedens ur: uret kan stilles tilbage under en
//   hentning, og så ville siden vente på et svar, den allerede har.

/** Så længe tæller en forudhentning som besøgets eget friske svar. */
export const PREFETCH_USABLE_MS = 10_000;

/**
 * Hent altid. Med `staleTime: 0` sammenligner biblioteket med enhedens ur og giver det huskede svar
 * igen uden at hente, hvis uret er stillet tilbage.
 */
export const READ_NOW = { staleTime: Number.NEGATIVE_INFINITY, retry: false, networkMode: "always" } as const;

/** Tid siden siden blev åbnet. Følger ikke med, når enhedens ur stilles. */
export const elapsed = (): number => performance.now();

type Reads = {
  /** Løbenummeret på det seneste svar og den seneste fejl pr. side. Et gem, der retter svaret, tæller ikke. */
  answered: Map<string, number>;
  failed: Map<string, number>;
  prefetched: Map<string, { key: QueryKey; order: number; at: number }>;
};
const readsByClient = new WeakMap<QueryClient, Reads>();
let order = 0;

function readsOf(client: QueryClient): Reads {
  const known = readsByClient.get(client);
  if (known) return known;
  const reads: Reads = { answered: new Map(), failed: new Map(), prefetched: new Map() };
  readsByClient.set(client, reads);
  client.getQueryCache().subscribe((event) => {
    const id = event.query.queryHash;
    if (event.type === "removed") { reads.answered.delete(id); reads.failed.delete(id); }
    if (event.type !== "updated") return;
    if (event.action.type === "success" && !event.action.manual) reads.answered.set(id, ++order);
    if (event.action.type === "error") reads.failed.set(id, ++order);
  });
  return reads;
}

/** Løbenummeret på det seneste svar (0 = intet endnu) og den seneste fejl. */
export function answeredAt(client: QueryClient, key: QueryKey): number { return readsOf(client).answered.get(hashKey(key)) ?? 0; }
export function failedAt(client: QueryClient, key: QueryKey): number { return readsOf(client).failed.get(hashKey(key)) ?? 0; }

/** Husk, at siden hentes på forhånd fra nu af. Kaldes, før hentningen går i gang. */
export function markPrefetched(client: QueryClient, key: QueryKey, at = elapsed()): void {
  readsOf(client).prefetched.set(hashKey(key), { key, order: ++order, at });
}

/** Spilleren har gemt noget: en forudhentning, der endnu ikke er brugt, kan være fra før gemmet. */
export function dropPrefetched(client: QueryClient): void {
  const { prefetched } = readsOf(client);
  const unused = [...prefetched.values()];
  prefetched.clear();
  for (const { key } of unused) {
    if (client.getQueryState(key)?.fetchStatus === "fetching") void restart(client, key);
  }
}

/**
 * Afbryd en hentning undervejs, så næste besøg ikke slutter sig til den. En åben side kan selv vente
 * på den (forudhentningen slutter sig til sidens egen), så for den hentes der forfra med det samme.
 */
async function restart(client: QueryClient, key: QueryKey): Promise<void> {
  await client.cancelQueries({ queryKey: key, exact: true });
  await client.refetchQueries({ queryKey: key, exact: true, type: "active" }, { cancelRefetch: false });
}

/**
 * Det løbenummer, besøgets svar mindst skal have. Normalt nu; er siden lige hentet på forhånd, dér
 * hvor den hentning begyndte. Mærket bruges op, så næste besøg igen henter frisk. En forudhentning,
 * der er fejlet, tæller ikke: siden henter selv og viser først en fejl, hvis dens eget forsøg fejler.
 */
export function visitStart(client: QueryClient, key: QueryKey, now = elapsed()): number {
  const { prefetched } = readsOf(client);
  const id = hashKey(key);
  const mark = prefetched.get(id);
  prefetched.delete(id);
  if (!mark || now - mark.at > PREFETCH_USABLE_MS) return ++order;
  const alreadyFailed = client.getQueryState(key)?.fetchStatus === "idle"
    && failedAt(client, key) > mark.order && answeredAt(client, key) < mark.order;
  return alreadyFailed ? ++order : mark.order;
}

/** Er det huskede svar hentet til dette besøg (eller senere)? */
export function isFresh(client: QueryClient, key: QueryKey, start: number): boolean {
  const state = client.getQueryState(key);
  return state?.data !== undefined && !state.isInvalidated && answeredAt(client, key) >= start;
}

/** Vent på besøgets friske svar. false = det kunne ikke hentes, og handlingen må ikke sendes. */
export async function ensureFresh<T>(
  client: QueryClient,
  { queryKey, queryFn }: { queryKey: QueryKey; queryFn: QueryFunction<T> },
  start: number,
): Promise<boolean> {
  // To forsøg: det første kan være slået sammen med en læsning, som en genindlæsning afbryder.
  for (let attempt = 0; attempt < 2 && !isFresh(client, queryKey, start); attempt += 1) {
    try {
      await client.fetchQuery({ queryKey, queryFn, ...READ_NOW });
    } catch {
      // best-effort: svaret nedenfor siger, om der kom et frisk svar.
    }
  }
  return isFresh(client, queryKey, start);
}

/** Ret det huskede svar efter et gem, uden at det kommer til at se nyere ud, end det er. */
export function patchData<T>(client: QueryClient, queryKey: QueryKey, patch: (data: T) => T): void {
  const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt;
  client.setQueryData<T>(queryKey, (data) => (data === undefined ? undefined : patch(data)), { updatedAt });
}
