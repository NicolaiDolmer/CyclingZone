// #9431: hvilke seniorpuljer findes EFTER sæsonskiftet?
//
// Kalenderen for næste sæson skrives før skiftet, og en ekstrapulje fra tilmeldingen (#9307)
// står aktiv, indtil skiftet lukker den. Kalenderen må ikke gætte: modulet her spørger
// sæsonskiftets egen beregning (processSeasonEnd's forhåndstjek i economyEngine.js) med de
// samme læsninger og de samme funktioner. Ingen regel er kopieret, og ingen pulje er nævnt
// ved navn. Kun SELECT.
//
// Kan svaret ikke gives sikkert, kastes en SeasonOverflowPreflightError med en `code`, så
// kalderen stopper i stedet for at planlægge mod et gæt.

import {
  buildPoolTree, hasConsolidatedSeasonOverflow, planDivisionEndMoves, projectSeasonOverflow,
  readSeasonOverflowFlag, SeasonOverflowPreflightError,
} from "./economyEngine.js";
import {
  FIRST_PROMOTION_RELEGATION_SEASON, POOL_TARGET_SIZE, PROMOTION_SLOTS, RELEGATION_SLOTS,
} from "./economyConstants.js";
import { poolHasCalendar } from "./divisionCalendarGenerator.js";
import { evaluateFlagStage, readFlagStageStrict } from "./featureStage.js";
import { readAll } from "./readAll.ts";
import { SEASON_END_SKIP_MOVEMENT_FLAG_KEY } from "./seasonEndMovementFlag.js";
import { SUNDAY_TRANSITION_FROM_SEASON } from "./seasonLookup.js";
import { withSeniorSquadScope } from "./squads.js";
import { isRealManagerRow } from "./tierCalendarMaterializer.js";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PoolTree, SeniorPoolRow } from "./economyEngine.js";

export type CutoverPool = SeniorPoolRow & { label?: string | null };
export type CutoverTeam = {
  id: string; is_ai?: boolean; is_bank?: boolean; is_frozen?: boolean; is_test_account?: boolean;
  retired_at?: string | null; league_division_id: number | null;
};
export type StandingRow = {
  team_id: string; league_division_id: number; division: number; total_points?: number | null;
  team?: { is_ai?: boolean } | null; [column: string]: unknown;
};
export type CutoverStopCode = "state_unreadable" | "switch_blocked" | "foreign_extra_pool" | "uncertain_moves" | "pool_managers_change";
export type TierWorstCase = {
  tier: number; seats: number; members: number; arrivals: number; worst: number; certainDepartures: number;
};
export type CutoverSource = "overflow" | "ordinary" | "consolidated" | "flag_off" | "movement_skipped";
type PoolStats = { members: number; others: number; rows: number; managerRows: number; residentRows: number };

function stop(code: CutoverStopCode, cause: unknown) {
  return Object.assign(new SeasonOverflowPreflightError(cause), { code });
}

/** Kør en læsning; fejler den, er tilstanden ukendt, og beregningen stopper. */
async function readOrStop<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw stop("state_unreadable", error);
  }
}

export const cutoverPoolName = (pool: CutoverPool): string => pool.label ?? `D${pool.tier} pool ${pool.pool_index}`;

/**
 * Det værste udfald pr. division, mens stillingen endnu kan ændre sig: alle mulige op- og
 * nedrykkere ind, og kun de hold ud, der forlader divisionen uanset resultaterne
 * (`certainDepartures`): når AI-holdene ikke kan fylde alle flyttepladser, må resten gå til
 * managerhold. En række, hvis hold ikke længere står i gruppen, kan også fylde en flytteplads.
 * Det kan et AI-hold uden række også, når stillingen genberegnes. Derfor tæller den største af
 * de to grupper imod de sikre afgange.
 */
export function worstCaseByTier({ poolTree, teams, standings }: {
  poolTree: PoolTree; teams: CutoverTeam[]; standings: StandingRow[];
}): TierWorstCase[] {
  const pools = [...poolTree.byId.values()];
  const stats = new Map<number, PoolStats>(pools.map((pool) => [pool.id, { members: 0, others: 0, rows: 0, managerRows: 0, residentRows: 0 }]));
  const managerPool = new Map<string, number>();
  for (const team of teams) {
    const poolId = team.league_division_id;
    const pool = poolId == null ? null : stats.get(poolId);
    if (poolId == null || !pool || team.retired_at != null) continue;
    if (team.is_ai || team.is_bank) {
      pool.others++;
    } else {
      pool.members++;
      managerPool.set(team.id, poolId);
    }
  }
  for (const row of standings) {
    const pool = stats.get(row.league_division_id);
    if (!pool) continue;
    pool.rows++;
    if (!row.team?.is_ai) pool.managerRows++;
    if (managerPool.get(row.team_id) === row.league_division_id) pool.residentRows++;
  }
  const byTier = new Map<number, TierWorstCase>([...poolTree.poolsPerTier].map(([tier, count]) =>
    [tier, { tier, seats: count * POOL_TARGET_SIZE, members: 0, arrivals: 0, worst: 0, certainDepartures: 0 }]));
  for (const pool of pools) {
    const own = byTier.get(pool.tier);
    const { members, others, rows, managerRows, residentRows } = stats.get(pool.id)!;
    const up = poolTree.parentOf(pool.id) == null ? 0 : PROMOTION_SLOTS;
    const down = poolTree.childrenOf(pool.id).length ? RELEGATION_SLOTS : 0;
    const managers = Math.max(members, managerRows);
    const above = byTier.get(pool.tier - 1);
    const below = byTier.get(pool.tier + 1);
    if (own) {
      own.members += members;
      const slots = rows > PROMOTION_SLOTS ? up + Math.min(down, rows - PROMOTION_SLOTS) : 0;
      own.certainDepartures += Math.max(0, slots - Math.max(rows - residentRows, others));
    }
    if (above) above.arrivals += Math.min(up, managers);
    if (below) below.arrivals += Math.min(down, managers);
  }
  return [...byTier.values()].sort((a, b) => a.tier - b.tier)
    .map((tier) => ({ ...tier, worst: tier.members + tier.arrivals - tier.certainDepartures }));
}

/**
 * Puljerne og managerholdene, som sæsonskiftet efterlader dem. Skriver intet.
 *
 * `source` siger, hvilken vej sæsonskiftet selv ville gå:
 *   overflow          ekstrapuljerne lukkes, og alle managerhold får plads i de ordinære
 *   ordinary          ingen ekstrapulje: almindelig op- og nedrykning, ingen pulje lukker
 *   consolidated      skiftet har allerede lukket ekstrapuljerne (genoptagelse efter et stop)
 *   flag_off          smart placering er slukket: skiftet lukker ingen pulje
 *   movement_skipped  op- og nedrykning er slukket for dette skifte: ingen pulje lukker
 *
 * `destinations` er stillingen lige efter op- og nedrykningen; parkering af inaktive hold og
 * en eventuel styrke-fordeling inden for divisionen kommer bagefter i sæsonskiftet.
 * `seasonId` og `seasonNumber` er den AFGÅENDE sæson.
 */
export async function projectCutoverSeniorPools({ supabase, seasonId, seasonNumber }: {
  supabase: SupabaseClient; seasonId: string; seasonNumber: number;
}) {
  const overflowEnabled = await readOrStop(() => readSeasonOverflowFlag(supabase));
  const movementSkipped = evaluateFlagStage(await readOrStop(() =>
    readFlagStageStrict(supabase, SEASON_END_SKIP_MOVEMENT_FLAG_KEY)));
  const poolTree = await readOrStop(() => buildPoolTree(supabase, { includeSignupOverflow: overflowEnabled }));
  const teams = await readOrStop(() => readAll<CutoverTeam>(() => supabase.from("teams")
    .select<string, CutoverTeam>("id, is_ai, is_bank, is_frozen, is_test_account, retired_at, league_division_id")));
  // Løbene læses FØR stillingen: er de alle kørt, er den stilling vi læser bagefter også den sidste.
  // Uden et eneste løb ved vi ikke, om stillingen er endelig.
  const races = await readOrStop(() => withSeniorSquadScope((senior) => readAll<{ id: string; status: string }>(() =>
    senior(supabase.from("races").select("id, status")).eq("season_id", seasonId))));
  const standingsFinal = races.length > 0 && races.every((race) => race.status === "completed");
  // Samme orden som sæsonskiftet (flest point først, så id): rækkerne kommer i id-orden, og sort er
  // stabil. Uden point står rækken først, som i Postgres.
  const standings = await readOrStop(() => readAll<StandingRow>(() => supabase.from("season_standings")
    .select("*, team:team_id(*)").eq("season_id", seasonId)));
  standings.sort((a, b) => ((b.total_points ?? Infinity) - (a.total_points ?? Infinity)) || 0);
  if (!standings.length) throw stop("state_unreadable", new Error("No season standings to project the cutover from"));

  const pools: CutoverPool[] = [...poolTree.byId.values()];
  const extraPools = pools.filter((pool) => pool.overflow_season_id != null);
  let source: CutoverSource = overflowEnabled ? "ordinary" : "flag_off";
  let closingIds: number[] = [];
  let moves: Array<{ teamId: string; toPoolId: number }> = [];
  let worstCase: TierWorstCase[] = [];

  if (movementSkipped) {
    source = "movement_skipped";
  } else if (extraPools.some((pool) => pool.overflow_season_id !== seasonId)) {
    throw stop("foreign_extra_pool", new Error("An active extra pool belongs to another season and is not closed by this cutover"));
  } else if (extraPools.length) {
    source = "overflow";
    // Samme spørgsmål som consolidate_signup_overflow selv stiller, før den lukker en pulje.
    const retirementOn = await readOrStop(async () => {
      const { data, error } = await supabase.rpc("ai_pool_retirement_enabled");
      if (error) throw error;
      return data;
    });
    if (retirementOn !== true) throw stop("switch_blocked", new Error("AI team retirement is off, so the cutover cannot close the extra pools"));
    let projection;
    try {
      projection = await projectSeasonOverflow({ supabase, standings, seasonNumber, poolTree });
    } catch (error) {
      throw stop("switch_blocked", error);
    }
    closingIds = projection.plan.extraPoolIds;
    moves = projection.plan.moves;
    if (!standingsFinal) {
      worstCase = worstCaseByTier({ poolTree, teams, standings });
      const tight = worstCase.filter((tier) => tier.worst > tier.seats);
      if (tight.length) {
        const detail = tight.map((t) => `D${t.tier}: ${t.members} managers + ${t.arrivals} possible arrivals - `
          + `${t.certainDepartures} certain departures = ${t.worst}, ${t.seats} seats`).join(" · ");
        throw stop("uncertain_moves", new Error(`The worst possible result does not fit: ${detail}. Run again after the last stage`));
      }
    }
  } else if (overflowEnabled && await readOrStop(() => hasConsolidatedSeasonOverflow(supabase, seasonId))) {
    source = "consolidated";
  } else if (seasonNumber >= FIRST_PROMOTION_RELEGATION_SEASON) {
    moves = [...poolTree.poolsPerTier.keys()].flatMap((division) =>
      planDivisionEndMoves(standings.filter((row) => row.division === division), division, poolTree));
  }

  const closing = new Set(closingIds);
  const remaining = pools.filter((pool) => !closing.has(pool.id));
  const movedTo = new Map(moves.map((move) => [move.teamId, move.toPoolId]));
  const destinations = new Map<string, number>();
  const managersNow = new Map<number, number>();
  const managersAfter = new Map<number, number>();
  const add = (counts: Map<number, number>, id: number) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const team of teams) {
    if (team.league_division_id == null || !poolTree.byId.has(team.league_division_id)) continue;
    const after = movedTo.get(team.id) ?? team.league_division_id;
    if (!team.is_ai && !team.is_bank && team.retired_at == null) destinations.set(team.id, after);
    // Samme dom som kalenderen selv bruger, når den afgør om en pulje har managere.
    if (!isRealManagerRow(team)) continue;
    add(managersNow, team.league_division_id);
    add(managersAfter, after);
  }

  // Kalenderen dømmer på managerne NU. Får en pulje sine første managere ved skiftet, ville den
  // stå uden løb; mister den alle, ville løbene ligge i en tom pulje.
  const changed = remaining.filter((pool) =>
    poolHasCalendar(pool.tier, managersNow.get(pool.id) ?? 0) !== poolHasCalendar(pool.tier, managersAfter.get(pool.id) ?? 0));
  if (changed.length) {
    throw stop("pool_managers_change", new Error(`Pools gain their first or lose their last manager at the cutover: ${changed.map(cutoverPoolName).join(", ")}`));
  }
  // Er stillingen ikke endelig, kan andre hold end de beregnede flytte. En pulje, der kun har løb
  // på grund af sine managere, skal derfor have flere managere, end der er flyttepladser ud.
  const canEmpty = standingsFinal || movementSkipped || source === "consolidated" ? [] : remaining.filter((pool) =>
    !poolHasCalendar(pool.tier, 0) && (managersNow.get(pool.id) ?? 0) <= PROMOTION_SLOTS + RELEGATION_SLOTS);
  if (canEmpty.length) {
    throw stop("uncertain_moves", new Error(`Pools could still lose their last manager: ${canEmpty.map(cutoverPoolName).join(", ")}. Run again after the last stage`));
  }

  return {
    source, standingsFinal, worstCase, destinations, managersAfter,
    closing: pools.filter((pool) => closing.has(pool.id)), remaining,
    retireIds: closing,
  };
}

/**
 * Grupper, som en ny kalender for `seasonNumber` skal springe over, fordi skiftet lukker dem.
 * Er den forrige sæson afsluttet, er skiftet sket, og grupperne er allerede lukket. Er den
 * hverken aktiv eller afsluttet, er svaret ukendt, og der kastes.
 */
export async function poolIdsClosedByCutover({ supabase, seasonNumber }: {
  supabase: SupabaseClient; seasonNumber: number;
}): Promise<number[]> {
  if (seasonNumber < SUNDAY_TRANSITION_FROM_SEASON) return [];
  const { data, error } = await supabase.from("seasons").select("id, number, status").eq("number", seasonNumber - 1).maybeSingle();
  if (error) throw stop("state_unreadable", error);
  if (data?.status === "completed") return [];
  if (data?.status !== "active") throw stop("state_unreadable", new Error(`Season ${seasonNumber - 1} is ${data?.status ?? "missing"}, so the cutover cannot be projected`));
  return [...(await projectCutoverSeniorPools({ supabase, seasonId: data.id, seasonNumber: data.number })).retireIds];
}
