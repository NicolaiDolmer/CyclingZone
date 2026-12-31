// #9704: the day of the season cutover, played with the real sweep, index, context and RPCs. Only
// the engine's sums are a stand-in (cutoverTraining9704Db.js). Imports nothing new in #9704, so the
// frozen golden can be written by the merge base's own code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { __resetNormalizedTrainingDateCacheForTests, runNormalizedTrainingDateSweep } from '../trainingDateClose.js';
import {
  addTeam, AT, buildDatabase, condition, DAYS, FINAL, id, LOAD_PER_DAY, receipts, register, restClient, stamp, trainDay,
} from './cutoverTraining9704Db.js';

export const NONE = id(1), HALF = id(2), INSTANT = id(3), PROMOTED = id(4), BUYER = id(5);
export const RIDERS = Object.fromEntries([NONE, HALF, INSTANT, PROMOTED, BUYER].map((team, i) => [team, [id(11 + i * 10), id(12 + i * 10)]]));

/** A database, the real sweep over it, and what the sweep did. */
export async function openWorld(options) {
  __resetNormalizedTrainingDateCacheForTests();
  const db = await buildDatabase(new PGlite(), options);
  const client = restClient(db);
  const ran = [], errors = [], argumentNames = new Set();
  const sweep = at => runNormalizedTrainingDateSweep({
    supabase: client, now: new Date(at), elapsedClock: () => 0, logger: { info() {}, warn() {}, error: (...parts) => errors.push(parts.join(' ')) },
    // The pools that race on the date, five race days each (gameDaySpansByDivision's answer).
    loadDaySpans: async ({ raceRows, todaysStages }) => new Map(todaysStages.map(stage => [
      raceRows.find(race => race.id === stage.race_id).league_division_id, { gameDays: DAYS[stage.scheduled_at.slice(0, 10)] }])),
    runDay: async args => {
      const { teamId, seasonId, tickDateOverride, gameDay, eligibleRiderIds, planSeasonId, racesByDate, now } = args;
      argumentNames.add(Object.keys(args).filter(key => args[key] != null).sort().join());
      const result = await trainDay(db, { team: teamId, season: seasonId, date: tickDateOverride, day: gameDay, riders: eligibleRiderIds, at: now.toISOString() });
      ran.push({ teamId, seasonId, date: tickDateOverride, gameDay, planSeasonId, racesByDate });
      return { alreadyRan: result.already_ran === true };
    },
    refreshRankings: async () => {}, dispatchAlarms: async () => ({ dates: 0, failed: 0 }),
  });
  const noQuarantine = async () => assert.deepEqual((await db.query(
    "SELECT team_id,tick_date::text,quarantine_evidence FROM training_date_work WHERE cardinality(quarantined_rider_ids)>0 OR status='needs_reconciliation'")).rows, []);
  const settled = async (rider, date, fatigue) => {
    assert.deepEqual(await receipts(db, rider, date), DAYS[date], `five receipts, one per race day: ${rider} ${date}`);
    if (fatigue !== undefined) assert.equal((await condition(db, rider)).fatigue, fatigue, `fatigue: ${rider}`);
  };
  return { db, client, ran, errors, argumentNames, sweep, noQuarantine, settled };
}

/** The day of the cutover: one team per way of being unfinished at 17:00. */
export async function seedFinalDay(w) {
  const { db, client } = w;
  for (const team of [NONE, HALF, INSTANT]) await addTeam(db, team, RIDERS[team]);
  await addTeam(db, PROMOTED, RIDERS[PROMOTED], { pool: 2 });
  for (const team of [HALF, INSTANT]) assert.equal((await register(client, { team, riders: RIDERS[team], date: FINAL, at: AT.morning })).error, null);
  // Half: one rider has two race days (his races), the other none.
  for (const day of DAYS[FINAL].slice(0, 2)) await trainDay(db, { team: HALF, date: FINAL, day, riders: [RIDERS[HALF][0]], at: AT.morning });
  // Instant "Train now": the first rider waits for a race and stands with a provisional state,
  // the second got all five and is settled.
  await stamp(db, { team: INSTANT, riders: RIDERS[INSTANT], date: FINAL, at: AT.morning });
  for (const day of DAYS[FINAL].slice(0, 2)) await trainDay(db, { team: INSTANT, date: FINAL, day, riders: RIDERS[INSTANT], at: AT.morning, by: 'manager' });
  for (const day of DAYS[FINAL].slice(2)) await trainDay(db, { team: INSTANT, date: FINAL, day, riders: [RIDERS[INSTANT][1]], at: AT.morning, by: 'manager' });
  assert.equal((await condition(db, RIDERS[INSTANT][0])).fatigue, 60 + 2 * LOAD_PER_DAY, 'provisional: opening + the loads so far');
  return w;
}

/** The same evening and night with no cutover: every answer and every row the code leaves behind. */
export async function playQuietNight(options) {
  const w = await openWorld(options);
  try {
    await seedFinalDay(w);
    const summaries = [];
    for (const at of [AT.evening, AT.night, AT.nightAgain]) {
      const { durationMs: _ms, ...summary } = await w.sweep(at);
      summaries.push(summary);
    }
    const rows = {};
    for (const [table, order] of [['training_date_work', 'team_id,tick_date'], ['training_rider_ticks', 'rider_id,game_day'],
      ['training_condition_settlements', 'rider_id,tick_date'], ['rider_condition', 'rider_id'], ['training_train_now_locks', 'rider_id']]) {
      rows[table] = (await w.db.query(`SELECT to_jsonb(t) - 'created_at' - 'settled_at' AS row FROM ${table} t ORDER BY ${order}`)).rows;
    }
    return { summaries, ran: w.ran, errors: w.errors, argumentNames: [...w.argumentNames], rows };
  } finally { await w.db.close(); }
}

/** One hash per part, so a difference says where it is. */
export const digest = played => Object.fromEntries(Object.entries(played).map(([part, value]) =>
  [part, createHash('sha256').update(JSON.stringify(value)).digest('hex')]));
