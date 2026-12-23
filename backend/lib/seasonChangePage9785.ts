// #9785: siden "Sæsonskiftet": det, et hold skal nå inden skiftet, og hvad der sker hvornår.
// Kun læsning. Ingen regel bor her: hvert tal kommer fra den funktion, sæsonskiftet selv bruger, og
// hvert tidspunkt fra kalenderen. Mangler noget, udelades det; der gættes aldrig en dato til en spiller.
// Svaret er nøgler, tal og tidspunkter. Teksterne bor i frontend (seasonChange.json).
import type { SupabaseClient } from "@supabase/supabase-js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { isHumanTeam } from "./humanTeamFilter.js";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { loadLockedSalesForTeam } from "./saleEscrowView6181.js";
import { readPlannedCutoverAt } from "./seasonCutoverStart9435.js";
import { isSeasonEndDivisionMovementSkipped } from "./seasonEndMovementFlag.js";
import { isSeasonFatigueResetEnabled, SEASON_FATIGUE_RESET } from "./seasonFatigueReset.js";
import { readSeasonFormResetConfig } from "./seasonFormReset.js";
import { readSeasonInjuryResetConfig } from "./seasonInjuryReset.js";
import { leavesBeforeWages } from "./seasonStartCash.ts";
import { buildSeasonSwitchSettlement, loadSeasonSwitchState, type SeasonSwitchState } from "./seasonSwitchState.ts";
import {
  fetchTransitionPhaseAnchors, resolveActiveSeasonTransitionBoundary, SEASON_TRANSITION_EARLY_RUN_TOLERANCE_MS,
} from "./seasonTransitionBoundary.js";
import { copenhagenDaysUntil } from "./seasonTransitionReminder7250.js";
import { isMidnightSettledDate, readTrainingMidnightFrom } from "./trainingMidnight.js";
import { TRAIN_NOW_FLAG_KEY } from "./trainNow.js";
import { isDailyWageMode, readWageDeductionMode } from "./wageDeductionConfig.js";
import {
  YOUTH_PLAN_SQUADS, youthTeamsForSeason, type RiderRow, type TeamRow, type YouthSeasonState,
} from "./youthSeasonState8931.ts";
import type { YouthSquad } from "./youthSeasonGroups8931.ts";

export const SEASON_CHANGE_PAGE_FLAG = "season_change_page_9785";
/** Under en uge, så en ugedag på siden ("lørdag kl. 17:00") kun kan betyde én dato. */
export const VISIBLE_DAYS_BEFORE = 6;
/** Grupperne lægges om lige efter skiftet til sæson 7, og kun der koster "Kun træning" pladsen (#8931). */
export const YOUTH_REGROUP_SEASON = 7;
/** #8875: tændt fortsætter auktionerne hen over skiftet. Slukket slutter de alle før det. */
const AUCTIONS_CROSS_SEASON_FLAG = "auctions_cross_season_8875";
const DAY_MS = 24 * 60 * 60 * 1000;

export type SeasonChangeTodo =
  | { key: "contracts"; count: number }
  | { key: "youth_riders"; squad: YouthSquad; riders: number; needed: number }
  | { key: "youth_train_only"; squad: YouthSquad }
  | { key: "wages"; missing: number; emergency_loan: boolean };

export interface SeasonChangeTimeline {
  train_now: boolean;
  divisions: boolean;
  form_target: number | null;
  fatigue_start: number | null;
  injuries_cleared: boolean;
  wages_paid: boolean;
  auctions_continue: boolean;
  midnight_training: boolean;
  /** Dagen efter skiftet, når kalenderen ikke har et eneste løb den dag. */
  race_free_day: string | null;
  youth_groups_ready: boolean;
  first_race_at: string | null;
  first_junior_race_at: string | null;
}

export type SeasonChangeStatus =
  | { visible: false }
  | { visible: true; started: boolean; change_at: string; from_season: number; to_season: number };

/** `todo` er null, når holdets tal ikke kunne hentes. En tom liste betyder, at holdet har styr på det hele. */
export type SeasonChangePage =
  | { visible: false }
  | (Extract<SeasonChangeStatus, { visible: true }> & { todo: SeasonChangeTodo[] | null; timeline: SeasonChangeTimeline });

type Instant = Date | string | null;

/** Vises siden nu, og er fristen udløbet? */
export function seasonChangeWindow({ plannedAt, now, lastCompletedAt = null, inProgressSince = null }: {
  plannedAt: Date | null; now: Date; lastCompletedAt?: Instant; inProgressSince?: Instant;
}): { visible: boolean; started: boolean } {
  const closed = { visible: false, started: false };
  if (!plannedAt || copenhagenDaysUntil(plannedAt, now) > VISIBLE_DAYS_BEFORE) return closed;
  const boundary = resolveActiveSeasonTransitionBoundary({
    plannedAt: plannedAt.toISOString(), lastCompletedAt, inProgressSince, now,
  });
  return boundary ? { visible: true, started: boundary.getTime() <= now.getTime() } : closed;
}

interface SeasonRow { id: string; number: number; start_date: string | null }

/** Status kan ikke bruges: midt i et skifte er to sæsoner aktive. Den nye begynder tidligst på skiftets dag. */
export function seasonsAround(seasons: SeasonRow[], plannedAt: Date): { from: number; to: number; toId: string | null } {
  const changeDay: string = copenhagenDateString(plannedAt);
  const begun = seasons.filter((s) => s.start_date !== null && s.start_date < changeDay).map((s) => Number(s.number));
  if (begun.length === 0) throw new Error(`#9785: ingen sæson er begyndt før skiftet ${changeDay}`);
  const from = Math.max(...begun), to = from + 1;
  return { from, to, toId: seasons.find((s) => Number(s.number) === to)?.id ?? null };
}

/** Kontrakter, spilleren selv kan forlænge: ikke den, der stopper, er solgt eller allerede venter på at forlade holdet. */
export function contractsEnding({ currentSeasonNumber, riders, retiringRiderIds, waitingReleaseRiderIds }:
  Pick<SeasonSwitchState, "currentSeasonNumber" | "riders" | "retiringRiderIds" | "waitingReleaseRiderIds">): number {
  if (currentSeasonNumber === null) throw new Error("#9785: den aktive sæson kendes ikke");
  return riders.filter((rider) => leavesBeforeWages(rider, currentSeasonNumber)
    && !retiringRiderIds.has(rider.id) && !waitingReleaseRiderIds.has(rider.id)).length;
}

/**
 * Trupper, der har en plads i ungdomsløbene i dag og ikke kan køre i den nye sæson, hvis intet ændres.
 * En købt rytter, der venter på levering, tæller hos køberen, når kontrakten når ind i den nye sæson.
 */
export function youthTodo(state: YouthSeasonState, teamId: string): SeasonChangeTodo[] {
  const riders = state.riders.map((r) => (r.pending_team_id === null ? r : { ...r, team_id: r.pending_team_id, pending_team_id: null }));
  return YOUTH_PLAN_SQUADS.flatMap((squad): SeasonChangeTodo[] => {
    const team = youthTeamsForSeason({ ...state, riders }, squad).find((t) => t.id === teamId);
    if (!team || team.isAi || team.poolId === null) return [];
    return [
      ...(team.riders < MIN_RACE_ENTRIES ? [{ key: "youth_riders" as const, squad, riders: team.riders, needed: MIN_RACE_ENTRIES }] : []),
      ...(team.trainOnly && state.targetSeason === YOUTH_REGROUP_SEASON ? [{ key: "youth_train_only" as const, squad }] : []),
    ];
  });
}

interface Settlement {
  starting_balance: number | null;
  steps: ReadonlyArray<{ key: string; amount: number | null; balance_after: number }>;
}

/**
 * Det, der mangler, når lønnen er betalt: nødlånet plus det, balancen ender under nul. Null = holdet kan betale.
 * Kaster, når regnestykket ikke kendes, så et gæt aldrig når en spiller.
 */
export function wageGap({ starting_balance, steps }: Settlement): { missing: number; emergency_loan: boolean } | null {
  const salary = steps.find((s) => s.key === "salary");
  if (starting_balance === null || !salary) throw new Error("#9785: holdets tal ved skiftet kendes ikke");
  if (!salary.amount) return null; // ingen løn at betale, så en balance under nul er en anden sag
  const loan = steps.find((s) => s.key === "emergency_loan")?.amount ?? 0;
  const missing = loan + Math.max(0, -salary.balance_after);
  return missing > 0 ? { missing, emergency_loan: loan > 0 } : null;
}

type FirstStages = Record<"senior" | YouthSquad, string | null>;

export function seasonChangeTimeline({
  changeAt, toSeason, trainNow, divisionsMove, form, fatigueReset, injuryMode, dailyWages, auctionsContinue, midnightFrom, firstStages,
}: {
  changeAt: Date; toSeason: number; trainNow: boolean; divisionsMove: boolean;
  form: { mode: string; decayTarget: number; baselineValue: number };
  fatigueReset: boolean; injuryMode: string; dailyWages: boolean; auctionsContinue: boolean;
  midnightFrom: string | null; firstStages: FirstStages;
}): SeasonChangeTimeline {
  const changeDay: string = copenhagenDateString(changeAt);
  const dayAfter = new Date(Date.parse(`${changeDay}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  const racingDays = Object.values(firstStages).filter((value) => value !== null).map((value) => copenhagenDateString(new Date(value)));
  // Uden en kalender for den nye sæson loves ingen løbsfri dag.
  const raceFreeDay = racingDays.length > 0 && racingDays.every((day) => day > dayAfter) ? dayAfter : null;
  return {
    train_now: trainNow,
    divisions: divisionsMove,
    form_target: form.mode === "decay" ? form.decayTarget : form.mode === "baseline" ? form.baselineValue : null,
    fatigue_start: fatigueReset ? SEASON_FATIGUE_RESET.SEASON_START_FATIGUE : null,
    injuries_cleared: injuryMode === "clear",
    wages_paid: !dailyWages,
    auctions_continue: auctionsContinue,
    midnight_training: isMidnightSettledDate(changeDay, midnightFrom),
    race_free_day: raceFreeDay,
    // Grupperne lægges om efter skiftet med ejerens eget ja, så linjen er et løfte. Uden ungdommens kalender kan de slet
    // ikke lægges om (docs/runbooks/youth-season-groups.md), og så loves der intet.
    youth_groups_ready: toSeason === YOUTH_REGROUP_SEASON && raceFreeDay !== null && firstStages.u23 !== null && firstStages.junior !== null,
    first_race_at: firstStages.senior,
    first_junior_race_at: firstStages.junior,
  };
}

// ---------------------------------------------------------------- læsning

async function rowsOf<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(`#9785: ${what}: ${error.message}`);
  return (data ?? []) as T[];
}

async function readChange(supabase: SupabaseClient, now: Date) {
  const plannedAt: Date | null = await readPlannedCutoverAt(supabase);
  if (!plannedAt) return null;
  // Loggen afgør først noget fra et døgn før tiden, så indtil da spares opslaget.
  const near = plannedAt.getTime() - now.getTime() <= SEASON_TRANSITION_EARLY_RUN_TOLERANCE_MS;
  const window = seasonChangeWindow({ plannedAt, now, ...(near ? await fetchTransitionPhaseAnchors(supabase) : {}) });
  if (!window.visible) return null;
  // pagination-safe: én række pr. sæson
  const seasons = await rowsOf<SeasonRow>(supabase.from("seasons").select("id, number, start_date"), "seasons");
  return { plannedAt, started: window.started, ...seasonsAround(seasons, plannedAt) };
}
type Change = NonNullable<Awaited<ReturnType<typeof readChange>>>;

const statusOf = ({ plannedAt, started, from, to }: Change) => ({
  visible: true as const, started, change_at: plannedAt.toISOString(), from_season: from, to_season: to,
});

/** Det lille svar bag linjen på forsiden og i kalenderen. */
export async function loadSeasonChangeStatus(supabase: SupabaseClient, { now }: { now: Date }): Promise<SeasonChangeStatus> {
  const change = await readChange(supabase, now);
  return change ? statusOf(change) : { visible: false };
}

async function firstStageAt(supabase: SupabaseClient, seasonId: string | null, squad: string, after: Date): Promise<string | null> {
  if (!seasonId) return null;
  const [first] = await rowsOf<{ scheduled_at: string }>(supabase.from("race_stage_schedule")
    .select("scheduled_at, races!inner(season_id, squad)").eq("races.season_id", seasonId).eq("races.squad", squad)
    .gt("scheduled_at", after.toISOString()).order("scheduled_at", { ascending: true }).limit(1), "race_stage_schedule");
  return first?.scheduled_at ?? null;
}

async function loadTimeline(supabase: SupabaseClient, { plannedAt, to, toId }: Change, isBetaTester: boolean): Promise<SeasonChangeTimeline> {
  const [trainNow, movementSkipped, form, fatigueReset, injury, wageMode, auctionsContinue, midnightFrom, senior, u23, junior] = await Promise.all([
    readFlagStage(supabase, TRAIN_NOW_FLAG_KEY).then((stage) => evaluateFlagStage(stage, { isBetaTester })),
    isSeasonEndDivisionMovementSkipped(supabase),
    readSeasonFormResetConfig(supabase, { strict: true }),
    isSeasonFatigueResetEnabled(supabase),
    readSeasonInjuryResetConfig(supabase, { strict: true }),
    readWageDeductionMode(supabase),
    // strict: en læsefejl må ikke blive til "slukket", for så ville siden love de gamle regler.
    readFlagStage(supabase, AUCTIONS_CROSS_SEASON_FLAG, { strict: true }).then((stage) => evaluateFlagStage(stage)),
    readTrainingMidnightFrom(supabase),
    ...["senior", "u23", "junior"].map((squad) => firstStageAt(supabase, toId, squad, plannedAt)),
  ]);
  return seasonChangeTimeline({
    changeAt: plannedAt, toSeason: to, trainNow, divisionsMove: !movementSkipped, form, fatigueReset, injuryMode: injury.mode,
    dailyWages: isDailyWageMode(wageMode), auctionsContinue, midnightFrom, firstStages: { senior, u23, junior },
  });
}

/** Ét holds rækker i samme form som ungdomsplanens egen læsning. Skader og stilling bruges ikke til en managers plads. */
async function loadTeamYouthState(supabase: SupabaseClient, { teamId, from, to, now }: {
  teamId: string; from: number; to: number; now: Date;
}): Promise<YouthSeasonState> {
  // De fire sidste bruges til lønnen for købte ryttere, se afterDeliveries.
  const riderColumns = "id, team_id, squad, birthdate, is_retired, pending_team_id, contract_end_season, "
    + "is_academy, salary, prize_earnings_bonus, current_production_value";
  const [teams, owned, bought, pools, optOuts] = await Promise.all([
    rowsOf<TeamRow>(supabase.from("teams")
      .select("id, is_ai, is_bank, is_frozen, is_test_account, parked_at, retired_at, pending_removal_at, u23_league_division_id, junior_league_division_id")
      .eq("id", teamId).limit(1), "teams"),
    // pagination-safe: ét holds ryttere, højst 60 (CLUB_RIDER_CAP)
    rowsOf<RiderRow>(supabase.from("riders").select(riderColumns).eq("team_id", teamId).eq("is_retired", false), "riders"),
    // pagination-safe: ét holds køb, der venter på levering
    rowsOf<RiderRow>(supabase.from("riders").select(riderColumns).eq("pending_team_id", teamId).eq("is_retired", false), "riders"),
    // pagination-safe: under tyve ungdomsgrupper
    rowsOf<{ id: number; squad: YouthSquad; pool_index: number }>(supabase.from("league_divisions").select("id, squad, pool_index")
      .in("squad", [...YOUTH_PLAN_SQUADS]).is("retired_at", null), "league_divisions"),
    // pagination-safe: højst én række pr. trup
    rowsOf<{ squad: string }>(supabase.from("team_youth_race_opt_outs").select("squad").eq("team_id", teamId), "team_youth_race_opt_outs"),
  ]);
  return {
    today: copenhagenDateString(now), activeSeason: from, targetSeason: to, teams, riders: [...owned, ...bought],
    pools: pools.map((p) => ({ id: p.id, index: p.pool_index, squad: p.squad })),
    trainOnly: new Set(optOuts.map((o) => `${teamId}|${o.squad}`)),
    seasonNumberById: new Map(), injuredIds: new Set(), leavingIds: new Set(), standings: [],
  };
}

/**
 * Skiftet begynder først, når alle handler er leveret (listSeasonCutoverBlockers): den solgte rytter er væk, hans låste
 * penge er udbetalt, og den købte er på holdet.
 */
export function afterDeliveries({ team, riders, ...rest }: SeasonSwitchState, bought: RiderRow[], lockedSales: number): SeasonSwitchState {
  return {
    ...rest,
    team: { ...team, balance: team.balance == null ? null : Number(team.balance) + lockedSales },
    riders: [...riders.filter((r) => !r.pending_team_id), ...bought.map((r) => ({ ...r, pending_team_id: null }))],
  };
}

type Deps = {
  loadSwitchState?: typeof loadSeasonSwitchState;
  settle?: (state: SeasonSwitchState) => Settlement;
};

async function loadTodo({ supabase, teamId, from, to, now, loadSwitchState = loadSeasonSwitchState, settle = buildSeasonSwitchSettlement }: Deps & {
  supabase: SupabaseClient; teamId: string; from: number; to: number; now: Date;
}): Promise<SeasonChangeTodo[]> {
  const [state, youth, lockedSales] = await Promise.all([
    loadSwitchState({ supabase, teamId }), loadTeamYouthState(supabase, { teamId, from, to, now }), loadLockedSalesForTeam(supabase, teamId, { now }),
  ]);
  if (!state || state.currentSeasonNumber !== from) throw new Error(`#9785: holdets sæson er ikke ${from}`);
  if (!isHumanTeam(youth.teams[0])) return []; // et frosset hold og en testkonto har ikke noget at nå
  const contracts = contractsEnding(state);
  const bought = youth.riders.filter((r) => r.pending_team_id === teamId);
  const gap = wageGap(settle(afterDeliveries(state, bought, lockedSales.total)));
  return [
    ...(contracts > 0 ? [{ key: "contracts" as const, count: contracts }] : []),
    ...youthTodo({ ...youth, leavingIds: state.waitingReleaseRiderIds as Set<string> }, teamId),
    ...(gap ? [{ key: "wages" as const, ...gap }] : []),
  ];
}

/** Hele siden. Fejler holdets egne tal, vises rækkefølgen stadig, og `todo` er null. */
export async function loadSeasonChangePage({ supabase, teamId, isBetaTester, now, reportError, ...deps }: Deps & {
  supabase: SupabaseClient; teamId: string | null; isBetaTester: boolean; now: Date; reportError: (error: unknown) => void;
}): Promise<SeasonChangePage> {
  const change = await readChange(supabase, now);
  if (!change) return { visible: false };
  const [timeline, todo] = await Promise.all([
    loadTimeline(supabase, change, isBetaTester),
    change.started || !teamId ? [] : loadTodo({ supabase, teamId, from: change.from, to: change.to, now, ...deps }).catch((error: unknown) => {
      // best-effort: fejlen meldes, og siden siger selv, at holdets linjer mangler.
      reportError(error);
      return null;
    }),
  ]);
  return { ...statusOf(change), todo, timeline };
}
