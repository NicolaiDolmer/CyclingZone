// #8878 · "Ét kig og én betaling" afgøres af databasen. Mocken i
// scoutAssignmentService.test.js efterligner indekset; her prøves selve migrationen mod
// rigtig Postgres (pglite), sammen med den låste guard fra #3854, som kaldene går igennem.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const TEAM = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const R2 = "00000000-0000-4000-8000-0000000000a2";
const INDEX = "scout_assignments_one_active_look_uq";

// pglite kører en fil som én transaktion, og dér er CONCURRENTLY forbudt.
const sql = async (name) => (await readFile(new URL(`../../database/${name}`, import.meta.url), "utf8"))
  .replaceAll("INDEX CONCURRENTLY", "INDEX");

async function setup(t, { migrate = true } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.teams (id uuid PRIMARY KEY);
    CREATE TABLE public.team_staff (id uuid PRIMARY KEY);
    CREATE TABLE public.scout_actions (id uuid PRIMARY KEY);
    CREATE TABLE public.app_config (key text PRIMARY KEY, value jsonb, description text);
    CREATE TABLE public.scout_assignments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL, staff_id uuid, kind text NOT NULL,
      status text NOT NULL DEFAULT 'active', rider_id uuid, target_level smallint, mission_criteria jsonb,
      travel_cost bigint NOT NULL DEFAULT 0, started_on date NOT NULL, ready_on date NOT NULL,
      season_id uuid, created_at timestamptz NOT NULL DEFAULT now());
  `);
  await db.query("INSERT INTO teams (id) VALUES ($1), ($2)", [TEAM, OTHER]);
  await db.exec(await sql("2026-12-04-3854-scout-capacity-per-staff.sql"));
  if (migrate) {
    const migration = await sql("2026-12-16-8878-one-active-look-per-rider.sql");
    await db.exec(migration);
    await db.exec(migration); // idempotent
  }
  return db;
}

const start = (db, team, rider, kind = "target") => db.query(
  "SELECT public.scout_assignment_insert_guarded_3854($1, $2, 10, 10) AS r",
  [team, JSON.stringify({
    team_id: team, kind, rider_id: rider, target_level: kind === "target" ? 3 : null,
    mission_criteria: kind === "mission" ? { scope: "u23" } : null,
    travel_cost: 1, started_on: "2026-12-16", ready_on: "2026-12-16",
  })],
);
const count = async (db) => Number((await db.query("SELECT count(*) AS n FROM scout_assignments")).rows[0].n);

test("#8878: to kald på samme rytter → ét får rækken, det andet en 23505 med indeksets navn", async (t) => {
  const db = await setup(t);
  const results = await Promise.allSettled([start(db, TEAM, R1), start(db, TEAM, R1)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  const { reason } = results.find((r) => r.status === "rejected");
  assert.equal(reason.code, "23505");
  assert.match(reason.message, new RegExp(INDEX));
  assert.equal(await count(db), 1);
});

test("#8878: andre ryttere, andre hold, missioner og et senere kig er frie", async (t) => {
  const db = await setup(t);
  await start(db, TEAM, R1);
  await start(db, TEAM, R2);
  await start(db, OTHER, R1);
  await start(db, TEAM, null, "mission");
  await start(db, TEAM, null, "mission");
  await db.query("UPDATE scout_assignments SET status = 'completed' WHERE team_id = $1 AND rider_id = $2", [TEAM, R1]);
  await start(db, TEAM, R1);
  assert.equal(await count(db), 6);
});

test("#8878: findes der dubletter ved apply, stopper migrationen tydeligt og rører intet", async (t) => {
  const db = await setup(t, { migrate: false });
  await start(db, TEAM, R1);
  await start(db, TEAM, R1);
  await assert.rejects(async () => db.exec(await sql("2026-12-16-8878-one-active-look-per-rider.sql")), /to aktive undersoegelser/);
  assert.equal(await count(db), 2);
});
