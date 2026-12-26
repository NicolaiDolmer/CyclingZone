import { dropPrefetched, elapsed, markPrefetched, READ_NOW } from "./pageRead.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";
import { selectionQuery } from "./selectionData.ts";
import { rosterQuery, trainingQuery } from "./trainingData.ts";
import { appRuntime } from "./useDataScope.ts";
import type { PageIntent } from "../lib/pageIntent.ts";
import { onWrite } from "../lib/selectionChanged.ts";

// #8009: hent den side, spilleren er på vej til. Hentes kun til et tydeligt tegn (musen hviler på
// linket, eller fingeren rører det; se pageIntent.ts), og aldrig oftere end her:
/** Samme side hentes højst én gang i dette tidsrum. */
export const SAME_PAGE_MS = 30_000;
/** Højst så mange forudhentninger i minuttet, så serverens loft aldrig rammes af mus på vej forbi. */
export const MAX_PER_MINUTE = 6;

type Read = { queryKey: readonly unknown[]; queryFn: (context: { signal?: AbortSignal }) => Promise<unknown> };

export function readsFor(runtime: DataRuntime, scope: DataScope, intent: PageIntent): Read[] {
  return intent.page === "training"
    ? [trainingQuery(runtime, scope), rosterQuery(runtime, scope)]
    : [selectionQuery(runtime, scope, intent.raceId)];
}

export function createPrefetcher(runtime: () => DataRuntime, now: () => number = elapsed) {
  let recent: Array<{ id: string; at: number }> = [];
  return (intent: PageIntent): boolean => {
    const active = runtime();
    const scope = active.scope();
    if (!scope.ready || scope.viewerId === null) return false;
    const at = now();
    const id = `${scope.generation}:${intent.page}:${intent.page === "selection" ? intent.raceId : ""}`;
    recent = recent.filter((entry) => at - entry.at < 60_000);
    if (recent.length >= MAX_PER_MINUTE || recent.some((entry) => entry.id === id && at - entry.at < SAME_PAGE_MS)) return false;
    recent.push({ id, at });
    for (const read of readsFor(active, scope, intent)) {
      markPrefetched(active.client, read.queryKey, at);
      // Uden forbindelse skal den fejle med det samme: siden slutter sig til den og ville ellers vente i stilhed.
      void active.client.prefetchQuery({ ...read, ...READ_NOW });
    }
    return true;
  };
}

export const prefetchPage = createPrefetcher(appRuntime);

// Gemmer spilleren noget (også "Træn nu"), er en ubrugt forudhentning måske fra før gemmet.
if (typeof window !== "undefined") onWrite(() => dropPrefetched(appRuntime().client));
