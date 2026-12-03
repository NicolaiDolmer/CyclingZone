import { SENIOR_SQUAD_OR_FILTER } from "./racePoolCatalog.js";
import { STARTER_SQUAD, prepareComebackStarterRiders } from "./starterSquadAllocator.js";

/** @typedef {{ id: string, parked_at?: string | null, comeback_at?: string | null }} ComebackTeam */
/** @typedef {{ id?: string | null, number: number }} ComebackSeason */
/** @typedef {{ division: number, leagueDivisionId: number | null }} ComebackPlacement */

/**
 * Own senior riders before any starter fill (#8967: placement counts these too).
 * At a season change (clearSignup=false) only contracts that reach the receiving
 * season count, because the old contracts are released before the fill.
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {{ teamId: string, seasonNumber: number, clearSignup?: boolean }} args
 * @returns {Promise<number>}
 */
export async function countComebackSeniorRiders(supabase, { teamId, seasonNumber, clearSignup = true }) {
  const roster = supabase.from("riders")
    .select("id", { count: "exact", head: true }).eq("team_id", teamId)
    .is("pending_team_id", null).or(SENIOR_SQUAD_OR_FILTER).not("is_retired", "is", true);
  const { count, error: countError } = await (clearSignup ? roster : roster.gte("contract_end_season", seasonNumber));
  if (countError || count == null) {
    throw new Error("comeback squad count: " + (countError?.message ?? "missing count"));
  }
  return count;
}

/**
 * @param {{
 *   supabase: import("@supabase/supabase-js").SupabaseClient,
 *   team: ComebackTeam,
 *   season: ComebackSeason,
 *   returnedAt: string,
 *   placement?: ComebackPlacement | null,
 *   clearSignup?: boolean
 * }} input
 */
export async function fillComebackSquad({ supabase, team, season, returnedAt, placement = null, clearSignup = true }) {
  const count = await countComebackSeniorRiders(supabase, { teamId: team.id, seasonNumber: season.number, clearSignup });

  const births = count < STARTER_SQUAD.CORE_SIZE
    ? await prepareComebackStarterRiders(supabase, { teamId: team.id, seasonNumber: season.number, returnedAt })
    : [];
  const { data, error } = await supabase.rpc("fill_comeback_senior_squad", {
    p_team_id: team.id,
    p_season_id: season.id ?? null,
    p_returned_at: placement ? returnedAt : team.comeback_at ?? null,
    p_parked_at: placement ? team.parked_at ?? null : null,
    p_division: placement?.division ?? null,
    p_league_division_id: placement?.leagueDivisionId ?? null,
    p_births: births,
    p_season_number: season.number,
    p_clear_signup: clearSignup,
  });
  if (error) throw new Error("comeback squad fill: " + error.message);
  return data;
}

export async function readComebackSquadReceipt(supabase, teamId, seasonNumber) {
  // schema-columns-ok: receipt table added by the #8970 migration.
  const { data, error } = await supabase.from("comeback_squad_fills")
    .select("comeback_at, added, senior_count").eq("team_id", teamId)
    .eq("season_number", seasonNumber).limit(1);
  if (error) throw new Error("comeback squad receipt: " + error.message);
  return data?.[0] ?? null;
}
