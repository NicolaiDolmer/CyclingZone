// #7884 · "Bliv i feltet" på siden: hvem der kan få valget, hvor det følger med, og at et angreb vinder.
import test from "node:test";
import assert from "node:assert/strict";
import { mayAttackSelf7884 as serverMayAttackSelf, stayForRoles7884, STAY_IN_BUNCH_7884_FIELD as SERVER_FIELD } from "../../../../backend/lib/stayInBunch7884.js";
import {
  STAY_IN_BUNCH_7884_FIELD, STAY_OFF, carryStay7884, copyStay7884, hasStay7884, mayAttackSelf7884, orderWithoutStay7884, setStay7884, stayClosedByFill7884, stayForRolesShown7884,
} from "./stayInBunch7884.ts";
import { sameStageOrder7864, tacticsOrderPayload7864 } from "../../lib/tacticsOrderPayload7864.ts";
import { withoutRoadOrders } from "../../lib/tacticsProfileGate.ts";
import { mergeOrderWithRoster, withIntentionEfforts } from "../../lib/tacticsPlan.js";
import { setRiderPlan, withoutStagePlans, type StagePlanLeg } from "../race/StagePlanModel.ts";
import { buildTeamPlan, teamPlanFingerprint, type TeamPlanOrder } from "../race/tacticsReady7864.ts";

const LEGS: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
const ATTACK: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }];
const base: TeamPlanOrder = { breakaway_stance: "neutral", riders: [
  { rider_id: "cap", effort: "normal", plan: LEGS }, { rider_id: "h1", effort: "normal", plan: LEGS }, { rider_id: "h2", effort: "normal" },
] };
const chosen = setStay7884(base, "h1", true);
const row = (o: { riders?: unknown[] }, id: string) => (o.riders ?? []).find((r) => (r as { rider_id: string }).rider_id === id) as Record<string, unknown>;

test("#7884 feltet er serverens eget, og valget sættes og fjernes hos én rytter", () => {
  assert.equal(STAY_IN_BUNCH_7884_FIELD, SERVER_FIELD);
  assert.deepEqual(["cap", "h1", "h2"].map((id) => hasStay7884(row(chosen, id))), [false, true, false]);
  assert.equal(hasStay7884(row(base, "h1")), false);
  assert.deepEqual(setStay7884(chosen, "h1", false), base);
});

test("#7884 kun den, der kan finde på at angribe selv, får valget: lederne og den frie rolle, og en hjælper uden opgaver", () => {
  for (const role of ["captain", "co_captain", "sprint_captain", "free_role"]) assert.deepEqual([mayAttackSelf7884(role, true), mayAttackSelf7884(role, false)], [true, true], role);
  for (const role of ["helper", "luxury_helper"]) assert.deepEqual([mayAttackSelf7884(role, true), mayAttackSelf7884(role, false)], [false, true], role);
  assert.deepEqual([mayAttackSelf7884("hunter", false), mayAttackSelf7884(null, false)], [false, false]);
});

test("#7884 serveren gemmer valget for netop de samme, og siden regner med det samme efter et gem", () => {
  const roles = ["captain", "co_captain", "sprint_captain", "free_role", "helper", "luxury_helper", "hunter", null, undefined, "x"];
  for (const role of roles) for (const plan of [undefined, [], LEGS]) {
    assert.equal(serverMayAttackSelf(role, !!plan?.length), mayAttackSelf7884(role, !!plan?.length), `${role}`);
    const order = { breakaway_stance: "neutral", riders: [{ rider_id: "a", ...(plan ? { plan } : {}), [STAY_IN_BUNCH_7884_FIELD]: true }] };
    const mine = stayForRolesShown7884(order, () => role);
    assert.deepEqual(mine, stayForRoles7884(order, () => role));
    assert.equal(hasStay7884(mine.riders[0]), mayAttackSelf7884(role, !!plan?.length), `${role} ${plan?.length}`);
  }
});

test("#7884 et angreb i planen vinder: valget vises og gemmes ikke, og kommer igen uden angrebet", () => {
  const both = setRiderPlan(chosen, "h1", ATTACK);
  assert.equal(hasStay7884(row(both, "h1")), false);
  assert.ok(!JSON.stringify(tacticsOrderPayload7864(both, true)).includes(STAY_IN_BUNCH_7884_FIELD));
  assert.equal(hasStay7884(row(setRiderPlan(both, "h1", LEGS), "h1")), true);
});

test("#7884 valget gemmes, også uden plan, og uden valget er det gemte som før", () => {
  const saved = tacticsOrderPayload7864(setStay7884(chosen, "h2", true), true);
  assert.deepEqual(saved.riders.map((r) => (r as Record<string, unknown>)[STAY_IN_BUNCH_7884_FIELD]), [undefined, true, true]);
  assert.ok(!JSON.stringify(tacticsOrderPayload7864(base, true)).includes(STAY_IN_BUNCH_7884_FIELD));
  assert.equal(sameStageOrder7864(base, chosen), false, "et ændret valg er en ændring");
});

test("#7884 valget overlever planskift, holdets plan, kopi til næste etape og indsatsen, men ikke en tidskørsel", () => {
  const riders = [{ rider_id: "cap", role: "captain", baseRole: "captain" }, { rider_id: "h1", role: "helper", baseRole: "helper" }, { rider_id: "h2", role: "helper", baseRole: "helper" }];
  const route = { distance_km: 150, profile_type: "mountain", climbs: [{ index: 0, km: 100, name: "Col", category: "1" }] };
  const team = buildTeamPlan("gc", { riders, route, order: chosen } as unknown as Parameters<typeof buildTeamPlan>[1]);
  assert.ok(team);
  for (const [name, order] of Object.entries({
    plan: setRiderPlan(chosen, "h1", [{ task: "stay_sheltered" }]), copy: withoutStagePlans(chosen), team: team.order,
    effort: withIntentionEfforts(chosen, () => "save"), roster: mergeOrderWithRoster(chosen, ["cap", "h1", "h2"]),
    mountain: withoutRoadOrders(chosen as Parameters<typeof withoutRoadOrders>[0], "mountain"),
  })) assert.equal(hasStay7884(row(order as { riders: unknown[] }, "h1")), true, name);
  assert.equal(STAY_IN_BUNCH_7884_FIELD in row(withoutRoadOrders(chosen as Parameters<typeof withoutRoadOrders>[0], "itt") as { riders: unknown[] }, "h1"), false);
});

test("#7884 \"Brug på flere etaper\" tager valgene med, og de tæller med i, om holdplanen er rørt", () => {
  const target: TeamPlanOrder = { breakaway_stance: "chase", riders: [{ rider_id: "h1", effort: "save" }, { rider_id: "h2", effort: "save", [STAY_IN_BUNCH_7884_FIELD]: true }] };
  assert.deepEqual(copyStay7884(chosen, target), { breakaway_stance: "chase", riders: [{ rider_id: "h1", effort: "save", [STAY_IN_BUNCH_7884_FIELD]: true }, { rider_id: "h2", effort: "save" }] });
  assert.equal(copyStay7884(base, base), base, "intet valg: samme objekt");
  assert.notEqual(teamPlanFingerprint(chosen, {}), teamPlanFingerprint(base, {}));
});

test("#7884 har løbet ikke reglen, forsvinder valget ikke i stilhed", () => {
  const off = orderWithoutStay7884(chosen);
  assert.deepEqual(row(off, "h1"), { rider_id: "h1", effort: "normal", plan: LEGS, [STAY_OFF]: true });
  assert.equal(orderWithoutStay7884(base), base);
  assert.equal(STAY_OFF in row(setStay7884(off, "h1", false), "h1"), false);
  assert.equal(stayClosedByFill7884({ receipt: { omitted_stay_in_bunch: ["h1"] }, readback: null }), true);
  assert.equal(stayClosedByFill7884({ receipt: {}, readback: { orderCtx: { ownLateAttack7884: null } } }), true);
  assert.equal(stayClosedByFill7884({ receipt: {}, readback: { orderCtx: { ownLateAttack7884: [2] } } }), false);
  assert.equal(stayClosedByFill7884({ receipt: {}, readback: null }), false);
});

test("#7884 prøver spilleren flere holdplaner, kommer Bliv i feltet igen, når planen ikke længere giver ham et angreb", () => {
  const attack = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }], calm = [{ task: "stay_sheltered" }];
  const stay = { [STAY_IN_BUNCH_7884_FIELD]: true };
  const start = { riders: [{ rider_id: "a", plan: calm, ...stay }, { rider_id: "b", plan: calm }] };
  const one = carryStay7884(start, [], { riders: [{ rider_id: "a", plan: attack }, { rider_id: "b", plan: calm }] });
  assert.deepEqual(one.hidden, ["a"]);
  assert.equal(hasStay7884(one.order.riders[0]), false);
  const back = { riders: [{ rider_id: "a", plan: calm }, { rider_id: "b", plan: calm }] };
  const two = carryStay7884(one.order, one.hidden, back);
  assert.deepEqual([hasStay7884(two.order.riders[0]), hasStay7884(two.order.riders[1]), two.hidden], [true, false, []]);
  // Har spilleren selv fjernet angrebet imens, er det hans valg, der gælder.
  assert.equal(carryStay7884(back, one.hidden, back).order, back);
});
