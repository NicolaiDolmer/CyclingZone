// Which teams must wait in the night of G8 (K25), and the planted breach of K09, on a small real database.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { CONTROLS, PLANTS } from './inner/controls.mjs';
import { NIGHT_TEAMS } from './inner/train.mjs';

const { PGlite } = await import(pathToFileURL(createRequire(new URL('../../backend/package.json', import.meta.url)).resolve('@electric-sql/pglite')));
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

test('K25: a team waits only for a rider whose load from the race without a start list is missing', async () => {
  const lite = new PGlite();
  await lite.exec(`CREATE SCHEMA rehearsal;
    CREATE TABLE teams (id uuid, is_ai boolean DEFAULT false, is_bank boolean, is_frozen boolean, is_test_account boolean, parked_at timestamptz, league_division_id bigint, assistant_autopick_enabled boolean DEFAULT false);
    CREATE TABLE riders (id uuid, team_id uuid, is_retired boolean DEFAULT false, pending_team_id uuid, squad text DEFAULT 'senior', is_academy boolean DEFAULT false, contract_end_season int DEFAULT 8);
    CREATE TABLE race_entries (race_id uuid, rider_id uuid, team_id uuid);
    CREATE TABLE training_race_loads (rider_id uuid, race_id uuid, stage_number int);
    CREATE TABLE training_condition_settlements (team_id uuid, rider_id uuid, season_id uuid, tick_date date, missing_evidence jsonb);
    CREATE TABLE training_date_work (team_id uuid, season_id uuid, tick_date date, status text, quarantine_evidence jsonb);
    CREATE TABLE rehearsal.missing_start_lists (race_id uuid, stage_number int, league_division_id bigint);
    INSERT INTO rehearsal.missing_start_lists VALUES ('${id(900)}', 2, 1);
    -- 1: entered, every load there. 2: entered, one load missing. 3: moved down, load there. 4: moved down, load missing.
    -- 5: the assistant could enter a rider without a load. 6: the assistant, but every rider has his load. 7: a load from another stage only.
    INSERT INTO teams (id, league_division_id, assistant_autopick_enabled) SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, CASE WHEN n IN (3, 4) THEN 2 ELSE 1 END, n IN (5, 6) FROM generate_series(1, 7) n;
    INSERT INTO riders (id, team_id) SELECT ('00000000-0000-0000-0000-' || lpad((n * 10 + m)::text, 12, '0'))::uuid, ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid FROM generate_series(1, 7) n, generate_series(1, 2) m;
    INSERT INTO race_entries SELECT '${id(900)}', id, team_id FROM riders WHERE team_id NOT IN ('${id(5)}', '${id(6)}');
    INSERT INTO training_race_loads SELECT id, '${id(900)}', CASE WHEN team_id = '${id(7)}' THEN 1 ELSE 2 END FROM riders WHERE id NOT IN ('${id(22)}', '${id(42)}', '${id(52)}');
    CREATE TABLE rehearsal.teams_before AS TABLE teams; CREATE TABLE rehearsal.riders_before AS TABLE riders`);
  const waiting = (await lite.query(NIGHT_TEAMS)).rows.filter((team) => team.must_wait).map((team) => Number(team.id.slice(-2))).sort();
  assert.deepEqual(waiting, [2, 4, 5, 7]);
});

test('K09 sees its planted breach, and a loan', async () => {
  const lite = new PGlite();
  await lite.exec(`CREATE SCHEMA rehearsal; CREATE TABLE teams (id uuid, is_ai boolean, emergency_loan_streak int, transfer_frozen boolean, debt_breach_streak int);
    CREATE TABLE finance_transactions (id int, type text); CREATE TABLE rehearsal.finance_before (id int);
    INSERT INTO teams VALUES ('${id(1)}', true, 0, false, 0), ('${id(2)}', false, NULL, false, 0); CREATE TABLE rehearsal.teams_before AS TABLE teams`);
  const breaches = async () => Number(Object.values((await lite.query(CONTROLS.K09)).rows[0])[0]);
  assert.equal(await breaches(), 0);
  await lite.exec(PLANTS.K09);
  assert.equal(await breaches(), 1);
  await lite.exec(`UPDATE teams SET emergency_loan_streak = NULL WHERE NOT is_ai; INSERT INTO finance_transactions VALUES (1, 'emergency_loan')`);
  assert.equal(await breaches(), 1);
});
