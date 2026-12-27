import test from "node:test";
import assert from "node:assert/strict";
import { captainLosingRole } from "./captainChange.ts";
import { applyRoleForRest } from "../../lib/stageRoleMatrixLogic.js";
import { buildTeamPlan, teamPlanDropsSprinter, teamPlanWithRider, type TeamPlanRider } from "./tacticsReady7864.ts";

const cell = (race_role: string) => ({ race_role, effort: "normal" });
const day = () => ({ a: cell("captain"), b: cell("helper"), c: cell("sprint_captain") });
const matrix = { 2: day(), 3: day(), 4: day() };
const base = { matrix, activeStage: 2, editableStages: [2, 3, 4] };

test("kaptajnen får en anden rolle: der spørges om ham", () => {
  for (const role of ["helper", "sprint_captain", "co_captain", "free_role"]) assert.equal(captainLosingRole({ ...base, riderId: "a", role }), "a");
});
test("en anden gøres til kaptajn: der spørges om den gamle kaptajn", () => {
  assert.equal(captainLosingRole({ ...base, riderId: "b", role: "captain" }), "a");
});
test("ingen mister rollen: intet spørgsmål", () => {
  assert.equal(captainLosingRole({ ...base, riderId: "a", role: "captain" }), null);
  assert.equal(captainLosingRole({ ...base, riderId: "b", role: "sprint_captain" }), null);
});
test("sidste etape og endagsløb: intet spørgsmål", () => {
  assert.equal(captainLosingRole({ ...base, activeStage: 4, riderId: "a", role: "helper" }), null);
  assert.equal(captainLosingRole({ matrix: { 1: day() }, activeStage: 1, editableStages: [1], riderId: "a", role: "helper" }), null);
});
test("kaptajnen er kun Sprinter på den åbne etape: et nyt skift spørger stadig, for han er kaptajn på de næste", () => {
  const m = applyRoleForRest({ matrix, riderId: "a", role: "sprint_captain", stages: [2] });
  assert.equal(captainLosingRole({ ...base, matrix: m, riderId: "a", role: "helper" }), "a");
});
test("en udgået kaptajn: intet spørgsmål", () => {
  assert.equal(captainLosingRole({ ...base, riderId: "b", role: "captain", activeRiderIds: new Set(["b", "c"]) }), null);
});

const riders: TeamPlanRider[] = [
  { rider_id: "a", name: "Aa", role: "captain", baseRole: "captain", routeMatch: 80 },
  { rider_id: "b", name: "Bb", role: "helper", baseRole: "helper", routeMatch: 79 },
  { rider_id: "c", name: "Cc", role: "helper", baseRole: "helper", routeMatch: 78 },
];
const route = { distance_km: 170, profile_type: "flat", climbs: [], sprints: [] } as never;

test("Spurt uden sprinter: planen findes først, når en rytter vælges, og kun han skifter rolle", () => {
  const input = { riders, route, order: { riders: [] } };
  assert.equal(buildTeamPlan("sprint", input), null);
  const plan = teamPlanWithRider("sprint", "a", input);
  assert.equal(plan?.target?.rider_id, "a");
  assert.deepEqual(plan?.roleChanges, [{ riderId: "a", role: "sprint_captain" }]);
});
test("Klassementet uden kaptajn: den valgte bliver kaptajn", () => {
  const none = riders.map((r) => ({ ...r, role: r.rider_id === "b" ? "sprint_captain" : "helper", baseRole: "helper" }));
  const input = { riders: none, route, order: { riders: [] } };
  assert.equal(buildTeamPlan("gc", input), null);
  const plan = teamPlanWithRider("gc", "c", input);
  assert.equal(plan?.target?.rider_id, "c");
  assert.ok(plan?.roleChanges.some((x) => x.riderId === "c" && x.role === "captain"));
});
test("Klassementet uden kaptajn: kortet ved, om et valg tager rollen fra holdets sprinter", () => {
  const order = { riders: [] };
  const withSprinter = riders.map((r) => ({ ...r, role: r.rider_id === "b" ? "sprint_captain" : "helper", baseRole: "helper" }));
  assert.equal(teamPlanDropsSprinter(teamPlanWithRider("gc", "c", { riders: withSprinter, route, order })!), true);
  assert.equal(teamPlanDropsSprinter(teamPlanWithRider("gc", "b", { riders: withSprinter, route, order })!), false); // sprinteren selv
  const helpers = riders.map((r) => ({ ...r, role: "helper", baseRole: "helper" }));
  assert.equal(teamPlanDropsSprinter(teamPlanWithRider("gc", "c", { riders: helpers, route, order })!), false);
});
test("mangler ruten, hjælper det ikke at vælge en rytter", () => {
  const noRoute = { distance_km: null, profile_type: null, climbs: [], sprints: [] } as never;
  assert.equal(teamPlanWithRider("gc", "a", { riders, route: noRoute, order: { riders: [] } }), null);
});
test("holdets eneste kaptajn kan ikke blive sprinter, når der er en delt kaptajn: det afviser serveren", () => {
  const shared = riders.map((r) => r.rider_id === "b" ? { ...r, role: "co_captain", baseRole: "co_captain" } : r);
  const input = { riders: shared, route, order: { riders: [] } };
  assert.equal(teamPlanWithRider("sprint", "a", input), null);
  for (const id of ["b", "c"]) assert.equal(teamPlanWithRider("sprint", id, input)?.target?.rider_id, id);
});
test("kaptajnen vælges til Spurt, og spilleren skifter kort: han bliver kaptajn igen", () => {
  const input = { riders, route, order: { riders: [] } };
  const sprint = teamPlanWithRider("sprint", "a", input)!;
  const now = riders.map((r) => r.rider_id === "a" ? { ...r, role: "sprint_captain" } : r);
  assert.deepEqual(buildTeamPlan("save", { ...input, riders: now, sourceRoles: sprint.sourceRoles })?.roleChanges, [{ riderId: "a", role: "captain" }]);
  assert.equal(teamPlanWithRider("sprint", "a", { ...input, riders: now, sourceRoles: sprint.sourceRoles })?.target?.rider_id, "a");
});
test("er kaptajnen udgået, kan alle andre stadig vælges til Spurt, selv om der er en delt kaptajn", () => {
  const input = { riders: riders.map((r) => r.rider_id === "a" ? { ...r, abandoned: true } : r.rider_id === "b" ? { ...r, role: "co_captain", baseRole: "co_captain" } : r), route, order: { riders: [] } };
  for (const id of ["b", "c"]) assert.equal(teamPlanWithRider("sprint", id, input)?.target?.rider_id, id);
});
