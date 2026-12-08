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

test('S16 ranglistefasen er idempotent ved straks-kald, ny proces og eksplicit S6', {
  skip: !binDir && 'Sæt CZ9302_PG_BIN og CZ9302_PG_PORT til en lokal PostgreSQL 17-prøve',
}, async t => {
  assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535, 'Vælg en ledig lokal testport');
  const scratch = mkdtempSync(join(tmpdir(), 'cz9302-s16-'));
  const data = join(scratch, 'data');
  runBinary('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale']);
  const config = { host: '127.0.0.1', port, user: 'postgres', database: 'postgres', ssl: false };
  const db = new pg.Client(config);
  t.after(async () => {
    try {
      await db.end();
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

