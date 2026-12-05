// #8458: advarslen når kaptajnen eller co-kaptajnen får "Kør roligt i mål".
import test from "node:test";
import assert from "node:assert/strict";
import { rideInWarning, type StagePlanLeg } from "./StagePlanModel.ts";

const rideInLast: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
const rideInWhenDropped: StagePlanLeg[] = [{ task: "breakaway" }, { task: "ride_in", from: { at: "dropped" } }];
const forResult: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];

test("#8458: kaptajn og co-kaptajn med valgt Kør roligt i mål giver advarsel", () => {
  assert.equal(rideInWarning(rideInLast, "captain"), true);
  assert.equal(rideInWarning(rideInLast, "co_captain"), true);
  assert.equal(rideInWarning([{ task: "ride_in" }], "captain"), true);
});

test("#8458: hjælpere, jægere, spurtkaptajn og fri rolle får ingen advarsel", () => {
  for (const role of ["helper", "luxury_helper", "hunter", "sprint_captain", "free_role", null]) {
    assert.equal(rideInWarning(rideInLast, role), false, String(role));
  }
});

test("#8458: den automatiske sidste del, når han er sat, tæller ikke", () => {
  assert.equal(rideInWarning(rideInWhenDropped, "captain"), false);
});

test("#8458: uden Kør roligt i mål eller uden plan ingen advarsel", () => {
  assert.equal(rideInWarning(forResult, "captain"), false);
  assert.equal(rideInWarning(null, "captain"), false);
  assert.equal(rideInWarning([], "co_captain"), false);
});
