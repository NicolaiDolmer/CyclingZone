// #9435 pakke 0: registreringen af en træningsdato mod en rigtig Postgres (PGlite).
// En dato der afregnes kl. 24, registreres ofte først lige efter midnat. Dens nye ryttere
// skal stadig have den fælles start (50/20), men kun når kontakten er tændt for datoen,
// og kun før fristen kl. 02. Med kontakten slukket er registreringen uændret (#8089).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const file = async name => (await readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const MIGRATION = '2026-12-18-9435-training-midnight-from.sql';
const TEAM = '00000000-0000-0000-0000-000000000001', RIDER = '00000000-0000-0000-0000-000000000002', SEASON = '00000000-0000-0000-0000-000000000003';
const DATE = '2026-12-22', DAYS = 'ARRAY[-5,-4,-3,-2,-1]';
// Dansk tid er UTC+1 i december: 23.00Z = 00.00 dagen efter, 00.30Z = 01.30, 01.30Z = 02.30.
const AT = { evening: "'2026-12-22T18:00:00Z'", afterMidnight: "'2026-12-22T23:30:00Z'", afterDeadline: "'2026-12-23T01:30:00Z'" };

async function database() {
  const db = new PGlite();
  await db.exec(await readFile(new URL('./__fixtures__/trainingHeldSchema.sql', import.meta.url), 'utf8'));
  for (const name of ['2026-09-29-5928-training-condition-date.sql', '2026-09-29-5928-training-condition-partial.sql',
    '2026-09-29-5928-training-condition-recovery.sql', '2026-09-29-5928-training-condition-initialization.sql']) await db.exec(await file(name));
  await db.exec('ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid()');
  for (const name of ['2026-09-30-5860-shared-race-day-recovery.sql', '2026-10-10-6439-training-follows-rider.sql',
    '2026-10-12-6490-rider-training-seen.sql']) await db.exec(await file(name));
  await db.exec(`CREATE TABLE IF NOT EXISTS training_race_loads(rider_id uuid);
    ALTER TABLE app_config ADD COLUMN IF NOT EXISTS description text;
    CREATE TABLE IF NOT EXISTS teams(id uuid PRIMARY KEY, is_bank boolean, is_frozen boolean, is_test_account boolean,
      parked_at timestamptz, comeback_at timestamptz, created_at timestamptz);
    ALTER TABLE riders ADD COLUMN IF NOT EXISTS created_at timestamptz, ADD COLUMN IF NOT EXISTS acquired_at timestamptz;
    INSERT INTO teams(id, created_at) VALUES('${TEAM}', '2026-01-01T00:00:00Z');`);
  const migration = await file(MIGRATION);
  await db.exec(migration); await db.exec(migration); // idempotent
  // En ny rytter uden nogen træningstilstand: han skal have den fælles start.
  await db.exec(`INSERT INTO riders(id,team_id) VALUES('${RIDER}','${TEAM}')`);
  return db;
}

const setFlag = (db, value) => db.query("UPDATE app_config SET value=$1::jsonb WHERE key='training_midnight_from'", [JSON.stringify(value)]);
const register = (db, at) => db.query(
  `SELECT register_training_date_work('${TEAM}','${SEASON}','${DATE}',${DAYS},ARRAY['${RIDER}']::uuid[],NULL,${at}) AS w`);
const condition = async db => (await db.query(`SELECT form,fatigue FROM rider_condition WHERE rider_id='${RIDER}'`)).rows[0] ?? null;

test('#9435 PGlite: kontakten lægges på som "off"', async () => {
  const db = await database();
  const row = (await db.query("SELECT value FROM app_config WHERE key='training_midnight_from'")).rows[0];
  assert.equal(row.value, 'off');
  assert.equal((await db.query(`SELECT training_midnight_settled_date('${DATE}') AS on`)).rows[0].on, false);
});

test('#9435 PGlite: datoer fra tændingsdatoen afregnes kl. 24; en ugyldig værdi kaster', async () => {
  const db = await database();
  await setFlag(db, DATE);
  const settled = async date => (await db.query(`SELECT training_midnight_settled_date('${date}') AS on`)).rows[0].on;
  assert.equal(await settled('2026-12-21'), false);
  assert.equal(await settled(DATE), true);
  assert.equal(await settled('2026-12-26'), true);
  for (const bad of ['on', '22-12-2026', '2026-02-30']) {
    await setFlag(db, bad);
    await assert.rejects(db.query(`SELECT training_midnight_settled_date('${DATE}')`), /training_midnight_from/);
  }
});

test('#9435 PGlite: registreret samme dag får den nye rytter start, uanset kontakten', async () => {
  for (const flag of ['off', DATE]) {
    const db = await database();
    await setFlag(db, flag);
    const work = (await register(db, AT.evening)).rows[0].w;
    assert.deepEqual(await condition(db), { form: 50, fatigue: 20 }, `kontakt ${flag}`);
    assert.equal(work.opening_conditions[RIDER].form, 50);
  }
});

test('#9435 PGlite: registreret efter 24.00 før fristen: start kun når datoen afregnes kl. 24', async () => {
  const off = await database();
  const offWork = (await register(off, AT.afterMidnight)).rows[0].w;
  assert.equal(await condition(off), null, 'slukket: som i dag (#8089), ingen start efter midnat');
  assert.deepEqual(offWork.opening_conditions, {});

  const on = await database();
  await setFlag(on, DATE);
  const onWork = (await register(on, AT.afterMidnight)).rows[0].w;
  assert.deepEqual(await condition(on), { form: 50, fatigue: 20 });
  assert.equal(onWork.opening_conditions[RIDER].fatigue, 20);
  assert.equal(onWork.status, 'pending');
});

test('#9435 PGlite: registreret efter fristen 02.00 får ingen start, heller ikke med kontakten tændt', async () => {
  const db = await database();
  await setFlag(db, DATE);
  const work = (await register(db, AT.afterDeadline)).rows[0].w;
  assert.equal(await condition(db), null);
  assert.deepEqual(work.opening_conditions, {});
});

test('#9435 PGlite: dagen før tændingsdatoen følger stadig kl. 20-reglen', async () => {
  const db = await database();
  await setFlag(db, '2026-12-23');
  await register(db, AT.afterMidnight);
  assert.equal(await condition(db), null);
});

// ── #9435: en ny dato venter, til holdets kl. 24-dag før er lukket ─────────────────────────────
const NEXT = '2026-12-23', NEXT_DAYS = 'ARRAY[-4,-3,-2,-1,0]';
// 23/12 kl. 00.00.30 dansk tid: et tryk lige efter midnat, før natten har lukket 22/12.
const JUST_AFTER_MIDNIGHT = "'2026-12-22T23:00:30Z'";
const registerNext = db => db.query(
  `SELECT register_training_date_work('${TEAM}','${SEASON}','${NEXT}',${NEXT_DAYS},ARRAY['${RIDER}']::uuid[],NULL,${JUST_AFTER_MIDNIGHT}) AS w`);
const previousOpen = async db => (await db.query(`SELECT training_previous_date_open('${TEAM}','${NEXT}') AS open`)).rows[0].open;
const addWork = (db, status, season = SEASON) => db.exec(`INSERT INTO training_date_work(team_id,season_id,tick_date,game_days,expected_rider_ids,deadline_at,status)
  VALUES('${TEAM}','${season}','${DATE}',ARRAY[-5,-4,-3,-2,-1],ARRAY['${RIDER}']::uuid[],'2026-12-23T01:00:00Z','${status}')`);

test('#9435 PGlite: med en åben kl. 24-gårsdag afvises den nye dato; lukket går den igennem', async () => {
  const db = await database();
  await setFlag(db, DATE);
  await addWork(db, 'pending');
  assert.equal(await previousOpen(db), true);
  await assert.rejects(registerNext(db), /training_previous_date_open/);
  assert.equal((await db.query(`SELECT count(*)::int n FROM training_date_work WHERE tick_date='${NEXT}'`)).rows[0].n, 0, 'intet registreret');
  for (const status of ['complete', 'needs_reconciliation']) {
    await db.exec(`UPDATE training_date_work SET status='${status}' WHERE tick_date='${DATE}'`);
    assert.equal(await previousOpen(db), false, status);
  }
  assert.equal((await registerNext(db)).rows[0].w.status, 'pending');
});

test('#9435 PGlite: ingen række for gårsdagen: holdet venter kun, hvis natten registrerer det', async () => {
  const db = await database();
  await setFlag(db, DATE);
  // Holdet ejede rytteren før datoens slutning: natten registrerer det, så det venter.
  assert.equal(await previousOpen(db), true);
  await assert.rejects(registerNext(db), /training_previous_date_open/);
  // Rytteren kom først efter 24.00: holdet trænede ikke i går og venter ikke.
  await db.exec(`UPDATE riders SET acquired_at='2026-12-22T23:00:10Z' WHERE id='${RIDER}'`);
  assert.equal(await previousOpen(db), false);
  await db.exec(`UPDATE riders SET acquired_at=NULL WHERE id='${RIDER}'`);
  // Parkeret, bank eller testhold registreres aldrig af natten.
  for (const column of ['is_bank', 'is_frozen', 'is_test_account']) {
    await db.exec(`UPDATE teams SET ${column}=true WHERE id='${TEAM}'`);
    assert.equal(await previousOpen(db), false, column);
    await db.exec(`UPDATE teams SET ${column}=NULL WHERE id='${TEAM}'`);
  }
  await db.exec(`UPDATE teams SET parked_at='2026-12-20T10:00:00Z' WHERE id='${TEAM}'`);
  assert.equal(await previousOpen(db), false, 'parkeret');
});

test('#9435 PGlite: en åben gårsdag i en anden sæson holder også den nye dato tilbage', async () => {
  const db = await database();
  await setFlag(db, DATE);
  await addWork(db, 'partial', '00000000-0000-0000-0000-000000000009');
  await assert.rejects(registerNext(db), /training_previous_date_open/);
});

test('#9435 PGlite: slukket, eller gårsdagen før tændingsdatoen: registreringen er som i dag', async () => {
  for (const flag of ['off', NEXT]) {
    const db = await database();
    await setFlag(db, flag);
    await addWork(db, 'pending');
    assert.equal(await previousOpen(db), false, flag);
    assert.equal((await registerNext(db)).rows[0].w.status, 'pending', flag);
  }
});

test('#9435 PGlite: en allerede registreret dato returneres uændret, også med åben gårsdag', async () => {
  const db = await database();
  const first = (await registerNext(db)).rows[0].w;
  await setFlag(db, DATE);
  await addWork(db, 'pending');
  assert.deepEqual((await registerNext(db)).rows[0].w, first);
});
