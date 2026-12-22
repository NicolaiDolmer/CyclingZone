// #9700 (regel 43): et nyt hold i en pulje, hvis loebsdage begynder ved 0, koeber en rytter, der
// allerede har brugt de samme dagsnumre paa sit gamle hold. Den aegte motor koerer mod en database
// bygget af de indcheckede migrationer (PGlite). Forventningen er motorens egne kvitteringer:
// resten af holdet traener og goeres op, og kun den ene rytter tages ud af datoen.
import test from "node:test";
import assert from "node:assert/strict";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { setupTrainingChainPglite } from "./__fixtures__/trainingChain9339Schema.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const moved = id(11), mateA = id(12), mateB = id(13);
const newTeam = id(2), oldTeam = id(6), raceId = id(3), season = { id: id(4), number: 6 }, user = id(5);
const riders = [moved, mateA, mateB];
const DATE = "2026-12-21", GAME_DAYS = [5, 6, 7, 8, 9];
const now = new Date(DATE + "T19:00:00Z");

async function seed(db) {
  await db.query(`
    INSERT INTO public.users(id,email,username) VALUES ('${user}','test@example.invalid','training_9700');
    INSERT INTO public.league_divisions(id,tier,pool_index,label) VALUES (10,1,1,'Local test') ON CONFLICT DO NOTHING;
    INSERT INTO public.teams(id,user_id,name,league_division_id) VALUES ('${newTeam}','${user}','New team',10);
    INSERT INTO public.teams(id,name,league_division_id,is_ai) VALUES ('${oldTeam}','Old team',10,true);
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES ('${season.id}',6,'active','2026-11-30','2026-12-26');
    INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,secondary_type,potentiale) VALUES
      ('${moved}','${newTeam}','Moved','Rider','2001-01-03','rouleur','climber',4),
      ('${mateA}','${newTeam}','Mate','One','2001-01-03','rouleur','climber',4),
      ('${mateB}','${newTeam}','Mate','Two','2001-01-03','rouleur','climber',4);
    INSERT INTO public.rider_derived_abilities(rider_id,climbing,time_trial,sprint,punch,endurance,cobblestone,acceleration,recovery,tactics,positioning)
      SELECT id,50,50,50,50,50,50,50,50,50,50 FROM public.riders;
    INSERT INTO public.rider_condition(rider_id, form, fatigue, updated_at)
      SELECT id, 50, 20, '2026-12-20T20:00:00Z' FROM public.riders
      ON CONFLICT (rider_id) DO UPDATE SET form=excluded.form, fatigue=excluded.fatigue, updated_at=excluded.updated_at;
    INSERT INTO public.training_plans(rider_id,team_id,season_id,focus,intensity)
      SELECT id, '${newTeam}', '${season.id}', 'tempo', 'light' FROM public.riders;
    INSERT INTO public.races(id,season_id,name,league_division_id) VALUES ('${raceId}','${season.id}','Calendar',10);
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),('race_day_engine_enabled','true')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
  `);
  for (const gameDay of GAME_DAYS) {
    await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)",
      [raceId, gameDay, gameDay, DATE + "T13:00:00Z"]);
  }
}

// De dagsnumre, rytteren brugte paa en anden dato (samme moenster som i produktion: dag 6 mangler).
async function usedEarlier(db, { teamId, days }) {
  for (const [gameDay, tickDate] of days) {
    await db.query("INSERT INTO public.training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) VALUES ($1,$2,$3,$4,$5,$6)",
      [moved, season.id, gameDay, tickDate, teamId, JSON.stringify({ rider_id: moved, condition_per_date: true })]);
  }
}
const OLD_DAYS = [[5, "2026-11-30"], [7, "2026-12-01"], [8, "2026-12-01"], [9, "2026-12-01"]];

async function register(supabase) {
  const result = await supabase.rpc("register_training_date_work", {
    p_team_id: newTeam, p_season_id: season.id, p_tick_date: DATE, p_game_days: GAME_DAYS, p_expected_rider_ids: riders,
    p_deadline_at: "2026-12-22T01:00:00Z", p_registered_at: DATE + "T11:03:00Z",
  });
  assert.ifError(result.error);
}
const run = (supabase, gameDay) => runTeamTrainingDay({
  supabase, teamId: newTeam, seasonId: season.id, seasonNumber: season.number,
  now, tickDateOverride: DATE, gameDay, dateGameDays: GAME_DAYS, executedBy: "assistant", eligibleRiderIds: riders,
});
const ticks = async (db, riderId) => (await db.query(
  "SELECT game_day FROM public.training_rider_ticks WHERE rider_id=$1 AND tick_date=$2 ORDER BY game_day", [riderId, DATE])).rows.map((r) => r.game_day);
const settled = async (db) => (await db.query(
  "SELECT rider_id FROM public.training_condition_settlements WHERE tick_date=$1 AND status='complete' ORDER BY rider_id", [DATE])).rows.map((r) => r.rider_id);
const work = async (db) => (await db.query("SELECT * FROM public.training_date_work WHERE team_id=$1 AND tick_date=$2", [newTeam, DATE])).rows[0];
const all = async (db) => ({
  ticks: (await db.query("SELECT rider_id,game_day,tick_date,team_id,report FROM public.training_rider_ticks ORDER BY rider_id,game_day")).rows,
  condition: (await db.query("SELECT * FROM public.rider_condition ORDER BY rider_id")).rows,
  work: await work(db),
});

test("#9700 motor: en tilkoebt rytter med brugte dagsnumre stopper ikke resten af holdet", async (t) => {
  const db = await setupTrainingChainPglite(t), supabase = transport(db);
  await seed(db);
  await usedEarlier(db, { teamId: oldTeam, days: OLD_DAYS });
  const before = (await db.query("SELECT form,fatigue FROM public.rider_condition WHERE rider_id=$1", [moved])).rows[0];
  await register(supabase);
  for (const gameDay of GAME_DAYS) await run(supabase, gameDay);

  assert.deepEqual(await ticks(db, mateA), GAME_DAYS);
  assert.deepEqual(await ticks(db, mateB), GAME_DAYS);
  assert.deepEqual(await settled(db), [mateA, mateB], "form og traethed er gjort op for holdkammeraterne");
  assert.deepEqual(await ticks(db, moved), [], "rytteren faar ingen halv dato");
  assert.deepEqual((await db.query("SELECT form,fatigue FROM public.rider_condition WHERE rider_id=$1", [moved])).rows[0], before);
  const row = await work(db);
  assert.deepEqual(row.quarantined_rider_ids, [moved]);
  assert.equal(row.status, "needs_reconciliation", "datoen er faerdig og proeves ikke igen");
  assert.equal(row.quarantine_evidence[0].reason, "race_days_used_on_previous_team");

  const after = await all(db);
  for (const gameDay of GAME_DAYS) assert.equal((await run(supabase, gameDay)).alreadyRan, true);
  assert.deepEqual(await all(db), after, "samme dato igen aendrer intet");
});

test("#9700 motor: en dato, der allerede staar halvt faerdig, goeres faerdig bagefter", async (t) => {
  const db = await setupTrainingChainPglite(t), supabase = transport(db);
  await seed(db);
  await register(supabase);
  // Produktionens tilstand 21/12: dag 5 er skrevet for holdkammeraterne, og saa stoppede datoen.
  const mates = [mateA, mateB];
  await runTeamTrainingDay({ supabase, teamId: newTeam, seasonId: season.id, seasonNumber: season.number, now,
    tickDateOverride: DATE, gameDay: 5, dateGameDays: GAME_DAYS, executedBy: "assistant", eligibleRiderIds: mates });
  await usedEarlier(db, { teamId: oldTeam, days: OLD_DAYS });
  for (const gameDay of GAME_DAYS) await run(supabase, gameDay);
  assert.deepEqual(await ticks(db, mateA), GAME_DAYS);
  assert.deepEqual(await settled(db), mates);
  assert.equal((await work(db)).status, "needs_reconciliation");
});

test("#9700 motor: kvitteringer fra samme hold med en anden dato er stadig en haard fejl", async (t) => {
  const db = await setupTrainingChainPglite(t), supabase = transport(db);
  await seed(db);
  await usedEarlier(db, { teamId: newTeam, days: OLD_DAYS });
  await register(supabase);
  await run(supabase, 5);
  await assert.rejects(() => run(supabase, 6), /requires completed earlier game days/);
  assert.deepEqual((await work(db)).quarantined_rider_ids, []);
});

test("#9700 motor: en rytter uden overlap traener som foer", async (t) => {
  const db = await setupTrainingChainPglite(t), supabase = transport(db);
  await seed(db);
  await usedEarlier(db, { teamId: oldTeam, days: [[1, "2026-11-30"], [104, "2026-12-19"]] });
  await register(supabase);
  for (const gameDay of GAME_DAYS) await run(supabase, gameDay);
  assert.deepEqual(await ticks(db, moved), GAME_DAYS);
  assert.equal((await work(db)).status, "complete");
});
