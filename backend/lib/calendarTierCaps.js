// backend/lib/calendarTierCaps.js
// SSOT for de to ejer-låste kalender-konstanter pr. division. Udskilt fra
// tierCalendarMaterializer.js i #4161, fordi verifikations-siden (verify-invariants,
// calendarOverlapInvariant.js) skal kunne læse dem UDEN at trække materializerens
// DB-/Sentry-afhængigheder med ind. tierCalendarMaterializer.js re-eksporterer dem
// uændret, så alle eksisterende importstier virker som før.
//
// Tæthed pr. division (= "løbsdage kørt om dagen", ejer-låst). quota = density × realDays.
//
// EJER-BESLUTNING 2026-09-03 (#4270): Division 4 haevet 2 -> 3 etaper om dagen fra saeson 4.
// 56 etaper over 28 dage var spillets tyndeste program, og D4 er den division med flest
// hold. Kvoten foelger automatisk (density x loebsdatoer, CALENDAR_RULES.md §1b):
// D4 3 x 28 = 84 etaper i S4. TIER_STAGE_SLOTS[4] hae­vet tilsvarende til 12/15/18.
//
// FOELGEVIRKNING der ikke maa overses: minGameDaysPerRealDay(4) gaar fra 1 til 2, saa D4's
// game_day-akse og kalenderaksen maa IKKE laengere falde sammen. Foer S4 var D4 den eneste
// division med 1:1 mellem loebsdag og kalenderdag (CALENDAR_RULES.md §0). Kode der antog
// den 1:1 for D4 skal maale, ikke antage - checkCalendarOverlapInvariants haandhaever det
// selv via axisLooksCollapsed, som nu ogsaa gaelder tier 4.
export const TIER_DENSITY = Object.freeze({ 1: 5, 2: 4, 3: 3, 4: 3 });

// Overlap-cap pr. division (ejer-låst 2026-06-28): max antal FORSKELLIGE løb der må binde en rytter
// samtidig (= samtidige løb pr. in-game-dag). Div 1/2 = 3, Div 3/4 = 2. Adskilt fra tæthed: tætheden
// er pacing (etaper/IRL-dag), cap'en er binding-tryk (forskellige løb/game-dag).
export const TIER_OVERLAP_CAP = Object.freeze({ 1: 3, 2: 3, 3: 2, 4: 2 });

// ── Mindste-overlap pr. division (#3329, ejer-beslutning 3/9) ─────────────────────────
//
// TIER_OVERLAP_CAP har vogtet TOPPEN siden 28/6. Bunden har aldrig vaeret maalt, og et loft
// uden gulv er en halv regel: i S2 havde D1 6 af 28 loebsdage med kun ET loeb - dage hvor
// manageren ikke havde noget at vaelge imellem.
//
// TO tal, fordi EET ikke kan baere reglen. MAALT paa S4's 28-dages plan (dry-run 3/9):
//
//   | div | loebsdage | 1 loeb | 2 loeb | 3 loeb | andel med >= 2 |
//   | D1  |    79     |   36   |   25   |   18   |     54,4 %     |
//   | D2  |    58     |   18   |   26   |   14   |     69,0 %     |
//   | D3  |    56     |   28   |   28   |    -   |     50,0 %     |
//   | D4  |    56     |   28   |   28   |    -   |     50,0 %     |
//
// Ejerens eksempel ("D1 >= 2 loeb pr. loebsdag") er STRUKTURELT uopnaaeligt, ikke bare
// stramt: pakkeren lae­gger flere hele loebsdage inden i hver kalenderdag, og et ulige antal
// samtidige etaper efterlader altid en loebsdag med eet loeb. Alle fire divisioner har
// min = 1, i baade S3 og S4-planen. Et absolut gulv paa 2 ville derfor gaa roedt paa en
// KORREKT kalender - samme faelde som #3469 allerede har betalt for én gang.
//
// Derfor:
//   TIER_OVERLAP_MIN            absolut bund pr. loebsdag. Maalt 1 i alle divisioner.
//                               Den vogter at ingen loebsdag falder til nul loeb.
//   TIER_MULTI_RACE_DAY_MIN_SHARE  ANDELEN af divisionens loebsdage der skal have MINDST
//                               2 samtidige loeb. Det er dét tal der baerer ejerens intention
//                               ("der skal vaere noget at vaelge imellem"), og det er
//                               maalbart uden at doemme en korrekt kalender roed.
// Andels-gulvene er sat et godt stykke under det maalte (samme disciplin som
// TIER_TERRAIN_FAMILY_MIN): de er regressionsvagter, ikke kvalitetsmaal.
// Se docs/CALENDAR_RULES.md §1.
export const TIER_OVERLAP_MIN = Object.freeze({ 1: 1, 2: 1, 3: 1, 4: 1 });
//
// #5841 (ejer 26/11): D3-D4's gulv foelger ejerens nye baand (35-45 %, se
// TIER_MULTI_RACE_DAY_SHARE_BAND). Det gamle gulv laa OVER det nye baands bund, saa en
// S6-kalender i baandet ville gaa roed paa den gamle regel. Gulvet er kun saenket, saa ingen
// kalender der var groen foer, bliver roed.
export const TIER_MULTI_RACE_DAY_MIN_SHARE = Object.freeze({ 1: 0.45, 2: 0.55, 3: 0.35, 4: 0.35 });

// ── Monument-spredning (CALENDAR_RULES.md §4) ─────────────────────────────────────────
//
// De to tal har eksisteret siden 21/8, men KUN som assertions inde i
// raceCalendarLanePackerInvariants.test.js. En regel der kun er en test er ikke haandhaevet:
// den siger hvad kalenderen ER, ikke hvad pakkeren SKAL. §4 sagde det selv ordret
// ("MAALT her, men aldrig HAANDHAEVET i pakkeren"), og ved 28 dage holdt den op med at
// passe - S4's plan fik et nabopar paa EEN kalenderdag. #4203 flytter tallene hertil og
// bruger dem som binding i selve pakningen.
//
// AKSEN ER KALENDERDAGE, ikke loebsdage (ejer-beslutning 3/9, §11 punkt 5 = valg B).
// Monument-i-GT-gaten maaler paa loebsdage; de to maa aldrig blandes sammen (§0).
//
//   MIN_GAP    mindst 2 kalenderdage mellem to nabo-monumenter. To monumenter samme dag
//              (eller dag efter dag) er samme skade som et monument i et GT-vindue: de
//              bedste ryttere kan kun stille op i det ene.
//   MIN_SPREAD mindst 14 kalenderdage fra foerste til sidste monument. Monumenterne er
//              saesonens fem stoerste endagsloeb; ligger de i en klynge, er halvdelen af
//              saesonen uden et.
export const MONUMENT_MIN_CALENDAR_GAP_DAYS = 2;
export const MONUMENT_MIN_CALENDAR_SPREAD_DAYS = 14;

// ── Placeringsreglerne fra S6 (#5841, ejerbeslutninger 26/11) ─────────────────────────
//
// Ejeren strammede monument-reglerne og lagde fire nye placeringsregler til 26/11. De
// gaelder KUN kalendere bygget fra S6. En kalender der er bygget foer (S3-referencen i den
// gyldne diff, S4, S5) doemmes stadig efter de regler den blev bygget med - samme disciplin
// som §1d's loebsdagsmaal (calendarScorecardReport.js). Saa er den gyldne S3-kalender og
// S5-toerkoerslen bit-identiske, og de nye regler kan ikke vaelte en kalender der allerede
// koerer.
//
//   monumentMinGapDays / monumentMinSpreadDays  §4 strammet: mindst 3 kalenderdage mellem
//       to nabo-monumenter (foer 2) og mindst 20 fra det foerste til det sidste (foer 14).
//   lastMonumentAfterGrandTours  §4: monumenter hvis virkelige dato ligger efter den sidste
//       Grand Tours (Lombardiet efter Vueltaen) ligger ogsaa efter den i kalenderen.
//   seasonEndsWithOneDayRace  §2: saesonens sidste loebsdag med loeb baerer kun endagsloeb,
//       saa en Grand Tour (Vueltaen) aldrig er sidste loeb.
//   multiRaceShareBand  §1: andelen af loebsdage (med loeb) der har 2+ samtidige loeb, som
//       gulv OG loft pr. niveau.
export const CALENDAR_PLACEMENT_RULES_FIRST_SEASON = 6;

/**
 * #8830: gaelder S6-reglerne for parcours (afslutningsvaegte, faste ruter, nedkoerselsvindue,
 * mini-GT, §7e, terraen-kvote) for denne saeson? Samme graense som placeringsreglerne. Ukendt
 * saeson = nej, saa S3-S5 (ogsaa en pulje der aktiveres midt i S5, #2276) er bit-identiske.
 * @param {number|null|undefined} seasonNumber
 */
export function s6RouteRulesApply(seasonNumber) {
  const n = Number(seasonNumber);
  return seasonNumber != null && Number.isInteger(n) && n >= CALENDAR_PLACEMENT_RULES_FIRST_SEASON;
}

/** #8830: S6-parcoursreglerne for et seed-loeb (season_number saettes af materializeren). @param {any} race */
export function isS6Race(race) {
  return s6RouteRulesApply(race?.season_number);
}

/** #9431: foerste saeson med faste GT-afslutninger, terraentrin i loebsudvalget og det fulde gen-traek. */
export const FACTUAL_TERRAIN_RULES_FIRST_SEASON = 7;

/**
 * #9431: gaelder S7-reglerne (§5 faktisk terraen, §7c GT-kvoter, §7g gen-traek)? Samme disciplin
 * som s6RouteRulesApply: en ukendt saeson er nej, saa S3-S6 er bit-identiske.
 * @param {number|null|undefined} seasonNumber
 */
export function s7CalendarRulesApply(seasonNumber) {
  return s6RouteRulesApply(seasonNumber) && Number(seasonNumber) >= FACTUAL_TERRAIN_RULES_FIRST_SEASON;
}

/** #9431: frøet kalender-værktøjet bygger hver sæson med (materializerens default). */
export const FIXED_CALENDAR_SEED = 1;

/**
 * #9431: frøet admin-vejen bygger en sæson med. Fra S7 er det værktøjets faste frø: et andet frø
 * vælger andre løb, så knappen og værktøjet ellers ville bygge hver sin kalender, og Division 1
 * kunne miste et løb ungdommen deler. Før S7 er det sæsonnummeret, som hidtil.
 * @param {number|string|null|undefined} seasonNumber
 */
export function calendarSeedForSeason(seasonNumber) {
  return s7CalendarRulesApply(Number(seasonNumber)) ? FIXED_CALENDAR_SEED : (Number(seasonNumber) || FIXED_CALENDAR_SEED);
}

/** #9431: S7-reglerne for et seed-loeb (season_number saettes af materializeren). @param {any} race */
export function isS7Race(race) {
  return s7CalendarRulesApply(race?.season_number);
}
export const MONUMENT_MIN_CALENDAR_GAP_DAYS_FROM_S6 = 3;
export const MONUMENT_MIN_CALENDAR_SPREAD_DAYS_FROM_S6 = 20;
// Ejer 26/11 punkt 9: D1-D2 55-65 %, D3-D4 35-45 %, U23 25-35 %, junior 15-25 %.
export const TIER_MULTI_RACE_DAY_SHARE_BAND = Object.freeze({
  1: Object.freeze({ min: 0.55, max: 0.65 }),
  2: Object.freeze({ min: 0.55, max: 0.65 }),
  3: Object.freeze({ min: 0.35, max: 0.45 }),
  4: Object.freeze({ min: 0.35, max: 0.45 }),
});
// Ungdommens baand staar her, saa hele reglen har EEN kilde. Ejer 26/11 aften (#8830):
// ungdom faar INTET overlap i S6 (aldrig to ungdomsloeb samtidig paa samme niveau);
// ungdoms-overlap venter til 2027.
export const SQUAD_MULTI_RACE_DAY_SHARE_BAND = Object.freeze({
  u23: Object.freeze({ min: 0, max: 0 }),
  junior: Object.freeze({ min: 0, max: 0 }),
});

// ── Ungdommens faste loebsprogram fra S7 (#9164, ejer 16/12) ──────────────────────────
//
// Ejeren valgte programmet loeb for loeb 16/12 (kommentar paa #9164). Det afloeser S6's fyld
// op til 40/28 loebsdage: junior 8 loeb og 17 etaper paa 17 datoer, U23 9 loeb og 27 etaper paa
// 18 datoer. Loebene er navngivet med seniorloebets external_id, saa et manglende loeb er et
// stop og aldrig en tavs udskiftning.
//
//   stages  mini-udgavens antal etaper.
//   dates   antal datoer i traek loebet fylder. U23's Grand Tours koerer 7 etaper paa 4 datoer.
const youthProgramRace = (/** @type {string} */ externalId, /** @type {string} */ name, stages = 1, dates = 1) =>
  Object.freeze({ externalId, name, stages, dates });
const youthCoreProgram = (/** @type {number} */ gtStages) => [
  youthProgramRace("6b92159c1f118b7d", "Milano–Riviera"),
  youthProgramRace("fb8a6a4c9762e506", "De Vlaamse Ronde"),
  youthProgramRace("d2045415269bc5a8", "Giro della Penisola", gtStages, 4),
  youthProgramRace("2492f98e221c8b6f", "L'Enfer du Nord"),
  youthProgramRace("28d2e64796e82b54", "Tour de l'Hexagone", gtStages, 4),
  youthProgramRace("b9dcaf3b7502a487", "La Doyenne des Ardennes"),
  youthProgramRace("93008619a50faeeb", "Vuelta Ibérica", gtStages, 4),
  youthProgramRace("f162dd79bd523ec9", "La Classica d'Autunno"),
];
export const YOUTH_RACE_PROGRAM_FROM_S7 = Object.freeze({
  junior: Object.freeze(youthCoreProgram(4)),
  u23: Object.freeze([...youthCoreProgram(7), youthProgramRace("cz4270-wta-valencia", "Gran Premio de Valencia")]),
});

/**
 * #9164: ungdommens faste program for saesonen, eller null (senior, foer S7, ukendt saeson).
 * null betyder bit-identisk adfaerd.
 * @param {string} squad
 * @param {number|null|undefined} seasonNumber
 */
export function youthRaceProgramForSeason(squad, seasonNumber) {
  if (!s7CalendarRulesApply(seasonNumber)) return null;
  return /** @type {Record<string, typeof YOUTH_RACE_PROGRAM_FROM_S7.u23>} */ (YOUTH_RACE_PROGRAM_FROM_S7)[squad] ?? null;
}

/**
 * #9164: saesoner hvor ungdommen maa have under to maal pr. ryttertype (#7471, beslutning 7).
 * Det laaste S7-program kan ikke opfylde reglen. Undtagelsen gaelder KUN saeson 7: fra S8 stopper
 * kalenderen igen, til programmet eller reglen er afgjort. Manglen vises altid i toerkoerslen.
 */
export const YOUTH_RIDER_TYPE_GOAL_EXEMPT_SEASONS = Object.freeze([7]);

/**
 * Placeringsreglerne for den saeson der bygges, eller null naar saesonen er bygget efter
 * de gamle regler (foer S6, eller ukendt saeson). null betyder bit-identisk adfaerd.
 *
 * @param {number|null|undefined} seasonNumber
 * @param {number|null} [tier] seniordivisionen (1-4), til overlap-baandet
 */
export function calendarPlacementRulesForSeason(seasonNumber, tier = null) {
  const n = Number(seasonNumber);
  if (seasonNumber == null || !Number.isInteger(n) || n < CALENDAR_PLACEMENT_RULES_FIRST_SEASON) return null;
  return Object.freeze({
    seasonNumber: n,
    monumentMinGapDays: MONUMENT_MIN_CALENDAR_GAP_DAYS_FROM_S6,
    monumentMinSpreadDays: MONUMENT_MIN_CALENDAR_SPREAD_DAYS_FROM_S6,
    lastMonumentAfterGrandTours: true,
    seasonEndsWithOneDayRace: true,
    multiRaceShareBand: tier == null ? null : (TIER_MULTI_RACE_DAY_SHARE_BAND[tier] ?? null),
  });
}

// ── Seniorpyramiden fra S4: aktive puljer pr. division (#4592, ejer 24/9) ─────────────
//
// "D4 går fra 8 til 4 puljer" - pyramiden er 1/2/4/4 fra S4 (CALENDAR_RULES.md §1f). D4's
// puljer E-H pensioneres (league_divisions.retired_at, spor A2 #5642) og faar aldrig en
// kalender. buildSeasonCalendar.js bruger tabellen som strukturvagt: en seniorkalender fra
// S4 maa kun skrives naar praecis disse puljer faar en kalender (spec-s4-struktur risiko 1:
// koerer kalenderen foer sammenlaegning + pensionering, faar E-H loeb).
export const SENIOR_CALENDAR_POOLS_FROM_S4 = Object.freeze({ 1: 1, 2: 2, 3: 4, 4: 4 });
export const SENIOR_CALENDAR_POOLS_FIRST_SEASON = 4;

// ── Ungdomskalenderen (#2492 Y5, ejer 15/9 spec §10.5 + YOUTH_RULES.md §2.3) ──────────
//
// Truppernes egen kalender kører paa samme motor, men IKKE efter seniorens taethed: U23
// 1-2 loeb om ugen, junior 1 om ugen. Samme antal loebsdage som senioren (140 i S4), "hvoraf
// de fleste er rene traeningsdage" (spec §10.5). Loebene taelles efter START-uge.
//
//   racesPerWeek   min/max loeb der STARTER i hver kalenderuge. Generatoren planlaegger max,
//                  min er gulvet gaten doemmer paa.
//   maxRacingDayShare  loft for andelen af kalenderdatoerne der baerer en ungdomsetape.
//                  Var 0,5 for begge (§10.5's "de fleste er rene traeningsdage"). Fra
//                  #6667 (ejer 15/10) pr. trup: U23 over junior. Pakkeren fylder op mod
//                  loftet, saa det er ogsaa maalet.
//   overlapCap     1: aldrig to ungdomsloeb samtidig. En ungdomstrup er 6-12 ryttere (U23-loft
//                  12, AI-trup 6-9) og MIN_RACE_ENTRIES er 6, saa to samtidige loeb ville
//                  tvinge holdene til at vaelge.
//   stageSlot      dagens ene etape-tid (dansk tid). Halve timer, saa den aldrig falder paa
//                  samme minut som en senior-slot (TIER_STAGE_SLOTS er hele timer).
export const SQUAD_CALENDAR = Object.freeze({
  // #6667 (ejer 15/10): U23 faar flere loebsdatoer end junior, "U23 ~18, junior ~12 af 32".
  u23: Object.freeze({ racesPerWeek: Object.freeze({ min: 1, max: 2 }), maxRacingDayShare: 18 / 32, overlapCap: 1, stageSlot: "16:30" }),
  junior: Object.freeze({ racesPerWeek: Object.freeze({ min: 1, max: 1 }), maxRacingDayShare: 12 / 32, overlapCap: 1, stageSlot: "14:30" }),
});
export const CALENDAR_SQUADS = Object.freeze(["senior", ...Object.keys(SQUAD_CALENDAR)]);

// Game-dage pr. IRL-dag — NEDRE GRAENSE, ikke et facit.
//
// Pakkeren lae­gger flere hele in-game-dage inden i hver kalenderdag, saa density etaper kan
// afvikles uden at nogen game_day bryder overlap-cap'en. I BANDED-layoutet (Div 2-4) er tallet
// praecis ceil(density / cap). I STREAM-layoutet (Div 1, Grand Tours + monumenter) er det
// HOEJERE og varierer fra dag til dag — maalt 3-5 pr. kalenderdag paa pakkerens eget
// Div 1-output, 75-103 game_days i alt over 27-28 kalenderdage.
//
// Brug derfor kun tallet til at afgoere OM in-game-aksen og kalenderen maa falde sammen:
//   1 => de SKAL falde sammen (kun Div 4)
//  >1 => de maa ALDRIG falde sammen, og game_day kan aldrig udledes af scheduled_at.
// Selve cap-overholdelsen verificeres af calendarOverlapInvariant.js, ikke af denne formel.
// Se #4161.
export function minGameDaysPerRealDay(tier) {
  const d = TIER_DENSITY[tier];
  const c = TIER_OVERLAP_CAP[tier];
  if (!d || !c) return null;
  return Math.ceil(d / c);
}
