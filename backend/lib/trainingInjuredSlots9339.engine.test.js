// #9339 (regel 43): prognosens skadede pas er de pas, motoren hviler.
// Den ægte motor (runTeamTrainingDay) og den ægte prognose (loadTeamFatigueForecast)
// kører mod samme database, bygget af den indcheckede migrationskæde (#9248's bro).
// PGlite altid; PostgreSQL 17 også, når RACE_SLOT_PG_PORT er sat (CI shard 2).
import test from "node:test";
import assert from "node:assert/strict";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { loadTeamFatigueForecast } from "./trainingWeekPlanForecast.js";
import { setupTrainingChainPglite, setupTrainingRaceSlotPg17 } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";

const port = process.env.RACE_SLOT_PG_PORT;
const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const injured = id(11), healthy = id(12), team = { id: id(2), league_division_id: 10 };
const raceId = id(3), season = { id: id(4), number: 6 }, user = id(5);
const tickDate = "2026-12-05", gameDays = [41, 42, 43, 44, 45], riders = [injured, healthy];
const now = new Date(tickDate + "T09:00:00Z");
const deadlineAt = new Date("2026-12-06T01:00:00Z");

const SESSIONS = ["sprint", "tempo", "threshold", "vo2max", "endurance"];
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

async function seed(db, supabase, injury, week = null) {
  await db.query(`
    INSERT INTO public.users(id,email,username) VALUES ('${user}','test@example.invalid','training_9339');
    INSERT INTO public.league_divisions(id,tier,pool_index,label) VALUES (10,1,1,'Local test') ON CONFLICT DO NOTHING;
    INSERT INTO public.teams(id,user_id,name,league_division_id) VALUES ('${team.id}','${user}','Local training team',10);
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES ('${season.id}',6,'active','2026-12-01','2026-12-21');
    INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,secondary_type,potentiale) VALUES
      ('${injured}','${team.id}','Injured','Rider','2001-01-03','rouleur','climber',4),
      ('${healthy}','${team.id}','Healthy','Rider','2001-01-03','rouleur','climber',4);
    INSERT INTO public.rider_derived_abilities(rider_id,climbing,time_trial,sprint,punch,endurance,cobblestone,acceleration,recovery,tactics,positioning)
      SELECT id,50,50,50,50,50,50,50,50,50,50 FROM public.riders WHERE team_id='${team.id}';
    INSERT INTO public.rider_condition(rider_id, form, fatigue, updated_at)
      SELECT id, 50, 20, '2026-12-04T20:00:00Z' FROM public.riders WHERE team_id='${team.id}'
      ON CONFLICT (rider_id) DO UPDATE SET form=excluded.form, fatigue=excluded.fatigue, updated_at=excluded.updated_at;
    INSERT INTO public.training_plans(rider_id,team_id,season_id,focus,intensity)
      SELECT id, '${team.id}', '${season.id}', 'tempo', 'normal' FROM public.riders WHERE team_id='${team.id}';
    INSERT INTO public.races(id,season_id,name,league_division_id) VALUES ('${raceId}','${season.id}','Calendar',10);
    INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at)
      SELECT '${raceId}', g - 40, g, '${tickDate}T13:00:00Z' FROM generate_series(41,45) g;
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),('race_day_engine_enabled','true'),('training_program_cells','"on"')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
  `);
  // Skaden som motoren selv skriver den (injuryRaceDays.js): slut-loebsdag + saeson + dato.
  await db.query(
    "UPDATE public.rider_condition SET injured_until=$1, injury_cause='training_overload', injury_end_game_day=$2, injury_season_id=$3, injury_race_days_left=$4 WHERE rider_id=$5",
    [injury.until, injury.end, season.id, injury.end - 40, injured],
  );
  if (week) {
    // Regel B (TRAINING_RULES §13.10): Week blocks on, en 'week'-plan med laast pas.
    const entry = { session: "tempo", intensity: "normal", slots: SESSIONS, lockSlot: week.lockSlot };
    await db.query("INSERT INTO public.app_config(key,value) VALUES ('training_week_priority','\"on\"') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    await db.query(
      "INSERT INTO public.training_week_plans(team_id,rider_id,plan_kind,days) VALUES ($1,$2,'week',$3)",
      [team.id, injured, JSON.stringify(Object.fromEntries(WEEKDAYS.map((day) => [day, entry])))],
    );
  }
  const result = await supabase.rpc("register_training_date_work", {
    p_team_id: team.id, p_season_id: season.id, p_tick_date: tickDate, p_game_days: gameDays,
    p_expected_rider_ids: riders, p_deadline_at: deadlineAt.toISOString(), p_registered_at: now.toISOString(),
  });
  assert.ifError(result.error);
}

const run = (supabase, gameDay) => runTeamTrainingDay({
  supabase, teamId: team.id, seasonId: season.id, seasonNumber: season.number,
  now, tickDateOverride: tickDate, gameDay, dateGameDays: gameDays,
  executedBy: "assistant", eligibleRiderIds: riders,
});

async function receipts(db, riderId) {
  const { rows } = await db.query(
    "SELECT game_day, report->>'intensity' AS intensity, (report->>'injured')::boolean AS injured FROM public.training_rider_ticks WHERE rider_id=$1 ORDER BY game_day",
    [riderId],
  );
  return rows;
}
const restedSlots = (rows) => rows.flatMap((row, slot) => (row.injured === true && row.intensity === "rest" ? [slot] : []));
const daysLeft = async (db) => (await db.query("SELECT injury_race_days_left FROM public.rider_condition WHERE rider_id=$1", [injured])).rows[0].injury_race_days_left;

const engines = [["PGlite", (t) => setupTrainingChainPglite(t)], ["PG17", (t) => setupTrainingRaceSlotPg17(t, port)]];
const scenarios = [
  { name: "skadet hele datoen", injury: { end: 50, until: "2026-12-07" }, slots: [0, 1, 2, 3, 4] },
  // Graensen end == last: skadet til og med datoens sidste loebsdag, rask fra den naeste. Maerket skal vise 0
  // (intet maerke), ikke 1 som den gamle formel.
  { name: "skadet til og med datoens sidste loebsdag (end == last): maerket er 0", injury: { end: 45, until: tickDate }, slots: [0, 1, 2, 3, 4] },
  { name: "skadet pas 1-2, rask fra pas 3", injury: { end: 42, until: tickDate }, slots: [0, 1] },
  { name: "laast pas i et skadet felt flytter til foerste raske felt (regel B)", injury: { end: 42, until: tickDate }, slots: [0, 1],
    week: { lockSlot: 0 }, focus: [null, null, "sprint", "vo2max", "endurance"], lockMovedFrom: 0 },
];

for (const [engine, setup] of engines) {
  for (const scenario of scenarios) {
    test(`#9339 ${engine}: ${scenario.name}: motorens kvitteringer = prognosens injuredSlots`, { skip: engine === "PG17" && !port }, async (t) => {
      const db = await setup(t);
      const supabase = transport(db);
      await seed(db, supabase, scenario.injury, scenario.week);

      const forecast = await loadTeamFatigueForecast({ supabase, team, seasonId: season.id, now, includeGameDayStrip: true });
      assert.equal(forecast.available, true, JSON.stringify(forecast));
      assert.deepEqual(forecast.gameDays, gameDays);
      assert.deepEqual(forecast.riders[injured].injuredSlots, scenario.slots, "prognosen");
      assert.equal(forecast.riders[healthy].injuredSlots, undefined, "rask rytter uden skadede pas");
      if (scenario.week) assert.equal(forecast.riders[injured].lockMovedFrom, scenario.lockMovedFrom, "prognosen flytter laasen");

      const left = [];
      for (const day of gameDays) { await run(supabase, day); left.push(await daysLeft(db)); }
      const rows = await receipts(db, injured);
      assert.equal(rows.length, 5);
      assert.deepEqual(restedSlots(rows), scenario.slots, "motoren hviler netop prognosens skadede pas");
      for (const [slot, row] of rows.entries()) {
        if (!scenario.slots.includes(slot)) assert.notEqual(row.intensity, "rest", `pas ${slot + 1} traener`);
        if (!scenario.slots.includes(slot) && !scenario.week) assert.equal(row.intensity, "normal", `pas ${slot + 1} traener efter planen`);
      }
      if (scenario.focus) {
        const { rows: focus } = await db.query("SELECT report->>'focus' AS focus, report->>'intensity' AS intensity FROM public.training_rider_ticks WHERE rider_id=$1 ORDER BY game_day", [injured]);
        assert.deepEqual(focus.map((row, slot) => (scenario.slots.includes(slot) ? null : row.focus)), scenario.focus, "motoren koerer det laaste pas i foerste raske felt");
      }
      assert.deepEqual(restedSlots(await receipts(db, healthy)), []);
      // Maerket (#9339 A2): tilstanden skrives, naar datoen er afregnet (efter loebsdag 45).
      // Resten er de kommende skadede loebsdage, aldrig den koerte; rask = ingen skade (skjult).
      const last = gameDays.at(-1);
      assert.equal(left.at(-1), scenario.injury.end >= last ? scenario.injury.end - last : null, "maerket efter datoen");
      if (scenario.injury.end === last) assert.equal(left.at(-1), 0, "end == last: maerket er 0 (den gamle formel gav 1)");

    });
  }
}
