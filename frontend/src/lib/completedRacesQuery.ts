// #9056: the completed-races list (Results hub, Latest tab) asked for every race in every
// pool and every race_results id under each of them, then threw most of it away in the
// browser. Measured in prod 16/12: 3.5 s in the database per page of 1000 races, three
// pages with rows per visit, against the 8 s statement timeout.
//
// The list only shows the player's own pool, only races with results to show, and only
// the NUMBER of results. So the filters move to the server and the ids become a count.
// The browser-side filters (racesForPool, raceHasReportableResults) stay as they are: if
// a filter here is skipped, the list is still right, only slower.

// PostgREST embedded count: one row per race, shaped [{ count: N }].
export const COMPLETED_RACES_SELECT =
  "*, league_division_id, results:race_results(count), pool_race:pool_race_id(date_text), season:season_id(number)";

// Same rule as raceHasReportableResults (deriveRaceStatus is "completed" or "live"):
// status 'completed', or still 'scheduled' with at least one stage run.
export const REPORTABLE_RACES_FILTER = "status.eq.completed,and(status.eq.scheduled,stages_completed.gt.0)";

/**
 * The pool filter as a PostgREST or-expression, or null for "no server filter".
 * Mirrors racesForPool: own pool plus shared races (league_division_id NULL); a player
 * without a pool sees everything. Only a plain whole number is ever put in the filter.
 */
export function poolRacesFilter(poolId: unknown): string | null {
  if (poolId == null) return null;
  const text = String(poolId);
  if (!/^\d+$/.test(text)) return null;
  return `league_division_id.is.null,league_division_id.eq.${text}`;
}

/** Number of results for a race from the embedded count; 0 when it is missing. */
export function raceResultCount(race: { results?: unknown } | null | undefined): number {
  const results = race?.results;
  const first: unknown = Array.isArray(results) ? results[0] : results;
  const count = Number((first as { count?: unknown } | null | undefined)?.count);
  return Number.isFinite(count) && count > 0 ? count : 0;
}
