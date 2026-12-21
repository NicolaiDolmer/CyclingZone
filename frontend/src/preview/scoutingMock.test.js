// Statefuld Scouting-central-mock (#2244/#2644) — kontrakt-tests mod de felter
// ScoutingCentralPage/useScoutingCentral faktisk læser. NB: modulet har
// module-scope state; testene her kører sekventielt mod samme instans (som i
// browseren), så rækkefølgen er en del af testen.
import test from "node:test";
import assert from "node:assert/strict";
import { scoutingMockRoute } from "./scoutingMock.js";
import { RIDERS, RIVAL_TEAM } from "./seedData.js";

test("scouting/me: scoutSystemEnabled=true + gamle slots-felter bevaret", () => {
  const res = scoutingMockRoute("GET", "/api/scouting/me", null);
  assert.equal(res.status, 200);
  assert.equal(res.body.scoutSystemEnabled, true);
  assert.deepEqual(res.body.slots, { total: 3, used: 0, remaining: 3 });
  assert.equal(res.body.maxLevel, 3);
  // #3548: jobModel spejler getScoutState-formen, så useScouting kan se aktive
  // opgaver (rytterprofilens "Spejderen arbejder"-tilstand + nedtællingen).
  assert.equal(res.body.jobModel.capacity, 1);
  assert.deepEqual(res.body.jobModel.active, []);
  assert.equal(res.body.jobModel.jobConfig.targetEtaMinutes, 30);
});

test("scouting/central: fuld side-payload (scout, capacity, jobConfig, seed-shortlist)", () => {
  const res = scoutingMockRoute("GET", "/api/scouting/central", null);
  assert.equal(res.status, 200);
  const { scout, active, completed, capacity, jobConfig } = res.body;
  assert.equal(scout.isDefault, true);
  assert.equal(capacity, 1);
  assert.deepEqual(jobConfig, { targetEtaMinutes: 30, targetCostPerLevel: 1000, missionDays: 1, missionCost: 6000 });
  assert.deepEqual(active, []);
  // Seed-mission med #2644-status-labels: mindst én free_agent + én med holdnavn.
  const mission = completed.find((c) => c.kind === "mission");
  assert.ok(mission?.result?.shortlist?.length >= 3);
  assert.ok(mission.result.top_rider_id);
  const statuses = Object.values(mission.riderStatus);
  assert.ok(statuses.some((s) => s.status === "free_agent"));
  assert.ok(statuses.some((s) => s.status === "team" && s.teamName === RIVAL_TEAM.name));
});

test("riders/names: opløser både seed-ryttere og fiktive free agents", () => {
  const mission = scoutingMockRoute("GET", "/api/scouting/central", null).body.completed[0];
  const res = scoutingMockRoute("POST", "/api/riders/names", { ids: mission.result.shortlist });
  assert.equal(res.status, 200);
  assert.equal(res.body.riders.length, mission.result.shortlist.length);
  assert.ok(res.body.riders.every((r) => typeof r.name === "string" && r.name.length > 0));
  const seedRider = res.body.riders.find((r) => r.id === RIDERS[1].id);
  assert.equal(seedRider.name, `${RIDERS[1].firstname} ${RIDERS[1].lastname}`);
});

test("start mission → aktiv i køen; kapacitet 1 → næste start afvises med error.capacity", () => {
  const start = scoutingMockRoute("POST", "/api/scouting/assignments", { kind: "mission", criteria: { scope: "u23" } });
  assert.equal(start.status, 200);
  assert.equal(start.body.ok, true);
  assert.equal(start.body.assignment.kind, "mission");
  assert.deepEqual(start.body.assignment.criteria, { scope: "u23", targetPool: "free_agents" });
  assert.ok(start.body.assignment.readyOn);

  const central = scoutingMockRoute("GET", "/api/scouting/central", null);
  assert.equal(central.body.active.length, 1);

  const second = scoutingMockRoute("POST", "/api/scouting/assignments", { kind: "target", riderId: RIDERS[1].id });
  assert.equal(second.status, 409);
  assert.deepEqual(second.body, { ok: false, error: "capacity" });
});

test("cancel: fjerner fra køen; ukendt id → 404", () => {
  const active = scoutingMockRoute("GET", "/api/scouting/central", null).body.active;
  assert.equal(active.length, 1);
  const res = scoutingMockRoute("POST", `/api/scouting/assignments/${active[0].id}/cancel`, null);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(scoutingMockRoute("GET", "/api/scouting/central", null).body.active.length, 0);

  const missing = scoutingMockRoute("POST", "/api/scouting/assignments/nope/cancel", null);
  assert.equal(missing.status, 404);
});

// POST-nøgler fra backend/lib/scoutAssignmentService.js (startTargetAssignment og startMission).
// GET /central og /me beholder derimod den aktive række i snake_case.
for (const { request, keys, readyOn, readyAt } of [
  {
    request: { kind: "target", riderId: RIDERS[1].id },
    keys: ["id", "kind", "readyAt", "readyOn", "riderId", "startedOn", "targetLevel", "travelCost"],
    readyOn: "2026-07-10",
    readyAt: "2026-07-10T12:30:00.000Z",
  },
  {
    request: { kind: "mission", criteria: { scope: "u23", targetPool: "other_teams" } },
    keys: ["criteria", "id", "kind", "readyAt", "readyOn", "startedOn", "travelCost"],
    readyOn: "2026-07-11",
    readyAt: "2026-07-11T12:00:00.000Z",
  },
]) {
  test(`POST ${request.kind} → backendens svarform og samme frist som i køen`, (t) => {
    t.mock.method(Date, "now", () => Date.parse("2026-07-10T12:00:00Z"));
    const start = scoutingMockRoute("POST", "/api/scouting/assignments", request);
    assert.ok(start);
    assert.equal(start.status, 200);
    const { body } = start;
    const { assignment } = body;
    t.after(() => scoutingMockRoute("POST", `/api/scouting/assignments/${assignment.id}/cancel`, null));
    assert.deepEqual(Object.keys(body).sort(), ["assignment", "ok"]);
    assert.deepEqual(Object.keys(assignment).sort(), keys);
    assert.equal(assignment.kind, request.kind);
    if (request.criteria) assert.deepEqual(assignment.criteria, request.criteria);
    assert.equal(assignment.startedOn, "2026-07-10");
    assert.equal(assignment.readyOn, readyOn);
    assert.equal(assignment.readyAt, readyAt);

    const central = scoutingMockRoute("GET", "/api/scouting/central", null)?.body;
    const me = scoutingMockRoute("GET", "/api/scouting/me", null)?.body;
    for (const row of [central.active[0], me.jobModel.active[0]]) {
      assert.equal(row.id, assignment.id);
      assert.equal(row.ready_on, readyOn);
      assert.equal(row.ready_at, readyAt);
    }
  });
}

test("POST target → næste niveau ved kendt rytter, højst maksimum ved gentaget kig", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-07-10T12:00:00Z"));
  const globals = /** @type {Record<string, unknown>} */ (globalThis);
  const previousWindow = Object.getOwnPropertyDescriptor(globals, "window");
  const previousStorage = Object.getOwnPropertyDescriptor(globals, "localStorage");
  t.after(() => {
    if (previousWindow) Object.defineProperty(globals, "window", previousWindow);
    else delete globals.window;
    if (previousStorage) Object.defineProperty(globals, "localStorage", previousStorage);
    else delete globals.localStorage;
  });
  globals.window = { location: { search: "" } };
  const riderId = RIDERS[1].id;
  for (const [state, expected] of [["mix", 2], ["faded", 3]]) {
    globals.localStorage = { getItem: (/** @type {string} */ key) => key === "cz_mock_potential_state" ? state : null };
    const start = scoutingMockRoute("POST", "/api/scouting/assignments", { kind: "target", riderId });
    assert.ok(start);
    const { assignment } = start.body;
    scoutingMockRoute("POST", `/api/scouting/assignments/${assignment.id}/cancel`, null);
    assert.equal(assignment.riderId, riderId);
    assert.equal(assignment.targetLevel, expected);
  }
});

test("uhåndterede paths (fx estimates) → null, så generisk /api-blok tager over", () => {
  assert.equal(scoutingMockRoute("POST", "/api/scouting/estimates", { riderIds: [] }), null);
  assert.equal(scoutingMockRoute("GET", "/api/riders/rider-1", null), null);
});

test("#3854 kontakten slukket med hyrede spejdere (\"0\"): central viser den stærkeste hyrede, ikke default", () => {
  const prev = globalThis.localStorage;
  /** @type {Record<string, string>} */
  const store = { cz_preview_scout_per_staff: "0" };
  globalThis.localStorage = /** @type {any} */ ({ getItem: (/** @type {string} */ k) => store[k] ?? null });
  try {
    const res = scoutingMockRoute("GET", "/api/scouting/central", null);
    assert.ok(res);
    assert.equal(res.body.scout.isDefault, false);
    assert.equal(res.body.scout.name, "Karin Holm");
    assert.equal(res.body.capacity, 2);
    assert.equal(res.body.perStaff, undefined);
  } finally {
    globalThis.localStorage = prev;
  }
});
