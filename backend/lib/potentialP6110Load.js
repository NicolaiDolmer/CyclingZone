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
 * Akademiets P-params, når XP-kontakten er tændt og tallene er skrevet. Slukket kontakt eller
 * ingen række = null = det gamle akademi.
 *
 * Et kuld er blivende, og ugens hentning kan kun bruges én gang. Derfor kaster en fejlet læsning
 * og ugyldige tal, i stedet for stille at give holdet den gamle fordeling: kernen kalder, før
 * noget er skrevet, så hentningen kan prøves igen. Logger aldrig tallene.
 * @param {{ supabase: { from(table: string): any }, log?: Pick<Console, "warn">, now?: () => number }} args
 * @returns {Promise<import("./potentialP6110.js").PotentialPParams|null>}
 */
export async function loadAcademyPotentialP({ supabase, log = console, now = Date.now }) {
  if (!(await isDevelopmentXpEnabled(supabase, { strict: true }))) return null;
  const entry = await readPrivateConfigEntry(supabase, POTENTIAL_P_PARAMS_KEY, { strict: true, log, now });
  if (entry.status !== "ok") {
    log?.warn?.(`${LOG_TAG} development_xp_model is on, but ${POTENTIAL_P_PARAMS_KEY} is ${entry.status} - academy keeps the old star distribution`);
    return null;
  }
  return /** @type {import("./potentialP6110.js").PotentialPParams} */ (entry.value);
}
