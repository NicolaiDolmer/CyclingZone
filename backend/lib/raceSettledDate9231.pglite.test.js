// #9231: cancel_race_missed_date mod en rigtig Postgres (PGlite = PostgreSQL 17), oven på
// #9205-migrationen i samme rækkefølge som auto-migrate. Opdigtede id'er.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS = ['2026-12-05-9205-race-cancelled-no-field.sql', '2026-12-06-9231-race-cancelled-missed-date.sql'];
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-05T23:35:00Z';
const migration = async (name) => (await readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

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
  for (const name of MIGRATIONS) await db.exec(await migration(name));
  return db;
}

async function race(db, n, { status = 'scheduled', stagesCompleted = 0, finalize = null, firstStageAt = '2026-12-04T14:20:00Z' } = {}) {
  await db.query(`INSERT INTO races (id, name, status, stages_completed, finalize_state) VALUES ($1, 'Junior race', $2, $3, $4)`,
    [id(n), status, stagesCompleted, finalize]);
  await db.query(`INSERT INTO race_stage_schedule VALUES ($1, 1, $2, 27), ($1, 2, '2026-12-05T16:20:00Z', 34)`, [id(n), firstStageAt]);
}
const cancel = async (db, n, now = NOW) => (await db.query('SELECT public.cancel_race_missed_date($1, $2) AS ok', [id(n), now])).rows[0].ok;
const row = async (db, n) => (await db.query('SELECT status, cancelled_at, cancel_reason, prize_paid_at FROM races WHERE id = $1', [id(n)])).rows[0];

test('a late-field race that never ran is cancelled once with reason missed_date', async () => {
  const db = await database();
  await race(db, 1);
  await db.query('INSERT INTO race_entries VALUES ($1, $2, $3)', [id(1), id(50), id(60)]);
  assert.equal(await cancel(db, 1), 'cancelled');
  const r = await row(db, 1);
  assert.equal(r.status, 'completed');
  assert.equal(r.cancel_reason, 'missed_date');
  assert.equal(r.prize_paid_at.toISOString(), new Date(NOW).toISOString());
  assert.equal(await cancel(db, 1, '2026-12-06T10:00:00Z'), 'already_cancelled', 'idempotent, no second notice');
  assert.equal((await row(db, 1)).cancelled_at.toISOString(), new Date(NOW).toISOString());
});

test('an earlier no_field cancellation keeps its reason', async () => {
  const db = await database();
  await race(db, 2);
  assert.equal((await db.query('SELECT public.cancel_race_without_field($1, $2) AS ok', [id(2), NOW])).rows[0].ok, 'cancelled');
  assert.equal(await cancel(db, 2), 'already_cancelled');
  assert.equal((await row(db, 2)).cancel_reason, 'no_field');
});

test('fail-closed: a race with a written stage, results or a finalize marker is never cancelled', async () => {
  const db = await database();
  await race(db, 3, { stagesCompleted: 1 });
  await race(db, 4, { status: 'completed' });
  await race(db, 5, { finalize: { stage_index: 0, done: ['write'] } });
  await race(db, 6, { firstStageAt: '2026-12-06T18:00:00Z' });
  await race(db, 7);
  await db.query('INSERT INTO race_simulation_runs VALUES ($1, 1)', [id(7)]);
  await race(db, 8);
  await db.query('INSERT INTO race_results VALUES ($1, 1)', [id(8)]);
  for (const n of [3, 4, 5, 6, 7, 8]) {
    assert.equal(await cancel(db, n), 'refused', `race ${n}`);
    assert.equal((await row(db, n)).cancelled_at, null, `race ${n} untouched`);
  }
});

test('the constraint accepts both known reasons and nothing else', async () => {
  const db = await database();
  await race(db, 10);
  await assert.rejects(db.query(`UPDATE races SET status = 'completed', cancelled_at = now(), cancel_reason = 'weather' WHERE id = $1`, [id(10)]), /races_cancel_reason_check/);
  await db.query(`UPDATE races SET status = 'completed', cancelled_at = now(), cancel_reason = 'missed_date' WHERE id = $1`, [id(10)]);
});

test('only the service role may call it, and both migrations re-apply', async () => {
  const db = await database();
  const grants = (await db.query(`SELECT grantee FROM information_schema.routine_privileges
    WHERE routine_name = 'cancel_race_missed_date' AND privilege_type = 'EXECUTE' ORDER BY grantee`)).rows.map(r => r.grantee);
  assert.ok(grants.includes('service_role'));
  assert.ok(!grants.includes('anon') && !grants.includes('authenticated') && !grants.includes('PUBLIC'));
  for (const name of MIGRATIONS) await db.exec(await migration(name));
});
