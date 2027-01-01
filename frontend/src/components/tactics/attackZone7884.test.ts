// #7884 sammen med #7417: et angreb må ikke fjerne en anden opgave i stilhed, og siden må ikke love en opgave, motoren aldrig når til.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planWithAttack7884, planWithRoom7884, type AttackPlace7884 } from "./longAttack7884Model.ts";
import { riddenLegs7417, skippedTasks7417, withAttackZone7884, type WhenRoute } from "./switchPlaces7417.ts";
import type { StagePlanLeg } from "../race/StagePlanModel.ts";

const route = (distance_km: number, tops: number[], switches: [number | "final", number][]): WhenRoute => ({
  distance_km, profile_type: "mountain", climbs: tops.map((km, index) => ({ index, km, name: `Top ${index}`, category: "2" })),
  switch_places_7417: switches.map(([at, km]) => (at === "final" ? { at: "final_km" as const, km } : { at: "kom" as const, kom_index: at, km })),
}) as WhenRoute;
const climb = (kom_index: number, foot_km: number): AttackPlace7884 => ({
  key: `climb:${kom_index}`, kind: "climb", trigger: { at: "climb_start", kom_index }, foot_km,
  label: { key: "climb", name: `Top ${kom_index}`, summit_finish: false }, facts: { foot_km: Math.round(foot_km), climbs_after: 0, summit_finish: false },
});
const kom = (kom_index: number) => ({ at: "kom" as const, kom_index }), FINAL = { at: "final_km" as const };

test("begynder to opgaver, mens angrebet varer, når han aldrig den første: så kan stedet ikke vælges", () => {
  const r = route(197, [129, 189], [[0, 129], ["final", 187], [1, 189]]), place = climb(1, 185.6);
  const legs: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "tempo", from: FINAL }, { task: "ride_in", from: kom(1) }];
  assert.notEqual(planWithAttack7884(legs, place, r), null);
  assert.equal(planWithRoom7884(legs, place, r), null);
  // Én opgave venter, til angrebet er slut, og bliver kørt.
  assert.deepEqual(planWithRoom7884(legs.slice(0, 2), place, r)?.map((l) => l.task), ["stay_sheltered", "attack", "tempo"]);
});

test("en gemt plan med den fejl siger det, og I dag tæller ikke opgaven med", () => {
  const r = withAttackZone7884(route(197, [129, 189], [[0, 129], ["final", 187], [1, 189]]), climb(1, 185.6));
  const saved = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 1 } }, { task: "tempo", from: FINAL }, { task: "ride_in", from: kom(1) }] as unknown as StagePlanLeg[];
  assert.deepEqual(skippedTasks7417(saved, r), ["tempo"]);
  assert.deepEqual(riddenLegs7417(saved, r).map((l) => l.task), ["stay_sheltered", "attack", "ride_in"]);
});

test("en top lige før foden skifter ved foden: opgaven derfra bliver aldrig kørt", () => {
  const r = route(180, [74, 90], [[0, 75], [1, 90], ["final", 170]]);
  assert.equal(planWithRoom7884([{ task: "tempo" }, { task: "ride_for_result", from: kom(0) }], climb(1, 75), r), null);
});

test("en topankomst holder til mål, kun hvis han ikke bliver hentet: opgaven på de sidste 10 km står stadig", () => {
  const r = route(180, [180], [["final", 170]]), place = { ...climb(0, 169), label: { key: "climb" as const, name: "Mål", summit_finish: true } };
  const plan = planWithRoom7884([{ task: "stay_sheltered" }, { task: "tempo", from: FINAL }], place, r) as StagePlanLeg[];
  assert.equal(plan.length, 3);
  assert.deepEqual(skippedTasks7417(plan, withAttackZone7884(r, place)), []);
});

test("ligger en top efter stykkets slutning med på stedet, varer angrebet til toppen, som i motoren", () => {
  const r = route(181, [166, 173], [[0, 166], ["final", 171.4], [1, 173]]);
  const place: AttackPlace7884 = { key: "sector:9", kind: "sector", trigger: { at: "sector_start", sector_index: 9 }, foot_km: 171, climb_indexes: [1], label: { key: "sector", name: null, surface: "gravel" }, facts: { foot_km: 171, climbs_after: 0, summit_finish: false, length_km: 1 } };
  assert.equal(planWithRoom7884([{ task: "shelter_leader" }, { task: "ride_for_result", from: FINAL }, { task: "sprint_train", from: kom(1) }], place, r), null);
});
