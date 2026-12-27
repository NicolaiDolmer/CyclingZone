// #8931 "Deltag": et managerhold, der mistede sin plads, da sæsonens grupper blev lagt, kommer selv i køen,
// når det har ryttere nok (ejer 25/12). Kører de rigtige migrationer (PGlite).
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { openPglite, transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { A, B, C, MID, NOW, RACE, S6, S7, addRiders, enter, finishRace, group, migrate, migrateStandings, requests, rider, seed, setTrainOnly, startRace, team, trainOnly } from "./__fixtures__/youthSeats8931World.js";
import { requestYouthSeat, runYouthSeatQueue, withdrawYouthSeat } from "./youthSeats.ts";
import { YOUTH_JOIN_FLAG_KEY } from "./youthJoinFlag.ts";

const closing = [];
let db;
let supabase;
let sent;
let errors;
const RULES = { groupSize: 3 };
const LATER = "2027-01-02T19:00:00Z";

before(async () => {
  db = await openPglite({ after: (fn) => closing.push(fn) }, { now: NOW });
  await migrate(db);
  await db.exec("CREATE TABLE IF NOT EXISTS public.app_config (key text PRIMARY KEY, value jsonb)");
  await migrateStandings(db);
});
after(async () => { for (const close of closing) await close(); });
beforeEach(async () => {
  await db.exec("TRUNCATE public.youth_season_standings");
  await seed(db);
  sent = []; errors = [];
  await setFlag("on");
});

const setFlag = async (stage) => {
  await db.query("INSERT INTO public.app_config(key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [YOUTH_JOIN_FLAG_KEY, JSON.stringify(stage)]);
  supabase = transport(db); // ny klient, så kontaktens korte hukommelse ikke deles
};
/** Omlægningen, der tog pladsen fra holdene. */
const lost = (teams, { status = "applied", season = S7, squad = "junior", to = null } = {}) => db.query(
  "INSERT INTO public.youth_season_runs(id,season_id,status,plan) VALUES (gen_random_uuid(),$1,$2,$3::jsonb)",
  [season, status, JSON.stringify({ moves: teams.map((t) => ({ squad, teamId: team(t), from: C, to })) })]);
const queue = (now = NOW, client = supabase) => runYouthSeatQueue({
  supabase: client, clock: () => new Date(now), rules: RULES, captureExceptionFn: (e) => errors.push(e.message),
  notify: async ({ teamId, title }) => { sent.push([Number(teamId.slice(-3)) - 100, title]); },
});
const seats = async () => (await requests(db)).map((r) => [r.team, r.status]);
const fewer = (t, count) => db.query("UPDATE public.riders SET is_retired=true WHERE id = ANY($1)", [Array.from({ length: count }, (_, i) => rider(t, i + 1))]);

test("et klart hold, der mistede pladsen, får en ny, og det får besked. Et hold, der aldrig havde en, røres ikke", async () => {
  await lost([4]);
  const result = await queue();
  assert.deepEqual(result.accepted, [{ teamId: team(4), squad: "junior", groupId: A }]);
  assert.deepEqual(await seats(), [[4, "accepted"]]);
  assert.equal((await group(db, A)).includes(4), true);
  assert.deepEqual(sent, [[4, "You're in junior group A"]]);
  await queue();
  assert.deepEqual([await seats(), sent.length, errors], [[[4, "accepted"]], 1, []], "næste gennemløb gør intet");
});

test("et hold uden ryttere nok kommer ikke i køen, men kommer med, når det har dem", async () => {
  await lost([4]);
  await fewer(4, 1);
  await queue();
  assert.deepEqual(await seats(), []);
  await addRiders(db, 4, 1, { from: 20 });
  await queue();
  assert.deepEqual(await seats(), [[4, "accepted"]]);
});

test("samme grænse som resten af Deltag: skadede tæller med, en rytter på vej væk eller for gammel gør ikke", async () => {
  await lost([4, 5, 6]);
  await db.query("INSERT INTO public.rider_condition(rider_id,injured_until) VALUES ($1,'2027-02-01')", [rider(4, 1)]);
  await db.query("UPDATE public.riders SET pending_team_id=$2 WHERE id=$1", [rider(5, 1), team(7)]);
  await db.query("UPDATE public.riders SET birthdate='2013-12-31' WHERE id=$1", [rider(6, 1)]);
  await queue();
  assert.deepEqual(await seats(), [[4, "accepted"]]);
});

test("Kun træning er et nej, og det bliver stående", async () => {
  await lost([4]);
  await setTrainOnly(db, 4);
  await queue();
  assert.deepEqual([await seats(), await trainOnly(db, 4)], [[], true]);
});

test("Kun træning, der gemmes lige før tilmeldingen, vinder over den automatiske tilmelding", async () => {
  await lost([4]);
  const late = { ...supabase, rpc: async (name, args) => {
    if (name === "auto_request_youth_seat") await setTrainOnly(db, 4);
    return supabase.rpc(name, args);
  } };
  const result = await queue(NOW, late);
  assert.deepEqual([result.accepted, await seats(), await trainOnly(db, 4), sent, errors], [[], [], true, [], []]);
});

test("fortryder manageren, efter at listen er læst, tilmeldes holdet ikke igen", async () => {
  await lost([4]);
  const late = { ...supabase, rpc: async (name, args) => {
    if (name === "auto_request_youth_seat") {
      await db.query("INSERT INTO public.youth_seat_requests(team_id,squad,season_id,status,created_at,resolved_at) VALUES ($1,'junior',$2,'withdrawn',$3,$3)", [team(4), S7, NOW]);
    }
    return supabase.rpc(name, args);
  } };
  const result = await queue(NOW, late);
  assert.deepEqual([result.accepted, await seats(), sent, errors], [[], [[4, "withdrawn"]], [], []]);
});

test("vælger et hold i køen Kun træning, får det ingen plads og tilmeldes ikke igen", async () => {
  await lost([4]);
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
  await queue(MID);
  await setTrainOnly(db, 4);
  await finishRace(db, RACE.a1);
  await queue(LATER); await queue(LATER);
  assert.deepEqual([await seats(), await trainOnly(db, 4), sent, errors], [[[4, "withdrawn"]], true, [], []]);
});

test("er alle computerhold optaget af et løb, venter holdet, og det kan fortryde uden at komme i køen igen", async () => {
  await lost([4]);
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
  await queue(MID);
  assert.deepEqual([await seats(), sent], [[[4, "waiting"]], []]);
  await withdrawYouthSeat(supabase, { teamId: team(4), squad: "junior", now: new Date(MID) });
  await finishRace(db, RACE.a1);
  await queue(LATER);
  assert.deepEqual([await seats(), sent], [[[4, "withdrawn"]], []]);
});

test("et hold, der selv har ventet, er først til pladsen", async () => {
  await lost([4]);
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
  await requestYouthSeat(supabase, { teamId: team(5), squad: "junior", now: new Date(MID), rules: RULES });
  await finishRace(db, RACE.b1); // kun computerhold 13 er færdigt, så der er én plads
  const result = await queue(LATER);
  assert.deepEqual(result.accepted.map((a) => a.teamId), [team(5)]);
  assert.deepEqual(await seats(), [[5, "accepted"], [4, "waiting"]]);
});

test("kun hold, der er med i spillet, uden plads, og kun fra denne sæsons færdige omlægning", async () => {
  await lost([4], { season: S6 }); await lost([5], { status: "restored" });
  await queue();
  assert.deepEqual(await seats(), [], "en anden sæson og en tilbagelagt omlægning tæller ikke");
  await lost([1, 6, 7, 8, 11], {});
  await db.query("UPDATE public.teams SET is_frozen=true WHERE id=$1", [team(6)]);
  await db.query("UPDATE public.teams SET parked_at=now() WHERE id=$1", [team(7)]);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(11)]);
  await queue();
  assert.deepEqual(await seats(), [[8, "accepted"]]);
});

test("et hold, der blev flyttet til en anden gruppe, og en omlægning i gang giver ingen tilmelding", async () => {
  await lost([4], { to: B });
  await queue();
  await db.exec("TRUNCATE public.youth_season_runs");
  await lost([4], { status: "riders" });
  await queue();
  assert.deepEqual(await seats(), []);
});

test("slukket, eller kun tændt for testere: ingen kommer i køen af sig selv", async () => {
  await lost([4]);
  for (const stage of ["off", "beta"]) {
    await setFlag(stage);
    const read = [];
    const spy = { ...supabase, from: (name) => { read.push(name); return supabase.from(name); } };
    await queue(NOW, spy);
    assert.deepEqual(await seats(), [], stage);
    assert.equal(read.includes("youth_season_runs"), false, stage);
    if (stage === "off") assert.deepEqual([...new Set(read)], ["app_config"], "slukket: kun kontakten læses");
  }
});

test("en fejl på ét hold stopper hverken de andre eller resten af køen", async () => {
  await lost([4, 5]);
  let first = true;
  const flaky = { ...supabase, rpc: (name, args) => (name === "auto_request_youth_seat" && first
    ? (first = false, Promise.resolve({ data: null, error: { code: "55P03", message: "lock timeout" } })) : supabase.rpc(name, args)) };
  const result = await queue(NOW, flaky);
  assert.equal(result.failed, 1);
  assert.match(errors.join(), /lock timeout/);
  assert.equal((await seats()).length, 1);
  await queue();
  assert.equal((await seats()).length, 2);
});
