// #8419 (ejer 23/12): saesonens loeb paa en linje, oeverst i Saeson paa den nye planlaegningsside.
// Ren beregning oven paa lib/seasonTimeline.js; data er matrixens eget svar, saa intet hentes igen.
import { buildWeekTicks, dayIndex, isoOfDayIndex, seasonRange } from "../../lib/seasonTimeline.js";
import { isRacePast, raceReadiness, type Readiness, type ReadinessState, type SeasonRace } from "../../lib/planningWorkbench.ts";

/** `planned`: saesonen er skrivebeskyttet, saa loebet beder ikke om ryttere endnu. */
export type TimelineState = ReadinessState | "planned";

export interface TimelineRace {
  id: string;
  name: string;
  raceClass?: string | null;
  stages?: number;
  gameDayStart?: number | null;
  gameDayEnd?: number | null;
  sizeMax?: number;
  status?: string;
  lineupLocked?: boolean;
  didNotStart?: boolean;
}

export interface TimelineSpan {
  id: string;
  name: string;
  stages: number;
  /** Klar, mangler, laast eller afmeldt: loebslistens egen regel (raceReadiness). */
  readiness: Omit<Readiness, "state"> & { state: TimelineState };
  monument: boolean;
  /** Grand Tour: "21 etaper · GT", som paa den gamle Saeson. */
  gt: boolean;
  /** Foerste dag paa linjen (0 = saesonens foerste loebsdag). */
  day: number;
  days: number;
  /** Loebsdagen i saesonen (1 = saesonens foerste dag paa tvaers af alle puljer), samme tal som paa den gamle side. */
  seasonDay: number;
}

export interface TimelineOptions {
  /** De GEMTE afmeldinger, ligesom antallet er det gemte: en kladde maa ikke aendre det ene uden det andet. */
  withdrawn?: string[];
  /** Udtagne pr. loeb, der er skadet ved start. */
  injured?: Map<string, number>;
  readOnly?: boolean;
}

export interface TimelineModel {
  spans: TimelineSpan[];
  dayCount: number;
  /** Alle saesonens dage, ogsaa dem hvor kun andre puljer koerer. */
  seasonDays: number;
  dateOf: (seasonDay: number) => string;
  ticks: Array<{ iso: string; day: number }>;
  today: number | null;
}

export interface TimelineBand extends TimelineSpan {
  lane: number;
  left: number;
  width: number;
  /** Navnet, delt paa hoejst to linjer. Et etapeloeb staar altid paa een, saa etaperne kan staa under. */
  lines: string[];
  /** Antallet staar paa sidste linje efter navnet; ellers paa sin egen linje under. */
  countInline: boolean;
}

export interface TimelineLayout {
  bands: TimelineBand[];
  laneCount: number;
  dayWidth: number;
}

/** "3/6": gemte ryttere, der kan koere, af pladserne. Et afmeldt loeb og et loeb i en kommende saeson har intet antal. */
export const squadCount = ({ readiness }: Pick<TimelineSpan, "readiness">): string | null =>
  readiness.state === "withdrawn" || readiness.state === "didNotStart" || readiness.state === "planned" || !readiness.target ? null : `${readiness.picked}/${readiness.target}`;

/**
 * Loebslistens regel, saa siderne aldrig er uenige om en trup. Et koert loeb er laast, ogsaa hvis svaret
 * ikke siger det: der er intet at goere. Det er der heller ikke i en skrivebeskyttet saeson.
 */
function readinessOf(race: TimelineRace, picked: number, { withdrawn, injured, readOnly }: TimelineOptions): TimelineSpan["readiness"] {
  const readiness = raceReadiness(race as SeasonRace, picked, new Set(withdrawn), injured?.get(race.id));
  if (readiness.state === "withdrawn" || readiness.state === "didNotStart") return readiness;
  const past = race.status != null && isRacePast(race as SeasonRace);
  const state: TimelineState = past || readiness.state === "locked" ? "locked" : readOnly ? "planned" : readiness.state;
  return { ...readiness, state };
}

/** Luft i baandet: 8 px i hver side, kant og 2 px til afrunding. */
const BAND_PADDING = 20;
const BAND_GAP = 2;
/** Luft mellem navnet og antallet paa samme linje. */
export const COUNT_GAP = 6;
/** Dagene fylder mindst saa stor en del af linjen, ogsaa naar det sidste loeb har et langt navn. */
const MIN_RAIL_SHARE = 0.6;

export function buildSeasonTimeline(
  races: TimelineRace[],
  dayDates: Array<{ gameDay: number; date: string }>,
  pickedByRace: Record<string, number>,
  todayIso: string,
  options: TimelineOptions = {},
): TimelineModel | null {
  const dateOf = new Map(dayDates.map((d) => [d.gameDay, d.date]));
  const dated = races.flatMap((race) => {
    const startDate = race.gameDayStart != null ? dateOf.get(race.gameDayStart) : undefined;
    const endDate = race.gameDayEnd != null ? dateOf.get(race.gameDayEnd) : startDate;
    if (!startDate || !endDate) return [];
    const stages = race.stages ?? 1;
    const readiness = readinessOf(race, pickedByRace[race.id] ?? 0, options);
    return [{ id: race.id, name: race.name, stages, readiness, monument: race.raceClass === "Monuments", gt: race.raceClass === "TourFrance" || race.raceClass === "GiroVuelta", startDate, endDate }];
  });
  const season = seasonRange(dated);
  if (!season) return null;
  const day = (iso: string) => (dayIndex(iso) ?? 0) - (dayIndex(season.startIso) ?? 0);
  const dayCount = day(season.endIso) + 1;
  const today = day(todayIso);
  const allDays = dayDates.map((d) => dayIndex(d.date)).filter((d): d is number => d != null);
  const firstDay = Math.min(...allDays);
  return {
    spans: dated.map(({ startDate, endDate, ...race }) => ({ ...race, day: day(startDate), days: Math.max(1, day(endDate) - day(startDate) + 1), seasonDay: (dayIndex(startDate) ?? 0) - firstDay + 1 })),
    dayCount,
    seasonDays: Math.max(...allDays) - firstDay + 1,
    dateOf: (seasonDay) => isoOfDayIndex(firstDay + seasonDay - 1),
    ticks: buildWeekTicks(season.startIso, season.endIso).map((tick) => ({ iso: tick.iso, day: day(tick.iso) })),
    today: today >= 0 && today < dayCount ? today : null,
  };
}

/** Den deling i to linjer, der giver det smalleste baand, naar `tail` px skal staa efter sidste linje. Kun ved mellemrum. */
export function twoLines(name: string, measure: (text: string) => number, tail = 0): string[] {
  const words = name.split(" ");
  let best = [name];
  // Uden deling staar antallet paa linjen under og koster ingen bredde.
  let bestWidth = measure(name);
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(measure(lines[0]), measure(lines[1]) + tail);
    if (width < bestWidth) [best, bestWidth] = [lines, width];
  }
  return best;
}

/**
 * Laegger loebene ud paa `width` pixel. Et navn bliver aldrig skaaret af: baandet er mindst saa bredt som
 * navnet, og loeb, der saa roerer hinanden, faar hver sin bane. Har det sidste loeb brug for mere plads end
 * sine dage, bliver dagene lidt smallere, saa linjen stadig slutter ved kanten. Startdagen er altid den rigtige.
 */
export function layoutTimeline(
  model: TimelineModel,
  width: number,
  measure: (text: string) => number,
  stagesText: (stages: number, gt: boolean) => string = String,
): TimelineLayout {
  const sized = model.spans.map((span) => {
    const count = squadCount(span);
    const tail = count ? COUNT_GAP + measure(count) : 0;
    const short = span.stages > 1 ? [span.name] : twoLines(span.name, measure, tail);
    const under = span.stages > 1 ? measure(stagesText(span.stages, span.gt)) + tail : short.length > 1 ? measure(short[1]) + tail : tail;
    return { ...span, short, need: Math.ceil(Math.max(measure(short[0]), under)) + BAND_PADDING };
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
      return { ...span, lane, left, width: outer - BAND_GAP, lines, countInline: lines.length > 1 };
    });
  return { bands: bands.sort((a, b) => a.left - b.left || a.lane - b.lane), laneCount: lanes.length, dayWidth };
}
