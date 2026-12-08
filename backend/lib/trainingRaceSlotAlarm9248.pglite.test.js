import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const file = name => readFile(new URL('../../database/' + name, import.meta.url), 'utf8');
const SEASON = '00000000-0000-0000-0000-000000000001';
const TEAM = '00000000-0000-0000-0000-000000000002';
const OTHER_TEAM = '00000000-0000-0000-0000-000000000003';
const DATE = '2026-12-05';

function tableDefinition(sql, table) {
  const start = sql.indexOf('CREATE TABLE IF NOT EXISTS public.' + table + ' (');
  const end = sql.indexOf('\n);', start);
  assert.ok(start >= 0 && end > start, table + ' is defined in the production migration');
  return sql.slice(start,end+3);
}

test('#9031 acknowledges exactly the outbox versions that reached the sender', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  const partial = await file('2026-09-29-5928-training-condition-partial.sql');
  for (const table of ['training_date_work','training_condition_timeout_outbox']) {
    await db.exec(tableDefinition(partial,table));
  }
  await db.exec(await file('2026-12-08-9248-training-race-slot-alarm.sql'));
  const attemptedAt = new Date().toISOString();
  for (const team of [TEAM,OTHER_TEAM]) {
    await db.query("INSERT INTO training_date_work(team_id,season_id,tick_date,game_days,expected_rider_ids,deadline_at) " +
      "VALUES($1,$2,$3,ARRAY[41,42,43,44,45],'{}','2026-12-06T01:00Z')", [team,SEASON,DATE]);
  }
  const enqueue = (team, gameDay) => db.query(
    'SELECT enqueue_training_race_slot_alarm($1,$2,$3,$4,$5)', [team,SEASON,DATE,gameDay,attemptedAt]);
  const pending = async () => (await db.query('SELECT id,updated_at,payload,race_slot_conflicts FROM training_condition_timeout_outbox WHERE delivered_at IS NULL ORDER BY team_id')).rows;
  const acknowledge = async rows => (await db.query(
    'SELECT mark_training_date_alarm_observations($1,$2,$3,true,NULL) AS n',
    [DATE,JSON.stringify(rows),attemptedAt],
  )).rows[0].n;

  await enqueue(TEAM,43);
  const originallyObserved = await pending();
  assert.equal(originallyObserved.length,1);
  await enqueue(TEAM,43);
  assert.deepEqual(await pending(),originallyObserved,'the same team and game day do not reopen delivery');

  // A new conflict on the same row and one on a different row arrive during transport.
  await enqueue(TEAM,44);
  await enqueue(OTHER_TEAM,45);
  assert.equal(await acknowledge(originallyObserved),0);
  const legacy = await db.query("SELECT mark_training_condition_alert_attempt($1,'infinity',$2,true,NULL) AS n",
    [DATE,attemptedAt]);
  assert.equal(legacy.rows[0].n,0,'older workers cannot consume newer conflict evidence');
  const updated = await pending();
  assert.deepEqual(updated.map(row => row.race_slot_conflicts), [{43:true,44:true},{45:true}]);
  assert.equal(await acknowledge(updated),2);
  assert.deepEqual(await pending(),[]);
  await enqueue(TEAM,44);
  assert.deepEqual(await pending(),[],'resending the same event respects its delivery receipt');
});
