// #9727 (owner 22/12): a team in a new pool trains from the date the pool is created, also before
// the pool's first race, like everyone else: "Train now", or the midnight run. The real index,
// date context, press, sweep and training engine on real DDL. Aliases only, no production data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { runNormalizedTrainingDateSweep, __resetNormalizedTrainingDateCacheForTests } from "./trainingDateClose.js";
import { dryRunTomorrowTrainingDate, loadDayCloseSpans, resolveDayCloseStatus } from "./trainingDayCloseTrigger.js";
import { loadTrainingDateContext } from "./trainingDateReadiness.js";
import { loadTrainNowDateContext } from "./trainNowDateContext.js";
import { runTrainNow } from "./trainNow.js";
import { loadTeamWeekForecast } from "./trainingWeekForecast.js";
import { fillsOneDate, fixedDateGameDays } from "./trainingFixedDateDays9727.js";
import { setupTrainingChainPglite } from "./__fixtures__/trainingChain9339Schema.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const SEASON = { id: id(4), number: 7, start_date: "2026-12-27", end_date: "2027-01-23" };
const S6 = id(5);
const ORDINARY = 10, NEW_POOL = 20, LAST_DAY_POOL = 30;
// NEW signed up on 29/12 and opened the pool; MOVED is an old team moved into it; OLD stays in an ordinary pool.
const NEW = id(1), MOVED = id(2), OLD = id(3), LAST = id(6);
const RIDERS = { [NEW]: [id(11), id(12)], [MOVED]: [id(21)], [OLD]: [id(31)], [LAST]: [id(41)] };
const CREATED = "2026-12-29T09:00:00Z";
const DAYS = { "2026-12-28": [0, 1, 2, 3, 4], "2026-12-29": [5, 6, 7, 8, 9], "2026-12-30": [10, 11, 12, 13, 14],
  "2026-12-31": [15, 16, 17, 18, 19], "2027-01-01": [20, 21, 22, 23, 24], "2027-01-02": [25, 26, 27, 28, 29], "2027-01-23": [130, 131, 132, 133, 134] };
// 00.05 Danish time after the date.
const night = (date) => new Date(Date.parse(`${date}T23:05:00Z`));
const file = async (name) => (await readFile(new URL(`../../database/${name}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const MIGRATION = "2026-12-28-9727-new-pool-trains-from-creation.sql";
// The date context, late registration, the cutover's tables and the rules for the previous date, as in production.
const CHAIN = ["2026-11-12-7982-train-now-date-context.sql", "2026-10-27-7282-bridge-date-registration.sql", "2026-11-07-7832-late-team-training-date.sql",
  "2026-08-18-2847-season-end-idempotency.sql", "2026-12-08-9302-season-cutover.sql", "2026-12-18-9435-training-midnight-from.sql", "2026-12-22-9588-midnight-safe-read.sql",
  "2026-12-22-9704-cutover-training-apart.sql", MIGRATION, MIGRATION]; // twice: idempotent

async function world(t) {
  __resetNormalizedTrainingDateCacheForTests();
  const db = await setupTrainingChainPglite(t);
  await db.query(`ALTER TABLE public.league_divisions ADD COLUMN IF NOT EXISTS overflow_season_id uuid, ADD COLUMN IF NOT EXISTS retired_at timestamptz;
    ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS comeback_at timestamptz, ADD COLUMN IF NOT EXISTS parked_at timestamptz,
      ADD COLUMN IF NOT EXISTS u23_league_division_id bigint, ADD COLUMN IF NOT EXISTS junior_league_division_id bigint,
      ADD COLUMN IF NOT EXISTS assistant_autopick_enabled boolean DEFAULT false, ADD COLUMN IF NOT EXISTS is_frozen boolean DEFAULT false;
    ALTER TABLE public.riders ADD COLUMN IF NOT EXISTS squad text DEFAULT 'senior', ADD COLUMN IF NOT EXISTS acquired_at timestamptz, ADD COLUMN IF NOT EXISTS pending_team_id uuid;
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES ('${SEASON.id}',7,'active','${SEASON.start_date}','${SEASON.end_date}');
    INSERT INTO public.league_divisions(id,tier,pool_index,label) VALUES (${ORDINARY},3,90,'Ordinary');
    INSERT INTO public.league_divisions(id,tier,pool_index,label,overflow_season_id) VALUES
      (${NEW_POOL},3,91,'New','${SEASON.id}'),(${LAST_DAY_POOL},3,92,'Last day','${SEASON.id}');
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),
      ('race_day_engine_enabled','true'),('training_train_now','"on"'),('training_condition_activation_date','"2026-12-28"'),
      ('training_midnight_from','"2026-12-28"') ON CONFLICT(key) DO UPDATE SET value=excluded.value;`);
  await db.query("CREATE TABLE IF NOT EXISTS public.admin_log(id uuid DEFAULT gen_random_uuid(), action_type text, meta jsonb, created_at timestamptz DEFAULT now())");
  for (const name of CHAIN) try { await db.query(await file(name)); } catch (error) { throw new Error(`${name}: ${error.message}`, { cause: error }); }
  await db.query(`UPDATE public.app_config SET value='"2026-12-28"' WHERE key='training_midnight_from';
    INSERT INTO public.seasons(id,number,status,start_date) VALUES ('${S6}',6,'completed','2026-11-30');
    INSERT INTO public.season_cutover_readiness(from_season_id,to_season_id,opened_at) VALUES ('${S6}','${SEASON.id}','2026-12-26T18:00:00Z');`);
  for (const [team, pool, created] of [[NEW, NEW_POOL, CREATED], [MOVED, NEW_POOL, "2026-11-01T09:00:00Z"],
    [OLD, ORDINARY, "2026-11-01T09:00:00Z"], [LAST, LAST_DAY_POOL, "2027-01-23T09:00:00Z"]]) {
    await db.query(`INSERT INTO public.teams(id,name,league_division_id,is_ai,created_at) VALUES ('${team}','T${team.slice(-2)}',${pool},false,'${created}')`);
    for (const rider of RIDERS[team]) {
      await db.query(`INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,secondary_type,potentiale,created_at)
          VALUES ('${rider}','${team}','F','L','2001-01-03','rouleur','climber',4,'${created}');
        INSERT INTO public.rider_derived_abilities(rider_id,climbing,time_trial,sprint,punch,endurance,cobblestone,acceleration,recovery,tactics,positioning)
          VALUES ('${rider}',50,50,50,50,50,50,50,50,50,50);
        INSERT INTO public.rider_condition(rider_id,form,fatigue,updated_at) VALUES ('${rider}',50,20,'${created}')
          ON CONFLICT (rider_id) DO UPDATE SET form=50,fatigue=20,updated_at=excluded.updated_at;
        INSERT INTO public.training_plans(rider_id,team_id,season_id,focus,intensity) VALUES ('${rider}','${team}','${SEASON.id}','tempo','normal');`);
    }
  }
  // The ordinary pool races every date. The new pool got its races with the pool: the first one on
  // 31/12, on the date's third race day (its earlier stage had started and was not copied), none
  // on 1/1, one on 2/1 and the season's last.
  const race = async (raceId, pool, created, stages) => {
    await db.query("SET session_replication_role = replica");
    await db.query(`INSERT INTO public.races(id,season_id,name,league_division_id,stages,created_at,race_type) VALUES ($1,$2,'R',$3,$4,$5,'stage_race')`,
      [raceId, SEASON.id, pool, stages.length, created]);
    for (const [i, [date, day]] of stages.entries()) {
      await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)", [raceId, i + 1, day, `${date}T15:00:00Z`]);
    }
    await db.query("SET session_replication_role = origin");
  };
  await race(id(50), ORDINARY, "2026-12-23T09:00:00Z", Object.entries(DAYS).map(([date, days]) => [date, days[4]]));
  await race(id(51), NEW_POOL, CREATED, [["2026-12-31", 17], ["2027-01-02", 29], ["2027-01-23", 134]]);
  const bridge = transport(db);
  const supabase = {
    async rpc(name, args) {
      const result = await bridge.rpc(name, args ?? {});
      return result.error?.code === "42883" ? { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } } : result;
    },
    from(table) {
      const query = bridge.from(table);
      return Object.assign(query, {
        // The final date's cutoff looks in admin_log, which is empty here.
        contains() { assert.equal(table, "admin_log"); return query; },
        // Only the senior scope on league_divisions, and every pool here is a senior pool.
        or(filter) { assert.equal(table, "league_divisions"); assert.match(filter, /squad/); return query; },
        async upsert(rows) {
          for (const row of rows) await db.query(`INSERT INTO public.${table}(${Object.keys(row)}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)}) ON CONFLICT DO NOTHING`, Object.values(row));
          return { error: null };
        },
      });
    },
  };
  const logger = { error() {}, info() {}, warn() {} };
  const sweep = (now) => runNormalizedTrainingDateSweep({ supabase, now, runDay: runTeamTrainingDay, loadDaySpans: loadDayCloseSpans, logger,
    refreshRankings: async () => {}, dispatchAlarms: async () => ({ dates: 0, failed: 0 }) });
  const press = (now) => runTrainNow({ supabase, now, loadDaySpans: loadDayCloseSpans, loadShortRaces: async () => [], logger,
    team: { id: NEW, league_division_id: NEW_POOL, is_ai: false, parked_at: null, created_at: CREATED }, season: { id: SEASON.id, number: 7 } });
  // rider → { date: race days with a receipt }
  const trained = async (rider) => Object.fromEntries((await db.query(`SELECT tick_date::text d, array_agg(game_day ORDER BY game_day) g
    FROM public.training_rider_ticks WHERE rider_id='${rider}' GROUP BY 1 ORDER BY 1`)).rows.map((row) => [row.d, row.g]));
  return { db, supabase, sweep, press, trained };
}
const only = (...dates) => Object.fromEntries(dates.map((date) => [date, DAYS[date]]));

test("the midnight run trains a new pool's team from the date it was created, one full date at a time", async (t) => {
  const { db, sweep, trained } = await world(t);
  for (const date of ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]) {
    const summary = await sweep(night(date));
    assert.deepEqual(summary.failures, [], date);
  }
  const all = Object.keys(DAYS).slice(0, 6);
  for (const rider of RIDERS[NEW]) assert.deepEqual(await trained(rider), only(...all.slice(1)));
  assert.deepEqual(await trained(RIDERS[MOVED][0]), only(...all.slice(1)), "not a date from before the pool existed");
  assert.deepEqual(await trained(RIDERS[OLD][0]), only(...all), "an ordinary pool is as before");
  assert.deepEqual((await db.query("SELECT DISTINCT status FROM public.training_date_work")).rows, [{ status: "complete" }]);
});

test("Train now trains the team on the pool's first date, and the night does not train it again", async (t) => {
  const { sweep, press, trained } = await world(t);
  const result = await press(new Date("2026-12-29T12:00:00Z"));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  for (const rider of RIDERS[NEW]) assert.deepEqual(await trained(rider), only("2026-12-29"));
  await sweep(night("2026-12-29"));
  for (const rider of RIDERS[NEW]) assert.deepEqual(await trained(rider), only("2026-12-29"));
});

test("Train now just after midnight waits for the night's own date, and that date is still trained", async (t) => {
  const { sweep, press, trained } = await world(t);
  const early = await press(new Date("2026-12-29T23:02:00Z")); // 00.02 on 30/12
  assert.equal(early.status, 409, JSON.stringify(early.body));
  await sweep(night("2026-12-29"));
  for (const rider of RIDERS[NEW]) assert.deepEqual(await trained(rider), only("2026-12-29"));
  assert.equal((await press(new Date("2026-12-29T23:10:00Z"))).status, 200);
  for (const rider of RIDERS[NEW]) assert.deepEqual(await trained(rider), only("2026-12-29", "2026-12-30"));
});

test("the database and the code agree on which dates every pool trains", async (t) => {
  const { db, supabase } = await world(t);
  for (let at = Date.parse("2026-12-26T12:00:00Z"); at <= Date.parse("2027-01-25T12:00:00Z"); at += 864e5) {
    const date = new Date(at).toISOString().slice(0, 10);
    const { gameDaysByDivision } = await loadTrainingDateContext({ supabase, season: { ...SEASON }, tickDate: date, loadDaySpans: loadDayCloseSpans, registeredTeamIds: [NEW] });
    for (const pool of [ORDINARY, NEW_POOL, LAST_DAY_POOL]) {
      const { rows: [{ fixed }] } = await db.query("SELECT public.training_pool_has_fixed_date($1,$2,$3) AS fixed", [pool, SEASON.id, date]);
      // The transition Sunday is the bridge date: the code gives it to every pool, the database asks for it separately.
      if (date !== SEASON.start_date) assert.equal(fixed, gameDaysByDivision.has(pool), `${date} pool ${pool}`);
    }
  }
});

test("after the changeover the final date is open for a pool that was created on it", async (t) => {
  const { db } = await world(t);
  await db.query(`UPDATE public.seasons SET status='completed' WHERE id='${SEASON.id}';
    INSERT INTO public.seasons(id,number,status,start_date) VALUES ('${id(8)}',8,'active','2027-01-24');
    INSERT INTO public.season_cutover_readiness(from_season_id,to_season_id,opened_at) VALUES ('${SEASON.id}','${id(8)}','2027-01-23T18:00:00Z');`);
  const { rows: [row] } = await db.query(`SELECT public.training_previous_date_open('${LAST}','2027-01-24') AS previous,
    public.training_outgoing_season_open('${LAST}','${id(8)}','2027-01-24') AS outgoing`);
  assert.deepEqual(row, { previous: true, outgoing: true });
});

test("a team from the last date's pool, moved by the changeover, trains that date in the night and then the new season", async (t) => {
  const { db, sweep, trained } = await world(t);
  await db.query(`UPDATE public.seasons SET status='completed' WHERE id='${SEASON.id}';
    INSERT INTO public.seasons(id,number,status,start_date) VALUES ('${id(8)}',8,'active','2027-01-24');
    INSERT INTO public.season_cutover_readiness(from_season_id,to_season_id,opened_at) VALUES ('${SEASON.id}','${id(8)}','2027-01-23T18:00:00Z');
    INSERT INTO public.season_standings(season_id,team_id,league_division_id,division) SELECT '${SEASON.id}',id,league_division_id,3 FROM public.teams;
    UPDATE public.teams SET league_division_id=${ORDINARY} WHERE id IN ('${NEW}','${MOVED}','${LAST}');
    UPDATE public.league_divisions SET retired_at='2027-01-23T18:00:00Z' WHERE id IN (${NEW_POOL},${LAST_DAY_POOL});`);
  const errors = await sweep(night("2027-01-23"));
  assert.deepEqual(errors.failures.filter((f) => f.teamId === LAST), []);
  assert.deepEqual(await trained(RIDERS[LAST][0]), only("2027-01-23"));
  const { rows: [{ open }] } = await db.query(`SELECT public.training_previous_date_open('${LAST}','2027-01-24') AS open`);
  assert.equal(open, false, "nothing holds the team back in the new season");
});

test("the warning still reports an ordinary pool whose stages are missing", async (t) => {
  const { db, supabase } = await world(t);
  await db.query(`DELETE FROM public.race_stage_schedule WHERE race_id='${id(50)}' AND game_day=14`);
  await db.query(`INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ('${id(51)}',9,14,'2026-12-30T15:00:00Z')`);
  const { breaches } = await dryRunTomorrowTrainingDate({ supabase, now: new Date("2026-12-29T12:00:00Z") });
  assert.deepEqual(breaches.map((b) => [b.divisionId, b.code]), [[String(ORDINARY), "no_span"]]);
});

test("a failed read leaves the page with the date's own stages", async (t) => {
  const { supabase } = await world(t);
  const broken = { ...supabase, from: (table) => (table === "seasons" ? (() => { throw new Error("offline"); })() : supabase.from(table)) };
  const errors = [];
  const status = await resolveDayCloseStatus({ supabase: broken, seasonId: SEASON.id, now: new Date("2027-01-23T12:00:00Z"), divisionId: LAST_DAY_POOL,
    captureExceptionFn: (error) => errors.push(error.message) });
  assert.deepEqual(status.gameDays, []);
  assert.notEqual(status.reason, "exception");
  assert.deepEqual(errors, ["offline"]);
});

test("the page finds a new pool's race days without a read of its own", async (t) => {
  const { supabase } = await world(t);
  const reads = async (divisionId) => {
    const tables = [];
    const counting = { ...supabase, from: (table) => { tables.push(table); return supabase.from(table); } };
    await resolveDayCloseStatus({ supabase: counting, seasonId: SEASON.id, now: new Date("2026-12-30T12:00:00Z"), divisionId });
    return tables;
  };
  assert.deepEqual(await reads(NEW_POOL), ["races", "race_stage_schedule"]);
});

test("a rider bought from another pool trains on, also on the new pool's first race date", async (t) => {
  const { db, sweep, trained } = await world(t);
  for (const date of ["2026-12-28", "2026-12-29", "2026-12-30"]) await sweep(night(date));
  const bought = RIDERS[OLD][0];
  await db.query("SET session_replication_role = replica");
  await db.query(`UPDATE public.riders SET team_id='${NEW}', acquired_at='2026-12-31T08:00:00Z' WHERE id='${bought}'`);
  await db.query("SET session_replication_role = origin");
  const summary = await sweep(night("2026-12-31"));
  assert.deepEqual(summary.failures, []);
  assert.deepEqual(await trained(bought), only("2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"));
});

test("press, midnight run, page and warning give the same race days on every date", async (t) => {
  const { supabase } = await world(t);
  for (const [date, days] of Object.entries(DAYS)) {
    const args = { supabase, season: { ...SEASON }, tickDate: date, loadDaySpans: loadDayCloseSpans, registeredTeamIds: [NEW] };
    const expected = date < "2026-12-29" ? undefined : days;
    assert.deepEqual((await loadTrainingDateContext(args)).gameDaysByDivision.get(NEW_POOL), expected, `sweep ${date}`);
    assert.deepEqual((await loadTrainNowDateContext({ ...args, fallback: () => assert.fail("fallback") })).gameDaysByDivision.get(NEW_POOL), expected, `press ${date}`);
    const now = new Date(`${date}T12:00:00Z`);
    assert.deepEqual((await resolveDayCloseStatus({ supabase, seasonId: SEASON.id, now, divisionId: NEW_POOL })).gameDays, expected ?? [], `page ${date}`);
    if (expected) {
      const warning = await dryRunTomorrowTrainingDate({ supabase, now: new Date(now.getTime() - 864e5) });
      assert.deepEqual(warning.breaches, [], `warning ${date}`);
    }
  }
});

test("the week ahead shows the dates before the pool's first race as training dates", async (t) => {
  const { supabase } = await world(t);
  const week = await loadTeamWeekForecast({ supabase, team: { id: NEW, league_division_id: NEW_POOL }, seasonId: SEASON.id,
    now: new Date("2026-12-29T12:00:00Z"), loadToday: async () => ({ available: true, riders: {} }) });
  assert.deepEqual(week.days.slice(1, 5).map((day) => [day.date, day.available]),
    ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"].map((date) => [date, true]));
});

test("a pool created on the season's last race date has no races, and its team still trains that date", async (t) => {
  const { supabase, sweep, trained } = await world(t);
  assert.deepEqual((await resolveDayCloseStatus({ supabase, seasonId: SEASON.id, now: new Date("2027-01-23T12:00:00Z"), divisionId: LAST_DAY_POOL })).gameDays, DAYS["2027-01-23"]);
  await sweep(night("2027-01-23"));
  assert.deepEqual(await trained(RIDERS[LAST][0]), only("2027-01-23"));
});

test("the fixed race days: season 7 on, inside the season's race dates only", () => {
  const at = (tickDate, seasonNumber = 7, seasonStartDate = "2026-12-27") => fixedDateGameDays({ seasonNumber, seasonStartDate, tickDate });
  for (const [date, days] of Object.entries(DAYS)) assert.deepEqual(at(date), days);
  assert.equal(at("2026-12-27"), null, "the transition Sunday keeps its own numbers");
  assert.equal(at("2027-01-24"), null);
  assert.equal(at("2026-12-01", 6, "2026-11-30"), null);
  assert.equal(fillsOneDate([5, 6, 7, 8, 9]), true);
  for (const days of [undefined, [], [3, 4, 5, 6, 7], [5, 6, 7], [5, 6, 7, 8, 10]]) assert.equal(fillsOneDate(days), false);
});
