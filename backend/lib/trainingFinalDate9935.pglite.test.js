// #9935 (ejer 26/12): "Jeg er uenig i, at træning fra løb skal være anderledes, bare fordi vi skifter
// sæson idag." Løbets træning afregnes efter etapen også på sæsonens sidste dato, og en fri rytter,
// der hentes senere samme dag, trænes stadig. Ægte sweep, index, context og RPC'er mod PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AT, DAYS, FINAL, file, id, LOAD_PER_DAY, receipts, register, runCutover, S6, workRow,
} from './__fixtures__/cutoverTraining9704Db.js';
import { HALF, INSTANT, NONE, openWorld, PROMOTED, RIDERS, seedFinalDay } from './__fixtures__/cutoverTraining9704Scenario.js';
import { __resetNormalizedTrainingDateCacheForTests } from './trainingDateClose.js';
import { planRaceSessionSettlement, runRaceSessionSettlement } from './trainingSettleRaceSession7982.js';

const ONE_DATE = 20 + 5 * LOAD_PER_DAY; // nulstillingen plus fem løbsdage
const RACE_DAY = DAYS[FINAL][2];
const RACE = { [NONE]: id(702), [PROMOTED]: id(703) };

async function world(t) {
  const w = await openWorld();
  t.after(() => w.db.close());
  await w.db.exec(await file('2026-11-24-8606-late-rider-training-date.sql'));
  await seedFinalDay(w);
  await w.db.exec(`INSERT INTO app_config(key,value) VALUES('training_settle_race_session','"on"') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`);
  return w;
}

/** Løbets session gemt efter etapen, som motoren gør det: midt i datoen og uden kondition. */
async function settleRace(w, team) {
  const riders = RIDERS[team];
  assert.equal((await register(w.client, { team, riders, date: FINAL, at: AT.morning })).error, null);
  for (const rider of riders) {
    await w.db.exec(`INSERT INTO training_race_loads(rider_id,race_id,stage_number,season_id,game_day,tick_date,load) VALUES('${rider}','${RACE[team]}',1,'${S6}',${RACE_DAY},'${FINAL}',2)`);
  }
  const work = await workRow(w.db, team, FINAL);
  const report = { condition_per_date: true, riders: riders.map(rider_id => ({ rider_id, game_day: RACE_DAY, intensity: 'race', race_session_7982: true,
    condition_before_date: work.opening_conditions[rider_id], condition_observed: work.opening_conditions[rider_id], expected_date_receipt_days: [], missing_evidence: [] })) };
  await w.db.query(`SELECT commit_training_date_tick('${team}','${S6}','senior',${RACE_DAY},'${FINAL}','{${DAYS[FINAL]}}','assistant',$1,'[]','[]','[]','[]','[]','[]',false,'${AT.morning}')`, [JSON.stringify(report)]);
}

for (const stopAfter of [null, 'movement', 'season_end']) {
  test(`#9935: løbets træning fra før skiftet beholdes, og natten tager kun resten (stop: ${stopAfter ?? 'intet'})`, async t => {
    const w = await world(t);
    for (const team of [NONE, PROMOTED]) await settleRace(w, team);
    for (const team of [NONE, PROMOTED]) for (const rider of RIDERS[team]) assert.deepEqual(await receipts(w.db, rider, FINAL), [RACE_DAY]);
    const cutover = { promote: [{ team: PROMOTED, pool: 1 }] };
    if (stopAfter) assert.equal((await runCutover(w.db, w.client, { ...cutover, stopAfter })).status, 'stopped');
    // Et afbrudt skift overtages først, når den gamle kørsels lås er udløbet.
    const resumed = stopAfter ? { at: '2026-12-26T16:45:00Z', openedAt: '2026-12-26T16:50:00Z' } : {};
    assert.equal((await runCutover(w.db, w.client, { ...cutover, ...resumed })).status, 'published');
    const night = await w.sweep(AT.night);
    assert.equal(night.failed, 0, JSON.stringify(night.failures));
    for (const team of [NONE, PROMOTED, HALF]) for (const rider of RIDERS[team]) await w.settled(rider, FINAL, ONE_DATE);
    await w.settled(RIDERS[INSTANT][0], FINAL, ONE_DATE);
    await w.noQuarantine();
    const { rows } = await w.db.query('SELECT count(*)::int AS n, count(consumed_at)::int AS used FROM training_race_loads');
    assert.deepEqual(rows, [{ n: 4, used: 4 }], 'hver etapes belastning er brugt');
    const count = w.ran.length;
    __resetNormalizedTrainingDateCacheForTests();
    await w.sweep(AT.nightAgain);
    assert.equal(w.ran.filter(row => row.date === FINAL).length, count);
    assert.deepEqual(w.errors, []);
  });
}

for (const [when, acquired] of [['før', AT.morning], ['efter', AT.evening]]) {
  test(`#9935: en fri rytter hentet ${when} skiftet, efter at holdets dato er åbnet, trænes samme nat`, async t => {
    const w = await world(t);
    await settleRace(w, NONE);
    const free = id(61);
    await w.db.exec(`INSERT INTO riders(id,team_id,created_at,acquired_at) VALUES('${free}',NULL,'2026-11-01T10:00:00Z',NULL);
      INSERT INTO rider_derived_abilities VALUES('${free}',50,'{}');
      INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${free}',50,60,'2026-12-24T23:05:00Z')`);
    const sign = () => w.db.exec(`UPDATE riders SET team_id='${NONE}', acquired_at='${acquired}' WHERE id='${free}'`);
    if (when === 'før') await sign();
    await runCutover(w.db, w.client);
    if (when === 'efter') await sign();
    const night = await w.sweep(AT.night);
    assert.equal(night.failed, 0, JSON.stringify(night.failures));
    assert.equal(night.admitted, 1);
    assert.deepEqual(await receipts(w.db, free, FINAL), DAYS[FINAL]);
    await w.noQuarantine();
  });
}

test('#9935: en rytter uden hold ved træningen trænes ikke', async t => {
  const w = await world(t);
  await settleRace(w, NONE);
  const [gone, stays] = RIDERS[NONE];
  await w.db.exec(await file('2026-10-19-6504-departed-training-riders.sql'));
  await runCutover(w.db, w.client);
  await w.db.exec(`UPDATE riders SET team_id=NULL WHERE id='${gone}'`);
  const night = await w.sweep(AT.night);
  assert.equal(night.failed, 0, JSON.stringify(night.failures));
  assert.deepEqual(await receipts(w.db, gone, FINAL), [RACE_DAY], 'han beholder løbets træning og får ikke mere');
  await w.settled(stays, FINAL, ONE_DATE);
});

test('#9935: den ægte afregning finder løbets ryttere på sæsonens sidste dato, og kun dem', async t => {
  const w = await world(t);
  for (const rider of RIDERS[NONE]) await w.db.exec(`INSERT INTO race_entries(race_id,rider_id,team_id) VALUES('${RACE[NONE]}','${rider}','${NONE}');
    INSERT INTO training_race_loads(rider_id,race_id,stage_number,season_id,game_day,tick_date,load) VALUES('${rider}','${RACE[NONE]}',1,'${S6}',${RACE_DAY},'${FINAL}',2)`);
  await w.db.exec(`UPDATE race_simulation_runs SET entrant_snapshot='${JSON.stringify(RIDERS[NONE].map(rider_id => ({ rider_id })))}' WHERE race_id='${RACE[NONE]}'`);
  const calls = [];
  const out = await runRaceSessionSettlement({ supabase: w.client, now: new Date('2026-12-26T14:20:00Z'), logger: { error() {} },
    isDailyTraining: async () => true, isConditionPerDate: async () => true, loadDaySpans: async () => new Map([[1, { gameDays: DAYS[FINAL] }], [2, { gameDays: DAYS[FINAL] }]]),
    runDay: async args => { calls.push(args); return { alreadyRan: false }; } });
  assert.equal(out.skipped, undefined);
  assert.equal(out.failed, 0, JSON.stringify(out.failures));
  assert.deepEqual(calls.map(call => [call.teamId, call.gameDay, [...call.eligibleRiderIds].sort(), call.tickDateOverride]), [[NONE, RACE_DAY, [...RIDERS[NONE]].sort(), FINAL]]);
});

test('#9935: en løbssession, der allerede har kvittering, planlægges aldrig igen', () => {
  const plan = planRaceSessionSettlement({ teams: [{ id: NONE, league_division_id: 1 }], riders: RIDERS[NONE].map(rider => ({ id: rider, team_id: NONE })),
    readyByDay: new Map([[RACE_DAY, RIDERS[NONE]]]), workByTeam: new Map(), receiptKeys: new Set(RIDERS[NONE].map(rider => `${rider}#${RACE_DAY}`)),
    gameDaysByDivision: new Map([[1, DAYS[FINAL]]]), dateEnd: new Date('2026-12-26T23:00:00Z') });
  assert.deepEqual(plan, []);
});
