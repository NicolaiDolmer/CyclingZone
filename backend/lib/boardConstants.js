import { TIER_CLASS_WHITELIST } from "./tierRaceSelection.js";

export const PLAN_DURATIONS = {
  "1yr": 1,
  "3yr": 3,
  "5yr": 5,
};

// S-02a · sekventiel forhandling i sæson 2-onboarding (5yr → 3yr → 1yr).
// Per-team progression aflæses af board_profiles-rows (api.js:3093).
export const ONBOARDING_PLAN_SEQUENCE = ["5yr", "3yr", "1yr"];

// #3502 · board_negotiation_state skrives kun ÉT sted (boardSequentialNegotiation.js,
// kun til PENDING_5YR, kun ved sæson-1-slut) og falder ALDRIG videre til
// PENDING_3YR/PENDING_1YR/COMPLETE. Hver efterfølgende sæsonskifte opretter
// desuden et NYT transfer_windows-row uden feltet (seasonTransition.js
// insertTransferWindowIfMissing), som falder tilbage til DB-default LOCKED.
// Feltet er derfor IKKE en pålidelig global fase-lås — boardAutoAccept.js og
// boardMidSeason.js læser ikke længere dette felt, de aflæser behovet direkte
// fra board_profiles/teams. Konstanterne lever videre (skrives stadig, bruges
// af tests + evt. fremtidig display), men skal IKKE bruges som gate.
export const BOARD_NEGOTIATION_STATES = {
  LOCKED: "locked",         // sæson 1 baseline — wizard disabled
  PENDING_5YR: "pending_5yr", // sæson 2 onboarding åbnet
  PENDING_3YR: "pending_3yr",
  PENDING_1YR: "pending_1yr",
  COMPLETE: "complete",     // onboarding færdig — normal renew-flow
};

export const VALID_BOARD_NEGOTIATION_STATES = Object.values(BOARD_NEGOTIATION_STATES);

export const PLAN_PENALTY_MODIFIERS = {
  "1yr": 1.0,
  "3yr": 0.8,
  "5yr": 0.6,
};

// NB: Dette er bestyrelsens INTERNE squad-referencer (board-flavor + det
// FRIVILLIGE min_riders-mål + squad_status thin/healthy/full). Det er IKKE den
// hårde roster-floor — den blev fjernet 2026-06-05 i MARKET_SQUAD_LIMITS
// (marketUtils.js, min=0). Bestyrelsens squad-størrelse-mål er opt-in mod
// belønning og tvinger intet, så disse værdier bevares bevidst.
//
// #1267 · Re-kalibreret til den fiktive relaunch-økonomi (8-rytter-starthold +
// auktionsvækst). De gamle div-1/div-2-værdier (20-30 / 14-20) stammede fra
// PCM-æraens fulde imports og gjorde min_riders-målet strukturelt umuligt:
// reelle trupper er 8-17 (median 13), så et star_signing-target på 24 kunne
// ALDRIG nås og trak bestyrelses-tilfredsheden ned uden spiller-indflydelse
// (driver bag den 50 % konsekvens-rate, #1187-B-scorecardet). Div 3 (8-10) var
// allerede launch-passende og bevares. Empirisk verificeret via
// boardSatisfactionHarness.js --regen-goals (simulér-før-ship).
// #1688 (forever-relaunch AI-fill + race-scale): EKSPLICIT tier-4-entry. Tier 4 er
// bunden i 4-tier-pyramiden. Før denne entry faldt getDivisionSquadLimits(4) STILLE
// tilbage til div-3 (boardIdentity.normalizeDivision returnerede null fordi der ikke
// fandtes en [4]-nøgle → `?? 3`), så et tier-4-hold blev evalueret med div-3-grænser
// uden at det var bevidst. Værdien matcher den hidtidige div-3-fallback ({min:8,max:10})
// så adfærden er UÆNDRET — men nu eksplicit og forward-guarded mod en fremtidig
// tier-4-rebalance der ellers ville skulle ændre div-3 for at ramme bunden.
export const DIVISION_SQUAD_LIMITS = {
  1: { min: 10, max: 16 },
  2: { min: 9, max: 13 },
  3: { min: 8, max: 10 },
  4: { min: 8, max: 10 },
};

export const CATEGORY_LABELS = {
  results: "Resultater",
  economy: "Okonomi",
  identity: "Identitet",
  ranking: "Rangering",
};

export const BASE_CATEGORY_WEIGHTS = {
  results: 0.50,
  economy: 0.20,
  identity: 0.20,
  ranking: 0.10,
};

// #1238 · Kanonisk race-kategori-hierarki for board-mål: Monuments er en
// DELMÆNGDE af klassikerne. "Klassiker" = endagsløb på WorldTour-niveau:
// Monuments-klassen er pr. definition endagsløb (uciRacePointDefaults.js:
// type "Endagslob"), mens OtherWorldTour-klasserne blander endagsløb og etapeløb,
// så race_type='single' afgør dér. Én mapping — boardGoalContext (DB-queries)
// og boardGoals (evaluering/labels) peger begge her i stedet for at definere
// hver sin liste (rod-årsagen bag #1238: arketype, policy-akse og
// race-query var ude af sync).
export const MONUMENT_RACE_CLASSES = ["Monuments"];
export const CLASSIC_RACE_CLASSES = [
  "Monuments",
  "OtherWorldTourA",
  "OtherWorldTourB",
  "OtherWorldTourC",
];

export function isMonumentRace(race = {}) {
  return MONUMENT_RACE_CLASSES.includes(race?.race_class);
}

export function isClassicRace(race = {}) {
  if (!CLASSIC_RACE_CLASSES.includes(race?.race_class)) return false;
  if (isMonumentRace(race)) return true;
  return race?.race_type === "single";
}

// #3095 · Kan en tier overhovedet PRODUCERE et løb i den ønskede
// race-klasse-kategori? Bruges til at gate mål/bonus-tilbud der kræver en
// bestemt race_scope (fx det italienske klassiker-DNA's monument_podium-
// tradition-mål, eller boardConsequences' Monuments-only bonus-tilbud) mod
// tiers hvor kategorien er strukturelt umulig — #2276-kaskaden (tierRaceSelection.
// TIER_CLASS_WHITELIST) betyder tier 3/4 ALDRIG kører Monuments/klassikere,
// så et sådant mål ville straffe holdet hver evaluering uden nogensinde at
// kunne opfyldes (root cause for #3095).
//
// raceScope: "classics" → CLASSIC_RACE_CLASSES (Monuments ⊂ klassikere,
// #1238-mapping); alt andet (default) → MONUMENT_RACE_CLASSES (kun Monuments).
export function tierSupportsRaceScope(tier, raceScope = "monuments") {
  const whitelist = TIER_CLASS_WHITELIST[tier];
  if (whitelist === undefined) return true; // ukendt/manglende tier → fail-open, ingen gate uden data
  if (whitelist === null) return true; // tier 1: ingen klasse-restriktion (TIER_CLASS_WHITELIST[1] = null)
  const qualifyingClasses = raceScope === "classics" ? CLASSIC_RACE_CLASSES : MONUMENT_RACE_CLASSES;
  return qualifyingClasses.some((cls) => whitelist.includes(cls));
}

export const GOAL_METADATA_BY_TYPE = {
  top_n_finish: { category: "ranking", importance: "required", weight: 1.0 },
  stage_wins: { category: "results", importance: "required", weight: 1.0 },
  gc_wins: { category: "results", importance: "required", weight: 1.1 },
  min_u25_riders: { category: "identity", importance: "required", weight: 1.0 },
  min_national_riders: { category: "identity", importance: "required", weight: 1.0 },
  min_riders: { category: "identity", importance: "preferred", weight: 0.9 },
  no_outstanding_debt: { category: "economy", importance: "required", weight: 1.0 },
  sponsor_growth: { category: "economy", importance: "required", weight: 1.0 },
  // S-02d · 7 nye mål-typer (Q-batch 1B Q13 + master-doc S-02d)
  monument_podium: { category: "results", importance: "required", weight: 1.2 },
  jersey_wins: { category: "results", importance: "required", weight: 1.0 },
  signature_rider: { category: "identity", importance: "required", weight: 1.0 },
  profitable_transfers: { category: "economy", importance: "required", weight: 1.0 },
  u25_development_delta: { category: "identity", importance: "required", weight: 1.0 },
  relative_rank: { category: "ranking", importance: "required", weight: 1.0 },
  domestic_dominance: { category: "results", importance: "required", weight: 1.0 },
};

export const PERSONALITY_BY_FOCUS = {
  youth_development: {
    sports_ambition: "medium",
    financial_risk: "cautious",
    identity_strength: "high",
  },
  star_signing: {
    sports_ambition: "high",
    financial_risk: "aggressive",
    identity_strength: "medium",
  },
  balanced: {
    sports_ambition: "medium",
    financial_risk: "balanced",
    identity_strength: "medium",
  },
};

export const SPECIALIZATION_LABELS = {
  gc: "GC-hold",
  sprint: "Sprinthold",
  classics: "Klassikerhold",
  breakaway: "Etapejaegerhold",
  youth: "Ungdomshold",
  balanced: "Balanceret hold",
};

export const COMPETITIVE_TIER_LABELS = {
  contender: "Resultatklar",
  competitive: "Konkurrencedygtig",
  rebuilding: "Under opbygning",
};

export const SQUAD_STATUS_LABELS = {
  thin: "Tynd trup",
  healthy: "Sund trup",
  full: "Bred trup",
};

export const LEVELS = ["low", "medium", "high"];

export const NATIONAL_CORE_IDENTITY_BONUS_BY_STRENGTH = {
  none: 0,
  low: 0.01,
  medium: 0.03,
  high: 0.05,
};

export const STAR_PROFILE_PRESTIGE_BONUS_BY_LEVEL = {
  low: 0,
  medium: 0.02,
  high: 0.04,
  elite: 0.06,
};

export const STAR_PROFILE_GOAL_PRESSURE_BY_LEVEL = {
  low: 0,
  medium: 0,
  high: 1,
  elite: 1,
};

export const STAR_PROFILE_SPONSOR_PRESSURE_BY_LEVEL = {
  low: 0,
  medium: 0,
  high: 5,
  elite: 10,
};

// NB: market_value bruges af selectForcedListingRider (sortering + asking_price,
// #1205) — manglede før, så lag 4 listede til asking_price 0. uci_points bruges
// stadig af boardIdentity.calculateRiderStarScore når reputation-flaget er off.
// `reputation` er den nye earned-renown-kolonne og læses kun af forbrugere når
// rider_reputation_enabled er on.
export const BOARD_IDENTITY_RIDER_SELECT = [
  "id",
  // #1889 · firstname/lastname så star_profile kan navngive profilrytterne på
  // Board-kortet (kolonnerne findes allerede på riders — ingen migration).
  "firstname",
  "lastname",
  "is_u25",
  // #6990 · birthdate så U25-målet kan udledes af sæsonalder (riderSeasonAge) i stedet
  // for den lagrede is_u25-kolonne, som kan stå forkert for helt unge ryttere.
  "birthdate",
  // #6990 · trup, så U25-målet kun tæller seniortruppen (squads.isSeniorSquadRider).
  "squad",
  "is_academy",
  "salary",
  "market_value",
  "uci_points",
  "nationality_code",
  "popularity",
  "reputation",
  "stat_fl",
  "stat_bj",
  "stat_kb",
  "stat_bk",
  "stat_tt",
  "stat_bro",
  "stat_sp",
  "stat_acc",
  "stat_udh",
  "stat_mod",
  "stat_res",
  "stat_ftr",
].join(", ");
// #9545 · Med kontakten board_profile_abilities_9545 tændt bruger alle bestyrelsens
// rytterforespørgsler boardProfileAbilities9545.resolveBoardIdentityRiderSelect, der
// tilføjer evnerne under aliaset `board_abilities`. Denne konstant er den slukkede streng.

export const VALID_BOARD_FOCUSES = [
  "youth_development",
  "star_signing",
  "balanced",
];

export const VALID_BOARD_PLAN_TYPES = Object.keys(PLAN_DURATIONS);

export const VALID_BOARD_REQUEST_TYPES = [
  "lower_results_pressure",
  "more_youth_focus",
  "more_results_focus",
  "ease_identity_requirements",
];

export const BOARD_REQUEST_DEFINITIONS = {
  lower_results_pressure: {
    label: "Saenk resultatpresset",
    description: "Bed bestyrelsen om lidt mere luft i de sportslige krav i den aktive plan.",
    tradeoff_preview: "Hvis de siger ja, forventer de typisk strammere okonomisk disciplin.",
  },
  more_youth_focus: {
    label: "Mere ungdomsfokus",
    description: "Skub planen i en tydeligere ungdomsretning med mere plads til udvikling.",
    tradeoff_preview: "Hvis de siger ja, bliver U25-identiteten mere central i den aktive plan.",
  },
  more_results_focus: {
    label: "Mere resultatfokus nu",
    description: "Bed bestyrelsen om at vaegte topresultater hoejere med det samme.",
    tradeoff_preview: "Det giver ikke en lettere plan - de sportslige krav bliver skarpere.",
  },
  ease_identity_requirements: {
    label: "Lemp identitetskrav",
    description: "Bed om lidt mere fleksibilitet i trupsammensaetning og identitetsmaal.",
    tradeoff_preview: "Hvis de siger ja, skruer de typisk op for det sportslige pres i stedet.",
  },
};

// Ejer-beslutning 11/6: ±5 point pr. løbsweekend (nedad-bevægelse). Bevaret som
// downside-grænsen — hårde konsekvenser er checkpoint-gatede og kalibreret mod
// denne værdi (boardSatisfactionHarness.js's konsekvens-rate-gate), så en
// hurtigere NEDAD-bevægelse ville alene forøge antallet af hold der rammer
// hårde lag (verificeret empirisk: ±8 symmetrisk gav 22-32% mod målet ≤10%).
export const WEEKEND_SATISFACTION_CLAMP = 5;

// #2309 · "Hurtigere tilfredsheds-respons" — ejer-ønske: boardet skal reagere
// hurtigere på FREMGANG end den nuværende ±5-clamp tillader, uden at gøre
// nedturen hårdere (det ville modarbejde konsekvens-rate-gaten, se ovenfor).
// Asymmetrisk clamp: opad-bevægelse (holdet præsterer over sin løbende
// tilfredshed) får en højere grænse end nedad. Effekt: et hold der vender en
// dårlig start indhenter boardets tillid ~60% hurtigere, mens en katastrofe-
// weekend stadig kun kan koste holdet op til ±5 point (uændret risiko-profil).
export const WEEKEND_SATISFACTION_CLAMP_UP = 8;
