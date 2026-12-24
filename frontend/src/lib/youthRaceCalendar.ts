// #5843: ungdomsløbenes kalender og resultater (U23-/Junior-siderne).
//
// Ren model, ingen I/O: tager løbene i holdets ungdomspulje, deres etape-slots
// og holdets egne entries, og deler dem i Calendar (ikke afsluttet, stigende
// start) og Results (afsluttet, nyeste først). Selve udtagelsen sker på den
// eksisterende løbsside (/races/:id → Hold-fanen), præcis som for seniorløb.
import { isClosedGroupRace } from "./closedGroupRaces.ts";

export interface YouthRaceRow {
  id: string;
  name: string;
  race_type: string | null;
  stages: number | null;
  stages_completed: number | null;
  status: string | null;
  // #9205: sat naar loebet blev aflyst uden felt ved foerste start (efter migrationen).
  cancelled_at?: string | null;
  // #9231: 'no_field' (#9205) eller 'missed_date' (kunne ikke koeres paa sin dato).
  cancel_reason?: string | null;
}

export interface YouthScheduleRow {
  race_id: string;
  stage_number: number | null;
  scheduled_at: string | null;
}

export interface YouthEntryRow {
  race_id: string;
  is_auto_filled: boolean | null;
}

export type YouthSelectionState = "manual" | "auto" | "none";

export interface YouthRaceItem {
  id: string;
  name: string;
  stages: number;
  stagesCompleted: number;
  status: string;
  startsAt: string | null;
  endsAt: string | null;
  riders: number;
  selection: YouthSelectionState;
  /** #9205: aflyst uden felt ved foerste start; aldrig koert. */
  cancelled: boolean;
  /** #9231: grunden til aflysningen, saa teksten altid er sand. */
  cancelReason: string | null;
}

function selectionState(entries: YouthEntryRow[]): YouthSelectionState {
  if (!entries.length) return "none";
  return entries.every((e) => e.is_auto_filled) ? "auto" : "manual";
}

export function buildYouthRaceItems(
  races: YouthRaceRow[],
  schedule: YouthScheduleRow[],
  entries: YouthEntryRow[],
): { calendar: YouthRaceItem[]; results: YouthRaceItem[] } {
  const slots = new Map<string, string[]>();
  for (const s of schedule) {
    if (!s.scheduled_at) continue;
    const list = slots.get(s.race_id) ?? [];
    list.push(s.scheduled_at);
    slots.set(s.race_id, list);
  }
  const entriesByRace = new Map<string, YouthEntryRow[]>();
  for (const e of entries) {
    const list = entriesByRace.get(e.race_id) ?? [];
    list.push(e);
    entriesByRace.set(e.race_id, list);
  }

  const items: YouthRaceItem[] = races.filter((r) => !isClosedGroupRace(r)).map((r) => {
    const times = (slots.get(r.id) ?? []).slice().sort();
    const own = entriesByRace.get(r.id) ?? [];
    return {
      id: r.id,
      name: r.name,
      stages: r.stages ?? 1,
      stagesCompleted: r.stages_completed ?? 0,
      status: r.status ?? "scheduled",
      startsAt: times[0] ?? null,
      endsAt: times[times.length - 1] ?? null,
      riders: own.length,
      selection: selectionState(own),
      cancelled: Boolean(r.cancelled_at),
      cancelReason: r.cancelled_at ? (r.cancel_reason ?? null) : null,
    };
  });

  const byStart = (a: YouthRaceItem, b: YouthRaceItem) =>
    String(a.startsAt ?? "9999").localeCompare(String(b.startsAt ?? "9999")) || a.name.localeCompare(b.name);
  const calendar = items.filter((i) => i.status !== "completed").sort(byStart);
  const results = items.filter((i) => i.status === "completed").sort((a, b) => byStart(b, a));
  return { calendar, results };
}

/** Kan manageren stadig ændre truppen? Samme gate som PUT /selection: planlagt og ingen etape kørt. */
export function youthSelectionOpen(item: YouthRaceItem): boolean {
  return item.status === "scheduled" && item.stagesCompleted === 0;
}

export interface YouthPoolTeam {
  league_division_id?: number | null;
  u23_league_division_id?: number | null;
  junior_league_division_id?: number | null;
}

/**
 * Holdets pulje for en ungdomstrup. Aldrig seniorpuljen (league_division_id):
 * et hold i senior-division 1 kan ligge i U23-pulje 24 (prod 28/9, #5843).
 */
export function youthPoolIdFor(team: YouthPoolTeam | null | undefined, squad: "u23" | "junior"): number | null {
  if (!team) return null;
  const id = squad === "u23" ? team.u23_league_division_id : team.junior_league_division_id;
  return id == null ? null : id;
}
