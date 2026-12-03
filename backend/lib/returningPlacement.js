// #8967 · Data for placeringen af et hjemvendt hold, ét sted for begge indgange:
// straks-comeback (comebackService.returnParkedTeam) og genindplacering ved
// sæsonskiftet (managerParking.unparkTeam). Selve reglen er ren og ligger i
// comebackPlacement.js.

import { pickReturningPool } from "./comebackPlacement.js";
import { countComebackSeniorRiders } from "./comebackSquad.js";
import { fetchAllRows } from "./supabasePagination.js";
import { withSeniorSquadScope } from "./squads.js";

// Kolonnerne pickReturningPool/pickNewManagerPool læser pr. hold.
export const PLACEMENT_TEAM_COLUMNS =
  "id, league_division_id, is_ai, is_bank, is_test_account, is_frozen, retired_at, pending_removal_at";

/**
 * Aktive og pensionerede seniorpuljer + alle placerede hold.
 * select("*") på puljerne: retired_at mangler måske i et ældre miljø og læses da som aktiv.
 * @param {any} supabase
 */
export async function loadPlacementInputs(supabase) {
  const { data: pools, error: poolsError } = await withSeniorSquadScope((senior) =>
    senior(supabase.from("league_divisions").select("*")));
  if (poolsError) throw new Error(`league_divisions: ${poolsError.message}`);
  const teams = await fetchAllRows(() => supabase
    .from("teams")
    .select(PLACEMENT_TEAM_COLUMNS)
    .order("id", { ascending: true }));
  return { pools: pools || [], teams: teams.filter((t) => t.league_division_id != null) };
}

/**
 * Den bedste (laveste tal) division holdet har kørt mindst ét løb i, i en tidligere
 * eller igangværende sæson. null uden historik.
 * @param {any} supabase
 * @param {string} teamId
 * @returns {Promise<number|null>}
 */
export async function loadBestRacedDivision(supabase, teamId) {
  const { data, error } = await supabase
    .from("season_standings")
    .select("division")
    .eq("team_id", teamId)
    .gt("races_completed", 0)
    .order("division", { ascending: true })
    .limit(1);
  if (error) throw new Error(`season_standings: ${error.message}`);
  const best = Number(data?.[0]?.division);
  return Number.isFinite(best) && best >= 1 ? best : null;
}

/**
 * Placering for et hjemvendt hold.
 *
 * @param {{ supabase: any, teamId: string, seasonNumber: number, clearSignup?: boolean,
 *           countOwnFn?: typeof countComebackSeniorRiders }} args
 *   clearSignup=false ved sæsonskiftet: kun kontrakter der rækker ind i den nye sæson tæller.
 * @returns {Promise<ReturnType<typeof pickReturningPool> & { bestDivision: number|null, ownSeniorRiders: number } | null>}
 */
export async function resolveReturningPlacement({
  supabase, teamId, seasonNumber, clearSignup = true, countOwnFn = countComebackSeniorRiders,
}) {
  const [bestDivision, ownSeniorRiders, inputs] = await Promise.all([
    loadBestRacedDivision(supabase, teamId),
    countOwnFn(supabase, { teamId, seasonNumber, clearSignup }),
    loadPlacementInputs(supabase),
  ]);
  const placement = pickReturningPool({ bestDivision, ownSeniorRiders, ...inputs });
  return placement ? { ...placement, bestDivision, ownSeniorRiders } : null;
}
