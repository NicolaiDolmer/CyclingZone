import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const source = readFileSync(new URL('../../database/2026-12-08-9302-season-parking.sql', import.meta.url), 'utf8');
const season = '00000000-0000-0000-0000-000000000006';
const team = '00000000-0000-0000-0000-000000000101';
const kept = '00000000-0000-0000-0000-000000000102';
const now = '2026-12-27T14:00:00Z';

test('S18 cutover parking rolls back signups if the completion marker fails, then replays once', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL);
    CREATE TABLE teams (id uuid PRIMARY KEY, next_season_signup_at timestamptz);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb, description text, updated_at timestamptz,
      CONSTRAINT injected_marker_failure CHECK (key <> 'manager_parking_sweep_season_id'));
  `);
  await db.query("INSERT INTO seasons VALUES ($1,6,'active')", [season]);
  await db.query("INSERT INTO teams VALUES ($1,'2026-12-26'),($2,'2026-12-26')", [team, kept]);
  await db.exec(source);
  await db.exec(source);
  const rows = async () => (await db.query('SELECT id, next_season_signup_at IS NOT NULL AS signed FROM teams ORDER BY id')).rows;
  const finish = async () => (await db.query(
    'SELECT public.finish_cutover_parking_sweep($1,$2,$3) AS changed', [season, [kept], now],
  )).rows[0].changed;

  await db.exec('SET ROLE authenticated');
  await assert.rejects(finish(), { code: '42501' });
  await db.exec('SET ROLE service_role');
  await assert.rejects(finish(), { code: '23514' });
  await db.exec('RESET ROLE');
  assert.deepEqual(await rows(), [{ id: team, signed: true }, { id: kept, signed: true }]);
  assert.deepEqual((await db.query('SELECT value FROM app_config')).rows, []);

  await db.exec('ALTER TABLE app_config DROP CONSTRAINT injected_marker_failure');
  await db.exec('SET ROLE service_role');
  assert.equal(await finish(), 1);
  await db.exec('RESET ROLE');
  assert.deepEqual(await rows(), [{ id: team, signed: false }, { id: kept, signed: true }]);
  assert.deepEqual((await db.query('SELECT value FROM app_config')).rows, [{ value: season }]);

  await db.query("UPDATE teams SET next_season_signup_at='2026-12-27T15:00:00Z' WHERE id=$1", [team]);
  await db.exec('SET ROLE service_role');
  assert.equal(await finish(), 0);
  await db.exec('RESET ROLE');
  assert.deepEqual(await rows(), [{ id: team, signed: true }, { id: kept, signed: true }]);
});
