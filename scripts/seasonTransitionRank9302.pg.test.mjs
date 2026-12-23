import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import pg from '../backend/node_modules/pg/lib/index.js';
import { prepareSeasonStartResets } from '../backend/lib/seasonCutoverPreparation9302.js';
import { POOL_TARGET_SIZE } from '../backend/lib/economyConstants.js';
import { rankPublicationSql } from './seasonTransitionRehearsal7325.mjs';
import { splitStatements } from './lint-migration-idempotency.mjs';

const binDir = process.env.CZ9302_PG_BIN;
const port = Number(process.env.CZ9302_PG_PORT);
const mainPath = process.env.CZ9302_MAIN_PATH;
const mainRevision = 'a375c6a23348e5329f358ef823ddd673bac4fcf1';
if (process.env.CZ9302_REQUIRE_NATIVE === '1') {
  assert.ok(binDir && mainPath, 'CI requires PostgreSQL 17 binaries and a separate main checkout');
}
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

async function openNativeFixture(t, { claimedRank = true } = {}) {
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
    `-p ${port} -c listen_addresses=127.0.0.1${process.platform === 'win32' ? '' : ' -c unix_socket_directories='}`, '-w', 'start']);
  await db.connect();
  const version = Number((await db.query('SHOW server_version_num')).rows[0].server_version_num);
  assert.equal(Math.floor(version / 10000), 17);
  await seedRankFixture(db, { claimedRank });
  return { db, config, connectSession, data };
}

async function seedRankFixture(db, { claimedRank = true } = {}) {
  await db.query('CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;');
  await db.query(source('scripts/fixtures/seasonTransition7325/schema.sql'));
  const rankSource = source('database/2026-07-17-global-rank.sql');
  const rankEnd = 'GRANT EXECUTE ON FUNCTION public.apply_global_rank_season_rollover(uuid) TO service_role;';
  const rankEndIndex = rankSource.indexOf(rankEnd);
  assert.ok(rankEndIndex > 0);
  await db.query(rankSource.slice(0, rankEndIndex + rankEnd.length));
  await db.query(rankPublicationSql(source('database/2026-10-06-5692-ranking-refresh-events.sql')));
  if (claimedRank) {
    const migration = readFileSync(proposal, 'utf8');
    await db.query(migration);
    await db.query(migration);
  }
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
    await seedRankFixture(db, { claimedRank: false });
    fixture = { db };
  } else {
    fixture = await openNativeFixture(t, { claimedRank: false });
  }
  const { db, config, data: dataDir } = fixture;
  await db.query(`
    ALTER TABLE seasons ALTER COLUMN start_date TYPE date, ALTER COLUMN end_date TYPE date;
    ALTER TABLE seasons ADD COLUMN race_days_completed integer DEFAULT 0;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
      AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role',true), ''),current_setting('role')) $$;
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
    ALTER TABLE riders ADD COLUMN salary bigint, ADD COLUMN base_value integer, ADD COLUMN uci_points integer, ADD COLUMN nationality_code text,
      ADD COLUMN popularity integer, ADD COLUMN reputation integer, ADD COLUMN stat_fl int, ADD COLUMN stat_bj int,
      ADD COLUMN stat_kb int, ADD COLUMN stat_bk int, ADD COLUMN stat_tt int, ADD COLUMN stat_bro int,
      ADD COLUMN stat_sp int, ADD COLUMN stat_acc int, ADD COLUMN stat_udh int, ADD COLUMN stat_mod int,
      ADD COLUMN stat_res int, ADD COLUMN stat_ftr int;
    CREATE TABLE rider_derived_abilities (rider_id uuid PRIMARY KEY, climbing int, time_trial int, flat int, tempo int,
      sprint int, acceleration int, punch int, endurance int, recovery int, durability int, descending int,
      cobblestone int, positioning int, aggression int, tactics int, ability_caps jsonb);
    CREATE TABLE rider_development_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid, season_id uuid,
      season_number integer, age integer, abilities jsonb, base_value integer, retired_this_season boolean,
      UNIQUE(rider_id, season_id));
    CREATE TABLE rider_derived_ability_history (rider_id uuid, snapshot_date date, source text, season_number integer,
      abilities jsonb, PRIMARY KEY(rider_id, snapshot_date, source));
    CREATE TABLE sale_escrows (id uuid, status text);
    CREATE TABLE pending_race_results (id uuid, race_id uuid, status text);
    CREATE TABLE pending_rider_releases (id uuid, rider_id uuid, team_id uuid, race_id uuid, fee bigint, ordered_by uuid, status text);
    CREATE TABLE auctions (id uuid, status text);
    CREATE TABLE training_rider_ticks (season_id uuid, rider_id uuid, tick_date date);
    CREATE TABLE rider_condition (rider_id uuid PRIMARY KEY, updated_at timestamptz,
      form smallint, fatigue smallint, injured_until date, injury_cause text,
      injury_end_game_day integer, injury_season_id uuid, injury_race_days_left integer);
    CREATE TABLE loans (id uuid, team_id uuid, amount_remaining bigint, status text, loan_type text, season_id uuid, last_interest_season_id uuid);
    ALTER TABLE races ADD COLUMN race_type text;
    ALTER TABLE board_consequences ADD COLUMN expires_at_season_id uuid, ADD COLUMN resolved_at timestamptz,
      ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE board_mandates (id uuid, team_id uuid, season_number integer, status text, updated_at timestamptz);
    CREATE TABLE team_board_members (id uuid, team_id uuid, archetype_key text, is_chairman boolean);
    CREATE TABLE academy_graduation (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid,
      rider_id uuid REFERENCES riders(id), season_id uuid, status text, deadline timestamptz,
      created_at timestamptz DEFAULT now(), resolved_at timestamptz, from_squad text, to_squad text,
      automatic boolean NOT NULL DEFAULT false, UNIQUE (rider_id, season_id));
    CREATE TABLE academy_season_intake_runs (
      team_id uuid, season_id uuid, PRIMARY KEY (team_id, season_id)
    );
    CREATE TABLE discord_webhook_outbox (id uuid DEFAULT gen_random_uuid(), webhook_url text,
      payload jsonb, attempts integer, next_attempt_at timestamptz);
    ALTER TABLE league_divisions ADD COLUMN pool_index integer DEFAULT 0, ADD COLUMN retired_at timestamptz,
      ADD COLUMN label text, ADD COLUMN overflow_season_id uuid;
    CREATE TABLE notifications (id uuid DEFAULT gen_random_uuid(), user_id uuid, type text, title text,
      message text, related_id uuid, metadata jsonb, created_at timestamptz DEFAULT now());
    INSERT INTO app_config(key,value) VALUES
      ('season_end_skip_division_movement','"off"'),('season_fatigue_reset_enabled','"on"'),
      ('season_injury_reset_mode','"clear"'),('season_form_reset_mode','"baseline"'),
      ('wage_deduction_mode','"season_upfront"'),
      ('season_transition_planned_at','"2026-12-26T14:30:00.000Z"');
    INSERT INTO riders(id) VALUES ('00000000-0000-0000-0000-000000000900');
    INSERT INTO rider_condition VALUES
      ('00000000-0000-0000-0000-000000000900','2026-12-26T14:00:00Z',18,72,'2027-01-03','stroke',6,NULL,4);
    INSERT INTO seasons(id,number,status,start_date,end_date) VALUES
      ('${former}',6,'active','2026-11-30',NULL),('${next}',7,'upcoming','2026-12-27',NULL);
    INSERT INTO teams(id,user_id,name,division,league_division_id) VALUES
      ('${team}',gen_random_uuid(),'Synthetic manager team',1,101);
    UPDATE riders SET team_id='${team}', salary=100, firstname='Sample', lastname='Rider',
      birthdate='1998-06-01', primary_type='climber', potentiale=70, contract_end_season=8
    WHERE id='00000000-0000-0000-0000-000000000900';
    INSERT INTO rider_derived_abilities(rider_id,climbing,flat) VALUES
      ('00000000-0000-0000-0000-000000000900',64,63);
    INSERT INTO training_date_work(team_id,season_id,tick_date,status) VALUES ('${team}','${former}','2026-12-26','complete');
    INSERT INTO league_divisions(id,tier,label) VALUES (101,1,'D1'), (202,2,'D2');
    -- D1 has two vacant seats. D2 has a full AI field and two managers who will
    -- take those seats. After promotion both pools are full without generating riders.
    INSERT INTO teams(id,name,division,league_division_id,is_ai)
      SELECT md5('D1 AI ' || d)::uuid, 'D1 AI ' || d, 1, 101, true
      FROM generate_series(1,${POOL_TARGET_SIZE - 3}) d
      UNION ALL
      SELECT md5('D2 AI ' || d)::uuid, 'D2 AI ' || d, 2, 202, true
      FROM generate_series(1,${POOL_TARGET_SIZE}) d;
    INSERT INTO teams(id,user_id,name,division,league_division_id)
      SELECT ('00000000-0000-0000-0000-00000000080' || d)::uuid, gen_random_uuid(), 'D2 manager ' || d, 2, 202
      FROM generate_series(1,2) d;
    INSERT INTO training_date_work(team_id,season_id,tick_date,status)
      SELECT id,'${former}','2026-12-26','complete' FROM teams WHERE division=2 AND NOT is_ai;
    INSERT INTO races VALUES ('00000000-0000-0000-0000-000000000230','${former}',101,1,'senior','completed');
    INSERT INTO race_stage_schedule VALUES ('00000000-0000-0000-0000-000000000230',1,134,'2026-12-26T14:00:00Z');
    INSERT INTO races VALUES ('00000000-0000-0000-0000-000000000232','${former}',202,1,'senior','completed');
    INSERT INTO race_stage_schedule VALUES ('00000000-0000-0000-0000-000000000232',1,134,'2026-12-26T14:00:00Z');
    INSERT INTO race_results(id,race_id,team_id,result_type,rank,points_earned,stage_number)
      VALUES (gen_random_uuid(),'00000000-0000-0000-0000-000000000230','${team}','stage',1,20,1),
             (gen_random_uuid(),'00000000-0000-0000-0000-000000000232','00000000-0000-0000-0000-000000000801','stage',1,20,1),
             (gen_random_uuid(),'00000000-0000-0000-0000-000000000232','00000000-0000-0000-0000-000000000802','stage',2,10,1);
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
  await db.query("INSERT INTO board_profiles(team_id,plan_type,negotiation_status,seasons_completed) VALUES ($1,'3yr','completed',1)", [team]);
  const { balanceRpcFrom } = await import('../backend/lib/__fixtures__/saleEscrow6181Schema.js');
  await db.query(balanceRpcFrom(source('database/2026-05-26-backend-message-codes.sql')));

  for (const migration of [
    'database/2026-06-08-training-l2-teaser.sql',
    'database/2026-08-18-2847-season-end-idempotency.sql',
    'database/2026-10-01-traen-nu-locks.sql',
    'database/2026-11-20-6110-rider-wear.sql',
  ]) await db.query(source(migration));

  await db.query(`
    INSERT INTO training_plans(team_id,rider_id,season_id,focus,intensity)
      VALUES ('${team}','00000000-0000-0000-0000-000000000900','${former}','climbing','rest');
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
  `);

  async function applyCutoverMigrations(client) {
    for (const migration of [
      '2026-12-08-9302-global-rank-rollover-claim.sql',
      '2026-12-08-9302-board-season-end.sql',
      '2026-12-08-9302-season-cutover.sql',
      '2026-12-08-9302-season-parking.sql',
      '2026-12-08-9302-season-resume.sql',
      '2026-12-08-9302-season-transition-delivery.sql',
      '2026-12-08-9302-youth-promotion.sql',
      '2026-12-08-9302-youth-season-intake.sql',
    ]) await client.query(source('database/' + migration));
    const indexes = splitStatements(source('database/2026-12-08-9302-season-transition-indexes.sql'));
    for (const { text } of indexes) await client.query(text);
    for (const { text } of indexes) await client.query(text);
    assert.deepEqual((await client.query(`
      SELECT count(*)::int AS valid FROM pg_index
      WHERE indexrelid IN ('public.seasons_one_active_cutover'::regclass, 'public.notifications_season_cutover_once'::regclass)
        AND indisvalid AND indisunique
    `)).rows, [{ valid: 2 }]);
  }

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
      const boundary = ['standings','season_end'].includes(options.stop)
        && mutation.table === 'rpc:record_season_cutover_progress' && mutation.rows.p_phase === options.stop;
      const published = options.stop === 'published' && mutation.table === 'rpc:publish_ready_season_cutover'
        && mutation.data?.status === 'published';
      const boardCommitted = options.stop === 'board' && mutation.table === 'rpc:commit_cutover_board_season_end'
        && mutation.data === 'applied';
      const reset = options.stop === mutation.rows?.p_phase
        && mutation.table === 'rpc:commit_season_cutover_reset' && mutation.data === 'applied';
      const delivery = options.stop === 'delivery' && mutation.table === 'rpc:enqueue_cutover_discord'
        && mutation.rows.p_event === 'season_started';
      if (boundary || published || boardCommitted || reset || delivery) process.exit(86);
    } });
    const now = new Date(options.at);
    const moduleUrl = name => options.mainModules ? options.mainModules + name : './backend/lib/' + name;
    const { advanceSeasonCutover, transitionToNextSeason } = await import(moduleUrl('seasonTransition.js'));
    let startState;
    function observeStart(start) {
      return async (...args) => {
        const { data, error } = await supabase.from('seasons').select('number').eq('status','active').single();
        if (error) throw new Error(error.message);
        const { count, error: rankError } = await supabase.from('global_rank_season_start_snapshot')
          .select('team_id', { count: 'exact', head: true }).eq('season_id', options.toSeasonId);
        if (rankError) throw new Error(rankError.message);
        startState = { activeSeason: data.number, rankSnapshotRows: count };
        return start(...args);
      };
    }

    if (options.mainModules) {
      if (advanceSeasonCutover) throw new Error('Legacy run must import the pre-cutover main module graph');
      const { ensureSeasonStandings } = await import(moduleUrl('seasonStandingsBootstrap.js'));
      const { processSeasonEnd, processSeasonStart, updateStandings } = await import(moduleUrl('economyEngine.js'));
      const { error } = await supabase.from('season_end_claims').insert({ season_id: options.fromSeasonId });
      if (error) throw new Error(error.message);
      await ensureSeasonStandings(supabase, options.fromSeasonId);
      await updateStandings(options.fromSeasonId, null, { supabase });
      // The old admin flow ends S6 before the separate S7 transition entry.
      const endNow = new Date('2026-12-26T22:00:00Z');
      await processSeasonEnd(options.fromSeasonId, { supabase, now: endNow });
      const { error: endError } = await supabase.from('seasons')
        .update({ status: 'completed', end_date: '2026-12-26' }).eq('id', options.fromSeasonId);
      if (endError) throw new Error(endError.message);
      const result = await transitionToNextSeason({
        supabase, fromSeasonId: options.fromSeasonId, transitionAt: now,
        deps: { processSeasonStart: observeStart(processSeasonStart) },
      });
      console.log(JSON.stringify({ ok: result.ok, errors: result.log?.filter(phase => phase.error), startState }));
    } else {
      await runCutover();
    }

    async function runCutover() {
      const deps = { cutoverClock: () => now };
      if (options.database === 'cutover_reference') {
        const { processSeasonStart } = await import('./backend/lib/economyEngine.js');
        deps.processSeasonStart = observeStart(processSeasonStart);
      }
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
        console.log(JSON.stringify({ ...result.cutover, startState }));
      } else {
        console.log(JSON.stringify(await advanceSeasonCutover({ supabase, fromSeasonId: options.fromSeasonId, now, clock: () => now })));
      }
    }
  `;
  if (embedded) {
    await applyCutoverMigrations(db);
    await db.query("SELECT set_config('request.jwt.claim.role','service_role',false)");
    const { nativeClient, installNoNetworkBoundary } = await import('./seasonTransitionRehearsal7325.mjs');
    await installNoNetworkBoundary();
    const supabase = nativeClient(async sql => {
      const result = await db.query(sql);
      const row = result.rows[0];
      if (!row) return '';
      return JSON.stringify(Object.values(row)[0]);
    });
    const { advanceSeasonCutover } = await import('../backend/lib/seasonTransition.js');
    const early = new Date('2026-12-26T15:59:00Z');
    const held = await advanceSeasonCutover({ supabase, fromSeasonId: former, now: early, clock: () => early });
    assert.equal(held.code, 'season_cutover_not_due');
    await db.query("INSERT INTO auctions(id,status) VALUES ('00000000-0000-0000-0000-000000000901','active')");
    const start = new Date('2026-12-26T16:00:00Z');
    const waiting = await advanceSeasonCutover({ supabase, fromSeasonId: former, now: start, clock: () => start });
    assert.deepEqual([waiting.status, waiting.code, waiting.blockers], ['waiting', 'season_end_incomplete', ['auctions']]);
    assert.match(waiting.detail, /1/);
    assert.equal((await db.query('SELECT 1 FROM season_cutover_readiness')).rows.length, 0);
    await db.query('DELETE FROM auctions');
    const now = new Date('2026-12-27T01:00:00Z');
    const result = await advanceSeasonCutover({ supabase, fromSeasonId: former, now, clock: () => now });
    assert.equal(result.status, 'published');
    return;
  }
  const psql = join(binDir, 'psql' + (process.platform === 'win32' ? '.exe' : ''));
  const invoke = (at, stop = null, fromSeasonId = former, database = config.database, mainModules = null) => spawnSync(process.execPath, ['--input-type=module','-e',worker,
    JSON.stringify({ at, stop, dataDir, port: config.port, psql, fromSeasonId, toSeasonId: next, database, mainModules }),
  ], { encoding: 'utf8', timeout: 150_000, windowsHide: true });
  const admin = new pg.Client({ ...config, database: 'template1' });
  await admin.connect();
  const pgDump = join(binDir, 'pg_dump' + (process.platform === 'win32' ? '.exe' : ''));
  const dump = spawnSync(pgDump, ['-h', '127.0.0.1', '-p', String(config.port), '-U', 'postgres',
    '-d', config.database, '--inserts', '--no-owner'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  try {
    assert.equal(dump.status, 0, dump.error?.message ?? dump.stderr);
    await admin.query('CREATE DATABASE cutover_reference');
    await admin.query('CREATE DATABASE cutover_overflow_retry');
    if (mainPath) await admin.query('CREATE DATABASE cutover_main');
  } finally {
    await admin.end();
  }
  await applyCutoverMigrations(db);
  await db.query("UPDATE training_plans SET focus='endurance', intensity='medium' WHERE season_id=$1", [former]);
  const compareBusinessState = async (client, { legacy = false } = {}) => ({
    ...await snapshot(client),
    statuses: (await client.query('SELECT number,status,start_date::text,end_date::text FROM seasons ORDER BY number')).rows,
    board: (await client.query('SELECT seasons_completed,satisfaction,cumulative_stage_wins,cumulative_gc_wins FROM board_profiles ORDER BY team_id')).rows,
    ledger: (await client.query('SELECT team_id, season_id, type, amount, idempotency_key FROM finance_transactions ORDER BY team_id, season_id, type, amount, idempotency_key')).rows,
    riders: (await client.query('SELECT id, team_id, salary, is_retired, contract_end_season FROM riders ORDER BY id')).rows,
    abilities: (await client.query('SELECT * FROM rider_derived_abilities ORDER BY rider_id')).rows,
    development: (await client.query('SELECT rider_id, season_id, age, abilities, retired_this_season FROM rider_development_log ORDER BY rider_id, season_id')).rows,
    plans: (await client.query('SELECT team_id, rider_id, season_id, focus, intensity FROM training_plans ORDER BY team_id, rider_id, season_id')).rows,
    delivery: legacy ? [] : (await client.query('SELECT user_id, type, season_cutover_key FROM notifications WHERE season_cutover_key IS NOT NULL ORDER BY user_id, type, season_cutover_key')).rows,
    discord: (await client.query("SELECT payload #- '{embeds,0,timestamp}' AS stable_payload FROM discord_webhook_outbox ORDER BY 1")).rows,
    condition: (await client.query('SELECT rider_id,form,fatigue,injured_until,injury_cause,injury_end_game_day,injury_season_id,injury_race_days_left FROM rider_condition ORDER BY rider_id')).rows,
    pools: (await client.query('SELECT id, division, league_division_id FROM teams ORDER BY id')).rows,
    balances: (await client.query('SELECT id, balance, sponsor_income FROM teams ORDER BY id')).rows,
    standings: (await client.query('SELECT team_id, division, league_division_id, rank_in_division, total_points FROM season_standings WHERE season_id=$1 ORDER BY team_id', [former])).rows,
    claims: (await client.query('SELECT season_id FROM season_end_claims ORDER BY season_id')).rows,
  });
  async function loadCommonFixture(client) {
    // pg_dump 17 emits psql restriction commands outside the SQL payload.
    await client.query(dump.stdout.split('\n').filter(line => !line.startsWith('\\')).join('\n'));
    await client.query('RESET search_path');
  }
  const referenceDb = new pg.Client({ ...config, database: 'cutover_reference' });
  await referenceDb.connect();
  let reference;
  try {
    await loadCommonFixture(referenceDb);
    await applyCutoverMigrations(referenceDb);
    const uninterrupted = invoke('2026-12-27T01:00:00Z', null, former, 'cutover_reference');
    assert.equal(uninterrupted.status, 0, uninterrupted.error?.message ?? uninterrupted.stderr + uninterrupted.stdout);
    const clean = JSON.parse(uninterrupted.stdout.trim().split('\n').at(-1));
    assert.equal(clean.status, 'published');
    assert.deepEqual(clean.startState, { activeSeason: 6, rankSnapshotRows: 0 });
    reference = await compareBusinessState(referenceDb);
  } finally {
    await referenceDb.end();
  }
  await t.test('Uninterrupted S6→S7 versus the pre-cutover main chain', { skip: !mainPath && 'Set CZ9302_MAIN_PATH' }, async t => {
    const legacy = new pg.Client({ ...config, database: 'cutover_main' });
    await legacy.connect();
    try {
      await loadCommonFixture(legacy);
      const revision = spawnSync('git', ['-C', mainPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
      assert.equal(revision.status, 0, revision.stderr);
      assert.equal(revision.stdout.trim(), mainRevision, 'Use the pinned origin/main revision');
      const dirty = spawnSync('git', ['-C', mainPath, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
      assert.equal(dirty.status, 0, dirty.stderr);
      assert.equal(dirty.stdout.trim(), '', 'The main reference checkout must be clean');
      t.diagnostic('main SHA: ' + mainRevision);
      const run = invoke('2026-12-27T01:00:00Z', null, former, 'cutover_main',
        pathToFileURL(join(mainPath, 'backend', 'lib') + '/').href);
      assert.equal(run.status, 0, run.error?.message ?? run.stderr + run.stdout);
      const outcome = JSON.parse(run.stdout.trim().split('\n').at(-1));
      assert.equal(outcome.ok, true);
      assert.deepEqual(outcome.errors, []);
      assert.deepEqual((await legacy.query("SELECT value FROM app_config WHERE key='season_injury_reset_applied_season'")).rows,
        [{ value: next }]);
      assert.equal(outcome.startState.activeSeason, 7);
      assert.ok(outcome.startState.rankSnapshotRows > 0, 'main must have rolled rankings before the start phase');
      const baseline = await compareBusinessState(legacy, { legacy: true });
      for (const key of ['rows', 'board', 'ledger', 'riders', 'abilities', 'development', 'condition', 'pools', 'balances', 'standings', 'claims']) {
        assert.deepEqual(reference[key], baseline[key], key);
      }
      assert.equal(baseline.development.length, 1, 'The fixture must exercise the production progression RPC');
      assert.deepEqual(baseline.statuses.map(({ number, status, start_date }) => [number, status, start_date]),
        [[6, 'completed', '2026-11-30'], [7, 'active', '2026-12-27']]);
      assert.deepEqual(reference.statuses, baseline.statuses);
      assert.equal(baseline.statuses[0].end_date, '2026-12-26');
      assert.equal(baseline.plans.length, 1);
      const initialRest = baseline.plans[0];
      assert.equal(initialRest.season_id, former);
      assert.equal(initialRest.intensity, 'rest');
      assert.deepEqual(reference.plans, [initialRest, { ...initialRest, season_id: next }]);
      t.diagnostic(JSON.stringify({ main: { start: outcome.startState, statuses: baseline.statuses, plans: baseline.plans },
        candidate: { statuses: reference.statuses, plans: reference.plans }, equal: reference.hashes }));
    } finally {
      await legacy.end();
    }
  });
  t.diagnostic('PostgreSQL ' + (await db.query('SHOW server_version')).rows[0].server_version);

  const boardCount = async () => (await db.query("SELECT seasons_completed FROM board_profiles WHERE plan_type='3yr'")).rows[0].seasons_completed;
  // #9435: stored time is 15:30, the gate opens at 17:00, and an open auction makes it wait.
  const early = invoke('2026-12-26T15:59:00Z');
  assert.equal(early.status, 0, early.error?.message ?? early.stderr + early.stdout);
  assert.equal(JSON.parse(early.stdout.trim().split('\n').at(-1)).code, 'season_cutover_not_due');
  await db.query("INSERT INTO auctions(id,status) VALUES ('00000000-0000-0000-0000-000000000901','active')");
  const held = invoke('2026-12-26T16:00:00Z');
  assert.equal(held.status, 0, held.error?.message ?? held.stderr + held.stdout);
  const heldResult = JSON.parse(held.stdout.trim().split('\n').at(-1));
  assert.deepEqual([heldResult.status, heldResult.code, heldResult.blockers], ['waiting', 'season_end_incomplete', ['auctions']]);
  assert.equal((await db.query('SELECT 1 FROM season_cutover_readiness')).rows.length, 0);
  await db.query('DELETE FROM auctions');
  const auditError = invoke('2026-12-26T22:00:00Z', 'audit');
  assert.equal(auditError.status, 1, auditError.error?.message ?? auditError.stderr + auditError.stdout);
  assert.match(auditError.stderr, /injected cutover audit failure/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM season_end_claims')).rows[0].n, 0);
  assert.equal(await boardCount(), 1);
  const partialBoard = invoke('2026-12-26T22:00:00Z', 'board');
  assert.equal(partialBoard.status, 86, partialBoard.error?.message ?? partialBoard.stderr + partialBoard.stdout);
  assert.equal(await boardCount(), 2);
  assert.equal((await db.query('SELECT cutover_effects_completed_at FROM board_plan_snapshots')).rows[0].cutover_effects_completed_at, null);

  const promotedTeams = async () => (await db.query(
    'SELECT league_division_id FROM teams WHERE id::text LIKE $1 ORDER BY id',
    ['00000000-0000-0000-0000-00000000080_'],
  )).rows.map(row => row.league_division_id);
  await t.test('S6→S7: processSeasonEnd stops between two committed move_cutover_team calls', async () => {
    const stopped = invoke('2026-12-26T22:35:00Z', 'movement');
    assert.equal(stopped.status, 86, stopped.error?.message ?? stopped.stderr + stopped.stdout);
    assert.deepEqual(await promotedTeams(), [101, 202]);
    assert.deepEqual((await db.query('SELECT movement_completed_at, season_end_completed_at FROM season_cutover_readiness')).rows,
      [{ movement_completed_at: null, season_end_completed_at: null }]);
  });

  const first = invoke('2026-12-26T23:10:00Z', 'season_end');
  assert.equal(first.status, 86, first.error?.message ?? first.stderr + first.stdout);
  assert.deepEqual(await promotedTeams(), [101, 101]);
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
  await t.test('S7 publication rolls back its plan copy and retries with the latest S6 selection', async () => {
    const targetPlans = () => db.query('SELECT focus, intensity FROM training_plans WHERE season_id=$1', [next]);
    assert.deepEqual((await targetPlans()).rows, [], 'preparation must leave the target plan open');
    assert.equal((await db.query("SELECT id FROM seasons WHERE status='active'")).rows[0].id, former);
    // The publication function copies plans before it activates S7.
    await db.query("ALTER TABLE seasons ADD CONSTRAINT fixture_fail_after_plan_copy CHECK (number <> 7 OR status <> 'active')");
    try {
      const failed = invoke('2026-12-27T02:55:00Z');
      assert.equal(failed.status, 1, failed.error?.message ?? failed.stderr + failed.stdout);
      assert.match(failed.stderr, /fixture_fail_after_plan_copy/);
      assert.deepEqual((await targetPlans()).rows, [], 'copy must roll back with failed activation');
      const { rows } = await db.query('SELECT opened_at, plans_carried_at FROM season_cutover_readiness');
      assert.deepEqual(rows, [{ opened_at: null, plans_carried_at: null }]);
      const { rows: active } = await db.query("SELECT id FROM seasons WHERE status='active'");
      assert.deepEqual(active, [{ id: former }]);
      // Same active-season write performed by POST /training/:riderId while S6 is active.
      await db.query(
        `INSERT INTO training_plans(team_id,rider_id,season_id,focus,intensity)
         VALUES ($1,'00000000-0000-0000-0000-000000000900',$2,'climbing','rest')
         ON CONFLICT (team_id,rider_id,season_id)
         DO UPDATE SET focus=excluded.focus,intensity=excluded.intensity`,
        [team, active[0].id],
      );
    } finally {
      await db.query('ALTER TABLE seasons DROP CONSTRAINT fixture_fail_after_plan_copy');
    }
  });

  const publication = invoke('2026-12-27T03:00:00Z', 'published');
  assert.equal(publication.status, 86, publication.error?.message ?? publication.stderr + publication.stdout);
  assert.deepEqual((await db.query("SELECT id FROM seasons WHERE status='active'")).rows, [{ id: next }]);
  assert.deepEqual((await db.query('SELECT focus, intensity FROM training_plans WHERE season_id=$1', [next])).rows,
    [{ focus: 'climbing', intensity: 'rest' }]);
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
  assert.equal((await db.query("SELECT count(*)::int AS n FROM finance_transactions WHERE type='sponsor' AND season_id=$1", [next])).rows[0].n, 3);

  const beforeReplay = await compareBusinessState(db);
  assert.deepEqual(beforeReplay, reference);
  const replay = invoke('2026-12-28T05:00:00Z', null, null);
  assert.equal(replay.status, 0, replay.error?.message ?? replay.stderr + replay.stdout);
  assert.equal(JSON.parse(replay.stdout.trim().split('\n').at(-1)).status, 'already_published');
  assert.deepEqual(await compareBusinessState(db), beforeReplay);
  await t.test('S6 retries an already consolidated overflow before its movement receipt', async () => {
    const database = 'cutover_overflow_retry';
    const overflow = new pg.Client({ ...config, database });
    await overflow.connect();
    try {
      await loadCommonFixture(overflow);
      await applyCutoverMigrations(overflow);
      const frozen = invoke('2026-12-26T22:00:00Z', 'standings', former, database);
      assert.equal(frozen.status, 86, frozen.error?.message ?? frozen.stderr + frozen.stdout);
      // The #9307 RPC commits these membership and retirement changes together.
      // Seed that persisted boundary while leaving #9302's movement receipt unset.
      await overflow.query(`
        INSERT INTO app_config(key,value) VALUES ('smart_signup_placement_enabled','"on"');
        INSERT INTO league_divisions(id,tier,pool_index,label) VALUES (102,1,1,'D1 alternate');
        INSERT INTO league_divisions(id,tier,pool_index,label,overflow_season_id,retired_at)
          VALUES (203,2,1,'Retired overflow','${former}','2026-12-26T22:15:00Z');
        INSERT INTO teams(id,name,division,league_division_id,is_ai)
          SELECT md5('D1 alternate AI ' || d)::uuid, 'D1 alternate AI ' || d, 1, 102, true
          FROM generate_series(1,${POOL_TARGET_SIZE - 1}) d;
        INSERT INTO teams(id,name,division,league_division_id,is_ai)
          VALUES (md5('D1 additional AI')::uuid, 'D1 additional AI', 1, 101, true);
        UPDATE teams SET division=1, league_division_id=102 WHERE id='00000000-0000-0000-0000-000000000801';
        UPDATE teams SET division=1, league_division_id=101 WHERE id='00000000-0000-0000-0000-000000000802';
      `);
      const resumed = invoke('2026-12-26T23:00:00Z', 'season_end', former, database);
      assert.equal(resumed.status, 86, resumed.error?.message ?? resumed.stderr + resumed.stdout);
      assert.deepEqual((await overflow.query("SELECT league_division_id FROM teams WHERE id::text LIKE '%00000000080_' ORDER BY id")).rows,
        [{ league_division_id: 102 }, { league_division_id: 101 }]);
      const { rows } = await overflow.query('SELECT movement_completed_at, season_end_completed_at FROM season_cutover_readiness');
      assert.ok(rows[0].movement_completed_at && rows[0].season_end_completed_at);
    } finally {
      await overflow.end();
    }
  });
  t.diagnostic(JSON.stringify(reference.hashes));
});
