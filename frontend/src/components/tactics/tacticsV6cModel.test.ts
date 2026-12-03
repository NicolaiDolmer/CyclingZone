import test from "node:test";
import assert from "node:assert/strict";
import {
  dayLoadOfEffort, dayLoadOfLegs, fatigueTone, keepsEveryPart, legsFromParts, levelOfEffort,
  partChoices, partTaskChoices, partTaskOptions, partTasks, preservesHuntAndDropped, routeParts, setPartTask, todayTasks, withLockedRiders, effortForLevel,
} from "./tacticsV6cModel.ts";
import { taskChoiceKey, validateStagePlanLegs, type StagePlanLeg, type StagePlanRoute } from "../race/StagePlanModel.ts";

import { teamPlanRouteFromProfile } from "../race/tacticsReady7864.ts";

// Wireframets etape 2: to stigninger undervejs og topafslutning (topafslutningen er ikke et skift-punkt).
const route: StagePlanRoute = {
  distance_km: 175, profile_type: "high_mountain", summit_finish: true,
  climbs: [{ index: 0, km: 87, name: "Salita di Bondone", category: "1" }, { index: 1, km: 123, name: "Cima Zoncolan", category: "1" }],
};
const named = [
  { km: 87, name: "Salita di Bondone", summit: false },
  { km: 123, name: "Cima Zoncolan", summit: false },
  { km: 175, name: "Monte Zoncolaro", summit: true },
];
const parts = routeParts(route, named);

test("rutedelene er wireframets: To første, To sidste, Last 10 km", () => {
  assert.deepEqual(parts.map((p) => p.label), [
    { key: "toClimb", name: "Salita di Bondone" },
    { key: "toClimb", name: "Monte Zoncolaro" },
    { key: "lastTen" },
  ]);
  assert.deepEqual(parts.map((p) => p.from), [null, { at: "kom", kom_index: 0 }, { at: "final_km" }]);
});

test("en flad etape har to dele", () => {
  const flat: StagePlanRoute = { distance_km: 180, profile_type: "flat", climbs: [] };
  assert.deepEqual(routeParts(flat).map((p) => p.label.key), ["toLastTen", "lastTen"]);
});

test("kæden fra rutedelene er gyldig og læses tilbage ens", () => {
  const tasks = ["shelter_leader", "tempo", "tempo"] as const;
  const legs = legsFromParts([...tasks], parts, "helper", route);
  assert.deepEqual(legs, [{ task: "shelter_leader" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }]);
  assert.equal(validateStagePlanLegs(legs, "helper", route), null);
  assert.deepEqual(partTasks(legs, route, parts), [...tasks]);
});

test("en afsluttende opgave gælder resten af ruten", () => {
  assert.deepEqual(setPartTask(["stay_sheltered", "stay_sheltered", "stay_sheltered"], 1, "grupetto"), ["stay_sheltered", "grupetto", "grupetto"]);
});

test("rutedelens valg følger rollen", () => {
  const opts = partTaskOptions(["stay_sheltered", "stay_sheltered", "ride_for_result"], 2, parts, "captain", route);
  assert.ok(opts.includes("attack"));
  assert.ok(!opts.includes("tempo"));
  assert.ok(!partTaskOptions(["stay_sheltered", "stay_sheltered", "stay_sheltered"], 1, parts, "helper", route).includes("breakaway"));
});

test("uden etapeplan er valgene indsats-trin", () => {
  assert.equal(levelOfEffort("grupetto"), "easy");
  assert.equal(levelOfEffort("normal"), "medium");
  assert.equal(levelOfEffort("all_out"), "hard");
  assert.equal(effortForLevel("hard", ["save", "normal", "all_out"]), "all_out");
  assert.equal(effortForLevel("easy", ["grupetto", "save", "normal", "protect", "all_out"]), "save");
});

test("Day load følger planens hårdeste opgave; udbruddet er mindst en hård dag", () => {
  assert.equal(dayLoadOfLegs([{ task: "grupetto" }]), "easy");
  assert.equal(dayLoadOfLegs([{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }]), "light");
  assert.equal(dayLoadOfLegs([{ task: "shelter_leader" }]), "normal");
  assert.equal(dayLoadOfLegs([{ task: "shelter_leader" }, { task: "tempo", from: { at: "final_km" } }]), "hard");
  assert.equal(dayLoadOfLegs([{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }]), "veryHard");
  assert.equal(dayLoadOfLegs([{ task: "breakaway" }, { task: "ride_in", from: { at: "dropped" } }]), "hard");
  assert.equal(dayLoadOfEffort("protect", true), "light");
  assert.equal(dayLoadOfEffort("protect", false), "hard");
});

test("trætheds-skalaen er neutral, rav, rød", () => {
  assert.equal(fatigueTone(20).tone, "neutral");
  assert.equal(fatigueTone(50).tone, "amber");
  assert.equal(fatigueTone(80).tone, "red");
  assert.equal(fatigueTone(null).tone, "neutral");
});

test("dagens linje viser opgaver fra starten til finalen og udelader ordren ved afsætning", () => {
  assert.deepEqual(todayTasks([
    { task: "follow_moves" },
    { task: "ride_in", from: { at: "final_km" } },
    { task: "grupetto", from: { at: "dropped" } },
  ], [], null), [{ key: "follow_moves" }, { key: "ride_in" }]);
  assert.deepEqual(todayTasks([
    { task: "breakaway" },
    { task: "attack", from: { at: "final_km" } },
  ], [], null), [{ key: "breakaway" }, { key: "attackFinale" }]);
  assert.deepEqual(todayTasks([
    { task: "attack" },
    { task: "ride_in", from: { at: "final_km" } },
  ], [{ index: 1, km: 75, name: "Monte Zoncolaro", category: "1" }], null), [{ key: "attackUnspecified" }, { key: "ride_in" }]);
  assert.deepEqual(todayTasks([
    { task: "stay_sheltered" },
    { task: "attack", from: { at: "kom", kom_index: 0 } },
  ], [{ index: 0, km: 25, name: "Col du Verger", category: "2" }, { index: 1, km: 75, name: "Monte Zoncolaro", category: "1" }], null),
  [{ key: "stay_sheltered" }, { key: "attack", climb: "Col du Verger" }]);
  assert.deepEqual(todayTasks([{ task: "shelter_leader" }], [], "Yamada"), [{ key: "shelterLeader", leader: "Yamada" }]);
});

test("låste ryttere beholder deres række, når holdplanen lægges på", () => {
  const current = { riders: [{ rider_id: "a", plan: [{ task: "attack" }] }, { rider_id: "b", plan: null }] };
  const plan = { riders: [{ rider_id: "a", plan: [{ task: "stay_sheltered" }] }, { rider_id: "b", plan: [{ task: "tempo" }] }] };
  assert.deepEqual(withLockedRiders(plan, current, new Set(["a"])).riders, [{ rider_id: "a", plan: [{ task: "attack" }] }, { rider_id: "b", plan: [{ task: "tempo" }] }]);
});

test("Codex P1: en ændring i én rutedel flytter aldrig ordrer i en anden (skift-punkter bevares)", () => {
  // Angreb fra den ANDEN stigning (km 123) ligger inde i delen, der begynder ved den første (km 87).
  const saved = [{ task: "stay_sheltered" as const }, { task: "attack" as const, from: { at: "kom" as const, kom_index: 1 } }];
  const tasks = partTasks(saved, route, parts)!;
  assert.deepEqual(tasks, ["stay_sheltered", "attack", "attack"]);
  const next = setPartTask(tasks, 2, "ride_in");
  const legs = legsFromParts(next, parts, "captain", route, null, saved);
  assert.deepEqual(legs, [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 1 } }, { task: "ride_in", from: { at: "final_km" } }]);
  assert.equal(validateStagePlanLegs(legs, "captain", route), null);
  // Uden ændring er kæden uændret.
  assert.deepEqual(legsFromParts(tasks, parts, "captain", route, null, saved), saved);
});

test("Codex P1: et uændret første led beholder trøjejagten (hunt), når en senere rutedel ændres", () => {
  const huntRoute: StagePlanRoute = { ...route, jersey_hunt_7855: true, sprints: [{ index: 0, km: 60, name: null }] };
  const huntParts = routeParts(huntRoute, named);
  const saved = [{ task: "breakaway" as const, hunt: "hunt_points" as const }];
  assert.equal(validateStagePlanLegs(saved, "hunter", huntRoute), null);
  const tasks = partTasks(saved, huntRoute, huntParts)!;
  const legs = legsFromParts(setPartTask(tasks, 2, "ride_in"), huntParts, "hunter", huntRoute, null, saved);
  assert.deepEqual(legs[0], { task: "breakaway", hunt: "hunt_points" });
  assert.equal(legs[legs.length - 1].task, "ride_in");
  assert.equal(validateStagePlanLegs(legs, "hunter", huntRoute), null);
  // Uden ændring er kæden uændret, også med jagten.
  assert.deepEqual(legsFromParts(tasks, huntParts, "hunter", huntRoute, null, saved), saved);
});

// ── #8828 "Angrib på": en rutedel pr. stigning, kun med kontakten (Fable-dom 28/11) ──────────────

const partsOn = routeParts(route, named, { everyClimb: true });

// Tre stigninger uden topafslutning (Codex P1 på #8835: 180 km, stigninger ved 40, 85 og 140 km).
const three: StagePlanRoute = {
  distance_km: 180, profile_type: "hilly",
  climbs: [
    { index: 0, km: 40, name: "Côte A", category: "3" },
    { index: 1, km: 85, name: null, category: "2" },
    { index: 2, km: 140, name: "Côte C", category: "1" },
  ],
};
const threeNamed = [{ km: 40, name: "Côte A", summit: false }, { km: 85, name: null, summit: false }, { km: 140, name: "Côte C", summit: false }];

test("#8828: slukket er rutedelene præcis som før, også med tre stigninger (ingen option = slukket)", () => {
  assert.deepEqual(routeParts(route, named, { everyClimb: false }), parts);
  assert.deepEqual(routeParts(three, threeNamed).map((p) => p.label), [
    { key: "toClimb", name: "Côte A" },
    { key: "toClimb", name: "Côte C" },
    { key: "lastTen" },
  ]);
  assert.deepEqual(routeParts(three, threeNamed).map((p) => p.from), [null, { at: "kom", kom_index: 0 }, { at: "final_km" }]);
});

test("#8828: tændt er hver stigning en rutedel, også den midterste (K1); topafslutningen efter den sidste", () => {
  assert.deepEqual(partsOn.map((p) => p.label), [
    { key: "toClimb", name: "Salita di Bondone" },
    { key: "toClimb", name: "Cima Zoncolan" },
    { key: "toClimb", name: "Monte Zoncolaro" },
    { key: "lastTen" },
  ]);
  assert.deepEqual(partsOn.map((p) => p.from), [null, { at: "kom", kom_index: 0 }, { at: "kom", kom_index: 1 }, { at: "final_km" }]);
});

test("#8828: tændt vises tre stigninger alle; en stigning uden navn vises med kategori og km", () => {
  const p3 = routeParts(three, threeNamed, { everyClimb: true });
  assert.deepEqual(p3.map((p) => p.label), [
    { key: "toClimb", name: "Côte A" },
    { key: "toClimbUnnamed", category: "2", km: 85 },
    { key: "toClimb", name: "Côte C" },
    { key: "toLastTen" },
    { key: "lastTen" },
  ]);
  // Den midterste stignings top er et skift-punkt, kæden kan gemmes med.
  const legs = legsFromParts(["stay_sheltered", "stay_sheltered", "follow_moves", "follow_moves", "ride_for_result"], p3, "captain", three);
  assert.deepEqual(legs, [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } }, { task: "ride_for_result", from: { at: "final_km" } }]);
  assert.equal(validateStagePlanLegs(legs, "captain", three), null);
});

test("#8828: tændt giver én stigning samme dele som slukket", () => {
  const one: StagePlanRoute = { distance_km: 160, profile_type: "hilly", climbs: [{ index: 0, km: 70, name: "Côte A", category: "3" }] };
  const oneNamed = [{ km: 70, name: "Côte A", summit: false }];
  assert.deepEqual(routeParts(one, oneNamed, { everyClimb: true }), routeParts(one, oneNamed));
});

test("#8828: tændt beholder en ændring i én rutedel ordrer i de andre (skift-punkter bevares)", () => {
  const saved = [{ task: "stay_sheltered" as const }, { task: "attack" as const, from: { at: "kom" as const, kom_index: 1 } }];
  const tasks = partTasks(saved, route, partsOn)!;
  assert.deepEqual(tasks, ["stay_sheltered", "stay_sheltered", "attack", "attack"]);
  const legs = legsFromParts(setPartTask(tasks, 3, "ride_in"), partsOn, "captain", route, null, saved);
  assert.deepEqual(legs, [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 1 } }, { task: "ride_in", from: { at: "final_km" } }]);
  assert.deepEqual(legsFromParts(tasks, partsOn, "captain", route, null, saved), saved);
});

test("Codex P1 (#8835): et valg der ville klippe en senere ordre stille, tilbydes ikke", () => {
  const p3 = routeParts(three, threeNamed, { everyClimb: true });
  // Hjælperen: beskyt lederen, tempo fra Côte A, kør ind på de sidste 10 km.
  const saved = [{ task: "shelter_leader" as const }, { task: "tempo" as const, from: { at: "kom" as const, kom_index: 0 } }, { task: "ride_in" as const, from: { at: "final_km" as const } }];
  assert.equal(validateStagePlanLegs(saved, "helper", three), null);
  const tasks = partTasks(saved, three, p3)!;
  assert.deepEqual(tasks, ["shelter_leader", "tempo", "tempo", "tempo", "ride_in"]);
  // Faren: at give den anden del sin egen opgave kræver et fjerde led; reparationen skærer "kør ind" af.
  const next = setPartTask(tasks, 1, "stay_sheltered");
  const legs = legsFromParts(next, p3, "helper", three, null, saved);
  assert.ok(!legs.some((l) => l.task === "ride_in"));
  assert.equal(keepsEveryPart(legs, next, three, p3), false);
  // Derfor står valget ikke på listen; delens nuværende opgave gør altid.
  const opts = partTaskOptions(tasks, 1, p3, "helper", three, saved);
  assert.ok(!opts.includes("stay_sheltered"));
  assert.ok(opts.includes("tempo"));
});

test("Codex P1 (#8835): hvert tilbudt valg læses tilbage som præcis de ønskede opgaver på alle dele (tændt og slukket)", () => {
  const roles = ["captain", "helper", "hunter", "free_role", "sprint_captain"] as const;
  const plans = [
    [{ task: "shelter_leader" as const }, { task: "tempo" as const, from: { at: "kom" as const, kom_index: 0 } }, { task: "ride_in" as const, from: { at: "final_km" as const } }],
    [{ task: "stay_sheltered" as const }, { task: "attack" as const, from: { at: "kom" as const, kom_index: 1 } }, { task: "ride_for_result" as const, from: { at: "final_km" as const } }],
    [{ task: "stay_sheltered" as const }, { task: "follow_moves" as const, from: { at: "kom" as const, kom_index: 2 } }],
    [{ task: "stay_sheltered" as const }],
  ];
  let checked = 0;
  for (const everyClimb of [false, true]) {
    const ps = routeParts(three, threeNamed, { everyClimb });
    for (const role of roles) {
      for (const saved of plans) {
        if (validateStagePlanLegs(saved, role, three) !== null) continue;
        const tasks = partTasks(saved, three, ps)!;
        tasks.forEach((current, index) => {
          for (const task of partTaskOptions(tasks, index, ps, role, three, saved)) {
            if (task === current) continue;
            const next = setPartTask(tasks, index, task);
            const legs = legsFromParts(next, ps, role, three, null, saved);
            assert.equal(keepsEveryPart(legs, next, three, ps), true, `${everyClimb ? "on" : "off"} ${role} del ${index} -> ${task}`);
            checked += 1;
          }
        });
      }
    }
  }
  assert.ok(checked > 20, `for få valg afprøvet (${checked})`);
});

test("#9032 standalone points hunt is selectable on the stretch with an intermediate sprint", () => {
  const huntRoute: StagePlanRoute = { ...route, jersey_hunt_7855: true, sprints: [{ index: 0, km: 60, name: null }] };
  const huntParts = routeParts(huntRoute, named);
  const tasks = ["stay_sheltered", "tempo", "tempo"] as const;
  assert.ok(partTaskOptions(tasks, 0, huntParts, "helper", huntRoute).includes("hunt_points"));
  assert.ok(!partTaskOptions(tasks, 1, huntParts, "helper", huntRoute).includes("hunt_points"));
  assert.ok(!partTaskOptions(tasks, 0, huntParts, "captain", huntRoute).includes("hunt_points"));
  assert.ok(!partTaskOptions(tasks, 0, huntParts, "helper", huntRoute).includes("hunt_kom"));
});

test("#9032 the two breakaway choices keep the exact saved stretch and the dropped leg", () => {
  const huntRoute: StagePlanRoute = { ...route, jersey_hunt_7855: true, sprints: [{ index: 0, km: 60, name: null }] };
  const huntParts = routeParts(huntRoute, named);
  const saved: StagePlanLeg[] = [{ task: "breakaway" }, { task: "ride_in", from: { at: "dropped" } }];
  const tasks = partTasks(saved, huntRoute, huntParts)!;
  const options = partTaskChoices(tasks, 0, huntParts, "hunter", huntRoute, saved);
  for (const hunt of ["hunt_points", "hunt_kom"] as const) {
    const picked = options.find(({ choice }) => taskChoiceKey(choice) === `breakaway+${hunt}`)!;
    assert.equal(picked.error, null);
    assert.deepEqual(picked.legs, [{ task: "breakaway", hunt }, saved[1]]);
    assert.equal(validateStagePlanLegs(picked.legs, "hunter", huntRoute), null);
    const reloaded = JSON.parse(JSON.stringify(picked.legs));
    assert.deepEqual(partChoices(reloaded, huntRoute, huntParts)?.[0], picked.choice);
    assert.deepEqual(todayTasks(reloaded, huntRoute.climbs, null), [{ key: "breakaway", hunt }]);
  }
  assert.equal(options.find(({ choice }) => choice.task === "hunt_kom")?.error, "stage_plan_hunt_needs_breakaway");
  const noSprint: StagePlanRoute = { ...huntRoute, sprints: [] };
  const noSprintOptions = partTaskChoices(tasks, 0, huntParts, "hunter", noSprint, saved);
  for (const key of ["hunt_points", "breakaway+hunt_points"]) {
    assert.equal(noSprintOptions.find(({ choice }) => taskChoiceKey(choice) === key)?.error, "stage_plan_hunt_no_sprint");
  }
  assert.equal(noSprintOptions.find(({ choice }) => choice.hunt === "hunt_kom")?.error, null);
  const { jersey_hunt_7855: _huntOn, ...huntOff } = huntRoute; // kontakten slukket = feltet mangler
  const off = partTaskChoices(tasks, 0, huntParts, "hunter", huntOff, saved);
  assert.ok(off.every(({ choice }) => !choice.hunt && !choice.task.startsWith("hunt_")));
});

test("#9032 editing another stretch preserves saved hunt and blocked orders preserve hidden legs", () => {
  const huntRoute: StagePlanRoute = { ...three, jersey_hunt_7855: true, sprints: [{ index: 0, km: 35, name: null }] };
  const huntParts = routeParts(huntRoute, threeNamed);
  const saved: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_points" }, { task: "tempo", from: { at: "kom", kom_index: 1 } }];
  const tasks = partTasks(saved, huntRoute, huntParts)!;
  const ending = partTaskChoices(tasks, 2, huntParts, "hunter", huntRoute, saved);
  const free = ending.find(({ choice }) => choice.task === "ride_for_result");
  assert.deepEqual(free?.legs, [saved[0], saved[1], { task: "ride_for_result", from: { at: "final_km" } }]);
  const withDropped: StagePlanLeg[] = [...saved, { task: "ride_in", from: { at: "dropped" } }];
  const endingWithDropped = partTaskChoices(tasks, 2, huntParts, "hunter", huntRoute, withDropped);
  assert.ok(!endingWithDropped.some(({ choice, error }) => choice.task === "ride_for_result" && !error));
  const opening = partTaskChoices(tasks, 0, huntParts, "hunter", huntRoute, saved);
  assert.ok(!opening.some(({ choice, error }) => choice.task === "grupetto" && !error));
  const later = partTaskChoices(tasks, 1, huntParts, "hunter", huntRoute, saved);
  assert.equal(later.find(({ choice }) => choice.task === "hunt_points")?.error, "stage_plan_hunt_no_sprint");
  const captain = partTaskChoices(["stay_sheltered", "stay_sheltered", "stay_sheltered"], 0, huntParts, "captain", huntRoute);
  assert.equal(captain.find(({ choice }) => choice.task === "hunt_points")?.error, "stage_plan_task_not_for_role");
});

test("#9032 changing the final order to points preserves a saved opening", () => {
  const flat: StagePlanRoute = { distance_km: 100, profile_type: "flat", climbs: [], jersey_hunt_7855: true, sprints: [{ index: 0, km: 95, name: null }] };
  const sections = routeParts(flat);
  const saved: StagePlanLeg[] = [{ task: "shelter_leader" }, { task: "tempo", from: { at: "final_km" } }];
  const option = partTaskChoices(partTasks(saved, flat, sections)!, 1, sections, "helper", flat, saved).find(({ choice }) => choice.task === "hunt_points");
  assert.equal(option?.error, null);
  assert.deepEqual(option?.legs, [saved[0], { task: "hunt_points", from: { at: "final_km" } }]);
});

test("#9032 shortcut chips cannot silently remove the conditional order or a hunt", () => {
  const huntRoute: StagePlanRoute = { ...route, jersey_hunt_7855: true, sprints: [{ index: 0, km: 60, name: null }] };
  const huntParts = routeParts(huntRoute, named);
  const conditional: StagePlanLeg = { task: "ride_in", from: { at: "dropped" } };
  const saved: StagePlanLeg[] = [{ task: "shelter_leader" }, conditional];
  const train = legsFromParts(["shelter_leader", "shelter_leader", "sprint_train"], huntParts, "helper", huntRoute, conditional, saved);
  assert.equal(preservesHuntAndDropped(saved, train), false);

  const withHunt: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_kom" }, conditional];
  const removeBreak = legsFromParts(["stay_sheltered", "stay_sheltered", "stay_sheltered"], huntParts, "helper", huntRoute, conditional, withHunt);
  assert.equal(preservesHuntAndDropped(withHunt, removeBreak), false);
  assert.equal(preservesHuntAndDropped(withHunt, [...withHunt]), true);
});

test("#9032 a flat profile without climbs keeps real intermediate sprints and excludes the finish", () => {
  const profile = teamPlanRouteFromProfile({
    profile_type: "flat", distance_km: 120, climbs: null,
    sprints: [{ kind: "intermediate", km: 41 }, { kind: "finish", km: 120 }],
  });
  assert.deepEqual(profile.sprints, [{ index: 0, km: 41, name: null }]);
});
