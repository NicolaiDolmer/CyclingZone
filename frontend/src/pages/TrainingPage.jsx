import AcademyPrognosisCell from "../components/rider/AcademyPrognosisCell";
import PotentialEstimate from "../components/rider/PotentialEstimate";
import { potentialViewOf, potentialViewValue } from "../lib/potentialEstimateDisplay";
// TrainingPage — daglig træning (#1305).
//
// Viser holdets træningsprogrammer (fokus + intensitet per rytter) + dagens
// kørsel-knap (med konsistens-bonus) + rapport fra seneste kørsel.
// Rytterliste hentes fra Supabase (samme kilde som TeamPage) da det er holdets
// egne ryttere vi træner. Condition/progress/todayRun serveres fra useTraining.

import { useState, useEffect, useMemo, useRef, useCallback, Fragment, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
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
import { TRAINING_INTENSITIES, injuryTimeLeft, injuryBadgeMessage, WEEKDAY_KEYS, weekdayKeyForDate } from "../lib/training.js";
import { groupRidersByType, UNTYPED_KEY } from "../lib/trainingRoster.js";
import {
  // #5319: v3-sessionerne GENKENDES altid (inert med flaget off); listerne er flag-styrede.
  SESSION_INTENSITY_V3 as SESSION_INTENSITY,
  sessionsByLevelFor,
  dayTypeForProgram,
  sessionForProgram,
  DAY_TYPES_WITHOUT_SESSION,
  TRAINING_LEVELS,
  SKILL_SESSIONS,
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
import { readTour } from "../lib/onboardingTour.js";
import { useSortState, sortRows } from "../lib/useTableSort.js";
import {
  PageHeader, Card, Button, Select, Checkbox,
  PageLoader, EmptyState, ErrorState, Skeleton, SkeletonLines, ChevronDownIcon, TeamIcon,
  ArrowUpIcon, ArrowDownIcon, StarIcon, ChevronRightIcon, PlayIcon,
  Tabs, TabList, Tab, TabPanel, Modal,
} from "../components/ui";
import { WRAP, COUNT } from "../components/ui/dataTableStyles.js";
import { useIsMobileViewport, useMediaQuery } from "../hooks/useMediaQuery.ts";
// #5485 (ejer-go 23/9): overblik oeverst, een guld-knap der skifter med
// situationen, een dagsvaelger pr. rytter og rytterens kort under raekken.
import TrainingOverview from "../components/training/TrainingOverview.tsx";
// #6110 S26: "Dagens beslutning" oeverst (beta-flag training_decision_card).
import DailyDecision from "../components/training/DailyDecision.tsx";
import { buildAllDecisions, MAX_DECISION_SUGGESTIONS } from "../components/training/DailyDecisionModel.ts";
// #6110 S26: holdtabellen "retning B" under kortet (samme flag).
import TrainingTeamTableB from "../components/training/TrainingTeamTableB.tsx";
import { assistantKindFor, daysOverLimit } from "../components/training/TrainingTeamTableBModel.ts";
import TrainingTodayTable from "../components/training/TrainingTodayTable.tsx";
import TrainingDaySelect from "../components/training/TrainingDaySelect.tsx";
import FatigueRuleSummary from "../components/training/FatigueRuleSummary.tsx";
import { useFatigueRules } from "../components/training/useFatigueRules.ts";
import { Segmented } from "../components/ui/Segmented.jsx";
import { useTrainingPrograms } from "../components/training/useTrainingPrograms.ts";
// #6000: traeningsgrupper (beta, egne filer, minimal indsaettelse her).
import { useTrainingGroups } from "../components/training/groups/useTrainingGroups.ts";
import { planForWithGroups, groupNameByRider, groupIdOf, groupValue, NEW_GROUP_VALUE } from "../components/training/groups/trainingGroupsModel.ts";
// #4847: "Train now" uden bonus (egne filer, minimal indsaettelse her).
import { useTrainNow } from "../components/training/TrainNowClient.ts";
import { trainNowRunGate, trainNowSaveErrorKey, trainNowNeedsConfirm, trainNowWarnings, trainNowInstantConfirm } from "../components/training/TrainNowState.ts";
import TrainNowNote from "../components/training/TrainNowNote.tsx";
import FatigueForecast from "../components/training/FatigueForecast.tsx";
import { useFatigueForecast } from "../components/training/FatigueForecastData.ts";
import { useTrainingWeek } from "../components/training/r5/useTrainingWeek.ts"; // #8580
import { todayLockedSlots, ranSlotsFor } from "../components/training/settleAfterStage7982/settleAfterStageModel.ts"; // #7982
import RaceSessionNote from "../components/training/settleAfterStage7982/RaceSessionNote.tsx";
import { programSessionToday, PROGRAM_SLOTS, isProgramPlan } from "../lib/trainingPrograms.ts";
import TrainingMobileRiderCard from "../components/training/mobile/TrainingMobileRiderCard.tsx";
import {
  TIRED_FATIGUE_FROM, buildOverview, idsForFilter, isTired, primaryActionFor, canRunToday,
  tourRunTarget, tourRunStepKey, pruneSelection, visibleIdsFor,
} from "../components/training/trainingOverview.ts";
import { resolveBulkScope, groupBulkIds } from "../components/training/bulkDayScope.ts";
import { countsForRole, mobileScoreCell, pacePerWeek, scoreSortValue } from "../lib/trainingMobileModel.ts";
import { DISPLAY_RECIPES } from "../lib/generated/displayRecipes.js";
// #5685/#5630 (retning A, ejer 1/10): eet-tryks dagvalg i telefonens raekke.
import TodayRowsMobile from "../components/training/TodayRowMobile.tsx";
import TodayGameDayStrip from "../components/training/TodayGameDayStrip.tsx";
import { INJURED, STAGE, settledDayFields, settledSession } from "../components/training/r5/todayR5Model.ts";
import { pressedChoice, pressedChoiceFromSession, rowLocked, rowForecast, hasOwnProgram } from "../components/training/todayRowModel.ts";
import ResetToTeamProgram from "../components/training/ResetToTeamProgram.tsx";
import XpReportSwitch from "../components/training/reportXp/XpReportSwitch.tsx"; // #7627
import { dayXpByAbility, riderXpBars, withXpLines } from "../lib/xpAbilityLine.ts"; // #7947
import { useDevelopmentXpEnabled } from "../lib/developmentXpFlag.ts"; // #8476
import { earnedGainTotal } from "../lib/trainingEarnedGains.ts"; // #8476
import I18nReadyGate from "../components/I18nReadyGate.jsx"; // #7947: trainingR5 er lazy
import { useTrainingPageR5 } from "../components/training/r5/trainingPageR5Flag.ts"; // #7947/#7456: training_page_r5
import { useTrainingW1V2 } from "../components/training/r5/trainingW1V2Flag.ts"; // #7947 W1 v2: training_w1_v2
// #6030: fanerne Program, Development og Report hentes foerst naar de aabnes
// (lazyWithRetry, #5014), saa foerste visning af Today henter mindre. Fallback er den
// kanoniske skelet-markup (PAGE_TEMPLATES: aldrig en spinner i kort).
// Een dynamisk import for alle fane-dele (trainingTabParts.js forklarer hvorfor).
const loadTabParts = () => import("../components/training/trainingTabParts.js");
const tabPart = (name) => lazyWithRetry(() => loadTabParts().then((m) => ({ default: m[name] })));
const TrainingPlanCard = tabPart("TrainingPlanCard");
const TrainingProgramList = tabPart("TrainingProgramList");
const FatigueRulePanel = tabPart("FatigueRulePanel");
const TrainingGroupsPlan = tabPart("TrainingGroupsPlan");
const TrainingGroupDialog = tabPart("TrainingGroupDialog");
const GroupFatigueExceptions = tabPart("GroupFatigueExceptions");
const SeasonOverview = tabPart("SeasonOverview");
const DevelopmentGlyph = tabPart("DevelopmentGlyph");
const TrainingHistory = tabPart("TrainingHistory");
const TrainingMoment = tabPart("TrainingMoment");
// #7947: fanen Udvikling i XP, kun bag XP-kontakten eller preview ?xp=1; ellers uaendret.
const DevelopmentXpSwitch = lazyWithRetry(() => import("../components/training/DevelopmentTabXp.tsx"));
// #8363: "Today's training" after Train now (behind the XP switch; own chunk, loaded only after a press).
const TrainNowMoment = lazyWithRetry(() => import("../components/training/TrainNowMoment.tsx"));
// #7947: I dag-fanen i R5-udgaven (egen chunk, hentes kun naar kontakten training_page_r5 er on).
const TodayR5Lazy = lazyWithRetry(() => import("../components/training/r5/TodayR5.tsx"));
// #7456: R5's Program tab behind training_page_r5 (own chunk, loaded only when the switch is on).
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
import { buildRaceDayColumns } from "../lib/trainingMobileModel.ts";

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

// Hvile · Aktiv restitution · rytterens egen session. Den sidste er en sentinel,
// ikke en dagstype: hvilken dag den fører til afhænger af rytterens session.
const QUICK_DAY_TYPES = Object.freeze(["rest", "recovery", "session"]);

// Dagstypen rytterens gemte session hører til (skill eller training), eller
// null hvis planen ikke bærer en session (fx en restitutionsdag).
function sessionDayType(plan) {
  const session = plan?.focus ?? null;
  if (!session || !SESSION_INTENSITY[session]) return null;
  return dayTypeForProgram({ focus: session, intensity: SESSION_INTENSITY[session] });
}

// Bulk-vælgerens værdi → { dayType, session }. "smart" sendes videre som
// session, fordi assistenten vælger pr. rytter server-side (#1894).
function bulkChoiceToDay(choice) {
  if (choice === "smart") return { dayType: "training", session: "smart" };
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
function FocusOpenButton({ rider, plan, busy, smartFocus, error, onOpen, t, dataTour }) {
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
            {plan?.focus ? dayLabel(plan, t) : t("dayPanel.chooseDay")}
          </span>
          {!plan?.focus && smartFocus && (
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

// #3299: mobil-sorterings-kontrol — Type/Form/Træthed-headerne er skjult i portræt
// (#3045-kolonnekontrakten, "hidden sm:table-cell"), og træthed er netop den
// kolonne spillere sorterer på for at afgøre hvem der skal have hvile (restsymptom
// efter #3194's portræt-fix). Samme mønster som RidersPage's MobileSortControl:
// select + retnings-toggle eksponerer PRÆCIS de samme sort-nøgler som desktop-
// headerne og skriver til samme rosterSort-state via handleSort — ingen ny
// sort-logik. Synlig kun under sm-breakpointet (`sm:hidden`).
//
// #5485: desktop-tabellen har kun kolonner for navn, form, træthed og score.
// Type, alder (#3815) og status (#3706) var sorterbare kolonner, men står nu i
// navnets underlinje og i rytterens kort. `inline` viser SAMME kontrol i
// tabellens værktøjslinje, så desktop kan sortere på alle nøgler uden at få
// kolonnerne tilbage.
//
// #5805 (ejer 26/9): `header` er telefon-tabellens udgave. Den står i tabellens
// egen kolonne-header (rytter-kolonnen), så sorteringen er øverst ved tabellen
// uden at tilføje en række over den: headeren vokser kun til tryk-målets 44 px,
// og mindst 8 ryttere står stadig på første skærm (#5485, 390 × 844).
function RosterMobileSortControl({ sort, sortDir, onSort, scoreVisible, t, inline = false, header = false }) {
  const options = [
    { key: "name", label: t("colRider") },
    { key: "primary_type", label: t("colType") },
    // #3815: alderen er sorterbar på desktop — kontrollen skal eksponere
    // PRÆCIS de samme nøgler som desktop-headerne (samme krav som #3706).
    { key: "age", label: t("colAge") },
    // #3643 (paritets-audit 21/9): Score-headeren er sorterbar på desktop, så
    // telefonen skal have samme nøgle. Kun når scoren er synlig
    // (training_score_visible) — ellers findes kolonnen ikke nogen steder, og
    // en sortering på et tal man ikke kan se ville være en skjult rækkefølge.
    ...(scoreVisible ? [{ key: "score", label: t("score.column") }] : []),
    { key: "form", label: t("form") },
    { key: "fatigue", label: t("fatigue") },
    // #3706: Status blev sorterbar — kontrollen skal blive ved med at eksponere
    // PRÆCIS de samme nøgler som desktop-headerne.
    { key: "status", label: t("colStatus") },
  ];
  const dirAria = sortDir === "desc" ? t("mobileSort.descAria") : t("mobileSort.ascAria");

  if (header) {
    // Samme typografi som tabellens øvrige kolonne-headers (font-data 3xs
    // uppercase); den valgte nøgle står i tekstfarven, så den læses som
    // headerens værdi. Både vælgeren og retnings-knappen er 44 px høje (#1602).
    return (
      <div className="flex min-w-0 items-center gap-1" data-testid="training-mobile-sort">
        <label className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5">
          <span className="flex-none font-data text-3xs font-semibold uppercase tracking-[.06em] text-cz-3">
            {t("mobileSort.label")}
          </span>
          <span className="relative flex min-w-0 items-center">
            <select
              value={sort ?? ""}
              onChange={(e) => onSort(e.target.value)}
              className="min-h-11 min-w-0 max-w-full appearance-none truncate rounded-cz bg-transparent pe-4 font-data text-3xs font-semibold uppercase tracking-[.06em] text-cz-1 focus:outline-hidden focus-visible:ring-1 focus-visible:ring-cz-3"
            >
              {options.map(({ key, label }) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
            <ChevronDownIcon size={12} className="pointer-events-none absolute inset-e-0 text-cz-3" aria-hidden="true" />
          </span>
        </label>
        <button
          type="button"
          onClick={() => sort && onSort(sort)}
          disabled={!sort}
          aria-label={dirAria}
          title={dirAria}
          className="flex h-11 w-11 flex-none items-center justify-center rounded-cz text-cz-2 transition-colors hover:text-cz-1 disabled:opacity-40"
        >
          {sortDir === "desc"
            ? <ArrowDownIcon size={14} aria-hidden="true" />
            : <ArrowUpIcon size={14} aria-hidden="true" />}
        </button>
      </div>
    );
  }

  if (inline) {
    return (
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-2">
          <span className="font-data text-3xs font-semibold uppercase tracking-[.06em] text-cz-3">{t("mobileSort.label")}</span>
          <Select size="sm" value={sort ?? ""} onChange={(e) => onSort(e.target.value)} className="w-32">
            {options.map(({ key, label }) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </Select>
        </label>
        <button
          type="button"
          onClick={() => sort && onSort(sort)}
          disabled={!sort}
          aria-label={dirAria}
          title={dirAria}
          className="flex h-8 w-8 flex-none items-center justify-center rounded-cz border border-cz-border bg-cz-subtle text-cz-2 transition-colors hover:text-cz-1 disabled:opacity-40"
        >
          {sortDir === "desc"
            ? <ArrowDownIcon size={14} aria-hidden="true" />
            : <ArrowUpIcon size={14} aria-hidden="true" />}
        </button>
      </div>
    );
  }

  return (
    <div className="sm:hidden flex items-end gap-2 mb-3">
      <label className="flex-1 min-w-0">
        <span className="block text-cz-3 text-3xs uppercase tracking-wider mb-1">{t("mobileSort.label")}</span>
        <Select size="sm" value={sort ?? ""} onChange={(e) => onSort(e.target.value)} className="w-full">
          {options.map(({ key, label }) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
      </label>
      <button
        type="button"
        onClick={() => sort && onSort(sort)}
        disabled={!sort}
        aria-label={dirAria}
        title={dirAria}
        // #3643: min-h-11/min-w-11 — knappen stod i 32px høj og ~40px bred og
        // var det eneste tryk-mål på mobil-fladen under #1602's 44px-krav.
        // Kravet gælder BEGGE led: et 44px højt, 40px bredt mål er stadig for
        // lille til en tommel. Kontrollen deles af BEGGE mobil-visninger (den
        // nye tabel og #5124's D-047-gren), så rettelsen gælder også når
        // training_mobile_table er off — et for lille tryk-mål er en fejl i
        // begge flader, ikke en egenskab ved den ene.
        className="shrink-0 flex min-h-11 min-w-11 items-center justify-center px-3 rounded-cz border border-cz-border
          bg-cz-subtle text-cz-2 hover:text-cz-1 transition-colors disabled:opacity-40"
      >
        {sortDir === "desc"
          ? <ArrowDownIcon size={16} aria-hidden="true" />
          : <ArrowUpIcon size={16} aria-hidden="true" />}
      </button>
    </div>
  );
}

export default function TrainingPage() {
  const { t } = useTranslation("training");
  const catalogV3 = useTrainingCatalogV3(); // #5319

  const tTypes = useTranslation("riderTypes").t;
  const trainingR5 = useTrainingPageR5(); // #7947
  const trainingW1 = useTrainingW1V2() && trainingR5; // #7947 W1 v2: training_w1_v2 (kun sammen med R5)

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

  // #5485: Week plan-fanens "gå til rosteret"-knap er væk (#3643/PR #5552
  // fandt den død på telefonen): rytterens egen plan redigeres nu på selve
  // fanen via "Plan for". Ref'en bærer stadig tabellen.
  const rosterTableRef = useRef(null);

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
    savingIds, pendingChoices, running, bulkApplying, setPlan, setPlanBulk, clearPlan, planFor, runToday,
    weekPlan, savingWeekPlan, setWeekPlan, clearWeekPlan,
    riderWeekPlans, savingRiderWeekPlanId, setRiderWeekPlan, clearRiderWeekPlan,
    // #4851: null naar training_score_visible er off ⇒ kolonnen findes ikke.
    trainingScore,
    // Står FØR racingToday med vilje: #3459's guard i TrainingPage.raceDay.test.js
    // pinner at racingToday er det sidste felt før `} = training;`.
    racingToday,
    // #4847: knappens aabne-tilstand (null = flaget training_tick_per_race_day er off).
    dayClose,
  } = training;
  // #4629 (beta 26/9): træningsprogrammer pr. løbsdag. `programs.enabled` kommer
  // fra serveren (stadie-flaget training_programs mod viewerens beta-status);
  // false = Ugeplan-fanen præcis som i dag. Efter en tildeling/celle-rettelse
  // genindlæses useTraining, så planen har ÉN kilde (riderWeekPlans).
  const programs = useTrainingPrograms({ onChanged: training.refresh });
  // #6000: traeningsgrupper (beta). groupDialog: null = lukket, { group: null } = ny.
  const trainingGroups = useTrainingGroups({ onChanged: training.refresh });
  const [groupDialog, setGroupDialog] = useState(null);
  // #7456: kontakten training_page_r5 (off = fanen som i dag). Knapperne staar i sidehovedet.
  const programR5 = trainingR5; // samme kontakt som I dag-fanen (een laesning, useTrainingPageR5)
  const [programR5Actions, setProgramR5Actions] = useState(/** @type {HTMLElement | null} */ (null));
  // #4847: med flaget on ER guld-knappen "Train now" (aaben hele datoen indtil trykket).
  const trainNow = useTrainNow({ onSettled: training.refresh });
  const [trainNowMomentOpen, setTrainNowMomentOpen] = useState(false); // #8363
  // #8363: "Se rapporten" åbner altid dagens rapport. Ny nøgle = rapporten monteres forfra
  // (i dag, dagsvisning), også hvis spilleren stod på en ældre dato eller 30 dage.
  const [reportKey, setReportKey] = useState(0);
  const runGate = trainNowRunGate(trainNow.status, { trainedToday: !!todayRun, dayClose });
  const programsOn = programs.enabled;
  // #5932: de 35 felter for alle (eget flag, training_program_cells). #6030:
  // flaget er on for alle (1/10), saa siden tegner kun felt-fladen; flag-hooket
  // og backend-gaten bestemmer stadig om data hentes/gemmes.
  // #5933: "Fatigue tonight: approx. X". Hentes igen hver gang planen eller
  // dagsvalget ændrer sig, så tallet følger felterne live før dagen bekræftes.
  const fatigueForecast = useFatigueForecast({ enabled: programs.cellsEnabled });
  // #8580: dagsvælgerens uge; serveren afgør kontakten (available:false = ingen vælger).
  const trainingWeek = useTrainingWeek({ enabled: trainingR5 });
  const reloadForecast = fatigueForecast.reload;
  useEffect(() => { reloadForecast(); }, [reloadForecast, riderWeekPlans, weekPlan, training.plans, todayRun]);
  const forecastFor = (riderId) => fatigueForecast.entryFor(riderId);
  // #4854/#5620: traethedsgraensen. Hentes her (ikke i panelet), fordi Today-
  // fanens overblik viser samme regel som een linje (#5932, mockup pin 8).
  // Panelet og linjen tegner selv intet foer reglen er aaben (data.enabled).
  const fatigueRules = useFatigueRules();
  // #5932 (ejer-godkendt omstrukturering 1/10): Program-fanen faar under-faner
  // Plan · Programs · Fatigue limit, valget huskes i ?sub=. Kataloget foelger
  // stadig training_programs (beta).
  const programSubTabs = ["plan", ...(programsOn ? ["programs"] : []), "limit"];
  const requestedSub = searchParams.get("sub");
  const activeSub = programSubTabs.includes(requestedSub) ? requestedSub : "plan";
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
    setWeekPlanFor(riderId);
    if (trainingR5) setR5ProgramRequest((prev) => ({ kind: "rider", id: riderId, n: (prev?.n ?? 0) + 1 }));
    setTab("weekplan");
  };
  // #8580 (Codex P2 #8594): "Ret <ugedag> i Program" aabner Program paa netop den ugedag.
  const openProgramWeekday = (weekday) => {
    if (trainingR5) setR5ProgramRequest((prev) => ({ kind: "weekday", weekday, n: (prev?.n ?? 0) + 1 }));
    setTab("weekplan");
  };
  const openFatigueRule = () => {
    if (trainingR5) setR5ProgramRequest((prev) => ({ kind: "limit", n: (prev?.n ?? 0) + 1 }));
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
  const [weekDraft, setWeekDraft] = useState(null); // null = ikke redigeret endnu (spejler weekPlan)
  const [weekPlanMsg, setWeekPlanMsg] = useState(null);
  const activeWeekDays = weekDraft ?? weekPlan;

  // #1895 PR 2: individuel ugeplan pr. rytter (kladder indtil Gem).
  const [riderWeekDraftMap, setRiderWeekDraftMap] = useState({}); // { <rider_id>: days } — kun redigerede
  const [riderWeekMsgMap, setRiderWeekMsgMap] = useState({}); // { <rider_id>: {type,text} | null }
  const [programR5Drafts, setProgramR5Drafts] = useState({}); // #7456: R5 Program-kladder overlever fanebyt
  const [rotationDrafts, setRotationDrafts] = useState({});
  const [weekBlockDrafts, setWeekBlockDrafts] = useState({});

  // #5159 (B1): holdets ugerytme og de individuelle ugeplaner er kladder indtil
  // Gem. Et release-drevet reload kunne kassere dem uden en lyd — det tidligere
  // vaern ("er der fokus i en select?") holdt kun mens select'en HAVDE fokus.
  useReloadBlock(
    weekDraft !== null || Object.keys(riderWeekDraftMap).length > 0 || Object.keys(programR5Drafts).length > 0,
    RELOAD_BLOCK_REASONS.DIRTY,
  );
  useReloadBlock(
    // #6839: "Kører…" venter på aftenkørslen; et reload ville afbryde opfølgningen.
    Boolean(savingWeekPlan || savingRiderWeekPlanId || savingIds.size || bulkApplying || running || trainNow.running),
    RELOAD_BLOCK_REASONS.BUSY,
  );

  // Træningsrapport-historik (#1533): seneste 30 dages kørsler. Egen RLS-låst
  // SELECT-hook (training_day_runs), uafhængig af useTraining's /me-state.
  const history = useTrainingHistory();

  const [riders, setRiders] = useState([]);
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

  async function handlePlanChange(riderId, dayType, session = null, effort = null) {
    setPlanActionError(null);
    const result = await setPlan(riderId, dayType, session, effort); // #7947 PR 3: effort kun fra indsatsvaelgeren
    if (result && !result.ok) {
      setPlanActionError({ riderId, error: result.error || "failed" });
      return false;
    }
    lingerAfterSave(riderId);
    // #6110 S26 (Codex P2): skaaderisikoen regnes paa serveren ud fra dagens plan;
    // kortet og assistent-kolonnen bruger den, saa den hentes igen efter en aendring
    // (ellers staar et forslag/"Agrees" fra den gamle dag).
    if (training.decisionCard === true) await training.refresh();
    return true;
  }
  async function handleClearPlan(riderId) {
    setPlanActionError(null);
    const result = await clearPlan(riderId);
    if (result && !result.ok) {
      setPlanActionError({ riderId, error: result.error || "failed" });
      return false;
    }
    return true;
  }

  // #3721: fokus-panelet — hvilken rytters panel er åbent (null = ingen). Kun
  // ÉT ad gangen; panelet ejer intet state der overlever lukning.
  const [focusPanelRiderId, setFocusPanelRiderId] = useState(null);
  const focusPanelRider = focusPanelRiderId ? riders.find((r) => r.id === focusPanelRiderId) ?? null : null;

  // #3643: den rytter der har sit fulde kort foldet ud i mobil-tabellen. Kun
  // mobil-visningen læser den; desktop-fladen kender den ikke. `null` fra start
  // (ejer 21/9): ingen rytter er foldet ud ved indlæsning.
  const [mobileRiderId, setMobileRiderId] = useState(null);
  // #5620/#5485: telefonens markerings-tilstand (hurtig hvile). Markeringen selv
  // er den samme `selected` som desktoppens afkrydsning.
  const [mobilePickMode, setMobilePickMode] = useState(false);

  // #2819: kørte onboarding-touren da siden blev mountet? Tourens tredje trin
  // peger på fremgangen pr. evne, som på telefonen kun findes i rytterens kort,
  // så mobil-visningen folder den øverste rytter ud ÉN gang når det er tilfældet
  // — ellers ville trinnet pege på en flade der ikke er der. Læses én gang ved
  // mount, præcis som OnboardingTour selv gør det.
  const [tourActiveAtMount] = useState(() => readTour()?.page === "training");

  async function handleFocusPanelSave(dayType, session) {
    if (await handlePlanChange(focusPanelRiderId, dayType, session)) setFocusPanelRiderId(null);
  }

  // #3762: hurtig-skift af DAGEN direkte fra rosteret. Hvile og aktiv
  // restitution kan vælges uden et trin 2, og rytterens hidtidige session
  // bevares i kolonnen (serveren gør det), så vejen tilbage er ét klik.
  // Kender vi ikke hans session (fx en rytter der står på restitution), åbner
  // vi panelet i stedet for at gætte en for ham.
  async function handleDayQuickChange(riderId, dayType, storedFocus) {
    if (dayType === "rest" || dayType === "recovery") {
      await handlePlanChange(riderId, dayType, null);
      return;
    }
    const session = storedFocus && SESSION_INTENSITY[storedFocus] ? storedFocus : null;
    if (!session) {
      setFocusPanelRiderId(riderId);
      return;
    }
    await handlePlanChange(riderId, dayTypeForProgram({ focus: session, intensity: SESSION_INTENSITY[session] }), session);
  }
  // #5685: telefonens eet-tryks valg = desktoppens hurtig-knapper.
  function handleOneTapChoice(riderId, choice) {
    return handleDayQuickChange(riderId, choice, planFor(riderId)?.focus);
  }
  async function handleFocusPanelClear() {
    if (await handleClearPlan(focusPanelRiderId)) setFocusPanelRiderId(null);
  }

  // Gruppering + multi-select + bulk-apply (#1480).
  const [groupByType, setGroupByType] = useState(false);
  const rosterSort = useSortState({ descFirstKeys: ROSTER_DESC_FIRST });
  const [selected, setSelected] = useState(() => new Set()); // valgte rider-id'er
  // #3762: ét valg i stedet for to. Værdien er enten "smart", en dagstype uden
  // session (rest/recovery) eller en session-nøgle — dagstypen udledes af den.
  const [bulkDay, setBulkDay] = useState("");
  const [bulkMsg, setBulkMsg] = useState(null); // { type: "ok" | "partial" | "warn", text }

  // #5485 (aendring 1): et tryk paa en overbliks-celle filtrerer tabellen.
  // null = alle ryttere. Et tryk mere paa den samme celle viser alle igen.
  const [overviewFilter, setOverviewFilter] = useState(null);
  // #5485 (A3): den rytter hvis kort er foldet ud under raekken paa desktop.
  // Hoejst eet ad gangen; tryk paa den samme rytter igen lukker kortet.
  const [openRiderId, setOpenRiderId] = useState(null);
  // #5485 (aendring 6): fanen Week plan redigerer enten holdets plan ("team")
  // eller een rytters egen plan (hans id).
  const [weekPlanFor, setWeekPlanFor] = useState("team");
  // #8533 Codex P2: R5-programfanen har sit eget valg; "Rediger plan" og "Rediger graense" skal naa ind i den.
  const [r5ProgramRequest, setR5ProgramRequest] = useState(/** @type {{ kind: "rider" | "group" | "limit" | "weekday"; id?: string; weekday?: string; n: number } | null} */ (null));
  const clearR5ProgramRequest = useCallback(() => setR5ProgramRequest(null), []);
  // #5932: fejl fra en felt-rettelse i Plan-kortet (felter gemmes med det samme).
  const [planCellError, setPlanCellError] = useState(null);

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

  // #1895 PR 1: ugerytme-panel — flad "normal"-skabelon som redigerings-
  // udgangspunkt når holdet endnu ikke har en rytme (weekPlan === null).
  function flatWeekTemplate(intensity = "normal") {
    const days = {};
    for (const k of WEEKDAY_KEYS) days[k] = { intensity };
    return days;
  }

  function setWeekDraftDay(weekday, intensity) {
    setWeekDraft((prev) => ({ ...(prev ?? weekPlan ?? flatWeekTemplate()), [weekday]: { intensity } }));
  }

  async function handleSaveWeekPlan() {
    setWeekPlanMsg(null);
    const days = weekDraft ?? weekPlan ?? flatWeekTemplate();
    const result = await setWeekPlan(days);
    setWeekPlanMsg(result.ok
      ? { type: "ok", text: t("weekRhythmSaved") }
      : { type: "error", text: t(trainNowSaveErrorKey(result.error, "weekRhythmSaveFailed")) });
    if (result.ok) setWeekDraft(null);
  }

  async function handleResetWeekPlan() {
    setWeekPlanMsg(null);
    const result = await clearWeekPlan();
    setWeekPlanMsg(result.ok
      ? { type: "ok", text: t("weekRhythmReset") }
      : { type: "error", text: t(trainNowSaveErrorKey(result.error, "weekRhythmSaveFailed")) });
    if (result.ok) setWeekDraft(null);
  }

  // #1895 PR 2: individuel ugeplan pr. rytter — samme draft/gem/nulstil-mønster
  // som holdets ugerytme ovenfor, men skoped pr. rytter-id.
  function riderWeekDraftFor(riderId) {
    return riderWeekDraftMap[riderId] ?? riderWeekPlans[riderId] ?? flatWeekTemplate();
  }

  function setRiderWeekDraftDay(riderId, weekday, intensity) {
    setRiderWeekDraftMap((prev) => ({
      ...prev,
      [riderId]: { ...(prev[riderId] ?? riderWeekPlans[riderId] ?? flatWeekTemplate()), [weekday]: { intensity } },
    }));
  }

  async function handleSaveRiderWeekPlan(riderId) {
    setRiderWeekMsgMap((prev) => ({ ...prev, [riderId]: null }));
    const days = riderWeekDraftMap[riderId] ?? riderWeekPlans[riderId] ?? flatWeekTemplate();
    const result = await setRiderWeekPlan(riderId, days);
    setRiderWeekMsgMap((prev) => ({
      ...prev,
      [riderId]: result.ok
        ? { type: "ok", text: t("individualWeekPlanSaved") }
        : { type: "error", text: t(trainNowSaveErrorKey(result.error, "weekRhythmSaveFailed")) },
    }));
    if (result.ok) setRiderWeekDraftMap((prev) => { const next = { ...prev }; delete next[riderId]; return next; });
  }

  async function handleRemoveRiderWeekPlan(riderId) {
    setRiderWeekMsgMap((prev) => ({ ...prev, [riderId]: null }));
    const result = await clearRiderWeekPlan(riderId);
    setRiderWeekMsgMap((prev) => ({
      ...prev,
      [riderId]: result.ok
        ? { type: "ok", text: t("individualWeekPlanRemoved") }
        : { type: "error", text: t(trainNowSaveErrorKey(result.error, "weekRhythmSaveFailed")) },
    }));
    if (result.ok) setRiderWeekDraftMap((prev) => { const next = { ...prev }; delete next[riderId]; return next; });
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

  function toggleSelect(riderId) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(riderId)) next.delete(riderId);
      else next.add(riderId);
      return next;
    });
  }

  // "Vælg alle" gælder de ryttere tabellen VISER (visibleRiders, overblikkets
  // filter), aldrig dem filtret skjuler. Ellers kunne mængde-handlingen skifte
  // dag for ryttere spilleren ikke kan se.
  function toggleSelectAll() {
    // #5485: filtrets ryttere, ikke dem der kun står et øjeblik endnu med
    // "Saved" (lingerIds) — de hører ikke længere til filtret.
    const ids = selectableRiders.map((r) => r.id);
    setSelected((prev) => (ids.length > 0 && ids.every((id) => prev.has(id)) ? new Set() : new Set(ids)));
  }

  function clearSelection() {
    setSelected(new Set());
    setBulkMsg(null);
  }

  function groupLabel(type) {
    return type === UNTYPED_KEY ? t("untypedGroup") : tTypes(`types.${type}`);
  }

  function handleBulkApply() {
    return applyBulkChoice(bulkDay, bulkScope.ids);
  }

  // #6523: "Set for group" bruger den session der staar i linjens vaelger.
  function handleSetGroup(groupRiderIds) {
    return applyBulkChoice(bulkDay, groupBulkIds(groupRiderIds, selectableRiders.map((r) => r.id)));
  }

  // #5620/#5485: telefonens "Rest"-knap er den samme mængde-sti som "Apply to N"
  // med valget "rest" (bulkChoiceToDay → setPlanBulk). Returnerer true når alle
  // valgte fik dagen, så telefonen kan forlade markerings-tilstanden.
  // #6523: `idsOverride` lader "Set today's day
  // for All N riders" og "Set for group" bruge samme sti uden en markering.
  async function applyBulkChoice(choice, idsOverride, effort = null) {
    setBulkMsg(null);
    if (!choice) {
      setBulkMsg({ type: "warn", text: t("bulkPickFocus") });
      return false;
    }
    // #5485: "Apply to N" rammer aldrig en rytter der ikke står i filtret,
    // heller ikke i det øjeblik før markeringen er skåret ned (effekten nedenfor).
    const ids = idsOverride ?? [...pruneSelection(selected, filterIds)];
    if (ids.length === 0) return false;
    const { dayType, session } = bulkChoiceToDay(choice);
    const result = await setPlanBulk(ids, dayType, session, effort);
    // #1894 variant 3: smart-mode springer ryttere MED eksisterende plan over
    // (server-håndhævet — overskriver ALDRIG en managers eget valg). Det er en
    // forventet, ikke-fejlende delmængde, så den vises separat fra "failed".
    const skippedHasPlan = result.skippedHasPlan ?? [];
    if (result.failed.length === 0) {
      const text = skippedHasPlan.length > 0
        ? `${t("bulkApplied", { n: result.applied })} ${t("bulkSmartSkippedHasPlan", { n: skippedHasPlan.length })}`
        : t("bulkApplied", { n: result.applied });
      setBulkMsg({ type: skippedHasPlan.length > 0 ? "partial" : "ok", text });
      setSelected(new Set());
      return true;
    }
    setBulkMsg({
      type: "partial",
      text: t("bulkPartial", { applied: result.applied, total: ids.length, failed: result.failed.length }),
    });
    // Behold de fejlede valgte, så brugeren kan prøve igen.
    setSelected(new Set(result.failed.map((f) => f.riderId)));
    return false;
  }

  // #4522: assistent-forslagene til panelet. Ren afledning af data siden
  // allerede har (riders + planFor + smartDefaultFocus) — se
  // lib/assistantTrainingSuggestions.js for logikken (unit-testet).
  const assistantSuggestionRows = useMemo(
    () => buildAssistantSuggestions({ riders, smartDefaultFocusByRider: smartDefaultFocus, planFor }),
    [riders, smartDefaultFocus, planFor],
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
      setAssistantProgramMsg({ type: "partial", text: t(trainNowSaveErrorKey(result.error, "programs.error")) });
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

  // ── #5485: dagens model, delt af desktop-tabellen, telefonen og overblikket ──
  //
  // Løbsdags-modellen kører ikke i prod endnu (`training_tick_per_race_day` er
  // OFF), og API'et leverer ikke et antal løbsdage pr. dato. Uden tal giver
  // `buildRaceDayColumns` PRÆCIS én kolonne ("Today"); den samme tabel bærer
  // 1-5 kolonner den dag tallet kommer. Intet hårdkodet sæson-tal.
  const raceDayColumns = buildRaceDayColumns({ settled: !!todayRun });

  // Løb slår træning: på en løbsdag kører rytteren ét løb ELLER træner
  // (realisme-reglen, ejer 18/9). `racingToday` findes kun bag
  // race_day_development_enabled; uden feltet racer ingen.
  const racingFor = (riderId, column) =>
    racingToday[riderId] != null && (raceDayColumns.length === 1 || column.state === "now");
  const racingTodayFor = (riderId) => racingToday[riderId] != null;

  const sessionFor = (riderId, column) => {
    if (racingFor(riderId, column)) return null;
    // #4629/#5932: står rytteren på et program, viser en ikke-afregnet celle
    // feltet for i dag i netop den løbsdag. (training_program_cells er on for alle, #6030).
    if (column.state !== "done") {
      const fromProgram = programSessionToday(riderWeekPlans[riderId], WEEKDAY_KEYS, todayWeekday, column.index);
      if (fromProgram) return fromProgram;
    }
    // En AFREGNET løbsdag viser hvad rytteren FAKTISK kørte (rapport-rækken),
    // ikke hvad planen står på nu: planen kan ændres efter dagens kørsel og
    // gælder så fra i morgen (tickModelDone).
    const plan = column.state === "done" ? todayRowByRider[riderId] ?? null : planFor(riderId);
    if (!plan?.focus) return null;
    const dayType = dayTypeForProgram(plan);
    if (DAY_TYPES_WITHOUT_SESSION.includes(dayType)) return dayType;
    return sessionForProgram(plan);
  };

  // A1 (ejer-go 23/9): cellen viser dagtypen i kort form (Race/Thresh/Recov/…),
  // samme etiketter som telefonens tabel, så de to flader ikke siger det samme
  // på to måder.
  const cellFor = (riderId, column) => {
    if (racingFor(riderId, column)) {
      return { label: t("mobile.raceShort"), tone: "race", title: racingToday[riderId]?.race ?? undefined };
    }
    const session = sessionFor(riderId, column);
    if (!session) return { label: t("mobile.noDay"), tone: "off" };
    if (session === "rest") return { label: t("mobile.sessionShort_rest"), tone: "off" };
    const label = t([sessionI18nKey("mobile.sessionShort", session), sessionI18nKey("dayPanel.session", session)]);
    const full = t(sessionI18nKey("dayPanel.session", session), { defaultValue: label });
    return { label, tone: "session", title: full };
  };

  // Overblikket (aendring 1). Samme riders/planFor/condition som resten af
  // siden; ingen nye kald.
  const overview = buildOverview({
    riderIds: riders.map((r) => r.id),
    hasDay: (id) => !!planFor(id)?.focus,
    isRacing: racingTodayFor,
    dayType: (id) => {
      const plan = planFor(id);
      return plan?.focus ? dayTypeForProgram(plan) : null;
    },
    fatigue: (id) => condition[id]?.fatigue ?? null,
  });
  const riderByIdMap = new Map(riders.map((r) => [r.id, r]));
  const renderGameDayStrip = (riderId) => {
    const gameDays = fatigueForecast.forecast?.gameDays;
    const rider = /** @type {{firstname?: string, lastname?: string} | undefined} */ (riderByIdMap.get(riderId));
    if (!gameDays?.length || !rider) return null;
    const entry = forecastFor(riderId);
    const plan = planFor(riderId);
    const dayType = plan?.focus ? dayTypeForProgram(plan) : null;
    const planSession = dayType && DAY_TYPES_WITHOUT_SESSION.includes(dayType) ? dayType : sessionForProgram(plan);
    const planned = gameDays.map((_, slot) => entry?.injuredSlots?.includes(slot) ? INJURED
      : (entry?.raceSlots?.includes(slot) ?? !!entry?.raceStages?.[slot]) ? STAGE
      : entry?.dateOverride?.session
        ?? programSessionToday(riderWeekPlans[riderId], WEEKDAY_KEYS, todayWeekday, slot + 1)
        ?? planSession ?? null);
    const fields = settledDayFields(planned, todayRowByRider[riderId], settledSession, gameDays);
    return <TodayGameDayStrip riderName={`${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim()}
      fields={fields} gameDays={gameDays} raceStages={entry?.raceStages} />;
  };
  const showGameDayStrip = !!fatigueForecast.forecast?.gameDays?.length;
  const namesLine = (ids, max = 3) => {
    const names = ids.slice(0, max).map((id) => riderByIdMap.get(id)?.lastname ?? "").filter(Boolean);
    const rest = ids.length - names.length;
    return rest > 0 ? `${names.join(", ")} ${t("overview.more", { n: rest })}` : names.join(", ");
  };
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
      condition: (id) => condition[id],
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
  const decisionSuggestedIds = new Set(decisionAll.map((s) => s.riderId));
  const decisionRows = decisionAll.slice(0, MAX_DECISION_SUGGESTIONS).map((s) => {
    const r = /** @type {{ firstname?: string, lastname?: string } | undefined} */ (riderByIdMap.get(s.riderId));
    return { ...s, name: `${r?.firstname ?? ""} ${r?.lastname ?? ""}`.trim() };
  });
  const raceNames = [...new Set(overview.racing.map((id) => racingToday[id]?.race).filter(Boolean))];
  const overviewCells = [
    {
      key: "needsDay",
      label: t("overview.needsDay"),
      shortLabel: t("overview.needsDayShort"),
      count: overview.needsDay.length,
      context: namesLine(overview.needsDay),
      warn: true,
    },
    {
      key: "racing",
      label: t("overview.racing"),
      shortLabel: t("overview.racingShort"),
      count: overview.racing.length,
      context: raceNames.slice(0, 2).join(" · "),
    },
    {
      key: "training",
      label: t("overview.training"),
      shortLabel: t("overview.trainingShort"),
      count: overview.training.length,
      context: overview.resting + overview.recovering > 0
        ? t("overview.restRecovery", { rest: overview.resting, recovery: overview.recovering })
        : null,
    },
    {
      key: "tired",
      label: t("overview.tired", { from: TIRED_FATIGUE_FROM }),
      shortLabel: t("overview.tiredShort"),
      count: overview.tired.length,
      context: namesLine(overview.tired, 2),
      warn: true,
    },
  ];
  const filterIds = idsForFilter(overview, overviewFilter);
  // Filtrets ryttere: dem markeringen og "Apply to N" må ramme.
  const selectableRiders = filterIds ? riders.filter((r) => filterIds.has(r.id)) : riders;
  // Rækkerne tabellen viser: filtrets ryttere + dem hvis dag lige er gemt
  // (vises ca. 2 sekunder endnu med "Saved", se lingerAfterSave).
  const visibleIds = visibleIdsFor(filterIds, lingerIds);
  const visibleRiders = visibleIds ? riders.filter((r) => visibleIds.has(r.id)) : riders;
  const allSelected = selectableRiders.length > 0 && selectableRiders.every((r) => selected.has(r.id));

  // #5485 (rettet 23/9): markeringen skæres ned til filtrets ryttere, både ved
  // filterskift OG når en rytter forsvinder fra filtret fordi han har fået en
  // dag (hans egen vælger, "Use assistant pick", dagspanelet eller en mængde-
  // handling). Nøglen er filtrets indhold som tekst, så effekten kun kører når
  // indholdet faktisk skifter, ikke ved hver render.
  const filterKey = filterIds ? [...filterIds].sort().join("|") : null;
  useEffect(() => {
    if (filterKey === null) return;
    const keep = new Set(filterKey ? filterKey.split("|") : []);
    setSelected((prev) => {
      const next = pruneSelection(prev, keep);
      return next.size === prev.size ? prev : next;
    });
  }, [filterKey]);

  // Et tryk på en overbliks-celle filtrerer tabellen; et tryk mere viser alle.
  // En rytter der forsvinder fra tabellen, må ikke blive ved med at være valgt
  // til mængde-handlingen i værktøjslinjen (effekten ovenfor).
  function toggleOverviewFilter(key) {
    setOverviewFilter(overviewFilter === key ? null : key);
  }
  const activeFilterLabel = overviewFilter ? overviewCells.find((c) => c.key === overviewFilter)?.label : null;

  // A2 (ejer-go 23/9): EN guld-knap der skifter med situationen og aldrig står
  // grå. #3643/PR #5552: dayClose-gaten gælder på alle flader og bor derfor i
  // primaryActionFor, ét sted.
  const primaryAction = primaryActionFor({
    needsDay: trainingR5 ? 0 : overview.needsDay.length, // #7947: i R5 er guldknappen altid Train now
    trainedToday: runGate.trainedToday,
    enabled,
    dayClose: runGate.dayClose,
  });
  const runnable = canRunToday({ trainedToday: runGate.trainedToday, enabled, dayClose: runGate.dayClose });
  // #9156 (Codex P2): reserve the phone's gold-button row only while the roster can
  // still bring the button in (a rider without a day). In R5 the roster never decides
  // it, and a trained or closed day shows no button either way.
  const rosterMayRevealPrimary = ridersLoading && primaryAction.kind === "none"
    && primaryActionFor({ needsDay: trainingR5 ? 0 : 1, trainedToday: runGate.trainedToday, enabled, dayClose: runGate.dayClose }).kind !== "none";
  // #2819/#5485: turens trin 2 peger på det tryk der KØRER dagen (se
  // getTrainingTourSteps). Ét anker ad gangen: guld-knappen, "Run now" eller
  // statuslinjen.
  const tourTarget = tourRunTarget(primaryAction, runnable);
  // #7741: bonussen kan kun tjenes ved et oejeblikkeligt Traen nu-tryk, saa turen naevner den kun naar begge er tilgaengelige.
  const bonusSwitchOn = useTrainNowBonusEnabled();
  const trainingTourSteps = useTrainingTourSteps(t, tourTarget, dayClose != null, bonusSwitchOn && trainNow.status.instant === true);
  const selectedCount = pruneSelection(selected, filterIds).size;
  // #6523: linjen "Set today's day for ..." — intet markeret = alle i visningen.
  const bulkScope = resolveBulkScope(selected, filterIds, selectableRiders.map((r) => r.id));
  const runTodayLabel = trainNow.running ? t("trainNow.running")
    : running || trainNow.pressing || trainNowChecking ? t("loading")
    : trainNow.status.enabled ? t("trainNow.button") : (dayClose ? t("runDayNow") : t("trainToday"));
  const primaryLabel = primaryAction.kind === "setDays"
    ? t("primary.setDays", { n: primaryAction.riders })
    : runTodayLabel;

  // "Set days for N riders": filtrér til dem der mangler en dag. På desktop
  // markeres de også, så værktøjslinjen over rækkerne straks tilbyder at sætte
  // én dag for dem alle (aendring 5). På telefonen (ingen markering) åbner
  // dagspanelet for den første af dem.
  function handleSetDays() {
    setTab("today");
    setOverviewFilter("needsDay");
    setBulkMsg(null);
    if (phoneLayout) {
      const first = sortRoster(riders).find((r) => overview.needsDay.includes(r.id));
      if (first) setFocusPanelRiderId(first.id);
      return;
    }
    setSelected(new Set(overview.needsDay));
  }
  function handlePrimary() {
    if (primaryAction.kind === "setDays") handleSetDays();
    else if (primaryAction.kind === "run") handleRunToday();
  }

  // Een dagsvælger (aendring 4): valget gemmes med det samme via den samme
  // mutation som dagspanelet og mængde-vælgeren (bulkChoiceToDay → setPlan).
  async function handleDayChoice(riderId, choice) {
    const { dayType, session } = bulkChoiceToDay(choice);
    return handlePlanChange(riderId, dayType, session);
  }

  // Dagens status-linje (overblikkets femte celle).
  const todayStatusText = trainNow.running
    ? t("overview.statusRunning") // #6839: the evening run is training the team now
    : todayRun
    ? trainedTodayLabel()
    : !enabled
      ? t("overview.statusPaused")
      : dayClose && !dayClose.open
        ? t("overview.statusWaiting", { hour: dayClose.opensAtHour ?? 20 })
        : dayClose
          ? t("overview.statusReady")
          : t("overview.statusNotYet");

  // #2819: tourens trin 3 peger på fremgangen pr. evne, som nu bor i rytterens
  // kort. Kører touren, folder desktop den øverste rytter ud ÉN gang, præcis
  // som telefonen gør (openFirstForTour).
  const didOpenForTour = useRef(false);
  useEffect(() => {
    if (!tourActiveAtMount || didOpenForTour.current || phoneLayout || riders.length === 0) return;
    didOpenForTour.current = true;
    setOpenRiderId(riders[0].id);
  }, [tourActiveAtMount, phoneLayout, riders]);

  // #6123: "Back to team program" på Today-rækken. Fjerner begge lag, kun dem
  // rytteren faktisk har: ugeplan-override først, så den egne dag.
  async function handleResetToTeamProgram(riderId) {
    const own = hasOwnProgram({ weekDays: riderWeekPlans[riderId], plan: planFor(riderId) });
    if (own.week) {
      const result = await clearRiderWeekPlan(riderId);
      if (!result?.ok) return { ok: false, error: result?.error || "failed" };
      setRiderWeekDraftMap((prev) => { const next = { ...prev }; delete next[riderId]; return next; });
    }
    if (own.plan) {
      const result = await clearPlan(riderId);
      if (!result?.ok) return { ok: false, error: result?.error || "failed" };
    }
    return { ok: true };
  }
  function renderResetFor(riderId, compact = false) {
    return (
      <ResetToTeamProgram
        visible={hasOwnProgram({ weekDays: riderWeekPlans[riderId], plan: planFor(riderId) }).any}
        locked={rowLocked({ trainedToday: runGate.trainedToday })}
        busy={savingIds.has(riderId) || savingRiderWeekPlanId === riderId || bulkApplying}
        onReset={() => handleResetToTeamProgram(riderId)}
        compact={compact}
      />
    );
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
    return withXpLines(focusAbilityReceipt(planFor(riderId)?.focus, {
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
          dayLabel={planFor(riderId)?.focus ? dayLabel(planFor(riderId), t) : t("dayPanel.chooseDay")}
          receiptRows={receiptRowsFor(riderId)}
          countsFor={countsForRole(DISPLAY_RECIPES, rider.primary_type, rider, capped[riderId] ?? [])}
          roleLabel={rider.primary_type ? tTypes(`types.${rider.primary_type}`) : null}
          pacePerWeek={pacePerWeek({ gainedPoints: seasonPointsFor(riderId), daysElapsed: seasonDaysElapsed })}
          seasonPoints={seasonPointsFor(riderId)}
          onChangeDay={() => setFocusPanelRiderId(riderId)}
          changeDisabled={savingIds.has(riderId) || bulkApplying}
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

  // ── #3643: I dag-fanen på telefonen ────────────────────────────────────────
  //
  // Ejer-valg 18/9 (låst): mockup 2, tabel. Rækker er ryttere, kolonner er
  // dagens løbsdage. Ejer-beslutning 21/9 (variant A): den rytter man trykker
  // på får sit fulde kort foldet ud LIGE UNDER sig selv, inde i listen — ikke
  // under hele tabellen (beta-feedback 19/9, 201 px scroll ved rytter nr. 6).
  // Alt herunder er PRÆSENTATION: hver callback peger på den samme state og de
  // samme mutationer som desktop-fladen bruger.
  //
  // Løbsdags-modellen kører ikke i prod endnu (`training_tick_per_race_day` er
  // OFF, se docs/TRAINING_RULES.md §13.3), og API'et leverer derfor ikke et
  // antal løbsdage pr. dato. `buildRaceDayColumns` uden tal giver PRÆCIS én
  // kolonne ("I dag"), og den samme tabel bærer 1-5 kolonner den dag tallet
  // kommer. Der står aldrig et hårdkodet sæson-tal på fladen.
  // #5620/#5485 (spillerfund 24/9): hurtig hvile på telefonen. "Select riders"
  // slår markerings-tilstanden til; et tryk på en række markerer rytteren, og
  // "Rest" eller en anden dag sættes for alle valgte på én gang, samme mængde-
  // sti som desktoppens værktøjslinje. Ingen guld her: sidens ene guld-knap er
  // stadig primaryAction.
  function startMobilePick() {
    setMobileRiderId(null);
    setSelected(new Set());
    setBulkMsg(null);
    setMobilePickMode(true);
  }
  function endMobilePick() {
    setMobilePickMode(false);
    setSelected(new Set());
  }
  async function applyMobileBulk(choice) {
    const ok = await applyBulkChoice(choice);
    if (ok) setMobilePickMode(false);
  }

  function renderMobileBulkBar() {
    // Uden markering står indgangen ("Select riders") i assistent-rækken; her
    // vises kun en evt. besked fra sidste mængde-handling.
    if (!mobilePickMode) {
      return bulkMsgNode ? <div data-testid="training-mobile-bulk-bar">{bulkMsgNode}</div> : null;
    }
    return (
      <div data-testid="training-mobile-bulk-bar" className="flex flex-wrap items-center gap-2">
        {(
          <>
            <div className="flex w-full items-center justify-between gap-2">
              <span className="min-w-0 text-[13px] font-semibold tabular-nums text-cz-1">
                {selectedCount > 0 ? t("selected", { n: selectedCount }) : t("mobile.pickHint")}
              </span>
              <Button type="button" variant="ghost" size="sm" className="min-h-11 flex-none" onClick={endMobilePick} disabled={bulkApplying}>
                {t("mobile.selectDone")}
              </Button>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11"
              onClick={() => applyMobileBulk("rest")}
              disabled={bulkApplying || selectedCount === 0}
            >
              {bulkApplying ? t("bulkApplying") : t("mobile.restSelected")}
            </Button>
            <div className="min-w-0 flex-1 basis-36">
              <Select
                size="sm"
                value={bulkDay}
                disabled={bulkApplying}
                aria-label={t("dayPanel.bulkSetDay")}
                onChange={(e) => setBulkDay(e.target.value)}
              >
                {renderBulkDayOptions()}
              </Select>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11"
              onClick={() => applyMobileBulk(bulkDay)}
              disabled={bulkApplying || selectedCount === 0 || !bulkDay}
            >
              {t("today.applyTo", { n: selectedCount })}
            </Button>
          </>
        )}
        {bulkMsgNode}
      </div>
    );
  }

  function renderMobileToday() {
    // #5485: overblikkets filter gælder også telefonens tabel.
    const rows = sortRoster(visibleRiders);
    const riderById = riderByIdMap;

    return (
      <div className="space-y-3">
        {runError && <p className="text-sm text-cz-danger">{runError}</p>}
        {ridersLoading ? (
          <div className={WRAP}>
            <div className="p-5"><SkeletonLines lines={12} /></div>
          </div>
        ) : riders.length === 0 ? (
          <EmptyState icon={<TeamIcon size={26} aria-hidden="true" />} title={t("noRiders")} />
        ) : (
          <TodayRowsMobile
            riders={rows}
            choices={QUICK_DAY_TYPES}
            metaFor={(riderId) => {
              const age = ageForSeason(riderById.get(riderId)?.birthdate, seasonYear);
              return [riderTypeLine(riderById.get(riderId)), age != null ? String(age) : null].filter(Boolean).join(" · ") || null;
            }}
            stageToday={racingTodayFor}
            forecastFor={forecastFor}
            renderGameDayStrip={showGameDayStrip ? renderGameDayStrip : undefined}
            forecastSettled={fatigueForecast.settled}
            pressedFor={(riderId) => {
              // Dagens EFFEKTIVE felt (programcellen foer planen), samme kilde som tabellens celle.
              const column = raceDayColumns.find((c) => c.state === "now") ?? raceDayColumns[0];
              const effective = column ? pressedChoiceFromSession(sessionFor(riderId, column)) : null;
              if (effective) return effective;
              const plan = planFor(riderId);
              return pressedChoice(plan?.focus ? dayTypeForProgram(plan) : null, sessionDayType(plan), !!plan?.focus);
            }}
            onChoose={handleOneTapChoice}
            renderReset={(riderId) => renderResetFor(riderId, true)}
            errorFor={(riderId) => (planActionError?.riderId === riderId ? planActionError.error : null)}
            busyFor={(riderId) => savingIds.has(riderId) || bulkApplying}
            locked={rowLocked({ trainedToday: runGate.trainedToday })}
            selectedRiderId={mobileRiderId}
            onSelectRider={(riderId) => setMobileRiderId((prev) => (prev === riderId ? null : riderId))}
            detailFor={renderRiderCard}
            openFirstForTour={tourActiveAtMount}
            picked={mobilePickMode ? selected : null}
            onTogglePick={toggleSelect}
            sortSlot={<RosterMobileSortControl header sort={rosterSort.sort} sortDir={rosterSort.sortDir} onSort={rosterSort.handleSort} scoreVisible={scoreVisible} t={t} />}
            bulkSlot={renderMobileBulkBar()}
          />
        )}
        <div className="pt-1">
          <Link
            to="/help?section=dailytraining"
            className="text-2xs text-cz-3 underline decoration-dotted hover:text-cz-accent"
          >
            {t("howTrainingWorksLink")}
          </Link>
        </div>
      </div>
    );
  }

  // ── #5485: sidens ene guld-knap (A2) ──────────────────────────────────────
  // Ingen knap når dagen er kørt eller ikke kan køres: så står statuslinjen
  // alene (sidehovedets undertitel + overblikkets femte celle). Mens
  // assistentens panel er åbent bærer dets "Accept selected" sidens gold
  // (#4522), så denne dæmpes til secondary.
  const overviewVariant = isShortLandscape && !isMobile ? "chips" : phoneLayout ? "compact" : "desktop";
  // Mens guld-knappen beder om dage, skal dagen stadig kunne køres. På desktop
  // står "Run now" i overblikkets statuscelle; telefonens overblik (compact og
  // chips) har ingen statuscelle, så knappen står dér ved siden af guld-knappen
  // i samme række (ingen ekstra højde, CodeRabbit på #5564).
  const showHeaderTrainingActions = !(programR5 && activeTab === "weekplan");
  const showSecondaryRunNow = runnable && primaryAction.kind === "setDays";
  const runNowBesidePrimary = overviewVariant !== "desktop" && showSecondaryRunNow;
  const runNowInOverview = overviewVariant === "desktop" && activeTab === "today" && !trainingR5 && showSecondaryRunNow;
  // Spor 9 (ejer 5/12): the lock line shows on every tab, Program included, so the
  // tabs stand in the same place without an empty gap. Program still has no Train
  // now (one gold button per view); the line only says what the day's lock does.
  const showTrainNowExplanation = runNowInOverview || primaryAction.kind === "run" || runNowBesidePrimary;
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
          onClick={handlePrimary}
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
          {primaryLabel}
        </Button>
      </span>
      {runNowBesidePrimary && (
        <span data-tour={tourAnchor("runNow")} className="inline-flex flex-none">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            iconLeft={<PlayIcon size={12} aria-hidden="true" />}
            onClick={handleRunToday}
            disabled={running || trainNow.pressing || trainNowChecking || trainNow.running || bulkApplying}
            loading={trainNow.running}
            className={isMobile ? "min-h-11 flex-none" : ""}
            data-testid="training-run-now"
          >
            {trainNow.running ? t("trainNow.running") : running ? t("loading") : t("overview.runNow")}
          </Button>
        </span>
      )}
    </span>
  );

  // Overblikkets femte celle: dagens status + en sekundær "Run now" mens
  // guld-knappen beder om dage, så dagen stadig kan køres uden at alle har en.
  // #5485 (rettet 23/9, #1936): er dagen kørt, siger cellen også at ændringer
  // nu gælder fra i morgen (tickModelDone i fuld længde som title).
  const overviewStatus = (
    <>
      <div className="min-w-0" data-tour={!phoneLayout ? tourAnchor("status") : undefined}>
        <div className="font-data text-3xs font-semibold uppercase tracking-[.08em] text-cz-3">{t("overview.status")}</div>
        <div className="mt-1.5 truncate text-[13px] text-cz-1" title={todayStatusText}>{todayStatusText}</div>
        {todayRun && (
          <div className="mt-0.5 truncate text-2xs text-cz-3" title={t("tickModelDone")} data-testid="training-tick-model-note">
            {t("overview.changesTomorrow")}
          </div>
        )}
      </div>
      {runNowInOverview && (
        <span data-tour={tourAnchor("runNow")} className="inline-flex flex-none">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            iconLeft={<PlayIcon size={12} aria-hidden="true" />}
            onClick={handleRunToday}
            disabled={running || trainNow.pressing || trainNowChecking || trainNow.running}
            loading={trainNow.running}
            data-testid="training-run-now"
          >
            {trainNow.running ? t("trainNow.running") : running ? t("loading") : t("overview.runNow")}
          </Button>
        </span>
      )}
    </>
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

  // #5485 (ejer-go 23/9): på telefonen står assistenten som en række LIGE
  // under overblikkets fire tal, over tabellen, i begge telefon-visninger
  // (beta-tabellen og #5124's D-047-gren). Samme lukkede række med tælling som
  // mockup 2; trykket åbner det samme panel lige under rækken.
  // #8279 (rettelse 15, ejer-go 16/11): på telefonen står assistenten og "Select
  // riders" som en hairline-række INDE i overblikskortet under træthedslinjen,
  // i stedet for et eget kort mellem overblikket og tabellen. Samme handlere og
  // test-id'er som den tidligere assistent-række; panelet (assistantPanel) folder stadig ud
  // under kortet.
  const showPhoneAssistant = !(decisionCardOn && !ridersLoading);
  const showPhoneSelect = phoneTodayView && activeTab === "today" && !mobilePickMode;
  const phoneAssistantFooterRow = (showPhoneAssistant || showPhoneSelect) ? (
    <div className="flex min-w-0 items-stretch border-t border-cz-border text-xs">
      {showPhoneAssistant && (
        <button
          type="button"
          onClick={handleOpenAssistantPanel}
          data-testid="training-assistant-row"
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-4 text-start text-xs transition-colors hover:bg-cz-subtle"
        >
          <StarIcon size={14} className="flex-none text-cz-3" aria-hidden="true" />
          <span className="flex-1 truncate font-semibold text-cz-1">{t("mobile.assistantTitle")}</span>
          <span className="font-data text-2xs tabular-nums text-cz-3">
            {t("mobile.assistantCount", { n: assistantSuggestionRows.length })}
          </span>
          <ChevronRightIcon size={14} className="flex-none text-cz-3" aria-hidden="true" />
        </button>
      )}
      {showPhoneSelect && (
        <button
          type="button"
          onClick={startMobilePick}
          data-testid="training-mobile-select-riders"
          className={`flex min-h-11 flex-none items-center px-4 font-medium text-cz-1 hover:underline ${showPhoneAssistant ? "border-s border-cz-border" : "ms-auto"}`}
        >
          {t("mobile.selectRiders")}
        </button>
      )}
    </div>
  ) : null;

  function renderBulkDayOptions() {
    return (
      <>
        <option value="">{t("dayPanel.bulkSetDay")}</option>
        <option value="smart">{t("bulkSmartFocusOption")}</option>
        <optgroup label={t("dayPanel.bulkWholeDay")}>
          <option value="rest">{t("dayPanel.dayType_rest")}</option>
          <option value="recovery">{t("dayPanel.dayType_recovery")}</option>
        </optgroup>
        {TRAINING_LEVELS.map((level) => (
          <optgroup key={level} label={`${t("dayPanel.dayType_training")} · ${t(`dayPanel.level_${level}`)}`}>
            {sessionsByLevelFor({ catalogV3 })[level].map((k) => (
              <option key={k} value={k}>{t(sessionI18nKey("dayPanel.session", k))}</option>
            ))}
          </optgroup>
        ))}
        <optgroup label={t("dayPanel.dayType_skill")}>
          {SKILL_SESSIONS.map((k) => (
            <option key={k} value={k}>{t(sessionI18nKey("dayPanel.session", k))}</option>
          ))}
        </optgroup>
      </>
    );
  }

  const bulkMsgNode = bulkMsg && (
    <span
      role="status"
      className={`text-xs ${bulkMsg.type === "ok" ? "text-cz-success" : bulkMsg.type === "partial" ? "text-cz-warning" : "text-cz-danger"}`}
    >
      {bulkMsg.text}
    </span>
  );

  // Rækkerne til desktop-tabellen. Type, alder og "egen plan" står i navnets
  // underlinje; resten af rytteren bor i kortet ét tryk væk (A3).
  function todayRowsFor(list) {
    return sortRoster(list).map((rider) => {
      const cond = condition[rider.id] ?? {};
      const age = ageForSeason(rider.birthdate, seasonYear);
      const cell = scoreVisible ? scoreCellFor(rider.id) : null;
      return {
        id: rider.id,
        name: `${rider.firstname} ${rider.lastname}`,
        sub: [
          riderTypeLine(rider),
          age != null ? String(age) : null,
          riderWeekPlans[rider.id] != null ? t("individualWeekPlanBadge") : null,
        ].filter(Boolean).join(" · "),
        form: cond.form ?? null,
        fatigue: cond.fatigue ?? null,
        tired: isTired(cond.fatigue),
        seasonPoints: seasonPointsFor(rider.id),
        // #6025: "nu -> i aften", samme prognose som telefonens raekke (#6021).
        fatigueTonight: rowForecast(forecastFor(rider.id)),
        noDay: !planFor(rider.id)?.focus && !racingTodayFor(rider.id),
        squad: rider.squad ?? null,
        score: cell
          ? {
              state: cell.state,
              value: cell.state === "score" || cell.state === "latest" ? cell.value : null,
              spark: trainingScore?.[rider.id]?.spark ?? null,
            }
          : null,
      };
    });
  }

  // #6110 S26: rækkerne til holdtabel B = de samme rækker + dage 70+, løbsdag og
  // assistentens bud (samme forslag som kortet, men for alle ryttere).
  function teamRowsFor(list) {
    return todayRowsFor(list).map((row) => ({
      ...row,
      daysOver: daysOverLimit(training.fatigueDays70, row.id),
      race: racingTodayFor(row.id) ? (racingToday[row.id]?.race ?? "") : null,
      assistant: assistantKindFor({
        noDay: row.noDay,
        suggested: decisionSuggestedIds.has(row.id),
        decided: decisionCardOn,
      }),
    }));
  }

  // Status der betyder noget FOR DAGEN (skade, høj skaderisiko) står under
  // navnet; akademi, kontrakt og pension står i kortet.
  function renderRowStatus(riderId) {
    const cond = condition[riderId] ?? {};
    const injury = injuryTimeLeft(cond, today);
    const injured = injury.count > 0;
    const highRisk = !injured && (cond.risk ?? 0) >= 0.05;
    if (!injured && !highRisk) return null;
    const msg = injured ? injuryBadgeMessage(injury, { compact: true }) : null;
    return (
      <div className="mb-1 flex flex-wrap gap-1">
        {injured && (
          <span
            className="rounded-cz-pill border border-cz-danger/30 bg-cz-danger-bg px-2 py-0.5 text-3xs text-cz-danger"
            title={injury.unit === "race_day" && injury.approxDate
              ? t("injuredApprox", { date: formatDate(injury.approxDate, "medium") })
              : undefined}
          >
            {t(msg.key, { days: msg.days })}
          </span>
        )}
        {highRisk && (
          <span className="rounded-cz-pill border border-cz-warning/20 bg-cz-warning/10 px-2 py-0.5 text-3xs text-cz-warning">
            {t("injuryRisk")}
          </span>
        )}
      </div>
    );
  }

  function renderNoDay(riderId) {
    const smart = smartDefaultFocus[riderId];
    const canUseSmart = smart && SESSION_INTENSITY[smart];
    return (
      <div className="flex items-center justify-between gap-2 rounded-cz border border-dashed border-cz-border bg-cz-warning-bg px-2.5 py-1 text-xs text-cz-warning">
        <span>{t("today.noDaySet")}</span>
        {canUseSmart && (
          <button
            type="button"
            disabled={savingIds.has(riderId) || bulkApplying}
            onClick={() => handleDayChoice(riderId, smart)}
            className="text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50"
          >
            {t("today.useAssistantPick", { session: t(sessionI18nKey("dayPanel.session", smart)) })}
          </button>
        )}
      </div>
    );
  }

  // ── #5932: Program-fanens tre under-faner (ejer-godkendt mockup 1/10) ─────
  // Plan: EET kort med "Plan for" + "Fatigue tonight" i top-raekken. For holdet
  // er "Whole day" den gamle ugeplan (samme kladde/gem som foer);
  // for en rytter hans 35 felter eller hans egen intensitets-uge.
  // Week plan- og Individual weekly plans-kortene er vaek her; ryttere med egen
  // plan staar som chips. (#6030: den gamle flag-fra-fane er slettet.)
  function renderPlanSubTab() {
    const isTeam = weekPlanFor === "team" || !riderByIdMap.has(weekPlanFor);
    const key = isTeam ? "team" : weekPlanFor;
    const rider = isTeam ? null : riderByIdMap.get(key);
    const draft = isTeam ? (activeWeekDays ?? flatWeekTemplate()) : riderWeekDraftFor(key);
    const saved = isTeam ? (weekPlan ?? flatWeekTemplate()) : (riderWeekPlans[key] ?? flatWeekTemplate());
    const changed = WEEKDAY_KEYS.filter(
      (weekday) => (draft[weekday]?.intensity ?? "normal") !== (saved[weekday]?.intensity ?? "normal"),
    ).length;
    const ordered = sortRows(riders, (r) => `${r.lastname ?? ""} ${r.firstname ?? ""}`, "asc");
    // #6000: en rytter der foelger en gruppe har gruppens plan, ikke en egen.
    const groupOf = trainingGroups.enabled ? groupNameByRider(trainingGroups.groups) : new Map();
    const hasOwn = (r) => riderWeekPlans[r.id] != null && !groupOf.has(r.id);
    const baseOptions = [
      { value: "team", label: t("weekPlan.team", { n: riders.length }) },
      ...ordered.map((r) => ({
        value: r.id,
        label: `${r.firstname} ${r.lastname}${hasOwn(r) ? ` · ${t("individualWeekPlanBadge")}` : ""}`,
      })),
    ];
    const options = trainingGroups.enabled
      ? planForWithGroups(baseOptions, trainingGroups.groups, {
        count: (n) => t("groups.count", { n }),
        newGroup: t("groups.newOption"),
        followerLabel: (id) => (groupOf.has(id) ? `${riderByIdMap.get(id)?.firstname} ${riderByIdMap.get(id)?.lastname} · ${groupOf.get(id)}` : null),
      })
      : baseOptions;
    const choosePlanFor = (value) => {
      if (value === NEW_GROUP_VALUE) { setGroupDialog({ group: null }); return; }
      setPlanCellError(null);
      setWeekPlanFor(value);
    };
    const activeGroup = trainingGroups.enabled ? trainingGroups.groups.find((g) => g.id === groupIdOf(weekPlanFor)) : null;
    if (activeGroup) {
      return (
        <TrainingGroupsPlan
          weekdays={WEEKDAY_KEYS}
          todayWeekday={todayWeekday}
          columns={dayClose ? buildRaceDayColumns({ raceDayCount: PROGRAM_SLOTS }) : raceDayColumns}
          planFor={weekPlanFor}
          planForOptions={options}
          onPlanFor={choosePlanFor}
          group={activeGroup}
          client={trainingGroups}
          forecast={fatigueForecast.forecast}
          lockedFor={(id) => todayLockedSlots(fatigueForecast.forecast, id)}
          ranFor={(id) => ranSlotsFor(fatigueForecast.forecast, id)}
          catalog={programs.catalog}
          riderShortName={(id) => `${riderByIdMap.get(id)?.firstname?.charAt(0) ?? ""}. ${riderByIdMap.get(id)?.lastname ?? ""}`}
          onEdit={() => setGroupDialog({ group: activeGroup })}
        />
      );
    }
    // Holdets tal: den mest traette rytter i aften (et gennemsnit ville skjule
    // netop den rytter grænsen handler om).
    let forecastEntry = null;
    if (isTeam) {
      for (const entry of Object.values(fatigueForecast.forecast?.riders ?? {})) {
        const fatigue = entry?.fatigue;
        if (fatigue != null && Number.isFinite(fatigue) && fatigue > (forecastEntry?.fatigue ?? -Infinity)) {
          forecastEntry = entry;
        }
      }
    } else {
      forecastEntry = forecastFor(key);
    }
    const ownDays = isTeam ? null : riderWeekPlans[key];
    const seedDays = isTeam ? null : programs.seeds?.[key];
    const isSeed = !isTeam && !isProgramPlan(ownDays, WEEKDAY_KEYS) && isProgramPlan(seedDays, WEEKDAY_KEYS);
    const cells = !isTeam
      ? {
        days: isSeed ? seedDays : ownDays,
        isSeed,
        program: programs.catalog.find((p) => p.key === programs.assigned?.[key]) ?? null,
        lockedToday: todayLockedSlots(fatigueForecast.forecast, key),
        ranToday: ranSlotsFor(fatigueForecast.forecast, key),
        busy: programs.busy,
        onSetCell: async (weekday, slotIndex, session) => {
          const result = await programs.setCell(key, weekday, slotIndex, session);
          setPlanCellError(result.ok ? null : t(trainNowSaveErrorKey(result.error, "programs.error")));
        },
        message: planCellError,
      }
      : null;
    return (
      <TrainingPlanCard
        plainNotes
        weekdays={WEEKDAY_KEYS}
        todayWeekday={todayWeekday}
        todayLocked={trainNow.status.locked && !trainNow.status.settled} // #6139
        // #4629: med training_tick_per_race_day on (dayClose findes) bærer hver
        // dato PROGRAM_SLOTS løbsdage, og gitteret viser dem alle.
        columns={dayClose ? buildRaceDayColumns({ raceDayCount: PROGRAM_SLOTS }) : raceDayColumns}
        planFor={key}
        planForOptions={options}
        onPlanFor={choosePlanFor}
        forecast={forecastEntry ? (
          <FatigueForecast
            entry={forecastEntry}
            settled={fatigueForecast.settled}
            label={isTeam ? t("forecast.teamLabel") : null}
          />
        ) : null}
        intro={isTeam
          ? t("weekPlan.teamIntro")
          : t("individualWeekPlanIntro", { name: `${rider.firstname} ${rider.lastname}` })}
        intensity={{
          intensities: TRAINING_INTENSITIES,
          intensityFor: (weekday) => draft[weekday]?.intensity ?? "normal",
          onSetDay: (weekday, intensity) =>
            (isTeam ? setWeekDraftDay(weekday, intensity) : setRiderWeekDraftDay(key, weekday, intensity)),
          changedCount: changed,
          saving: isTeam ? !!savingWeekPlan : savingRiderWeekPlanId === key,
          onSave: () => (isTeam ? handleSaveWeekPlan() : handleSaveRiderWeekPlan(key)),
          onUndo: () => {
            if (isTeam) setWeekDraft(null);
            else setRiderWeekDraftMap((prev) => { const next = { ...prev }; delete next[key]; return next; });
          },
          resetLabel: isTeam
            ? (weekPlan ? t("weekRhythmResetButton") : null)
            : (riderWeekPlans[key] != null ? t("individualWeekPlanRemove") : null),
          onReset: () => (isTeam ? handleResetWeekPlan() : handleRemoveRiderWeekPlan(key)),
          message: isTeam ? weekPlanMsg : riderWeekMsgMap[key] ?? null,
        }}
        cells={cells}
        ownPlans={ordered.filter(hasOwn).map((r) => ({ id: r.id, name: `${r.firstname.charAt(0)}. ${r.lastname}` }))}
        onOpenOwnPlan={(riderId) => { setPlanCellError(null); setWeekPlanFor(riderId); }}
      />
    );
  }

  function renderProgramTab() {
    if (trainingW1) return ( // #7947 W1 v2: samme data og kladder som R5, ejerens ugeplan-design
      <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><ProgramWeekV2 riders={riders} weekdays={WEEKDAY_KEYS} todayWeekday={todayWeekday} todayLocked={trainNow.status.locked && !trainNow.status.settled}
        riderWeekPlans={riderWeekPlans} programs={programs} groups={trainingGroups} forecast={fatigueForecast.forecast} fatigueRules={fatigueRules}
        catalogV3={catalogV3} effortLevels={training.effortLevels === true} mobile={isMobile} onClearRider={clearRiderWeekPlan}
        drafts={programR5Drafts} onDrafts={setProgramR5Drafts} onOpenGroups={() => setTab("groups")}
        rotationDrafts={rotationDrafts} setRotationDrafts={setRotationDrafts} weekDrafts={weekBlockDrafts} setWeekDrafts={setWeekBlockDrafts}
        request={r5ProgramRequest} onRequestHandled={clearR5ProgramRequest} /></I18nReadyGate>
    );
    if (programR5) return ( // #7456: R5's Program tab behind training_page_r5
      <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><ProgramR5 riders={riders} weekdays={WEEKDAY_KEYS} todayWeekday={todayWeekday} todayLocked={trainNow.status.locked && !trainNow.status.settled}
        riderWeekPlans={riderWeekPlans} programs={programs} groups={trainingGroups} forecast={fatigueForecast.forecast} fatigueRules={fatigueRules}
        catalogV3={catalogV3} effortLevels={training.effortLevels === true} actionsEl={programR5Actions} mobile={isMobile} onClearRider={clearRiderWeekPlan}
        drafts={programR5Drafts} onDrafts={setProgramR5Drafts}
        rotationDrafts={rotationDrafts} setRotationDrafts={setRotationDrafts} weekDrafts={weekBlockDrafts} setWeekDrafts={setWeekBlockDrafts}
        request={r5ProgramRequest} onRequestHandled={clearR5ProgramRequest} /></I18nReadyGate>
    );
    const subLabel = (sub) => (sub === "limit"
      ? (isMobile ? t("subtabs.limitShort") : t("subtabs.limit"))
      : t(`subtabs.${sub}`));
    return (
      <div className="space-y-3" data-testid="training-program-tab">
        {programSubTabs.length > 1 && (
          <Segmented
            label={t("subtabs.label")}
            value={activeSub}
            onChange={setSub}
            options={programSubTabs.map((sub) => ({ value: sub, label: subLabel(sub) }))}
            className={isMobile ? "flex w-full [&>button]:flex-1 [&>button]:min-h-11" : ""}
          />
        )}
        {activeSub === "programs" && programsOn ? (
          <TrainingProgramList
            weekdays={WEEKDAY_KEYS}
            riders={sortRows(riders, (r) => `${r.lastname ?? ""} ${r.firstname ?? ""}`, "asc").map((r) => ({
              id: r.id,
              name: `${r.firstname} ${r.lastname}`,
              type: r.primary_type ?? null,
            }))}
            catalog={programs.catalog}
            assigned={programs.assigned}
            busy={programs.busy || trainingGroups.busy}
            groups={trainingGroups.enabled ? trainingGroups.groups.map((g) => ({ value: groupValue(g.id), label: t("groups.putOnGroup", { name: g.name }) })) : []}
            onApply={(programKey, target) => (groupIdOf(target)
              ? trainingGroups.putProgram(groupIdOf(target), programKey)
              : programs.applyProgram(programKey, target))}
            sessionShort={(session) => t(sessionI18nKey("mobile.sessionShort", session), {
              defaultValue: session === "rest" || session === "recovery"
                ? t(`dayPanel.dayType_${session}`) : t(sessionI18nKey("dayPanel.session", session)),
            })}
          />
        ) : activeSub === "limit" ? (
          <FatigueRulePanel
            rules={fatigueRules}
            groupExceptions={trainingGroups.enabled && trainingGroups.groups.length > 0
              ? <GroupFatigueExceptions groups={trainingGroups.groups} busy={trainingGroups.busy} onSave={trainingGroups.setFatigue} />
              : null}
          />
        ) : renderPlanSubTab()}
        {groupDialog && (
          <TrainingGroupDialog
            open
            group={groupDialog.group}
            riders={sortRows(riders, (r) => `${r.lastname ?? ""} ${r.firstname ?? ""}`, "asc").map((r) => ({
              id: r.id, name: `${r.firstname} ${r.lastname}`, type: r.primary_type ?? null,
            }))}
            groups={trainingGroups.groups}
            busy={trainingGroups.busy}
            onClose={() => setGroupDialog(null)}
            onSave={async (name, riderIds) => {
              const editing = groupDialog.group;
              const result = editing ? await trainingGroups.update(editing.id, { name, riderIds }) : await trainingGroups.create(name, riderIds);
              if (!result.ok) return false;
              const created = editing ?? result.groups?.[result.groups.length - 1];
              if (created) { setPlanCellError(null); setWeekPlanFor(groupValue(created.id)); }
              setGroupDialog(null);
              return true;
            }}
            onDelete={async () => {
              const result = await trainingGroups.remove(groupDialog.group.id);
              if (!result.ok) return false;
              setWeekPlanFor("team");
              setGroupDialog(null);
              return true;
            }}
          />
        )}
      </div>
    );
  }

  // ── #5485: fanen Today på desktop ─────────────────────────────────────────
  function renderDesktopToday() {
    // #6110 S26: med flaget on er holdtabellen B (kolonner + assistent) den eneste tabel.
    const rowsFor = /** @type {(list: any[]) => any[]} */ (decisionFlagOn ? teamRowsFor : todayRowsFor);
    const groupsForTable = groupByType
      ? groupRidersByType(visibleRiders).map((group) => ({
          key: group.type,
          label: groupLabel(group.type),
          count: t("groupCount", { n: group.riders.length }),
          rows: rowsFor(group.riders),
        }))
      : null;
    const toggleOpenRider = (riderId) => setOpenRiderId((prev) => (prev === riderId ? null : riderId));
    const renderTodayDay = (riderId, isFirst) => {
      const rider = riderByIdMap.get(riderId);
      return (
        <TrainingDaySelect
          riderName={rider ? `${rider.firstname} ${rider.lastname}` : ""}
          plan={planFor(riderId)}
          pendingChoice={pendingChoices.get(riderId)?.choice}
          busy={savingIds.has(riderId) || bulkApplying}
          error={planActionError && planActionError.riderId === riderId ? planActionError.error : null}
          onChoose={(choice) => handleDayChoice(riderId, choice)}
          dataTour={isFirst ? "training-focus" : undefined}
          justSaved={lingerIds.has(riderId)}
        />
      );
    };
    // Segmenterne bruger overblikkets filter (samme tilstand og samme rytterlister).
    const segmentsNode = decisionFlagOn ? (
      <Segmented
        label={t("decision.segLabel")}
        value={overviewFilter ?? "all"}
        onChange={(next) => setOverviewFilter(next === "all" ? null : /** @type {any} */ (next))}
        options={[
          { value: "all", label: t("decision.segAll", { n: riders.length }) },
          { value: "training", label: t("decision.segTraining", { n: overview.training.length }) },
          { value: "racing", label: t("decision.segRacing", { n: overview.racing.length }) },
          { value: "tired", label: t("decision.segTired", { from: TIRED_FATIGUE_FROM, n: overview.tired.length }) },
        ]}
      />
    ) : null;
    const toolbar = (
      <>
        <div className="flex flex-wrap items-center gap-2.5">
          {segmentsNode && overviewFilter !== "needsDay" ? (
            segmentsNode
          ) : activeFilterLabel ? (
            <>
              <span className="text-[13px] text-cz-2">{t("overview.showing", { label: activeFilterLabel })}</span>
              <button type="button" onClick={() => setOverviewFilter(null)} className="text-xs font-medium text-cz-accent-t hover:underline">
                {t("overview.showAll")}
              </button>
            </>
          ) : (
            <span className="font-data text-xs text-cz-3">{t("today.count", { n: riders.length })}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <RosterMobileSortControl
            inline
            sort={rosterSort.sort}
            sortDir={rosterSort.sortDir}
            onSort={rosterSort.handleSort}
            scoreVisible={scoreVisible}
            t={t}
          />
          <Checkbox checked={groupByType} onChange={(e) => setGroupByType(e.target.checked)} label={t("groupByType")} />
          {/* #4522: assistentens forslag — flyttet fra sidehovedet til
              tabellens værktøjslinje (en tabel-handling, ikke sidens).
              #5485 (ejer-go 23/9): en rigtig sekundær knap med ramme, ikke et
              tekst-link. Sidens ene gold er stadig guld-knappen. */}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            iconLeft={<StarIcon size={13} aria-hidden="true" />}
            onClick={handleOpenAssistantPanel}
            data-testid="training-assistant-button"
          >
            {t("assistantSuggestions.openButton")}
          </Button>
          <Link
            to="/help?section=dailytraining"
            className="whitespace-nowrap text-2xs text-cz-3 underline decoration-dotted hover:text-cz-accent"
          >
            {t("howTrainingWorksLink")}
          </Link>
        </div>
      </>
    );

    // #6523: altid synlig linje. Scope = alle i visningen
    // naar intet er markeret, ellers de markerede.
    const bulkBar = (
      <div
        className="flex flex-wrap items-center gap-2.5 border-b border-cz-border bg-cz-subtle px-3 py-2"
        data-testid="training-bulk-bar"
      >
        <span className="text-[13px] font-semibold text-cz-1">{t("today.bulkLead")}</span>
        <span className="text-[13px] font-semibold tabular-nums text-cz-1" data-testid="training-bulk-scope">
          {bulkScope.kind === "selected"
            ? t("selected", { n: bulkScope.ids.length })
            : t("today.bulkScopeAll", { n: bulkScope.ids.length })}
        </span>
        <span className="text-[13px] text-cz-3">{t("today.bulkTo")}</span>
        <div className="w-56">
          <Select
            size="sm"
            value={bulkDay}
            disabled={bulkApplying}
            aria-label={t("dayPanel.bulkSetDay")}
            onChange={(e) => setBulkDay(e.target.value)}
          >
            {renderBulkDayOptions()}
          </Select>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={handleBulkApply}
          disabled={bulkApplying || bulkScope.ids.length === 0}
          data-testid="training-bulk-apply"
        >
          {bulkApplying ? t("bulkApplying") : t("today.bulkApply")}
        </Button>
        {selectedCount > 0 ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearSelection} disabled={bulkApplying}>
            {t("today.clear")}
          </Button>
        ) : (
          <span className="ms-auto text-xs text-cz-3">{t("today.bulkHint")}</span>
        )}
        {bulkMsgNode}
      </div>
    );

    return (
      <div className="space-y-3">
        {assistantPanel}
        {runError && <p className="text-sm text-cz-danger">{runError}</p>}
        {ridersLoading ? (
          <div className={WRAP}>
            <div className="p-5">
              <SkeletonLines lines={18} />
            </div>
          </div>
        ) : riders.length === 0 ? (
          <EmptyState icon={<TeamIcon size={26} aria-hidden="true" />} title={t("noRiders")} />
        ) : (
          <div ref={rosterTableRef}>
            {decisionFlagOn ? (
              <TrainingTeamTableB
                bulkBar={bulkBar}
                onSetGroup={handleSetGroup}
                setForGroupLabel={t("today.setForGroup")}
                rows={groupsForTable ? [] : rowsFor(visibleRiders)}
                groups={groupsForTable}
                showScore={scoreVisible}
                sort={rosterSort.sort}
                sortDir={rosterSort.sortDir}
                onSort={rosterSort.handleSort}
                selected={selected}
                allSelected={allSelected}
                onToggleSelect={toggleSelect}
                onToggleAll={toggleSelectAll}
                openId={openRiderId}
                onToggleOpen={toggleOpenRider}
                renderDay={renderTodayDay}
                renderReset={renderResetFor}
                renderDetail={renderRiderCard}
                renderGameDayStrip={showGameDayStrip ? renderGameDayStrip : undefined}
                renderStatus={renderRowStatus}
                renderNoDay={renderNoDay}
                onUse={(riderId) => handlePlanChange(riderId, "recovery", null)}
                toolbar={toolbar}
                forecastSettled={fatigueForecast.settled}
                limit={TIRED_FATIGUE_FROM}
                empty={visibleRiders.length === 0 ? <p className="text-sm text-cz-3">{t("overview.emptyFiltered")}</p> : null}
              />
            ) : (
            <TrainingTodayTable
              bulkBar={bulkBar}
              onSetGroup={handleSetGroup}
              setForGroupLabel={t("today.setForGroup")}
              raceDaysHint={t("today.raceDaysHint")}
              rows={groupsForTable ? [] : todayRowsFor(visibleRiders)}
              groups={groupsForTable}
              columns={raceDayColumns}
              cellFor={cellFor}
              showScore={scoreVisible}
              sort={rosterSort.sort}
              sortDir={rosterSort.sortDir}
              onSort={rosterSort.handleSort}
              selected={selected}
              allSelected={allSelected}
              onToggleSelect={toggleSelect}
              onToggleAll={toggleSelectAll}
              openId={openRiderId}
              onToggleOpen={toggleOpenRider}
              renderDay={renderTodayDay}
              renderReset={renderResetFor}
              renderDetail={renderRiderCard}
              renderGameDayStrip={showGameDayStrip ? renderGameDayStrip : undefined}
              renderStatus={renderRowStatus}
              renderNoDay={renderNoDay}
              toolbar={toolbar}
              forecastSettled={fatigueForecast.settled}
              empty={visibleRiders.length === 0 ? <p className="text-sm text-cz-3">{t("overview.emptyFiltered")}</p> : null}
            />
            )}
          </div>
        )}
        {!ridersLoading && riders.length > 0 && (
          <div className={COUNT}>{t("groupCount", { n: visibleRiders.length })}</div>
        )}
      </div>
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
  const r5Today = trainingR5 ? {
    riders, loading: ridersLoading, phone: phoneLayout, seasonYear, activeSeasonNumber, today, todayWeekday, condition, planFor, riderWeekPlans,
    settledToday: todayRowByRider, // #7947 Codex P2: koerte felter fra kvitteringen, ikke fra planen
    settledGameDays: /** @type {{ expected_game_days?: number[] | null } | null} */ (todayRun)?.expected_game_days ?? null, // #8533 Codex P2: felt = datoens loebsdag, ikke kvitteringens raekkefoelge
    racingToday, forecast: fatigueForecast.forecast, programAssigned: programs.assigned, programCatalog: programs.catalog ?? [], groups: trainingGroups.groups ?? [],
    fatigueDays70: training.fatigueDays70, smartDefaultFocus, trainedToday: runGate.trainedToday, savingIds, pendingChoices, bulkApplying, justSaved: lingerIds,
    planError: planActionError, runError, decisionRows: decisionCardOn ? decisionRows : null, fatigueRules: fatigueRules.data, assistantPanel, bulkMessage: bulkMsgNode,
    onPlan: handlePlanChange, onBulk: applyBulkChoice, onPickSession: setFocusPanelRiderId, onReset: handleResetToTeamProgram, onClearPlan: handleClearPlan,
    onOpenPlan: openOwnPlan, onOpenPrograms: () => setSub("programs"), onEditFatigueRule: openFatigueRule,
    week: trainingWeek.week, onEditWeekday: openProgramWeekday, // #8580
    onWeekChanged: () => { trainingWeek.reload(); reloadForecast(); }, // #8592
    onOpenAssistant: handleOpenAssistantPanel, renderCard: renderRiderCard,
    effortLevels: training.effortLevels === true, // #7947 PR 3: Let/Mellem/Haard (training_effort_levels)
  } : null;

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
        // stand still. Until the roster arrives a skeleton holds the button's place (#9156).
        // W1's Program shows the same button as a secondary one (see the variant above).
        actions={showHeaderTrainingActions || trainingW1
          ? (primaryButton ?? (isMobile && rosterMayRevealPrimary ? <Skeleton className="h-11 w-28" /> : null))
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
            {overview.needsDay.length > 0 && (
              <span className="ms-1 font-data text-2xs tabular-nums text-cz-3">{overview.needsDay.length}</span>
            )}
          </Tab>
          <Tab value="weekplan">{t("tabs.program")}</Tab>
          {trainingW1 && <Tab value="groups">{t("groups.section_groups")}</Tab>}
          <Tab value="development">{t("tabs.development")}</Tab>
          <Tab value="report">{t("tabs.report")}</Tab>
        </TabList>

      <TabPanel value="today">
      {trainingR5 ? <I18nReadyGate ns="trainingR5" fallback={<TabFallback />}><Suspense fallback={<TabFallback />}><TodayR5Lazy r5={r5Today} /></Suspense></I18nReadyGate> : (
      <div className="space-y-3">
      {decisionCardOn && !ridersLoading && (
        <DailyDecision
          rows={decisionRows}
          compact={phoneLayout}
          onUse={(row) => handlePlanChange(row.riderId, row.dayType, null)}
        />
      )}
      {/* #5485 (aendring 1): overblikket øverst. Et tryk filtrerer tabellen. */}
      <div data-tour={phoneLayout ? tourAnchor("status") : undefined}>
        <TrainingOverview
          cells={overviewCells}
          active={overviewFilter}
          onToggle={toggleOverviewFilter}
          variant={overviewVariant}
          status={overviewStatus}
          footer={<>
            <FatigueRuleSummary data={fatigueRules.data} onEdit={() => setSub("limit")} />
            {phoneTodayView && overviewVariant !== "chips" && phoneAssistantFooterRow}
          </>}
        />
      </div>
      {/* #5485 (ejer-go 23/9): assistenten rykket OP på telefonen — rækken
          lige under overblikkets fire tal, over tabellen, i begge telefon-
          visninger. Desktop (og telefon på langs uden beta) har knappen i
          tabellens værktøjslinje. */}
      {/* Codex på #8311: chips-varianten (telefon på langs) tegner ikke overblikkets
          fod, så dér står rækken i sit eget hairline-kort, ellers ville Assistant
          og Select riders forsvinde i den retning. */}
      {phoneTodayView && overviewVariant === "chips" && phoneAssistantFooterRow && (
        <div className="overflow-hidden rounded-cz border border-cz-border bg-cz-card [&>div]:border-t-0">
          {phoneAssistantFooterRow}
        </div>
      )}
      {phoneTodayView && assistantPanel}
      {/* #3643/#5485: desktop (og telefon på langs) får den nye tabel,
          telefonen sin løbsdags-tabel. #6030: training_mobile_table er on for
          alle, så #5124's D-047-gren (telefonen uden flaget) er slettet. */}
      {phoneTodayView ? renderMobileToday() : renderDesktopToday()}
      </div>
      )}
      </TabPanel>

      {/* #5485 (aendring 6): fanen Week plan — holdets plan og hver rytters
          egen plan i ét gitter, valgt med "Plan for". Ingen nye API-kald:
          weekPlan/riderWeekPlans kommer fra useTraining som før. */}
      <TabPanel value="weekplan">
        <Suspense fallback={<TabFallback />}>
        {/* #5932 (ejer-godkendt mockup 1/10): fanen har under-faner, et kort
            pr. under-fane. #6030: felterne er on for alle, saa den gamle
            ugeplan-fane uden under-faner er slettet. */}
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
        <DevelopmentXpSwitch runs={receiptRuns} roster={ridersLoading ? null : riders} onChangeFocus={setFocusPanelRiderId} estimateFor={estimateFor} seasonGains={seasonGainsByRider} racingToday={racingToday} ageFor={(id) => { const r = /** @type {any[]} */ (riders).find((/** @type {any} */ x) => x.id === id); return r ? ageForSeason(r.birthdate, seasonYear) : null; }}>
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
                const plan = planFor(rider.id);
                const busy = savingIds.has(rider.id) || bulkApplying;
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
                        busy={busy}
                        smartFocus={smartDefaultFocus[rider.id]}
                        error={planActionError?.riderId === rider.id ? planActionError.error : null}
                        onOpen={() => setFocusPanelRiderId(rider.id)}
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
        focus={focusPanelRider ? planFor(focusPanelRider.id)?.focus ?? null : null}
        intensity={focusPanelRider ? planFor(focusPanelRider.id)?.intensity ?? "normal" : "normal"}
        trainability={focusPanelRider ? trainability[focusPanelRider.id] ?? null : null}
        assistantFocus={focusPanelRider ? smartDefaultFocus[focusPanelRider.id] ?? null : null}
        saving={savingIds.has(focusPanelRiderId)}
        error={planActionError?.riderId === focusPanelRiderId ? planActionError.error : null}
        onSave={handleFocusPanelSave}
        onClear={handleFocusPanelClear}
      />
    </div>
  );
}
