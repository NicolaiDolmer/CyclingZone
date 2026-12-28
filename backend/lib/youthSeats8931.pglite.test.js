// #8931 "Deltag": databasens regler for ungdomspladser på den ægte databasekæde (PGlite).
// Samtidighed prøves i youthSeats8931.pg17.test.js.
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { openPglite } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import {
  A, B, C, D, FLOOR, MID, MIN, NOW, RACE, S6, S7, addRace, addRiders, autoRequest, enter, entered, finishRace, group, migrate, request, requests, rider,
  seed, setTrainOnly, settle, startRace, startable, team, trainOnly, waiting, withdraw,
} from "./__fixtures__/youthSeats8931World.js";
import { pgSupabase } from "./testdb/pgSupabase.ts";
import { setTeamSquadTrainOnly } from "./youthRaceOptOut.ts";

let db;
const closing = [];
before(async () => {
  db = await openPglite({ after: (fn) => closing.push(fn) }, { now: NOW });
  await migrate(db);
});
after(async () => { for (const close of closing) await close(); });
beforeEach(() => seed(db));

/** Alle computerhold i juniorgrupperne er med i et etapeløb, der er i gang. */
async function stageRacesUnderWay() {
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
}

test("et klart hold får pladsen med det samme i gruppen med flest computerhold", async () => {
  const r = await request(db, 4, { order: [team(12), team(11)] });
  assert.deepEqual(r, { status: "accepted", groupId: A, replacedAiTeamId: team(12) });
  assert.deepEqual(await group(db, A), [1, 4, 11]);
  assert.deepEqual(await group(db, B), [2, 3, 13]);
  assert.deepEqual(await requests(db), [{ squad: "junior", pool: A, status: "accepted", reason: null, team: 4, out: 12 }]);
});

test("det første computerhold i rækkefølgen viger; et ukendt computerhold viger sidst", async () => {
  assert.equal((await request(db, 4, { order: [team(11)] })).replacedAiTeamId, team(11));
  assert.equal((await request(db, 5, { order: [] })).status, "accepted");
});

test("computerholdets udtagelser i ikke-startede ungdomsløb ryddes, og managerens løb i andre trupper røres ikke", async () => {
  await enter(db, RACE.a1, 11); await enter(db, RACE.a2, 11, 2); await enter(db, RACE.a2, 1);
  await request(db, 4, { order: [team(11), team(12)] });
  assert.deepEqual(await entered(db, RACE.a1), []);
  assert.deepEqual(await entered(db, RACE.a2), [1]);
});

test("junior og U23 er hver for sig", async () => {
  await addRiders(db, 4, 6, { squad: "u23", from: 11, birthdate: "2010-05-05" });
  await request(db, 4);
  assert.deepEqual(await group(db, D, "u23"), [14, 15, 16]);
  assert.equal((await request(db, 4, { squad: "u23", order: [team(16)] })).groupId, D);
  assert.deepEqual(await group(db, D, "u23"), [4, 14, 15]);
});

const WAITING = { status: "waiting", groupId: null };
const lose = (t, i = 1) => db.query("UPDATE public.riders SET is_retired=true WHERE id=$1", [rider(t, i)]);

test("under 6 ryttere: holdet tilmeldes og venter, og får pladsen, når det har 6", async () => {
  await lose(4);
  assert.deepEqual(await request(db, 4), WAITING);
  const [open] = await waiting(db);
  assert.deepEqual(await settle(db, open), WAITING);
  assert.deepEqual(await group(db, A), [1, 11, 12]);
  await addRiders(db, 4, 1, { from: 7 });
  assert.equal((await settle(db, open)).status, "accepted");
});

test("et hold med under 6 ryttere springes over, men beholder sin plads i rækken", async () => {
  await lose(4);
  await request(db, 4, { now: "2026-12-29T12:01:00Z" });
  assert.equal((await request(db, 5, { now: "2026-12-29T12:02:00Z" })).status, "accepted", "spærrer ikke for det næste hold");
  await stageRacesUnderWay();
  await request(db, 6, { now: "2027-01-01T12:01:00Z" }); await request(db, 7, { now: "2027-01-01T12:02:00Z" });
  assert.equal((await request(db, 8, { now: "2027-01-01T12:03:00Z" })).groupId, null, "alt er fyldt");
  await addRiders(db, 4, 1, { from: 7 });
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(5)]);
  const queue = await waiting(db);
  assert.equal((await settle(db, queue.at(-1), { now: MID })).status, "waiting", "hold 4 har ventet længst");
  assert.equal((await settle(db, queue[0], { now: MID })).status, "accepted");
});

for (const [why, sql] of [
  ["pensioneret", "UPDATE public.riders SET is_retired=true WHERE id=$1"],
  ["på vej til et andet hold", `UPDATE public.riders SET pending_team_id='${team(5)}' WHERE id=$1`],
  ["for gammel til truppen", "UPDATE public.riders SET birthdate='2013-12-31' WHERE id=$1"],
  ["uden fødselsdato", "UPDATE public.riders SET birthdate=NULL WHERE id=$1"],
  ["i en anden trup", "UPDATE public.riders SET squad='u23' WHERE id=$1"],
]) test(`en rytter tæller ikke med: ${why}`, async () => {
  await db.query(sql, [rider(4, 1)]);
  assert.equal(await startable(db, 4), 5);
});

test("skadede ryttere tæller med: 6 på truppen er nok, også når alle er skadet (ejer 23/12)", async () => {
  for (let n = 1; n <= 6; n += 1) {
    await db.query("INSERT INTO public.rider_condition(rider_id,injured_until) VALUES ($1,'2027-01-20') ON CONFLICT (rider_id) DO UPDATE SET injured_until=EXCLUDED.injured_until", [rider(4, n)]);
  }
  assert.equal((await request(db, 4)).status, "accepted");
});

test("dobbelt tryk giver samme svar og kun én plads", async () => {
  await request(db, 4);
  const again = await request(db, 4);
  assert.deepEqual(again, { status: "accepted", groupId: A, already: true });
  assert.equal((await requests(db)).length, 1);
  assert.equal((await group(db, A)).length, 3);
});

test("et etapeløb i gang afbrydes aldrig: tilmeldingen venter og giver plads bagefter", async () => {
  await stageRacesUnderWay();
  assert.deepEqual(await request(db, 4, { now: MID }), { status: "waiting", groupId: A });
  assert.deepEqual(await group(db, A), [1, 11, 12]);
  assert.deepEqual(await entered(db, RACE.a1), [11, 12]);
  const [open] = await waiting(db);
  assert.equal((await settle(db, open, { now: MID })).status, "waiting");
  await finishRace(db, RACE.a1);
  assert.deepEqual(await settle(db, open, { now: "2027-01-02T19:00:00Z", order: [team(11)] }), { status: "accepted", groupId: A, replacedAiTeamId: team(11) });
  assert.deepEqual(await entered(db, RACE.a1), [11, 12], "feltet i det kørte løb er uændret");
});

test("et computerhold uden for etapeløbet kan vige med det samme", async () => {
  await enter(db, RACE.a1, 11); await startRace(db, RACE.a1);
  assert.equal((await request(db, 4, { now: MID, order: [team(11), team(12)] })).replacedAiTeamId, team(12));
});

test("et løb, hvis starttid er passeret eller er lige om lidt, tæller som startet", async () => {
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  assert.equal((await request(db, 4, { now: "2026-12-31T17:59:30Z" })).status, "waiting");
});

test("inden for fem minutter før start kan pladsen stadig gives", async () => {
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12);
  assert.equal((await request(db, 4, { now: "2026-12-31T17:55:00Z" })).status, "accepted");
});

test("et løb i en lukket gruppe bliver aldrig kørt og holder ikke på et computerhold; er det begyndt, gør det", async () => {
  const left = "00000000-0000-0000-0000-000000000698";
  await addRace(db, left, "junior", C, ["2026-12-28T18:00:00Z"], 1);
  await enter(db, left, 11);
  assert.equal((await request(db, 4, { order: [team(11)] })).replacedAiTeamId, team(11));
  await seed(db);
  await addRace(db, left, "junior", C, ["2026-12-28T18:00:00Z", "2026-12-29T18:00:00Z"], 1);
  await enter(db, left, 11); await startRace(db, left);
  assert.equal((await request(db, 4, { order: [team(11)] })).replacedAiTeamId, team(12));
});

test("når ingen kan vige nu, vælges gruppen, der først bliver fri", async () => {
  await stageRacesUnderWay();
  await db.query("UPDATE public.race_stage_schedule SET scheduled_at='2027-01-04T18:00:00Z' WHERE race_id=$1 AND stage_number=3", [RACE.a1]);
  assert.equal((await request(db, 4, { now: MID })).groupId, B);
});

test("en gruppe kan ikke have flere ventende end computerhold, og så er der fuldt", async () => {
  await stageRacesUnderWay();
  const got = [];
  for (const t of [4, 5, 6]) got.push((await request(db, t, { now: MID })).groupId);
  assert.deepEqual(got.sort(), [A, A, B]);
  assert.deepEqual(await request(db, 7, { now: MID }), WAITING);
  assert.equal((await requests(db)).length, 4);
});

test("er alt fyldt, får den, der har ventet længst, den næste ledige plads i en hvilken som helst gruppe", async () => {
  for (const t of [4, 5, 6]) await request(db, t);
  assert.deepEqual(await request(db, 7, { now: "2026-12-29T12:01:00Z" }), WAITING);
  assert.deepEqual(await request(db, 8, { now: "2026-12-29T12:02:00Z" }), WAITING);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(2)]);
  const [first, second] = await waiting(db);
  assert.deepEqual(await settle(db, second), WAITING);
  assert.deepEqual(await settle(db, first), { status: "accepted", groupId: B, replacedAiTeamId: null });
  assert.deepEqual(await settle(db, second), WAITING);
});

test("et nyt hold springer ikke over den fælles kø, når en plads lige er blevet fri", async () => {
  for (const t of [4, 5, 6, 7]) await request(db, t);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(2)]);
  assert.deepEqual(await request(db, 8, { now: "2026-12-29T12:01:00Z" }), WAITING);
});

test("er der ikke længere plads i den lovede gruppe, søges der i de andre", async () => {
  await stageRacesUnderWay();
  assert.equal((await request(db, 4, { now: MID })).groupId, A);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=ANY($1)", [[team(11), team(12)]]);
  await db.query("UPDATE public.teams SET junior_league_division_id=$1 WHERE id=ANY($2)", [A, [team(5), team(6)]]);
  await finishRace(db, RACE.b1);
  assert.equal((await settle(db, (await waiting(db))[0], { now: "2027-01-02T19:00:00Z" })).groupId, B);
});

test("den, der har ventet længst i gruppen, får pladsen først", async () => {
  await enter(db, RACE.b1, 12, 2); // efter a1 kan kun hold 11 vige
  await stageRacesUnderWay();
  for (const t of [4, 5, 6]) await request(db, t, { now: `2027-01-01T12:0${t}:00Z` });
  const inA = (await db.query("SELECT id, team_id FROM public.youth_seat_requests WHERE league_division_id=$1 ORDER BY created_at", [A])).rows;
  await finishRace(db, RACE.a1);
  const late = "2027-01-02T19:00:00Z";
  assert.equal((await settle(db, inA[1].id, { now: late })).status, "waiting");
  assert.equal((await settle(db, inA[0].id, { now: late })).status, "accepted");
  await finishRace(db, RACE.b1);
  assert.equal((await settle(db, inA[1].id, { now: late })).status, "accepted");
});

test("en plads, der bliver fri i en anden gruppe, går til den, der har ventet længst, ikke til et nyt hold", async () => {
  await stageRacesUnderWay();
  assert.equal((await request(db, 4, { now: MID })).groupId, A);
  await finishRace(db, RACE.b1); // hold 13 i B kan vige nu, men hold 4 er lovet A, hvor alle kører endnu
  const later = { now: "2027-01-01T13:00:00Z" };
  assert.equal((await request(db, 5, later)).status, "waiting", "et nyt hold springer ikke over");
  const [first, second] = await waiting(db);
  assert.equal((await settle(db, second, later)).status, "waiting", "heller ikke, hvis det bliver prøvet først");
  assert.deepEqual(await settle(db, first, later), { status: "accepted", groupId: B, replacedAiTeamId: team(13) });
  assert.deepEqual(await settle(db, second, later), { status: "waiting", groupId: A });
  await finishRace(db, RACE.a1);
  assert.equal((await settle(db, second, later)).status, "accepted");
});

test("er der ledige pladser til alle, der har ventet længere, får et nyt hold sin med det samme", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await finishRace(db, RACE.b1);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(2)]);
  assert.equal((await request(db, 5, { now: "2027-01-01T13:00:00Z" })).groupId, B);
  assert.deepEqual(await settle(db, (await waiting(db))[0]), { status: "accepted", groupId: B, replacedAiTeamId: team(13) });
});

test("et hold uden ryttere nok holder ikke på en plads for de andre", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID }); await lose(4);
  await finishRace(db, RACE.b1);
  assert.equal((await request(db, 5, { now: "2027-01-01T13:00:00Z" })).status, "accepted");
});

test("en gammel lovet gruppe koster ikke holdet dets tur, når køen har stået stille", async () => {
  // Som efter en omlægning med slukket kontakt: løftet er fra sidste sæson og peger på en lukket gruppe.
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1, league_division_id=$2", [S6, C]);
  await finishRace(db, RACE.a1); await finishRace(db, RACE.b1);
  await db.query("UPDATE public.teams SET is_ai=false WHERE id=ANY($1)", [[team(12), team(13)]]); // én plads tilbage
  const now = "2027-01-03T12:00:00Z";
  assert.deepEqual(await request(db, 5, { now }), WAITING, "et nyt hold tager ikke den sidste plads");
  assert.deepEqual(await settle(db, (await waiting(db))[0], { now }), { status: "accepted", groupId: A, replacedAiTeamId: team(11) });
});

test("en tilmelding i ventetid kan fortrydes, og en givet plads kan ikke", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  assert.deepEqual(await withdraw(db, 4, { now: MID }), { status: "withdrawn" });
  assert.deepEqual(await withdraw(db, 4, { now: MID }), { status: "none" });
  assert.equal((await request(db, 4, { now: "2027-01-01T12:01:00Z" })).status, "waiting", "man kan tilmelde sig igen");
  await finishRace(db, RACE.a1);
  await settle(db, (await waiting(db))[0], { now: "2027-01-02T19:00:00Z" });
  assert.deepEqual(await withdraw(db, 4), { status: "accepted", groupId: A });
  assert.deepEqual((await requests(db)).map((r) => r.status), ["withdrawn", "accepted"]);
});

test("et salg efter tilmeldingen ophæver den ikke, men pladsen gives først, når holdet har 6 igen", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await db.query("UPDATE public.riders SET team_id=$1 WHERE id=$2", [team(8), rider(4, 1)]);
  await finishRace(db, RACE.a1);
  const [open] = await waiting(db);
  assert.deepEqual(await settle(db, open, { now: "2027-01-02T19:00:00Z" }), WAITING);
  await addRiders(db, 4, 1, { from: 7 });
  assert.equal((await settle(db, open, { now: "2027-01-02T19:00:00Z" })).status, "accepted");
});

test("Kun træning: skiftet til Kør løb sker sammen med pladsen", async () => {
  await setTrainOnly(db, 4); await setTrainOnly(db, 4, "u23");
  assert.equal((await request(db, 4)).status, "accepted");
  assert.equal(await trainOnly(db, 4), false);
  assert.equal(await trainOnly(db, 4, "u23"), true, "den anden trup er urørt");
});

test("Kun træning: valget er uændret i ventetiden og efter en fortrydelse", async () => {
  await setTrainOnly(db, 4);
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  assert.equal(await trainOnly(db, 4), true);
  await withdraw(db, 4);
  assert.equal(await trainOnly(db, 4), true);
});

test("Kun træning valgt i ventetiden er et nej: tilmeldingen slutter, og valget slettes ikke", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await setTrainOnly(db, 4);
  await finishRace(db, RACE.a1);
  const [open] = await waiting(db), late = { now: "2027-01-02T19:00:00Z" };
  assert.deepEqual(await settle(db, open, late), { status: "withdrawn", reason: "train_only" });
  assert.deepEqual([await trainOnly(db, 4), await group(db, A), (await requests(db)).map((r) => r.status)], [true, [1, 11, 12], ["withdrawn"]]);
  assert.equal((await settle(db, open, late)).status, "withdrawn", "kørt to gange giver det samme");
  assert.equal((await request(db, 4, late)).status, "accepted", "manageren kan stadig selv trykke Deltag");
  assert.equal(await trainOnly(db, 4), false);
});

test("Kun træning fra før tilmeldingen, der slås fra og til igen i ventetiden, er et nyt valg", async () => {
  await setTrainOnly(db, 4);
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await db.query("DELETE FROM public.team_youth_race_opt_outs WHERE team_id=$1", [team(4)]);
  await setTrainOnly(db, 4);
  await finishRace(db, RACE.a1);
  assert.equal((await settle(db, (await waiting(db))[0], { now: "2027-01-02T19:00:00Z" })).status, "withdrawn");
  assert.equal(await trainOnly(db, 4), true);
});

test("Kun træning, valgt igen i ventetiden af et hold, der allerede stod på det, er et nej", async () => {
  const choose = (at) => setTeamSquadTrainOnly(pgSupabase(db),
    { team: { id: team(4), u23_league_division_id: null, junior_league_division_id: null }, squad: "junior", trainOnly: true, clock: () => new Date(at) });
  await choose(NOW);
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await choose("2027-01-01T13:00:00Z");
  await finishRace(db, RACE.a1);
  const [open] = await waiting(db);
  assert.deepEqual(await settle(db, open, { now: "2027-01-02T19:00:00Z" }), { status: "withdrawn", reason: "train_only" });
  assert.equal(await trainOnly(db, 4), true);
});

test("trykker manageren Deltag igen efter Kun træning, er trykket det sidste valg", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await setTrainOnly(db, 4);
  assert.equal((await request(db, 4, { now: MID })).status, "waiting");
  await finishRace(db, RACE.a1);
  assert.equal((await settle(db, (await waiting(db))[0], { now: "2027-01-02T19:00:00Z" })).status, "accepted");
  assert.equal(await trainOnly(db, 4), false);
});

test("automatisk tilmelding: er den seneste tilmelding i sæsonen fortrudt, er det et nej", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await withdraw(db, 4, { now: MID });
  const late = { now: "2027-01-02T19:00:00Z" };
  await finishRace(db, RACE.a1);
  assert.deepEqual(await autoRequest(db, 4, late), { status: "skipped", reason: "withdrawn" });
  assert.deepEqual((await requests(db)).map((r) => r.status), ["withdrawn"]);
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1", [S6]);
  assert.equal((await autoRequest(db, 4, late)).status, "accepted", "en fortrydelse fra sidste sæson tæller ikke");
});

for (const [column, back] of [["parked_at", "NULL"], ["is_frozen", "false"]]) test(`et hold med ${column} springes over og får sin plads, når det er tilbage`, async () => {
  const pause = (t) => db.query(`UPDATE public.teams SET ${column}=${column === "is_frozen" ? "true" : "now()"} WHERE id=$1`, [team(t)]);
  await pause(5);
  assert.deepEqual(await request(db, 5), { status: "closed", reason: "team_not_active" });
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await pause(4);
  await finishRace(db, RACE.a1);
  const [open] = await waiting(db), late = { now: "2027-01-02T19:00:00Z" };
  assert.deepEqual(await settle(db, open, late), WAITING);
  await db.query(`UPDATE public.teams SET ${column}=${back} WHERE id=$1`, [team(4)]);
  assert.equal((await settle(db, open, late)).status, "accepted");
});

test("kun et nedlagt hold mister tilmeldingen", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await db.query("UPDATE public.teams SET retired_at=now() WHERE id=ANY($1)", [[team(4), team(5)]]);
  assert.deepEqual(await settle(db, (await waiting(db))[0]), { status: "closed", reason: "team_not_active" });
  assert.deepEqual(await request(db, 5), { status: "closed", reason: "team_not_active" });
});

test("et computerhold kan ikke tilmeldes", async () => {
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(11)]);
  assert.deepEqual(await request(db, 11), { status: "closed", reason: "team_not_active" });
});

test("en tilmelding følger med ind i den nye sæson og beholder sin dato", async () => {
  for (const t of [5, 6, 7]) await request(db, t);
  await request(db, 8, { now: "2026-12-29T12:02:00Z" });
  await request(db, 4, { now: "2026-12-29T12:03:00Z" });
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1, created_at='2026-12-20T12:00:00Z' WHERE team_id=$2", [S6, team(4)]);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(2)]);
  const [old, young] = await waiting(db);
  assert.deepEqual(await settle(db, young), WAITING);
  assert.equal((await settle(db, old)).status, "accepted");
  const { rows } = await db.query("SELECT season_id, created_at FROM public.youth_seat_requests WHERE id=$1", [old]);
  assert.deepEqual([rows[0].season_id, new Date(rows[0].created_at).toISOString()], [S7, "2026-12-20T12:00:00.000Z"]);
});

test("en lovet gruppe fra sidste sæson gælder ikke i den nye", async () => {
  await stageRacesUnderWay();
  assert.equal((await request(db, 4, { now: MID })).groupId, A);
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1", [S6]);
  await finishRace(db, RACE.b1);
  assert.equal((await settle(db, (await waiting(db))[0], { now: MID })).groupId, B);
});

test("mellem to sæsoner kan man tilmelde sig, og pladsen gives i den nye", async () => {
  await db.query("UPDATE public.seasons SET status='completed' WHERE id=$1", [S7]);
  assert.deepEqual(await request(db, 4), WAITING);
  assert.deepEqual(await settle(db, (await waiting(db))[0]), WAITING);
  assert.deepEqual(await group(db, A), [1, 11, 12]);
  await db.query("UPDATE public.seasons SET status='active' WHERE id=$1", [S7]);
  assert.equal((await settle(db, (await waiting(db))[0])).status, "accepted");
});

test("får et ventende hold på Kun træning plads ved omlægningen, skifter det til Kør løb", async () => {
  await stageRacesUnderWay();
  await setTrainOnly(db, 4);
  await request(db, 4, { now: MID });
  await db.query("UPDATE public.teams SET junior_league_division_id=$1 WHERE id=$2", [B, team(4)]);
  assert.equal((await settle(db, (await waiting(db))[0])).status, "accepted");
  assert.equal(await trainOnly(db, 4), false);
});

test("en ledig plads bruges, uden at et computerhold viger", async () => {
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(12)]);
  assert.deepEqual(await request(db, 4), { status: "accepted", groupId: A, replacedAiTeamId: null });
  assert.deepEqual(await group(db, A), [1, 4, 11]);
});

test("en lukket gruppe får aldrig et hold, og lukkes gruppen i ventetiden, flyttes tilmeldingen", async () => {
  await db.query("UPDATE public.teams SET junior_league_division_id=$1 WHERE id=$2", [C, team(14)]);
  await stageRacesUnderWay();
  assert.equal((await request(db, 4, { now: MID })).groupId, A);
  await db.query("UPDATE public.league_divisions SET retired_at=now() WHERE id=$1", [A]);
  await finishRace(db, RACE.b1);
  assert.deepEqual(await settle(db, (await waiting(db))[0], { now: "2027-01-02T19:00:00Z" }), { status: "accepted", groupId: B, replacedAiTeamId: team(13) });
});

test("har holdet fået plads på anden vis, lukkes tilmeldingen uden at tage en til", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await db.query("UPDATE public.teams SET junior_league_division_id=$1 WHERE id=$2", [B, team(4)]);
  assert.deepEqual(await settle(db, (await waiting(db))[0]), { status: "accepted", groupId: B, already: true });
  assert.deepEqual(await group(db, A), [1, 11, 12]);
});

test("managerhold flyttes aldrig, heller ikke når alle pladser er managerhold", async () => {
  for (const t of [4, 5, 6]) assert.equal((await request(db, t)).status, "accepted");
  assert.deepEqual(await request(db, 7), WAITING);
  assert.deepEqual([...await group(db, A), ...await group(db, B)].sort((x, y) => x - y), [1, 2, 3, 4, 5, 6]);
});

const wait = async (team_, now = MID) => (await db.query("SELECT public.youth_seat_wait(id,$2,$3,$4) AS r FROM public.youth_seat_requests WHERE team_id=$1 AND status='waiting'", [team(team_), now, MIN, FLOOR.junior])).rows[0].r;

test("i den fælles kø tælles kun hold, der kan få en plads", async () => {
  for (const t of [4, 5, 6]) await request(db, t);
  await request(db, 7, { now: "2026-12-29T12:01:00Z" }); await request(db, 8, { now: "2026-12-29T12:02:00Z" });
  assert.deepEqual(await wait(8), { ahead: 1, raceId: null, raceName: null, until: null });
  await lose(7);
  assert.equal((await wait(8)).ahead, 0);
});

test("ventetiden siger, hvilket løb der ventes på, og hvornår sidste etape køres", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  assert.deepEqual(await wait(4), { ahead: 0, raceId: RACE.a1, raceName: "Løb 601", until: "2027-01-02T18:00:00+00:00" });
});

test("er løbet forsinket, nævnes det, men uden et tidspunkt, der er passeret", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  assert.deepEqual(await wait(4, "2027-01-02T18:30:00Z"), { ahead: 0, raceId: RACE.a1, raceName: "Løb 601", until: null });
});

test("nummer to i køen venter på det næste computerhold, ikke på det første", async () => {
  // Hold 11 er færdigt efter a1; hold 12 er med i et længere løb i samme gruppe.
  const long = "00000000-0000-0000-0000-000000000699";
  await addRace(db, long, "junior", A, ["2026-12-31T19:00:00Z", "2027-01-04T18:00:00Z"], 1);
  await enter(db, RACE.a1, 11); await enter(db, long, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1); await startRace(db, long);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL, parked_at=now() WHERE id=ANY($1)", [[team(13)]]);
  await db.query("UPDATE public.league_divisions SET retired_at=now() WHERE id=$1", [B]);
  await request(db, 4, { now: MID }); await request(db, 5, { now: "2027-01-01T12:05:00Z" });
  assert.equal((await wait(4)).raceId, RACE.a1);
  assert.deepEqual(await wait(5), { ahead: 1, raceId: long, raceName: "Løb 699", until: "2027-01-04T18:00:00+00:00" });
});

test("i den fælles kø tæller alle klare hold, der har ventet længere, også dem med en lovet gruppe", async () => {
  await stageRacesUnderWay();
  for (const t of [4, 5, 6, 7]) await request(db, t, { now: `2027-01-01T12:0${t}:00Z` });
  assert.equal((await wait(7)).ahead, 3);
});

test("ingen dato, når et hold i en anden gruppe har ventet længere og kan nå at tage pladsen", async () => {
  await stageRacesUnderWay();
  await db.query("UPDATE public.race_stage_schedule SET scheduled_at='2027-01-04T18:00:00Z' WHERE race_id=$1 AND stage_number=3", [RACE.b1]);
  await request(db, 4, { now: MID }); await request(db, 5, { now: "2027-01-01T12:05:00Z" });
  assert.deepEqual((await requests(db)).map((r) => r.pool), [A, A]);
  await db.query("UPDATE public.youth_seat_requests SET league_division_id=$1 WHERE team_id=$2", [B, team(4)]);
  assert.equal((await wait(4)).until, "2027-01-04T18:00:00+00:00");
  assert.deepEqual(await wait(5), { ahead: 0, raceId: null, raceName: null, until: null });
  await db.query("UPDATE public.race_stage_schedule SET scheduled_at='2027-01-02T17:00:00Z' WHERE race_id=$1 AND stage_number=3", [RACE.b1]);
  assert.equal((await wait(5)).until, "2027-01-02T18:00:00+00:00", "er det andet hold på plads forinden, holder datoen");
});

test("er der intet løb at vente på, gives pladsen ved næste gennemløb", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await finishRace(db, RACE.a1);
  assert.deepEqual(await wait(4), { ahead: 0, raceId: null, raceName: null, until: null });
});

test("ingen dato, når et andet løb i gruppen begynder, før computerholdet er færdigt", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await addRace(db, "00000000-0000-0000-0000-000000000698", "junior", A, ["2027-01-02T17:00:00Z"], 3);
  assert.deepEqual(await wait(4), { ahead: 0, raceId: null, raceName: null, until: null });
});

test("ingen dato, mens grupperne lægges om, for så står køen stille", async () => {
  await stageRacesUnderWay();
  await request(db, 4, { now: MID });
  await seasonRun("planned");
  assert.deepEqual(await wait(4), { ahead: 0, raceId: null, raceName: null, until: null });
});

test("kun serveren må kalde funktionerne og skrive; manageren ser kun egne rækker", async () => {
  const { rows } = await db.query(`SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') a, has_function_privilege('anon', p.oid, 'EXECUTE') n,
      has_function_privilege('service_role', p.oid, 'EXECUTE') s FROM pg_proc p
     WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY($1)`,
  [["request_youth_seat", "withdraw_youth_seat", "settle_youth_seat", "take_youth_seat", "pick_youth_group", "youth_seat_blocked_until", "youth_races_under_way", "youth_seat_wait", "youth_squad_startable", "youth_team_ready", "youth_seats_ahead", "auto_request_youth_seat"]]);
  assert.equal(rows.length, 12, "præcis én udgave af hver");
  for (const r of rows) assert.deepEqual([r.a, r.n, r.s], [false, false, true], r.proname);
  const [t] = (await db.query(`SELECT relrowsecurity rls, has_table_privilege('authenticated', oid, 'INSERT') i, has_table_privilege('authenticated', oid, 'UPDATE') u,
      has_table_privilege('authenticated', oid, 'DELETE') d, has_table_privilege('anon', oid, 'SELECT') s FROM pg_class WHERE oid='public.youth_seat_requests'::regclass`)).rows;
  assert.deepEqual(t, { rls: true, i: false, u: false, d: false, s: false });
});

/** En omlægning af grupperne, der er planlagt, men ikke lavet færdig. */
const seasonRun = (status) => db.query(
  "INSERT INTO public.youth_season_runs(id,season_id,status,plan) VALUES (gen_random_uuid(),$1,$2,'{}')", [S7, status]);

for (const status of ["planned", "riders"]) {
  test(`omlægningen står som ${status}: man kan tilmelde sig, men grupperne er som i planen`, async () => {
    await seasonRun(status);
    assert.deepEqual(await request(db, 4), WAITING);
    assert.deepEqual([(await requests(db)).length, await group(db, A)], [1, [1, 11, 12]]);
  });
}

test("en ventende tilmelding beholder sin plads i køen, mens grupperne lægges om", async () => {
  await stageRacesUnderWay();
  assert.equal((await request(db, 4, { now: MID })).status, "waiting");
  await finishRace(db, RACE.a1); await finishRace(db, RACE.b1);
  await seasonRun("riders");
  const [open] = await waiting(db);
  assert.equal((await settle(db, open, { now: "2027-01-02T19:00:00Z" })).status, "waiting");
  await db.query("UPDATE public.youth_season_runs SET status='applied'");
  assert.equal((await settle(db, open, { now: "2027-01-02T19:00:00Z" })).status, "accepted");
});

test("rækkefølgen i køen holder gennem en ny sæson og en omlægning: den, der har ventet længst, får den første ledige plads", async () => {
  for (const t of [5, 6, 7]) await request(db, t); // alle pladser er taget
  await request(db, 8, { now: "2026-12-29T12:02:00Z" });
  await request(db, 4, { now: "2026-12-29T12:03:00Z" });
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1 WHERE status='waiting'", [S6]);
  const [first, second] = await waiting(db);
  await seasonRun("riders");
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(2)]); // en plads bliver fri imens
  for (const open of [second, first]) assert.deepEqual(await settle(db, open), WAITING);
  await db.query("UPDATE public.youth_season_runs SET status='applied'");
  assert.deepEqual(await settle(db, second), WAITING, "nummer to springer ikke over, selv om den bliver prøvet først");
  assert.equal((await settle(db, first)).status, "accepted");
  assert.deepEqual((await requests(db)).filter((r) => [4, 8].includes(r.team)).map((r) => [r.team, r.status]).sort(), [[4, "waiting"], [8, "accepted"]]);
});

test("er omlægningen færdig eller opgivet, kan man tilmelde sig", async () => {
  await seasonRun("applied"); await seasonRun("restored");
  assert.equal((await request(db, 4)).status, "accepted");
});

test("en gruppe uden løb i sæsonen får aldrig et hold", async () => {
  await db.query("DELETE FROM public.races WHERE league_division_id=$1", [A]);
  assert.equal((await request(db, 4)).groupId, B);
  assert.deepEqual(await request(db, 5), WAITING);
});

test("mangler hele kalenderen, venter tilmeldingen, til den er der", async () => {
  await db.query("DELETE FROM public.races WHERE squad='junior'");
  assert.deepEqual(await request(db, 4), WAITING);
  await addRace(db, RACE.a2, "junior", A, ["2027-01-05T18:00:00Z"], 6);
  assert.equal((await settle(db, (await waiting(db))[0])).groupId, A);
});
