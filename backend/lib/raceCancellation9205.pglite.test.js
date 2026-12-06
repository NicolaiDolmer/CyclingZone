// #9205 / #6490: cancel_race_without_field mod en rigtig Postgres (PGlite = PostgreSQL 17).
// Funktionen aflyser kun et løb, der beviseligt aldrig startede, og er idempotent.
// Minimale tabeller med prods kolonner for det, funktionen læser. Opdigtede id'er.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = '2026-12-05-9205-race-cancelled-no-field.sql';
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-04T14:21:00Z';

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE races (id uuid PRIMARY KEY, name text, status text NOT NULL DEFAULT 'scheduled',
      stages int NOT NULL DEFAULT 3, stages_completed int NOT NULL DEFAULT 0, finalize_state jsonb,
      prize_paid_at timestamptz,
      CONSTRAINT races_status_check CHECK (status = ANY (ARRAY['scheduled','active','completed'])));
    CREATE TABLE race_entries (race_id uuid, rider_id uuid, team_id uuid);
    CREATE TABLE race_simulation_runs (race_id uuid, stage_number int);
    CREATE TABLE race_results (race_id uuid, stage_number int);
    CREATE TABLE race_stage_schedule (race_id uuid, stage_number int, scheduled_at timestamptz, game_day int);
  `);
  const sql = (await readFile(new URL(`../../database/${MIGRATION}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  await db.exec(sql);
  return db;
}

async function race(db, n, { status = 'scheduled', stagesCompleted = 0, finalize = null, firstStageAt = '2026-12-04T14:20:00Z' } = {}) {
  await db.query(`INSERT INTO races (id, name, status, stages_completed, finalize_state) VALUES ($1, 'Junior race', $2, $3, $4)`,
    [id(n), status, stagesCompleted, finalize]);
  await db.query(`INSERT INTO race_stage_schedule VALUES ($1, 1, $2, 27), ($1, 2, '2026-12-05T16:20:00Z', 34)`, [id(n), firstStageAt]);
}
const cancel = async (db, n, now = NOW) => (await db.query('SELECT public.cancel_race_without_field($1, $2) AS ok', [id(n), now])).rows[0].ok;
const row = async (db, n) => (await db.query('SELECT status, cancelled_at, cancel_reason, prize_paid_at FROM races WHERE id = $1', [id(n)])).rows[0];

test('an unstarted race whose first stage is due is cancelled once, durably and idempotently', async () => {
  const db = await database();
  await race(db, 1);
  assert.equal(await cancel(db, 1), 'cancelled');
  const r = await row(db, 1);
  assert.equal(r.status, 'completed');
  assert.equal(r.cancel_reason, 'no_field');
  assert.equal(r.cancelled_at.toISOString(), new Date(NOW).toISOString());
  assert.equal(r.prize_paid_at.toISOString(), new Date(NOW).toISOString(), 'nothing to pay: the stall watch must not see it');
  assert.equal(await cancel(db, 1, '2026-12-05T10:00:00Z'), 'already_cancelled', 'second call is a no-op and sends no new notice');
  assert.equal((await row(db, 1)).cancelled_at.toISOString(), new Date(NOW).toISOString(), 'first cancellation time is kept');
});

test('selections below the floor do not block; they are kept as a record', async () => {
  const db = await database();
  await race(db, 2);
  await db.query('INSERT INTO race_entries VALUES ($1, $2, $3)', [id(2), id(50), id(60)]);
  assert.equal(await cancel(db, 2), 'cancelled');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM race_entries WHERE race_id = $1', [id(2)])).rows[0].n, 1);
});

test('fail-closed: a started, finished, half-finalized or not-yet-due race is never cancelled', async () => {
  const db = await database();
  await race(db, 3, { stagesCompleted: 1 });
  await race(db, 4, { status: 'completed' });
  await race(db, 5, { finalize: { stage_index: 0 } });
  await race(db, 6, { firstStageAt: '2026-12-04T18:00:00Z' });
  await race(db, 7);
  await db.query('INSERT INTO race_simulation_runs VALUES ($1, 1)', [id(7)]);
  await race(db, 8);
  await db.query('INSERT INTO race_results VALUES ($1, 1)', [id(8)]);
  for (const n of [3, 4, 5, 6, 7, 8]) {
    assert.equal(await cancel(db, n), 'refused', `race ${n}`);
    assert.equal((await row(db, n)).cancelled_at, null, `race ${n} untouched`);
  }
  assert.equal(await cancel(db, 99), 'refused', 'unknown race');
});

test('the constraint ties a cancellation to a finished race with a known reason', async () => {
  const db = await database();
  await race(db, 10);
  await assert.rejects(db.query(`UPDATE races SET cancelled_at = now(), cancel_reason = 'no_field' WHERE id = $1`, [id(10)]), /races_cancel_reason_check/);
  await assert.rejects(db.query(`UPDATE races SET status = 'completed', cancelled_at = now(), cancel_reason = 'weather' WHERE id = $1`, [id(10)]), /races_cancel_reason_check/);
});

test('only the service role may call it', async () => {
  const db = await database();
  const grants = (await db.query(`SELECT grantee FROM information_schema.routine_privileges
    WHERE routine_name = 'cancel_race_without_field' AND privilege_type = 'EXECUTE' ORDER BY grantee`)).rows.map(r => r.grantee);
  assert.ok(grants.includes('service_role'));
  assert.ok(!grants.includes('anon') && !grants.includes('authenticated') && !grants.includes('PUBLIC'));
});

test('the migration can be applied twice', async () => {
  const db = await database();
  const sql = (await readFile(new URL(`../../database/${MIGRATION}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  await db.exec(sql);
});
