// #8828 · "Angrib på" på taktikfanen: planen med et sted bygges i rutens orden, og uden sted er alt som før.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attackFromFoot7884, attackPlaceKey7884, oldAttack7884, orderWithoutAttack7884, planAsLastTask7884, plansWithoutOldAttack7884, planWithAttack7884, planWithoutAttack7884, planWithoutOldAttack7884, stagePlaces7884, withAttackRoute7884,
  type AttackPlace7884,
} from "./longAttack7884Model.ts";
import { todayTasks } from "./tacticsV6cModel.ts";
import { tacticsOrderPayload7864 } from "../../lib/tacticsOrderPayload7864.ts";
import type { StagePlanLeg, StagePlanRoute } from "../race/StagePlanModel.ts";

const ROUTE: StagePlanRoute = {
  distance_km: 175, profile_type: "high_mountain",
  climbs: [{ index: 0, km: 66, name: "A", category: "2" }, { index: 1, km: 128, name: "B", category: "1" }],
} as StagePlanRoute;
const place = (key: string, kind: "climb" | "finale", foot: number, trigger: AttackPlace7884["trigger"]): AttackPlace7884 => ({
  key, kind, trigger, label: kind === "finale" ? { key: "finale", from_km: foot } : { key: "climb", name: key, summit_finish: false },
  facts: { foot_km: foot, climbs_after: 0, summit_finish: false },
});
const B = place("climb:1", "climb", 119, { at: "climb_start", kom_index: 1 });
const C = place("climb:2", "climb", 160, { at: "climb_start", kom_index: 2 });
const FIN = place("finale", "finale", 165, { at: "finale" });
const BASE: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } }, { task: "ride_for_result", from: { at: "final_km" } }];

test("stedet sættes ind ved foden i rutens orden; planen uden sted er samme array", () => {
  assert.deepEqual(planWithAttack7884(BASE, B, ROUTE), [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 1 } }, ...BASE.slice(1)]);
  assert.deepEqual(planWithAttack7884(BASE, C, ROUTE), [...BASE.slice(0, 2), { task: "attack", from: { at: "climb_start", kom_index: 2 } }, BASE[2]]);
  assert.equal(planWithoutAttack7884(BASE), BASE);
  assert.deepEqual(planWithAttack7884(planWithAttack7884(BASE, B, ROUTE) as StagePlanLeg[], null, ROUTE), BASE);
});

test("finalen tager pladsen for de sidste km (samme punkt), og et sted efter sat-leddet lægges før det", () => {
  assert.deepEqual(planWithAttack7884(BASE, FIN, ROUTE), [...BASE.slice(0, 2), { task: "attack", from: { at: "finale" } }]);
  const dropped: StagePlanLeg[] = [{ task: "shelter_leader" }, { task: "ride_in", from: { at: "dropped" } }];
  assert.deepEqual(planWithAttack7884(dropped, B, ROUTE), [{ task: "shelter_leader" }, { task: "attack", from: { at: "climb_start", kom_index: 1 } }, { task: "ride_in", from: { at: "dropped" } }]);
});

test("et sted der ikke passer i kronologien kan ikke vælges", () => {
  const early = place("climb:0", "climb", 0, { at: "climb_start", kom_index: 0 });
  assert.equal(planWithAttack7884(BASE, early, ROUTE), null, "en fod ved km 0 er ikke et punkt");
});

test("nøglen, fingeraftrykket og ordren uden steder", () => {
  const legs = planWithAttack7884(BASE, B, ROUTE)!;
  assert.equal(attackPlaceKey7884(legs), "climb:1");
  assert.equal(attackPlaceKey7884(BASE), null);
  assert.deepEqual(withAttackRoute7884({ rider_id: "r", plan: legs }, "fp"), { rider_id: "r", plan: legs, long_attack_route_7884: "fp" });
  assert.deepEqual(withAttackRoute7884({ rider_id: "r", plan: BASE, long_attack_route_7884: "fp" }, "fp"), { rider_id: "r", plan: BASE });
  const order = { breakaway_stance: "neutral", riders: [{ rider_id: "r", plan: legs, long_attack_route_7884: "fp" }, { rider_id: "s", plan: BASE }] };
  const stripped = orderWithoutAttack7884(order);
  assert.deepEqual(stripped.riders, [{ rider_id: "r", plan: BASE }, { rider_id: "s", plan: BASE }]);
  const plain = { riders: [{ rider_id: "s", plan: BASE }] };
  assert.equal(orderWithoutAttack7884(plain), plain);
});

test("gem sender fingeraftrykket kun med en plan med et sted", () => {
  const legs = planWithAttack7884(BASE, B, ROUTE)!;
  const rider = (plan: unknown, fp?: string) => ({ rider_id: "r", effort: "normal", try_break: false, leadout: false, plan, ...(fp ? { long_attack_route_7884: fp } : {}) });
  const payload = tacticsOrderPayload7864({ breakaway_stance: "neutral", riders: [rider(legs, "fp"), { ...rider(BASE, "fp"), rider_id: "s" }] } as never, true);
  assert.equal((payload.riders[0] as Record<string, unknown>)["long_attack_route_7884"], "fp");
  assert.equal("long_attack_route_7884" in payload.riders[1], false);
});

// Gamle angreb: fra toppen, de sidste 10 km eller hele etapen.
const FROM_TOP: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 1 } }, { task: "ride_in", from: { at: "final_km" } }];

test("et gammelt angreb fra toppen flyttes til foden af samme stigning, og resten af planen er uændret", () => {
  assert.deepEqual(attackFromFoot7884(FROM_TOP, [B, FIN], ROUTE), { legs: [FROM_TOP[0], { task: "attack", from: { at: "climb_start", kom_index: 1 } }, FROM_TOP[2]], place: "climb:1" });
  assert.equal(attackFromFoot7884(BASE, [B, FIN], ROUTE), null, "intet angreb fra en top");
  assert.equal(attackFromFoot7884([{ task: "attack" }], [B], ROUTE), null);
});

test("kan angrebet ikke ligge ved foden, kører han resten af planen uden det", () => {
  const without = { legs: [FROM_TOP[0], FROM_TOP[2]], place: null };
  assert.deepEqual(attackFromFoot7884(FROM_TOP, [C, FIN], ROUTE), without, "stedet findes ikke");
  const early: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 0 } }];
  assert.deepEqual(attackFromFoot7884(early, [place("climb:0", "climb", 0, { at: "climb_start", kom_index: 0 })], ROUTE), { legs: [early[0]], place: null }, "foden ligger ved starten");
  const tight: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, FROM_TOP[1]];
  assert.deepEqual(attackFromFoot7884(tight, [place("climb:1", "climb", 60, { at: "climb_start", kom_index: 1 })], ROUTE), { legs: tight.slice(0, 2), place: null }, "foden ligger før det forrige skift");
});

test("det gamle angreb findes og fjernes; et sted er ikke et gammelt angreb", () => {
  assert.deepEqual(oldAttack7884(FROM_TOP), FROM_TOP[1]);
  assert.equal(oldAttack7884(planWithAttack7884(BASE, B, ROUTE)), null);
  assert.equal(oldAttack7884(null), null);
  assert.deepEqual(planWithoutOldAttack7884(FROM_TOP, "stay_sheltered"), [FROM_TOP[0], FROM_TOP[2]]);
  assert.deepEqual(planWithoutOldAttack7884([{ task: "attack" }, FROM_TOP[2]], "ride_for_result"), [{ task: "ride_for_result" }, FROM_TOP[2]]);
  assert.deepEqual(planWithoutOldAttack7884([{ task: "attack" }, { task: "stay_sheltered", from: { at: "final_km" } }], "stay_sheltered"), [{ task: "stay_sheltered" }], "ens naboer bliver til én");
  assert.equal(planWithoutOldAttack7884(BASE, "stay_sheltered"), BASE);
});

test("et gammelt angreb fra toppen af en bakke, der ligger i et stykke, flyttes til stykket", () => {
  const from = { at: "sector_start", sector_index: 0 } as const;
  const pave: AttackPlace7884 = { ...place("sector:0", "climb", 98, from), kind: "sector", climb_indexes: [0, 1] };
  assert.deepEqual(attackFromFoot7884(FROM_TOP, [pave, FIN], ROUTE), { legs: [FROM_TOP[0], { task: "attack", from }, FROM_TOP[2]], place: "sector:0" });
});

test("begynder stedet præcis ved de sidste 10 km, bliver opgaven dér stående; kun angrebet på de sidste 10 km tager den", () => {
  const same: AttackPlace7884 = { ...place("climb:2", "climb", 0, { at: "climb_start", kom_index: 2 }), foot_km: ROUTE.distance_km - 10 };
  assert.deepEqual(planWithAttack7884(BASE, same, ROUTE), [...BASE.slice(0, 2), { task: "attack", from: same.trigger }, BASE[2]]);
  assert.deepEqual(planWithAttack7884(BASE, FIN, ROUTE), [...BASE.slice(0, 2), { task: "attack", from: FIN.trigger }]);
});

test("stederne for én etape fra serverens svar", () => {
  assert.equal(stagePlaces7884(false, 1), null);
  assert.equal(stagePlaces7884({ 2: { fingerprint: "x", places: [B] } }, 1), null);
  assert.deepEqual(stagePlaces7884({ 2: { fingerprint: "x", places: [B] } }, 2), { fingerprint: "x", places: [B] });
});

test("foden er den nøjagtige: en stigning lige før de sidste 10 km tager ikke deres opgave", () => {
  const near: AttackPlace7884 = { ...place("climb:2", "climb", 165, { at: "climb_start", kom_index: 2 }), foot_km: 164.5 };
  assert.deepEqual(planWithAttack7884(BASE, near, ROUTE), [...BASE.slice(0, 2), { task: "attack", from: near.trigger }, BASE[2]]);
});

test("en udbrudsjæger med sprinttog får et sted, selv om holdplanen åbner med udbruddet", () => {
  const old: StagePlanLeg[] = [{ task: "attack" }, { task: "sprint_train", from: { at: "final_km" } }];
  assert.deepEqual(plansWithoutOldAttack7884(old, [{ task: "breakaway" }]).map((plan) => plan[0].task), ["breakaway", "stay_sheltered"]);
  assert.deepEqual(plansWithoutOldAttack7884(old, [{ task: "attack" }]).map((plan) => plan[0].task), ["stay_sheltered"]);
});

test("et stykke med brosten eller grus er et sted som en stigning: nøgle, orden i planen og dagens linje", () => {
  const from = { at: "sector_start", sector_index: 3 } as const;
  const pave: AttackPlace7884 = { key: "sector:3", kind: "sector", trigger: from, label: { key: "sector", name: "Pavé", surface: "cobbles" }, facts: { foot_km: 140, climbs_after: 0, summit_finish: false, length_km: 2.1, stars: 4 }, foot_km: 139.6 };
  const legs = planWithAttack7884(BASE, pave, ROUTE)!;
  assert.deepEqual(legs, [...BASE.slice(0, 2), { task: "attack", from }, BASE[2]]);
  assert.equal(attackPlaceKey7884(legs), "sector:3");
  assert.equal(oldAttack7884(legs), null, "et sted er ikke et gammelt angreb");
  assert.equal(planAsLastTask7884(BASE, pave, ROUTE), null);
  assert.deepEqual(planWithoutAttack7884(legs), BASE);
  assert.deepEqual(withAttackRoute7884({ rider_id: "r", plan: legs }, "fp"), { rider_id: "r", plan: legs, long_attack_route_7884: "fp" });
  assert.deepEqual(todayTasks(legs as StagePlanLeg[], ROUTE.climbs, null)[2], { key: "attackPlace", place: "sector:3" });
});

test("et angreb på de sidste 10 km vises som opgaven dér; et angreb fra en stigning gør ikke", () => {
  assert.deepEqual(planAsLastTask7884(BASE, FIN, ROUTE), [...BASE.slice(0, 2), { task: "attack", from: { at: "final_km" } }]);
  assert.equal(planAsLastTask7884(BASE, B, ROUTE), null);
  assert.equal(planAsLastTask7884(null, FIN, ROUTE), null);
});

test("begynder den sidste del senere end 10 km før mål, tager angrebet stadig opgaven på de sidste 10 km", () => {
  const route = { profile_type: "mountain", distance_km: 165, climbs: [], sprints: [] } as unknown as StagePlanRoute;
  const place = { key: "finale", kind: "finale", trigger: { at: "finale" }, label: { key: "finale", from_km: 156, to_go_km: 9 }, foot_km: 156, facts: { foot_km: 156, climbs_after: 0, summit_finish: false } } as AttackPlace7884;
  const legs = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }] as StagePlanLeg[];
  assert.deepEqual(planWithAttack7884(legs, place, route), [{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }]);
  assert.deepEqual(planAsLastTask7884(legs, place, route), [{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }]);
});

test("begynder den sidste del tidligere, tager angrebet alle opgaver derfra: både skiftet på toppen og de sidste 10 km", () => {
  const route = { profile_type: "mountain", distance_km: 140, climbs: [{ index: 0, km: 121 }], sprints: [] } as unknown as StagePlanRoute;
  const place = { key: "finale", kind: "finale", trigger: { at: "finale" }, label: { key: "finale", from_km: 121, to_go_km: 19, name: "A" }, foot_km: 121, facts: { foot_km: 121, climbs_after: 0, summit_finish: false } } as AttackPlace7884;
  const legs = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, { task: "ride_for_result", from: { at: "final_km" } }] as StagePlanLeg[];
  assert.deepEqual(planWithAttack7884(legs, place, route), [{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }]);
  const own = { task: "ride_for_result", from: { at: "dropped" } } as unknown as StagePlanLeg;
  assert.deepEqual(planWithAttack7884([...legs, own], place, route), [{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }, own], "opgaven, hvis han bliver sat, bliver stående");
});
