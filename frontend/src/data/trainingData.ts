import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase.ts";
import { ABILITY_SELECT, flattenAbilities } from "../lib/abilities.js";
import { TrainingPlanWrites } from "../lib/instantFeedback.ts";
import { timeoutSignal } from "../lib/timeoutSignal.ts";
import { record, type DataRecord } from "./apiQuery.ts";
import { queryKeys } from "./queryKeys.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";
import { apiRead, useViewerScope } from "./useDataScope.ts";
import { usePageRead } from "./usePageRead.ts";

// #8389: Trænings svar i datalaget. Nøglerne er spillerbundne: serveren finder selv holdet, og
// runtime rydder dem ved både konto- og holdskift, så et andet login aldrig ser dem.

/** Køen af plan-gem er fælles for siderne: et gem fra Træning er også i gang på rytterens side. */
const writesByRuntime = new WeakMap<DataRuntime, { generation: number; writes: TrainingPlanWrites }>();
export function trainingWrites(runtime: DataRuntime, generation: number): TrainingPlanWrites {
  const known = writesByRuntime.get(runtime);
  if (known?.generation === generation) return known.writes;
  const writes = new TrainingPlanWrites();
  writesByRuntime.set(runtime, { generation, writes });
  return writes;
}

/** Et svar, der blev læst, mens et plan-gem var undervejs, må ikke lægge den gamle plan tilbage. */
export function keepNewerPlans(next: DataRecord, known: DataRecord | undefined, saved: ReadonlySet<string>): DataRecord {
  if (!known || saved.size === 0) return next;
  // Kun de ryttere, der gemmes på: resten kan være ændret på en anden enhed, og dér gælder svaret.
  const mine = (known.plans ?? {}) as DataRecord;
  const plans = Object.fromEntries(Object.entries((next.plans ?? {}) as DataRecord).filter(([id]) => !saved.has(id)));
  for (const id of saved) if (mine[id] !== undefined) plans[id] = mine[id];
  return { ...next, slots: known.slots, plans };
}

export function trainingQuery(runtime: DataRuntime, scope: DataScope) {
  const queryKey = queryKeys.training.me(scope);
  const read = apiRead(runtime, scope, "/api/training/me", record, { source: "training-me" });
  return {
    queryKey,
    queryFn: async (context: { signal?: AbortSignal }): Promise<DataRecord> => {
      const writes = trainingWrites(runtime, scope.generation);
      const revision = writes.revision;
      const next = await read(context);
      return keepNewerPlans(next, runtime.client.getQueryData<DataRecord>(queryKey), writes.savedSince(revision));
    },
  };
}

/** De dele af svaret, et gem retter på siden. Resten læses i lib/trainingView.ts. */
export type TrainingAnswer = DataRecord & { plans?: DataRecord; riderWeekPlans?: DataRecord };

export function useTrainingData() {
  const { runtime, scope } = useViewerScope();
  const page = usePageRead<TrainingAnswer>({ runtime, scope, ...trainingQuery(runtime, scope) });
  return { ...page, writes: trainingWrites(runtime, scope.generation) };
}

const ROSTER_TIMEOUT_MS = 15_000;

/** Holdets ryttere på Træning: samme opslag som før, nu husket mellem besøg. */
export function rosterQuery(runtime: DataRuntime, scope: DataScope) {
  return {
    queryKey: queryKeys.training.roster(scope),
    queryFn: async ({ signal }: { signal?: AbortSignal }): Promise<DataRecord[]> => {
      const revision = await runtime.beforeRead(signal);
      // Et opslag, der hænger, må ikke holde siden låst: så vises fejlen med "Prøv igen".
      const limit = timeoutSignal(ROSTER_TIMEOUT_MS);
      try {
        const team = await supabase.from("teams").select("id").eq("user_id", scope.viewerId ?? "").abortSignal(limit.signal).maybeSingle();
        if (team.error) throw team.error;
        if (!team.data) return [];
        // pagination-safe: ét holds trup.
        const { data, error } = await supabase
          .from("riders")
          .select(`id, firstname, lastname, birthdate, nationality_code, contract_end_season, primary_type, secondary_type, is_academy, squad, ${ABILITY_SELECT}`)
          .eq("team_id", team.data.id)
          .order("lastname")
          .abortSignal(limit.signal);
        if (error) throw error;
        runtime.assertReadCurrent(scope, revision);
        return ((data ?? []) as unknown as DataRecord[]).map(flattenAbilities) as DataRecord[];
      } finally { limit.dispose(); }
    },
  };
}

const NO_RIDERS: DataRecord[] = [];
export function useTrainingRoster() {
  const { runtime, scope } = useViewerScope();
  const { data, loading, fresh, failed, refreshFailed, reading, refresh } = usePageRead<DataRecord[]>({ runtime, scope, ...rosterQuery(runtime, scope) });
  return { riders: data ?? NO_RIDERS, ridersLoading: loading, fresh, failed: failed || refreshFailed, reading, refresh };
}

/**
 * Husk et lille svar, som ingen side abonnerer på. Uden abonnent rydder datalaget det efter 5 minutter,
 * også mens Træning er åben, så levetiden er uden udløb. Konto- og holdskift rydder det stadig.
 */
export function rememberForLogin<T>(runtime: DataRuntime, queryKey: readonly unknown[], value: T): void {
  runtime.client.getQueryCache().build(runtime.client, { queryKey, gcTime: Infinity });
  runtime.client.setQueryData(queryKey, value);
}

/** En lille ting på Træning, der huskes til næste besøg i samme login. */
function useRemembered<T>(name: "trainNow" | "raceNote") {
  const { runtime, scope } = useViewerScope();
  const { generation, viewerId } = scope;
  const read = useCallback(() => (viewerId === null ? undefined
    : runtime.client.getQueryData<T>(queryKeys.training[name]({ generation, viewerId, teamId: null, ready: true }))),
  [name, runtime, generation, viewerId]);
  const write = useCallback((status: T) => {
    if (viewerId === null || runtime.scope().generation !== generation) return;
    rememberForLogin(runtime, queryKeys.training[name]({ generation, viewerId, teamId: null, ready: true }), status);
  }, [name, runtime, generation, viewerId]);
  return useMemo(() => ({ read, write }), [read, write]);
}

/** "Træn nu"-knappens sidste svar, så et genbesøg ikke venter på det første tjek. Trykket tjekker selv igen. */
export const useRememberedTrainNow = <T>() => useRemembered<T>("trainNow");

/**
 * Prognosen til linjen om løb over fanerne. Mens besøgets egen er undervejs, vises linjen fra sidst, så
 * den ikke først kommer bagefter og skubber fanerne ned. Rytternes tal i fanerne bruger aldrig den gamle.
 */
export function useRaceNoteForecast<T>(forecast: T | null, waiting: boolean): T | null {
  const { read, write } = useRemembered<T | null>("raceNote");
  const [last] = useState(read);
  useEffect(() => { if (!waiting) write(forecast); }, [waiting, forecast, write]);
  return waiting ? forecast ?? last ?? null : forecast;
}
