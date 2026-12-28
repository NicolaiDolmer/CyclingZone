import assert from "node:assert/strict";
import test from "node:test";

import { ARCHETYPE_TYPES, drawSecondaryArchetype } from "./archetypeDistribution.js";
import { academyBirthSeed, abilitiesAtBirth, coreAbilities, fitsBornType, type Born } from "./bornToType9868.ts";
import { generateAcademyCandidates } from "./academyGenerator.js";
import { bestRoleForAbilities } from "./riderBestRoleCache.js";
import { deriveBirthAbilities, makeBirthRng, YOUTH_BIRTH_BAND } from "./riderBirthPriors.js";
import { RIDER_TYPES } from "./riderTypes.js";

const WEIGHTS = Object.fromEntries((RIDER_TYPES as readonly { key: string; weights: object }[]).map((type) => [type.key, type.weights]));
const CEILING = Math.round(YOUTH_BIRTH_BAND.ceil);

/** Reglen skrevet ud én gang til, uden om koden, der prøves. */
function bestAtBornType(abilities: Record<string, number>, primary: string, secondary: string): boolean {
  const core = coreAbilities(primary);
  const best = Math.max(...Object.values(abilities));
  const highest = Object.keys(abilities).filter((ability) => abilities[ability] === best);
  const ownIsHighest = highest.every((ability) => core.includes(ability)) || (best >= CEILING && core.some((ability) => highest.includes(ability)));
  return abilities[core[0]!]! >= 2 && ownIsHighest
    && bestRoleForAbilities(abilities, { primaryType: primary, secondaryType: secondary }).best_role === primary;
}

const everyBirth = (): (Born & { seed: number })[] => {
  const rng = makeBirthRng(9868);
  return (ARCHETYPE_TYPES as readonly string[]).flatMap((primary) => [16, 18, 21].flatMap((age) => [1, 3, 6].map((potentiale) => ({
    age, potentiale, primary, secondary: drawSecondaryArchetype(rng, primary) as string, seed: Math.floor(rng() * 4294967296) >>> 0,
  }))));
};

test("alle otte typer er bedst til det, de er født som, i alle aldre og med alle potentialer", () => {
  for (const { seed, ...born } of everyBirth()) {
    const abilities = abilitiesAtBirth(academyBirthSeed({ seed, ...born }), born);
    assert.ok(bestAtBornType(abilities, born.primary, born.secondary), `${born.primary}, ${born.age} år, potentiale ${born.potentiale}`);
  }
});

test("samme fødselstal giver altid samme fødsel, og en fødsel, der allerede passer, bliver stående", () => {
  let kept = 0;
  for (const { seed, ...born } of everyBirth()) {
    const chosen = academyBirthSeed({ seed, ...born });
    assert.equal(academyBirthSeed({ seed, ...born }), chosen);
    const signature = makeBirthRng((seed ^ 0x9e3779b9) >>> 0)() >= 1 / 6;
    if (!fitsBornType(abilitiesAtBirth(seed, born), born, signature)) continue;
    assert.equal(chosen, seed);
    kept++;
  }
  assert.ok(kept > 0, "ingen fødsel passede i forvejen, så prøven viser intet");
});

test("et talent, der får en anden fødsel, beholder sit niveau", () => {
  const sum = (abilities: Record<string, number>): number => Object.values(abilities).reduce((a, b) => a + b, 0);
  const rng = makeBirthRng(77);
  let [chosenGap, firstGap, changed] = [0, 0, 0];
  for (const { seed, ...born } of [...everyBirth(), ...everyBirth().map((birth) => ({ ...birth, seed: birth.seed ^ 0x5bd1e995 }))]) {
    const chosen = academyBirthSeed({ seed: seed >>> 0, ...born });
    if (chosen === seed >>> 0) continue;
    let first = 0;
    do first = Math.floor(rng() * 4294967296) >>> 0; while (!fitsBornType(abilitiesAtBirth(first, born), born, true, { ceilingTies: true }));
    const target = sum(abilitiesAtBirth(seed >>> 0, born));
    chosenGap += Math.abs(sum(abilitiesAtBirth(chosen, born)) - target);
    firstGap += Math.abs(sum(abilitiesAtBirth(first, born)) - target);
    changed++;
  }
  assert.ok(changed > 20, "for få talenter fik en anden fødsel til at vise noget");
  assert.ok(chosenGap < firstGap / 2, `afstand ${chosenGap / changed} mod ${firstGap / changed} for en tilfældig fødsel, der passer`);
});

test("akademiets kuld følger reglen, og fødselstallet i databasen giver de samme evner igen", () => {
  for (let seed = 1; seed <= 12; seed++) {
    for (const { archetypeDraw, birthAbilities, rider } of generateAcademyCandidates({ rng: makeBirthRng(seed), referenceYear: 2032, existingNames: new Set() })) {
      const { primary, secondary } = archetypeDraw;
      assert.ok(bestAtBornType(birthAbilities as Record<string, number>, primary, secondary), `${primary} i kuld ${seed}`);
      const age = 2032 - Number(rider.birthdate.slice(0, 4));
      const again = deriveBirthAbilities({ id: "r", ...rider, archetype_draw: archetypeDraw }, { age, classifierWeightsByType: WEIGHTS }) as Record<string, number>;
      for (const [ability, value] of Object.entries(birthAbilities as Record<string, number>)) assert.equal(again[ability], value, ability);
    }
  }
});
