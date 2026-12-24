import test from "node:test";
import assert from "node:assert/strict";
import type { StagePlanLeg, StagePlanRoute } from "../race/StagePlanModel.ts";
import { validateStagePlanLegs } from "../race/StagePlanModel.ts";
import { changeWhen, partsOfRider, whenOptions, type WhenChange } from "./chooseWhen7417.ts";
import { legsFromParts, partTaskChoices, partTasks, setPartTask } from "./tacticsV6cModel.ts";

// Etapen fra ejerens billede (23/12): tre stigninger og de sidste 10 km.
const ROUTE: StagePlanRoute = { distance_km: 170, profile_type: "high_mountain", summit_finish: true, climbs: [
  { index: 0, km: 66, name: "Col de la Colombière", category: "1" },
  { index: 1, km: 89, name: "Col du Granier", category: "1" },
  { index: 2, km: 113, name: null, category: "3" },
] };
const FLAT: StagePlanRoute = { distance_km: 170, profile_type: "flat", climbs: [] };
const kom = (i: number) => ({ at: "kom" as const, kom_index: i });
const FINAL = { at: "final_km" as const };
const labels = (legs: StagePlanLeg[], wanted: WhenChange["wanted"] | null = null, route = ROUTE) => partsOfRider(legs, route, wanted).map((p) => (p.label.key === "toClimb" ? p.label.name : p.label.key === "toClimbUnnamed" ? `${p.label.category}@${p.label.km}` : p.label.key));
const PLAN: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }];

test("#7417: stederne er alle stigninger og de sidste 10 km i rækkefølge, også en stigning efter 10 km-grænsen", () => {
  assert.deepEqual(whenOptions(ROUTE).map((o) => [o.key, o.km]), [["kom:0", 66], ["kom:1", 89], ["kom:2", 113], ["final_km", 160]]);
  const late = { ...ROUTE, climbs: [...ROUTE.climbs, { index: 3, km: 165, name: "Mur", category: "4" }] };
  assert.deepEqual(whenOptions(late).map((o) => o.key), ["kom:0", "kom:1", "kom:2", "final_km", "kom:3"]);
  assert.deepEqual(whenOptions(FLAT).map((o) => o.key), ["final_km"]);
});

test("#7417: felterne viser rytterens egne skift, ikke kun første og sidste stigning", () => {
  assert.deepEqual(labels([{ task: "stay_sheltered" }]), ["Col de la Colombière", "toLastTen", "lastTen"]);
  assert.deepEqual(labels(PLAN), ["Col du Granier", "toLastTen", "lastTen"]);
  assert.deepEqual(labels([{ task: "stay_sheltered" }, { task: "ride_for_result", from: FINAL }]), ["Col de la Colombière", "toLastTen", "lastTen"]);
  assert.deepEqual(labels([{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "attack", from: kom(2) }]), ["Col de la Colombière", "3@113", "toFinish"]);
  assert.deepEqual(labels([{ task: "stay_sheltered" }], null, FLAT), ["toLastTen", "lastTen"]);
});

test("#7417: et nyt sted flytter kun skiftet, opgaverne er de samme", () => {
  const next = changeWhen(PLAN, 0, "kom:2", "captain", ROUTE)!;
  assert.equal(next.error, null);
  assert.deepEqual(next.legs, [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(2) }]);
  assert.deepEqual(labels(next.legs, next.wanted), ["3@113", "toLastTen", "lastTen"]);
});

test("#7417: vælges stedet før opgaven, er planen uændret, og stedet bruges, når opgaven bliver valgt", () => {
  const calm: StagePlanLeg[] = [{ task: "stay_sheltered" }];
  const next = changeWhen(calm, 0, "kom:1", "captain", ROUTE)!;
  assert.deepEqual(next.legs, calm);
  const parts = partsOfRider(next.legs, ROUTE, next.wanted);
  assert.deepEqual(labels(next.legs, next.wanted), ["Col du Granier", "toLastTen", "lastTen"]);
  const tasks = setPartTask(partTasks(next.legs, ROUTE, parts)!, 1, "attack");
  assert.deepEqual(legsFromParts(tasks, parts, "captain", ROUTE, null, next.legs), [{ task: "stay_sheltered" }, { task: "attack", from: kom(1) }, { task: "stay_sheltered", from: FINAL }]);
});

test("#7417: et sted, der er valgt til en anden plan, glemmes, når planen skifter", () => {
  const wanted = changeWhen([{ task: "stay_sheltered" }], 0, "kom:2", "captain", ROUTE)!.wanted;
  assert.deepEqual(labels(PLAN, wanted), ["Col du Granier", "toLastTen", "lastTen"]);
});

test("#7417: første felt kan gå til de sidste 10 km og tilbage igen", () => {
  const three: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "ride_for_result", from: FINAL }];
  const one = changeWhen(three, 0, "final_km", "captain", ROUTE)!;
  assert.deepEqual(one.legs, [{ task: "stay_sheltered" }, { task: "ride_for_result", from: FINAL }]);
  assert.deepEqual(labels(one.legs, one.wanted), ["toLastTen", "lastTen"]);
  const back = changeWhen(one.legs, 0, "kom:1", "captain", ROUTE, one.wanted)!;
  assert.deepEqual(back.legs, [{ task: "stay_sheltered" }, { task: "ride_for_result", from: kom(1) }]);
  assert.deepEqual(labels(back.legs, back.wanted), ["Col du Granier", "toLastTen", "lastTen"]);
});

test("#7417: skubbes første skift forbi det andet, flytter det andet til de sidste 10 km", () => {
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "attack", from: kom(1) }];
  assert.deepEqual(changeWhen(legs, 0, "kom:2", "captain", ROUTE)!.legs, [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(2) }, { task: "attack", from: FINAL }]);
  assert.equal(changeWhen(legs, 1, "kom:0", "captain", ROUTE), null, "andet skift kan ikke ligge før det første");
});

test("#7417: ordren, hvis han bliver sat, bliver stående, ellers kan stedet ikke vælges", () => {
  const dropped: StagePlanLeg = { task: "ride_in", from: { at: "dropped" } };
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: kom(1) }, dropped];
  assert.deepEqual(changeWhen(legs, 0, "kom:0", "helper", ROUTE)!.legs, [{ task: "stay_sheltered" }, { task: "tempo", from: kom(0) }, dropped]);
});

test("#7417: hvert sted, der kan vælges, giver en gyldig plan med de samme opgaver", () => {
  const plans: StagePlanLeg[][] = [PLAN, [{ task: "breakaway" }, { task: "ride_in", from: kom(2) }], [{ task: "stay_sheltered" }], [{ task: "stay_sheltered" }, { task: "ride_for_result", from: FINAL }],
    [{ task: "breakaway" }, { task: "attack", from: kom(0) }, { task: "ride_in", from: kom(2) }]];
  for (const legs of plans) for (const boundary of [0, 1]) for (const { key } of whenOptions(ROUTE)) {
    const next = changeWhen(legs, boundary, key, "free_role", ROUTE);
    if (!next || next.error) continue;
    assert.equal(validateStagePlanLegs(next.legs, "free_role", ROUTE), null, `${JSON.stringify(legs)} ${boundary} ${key}`);
    const from = new Set(legs.map((l) => l.task)); assert.ok(next.legs.every((l) => from.has(l.task)));
  }
});

test("#9352: en opgave, der ikke passer i planen, står på listen med sin grund i stedet for at forsvinde", () => {
  const legs: StagePlanLeg[] = [{ task: "breakaway" }, { task: "stay_sheltered", from: kom(0) }];
  const parts = partsOfRider(legs, ROUTE, null), tasks = partTasks(legs, ROUTE, parts)!;
  const list = (explain: boolean) => partTaskChoices(tasks, 1, parts, "helper", ROUTE, legs, { explain }).map((o) => [o.choice.task, o.error]);
  assert.ok(!list(false).some(([task]) => task === "sprint_train"));
  assert.deepEqual(list(true).find(([task]) => task === "sprint_train"), ["sprint_train", "stage_plan_train_after_breakaway"]);
  assert.deepEqual(list(true).filter(([, error]) => !error), list(false), "de valg, der virker, er de samme");
});
