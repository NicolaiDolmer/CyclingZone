import AcademyPrognosisCell from "../components/rider/AcademyPrognosisCell";
import PotentialEstimate from "../components/rider/PotentialEstimate";
import { potentialViewOf, potentialViewValue } from "../lib/potentialEstimateDisplay";
import { useTitlesTabCounts } from "../lib/useTitlesTabCounts.ts"; // #9447
import { TabCount } from "../components/ui/Tabs.jsx";
// TrainingPage — daglig træning (#1305).
//
// Viser holdets træningsprogrammer (fokus + intensitet per rytter) + dagens
// kørsel-knap (med konsistens-bonus) + rapport fra seneste kørsel.
// Rytterliste hentes fra Supabase (samme kilde som TeamPage) da det er holdets
// egne ryttere vi træner. Condition/progress/todayRun serveres fra useTraining.

import { useState, useEffect, useMemo, useRef, useCallback, Fragment, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { supabase } from "../lib/supabase";
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
import RiderLink from "../components/RiderLink.jsx";
import RiderBadges from "../components/rider/RiderBadges.jsx";
import { useTraining } from "../lib/useTraining.js";
import { useTrainingHistory } from "../lib/useTrainingHistory.js";
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../lib/reloadGate.js";
import { useScouting } from "../lib/useScouting.js";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { ageForSeason, retirementRiskBadgeKey, contractExpiringBadgeKey, seasonNumberFromReferenceYear } from "../lib/riderAge.js";
import { riderOverallRating } from "../lib/riderRating.js";
import { injuryTimeLeft, injuryBadgeMessage, WEEKDAY_KEYS, weekdayKeyForDate } from "../lib/training.js";
import {
  // #5319: v3-sessionerne GENKENDES altid (inert med flaget off); listerne er flag-styrede.
  SESSION_INTENSITY_V3 as SESSION_INTENSITY,
  dayTypeForProgram,
  sessionForProgram,
  DAY_TYPES_WITHOUT_SESSION,
  sessionI18nKey,
} from "../lib/trainingDayTypes.js";
import { useTrainingCatalogV3 } from "../lib/useTrainingCatalogV3.ts";
import { useTrainNowBonusEnabled } from "../lib/trainNowBonusFlag.ts";
import { copenhagenDayKey } from "../lib/raceCentre.js";
import { raceDevelopmentBeforeTraining } from "../lib/trainingDailyReceipt.ts";
import { todayGainTotal, seasonAbilityGains, focusAbilityReceipt, latestReceiptRun, reportRowsByRider, receiptGainDay, SEASON_RECEIPT_RUNNING, SEASON_RECEIPT_NOT_STARTED, SEASON_RECEIPT_NO_DAYS, SEASON_RECEIPT_NOTE_KEY } from "../lib/trainingReport.js";
import { formatDate } from "../lib/intl.js";
import { formatClock24 } from "../lib/intlLocale.ts";
import { ABILITY_SELECT, flattenAbilities } from "../lib/abilities.js";
import FocusPanel from "../components/training/FocusPanel.jsx";
import AssistantSuggestionsPanel from "../components/training/AssistantSuggestionsPanel.jsx";
import { buildProgramSuggestionGroups, acceptableGroupRiderIds } from "../lib/assistantProgramSuggestions.ts";
import { buildAssistantSuggestions, countSuggestionsWithoutPlan, filterAssistantSuggestions, acceptableSuggestionIds, acceptableSelectionIds } from "../lib/assistantTrainingSuggestions.js";
import OnboardingTour from "../components/OnboardingTour.jsx";
import { useSortState, sortRows } from "../lib/useTableSort.js";
import {
  PageHeader, Card, Button,
  PageLoader, EmptyState, ErrorState, SkeletonLines, ChevronDownIcon, TeamIcon, ChevronRightIcon,
  Tabs, TabList, Tab, TabPanel, Modal,
} from "../components/ui";
import { useIsMobileViewport, useMediaQuery } from "../hooks/useMediaQuery.ts";
import { buildAllDecisions, MAX_DECISION_SUGGESTIONS } from "../components/training/DailyDecisionModel.ts";
import { useFatigueRules } from "../components/training/useFatigueRules.ts";
import { useTrainingPrograms } from "../components/training/useTrainingPrograms.ts";
// #6000: traeningsgrupper (beta, egne filer, minimal indsaettelse her).
import { useTrainingGroups } from "../components/training/groups/useTrainingGroups.ts";
import { groupNameByRider } from "../components/training/groups/trainingGroupsModel.ts";
// #4847: "Train now" uden bonus (egne filer, minimal indsaettelse her).
import { useTrainNow } from "../components/training/TrainNowClient.ts";
import { trainNowRunGate, trainNowSaveErrorKey, trainNowNeedsConfirm, trainNowWarnings, trainNowInstantConfirm } from "../components/training/TrainNowState.ts";
import TrainNowNote from "../components/training/TrainNowNote.tsx";
import FatigueForecast from "../components/training/FatigueForecast.tsx";
import { useFatigueForecast } from "../components/training/FatigueForecastData.ts";
import { useTrainingWeek } from "../components/training/r5/useTrainingWeek.ts"; // #8580
import { useTodayChoices } from "../data/useTodayChoices.ts"; // #9173
import { useTodaySaves } from "../components/training/r5/useTodaySaves.ts"; // #9173
import { choiceToday, conditionToday, onOwnProgram, programPlanToday, sessionOfPlan } from "../components/training/r5/todayChoiceModel.ts"; // #9173
import RaceSessionNote from "../components/training/settleAfterStage7982/RaceSessionNote.tsx";
import TrainingMobileRiderCard from "../components/training/mobile/TrainingMobileRiderCard.tsx";
import {
  buildOverview, primaryActionFor, canRunToday,
  tourRunTarget, tourRunStepKey,
} from "../components/training/trainingOverview.ts";
import { countsForRole, mobileScoreCell, pacePerWeek, scoreSortValue } from "../lib/trainingMobileModel.ts";
import { DISPLAY_RECIPES } from "../lib/generated/displayRecipes.js";
import { hasOwnProgram } from "../components/training/todayRowModel.ts";
import XpReportSwitch from "../components/training/reportXp/XpReportSwitch.tsx"; // #7627
import { dayXpByAbility, riderXpBars, withXpLines } from "../lib/xpAbilityLine.ts"; // #7947
import { useDevelopmentXpEnabled } from "../lib/developmentXpFlag.ts"; // #8476
import { earnedGainTotal } from "../lib/trainingEarnedGains.ts"; // #8476
import I18nReadyGate from "../components/I18nReadyGate.jsx"; // #7947: trainingR5 er lazy
import { useTrainingW1V2 } from "../components/training/r5/trainingW1V2Flag.ts"; // #7947 W1 v2: training_w1_v2
import { isPreviousDateSettlingError } from "../lib/previousDateSettling.ts"; // #9435
// #6030: fanerne Program, Development og Report hentes foerst naar de aabnes
// (lazyWithRetry, #5014), saa foerste visning af Today henter mindre. Fallback er den
// kanoniske skelet-markup (PAGE_TEMPLATES: aldrig en spinner i kort).
// Een dynamisk import for alle fane-dele (trainingTabParts.js forklarer hvorfor).
const loadTabParts = () => import("../components/training/trainingTabParts.js");
const tabPart = (name) => lazyWithRetry(() => loadTabParts().then((m) => ({ default: m[name] })));
const SeasonOverview = tabPart("SeasonOverview");
const DevelopmentGlyph = tabPart("DevelopmentGlyph");
const TrainingHistory = tabPart("TrainingHistory");
const TrainingMoment = tabPart("TrainingMoment");
// #7947: fanen Udvikling i XP, kun bag XP-kontakten eller preview ?xp=1; ellers uaendret.
const DevelopmentXpSwitch = lazyWithRetry(() => import("../components/training/DevelopmentTabXp.tsx"));
// #8363: "Today's training" after Train now (behind the XP switch; own chunk, loaded only after a press).
const TrainNowMoment = lazyWithRetry(() => import("../components/training/TrainNowMoment.tsx"));
// #7947: I dag-fanen i R5-udgaven (egen chunk).
const TodayR5Lazy = lazyWithRetry(() => import("../components/training/r5/TodayR5.tsx"));
// #7456: Program R5 is the fallback while W1 v2 has its own rollout.
const ProgramR5 = lazyWithRetry(() => import("../components/training/r5/ProgramR5.tsx"));
// #7947 W1 v2 (ejer 26/11): Program-ugen og Grupper-fanen bag training_w1_v2 (egne chunks).
const ProgramWeekV2 = lazyWithRetry(() => import("../components/training/r5/ProgramWeekV2.tsx"));
const GroupsTabV2 = lazyWithRetry(() => import("../components/training/r5/GroupsTabV2.tsx"));

// Skelet mens en lazy fane hentes (samme markup som Development-fanens egen
// indlaesning: Card + SkeletonLines).
function TabFallback() {
  return (
    <Card className="p-5">
      <SkeletonLines lines={10} />
    </Card>
  );
}

// #3721: siden fik faner (Train today / Development / History), ?tab=-
// synkroniseret efter samme mønster som FinancePage/RiderStatsPage. Ukendt
// eller manglende param falder tilbage til "today".
// #3746 trin 7 (ejer-beslutning 20/8): "weekplan" er ny fane nr. 2 — den
// ugentlige rytme-editor flyttet ud af Train today, se TabPanel value="weekplan".
// Siden er nu 4 faner: today, weekplan, development, history.
// #5485 (ejer-go 23/9): fanerne hedder Today / Week plan / Development /
// Report — History og dagens rapport er samlet i Report. Et gammelt
// ?tab=history-link (bogmaerker, notifikationer) lander paa Report.
const TRAINING_TABS = ["today", "weekplan", "groups", "development", "report"]; // "groups" kun med training_w1_v2 (#7947)
const LEGACY_TAB_ALIASES = { history: "report" };

// #5485 (23/9): hvor længe en rytter hvis dag lige er gemt, bliver stående i
// et filter han ikke længere hører til ("Needs a day"), så "Saved" kan ses.
const SAVED_LINGER_MS = 2000;

// #2849 bølge 4 — migreret til T2 wide-data-skabelonen (docs/design/PAGE_TEMPLATES.md):
// PageHeader-recipe (status i subtitle, "Train today" som sidens ene gold CTA),
// max-w-[1600px]-container, PageLoader ved initial load, kanonisk Card-chrome for
// ugerytme-sektionen (#3746 trin 7: åben sektion på sin egen fane, ikke længere
// en accordion), ui/DataTable-recepten (dataTableStyles: WRAP/SCROLLER/
// thClass/tdClass/trClass) på begge tabeller. Roster-tabellen bruger dataTableStyles-
// chrome i stedet for <DataTable> direkte, fordi den har multi-select-checkbox +
// group-header-rækker + en per-rytter udvidelig ugeplan-række, som DataTable's
// 1-række-pr-row-kolonnemodel ikke understøtter.
// #3721 (ejer-godkendt design 19/8): siden er nu 3 faner i stedet for én lang
// flade — se TRAINING_TABS. Den åbne FAQ er slettet (indhold levede allerede i
// help.json). Fetches/beregninger/save-handlers/state-maskiner er UÆNDREDE
// (useTraining/useTrainingHistory rører ingen af de to omlægninger).

// Roster-tabellen sorterer på navn/type (tekst, asc-først) + form/træthed/status
// (tal, desc-først: "hvem er mest træt/i bedst form / hvem er akademi?" med ét klik).
// #3815: alder er ligeledes numerisk og følger derfor samme desc-først-konvention.
// Spørgsmålet man stiller kolonnen her er "hvem er for gammel til at investere
// hård træning i?", så ét klik skal give de ældste øverst.
// #4851: Score er numerisk og stiller spoergsmaalet "hvem fik det bedste pas"
// — ét klik skal give de hoejeste oeverst, samme desc-foerst-konvention.
const ROSTER_DESC_FIRST = new Set(["age", "form", "fatigue", "score", "status"]);

// #3706: Status-kolonnens comparator. Overskriften var et bart <th> uden
// SortTh, så et klik gjorde bogstavelig talt ingenting (@cybersimon, Discord
// 13/8). Kolonnen bærer to badges, så rangen er en vægt i stedet for en enkelt
// værdi: akademi vejer tungest (det var dét spilleren bad om at kunne samle),
// skade lægger et point oveni. Desc-først → akademi øverst med ét klik.
const STATUS_ACADEMY_WEIGHT = 2;
const STATUS_INJURED_WEIGHT = 1;

// ── #3762: dagen som label + hurtig-skift ─────────────────────────────────
// Rosteret viste før et fokusnavn i én kolonne og fire intensitets-knapper i
// den næste. Under dagstype-modellen er det ÉN ting: hvad er det for en dag.
// Kolonnen viser dagen, og knapperne skifter den.

// Holdlinjens valg → { dayType, session }.
function bulkChoiceToDay(choice) {
  if (DAY_TYPES_WITHOUT_SESSION.includes(choice)) return { dayType: choice, session: null };
  return { dayType: dayTypeForProgram({ focus: choice, intensity: SESSION_INTENSITY[choice] }), session: choice };
}

// "Hvile" · "Aktiv restitution" · "Træning · Sprint" · "Færdighed · Teknik".
function dayLabel(plan, t) {
  const dayType = dayTypeForProgram(plan);
  if (DAY_TYPES_WITHOUT_SESSION.includes(dayType)) return t(`dayPanel.dayType_${dayType}`);
  const session = sessionForProgram(plan);
  if (!session) return t(`dayPanel.dayType_${dayType}`);
  return `${t(`dayPanel.dayType_${dayType}`)} · ${t(sessionI18nKey("dayPanel.session", session))}`;
}

// Uden et enkelt pas at vise: "Program", når dagens pas er programmets egne og forskellige (#9173), ellers "Vælg dag".
function dayWord(plan, hasProgram, t) {
  if (plan?.focus) return dayLabel(plan, t);
  return t(hasProgram ? "mobile.programTitle" : "dayPanel.chooseDay");
}

// #2819 — guidet tour på /training (aktiveres fra dashboardets "Show me how" når
// onboarding-trin 2, first_training_run, er næste trin). Samme mønster som
// AuctionsPage's getAuctionsTourSteps: bygges via t() ved render-tid så sproget
// følger brugerens locale. Ankrene sidder på første roster-række + dagens knap.
//
// #5485 (rettet 23/9): trin 2 peger på det tryk der faktisk KØRER dagens
// træning, og kun det tryk fuldfører onboarding-trinnet (en kørsel med
// executed_by = manager). Står guld-knappen på "Set days for N riders", kører
// den ingen træning, så turen peger på "Run now" og siger hvad dét tryk gør.
// Nye hold har typisk ingen dage sat, så det er den første oplevelse.
// `runTarget` kommer fra tourRunTarget og teksten fra tourRunStepKey
// (trainingOverview.ts, testet): med #4847's dayClose lover turen ingen bonus.
function getTrainingTourSteps(t, runTarget = "primary", dayCloseOn = false, bonusOn = false) {
  const runKey = tourRunStepKey(runTarget, dayCloseOn, bonusOn);
  return [
    {
      target: "[data-tour='training-focus']",
      title: t("tour.focus.title"),
      body: t("tour.focus.body"),
    },
    {
      target: "[data-tour='training-run-today']",
      title: t(`tour.${runKey}.title`),
      body: t(`tour.${runKey}.body`),
    },
    {
      target: "[data-tour='training-next-up']",
      title: t("tour.nextUp.title"),
      body: t("tour.nextUp.body"),
    },
  ];
}

// Stabil trin-liste pr. (sprog, anker): OnboardingTour genstarter sin rulle-
// og måle-effekt når trinnets objekt skifter, så listen må ikke bygges på ny
// ved hver render af siden.
function useTrainingTourSteps(t, runTarget, dayCloseOn, bonusOn) {
  return useMemo(() => getTrainingTourSteps(t, runTarget, dayCloseOn, bonusOn), [t, runTarget, dayCloseOn, bonusOn]);
}

// Bred side — samme mønster som TeamPage / RidersPage.
// (Layout WIDE_CONTENT_ROUTES håndterer kun specific paths — vi bruger inline max-w)

// #3721: fokus-åbne-knappen — DELT mellem roster-rækken og Development-fanens
// rækker, så de to flader bruger samme komponent/mutation (FocusPanel via
// onOpen) i stedet for at Development opfinder sin egen fokus-visning. Ren
// visning: al state (plan, busy, fejl) ejes stadig af TrainingPage.
function FocusOpenButton({ rider, plan, hasProgram, busy, smartFocus, error, onOpen, t, dataTour }) {
  if (!onOpen) return <span className="block max-w-[184px] truncate px-2.5 py-1.5 text-[13px] font-medium text-cz-1">{dayWord(plan, hasProgram, t)}</span>;
  return (
    <div>
      <button
        type="button"
        disabled={busy}
        onClick={onOpen}
        data-tour={dataTour}
        aria-label={`${t("dayPanel.colDay")} — ${rider.firstname} ${rider.lastname}`}
        className="flex w-full max-w-[184px] items-center justify-between gap-2 rounded-cz border border-cz-border px-2.5 py-1.5 text-start transition-colors hover:border-cz-2/40 hover:bg-cz-subtle disabled:opacity-40"
      >
        {/* #5124: min-w-[40px]-gulv på labelen — uden den kan `min-w-0` (som
            truncate kræver) skrumpe teksten til 0px når roster-tabellens
            mobil-standardtilstand giver denne kolonne meget lidt plads
            (se rosterMobileColumns/max-w-[15vw] i TrainingPage.jsx). Ingen
            effekt ved normal 184px-bredde. */}
        <span className="min-w-[40px]">
          <span className={`block truncate text-[13px] ${plan?.focus ? "font-medium text-cz-1" : "text-cz-3"}`}>
            {dayWord(plan, hasProgram, t)}
          </span>
          {!plan?.focus && smartFocus && !hasProgram && (
            <span className="mt-0.5 block truncate font-data text-3xs uppercase tracking-[.06em] text-cz-3">
              {t("smartFocusHint", { focus: t(sessionI18nKey("dayPanel.session", smartFocus)) })}
            </span>
          )}
        </span>
        <ChevronDownIcon size={13} className="shrink-0 text-cz-3" aria-hidden="true" />
      </button>
      {error && (
        <div role="alert" className="mt-0.5 text-3xs text-cz-danger">
          {t([`planActionError_${error}`, "planActionErrorGeneric"])}
        </div>
      )}
    </div>
  );
}

export default function TrainingPage() {
  const { t } = useTranslation("training");
  const titlesTabCounts = useTitlesTabCounts();
  const catalogV3 = useTrainingCatalogV3(); // #5319

  const tTypes = useTranslation("riderTypes").t;
  const trainingW1 = useTrainingW1V2();

  // #3721: tre faner, ?tab=-synkroniseret efter samme mønster som FinancePage/
  // RiderStatsPage (VALID_TABS-fallback). Kun læst ved mount for den initiale
  // fane; skift derefter styres af setTab (skriver `replace`, ingen historik-
  // spam pr. fane-klik).
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = LEGACY_TAB_ALIASES[searchParams.get("tab")] ?? searchParams.get("tab");
  const activeTab = TRAINING_TABS.includes(requestedTab) && (requestedTab !== "groups" || trainingW1) ? requestedTab : "today";
  const setTab = (tab) =>
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("tab", tab);
      return p;
    }, { replace: true });

  // #4522 (ejer-direktiv 31/8): "Get suggestions from the assistant"-panelet.
  // Header-knappen kan klikkes fra enhver fane, så vi skifter til "today" +
  // scroller panelet i syne — samme mønster som handleGoToRoster ovenfor,
  // fordi TabPanel unmounter inaktive faner (panelet lever kun i "today").
  const assistantPanelRef = useRef(null);
  const [assistantPanelOpen, setAssistantPanelOpen] = useState(false);
  const [assistantOnlyNoPlan, setAssistantOnlyNoPlan] = useState(false);
  const [assistantSelected, setAssistantSelected] = useState(() => new Set());
  const [assistantMsg, setAssistantMsg] = useState(null);
  const [assistantProgramMsg, setAssistantProgramMsg] = useState(null);
  const [scrollToAssistantPending, setScrollToAssistantPending] = useState(false);

  function handleOpenAssistantPanel() {
    setAssistantMsg(null);
    setAssistantPanelOpen(true);
    setScrollToAssistantPending(true);
    setTab("today");
  }
  function handleDismissAssistantPanel() {
    setAssistantPanelOpen(false);
    setAssistantSelected(new Set());
    setAssistantMsg(null);
    setAssistantProgramMsg(null);
  }
  useEffect(() => {
    if (activeTab === "today" && scrollToAssistantPending) {
      assistantPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      setScrollToAssistantPending(false);
    }
  }, [activeTab, scrollToAssistantPending]);

  // #3721: Development-fanens prognose-bånd — samme kilde som spejder-fladerne
  // (POST /api/scouting/estimates via useScouting). Egne ryttere er altid et
  // bånd (isOwn i backend/lib/scouting.js), så INGEN scout-knap/slots er
  // relevante her — kun requestEstimates + estimateFor bruges.
  const { requestEstimates, estimateFor } = useScouting();
  const seasonYear = useActiveSeasonYear();
  // #3761: kontrakt-udløb sammenlignes mod sæson-NUMMERET (contract_end_season er
  // et nummer, ikke et år). seasonNumberFromReferenceYear er den eksakte inverse
  // af seasonReferenceYear, så nummeret udledes af det år vi allerede har hentet
  // til alders-visningen — ingen ekstra kald. Samme mønster som TeamPage.jsx.
  const activeSeasonNumber = seasonNumberFromReferenceYear(seasonYear);

  const training = useTraining();
  const {
    enabled, todayRun, condition, progress, capped, trainability, smartDefaultFocus, loading,
    savingIds, pendingChoices, running, setPlanBulk, clearPlan, planFor, runToday,
    weekPlan,
    riderWeekPlans, savingRiderWeekPlanId, clearRiderWeekPlan,
    // #4851: null naar training_score_visible er off ⇒ kolonnen findes ikke.
    trainingScore,
    // Løbsdata for den aktive træningsdag.
    racingToday,
    // #4847: knappens aabne-tilstand (null = flaget training_tick_per_race_day er off).
    dayClose,
  } = training;
  // #4629 (beta 26/9): træningsprogrammer pr. løbsdag. `programs.enabled` kommer
  // fra serveren (stadie-flaget training_programs mod viewerens beta-status);
  // false = Ugeplan-fanen præcis som i dag. Efter en tildeling/celle-rettelse
  // genindlæses useTraining, så planen har ÉN kilde (riderWeekPlans).
  const programs = useTrainingPrograms({ onChanged: training.refresh });
  // #6000: Træningsgrupper for holdet.
  const trainingGroups = useTrainingGroups({ onChanged: training.refresh });
  const [programR5Actions, setProgramR5Actions] = useState(/** @type {HTMLElement | null} */ (null));
  // #4847: med flaget on ER guld-knappen "Train now" (aaben hele datoen indtil trykket).
  const trainNow = useTrainNow({ onSettled: training.refresh });
  const [trainNowMomentOpen, setTrainNowMomentOpen] = useState(false); // #8363
  // #8363: "Se rapporten" åbner altid dagens rapport. Ny nøgle = rapporten monteres forfra
  // (i dag, dagsvisning), også hvis spilleren stod på en ældre dato eller 30 dage.
  const [reportKey, setReportKey] = useState(0);
  const runGate = trainNowRunGate(trainNow.status, { trainedToday: !!todayRun, dayClose });
  // #5932: de 35 felter for alle (eget flag, training_program_cells). #6030:
  // flaget er on for alle (1/10), saa siden tegner kun felt-fladen; flag-hooket
  // og backend-gaten bestemmer stadig om data hentes/gemmes.
  // #5933: "Fatigue tonight: approx. X". Hentes igen hver gang planen eller
  // dagsvalget ændrer sig, så tallet følger felterne live før dagen bekræftes.
  const fatigueForecast = useFatigueForecast({ enabled: programs.cellsEnabled });
  // #8580: dagsvælgerens uge; serveren afgør kontakten (available:false = ingen vælger).
  const trainingWeek = useTrainingWeek({ enabled: true });
  const reloadForecast = fatigueForecast.reload;
  const reloadWeek = trainingWeek.reload;
  const reloadDays = useCallback(() => { reloadWeek(); reloadForecast(); }, [reloadWeek, reloadForecast]);
  useEffect(() => { reloadForecast(); }, [reloadForecast, riderWeekPlans, weekPlan, training.plans, todayRun]);
  const forecastFor = (riderId) => fatigueForecast.entryFor(riderId);
  // #4854/#5620: traethedsgraensen. Hentes her (ikke i panelet), fordi Today-
  // fanens overblik viser samme regel som een linje (#5932, mockup pin 8).
  // Panelet og linjen tegner selv intet foer reglen er aaben (data.enabled).
  const fatigueRules = useFatigueRules({ onChanged: reloadDays });
  const setSub = (sub) =>
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("tab", "weekplan");
      p.set("sub", sub);
      return p;
    }, { replace: true });
  const scoreVisible = trainingScore != null;
  // #5485 (ejer-valg A 23/9): er dagens pas kørt? Før det har ingen rytter et
  // tal for i dag, og Score viser det SENESTE tal dæmpet (mobileScoreCell).
  const scoreSettled = !!todayRun;
  const scoreCellFor = (riderId) => mobileScoreCell(trainingScore?.[riderId] ?? null, { settled: scoreSettled });

  // #8533 Codex P2: aabner en rytters egen plan / traethedsgraensen, ogsaa i R5-programfanen.
  const openOwnPlan = (riderId) => {
    setR5ProgramRequest((prev) => ({ kind: "rider", id: riderId, n: (prev?.n ?? 0) + 1 }));
    setTab("weekplan");
  };
  // #8580 (Codex P2 #8594): "Ret <ugedag> i Program" aabner Program paa netop den ugedag.
  const openProgramWeekday = (weekday) => {
    setR5ProgramRequest((prev) => ({ kind: "weekday", weekday, n: (prev?.n ?? 0) + 1 }));
    setTab("weekplan");
  };
  const openFatigueRule = () => {
    setR5ProgramRequest((prev) => ({ kind: "limit", n: (prev?.n ?? 0) + 1 }));
    setSub("limit");
  };

  // #2578: dagens vundne hele point pr. rytter fra dagens kørsel — så roster-
  // rækkens progress-celle kan vise "+N i dag" når baren netop har wrappet efter
  // et gennembrud (ellers fejllæses wrappen som "ingen fremgang").
  // #8476: under XP taeller point betalt fra bjaelken ikke som dagens traening.
  const developmentXp = useDevelopmentXpEnabled();
  const todayGainsByRider = useMemo(() => {
    const out = {};
    for (const row of todayRun?.report?.riders ?? []) {
      const total = developmentXp ? earnedGainTotal(row) : todayGainTotal(row);
      if (total > 0) out[row.rider_id] = total;
    }
    return out;
  }, [todayRun, developmentXp]);

  // #3924 trin 2: rider_id → hele gårsdagens rapport-linje, så roster-rækkens
  // kvitteringsbar kan udlede gårsdagens bidrag (progress_before + gains pr.
  // evne). Samme todayRun som alt andet på denne side — intet nyt kald.
  const todayRowByRider = useMemo(() => {
    const out = {};
    for (const row of todayRun?.report?.riders ?? []) out[row.rider_id] = row;
    return out;
  }, [todayRun]);

  // #1895 PR 1: dagens ugedag (display) + lokalt draft-state for ugerytme-panelet.
  const forecastDate = fatigueForecast.forecast?.tickDate;
  const todayWeekday = useMemo(() => {
    if (forecastDate) {
      const weekday = new Date(`${forecastDate}T00:00:00Z`).getUTCDay();
      if (Number.isInteger(weekday)) return WEEKDAY_KEYS[(weekday + 6) % 7];
    }
    return weekdayKeyForDate(new Date());
  }, [forecastDate]);

  // #9173/#8026 (ejer 16/12): har rytteren sit eget program, gælder et tryk på dagen kun i dag; uden program er det
  // hans faste valg som før. Alt, der gemmer en rytters dag fra denne side, går gennem `todaySaves`, så reglen bor ét sted.
  const todayChoices = useTodayChoices({ forecastDate });
  const onProgram = (riderId) => onOwnProgram(riderWeekPlans[riderId], forecastFor(riderId));
  const choiceFor = (riderId) => choiceToday(todayChoices.choices, riderId, forecastFor(riderId)?.dateOverride);
  const todaySaves = useTodaySaves({
    choices: todayChoices, plans: training, onProgram, hasToday: (riderId) => choiceFor(riderId) !== null,
    reloadForecast, reloadWeek,
  });
  const bulkApplying = training.bulkApplying || todaySaves.teamBusy;
  // Med eget program kan dagen kun ændres som dagens valg: er det slået fra, eller er dagen trænet, er der ingen knap, og knappen venter, til siden ved det.
  const todayOff = (riderId) => onProgram(riderId) && (todayChoices.enabled === false || runGate.trainedToday);
  const todayWaits = (riderId) => todayChoices.enabled === null && onProgram(riderId);
  // Rytterens dag, som kortet, kvitteringen og valgpanelet viser den: dagens valg, ellers programmets pas, ellers det faste valg.
  const dayPlanFor = (riderId) => {
    const choice = choiceFor(riderId);
    if (!choice && !onProgram(riderId)) return planFor(riderId);
    return programPlanToday({
      choice, forecast: forecastFor(riderId), weekDays: riderWeekPlans[riderId], weekdays: WEEKDAY_KEYS, weekday: todayWeekday,
      planSession: onProgram(riderId) ? null : sessionOfPlan(planFor(riderId)),
      storedFocus: planFor(riderId)?.focus ?? null, assistantFocus: smartDefaultFocus[riderId] ?? null,
    });
  };

  const [programR5Drafts, setProgramR5Drafts] = useState({}); // #7456: R5 Program-kladder overlever fanebyt
  const [rotationDrafts, setRotationDrafts] = useState({});
  const [weekBlockDrafts, setWeekBlockDrafts] = useState({});

  // #5159 (B1): holdets ugerytme og de individuelle ugeplaner er kladder indtil
  // Gem. Et release-drevet reload kunne kassere dem uden en lyd — det tidligere
  // vaern ("er der fokus i en select?") holdt kun mens select'en HAVDE fokus.
  useReloadBlock(
    Object.keys(programR5Drafts).length > 0,
    RELOAD_BLOCK_REASONS.DIRTY,
  );
  useReloadBlock(
    // #6839: "Kører…" venter på aftenkørslen; et reload ville afbryde opfølgningen.
    Boolean(savingRiderWeekPlanId || savingIds.size || bulkApplying || running || trainNow.running),
    RELOAD_BLOCK_REASONS.BUSY,
  );

  // Træningsrapport-historik (#1533): seneste 30 dages kørsler. Egen RLS-låst
  // SELECT-hook (training_day_runs), uafhængig af useTraining's /me-state.
  const history = useTrainingHistory();

  const [riders, setRiders] = useState(/** @type {any[]} */ ([]));
  const [ridersLoading, setRidersLoading] = useState(true);
  const [runError, setRunError] = useState(null);
  // #6740: ask before a Train now press that costs one of today's race starts.
  const [confirmTrainNow, setConfirmTrainNow] = useState(false);
  // #8933: the read-only check right before a press; the button waits for it.
  const [trainNowChecking, setTrainNowChecking] = useState(false);
  // #7737 part 3: the instant dialog on its own (no short-race warning), so it gets its own title and button.
  const instantOnly = trainNowInstantConfirm(trainNow.status) && trainNow.status.shortRaces.length === 0;

  // #2465: roster-radens Fokus-select/clear-knap/intensitet-knapper kaldte tidligere
  // setPlan/clearPlan uden await og uden at læse {ok,error} — en fejl (session,
  // netværk, backend-afvisning) var visuelt usynlig. Fælles wrapper + pr.-rytter
  // fejl-state (kun én celle relevant ad gangen pr. bruger-handling).
  const [planActionError, setPlanActionError] = useState(null); // { riderId, error } | null

  // #5485 (23/9): i filtret "Needs a day" forsvandt rækken i samme øjeblik
  // dagen blev gemt, så kvitteringen "Saved" aldrig kunne ses. En rytter hvis
  // dag LIGE er gemt, bliver derfor stående i tabellen ca. 2 sekunder med
  // "Saved" (visibleIdsFor). Kun synlighed: markeringen og "Apply to N"
  // følger stadig filtret alene (pruneSelection).
  const [lingerIds, setLingerIds] = useState(() => new Set());
  const lingerTimers = useRef(new Map());
  useEffect(() => {
    const timers = lingerTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);
  function lingerAfterSave(riderId) {
    setLingerIds((prev) => new Set(prev).add(riderId));
    const timers = lingerTimers.current;
    if (timers.has(riderId)) clearTimeout(timers.get(riderId));
    timers.set(riderId, setTimeout(() => {
      timers.delete(riderId);
      setLingerIds((prev) => {
        const next = new Set(prev);
        next.delete(riderId);
        return next;
      });
    }, SAVED_LINGER_MS));
  }

  // Et tryk på en rytters dag: fejlen står ved rytteren, og `true` betyder, at det er gemt.
  async function saveRiderDay(riderId, save) {
    setPlanActionError(null);
    const result = await save();
    if (result.ok) return true;
    // #9435 "Én besked øverst": striben øverst siger det, så ingen egen besked her.
    if (!isPreviousDateSettlingError(result)) setPlanActionError({ riderId, error: result.error || "failed" });
    return false;
  }
  async function saveAndConfirm(riderId, save) {
    if (!(await saveRiderDay(riderId, save))) return false;
    lingerAfterSave(riderId);
    // #6110 S26 (Codex P2): skaaderisikoen regnes paa serveren ud fra dagens plan;
    // kortet og assistent-kolonnen bruger den, saa den hentes igen efter en aendring
    // (ellers staar et forslag/"Agrees" fra den gamle dag).
    if (training.decisionCard === true) await training.refresh();
    return true;
  }
  async function handlePlanChange(riderId, dayType, session = null, effort = null) {
    return saveAndConfirm(riderId, () => todaySaves.savePlan(riderId, dayType, session, effort)); // #7947 PR 3: effort kun fra indsatsvaelgeren
  }
  // #9173: dagens valg for en rytter med eget program; null = tilbage til programmet.
  async function handleTodayChange(riderId, write) {
    return saveAndConfirm(riderId, () => todaySaves.saveToday(riderId, write));
  }
  async function handleClearPlan(riderId) {
    return saveRiderDay(riderId, () => todaySaves.removePlan(riderId));
  }

  // #3721: fokus-panelet — hvilken rytters panel er åbent (null = ingen). Kun
  // ÉT ad gangen; panelet ejer intet state der overlever lukning.
  const [focusPanelRiderId, setFocusPanelRiderId] = useState(null);
  const focusPanelRider = focusPanelRiderId ? riders.find((r) => r.id === focusPanelRiderId) ?? null : null;
  const focusPanelPlan = focusPanelRiderId ? dayPlanFor(focusPanelRiderId) : null;

  async function handleFocusPanelSave(dayType, session) {
    if (await handlePlanChange(focusPanelRiderId, dayType, session)) setFocusPanelRiderId(null);
  }

  async function handleFocusPanelClear() {
    if (await handleClearPlan(focusPanelRiderId)) setFocusPanelRiderId(null);
  }

  const rosterSort = useSortState({ descFirstKeys: ROSTER_DESC_FIRST });
  const [bulkMsg, setBulkMsg] = useState(null); // { type: "ok" | "partial" | "warn", text }

  // #8533 Codex P2: R5-programfanen har sit eget valg; "Rediger plan" og "Rediger graense" skal naa ind i den.
  const [r5ProgramRequest, setR5ProgramRequest] = useState(/** @type {{ kind: "rider" | "group" | "limit" | "weekday"; id?: string; weekday?: string; n: number } | null} */ (null));
  const clearR5ProgramRequest = useCallback(() => setR5ProgramRequest(null), []);

  // Hent egne ryttere fra Supabase — samme mønster som TeamPage.
  useEffect(() => {
    async function loadRiders() {
      setRidersLoading(true);
      try {
        // #4160: getSession() laeser den lokale (auto-refreshede) session UDEN
        // en netvaerkstur; getUser() lavede en ekstra GET /auth/v1/user foran
        // hele kaeden. session.user baerer samme id, og vaernet er uaendret:
        // udloebet/uopfriskelig session => session=null => user=null => vi
        // stopper foer user.id. RLS validerer stadig hvert opslag server-side,
        // saa den fjernede tur var ren latenstid, ikke et vaern.
        const { data: { session } } = await supabase.auth.getSession();
        const user = session?.user ?? null;
        if (!user) return;
        const { data: myTeam } = await supabase
          .from("teams")
          .select("id")
          .eq("user_id", user.id)
          .maybeSingle();
        if (!myTeam) return;
        // #3300: is_academy medtages read-only i samme select (ingen migration,
        // intet nyt kald) — feltet findes allerede på riders, kun mangel på
        // visning på trænings-siden.
        // #3709 trin 1: + de 15 evne-kolonner via det delte ABILITY_SELECT-embed
        // (samme mønster som AuctionsPage/RidersPage). Kvitteringen skal vise hvad
        // evnen står på NU, og uden dette embed havde rækken kun fremdrifts-
        // procenten. Ingen ny query og ingen loft-tal: ability_caps er ikke med i
        // ABILITY_KEYS og forlader aldrig serveren (#1162).
        // #3721: + birthdate — Development-fanens navn+alder-række har brug for
        // det (samme ageForSeason-helper som rytterprofilen). Ingen ny query.
        // #3815: birthdate bærer nu OGSÅ roster-tabellens alders-kolonne.
        // #3761: + contract_end_season — Status-cellens contractExpiring-badge
        // (samme kolonne TeamPage allerede henter). Read-only felt på riders,
        // ingen migration og ingen ny query.
        // #5763: + squad — U23/JR-mærket i træningstabellen (desktop+mobil)
        // afgøres af riders.squad, ALDRIG alder alene (spiller 25/9: ACAD-
        // mærket forsvandt med den nye oversigt). Read-only felt, ingen
        // migration og ingen ny query — samme kolonne SquadPage/TeamPage
        // allerede henter server-side via effectiveSquad.
        const { data } = await supabase
          .from("riders")
          .select(`id, firstname, lastname, birthdate, nationality_code, contract_end_season, primary_type, secondary_type, is_academy, squad, ${ABILITY_SELECT}`)
          .eq("team_id", myTeam.id)
          .order("lastname");
        setRiders((data || []).map(flattenAbilities));
      } finally {
        setRidersLoading(false);
      }
    }
    loadRiders();
  }, []);

  // #3721: Development-fanens estimater hentes lazy — kun når fanen faktisk
  // besøges, så et besøg der aldrig åbner Development ikke sender et ekstra
  // POST /api/scouting/estimates for hele truppen. Hooken dedupliserer selv
  // (requestedRef), så et tab-skift frem og tilbage aldrig genspørger.
  useEffect(() => {
    if (activeTab === "development" && riders.length > 0) {
      requestEstimates(riders.map((r) => r.id));
    }
  }, [activeTab, riders, requestEstimates]);

  async function handleRunToday() {
    setRunError(null);
    // #4847: fejl og laast-status vises af TrainNowNote under knappen.
    if (trainNow.status.enabled) {
      // #8933: the read-only check runs again right before the press (the page may be hours old),
      // so the question names exactly the races the press can cost now.
      setTrainNowChecking(true);
      let fresh;
      try { fresh = (await trainNow.reload()) ?? trainNow.status; } finally { setTrainNowChecking(false); }
      if (trainNowNeedsConfirm(fresh)) { setConfirmTrainNow(true); return; }
      // #6740: the server re-checks at the press; something changed since the page loaded.
      const pressed = await trainNow.press();
      if (pressed?.error === "short_races_confirm") setConfirmTrainNow(true);
      if (pressed?.ok) setTrainNowMomentOpen(true); // #8363
      return;
    }
    const result = await runToday();
    if (result && !result.ok) {
      setRunError(result.error || "failed");
    }
  }

  // Dagens tick-tidspunkt i dansk lokaltid (created_at er UTC). null → vis label uden kl.
  function trainedTime() {
    const ts = todayRun?.created_at;
    if (!ts) return null;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return null;
    return formatClock24(d, "Europe/Copenhagen");
  }

  // Bestem hvilken trained-today label der vises (med klokkeslæt når det kendes).
  const raceBeforeTraining = raceDevelopmentBeforeTraining(todayRun);
  function trainedTodayLabel() {
    if (raceBeforeTraining) return t("dailyReceipt.raceBeforeTraining");
    const by = todayRun?.executed_by;
    const who = by === "assistant" || by === "cron" ? "assistant" : "you";
    const time = trainedTime();
    return time ? t(`trainedTodayAt_${who}`, { time }) : t(`trainedToday_${who}`);
  }

  // Stabil dags-reference: bruges både af rækkernes skade-visning og af #3706's
  // Status-comparator, som er memoiseret — en frisk Date pr. render ville
  // invalidere den memo hver eneste gang.
  const today = useMemo(() => new Date(), []);

  // #4160: sidens helsides-PageLoader ventede foer paa BEGGE kilder. Rytter-
  // kaeden (session -> teams -> riders) er den laengste, men den fodrer KUN
  // roster-/development-tabellerne; dagens panel (dagens koersel, status,
  // rapport) kommer fra useTraining og er sidens stoerste tekstblok — altsaa
  // LCP-elementet. Ved at gate helsides-loaderen paa useTraining alene males
  // hovedindholdet efter eet tur/retur i stedet for tre, og trup-tabellerne
  // hydrerer bagefter i deres eget skelet.
  // PAGE_TEMPLATES.md, "Canonical states": "The card header and border stay
  // mounted; only the body swaps between loading / empty / error / content."
  // #9156: also wait for the first Train now check (capped in useTrainNow). The gold
  // button and its note above the tabs depend on it; landing after first paint, it
  // pushed the tabs and the table down (27 px, measured with a locked day).
  const isLoading = loading || !trainNow.checked;

  // Dagligt udviklings-moment (#2484, H3): ÉN kurateret historie i stedet for
  // kun rå tal. latestRun = dagens kørsel hvis den allerede er kørt, ellers
  // seneste historiske dag (typisk "i går"). pastRuns bruges KUN til cooldown
  // (undgå samme rytter/historie-type dag-for-dag) — aldrig til visning.
  const latestRun = todayRun ?? history.runs[0] ?? null;
  const receiptRuns = useMemo(() => todayRun
    ? [todayRun, ...history.runs.filter(run => run.tick_date !== todayRun.tick_date || run.season_id !== todayRun.season_id)]
    : history.runs, [todayRun, history.runs]);
  const latestIsToday = !!todayRun;
  const pastRuns = latestIsToday
    ? history.runs.filter((r) => r.tick_date !== todayRun.tick_date)
    : history.runs.slice(1);

  // #5539-fix (ejer 26/9): kvitteringens "+N %"-kolonne + gold-segment bygger
  // på den SENESTE kørsel (latestReceiptRun = samme fallback som latestRun
  // ovenfor), ikke kun dagens. Ellers stod kolonnen "—" fra midnat til dagens
  // tick kl. 20. receiptGainDay fortæller rækken hvilken dag tallet er fra.
  const receiptRun = latestReceiptRun(todayRun, history.runs);
  const receiptRowByRider = useMemo(() => reportRowsByRider(receiptRun), [receiptRun]);
  const receiptDay = useMemo(
    () => receiptGainDay(receiptRun?.tick_date, copenhagenDayKey(today.getTime())),
    [receiptRun, today],
  );

  // #3709 trin 1: sæsonens hele point pr. rytter, summeret fra den AKTIVE sæsons
  // trænings-kørsler (useTrainingHistory skærer selv forrige sæsons hale fra).
  // Uden en kendt sæsonstart bliver map'et tomt, rækkerne får seasonGains = null
  // og viser "—" i stedet for et opfundet "+0".
  // #4293: en sæson kan være `active` med en start_date i FREMTIDEN (interregnum
  // mellem to sæsoner), og en begyndt sæson kan endnu ikke have en eneste
  // træningsdag. I begge tilfælde er der ingen sæsondage at kvittere for, og
  // map'et bliver tomt — rækkerne får seasonGains = null og viser "—" i stedet
  // for et "+0" om en periode der ikke har målt noget.
  const seasonGainsByRider = useMemo(() => {
    const out = {};
    if (history.seasonState !== SEASON_RECEIPT_RUNNING || !history.seasonStart) return out;
    for (const r of riders) {
      out[r.id] = seasonAbilityGains(history.seasonRuns, r.id, history.seasonStart);
    }
    return out;
  }, [riders, history.seasonRuns, history.seasonStart, history.seasonState]);

  // #6030: training_mobile_table er on for alle (1/10), saa #5124's D-047-gren
  // (rosterMobile*, chip-raekken, den dynamiske colSpan) er slettet, jf. #3643.
  const isMobile = useIsMobileViewport();
  // #5485 (aendring 7): en telefon paa langs (under ca. 500 px hoejde) bruger
  // telefonens layout, ikke desktop-tabellen. Maalt 22/9 paa #3643: 0 ryttere
  // paa foerste skaerm i 844 x 390 med desktop-fladen.
  const isShortLandscape = useMediaQuery("(max-height: 500px) and (orientation: landscape)");
  const phoneLayout = isMobile || isShortLandscape;
  // Tegner fanen Today telefonens løbsdags-tabel? Ellers desktop-tabellen.
  const phoneTodayView = phoneLayout;

  // Accessors til roster-sortering. form/fatigue bor i condition-map'et (ikke på
  // rytteren), så closure over condition — useMemo holder referencen stabil pr.
  // condition-ændring så sorteringen ikke re-kører hver render.
  const rosterAccessors = useMemo(() => ({
    name: (r) => `${r.lastname ?? ""} ${r.firstname ?? ""}`.trim(),
    primary_type: (r) => r.primary_type ?? "",
    // #3815: sæson-alderen som tal, samme helper som cellen selv viser, så
    // rækkefølgen ikke kan drive fra det man læser. Uden sæson-år giver
    // ageForSeason null, og sortRows lægger null'er sidst uanset retning.
    age: (r) => ageForSeason(r.birthdate, seasonYear),
    form: (r) => condition[r.id]?.form ?? null,
    fatigue: (r) => condition[r.id]?.fatigue ?? null,
    // #3706: samme to badges som Status-cellen viser, som ét sorterbart tal.
    // injuryTimeLeft er den samme kilde cellen selv bruger, så rækkefølgen kan
    // ikke drive fra det man ser.
    status: (r) => (r.is_academy ? STATUS_ACADEMY_WEIGHT : 0)
      + (injuryTimeLeft(condition[r.id], today).count > 0 ? STATUS_INJURED_WEIGHT : 0),
    // #4851: dagens tal. Ryttere uden et tal (hvile, loebsdag) giver null, og
    // sortRows laegger null'er sidst uanset retning — de kan derfor ikke
    // forurene toppen af en "hvem traente bedst"-sortering.
    // #5485: foer dagens pas sorteres der paa det SENESTE tal, samme tal som
    // cellen viser (scoreSortValue), saa raekkefoelgen ikke kan drive fra det
    // man laeser.
    score: (r) => scoreSortValue(mobileScoreCell(trainingScore?.[r.id] ?? null, { settled: scoreSettled })),
  }), [condition, today, seasonYear, trainingScore, scoreSettled]);
  const rosterAccessor = rosterSort.sort ? rosterAccessors[rosterSort.sort] : null;
  const sortRoster = (list) => sortRows(list, rosterAccessor, rosterSort.sortDir);

  // Holdlinjen og "Sæt for gruppe": ryttere med eget program får dagens valg, resten deres faste valg (#9173). Én besked.
  async function applyTeam({ plans, today: calls }) {
    setBulkMsg(null);
    const { applied, failed } = await todaySaves.saveTeam(
      plans.map(({ choice, ids, effort = null }) => ({ ids, effort, ...bulkChoiceToDay(choice) })), calls);
    // #9435 "Én besked øverst": striben øverst siger det, så ingen egen besked her.
    if (failed.length === 0 || !failed.every((f) => isPreviousDateSettlingError(f))) {
      setBulkMsg(failed.length === 0
        ? { type: "ok", text: t("bulkApplied", { n: applied }) }
        : { type: "partial", text: t("bulkPartial", { applied, total: applied + failed.length, failed: failed.length }) });
    }
    return { failed: failed.map((f) => f.riderId) };
  }

  // #4522: assistent-forslagene til panelet. Ren afledning af data siden
  // allerede har (riders + planFor + smartDefaultFocus) — se
  // lib/assistantTrainingSuggestions.js for logikken (unit-testet).
  const assistantSuggestionRows = useMemo(
    () => buildAssistantSuggestions({
      riders, smartDefaultFocusByRider: smartDefaultFocus, planFor,
      hasProgram: (id) => onOwnProgram(riderWeekPlans[id], fatigueForecast.forecast?.riders?.[id]), // #9173
    }),
    [riders, smartDefaultFocus, planFor, riderWeekPlans, fatigueForecast.forecast],
  );
  const assistantNoPlanCount = useMemo(
    () => countSuggestionsWithoutPlan(assistantSuggestionRows),
    [assistantSuggestionRows],
  );
  const assistantVisibleRows = useMemo(
    () => filterAssistantSuggestions(assistantSuggestionRows, assistantOnlyNoPlan),
    [assistantSuggestionRows, assistantOnlyNoPlan],
  );
  // #4699: DE eneste id'er accept-kaldet må sende. Smart-bulk springer server-
  // side hver rytter med en egen plan over (§9.3), så et valg der indeholder
  // dem skriver 0 rækker — panelets checkboxe, tælleren og "Accept all" læser
  // alle det HER sæt, så UI og server-kontrakt ikke kan komme ud af sync.
  const assistantAcceptableIds = useMemo(
    () => new Set(acceptableSuggestionIds(assistantVisibleRows)),
    [assistantVisibleRows],
  );

  // #4522: programforslag pr. rytter-gruppe. Kun naar programmer er aabne; ryttere med
  // egen ugeplan eller som foelger en traeningsgruppe er ikke med (serveren springer dem over).
  const assistantOwnPlanIds = useMemo(() => new Set(Object.keys(riderWeekPlans ?? {})), [riderWeekPlans]);
  const assistantGroupFollowerIds = useMemo(() => new Set(groupNameByRider(trainingGroups.groups ?? []).keys()), [trainingGroups.groups]);
  const assistantProgramGroups = useMemo(
    () => (programs.enabled
      ? buildProgramSuggestionGroups({ riders, catalog: programs.catalog, ownPlanIds: assistantOwnPlanIds, groupFollowerIds: assistantGroupFollowerIds })
      : []),
    [programs.enabled, programs.catalog, riders, assistantOwnPlanIds, assistantGroupFollowerIds],
  );
  async function handleApplyAssistantProgramGroup(group) {
    setAssistantProgramMsg(null);
    const ids = acceptableGroupRiderIds(group, assistantOwnPlanIds, assistantGroupFollowerIds);
    if (ids.length === 0) return;
    const result = await programs.applyToRiders(group.programKey, ids);
    if (!result.ok) {
      const errorKey = trainNowSaveErrorKey(result.error, "programs.error");
      if (errorKey) setAssistantProgramMsg({ type: "partial", text: t(errorKey) }); // #9435: null = kun striben
      return;
    }
    const skipped = result.skipped ?? 0;
    const text = t("assistantSuggestions.programApplied", { n: result.applied ?? 0 });
    setAssistantProgramMsg({
      type: skipped > 0 ? "partial" : "ok",
      text: skipped > 0 ? `${text} ${t("assistantSuggestions.programSkipped", { n: skipped })}` : text,
    });
  }

  function handleToggleAssistantOnlyNoPlan(checked) {
    setAssistantOnlyNoPlan(checked);
    // Nulstil valget ved filter-skift — undgår at "Accept selected" tæller
    // ryttere der netop blev filtreret ud af synet.
    setAssistantSelected(new Set());
  }
  function toggleAssistantSelect(riderId) {
    // Kan serveren ikke skrive rytteren, må han ikke kunne vælges (#4699).
    if (!assistantAcceptableIds.has(riderId)) return;
    setAssistantSelected((prev) => {
      const next = new Set(prev);
      if (next.has(riderId)) next.delete(riderId);
      else next.add(riderId);
      return next;
    });
  }

  // Accept skriver via DEN EKSISTERENDE smart-bulk-sti (setPlanBulk med
  // session="smart") — nøjagtig samme kald som roster-værktøjslinjens "Smart
  // focus"-bulk-valg (handleBulkApply ovenfor). Serveren springer ryttere med
  // en eksisterende plan over uanset hvad panelet viste (§9.3,
  // docs/ASSISTANT_RULES.md) — INTET assistent-forslag overskriver en
  // managers eget valg.
  async function applyAssistantSuggestions(ids) {
    setAssistantMsg(null);
    if (ids.length === 0) return;
    const result = await setPlanBulk(ids, "training", "smart");
    // #9435 "Én besked øverst": striben øverst siger det, så ingen egen besked her.
    if (result.failed.length > 0 && result.failed.every((f) => isPreviousDateSettlingError(f))) return;
    const skippedHasPlan = result.skippedHasPlan ?? [];
    if (result.failed.length === 0) {
      const text = skippedHasPlan.length > 0
        ? `${t("bulkApplied", { n: result.applied })} ${t("bulkSmartSkippedHasPlan", { n: skippedHasPlan.length })}`
        : t("bulkApplied", { n: result.applied });
      setAssistantMsg({ type: skippedHasPlan.length > 0 ? "partial" : "ok", text });
      setAssistantSelected(new Set());
    } else {
      setAssistantMsg({
        type: "partial",
        text: t("bulkPartial", { applied: result.applied, total: ids.length, failed: result.failed.length }),
      });
      setAssistantSelected(new Set(result.failed.map((f) => f.riderId)));
    }
  }
  function handleAcceptAssistantSelected() {
    // Dobbelt-sikring: et valg kan være blevet uacceptabelt siden det blev
    // sat (fx fordi rytteren fik en plan i en anden fane).
    applyAssistantSuggestions(acceptableSelectionIds(assistantSelected, assistantVisibleRows));
  }
  function handleAcceptAssistantAll() {
    // #4699: "Accept all" = alle ACCEPTABLE synlige rækker, ikke alle synlige.
    // Før sendte den også ryttere med managerens egen plan, som serveren
    // springer over, så et fuldt planlagt hold fik "Updated 0 riders".
    applyAssistantSuggestions([...assistantAcceptableIds]);
  }

  const racingTodayFor = (riderId) => racingToday[riderId] != null;

  // Overblikket (aendring 1). Samme riders/planFor/condition som resten af
  // siden; ingen nye kald.
  const overview = buildOverview({
    riderIds: riders.map((r) => r.id),
    hasDay: (id) => onProgram(id) || !!dayPlanFor(id)?.focus, // #9173: programmet er også en dag
    isRacing: racingTodayFor,
    dayType: (id) => {
      const plan = dayPlanFor(id);
      return plan?.focus ? dayTypeForProgram(plan) : null;
    },
    fatigue: (id) => condition[id]?.fatigue ?? null,
  });
  const riderByIdMap = new Map(riders.map((r) => [r.id, r]));
  // #6110 S26: forslagene afledes af samme condition/plan/loeb som resten af siden.
  // Efter "Train now"/afregning er dagen laast (todayRun): kortet staar ikke
  // og tilbyder en aendring der ville ramme i morgen, ikke i dag.
  // Holdtabellen B staar hele dagen med flaget (ogsaa efter "Train now"); kortet
  // og assistentens bud kun foer dagen er laast.
  const decisionFlagOn = training.decisionCard === true;
  const decisionCardOn = decisionFlagOn && !runGate.trainedToday;
  const decisionAll = decisionCardOn
    ? buildAllDecisions({
      // riders er utypet (never) i checkJs; samme any-graense som resten af siden.
      riderIds: /** @type {Array<{ id: string }>} */ (riders).map((r) => r.id),
      condition: (id) => conditionToday(condition[id] ?? {}, choiceFor(id), forecastFor(id)),
      isRacing: racingTodayFor,
      isInjured: (id) => injuryTimeLeft(condition[id], today).count > 0,
      // En rytter med egen ugeplan eller i en traeningsgruppe styres dér: en
      // dag skrevet i holdets plan ville tabe til hans egen dag, saa ingen forslag.
      isEasyDay: (id) => {
        if (assistantOwnPlanIds.has(id) || assistantGroupFollowerIds.has(id)) return true;
        const plan = planFor(id);
        const type = plan?.focus ? dayTypeForProgram(plan) : null;
        return type === "rest" || type === "recovery";
      },
    })
    : [];
  const decisionRows = decisionAll.slice(0, MAX_DECISION_SUGGESTIONS).map((s) => {
    const r = /** @type {{ firstname?: string, lastname?: string } | undefined} */ (riderByIdMap.get(s.riderId));
    return { ...s, name: `${r?.firstname ?? ""} ${r?.lastname ?? ""}`.trim() };
  });
  // A2 (ejer-go 23/9): EN guld-knap der skifter med situationen og aldrig står
  // grå. #3643/PR #5552: dayClose-gaten gælder på alle flader og bor derfor i
  // primaryActionFor, ét sted.
  const primaryAction = primaryActionFor({
    needsDay: 0,
    trainedToday: runGate.trainedToday,
    enabled,
    dayClose: runGate.dayClose,
  });
  const runnable = canRunToday({ trainedToday: runGate.trainedToday, enabled, dayClose: runGate.dayClose });
  // #2819/#5485: turens trin 2 peger på det tryk der KØRER dagen (se
  // getTrainingTourSteps). Ét anker ad gangen: guld-knappen, "Run now" eller
  // statuslinjen.
  const tourTarget = tourRunTarget(primaryAction, runnable);
  // #7741: bonussen kan kun tjenes ved et oejeblikkeligt Traen nu-tryk, saa turen naevner den kun naar begge er tilgaengelige.
  const bonusSwitchOn = useTrainNowBonusEnabled();
  const trainingTourSteps = useTrainingTourSteps(t, tourTarget, dayClose != null, bonusSwitchOn && trainNow.status.instant === true);
  const runTodayLabel = trainNow.running ? t("trainNow.running")
    : running || trainNow.pressing || trainNowChecking ? t("loading")
    : trainNow.status.enabled ? t("trainNow.button") : (dayClose ? t("runDayNow") : t("trainToday"));
  // #6123: "Back to team program" på Today-rækken. Fjerner begge lag, kun dem
  // rytteren faktisk har: ugeplan-override først, så den egne dag.
  async function handleResetToTeamProgram(riderId) {
    const own = hasOwnProgram({ weekDays: riderWeekPlans[riderId], plan: planFor(riderId) });
    if (own.week) {
      const result = await clearRiderWeekPlan(riderId);
      if (!result?.ok) return { ok: false, error: result?.error || "failed" };
    }
    if (own.plan) {
      const result = await clearPlan(riderId);
      if (!result?.ok) return { ok: false, error: result?.error || "failed" };
    }
    // #9173: et valg, der kun gælder i dag, ville ellers stå over holdets program resten af dagen.
    return todaySaves.dropToday([riderId]);
  }

  // Rytterens ugeplan + profil-linket, inde i kortet (A3). Clarity: klik på
  // navnet sendte spilleren ud på profilen og straks tilbage (quickbacks).
  function riderCardFooter(riderId) {
    const rider = riderByIdMap.get(riderId);
    if (!rider) return null;
    const hasOwn = riderWeekPlans[riderId] != null;
    const injury = injuryTimeLeft(condition[riderId], today);
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="font-data text-3xs font-semibold uppercase tracking-[.09em] text-cz-3">{t("card.weekPlan")}</div>
          <div className="text-[13px] text-cz-1">{hasOwn ? t("card.ownPlan") : t("card.followsTeam")}</div>
          <button
            type="button"
            onClick={() => openOwnPlan(riderId)}
            className="mt-0.5 inline-flex items-center gap-0.5 text-xs font-medium text-cz-accent-t hover:underline"
          >
            {hasOwn ? t("card.editOwnPlan") : t("card.giveOwnPlan")}
            <ChevronRightIcon size={12} aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <RiderBadges badges={[
            rider.is_academy && "academy",
            !rider.is_academy && retirementRiskBadgeKey(rider, seasonYear),
            !rider.is_academy && contractExpiringBadgeKey(rider, activeSeasonNumber),
            injury.count > 0 && "injured",
          ]} />
        </div>
        <RiderLink id={riderId} className="inline-flex min-h-11 items-center gap-0.5 text-xs font-medium text-cz-accent-t hover:underline">
          {t("card.profile")}
          <ChevronRightIcon size={12} aria-hidden="true" />
        </RiderLink>
      </div>
    );
  }

  function receiptRowsFor(riderId) {
    const rider = riderByIdMap.get(riderId);
    if (!rider) return null;
    // #7947: "x / y XP" i stedet for procent, kun når serveren sender xp_bar (XP tændt).
    return withXpLines(focusAbilityReceipt(dayPlanFor(riderId)?.focus, {
      abilities: rider.abilities,
      progress: progress[riderId],
      capped: capped[riderId],
      seasonGains: seasonGainsByRider[riderId] ?? null,
      progressBefore: receiptRowByRider[riderId]?.progress_before ?? null,
      gainsToday: receiptRowByRider[riderId]?.gains ?? null,
      gainPercentToday: receiptRowByRider[riderId]?.gain_percent,
      gainDay: receiptDay,
    }), riderXpBars(training.xpBar, riderId), dayXpByAbility(receiptRowByRider[riderId]?.activities));
  }
  function seasonPointsFor(riderId) {
    const gains = seasonGainsByRider[riderId];
    if (!gains) return null;
    return Object.values(gains).reduce((sum, n) => sum + (Number(n) > 0 ? Number(n) : 0), 0);
  }
  const seasonDaysElapsed = history.seasonState === SEASON_RECEIPT_RUNNING ? (history.seasonRuns?.length ?? null) : null;
  function riderTypeLine(rider) {
    if (!rider?.primary_type) return null;
    return rider.secondary_type && rider.secondary_type !== rider.primary_type
      ? `${tTypes(`types.${rider.primary_type}`)}/${tTypes(`types.${rider.secondary_type}`)}`
      : tTypes(`types.${rider.primary_type}`);
  }

  // #5933: "Fatigue tonight: approx. X" i rytterkortet (desktop + telefon).
  function renderForecast(riderId) {
    const entry = forecastFor(riderId);
    return entry ? <FatigueForecast entry={entry} settled={fatigueForecast.settled} /> : null;
  }

  // Desktop-kortet (A3): den samme komponent som telefonens låste variant
  // (#5458), foldet ud lige under rækken.
  function renderRiderCard(riderId, detailId) {
    const rider = riderByIdMap.get(riderId);
    if (!rider) return null;
    const cond = condition[riderId] ?? {};
    const injury = injuryTimeLeft(cond, today);
    const injuryMsg = injury.count > 0 ? injuryBadgeMessage(injury) : null;
    const riderScore = scoreVisible ? trainingScore?.[riderId] ?? null : null;
    const age = ageForSeason(rider.birthdate, seasonYear);
    return (
      <div className="max-w-[880px] overflow-hidden rounded-cz border border-cz-border">
        <TrainingMobileRiderCard
          id={detailId}
          riderId={phoneTodayView ? riderId : undefined}
          name={`${rider.firstname} ${rider.lastname}`}
          meta={[riderTypeLine(rider), age != null ? `${t("colAge")} ${age}` : null].filter(Boolean).join(" · ")}
          form={cond.form ?? null}
          fatigue={cond.fatigue ?? null}
          injuryLabel={injuryMsg ? t(injuryMsg.key, { days: injuryMsg.days, ...(injuryMsg.date ? { date: formatDate(injuryMsg.date, "short") } : {}) }) : null}
          dayLabel={dayWord(dayPlanFor(riderId), onProgram(riderId), t)}
          receiptRows={receiptRowsFor(riderId)}
          countsFor={countsForRole(DISPLAY_RECIPES, rider.primary_type, rider, capped[riderId] ?? [])}
          roleLabel={rider.primary_type ? tTypes(`types.${rider.primary_type}`) : null}
          pacePerWeek={pacePerWeek({ gainedPoints: seasonPointsFor(riderId), daysElapsed: seasonDaysElapsed })}
          seasonPoints={seasonPointsFor(riderId)}
          onChangeDay={todayOff(riderId) ? null : () => setFocusPanelRiderId(riderId)}
          changeDisabled={savingIds.has(riderId) || bulkApplying || todayWaits(riderId)}
          changeLabel={t("card.changeDay")}
          score={scoreVisible ? scoreCellFor(riderId) : null}
          scoreSpark={riderScore?.spark ? [...riderScore.spark] : null}
          scoreAria={t("score.sparkAria", { name: `${rider.firstname} ${rider.lastname}` })}
          footer={riderCardFooter(riderId)}
          forecast={renderForecast(riderId)}
        />
      </div>
    );
  }

  // ── #5485: sidens ene guld-knap (A2) ──────────────────────────────────────
  // Ingen knap når dagen er kørt eller ikke kan køres: så står statuslinjen
  // alene (sidehovedets undertitel + overblikkets femte celle). Mens
  // assistentens panel er åbent bærer dets "Accept selected" sidens gold
  // (#4522), så denne dæmpes til secondary.
  const showHeaderTrainingActions = activeTab !== "weekplan";
  // Spor 9 (ejer 5/12): the lock line shows on every tab, Program included, so the
  // tabs stand in the same place without an empty gap. Program still has no Train
  // now (one gold button per view); the line only says what the day's lock does.
  const showTrainNowExplanation = primaryAction.kind === "run";
  // #2819/#5485: tour-ankeret sidder på det tryk der KØRER dagen (tourTarget).
  // Wrapper-span frem for data-tour på <Button>, så ankeret overlever uanset om
  // Button videresender data-*.
  const tourAnchor = (target) => (tourTarget === target ? "training-run-today" : undefined);
  const primaryButton = primaryAction.kind === "none" ? null : (
    <span className="inline-flex gap-2">
      <span data-tour={tourAnchor("primary")} className="inline-flex">
        <Button
          type="button"
          // #5932: Program-fanen har ingen egen guld-knap længere ("Put on" er et valg).
          // Spor 9 (ejer 5/12): Program shows Train now too, but as a secondary button, so
          // Program keeps its own single gold button (Save plan), the lock line under the
          // header names a button that is there, and the header is the same on every tab.
          variant={assistantPanelOpen || !showHeaderTrainingActions ? "secondary" : "primary"}
          size="sm"
          onClick={handleRunToday}
          // Kun optaget mens kørslen eller en mængde-ændring står på; ellers er
          // knappen aldrig grå (Clarity: den grå "Train today" var en af sidens
          // største kilder til døde klik).
          disabled={running || trainNow.pressing || trainNowChecking || trainNow.running || bulkApplying}
          loading={trainNow.running && primaryAction.kind === "run"}
          // min-h-11 = #1602's 44px tryk-mål på telefonen. Spor 9 (ejer 5/12): a small
          // button in the header's top right corner, as on a computer.
          className={isMobile ? "min-h-11" : ""}
          data-testid="training-primary"
        >
          {runTodayLabel}
        </Button>
      </span>
    </span>
  );

  // #4522/#5485: assistentens forslags-panel. Samme panel på alle flader;
  // kun stedet det åbnes fra er forskelligt.
  const assistantPanel = assistantPanelOpen ? (
    <div ref={assistantPanelRef}>
      <AssistantSuggestionsPanel
        rows={assistantSuggestionRows}
        visibleRows={assistantVisibleRows}
        noPlanCount={assistantNoPlanCount}
        onlyWithoutPlan={assistantOnlyNoPlan}
        onToggleOnlyWithoutPlan={handleToggleAssistantOnlyNoPlan}
        selected={assistantSelected}
        onToggleSelect={toggleAssistantSelect}
        onAcceptSelected={handleAcceptAssistantSelected}
        onAcceptAll={handleAcceptAssistantAll}
        onDismiss={handleDismissAssistantPanel}
        busy={bulkApplying}
        message={assistantMsg}
        acceptableCount={assistantAcceptableIds.size}
        programGroups={assistantProgramGroups}
        programCatalog={programs.catalog}
        onApplyProgramGroup={handleApplyAssistantProgramGroup}
        programBusy={programs.busy}
        programMessage={assistantProgramMsg}
      />
    </div>
  ) : null;

  const bulkMsgNode = bulkMsg && (
    <span
      role="status"
      className={`text-xs ${bulkMsg.type === "ok" ? "text-cz-success" : bulkMsg.type === "partial" ? "text-cz-warning" : "text-cz-danger"}`}
    >
      {bulkMsg.text}
    </span>
  );

  // ── #5932: Program-fanens tre under-faner (ejer-godkendt mockup 1/10) ─────
  // Plan: EET kort med "Plan for" + "Fatigue tonight" i top-raekken. For holdet
  // er "Whole day" den gamle ugeplan (samme kladde/gem som foer);
  // for en rytter hans 35 felter eller hans egen intensitets-uge.
  // Week plan- og Individual weekly plans-kortene er vaek her; ryttere med egen
  // plan staar som chips. (#6030: den gamle flag-fra-fane er slettet.)
  function renderProgramTab() {
    if (trainingW1) return ( // #7947 W1 v2: samme data og kladder som R5, ejerens ugeplan-design
      <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><ProgramWeekV2 riders={riders} weekdays={WEEKDAY_KEYS} todayWeekday={todayWeekday} todayLocked={trainNow.status.locked && !trainNow.status.settled}
        riderWeekPlans={riderWeekPlans} programs={programs} groups={trainingGroups} forecast={fatigueForecast.forecast} fatigueRules={fatigueRules}
        catalogV3={catalogV3} effortLevels={training.effortLevels === true} mobile={isMobile} onClearRider={clearRiderWeekPlan}
        drafts={programR5Drafts} onDrafts={setProgramR5Drafts} onOpenGroups={() => setTab("groups")}
        rotationDrafts={rotationDrafts} setRotationDrafts={setRotationDrafts} weekDrafts={weekBlockDrafts} setWeekDrafts={setWeekBlockDrafts}
        request={r5ProgramRequest} onRequestHandled={clearR5ProgramRequest} /></I18nReadyGate>
    );
    return (
      <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><ProgramR5 riders={riders} weekdays={WEEKDAY_KEYS} todayWeekday={todayWeekday} todayLocked={trainNow.status.locked && !trainNow.status.settled}
        riderWeekPlans={riderWeekPlans} programs={programs} groups={trainingGroups} forecast={fatigueForecast.forecast} fatigueRules={fatigueRules}
        catalogV3={catalogV3} effortLevels={training.effortLevels === true} actionsEl={programR5Actions} mobile={isMobile} onClearRider={clearRiderWeekPlan}
        drafts={programR5Drafts} onDrafts={setProgramR5Drafts}
        rotationDrafts={rotationDrafts} setRotationDrafts={setRotationDrafts} weekDrafts={weekBlockDrafts} setWeekDrafts={setWeekBlockDrafts}
        request={r5ProgramRequest} onRequestHandled={clearR5ProgramRequest} /></I18nReadyGate>
    );
  }

  // Sidehoved-status (T2 PageHeader subtitle) — samme 3 tilstande som før, nu i
  // ÉT sted i stedet for inline i JSX'en. Ren tekst/farve-mapping, ingen ny logik.
  // #5485 (rettet 23/9, #1936): telefonen har ingen statuscelle i overblikket,
  // så sidehovedets statuslinje siger på telefonen også at ændringer nu gælder
  // fra i morgen (tickModelDone i fuld længde som title). Desktop har samme
  // linje i overblikkets statuscelle.
  const headerStatus = todayRun
    ? (
      <>
        <span className="text-cz-success font-medium">{trainedTodayLabel()}</span>
        {phoneLayout && !raceBeforeTraining && (
          <span className="block text-cz-3" title={t("tickModelDone")} data-testid="training-tick-model-note">
            {t("overview.changesTomorrow")}
          </span>
        )}
      </>
    )
    : !enabled
      ? <span className="italic">{t("disabledNote")}</span>
      // #4847: naar loebsdags-ticket er on, koerer programmet af sig selv naar dagens
      // sidste loeb er lukket. Én KORT linje paa fladen; prosaen bor i help.json
      // (feedback "kort paa fladen, manualer i Hjaelp", ejer 20/8).
      : dayClose && !dayClose.open
        ? t("dayClose.waiting", { hour: dayClose.opensAtHour ?? 20 })
        : dayClose
          ? t("dayClose.ready")
          : t("notTrainedYetToday");

  // #7947: R5-fanens data og handlinger = sidens egne (samme gemme-flow, Train now, assistent).
  const r5Today = {
    riders, loading: ridersLoading, phone: phoneLayout, seasonYear, activeSeasonNumber, today, todayWeekday, condition, planFor, riderWeekPlans,
    settledToday: todayRowByRider, // #7947 Codex P2: koerte felter fra kvitteringen, ikke fra planen
    settledGameDays: /** @type {{ expected_game_days?: number[] | null } | null} */ (todayRun)?.expected_game_days ?? null, // #8533 Codex P2: felt = datoens loebsdag, ikke kvitteringens raekkefoelge
    racingToday, forecast: fatigueForecast.forecast, programAssigned: programs.assigned, programCatalog: programs.catalog ?? [], groups: trainingGroups.groups ?? [],
    fatigueDays70: training.fatigueDays70, smartDefaultFocus, trainedToday: runGate.trainedToday, savingIds, pendingChoices, bulkApplying, justSaved: lingerIds,
    planError: planActionError, runError, decisionRows: decisionCardOn ? decisionRows : null, fatigueRules: fatigueRules.data, assistantPanel, bulkMessage: bulkMsgNode,
    onPlan: handlePlanChange, onTeam: applyTeam, onPickSession: setFocusPanelRiderId, onReset: handleResetToTeamProgram, onClearPlan: handleClearPlan,
    todayChoices, todayDate: todayChoices.date, onToday: handleTodayChange, // #9173
    overrideStatus: todayChoices.enabled && todayChoices.today ? { recent: todayChoices.recent } : null, // #8592
    onOpenPlan: openOwnPlan, onOpenPrograms: () => setSub("programs"), onEditFatigueRule: openFatigueRule,
    week: trainingWeek.week, onEditWeekday: openProgramWeekday, // #8580
    onWeekChanged: reloadDays, // #8592
    onOpenAssistant: handleOpenAssistantPanel, renderCard: renderRiderCard,
    effortLevels: training.effortLevels === true, // #7947 PR 3: Let/Mellem/Haard (training_effort_levels)
  };

  if (isLoading) {
    return (
      <div className="mx-auto max-w-[1600px]">
        <PageHeader title={t("title")} />
        <PageLoader />
      </div>
    );
  }

  // Spor 9 (5/12): the first read failed. Say so, instead of "training is paused".
  if (training.loadError) {
    return (
      <div className="mx-auto max-w-[1600px]">
        <PageHeader title={t("title")} />
        <ErrorState
          title={t("pageLoadError")}
          description={t("pageLoadErrorBody")}
          action={<Button variant="secondary" size="sm" onClick={() => training.refresh()}>{t("dailyReceipt.retry")}</Button>}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1600px]">
      <OnboardingTour pageKey="training" steps={trainingTourSteps} />
      <PageHeader
        title={t("title")}
        subtitle={headerStatus}
        // #5485 (A2): sidens ENE guld-knap. På en smal telefon står den i fuld
        // bredde under sidehovedet (44 px tryk-mål), ellers her. "Get
        // suggestions from the assistant" er flyttet til tabellens
        // værktøjslinje, så sidehovedet kun bærer den ene handling.
        // Spor 9 (ejer 5/12): on the phone the button sits small in the title row's right
        // corner too, and the row keeps the 44 px tap height on every tab, so the tabs
        // stand still.
        // W1's Program shows the same button as a secondary one (see the variant above).
        actions={showHeaderTrainingActions || trainingW1
          ? primaryButton
          : <span ref={setProgramR5Actions} />}
        actionsInTitleRow={isMobile}
      />

      <TrainNowNote status={trainNow.status} result={trainNow.result} error={trainNow.error} bonusOn={bonusSwitchOn} showExplanation={showTrainNowExplanation} className="mb-3" />
      {trainNowMomentOpen && <Suspense fallback={null}><TrainNowMoment open onClose={() => setTrainNowMomentOpen(false)}
        onOpenReport={() => { setTrainNowMomentOpen(false); setReportKey((k) => k + 1); setTab("report"); }} runs={receiptRuns} roster={riders}
        seasonYear={seasonYear} tickDate={trainNow.status.tickDate} result={trainNow.result} /></Suspense>}
      <RaceSessionNote forecast={fatigueForecast.forecast} className="mb-3" />
      {/* #6740: the press locks every rider for today, so a race below the start floor
          can no longer be topped up and the team will not start. Asked once, here. */}
      <Modal
        open={confirmTrainNow}
        onClose={() => setConfirmTrainNow(false)}
        size="sm"
        title={t(instantOnly ? "trainNow.confirm.titleInstant" : trainNow.status.shortRaces.every((r) => r.startsShort) ? "trainNow.confirm.titleShort" : "trainNow.confirm.title")}
        closeLabel={t("trainNow.confirm.cancel")}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirmTrainNow(false)}>{t("trainNow.confirm.cancel")}</Button>
            <Button variant="primary" data-testid="training-train-now-confirm"
              onClick={async () => {
                setConfirmTrainNow(false);
                // #6740: the yes covers exactly the races this dialog showed; a new short
                // race since then comes back as 409 and the dialog opens again.
                const pressed = await trainNow.press({ confirmedShortRaceIds: trainNow.status.shortRaces.map((r) => r.id) });
                if (pressed?.error === "short_races_confirm") setConfirmTrainNow(true);
                if (pressed?.ok) setTrainNowMomentOpen(true); // #8363
              }}>
              {t(instantOnly ? "trainNow.confirm.goNow" : "trainNow.confirm.go")}
            </Button>
          </>
        )}
      >
        {trainNowInstantConfirm(trainNow.status) && (
          <p className={trainNow.status.shortRaces.length ? "mb-2" : ""} data-testid="training-train-now-confirm-instant">{t("trainNow.confirm.bodyInstant")}</p>
        )}
        <ul className="space-y-1.5" data-testid="training-train-now-confirm-list">
          {trainNowWarnings(trainNow.status).map((w) => (
            <li key={`${w.key}:${w.params.race}`}>{t(w.key, w.params)}</li>
          ))}
        </ul>
      </Modal>

      {/* #5485: fanerne hedder Today / Week plan / Development / Report.
          Tallet ved Today er antallet af ryttere der mangler en dag.
          `fit` (rettet 23/9): alle fire faner står helt på 360-390 px; uden den
          blev "Report"/"Rapport" skåret af. Den kanoniske fane-komponent, kun
          luften mellem fanerne er strammet på telefonen (tabsStyles.js). */}
      <Tabs value={activeTab} onChange={setTab} className="mt-1">
        <TabList label={t("title")} className="mb-3" fit>
          <Tab value="today">
            {t("tabs.today")}
            {titlesTabCounts && overview.needsDay.length > 0 && <TabCount value={overview.needsDay.length} />}
            {!titlesTabCounts && overview.needsDay.length > 0 && (
              <span className="ms-1 font-data text-2xs tabular-nums text-cz-3">{overview.needsDay.length}</span>
            )}
          </Tab>
          <Tab value="weekplan">{t("tabs.program")}</Tab>
          {trainingW1 && <Tab value="groups">{t("groups.section_groups")}</Tab>}
          <Tab value="development">{t("tabs.development")}</Tab>
          <Tab value="report">{t("tabs.report")}</Tab>
        </TabList>

      <TabPanel value="today">
        <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><Suspense fallback={<TabFallback />}><TodayR5Lazy r5={r5Today} /></Suspense></I18nReadyGate>
      </TabPanel>

      {/* #5485 (aendring 6): fanen Week plan — holdets plan og hver rytters
          egen plan i ét gitter, valgt med "Plan for". Ingen nye API-kald:
          weekPlan/riderWeekPlans kommer fra useTraining som før. */}
      <TabPanel value="weekplan">
        <Suspense fallback={<TabFallback />}>
          {renderProgramTab()}
        </Suspense>
      </TabPanel>
      {trainingW1 && <TabPanel value="groups">{/* #7947 W1 v2 (#8686): grupperne i deres egen fane */}
        <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><Suspense fallback={<TabFallback />}><GroupsTabV2 riders={riders} riderWeekPlans={riderWeekPlans}
          programs={programs} groups={trainingGroups} fatigueRules={fatigueRules} mobile={isMobile}
          setDrafts={setProgramR5Drafts} setRotationDrafts={setRotationDrafts} setWeekDrafts={setWeekBlockDrafts}
          onOpenWeek={(s) => { setR5ProgramRequest((prev) => ({ kind: s.kind, id: s.id, n: (prev?.n ?? 0) + 1 })); setTab("weekplan"); }} /></Suspense></I18nReadyGate>
      </TabPanel>}

      {/* #3721: Development-fanen — én række pr. rytter i truppen: navn+alder,
          udviklings-glyffen (DevelopmentGlyph, FAST 0-99-skala), tallene
          "now · lo-hi · loft", og den SAMME FocusOpenButton/FocusPanel-mutation
          som Train today's roster-række bruger (ingen ny fokus-logik). Estimatet
          kommer fra useScouting (POST /api/scouting/estimates, samme kilde som
          spejder-fladerne) — egne ryttere er altid et bånd, så der er ingen
          scout-knap eller slots-tilstand at vise her. */}
      <TabPanel value="development">
        <Suspense fallback={<TabFallback />}>
        <DevelopmentXpSwitch runs={receiptRuns} roster={ridersLoading ? null : riders} onChangeFocus={setFocusPanelRiderId} focusOff={todayOff} estimateFor={estimateFor} seasonGains={seasonGainsByRider} racingToday={racingToday} ageFor={(id) => { const r = /** @type {any[]} */ (riders).find((/** @type {any} */ x) => x.id === id); return r ? ageForSeason(r.birthdate, seasonYear) : null; }}>
        {/* #6025 (ejer-valg A 1/10): saesonens fremgang staar oeverst her
            i stedet for i Today-tabellen. Samme tal og samme kvittering. */}
        {!ridersLoading && (
          <SeasonOverview
            note={(history.seasonState === SEASON_RECEIPT_NOT_STARTED || history.seasonState === SEASON_RECEIPT_NO_DAYS) && history.seasonStart
              ? t(SEASON_RECEIPT_NOTE_KEY[history.seasonState], { date: formatDate(history.seasonStart) })
              : null}
            rows={sortRoster(riders).map((rider) => ({
              id: rider.id,
              name: `${rider.firstname} ${rider.lastname}`,
              sub: riderTypeLine(rider),
              seasonPoints: seasonPointsFor(rider.id),
              receipt: receiptRowsFor(rider.id),
              gainedToday: todayGainsByRider[rider.id] ?? 0,
            }))}
          />
        )}
        {ridersLoading ? (
          // #4160: samme regel som roster-tabellen — skelet mens truppen
          // hydrerer, aldrig et falsk "ingen ryttere".
          <Card className="p-5">
            <SkeletonLines lines={10} />
          </Card>
        ) : riders.length === 0 ? (
          <EmptyState icon={<TeamIcon size={26} aria-hidden="true" />} title={t("noRiders")} />
        ) : (
          <Card className="p-0 overflow-hidden">
            <div className="divide-y divide-cz-border">
              {riders.map((rider) => {
                const age = ageForSeason(rider.birthdate, seasonYear);
                const estimate = estimateFor(rider.id);
                const plan = dayPlanFor(rider.id);
                const busy = savingIds.has(rider.id) || bulkApplying || todayWaits(rider.id);
                const hasBand = estimate && estimate.now != null && estimate.prog
                  && Number.isFinite(estimate.prog.lo) && Number.isFinite(estimate.prog.hi);
                const estimateView = potentialViewOf(estimate); // #6110: tal + ord
                // Tester-feedback 20/8 (#3798): rollen skal stå PÅ rækken —
                // uden den skal spilleren gætte hvilken evne tallene gælder.
                // estimate.role er båndets egen nøgle (backend, samme payload
                // som tallene) og kan derfor aldrig pege på en anden rolle end
                // den der faktisk er prognosticeret; primary_type er kun
                // fallback for rækker uden bånd endnu.
                const roleKey = estimate?.role ?? rider.primary_type ?? null;
                const roleLabel = roleKey ? tTypes(`types.${roleKey}`) : null;
                return (
                  <div key={rider.id} className="flex flex-wrap items-center gap-4 px-4 py-[13px] sm:px-5">
                    <div className="min-w-[160px] flex-1">
                      <RiderLink id={rider.id} className="text-[13.5px] font-medium text-cz-1 hover:text-cz-accent transition-colors">
                        {rider.firstname} {rider.lastname}
                      </RiderLink>
                      <div className="mt-0.5 font-data text-3xs uppercase tracking-wider text-cz-3">
                        {age != null
                          ? (roleLabel
                            ? t("development.ageRoleLine", { age, role: roleLabel })
                            : t("development.ageLine", { age }))
                          : (roleLabel ?? "—")}
                      </div>
                    </div>

                    <div className="min-w-[180px] max-w-[260px] flex-1">
                      {estimate === undefined ? (
                        <span className="text-cz-3 text-xs">{t("loading")}</span>
                      ) : estimateView ? (
                        <>
                          <DevelopmentGlyph now={estimate.now ?? riderOverallRating(rider)} estimate={potentialViewValue(estimateView)} />
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {roleLabel ? <span className="font-data uppercase tracking-wider text-3xs text-cz-1">{roleLabel}</span> : null}
                            <span className="font-mono tabular-nums text-2xs text-cz-2">{estimate.now ?? riderOverallRating(rider) ?? "—"}</span>
                            <PotentialEstimate view={estimateView} />
                          </div>
                        </>
                      ) : estimate?.academyPrognosis ? (
                        // Ejer 4/12: de to tal får hver sin overskrift, som på Trup.
                        <div className="flex items-start gap-4">
                          <div>
                            <div className="font-data text-3xs uppercase tracking-wider text-cz-3">{t("developmentXp.colRating")}</div>
                            <span className="font-mono tabular-nums text-[13px] text-cz-1">{riderOverallRating(rider) ?? "—"}</span>
                          </div>
                          <div>
                            <div className="font-data text-3xs uppercase tracking-wider text-cz-3">{t("developmentXp.colTop")}</div>
                            <AcademyPrognosisCell prognosis={estimate.academyPrognosis} />
                          </div>
                        </div>
                      ) : hasBand ? (
                        <>
                          <DevelopmentGlyph now={estimate.now} progLo={estimate.prog.lo} progHi={estimate.prog.hi} loft={developmentXp ? null : estimate.loft} />
                          <div className="mt-1 font-mono tabular-nums text-2xs text-cz-2">
                            {roleLabel ? (
                              <span className="font-data uppercase tracking-wider text-3xs text-cz-1 me-1.5">{roleLabel}</span>
                            ) : null}
                            {/* #8476: under XP intet loft, og ét tal naar intervallet er ét tal. */}
                            {developmentXp && estimate.prog.lo === estimate.prog.hi
                              ? t("development.numbersSingle", { now: estimate.now, value: estimate.prog.lo })
                              : !developmentXp && Number.isFinite(estimate.loft)
                              ? t("development.numbers", { now: estimate.now, lo: estimate.prog.lo, hi: estimate.prog.hi, loft: estimate.loft })
                              : t("development.numbersNoLoft", { now: estimate.now, lo: estimate.prog.lo, hi: estimate.prog.hi })}
                          </div>
                        </>
                      ) : (
                        <div className="flex items-center gap-2">
                          {/* #5321: rytteren uden prognose-bånd viste her et
                              uvægtet snit af ALLE evner — et helt andet tal end
                              den rating Mit hold, rytterprofilen, auktionerne og
                              ønskelisten viser for samme rytter. Nu er det den
                              samme rating som alle andre steder. */}
                          <span className="font-mono tabular-nums text-2xs text-cz-1">{riderOverallRating(rider) ?? "—"}</span>
                          <span className="text-cz-3 text-3xs italic">{t("development.noForecastYet")}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex-none">
                      <FocusOpenButton
                        rider={rider}
                        plan={plan}
                        hasProgram={onProgram(rider.id)}
                        busy={busy}
                        smartFocus={smartDefaultFocus[rider.id]}
                        error={planActionError?.riderId === rider.id ? planActionError.error : null}
                        onOpen={todayOff(rider.id) ? null : () => setFocusPanelRiderId(rider.id)}
                        t={t}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        )}
        </DevelopmentXpSwitch>
        </Suspense>
      </TabPanel>

      {/* #5485: Report samler dagens rapport og historikken (før fanen History).
          Gårsdagens kvittering, dagens historie og rapport-tabellen stod før
          øverst på Train today og skubbede truppen ned under folden. */}
      <TabPanel value="report">
        <Suspense fallback={<TabFallback />}>
        {/* #6030: training_daily_receipt er on for alle (1/10); den gamle
            rapport-gren (legacy-tabellen + gaarsdagens fold-ud) er slettet. */}
        {/* #7627: XP-rapporten kun bag XP-kontakten eller preview ?xpreport=on; ellers uaendret. */}
        <XpReportSwitch key={reportKey} runs={receiptRuns} roster={ridersLoading ? null : riders} trainingScore={trainingScore} loading={history.loading} error={history.error} onRetry={history.refresh}>
        <TrainingHistory history={{ ...history, runs: receiptRuns }} trainingScore={trainingScore} condition={condition} today={today} roster={ridersLoading ? null : riders} />
        </XpReportSwitch>
        <TrainingMoment latestRun={latestRun} isToday={latestIsToday} progressByRider={progress} pastRuns={pastRuns} xp={developmentXp} />
        </Suspense>
      </TabPanel>
      </Tabs>

      {/* #3721: fokus-panelet. Ét ad gangen, uden for tabellen (Modal
          portaler selv), så rosterets sticky-kolonner og vandrette scroller
          ikke kan klippe det. `perSeason` sendes bevidst ikke: trin 4 (#3741)
          er ikke merget, og panelet udelader kolonnen frem for at vise et
          opfundet tal. */}
      <FocusPanel
        open={!!focusPanelRider}
        onClose={() => setFocusPanelRiderId(null)}
        rider={focusPanelRider}
        // Ejer-krav 14/8: samme badge-sæt som rosterets Status-kolonne, via de
        // samme komponenter. Panelet må ikke opfinde sin egen status-visning.
        badges={
          focusPanelRider
            ? [
                focusPanelRider.is_academy && "academy",
                injuryTimeLeft(condition[focusPanelRider.id], today).count > 0 && "injured",
              ]
            : []
        }
        focus={focusPanelPlan?.focus ?? null}
        intensity={focusPanelPlan?.intensity ?? "normal"}
        trainability={focusPanelRider ? trainability[focusPanelRider.id] ?? null : null}
        assistantFocus={focusPanelRider ? smartDefaultFocus[focusPanelRider.id] ?? null : null}
        saving={savingIds.has(focusPanelRiderId)}
        error={planActionError?.riderId === focusPanelRiderId ? planActionError.error : null}
        onSave={handleFocusPanelSave}
        onClear={focusPanelRiderId && onProgram(focusPanelRiderId) ? null : handleFocusPanelClear}
      />
    </div>
  );
}
