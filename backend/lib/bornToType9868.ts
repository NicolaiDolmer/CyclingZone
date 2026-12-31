// #9835 og #9868: en ung rytter skal være bedst til det, han er født som.
//
// Startevnerne regnes ud fra ét fødselstal. En svag ung rytter starter under skalaens bund, så alle evner kan ende
// på 1, også typens egen, og holdet mellem evnerne kan gøre en sprinter bedst til noget helt andet. Derfor vælges et
// andet fødselstal, når det første ikke passer til typen: det, der ellers giver den rytter, der ligner mest.
// Evnerne bliver aldrig rettet bagefter, så databasens fødselstal altid giver de samme evner igen.

import { bestRoleForAbilities } from "./riderBestRoleCache.js";
import { drawYouthBirthAbilities, makeBirthRng, YOUTH_BIRTH_BAND } from "./riderBirthPriors.js";
import type { Rng } from "./riderNations/balancedDraw.ts";
import { RIDER_TYPES } from "./riderTypes.js";
import { DISPLAY_RECIPES, roleOutputRaw } from "./weights/displayRecipes.js";

/** Så mange fødsler prøves der, før den, der ligger tættest på rytterens startniveau, bliver valgt. */
const BIRTHS_TRIED = 3_000;
/** Er en fødsel så tæt på (i ratingpoint), stopper søgningen. */
const CLOSE_ENOUGH = 0.75;
const MAX_BIRTHS = 50_000;
/** Hos én ud af så mange må typens anden eller tredje evne være den højeste. */
export const ONE_IN_OTHER_CORE = 6;
/** Den højeste evne, en ung rytter kan fødes med. Her står flere evner ofte lige. */
const BIRTH_CEILING = Math.round(YOUTH_BIRTH_BAND.ceil);
const CLASSIFIER_WEIGHTS = Object.fromEntries(
  (RIDER_TYPES as readonly { key: string; weights: object }[]).map((type) => [type.key, type.weights]),
);

export interface Born { readonly age: number; readonly potentiale: number; readonly primary: string; readonly secondary: string }
type Abilities = Record<string, number>;

export const abilitiesAtBirth = (seed: number, { age, potentiale, primary, secondary }: Born): Abilities => drawYouthBirthAbilities({
  rng: makeBirthRng(seed), age, potentiale, archetype: primary, secondaryArchetype: secondary, classifierWeightsByType: CLASSIFIER_WEIGHTS,
}) as Abilities;

export const drawSeed = (rng: Rng): number => Math.floor(rng() * 4294967296) >>> 0;

/** Typens tre vigtigste evner, den vigtigste først, som spillet selv vægter dem i ratingen. */
export function coreAbilities(type: string): string[] {
  const recipe = (DISPLAY_RECIPES as readonly { key: string; weights: Record<string, number> }[]).find(({ key }) => key === type);
  if (!recipe) throw new Error(`Ukendt ryttertype: ${type}`);
  return Object.entries(recipe.weights).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([ability]) => ability);
}

/**
 * Typens vigtigste evne er mindst 2, ingen evne uden for typens tre vigtigste når op på den bedste af dem, og den
 * bedste rolle er typen selv. Med `signature` er typens vigtigste evne også alene om at være den højeste.
 * Med `ceilingTies` må andre evner stå lige med typens egen, når de er på det højeste, en ung rytter kan have.
 */
export function fitsBornType(abilities: Abilities, { primary, secondary }: Born, signature: boolean, { ceilingTies = false } = {}): boolean {
  const core = coreAbilities(primary);
  const best = Math.max(...Object.values(abilities));
  const highest = Object.keys(abilities).filter((ability) => abilities[ability] === best);
  const own = signature ? core.slice(0, 1) : core;
  const ownIsHighest = ceilingTies && best >= BIRTH_CEILING
    ? own.some((ability) => highest.includes(ability))
    : highest.every((ability) => own.includes(ability));
  return abilities[core[0]!]! >= 2 && ownIsHighest
    && bestRoleForAbilities(abilities, { primaryType: primary, secondaryType: secondary, forGameplay: true }).best_role === primary;
}

/**
 * Fødslen, der opfylder `fits` og ellers ligner fødslen `like` mest muligt. Null, hvis ingen passer.
 * Med `likeAverage` skal gennemsnittet af alle evnerne også ligne.
 */
export function closestBirth({ rng, like, born, fits, likeAverage = false }: {
  rng: Rng; like: number; born: Born; fits: (abilities: Abilities) => boolean; likeAverage?: boolean;
}): number | null {
  const core = coreAbilities(born.primary);
  const level = (abilities: Abilities) => ({
    best: Math.max(...Object.values(abilities)),
    rating: roleOutputRaw(abilities, born.primary, { forGameplay: true }) as number,
    average: likeAverage ? Object.values(abilities).reduce((sum, value) => sum + value, 0) / Object.keys(abilities).length : 0,
  });
  const likeAbilities = abilitiesAtBirth(like, born);
  const target = level(likeAbilities);
  // Den svageste, reglen tillader: 2 i den vigtigste evne og 1 i resten. Lavere kan ingen komme.
  const weakest = level(Object.fromEntries(Object.keys(likeAbilities).map((ability) => [ability, ability === core[0] ? 2 : 1])));
  const [rating, best] = [Math.max(target.rating, weakest.rating), Math.max(target.best, weakest.best)];
  let closest: { seed: number; distance: number } | null = null;
  for (let tried = 0; tried < (closest ? BIRTHS_TRIED : MAX_BIRTHS); tried++) {
    const seed = drawSeed(rng);
    const abilities = abilitiesAtBirth(seed, born);
    const at = level(abilities);
    const distance = Math.abs(at.rating - rating) + Math.abs(at.best - best) / 2 + Math.abs(at.average - target.average);
    if ((closest && distance >= closest.distance) || !fits(abilities)) continue;
    closest = { seed, distance };
    if (distance <= CLOSE_ENOUGH) break;
  }
  return closest?.seed ?? null;
}

/**
 * #9868: fødselstallet til et nyt ungdomstalent. Passer talentet allerede til sin type, bliver det stående. Søgningen
 * har sin egen strøm ud fra fødselstallet, så resten af kuldet (navne, alder, potentiale) er præcis som uden reglen.
 * Findes der mod forventning ingen fødsel, der passer, beholder talentet sit eget fødselstal: et kuld må aldrig gå tabt.
 */
export function academyBirthSeed({ seed, ...born }: Born & { seed: number }): number {
  const rng = makeBirthRng((seed ^ 0x9e3779b9) >>> 0) as Rng;
  const signature = rng() >= 1 / ONE_IN_OTHER_CORE;
  const fits = (abilities: Abilities): boolean => fitsBornType(abilities, born, signature, { ceilingTies: true });
  if (fits(abilitiesAtBirth(seed, born))) return seed;
  return closestBirth({ rng, like: seed, born, fits, likeAverage: true }) ?? seed;
}
