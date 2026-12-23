// #8521: akademiets P-params bag XP-kontakten.
//
// Eget modul, så potentialP6110.js og akademi-generatoren forbliver rene og ikke trækker
// kontakt-, privat-config- og træningskæden med sig (heller ikke for typecheckeren).
//
// Kernen for alle nye ungdomskuld (seedAcademyCohortForTeam) henter resultatet her og sender
// det ind som `potentialP` i generateAcademyCandidates. null = det gamle akademi, bit-identisk.
// academyAgreedDistribution8521.test.ts fejler, hvis et kuld bliver trukket uden om det.

import { isDevelopmentXpEnabled } from "./developmentXpFlag.ts";
import { readPrivateConfigEntry } from "./privateConfig.ts";
import { POTENTIAL_P_PARAMS_KEY } from "./potentialP6110.js";

const LOG_TAG = "[potential-p]";

/**
 * Akademiets P-params, når XP-kontakten er tændt og talfilen er gyldig og har
 * academyDecay. Ellers null = dagens akademi. Logger aldrig tallene.
 * @param {{ supabase: { from(table: string): any }, log?: Pick<Console, "warn">, now?: () => number }} args
 * @returns {Promise<import("./potentialP6110.js").PotentialPParams|null>}
 */
export async function loadAcademyPotentialP({ supabase, log = console, now = Date.now }) {
  if (!(await isDevelopmentXpEnabled(supabase))) return null;
  const entry = await readPrivateConfigEntry(supabase, POTENTIAL_P_PARAMS_KEY, { log, now });
  if (entry.status !== "ok") {
    log?.warn?.(`${LOG_TAG} development_xp_model is on, but ${POTENTIAL_P_PARAMS_KEY} is ${entry.status} - academy keeps the old star distribution`);
    return null;
  }
  return /** @type {import("./potentialP6110.js").PotentialPParams} */ (entry.value);
}
