// #9231 fund 3 (A+): startlisten ejer datoen. Begge triggeres grene mod en rigtig Postgres
// (PGlite = PostgreSQL 17) og bulk-autofyldets tid før og efter. Opdigtede id'er.
// Samtidigheden (to forbindelser, den ægte commit_training_date_tick) står i
// startListOwnsDate9231.pg17.test.js, fordi PGlite kun har én forbindelse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SEASON = id(900), TEAM = id(1), OTHER_TEAM = id(2), A = id(11);
const PAST = '2026-11-09', PAST_AT = '2026-11-09T15:00:00Z';
const FUTURE_AT = '2099-01-01T12:00:00Z';
const MIGRATION = '2026-12-06-9231-start-list-owns-date.sql';
// Hard rule 16 (Codex P1 på #9247): triggerens "i dag" læses fra clock_timestamp(). Testene fryser
// den til 5/12-2026 (København), så november 2026 altid er fortid og 2099 altid fremtid.
const FROZEN_NOW = "'2026-12-05T10:00:00Z'::timestamptz";
function frozenMigrationSql(sql) {
  const parts = sql.split('clock_timestamp()');
  assert.ok(parts.length > 1, 'migrationen læser clock_timestamp(); testen skal kunne fryse den');
  return parts.join(FROZEN_NOW);
}

async function database({ withTriggers = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, is_retired boolean DEFAULT false);
    CREATE TABLE races (id uuid PRIMARY KEY, season_id uuid, status text NOT NULL DEFAULT 'scheduled',
      stages_completed int NOT NULL DEFAULT 0, cancelled_at timestamptz);
    CREATE TABLE race_stage_schedule (race_id uuid, stage_number int, game_day int, scheduled_at timestamptz,
      PRIMARY KEY (race_id, stage_number));
    CREATE TABLE race_simulation_runs (race_id uuid, stage_number int, UNIQUE (race_id, stage_number));
    CREATE TABLE race_entries (race_id uuid REFERENCES races(id), rider_id uuid REFERENCES riders(id), team_id uuid,
      race_role text DEFAULT 'helper', PRIMARY KEY (race_id, rider_id));
    CREATE INDEX ON race_entries(rider_id);
    CREATE TABLE training_condition_settlements (rider_id uuid, season_id uuid, tick_date date, team_id uuid, status text,
      PRIMARY KEY (rider_id, season_id, tick_date));
    CREATE TABLE training_rider_ticks (rider_id uuid, season_id uuid, game_day int, tick_date date, team_id uuid, report jsonb,
      PRIMARY KEY (rider_id, season_id, game_day));
    INSERT INTO riders VALUES ('${A}', '${TEAM}', false);
  `);
  if (withTriggers) {
    const sql = (await readFile(new URL(`../../database/${MIGRATION}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    await db.exec(frozenMigrationSql(sql));
  }
  return db;
}

async function race(db, n, { at = PAST_AT, gameDay = 41, status = 'scheduled', stagesCompleted = 0, cancelled = false, stages = 1 } = {}) {
  await db.query('INSERT INTO races (id, season_id, status, stages_completed, cancelled_at) VALUES ($1, $2, $3, $4, $5)',
    [id(n), SEASON, status, stagesCompleted, cancelled ? '2026-11-10T00:00:00Z' : null]);
  for (let s = 1; s <= stages; s += 1) {
    await db.query("INSERT INTO race_stage_schedule VALUES ($1, $2, $3, $4::timestamptz + (($2 - 1) || ' days')::interval)",
      [id(n), s, gameDay + (s - 1) * 5, at]);
  }
}
const enter = (db, n, rider = A, team = TEAM) =>
  db.query('INSERT INTO race_entries (race_id, rider_id, team_id) VALUES ($1, $2, $3)', [id(n), rider, team]);
const settle = (db, status = 'complete', date = PAST, rider = A) =>
  db.query('INSERT INTO training_condition_settlements VALUES ($1, $2, $3, $4, $5)', [rider, SEASON, date, TEAM, status]);
const tick = (db, intensity, { gameDay = 41, date = PAST, rider = A } = {}) =>
  db.query('INSERT INTO training_rider_ticks VALUES ($1, $2, $3, $4, $5, $6)',
    [rider, SEASON, gameDay, date, TEAM, JSON.stringify({ rider_id: rider, intensity })]);
const settledError = (e) => e.code === '23514' && /selection_rider_date_settled/.test(e.message);

// --- Startlisten: race_entries ---------------------------------------------------------------

test('a stage date that is already settled rejects the rider with the same code as manual selection', async () => {
  const db = await database();
  await race(db, 1);
  await settle(db);
  await assert.rejects(enter(db, 1), settledError);
  assert.equal((await db.query('SELECT count(*)::int n FROM race_entries')).rows[0].n, 0);
});

test('a needs_reconciliation settlement is open: the ledger still takes the load', async () => {
  const db = await database();
  await race(db, 1);
  await settle(db, 'needs_reconciliation');
  await enter(db, 1);
});

test("a training receipt on the race's slot rejects the rider; race, unknown and other race days do not", async () => {
  const db = await database();
  await race(db, 1, { gameDay: 41 });
  await tick(db, 'normal', { gameDay: 42 });
  await tick(db, 'race', { gameDay: 43 });
  await enter(db, 1);
  await db.query('DELETE FROM race_entries');
  await db.query('DELETE FROM training_rider_ticks');
  await tick(db, 'unknown_pending', { gameDay: 41 });
  await enter(db, 1);
  await db.query('DELETE FROM race_entries');
  await db.query('DELETE FROM training_rider_ticks');
  await tick(db, 'normal', { gameDay: 41 });
  await assert.rejects(enter(db, 1), settledError);
});

test('fast paths: future dates, started, completed and cancelled races are never checked', async () => {
  const db = await database();
  await settle(db, 'complete', PAST);
  await race(db, 1, { at: FUTURE_AT });
  await race(db, 2, { stagesCompleted: 1, status: 'active' });
  await race(db, 3, { status: 'completed' });
  await race(db, 4, { cancelled: true, status: 'completed' });
  for (const n of [1, 2, 3, 4]) await enter(db, n);
});

test('a multi-stage race checks every stage date up to today, not only the first', async () => {
  const db = await database();
  await race(db, 1, { stages: 3 }); // 2026-11-09, -10, -11
  await settle(db, 'complete', '2026-11-11');
  await assert.rejects(enter(db, 1), settledError);
});

test('an update that moves a rider into a settled race is checked; a role update is not', async () => {
  const db = await database();
  await race(db, 1, { at: FUTURE_AT });
  await race(db, 2);
  await enter(db, 1);
  await settle(db);
  await db.query("UPDATE race_entries SET race_role = 'captain' WHERE rider_id = $1", [A]);
  await assert.rejects(db.query('UPDATE race_entries SET race_id = $1 WHERE rider_id = $2', [id(2), A]), settledError);
});

// --- Kvitteringen: training_rider_ticks ------------------------------------------------------

const slotError = (e) => /Race entry holds this training slot/.test(e.message);

test('a training receipt on an entered, unsimulated race slot is refused; race and unknown pass', async () => {
  const db = await database();
  await race(db, 1);
  await enter(db, 1);
  await assert.rejects(tick(db, 'normal'), slotError);
  await assert.rejects(tick(db, 'hard'), slotError);
  await tick(db, 'unknown_pending');
  await db.query('DELETE FROM training_rider_ticks');
  await tick(db, 'race');
});

test('the receipt check is a subset of the JS readiness rule: everything JS lets train still trains', async () => {
  const db = await database();
  const B = id(12), C = id(13);
  await db.query("INSERT INTO riders VALUES ($1, $2, true), ($3, $4, false)", [B, TEAM, C, OTHER_TEAM]);
  await race(db, 1); // entered, but the stage is simulated: JS reads the snapshot
  await race(db, 2, { cancelled: true, status: 'completed' });
  await race(db, 3, { gameDay: 42 }); // another race day on the date
  await race(db, 4, { at: '2026-11-10T15:00:00Z' }); // another date
  await enter(db, 1); await db.query('INSERT INTO race_simulation_runs VALUES ($1, 1)', [id(1)]);
  await enter(db, 2);
  await enter(db, 3);
  await enter(db, 4);
  await tick(db, 'normal');
  // Retired rider, and a rider whose entry belongs to his former team (JS: isEligibleRider).
  await enter(db, 3, B);
  await db.query('INSERT INTO races (id, season_id) VALUES ($1, $2)', [id(5), SEASON]);
  await db.query('INSERT INTO race_stage_schedule VALUES ($1, 1, 41, $2)', [id(5), PAST_AT]);
  await enter(db, 5, B);
  await enter(db, 5, C, TEAM);
  await tick(db, 'normal', { rider: B });
  await tick(db, 'normal', { rider: C });
  // A race in another season never holds this season's slot.
  const D = id(14);
  await db.query('INSERT INTO riders VALUES ($1, $2, false)', [D, TEAM]);
  await db.query('INSERT INTO races (id, season_id) VALUES ($1, $2)', [id(6), id(901)]);
  await db.query('INSERT INTO race_stage_schedule VALUES ($1, 1, 41, $2)', [id(6), PAST_AT]);
  await enter(db, 6, D);
  await tick(db, 'normal', { rider: D });
});

// --- Målinger: bulk-autofyld før og efter ----------------------------------------------------

test('bulk autofill timing in PGlite, without and with the trigger', async (t) => {
  const RIDERS = 200, RACES = 20, ROUNDS = 7;
  const setup = async (withTriggers) => {
    const db = await database({ withTriggers });
    await db.query(`INSERT INTO riders SELECT ('00000000-0000-0000-0001-' || lpad(i::text, 12, '0'))::uuid, $1, false
      FROM generate_series(1, ${RIDERS}) i`, [TEAM]);
    for (let r = 0; r < RACES; r += 1) {
      await race(db, 100 + r, { at: r < RACES / 2 ? FUTURE_AT : PAST_AT, stages: 3, gameDay: 41 + r });
    }
    return db;
  };
  const insertAll = (db, races) => db.query(`INSERT INTO race_entries (race_id, rider_id, team_id)
    SELECT ('00000000-0000-0000-0000-' || lpad(rc::text, 12, '0'))::uuid, rd.id, rd.team_id
    FROM generate_series(${races[0]}, ${races[1]}) rc, riders rd WHERE rd.id <> '${A}' ORDER BY rd.id, rc`);
  const measure = async (withTriggers) => {
    const future = [], delayed = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      const db = await setup(withTriggers);
      let t0 = performance.now();
      await insertAll(db, [100, 100 + RACES / 2 - 1]); // 200 ryttere x 10 fremtidige løb
      future.push(performance.now() - t0);
      t0 = performance.now();
      await insertAll(db, [100 + RACES / 2, 100 + RACES - 1]); // 200 ryttere x 10 forsinkede løb
      delayed.push(performance.now() - t0);
      await db.close();
    }
    const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    return { future: median(future), delayed: median(delayed) };
  };
  const off = await measure(false);
  const on = await measure(true);
  for (const key of ['future', 'delayed']) {
    t.diagnostic(`${key} (2000 rækker): uden ${off[key].toFixed(1)} ms, med ${on[key].toFixed(1)} ms (median af ${ROUNDS})`);
  }
  assert.ok(on.future < off.future * 3 + 50, 'the future-date fast path stays cheap');
});

// --- Auto-udtagelsens atomiske erstatning (Codex P1 på #9247) -------------------------------

test('replace_team_race_entries: a rejected rider rolls the whole replacement back; the old start list stays', async () => {
  const db = await database();
  await db.exec('ALTER TABLE race_entries ADD COLUMN is_auto_filled boolean DEFAULT false, ADD COLUMN auto_filled_source text');
  const B = id(12);
  await db.query('INSERT INTO riders VALUES ($1, $2, false)', [B, TEAM]);
  await race(db, 1);
  await db.query("INSERT INTO race_entries (race_id, rider_id, team_id, race_role) VALUES ($1, $2, $3, 'captain')", [id(1), B, TEAM]);
  await settle(db); // A har en færdig afregning på løbets dato
  const replace = (rows) => db.query('SELECT public.replace_team_race_entries($1, $2, $3::jsonb)', [TEAM, id(1), JSON.stringify(rows)]);
  await assert.rejects(replace([
    { rider_id: A, race_role: 'captain', is_auto_filled: true, auto_filled_source: 'manager_auto' },
    { rider_id: B, race_role: 'helper', is_auto_filled: true, auto_filled_source: 'manager_auto' },
  ]), settledError);
  assert.deepEqual((await db.query('SELECT rider_id, race_role, is_auto_filled FROM race_entries')).rows,
    [{ rider_id: B, race_role: 'captain', is_auto_filled: false }]);

  await replace([{ rider_id: B, race_role: 'helper', is_auto_filled: true, auto_filled_source: 'manager_auto' }]);
  assert.deepEqual((await db.query('SELECT rider_id, team_id, race_role, is_auto_filled, auto_filled_source FROM race_entries')).rows,
    [{ rider_id: B, team_id: TEAM, race_role: 'helper', is_auto_filled: true, auto_filled_source: 'manager_auto' }]);
  await assert.rejects(db.query("SELECT public.replace_team_race_entries($1, $2, '{}'::jsonb)", [TEAM, id(1)]), /selection_invalid_body/);
});
