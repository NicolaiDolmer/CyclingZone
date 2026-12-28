// #9723 · Løbscenterets data gennem det fælles datalag (docs/FRONTEND_DATA_RULES.md).
//
// To skridt til første visning: hold, dagens etaper og divisioner samtidig, derefter
// dagens løb og holdets egne ryttere samtidig. Udtagelse, etapeprofil og næste løb
// hentes bagefter og kun, når de vises. Det samme gælder top 3 og holdets egne placeringer,
// som kun hentes for løb, der er afsluttet for spilleren.
import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { supabase } from "../lib/supabase.ts";
import { copenhagenDayKey, copenhagenDayRange } from "../lib/raceCentre.js";
import { GROUP_CLOSED_EMBED } from "../lib/closedGroupRaces.ts";
import { isStageRaceType, planRaceResultQueries, type RaceResultType } from "../lib/raceWinnerResultType.ts";
import { readAll } from "../lib/readAll.ts";
import { isMissingRetiredAtColumnError } from "../lib/seniorScope.ts";
import { STAGE_PROFILE_COLUMNS } from "../components/race/stagePageV2/stageProfilesQuery.ts";
import type { StageProfile } from "../components/race/stagePageV2/stagePageV2Model.ts";
import { canRide, raceKey, squadOf, stageResult, waitingRaceIds, type CentreRace, type CentreSlot, type ResultAnswer, type ResultRow, type SelectionStatus, type SquadKey, type StageResult } from "../components/race/centre/raceCentreModel.ts";
import { selectionQuery } from "./selectionData.ts";
import { joinSlots, NO_ROWS, parseSelection, nonStarters, ridingDivisions, toSlot, type EntryRow, type IncidentRow, type OwnRows, type RaceRow, type SlotRow, type TeamRow } from "./raceCentreRows.ts";
import { sameScopePlaceholder } from "./dashboardQueryPolicy.ts";
import { queryKeys } from "./queryKeys.ts";
import { queryOptions } from "./queryPolicy.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";
import { useDataScope } from "./useDataScope.ts";

const RACE_COLUMNS = `id, name, stages, stages_completed, status, race_type, league_division_id, squad, cancel_reason, ${GROUP_CLOSED_EMBED}` as const;
/** Så mange kommende etaper læses ad gangen, til et løb, holdet kan køre med i, er fundet. */
const NEXT_LOOKAHEAD = 60;
/** Så længe efter en start hentes holdets ryttere igen: assistenten kan fylde op, og en syg kan blive hjemme. */
const START_WINDOW_MS = 10 * 60_000;

export interface CentreDivision { id: number; label: string | null; squad: SquadKey }
interface Answer { data: unknown; error: unknown }

function rowsOf<T>(res: Answer): T[] {
  if (res.error) throw res.error;
  return (res.data ?? []) as T[];
}

/** Læser bag datalagets hegn: et svar efter et kontoskift eller en skrivning kasseres. */
function fenced<T>(runtime: DataRuntime, scope: DataScope, read: (signal: AbortSignal) => Promise<T>): (context: { signal: AbortSignal }) => Promise<T> {
  return async ({ signal }: { signal: AbortSignal }): Promise<T> => {
    const revision = await runtime.beforeRead(signal);
    const answer = await read(signal);
    runtime.assertReadCurrent(scope, revision);
    return answer;
  };
}

const NO_SQUADS: string[] = [];
const YOUTH_SQUADS: string[] = ["u23", "junior"];
const NO_DIVISIONS: CentreDivision[] = [];
/** Holdets egne ryttere, udgåede og afmeldinger i netop disse etapers løb. En udtagelse bliver
 * stående, når rytteren udgår eller ikke starter, så de læses for sig, og kun i løb, der er begyndt. */
async function readOwnRows(teamId: string, stages: readonly SlotRow[], nowMs: number, signal: AbortSignal): Promise<OwnRows> {
  if (!stages.length) return NO_ROWS;
  const raceIds = [...new Set(stages.map((s) => s.race_id))];
  const startedToday = new Set(stages.filter((s) => s.stage_number === 1 && Date.parse(s.scheduled_at) <= nowMs).map((s) => s.race_id));
  const firstStageShown = new Set(stages.filter((s) => s.stage_number === 1).map((s) => s.race_id));
  const startedEarlier = new Set(stages.filter((s) => s.stage_number > 1 && !firstStageShown.has(s.race_id)).map((s) => s.race_id));
  const readRiders = async () => {
    // pagination-safe: ét hold og kun de viste løb (højst løb x en løbstrup).
    const entries = rowsOf<EntryRow>(await supabase.from("race_entries").select("race_id, rider_id, rider:riders(rider_condition(injured_until))").eq("team_id", teamId).in("race_id", raceIds).abortSignal(signal));
    const riders = entries.map(({ race_id, rider_id }) => ({ race_id, rider_id }));
    const begun = entries.filter((r) => startedToday.has(r.race_id) || startedEarlier.has(r.race_id));
    if (!begun.length) return { riders, abandons: [] };
    const begunRaces = [...new Set(begun.map((r) => r.race_id))];
    const begunRiders = [...new Set(begun.map((r) => r.rider_id))];
    // Hændelser og resultater læses EFTER skaderne ovenfor: begge skrives før den skade, et styrt
    // eller træningen bagefter giver, så en rytter, der startede, kan aldrig ligne en, der ikke gjorde.
    const [incidentRes, firstStageRes] = await Promise.all([
      // pagination-safe: kun holdets egne ryttere i de løb, de er i gang med.
      supabase.from("race_incidents").select("race_id, rider_id, stage_number, kind, outcome").in("race_id", begunRaces).in("rider_id", begunRiders).abortSignal(signal),
      // pagination-safe: højst én række pr. egen rytter pr. løb: et etapeløbs 1. etape står som
      // "stage", et endagsløb kun som "gc" (#5601). Placeringen hentes ikke.
      supabase.from("race_results").select("race_id, rider_id").in("result_type", ["stage", "gc"]).eq("stage_number", 1)
        .in("race_id", begunRaces).in("rider_id", begunRiders).abortSignal(signal),
    ]);
    const incidents = rowsOf<IncidentRow>(incidentRes);
    const absent = nonStarters(begun, incidents, rowsOf<{ race_id: string; rider_id: string | null }>(firstStageRes), startedToday, copenhagenDayKey(nowMs) ?? "");
    return { riders, abandons: [...incidents.filter((i) => i.outcome === "abandon"), ...absent] };
  };
  const [own, withdrawals] = await Promise.all([
    readRiders(),
    // pagination-safe: ét hold, højst én række pr. vist løb.
    supabase.from("race_withdrawals").select("race_id, withdrawn_reason").eq("team_id", teamId).in("race_id", raceIds).abortSignal(signal),
  ]);
  return { ...own, withdrawals: rowsOf(withdrawals) };
}

async function readDivisions(signal: AbortSignal): Promise<CentreDivision[]> {
  const read = (activeOnly: boolean) => {
    // pagination-safe: spillets divisioner (to cifre).
    const all = supabase.from("league_divisions").select("id, tier, pool_index, label, squad");
    return (activeOnly ? all.is("retired_at", null) : all).order("tier").order("pool_index").abortSignal(signal);
  };
  let res: Answer = await read(true);
  if (isMissingRetiredAtColumnError(res.error as { code?: string } | null)) res = await read(false);
  return rowsOf<{ id: number; label: string | null; squad: string | null }>(res).map((d) => ({ id: d.id, label: d.label, squad: squadOf(d.squad) }));
}

export type DayState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; slots: CentreSlot[]; divisions: CentreDivision[]; divisionsFailed: boolean; ownDivisionIds: number[] };

export function useCentreDay(nowMs: number): { day: DayState; reload: () => void } {
  const { runtime, scope, team, bootstrapLoading, error: teamError } = useDataScope();
  const signedIn = scope.ready && scope.viewerId !== null;
  const teamRow = team as TeamRow | null;
  const dayKey = copenhagenDayKey(nowMs);

  const schedule = useQuery({
    ...queryOptions("rare"),
    queryKey: queryKeys.raceCentre.schedule(dayKey),
    enabled: signedIn,
    queryFn: fenced(runtime, scope, async (signal) => {
      const range = copenhagenDayRange(nowMs);
      if (!range) return [];
      // pagination-safe: ét døgns etaper i hele spillet (to cifre).
      return rowsOf<SlotRow>(await supabase.from("race_stage_schedule").select("race_id, stage_number, scheduled_at")
        .gte("scheduled_at", new Date(range.startMs).toISOString())
        .lt("scheduled_at", new Date(range.endMs).toISOString())
        .order("scheduled_at").abortSignal(signal));
    }),
  }, runtime.client);
  const divisions = useQuery({
    // En lukket ungdomsgruppe kan åbnes igen midt i sæsonen (#10002).
    ...queryOptions("rare"),
    queryKey: queryKeys.raceCentre.divisions(),
    enabled: signedIn,
    queryFn: fenced(runtime, scope, readDivisions),
  }, runtime.client);
  const trainOnly = useQuery({
    ...queryOptions("rare"),
    queryKey: queryKeys.raceCentre.trainOnly(scope),
    enabled: signedIn && teamRow !== null,
    queryFn: fenced(runtime, scope, async (signal) =>
      // pagination-safe: højst to rækker pr. hold (U23 og junior).
      rowsOf<{ squad: string }>(await supabase.from("team_youth_race_opt_outs").select("squad").eq("team_id", teamRow?.id ?? "").abortSignal(signal)).map((r) => r.squad)),
  }, runtime.client);

  const raceIds = useMemo(() => [...new Set((schedule.data ?? []).map((r) => r.race_id))].sort(), [schedule.data]);
  const idKey = raceIds.join(",");
  // Er en starttid passeret, uden at etapen er skrevet færdig, spørges der igen til dagens
  // løb én gang i minuttet. Query holder pause, mens fanen er skjult.
  const isWaiting = (rows: RaceRow[] | undefined) => waitingRaceIds(joinSlots(schedule.data, rows, NO_ROWS), nowMs).length > 0;
  const races = useQuery<RaceRow[]>({
    ...queryOptions("live"),
    queryKey: queryKeys.raceCentre.races(idKey),
    enabled: signedIn && schedule.data !== undefined,
    refetchInterval: (query) => (isWaiting(query.state.data) ? 60_000 : false),
    queryFn: fenced(runtime, scope, async (signal) => (raceIds.length
      // pagination-safe: kun dagens løb (to cifre).
      ? rowsOf<RaceRow>(await supabase.from("races").select(RACE_COLUMNS).in("id", raceIds).abortSignal(signal))
      : [])),
  }, runtime.client);
  const justStarted = (schedule.data ?? []).some((s) => {
    const since = nowMs - Date.parse(s.scheduled_at);
    return since >= 0 && since < START_WINDOW_MS;
  });
  const own = useQuery({
    ...queryOptions("live"),
    queryKey: queryKeys.raceCentre.ownRows(scope, idKey),
    enabled: signedIn && schedule.data !== undefined && teamRow !== null,
    refetchInterval: justStarted || isWaiting(races.data) ? 60_000 : false,
    queryFn: fenced(runtime, scope, (signal) => readOwnRows(teamRow?.id ?? "", schedule.data ?? [], nowMs, signal)),
  }, runtime.client);

  const noTeam = !bootstrapLoading && teamRow === null && !teamError;
  const ownRows = noTeam ? NO_ROWS : own.data;
  // Mangler listen over divisioner eller træningsvalget, vises dagens løb alligevel. Uden listen siger
  // siden det og kan prøve igen. Uden træningsvalget regnes en ungdomstrup kun som kørende i de løb,
  // hvor den har ryttere: ellers kunne en trup, der kun træner, blive bedt om at udtage.
  const gaveUp = (q: { isError: boolean; isFetching: boolean }) => q.isError && !q.isFetching;
  const divisionsFailed = divisions.data === undefined && gaveUp(divisions);
  const divisionRows = divisions.data ?? (gaveUp(divisions) ? NO_DIVISIONS : undefined);
  const squads = noTeam ? NO_SQUADS : trainOnly.data ?? (gaveUp(trainOnly) ? YOUTH_SQUADS : undefined);
  const failed = Boolean(teamError) || [schedule, races, own].some((q) => q.isError && q.data === undefined && !q.isFetching);
  const day = useMemo((): DayState => {
    if (schedule.data && divisionRows && races.data && ownRows && squads) {
      return {
        status: "ready",
        divisions: divisionRows,
        divisionsFailed,
        ownDivisionIds: ridingDivisions(teamRow, squads),
        slots: joinSlots(schedule.data, races.data, ownRows),
      };
    }
    return { status: failed ? "error" : "loading" };
  }, [schedule.data, divisionRows, divisionsFailed, races.data, ownRows, squads, teamRow, failed]);

  // Ved midnat hentes en ny dag. Den gamle bliver stående, til den nye er klar, så siden ikke
  // tømmes, og en åben vælger ikke lukkes. Kun for den samme konto.
  const [kept, setKept] = useState<{ viewerId: string | null; day: DayState } | null>(null);
  if (day.status === "ready" && (kept?.day !== day || kept.viewerId !== scope.viewerId)) setKept({ viewerId: scope.viewerId, day });
  const shown = day.status === "loading" && signedIn && kept?.viewerId === scope.viewerId ? kept.day : day;

  const reload = () => {
    if (teamError) void runtime.resync(scope);
    for (const query of [schedule, divisions, races, own, trainOnly]) if (query.isError) void query.refetch();
  };
  return { day: shown, reload };
}

export type NextRaceState = { status: "loading" | "error" | "none" } | { status: "ready"; slot: CentreSlot };

/** Holdets næste løb efter nu. Spørges der kun til, når dagen ikke har flere løb. */
export function useNextOwnRace(divisionIds: readonly number[], enabled: boolean, nowMs: number): { next: NextRaceState; reload: () => void } {
  const { runtime, scope, team } = useDataScope();
  const teamId = (team as TeamRow | null)?.id ?? null;
  const possible = teamId !== null && divisionIds.length > 0;
  const query = useQuery({
    ...queryOptions("live"),
    queryKey: queryKeys.raceCentre.next(scope, divisionIds.join(",")),
    enabled: enabled && possible,
    queryFn: fenced(runtime, scope, async (signal): Promise<CentreSlot | null> => {
      const after = new Date().toISOString();
      for (let from = 0; ; from += NEXT_LOOKAHEAD) {
        const rows = rowsOf<SlotRow & { race: RaceRow }>(await supabase.from("race_stage_schedule")
          .select(`race_id, stage_number, scheduled_at, race:races!inner(${RACE_COLUMNS})`)
          .in("race.league_division_id", [...divisionIds])
          .gt("scheduled_at", after)
          .order("scheduled_at").order("race_id").order("stage_number")
          .range(from, from + NEXT_LOOKAHEAD - 1)
          .abortSignal(signal));
        // 0: alle etaper her er kommende, så ingen 1. etape er begyndt.
        const own = await readOwnRows(teamId ?? "", rows, 0, signal);
        const slots = rows.map((r) => toSlot(r, r.race, own));
        // Er løbets 1. etape ikke begyndt, kommer den før de andre og bliver selv fundet først.
        const found = slots.find((s) => canRide(s, [], 0));
        if (found) return found;
        if (rows.length < NEXT_LOOKAHEAD) return null;
      }
    }),
  }, runtime.client);
  // En fane kan stå åben, til det fundne løb er begyndt: så er det ikke længere det næste.
  const passed = query.data != null && query.data.scheduledMs <= nowMs;
  const { refetch } = query;
  useEffect(() => { if (enabled && passed) void refetch(); }, [enabled, passed, refetch]);
  const next: NextRaceState = !possible ? { status: "none" }
    : query.data && !passed ? { status: "ready", slot: query.data }
    : query.data === null ? { status: "none" }
    : { status: query.isError && !query.isFetching ? "error" : "loading" };
  return { next, reload: () => void query.refetch() };
}

/** Udtagelsens status pr. løb, hentet efter siden er tegnet. Et løb uden svar endnu mangler i svaret. */
export function useSelectionStatuses(raceIds: readonly string[]): ReadonlyMap<string, SelectionStatus | null> {
  const { runtime, scope, ready } = useDataScope();
  const idKey = [...new Set(raceIds)].join(",");
  // Samme liste som før giver samme forespørgsler: ellers ville hver tegning starte den næste.
  const { ids, queries } = useMemo(() => {
    const ids = idKey ? idKey.split(",") : [];
    return {
      ids,
      queries: ids.map((raceId) => ({
        ...queryOptions("live"),
        queryKey: queryKeys.race.teamEntry(scope, raceId),
        enabled: ready,
        // #9392: hele svaret huskes, så løbssidens udtagelse åbner med det samme; her vises kun status.
        queryFn: selectionQuery(runtime, scope, raceId).queryFn,
        select: parseSelection,
      })),
    };
  }, [idKey, runtime, scope, ready]);
  const results = useQueries({ queries }, runtime.client);
  return new Map(ids.flatMap((raceId, i): Array<[string, SelectionStatus | null]> => {
    const result = results[i];
    if (!result || (result.data === undefined && !result.isError)) return [];
    return [[raceId, result.data ?? null]];
  }));
}

interface GroupResults { rows: readonly ResultRow[]; answer: ResultAnswer; reload: () => void }

/** Resultaterne for enten etapeløb eller endagsløb. Hver har sit eget svar, så en fejl i det ene ikke skjuler det andet. */
function useGroupResults(finished: readonly CentreRace[], resultType: RaceResultType, teamId: string | null): GroupResults {
  const { runtime, scope } = useDataScope();
  const own = finished.filter((r) => isStageRaceType(r.raceType) === (resultType === "stage"));
  const group = planRaceResultQueries(own)[0];
  // Nøglen er parrene løb:etape. Løb og etapenumre hver for sig er de samme, når et løbs næste etape slutter
  // med et nummer, et andet løb allerede har kørt, og så blev resultatet aldrig hentet.
  const stageKey = own.map(raceKey).sort().join(",");
  const query = useQuery({
    ...queryOptions("live"),
    queryKey: queryKeys.raceCentre.results(scope, `${resultType}:${stageKey}`),
    enabled: scope.ready && scope.viewerId !== null && group !== undefined,
    placeholderData: sameScopePlaceholder(scope),
    queryFn: fenced(runtime, scope, async (signal): Promise<ResultRow[]> => {
      if (!group) return [];
      // Alle løb krydses med alle etapenumre, så svaret kan passere 1.000 rækker: læs side for side.
      return readAll<ResultRow>(() => {
        const read = supabase.from("race_results").select("id, race_id, stage_number, result_type, rank, rider_id, rider_name, team_id")
          .in("race_id", group.raceIds).in("stage_number", group.stageNumbers).eq("result_type", group.resultType);
        return (teamId ? read.or(`rank.lte.3,team_id.eq.${teamId}`) : read.lte("rank", 3)).abortSignal(signal);
      });
    }),
  }, runtime.client);
  const reload = () => void query.refetch();
  if (!group) return { rows: [], reload, answer: "ready" };
  if (query.data) return { rows: query.data, reload, answer: query.isPlaceholderData ? "updating" : "ready" };
  if (!query.isError) return { rows: [], reload, answer: "updating" };
  // Svaret fejlede: det, spilleren allerede har fået, bliver stående. Samme etape kan ligge i flere svar.
  const known = new Map(runtime.client.getQueriesData<ResultRow[]>({ queryKey: queryKeys.raceCentre.results(scope) })
    .flatMap(([, rows]) => rows ?? []).map((r) => [[r.race_id, r.stage_number, r.result_type, r.rank, r.rider_id].join(":"), r]));
  return { rows: [...known.values()], reload, answer: "failed" };
}

/** Top 3 og holdets egne placeringer i de viste, afsluttede etaper. `resultOf`: undefined = hentes stadig, null = fejl.
 * Ændrer listen sig, bliver de kendte resultater stående, både mens det nye svar hentes, og hvis det fejler. */
export function useStageResults(races: readonly CentreRace[]): { resultOf: (race: CentreRace) => StageResult | null | undefined; settled: boolean; failed: boolean; reload: () => void } {
  const { team } = useDataScope();
  const teamId = (team as TeamRow | null)?.id ?? null;
  const finished = races.filter((r) => r.state === "finished");
  const stages = useGroupResults(finished, "stage", teamId);
  const oneDay = useGroupResults(finished, "gc", teamId);
  const resultOf = (race: CentreRace) => {
    const { rows, answer } = isStageRaceType(race.raceType) ? stages : oneDay;
    return stageResult(rows, race, teamId, answer);
  };
  const results = finished.map(resultOf);
  return {
    resultOf,
    settled: !results.includes(undefined),
    failed: results.includes(null),
    reload: () => { for (const group of [stages, oneDay]) if (group.answer === "failed") group.reload(); },
  };
}

/** Etapens profil. undefined = hentes stadig, null = ingen profil. */
export function useStageProfile(raceId: string, stageNumber: number): StageProfile | null | undefined {
  const { runtime, scope } = useDataScope();
  const query = useQuery({
    ...queryOptions("static"),
    queryKey: queryKeys.raceCentre.profile(raceId, stageNumber),
    enabled: scope.ready && scope.viewerId !== null,
    queryFn: fenced(runtime, scope, async (signal) => rowsOf<StageProfile>(await supabase.from("race_stage_profiles")
      .select(STAGE_PROFILE_COLUMNS).eq("race_id", raceId).eq("stage_number", stageNumber).limit(1).abortSignal(signal))[0] ?? null),
  }, runtime.client);
  return query.isError ? null : query.data;
}
