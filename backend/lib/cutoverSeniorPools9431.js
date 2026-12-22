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
import { withSeniorSquadScope } from "./squads.js";
import { isRealManagerRow } from "./tierCalendarMaterializer.js";

/** @typedef {import("./economyEngine.js").PoolTree} PoolTree */
/** @typedef {import("./economyEngine.js").SeniorPoolRow & { label?: string | null }} CutoverPool */
/** @typedef {{ id: string, is_ai?: boolean, is_bank?: boolean, is_frozen?: boolean, is_test_account?: boolean, retired_at?: string | null, league_division_id: number | null }} CutoverTeam */
/** @typedef {"state_unreadable" | "switch_blocked" | "foreign_extra_pool" | "uncertain_moves" | "pool_managers_change"} CutoverStopCode */
/** @typedef {{ tier: number, seats: number, members: number, arrivals: number, worst: number, certainDepartures: number }} TierWorstCase */

/**
 * @param {CutoverStopCode} code
 * @param {unknown} cause
 */
function stop(code, cause) {
  return Object.assign(new SeasonOverflowPreflightError(cause), { code });
}

/**
 * Kør en læsning; fejler den, er tilstanden ukendt, og beregningen stopper.
 * @template T
 * @param {() => Promise<T>} read
 * @returns {Promise<T>}
 */
async function readOrStop(read) {
  try {
    return await read();
  } catch (error) {
    throw stop("state_unreadable", error);
  }
}

/** @param {CutoverPool} pool */
export const cutoverPoolName = (pool) => pool.label ?? `D${pool.tier} pool ${pool.pool_index}`;

/**
 * Det værste udfald pr. division, mens stillingen endnu kan ændre sig: alle mulige op- og
 * nedrykkere ind, og kun de hold ud, der forlader divisionen uanset resultaterne
 * (`certainDepartures`): når AI-holdene ikke kan fylde alle flyttepladser, må resten gå til
 * managerhold. En række, hvis hold ikke længere står i gruppen, kan også fylde en flytteplads
 * og tæller derfor ikke som en sikker afgang.
 *
 * @param {{ poolTree: PoolTree, teams: CutoverTeam[], standings: any[] }} input
 * @returns {TierWorstCase[]}
 */
export function worstCaseByTier({ poolTree, teams, standings }) {
  const pools = [...poolTree.byId.values()];
  const stats = new Map(pools.map((pool) => [pool.id, { members: 0, rows: 0, managerRows: 0, residentRows: 0 }]));
  /** @type {Map<string, number>} */
  const managerPool = new Map();
  for (const team of teams) {
    const pool = team.league_division_id == null ? null : stats.get(team.league_division_id);
    if (pool && !team.is_ai && !team.is_bank && team.retired_at == null) {
      pool.members++;
      managerPool.set(team.id, /** @type {number} */ (team.league_division_id));
    }
  }
  for (const row of standings) {
    const pool = stats.get(row.league_division_id);
    if (!pool) continue;
    pool.rows++;
    if (!row.team?.is_ai) pool.managerRows++;
    if (managerPool.get(row.team_id) === row.league_division_id) pool.residentRows++;
  }
  /** @type {Map<number, TierWorstCase>} */
  const byTier = new Map([...poolTree.poolsPerTier].map(([tier, count]) =>
    [tier, { tier, seats: count * POOL_TARGET_SIZE, members: 0, arrivals: 0, worst: 0, certainDepartures: 0 }]));
  for (const pool of pools) {
    const own = byTier.get(pool.tier);
    const { members, rows, managerRows, residentRows } = /** @type {{members: number, rows: number, managerRows: number, residentRows: number}} */ (stats.get(pool.id));
    const up = poolTree.parentOf(pool.id) == null ? 0 : PROMOTION_SLOTS;
    const down = poolTree.childrenOf(pool.id).length ? RELEGATION_SLOTS : 0;
    const managers = Math.max(members, managerRows);
    const above = byTier.get(pool.tier - 1);
    const below = byTier.get(pool.tier + 1);
    if (own) {
      own.members += members;
      const slots = rows > PROMOTION_SLOTS ? up + Math.min(down, rows - PROMOTION_SLOTS) : 0;
      own.certainDepartures += Math.max(0, slots - (rows - residentRows));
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
 *
 * @param {{ supabase: any, seasonId: string, seasonNumber: number }} input den AFGÅENDE sæson
 */
export async function projectCutoverSeniorPools({ supabase, seasonId, seasonNumber }) {
  const overflowEnabled = await readOrStop(() => readSeasonOverflowFlag(supabase));
  const movementSkipped = evaluateFlagStage(await readOrStop(() =>
    readFlagStageStrict(supabase, SEASON_END_SKIP_MOVEMENT_FLAG_KEY)));
  const poolTree = await readOrStop(() => buildPoolTree(supabase, { includeSignupOverflow: overflowEnabled }));
  /** @type {CutoverTeam[]} */
  const teams = await readOrStop(() => readAll(() => supabase.from("teams")
    .select("id, is_ai, is_bank, is_frozen, is_test_account, retired_at, league_division_id")));
  // Løbene læses FØR stillingen: er de alle kørt, er den stilling vi læser bagefter også den sidste.
  // Uden et eneste løb ved vi ikke, om stillingen er endelig.
  const races = await readOrStop(() => withSeniorSquadScope((senior) => readAll(() =>
    senior(supabase.from("races").select("id, status")).eq("season_id", seasonId))));
  const standingsFinal = races.length > 0 && races.every((/** @type {any} */ race) => race.status === "completed");
  // Samme orden som sæsonskiftet (flest point først, så id): rækkerne kommer i id-orden, og sort er
  // stabil. Uden point står rækken først, som i Postgres.
  /** @type {any[]} */
  const standings = await readOrStop(() => readAll(() => supabase.from("season_standings")
    .select("*, team:team_id(*)").eq("season_id", seasonId)));
  standings.sort((a, b) => ((b.total_points ?? Infinity) - (a.total_points ?? Infinity)) || 0);
  if (!standings.length) throw stop("state_unreadable", new Error("No season standings to project the cutover from"));

  /** @type {CutoverPool[]} */
  const pools = [...poolTree.byId.values()];
  const extraPools = pools.filter((pool) => pool.overflow_season_id != null);
  /** @type {"overflow" | "ordinary" | "consolidated" | "flag_off" | "movement_skipped"} */
  let source = overflowEnabled ? "ordinary" : "flag_off";
  /** @type {number[]} */
  let closingIds = [];
  /** @type {Array<{ teamId: string, toPoolId: number }>} */
  let moves = [];
  /** @type {TierWorstCase[]} */
  let worstCase = [];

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
      planDivisionEndMoves(standings.filter((/** @type {any} */ row) => row.division === division), division, poolTree));
  }

  const closing = new Set(closingIds);
  const remaining = pools.filter((pool) => !closing.has(pool.id));
  const movedTo = new Map(moves.map((move) => [move.teamId, move.toPoolId]));
  /** @type {Map<string, number>} */
  const destinations = new Map();
  /** @type {Map<number, number>} */
  const managersNow = new Map();
  /** @type {Map<number, number>} */
  const managersAfter = new Map();
  const add = (/** @type {Map<number, number>} */ counts, /** @type {number} */ id) => counts.set(id, (counts.get(id) ?? 0) + 1);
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
