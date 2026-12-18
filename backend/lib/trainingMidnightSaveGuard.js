// #9435 pakke 0, ejerens valg A (18/12): "Gem venter et par minutter".
//
// Med daglig afregning kl. 24 afregnes gårsdagen fra 00.01, holdet for hold, på
// planer, holdregler og personale, som de står, når holdet afregnes. Et gem mellem
// 24.00 og holdets lukning ville derfor ændre gårsdagens træning. Så længe holdets
// kl. 24-gårsdag er åben, svarer et gem 409 `previous_date_settling`; siden viser
// "Yesterday's training is being counted". Det tager normalt få minutter.
//
// Databasen afgør det (`training_previous_date_open`), samme regel som Træn nu og
// registreringen. Før migrationen findes funktionen ikke, og intet venter. Andre
// læsefejl svarer 503: et gem må ikke slippe igennem på et gæt.
import { copenhagenDateString } from "./copenhagenTime.js";

export const PREVIOUS_DATE_SETTLING = "previous_date_settling";

/**
 * Er holdets kl. 24-gårsdag stadig åben? Kaster ved læsefejl.
 * @param {any} supabase
 * @param {{ teamId: string, now: Date }} args
 * @returns {Promise<boolean>}
 */
export async function isPreviousDateSettling(supabase, { teamId, now }) {
  const { data, error } = await supabase.rpc("training_previous_date_open", {
    p_team_id: teamId, p_tick_date: copenhagenDateString(now),
  });
  if (error?.code === "PGRST202" || error?.code === "42883") return false;
  if (error) throw new Error(`previous date settling: ${error.message ?? error}`);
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
