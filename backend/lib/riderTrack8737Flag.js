// #8737 trin 1: kontakten for positionssporet (race_stage_timelines.rider_track).
// Design: docs/superpowers/specs/2026-12-20-rider-track-8737-design.md
//
// Sporet er observation: det aendrer aldrig et resultat, kun om sporet gemmes ved siden af
// tidslinjen. Kun app_config-vaerdien "on" taender. Alt andet (raekken mangler, "off",
// boolean, opslagsfejl) = slukket, og tidslinje-raekken har praecis samme form som foer.

import { readFlagStage } from "./featureStage.js";

export const RIDER_TRACK_8737_FLAG_KEY = "rider_track_8737";

/** Kun den eksakte streng "on" taender. */
export function evaluateRiderTrack8737Flag(value) {
  return value === "on";
}

export async function isRiderTrack8737Enabled(supabase, { readStage = readFlagStage } = {}) {
  try {
    return evaluateRiderTrack8737Flag(await readStage(supabase, RIDER_TRACK_8737_FLAG_KEY));
  } catch {
    // best-effort: et fejlet flag-opslag betyder slukket, saa tidslinjen gemmes som foer (#8737).
    return false;
  }
}

/** Fejlen fra et insert, naar kolonnen rider_track ikke findes endnu (migrationen er ikke applied). */
export function isMissingRiderTrackColumn(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`;
  return /rider_track/.test(text) && /(42703|PGRST204|column|schema cache)/i.test(text);
}
