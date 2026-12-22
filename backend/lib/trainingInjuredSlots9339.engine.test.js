// #9339 (regel 43): de pas, I dag viser som "Skadet / Hvile", er praecis de pas, motoren hviler.
// Den aegte motor (runTeamTrainingDay) koerer en dato mod en database bygget af de indcheckede
// migrationer (PGlite). Efter hver loebsdag laeser proeven det, siden faar (tilstanden og dagens
// kvitteringer), gennem skaermens egen model og sammenligner med motorens kvitteringer til sidst.
import test from "node:test";
import assert from "node:assert/strict";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { loadTeamFatigueForecast } from "./trainingWeekPlanForecast.js";
import { setupTrainingChainPglite } from "./__fixtures__/trainingChain9339Schema.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";
import { injuryTimeLeft } from "../../frontend/src/lib/training.js";
import { isInjuredOnRaceDay, injuryRaceDaysAfterRun } from "./injuryRaceDays.js";
import { coverInjured, injuryCoverage, programSlotFor, slotsWhere, INJURED, STAGE } from "../../frontend/src/components/training/r5/todayR5Model.ts";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const injured = id(11), healthy = id(12), team = { id: id(2), league_division_id: 10 };
const raceId = id(3), season = { id: id(4), number: 6 }, user = id(5);
const tickDate = "2026-12-05", gameDays = [41, 42, 43, 44, 45], riders = [injured, healthy];
const now = new Date(tickDate + "T09:00:00Z");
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
  // Skaden, som motoren selv skriver den (injuryRaceDays.js): slut-loebsdag, saeson, dato og resten.
  await db.query(
    "UPDATE public.rider_condition SET injured_until=$1, injury_cause='training_overload', injury_end_game_day=$2, injury_season_id=$3, injury_race_days_left=$4 WHERE rider_id=$5",
    [injury.until, injury.end, season.id, injury.end - 40, injured],
  );
  if (week) {
    // Regel B (TRAINING_RULES §13.10): Ugeblokke taendt, en ugeplan med et laast pas.
    const entry = { session: "tempo", intensity: "normal", slots: SESSIONS, lockSlot: week.lockSlot };
    await db.query("INSERT INTO public.app_config(key,value) VALUES ('training_week_priority','\"on\"') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    await db.query(
      "INSERT INTO public.training_week_plans(team_id,rider_id,plan_kind,days) VALUES ($1,$2,'week',$3)",
      [team.id, injured, JSON.stringify(Object.fromEntries(WEEKDAYS.map((day) => [day, entry])))],
    );
  }
  const result = await supabase.rpc("register_training_date_work", {
    p_team_id: team.id, p_season_id: season.id, p_tick_date: tickDate, p_game_days: gameDays,
    p_expected_rider_ids: riders, p_deadline_at: "2026-12-06T01:00:00.000Z", p_registered_at: now.toISOString(),
  });
  assert.ifError(result.error);
}

const run = (supabase, gameDay) => runTeamTrainingDay({
  supabase, teamId: team.id, seasonId: season.id, seasonNumber: season.number,
  now, tickDateOverride: tickDate, gameDay, dateGameDays: gameDays,
  executedBy: "assistant", eligibleRiderIds: riders,
});

const receipts = async (db, riderId) => (await db.query(
  "SELECT game_day, report->>'focus' AS focus, report->>'intensity' AS intensity, (report->>'injured')::boolean AS injured, (report->>'race_day')::boolean AS race_day FROM public.training_rider_ticks WHERE rider_id=$1 ORDER BY game_day",
  [riderId],
)).rows;
const restedSlots = (rows) => rows.flatMap((row) => (row.injured === true && row.intensity === "rest" ? [gameDays.indexOf(row.game_day)] : []));

// Det, skaermen viser lige nu: tilstandens to skadefelter og de kvitteringer, der findes.
async function shownInjured(db, riderId) {
  const { rows: [cond] } = await db.query("SELECT injured_until::text AS injured_until, injury_race_days_left FROM public.rider_condition WHERE rider_id=$1", [riderId]);
  const activities = await receipts(db, riderId);
  const plan = ["tempo", "tempo", "tempo", "tempo", "tempo"];
  const { covered } = injuryCoverage(injuryTimeLeft(cond, now), plan, activities.length ? { activities } : null, gameDays);
  return slotsWhere(coverInjured(plan, covered), (f) => f === INJURED);
}

for (const scenario of [
  { name: "skadet hele datoen", injury: { end: 50, until: "2026-12-07" }, slots: [0, 1, 2, 3, 4] },
  { name: "skadet til og med datoens sidste loebsdag", injury: { end: 45, until: tickDate }, slots: [0, 1, 2, 3, 4] },
  { name: "skadet pas 1-2, rask fra pas 3", injury: { end: 42, until: tickDate }, slots: [0, 1] },
  { name: "laast pas i et skadet felt flytter til foerste raske felt (regel B)", injury: { end: 42, until: tickDate }, slots: [0, 1],
    week: { lockSlot: 0 }, focus: ["sprint", "vo2max", "endurance"] },
]) {
  test(`#9339 motor: ${scenario.name}: skaermens skadede pas er de pas, motoren hviler`, async (t) => {
    const db = await setupTrainingChainPglite(t), supabase = transport(db);
    await seed(db, supabase, scenario.injury, scenario.week);

    if (scenario.week) {
      // Kun her sender prognosen selv hvilefelterne; de er de samme som skaermens.
      const forecast = await loadTeamFatigueForecast({ supabase, team, seasonId: season.id, now });
      assert.deepEqual(forecast.riders[injured].restSlots, scenario.slots, "prognosens hvilefelter");
      assert.equal(forecast.riders[injured].lockMovedFrom, scenario.week.lockSlot, "prognosen flytter laasen");
      // De raske pas viser det, motoren koerer (focus er kvitteringens til sidst), ikke planens raekkefoelge.
      const healthySlots = gameDays.map((_, slot) => slot).filter((slot) => !scenario.slots.includes(slot));
      assert.deepEqual(healthySlots.map((slot) => SESSIONS[programSlotFor(forecast.riders[injured], slot, true)]), scenario.focus, "skaermens raske pas");
    }
    assert.deepEqual(await shownInjured(db, injured), scenario.slots, "foer dagens foerste pas");
    for (const day of gameDays) {
      await run(supabase, day);
      assert.deepEqual(await shownInjured(db, injured), scenario.slots, `efter loebsdag ${day}: de samme pas`);
      assert.deepEqual(await shownInjured(db, healthy), [], "en rask rytter har ingen skadede pas");
    }

    const rows = await receipts(db, injured);
    assert.equal(rows.length, gameDays.length);
    assert.deepEqual(restedSlots(rows), scenario.slots, "motoren hviler netop de viste pas");
    const trained = rows.filter((_, slot) => !scenario.slots.includes(slot));
    for (const row of trained) assert.notEqual(row.intensity, "rest", `loebsdag ${row.game_day} traener`);
    if (scenario.focus) assert.deepEqual(trained.map((row) => row.focus), scenario.focus, "det laaste pas koeres i foerste raske felt");
    assert.deepEqual(restedSlots(await receipts(db, healthy)), []);
  });
}

test("#9339 motorens regel pr. loebsdag: et loeb samme dato flytter ikke skadens slut paa skaermen", () => {
  const plan = [STAGE, "tempo", "tempo", "tempo", "tempo"];
  for (let end = 41; end <= 46; end += 1) {
    const condition = { injury_end_game_day: end, injury_season_id: season.id };
    const count = injuryRaceDaysAfterRun({ endGameDay: end, lastRunGameDay: 40 });
    const engine = gameDays.flatMap((gameDay, slot) => (
      plan[slot] !== STAGE && isInjuredOnRaceDay({ condition, seasonId: season.id, gameDay, tickDate }) ? [slot] : []));
    assert.deepEqual([...injuryCoverage({ count, unit: "race_day" }, plan).covered], engine, `skadet til og med loebsdag ${end}`);
  }
});
