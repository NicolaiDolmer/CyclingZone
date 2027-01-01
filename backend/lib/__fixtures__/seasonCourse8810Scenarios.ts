// #8810: faste, syntetiske scenarier for "gradvis aldring slukket = tallene fra før".
// Samme fil køres i merge-basen (før sæsonens forløb fandtes) og i den nye kode; kun hashes
// forlader modulet (hard rule 17). Ingen prod-data, ingen rng. Params er opdigtede testværdier.
//
// Filen må kun importere moduler, der fandtes i merge-basen. Det nye, sæsonens forløb, gives ind
// som `course`: basen kører uden, den nye kode med det forløb, en slukket kontakt giver.
//
// Facit skrives KUN i en separat checkout af merge-basen med denne fil kopieret ind (#7587):
//   node backend/lib/__fixtures__/seasonCourse8810Scenarios.ts <sourceCommit> <out.json>
// Genereres ALDRIG med den nye kode.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { VISIBLE_ABILITIES } from "../abilityDerivation.js";
import { validateDevelopmentXpParams } from "../developmentXp.ts";
import type { DevelopmentXpParams } from "../developmentXp.ts";
import { expectedPotentialCareer } from "../developmentXpExpectedTop.ts";
import { computeTrendPrognosis, priorPotentialFromEstimate } from "../prognosisTrend8604.js";

// Kommatal afrundes før hashen, så Windows og Linux giver samme hash (som developmentXpOffScenarios.js).
const canonical = (_key: string, v: unknown) => (typeof v === "number" && Number.isFinite(v) && !Number.isInteger(v)
  ? Number(v.toPrecision(10)) : v);
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value, canonical)).digest("hex");

const BASE_PARAMS = {
  price: { base: 10, exponent: 2 },
  potentialXp: [{ at: 1, value: 5 }, { at: 3, value: 15 }, { at: 6, value: 45 }],
  ageShare: {
    physical: [{ at: 28, value: 1 }, { at: 32, value: 0.5 }, { at: 36, value: 0.1 }],
    mental: [{ at: 32, value: 1 }, { at: 36, value: 0.5 }, { at: 40, value: 0.2 }],
  },
  offFocusShare: 0.1,
  raceOffFocusShare: 0.2,
  typeShare: { signatur: 1, sekundaer: 0.8, haandvaerk: 0.5, andenRolle: 0.3, svaghed: 0.1 },
};
const AGING = {
  physical: [{ at: 30, value: 0 }, { at: 31, value: 0.1 }, { at: 40, value: 0.15 }],
  mental: [{ at: 33, value: 0 }, { at: 40, value: 0.05 }],
};
// Med talfilens egen aldring (følges ad med prisens top) og med motorens standard uden den.
const PARAM_SETS = [{ ...BASE_PARAMS, price: { ...BASE_PARAMS.price, top: 120 }, aging: AGING }, BASE_PARAMS].map((raw) => {
  const params = validateDevelopmentXpParams(raw);
  if (!params) throw new Error("testværdierne er ugyldige");
  return params as DevelopmentXpParams;
});

const TODAY = "2026-12-20";
const AGES = { under30: [18, 24, 28, 29], from30: [30, 31, 33, 35] };
const TYPES = [["climber", "puncheur"], ["sprinter", null], ["tt", "rouleur"]] as const;
const LEVELS = [45, 62, 74];

const abilitiesAt = (level: number) => Object.fromEntries(
  (VISIBLE_ABILITIES as readonly string[]).map((ability, i) => [ability, level + ((i * 7) % 13) - 6]),
);
// Egne træningsdatoer: hver tredje dag, så både nylige og gamle datoer er med.
const datesAt = (seasonAge: number) => Array.from({ length: 12 }, (_, i) => ({
  date: new Date(Date.parse(`${TODAY}T00:00:00Z`) - (36 - i * 3) * 86_400_000).toISOString().slice(0, 10),
  xp: { climbing: 14 + i, endurance: 9, sprint: 4 + (i % 3) }, teams: ["own"], seasonAge,
}));

/** `course` er tomt i merge-basen og en slukket kontakts forløb i den nye kode. */
export function computeOffDigests8810(course: { seasonProgress?: number; gradualAging?: boolean } = {}) {
  const run = (ages: readonly number[]) => {
    const careers: unknown[] = [];
    const potentials: unknown[] = [];
    const prognoses: unknown[] = [];
    for (const params of PARAM_SETS) for (const age of ages) for (const [primaryType, secondaryType] of TYPES) for (const level of LEVELS) {
      const rider = { id: `r-${primaryType}-${level}`, abilities: abilitiesAt(level), primaryType, secondaryType };
      for (const potentiale of [1, 3.5, 6]) careers.push(expectedPotentialCareer({ ...rider, age, potentiale, ...course }, params));
      for (const above of [0, 4, 9]) {
        potentials.push(priorPotentialFromEstimate({ ...rider, seasonAge: age, ...course }, level + above, params));
      }
      for (const seasonProgress of [0, 0.5, 0.95]) for (const dates of [[], datesAt(age)]) {
        // Prognosens fremdrift fandtes før #8810 og kommer fra løbsdagene; kun `gradualAging` er ny.
        prognoses.push(computeTrendPrognosis({
          rider: { ...rider, potentiale: 3, bars: { climbing: 5 } }, dates, teamId: "own", today: TODAY, seasonAge: age,
          ...course, seasonProgress,
        }, params));
      }
    }
    return { expectedCareer: sha(careers), priorPotentialFromEstimate: sha(potentials), computeTrendPrognosis: sha(prognoses) };
  };
  return { under30: run(AGES.under30), from30: run(AGES.from30) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [sourceCommit, outFile] = process.argv.slice(2);
  if (!/^[0-9a-f]{40}$/.test(sourceCommit ?? "") || !outFile) throw new Error("brug: <sourceCommit> <out.json>");
  const note = "#8810: skrevet af merge-basens kode, før sæsonens forløb fandtes. Kun hashes; genereres aldrig med den nye kode.";
  writeFileSync(outFile, `${JSON.stringify({ sourceCommit, note, digests: computeOffDigests8810() }, null, 2)}\n`);
}
