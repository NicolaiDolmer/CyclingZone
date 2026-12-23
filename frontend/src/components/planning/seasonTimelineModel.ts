// #8419 (ejer 23/12): saesonens loeb paa en linje, oeverst i Saeson paa den nye planlaegningsside.
// Ren beregning oven paa lib/seasonTimeline.js; data er matrixens eget svar, saa intet hentes igen.
import { buildWeekTicks, dayIndex, seasonRange } from "../../lib/seasonTimeline.js";

export interface TimelineRace {
  id: string;
  name: string;
  raceClass?: string | null;
  stages?: number;
  gameDayStart?: number | null;
  gameDayEnd?: number | null;
}

export type TimelineKind = "monument" | "stageRace" | "saved" | "open";

export interface TimelineSpan {
  id: string;
  name: string;
  stages: number;
  kind: TimelineKind;
  /** Foerste dag paa linjen (0 = saesonens foerste loebsdag). */
  day: number;
  days: number;
}

export interface TimelineModel {
  spans: TimelineSpan[];
  dayCount: number;
  ticks: Array<{ iso: string; day: number }>;
  today: number | null;
}

export interface TimelineBand extends TimelineSpan {
  lane: number;
  left: number;
  width: number;
  /** Navnet, delt paa hoejst to linjer. Et etapeloeb staar altid paa een, saa etaperne kan staa under. */
  lines: string[];
}

export interface TimelineLayout {
  bands: TimelineBand[];
  laneCount: number;
  dayWidth: number;
}

/** Luft i baandet: 8 px i hver side, kant og 2 px til afrunding. */
const BAND_PADDING = 20;
const BAND_GAP = 2;
/** Dagene fylder mindst saa stor en del af linjen, ogsaa naar det sidste loeb har et langt navn. */
const MIN_RAIL_SHARE = 0.6;

export function buildSeasonTimeline(
  races: TimelineRace[],
  dayDates: Array<{ gameDay: number; date: string }>,
  savedRaceIds: string[],
  todayIso: string,
): TimelineModel | null {
  const dateOf = new Map(dayDates.map((d) => [d.gameDay, d.date]));
  const saved = new Set(savedRaceIds);
  const dated = races.flatMap((race) => {
    const startDate = race.gameDayStart != null ? dateOf.get(race.gameDayStart) : undefined;
    const endDate = race.gameDayEnd != null ? dateOf.get(race.gameDayEnd) : startDate;
    if (!startDate || !endDate) return [];
    const stages = race.stages ?? 1;
    const kind: TimelineKind = race.raceClass === "Monuments" ? "monument" : stages > 1 ? "stageRace" : saved.has(race.id) ? "saved" : "open";
    return [{ id: race.id, name: race.name, stages, kind, startDate, endDate }];
  });
  const season = seasonRange(dated);
  if (!season) return null;
  const day = (iso: string) => (dayIndex(iso) ?? 0) - (dayIndex(season.startIso) ?? 0);
  const dayCount = day(season.endIso) + 1;
  const today = day(todayIso);
  return {
    spans: dated.map(({ startDate, endDate, ...race }) => ({ ...race, day: day(startDate), days: Math.max(1, day(endDate) - day(startDate) + 1) })),
    dayCount,
    ticks: buildWeekTicks(season.startIso, season.endIso).map((tick) => ({ iso: tick.iso, day: day(tick.iso) })),
    today: today >= 0 && today < dayCount ? today : null,
  };
}

/** Den deling i to linjer, der giver det smalleste baand. Der deles kun ved mellemrum. */
export function twoLines(name: string, measure: (text: string) => number): string[] {
  const words = name.split(" ");
  let best = [name];
  let bestWidth = measure(name);
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(...lines.map(measure));
    if (width < bestWidth) [best, bestWidth] = [lines, width];
  }
  return best;
}

/**
 * Laegger loebene ud paa `width` pixel. Et navn bliver aldrig skaaret af: baandet er mindst saa bredt som
 * navnet, og loeb, der saa roerer hinanden, faar hver sin bane. Har det sidste loeb brug for mere plads end
 * sine dage, bliver dagene lidt smallere, saa linjen stadig slutter ved kanten. Startdagen er altid den rigtige.
 */
export function layoutTimeline(model: TimelineModel, width: number, measure: (text: string) => number): TimelineLayout {
  const sized = model.spans.map((span) => {
    const short = span.stages > 1 ? [span.name] : twoLines(span.name, measure);
    return { ...span, short, need: Math.ceil(Math.max(...short.map(measure))) + BAND_PADDING };
  });
  const rail = sized.reduce((min, b) => (b.day > 0 ? Math.min(min, ((width - b.need) * model.dayCount) / b.day) : min), width);
  const dayWidth = Math.max(rail, width * MIN_RAIL_SHARE) / model.dayCount;
  const lanes: Array<Array<[number, number]>> = [];
  const bands = [...sized]
    .sort((a, b) => b.days - a.days || a.day - b.day)
    .map(({ short, need, ...span }) => {
      const left = span.day * dayWidth;
      const outer = Math.max(span.days * dayWidth, need + BAND_GAP);
      const free = lanes.findIndex((lane) => lane.every(([from, to]) => left + outer <= from + 0.01 || left >= to - 0.01));
      const lane = free === -1 ? lanes.push([]) - 1 : free;
      lanes[lane].push([left, left + outer]);
      const lines = measure(span.name) + BAND_PADDING <= outer - BAND_GAP ? [span.name] : short;
      return { ...span, lane, left, width: outer - BAND_GAP, lines };
    });
  return { bands: bands.sort((a, b) => a.left - b.left || a.lane - b.lane), laneCount: lanes.length, dayWidth };
}
