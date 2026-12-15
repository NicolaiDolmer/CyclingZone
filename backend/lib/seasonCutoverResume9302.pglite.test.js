import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const source = new URL('../../database/2026-12-08-9302-season-resume.sql', import.meta.url);
const outgoing = '00000000-0000-0000-0000-000000000006';
const incoming = '00000000-0000-0000-0000-000000000007';
const team = '00000000-0000-0000-0000-000000000022';
const first = '00000000-0000-0000-0000-000000000020';
const restarted = '00000000-0000-0000-0000-000000000021';

test('S17 season-end restart retains one original claim and rejects the previous worker', async t => {
  const d = new PGlite();
  t.after(() => d.close());
  await d.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE teams(id uuid PRIMARY KEY, division integer, league_division_id integer);
    CREATE TABLE seasons(id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL);
    CREATE TABLE season_end_claims(season_id uuid PRIMARY KEY REFERENCES seasons(id), claimed_at timestamptz NOT NULL);
    CREATE TABLE season_cutover_readiness (from_season_id uuid PRIMARY KEY REFERENCES seasons(id),
      to_season_id uuid UNIQUE NOT NULL REFERENCES seasons(id), season_end_completed_at timestamptz,
      opened_at timestamptz);
  `);
  await d.query("INSERT INTO seasons VALUES ($1,6,'active'),($2,7,'upcoming')", [outgoing, incoming]);
  await d.query('INSERT INTO teams VALUES ($1,1,1)', [team]);
  const sql = readFileSync(source, 'utf8');
  await d.exec(sql);
  await d.exec(sql);
  const claim = async (token, at) => (await d.query(
    'SELECT public.claim_season_cutover($1,$2,$3,$4) AS result', [outgoing, incoming, token, at],
  )).rows[0].result;
  const mark = (token, phase, at) => d.query(
    'SELECT public.record_season_cutover_progress($1,$2,$3,$4,$5)', [outgoing, incoming, token, phase, at],
  );

  assert.equal((await claim(first, '2026-12-26T23:00:00Z')).status, 'claimed');
  await mark(first, 'standings', '2026-12-26T23:01:00Z');
  const move = (token, at) => d.query('SELECT public.move_cutover_team($1,$2,$3,$4,2,2)', [outgoing, token, at, team]);
  await move(first, '2026-12-26T23:01:30Z');
  assert.equal((await claim(restarted, '2026-12-26T23:02:00Z')).status, 'busy');
  const recovered = await claim(restarted, '2026-12-27T00:00:00Z');
  assert.equal(recovered.status, 'claimed');
  assert.ok(recovered.standings_completed_at);
  await assert.rejects(move(first, '2026-12-27T00:01:00Z'), { code: '55000' });
  await move(restarted, '2026-12-27T00:01:00Z');
  await mark(restarted, 'movement', '2026-12-27T00:01:00Z');
  assert.ok((await claim(restarted, '2026-12-27T00:01:00Z')).movement_completed_at);
  await assert.rejects(mark(first, 'season_end', '2026-12-27T00:01:00Z'), { code: '55000' });
  assert.equal((await d.query('SELECT season_end_completed_at FROM season_cutover_readiness')).rows[0].season_end_completed_at, null);
  await mark(restarted, 'season_end', '2026-12-27T00:01:00Z');
  await mark(restarted, 'sponsor_objectives', '2026-12-27T00:02:00Z');
  assert.ok((await claim(restarted, '2026-12-27T00:03:00Z')).sponsor_objectives_completed_at);
  assert.equal((await d.query('SELECT count(*)::int AS n FROM season_end_claims')).rows[0].n, 1);
  assert.equal((await d.query("SELECT id FROM seasons WHERE status='active'")).rows[0].id, outgoing);
  assert.ok((await d.query('SELECT season_end_completed_at FROM season_cutover_readiness')).rows[0].season_end_completed_at);
});

test('S7 academy intake rolls back orphan riders and resumes from a committed cohort', async t => {
  const d = new PGlite();
  t.after(() => d.close());
  await d.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE seasons(id uuid PRIMARY KEY,status text);
    CREATE TABLE season_cutover_readiness(to_season_id uuid PRIMARY KEY,season_end_completed_at timestamptz,opened_at timestamptz);
    CREATE TABLE academy_season_intake_runs(team_id uuid,season_id uuid,PRIMARY KEY(team_id,season_id));
    CREATE TABLE riders(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), firstname text NOT NULL, lastname text NOT NULL, birthdate date,
      nationality_code text, height integer, weight integer, potentiale numeric, generation_tag text, archetype_draw jsonb,
      base_talent smallint, talent_ceiling smallint, stat_fl integer, stat_bj integer, stat_kb integer, stat_bk integer,
      stat_tt integer, stat_prl integer, stat_bro integer, stat_sp integer, stat_acc integer, stat_ned integer,
      stat_udh integer, stat_mod integer, stat_res integer, stat_ftr integer
    );
    CREATE TABLE academy_intake(team_id uuid, rider_id uuid REFERENCES riders, season_id uuid,
      is_serious boolean NOT NULL, status text);
  `);
  await d.query("INSERT INTO seasons VALUES ($1,'upcoming')", [incoming]);
  await d.query("INSERT INTO season_cutover_readiness VALUES ($1,'2026-12-27T00:00:00Z',NULL)", [incoming]);
  const migration = new URL('../../database/2026-12-08-9302-youth-season-intake.sql', import.meta.url);
  await d.exec(readFileSync(migration, 'utf8'));
  await d.exec(readFileSync(migration, 'utf8'));

  const candidate = { rider: { firstname: 'Fixture', lastname: 'Rider', generation_tag: 's7', stat_acc: 49 }, is_serious: true };
  const intake = async candidates => (await d.query('SELECT public.commit_cutover_academy_intake($1,$2,$3) AS ids',
    [team, incoming, JSON.stringify(candidates)])).rows[0].ids;
  await d.exec('SET ROLE authenticated');
  await assert.rejects(intake([candidate]), { code: '42501' });
  const readPending = async () => (await d.query('SELECT public.read_unfinished_cutover_academy_intake($1) AS receipts', [incoming])).rows[0].receipts;
  await assert.rejects(readPending, { code: '42501' });
  await d.exec('SET ROLE service_role');
  await assert.rejects(intake([candidate, { ...candidate, is_serious: null }]), { code: '23502' });
  await d.exec('RESET ROLE');
  assert.equal((await d.query('SELECT count(*)::int AS n FROM riders')).rows[0].n, 0);
  assert.equal((await d.query('SELECT count(*)::int AS n FROM academy_season_intake_runs')).rows[0].n, 0);
  await d.exec('SET ROLE service_role');
  const ids = await intake([candidate]);
  assert.equal(ids.length, 1);
  assert.deepEqual(await intake([candidate]), []);
  assert.deepEqual(await readPending(), [{ team_id: team, cutover_rider_ids: ids }]);
  await d.exec('RESET ROLE');
  assert.deepEqual((await d.query('SELECT cutover_rider_ids,cutover_derived_at FROM academy_season_intake_runs')).rows,
    [{ cutover_rider_ids: ids, cutover_derived_at: null }]);
});
