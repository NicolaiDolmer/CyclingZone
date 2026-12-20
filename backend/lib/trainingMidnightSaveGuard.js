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
// - Tændt: når kontakten er læst som en dato, er vagten fail-closed. En manglende funktion
//   (PGRST202/42883) eller en læsefejl afviser gemmet med en tydelig fejl (503).
//   Kan kontakten slet ikke læses, passerer gemmet (se loadMidnightFrom).
import { copenhagenDateString } from "./copenhagenTime.js";
import { readFlagStage } from "./featureStage.js";
import { isMidnightSettledDate, parseTrainingMidnightFrom, readTrainingMidnightFrom, TRAINING_MIDNIGHT_FROM_KEY } from "./trainingMidnight.js";
import { previousCivilDate } from "./trainingDateReadiness.js";

export const PREVIOUS_DATE_SETTLING = "previous_date_settling";

// Kontakten læses gennem flag-cachen (readFlagStage, 60 s). Genkontrol 18/12:
// - Kun en cachet dato udløser den strenge, friske læsning og RPC'en. "off", en manglende
//   række (caches også i 60 s) og et fejlet opslag lader gemmet passere som før #9435, så
//   en timeout i app_config aldrig blokerer gem, mens kontakten er slukket.
// - En cachet "off" kan lade gem passere op til 60 s efter tænding (P2, accepteret):
//   tændingsdatoen sættes altid før midnat, og cachen er udløbet længe før gårsdagen
//   bliver åben kl. 24.
// - Er en dato cachet, er vagten fail-closed: den friske læsning og RPC'en kaster ved fejl.
// - Kendt hul (Opus-dom 18/12, P2, opfølgning #9588): med kontakten tændt kan et opslag,
//   der fejler, efter at cachen er udløbet, ikke skelnes fra en manglende række
//   (readFlagStage giver null). Så passerer gemmet (fail-open) i det minut. Registreringen
//   i databasen afviser stadig en ny dato, mens gårsdagen er åben.
async function loadMidnightFrom(supabase) {
  const cached = await readFlagStage(supabase, TRAINING_MIDNIGHT_FROM_KEY);
  if (typeof cached !== "string" || parseTrainingMidnightFrom(cached) === null) return null;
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
