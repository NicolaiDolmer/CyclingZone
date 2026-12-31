import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_DISTRIBUTION } from "./archetypeDistribution.js";
import { generateAcademyCandidates } from "./academyGenerator.js";
import { makeRng } from "./fictionalRiderGenerator.js";
import { coreAbilities } from "./bornToType9868.ts";
import { cohortIdPrefix, planJuniorCohort, type CohortSpec, type JuniorRider } from "./juniorCohort9835.ts";
import { foldNameNordic } from "./pcmRiderMatcher.js";
import { bestRoleForAbilities } from "./riderBestRoleCache.js";
import { ageForSeason, seasonReferenceYear } from "./riderSeasonAge.js";
import { deriveBirthAbilities } from "./riderBirthPriors.js";
import { RIDER_TYPES } from "./riderTypes.js";
import { hashStringToSeed } from "./starterSquadAllocator.js";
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
  ({ iso2, federation: `${iso2}X`, weight, traditions: [{ share: 1, names: names(prefix) }] });
const NATIONS = [nation("DK", 5, "un"), nation("FR", 9, "el"), nation("CO", 3, "ar"), nation("FO", 0.4, "oy")];

const secret = (i: number): string => `5b0c9d0e-0000-4000-8000-${String(i).padStart(12, "0")}`;
const plan = (over: Partial<CohortSpec> = {}): JuniorRider[] => planJuniorCohort({
  runId: "proeve", secret: secret(0), seasonNumber: 6, ages: [{ age: 16, count: 60 }, { age: 17, count: 61 }],
  params: PARAMS as unknown as CohortSpec["params"], nations: NATIONS, takenNames: new Set(), avoidNames: new Set(), ...over,
});
const count = <T>(items: readonly T[], key: (item: T) => string | number) => {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
};
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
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

test("hver type har lige mange på hver alder", () => {
  for (const i of [1, 2, 3, 4, 5, 6]) {
    const riders = plan({ secret: secret(i), ages: [{ age: 16, count: 165 }, { age: 17, count: 165 }] });
    for (const type of Object.keys(DEFAULT_DISTRIBUTION)) {
      const ages = count(riders.filter((r) => r.row.archetype_draw.primary === type), (r) => r.row.archetype_draw.birth.age!);
      assert.ok(Math.abs((ages[16] ?? 0) - (ages[17] ?? 0)) <= 2, `${i}: ${type} ${JSON.stringify(ages)}`);
    }
  }
});

// Ejer 23/12: "de skal være rigtigt fordelt i forhold til evner og potentiale".
test("hver type får sin del af både store og små talenter", () => {
  const shares = DEFAULT_DISTRIBUTION as Record<string, number>;
  const all = Object.values(shares).reduce((a, b) => a + b, 0);
  for (const i of [1, 2, 3, 4, 5, 6]) {
    const riders = plan({ secret: secret(i), ages: [{ age: 16, count: 330 }] });
    for (const from of STARS) {
      const top = riders.filter((r) => r.row.potentiale >= from);
      const byType = count(top, (r) => r.row.archetype_draw.primary);
      for (const [type, share] of Object.entries(shares)) {
        assert.ok(Math.abs((byType[type] ?? 0) - (top.length * share) / all) < 2, `${i}: ${type} fra ${from} stjerner`);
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

const fullName = ({ row }: JuniorRider): string => `${row.firstname} ${row.lastname}`;

// Koden er offentlig. Uden nøglen må den ikke kunne bruges til at regne ud, hvem der er et stort talent.
test("med en anden nøgle er intet ved rytterne til at regne ud", () => {
  assert.deepEqual(plan(), plan(), "samme nøgle giver de samme ryttere");
  const guess = plan({ secret: secret(1) });
  const real = plan();
  const ids = new Set(real.map((r) => r.id));
  assert.ok(guess.every((r) => !ids.has(r.id)));
  const known = new Set(real.map((r) => [fullName(r), r.row.nationality_code, r.row.height, r.row.archetype_draw.primary].join()));
  assert.equal(guess.filter((r) => known.has([fullName(r), r.row.nationality_code, r.row.height, r.row.archetype_draw.primary].join())).length, 0);
  for (const short of ["", "5b0c9d0e"]) assert.throws(() => plan({ secret: short }), /nøgle/);
});

// Spillets egne tilfældige tal har 32 bit. Så få kan en computer prøve igennem og genkende kuldet på navnene.
test("kuldet bruger hele nøglen, ikke kun 32 bit af den", () => {
  const seen = new Map<number, string>();
  let twins: string[] | undefined;
  for (let i = 0; !twins; i++) {
    const key = secret(i);
    const short = hashStringToSeed(`proeve:${key}`);
    if (seen.has(short)) twins = [seen.get(short)!, key];
    seen.set(short, key);
  }
  const [a, b] = twins.map((key) => plan({ secret: key }).map(({ row }) => [row.height, row.weight, row.archetype_draw.secondary].join()).sort());
  assert.notDeepEqual(a, b);
});

test("alle id'er i et kuld begynder med kuldets mærke, og et andet navn giver et andet mærke", () => {
  for (const { id } of plan()) assert.equal(id.slice(0, 8), cohortIdPrefix("proeve"));
  assert.notEqual(cohortIdPrefix("proeve"), cohortIdPrefix("en anden"));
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

// Rækkefølgen kan ses i lister uden sortering. Den må ikke røbe, hvem der er et stort talent, og derfor følger
// både rækkerne, landene og navnene id'et, som er tilfældigt i forhold til talentet.
test("rækkefølgen røber ikke potentialet", () => {
  const ids = plan().map((r) => r.id);
  assert.deepEqual(ids, [...ids].sort());
  let place = 0;
  const runs = 40;
  for (let i = 0; i < runs; i++) {
    const riders = plan({ secret: secret(i) });
    const top = riders.flatMap((r, index) => (r.row.potentiale >= 4 ? [index / riders.length] : []));
    place += top.reduce((a, b) => a + b, 0) / top.length / runs;
  }
  assert.ok(Math.abs(place - 0.5) < 0.05, String(place));
});

const WEIGHTS = Object.fromEntries((RIDER_TYPES as readonly { key: string; weights: object }[]).map((t) => [t.key, t.weights]));
/** Evnerne, som spillet selv regner dem ud fra det, der er gemt på rytteren. */
const abilitiesOf = (row: object, age: number): Record<string, number> => {
  const { hidden_potential: _hidden, ...abilities } = deriveBirthAbilities(row, { age, classifierWeightsByType: WEIGHTS }) as unknown as Record<string, number>;
  return abilities;
};
const best = (row: object, age: number) => Math.max(...Object.values(abilitiesOf(row, age)));

// Ejer 24/12: "Rytterne skal typisk være bedst til det, de er født som".
test("alle ryttere er bedst til det, de er født som, uanset type, alder og talent", () => {
  for (const i of [1, 2, 3]) {
    const riders = plan({ secret: secret(i), ages: [{ age: 16, count: 165 }, { age: 17, count: 165 }] });
    for (const type of Object.keys(DEFAULT_DISTRIBUTION)) {
      const core = coreAbilities(type);
      const born = riders.filter((r) => r.row.archetype_draw.primary === type)
        .map(({ id, row }) => ({ row, a: abilitiesOf({ ...row, id }, row.archetype_draw.birth.age!) }));
      for (const { row, a } of born) {
        const who = `${i}: ${type}, ${row.potentiale} stjerner, ${JSON.stringify(a)}`;
        const strongest = Math.max(...core.map((k) => a[k]!));
        assert.ok(a[core[0]!]! >= 2, `1 i den vigtigste evne. ${who}`);
        assert.ok(Object.entries(a).every(([k, v]) => core.includes(k) || v < strongest), `en anden evne er lige så høj. ${who}`);
        assert.equal(bestRoleForAbilities(a, { primaryType: type, secondaryType: row.archetype_draw.secondary }).best_role, type, who);
      }
      const signature = born.filter(({ a }) => Object.entries(a).every(([k, v]) => k === core[0] || v < a[core[0]!]!)).length;
      assert.ok(signature >= Math.floor((born.length * 5) / 6), `${i}: kun ${signature} af ${born.length} ${type} har den vigtigste evne som deres højeste`);
    }
  }
});

test("de tre vigtigste evner er dem, spillet selv vægter højest i ratingen", () => {
  assert.deepEqual(coreAbilities("sprinter"), ["sprint", "acceleration", "positioning"]);
  assert.deepEqual(coreAbilities("climber"), ["climbing", "tempo", "endurance"]);
  for (const { key } of RIDER_TYPES as readonly { key: string }[]) assert.equal(new Set(coreAbilities(key)).size, 3);
});

test("startniveauet er spillets eget, men svinger mindre fra kuld til kuld", () => {
  const spread = (xs: readonly number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));
  const planned: number[] = [];
  const natural: number[] = [];
  for (let i = 0; i < 40; i++) {
    planned.push(mean(plan({ secret: secret(i), ages: [{ age: 16, count: 60 }] }).map((r) => best({ ...r.row, id: r.id }, 16))));
    const drawn = generateAcademyCandidates({
      rng: makeRng(i), referenceYear: seasonReferenceYear(6), existingNames: new Set(), countOverride: 60, ageBand: { min: 16, max: 16 }, potentialP: PARAMS,
    } as never) as unknown as { rider: object; archetypeDraw: object }[];
    natural.push(mean(drawn.map((c, n) => best({ ...c.rider, archetype_draw: c.archetypeDraw, id: `${n}` }, 16))));
  }
  assert.ok(Math.abs(mean(planned) - mean(natural)) < 0.25, `${mean(planned)} mod ${mean(natural)}`);
  assert.ok(spread(planned) < spread(natural), `${spread(planned)} mod ${spread(natural)}`);
});

// Ejer 23/12: rigtigt fordelt på evner og potentiale. #844: og på lande.
test("hverken land, alder eller startniveau følger talentet", () => {
  const riders = plan({ nations: [nation("DK", 1, "un"), nation("FR", 1, "el")], ages: [{ age: 16, count: 165 }, { age: 17, count: 165 }] })
    .sort((a, b) => b.row.base_talent - a.row.base_talent);
  /** Ligger rytteren i den øverste halvdel af de startniveauer, han kunne have fået? Kun fødsler, der passer til typen, tæller. */
  const startsHigh = ({ id, row }: JuniorRider): boolean => {
    const { birth, primary } = row.archetype_draw;
    const core = coreAbilities(primary);
    const others: number[] = [];
    for (let seed = 1000; others.length < 15; seed++) {
      const a = abilitiesOf({ ...row, id, archetype_draw: { ...row.archetype_draw, birth: { ...birth, seed } } }, birth.age!);
      const highest = Math.max(...Object.values(a));
      if (a[core[0]!]! >= 2 && Object.entries(a).every(([k, v]) => core.includes(k) || v < highest)) others.push(highest);
    }
    return best({ ...row, id }, birth.age!) > others.sort((a, b) => a - b)[7]!;
  };
  for (const [what, is] of [
    ["land", (r) => r.row.nationality_code === "DK"], ["alder", (r) => r.row.archetype_draw.birth.age === 16], ["startniveau", startsHigh],
  ] as [string, (r: JuniorRider) => boolean][]) {
    const share = (group: readonly JuniorRider[]) => group.filter(is).length / group.length;
    assert.ok(Math.abs(share(riders.slice(0, 110)) - share(riders.slice(-110))) < 0.2, `${what}: ${share(riders.slice(0, 110))} mod ${share(riders.slice(-110))}`);
  }
});

test("en høj rytter er hverken tungere eller lettere bygget end en lav", () => {
  const riders = plan({ ages: [{ age: 16, count: 330 }] }).sort((a, b) => a.row.height - b.row.height);
  const build = (group: readonly JuniorRider[]) => mean(group.map(({ row }) => row.weight / (row.height / 100) ** 2));
  const [short, tall] = [build(riders.slice(0, 110)), build(riders.slice(-110))];
  assert.ok(Math.abs(short - tall) < 0.5, `${short} mod ${tall}`);
});

test("rytteren er en ledig junior uden hold og kontrakt og født efter spillets regler", () => {
  for (const { id, row } of plan()) {
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual([row.team_id, row.is_academy, row.squad, row.pcm_id, row.generation_tag], [null, false, "junior", null, "s6"]);
    assert.match(row.birthdate, /^\d{4}-06-15$/);
    assert.ok(row.height >= 165 && row.height <= 196);
    const bmi = row.weight / (row.height / 100) ** 2;
    assert.ok(bmi > 18 && bmi < 25, `${row.weight} kg og ${row.height} cm`);
    assert.notEqual(row.archetype_draw.secondary, row.archetype_draw.primary);
    assert.equal(row.archetype_draw.birth.age, ageForSeason(row.birthdate, 6));
    assert.ok(!("contract_length" in row) && !("salary" in row));
  }
});

test("et kuld uden lande eller med en forkert alder bliver afvist", () => {
  assert.throws(() => plan({ nations: [] }), /lande/);
  for (const age of [15, 19]) assert.throws(() => plan({ ages: [{ age, count: 3 }] }), /16-18/);
});
