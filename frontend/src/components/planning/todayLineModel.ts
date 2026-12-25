// #8419 (ejer 25/12, "smal linje øverst i ugen"): dagens løb på én linje øverst i Uge.
// Dagen er spillets dag (dansk tid), som ugens "I dag"; klokkeslættet vises på spillerens eget ur.
import { copenhagenToday, raceEndDate, raceReadiness, raceStartDate, type Readiness, type SeasonRace } from "../../lib/planningWorkbench.ts";

export interface StageTime {
  race_id: string;
  stage_number: number;
  scheduled_at: string;
}

export interface TodayRace {
  race: SeasonRace;
  startAt: string;
  /** Etapens nummer i et etapeløb; null for et endagsløb. */
  stage: number | null;
  readiness: Readiness;
}

/** Løb, hvis periode dækker i dag. Om der køres en etape i dag, afgør etapernes tider (hviledage). */
export function racesAround(races: SeasonRace[], dates: Map<number, string>, today: string): string[] {
  return races
    .filter((r) => {
      const start = raceStartDate(r, dates);
      return !!start && start <= today && (raceEndDate(r, dates) ?? start) >= today;
    })
    .map((r) => r.id);
}

/** Dagens løb efter starttid. Køres flere etaper samme dag, står løbet én gang med den næste, der ikke er kørt. */
export function todayRaces(
  races: SeasonRace[],
  times: StageTime[],
  today: string,
  counts: Map<string, number>,
  withdrawn: Set<string>,
  injured: Map<string, number>,
): TodayRace[] {
  return races
    .flatMap((race) => {
      const own = times
        .filter((s) => s.race_id === race.id && copenhagenToday(new Date(s.scheduled_at)) === today)
        .sort((a, b) => a.stage_number - b.stage_number);
      const next = own.find((s) => s.stage_number > race.stagesCompleted) ?? own.at(-1);
      if (!next) return [];
      return [{
        race,
        startAt: next.scheduled_at,
        stage: race.stages > 1 ? next.stage_number : null,
        readiness: raceReadiness(race, counts.get(race.id) ?? 0, withdrawn, injured.get(race.id)),
      }];
    })
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.race.name.localeCompare(b.race.name));
}
