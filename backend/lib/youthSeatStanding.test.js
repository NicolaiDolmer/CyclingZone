// #8931 "Deltag": et hold, der får plads midt i sæsonen, står i gruppens stilling med det samme.
// Kører den rigtige migration for ungdomsstillingen (PGlite), så reglen er den samme som efter et løb.
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { openPglite, transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { A, B, MID, NOW, RACE, S6, S7, enter, finishRace, migrate, migrateStandings, recompute, result, seed, startRace, team } from "./__fixtures__/youthSeats8931World.js";
import { joinYouthGroupsForTeam, requestYouthSeat, runYouthSeatQueue } from "./youthSeats.ts";
import { listYouthStandings } from "./youthStandings.js";
import { repairSeatStandings, showSeatInStandings } from "./youthSeatStanding.ts";
import { YOUTH_JOIN_FLAG_KEY } from "./youthJoinFlag.ts";

const closing = [];
let db;
let supabase;
const RULES = { groupSize: 3 };
const LATER = new Date("2027-01-02T19:00:00Z");

before(async () => {
  db = await openPglite({ after: (fn) => closing.push(fn) }, { now: NOW });
  await migrate(db);
  await db.exec("CREATE TABLE IF NOT EXISTS public.app_config (key text PRIMARY KEY, value jsonb)");
  await db.query("INSERT INTO public.app_config(key,value) VALUES ($1,'\"on\"') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [YOUTH_JOIN_FLAG_KEY]);
  await migrateStandings(db);
});
after(async () => { for (const close of closing) await close(); });
beforeEach(async () => {
  await db.exec("TRUNCATE public.youth_season_standings");
  await seed(db);
  supabase = transport(db);
});

const standing = (t, points, rank, { pool = A, races = 3, season = S7, squad = "junior" } = {}) => db.query(
  "INSERT INTO public.youth_season_standings(season_id,squad,league_division_id,team_id,total_points,wins,podiums,races,rank_in_pool) VALUES ($1,$2,$3,$4,$5,1,2,$6,$7)",
  [season, squad, pool, team(t), points, races, rank]);
const table = async (squad = "junior") => (await listYouthStandings({ supabase, seasonId: S7, squad }))
  .map((r) => [Number(r.team_id.slice(-3)) - 100, r.league_division_id, r.total_points, r.wins, r.podiums, r.races, r.rank_in_pool]);
const join = (t, over = {}) => requestYouthSeat(supabase, { teamId: team(t), squad: "junior", now: new Date(NOW), rules: RULES, ...over });
/** Et afgjort løb i hver gruppe, regnet ud som i spillet. A: 1 fører, så 12 og 11. B: 2, 3 og 13. */
async function afterFirstRaces() {
  for (const [t, race, rank, points] of [[1, RACE.a1, 1, 40], [12, RACE.a1, 2, 20], [11, RACE.a1, 3, 5], [2, RACE.b1, 1, 30], [3, RACE.b1, 2, 10], [13, RACE.b1, 3, 8]]) {
    await result(db, race, t, rank, points);
  }
  await recompute(db);
}
const others = (rows, ...skip) => rows.filter(([t]) => !skip.includes(t));

test("holdet står i gruppen med 0 point med det samme, og ingen andre hold ændrer sig", async () => {
  await afterFirstRaces();
  const before = await table();
  const answer = await join(4);
  assert.deepEqual([answer.status, answer.groupId, answer.replacedAiTeamId], ["accepted", A, team(11)]);
  const now = await table();
  assert.deepEqual(now.find(([t]) => t === 4), [4, A, 0, 0, 0, 0, null], "placeringen kommer ved næste løb");
  assert.deepEqual(now.find(([t]) => t === 11), [11, null, 5, 0, 1, 1, null], "computerholdet er ude af gruppen, men beholder sine resultater");
  assert.deepEqual(others(now, 4, 11), others(before, 11));
});

test("også når pladsen kommer fra køen, og når et nyt hold tilmeldes", async () => {
  await afterFirstRaces();
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
  assert.equal((await join(4, { now: new Date(MID) })).status, "waiting");
  assert.equal((await table()).some(([t]) => t === 4), false, "et ventende hold er ikke i stillingen");
  await finishRace(db, RACE.a1);
  assert.equal((await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES, notify: async () => {} })).accepted.length, 1);
  assert.deepEqual((await table()).find(([t]) => t === 4), [4, A, 0, 0, 0, 0, null]);
  await finishRace(db, RACE.b1);
  const { assigned } = await joinYouthGroupsForTeam({ supabase, team: { id: team(5) }, now: LATER, rules: RULES });
  assert.equal((await table()).find(([t]) => t === 5)?.[1], assigned.junior.leagueDivisionId);
});

test("før sæsonens første løb er der ingen stilling, og der laves heller ingen", async () => {
  await standing(12, 90, 1, { season: S6 });
  await standing(1, 40, 1, { squad: "u23" });
  assert.equal((await join(4)).status, "accepted");
  assert.deepEqual(await table(), []);
  await afterFirstRaces();
  assert.deepEqual((await table()).find(([t]) => t === 4), [4, A, 0, 0, 0, 0, 3], "truppens første løb sætter alle hold ind");
});

test("løbet når først: en rigtig placering overskrives ikke", async () => {
  await afterFirstRaces();
  await standing(4, 0, 3);
  await showSeatInStandings(supabase, { teamId: team(4), squad: "junior", seasonId: S7, groupId: A, replacedAiTeamId: null });
  assert.equal((await table()).find(([t]) => t === 4)[6], 3);
});

test("løbet bagefter: udregningen giver det samme, som hvis rækken aldrig var sat ind", async () => {
  await afterFirstRaces(); await join(4);
  await recompute(db);
  const withRow = await table();
  await db.exec("TRUNCATE public.youth_season_standings");
  await recompute(db);
  assert.deepEqual(withRow, await table());
  assert.deepEqual(withRow.find(([t]) => t === 4), [4, A, 0, 0, 0, 0, 3]);
  assert.deepEqual(withRow.find(([t]) => t === 11).slice(0, 3), [11, null, 5], "ude af gruppen er også udregningens regel");
});

test("et hold med resultater fra tidligere i sæsonen beholder dem og flyttes til sin nye gruppe", async () => {
  await afterFirstRaces();
  await standing(4, 12, 1, { pool: null });
  await join(4);
  assert.deepEqual((await table()).find(([t]) => t === 4), [4, A, 12, 1, 2, 3, null]);
});

test("et ekstra tryk ændrer intet", async () => {
  await afterFirstRaces(); await join(4);
  const once = await table();
  assert.equal((await join(4)).already, true);
  assert.deepEqual(await table(), once);
});

test("fejler stillingen, beholder holdet pladsen, og fejlen meldes", async () => {
  await afterFirstRaces();
  const errors = [];
  const broken = { ...supabase, from: (name) => {
    const query = supabase.from(name);
    if (name === "youth_season_standings") query.insert = () => Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } });
    return query;
  } };
  const answer = await requestYouthSeat(broken, { teamId: team(4), squad: "junior", now: new Date(NOW), rules: RULES, captureExceptionFn: (e) => errors.push(e.message) });
  assert.equal(answer.status, "accepted");
  assert.equal((await db.query("SELECT junior_league_division_id g FROM public.teams WHERE id=$1", [team(4)])).rows[0].g, A);
  assert.match(errors.join(), /timeout/);
  await recompute(db);
  assert.equal((await table()).find(([t]) => t === 4)?.[1], A, "næste løb retter det");
});

/** Udregningen læste holdene før byttet og skrev de gamle grupper bagefter. */
async function staleRecompute() {
  await afterFirstRaces();
  await standing(4, 12, 1, { pool: null });
  await join(4);
  await db.query("UPDATE public.youth_season_standings SET league_division_id=$1, rank_in_pool=3 WHERE team_id=$2", [A, team(11)]);
  await db.query("UPDATE public.youth_season_standings SET league_division_id=NULL, rank_in_pool=1 WHERE team_id=$1", [team(4)]);
}

test("en udregning, der kørte samtidig med byttet, rettes af køen, også når ingen venter", async () => {
  await staleRecompute();
  const before = await table();
  await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES, notify: async () => {} });
  const now = await table();
  assert.deepEqual(now.find(([t]) => t === 11), [11, null, 5, 0, 1, 1, null]);
  assert.deepEqual(now.find(([t]) => t === 4), [4, A, 12, 1, 2, 3, null]);
  assert.deepEqual(others(now, 4, 11), others(before, 4, 11), "ingen andre hold ændres");
  await recompute(db);
  const ranked = await table();
  assert.equal(await repairSeatStandings(supabase, { seasonId: S7 }), 0, "en rigtig stilling røres ikke");
  assert.deepEqual(await table(), ranked);
});

test("fik computerholdet en ny plads bagefter, bliver det stående i den gruppe", async () => {
  await afterFirstRaces(); await join(4);
  await db.query("UPDATE public.teams SET junior_league_division_id=$1 WHERE id=$2", [B, team(11)]);
  await recompute(db);
  assert.equal(await repairSeatStandings(supabase, { seasonId: S7 }), 0);
  assert.equal((await table()).find(([t]) => t === 11)[1], B);
});

test("slukket kontakt: stillingen læses og ændres ikke", async () => {
  await staleRecompute();
  const before = await table();
  await db.query("UPDATE public.app_config SET value='\"off\"' WHERE key=$1", [YOUTH_JOIN_FLAG_KEY]);
  const read = [];
  const fresh = transport(db);
  await runYouthSeatQueue({ supabase: { ...fresh, from: (name) => { read.push(name); return fresh.from(name); } }, clock: () => LATER, rules: RULES });
  await db.query("UPDATE public.app_config SET value='\"on\"' WHERE key=$1", [YOUTH_JOIN_FLAG_KEY]);
  assert.deepEqual([read, await table()], [["app_config"], before]);
});

test("en fejl i oprydningen meldes og stopper ikke køen", async () => {
  await staleRecompute();
  const errors = [];
  const broken = { ...supabase, from: (name) => {
    const query = supabase.from(name);
    if (name === "youth_season_standings") query.update = () => { throw new Error("timeout"); };
    return query;
  } };
  const result = await runYouthSeatQueue({ supabase: broken, clock: () => LATER, rules: RULES, captureExceptionFn: (e) => errors.push(e.message) });
  assert.deepEqual([result.failed, errors], [0, ["timeout"]]);
});

test("sæsonens første løb regnes ud, mens pladsen gives: køen sætter det nye hold ind i stillingen", async () => {
  const answer = await join(4);
  assert.equal(answer.status, "accepted");
  const leaver = answer.replacedAiTeamId;
  // Udregningen havde læst holdene før byttet: hold 4 mangler, og computerholdet står i sin gamle gruppe.
  await afterFirstRaces();
  await db.query("DELETE FROM public.youth_season_standings WHERE team_id=$1", [team(4)]);
  await db.query("UPDATE public.youth_season_standings SET league_division_id=$1 WHERE team_id=$2", [answer.groupId, leaver]);
  await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES, notify: async () => {} });
  const now = await table();
  assert.deepEqual(now.find(([t]) => t === 4), [4, answer.groupId, 0, 0, 0, 0, null]);
  assert.equal(now.find(([t]) => team(t) === leaver)[1], null);
  assert.equal(await repairSeatStandings(supabase, { seasonId: S7 }), 0);
});

test("før truppens første løb, og for et hold, udregningen ikke tager med, sætter køen intet ind", async () => {
  await join(4);
  assert.equal(await repairSeatStandings(supabase, { seasonId: S7 }), 0);
  assert.deepEqual(await table(), []);
  await db.query("UPDATE public.teams SET league_division_id=NULL WHERE id=$1", [team(4)]);
  await afterFirstRaces();
  assert.equal(await repairSeatStandings(supabase, { seasonId: S7 }), 0);
  assert.equal((await table()).some(([t]) => t === 4), false);
});
