// #9993: planerne følger rollen, og et gem er helt eller slet ikke.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attackPlaceKey7884, planWithoutAttack7884 } from "../components/tactics/longAttack7884Model.ts";
import { attackKept7884, movedAttacks7884, orderForRoles9993, replacedStages9993, shownOrder9993, writeShown9993, type StageRoles9993 } from "./roleChangePlans9993.ts";
import { planRole, suggestStagePlan, validateStagePlanLegs, type StagePlanLeg, type StagePlanRoute } from "../components/race/StagePlanModel.ts";
import { runTacticsSave, type TacticsSaveDeps, type TacticsSavePlan } from "./tacticsSaveFlow.ts";

/** Løbet tager imod et angreb fra et sted (#7884). */
const takes = () => true;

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

test("#5574: en ny kaptajn får ingen ordre om at spurte mod holdets egen Sprinter, når løbet har kaptajnens regel", () => {
  const before = order(row("a", [{ task: "shelter_leader" }]), row("s", [{ task: "ride_for_result" }]));
  const roles = stage({ a: "captain", s: "sprint_captain" }, { ...FLAT, bunch_finish: true });
  assert.deepEqual(orderForRoles9993(before, { ...roles, captainBunchSprint: true }).riders[0].plan, [{ task: "stay_sheltered" }]);
  assert.deepEqual(orderForRoles9993(before, roles).riders[0].plan, suggestStagePlan({ role: "captain", route: roles.route, teamHasSprintCaptain: true }), "slukket: som før");
  assert.notDeepEqual(orderForRoles9993(before, roles).riders[0].plan, [{ task: "stay_sheltered" }]);
});

test("en udgået rytters plan røres aldrig: serveren kender stadig hans rolle", () => {
  const before = order(row("ude", [{ task: "shelter_leader" }]), row("a", [{ task: "stay_sheltered" }]));
  assert.equal(orderForRoles9993(before, stage({ a: "captain" })), before);
  assert.equal(shownOrder9993(before, { saved: stage({ a: "captain" }), draft: stage({ a: "captain" }), effortOf: () => "normal" }), before);
});

test("tidskørsel og en ukendt rute røres ikke", () => {
  const before = order(row("a", [{ task: "shelter_leader" }]));
  for (const route of [TT, { distance_km: 0, profile_type: null, climbs: [] }]) assert.equal(orderForRoles9993(before, stage({ a: "captain" }, route)), before);
});

test("'Angrib på' et sted må alle roller få (ejer 11/11): stedet følger med rollen, også når resten af planen er rollens forslag", () => {
  const places = { fingerprint: "f", places: [{ key: "climb:0", kind: "climb", trigger: { at: "climb_start", kom_index: 0 }, label: { key: "climb", name: "A", summit_finish: false }, facts: { foot_km: 60, climbs_after: 1, summit_finish: false } }] } as StageRoles9993["places"];
  const plan = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 0 } }];
  const before = order(row("a", plan, { long_attack_route_7884: "f" }));
  assert.equal(orderForRoles9993(before, stage({ a: "hunter" }, HIGH, places)), before);
  // Det gamle angreb fra toppen afviser serveren, når stederne er der; uden steder gælder det stadig.
  const top = order(row("a", [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 0 } }]));
  assert.equal(orderForRoles9993(top, stage({ a: "hunter" }, HIGH)), top);
  const replaced = orderForRoles9993(top, stage({ a: "hunter" }, HIGH, places)).riders[0].plan as StagePlanLeg[];
  assert.notDeepEqual(replaced, top.riders[0].plan);
  assert.ok(!replaced.some((leg) => leg.task === "attack" && leg.from?.at === "kom"));
  assert.equal(orderForRoles9993(before, stage({ a: "helper" }, HIGH, places)), before, "en hjælper må angribe fra et sted, og resten af planen passer til ham");
  // Passer resten af planen ikke, får han rollens forslag med det samme sted.
  const leader = order(row("a", [{ task: "ride_for_result" }, { task: "attack", from: { at: "climb_start", kom_index: 0 } }], { long_attack_route_7884: "f" }));
  const helper = orderForRoles9993(leader, stage({ a: "helper" }, HIGH, places)).riders[0];
  assert.deepEqual(planWithoutAttack7884(helper.plan as StagePlanLeg[]), suggestStagePlan({ role: "helper", route: HIGH, teamHasSprintCaptain: false }));
  assert.equal(attackPlaceKey7884(helper.plan as StagePlanLeg[]), "climb:0");
  assert.equal((helper as { long_attack_route_7884?: string }).long_attack_route_7884, "f");
});

test("#7884: et gammelt angreb fra toppen flyttes til foden, rolle og plan passer sammen, og siden kan sige det", () => {
  const climb = (index: number, name: string, foot: number) => ({ key: `climb:${index}`, kind: "climb", trigger: { at: "climb_start", kom_index: index }, label: { key: "climb", name, summit_finish: false }, facts: { foot_km: foot, climbs_after: 0, summit_finish: false } });
  const places = { fingerprint: "f", places: [climb(0, "A", 60)] } as StageRoles9993["places"];
  const top = (kom_index: number) => [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index } }, { task: "ride_in", from: { at: "final_km" } }] as StagePlanLeg[];
  const own = order(row("a", top(0), { locked: true }), row("b", top(0)));
  const hunter = stage({ a: "hunter", b: "free_role" }, HIGH, places);
  const shown = orderForRoles9993(own, hunter);
  const moved = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 0 } }, { task: "ride_in", from: { at: "final_km" } }];
  assert.deepEqual(shown.riders.map((r) => (r as { plan?: unknown }).plan), [moved, moved]);
  assert.deepEqual(shown.riders[0], { ...row("a", moved), locked: true, long_attack_route_7884: "f" });
  assert.deepEqual(movedAttacks7884({ 2: own, 3: own }, { 2: shown, 3: own }, "a", takes), { moved: [2], gone: [] });
  assert.deepEqual(replacedStages9993({ 2: own }, { 2: shown }, "a", takes), { plan: [], breakaway: [], leadout: [] }, "det er ikke rollen, der har skiftet planen");
  // Uden et sted ved den stigning: resten af planen, uden angrebet.
  const noPlace = orderForRoles9993(own, stage({ a: "hunter", b: "free_role" }, HIGH, { fingerprint: "f", places: [climb(7, "X", 20)] } as StageRoles9993["places"]));
  assert.deepEqual((noPlace.riders[0] as { plan?: unknown }).plan, [moved[0], moved[2]]);
  assert.deepEqual(movedAttacks7884({ 2: own }, { 2: noPlace }, "a", takes), { moved: [], gone: [2] });
  // Passer resten af planen heller ikke til rollen, er det rollens forslag og rollens note.
  const leading = order(row("a", [{ task: "ride_for_result" }, { task: "attack", from: { at: "kom", kom_index: 0 } }]));
  const helper = orderForRoles9993(leading, stage({ a: "helper", b: "free_role" }, HIGH, places));
  // Angrebet følger med op i rollens plan, og det er flyttet til foden: begge dele siges.
  assert.deepEqual(movedAttacks7884({ 2: leading }, { 2: helper }, "a", takes), { moved: [2], gone: [] });
  assert.deepEqual(replacedStages9993({ 2: leading }, { 2: helper }, "a", takes).plan, [2]);
  assert.equal(attackKept7884({ 2: helper }, "a", 2), true);
  assert.equal(attackKept7884({ 2: noPlace }, "a", 2), false);
});

test("en modsætning, som rolleskiftet skaber, løses; en gammel røres ikke", () => {
  const saved = stage({ a: "captain" }), draft = stage({ a: "helper" });
  const args = { saved, draft, effortOf: () => "protect" };
  const own = order(row("a", undefined, { try_break: true }));
  assert.equal(shownOrder9993(own, args).riders[0].try_break, false);
  assert.equal(shownOrder9993(own, { ...args, saved: draft }), own);
});

test("skiftes rollen tilbage før et gem, kommer hans egen plan igen, også efter et valg på en anden rytter", () => {
  const helperPlan: StagePlanLeg[] = [{ task: "shelter_leader" }];
  const own = order(row("a", helperPlan), row("b", [{ task: "stay_sheltered" }]));
  const show = (o: typeof own, role: string) => shownOrder9993(o, { saved: stage({ a: "helper", b: "captain" }), draft: stage({ a: role, b: "captain" }), effortOf: () => "normal" });
  const shown = show(own, "free_role");
  assert.deepEqual(replacedStages9993({ 2: own, 3: own, 4: own }, { 2: shown, 3: shown, 4: own }, "a"), { plan: [2, 3], breakaway: [], leadout: [] });
  assert.deepEqual(replacedStages9993({ 2: own }, { 2: shown }, "b"), { plan: [], breakaway: [], leadout: [] });
  // Spilleren giver b en ny opgave, mens a kører rollens forslag.
  const draft = writeShown9993(own, shown, { ...shown, riders: shown.riders.map((r) => (r.rider_id === "b" ? { ...r, plan: [{ task: "ride_in" }] } : r)) });
  const back = show(draft, "helper");
  assert.deepEqual(back.riders.map((r) => (r as { plan?: unknown }).plan), [helperPlan, [{ task: "ride_in" }]]);
  // Vælger han selv en ny opgave til a, er det hans plan fra nu af.
  const chosen = writeShown9993(own, shown, { ...shown, riders: shown.riders.map((r) => (r.rider_id === "a" ? { ...r, plan: [{ task: "breakaway" }] } : r)) });
  assert.deepEqual((show(chosen, "helper").riders[0] as { plan?: unknown }).plan, [{ task: "breakaway" }]);
});

test("låsen ved rytteren sletter ikke hans egen plan, og et udbrud, rollen fjerner, bliver nævnt", () => {
  const helperPlan = [{ task: "shelter_leader" }];
  const own = order(row("a", helperPlan), row("b"));
  const show = (o: typeof own, role: string) => shownOrder9993(o, { saved: stage({ a: "helper", b: "helper" }), draft: stage({ a: role, b: "helper" }), effortOf: () => "normal" });
  const shown = show(own, "free_role");
  const locked = writeShown9993(own, shown, { ...shown, riders: shown.riders.map((r) => (r.rider_id === "a" ? { ...r, locked: true } : r)) });
  assert.deepEqual(replacedStages9993({ 2: locked }, { 2: show(locked, "free_role") }, "a"), { plan: [2], breakaway: [], leadout: [] });
  assert.deepEqual(show(locked, "helper").riders[0], { ...row("a", helperPlan), locked: true });

  const breaking = order(row("a", undefined, { try_break: true }));
  const without = order(row("a", undefined, { try_break: false }));
  assert.deepEqual(replacedStages9993({ 2: breaking }, { 2: without }, "a"), { plan: [], breakaway: [2], leadout: [] });
  // Forskellige etaper kan have hver sin grund: begge nævnes.
  assert.deepEqual(replacedStages9993({ 2: own, 3: breaking }, { 2: shown, 3: without }, "a"), { plan: [2], breakaway: [3], leadout: [] });
  // En ændring af noget andet på rækken bevarer hans eget valg i kladden; et nyt valg slår igennem.
  const effort = writeShown9993(breaking, without, order(row("a", undefined, { effort: "save" })));
  assert.equal(effort.riders[0].try_break, true);
  assert.equal(writeShown9993(without, breaking, order(row("a", undefined, { try_break: false }))).riders[0].try_break, false);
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

test("#7884: smelter to ens opgaver sammen, når det gamle angreb falder væk, er det stadig angrebets note", () => {
  const places = { fingerprint: "f", places: [{ key: "climb:7", kind: "climb", trigger: { at: "climb_start", kom_index: 7 }, label: { key: "climb", name: "X", summit_finish: false }, facts: { foot_km: 20, climbs_after: 0, summit_finish: false } }] } as StageRoles9993["places"];
  const own = order(row("a", [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 0 } }, { task: "stay_sheltered", from: { at: "final_km" } }] as StagePlanLeg[]));
  const shown = orderForRoles9993(own, stage({ a: "free_role" }, HIGH, places));
  assert.deepEqual((shown.riders[0] as { plan?: unknown }).plan, [{ task: "stay_sheltered" }]);
  assert.deepEqual(movedAttacks7884({ 2: own }, { 2: shown }, "a", takes), { moved: [], gone: [2] });
});

test("#7884: tager løbet ikke imod et sted, er noten ved et rolleskift den samme som i dag", () => {
  // Uden angrebet er jægerens plan det samme som hjælperens forslag: det er stadig rollen, der har skiftet den.
  const plan = [{ task: "shelter_leader" }, { task: "attack", from: { at: "kom", kom_index: 0 } }, { task: "ride_in", from: { at: "dropped" } }] as StagePlanLeg[];
  const own = { 2: order(row("a", plan)) };
  const shown = { 2: order(row("a", [plan[0], plan[2]] as StagePlanLeg[])) };
  assert.deepEqual(replacedStages9993(own, shown, "a"), { plan: [2], breakaway: [], leadout: [] });
  assert.deepEqual(movedAttacks7884(own, shown, "a"), { moved: [], gone: [] }, "der er intet nyt sted at vælge");
  const open = (sn: number) => sn === 2;
  assert.deepEqual(replacedStages9993(own, shown, "a", open).plan, []);
  assert.deepEqual(movedAttacks7884(own, shown, "a", open), { moved: [], gone: [2] });
});
