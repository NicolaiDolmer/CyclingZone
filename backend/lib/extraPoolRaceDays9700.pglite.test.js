// #9700: a pool opened mid-season counted its race days from 0. A rider bought from another
// pool had already used those numbers, so his training could not be settled and his team's
// date never finished. Runs the real training engine and the one-off correction on real DDL.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { runNormalizedTrainingDateSweep, __resetNormalizedTrainingDateCacheForTests } from "./trainingDateClose.js";
import { gameDaySpansByDivision, NO_PRIOR_GAME_DAY } from "./trainingDateSpans.js";
import { setupTrainingChainPglite } from "./__fixtures__/trainingChain9339Schema.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const ORDINARY = 10, EXTRA = 20, SHIFT = 105;
const SEASON = { id: id(4), number: 6 };
const TEAM = id(2), OLD_TEAM = id(6), USER = id(5);
const BOUGHT = id(11), MATE_A = id(12), MATE_B = id(13), RIDERS = [BOUGHT, MATE_A, MATE_B];
const ORDINARY_RACE = id(30), EXTRA_RACE = id(31), POOL_RACE = id(40);
const DATES = ["2026-12-20", "2026-12-21", "2026-12-22"];
// Two stages a day; the race days without a stage are pure training days, as in the real calendar.
const LOCAL_STAGE_DAYS = [2, 4, 7, 9, 11, 14];
const align = await readFile(new URL("../../scripts/ops/9700-align-extra-pool-race-days.sql", import.meta.url), "utf8");
const undo = await readFile(new URL("../../scripts/ops/9700-undo-align-extra-pool-race-days.sql", import.meta.url), "utf8");
const claims = await readFile(new URL("../../database/2026-08-18-2847-season-end-idempotency.sql", import.meta.url), "utf8");

async function setup(t) {
  const db = await setupTrainingChainPglite(t);
  await db.query(claims);
  await db.query(`CREATE SCHEMA IF NOT EXISTS cyclingzone_internal;
    ALTER TABLE public.league_divisions ADD COLUMN IF NOT EXISTS overflow_season_id uuid;
    ALTER TABLE public.races ADD COLUMN IF NOT EXISTS pool_race_id uuid, ADD COLUMN IF NOT EXISTS game_day_start integer;
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES ('${SEASON.id}',6,'active','2026-11-30','2026-12-26');
    INSERT INTO public.league_divisions(id,tier,pool_index,label) VALUES (${ORDINARY},3,90,'Ordinary');
    INSERT INTO public.league_divisions(id,tier,pool_index,label,overflow_season_id) VALUES (${EXTRA},3,91,'Extra','${SEASON.id}');
    INSERT INTO public.users(id,email,username) VALUES ('${USER}','t@example.invalid','manager');
    INSERT INTO public.teams(id,user_id,name,league_division_id,is_ai) VALUES ('${TEAM}','${USER}','New',${EXTRA},false);
    INSERT INTO public.teams(id,name,league_division_id,is_ai) VALUES ('${OLD_TEAM}','Old',${ORDINARY},true);
    INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,secondary_type,potentiale)
      SELECT x::uuid,'${TEAM}','F'||x,'L','2001-01-03','rouleur','climber',4 FROM unnest(ARRAY['${RIDERS.join("','")}']) x;
    INSERT INTO public.rider_derived_abilities(rider_id,climbing,time_trial,sprint,punch,endurance,cobblestone,acceleration,recovery,tactics,positioning)
      SELECT id,50,50,50,50,50,50,50,50,50,50 FROM public.riders;
    INSERT INTO public.rider_condition(rider_id,form,fatigue,updated_at) SELECT id,50,20,'2026-12-19T20:00:00Z' FROM public.riders
      ON CONFLICT (rider_id) DO UPDATE SET form=50,fatigue=20,updated_at=excluded.updated_at;
    INSERT INTO public.training_plans(rider_id,team_id,season_id,focus,intensity) SELECT id,'${TEAM}','${SEASON.id}','tempo','hard' FROM public.riders;
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),
      ('race_day_engine_enabled','true'),('training_sweep_memory_6490','"on"') ON CONFLICT(key) DO UPDATE SET value=excluded.value;`);
  await db.query("SET session_replication_role = replica");
  for (const [race, pool] of [[ORDINARY_RACE, ORDINARY], [EXTRA_RACE, EXTRA]]) {
    await db.query(`INSERT INTO public.races(id,season_id,name,league_division_id,pool_race_id,stages,game_day_start)
      VALUES ($1,$2,'C',$3,$4,$5,$6)`, [race, SEASON.id, pool, POOL_RACE, LOCAL_STAGE_DAYS.length, pool === EXTRA ? 2 : 2 + SHIFT]);
  }
  await db.query("SET session_replication_role = origin");
  for (const [race, shift] of [[ORDINARY_RACE, SHIFT], [EXTRA_RACE, 0]]) {
    for (const [index, day] of LOCAL_STAGE_DAYS.entries()) {
      const date = DATES[Math.floor(day / 5)];
      await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)",
        [race, index + 1, day + shift, `${date}T${index % 2 ? "15" : "11"}:00:00Z`]);
    }
  }
  // The bought rider trained for his old team on the same numbers, weeks earlier.
  for (const [date, days] of [["2026-11-30", [0, 1, 2, 3, 4]], ["2026-12-01", [5, 6, 7, 8, 9]], ["2026-12-02", [10, 11, 12, 13, 14]]]) {
    for (const day of days) await db.query(`INSERT INTO public.training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report)
      VALUES ($1,$2,$3,$4,$5,$6)`, [BOUGHT, SEASON.id, day, date, OLD_TEAM,
      JSON.stringify({ rider_id: BOUGHT, condition_per_date: true, focus: "OLD-TEAM", tick_date: date, game_day: day })]);
  }
  return { db, supabase: transport(db) };
}

// The date's training days exactly as the evening sweep derives them from the calendar.
async function daysOf(db, date) {
  const { rows } = await db.query(`SELECT s.race_id, s.game_day, (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date::text AS date
    FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id WHERE r.league_division_id=${EXTRA}`);
  const prior = Math.max(NO_PRIOR_GAME_DAY, ...rows.filter((row) => row.date < date).map((row) => row.game_day));
  return gameDaySpansByDivision(rows.filter((row) => row.date === date), new Map([[EXTRA_RACE, "x"]]), new Map([["x", prior]])).get("x").gameDays;
}

const ticks = async (db) => (await db.query(`SELECT rider_id, tick_date::text d, array_agg(game_day ORDER BY game_day) g
  FROM public.training_rider_ticks WHERE tick_date>='2026-12-20' GROUP BY 1,2 ORDER BY 2,1`)).rows
  .map((row) => `${row.d} ${Number(row.rider_id.slice(-2))} ${row.g}`);
const status = async (db) => Object.fromEntries((await db.query("SELECT tick_date::text d,status FROM public.training_date_work ORDER BY 1")).rows.map((r) => [r.d, r.status]));

async function register(db, supabase, date) {
  const { error } = await supabase.rpc("register_training_date_work", { p_team_id: TEAM, p_season_id: SEASON.id, p_tick_date: date,
    p_game_days: await daysOf(db, date), p_expected_rider_ids: RIDERS,
    p_deadline_at: new Date(Date.parse(`${date}T01:00:00Z`) + 864e5).toISOString(), p_registered_at: `${date}T11:03:00Z` });
  assert.ifError(error);
}

async function sweep(db, supabase, now, dates) {
  __resetNormalizedTrainingDateCacheForTests();
  const days = new Map();
  for (const date of dates) days.set(date, await daysOf(db, date));
  return runNormalizedTrainingDateSweep({ supabase, now: new Date(now), runDay: runTeamTrainingDay,
    logger: { error() {}, info() {}, warn() {} },
    loadIndex: async () => ({ jobs: dates.map((tickDate) => ({ season: { ...SEASON }, tickDate, forceRetry: true })),
      today: "2026-12-22", activeSeasonId: SEASON.id, midnightFrom: null }),
    loadContext: async ({ tickDate }) => ({ tickDate, teams: [{ id: TEAM, league_division_id: EXTRA, is_ai: false, parked_at: null }],
      riders: RIDERS.map((rider) => ({ id: rider, team_id: TEAM, created_at: "2026-11-01T00:00:00Z", acquired_at: "2026-12-19T10:00:00Z" })),
      races: [], stages: [], runs: [], entries: [], results: [], incidents: [], loads: [], frozenEntries: [],
      candidateRiderIdsByRace: new Map(), gameDaysByDivision: new Map([[EXTRA, days.get(tickDate)]]) }),
    refreshRankings: async () => {}, dispatchAlarms: async () => ({ dates: 0, failed: 0 }) });
}

async function stuckTeam(t, { startList = false } = {}) {
  const context = await setup(t);
  const { db, supabase } = context;
  await register(db, supabase, DATES[0]);
  await register(db, supabase, DATES[1]);
  await sweep(db, supabase, "2026-12-21T19:30:00Z", DATES.slice(0, 2));
  if (startList) {
    // A start list in place, as in the live game; its own guards are not what is tested here.
    await db.query("SET session_replication_role = replica");
    await db.query("INSERT INTO public.race_entries(race_id,rider_id,team_id) VALUES ($1,$2,$3)", [EXTRA_RACE, MATE_A, TEAM]);
    await db.query("SET session_replication_role = origin");
    await db.query(`SELECT public.race_entry_days_rebuild('${EXTRA_RACE}','${TEAM}')`);
  }
  // The stages of both dates have been ridden.
  for (let stage = 1; stage <= 4; stage += 1) await db.query(`INSERT INTO public.race_simulation_runs(race_id,stage_number,seed,entrant_snapshot,input_checksum)
    VALUES ($1,$2,1,'[]',1)`, [EXTRA_RACE, stage]);
  await db.query(`INSERT INTO public.race_day_participation(rider_id,season_id,game_day,race_id,stage_number) VALUES ($1,$2,2,$3,1)`, [MATE_A, SEASON.id, EXTRA_RACE]);
  await db.query(`INSERT INTO public.training_race_loads(rider_id,race_id,stage_number,season_id,game_day,tick_date,load) VALUES ($1,$2,1,$3,2,$4,5)`,
    [MATE_A, EXTRA_RACE, SEASON.id, DATES[0]]);
  return context;
}
// A finished date where the manager pressed Train now: the receipt names the rider's race slot.
const press = (db, race = EXTRA_RACE) => db.query(`INSERT INTO public.training_train_now_locks(rider_id,tick_date,season_id,team_id,pressed_at,instant_at,instant_entry_snapshot,instant_game_days)
  VALUES ('${MATE_A}','${DATES[0]}','${SEASON.id}','${TEAM}','2026-12-20T11:10:00Z','2026-12-20T11:10:00Z',
    '{"slots":[{"raceId":"${race}","gameDay":2,"stageNumber":1}],"raceIds":["${race}"]}',ARRAY[0,1,2,3,4])`);
const run = (db, now = "2026-12-22T10:30:00Z") => db.query(`SELECT set_config('cz9700.now','${now}',false);\n${align}`);
const trained = (date, days) => RIDERS.map((rider) => `${date} ${Number(rider.slice(-2))} ${days}`);

test("the bought rider is trained on every date once the pool uses the season's own numbers", async (t) => {
  const { db, supabase } = await stuckTeam(t);
  assert.notEqual((await status(db))[DATES[0]], "complete", "the fault: his team cannot finish the date");
  assert.ok(!(await ticks(db)).some((row) => row.startsWith(`${DATES[1]} 11 `)), "the fault: no training for him");

  await run(db);
  assert.deepEqual(await daysOf(db, DATES[0]), [105, 106, 107, 108, 109]);
  await sweep(db, supabase, "2026-12-22T10:35:00Z", DATES.slice(0, 2));
  await register(db, supabase, DATES[2]);
  await sweep(db, supabase, "2026-12-22T19:30:00Z", DATES);

  assert.deepEqual(await status(db), { [DATES[0]]: "complete", [DATES[1]]: "complete", [DATES[2]]: "complete" });
  assert.deepEqual(await ticks(db), [...trained(DATES[0], [105, 106, 107, 108, 109]),
    ...trained(DATES[1], [110, 111, 112, 113, 114]), ...trained(DATES[2], [115, 116, 117, 118, 119])]);
  const { rows: reports } = await db.query("SELECT game_day, tick_date::text d, report FROM public.training_day_runs ORDER BY 1");
  assert.deepEqual(reports.map((row) => row.game_day), Array.from({ length: 15 }, (_, i) => 105 + i));
  for (const { game_day: day, d, report } of reports) {
    assert.equal(report.game_day, day);
    assert.equal(report.complete, true, `race day ${day}`);
    assert.equal(report.riders.length, 3);
    assert.ok(report.riders.every((rider) => rider.game_day === day && rider.focus !== "OLD-TEAM"), `race day ${day} on ${d}`);
  }
});

test("the correction moves every number together, keeps an archive and runs once", async (t) => {
  const { db } = await stuckTeam(t, { startList: true });
  const bound = async () => (await db.query("SELECT game_day FROM public.race_entry_days ORDER BY 1")).rows.map((row) => row.game_day);
  const boundBefore = await bound();
  assert.ok(boundBefore.length >= LOCAL_STAGE_DAYS.length);
  const before = await ticks(db);
  await press(db);
  await run(db);
  const one = async (sql) => Object.values((await db.query(sql)).rows[0])[0];
  assert.equal(await one(`SELECT game_day_start FROM public.races WHERE id='${EXTRA_RACE}'`), 107);
  assert.equal(await one(`SELECT game_day_start FROM public.races WHERE id='${ORDINARY_RACE}'`), 107, "ordinary pool untouched");
  assert.deepEqual(await bound(), boundBefore.map((day) => day + SHIFT), "the start list is bound to the new numbers only");
  assert.equal(await one("SELECT game_day FROM public.race_day_participation"), 107);
  assert.equal(await one("SELECT game_day FROM public.training_race_loads"), 107);
  assert.deepEqual((await db.query("SELECT instant_game_days g, instant_entry_snapshot s FROM public.training_train_now_locks")).rows,
    [{ g: [105, 106, 107, 108, 109], s: { slots: [{ raceId: EXTRA_RACE, gameDay: 107, stageNumber: 1 }], raceIds: [EXTRA_RACE] } }]);
  assert.equal(await one("SELECT count(*)::int FROM public.rider_training_scores WHERE tick_date>='2026-12-20' AND game_day<105"), 0);
  assert.equal(await one("SELECT count(*)::int FROM public.training_rider_ticks WHERE tick_date<'2026-12-20' AND game_day<15"), 15, "his old training stays");
  assert.equal(await one("SELECT count(*)::int FROM public.training_rider_ticks WHERE tick_date>='2026-12-20' AND (report->>'game_day')::int<>game_day"), 0);
  assert.deepEqual(await ticks(db), before.map((row) => row.replace(/[\d,]+$/, (days) => days.split(",").map((day) => Number(day) + SHIFT).join(","))));
  assert.equal(await one("SELECT count(*)::int FROM cyclingzone_internal.backup_9700_race_days WHERE source='training_rider_ticks'"),
    before.reduce((sum, row) => sum + row.split(" ")[2].split(",").length, 0));
  const after = await ticks(db);
  await run(db);
  assert.deepEqual(await ticks(db), after, "a second run writes nothing");
});

test("the correction writes nothing while a stage runs, or when a past stage is missing", async (t) => {
  const { db } = await stuckTeam(t);
  const before = await ticks(db);
  await assert.rejects(() => run(db, "2026-12-22T10:55:00Z"), /about to run/);
  await assert.rejects(() => run(db, "2026-12-22T12:00:00Z"), /not been ridden/);
  await db.query(`UPDATE public.race_stage_schedule SET game_day=game_day+1 WHERE race_id='${ORDINARY_RACE}' AND stage_number=6`);
  await assert.rejects(() => run(db), /no single forward shift/);
  assert.deepEqual(await ticks(db), before);
  assert.equal((await db.query("SELECT to_regclass('cyclingzone_internal.backup_9700_race_days') AS t")).rows[0].t, null);
});

test("the correction can be undone from the archive until something new is written", async (t) => {
  const { db, supabase } = await stuckTeam(t, { startList: true });
  const tables = ["race_stage_schedule", "races", "race_entry_days", "race_day_participation", "training_race_loads", "training_date_work",
    "training_rider_ticks", "training_day_runs", "rider_training_scores", "rider_ability_race_day_history", "training_train_now_locks"];
  await press(db);
  const snapshot = async () => {
    const all = {};
    for (const table of tables) all[table] = (await db.query(`SELECT (to_jsonb(x)-'updated_at'-'created_at')::text AS j FROM public.${table} x ORDER BY 1`)).rows.map((row) => row.j);
    return all;
  };
  const before = await snapshot();
  await run(db);
  assert.notDeepEqual(await snapshot(), before);
  await db.query(undo);
  assert.deepEqual(await snapshot(), before);

  await db.query("DROP TABLE cyclingzone_internal.backup_9700_race_days");
  await run(db);
  await sweep(db, supabase, "2026-12-22T10:35:00Z", DATES.slice(0, 2));
  await assert.rejects(() => db.query(undo), /settled since/);
});

test("the correction stops when a rider with an open date has changed, or a stage is being finalized", async (t) => {
  const { db } = await stuckTeam(t);
  const before = await ticks(db);
  await db.query(`UPDATE public.rider_condition SET form=form+3 WHERE rider_id='${BOUGHT}'`);
  await assert.rejects(() => run(db), /condition moved/);
  await db.query(`UPDATE public.rider_condition SET form=form-3 WHERE rider_id='${BOUGHT}'`);
  await db.query(`INSERT INTO public.training_train_now_locks(rider_id,tick_date,season_id,team_id,pressed_at,instant_at,instant_entry_snapshot,instant_game_days)
    VALUES ('${BOUGHT}','${DATES[0]}','${SEASON.id}','${TEAM}','2026-12-20T11:10:00Z','2026-12-20T11:10:00Z','{"slots":[],"raceIds":[]}',ARRAY[0,1,2,3,4])`);
  await assert.rejects(() => run(db), /condition moved/);
  await db.query("DELETE FROM public.training_train_now_locks");
  await press(db, ORDINARY_RACE);
  await assert.rejects(() => run(db), /race of another pool/);
  await db.query("DELETE FROM public.training_train_now_locks");
  await db.query(`UPDATE public.races SET finalize_state='{"stage":4}' WHERE id='${EXTRA_RACE}'`);
  await assert.rejects(() => run(db), /still being finalized/);
  assert.deepEqual(await ticks(db), before);
});
