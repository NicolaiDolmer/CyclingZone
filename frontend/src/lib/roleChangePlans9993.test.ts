// #9993: planerne følger rollen, og et gem er helt eller slet ikke.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { orderAfterRoleChange9993, orderForRoles9993, type StageRoles9993 } from "./roleChangePlans9993.ts";
import { planRole, suggestStagePlan, validateStagePlanLegs, type StagePlanLeg, type StagePlanRoute } from "../components/race/StagePlanModel.ts";
import { runTacticsSave, type TacticsSaveDeps, type TacticsSavePlan } from "./tacticsSaveFlow.ts";

const FLAT: StagePlanRoute = { distance_km: 150, profile_type: "flat", climbs: [] };
const HIGH: StagePlanRoute = { distance_km: 160, profile_type: "high_mountain", summit_finish: true, climbs: [{ index: 0, km: 70, name: "A", category: "1" }, { index: 1, km: 160, name: "B", category: "HC" }] };
const TT: StagePlanRoute = { distance_km: 20, profile_type: "itt", climbs: [] };
const ROLES = ["captain", "co_captain", "sprint_captain", "helper", "luxury_helper", "hunter", "free_role"];
const stage = (roles: Record<string, string>, route = FLAT, places: StageRoles9993["places"] = null): StageRoles9993 => ({ route, places, riderIds: Object.keys(roles), roleOf: (id) => roles[id] ?? "free_role" });
const row = (rider_id: string, plan?: unknown, over = {}) => ({ rider_id, effort: "normal", try_break: false, leadout: false, ...(plan ? { plan } : {}), ...over });
const order = (...riders: Array<ReturnType<typeof row>>) => ({ breakaway_stance: "neutral", riders });

test("alle rolleskift på alle ruter ender med en plan, serveren tager imod", () => {
  for (const route of [FLAT, HIGH]) for (const from of ROLES) for (const to of ROLES) {
    const plan = suggestStagePlan({ role: planRole(from), route, teamHasSprintCaptain: true, luxuryHelper: from === "luxury_helper" })!;
    const before = order(row("a", plan));
    const after = orderForRoles9993(before, stage({ a: to, s: "sprint_captain" }, route));
    assert.equal(validateStagePlanLegs(after.riders[0].plan, planRole(to), route), null, `${from} -> ${to}`);
    if (validateStagePlanLegs(plan, planRole(to), route) === null) assert.equal(after, before, `${from} -> ${to}: planen passer og røres ikke`);
  }
});

test("kun den rytter, hvis plan ikke passer, får rollens forslag", () => {
  const own: StagePlanLeg[] = [{ task: "breakaway" }];
  const helper: StagePlanLeg[] = [{ task: "shelter_leader" }];
  const next = orderForRoles9993(order(row("a", helper, { locked: true }), row("b", own), row("c")), stage({ a: "free_role", b: "helper", c: "captain" }));
  assert.deepEqual(next.riders[0].plan, suggestStagePlan({ role: "free_role", route: FLAT, teamHasSprintCaptain: false }));
  assert.equal((next.riders[0] as { locked?: boolean }).locked, true, "låsen bliver");
  assert.deepEqual(next.riders[1].plan, own);
  assert.equal("plan" in next.riders[2], false);
});

test("tidskørsel og en ukendt rute røres ikke", () => {
  const before = order(row("a", [{ task: "shelter_leader" }]));
  for (const route of [TT, { distance_km: 0, profile_type: null, climbs: [] }]) assert.equal(orderForRoles9993(before, stage({ a: "captain" }, route)), before);
});

test("'Angrib på': en rolle, der ikke må angribe, mister kun angrebet", () => {
  const places = { fingerprint: "f", places: [{ key: "climb:0", kind: "climb", trigger: { at: "climb_start", kom_index: 0 }, label: { key: "climb", name: "A", summit_finish: false }, facts: { foot_km: 60, climbs_after: 1, summit_finish: false } }] } as StageRoles9993["places"];
  const plan = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 0 } }];
  const before = order(row("a", plan, { long_attack_route_7884: "f" }));
  assert.equal(orderForRoles9993(before, stage({ a: "hunter" }, HIGH, places)), before);
  const helper = orderForRoles9993(before, stage({ a: "helper" }, HIGH, places)).riders[0];
  assert.deepEqual(helper.plan, [{ task: "stay_sheltered" }]);
  assert.equal("long_attack_route_7884" in helper, false);
});

test("en modsætning, som rolleskiftet skaber, løses; en gammel røres ikke", () => {
  const before = stage({ a: "captain" }), after = stage({ a: "helper" });
  const args = { before, after, effortOf: () => "protect" };
  assert.equal(orderAfterRoleChange9993(order(row("a", undefined, { try_break: true })), args).riders[0].try_break, false);
  const old = order(row("a", undefined, { try_break: true }));
  assert.equal(orderAfterRoleChange9993(old, { ...args, before: after }), old);
});

// ── gemmeflowet ──
function flow(put: () => Promise<Awaited<ReturnType<TacticsSaveDeps["putRoles"]>>>) {
  const sent: Array<number | undefined> = [];
  const calls: number[][] = [];
  const m = { 2: { a: { race_role: "free_role", effort: "normal" } } };
  const deps: TacticsSaveDeps = {
    putRoles: async (stages) => { calls.push(stages); return put(); },
    readRoles: async () => ({}),
    matrixOf: () => m,
    putOrders: async (sn) => { sent.push(sn); },
  };
  const plan = (over: Partial<TacticsSavePlan> = {}): TacticsSavePlan => ({ stages: [2], baseVersions: { 2: "empty" }, sentMatrix: m, baselineMatrix: { 2: { a: { race_role: "helper", effort: "normal" } } }, ordersNeeded: true, orderStages: [2, 3], ordersWithRoles: true, ...over });
  return { deps, plan, sent, calls };
}

test("ordrer gemt sammen med rollerne sendes ikke igen; en ældre server får dem for sig", async () => {
  const fresh = flow(async () => ({ ok: true, ordersSaved: [2, 3] }));
  const saved = await runTacticsSave(fresh.plan(), fresh.deps);
  assert.equal(saved.status, "saved");
  assert.deepEqual([saved.ordersSaved, fresh.sent], [[2, 3], []]);
  const older = flow(async () => ({ ok: true }));
  assert.equal((await runTacticsSave(older.plan(), older.deps)).status, "saved");
  assert.deepEqual(older.sent, [2, 3]);
});

test("afviser serveren planen, er intet gemt: fejlet, aldrig delvis", async () => {
  const f = flow(async () => ({ ok: false, status: 400, error: "stage_plan_task_not_for_role" }));
  for (const over of [{}, { stages: [], baseVersions: {} }]) {
    const out = await runTacticsSave(f.plan(over), f.deps);
    assert.equal(out.status, "failed");
    assert.equal(out.errorKey, "stage_plan_task_not_for_role");
    assert.deepEqual(out.ordersSaved, []);
  }
  assert.deepEqual(f.sent, []);
});

test("flere etapers ordrer uden nye roller: samlet, og et tabt svar afklares ved at sende dem igen", async () => {
  const none = { stages: [], baseVersions: {} };
  const f = flow(async () => ({ ok: true, ordersSaved: [2, 3] }));
  assert.equal((await runTacticsSave(f.plan(none), f.deps)).status, "saved");
  assert.deepEqual([f.calls, f.sent], [[[]], []]);
  const lost = flow(async () => ({ ok: false, status: 0, error: null }));
  assert.equal((await runTacticsSave(lost.plan(none), lost.deps)).status, "saved");
  assert.deepEqual(lost.sent, [2, 3]);
});

test("hver fejl, en etapeplan kan give, har ord på alle fem sprog", () => {
  const codes = ["stage_plan_task_not_for_role", "stage_plan_train_after_breakaway", "stage_plan_breakaway_not_first", "stage_plan_too_many_legs", "stage_plan_terminal_not_last"];
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const { errors } = JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/races.json`, import.meta.url), "utf8")).intention;
    for (const code of codes) assert.ok(errors[code], `${lang}: ${code}`);
  }
});
