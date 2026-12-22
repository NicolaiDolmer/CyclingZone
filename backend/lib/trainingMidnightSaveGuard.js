// #9435 pakke 0, ejerens valg A (18/12): "Gem venter et par minutter".
//
// Med daglig afregning kl. 24 afregnes gårsdagen fra 00.01, holdet for hold, på
// planer, holdregler og personale, som de står, når holdet afregnes. Et gem mellem
// 24.00 og holdets lukning ville derfor ændre gårsdagens træning. Så længe holdets
// kl. 24-gårsdag er åben, svarer et gem 409 `previous_date_settling`; siden viser
// "Yesterday's training is being counted". Det tager normalt få minutter.
//
// Databasen afgør det (`training_previous_date_open`), samme regel som Træn nu og
// registreringen. Kontrakten står i docs/TRAINING_RULES.md §1.2.
// - Slukket: kontakten læses højst én gang i minuttet, og der kaldes ingen RPC. Kun når
//   gårsdagen afregnes kl. 24, spørges databasen.
// - Tændt er vagten fail-closed: en manglende funktion (PGRST202/42883) eller en fejl i
//   RPC-kaldet afviser gemmet med en tydelig fejl (503).
// - Kan kontakten ikke læses, må et gem ikke ændre gårsdagens plan (#9588): gemmet venter
//   med samme 409, og næste forsøg læser kontakten igen (se loadMidnightFrom).
import { copenhagenDateString } from "./copenhagenTime.js";
import { captureException } from "./sentry.js";
import { isMidnightSettledDate, readTrainingMidnightFrom } from "./trainingMidnight.js";
import { previousCivilDate } from "./trainingDateReadiness.js";

export const PREVIOUS_DATE_SETTLING = "previous_date_settling";

/** Hvor længe svaret "slukket" genbruges (samme tid som flag-cachen, #7663). */
const MIDNIGHT_OFF_CACHE_MS = 60_000;

/**
 * Seneste vellykkede læsning pr. klient: værdien, hvornår, og på hvilken dansk dato.
 * @type {WeakMap<object, { value: string|null, at: number, tickDate: string }>}
 */
const lastRead = new WeakMap();

/** Læsningen, der er i gang, pr. klient: samtidige gem deler ét opslag. @type {WeakMap<object, Promise<string|null>>} */
const pendingRead = new WeakMap();

// #9588: læsningen er streng, så en manglende række (slukket) aldrig forveksles med et
// fejlet opslag. Det kunne den gennem readFlagStage, og så slap gemmet igennem.
// - "Slukket" genbruges i et minut. Tændes kontakten imens, sker det altid før den aften,
//   datoen gælder, så minuttet er gået længe før gårsdagen er åben kl. 24.
// - En dato læses frisk ved hvert gem.
// - Fejler læsningen, prøves den én gang til med det samme. Fejler den igen, meldes det, og
//   en læsning fra SAMME danske dato bruges: kontakten tændes aldrig bagud, så den afgør
//   stadig, om gårsdagen er en kl. 24-dato. Slukket blokerer en læsefejl derfor ikke gem.
// - En læsning fra i går kan være ældre end tændingen og tæller ikke. Så er svaret undefined.
/**
 * @param {any} supabase
 * @param {{ now: Date, tickDate: string, captureExceptionFn: (err: unknown, ctx?: any) => void }} args
 * @returns {Promise<string|null|undefined>} dato, null = slukket, undefined = kan ikke læses
 */
async function loadMidnightFrom(supabase, { now, tickDate, captureExceptionFn }) {
  const at = now.getTime();
  const known = lastRead.get(supabase);
  if (known && known.value === null && at - known.at < MIDNIGHT_OFF_CACHE_MS) return null;
  let read = pendingRead.get(supabase);
  if (!read) {
    read = readTrainingMidnightFrom(supabase).catch(() => readTrainingMidnightFrom(supabase))
      .then((value) => { lastRead.set(supabase, { value, at, tickDate }); return value; })
      .finally(() => pendingRead.delete(supabase));
    pendingRead.set(supabase, read);
  }
  try {
    return await read;
  } catch (error) {
    captureExceptionFn(error, { tags: { guard: "training_midnight_save", read: "training_midnight_from" } });
    return known?.tickDate === tickDate ? known.value : undefined;
  }
}

/**
 * Er holdets kl. 24-gårsdag stadig åben? Kan kontakten ikke læses, er svaret ja (vent), og
 * fejlen meldes. Kaster, når databasen ikke kan svare for en kl. 24-gårsdag.
 * @param {any} supabase
 * @param {{ teamId: string, now: Date, captureExceptionFn?: (err: unknown, ctx?: any) => void }} args
 * @returns {Promise<boolean>}
 */
export async function isPreviousDateSettling(supabase, { teamId, now, captureExceptionFn = captureException }) {
  const tickDate = copenhagenDateString(now);
  const midnightFrom = await loadMidnightFrom(supabase, { now, tickDate, captureExceptionFn });
  if (midnightFrom === undefined) return true; // Gårsdagen kan være åben, så gemmet venter.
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
      if (await isPreviousDateSettling(supabase, { teamId: req.team.id, now: now(), captureExceptionFn })) {
        return res.status(409).json({ error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING });
      }
    } catch (error) {
      captureExceptionFn(error, { tags: { guard: "training_midnight_save" } });
      return res.status(503).json({ error: "training_state_unavailable" });
    }
    return next();
  };
}
