// #9339 (regel 43): maerket "Skadet: N loebsdage tilbage" er praecis det antal loebsdage,
// motoren bagefter lader rytteren hvile. Den aegte motor (runTeamTrainingDay) koerer tre
// datoer mod en database bygget af de indcheckede migrationer (PGlite). Forventningen er
// motorens egne kvitteringer i training_rider_ticks, ikke formlen, der skriver maerket.
import test from "node:test";
import assert from "node:assert/strict";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { incidentInjuryUpsertRows } from "./raceRunner.js";
import { setupTrainingChainPglite } from "./__fixtures__/trainingChain9339Schema.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const injured = id(11), healthy = id(12), team = { id: id(2) };
const raceId = id(3), season = { id: id(4), number: 6 }, user = id(5);
const riders = [injured, healthy];
const DATES = [
  { tickDate: "2026-12-05", gameDays: [41, 42, 43, 44, 45] },
  { tickDate: "2026-12-06", gameDays: [46, 47, 48, 49, 50] },
  { tickDate: "2026-12-07", gameDays: [51, 52, 53, 54, 55] },
];
const dateOf = (gameDay) => DATES.find((date) => date.gameDays.includes(gameDay)).tickDate;
const at = (tickDate) => new Date(tickDate + "T09:00:00Z");

async function seed(db) {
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
      SELECT id, '${team.id}', '${season.id}', 'tempo', 'light' FROM public.riders WHERE team_id='${team.id}';
    INSERT INTO public.races(id,season_id,name,league_division_id) VALUES ('${raceId}','${season.id}','Calendar',10);
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),('race_day_engine_enabled','true')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
  `);
  for (const { tickDate, gameDays } of DATES) for (const gameDay of gameDays) {
    await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)",
      [raceId, gameDay - 40, gameDay, tickDate + "T13:00:00Z"]);
  }
}

const writeInjury = (db, row) => db.query(
  "UPDATE public.rider_condition SET injured_until=$1, injury_cause=$2, injury_end_game_day=$3, injury_season_id=$4, injury_race_days_left=$5 WHERE rider_id=$6",
  [row.injured_until, row.injury_cause, row.injury_end_game_day, row.injury_season_id, row.injury_race_days_left, injured],
);

async function register(supabase, { tickDate, gameDays }) {
  const result = await supabase.rpc("register_training_date_work", {
    p_team_id: team.id, p_season_id: season.id, p_tick_date: tickDate, p_game_days: gameDays, p_expected_rider_ids: riders,
    p_deadline_at: new Date(at(tickDate).getTime() + 16 * 3_600_000).toISOString(), p_registered_at: at(tickDate).toISOString(),
  });
  assert.ifError(result.error);
}

const run = (supabase, { tickDate, gameDays }, gameDay) => runTeamTrainingDay({
  supabase, teamId: team.id, seasonId: season.id, seasonNumber: season.number,
  now: at(tickDate), tickDateOverride: tickDate, gameDay, dateGameDays: gameDays,
  executedBy: "assistant", eligibleRiderIds: riders,
});

const restedDays = async (db, riderId) => (await db.query(
  "SELECT game_day FROM public.training_rider_ticks WHERE rider_id=$1 AND (report->>'injured')::boolean AND report->>'intensity'='rest' ORDER BY game_day", [riderId],
)).rows.map((row) => row.game_day);
const badge = async (db) => (await db.query("SELECT injury_race_days_left AS n FROM public.rider_condition WHERE rider_id=$1", [injured])).rows[0].n ?? 0;
const snapshot = async (db) => ({
  ticks: (await db.query("SELECT rider_id, game_day, report FROM public.training_rider_ticks ORDER BY rider_id, game_day")).rows,
  condition: (await db.query("SELECT * FROM public.rider_condition ORDER BY rider_id")).rows,
});

// Et afbrudt skridt: databasen svarer ikke paa det foerste gem af `gameDay`.
function interruptedOnce(supabase, gameDay) {
  let fired = false;
  return {
    from: (table) => supabase.from(table),
    rpc(name, args) {
      if (!fired && /^commit_training/.test(name) && Number(args.p_game_day) === gameDay) {
        fired = true;
        throw new Error("test interruption");
      }
      return supabase.rpc(name, args);
    },
    get fired() { return fired; },
  };
}

// Koerer alle tre datoer og sammenligner maerket efter hver dato med de hviledage, der KOM bagefter.
async function runAndCompare(db, supabase, { expectedRest, interruptAt = null }) {
  const shown = [];
  for (const date of DATES) {
    await register(supabase, date);
    for (const gameDay of date.gameDays) {
      if (gameDay === interruptAt) {
        const before = await snapshot(db), broken = interruptedOnce(supabase, gameDay);
        await assert.rejects(() => run(broken, date, gameDay), /test interruption/);
        assert.equal(broken.fired, true, "afbrydelsen ramte motorens eget gem");
        assert.deepEqual(await snapshot(db), before, "et afbrudt skridt efterlader intet halvt");
      }
      await run(supabase, date, gameDay);
    }
    const settled = await snapshot(db);
    for (const gameDay of date.gameDays) assert.equal((await run(supabase, date, gameDay)).alreadyRan, true);
    assert.deepEqual(await snapshot(db), settled, "samme dato igen aendrer intet");
    shown.push({ after: date.gameDays.at(-1), badge: await badge(db) });
  }
  const rested = await restedDays(db, injured);
  assert.deepEqual(rested, expectedRest, "motoren hviler netop de skadede loebsdage");
  assert.deepEqual(await restedDays(db, healthy), []);
  for (const { after, badge: n } of shown) {
    assert.equal(n, rested.filter((gameDay) => gameDay > after).length, `maerket efter loebsdag ${after}`);
  }
  return shown.map((row) => row.badge);
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

for (const { name, end, badges, interruptAt } of [
  { name: "rask midt paa datoen", end: 42, badges: [0, 0, 0] },
  { name: "sidste skadede loebsdag er datoens sidste: intet maerke", end: 45, badges: [0, 0, 0] },
  { name: "en loebsdag tilbage", end: 46, badges: [1, 0, 0] },
  { name: "to loebsdage tilbage, afbrudt og genoptaget", end: 47, badges: [2, 0, 0], interruptAt: 43 },
  { name: "skade over tre datoer", end: 52, badges: [7, 2, 0] },
]) {
  test(`#9339 motor: ${name}`, async (t) => {
    const db = await setupTrainingChainPglite(t), supabase = transport(db);
    await seed(db);
    await writeInjury(db, { injured_until: dateOf(end), injury_cause: "training_overload", injury_end_game_day: end, injury_season_id: season.id, injury_race_days_left: end - 40 });
    assert.deepEqual(await runAndCompare(db, supabase, { expectedRest: range(41, end), interruptAt }), badges);
  });
}

test("#9339 loeb: et styrt skriver det antal loebsdage, motoren bagefter lader rytteren hvile", async (t) => {
  const db = await setupTrainingChainPglite(t), supabase = transport(db);
  await seed(db);
  // Styrtet sker paa loebsdag 40, dagen foer den foerste dato her. Raekken er loebets egen.
  const [row] = incidentInjuryUpsertRows({
    incidents: [{ rider_id: injured, kind: "crash", outcome: "abandon", injury_days: 1, stage_number: 1 }],
    todayStr: "2026-12-04", gameDayByStage: new Map([[1, 40]]), seasonId: season.id, seasonNumber: season.number,
  });
  await writeInjury(db, { ...row, injured_until: dateOf(row.injury_end_game_day) });
  const shownAfterRace = await badge(db);
  await runAndCompare(db, supabase, { expectedRest: range(41, row.injury_end_game_day) });
  assert.equal(shownAfterRace, (await restedDays(db, injured)).length);
  assert.equal(shownAfterRace, 6, "S6: en skadedag er seks loebsdage (140 loebsdage paa 27 datoer, rundet op)");
});
