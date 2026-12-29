// Klientens laeseadgang til race_entries og race_stage_timelines, proevet mod en rigtig
// Postgres med de rigtige migrationer. Alt lever og doer i testens egen database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openTestDb } from "./testdb/openTestDb.ts";

const sql = (name) => readFileSync(new URL(`../../database/${name}`, import.meta.url), "utf8");
const MIGRATION = "2026-12-31-race-read-access.sql";
const WAY_BACK = "rollback/2026-12-31-race-read-access.down.sql";
const pick = (source, re) => { const hit = source.match(re); assert.ok(hit, String(re)); return hit[0]; };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, RIVAL, MY_TEAM, RIVAL_TEAM, RACE, MINE, THEIRS] = [1, 2, 11, 12, 21, 31, 32].map(id);
const OPEN = ["race_id", "rider_id", "team_id", "is_auto_filled"];
const CLOSED = ["race_role", "start_rescue_role", "auto_filled_source", "auto_filled_at", "created_at", "binding_span"];
const DENIED = { code: "42501" };

/** Tabellerne som i dag: de rigtige oprettelser og regler, og Supabases brede SELECT til klienten. */
async function freshDb(t, { migrated = true } = {}) {
  const { db } = await openTestDb(t);
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('test.admin', true), '') = 'on' $$;
    CREATE TABLE public.races (id uuid PRIMARY KEY);
    CREATE TABLE public.riders (id uuid PRIMARY KEY);
    CREATE TABLE public.teams (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.race_simulation_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid());`);
  const entries = sql("2026-06-07-race-engine-slice2.sql");
  await db.exec(pick(entries, /CREATE TABLE IF NOT EXISTS public\.race_entries[\s\S]*?WITH CHECK \(public\.is_admin\(\)\);/));
  const roles = sql("2026-07-12-race-v3-s1-work-cost.sql");
  await db.exec(pick(roles, /CREATE TABLE IF NOT EXISTS public\.race_stage_roles[\s\S]*?WITH CHECK \(public\.is_admin\(\)\);/));
  // Reglen, som gaelder i dag: omskrevet 19/8 efter oprettelsen ovenfor.
  await db.exec(pick(sql("2026-08-19-2677-rls-initplan-permissive-split.sql"), /DROP POLICY IF EXISTS race_stage_roles_owner_select[\s\S]*?\n {2}\);/));
  await db.exec(pick(sql("2026-08-17-2410-race-stage-timelines.sql"), /CREATE TABLE IF NOT EXISTS public\.race_stage_timelines[\s\S]*?WITH CHECK \(public\.is_admin\(\)\);/));
  await db.exec(`
    ALTER TABLE public.race_entries ADD COLUMN race_role text, ADD COLUMN start_rescue_role text, ADD COLUMN auto_filled_at timestamptz,
      ADD COLUMN auto_filled_source text, ADD COLUMN binding_span int4range;
    ALTER TABLE public.race_stage_timelines ADD COLUMN rider_track jsonb;
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    INSERT INTO public.races VALUES ('${RACE}'); INSERT INTO public.riders VALUES ('${MINE}'), ('${THEIRS}');
    INSERT INTO public.teams VALUES ('${MY_TEAM}', '${ME}'), ('${RIVAL_TEAM}', '${RIVAL}');
    INSERT INTO public.race_entries (race_id, rider_id, team_id, race_role) VALUES ('${RACE}','${MINE}','${MY_TEAM}','captain'), ('${RACE}','${THEIRS}','${RIVAL_TEAM}','hunter');
    INSERT INTO public.race_stage_roles (race_id, stage_number, rider_id, race_role) VALUES ('${RACE}',1,'${MINE}','captain'), ('${RACE}',1,'${THEIRS}','hunter');
    INSERT INTO public.race_stage_timelines (race_id, stage_number, events, rider_track) VALUES ('${RACE}',1,'[{"type":"finish"}]','{}');`);
  if (migrated) { await db.exec(sql(MIGRATION)); await db.exec(sql(MIGRATION)); } // anden koersel er uden virkning
  return db;
}

async function as(db, role, query, { uid = ME, admin = "off" } = {}) {
  await db.exec("BEGIN");
  try {
    await db.exec(`SET LOCAL test.uid = '${uid}'; SET LOCAL test.admin = '${admin}'; SET LOCAL ROLE ${role}`);
    return (await db.query(query)).rows;
  } finally { await db.exec("ROLLBACK"); }
}

test("udgangspunktet: tabellerne og adgangen foer migrationen", async (t) => {
  const db = await freshDb(t, { migrated: false });
  assert.equal((await as(db, "authenticated", "SELECT * FROM race_entries")).length, 2);
  assert.equal((await as(db, "authenticated", "SELECT events, rider_track FROM race_stage_timelines")).length, 1);
});

test("startlisten: de fire aabne felter kan laeses for alle hold, ogsaa som filter og sortering", async (t) => {
  const db = await freshDb(t);
  const rows = await as(db, "authenticated", `SELECT ${OPEN.join(", ")} FROM race_entries WHERE race_id = '${RACE}' ORDER BY rider_id`);
  assert.deepEqual(rows.map((r) => r.team_id), [MY_TEAM, RIVAL_TEAM]);
  assert.equal((await as(db, "authenticated", "SELECT count(*)::int AS n FROM (SELECT race_id FROM race_entries) e"))[0].n, 2);
});

test("hvert lukket felt afvises, ogsaa som filter eller sortering, og det samme goer hele raekken", async (t) => {
  const db = await freshDb(t);
  const columns = (await db.query("SELECT attname FROM pg_attribute WHERE attrelid = 'race_entries'::regclass AND attnum > 0 AND NOT attisdropped")).rows.map((r) => r.attname);
  assert.deepEqual(columns.sort(), [...OPEN, ...CLOSED].sort(), "alle felter er enten aabne eller lukkede");
  for (const role of ["anon", "authenticated"]) for (const admin of ["off", "on"]) {
    await assert.rejects(as(db, role, "SELECT * FROM race_entries", { admin }), DENIED);
    await assert.rejects(as(db, role, "SELECT row_to_json(e) FROM race_entries e", { admin }), DENIED);
    for (const column of CLOSED) {
      await assert.rejects(as(db, role, `SELECT ${column} FROM race_entries`, { admin }), DENIED, column);
      await assert.rejects(as(db, role, `SELECT race_id FROM race_entries WHERE ${column} IS NOT NULL`, { admin }), DENIED, column);
      await assert.rejects(as(db, role, `SELECT race_id FROM race_entries ORDER BY ${column}`, { admin }), DENIED, column);
    }
  }
});

test("uden login er begge tabeller lukkede, og der kom heller ingen raekker foer", async (t) => {
  const before = await freshDb(t, { migrated: false });
  assert.equal((await as(before, "anon", "SELECT race_id FROM race_entries")).length, 0);
  assert.equal((await as(before, "anon", "SELECT race_id FROM race_stage_timelines")).length, 0);
  const db = await freshDb(t);
  for (const column of [...OPEN, "count(*)"]) await assert.rejects(as(db, "anon", `SELECT ${column} FROM race_entries`), DENIED, column);
});

test("egne etaperoller kan stadig laeses, og kun af holdets ejer", async (t) => {
  const db = await freshDb(t);
  const riders = async (uid) => (await as(db, "authenticated", "SELECT rider_id FROM race_stage_roles", { uid })).map((r) => r.rider_id);
  assert.deepEqual(await riders(ME), [MINE]);
  assert.deepEqual(await riders(RIVAL), [THEIRS]);
  assert.deepEqual(await riders(id(99)), []);
  // Reglen slaar op i race_entries med laeserens egen adgang: hver af de tre felter skal vaere aaben.
  for (const column of ["race_id", "rider_id", "team_id"]) {
    await db.exec(`REVOKE SELECT (${column}) ON public.race_entries FROM authenticated`);
    await assert.rejects(riders(ME), DENIED, column);
    await db.exec(`GRANT SELECT (${column}) ON public.race_entries TO authenticated`);
  }
  assert.deepEqual(await riders(ME), [MINE]);
});

test("tidslinjen kan ikke laeses direkte af klienten, heller ikke et enkelt felt", async (t) => {
  const db = await freshDb(t);
  for (const role of ["anon", "authenticated"]) for (const what of ["*", "events", "rider_track", "race_id", "count(*)"]) {
    await assert.rejects(as(db, role, `SELECT ${what} FROM race_stage_timelines`), DENIED, what);
  }
  assert.equal((await db.query("SELECT 1 FROM pg_policies WHERE tablename = 'race_stage_timelines' AND policyname = 'race_stage_timelines_read'")).rows.length, 0);
});

test("serverens noegle kan stadig laese, skrive, rette og slette begge tabeller", async (t) => {
  const db = await freshDb(t);
  const server = (query) => as(db, "service_role", query);
  assert.equal((await server("SELECT * FROM race_entries"))[0].race_role, "captain");
  assert.equal((await server("UPDATE race_entries SET race_role = 'helper', auto_filled_source = 'x' RETURNING *")).length, 2);
  assert.equal((await server("DELETE FROM race_entries RETURNING *")).length, 2);
  assert.equal((await server(`INSERT INTO race_entries (race_id, rider_id, team_id, race_role) VALUES ('${RACE}','${MINE}','${MY_TEAM}','captain')
    ON CONFLICT (race_id, rider_id) DO UPDATE SET race_role = excluded.race_role RETURNING *`)).length, 1);
  assert.equal((await server("SELECT events, rider_track FROM race_stage_timelines")).length, 1);
  assert.equal((await server("DELETE FROM race_stage_timelines RETURNING *")).length, 1);
  assert.equal((await server(`INSERT INTO race_stage_timelines (race_id, stage_number, events) VALUES ('${RACE}',2,'[]') RETURNING *`)).length, 1);
});

test("vejen tilbage giver indloggede og serveren praecis adgangen fra foer, gaester forbliver ude, og migrationen kan koeres igen bagefter", async (t) => {
  const access = async (db) => (await db.query(`SELECT r.role, a.attrelid::regclass::text AS tab, a.attname, has_column_privilege(r.role, a.attrelid, a.attname, 'SELECT') AS kan
      FROM pg_attribute a, (VALUES ('anon'), ('authenticated'), ('service_role')) r(role)
      WHERE a.attrelid IN ('race_entries'::regclass, 'race_stage_timelines'::regclass) AND a.attnum > 0 ORDER BY 1, 2, 3`)).rows
    .concat((await db.query("SELECT tablename, policyname, cmd, roles::text, qual, with_check FROM pg_policies ORDER BY 1, 2")).rows);
  const db = await freshDb(t, { migrated: false });
  const before = (await access(db)).map((row) => (row.role === "anon" ? { ...row, kan: false } : row));
  await db.exec(sql(MIGRATION));
  const locked = await access(db);
  assert.notDeepEqual(locked, before);
  await db.exec(sql(WAY_BACK)); await db.exec(sql(WAY_BACK));
  assert.deepEqual(await access(db), before);
  assert.equal((await as(db, "authenticated", "SELECT * FROM race_entries")).length, 2);
  await db.exec(sql(MIGRATION));
  assert.deepEqual(await access(db), locked);
});
