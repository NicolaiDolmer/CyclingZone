// #9499: hvad en flytning mellem trupper koster i løb (GET /riders/:id/move-race-impact).
// Serveren afgør reglen; her vælges kun, hvad dialogen viser, og i hvilken rækkefølge.
import { formatClock24, intlLocale } from "./intlLocale.ts";

const GAME_TZ = "Europe/Copenhagen";
/** Så mange løb nævnes ved navn; resten tælles ("og 4 mere"). */
export const MAX_NAMED_RACES = 3;
/** Løb under minimum går forud og må fylde lidt mere; de nærmeste først. */
export const MAX_SHORT_RACES = 6;

export interface MoveRace { raceId: string; name: string | null; startsAt: string | null; ridersLeft: number }
export interface MoveRaceImpact {
  locked: { errorCode: string; errorParams?: Record<string, unknown>; error?: string } | null;
  minRiders: number;
  races: MoveRace[];
}

/** "17 Dec, 15:00" i spillets tid; tom streng uden starttid. */
export function raceStartLabel(startsAt: string | null | undefined, language: string): string {
  if (!startsAt) return "";
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Intl.DateTimeFormat(intlLocale(language), { timeZone: GAME_TZ, day: "numeric", month: "short" }).format(date);
  return `${day}, ${formatClock24(date, GAME_TZ)}`;
}

/** De første løb ved navn, antallet af resten, og de løb holdet ikke længere kan starte i. */
export function moveRaceRows(impact: MoveRaceImpact | null | undefined) {
  const races = impact?.locked ? [] : (impact?.races ?? []);
  const min = impact?.minRiders ?? 0;
  // Løb under minimum går forud, også når de ligger sent på listen.
  const short = races.filter((r) => r.ridersLeft < min);
  const named = [...short, ...races.filter((r) => r.ridersLeft >= min)].slice(0, Math.max(MAX_NAMED_RACES, Math.min(short.length, MAX_SHORT_RACES)));
  const shown = races.filter((r) => named.includes(r));
  return { total: races.length, shown, more: races.length - shown.length, short, min };
}
