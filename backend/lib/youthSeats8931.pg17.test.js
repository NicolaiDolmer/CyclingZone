// #8931 "Deltag" på en rigtig PostgreSQL 17-server: flere managers og computerhold på samme tid.
// PGlite har kun én forbindelse. Køres i CI på samme engangsserver som #9248 (ci.yml).
import test from "node:test";
import assert from "node:assert/strict";
import { openServer, transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { repairSeatStandings, showSeatInStandings } from "./youthSeatStanding.ts";
import {
  A, AUTO_REQUEST, B, MID, NOW, RACE, RECOMPUTE, REQUEST, S7, SETTLE, SIZE, addRiders, enter, entered, finishRace, group, migrate, migrateStandings, recompute, request, requestArgs, requests, result,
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

test("automatisk tilmelding, mens Kun træning gemmes: valget står, uanset hvem der er først", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  const OPT_OUT = "INSERT INTO public.team_youth_race_opt_outs(team_id,squad) VALUES ($1,'junior') ON CONFLICT DO NOTHING";
  const a = await connect(), b = await connect();
  // Valget er ved at blive gemt: tilmeldingen venter på det og giver ingen plads.
  await a.query("BEGIN");
  await a.query(OPT_OUT, [team(4)]);
  const joining = b.query(AUTO_REQUEST, requestArgs(4));
  await blocked();
  await a.query("COMMIT");
  assert.deepEqual((await joining).rows[0].r, { status: "skipped", reason: "train_only" });
  assert.deepEqual([await requests(db), await trainOnly(db, 4)], [[], true]);
  // Tilmeldingen er først: valget venter på den og slettes ikke.
  await b.query("BEGIN");
  assert.equal((await b.query(AUTO_REQUEST, requestArgs(5))).rows[0].r.status, "accepted");
  const choosing = a.query(OPT_OUT, [team(5)]);
  await blocked();
  await b.query("COMMIT");
  await choosing;
  assert.equal(await trainOnly(db, 5), true);
}));

test("køen, mens et ventende hold gemmer Kun træning: valget står, og holdet får ingen plads", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  await db.query("INSERT INTO public.youth_seat_requests(team_id,squad,season_id,created_at) VALUES ($1,'junior',$2,$3)", [team(4), S7, NOW]);
  const [open] = await waiting(db);
  const a = await connect(), b = await connect();
  await a.query("BEGIN");
  await a.query("INSERT INTO public.team_youth_race_opt_outs(team_id,squad) VALUES ($1,'junior')", [team(4)]);
  const settling = b.query(SETTLE, settleArgs(open));
  await blocked();
  await a.query("COMMIT");
  assert.deepEqual((await settling).rows[0].r, { status: "withdrawn", reason: "train_only" });
  assert.deepEqual([await trainOnly(db, 4), (await group(db, A)).includes(4)], [true, false]);
}));

test("automatisk tilmelding, mens manageren fortryder: holdet tilmeldes ikke igen", { skip }, (t) => withWorld(t, async ({ db, connect, blocked }) => {
  await db.query("INSERT INTO public.youth_seat_requests(team_id,squad,season_id,created_at) VALUES ($1,'junior',$2,$3)", [team(4), S7, NOW]);
  const a = await connect(), b = await connect();
  await a.query("BEGIN");
  await a.query("SELECT public.withdraw_youth_seat($1,'junior',$2)", [team(4), NOW]);
  const joining = b.query(AUTO_REQUEST, requestArgs(4));
  await blocked();
  await a.query("COMMIT");
  assert.deepEqual((await joining).rows[0].r, { status: "skipped", reason: "withdrawn" });
  assert.deepEqual((await requests(db)).map((r) => r.status), ["withdrawn"]);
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

/** Stillingen lige efter de første løb. Et andet løb er netop afgjort, og udregningen kører, da hold 4 får computerhold 11's plads. */
async function standingsWhileRecomputing(t, lockedTeam, run) {
  await withWorld(t, async ({ db, connect, blocked }) => {
    await migrateStandings(db);
    for (const [n, race, rank, points] of [[1, RACE.a1, 1, 40], [12, RACE.a1, 2, 20], [11, RACE.a1, 3, 5], [2, RACE.b1, 1, 30], [3, RACE.b1, 2, 10], [13, RACE.b1, 3, 8]]) {
      await result(db, race, n, rank, points);
    }
    await recompute(db);
    const holder = await connect(), race = await connect();
    await holder.query("BEGIN");
    await holder.query("SELECT 1 FROM public.youth_season_standings WHERE team_id=$1 FOR UPDATE", [team(lockedTeam)]);
    const running = race.query(RECOMPUTE, [S7, "junior"]);
    await blocked();
    const seat = await request(db, 4, { order: [team(11)] });
    assert.deepEqual([seat.status, seat.groupId, seat.replacedAiTeamId], ["accepted", A, team(11)]);
    const shown = showSeatInStandings(transport(db), { teamId: team(4), squad: "junior", seasonId: S7, groupId: A, replacedAiTeamId: team(11) });
    const table = async () => Object.fromEntries((await db.query(
      "SELECT team_id, league_division_id g, total_points p, rank_in_pool r FROM public.youth_season_standings WHERE squad='junior' ORDER BY team_id")).rows
      .map((row) => [Number(row.team_id.slice(-3)) - 100, [row.g, row.p, row.r]]));
    await run({ db, blocked, shown, running, finish: () => holder.query("COMMIT"), table });
    // Uanset rækkefølgen: ingen andre hold er ændret, og næste løb giver den fulde stilling.
    const now = await table();
    assert.deepEqual([1, 2, 3, 12, 13].map((n) => now[n]), [[A, 40, 1], [B, 30, 1], [B, 10, 2], [A, 20, 2], [B, 8, 3]]);
    await recompute(db);
    const after = await table();
    assert.deepEqual([after[4], after[11].slice(0, 2)], [[A, 0, 3], [null, 5]]);
  });
}

test("stillingen: udregningen har skrevet computerholdet, da pladsen gives: pladsen venter og får det sidste ord", { skip }, (t) =>
  standingsWhileRecomputing(t, 13, async ({ blocked, shown, running, finish, table }) => {
    await blocked(2);
    await finish(); await running; await shown;
    const now = await table();
    assert.deepEqual([now[4], now[11]], [[A, 0, null], [null, 5, null]]);
  }));

test("stillingen: pladsen skrives, før udregningen når computerholdet: det nye hold bliver stående", { skip }, (t) =>
  standingsWhileRecomputing(t, 1, async ({ db, shown, running, finish, table }) => {
    await shown;
    await finish(); await running;
    assert.deepEqual([(await table())[4], (await table())[11].slice(0, 2)], [[A, 0, null], [A, 5]], "udregningen skrev computerholdets gamle gruppe tilbage");
    assert.equal(await repairSeatStandings(transport(db), { seasonId: S7 }), 1);
    assert.deepEqual((await table())[11], [null, 5, null], "køens næste gennemløb retter det");
  }));
