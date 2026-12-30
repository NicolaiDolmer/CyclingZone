// The SQL of inner/raceday.mjs (#9935) on a small real database, green and with one planted fault at a time.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { late, placeOf, proof, runStep, settle } from './inner/raceday.mjs';

const { PGlite } = await import(pathToFileURL(createRequire(new URL('../../backend/package.json', import.meta.url)).resolve('@electric-sql/pglite')));
const S6 = '00000000-0000-0000-0000-000000000006';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const DAYS = [135, 136, 137, 138, 139];

async function database() {
  const lite = new PGlite();
  const query = async (sql, values) => (values ? (await lite.query(sql, values)).rows : (await lite.exec(sql.replace('VACUUM ANALYZE', 'SELECT 1'))).at(-1)?.rows ?? []);
  const db = { query, count: async (sql, values) => { const rows = await query(sql, values); const value = Number(Object.values(rows[0])[0]); assert.ok(rows.length === 1 && Number.isFinite(value)); return value; } };
  await query(`CREATE SCHEMA rehearsal;
    CREATE TABLE teams (id uuid PRIMARY KEY, is_ai boolean, is_bank boolean, is_frozen boolean, is_test_account boolean, parked_at timestamptz, league_division_id int);
    CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, is_retired boolean DEFAULT false, squad text DEFAULT 'senior', is_academy boolean DEFAULT false, contract_end_season int DEFAULT 8, acquired_at timestamptz);
    CREATE TABLE rider_condition (rider_id uuid PRIMARY KEY, form smallint, fatigue smallint, updated_at timestamptz);
    CREATE TABLE rider_derived_abilities (rider_id uuid PRIMARY KEY, sprint int, generated_at timestamptz);
    CREATE TABLE league_divisions (id int); CREATE TABLE transfer_listings (id int); CREATE TABLE training_plans (id int);
    CREATE TABLE finance_transactions (id int); CREATE TABLE notifications (id int);
    CREATE TABLE training_race_loads (rider_id uuid, season_id uuid, game_day int, tick_date date, load numeric, consumed_at timestamptz);
    CREATE TABLE training_rider_ticks (rider_id uuid, season_id uuid, game_day int, tick_date date, team_id uuid, report jsonb, created_at timestamptz DEFAULT clock_timestamp());
    CREATE TABLE season_cutover_readiness (from_season_id uuid, opened_at timestamptz);
    CREATE TABLE training_condition_settlements (rider_id uuid, season_id uuid, tick_date date, team_id uuid);
    CREATE TABLE training_train_now_locks (rider_id uuid, tick_date date, team_id uuid, instant_at timestamptz);
    CREATE TABLE training_date_work (team_id uuid, season_id uuid, tick_date date, game_days int[], expected_rider_ids uuid[], quarantined_rider_ids uuid[] DEFAULT '{}', status text, opening_conditions jsonb DEFAULT '{}', quarantine_evidence jsonb DEFAULT '[]');
    INSERT INTO teams SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, n = 4, false, false, false, null, 1 FROM generate_series(1, 4) n;
    INSERT INTO riders (id, team_id) SELECT ('00000000-0000-0000-0000-' || lpad((n * 10 + m)::text, 12, '0'))::uuid, ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid FROM generate_series(1, 4) n, generate_series(1, 3) m;
    INSERT INTO riders (id) VALUES ('${id(99)}');
    INSERT INTO rider_condition SELECT id, 50, 10 FROM riders; INSERT INTO rider_derived_abilities SELECT id, 60 FROM riders;
    INSERT INTO training_race_loads SELECT id, '${S6}', 137, '2026-12-26', 5 FROM riders WHERE right(id::text, 1) IN ('1', '2') AND id <> '${id(99)}'`);
  return db;
}

const receipt = (db, rider, team, day, early) => db.query('INSERT INTO training_rider_ticks VALUES ($1, $2, $3, $4, $5, $6)', [rider, S6, day, '2026-12-26', team, JSON.stringify({ score: 5, ...(early ? { race_session_7982: true } : {}) })]);
/** What the game's step does to the rows, with a fault if asked. */
const step = (db, fault) => async () => {
  let settled = 0;
  for (const n of [1, 2, 3]) {
    if ((await db.query('SELECT 1 AS x FROM training_date_work WHERE team_id = $1', [id(n)])).length && fault !== 'twice') continue;
    await db.query(`INSERT INTO training_date_work (team_id, season_id, tick_date, game_days, expected_rider_ids, status) VALUES ($1, '${S6}', '2026-12-26', '{135,136,137,138,139}', $2, $3)`, [id(n), [1, 2, 3].map((m) => id(n * 10 + m)), fault === 'aside' ? 'needs_reconciliation' : 'partial']);
    for (const m of [1, 2]) if (!(fault === 'missing' && n === 2 && m === 1) && !(fault === 'settled before' && n === 1 && m === 1)) await receipt(db, id(n * 10 + m), id(n), 137, true);
    settled += 1;
  }
  return { answer: { ran: true, settled: fault === 'nobody' ? 0 : settled, failed: fault === 'failed' ? 1 : 0 }, seconds: 3 };
};
/** The night: every rider on a list gets the days he lacks, and his date is closed. */
const night = async (db) => {
  for (const { team_id: team, riders } of await db.query(`SELECT team_id, expected_rider_ids AS riders FROM training_date_work WHERE status IN ('partial', 'pending')`)) {
    for (const rider of riders) {
      // A rider who has left every team is not trained any more.
      if (!(await db.query('SELECT team_id FROM riders WHERE id = $1', [rider]))[0].team_id) continue;
      const had = (await db.query('SELECT game_day FROM training_rider_ticks WHERE rider_id = $1', [rider])).map(({ game_day: day }) => day);
      for (const day of DAYS) if (!had.includes(day)) await receipt(db, rider, team, day);
      if (had.length < 5) await db.query('INSERT INTO training_condition_settlements VALUES ($1, $2, $3, $4)', [rider, S6, '2026-12-26', team]);
      await db.query('UPDATE training_race_loads SET consumed_at = now() WHERE rider_id = $1', [rider]);
    }
    await db.query(`UPDATE training_date_work SET status = 'complete' WHERE team_id = $1`, [team]);
  }
};

/** The numbers a part reports, taken from what it writes for the log. */
async function reported(work) {
  const said = {};
  await work((check, violations) => { said[check] = violations; });
  if ('T14' in said) said.T14 = 0;
  return said;
}

test('the step: green when every expected race day has its receipt, red for each planted fault', async () => {
  const run = async (fault) => { const db = await database(); return { db, said: await reported((report) => settle(db, null, step(db, fault), report)) }; };
  assert.deepEqual((await run()).said, { T14: 0, K20: 0, K21: 0, K22: 0, K24: 0 });
  assert.equal((await run('missing')).said.K21, 1);
  assert.equal((await run('nobody')).said.K20, 1);
  assert.equal((await run('failed')).said.K20, 1);
  assert.ok((await run('aside')).said.K22 > 0);
  assert.equal((await run('twice')).said.K24, 1);
});

test('a receipt that was in the copy before the step is not unexpected, unless the step changes it', async () => {
  const run = async (change) => {
    const db = await database();
    await receipt(db, id(11), id(1), 137, true);
    const game = step(db, 'settled before');
    return reported((report) => settle(db, null, async () => { const answer = await game(); if (change) await db.query(change); return answer; }, report));
  };
  assert.deepEqual(await run(), { T14: 0, K20: 0, K21: 0, K22: 0, K24: 0 });
  assert.equal((await run(`UPDATE training_rider_ticks SET report = report || '{"score": 9}' WHERE rider_id = '${id(11)}'`)).K21, 1);
  // A receipt the step gives a manager's rider who did not race is still one too many.
  assert.equal((await run(`INSERT INTO training_rider_ticks SELECT '${id(13)}', '${S6}', 137, '2026-12-26', '${id(1)}', '{"race_session_7982": true}'
    WHERE NOT EXISTS (SELECT 1 FROM training_rider_ticks WHERE rider_id = '${id(13)}')`)).K21, 1);
});

test('a failed session does not hide its reason: its kind and place are numbers, and any other stop still stops', async () => {
  const sessions = async () => ({ ran: true, planned: 3, settled: 1, failed: 2, failures: [
    { message: 'daily condition commit: anything' }, { message: 'something nobody has thought of' }] });
  // As the command does: it throws when a session failed, and the message of the session is lost.
  const command = async ({ settle: all }) => { const summary = await all({}); if (summary.failed) throw new Error('2 af 3 sessioner fejlede'); return summary; };
  let step;
  const said = await reported(async (report) => { step = await runStep(null, { command, sessions }, report); });
  assert.deepEqual(said, { S11: 2, L12: 1, L22: 1 });
  assert.equal(step.answer.failed, 2);
  await assert.rejects(runStep(null, { command: async () => { throw new Error('Skriver ikke'); }, sessions }), /Skriver ikke/);
  assert.deepEqual(['register training date: x', 'race condition ledger load: x', 'condition upsert: x'].map(placeOf), ['L11', 'L17', 'L21']);
});

test('after the night: red when a receipt is changed, a load is left, a rider is set aside, or nobody raced', async () => {
  const run = async (change) => {
    const db = await database();
    await reported((report) => settle(db, null, step(db), report));
    await db.query(`UPDATE teams SET league_division_id = 2 WHERE id = '${id(1)}'; UPDATE riders SET team_id = NULL WHERE id = '${id(11)}';
      INSERT INTO season_cutover_readiness VALUES ('${S6}', clock_timestamp())`);
    await night(db);
    if (change) await db.query(change);
    return reported((report) => proof(db, report));
  };
  assert.deepEqual(await run(), { K20: 0, K21: 0, K22: 0, K23: 0, K24: 0 });
  assert.equal((await run(`DELETE FROM training_rider_ticks WHERE rider_id = '${id(21)}' AND game_day = 137`)).K20, 1);
  assert.equal((await run(`UPDATE training_race_loads SET consumed_at = NULL WHERE rider_id = '${id(21)}'`)).K21, 1);
  assert.equal((await run(`UPDATE training_date_work SET status = 'needs_reconciliation' WHERE team_id = '${id(2)}'`)).K22, 1);
  // The change of season itself ages a rider who has left. The night may not train him.
  assert.equal((await run(`UPDATE rider_derived_abilities SET sprint = 59 WHERE rider_id = '${id(11)}'`)).K23, 0);
  assert.equal((await run(`INSERT INTO training_rider_ticks VALUES ('${id(11)}', '${S6}', 139, '2026-12-26', '${id(1)}', '{}')`)).K23, 1);
  assert.equal((await run(`UPDATE training_date_work SET status = 'partial' WHERE team_id = '${id(1)}'`)).K24, 1);
  const none = await run('TRUNCATE rehearsal.early_receipts');
  assert.ok(none.K20 === 1 && none.K21 === 1 && none.K24 === 1);
});

test('a rider sold or signed after the step: both must be trained by the night, once', async () => {
  /** letIn is the game's own rule; fault leaves it out, or trains somebody again on the next sweep. */
  const run = async (fault) => {
    const db = await database();
    await reported((report) => settle(db, null, step(db), report));
    let sweeps = 0;
    const sweep = async () => {
      sweeps += 1;
      if (fault !== 'hole') await db.query(`UPDATE training_date_work w SET status = 'partial', expected_rider_ids = expected_rider_ids || x.ids FROM (SELECT r.team_id, array_agg(r.id) AS ids FROM riders r
        WHERE r.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM training_date_work o WHERE r.id = ANY(o.expected_rider_ids)) GROUP BY 1) x WHERE x.team_id = w.team_id`);
      await night(db);
      if (fault === 'again' && sweeps === 5) await db.query(`UPDATE rider_condition SET form = form + 1 WHERE rider_id = '${id(31)}'`);
      if (fault === 'sold' && sweeps === 1) await db.query(`DELETE FROM training_rider_ticks WHERE rider_id = '${id(11)}' AND game_day = 139`);
    };
    return reported((report) => late(db, sweep, report, Date.parse('2026-12-26T23:05:05Z')));
  };
  assert.deepEqual(await run(), { K20: 0, K21: 0, K22: 0, K24: 0 });
  const hole = await run('hole');
  assert.ok(hole.K21 === 1 && hole.K22 === 1);
  assert.equal((await run('again')).K24, 1);
  assert.equal((await run('sold')).K20, 1);
});
