// backend/lib/dayFormVisibility7725.js
//
// #7725 (ejer 8/11): dagsformen er privat. Klienten faar kun `day_word` og `bad_day`
// for den indloggede managers egne ryttere. Motoren og den gemte tidslinje er uroerte;
// filteret sidder alene paa det der sendes ud (GET /api/races/:raceId/timeline), saa
// alt der laeser svaret (referat, film, Hvorfor?-knappen) er daekket af det samme sted.
//
// Etapeplanen er privat paa samme maade: det, planen selv skriver om rytteren, og holdets valg
// bag en linje i filmen (grunden og reaktionens art) sendes kun til holdet selv.

import { captureException } from "./sentry.js";

const OWN_RIDER_TYPES = new Set(["day_word", "bad_day", "stage_plan_leg", "stage_plan_hunt_fallback", "long_attack_7884_caught"]);
const MAX_TEAM_RIDERS_IN_RACE = 100;

const isOwnRiderOnly = (event) => OWN_RIDER_TYPES.has(event?.type);

/** Fjerner haendelser, der kun er for rytterens eget hold (`ownRiderIds`). Alt andet er uroert. */
export function withOwnDayFormOnly(events, ownRiderIds) {
  if (!Array.isArray(events)) return events;
  return events.filter((event) => !isOwnRiderOnly(event) || ownRiderIds.has(event.params?.rider_id));
}

/** Det i en holdhaendelse, der kun er for holdet selv. "contained" viser filmen til alle. */
function ownTeamFields(event) {
  if (event?.type === "own_riders_ahead") return ["reason"];
  if (event?.type === "gc_reaction") return event.params?.reason === "contained" ? ["mode"] : ["mode", "reason"];
  return [];
}

/** Fjerner holdets valg bag en linje for andre hold end `teamId`. Linjen selv bliver. */
function withOwnTeamFieldsOnly(events, teamId) {
  return events.map((event) => {
    const hidden = ownTeamFields(event).filter((field) => event.params?.[field] !== undefined);
    if (!hidden.length || (teamId && event.params.team_id === teamId)) return event;
    return { ...event, params: Object.fromEntries(Object.entries(event.params).filter(([field]) => !hidden.includes(field))) };
  });
}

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
export async function ownDayFormEvents(supabase, { events: stored, raceId, stageNumber, teamId }) {
  if (!Array.isArray(stored)) return stored;
  const events = stored.some((event) => ownTeamFields(event).length) ? withOwnTeamFieldsOnly(stored, teamId) : stored;
  // Etaper uden haendelser for egne ryttere koster intet opslag.
  if (!events.some(isOwnRiderOnly)) return events;
  if (!teamId) return withOwnDayFormOnly(events, new Set());
  try {
    return withOwnDayFormOnly(events, await loadOwnRiderIds(supabase, { raceId, stageNumber, teamId }));
  } catch (err) {
    captureException(err);
    return withOwnDayFormOnly(events, new Set());
  }
}
