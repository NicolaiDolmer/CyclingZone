// #4948 · ÉN mekanisme for de flag-gatede dele af Hjaelp-siden.
//
// Foer: tre dele, tre mekanismer. Mandatet spurgte GET /board/room, "raceDay"
// var hardkodet skjult, og traenings-blokkene var hardkodet til den gamle
// model, fordi der ikke fandtes et globalt flag-svar at spoerge. Nu spoerger
// siden GET /api/feature-flags én gang, og alt herunder foelger det svar. Et
// flag-flip kraever derfor ingen kodeaendring her.
//
// Hvert flag-navn her SKAL staa i backendens allowlist
// (PLAYER_VISIBLE_FLAG_KEYS i backend/lib/stageFlagCatalog.js), ellers svarer
// endpointet aldrig paa det og delen forbliver skjult. Det haandhaeves af en
// test ved siden af HelpPage.
//
// Rent modul uden imports, saa det kan testes direkte med node --test.

/**
 * Sektioner der kun vises naar et flag er taendt for viewer'en.
 *  - mandate (#4855): mandat-modellen. Supplerer board-sektionen, som beskriver
 *    den model spilleren moeder indtil flaget er on.
 *  - raceDay (#4910): loebsmotor v4 + loebsdagens intention. Teksten ligger
 *    klar i help.json en+da og vises foerst ved v4-flippet.
 *  - youthSquads (#5519): U23 team og Junior team faar egne sider (bag
 *    youth_squad_pages). Supplerer academy-sektionen, som stadig beskriver
 *    intake, Graduation Day og trup-flyt uaendret; denne sektion forklarer
 *    kun det NYE (egne sider, egne loeb fra S4).
 */
export const HELP_SECTION_FLAGS = Object.freeze({
  mandate: "board_mandate_model_enabled",
  raceDay: "race_engine_v4",
  youthSquads: "youth_squad_pages",
});

// #6110 XP (development_xp_model): XP-modellen afloeser kurve B. Off = dagens tekst,
// on = "<blok>Xp"-tvillingen. En gate kan have en ekstra betingelse i `and`, som
// ogsaa skal passe (fx kurve B on OG XP off), saa et par paa én kontakt kan
// skjules af en anden uden en ny mekanisme.
const XP_OFF = Object.freeze({ flag: "development_xp_model", when: false });
const XP_ON = Object.freeze({ flag: "development_xp_model", when: true });
const withXp = (gate, xp) => Object.freeze({ ...gate, and: xp });
// #8570: blokke der naevner Let/Mellem/Haard pr. session lover et valg, der kun findes
// med training_effort_levels on. De skal derfor passe paa BAADE XP og indsats, saa
// Hjaelp aldrig lover et valg, der ikke findes, hvis indsats slukkes alene.
const EFFORT_LEVELS_ON = Object.freeze({ flag: "training_effort_levels", when: true });
const XP_ON_WITH_EFFORT = withXp(XP_ON, EFFORT_LEVELS_ON);

// #3564 kurve B (development_curve_b): dagens tekst (alderens turbo, potentiale =
// kun fart) og kurve B-teksten (niveau koster, potentiale = hvor hoejt) maa aldrig
// staa side om side. Off = den gamle blok, on = "<blok>CurveB". #6110: begge
// forsvinder, naar XP er taendt (XP-tvillingen afloeser dem).
const CURVE_B_OFF = withXp({ flag: "development_curve_b", when: false }, XP_OFF);
const CURVE_B_ON = withXp({ flag: "development_curve_b", when: true }, XP_OFF);

// #6746/#6641: de fem indsatstrin (effortSteps, teamworkAllOut) er altid synlige;
// kontakten race_day_intention_enabled er fjernet (krav 5).

const RACE_DAY_TICK_OFF = Object.freeze({ flag: "training_tick_per_race_day", when: false });
const RACE_DAY_TICK_ON = Object.freeze({ flag: "training_tick_per_race_day", when: true });
// #6110 (Udvikling 2.0 del 1): "aiRidersV2" (AI- og frie ryttere udvikler sig
// ikke dagligt) foelger flaget, fordi den daglige traening stadig gater paa det.
// Aldrings-teksten "agingV2" (#6499) er gatet paa XP fra 19/11: under XP aeldes kroppen
// efter talfilen, og "agingV2Xp" afloeser den. Den gamle "agingAndDecline" er fjernet.
// #7801: reglen om trætheden lige nu (flader, træningens regler, assistentens udtagelse).
// Off = dagens tekst om datoens start, on = "<blok>Now"-tvillingen.
const FATIGUE_NOW_OFF = Object.freeze({ flag: "fatigue_now_7801", when: false });
const FATIGUE_NOW_ON = Object.freeze({ flag: "fatigue_now_7801", when: true });
// #8549: ugeblokkenes prioritet. (Akademisiden udgave A er permanent siden #9235; dens
// blokke og FAQ'er er altid synlige.)
const WEEK_PRIORITY_ON = Object.freeze({ flag: "training_week_priority", when: true });
// #7947: Hjaelp foelger traeningssiden; gruppeteksten skifter med training_w1_v2.
const W1_V2_OFF = Object.freeze({ flag: "training_w1_v2", when: false });
const W1_V2_ON = Object.freeze({ flag: "training_w1_v2", when: true });
// #9435 pakke 0: daglig afregning kl. 24. training_midnight_settlement er et AFLEDT flag
// (featureFlagsApi: training_midnight_from naaet for dagens dato). Off = dagens tekst om kl. 20,
// on = "<blok>Midnight"-tvillingen.
const MIDNIGHT_OFF = Object.freeze({ flag: "training_midnight_settlement", when: false });
const MIDNIGHT_ON = Object.freeze({ flag: "training_midnight_settlement", when: true });
const withMidnight = (gate, midnight) => Object.freeze({ ...gate, and: gate.and ? withMidnight(gate.and, midnight) : midnight });
const AGING_V2_ON =Object.freeze({ flag: "development_v2_aging_enabled", when: true });

// #6110 Udvikling 2.0 trin 6: tal + ord. potential_single_number kan ikke bruges her:
// den staar on i prod og styrer ikke laengere noget, saa teksten ville skifte nu.
// Off = dagens tekst om intervallet, on = "<blok>Estimate"-tvillingen.
const POTENTIAL_ESTIMATE_OFF = Object.freeze({ flag: "potential_estimate_display", when: false });
const POTENTIAL_ESTIMATE_ON = Object.freeze({ flag: "potential_estimate_display", when: true });

// #9248: traening og loeb i loebsdagsraekkefoelge.
const RACE_SLOT_GUARD_OFF = Object.freeze({ flag: "training_race_slot_guard_9248", when: false });
const RACE_SLOT_GUARD_ON = Object.freeze({ flag: "training_race_slot_guard_9248", when: true });

// #8875: auktioner hen over sæsonskiftet. Off = dagens tekst,
// on = "<blok>CrossSeason"-tvillingen.
const CROSS_SEASON_OFF = Object.freeze({ flag: "auctions_cross_season_8875", when: false });
const CROSS_SEASON_ON = Object.freeze({ flag: "auctions_cross_season_8875", when: true });

// #8419: Hjaelp beskriver den planlaegningsside, spilleren faar paa /planning. Off = den gamle side med
// fanerne, on = "<svar>NewPlanning"-tvillingen. (Blokken om den nye side foelger planning_workbench i SECTION_DEFS.)
const NEW_PLANNING_OFF = Object.freeze({ flag: "planning_v2_default_8419", when: false });
const NEW_PLANNING_ON = Object.freeze({ flag: "planning_v2_default_8419", when: true });

// #8531: aldringens point falder ét ad gangen gennem sæsonen. Off = dagens tekst om fald ved
// sæsonskiftet, on = "Gradual"-tvillingen. Kun XP-teksterne har en tvilling: de er de levende.
const AGING_AT_CHANGE = Object.freeze({ flag: "gradual_aging_8531", when: false });
const AGING_GRADUAL = Object.freeze({ flag: "gradual_aging_8531", when: true });

/**
 * BLOK-niveau (#4847). `dailytraining` er altid synlig, men nogle af dens
 * blokke modsiger hinanden og maa aldrig staa side om side. `when` er den
 * flag-tilstand blokken beskriver.
 *  - "runDayNow" (dagens samlede traening + den frivillige knap) gaelder naar
 *    training_tick_per_race_day er on, "trainToday" (+25 %-bonussen) indtil da.
 *  - #4849: "raceDays" og "formFatigue" beskriver kalenderdags-modellen (traening
 *    oven i loebet, restitution én gang i doegnet efter kl. 22). Deres tvillinger
 *    "raceDaysPerRaceDay" og "formFatiguePerRaceDay" beskriver loebsdags-modellen:
 *    loeb ELLER traening, etapeloebet binder inkl. hviledage, restitution pr.
 *    loebsdag, samlet koersel tidligst kl. 20.
 */
export const HELP_BLOCK_FLAGS = Object.freeze({
  riders: Object.freeze({
    riderType: XP_OFF,
    riderTypeXp: XP_ON,
    // #6110 ejervalg 19/11 (kandidat B): under XP aeldes kroppen efter talfilen (fra 29,
    // sent fald i mentale evner). Off = dagens aldringstekst, on = XP-tvillingen.
    agingV2: XP_OFF,
    agingV2Xp: withXp(XP_ON, AGING_AT_CHANGE),
    agingV2XpGradual: withXp(XP_ON, AGING_GRADUAL),
    aiRidersV2: AGING_V2_ON,
    potentialBestRole: POTENTIAL_ESTIMATE_OFF,
    potentialBestRoleEstimate: POTENTIAL_ESTIMATE_ON,
    // #8476: under XP vokser en traenet evne ikke "mod sit loft"; den tjener XP hurtigere.
    trainingFocus: XP_OFF,
    trainingFocusXp: XP_ON_WITH_EFFORT,
    scouting: POTENTIAL_ESTIMATE_OFF,
    scoutingEstimate: POTENTIAL_ESTIMATE_ON,
  }),
  auctions: Object.freeze({
    whenExpires: CROSS_SEASON_OFF,
    whenExpiresCrossSeason: CROSS_SEASON_ON,
  }),
  // #7250: påmindelsen før sæsonskiftet nævnes først, når den sendes.
  contracts: Object.freeze({
    seasonChangeReminder: Object.freeze({ flag: "season_transition_reminder_enabled", when: true }),
    contractOnTrade: CROSS_SEASON_OFF,
    contractOnTradeCrossSeason: CROSS_SEASON_ON,
  }),
  // #6923: spillernes roadmap-idéer. Teksten ligger klar og vises foerst ved taendingen.
  forum: Object.freeze({
    playerIdeas: Object.freeze({ flag: "player_ideas_6923", when: true }),
  }),
  dailytraining: Object.freeze({
    runDayNow: withMidnight(RACE_DAY_TICK_ON, MIDNIGHT_OFF),
    runDayNowMidnight: withMidnight(RACE_DAY_TICK_ON, MIDNIGHT_ON),
    // #7737: Traen nu med beta-forbeholdet indtil kontakten er on for viewer'en, saa uden.
    trainNowBeta: withMidnight({ flag: "training_train_now_instant", when: false }, MIDNIGHT_OFF),
    trainNowBetaMidnight: withMidnight({ flag: "training_train_now_instant", when: false }, MIDNIGHT_ON),
    // #9248: med vaernet on traener trykket kun felterne foer rytterens naeste etape (tvillingen nedenfor).
    // #9435: kun Instant-teksten naevner kl. 20-koerslen og har derfor en kl. 24-tvilling; RaceOrder naevner
    // ingen koerselstid og gaelder uaendret med og uden kl. 24.
    trainNowInstant: withMidnight({ flag: "training_train_now_instant", when: true, and: RACE_SLOT_GUARD_OFF }, MIDNIGHT_OFF),
    trainNowInstantMidnight: withMidnight({ flag: "training_train_now_instant", when: true, and: RACE_SLOT_GUARD_OFF }, MIDNIGHT_ON),
    trainNowRaceOrder: Object.freeze({ flag: "training_train_now_instant", when: true, and: RACE_SLOT_GUARD_ON }),
    trainNowBonus: withXp({ flag: "training_train_now_bonus", when: true }, XP_OFF),
    trainNowBonusXp: withXp({ flag: "training_train_now_bonus", when: true }, XP_ON),
    trainToday: RACE_DAY_TICK_OFF,
    raceDays: RACE_DAY_TICK_OFF,
    raceDaysPerRaceDay: withXp(RACE_DAY_TICK_ON, XP_OFF),
    raceDaysPerRaceDayXp: withXp(XP_ON, RACE_DAY_TICK_ON),
    formFatigue: RACE_DAY_TICK_OFF,
    formFatiguePerRaceDay: withMidnight(RACE_DAY_TICK_ON, MIDNIGHT_OFF),
    formFatiguePerRaceDayMidnight: withMidnight(RACE_DAY_TICK_ON, MIDNIGHT_ON),
    weeklyRhythm: MIDNIGHT_OFF,
    weeklyRhythmMidnight: MIDNIGHT_ON,
    trainingGroups: W1_V2_OFF,
    trainingGroupsV2: W1_V2_ON,
    fatigueLimit: FATIGUE_NOW_OFF,
    fatigueLimitNow: FATIGUE_NOW_ON,
    longTermGrowth: CURVE_B_OFF,
    longTermGrowthCurveB: CURVE_B_ON,
    typeGating: CURVE_B_OFF,
    typeGatingCurveB: CURVE_B_ON,
    ceilingReached: CURVE_B_OFF,
    ceilingReachedCurveB: CURVE_B_ON,
    // #6110 XP-tvillingerne. Det nye afsnit "developmentXp" findes kun med XP on.
    dayTypes: XP_OFF,
    dayTypesXp: XP_ON,
    focusAbilities: XP_OFF,
    focusAbilitiesXp: XP_ON_WITH_EFFORT,
    progressBars: XP_OFF,
    progressBarsXp: XP_ON,
    maxOnePerDay: XP_OFF,
    maxOnePerDayXp: XP_ON,
    developmentXp: XP_ON,
    longTermGrowthXp: XP_ON,
    typeGatingXp: XP_ON,
    ceilingReachedXp: withXp(XP_ON, AGING_AT_CHANGE),
    ceilingReachedXpGradual: withXp(XP_ON, AGING_GRADUAL),
    // #8476: scoren forklares som det, der driver udviklingen mod et loft. Under XP er
    // det ikke sandt, saa blokken skjules (den har ingen XP-tvilling). Blokken har
    // ogsaa sin egen kontakt (training_score_visible i SECTION_DEFS); begge skal passe.
    trainingScore: XP_OFF,
  }),
  // #6181: med saelgers pengelaas taendt betales saelgeren foerst ved holdskiftet.
  transfers: Object.freeze({
    midRaceTransfers: Object.freeze({ flag: "sale_escrow_enabled", when: false }),
    midRaceTransfersEscrow: Object.freeze({ flag: "sale_escrow_enabled", when: true }),
  }),
  raceSelection: Object.freeze({
    seasonOverview: NEW_PLANNING_OFF,
    scouting: NEW_PLANNING_OFF,
    scoutingNewPlanning: NEW_PLANNING_ON,
    // #6912: Jag og jagten uden ordre følger udbrudsreglerne. Off = dagens tekst.
    ordersGc: Object.freeze({ flag: "breakaway_hold_6912", when: false }),
    ordersGcHeld: Object.freeze({ flag: "breakaway_hold_6912", when: true }),
  }),
  facilities: Object.freeze({
    hireChiefScout: POTENTIAL_ESTIMATE_OFF,
    hireChiefScoutEstimate: POTENTIAL_ESTIMATE_ON,
  }),
  academy: Object.freeze({
    dailyTrainingBoost: CURVE_B_OFF,
    dailyTrainingBoostCurveB: CURVE_B_ON,
    dailyTrainingBoostXp: XP_ON,
    prognosisTraining: POTENTIAL_ESTIMATE_OFF,
    prognosisTrainingEstimate: POTENTIAL_ESTIMATE_ON,
  }),
});

/**
 * FAQ-niveau (#4849). Samme kontakt som blokkene: et off-svar og dets on-tvilling
 * maa aldrig staa side om side, og de tre nye loebsdags-FAQ'er findes kun naar
 * loebsdags-modellen er taendt. En FAQ uden en linje her er altid synlig.
 */
export const HELP_FAQ_FLAGS = Object.freeze({
  // #9357: holdklassementet i etapeloeb. Off = dagens svar, on = tvillingen med reglen pr. etape.
  howToWinRace: Object.freeze({ flag: "team_class_per_stage_9357", when: false }),
  howToWinRacePerStage: Object.freeze({ flag: "team_class_per_stage_9357", when: true }),
  seasonPlanner: NEW_PLANNING_OFF,
  seasonPlannerNewPlanning: NEW_PLANNING_ON,
  peakPayback: NEW_PLANNING_OFF,
  peakPaybackNewPlanning: NEW_PLANNING_ON,
  raceSignupFaq: NEW_PLANNING_OFF,
  raceSignupFaqNewPlanning: NEW_PLANNING_ON,
  overlappingRaces: NEW_PLANNING_OFF,
  overlappingRacesNewPlanning: NEW_PLANNING_ON,
  weekBlocksLockFaq: WEEK_PRIORITY_ON,
  raceDayIntensityFaq: RACE_DAY_TICK_OFF,
  raceDayIntensityPerRaceDayFaq: RACE_DAY_TICK_ON,
  raceDayAcademyFaq: RACE_DAY_TICK_OFF,
  raceDayAcademyPerRaceDayFaq: withXp(RACE_DAY_TICK_ON, XP_OFF),
  raceDayAcademyPerRaceDayXpFaq: withXp(XP_ON, RACE_DAY_TICK_ON),
  lowerDivisionTrainingFaq: RACE_DAY_TICK_ON,
  multipleStagesTrainingFaq: RACE_DAY_TICK_ON,
  stageRaceRestDayFaq: RACE_DAY_TICK_ON,
  teamworkLeadershipTrainingFaq: CURVE_B_OFF,
  teamworkLeadershipTrainingCurveBFaq: CURVE_B_ON,
  teamworkLeadershipTrainingXpFaq: XP_ON,
  trainingFocusFaq: XP_OFF,
  trainingFocusXpFaq: XP_ON,
  restForDevelopedFaq: XP_OFF,
  restForDevelopedXpFaq: withXp(XP_ON, AGING_AT_CHANGE),
  restForDevelopedXpGradualFaq: withXp(XP_ON, AGING_GRADUAL),
  // #8476: XP-modellen har ingen skarpe eller flade traeningsdage.
  sharpFlatTrainingDaysFaq: XP_OFF,
  developmentProjectionFaq: POTENTIAL_ESTIMATE_OFF,
  developmentProjectionEstimateFaq: POTENTIAL_ESTIMATE_ON,
  scoutedBandGuaranteeFaq: POTENTIAL_ESTIMATE_OFF,
  scoutedEstimateGuaranteeFaq: POTENTIAL_ESTIMATE_ON,
  scoutChangeRecalcFaq: POTENTIAL_ESTIMATE_OFF,
  scoutChangeEstimateFaq: POTENTIAL_ESTIMATE_ON,
  scoutNetworkOwnRidersFaq: POTENTIAL_ESTIMATE_OFF,
  scoutNetworkOwnRidersEstimateFaq: POTENTIAL_ESTIMATE_ON,
  // Svaret forklarer tabellen "Prognose pr. ryttertype", som ikke findes med tal + ord.
  typeRatingScaleFaq: POTENTIAL_ESTIMATE_OFF,
  // #7725: ordene om dagsformen findes kun i referatet naar kontakten er on.
  dayWordsFaq: Object.freeze({ flag: "day_words_7725", when: true }),
  // #8045: svaret om angrebets forløb i løbsfilmen findes kun, når kontakten er on.
  chooseWhenFaq: Object.freeze({ flag: "choose_when_7417", when: true }), // #7417
  attackPlaceFaq: Object.freeze({ flag: "long_attack_7884", when: true }), // #7884
  // #5574 og #9895: svarene findes kun, når hver sin kontakt er on.
  ifCaptainDroppedFaq: Object.freeze({ flag: "helper_if_captain_dropped_5574", when: true }),
  captainBunchSprintFaq: Object.freeze({ flag: "captain_bunch_sprint_9895", when: true }),
  attackStoryFaq: Object.freeze({ flag: "attack_story_8045", when: true }),
  // #6350: svaret om, hvornår en melding kommer, findes kun, når kontakten er on.
  filmOwnTimeFaq: Object.freeze({ flag: "film_own_time_6350", when: true }),
  // #8875: auktionerne, holdet fører ved skiftet, og rytteren på auktion.
  salaryShortfall: CROSS_SEASON_OFF,
  salaryShortfallCrossSeason: CROSS_SEASON_ON,
  contractExpiryRetirementFaq: CROSS_SEASON_OFF,
  contractExpiryRetirementFaqCrossSeason: CROSS_SEASON_ON,
});

/**
 * #8875: Regler og Finanser linker til et svar paa dets faste id. Er svaret skiftet ud med sin
 * "CrossSeason"-tvilling, er det tvillingen, der skal aabnes.
 */
export function visibleFaqId(id, flags) {
  if (!id || isHelpFaqVisible(id, flags)) return id;
  const twin = `${id}CrossSeason`;
  return Object.hasOwn(HELP_FAQ_FLAGS, twin) && isHelpFaqVisible(twin, flags) ? twin : id;
}

/**
 * Alle flag-navne Hjaelp-siden gater paa (til krydstjek mod backendens
 * allowlist). `extraKeys` er de enkeltstaaende BLOK-niveau-flag der staar
 * direkte i SECTION_DEFS (HelpPage.jsx) via `flag: "<key>"` (#5274) — de bor
 * IKKE i en af tabellerne ovenfor, saa krydstjekket (HelpPage.flagGates.test.js)
 * laeser dem ud af SECTION_DEFS-kilden og sender dem med her.
 */
export function helpGateFlagKeys(extraKeys = []) {
  const keys = new Set(Object.values(HELP_SECTION_FLAGS));
  for (const blocks of Object.values(HELP_BLOCK_FLAGS)) {
    for (const gate of Object.values(blocks)) addGateKeys(keys, gate);
  }
  for (const gate of Object.values(HELP_FAQ_FLAGS)) addGateKeys(keys, gate);
  for (const key of extraKeys) keys.add(key);
  return [...keys].sort();
}

function addGateKeys(keys, gate) {
  keys.add(gate.flag);
  if (gate.and) addGateKeys(keys, gate.and);
}

// null = flag-svaret kendes ikke endnu (siden henter stadig). Ellers er KUN
// et strengt `true` taendt: manglende noegle, fejlsvar og alt andet er off,
// samme fail-safe som backendens evaluateFlagStage.
function flagState(flags, key) {
  if (!flags || typeof flags !== "object") return null;
  return flags[key] === true;
}

/**
 * @param {string} sectionKey  SECTION_DEFS-noeglen
 * @param {Record<string, boolean>|null} flags  svaret fra GET /api/feature-flags, null mens det hentes
 */
export function isHelpSectionVisible(sectionKey, flags) {
  if (!Object.hasOwn(HELP_SECTION_FLAGS, sectionKey)) return true;
  return flagState(flags, HELP_SECTION_FLAGS[sectionKey]) === true;
}

/**
 * En gated blok vises kun naar flag-tilstanden er KENDT og matcher `when`.
 * Mens svaret hentes er begge sider af en kontakt skjult, saa siden aldrig
 * kortvarigt viser den forkerte model og derefter skifter.
 */
export function isHelpBlockVisible(sectionKey, blockId, flags) {
  const blocks = Object.hasOwn(HELP_BLOCK_FLAGS, sectionKey) ? HELP_BLOCK_FLAGS[sectionKey] : null;
  if (!blocks || !Object.hasOwn(blocks, blockId)) return true;
  return gateMatches(blocks[blockId], flags);
}

/**
 * BLOK-niveau, generisk enkelt-flag (#5274). Til forskel fra HELP_BLOCK_FLAGS
 * ovenfor (parrede off/on-tvillinger, der begge maa erklaeres i en tabel) er
 * dette for en blok der IKKE har en modsat tvilling: den peger direkte paa et
 * PLAYER_VISIBLE_FLAG_KEYS-flag med `flag: "<key>"` i selve SECTION_DEFS
 * (HelpPage.jsx) og vises kun naar det flag er evalueret true for viewer'en —
 * samme kontakt/beta-gruppe-evaluering som fladen selv (featureStage off/beta/on,
 * GET /api/feature-flags). Mens svaret hentes (null) eller ved et fejlsvar er
 * blokken skjult, samme fail-safe som resten af mekanismen.
 * @param {string|undefined} flagKey  SECTION_DEFS-blokkens `flag`-egenskab
 * @param {Record<string, boolean>|null} flags
 */
export function isHelpBlockFlagVisible(flagKey, flags) {
  if (!flagKey) return true;
  return flagState(flags, flagKey) === true;
}

/**
 * #4849: samme regel for en FAQ. Mens svaret hentes er begge sider af en
 * kontakt skjult, af samme grund som blokkene.
 * @param {string} faqId  FAQ_KEYS-noeglen
 * @param {Record<string, boolean>|null} flags
 */
export function isHelpFaqVisible(faqId, flags) {
  if (!Object.hasOwn(HELP_FAQ_FLAGS, faqId)) return true;
  return gateMatches(HELP_FAQ_FLAGS[faqId], flags);
}

function gateMatches(gate, flags) {
  const state = flagState(flags, gate.flag);
  if (state === null || state !== gate.when) return false;
  return gate.and ? gateMatches(gate.and, flags) : true;
}
