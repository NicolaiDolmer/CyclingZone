import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from '../backend/node_modules/pg/lib/index.js';
import { rankPublicationSql } from './seasonTransitionRehearsal7325.mjs';

const binDir = process.env.CZ9302_PG_BIN;
const port = Number(process.env.CZ9302_PG_PORT);
const former = '00000000-0000-0000-0000-000000000006';
const next = '00000000-0000-0000-0000-000000000007';
const team = '00000000-0000-0000-0000-000000000101';
const proposal = new URL('../database/proposals/9302-global-rank-rollover-claim.sql', import.meta.url);

function runBinary(name, args, expectedStatuses = [0]) {
  const extension = process.platform === 'win32' ? '.exe' : '';
  const result = spawnSync(join(binDir, name + extension), args, {
    stdio: 'ignore',
    timeout: 60_000,
    windowsHide: true,
  });
  assert.ok(expectedStatuses.includes(result.status), result.error?.message ?? `${name} ${args[0]} exited ${result.status}`);
  return result.status;
}

function source(path) {
  return readFileSync(new URL('../' + path, import.meta.url), 'utf8');
}

async function snapshot(db) {
  const queries = {
    team_global_rank_points: 'SELECT team_id, banked_points FROM team_global_rank_points ORDER BY team_id',
    global_rank_season_start_snapshot: 'SELECT team_id, season_id, global_rank FROM global_rank_season_start_snapshot ORDER BY team_id',
    global_rank_mv: 'SELECT * FROM global_rank_mv ORDER BY team_id',
    finance_transactions: `SELECT team_id, type, season_id, count(*)::int, sum(amount)
      FROM finance_transactions GROUP BY team_id, type, season_id ORDER BY team_id, type, season_id`,
  };
  const rows = {};
  const hashes = {};
  for (const [table, query] of Object.entries(queries)) {
    rows[table] = (await db.query(query)).rows;
    hashes[table] = createHash('sha256').update(JSON.stringify(rows[table])).digest('hex');
  }
  const duplicates = await db.query(`SELECT idempotency_key FROM finance_transactions
    WHERE idempotency_key IS NOT NULL GROUP BY idempotency_key HAVING count(*) > 1`);
  assert.deepEqual(duplicates.rows, []);
  return { rows, hashes };
}

async function openNativeFixture(t) {
  assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535, 'Vælg en ledig lokal testport');
  const scratch = mkdtempSync(join(tmpdir(), 'cz9302-native-'));
  const data = join(scratch, 'data');
  runBinary('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale']);
  const config = { host: '127.0.0.1', port, user: 'postgres', database: 'postgres', ssl: false };
  const db = new pg.Client(config);
  const clients = [db];
  async function connectSession() {
    const client = new pg.Client(config);
    clients.push(client);
    await client.connect();
    return client;
  }
  t.after(async () => {
    try {
      await Promise.all(clients.map(client => client.end()));
    } finally {
      if (runBinary('pg_ctl', ['-D', data, 'status'], [0, 3]) === 0) {
        runBinary('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
      }
      runBinary('pg_ctl', ['-D', data, 'status'], [3]);
    }
  });
  runBinary('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o',
    `-p ${port} -c listen_addresses=127.0.0.1`, '-w', 'start']);
  await db.connect();
  const version = Number((await db.query('SHOW server_version_num')).rows[0].server_version_num);
  assert.equal(Math.floor(version / 10000), 17);
  await db.query('CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;');
  await db.query(source('scripts/fixtures/seasonTransition7325/schema.sql'));
  const rankSource = source('database/2026-07-17-global-rank.sql');
  const rankEnd = 'GRANT EXECUTE ON FUNCTION public.apply_global_rank_season_rollover(uuid) TO service_role;';
  const rankEndIndex = rankSource.indexOf(rankEnd);
  assert.ok(rankEndIndex > 0);
  await db.query(rankSource.slice(0, rankEndIndex + rankEnd.length));
  await db.query(rankPublicationSql(source('database/2026-10-06-5692-ranking-refresh-events.sql')));
  const migration = readFileSync(proposal, 'utf8');
  await db.query(migration);
  await db.query(migration);
  return { db, config, connectSession };
}

test('S16 ranglistefasen er idempotent ved straks-kald, ny proces og eksplicit S6', {
  skip: !binDir && 'Sæt CZ9302_PG_BIN og CZ9302_PG_PORT til en lokal PostgreSQL 17-prøve',
}, async t => {
  const { db, config } = await openNativeFixture(t);
  await db.query(`
    INSERT INTO seasons(id,number,status) VALUES ('${former}',6,'completed'), ('${next}',7,'active');
    INSERT INTO teams(id, name) VALUES ('${team}', 'Synthetic S16');
    INSERT INTO team_global_rank_points(team_id,banked_points) VALUES ('${team}',37);
    INSERT INTO season_standings(season_id,team_id,division,rank_in_division,total_points)
      VALUES ('${former}','${team}',1,1,11);
    INSERT INTO finance_transactions(team_id,type,season_id,amount,idempotency_key)
      VALUES ('${team}','synthetic-award','${former}',100,'s16-reference');
  `);
  const call = 'SELECT public.apply_global_rank_season_rollover($1) AS outcome';
  const before = await snapshot(db);
  await db.query(`ALTER TABLE team_global_rank_points ADD CONSTRAINT s16_injected_failure
    CHECK (banked_points = 37)`);
  await db.query('SET ROLE service_role');
  await assert.rejects(db.query(call, [former]), { code: '23514' });
  await db.query('RESET ROLE');
  assert.deepEqual(await snapshot(db), before);
  assert.deepEqual((await db.query('SELECT * FROM global_rank_rollover_claims')).rows, []);
  await db.query('ALTER TABLE team_global_rank_points DROP CONSTRAINT s16_injected_failure');
  await db.query('SET ROLE service_role');
  await assert.rejects(db.query('SELECT * FROM global_rank_rollover_claims'), { code: '42501' });
  await assert.rejects(db.query('SELECT public.apply_global_rank_season_rollover_unclaimed($1)', [former]), { code: '42501' });
  const completed = await db.query(call, [former]);
  await db.query('RESET ROLE');
  const reference = await snapshot(db);
  assert.notDeepEqual(before.rows.team_global_rank_points, reference.rows.team_global_rank_points);
  assert.deepEqual(before.rows.finance_transactions, reference.rows.finance_transactions);

  async function checkReplay(label, callAgain) {
    const replay = await callAgain();
    assert.deepEqual(await snapshot(db), reference, label);
    assert.deepEqual(replay, [{ outcome: 'already_applied' }]);
    t.diagnostic(label + ' ' + JSON.stringify(reference.hashes));
  }
  await t.test('S16a straks i samme proces', () => checkReplay('S16a', async () => (await db.query(call, [former])).rows));
  await t.test('S16b ny proces og forbindelse', () => checkReplay('S16b', async () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import pg from './backend/node_modules/pg/lib/index.js';
      const [config, sql, season] = process.argv.slice(1);
      const db = new pg.Client(JSON.parse(config));
      await db.connect();
      try { console.log(JSON.stringify((await db.query(sql, [season])).rows)); }
      finally { await db.end(); }
    `, JSON.stringify(config), call, former], {
      cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 30_000, windowsHide: true,
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return JSON.parse(result.stdout);
  }));
  await t.test('S16c eksplicit kilde S6', () => checkReplay('S16c', async () => (await db.query(
    'SELECT public.apply_global_rank_season_rollover(p_completed_season_id => $1) AS outcome', [former],
  )).rows));
  assert.deepEqual(completed.rows, [{ outcome: 'applied' }]);
});

test('S22 database publication: a player sees one active season and training opens at the same commit', {
  skip: !binDir && 'Sæt CZ9302_PG_BIN og CZ9302_PG_PORT til en lokal PostgreSQL 17-prøve',
}, async t => {
  const { db, connectSession } = await openNativeFixture(t);
  const player = await connectSession();
  const serviceReader = await connectSession();
  await serviceReader.query('SET ROLE service_role');
  await db.query(`
    ALTER TABLE seasons ALTER COLUMN start_date TYPE date, ALTER COLUMN end_date TYPE date;
    ALTER TABLE seasons ENABLE ROW LEVEL SECURITY;
    CREATE TABLE sale_escrows (id bigint GENERATED ALWAYS AS IDENTITY, status text NOT NULL);
    ALTER TABLE app_config ADD COLUMN description text;
    CREATE TABLE training_rider_ticks (season_id uuid NOT NULL, rider_id uuid NOT NULL, tick_date date NOT NULL);
    CREATE POLICY "Public read seasons" ON seasons FOR SELECT USING (true);
    GRANT SELECT ON seasons TO authenticated;
    INSERT INTO seasons(id,number,status,start_date) VALUES
      ('${former}',6,'active','2026-11-30'), ('${next}',7,'upcoming','2026-12-27');
    INSERT INTO teams(id, name) VALUES ('${team}', 'Synthetic S22');
    INSERT INTO team_global_rank_points(team_id,banked_points) VALUES ('${team}',37);
    INSERT INTO season_standings(season_id,team_id,division,rank_in_division,total_points)
      VALUES ('${former}','${team}',1,1,11);
    REFRESH MATERIALIZED VIEW global_rank_mv;
  `);
  await player.query('SET ROLE authenticated');
  const activeRows = async () => (await player.query("SELECT id FROM seasons WHERE status='active' ORDER BY number")).rows;
  assert.deepEqual(await activeRows(), [{ id: former }]);
  await db.query(source('database/2026-10-01-traen-nu-locks.sql'));
  const rider = '00000000-0000-0000-0000-000000000221';
  await db.query('INSERT INTO riders(id,team_id) VALUES ($1,$2)', [rider, team]);
  await db.query(source('database/2026-06-08-training-l2-teaser.sql'));
  const preservedRider = '00000000-0000-0000-0000-000000000222';
  await db.query('INSERT INTO riders(id,team_id) VALUES ($1,$2)', [preservedRider, team]);
  await db.query(`INSERT INTO training_plans(team_id,rider_id,season_id,focus,intensity) VALUES
    ($1,$2,$3,'climbing','rest'), ($1,$4,$3,'climbing','rest'), ($1,$4,$5,'sprint','normal')`,
  [team, rider, former, preservedRider, next]);
  const readIncomingPlans = async (client = db) => (await client.query(
    'SELECT rider_id,focus,intensity FROM training_plans WHERE season_id=$1 ORDER BY rider_id', [next],
  )).rows;
  const alreadySelected = [{ rider_id: preservedRider, focus: 'sprint', intensity: 'normal' }];
  const migration = source('database/proposals/9302-atomic-season-publication.sql');
  await db.query(migration);
  await db.query(migration);
  const at = '2026-12-27T14:00:00Z';
  const playerWrites = [
    () => db.query("INSERT INTO training_date_work(team_id,season_id,tick_date,status) VALUES ($1,$2,'2026-12-27','pending')", [team, next]),
    () => db.query("INSERT INTO training_train_now_locks(rider_id,tick_date,season_id,team_id) VALUES ($1,'2026-12-27',$2,$3)", [rider, next, team]),
    () => db.query("INSERT INTO training_rider_ticks(season_id,rider_id,tick_date) VALUES ($1,$2,'2026-12-27')", [next, rider]),
  ];
  await db.query('GRANT INSERT ON training_date_work, training_rider_ticks TO service_role');
  await db.query('SET ROLE service_role');
  try {
    for (const write of playerWrites) await assert.rejects(write, { code: '55000' });
  } finally {
    await db.query('RESET ROLE');
  }
  const publish = 'SELECT public.publish_prepared_season_cutover($1,$2,$3) AS result';
  const dispatch = 'SELECT public.publish_ready_season_cutover($1,$2,$3) AS result';
  const inspect = 'SELECT public.publish_ready_season_cutover($1,$2,$3,true) AS result';
  const status = (await db.query(inspect, [null, null, at])).rows[0].result.status;
  assert.equal(status, 'waiting');
  const trainingOpen = async () => (await serviceReader.query(
    'SELECT public.is_season_training_open($1) AS open', [next],
  )).rows[0].open;
  const oldRank = (await player.query('SELECT * FROM global_rank_mv ORDER BY team_id')).rows;
  assert.equal(await trainingOpen(), false);
  await assert.rejects(player.query(publish, [former, next, at]), { code: '42501' });
  await assert.rejects(player.query(dispatch, [null, null, at]), { code: '42501' });
  await assert.rejects(serviceReader.query(publish, [former, next, at]), { code: '42501' });
  await assert.rejects(player.query('SELECT public.is_season_training_open($1)', [next]), { code: '42501' });
  await assert.rejects(db.query(publish, [former, next, at]), { code: '55000' });
  await db.query(`INSERT INTO season_cutover_readiness (
    from_season_id,to_season_id,season_end_completed_at,fatigue_reset_at,injury_reset_at
  ) VALUES ($1,$2,$3,$3,$3)`, [former, next, at]);
  await assert.rejects(db.query(publish, [former, next, at]), { code: '55000' });
  assert.equal(await trainingOpen(), false);
  assert.deepEqual(await activeRows(), [{ id: former }]);
  assert.deepEqual((await player.query('SELECT * FROM global_rank_mv ORDER BY team_id')).rows, oldRank);

  assert.deepEqual((await db.query(dispatch, [former, next, at])).rows, [{ result: { status: 'waiting' } }]);
  await db.query('UPDATE season_cutover_readiness SET form_reset_at=$1', [at]);
  assert.deepEqual((await db.query(inspect, [null, null, at])).rows, [{
    result: { status: 'ready', from_season_id: former, to_season: { id: next, number: 7, start_date: '2026-12-27' } },
  }]);
  assert.deepEqual(await activeRows(), [{ id: former }]);
  await db.query("INSERT INTO sale_escrows(status) VALUES ('held')");
  await assert.rejects(db.query(dispatch, [null, null, at]), { code: '55000', message: /held sales/ });
  assert.equal(await trainingOpen(), false);
  await db.query("UPDATE sale_escrows SET status='released'");
  const race = '00000000-0000-0000-0000-000000000230';
  await db.query('INSERT INTO races(id,season_id,league_division_id) VALUES ($1,$2,101)', [race, next]);
  await db.query(`INSERT INTO race_stage_schedule(race_id,stage_number,game_day,scheduled_at)
    SELECT $1, stage, least(stage, 5), '2026-12-28T15:00:00Z' FROM generate_series(1,6) AS stage`, [race]);
  await assert.rejects(db.query(dispatch, [null, null, at]), { code: '23514', message: /more than five stage positions/ });
  assert.deepEqual(await activeRows(), [{ id: former }]);
  assert.equal(await trainingOpen(), false);
  await db.query('DELETE FROM race_stage_schedule WHERE race_id=$1 AND stage_number=6', [race]);
  await db.query('ALTER TABLE team_global_rank_points ADD CONSTRAINT s22_injected_failure CHECK (banked_points=37)');
  await assert.rejects(db.query(publish, [former, next, at]), { code: '23514' });
  assert.deepEqual(await activeRows(), [{ id: former }]);
  assert.equal(await trainingOpen(), false);
  assert.deepEqual((await player.query('SELECT * FROM global_rank_mv ORDER BY team_id')).rows, oldRank);
  assert.deepEqual(await readIncomingPlans(), alreadySelected);
  await db.query('ALTER TABLE team_global_rank_points DROP CONSTRAINT s22_injected_failure');

  await db.query('BEGIN');
  try {
    await db.query('SET LOCAL ROLE service_role');
    assert.deepEqual((await db.query(dispatch, [null, null, at])).rows,
      [{ result: { status: 'published', from_season_id: former, to_season_id: next } }]);
    assert.deepEqual(await activeRows(), [{ id: former }]);
    assert.equal(await trainingOpen(), false);
    assert.deepEqual((await player.query('SELECT * FROM global_rank_mv ORDER BY team_id')).rows, oldRank);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
  assert.deepEqual(await activeRows(), [{ id: next }]);
  assert.equal(await trainingOpen(), true);
  await db.query('SET ROLE service_role');
  try {
    for (const write of playerWrites) await write();
  } finally {
    await db.query('RESET ROLE');
  }
  await t.test('S22 UKLAR 6: selected training and rest plans follow the publication commit', async () => {
    assert.deepEqual(await readIncomingPlans(), [
      { rider_id: rider, focus: 'climbing', intensity: 'rest' },
      ...alreadySelected,
    ]);
    assert.deepEqual((await db.query('SELECT opened_at = plans_carried_at AS together FROM season_cutover_readiness')).rows,
      [{ together: true }]);
  });
  assert.notDeepEqual((await player.query('SELECT * FROM global_rank_mv ORDER BY team_id')).rows, oldRank);
  const published = await snapshot(db);
  assert.deepEqual((await db.query(publish, [former, next, at])).rows, [{ result: 'already_applied' }]);
  for (const [source, target] of [[null, null], [former, null], [null, next]]) {
    assert.deepEqual((await db.query(dispatch, [source, target, at])).rows,
      [{ result: { status: 'already_published', from_season_id: former, to_season_id: next } }]);
  }
  assert.deepEqual(await snapshot(db), published);
  assert.deepEqual((await db.query("SELECT start_date::text,end_date::text FROM seasons WHERE number=6")).rows,
    [{ start_date: '2026-11-30', end_date: '2026-12-26' }]);
  t.diagnostic('S22 database publication ' + JSON.stringify(published.hashes));
});

test('S18 database replay: committed rank, sponsor and payroll/progression primitives converge', {
  skip: !binDir && 'Sæt CZ9302_PG_BIN og CZ9302_PG_PORT til en lokal PostgreSQL 17-prøve',
}, async t => {
  const { db, config } = await openNativeFixture(t);
  const { balanceRpcFrom } = await import('../backend/lib/__fixtures__/saleEscrow6181Schema.js');
  const rider = '00000000-0000-0000-0000-000000000201';
  await db.query(balanceRpcFrom(source('database/2026-05-26-backend-message-codes.sql')));
  await db.query(source('database/2026-08-18-2847-season-end-idempotency.sql'));
  const development = source('database/2026-06-07-rider-progression-l0.sql');
  const start = development.indexOf('CREATE TABLE IF NOT EXISTS rider_development_log');
  const end = development.indexOf(';', start);
  assert.ok(start >= 0 && end > start);
  await db.query(development.slice(start, end + 1));
  await db.query(`
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
      AS 'SELECT current_setting(''request.jwt.claim.role'', true)';
    ALTER TABLE riders ADD COLUMN is_u25 boolean, ADD COLUMN base_value integer,
      ADD COLUMN current_production_value integer, ADD COLUMN retirement_notice_season integer,
      ADD COLUMN retirement_notice_after_season integer, ADD COLUMN retirement_notice_given_at timestamptz;
    CREATE TABLE rider_derived_abilities (
      rider_id uuid PRIMARY KEY REFERENCES riders(id),
      climbing smallint, time_trial smallint, flat smallint, tempo smallint, sprint smallint,
      acceleration smallint, punch smallint, endurance smallint, recovery smallint, durability smallint,
      descending smallint, cobblestone smallint, positioning smallint, aggression smallint, tactics smallint,
      ability_caps jsonb, ability_progress jsonb
    );
  `);
  await db.query(source('database/2026-11-20-6110-rider-wear.sql'));
  await db.query('INSERT INTO teams(id,name) VALUES ($1,$2)', [team, 'Synthetic S18']);
  await db.query('INSERT INTO riders(id,team_id) VALUES ($1,$2)', [rider, team]);
  await db.query(`INSERT INTO seasons(id,number,status) VALUES
    ('${former}',6,'completed'), ('${next}',7,'active')`);
  await db.query(`INSERT INTO season_standings(season_id,team_id,division,rank_in_division,total_points)
    VALUES ('${former}','${team}',1,1,11)`);

  const reset = async () => {
    await db.query(`
      TRUNCATE global_rank_rollover_claims, global_rank_season_start_snapshot,
        team_global_rank_points, finance_transactions, season_end_claims,
        rider_development_log, rider_wear, rider_derived_abilities;
      UPDATE teams SET balance=1000 WHERE id='${team}';
      INSERT INTO team_global_rank_points(team_id,banked_points) VALUES ('${team}',37);
      INSERT INTO season_end_claims(season_id) VALUES ('${former}');
      INSERT INTO rider_derived_abilities(rider_id,climbing,ability_progress)
        VALUES ('${rider}',41,'{"climbing":2}');
      REFRESH MATERIALIZED VIEW global_rank_mv;
    `);
  };
  const phases = [
    async (conn, alreadyRan) => {
      const result = await conn.query('SELECT public.apply_global_rank_season_rollover($1) AS outcome', [former]);
      assert.equal(result.rows[0].outcome, alreadyRan ? 'already_applied' : 'applied');
    },
    (conn, alreadyRan) => balance(conn, 'sponsor', 100, alreadyRan),
    async (conn, alreadyRan) => {
      await balance(conn, 'salary', -30, alreadyRan);
      await conn.query("SELECT set_config('request.jwt.claim.role','service_role',false)");
      const result = await conn.query('SELECT public.apply_rider_development($1,$2,7,$3,$4,$5) AS applied', [
        rider, next, { climbing: 42, ability_wear: { climbing: 1 } }, {}, { age: 24, abilities: { climbing: 42 } },
      ]);
      assert.equal(result.rows[0].applied, !alreadyRan);
    },
  ];

  async function balance(conn, type, amount, alreadyRan) {
    const call = () => conn.query('SELECT public.increment_balance_with_audit($1,$2,$3)', [
      team, amount, { type, amount, season_id: next, idempotency_key: `${type}:${team}:${next}` },
    ]);
    if (alreadyRan) await assert.rejects(call, { code: '23505' });
    else await call();
  }
  async function state() {
    return {
      rank: await snapshot(db),
      balance: (await db.query('SELECT id,balance FROM teams ORDER BY id')).rows,
      finance: (await db.query(`SELECT team_id,type,season_id,amount,idempotency_key,before_balance,after_balance
        FROM finance_transactions ORDER BY team_id,type,season_id,idempotency_key`)).rows,
      claims: (await db.query('SELECT season_id FROM season_end_claims ORDER BY season_id')).rows,
      development: (await db.query(`SELECT rider_id,season_id,age,abilities FROM rider_development_log
        ORDER BY rider_id,season_id`)).rows,
      wear: (await db.query('SELECT rider_id,season_id,wear FROM rider_wear ORDER BY rider_id')).rows,
      abilities: (await db.query('SELECT rider_id,climbing,ability_progress FROM rider_derived_abilities ORDER BY rider_id')).rows,
    };
  }
  await reset();
  for (const phase of phases) await phase(db, false);
  const reference = await state();
  assert.equal(reference.finance.length, 2);
  assert.equal(reference.development.length, 1);
  assert.equal(reference.abilities[0].climbing, 42);
  for (const [index, boundary] of ['P3', 'P4', 'P5'].entries()) {
    await t.test(`S18 ${boundary} database primitives after committed interruption and replay`, async t => {
      await reset();
      for (const phase of phases.slice(0, index + 1)) await phase(db, false);
      const resume = new pg.Client(config);
      await resume.connect();
      try {
        for (const [phaseIndex, phase] of phases.entries()) await phase(resume, phaseIndex <= index);
        assert.deepEqual(await state(), reference);
        for (const phase of phases) await phase(resume, true);
        assert.deepEqual(await state(), reference);
        t.diagnostic(boundary + ' ' + createHash('sha256').update(JSON.stringify(reference)).digest('hex'));
      } finally {
        await resume.end();
      }
    });
  }
});
