// #9835: et kuld juniorer uden hold, som managerne kan købe.
//
// Kuldet er for lille til almindelig lodtrækning: 330 ryttere kunne let give én type alle de store
// talenter. Derfor er antallet pr. type, alder og potentiale givet på forhånd (ejer 23/12), og hver
// type får sin del af både store og små talenter. Alt andet følger spillets egne regler for en
// ungdomsrytter: startevner fra ungdomsbåndet, samme krop og samme fødselsdato som akademiets.
//
// Rytterne skal være bedst til det, de er født som (ejer 24/12). En svag 16-årig starter under skalaens bund, så
// alle evner kan ende på 1, også typens egen. Derfor bruges kun en fødsel, der passer til typen (typicalBirthSeed).
//
// Planen er ren og fast: samme nøgle og samme indstillinger giver de samme ryttere, også deres id. Nøglen er
// hemmelig, for koden er offentlig: uden den kunne en spiller køre planen og se, hvem de største talenter er.
// Land og navn trækkes fra deres egne strømme og kan ikke røre noget sportsligt (#844).

import { createHash } from "node:crypto";

import { ARCHETYPE_TYPES, DEFAULT_DISTRIBUTION, drawSecondaryArchetype } from "./archetypeDistribution.js";
import { gaussian } from "./fictionalRiderGenerator.js";
import { academyStarWeights, anchorFor, STAR_STEPS, validatePotentialPParams } from "./potentialP6110.js";
import { bestRoleForAbilities } from "./riderBestRoleCache.js";
import { drawYouthBirthAbilities, makeBirthRng, makeYouthBirthMarker } from "./riderBirthPriors.js";
import { balancedSequence, quota, shuffled, systematicCounts, type Rng } from "./riderNations/balancedDraw.ts";
import { dealNames } from "./riderNations/nameDealer.ts";
import type { NameTradition } from "./riderNations/nameTradition.ts";
import type { RiderNation } from "./riderNations/riderNations.ts";
import { seasonReferenceYear } from "./riderSeasonAge.js";
import { RIDER_TYPES } from "./riderTypes.js";
import { SQUAD_MAX_AGE } from "./squads.js";
import { DISPLAY_RECIPES, roleOutputRaw } from "./weights/displayRecipes.js";

const YOUNGEST = 16;
/** Fødsler pr. rytter at vælge imellem. Rytteren får den, der ligger på hans plads i rækken. */
const BIRTHS_PER_RIDER = 9;
/** Så mange fødsler prøves der, før den, der ligger tættest på rytterens startniveau, bliver valgt. */
const BIRTHS_TRIED = 3_000;
/** Er en fødsel så tæt på (i ratingpoint), stopper søgningen. */
const CLOSE_ENOUGH = 0.75;
const MAX_BIRTHS = 50_000;
/** Hos én ud af så mange må typens anden eller tredje evne være den højeste. */
const ONE_IN_OTHER_CORE = 6;
const GOLDEN_RATIO = 0.6180339887498949;
const CLASSIFIER_WEIGHTS = Object.fromEntries(
  (RIDER_TYPES as readonly { key: string; weights: object }[]).map((type) => [type.key, type.weights]),
);

export type PotentialPParams = ReturnType<typeof validatePotentialPParams>;

export interface CohortSpec {
  /** Kuldets navn, fx datoen. Et navn kan kun bruges én gang (se cohortIdPrefix). */
  readonly runId: string;
  /** Et tilfældigt uuid, som ingen steder bliver gemt eller vist. */
  readonly secret: string;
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

const digest = (text: string): string => createHash("sha256").update(`junior_cohort_9835:${text}`).digest("hex");

/** Kuldets mærke: de første otte tegn i alle dets id'er, så et andet kuld med samme navn kan ses i databasen. */
export const cohortIdPrefix = (runId: string): string => digest(runId).slice(0, 8);

function riderId({ runId, secret }: CohortSpec, slot: number): string {
  const h = digest(`${runId}:${secret}:${slot}`);
  return `${cohortIdPrefix(runId)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Tilfældige tal, der kun kan regnes ud med hele nøglen. Spillets egen makeRng har 32 bit, og så få kan en
 * computer prøve igennem.
 */
const keyedStreams = (key: string) => (purpose: string): Rng => {
  let drawn = 0;
  return () => createHash("sha256").update(`${key}:${purpose}:${drawn++}`).digest().readUIntBE(0, 6) / 2 ** 48;
};

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

/** Én plads pr. rytter: værdierne gentaget, så `counts[i]` pladser får `values[i]`. */
const repeated = <T>(values: readonly T[], counts: readonly number[]): T[] =>
  values.flatMap((value, i) => Array.from({ length: counts[i]! }, () => value));

export function planJuniorCohort(spec: CohortSpec): JuniorRider[] {
  const { runId, secret, seasonNumber, ages, nations } = spec;
  const params = validatePotentialPParams(spec.params);
  if (nations.length === 0) throw new Error("Der er ingen lande at trække fra");
  if (!/^[0-9a-f-]{36}$/.test(secret)) throw new Error("Kuldet skal have en tilfældig nøgle");
  if (ages.some(({ age }) => age < YOUNGEST || age > SQUAD_MAX_AGE.junior)) throw new Error(`Rytterne skal være ${YOUNGEST}-${SQUAD_MAX_AGE.junior} år`);
  const referenceYear = seasonReferenceYear(seasonNumber);
  if (referenceYear === null) throw new Error("Ukendt sæson");
  const n = ages.reduce((sum, { count }) => sum + count, 0);
  const stream = keyedStreams(`${runId}:${secret}`);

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

  const signatureOf: boolean[] = [];
  const firstSignature = Math.floor(stream("vigtigste evne")() * ONE_IN_OTHER_CORE);
  for (const type of new Set(types)) {
    byType.filter((slot) => types[slot] === type).forEach((slot, k) => { signatureOf[slot] = isSignaturePlace(k + firstSignature); });
  }

  // Pladserne følger talentet, og id'erne er tilfældige. Derfor bliver land og navn delt ud i id-orden, og
  // rækkerne ligger i id-orden i databasen, så hverken navne eller lister uden sortering røber et talent.
  const ids = stars.map((_, slot) => riderId(spec, slot));
  const order = ids.map((_, slot) => slot).sort((a, b) => (ids[a]! < ids[b]! ? -1 : 1));
  const homes = drawHomes(nations, n, stream);
  const names = dealNames(homes.map((home, i) => ({ key: ids[order[i]!]!, names: home.names })), {
    taken: spec.takenNames, avoid: spec.avoidNames, seed: Math.floor(stream("navne")() * 2 ** 32),
  });

  return order.map((slot, i): JuniorRider => {
    const potentiale = stars[slot]!;
    const age = ageOf[slot]!;
    const primary = types[slot]!;
    const rng = stream(`rytter:${slot}`);
    const secondary = drawSecondaryArchetype(rng, primary) as string;
    const born = { age, potentiale, primary, secondary };
    const seed = typicalBirthSeed({
      ...born, rng: stream(`fødsel:${slot}`), like: birthSeed({ ...born, rng, level: levelOf[slot]! }), signature: signatureOf[slot]!,
    });
    const height = Math.round(clamp(gaussian(rng, 180, 5), 165, 196));
    const bmi = clamp(gaussian(rng, 21.5, 1), 18.5, 24.5);
    return {
      id: ids[slot]!,
      row: {
        ...names[i]!,
        nationality_code: homes[i]!.iso2,
        birthdate: `${referenceYear - age}-06-15`,
        pcm_id: null, team_id: null, is_academy: false, squad: "junior", generation_tag: `s${seasonNumber}`,
        potentiale, base_talent: talent[slot]!, talent_ceiling: talent[slot]!,
        archetype_draw: { primary, secondary, birth: makeYouthBirthMarker({ seed, age }) },
        height, weight: Math.round(bmi * (height / 100) ** 2),
      },
    };
  });
}

/** Land og navnetradition til hver rytter. Fordelingen er uafhængig af alt sportsligt. */
function drawHomes(nations: readonly RiderNation[], n: number, stream: (purpose: string) => Rng): { iso2: string; names: NameTradition }[] {
  const rng = stream("land");
  const perNation = systematicCounts(nations.map((nation) => nation.weight), n, rng);
  return shuffled(nations.flatMap((nation, i) => {
    const perTradition = systematicCounts(nation.traditions.map((t) => t.share), perNation[i]!, stream(`navnetradition:${nation.iso2}`));
    return repeated(nation.traditions, perTradition).map((t) => ({ iso2: nation.iso2, names: t.names }));
  }), rng);
}

interface Born { readonly age: number; readonly potentiale: number; readonly primary: string; readonly secondary: string }

const abilitiesAtBirth = (seed: number, { age, potentiale, primary, secondary }: Born): Record<string, number> => drawYouthBirthAbilities({
  rng: makeBirthRng(seed), age, potentiale, archetype: primary, secondaryArchetype: secondary, classifierWeightsByType: CLASSIFIER_WEIGHTS,
}) as Record<string, number>;

const drawSeed = (rng: Rng): number => Math.floor(rng() * 4294967296) >>> 0;

/**
 * Fødslen, der giver rytteren hans plads i rækken af startniveauer (0 er den svageste af flere mulige, 1 den
 * stærkeste). Pladserne er jævnt fordelt, så kuldet får spillets egen fordeling uden at svinge fra kuld til kuld.
 */
function birthSeed({ rng, level, ...born }: Born & { rng: Rng; level: number }): number {
  const births = Array.from({ length: BIRTHS_PER_RIDER }, () => {
    const seed = drawSeed(rng);
    const values = Object.values(abilitiesAtBirth(seed, born));
    return { seed, best: Math.max(...values), sum: values.reduce((a, b) => a + b, 0) };
  });
  births.sort((a, b) => a.best - b.best || a.sum - b.sum || a.seed - b.seed);
  return births[Math.floor(level * births.length)]!.seed;
}

/** Typens tre vigtigste evner, den vigtigste først, som spillet selv vægter dem i ratingen. */
export function coreAbilities(type: string): string[] {
  const recipe = (DISPLAY_RECIPES as readonly { key: string; weights: Record<string, number> }[]).find(({ key }) => key === type);
  if (!recipe) throw new Error(`Ukendt ryttertype: ${type}`);
  return Object.entries(recipe.weights).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([ability]) => ability);
}

/** Skal rytter nummer `place` af sin type have typens vigtigste evne som sin højeste? Det skal fem af seks. */
export const isSignaturePlace = (place: number): boolean => place % ONE_IN_OTHER_CORE !== 0;

/**
 * En fødsel, hvor rytteren er bedst til det, han er født som, og ellers ligner fødslen `like` mest muligt.
 * Typens vigtigste evne er mindst 2, ingen evne uden for typens tre vigtigste når op på den bedste af dem, og
 * hans bedste rolle er typen selv. Med `signature` er typens vigtigste evne også alene om at være den højeste.
 */
export function typicalBirthSeed({ rng, like, signature, ...born }: Born & { rng: Rng; like: number; signature: boolean }): number {
  const core = coreAbilities(born.primary);
  const level = (abilities: Record<string, number>) =>
    ({ abilities, best: Math.max(...Object.values(abilities)), rating: roleOutputRaw(abilities, born.primary) as number });
  const measure = (seed: number) => ({ seed, ...level(abilitiesAtBirth(seed, born)) });
  const fits = ({ abilities, best }: ReturnType<typeof measure>): boolean => {
    const highest = Object.keys(abilities).filter((ability) => abilities[ability] === best);
    return abilities[core[0]!]! >= 2
      && highest.every((ability) => (signature ? ability === core[0] : core.includes(ability)))
      && bestRoleForAbilities(abilities, { primaryType: born.primary, secondaryType: born.secondary }).best_role === born.primary;
  };
  // Den svageste, reglen tillader: 2 i den vigtigste evne og 1 i resten. Lavere kan ingen komme.
  const target = measure(like);
  const weakest = level(Object.fromEntries(Object.keys(target.abilities).map((ability) => [ability, ability === core[0] ? 2 : 1])));
  const [rating, best] = [Math.max(target.rating, weakest.rating), Math.max(target.best, weakest.best)];
  const distance = (birth: typeof target): number => Math.abs(birth.rating - rating) + Math.abs(birth.best - best) / 2;
  let closest: { seed: number; distance: number } | undefined;
  for (let tried = 0; tried < (closest ? BIRTHS_TRIED : MAX_BIRTHS); tried++) {
    const birth = measure(drawSeed(rng));
    if (!fits(birth) || (closest && distance(birth) >= closest.distance)) continue;
    closest = { seed: birth.seed, distance: distance(birth) };
    if (closest.distance <= CLOSE_ENOUGH) break;
  }
  if (!closest) throw new Error(`Ingen fødsel passer til typen ${born.primary}`);
  return closest.seed;
}
