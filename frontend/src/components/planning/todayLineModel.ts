// #8419 (ejer 25/12, "smal linje øverst i ugen"): dagens løb på én linje øverst i Uge.
// Dagen er spillets dag (dansk tid), som ugens "I dag"; klokkeslættet vises på spillerens eget ur.
import { copenhagenToday, raceEndDate, raceReadiness, raceStartDate, type Readiness, type SeasonRace } from "../../lib/planningWorkbench.ts";

const EPOCH = "1970-01-01T00:00:00Z";

export interface StageTime {
  race_id: string;
  stage_number: number;
  scheduled_at: string;
}

export interface TodayRace {
  race: SeasonRace;
  /** Null, når tiderne ikke kunne hentes: løbet vises uden klokkeslæt. */
  startAt: string | null;
  /** Etapens nummer i et etapeløb; null for et endagsløb. */
  stage: number | null;
  readiness: Readiness;
}

/** Løb, hvis periode dækker i dag. Et etapeløb på hviledag er ikke med: en hel dato uden
 * etape. En dato har flere løbsdage, så et enkelt hul mellem etaperne er ikke en hviledag (CALENDAR_RULES). */
export function racesAround(races: SeasonRace[], dates: Map<number, string>, today: string): string[] {
  return races
    .filter((r) => {
      const start = raceStartDate(r, dates);
      const rest = new Set(r.restGameDays ?? []);
      const own = [...dates].filter(([day, date]) => date === today && day >= r.gameDayStart && day <= r.gameDayEnd);
      const rests = own.length > 0 && own.every(([day]) => rest.has(day));
      return !rests && !!start && start <= today && (raceEndDate(r, dates) ?? start) >= today;
    })
    .map((r) => r.id);
}

/** Dagens løb efter starttid. `races` er løbene fra racesAround; uden tider (null) står de uden klokkeslæt og etape. Køres flere etaper samme dag, står løbet én gang med den næste, der ikke er kørt. */
export function todayRaces(
  races: SeasonRace[],
  times: StageTime[] | null,
  today: string,
  counts: Map<string, number>,
  withdrawn: Set<string>,
  injured: Map<string, number>,
): TodayRace[] {
  return races
    .flatMap((race): TodayRace[] => {
      const readiness = raceReadiness(race, counts.get(race.id) ?? 0, withdrawn, injured.get(race.id));
      if (!times) return [{ race, startAt: null, stage: null, readiness }];
      const own = times
        .filter((s) => s.race_id === race.id && copenhagenToday(new Date(s.scheduled_at)) === today)
        .sort((a, b) => a.stage_number - b.stage_number);
      const next = own.find((s) => s.stage_number > race.stagesCompleted) ?? own.at(-1);
      if (!next) return [];
      return [{
        race,
        startAt: next.scheduled_at,
        stage: race.stages > 1 ? next.stage_number : null,
        readiness,
      }];
    })
    .sort((a, b) => Date.parse(a.startAt ?? EPOCH) - Date.parse(b.startAt ?? EPOCH) || a.race.name.localeCompare(b.race.name));
}
