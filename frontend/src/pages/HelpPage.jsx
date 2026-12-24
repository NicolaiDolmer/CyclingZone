import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { useDocumentHead } from "../hooks/useDocumentHead.js";
import { documentLang } from "../i18n/languages.js";
import { buildHelpNumbers, interpolateHelp } from "../lib/helpNumbers.js";
import { fetchPlayerFeatureFlags } from "../lib/playerFeatureFlags.js";
import { HELP_PRO_BLOCKS, HELP_PRO_FAQS, withoutProMentions } from "../lib/pro/hiddenInPlayApp.ts"; // #6584
import { isPlayApp } from "../pwa/playApp.ts"; // #6584
import { isHelpBlockFlagVisible, isHelpBlockVisible, isHelpFaqVisible, isHelpSectionVisible, visibleFaqId } from "./helpFlagGates.js";
import {
  PageHeader,
  Card,
  Section,
  SectionHeader,
  Input,
  EmptyState,
  Tabs,
  TabList,
  Tab,
  PageLoader,
  ChevronRightIcon,
} from "../components/ui";
import {
  InfoIcon,
  RocketIcon,
  ClipboardIcon,
  LightningIcon,
  ExchangeIcon,
  BriefcaseIcon,
  UserIcon,
  DiscordIcon,
  TrophyIcon,
  StarIcon,
  ClockIcon,
  FlagIcon,
  PodiumIcon,
  TeamIcon,
  BikeIcon,
  StopwatchIcon,
  BookOpenIcon,
  BellIcon,
  JerseyIcon,
  ChevronDownIcon,
  SettingsIcon,
  SearchIcon,
  GavelIcon,
  CobblesIcon,
  GlobeIcon,
  MessageIcon,
} from "../components/ui/icons/index.jsx";

// #4948 · Flag-gatede sektioner (mandate, raceDay), blokke (dailytraining:
// runDayNow/trainToday, raceDays/raceDaysPerRaceDay, formFatigue/
// formFatiguePerRaceDay) og FAQ'er (#4849) er defineret ét sted, i
// ./helpFlagGates.js, og foelger ét kald til GET /api/feature-flags (se
// useEffect i HelpPage nedenfor). Et flag-flip kraever ingen kodeaendring her.

const SECTION_DEFS = [
  {
    key: "start",
    Icon: RocketIcon,
    blocks: [
      { id: "intro", kind: "text" },
      { id: "firstSteps", kind: "steps" },
      // D-047/#5102: mobile T2-tables (squad, rankings, rider database, ...)
      // show name + 3 chip-selectable stat columns instead of horizontal
      // scroll; "Full table" opens all columns with the name column locked.
      { id: "mobileTables", kind: "text" },
      // #6915: kun for spillere med tastaturgenvejene taendt (beta foerst, ejer 18/12).
      { id: "keyboardShortcuts", kind: "text", flag: "keyboard_shortcuts_6915" },
    ],
  },
  {
    key: "board",
    Icon: ClipboardIcon,
    blocks: [
      { id: "whatBoard", kind: "text" },
      { id: "afterBreak", kind: "text" },
      { id: "season1Baseline", kind: "text" },
      // #5483 · national kerne-taerskel forklaret lige efter den foerste
      // omtale (season1Baseline), foer selve plan-onboardingen.
      { id: "nationalCoreRule", kind: "text" },
      { id: "strategicDashboard", kind: "text" },
      { id: "namedMembers", kind: "text" },
      { id: "clubDna", kind: "text" },
      { id: "consequenceTiers", kind: "rows" },
      { id: "midSeasonCheck", kind: "text" },
    ],
  },
  // #4855 · Mandatet (#3514 fase 2). Sektionen SUPPLERER board-sektionen
  // ovenfor, den erstatter den ikke: indtil board_mandate_model_enabled er
  // flippet (#4859) er det board-sektionen der beskriver den model spilleren
  // faktisk moeder. Derfor er netop denne sektion flag-gated (HELP_SECTION_FLAGS
  // i ./helpFlagGates.js) - copy'en ligger klar i help.json en+da fra i dag,
  // men vises foerst naar mandat-modellen er taendt for viewer'en.
  {
    key: "mandate",
    Icon: GavelIcon,
    blocks: [
      { id: "whatMandate", kind: "text" },
      { id: "confidence", kind: "text" },
      { id: "annualMeeting", kind: "textSteps" },
      { id: "bonusOffers", kind: "text" },
      { id: "clubDnaAndBoard", kind: "text" },
      { id: "visionMilestones", kind: "text" }, // #5820
    ],
  },
  {
    key: "auctions",
    Icon: LightningIcon,
    blocks: [
      { id: "whatAuctions", kind: "text" },
      { id: "howToStart", kind: "steps" },
      { id: "bidding", kind: "text" },
      { id: "valuation", kind: "text" },
      { id: "autoBidCap", kind: "text" },
      { id: "tieRule", kind: "text" },
      { id: "anonymityAndReveal", kind: "text" },
      { id: "whenExpires", kind: "text" },
      { id: "whenExpiresCrossSeason", kind: "text" }, // #8875 (HELP_BLOCK_FLAGS)
      { id: "flashAuction", kind: "text" },
      { id: "tenMinExtend", kind: "text" },
      { id: "squadAndAuctions", kind: "text" },
      { id: "availableBalance", kind: "text" }, // #8357
    ],
  },
  {
    key: "transfers",
    Icon: ExchangeIcon,
    blocks: [
      { id: "whatTransfers", kind: "text" },
      // #5257: den globale handelsliste. Wired ind SAMTIDIG med copy'en —
      // #4066 viste hvad der sker ellers (oversat hjælpetekst der aldrig kunne
      // nås fra siden).
      { id: "allTrades", kind: "text" },
      { id: "sellOnTransferList", kind: "text" },
      { id: "autoAcceptPrice", kind: "text", flag: "auto_accept_enabled" }, // #2176
      // #4066: wired in — the copy already lived in help.json (translated,
      // en+da) but was never listed here, so the Market tab's bulk price
      // edit had no reachable documentation.
      { id: "bulkEditPrices", kind: "text" },
      { id: "valueDeviation", kind: "text" },
      { id: "sendOffer", kind: "steps" },
      { id: "proposeSwap", kind: "steps" },
      { id: "receiveAndReply", kind: "text" },
      { id: "finalConfirmation", kind: "text" },
      { id: "midRaceTransfers", kind: "text" },
      { id: "midRaceTransfersEscrow", kind: "text" }, // #6181: tvillingen, se HELP_BLOCK_FLAGS
      { id: "negotiation", kind: "text" },
      { id: "privacy", kind: "text" },
      { id: "archiveCompleted", kind: "text" },
    ],
  },
  {
    key: "contracts",
    Icon: BriefcaseIcon,
    blocks: [
      { id: "whatContract", kind: "text" },
      { id: "frozenSalary", kind: "text" },
      { id: "contractOnTrade", kind: "text" },
      { id: "contractOnTradeCrossSeason", kind: "text" }, // #8875
      { id: "extendContract", kind: "text" },
      { id: "freeAgents", kind: "text" },
      { id: "contractWarnings", kind: "text" },
      { id: "seasonChangeReminder", kind: "text" },
    ],
  },
  {
    key: "managers",
    Icon: UserIcon,
    blocks: [
      { id: "profile", kind: "text" },
      { id: "namesAndInit", kind: "text" },
      { id: "accountSettings", kind: "text" },
      { id: "theme", kind: "text" },
      { id: "forgotPassword", kind: "text" },
      { id: "inbox", kind: "text" },
      { id: "onlineStatus", kind: "text" },
      { id: "managersOnline", kind: "text" },
      { id: "headToHead", kind: "text" },
      { id: "contactSupport", kind: "text" },
    ],
  },
  // #4818/#5011/#5013/#4819 · Forummet (Roadmap-kategori, @-tags, kategori-
  // abonnement, billeder). Placeret lige efter managers, som den udvider med
  // et andet socialt rum end DM'erne rette efter.
  {
    key: "forum",
    Icon: GlobeIcon,
    blocks: [
      { id: "roadmap", kind: "text" },
      // #6923: vises foerst naar player_ideas_6923 er taendt for viewer'en (HELP_BLOCK_FLAGS.forum).
      { id: "playerIdeas", kind: "text" },
      { id: "mentions", kind: "text" },
      { id: "following", kind: "text" },
      { id: "pictures", kind: "text" },
      { id: "survey", kind: "text" },
    ],
  },
  // #3200 · Beskeder mellem managere. Egen sektion, ikke en del af "managers",
  // fordi indholdet (start, blokér, anmeld, opbevaring, rate limit) er en
  // selvstaendig flade, ikke en indstilling paa profilen.
  {
    key: "messages",
    Icon: MessageIcon,
    blocks: [
      { id: "starting", kind: "text" },
      { id: "whereTheyLive", kind: "text" },
      { id: "block", kind: "text" },
      { id: "report", kind: "text" },
      { id: "retention", kind: "text" },
      { id: "rateLimit", kind: "text" },
    ],
  },
  {
    key: "discord",
    Icon: DiscordIcon,
    blocks: [
      { id: "whyDms", kind: "text" },
      { id: "howToGetDms", kind: "steps" },
      { id: "optOut", kind: "text" },
      { id: "whenDmsSent", kind: "rows" },
    ],
  },
  {
    key: "achievements",
    Icon: TrophyIcon,
    blocks: [
      { id: "whatAchievements", kind: "text" },
      { id: "categories", kind: "rows" },
      // #2917: sæson-achievements afgøres først ved sæsonskiftet — det er den
      // eneste kategori der ikke reagerer med det samme.
      { id: "seasonAchievements", kind: "text" },
      { id: "secretAchievements", kind: "text" },
      { id: "notifications", kind: "text" },
      // #3398 (Maiden Win Engine): career-firsts er detekteret objektivt fra
      // resultater (ikke en achievement-kategori i sig selv), men hører
      // naturligt sammen med resten af "hvad fejrer spillet"-siden.
      { id: "careerFirsts", kind: "text" },
    ],
  },
  {
    key: "watchlist",
    Icon: StarIcon,
    blocks: [
      { id: "whatWatchlist", kind: "text" },
      { id: "howToAdd", kind: "steps" },
      { id: "saleNotification", kind: "text" },
      // #4066: wired in — copy already lived in help.json but was never
      // listed here.
      { id: "departureNotification", kind: "text" },
      { id: "watchlistCounter", kind: "text" },
      { id: "features", kind: "text" },
    ],
  },
  {
    key: "activity",
    Icon: ClockIcon,
    blocks: [
      { id: "whatActivity", kind: "text" },
      { id: "tabs", kind: "steps" },
      { id: "deepLinks", kind: "text" },
    ],
  },
  {
    key: "season",
    Icon: FlagIcon,
    blocks: [
      { id: "seasonFlow", kind: "steps" },
      { id: "seasonFlowCrossSeason", kind: "steps" }, // #8875
      // #4124: sæsonskiftets konsekvenser pr. rytter — kort version på
      // Season-visningen (SeasonChangeoverNote), fuld forklaring her.
      { id: "seasonChangeover", kind: "steps" },
      { id: "racesAndResults", kind: "text" },
      // #3858: Race Centre-siden (v7.140) — dagens løb samlet ét sted.
      { id: "raceCentre", kind: "text" },
      // #4066: wired in — the two dashboard post-race cards (result summary
      // + Hero & Agony) already had translated copy but no reachable docs.
      { id: "latestTeamResult", kind: "text" },
      { id: "heroAgonyCard", kind: "text" },
      // #2756: stage-ending-typerne (Summit/Downhill/Breakaway/…) var uforklarede i
      // kalender-/løbsvisningen — Discord-feedback, thelamba 20/7 ("There's 'summit'
      // and 'downhill', clear as day, but 'breakaway'?"). Tooltips på badget'et
      // forklarer den enkelte type; denne tabel samler alle på ét sted.
      { id: "stageEndings", kind: "textRows" },
      // #4066: wired in — route/stage profile explainer and the race detail
      // page (route, terrain DNA, lineup) belong right before the Final
      // Kilometre replay, which is the last piece of "what you see on a
      // race's page".
      { id: "stageProfile", kind: "text" },
      // #6857/#6930: løbstype og signatur vises KUN her (ejer 18/10, designspørgsmål 9),
      // ingen mærke på løbsside eller kalender. Typerne først, derefter løb for løb.
      { id: "raceIdentity", kind: "textRows" },
      { id: "raceIdentityRaces", kind: "textRows" },
      { id: "raceDetail", kind: "text" },
      { id: "finalKilometre", kind: "text" },
      // #4066: wired in — Squad distribution board (moving riders between
      // overlapping races) belongs with the rest of race-day team setup.
      { id: "teamSelection", kind: "text" },
      { id: "prizeMoney", kind: "text" },
      { id: "divisionBonus", kind: "textRows" },
      { id: "raceLibrary", kind: "text" },
      { id: "promotionRelegation", kind: "text" },
      { id: "whenSeasonEnds", kind: "text" },
      // #4066: wired in — the /seasons documentary section already had
      // translated copy but no reachable docs.
      { id: "seasonDocumentary", kind: "text" },
      { id: "adminRecomputeStandings", kind: "text" },
      { id: "adminBetaReset", kind: "text" },
    ],
  },
  {
    key: "prizes",
    Icon: PodiumIcon,
    blocks: [
      { id: "formula", kind: "text" },
      { id: "examples", kind: "rows" },
      { id: "payout", kind: "text" },
      { id: "fullTable", kind: "textCta" },
    ],
  },
  {
    key: "divisions",
    Icon: TeamIcon,
    blocks: [
      { id: "overview", kind: "text" },
      { id: "sizePerDivision", kind: "rows" },
      { id: "promotionRelegation", kind: "text" },
    ],
  },
  {
    key: "globalRank",
    Icon: PodiumIcon,
    blocks: [
      { id: "whatIsIt", kind: "text" },
      { id: "howScored", kind: "text" },
      { id: "decay", kind: "text" },
      { id: "newManagers", kind: "text" },
      { id: "inactive", kind: "text" },
      { id: "movement", kind: "text" },
    ],
  },
  {
    key: "riders",
    Icon: BikeIcon,
    blocks: [
      { id: "rankingWins", kind: "text" },
      { id: "valueAndPrice", kind: "text" },
      { id: "salary", kind: "text" },
      { id: "salaryCrossSeason", kind: "text" }, // #8875
      { id: "reputation", kind: "text" },
      { id: "abilitiesExplained", kind: "rows" },
      { id: "riderType", kind: "text" },
      { id: "riderTypeXp", kind: "text" }, // #6110 XP (HELP_BLOCK_FLAGS.riders)
      { id: "typeOverview", kind: "textRows", stackOnPhone: true }, // #8965
      { id: "development", kind: "text" },
      // #6499: den nye aldring er eneste regel (ugatet); AI/frie ryttere følger
      // stadig development_v2_aging_enabled (HELP_BLOCK_FLAGS.riders).
      { id: "agingV2", kind: "text" },
      { id: "agingV2Xp", kind: "text" }, // #6110 kandidat B (HELP_BLOCK_FLAGS.riders)
      { id: "agingV2XpGradual", kind: "text" }, // #8531 (HELP_BLOCK_FLAGS.riders)
      { id: "aiRidersV2", kind: "text" },
      { id: "potentialBestRole", kind: "text" },
      { id: "potentialBestRoleEstimate", kind: "text" }, // #6110 tal + ord (HELP_BLOCK_FLAGS.riders)
      { id: "trainingFocus", kind: "text" },
      { id: "trainingFocusXp", kind: "text" }, // #8476 XP (HELP_BLOCK_FLAGS.riders)
      { id: "scouting", kind: "text" },
      { id: "scoutingEstimate", kind: "text" }, // #6110 tal + ord (HELP_BLOCK_FLAGS.riders)
      { id: "talentMarks", kind: "text", flag: "talent_marks_7879" }, // #7879
      { id: "u25u23", kind: "text" },
      { id: "savedFilters", kind: "text" }, // #9116 Pro, kontogemte filtre
      { id: "championJerseys", kind: "text", flag: "champion_jerseys_7824" }, // #7824
    ],
  },
  {
    key: "dailytraining",
    Icon: StopwatchIcon,
    blocks: [
      { id: "whatDailyTraining", kind: "text" },
      { id: "programs", kind: "steps" },
      // #4066: wired in — the four intensity levels and the per-session
      // ability mapping already had translated copy but no reachable docs;
      // they belong right after "Setting programs" since they explain the
      // two choices a program is made of.
      { id: "dayTypes", kind: "text" },
      { id: "dayTypesXp", kind: "text" }, // #6110 XP: hver *Xp er on-tvilling til blokken lige foer (HELP_BLOCK_FLAGS)
      { id: "focusAbilities", kind: "text" },
      { id: "focusAbilitiesXp", kind: "text" },
      { id: "trainToday", kind: "text" },
      // #4847: den samlede daglige kørsel når dagens sidste løb er lukket, og den
      // frivillige knap uden bonus. Står EFTER trainToday, fordi den erstatter den
      // ved sæson 4-skiftet — rækkefølgen læses som "sådan er det nu, sådan bliver det".
      { id: "runDayNow", kind: "text" },
      { id: "runDayNowMidnight", kind: "text" }, // #9435: kl. 24-tvillingen (HELP_BLOCK_FLAGS)
      // #7737: Traen nu-tvillingerne (HELP_BLOCK_FLAGS); begge kun i loebsdags-modellen, som runDayNow.
      { id: "trainNowBeta", kind: "text", flag: "training_tick_per_race_day" },
      { id: "trainNowBetaMidnight", kind: "text", flag: "training_tick_per_race_day" },
      { id: "trainNowInstant", kind: "text", flag: "training_tick_per_race_day" },
      { id: "trainNowInstantMidnight", kind: "text", flag: "training_tick_per_race_day" },
      { id: "trainNowRaceOrder", kind: "text", flag: "training_tick_per_race_day" },
      // #7741: bonussen foer eget tryk; kun naar Traen nu virker (flag her) OG bonus-kontakten er on (HELP_BLOCK_FLAGS).
      { id: "trainNowBonus", kind: "text", flag: "training_train_now_instant" },
      { id: "trainNowBonusXp", kind: "text", flag: "training_train_now_instant" },
      // #4164: a race replaces the day's session rather than adding to it, and
      // it settles once per day no matter how many stages were ridden. Asked in
      // #dansk-snak 24/8 and unanswerable from the page as it stood.
      { id: "raceDays", kind: "text" },
      // #4849: raceDays' tvilling for loebsdags-modellen (loeb ELLER traening,
      // etapeloebet binder inkl. hviledage). Kun én af de to vises ad gangen.
      { id: "raceDaysPerRaceDay", kind: "text" },
      { id: "raceDaysPerRaceDayXp", kind: "text" },
      // #4066: wired in — what trains a rider with no focus set follows the
      // "Train today" action it applies to.
      { id: "smartDefault", kind: "text" },
      // #4522: the assistant-suggestions review panel documents itself right
      // after the smart default it builds on.
      { id: "assistantSuggestions", kind: "text" },
      { id: "formFatigue", kind: "text" },
      // #4849: formFatigue' tvilling (restitution pr. loebsdag, samlet koersel
      // tidligst kl. 20 i stedet for kl. 22). Kun én af de to vises ad gangen.
      { id: "formFatiguePerRaceDay", kind: "text" },
      { id: "formFatiguePerRaceDayMidnight", kind: "text" }, // #9435
      // #7536: traening paa frie loebsdage paa en dato med loeb vejer et helt
      // traeningsdoegn. Vises foerst naar motorens kontakt er taendt.
      { id: "raceDateTrainingDay", kind: "text", flag: "condition_v2_race_date_training_day" },
      // #4854/#5620: spillerens egen traethedsgraense, kun naar flaget er taendt for viewereren.
      { id: "fatigueLimit", kind: "text", flag: "training_fatigue_rules" },
      // #7801: fatigueLimit' tvilling (reglen vurderes paa traethed lige nu). Kun én af de to
      // vises ad gangen (HELP_BLOCK_FLAGS), og begge kraever spillerens traethedsgraense.
      { id: "fatigueLimitNow", kind: "text", flag: "training_fatigue_rules" },
      // #7801: traethed lige nu (flader + assistentens udtagelse). Vises foerst naar kontakten er taendt.
      { id: "fatigueNow", kind: "text", flag: "fatigue_now_7801" },
      // #6000: traeningsgrupper, kun naar flaget er taendt for viewereren.
      { id: "trainingGroups", kind: "text", flag: "training_groups" },
      // #7947: tvillingen til den nye traeningsside (Grupper-fane + Plan for), HELP_BLOCK_FLAGS.
      { id: "trainingGroupsV2", kind: "text", flag: "training_groups" },
      // #5319: traeningskatalog v3, kun naar flaget er taendt for viewereren.
      { id: "catalogV3", kind: "text", flag: "training_catalog_v3" },
      { id: "injuryRisk", kind: "text" },
      { id: "progressBars", kind: "text" },
      { id: "progressBarsXp", kind: "text" },
      // #4851: the training score is the other half of "how much did today move" —
      // the bars show what the rider got, the score shows how good the session was.
      // #5274: gated direkte via SECTION_DEFS' `flag`-egenskab (ikke
      // HELP_BLOCK_FLAGS — ingen off-tvilling), saa blokken foerst er synlig
      // naar training_score_visible er beta (viewer i beta-gruppen) eller on.
      { id: "trainingScore", kind: "text", flag: "training_score_visible" },
      { id: "maxOnePerDay", kind: "text", flag: "ability_cap_per_date_enabled" },
      { id: "maxOnePerDayXp", kind: "text" }, // #6110: XP-modellens egen datogrænse, ingen ekstra kontakt
      { id: "todaysDecision", kind: "text", flag: "training_decision_card" },
      { id: "longTermGrowth", kind: "text" },
      { id: "longTermGrowthCurveB", kind: "text" },
      { id: "developmentXp", kind: "text" }, // #6110: nyt afsnit, kun med XP on
      { id: "longTermGrowthXp", kind: "text" },
      // #4066: wired in — the type-gating percentages and the "why did my
      // ability stop rising" FAQ both elaborate on longTermGrowth directly
      // above.
      // #3564 kurve B: hver *CurveB er on-tvilling til blokken lige foer (HELP_BLOCK_FLAGS.dailytraining).
      { id: "typeGating", kind: "text" },
      { id: "typeGatingCurveB", kind: "text" },
      { id: "typeGatingXp", kind: "text" },
      { id: "ceilingReached", kind: "text" },
      { id: "ceilingReachedCurveB", kind: "text" },
      { id: "ceilingReachedXp", kind: "text" },
      { id: "ceilingReachedXpGradual", kind: "text" }, // #8531
      { id: "readingReport", kind: "text" },
      // #7627: hvor fremgangen kom fra (traening/loeb pr. evne, TrainingReport raceSource).
      { id: "raceSource", kind: "text" },
      // #3721: wired in — the copy already lived in help.json (translated,
      // en+da) but was never listed here, so the "Weekly rhythm" panel and its
      // per-rider override had no reachable documentation. The Training page's
      // "How training works" link (?section=dailytraining) is the first thing
      // that actually surfaces it.
      { id: "weeklyRhythm", kind: "text" },
      { id: "weeklyRhythmMidnight", kind: "text" }, // #9435
      { id: "individualWeeklyPlan", kind: "text" },
      { id: "trainingHistory", kind: "text" },
    ],
  },
  {
    key: "academy",
    Icon: BookOpenIcon,
    blocks: [
      { id: "pageOverview", kind: "text" }, // #8549 (altid synlig siden #9235)
      { id: "whatAcademy", kind: "text" },
      { id: "intakeCohort", kind: "text" },
      // #6666: optag 2.0 (faciliteten, profilen, prognose gennem træning) vises
      // først når academy_intake_pull_enabled er tændt.
      { id: "intakeProfile", kind: "text", flag: "academy_intake_pull_enabled" },
      { id: "prognosisTraining", kind: "text", flag: "academy_intake_pull_enabled" },
      { id: "prognosisTrainingEstimate", kind: "text" }, // #6110 tal + ord (HELP_BLOCK_FLAGS.academy)
      { id: "signingProspects", kind: "steps" },
      { id: "academySize", kind: "text" },
      { id: "dailyTrainingBoost", kind: "text" },
      { id: "dailyTrainingBoostCurveB", kind: "text" }, // #3564 kurve B (HELP_BLOCK_FLAGS.academy)
      { id: "dailyTrainingBoostXp", kind: "text" }, // #6110 XP (HELP_BLOCK_FLAGS.academy)
      { id: "youthAuctions", kind: "text" },
      { id: "upkeepCost", kind: "text" },
      { id: "graduation", kind: "text" },
      // #4066: wired in — promoting/demoting between academy and senior
      // squad outside graduation already had translated copy but no
      // reachable docs.
      { id: "promoteDemote", kind: "text" },
    ],
  },
  // #5519 · U23 team og Junior team faar egne sider (Clubhouse-navigationen,
  // ved siden af My Team), bag youth_squad_pages (HELP_SECTION_FLAGS i
  // ./helpFlagGates.js). Sektionen supplerer academy-sektionen ovenfor, den
  // erstatter den ikke: optag, automatisk oprykning og trup-flyt er stadig beskrevet
  // der og aendrer sig ikke. Denne sektion forklarer kun det nye: at trupperne
  // har faaet egne sider, og at ungdomsloeb koerer fra S4.
  {
    key: "youthSquads",
    Icon: TeamIcon,
    blocks: [
      { id: "whatAreTheseSquads", kind: "text" },
      { id: "staysUntilYouMoveHim", kind: "text" },
      { id: "upwardAlwaysAllowed", kind: "text" },
      { id: "graduationDayAt23", kind: "text" },
      { id: "youthRacesFromS4", kind: "text" },
      { id: "trainOnly", kind: "text" },
      { id: "startFloor", kind: "text" },
      { id: "noUpkeepAtSeasonChange", kind: "text" },
    ],
  },
  {
    key: "facilities",
    Icon: SettingsIcon,
    blocks: [
      { id: "whatFacilities", kind: "text" },
      { id: "tracks", kind: "rows" },
      { id: "liveTracksStatus", kind: "text" },
      { id: "staffSynergy", kind: "text" },
      { id: "hireChiefScout", kind: "text" },
      { id: "hireChiefScoutEstimate", kind: "text" }, // #6110 tal + ord (HELP_BLOCK_FLAGS.facilities)
      { id: "coachingGroups", kind: "text" },
      { id: "costs", kind: "text" },
      { id: "staffOverview", kind: "text" },
      { id: "teamPublicProfile", kind: "text" },
    ],
  },
  {
    key: "activityfeed",
    Icon: BellIcon,
    blocks: [
      { id: "whatActivityFeed", kind: "text" },
      { id: "whatShown", kind: "rows" },
      { id: "transferRumors", kind: "text" },
    ],
  },
  {
    key: "raceSelection",
    Icon: JerseyIcon,
    blocks: [
      { id: "what", kind: "text" },
      { id: "seasonOverview", kind: "text" },
      { id: "planningPage", kind: "text", flag: "planning_workbench" }, // #8419 den samlede planlaegningsside
      // #4162: a stage race finishing in fewer dates than it has stages reads
      // like a broken calendar unless the two axes are explained once.
      { id: "stagesPerDay", kind: "text" },
      { id: "suitability", kind: "text" },
      { id: "roles", kind: "text" },
      // #4066: wired in — the per-stage tactics board already had
      // translated copy but no reachable docs; it belongs right after
      // roles, since it's the stage-race-specific extension of them.
      { id: "stageTactics", kind: "text" },
      // #7003: de spaerrede ordre-kombinationer (oppositeOrders.js) og planens regel.
      { id: "oppositeOrders", kind: "text" },
      // #6746: ét sandt afsnit om indsatstrinnene (fem trin; kontakten fjernet, #6641).
      { id: "effortSteps", kind: "text" },
      // #7864: holdplaner og prisord; vises foerst med samme kontakt som holdplanerne selv.
      { id: "teamPlans", kind: "text", flag: "tactics_ready_7864" },
      // #7638: hvilken opgave faar hvilket prisord (EFFORT_COST_WORD + undtagelsen udbrud).
      { id: "taskPrices", kind: "text", flag: "tactics_ready_7864" },
      { id: "jerseyHunt", kind: "text", flag: "jersey_hunt_7855" }, // #7855: troejejagten i etapeplanen
      { id: "strategy", kind: "text" },
      { id: "breakaway", kind: "text" },
      { id: "ordersGc", kind: "text" }, // #6067: orders_gc_v1
      { id: "fatigue", kind: "text" },
      // #4201: hvornaar assistenten selv udfylder — tilstanden er runtime-styret,
      // saa teksten beskriver reglerne uden at love én bestemt indstilling.
      { id: "assistantFill", kind: "text" },
      // #4066: wired in — read-only scouting of other divisions' start
      // lists already had translated copy but no reachable docs.
      { id: "scouting", kind: "text" },
      // #7859: spoiler-skjoldet; vises foerst for dem kontakten er taendt for.
      { id: "spoilerShield", kind: "text", flag: "spoiler_shield_7859" },
    ],
  },
  // #4910 · Race engine v4 + løbsdagens intention (#4632). Copy'en ligger klar
  // i help.json en+da fra i dag, men sektionen er flag-gated på race_engine_v4
  // (HELP_SECTION_FLAGS i ./helpFlagGates.js, #4948) og vises automatisk ved
  // v4-flippet (RACE_ENGINE_RULES.md §9). Placeret lige efter raceSelection, som den
  // udvider: samme emne (roller, taktik, uheld), næste lag ovenpå.
  {
    key: "raceDay",
    Icon: CobblesIcon,
    blocks: [
      { id: "roleAndIntention", kind: "text" },
      { id: "crashesAndIncidents", kind: "text" },
      { id: "timeLimitAndGrupetto", kind: "text" },
      { id: "teamwork", kind: "text" },
      { id: "teamworkAllOut", kind: "text" }, // #6746: "alt ud"-holdspil (altid synligt, #6641)
      { id: "luxuryHelper", kind: "text" }, // #5982: luksushjaelperen (genvej til etapeplanen)
      { id: "weatherAndCobbles", kind: "text" },
    ],
  },
];

const FAQ_KEYS = [
  "balanceVisibility",
  "ridersOffline",
  // #5439: naeste noegle i FAQ-sektionen efter ridersOffline (ejerens eget
  // udkast-placeringskrav i issuet).
  "appUpdatesFaq",
  "passwordReset",
  "riderTransferTiming",
  "cancelParkedTransfer",
  "aiDirectOffers",
  "auctionExpiry",
  "flashAuction",
  "minBidAmount",
  "bidVisibility",
  "secretAchievementsFaq",
  "onlineStatusFaq",
  "watchlistCounterFaq",
  "scoutVisibilityFaq",
  "scoutNetworkOwnRidersFaq",
  "scoutNetworkOwnRidersEstimateFaq",
  "scoutChangeRecalcFaq",
  "scoutChangeEstimateFaq",
  "typeRatingScaleFaq",
  "scoutedBandGuaranteeFaq",
  "scoutedEstimateGuaranteeFaq",
  "scoutHistoryFaq",
  "watchlistSaleNotificationFaq",
  "riderSalaryView",
  "riderDevelopment",
  "academyIntakeScoutingFaq",
  "academyAgeFocusFaq",
  "academyLedgerFaq", // #8549 (altid synlig siden #9235)
  "weekBlocksLockFaq", // #8549 (HELP_FAQ_FLAGS)
  "academyIntakeExpiryFaq",
  "academySigningMidRaceFaq",
  "howToWinRace",
  "howToWinRacePerStage", // #9357 (HELP_FAQ_FLAGS)
  "whyReportFaq",
  "riderAbilities",
  "riderRating",
  "developmentProjectionFaq",
  "developmentProjectionEstimateFaq",
  "potentialDate8810Faq", // #8810 (altid synlig)
  "trainingFocusFaq",
  "trainingFocusXpFaq", // #6110 XP (HELP_FAQ_FLAGS)
  "restForDevelopedFaq",
  "restForDevelopedXpFaq", // #6110 XP (HELP_FAQ_FLAGS)
  "restForDevelopedXpGradualFaq", // #8531 (HELP_FAQ_FLAGS)
  // #4261: løb-som-træning-FAQ — svar på fem konkrete spørgsmål fra Discord om
  // hvordan løbsdage og daglig træning spiller sammen i sæson 3 (dev-flag off).
  "raceDayIntensityFaq",
  // #4849: on-tvilling til svaret ovenfor (loebsdags-modellen). HELP_FAQ_FLAGS i
  // ./helpFlagGates.js viser kun én af de to ad gangen. Samme for akademi-svaret.
  "raceDayIntensityPerRaceDayFaq",
  "raceDayProfileMatchFaq",
  "raceDayAcademyFaq",
  "raceDayAcademyPerRaceDayFaq",
  "raceDayAcademyPerRaceDayXpFaq", // #6110 XP (HELP_FAQ_FLAGS)
  // #4849: tre nye loebsdags-FAQ'er, kun synlige naar loebsdags-modellen er
  // taendt (lavere divisioner, flere etaper samme dag #4164, hviledag i etapeloeb).
  "lowerDivisionTrainingFaq",
  "multipleStagesTrainingFaq",
  "stageRaceRestDayFaq",
  "flatCobblesHardTrainingFaq",
  "fatigueInjuryThresholdFaq",
  "seasonPlanner",
  "seasonPlannerNewPlanning", // #8419 (HELP_FAQ_FLAGS)
  // #4212/#4271: kort overbliks-svar FØR de tre detalje-svar nedenfor (hvad,
  // hvornår, pris i én kort tekst — detaljerne bor stadig i de tre der følger).
  "peakWhatItDoes",
  "peakTraining",
  // #3086: konsekvensen af en peak (spænd + payback) var indtil nu usynlig for
  // spilleren — den stod hverken i UI'et eller i hjælpen, selvom motoren har
  // regnet med den siden 13/7.
  "peakValue",
  "peakPayback",
  "peakPaybackNewPlanning", // #8419 (HELP_FAQ_FLAGS)
  "raceSignupFaq",
  "raceSignupFaqNewPlanning", // #8419 (HELP_FAQ_FLAGS)
  "raceClassificationsFaq",
  "raceJerseysFaq",
  "raceRouteRealismFaq",
  "dayFormFaq",
  "dayWordsFaq",
  "attackStoryFaq", // #8045
  "whyButtonFaq", // #7717
  "crashesFaq",
  "newPlayerEconomyFaq",
  "newPlayerEconomyFaqCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  "seasonChangeMoneyFaq",
  "seasonChangeMoneyFaqCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  // #4385: upkeep pr. seniorløbsdag (rejse og personale) fra sæson 4.
  "upkeepPerRaceDayFaq",
  "salaryShortfall",
  "salaryShortfallCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  "debtCeiling",
  "debtCeilingCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  "prizeMoneyFaq",
  "divisionBonusFaq",
  "sponsorPayoutTiming",
  "sponsorNegotiation",
  "sponsorMidSeasonOnboarding",
  "sponsorRaceDayUnit",
  "sponsorBoardModifierScope",
  "sponsorAmountVariesByClub",
  "seasonFinanceReport",
  "forecastCalculation",
  "forecastCalculationCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  "standingsUpdate",
  "adminFinishWithPending",
  "boardSatisfaction",
  "boardPassiveModifierLayer",
  "boardNegotiation",
  "directYouthToStarSwitch",
  "boardCurrentAssessment",
  "season1BaselineFaq",
  "forgotToNegotiatePlan",
  "boardMembersFaq",
  "boardChairman",
  "memberReactions",
  "starSigningGoal",
  "boardProfileRiders",
  "u25StatGain",
  "balancedRelativeRank",
  "boardUnsatisfiedConsequences",
  "bonusOffer",
  "bonusOfferDistance",
  "clubDnaFaq",
  "clubDnaEffects",
  "midSeasonCheckFaq",
  "relativeRankLive",
  "season0To1Special",
  "season0To1SpecialCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  "season1RaceCalendarFaq",
  "overlappingRaces",
  "overlappingRacesNewPlanning", // #8419 (HELP_FAQ_FLAGS)
  "stageRaceLockout",
  "autoSelect",
  "teamStrategyFaq",
  "relaunchTeamMoney",
  "relaunchRiderNames",
  "relaunchFounderBadge",
  "relaunchNextSeasonBuys",
  "contractExpiryRetirementFaq",
  "contractExpiryRetirementFaqCrossSeason", // #8875 (HELP_FAQ_FLAGS)
  "seniorStartReminderFaq",
  "staffReleaseFaq",
  // #3202: tre ubesvarede mekanik-spørgsmål fra Discord-ugesweepet (spar
  // kræfter på tværs af løb, form ved sæsonskifte, sprint-kaptajn vs. kaptajn)
  // — svarene er verificeret direkte i motor-koden, se PR-beskrivelsen.
  "saveLegsCarryoverFaq",
  "seasonFormCarryoverFaq",
  "sprintCaptainRoleFaq",
  "forumFaq", // #3199
  "forumPollsFaq",
  "forumReportFaq",
  "forumUnreadFaq", // #4118/#3451
  "betaGroupFaq", // #5259
  // #5634-batch: seks ubesvarede mekanik-spoergsmaal fra forum/Discord,
  // verificeret direkte i motor-koden (se PR-beskrivelsen for fil:linje).
  // #5538 (national kerne) var allerede daekket af sections.board.nationalCoreRule
  // og faar derfor ikke en duplikeret FAQ-entry her.
  "sharpFlatTrainingDaysFaq",
  "teamworkLeadershipTrainingFaq",
  "teamworkLeadershipTrainingCurveBFaq", // #3564 kurve B (HELP_FAQ_FLAGS)
  "teamworkLeadershipTrainingXpFaq", // #6110 XP (HELP_FAQ_FLAGS)
  "riderPoolNationalityFaq",
  "retirementAgeWindowFaq",
  "scoutCancelRefundFaq",
  // #6979: spoergsmaal der gaar igen (transferrygte, frie seniorer, egen division,
  // svagheder, loebstraethed), verificeret mod koden.
  "transferRumourFaq",
  "freeSeniorAuctionFaq",
  "ownDivisionCalendarFaq",
  "trainWeaknessesFaq",
  "raceFatigueSameFatigueFaq",
];

function buildSections(t, vars, flags) {
  return SECTION_DEFS.map((def) => {
    const base = `sections.${def.key}`;
    return {
      key: def.key,
      Icon: def.Icon,
      label: t(`${base}.label`, vars),
      // #4847/#4948/#5274: blokke hvis indhold haenger paa et flag filtreres
      // FOER de oversaettes. En blok uden en linje i HELP_BLOCK_FLAGS OG uden
      // sin egen `flag`-egenskab er altid synlig.
      content: def.blocks
        .filter((block) => isHelpBlockVisible(def.key, block.id, flags))
        .filter((block) => isHelpBlockFlagVisible(block.flag, flags))
        .filter((block) => !(isPlayApp() && HELP_PRO_BLOCKS.includes(block.id))) // #6584
        .map((block) => {
          const blockBase = `${base}.${block.id}`;
          const title = t(`${blockBase}.title`, vars);
          if (block.kind === "steps") {
            // i18next-icu does not interpolate returnObjects array elements, so fill
            // the help numbers in manually (#1916).
            return { title, steps: interpolateHelp(t(`${blockBase}.steps`, { returnObjects: true }), vars) };
          }
          if (block.kind === "rows") {
            return { title, rows: interpolateHelp(t(`${blockBase}.rows`, { returnObjects: true }), vars) };
          }
          // #3100: a bare table can be read the wrong way round (a player read the
          // division-bonus table's place column as a division and expected the wrong
          // payout). "textRows" puts a how-to-read line above the table, the same
          // sentence /rules already carries.
          if (block.kind === "textRows") {
            return {
              title,
              text: t(`${blockBase}.text`, vars),
              // #8965: long cells do not fit three columns on a phone, so each row stacks there.
              stackOnPhone: block.stackOnPhone === true,
              rows: interpolateHelp(t(`${blockBase}.rows`, { returnObjects: true }), vars),
            };
          }
          // #4382: same shape as "textRows" for a numbered list — a framing line
          // above the steps, so a lifecycle list is not read as a to-do list.
          if (block.kind === "textSteps") {
            return {
              title,
              text: t(`${blockBase}.text`, vars),
              steps: interpolateHelp(t(`${blockBase}.steps`, { returnObjects: true }), vars),
            };
          }
          if (block.kind === "textCta") {
            return {
              title,
              text: t(`${blockBase}.text`, vars),
              cta: { label: t(`${blockBase}.ctaLabel`, vars), to: t(`${blockBase}.ctaTo`) },
              disclaimer: t(`${blockBase}.disclaimer`, vars),
            };
          }
          const text = t(`${blockBase}.text`, vars);
          return { title, text: isPlayApp() ? withoutProMentions(text) : text }; // #6584
        }),
    };
  });
}

function buildFaq(t, vars, flags) {
  // #4849: flag-gatede FAQ'er filtreres FOER de oversaettes, som blokkene.
  return FAQ_KEYS.filter((id) => isHelpFaqVisible(id, flags) && !(isPlayApp() && HELP_PRO_FAQS.includes(id))).map((id) => ({
    id,
    q: t(`faq.${id}.q`, vars),
    a: t(`faq.${id}.a`, vars),
  }));
}

// Sidenav item — shared between the desktop sticky rail and the mobile
// horizontal tab row so icon + active-state markup stays in one place.
function NavIcon({ Icon }) {
  return <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />;
}

export default function HelpPage() {
  // #2849 bølge 4: help-namespacet er IKKE inlinet (121 KB raw pr. sprog var
  // ~29% af index-chunkens rå vægt; lazy-loades via HttpBackend) — `ready`
  // gater render bag PageLoader så raw keys aldrig rammer first paint.
  // Se INLINE_EXEMPT i scripts/i18n-check-namespace-inline.mjs.
  const { t, i18n, ready } = useTranslation("help");
  // Per-route head (#5494). Titel/description først når namespacet er klar —
  // ellers ville <title> kortvarigt vise den rå i18n-nøgle. Canonical sættes
  // uanset, så en langsom namespace-fetch ikke efterlader ruten uden den.
  // Build-prerenderen læser præcis disse værdier (frontend/scripts/
  // prerender.mjs via useDocumentHead's SSR-opsamling), så server-HTML og
  // klient siger det samme.
  useDocumentHead({
    title: ready ? t("meta.title") : undefined,
    description: ready ? t("meta.description") : undefined,
    canonical: "https://cyclingzone.org/help",
    lang: documentLang(i18n.language),
  });
  const [searchParams] = useSearchParams();
  // Deep-link support (#2467): ?faq=<id> opens the FAQ tab with that question
  // expanded; ?section=<key> opens a specific section. Unknown/missing values
  // fall back to the previous defaults so this never throws on a bad link.
  const faqParam = searchParams.get("faq");
  const sectionParam = searchParams.get("section");
  const [activeSection, setActiveSection] = useState(() => {
    if (faqParam) return "faq";
    if (sectionParam && SECTION_DEFS.some((s) => s.key === sectionParam)) return sectionParam;
    return "start";
  });
  const [search, setSearch] = useState("");
  // #4849: den aabne FAQ huskes paa sit id, ikke sin plads i listen. Listen
  // filtreres nu gennem flag-svaret (HELP_FAQ_FLAGS), saa en plads flytter sig
  // naar svaret lander, og et dyb-link ville ellers aabne det forkerte spoergsmaal.
  const [faqOpen, setFaqOpen] = useState(() => (
    faqParam && FAQ_KEYS.includes(faqParam) ? faqParam : null
  ));

  // #4948 · ÉT let kald for alle flag-gatede dele (mandate, raceDay og
  // traenings-blokkene, se ./helpFlagGates.js). Aldrig blokerende: null mens
  // det hentes, og et fejlsvar giver {} = alt off, saa hjaelpen viser den
  // model spilleren rent faktisk moeder.
  const [playerFlags, setPlayerFlags] = useState(null);
  useEffect(() => {
    let active = true;
    fetchPlayerFeatureFlags()
      .then((flags) => { if (active) setPlayerFlags(flags); })
      .catch(() => { if (active) setPlayerFlags({}); });
    return () => { active = false; };
  }, []);

  // #6150: Kendte fejl bor nu paa /roadmap (fanen Known issues).
  if (sectionParam === "knownIssues") return <Navigate to="/roadmap?tab=issues" replace />;

  if (!ready) return <PageLoader />;

  // #1916: fill the hard game numbers in help prose from RULES_NUMBERS (pinned to
  // the backend constants) so /help can't drift the way it did in #1907.
  const helpNumbers = buildHelpNumbers(i18n.language);
  const sections = buildSections(t, helpNumbers, playerFlags).filter(
    (s) => isHelpSectionVisible(s.key, playerFlags),
  );
  const faq = buildFaq(t, helpNumbers, playerFlags);
  // #8875: et dyb-link til et svar, der har skiftet til sin tvilling, åbner tvillingen.
  const openFaqId = visibleFaqId(faqOpen, playerFlags);

  // Et dyb-link til en gated sektion (?section=mandate uden flaget) maa ikke
  // efterlade indholdsfeltet tomt - fald tilbage til den foerste sektion.
  const currentSection = sections.find((s) => s.key === activeSection)
    || (activeSection === "faq" ? null : sections[0]);

  const filteredFAQ = faq.filter(
    (f) =>
      f.q.toLowerCase().includes(search.toLowerCase()) ||
      f.a.toLowerCase().includes(search.toLowerCase())
  );

  const filteredSections = search
    ? sections.filter(
        (s) =>
          s.label.toLowerCase().includes(search.toLowerCase()) ||
          s.content.some(
            (c) =>
              c.title.toLowerCase().includes(search.toLowerCase()) ||
              (c.text || "").toLowerCase().includes(search.toLowerCase())
          )
      )
    : null;

  const hasSearchResults = (filteredSections?.length ?? 0) > 0 || filteredFAQ.length > 0;

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />

      {/* Search */}
      <div className="mb-5">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("page.searchPlaceholder")}
          aria-label={t("common:a11y.searchHelp")}
        />
      </div>

      {search ? (
        /* Search results */
        <div className="space-y-4">
          {!hasSearchResults && (
            <EmptyState
              icon={<SearchIcon size={26} aria-hidden="true" />}
              title={t("page.searchResults.emptyTitle")}
              description={t("page.searchResults.emptyDescription")}
            />
          )}
          {filteredSections && filteredSections.length > 0 && (
            <div>
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-3">
                {t("page.searchResults.sectionsHeading")}
              </p>
              <div className="flex flex-col gap-2">
                {filteredSections.map((s) => (
                  <Card key={s.key} className="p-0">
                    <button
                      onClick={() => {
                        setSearch("");
                        setActiveSection(s.key);
                      }}
                      className="w-full text-left px-4 py-3"
                    >
                      <p className="text-cz-1 text-sm flex items-center gap-2">
                        <NavIcon Icon={s.Icon} /> <span>{s.label}</span>
                      </p>
                    </button>
                  </Card>
                ))}
              </div>
            </div>
          )}
          {filteredFAQ.length > 0 && (
            <div>
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-3">
                {t("page.searchResults.faqHeading")}
              </p>
              <div className="flex flex-col gap-2">
                {filteredFAQ.map((f) => (
                  <Card key={f.id} className="px-4 py-3">
                    <p className="text-cz-1 text-sm font-medium mb-1">{f.q}</p>
                    <p className="text-cz-2 text-sm">{f.a}</p>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="md:flex md:gap-4">
          {/* Mobile fallback (<md): sidenav becomes a horizontal scrollable tab
              row above the content, reusing the canonical Tabs recipe (its
              tabListClass already ships overflow-x-auto). Presentation-only
              swap — same activeSection state drives both. */}
          <div className="md:hidden mb-4">
            <Tabs value={activeSection} onChange={setActiveSection}>
              <TabList label={t("page.title")}>
                {sections.map((s) => (
                  <Tab key={s.key} value={s.key}>
                    <span className="inline-flex items-center gap-1.5">
                      <NavIcon Icon={s.Icon} />
                      {s.label}
                    </span>
                  </Tab>
                ))}
                <Tab value="faq">
                  <span className="inline-flex items-center gap-1.5">
                    <NavIcon Icon={InfoIcon} />
                    {t("page.faqLabel")}
                  </span>
                </Tab>
              </TabList>
            </Tabs>
          </div>

          {/* Desktop (md+): sticky sidenav */}
          <div className="hidden md:block w-40 shrink-0">
            <div className="sticky top-7 flex flex-col gap-1">
              {sections.map((s) => (
                <button
                  key={s.key}
                  onClick={() => setActiveSection(s.key)}
                  className={`text-left px-3 py-2 rounded-cz text-xs transition-all flex items-center gap-2
                    ${
                      activeSection === s.key
                        ? "bg-cz-accent/10 text-cz-accent-t border border-cz-accent/30"
                        : "text-cz-2 hover:text-cz-1 hover:bg-cz-subtle"
                    }`}
                >
                  <NavIcon Icon={s.Icon} />
                  <span>{s.label}</span>
                </button>
              ))}
              <div className="h-px bg-cz-subtle my-1" />
              <button
                onClick={() => setActiveSection("faq")}
                className={`text-left px-3 py-2 rounded-cz text-xs transition-all flex items-center gap-2
                  ${
                    activeSection === "faq"
                      ? "bg-cz-accent/10 text-cz-accent-t border border-cz-accent/30"
                      : "text-cz-2 hover:text-cz-1 hover:bg-cz-subtle"
                  }`}
              >
                <NavIcon Icon={InfoIcon} />
                <span>{t("page.faqLabel")}</span>
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0">
            {activeSection === "faq" ? (
              <div>
                <h2 className="text-cz-1 font-bold text-base mb-4">{t("page.faqHeading")}</h2>
                <div className="flex flex-col gap-2">
                  {faq.map((f) => (
                    <Card key={f.id} className="overflow-hidden">
                      <button
                        onClick={() => setFaqOpen(openFaqId === f.id ? null : f.id)}
                        className="w-full flex items-center justify-between px-4 py-3 text-left"
                      >
                        <p className="text-cz-1 text-sm font-medium">{f.q}</p>
                        <ChevronDownIcon
                          aria-hidden="true"
                          className={`w-4 h-4 text-cz-3 ms-3 shrink-0 transition-transform ${
                            openFaqId === f.id ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                      {openFaqId === f.id && (
                        <div className="px-4 pb-3 border-t border-cz-border pt-3">
                          <p className="text-cz-2 text-sm leading-relaxed">{f.a}</p>
                        </div>
                      )}
                    </Card>
                  ))}
                </div>
              </div>
            ) : currentSection ? (
              <div>
                <h2 className="text-cz-1 font-bold text-base mb-4 flex items-center gap-2">
                  <currentSection.Icon className="w-5 h-5 shrink-0" aria-hidden="true" /> <span>{currentSection.label}</span>
                </h2>
                <div className="flex flex-col gap-[14px]">
                  {currentSection.content.map((block, i) => (
                    <Section key={i}>
                      <SectionHeader as="h3" title={block.title} />
                      {block.text && (
                        <p className="text-cz-2 text-sm leading-relaxed">{block.text}</p>
                      )}
                      {block.steps && (
                        <ol className="flex flex-col gap-1.5 mt-1">
                          {block.steps.map((step, j) => (
                            <li key={j} className="flex items-start gap-2">
                              <span className="text-cz-accent-t text-xs font-bold shrink-0 mt-0.5">
                                {j + 1}.
                              </span>
                              <span className="text-cz-2 text-sm leading-relaxed">{step}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                      {block.rows && (
                        <div className="overflow-x-auto mt-2">
                          <table data-sort-exempt="Statisk hjaelpe-reference (i18n rows)" className={`w-full text-sm ${block.stackOnPhone ? "max-sm:block" : ""}`}>
                            <thead className={block.stackOnPhone ? "max-sm:hidden" : undefined}>
                              <tr className="border-b border-cz-border">
                                {block.rows[0].map((h, j) => (
                                  <th
                                    key={j}
                                    className="px-3 py-2 text-left text-cz-3 text-xs uppercase tracking-wider font-medium"
                                  >
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className={block.stackOnPhone ? "max-sm:block" : undefined}>
                              {block.rows.slice(1).map((row, j) => (
                                <tr
                                  key={j}
                                  className={`border-b border-cz-border last:border-0 ${block.stackOnPhone ? "max-sm:block max-sm:py-3" : ""}`}
                                >
                                  {row.map((cell, k) => (
                                    <td
                                      key={k}
                                      className={`px-3 py-2 text-cz-2 ${
                                        block.stackOnPhone
                                          ? `max-sm:block max-sm:px-0 max-sm:py-0.5 ${k === 0 ? "max-sm:font-semibold max-sm:text-cz-1" : ""}`
                                          : ""
                                      }`}
                                    >
                                      {block.stackOnPhone && k > 0 && (
                                        <span className="sm:hidden text-cz-3">{block.rows[0][k]}: </span>
                                      )}
                                      {cell}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {block.cta && (
                        <Link
                          to={block.cta.to}
                          className="mt-3 inline-flex items-center gap-1 text-xs text-cz-accent-t hover:underline font-medium"
                        >
                          {block.cta.label}
                          <ChevronRightIcon size={12} aria-hidden="true" />
                        </Link>
                      )}
                      {block.disclaimer && (
                        <p className="mt-2 text-xs text-cz-3 italic border-l-2 border-cz-border pl-2">
                          {block.disclaimer}
                        </p>
                      )}
                    </Section>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
