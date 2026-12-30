import test from "node:test";
import assert from "node:assert/strict";
import type { StagePlanLeg, StagePlanRoute } from "../race/StagePlanModel.ts";
import { validateStagePlanLegs } from "../race/StagePlanModel.ts";
import { changeWhen, keysOf, NO_ROOM, partsOfRider, samePlan, whenKeyOf, whenOptions, type WhenChange } from "./chooseWhen7417.ts";
import { legsFromParts, partChoices, partTaskChoices, partTasks, routeParts, setPartTask } from "./tacticsV6cModel.ts";
import { planFromStart7884 } from "./attackFromStart7884.ts";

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
  const two: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: kom(0) }];
  const one = changeWhen(two, 0, "final_km", "captain", ROUTE)!;
  assert.equal(one.error, null);
  assert.deepEqual(one.legs, [{ task: "stay_sheltered" }, { task: "ride_for_result", from: FINAL }]);
  assert.deepEqual(labels(one.legs, one.wanted), ["toLastTen", "lastTen"]);
  const back = changeWhen(one.legs, 0, "kom:1", "captain", ROUTE, one.wanted)!;
  assert.deepEqual(back.legs, [{ task: "stay_sheltered" }, { task: "ride_for_result", from: kom(1) }]);
  assert.deepEqual(labels(back.legs, back.wanted), ["Col du Granier", "toLastTen", "lastTen"]);
});

test("#7417: et sted, der ville slette eller flytte en anden opgave, kan ikke vælges og siger hvorfor", () => {
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "attack", from: kom(1) }];
  assert.equal(changeWhen(legs, 0, "kom:2", "captain", ROUTE)!.error, NO_ROOM);
  assert.equal(changeWhen(legs, 0, "kom:1", "captain", ROUTE)!.error, NO_ROOM);
  const burst: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: kom(0) }, { task: "stay_sheltered", from: FINAL }];
  assert.equal(changeWhen(burst, 0, "final_km", "captain", ROUTE)!.error, NO_ROOM, "angrebet imellem ville forsvinde");
  assert.equal(changeWhen(burst, 0, "kom:2", "captain", ROUTE)!.error, null);
  assert.equal(changeWhen(legs, 1, "kom:0", "captain", ROUTE), null, "andet skift kan ikke ligge før det første");
});

// Codex 30/12: første felt kunne flyttes forbi et gemt skift og tage det med sig uden varsel. Alle planer og steder prøves.
test("#7417: et nyt sted flytter kun feltets eget skift, aldrig et andet, der er gemt", () => {
  const late: StagePlanRoute = { ...ROUTE, climbs: [ROUTE.climbs[0], ROUTE.climbs[1], { index: 2, km: 165, name: "Mur", category: "4" }] };
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: FINAL }];
  assert.equal(changeWhen(saved, 0, "kom:2", "captain", late), null, "opgaven på de sidste 10 km må ikke flytte med");
  assert.deepEqual(changeWhen(saved, 1, "kom:2", "captain", late)!.legs, [{ task: "stay_sheltered" }, { task: "ride_for_result", from: kom(2) }], "den kan stadig flyttes i sit eget felt");

  const tasks = ["stay_sheltered", "follow_moves", "attack"] as const;
  let tried = 0;
  for (const route of [ROUTE, late, FLAT]) {
    const options = whenOptions(route);
    const plans: StagePlanLeg[][] = tasks.flatMap((a) => options.flatMap((x, i) => tasks.flatMap((b): StagePlanLeg[][] => [
      [{ task: a }, { task: b, from: x.from }],
      ...options.slice(i + 1).flatMap((y) => tasks.map((c): StagePlanLeg[] => [{ task: a }, { task: b, from: x.from }, { task: c, from: y.from }])),
    ])));
    for (const plan of plans) for (const boundary of [0, 1]) for (const { key } of options) {
      if (validateStagePlanLegs(plan, "captain", route) !== null) continue;
      const own = whenKeyOf(plan, route, null, boundary), next = changeWhen(plan, boundary, key, "captain", route);
      if (!next || next.error) continue;
      tried += 1;
      const keyOf = (leg: StagePlanLeg) => options.find((o) => JSON.stringify(o.from) === JSON.stringify(leg.from))?.key;
      for (const leg of plan.slice(1)) if (keyOf(leg) !== own) assert.ok(next.legs.some((l) => l.task === leg.task && keyOf(l) === keyOf(leg)), `${JSON.stringify(plan)} felt ${boundary} til ${key} gav ${JSON.stringify(next.legs)}`);
    }
  }
  assert.ok(tried > 500, `kun ${tried} valg prøvet`);
});

// 29/12: angriber rytteren fra start, og flyttes et felt, gav det næste valg af opgave nogle gange et angreb mere, end spilleren havde valgt.
test("#7417 #7884: angriber rytteren fra start, giver et nyt sted og derefter en ny opgave aldrig et ekstra angreb", () => {
  let tried = 0;
  for (const role of ["captain", "hunter"] as const) for (const route of [ROUTE, FLAT]) {
    const options = whenOptions(route);
    const bases = (["stay_sheltered", "follow_moves", "breakaway"] as const).flatMap((a) => options.flatMap((x, i): StagePlanLeg[][] => [
      [{ task: a }], [{ task: a }, { task: "ride_for_result", from: x.from }],
      ...options.slice(i + 1).map((y): StagePlanLeg[] => [{ task: a }, { task: "tempo", from: x.from }, { task: "ride_for_result", from: y.from }]),
    ]));
    for (const base of bases) {
      const plan = validateStagePlanLegs(base, role, route) === null ? planFromStart7884(base, role, route, partsOfRider(base, route, null)) : null;
      if (!plan) continue;
      for (const boundary of [0, 1]) for (const { key } of options) {
        const moved = changeWhen(plan, boundary, key, role, route);
        if (!moved || moved.error) continue;
        const parts = partsOfRider(moved.legs, route, moved.wanted), tasks = partChoices(moved.legs, route, parts)!.map((c) => c.task);
        for (const part of parts.keys()) for (const option of partTaskChoices(tasks, part, parts, role, route, moved.legs, { explain: true, oneAttack: true })) {
          if (option.error || option.choice.task === "attack") continue;
          tried += 1;
          assert.ok(!option.legs.slice(1).some((l) => l.task === "attack"), `${JSON.stringify(plan)} felt ${boundary} til ${key}, så ${option.choice.task} i del ${part} gav ${JSON.stringify(option.legs)}`);
        }
      }
    }
  }
  assert.ok(tried > 500, `kun ${tried} valg prøvet`);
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

test("#7417: en top præcis 10 km før mål er det samme sted som de sidste 10 km", () => {
  const route: StagePlanRoute = { ...ROUTE, climbs: [...ROUTE.climbs, { index: 3, km: 160, name: "Mur", category: "4" }] };
  assert.deepEqual(whenOptions(route).map((o) => o.key), ["kom:0", "kom:1", "kom:2", "final_km"]);
  assert.deepEqual(labels([{ task: "stay_sheltered" }], null, route), ["Col de la Colombière", "toLastTen", "lastTen"]);
  // Et gemt skift ved netop den top vises på stedet og kan flyttes.
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: kom(0) }, { task: "ride_for_result", from: kom(3) }];
  assert.deepEqual(labels(saved, null, route), ["Col de la Colombière", "toLastTen", "lastTen"]);
  assert.equal(changeWhen(saved, 0, "kom:1", "captain", route)!.error, null);
  const only: StagePlanRoute = { ...FLAT, climbs: [{ index: 0, km: 160, name: "Mur", category: "4" }] };
  assert.deepEqual(labels([{ task: "stay_sheltered" }], null, only), ["toLastTen", "lastTen"]);
});

test("#7417: uden ruteprofil, eller på en meget kort etape, står dagens felter, og intet går ned", () => {
  for (const distance_km of [0, 9, 10]) for (const climbs of [[], [{ index: 0, km: 5, name: "Mur", category: "4" }]]) {
    const route: StagePlanRoute = { distance_km, profile_type: null, climbs };
    assert.deepEqual(partsOfRider([{ task: "stay_sheltered" }], route, null), routeParts(route));
    assert.equal(whenKeyOf([{ task: "stay_sheltered" }], route, null, 0), null);
    assert.equal(changeWhen([{ task: "stay_sheltered" }], 0, "final_km", "captain", route), null);
    assert.doesNotThrow(() => partsOfRider(PLAN, route, null));
  }
});

test("#7417: et gemt sted bliver stående, når kun opgaven skifter", () => {
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }];
  const wanted = keysOf(legs, ROUTE, null);
  const parts = partsOfRider(legs, ROUTE, null);
  const calm = legsFromParts(setPartTask(partTasks(legs, ROUTE, parts)!, 1, "stay_sheltered"), parts, "captain", ROUTE, null, legs);
  assert.deepEqual(labels(calm, wanted), ["Col du Granier", "toLastTen", "lastTen"]);
});

test("#7417: samme stigning flere gange får sin kilometer med i navnet", () => {
  const laps: StagePlanRoute = { ...ROUTE, climbs: [40, 80, 120].map((km, index) => ({ index, km, name: "Mur", category: "3" })) };
  assert.deepEqual(labels([{ task: "stay_sheltered" }, { task: "attack", from: kom(0) }, { task: "ride_for_result", from: kom(2) }], null, laps), ["Mur, km 40", "Mur, km 120", "toFinish"]);
});

test("#9352: grunden siger, hvad der er i vejen", () => {
  const three: StagePlanLeg[] = [{ task: "shelter_leader" }, { task: "tempo", from: kom(0) }, { task: "ride_in", from: { at: "dropped" } }];
  const parts = partsOfRider(three, ROUTE, null), tasks = partTasks(three, ROUTE, parts)!;
  const error = (task: string) => partTaskChoices(tasks, 1, parts, "helper", ROUTE, three, { explain: true }).find((o) => o.choice.task === task)?.error;
  assert.equal(error("breakaway"), "stage_plan_breakaway_not_first");
  assert.equal(error("stay_sheltered"), "stage_plan_too_many_legs");
});

test("#9352: en opgave, der ikke passer i planen, står på listen med sin grund i stedet for at forsvinde", () => {
  const legs: StagePlanLeg[] = [{ task: "breakaway" }, { task: "stay_sheltered", from: kom(0) }];
  const parts = partsOfRider(legs, ROUTE, null), tasks = partTasks(legs, ROUTE, parts)!;
  const list = (explain: boolean) => partTaskChoices(tasks, 1, parts, "helper", ROUTE, legs, { explain }).map((o) => [o.choice.task, o.error]);
  assert.ok(!list(false).some(([task]) => task === "sprint_train"));
  assert.deepEqual(list(true).find(([task]) => task === "sprint_train"), ["sprint_train", "stage_plan_train_after_breakaway"]);
  assert.deepEqual(list(true).filter(([, error]) => !error), list(false), "de valg, der virker, er de samme");
});

test("#7417: en gemt plan er den samme, selv om databasen har skrevet felterne i en anden rækkefølge", () => {
  const stored = JSON.parse('[{"task":"stay_sheltered"},{"from":{"kom_index":1,"at":"kom"},"task":"follow_moves"}]') as StagePlanLeg[];
  assert.ok(samePlan(stored, PLAN));
  assert.ok(!samePlan(stored, [PLAN[0], { task: "follow_moves", from: kom(2) }]), "et andet sted er en anden plan");
  assert.ok(!samePlan(stored, [PLAN[0]]));
  assert.ok(!samePlan([{ task: "breakaway", hunt: "hunt_points" }], [{ task: "breakaway" }]), "trøjejagten tæller med");
});
