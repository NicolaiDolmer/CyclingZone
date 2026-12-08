import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { resolveRankingReadSource, rankingTableFor } from './rankingRead7664.js';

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
