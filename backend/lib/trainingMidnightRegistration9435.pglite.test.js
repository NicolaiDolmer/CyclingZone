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
    ALTER TABLE app_config ADD COLUMN IF NOT EXISTS description text;`);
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
