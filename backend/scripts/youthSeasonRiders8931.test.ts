// #8931: hvilke nye ryttere computerholdene får. Kun regler, ingen spillertal.
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_VALUATION_MODEL_ID, loadValuationModelById } from "../lib/riderValuationModelSelect.js";
import { aiValueCapForTier } from "../lib/starterSquadAllocator.js";
import { ageForSeason } from "../lib/riderSeasonAge.js";
import { NEW_RIDER_AGES, planYouthSeasonRiders } from "./youthSeasonRiders8931.ts";

const MODEL = loadValuationModelById(DEFAULT_VALUATION_MODEL_ID);
const T = ["a", "b", "c"].map((x) => `${x}0000000-0000-4000-8000-000000000001`);
const AGES = [18, 19, 20, 21, 22];
const plan = (over = {}) => planYouthSeasonRiders({
  runId: "run-1", needed: [{ teamId: T[0], squad: "junior", count: 2 }, { teamId: T[1], squad: "junior", count: 1 }, { teamId: T[2], squad: "junior", count: 3 }],
  tierByTeam: new Map(T.map((id, i) => [id, i + 2])), targetSeason: 7, existingNames: new Set<string>(),
  levelsByAge: new Map(AGES.map((a) => [a, [10, 12, 14, 16]])), ceilingByAge: new Map(AGES.map((a) => [a, 40])), valuationModel: MODEL, productionValuationModel: MODEL, ...over,
});

test("hvert hold får præcis det antal, det mangler, og ingen ledige tages fra markedet", () => {
  assert.deepEqual(plan().create.map((c) => c.teamId), [T[0], T[0], T[1], T[2], T[2], T[2]]);
  assert.deepEqual(Object.keys(plan()), ["create"]);
});

test("nye ryttere er juniorer på aldersloftet, har kontrakt og holder sig under værdiloftet", () => {
  for (const c of plan().create) {
    assert.equal(ageForSeason(c.payload.birthdate as string, 7), 18);
    assert.equal(c.payload.squad, "junior");
    assert.equal(c.payload.is_academy, true);
    assert.equal(c.payload.generation_tag, "s7");
    assert.ok(c.contractLength >= 1 && c.contractEndSeason >= 7);
    const cap = aiValueCapForTier(T.indexOf(c.teamId) + 2);
    if (cap != null) assert.ok((c.expected.base_value ?? 0) <= cap);
  }
});

test("U23-ryttere er 19-22 år og skrives på U23-truppen, og samme hold kan få til begge trupper", () => {
  assert.deepEqual(NEW_RIDER_AGES, { junior: { min: 18, max: 18 }, u23: { min: 19, max: 22 } });
  const { create } = plan({ needed: [{ teamId: T[0], squad: "junior", count: 6 }, { teamId: T[0], squad: "u23", count: 40 }] });
  const ages = create.filter((c) => c.squad === "u23").map((c) => ageForSeason(c.payload.birthdate as string, 7) as number);
  assert.equal(ages.length, 40);
  assert.ok(ages.every((a) => a >= 19 && a <= 22) && new Set(ages).size > 1, `${ages}`);
  assert.ok(create.every((c) => c.payload.squad === c.squad && c.payload.is_academy === true));
  assert.equal(new Set(create.map((c) => c.id)).size, 46, "samme hold og plads i to trupper er to forskellige ryttere");
});

test("ingen ny kontrakt løber længere end næste sæson, og længden passer med slutsæsonen", () => {
  const { create } = plan({ needed: [{ teamId: T[0], squad: "u23", count: 40 }] });
  assert.deepEqual([...new Set(create.map((c) => c.contractEndSeason))], [8]);
  assert.ok(create.every((c) => c.contractLength === 2));
});

test("mangler der managerryttere på en alder at måle mod, stopper planen", () => {
  assert.throws(() => plan({ ceilingByAge: new Map([[19, 40]]) }), /Ingen managerryttere på 18 år/);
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
