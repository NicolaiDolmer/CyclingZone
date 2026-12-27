// #8931 "Deltag": motoren oven på databasens regler (PGlite): rækkefølgen for computerhold, køen,
// svaret til siden, nye hold og kontakten.
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { openPglite, source, transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import {
  A, B, FLOOR, MID, NOW, RACE, S6, S7, addRiders, enter, finishRace, group, migrate, requests, rider, seed, setTrainOnly, startRace, startable, team, trainOnly,
} from "./__fixtures__/youthSeats8931World.js";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { raceAgeBirthdateFloor } from "./riderEligibility.js";
import {
  hasWaitingSeat, joinYouthGroupsForTeam, loadAiLeaveOrder, loadYouthSeat, requestYouthSeat, runYouthSeatQueue, withdrawYouthSeat,
} from "./youthSeats.ts";
import { YOUTH_JOIN_FLAG_KEY } from "./youthJoinFlag.ts";
import { assignYouthGroupsForNewTeam } from "./teamProfileEngine.js";
import { assignYouthGroupsForComebackTeam } from "./comebackService.js";

const closing = [];
let db;
let supabase;
const at = (iso) => new Date(iso);
const LATER = at("2027-01-02T19:00:00Z");
const RULES = { groupSize: 3 };

before(async () => {
  db = await openPglite({ after: (fn) => closing.push(fn) }, { now: NOW });
  await migrate(db);
  await db.exec("CREATE TABLE IF NOT EXISTS public.app_config (key text PRIMARY KEY, value jsonb); ALTER TABLE public.app_config ADD COLUMN IF NOT EXISTS description text;");
  await db.exec(await source("2026-09-25-4620-youth-season-standings.sql"));
  await db.exec("CREATE TABLE IF NOT EXISTS public.academy_intake(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, rider_id uuid, season_id uuid, status text)");
  await db.exec(await source("2026-12-24-8931-youth-join-flag.sql"));
});
after(async () => { for (const close of closing) await close(); });
beforeEach(async () => {
  await db.exec("TRUNCATE public.youth_season_standings, public.academy_intake");
  await seed(db);
  supabase = transport(db); // ny klient pr. prøve, så kontaktens korte hukommelse ikke deles
  await setFlag("on");
});

const setFlag = (stage) => db.query("INSERT INTO public.app_config(key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [YOUTH_JOIN_FLAG_KEY, JSON.stringify(stage)]);
const standing = (t, season, points, { squad = "junior", pool = A, races = 3 } = {}) => db.query(
  "INSERT INTO public.youth_season_standings(season_id,squad,league_division_id,team_id,total_points,races) VALUES ($1,$2,$3,$4,$5,$6)", [season, squad, pool, team(t), points, races]);
const seat = (t, { squad = "junior", now = at(NOW) } = {}) => loadYouthSeat(supabase, { teamId: team(t), squad, now, rules: RULES });
const join = (t, { squad = "junior", now = at(NOW) } = {}) => requestYouthSeat(supabase, { teamId: team(t), squad, now, rules: RULES });
async function underWay() {
  await enter(db, RACE.a1, 11); await enter(db, RACE.a1, 12); await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
}

test("migrationen lægger kontakten slukket", async () => {
  await db.exec("DELETE FROM public.app_config");
  await db.exec(await source("2026-12-24-8931-youth-join-flag.sql"));
  assert.equal((await db.query("SELECT value FROM public.app_config WHERE key=$1", [YOUTH_JOIN_FLAG_KEY])).rows[0].value, "off");
});

test("computerhold viger efter sæsonens point, så tidligere resultater, og aldrig kørt viger først", async () => {
  // Sæson 7: 13 har flest point. 11 og 12 har ingen endnu; 12 var god i sæson 6, 11 har aldrig kørt.
  await standing(13, S7, 40, { pool: B }); await standing(12, S6, 90);
  assert.deepEqual(await loadAiLeaveOrder(supabase, "junior"), [team(11), team(12), team(13)]);
  await standing(11, S7, 60);
  assert.deepEqual(await loadAiLeaveOrder(supabase, "junior"), [team(12), team(13), team(11)]);
});

test("det lavest placerede computerhold i gruppen viger for tilmeldingen", async () => {
  await standing(12, S7, 50); await standing(11, S7, 10);
  assert.deepEqual(await join(4), { status: "accepted", groupId: A, replacedAiTeamId: team(11) });
});

test("SQL og JavaScript er enige om, hvem der er startklar", async () => {
  for (const [squad, floor] of Object.entries(FLOOR)) assert.equal(raceAgeBirthdateFloor({ squad, seasonNumber: 7 }), floor);
  const r1 = rider(4, 1);
  const injury = (until) => ["INSERT INTO public.rider_condition(rider_id,injured_until) VALUES ($1,$2) ON CONFLICT (rider_id) DO UPDATE SET injured_until=EXCLUDED.injured_until", [r1, until]];
  const born = (date) => ["UPDATE public.riders SET birthdate=$2 WHERE id=$1", [r1, date]];
  const evening = at("2026-12-29T23:30:00Z");
  for (const [name, change, expected] of [
    ["alle raske", null, 6], ["skadet til og med i dag", injury("2026-12-30"), 6], ["skadet længe", injury("2027-02-01"), 6],
    ["på aldersgrænsen", born("2014-01-01"), 6], ["en dag for gammel", born("2013-12-31"), 5], ["uden fødselsdato", born(null), 5],
    ["på vej væk", ["UPDATE public.riders SET pending_team_id=$2 WHERE id=$1", [r1, team(5)]], 5],
  ]) {
    await seed(db);
    if (change) await db.query(...change);
    assert.deepEqual([await startable(db, 4), (await seat(4, { now: evening })).startable], [expected, expected], name);
  }
});

test("siden: klar, med gruppe og de næste løb", async () => {
  const s = await seat(4);
  assert.equal(s.status, "ready");
  assert.deepEqual([s.startable, s.required, s.trainOnly, s.startsNow], [6, MIN_RACE_ENTRIES, false, true]);
  assert.deepEqual(s.group, { id: A, name: "A", letter: "A" });
  assert.deepEqual(s.nextRaces.map((r) => [r.id, r.stages]), [[RACE.a1, 3], [RACE.a2, 1]]);
  assert.equal(Date.parse(s.nextRaces[0].startsAt), Date.parse("2026-12-31T18:00:00Z"));
  assert.deepEqual(s.unavailable, []);
});

test("siden: for få ryttere, med årsag for hver, og uden gruppe; den skadede tæller med og står ikke på listen", async () => {
  await setTrainOnly(db, 4);
  await db.query("INSERT INTO public.rider_condition(rider_id,injured_until) VALUES ($1,'2027-01-04')", [rider(4, 1)]);
  await db.query("UPDATE public.riders SET pending_team_id=$2 WHERE id=$1", [rider(4, 2), team(5)]);
  await db.query("UPDATE public.riders SET birthdate='2005-01-01' WHERE id=$1", [rider(4, 3)]);
  const s = await seat(4);
  assert.deepEqual([s.status, s.startable, s.trainOnly, s.group, s.nextRaces], ["short", 4, true, null, []]);
  assert.deepEqual(s.unavailable, [
    { id: rider(4, 2), name: "Test 2", reason: "leaving" },
    { id: rider(4, 3), name: "Test 3", reason: "too_old" },
  ]);
});

test("siden: venter, med hvad der ventes på, og løbene derefter", async () => {
  await underWay();
  assert.equal((await join(4, { now: at(MID) })).status, "waiting");
  const s = await seat(4, { now: at(MID) });
  assert.deepEqual([s.status, s.group.id, s.wait.raceId, s.wait.raceName, s.wait.ahead], ["waiting", A, RACE.a1, "Løb 601", 0]);
  assert.deepEqual(s.nextRaces.map((r) => r.id), [RACE.a2]);
});

test("siden: står et andet hold foran i køen, lover den ikke pladsen med det samme", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  await db.query("UPDATE public.races SET status='completed', stages_completed=stages WHERE id=$1", [RACE.b1]);
  assert.deepEqual([(await seat(5, { now: at(MID) })).status, (await seat(5, { now: at(MID) })).startsNow], ["ready", false]);
});

test("siden: et frosset eller parkeret hold ser sin tilmelding og kan fortryde den, men kan ikke tilmelde sig", async () => {
  await underWay();
  for (const set of ["is_frozen=true", "parked_at=now()"]) {
    await join(4, { now: at(MID) });
    await db.query(`UPDATE public.teams SET ${set} WHERE id=$1`, [team(4)]);
    const s = await seat(4, { now: at(MID) });
    assert.deepEqual([s.status, s.waitingFor, s.group, s.wait], ["waiting", "team", null, null], set);
    assert.deepEqual(await withdrawYouthSeat(supabase, { teamId: team(4), squad: "junior", now: at(MID) }), { status: "withdrawn" });
    assert.equal((await seat(4, { now: at(MID) })).status, "closed");
    await db.query("UPDATE public.teams SET is_frozen=false, parked_at=NULL WHERE id=$1", [team(4)]);
  }
});

test("siden: under 6 ryttere kan man tilmelde sig og ser, hvad der mangler, og hvor de kan findes", async () => {
  await db.query("UPDATE public.riders SET is_retired=true WHERE id=$1", [rider(4, 1)]);
  assert.equal((await seat(4)).status, "short");
  assert.deepEqual(await join(4), { status: "waiting", groupId: null });
  const s = await seat(4);
  assert.deepEqual([s.status, s.waitingFor, s.startable, s.group, s.find], ["waiting", "riders", 5, null, { junior: 0, u23: 0, senior: 0, offers: 0 }]);
  await addRiders(db, 4, 1, { from: 7 });
  await runYouthSeatQueue({ supabase, clock: () => at(NOW), rules: RULES, notify: async () => {} });
  assert.equal((await seat(4)).status, "seated");
});

test("siden: alt fyldt, og hvor mange der er foran i truppens kø", async () => {
  for (const t of [1, 2, 3].map((i) => i + 3)) await join(t);
  await join(7, { now: at("2026-12-29T12:01:00Z") });
  await join(8, { now: at("2026-12-29T12:02:00Z") });
  const first = await seat(7), second = await seat(8);
  assert.deepEqual([first.status, first.waitingFor, first.wait.ahead, first.group, first.find], ["waiting", "places", 0, null, null]);
  assert.deepEqual([second.waitingFor, second.wait.ahead], ["places", 1]);
});

test("køen: er alt fyldt, går den næste ledige plads til den, der har ventet længst", async () => {
  for (const t of [4, 5, 6]) await join(t);
  await join(8, { now: at("2026-12-29T12:01:00Z") }); await join(7, { now: at("2026-12-29T12:02:00Z") });
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(2)]);
  const result = await runYouthSeatQueue({ supabase, clock: () => at("2026-12-29T12:05:00Z"), rules: RULES, notify: async () => {} });
  assert.deepEqual(result.accepted, [{ teamId: team(8), squad: "junior", groupId: B }]);
});

test("siden: venter stadig, selv om truppen er kommet under 6 efter tilmeldingen", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  await db.query("UPDATE public.riders SET is_retired=true WHERE id=$1", [rider(4, 1)]);
  const s = await seat(4, { now: at(MID) });
  assert.deepEqual([s.status, s.waitingFor, s.startable, s.group], ["waiting", "riders", 5, null]);
});

test("siden: med, fuldt og fortrudt", async () => {
  await join(4);
  const s = await seat(4);
  assert.deepEqual([s.status, s.group.id, s.joinedThisSeason, s.hasRaced], ["seated", A, true, false]);
  assert.deepEqual([(await seat(1)).status, (await seat(1)).joinedThisSeason], ["seated", false]);
  await join(5); await join(6);
  assert.deepEqual([(await seat(7)).status, (await seat(7)).group], ["full", null]);
  assert.deepEqual(await withdrawYouthSeat(supabase, { teamId: team(7), squad: "junior", now: at(NOW) }), { status: "none" });
});

test("siden: mangler ryttere, og vejene til flere tæller kun dem, der må køre truppens løb", async () => {
  await db.query("DELETE FROM public.riders WHERE team_id=$1", [team(4)]);
  await addRiders(db, 4, 4);                                                                    // juniorerne selv
  await addRiders(db, 4, 2, { squad: "u23", from: 11 });                                        // U23, unge nok til junior
  await addRiders(db, 4, 1, { squad: "u23", from: 21, birthdate: "2010-05-05" });               // U23, for gammel til junior
  await addRiders(db, 4, 1, { squad: "senior", from: 31 });
  await addRiders(db, 4, 1, { squad: "senior", from: 41, birthdate: "2000-05-05" });
  await db.query("UPDATE public.riders SET pending_team_id=$2 WHERE id=$1", [rider(4, 11), team(5)]); // på vej væk
  // Tilbud: to unge, og én der er sagt nej til.
  await db.query("UPDATE public.riders SET team_id=NULL WHERE id = ANY($1)", [[1, 2, 3].map((i) => rider(8, i))]);
  for (const [i, status] of [[1, "offered"], [2, "offered"], [3, "rejected"]]) {
    await db.query("INSERT INTO public.academy_intake(team_id,rider_id,season_id,status) VALUES ($1,$2,$3,$4)", [team(4), rider(8, i), S7, status]);
  }
  const junior = await seat(4);
  assert.deepEqual([junior.status, junior.startable, junior.find], ["short", 4, { junior: 0, u23: 1, senior: 1, offers: 2 }]);
  const u23 = await seat(4, { squad: "u23" });
  assert.deepEqual([u23.status, u23.startable, u23.find], ["short", 2, { junior: 4, u23: 0, senior: 1, offers: 0 }]);
  await db.query("UPDATE public.riders SET birthdate='2010-05-05' WHERE id=$1", [rider(8, 1)]);
  assert.deepEqual([(await seat(4)).find.offers, (await seat(4, { squad: "u23" })).find.offers], [1, 1], "et talent tæller for den trup, han skrives på");
  assert.equal((await seat(5)).find, null, "et klart hold skal ikke lede");
});

test("køen skriver til holdet, når det har fået sin plads, og en fejl i beskeden tager ikke pladsen tilbage", async () => {
  await underWay();
  await join(4, { now: at(MID) }); await join(5, { now: at("2027-01-01T12:01:00Z") });
  await finishRace(db, RACE.a1); await finishRace(db, RACE.b1);
  const sent = [], errors = [];
  const notify = async ({ supabase: _s, now: _n, ...payload }) => {
    if (payload.teamId === team(5)) throw new Error("indbakken svarer ikke");
    sent.push(payload);
  };
  const result = await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES, notify, captureExceptionFn: (e) => errors.push(e.message) });
  assert.deepEqual([result.accepted.length, result.failed, errors], [2, 0, ["indbakken svarer ikke"]]);
  assert.deepEqual(sent, [{
    teamId: team(4), type: "admin_notice", title: "You're in junior group A", message: "The next race in your group is Løb 602 on Tue 5 Jan.",
    metadata: { youthSquad: "junior", titleCode: "notif.youthSeat.title.junior", titleParams: { group: "A" },
      messageCode: "notif.youthSeat.message", messageParams: { race: "Løb 602", raceDate: "2027-01-05" } },
  }]);
  await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES, notify });
  assert.equal(sent.length, 1, "næste gennemløb skriver ikke igen");
});

test("mellem to sæsoner kan man tilmelde sig og se sin tilmelding, og køen giver pladsen i den nye", async () => {
  await db.query("UPDATE public.seasons SET status='completed'");
  const queue = () => runYouthSeatQueue({ supabase, clock: () => at(NOW), rules: RULES, notify: async () => {} });
  assert.equal((await seat(4)).status, "preparing");
  assert.equal((await join(4)).status, "waiting");
  await queue();
  assert.deepEqual([(await seat(4)).status, (await seat(4)).waitingFor], ["waiting", "groups"]);
  await db.query("UPDATE public.seasons SET status='active' WHERE id=$1", [S7]);
  await queue();
  assert.deepEqual([(await seat(4)).status, (await seat(4)).joinedThisSeason], ["seated", true]);
});

test("helt uden sæsoner er siden lukket, ikke en fejl", async () => {
  await db.exec("TRUNCATE public.seasons CASCADE");
  assert.deepEqual([(await seat(4)).status, (await join(4)).status], ["closed", "closed"]);
});

test("en tilmelding fra sidste sæson vises og kan fortrydes i den nye", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1", [S6]);
  assert.equal((await seat(4, { now: at(MID) })).status, "waiting");
  assert.equal((await withdrawYouthSeat(supabase, { teamId: team(4), squad: "junior", now: at(MID) })).status, "withdrawn");
  assert.equal((await seat(4, { now: at(MID) })).status, "ready");
});

test("fik holdet pladsen ved omlægningen, ser det, at det er kommet med", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  await db.query("UPDATE public.youth_seat_requests SET season_id=$1", [S6]);
  await db.query("UPDATE public.teams SET junior_league_division_id=$1 WHERE id=$2", [B, team(4)]);
  await runYouthSeatQueue({ supabase, clock: () => at(MID), rules: RULES, notify: async () => {} });
  assert.deepEqual([(await seat(4)).status, (await seat(4)).joinedThisSeason], ["seated", true]);
});

test("køen giver pladser i rækkefølge, og én fejl stopper ikke resten", async () => {
  await underWay();
  await join(4, { now: at(MID) }); await join(5, { now: at("2027-01-01T12:01:00Z") }); await join(6, { now: at("2027-01-01T12:02:00Z") });
  assert.deepEqual(await runYouthSeatQueue({ supabase, clock: () => at(MID), rules: RULES }), { waiting: 3, accepted: [], closed: 0, failed: 0 });
  await finishRace(db, RACE.a1); await finishRace(db, RACE.b1);
  const errors = [];
  const flaky = { ...supabase, from: supabase.from, rpc: (name, args) => (name === "settle_youth_seat" && !errors.length
    ? (errors.push(1), Promise.resolve({ data: null, error: { code: "55P03", message: "lock timeout" } })) : supabase.rpc(name, args)) };
  const seen = [];
  const first = await runYouthSeatQueue({ supabase: flaky, clock: () => LATER, rules: RULES, captureExceptionFn: (e) => seen.push(e.message) });
  assert.equal(first.failed, 1);
  assert.match(seen[0], /lock timeout/);
  assert.ok(first.accepted.length >= 1);
  await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES });
  assert.deepEqual((await requests(db)).map((r) => r.status), ["accepted", "accepted", "accepted"]);
  assert.equal((await group(db, A)).length, 3); assert.equal((await group(db, B)).length, 3);
  assert.deepEqual(await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES }), { waiting: 0, accepted: [], closed: 0, failed: 0 });
});

test("køen læser uret for hver tilmelding, så et løb, der begynder imens, ikke mister et hold", async () => {
  await underWay();
  await join(4, { now: at(MID) }); await join(5, { now: at("2027-01-01T12:01:00Z") });
  const times = [];
  const spy = { ...supabase, from: supabase.from, rpc: (name, args) => (times.push(args.p_now), supabase.rpc(name, args)) };
  let minute = 0;
  await runYouthSeatQueue({ supabase: spy, clock: () => at(`2027-01-01T13:0${minute++}:00Z`), rules: RULES });
  assert.deepEqual(times, ["2027-01-01T13:00:00.000Z", "2027-01-01T13:01:00.000Z"]);
});

test("mens grupperne lægges om, kan man tilmelde sig, og ingen ser en gruppe, der kan ændre sig", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  await db.query("INSERT INTO public.youth_season_runs(id,season_id,status,plan) VALUES (gen_random_uuid(),$1,'planned','{}')", [S7]);
  assert.deepEqual([(await seat(4, { now: at(MID) })).status, (await seat(5)).status, (await seat(1)).status], ["waiting", "preparing", "seated"]);
  const s = await seat(4, { now: at(MID) });
  assert.deepEqual([s.waitingFor, s.group], ["groups", null]);
  await db.query("UPDATE public.youth_season_runs SET status='applied'");
  assert.equal((await seat(5)).status, "ready");
});

test("siden: et hold, databasen altid afviser, får ingen knap", async () => {
  for (const set of ["is_frozen=true", "is_test_account=true", "parked_at=now()", "retired_at=now()", "is_bank=true"]) {
    await seed(db);
    await db.query(`UPDATE public.teams SET ${set} WHERE id=$1`, [team(4)]);
    assert.deepEqual([(await join(4)).status, (await seat(4)).status], ["closed", "closed"], set);
  }
});

test("når hele kalenderen mangler, kan man tilmelde sig og vente på grupperne", async () => {
  await db.query("DELETE FROM public.races WHERE squad='junior'");
  assert.equal((await seat(4)).status, "preparing");
  await join(4);
  assert.deepEqual([(await seat(4)).status, (await seat(4)).waitingFor], ["waiting", "groups"]);
});

test("hasWaitingSeat: kun en tilmelding, der venter, i den rigtige trup", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  const has = (t, squad = "junior") => hasWaitingSeat(supabase, { teamId: team(t), squad });
  assert.deepEqual([await has(4), await has(4, "u23"), await has(5)], [true, false, false]);
  await withdrawYouthSeat(supabase, { teamId: team(4), squad: "junior", now: at(MID) });
  assert.equal(await has(4), false);
});

test("slukket kontakt: køen rører intet", async () => {
  await underWay();
  await join(4, { now: at(MID) });
  await finishRace(db, RACE.a1);
  await setFlag("off");
  supabase = transport(db);
  assert.deepEqual(await runYouthSeatQueue({ supabase, clock: () => LATER, rules: RULES }), { skipped: "flag_off" });
  assert.deepEqual(await group(db, A), [1, 11, 12]);
});

test("nyt hold og comeback bruger samme vej; Kun træning og for få ryttere springes over", async () => {
  await addRiders(db, 4, 6, { squad: "u23", from: 11, birthdate: "2010-05-05" });
  await setTrainOnly(db, 4, "u23");
  const { assigned } = await joinYouthGroupsForTeam({ supabase, team: { id: team(4) }, now: at(NOW), rules: RULES });
  assert.deepEqual(assigned, { u23: { skipped: "train_only" }, junior: { leagueDivisionId: A, evictedAiTeamId: assigned.junior.evictedAiTeamId } });
  assert.equal(await trainOnly(db, 4, "u23"), true);
  await db.query("UPDATE public.riders SET is_retired=true WHERE id=$1", [rider(5, 1)]);
  assert.deepEqual((await joinYouthGroupsForTeam({ supabase, team: { id: team(5) }, now: at(NOW), rules: RULES })).assigned.junior, { skipped: "not_startable", missing: 1 });
  assert.equal((await requests(db)).some((r) => r.team === 5), false, "kun manageren selv tilmelder et hold, der mangler ryttere");
  assert.deepEqual((await joinYouthGroupsForTeam({ supabase, team: { id: team(1), junior_league_division_id: A }, now: at(NOW), rules: RULES })).assigned.junior, { skipped: "already_assigned" });
});

test("nyt hold venter i køen, når gruppen har et løb i gang", async () => {
  await underWay();
  const { assigned } = await joinYouthGroupsForTeam({ supabase, team: { id: team(4) }, now: at(MID), rules: RULES });
  assert.deepEqual(assigned.junior, { waiting: true, leagueDivisionId: A });
});

for (const [name, assign] of [["nyt hold", assignYouthGroupsForNewTeam], ["comeback", assignYouthGroupsForComebackTeam]]) {
  test(`${name}: tændt kontakt går gennem den fælles kø, slukket kontakt gør som før`, async () => {
    const startable = async () => ({ u23: 0, junior: 6 });
    await setFlag("off");
    await assign({ supabase, team: { id: team(4) }, loadStartable: startable });
    assert.deepEqual(await requests(db), [], "slukket: ingen tilmelding");
    assert.equal([...await group(db, A), ...await group(db, B)].includes(4), true);
    await setFlag("beta");
    supabase = transport(db);
    await assign({ supabase, team: { id: team(5) }, loadStartable: startable, now: at(NOW) });
    // Køen kører allerede for testerne, så alle veje til en plads skal bruge den fælles lås.
    assert.deepEqual((await requests(db)).map((r) => [r.team, r.status]), [[5, "accepted"]], "kun for testere: samme kø");
    await setFlag("on");
    supabase = transport(db);
    const { assigned } = await assign({ supabase, team: { id: team(6) }, now: at(NOW) });
    assert.deepEqual((await requests(db)).map((r) => [r.team, r.status]).sort(), [[5, "accepted"], [6, "accepted"]]);
    assert.ok(assigned.junior.leagueDivisionId);
  });
}

for (const [name, assign] of [["nyt hold", assignYouthGroupsForNewTeam], ["comeback", assignYouthGroupsForComebackTeam]]) {
  test(`${name}: kan kontakten ikke læses, gives ingen plads uden om køen`, async () => {
    const before = [await group(db, A), await group(db, B)];
    const blind = { ...supabase, from: (table) => {
      const query = supabase.from(table);
      if (table === "app_config") query.maybeSingle = () => Promise.resolve({ data: null, error: { message: "timeout" } });
      return query;
    } };
    await assert.rejects(assign({ wait: async () => {}, supabase: blind, team: { id: team(4) }, loadStartable: async () => ({ u23: 0, junior: 6 }), now: at(NOW) }), /youth_join/);
    assert.deepEqual([await group(db, A), await group(db, B)], before);
  });
}

for (const [name, assign] of [["nyt hold", assignYouthGroupsForNewTeam], ["comeback", assignYouthGroupsForComebackTeam]]) {
  test(`${name}: en enkelt fejl, når kontakten læses, koster ikke holdet pladsen`, async () => {
    await setFlag("off");
    let reads = 0;
    const waits = [];
    const shaky = { ...supabase, from: (table) => {
      const query = supabase.from(table);
      if (table === "app_config" && (reads += 1) < 3) query.maybeSingle = () => Promise.resolve({ data: null, error: { message: "timeout" } });
      return query;
    } };
    await assign({ supabase: shaky, team: { id: team(4) }, loadStartable: async () => ({ u23: 0, junior: 6 }), now: at(NOW), wait: async (ms) => { waits.push(ms); } });
    assert.equal([...await group(db, A), ...await group(db, B)].includes(4), true);
    assert.deepEqual(waits, [250, 1000]);
  });
}
