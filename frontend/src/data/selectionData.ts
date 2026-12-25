import { onSelectionChanged } from "../lib/selectionChanged.ts";
import { DataError, record, type DataRecord } from "./apiQuery.ts";
import { visitStart, isFresh } from "./pageRead.ts";
import { queryKeys } from "./queryKeys.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";
import { apiRead, appRuntime } from "./useDataScope.ts";

// #9392: løbets udtagelse i datalaget. Ét svar pr. løb, delt mellem løbssidens panel, Race Centre og
// forudhentningen (samme nøgle). Panelet ejer selv sin kladde (raceSelectionDraft.js); her bor kun
// serverens svar.

export function selectionQuery(runtime: DataRuntime, scope: DataScope, raceId: string) {
  return {
    queryKey: queryKeys.race.teamEntry(scope, raceId),
    queryFn: apiRead(runtime, scope, `/api/races/${raceId}/selection`, record, { source: "race-selection" }),
  };
}

// Aktiv, så snart nogen kan huske en udtagelse. Runtime oprettes først, når der er noget at glemme.
if (typeof window !== "undefined") onSelectionChanged(() => forgetSelections(appRuntime()));

/** Vent på, at login er afklaret (et direkte link kan åbne panelet før det). */
function signedInScope(runtime: DataRuntime): Promise<DataScope> {
  if (runtime.scope().ready) return Promise.resolve(runtime.scope());
  return new Promise((resolve) => {
    const stop = runtime.subscribe(() => {
      if (!runtime.scope().ready) return;
      stop();
      resolve(runtime.scope());
    });
  });
}

/** Hvilket login et svar hører til. Gives med til `rememberSelection`. */
export function selectionLogin(runtime = appRuntime()): number {
  return runtime.scope().generation;
}

/** Glem alle huskede udtagelser for det login, der er inde nu. */
export function forgetSelections(runtime: DataRuntime): void {
  const prefix = queryKeys.race.teamEntry(runtime.scope());
  void runtime.client.invalidateQueries({ queryKey: prefix, refetchType: "active" });
  runtime.client.removeQueries({ queryKey: prefix, type: "inactive" });
}

/** Det sidst sete svar for løbet i dette login, eller null. */
export function rememberedSelection(raceId: string, runtime = appRuntime()): DataRecord | null {
  const scope = runtime.scope();
  return scope.viewerId === null ? null : runtime.client.getQueryData<DataRecord>(queryKeys.race.teamEntry(scope, raceId)) ?? null;
}

/**
 * Gem panelets tilstand efter et gem, så næste besøg åbner på den. Er login skiftet, siden panelet
 * hentede sit svar, gemmes intet.
 */
export function rememberSelection(raceId: string, data: DataRecord, login: number, runtime = appRuntime()): void {
  const scope = runtime.scope();
  if (scope.viewerId === null || scope.generation !== login) return;
  runtime.client.setQueryData(queryKeys.race.teamEntry(scope, raceId), data);
}

/**
 * Hent udtagelsen frisk. `visit: true` må bruge en forudhentning lavet til netop dette besøg; efter
 * en ændring hentes altid forfra. Kaster ved fejl.
 */
export async function readSelection(raceId: string, { visit = false } = {}, runtime = appRuntime()): Promise<DataRecord> {
  const scope = await signedInScope(runtime);
  if (scope.viewerId === null) throw new DataError("unauthorized", 401);
  const query = selectionQuery(runtime, scope, raceId);
  const { client } = runtime;
  if (visit) {
    const start = visitStart(client, query.queryKey);
    if (isFresh(client, query.queryKey, start)) return client.getQueryData<DataRecord>(query.queryKey) as DataRecord;
  } else {
    // En læsning fra før ændringen må ikke blive svaret.
    await client.cancelQueries({ queryKey: query.queryKey, exact: true });
  }
  const read = () => client.fetchQuery({ ...query, staleTime: 0, retry: false, networkMode: "always" });
  try {
    return await read();
  } catch (error) {
    // Et svar fra serveren er endeligt. En læsning, som et gem et andet sted afbrød, tages om én gang.
    if (error instanceof DataError || runtime.scope().generation !== scope.generation) throw error;
    return read();
  }
}
