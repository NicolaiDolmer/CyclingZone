// #9160 · Kø-funktionerne mod rigtig Postgres (pglite). Mocken i scoutQueue.test.js
// kender ikke Postgres' regler (fx at ON CONFLICT ikke må bruge en deferrable
// constraint som arbiter, Opus-dom 7/12 runde 2), så selve SQL'en prøves her.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const TEAM = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const R2 = "00000000-0000-4000-8000-0000000000a2";
const MISSION = { scope: "u23", targetPool: "free_agents" };
const migration = new URL("../../database/2026-12-07-9160-scout-queue.sql", import.meta.url);

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.teams (id uuid PRIMARY KEY);
    CREATE TABLE public.riders (id uuid PRIMARY KEY);
    CREATE TABLE public.app_config (key text PRIMARY KEY, value jsonb, description text);
  `);
  await db.query("INSERT INTO teams (id) VALUES ($1), ($2)", [TEAM, OTHER]);
  await db.query("INSERT INTO riders (id) VALUES ($1), ($2)", [R1, R2]);
  const sql = await readFile(migration, "utf8");
  await db.exec(sql);
  await db.exec(sql); // idempotent
  return db;
}

const one = async (db, q, args) => (await db.query(q, args)).rows[0];
const enqueue = (db, team, kind, rider, criteria, max = 5) =>
  one(db, "SELECT public.scout_queue_enqueue($1, $2, $3, $4, $5) AS r", [team, kind, rider, criteria ? JSON.stringify(criteria) : null, max]).then((x) => x.r);
const queue = async (db, team = TEAM) =>
  (await db.query("SELECT id, kind, rider_id, position, waiting_reason FROM scout_queue WHERE team_id = $1 ORDER BY position", [team])).rows;

test("enqueue: bagerst, loft, dublet og et andet holds kø", async (t) => {
  const db = await setup(t);
  const a = await enqueue(db, TEAM, "target", R1);
  assert.equal(a.ok, true);
  assert.equal(a.item.position, 1);
  assert.deepEqual(await enqueue(db, TEAM, "target", R1), { ok: false, error: "already_queued" });
  assert.equal((await enqueue(db, TEAM, "mission", null, MISSION)).item.position, 2);
  assert.deepEqual(await enqueue(db, TEAM, "mission", null, MISSION, 2), { ok: false, error: "queue_full", queueMax: 2 });
  assert.equal((await enqueue(db, OTHER, "target", R1)).ok, true, "samme rytter må stå i et andet holds kø");
  await assert.rejects(
    () => db.query("INSERT INTO scout_queue (team_id, kind, rider_id, position) VALUES ($1, 'target', $2, 9)", [TEAM, R1]),
    /scout_queue_team_rider_uq/,
    "unik-indekset er sidste værn",
  );
});

test("requeue: virker med den deferrable plads-regel og lægger tilbage på samme plads", async (t) => {
  const db = await setup(t);
  const a = (await enqueue(db, TEAM, "target", R1)).item;
  await enqueue(db, TEAM, "target", R2);
  await db.query("DELETE FROM scout_queue WHERE id = $1", [a.id]); // claim
  const back = await one(db, "SELECT public.scout_queue_requeue($1) AS r", [JSON.stringify({ ...a, waiting_reason: "funds" })]);
  assert.equal(back.r, true);
  assert.deepEqual((await queue(db)).map((q) => [q.id, q.position, q.waiting_reason]), [[a.id, 1, "funds"], [(await queue(db))[1].id, 2, null]]);
});

test("requeue: er pladsen taget i mellemtiden, rykkes resten ned", async (t) => {
  const db = await setup(t);
  const a = (await enqueue(db, TEAM, "target", R1)).item;
  await db.query("DELETE FROM scout_queue WHERE id = $1", [a.id]); // claim: køen er tom
  const b = (await enqueue(db, TEAM, "target", R2)).item; // tager plads 1
  assert.equal(b.position, 1);
  assert.equal((await one(db, "SELECT public.scout_queue_requeue($1) AS r", [JSON.stringify(a)])).r, true);
  assert.deepEqual((await queue(db)).map((q) => [q.id, q.position]), [[a.id, 1], [b.id, 2]]);
});

test("requeue: samme id eller samme rytter i køen → intet sker", async (t) => {
  const db = await setup(t);
  const a = (await enqueue(db, TEAM, "target", R1)).item;
  assert.equal((await one(db, "SELECT public.scout_queue_requeue($1) AS r", [JSON.stringify(a)])).r, false);
  await db.query("DELETE FROM scout_queue WHERE id = $1", [a.id]);
  await enqueue(db, TEAM, "target", R1); // spilleren lagde rytteren i kø igen
  assert.equal((await one(db, "SELECT public.scout_queue_requeue($1) AS r", [JSON.stringify(a)])).r, false);
  assert.equal((await queue(db)).length, 1);
});

test("move: bytter plads i én transaktion; kanten er en no-op", async (t) => {
  const db = await setup(t);
  const a = (await enqueue(db, TEAM, "target", R1)).item;
  const b = (await enqueue(db, TEAM, "target", R2)).item;
  assert.deepEqual((await one(db, "SELECT public.scout_queue_move($1, $2, 'up') AS r", [TEAM, b.id])).r, { ok: true });
  assert.deepEqual((await queue(db)).map((q) => q.id), [b.id, a.id]);
  assert.deepEqual((await one(db, "SELECT public.scout_queue_move($1, $2, 'up') AS r", [TEAM, b.id])).r, { ok: true, unchanged: true });
  assert.deepEqual((await one(db, "SELECT public.scout_queue_move($1, $2, 'up') AS r", [OTHER, b.id])).r, { ok: false, error: "not_found" });
});

test("lease: kun én kalder får den; den udløber; token skifter ved overtagelse", async (t) => {
  const db = await setup(t);
  const tok1 = "00000000-0000-4000-8000-0000000000f1";
  const tok2 = "00000000-0000-4000-8000-0000000000f2";
  assert.equal((await one(db, "SELECT public.scout_queue_try_lease($1, 120, $2) AS r", [TEAM, tok1])).r, true);
  assert.equal((await one(db, "SELECT public.scout_queue_try_lease($1, 120, $2) AS r", [TEAM, tok2])).r, false);
  await db.query("UPDATE scout_queue_lease SET until = now() - interval '1 second' WHERE team_id = $1", [TEAM]);
  assert.equal((await one(db, "SELECT public.scout_queue_try_lease($1, 120, $2) AS r", [TEAM, tok2])).r, true);
  assert.equal((await one(db, "SELECT token FROM scout_queue_lease WHERE team_id = $1", [TEAM])).token, tok2);
  // Den gamle kørsel sletter kun med sit eget token: intet sker.
  await db.query("DELETE FROM scout_queue_lease WHERE team_id = $1 AND token = $2", [TEAM, tok1]);
  assert.equal((await db.query("SELECT 1 FROM scout_queue_lease")).rows.length, 1);
});

test("rettigheder: kun service_role må kalde funktionerne; de er SECURITY INVOKER", async (t) => {
  const db = await setup(t);
  const rows = (await db.query(`
    SELECT p.proname, p.prosecdef,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
    FROM pg_proc p WHERE p.proname LIKE 'scout_queue_%' ORDER BY p.proname`)).rows;
  assert.equal(rows.length, 4);
  for (const r of rows) {
    assert.equal(r.prosecdef, false, `${r.proname} er SECURITY INVOKER`);
    assert.equal(r.anon, false);
    assert.equal(r.authed, false);
    assert.equal(r.service, true);
  }
});
