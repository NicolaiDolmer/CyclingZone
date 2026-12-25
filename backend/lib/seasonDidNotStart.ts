// backend/lib/seasonDidNotStart.ts
// #8419 - saesonmatrixens "stillede ikke op" for loeb, der blev koert, foer registreringen fandtes (#6740).
//
// Et hold med for faa ryttere blev fjernet ved start uden en raekke i race_withdrawals, saa matrixen viste
// "3/7", som om tre ryttere havde koert. I en tidligere saeson afgoer det faktiske startfelt alle koerte loeb (skadede
// ryttere kunne ogsaa bringe et fuldt hold under minimum). I den aktuelle saeson findes registreringen, saa dér
// slaas kun loeb med for faa tilmeldte op.
import { planningDidNotStart, teamExistedAtRaceStart } from "./planningDidNotStart.ts";

// Databasen svarer hoejst 1.000 raekker ad gangen, og en trup er hoejst 9: 100 loeb pr. opslag kan aldrig blive skaaret af.
const RACES_PER_LOOKUP = 100;

interface SeasonRaceLike { id: string; stagesCompleted: number; sizeMin: number }

export async function seasonDidNotStartIds({ races, entries, withdrawnIds, pastSeason, teamCreatedAt, startOf, loadInField, onError }: {
  races: SeasonRaceLike[];
  entries: Array<{ race_id: string }>;
  withdrawnIds: ReadonlySet<string>;
  pastSeason: boolean;
  teamCreatedAt?: string | null;
  startOf: (raceId: string) => string | null | undefined;
  loadInField: (raceIds: string[]) => Promise<Map<string, boolean>>;
  onError?: (error: unknown) => void;
}): Promise<string[]> {
  const entered = new Map<string, number>();
  for (const entry of entries) entered.set(entry.race_id, (entered.get(entry.race_id) ?? 0) + 1);
  const ridden = races.filter((race) => race.stagesCompleted > 0 && !withdrawnIds.has(race.id)
    && (pastSeason || (entered.get(race.id) ?? 0) < race.sizeMin)
    && teamExistedAtRaceStart({ teamCreatedAt, raceStart: startOf(race.id) }));
  if (!ridden.length) return [];
  const ids = ridden.map((race) => race.id);
  const groups = Array.from({ length: Math.ceil(ids.length / RACES_PER_LOOKUP) }, (_, i) => ids.slice(i * RACES_PER_LOOKUP, (i + 1) * RACES_PER_LOOKUP));
  let inField: Map<string, boolean>;
  try {
    inField = new Map((await Promise.all(groups.map(loadInField))).flatMap((group) => [...group]));
  } catch (error) {
    onError?.(error); // svigter opslaget, vises loebene som foer
    return [];
  }
  return ridden.filter((race) => planningDidNotStart({
    started: true, voluntaryWithdrawn: false, explicitDidNotStart: false,
    inField: inField.get(race.id), teamCreatedAt, raceStart: startOf(race.id),
  })).map((race) => race.id);
}
