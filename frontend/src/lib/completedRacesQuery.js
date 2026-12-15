// #9395 — Resultatsidens liste over afsluttede løb (CompletedRacesExplorer).
//
// Før: hele løbskataloget (~3.000 løb) blev hentet med `results:race_results(id)`,
// altså id'et på HVER resultatrække (~3,4 mio.), og først filtreret til spillerens
// pulje i browseren. Målt 5,6 s i snit i databasen (pg_stat_statements).
//
// Nu:
//   1. Resultaterne hentes som én tælling pr. løb (`race_results(count)`). Det er
//      PostgREST's "legacy embedded count", som virker selv med
//      db-aggregates-enabled=false (samme mønster som
//      backend/lib/academyProspectKnowledge.ts, kørt i prod).
//   2. Puljen og "har resultater at vise" filtreres i databasen med PRÆCIS de
//      samme regler som racesForPool og raceHasReportableResults. Klientfiltrene
//      beholdes alligevel, så visningen ikke afhænger af, at serverfilteret er
//      bit-for-bit identisk.
//
// Rækkefølgen er uændret: rækkerne kommer stadig i (name, id)-orden, og et
// filter fjerner kun rækker, så sortRacesByDateDesc' stabile tie-break giver
// samme resultat som før.

import { racesForPool } from "./racesByPool.js";
import { raceHasReportableResults } from "./raceResultVisibility.js";
import { sortRacesByDateDesc } from "./raceCalendarSort.js";

// Spejler raceHasReportableResults → deriveRaceStatus: "completed" eller et
// etapeløb med status 'scheduled' og mindst én kørt etape (live eller færdig).
// stages_completed NULL tæller som 0 i deriveRaceStatus; `gt.0` er falsk for NULL.
export const REPORTABLE_RACES_FILTER = "status.eq.completed,and(status.eq.scheduled,stages_completed.gt.0)";

export const COMPLETED_RACES_SELECT =
  "*, league_division_id, results:race_results(count), pool_race:pool_race_id(date_text), season:season_id(number)";

// Det gamle, tunge udtræk. Bruges kun som nødudgang, hvis den nye forespørgsel
// fejler, så listen aldrig bliver tom på grund af filtersyntaksen.
export const LEGACY_COMPLETED_RACES_SELECT =
  "*, league_division_id, results:race_results(id), pool_race:pool_race_id(date_text), season:season_id(number)";

/**
 * Pulje-id som heltal, eller null hvis det ikke kan bruges i et serverfilter.
 * races.league_division_id er integer i databasen.
 * @param {number|string|null|undefined} myPoolId
 * @returns {number|null}
 */
export function poolIdForFilter(myPoolId) {
  if (myPoolId == null || myPoolId === "") return null;
  const n = Number(myPoolId);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * PostgREST-`or`-filter for listen: løb med resultater at vise, og hvis spilleren
 * har en pulje, kun puljens løb + fælles løb (league_division_id NULL).
 * Ingen pulje → intet puljefilter (racesForPool viser da alt).
 * @param {number|string|null|undefined} myPoolId
 * @returns {string} værdi til supabase-js `.or(...)`
 */
export function completedRacesOrFilter(myPoolId) {
  const poolId = poolIdForFilter(myPoolId);
  if (poolId == null) return REPORTABLE_RACES_FILTER;
  return `and(or(league_division_id.is.null,league_division_id.eq.${poolId}),or(${REPORTABLE_RACES_FILTER}))`;
}

/**
 * Antal importerede resultatrækker for et løb. Læser både den nye form
 * (`[{ count: N }]`) og den gamle (`[{ id }, ...]`, nødudgangen).
 * @param {{ results?: Array<{ count?: number, id?: unknown }> | null }} race
 * @returns {number}
 */
export function raceResultCount(race) {
  const results = race?.results;
  if (!Array.isArray(results) || results.length === 0) return 0;
  const first = results[0];
  if (results.length === 1 && first && typeof first.count === "number" && !("id" in first)) {
    return first.count;
  }
  return results.length;
}

/**
 * Løbene listen viser, i visningsrækkefølge. Samme kæde som komponenten:
 * pulje → har resultater → nyeste først.
 * @template T
 * @param {T[]} races
 * @param {number|string|null|undefined} myPoolId
 * @returns {T[]}
 */
export function selectCompletedRaces(races, myPoolId) {
  return sortRacesByDateDesc(racesForPool(races, myPoolId).filter(raceHasReportableResults));
}
