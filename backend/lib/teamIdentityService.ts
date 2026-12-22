// #5115 / #3984: reads and saves a team's look and country. The rules for the look live in
// teamIdentity.ts; the columns in database/2026-12-22-5115-team-identity.sql.
import type { SupabaseClient } from "@supabase/supabase-js";
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { getActiveContract } from "./sponsorContractsService.js";
import { readAll, type PagedQuery } from "./readAll.ts";
import { checkLivery, type Livery } from "./teamIdentity.ts";

export const TEAM_IDENTITY_FLAG_KEY = "team_identity_5115";

const COLUMNS = "id, name, livery, livery_version, team_nationality_code, team_nationality_pending_code, "
  + "team_nationality_pending_from_season, manager_nationality_code";

type Row = {
  id: string;
  name: string;
  livery: Livery | null;
  livery_version: number;
  team_nationality_code: string | null;
  team_nationality_pending_code: string | null;
  team_nationality_pending_from_season: number | null;
  manager_nationality_code: string | null;
};

export type SaveResult =
  | { ok: true; identity: ReturnType<typeof present> }
  | { ok: false; reason: "no_team" }
  | { ok: false; reason: "conflict" }
  | { ok: false; reason: "invalid"; field: string };

export async function isTeamIdentityEnabled(supabase: SupabaseClient, { isBetaTester = false } = {}): Promise<boolean> {
  return evaluateFlagStage(await readFlagStage(supabase, TEAM_IDENTITY_FLAG_KEY), { isBetaTester });
}

function present(row: Row) {
  return {
    team_id: row.id,
    team_name: row.name,
    livery: row.livery,
    version: row.livery_version,
    team_country: row.team_nationality_code,
    team_country_next: row.team_nationality_pending_code,
    team_country_next_season: row.team_nationality_pending_from_season,
    manager_country: row.manager_nationality_code,
  };
}

async function readOwnRow(supabase: SupabaseClient, userId: string): Promise<Row | null> {
  const { data, error } = await supabase.from("teams").select(COLUMNS).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`teams (identity): ${error.message}`);
  return data as Row | null;
}

export async function readOwnTeamIdentity(supabase: SupabaseClient, userId: string) {
  const row = await readOwnRow(supabase, userId);
  return row && present(row);
}

/**
 * The names on the team's jersey. Chest and sleeves are two answers on purpose: today both are the
 * team's one sponsor (owner 22/12), and a second, smaller sleeve sponsor can come later without
 * touching the drawings.
 */
export async function readKitSponsors(supabase: SupabaseClient, teamId: string): Promise<{ chest: string | null; sleeve: string | null }> {
  const contract = await getActiveContract({ supabase, teamId });
  const name = contract?.sponsor_name || null;
  return { chest: name, sleeve: name };
}

async function isKnownCountry(supabase: SupabaseClient, code: unknown): Promise<boolean> {
  if (typeof code !== "string" || !/^[A-Z]{2}$/.test(code)) return false;
  const { data, error } = await supabase.from("countries").select("iso2").eq("iso2", code).eq("is_active", true).maybeSingle();
  if (error) throw new Error(`countries: ${error.message}`);
  return Boolean(data);
}

/**
 * The season after the newest one that has begun. Also right between two seasons, where none is active.
 * The step that carries the change out (part 4) must run after the new season is active, take every
 * `pending_from_season <= active season`, and raise livery_version: a save made while the season is
 * changing can otherwise be left waiting for a whole season.
 */
async function nextSeasonNumber(supabase: SupabaseClient): Promise<number> {
  const { data, error } = await supabase.from("seasons").select("number")
    .in("status", ["active", "completed"]).order("number", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`seasons: ${error.message}`);
  if (!Number.isInteger(data?.number)) throw new Error("seasons: no season has begun");
  return data!.number + 1;
}

/**
 * Saves what the request holds: `livery` (complete), `team_country` and `manager_country`. The team is
 * always the caller's own, found by user id; ids in the request are ignored.
 */
export async function saveOwnTeamIdentity(
  supabase: SupabaseClient, { userId, input }: { userId: string; input: unknown },
): Promise<SaveResult> {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const row = await readOwnRow(supabase, userId);
  if (!row) return { ok: false, reason: "no_team" };
  // The version the player was looking at. An old tab must not write over what a newer one saved.
  if (body.version !== undefined && body.version !== row.livery_version) return { ok: false, reason: "conflict" };

  const change: Partial<Row> = {};
  if (body.livery !== undefined) {
    const check = checkLivery(body.livery, row.name, row.livery?.letters ?? null);
    if (!check.ok) return { ok: false, reason: "invalid", field: `livery.${check.field}` };
    change.livery = check.livery;
  }
  if (body.manager_country !== undefined) {
    if (!(await isKnownCountry(supabase, body.manager_country))) return { ok: false, reason: "invalid", field: "manager_country" };
    change.manager_nationality_code = body.manager_country as string;
  }
  if (body.team_country !== undefined) {
    if (!(await isKnownCountry(supabase, body.team_country))) return { ok: false, reason: "invalid", field: "team_country" };
    const code = body.team_country as string;
    if (row.team_nationality_code === null) {
      change.team_nationality_code = code;
    } else if (code === row.team_nationality_code) {
      // Choosing the current country again takes a waiting change back.
      change.team_nationality_pending_code = null;
      change.team_nationality_pending_from_season = null;
    } else if (code !== row.team_nationality_pending_code) {
      change.team_nationality_pending_code = code;
      change.team_nationality_pending_from_season = await nextSeasonNumber(supabase);
    }
  }
  if (!Object.keys(change).length) return { ok: true, identity: present(row) };

  // The version is the lock: a save from another tab, or the season change, makes this one miss.
  const { data, error } = await supabase.from("teams")
    .update({ ...change, livery_version: row.livery_version + 1 })
    .eq("id", row.id).eq("user_id", userId).eq("livery_version", row.livery_version)
    .select(COLUMNS).maybeSingle();
  if (error) throw new Error(`teams (identity): ${error.message}`);
  if (!data) return { ok: false, reason: "conflict" };
  return { ok: true, identity: present(data as unknown as Row) };
}

/** Every team that has chosen a look or a country. The rest are derived on the client from their id. */
export async function listTeamIdentities(supabase: SupabaseClient) {
  const rows = (await readAll(() => supabase.from("teams")
    .select("id, livery, team_nationality_code").gt("livery_version", 0) as unknown as PagedQuery)) as unknown as Pick<Row, "id" | "livery" | "team_nationality_code">[];
  return rows.filter((row) => row.livery || row.team_nationality_code).map((row) => ({ team_id: row.id, livery: row.livery, country: row.team_nationality_code }));
}
