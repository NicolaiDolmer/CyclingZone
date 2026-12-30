// #7003: frontendens kopi af etapeplanens kontrakt (StagePlanModel.ts) skal give
// samme svar som SSOT'en (stagePlan.ts) over et gitter af roller, ruter og kaeder.
import test from "node:test";
import assert from "node:assert/strict";
import * as backend from "./stagePlan.ts";
import * as frontend from "../../frontend/src/components/race/StagePlanModel.ts";

const ROLES = ["captain", "co_captain", "sprint_captain", "helper", "hunter", "free_role"];
const PROFILES = ["flat", "rolling", "hilly", "medium_mountain", "mountain", "high_mountain", "cobbles", "itt", null];
const CLIMB_SETS = [
  [],
  [{ name: "A", crest_km: 50, category: "2" }],
  [{ name: "A", crest_km: 50, category: "2" }, { name: "B", crest_km: 120, category: "1" }],
  [{ name: "A", crest_km: 40, category: "3" }, { name: "B", crest_km: 90, category: "HC" }, { name: "C", crest_km: 150, category: "1", summit_finish: true }],
  [{ name: "Late", crest_km: 145, category: "4" }, { name: "Early", crest_km: 20, category: "3" }],
];

test("#7003: samme ordforraad, indsats, roller og loft", () => {
  assert.deepEqual([...frontend.STAGE_PLAN_TASKS], [...backend.STAGE_PLAN_TASKS]);
  assert.deepEqual({ ...frontend.TASK_EFFORT }, { ...backend.TASK_EFFORT });
  assert.deepEqual(JSON.parse(JSON.stringify(frontend.TASK_ROLES)), JSON.parse(JSON.stringify(backend.TASK_ROLES)));
  assert.deepEqual([...frontend.TERMINAL_TASKS].sort(), [...backend.TERMINAL_TASKS].sort());
  assert.equal(frontend.STAGE_PLAN_MAX_LEGS, backend.STAGE_PLAN_MAX_LEGS);
  assert.equal(frontend.STAGE_PLAN_FINAL_KM, backend.STAGE_PLAN_FINAL_KM);
});

test("#9895: ender en anden etape end en flad i en massespurt, er det også Sprinterens dag", () => {
  const plan = (finale_type, over = {}) => {
    const raw = { distance_km: 160, profile_type: "rolling", climbs: [], finale_type, ...over.raw };
    const route = backend.stagePlanRouteFromRaw(raw);
    assert.deepEqual(frontend.stagePlanRouteFromRaw(raw), route);
    const args = { role: "captain", route, teamHasSprintCaptain: true, captainBunchSprint: true, ...over.args };
    assert.deepEqual(frontend.suggestStagePlan(args), backend.suggestStagePlan(args));
    return backend.suggestStagePlan(args).map((leg) => leg.task);
  };
  const today = ["stay_sheltered", "ride_for_result"];
  for (const finale of ["flat_sprint", "bunch_sprint"]) {
    assert.deepEqual(plan(finale), ["stay_sheltered"], finale);
    assert.deepEqual(plan(finale, { args: { captainBunchSprint: false } }), today, "uden reglen som i dag");
    assert.deepEqual(plan(finale, { args: { teamHasSprintCaptain: false } }), today, "uden en Sprinter som i dag");
    assert.deepEqual(plan(finale, { args: { role: "co_captain" } }), today);
    // Med stigninger følger han med på den sidste, som i dag. Den opgave er ingen ordre om at spurte.
    assert.deepEqual(plan(finale, { raw: { climbs: CLIMB_SETS[2] } }), ["stay_sheltered", "follow_moves"]);
  }
  for (const finale of ["punch", "reduced_sprint", "uphill_sprint", null, undefined]) assert.deepEqual(plan(finale), today, String(finale));
  // En flad etape, der ender i en spurt opad, er ikke reglens dag.
  for (const finale of ["uphill_sprint", null]) assert.deepEqual(plan(finale, { raw: { profile_type: "flat" } }), today, `flad, ${finale}`);
  assert.deepEqual(plan("flat_sprint", { raw: { profile_type: "flat" } }), ["stay_sheltered"]);
});

test("#7003: samme rute, samme forslag og samme validering over gitteret", () => {
  for (const profile_type of PROFILES) {
    for (const climbs of CLIMB_SETS) {
      const raw = { distance_km: 160, profile_type, climbs, finale_type: profile_type === "flat" ? "flat_sprint" : null };
      const route = backend.stagePlanRouteFromRaw(raw);
      assert.deepEqual(frontend.stagePlanRouteFromRaw(raw), route);
      const triggers = [undefined, ...frontend.allTriggers(route), { at: "kom", kom_index: 99 }, { at: "soon" }];
      for (const role of ROLES) {
        for (const teamHasSprintCaptain of [false, true]) {
          for (const luxuryHelper of [false, true]) { // #5982: luksushjaelperens standardplan
            for (const captainBunchSprint of [false, true]) { // #9895: løbets regel for kaptajnen i massespurten
              const args = { role, route, teamHasSprintCaptain, luxuryHelper, captainBunchSprint };
              const suggested = backend.suggestStagePlan(args);
              assert.deepEqual(frontend.suggestStagePlan(args), suggested, `${role} ${profile_type} ${luxuryHelper} ${captainBunchSprint}`);
              // Kun kaptajnen med en Sprinter på holdet på en flad etape får et andet forslag end i dag.
              if (captainBunchSprint && role === "captain" && teamHasSprintCaptain && profile_type === "flat") assert.deepEqual(suggested, [{ task: "stay_sheltered" }]);
              else assert.deepEqual(suggested, backend.suggestStagePlan({ role, route, teamHasSprintCaptain, luxuryHelper }));
            }
          }
        }
        // Alle to-leds-kaeder: opgave x opgave x skift-punkt.
        for (const a of backend.STAGE_PLAN_TASKS) {
          assert.equal(frontend.validateStagePlanLegs([{ task: a }], role, route), backend.validateStagePlanLegs([{ task: a }], role, route));
          for (const b of backend.STAGE_PLAN_TASKS) {
            for (const from of triggers) {
              const legs = [{ task: a }, from === undefined ? { task: b } : { task: b, from }];
              assert.equal(frontend.validateStagePlanLegs(legs, role, route), backend.validateStagePlanLegs(legs, role, route), JSON.stringify([role, legs]));
            }
          }
        }
      }
    }
  }
});
