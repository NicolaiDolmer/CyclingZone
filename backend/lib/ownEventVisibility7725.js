// backend/lib/ownEventVisibility7725.js
//
// Den rene del af dayFormVisibility7725.js: hvilke haendelser en seer faar. Ingen pakker og ingen
// opslag, saa frontendens proever kan bruge praecis samme filter uden backendens node_modules.

const OWN_RIDER_TYPES = new Set(["day_word", "bad_day", "stage_plan_leg", "stage_plan_hunt_fallback", "long_attack_7884_caught", "helper_own_race"]);

export const isOwnRiderOnly = (event) => OWN_RIDER_TYPES.has(event?.type);

/** Fjerner haendelser, der kun er for rytterens eget hold (`ownRiderIds`). Alt andet er uroert. */
export function withOwnDayFormOnly(events, ownRiderIds) {
  if (!Array.isArray(events) || !events.some(isOwnRiderOnly)) return events;
  return events.filter((event) => !isOwnRiderOnly(event) || ownRiderIds.has(event.params?.rider_id));
}

/** Det i en holdhaendelse, der kun er for holdet selv. "contained" viser filmen til alle. */
function ownTeamFields(event) {
  if (event?.type === "own_riders_ahead") return ["reason"];
  if (event?.type === "front_chase_6912") return ["rider_ids", "front_km"];
  if (event?.type === "breakaway_hold_6912") return ["front_km"];
  if (event?.type === "gc_reaction") return event.params?.reason === "contained" ? ["mode"] : ["mode", "reason"];
  return [];
}

/** Fjerner holdets valg bag en linje for andre hold end `teamId`. Linjen selv bliver. */
export function withOwnTeamFieldsOnly(events, teamId) {
  if (!events.some((event) => ownTeamFields(event).length)) return events;
  return events.map((event) => {
    const hidden = ownTeamFields(event).filter((field) => event.params?.[field] !== undefined);
    if (!hidden.length || (teamId && event.params.team_id === teamId)) return event;
    return { ...event, params: Object.fromEntries(Object.entries(event.params).filter(([field]) => !hidden.includes(field))) };
  });
}

/** Tidslinjens haendelser, som holdet `teamId` med rytterne `ownRiderIds` maa faa dem. */
export const eventsForViewer = (events, { teamId, ownRiderIds }) =>
  withOwnDayFormOnly(withOwnTeamFieldsOnly(events, teamId), new Set(teamId ? ownRiderIds : []));
