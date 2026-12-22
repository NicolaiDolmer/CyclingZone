// #8931 på en rigtig PostgreSQL 17-server: to kørsler samtidig, og en udtagelse, der gemmes imens.
// PGlite har kun én forbindelse. Køres i CI på samme engangsserver som #9248 (ci.yml).
import test from "node:test";
import assert from "node:assert/strict";
import { openServer } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { NOW, PLAN, RACE, RUN, S6, S7, junior, layout, migrate, seed, team } from "./__fixtures__/youthSeasonRun8931World.js";

const port = process.env.RACE_SLOT_PG_PORT;
const skip = port ? false : "RACE_SLOT_PG_PORT is not set";
test("CI kører prøverne", { skip: !process.env.RACE_SLOT_REQUIRE_NATIVE }, () => assert.ok(port));

const APPLY = "SELECT public.apply_youth_season_groups($1, $2) AS r";
const SAVE = "INSERT INTO public.youth_season_runs(id,season_id,status,plan) VALUES ($1,$2,'riders',$3)";

async function withWorld(t, run) {
  const db = await openServer(t, port, { now: NOW });
  await migrate(db);
  await seed(db);
  await db.query("INSERT INTO public.riders(id,team_id,squad,firstname,lastname,is_retired,contract_end_season) SELECT gen_random_uuid(),$1,'junior','x',n::text,false,8 FROM generate_series(1,2) n", [team(8)]);
  const a = await db.connect(), b = await db.connect();
  const waiting = async () => {
    for (let i = 0; i < 100; i += 1) {
      const { rows } = await db.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
      if (rows.length) return;
      await new Promise((r) => { setTimeout(r, 20); });
    }
    assert.fail("den anden forbindelse ventede aldrig på låsen");
  };
  try { await run({ db, a, b, waiting }); } finally { a.release(true); b.release(true); }
}

test("to samtidige kørsler: kun den ene lægger om, og kun én plan kan være i gang", { skip }, (t) => withWorld(t, async ({ db, a, b, waiting }) => {
  await db.query(SAVE, [RUN, S7, JSON.stringify(PLAN)]);
  await assert.rejects(db.query(SAVE, [S6, S7, JSON.stringify(PLAN)]), (e) => e.code === "23505");
  await a.query("BEGIN");
  const first = (await a.query(APPLY, [RUN, NOW])).rows[0].r;
  const second = b.query(APPLY, [RUN, NOW]);
  await waiting();
  await a.query("COMMIT");
  assert.equal(first.applied, true);
  assert.deepEqual((await second).rows[0].r, { applied: false, already: true });
}));

test("en udtagelse, der er ved at blive gemt, ventes der på, og den ryddes med de andre", { skip }, (t) => withWorld(t, async ({ db, a, b, waiting }) => {
  await db.query(SAVE, [RUN, S7, JSON.stringify(PLAN)]);
  await a.query("BEGIN");
  await a.query("SELECT pg_advisory_xact_lock(hashtext($1))", [team(2)]);
  await a.query("INSERT INTO public.race_entries(race_id,rider_id,team_id,is_auto_filled) VALUES ($1,$2,$3,true)", [RACE.a, junior(2, 2), team(2)]);
  const applied = b.query(APPLY, [RUN, NOW]);
  await waiting();
  await a.query("COMMIT");
  assert.equal((await applied).rows[0].r.removedEntries, 5);
  assert.ok(!(await layout(db)).entries.some((e) => e.includes(team(2))));
}));

test("et computerhold, der nedlægges samtidig, låser holdet og så gruppen: ingen fastlåsning", { skip }, (t) => withWorld(t, async ({ db, a, b, waiting }) => {
  // Samme rækkefølge som replace_retired_ai_youth_group: holdet FOR UPDATE, derefter gruppen.
  await db.query(SAVE, [RUN, S7, JSON.stringify(PLAN)]);
  await a.query("BEGIN");
  await a.query("SELECT 1 FROM public.teams WHERE id=$1 FOR UPDATE", [team(2)]);
  const applied = b.query(APPLY, [RUN, NOW]);
  await waiting();
  await a.query("SET LOCAL lock_timeout = '2s'");
  await a.query("SELECT 1 FROM public.league_divisions WHERE squad IN ('u23','junior') ORDER BY id FOR UPDATE");
  await a.query("COMMIT");
  assert.equal((await applied).rows[0].r.applied, true);
}));

test("den fælles pladslås holder en tildeling af én plads og omlægningen adskilt", { skip }, (t) => withWorld(t, async ({ db, a, b, waiting }) => {
  await db.query(SAVE, [RUN, S7, JSON.stringify(PLAN)]);
  await a.query("BEGIN");
  await a.query("SELECT public.lock_youth_seats('u23')");
  const applied = b.query(APPLY, [RUN, NOW]);
  await waiting();
  assert.equal((await db.query("SELECT status FROM public.youth_season_runs WHERE id=$1", [RUN])).rows[0].status, "riders");
  await a.query("COMMIT");
  assert.equal((await applied).rows[0].r.applied, true);
  await assert.rejects(db.query("SELECT public.lock_youth_seats('senior')"), /unknown_squad/);
}));
