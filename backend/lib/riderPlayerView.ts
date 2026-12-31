// #1162: hvilke dele af en rytter-række en spiller må få fra serveren.
//
// Databasen bestemmer det pr. kolonne (riders har ingen læseret for hele tabellen, kun for
// navngivne kolonner), men serveren læser som service_role og ser alt. En rute, der henter hele
// rækken, skal derfor sende den gennem riderForPlayer. Prøven ved siden af holder listen lig med
// databasens: skjules en ny kolonne i en migration, fejler den, til kolonnen også står her.
import { HIDDEN_RIDER_TALENT_COLUMNS } from "./potentialEstimate.js";

export const RIDER_COLUMNS_HIDDEN_FROM_PLAYERS: readonly string[] = Object.freeze([
  "potentiale", // #1162: vises kun som skøn
  "archetype_draw", // #3570: anlægget, som lofterne er formet af
  ...HIDDEN_RIDER_TALENT_COLUMNS, // #6110: vises kun som skøn og ord
  "valuation_type", // #3345: den låste type til prisen, kun til serveren
  "peak_suggestions_dismissed_season_id", // holdets eget valg, ikke andres sag
]);

/** Rækken uden det, spilleren ikke må se. Den oprindelige række ændres ikke. */
export function riderForPlayer(row: Record<string, unknown>): Record<string, unknown> {
  const safe = { ...row };
  for (const column of RIDER_COLUMNS_HIDDEN_FROM_PLAYERS) delete safe[column];
  return safe;
}
