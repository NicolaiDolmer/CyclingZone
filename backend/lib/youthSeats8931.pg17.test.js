// #8931 "Deltag" på en rigtig PostgreSQL 17-server: flere managers og computerhold på samme tid.
// PGlite har kun én forbindelse. Køres i CI på samme engangsserver som #9248 (ci.yml).
import test from "node:test";
import assert from "node:assert/strict";
import { openServer } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import {
  A, B, MID, NOW, RACE, REQUEST, S7, SETTLE, SIZE, addRiders, enter, entered, finishRace, group, migrate, request, requestArgs, requests,
  seed, setTrainOnly, settleArgs, startRace, team, trainOnly, waiting, withdraw,
} from "./__fixtures__/youthSeats8931World.js";

const port = process.env.RACE_SLOT_PG_PORT;
const skip = port ? false : "RACE_SLOT_PG_PORT is not set";
test("CI kører prøverne", { skip: !process.env.RACE_SLOT_REQUIRE_NATIVE }, () => assert.ok(port));

const LATER = "2027-01-02T19:00:00Z";

async function withWorld(t, run) {
  const db = await openServer(t, port, { now: NOW });
  await migrate(db);
  await seed(db);
  const clients = [];
  const connect = async () => { const c = await db.connect(); clients.push(c); return c; };
  const blocked = async (count = 1) => {
    for (let i = 0; i < 150; i += 1) {
      const { rows } = await db.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
      if (rows[0].n >= count) return;
      await new Promise((r) => { setTimeout(r, 20); });
    }
    assert.fail("ingen ventede på låsen");
  };
  try { await run({ db, connect, blocked }); } finally { for (const c of clients) c.release(true); }
}

/** Reglerne, der altid skal holde: aldrig over 24 (her 3), og managerhold bliver, hvor de er. */
async function assertGroups(db) {
  const a = await group(db, A), b = await group(db, B);
  assert.equal(a.length, SIZE); assert.equal(b.length, SIZE);
  assert.ok(a.includes(1)); assert.ok(b.includes(2) && b.includes(3));
}

test("to samtidige om den sidste plads: præcis én får den, den anden venter i køen", { skip }, (t) => withWorld(t, async ({ db }) => {
  await request(db, 4); await request(db, 5);
  const got = await Promise.all([6, 7].map((n) => request(db, n)));
  assert.deepEqual(got.map((r) => r.status).sort(), ["accepted", "waiting"]);
  await assertGroups(db);
}));

test("ti samtidige om tre pladser: tre får dem, og ingen gruppe vokser", { skip }, (t) => withWorld(t, async ({ db }) => {
  for (let n = 31; n <= 40; n += 1) {
    await db.query("INSERT INTO public.teams(id,name,is_ai,league_division_id) VALUES ($1,$2,false,100)", [team(n), `Hold ${n}`]);
    await addRiders(db, n, 6);
  }
  const got = await Promise.all(Array.from({ length: 10 }, (_, i) => request(db, 31 + i)));
  assert.equal(got.filter((r) => r.status === "accepted").length, 3);
  assert.equal(got.filter((r) => r.status === "waiting" && r.groupId === null).length, 7);
  assert.equal(new Set(got.map((r) => r.replacedAiTeamId).filter(Boolean)).size, 3);
  await assertGroups(db);
}));

test("dobbelt tryk på samme tid: én tilmelding og én plads", { skip }, (t) => withWorld(t, async ({ db }) => {
  const got = await Promise.all([request(db, 4), request(db, 4), request(db, 4)]);
  assert.deepEqual(got.map((r) => r.status), ["accepted", "accepted", "accepted"]);
  assert.equal((await requests(db)).length, 1);
  await assertGroups(db);
}));

test("fortrydelse samtidig med tildelingen: enten med eller ikke med, aldrig begge dele", { skip }, (t) => withWorld(t, async ({ db }) => {
  await setTrainOnly(db, 4);
  for (const n of [11, 12]) await enter(db, RACE.a1, n);
  await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
  await request(db, 4, { now: MID });
  await finishRace(db, RACE.a1);
  const [open] = await waiting(db);
  const [settled, undone] = await Promise.all([db.query(SETTLE, settleArgs(open, { now: LATER })), withdraw(db, 4)]);
  const seated = (await group(db, A)).includes(4);
  assert.equal(undone.status, seated ? "accepted" : "withdrawn");
  assert.equal(settled.rows[0].r.status, seated ? "accepted" : "withdrawn");
  assert.equal(await trainOnly(db, 4), !seated, "Kun træning følger pladsen");
  await assertGroups(db);
}));

test("køen kørt to gange samtidig giver én plads", { skip }, (t) => withWorld(t, async ({ db }) => {
  for (const n of [11, 12]) await enter(db, RACE.a1, n);
  await enter(db, RACE.b1, 13);
  await startRace(db, RACE.a1); await startRace(db, RACE.b1);
  await request(db, 4, { now: MID });
  await finishRace(db, RACE.a1);
  const [open] = await waiting(db);
  const got = await Promise.all([1, 2].map(() => db.query(SETTLE, settleArgs(open, { now: LATER }))));
  assert.deepEqual(got.map((g) => g.rows[0].r.status), ["accepted", "accepted"]);
  assert.equal(got.filter((g) => g.rows[0].r.replacedAiTeamId).length, 1);
  await assertGroups(db);
}));

test("et computerhold, der er ved at blive udtaget eller nedlagt, springes over uden ventetid", { skip }, (t) => withWorld(t, async ({ db, connect }) => {
  const a = await connect(), b = await connect();
  await a.query("BEGIN");
  await a.query("SELECT pg_advisory_xact_lock(hashtext($1))", [team(11)]);
  assert.equal((await request(db, 4, { order: [team(11), team(12)] })).replacedAiTeamId, team(12));
  await b.query("BEGIN");
  await b.query("SELECT 1 FROM public.teams WHERE id=$1 FOR UPDATE", [team(13)]);
  assert.deepEqual(await request(db, 5), { status: "waiting", groupId: A }, "11 er låst, 13 er låst: holdet venter i stedet for at hænge");
  await a.query("COMMIT"); await b.query("COMMIT");
  assert.equal((await db.query(SETTLE, settleArgs((await waiting(db))[0]))).rows[0].r.replacedAiTeamId, team(11));
  await assertGroups(db);
}));

test("en nedlæggelse, der holder computerholdet og vil have gruppen, låser ikke tilmeldingen fast", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  // Samme rækkefølge som replace_retired_ai_youth_group: holdet FOR UPDATE, derefter gruppen.
  const a = await connect(), b = await connect();
  await b.query("BEGIN");
  const r = (await b.query(REQUEST, requestArgs(4, { order: [team(12)] }))).rows[0].r;
  assert.equal(r.replacedAiTeamId, team(12));
  await a.query("BEGIN");
  await a.query("SELECT 1 FROM public.teams WHERE id=$1 FOR UPDATE", [team(11)]);
  const retiring = a.query("SELECT 1 FROM public.league_divisions WHERE id=$1 FOR UPDATE", [A]);
  await blocked();
  await b.query("COMMIT");
  await retiring;
  await a.query("COMMIT");
  await assertGroups(db);
}));

test("tilmeldingen venter på omlægningen af grupperne, og omvendt", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  const a = await connect(), b = await connect();
  await a.query("BEGIN");
  await a.query("SELECT public.lock_youth_seats()");
  const joining = b.query(REQUEST, requestArgs(4));
  await blocked();
  assert.deepEqual(await requests(db), []);
  await a.query("COMMIT");
  assert.equal((await joining).rows[0].r.status, "accepted");
}));

test("en plan, der gemmes og lægges imens, får ingen nye hold, og grupperne passer stadig", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  const a = await connect(), b = await connect();
  await a.query("BEGIN");
  await a.query("SELECT public.lock_youth_seats()");
  await a.query("INSERT INTO public.youth_season_runs(id,season_id,status,plan) VALUES (gen_random_uuid(),$1,'riders','{}')", [S7]);
  const asked = b.query(REQUEST, requestArgs(4));
  await blocked();
  await a.query("COMMIT");
  assert.deepEqual((await asked).rows[0].r, { status: "waiting", groupId: null });
  assert.deepEqual(await group(db, A), [1, 11, 12]);
}));

test("en udtagelse, der gemmes imens, bliver ikke liggende hos det hold, der viger", { skip }, (t) => withWorld(t, async ({ db, connect }) => {
  const a = await connect();
  await a.query("BEGIN");
  await a.query("SELECT pg_advisory_xact_lock(hashtext($1))", [team(11)]);
  await enter(a, RACE.a2, 11);
  assert.equal((await request(db, 4, { order: [team(11), team(12)] })).replacedAiTeamId, team(12));
  await a.query("COMMIT");
  assert.deepEqual(await entered(db, RACE.a2), [11], "holdet, der blev, har stadig sin udtagelse");
  assert.equal((await request(db, 5, { order: [team(11)] })).replacedAiTeamId, team(11));
  assert.deepEqual(await entered(db, RACE.a2), []);
}));

test("skift til Kun træning samtidig med pladsen venter på pladsen, og managerens sidste valg gælder", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  const a = await connect(), b = await connect();
  await b.query("BEGIN");
  await b.query(REQUEST, requestArgs(4));
  const choosing = a.query("INSERT INTO public.team_youth_race_opt_outs(team_id,squad) VALUES ($1,'junior') ON CONFLICT DO NOTHING", [team(4)]);
  await blocked();
  await b.query("COMMIT");
  await choosing;
  assert.ok((await group(db, A)).includes(4));
  assert.equal(await trainOnly(db, 4), true);
}));

test("en afbrydelse midt i skiftet efterlader intet halvt", { skip }, (t) => withWorld(t, async ({ db, connect }) => {
  await setTrainOnly(db, 4); await enter(db, RACE.a2, 12);
  const a = await connect();
  await a.query("BEGIN");
  assert.equal((await a.query(REQUEST, requestArgs(4, { order: [team(12)] }))).rows[0].r.status, "accepted");
  await a.query("ROLLBACK");
  assert.deepEqual(await group(db, A), [1, 11, 12]);
  assert.deepEqual(await requests(db), []);
  assert.equal(await trainOnly(db, 4), true);
  assert.deepEqual(await entered(db, RACE.a2), [12]);
}));

test("en plads bliver fri, mens et nyt hold trykker: den, der har ventet længst, får den altid", { skip }, (t) => withWorld(t, async ({ db }) => {
  for (const n of [4, 5, 6]) await request(db, n);
  await request(db, 7);
  const [open] = await waiting(db);
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=$1", [team(4)]);
  const [settled, late] = await Promise.all([db.query(SETTLE, settleArgs(open, { now: LATER })), request(db, 8, { now: LATER })]);
  assert.equal(settled.rows[0].r.status, "accepted");
  assert.deepEqual(late, { status: "waiting", groupId: null });
  await assertGroups(db);
}));

test("en plads bliver fri i en anden gruppe, mens et nyt hold trykker: den, der er lovet en optaget gruppe, får den altid", { skip }, (t) => withWorld(t, async ({ db }) => {
  for (const [raceId, n] of [[RACE.a1, 11], [RACE.a1, 12], [RACE.b1, 13]]) await enter(db, raceId, n);
  await db.query("UPDATE public.races SET stages_completed=1, status='active' WHERE id=ANY($1)", [[RACE.a1, RACE.b1]]);
  assert.equal((await request(db, 4)).status, "waiting");
  const [open] = await waiting(db);
  await db.query("UPDATE public.races SET stages_completed=stages, status='completed' WHERE id=$1", [RACE.b1]);
  const [settled, late] = await Promise.all([db.query(SETTLE, settleArgs(open, { now: LATER })), request(db, 8, { now: LATER })]);
  assert.equal(settled.rows[0].r.status, "accepted");
  assert.equal(late.status, "waiting");
  await assertGroups(db);
}));
