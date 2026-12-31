// #8419: the new planning page lets the manager pick a rider the assistant placed in another race on
// the same days. This proves what the save behind it does, with the conflict check and the save that PUT
// /races/:id/selection uses (not its login, squad and lock checks), on a real database engine: he leaves A and
// joins B, and nobody else moves. A rider the manager picked himself, or a race that has started,
// is refused and nothing changes. All data is made up; no real database is touched.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitizeForPglite } from "./sanitizeForPglite.js";
import { openTestDb } from "./openTestDb.ts";
import { pgSupabase } from "./pgSupabase.ts";
import { findRiderBindingConflicts, loadTeamBindingContext, resolveBindingConflictDetails } from "../raceBinding.js";
import { saveSelection } from "../raceSelection.js";
import { MIN_RACE_ENTRIES } from "../raceAutopick.js";

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = id(1), SEASON = id(4), A = id(10), B = id(11);
const riders = (from: number) => Array.from({ length: 6 }, (_, i) => id(from + i));
const IN_A = riders(100), FREE = riders(200);
const NOW = new Date("2026-12-17T10:00:00Z");
const raw = (name: string) => readFileSync(new URL(`../../../database/${name}`, import.meta.url), "utf8");

const BASE_DDL = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE teams (id UUID PRIMARY KEY);
CREATE TABLE riders (id UUID PRIMARY KEY, team_id UUID, squad TEXT DEFAULT 'senior', is_academy BOOLEAN DEFAULT FALSE, is_retired BOOLEAN DEFAULT FALSE);
CREATE TABLE races (id UUID PRIMARY KEY, name TEXT, status TEXT NOT NULL DEFAULT 'scheduled',
  stages_completed INTEGER NOT NULL DEFAULT 0, league_division_id INTEGER, season_id UUID NOT NULL);
CREATE TABLE race_stage_schedule (race_id UUID REFERENCES races(id) ON DELETE CASCADE, game_day INTEGER,
  stage_number INTEGER DEFAULT 1, scheduled_at TIMESTAMPTZ);
CREATE TABLE race_withdrawals (race_id UUID, team_id UUID, withdrawn_reason TEXT);
CREATE TABLE race_entries (race_id UUID NOT NULL REFERENCES races(id) ON DELETE CASCADE, rider_id UUID NOT NULL, team_id UUID,
  binding_span int4range, race_role TEXT NOT NULL DEFAULT 'helper', is_auto_filled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (race_id, rider_id));
-- No race days are used up here, so the lookup answers an empty list.
CREATE FUNCTION find_spent_race_days(p_race_id UUID, p_rider_ids UUID[]) RETURNS TABLE (rider_id UUID, race_id UUID, game_day INTEGER)
  LANGUAGE sql AS $$ SELECT NULL::uuid, NULL::uuid, NULL::int WHERE false $$;`;
const MIGRATIONS = [
  "2026-08-24-4173-rider-binding-per-game-day.sql", "2026-08-24-4191-race-entry-days-diff-rebuild.sql",
  "2026-08-25-4217-spaend-binding.sql", "2026-08-27-1146-selection-bulk-rpc.sql",
  "2026-08-27-4283-selection-guard-spaend.sql", "2026-08-31-4534-selection-frozen-both-directions.sql",
  "2026-09-23-5246-late-fill-log.sql", "2026-07-17-race-entry-clears.sql",
  "2026-10-28-7153-manager-selection-rejoin.sql", "2026-12-17-9504-clear-mark-in-selection-rpc.sql",
];

/** Race A (six riders placed by the assistant, or by the manager) and an empty race B on the same day. */
async function setup(t: any, { auto = true } = {}) {
  const { db } = await openTestDb(t);
  await db.exec(BASE_DDL);
  await db.exec(raw("2026-08-21-4075-monument-normal-gameday.sql").match(/CREATE OR REPLACE FUNCTION public\.race_entries_binding_span[\s\S]*?\$\$;/i)![0]);
  for (const name of MIGRATIONS) await db.exec(sanitizeForPglite(raw(name)));
  await db.exec(`INSERT INTO teams VALUES ('${TEAM}');
    INSERT INTO riders (id, team_id) VALUES ${[...IN_A, ...FREE].map((r) => `('${r}', '${TEAM}')`).join(", ")};
    INSERT INTO races (id, name, season_id) VALUES ('${A}', 'Race A', '${SEASON}'), ('${B}', 'Race B', '${SEASON}');
    INSERT INTO race_stage_schedule (race_id, game_day, scheduled_at) VALUES
      ('${A}', 3, '2026-12-18T10:00:00Z'), ('${B}', 3, '2026-12-18T14:00:00Z');
    INSERT INTO race_entries (race_id, team_id, rider_id, race_role, is_auto_filled) VALUES
      ${IN_A.map((r, i) => `('${A}', '${TEAM}', '${r}', '${i === 0 ? "captain" : "helper"}', ${auto})`).join(", ")};`);
  const supabase = pgSupabase(db);
  const lineup = async (race: string) => (await db.query(
    "SELECT rider_id, race_role, is_auto_filled FROM race_entries WHERE race_id = $1 ORDER BY rider_id", [race])).rows;
  const days = async (rider: string) => (await db.query(
    "SELECT race_id FROM race_entry_days WHERE rider_id = $1", [rider])).rows.map((r) => r.race_id);
  /** The conflict check and the save of PUT /races/:id/selection. */
  async function save(riderIds: string[], now = NOW) {
    const race = { id: B, season_id: SEASON, status: "scheduled", stages_completed: 0 };
    const binding = await loadTeamBindingContext({ supabase, race, teamId: TEAM });
    const bound = findRiderBindingConflicts({ riderIds, thisWindow: binding.thisWindow, otherRaces: binding.otherRaces });
    const { resolvable, blocking } = await resolveBindingConflictDetails({
      supabase, teamId: TEAM, boundRiderIds: bound, thisWindow: binding.thisWindow, otherRaces: binding.otherRaces, now });
    if (blocking.length) return { refused: blocking.map((c: any) => [c.rider_id, c.race_id]) };
    await saveSelection({ supabase, race, teamId: TEAM, riderIds, captainId: riderIds[0], managerSave: true, now,
      autoReleases: resolvable.map((r: any) => ({ race_id: r.race_id, rider_id: r.rider_id })) } as any);
    return { refused: [] };
  }
  return { db, supabase, lineup, days, save };
}

for (const [who, moved] of [["a helper", IN_A[5]], ["the captain", IN_A[0]]] as const) {
  test(`#8419: ${who} the assistant placed in race A moves to race B when B is saved`, async (t) => {
    const { lineup, days, save } = await setup(t);
    const before = await lineup(A);
    const squad = [...FREE.slice(0, 5), moved];
    assert.deepEqual(await save(squad), { refused: [] });

    const inB = await lineup(B);
    assert.deepEqual(inB.map((r) => r.rider_id).sort(), [...squad].sort());
    assert.ok(inB.every((r) => r.is_auto_filled === false), "B is the manager's own squad now");
    // A keeps the other five exactly as they were, so it is one short and counts as missing a rider.
    const inA = await lineup(A);
    assert.deepEqual(inA, before.filter((r) => r.rider_id !== moved));
    assert.equal(inA.length, MIN_RACE_ENTRIES - 1);
    assert.ok(inA.every((r) => r.is_auto_filled === true), "the assistant may still fill the open place");
    assert.deepEqual(await days(moved), [B], "he is only bound to B that day");
  });
}

test("#8419: a rider the manager picked himself in race A is refused, and nothing changes", async (t) => {
  const { lineup, days, save } = await setup(t, { auto: false });
  const before = await lineup(A);
  assert.deepEqual(await save([...FREE.slice(0, 5), IN_A[5]]), { refused: [[IN_A[5], A]] });
  assert.deepEqual(await lineup(A), before);
  assert.deepEqual(await lineup(B), []);
  assert.deepEqual(await days(IN_A[5]), [A]);
});

test("#8419: a race that starts just before the save keeps its riders, and B is not saved", async (t) => {
  const { lineup, save, supabase } = await setup(t);
  const before = await lineup(A);
  const later = new Date("2026-12-18T10:00:00Z");
  assert.deepEqual(await save([...FREE.slice(0, 5), IN_A[5]], later), { refused: [[IN_A[5], A]] });
  // Past the check, the database refuses it too.
  await assert.rejects(saveSelection({ supabase, race: { id: B, season_id: SEASON, status: "scheduled", stages_completed: 0 },
    teamId: TEAM, riderIds: [IN_A[5]], captainId: IN_A[5], managerSave: true, now: later,
    autoReleases: [{ race_id: A, rider_id: IN_A[5] }] } as any), { code: "selection_rider_bound" });
  assert.deepEqual(await lineup(A), before);
  assert.deepEqual(await lineup(B), []);
});
