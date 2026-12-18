// #9435 pakke 0, ejerens valg A (18/12): "Gem venter et par minutter".
//
// Med daglig afregning kl. 24 afregnes gårsdagen fra 00.01, holdet for hold, på
// planer, holdregler og personale, som de står, når holdet afregnes. Et gem mellem
// 24.00 og holdets lukning ville derfor ændre gårsdagens træning. Så længe holdets
// kl. 24-gårsdag er åben, svarer et gem 409 `previous_date_settling`; siden viser
// "Yesterday's training is being counted". Det tager normalt få minutter.
//
// Databasen afgør det (`training_previous_date_open`), samme regel som Træn nu og
// registreringen. Kontrol 18/12 (to P1):
// - Slukket er præcis som før #9435: kontakten læses (cachet), og der kaldes ingen RPC.
//   Kun når gårsdagen afregnes kl. 24, spørges databasen.
// - Tændt er fail-closed: en manglende funktion (PGRST202/42883) eller en læsefejl
//   afviser gemmet med en tydelig fejl (503). Et gem må ikke slippe igennem på et gæt.
import { copenhagenDateString } from "./copenhagenTime.js";
import { readFlagStage } from "./featureStage.js";
import { isMidnightSettledDate, parseTrainingMidnightFrom, readTrainingMidnightFrom, TRAINING_MIDNIGHT_FROM_KEY } from "./trainingMidnight.js";
import { previousCivilDate } from "./trainingDateReadiness.js";

export const PREVIOUS_DATE_SETTLING = "previous_date_settling";

// Kontakten: den cachede læsning (ingen ekstra kald i de fleste gem). Et cachet "off"
// eller en dato bruges direkte. Svarer cachen intet (manglende række eller fejlet opslag),
// læses frisk og strengt: manglende række = slukket, en fejl kaster (fail-closed).
async function loadMidnightFrom(supabase) {
  const cached = await readFlagStage(supabase, TRAINING_MIDNIGHT_FROM_KEY);
  if (typeof cached === "string") return parseTrainingMidnightFrom(cached);
  return readTrainingMidnightFrom(supabase);
}

/**
 * Er holdets kl. 24-gårsdag stadig åben? Kaster ved læsefejl, når kontakten er tændt.
 * @param {any} supabase
 * @param {{ teamId: string, now: Date }} args
 * @returns {Promise<boolean>}
 */
export async function isPreviousDateSettling(supabase, { teamId, now }) {
  const tickDate = copenhagenDateString(now);
  const midnightFrom = await loadMidnightFrom(supabase);
  if (!isMidnightSettledDate(previousCivilDate(tickDate), midnightFrom)) return false;
  const { data, error } = await supabase.rpc("training_previous_date_open", {
    p_team_id: teamId, p_tick_date: tickDate,
  });
  if (error) throw new Error(`previous date settling: ${error.message ?? error.code ?? error}`);
  return data === true;
}

/**
 * Express-middleware efter requireAuth: et gem venter, mens holdets kl. 24-gårsdag tælles op.
 * @param {{ supabase: any, now?: () => Date, captureExceptionFn?: (err: unknown, ctx?: unknown) => void }} deps
 */
export function createMidnightSaveGuard({ supabase, now = () => new Date(), captureExceptionFn = () => {} }) {
  return async (req, res, next) => {
    if (!req.team?.id) return next();
    try {
      if (await isPreviousDateSettling(supabase, { teamId: req.team.id, now: now() })) {
        return res.status(409).json({ error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING });
      }
    } catch (error) {
      captureExceptionFn(error, { tags: { guard: "training_midnight_save" } });
      return res.status(503).json({ error: "training_state_unavailable" });
    }
    return next();
  };
}
