// #7884 · Fjernes et angreb igen, står rytteren, som han gjorde før det blev valgt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterEdit7884, attackMemoryFor, attackMemoryHolds, discardAttacks7884, keepAttackMemory, keepStartMemory7884, planUnderAttack7884, rememberAttack7884, restoreBeforeAttack7884, savedAttacks7884 } from "./attackMemory7884.ts";
import { planWithoutOldAttack7884 } from "./longAttack7884Model.ts";
import { STAY_IN_BUNCH_7884_FIELD } from "./stayInBunch7884.ts";
import type { StagePlanLeg } from "../race/StagePlanModel.ts";

const BASE: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];
const climb = [BASE[0], { task: "attack", from: { at: "climb_start", kom_index: 1 } }, BASE[1]];
const finale = [BASE[0], { task: "attack", from: { at: "finale" } }];

test("en rytter uden plan får intet andet igen end sit eget valg, og låsen er, som den er nu", () => {
  const before = { rider_id: "a", [STAY_IN_BUNCH_7884_FIELD]: true, locked: false };
  const memory = rememberAttack7884({ memory: null, row: before, plan: climb, base: BASE });
  const row = { rider_id: "a", locked: true, plan: climb, long_attack_route_7884: "f" };
  assert.ok(attackMemoryHolds(memory, row));
  assert.deepEqual(restoreBeforeAttack7884(memory, row), { rider_id: "a", [STAY_IN_BUNCH_7884_FIELD]: true, locked: true });
});

test("skifter han sted, huskes stadig rækken fra før det første angreb", () => {
  const before = { rider_id: "a", plan: BASE };
  const first = rememberAttack7884({ memory: null, row: before, plan: climb, base: BASE });
  const second = rememberAttack7884({ memory: first, row: { rider_id: "a", plan: climb }, plan: finale, base: BASE });
  assert.deepEqual(restoreBeforeAttack7884(second, { rider_id: "a", plan: finale }), before);
});

test("er planen ændret siden, hentes den gamle række ikke", () => {
  const memory = rememberAttack7884({ memory: null, row: { rider_id: "a", plan: BASE }, plan: climb, base: BASE });
  const changed = { rider_id: "a", plan: [{ task: "follow_moves" }, ...climb.slice(1)] };
  assert.equal(attackMemoryHolds(memory, changed), false);
  assert.equal(restoreBeforeAttack7884(memory, changed), null);
});

test("havde han allerede et angreb, er der ingen række at gå tilbage til", () => {
  const old = { rider_id: "a", plan: [BASE[0], { task: "attack", from: { at: "final_km" } }] };
  const memory = rememberAttack7884({ memory: null, row: old, plan: climb, base: [BASE[0]] });
  assert.equal(restoreBeforeAttack7884(memory, { rider_id: "a", plan: climb }), null);
});

test("opgaven, som angrebet på de sidste 10 km dækker, kommer igen, også når resten er ændret", () => {
  const memory = rememberAttack7884({ memory: null, row: { rider_id: "a", plan: BASE }, plan: finale, base: BASE });
  assert.deepEqual(planUnderAttack7884([{ task: "follow_moves" }], memory), [{ task: "follow_moves" }, BASE[1]]);
  const dropped: StagePlanLeg = { task: "ride_in", from: { at: "dropped" } };
  assert.deepEqual(planUnderAttack7884([{ task: "follow_moves" }, dropped], memory), [{ task: "follow_moves" }, BASE[1], dropped]);
  assert.equal(planUnderAttack7884(BASE, memory), BASE, "har planen allerede en opgave der, er den uændret");
  const same: StagePlanLeg[] = [{ task: "ride_for_result" }];
  assert.equal(planUnderAttack7884(same, memory), same);
  assert.equal(planUnderAttack7884(same, null), same);
});

test("opgaven, som angrebet fra start dækker, kommer igen, også når resten er ændret", () => {
  const base: StagePlanLeg[] = [{ task: "follow_moves" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const started: StagePlanLeg[] = [{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, base[1]];
  const memory = rememberAttack7884({ memory: null, row: { rider_id: "a", plan: base }, plan: started, base });
  const edited: StagePlanLeg[] = [...started.slice(0, 2), { task: "ride_in", from: { at: "final_km" } }];
  const list = keepStartMemory7884([memory], memory, edited);
  const now = attackMemoryFor(list, { plan: edited });
  assert.deepEqual(now?.first, { task: "follow_moves" });
  assert.equal(now?.row, null, "rækken fra før passer ikke til den ændrede plan");
  assert.equal(attackMemoryFor(keepStartMemory7884(list, now, started), { plan: started }), memory, "går han tilbage til planen, gælder rækken igen");
  const none = [{ task: "ride_for_result" }] as StagePlanLeg[];
  assert.equal(keepStartMemory7884(list, memory, none), list, "er angrebet væk, er der intet at huske");
  assert.equal(keepStartMemory7884(list, null, edited), list);
});

test("trøjejagten på den dækkede opgave huskes også", () => {
  const base: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_points" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const started: StagePlanLeg[] = [{ task: "attack" }, base[1]];
  const memory = rememberAttack7884({ memory: null, row: { rider_id: "a", plan: base }, plan: started, base });
  const edited: StagePlanLeg[] = [{ task: "attack" }, { task: "ride_in", from: { at: "final_km" } }];
  const first = attackMemoryFor(keepStartMemory7884([memory], memory, edited), { plan: edited })!.first!;
  assert.deepEqual(first, { task: "breakaway", hunt: "hunt_points" });
  assert.deepEqual(planWithoutOldAttack7884(edited, first), [base[0], edited[1]]);
});

test("hver plan har sin egen hukommelse, så et fortrudt valg finder den igen", () => {
  const before = { rider_id: "a", plan: BASE };
  const first = rememberAttack7884({ memory: null, row: before, plan: finale, base: BASE });
  const other = [{ task: "follow_moves" }, { task: "attack", from: { at: "finale" } }];
  const list = keepAttackMemory(keepAttackMemory([], first), afterEdit7884(other, [{ task: "follow_moves" }, BASE[1]]));
  assert.deepEqual(attackMemoryFor(list, { plan: other })?.last, BASE[1]);
  assert.equal(attackMemoryFor(list, { plan: finale }), first);
  assert.equal(attackMemoryFor(list, { plan: climb }), null);
  assert.equal(attackMemoryFor(undefined, { plan: climb }), null);
  assert.equal(keepAttackMemory(list, { ...first, last: null }).length, 2, "den nyeste for samme plan gælder");
});

test("Kassér på én etape rører ikke det, en anden etape har gemt", () => {
  const start: StagePlanLeg[] = [{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }];
  const under = (hunt: "hunt_kom" | "hunt_points") => rememberAttack7884({ memory: null, row: { rider_id: "a" }, plan: start, base: [{ task: "breakaway", hunt } as StagePlanLeg, start[1]] });
  const hunt = (all: Record<string, ReturnType<typeof under>[]>, id: string) => attackMemoryFor(all[id], { plan: start })?.first;
  // Etape 2 er gemt med angrebet oven på bjergtrøjejagten. Bagefter ligger det oven på pointjagten, og det er ikke gemt.
  const saved = savedAttacks7884({}, { "2:a": [under("hunt_kom")], "3:a": [under("hunt_kom")] }, [2, 3]);
  const now = { "2:a": [under("hunt_points")], "3:a": [under("hunt_points")] };
  const third = discardAttacks7884(now, saved, [3]);
  assert.deepEqual([hunt(third.now, "2:a"), hunt(third.now, "3:a")], [{ task: "breakaway", hunt: "hunt_points" }, { task: "breakaway", hunt: "hunt_kom" }], "kun etape 3 er kasseret");
  assert.deepEqual(third.saved, saved, "det gemte er stadig det gemte");
  const second = discardAttacks7884(third.now, third.saved, [2]);
  assert.deepEqual(hunt(second.now, "2:a"), { task: "breakaway", hunt: "hunt_kom" });
});
