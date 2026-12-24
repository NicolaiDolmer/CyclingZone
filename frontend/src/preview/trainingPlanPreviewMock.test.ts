// #9173 · Preview: et fast valg bliver stående, som i spillet. Uden det siger I dag "Gemt" og viser det gamle.
import assert from "node:assert/strict";
import { test } from "node:test";
import { trainingPlanMockRoute } from "./trainingPlanPreviewMock.ts";

const seed = () => ({
  effortLevels: true, condition: { r1: {}, r2: {} },
  plans: { r1: { focus: "sprint", intensity: "hard" } } as Record<string, { focus: string; intensity: string }>,
});

test("et fast valg gemmes som på serveren: træningen huskes hen over Hvile, og indsatsen er spillerens", () => {
  const s = seed();
  const rest = trainingPlanMockRoute("POST", "/api/training/r1", { dayType: "rest", session: null }, s);
  assert.deepEqual([rest?.status, rest?.body.plan], [200, { focus: "sprint", intensity: "rest" }]);
  trainingPlanMockRoute("POST", "/api/training/r1", { dayType: "skill", session: "sprint", effort: "easy" }, s);
  assert.deepEqual(s.plans.r1, { focus: "sprint", intensity: "easy" });
  trainingPlanMockRoute("POST", "/api/training/r1", { dayType: "training", session: "endurance" }, s);
  assert.deepEqual(s.plans.r1, { focus: "endurance", intensity: "easy" });
  assert.equal(trainingPlanMockRoute("DELETE", "/api/training/r1", null, s)?.body.plan, null);
  assert.equal(s.plans.r1, undefined);
});

test("holdlinjen gemmer for alle valgte og svarer med alle faste valg", () => {
  const s = seed();
  const all = trainingPlanMockRoute("POST", "/api/training/bulk", { riderIds: ["r1", "r2", "andet-hold"], dayType: "rest", session: null }, s);
  assert.deepEqual(all?.body.applied, 2);
  assert.deepEqual(all?.body.skipped, { notOwned: ["andet-hold"], noSlots: [], hasPlan: [] });
  assert.deepEqual(all?.body.plans, { r1: { focus: "sprint", intensity: "rest" }, r2: { focus: "endurance", intensity: "rest" } });
});

test("andre træningsveje og ukendte ryttere rører den ikke", () => {
  for (const path of ["/api/training/me", "/api/training/train-now", "/api/training/programs/day-overrides", "/api/training/andet-hold"]) {
    assert.equal(trainingPlanMockRoute("POST", path, { dayType: "rest" }, seed()), null, path);
  }
  assert.equal(trainingPlanMockRoute("GET", "/api/training/r1", null, seed()), null);
});
