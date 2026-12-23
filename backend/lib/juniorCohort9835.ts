// #9835: et kuld juniorer uden hold, som managerne kan købe.
//
// Kuldet er for lille til almindelig lodtrækning: 330 ryttere kunne let give én type alle de store
// talenter. Derfor er antallet pr. type, alder og potentiale givet på forhånd (ejer 23/12), og hver
// type får sin del af både store og små talenter. Alt andet følger spillets egne regler for en
// ungdomsrytter: startevner fra ungdomsbåndet, samme krop og samme fødselsdato som akademiets.
//
// Planen er ren og fast: samme kørsel og samme indstillinger giver de samme ryttere, også deres id.
// Land og navn trækkes fra deres egne strømme og kan ikke røre noget sportsligt (#844).

import { createHash } from "node:crypto";

import { ARCHETYPE_TYPES, DEFAULT_DISTRIBUTION, drawSecondaryArchetype } from "./archetypeDistribution.js";
import { gaussian, makeRng } from "./fictionalRiderGenerator.js";
import { academyStarWeights, anchorFor, STAR_STEPS, validatePotentialPParams } from "./potentialP6110.js";
import { drawYouthBirthAbilities, makeBirthRng, makeYouthBirthMarker } from "./riderBirthPriors.js";
import { balancedSequence, quota, shuffled, systematicCounts, type Rng } from "./riderNations/balancedDraw.ts";
import { dealNames } from "./riderNations/nameDealer.ts";
import type { NameTradition } from "./riderNations/nameTradition.ts";
import type { RiderNation } from "./riderNations/riderNations.ts";
import { seasonReferenceYear } from "./riderSeasonAge.js";
import { RIDER_TYPES } from "./riderTypes.js";
import { SQUAD_MAX_AGE } from "./squads.js";
import { deriveTeamSeed } from "./starterSquadAllocator.js";

const SEED = 9835;
/** Fødsler pr. rytter at vælge imellem. Rytteren får den, der ligger på hans plads i rækken. */
const BIRTHS_PER_RIDER = 9;
const GOLDEN_RATIO = 0.6180339887498949;
const CLASSIFIER_WEIGHTS = Object.fromEntries(
  (RIDER_TYPES as readonly { key: string; weights: object }[]).map((type) => [type.key, type.weights]),
);

export type PotentialPParams = ReturnType<typeof validatePotentialPParams>;

export interface CohortSpec {
  /** Kørslens faste navn. Et nyt navn giver nye ryttere. */
  readonly runId: string;
  /** Den aktive sæson, når rytterne bliver oprettet. Alderen regnes i den. */
  readonly seasonNumber: number;
  readonly ages: readonly { readonly age: number; readonly count: number }[];
  /** Den aftalte fordeling af potentiale (privat). */
  readonly params: PotentialPParams;
  readonly nations: readonly RiderNation[];
  /** Navne i spillet og navne på kendte ryttere, foldet med foldNameNordic. */
  readonly takenNames: ReadonlySet<string>;
  readonly avoidNames: ReadonlySet<string>;
}

export interface JuniorRow {
  readonly firstname: string;
  readonly lastname: string;
  readonly nationality_code: string;
  readonly birthdate: string;
  readonly pcm_id: null;
  readonly team_id: null;
  readonly is_academy: false;
  readonly squad: "junior";
  readonly generation_tag: string;
  readonly potentiale: number;
  readonly base_talent: number;
  readonly talent_ceiling: number;
  readonly archetype_draw: {
    readonly primary: string;
    readonly secondary: string;
    readonly birth: { readonly v: number; readonly tier: string; readonly seed: number; readonly age?: number };
  };
  readonly height: number;
  readonly weight: number;
}
export interface JuniorRider { readonly id: string; readonly row: JuniorRow }

function riderId(runId: string, index: number): string {
  const h = createHash("sha256").update(`junior_cohort_9835:${runId}:${index}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

/** Én plads pr. rytter: værdierne gentaget, så `counts[i]` pladser får `values[i]`. */
const repeated = <T>(values: readonly T[], counts: readonly number[]): T[] =>
  values.flatMap((value, i) => Array.from({ length: counts[i]! }, () => value));

export function planJuniorCohort(spec: CohortSpec): JuniorRider[] {
  const { runId, seasonNumber, ages, nations } = spec;
  const params = validatePotentialPParams(spec.params);
  if (nations.length === 0) throw new Error("Der er ingen lande at trække fra");
  if (nations.some((nation) => nation.namesReviewed === null)) throw new Error("Et land, hvis navne ikke er gennemgået, må ikke trækkes");
  if (ages.some(({ age }) => age > SQUAD_MAX_AGE.junior)) throw new Error("Kuldet må kun have ryttere i juniorernes alder");
  const referenceYear = seasonReferenceYear(seasonNumber);
  if (referenceYear === null) throw new Error("Ukendt sæson");
  const n = ages.reduce((sum, { count }) => sum + count, 0);
  const stream = (purpose: string): Rng => makeRng(deriveTeamSeed(SEED, `${runId}:${purpose}`));

  // Pladserne går fra det største talent til det mindste. Typerne deles ud i en rækkefølge, hvor hvert
  // udsnit følger andelene, så hver type får sin del af både toppen og bunden.
  const stars: number[] = repeated(STAR_STEPS, quota(academyStarWeights(params), n)).reverse();
  const typeCounts = quota(ARCHETYPE_TYPES.map((type: string) => (DEFAULT_DISTRIBUTION as Record<string, number>)[type]!), n);
  const types: string[] = balancedSequence(typeCounts, stream("type")).map((i) => ARCHETYPE_TYPES[i]!);

  // Det skjulte potentiale spredes jævnt over trinnets interval.
  const talent: number[] = [];
  for (const step of new Set(stars)) {
    const [low, high] = anchorFor(params, step) as [number, number];
    const places = stars.filter((s) => s === step).length;
    const rng = stream(`potentiale:${step}`);
    const offset = rng();
    const values = Array.from({ length: places }, (_, k) => low + Math.floor(((k + offset) / places) * (high - low + 1)));
    talent.push(...shuffled(values, rng));
  }

  // Aldre og startniveau deles ud type for type, så ingen type får alle de yngste eller de bedst startende.
  const byType = ARCHETYPE_TYPES.flatMap((type: string) => types.flatMap((t, slot) => (t === type ? [slot] : [])));
  const ageOf: number[] = [];
  balancedSequence(ages.map(({ count }) => count), stream("alder")).forEach((a, k) => { ageOf[byType[k]!] = ages[a]!.age; });
  const levelOf: number[] = [];
  const firstLevel = stream("startniveau")();
  byType.forEach((slot, k) => { levelOf[slot] = (firstLevel + k * GOLDEN_RATIO) % 1; });

  const home = drawHomes(nations, n, stream);
  const names = dealNames(home.map(({ names: tradition }, slot) => ({ key: `${runId}:${slot}`, names: tradition })), {
    taken: spec.takenNames, avoid: spec.avoidNames, seed: deriveTeamSeed(SEED, `${runId}:navne`),
  });

  const riders = stars.map((potentiale, slot): JuniorRider => {
    const age = ageOf[slot]!;
    const primary = types[slot]!;
    const rng = stream(`rytter:${slot}`);
    const secondary = drawSecondaryArchetype(rng, primary) as string;
    const seed = birthSeed({ rng, age, potentiale, primary, secondary, level: levelOf[slot]! });
    const height = Math.round(clamp(gaussian(rng, 180, 5), 165, 196));
    const bmi = clamp(gaussian(rng, 21.5, 1), 18.5, 24.5);
    return {
      id: riderId(runId, slot),
      row: {
        ...names[slot]!,
        nationality_code: home[slot]!.iso2,
        birthdate: `${referenceYear - age}-06-15`,
        pcm_id: null, team_id: null, is_academy: false, squad: "junior", generation_tag: `s${seasonNumber}`,
        potentiale, base_talent: talent[slot]!, talent_ceiling: talent[slot]!,
        archetype_draw: { primary, secondary, birth: makeYouthBirthMarker({ seed, age }) },
        height, weight: Math.round(bmi * (height / 100) ** 2),
      },
    };
  });
  // Rækkefølgen i databasen kan ses i lister uden sortering, så den må ikke følge talentet.
  return shuffled(riders, stream("rækkefølge"));
}

/** Land og navnetradition pr. plads. Fordelingen er uafhængig af alt sportsligt. */
function drawHomes(nations: readonly RiderNation[], n: number, stream: (purpose: string) => Rng): { iso2: string; names: NameTradition }[] {
  const rng = stream("land");
  const perNation = systematicCounts(nations.map((nation) => nation.weight), n, rng);
  return shuffled(nations.flatMap((nation, i) => {
    const perTradition = systematicCounts(nation.traditions.map((t) => t.share), perNation[i]!, stream(`navnetradition:${nation.iso2}`));
    return repeated(nation.traditions, perTradition).map((t) => ({ iso2: nation.iso2, names: t.names }));
  }), rng);
}

/**
 * Fødslen, der giver rytteren hans plads i rækken af startniveauer (0 er den svageste af flere mulige, 1 den
 * stærkeste). Pladserne er jævnt fordelt, så kuldet får spillets egen fordeling uden at svinge fra kuld til kuld.
 */
function birthSeed({ rng, age, potentiale, primary, secondary, level }: {
  rng: Rng; age: number; potentiale: number; primary: string; secondary: string; level: number;
}): number {
  const births = Array.from({ length: BIRTHS_PER_RIDER }, () => {
    const seed = Math.floor(rng() * 4294967296) >>> 0;
    const values = Object.values(drawYouthBirthAbilities({
      rng: makeBirthRng(seed), age, potentiale, archetype: primary, secondaryArchetype: secondary, classifierWeightsByType: CLASSIFIER_WEIGHTS,
    }) as Record<string, number>);
    return { seed, best: Math.max(...values), sum: values.reduce((a, b) => a + b, 0) };
  });
  births.sort((a, b) => a.best - b.best || a.sum - b.sum || a.seed - b.seed);
  return births[Math.floor(level * births.length)]!.seed;
}
