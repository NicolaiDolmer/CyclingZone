// #7884 · "Fra start" i feltet "Angreb": samme plan som opgaven "Angrib" på første del af ruten giver i dag.
import test from "node:test";
import assert from "node:assert/strict";
import { planRole, suggestStagePlan, validateStagePlanLegs, type StagePlanLeg, type StagePlanRole, type StagePlanRoute } from "../race/StagePlanModel.ts";
import { validateLongAttackLegs7884 } from "../../../../backend/lib/tacticAttackTrigger7884.js";
import { laterAttack7884, mayAttackFromStart7884, onlyStartAttack7884, planFromStart7884, quickEffortAfterStart7884, startErrorOf7884, startsWithAttack7884 } from "./attackFromStart7884.ts";
import { partsOfRider } from "./chooseWhen7417.ts";
import { applyQuickEffort } from "./quickEffort8356.ts";
import { partChoices, partTaskChoices } from "./tacticsV6cModel.ts";

const climbs = [{ index: 0, km: 66, name: "A", category: "1" }, { index: 1, km: 89, name: "B", category: "3" }, { index: 2, km: 137, name: "C", category: "HC" }];
const MOUNTAIN = { distance_km: 150, profile_type: "high_mountain", climbs } as unknown as StagePlanRoute;
const FLAT = { distance_km: 180, profile_type: "flat", climbs: [] } as unknown as StagePlanRoute;
const ROLES = ["captain", "co_captain", "sprint_captain", "hunter", "free_role"];
const fromStart = (legs: StagePlanLeg[], role: StagePlanRole, route: StagePlanRoute) => planFromStart7884(legs, role, route, partsOfRider(legs, route, null));

test("de roller, der kan angribe fra start i dag, kan stadig, og hjælperne kan stadig ikke", () => {
  assert.deepEqual(ROLES.map((r) => mayAttackFromStart7884(planRole(r))), [true, true, true, true, true]);
  assert.deepEqual(["helper", "luxury_helper"].map((r) => mayAttackFromStart7884(planRole(r))), [false, false]);
});

test("planen er præcis den, opgaven \"Angrib\" på første del giver i dag", () => {
  let compared = 0;
  for (const route of [MOUNTAIN, FLAT]) for (const raw of ROLES) {
    const role = planRole(raw);
    const plans: StagePlanLeg[][] = [
      suggestStagePlan({ role, route, teamHasSprintCaptain: false })!, [{ task: "stay_sheltered" }],
      [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "dropped" } }], [{ task: "breakaway" }, { task: "ride_for_result", from: { at: "final_km" } }],
    ];
    for (const legs of plans) {
      const parts = partsOfRider(legs, route, null), tasks = partChoices(legs, route, parts)!.map((c) => c.task);
      const today = partTaskChoices(tasks, 0, parts, role, route, legs, { explain: true }).find((o) => o.choice.task === "attack")!;
      if (today.error) continue;
      compared += 1;
      assert.deepEqual(fromStart(legs, role, route), today.legs, `${raw} ${JSON.stringify(legs)}`);
    }
  }
  assert.ok(compared >= 30, String(compared));
});

test("skal han i udbrud hele dagen, angriber han hele dagen i stedet, og serveren tager imod planen", () => {
  const plan = fromStart([{ task: "breakaway" }], "hunter", MOUNTAIN)!;
  assert.deepEqual(plan, [{ task: "attack" }]);
  for (const legs of [plan, fromStart([{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } }], "captain", MOUNTAIN)!]) {
    assert.equal(startsWithAttack7884(legs), true);
    assert.equal(legs.filter((l) => l.task === "attack").length, 1);
    assert.equal(validateLongAttackLegs7884(legs, "captain", MOUNTAIN, []), null, "serveren");
  }
  assert.equal(validateStagePlanLegs(plan, "hunter", MOUNTAIN), null);
});

test("kan planen ikke bære angrebet i dag, kan den heller ikke her, og grunden er den samme", () => {
  const rest: StagePlanLeg = { task: "ride_for_result", from: { at: "final_km" } };
  const cases: Array<[StagePlanRole, StagePlanLeg[]]> = [
    ["sprint_captain", [{ task: "stay_sheltered" }, rest, { task: "grupetto", from: { at: "dropped" } }]],
    ["hunter", [{ task: "stay_sheltered" }, rest, { task: "ride_in", from: { at: "dropped" } }]],
  ];
  for (const [role, legs] of cases) {
    assert.equal(validateStagePlanLegs(legs, role, MOUNTAIN), null);
    assert.equal(fromStart(legs, role, MOUNTAIN), null, `${role}: opgaven på midten må ikke forsvinde`);
    assert.equal(startErrorOf7884(legs, role, MOUNTAIN, partsOfRider(legs, MOUNTAIN, null)), "stage_plan_too_many_legs");
  }
});

test("der er kun ét angreb: et senere stykke, der stadig var angreb, får opgaven før", () => {
  const mid: StagePlanLeg = { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, end: StagePlanLeg = { task: "attack", from: { at: "final_km" } }, drop: StagePlanLeg = { task: "ride_in", from: { at: "dropped" } };
  assert.deepEqual(onlyStartAttack7884([{ task: "attack" }, mid, end, drop]), [{ task: "attack" }, mid, drop]);
  assert.deepEqual(onlyStartAttack7884([{ task: "ride_for_result" }, { task: "attack", from: { at: "kom", kom_index: 0 } }]), [{ task: "ride_for_result" }], "er angrebet valgt fra på første del, er det væk");
  const one: StagePlanLeg[] = [{ task: "attack" }, mid];
  assert.deepEqual(onlyStartAttack7884(one), one);
});

test("angriber han hele dagen, kan midten få en opgave, også når han har en ordre for, hvis han bliver sat", () => {
  const legs: StagePlanLeg[] = [{ task: "attack" }, { task: "ride_in", from: { at: "dropped" } }];
  const parts = partsOfRider(legs, MOUNTAIN, null), tasks = partChoices(legs, MOUNTAIN, parts)!.map((c) => c.task);
  const middle = parts[1].from ?? undefined;
  assert.deepEqual(tasks, ["attack", "attack", "attack"]);
  const pick = (index: number, task: string) => partTaskChoices(tasks, index, parts, "hunter", MOUNTAIN, legs, { oneAttack: true }).find((o) => o.choice.task === task);
  assert.deepEqual(pick(1, "ride_for_result")?.legs, [legs[0], { task: "ride_for_result", from: middle }, legs[1]]);
  assert.equal(pick(1, "ride_for_result")?.error, null);
  assert.deepEqual(pick(2, "ride_for_result")?.legs, [legs[0], { task: "ride_for_result", from: { at: "final_km" } }, legs[1]]);
  assert.deepEqual(pick(0, "ride_for_result")?.legs, [{ task: "ride_for_result" }, legs[1]], "vælges angrebet fra på første del, er det væk");
  // En gammel plan med to angreb: et nyt valg på midten giver ét.
  const two: StagePlanLeg[] = [legs[0], { task: "follow_moves", from: middle }, { task: "attack", from: { at: "final_km" } }];
  const chosen = partTaskChoices(["attack", "follow_moves", "attack"], 1, partsOfRider(two, MOUNTAIN, null), "hunter", MOUNTAIN, two, { oneAttack: true }).find((o) => o.choice.task === "ride_for_result");
  assert.deepEqual(chosen?.legs, [legs[0], { task: "ride_for_result", from: middle }]);
});

test("en gammel plan med to angreb: det sene angreb findes, så feltet kan vise begge", () => {
  const plan = (last: unknown) => [{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, { task: "attack", from: last }];
  assert.equal(laterAttack7884(plan({ at: "final_km" })), "finale");
  assert.equal(laterAttack7884(plan({ at: "finale" })), "finale");
  assert.equal(laterAttack7884(plan({ at: "climb_start", kom_index: 1 })), "climb:1");
  assert.equal(laterAttack7884([{ task: "attack" }, { task: "ride_in", from: { at: "dropped" } }]), null, "kun fra start");
  assert.equal(laterAttack7884([{ task: "follow_moves" }, { task: "attack", from: { at: "final_km" } }]), null, "kun til sidst");
  assert.equal(laterAttack7884(null), null);
  // To steder, som serveren tager imod: det andet sted.
  const places = (last: unknown) => [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 0 } }, { task: "attack", from: last }];
  assert.equal(laterAttack7884(places({ at: "climb_start", kom_index: 1 })), "climb:1");
  assert.equal(laterAttack7884(places({ at: "finale" })), "finale");
  assert.equal(laterAttack7884(places({ at: "dropped" }).slice(0, 2)), null, "ét sted");
});

test("en hjælper får ingen plan, og et angreb på de sidste 10 km er ikke et angreb fra start", () => {
  assert.equal(fromStart([{ task: "stay_sheltered" }], "helper", MOUNTAIN), null);
  assert.equal(startsWithAttack7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }]), false);
  assert.equal(startsWithAttack7884(null), false);
});

test("Let, Normal og Hård ændrer resten af dagen, og angrebet fra start bliver", () => {
  const legs: StagePlanLeg[] = [{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, { task: "ride_for_result", from: { at: "final_km" } }, { task: "ride_in", from: { at: "dropped" } }];
  const drop = legs[3];
  assert.deepEqual(quickEffortAfterStart7884(legs, "captain", "easy", MOUNTAIN).legs, [legs[0], { task: "stay_sheltered", from: { at: "kom", kom_index: 0 } }, drop]);
  assert.deepEqual(quickEffortAfterStart7884(legs, "captain", "normal", MOUNTAIN).legs, [legs[0], { task: "ride_for_result", from: { at: "kom", kom_index: 0 } }, drop]);
  assert.deepEqual(quickEffortAfterStart7884(legs, "captain", "hard", MOUNTAIN).legs, [legs[0], { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, drop]);
  assert.deepEqual(quickEffortAfterStart7884(legs.slice(0, 3), "free_role", "hard", MOUNTAIN).legs, [legs[0]], "fri rolle: Hård er angreb hele dagen");
});

test("angriber han hele dagen, eller kan de to ikke være der sammen, er valget som i dag", () => {
  const all: StagePlanLeg[] = [{ task: "attack" }], two: StagePlanLeg[] = [{ task: "attack" }, { task: "stay_sheltered", from: { at: "kom", kom_index: 0 } }];
  assert.deepEqual(quickEffortAfterStart7884(all, "free_role", "easy", MOUNTAIN), applyQuickEffort(all, "free_role", "easy", MOUNTAIN));
  assert.deepEqual(quickEffortAfterStart7884(two, "hunter", "normal", MOUNTAIN).legs, [{ task: "breakaway" }]);
  const calm: StagePlanLeg[] = [{ task: "stay_sheltered" }];
  assert.deepEqual(quickEffortAfterStart7884(calm, "captain", "hard", MOUNTAIN), applyQuickEffort(calm, "captain", "hard", MOUNTAIN));
});
