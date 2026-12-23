// #8931 (ejer 23/12): alarm til os, når en ungdomstrup har få pladser tilbage til managere.
//
// Et computerhold giver altid sin plads til en manager, så en trups ledige pladser er alle pladser i
// de åbne grupper minus dem, en manager har. Vagten læser kun: ingen gruppe åbner eller lukker af sig
// selv. Ved 24 eller færre skal ejeren spørges, om en reservegruppe skal åbnes; ved 10 siger den det igen.
//
// Alarmen går til den stille digest (ownerAlertRouting.js), som ender på et offentligt GitHub-issue.
// Teksten nævner derfor kun grænsen, aldrig hvor mange pladser eller managere der er.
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

export function placesLeft({ groups, teams }: { groups: readonly Group[]; teams: readonly Team[] }): SquadPlaces[] {
  return (YOUTH_POOL_SQUADS as readonly Squad[]).flatMap((squad) => {
    const open = new Set(groups.filter((g) => g.squad === squad && g.retired_at == null).map((g) => g.id));
    if (open.size === 0) return [];
    const column = youthSeatColumn(squad) as "u23_league_division_id" | "junior_league_division_id";
    const taken = teams.filter((t) => t.is_ai !== true && t[column] != null && open.has(t[column] as number)).length;
    return [{ squad, groups: open.size, left: open.size * YOUTH_GROUP_SIZE - taken }];
  });
}

export async function runYouthPlacesWatch({ supabase, sendWebhookFn, getOpsWebhookFn, captureExceptionFn, now = new Date() }: {
  supabase: any; sendWebhookFn: (url: string | null, payload: unknown) => Promise<unknown>;
  getOpsWebhookFn?: () => Promise<string | null>; captureExceptionFn?: (err: unknown, context?: unknown) => void; now?: Date;
}) {
  const [groups, teams] = await Promise.all([
    readAll(() => supabase.from("league_divisions").select("id, squad, retired_at").in("squad", [...YOUTH_POOL_SQUADS])),
    readAll(() => supabase.from("teams").select("id, is_ai, u23_league_division_id, junior_league_division_id")),
  ]);
  const squads = placesLeft({ groups: groups as unknown as Group[], teams: teams as unknown as Team[] });
  const alerted: Squad[] = [];
  for (const { squad, left } of squads) {
    const level = PLACES_ALERT_LEVELS.find((limit) => left <= limit);
    // Også uden alarm: signaturen nulstilles, så næste gang der er få pladser, siger vagten til igen.
    const { alert } = await shouldAlertOnChange({
      supabase, alertKey: `youth-places-${squad}`, signature: level === undefined ? "" : `level-${level}`, now, captureExceptionFn,
    });
    if (level === undefined || !alert) continue;
    await sendWebhookFn(getOpsWebhookFn ? await getOpsWebhookFn() : null, {
      embeds: [{
        title: `${SQUAD_NAME[squad]}: ${level} eller færre pladser til managere i ungdomsløbene`,
        description: "Spørg ejeren, om en reservegruppe skal åbnes. Ingen gruppe åbner af sig selv (#8931).",
      }],
    });
    alerted.push(squad);
  }
  return { squads, alerted };
}
