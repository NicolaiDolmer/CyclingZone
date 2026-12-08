import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { resolveRankingReadSource, rankingTableFor } from './rankingRead7664.js';

const bin = process.env.RANKING_RESERVE_PG_BIN;
const port = process.env.RANKING_RESERVE_PG_PORT ?? '56675';
const read = name => readFileSync(new URL('../../database/' + name, import.meta.url), 'utf8');
const at = '2040-01-01T10:00:00Z';
const legacyViews = ['rider_rankings_mv', 'team_standings_ext_mv', 'team_race_points_mv', 'youth_rider_rankings_mv'];

test('PG17 publishes rebuild readiness in the writer and serves fresh independent fallback', {
  skip: !bin && 'RANKING_RESERVE_PG_BIN is required for native PG17',
  timeout: 120000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cz-6765-reserve-'));
  const data = join(dir, 'data');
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
    run('pg_ctl', [...controller, '-o', '-h 127.0.0.1 -p ' + port, '-l', join(dir, 'pg.log'), '-w', 'start']);
    assert.match(sql('SHOW server_version;'), /^17\./);
    sql(`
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
      sql('CREATE MATERIALIZED VIEW public.' + view + ' AS ' + def + '; CREATE UNIQUE INDEX ' + view + '_test ON ' + view + '(' + keys[i] + ');');
    }
    for (const migration of [
      '2026-10-19-6765-incremental-rankings-shadow.sql',
      '2026-10-23-6765-ranking-shadow-contrib-transfers.sql',
      '2026-10-31-6765-ranking-shadow-codex-p1-p2.sql',
      '2026-11-13-7664-ranking-shadow-read-ready.sql',
      '2026-12-07-9262-ranking-shadow-guard.sql',
    ]) sql(read(migration));
    sql(`INSERT INTO app_config(key,value) VALUES ('ranking_shadow_decoupled_6765','"on"')
      ON CONFLICT (key) DO UPDATE SET value=excluded.value;
      UPDATE app_config SET value='"on"' WHERE key='ranking_shadow_enabled';`);

    const ready = () => JSON.parse(sql('BEGIN READ ONLY; SET LOCAL ROLE service_role; SELECT public.get_ranking_shadow_read_ready(); COMMIT;'));
    assert.throws(ready, { stderr: /cannot execute SELECT FOR UPDATE in a read-only transaction/ });
    // The marker lock represents a writer in flight. Its uncommitted state must
    // neither block the new read nor be mistaken for published readiness.
    async function underCheckpointLock(check) {
      const holder = spawn(exe('psql'), args, { windowsHide: true });
      const closed = once(holder, 'close');
      holder.stdin.end("SET application_name='cz-6765-checkpoint-holder'; BEGIN; SELECT id FROM public.ranking_shadow_rebuild_state WHERE id=1 FOR UPDATE; SELECT pg_sleep(3); ROLLBACK;");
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
      } finally {
        const [status] = await closed;
        assert.equal(status, 0);
      }
    }
    const boundedRead = () => sql("BEGIN; SET LOCAL lock_timeout='150ms'; SET LOCAL ROLE service_role; SELECT public.get_ranking_shadow_read_ready(); COMMIT;");
    await underCheckpointLock(() => assert.throws(boundedRead, { stderr: /lock timeout/ }));
    const upgrade = new URL('../../database/2026-12-08-6765-ranking-write-side-readiness.sql', import.meta.url);
    // When run with the candidate file excluded, the very next read-only requirement fails.
    if (!process.env.RANKING_RESERVE_BASELINE) {
      sql(readFileSync(upgrade, 'utf8'));
      sql(readFileSync(upgrade, 'utf8'));
    }
    assert.equal(ready().ready, false);
    await underCheckpointLock(() => assert.equal(JSON.parse(boundedRead()).ready, false));
    assert.equal(sql(`SELECT has_function_privilege('service_role','public.apply_ranking_deltas_unpublished_6765(integer,uuid,bigint,boolean)','EXECUTE');`),'f');
    assert.equal(sql(`SELECT has_function_privilege('anon','public.get_ranking_shadow_read_ready()','EXECUTE');`),'f');

    const apply = size => JSON.parse(sql('SET ROLE service_role; SELECT public.apply_ranking_deltas(' + size + ');'));
    // SQL role/session boundaries are real. This transport issues only the two RPCs and the
    // app_config reads used by the production source selector.
    function client(readAt) {
      return {
        from(table) {
          assert.equal(table, 'app_config');
          return { select: () => ({ eq: (_column, key) => ({ maybeSingle: async () => {
            assert.match(key, /^ranking_shadow_(enabled|decoupled_6765)$/);
            const value = sql("SELECT value FROM app_config WHERE key='" + key + "';");
            return { data: { value: JSON.parse(value) }, error: null };
          } }) }) };
        },
        async rpc(name) {
          assert.match(name, /^get_ranking_shadow_(read_ready|metrics)$/);
          const query = name.endsWith('metrics') ? name + "('" + readAt + "'::timestamptz)" : name + '()';
          return { data: JSON.parse(sql('BEGIN READ ONLY; SET LOCAL ROLE service_role; SELECT public.' + query + '; COMMIT;')), error: null };
        },
      };
    }
    const source = async (now = at) => resolveRankingReadSource(client(now), { now: () => Date.parse(now) });
    const points = choice => sql('SELECT points FROM public.' + rankingTableFor('rider_rankings_mv', choice.source) + ' WHERE rider_id=fid(21);');
    assert.equal(points(await source()), '10'); // Reserve is populated while rebuild is queued.
    const rebuildStart = performance.now();
    const expanded = apply(1);
    assert.ok(expanded.pending);
    assert.equal(ready().ready, false);
    assert.equal(points(await source()), '10');
    let readyFromProcessor = false;
    for (let i=0; i<12; i++) {
      if (!apply(1).pending) { readyFromProcessor = true; break; }
    }
    assert.ok(readyFromProcessor);
    const rebuildMs = performance.now() - rebuildStart;
    assert.equal(ready().ready, true);
    assert.equal(sql('SELECT ready_at IS NOT NULL FROM ranking_shadow_rebuild_state;'), 't');
    assert.deepEqual(await source(), { source: 'shadow', currentAsOf: new Date(at).toISOString() });

    // A committed source correction is reflected in the independent concurrent reserve.
    sql("UPDATE race_results SET points_earned=12 WHERE rider_id=fid(21); UPDATE ranking_dirty_log SET enqueued_at='2040-01-01T09:59:01Z'; REFRESH MATERIALIZED VIEW CONCURRENTLY rider_rankings_mv;");
    const fresh = await source();
    assert.equal(fresh.source, 'shadow');
    assert.equal(fresh.currentAsOf, '2040-01-01T09:59:01.000Z');
    assert.equal(points(fresh), '10');
    const stale = await source('2040-01-01T10:30:00Z');
    assert.deepEqual(stale, { source: 'legacy', currentAsOf: null });
    assert.equal(points(stale), '12');
    apply(200);
    assert.equal(points(await source()), '12');
    assert.equal(sql(`SELECT count(*) FROM (
      (SELECT * FROM ranking_rider_season EXCEPT ALL SELECT * FROM rider_rankings_mv)
      UNION ALL (SELECT * FROM rider_rankings_mv EXCEPT ALL SELECT * FROM ranking_rider_season)
    ) AS difference;`), '0');
    t.diagnostic('Native PG17: rebuild wall ms incl. local psql transport=' + Math.round(rebuildMs) +
      '; controlled nonempty queue age=59s; rebuild/over-budget direct reserve reads=3; normal direct shadow reads=2');
  } finally {
    if (startAttempted) {
      const running = spawnSync(exe('pg_ctl'), [...controller, 'status'], { windowsHide: true });
      if (running.status === 0) run('pg_ctl', [...controller, '-m', 'fast', '-w', 'stop']);
      const status = spawnSync(exe('pg_ctl'), [...controller, 'status'], { windowsHide: true });
      assert.equal(status.status, 3);
    }
  }
});
