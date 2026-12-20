// #9160 · Kø til talentspejdere: ren logik mod en lille in-memory-fake.
// Fake'ens rpc'er spejler SQL-funktionerne i database/2026-12-07-9160-scout-queue.sql
// (enqueue/requeue/move under holdets lås, lease pr. hold).
import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueScoutJob, removeQueued, moveQueued, promoteScoutQueue, loadQueue, queueMaxFor, sanitizeMissionCriteria, QUEUE_MAX_FREE, QUEUE_MAX_PRO } from "./scoutQueue.js";

// Fast testur (AGENTS 16): ingen test må hvile på systemuret.
const NOW = new Date("2026-12-07T12:00:00Z");
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const R = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const Q = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, "0")}`;

// Minimal kædebar fake for scout_queue/scout_queue_lease/seasons + rpc.
function makeFake(rows = [], { failDelete = 0 } = {}) {
  const db = {
    scout_queue: rows.map((r) => ({ waiting_reason: null, created_at: "2026-12-07T00:00:00Z", ...r })),
    scout_queue_lease: [],
  };
  let seq = 900;
  let deleteFailuresLeft = failDelete;
  const calls = [];
  function query(table) {
    const filters = [];
    let op = "select";
    let orderKey = null;
    const run = () => {
      let list = db[table].filter((r) => filters.every(([k, v]) => r[k] === v));
      if (op === "delete") {
        if (table === "scout_queue" && deleteFailuresLeft > 0) {
          deleteFailuresLeft -= 1;
          return { data: null, error: { message: "network down" } };
        }
        db[table] = db[table].filter((r) => !list.includes(r));
        return { data: list, error: null };
      }
      if (orderKey) list = [...list].sort((a, b) => a[orderKey] - b[orderKey]);
      return { data: list.map((r) => ({ ...r })), error: null };
    };
    const q = {
      select() { return q; },
      delete() { op = "delete"; return q; },
      eq(k, v) { filters.push([k, v]); return q; },
      order(k) { orderKey = k; return q; },
      range() { return q; },
      maybeSingle() { return Promise.resolve({ data: table === "seasons" ? { id: "S1" } : null, error: null }); },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return q;
  }
  const rpcs = {
    scout_queue_enqueue({ p_team, p_kind, p_rider, p_criteria, p_max }) {
      const mine = db.scout_queue.filter((r) => r.team_id === p_team);
      if (mine.length >= p_max) return { ok: false, error: "queue_full", queueMax: p_max };
      if (p_kind === "target" && mine.some((r) => r.kind === "target" && r.rider_id === p_rider)) return { ok: false, error: "already_queued" };
      const position = mine.reduce((m, r) => Math.max(m, r.position), 0) + 1;
      const row = { id: Q(seq++), team_id: p_team, kind: p_kind, rider_id: p_rider, mission_criteria: p_criteria, position, waiting_reason: null, created_at: "2026-12-07T00:00:00Z" };
      db.scout_queue.push(row);
      return { ok: true, item: { ...row } };
    },
    scout_queue_requeue({ p_item }) {
      const mine = db.scout_queue.filter((r) => r.team_id === p_item.team_id);
      if (db.scout_queue.some((r) => r.id === p_item.id)) return false;
      if (p_item.kind === "target" && mine.some((r) => r.kind === "target" && r.rider_id === p_item.rider_id)) return false;
      if (mine.some((r) => r.position === p_item.position)) mine.filter((r) => r.position >= p_item.position).forEach((r) => { r.position += 1; });
      db.scout_queue.push({ ...p_item });
      return true;
    },
    scout_queue_move({ p_team, p_id, p_dir }) {
      const mine = db.scout_queue.filter((r) => r.team_id === p_team).sort((a, b) => a.position - b.position);
      const i = mine.findIndex((r) => r.id === p_id);
      if (i === -1) return { ok: false, error: "not_found" };
      const o = mine[p_dir === "up" ? i - 1 : i + 1];
      if (!o) return { ok: true, unchanged: true };
      [mine[i].position, o.position] = [o.position, mine[i].position];
      mine[i].waiting_reason = null; o.waiting_reason = null;
      return { ok: true };
    },
    scout_queue_try_lease({ p_team, p_token }) {
      if (db.scout_queue_lease.some((l) => l.team_id === p_team)) return false;
      db.scout_queue_lease.push({ team_id: p_team, token: p_token });
      return true;
    },
  };
  return {
    db,
    calls,
    from: (t) => query(t),
    rpc: async (name, args) => {
      calls.push(name);
      await Promise.resolve(); // et "netværks"-hop, så parallelle kald faktisk fletter
      return { data: rpcs[name](args), error: null };
    },
  };
}

const MISSION = { scope: "u23", targetPool: "free_agents" };
const row = (n, o) => ({ id: Q(n), team_id: T1, kind: "target", rider_id: R(n), mission_criteria: null, position: n, ...o });

test("enqueue: lægger bagerst og afviser dubletter af samme rytter", async () => {
  const sb = makeFake([row(1, { kind: "mission", rider_id: null, mission_criteria: MISSION })]);
  const r = await enqueueScoutJob({ teamId: T1, kind: "target", riderId: R(5) }, sb);
  assert.equal(r.ok, true);
  assert.equal(r.item.position, 2);
  assert.deepEqual(await enqueueScoutJob({ teamId: T1, kind: "target", riderId: R(5) }, sb), { ok: false, error: "already_queued" });
});

test("enqueue: højst 5 uden Pro; andre holds kø tæller ikke", async () => {
  const sb = makeFake(Array.from({ length: QUEUE_MAX_FREE }, (_, i) => row(i + 1, { kind: "mission", rider_id: null, mission_criteria: MISSION })));
  assert.deepEqual(await enqueueScoutJob({ teamId: T1, kind: "mission", criteria: MISSION }, sb), { ok: false, error: "queue_full", queueMax: QUEUE_MAX_FREE });
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "mission", criteria: MISSION, queueMax: QUEUE_MAX_PRO }, sb)).ok, true);
  assert.equal((await enqueueScoutJob({ teamId: T2, kind: "mission", criteria: MISSION }, sb)).ok, true);
});

test("queueMaxFor: 25 med Pro, ellers 5", async () => {
  assert.equal(await queueMaxFor(T1, null, { isProFn: async () => true }), QUEUE_MAX_PRO);
  assert.equal(await queueMaxFor(T1, null, { isProFn: async () => false }), QUEUE_MAX_FREE);
});

test("enqueue: ugyldig mission, ukendte felter og ugyldigt rytter-id afvises før databasen", async () => {
  const sb = makeFake();
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "mission", criteria: { scope: "u23", targetPool: "nope" } }, sb)).error, "invalid_criteria");
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "target" }, sb)).error, "invalid_rider");
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "target", riderId: "not-a-uuid" }, sb)).error, "invalid_rider");
  assert.equal(sb.calls.length, 0);
  const ok = await enqueueScoutJob({ teamId: T1, kind: "mission", criteria: { scope: "country", value: "dk", evil: { x: 1 } } }, sb);
  assert.deepEqual(ok.item.mission_criteria, { scope: "country", value: "dk", targetPool: "free_agents" });
});

test("sanitizeMissionCriteria: kun scope, value og targetPool; lange tekster afvises", () => {
  assert.deepEqual(sanitizeMissionCriteria({ scope: "u23", foo: 1 }), { scope: "u23", targetPool: "free_agents" });
  assert.equal(sanitizeMissionCriteria({ scope: "x".repeat(65) }), null);
  assert.equal(sanitizeMissionCriteria({ scope: "u23", value: 5 }), null);
  assert.equal(sanitizeMissionCriteria(null), null);
  assert.equal(sanitizeMissionCriteria(["u23"]), null);
});

test("remove: kun eget hold", async () => {
  const sb = makeFake([row(1)]);
  assert.deepEqual(await removeQueued({ teamId: T2, id: Q(1) }, sb), { ok: false, error: "not_found" });
  assert.equal((await removeQueued({ teamId: T1, id: Q(1) }, sb)).ok, true);
  assert.equal(sb.db.scout_queue.length, 0);
  assert.deepEqual(await removeQueued({ teamId: T1, id: "nope" }, sb), { ok: false, error: "not_found" });
});

test("move: bytter plads med naboen; kanten er en no-op", async () => {
  const sb = makeFake([row(1), row(2)]);
  assert.deepEqual(await moveQueued({ teamId: T1, id: Q(2), dir: "up" }, sb), { ok: true });
  assert.deepEqual((await loadQueue(T1, sb)).map((q) => q.id), [Q(2), Q(1)]);
  assert.deepEqual(await moveQueued({ teamId: T1, id: Q(2), dir: "up" }, sb), { ok: true, unchanged: true });
  assert.equal((await moveQueued({ teamId: T1, id: Q(2), dir: "sideways" }, sb)).error, "invalid_direction");
});

function starters(results) {
  const calls = [];
  const next = async (kind, args) => {
    calls.push({ kind, ...args });
    await new Promise((r) => setTimeout(r, 1)); // start tager tid, så parallelle kørsler overlapper
    return results.shift() ?? { ok: false, error: "capacity" };
  };
  return {
    calls,
    startTargetAssignment: async (args) => next("target", args),
    startMission: async (args) => next("mission", args),
  };
}

test("promote: starter forreste opgaver, til spejderne er optaget; resten bliver på plads", async () => {
  const sb = makeFake([row(1), row(2, { kind: "mission", rider_id: null, mission_criteria: MISSION }), row(3)]);
  const s = starters([{ ok: true }, { ok: true }, { ok: false, error: "capacity" }]);
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 2);
  assert.deepEqual(s.calls.map((c) => c.kind), ["target", "mission", "target"]);
  assert.deepEqual(s.calls[1].criteria, MISSION);
  assert.deepEqual((await loadQueue(T1, sb)).map((q) => [q.id, q.position]), [[Q(3), 3]]);
  assert.equal(sb.db.scout_queue_lease.length, 0, "lease frigives");
});

test("promote: mangler penge → opgaven bliver stående på sin plads (markeret), og den næste starter", async () => {
  const sb = makeFake([row(1, { kind: "mission", rider_id: null, mission_criteria: MISSION }), row(2), row(3)]);
  const s = starters([{ ok: false, error: "insufficient_available_balance" }, { ok: true }, { ok: false, error: "capacity" }]);
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 1);
  assert.deepEqual(s.calls.map((c) => c.kind), ["mission", "target", "target"]);
  assert.deepEqual((await loadQueue(T1, sb)).map((q) => [q.id, q.position, q.waiting_reason]), [[Q(1), 1, "funds"], [Q(3), 3, null]]);
});

test("promote: en opgave der aldrig kan starte fjernes, og køen går videre", async () => {
  const sb = makeFake([row(1), row(2)]);
  const s = starters([{ ok: false, error: "already_max_level" }, { ok: true }]);
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 1);
  assert.equal((await loadQueue(T1, sb)).length, 0);
});

test("promote: tom kø kalder ingen start", async () => {
  const s = starters([]);
  const r = await promoteScoutQueue({ teamId: T1, supabase: makeFake(), seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 0);
  assert.equal(s.calls.length, 0);
});

// Opus-dom 7/12 fund 1 + 6: to faner eller GET + sweep på samme tid.
test("promote: to parallelle kørsler på samme kø giver præcis ét start-kald pr. opgave", async () => {
  const sb = makeFake([row(1)]);
  const s = starters([{ ok: true }, { ok: true }]);
  const [a, b] = await Promise.all([
    promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW }),
    promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW }),
  ]);
  assert.equal(s.calls.length, 1);
  assert.equal(a.started + b.started, 1);
  assert.equal((await loadQueue(T1, sb)).length, 0);
});

test("promote: også uden lease starter samme række kun én gang (claim før start)", async () => {
  const sb = makeFake([row(1)]);
  sb.db.scout_queue_lease = [];
  const origRpc = sb.rpc;
  sb.rpc = async (name, args) => (name === "scout_queue_try_lease" ? { data: true, error: null } : origRpc(name, args));
  const s = starters([{ ok: true }, { ok: true }]);
  await Promise.all([
    promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW }),
    promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW }),
  ]);
  assert.equal(s.calls.length, 1);
});

test("promote: slettefejl (claim) starter intet og betaler intet; næste kørsel tager opgaven", async () => {
  const sb = makeFake([row(1)], { failDelete: 1 });
  const s = starters([{ ok: true }]);
  await assert.rejects(() => promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW }));
  assert.equal(s.calls.length, 0, "intet start-kald, når rækken ikke kunne gøres til vores");
  assert.equal(sb.db.scout_queue_lease.length, 0, "lease frigives også ved fejl");
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 1);
  assert.equal(s.calls.length, 1);
});

// Opus-dom runde 2, fund 2: en start der kaster, kan have trukket pengene. Den lægges ikke tilbage.
test("promote: en start der kaster, lægges IKKE tilbage; kørslen stopper og frigiver lease", async () => {
  const sb = makeFake([row(1), row(2)]);
  let calls = 0;
  const s = { startTargetAssignment: async () => { calls += 1; throw new Error("boom"); }, startMission: async () => ({ ok: true }) };
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 0);
  assert.equal(calls, 1, "kørslen stopper efter kastet");
  assert.deepEqual((await loadQueue(T1, sb)).map((q) => q.id), [Q(2)], "den kastede opgave er væk, resten står");
  assert.equal(sb.db.scout_queue_lease.length, 0);
});

test("promote: en kørsel sletter kun sin egen lease (token)", async () => {
  const sb = makeFake([row(1)]);
  const origRpc = sb.rpc;
  // Lease'en udløber midt i kørslen, og en anden kørsel tager den med sit eget token.
  const s = {
    startTargetAssignment: async () => {
      sb.db.scout_queue_lease = [{ team_id: T1, token: "other-run" }];
      return { ok: true };
    },
    startMission: async () => ({ ok: true }),
  };
  sb.rpc = origRpc;
  await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.deepEqual(sb.db.scout_queue_lease, [{ team_id: T1, token: "other-run" }], "den anden kørsels lease står");
});

test("promote: en anden kørsel holder holdets lease → denne starter intet", async () => {
  const sb = makeFake([row(1)]);
  sb.db.scout_queue_lease.push({ team_id: T1 });
  const s = starters([{ ok: true }]);
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.deepEqual(r, { started: 0, busy: true });
  assert.equal(s.calls.length, 0);
});

test("sweep: med kontakten slukket rører køen intet", async () => {
  const sb = makeFake([row(1)]);
  sb.from = ((orig) => (t) => {
    if (t === "app_config") {
      const q = { select: () => q, eq: () => q, in: () => q, maybeSingle: async () => ({ data: { value: "off" }, error: null }), then: (res) => Promise.resolve({ data: [{ key: "scout_queue_9160", value: "off" }], error: null }).then(res) };
      return q;
    }
    return orig(t);
  })(sb.from);
  const { promoteAllScoutQueues } = await import("./scoutQueue.js");
  const s = starters([{ ok: true }]);
  const r = await promoteAllScoutQueues({ supabase: sb, now: NOW, starters: s });
  assert.deepEqual(r, { teams: 0, started: 0, failed: 0 });
  assert.equal(s.calls.length, 0);
  assert.equal(sb.db.scout_queue.length, 1);
});

test("promote: forfaldne målundersøgelser fuldføres før køen starter (Codex P1)", async () => {
  const sb = makeFake([row(1)]);
  const order = [];
  const s = starters([{ ok: true }]);
  const orig = s.startTargetAssignment;
  s.startTargetAssignment = async (...a) => { order.push("start"); return orig(...a); };
  s.completeDueTargets = async ({ teamId, now }) => { order.push(`complete:${teamId}:${now.toISOString()}`); return { completed: 1 }; };
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 1);
  assert.deepEqual(order, [`complete:${T1}:${NOW.toISOString()}`, "start"]);
});

test("promote: fejl i fuldførelsen stopper ikke køen", async () => {
  const sb = makeFake([row(1)]);
  const s = starters([{ ok: true }]);
  s.completeDueTargets = async () => { throw new Error("db down"); };
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 1);
});

test("sweep: ét holds fejl stopper ikke de andre holds kø (P2a)", async () => {
  const sb = makeFake([row(1), row(2, { team_id: T2 })]);
  sb.from = ((orig) => (t) => {
    if (t === "app_config") {
      const q = { select: () => q, eq: () => q, in: () => q, maybeSingle: async () => ({ data: { value: "on" }, error: null }), then: (res) => Promise.resolve({ data: [{ key: "scout_queue_9160", value: "on" }], error: null }).then(res) };
      return q;
    }
    return orig(t);
  })(sb.from);
  const origRpc = sb.rpc;
  sb.rpc = async (name, args) => (name === "scout_queue_try_lease" && args.p_team === T1 ? { data: null, error: { message: "boom" } } : origRpc(name, args));
  const { promoteAllScoutQueues } = await import("./scoutQueue.js");
  const s = starters([{ ok: true }]);
  const r = await promoteAllScoutQueues({ supabase: sb, now: NOW, starters: s });
  assert.deepEqual(r, { teams: 2, started: 1, failed: 1 });
  assert.equal(s.calls.length, 1);
  assert.equal(sb.db.scout_queue.filter((x) => x.team_id === T1).length, 1);
});

// ── #8024: egne ryttere kan ikke scoutes (kontakt bought_keeps_knowledge_8024) ──

const refuseFor = (ownIds) => {
  const seen = [];
  const fn = async (_sb, { teamId, riderId }) => {
    seen.push([teamId, riderId]);
    return ownIds.includes(riderId) ? { ok: false, error: "own_rider" } : null;
  };
  fn.seen = seen;
  return fn;
};

test("#8024 enqueue: en egen rytter afvises med own_rider, før køen røres", async () => {
  const sb = makeFake();
  const refuseOwn = refuseFor([R(5)]);
  assert.deepEqual(await enqueueScoutJob({ teamId: T1, kind: "target", riderId: R(5), refuseOwn }, sb), { ok: false, error: "own_rider" });
  assert.equal(sb.calls.length, 0, "ingen RPC");
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "target", riderId: R(6), refuseOwn }, sb)).ok, true);
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "mission", criteria: MISSION, refuseOwn }, sb)).ok, true);
  assert.deepEqual(refuseOwn.seen, [[T1, R(5)], [T1, R(6)]], "missioner slår ikke op");
});

test("#8024 enqueue: slukket kontakt (standard) lægger en rytter i kø som i dag", async () => {
  const sb = makeFake(); // ingen app_config-række → kontakten er slukket
  assert.equal((await enqueueScoutJob({ teamId: T1, kind: "target", riderId: R(5) }, sb)).ok, true);
});

test("#8024 promote: rytteren er købt, mens opgaven stod i kø → fjernes uden start og uden betaling", async () => {
  const sb = makeFake([row(1), row(2), row(3, { kind: "mission", rider_id: null, mission_criteria: MISSION })]);
  const s = { ...starters([{ ok: true }, { ok: true }]), refuseOwn: refuseFor([R(1)]) };
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 2);
  assert.deepEqual(s.calls.map((c) => [c.kind, c.riderId ?? null]), [["target", R(2)], ["mission", null]]);
  assert.equal((await loadQueue(T1, sb)).length, 0, "den egne rytters opgave er væk, ikke lagt tilbage");
});

test("#8024 promote: kan ejerskabet ikke afgøres, lægges opgaven tilbage uden start", async () => {
  const sb = makeFake([row(1), row(2)]);
  const s = { ...starters([{ ok: true }]), refuseOwn: async () => { throw new Error("db down"); } };
  const r = await promoteScoutQueue({ teamId: T1, supabase: sb, seasonId: "s1", starters: s, now: NOW });
  assert.equal(r.started, 0);
  assert.equal(s.calls.length, 0, "ingen start, intet betalt");
  assert.deepEqual((await loadQueue(T1, sb)).map((q) => [q.id, q.position]), [[Q(1), 1], [Q(2), 2]]);
  assert.equal(sb.db.scout_queue_lease.length, 0, "lease frigives");
});
