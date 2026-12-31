/**
 * #9950 · Grundlaget for målene i årsmødet: placering og division fra den senest
 * AFSLUTTEDE sæson. Sæsonskiftet foreslår planen ud fra slutstillingen, og hver
 * omregning (nyt fokus, underskrift, anmodning, vision) skal bruge præcis det samme.
 * Den nyeste stilling er forkert her: efter skiftet er den den nye sæsons række, som
 * er tom og senere viser en placering midt i sæsonen.
 */

/**
 * Holdets stilling i sæsonen før `seasonNumber` (planens egen sæson). Uden nummer:
 * den senest afsluttede. `null` når holdet ikke har en række i netop den sæson;
 * en ældre sæson svarer aldrig i stedet. Kaster ved læsefejl, så et forkert mål
 * aldrig gemmes.
 *
 * @param {any} supabase
 * @param {{ teamId: string, seasonNumber?: number | null }} args
 * @returns {Promise<Record<string, any> | null>}
 */
export async function loadFinishedSeasonStanding(supabase, { teamId, seasonNumber = null }) {
  const seasons = supabase.from("seasons").select("id, number");
  const number = seasonNumber == null ? NaN : Number(seasonNumber);
  const { data: season, error: seasonError } = await (Number.isFinite(number)
    ? seasons.lt("number", number)
    : seasons.eq("status", "completed"))
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (seasonError) throw new Error(`seasons lookup failed: ${seasonError.message}`);
  if (!season?.id) return null;

  const { data, error } = await supabase
    .from("season_standings")
    .select("season_id, division, rank_in_division")
    .eq("team_id", teamId)
    .eq("season_id", season.id)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`season_standings lookup failed: ${error.message}`);
  return data ?? null;
}

/**
 * Det, første forslag blev regnet på. Gemmes i planens `source.goal_basis`.
 *
 * @param {{ team?: any, standing?: any }} args
 */
export function buildGoalBasis({ team = null, standing = null }) {
  return {
    season_id: standing?.season_id ?? null,
    division: team?.division ?? standing?.division ?? null,
    rank_in_division: standing?.rank_in_division ?? null,
  };
}

/**
 * Hold og stilling til `generateBoardGoals` ved en omregning. Planens eget grundlag
 * bruges, når det er gemt; planer fra før #9950 slår den afsluttede sæson op.
 *
 * @param {any} supabase
 * @param {{ mandate: any, teamId: string, team: any }} args
 */
export async function resolveGoalBasis(supabase, { mandate, teamId, team }) {
  const standing = mandate.source?.goal_basis
    ?? await loadFinishedSeasonStanding(supabase, { teamId, seasonNumber: mandate.season_number });
  return {
    goalTeam: { ...team, division: standing?.division ?? team?.division ?? null },
    goalStanding: standing,
  };
}
