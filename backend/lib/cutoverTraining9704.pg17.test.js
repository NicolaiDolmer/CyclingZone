// #9704 on PostgreSQL 17 with real parallel connections (PGlite has one): the lock between a
// training write and the season cutover's claim, and the opening next to a second worker.
// Skipped without CZ9704_PG_BIN (the folder with initdb and pg_ctl). The test starts its own
// throwaway server on a free port and stops it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { addTeam, AT, buildDatabase, DAYS, FINAL, id, S6, S7, workRow } from './__fixtures__/cutoverTraining9704Db.js';

const PG_BIN = process.env.CZ9704_PG_BIN;
const TEAM = id(1), OTHER = id(2), RIDER = id(11), OTHER_RIDER = id(21), TOKEN = id(501), SECOND_TOKEN = id(502);
const CLOSED = /Training is waiting for season publication/;

test('#9704 PG17: training and the cutover wait for each other, and the opening never deadlocks', {
  skip: !PG_BIN && 'CZ9704_PG_BIN is not set', timeout: 180_000,
}, async t => {
  const data = join(mkdtempSync(join(tmpdir(), 'cz-9704-')), 'data');
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const run = (name, ...args) => {
    const result = spawnSync(join(PG_BIN, process.platform === 'win32' ? `${name}.exe` : name), args, { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
    assert.equal(result.status, 0, result.error?.message ?? `${name} failed`);
  };
  run('initdb', '-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale');
  run('pg_ctl', '-D', data, '-w', '-l', `${data}.log`, '-o', `-p ${port} -c listen_addresses=127.0.0.1${process.platform === 'win32' ? '' : ' -c unix_socket_directories='}`, 'start');
  const clients = [];
  const connect = async database => {
    const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', database });
    await client.connect();
    clients.push(client);
    return client;
  };
  t.after(async () => {
    await Promise.all(clients.map(client => client.end()));
    run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
  });
  const admin = await connect('postgres');
  // One template with the real migrations; every case starts from a fresh copy.
  await admin.query('CREATE DATABASE cz_template');
  const template = await connect('cz_template');
  const seed = { exec: sql => template.query(sql), query: (sql, args) => template.query(sql, args) };
  await buildDatabase(seed);
  await addTeam(seed, TEAM, [RIDER]);
  await addTeam(seed, OTHER, [OTHER_RIDER]);
  await clients.pop().end();
  let copies = 0;
  const fresh = async () => {
    const name = `cz_case_${copies++}`;
    await admin.query(`CREATE DATABASE ${name} TEMPLATE cz_template`);
    return Promise.all([connect(name), connect(name), connect(name)]);
  };

  const press = (client, team = TEAM, rider = RIDER, at = AT.morning) => client.query(
    'SELECT register_training_date_work($1,$2,$3,$4,$5,NULL,$6)', [team, S6, FINAL, DAYS[FINAL], [rider], at]);
  const claim = (client, token = TOKEN, at = AT.cutover) => client.query('SELECT claim_season_cutover($1,$2,$3,$4) AS r', [S6, S7, token, at]).then(({ rows }) => rows[0].r);
  const waiting = async (watcher, client) => {
    for (let i = 0; i < 200; i += 1) {
      const { rows } = await watcher.query('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid=$1', [client.processID]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('the statement never waited on a lock');
  };
  const outcome = promise => promise.then(value => ({ value }), error => ({ error }));

  await t.test('a press under way: the claim waits, and the press is kept whole', async () => {
    const [player, worker, watcher] = await fresh();
    await player.query('BEGIN');
    await press(player);
    const claimed = outcome(claim(worker));
    await waiting(watcher, worker);
    await player.query('COMMIT');
    assert.equal((await claimed).value.status, 'claimed');
    assert.equal((await workRow(watcher, TEAM, FINAL)).status, 'pending');
    await assert.rejects(press(player, OTHER, OTHER_RIDER), CLOSED);
  });

  await t.test('a claim under way: the press waits, is refused, and writes nothing', async () => {
    const [player, worker, watcher] = await fresh();
    await worker.query('BEGIN');
    await claim(worker);
    const pressed = outcome(press(player));
    await waiting(watcher, player);
    await worker.query('COMMIT');
    assert.match((await pressed).error.message, CLOSED);
    assert.equal(await workRow(watcher, TEAM, FINAL), undefined);
  });

  await t.test('the opening next to a second worker\'s claim: both finish', async () => {
    const [opener, second, watcher] = await fresh();
    await press(opener);
    await claim(opener);
    await opener.query(`UPDATE season_cutover_readiness SET season_end_completed_at='${AT.cutover}', fatigue_reset_at='${AT.cutover}',
      injury_reset_at='${AT.cutover}', form_reset_at='${AT.cutover}', start_completed_at='${AT.cutover}'`);
    await opener.query("UPDATE rider_condition SET fatigue=20");
    await opener.query('BEGIN');
    await opener.query('SELECT 1 FROM season_cutover_readiness FOR UPDATE');
    // Holds the claim's own lock and waits for the row the opening has.
    const claimed = outcome(claim(second, SECOND_TOKEN, AT.opened));
    await waiting(watcher, second);
    await opener.query('SELECT publish_ready_season_cutover($1,$2,$3)', [S6, S7, AT.opened]);
    await opener.query('COMMIT');
    assert.equal((await claimed).value.status, 'busy');
    assert.equal((await workRow(watcher, TEAM, FINAL)).opening_conditions[RIDER].fatigue, 20);
  });
});
