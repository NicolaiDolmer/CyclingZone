import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from '../backend/node_modules/pg/lib/index.js';
import { prepareSeasonStartResets } from '../backend/lib/seasonCutoverPreparation9302.js';
import { rankPublicationSql } from './seasonTransitionRehearsal7325.mjs';

const binDir = process.env.CZ9302_PG_BIN;
const port = Number(process.env.CZ9302_PG_PORT);
const former = '00000000-0000-0000-0000-000000000006';
const next = '00000000-0000-0000-0000-000000000007';
const team = '00000000-0000-0000-0000-000000000101';
const proposal = new URL('../database/2026-12-08-9302-global-rank-rollover-claim.sql', import.meta.url);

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
  await seedRankFixture(db);
  return { db, config, connectSession, data };
}

async function seedRankFixture(db) {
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

// This fixture adapter translates only the producer's PostgREST operations.
// All flags, snapshots, constraints and RPC commits come from the native DB.
function resetClient(db, afterRead = async () => {}) {
  return {
    async rpc(name, args) {
      try {
        const ids = [args.p_from_season_id, args.p_to_season_id];
        if (name === 'read_season_cutover_preparation') {
          return { data: (await db.query('SELECT (public.read_season_cutover_preparation($1,$2)).*', ids)).rows[0] };
        }
        assert.equal(name, 'commit_season_cutover_reset');
        const result = await db.query('SELECT public.commit_season_cutover_reset($1,$2,$3,$4,$5,$6) AS value', [
          ...ids, args.p_phase, args.p_now, JSON.stringify(args.p_updates), args.p_skip,
        ]);
        return { data: result.rows[0].value };
      } catch (error) {
        return { error };
      }
    },
    from(table) {
      let key, keys, projection;
      const config = table === 'app_config';
      assert.ok(config || table === 'rider_condition');
      const readConfig = async () => ({ data: (await db.query(
        'SELECT key,value FROM app_config WHERE key = ANY($1)', [keys ?? [key]],
      )).rows });
      const query = {
        select: columns => { projection = columns; return query; },
        eq: (_column, value) => { key = value; return query; },
        in: (_column, values) => { keys = values; return query; },
        order: () => query,
        then: (resolve, reject) => readConfig().then(resolve, reject),
        maybeSingle: async () => ({ data: (await readConfig()).data[0] }),
        range: async (start, end) => {
          assert.match(projection, /^[a-z_,]+$/);
          const columns = projection.replace('injured_until', 'injured_until::text AS injured_until');
          const { rows } = await db.query(
            `SELECT ${columns} FROM rider_condition ORDER BY rider_id OFFSET $1 LIMIT $2`, [start, end - start + 1],
          );
          await afterRead(projection);
          return { data: rows };
        },
      };
      return query;
    },
  };
}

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
    CREATE TABLE rider_condition (
      rider_id uuid PRIMARY KEY REFERENCES riders(id),
      form smallint NOT NULL, fatigue smallint NOT NULL,
      injured_until date, injury_cause text, injury_end_game_day integer,
      injury_season_id uuid, injury_race_days_left integer, updated_at timestamptz NOT NULL
    );
    INSERT INTO app_config(key,value) VALUES
      ('season_fatigue_reset_enabled','"on"'),('season_injury_reset_mode','"clear"'),
      ('season_form_reset_mode','"decay"');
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
  const migration = source('database/2026-12-08-9302-season-cutover.sql');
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
    from_season_id,to_season_id,season_end_completed_at
  ) VALUES ($1,$2,$3)`, [former, next, at]);
  await assert.rejects(db.query(publish, [former, next, at]), { code: '55000' });
  assert.equal(await trainingOpen(), false);
  assert.deepEqual(await activeRows(), [{ id: former }]);
  assert.deepEqual((await player.query('SELECT * FROM global_rank_mv ORDER BY team_id')).rows, oldRank);

  assert.deepEqual((await db.query(dispatch, [former, next, at])).rows, [{ result: { status: 'waiting' } }]);
  await db.query(`INSERT INTO rider_condition VALUES
    ($1,80,54,'2027-01-03','fixture',30,$2,7,'2026-12-26T23:00:00Z'),
    ($3,66,34,NULL,NULL,NULL,NULL,NULL,'2026-12-26T23:00:00Z')`, [rider, former, preservedRider]);
  await db.query('GRANT SELECT ON app_config, rider_condition TO service_role');
  const prepare = supabase => prepareSeasonStartResets({
    supabase, fromSeasonId: former, season: { id: next, number: 7, start_date: '2026-12-27' }, now: new Date(at),
  });
  await t.test('S19 database reset producer restarts after fatigue and injury have committed', async () => {
    await db.query('ALTER TABLE rider_condition ADD CONSTRAINT s19_stop_form CHECK (form IN (80,66))');
    await assert.rejects(prepare(resetClient(serviceReader)), { code: '23514' });
    const check = () => db.query(`SELECT form,fatigue,injury_season_id FROM rider_condition ORDER BY rider_id`);
    const afterFirst = (await check()).rows;
    assert.notEqual(afterFirst[0].fatigue, 54);
    assert.equal(afterFirst[0].injury_season_id, null);
    assert.deepEqual(afterFirst.map(row => row.form), [80,66]);
    assert.equal(await trainingOpen(), false);
    await db.query('ALTER TABLE rider_condition DROP CONSTRAINT s19_stop_form');
    const restarted = await connectSession();
    await restarted.query('SET ROLE service_role');
    // This rider initially matches the decay target. Its concurrent change must
    // invalidate the snapshot even though the producer had no update for it.
    await db.query(`INSERT INTO app_config(key,value) VALUES ('season_form_reset_decay_target', '66')`);
    await assert.rejects(prepare(resetClient(restarted, async projection => {
      if (projection.endsWith(',form')) {
        await db.query("UPDATE rider_condition SET form=70,updated_at='2026-12-27T13:59:59Z' WHERE rider_id=$1", [preservedRider]);
      }
    })), { code: '40001' });
    assert.equal(await trainingOpen(), false);
    assert.equal(await prepare(resetClient(restarted)), true);
    const complete = (await check()).rows;
    assert.notDeepEqual(complete.map(row => row.form), [80,66]);
    assert.deepEqual(complete.map(row => row.fatigue), afterFirst.map(row => row.fatigue));
    assert.equal(await prepare(resetClient(restarted)), true);
    assert.deepEqual((await check()).rows, complete);
  });
  await db.query('UPDATE season_cutover_readiness SET start_completed_at=$1', [at]);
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


test('S6 to S7 production chain resumes from a committed season end in a new process', {
  skip: !binDir && !process.env.CZ9302_PGLITE_DEV && 'Requires the owned local PostgreSQL 17 fixture',
}, async t => {
  const embedded = process.env.CZ9302_PGLITE_DEV === '1';
  let fixture;
  if (embedded) {
    const { PGlite } = await import('../backend/node_modules/@electric-sql/pglite/dist/index.js');
    const lite = new PGlite();
    t.after(() => lite.close());
    const db = { query: async (sql, args) => args ? lite.query(sql, args) : (await lite.exec(sql))[0] };
    await seedRankFixture(db);
    fixture = { db };
  } else {
    fixture = await openNativeFixture(t);
  }
  const { db, config, data: dataDir } = fixture;
  await db.query(`
    ALTER TABLE seasons ALTER COLUMN start_date TYPE date, ALTER COLUMN end_date TYPE date;
    ALTER TABLE teams ADD COLUMN u23_league_division_id integer, ADD COLUMN junior_league_division_id integer,
      ADD COLUMN assistant_autopick_enabled boolean DEFAULT false, ADD COLUMN created_at timestamptz,
      ADD COLUMN comeback_at timestamptz, ADD COLUMN next_season_signup_at timestamptz,
      ADD COLUMN season_1_identity_basis text, ADD COLUMN team_dna_key text,
      ADD COLUMN debt_breach_streak integer DEFAULT 0, ADD COLUMN transfer_frozen boolean DEFAULT false,
      ADD COLUMN consecutive_low_satisfaction_expirations integer DEFAULT 0;
    ALTER TABLE season_standings ADD COLUMN penalty_points integer DEFAULT 0, ADD COLUMN league_division_id integer,
      ADD COLUMN stage_wins integer DEFAULT 0, ADD COLUMN gc_wins integer DEFAULT 0,
      ADD COLUMN races_completed integer DEFAULT 0, ADD COLUMN updated_at timestamptz,
      ADD UNIQUE(season_id,team_id);
    ALTER TABLE app_config ADD COLUMN description text, ADD COLUMN updated_at timestamptz;
    ALTER TABLE riders ADD COLUMN pending_team_id uuid, ADD COLUMN is_academy boolean DEFAULT false,
      ADD COLUMN firstname text, ADD COLUMN lastname text, ADD COLUMN contract_length integer,
      ADD COLUMN current_production_value integer, ADD COLUMN market_value integer,
      ADD COLUMN primary_type text, ADD COLUMN secondary_type text, ADD COLUMN potentiale integer,
      ADD COLUMN birthdate date, ADD COLUMN is_u25 boolean DEFAULT false,
      ADD COLUMN retirement_notice_season integer, ADD COLUMN retirement_notice_after_season integer,
      ADD COLUMN retirement_notice_given_at timestamptz;
    CREATE TABLE race_results (id uuid PRIMARY KEY, race_id uuid, team_id uuid, rider_id uuid, result_type text,
      rank integer, points_earned integer, stage_number integer);
    ALTER TABLE riders ADD COLUMN salary bigint, ADD COLUMN uci_points integer, ADD COLUMN nationality_code text,
      ADD COLUMN popularity integer, ADD COLUMN reputation integer, ADD COLUMN stat_fl int, ADD COLUMN stat_bj int,
      ADD COLUMN stat_kb int, ADD COLUMN stat_bk int, ADD COLUMN stat_tt int, ADD COLUMN stat_bro int,
      ADD COLUMN stat_sp int, ADD COLUMN stat_acc int, ADD COLUMN stat_udh int, ADD COLUMN stat_mod int,
      ADD COLUMN stat_res int, ADD COLUMN stat_ftr int;
    CREATE TABLE rider_derived_abilities (rider_id uuid PRIMARY KEY, climbing int, time_trial int, flat int, tempo int,
      sprint int, acceleration int, punch int, endurance int, recovery int, durability int, descending int,
      cobblestone int, positioning int, aggression int);
    CREATE TABLE rider_development_log (id uuid PRIMARY KEY, rider_id uuid, season_id uuid);
    CREATE TABLE sale_escrows (id uuid, status text);
    CREATE TABLE pending_race_results (id uuid, race_id uuid, status text);
    CREATE TABLE pending_rider_releases (id uuid, status text);
    CREATE TABLE auctions (id uuid, status text);
    CREATE TABLE training_rider_ticks (season_id uuid, rider_id uuid, tick_date date);
    CREATE TABLE rider_condition (rider_id uuid PRIMARY KEY, updated_at timestamptz,
      form smallint, fatigue smallint, injured_until date, injury_cause text,
      injury_end_game_day integer, injury_season_id uuid, injury_race_days_left integer);
    CREATE TABLE loans (id uuid, team_id uuid, amount_remaining bigint, status text);
    ALTER TABLE races ADD COLUMN race_type text;
    ALTER TABLE board_consequences ADD COLUMN expires_at_season_id uuid, ADD COLUMN resolved_at timestamptz;
    CREATE TABLE board_mandates (id uuid, team_id uuid, season_number integer, status text, updated_at timestamptz);
    CREATE TABLE team_board_members (id uuid, team_id uuid, archetype_key text, is_chairman boolean);
    CREATE TABLE academy_season_intake_runs (
      team_id uuid, season_id uuid, PRIMARY KEY (team_id, season_id)
    );
    CREATE TABLE discord_webhook_outbox (id uuid DEFAULT gen_random_uuid(), webhook_url text,
      payload jsonb, attempts integer, next_attempt_at timestamptz);
    ALTER TABLE league_divisions ADD COLUMN pool_index integer DEFAULT 0, ADD COLUMN retired_at timestamptz;
    CREATE TABLE notifications (id uuid DEFAULT gen_random_uuid(), user_id uuid, type text, title text,
      message text, related_id uuid, metadata jsonb, created_at timestamptz DEFAULT now());
    INSERT INTO app_config(key,value) VALUES
      ('season_end_skip_division_movement','"on"'),('season_fatigue_reset_enabled','"on"'),
      ('season_injury_reset_mode','"clear"'),('season_form_reset_mode','"baseline"'),
      ('wage_deduction_mode','"season_upfront"');
    INSERT INTO riders(id) VALUES ('00000000-0000-0000-0000-000000000900');
    INSERT INTO rider_condition VALUES
      ('00000000-0000-0000-0000-000000000900','2026-12-26T14:00:00Z',18,72,'2027-01-03','stroke',6,NULL,4);
    INSERT INTO seasons(id,number,status,start_date,end_date) VALUES
      ('${former}',6,'active','2026-11-30',NULL),('${next}',7,'upcoming','2026-12-27',NULL);
    INSERT INTO teams(id,user_id,name,division,league_division_id) VALUES
      ('${team}',gen_random_uuid(),'Synthetic manager team',1,101);
    UPDATE riders SET team_id='${team}', salary=100, firstname='Sample', lastname='Rider',
      birthdate='1998-06-01', contract_end_season=8
    WHERE id='00000000-0000-0000-0000-000000000900';
    INSERT INTO training_date_work(team_id,season_id,tick_date,status) VALUES ('${team}','${former}','2026-12-26','complete');
    INSERT INTO league_divisions(id,tier) VALUES (101,1);
    INSERT INTO races VALUES ('00000000-0000-0000-0000-000000000230','${former}',101,1,'senior','completed');
    INSERT INTO race_stage_schedule VALUES ('00000000-0000-0000-0000-000000000230',1,134,'2026-12-26T14:00:00Z');
    INSERT INTO races VALUES ('00000000-0000-0000-0000-000000000231','${next}',101,135,'senior','scheduled',NULL);
    INSERT INTO race_stage_schedule
      SELECT '00000000-0000-0000-0000-000000000231', d+1, d,
        '2026-12-28T15:00:00Z'::timestamptz + (d/5) * interval '1 day'
      FROM generate_series(0,134) AS d;
  `);
  const scoreMigration = source('database/2026-09-15-4851-rider-training-scores.sql');
  const scoreTable = scoreMigration.indexOf('CREATE TABLE IF NOT EXISTS public.rider_training_scores (');
  await db.query(scoreMigration.slice(scoreTable, scoreMigration.indexOf('\n);',scoreTable) + 4));
  await db.query('ALTER TABLE rider_training_scores ADD COLUMN intensity text');
  const schema = source('database/schema.sql');
  const sponsor = schema.indexOf('CREATE TABLE sponsor_contracts (');
  assert.ok(sponsor >= 0);
  await db.query(schema.slice(sponsor, schema.indexOf('\n);', sponsor) + 4));
  const boards = schema.indexOf('CREATE TABLE board_profiles (');
  await db.query('DROP TABLE board_profiles');
  await db.query(schema.slice(boards, schema.indexOf('\n);',boards)+4).replace('uuid_generate_v4()', 'gen_random_uuid()'));
  const snapshots = schema.indexOf('CREATE TABLE board_plan_snapshots (');
  await db.query(schema.slice(snapshots, schema.indexOf('\n);',snapshots)+4).replace('uuid_generate_v4()', 'gen_random_uuid()'));
  await db.query('ALTER TABLE board_plan_snapshots ADD COLUMN u25_stat_sum integer, ADD COLUMN u25_count integer');
  await db.query(source('database/2026-12-08-9302-board-season-end.sql'));
  await db.query("INSERT INTO board_profiles(team_id,plan_type,negotiation_status,seasons_completed) VALUES ($1,'3yr','completed',1)", [team]);
  const { balanceRpcFrom } = await import('../backend/lib/__fixtures__/saleEscrow6181Schema.js');
  await db.query(balanceRpcFrom(source('database/2026-05-26-backend-message-codes.sql')));

  for (const migration of [
    'database/2026-06-08-training-l2-teaser.sql',
    'database/2026-08-18-2847-season-end-idempotency.sql',
    'database/2026-10-01-traen-nu-locks.sql',
    'database/2026-12-08-9302-season-cutover.sql',
    'database/2026-12-08-9302-season-resume.sql',
    'database/2026-12-08-9302-season-transition-delivery.sql',
    'database/2026-12-08-9302-youth-promotion.sql',
    'database/2026-12-08-9302-youth-season-intake.sql',
  ]) await db.query(source(migration));

  await db.query(`
    INSERT INTO training_plans(team_id,rider_id,season_id,focus,intensity)
      VALUES ('${team}','00000000-0000-0000-0000-000000000900','${former}','climbing','rest');
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
    REVOKE ALL ON public.season_cutover_readiness, public.season_cutover_board_replay FROM service_role;
  `);

  const worker = String.raw`
    import { spawnSync } from 'node:child_process';
    import { nativeClient, installNoNetworkBoundary } from './scripts/seasonTransitionRehearsal7325.mjs';
    const options = JSON.parse(process.argv[1]);
    await installNoNetworkBoundary();
    const dataDir = options.dataDir.replaceAll(String.fromCharCode(92), '/').replaceAll("'", "''");
    const guard = "DO $$ BEGIN IF lower(replace(current_setting('data_directory'),chr(92),'/')) <> lower('" + dataDir +
      "') THEN RAISE EXCEPTION 'Wrong PostgreSQL cluster'; END IF; END $$;";
    const supabase = nativeClient(sql => {
      const result = spawnSync(options.psql, ['-X','-q','-tA','-h','127.0.0.1','-p',String(options.port),
        '-U','postgres','-d',options.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',guard,'-c','SET ROLE service_role','-f','-'],
      { input: sql + String.fromCharCode(10), encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (result.error || result.status !== 0) throw Object.assign(new Error(result.error?.message ?? result.stderr),
        { sqlState: (result.stderr ?? '').match(/ERROR:\s+([0-9A-Z]{5}):/)?.[1] });
      return result.stdout.trim();
    }, { afterCommit: mutation => {
      if (options.stop === 'movement' && mutation.table === 'rpc:move_cutover_team') process.exit(86);
      const ended = options.stop === 'season_end' && mutation.table === 'rpc:record_season_cutover_progress'
        && mutation.rows.p_phase === 'season_end';
      const published = options.stop === 'published' && mutation.table === 'rpc:publish_ready_season_cutover'
        && mutation.data?.status === 'published';
      const boardCommitted = options.stop === 'board' && mutation.table === 'rpc:commit_cutover_board_season_end'
        && mutation.data === 'applied';
      const reset = options.stop === mutation.rows?.p_phase
        && mutation.table === 'rpc:commit_season_cutover_reset' && mutation.data === 'applied';
      const delivery = options.stop === 'delivery' && mutation.table === 'rpc:enqueue_cutover_discord'
        && mutation.rows.p_event === 'season_started';
      if (ended || published || boardCommitted || reset || delivery) process.exit(86);
    } });
    const { advanceSeasonCutover, transitionToNextSeason } = await import('./backend/lib/seasonTransition.js');
    const now = new Date(options.at);
    if (options.moveTarget) {
      const { randomUUID } = await import('node:crypto');
      const { processDivisionEnd } = await import('./backend/lib/economyEngine.js');
      const claim = { p_from: options.fromSeasonId, p_to: options.moveTarget, p_token: randomUUID(), p_now: options.at };
      const call = async (name, args) => {
        const { data, error } = await supabase.rpc(name, args);
        if (error) throw new Error(error.message);
        return data;
      };
      if ((await call('claim_season_cutover', claim)).status !== 'claimed') process.exit(87);
      await call('record_season_cutover_progress', { ...claim, p_phase: 'standings' });
      const { data, error } = await supabase.from('season_standings')
        .select('*,team:team_id(*)').eq('season_id', options.fromSeasonId).eq('league_division_id', 202)
        .order('rank_in_division');
      if (error) throw new Error(error.message);
      await processDivisionEnd(data, 2, options.fromSeasonId, 7, {
        supabase, now,
        moveCutoverTeam: (teamId, tier, poolId) => call('move_cutover_team', {
          p_from: claim.p_from, p_token: claim.p_token, p_now: claim.p_now,
          p_team_id: teamId, p_division: tier, p_pool_id: poolId,
        }),
      });
      await call('record_season_cutover_progress', { ...claim, p_phase: 'movement' });
      process.exit(0);
    }
    const deps = { cutoverClock: () => now };
    if (options.stop === 'audit') deps.beforeTransitionWrites = async () => {
      throw new Error('injected cutover audit failure');
    };
    if (options.stop === 'start') {
      const { processSeasonStart } = await import('./backend/lib/economyEngine.js');
      deps.processSeasonStart = async (...args) => {
        const result = await processSeasonStart(...args);
        if (result.progression?.error) throw new Error(result.progression.error);
        process.exit(86);
      };
    }
    if (options.stop === 'carry') {
      const { carryOverManagerSetup } = await import('./backend/lib/seasonCarryOver.js');
      deps.carryOverManagerSetup = async (...args) => {
        await carryOverManagerSetup(...args);
        process.exit(86);
      };
    }
    if (options.stop === 'delivery' || options.stop === 'delivery_resume' || options.database === 'cutover_reference') {
      const { notifySeasonEvent } = await import('./backend/lib/discordNotifier.js');
      deps.notifySeasonEvent = args => notifySeasonEvent({ ...args, webhookUrl: 'https://example.invalid/synthetic' });
    }
    if (Object.keys(deps).length > 1) {
      const result = await transitionToNextSeason({ supabase, fromSeasonId: options.fromSeasonId, transitionAt: now, deps });
      console.log(JSON.stringify(result.cutover));
    } else {
      console.log(JSON.stringify(await advanceSeasonCutover({ supabase, fromSeasonId: options.fromSeasonId, now, clock: () => now })));
    }
  `;
  if (embedded) {
    const { nativeClient, installNoNetworkBoundary } = await import('./seasonTransitionRehearsal7325.mjs');
    await installNoNetworkBoundary();
    const supabase = nativeClient(async sql => {
      const result = await db.query(sql);
      const row = result.rows[0];
      if (!row) return '';
      return JSON.stringify(Object.values(row)[0]);
    });
    const { advanceSeasonCutover } = await import('../backend/lib/seasonTransition.js');
    const now = new Date('2026-12-27T01:00:00Z');
    const result = await advanceSeasonCutover({ supabase, fromSeasonId: former, now, clock: () => now });
    assert.equal(result.status, 'published');
    return;
  }
  const psql = join(binDir, 'psql' + (process.platform === 'win32' ? '.exe' : ''));
  const invoke = (at, stop = null, fromSeasonId = former, database = config.database, moveTarget = null) => spawnSync(process.execPath, ['--input-type=module','-e',worker,
    JSON.stringify({ at, stop, dataDir, port: config.port, psql, fromSeasonId, database, moveTarget }),
  ], { encoding: 'utf8', timeout: 150_000, windowsHide: true });
  const admin = new pg.Client({ ...config, database: 'template1' });
  await admin.connect();
  const pgDump = join(binDir, 'pg_dump' + (process.platform === 'win32' ? '.exe' : ''));
  const dump = spawnSync(pgDump, ['-h', '127.0.0.1', '-p', String(config.port), '-U', 'postgres',
    '-d', config.database, '--inserts', '--no-owner'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  try {
    assert.equal(dump.status, 0, dump.error?.message ?? dump.stderr);
    await admin.query('CREATE DATABASE cutover_reference');
  } finally {
    await admin.end();
  }
  const compareBusinessState = async client => ({
    ...await snapshot(client),
    statuses: (await client.query('SELECT number,status,start_date,end_date FROM seasons ORDER BY number')).rows,
    board: (await client.query('SELECT seasons_completed,satisfaction,cumulative_stage_wins,cumulative_gc_wins FROM board_profiles ORDER BY team_id')).rows,
    ledger: (await client.query('SELECT team_id, season_id, type, amount, idempotency_key FROM finance_transactions ORDER BY team_id, season_id, type, amount, idempotency_key')).rows,
    riders: (await client.query('SELECT id, team_id, salary, is_retired, contract_end_season FROM riders ORDER BY id')).rows,
    plans: (await client.query('SELECT team_id, rider_id, season_id, focus, intensity FROM training_plans ORDER BY team_id, rider_id, season_id')).rows,
    delivery: (await client.query('SELECT user_id, type, season_cutover_key FROM notifications WHERE season_cutover_key IS NOT NULL ORDER BY user_id, type, season_cutover_key')).rows,
    discord: (await client.query("SELECT payload #- '{embeds,0,timestamp}' AS stable_payload FROM discord_webhook_outbox ORDER BY 1")).rows,
    condition: (await client.query('SELECT rider_id,form,fatigue,injured_until,injury_cause,injury_end_game_day,injury_season_id,injury_race_days_left FROM rider_condition ORDER BY rider_id')).rows,
    claims: (await client.query('SELECT season_id FROM season_end_claims ORDER BY season_id')).rows,
  });
  const referenceDb = new pg.Client({ ...config, database: 'cutover_reference' });
  await referenceDb.connect();
  let reference;
  try {
    // pg_dump 17 emits psql restriction commands outside the SQL payload.
    await referenceDb.query(dump.stdout.split('\n').filter(line => !line.startsWith('\\')).join('\n'));
    await referenceDb.query('RESET search_path');
    const uninterrupted = invoke('2026-12-27T01:00:00Z', null, former, 'cutover_reference');
    assert.equal(uninterrupted.status, 0, uninterrupted.error?.message ?? uninterrupted.stderr + uninterrupted.stdout);
    assert.equal(JSON.parse(uninterrupted.stdout.trim().split('\n').at(-1)).status, 'published');
    reference = await compareBusinessState(referenceDb);
  } finally {
    await referenceDb.end();
  }
  t.diagnostic('PostgreSQL ' + (await db.query('SHOW server_version')).rows[0].server_version);

  const boardCount = async () => (await db.query("SELECT seasons_completed FROM board_profiles WHERE plan_type='3yr'")).rows[0].seasons_completed;
  const auditError = invoke('2026-12-26T22:00:00Z', 'audit');
  assert.equal(auditError.status, 1, auditError.error?.message ?? auditError.stderr + auditError.stdout);
  assert.match(auditError.stderr, /injected cutover audit failure/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM season_end_claims')).rows[0].n, 0);
  assert.equal(await boardCount(), 1);
  const partialBoard = invoke('2026-12-26T22:00:00Z', 'board');
  assert.equal(partialBoard.status, 86, partialBoard.error?.message ?? partialBoard.stderr + partialBoard.stdout);
  assert.equal(await boardCount(), 2);
  assert.equal((await db.query('SELECT cutover_effects_completed_at FROM board_plan_snapshots')).rows[0].cutover_effects_completed_at, null);

  const first = invoke('2026-12-26T23:00:00Z', 'season_end');
  assert.equal(first.status, 86, first.error?.message ?? first.stderr + first.stdout);
  assert.equal((await db.query("SELECT id FROM seasons WHERE status='active'")).rows[0].id, former);
  assert.ok((await db.query('SELECT season_end_completed_at FROM season_cutover_readiness')).rows[0].season_end_completed_at);
  assert.equal(await boardCount(), 2);
  assert.ok((await db.query('SELECT cutover_effects_completed_at FROM board_plan_snapshots')).rows[0].cutover_effects_completed_at);

  const salaryStop = invoke('2026-12-27T00:00:00Z', 'start');
  assert.equal(salaryStop.status, 86, salaryStop.error?.message ?? salaryStop.stderr + salaryStop.stdout);
  assert.deepEqual((await db.query("SELECT amount::int AS salary FROM finance_transactions WHERE type='salary' AND season_id=$1", [next])).rows, [{ salary: -100 }]);

  for (const [phase, at] of [
    ['fatigue', '2026-12-27T00:35:00Z'],
    ['injury', '2026-12-27T01:10:00Z'],
    ['form', '2026-12-27T01:45:00Z'],
  ]) {
    const stopped = invoke(at, phase);
    assert.equal(stopped.status, 86, stopped.error?.message ?? stopped.stderr + stopped.stdout);
    assert.equal((await db.query("SELECT id FROM seasons WHERE status='active'")).rows[0].id, former);
    const receipts = (await db.query('SELECT fatigue_reset_at,injury_reset_at,form_reset_at FROM season_cutover_readiness')).rows[0];
    assert.ok(receipts[phase + '_reset_at']);
  }

  const carryStop = invoke('2026-12-27T02:20:00Z', 'carry');
  assert.equal(carryStop.status, 86, carryStop.error?.message ?? carryStop.stderr + carryStop.stdout);
  assert.deepEqual((await db.query("SELECT intensity FROM training_plans WHERE season_id=$1", [next])).rows, [{ intensity: 'rest' }]);
  assert.equal((await db.query("SELECT id FROM seasons WHERE status='active'")).rows[0].id, former);

  const publication = invoke('2026-12-27T03:00:00Z', 'published');
  assert.equal(publication.status, 86, publication.error?.message ?? publication.stderr + publication.stdout);
  assert.deepEqual((await db.query("SELECT id FROM seasons WHERE status='active'")).rows, [{ id: next }]);
  assert.equal((await db.query('SELECT finalization_completed_at FROM season_cutover_readiness')).rows[0].finalization_completed_at, null);

  const deliveryStop = invoke('2026-12-27T04:00:00Z', 'delivery');
  assert.equal(deliveryStop.status, 86, deliveryStop.error?.message ?? deliveryStop.stderr + deliveryStop.stdout);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM discord_webhook_outbox')).rows[0].n, 2);

  const resumed = invoke('2026-12-28T04:00:00Z', 'delivery_resume');
  assert.equal(resumed.status, 0, resumed.error?.message ?? resumed.stderr + resumed.stdout);
  assert.equal(JSON.parse(resumed.stdout.trim().split('\n').at(-1)).status, 'already_published');
  assert.ok((await db.query('SELECT finalization_completed_at FROM season_cutover_readiness')).rows[0].finalization_completed_at);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM season_end_claims')).rows[0].n, 1);
  assert.equal(await boardCount(), 2);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM finance_transactions WHERE type='sponsor' AND season_id=$1", [next])).rows[0].n, 1);

  const beforeReplay = await compareBusinessState(db);
  assert.deepEqual(beforeReplay, reference);
  const replay = invoke('2026-12-28T05:00:00Z', null, null);
  assert.equal(replay.status, 0, replay.error?.message ?? replay.stderr + replay.stdout);
  assert.equal(JSON.parse(replay.stdout.trim().split('\n').at(-1)).status, 'already_published');
  assert.deepEqual(await compareBusinessState(db), beforeReplay);
  await t.test('divisionsflytning: processtop mellem to move_cutover_team', async () => {
    const following = '00000000-0000-0000-0000-000000000008';
    const movementReference = new pg.Client({ ...config, database: 'cutover_reference' });
    await movementReference.connect();
    try {
      for (const target of [db, movementReference]) {
        await target.query("INSERT INTO seasons(id,number,status,start_date) VALUES ($1,8,'upcoming','2027-01-24')", [following]);
        await target.query("INSERT INTO league_divisions(id,tier,pool_index) VALUES (202,2,0)");
        for (const rank of [1, 2, 3]) {
          const id = '00000000-0000-0000-0000-00000000080' + rank;
          await target.query("INSERT INTO teams(id,division,league_division_id) VALUES ($1,2,202)", [id]);
          await target.query("INSERT INTO season_standings(season_id,team_id,division,league_division_id,rank_in_division) VALUES ($1,$2,2,202,$3)", [next,id,rank]);
        }
      }
      const state = async client => (await client.query("SELECT id,division,league_division_id FROM teams WHERE id::text LIKE '%00000000080_' ORDER BY id")).rows;
      const clean = invoke('2027-01-23T23:00:00Z', null, next, 'cutover_reference', following);
      assert.equal(clean.status, 0, clean.error?.message ?? clean.stderr + clean.stdout);
      const interrupted = invoke('2027-01-23T23:00:00Z', 'movement', next, config.database, following);
      assert.equal(interrupted.status, 86, interrupted.error?.message ?? interrupted.stderr + interrupted.stdout);
      assert.deepEqual((await state(db)).map(row => row.league_division_id), [101, 202, 202]);
      const retry = invoke('2027-01-24T00:00:00Z', null, next, config.database, following);
      assert.equal(retry.status, 0, retry.error?.message ?? retry.stderr + retry.stdout);
      assert.deepEqual((await state(db)).map(row => row.league_division_id), [101, 101, 202]);
      assert.deepEqual(await state(db), await state(movementReference));
    } finally {
      await movementReference.end();
    }
  });
  t.diagnostic(JSON.stringify(reference.hashes));
});
