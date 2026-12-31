// #5259 · Statefuld preview-mock for beta-adgang (samme princip som
import { stagePlanPreviewActive } from "../components/race/StagePlanPreviewMock.ts"; // #8298
// clubMock/plannerMock): POST/PATCH muterer en in-memory tilstand, GET spejler
// den. Så et screenshot-par kan tages på ægte klik i stedet for to statiske
// payloads, og ejeren kan klikke fladen igennem på et preview uden prod-data.
//
// Bag VITE_PREVIEW_MOCK-guarden i main.jsx ⇒ prod tree-shaker hele preview/
// -mappen væk. Denne fil rører ALDRIG den ægte gate: den efterligner kun
// svarene fra /api/me/beta-access* og /api/admin/beta-* + /api/admin/feature-flags,
// og (#4948) spiller-svaret GET /api/feature-flags, afledt af SAMME tavle.

import { TABLE_FLAG_IDS, tableFlagKey } from "../lib/tableRegistry.ts"; // #9329
import { UI_PREF_SCHEMA } from "../lib/userUiPrefs.ts"; // #9466
import { previewPotentialEstimateEnabled } from "./potentialEstimateMock.ts";
import { previewSeasonChangeMode } from "./seasonChange9785PreviewMock.ts"; // #9785
import { captainRulesPreviewActive } from "./captainRules5574PreviewMock.ts"; // #5574, #9895
import { previewXpLinesActive } from "./xpLinesPreviewMock.ts"; // #8540
import "../components/training/r5/todayR5PreviewSeed.ts"; // #7947: ?trainingR5=1 giver I dag R5 et fuldt hold
import { breakawayRulesPreviewActive } from "./breakawayRules6912PreviewMock.ts";
import { longAttackPreviewActive } from "./longAttack7884PreviewMock.ts";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "content-range": "0-0/1" },
  });
}

// Spillerens egen tilstand. "none" er startpunktet — det er den tilstand de
// fleste spillere møder, og den der har knappen ind i programmet.
let playerState = { is_beta_tester: false, request_status: null, requested_at: null, state: "none" };

let pendingRequests = [
  {
    user_id: "00000000-0000-4000-8000-000000000042",
    username: "kasper",
    email: "kasper@example.com",
    requested_at: "2026-09-17T19:20:00.000Z",
  },
];

const members = [
  { user_id: "00000000-0000-4000-8000-000000000007", username: "rita", email: "rita@example.com" },
];

// Et udsnit af stadie-kataloget, nok til at vise alle tre tilstande og et
// boolean-flag. Den kanoniske liste bor i backend/lib/stageFlagCatalog.js.
let flags = [
  { key: "board_mandate_model_enabled", area: "board", label: "Bestyrelse — mandat-modellen", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "academy_enabled", area: "academy", label: "Akademi", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "academy_intake_pull_enabled", area: "academy", label: "Akademi — træk af nye talenter", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "daily_training_enabled", area: "training", label: "Daglig træning", stage: "on", raw_value: true, boolean_only: true, configured: true, unknown_value: false },
  { key: "training_score_visible", area: "training", label: "Træningsscore 1-99 (visning)", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "peak_planner_enabled", area: "training", label: "Form-planlægger", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "training_tick_per_race_day", area: "training", label: "Træning pr. løbsdag", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "race_engine_v4", area: "race-engine", label: "Løbsmotor v4", stage: "off", raw_value: null, boolean_only: false, configured: false, unknown_value: false },
  { key: "stage_scheduler_enabled", area: "race-engine", label: "Etape-skemalægger", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "youth_squad_pages", area: "squad", label: "U23 team- og Junior team-sider", stage: "off", raw_value: "off", boolean_only: false, configured: true, unknown_value: false },
  { key: "training_fatigue_rules", area: "training", label: "Træthedsgrænse (spillerens regler)", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "season_matrix_mobile", area: "season", label: "Sæsonmatrix på mobil — ny visning", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "champion_jerseys_7824", area: "squad", label: "Mestertrøjer ved rytternavne (verden, U23, kontinent, national)", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "rider_why_button", area: "race-day", label: "Hvorfor?-knappen ved rytterne (Your day)", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "talent_marks_7879", area: "squad", label: "Talentmærker ved rytternavne (Toptalent, Næste generation)", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "rider_hover_card", area: "squad", label: "Hover-miniprofil på ryttere", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "planning_workbench", area: "race-day", label: "Ny planlægningsside (/planning/workbench)", stage: "beta", raw_value: "beta", boolean_only: false, configured: true, unknown_value: false },
  { key: "day_words_7725", area: "race-engine", label: "Dagsform i ord efter etapen", stage: "off", raw_value: "off", boolean_only: false, configured: true, unknown_value: false },
  { key: "fatigue_now_7801", area: "training", label: "Træthed lige nu — flader og regler", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
  { key: "sale_escrow_enabled", area: "market", label: "Pengelås — sælgers penge låses til holdskiftet", stage: "off", raw_value: "off", boolean_only: false, configured: true, unknown_value: false },
  { key: "training_history_from_ticks_6490", area: "training", label: "Træningshistorik fra kvitteringerne", stage: "on", raw_value: "on", boolean_only: false, configured: true, unknown_value: false },
];

function readBody(init) {
  try { return init?.body ? JSON.parse(init.body) : {}; } catch { return {}; }
}

// #4948 · Spiller-svaret. Samme allowlist som backendens
// PLAYER_VISIBLE_FLAG_KEYS (stageFlagCatalog.js), afledt af tavlen ovenfor, så
// et klik på stadie-tavlen i preview straks ændrer /help. Preview-viewer'en er
// ejeren, som også ser admin-tavlen, og admin tæller som beta-tester
// (isViewerBetaTester), så `beta` er synligt her ligesom `on`.
const PLAYER_VISIBLE_FLAG_KEYS = [
  "auto_accept_enabled", // #2176: absent stage keeps the local preview off.
  "race_engine_v4",
  "board_mandate_model_enabled",
  "training_tick_per_race_day",
  "training_score_visible", // #5274
  "youth_squad_pages", // #5519
  "youth_join", // #8931
  "training_fatigue_rules", // #4854
  "season_matrix_mobile", // #5124
  "training_groups", // #6000
  "rider_best_role_display", // #6154
  "training_programs", // #6154
  "development_curve_b", // #3564 Hjaelp
  "stage_page_v2", // 7.361
  "training_bulk_day", // 7.361 (kun patch-noten)
  "training_week_forecast", // 7.496 (dagsvaelgeren, #8580)
  "academy_intake_pull_enabled", // #6666
  "development_v2_aging_enabled", // #6110 Hjaelp
  "potential_single_number", // #6110 Hjaelp
  "potential_estimate_display", // #7684 (flader + Hjaelp i byggetrin 6)
  "champion_jerseys_7824", // #7824
  "rider_why_button", // #7717
  "race_page_v6", // #7778 (off; ?racePageV6=on paa preview)
  "spoiler_shield_7859", // #7859 (off)
  "talent_marks_7879", // #7879
  "tactics_ready_7864", // Missing stage keeps this preview feature off.
  "rider_hover_card", // #2009
  "scouting_v2_9119", // #9119
  "training_rotation", // #8548 (patch note 7.506)
  "training_week_priority", // #8549 (patch note 7.506)
  "training_day_override_8592", // #8592 (patch note 7.535)
  "planning_workbench", // #7535
  "planning_v2_default_8419", // #8419 (off paa preview: /planning er den gamle side)
  "ability_cap_per_date_enabled", // #6110 Hjaelp
  "training_decision_card", // #6110 Hjaelp
  "training_catalog_v3", // #5319 vaelgere + Hjaelp
  "race_library_v2", // #7533 (kun patch-noten)
  "condition_v2_race_date_training_day", // #7536 Hjaelp
  "stage_plan_dropped_front_7635", // #7636 etapeplanens resume
  "day_words_7725", // #7725 Hjaelp
  "fatigue_now_7801", // #7801 Hjaelp
  "training_train_now_instant", // #8031 (kun patch-noten om Traen nu-kvitteringen)
  "sale_escrow_enabled", // #6181 Hjaelp (binaert, som pengelaasen)
  "training_history_from_ticks_6490", // #6490 traeningssidens laesevej (binaert, on)
  "training_train_now_bonus", // #7741 bonusmaerket og teksterne (on; ?trainNowBonus=off skjuler dem)
  "patch_notes_v2_8049", // #8049 (off; ?patchNotesV2=on paa preview)
  "choose_when_7417", // #7417 (off; ?chooseWhen=on paa preview)
  "helper_if_captain_dropped_5574", // #5574 Hjaelp (off; ?captainRules=1 paa preview)
  "captain_bunch_sprint_9895", // #9895 Hjaelp (off; ?captainRules=1 paa preview)
  "attack_story_8045", // #8045 (off; ?attackStory=on paa preview)
  "film_own_time_6350", // #6350 (off; ?filmOwnTime=on paa preview)
  "jersey_hunt_7855", // #7855 Hjaelp og patch-noten (binaert, off)
  "development_xp_model", // #6110 Hjaelp XP-tvillingerne (binaert, on; ?xp=0 slukker)
  "training_effort_levels", // #8570 Hjaelp Let/Mellem/Haard (binaert, on)
  "phone_nav_9465", // #9465 telefonens navigation (off; ?phoneNav=1 taender den)
  "sentence_case_8725", // #8725 (off; ?sentenceCase=on paa preview)
  "training_w1_v2", // #7947 W1 v2 Program-ugen + Grupper (binaert, on; ?trainingW1=0 slukker)
  "player_ideas_6923", // #6923 spillernes roadmap-idéer (off; ?playerIdeas=1 viser dem)
  "season_digest_9514", // #9514 saesonskiftet i hoejst tre beskeder (off; ?seasonDigest=1 viser det)
  "calm_inbox_9514", // #9514 ens beskeder samles i Indbakken (off; ?calmInbox=1 viser det)
  "race_centre_v2_9723", // #9723 det nye Løbscenter (off her, on i prod; ?raceCentreV2=1 viser det)
  "season_change_page_9785", // #9785 siden "Sæsonskiftet" (off; ?seasonChange=on viser den)
  "tanstack_table_9074", // #9074 rytterdatabasen + Trup paa TanStack-tabellen (off; ?tanstackTable=1 viser den)
  ...TABLE_FLAG_IDS.map((id) => tableFlagKey(id)), // #9329 en kontakt pr. tabel (off; ?newTables=rider_database,team viser dem)
  "keyboard_shortcuts_6915", // #6915 tastaturgenveje (off; ?shortcuts=1 taender dem)
  "titles_tabcounts_9447", // #9447 sidetitler (off; ?menuTitles=1 viser dem)
  "empty_states_9447", // #9447 tomme sider med rigtigt indhold (off; ?emptyStates=1 viser dem)
  "scout_per_staff_3854", // #3854 patch note 7.597 (binaert, on som i prod)
  "team_class_per_stage_9357", // #9357 Hjaelp: holdklassementet pr. etape (binaert, off)
  "season_transition_reminder_enabled", // #7250 Hjaelp: paamindelsen foer saesonskiftet (binaert, off)
  "training_midnight_settlement", // #9435 afledt: afregning kl. 24 (off; ?midnight=1 viser kl. 24-teksterne)
  "training_race_slot_guard_9248", // #9248 Hjaelp: Traen nu i loebsdagsraekkefoelge (binaert, off)
  "auctions_cross_season_8875", // #8875 Hjaelp, Regler og Finanser (binaert, off; ?crossSeason=1 viser de nye tekster)
  "gradual_aging_8531", // #8531 Hjaelp: aldringen falder gennem sæsonen (binaert, on; ?gradualAging=0 viser de gamle tekster)
  "breakaway_hold_6912", // #6912 Hjaelp: Jag og jagten uden ordre (binaert, off; ?breakawayRules=1 viser den nye tekst)
  "long_attack_7884", // #7884 Hjaelp: angrib fra et bestemt sted (binaert, off; ?longAttack=1 viser svaret)
];

// Spor 9 (5/12): trænings-, udviklings- og akademikontakter, der er on i prod, men ikke står på
// tavlen ovenfor. Preview følger prod, så ejeren tester det, spillerne ser.
// betaAccessMock.prodParity.test.ts holder listen ærlig.
export const TRAINING_PROD_ON_KEYS = [
  "training_groups", "rider_best_role_display", "training_programs", "development_curve_b", "training_bulk_day",
  "training_week_forecast", "development_v2_aging_enabled", "potential_single_number", "training_rotation",
  "training_week_priority", "training_day_override_8592", "ability_cap_per_date_enabled", "training_decision_card",
  "condition_v2_race_date_training_day", "training_train_now_instant", "training_effort_levels",
  "scout_per_staff_3854",
];

// Spejler PLAYER_VISIBLE_BINARY_FLAG_KEYS i backenden: "beta" er off.
const BINARY_FLAG_KEYS = ["development_curve_b", "condition_v2_race_date_training_day", "stage_plan_dropped_front_7635", "day_words_7725", "fatigue_now_7801", "sale_escrow_enabled", "training_history_from_ticks_6490", "jersey_hunt_7855", "development_xp_model", "training_effort_levels", "training_w1_v2", "scout_per_staff_3854", "training_race_slot_guard_9248", "auctions_cross_season_8875", "gradual_aging_8531", "breakaway_hold_6912", "long_attack_7884"];

// #5319: træningskatalog v3 er ON på preview (som i prod siden 11/2026); ?catalogV3=off
// viser vælgerne uden de nye sessioner. Huskes i localStorage
// (cz_mock_catalog_v3), samme mønster som ?bestRole/?youthSquads.
function previewCatalogV3Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("catalogV3");
    if (param === "on") localStorage.setItem("cz_mock_catalog_v3", "1");
    if (param === "off") localStorage.setItem("cz_mock_catalog_v3", "0");
    return localStorage.getItem("cz_mock_catalog_v3") !== "0";
  } catch {
    return false;
  }
}

// #7824: mestertrøjerne er i beta på preview (tændt), men ?jerseys=off viser
// siden som med kontakten slukket (= som i dag). Huskes i localStorage.
function previewChampionJerseysEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("jerseys");
    if (param === "on") localStorage.setItem("cz_mock_champion_jerseys", "1");
    if (param === "off") localStorage.setItem("cz_mock_champion_jerseys", "0");
    return localStorage.getItem("cz_mock_champion_jerseys") !== "0";
  } catch {
    return true;
  }
}
// Læses ved indlæsning, så parameteren virker, før en side omskriver URL'en.
previewChampionJerseysEnabled();

// #7778: løbssiden v6 er OFF på preview (som i prod), men ?racePageV6=on viser
// den nye ramme; ?racePageV6=off slukker igen. Huskes i localStorage.
function previewRacePageV6Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("racePageV6");
    if (param === "on") localStorage.setItem("cz_mock_race_page_v6", "1");
    if (param === "off") localStorage.setItem("cz_mock_race_page_v6", "0");
    return localStorage.getItem("cz_mock_race_page_v6") === "1";
  } catch {
    return false;
  }
}
previewRacePageV6Enabled();

// #9119: Spejder v2 er ON på preview (som i prod siden 8/12); ?scoutV2=off slukker den,
// ?scoutV2=on tænder igen og viser kø-demoen (alle spejdere optaget). Huskes i localStorage
// (læses også af scoutingMock).
function previewScoutV2Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("scoutV2");
    if (param === "on") localStorage.setItem("cz_mock_scout_v2", "1");
    if (param === "off") localStorage.setItem("cz_mock_scout_v2", "0");
    return localStorage.getItem("cz_mock_scout_v2") !== "0";
  } catch {
    return true;
  }
}
previewScoutV2Enabled();

// #8049: den nye patch notes-side er OFF på preview (som i prod); ?patchNotesV2=on viser den.
function previewPatchNotesV2Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("patchNotesV2");
    if (param === "on") localStorage.setItem("cz_mock_patch_notes_v2", "1");
    if (param === "off") localStorage.setItem("cz_mock_patch_notes_v2", "0");
    return localStorage.getItem("cz_mock_patch_notes_v2") === "1";
  } catch {
    return false;
  }
}
previewPatchNotesV2Enabled();

// #7417: "Vælg hvornår" på taktiksiden er OFF på preview (som i prod); ?chooseWhen=on viser den.
function previewChooseWhen7417Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("chooseWhen");
    if (param === "on") localStorage.setItem("cz_mock_choose_when_7417", "1");
    if (param === "off") localStorage.setItem("cz_mock_choose_when_7417", "0");
    return localStorage.getItem("cz_mock_choose_when_7417") === "1";
  } catch {
    return false;
  }
}
previewChooseWhen7417Enabled();

// #8045: angrebets forløb i løbsfilmen er OFF på preview (som i prod); ?attackStory=on viser det.
function previewAttackStory8045Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("attackStory");
    if (param === "on") localStorage.setItem("cz_mock_attack_story_8045", "1");
    if (param === "off") localStorage.setItem("cz_mock_attack_story_8045", "0");
    return localStorage.getItem("cz_mock_attack_story_8045") === "1";
  } catch {
    return false;
  }
}
previewAttackStory8045Enabled();

// #6350: meldingen på gruppens eget tidspunkt er OFF på preview (som i prod); ?filmOwnTime=on viser det.
function previewFilmOwnTime6350Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("filmOwnTime");
    if (param === "on") localStorage.setItem("cz_mock_film_own_time_6350", "1");
    if (param === "off") localStorage.setItem("cz_mock_film_own_time_6350", "0");
    return localStorage.getItem("cz_mock_film_own_time_6350") === "1";
  } catch {
    return false;
  }
}
previewFilmOwnTime6350Enabled();

// #7741: Træn nu-bonussen er ON på preview (som i prod); ?trainNowBonus=off skjuler mærket og teksterne.
export function previewTrainNowBonusEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("trainNowBonus");
    if (param === "on") localStorage.setItem("cz_mock_train_now_bonus", "1");
    if (param === "off") localStorage.setItem("cz_mock_train_now_bonus", "0");
    return localStorage.getItem("cz_mock_train_now_bonus") !== "0";
  } catch {
    return false;
  }
}

// #8725: små labels i sentence case er OFF på preview (som i prod); ?sentenceCase=on viser dem, ?sentenceCase=off slukker.
function previewSentenceCaseEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("sentenceCase");
    if (param === "on") localStorage.setItem("cz_mock_sentence_case", "1");
    if (param === "off") localStorage.setItem("cz_mock_sentence_case", "0");
    return localStorage.getItem("cz_mock_sentence_case") === "1";
  } catch {
    return false;
  }
}

// #9465: telefonens navigation er off som i prod; ?phoneNav=1 taender den paa preview (huskes).
export function previewPhoneNavEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("phoneNav");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_phone_nav", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_phone_nav", "0");
    return localStorage.getItem("cz_mock_phone_nav") === "1";
  } catch {
    return false;
  }
}

// #7947 W1 v2: Program-ugen + Grupper-fanen er ON på preview (som i prod); ?trainingW1=0 slukker.
// Huskes i localStorage.
// #6923: ?playerIdeas=1 taender spillernes roadmap-idéer paa preview (huskes i localStorage).
export function previewPlayerIdeasEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("playerIdeas");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_player_ideas", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_player_ideas", "0");
    return localStorage.getItem("cz_mock_player_ideas") === "1";
  } catch {
    return false;
  }
}

// #9435: daglig afregning kl. 24 (afledt flag). OFF paa preview (som i prod indtil taendingen);
// ?midnight=1 viser kl. 24-teksterne og huskes i localStorage, ?midnight=0 slukker.
export function previewMidnightSettlementEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("midnight");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_midnight_9435", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_midnight_9435", "0");
    return localStorage.getItem("cz_mock_midnight_9435") === "1";
  } catch {
    return false;
  }
}

// #9074: rytterdatabasen og Trup paa den faelles TanStack-tabel. OFF paa preview (som i prod);
// ?tanstackTable=1 taender den og huskes i localStorage, ?tanstackTable=0 slukker.
// #8531: hjaelpen om aldring som i prod (on fra 26/12); ?gradualAging=0 viser de gamle tekster (huskes), ?gradualAging=1 taender igen.
function previewGradualAgingEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("gradualAging");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_gradual_aging_8531", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_gradual_aging_8531", "0");
    return localStorage.getItem("cz_mock_gradual_aging_8531") !== "0";
  } catch {
    return true;
  }
}
// #8875: hjaelp, regler og rundvisning som i prod (off); ?crossSeason=1 viser de nye tekster (huskes), ?crossSeason=0 slukker.
function previewCrossSeasonEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("crossSeason");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_cross_season_8875", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_cross_season_8875", "0");
    return localStorage.getItem("cz_mock_cross_season_8875") === "1";
  } catch {
    return false;
  }
}

// #6915: tastaturgenvejene er off som i prod; ?shortcuts=1 taender dem paa preview (huskes).
export function previewShortcutsEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("shortcuts");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_shortcuts", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_shortcuts", "0");
    return localStorage.getItem("cz_mock_shortcuts") === "1";
  } catch {
    return false;
  }
}

// #9447: sidetitler som menuen. Off som i prod; ?menuTitles=1 (huskes).
export function previewMenuTitlesEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("menuTitles");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_menu_titles", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_menu_titles", "0");
    return localStorage.getItem("cz_mock_menu_titles") === "1";
  } catch {
    return false;
  }
}

// #9447: de nye tomme sider er off som i prod; ?emptyStates=1 taender dem paa preview (huskes).
export function previewEmptyStatesEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("emptyStates");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_empty_states", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_empty_states", "0");
    return localStorage.getItem("cz_mock_empty_states") === "1";
  } catch {
    return false;
  }
}

export function previewTanstackTableEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("tanstackTable");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_tanstack_table", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_tanstack_table", "0");
    return localStorage.getItem("cz_mock_tanstack_table") === "1";
  } catch {
    return false;
  }
}

// #9514: samlede beskeder i Indbakken. OFF paa preview (som i prod); ?calmInbox=1 taender,
// ?calmInbox=0 slukker. Huskes i localStorage.
export function previewCalmInboxEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("calmInbox");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_calm_inbox", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_calm_inbox", "0");
    return localStorage.getItem("cz_mock_calm_inbox") === "1";
  } catch {
    return false;
  }
}

// #9514: saesonskiftets samlede beskeder. Samme moenster: ?seasonDigest=1 taender, ?seasonDigest=0 slukker.
export function previewSeasonDigestEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("seasonDigest");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_season_digest", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_season_digest", "0");
    return localStorage.getItem("cz_mock_season_digest") === "1";
  } catch {
    return false;
  }
}

// #9723: det nye Løbscenter. OFF paa preview (on i prod siden 27/12); ?raceCentreV2=1 taender, ?raceCentreV2=0 slukker.
export function previewRaceCentreV2Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("raceCentreV2");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_race_centre_v2", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_race_centre_v2", "0");
    return localStorage.getItem("cz_mock_race_centre_v2") === "1";
  } catch {
    return false;
  }
}

// #9329: hver tabels egen kontakt. Alle OFF paa preview (som i prod). ?newTables=rider_database
// (kommasepareret, eller "all") taender dem og huskes i localStorage; ?newTables=off slukker alle.
export function previewNewTables() {
  try {
    const param = new URLSearchParams(window.location.search).get("newTables");
    if (param !== null) localStorage.setItem("cz_mock_new_tables", param === "off" || param === "0" ? "" : param);
    const ids = (localStorage.getItem("cz_mock_new_tables") ?? "").split(",").filter(Boolean);
    return ids.includes("all") ? [...TABLE_FLAG_IDS] : TABLE_FLAG_IDS.filter((id) => ids.includes(id));
  } catch {
    return [];
  }
}

export function previewTrainingW1Enabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("trainingW1");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_training_w1", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_training_w1", "0");
    return localStorage.getItem("cz_mock_training_w1") !== "0";
  } catch {
    return false;
  }
}
previewSentenceCaseEnabled();
previewPhoneNavEnabled();
previewTrainingW1Enabled();
previewNewTables();

// #7778: visningsvalg på brugeren (GET/PUT /api/me/ui-prefs), i hukommelsen.
let uiPrefs = {};

const NEW_TABLE_KEYS = new Set(TABLE_FLAG_IDS.map((id) => tableFlagKey(id)));

function playerFlags() {
  return Object.fromEntries(PLAYER_VISIBLE_FLAG_KEYS.map((key) => {
    if (key === "race_page_v6") return [key, previewRacePageV6Enabled()];
    if (key === "scouting_v2_9119") return [key, previewScoutV2Enabled()];
    if (key === "patch_notes_v2_8049") return [key, previewPatchNotesV2Enabled()];
    if (key === "choose_when_7417") return [key, previewChooseWhen7417Enabled()];
    if (key === "helper_if_captain_dropped_5574" || key === "captain_bunch_sprint_9895") return [key, captainRulesPreviewActive()];
    if (key === "attack_story_8045") return [key, previewAttackStory8045Enabled()];
    if (key === "film_own_time_6350") return [key, previewFilmOwnTime6350Enabled()];
    // #8298: holdplanerne (Today's plan) foelger ?stagePlan=1 paa preview; i prod er kontakten taendt.
    if (key === "tactics_ready_7864" && stagePlanPreviewActive()) return [key, true];
    if (key === "training_catalog_v3") return [key, previewCatalogV3Enabled()];
    if (key === "training_train_now_bonus") return [key, previewTrainNowBonusEnabled()];
    if (key === "phone_nav_9465") return [key, previewPhoneNavEnabled()];
    if (key === "sentence_case_8725") return [key, previewSentenceCaseEnabled()];
    if (key === "training_w1_v2") return [key, previewTrainingW1Enabled()];
    if (key === "player_ideas_6923") return [key, previewPlayerIdeasEnabled()];
    if (key === "training_midnight_settlement") return [key, previewMidnightSettlementEnabled()];
    if (key === "season_digest_9514") return [key, previewSeasonDigestEnabled()];
    if (key === "calm_inbox_9514") return [key, previewCalmInboxEnabled()];
    if (key === "race_centre_v2_9723") return [key, previewRaceCentreV2Enabled()];
    if (key === "season_change_page_9785") return [key, previewSeasonChangeMode() !== null];
    if (key === "tanstack_table_9074") return [key, previewTanstackTableEnabled()];
    if (NEW_TABLE_KEYS.has(key)) return [key, previewNewTables().some((id) => tableFlagKey(id) === key)];
    if (key === "auctions_cross_season_8875") return [key, previewCrossSeasonEnabled()];
    if (key === "gradual_aging_8531") return [key, previewGradualAgingEnabled()];
    if (key === "breakaway_hold_6912") return [key, breakawayRulesPreviewActive()];
    if (key === "long_attack_7884") return [key, longAttackPreviewActive()];
    if (key === "keyboard_shortcuts_6915") return [key, previewShortcutsEnabled()];
    if (key === "titles_tabcounts_9447") return [key, previewMenuTitlesEnabled()];
    if (key === "empty_states_9447") return [key, previewEmptyStatesEnabled()];
    // #8540: XP-kontakten er on som i prod; ?xp=0 slukker den og XP-linjerne paa preview.
    if (key === "development_xp_model") return [key, previewXpLinesActive()];
    if (TRAINING_PROD_ON_KEYS.includes(key)) return [key, true];
    if (key === "champion_jerseys_7824") return [key, previewChampionJerseysEnabled()];
    if (key === "potential_estimate_display") return [key, previewPotentialEstimateEnabled()];
    const stage = flags.find((f) => f.key === key)?.stage;
    // #3564: binaere flag (PLAYER_VISIBLE_BINARY_FLAG_KEYS i backenden): beta = off.
    return [key, stage === "on" || (stage === "beta" && !BINARY_FLAG_KEYS.includes(key))];
  }));
}

export function betaAccessMockRoute(url, method, init) {
  if (/\/api\/me\/beta-access$/.test(url) && method === "GET") return json(playerState);

  if (/\/api\/feature-flags(\?.*)?$/.test(url) && method === "GET") return json({ flags: playerFlags() });

  if (/\/api\/me\/ui-prefs$/.test(url) && method === "GET") return json({ prefs: uiPrefs, available: true });
  if (/\/api\/me\/ui-prefs$/.test(url) && method === "PUT") {
    const prefs = readBody(init).prefs;
    const entries = prefs && typeof prefs === "object" ? Object.entries(prefs) : [];
    const invalid = entries.filter(([key, value]) => typeof value !== UI_PREF_SCHEMA[key]).map(([key]) => key);
    if (!entries.length || invalid.length) {
      return json({ error: `Invalid value for: ${invalid.join(", ")}`, errorCode: "ui_prefs_invalid_value" }, 400);
    }
    uiPrefs = { ...uiPrefs, ...prefs };
    return json({ ok: true, prefs: uiPrefs, available: true });
  }

  if (/\/api\/me\/beta-access\/request$/.test(url) && method === "POST") {
    playerState = {
      is_beta_tester: false,
      request_status: "pending",
      requested_at: new Date().toISOString(),
      state: "pending",
    };
    return json({ ok: true, ...playerState });
  }

  if (/\/api\/me\/beta-access\/withdraw$/.test(url) && method === "POST") {
    playerState = { is_beta_tester: false, request_status: "withdrawn", requested_at: null, state: "none" };
    return json({ ok: true, ...playerState });
  }

  if (/\/api\/admin\/beta-access$/.test(url) && method === "GET") {
    return json({ table_ready: true, pending: pendingRequests, members });
  }

  // Kontakten pr. bruger. Selve bruger-RÆKKEN kommer fra supabase-mocken i
  // mockHandlers.js og spejler IKKE dette kald, så mærket i tabellen skifter
  // ikke i preview. Ansøgnings-flowet nedenfor er det der kan klikkes igennem;
  // toggle-knappen svarer bare korrekt i stedet for at falde i den generiske
  // { ok: true } (CodeRabbit).
  if (/\/api\/admin\/users\/[^/]+\/beta$/.test(url) && method === "PATCH") {
    const wanted = readBody(init).is_beta_tester;
    if (typeof wanted !== "boolean") {
      return json({ error: "is_beta_tester must be true or false", errorCode: "beta_invalid_payload" }, 400);
    }
    return json({ success: true, is_beta_tester: wanted, username: "preview" });
  }

  const decide = url.match(/\/api\/admin\/beta-requests\/([^/]+)\/decide$/);
  if (decide && method === "POST") {
    pendingRequests = pendingRequests.filter(r => r.user_id !== decide[1]);
    return json({ ok: true, notified: true });
  }

  if (/\/api\/admin\/feature-flags$/.test(url) && method === "GET") {
    return json({ flags });
  }

  const flagPatch = url.match(/\/api\/admin\/feature-flags\/([^/?]+)$/);
  if (flagPatch && method === "PATCH") {
    const key = flagPatch[1];
    const stage = readBody(init).stage;
    if (!["off", "beta", "on"].includes(stage)) {
      return json({ error: "stage must be off, beta or on", errorCode: "flag_invalid_stage" }, 400);
    }
    flags = flags.map(f => (f.key === key ? { ...f, stage, raw_value: stage, unknown_value: false } : f));
    return json({ ok: true, key, stage });
  }

  return null;
}

/** Kun til screenshots: sæt spillerens tilstand direkte fra konsollen. */
export function setPreviewBetaState(next) {
  playerState = { ...playerState, ...next };
}
