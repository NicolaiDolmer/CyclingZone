// Startholds-allokering (#1103) — hver aktiv manager får en løbsklar trup ved
// relaunch, så ingen starter med tom trup (koldstart-fix + læner sig ind i
// progression-kernen #1136).
//
// Ren kerne (allocateStarterSquads) er deterministisk/seeded → dry-run == apply.
// DB-wrapper (runStarterSquadAllocation) GENERERER en dedikeret svag pulje, derive'r
// den, allokerer + skriver team_id.
//
// Design (ejer-godkendt, konstanter tunbare):
//   • CORE_SIZE = MIN_RIDERS_FOR_RACE (8): løbsklar kerne fra dag 1. TOTAL_SIZE
//     (12 = kerne + hale) er den fulde start-trup (race-hub 0c; halen aktiveres
//     i senere tasks).
//   • YOUTH_PER_TEAM unge (18-21, høj potentiale) + DOMESTIQUE_PER_TEAM domestiques.
//   • #1487 approach B: start-trupperne kommer fra en DEDIKERET SVAG pulje
//     (STARTER_POOL_STAT_WINDOW), IKKE fra markeds-pyramiden. Markedet (de 800)
//     forbliver fuldt frit → managere bygger op via auktion/træning/ungdom.
//   • Stratificeret-lige: snake-draft på base_value → ~lige (svage) hold.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  makeRng, generateFictionalRiders, toInsertPayload, STAT_KEYS, DEFAULT_PRIMARY_TYPE_MODE,
} from "./fictionalRiderGenerator.js";
import { readPrimaryTypeMode } from "./primaryTypeModeFlag.js";
import { MIN_RIDERS_FOR_RACE } from "./marketUtils.js";
import { fetchAllRows } from "./supabasePagination.js";
import { LAUNCH_POPULATION } from "./fictionalLaunchPopulation.js";
import { foldNameNordic } from "./pcmRiderMatcher.js";
import { deriveForRiderIds, deriveNewRiderRows } from "./backfillCores.js";
import { seedPhysiologyFromLegacy } from "./physiologySeeding.js";
import {
  deriveAbilities, FILL_TAIL_GENERATION_TAG, FILL_TAIL_MAX_POTENTIALE, FILL_CAP_MODE_SCALED, withScaledFillCap,
} from "./abilityDerivation.js";
import { bestRoleForAbilities, writeBestRoleCacheForRiders } from "./riderBestRoleCache.js";
import { computeRiderTypes, resolveRiderTypes, NEUTRAL_BASELINE } from "./riderTypes.js";
import { selectTypesBaseline } from "./riderTypesBaselineSelect.js";
import { buildCapsForRider } from "./riderProgression.js";
import { predictBaseValue } from "./riderValuation.js";
import { computeFrozenSalary, pickStarterContractLength, cappedContractTerm, resolveContractSeasonNumber } from "./contractSeed.js";
import { loadValuationModelById, DEFAULT_VALUATION_MODEL_ID } from "./riderValuationModelSelect.js";
import { birthYearFrom, seasonReferenceYear } from "./riderSeasonAge.js";
import {
  statLevelToAbility, withBirthAbilityCap, isBornFromPriors, deriveBirthAbilities,
} from "./riderBirthPriors.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TYPES_BASELINE = JSON.parse(readFileSync(join(__dirname, "./riderTypesBaseline.json"), "utf8"));
// #3570: unge (< 22 år) AI-kandidater klassificeres mod DENNE — se riderTypesBaselineSelect.js.
const YOUTH_TYPES_BASELINE = JSON.parse(readFileSync(join(__dirname, "./riderTypesBaselineYouth.json"), "utf8"));
// #2594 cutover: cap-gaten SKAL bruge samme model som deriveForRiderIds persisterer
// med — ellers kan en kandidat passere en gate regnet på én model og lande over
// tier-loftet når den ANDEN models værdi skrives (#2065-klassen, fanget af
// aiTeamGenerator-testen).
// #5443 (hul fundet 20/9 aften): filen indlæste v4's JSON direkte og kendte
// derfor ikke model-kontakten. Nu er modellen et ARGUMENT: kaldere med en
// supabase-klient sender den valgte model (aiTeamGenerator.js), og defaulten
// hentes gennem riderValuationModelSelect.js — samme dæmpnings-behandling og
// samme fail-safe (v4) som resten af værdi-stien, uden en ny JSON-læsning her.
function defaultValuationModel() {
  return loadValuationModelById(DEFAULT_VALUATION_MODEL_ID);
}

// #5269: spejler backfillCores.deriveForRiderIds' fødsels-forgrening for en
// IKKE-persisteret kandidat (generator-record eller payload-formet række).
// Enhver gate der prissætter en kandidat FØR insert skal se præcis de evner
// deriveForRiderIds bagefter persisterer — ellers vurderer gaten en anden rytter
// end den der lander i DB'en (#2065-klassen).
function abilitiesForCandidate(candidate, referenceYear) {
  const draw = candidate?._meta?.archetypeDraw ?? candidate?.archetype_draw ?? null;
  const row = { ...candidate, archetype_draw: draw };
  if (isBornFromPriors(row)) {
    return deriveBirthAbilities(row, { age: computeAge(candidate.birthdate, referenceYear) });
  }
  return deriveAbilities(seedPhysiologyFromLegacy(candidate), candidate);
}

export const STARTER_SQUAD = Object.freeze({
  CORE_SIZE: MIN_RIDERS_FOR_RACE,         // 8 — den løbsklare kerne (= løbs-minimum)
  TAIL_SIZE: 4,                           // ekstra svage hale-domestiques (race-hub 0c)
  TOTAL_SIZE: MIN_RIDERS_FOR_RACE + 4,    // 12 — fuld start-trup (kerne + hale)
  YOUTH_PER_TEAM: 4,
  DOMESTIQUE_PER_TEAM: 4,                  // kerne-domestiques (halen er adskilt)
  YOUNG_AGE_MIN: 18,
  YOUNG_AGE_MAX: 21,
  YOUNG_POTENTIAL_MIN: 4.0,
  STAR_CUTOFF_FRACTION: 0.10,
  FAIRNESS_TOLERANCE_FRACTION: 0.15,
});

// #1487 (ejer-valgt 19/6): start-trupperne var alt for stærke (median top-evne 73).
// Approach B = en DEDIKERET SVAG pulje genereres KUN til start-trupperne, mens
// markeds-pyramiden (de 800) forbliver fuldt fri. PCM-stats clampes ind i dette
// vindue FØR derivation. Relaunch/akademi seeder physiology UDEN `aero` →
// deriveAbilities falder tilbage til den rene lineære PCM-remap
// (ability = round(1 + clamp((stat-50)/35, 0, 1) * 98); INGEN kontrast-floor),
// så et vindue [50,57] giver de 13 styrke-evner ~5-21 = dybe domestikker (base_value
// ~7k, ingen stjerner) MEN med bevaret variation (4 distinkte rytter-typer). Lavere
// vindue = mere uniforme ryttere; [50,57] er ejer-valgt balance (svag + varieret).
export const STARTER_POOL_STAT_WINDOW = Object.freeze({ lo: 50, hi: 57 });

// Race-hub 0c (ejer-valgt 2026-06-23, sim-kalibreret): hale-ryttere er ENDNU svagere
// end kernen. [50,52] → afledte top-evner ~7 (mod kernens ~21) via den lineære
// PCM-fallback-remap. Skarpest "nød-fyldere vs kerne"-tekstur + stærkest byg-selv-pres.
export const STARTER_TAIL_STAT_WINDOW = Object.freeze({ lo: 50, hi: 52 });

// AI-rytter-realisme pr. division (ejer-besluttet 2026-06-30, sim-kalibreret via
// scripts/simAiRosterTierWindows.js — READ-ONLY, ingen prod-mutation): AI-truppens
// styrke skal afspejle divisionens niveau, ikke være ensartet svag på tværs af hele
// pyramiden. KUN nye AI-hold (fremadrettet) — eksisterende AI-rosters røres IKKE
// (ejer-beslutning: "ikke fordi du behøver at lave alle de ryttere om").
//
// INCIDENT 2026-06-30 (#2065): v1 klampede ALLE 14 stat-felter ind i et smalt, højt
// vindue (som tier 3/4 nedenfor) for tier 1/2 — det gav ryttere der var gode til ALT
// samtidig (urealistisk alsidighed), som værdimodellens mean-of-all-abilities-led
// belønnede voldsomt (900 ryttere, gns. 364k CZ$, enkelte over 3 mio — over
// Pogačar-niveau). Rullet tilbage samme dag.
//
// FIX: tier 1/2 bruger nu den ÆGTE arketype-generator (fictionalRiderGenerator.js)
// via dens eksisterende, allerede kalibrerede styrke-TIERS (samme mekanisme som
// genererer den fri markeds-population) — se AI_TIER_FRACTIONS. Realistisk
// specialisering (høj signatur-stat, dæmpede andre) + en allerede betroet værdi-
// kurve, ingen custom clamping. tier 3/4 er UÆNDRET (vindue-clamp, lavt nok til at
// være sikkert — proven i prod, se #2065-postmortem).
export const AI_TIER_STAT_WINDOWS = Object.freeze({
  3: { core: STARTER_POOL_STAT_WINDOW, tail: STARTER_TAIL_STAT_WINDOW },
  4: { core: Object.freeze({ lo: 51, hi: 55 }), tail: Object.freeze({ lo: 51, hi: 53 }) },
});

// tier → tierFractions for generateFictionalRiders (samme format som #1420 mix-
// presets). domestique er altid resten (#1420-kontrakt) — eksplicit 0 på
// superstar/star udelukker dem (for stærke til AI-modstandere).
//
// INCIDENT 2026-06-30 v2 (#2065, anden runde): 100% "solid" til hele tier-1-
// batchen (300 ryttere) gav gns. 1,52 mio CZ$ og enkelte op til 8,16 mio (over
// Pogačar) — "solid"-tierens konvekse værdikurve + sd=2,75 ruller af og til en
// ekstrem outlier. Harmløst i det frie marked (kun 230/800, spredt over hele
// pyramiden); farligt når SAMME tier bruges til en hel divisions AI-bænk på én
// gang (300 uafhængige ruller = mange chancer for en outlier). FIX: lavere
// solid-andel (25%, ikke 100%) + AI_TIER_VALUE_CAP nedenfor som hårdt
// sikkerhedsnet (se generateAiRiderBatchWithCap) — loftet garanterer grænsen
// UANSET tier-blandingens statistiske hale.
//   tier 1: 25% "solid" / 75% domestique — et mærkbart løft uden at oversvømme
//     divisionen med solid-tierens højre-hale-risiko.
//   tier 2: 100% "domestique" (= ingen eksplicit fraktion → ren rest) — et hak
//     stærkere end tier 3/4's deciderede-svage clamp-vindue, men stadig beskeden.
export const AI_TIER_FRACTIONS = Object.freeze({
  1: Object.freeze({ superstar: 0, star: 0, solid: 0.25 }),
  2: Object.freeze({ superstar: 0, star: 0, solid: 0 }),
});

// Hårdt værdiloft pr. tier (CZ$) — sikkerhedsnet mod #2065-klassen af outliers.
// Garanteres af generateAiRiderBatchWithCap (forkaster + rerruller over loftet),
// IKKE af tierFractions alene (statistik kan ikke garantere et loft).
export const AI_TIER_VALUE_CAP = Object.freeze({ 1: 200000, 2: 100000 });

// AI-trup-størrelse (ejer 2026-06-30: "op til 24 ryttere på holdene"). Adskilt fra
// STARTER_SQUAD (manager-truppen, urørt på 12) — kun AI-holds nye trupper vokser.
// CORE_SIZE uændret (8, race-klar kerne); hele væksten lægges i halen (4→16), så
// AI-holdet får en dyb, divisions-passende bænk uden at ændre kerne-fairness-logikken.
export const AI_SQUAD = Object.freeze({
  CORE_SIZE: STARTER_SQUAD.CORE_SIZE,
  TAIL_SIZE: 16,
  TOTAL_SIZE: STARTER_SQUAD.CORE_SIZE + 16,
});

// Stat-vindue for en given tier — falder tilbage til tier 3 (dagens svage standard)
// for ukendte/fremtidige tiers, så funktionen aldrig kaster på et uventet pool.tier.
// Bruges KUN for tier 3/4 (clamp-vindue-stien); tier 1/2 bruger aiTierFractionsForTier.
export function aiStatWindowsForTier(tier) {
  return AI_TIER_STAT_WINDOWS[tier] || AI_TIER_STAT_WINDOWS[3];
}

// tierFractions for en given tier — null hvis tieren bruger clamp-vindue-stien
// (tier 3/4) i stedet for den ægte arketype-generator.
export function aiTierFractionsForTier(tier) {
  return AI_TIER_FRACTIONS[tier] || null;
}

export function aiValueCapForTier(tier) {
  return AI_TIER_VALUE_CAP[tier] ?? null;
}

// Sikkerhedsnet: beregn værdien + PRIMÆR TYPE LOKALT (samme kæde som
// deriveForRiderIds: seedPhysiologyFromLegacy → deriveAbilities →
// computeRiderTypes → predictBaseValue) FØR en rytter accepteres, og forkast/
// rerul enhver rytter over valueCap ELLER over typeShareCap for sin primære
// type. Garanterer begge grænser uanset tierFractions' statistiske hale (en
// tier-blanding kan IKKE garantere en grænse, kun et sandsynligt gennemsnit).
//
// GENERERER I RUNDER (ikke én ad gangen — 2026-07-01-fix): generateFictionalRiders
// har en GUARANTEED-nationalitets-liste (["CN","JP","KR","CO","DZ","ER"]) der
// sikrer repræsentation af sjældne nationer i EN STOR pulje — men med count=1
// pr. kald bliver "garantien" til HELE resultatet (nationaliteten forreste på
// listen vinder hver gang, den vægtede fordeling kommer aldrig i spil). Ramte
// prod 2026-06-30: alle 300 division-1-ryttere fik nationality_code="CN".
// Generering i runder (batchStørrelse ≥ 10) lader GUARANTEED opføre sig som
// tiltænkt (kun forreste håndfuld nationer i en STOR batch, resten vægtet).
//
// TYPE-DIVERSITET (2026-07-01, ejer-ønske): rytter-type-klassifikatoren
// (riderTypes.js) har en kendt catch-all-skævhed (#1378/#2014 — ~80%+ af en
// tilfældig batch klassificeres som "sprinter", uanset arketype-intention).
// typeShareCap (default 0,4) forhindrer at én type dominerer TRUPPEN — ikke en
// fix af klassifikatoren selv (det er #1378's scope), men et lokalt loft der
// giver reel variation i AI-holdenes trup uden at røre den delte model.
// Returnerer ren INSERT-payload (samme form som buildWeakStarterPool).
// #5443: `valuationModel` er den model cap-gaten prissætter kandidater med.
// Udeladt ⇒ defaulten (v4) — bit-identisk med adfærden før parameteren fandtes.
// Produktionsstien (aiTeamGenerator.js) sender app_config-valget med.
// #5327: `primaryTypeMode` er generatorens primær-type-kilde, læst af kalderen
// fra app_config (primaryTypeModeFlag.js). Default "tier" = uændret adfærd.
export function generateAiRiderBatchWithCap({
  count, tierFractions, valueCap, seed, referenceYear,
  existingFoldedNames = new Set(), generate = generateFictionalRiders,
  typeShareCap = 0.4, maxRounds = 60, valuationModel = null,
  primaryTypeMode = DEFAULT_PRIMARY_TYPE_MODE,
}) {
  const model = valuationModel || defaultValuationModel();
  const accepted = [];
  const typeCounts = new Map();
  const maxPerType = Math.max(1, Math.ceil(count * typeShareCap));
  const usedNames = new Set(existingFoldedNames);
  let attemptSeed = (seed >>> 0);
  let round = 0;
  while (accepted.length < count && round < maxRounds) {
    round++;
    const needed = count - accepted.length;
    const batchSize = Math.max(needed * 6, 30);
    const { riders } = generate({
      seed: attemptSeed, count: batchSize, referenceYear, existingFoldedNames: usedNames, tierFractions,
      primaryTypeMode,
    });
    attemptSeed = (attemptSeed + 104729) >>> 0; // næste rundes seed (primtal-spring)
    for (const candidate of riders) {
      if (accepted.length >= count) break;
      // #5269: FEMTE spejling — fødsels-stien. En kandidat født af spillets egne
      // priors har ingen stat_*, så `deriveAbilities` ville give ham evne 1 hele
      // vejen rundt, en base_value nær bunden, og dermed lade HVER eneste
      // kandidat passere værdiloftet — mens deriveForRiderIds bagefter
      // persisterer hans faktiske (langt højere) evner. Det er nøjagtig
      // #2065-klassen: gaten vurderer en anden rytter end den der lander i DB'en.
      // Målt uden denne linje: en tier-1-rytter med base_value 856.501 mod
      // AI_TIER_VALUE_CAP 200.000.
      const abilities = abilitiesForCandidate(candidate, referenceYear);
      // #3325: TYPES_BASELINE er nu caps-fittet (type = potentiale) — spejler
      // deriveForRiderIds' to-trins kæde (bootstrap-type fra live abilities mod
      // NEUTRAL_BASELINE → ability_caps → ENDELIG type mod TYPES_BASELINE), ellers
      // afviger dette sikkerhedsnets type/værdi fra hvad deriveForRiderIds rent
      // faktisk persisterer bagefter, og loft-garantien (AI_TIER_VALUE_CAP) holder
      // ikke (#2065-klassen).
      //
      // #3570: samme spejling gælder alders-gaten — deriveForRiderIds vælger nu
      // YOUTH_TYPES_BASELINE for < 22-årige AI-kandidater i sin ENDELIGE
      // klassifikation, så sikkerhedsnettet HER skal vælge den samme baseline for
      // den samme rytter, ellers kan en ung AI-rytter passere dette gate mod den
      // GAMLE (voksen) klassifikation og lande over tier-loftet når deriveForRiderIds
      // bagefter reklassificerer den mod ungdoms-baselinen (samme #2065-klasse).
      //
      // #3570/#3588: tredje spejling — deriveForRiderIds former nu caps af et
      // PERSISTERET archetype_draw når rytteren har et, og lader draw'et VINDE
      // over klassifikatoren i den endelige type (resolveRiderTypes). Gaten
      // spejler begge trin.
      //
      // #3606: den dag er nu. toInsertPayload persisterer generatorens træk som
      // `archetype_draw`, så payloaden DENNE funktion returnerer bærer et anlæg —
      // og deriveForRiderIds bygger derfor caps + endelig type af anlægget, ikke
      // af et bootstrap-gæt. Læser gaten ikke det samme anlæg, vurderer den en
      // ANDEN rytter end den der lander i DB'en, og værdiloftet (AI_TIER_VALUE_CAP)
      // holder ikke længere — præcis #2065-klassen. `candidate` er den RÅ
      // generator-record (bærer `_meta`, ikke kolonne-navnet), derfor begge
      // opslag: `_meta.archetypeDraw` for generator-stien, `archetype_draw` for
      // en allerede-payload-formet kandidat (injiceret `generate` i tests).
      const age = computeAge(candidate.birthdate, referenceYear);
      const draw = candidate._meta?.archetypeDraw ?? candidate.archetype_draw;
      const bootstrap = computeRiderTypes(abilities, NEUTRAL_BASELINE);
      const capsSeed = (draw && draw.primary)
        ? { primary: draw.primary, secondary: draw.secondary || null }
        : { primary: bootstrap.primary.key, secondary: bootstrap.secondary.key };
      //
      // #3591: FJERDE spejling — alderen. deriveForRiderIds sender siden PR #3598
      // alderen med, så loftet aftrappes efter peakAge. Denne gate gjorde ikke, og
      // vurderede derfor et for højt loft for enhver kandidat over peak-alderen:
      // den klassificerede og prissatte en ANDEN rytter end den deriveForRiderIds
      // bagefter persisterer — igen #2065-klassen. `age` er allerede regnet ovenfor
      // (den samme værdi gaten bruger til baseline-valg og predictBaseValue).
      //
      // AKSE-FORSKELLEN ER LUKKET (#4876, 6/9): gatens `age` er
      // computeAge(birthdate, referenceYear), og referenceYear defaultede før til
      // LAUNCH_POPULATION.referenceYear (2026 = sæson 1), mens deriveForRiderIds
      // regner ageForSeason(birthdate, AKTIV sæson). Fra sæson 2 var de to derfor
      // ét år fra hinanden, og gaten prissatte en ANDEN rytter end den der siden
      // blev persisteret. Begge allokerings-indgange (allocateStarterSquadForTeam
      // + runStarterSquadAllocation) udleder nu referenceYear af den AKTIVE sæson
      // via seasonReferenceYear(), så denne gate og derive-kæden står på samme
      // alders-akse. Kalder man med et EKSPLICIT referenceYear (harnesses,
      // fixtures, launch-replay), gælder den akse i stedet — så divergensen kan
      // kun genopstå bevidst.
      const caps = buildCapsForRider(abilities, { potentiale: candidate.potentiale, age }, capsSeed.primary, capsSeed.secondary);
      const { primary } = resolveRiderTypes(draw, caps, selectTypesBaseline(age, TYPES_BASELINE, YOUTH_TYPES_BASELINE));
      // v4 kræver alder (candidate bærer allerede potentiale fra generatoren).
      const value = predictBaseValue(
        { ...candidate, primary_type: primary.key, age },
        abilities,
        model
      );
      const withinValueCap = value == null || valueCap == null || value <= valueCap;
      const withinTypeCap = (typeCounts.get(primary.key) || 0) < maxPerType;
      if (withinValueCap && withinTypeCap) {
        usedNames.add(foldNameNordic(`${candidate.firstname} ${candidate.lastname}`));
        typeCounts.set(primary.key, (typeCounts.get(primary.key) || 0) + 1);
        accepted.push(candidate);
      }
    }
  }
  if (accepted.length < count) {
    throw new Error(`generateAiRiderBatchWithCap: only ${accepted.length}/${count} riders under cap ${valueCap} after ${round} rounds`);
  }
  return toInsertPayload(accepted.slice(0, count));
}

// #4455: fødselsår-udtrækket kommer fra SSOT'en, så denne kopi ikke kan divergere.
// Returværdien er BEVIDST NaN (ikke null) ved ugyldig fødselsdato: `age` bruges i
// numeriske gates herover, og `NaN <= x` er false mens `null <= x` er true — et skift
// til null ville lydløst lukke ugyldige ryttere gennem alders-gaten.
export function computeAge(birthdate, referenceYear) {
  const year = birthYearFrom(birthdate);
  return year === null ? Number.NaN : referenceYear - year;
}

// Deterministisk 32-bit hash af en streng (FNV-1a). Bruges til at udlede et
// PER-HOLD seed for single-team-allokeringen, så to nye hold IKKE får identiske
// trupper, men hvert hold stadig er reproducerbart (samme teamId+seed → samme
// ryttere). team_id er en UUID → bredt hash-domæne.
export function hashStringToSeed(str) {
  let h = 0x811c9dc5;
  const s = String(str ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Per-hold seed: basis-seed XOR hash(teamId), holdt i 32-bit. Determinisk +
// hold-unik → varierede men reproducerbare start-trupper på tværs af nye hold.
export function deriveTeamSeed(baseSeed, teamId) {
  return ((baseSeed >>> 0) ^ hashStringToSeed(teamId)) >>> 0;
}

function seededShuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Snake-draft op til perTeam pr. hold; stopper hvis pool tømmes. Returnerer antal brugt.
function snakeDraft(sortedDesc, teamIds, perTeam, assignments, totals) {
  let idx = 0;
  for (let round = 0; round < perTeam; round++) {
    const order = round % 2 === 0 ? teamIds : [...teamIds].reverse();
    for (const t of order) {
      if (idx >= sortedDesc.length) return idx;
      assignments[t].push(sortedDesc[idx].id);
      totals[t] += sortedDesc[idx].base_value || 0;
      idx++;
    }
  }
  return idx;
}

export function allocateStarterSquads(pool, teamIds, {
  seed = LAUNCH_POPULATION.seed,
  starCutoffFraction = STARTER_SQUAD.STAR_CUTOFF_FRACTION,
} = {}) {
  const C = STARTER_SQUAD;
  const rng = makeRng(seed);

  // starCutoffFraction = 0 (svag #1487-pulje): hele puljen er allerede domestikker,
  // så der er ingen stjerner at holde tilbage → alle er eligible.
  const byValueDesc = [...pool].sort((a, b) => (b.base_value || 0) - (a.base_value || 0));
  const starCount = Math.floor(pool.length * starCutoffFraction);
  const stars = new Set(byValueDesc.slice(0, starCount).map((r) => r.id));
  const eligible = pool.filter((r) => !stars.has(r.id));

  const isYoung = (r) =>
    r.age >= C.YOUNG_AGE_MIN && r.age <= C.YOUNG_AGE_MAX && (r.potentiale || 0) >= C.YOUNG_POTENTIAL_MIN;
  const youngIds = new Set(eligible.filter(isYoung).map((r) => r.id));

  // Shuffle (fairness inden for værdi-bånd) → sortér desc for snake-balancering.
  const prep = (arr) => seededShuffle(arr, rng).sort((a, b) => (b.base_value || 0) - (a.base_value || 0));
  const youngPool = prep(eligible.filter((r) => youngIds.has(r.id)));
  const domPool = prep(eligible.filter((r) => !youngIds.has(r.id)));

  const assignments = Object.fromEntries(teamIds.map((t) => [t, []]));
  const totals = Object.fromEntries(teamIds.map((t) => [t, 0]));

  const yUsed = snakeDraft(youngPool, teamIds, C.YOUTH_PER_TEAM, assignments, totals);
  const dUsed = snakeDraft(domPool, teamIds, C.DOMESTIQUE_PER_TEAM, assignments, totals);

  // Top-up: hvis en pool er for lille, fyld resterende slots fra den anden (stadig u. stjerner).
  const leftover = [...youngPool.slice(yUsed), ...domPool.slice(dUsed)]
    .sort((a, b) => (b.base_value || 0) - (a.base_value || 0));
  let li = 0;
  for (const t of teamIds) {
    while (assignments[t].length < C.CORE_SIZE && li < leftover.length) {
      assignments[t].push(leftover[li].id);
      totals[t] += leftover[li].base_value || 0;
      li++;
    }
  }

  const assignedIds = new Set(teamIds.flatMap((t) => assignments[t]));
  const leftToMarket = pool.filter((r) => !assignedIds.has(r.id)).map((r) => r.id);
  const squadTotals = teamIds.map((t) => totals[t]);
  const stats = {
    minSquadBaseValue: squadTotals.length ? Math.min(...squadTotals) : 0,
    maxSquadBaseValue: squadTotals.length ? Math.max(...squadTotals) : 0,
    fairnessTolerance: (squadTotals.length ? Math.max(...squadTotals) : 0) * C.FAIRNESS_TOLERANCE_FRACTION,
  };
  return { assignments, leftToMarket, stats };
}

// Race-hub 0c: snake-draft af den svage HALE (perTeam pr. hold) fra en separat
// hale-pulje. Adskilt fra allocateStarterSquads (kernen) så kernens fairness/
// stjerne-logik er urørt; halen er flade domestiques (ingen unge, ingen stjerner)
// → ren base_value-balanceret snake-draft. Determinisk (seeded shuffle inden for
// værdi-bånd → sortér desc → snake).
export function distributeTailRiders(tailPool, teamIds, perTeam, { seed = LAUNCH_POPULATION.seed } = {}) {
  const rng = makeRng(seed);
  const prepped = seededShuffle(tailPool, rng).sort((a, b) => (b.base_value || 0) - (a.base_value || 0));
  const tailAssignments = Object.fromEntries(teamIds.map((t) => [t, []]));
  const totals = Object.fromEntries(teamIds.map((t) => [t, 0]));
  const used = snakeDraft(prepped, teamIds, perTeam, tailAssignments, totals);
  const leftToMarket = prepped.slice(used).map((r) => r.id);
  return { tailAssignments, leftToMarket };
}

const WRITE_CONCURRENCY = 25;
const INSERT_BATCH = 500;

// #1487: byg en dedikeret SVAG start-pool (in-memory). Genbruger den ægte generator
// (typer/demografi/potentiale/alder bevares) og clamper KUN stat-felterne ind i
// vinduet før derivation → lave afledte styrke-evner. Returnerer ren INSERT-payload
// (pcm_id null, intet id/base_value — DB/derive ejer dem).
// #5327: `primaryTypeMode` sendes uændret til generatoren (default "tier").
// #7560: `fillCapMode` = "scaled" persisterer den skalerede fødselsklemme på
// rytteren (archetype_draw.fill_cap, se abilityDerivation.applyAbilityCap).
// Default "min" = den historiske klemme, bit-identisk payload som før.
export function buildWeakStarterPool({
  count,
  seed,
  referenceYear,
  existingFoldedNames = new Set(),
  window = STARTER_POOL_STAT_WINDOW,
  generate = generateFictionalRiders,
  primaryTypeMode = DEFAULT_PRIMARY_TYPE_MODE,
  fillCapMode = "min",
}) {
  const { riders } = generate({ seed, count, referenceYear, existingFoldedNames, primaryTypeMode });
  // #5269: stat-vinduet oversat til et EVNE-loft. Den gamle sti klemte
  // stat-felterne FØR derivationen; på own-priors-stien findes de felter ikke,
  // så loftet skal ligge dér hvor evnerne fødes — og det skal PERSISTERES
  // (archetype_draw.birth.cap), ellers ville en re-derive (riderDeriveHealSweep
  // #1673) genoplive en uklemt profil. Oversættelsen er den samme lineære
  // afbildning PCM-stats altid har haft: evne = (stat − 50) · 98/35 + 1.
  const windowAbilityCap = Math.round(statLevelToAbility(window.hi));
  const clamped = riders.map((r) => {
    const ownPriors = Boolean(r._meta?.archetypeDraw?.birth);
    const stats = {};
    if (!ownPriors) {
      for (const k of STAT_KEYS) stats[k] = Math.max(window.lo, Math.min(window.hi, r[k]));
    }
    // #4311 (ejer-beslutning 27/8): klem ogsaa potentiale — hidden_potential afledes
    // af potentiale, ikke stats, og ville ellers laekke uden om stat-klemmen ovenfor.
    const potentiale = Number.isFinite(r.potentiale)
      ? Math.min(FILL_TAIL_MAX_POTENTIALE, r.potentiale)
      : r.potentiale;
    if (!ownPriors) return { ...r, ...stats, potentiale };
    return {
      ...r,
      potentiale,
      _meta: { ...r._meta, archetypeDraw: withBirthAbilityCap(r._meta.archetypeDraw, windowAbilityCap) },
    };
  });
  const payload = toInsertPayload(clamped);
  // #4311: generation_tag markoerer fyld-ryttere saa deriveAbilities (abilityDerivation.js)
  // kan klemme de evner der IKKE er stat-drevne (tactics = alder, hidden_potential =
  // potentiale). toInsertPayload kender ikke feltet (kun archetype_draw) — saet EFTER.
  const scaled = fillCapMode === FILL_CAP_MODE_SCALED;
  return payload.map((r) => ({
    ...r,
    ...(scaled && r.archetype_draw ? { archetype_draw: withScaledFillCap(r.archetype_draw) } : {}),
    generation_tag: FILL_TAIL_GENERATION_TAG,
  }));
}

// Navne-unikhed mod ALLE eksisterende ryttere (den svage pulje genereres separat
// fra markeds-pyramiden → må ikke kollidere på navn, jf. PCM-import-fælden i #669).
async function fetchExistingFoldedNames(supabase) {
  const existing = await fetchAllRows(() =>
    supabase.from("riders").select("firstname, lastname").order("id"));
  return new Set(existing.map((r) => foldNameNordic(`${r.firstname} ${r.lastname}`)));
}

// DELT KERNE (relaunch + single-team): indsæt en svag pulje, kør hele derive-kæden
// (data-hale-garanti: physiology→abilities→type→base_value) og læs base_value +
// demografi tilbage som allokerings-pulje. Begge call-sites MÅ bruge denne, så
// start-truppernes balance ikke kan drifte mellem batch- og single-varianten.
async function insertDeriveAndReadPool(supabase, poolPayload, { referenceYear, derive }) {
  // 1) Indsæt svag pulje, fang DB-genererede id'er.
  const insertedIds = [];
  for (let i = 0; i < poolPayload.length; i += INSERT_BATCH) {
    const batch = poolPayload.slice(i, i + INSERT_BATCH);
    const { data, error } = await supabase.from("riders").insert(batch).select("id");
    if (error) throw new Error(`weak-pool insert ved ${i}: ${error.message}`);
    insertedIds.push(...(data || []).map((r) => r.id));
  }

  // 2) Data-hale-garanti: physiology→abilities→type→base_value for de nye ryttere.
  await derive(supabase, insertedIds, { dryRun: false });

  // 3) Læs base_value (+ alder/potentiale/current_production_value) tilbage →
  //    allokerings-pulje. current_production_value skrives af derive-kæden
  //    (deriveForRiderIds) og er #2894/#2902's grundlag for salary-beregningen.
  const rows = await fetchAllRows(() =>
    supabase.from("riders").select("id, birthdate, potentiale, base_value, current_production_value").in("id", insertedIds).order("id"));
  return rows.map((r) => ({
    id: r.id,
    age: computeAge(r.birthdate, referenceYear),
    potentiale: r.potentiale,
    base_value: r.base_value,
    current_production_value: r.current_production_value,
  }));
}

// DELT KERNE: skriv patch (team_id + #2894/#2902 kontrakt-felter) på de allokerede
// ryttere (concurrency-bounded). Generisk over patch-formen (id + resten af
// nøglerne) så samme skrive-runde dækker team_id-tildeling OG kontrakt-seeding —
// ét round-trip pr. rytter i stedet for to.
async function writeTeamAssignments(supabase, pairs) {
  let assigned = 0;
  for (let i = 0; i < pairs.length; i += WRITE_CONCURRENCY) {
    const batch = pairs.slice(i, i + WRITE_CONCURRENCY);
    await Promise.all(batch.map(({ id, ...patch }) =>
      supabase.from("riders").update(patch).eq("id", id).then(({ error }) => {
        if (error) throw new Error(`assign ${id}: ${error.message}`);
      })));
    assigned += batch.length;
  }
  return assigned;
}

// #2894/#2902: aktiv sæson-number — anker for contract_end_season. Spejler
// opslaget i contractSeed.runContractSeed / backfillCores.activeSeasonNumber (ÉN
// linje duplikeret pr. modul er den eksisterende konvention her frem for en delt
// cross-modul-afhængighed for et enkelt select). Læses LIVE, aldrig hardcodet.
// #7138 (ejer 26/11): i sæsonpausen er den kommende sæson ankeret, ikke sæson 1.
async function fetchActiveSeasonNumber(supabase) {
  return resolveContractSeasonNumber(supabase);
}

// #2894/#2902 root-cause-fix: start-trup-allokeringen skrev historisk KUN team_id —
// salary/contract_length/contract_end_season forblev NULL for evigt (1.326 ryttere/
// 138 hold pr. 25/7, ~1 nyt hold/dag). Denne helper sætter kontrakt-felterne EFTER
// derive (current_production_value findes først når derive-kæden har kørt) via
// SAMME formel/PRNG-konventioner som contractSeed.js' "andre ejede hold: blandet
// 1-3"-gren (runContractSeed non-founder-sti), MEN #3037 forward-guard: brug
// pickStarterContractLength (seeded rng, min. 2 — se contractSeed.js) i stedet for
// pickContractLength, så en START-kontrakt aldrig ender ved holdets egen
// allokerings-sæson og bliver frigivet ved næste sæsonovergang. +
// computeFrozenSalary (current_production_value × den globale sats, #3989) +
// computeContractEndSeason (startSeason + length - 1). Genbruger de eksporterede
// pure helpers direkte — duplikerer ALDRIG formlen.
function starterContractFields(rider, startSeason, rng) {
  return {
    salary: computeFrozenSalary({ current_production_value: rider.current_production_value }),
    ...cappedContractTerm(startSeason, pickStarterContractLength(rng)),
  };
}

async function applyContractFieldsForRiders(supabase, riderIds, { startSeason, rng }) {
  if (!riderIds || riderIds.length === 0) return 0;
  const rows = await fetchAllRows(() =>
    supabase.from("riders").select("id, current_production_value").in("id", riderIds).order("id"));
  let applied = 0;
  for (let i = 0; i < rows.length; i += WRITE_CONCURRENCY) {
    const batch = rows.slice(i, i + WRITE_CONCURRENCY);
    await Promise.all(batch.map((r) => {
      const patch = starterContractFields(r, startSeason, rng);
      return supabase.from("riders").update(patch).eq("id", r.id).then(({ error }) => {
        if (error) throw new Error(`contract-fields ${r.id}: ${error.message}`);
      });
    }));
    applied += batch.length;
  }
  return applied;
}

// Rytter-id'er på et hold (rækkefølge-stabil). Single-team-bootstrap bruger den
// til at afgøre om et markør-NULL hold mangler/har en delvis start-trup.
async function listTeamRiderIds(supabase, teamId) {
  const rows = await fetchAllRows(() =>
    supabase.from("riders").select("id").eq("team_id", teamId).order("id"));
  return rows.map((r) => r.id);
}

// Slet ryttere (concurrency-bounded). Bruges KUN til at rydde en delvis/ufuldstændig
// start-trup på et markør-NULL hold før en ren re-allokering (yderst sjælden sti —
// kræver en delvis-insert, som det ene batch-insert nedenfor gør næsten umulig).
async function deleteRiders(supabase, ids) {
  for (let i = 0; i < ids.length; i += WRITE_CONCURRENCY) {
    const batch = ids.slice(i, i + WRITE_CONCURRENCY);
    await Promise.all(batch.map((id) =>
      supabase.from("riders").delete().eq("id", id).then(({ error }) => {
        if (error) throw new Error(`delete partial starter ${id}: ${error.message}`);
      })));
  }
}

// #1563-markør: "fik dette hold nogensinde sin start-trup?" (teams.starter_squad_allocated_at).
// SANDHEDEN for idempotens — IKKE rytter-antallet — så et hold der selv har solgt
// ned under 8 aldrig får gratis ryttere. Service-role-managed (api.js + cron).
// #2894/#2902: samme række giver også holdets division (kontrakt-løn-satsen) —
// ÉT ekstra select-felt, intet ekstra round-trip.
// #3989: `division` blev kun læst herfra for at slå løn-satsen op. Satsen er
// global, så markøren henter kun sit eget felt nu.
async function readSquadMarker(supabase, teamId) {
  const { data, error } = await supabase
    .from("teams").select("starter_squad_allocated_at").eq("id", teamId).single();
  if (error) throw new Error(`read starter-squad marker ${teamId}: ${error.message}`);
  return { allocatedAt: data?.starter_squad_allocated_at ?? null };
}

async function setSquadMarker(supabase, teamId, nowIso) {
  const { error } = await supabase
    .from("teams").update({ starter_squad_allocated_at: nowIso }).eq("id", teamId);
  if (error) throw new Error(`set starter-squad marker ${teamId}: ${error.message}`);
}

// #1563/race-hub 0c: indsæt en frisk svag TOTAL_SIZE-pulje (8 kerne [50,57] + 4
// hale [50,52]) DIREKTE med team_id sat (ikke team_id=null + separat assign-skridt).
// Det lukker orphan-vinduet: fejler noget efter insert, er rytterne EJET (ikke
// ejerløse i markedet), og en re-derive heler dem. Genbruger den svage pulje-mekanik
// (#1487) + derive-kæden (data-hale).
async function insertWeakSquadForTeam(supabase, teamId, {
  seed, referenceYear, generate, derive, startSeason, contractRng, primaryTypeMode,
}) {
  const existingFoldedNames = await fetchExistingFoldedNames(supabase);
  // Per-hold seed: basis-offset (+1487, samme som relaunch) XOR hash(teamId).
  // Eget seed-offset pr. tier (kerne vs hale) → distinkte pools.
  const coreSeed = deriveTeamSeed((seed + 1487) >>> 0, teamId);
  const tailSeed = deriveTeamSeed((seed + 1487 + 7) >>> 0, teamId);
  const corePayload = buildWeakStarterPool({
    count: STARTER_SQUAD.CORE_SIZE, seed: coreSeed, referenceYear, existingFoldedNames,
    window: STARTER_POOL_STAT_WINDOW, generate, primaryTypeMode, fillCapMode: FILL_CAP_MODE_SCALED,
  }).map((r) => ({ ...r, team_id: teamId }));
  const tailPayload = buildWeakStarterPool({
    count: STARTER_SQUAD.TAIL_SIZE, seed: tailSeed, referenceYear, existingFoldedNames,
    window: STARTER_TAIL_STAT_WINDOW, generate, primaryTypeMode, fillCapMode: FILL_CAP_MODE_SCALED,
  }).map((r) => ({ ...r, team_id: teamId }));
  const poolPayload = [...corePayload, ...tailPayload];

  const insertedIds = [];
  for (let i = 0; i < poolPayload.length; i += INSERT_BATCH) {
    const batch = poolPayload.slice(i, i + INSERT_BATCH);
    const { data, error } = await supabase.from("riders").insert(batch).select("id");
    if (error) throw new Error(`starter-squad insert ${teamId} ved ${i}: ${error.message}`);
    insertedIds.push(...(data || []).map((r) => r.id));
  }

  // Data-hale-garanti: physiology→abilities→type→base_value for de nye ryttere.
  await derive(supabase, insertedIds, { dryRun: false });
  // #2894/#2902: kontrakt-felter (salary/contract_length/contract_end_season) —
  // KRÆVER current_production_value, som først findes efter derive ovenfor.
  await applyContractFieldsForRiders(supabase, insertedIds, { startSeason, rng: contractRng });
  return insertedIds;
}

// Comeback fills from the same weak pool as the playable core of a new team.
export async function prepareComebackStarterRiders(supabase, { teamId, seasonNumber, returnedAt }) {
  const existingFoldedNames = await fetchExistingFoldedNames(supabase);
  const primaryTypeMode = await readPrimaryTypeMode(supabase);
  const seed = deriveTeamSeed((Date.parse(returnedAt) + LAUNCH_POPULATION.seed) >>> 0, teamId);
  const riders = buildWeakStarterPool({
    count: STARTER_SQUAD.CORE_SIZE,
    seed,
    referenceYear: seasonReferenceYear(seasonNumber),
    existingFoldedNames,
    primaryTypeMode,
    fillCapMode: FILL_CAP_MODE_SCALED,
  }).map((rider) => ({ ...rider, id: randomUUID() }));
  const { profiles, abilities, riderUpdates } = await deriveNewRiderRows(supabase, riders, {
    seasonNumber,
    now: returnedAt,
  });
  const contractRng = makeRng((seed + 2894) >>> 0);
  return riders.map((rider, index) => {
    const update = riderUpdates[index];
    if (update.base_value == null || update.current_production_value == null) {
      throw new Error("Comeback starter valuation failed");
    }
    const role = bestRoleForAbilities(abilities[index], {
      primaryType: update.primary_type,
      secondaryType: update.secondary_type,
    });
    return {
      rider: { ...rider, ...update, ...role, ...starterContractFields(update, seasonNumber, contractRng) },
      profile: profiles[index],
      abilities: abilities[index],
    };
  });
}

// #1560/#1563 — SINGLE-TEAM-allokering, robust mod delvis/transient fejl.
// Et NYT hold (oprettet efter relaunch via den normale signup-flow) får en spilbar
// start-trup fra SAMME svage pulje-mekanik (#1487) som relaunch-holdene. Synkron ved
// signup → holdet er aldrig tomt før responsen; en self-heal-sweep
// (runStarterSquadHealSweep) reparerer hold hvis selve signup-allokeringen fejlede.
//
//   • Per-hold seed (deriveTeamSeed) → varierede men reproducerbare trupper.
//   • Idempotens på MARKØREN starter_squad_allocated_at (#1563), IKKE rytter-antal:
//     markør sat → no-op (også hvis ejeren selv har solgt ned under 8 → ingen
//     gratis-trup-exploit). Markør NULL = bootstrap aldrig fuldført → alle holdets
//     nuværende ryttere (0-12) stammer fra et ufuldstændigt forsøg → bring til præcis
//     TOTAL_SIZE (8 kerne + 4 hale) derive'de ryttere + sæt markøren.
//   • insert-med-team_id → intet orphan-vindue ved fejl.
export async function allocateStarterSquadForTeam(supabase, teamId, {
  // #4876: referenceYear defaultede til LAUNCH_POPULATION.referenceYear (2026 =
  // sæson 1) — se ALDERS-AKSEN herunder. null = "udled af den aktive sæson".
  referenceYear = null,
  seed = LAUNCH_POPULATION.seed,
  generate = generateFictionalRiders,
  derive = deriveForRiderIds,
  now = () => new Date(),
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId) throw new Error("teamId required");

  const { allocatedAt: marker } = await readSquadMarker(supabase, teamId);
  if (marker) {
    return { teamId, skipped: "already-allocated", allocatedAt: marker, assigned: 0 };
  }

  const existingIds = await listTeamRiderIds(supabase, teamId);
  const n = existingIds.length;
  const SIZE = STARTER_SQUAD.TOTAL_SIZE;

  // #2894/#2902: aktiv sæson (contract_end_season-anker) + en per-hold deterministisk
  // rng til pickContractLength — eget seed-offset (adskilt fra pulje-generatorens),
  // så to uafhængige, reproducerbare tilfældighedskilder ikke deler tilstand.
  const startSeason = await fetchActiveSeasonNumber(supabase);
  const contractRng = makeRng(deriveTeamSeed((seed + 2894) >>> 0, teamId));

  // ── ALDERS-AKSEN (#4876) ────────────────────────────────────────────────────
  // Generatoren klamper alderen til [18, 39] MOD referenceYear
  // (fictionalRiderGenerator.buildDemographics: birthYear = referenceYear − age).
  // Med det gamle default (2026) betød "39" i sæson 3 en SÆSON-alder på 41 —
  // to år over generatorens eget loft og ét år over spillets garanterede
  // pensionsalder (40, PROGRESSION_CONFIG.retirement.guaranteedAge). Målt i prod
  // 6/9: 7 menneskehold havde fået en start-trup-rytter på 40-41, som alle
  // pensioneres ved sæsonskiftet — og den ene på 41 kunne slet ikke værdisættes
  // (#4876-loopet). startSeason er allerede hentet ovenfor, så den rigtige akse
  // koster ingen ekstra rundtur. SSOT for formlen: riderSeasonAge.js.
  const poolReferenceYear = referenceYear ?? seasonReferenceYear(startSeason);

  // #5327: kontakten læses ÉN gang pr. allokering, så kerne og hale altid
  // genereres med samme primær-type-kilde (et flip midt imellem kan ikke give
  // et hold med to forskellige kilder). Slukket/ulæselig = "tier" = uændret.
  const primaryTypeMode = await readPrimaryTypeMode(supabase);

  let assigned;
  let recovered = null;
  let squadIds = [];
  if (n === 0) {
    const ids = await insertWeakSquadForTeam(supabase, teamId, {
      seed, referenceYear: poolReferenceYear, generate, derive, startSeason, contractRng, primaryTypeMode,
    });
    assigned = ids.length;
    squadIds = ids;
  } else if (n === SIZE) {
    // Insert lykkedes sidst, men derive/markør fejlede → re-derive (idempotent) + markér.
    await derive(supabase, existingIds, { dryRun: false });
    await applyContractFieldsForRiders(supabase, existingIds, { startSeason, rng: contractRng });
    assigned = n;
    squadIds = existingIds;
    recovered = "re-derived";
  } else if (n > SIZE) {
    // n>SIZE kan IKKE være et halvt signup-forsøg — bootstrappen indsætter præcis
    // SIZE ryttere i ét batch. Et markør-NULL hold med FLERE ryttere hører derfor
    // til en anden sti (CYCLINGZONE-42: AI-fyld, hvis trup er AI_SQUAD-stor). Kast
    // i stedet for at slette: den gamle else-gren tog n>SIZE med og ville rydde HELE
    // truppen for at bygge en 12-mands manager-trup i stedet.
    throw new Error(
      `starter-squad bootstrap ${teamId}: ${n} ryttere > forventet ${SIZE} — ikke et delvist signup-forsøg, nægter at slette truppen`
    );
  } else {
    // 0<n<SIZE: en yderst sjælden delvis-insert. Ryd det halve forsøg + re-allokér rent.
    await deleteRiders(supabase, existingIds);
    const ids = await insertWeakSquadForTeam(supabase, teamId, {
      seed, referenceYear: poolReferenceYear, generate, derive, startSeason, contractRng, primaryTypeMode,
    });
    assigned = ids.length;
    squadIds = ids;
    recovered = "cleaned-partial";
  }

  // #7560 sidefund: bedste-rolle-cachen skrives ved fødslen, ikke først ved
  // næste søndags værdi-sweep (samme regel som sweepen, så den er en no-op).
  // Efter grenene og FØR markøren: fejler skridtet, står markøren NULL, og
  // næste forsøg (re-derive-grenen) skriver cachen igen.
  await writeBestRoleCacheForRiders(supabase, squadIds);
  await setSquadMarker(supabase, teamId, now().toISOString());
  return { teamId, assigned, ...(recovered ? { recovered } : {}) };
}

// DB-wrapper (#1487 approach B): generér en dedikeret svag pulje (N×CORE_SIZE),
// indsæt den, kør hele derive-kæden (data-hale-garanti: physiology→abilities→type→
// base_value), allokér til holdene og skriv team_id. Markeds-pyramiden (de 800)
// røres IKKE — den forbliver fuldt fri til auktionen.
export async function runStarterSquadAllocation(supabase, {
  dryRun = true,
  seed = LAUNCH_POPULATION.seed,
  // #4876: null = udled af den aktive sæson (samme akse som
  // allocateStarterSquadForTeam — se ALDERS-AKSEN dér). Ved launch/replay er
  // sæson 1 aktiv, så defaulten giver 2026 præcis som før.
  referenceYear = null,
  getManagerTeams,
  deps = {},
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const d = { generate: generateFictionalRiders, derive: deriveForRiderIds, ...deps };

  // Hentes FØR pool-bygningen (og dermed også i dry-run), fordi
  // buildWeakStarterPool nedenfor har brug for aksen. Samme aktive sæson bruges
  // længere nede som contract_end_season-anker (#2894/#2902).
  const startSeason = await fetchActiveSeasonNumber(supabase);
  const poolReferenceYear = referenceYear ?? seasonReferenceYear(startSeason);

  let teams;
  if (getManagerTeams) {
    teams = await getManagerTeams(supabase);
  } else {
    const { getBetaManagerTeams } = await import("./betaResetService.js");
    teams = await getBetaManagerTeams(supabase);
  }
  const teamIds = teams.map((t) => t.id).filter(Boolean);
  const corePerPool = teamIds.length * STARTER_SQUAD.CORE_SIZE;
  const tailPerPool = teamIds.length * STARTER_SQUAD.TAIL_SIZE;

  const existingFoldedNames = await fetchExistingFoldedNames(supabase);

  // #5327: ÉN læsning for hele kørslen (kerne- og hale-puljen), også i dry-run,
  // så tørkørslen viser den kilde en rigtig kørsel ville bruge.
  const primaryTypeMode = await readPrimaryTypeMode(supabase);

  // To svage pools: kerne [50,57] + hale [50,52]. Eget seed-offset pr. pulje.
  const corePayload = buildWeakStarterPool({
    count: corePerPool, seed: (seed + 1487) >>> 0, referenceYear: poolReferenceYear,
    existingFoldedNames, window: STARTER_POOL_STAT_WINDOW, generate: d.generate, primaryTypeMode,
  });
  const tailPayload = buildWeakStarterPool({
    count: tailPerPool, seed: (seed + 1487 + 7) >>> 0, referenceYear: poolReferenceYear,
    existingFoldedNames, window: STARTER_TAIL_STAT_WINDOW, generate: d.generate, primaryTypeMode,
  });

  if (dryRun) {
    return {
      dryRun: true, teams: teamIds.length, poolSize: corePerPool + tailPerPool, assigned: 0,
      toAssign: corePerPool + tailPerPool, primaryTypeMode,
    };
  }

  // Delt kerne: insert → derive (data-hale) → læs allokerings-pulje tilbage (begge pools).
  const corePool = await insertDeriveAndReadPool(supabase, corePayload, { referenceYear: poolReferenceYear, derive: d.derive });
  const tailPool = await insertDeriveAndReadPool(supabase, tailPayload, { referenceYear: poolReferenceYear, derive: d.derive });

  // Kerne: 4 unge + 4 kerne-dom (starCutoffFraction 0 — hele puljen er svag).
  const { assignments, leftToMarket, stats } = allocateStarterSquads(corePool, teamIds, { seed, starCutoffFraction: 0 });
  // Hale: 4 ekstra-svage dom pr. hold.
  const { tailAssignments } = distributeTailRiders(tailPool, teamIds, STARTER_SQUAD.TAIL_SIZE, { seed });
  for (const t of teamIds) assignments[t].push(...tailAssignments[t]);

  // #2894/#2902: kontrakt-felter kræver aktiv sæson + hver managers division —
  // SAMME formel/PRNG-konventioner som contractSeed.js' non-founder-gren, MEN
  // #3037: pickStarterContractLength (min. 2) i stedet for pickContractLength —
  // denne pulje ER en start-trup-allokering (launch/relaunch), så samme
  // forward-guard mod øjeblikkelig frigivelse ved næste sæsonovergang gælder her.
  // startSeason er allerede hentet øverst (#4876 flyttede opslaget derop, fordi
  // alders-aksen har brug for den FØR pools bygges) — ét opslag, ikke to.
  // #3989: teams-opslaget her hentede kun `division` til løn-satsen. Satsen er
  // global, så hele opslaget er væk — allokeringen læser ikke længere teams.
  const cpvById = new Map([...corePool, ...tailPool].map((r) => [r.id, r.current_production_value]));
  const contractRng = makeRng((seed + 2894) >>> 0);

  const pairs = Object.entries(assignments).flatMap(([teamId, ids]) =>
    ids.map((id) => {
      const length = pickStarterContractLength(contractRng);
      return {
        id,
        team_id: teamId,
        salary: computeFrozenSalary({ current_production_value: cpvById.get(id) }),
        ...cappedContractTerm(startSeason, length),
      };
    }));

  // Skriv team_id + kontrakt-felter (delt kerne, ét round-trip pr. rytter).
  const assigned = await writeTeamAssignments(supabase, pairs);

  // #1563: markér holdene som start-trup-allokeret, så self-heal-sweep'en og
  // single-team-bootstrappen ALDRIG re-allokerer dem (markør = sandhed). Uden det
  // ville et forever-relaunch-hold (markør NULL fra denne sti) blive "healet" af
  // sweep'en. Best-effort pr. hold — en fejl her efterlader holdet med sin trup,
  // og sweep'en re-deriver det blot (idempotent), så det må aldrig fejle relaunchen.
  const nowIso = new Date().toISOString();
  await Promise.all(teamIds.map((teamId) =>
    setSquadMarker(supabase, teamId, nowIso).catch((err) => {
      console.error(`[runStarterSquadAllocation] markér ${teamId} fejlede:`, err?.message || err);
    })));

  return {
    dryRun: false, teams: teamIds.length, poolSize: corePool.length + tailPool.length, assigned,
    leftToMarket: leftToMarket.length, stats, primaryTypeMode,
  };
}
