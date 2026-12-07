// #9231 / Sentry CYCLINGZONE-A8: et aflyst løb er aldrig træningsbevis (#9215).
// training_frozen_slot_state svarede 'pending' for et "Træn nu"-frosset slot på et løb, der
// bagefter blev aflyst, og commit_training_date_tick kastede "Frozen training slot requires
// current race evidence". Proeven koerer den gamle funktion (2026-11-09-7737) og den nye
// (2026-12-07-9231) mod samme rigtige PostgreSQL (PGlite) med kun de tabeller, funktionen laeser.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const file = async (name) => (await readFile(new URL(`../../database/${name}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");

const SEASON = "00000000-0000-0000-0000-0000000000a1";
const RIDER = "00000000-0000-0000-0000-0000000000b1";
const OTHER = "00000000-0000-0000-0000-0000000000b2";
const TEAM = "00000000-0000-0000-0000-0000000000c1";
const CANCELLED = "00000000-0000-0000-0000-0000000000d1";
const RACED = "00000000-0000-0000-0000-0000000000d2";
const OPEN = "00000000-0000-0000-0000-0000000000d3";
const DATE = "2026-12-06";
const GAME_DAY = 39;

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE races(id uuid PRIMARY KEY, season_id uuid, stages_completed integer DEFAULT 0, finalize_state jsonb, race_type text, cancelled_at timestamptz);
CREATE TABLE race_stage_schedule(race_id uuid, stage_number integer, game_day integer, scheduled_at timestamptz);
CREATE TABLE training_train_now_locks(rider_id uuid, team_id uuid, season_id uuid, tick_date date, instant_entry_snapshot jsonb);
CREATE TABLE race_simulation_runs(race_id uuid, stage_number integer, entrant_snapshot jsonb);
CREATE TABLE training_race_loads(race_id uuid, stage_number integer, rider_id uuid);
CREATE TABLE race_results(race_id uuid, stage_number integer, rider_id uuid, result_type text);
CREATE TABLE race_incidents(race_id uuid, stage_number integer, rider_id uuid, outcome text);`;

// Den gamle funktion, som den staar i prod (md5 9a6c6aae... laest 7/12, kun SELECT).
async function oldFunction() {
  const sql = await file("2026-11-09-7737-train-now-instant.sql");
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.training_frozen_slot_state(");
  const end = sql.indexOf("CREATE OR REPLACE FUNCTION", start + 10);
  assert.ok(start > 0 && end > start, "den gamle funktion fundet i 7737-migrationen");
  return sql.slice(start, end);
}

async function seed(db) {
  await db.exec(`
    INSERT INTO races(id, season_id, race_type, stages_completed, cancelled_at) VALUES
      ('${CANCELLED}', '${SEASON}', 'stage', 0, '2026-12-06T11:00:00Z'),
      ('${RACED}', '${SEASON}', 'single', 1, NULL),
      ('${OPEN}', '${SEASON}', 'single', 0, NULL);
    INSERT INTO race_stage_schedule VALUES
      ('${CANCELLED}', 1, ${GAME_DAY}, '${DATE}T10:00:00Z'),
      ('${RACED}', 1, ${GAME_DAY}, '${DATE}T12:00:00Z'),
      ('${OPEN}', 1, ${GAME_DAY}, '${DATE}T14:00:00Z');
    INSERT INTO training_race_loads VALUES ('${RACED}', 1, '${OTHER}');
    INSERT INTO race_results VALUES ('${RACED}', 1, '${OTHER}', 'gc');`);
}

const lock = (db, rider, races) => db.query(
  "INSERT INTO training_train_now_locks VALUES ($1, $2, $3, $4, $5)",
  [rider, TEAM, SEASON, DATE, JSON.stringify({ slots: races.map((raceId) => ({ raceId, stageNumber: 1, gameDay: GAME_DAY })) })],
);
const state = async (db, rider) => (await db.query(
  "SELECT public.training_frozen_slot_state($1, $2, $3::date, $4) AS s", [rider, SEASON, DATE, GAME_DAY],
)).rows[0].s;

async function newDb(fnSql) {
  const db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(fnSql);
  await seed(db);
  return db;
}

const dbs = [];
after(async () => { for (const db of dbs) await db.close(); });

test("A8 repro: den gamle funktion lader et aflyst løbs slot vente for evigt", async () => {
  const db = await newDb(await oldFunction()); dbs.push(db);
  await lock(db, RIDER, [CANCELLED]);
  assert.equal(await state(db, RIDER), "pending");
});

test("A8: et slot på et aflyst løb springes over, og datoen er fri", async () => {
  const db = await newDb(await file("2026-12-07-9231-frozen-slot-skip-cancelled.sql")); dbs.push(db);
  await lock(db, RIDER, [CANCELLED]);
  assert.equal(await state(db, RIDER), "free");
});

test("A8: et aflyst slot skjuler ikke et ægte kørt løb samme dag", async () => {
  const db = await newDb(await file("2026-12-07-9231-frozen-slot-skip-cancelled.sql")); dbs.push(db);
  await lock(db, OTHER, [CANCELLED, RACED]);
  assert.equal(await state(db, OTHER), "race");
});

test("A8: et ikke-aflyst løb uden bevis venter stadig (uændret adfærd)", async () => {
  const db = await newDb(await file("2026-12-07-9231-frozen-slot-skip-cancelled.sql")); dbs.push(db);
  await lock(db, RIDER, [CANCELLED, OPEN]);
  assert.equal(await state(db, RIDER), "pending");
});

test("A8: rettelsen ændrer kun join-linjen i forhold til prods funktion", async () => {
  const strip = (s) => s.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ").trim();
  const before = strip(await oldFunction());
  const migration = await file("2026-12-07-9231-frozen-slot-skip-cancelled.sql");
  const start = migration.indexOf("CREATE OR REPLACE FUNCTION");
  const after_ = strip(migration.slice(start, migration.indexOf("\nCOMMIT;", start)));
  assert.equal(after_, before.replace("AND r.season_id=p_season_id", "AND r.season_id=p_season_id AND r.cancelled_at IS NULL"));
});
