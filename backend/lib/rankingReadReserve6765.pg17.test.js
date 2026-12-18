import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import {
  resolveRankingReadSource, rankingTableFor, readDashboardTopRiders7664, resolveRankingBatchSource6765,
  __durableFallbackWriteForTests, __resetRankingReadCacheForTests, SHADOW_FALLBACK_WINDOW_MS,
} from './rankingRead7664.js';

const bin = process.env.RANKING_RESERVE_PG_BIN;
const port = process.env.RANKING_RESERVE_PG_PORT ?? '56675';
const read = name => readFileSync(new URL('../../database/' + name, import.meta.url), 'utf8');
const at = '2040-01-01T10:00:00Z';
const legacyViews = ['rider_rankings_mv', 'team_standings_ext_mv', 'team_race_points_mv', 'youth_rider_rankings_mv'];

const upgrade = '2026-12-08-6765-ranking-write-side-readiness.sql';

async function initialize(sql) {
  await sql(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE app_config(key text PRIMARY KEY, value jsonb);
    CREATE TABLE races(id uuid PRIMARY KEY, season_id uuid, squad text, race_type text, name text);
    CREATE TABLE riders(id uuid PRIMARY KEY, team_id uuid);
    CREATE TABLE race_results(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      race_id uuid REFERENCES races(id) ON DELETE CASCADE, rider_id uuid REFERENCES riders(id) ON DELETE SET NULL,
      team_id uuid, points_earned int, prize_money bigint, rank int, result_type text);
    CREATE TABLE ranking_refresh_work_state(matview_group text PRIMARY KEY, lease_token uuid,
      leased_version bigint, lease_expires_at timestamptz, requested_version bigint, completed_version bigint);
    INSERT INTO ranking_refresh_work_state VALUES ('ranking',NULL,NULL,NULL,0,0);
    CREATE FUNCTION fid(int) RETURNS uuid LANGUAGE SQL IMMUTABLE AS 'SELECT md5($1::text)::uuid';
    INSERT INTO races VALUES (fid(1),fid(10),'senior','single','fixture'),(fid(2),fid(10),'junior','single','fixture junior');
    INSERT INTO riders VALUES (fid(21),fid(31)),(fid(22),fid(32));
    INSERT INTO race_results(race_id,rider_id,points_earned,prize_money,rank,result_type) VALUES
      (fid(1),fid(21),10,100,1,'stage'),(fid(2),fid(22),8,80,1,'stage');
  `);
  const senior = read('2026-09-25-5535-senior-only-result-aggregates.sql');
  const youth = read('2026-09-25-4620-youth-rider-rankings-mv.sql');
  const keys = ['season_id,rider_id', 'season_id,team_id', 'season_id,team_id,race_id', 'season_id,squad,rider_id'];
  for (const [i, view] of legacyViews.entries()) {
    const file = view.startsWith('youth') ? youth : senior;
    const def = file.match(new RegExp('CREATE MATERIALIZED VIEW (?:IF NOT EXISTS )?public\\.' + view + ' AS\\s*([\\s\\S]*?);'))[1];
    await sql('CREATE MATERIALIZED VIEW public.' + view + ' AS ' + def + '; CREATE UNIQUE INDEX ' + view + '_test ON ' + view + '(' + keys[i] + ');');
  }
  for (const migration of [
    '2026-10-19-6765-incremental-rankings-shadow.sql',
    '2026-10-23-6765-ranking-shadow-contrib-transfers.sql',
    '2026-10-31-6765-ranking-shadow-codex-p1-p2.sql',
    '2026-11-13-7664-ranking-shadow-read-ready.sql',
    '2026-12-07-9262-ranking-shadow-guard.sql',
  ]) await sql(read(migration));
  await sql(`INSERT INTO app_config(key,value) VALUES ('ranking_shadow_decoupled_6765','"on"')
    ON CONFLICT (key) DO UPDATE SET value=excluded.value;
    UPDATE app_config SET value='"on"' WHERE key='ranking_shadow_enabled';`);
}

const readySql = 'BEGIN READ ONLY; SET LOCAL ROLE service_role; SELECT public.get_ranking_shadow_read_ready(); COMMIT;';

async function checkPublication(sql, t) {
  await sql(read(upgrade));
  await sql(read(upgrade));
  const ready = async () => JSON.parse(await sql(readySql));
  assert.equal((await ready()).ready, false);
  assert.equal(await sql("SELECT has_function_privilege('service_role','public.apply_ranking_deltas_unpublished_6765(integer,uuid,bigint,boolean)','EXECUTE')::text;"), 'false');
  assert.equal(await sql("SELECT has_function_privilege('anon','public.get_ranking_shadow_read_ready()','EXECUTE')::text;"), 'false');

  const counts = { legacy: 0, shadow: 0, batches: 0 };
  const apply = async size => {
    const result = JSON.parse(await sql('SET ROLE service_role; SELECT public.apply_ranking_deltas(' + size + '); RESET ROLE;'));
    counts.batches++;
    return result;
  };
  // Both engines run actual SQL. This adapter exercises the production source
  // selector without requiring a PostgREST server in the test fixture.
  function client(readAt) {
    return {
      from(table) {
        assert.equal(table, 'app_config');
        return { select: () => ({ eq: (_column, key) => ({ maybeSingle: async () => {
          assert.match(key, /^ranking_shadow_(enabled|decoupled_6765)$/);
          const value = await sql("SELECT value::text FROM app_config WHERE key='" + key + "';");
          return { data: { value: JSON.parse(value) }, error: null };
        } }) }) };
      },
      async rpc(name) {
        assert.match(name, /^get_ranking_shadow_(read_ready|metrics)$/);
        const query = name.endsWith('metrics') ? name + "('" + readAt + "'::timestamptz)" : name + '()';
        return { data: JSON.parse(await sql('BEGIN READ ONLY; SET LOCAL ROLE service_role; SELECT public.' + query + '; COMMIT;')), error: null };
      },
    };
  }
  const source = (now = at) => resolveRankingReadSource(client(now), { now: () => Date.parse(now), captureExceptionFn: error => { throw error; } });
  const points = async choice => {
    const view = rankingTableFor('rider_rankings_mv', choice.source);
    const value = await sql('SELECT points FROM public.' + view + ' WHERE rider_id=fid(21);');
    counts[choice.source]++;
    return value;
  };
  assert.equal(await points(await source()), '10');
  const rebuildStart = performance.now();
  assert.ok((await apply(1)).pending);
  assert.equal((await ready()).ready, false);
  assert.equal(await points(await source()), '10');
  let drained = false;
  for (let i = 0; i < 12; i++) {
    if (!(await apply(1)).pending) { drained = true; break; }
  }
  assert.ok(drained);
  const rebuildMs = performance.now() - rebuildStart;
  assert.equal((await ready()).ready, true);
  assert.equal(await sql('SELECT (ready_at IS NOT NULL)::text FROM ranking_shadow_rebuild_state;'), 'true');
  assert.deepEqual(await source(), { source: 'shadow', currentAsOf: new Date(at).toISOString() });

  // Refresh only the independent reserve, leaving a committed correction pending in the shadow.
  const enqueuedAt = '2040-01-01T09:59:01Z';
  await sql("UPDATE race_results SET points_earned=12 WHERE rider_id=fid(21); UPDATE ranking_dirty_log SET enqueued_at='" + enqueuedAt + "'; REFRESH MATERIALIZED VIEW CONCURRENTLY rider_rankings_mv;");
  const fresh = await source();
  assert.equal(fresh.source, 'shadow');
  assert.equal(fresh.currentAsOf, new Date(enqueuedAt).toISOString());
  assert.equal(await points(fresh), '10');
  const stale = await source('2040-01-01T10:30:00Z');
  assert.deepEqual(stale, { source: 'legacy', currentAsOf: null });
  assert.equal(await points(stale), '12');
  await apply(200);
  assert.equal(await points(await source()), '12');
  assert.equal(await sql(`SELECT count(*) FROM (
    (SELECT * FROM ranking_rider_season EXCEPT ALL SELECT * FROM rider_rankings_mv)
    UNION ALL (SELECT * FROM rider_rankings_mv EXCEPT ALL SELECT * FROM ranking_rider_season)
  ) AS difference;`), '0');
  t.diagnostic(JSON.stringify({
    fixtureRebuildMs: Math.round(rebuildMs),
    fixtureQueueAgeSeconds: (Date.parse(at) - Date.parse(fresh.currentAsOf)) / 1000,
    legacyReads: counts.legacy,
    shadowReads: counts.shadow,
    appliedBatches: counts.batches,
  }));
}

// ── #6765 PR 1: reservens vagt mod rigtig SQL ──────────────────────────────
// Fable-dommens punkt 7 (lokal del): fremtvunget rebuild, fejlet refresh og
// skygge-laesefejl, med nul EXCEPT ALL-forskelle mellem skygge og reserve, naar
// begge er kvitteret. Kildevalget er produktionskoden; adapteren oversaetter
// kun klientkaldene til SQL som service_role (ingen PostgREST i fixturen).
const reserveMigration = '2026-12-15-6765-ranking-reserve-guard.sql';
const guardKey = 'ranking_reserve_guard_6765';
const pairs = [
  ['rider_rankings_mv', 'ranking_rider_season'],
  ['youth_rider_rankings_mv', 'ranking_youth_rider_season'],
  ['team_standings_ext_mv', 'ranking_team_season_ext'],
  ['team_race_points_mv', 'ranking_team_race_points'],
];
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
const shifted = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
// Databasens ur for laesefejl-holdets loft (AGENTS regel 16): testene saetter
// det eksplicit pr. transaktion; prod bruger clock_timestamp().
const dbClockKey = 'cz.ranking_reserve_db_clock_6765';
const withDbClock = dbClock => (dbClock ? 'SET LOCAL ' + dbClockKey + '=' + literal(dbClock) + '; ' : '');

function serviceClient(sql, readAt, { dbClock = null } = {}) {
  const run = async query => {
    try {
      const text = await sql('BEGIN; ' + withDbClock(dbClock) + 'SET LOCAL ROLE service_role; ' + query + ' COMMIT;');
      return { data: text === '' ? null : JSON.parse(text), error: null };
    } catch (error) {
      await sql('ROLLBACK;');
      return { data: null, error: { message: String(error.stderr || error.message) } };
    }
  };
  return {
    from(table) {
      if (table === 'app_config') {
        return { select: () => ({ eq: (_column, key) => ({ maybeSingle: async () => {
          const value = await sql("SELECT coalesce((SELECT value::text FROM app_config WHERE key=" + literal(key) + "),'null');");
          return { data: value === 'null' ? null : { value: JSON.parse(value) }, error: null };
        } }) }) };
      }
      // Rangliste-laesninger: kolonnerne fra .select(), filtre ignoreres (fixturen er lille).
      const builder = {
        select: columns => { builder.columns = columns; return builder; },
        eq: () => builder, in: () => builder, order: () => builder, range: () => builder, limit: () => builder, abortSignal: () => builder,
        then: (resolve, reject) => run("SELECT coalesce(json_agg(t),'[]')::text FROM (SELECT " + builder.columns + ' FROM public.' + table + ') t;').then(resolve, reject),
      };
      return builder;
    },
    async rpc(name, args = {}) {
      if (name === 'get_ranking_shadow_metrics') return run('SELECT public.get_ranking_shadow_metrics(' + literal(readAt) + '::timestamptz)::text;');
      if (name === 'get_ranking_shadow_read_ready') return run('SELECT public.get_ranking_shadow_read_ready()::text;');
      if (name === 'get_ranking_reserve_state_6765') return run('SELECT public.get_ranking_reserve_state_6765(' + literal(args.p_now) + '::timestamptz)::text;');
      if (name === 'note_ranking_shadow_read_failure_6765') {
        return run('SELECT public.note_ranking_shadow_read_failure_6765(' + literal(args.p_path) + ',' + Number(args.p_hold_seconds) + ',' + literal(args.p_now) + '::timestamptz)::text;');
      }
      throw new Error('unexpected rpc ' + name);
    },
  };
}

async function checkReserveGuard(sql, t, { measure = false } = {}) {
  __resetRankingReadCacheForTests();
  // Fixturens koordinator-raekke faar de kolonner, prod har (database/schema-snapshot.json).
  await sql(`ALTER TABLE ranking_refresh_work_state ADD COLUMN IF NOT EXISTS dirty_since timestamptz,
    ADD COLUMN IF NOT EXISTS last_completed_at timestamptz;
    GRANT SELECT,INSERT,UPDATE ON TABLE ranking_refresh_work_state TO service_role; -- as 2026-10-06-5692`);
  await sql(read(reserveMigration));
  await sql(read(reserveMigration));
  assert.equal(await sql("SELECT value::text FROM app_config WHERE key='" + guardKey + "';"), '"off"', 'seeded off');
  for (const fn of ['public.get_ranking_reserve_state_6765(timestamptz)', 'public.note_ranking_shadow_read_failure_6765(text,integer,timestamptz)']) {
    assert.equal(await sql("SELECT has_function_privilege('anon','" + fn + "','EXECUTE')::text;"), 'false', fn);
    assert.equal(await sql("SELECT has_function_privilege('authenticated','" + fn + "','EXECUTE')::text;"), 'false', fn);
    assert.equal(await sql("SELECT has_function_privilege('service_role','" + fn + "','EXECUTE')::text;"), 'true', fn);
  }
  const setGuard = value => sql("UPDATE app_config SET value='\"" + value + "\"' WHERE key='" + guardKey + "';");
  const source = (readAt = at) => resolveRankingReadSource(serviceClient(sql, readAt), {
    now: () => Date.parse(readAt), captureExceptionFn: error => { throw error; },
  });
  const refreshViews = () => sql(pairs.map(([view]) => 'REFRESH MATERIALIZED VIEW CONCURRENTLY public.' + view + ';').join(' '));
  // The coordinator's own bookkeeping (5692 triggers are outside this fixture).
  const legacyDirty = since => sql("UPDATE ranking_refresh_work_state SET requested_version=requested_version+1, dirty_since=coalesce(dirty_since," + literal(since) + "::timestamptz) WHERE matview_group='ranking';");
  const legacyAcknowledged = async completedAt => {
    await refreshViews();
    await sql("UPDATE ranking_refresh_work_state SET completed_version=requested_version, dirty_since=NULL, last_completed_at=" + literal(completedAt) + "::timestamptz WHERE matview_group='ranking';");
  };
  const differences = async () => {
    const out = {};
    for (const [view, shadow] of pairs) {
      out[view] = Number(await sql(`SELECT count(*) FROM (
        (SELECT * FROM public.${shadow} EXCEPT ALL SELECT * FROM public.${view})
        UNION ALL (SELECT * FROM public.${view} EXCEPT ALL SELECT * FROM public.${shadow})) AS difference;`));
    }
    return out;
  };
  const noDifferences = Object.fromEntries(pairs.map(([view]) => [view, 0]));
  const drain = async () => {
    for (let i = 0; i < 40; i++) {
      if (!JSON.parse(await sql('SET ROLE service_role; SELECT public.apply_ranking_deltas(200); RESET ROLE;')).pending) return;
    }
    assert.fail('shadow queue did not drain');
  };
  const points = async (choice, rider = 21) => sql('SELECT points FROM public.' + rankingTableFor('rider_rankings_mv', choice.source) + ' WHERE rider_id=fid(' + rider + ');');

  // Slukket vagt: dagens kildevalg, ingen ny tabel laest.
  await drain();
  await legacyAcknowledged(at);
  assert.deepEqual(await source(), { source: 'shadow', currentAsOf: new Date(at).toISOString() });
  await setGuard('on');
  assert.deepEqual(await source(), { source: 'shadow', currentAsOf: new Date(at).toISOString() });
  assert.deepEqual(await differences(), noDifferences, 'baseline');

  // 1) Fremtvunget rebuild med en reserve, der har ventende aendringer.
  const twoHoursAgo = shifted(at, -2 * 3600_000);
  await sql('UPDATE race_results SET points_earned=14 WHERE rider_id=fid(21);');
  await legacyDirty(twoHoursAgo);
  await sql("INSERT INTO ranking_dirty_log(kind) VALUES ('rebuild');");
  const duringRebuild = await source();
  assert.deepEqual(duringRebuild, { source: 'legacy', currentAsOf: twoHoursAgo }, 'rebuild: the reserve carries its own time');
  assert.equal(await points(duringRebuild), '12', 'the reserve has not seen the change yet, and says so');
  await legacyAcknowledged(at);
  const acknowledged = await source();
  assert.deepEqual(acknowledged, { source: 'legacy', currentAsOf: new Date(at).toISOString() });
  assert.equal(await points(acknowledged), '14');
  const rebuildStarted = performance.now();
  await drain();
  const rebuildMs = performance.now() - rebuildStarted;
  assert.deepEqual(await source(), { source: 'shadow', currentAsOf: new Date(at).toISOString() });
  assert.deepEqual(await differences(), noDifferences, 'after rebuild');

  // 2) Fejlet refresh mens skyggen halter: reserven er ikke kvitteret, saa den
  //    vaelges ikke; skyggen serveres med sit eget (aeldre) tidsstempel.
  const lagStart = shifted(at, -31 * 60_000);
  await sql('UPDATE race_results SET points_earned=16 WHERE rider_id=fid(21); UPDATE race_results SET points_earned=9 WHERE rider_id=fid(22);');
  await sql("UPDATE ranking_dirty_log SET enqueued_at=" + literal(lagStart) + "::timestamptz;");
  await legacyDirty(lagStart); // the refresh RPC failed: nothing acknowledged
  const lagging = await source();
  assert.deepEqual(lagging, { source: 'shadow', currentAsOf: lagStart });
  assert.equal(await points(lagging), '14');
  await setGuard('off');
  assert.deepEqual(await source(), { source: 'legacy', currentAsOf: null }, 'today: the reserve is served without a time');
  await setGuard('on');
  assert.deepEqual(await resolveRankingBatchSource6765(serviceClient(sql, at), { now: () => Date.parse(at) }),
    { source: 'shadow', complete: false, currentAsOf: lagStart }, 'batch readers wait: no source has every change');
  await legacyAcknowledged(at); // the next refresh succeeds
  const clean = await source();
  assert.deepEqual(clean, { source: 'legacy', currentAsOf: new Date(at).toISOString() });
  assert.equal(await points(clean), '16');
  await drain();
  assert.deepEqual(await source(), { source: 'shadow', currentAsOf: new Date(at).toISOString() });
  assert.deepEqual(await differences(), noDifferences, 'after failed and repeated refresh');

  // 3) Skygge-laesefejl: en rigtig fejlet SELECT i den nye tabel skriver det
  //    varige signal, og en anden klient (cron) ser det. Klientens ur og
  //    databasens (styrede) ur staar paa samme instant; intet vaegur laeses.
  const failAt = shifted(at, 60_000);
  const noteFailure = (path, holdSeconds, clientNow, dbClock) => sql('BEGIN; ' + withDbClock(dbClock)
    + 'SET LOCAL ROLE service_role; SELECT public.note_ranking_shadow_read_failure_6765(' + literal(path) + ',' + holdSeconds + ','
    + literal(clientNow) + '::timestamptz); COMMIT;');
  const holdUntilMs = async () => Number(await sql('SELECT (extract(epoch FROM hold_until) * 1000)::bigint::text FROM ranking_shadow_read_failures_6765;'));
  await sql('REVOKE SELECT ON public.ranking_rider_season FROM service_role;');
  const api = serviceClient(sql, failAt, { dbClock: failAt });
  const captured = [];
  let top;
  try {
    top = await readDashboardTopRiders7664(api, { seasonId: '00000000-0000-0000-0000-000000000000', leagueDivisionId: null, source: { source: 'shadow', currentAsOf: null },
      now: () => Date.parse(failAt), captureExceptionFn: (error, context) => captured.push({ error, context }) });
    await __durableFallbackWriteForTests();
  } finally {
    await sql('GRANT SELECT ON public.ranking_rider_season TO service_role;');
  }
  assert.equal(top, null);
  assert.deepEqual(captured.map(({ context }) => context.tags.path), ['dashboard-top']);
  assert.match(captured[0].error.message, /permission denied/);
  const stored = JSON.parse(await sql("SELECT row_to_json(f)::text FROM ranking_shadow_read_failures_6765 f;"));
  assert.equal(stored.failure_count, 1);
  assert.equal(stored.last_path, 'dashboard-top');
  assert.equal(Date.parse(stored.hold_until), Date.parse(failAt) + SHADOW_FALLBACK_WINDOW_MS);
  assert.equal(await holdUntilMs(), Date.parse(failAt) + SHADOW_FALLBACK_WINDOW_MS);
  assert.deepEqual(await source(failAt), { source: 'legacy', currentAsOf: failAt }, 'cron client sees the durable signal');
  // Et senere kald med kortere hold forkorter aldrig det aktive hold.
  await noteFailure('route', 0, failAt, failAt);
  assert.equal(await sql('SELECT failure_count::text FROM ranking_shadow_read_failures_6765;'), '2');
  assert.equal(await holdUntilMs(), Date.parse(failAt) + SHADOW_FALLBACK_WINDOW_MS);
  const afterHold = shifted(failAt, SHADOW_FALLBACK_WINDOW_MS + 1000);
  assert.deepEqual(await source(afterHold), { source: 'shadow', currentAsOf: afterHold }, 'the hold expires');

  // 4) Klient-uret langt i fremtiden: holdet laases til databasens (styrede) ur
  //    + 1 time, baade naar et hold allerede findes og naar raekken skrives
  //    forfra, og et enormt hold-tal kan heller ikke skubbe det laengere.
  //    Databasens ur staar bevidst et andet sted end klientens, saa loftet
  //    beviseligt foelger databasen.
  const capClock = shifted(failAt, 10 * 60_000);
  const capMs = Date.parse(capClock) + 3600_000;
  const farFuture = '2099-06-01T00:00:00Z';
  for (const holdSeconds of [300, 2147483647]) {
    await noteFailure('route', holdSeconds, farFuture, capClock);
    assert.equal(await holdUntilMs(), capMs, 'existing row, hold ' + holdSeconds + ' s: hold_until = database clock + 1 h');
  }
  await sql('DELETE FROM ranking_shadow_read_failures_6765;');
  await noteFailure('route', 300, farFuture, capClock);
  assert.equal(await holdUntilMs(), capMs, 'new row: hold_until = database clock + 1 h');
  // Kildevalget med det fremtidige ur ser derfor intet aktivt hold.
  assert.deepEqual(await source(farFuture), { source: 'shadow', currentAsOf: new Date(farFuture).toISOString() }, 'a far-future client clock cannot pin the reserve');
  // Uden testens ur (prod) er loftet clock_timestamp(): et uendeligt klient-ur
  // giver stadig et endeligt hold. Intet vaegur laeses af testen.
  await sql('DELETE FROM ranking_shadow_read_failures_6765;');
  await noteFailure('route', 300, 'infinity', null);
  assert.equal(await sql('SELECT (isfinite(hold_until) AND NOT isfinite(last_failed_at))::text FROM ranking_shadow_read_failures_6765;'), 'true',
    'production clock: the cap ignores the client clock');
  await sql('DELETE FROM ranking_shadow_read_failures_6765;');
  assert.deepEqual(await differences(), noDifferences, 'final');

  const diagnostic = { fixtureRebuildDrainMs: Math.round(rebuildMs) };
  if (measure) {
    const explain = "SET ROLE service_role; EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) SELECT public.get_ranking_reserve_state_6765(" + literal(at) + "::timestamptz); RESET ROLE;";
    await sql(explain);
    const samples = [];
    for (let i = 0; i < 7; i++) samples.push(JSON.parse(await sql(explain))[0]['Execution Time']);
    samples.sort((a, b) => a - b);
    diagnostic.reserveStateSql = { samples: samples.length, medianMs: samples[3], maxMs: samples.at(-1) };
  }
  t.diagnostic(JSON.stringify(diagnostic));
}

test('PGlite publishes rebuild readiness in the writer and serves fresh independent fallback', async t => {
  const db = await PGlite.create();
  try {
    const sql = async source => {
      const statements = await db.exec(source);
      const result = statements.findLast(statement => statement.rows.length > 0);
      if (!result) return '';
      const [value] = Object.values(result.rows[0]);
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    };
    t.diagnostic('PGlite PostgreSQL ' + await sql('SHOW server_version;'));
    await initialize(sql);
    await checkPublication(sql, t);
    await checkReserveGuard(sql, t);
  } finally {
    await db.close();
  }
});

test('PG17 publishes rebuild readiness in the writer and serves fresh independent fallback', {
  skip: !bin && 'RANKING_RESERVE_PG_BIN is required for native PG17',
  timeout: 120000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cz-6765-reserve-'));
  const data = join(dir, 'data');
  const log = join(dir, 'pg.log');
  const exe = name => join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
  const run = (name, args, input) => execFileSync(exe(name), args, {
    input, encoding: 'utf8', windowsHide: true, timeout: 25000, stdio: name === 'pg_ctl' ? 'ignore' : ['pipe', 'pipe', 'pipe'],
  });
  const args = ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
    '-p', port, '-U', 'postgres', '-d', 'postgres', '-f', '-'];
  const sql = source => run('psql', args, source + '\n').trim();
  const controller = ['-D', data];
  let startAttempted = false;
  try {
    run('initdb', [...controller, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
    startAttempted = true;
    run('pg_ctl', [...controller, '-o', '-h 127.0.0.1 -p ' + port + ' -c log_lock_waits=on -c deadlock_timeout=25ms', '-l', log, '-w', 'start']);
    assert.match(sql('SHOW server_version;'), /^17\./);
    await initialize(sql);
    assert.throws(() => sql(readySql), { stderr: /cannot execute SELECT FOR UPDATE in a read-only transaction/ });
    // The marker lock represents a writer in flight. Its uncommitted state must
    // neither block the new read nor be mistaken for published readiness.
    async function underCheckpointLock(check) {
      const holder = spawn(exe('psql'), args, { windowsHide: true });
      const closed = once(holder, 'close');
      holder.stdin.end("SET application_name='cz-6765-checkpoint-holder'; BEGIN; SELECT id FROM public.ranking_shadow_rebuild_state WHERE id=1 FOR UPDATE; SELECT pg_sleep(5); ROLLBACK;");
      try {
        const holdsLock = () => sql(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE
          application_name='cz-6765-checkpoint-holder' AND wait_event='PgSleep');`) === 't';
        let locked = false;
        for (let i=0; i<10; i++) {
          if (holdsLock()) { locked = true; break; }
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        assert.ok(locked, 'checkpoint row lock acquired');
        check();
        assert.ok(holdsLock(), 'checkpoint lock remained held through the measured read');
      } finally {
        const [status] = await closed;
        assert.equal(status, 0);
      }
    }
    const boundedRead = () => sql("BEGIN; SET LOCAL lock_timeout='150ms'; SET LOCAL ROLE service_role; SELECT public.get_ranking_shadow_read_ready(); COMMIT;");
    async function measureContention(check) {
      let elapsedMs;
      const start = readFileSync(log, 'utf8').length;
      await underCheckpointLock(() => {
        const began = performance.now();
        check();
        elapsedMs = performance.now() - began;
      });
      const waits = [...readFileSync(log, 'utf8').slice(start).matchAll(/still waiting for .*Lock.*? after ([\d.]+) ms/g)];
      return { elapsedMs: Number(elapsedMs.toFixed(1)), waitReports: waits.length, serverWaitReportedMs: waits.map(match => Number(match[1])) };
    }
    function measureSql() {
      const explain = 'SET ROLE service_role; EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) SELECT public.get_ranking_shadow_read_ready();';
      sql(explain);
      const samples = Array.from({ length: 7 }, () => JSON.parse(sql(explain))[0]['Execution Time']).sort((a, b) => a - b);
      return { samples: samples.length, medianMs: samples[3], maxMs: samples.at(-1) };
    }
    const before = measureSql();
    const beforeLock = await measureContention(() => assert.throws(boundedRead, { stderr: /lock timeout/ }));
    assert.ok(beforeLock.waitReports > 0);
    await checkPublication(sql, t);
    await checkReserveGuard(sql, t, { measure: true });
    // Compare the same queued state on both sides. The previous checkpoint is
    // invalidated by a genuine rebuild request, not by mutating the marker row.
    sql("INSERT INTO ranking_dirty_log(kind) VALUES ('rebuild');");
    assert.equal(JSON.parse(sql(readySql)).ready, false);
    const after = measureSql();
    const afterLock = await measureContention(() => assert.equal(JSON.parse(boundedRead()).ready, false));
    assert.equal(afterLock.waitReports, 0);
    t.diagnostic(JSON.stringify({ readinessSql: { before, after }, readinessContention: { before: beforeLock, after: afterLock } }));
  } finally {
    if (startAttempted) {
      const running = spawnSync(exe('pg_ctl'), [...controller, 'status'], { windowsHide: true });
      if (running.status === 0) run('pg_ctl', [...controller, '-m', 'fast', '-w', 'stop']);
      const status = spawnSync(exe('pg_ctl'), [...controller, 'status'], { windowsHide: true });
      assert.equal(status.status, 3);
    }
  }
});
