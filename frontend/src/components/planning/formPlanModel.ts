// #8419 · Form under Saeson: den samme plan vist rytter for rytter (Trup) og loeb for loeb (Loeb), ejer 1/1.
// Begge visninger bygges af den samme liste af pladser (riderEntries), saa de aldrig kan vise noget forskelligt.
import { dateToOrdinal as dateToOrdinalBase } from "../planner/plannerShared.js";
import {
  isPeakTargetOpen as isPeakTargetOpenBase,
  locksImmediatelyRaceIds as locksImmediatelyRaceIdsBase,
  paybackRiskRaceIds as paybackRiskRaceIdsBase,
  pendingSuggestionPairs as pendingSuggestionPairsBase,
  riderPendingSuggestions as riderPendingSuggestionsBase,
  splitPlannerSquads as splitPlannerSquadsBase,
  squadSlots as squadSlotsBase,
} from "../planner/plannerSquadModel.js";
import { riderSuitability as riderSuitabilityBase } from "../../lib/suitability.js";

const dateToOrdinal = dateToOrdinalBase as (date: unknown) => number | null;
const isPeakTargetOpen = isPeakTargetOpenBase as (race: unknown, todayOrd: number | null) => boolean;
const locksImmediatelyRaceIds = locksImmediatelyRaceIdsBase as (args: { races: unknown[]; todayOrd: number | null }) => Set<string>;
const paybackRiskRaceIds = paybackRiskRaceIdsBase as (args: Record<string, unknown>) => Set<string>;
const pendingSuggestionPairs = pendingSuggestionPairsBase as (riders: unknown[]) => Array<{ riderId: string; raceId: string }>;
const riderPendingSuggestions = riderPendingSuggestionsBase as (rider: unknown) => PlanPeak[];
const splitPlannerSquads = splitPlannerSquadsBase as (riders: unknown[]) => { senior: PlanRider[]; youthWithPeaks: PlanRider[] };
const squadSlots = squadSlotsBase as (rider: unknown, max: number) => Array<{ key: string; peak: PlanPeak | null }>;
const riderSuitability = riderSuitabilityBase as (abilities: unknown, demand: unknown) => { score: number };

export const FORM_VIEWS = ["squad", "race", "season"] as const;
export type FormView = (typeof FORM_VIEWS)[number];

/** Spillerens valg huskes i browseren, som linsen (ingen spilstate). */
export const FORM_VIEW_STORAGE_KEY = "cz.planning.formView";

export function isFormView(value: unknown): value is FormView {
  return typeof value === "string" && (FORM_VIEWS as readonly string[]).includes(value);
}

/** Trup er valgt foerste gang. */
export function readStoredFormView(storage: Pick<Storage, "getItem"> | null | undefined): FormView {
  try {
    const value = storage?.getItem(FORM_VIEW_STORAGE_KEY);
    return isFormView(value) ? value : "squad";
  } catch {
    return "squad";
  }
}

export function storeFormView(storage: Pick<Storage, "setItem"> | null | undefined, view: FormView): void {
  try {
    storage?.setItem(FORM_VIEW_STORAGE_KEY, view);
  } catch {
    // Privat vindue eller blokeret lager: valget huskes bare ikke.
  }
}

export interface PlanPeak {
  id: string;
  targetRaceId?: string | null;
  targetRaceName?: string | null;
  isSuggestion?: boolean;
  locked?: boolean;
  windowStart?: string | null;
  windowEnd?: string | null;
  status?: string | null;
  value?: { floor?: number | null; ceiling?: number | null; current?: number | null; payback?: number | null } | null;
  paybackCollisions?: Array<{ raceId: string; raceName?: string | null }>;
}

export interface PlanRider {
  id: string;
  firstname?: string | null;
  lastname?: string | null;
  nationality?: string | null;
  rating?: number | null;
  form?: number | null;
  abilities?: Record<string, number> | null;
  peaks?: PlanPeak[];
}

export interface PlanRace {
  id: string;
  name: string;
  date?: string | null;
  dateEnd?: string | null;
  demandVector?: Record<string, number> | null;
  isMine?: boolean;
  started?: boolean;
}

export interface PlanEntry {
  kind: "peak" | "suggestion";
  key: string;
  peak: PlanPeak;
}

/** Bedste ryttere foerst, som truppen ellers staar. Kun seniorer planlaegges her (#5992). */
export function planRiders(riders: PlanRider[] | null | undefined): { senior: PlanRider[]; youthWithPeaks: PlanRider[] } {
  const { senior, youthWithPeaks } = splitPlannerSquads(riders ?? []);
  const sorted = [...senior].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || String(a.lastname).localeCompare(String(b.lastname)));
  return { senior: sorted, youthWithPeaks };
}

/** Rytterens egne formtoppe, derefter assistentens forslag. Et forslag er aldrig en formtop (#4212). */
export function riderEntries(rider: PlanRider): PlanEntry[] {
  const own = squadSlots(rider, 0).flatMap((slot) => (slot.peak ? [slot.peak] : []));
  return [
    ...own.map((peak): PlanEntry => ({ kind: "peak", key: String(peak.id), peak })),
    ...riderPendingSuggestions(rider).map((peak): PlanEntry => ({ kind: "suggestion", key: String(peak.id), peak })),
  ];
}

export const ownPeakCount = (rider: PlanRider): number => (rider.peaks ?? []).filter((p) => !p.isSuggestion).length;

export interface PlanRaceBlock {
  id: string;
  name: string;
  race: PlanRace | null;
  rows: Array<{ rider: PlanRider; entry: PlanEntry }>;
}

/** Loeb med mindst én formtop eller ét forslag, i datoorden; rytterne staar i truppens raekkefoelge. */
export function planRaceBlocks(senior: PlanRider[], races: PlanRace[] | null | undefined): PlanRaceBlock[] {
  const raceById = new Map((races ?? []).map((race) => [race.id, race]));
  const blocks = new Map<string, PlanRaceBlock & { ord: number }>();
  for (const rider of senior) {
    for (const entry of riderEntries(rider)) {
      const id = entry.peak.targetRaceId;
      if (!id) continue;
      const race = raceById.get(id) ?? null;
      let block = blocks.get(id);
      if (!block) {
        block = { id, name: race?.name ?? entry.peak.targetRaceName ?? "", race, rows: [], ord: dateToOrdinal(race?.date ?? entry.peak.windowStart) ?? Infinity };
        blocks.set(id, block);
      }
      block.rows.push({ rider, entry });
    }
  }
  return [...blocks.values()].sort((a, b) => a.ord - b.ord || a.name.localeCompare(b.name));
}

export interface RiderChoice {
  rider: PlanRider;
  fit: number;
  /** Hvad spilleren skal vide, foer der vaelges. */
  warning: "locksNow" | "payback" | null;
}

/** Ryttere, der kan faa en formtop til loebet: en ledig plads, og loebet er hverken valgt eller foreslaaet. Bedste match foerst. */
export function riderChoicesFor({ race, senior, races, maxPerRider, paybackDays, todayOrd }: {
  race: PlanRace | null;
  senior: PlanRider[];
  races: PlanRace[] | null | undefined;
  maxPerRider: number;
  paybackDays: number;
  todayOrd: number | null;
}): RiderChoice[] {
  if (!race?.isMine || !isPeakTargetOpen(race, todayOrd)) return [];
  const locksNow = locksImmediatelyRaceIds({ races: [race], todayOrd }).has(race.id);
  return senior
    .filter((rider) => ownPeakCount(rider) < maxPerRider && !(rider.peaks ?? []).some((p) => p.targetRaceId === race.id))
    .map((rider): RiderChoice => ({
      rider,
      fit: riderSuitability(rider.abilities, race.demandVector).score,
      warning: locksNow ? "locksNow" : paybackRiskRaceIds({ rider, races: races ?? [], paybackDays }).has(race.id) ? "payback" : null,
    }))
    .sort((a, b) => b.fit - a.fit);
}

/** Loeb uden egen blok, som mindst én rytter kan faa en formtop til. */
export function otherRaces({ blocks, senior, races, maxPerRider, todayOrd }: {
  blocks: PlanRaceBlock[];
  senior: PlanRider[];
  races: PlanRace[] | null | undefined;
  maxPerRider: number;
  todayOrd: number | null;
}): PlanRace[] {
  if (!senior.some((rider) => ownPeakCount(rider) < maxPerRider)) return [];
  const shown = new Set(blocks.map((b) => b.id));
  return (races ?? [])
    .filter((race) => race.isMine && !shown.has(race.id) && isPeakTargetOpen(race, todayOrd))
    .sort((a, b) => (dateToOrdinal(a.date) ?? 0) - (dateToOrdinal(b.date) ?? 0) || a.name.localeCompare(b.name));
}

/** Forslag, der laaser i samme oejeblik, de accepteres, samlet pr. loeb: det "Acceptér alle" skal sige foerst. */
export function suggestionsLockingNow({ riders, races, todayOrd }: {
  riders: PlanRider[] | null | undefined;
  races: PlanRace[] | null | undefined;
  todayOrd: number | null;
}): { count: number; byRace: Array<{ id: string; name: string; count: number }> } {
  const locks = locksImmediatelyRaceIds({ races: races ?? [], todayOrd });
  const raceById = new Map((races ?? []).map((race) => [race.id, race]));
  const counts = new Map<string, number>();
  for (const { raceId } of pendingSuggestionPairs(riders ?? [])) if (locks.has(raceId)) counts.set(raceId, (counts.get(raceId) ?? 0) + 1);
  const byRace = [...counts].map(([id, count]) => ({ id, name: raceById.get(id)?.name ?? "", count }))
    .sort((a, b) => (dateToOrdinal(raceById.get(a.id)?.date) ?? 0) - (dateToOrdinal(raceById.get(b.id)?.date) ?? 0));
  return { count: byRace.reduce((n, r) => n + r.count, 0), byRace };
}
