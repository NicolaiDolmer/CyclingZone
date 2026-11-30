// #8931 · Engangsscriptet mod en lille database i hukommelsen: apply, genkørsel
// (idempotens), restore-rundtur og ejer-gaten på argumenterne.
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseArgs, applyRepair, restoreRepair, loadRepairState, buildRepairPlan, summarize,
  assertNoPriorRiderRepair, assertFloorReached,
} from "./repairYouthSeats8931.mjs";
import { seasonReferenceYear } from "../lib/riderSeasonAge.js";
import { AI_JUNIOR_TARGET } from "../lib/youthSeatPlan.js";

const NOW = new Date("2026-11-30T12:00:00Z");
const born = (age) => `${seasonReferenceYear(6) - age}-06-01`;

function makeDb(state) {
  const pk = { race_entries: (r) => `${r.race_id}|${r.rider_id}` };
  const match = (row, filters) => filters.every(([op, col, val]) => {
    const v = row[col] ?? null;
    if (op === "eq") return v === val;
    if (op === "neq") return v !== val;
    if (op === "in") return val.includes(v);
    if (op === "is") return v === val;
    if (op === "gte") return v != null && v >= val;
    if (op === "lt") return v != null && v < val;
    if (op === "like") return v != null && String(v).startsWith(String(val).replace(/%$/, ""));
    return true;
  });
  function builder(table) {
    const q = { mode: "select", filters: [], patch: null, returning: false, head: false };
    const rows = () => (state[table] ||= []);
    const run = () => {
      if (q.mode === "select") return rows().filter((r) => match(r, q.filters)).map((r) => ({ ...r }));
      if (q.mode === "update") {
        const hit = rows().filter((r) => match(r, q.filters));
        for (const r of hit) Object.assign(r, q.patch);
        return hit.map((r) => ({ ...r }));
      }
      if (q.mode === "delete") {
        const hit = rows().filter((r) => match(r, q.filters));
        state[table] = rows().filter((r) => !hit.includes(r));
        return hit;
      }
      return [];
    };
    const api = {
      select(_cols, opts) { if (q.mode !== "select") q.returning = true; if (opts?.head) q.head = true; return api; },
      like(c, v) { q.filters.push(["like", c, v]); return api; },
      eq(c, v) { q.filters.push(["eq", c, v]); return api; },
      neq(c, v) { q.filters.push(["neq", c, v]); return api; },
      in(c, v) { q.filters.push(["in", c, v]); return api; },
      is(c, v) { q.filters.push(["is", c, v]); return api; },
      gte(c, v) { q.filters.push(["gte", c, v]); return api; },
      lt(c, v) { q.filters.push(["lt", c, v]); return api; },
      order() { return api; },
      range(from, to) { return Promise.resolve({ data: run().slice(from, to + 1), error: null }); },
      update(patch) { q.mode = "update"; q.patch = patch; return api; },
      delete() { q.mode = "delete"; return api; },
      insert(payload) {
        rows().push(...(Array.isArray(payload) ? payload : [payload]).map((r) => ({ ...r })));
        return Promise.resolve({ error: null });
      },
      upsert(payload) {
        const key = pk[table];
        const have = new Set(rows().map(key));
        for (const r of payload) if (!have.has(key(r))) rows().push({ ...r });
        return Promise.resolve({ error: null });
      },
      then(resolve, reject) {
        try {
          const data = run();
          resolve(q.head ? { data: null, count: data.length, error: null } : { data, error: null });
        } catch (e) { reject(e); }
      },
    };
    return api;
  }
  return {
    from: (t) => builder(t),
    rpc(name, args) {
      assert.equal(name, "finalize_academy_acquisition");
      assert.equal(args.p_price, 0, "oprydningen koster ingenting");
      const r = state.riders.find((x) => x.id === args.p_rider_id);
      if (!r || r.team_id != null) return Promise.resolve({ data: { ok: false, code: "rider_owned" }, error: null });
      Object.assign(r, {
        team_id: args.p_team_id, is_academy: args.p_squad !== "senior", squad: args.p_squad,
        salary: args.p_salary, contract_length: args.p_contract_length, contract_end_season: args.p_contract_end_season,
        acquired_at: args.p_acquired_at, pending_team_id: null, pending_academy_signing: false,
      });
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
}

function seedState() {
  const state = {
    seasons: [{ id: "s6", number: 6, status: "active" }],
    league_divisions: [
      { id: "U0", squad: "u23", tier: 1, pool_index: 0, retired_at: null },
      { id: "J0", squad: "junior", tier: 1, pool_index: 0, retired_at: null },
    ],
    teams: [], riders: [], rider_condition: [], team_youth_race_opt_outs: [],
    races: [
      { id: "RU", squad: "u23", status: "scheduled", stages_completed: 0, season_id: "s6" },
      { id: "RJ", squad: "junior", status: "scheduled", stages_completed: 0, season_id: "s6" },
    ],
    race_entries: [], auctions: [], academy_intake: [], rider_ownership_events: [],
  };
  const team = (id, extra) => state.teams.push({
    id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, parked_at: null, retired_at: null,
    pending_removal_at: null, user_id: `u-${id}`, u23_league_division_id: null, junior_league_division_id: null, ...extra,
  });
  for (let i = 0; i < 23; i++) team(`m${String(i).padStart(2, "0")}`, { u23_league_division_id: "U0", junior_league_division_id: i < 22 ? "J0" : null });
  team("p0", { parked_at: "2026-11-01T00:00:00Z", u23_league_division_id: "U0", junior_league_division_id: "J0" });
  team("aiJ", { is_ai: true, user_id: null, junior_league_division_id: "J0" });
  team("aiG", { is_ai: true, user_id: null });
  team("aiG2", { is_ai: true, user_id: null });
  const rider = (id, teamId, squad, age, extra = {}) => state.riders.push({
    id, team_id: teamId, squad, is_academy: squad !== "senior", is_retired: false, pending_team_id: null,
    pending_academy_signing: false, birthdate: born(age), market_value: 500, current_production_value: 400,
    salary: teamId ? 10 : null, contract_length: teamId ? 2 : null, contract_end_season: teamId ? 7 : null,
    acquired_at: teamId ? "2026-01-01T00:00:00Z" : null, firstname: "F", lastname: id, ...extra,
  });
  for (let i = 0; i < 6; i++) rider(`aiJ-u${i}`, "aiJ", "u23", 20);
  for (let i = 0; i < 3; i++) rider(`aiJ-j${i}`, "aiJ", "junior", 17);
  for (let i = 0; i < 7; i++) rider(`aiG-u${i}`, "aiG", "u23", 21);
  for (let i = 0; i < 4; i++) rider(`aiG-j${i}`, "aiG", "junior", 16);
  for (let i = 0; i < 7; i++) rider(`aiG2-u${i}`, "aiG2", "u23", 21);
  for (let i = 0; i < 10; i++) rider(`free${i}`, null, "senior", 18, { is_academy: false, market_value: 100 + i * 10 });
  rider("free17", null, "senior", 17, { is_academy: false, market_value: 1 });
  rider("p0-u0", "p0", "u23", 20);
  state.race_entries.push(
    { race_id: "RU", rider_id: "p0-u0", team_id: "p0", is_auto_filled: true, race_role: "captain" },
    { race_id: "RJ", rider_id: "p0-u0", team_id: "p0", is_auto_filled: false, race_role: "helper" },
  );
  return state;
}

const snapshot = (state) => JSON.parse(JSON.stringify({
  teams: state.teams.map((t) => [t.id, t.u23_league_division_id, t.junior_league_division_id]),
  riders: state.riders.map((r) => [r.id, r.team_id, r.squad, r.is_academy, r.salary, r.contract_length, r.contract_end_season, r.acquired_at, r.pending_team_id]),
  entries: [...state.race_entries].sort((a, b) => `${a.race_id}${a.rider_id}`.localeCompare(`${b.race_id}${b.rider_id}`)),
}));

test("#8931 script: argumenterne kræver ejerens go for apply", () => {
  assert.deepEqual(parseArgs([]), { apply: false, ownerGo: false, restore: null });
  assert.throws(() => parseArgs(["--apply"]), /owner-go/);
  assert.throws(() => parseArgs(["--owner-go"]), /--apply/);
  assert.throws(() => parseArgs(["--force"]), /Ukendt/);
  assert.equal(parseArgs(["--restore=x.json"]).restore, "x.json");
});

test("#8931 script: prøvekørslen skriver intet og viser kun antal", async () => {
  const state = seedState();
  const before = snapshot(state);
  const db = makeDb(state);
  const built = await buildRepairPlan({ supabase: db, state: await loadRepairState({ supabase: db, now: NOW }) });
  assert.deepEqual(snapshot(state), before, "ingen skrivning");
  const text = JSON.stringify(summarize(built));
  for (const id of ["p0", "aiJ", "aiG", "free1"]) assert.ok(!text.includes(`"${id}"`), `${id} i opsummeringen`);
  assert.equal(built.plan.releases.length, 2);
  assert.equal(built.stale.toDelete.length, 1);
  assert.equal(built.stale.manualKept.length, 1);
});

test("#8931 script: apply bytter pladserne, giver juniorer via erhvervelses-RPC'en og er idempotent", async () => {
  const state = seedState();
  const db = makeDb(state);
  let restoreRecord = null;
  const order = [];
  const res = await applyRepair({
    supabase: db, now: NOW,
    writeRestore: async (rec) => { order.push(state.teams.find((t) => t.id === "p0").u23_league_division_id); restoreRecord = rec; return "restore.json"; },
  });

  assert.equal(order[0], "U0", "restore-filen skrives FØR første skrivning");
  const team = (id) => state.teams.find((t) => t.id === id);
  assert.equal(team("p0").u23_league_division_id, null);
  assert.equal(team("p0").junior_league_division_id, null);
  assert.equal(team("aiJ").u23_league_division_id, "U0", "junior-only AI tager U23-pladsen");
  assert.equal(team("aiG").junior_league_division_id, "J0", "flest egne juniorer får juniorpladsen");
  for (const t of state.teams.filter((x) => x.id.startsWith("m"))) {
    assert.equal(t.u23_league_division_id, "U0", `${t.id} flyttet`);
  }
  assert.equal(state.teams.filter((t) => t.u23_league_division_id === "U0").length, 24);
  assert.equal(state.teams.filter((t) => t.junior_league_division_id === "J0").length, 24);

  const juniors = (id) => state.riders.filter((r) => r.team_id === id && r.squad === "junior").length;
  assert.equal(juniors("aiJ"), AI_JUNIOR_TARGET);
  assert.equal(juniors("aiG"), AI_JUNIOR_TARGET);
  assert.equal(state.riders.find((r) => r.id === "free17").team_id, null, "17-årige røres aldrig");
  assert.equal(state.riders.find((r) => r.id === "free9").team_id, null, "den mest værdifulde bliver på markedet");
  assert.equal(state.rider_ownership_events.length, restoreRecord.assignments.length);

  assert.deepEqual(state.race_entries.map((e) => e.race_id), ["RJ"], "auto-rækken er væk, den manuelle står");
  assert.equal(res.verify.replanWrites, 0);
  assert.equal(res.verify.parkedWithSeat, 0);

  const again = await applyRepair({ supabase: db, now: NOW, writeRestore: async () => { throw new Error("ingen restore ved 0 skrivninger"); } });
  assert.equal(again.writes, 0, "genkørsel = 0 skrivninger");
});

test("#8931 script: restore-rundtur sætter pladser, ryttere og tilmeldinger tilbage", async () => {
  const state = seedState();
  const before = snapshot(state);
  const db = makeDb(state);
  let record = null;
  await applyRepair({ supabase: db, now: NOW, writeRestore: async (rec) => { record = JSON.parse(JSON.stringify(rec)); return "r.json"; } });
  assert.notDeepEqual(snapshot(state), before);

  const dry = await restoreRepair({ supabase: db, record, apply: false });
  assert.equal(dry.seatsSkipped + dry.ridersSkipped + dry.entriesSkipped, 0);
  assert.notDeepEqual(snapshot(state), before, "prøvekørsel af restore skriver intet");

  await restoreRepair({ supabase: db, record, apply: true });
  assert.deepEqual(snapshot(state), before);
});

test("#8931 script: restore springer en rytter over der har kørt løb siden", async () => {
  const state = seedState();
  const db = makeDb(state);
  let record = null;
  await applyRepair({ supabase: db, now: NOW, writeRestore: async (rec) => { record = rec; return "r.json"; } });
  const raced = record.assignments[0];
  state.races.push({ id: "RX", squad: "junior", status: "completed", stages_completed: 1, season_id: "s6" });
  state.race_entries.push({ race_id: "RX", rider_id: raced.riderId, team_id: raced.teamId, is_auto_filled: true });
  const res = await restoreRepair({ supabase: db, record, apply: true });
  assert.equal(res.ridersSkipped, 1);
  assert.equal(state.riders.find((r) => r.id === raced.riderId).team_id, raced.teamId, "bliver på AI-holdet");
});

test("#8931 (Codex P2): et løb for en tidligere klub eller sæson stopper ikke tilbagerulningen", async () => {
  const state = seedState();
  const db = makeDb(state);
  let record = null;
  await applyRepair({ supabase: db, now: NOW, writeRestore: async (rec) => { record = rec; return "r.json"; } });
  const rider = record.assignments[0];
  state.races.push({ id: "ROLD", squad: "junior", status: "completed", stages_completed: 3, season_id: "s5" });
  state.race_entries.push({ race_id: "ROLD", rider_id: rider.riderId, team_id: "old-club", is_auto_filled: true });
  const res = await restoreRepair({ supabase: db, record, apply: true });
  assert.equal(res.ridersSkipped, 0);
  assert.equal(state.riders.find((r) => r.id === rider.riderId).team_id, null, "rullet tilbage til ledig");
});

test("#8931: rytter-tildelingen køres kun én gang; apply afvises under gulvet", () => {
  assert.throws(() => assertNoPriorRiderRepair({ priorAssignments: 3, plannedAssignments: 1 }), /allerede kørt/);
  assert.doesNotThrow(() => assertNoPriorRiderRepair({ priorAssignments: 3, plannedAssignments: 0 }));
  assert.doesNotThrow(() => assertNoPriorRiderRepair({ priorAssignments: 0, plannedAssignments: 5 }));
  assert.throws(() => assertFloorReached({ shortfalls: { juniorAiBelowMin: ["aiX"] } }), /under gulvet/);
  assert.doesNotThrow(() => assertFloorReached({ shortfalls: { juniorAiBelowMin: [] } }));
});
