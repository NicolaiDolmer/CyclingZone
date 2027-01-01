// #10080 · Trupperne for mange hold på én gang.
//
// Ét .in() med alle hold-id'er fejler ved ca. 400. De må heller ikke deles op i bidder, for
// en rytter kan skifte hold mellem to bidder, og så tælles han to gange eller slet ikke.
// Kan holdene ikke stå i ét opslag, læses derfor alle ryttere med et hold side for side efter
// rytter-id (readAll: id > sidste sete), og holdene vælges her. En rytters id ændrer sig
// aldrig, så han læses højst én gang.
//
// Bytter to hold ryttere mellem to sider, kan det ene stå med begges og det andet med ingen.
// Det kunne også ske før #10080, så snart trupperne fyldte mere end én side. Hvor tallet
// bliver til penge, bruges readSettledRidersOnTeams.
import { READ_IN_CHUNK_SIZE, readAll, type PagedQuery } from "./readAll.ts";

interface RiderSource {
  from(table: "riders"): { select(columns: string): PagedQuery & { not(column: string, operator: string, value: null): PagedQuery } };
}
interface RiderRow { id: string; team_id: string }

const MAX_ATTEMPTS = 5;

/** `select` skal indeholde id og team_id. Rækkerne kommer efter rytter-id, også inden for hvert hold. */
export async function readRidersOnTeams<T extends RiderRow>(
  supabase: RiderSource,
  teamIds: readonly string[],
  select: string,
): Promise<T[]> {
  const wanted = new Set(teamIds);
  if (wanted.size === 0) return [];
  if (wanted.size <= READ_IN_CHUNK_SIZE) {
    return readAll<T>(() => supabase.from("riders").select(select).in("team_id", [...wanted]));
  }
  const riders = await readAll<T>(() => supabase.from("riders").select(select).not("team_id", "is", null));
  return riders.filter((rider) => wanted.has(rider.team_id));
}

/**
 * Som readRidersOnTeams, men trupperne passer sammen: bagefter læses hold-id'erne én gang til,
 * og har nogen skiftet hold imens, læses alt forfra. Er de to læsninger ens, stod alle på de
 * hold, da den første var færdig. Falder det ikke til ro, kastes en fejl: hellere stoppe end
 * regne med forkerte trupper.
 */
export async function readSettledRidersOnTeams<T extends RiderRow>(
  supabase: RiderSource,
  teamIds: readonly string[],
  select: string,
): Promise<T[]> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const riders = await readRidersOnTeams<T>(supabase, teamIds, select);
    const now = await readRidersOnTeams<RiderRow>(supabase, teamIds, "id, team_id");
    const teamNow = new Map(now.map((rider) => [rider.id, rider.team_id]));
    if (teamNow.size === riders.length && riders.every((rider) => teamNow.get(rider.id) === rider.team_id)) return riders;
  }
  throw new Error(`ryttere skiftede hold under alle ${MAX_ATTEMPTS} læsninger`);
}
