// #7880/#6182: holdets gemte startopstilling. Hver plads er en fast rytter eller åben (riderId null).
// Holdets liste "udtag aldrig" (#3374) ligger samme sted: en rytter kan ikke både have fast plads og stå på den.
// Hele opstillingen gemmes i ét databasekald (save_team_lineup_7880). Kontakten er slukket fra start.
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { DEFAULT_SQUAD, isSeniorSquadRider } from "./squads.js";

export const SAVED_LINEUP_FLAG_KEY = "saved_lineup_7880";
export const MAX_LINEUP_SLOTS_7880 = 8;

export type LineupSlot7880 = { role: string; riderId: string | null };
/** Hvorfor en fast rytter ikke kan køre for truppen. Han bliver stående, til spilleren vælger en ny. */
export type UnavailableReason7880 = "retired" | "left_team" | "sold" | "other_squad";
export type LineupRow7880 = LineupSlot7880 & { slot: number; name: string | null; unavailable: UnavailableReason7880 | null };

const ROLES = new Set(["captain", "sprint_captain", "helper", "hunter", "free_role", "co_captain", "luxury_helper"]);
const REPEATABLE = new Set(["helper", "free_role"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REFUSED = new Set(["lineup_invalid", "lineup_changed", "lineup_rider_unavailable",
  "lineup_rider_never_picked", "never_pick_invalid", "never_pick_rider_fixed", "never_pick_rider_unavailable"]);

export class LineupRefused7880 extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export async function isSavedLineupOpen(
  supabase: Parameters<typeof readFlagStage>[0], opts: Parameters<typeof evaluateFlagStage>[1] = {},
): Promise<boolean> {
  return evaluateFlagStage(await readFlagStage(supabase, SAVED_LINEUP_FLAG_KEY), opts);
}

/** Pladserne fra et kald udefra, kun med de to felter, vi gemmer. Kaster lineup_invalid. */
export function parseLineupSlots(input: unknown): LineupSlot7880[] {
  const refuse = (): never => { throw new LineupRefused7880("lineup_invalid"); };
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_LINEUP_SLOTS_7880) return refuse();
  const used = new Set<string>();
  const once = (key: string) => { if (used.has(key)) refuse(); used.add(key); };
  return input.map((slot) => {
    const { role, riderId } = slot ?? {};
    if (!ROLES.has(role) || (riderId !== null && !(typeof riderId === "string" && UUID.test(riderId)))) return refuse();
    if (!REPEATABLE.has(role)) once(role);
    if (riderId !== null) once(riderId.toLowerCase());
    return { role, riderId };
  });
}

export async function saveLineup7880(
  supabase: any, { teamId, squad, expectedVersion, slots }: { teamId: string; squad: string; expectedVersion: number; slots: unknown },
): Promise<{ version: number }> {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) throw new LineupRefused7880("lineup_invalid");
  const { data, error } = await supabase.rpc("save_team_lineup_7880", {
    p_team_id: teamId, p_squad: squad, p_expected_version: expectedVersion, p_slots: parseLineupSlots(slots),
  });
  if (error) throw REFUSED.has(error.message) ? new LineupRefused7880(error.message) : new Error(`save_team_lineup_7880: ${error.message}`);
  if (!Number.isInteger(data?.version)) throw new Error("save_team_lineup_7880: no version in the answer");
  return { version: data.version };
}

function unavailableReason(rider: any, teamId: string, squad: string): UnavailableReason7880 | null {
  if (rider.is_retired === true) return "retired";
  if (rider.team_id !== teamId) return "left_team";
  if (rider.pending_team_id) return "sold";
  return (squad === DEFAULT_SQUAD ? isSeniorSquadRider(rider) : rider.squad === squad) ? null : "other_squad";
}

/** Version 0 og ingen pladser = holdet har ingen startopstilling. Læses i ét kald, så version og pladser hører sammen. */
export async function loadLineup7880(
  supabase: any, { teamId, squad }: { teamId: string; squad: string },
): Promise<{ version: number; slots: LineupRow7880[] }> {
  const { data, error } = await supabase.from("team_lineups")
    .select("version, slots:team_lineup_slots(slot, race_role, rider_id, rider:riders(firstname, lastname, team_id, pending_team_id, is_retired, is_academy, squad))")
    .eq("team_id", teamId).eq("squad", squad).limit(1); // primærnøglen (team_id, squad) giver højst én række
  if (error) throw new Error(`team_lineups: ${error.message}`);
  const lineup = data?.[0];
  const slots = [...(lineup?.slots ?? [])].sort((a: any, b: any) => a.slot - b.slot).map((row: any) => ({
    slot: row.slot, role: row.race_role, riderId: row.rider_id,
    name: row.rider ? [row.rider.firstname, row.rider.lastname].filter(Boolean).join(" ") : null,
    unavailable: row.rider ? unavailableReason(row.rider, teamId, squad) : null,
  }));
  return { version: lineup?.version ?? 0, slots };
}

/** #3374: rytterne, holdets assistent aldrig vælger. En, der er rejst, bliver stående, men betyder intet for holdet. */
export async function loadNeverPick3374(supabase: any, teamId: string): Promise<string[]> {
  const { data, error } = await supabase.from("team_never_pick").select("rider_id").eq("team_id", teamId).order("rider_id");
  if (error) throw new Error(`team_never_pick: ${error.message}`);
  return (data ?? []).map((row: any) => row.rider_id);
}

/** Et tryk = et kald. Har rytteren fast plads, afvises det (never_pick_rider_fixed), og intet er ændret. */
export async function setNeverPick3374(
  supabase: any, { teamId, riderId, never }: { teamId: string; riderId: unknown; never: unknown },
): Promise<{ never: boolean }> {
  if (typeof riderId !== "string" || !UUID.test(riderId) || typeof never !== "boolean") throw new LineupRefused7880("never_pick_invalid");
  const { data, error } = await supabase.rpc("set_never_pick_3374", { p_team_id: teamId, p_rider_id: riderId, p_never: never });
  if (error) throw REFUSED.has(error.message) ? new LineupRefused7880(error.message) : new Error(`set_never_pick_3374: ${error.message}`);
  if (data !== never) throw new Error("set_never_pick_3374: unexpected answer");
  return { never };
}
