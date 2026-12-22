// #8931: hvilke juniorer computerholdene får. Kun regler, ingen spillertal.
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_VALUATION_MODEL_ID, loadValuationModelById } from "../lib/riderValuationModelSelect.js";
import { aiValueCapForTier } from "../lib/starterSquadAllocator.js";
import { planYouthSeasonRiders } from "./youthSeasonRiders8931.ts";

const MODEL = loadValuationModelById(DEFAULT_VALUATION_MODEL_ID);
const T = ["a", "b", "c"].map((x) => `${x}0000000-0000-4000-8000-000000000001`);
const plan = (over = {}) => planYouthSeasonRiders({
  runId: "run-1", needed: [{ teamId: T[0], count: 2 }, { teamId: T[1], count: 1 }, { teamId: T[2], count: 3 }], freeRiderIds: ["f1", "f2", "f3"],
  tierByTeam: new Map(T.map((id, i) => [id, i + 2])), targetSeason: 7, existingNames: new Set<string>(),
  levels: [10, 12, 14, 16], levelCeiling: 40, valuationModel: MODEL, productionValuationModel: MODEL, ...over,
});

test("ledige ryttere deles rundt én ad gangen, og kun resten bliver nye", () => {
  const p = plan();
  assert.deepEqual(p.assign, [{ riderId: "f1", teamId: T[0] }, { riderId: "f2", teamId: T[1] }, { riderId: "f3", teamId: T[2] }]);
  assert.deepEqual(p.create.map((c) => c.teamId), [T[0], T[2], T[2]]);
  const enough = plan({ freeRiderIds: ["1", "2", "3", "4", "5", "6", "7"] });
  assert.equal(enough.create.length, 0);
  assert.equal(enough.assign.length, 6, "ingen får flere, end holdet mangler");
});

test("nye ryttere er juniorer på aldersloftet, har kontrakt og holder sig under værdiloftet", () => {
  for (const c of plan({ freeRiderIds: [] }).create) {
    assert.equal(new Date(c.payload.birthdate as string).getUTCFullYear(), new Date(plan({ freeRiderIds: [] }).create[0].payload.birthdate as string).getUTCFullYear());
    assert.equal(c.payload.squad, "junior");
    assert.equal(c.payload.is_academy, true);
    assert.equal(c.payload.generation_tag, "s7");
    assert.ok(c.contractLength >= 1 && c.contractEndSeason >= 7);
    const cap = aiValueCapForTier(T.indexOf(c.teamId) + 2);
    if (cap != null) assert.ok((c.expected.base_value ?? 0) <= cap);
  }
});

test("samme kørsel giver samme ryttere, en ny kørsel giver andre", () => {
  assert.deepEqual(plan(), plan());
  const first = plan(), second = plan({ runId: "run-2" });
  assert.equal(new Set([...first.create, ...second.create].map((c) => c.id)).size, first.create.length + second.create.length);
  assert.notDeepEqual(first.create.map((c) => c.payload.archetype_draw), second.create.map((c) => c.payload.archetype_draw));
  for (const c of first.create) assert.match(c.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("et computerhold uden seniordivision stopper planen", () => {
  assert.throws(() => plan({ tierByTeam: new Map() }), /uden seniordivision/);
});
