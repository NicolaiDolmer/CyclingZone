// #9160 · Kø til talentspejdere: ren logik mod en lille in-memory-fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueScoutJob, removeQueued, moveQueued, promoteScoutQueue, loadQueue, queueMaxFor, QUEUE_MAX_FREE, QUEUE_MAX_PRO } from "./scoutQueue.js";

// Minimal kædebar fake for scout_queue (select/insert/update/delete + eq/order/single).
function makeFake(rows = []) {
  const db = { scout_queue: rows.map((r) => ({ waiting_reason: null, created_at: "2026-12-07T00:00:00Z", ...r })) };
  let seq = 100;
  function query(table) {
    const filters = [];
    let op = "select";
    let payload = null;
    let orderKey = null;
    const run = () => {
      let list = db[table].filter((r) => filters.every(([k, v]) => r[k] === v));
      if (op === "insert") {
        const row = { id: `q${seq++}`, waiting_reason: null, created_at: "2026-12-07T00:00:00Z", ...payload };
        db[table].push(row);
        return { data: [row], error: null };
      }
      if (op === "update") {
        list.forEach((r) => Object.assign(r, payload));
        return { data: list, error: null };
      }
      if (op === "delete") {
        db[table] = db[table].filter((r) => !list.includes(r));
        return { data: list, error: null };
      }
      if (orderKey) list = [...list].sort((a, b) => a[orderKey] - b[orderKey]);
      return { data: list.map((r) => ({ ...r })), error: null };
    };
    const q = {
      select() { return q; },
      insert(p) { op = "insert"; payload = p; return q; },
      update(p) { op = "update"; payload = p; return q; },
      delete() { op = "delete"; return q; },
      eq(k, v) { filters.push([k, v]); return q; },
      order(k) { orderKey = k; return q; },
      single() { const r = run(); return Promise.resolve({ data: r.data[0] ?? null, error: null }); },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return q;
  }
  return { db, from: (t) => query(t) };
}

const MISSION = { scope: "u23", targetPool: "free_agents" };

test("enqueue: lægger bagerst og afviser dubletter af samme rytter", async () => {
  const sb = makeFake([{ id: "a", team_id: "t1", kind: "mission", rider_id: null, mission_criteria: MISSION, position: 1 }]);
  const r = await enqueueScoutJob({ teamId: "t1", kind: "target", riderId: "r1" }, sb);
  assert.equal(r.ok, true);
  assert.equal(r.item.position, 2);
  const dup = await enqueueScoutJob({ teamId: "t1", kind: "target", riderId: "r1" }, sb);
  assert.deepEqual(dup, { ok: false, error: "already_queued" });
});

test("enqueue: højst 5 uden Pro; andre holds kø tæller ikke", async () => {
  const rows = Array.from({ length: QUEUE_MAX_FREE }, (_, i) => ({ id: `x${i}`, team_id: "t1", kind: "mission", rider_id: null, mission_criteria: MISSION, position: i + 1 }));
  const sb = makeFake(rows);
  assert.deepEqual(await enqueueScoutJob({ teamId: "t1", kind: "mission", criteria: MISSION }, sb), { ok: false, error: "queue_full", queueMax: QUEUE_MAX_FREE });
  assert.equal((await enqueueScoutJob({ teamId: "t1", kind: "mission", criteria: MISSION, queueMax: QUEUE_MAX_PRO }, sb)).ok, true);
  assert.equal((await enqueueScoutJob({ teamId: "t2", kind: "mission", criteria: MISSION }, sb)).ok, true);
});

test("queueMaxFor: 25 med Pro, ellers 5", async () => {
  assert.equal(await queueMaxFor("t1", null, { isProFn: async () => true }), QUEUE_MAX_PRO);
  assert.equal(await queueMaxFor("t1", null, { isProFn: async () => false }), QUEUE_MAX_FREE);
});

test("enqueue: ugyldig mission eller target uden rytter afvises", async () => {
  const sb = makeFake();
  assert.equal((await enqueueScoutJob({ teamId: "t1", kind: "mission", criteria: { scope: "u23", targetPool: "nope" } }, sb)).error, "invalid_target_pool");
  assert.equal((await enqueueScoutJob({ teamId: "t1", kind: "target" }, sb)).error, "invalid_kind");
});

test("remove: kun eget hold", async () => {
  const sb = makeFake([{ id: "a", team_id: "t1", kind: "target", rider_id: "r1", mission_criteria: null, position: 1 }]);
  assert.deepEqual(await removeQueued({ teamId: "t2", id: "a" }, sb), { ok: false, error: "not_found" });
  assert.deepEqual(await removeQueued({ teamId: "t1", id: "a" }, sb), { ok: true });
  assert.equal(sb.db.scout_queue.length, 0);
});

test("move: bytter plads med naboen; kanten er en no-op", async () => {
  const sb = makeFake([
    { id: "a", team_id: "t1", kind: "target", rider_id: "r1", mission_criteria: null, position: 1 },
    { id: "b", team_id: "t1", kind: "target", rider_id: "r2", mission_criteria: null, position: 2 },
  ]);
  assert.deepEqual(await moveQueued({ teamId: "t1", id: "b", dir: "up" }, sb), { ok: true });
  assert.deepEqual((await loadQueue("t1", sb)).map((q) => q.id), ["b", "a"]);
  assert.deepEqual(await moveQueued({ teamId: "t1", id: "b", dir: "up" }, sb), { ok: true, unchanged: true });
  assert.equal((await moveQueued({ teamId: "t1", id: "b", dir: "sideways" }, sb)).error, "invalid_direction");
});

function starters(results) {
  const calls = [];
  const next = (kind, args) => { calls.push({ kind, ...args }); return results.shift() ?? { ok: false, error: "capacity" }; };
  return {
    calls,
    startTargetAssignment: async (args) => next("target", args),
    startMission: async (args) => next("mission", args),
  };
}

test("promote: starter forreste opgaver, til spejderne er optaget", async () => {
  const sb = makeFake([
    { id: "a", team_id: "t1", kind: "target", rider_id: "r1", mission_criteria: null, position: 1 },
    { id: "b", team_id: "t1", kind: "mission", rider_id: null, mission_criteria: MISSION, position: 2 },
    { id: "c", team_id: "t1", kind: "target", rider_id: "r3", mission_criteria: null, position: 3 },
  ]);
  const s = starters([{ ok: true }, { ok: true }, { ok: false, error: "capacity" }]);
  const r = await promoteScoutQueue({ teamId: "t1", supabase: sb, seasonId: "s1", starters: s });
  assert.equal(r.started, 2);
  assert.deepEqual(s.calls.map((c) => c.kind), ["target", "mission", "target"]);
  assert.deepEqual(s.calls[1].criteria, MISSION);
  assert.deepEqual((await loadQueue("t1", sb)).map((q) => q.id), ["c"]);
});

test("promote: mangler penge → opgaven bliver stående (markeret), og den næste starter", async () => {
  const sb = makeFake([
    { id: "a", team_id: "t1", kind: "mission", rider_id: null, mission_criteria: MISSION, position: 1 },
    { id: "b", team_id: "t1", kind: "target", rider_id: "r2", mission_criteria: null, position: 2 },
    { id: "c", team_id: "t1", kind: "target", rider_id: "r3", mission_criteria: null, position: 3 },
  ]);
  const s = starters([{ ok: false, error: "insufficient_available_balance" }, { ok: true }, { ok: false, error: "capacity" }]);
  const r = await promoteScoutQueue({ teamId: "t1", supabase: sb, seasonId: "s1", starters: s });
  assert.equal(r.started, 1);
  assert.deepEqual(s.calls.map((c) => c.kind), ["mission", "target", "target"]);
  const queue = await loadQueue("t1", sb);
  assert.deepEqual(queue.map((q) => [q.id, q.waiting_reason]), [["a", "funds"], ["c", null]]);
});

test("promote: en opgave der aldrig kan starte fjernes, og køen går videre", async () => {
  const sb = makeFake([
    { id: "a", team_id: "t1", kind: "target", rider_id: "r1", mission_criteria: null, position: 1 },
    { id: "b", team_id: "t1", kind: "target", rider_id: "r2", mission_criteria: null, position: 2 },
  ]);
  const s = starters([{ ok: false, error: "already_max_level" }, { ok: true }]);
  const r = await promoteScoutQueue({ teamId: "t1", supabase: sb, seasonId: "s1", starters: s });
  assert.equal(r.started, 1);
  assert.equal((await loadQueue("t1", sb)).length, 0);
});

test("promote: tom kø kalder ingen start", async () => {
  const s = starters([]);
  const r = await promoteScoutQueue({ teamId: "t1", supabase: makeFake(), seasonId: "s1", starters: s });
  assert.equal(r.started, 0);
  assert.equal(s.calls.length, 0);
});
