// #3854 (ejer 4/12, A2): kapacitet pr. talentspejder + præcision efter den
// spejder, der lavede kigget.
//
// ON  = hver aktiv spejder kører sine egne opgaver (1, eller 2 ved rating 80+),
//       nye opgaver går til den stærkeste spejder med ledig plads, og et kig
//       gemmer hvilken spejder der lavede det (scout_actions.staff_id).
// OFF = som før: holdets stærkeste spejder sætter ét fælles loft.
//
// Kapaciteten gælder hele holdet på én gang, så "beta" betyder slukket.
// Fail-safe: manglende/ukendt værdi eller fejl → false (featureStage.js).

import { readFlagStage, evaluateFlagStage } from "./featureStage.js";

export const SCOUT_PER_STAFF_FLAG_KEY = "scout_per_staff_3854";

export async function isScoutPerStaffEnabled(supabase) {
  return evaluateFlagStage(await readFlagStage(supabase, SCOUT_PER_STAFF_FLAG_KEY));
}
