// backend/lib/dayFormVisibility7725.js
//
// #7725 (ejer 8/11): dagsformen er privat. Klienten faar kun `day_word` og `bad_day`
// for den indloggede managers egne ryttere. Motoren og den gemte tidslinje er uroerte;
// filteret sidder alene paa det der sendes ud (GET /api/races/:raceId/timeline), saa
// alt der laeser svaret (referat, film, Hvorfor?-knappen) er daekket af det samme sted.
//
// Etapeplanen er privat paa samme maade: det, planen selv skriver om rytteren, og holdets valg
// bag en linje i filmen (grunden og reaktionens art) sendes kun til holdet selv.
// #5574: linjen om en hjaelpers eget loeb (`helper_own_race`) sendes ogsaa kun til hans egen manager.

import { captureException } from "./sentry.js";
import { eventsForViewer, isOwnRiderOnly } from "./ownEventVisibility7725.js";

const MAX_TEAM_RIDERS_IN_RACE = 100;

/** Holdets ryttere i dette loeb: startlisten plus etapens resultat, som referatets "dine egne". */
async function loadOwnRiderIds(supabase, { raceId, stageNumber, teamId }) {
  // Et hold har aldrig saa mange ryttere i ét loeb; loftet er kun et sikkerhedsnet.
  const [entries, results] = await Promise.all([
    supabase.from("race_entries").select("rider_id").eq("race_id", raceId).eq("team_id", teamId).limit(MAX_TEAM_RIDERS_IN_RACE),
    supabase.from("race_results").select("rider_id").eq("race_id", raceId).eq("team_id", teamId)
      .eq("stage_number", stageNumber).eq("result_type", "stage").limit(MAX_TEAM_RIDERS_IN_RACE),
  ]);
  const failed = entries.error ?? results.error;
  if (failed) throw new Error(`day_form_visibility: ${failed.message}`);
  return new Set([...(entries.data ?? []), ...(results.data ?? [])].map((row) => row.rider_id).filter(Boolean));
}

/**
 * Tidslinjens haendelser som denne seer maa faa dem. Ingen hold = intet af det private.
 * Fejler opslaget, sendes intet af det: filmen virker stadig, og intet slipper ud.
 */
export async function ownDayFormEvents(supabase, { events, raceId, stageNumber, teamId }) {
  if (!Array.isArray(events)) return events;
  let ownRiderIds = new Set();
  // Etaper uden haendelser for egne ryttere koster intet opslag.
  if (teamId && events.some(isOwnRiderOnly)) {
    try {
      ownRiderIds = await loadOwnRiderIds(supabase, { raceId, stageNumber, teamId });
    } catch (err) {
      captureException(err);
    }
  }
  return eventsForViewer(events, { teamId, ownRiderIds });
}
