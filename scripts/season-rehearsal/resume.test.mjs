// The controls of RS (#9615) on a small real database with a made-up game: green when the stage is finished once, red for each planted fault.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { S7 } from './inner/lib.mjs';
import { ready, resume, stage, stopped, wrongSwitches } from './inner/resume.mjs';
import { scenarios } from './make-scenarios.mjs';
import { casesOf } from './outer/run.mjs';

const { PGlite } = await import(pathToFileURL(createRequire(new URL('../../backend/package.json', import.meta.url)).resolve('@electric-sql/pglite')));
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const RACE = id(20);

/** Race 20 has begun and has two of four stages; 21 has not begun; 22 is a one-day race; 23 is for juniors; 24 has only its last stage left; 25 has computer teams only. */
async function database(change = '') {
  const lite = new PGlite();
  const query = async (sql, values) => (values ? (await lite.query(sql, values)).rows : (await lite.exec(sql)).at(-1)?.rows ?? []);
  const db = { query, count: async (sql) => Number(Object.values((await query(sql))[0])[0]) };
  await query(`CREATE SCHEMA rehearsal;
    CREATE TABLE teams (id uuid, league_division_id int, is_ai boolean); INSERT INTO teams VALUES ('${id(1)}', 1, false), ('${id(2)}', 2, true);
    CREATE TABLE races (id uuid, season_id uuid, squad text, race_type text, stages int, status text DEFAULT 'scheduled', stages_completed int DEFAULT 0, finalize_state jsonb, league_division_id int DEFAULT 1);
    INSERT INTO races (id, season_id, squad, race_type, stages, stages_completed) VALUES ('${RACE}', '${S7}', 'senior', 'stage_race', 4, 1), ('${id(21)}', '${S7}', 'senior', 'stage_race', 3, 0),
      ('${id(22)}', '${S7}', 'senior', 'single', 1, 0), ('${id(23)}', '${S7}', 'junior', 'stage_race', 3, 1), ('${id(24)}', '${S7}', 'senior', 'stage_race', 3, 2), ('${id(25)}', '${S7}', 'senior', 'stage_race', 3, 1);
    UPDATE races SET league_division_id = 2 WHERE id = '${id(25)}';
    CREATE TABLE race_stage_profiles (race_id uuid, stage_number int); CREATE TABLE race_stage_schedule (race_id uuid, stage_number int, scheduled_at timestamptz);
    INSERT INTO race_stage_profiles SELECT id, n FROM races, generate_series(1, stages) n;
    INSERT INTO race_stage_schedule SELECT race_id, stage_number, TIMESTAMPTZ '2026-12-28T10:00:00Z' + stage_number * interval '1 hour' FROM race_stage_profiles;
    CREATE TABLE race_results (race_id uuid, stage_number int, rider_id uuid); CREATE TABLE race_stage_timelines (race_id uuid, stage_number int, events jsonb);
    INSERT INTO race_results VALUES ('${RACE}', 1, '${id(7)}'); INSERT INTO race_stage_timelines VALUES ('${RACE}', 1, '[{}]');
    CREATE TABLE notifications (id uuid DEFAULT gen_random_uuid(), user_id uuid, type text, related_id uuid, is_read boolean DEFAULT false, created_at timestamptz DEFAULT clock_timestamp());
    ${change}`);
  return db;
}

/** What the game does with a stage. `stop` ends it right after the save; `fault` is what may go wrong. */
function made(db, { on = true, stop = false, fault = null } = {}) {
  const enrich = async (race, number, last) => {
    if (fault !== 'no timeline') await db.query(`INSERT INTO race_stage_timelines VALUES ($1, $2, '[{}]')`, [race, number]);
    for (let time = 0; time < (fault === 'told twice' ? 2 : 1); time += 1) await db.query(`INSERT INTO notifications (user_id, type, related_id) VALUES ($1, 'stage', $2)`, [id(9), race]);
    if (fault !== 'marker stays') await db.query('UPDATE races SET finalize_state = NULL, status = $2 WHERE id = $1', [race, last ? 'completed' : 'scheduled']);
  };
  return {
    next: async ({ id: race, done, stages }) => {
      const number = done + 1;
      if (fault !== 'not raced') await db.query('UPDATE races SET stages_completed = $2 WHERE id = $1', [race, number]);
      await db.query('INSERT INTO race_results VALUES ($1, $2, $3)', [race, number, id(7)]);
      if (on) await db.query('UPDATE races SET finalize_state = $2 WHERE id = $1', [race, JSON.stringify({ stage_index: done, stage_number: number, final: number === stages, done: fault === 'too far' ? ['write', 'standings'] : ['write'] })]);
      if (fault === 'late stop') await db.query(`INSERT INTO race_stage_timelines VALUES ($1, $2, '[{}]')`, [race, number]);
      if (!stop) await enrich(race, number, number === stages);
    },
    schedule: async () => {
      const [race] = await db.query('SELECT * FROM races WHERE id = $1', [RACE]);
      if (!race.finalize_state || fault === 'nobody comes') return [];
      const { stage_index: stageIndex } = race.finalize_state;
      await enrich(RACE, stageIndex + 1, race.stages === stageIndex + 1);
      return [{ raceId: RACE, stageIndex, resume: true }];
    },
  };
}

async function said(work) {
  const numbers = {};
  await work((check, violations, seconds, verdict) => { numbers[check] = verdict ?? violations; });
  return numbers;
}

/** The whole case for one stage: first without a stop, then the same stage stopped and taken up again. */
async function play({ at = 'middle', on = true, stopFault, fault } = {}) {
  const prepared = async () => {
    const db = await database();
    const numbers = [await said((report) => ready({ db, at: 'middle', game: made(db), report }))];
    if (at === 'last') numbers.push(await said((report) => ready({ db, at, game: made(db), report })));
    return { db, numbers };
  };
  const first = await prepared();
  let saved;
  const whole = await said((report) => stage({ db: first.db, game: made(first.db), report, save: (notices) => { saved = notices; } }));
  const { db } = await prepared();
  await made(db, { on, stop: true, fault: stopFault }).next((await db.query('SELECT id, stages, stages_completed AS done FROM races WHERE id = $1', [RACE]))[0]);
  return { ready: first.numbers, whole, stopped: await said((report) => stopped({ db, on, report })), resume: await said((report) => resume({ db, on, game: made(db, { on, fault }), report, saved })) };
}

test('a middle stage and the last one: stopped after the save, taken up once, and nothing lacks or is told twice', async () => {
  const middle = await play();
  assert.deepEqual(middle, { ready: [{ J16: 0, J01: 0 }], whole: { J01: 0 }, stopped: { J02: 0, J12: 0 }, resume: { J13: 0, J03: 0, I10: 0 } });
  const last = await play({ at: 'last' });
  assert.deepEqual(last, { ready: [{ J16: 0, J01: 0 }, { J01: 0 }], whole: { J01: 0 }, stopped: { J02: 0, J12: 0 }, resume: { J13: 0, J03: 0, I10: 0 } });
});

test('each fault is red under its own number', async () => {
  assert.equal((await play({ stopFault: 'not raced' })).stopped.J02, 1);
  assert.equal((await play({ stopFault: 'too far' })).stopped.J12, 1);
  assert.equal((await play({ stopFault: 'late stop' })).stopped.J12, 1);
  assert.equal((await play({ fault: 'nobody comes' })).resume.J13, 1);
  assert.equal((await play({ fault: 'marker stays' })).resume.J13, 1);
  assert.equal((await play({ fault: 'no timeline' })).resume.J03, 1);
  assert.equal((await play({ fault: 'told twice' })).resume.I10, 1);
});

test('with the switch off the timeline must be missing, or the case could not see the fault', async () => {
  const off = await play({ on: false });
  assert.deepEqual([off.stopped, off.resume], [{ J02: 0, J12: 0 }, { J17: 0 }]);
  assert.deepEqual((await play({ on: false, stopFault: 'late stop' })).resume, { J17: 1 });
});

test('old markers are counted, and without a race there is no proof', async () => {
  const db = await database(`UPDATE races SET finalize_state = '{"condition_recovery_hold":{}}' WHERE id IN ('${id(24)}', '${RACE}')`);
  const numbers = await said((report) => ready({ db, at: 'middle', game: made(db), report }));
  assert.deepEqual(numbers, { J16: 2, J01: 0 });
  assert.equal((await db.query('SELECT id FROM rehearsal.resume_race'))[0].id, id(21));
  const none = await database(`DELETE FROM races WHERE id IN ('${RACE}', '${id(21)}', '${id(24)}')`);
  await assert.rejects(ready({ db: none, at: 'middle', game: made(none), report: () => {} }), /no race/);
});

test('the switch must be read as the step says, and the two it stands on must be on', async () => {
  const count = (values, on) => wrongSwitches({ game: null, readers: values.map((value) => async () => value), on });
  assert.equal(await count([true, true, true], true), 0);
  assert.equal(await count([false, true, true], false), 0);
  assert.equal(await count([false, true, true], null), 0);
  assert.equal(await count([false, true, true], true), 1);
  assert.equal(await count([true, false, false], true), 2);
});

test('RS has its own preparation without the cutover, and no other case has it', () => {
  assert.deepEqual(casesOf('RS', scenarios), { prepare: scenarios.prepares.RS, cases: [['RS', scenarios.cases.RS]], reset: false });
  assert.equal(casesOf('RT', scenarios).prepare, scenarios.prepare);
  const steps = [...scenarios.prepares.RS, ...scenarios.cases.RS];
  assert.equal(steps.some(({ script, at }) => at || ['cutover.mjs', 'settle.mjs', 'calendar.mjs', 'raceday.mjs'].includes(script)), false);
  // Every stop has the claim's 15 minutes behind it before the stage is taken up again.
  for (const [index, step] of steps.entries()) if (step.exit === 137) assert.deepEqual(steps.slice(index + 1, index + 4).map(({ script, plusMinutes }) => script ?? plusMinutes), ['resume.mjs', 16, 'resume.mjs']);
});

test('--kill=rpc stops when the named call has answered well, and at no other call', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'szr-'));
  try {
    // The real preload.mjs, with its two container paths moved to a folder here and the network answered by the test.
    const source = readFileSync(fileURLToPath(new URL('./inner/preload.mjs', import.meta.url)), 'utf8').replaceAll("'/clock/", `'${dir.replaceAll('\\', '/')}/`).replaceAll("'/out/", `'${dir.replaceAll('\\', '/')}/`);
    writeFileSync(path.join(dir, 'offset'), '+0');
    writeFileSync(path.join(dir, 'preload.mjs'), source);
    writeFileSync(path.join(dir, 'game.mjs'), `const [name, status] = process.argv.slice(2);
      globalThis.fetch = async () => new Response('{}', { status: Number(status) });
      await import('./preload.mjs');
      await fetch('http://127.0.0.1:54321/rest/v1/rpc/' + name, { method: 'POST', body: '{}' });
      await new Promise((resolve) => setTimeout(resolve, 200));
      console.log('went on');`);
    const goesOn = (name, status) => spawnSync(process.execPath, [path.join(dir, 'game.mjs'), name, String(status), '--kill=rpc:save_it'], { encoding: 'utf8' }).stdout.includes('went on');
    assert.equal(goesOn('save_it', 200), false);
    assert.equal(goesOn('save_it', 500), true);
    assert.equal(goesOn('save_it_too', 200), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
