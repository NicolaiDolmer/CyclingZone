import test from "node:test";
import assert from "node:assert/strict";
import type { StagePlanLeg, StagePlanRoute } from "../race/StagePlanModel.ts";
import { validateStagePlanLegs } from "../race/StagePlanModel.ts";
import { changeWhen, keysOf, legsAtRealPlace7417, NO_ROOM, partsOfRider, samePlan, spotFor7417, switchesAt7417, whenKeyOf, whenOptions, withSwitchPlaces7417, type WhenChange } from "./chooseWhen7417.ts";
import { legsFromParts, partChoices, partTaskChoices, partTasks, routeParts, setPartTask } from "./tacticsV6cModel.ts";
import { NOT_IN_FINALE, riddenLegs7417, skippedTasks7417, skipsMore7417, withoutSharedSwitch7417 } from "./switchPlaces7417.ts";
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

// Ejer 31/12: "Hvis der er noget der ikke kan ske så skal man ikke kunne vælge det".
test("#7417: har han samme opgave før og efter, er der intet skift at flytte", () => {
  const calm: StagePlanLeg[] = [{ task: "stay_sheltered" }], late: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: FINAL }];
  for (const key of ["kom:1", "kom:2", "final_km"]) assert.equal(changeWhen(calm, 0, key, "helper", ROUTE), null, key);
  assert.equal(changeWhen(late, 0, "kom:1", "helper", ROUTE), null, "de to første felter har samme opgave");
  assert.deepEqual(changeWhen(late, 1, "kom:2", "helper", ROUTE)!.legs, [late[0], { task: "ride_in", from: kom(2) }]);
  assert.deepEqual([0, 1].map((i) => switchesAt7417(late, ROUTE, null, i)), [false, true]);
});

test("#7417: et sted, der er valgt til en anden plan, glemmes, når planen skifter", () => {
  const wanted = ["kom:2", "final_km"];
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

test("#7417: et gemt sted bliver stående, når opgaven skifter til en anden. Er der intet skift mere, står feltet straks, som det gør efter et gem", () => {
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }];
  const wanted = keysOf(legs, ROUTE, null), parts = partsOfRider(legs, ROUTE, null);
  const pick = (task: "attack" | "stay_sheltered") => legsFromParts(setPartTask(partTasks(legs, ROUTE, parts)!, 1, task), parts, "captain", ROUTE, null, legs);
  assert.equal(labels(pick("attack"), wanted)[0], "Col du Granier");
  assert.deepEqual(labels(pick("stay_sheltered")), ["Col de la Colombière", "toLastTen", "lastTen"]);
  assert.deepEqual(labels(pick("stay_sheltered"), wanted), labels(pick("stay_sheltered")));
});

test("#7417: et felt viser aldrig et valgt sted, som planen ikke har. De andre felter bliver, hvor de er", () => {
  const plan: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: kom(2) }];
  assert.deepEqual(keysOf(plan, ROUTE, ["kom:1", "kom:2"]), ["kom:0", "kom:2"], "stedet i første felt er væk, opgaverne står stadig i deres felter");
  assert.deepEqual(keysOf([plan[0], { task: "attack", from: kom(1) }], ROUTE, ["kom:1", "kom:2"]), ["kom:1", "final_km"]);
});

const LONG = withSwitchPlaces7417({ distance_km: 165, profile_type: "mountain", climbs: [{ index: 0, km: 70, name: "Første", category: "2" }, { index: 1, km: 143, name: "Sidste", category: "1" }] },
  { 1: [{ at: "kom", kom_index: 0, km: 70 }, { at: "kom", kom_index: 1, km: 143 }, { at: "final_km", km: 155, in_finale: true, work_km: 143 }] }, 1);

test("#7417: holdarbejde kan ikke begynde i finalen, hverken som opgave eller som sted, men et gemt bliver stående", () => {
  const errorOf = (legs: StagePlanLeg[], task: string, route = LONG) => {
    const parts = partsOfRider(legs, route, null);
    return partTaskChoices(partTasks(legs, route, parts)!, parts.length - 1, parts, "helper", route, legs, { explain: true }).find((o) => o.choice.task === task)?.error;
  };
  const calm: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: FINAL }];
  assert.equal(errorOf(calm, "tempo"), NOT_IN_FINALE);
  assert.equal(errorOf(calm, "shelter_leader"), NOT_IN_FINALE);
  assert.equal(errorOf(calm, "stay_sheltered"), null);
  assert.equal(errorOf(calm, "tempo", ROUTE), null, "på en almindelig rute er alt som før");
  const work: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: kom(1) }];
  assert.equal(changeWhen(work, 0, "final_km", "helper", LONG)!.error, NOT_IN_FINALE);
  assert.equal(changeWhen(work, 0, "kom:0", "helper", LONG)!.error, null);
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: FINAL }];
  assert.equal(errorOf(saved, "tempo"), null);
  assert.equal(changeWhen(saved, 1, "kom:1", "helper", LONG)!.error, null, "et gemt kan flyttes væk");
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

// Motorens egne steder (serveren): 10 km-grænsen ligger inde i nedkørslen mod mål, så begge skift er på toppen ved 160.
const DOWNHILL = withSwitchPlaces7417({ distance_km: 175, profile_type: "mountain", climbs: [{ index: 0, km: 60, name: "Lille top", category: "3" }, { index: 1, km: 160, name: "Sidste top", category: "1" }] },
  { 4: [{ at: "kom", kom_index: 0, km: 60 }, { at: "kom", kom_index: 1, km: 160 }, { at: "final_km", km: 160 }] }, 4);

test("#7417: falder to steder på samme skift, er de ét sted, og ingen opgave kan ligge imellem dem", () => {
  assert.deepEqual(whenOptions(DOWNHILL).map((o) => [o.key, o.km]), [["kom:0", 60], ["kom:1", 160]]);
  assert.deepEqual(labels([{ task: "stay_sheltered" }], null, DOWNHILL), ["Lille top", "Sidste top", "toFinish"]);
  const one = withSwitchPlaces7417({ ...DOWNHILL, climbs: [DOWNHILL.climbs[1]] }, { 1: [{ at: "kom", kom_index: 1, km: 160 }, { at: "final_km", km: 160 }] }, 1);
  assert.deepEqual(labels([{ task: "stay_sheltered" }], null, one), ["Sidste top", "toFinish"], "kun ét skift: to felter");
});

test("#7417: en gemt plan med begge steder viser det, der køres, og en ny opgave på et andet felt rører den ikke", () => {
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: kom(1) }, { task: "ride_for_result", from: FINAL }];
  const parts = partsOfRider(saved, DOWNHILL, null);
  assert.deepEqual(partTasks(saved, DOWNHILL, parts), ["stay_sheltered", "stay_sheltered", "ride_for_result"]);
  const changed = legsFromParts(["follow_moves", "follow_moves", "ride_for_result"], parts, "captain", DOWNHILL, null, saved);
  assert.deepEqual(partTasks(changed, DOWNHILL, partsOfRider(changed, DOWNHILL, null)), ["follow_moves", "follow_moves", "ride_for_result"]);
});

test("#7417: en top inde i grus står ved den kilometer, hvor der skiftes, og opgaverne bliver i deres felter", () => {
  const gravel = withSwitchPlaces7417({ distance_km: 184, profile_type: "gravel", climbs: [{ index: 0, km: 92, name: "Le Pieve", category: "3" }, { index: 1, km: 123, name: "Monte", category: "4" }] },
    { 1: [{ at: "kom", kom_index: 0, km: 93.9 }, { at: "kom", kom_index: 1, km: 121.5 }, { at: "final_km", km: 174 }] }, 1);
  assert.deepEqual(whenOptions(gravel).map((o) => [o.key, o.km]), [["kom:0", 93.9], ["kom:1", 121.5], ["final_km", 174]]);
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "attack", from: kom(1) }];
  assert.deepEqual(partTasks(legs, gravel, partsOfRider(legs, gravel, null)), ["stay_sheltered", "follow_moves", "attack"]);
  assert.equal(validateStagePlanLegs(changeWhen(legs, 1, "final_km", "captain", gravel)!.legs, "captain", gravel), null);
});

test("#7417: skiftet sker først i finalen, og det siger stedet. Uden steder fra serveren bruges de faste felter", () => {
  const long = { distance_km: 165, profile_type: "mountain", climbs: [{ index: 0, km: 143, name: "Top", category: "1" }] };
  const options = whenOptions(withSwitchPlaces7417(long, { 1: [{ at: "kom", kom_index: 0, km: 143 }, { at: "final_km", km: 155, in_finale: true, work_km: 143 }] }, 1));
  assert.deepEqual(options.map((o) => [o.key, o.km, o.inFinale === true, o.workKm]), [["kom:0", 143, false, undefined], ["final_km", 155, true, 143]]);
  for (const raw of [null, {}, { 2: [] }]) assert.deepEqual(whenOptions(withSwitchPlaces7417(long, raw, 1)), []);
  assert.deepEqual(partsOfRider([{ task: "stay_sheltered" }], withSwitchPlaces7417(long, null, 1), null), routeParts(long));
});

test("#7417: kan stederne ikke hentes, vælges der ikke nye, men et gemt sted bliver stående, når en anden opgave ændres", () => {
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }];
  for (const raw of [null, { 7: [] }]) {
    const route = withSwitchPlaces7417(ROUTE, raw, 7);
    assert.deepEqual(whenOptions(route), []);
    assert.equal(changeWhen(saved, 0, "kom:2", "captain", route), null);
    const parts = partsOfRider(saved, route, null);
    assert.deepEqual(labels(saved, null, route), ["Col du Granier", "toLastTen", "lastTen"]);
    const next = legsFromParts(setPartTask(partTasks(saved, route, parts)!, 0, "breakaway"), parts, "captain", route, null, saved);
    assert.deepEqual(next, [{ task: "breakaway" }, { task: "follow_moves", from: kom(1) }]);
  }
});

test("#7417: to toppe i samme grusstykke er ét sted, og et led på den første vises stadig efter skiftet", () => {
  const route = withSwitchPlaces7417({ distance_km: 184, profile_type: "gravel", climbs: [{ index: 0, km: 90, name: "Første", category: "4" }, { index: 1, km: 92, name: "Anden", category: "3" }] },
    { 1: [{ at: "kom", kom_index: 0, km: 93.9 }, { at: "kom", kom_index: 1, km: 93.9 }, { at: "final_km", km: 174 }] }, 1);
  assert.deepEqual(whenOptions(route).map((o) => o.key), ["kom:1", "final_km"]);
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }];
  assert.deepEqual(partTasks(saved, route, partsOfRider(saved, route, null)), ["stay_sheltered", "follow_moves", "follow_moves"]);
});

// Uafhængig læser 31/12: på en lang nedkørsel mod mål skifter holdarbejde på toppen, andre opgaver først i finalen.
test("#7417: holdarbejde på de sidste 10 km kan ikke vælges, når det ville springe opgaven før over", () => {
  const route = withSwitchPlaces7417({ distance_km: 165, profile_type: "mountain", climbs: [{ index: 0, km: 70, name: "Første", category: "2" }, { index: 1, km: 143, name: "Sidste", category: "1" }] },
    { 1: [{ at: "kom", kom_index: 0, km: 70 }, { at: "kom", kom_index: 1, km: 143 }, { at: "final_km", km: 155, in_finale: true, work_km: 143 }] }, 1);
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: kom(0) }, { task: "shelter_leader", from: FINAL }];
  assert.equal(changeWhen(legs, 0, "kom:1", "helper", route)!.error, NO_ROOM, "tempo ville aldrig blive kørt");
  const late: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: kom(1) }, { task: "ride_in", from: FINAL }];
  const parts = partsOfRider(late, route, null);
  const errorOf = (task: string) => partTaskChoices(partTasks(late, route, parts)!, 2, parts, "helper", route, late, { explain: true }).find((o) => o.choice.task === task)?.error;
  assert.equal(errorOf("shelter_leader"), NOT_IN_FINALE);
  assert.equal(errorOf("stay_sheltered"), null, "andre opgaver skifter først i finalen");
});

test("#7417: et husket sted, der er blevet det samme som et andet, fjerner ikke et felt", () => {
  assert.deepEqual(keysOf([{ task: "stay_sheltered" }], DOWNHILL, ["kom:0", "final_km"]), ["kom:0", "kom:1"]);
});

test("#7417: første felt slutter ved et sted, motoren har bekræftet, før et, der ikke er", () => {
  const route = withSwitchPlaces7417(ROUTE, { 1: [{ at: "kom", kom_index: 1, km: 89 }, { at: "final_km", km: 160 }] }, 1);
  assert.deepEqual(keysOf([{ task: "stay_sheltered" }], route, null), ["kom:1", "final_km"]);
});

// Uafhængig læser 31/12, anden runde: planer gemt i dagens felter kan have to opgaver på samme skift.
test("#7417: en gemt plan med to opgaver på samme skift kan stadig rettes, også med trøjejagt og \"hvis han bliver sat\"", () => {
  const places = { 1: [{ at: "kom", kom_index: 0, km: 160 }, { at: "final_km", km: 160 }] };
  const base = { distance_km: 175, profile_type: "mountain", climbs: [{ index: 0, km: 160, name: "Eneste top", category: "1" }] };
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "ride_for_result", from: FINAL }];
  const picks = (route: StagePlanRoute, legs: StagePlanLeg[], index: number) => {
    const parts = partsOfRider(legs, route, null), tasks = partTasks(legs, route, parts)!;
    return partTaskChoices(tasks, index, parts, "captain", route, legs, { explain: true }).filter((o) => !o.error).map((o) => o.choice.task);
  };
  for (const hunt of [{}, { jersey_hunt_7855: true as const }]) for (const legs of [saved, [...saved, { task: "ride_in", from: { at: "dropped" } } as StagePlanLeg]]) {
    const route = withSwitchPlaces7417({ ...base, ...hunt } as StagePlanRoute, places, 1);
    assert.ok(["breakaway", "follow_moves", "attack"].every((task) => picks(route, legs, 0).includes(task as never)), `første felt: ${picks(route, legs, 0)}`);
    assert.ok(["attack", "follow_moves"].every((task) => picks(route, legs, 1).includes(task as never)), `sidste felt: ${picks(route, legs, 1)}`);
  }
});

test("#7417: et spring, der allerede er i planen, spærrer ikke for andre valg. Et nyt spring gør", () => {
  const route = withSwitchPlaces7417({ distance_km: 165, profile_type: "mountain", climbs: [{ index: 0, km: 143, name: "Sidste", category: "1" }] }, { 1: [{ at: "kom", kom_index: 0, km: 143 }, { at: "final_km", km: 155, in_finale: true, work_km: 143 }] }, 1);
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: kom(0) }, { task: "shelter_leader", from: FINAL }];
  const parts = partsOfRider(saved, route, null);
  assert.equal(partTaskChoices(partTasks(saved, route, parts)!, 0, parts, "helper", route, saved, { explain: true }).find((o) => o.choice.task === "breakaway")?.error, null);
  const calm: StagePlanLeg[] = [{ task: "tempo" }, { task: "shelter_leader", from: FINAL }];
  assert.equal(skipsMore7417([{ task: "breakaway" }, { task: "tempo", from: kom(0) }, { task: "shelter_leader", from: FINAL }], calm, route), true, "udbrudsknappen");
  const rest: StagePlanLeg[] = [{ task: "breakaway" }, { task: "stay_sheltered", from: kom(0) }, { task: "shelter_leader", from: FINAL }];
  assert.equal(skipsMore7417([rest[0], { task: "tempo", from: kom(0) }, rest[2]], rest, route), true, "en ny opgave i feltet, der bliver sprunget over");
  assert.equal(skipsMore7417(saved, saved, route), false);
});

test("#7417: et led med jagt på point bliver kørt til stykket er slut, så det fjernes aldrig", () => {
  const route = withSwitchPlaces7417({ distance_km: 175, profile_type: "mountain", climbs: [{ index: 0, km: 160, name: "Top", category: "1" }], jersey_hunt_7855: true }, { 1: [{ at: "kom", kom_index: 0, km: 160 }, { at: "final_km", km: 160 }] }, 1);
  const hunt: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "hunt_points", from: kom(0) }, { task: "ride_in", from: FINAL }];
  assert.equal(withoutSharedSwitch7417(hunt, route), hunt);
  const plain: StagePlanLeg[] = [hunt[0], { task: "follow_moves", from: kom(0) }, hunt[2]];
  assert.deepEqual(withoutSharedSwitch7417(plain, route), [plain[0], plain[2]]);
});

// Ejer 31/12: feltet siger stedet og afstanden til mål. Kilometeren er motorens, også når kun holdarbejde skifter tidligt.
test("#7417: stedet i feltet er der, hvor motoren skifter til netop den opgave", () => {
  const long = whenOptions(withSwitchPlaces7417({ distance_km: 165, profile_type: "mountain", climbs: [{ index: 0, km: 143, name: "Sidste", category: "1" }] },
    { 1: [{ at: "kom", kom_index: 0, km: 143 }, { at: "final_km", km: 155, in_finale: true, work_km: 143 }] }, 1));
  assert.deepEqual(spotFor7417("final_km", "tempo", long), { climb: { name: "Sidste", category: "1" }, km: 143, repeated: false });
  assert.deepEqual(spotFor7417("final_km", "attack", long), { climb: null, km: 155, repeated: false, inFinale: true }, "feltet hedder finalen, ikke de sidste 10 km");
  assert.deepEqual(spotFor7417("kom:0", "tempo", long), { climb: { name: "Sidste", category: "1" }, km: 143, repeated: false });
  assert.equal(spotFor7417("kom:9", "tempo", long), null);
  assert.equal(spotFor7417(undefined, undefined, long), null);
});

test("#7417: \"I dag\" siger toppen, når de sidste 10 km skifter dér, og er uændret ellers", () => {
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: FINAL }];
  assert.deepEqual(legsAtRealPlace7417(legs, DOWNHILL), [legs[0], { task: "attack", from: kom(1) }]);
  assert.equal(legsAtRealPlace7417(legs, ROUTE), legs);
});

// Uafhængig læser 31/12, tredje runde: en gemt opgave må ikke forsvinde fra siden uden forklaring.
test("#7417: siden kender de gemte opgaver, motoren aldrig når til", () => {
  assert.deepEqual(skippedTasks7417([{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }, { task: "ride_for_result", from: FINAL }], DOWNHILL), ["follow_moves"]);
  assert.deepEqual(riddenLegs7417([{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }, { task: "ride_for_result", from: FINAL }], DOWNHILL).map((l) => l.task), ["stay_sheltered", "ride_for_result"], "\"I dag\" lover ikke en opgave, han aldrig når til");
  assert.deepEqual(skippedTasks7417([{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(0) }, { task: "ride_for_result", from: FINAL }], DOWNHILL), []);
  assert.deepEqual(skippedTasks7417([{ task: "stay_sheltered" }, { task: "attack", from: FINAL }], ROUTE), [], "uden steder fra serveren: som i dag");
});

// Codex P1 på #10101: to toppe i samme grusstykke er ét sted, men en jagt på point mellem dem bliver kørt.
test("#7417: et nyt skift sletter aldrig en jagt på point, der deler skift med den næste opgave", () => {
  const route = withSwitchPlaces7417({ distance_km: 184, profile_type: "gravel", jersey_hunt_7855: true, sprints: [{ index: 0, km: 91, name: null }], climbs: [{ index: 0, km: 60, name: "Nul", category: "4" }, { index: 1, km: 90, name: "Første", category: "4" }, { index: 2, km: 92, name: "Anden", category: "3" }] } as StagePlanRoute,
    { 1: [{ at: "kom", kom_index: 0, km: 60 }, { at: "kom", kom_index: 1, km: 93.9 }, { at: "kom", kom_index: 2, km: 93.9 }, { at: "final_km", km: 174 }] }, 1);
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "hunt_points", from: kom(1) }, { task: "tempo", from: kom(2) }];
  for (const key of ["kom:0", "final_km"]) assert.equal(changeWhen(saved, 0, key, "helper", route)!.error, NO_ROOM, key);
  const own: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "hunt_points", from: kom(0) }, { task: "tempo", from: FINAL }];
  assert.deepEqual(changeWhen(own, 1, "kom:2", "helper", route)!.legs.map((l) => l.task), ["stay_sheltered", "hunt_points", "tempo"], "en jagt i sit eget felt følger med som før");
  assert.notEqual(changeWhen(own, 1, "kom:2", "helper", route)!.error, NO_ROOM);
});

// Uafhængig læser 31/12: udbrudsleddets egen jagt må ikke dække over, at en anden jagt forsvinder.
test("#7417: også med udbrud og jagt på point først bliver den skjulte jagt stående", () => {
  const route = withSwitchPlaces7417({ distance_km: 184, profile_type: "gravel", jersey_hunt_7855: true, sprints: [{ index: 0, km: 30, name: null }, { index: 1, km: 91, name: null }], climbs: [{ index: 0, km: 60, name: "Nul", category: "4" }, { index: 1, km: 90, name: "Første", category: "4" }, { index: 2, km: 92, name: "Anden", category: "3" }] } as StagePlanRoute,
    { 1: [{ at: "kom", kom_index: 0, km: 60 }, { at: "kom", kom_index: 1, km: 93.9 }, { at: "kom", kom_index: 2, km: 93.9 }, { at: "final_km", km: 174 }] }, 1);
  const saved: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_points" }, { task: "hunt_points", from: kom(1) }, { task: "ride_for_result", from: kom(2) }];
  assert.equal(changeWhen(saved, 0, "kom:0", "free_role", route)!.error, NO_ROOM);
});

test("#7417: et felt, der ikke flyttes, beholder sit gemte skift, så en jagt ikke starter et andet sted", () => {
  const route = withSwitchPlaces7417({ distance_km: 184, profile_type: "gravel", jersey_hunt_7855: true, sprints: [{ index: 0, km: 91, name: null }, { index: 1, km: 120, name: null }], climbs: [{ index: 0, km: 60, name: "Nul", category: "4" }, { index: 1, km: 90, name: "Første", category: "4" }, { index: 2, km: 92, name: "Anden", category: "3" }, { index: 3, km: 140, name: "Tredje", category: "3" }] } as StagePlanRoute,
    { 1: [{ at: "kom", kom_index: 0, km: 60 }, { at: "kom", kom_index: 1, km: 93.9 }, { at: "kom", kom_index: 2, km: 93.9 }, { at: "kom", kom_index: 3, km: 140 }, { at: "final_km", km: 174 }] }, 1);
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "hunt_points", from: kom(1) }, { task: "ride_for_result", from: FINAL }];
  const moved = changeWhen(saved, 1, "kom:3", "free_role", route)!;
  assert.equal(moved.error, null);
  assert.deepEqual(moved.legs, [saved[0], saved[1], { task: "ride_for_result", from: kom(3) }]);
});

// Brosten fra km 41,5 til 57 med en top ved km 50 og en spurt ved km 55: jagten begynder ved stykkets start, ikke ved km 57.
test("#7417: en jagt, der begynder tidligere, må ikke æde opgaven før sig", () => {
  const route = withSwitchPlaces7417({ distance_km: 120, profile_type: "cobbles", jersey_hunt_7855: true, sprints: [{ index: 0, km: 55, name: null }], climbs: [{ index: 0, km: 20, name: "A", category: "4" }, { index: 1, km: 41.5, name: "B", category: "4" }, { index: 2, km: 50, name: "C", category: "4" }] },
    { 1: [{ at: "kom", kom_index: 0, km: 20 }, { at: "kom", kom_index: 1, km: 41.5 }, { at: "kom", kom_index: 2, km: 57, hunt_km: 41.5 }, { at: "final_km", km: 110 }] }, 1);
  const saved: StagePlanLeg[] = [{ task: "tempo" }, { task: "stay_sheltered", from: kom(0) }, { task: "hunt_points", from: kom(2) }];
  assert.equal(changeWhen(saved, 0, "kom:1", "helper", route)!.error, NO_ROOM);
  assert.deepEqual(skippedTasks7417([saved[0], { ...saved[1], from: kom(1) }, saved[2]], route), ["stay_sheltered"]);
  assert.equal(changeWhen([saved[0], saved[1], { task: "ride_in", from: kom(2) }], 0, "kom:1", "helper", route)!.error, null, "andre opgaver begynder efter stykket");
});

// En plan har højst tre opgaver, så med en jagt uden eget felt er der kun ét skift. Hvert andet sted ville slette den.
test("#7417: en jagt uden eget felt spærrer med sin grund, og planen til I dag har den stadig med", () => {
  const route = withSwitchPlaces7417({ distance_km: 184, profile_type: "gravel", jersey_hunt_7855: true, sprints: [{ index: 0, km: 91, name: null }], climbs: [{ index: 0, km: 60, name: "Nul", category: "4" }, { index: 1, km: 90, name: "Første", category: "4" }, { index: 2, km: 92, name: "Anden", category: "4" }] },
    { 1: [{ at: "kom", kom_index: 0, km: 60 }, { at: "kom", kom_index: 1, km: 93.9 }, { at: "kom", kom_index: 2, km: 93.9 }, { at: "final_km", km: 174 }] }, 1);
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "hunt_points", from: kom(1) }, { task: "ride_for_result", from: kom(2) }];
  assert.deepEqual([0, 1].map((i) => switchesAt7417(saved, route, null, i)).filter(Boolean).length, 1);
  for (const key of ["kom:0", "final_km"]) assert.equal(changeWhen(saved, 0, key, "free_role", route)!.error, NO_ROOM, key);
  assert.deepEqual(riddenLegs7417(saved, route), saved);
});

// Merges læser 31/12: skiftede han først på de sidste 10 km, manglede den første stigning, og med én stigning var der ingen knap.
test("#7417: et enkelt skift kan flyttes til hvert sted, motoren kan køre, uanset hvilket felt det står i", () => {
  const one: StagePlanRoute = { ...ROUTE, climbs: ROUTE.climbs.slice(0, 1) };
  const legs = (task: StagePlanLeg["task"], from: StagePlanLeg["from"]): StagePlanLeg[] => [{ task: "stay_sheltered" }, { task, ...(from ? { from } : {}) }];
  for (const route of [ROUTE, one, FLAT]) for (const task of ["ride_for_result", "ride_in"] as const) for (const start of whenOptions(route)) {
    const saved = legs(task, start.from);
    for (const wanted of [null, keysOf([{ task: "stay_sheltered" }], route, null), [start.key]]) {
      const index = [0, 1].filter((i) => switchesAt7417(saved, route, wanted, i));
      assert.equal(index.length, 1, "der er ét skift");
      for (const to of whenOptions(route)) {
        const next = changeWhen(saved, index[0], to.key, "captain", route, wanted);
        assert.equal(next?.error, null, `${start.key} til ${to.key}`);
        assert.deepEqual(next!.legs, legs(task, to.from));
        assert.deepEqual(keysOf(next!.legs, route, next!.wanted), next!.wanted, "felterne bliver, hvor de blev sat");
      }
    }
  }
});

test("#7417: skifter han også i feltet før, kan det næste skift ikke gå forbi det", () => {
  const saved: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: kom(1) }, { task: "ride_for_result", from: FINAL }];
  for (const key of ["kom:0", "kom:1"]) assert.equal(changeWhen(saved, 1, key, "captain", ROUTE), null, key);
});
