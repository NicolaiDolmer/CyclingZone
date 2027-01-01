// Det sande tal bag potentiale-skønnet under XP-modellen (#6110, #7684): rytterens
// forventede topniveau.
//
// Spec: docs/superpowers/specs/2026-11-06-6110-xp-udvikling-design.md §6 og §11 trin 6.
//
// ═══ HVAD TALLET ER ══════════════════════════════════════════════════════════
// Uden loft findes "det sande loft" ikke længere. Det sande tal er i stedet det
// niveau, prislisten og rytterens XP pr. dag fører ham til med en standardkarriere
// fra hans nuværende evner, i hans naturlige rolle:
//   - prisen og XP pr. dag kommer fra XP-modellen selv (developmentXp.ts), så
//     tallet ikke kan drifte fra motoren;
//   - standardkarrieren er assistentens plan for rytterens type på hver dato, uden
//     træner, facilitet, Træn nu og dagsvariation. Tallet beskriver rytteren, ikke
//     hans nuværende arbejdsgiver;
//   - kun de datoer, der er tilbage af sæsonen, lægges til (#8810), så tallet ikke flytter sig
//     med datoen;
//   - sæsonskiftet trækker de fysiske evner ned som motoren gør, eller lidt ad gangen gennem
//     sæsonen, når aldringen er gradvis (#8531);
//   - topniveauet er den bedste rating, rytteren når undervejs. Den nuværende rating
//     er med som udgangspunkt, så tallet aldrig ligger under den.
// Samme fordeling som 10-sæsoners-kørslen (scripts/dev/tenSeasonSim6110.mjs), så
// begge visninger bruger samme udviklingsforløb. Potentialet og prognosen måler
// toppen af det forløb med hver sin ratingopskrift.
//
// ═══ HVEM BRUGER DET ═════════════════════════════════════════════════════════
// potentialEstimateWriter.js (det sande tal, når development_xp_model er tændt for
// datoen), prognosisTrend8604.js (omregning af et skøn) og riderPrognosis.js
// (top-evner til typebånd). Det sande potentialetal forlader aldrig serveren.
//
// Ren funktion: ingen DB, ingen Date, ingen Math.random. Alle balance-tal kommer
// fra `params` (privat, hard rule 17) eller fra motorens egne konfigurationer.

import {
  buyPoints, xpBestTypeRating, xpDistanceFactor, xpPerDate, xpSessionShare, xpTypeShare, xpWearOf, type DevelopmentXpParams,
} from "./developmentXp.ts";
import { resolveProgram } from "./dailyTraining.js";
import { V3_RIDER_TYPE_HARD_PAIRS, applyTrainingCatalog, v3SmartDefaultFocus } from "./trainingCatalogV3.js";
import { TRAINING_CONFIG, TRAINING_FOCUSES, programAbilityWeight } from "./training.js";
import { RECOVERY_INTENSITY, dayTypeForProgram } from "./trainingDayTypes.js";
import { PROGRESSION_CONFIG, abilityRoleClass, developRiderSeasonV2, xpAgingConfig } from "./riderProgression.js";
import { abilityMeta } from "./abilityRegistry.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { bestRoleForAbilities } from "./riderBestRoleCache.js";
import { SEASON_RACE_DAY_TARGET } from "./calendarRaceDayTargets.js";
import { TRAINING_RACE_DAY_CONFIG } from "./trainingRaceDayTick.js";
import { abilityValue, POTENTIAL_RATING_OPTIONS } from "./weights/displayRecipes.js";

const MENTAL_ABILITIES: ReadonlySet<string> = new Set(
  (VISIBLE_ABILITIES as readonly string[]).filter((a) => abilityMeta(a)?.category === "mental"),
);

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export interface StandardCareer {
  /** Sidste sæson-alder i karrieren: der, hvor pensionsvinduet åbner. */
  endAge: number;
  /** Datoer med træning pr. sæson: kalenderens løbsdage delt på løbsdage pr. dato. */
  datesPerSeason: number;
  /** Belastningen, sæsonskiftets bremse ser. Samme som kørslen. */
  declineLoad: { raceDays: number; hardDays: number };
}

// Kalenderens nyeste sæsonmål, så karrieren følger kalenderen uden et eget tal.
const CALENDAR_RACE_DAYS = Math.max(...Object.values(SEASON_RACE_DAY_TARGET as Record<string, number>));
const STANDARD_DATES_PER_SEASON = Math.ceil(CALENDAR_RACE_DAYS / TRAINING_RACE_DAY_CONFIG.raceDaysPerDate);

export const STANDARD_CAREER: Readonly<StandardCareer> = Object.freeze({
  endAge: PROGRESSION_CONFIG.retirement.windowStartAge,
  datesPerSeason: STANDARD_DATES_PER_SEASON,
  declineLoad: Object.freeze({ raceDays: STANDARD_DATES_PER_SEASON, hardDays: 0 }),
});

/** Assistentens plan for typen med det katalog, der er live (v3). */
export function standardCareerProgram(primaryType: string | null, secondaryType: string | null = null) {
  const base = resolveProgram(null, primaryType as string);
  const focus = v3SmartDefaultFocus(base.focus, { primary_type: primaryType, secondary_type: secondaryType }, { v3: true });
  return applyTrainingCatalog({ focus, intensity: base.intensity }, { v3: true });
}

// Rotationens faste sessioner efter typens to hårde: en lang tur og løbslære.
const ROTATION_TAIL = Object.freeze(["endurance", "loebslaere"]);

/**
 * G3a (spec 2026-11-20 §6.1): den roterende plan i typens evner, ikke ét fast program.
 * Typens to hårde sessioner (katalogets "par for" typen), en lang tur og løbslære skiftes
 * dato for dato med assistentens intensitet. Samme rotation som 10-sæsoners-kørslens
 * (scripts/dev/tenSeasonSim6110.mjs rotatingProgram), så kørslen og skønnet regner ens.
 */
export function standardCareerRotation(primaryType: string | null) {
  const intensity = (resolveProgram(null, primaryType as string) as { intensity: string }).intensity;
  const pair = (V3_RIDER_TYPE_HARD_PAIRS as Record<string, readonly string[]>)[primaryType as string] ?? [];
  return [...pair, ...ROTATION_TAIL].map((focus) => applyTrainingCatalog({ focus, intensity }, { v3: true }));
}

type CareerProgram = { focus?: string; intensity?: string; focusAbilities?: readonly string[]; offFocus?: boolean };

/**
 * Hver evnes andel af dagens XP i standardkarrieren: sessionens andel gange typens.
 * Samme fordeling som motorens XP-gren, uden dagens led (træner, variation, Træn nu).
 * Uden `program` er det assistentens plan for typen.
 */
export function standardCareerShares(
  primaryType: string | null, secondaryType: string | null, params: DevelopmentXpParams,
  program: CareerProgram = standardCareerProgram(primaryType, secondaryType) as CareerProgram,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (program.intensity === "rest") return out;
  const grow = TRAINING_CONFIG.focusGrowthMult as Record<string, number>;
  const intensityShare = (grow[program.intensity as string] ?? 1) / grow.hard;
  const focusAbilities = program.focusAbilities
    ?? (TRAINING_FOCUSES as Record<string, readonly string[]>)[program.focus as string] ?? [];
  const noOffFocus = program.intensity === RECOVERY_INTENSITY || program.offFocus === false;
  const offFocusShare = noOffFocus ? 0 : params.offFocusShare;
  const skillDay = dayTypeForProgram(program) === "skill";
  for (const ability of VISIBLE_ABILITIES as readonly string[]) {
    const session = xpSessionShare({
      inFocus: focusAbilities.includes(ability), intensityShare,
      weight: programAbilityWeight(program, ability), offFocusShare,
    });
    if (!(session > 0)) continue;
    out[ability] = session * xpTypeShare(abilityRoleClass(primaryType, secondaryType, ability), params, { skillDay });
  }
  return out;
}

export interface ExpectedTopRider {
  /** Seeder sæsonskiftets afrunding som i motoren. */
  id: string | number;
  abilities: Record<string, unknown> | null | undefined;
  /** Sæson-alder nu (heltal). */
  age: number | null | undefined;
  potentiale: number | null | undefined;
  primaryType: string | null | undefined;
  secondaryType?: string | null;
  /** Potentialet P (1-99) til afstandsfaktoren (G3a). Udeladt = faktor 1, som før. */
  ceiling?: number | null;
  /** Slid (spec 2026-11-20 §3), læst med xpWearOf. Udeladt = intet. */
  wear?: number | null;
  /** Sæsonens forløb (seasonCourse8810.ts). Udeladt = hele sæsonen er tilbage, og faldet sker ved skiftet. */
  seasonProgress?: number;
  gradualAging?: boolean;
}

export interface ExpectedCareer {
  /** Forventet topniveau: den bedste rating i karrieren, aldrig under den nuværende. */
  rating: number;
  /** Rating nu, med samme opskrift. */
  ratingNow: number;
  /** Evnerne i den sæson, toppen blev nået (heltal). */
  abilities: Record<string, number>;
  /** Sæson-alderen ved toppen. */
  atAge: number;
}

/**
 * Rytterens standardkarriere under XP-modellen, målt med visningens rating.
 * null når evnerne, alderen eller
 * ratingen mangler: så findes der intet sandt tal, og kalderen springer rytteren over.
 * Deterministisk: samme input giver altid samme svar.
 */
export function expectedCareer(
  rider: ExpectedTopRider, params: DevelopmentXpParams, career: Readonly<StandardCareer> = STANDARD_CAREER,
): ExpectedCareer | null {
  return simulateExpectedCareer(rider, params, career, {});
}

/** Samme karriere målt med potentialets faste målestok, også når vist rating ændres. */
export function expectedPotentialCareer(
  rider: ExpectedTopRider, params: DevelopmentXpParams, career: Readonly<StandardCareer> = STANDARD_CAREER,
): ExpectedCareer | null {
  return simulateExpectedCareer(rider, params, career, POTENTIAL_RATING_OPTIONS);
}

function simulateExpectedCareer(
  rider: ExpectedTopRider, params: DevelopmentXpParams, career: Readonly<StandardCareer>,
  ratingOptions: { forGameplay?: boolean },
): ExpectedCareer | null {
  if (!rider || !rider.abilities) return null;
  if (!isNum(rider.age)) return null;
  const age = Math.round(rider.age);
  const primaryType = rider.primaryType ?? null;
  const secondaryType = rider.secondaryType ?? null;
  const ratingOf = (abilities: Record<string, number>) =>
    bestRoleForAbilities(abilities, { primaryType, secondaryType, ...ratingOptions }).best_role_rating;

  // Fælles normalisering (displayRecipes.abilityValue): SQL NULL forbliver en manglende
  // evne, aldrig et opdigtet nul. Er ingen brugbare evner tilbage, findes intet skøn.
  let state: Record<string, number> = {};
  for (const ability of VISIBLE_ABILITIES as readonly string[]) {
    const value = abilityValue(rider.abilities[ability]);
    if (value !== null) state[ability] = value;
  }
  if (Object.keys(state).length === 0) return null;
  const ratingNow = ratingOf(state);
  if (ratingNow == null) return null;

  // G3a: den roterende plan i typens evner, én fordeling pr. plan, skiftet dato for dato
  // (spec 2026-11-20 §6.1); datoen tælles inden for sæsonen, som kørslen gør.
  const rotation = standardCareerRotation(primaryType)
    .map((program) => Object.entries(standardCareerShares(primaryType, secondaryType, params, program as CareerProgram)));
  const bars: Record<string, number> = {};
  let top = ratingNow;
  let topAbilities = { ...state };
  let topAge = age;
  const agingCfg = xpAgingConfig(params);
  const wear = xpWearOf(rider);
  const gradual = rider.gradualAging === true;
  const gone = Math.round(Math.max(0, Math.min(1, rider.seasonProgress ?? 0)) * career.datesPerSeason);
  // Evnerne efter faldet ved alderen `newAge`, seedet som motoren.
  // #6110 (ejervalg 19/11): samme aldring som sæsonskiftet under XP (talfilens `aging`).
  const agedTo = (newAge: number) => developRiderSeasonV2(
    { id: rider.id, primary_type: primaryType, potentiale: rider.potentiale, age: newAge },
    state, newAge - 1, agingCfg ? { load: career.declineLoad, cfg: agingCfg } : { load: career.declineLoad },
  ).next as Record<string, number>;
  const notePeak = (a: number) => {
    const rating = ratingOf(state);
    if (rating == null || rating <= top) return;
    top = rating;
    topAbilities = { ...state };
    topAge = a;
  };
  for (let a = age; a <= career.endAge; a++) {
    // Gradvis aldring: sæsonens eget fald, jævnt over datoerne. De gåede datoers del er sket.
    const falls = gradual
      ? Object.entries(agedTo(a)).map(([ability, after]) => [ability, (Math.round(state[ability]) - after) / career.datesPerSeason] as const)
        .filter(([, fall]) => fall > 0)
      : [];
    const physical = xpPerDate({ potentiale: rider.potentiale, age: a }, params);
    const mental = xpPerDate({ potentiale: rider.potentiale, age: a, mental: true }, params);
    for (let d = a === age ? gone : 0; d < career.datesPerSeason; d++) {
      for (const [ability, fall] of falls) state[ability] = Math.max(0, state[ability] - fall);
      // Samme afstandsfaktor som motorens tick (developmentXpTick): ud fra evnerne ved
      // datoens start. Ingen grænse pr. dato (G3a), som i motoren.
      const factor = xpDistanceFactor({
        ceiling: rider.ceiling, rating: params.distance ? xpBestTypeRating(state) : null, wear,
      }, params);
      if (!(factor > 0)) continue;
      for (const [ability, share] of rotation[d % rotation.length]) {
        const level = state[ability];
        if (!isNum(level)) continue;
        const riderXp = MENTAL_ABILITIES.has(ability) ? mental : physical;
        const out = buyPoints({ level, bar: bars[ability] ?? 0, xp: riderXp * share * factor }, params);
        bars[ability] = out.bar;
        state[ability] = out.level;
      }
      // Falder evnerne gennem sæsonen, kan toppen ligge midt i den.
      if (falls.length) notePeak(a);
    }
    notePeak(a);
    // Sæsonskiftet: alderen i den nye sæson.
    if (!gradual) state = { ...state, ...agedTo(a + 1) };
  }
  if (gradual) topAbilities = Object.fromEntries(Object.entries(topAbilities).map(([ability, level]) => [ability, Math.round(level)]));
  return { rating: top, ratingNow, abilities: topAbilities, atAge: topAge };
}

/** Det sande tal bag skønnet under XP: forventet topniveau i ratingskala, eller null. */
export function expectedPotentialTopRating(
  rider: ExpectedTopRider, params: DevelopmentXpParams, career: Readonly<StandardCareer> = STANDARD_CAREER,
): number | null {
  return expectedPotentialCareer(rider, params, career)?.rating ?? null;
}

/**
 * Den lavest mulige top: samme regnestykke med spillets laveste potentiale. Den bygger kun på
 * evner, alder og type, som alle kan se, så den røber intet om rytterens talent. Toppen stiger
 * med potentialet, så det sande tal ligger aldrig under den.
 */
export function lowestPotentialTopRating(rider: Omit<ExpectedTopRider, "potentiale">, params: DevelopmentXpParams): number | null {
  return expectedPotentialTopRating({ ...rider, potentiale: params.potentialXp[0].at }, params);
}
