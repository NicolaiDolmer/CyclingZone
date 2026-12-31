// #8931 (ejer 23/12): alarm til os, når en ungdomstrup har få pladser tilbage til managere.
//
// Et computerhold giver altid sin plads til en manager, så en trups ledige pladser er alle pladser i
// de åbne grupper minus dem, en manager har. Vagten læser kun: ingen gruppe åbner eller lukker af sig
// selv. Ved 24 eller færre skal ejeren spørges, om en reservegruppe skal åbnes; ved 10 siger den det igen.
//
// Beskeden går til Sentry, som kun vi kan se: digesten (ownerAlertRouting.js) ender på et
// offentligt GitHub-issue, og antallet af grupper er offentligt, så selv en grænse røber antallet af managere.
// Den har ingen tal og tagger ingen, og der kommer højst én samlet besked pr. dansk døgn. Sentry siger kun til
// ved en NY gruppe på fejlniveau, så datoen er med i gruppen; to kørsler på samme tid deler den.
import { copenhagenDateString } from "./copenhagenTime.js";
import { readAll } from "./readAll.ts";
import { shouldAlertOnChange } from "./opsAlertDedupe.js";
import { YOUTH_GROUP_SIZE, YOUTH_POOL_SQUADS } from "./youthPoolAssignment.js";
import { youthSeatColumn } from "./youthSeatPlan.js";

type Squad = "u23" | "junior";
interface Group { id: number; squad: string; retired_at: string | null }
interface Team { id: string; is_ai: boolean | null; u23_league_division_id: number | null; junior_league_division_id: number | null }
interface SquadPlaces { squad: Squad; groups: number; left: number }

/** Grænserne, laveste først: ejerens 24 (én hel gruppe) og en påmindelse, når det haster. */
export const PLACES_ALERT_LEVELS: readonly number[] = Object.freeze([10, YOUTH_GROUP_SIZE]);
const SQUAD_NAME: Record<Squad, string> = { u23: "U23", junior: "Junior" };
const LEVEL_NAME = new Map([[10, "meget få"], [YOUTH_GROUP_SIZE, "få"]]);

export function placesLeft({ groups, teams }: { groups: readonly Group[]; teams: readonly Team[] }): SquadPlaces[] {
  return (YOUTH_POOL_SQUADS as readonly Squad[]).flatMap((squad) => {
    const open = new Set(groups.filter((g) => g.squad === squad && g.retired_at == null).map((g) => g.id));
    if (open.size === 0) return [];
    const column = youthSeatColumn(squad) as "u23_league_division_id" | "junior_league_division_id";
    const taken = teams.filter((t) => t.is_ai !== true && t[column] != null && open.has(t[column] as number)).length;
    return [{ squad, groups: open.size, left: open.size * YOUTH_GROUP_SIZE - taken }];
  });
}

export async function runYouthPlacesWatch({ supabase, captureExceptionFn, now = new Date() }: {
  supabase: any; captureExceptionFn: (err: unknown, context?: Record<string, unknown>) => void; now?: Date;
}) {
  const [groups, teams] = await Promise.all([
    readAll(() => supabase.from("league_divisions").select("id, squad, retired_at").in("squad", [...YOUTH_POOL_SQUADS])),
    readAll(() => supabase.from("teams").select("id, is_ai, u23_league_division_id, junior_league_division_id")),
  ]);
  const squads = placesLeft({ groups: groups as unknown as Group[], teams: teams as unknown as Team[] });
  const state = (alertKey: string, signature: string, claim: boolean) =>
    shouldAlertOnChange({ supabase, alertKey, signature, claim, now, captureExceptionFn, alertOnReadError: false });

  // Hver grænse husker for sig selv, om den er sagt. Er der plads igen, nulstilles den uden en besked.
  const unsaid: { squad: Squad; key: string }[] = [];
  for (const { squad, left } of squads) for (const limit of PLACES_ALERT_LEVELS) {
    const key = `youth-places-${squad}-${limit}`, low = left <= limit;
    const { alert } = await state(key, low ? "low" : "", !low);
    if (low && alert) unsaid.push({ squad, key });
  }
  if (!unsaid.length) return { squads, alerted: [] as Squad[] };

  // Dagens ene besked. Er den brugt, venter resten til i morgen; kan den ikke gemmes, sendes intet.
  const today = copenhagenDateString(now), DAY = "youth-places-day";
  if (!(await state(DAY, today, true)).alert || (await state(DAY, today, false)).alert) return { squads, alerted: [] as Squad[] };

  const low = squads.flatMap(({ squad, left }) => {
    const limit = PLACES_ALERT_LEVELS.find((l) => left <= l);
    return limit === undefined ? [] : [`${SQUAD_NAME[squad]}: ${LEVEL_NAME.get(limit)}`];
  });
  captureExceptionFn(new Error(`Ungdomsløb: få pladser tilbage til managere (${low.join(", ")}). Spørg ejeren, om en reservegruppe skal åbnes. Ingen gruppe åbner af sig selv.`),
    { level: "error", fingerprint: ["youth-places-watch", today], tags: { cron: "youth-places-watch" } });
  for (const { key } of unsaid) await state(key, "low", true);
  return { squads, alerted: [...new Set(unsaid.map((u) => u.squad))] };
}
