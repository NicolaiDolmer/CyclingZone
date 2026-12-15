import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const source = new URL('../../database/2026-12-08-9302-board-season-end.sql', import.meta.url);
const team = '00000000-0000-0000-0000-000000000101';
const board = '00000000-0000-0000-0000-000000000201';
const season = '00000000-0000-0000-0000-000000000006';
const before = '2026-12-26T21:00:00Z';
const after = '2026-12-27T01:00:00Z';

test('S6 board counters and snapshot commit once after an interrupted attempt', async t => {
  const d = new PGlite();
  t.after(() => d.close());
  await d.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE seasons(id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL);
    CREATE TABLE teams(id uuid PRIMARY KEY, consecutive_low_satisfaction_expirations integer NOT NULL);
    CREATE TABLE team_board_members(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, archetype_key text UNIQUE,
      selection_kind text, alignment_score integer, is_chairman boolean
    );
    CREATE TABLE board_profiles(
      id uuid PRIMARY KEY, team_id uuid NOT NULL, satisfaction integer CHECK (satisfaction BETWEEN 0 AND 100),
      budget_modifier double precision, negotiation_status text, seasons_completed integer,
      cumulative_stage_wins integer, cumulative_gc_wins integer, plan_start_season_number integer,
      plan_end_season_number integer, updated_at timestamptz NOT NULL
    );
    CREATE TABLE board_plan_snapshots(
      team_id uuid, board_id uuid, season_id uuid, season_number integer, season_within_plan integer,
      stage_wins integer, gc_wins integer, division_rank integer, satisfaction_delta integer,
      goals_met integer, goals_total integer, u25_stat_sum integer, u25_count integer,
      UNIQUE(board_id, season_id)
    );
  `);
  await d.query('INSERT INTO teams VALUES ($1,0)', [team]);
  await d.query("INSERT INTO seasons VALUES ($1,6,'active')", [season]);
  await d.query("INSERT INTO board_profiles VALUES ($1,$2,60,1,'completed',1,3,1,5,7,$3)", [board, team, before]);
  const sql = readFileSync(source, 'utf8');
  await d.exec(sql);
  await d.exec(sql);

  const snap = { team_id: team, board_id: board, season_id: season, season_number: 6, season_within_plan: 2,
    stage_wins: 2, gc_wins: 1, division_rank: 2, satisfaction_delta: 5, goals_met: 2, goals_total: 3,
    u25_stat_sum: 200, u25_count: 2 };
  const update = { satisfaction: 65, budget_modifier: 1, seasons_completed: 2, cumulative_stage_wins: 5,
    cumulative_gc_wins: 2, updated_at: after };
  const commit = async patch => (await d.query(
    'SELECT public.commit_cutover_board_season_end($1,$2,$3,$4) AS result',
    [season, before, JSON.stringify(snap), JSON.stringify(patch)],
  )).rows[0].result;

  await d.exec('SET ROLE authenticated');
  await assert.rejects(commit(update), { code: '42501' });
  await d.exec('RESET ROLE');
  await assert.rejects(commit({ ...update, satisfaction: 101 }), { code: '23514' });
  assert.equal((await d.query('SELECT count(*)::int AS n FROM board_plan_snapshots')).rows[0].n, 0);
  assert.equal((await d.query('SELECT seasons_completed FROM board_profiles')).rows[0].seasons_completed, 1);

  await d.exec('SET ROLE service_role');
  assert.equal(await commit(update), 'applied');
  assert.equal(await commit({ ...update, seasons_completed: 3 }), 'already_applied');
  const chair = (expected, streak, result) => d.query(
    'SELECT public.commit_cutover_chairman_replacement($1,$2,$3,$4,$5,NULL,$6) AS result',
    [season, board, team, expected, streak, JSON.stringify(result)],
  ).then(({ rows }) => rows[0].result);
  assert.deepEqual(await chair(0, 1, { streak: 1 }), { streak: 1 });
  assert.deepEqual(await chair(1, 2, { streak: 2 }), { streak: 1 });
  await d.exec('RESET ROLE');
  assert.equal((await d.query('SELECT consecutive_low_satisfaction_expirations FROM teams')).rows[0].consecutive_low_satisfaction_expirations, 1);
  assert.deepEqual((await d.query('SELECT seasons_completed,cumulative_stage_wins,cumulative_gc_wins FROM board_profiles')).rows,
    [{ seasons_completed: 2, cumulative_stage_wins: 5, cumulative_gc_wins: 2 }]);
  assert.equal((await d.query('SELECT count(*)::int AS n FROM board_plan_snapshots')).rows[0].n, 1);
});
