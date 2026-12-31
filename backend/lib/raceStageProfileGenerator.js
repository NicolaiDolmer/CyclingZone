// Race Engine light-motor (#1102), slice 1 — deterministisk stage-profil-generator.
//
// Eneste sandhedskilde for hvordan et løb får sine etaper + terræn. Ren funktion:
//   (race, {seed}) → [{ stage_number, profile_type, finale_type, demand_vector }]
// Ingen DB/fs. backend/scripts/backfillRaceStageProfiles.js persisterer output i
// race_stage_profiles; race-simulatoren (slice 2) scorer rider_derived_abilities
// mod demand_vector.
//
// Determinisme: seed = stableSeed(seedIdentityFor(race)) (override via opts.seed i
// test), kørt gennem makeRng (mulberry32, genbrugt fra fictionalRiderGenerator.js).
// Seed-NØGLEN er løbets VIRKELIGE identitet (external_id), IKKE den per-pulje/
// per-sæson races-række (race.id): det SAMME rigtige løb skal have det SAMME
// parcours i alle en divisions parallelle puljer ("Division 3 kører samme løb")
// og på tværs af kalender-rebuilds. v1 seedede på race.id, så hver pulje fik sit
// EGET tilfældige parcours i nominelt samme løb (urimeligt for kryds-pulje-
// sammenligning/oprykning) — rettet i v2.
//
// demand_vector: normaliserede vægte (sum 1.0) over de 10 rider_derived_abilities-
// kolonner + 'randomness' (variations-skalar brugt af simulatoren). Vægtene er
// launch-defaults — centraliseret her, så de er ÉT sted at tune.

import { makeRng } from "./fictionalRiderGenerator.js";
import { attachRoute, attachRouteS5, regionOf, S5_SUMMIT_CATEGORIES, S5_FINISH_RAMPS, deriveTerrainType } from "./raceRouteGenerator.js";
import { RACE_IDENTITY_TYPES, validateSignature, validateAuthoredRoute } from "./raceIdentityTypes.js";
import { seasonSeedSuffix } from "./raceSeedAxis.js";
import { orderWeightsFor, OPENING_VARIETY_CHANCE, OPENING_VARIETY_CANDIDATES } from "./raceStageOrderProfiles.js";
import { attachSegmentsAndWeather } from "./routeSegments.js";
import { buildElevationProfile, elevationSeedKey } from "./routeElevationProfile.js";
import { GRAND_TOUR_MIN_STAGES } from "./grandTourRestDays.js";
import { isAscendingOrder, REAL_STAGE_RACES, positionBucket, coarseClassOf } from "./stageOrderVariationGate.js";
import { STAGE_PROFILE_TYPES, STAGE_FINALE_TYPES, TERRAIN_TYPES, FINISH_MATRIX, withS5ProfilePlaceholders, canonicalFinaleType, isFinishAllowed, roadFinishWeightsFor, youthFinishWeightsFor, GT_FINISH_WEIGHTS_S6, gtFinishQuotaFor, U23_SHORT_GRAND_TOUR_FROM_S7, roadCountsWithMinimum } from "./stageProfileTypes.js";
import { isFixedIconicRouteRace } from "./iconicRoutes8259.js";
import { isS6Race, isS7Race } from "./calendarTierCaps.js";
// #5405: ejerens bånd (ren data, ingen imports tilbage hertil) — kvote-fordelingens
// afrunding holder sig inden for dem, se chooseRoundingsWithinBands.
import { FINALE_CLASS_BY_TYPE, FINALE_CLASSES, OVERALL_FINALE_BAND, TERRAIN_FINALE_BANDS } from "./stageFinaleMetrics.js";

// v1: #1102-launch (seedet på race.id). v2 (2026-06-28): seedet på løbets virkelige
// identitet (external_id) via seedIdentityFor. v3 (2026-06-28): arketype-drevet
// terrænfordeling (ARCHETYPE_PROFILES) + sæson-akse i seed'en (variation pr. sæson).
// Bump'et stempler regenererede rækker, så de kan skelnes fra ældre (intet
// runtime-guard afhænger af tallet — kun et persisteret stempel).
// v4 (2026-07-21, #2769): pass 2 (attachRoute) beriger hver etape med en rute
// (distance/climbs/sprints/sektorer) via en dedikeret rng-strøm. Pass 1 bit-identisk.
// v5 (2026-08-04, #3326, ejer-anmodet research): erstattede den globale
// STAGE_ORDER_HINT-crescendo-sortering (0% åbnede i bjergene, 84% sluttede der, 24 løb
// delte samme profil-sekvens) med finale-drevne ordnings-arketyper
// (raceStageOrderProfiles.js) for ALLE ikke-GT etapeløb + generisk fallback.
// KORREKTION 2026-08-04 (samme dag, FØR merge — ejeren afviste 12-løbs-kalibreringen):
// udvidet til 41 løb/407 etaper (struktureret Wikipedia-optælling, se
// docs/research/2026-08-04-stage-race-structure/) viste at ALLE fire finale-vægte var
// forkerte, OG at grand_tour's oprindelige "behold crescendo uændret"-plan var forkert
// — 0/9 rigtige grand tours sluttede på bjerg i tre sæsoner. grand_tour har derfor nu
// sin EGEN ordning (ARCHETYPE_PROFILES.grand_tour.grandTourOrder — erstatter det
// tidligere legacyOrder-flag/den rene crescendo-sti, som er fjernet): hårdeste etape
// næstsidst, flad/enkeltstart sidst. Pass 1-output for ALLE etapeløb (inkl. GT) ÆNDRES
// bevidst af denne korrektion — pass1-golden.json-fixturen er regenereret. Determinisme
// bevaret: samme seed + samme types-multisæt → samme rækkefølge.
export const GENERATOR_VERSION = 5;
// v6 (#6359, S5-etapeprofiler): stigningerne trækkes først og typen afledes af dem (B+),
// afslutningen vælges inden for matrixen (spec §3), Grand Tours får ejerens kvoter +
// ugestruktur (spec §5), og højdemeterne regnes af ruten (#6366). Stemples KUN på etaper
// genereret med profileModel "s5"; v5 (default) er uændret og stemples stadig 5.
export const S5_GENERATOR_VERSION = 6;

// #2812: delt row-shaper for de tre skrivesites (tierCalendarMaterializer.js,
// backfillRaceStageProfiles.js, admin POST /api/admin/races), så de ikke driver
// fra hinanden om hvilke felter der persisteres. Ren mapping, ingen defaults/
// null-coalescing — kalderen giver raceId, p kommer direkte fra
// generateRaceStageProfiles(). is_manual er altid false her; håndredigerede
// rækker sættes af en separat sti.
export function toStageProfileRow(raceId, p) {
  return {
    race_id: raceId,
    stage_number: p.stage_number,
    profile_type: p.profile_type,
    finale_type: p.finale_type,
    demand_vector: p.demand_vector,
    distance_km: p.distance_km,
    elevation_gain_m: p.elevation_gain_m,
    climbs: p.climbs,
    sprints: p.sprints,
    sectors: p.sectors,
    segments: p.segments,
    weather: p.weather,
    // #6594: kun S5-etaper har serien; v5-rækker får ingen ny nøgle (bit-identiske).
    ...(p.elevation_profile !== undefined ? { elevation_profile: p.elevation_profile } : {}),
    generator_version: p.generator_version ?? GENERATOR_VERSION,
    is_manual: false,
  };
}

// rider_derived_abilities-kolonnerne (scoring-dimensioner). demand_vector-nøgler
// skal være ⊆ disse ∪ {"randomness"}.
export const ABILITY_DIMENSIONS = Object.freeze([
  "climbing", "time_trial", "sprint", "punch", "endurance",
  "cobblestone", "acceleration", "recovery", "tactics", "positioning",
  // Plan 1 (#1122): matcher ABILITY_KEYS i raceSimulator.js. flat/tempo vægtes
  // i DEMAND_VECTORS nedenfor; durability/aggression/descending loades men
  // vægtes ikke i terrain-scoren (seam/dynamik/finale-modifier).
  "flat", "tempo", "durability", "aggression", "descending",
]);

// itt_hilly (#3546 D): kuperet enkeltstart-arketype: kun genereret af grand_tour-arketypen
// (aldrig fra filler-vægte/kataloget selv), se orderAndBuildGrandTour/toGrandTourFinale
// nedenfor. En GT's ANDEN enkeltstart (hvis filler ruller en) er itt_hilly i stedet for en
// strukturelt identisk flad itt: retter #3546's "7 D1-løb kører 2 identiske ITT'er".
// gravel (#4105, ejer-direktiv 21/8: "Terre di Toscana skal blive et grusvejs loeb og ikke
// et brostensloeb"): EGEN profiltype, ikke en cobbles-variant. Ejer-rammen 3/9 er "det skal
// vaere naesten samme type der er god til den slags loeb" — saa brostensevnen dominerer
// stadig demand-vektoren (se DEMAND_VECTORS.gravel), men grusklassikeren er laengere,
// mere nedslidende og mere lotteri-agtig end en brostensklassiker, og den afgoeres oftere
// paa en kort stejl rampe end i en samlet gruppe. To ting foelger af at den er sin egen
// type i stedet for en etikette paa cobbles:
//   1. terraen-familien (kalenderens daekning) kan mappe grus ind i brostensfamilien UDEN
//      at kalenderen mister evnen til at skelne dem — regel-sporet ejer den mapping.
//   2. brostensevnen taeller kun paa etaper med brosten/grus (ejer-regel 3/9): gravel faar
//      GARANTEREDE grus-sektorer i buildSectors, saa vaegten aldrig falder paa gulvet.
// #6369 Fase 0: listerne bor i stageProfileTypes.js (S5-ordforraadet: + medium_mountain,
// + flat_sprint/uphill_sprint/wall_finish). Generatoren producerer stadig kun de gamle.
export const PROFILE_TYPES = STAGE_PROFILE_TYPES;

export const FINALE_TYPES = STAGE_FINALE_TYPES;

// Normaliserede demand-vektorer pr. terræn (ability-vægte + randomness, sum 1.0).
// Launch-defaults — tunes HER. Nøgler ⊆ ABILITY_DIMENSIONS ∪ {randomness}.
// Plan 1 (#1122) kandidat-vektorer: tilføjer flat (rouleur/bunch-kraft) + tempo
// (Mid-mountain, 5-15 min) som terræn-kraft, re-normaliseret til sum 1.0. flat
// forbliver underordnet sprint på flad (sprinter ≥90%-mål); tempo underordnet
// climbing i bjerg. Endelig kalibrering låses i race:gate (Plan 1 Task C1).
// #6369 Fase 0: medium_mountain faar en pladsholder (stageProfileTypes.js), kalibreres i Spor 1/2.
export const DEMAND_VECTORS = Object.freeze(withS5ProfilePlaceholders({
  flat:          Object.freeze({ sprint: 0.61, acceleration: 0.15, flat: 0.06, positioning: 0.08, endurance: 0.02, randomness: 0.08 }),
  rolling:       Object.freeze({ endurance: 0.18, flat: 0.12, punch: 0.12, tempo: 0.08, positioning: 0.08, sprint: 0.08, tactics: 0.06, climbing: 0.04, recovery: 0.04, randomness: 0.20 }),
  hilly:         Object.freeze({ punch: 0.44, tempo: 0.10, acceleration: 0.08, climbing: 0.06, endurance: 0.06, positioning: 0.04, sprint: 0.02, randomness: 0.20 }),
  mountain:      Object.freeze({ climbing: 0.50, tempo: 0.12, endurance: 0.14, recovery: 0.06, punch: 0.04, tactics: 0.02, positioning: 0.02, randomness: 0.10 }),
  high_mountain: Object.freeze({ climbing: 0.52, endurance: 0.18, tempo: 0.08, recovery: 0.06, punch: 0.04, tactics: 0.02, randomness: 0.10 }),
  itt:           Object.freeze({ time_trial: 0.58, positioning: 0.24, flat: 0.06, randomness: 0.12 }),
  // itt_hilly (#3546 D): genbruger itt's demand-form (time_trial-domineret) med et moderat
  // climbing-bidrag taget fra positioning/flat (samme "tag fra det mindst kerne-relevante"-
  // mønster som fx hilly tager fra sprint/positioning relativt til rolling). Sum 1.0.
  itt_hilly:     Object.freeze({ time_trial: 0.46, climbing: 0.18, positioning: 0.20, flat: 0.04, randomness: 0.12 }),
  ttt:           Object.freeze({ time_trial: 0.50, tactics: 0.18, positioning: 0.14, endurance: 0.12, randomness: 0.06 }),
  cobbles:       Object.freeze({ cobblestone: 0.66, flat: 0.08, punch: 0.06, positioning: 0.06, endurance: 0.06, randomness: 0.08 }),
  // gravel (#4105): "naesten samme type der er god til den slags loeb" som brosten —
  // brostensevnen er stadig den dominerende dimension, saa en brostensrytter vinder
  // grusloeb. Forskellen er tekstur, ikke rytter-type: den vaegt der tages fra
  // cobblestone lander paa udholdenhed (grusklassikeren er laengere og mere
  // nedslidende), punch/climbing (den toscanske rampe-finale) og randomness (loest
  // underlag = flere afgoerelser der ikke er rene watt). Vaegten paa `flat` og
  // `positioning` er lavere end paa brosten, fordi grus sjaeldnere afgoeres af en
  // samlet gruppe. Sum 1.0, som alle oevrige vektorer.
  gravel:        Object.freeze({ cobblestone: 0.58, endurance: 0.12, punch: 0.08, climbing: 0.05, flat: 0.03, positioning: 0.03, randomness: 0.11 }),
  classic:       Object.freeze({ endurance: 0.18, punch: 0.16, climbing: 0.12, cobblestone: 0.10, tempo: 0.06, flat: 0.06, positioning: 0.06, tactics: 0.04, sprint: 0.04, randomness: 0.18 }),
}));

// Plausible finale-typer pr. terræn som VÆGTE (display + udbruds-modifier).
// #1021 Fase 1: finale_type driver udbruds-bonussen.
//
// #4272 (ejer-beslutning 26/8): vægtene er kalibreret mod ejerens bånd pr. terræntype
// (TERRAIN_FINALE_BANDS i stageFinaleMetrics.js) — IKKE længere en positionsliste hvor
// første element fik ~60 %. Den gamle model gjorde `mountain` til en NEDKØRSELS-etape
// (descent først → målt 59-70 % nedad i D1-D3, kun 6-13 % opad), hvilket er omvendt af
// virkeligheden og præcis klagen i #3426. Båndene håndhæves nu af scorecardet.
//
// VÆGTENE SIGTER MOD BÅNDENES MIDTE, ikke mod kanten — en division er en stikprøve på
// 10-40 etaper pr. terræntype, så et vægtsæt der ramte kanten ville falde ud af båndet
// halvdelen af gangene. En klasse ejeren har markeret "—" i bånd-tabellen har VÆGT 0
// her, så "ikke nævnt" og "kan ikke forekomme" er samme ting (fx bunch_sprint i bjerget).
//
// "Opad" = long_climb + punch · "fladt" = bunch_sprint + reduced_sprint.
const FINALE_WEIGHTS_BY_PROFILE = Object.freeze({
  // fladt 90-100 % → 100 % (begge muligheder er flade).
  flat:          Object.freeze([{ value: "bunch_sprint", weight: 70 }, { value: "reduced_sprint", weight: 30 }]),
  // fladt 25-45 % → 35 · udbrud 55-75 % → 65.
  rolling:       Object.freeze([{ value: "breakaway", weight: 65 }, { value: "reduced_sprint", weight: 20 }, { value: "bunch_sprint", weight: 15 }]),
  // Relative band midpoints; weightedPick normalizes their sum (#5405).
  hilly:         Object.freeze([{ value: "punch", weight: 50 }, { value: "reduced_sprint", weight: 22.5 }, { value: "breakaway", weight: 22.5 }]),
  // opad 45-65 % · nedad 20-35 % · udbrud 10-25 %. Var 60 % descent — kernen i #4272.
  //
  // #5405 (21/9): descent-vægten stod på 34 — båndets ØVERSTE kant (20-35), ikke dets
  // midte, modsat filens egen regel tre afsnit oppe ("VÆGTENE SIGTER MOD BÅNDENES MIDTE,
  // ikke mod kanten"). Med n = 60-80 bjergetaper på sæson-aggregatet er standardfejlen
  // 5-6 pp, så en vægt på kanten ligger uden for båndet cirka halvdelen af trækkene — og
  // gjorde det målbart: "mountain slutter nedad" var rødt i §7b både før og efter
  // kompositions-kalibreringen. Vægtene er derfor flyttet til båndenes midte
  // (opad 55 · nedad 27 · udbrud 18), hvilket er den regel de skulle have fulgt hele
  // tiden — ikke en ny beslutning om hvordan bjergetaper skal slutte.
  //
  // ØVRE GRÆNSE FOR HVOR LANGT NED: nedkørsels-finalen er også et GULV
  // (descent_finale_min, raceRouteRealismMetrics.js — D1 8 · D2 5 · D3 4 · D4 3), og
  // #4272 har allerede betalt én gang for et gulv båndet ikke kunne levere ("en deadlock
  // med 5 % fejlrate"). 27 % er målt til at holde begge veje på S4-planen og på det
  // frosne snapshot; gå ikke lavere uden at re-derivere gulvene i samme ombæring.
  mountain:      Object.freeze([{ value: "long_climb", weight: 47 }, { value: "punch", weight: 8 }, { value: "descent", weight: 27 }, { value: "breakaway", weight: 18 }]),
  // opad 80-100 % · nedad maks 15 %.
  high_mountain: Object.freeze([{ value: "long_climb", weight: 84 }, { value: "punch", weight: 9 }, { value: "descent", weight: 7 }]),
  itt:           Object.freeze([{ value: "solo_tt", weight: 100 }]),
  itt_hilly:     Object.freeze([{ value: "solo_tt", weight: 100 }]),
  ttt:           Object.freeze([{ value: "solo_tt", weight: 100 }]),
  // Owner-approved complementary bands, 21/9 (#5405): midpoint targets unchanged.
  cobbles:       Object.freeze([{ value: "reduced_sprint", weight: 45 }, { value: "breakaway", weight: 55 }]),
  // gravel HAR sit eget baand siden ejer-beslutning 3/9 (#4105/#4270, valg A) — kun
  // `classic` mangler stadig et (RACE_ENGINE_RULES.md §"Grus", #4911/#4937). Baandet
  // er `stageFinaleMetrics.js`'s TERRAIN_FINALE_BANDS.gravel (up:[15,35], flat:[10,30],
  // break:[45,65]), afledt af vaegtene herunder, haandhaevet af stageFinaleMetrics.test.js.
  // Vaegtene her afspejler at grusklassikeren afgoeres oftest af et lille udbrud eller en
  // solo, med en stejl rampe-finale som naeststoerste udfald og en samlet gruppe som
  // mindretal.
  gravel:        Object.freeze([{ value: "breakaway", weight: 55 }, { value: "punch", weight: 25 }, { value: "reduced_sprint", weight: 20 }]),
  // `classic` står IKKE i ejerens bånd-tabel (den dækker de otte genererede terræner,
  // classic er monument-arketypen). Den beholder derfor sin egen realistiske blanding
  // — Lombardia/Liège slutter opad, Sanremo/Roubaix samlet — og er RAPPORTERET men
  // ikke bånd-gated i scorecardet. Andelen er lille (0-4 etaper pr. division).
  classic:       Object.freeze([{ value: "punch", weight: 45 }, { value: "long_climb", weight: 20 }, { value: "reduced_sprint", weight: 20 }, { value: "breakaway", weight: 15 }]),
});

// Terræn-fordeling for endagsløb (race_type='single'). Afspejler ProSeries-feltet:
// mest flade/kuperede/brosten-klassikere, lejlighedsvis bjergfinale.
const SINGLE_PROFILE_WEIGHTS = Object.freeze([
  { value: "flat", weight: 28 }, { value: "hilly", weight: 26 },
  { value: "rolling", weight: 14 }, { value: "cobbles", weight: 14 },
  { value: "classic", weight: 12 }, { value: "mountain", weight: 6 },
]);

// Filler-terræn til etapeløbs-etaper ud over de garanterede (flad + bjerg).
const STAGE_FILLER_WEIGHTS = Object.freeze([
  { value: "flat", weight: 30 }, { value: "rolling", weight: 24 },
  { value: "hilly", weight: 24 }, { value: "mountain", weight: 14 },
  { value: "high_mountain", weight: 8 },
]);

// "Bygger mod bjergene": lavt = tidlig sprinter-etape, højt = sen klatre-finale.
// Jitter < 1.0 ved ordning omsorterer kun lige-hint-typer (cobbles↔hilly), så
// flad altid er stage 1 og bjerg/high_mountain altid sidst — en bevidst (tunbar)
// grand-tour-form, ikke et tilfælde.
// medium_mountain (#6359) kun i S5-stien: mellem enkeltstarten og bjerget.
const STAGE_ORDER_HINT = Object.freeze({
  flat: 1, rolling: 2, cobbles: 3, gravel: 3, hilly: 3, classic: 4, itt: 5, itt_hilly: 5, ttt: 5, medium_mountain: 5.5, mountain: 6, high_mountain: 7,
});

// Arketype-fordelinger (jf. spec §4). kind:"single" → endagsløbs-profilvægte;
// kind:"stage" → garantier (force-include, trimmet til stages) + filler-vægte.
// Vægte = samme format som weightedPick. Tunbar ÉT sted (jf. spec §12). Et løb
// uden (kendt) terrain_archetype → null → generatoren falder tilbage til de
// generiske vægte ovenfor (bagudkompatibelt).
export const ARCHETYPE_PROFILES = Object.freeze({
  // Endagsløb: kerneterrænet er FAST — et endagsløbs karakter ændrer sig ikke år til
  // år (variation-pr-sæson gælder kun etapeløb). Hvor to profiler er listet, er de
  // SAMME karakter (tekstur, ikke karakterskift): hilly↔classic, mountain↔high_mountain.
  flat_sprint:         { kind: "single", weights: [{ value: "flat", weight: 1 }] },
  cobbled_classic:     { kind: "single", weights: [{ value: "cobbles", weight: 1 }] },
  // #4105: grusklassikeren (Strade Bianche-typen). Fast kerneterraen som de oevrige
  // endagsloebs-arketyper — et endagsloebs karakter aendrer sig ikke aar til aar.
  gravel_classic:      { kind: "single", weights: [{ value: "gravel", weight: 1 }] },
  puncheur:            { kind: "single", weights: [{ value: "hilly", weight: 1 }] },
  hilly_classic:       { kind: "single", weights: [{ value: "hilly", weight: 60 }, { value: "classic", weight: 40 }] },
  mountain_classic:    { kind: "single", weights: [{ value: "high_mountain", weight: 50 }, { value: "mountain", weight: 50 }] },
  long_sprint_classic: { kind: "single", weights: [{ value: "rolling", weight: 1 }] },

  // #2411: TTT scorer i dag som individuel enkeltstart (terrainBucket("ttt")→"itt" i
  // raceTerrain.js — ni ryttere fra samme hold får hver deres tid). Pauset indtil
  // motoren kan simulere ægte hold-TTT (separat fremtidigt issue): "ttt"-filleren
  // (var weight 2) er fjernet — kun ITT genereres for fremtidige parcours. Eksisterende
  // persisterede etaper med ttt RØRES IKKE (kun fremtidige genereringer påvirkes).
  // openingItt (#2771): GT'er åbner med enkeltstart (etape 1) — Sub-3's prolog-træk
  // i attachRoute gør den 5-8 km i ~60 % af tilfældene. Multisettet af etapetyper
  // er uændret (kun rækkefølgen), så tier-/realisme-bånd påvirkes ikke.
  // grandTourOrder (#3326, korrigeret 2026-08-04): GT er UDENFOR den finale-drevne
  // ORDER_ARCHETYPES-fordeling (ejer-bekræftet — GT'ens 21 etaper må ikke ændres), men
  // bruger IKKE længere den rene STAGE_ORDER_HINT-crescendo (hårdeste terræn sidst).
  // 41-løbs-researchen viste 0/9 rigtige grand tours (2024-2026) sluttede på bjerg —
  // flad (77,8%) eller enkeltstart (22,2%) dominerer, og hårdeste etape lå næstsidst i
  // 88,9% af tilfældene. Se orderAndBuildGrandTour/toGrandTourFinale nedenfor.
  grand_tour:     { kind: "stage", grandTourOrder: true, openingItt: true, guarantees: ["flat", "flat", "flat", "itt", "mountain", "high_mountain", "high_mountain"], filler: [{ value: "flat", weight: 15 }, { value: "rolling", weight: 21 }, { value: "hilly", weight: 24 }, { value: "mountain", weight: 17 }, { value: "high_mountain", weight: 12 }, { value: "itt", weight: 19 }] },
  mountain_tour:  { kind: "stage", guarantees: ["flat", "mountain", "mountain"], filler: [{ value: "flat", weight: 10 }, { value: "rolling", weight: 24 }, { value: "hilly", weight: 24 }, { value: "mountain", weight: 28 }, { value: "high_mountain", weight: 14 }, { value: "itt", weight: 9 }] },
  hilly_tour:     { kind: "stage", guarantees: ["flat", "hilly", "hilly"], filler: [{ value: "flat", weight: 10 }, { value: "rolling", weight: 38 }, { value: "hilly", weight: 59 }, { value: "mountain", weight: 12 }, { value: "high_mountain", weight: 4 }, { value: "itt", weight: 12 }] },
  // #3295/#3327/#3371: bjerg-garantien erstattet af en KUPERET garanti. En "sprinter-uge"
  // der pr. definition indeholder en bjergetape modsiger sit eget navn — Danmark Rundt,
  // Tour of Guangxi og Tour Down Under afgøres af sprintere og puncheurs, ikke klatrere,
  // og det var præcis det spilleren efterspurgte i #3371 ("the boring Langkawi or the Down
  // Under, where it's often sprinters or a puncheur who takes it"). Ejeren bad om det
  // samme i #3327: "ikke alle etapeløb skal have bjerge".
  //
  // Garantien FORBYDER ikke bjerg — filleren har stadig mountain 8, så nogle
  // sprinter-uger får en bjergdag og andre ikke. Det er forskellen på variation og
  // skabelon. Konkret konsekvens: TIER_MOUNTAIN_FREE_STAGE_RACE_MIN (#3327) kan
  // opfyldes af tier 2/3, hvor hilly_tour hidtil var den ENESTE mulige kilde og
  // løbsudvalget ofte slet ikke fik en.
  sprinters_week: { kind: "stage", guarantees: ["flat", "hilly"], filler: [{ value: "flat", weight: 30 }, { value: "rolling", weight: 38 }, { value: "hilly", weight: 21 }, { value: "mountain", weight: 9 }, { value: "itt", weight: 9 }] },
  // #3295: itt tilføjet som GARANTI (var kun filler-vægt 10). balanced_week er
  // kalenderens største arketype (19 katalog-løb / 88 løbsdage i S2's udvalg), og den
  // manglende enkeltstart dér er hovedårsagen til at ITT lå på 6,6 % mod K-B's mål.
  // Alternativet — at skrue filler-vægten op til ~37 — ville gøre TT-LOFTET (#2029) til
  // den reelle begrænsning i stedet for vægten, hvilket er skrøbeligt: hæver nogen
  // loftet senere, eksploderer ITT-andelen uden at nogen har rørt en vægt. En garanti
  // siger derimod præcis hvad den gør: ÉN enkeltstart pr. balanceret uge-etapeløb.
  // Realisme: Paris-Nice, Tirreno-Adriatico, Tour de Romandie og Critérium du Dauphiné
  // har alle en enkeltstart i normalår — det er kendetegnende for formatet, ikke en
  // undtagelse. Loftet (max(garanterede, 2)) er uændret, så et løb kan stadig højst få 2.
  balanced_week:  { kind: "stage", guarantees: ["flat", "mountain", "itt"], filler: [{ value: "flat", weight: 18 }, { value: "rolling", weight: 35 }, { value: "hilly", weight: 31 }, { value: "mountain", weight: 15 }, { value: "high_mountain", weight: 4 }, { value: "itt", weight: 16 }] },
  // Ørken/sprinter-tur med faste bjergankomster: garanteret 1 TT + 2 bjerg, resten
  // flad/rullende (fx UAE Tour). Filler kun flad/rullende → "resten er flade".
  sprinter_tour_summits: { kind: "stage", guarantees: ["flat", "itt", "mountain", "mountain"], filler: [{ value: "flat", weight: 45 }, { value: "rolling", weight: 38 }] },

  // #2769 (Sub-1): fritstående enkeltstart-endagsløb (#2177 — 0 fritstående ITT i dag).
  itt_classic: { kind: "single", weights: [{ value: "itt", weight: 1 }] },

  // #2769: etapeløb med GARANTERET high_mountain-summit (hæver tier 3/4 summit-finishes,
  // sænker M-Down-andelen — mountain_tour garanterer kun mellembjerg/descent). high_mountain
  // sidst via STAGE_ORDER_HINT (7) → dronningeetape/top-finish. En itt-garanti giver samtidig
  // en enkeltstart i løbet.
  summit_tour: { kind: "stage", guarantees: ["flat", "mountain", "high_mountain", "high_mountain"], filler: [{ value: "flat", weight: 8 }, { value: "rolling", weight: 21 }, { value: "hilly", weight: 21 }, { value: "mountain", weight: 17 }, { value: "high_mountain", weight: 22 }, { value: "itt", weight: 12 }] },

  // #2769: etapeløb med GARANTERET brosten-etape (#2527/#2755 — 0 brosten i etapeløb i dag).
  cobbled_tour: { kind: "stage", guarantees: ["flat", "cobbles", "mountain"], filler: [{ value: "flat", weight: 18 }, { value: "rolling", weight: 35 }, { value: "cobbles", weight: 8 }, { value: "hilly", weight: 29 }, { value: "mountain", weight: 11 }, { value: "itt", weight: 9 }] },
});

// #3295 KALIBRERING (2026-08-06) — hvordan filler-vægtene ovenfor blev fundet.
//
// RETTET 31/8 (#4103): brosten var her oprindelig 6 %; ejeren rettede den til 5 % (samme
// tal som TIER_UNIFORM_TARGET_FRACTIONS.cobbles) og lagde den tabte pp på kuperet — se
// calendarCompositionTargets.js's KB_TARGET_FULL/INTERIM-docstring. Kalibrerings-loggen
// nedenfor (målingerne fra 6/8 og 8/8) er et HISTORISK øjebliksbillede af dengang målet
// var 6 % og er IKKE genkørt mod det rettede tal — cobbles-filler-vægten er ikke ændret
// her, fordi brosten næsten udelukkende kommer fra ENDAGSLØB (se "Brosten står stille"
// nedenfor), så 1 pp i MÅLET flytter ikke filler-vægten nævneværdigt.
//
// Ejer-beslutning 6/8: S3's kalender skal ramme K-B — flad 24 · kuperet 30 · bjerg 28 ·
// ITT 8 · brosten 6 · TTT 4 (% af løbsdage), ±2 pp pr. type. TTT-motoren mangler (#3463),
// så den aktive profil er interim: flad 24 · kuperet 32 · bjerg 28 · ITT 10 · brosten 6.
//
// Vægtene er IKKE gættet. De er de gamle vægte ganget med en kalibreret tilt og afrundet:
//
//     flad ×0,72   ·   kuperet (rolling+hilly+classic) ×1,6   ·   bjerg ×0,96   ·   ITT ×1,15
//
// Tilt'en blev fundet med `node scripts/calibrateCalendarComposition.js --season 2`, som
// kører den fulde generator-pipeline på sæsonens faktiske løbssæt for hver kandidat og
// scorer den mod BÅDE K-B-profilen OG realisme-båndene (#2755/#2769/#3347). Begge, fordi
// de trækker mod hinanden: K-B vil have bjerg ned, mens tier 3's bånd kræver mindst 8
// summit-finaler. Et tilt der rammer K-B ved at udsulte bjergene ville flytte problemet,
// ikke løse det — realisme-brud straffes derfor så hårdt at søgningen ikke kan handle
// det ene for det andet. Verificér med:
//     node scripts/calendarCompositionScorecard.js --season 2
//
// Kalibreringen er verificeret mod BEGGE sæsoner. Løbs-UDVALGET er identisk (selection er
// deterministisk givet samme katalog), men PARCOURS-TRÆKKET er det ikke: seed-nøglen
// indeholder season_id (seedKeyFor), så samme løb får forskelligt terræn hver sæson —
// variation pr. sæson, by design. Vægte kalibreret mod ÉT sæson-træk kan derfor ramme det
// præcist og stadig være skæve på det næste. Første iteration gjorde netop det (S3 endte
// bjerg +3,0 pp mens S2 var i mål).
//
//   S2 FØR:   flad 27,3 · kuperet 28,8 · bjerg 32,9 · ITT  6,6 · brosten 4,3   (4 uden for ±2)
//   S2 EFTER: flad 24,5 · kuperet 33,2 · bjerg 26,8 · ITT 11,2 · brosten 4,3   (0 uden for ±2)
//   S3 EFTER: flad 25,6 · kuperet 30,2 · bjerg 29,2 · ITT  8,5 · brosten 6,5   (0 uden for ±2)
//
// ITT-løftet kommer fra balanced_week's `itt`-GARANTI, ikke fra vægten (se noten dér).
// Brosten står stille på S2 fordi den næsten udelukkende kommer fra ENDAGSLØB
// (cobbled_classic), hvis terræn er fast pr. design — den kan kun flyttes af kataloget.
//
// HVAD VÆGTENE IKKE KAN LØSE (målt, ikke antaget): tier-spredningen. Tier 4 lander stadig
// bjerg-tungt fordi 5 af dens 12 etapeløb er summit_tour — Class1 rummer kun 5
// summit_tour + 2 balanced_week + 1 cobbled_tour som etapeløb, så tier-udvalget har intet
// andet at vælge. Tier 2's brosten har samme årsag. Det er et KATALOG-problem, ikke et
// vægt-problem, og løses ikke her.

// #3469 RE-KALIBRERING (2026-08-07 morgen) — udløst af ejerens endagsløbs-balance-
// beslutning (se tierCalendarGuarantees.js's TIER_ONE_DAY_SHARE_TARGET-header for
// ordlyden). D1/D2 fik FLERE endagsløb, D3 fik FÆRRE — det ændrer hver tiers etapeløbs-
// budget og dermed hvor meget vægt ARCHETYPE_PROFILES' filler lægger på sæson-
// kompositionen, så 6/8-vægtene drev ud af ±2 pp igen (S3 målt FØR denne re-kalibrering:
// bjerg +5,6 pp i tier 1, brosten −4,8 pp i tier 3, flad +10,5 pp i tier 4 m.fl.).
//
// NY tilt (oven på 6/8-vægtene ovenfor, samme metode — koordinat-descent via
// scripts/calibrateCalendarComposition.js/searchTilt):
//
//     flad ×0,805   ·   kuperet (rolling+hilly+classic) ×1,15   ·   bjerg ×0,977   ·
//     ITT ×1,322   ·   brosten ×0,5
//
// FORSKEL fra 6/8-metoden: fordi D1's one-day-share steg og D3's faldt, er S2 (allerede
// materialiseret, FAST løbs-udvalg fra FØR beslutningen) og S3 (planlagt, NYT udvalg
// under de nye targets) IKKE længere samme udvalg — kun parcours-trækket adskilte dem i
// 6/8-metoden. En tilt fundet mod ÉN af dem alene forskød den anden markant (afprøvet:
// S3-optimeret tilt gav S2 kuperet 34,2 % mod mål 32, ude af bånd). Løsningen: en
// FÆLLES evaluate-funktion der summerer S2's og S3's score og søger over BEGGE på én
// gang (se scripts/calibrateCalendarComposition.js's evaluateTilt + lib/
// calendarCompositionCalibration.js's searchTilt, kombineret ad-hoc — ingen ny CLI-flag,
// samme byggeklodser).
//
//   S2 FØR:   flad 24,5 · kuperet 33,2 · bjerg 26,8 · ITT 11,2 · brosten 4,3   (0 uden for ±2, uændret sæson)
//   S2 EFTER: flad 23,7 · kuperet 33,4 · bjerg 26,8 · ITT 11,7 · brosten 4,3   (0 uden for ±2)
//   S3 FØR:   flad 25,8 · kuperet 29,2 · bjerg 29,4 · ITT  9,2 · brosten 6,4   (1 uden for ±2 samlet — MANGE flere pr. tier)
//   S3 EFTER: flad 24,3 · kuperet 31,5 · bjerg 28,1 · ITT 10,0 · brosten 6,1   (0 uden for ±2)
//
// HVAD DENNE RE-KALIBRERING IKKE LØSTE (rapporteret til ejeren, ikke løst her — samme
// "ikke noget en søgning må afgøre selv"-princip som ovenfor):
//   · Tier 3 mistede sin cobbles-terræn-familie-garanti (#3327: 7→1 etaper, under
//     minimum 5) — D3's lavere endagsløbs-mål (0,76→0,58) fortrænger cobbled_classic-
//     endagsløb fra selectionen. Ingen filler-vægt kan rette det (cobbled_classic er et
//     endagsløb med FAST terræn, ikke filler-styret).
//   · Tier 4's realisme-bånd cobbles_min (mindst 1 brosten-etape i et etapeløb) fejler
//     (0 < 1) — TIER_ARCHETYPE_RESERVATIONS[4].cobbled_tour:1 bliver ikke opfyldt under
//     de nye targets (katalog-knaphed på tværs af tiers, ikke en vægt-effekt).
// Begge er SELECTION/reservations-niveau-spørgsmål, uden for denne fils scope.
//
// pass1-golden.json-fixturen er REGENERERET (r2 = balanced_week ændrede pass-1-output,
// da dens filler-vægte ændrede sig — samme "bevidst ændring, fixture regenereret"-
// præcedens som #3326-korrektionen ovenfor).

// #5405 RE-KALIBRERING (2026-09-21) — udløst af katalog-udvidelsen i #5450: tre nye
// bjergrige etapeløb (arketype summit_tour) plus hævede summit-reservationer i D2 og D3.
// Katalog-ændringen løste §6b's afgørende bjergdage i D2/D3, men skubbede sæsonens
// K-B-komposition den anden vej: bjerg over det øvre bånd og kuperet ned på den nedre
// grænse i S4-tørkørslen på main. Det er præcis den vekselvirkning der er beskrevet to
// gange ovenfor — kataloget bestemmer HVAD der kan fordeles, vægtene fordeler det.
//
// NY tilt (oven på 7/8-vægtene, samme maskineri som begge kalibreringer ovenfor —
// applyCompositionTilt over kompositions-kategorierne, ingen frie vægte):
//
//     flad ×1,0   ·   kuperet (rolling+hilly+classic) ×0,95   ·   bjerg ×0,9
//     (ITT, brosten og TTT står på 1,0)
//
// ÉT FÆLLES TILT, TO DATASÆT — og hvorfor det er hele pointen. Den FØRSTE runde af denne
// kalibrering søgte mod S4-planen ALENE. Den ramte S4 pænt og gjorde regressionsvagten i
// calendarCompositionCalibration.test.js RØD: det frosne kalender-snapshot i
// __fixtures__ blev drevet uden for ±2 pp på kuperet. Vagten er ikke en formalitet — den
// findes præcis for at fange at en velment justering af én sæsons balance skubber en
// anden skæv (se dens egen docstring). Runde 2 søger derfor mod BEGGE på én gang, som
// 7/8-kalibreringen gjorde med S2+S3: kandidat-tilt'en evalueres gennem den fulde
// pipeline (resolveSeasonDraw + scoreSeason + computeCompositionStats, dvs.
// evaluateTilt's egne led) på både snapshottet og S4-planen, og kun et tilt der holder
// BEGGE inden for ±2 pp uden realisme-brud kommer i betragtning. Tallene i
// balance-internals-noten nedenfor er målt sådan.
//
// Fundet og verificeret med (begge read-only; buildSeasonCalendar skriver aldrig uden
// --apply):
//     infisical run --env=prod --silent -- node backend/scripts/calibrateCalendarComposition.js --plan 4
//     infisical run --env=prod --silent -- node backend/scripts/buildSeasonCalendar.js --season 4 --first-day 2026-09-28
//
// FORSKEL fra 7/8-metoden: dér var begge sæsoner FREMTIDIGE (S2 materialiseret med fast
// løbsudvalg, S3 planlagt under nye targets). I dag er S2 og S3 begge materialiserede og
// LÅSTE — en vægt-ændring rører dem ikke. Snapshottet er derfor ikke en sæson vi bygger,
// men den FROSNE prøve vagten måler på; S4-planen er den sæson der faktisk bygges. Begge
// skal holde, af hver sin grund.
//
// MÅLT FØR/EFTER på S4-tørkørslen (kvalitativt her, jf. anonymiserings-reglen for et
// offentligt repo — de fulde tal ligger i den gitignorerede
// balance-internals/2026-09-21-s4-komposition-kalibrering/):
//   · K-B-kompositionen: TO kategorier uden for ±2 pp (bjerg for højt, kuperet på den
//     nedre grænse) → NUL. Alle seks akser inden for båndet.
//   · §6's strenge ±2 pp pr. division: syv afvigelser fordelt på alle fire divisioner →
//     tre. D1 og D2 er rene, D3 har én, D4 to.
//   · §6b's uniforme mål (enkeltstart, brosten, højbjerg) holder i ALLE fire divisioner
//     både før og efter. Højbjerg er dét tallet der kunne have knækket — tilt'ens
//     bjerg-faktor rammer `high_mountain` og `mountain` ens, fordi de deler
//     kompositions-kategori (PROFILE_TO_CATEGORY i calendarCompositionTargets.js), og en
//     kraftigere bjerg-dæmpning end den valgte skubbede faktisk D1 under målet i målingen.
//     Det var stop-betingelsen for hvor langt bjerg-faktoren måtte gå.
//   · Kvote (§1b) 100 % i alle fire · 140 løbsdage i alle fire (§1d) · 0 placeringsbrud ·
//     terræn-gulvene (§5) holder · realisme-båndene GO.
//
// §7b's FINALE-BÅND — rettet FØR der genereres, ikke rapporteret som en pris. Ejerens
// regel 20/9 er at en rettelse ikke må gøre en anden regel værre. Runde 1 gjorde netop
// det (antallet af linjer uden for båndet steg), og det er lukket her:
//   · `mountain slutter nedad` var rød både FØR og EFTER kompositions-kalibreringen,
//     fordi descent-vægten i FINALE_WEIGHTS_BY_PROFILE stod på båndets ØVERSTE KANT i
//     stedet for dets midte. Den er flyttet til midten (se kommentaren ved tabellen).
//     Det er ikke en ny beslutning om hvordan bjergetaper skal slutte — det er den regel
//     tabellen selv skriver, anvendt konsekvent.
//   · De rullende linjer og D4's bjerg-udbrud fra runde 1 var stikprøve-udfald af DEN
//     tilt og er væk med den fælles tilt.
// Tilbage står FEM linjer mod de seks der stod på main: `hilly slutter udbrud` (under
// 1 pp over båndet på en stikprøve hvor standardfejlen er 5 pp), `cobbles slutter udbrud`
// (kan ikke lukkes af vægte — brostens-båndenes to midtpunkter summer ikke til 100 %) og
// TRE grus-linjer fra ÉN stikprøve på n=2, som er en KATALOG-grænse: ingen vægt kan
// lukke dem, kun flere grusløb. Ingen af de fem er på divisions-niveau. Finale-båndene
// har krævet `--allow-finale-drift` siden 3/9 (#4272); de er stadig ikke grønne, men de
// er tættere på end før dette spor begyndte.
//
// OPFØLGNING 23/9 (#5405): grus blev "kun rapport" under stikprøveminimum (22/9), og de
// tre sidste linjer (kuperet i udbrud, brosten fladt, brosten i udbrud) var stikprøvestøj
// fra et frit træk pr. etape — ikke forkerte vægte. De er lukket af kvote-fordelingen
// (balanceFinaleQuotas nedenfor), uden at røre en vægt eller et bånd. S4-tørkørslen har
// nul §7b-brud; tallene står i balance-internals/2026-09-23-5405-finale-afvigelser/.
//
// pass1-golden.json-fixturen er REGENERERET (vægtene ændrer pass-1-output for de
// berørte arketyper — samme "bevidst ændring, fixture regenereret"-præcedens som
// #3326-korrektionen ovenfor). calendarGoldenSnapshot.s3.json er derimod UÆNDRET:
// `node backend/scripts/dev/calendarGoldenDiff.mjs` er grøn (exit 0), fordi den gyldne
// diff måler PLACERINGEN af løb (hvilke løb på hvilke dage i hvilken division), og den
// afgøres af selection+packing — ikke af filler-vægtene, der kun bestemmer hvilket
// TERRÆN et allerede-placeret løbs etaper får.


// Opslag: terrain_archetype → config (eller null ved ukendt/manglende → generisk).
// `profiles` gør tabellen injicerbar (default = produktionens ARCHETYPE_PROFILES), så en
// kalibrerings-harness kan måle KANDIDAT-vægte uden at ændre produktionskoden — samme
// princip som `generateProfiles`-parameteren i raceRouteRealismDraw.js. Kun analyse-
// stier sender noget andet ind; alle prod-kald bruger default'en.
export function archetypeFor(race, profiles = ARCHETYPE_PROFILES) {
  return profiles[race?.terrain_archetype] ?? null;
}

// FNV-1a 32-bit → heltals-seed fra seed-nøglen (streng). Deterministisk.
function stableSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Seed-nøgle = løbets stabile, virkelige identitet. external_id (race_pool-import-
// nøglen) er mest stabil — uændret på tværs af kalender-rebuilds og katalog-reimports.
// pool_race_id (katalog-PK/UUID) er næstbedst; race.id (per-instans-UUID) er sidste
// udvej for ad-hoc-løb uden katalog-binding. ALLE kopier af samme løb i en divisions
// puljer deler external_id → identisk parcours. Eksporteret for testbarhed.
//
// Tom/whitespace-streng behandles som FRAVÆRENDE (ikke kun null/undefined): en
// fremtidig katalog-import med blanke external_id må ikke kollapse distinkte løb til
// samme parcours (`??` alene fanger ikke "").
const presentKey = (v) => (typeof v === "string" ? (v.trim() === "" ? null : v) : v ?? null);
export function seedIdentityFor(race) {
  return presentKey(race?.external_id) ?? presentKey(race?.pool_race_id) ?? race?.id;
}

// Fuld seed-nøgle = løb-identitet + sæson (+ #3347's re-draw-variant). Alle grupper i
// en sæson deler nøglen (konsistens); en ny sæson giver en ny nøgle (variation pr.
// sæson, jf. spec §5.1). Uden season_id seedes på identitet alene (bagudkompatibel —
// tests/ad-hoc). season_variant 0/fraværende → nøglen er BIT-IDENTISK med før #3347.
function seedKeyFor(race) {
  const id = String(seedIdentityFor(race));
  return `${id}${seasonSeedSuffix(race)}`;
}

function weightedPick(rng, items) {
  return pickByQuantile(items, rng());
}

// Samme kumulative afbildning som weightedPick, men med kvantilen givet udefra (0 ≤ u < 1).
// weightedPick er defineret som pickByQuantile(items, rng()), saa de to kan ikke drifte fra
// hinanden: #5405's kvote-fordeling (balanceFinaleQuotas nedenfor) vaelger finalen med
// PRAECIS den afbildning det frie traek bruger — kun kvantilen er en anden.
function pickByQuantile(items, u) {
  const total = items.reduce((s, it) => s + it.weight, 0);
  let r = u * total;
  for (const it of items) {
    r -= it.weight;
    if (r < 0) return it.value;
  }
  return items[items.length - 1].value;
}

// Tidskørsels-profiler (ITT + TTT). Et etapeløb må realistisk kun have få —
// #2029: en Grand Tour blev genereret med 5 enkeltstarter (4 ITT + 1 TTT), fordi
// hver filler-plads ruller uafhængigt mod itt/ttt-vægte og intet loft samlede dem.
export const TIME_TRIAL_PROFILES = Object.freeze(["itt", "itt_hilly", "ttt"]);
export const isTimeTrial = (t) => TIME_TRIAL_PROFILES.includes(t);

// Konservativt loft på antal tidskørsler pr. etapeløb (#2029). Balance-default:
// rigtige grand tours har typisk 2 enkeltstarter (lejlighedsvis 3), aldrig 5.
// Loftet udledes pr. arketype som max(garanterede tidskørsler, DEFAULT_TT_CAP),
// så en arketype-garanteret TT ALDRIG fjernes; kun filler-tilføjede TT ud over
// loftet re-rulles til ikke-TT-terræn.
export const DEFAULT_TT_CAP = 2;

// #4539: to enkeltstarter i SAMME etapeløb er kun blevet accepteret som en
// Grand Tour-egenskab ("her og der", ejer 31/8) — ethvert kortere etapeløb (under
// GT'ens egen etape-minimum) skal højst have ÉN tidskørsel. La Course au Soleil
// (8 etaper, arketype balanced_week) fik 2 STRUKTURELT IDENTISKE "itt"-etaper
// (samme profil, samme distance-bånd), fordi DEFAULT_TT_CAP=2 gjaldt uanset
// løbslængde og #3546 D's markSecondIttAsHilly kun kører i GT-stien
// (orderAndBuildGrandTour). Genbruger samme GRAND_TOUR_MIN_STAGES-tærskel som
// resten af kalenderreglerne (CALENDAR_RULES.md §3) i stedet for et nyt tal.
export const SHORT_RACE_TT_CAP = 1;

// Udled TT-loftet for en (arketype- eller generisk) fordeling. guarantees kan
// selv indeholde flere garanterede TT end default'en — dem respekterer vi (hæver
// loftet), så en fremtidig arketype med 3 faste enkeltstarter ikke får dem trimmet.
// totalStages: løbets samlede etapeantal. Udeladt (Infinity) = ingen løbslængde-
// restriktion (bagudkompatibelt med kald der ikke kender løbslængden, fx tests).
// Er løbet KORTERE end GRAND_TOUR_MIN_STAGES, gælder #4539's stramme loft
// (SHORT_RACE_TT_CAP) i stedet for DEFAULT_TT_CAP — garantier kan stadig hæve
// det, ligesom for DEFAULT_TT_CAP.
export function timeTrialCap(guaranteedTypes = [], totalStages = Number.POSITIVE_INFINITY) {
  const guaranteedTT = guaranteedTypes.filter(isTimeTrial).length;
  const baseCap = totalStages < GRAND_TOUR_MIN_STAGES ? SHORT_RACE_TT_CAP : DEFAULT_TT_CAP;
  return Math.max(guaranteedTT, baseCap);
}

// Håndhæv TT-loftet på et allerede-bygget types-array. Filler-tilføjede TT ud over
// loftet (dvs. TT ved index ≥ protectedCount, scannet fra enden) erstattes med et
// re-rullet ikke-TT-filler-terræn. Guarantees (de første protectedCount) røres ikke.
// Deterministisk: bruger den delte rng, og filtrerer TT ud af filler-vægtene så en
// erstatning aldrig selv er en TT. Muterer + returnerer types (in-place, som resten).
function capTimeTrials(rng, types, protectedCount, fillerWeights, totalStages) {
  const cap = timeTrialCap(types.slice(0, protectedCount), totalStages);
  const nonTtFiller = fillerWeights.filter((it) => !isTimeTrial(it.value));
  let ttCount = types.filter(isTimeTrial).length;
  // Scan bagfra: senere (filler-)pladser trimmes først; guarantee-regionen beskyttes.
  for (let i = types.length - 1; i >= protectedCount && ttCount > cap; i--) {
    if (!isTimeTrial(types[i])) continue;
    // Erstatning: re-rul ikke-TT-filler; fald tilbage til "flat" hvis filleren KUN
    // var TT (kan ikke ske for de nuværende arketyper, men holder funktionen total).
    types[i] = nonTtFiller.length ? weightedPick(rng, nonTtFiller) : "flat";
    ttCount--;
  }
  return types;
}

function demandVectorFor(profileType) {
  return { ...DEMAND_VECTORS[profileType] };
}

export function finaleFor(rng, profileType) {
  return drawFinale(rng, profileType).value;
}

// #4272: ét vægtet træk (præcis ÉT rng-kald, som den gamle 60/40-sti gjorde i sit
// hyppigste tilfælde). Vægtene bor i tabellen ovenfor, så båndene kan justeres uden at
// røre trækket. #5405: kvantilen returneres med, så kvote-fordelingen kan rangere
// etaperne efter PRÆCIS det træk de fik — ingen ekstra rng-kald, pass 1 er bit-identisk.
function drawFinale(rng, profileType) {
  const options = FINALE_WEIGHTS_BY_PROFILE[profileType] || [];
  if (!options.length) return { value: null, u: null };
  const u = rng();
  return { value: pickByQuantile(options, u), u };
}

// #5405: sidekanal fra generatoren til balanceFinaleQuotas. Pr. genereret etape-objekt:
// finale-trækkets kvantil, en stabil sorterings-nøgle og en genbygger der laver SAMME
// etape med en anden finale. WeakMap (ikke et felt på objektet), fordi etaperne persisteres
// og sammenlignes feltvist (toStageProfileRow, pass1-golden.json) — konteksten må hverken
// skrives til basen eller ændre et eneste felt. Etaper der ikke er lavet af toStage (fx
// læst fra basen eller bygget i en test) har ingen kontekst og røres ikke af fordelingen.
const FINALE_CONTEXT = new WeakMap();

function buildStage(base, race, isStageRace) {
  // Pass 2: rute-berigelse via DEDIKERET rng-strøm (rører ikke pass 1's rng).
  const route = attachRoute(base, race, isStageRace);
  const merged = { ...base, ...route };
  // v4 F1 (#3855): segments + weather via EGNE dedikerede rng-strømme (routeSegments.js)
  // — rører hverken pass 1's `rng` eller pass 2's route-rng. Additivt: intet eksisterende
  // felt ændres/fjernes.
  const { segments, weather } = attachSegmentsAndWeather(merged, race, base.stage_number);
  return { ...merged, segments, weather };
}

function registerFinaleContext(stage, { u, key, race, isStageRace }) {
  const base = { stage_number: stage.stage_number, profile_type: stage.profile_type, demand_vector: stage.demand_vector };
  FINALE_CONTEXT.set(stage, {
    u, key,
    // Ruten (stigninger, spurter, segmenter) afhænger af finalen og genbygges derfor med
    // den. Rute-, segment- og vejr-strømmene er seedet pr. (løb, etape), ikke af pass 1,
    // så genbygningen er deterministisk og rører ingen anden etape.
    rebuild: (finaleType) => {
      const rebuilt = buildStage({ ...base, demand_vector: { ...base.demand_vector }, finale_type: finaleType }, race, isStageRace);
      FINALE_CONTEXT.set(rebuilt, FINALE_CONTEXT.get(stage));
      return rebuilt;
    },
  });
}

function toStage(rng, profileType, stageNumber, race, isStageRace) {
  const { value, u } = drawFinale(rng, profileType);
  const stage = buildStage({
    stage_number: stageNumber,
    profile_type: profileType,
    finale_type: value,
    demand_vector: demandVectorFor(profileType),
  }, race, isStageRace);
  if (u != null) registerFinaleContext(stage, { u, key: `${seedKeyFor(race)}#${stageNumber}`, race, isStageRace });
  return stage;
}

/**
 * #5405: fordel finale-typerne i ÉN divisions løbssæt efter kvote i stedet for et frit
 * træk pr. etape.
 *
 * HVORFOR. Vægtene i FINALE_WEIGHTS_BY_PROFILE står på båndenes midte (§7b), men hver
 * etape trak sin finale uafhængigt. En divisions andel var derfor en binomial stikprøve
 * omkring vægten, og på en terræntype med få etaper (brosten) er båndet ikke bredere end
 * én standardfejl: en korrekt generator lå uden for båndet i en stor del af sæsonerne,
 * og ingen vægt kunne rette det. Fordelingen her fjerner stikprøvestøjen i stedet for at
 * flytte vægtene væk fra midten for at ramme ét bestemt træk.
 *
 * HVORDAN. Pr. terræntype rangeres divisionens etaper efter kvantilen i deres eget frie
 * træk. Etapen på plads r (0-baseret) af n får den finale som samme vægtede afbildning
 * giver kvantilen (r + ½)/n — en stratificeret stikprøve i stedet for en tilfældig. Antallet
 * af hver finale bliver dermed n × vægtandelen afrundet (højst én etape fra), mens
 * rækkefølgen bevares: en etape der frit trak en tidlig finale i listen, får stadig en
 * tidlig finale. Kun etaper tæt på en grænse skifter, og deres rute genbygges med den nye
 * finale.
 *
 * HVORFOR PR. DIVISION, ikke pr. sæson: samme begrundelse som realisme-gen-trækket
 * (raceRouteRealismDraw.js). Divisionerne deler ikke løb, alle puljer i en division kører
 * samme løbssæt, og en division kan genopbygges alene (§2e) uden at de andre skal kendes.
 * Sæson-aggregatet er summen af fire fordelinger der hver ligger under én etape fra målet.
 *
 * Ren og deterministisk: samme løbssæt i vilkårlig rækkefølge giver samme resultat.
 * Inputtet muteres ikke; uændrede etaper genbruges som samme objekter.
 *
 * @param {Array<Array<any>>} stagesByRace  generateRaceStageProfiles-output pr. løb
 * @returns {Array<Array<any>>} samme form og rækkefølge
 */
export function balanceFinaleQuotas(stagesByRace = []) {
  const groupsByProfile = new Map();
  const fixedClassCounts = Object.fromEntries(FINALE_CLASSES.map((c) => [c, 0]));
  let totalStages = 0;
  stagesByRace.forEach((stages, raceIdx) => {
    (stages ?? []).forEach((stage, stageIdx) => {
      if (!stage) return;
      totalStages += 1;
      const ctx = FINALE_CONTEXT.get(stage);
      const options = FINALE_WEIGHTS_BY_PROFILE[stage.profile_type] || [];
      if (!ctx || options.length < 2) {
        const cls = FINALE_CLASS_BY_TYPE[stage.finale_type];
        if (cls) fixedClassCounts[cls] += 1;
        return;
      }
      if (!groupsByProfile.has(stage.profile_type)) groupsByProfile.set(stage.profile_type, []);
      groupsByProfile.get(stage.profile_type).push({ raceIdx, stageIdx, stage, ctx });
    });
  });

  const groups = [...groupsByProfile.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([profileType, members]) => {
      members.sort((a, b) => (a.ctx.u - b.ctx.u) || (a.ctx.key < b.ctx.key ? -1 : a.ctx.key > b.ctx.key ? 1 : 0));
      const options = FINALE_WEIGHTS_BY_PROFILE[profileType];
      const n = members.length;
      // Standard-kvoten: etapen på plads r får finalen for kvantilen (r + ½)/n.
      const defaults = options.map(() => 0);
      for (let r = 0; r < n; r++) {
        const finale = pickByQuantile(options, (r + 0.5) / n);
        defaults[options.findIndex((o) => o.value === finale)] += 1;
      }
      return { profileType, members, options, n, defaults, counts: defaults, roundings: quotaRoundings(options, n) };
    });

  chooseRoundingsWithinBands(groups, fixedClassCounts, totalStages);

  const out = stagesByRace.map((stages) => (stages ? [...stages] : stages));
  for (const g of groups) {
    // Rangordenen bevares: de første counts[0] etaper får første finale i listen, osv.
    let rank = 0;
    g.counts.forEach((count, k) => {
      for (let i = 0; i < count; i++, rank++) {
        const m = g.members[rank];
        const finale = g.options[k].value;
        if (finale !== m.stage.finale_type) out[m.raceIdx][m.stageIdx] = m.ctx.rebuild(finale);
      }
    });
  }
  return out;
}

// Alle lovlige afrundinger af kvoten n × vægtandel: hver finale får enten nedrundet eller
// oprundet antal, og summen er n. Højst fire finaler pr. terræn → højst seks muligheder.
function quotaRoundings(options, n) {
  const total = options.reduce((s, o) => s + o.weight, 0);
  const exact = options.map((o) => (n * o.weight) / total);
  const floors = exact.map((e) => Math.floor(e + 1e-9));
  const fractional = exact.map((e, k) => k).filter((k) => exact[k] - floors[k] > 1e-9);
  const extra = n - floors.reduce((s, f) => s + f, 0);
  const out = [];
  const pick = (start, chosen) => {
    if (chosen.length === extra) {
      out.push(floors.map((f, k) => f + (chosen.includes(k) ? 1 : 0)));
      return;
    }
    for (let i = start; i < fractional.length; i++) pick(i + 1, [...chosen, fractional[i]]);
  };
  pick(0, []);
  return out.length ? out : [floors];
}

// #5405: kvoten skal rundes af — n × vægtandel er sjældent et helt tal. Standard er den
// nærmeste afrunding ((r + ½)/n ovenfor). Men ejeren har ÉT bånd mere end terræn-båndene:
// det samlede bånd på tværs af ALLE en divisions etaper (OVERALL_FINALE_BAND, "samme i alle
// divisioner"). Med terræn-vægtene på båndenes midte kan summen af dem ligge på kanten af
// det samlede bånd — så afgør afrundingen hvilken side af kanten divisionen lander på.
//
// Reglen: behold standard-afrundingen, medmindre en anden LOVLIG afrunding (hver finale
// stadig højst én etape fra sin kvote) bringer divisionen tættere på at overholde både det
// samlede bånd og terræn-båndene. Ingen vægt ændres, intet bånd ændres, og intet terræn
// flyttes mere end afrundingen tillader. Koordinat-søgning over terrænerne i fast
// rækkefølge; lige gode valg beholder det nuværende. Deterministisk.
function chooseRoundingsWithinBands(groups, fixedClassCounts, totalStages) {
  const eps = 1e-9;
  const outside = (count, [lo, hi], n) => Math.max(0, (lo * n) / 100 - count - eps) + Math.max(0, count - (hi * n) / 100 - eps);
  const classCounts = (g, counts) => {
    const byClass = Object.fromEntries(FINALE_CLASSES.map((c) => [c, 0]));
    counts.forEach((count, k) => { byClass[FINALE_CLASS_BY_TYPE[g.options[k].value]] += count; });
    return byClass;
  };
  // Tre led, i prioriteret rækkefølge: (1) etaper uden for et TERRÆN-bånd — de er de mest
  // specifikke regler, og en afrunding må aldrig bytte dem væk for det samlede bånd;
  // (2) etaper uden for det SAMLEDE bånd; (3) antal etaper flyttet fra standard-afrundingen.
  const score = () => {
    let terrain = 0, overallViolation = 0, moved = 0;
    const overall = { ...fixedClassCounts };
    for (const g of groups) {
      const byClass = classCounts(g, g.counts);
      for (const c of FINALE_CLASSES) overall[c] += byClass[c];
      const bands = TERRAIN_FINALE_BANDS[g.profileType];
      if (bands) for (const c of FINALE_CLASSES) terrain += outside(byClass[c], bands[c] ?? [0, 0], g.n);
      g.counts.forEach((count, k) => { moved += Math.abs(count - g.defaults[k]); });
    }
    for (const [c, band] of Object.entries(OVERALL_FINALE_BAND)) overallViolation += outside(overall[c], band, totalStages);
    return { terrain, overall: overallViolation, moved, violation: terrain + overallViolation };
  };
  const better = (a, b) => {
    if (a.terrain < b.terrain - eps) return true;
    if (a.terrain > b.terrain + eps) return false;
    if (a.overall < b.overall - eps) return true;
    if (a.overall > b.overall + eps) return false;
    return a.moved < b.moved;
  };

  // Bedste enkelt-ændring ad gangen (ikke første forbedring): så vælges det terræn hvor
  // afrundingen koster mindst, i stedet for det der tilfældigvis står først i rækkefølgen.
  let best = score();
  for (let step = 0; step < 64 && best.violation > eps; step++) {
    /** @type {any} */
    let move = null;
    for (const g of groups) {
      const current = g.counts;
      for (const candidate of g.roundings) {
        if (candidate.every((c, k) => c === current[k])) continue;
        g.counts = candidate;
        const s = score();
        if (better(s, move?.score ?? best)) move = { g, candidate, score: s };
      }
      g.counts = current;
    }
    if (!move) break;
    move.g.counts = move.candidate;
    best = move.score;
  }
}

// Endagsløb: ét terræn fra arketypens (eller den generiske) vægtede fordeling.
// `make` (#6359): etape-fabrikken. v5 = toStage (default, bit-identisk); S5 = toStageS5.
// Begge forbruger PRÆCIS ét pass 1-rng-kald pr. etape, så typerne og rækkefølgen er de
// samme i begge modeller for alt andet end Grand Tours.
// #6857: et monuments håndskrevne rute (race_pool.authored_route) vinder over arketypen,
// kun i S5-modellen (make = toStageS5). v5 læser aldrig feltet.
/** @param {S5Rng} rng @param {any} cfg @param {any} race @param {StageFactory} [make] */
function buildSingle(rng, cfg, race, make = toStage) {
  // #8830: de faste ikoniske ruter (#8259) gaelder fra S6. Foer S6 genereres et ikonisk loeb som
  // foer migrationen (ruten ignoreres); enhver anden ikke-monument-rute afvises stadig (fail-closed).
  const iconicBeforeS6 = race?.race_class !== "Monuments" && isFixedIconicRouteRace(race) && !isS6Race(race);
  if (make === toStageS5 && race?.authored_route != null && !iconicBeforeS6) return buildAuthoredSingle(race);
  const weights = cfg?.kind === "single" ? cfg.weights : SINGLE_PROFILE_WEIGHTS;
  return [make(rng, weightedPick(rng, weights), 1, race, false)];
}

// Deterministisk crescendo-scaffold: sprint tidligt, bjerg sent (den oprindelige
// #1102-sortering). Bruges dels af den legacy (GT-only) sti nedenfor, dels som
// UDGANGSPUNKT for de finale-drevne ordnings-arketyper (#3326) — de tager denne
// scaffold og flytter ÉN etape (finale-slottet), resten forbliver crescendo-agtig.
function sortByHint(rng, types) {
  return types
    .map((t) => ({ t, key: STAGE_ORDER_HINT[t] + rng() * 0.5 }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.t);
}

// GT-sti — kun grand_tour (ARCHETYPE_PROFILES.grand_tour.grandTourOrder) kalder denne.
// openingType-parameteren er GT'ens åbnings-ITT-træk (#2771, uændret). Ordningen af
// RESTEN er finale-drevet (toGrandTourFinale nedenfor), korrigeret 2026-08-04 — se
// GT_FLAT_FINISH_CHANCE for research-baggrunden.
function orderAndBuildGrandTour(rng, types, stages, race, openingType = null) {
  types.length = stages; // defensiv trim
  // openingType (#2771): træk ÉN forekomst ud af sorteringen og sæt den som etape 1
  // (GT-åbnings-ITT). null → ingen åbnings-ITT-udtrækning.
  let opening = null;
  if (openingType) {
    const idx = types.indexOf(openingType);
    if (idx >= 0) {
      types.splice(idx, 1);
      opening = openingType;
    }
  }
  // #4075 (GT-etapevariation, lovet spillerne "denne update"): den rå crescendo-scaffold
  // gav op til 7 ens profiler i træk (målt i S3: Hexagone 7× flat, Vuelta 5× high_mountain).
  // Væv scaffoldet op i realistisk GT-form FØR finale-reglen: maks 2 ens profil-typer i
  // træk, bjerg-familien i blokke på ≤3 adskilt af "breather"-etaper (som rigtige GT'ers
  // dal-/sprintetaper mellem bjerg-blokkene). Kuverten bevares: sidste element er stadig
  // det hårdeste terræn, så toGrandTourFinale's antagelse holder.
  const scaffold = weaveGrandTourScaffold(sortByHint(rng, types));
  let ordered = toGrandTourFinale(rng, scaffold);
  if (opening) ordered = [opening, ...ordered];
  ordered = markSecondIttAsHilly(ordered);
  // #4075: finale-omrokeringen (flad-pull til sidstepladsen) kan sammenføje to runs som
  // vævningen havde adskilt — sidste cap-pas på alt UNDTAGEN de to fredede slut-etaper
  // (hårdeste næstsidst + flad/ITT-finale, jf. toGrandTourFinale).
  if (ordered.length > 4) {
    const finaleTail = ordered.splice(ordered.length - 2, 2);
    ordered = [...capIdenticalRuns(ordered, 3), ...finaleTail];
  }
  return ordered.map((profileType, i) => toStage(rng, profileType, i + 1, race, true));
}

// #4075: cap identiske profil-runs på ≤`cap` ved pull-forward af nærmeste senere element
// af en anden type (stabil + deterministisk, ingen rng). Findes ingen breaker senere i
// listen, accepteres runnet defensivt (reglen kan ikke opfyldes for ekstreme multisæt).
export function capIdenticalRuns(arr, cap = 2) {
  const out = arr.slice();
  let run = 1;
  for (let i = 1; i < out.length; i++) {
    if (out[i] === out[i - 1]) run++; else run = 1;
    if (run > cap) {
      let j = i + 1;
      while (j < out.length && out[j] === out[i]) j++;
      if (j >= out.length) break;
      const [breaker] = out.splice(j, 1);
      out.splice(i, 0, breaker);
      run = 1;
    }
  }
  return out;
}

const GT_MOUNTAIN_FAMILY = new Set(["mountain", "high_mountain"]);

// #4075 (GT-etapevariation): væv crescendo-scaffoldet op i realistisk GT-form.
// - Identiske profil-typer: typisk maks 2 i træk, hårdt loft på 3 (segment-grænser og
//   bjerg-blokke må nå 3 — som rigtige GT'ers Alpe-blokke — aldrig scaffoldets 5-7).
// - Bjerg-familien (mountain/high_mountain) deles i blokke på ≤3 — som rigtige GT'ers
//   Alpe-/Pyrenæer-blokke — adskilt af 2 "breather"-etaper taget fra den hårde ende af
//   det bløde udvalg (hilly/itt — dal- og mellemetaper mellem blokkene).
// - Kuverten bevares: det hårdeste terræn (high_mountain hvis til stede) ligger SIDST,
//   så toGrandTourFinale's "sidste element = hårdeste" stadig holder.
// Deterministisk og rng-fri: samme scaffold → samme vævning.
export function weaveGrandTourScaffold(scaffold) {
  const hard = scaffold.filter((t) => GT_MOUNTAIN_FAMILY.has(t));
  const soft = scaffold.filter((t) => !GT_MOUNTAIN_FAMILY.has(t));
  if (hard.length <= 3 || soft.length < 2) return capIdenticalRuns(scaffold);
  const hardWoven = capIdenticalRuns(hard);
  const hi = hardWoven.lastIndexOf("high_mountain");
  if (hi !== -1 && hi !== hardWoven.length - 1) {
    hardWoven.splice(hi, 1);
    hardWoven.push("high_mountain");
  }
  const blocks = [];
  for (let i = 0; i < hardWoven.length; i += 3) blocks.push(hardWoven.slice(i, i + 3));
  const breatherCount = Math.min(soft.length - 1, (blocks.length - 1) * 2);
  // Breathere tages JÆVNT FORDELT over det bløde udvalg (ikke kun fra den hårde ende):
  // ellers kan fronten ende som én homogen blok (fx 6× flat når multisættet er hilly-frit),
  // som den afsluttende cap så kun kan bryde ved at hive bjerg-etaper helt frem i uge 1.
  const breatherIdx = new Set();
  for (let i = 1; i <= breatherCount; i++) {
    let idx = Math.min(soft.length - 1, Math.round((i * soft.length) / (breatherCount + 1)));
    while (breatherIdx.has(idx) && idx < soft.length - 1) idx++;
    while (breatherIdx.has(idx) && idx > 0) idx--;
    breatherIdx.add(idx);
  }
  const front = soft.filter((_, i) => !breatherIdx.has(i));
  const breathers = [...breatherIdx].sort((a, b) => a - b).map((i) => soft[i]);
  const tail = [];
  for (let b = 0; b < blocks.length; b++) {
    tail.push(...blocks[b]);
    if (b < blocks.length - 1) tail.push(...breathers.splice(0, 2));
  }
  // Afsluttende pas med cap 3 på tværs af segment-grænserne (front|breathers|blokke kan
  // ellers kæde ens typer til 4+ i træk). Bagefter genplaceres det hårdeste terræn sidst
  // (pull-forward kan have flyttet det), så toGrandTourFinale's antagelse holder. Kan et
  // ekstremt multisæt (fx 4+ high_mountain og næsten intet blødt) ikke opfylde begge krav,
  // vinder hårdeste-sidst og runnet accepteres defensivt.
  const woven = capIdenticalRuns([...capIdenticalRuns(front), ...breathers, ...tail], 3);
  const hardType = hardWoven[hardWoven.length - 1];
  const li = woven.lastIndexOf(hardType);
  if (li !== -1 && li !== woven.length - 1) {
    woven.splice(li, 1);
    woven.push(hardType);
  }
  return woven;
}

// #3546 D: "ANDEN ITT i en GT bliver itt_hilly" (ejer-beslutning 17/8): retter at 7 D1-løb
// i dag kører 2 STRUKTURELT IDENTISKE enkeltstarter (samme flade itt-arketype to gange).
// Kører EFTER den fulde etape-rækkefølge er fastlagt (opening + finale), så "anden" er
// defineret i FAKTISK etape-kronologi (stage 1..N), ikke i scaffold-/trækrækkefølgen. Den
// FØRSTE itt (typisk åbnings-enkeltstarten, #2771) forbliver altid den flade "itt": kun en
// evt. ekstra itt (fra filler, op til TT-loftet DEFAULT_TT_CAP=2) omdøbes. 0 eller 1 itt i
// det endelige types-multisæt ⇒ no-op.
export function markSecondIttAsHilly(ordered) {
  const ittIndices = [];
  for (let i = 0; i < ordered.length; i++) if (ordered[i] === "itt") ittIndices.push(i);
  if (ittIndices.length < 2) return ordered;
  const out = ordered.slice();
  out[ittIndices[1]] = "itt_hilly";
  return out;
}

// #4539: SSOT for "to enkeltstarter ligner hinanden i samme løb" (ejer-ordlyd 31/8:
// "synes ikke de må minde så meget om hinanden"). Defineret som SAMME profile_type
// OG distance inden for et bånd — to tidskørsler med forskellig profile_type (fx
// "itt" + "itt_hilly", som markSecondIttAsHilly ovenfor og SHORT_RACE_TT_CAP allerede
// sikrer for hhv. GT'er og kortere etapeløb) tæller IKKE som ens, uanset distance.
// Bruges af invariant-auditten (der scanner EKSISTERENDE kalendere for #4539-klassen)
// og af reparationsscriptet (repairDuplicateItt.js) — samme predikat begge steder, så
// audit og reparation aldrig kan være uenige om hvad "ens" betyder.
export const TT_LOOKALIKE_DISTANCE_BAND_KM = 8;
export function looksLikeDuplicateTimeTrial(a, b) {
  if (!a || !b) return false;
  if (!isTimeTrial(a.profile_type) || !isTimeTrial(b.profile_type)) return false;
  if (a.profile_type !== b.profile_type) return false;
  // #4539 hærdning: `null`/`undefined` distance_km (historiske rækker fra FØR
  // pass 2 (rute-generering) eksisterede) må IKKE tælle som "distance 0" —
  // `Number(null) === 0` ville ellers matche ALLE par uden distance_km som
  // "identiske" uanset deres faktiske distance. Manglende distance er UKENDT,
  // ikke "samme", så et sådant par vurderes defensivt IKKE som duplikat.
  if (a.distance_km == null || b.distance_km == null) return false;
  const da = Number(a.distance_km);
  const db = Number(b.distance_km);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return false;
  return Math.abs(da - db) <= TT_LOOKALIKE_DISTANCE_BAND_KM;
}

// Find alle "ligner hinanden"-par blandt en liste tidskørsels-etaper for ÉT løb.
// stages: [{stage_number, profile_type, distance_km}, ...] (kun løbets egne etaper).
// Returnerer par sorteret efter stage_number, egnet til både audit-rapportering og
// til reparationsscriptet (som kun retter det SENESTE af et par, jf. #4539's opgave).
export function findDuplicateTimeTrialPairs(stages = []) {
  const tts = stages.filter((s) => isTimeTrial(s?.profile_type));
  const pairs = [];
  for (let i = 0; i < tts.length; i++) {
    for (let j = i + 1; j < tts.length; j++) {
      if (looksLikeDuplicateTimeTrial(tts[i], tts[j])) pairs.push([tts[i], tts[j]]);
    }
  }
  return pairs;
}

// GT-finale (#3326-korrektion 2026-08-04): flyt hårdeste terræn (crescendo-scaffoldens
// sidste element) til NÆSTSIDST, og sæt en flad/rullende etape (~78%) eller en EKSTRA
// enkeltstart ud over åbnings-ITT'en (~22%, kun hvis filleren gav én) som finale.
// Model: TdF/Giro (flad, ceremoniel slutdag) hhv. Vuelta-lignende enkeltstart-slut.
// research: 0/9 rigtige grand tours (2024-2026) sluttede på bjerg; hårdeste etape lå
// næstsidst i 88,9% af tilfældene — se raceStageOrderProfiles.js-docstringen.
const GT_FLAT_FINISH_CHANCE = 0.78;
function toGrandTourFinale(rng, scaffold) {
  const arr = scaffold.slice();
  const roll = rng(); // altid forbrugt — stabilt rng-forbrug uanset gren
  if (arr.length < 2) return arr;
  const hardest = arr.pop(); // crescendo-scaffold: sidste tilbageværende = hårdeste terræn
  const ittIdx = arr.indexOf("itt"); // ekstra ITT ud over åbnings-ITT'en, hvis filler gav én
  let finale;
  if (ittIdx !== -1 && roll >= GT_FLAT_FINISH_CHANCE) {
    finale = arr.splice(ittIdx, 1)[0];
  } else {
    const flatIdx = arr.findIndex((t) => FLAT_FAMILY.has(t));
    finale = flatIdx !== -1 ? arr.splice(flatIdx, 1)[0] : arr.pop(); // defensivt — flad er altid garanteret for GT
  }
  arr.push(hardest); // hårdeste → næstsidst (88,9% i researchen)
  arr.push(finale); // flad/enkeltstart → sidst (aldrig bjerg)
  return arr;
}

// ── #3326: finale-drevne ordnings-arketyper (ikke-GT etapeløb + generisk fallback) ──
// Vægtene bor i raceStageOrderProfiles.js (data, tunbar uden deploy). Se den fils
// docstring for research-baggrunden. GT bruger ALDRIG denne sti (grandTourOrder ovenfor).

const MOUNTAIN_FAMILY = new Set(["mountain", "high_mountain"]);
const CIRCUIT_FAMILY = new Set(["hilly", "classic"]); // IKKE "rolling" — den er sprint_finale-territorium, holder finale-typerne ikke-overlappende for målbarhed

// #3371 (spillerfeedback + ejer-direktiv 23/8): korte etapeløb (6-8 etaper) er mekaniske —
// målt i S3: La Course au Soleil itt>rolling>flat>itt>mountain>mountain>mountain>mountain
// (4 bjergetaper i træk til sidst), Tour du Léman hilly>flat>mountain>mountain>mountain>hilly
// (3 i træk). Den rå crescendo-scaffold (sortByHint) sorterer bjerg-familien sammen for
// enden — samme rodårsag som #4075 (GT), men GT's fix (weaveGrandTourScaffold) er scoped
// til GT-stien (orderAndBuildGrandTour) og rører ALDRIG denne sti.
//
// weaveMountainFamilyBlocks er en LOFT-PARAMETERISERET søster-funktion til
// weaveGrandTourScaffold, samme blok+breather-algoritme, men to forskelle med vilje:
//   1. blockSize=2 (mod GT's hårde 3) — issuet beder eksplicit om maks 2 i træk for korte
//      etapeløb, ikke GT's 3.
//   2. Tvinger IKKE det hårdeste terræn til sidste plads. GT skal altid slutte "rigtigt"
//      (toGrandTourFinale afhænger af det); et kort etapeløb skal derimod IKKE altid have
//      bjerg-finale (#3371's tredje krav) — her får finale-arketypen (summit_finale/
//      sprint_finale/tt_finale/circuit_finale, se orderAndBuildFinaleDriven) frit spil på
//      den allerede opbrudte scaffold i stedet.
// weaveGrandTourScaffold er URØRT (egen kopi af blok-algoritmen) — GT's ordning må ikke
// forringes (#4121, ejer-krav).
export function weaveMountainFamilyBlocks(scaffold, { blockSize = 2, family = MOUNTAIN_FAMILY } = {}) {
  const hard = scaffold.filter((t) => family.has(t));
  const soft = scaffold.filter((t) => !family.has(t));
  if (hard.length <= blockSize || soft.length < 1) return capIdenticalRuns(scaffold, blockSize);
  // #3371-forsyningsfix: et FAST blockSize-loft (chunk i grupper på præcis `blockSize`) kan
  // kræve flere breathere end der reelt findes bløde etaper til (fx 7 bjerg-etaper, kun 1
  // blød ⇒ 4 blokke krævede 3 breathere, men kun 1 fandtes) — de ubetjente blok-grænser
  // klæbede simpelthen sammen igen og gav runs på 4-7. I stedet: brug LIGE SÅ MANGE grupper
  // som forsyningen (`soft.length`) reelt tillader breathere til (aldrig flere end det
  // `blockSize`-ideelle antal), og fordel bjerg-etaperne SÅ JÆVNT som muligt over dem —
  // matematisk det bedst mulige resultat ved knap forsyning (samme "accepter defensivt ved
  // ekstreme multisæt"-filosofi som GT's weaveGrandTourScaffold, men uden at lade en hel
  // hale klumpe sammen undervejs).
  const idealGroups = Math.ceil(hard.length / blockSize);
  const groupCount = Math.max(1, Math.min(idealGroups, soft.length + 1));
  const blocks = [];
  const base = Math.floor(hard.length / groupCount);
  const extra = hard.length % groupCount;
  let hi = 0;
  for (let g = 0; g < groupCount; g++) {
    const size = base + (g < extra ? 1 : 0);
    blocks.push(hard.slice(hi, hi + size));
    hi += size;
  }
  // Mindst 1 breather mellem hvert blok-par (#3371: "mindst én ... mellem bjergblokke"),
  // begrænset af hvor mange bløde etaper der reelt findes (kan ikke give mere end vi har).
  const breatherCount = Math.min(soft.length, blocks.length - 1);
  const breatherIdx = new Set();
  for (let i = 1; i <= breatherCount; i++) {
    let idx = Math.min(soft.length - 1, Math.round((i * soft.length) / (breatherCount + 1)));
    while (breatherIdx.has(idx) && idx < soft.length - 1) idx++;
    while (breatherIdx.has(idx) && idx > 0) idx--;
    breatherIdx.add(idx);
  }
  const front = soft.filter((_, i) => !breatherIdx.has(i));
  const breathers = [...breatherIdx].sort((a, b) => a - b).map((i) => soft[i]);
  const tail = [];
  for (let b = 0; b < blocks.length; b++) {
    tail.push(...blocks[b]);
    if (b < blocks.length - 1) tail.push(...breathers.splice(0, 1));
  }
  // #3371: INGEN afsluttende cap-smoothing hen over hele det samlede array (til forskel fra
  // weaveGrandTourScaffold). blocks/breatherne herover er allerede optimalt fordelt givet
  // forsyningen (groupCount-beregningen ovenfor) — et efterfølgende cap-pas ville (målt) kunne
  // TRÆKKE den ene tilgængelige breather fra sin bevidste plads midt i blok-grænsen og dermed
  // FLYTTE et for-stort segment fra fronten om til HALEN, hvor der ikke findes en senere
  // breaker at trække fremad (cap-funktionens pull-forward-mekanik virker kun når der ER en
  // senere afviger) — værre, ikke bedre, ved knap forsyning.
  return [...capIdenticalRuns(front, blockSize), ...breathers, ...tail];
}
const FLAT_FAMILY = new Set(["flat", "rolling"]);

function isFeasibleOrderArchetype(name, types) {
  if (name === "tt_finale") return types.some(isTimeTrial);
  if (name === "circuit_finale") return types.some((t) => CIRCUIT_FAMILY.has(t));
  if (name === "sprint_finale") return types.some((t) => FLAT_FAMILY.has(t));
  return types.some((t) => MOUNTAIN_FAMILY.has(t)); // summit_finale + ukendt navn
}

// Konverter ÉN filler-slot (index >= protectedCount, aldrig en garanti) til targetType,
// så den ØNSKEDE finale-arketype bliver mulig uden at røre garanti-regionen. Prioriteret
// ofre-rækkefølge: flat → rolling → hilly/cobbles/classic. Ofrer ALDRIG mountain/
// high_mountain/itt — heller ikke som sidste udvej. #3326-regression fanget under
// sæson-måling: en tidligere "sidste udvej ofrer HVAD SOM HELST"-variant kunne (for
// filler-fattige arketyper som summit_tour, ofte kun 1 filler-plads) klobbe den ENESTE
// filler-plads selvom den var mountain/high_mountain, hvilket sænkede tier 3's summit-
// andel under realisme-båndet (#2755, verificeret 40/200→13/200 fail-rate-forskel på
// syntetiske sæsoner). Bjerge er IKKE fungible, flad/rullende/kuperet er. Returnerer
// false hvis der ikke findes en SIKKER filler-plads (ingen filler-plads overhovedet,
// ELLER alle filler-pladser er mountain/high_mountain/itt) — den kaldende
// resolveOrderArchetype falder da tilbage til et andet feasible ordnings-valg fremfor
// at ofre bjerg-terræn.
const FORCE_SACRIFICE_PRIORITY = Object.freeze(["flat", "rolling", "hilly", "cobbles", "classic"]);
function forceFillerType(types, protectedCount, targetType) {
  if (types.length <= protectedCount) return false;
  for (const pref of FORCE_SACRIFICE_PRIORITY) {
    for (let i = types.length - 1; i >= protectedCount; i--) {
      if (types[i] === pref) { types[i] = targetType; return true; }
    }
  }
  return false; // alle filler-pladser er mountain/high_mountain/itt — ofr dem aldrig
}

// Sikkerhedsnet når den trukne arketype hverken er feasible ELLER kan forceres (ingen
// filler-plads): vælg det bedste FEASIBLE alternativ fra samme vægt-tabel; findes intet,
// falder vi tilbage til summit_finale (altid feasible — alle stage-arketyper garanterer
// mindst ét bjerg-terræn).
function fallbackOrderArchetype(rng, types, weights, exclude) {
  const remaining = weights.filter((w) => w.value !== exclude && isFeasibleOrderArchetype(w.value, types));
  if (!remaining.length) return "summit_finale";
  return weightedPick(rng, remaining);
}

// Træk ÉN ordnings-arketype (vægtet) + gør den feasible (forcer filler om nødvendigt).
// Kan MUTERE `types` (forceFillerType) — det er tilsigtet: types er det midlertidige
// arbejds-array bygget af den kaldende builder, ikke et delt/frosset objekt.
function resolveOrderArchetype(rng, types, protectedCount, weights) {
  const picked = weightedPick(rng, weights);
  if (picked === "tt_finale" && !isFeasibleOrderArchetype("tt_finale", types)) {
    if (forceFillerType(types, protectedCount, "itt")) return picked;
    return fallbackOrderArchetype(rng, types, weights, picked);
  }
  if (picked === "circuit_finale" && !isFeasibleOrderArchetype("circuit_finale", types)) {
    if (forceFillerType(types, protectedCount, "hilly")) return picked;
    return fallbackOrderArchetype(rng, types, weights, picked);
  }
  return picked;
}

// sprint_finale: flyt ÉN flad/rullende etape til sidste plads (spec: "sidste etape
// flad"). Den hårdeste etape (crescendo-scaffoldens sidste før transform) placeres
// NÆSTSIDST langt de fleste gange (SPRINT_FINALE_EARLY_DECIDER_CHANCE).
//
// #3326-KORREKTION 2026-08-04: researchen (n=32) måler "hårdeste etape 3+ dage før
// finalen" til KUN 3,1% — den oprindelige 50/50 næstsidst/tredjesidst-default var
// forkert opstillet (tredjesidst "sker praktisk taget aldrig", ejer-direktiv 4/8, der
// bad om "næstsidste vs. sidste dag"). DOKUMENTERET FORTOLKNING: en LITERAL "hårdeste
// etape PÅ sidste dag" er strukturelt umulig INDEN I sprint_finale — arketypens egen
// definition ER at sidste etape er flad (det er hele grunden til at trække sprint_finale
// frem for summit_finale). Researchens "sidste dag"-andel (40,6% af ALLE ikke-GT-løb)
// realiseres derfor på ARKETYPE-niveau af summit_finale (hvor finalen SELV er den
// hårdeste etape), ikke inden i sprint_finale. Denne konstant erstatter den gamle
// tredjesidst-mulighed (50%) med researchens faktiske "tidligere end næstsidst"-andel
// (3,1%) i stedet for en selvmodsigende "hårdeste etape er flad"-gren. PROXY-FORBEHOLD:
// "hårdeste etape" måler etapeTYPE, ikke hvilken etape der reelt afgjorde klassementet
// — se docs/research/2026-08-04-stage-race-structure/README.md forbehold #1.
export const SPRINT_FINALE_EARLY_DECIDER_CHANCE = 0.03;
function toSprintFinale(rng, scaffold) {
  const n = scaffold.length;
  const rollEarly = rng() < SPRINT_FINALE_EARLY_DECIDER_CHANCE; // altid forbrugt — stabilt rng-forbrug uanset n
  if (n < 2) return scaffold.slice();
  const arr = scaffold.slice();
  // Foretræk en flad/rullende INSTANS der ikke allerede er åbneren (i>0), for variation;
  // fald tilbage til den første forekomst hvis den er den eneste.
  let flatIdx = arr.findIndex((t, i) => i > 0 && FLAT_FAMILY.has(t));
  if (flatIdx === -1) flatIdx = arr.findIndex((t) => FLAT_FAMILY.has(t));
  if (flatIdx === -1) return arr; // defensivt — flad er altid garanteret et sted
  const finale = arr.splice(flatIdx, 1)[0];
  if (!arr.length) { arr.push(finale); return arr; } // n var 1 (kan ikke ske for etapeløb, men totalt)
  const hardest = arr.pop(); // scaffold er crescendo — sidste tilbageværende er hårdest
  const wantEarly = rollEarly && arr.length >= 1;
  const insertAt = wantEarly ? arr.length - 1 : arr.length;
  arr.splice(Math.max(0, insertAt), 0, hardest);
  arr.push(finale);
  return arr;
}

// tt_finale: flyt den (garanterede/forcerede) enkeltstart til sidste plads. Resten
// forbliver crescendo — hvad end der var hårdest før (typisk bjerg) lander derved lige
// FØR enkeltstarten, som Tour de Suisse/Pologne/Romandie-modellen i researchen.
function toTtFinale(rng, scaffold) {
  const arr = scaffold.slice();
  const idx = arr.lastIndexOf("itt");
  if (idx === -1) return arr; // defensivt — resolveOrderArchetype har allerede sikret feasibility
  const [itt] = arr.splice(idx, 1);
  arr.push(itt);
  return arr;
}

// circuit_finale: flyt en kuperet (hilly/classic) etape til sidste plads. GC er
// "typisk allerede afgjort" fordi den hårdeste etape (var sidst i scaffolden) nu
// rykker frem — automatisk, uden ekstra logik.
function toCircuitFinale(rng, scaffold) {
  const arr = scaffold.slice();
  let idx = -1;
  for (let i = arr.length - 1; i >= 0; i--) { if (CIRCUIT_FAMILY.has(arr[i])) { idx = i; break; } }
  if (idx === -1) return arr; // defensivt — resolveOrderArchetype har allerede sikret feasibility
  const [val] = arr.splice(idx, 1);
  arr.push(val);
  return arr;
}

const ORDER_TRANSFORMS = Object.freeze({
  summit_finale: (rng, scaffold) => scaffold, // uændret crescendo — bjerg/high_mountain er allerede sidst
  sprint_finale: toSprintFinale,
  tt_finale: toTtFinale,
  circuit_finale: toCircuitFinale,
});

// Eksporteret for golden-tests: kør scaffold + transform for en EKSPLICIT ordnings-
// arketype (uden vægtet valg/forcing — testeren leverer et types-multisæt der allerede
// understøtter den ønskede arketype).
export function applyOrderArchetype(rng, types, orderArchetype) {
  const scaffold = sortByHint(rng, types);
  const transform = ORDER_TRANSFORMS[orderArchetype] ?? ORDER_TRANSFORMS.summit_finale;
  return transform(rng, scaffold);
}

// Åbnings-variation (spec: reel chance for ikke-flad åbning). Søger EFTER finale-
// ordningen, i det åbne midterfelt (index 1..length-2) — rører ALDRIG index 0's
// nuværende indhold ind i finale-slottet (length-1), så den aldrig kannibaliserer en
// allerede placeret finale (fx tt_finales enkeltstart).
export function applyOpeningVariety(rng, ordered) {
  const roll = rng(); // altid forbrugt — stabilt rng-forbrug
  if (ordered.length < 3 || roll >= OPENING_VARIETY_CHANCE) return ordered;
  for (const cand of OPENING_VARIETY_CANDIDATES) {
    for (let i = 1; i < ordered.length - 1; i++) {
      if (ordered[i] === cand) {
        const arr = ordered.slice();
        [arr[0], arr[i]] = [arr[i], arr[0]];
        return arr;
      }
    }
  }
  return ordered;
}

// Finale-drevet ordning + map til etaper. Bruges af ALLE ikke-GT etapeløbs-arketyper +
// generisk fallback (terrainArchetype=null → DEFAULT_ORDER_WEIGHTS).
/**
 * @param {S5Rng} rng @param {string[]} types @param {number} stages @param {any} race
 * @param {string | null} terrainArchetype @param {number} protectedCount @param {StageFactory} [make]
 * @param {string[] | null} [fillerTypes]  kun S5 (#6367), se applyFillerTypes
 */
function orderAndBuildFinaleDriven(rng, types, stages, race, terrainArchetype, protectedCount, make = toStage, fillerTypes = null) {
  types.length = stages; // defensiv trim (parity med orderAndBuildGrandTour)
  const weights = orderWeightsFor(terrainArchetype);
  const orderArchetype = resolveOrderArchetype(rng, types, protectedCount, weights);
  if (fillerTypes) applyFillerTypes(types, protectedCount, fillerTypes, orderArchetype, stages, race);
  // #3371: bryd bjerg-blokke op FØR finale-arketypen anvendes (samme rækkefølge som GT's
  // egen weaveGrandTourScaffold → toGrandTourFinale) — se weaveMountainFamilyBlocks'
  // docstring for hvorfor loft=2 og "hårdeste sidst" ikke tvinges her.
  const scaffold = weaveMountainFamilyBlocks(sortByHint(rng, types));
  const transform = ORDER_TRANSFORMS[orderArchetype] ?? ORDER_TRANSFORMS.summit_finale;
  let ordered = transform(rng, scaffold);
  ordered = applyOpeningVariety(rng, ordered);
  // #3371 andet pas: BÅDE finale-transformen (sprint_finale/tt_finale/circuit_finale flytter
  // én etape ud af midten til sidste plads) OG applyOpeningVariety (kan bytte en breather om
  // på plads 0) kan lukke et hul første-pas-vævningen bevidst efterlod og gensammenføje to
  // bjerg-blokke til 3+ i træk (målt begge veje: mountain_tour/summit_tour, 6-8 etaper).
  // Er sidste plads IKKE bjerg (garanteret af sprint_finale/tt_finale/circuit_finale — deres
  // egen regel), fredes den og RESTEN re-væves fra bunden: boundary-sikkert, fordi et
  // ikke-bjerg-element aldrig kan forlænge et bjerg-run på tværs af grænsen. Er sidste plads
  // BJERG (kun muligt for summit_finale), giver fredning IKKE mening — vævningen skal have
  // frit spil over HELE arrayet, ellers kan et bjerg-run fra "resten" støde direkte op mod
  // den fredede bjerg-finale og danne præcis det run vi prøver at undgå. Finalen må desuden
  // gerne flytte sig her (#3371's tredje krav: ikke ALTID den hårdeste, ikke ALDRIG).
  if (ordered.length > 3) {
    if (MOUNTAIN_FAMILY.has(ordered[ordered.length - 1])) {
      ordered = weaveMountainFamilyBlocks(ordered);
    } else {
      const finale = ordered[ordered.length - 1];
      ordered = [...weaveMountainFamilyBlocks(ordered.slice(0, -1)), finale];
    }
  }
  return ordered.map((/** @type {string} */ profileType, /** @type {number} */ i) => make(rng, profileType, i + 1, race, true));
}

// Generisk: garanterer ≥1 flad + ≥1 bjerg; kort TT muligt ved N≥5. STAGE_FILLER_WEIGHTS
// har ingen TT, så generisk kan ikke akkumulere TT fra filler ud over det indledende
// 70%-træk; TT-loftet håndhæves alligevel defensivt (guaranteed TT ⊆ de 2 første pladser).
// #3326: rækkefølgen er nu finale-drevet (DEFAULT_ORDER_WEIGHTS), ikke længere ren
// crescendo — konsistent med de kendte arketyper i stedet for en to-tier legacy-adfærd.
/** @param {S5Rng} rng @param {number} stages @param {any} race @param {StageFactory} [make] */
function buildStageRaceGeneric(rng, stages, race, make = toStage) {
  const types = ["flat", "mountain"];
  if (stages >= 5 && rng() < 0.7) types.push("itt");
  const protectedCount = types.length; // flad+bjerg(+evt. itt) = garantier
  while (types.length < stages) types.push(weightedPick(rng, STAGE_FILLER_WEIGHTS));
  capTimeTrials(rng, types, protectedCount, STAGE_FILLER_WEIGHTS, stages);
  return orderAndBuildFinaleDriven(rng, types, stages, race, null, protectedCount, make);
}

// Arketype-drevet: garantier (force-include, trimmet til stages) + filler-vægte.
// TT-loftet (#2029) håndhæves EFTER filler er lagt på: filler-tilføjede TT ud over
// loftet re-rulles til ikke-TT-terræn, mens arketypens garanterede TT bevares.
// #3326: grandTourOrder (kun grand_tour) bruger sin egen finale-drevne GT-ordning
// (orderAndBuildGrandTour); alle andre arketyper går gennem den generelle
// ORDER_ARCHETYPES-fordeling.
// Garantier + filler-træk + TT-loft: etapeløbets type-multisæt FØR rækkefølgen. Første
// rng-forbruger i et arketype-etapeløb, så s5StageRaceFillerSlots kan genskabe det præcise
// naturlige træk uden at bygge løbet.
/** @param {S5Rng} rng @param {number} stages @param {any} cfg */
function drawArchetypeTypes(rng, stages, cfg) {
  const types = cfg.guarantees.slice(0, stages);
  const protectedCount = types.length; // guarantees = beskyttet region
  while (types.length < stages) types.push(weightedPick(rng, cfg.filler));
  capTimeTrials(rng, types, protectedCount, cfg.filler, stages);
  return { types, protectedCount };
}

/**
 * @param {S5Rng} rng @param {number} stages @param {any} cfg @param {any} race @param {StageFactory} [make]
 * @param {string[] | null} [fillerTypes]  kun S5 (#6367): divisionens kvote-fordelte filler-typer
 *   (s5TierTerrainQuota.js). Trækket ovenfor forbruges uændret, så rækkefølgens rng-strøm er
 *   den samme; kun filler-pladsernes værdier erstattes.
 */
function buildStageRaceArchetype(rng, stages, cfg, race, make = toStage, fillerTypes = null) {
  const { types, protectedCount } = drawArchetypeTypes(rng, stages, cfg);
  if (cfg.grandTourOrder) return orderAndBuildGrandTour(rng, types, stages, race, cfg.openingItt ? "itt" : null);
  return orderAndBuildFinaleDriven(rng, types, stages, race, race?.terrain_archetype, protectedCount, make, fillerTypes);
}

/**
 * #6367: erstat filler-pladserne med divisionens kvote-fordelte typer. Sker EFTER
 * ordnings-arketypen er valgt (og evt. har forceret en filler-plads, forceFillerType), så
 * fordelingen ser løbets endelige type-multisæt. Arketypen skal stadig kunne lade sig gøre,
 * og TT-loftet (#2029) holder.
 * @param {string[]} types @param {number} protectedCount @param {string[]} fillerTypes
 * @param {string} orderArchetype @param {number} stages @param {any} race
 */
function applyFillerTypes(types, protectedCount, fillerTypes, orderArchetype, stages, race) {
  const label = race?.name ?? race?.id;
  if (fillerTypes.length !== types.length - protectedCount) {
    throw new Error(`fillerTypes: ${fillerTypes.length} types for ${types.length - protectedCount} filler slots (${label})`);
  }
  // summit_finale vælges uden feasibility-tjek (resolveOrderArchetype); kravet er derfor kun
  // at fordelingen ikke gør en arketype umulig som det naturlige træk kunne.
  const wasFeasible = isFeasibleOrderArchetype(orderArchetype, types);
  types.splice(protectedCount, fillerTypes.length, ...fillerTypes);
  if (types.filter(isTimeTrial).length > timeTrialCap(types.slice(0, protectedCount), stages)) {
    throw new Error(`fillerTypes exceed the time-trial cap (#2029) for ${label}`);
  }
  if (wasFeasible && !isFeasibleOrderArchetype(orderArchetype, types)) {
    throw new Error(`fillerTypes make the order archetype "${orderArchetype}" infeasible for ${label}`);
  }
}

// Etapeløb: arketype-sti hvis kendt arketype, ellers generisk.
/**
 * @param {S5Rng} rng @param {number} stages @param {any} cfg @param {any} race @param {StageFactory} [make]
 * @param {string[] | null} [fillerTypes]
 */
function buildStageRace(rng, stages, cfg, race, make = toStage, fillerTypes = null) {
  return cfg?.kind === "stage" ? buildStageRaceArchetype(rng, stages, cfg, race, make, fillerTypes) : buildStageRaceGeneric(rng, stages, race, make);
}

// ═══════════════════════════════════════════════════════════════════════════════════
// S5-modellen (#6359, Spor 1). Spec: docs/superpowers/specs/2026-10-12-s5-etapeprofiler-design.md
//
// Vælges med generateRaceStageProfiles(race, { profileModel: "s5" }). Default er v5, som er
// bit-identisk med før (pass1-golden.json er uændret). Grunden til at S5 er en valgt model og
// ikke en udskiftning: kalenderens eksisterende gates (K-B-komposition, §7b-finalebånd,
// realisme-båndene) kender kun v5's afslutninger, og S5's benchmark-gate bygges i et
// parallelt spor (#6367). Kalender-stien slår S5 til når gaten er på plads - ét kald-sted.
//
// Hvad S5 gør pr. etape (toStageS5):
//   1. pass 1 vælger et terræn-MÅL præcis som v5 (samme arketyper, garantier, filler-vægte,
//      rækkefølge og samme ét rng-kald pr. etape, så typerne og rækkefølgen er de samme),
//   2. ruten trækker stignings-sættet for målet; typen LÆSES af stigningerne (B+),
//   3. afslutningen vælges af pass 1's kvantil, men kun blandt matrixens afslutninger for
//      det afledte terræn (S5_FINISH_WEIGHTS), og ruten placerer stigningerne efter den.
// Grand Tours (arketype grand_tour) bygges i stedet af ejerens kvoter + ugestruktur.
// ═══════════════════════════════════════════════════════════════════════════════════

// Afslutnings-vægte pr. terræn. Kilden er benchmarkens 315 Grand Tour-etaper
// (backend/lib/__fixtures__/s5Benchmark.gt-2021-2025.json): antallet af hver afslutning pr. terræn,
// MED de celler matrixen (spec §3) ikke tillader fjernet - benchmarken blev klassificeret
// før kort 5's rettelser og har derfor enkelte afslutninger matrixen nu forbyder. En
// afslutning med vægt 0 fandtes ikke i benchmarken for det terræn; matrixen tillader den,
// men generatoren opfinder ikke en andel benchmarken ikke viser. Bjergtoppene i en Grand
// Tour styres af kvoten (S5_GRAND_TOUR_QUOTAS), ikke af disse vægte.
export const S5_FINISH_WEIGHTS = Object.freeze({
  flat: Object.freeze([{ value: "flat_sprint", weight: 48 }, { value: "uphill_sprint", weight: 6 }]),
  rolling: Object.freeze([{ value: "flat_sprint", weight: 8 }, { value: "uphill_sprint", weight: 1 }, { value: "punch", weight: 0 }]),
  hilly: Object.freeze([
    { value: "flat_sprint", weight: 29 }, { value: "uphill_sprint", weight: 4 }, { value: "punch", weight: 6 },
    { value: "wall_finish", weight: 6 }, { value: "descent", weight: 22 },
  ]),
  medium_mountain: Object.freeze([
    { value: "flat_sprint", weight: 14 }, { value: "punch", weight: 1 }, { value: "wall_finish", weight: 1 },
    { value: "long_climb", weight: 5 }, { value: "descent", weight: 8 },
  ]),
  mountain: Object.freeze([{ value: "long_climb", weight: 44 }, { value: "descent", weight: 11 }]),
  high_mountain: Object.freeze([{ value: "long_climb", weight: 38 }, { value: "descent", weight: 11 }]),
});

/** @typedef {() => number} S5Rng */
/** @typedef {(rng: S5Rng, targetType: string, stageNumber: number, race: any, isStageRace: boolean) => any} StageFactory */

/**
 * @param {S5Rng} rng @param {string} targetType @param {number} stageNumber @param {any} race
 * @param {boolean} isStageRace @param {{ finish?: string | null, shortItt?: boolean, signature?: any }} [opts]
 *   signature  kun identitets-stien (#6857): signaturens stigning/sektor for netop denne etape
 */
function toStageS5(rng, targetType, stageNumber, race, isStageRace, { finish = null, shortItt = false, noPrologue = false, signature = null } = {}) {
  // Ét pass 1-rng-kald pr. etape, præcis som v5's drawFinale - så S5 ser samme typer og
  // samme rækkefølge som v5. En Grand Tour-etape med en kvote-tildelt afslutning trækker
  // intet (GT-stien har sin egen strøm).
  const u = finish ? null : rng();
  // #6857: en signatur-stigning bestemmer om etapen ender på toppen. summit null (alle andre
  // kald) = samme kvantil-træk som før; true = bjergtop; false = samme kvantil uden bjergtop.
  const chooseFinish = (/** @type {string} */ terrain, /** @type {{ summit?: boolean | null }} */ { summit = null } = {}) => {
    if (finish) return finish;
    // #8259: uden for en Grand Tour gælder S6-vægtene (stageProfileTypes.js afsnit 5).
    // #8830: ungdommen (U23/junior) har egne vaegte, ogsaa i mini-GT'erne.
    // Kun fra S6 (isS6Race); S3-S5 bruger S5-tabellen uaendret.
    const s6 = !isS6Race(race) ? null : youthFinishWeightsFor(terrain, race?.squad)
      ?? (isStageRace && race?.terrain_archetype === "grand_tour" ? null : roadFinishWeightsFor(terrain, targetType, race?.race_class ?? null));
    const weights = /** @type {any} */ (s6 ?? /** @type {Record<string, any>} */ (S5_FINISH_WEIGHTS)[terrain]);
    if (summit === true) return "long_climb";
    if (summit === false) return pickByQuantile(weights.filter((/** @type {any} */ it) => it.value !== "long_climb"), u);
    return pickByQuantile(weights, u);
  };
  const { terrain, ...route } = attachRouteS5({ stage_number: stageNumber, profile_type: targetType }, race, isStageRace, { chooseFinish, shortItt, ...(noPrologue ? { noPrologue } : {}), ...(signature ? { signature } : {}) });
  // Typen afledes af ruten for alle terræn-mål. Brosten, grus, klassiker og tidskørsler er
  // formater/underlag og beholder deres type; deres terræn er B+(climbs) og afslutningen
  // ligger stadig inden for matrixen for det terræn.
  const profileType = TERRAIN_TYPES.includes(targetType) ? terrain : targetType;
  const base = {
    stage_number: stageNumber,
    profile_type: profileType,
    finale_type: route.finale_type,
    demand_vector: demandVectorFor(profileType),
  };
  const merged = { ...base, ...route };
  const { segments, weather } = attachSegmentsAndWeather(merged, race, stageNumber);
  // #6594: højdeprofilen har sin egen rng-strøm; alle felter ovenfor er uændrede.
  const elevation_profile = buildElevationProfile({ ...merged, segments }, elevationSeedKey(race, stageNumber), { bumpDescents: isS7Race(race) });
  return { ...merged, segments, weather, elevation_profile, generator_version: S5_GENERATOR_VERSION };
}

// ── Grand Tours (spec §5, kort 5): ejerens kvoter pr. GT-type ──────────────────────
//
// Antal etaper pr. terræn. `summits` = heraf bjergtop. Holdtidskørslen (Vuelta-typen)
// genereres kun når motorens TTT er godkendt (allowTtt); ellers bliver den en enkeltstart.
export const S5_GRAND_TOUR_QUOTAS = Object.freeze({
  tour:   Object.freeze({ high_mountain: 5, mountain: 1, medium_mountain: 1, hilly: 5, rolling: 1, flat: 3, itt: 2, ttt: 0, summits: 4 }),
  giro:   Object.freeze({ high_mountain: 2, mountain: 4, medium_mountain: 2, hilly: 4, rolling: 0, flat: 3, itt: 2, ttt: 0, summits: 4 }),
  vuelta: Object.freeze({ high_mountain: 2, mountain: 6, medium_mountain: 2, hilly: 2, rolling: 0, flat: 3, itt: 1, ttt: 1, summits: 7 }),
});
const S5_QUOTA_ROAD_TYPES = Object.freeze(["high_mountain", "mountain", "medium_mountain", "hilly", "rolling", "flat"]);

/**
 * GT-typen: Tour-klassen er Tour-typen; ellers afgør løbets region (Giro/Vuelta).
 * @param {any} race
 * @returns {"tour" | "giro" | "vuelta"}
 */
export function grandTourTypeFor(race) {
  if (race?.race_class === "TourFrance") return "tour";
  const region = regionOf(race?.name);
  if (region === "fr") return "tour";
  if (region === "it") return "giro";
  if (region === "es") return "vuelta";
  return Number(race?.stages) >= 18 ? "tour" : "giro";
}

/**
 * Kvoten som et type-multisæt for en GT med `stages` etaper. Har løbet et andet antal
 * etaper end kvoten (18/17/17), skaleres landevejs-typerne med største-rest-metoden;
 * tidskørslerne holdes faste. Ren funktion.
 *
 * @param {string} gtType
 * @param {number} stages
 * @param {{ allowTtt?: boolean, maxTimeTrials?: number|null, minRoadStages?: Readonly<Record<string, number>>|null }} [opts]
 *   minRoadStages  mindste antal etaper pr. landevejsterraen (#9164, U23's korte GT'er fra S7)
 * @returns {{ types: string[], summits: number }}
 */
export function grandTourQuotaTypes(gtType, stages, { allowTtt = false, maxTimeTrials = null, minRoadStages = null } = {}) {
  /** @type {Record<string, number>} */
  const q = /** @type {Record<string, any>} */ (S5_GRAND_TOUR_QUOTAS)[gtType] ?? S5_GRAND_TOUR_QUOTAS.tour;
  // #8830 (ejer 27/11): junior-mini-GT'en har kun een enkeltstart; ingen holdtidskoersel.
  const capTt = Number.isInteger(maxTimeTrials);
  const ttt = allowTtt && !capTt ? q.ttt : 0;
  const itt = capTt ? Math.min(q.itt + q.ttt, /** @type {number} */ (maxTimeTrials)) : q.itt + (allowTtt ? 0 : q.ttt);
  const roadTarget = Math.max(0, stages - itt - ttt);
  const roadTotal = S5_QUOTA_ROAD_TYPES.reduce((s, t) => s + q[t], 0);
  const scale = (/** @type {number} */ target, /** @type {ReadonlySet<string>} */ exclude) => {
    const terrains = S5_QUOTA_ROAD_TYPES.filter((t) => !exclude.has(t));
    const total = terrains.reduce((s, t) => s + q[t], 0);
    const exact = terrains.map((t) => (q[t] * target) / total);
    const counts = exact.map((e) => Math.floor(e + 1e-9));
    let rest = target - counts.reduce((s, c) => s + c, 0);
    const order = exact.map((e, k) => k).sort((a, b) => (exact[b] - counts[b]) - (exact[a] - counts[a]) || a - b);
    for (let i = 0; rest > 0; i = (i + 1) % order.length, rest--) counts[order[i]] += 1;
    return Object.fromEntries(terrains.map((t, k) => [t, counts[k]]));
  };
  const counts = roadCountsWithMinimum(minRoadStages ?? {}, scale, roadTarget);
  /** @type {string[]} */
  const types = [];
  S5_QUOTA_ROAD_TYPES.forEach((t) => { for (let i = 0; i < counts[t]; i++) types.push(t); });
  for (let i = 0; i < ttt; i++) types.push("ttt");
  for (let i = 0; i < itt; i++) types.push("itt");
  const summits = Math.round((q.summits * roadTarget) / roadTotal);
  return { types, summits };
}

/**
 * Ugestrukturen (spec §5): én kort enkeltstart tidligt (etape 1) og én sent (sidste
 * tredjedel eller sidste dag); sidste dag flad eller enkeltstart; kongeetapen (det
 * hårdeste terræn) næstsidst, altså i sidste tredjedel; ingen højbjerg i første
 * tredjedel. Resten vævet som v5's GT (#4075: bjerg-familien i blokke, maks 3 ens i træk).
 * Deterministisk givet rng. Returnerer typerne i etape-rækkefølge.
 *
 * @param {S5Rng} rng
 * @param {string[]} types
 * @returns {string[]}
 */
export function orderGrandTourS5(rng, types, { s6 = false, lastTtOnly = false } = {}) {
  const n = types.length;
  const pool = types.slice();
  const take = (/** @type {string} */ t) => { const i = pool.indexOf(t); if (i === -1) return null; pool.splice(i, 1); return t; };
  const slots = new Array(n).fill(null);
  // #8830: en mini-GT (ungdom, #7471) er kortere end en rigtig GT. Tredjedelene rundes op,
  // og den sene enkeltstart er sidste etape, saa kongeetapen kan ligge naestsidst i sidste
  // tredjedel. Samme regel i benchmark-gatens checkGrandTour. Rigtige GT'er er uroerte.
  const mini = s6 && n < GRAND_TOUR_MIN_STAGES;
  const third = mini ? Math.ceil(n / 3) : Math.floor(n / 3);
  const firstThirdEnd = third; // indeks < firstThirdEnd = første tredjedel
  const lastThirdStart = n - third; // indeks >= lastThirdStart = sidste tredjedel
  const roll = rng(); // altid forbrugt
  const ttCount = pool.filter(isTimeTrial).length;

  // #8830 (ejer 27/11): junior-mini-GT'ens ene enkeltstart er den SIDSTE etape (ikke den foerste).
  if (lastTtOnly && ttCount === 1 && n >= 2) slots[n - 1] = take("itt") ?? take("ttt");
  else if (ttCount >= 1) slots[0] = take("ttt") ?? take("itt");
  const ittLast = ttCount >= 2 && (mini || roll >= GT_FLAT_FINISH_CHANCE);
  if (n >= 2 && slots[n - 1] == null) slots[n - 1] = ittLast ? take("itt") : (take("flat") ?? take("rolling") ?? null);

  const lateTt = pool.find(isTimeTrial);
  if (lateTt) {
    const options = [];
    for (let i = Math.max(1, lastThirdStart); i <= n - 3; i++) if (slots[i] == null) options.push(i);
    const at = options.length ? options[Math.floor(rng() * options.length)] : slots.findIndex((s, i) => s == null && i > 0);
    if (at >= 0) slots[at] = take(lateTt);
  }

  // Resten: v5's crescendo + GT-vævning. Det hårdeste terræn ligger sidst i vævningen og
  // lander dermed på den sidste ledige plads, som er næstsidste etape (kongeetapen).
  const free = slots.map((s, i) => (s == null ? i : -1)).filter((i) => i >= 0);
  const woven = weaveGrandTourScaffold(sortByHint(rng, pool));
  free.forEach((slotIdx, k) => { slots[slotIdx] = woven[k] ?? "flat"; });

  // Ingen højbjerg i første tredjedel: byt med det første ikke-bjerg-terræn efter den.
  const queenIdx = free[free.length - 1];
  for (let i = 0; i < firstThirdEnd; i++) {
    if (slots[i] !== "high_mountain") continue;
    const j = free.find((f) => f >= firstThirdEnd && f !== queenIdx && !GT_MOUNTAIN_FAMILY.has(slots[f]) && !isTimeTrial(slots[f]));
    if (j != null) [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return markSecondIttAsHilly(slots);
}

/**
 * Afslutninger for en ordnet GT (spec §3 + §5). Præcis `summits` bjergtoppe blandt
 * etaperne der kan have en (mellembjerg/bjerg/højbjerg), valgt uden tilbagelægning med
 * terrænets bjergtop-andel som vægt; de øvrige af dem får en afslutning fra matrixen uden
 * bjergtop. Alle andre landevejsetaper trækker fra S5_FINISH_WEIGHTS. Tidskørsler: null.
 *
 * @param {S5Rng} rng
 * @param {string[]} ordered
 * @param {number} summits
 * @param {string | null} [squad]
 * @param {{ s6?: boolean, quotaType?: string | null, flatSprints?: boolean }} [opts]
 *   flatSprints  #9164 (U23's korte GT'er fra S7): flade etaper ender altid i massespurt
 *   quotaType  #9431 (senior-GT fra S7): GT-typen, hvis etaperne uden bjergtop faar faste
 *              afslutninger (GT_FINISH_QUOTAS_S7) paa tilfaeldige pladser i stedet for frie traek.
 * @returns {Array<string | null>}
 */
export function assignGrandTourFinishes(rng, ordered, summits, squad = null, { s6 = false, quotaType = null, flatSprints = false } = {}) {
  /** @type {Array<string | null>} */
  const finishes = ordered.map(() => null);
  // #8830: en ungdoms-mini-GT bruger ungdommens vaegte paa de terraener der har en raekke;
  // bjerg og hoejbjerg (og senior) bruger benchmarkens GT-vaegte som foer.
  /** @type {Record<string, ReadonlyArray<{ value: string, weight: number }>>} */
  const finishWeights = !s6 ? S5_FINISH_WEIGHTS : Object.fromEntries(Object.entries(S5_FINISH_WEIGHTS).map(([t, w]) => [
    t, (squad ? youthFinishWeightsFor(t, squad) : null) ?? /** @type {any} */ (GT_FINISH_WEIGHTS_S6)[t] ?? w,
  ]));
  const shareOf = (/** @type {string} */ t) => {
    const w = finishWeights[t];
    const total = w.reduce((s, it) => s + it.weight, 0);
    return (w.find((it) => it.value === "long_climb")?.weight ?? 0) / total;
  };
  const eligible = ordered.map((t, i) => (S5_SUMMIT_CATEGORIES[t] ? i : -1)).filter((i) => i >= 0);
  const chosen = new Set();
  // #8830: en ungdoms-mini-GT ender paa toppen af alle sine bjerg- og hoejbjergetaper (opad-
  // maalet for U23/junior); senior-GT'er foelger benchmarkens bjergtop-kvote som foer.
  const want = s6 && squad ? eligible.length : Math.min(summits, eligible.length);
  while (chosen.size < want) {
    const remaining = eligible.filter((i) => !chosen.has(i));
    const items = remaining.map((i) => ({ value: i, weight: shareOf(ordered[i]) }));
    const total = items.reduce((s, it) => s + it.weight, 0);
    chosen.add(total > 0 ? weightedPick(rng, items) : remaining[0]);
  }
  if (quotaType) {
    chosen.forEach((i) => { finishes[i] = "long_climb"; });
    for (const terrain of new Set(ordered.filter((t) => !isTimeTrial(t)))) {
      const slots = ordered.map((t, i) => (t === terrain && !chosen.has(i) ? i : -1)).filter((i) => i >= 0);
      const quota = gtFinishQuotaFor(quotaType, terrain, slots.length);
      // Fisher-Yates paa pladserne: antallet er fast, placeringen er tilfaeldig.
      for (let k = slots.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); [slots[k], slots[j]] = [slots[j], slots[k]]; }
      slots.forEach((slot, k) => { finishes[slot] = quota[k]; });
    }
    return finishes;
  }
  ordered.forEach((t, i) => {
    if (isTimeTrial(t)) return;
    if (chosen.has(i)) { finishes[i] = "long_climb"; return; }
    if (flatSprints && t === "flat") { finishes[i] = "flat_sprint"; return; }
    const options = (finishWeights[t] ?? []).filter((it) => !(eligible.includes(i) && it.value === "long_climb"));
    finishes[i] = weightedPick(rng, options.length ? options : [{ value: FINISH_MATRIX[t][0], weight: 1 }]);
  });
  return finishes;
}

/** @param {S5Rng} rng @param {number} stages @param {any} race @param {{ allowTtt?: boolean }} [opts] */
function buildGrandTourS5(rng, stages, race, { allowTtt = false } = {}) {
  const s6 = isS6Race(race); // #8830: mini-GT, S6-GT-vaegte og ungdommens vaegte kun fra S6
  const juniorMini = s6 && race?.squad === "junior" && stages < GRAND_TOUR_MIN_STAGES;
  const u23Short = isS7Race(race) && race?.squad === "u23" && stages < GRAND_TOUR_MIN_STAGES ? U23_SHORT_GRAND_TOUR_FROM_S7 : null; // #9164
  const maxTimeTrials = juniorMini ? 1 : u23Short?.timeTrials ?? null;
  const gtType = grandTourTypeFor(race);
  const { types, summits } = grandTourQuotaTypes(gtType, stages, { allowTtt, maxTimeTrials, minRoadStages: u23Short?.minRoadStages });
  const ordered = orderGrandTourS5(rng, types, { s6, lastTtOnly: maxTimeTrials === 1 });
  const youthSquad = s6 && youthFinishWeightsFor("hilly", race?.squad) ? race.squad : null;
  // #9431: faste afslutninger kun i seniorens GT'er fra S7; ungdommen har sine egne vaegte.
  const quotaType = isS7Race(race) && !youthSquad ? gtType : null;
  const finishes = assignGrandTourFinishes(rng, ordered, summits, youthSquad, { s6, quotaType, flatSprints: u23Short != null });
  return ordered.map((t, i) => toStageS5(rng, t, i + 1, race, true, {
    finish: finishes[i],
    shortItt: i === 0 && t === "itt",
  }));
}

// ═══════════════════════════════════════════════════════════════════════════════════
// Løbsidentitet (#6857, spor L2 #6928). Design: docs/superpowers/specs/
// 2026-10-18-6857-loebsidentitet-teknisk-design.md §2. Ejerbeslutningerne er låst på #6857.
//
// HVAD. Et kort etapeløb med `race_identity_type` (race_pool, L1) bygges af typens faste
// profil i stedet for sin terrain_archetype: garantier, filler-typer og en ordning. Løbets
// `signature` (1-2 faste kendetegn) låses før ordningen (pass 1: etapetype + plads) og i
// ruten (pass 2: navngiven stigning eller sektor, applySignature i raceRouteGenerator.js).
// Et monument med `authored_route` får sin håndskrevne rute (kun vejr, segmenter og
// højdeprofil beregnes).
//
// HVOR. Kun profileModel "s5". v5 (S1-S4) læser aldrig felterne og er bit-identisk, og
// S5 uden type/rute er bit-identisk med før (samme rng-forløb, samme stempel 6). Identitets-
// stien stemples IDENTITY_GENERATOR_VERSION (7), så de regenererede rækker kan skelnes.
//
// FAIL-CLOSED. En ukendt type, en ugyldig signatur, en type på en Grand Tour, en signatur
// der modsiger typen (bjerg i et bjergfrit løb) eller en håndskreven rute på et etapeløb
// kaster med løbets navn. Ingen stille fallback til den gamle sti.
// ═══════════════════════════════════════════════════════════════════════════════════

export const IDENTITY_GENERATOR_VERSION = 7;

const w = (/** @type {string} */ value, /** @type {number} */ weight) => Object.freeze({ value, weight });

// Tabellen i design §2. `guarantees` står i prioriteret rækkefølge (en signatur der kræver
// en ny etapetype i et løb uden filler-plads, overtager den SIDSTE garanti). `filler` er de
// eneste typer en filler-plads kan få - også efter divisionens kvote-fordeling
// (s5TierTerrainQuota.js læser dem via s5StageRaceFillerSlots). `order` er ordnings-
// arketypens vægte (samme format som raceStageOrderProfiles.js). `mountainFree` = typen
// lover et etapeløb uden bjerg- og højbjergetape (#3327's tælling); filleren kan aldrig give
// én, og en signatur der ville, kaster. `locks` er typens egne faste pladser.
export const IDENTITY_PROFILES = Object.freeze({
  sprinters: Object.freeze({
    guarantees: Object.freeze(["flat", "flat", "hilly"]),
    filler: Object.freeze([w("flat", 45), w("rolling", 35), w("hilly", 20)]),
    order: Object.freeze([w("sprint_finale", 1)]),
    mountainFree: true,
  }),
  climbers_gt_prelude: Object.freeze({
    guarantees: Object.freeze(["mountain", "high_mountain", "flat"]),
    filler: Object.freeze([w("hilly", 30), w("mountain", 30), w("medium_mountain", 25), w("high_mountain", 20), w("itt", 15)]),
    order: Object.freeze([w("summit_finale", 1)]),
    mountainFree: false,
  }),
  hilly: Object.freeze({
    guarantees: Object.freeze(["hilly", "hilly", "rolling"]),
    filler: Object.freeze([w("hilly", 40), w("rolling", 25), w("medium_mountain", 20), w("flat", 15)]),
    order: Object.freeze([w("circuit_finale", 1)]),
    mountainFree: true,
  }),
  cobbles_benelux: Object.freeze({
    guarantees: Object.freeze(["cobbles", "flat", "hilly"]),
    filler: Object.freeze([w("cobbles", 30), w("flat", 40), w("rolling", 30)]),
    order: Object.freeze([w("sprint_finale", 50), w("circuit_finale", 50)]),
    mountainFree: true,
  }),
  // Prologen er etape 1 (prolog-båndet), den kuperede enkeltstart er sidste etape (tt_finale,
  // altså i sidste tredjedel). To tidskørsler er garanteret, så TT-loftet (#2029) er 2 her.
  time_trial: Object.freeze({
    guarantees: Object.freeze(["itt", "itt_hilly", "flat"]),
    filler: Object.freeze([w("flat", 40), w("rolling", 30), w("hilly", 30)]),
    order: Object.freeze([w("tt_finale", 1)]),
    mountainFree: true,
    locks: Object.freeze([
      Object.freeze({ type: "itt", position: "first", prologue: true }),
      Object.freeze({ type: "itt_hilly", position: "last", prologue: false }),
    ]),
  }),
  gravel: Object.freeze({
    guarantees: Object.freeze(["gravel", "flat", "hilly"]),
    filler: Object.freeze([w("gravel", 30), w("rolling", 35), w("hilly", 35)]),
    order: Object.freeze([w("circuit_finale", 1)]),
    mountainFree: true,
  }),
  // Ny ordning: bjergene først, så kommer sprinterne trætte til de flade etaper (ejer 18/10).
  mountains_first: Object.freeze({
    guarantees: Object.freeze(["mountain", "high_mountain", "flat", "flat"]),
    filler: Object.freeze([w("flat", 60), w("rolling", 40)]),
    order: Object.freeze([w("mountains_first", 1)]),
    mountainFree: false,
  }),
  // "Som i dag": balanced_week's garantier, filler og ordnings-vægte, inkl. åbnings-variationen.
  allround: Object.freeze({
    guarantees: Object.freeze([...ARCHETYPE_PROFILES.balanced_week.guarantees]),
    filler: Object.freeze(ARCHETYPE_PROFILES.balanced_week.filler.map((it) => w(it.value, it.weight))),
    order: orderWeightsFor("balanced_week"),
    mountainFree: false,
    openingVariety: true,
  }),
});

// Bjergtyper i #3327's forstand (tierCalendarGuarantees.computeTierCoverageStats tæller de samme).
const IDENTITY_MOUNTAIN_TYPES = new Set(["mountain", "high_mountain"]);
const STAGE_HINT_POSITION = Object.freeze({ first: "first", last: "last", queen: null, any: null });
// Terrænets hårdhed til "queen" (#6995): kongeetapen er en etape af løbets hårdeste terræn.
// Samme rangering som tørkørslens signatur-pin (regenS5StageProfiles.mjs læser denne).
export const IDENTITY_TERRAIN_RANK = Object.freeze({ rolling: 1, hilly: 2, medium_mountain: 3, mountain: 4, high_mountain: 5 });
const terrainRank = (/** @type {string} */ t) => /** @type {Record<string, number>} */ (IDENTITY_TERRAIN_RANK)[t] ?? 0;

/**
 * #6995: det hårdeste terræn et løb med en queen-signatur må have (= queen-etapens terræn),
 * eller null uden queen. Ingen garanti, filler eller kvote-type må ligge over det, så queen-
 * etapen altid er løbets hårdeste etape (uafgjort er tilladt).
 * @param {Array<{ type: string, feature?: any }>} locks
 * @returns {number | null}
 */
function queenCeilingFor(locks) {
  // #6995 (Codex P2): en queen uden terræn-rang (enkeltstart, sektor, flad stigning) har loft 0,
  // ikke "intet loft"; en garanti over den kaster i stedet for at lade queen ligge forkert.
  // En delt sektor-lås (features) er queen, hvis én af dens features er det.
  const isQueen = (/** @type {any} */ l) => (l.features ?? [l.feature]).some((/** @type {any} */ f) => f?.stage_hint === "queen");
  const ranks = locks.filter(isQueen).map((l) => terrainRank(l.type));
  return ranks.length ? Math.min(...ranks) : null;
}

/** @param {string[]} types @param {number | null} ceiling */
const aboveCeiling = (types, ceiling) => (ceiling == null ? [] : types.filter((t) => terrainRank(t) > ceiling));

/**
 * Løbets identitet, valideret. null = ingen type og ingen signatur (den gamle sti).
 * @param {any} race
 * @param {Record<string, any>} [identityProfiles]
 * @returns {null | { type: string, profile: any, features: any[] }}
 */
export function raceIdentityFor(race, identityProfiles = IDENTITY_PROFILES) {
  const type = race?.race_identity_type ?? null;
  const signature = race?.signature ?? null;
  const label = race?.name ?? race?.id;
  if (type === null && signature === null) return null;
  if (race?.race_type !== "stage_race") throw new Error(`race identity applies to stage races only (${label}, #6857)`);
  if (type === null) throw new Error(`signature without race_identity_type (${label}, #6857)`);
  if (!RACE_IDENTITY_TYPES.includes(type) || !identityProfiles[type]) throw new Error(`unknown race_identity_type "${type}" (${label}, #6857)`);
  // #6857 (Codex P2): samme Grand Tour-kriterier som resten af repoet (arketype, klasse eller
  // etapeantal), så en fejlkonfigureret arketype aldrig bygger en GT fra en kort-løbs-type.
  const isGrandTour = race?.terrain_archetype === "grand_tour" || race?.race_class === "TourFrance"
    || race?.race_class === "GiroVuelta" || Number(race?.stages) >= GRAND_TOUR_MIN_STAGES;
  if (isGrandTour) throw new Error(`race_identity_type is not defined for Grand Tours (${label}, #6857)`);
  validateSignature(signature);
  return { type, profile: identityProfiles[type], features: signature?.features ?? [] };
}

/**
 * Den etapetype en signatur-feature kræver, og om den låser en plads.
 * Stigningen: terrænet stigningen selv giver efter B+ (deriveTerrainType). Så kan pass 2
 * altid udskifte klimakset med den uden at terrænet skifter (applySignature kaster ellers).
 * @param {any} feature
 * @returns {{ type: string, position: string | null, prologue: boolean, feature: any }}
 */
export function signatureLockFor(feature) {
  const position = STAGE_HINT_POSITION[/** @type {"first"|"last"|"queen"|"any"} */ (feature.stage_hint)] ?? null;
  if (feature.kind === "prologue") {
    // En kuperet prolog har ingen rute-model endnu (prolog-båndet er kun den flade enkeltstart);
    // den afvises i stedet for at blive skrevet som en flad prolog i tavshed.
    if (feature.band !== "flat") throw new Error(`prologue band "${feature.band}" is not supported - use kind "itt" with band "hilly" (#6857)`);
    return { type: "itt", position: "first", prologue: true, feature };
  }
  if (feature.kind === "itt") return { type: feature.band === "hilly" ? "itt_hilly" : "itt", position, prologue: false, feature };
  if (feature.kind === "sector") return { type: feature.surface, position, prologue: false, feature };
  const type = deriveTerrainType([{ category: feature.category, length_km: feature.length_km, summit_finish: feature.summit_finish === true }]);
  return { type, position, prologue: false, feature };
}

/**
 * Pass 1 for en identitets-type: garantier + signaturens typer (beskyttet region) + filler-
 * træk + TT-loft. Første rng-forbruger, så s5StageRaceFillerSlots kan genskabe det præcise
 * naturlige træk uden at bygge løbet.
 * @param {S5Rng} rng @param {number} stages @param {{ type: string, profile: any, features: any[] }} identity @param {string} label
 */
function drawIdentityTypes(rng, stages, identity, label) {
  const { profile, features } = identity;
  const types = profile.guarantees.slice(0, stages);
  /** @type {Array<{ type: string, position: string | null, prologue: boolean, feature: any, features?: any[], index: number }>} */
  const locks = [];
  const claimed = new Set();
  const claim = (/** @type {string} */ type) => {
    const i = types.findIndex((t, k) => t === type && !claimed.has(k));
    if (i >= 0) claimed.add(i);
    return i;
  };
  for (const l of profile.locks ?? []) {
    const index = claim(l.type);
    if (index >= 0) locks.push({ ...l, feature: null, index });
  }
  for (const feature of features) {
    const sig = signatureLockFor(feature);
    if (profile.mountainFree && IDENTITY_MOUNTAIN_TYPES.has(sig.type)) {
      throw new Error(`signature "${feature.name ?? feature.kind}" needs a ${sig.type} stage in a mountain-free ${identity.type} race (${label}, #6857)`);
    }
    // En feature uden egen plads kan dele etape med typens egen lås af samme type.
    const shared = locks.find((l) => !l.feature && l.type === sig.type
      // #6857 (Codex P2): prolog-tilstanden skal være ens; en almindelig enkeltstart må aldrig
      // dele plads med typens prolog-lås (den ville blive forkortet til en prolog).
      && (sig.position === null || sig.position === l.position) && Boolean(sig.prologue) === Boolean(l.prologue));
    if (shared) { shared.feature = feature; continue; }
    // #6995 (ejer-go 20/10, valg A): to sektorer af samme underlag deler én etape (en brostens-
    // eller grusetape har flere sektorer), så signaturen ikke lægger en ekstra sektor-etape til.
    // Pladserne må ikke modsige hinanden; den samlede lås får den faste plads, hvis én har den.
    if (feature.kind === "sector") {
      const sector = locks.find((l) => l.feature?.kind === "sector" && l.type === sig.type
        && (l.position === null || sig.position === null || l.position === sig.position));
      if (sector) {
        sector.features = [...(sector.features ?? [sector.feature]), feature];
        if (sector.position === null) sector.position = sig.position;
        continue;
      }
    }
    let index = claim(sig.type);
    // #6995 (ejer-go 20/10, valg A): en enkeltstarts-signatur overtager en garanteret enkeltstart
    // der ikke er låst (allround garanterer én flad; signaturen gør den kuperet), i stedet for at
    // lægge en tidskørsel mere til. Garantiens prolog-lås røres aldrig (den er claimed).
    if (index < 0 && feature.kind === "itt") {
      index = types.findIndex((t, k) => isTimeTrial(t) && !claimed.has(k));
      if (index >= 0) { types[index] = sig.type; claimed.add(index); }
    }
    if (index < 0) {
      if (types.length < stages) { types.push(sig.type); index = types.length - 1; }
      else {
        // Ingen ledig plads: signaturen overtager den sidste garanti der ikke er låst.
        for (let k = types.length - 1; k >= 0; k--) if (!claimed.has(k)) { index = k; break; }
        if (index < 0) throw new Error(`signature does not fit in ${stages} stages (${label}, #6857)`);
        types[index] = sig.type;
      }
      claimed.add(index);
    }
    locks.push({ ...sig, index });
  }
  // To låse på samme faste plads (fx to "first", eller en signatur på typens egen prolog-
  // eller slut-plads) kan ikke begge holdes. Kast i stedet for at flytte den ene i tavshed.
  for (const position of ["first", "last"]) {
    const clash = locks.filter((l) => l.position === position);
    if (clash.length > 1) {
      const what = clash.map((l) => l.feature?.name ?? l.feature?.kind ?? `${identity.type} ${l.type}`).join(" + ");
      throw new Error(`conflicting "${position}" stage locks (${what}) in ${label} (#6857)`);
    }
  }
  const protectedCount = types.length;
  // #6995: en queen-signatur er løbets hårdeste etape. En garanti over queen-terrænet er en
  // modsigelse i typen/signaturen (kast); filleren trækker kun typer op til queen-terrænet.
  const queenCeiling = queenCeilingFor(locks);
  const tooHard = aboveCeiling(types, queenCeiling);
  if (tooHard.length) throw new Error(`queen signature is easier than the ${tooHard.join(", ")} stage the ${identity.type} type guarantees (${label}, #6995)`);
  const filler = queenCeiling == null ? profile.filler : profile.filler.filter((/** @type {any} */ it) => terrainRank(it.value) <= queenCeiling);
  if (!filler.length) throw new Error(`no ${identity.type} filler type fits under the queen stage (${label}, #6995)`);
  while (types.length < stages) types.push(weightedPick(rng, filler));
  capTimeTrials(rng, types, protectedCount, filler, stages);
  return { types, protectedCount, locks, filler, queenCeiling };
}

// mountains_first (ny ordning): bjerg-familien først (stigende sværhed, så den hårdeste
// bjergdag lukker blokken), derefter resten fra det hårdeste til det fladeste, så de flade
// etaper ligger sidst. Ét rng-kald pr. etape (jitter), som sortByHint.
/** @param {S5Rng} rng @param {string[]} types */
function orderMountainsFirst(rng, types) {
  const isHard = (/** @type {string} */ t) => MOUNTAIN_FAMILY.has(t) || t === "medium_mountain";
  const keyed = types.map((t) => ({ t, key: STAGE_ORDER_HINT[t] + rng() * 0.5 }));
  const hard = keyed.filter((x) => isHard(x.t)).sort((a, b) => a.key - b.key);
  const soft = keyed.filter((x) => !isHard(x.t)).sort((a, b) => b.key - a.key);
  return [...hard, ...soft].map((x) => x.t);
}

/**
 * Ordningen for et identitets-løb. Samme maskineri som orderAndBuildFinaleDriven (crescendo-
 * scaffold, bjerg-blokke, finale-transform, andet vævnings-pas), derefter de låste pladser.
 * @param {S5Rng} rng @param {string[]} types @param {string} orderArchetype @param {any} profile
 * @param {Array<{ type: string, position: string | null }>} locks
 * @returns {string[]}
 */
function orderIdentityTypes(rng, types, orderArchetype, profile, locks) {
  const positioned = locks.filter((l) => l.position);
  const rest = types.slice();
  for (const l of positioned) rest.splice(rest.lastIndexOf(l.type), 1);
  let ordered;
  if (orderArchetype === "mountains_first") {
    ordered = orderMountainsFirst(rng, rest);
  } else {
    const scaffold = weaveMountainFamilyBlocks(sortByHint(rng, rest));
    const transform = ORDER_TRANSFORMS[/** @type {keyof typeof ORDER_TRANSFORMS} */ (orderArchetype)] ?? ORDER_TRANSFORMS.summit_finale;
    ordered = transform(rng, scaffold);
    if (profile.openingVariety) ordered = applyOpeningVariety(rng, ordered);
    if (ordered.length > 3) {
      if (MOUNTAIN_FAMILY.has(ordered[ordered.length - 1])) ordered = weaveMountainFamilyBlocks(ordered);
      else ordered = [...weaveMountainFamilyBlocks(ordered.slice(0, -1)), ordered[ordered.length - 1]];
    }
  }
  const first = positioned.filter((l) => l.position === "first").map((l) => l.type);
  const last = positioned.filter((l) => l.position === "last").map((l) => l.type);
  return [...first, ...ordered, ...last];
}

/**
 * Hvilken etape (indeks) hver lås lander på. Faste pladser: først/sidst. Uden plads
 * (queen/any): den SENESTE etape af låsens type, der ikke allerede er taget - i en
 * crescendo-ordnet uge er det den hårdeste forekomst.
 * @param {string[]} ordered @param {Array<{ type: string, position: string | null }>} locks
 * @returns {Map<number, any>}
 */
function placeIdentityLocks(ordered, locks) {
  const byIndex = new Map();
  const firstLocks = locks.filter((l) => l.position === "first");
  const lastLocks = locks.filter((l) => l.position === "last");
  firstLocks.forEach((l, k) => byIndex.set(k, l));
  lastLocks.forEach((l, k) => byIndex.set(ordered.length - lastLocks.length + k, l));
  for (const l of locks.filter((x) => !x.position)) {
    let at = -1;
    for (let i = ordered.length - 1; i >= 0; i--) if (ordered[i] === l.type && !byIndex.has(i)) { at = i; break; }
    if (at < 0) throw new Error(`signature stage of type ${l.type} was lost in ordering (#6857)`);
    byIndex.set(at, l);
  }
  return byIndex;
}

/**
 * #6995: delte sektorer i rutens rækkefølge. En sektor med stage_hint "last" er finale-sektoren
 * (står sidst); ellers bevares seedets rækkefølge.
 * @param {any[]} features
 */
function sectorSignatureOrder(features) {
  return [...features.filter((f) => f.stage_hint !== "last"), ...features.filter((f) => f.stage_hint === "last")];
}

/**
 * @param {S5Rng} rng @param {number} stages @param {any} race
 * @param {{ type: string, profile: any, features: any[] }} identity
 * @param {string[] | null} fillerTypes  divisionens kvote-fordelte filler-typer (som applyFillerTypes)
 */
function buildIdentityStageRace(rng, stages, race, identity, fillerTypes = null) {
  const label = race?.name ?? race?.id;
  const { types, protectedCount, locks, queenCeiling } = drawIdentityTypes(rng, stages, identity, label);
  types.length = stages;
  const orderArchetype = resolveOrderArchetype(rng, types, protectedCount, identity.profile.order);
  if (fillerTypes) applyFillerTypes(types, protectedCount, fillerTypes, orderArchetype, stages, race);
  if (identity.profile.mountainFree && types.some((t) => IDENTITY_MOUNTAIN_TYPES.has(t))) {
    throw new Error(`mountain stage in a mountain-free ${identity.type} race (${label}, #6857)`);
  }
  // #6995: også kvotens filler-typer (og en forceret ordnings-plads) holder sig under queen.
  const tooHard = aboveCeiling(types, queenCeiling);
  if (tooHard.length) throw new Error(`${tooHard.join(", ")} stage is harder than the queen signature stage (${label}, #6995)`);
  const ordered = orderIdentityTypes(rng, types, orderArchetype, identity.profile, locks);
  const lockAt = placeIdentityLocks(ordered, locks);
  return ordered.map((t, i) => {
    const lock = lockAt.get(i);
    const stage = toStageS5(rng, t, i + 1, race, true, {
      shortItt: Boolean(lock?.prologue),
      // #6857 (Codex P2): en låst almindelig enkeltstart må aldrig trækkes til prolog.
      noPrologue: lock?.type === "itt" && !lock.prologue,
      signature: lock?.features ? sectorSignatureOrder(lock.features)
        : lock?.feature && ["climb", "summit_finish", "sector"].includes(lock.feature.kind) ? lock.feature : null,
    });
    return { ...stage, generator_version: IDENTITY_GENERATOR_VERSION };
  });
}

/**
 * #6995: finale-rampen for en håndskreven rute med en rampe-afslutning (stigende spurt, mur,
 * bakke). Rampen er et afledt felt (L1 forbyder at forfatte den), så den læses af målstigningen,
 * præcis som rutegeneratoren gør for en signatur-stigning med topmål: rampen er stigningens
 * sidste stykke (ramp_in_climb, højdemeterne tælles kun i stigningen), holdt inden for
 * afslutningens bånd (spec §3). Uden målstigning kastes der i stedet for at opfinde en rampe.
 * @param {any} r  authored_route @param {any} race
 * @returns {null | { ramp_km: number, ramp_gradient: number, ramp_in_climb: true }}
 */
function authoredFinishRamp(r, race) {
  const spec = /** @type {Record<string, any>} */ (S5_FINISH_RAMPS)[canonicalFinaleType(r.finale_type) ?? r.finale_type];
  if (!spec) return null;
  const summit = r.climbs.find((/** @type {any} */ c) => c.summit_finish === true);
  if (!summit) throw new TypeError(`authored_route.finale_type "${r.finale_type}" needs a summit_finish climb as its finish ramp (${race.name ?? race.id}, #6995)`);
  // Codex P2: rampen bor på målspurten; uden den ville etapen stadig mangle rampen (benchmark-gaten).
  if (!r.sprints.some((/** @type {any} */ s) => s.kind === "finish")) throw new TypeError(`authored_route.finale_type "${r.finale_type}" needs a finish sprint to carry its ramp (${race.name ?? race.id}, #6995)`);
  const clampTo = (/** @type {number} */ v, /** @type {number[]} */ [lo, hi]) => Math.min(hi, Math.max(lo, v));
  return { ramp_km: clampTo(summit.length_km, spec.length), ramp_gradient: clampTo(summit.avg_gradient, spec.grad), ramp_in_climb: true };
}

/**
 * Monumentets håndskrevne rute (design §1: kun vejr, form og taktik varierer). Ruten
 * kopieres som den er forfattet; demand-vektoren følger profiltypen, og segmenter, vejr og
 * højdeprofil beregnes af ruten med deres egne rng-strømme (sæsonens vejr varierer).
 * @param {any} race
 */
function buildAuthoredSingle(race) {
  // #6857 (Codex P2): fail-closed i generatoren selv (databasen har ingen constraint): en
  // håndskreven rute gælder kun et endags-monument og (#8830) de faste ikoniske ruter.
  if (race?.race_type !== "single" || (race?.race_class !== "Monuments" && !isFixedIconicRouteRace(race))) {
    throw new TypeError(`authored_route requires a single-day Monuments race, got ${race?.race_type ?? "?"} / ${race?.race_class ?? "?"} (${race?.name ?? race?.id}, #6857)`);
  }
  const r = race.authored_route;
  validateAuthoredRoute(r);
  // #6857 (Codex P2): S5-invarianten profile_type == B+(climbs) gælder også den håndskrevne rute.
  // Kun stignings-terrænerne afledes af B+; brosten/grus/klassiker er overflade-typer.
  const CLIMB_TERRAINS = new Set(["flat", "rolling", "hilly", "medium_mountain", "mountain", "high_mountain"]);
  if (CLIMB_TERRAINS.has(r.profile_type) && r.profile_type !== deriveTerrainType(r.climbs)) {
    throw new TypeError(`authored_route.profile_type "${r.profile_type}" does not match its climbs (${deriveTerrainType(r.climbs)}) (${race.name ?? race.id}, #6857)`);
  }
  // Afslutningen skal ligge i S5-matrixen for rutens eget terræn (B+), ellers afviser
  // benchmark-gaten etapen bagefter. Tidskørsels-formater står uden for matrixen.
  if (!isTimeTrial(r.profile_type) && !isFinishAllowed(deriveTerrainType(r.climbs), canonicalFinaleType(r.finale_type) ?? "")) {
    throw new TypeError(`authored_route.finale_type "${r.finale_type}" is not allowed on its route terrain ${deriveTerrainType(r.climbs)} (${race.name ?? race.id}, #6857)`);
  }
  const clone = (/** @type {any[]} */ xs) => xs.map((x) => ({ ...x }));
  const finishRamp = authoredFinishRamp(r, race);
  const merged = {
    stage_number: 1,
    profile_type: r.profile_type,
    finale_type: r.finale_type,
    demand_vector: demandVectorFor(r.profile_type),
    distance_km: r.distance_km,
    elevation_gain_m: r.elevation_gain_m,
    climbs: clone(r.climbs),
    sprints: clone(r.sprints).map((s) => (s.kind === "finish" && finishRamp ? { ...s, ...finishRamp } : s)),
    sectors: clone(r.sectors),
  };
  // #6857 (Codex P1): geometrien (sektorernes stjerner, højdeprofilen) seedes på rutens faste
  // identitet uden sæson, så monumentet kører ens hvert år. Kun vejret skifter med sæsonen.
  const fixedRace = { ...race, season_id: null, season_variant: 0 };
  const { segments } = attachSegmentsAndWeather(merged, fixedRace, 1);
  const { weather } = attachSegmentsAndWeather(merged, race, 1);
  const elevation_profile = buildElevationProfile({ ...merged, segments }, elevationSeedKey(fixedRace, 1));
  return [{ ...merged, segments, weather, elevation_profile, generator_version: IDENTITY_GENERATOR_VERSION }];
}

// ═══════════════════════════════════════════════════════════════════════════════════
// #2757 A2 (ejer-beslutning 24/10): ethvert S5-etapeløb har mindst én flad etape.
//
// Et etapeløb uden flad etape giver sprinteren ingen dag at vinde pointtrøjen på. Har løbet
// ingen, bliver én bakket/kuperet etape (rolling/hilly) til en rigtig flad etape: ny rute
// (distance, højdemeter, stigninger, spurter) fra samme S5-rutegenerator. Aldrig signatur-
// etapen (#6857) og aldrig en topankomst. Hvilken etape vælges deterministisk pr. løb (egen
// rng-strøm, så alle andre etaper er bit-identiske), vægtet efter hvor flade etaper ligger i
// rigtige en-uges-løb, så placeringen varierer fra løb til løb og den samlede spredning
// ligner virkeligheden. Samme funktioner bruges af s5FlatStageA2_2757.js på S5's skrevne ruter.
// ═══════════════════════════════════════════════════════════════════════════════════

// Flade etapers placering i rigtige en-uges WorldTour-etapeløb 2024-2026 (antal flade etaper
// pr. placering; docs/research/2026-08-04-stage-race-structure/, Grand Tours udeladt).
// first = etape 1, last = sidste etape, ellers etapens relative placering i tredjedele.
export const A2_FLAT_POSITION_WEIGHTS = Object.freeze({ first: 9, early: 7, middle: 8, late: 8, last: 3 });
/** Etapetyper en flad etape må erstatte (ejer 24/10: "på en bakket/kuperet etape"). */
/** #8830 (ejer 26/11): kun etapeløb med mindst så mange etaper skal have en flad etape (§7e). */
export const A2_MIN_STAGES_FOR_FLAT = 6;
export const A2_REPLACEABLE_TYPES = Object.freeze(["rolling", "hilly"]);

/**
 * Placerings-kassen for etape `index` (0-baseret) i et løb med `n` etaper.
 * @param {number} index @param {number} n
 * @returns {"first"|"early"|"middle"|"late"|"last"}
 */
export function flatStagePositionBucket(index, n) {
  if (index <= 0) return "first";
  if (index >= n - 1) return "last";
  const r = index / (n - 1);
  return r < 1 / 3 ? "early" : r < 2 / 3 ? "middle" : "late";
}

/**
 * Etaperne der bærer løbets signatur (#6857): stigningen/sektoren med signaturens navn, eller
 * tidskørslen for en enkeltstarts-/prolog-signatur. Samme genkendelse som L3-tørkørslens pin.
 * @param {any} signature  race_pool.signature (eller null)
 * @param {Array<{stage_number:number, profile_type:string, climbs?:any[], sectors?:any[]}>} stages
 * @returns {Set<number>}
 */
export function signatureStageNumbers(signature, stages = []) {
  const out = new Set();
  const features = Array.isArray(signature?.features) ? signature.features : [];
  for (const f of features) {
    for (const s of stages) {
      const hit = (f.kind === "climb" || f.kind === "summit_finish")
        ? (s.climbs ?? []).some((/** @type {any} */ c) => c?.name === f.name)
        : f.kind === "sector" ? (s.sectors ?? []).some((/** @type {any} */ x) => x?.name === f.name)
          : (f.kind === "itt" || f.kind === "prologue") ? isTimeTrial(s.profile_type) : false;
      if (hit) out.add(Number(s.stage_number));
    }
  }
  return out;
}

/** Topankomst: bjergtop-afslutningen eller en stigning hvis top er målstregen. @param {any} stage */
export function isSummitFinishStage(stage) {
  return stage?.finale_type === "long_climb" || (stage?.climbs ?? []).some((/** @type {any} */ c) => c?.summit_finish === true);
}

/**
 * De etaper A2 må gøre flade: rolling/hilly, ikke signatur-etapen, ikke en topankomst.
 * @param {any[]} stages @param {{ signature?: any }} [opts]
 * @returns {number[]} stage_numbers i stigende orden
 */
export function a2FlatStageCandidates(stages = [], { signature = null } = {}) {
  const sig = signatureStageNumbers(signature, stages);
  return stages
    .filter((s) => A2_REPLACEABLE_TYPES.includes(s.profile_type) && !sig.has(Number(s.stage_number)) && !isSummitFinishStage(s))
    .map((s) => Number(s.stage_number))
    .sort((a, b) => a - b);
}

/** A2's egen rng-strøm pr. løb (samme seed-nøgle som løbets parcours + et fast suffiks). @param {any} race */
function a2Rng(race) {
  return makeRng(stableSeed(`${seedKeyFor(race)}:a2-flat`));
}

/**
 * Hvilken etape A2 gør flad i et løb uden flad etape. null = løbet har allerede en flad etape,
 * er ikke et etapeløb, eller har ingen lovlig kandidat.
 * @param {any} race  samme seed-form som generateRaceStageProfiles (+ signature)
 * @param {any[]} stages  løbets etaper (genererede eller skrevne rækker)
 * @returns {{ stageNumber: number | null, candidates: number[], reason: string }}
 */
export function chooseA2FlatStage(race, stages = []) {
  if (race?.race_type !== "stage_race") return { stageNumber: null, candidates: [], reason: "not_stage_race" };
  if (stages.some((s) => s.profile_type === "flat")) return { stageNumber: null, candidates: [], reason: "has_flat" };
  const candidates = a2FlatStageCandidates(stages, { signature: race?.signature ?? null });
  if (!candidates.length) return { stageNumber: null, candidates, reason: "no_candidate" };
  const n = stages.length;
  const weighted = candidates.map((sn) => ({ value: sn, weight: A2_FLAT_POSITION_WEIGHTS[flatStagePositionBucket(sn - 1, n)] }));
  return { stageNumber: pickByQuantile(weighted, a2Rng(race)()), candidates, reason: "chosen" };
}

/**
 * Den nye flade etape: en fuld S5-etape (type flat, rute, segmenter, vejr, højdeprofil) bygget
 * af samme toStageS5 som resten af løbet. Rute-strømmen er etapens egen (seed + etapenummer),
 * afslutningen trækkes af A2-strømmen efter etapevalget.
 * @param {any} race @param {number} stageNumber @param {{ generatorVersion?: number }} [opts]
 */
export function buildA2FlatStage(race, stageNumber, { generatorVersion = S5_GENERATOR_VERSION } = {}) {
  const rng = a2Rng(race);
  rng(); // etapevalget (chooseA2FlatStage) er strømmens første træk
  const stage = toStageS5(rng, "flat", stageNumber, race, true);
  if (stage.profile_type !== "flat") throw new Error(`A2: flat stage ${stageNumber} became ${stage.profile_type} (${race?.name ?? race?.id}, #2757)`);
  return { ...stage, generator_version: generatorVersion };
}

/**
 * Giv et S5-etapeløb uden flad etape én flad etape (A2). Andre løb returneres uændret.
 * @param {any} race @param {any[]} stages
 */
export function ensureFlatStageS5(race, stages) {
  // #8830 (ejer 26/11, §7e ændret fra S6): et etapeløb på 5 etaper eller færre behøver ingen
  // flad etape; 6+ har stadig mindst én. chooseA2FlatStage er uændret, så S5-scriptet
  // s5FlatStageA2_2757.js (der arbejder på S5's skrevne ruter) dømmer som før.
  if (isS6Race(race) && (stages?.length ?? 0) < A2_MIN_STAGES_FOR_FLAT) return stages;
  const { stageNumber } = chooseA2FlatStage(race, stages);
  if (stageNumber == null) return stages;
  return stages.map((s) => (s.stage_number === stageNumber
    ? buildA2FlatStage(race, stageNumber, { generatorVersion: s.generator_version ?? S5_GENERATOR_VERSION })
    : s));
}

// ═══════════════════════════════════════════════════════════════════════════════════
// #2757 rækkefølge-variation (ejer-beslutning 24/10, "Ja, test + varier i dag").
//
// Crescendo-sorteringen (sortByHint) gav mange S5-etapeløb samme faste stigende skabelon
// (fx bakket → kuperet → mellembjerg → kuperet). Et løb hvis rækkefølge er den skabelon
// (isAscendingOrder, stageOrderVariationGate.js), får en ny rækkefølge af DE SAMME etaper:
// samme indhold, kun nyt etapenummer. Fast står: finalen (sidste etape), tidskørslerne,
// signatur-etaperne (#6857) og kongeetapen (den seneste af løbets hårdeste etaper, så GC
// stadig afgøres sent som i rigtige en-uges-løb). Resten stilles i en rækkefølge der ikke er
// skabelonen, med højst to ens etapetyper i træk (eller løbets eget længste løb) og uden bjergetape som åbning (medmindre
// løbet åbnede sådan), valgt deterministisk pr. løb (egen rng-strøm) og vægtet efter hvor
// etapetyperne ligger i rigtige en-uges-løb. Samme funktion bruges af s5FlatStageA2_2757.js på
// S5's skrevne ruter, så generator og prod følger samme regel. A2 lægges ovenpå bagefter.
// ═══════════════════════════════════════════════════════════════════════════════════

/** Højst så mange flyttelige etaper (permutationerne tælles fuldt ud). */
const ORDER_VARIATION_MAX_MOVABLE = 7;

/** @param {any} race */
function orderVariationRng(race) {
  return makeRng(stableSeed(`${seedKeyFor(race)}:order-variation`));
}

/** @param {string[]} types */
function longestRun(types) {
  let best = types.length ? 1 : 0;
  let run = 1;
  for (let i = 1; i < types.length; i++) {
    run = types[i] === types[i - 1] ? run + 1 : 1;
    if (run > best) best = run;
  }
  return best;
}

/** Alle forskellige rækkefølger af et multisæt (leksikografisk, deterministisk). @param {string[]} items */
function distinctPermutations(items) {
  const sorted = items.slice().sort();
  /** @type {string[][]} */
  const out = [];
  const used = new Array(sorted.length).fill(false);
  /** @type {string[]} */
  const cur = [];
  const walk = () => {
    if (cur.length === sorted.length) { out.push(cur.slice()); return; }
    for (let i = 0; i < sorted.length; i++) {
      if (used[i] || (i > 0 && sorted[i] === sorted[i - 1] && !used[i - 1])) continue;
      used[i] = true; cur.push(sorted[i]);
      walk();
      cur.pop(); used[i] = false;
    }
  };
  walk();
  return out;
}

/**
 * Den nye rækkefølge for et etapeløb med fast stigende skabelon.
 * @param {any} race  samme seed-form som generateRaceStageProfiles (+ signature)
 * @param {Array<{stage_number:number, profile_type:string, finale_type?:string|null, climbs?:any[], sectors?:any[]}>} stages
 * @returns {{ order: number[] | null, fixed: number[], reason: string }}
 *   order = de gamle etapenumre i den nye rækkefølge (null = uændret)
 */
export function chooseStageOrderVariation(race, stages = []) {
  const n = stages.length;
  if (race?.race_type !== "stage_race") return { order: null, fixed: [], reason: "not_stage_race" };
  const isGrandTour = race?.terrain_archetype === "grand_tour" || race?.race_class === "TourFrance"
    || race?.race_class === "GiroVuelta" || n >= GRAND_TOUR_MIN_STAGES;
  if (isGrandTour) return { order: null, fixed: [], reason: "grand_tour" };
  const sorted = stages.slice().sort((a, b) => Number(a.stage_number) - Number(b.stage_number));
  const types = sorted.map((s) => s.profile_type);
  if (!isAscendingOrder(types)) return { order: null, fixed: [], reason: "varied" };
  const sig = signatureStageNumbers(race?.signature ?? null, sorted);
  const fixed = new Set([n - 1]);
  sorted.forEach((s, i) => { if (isTimeTrial(s.profile_type) || sig.has(Number(s.stage_number))) fixed.add(i); });
  // Kongeetapen: den seneste af de hårdeste vejetaper før finalen.
  let queen = -1;
  for (let i = 0; i < n - 1; i++) {
    if (isTimeTrial(types[i])) continue;
    if (queen < 0 || terrainRank(types[i]) >= terrainRank(types[queen])) queen = i;
  }
  if (queen >= 0) fixed.add(queen);
  const movable = sorted.map((_, i) => i).filter((i) => !fixed.has(i));
  const fixedNumbers = [...fixed].sort((a, b) => a - b).map((i) => Number(sorted[i].stage_number));
  if (movable.length < 2 || movable.length > ORDER_VARIATION_MAX_MOVABLE) return { order: null, fixed: fixedNumbers, reason: "too_few_movable" };
  const runCap = Math.max(2, longestRun(types));
  const mountainOpen = MOUNTAIN_FAMILY.has(types[0]);
  const original = types.join(",");
  const candidates = [];
  for (const perm of distinctPermutations(movable.map((i) => types[i]))) {
    const next = types.slice();
    movable.forEach((slot, k) => { next[slot] = perm[k]; });
    if (next.join(",") === original || isAscendingOrder(next)) continue;
    if (longestRun(next) > runCap) continue;
    if (!mountainOpen && MOUNTAIN_FAMILY.has(next[0])) continue;
    // Vægt: hvor almindelig hver flyttet etapes klasse er på sin nye placering i rigtige løb.
    let weight = 1;
    for (const slot of movable) {
      const real = /** @type {Record<string, number>} */ (REAL_STAGE_RACES.positions[positionBucket(slot, n)]);
      const total = Object.values(real).reduce((s, x) => s + x, 0);
      weight *= (real[coarseClassOf(next[slot])] ?? 0) / total;
    }
    if (weight > 0) candidates.push({ value: next, weight });
  }
  if (!candidates.length) return { order: null, fixed: fixedNumbers, reason: "no_candidate" };
  const next = /** @type {string[]} */ (pickByQuantile(candidates, orderVariationRng(race)()));
  // Etaper af samme type beholder deres indbyrdes rækkefølge (stabilt): kun typerne flytter.
  const queues = new Map();
  for (const slot of movable) {
    const t = types[slot];
    if (!queues.has(t)) queues.set(t, []);
    queues.get(t).push(Number(sorted[slot].stage_number));
  }
  const order = sorted.map((s, i) => (fixed.has(i) ? Number(s.stage_number) : queues.get(next[i]).shift()));
  return { order, fixed: fixedNumbers, reason: "reordered" };
}

/**
 * Etaperne i en ny rækkefølge: samme etape-objekter, kun stage_number skifter.
 * @template {{ stage_number: number }} T
 * @param {T[]} stages @param {number[]} order  de gamle etapenumre i den nye rækkefølge
 * @returns {T[]}
 */
export function applyStageOrder(stages, order) {
  const byNumber = new Map(stages.map((s) => [Number(s.stage_number), s]));
  if (order.length !== stages.length || new Set(order).size !== order.length || order.some((x) => !byNumber.has(x))) {
    throw new Error(`stage order ${order.join(",")} is not a permutation of the ${stages.length} stages (#2757)`);
  }
  return order.map((old, i) => ({ .../** @type {T} */ (byNumber.get(old)), stage_number: i + 1 }));
}

/**
 * Giv et S5-etapeløb med fast stigende skabelon en varieret rækkefølge. Andre løb uændrede.
 * @param {any} race @param {any[]} stages
 */
export function varyStageOrderS5(race, stages) {
  const { order } = chooseStageOrderVariation(race, stages);
  return order ? applyStageOrder(stages, order) : stages;
}

/**
 * Generér stage-profiler for ét løb (rør ingen DB).
 * @param {{id:string, race_type?:string, stages?:number, external_id?:string, pool_race_id?:string, season_id?:string, season_variant?:number}} race
 *   Seedes på external_id ?? pool_race_id ?? id (se seedIdentityFor) — så alle kopier
 *   af samme rigtige løb (en divisions parallelle puljer) får IDENTISK parcours.
 *   season_variant (#3347, default 0) er tier-trækkets re-draw-tæller: 0 giver præcis
 *   samme output som før #3347; n > 0 er det n'te deterministiske gen-træk. Vælges af
 *   resolveSeasonDrawVariants (raceRouteRealismDraw.js) — sæt den ALDRIG ad-hoc.
 * @param {{seed?:number, archetypeProfiles?:object, profileModel?:string, allowTtt?:boolean, fillerTypes?:string[]|null, identityProfiles?:Record<string, any>, a2FlatStage?:boolean, orderVariation?:boolean}} [opts]
 *   seed              override-seed (default: stableSeed(seedIdentityFor(race)))
 *   archetypeProfiles override af ARCHETYPE_PROFILES — oprindelig KUN til kalibrerings-/
 *                     analyse-harnesses (#3295). #4103 (31/8) genbruger samme parameter i
 *                     PROD: tierCalendarMaterializer.js sender en pr.-tier-tiltet tabel når
 *                     materializeTierCalendars({ useUniformTierTilt: true }) er slået til
 *                     (se tierUniformFillerTilt.js) — default er stadig FRA, så en almindelig
 *                     kald uden flaget er bit-identisk med før #4103.
 *   profileModel      "v5" (default, uændret) eller "s5" (#6359: typen afledes af ruten,
 *                     matrix-afslutninger, GT-kvoter + ugestruktur, højdemeter af ruten).
 *   allowTtt          kun S5: generér Vuelta-typens holdtidskørsel (kræver motorens TTT,
 *                     #3463). Default false = enkeltstart i stedet.
 *   fillerTypes       kun S5 (#6367): filler-pladsernes typer for et arketype-etapeløb (ikke
 *                     Grand Tour), fordelt efter kvote over divisionens løbssæt af
 *                     s5TierTerrainQuota.js. Længden skal være antallet af filler-pladser
 *                     (s5StageRaceFillerSlots). Ignoreres aldrig i tavshed: v5 kaster.
 *   identityProfiles  kun S5 (#6857): override af IDENTITY_PROFILES (tests/analyse).
 *   a2FlatStage       kun S5 (#2757 A2, default true): et etapeløb uden flad etape får én
 *                     (ensureFlatStageS5). false = før-A2-output (tests af identitets-mekanikken).
 *   orderVariation    kun S5 (#2757, default true): et etapeløb med fast stigende skabelon får en
 *                     varieret rækkefølge af samme etaper (varyStageOrderS5), før A2. false =
 *                     crescendo-rækkefølgen (bruges af A2-scriptet til at genskabe skrevne ruter).
 *
 * OFFENTLIG KONTRAKT (L3-regen-scriptet #6929 kalder den): signaturen er uændret. #6857 tilføjer
 * kun tre valgfrie felter på `race` - race_identity_type, signature, authored_route (samme navne
 * og former som race_pool, L1) - som læses KUN når profileModel er "s5". Rækker fra identitets-
 * stien har generator_version 7 (IDENTITY_GENERATOR_VERSION); alt andet er uændret.
 * @returns {Array<{stage_number:number, profile_type:string, finale_type:(string|null), demand_vector:object}>}
 */
export function generateRaceStageProfiles(race, { seed, archetypeProfiles = ARCHETYPE_PROFILES, profileModel = "v5", allowTtt = false, fillerTypes = null, identityProfiles = IDENTITY_PROFILES, a2FlatStage = true, orderVariation = true } = {}) {
  if (!race?.id) throw new Error("race.id kræves");
  const isStageRace = race.race_type === "stage_race";
  const stages = isStageRace ? Math.max(2, Number(race.stages) || 2) : 1;
  const cfg = archetypeFor(race, archetypeProfiles);
  const rng = makeRng(Number.isInteger(seed) ? seed >>> 0 : stableSeed(seedKeyFor(race)));
  if (profileModel === "s5") {
    if (isStageRace && race.authored_route != null) throw new Error(`authored_route applies to single-day monuments only (${race.name ?? race.id}, #6857)`);
    const identity = raceIdentityFor(race, identityProfiles);
    const fillerApplies = isStageRace && (identity != null || (cfg?.kind === "stage" && !cfg.grandTourOrder));
    if (fillerTypes && !fillerApplies) throw new Error(`fillerTypes only applies to S5 archetype stage races outside Grand Tours (${race.name ?? race.id})`);
    if (!isStageRace) return buildSingle(rng, cfg, race, toStageS5);
    // #2757: fast stigende skabelon → varieret rækkefølge af samme etaper (egen rng-strøm), og
    // derefter A2: et S5-etapeløb uden flad etape får én (ensureFlatStageS5, egen rng-strøm).
    const a2 = (/** @type {any[]} */ built) => {
      const ordered = orderVariation ? varyStageOrderS5(race, built) : built;
      return a2FlatStage ? ensureFlatStageS5(race, ordered) : ordered;
    };
    if (identity) return a2(buildIdentityStageRace(rng, stages, race, identity, fillerTypes));
    if (cfg?.kind === "stage" && cfg.grandTourOrder) return a2(buildGrandTourS5(rng, stages, race, { allowTtt }));
    return a2(buildStageRace(rng, stages, cfg, race, toStageS5, fillerTypes));
  }
  if (profileModel !== "v5") throw new Error(`unknown profileModel "${profileModel}"`);
  if (fillerTypes) throw new Error("fillerTypes only applies to profileModel \"s5\" (#6367)");
  return isStageRace ? buildStageRace(rng, stages, cfg, race) : buildSingle(rng, cfg, race);
}

/**
 * #6367: et S5-arketype-etapeløbs filler-pladser, PRÆCIS som generateRaceStageProfiles
 * ville trække dem (samme seed, samme første rng-træk), uden at bygge løbet. null for
 * endagsløb, Grand Tours (bygges af kvoten) og løb uden kendt etapeløbs-arketype.
 *
 * @param {any} race  samme seed-form som generateRaceStageProfiles
 * @param {{ seed?: number, archetypeProfiles?: Record<string, any> }} [opts]
 * @returns {null | { guaranteed: string[], natural: string[], options: string[], ttCap: number, stages: number, orderArchetype: string }}
 *   guaranteed      garanti-pladserne (ændres aldrig)
 *   natural         filler-pladsernes naturlige træk: efter TT-loftet OG efter at
 *                   ordnings-arketypen evt. har forceret en plads (forceFillerType), altså
 *                   præcis løbets endelige type-multisæt
 *   options         de lovlige filler-typer: filler-vægtene med vægt > 0 + det naturlige træk
 *   ttCap           TT-loftet for løbet (#2029)
 *   orderArchetype  løbets ordnings-arketype; fillerTypes skal holde den mulig
 */
export function s5StageRaceFillerSlots(race, { seed, archetypeProfiles = ARCHETYPE_PROFILES, identityProfiles = IDENTITY_PROFILES } = {}) {
  if (!race?.id || race.race_type !== "stage_race") return null;
  // #6857: et identitets-løbs filler følger IDENTITY_PROFILES (typens liste), præcis som
  // buildIdentityStageRace trækker den. Garantierne inkluderer signaturens låste typer.
  const identity = raceIdentityFor(race, identityProfiles);
  if (identity) {
    const stages = Math.max(2, Number(race.stages) || 2);
    const rng = makeRng(Number.isInteger(seed) ? seed >>> 0 : stableSeed(seedKeyFor(race)));
    const { types, protectedCount, filler } = drawIdentityTypes(rng, stages, identity, race.name ?? race.id);
    types.length = stages;
    const orderArchetype = resolveOrderArchetype(rng, types, protectedCount, identity.profile.order);
    const natural = types.slice(protectedCount);
    // #6995: filler er typens liste skåret ved queen-terrænet, så kvoten heller ikke kan løfte en etape over queen.
    const fromWeights = filler.filter((/** @type {any} */ it) => it.weight > 0).map((/** @type {any} */ it) => it.value);
    return {
      guaranteed: types.slice(0, protectedCount),
      natural,
      options: [...new Set([...fromWeights, ...natural])],
      ttCap: timeTrialCap(types.slice(0, protectedCount), stages),
      stages,
      orderArchetype,
      // Typens filler-liste ER løftet om bjergfrihed (mellembjerg er tilladt i fx "hilly",
      // design §2), så kvoten skal ikke selv udlede et strengere bjergfri-forbud.
      identityType: identity.type,
    };
  }
  const cfg = archetypeFor(race, archetypeProfiles);
  if (cfg?.kind !== "stage" || cfg.grandTourOrder) return null;
  const stages = Math.max(2, Number(race.stages) || 2);
  const rng = makeRng(Number.isInteger(seed) ? seed >>> 0 : stableSeed(seedKeyFor(race)));
  // Samme rng-forløb som buildStageRaceArchetype → orderAndBuildFinaleDriven frem til
  // applyFillerTypes: typerne, trim, ordnings-arketypen (som kan forcere en filler-plads).
  const { types, protectedCount } = drawArchetypeTypes(rng, stages, cfg);
  types.length = stages;
  const orderArchetype = resolveOrderArchetype(rng, types, protectedCount, orderWeightsFor(race?.terrain_archetype));
  const natural = types.slice(protectedCount);
  const fromWeights = cfg.filler.filter((/** @type {any} */ it) => it.weight > 0).map((/** @type {any} */ it) => it.value);
  return {
    guaranteed: types.slice(0, protectedCount),
    natural,
    options: [...new Set([...fromWeights, ...natural])],
    ttCap: timeTrialCap(types.slice(0, protectedCount), stages),
    stages,
    orderArchetype,
  };
}

/** #6367: kan ordnings-arketypen lade sig gøre med disse typer? (s5TierTerrainQuota.js) */
export function isOrderArchetypeFeasible(name, types) {
  return isFeasibleOrderArchetype(name, types);
}
