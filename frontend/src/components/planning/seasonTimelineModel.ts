// #8419 (ejer 23/12): saesonens loeb paa en linje, oeverst i Saeson paa den nye planlaegningsside.
// Ren beregning oven paa lib/seasonTimeline.js; data er matrixens eget svar, saa intet hentes igen.
import { buildWeekTicks, dateToPct, packLanes, padVisualSpan, seasonRange, spanToRect } from "../../lib/seasonTimeline.js";

export interface TimelineRace {
  id: string;
  name: string;
  raceClass?: string | null;
  stages?: number;
  gameDayStart?: number | null;
  gameDayEnd?: number | null;
}

export type TimelineKind = "monument" | "stageRace" | "saved" | "open";

export interface TimelineBand {
  id: string;
  name: string;
  stages: number;
  kind: TimelineKind;
  lane: number;
  leftPct: number;
  widthPct: number;
}

export interface TimelineModel {
  bands: TimelineBand[];
  laneCount: number;
  ticks: Array<{ iso: string; pct: number; edge: string | null }>;
  todayPct: number | null;
}

/** Et endagsloeb faar mindst saa mange dages bredde, saa hele navnet kan staa paa to linjer. */
export const MIN_BAND_DAYS = 3;

export function buildSeasonTimeline(
  races: TimelineRace[],
  dayDates: Array<{ gameDay: number; date: string }>,
  savedRaceIds: string[],
  todayIso: string,
): TimelineModel | null {
  const dateOf = new Map(dayDates.map((d) => [d.gameDay, d.date]));
  const saved = new Set(savedRaceIds);
  const spans = races.flatMap((race) => {
    const startDate = race.gameDayStart != null ? dateOf.get(race.gameDayStart) : undefined;
    const endDate = race.gameDayEnd != null ? dateOf.get(race.gameDayEnd) : startDate;
    if (!startDate || !endDate) return [];
    const stages = race.stages ?? 1;
    const kind: TimelineKind = race.raceClass === "Monuments" ? "monument" : stages > 1 ? "stageRace" : saved.has(race.id) ? "saved" : "open";
    return [{ id: race.id, name: race.name, stages, kind, startDate, endDate }];
  });
  const season = seasonRange(spans);
  if (!season) return null;
  const padded = padVisualSpan(spans, MIN_BAND_DAYS) as typeof spans;
  // Linjen forlaenges, saa saesonens sidste loeb ikke faar navnet skaaret af. Datoerne er de rigtige.
  const rail = seasonRange(padded) ?? season;
  const packed = packLanes(padded) as Array<(typeof spans)[number] & { lane: number }>;
  return {
    bands: packed.flatMap(({ startDate, endDate, ...band }) => {
      const rect = spanToRect(startDate, endDate, rail.startIso, rail.endIso);
      return rect ? [{ ...band, ...rect }] : [];
    }).sort((a, b) => a.leftPct - b.leftPct || a.lane - b.lane),
    laneCount: Math.max(0, ...packed.map((b) => b.lane + 1)),
    ticks: buildWeekTicks(season.startIso, season.endIso).map((tick) => ({
      iso: tick.iso,
      edge: tick.edge,
      pct: dateToPct(tick.iso, rail.startIso, rail.endIso) ?? 0,
    })),
    todayPct: dateToPct(todayIso, season.startIso, season.endIso) == null ? null : dateToPct(todayIso, rail.startIso, rail.endIso),
  };
}
