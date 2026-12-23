// #9704 (owner 22/12): "Spillere bestemmer selv hvornår de vil træne! Hvis de ikke træner, så
// træner spillet automatisk klokken 24 om aftenen." The season cutover runs at 17 without
// forcing, stopping or waiting for training. Every scenario runs the real sweep, index, context
// and RPCs against a real PostgreSQL; only the engine's sums are a stand-in (see the fixture).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { __resetNormalizedTrainingDateCacheForTests } from './trainingDateClose.js';
import { isOutgoingSeasonOpen, loadPlansAfterOpening, loadTodaysTrainingSeasonIds, loadTrainingCutoverState, resolveTrainNowSeason } from './trainingCutoverState9704.ts';
import { loadRaceDayStagesByRider } from './raceDayStageLookup.js';
import {
  addTeam, applyCutoverTraining, AT, DAYS, FINAL, FRIDAY, LOAD_PER_DAY, register, runCutover, S6, S7, stamp, SUNDAY, trainDay, workRow, receipts,
} from './__fixtures__/cutoverTraining9704Db.js';
import { BUYER, digest, HALF, INSTANT, NONE, openWorld, playQuietNight, PROMOTED, RIDERS, seedFinalDay } from './__fixtures__/cutoverTraining9704Scenario.js';

const START_FATIGUE = 20; // seasonFatigueReset: every rider starts the season here
const ONE_DATE = START_FATIGUE + 5 * LOAD_PER_DAY;
async function world(t, options) {
  const w = await openWorld(options);
  t.after(() => w.db.close());
  return w;
}

async function finalDay(t, options) {
  return seedFinalDay(await world(t, options));
}

const trainNowSeason = (w, team, at, activeSeason) => resolveTrainNowSeason({ supabase: w.client, activeSeason, team, now: new Date(at) });
const active6 = { id: S6, number: 6 }, active7 = { id: S7, number: 7 };

test('#9704: the cutover opens with training unfinished, and the night settles every team exactly once', async t => {
  const w = await finalDay(t);
  assert.deepEqual(await runCutover(w.db, w.client, { promote: [{ team: PROMOTED, pool: 1 }] }), { status: 'published' });
  const before = await workRow(w.db, HALF, FINAL);
  assert.equal(before.opening_conditions[RIDERS[HALF][0]].fatigue, START_FATIGUE, 'the open date starts from the new season state');
  assert.deepEqual(await receipts(w.db, RIDERS[HALF][0], FINAL), DAYS[FINAL].slice(0, 2), 'receipts from before the cutover stay');

  // 20:30: the date belongs to the player until midnight (#9435).
  await w.sweep(AT.evening);
  assert.deepEqual(w.ran, []);

  const night = await w.sweep(AT.night);
  assert.equal(night.failed, 0, JSON.stringify(night.failures));
  for (const team of [NONE, HALF, PROMOTED]) for (const rider of RIDERS[team]) await w.settled(rider, FINAL, ONE_DATE);
  // The press before the cutover gives the same numbers as no press: no load counted twice.
  await w.settled(RIDERS[INSTANT][0], FINAL, ONE_DATE);
  // Settled before the cutover: the date is closed, and the reset is his last change.
  await w.settled(RIDERS[INSTANT][1], FINAL, START_FATIGUE);
  await w.noQuarantine();
  for (const team of [NONE, HALF, INSTANT, PROMOTED]) assert.equal((await workRow(w.db, team, FINAL)).status, 'complete');
  assert.ok(w.ran.every(row => row.seasonId === S6 && row.planSeasonId === S7), 'the season that ended, with the plans the player edits now');
  assert.ok(w.ran.every(row => row.racesByDate === true), 'and the races of that date, whatever division the team is in now');

  // Every later run, also after a restart, changes nothing.
  const count = w.ran.length;
  await w.sweep(AT.nightAgain);
  __resetNormalizedTrainingDateCacheForTests();
  await w.sweep('2026-12-26T23:30:00Z');
  assert.equal(w.ran.filter(row => row.date === FINAL).length, count);
  assert.deepEqual(w.errors, []);
});

test('#9704: an older date that is still open settles after the cutover, and the final date builds on it', async t => {
  const w = await world(t, { activation: FRIDAY });
  await addTeam(w.db, HALF, RIDERS[HALF]);
  await register(w.client, { team: HALF, riders: RIDERS[HALF], date: FRIDAY, at: AT.friday });
  await trainDay(w.db, { team: HALF, date: FRIDAY, day: DAYS[FRIDAY][0], riders: RIDERS[HALF], at: AT.friday });
  await runCutover(w.db, w.client);
  const night = await w.sweep(AT.night);
  assert.equal(night.failed, 0, JSON.stringify(night.failures));
  for (const rider of RIDERS[HALF]) {
    await w.settled(rider, FRIDAY);
    await w.settled(rider, FINAL, START_FATIGUE + 10 * LOAD_PER_DAY);
  }
  await w.noQuarantine();
});

test('#9704: an older date is never registered for a team that did not have it', async t => {
  const w = await world(t, { activation: FRIDAY });
  await addTeam(w.db, HALF, RIDERS[HALF]);
  await addTeam(w.db, NONE, RIDERS[NONE]);
  await register(w.client, { team: HALF, riders: RIDERS[HALF], date: FRIDAY, at: AT.friday });
  await runCutover(w.db, w.client);
  await w.sweep(AT.night);
  assert.equal(await workRow(w.db, NONE, FRIDAY), undefined);
  for (const rider of RIDERS[NONE]) await w.settled(rider, FINAL, ONE_DATE);
});

for (const stopAfter of ['claim', 'standings', 'movement', 'season_end', 'resets', 'season_start']) {
  test(`#9704: the cutover stops after ${stopAfter}: training stays closed, and the resumed cutover loses nothing`, async t => {
    const w = await finalDay(t);
    const promote = [{ team: PROMOTED, pool: 1 }];
    assert.equal((await runCutover(w.db, w.client, { promote, stopAfter })).phase, stopAfter);
    // The process is gone. A sweep far past the claim's 30 minutes finds the season closed.
    const receiptsBefore = (await w.db.query('SELECT count(*)::int n FROM training_rider_ticks')).rows[0].n;
    const waiting = await w.sweep(AT.night);
    assert.equal(waiting.failed, 0);
    assert.ok(waiting.awaitingCutover >= 1);
    assert.deepEqual(w.ran, []);
    assert.deepEqual(w.errors, [], 'a closed season is not an error');
    // Every training write is refused by the database itself, not only by the sweep.
    const refused = /Training is waiting for season publication/;
    assert.match((await register(w.client, { team: NONE, riders: RIDERS[NONE], date: FINAL, at: AT.evening })).error.message, refused);
    await assert.rejects(trainDay(w.db, { team: HALF, date: FINAL, day: DAYS[FINAL][0], riders: [RIDERS[HALF][1]], at: AT.evening }), refused);
    await assert.rejects(w.db.exec("UPDATE training_date_work SET updated_at=now()"), refused);
    await assert.rejects(stamp(w.db, { team: NONE, riders: RIDERS[NONE], date: FINAL, at: AT.evening }), refused);
    assert.equal((await w.db.query('SELECT count(*)::int n FROM training_rider_ticks')).rows[0].n, receiptsBefore);
    assert.deepEqual(await trainNowSeason(w, { id: NONE, league_division_id: 1 }, AT.evening, active6),
      { season: active6, team: { id: NONE, league_division_id: 1 }, openingSeasonNumber: 7 });
    await w.noQuarantine();

    // A new worker takes over and opens before midnight; the night is an ordinary night.
    assert.equal((await runCutover(w.db, w.client, { promote, at: '2026-12-26T17:00:00Z', openedAt: '2026-12-26T17:05:00Z' })).status, 'published');
    const night = await w.sweep(AT.nightAgain);
    assert.equal(night.failed, 0, JSON.stringify(night.failures));
    for (const team of [NONE, HALF, PROMOTED]) for (const rider of RIDERS[team]) await w.settled(rider, FINAL, ONE_DATE);
    await w.settled(RIDERS[INSTANT][0], FINAL, ONE_DATE);
    await w.noQuarantine();
  });
}

test('#9704: the cutover opens after 02:00: the final date still settles in full', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client, { promote: [{ team: PROMOTED, pool: 1 }], at: '2026-12-27T01:30:00Z', openedAt: '2026-12-27T01:40:00Z' });
  const night = await w.sweep('2026-12-27T01:45:00Z'); // 02:45 Danish time, past the deadline
  assert.equal(night.failed, 0, JSON.stringify(night.failures));
  for (const team of [NONE, HALF, PROMOTED]) for (const rider of RIDERS[team]) await w.settled(rider, FINAL, ONE_DATE);
  await w.settled(RIDERS[INSTANT][0], FINAL, ONE_DATE);
  await w.noQuarantine();
});

test('#9704: "Train now" after the opening trains the final date in the old season, seen from the old division', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client, { promote: [{ team: PROMOTED, pool: 1 }] });
  const team = { id: PROMOTED, league_division_id: 1 };
  assert.deepEqual(await trainNowSeason(w, team, AT.evening, active7),
    { season: active6, team: { id: PROMOTED, league_division_id: 2 }, planSeasonId: S7, rosterCutoff: new Date(AT.cutover) });
  // Sunday belongs to the new season and the new division.
  assert.deepEqual(await trainNowSeason(w, team, AT.sunday, active7), { season: active7, team, afterCutover: true });

  // The press writes its receipts on the old season, and the night has nothing left to do.
  await register(w.client, { team: PROMOTED, riders: RIDERS[PROMOTED], date: FINAL, at: AT.evening });
  for (const day of DAYS[FINAL]) await trainDay(w.db, { team: PROMOTED, date: FINAL, day, riders: RIDERS[PROMOTED], at: AT.evening, by: 'manager' });
  await w.sweep(AT.night);
  assert.ok(!w.ran.some(row => row.teamId === PROMOTED), 'the night leaves the player\'s own training alone');
  for (const rider of RIDERS[PROMOTED]) await w.settled(rider, FINAL, ONE_DATE);
  await w.noQuarantine();
});

test('#9704: a promoted team\'s races on the final date are found by the date', async t => {
  const w = await finalDay(t);
  const [rider] = RIDERS[PROMOTED];
  await w.db.exec(`INSERT INTO race_results(race_id,stage_number,result_type,rider_id)
    SELECT id,1,'stage','${rider}' FROM races WHERE season_id='${S6}' AND league_division_id=2`);
  const find = raceDate => loadRaceDayStagesByRider({ supabase: w.client, teamId: PROMOTED, seasonId: S6, gameDay: DAYS[FINAL][2],
    riderIds: RIDERS[PROMOTED], withProfiles: false, raceDate });
  const before = await find(null);
  assert.deepEqual([before.error, [...before.data.keys()]], [null, [rider]]);
  assert.deepEqual((await find(FINAL)).data, before.data, 'the same answer while the team is in its division');
  await runCutover(w.db, w.client, { promote: [{ team: PROMOTED, pool: 1 }] });
  assert.deepEqual((await find(null)).data, new Map(), 'the present division does not know the race');
  assert.deepEqual((await find(FINAL)).data, before.data);
  assert.deepEqual((await find(FRIDAY)).data, new Map(), 'another date\'s race is never today\'s');
});

// The night's own rule (#6924), for the player's press as well: what began after the cutover
// belongs to the new season.
test('#9704: a team that started or came back after the cutover has nothing to train on the final date', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client);
  const team = { id: NONE, league_division_id: 1, created_at: '2026-11-01T10:00:00Z' };
  const late = '2026-12-26T18:00:00Z';
  assert.equal((await trainNowSeason(w, team, AT.evening, active7)).season.id, S6);
  for (const joined of [{ ...team, created_at: late }, { ...team, comeback_at: late }]) {
    assert.deepEqual(await trainNowSeason(w, joined, AT.evening, active7), { season: active7, team: joined, afterCutover: true });
    // The database's own answer for Sunday, and the night, agree.
    await w.db.exec(`UPDATE teams SET created_at='${joined.created_at}', comeback_at=${joined.comeback_at ? `'${joined.comeback_at}'` : 'NULL'} WHERE id='${NONE}'`);
    assert.equal(await isOutgoingSeasonOpen({ supabase: w.client, teamId: NONE, seasonId: S7, tickDate: SUNDAY }), false);
  }
  await w.sweep(AT.night);
  assert.equal(await workRow(w.db, NONE, FINAL), undefined);
  // Back during the day with the date already registered: the registered date is still his to train.
  assert.equal((await trainNowSeason(w, { id: HALF, league_division_id: 1, comeback_at: late }, AT.evening, active7)).season.id, S6);
});

test('#9704: the transition\'s own instant is a cutoff too, for the press, the database and the night', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client);
  await w.db.exec(`DELETE FROM season_end_claims; INSERT INTO admin_log(action_type,meta) VALUES('season_transition',
    '${JSON.stringify({ from_season_id: S6, transition_at: '2026-12-26T16:02:00Z' })}');
    UPDATE teams SET created_at='2026-12-26T16:03:00Z' WHERE id='${NONE}';`);
  const team = { id: NONE, league_division_id: 1, created_at: '2026-12-26T16:03:00Z' };
  assert.deepEqual(await trainNowSeason(w, team, AT.evening, active7), { season: active7, team, afterCutover: true });
  assert.deepEqual((await trainNowSeason(w, { id: HALF, league_division_id: 1 }, AT.evening, active7)).rosterCutoff, new Date('2026-12-26T16:02:00Z'));
  assert.equal(await isOutgoingSeasonOpen({ supabase: w.client, teamId: NONE, seasonId: S7, tickDate: SUNDAY }), false);
  await w.sweep(AT.night);
  assert.equal(await workRow(w.db, NONE, FINAL), undefined, 'the database never waits for a date the night does not register');
});

test('#9704: a broken transition timestamp never stops a registration', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client);
  await w.db.exec(`INSERT INTO admin_log(action_type,meta) VALUES('season_transition',
    '${JSON.stringify({ from_season_id: S6, transition_at: '2026-12-26Tbroken' })}');`);
  // NONE has no row for the final date, so the answer goes through the cutoff.
  assert.equal(await workRow(w.db, NONE, FINAL), undefined);
  const { rows } = await w.db.query('SELECT public.training_outgoing_season_open($1,$2,$3) AS open', [NONE, S7, SUNDAY]);
  assert.equal(rows[0].open, true);
  assert.equal((await w.sweep(AT.night)).failed, 0);
  assert.equal((await register(w.client, { team: NONE, riders: RIDERS[NONE], date: SUNDAY, season: S7, at: AT.nightAgain })).error, null);
});

test('#9704: today\'s receipts are on both seasons only on the day the season opened', async t => {
  const w = await finalDay(t);
  const seasons = (activeSeasonId, at) => loadTodaysTrainingSeasonIds({ supabase: w.client, activeSeasonId, now: new Date(at) });
  assert.deepEqual(await seasons(S6, AT.morning), [S6]);
  await runCutover(w.db, w.client);
  assert.deepEqual(await seasons(S7, AT.evening), [S7, S6]);
  assert.deepEqual(await seasons(S7, AT.sunday), [S7]);
});

test('#9704: the new season\'s first date waits until the old season\'s dates are closed', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client);
  const press = team => register(w.client, { team, riders: RIDERS[team], date: SUNDAY, season: S7, at: AT.nightAgain });
  const isOpen = team => isOutgoingSeasonOpen({ supabase: w.client, teamId: team, seasonId: S7, tickDate: SUNDAY });
  for (const team of [NONE, HALF, INSTANT]) {
    assert.equal(await isOpen(team), true);
    assert.match((await press(team)).error.message, /training_previous_date_open/);
    assert.equal(await workRow(w.db, team, SUNDAY, S7), undefined);
  }
  await w.sweep(AT.night);
  for (const team of [NONE, HALF, INSTANT]) {
    assert.equal(await isOpen(team), false);
    assert.equal((await press(team)).error, null);
  }
  assert.equal((await workRow(w.db, HALF, SUNDAY, S7)).opening_conditions[RIDERS[HALF][0]].fatigue, ONE_DATE, 'Sunday starts where Saturday ended');
});

test('#9704: the wait does not depend on the midnight switch', async t => {
  const w = await finalDay(t, { midnightFrom: 'off' });
  await runCutover(w.db, w.client);
  assert.match((await register(w.client, { team: NONE, riders: RIDERS[NONE], date: SUNDAY, season: S7, at: AT.nightAgain })).error.message, /training_previous_date_open/);
  // Switch off: the evening run at 20 settles the final date, as today.
  const evening = await w.sweep(AT.evening);
  assert.equal(evening.failed, 0, JSON.stringify(evening.failures));
  for (const rider of RIDERS[NONE]) await w.settled(rider, FINAL, ONE_DATE);
  assert.equal((await register(w.client, { team: NONE, riders: RIDERS[NONE], date: SUNDAY, season: S7, at: AT.nightAgain })).error, null);
});

test('#9704: a rider sold after the opening finishes the date with his old team, and his new team waits for it', async t => {
  const w = await finalDay(t);
  await addTeam(w.db, BUYER, RIDERS[BUYER]);
  await register(w.client, { team: BUYER, riders: RIDERS[BUYER], date: FINAL, at: AT.morning });
  await runCutover(w.db, w.client);
  const sold = RIDERS[HALF][0];
  await w.db.exec(`UPDATE riders SET team_id='${BUYER}', acquired_at='${AT.evening}' WHERE id='${sold}'`);
  // The buyer trains Saturday himself and is done before midnight; the sold rider is not.
  for (const day of DAYS[FINAL]) await trainDay(w.db, { team: BUYER, date: FINAL, day, riders: RIDERS[BUYER], at: AT.evening, by: 'manager' });
  assert.equal((await workRow(w.db, BUYER, FINAL)).status, 'complete');
  const sunday = () => register(w.client, { team: BUYER, riders: [...RIDERS[BUYER], sold], date: SUNDAY, season: S7, at: AT.nightAgain });
  assert.match((await sunday()).error.message, /training_previous_date_open/);
  await w.sweep(AT.night);
  await w.settled(sold, FINAL, ONE_DATE);
  assert.equal((await sunday()).error, null);
  assert.equal((await workRow(w.db, BUYER, SUNDAY, S7)).opening_conditions[sold].fatigue, ONE_DATE);
  await w.noQuarantine();
});

test('#9704: a rider sold between the claim and the opening is settled by his old team', async t => {
  const w = await finalDay(t);
  await addTeam(w.db, BUYER, RIDERS[BUYER]);
  const sold = RIDERS[HALF][0];
  await runCutover(w.db, w.client, { between: async phase => {
    if (phase === 'season_end') await w.db.exec(`UPDATE riders SET team_id='${BUYER}', acquired_at='${AT.cutover}' WHERE id='${sold}'`);
  } });
  await w.sweep(AT.night);
  await w.settled(sold, FINAL, ONE_DATE);
  await w.noQuarantine();
  // His plan followed neither team into the new season; the date keeps the one he had.
  const riders = (await w.db.query(`SELECT id,team_id FROM riders WHERE id = ANY('{${RIDERS[HALF]}}'::uuid[])`)).rows;
  const plans = await loadPlansAfterOpening({ supabase: w.client, teamId: HALF, seasonId: S6, planSeasonId: S7, riders });
  assert.deepEqual(plans.data.map(row => row.rider_id).sort(), [...RIDERS[HALF]].sort());
});

test('#9704: a plan changed or removed after the opening counts tonight', async t => {
  const w = await finalDay(t);
  await runCutover(w.db, w.client);
  const [changed, removed] = RIDERS[HALF];
  await w.db.exec(`UPDATE training_plans SET focus='sprint', intensity='easy' WHERE rider_id='${changed}' AND season_id='${S7}';
    DELETE FROM training_plans WHERE rider_id='${removed}' AND season_id='${S7}';`);
  const { data } = await loadPlansAfterOpening({ supabase: w.client, teamId: HALF, seasonId: S6, planSeasonId: S7,
    riders: RIDERS[HALF].map(rider => ({ id: rider, team_id: HALF })) });
  assert.deepEqual(data, [{ rider_id: changed, focus: 'sprint', intensity: 'easy' }]);
});

test('#9704: AI teams settle too, with their own season\'s plans, and a frozen AI team holds nobody back', async t => {
  const w = await world(t);
  await addTeam(w.db, NONE, RIDERS[NONE], { isAi: true });
  await addTeam(w.db, HALF, RIDERS[HALF]);
  await register(w.client, { team: NONE, riders: RIDERS[NONE], date: FINAL, at: AT.morning });
  await register(w.client, { team: HALF, riders: RIDERS[HALF], date: FINAL, at: AT.morning });
  await runCutover(w.db, w.client);
  // A rider bought from the AI team stands in its open date.
  await w.db.exec(`UPDATE riders SET team_id='${HALF}' WHERE id='${RIDERS[NONE][0]}'`);
  for (const day of DAYS[FINAL]) await trainDay(w.db, { team: HALF, date: FINAL, day, riders: RIDERS[HALF], at: AT.evening });
  const open = () => isOutgoingSeasonOpen({ supabase: w.client, teamId: HALF, seasonId: S7, tickDate: SUNDAY });
  assert.equal(await open(), true);
  // Frozen before the date: the night skips the AI team, so nothing may wait for it.
  const freeze = since => w.db.exec(`INSERT INTO app_config(key,value,updated_at) VALUES('ai_team_frozen_state_8614','"on"',${since}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`);
  await freeze("'2026-12-25T12:00:00Z'");
  assert.equal(await open(), false);
  // Frozen on the date itself, or at an unknown time: the night still settles the registered date.
  await freeze('NULL');
  assert.equal(await open(), true);
  await freeze("'2026-12-26T12:00:00Z'");
  assert.equal(await open(), true);
  await w.sweep(AT.night);
  assert.equal(await open(), false);
  assert.ok(w.ran.filter(row => row.teamId === NONE).every(row => row.planSeasonId === undefined));
  for (const rider of RIDERS[NONE]) await w.settled(rider, FINAL, ONE_DATE);
  await w.noQuarantine();
});

test('#9704 control: without the migration a cutover over open training would quarantine the riders', async t => {
  // Why the backend keeps the old wait until auto-migrate has run (listSeasonCutoverBlockers).
  const w = await finalDay(t, { migrated: false });
  await runCutover(w.db, w.client);
  await w.sweep(AT.night);
  assert.deepEqual((await workRow(w.db, HALF, FINAL)).quarantined_rider_ids.sort(), [...RIDERS[HALF]].sort());
});

// ── Nothing changes before a cutover runs ───────────────────────────────────

test('#9704: without a cutover the night is bit for bit the merge base\'s, before and after the migration', async () => {
  // Written by the merge base's own code (generateCutoverTraining9704Golden.mjs), never by this branch.
  const { sourceCommit, ...frozen } = JSON.parse(await readFile(new URL('./__fixtures__/cutoverTraining9704.golden.json', import.meta.url), 'utf8'));
  assert.match(sourceCommit, /^[0-9a-f]{40}$/);
  const before = await playQuietNight({ migrated: false }), after = await playQuietNight({ migrated: true });
  assert.deepEqual(after, before);
  assert.deepEqual(digest(before), frozen);
  assert.equal(before.rows.training_rider_ticks.length, 40, 'the replay really trains four teams');
});

test('#9704: without a cutover the database and the press answer as before the migration', async t => {
  const answers = async migrated => {
    const w = await finalDay(t, { migrated });
    return [
      (await register(w.client, { team: NONE, riders: RIDERS[NONE], date: SUNDAY, season: S7, at: AT.sunday })).error,
      await trainNowSeason(w, { id: NONE, league_division_id: 1 }, AT.evening, active6),
    ];
  };
  assert.deepEqual(await answers(true), await answers(false));
});

test('#9704: before the migration the backend knows it, and an unreadable answer is never a guess', async t => {
  const w = await world(t, { migrated: false });
  assert.equal(await loadTrainingCutoverState(w.client), null);
  assert.equal(await isOutgoingSeasonOpen({ supabase: w.client, teamId: NONE, seasonId: S7, tickDate: SUNDAY }), false);
  await applyCutoverTraining(w.db);
  assert.deepEqual(await loadTrainingCutoverState(w.client), { supported: true });
  await assert.rejects(loadTrainingCutoverState({ rpc: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }), /timeout/);
  await assert.rejects(loadTrainingCutoverState({ rpc: async () => ({ data: null, error: null }) }), /invalid answer/);
});

test('#9704: the new functions are for the backend only', async t => {
  const { db } = await world(t);
  const { rows } = await db.query(`SELECT role, fn, has_function_privilege(role, fn, 'EXECUTE') AS allowed
    FROM unnest(ARRAY['anon','authenticated','service_role']) role,
      unnest(ARRAY['public.training_cutover_state()','public.training_outgoing_season_open(uuid,uuid,date)','public.season_cutover_training_handoff()']) fn`);
  for (const row of rows) assert.equal(row.allowed, row.role === 'service_role' && !row.fn.includes('handoff'), `${row.role} ${row.fn}`);
});
