// #9248: et lille hold paa den aegte databasekaede. Hver handling kalder den kode, produktionen
// kalder: Traen nu-trykket, genoptagelsen foer etapen, loebets session og aftenens afregning.
import assert from "node:assert/strict";
import { runTeamTrainingDay } from "../dailyTrainingEngine.js";
import { resolveTrainingDateReadiness, trainingDateDeadline } from "../trainingDateReadiness.js";
import { settleWholeDayPress } from "../trainNowWholeDay.js";
import { recoverInstantTrainingBeforeStage } from "../trainNowInstantRecovery7737.ts";
import { GUARD_FLAG, transport } from "./trainingRaceSlot9248Schema.js";

export const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
export const RACER = id(11), FREE = id(12), TEAM = id(2), BUYER = id(7);
export const S6 = { id: id(4), number: 6 }, S7 = { id: id(8), number: 7 };
const DIVISION = 10;

/** En dato med fem loebsdage. */
export const dateOf = (tickDate, season = S6, firstDay = 41) => ({
  tickDate, season, gameDays: [0, 1, 2, 3, 4].map((i) => firstDay + i),
  at: (time) => new Date(`${tickDate}T${time}:00Z`),
});

const copenhagenDate = (at) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" }).format(new Date(at));

export async function createWorld(db, { guard = "on", riders = [RACER, FREE], fatigue = 20 } = {}) {
  const supabase = transport(db);
  const one = async (text, values) => (await db.query(text, values)).rows;
  await db.exec(`
    INSERT INTO public.users(id,email,username) VALUES ('${id(5)}','a@example.invalid','a9248'),('${id(6)}','b@example.invalid','b9248');
    INSERT INTO public.league_divisions(id,tier,pool_index,label) VALUES (${DIVISION},1,1,'Test') ON CONFLICT DO NOTHING;
    INSERT INTO public.teams(id,user_id,name,league_division_id) VALUES ('${TEAM}','${id(5)}','Seller',${DIVISION}),('${BUYER}','${id(6)}','Buyer',${DIVISION});
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES
      ('${S6.id}',6,'active','2026-12-01','2026-12-26'),('${S7.id}',7,'upcoming','2026-12-27','2027-01-20');
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),
      ('race_day_engine_enabled','"on"'),('race_day_development_enabled','"on"'),('condition_model_v2','"on"'),
      ('condition_v2_race_date_training_day','"on"'),('fatigue_now_7801','"on"'),('training_settle_race_session','"on"'),('training_train_now_instant','"on"')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
  `);
  const setGuard = (value) => one("UPDATE public.app_config SET value=$1::jsonb WHERE key=$2", [JSON.stringify(value), GUARD_FLAG]);
  await setGuard(guard);
  for (const rider of riders) {
    await one("INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,secondary_type,potentiale,created_at,acquired_at) VALUES ($1,$2,'Test',$3,'2001-01-03','rouleur','climber',4,'2026-11-01','2026-11-01')", [rider, TEAM, rider.slice(-3)]);
    await one("INSERT INTO public.rider_derived_abilities(rider_id,climbing,time_trial,sprint,punch,endurance,cobblestone,acceleration,recovery,tactics,positioning) VALUES ($1,50,50,50,50,50,50,50,50,50,50)", [rider]);
    await one(`INSERT INTO public.rider_condition(rider_id,form,fatigue,updated_at) VALUES ($1,50,$2,'2026-12-01T20:00:00Z')
      ON CONFLICT(rider_id) DO UPDATE SET form=excluded.form,fatigue=excluded.fatigue`, [rider, fatigue]);
    await one("INSERT INTO public.training_plans(rider_id,team_id,season_id,focus,intensity) VALUES ($1,$2,$3,'tempo','normal') ON CONFLICT DO NOTHING", [rider, TEAM, S6.id]);
  }

  async function addRace(n, date, stages, { type = "single" } = {}) {
    await one("INSERT INTO public.races(id,season_id,name,league_division_id,race_type) VALUES ($1,$2,$3,$4,$5)", [id(n), date.season.id, `Race ${n}`, DIVISION, type]);
    for (const [i, { day, at }] of stages.entries()) {
      await one("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)", [id(n), i + 1, day, date.at(at).toISOString()]);
    }
    return id(n);
  }
  const enter = (raceId, rider = RACER, team = TEAM) => one("INSERT INTO public.race_entries(race_id,rider_id,team_id) VALUES ($1,$2,$3)", [raceId, rider, team]);

  async function open(date, teamId = TEAM, roster = riders) {
    const { data, error } = await supabase.rpc("register_training_date_work", {
      p_team_id: teamId, p_season_id: date.season.id, p_tick_date: date.tickDate, p_game_days: date.gameDays,
      p_expected_rider_ids: roster, p_deadline_at: trainingDateDeadline(date.tickDate).toISOString(), p_registered_at: date.at("06:00").toISOString(),
    });
    if (error) throw error;
    return data;
  }

  async function readiness(date, now) {
    const read = {};
    for (const [key, table] of Object.entries({
      stages: "race_stage_schedule", races: "races", entries: "race_entries", runs: "race_simulation_runs", results: "race_results",
      incidents: "race_incidents", loads: "training_race_loads",
    })) read[key] = await one(`SELECT * FROM public.${table}`);
    const locks = await one("SELECT rider_id, instant_entry_snapshot->'slots' AS slots FROM public.training_train_now_locks WHERE tick_date=$1 AND instant_entry_snapshot IS NOT NULL", [date.tickDate]);
    return resolveTrainingDateReadiness({
      tickDate: date.tickDate, now, riderIds: riders, ...read, frozenEntries: locks,
      races: read.races.filter((race) => race.season_id === date.season.id),
      stages: read.stages.filter((stage) => copenhagenDate(stage.scheduled_at) === date.tickDate),
    });
  }

  async function press(date, now, { timing, available = riders } = {}) {
    const [{ work }] = await one("SELECT to_jsonb(w) AS work FROM public.training_date_work w WHERE team_id=$1 AND season_id=$2 AND tick_date=$3", [TEAM, date.season.id, date.tickDate]);
    for (const rider of available) {
      await one("INSERT INTO public.training_train_now_locks(rider_id,tick_date,season_id,team_id,pressed_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        [rider, date.tickDate, date.season.id, TEAM, now.toISOString()]);
    }
    return settleWholeDayPress({
      supabase, team: { id: TEAM }, season: date.season, now, tickDate: date.tickDate, work, available,
      readiness: await readiness(date, now), pressedAt: now.toISOString(), runDay: runTeamTrainingDay,
      readReadiness: () => readiness(date, now), instant: true, ...(timing ? { timing } : {}),
    });
  }

  const recover = (date, raceId, stageNumber, now) => recoverInstantTrainingBeforeStage({
    supabase, raceId, stageNumber, seasonId: date.season.id, seasonNumber: date.season.number, now,
  });

  async function runStage(raceId, stageNumber, starters, { load = 8, status = "completed" } = {}) {
    const loads = JSON.stringify(starters.map((rider_id) => ({ rider_id, load })));
    await one("INSERT INTO public.race_simulation_runs(race_id,stage_number,seed,entrant_snapshot,input_checksum,condition_load_snapshot) VALUES ($1,$2,1,$3,2026,$4)",
      [raceId, stageNumber, JSON.stringify(starters), loads]);
    await one("SELECT public.record_training_race_load($1,$2,$3)", [raceId, stageNumber, loads]);
    for (const [i, rider] of starters.entries()) {
      await one("INSERT INTO public.race_results(race_id,stage_number,rider_id,team_id,result_type,rank) VALUES ($1,$2,$3,(SELECT team_id FROM public.riders WHERE id=$3),'stage',$4)",
        [raceId, stageNumber, rider, i + 1]);
    }
    await one("UPDATE public.races SET stages_completed=$2,status=$3 WHERE id=$1", [raceId, stageNumber, status]);
  }

  const runDay = (date, gameDay, now, args = {}) => runTeamTrainingDay({
    supabase, teamId: TEAM, seasonId: date.season.id, seasonNumber: date.season.number, now, tickDateOverride: date.tickDate,
    gameDay, dateGameDays: date.gameDays, executedBy: "assistant", eligibleRiderIds: riders, ...args,
  });

  /** #7982: loebets session straks efter etapen. */
  async function session(date, gameDay, starters, now) {
    const { unresolvedSlotsByRider } = await readiness(date, now);
    return runDay(date, gameDay, now, { eligibleRiderIds: starters, raceSessionRiderIds: new Set(starters), unresolvedSlotsByRider });
  }

  /** Aftenens afregning (trainingDateClose.js): kun klare ryttere, felterne i orden. */
  async function evening(date, now) {
    const ready = await readiness(date, now);
    if (!ready.eligibleRiderIds.length) return;
    for (const gameDay of date.gameDays) {
      await runDay(date, gameDay, now, {
        eligibleRiderIds: ready.eligibleRiderIds, unresolvedSlotsByRider: ready.unresolvedSlotsByRider,
        deadlineAt: ready.deadlineAt.toISOString(), deadlineReached: ready.deadlineReached,
      });
    }
  }

  const ticks = async (rider, season = S6) => Object.fromEntries((await one(
    "SELECT game_day,report->>'intensity' AS intensity FROM public.training_rider_ticks WHERE rider_id=$1 AND season_id=$2 ORDER BY game_day", [rider, season.id],
  )).map((row) => [row.game_day, row.intensity]));
  const status = async (date) => (await one("SELECT status FROM public.training_date_work WHERE team_id=$1 AND season_id=$2 AND tick_date=$3",
    [TEAM, date.season.id, date.tickDate]))[0]?.status;
  const condition = async (rider) => (await one("SELECT form,fatigue,injured_until FROM public.rider_condition WHERE rider_id=$1", [rider]))[0];

  /** Alt, en afregning skriver om rytterne. */
  async function outcome() {
    const out = {};
    for (const [key, text] of Object.entries({
      ticks: "SELECT rider_id,season_id,game_day,report->>'intensity' AS intensity FROM public.training_rider_ticks ORDER BY 1,2,3",
      abilities: "SELECT to_jsonb(a) AS row FROM public.rider_derived_abilities a ORDER BY rider_id",
      conditions: "SELECT rider_id,form,fatigue,injured_until FROM public.rider_condition ORDER BY 1",
      scores: "SELECT rider_id,game_day,score FROM public.rider_training_scores ORDER BY 1,2",
      settlements: "SELECT rider_id,tick_date::text,status FROM public.training_condition_settlements ORDER BY 1,2",
    })) out[key] = await one(text);
    for (const { row } of out.abilities) for (const key of Object.keys(row)) if (key.endsWith("_at")) delete row[key];
    return out;
  }

  return { db, supabase, one, setGuard, addRace, enter, open, readiness, press, recover, runStage, runDay, session, evening, ticks, status, condition, outcome };
}
