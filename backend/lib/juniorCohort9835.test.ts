import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_DISTRIBUTION } from "./archetypeDistribution.js";
import { generateAcademyCandidates } from "./academyGenerator.js";
import { makeRng } from "./fictionalRiderGenerator.js";
import { planJuniorCohort, type CohortSpec, type JuniorRider } from "./juniorCohort9835.ts";
import { foldNameNordic } from "./pcmRiderMatcher.js";
import { ageForSeason, seasonReferenceYear } from "./riderSeasonAge.js";
import { deriveBirthAbilities } from "./riderBirthPriors.js";
import { RIDER_TYPES } from "./riderTypes.js";
import { quota } from "./riderNations/balancedDraw.ts";
import { tradition } from "./riderNations/nameTradition.ts";
import type { RiderNation } from "./riderNations/riderNations.ts";

// Opdigtede tal: den rigtige fordeling er privat.
const PARAMS = {
  anchors: { 1: [5, 14], 1.5: [15, 22], 2: [23, 30], 2.5: [31, 38], 3: [39, 46], 3.5: [47, 54], 4: [55, 62], 4.5: [63, 69], 5: [70, 75], 5.5: [76, 80], 6: [81, 84] },
  academyDecay: 0.8,
};
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const names = (prefix: string) => tradition(letters.map((l) => `${l}${prefix}o`).join(), letters.map((l) => `${l}${prefix}sen`).join());
const nation = (iso2: string, weight: number, prefix: string): RiderNation =>
  ({ iso2, federation: `${iso2}X`, weight, traditions: [{ share: 1, names: names(prefix) }], namesReviewed: "2026-12-24" });
const NATIONS = [nation("DK", 5, "un"), nation("FR", 9, "el"), nation("CO", 3, "ar"), nation("FO", 0.4, "oy")];

const plan = (over: Partial<CohortSpec> = {}): JuniorRider[] => planJuniorCohort({
  runId: "proeve", seasonNumber: 6, ages: [{ age: 16, count: 60 }, { age: 17, count: 61 }],
  params: PARAMS as unknown as CohortSpec["params"], nations: NATIONS, takenNames: new Set(), avoidNames: new Set(), ...over,
});
const count = <T>(items: readonly T[], key: (item: T) => string | number) => {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
};
const STARS = Object.keys(PARAMS.anchors).map(Number).sort((a, b) => a - b);

test("antallet pr. alder, type og potentiale er givet på forhånd", () => {
  const riders = plan();
  assert.equal(riders.length, 121);
  assert.deepEqual(count(riders, (r) => ageForSeason(r.row.birthdate, 6) as number), { 16: 60, 17: 61 });
  const types = Object.keys(DEFAULT_DISTRIBUTION);
  const typeCounts = quota(types.map((t) => (DEFAULT_DISTRIBUTION as Record<string, number>)[t]!), 121);
  assert.deepEqual(count(riders, (r) => r.row.archetype_draw.primary), Object.fromEntries(types.map((t, i) => [t, typeCounts[i]])));
  const starCounts = quota(STARS.map((_, k) => PARAMS.academyDecay ** k), 121);
  assert.deepEqual(count(riders, (r) => r.row.potentiale), Object.fromEntries(STARS.map((s, i) => [s, starCounts[i]]).filter(([, n]) => n)));
});

// Ejer 23/12: "de skal være rigtigt fordelt i forhold til evner og potentiale".
test("hver type får sin del af både store og små talenter", () => {
  const shares = DEFAULT_DISTRIBUTION as Record<string, number>;
  const all = Object.values(shares).reduce((a, b) => a + b, 0);
  for (const runId of ["a", "b", "c", "d", "e", "f"]) {
    const riders = plan({ runId, ages: [{ age: 16, count: 330 }] });
    for (const from of STARS) {
      const top = riders.filter((r) => r.row.potentiale >= from);
      const byType = count(top, (r) => r.row.archetype_draw.primary);
      for (const [type, share] of Object.entries(shares)) {
        assert.ok(Math.abs((byType[type] ?? 0) - (top.length * share) / all) < 2, `${runId}: ${type} fra ${from} stjerner`);
      }
    }
  }
});

test("det skjulte potentiale hører til stjernerne og er spredt over hele trinnet", () => {
  const riders = plan({ ages: [{ age: 16, count: 330 }] });
  for (const { row } of riders) {
    const [low, high] = (PARAMS.anchors as unknown as Record<string, [number, number]>)[String(row.potentiale)]!;
    assert.ok(row.base_talent >= low && row.base_talent <= high);
    assert.equal(row.talent_ceiling, row.base_talent);
  }
  const oneStar = riders.filter((r) => r.row.potentiale === 1).map((r) => r.row.base_talent);
  assert.equal(new Set(oneStar).size, 10, "alle værdier i trinnet er med");
});

const sporting = ({ id, row }: JuniorRider) =>
  [id, row.birthdate, row.archetype_draw, row.potentiale, row.base_talent, row.height, row.weight];

// #844: nationalitet må hverken påvirke evner, ryttertype eller potentiale.
test("land og navn rører intet sportsligt", () => {
  const other = [nation("IT", 1, "in"), nation("JP", 8, "ko")];
  assert.deepEqual(plan().map(sporting), plan({ nations: other }).map(sporting));
});

test("samme kørsel giver de samme ryttere, og en ny kørsel giver andre", () => {
  assert.deepEqual(plan(), plan());
  const ids = new Set(plan().map((r) => r.id));
  assert.ok(plan({ runId: "en anden" }).every((r) => !ids.has(r.id)));
});

// #9659
test("et optaget navn ændrer kun den ene rytters navn", () => {
  const before = plan();
  const hit = before[7]!;
  const after = plan({ takenNames: new Set([foldNameNordic(`${hit.row.firstname} ${hit.row.lastname}`)]) });
  assert.deepEqual(after.filter((_, i) => i !== 7), before.filter((_, i) => i !== 7));
  assert.notEqual(`${after[7]!.row.firstname} ${after[7]!.row.lastname}`, `${hit.row.firstname} ${hit.row.lastname}`);
  assert.deepEqual(sporting(after[7]!), sporting(hit));
});

// Rækkefølgen kan ses i lister uden sortering. Den må ikke røbe, hvem der er et stort talent.
test("rækkefølgen røber ikke potentialet", () => {
  let place = 0;
  const runs = 40;
  for (let i = 0; i < runs; i++) {
    const riders = plan({ runId: `r${i}` });
    const top = riders.flatMap((r, index) => (r.row.potentiale >= 4 ? [index / riders.length] : []));
    place += top.reduce((a, b) => a + b, 0) / top.length / runs;
  }
  assert.ok(Math.abs(place - 0.5) < 0.05, String(place));
});

const WEIGHTS = Object.fromEntries((RIDER_TYPES as readonly { key: string; weights: object }[]).map((t) => [t.key, t.weights]));
const best = (row: object, age: number) => {
  const abilities = deriveBirthAbilities(row, { age, classifierWeightsByType: WEIGHTS }) as unknown as Record<string, number>;
  return Math.max(...Object.entries(abilities).filter(([k]) => k !== "hidden_potential").map(([, v]) => v));
};

test("startniveauet er spillets eget, men svinger mindre fra kuld til kuld", () => {
  const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const spread = (xs: readonly number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));
  const planned: number[] = [];
  const natural: number[] = [];
  for (let i = 0; i < 40; i++) {
    planned.push(mean(plan({ runId: `n${i}`, ages: [{ age: 16, count: 60 }] }).map((r) => best({ ...r.row, id: r.id }, 16))));
    const drawn = generateAcademyCandidates({
      rng: makeRng(i), referenceYear: seasonReferenceYear(6), existingNames: new Set(), countOverride: 60, ageBand: { min: 16, max: 16 }, potentialP: PARAMS,
    } as never) as unknown as { rider: object; archetypeDraw: object }[];
    natural.push(mean(drawn.map((c, n) => best({ ...c.rider, archetype_draw: c.archetypeDraw, id: `${n}` }, 16))));
  }
  assert.ok(Math.abs(mean(planned) - mean(natural)) < 0.25, `${mean(planned)} mod ${mean(natural)}`);
  assert.ok(spread(planned) < spread(natural), `${spread(planned)} mod ${spread(natural)}`);
});

test("rytteren er en ledig junior uden hold og kontrakt og født efter spillets regler", () => {
  for (const { id, row } of plan()) {
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual([row.team_id, row.is_academy, row.squad, row.pcm_id, row.generation_tag], [null, false, "junior", null, "s6"]);
    assert.match(row.birthdate, /^\d{4}-06-15$/);
    assert.ok(row.height >= 165 && row.height <= 196);
    assert.notEqual(row.archetype_draw.secondary, row.archetype_draw.primary);
    assert.equal(row.archetype_draw.birth.age, ageForSeason(row.birthdate, 6));
    assert.ok(!("contract_length" in row) && !("salary" in row));
  }
});

test("et kuld uden gennemgåede lande eller for gamle ryttere bliver afvist", () => {
  assert.throws(() => plan({ nations: [] }), /lande/);
  assert.throws(() => plan({ nations: [{ ...NATIONS[0]!, namesReviewed: null }] }), /gennemgået/);
  assert.throws(() => plan({ ages: [{ age: 19, count: 3 }] }), /junior/);
});
