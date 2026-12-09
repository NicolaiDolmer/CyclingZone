import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const R = '00000000-0000-0000-0000-000000000001';
const T = '00000000-0000-0000-0000-000000000002';
const S = '00000000-0000-0000-0000-000000000003';
const L = '00000000-0000-0000-0000-000000000004';
const OTHER_SEASON = '00000000-0000-0000-0000-000000000005';
const DATE = '2026-12-05';
const AT = '2026-12-05T13:00:00Z';
const sql = name => readFile(new URL('../../database/' + name, import.meta.url), 'utf8');
const before = '2026-12-06-9231-start-list-owns-date.sql';
const migration = '2026-12-08-9248-start-list-owns-game-day.sql';

const schema = [
    'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;',
    'CREATE TABLE training_date_work (tick_date date PRIMARY KEY);',
    'CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, is_retired boolean DEFAULT false);',
    "CREATE TABLE races (id uuid PRIMARY KEY, season_id uuid, status text DEFAULT 'scheduled', stages_completed integer DEFAULT 0, cancelled_at timestamptz);",
    'CREATE TABLE race_entries (race_id uuid, rider_id uuid, team_id uuid, race_role text, is_auto_filled boolean, auto_filled_source text, PRIMARY KEY(race_id,rider_id));',
    'CREATE TABLE race_stage_schedule (race_id uuid, stage_number integer, game_day integer, scheduled_at timestamptz, PRIMARY KEY(race_id,stage_number));',
    'CREATE TABLE race_simulation_runs (race_id uuid, stage_number integer, entrant_snapshot jsonb, PRIMARY KEY(race_id,stage_number));',
    'CREATE TABLE race_incidents (race_id uuid, stage_number integer, rider_id uuid, outcome text);',
    'CREATE TABLE race_day_participation (rider_id uuid, season_id uuid, game_day integer, race_id uuid, stage_number integer, PRIMARY KEY(rider_id,season_id,game_day));',
    'CREATE TABLE training_race_loads (rider_id uuid, season_id uuid, tick_date date, race_id uuid, stage_number integer, game_day integer);',
    'CREATE TABLE training_rider_ticks (rider_id uuid, season_id uuid, tick_date date, game_day integer, report jsonb, PRIMARY KEY(rider_id,season_id,game_day));',
    'CREATE TABLE training_condition_settlements (rider_id uuid, season_id uuid, tick_date date, status text);',
].join('\n');

async function database(t, withGuard = true) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(schema);
  const freeze = text => text.replaceAll('clock_timestamp()', "'2026-12-06T10:00:00Z'::timestamptz");
  await db.exec(freeze(await sql(before)));
  if (withGuard) await db.exec(await sql(migration));
  await db.query('INSERT INTO riders(id,team_id) VALUES($1,$2)', [R,T]);
  await db.query('INSERT INTO races(id,season_id) VALUES($1,$2)', [L,S]);
  return db;
}

const stage = (db, day = 43, number = 1) =>
  db.query('INSERT INTO race_stage_schedule VALUES($1,$2,$3,$4)', [L,number,day,AT]);
const enter = db => db.query('INSERT INTO race_entries(race_id,rider_id,team_id) VALUES($1,$2,$3)', [L,R,T]);
const tick = (db, day, intensity = 'normal', season = S) =>
  db.query('INSERT INTO training_rider_ticks VALUES($1,$2,$3,$4,$5)', [R,season,DATE,day,JSON.stringify({intensity})]);
const block = /training_race_slot_reserved/;

test('A1: a recorded start on this game day still prevents a training tick', async t => {
  const db = await database(t, process.env.TEST_9248_BEFORE !== '1');
  await stage(db);
  await enter(db);
  await db.query('INSERT INTO race_simulation_runs VALUES($1,1,$2)', [L,JSON.stringify([{rider_id:R}])]);
  await assert.rejects(tick(db,43), block);
});

test('A2, P5: same-slot selection and moving a stage into training are blocked; other slots still train', async t => {
  const db = await database(t);
  await stage(db,42);
  await tick(db,42);
  await assert.rejects(enter(db), /selection_rider_date_settled/);
  await db.query('UPDATE race_stage_schedule SET game_day=43 WHERE race_id=$1', [L]);
  await enter(db);
  await assert.rejects(db.query('UPDATE race_stage_schedule SET game_day=42 WHERE race_id=$1', [L]), /selection_rider_date_settled/);
  await tick(db,43,'race');
  for (const day of [41,44,45]) await tick(db,day);
  await tick(db,43,'normal',OTHER_SEASON);
  const { rows } = await db.query("SELECT game_day,report->>'intensity' AS intensity FROM training_rider_ticks WHERE season_id=$1 ORDER BY game_day", [S]);
  assert.deepEqual(rows.map(row => row.intensity), ['normal','normal','race','normal','normal']);
  await assert.rejects(tick(db,45), {code:'23505'});
});

test('A4: an update cannot convert a race receipt to training or move training onto a race slot', async t => {
  const db = await database(t);
  await stage(db,43);
  await stage(db,44,2);
  await enter(db);
  await tick(db,43,'unknown_pending');
  await tick(db,42);
  await assert.rejects(db.query("UPDATE training_rider_ticks SET report='{\"intensity\":\"hard\"}' WHERE game_day=43"), block);
  await assert.rejects(db.query('UPDATE training_rider_ticks SET game_day=44 WHERE game_day=42'), block);
});

test('C: proven DNS and a cancelled start list leave their unaccepted slots free', async t => {
  const db = await database(t);
  await stage(db,42);
  await stage(db,43,2);
  await enter(db);
  await db.query("INSERT INTO race_simulation_runs VALUES($1,1,'[]')", [L]);
  await tick(db,42);
  await tick(db,43);
  await stage(db,44,3);
  await db.query('UPDATE races SET cancelled_at=$2 WHERE id=$1', [L,AT]);
  await tick(db,44);
});

test('E: actual participation uses the same lock in both directions, including without a current entry', async t => {
  const db = await database(t);
  await stage(db,42);
  await stage(db,43,2);
  await tick(db,42);
  await assert.rejects(db.query('INSERT INTO race_day_participation VALUES($1,$2,42,$3,1)', [R,S,L]), /selection_rider_date_settled/);
  await db.query('INSERT INTO race_day_participation VALUES($1,$2,43,$3,2)', [R,S,L]);
  await assert.rejects(tick(db,43), block);
});

test('E23: migration leaves an existing contradictory receipt untouched', async t => {
  const db = await database(t,false);
  await stage(db);
  await enter(db);
  await db.query("INSERT INTO race_simulation_runs VALUES($1,1,$2)", [L,JSON.stringify([R])]);
  await tick(db,43);
  await db.query('INSERT INTO training_date_work(tick_date) VALUES($1)', [DATE]);
  await db.exec(await sql(migration));
  await db.exec(await sql(migration));
  await db.query('INSERT INTO training_date_work(tick_date) VALUES($1)', ['2026-12-06']);
  assert.deepEqual((await db.query('SELECT chronological_slots_9248 FROM training_date_work ORDER BY tick_date')).rows,
    [{chronological_slots_9248:null},{chronological_slots_9248:true}]);
  const { rows } = await db.query('SELECT report FROM training_rider_ticks');
  assert.deepEqual(rows, [{report:{intensity:'normal'}}]);
});


const pgPort = process.env.RACE_SLOT_PG_PORT;
const pgBin = process.env.RACE_SLOT_PG_BIN;

test('B8/B9: PostgreSQL serializes opposing writes on the same slot in both orders',
  { skip: !pgPort || !pgBin }, async t => {
    const db = 'race_slot_9248_' + process.pid;
    const exe = join(pgBin, process.platform === 'win32' ? 'psql.exe' : 'psql');
    const connect = (database, body = []) => spawn(exe,
      ['-X','-h','127.0.0.1','-p',pgPort,'-U','postgres','-tAq','-v','ON_ERROR_STOP=1','-d',database,...body],
      {windowsHide:true});
    const sql = async (statement, database = db) => {
      const child = connect(database);
      let out = '', err = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.stderr.on('data', chunk => { err += chunk; });
      child.stdin.end('\\set VERBOSITY verbose\n' + statement + '\n');
      const [code] = await once(child,'close');
      return {code,out:out.trim(),err};
    };
    const must = async (statement, database = db) => {
      const {code,out,err} = await sql(statement,database);
      assert.equal(code,0,err);
      return out;
    };
    await must('CREATE DATABASE '+db, 'postgres');
    t.after(() => must('DROP DATABASE '+db+' WITH (FORCE)', 'postgres'));
    const qualifiedSchema = schema.replace('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;', () =>
      "DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;\n" +
      "DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;\n" +
      "DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
    await must(qualifiedSchema);
    const oldGuard = await readFile(new URL('../../database/' + before,import.meta.url),'utf8');
    const newGuard = await readFile(new URL('../../database/' + migration,import.meta.url),'utf8');
    await must(oldGuard+'\n'+newGuard);
    await must("INSERT INTO riders(id,team_id) VALUES('"+R+"','"+T+"'); " +
      "INSERT INTO races(id,season_id) VALUES('"+L+"','"+S+"'); " +
      "INSERT INTO race_stage_schedule VALUES('"+L+"',1,43,'"+AT+"');");
    const selection = "INSERT INTO race_entries(race_id,rider_id,team_id) VALUES('"+L+"','"+R+"','"+T+"')";
    const training = day => "INSERT INTO training_rider_ticks VALUES('"+R+"','"+S+"','"+DATE+"',"+day+",'{\"intensity\":\"normal\"}')";
    async function contend(first, second, rejection) {
      await must('TRUNCATE race_entries,training_rider_ticks');
      const holder = connect(db);
      let err = '';
      holder.stderr.on('data', chunk => { err += chunk; });
      const closed = once(holder,'close');
      const ready = new Promise((resolve,reject) => {
        let received = '';
        holder.stdout.on('data', chunk => { received += chunk; if (received.includes('HELD')) resolve(); });
        closed.then(([code]) => reject(new Error('holder exited '+code+': '+err)), reject);
      });
      holder.stdin.write('BEGIN;\n'+first+';\n\\echo HELD\n');
      try {
        await ready;
        assert.match((await sql(second)).err,/55P03: selection_save_busy/);
        await must(training(42));
      } finally {
        holder.stdin.end('COMMIT;\n');
        const [code] = await closed;
        assert.equal(code,0,err);
      }
      assert.match((await sql(second)).err,rejection);
      assert.equal(await must('SELECT (SELECT count(*) FROM training_rider_ticks WHERE game_day=43) + (SELECT count(*) FROM race_entries)'), '1');
    }
    for (let attempt=0; attempt<10; attempt++) {
      await contend(selection,training(43),/23514: training_race_slot_reserved/);
      await contend(training(43),selection,/23514: selection_rider_date_settled/);
    }
  });

test('#9248: changing team metadata does not re-claim an already recorded DNS stage', async t => {
  const db = await database(t);
  const nextTeam = '00000000-0000-0000-0000-000000000006';
  await stage(db,42);
  await stage(db,43,2);
  await enter(db);
  await db.query("INSERT INTO race_simulation_runs VALUES($1,1,'[]')", [L]);
  await db.query('UPDATE races SET stages_completed=1 WHERE id=$1', [L]);
  await tick(db,42);
  await db.query('UPDATE riders SET team_id=$2 WHERE id=$1', [R,nextTeam]);
  await db.query('UPDATE race_entries SET team_id=$2 WHERE race_id=$1', [L,nextTeam]);
  await tick(db,43);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM training_rider_ticks')).rows[0].n, 2);
  const thirdTeam = '00000000-0000-0000-0000-000000000007';
  await db.query('UPDATE riders SET team_id=$2 WHERE id=$1', [R,thirdTeam]);
  await assert.rejects(db.query('UPDATE race_entries SET team_id=$2 WHERE race_id=$1', [L,thirdTeam]), /already trained on race day 43/);
});

test('#9248: a closed condition date prevents a new start even without training on the target slot', async t => {
  const db = await database(t);
  await stage(db,43);
  await tick(db,42);
  await db.query("INSERT INTO training_condition_settlements VALUES($1,$2,$3,'complete')", [R,S,DATE]);
  await assert.rejects(enter(db), /has finalized condition/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM race_entries')).rows[0].n, 0);
});
