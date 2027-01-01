// RaceTacticsTab — løbssidens Taktik-fane (#4613, variant A godkendt 6/9).
//
// Afløser to separate kort der stod under hinanden på den gamle løbsside:
// intentions-fladen (#4632, RaceIntentionPanel) og taktik-ordre-kortet (#4246,
// TacticsCard). De havde hver sin etape-forståelse, hver sin gem-knap og hver
// sin overskrift — to guld-knapper på samme skærm og to steder at sætte "hvad
// skal han i dag". Fanen har nu:
//
//   · ÉN etape-vælger øverst. Kørte/låste etaper kan åbnes, men er read-only
//     ("det du sendte dem ud med") — aldrig et gem på en etape der er startet.
//   · Holdplanen (kaptajn, udbrud, sprint-tog) for den åbne etape.
//   · Én række pr. rytter med BÅDE dagens intention og dagens ordrer, under
//     samme etape.
//   · ÉN guld-knap, "Gem etape N", der gemmer begge dele for den åbne etape.
//     "Kopiér til etape N+1" er sekundær.
//
// To endpoints, ét gem:
//   GET/PUT /api/races/:raceId/stage-roles          → intentionen (alle etaper)
//   GET     /api/races/:raceId/team-orders          → ordrer + lås pr. etape
//   PUT     /api/races/:raceId/team-orders/:stage   → ordren for ÉN etape
//
// #6095: intentionens PUT erstatter KUN de etaper kladden har ændret (`stages`)
// og afvises med stage_roles_conflict, hvis en af dem er ændret et andet sted
// siden indlæsning. Et gem af etape 4 kan aldrig røre etape 5's intention, heller
// ikke fra en fane med en ældre kladde (Giro della Penisola 2/10).
//
// FOG OF WAR: ingen tal, ingen procenter, ingen loft-signaler. Trinnene kommer
// fra serverens `valid_efforts`, aldrig fra en hardkodet liste her.
//
// #4980 (spillerønske thelamba 7/9): ROLE-kolonnen er ikke længere ren visning.
// Efter #4613 kunne man ikke finde HVOR man skifter en rytters rolle — især
// midt i et etapeløb, når kaptajnen er styrtet. Kolonnen har nu en kompakt
// vælger med præcis de fem roller backenden kender. Rollen gælder stadig HELE
// løbet (ejer 6/9): et valg skrives på alle ULÅSTE etaper, aldrig kun den åbne,
// og en anden indehaver af en eksklusiv rolle (kaptajn / spurtkaptajn / jæger)
// demoteres i samme gem — ellers afviser serveren hele PUT'en med
// stage_roles_role_overlap. Ingen ny guld-knap: ændringen gemmes af fanens
// eksisterende "Gem etape N".
//
// #4979: etapeprofilen for den ÅBNE etape ligger i en tynd række over kortet
// (RaceStageProfileRow) — man skal kunne se hvad man sætter taktik til.
//
// #4992 (spillerønske egomadsen 7/9): ROUTE MATCH-kolonnen mellem ROLE og
// INTENTION viser hvor godt rytteren passer til DEN ÅBNE etape (0-100, samme
// FitBar som Hold-fanen/holdudtagelsen bruger). Tallet kommer fra stage-roles-
// svarets `stage_fit` — beregnet af serveren med samme terrainScore som fit,
// bare pr. etape — og skifter derfor når man klikker en anden etape. Kolonnen
// er den ENESTE sorterbare i fanen (Egos oprindelige ønske: "sortere i rute-
// match på de enkelte etaper"); uden et klik står listen i holdets udtagelses-
// rækkefølge som før, og sorteringen følger sidens konvention: første klik =
// bedst øverst, næste klik vender retningen.

//
// #6067: løb med regel-revisionen orders_gc_v1 (#5955/#5978) får tre ting, og
// legacy-løb er uændrede: en linje i hovedet der siger hvilke regler løbet
// bruger (før gem), jagt-stancen med de nye labels plus én linje om den
// begrænsede GC-reaktion, og én linje om at kaptajn/spurtkaptajn/hjælper kun
// går i morgenudbrud med "Forsøg udbrud". Ordre-halvdelen er preview-gated for
// legacy, men vises altid under orders_gc_v1: dér styrer ordrerne udbruddet.
// Revisionen læses direkte fra races (RLS: offentlig SELECT); en fejlet
// læsning betyder legacy, aldrig de nye regler. Prosaen bor i Hjælp.

import { useState, useContext, useEffect, useMemo, useCallback, useRef, Suspense } from "react";
import { lazyWithRetry } from "../../lib/lazyWithRetry.js"; // #8297: panelets stykke med retry-vaernet (#5014)
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import i18n from "i18next";
import { useConsent } from "../../lib/consent.jsx";
import { trackJerseyHuntSelection } from "../../lib/vercelAnalyticsIntegration.jsx";
import { authHeaders, supabase } from "../../lib/supabase"; // #4348: kanonisk kopi
import {
  breakawayStanceLabelKey,
  isOrdersGcRevision,
  ordersVisible,
  surfaceRaceRulesRevision,
} from "../../lib/ordersGcSurface.ts";
import { apiFetch } from "../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { profileLabelKey } from "../../lib/stageProfileConfig.js";
import { formatLocalTime } from "../../lib/intl.js";
import { relativeDayKey } from "../../lib/stageScheduleConfig.js";
import { LockIcon, CheckIcon, Button, Section, SectionHeader, SkeletonLines } from "../ui/index.js";
import SortableTh from "../ui/SortableTh.jsx";
import { SENTENCE_CASE } from "../ui/sentenceCase.ts";
import FitBar from "../racehub/FitBar.jsx";
import RaceStageProfileRow from "./RaceStageProfileRow.jsx";
import StageProfileCard from "./StageProfileCard.jsx";
import { stageRouteMatch, routeMatchComparator } from "../../lib/lineupInsight.js";
import { tacticsRoleAvailability } from "../../lib/tacticsRoleAvailability.ts";
import TimeLimitRiskMark from "./TimeLimitRiskMark.tsx"; // #7715
import { showsTimeLimitOut, showsTimeLimitRisk } from "../../lib/timeLimitRisk7715.ts"; // #7715
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../../lib/reloadGate.js";
import {
  buildDraftMatrix,
  changedStages,
  diffToOverrides,
  isDirty,
  overridesIndex,
  resolveCell,
  applyRoleForRest,
  asStoredBySave,
  SELECTABLE_ROLES,
} from "../../lib/stageRoleMatrixLogic.js";
import {
  DEFAULT_EFFORT,
  effortsForStage,
  isIndividualTimeTrialProfile,
  effortForStage,
  withIndividualTimeTrialEfforts,
  intentionFor,
  setIntention,
  copyStageIntentions,
  nextEditableStage,
  stageIntentionCounts,
  untouchedStages,
  baseRoleForRider,
} from "../../lib/raceIntention.js";
import {
  BREAKAWAY_STANCES,
  hasSprintCaptain,
  roleDefaultFor,
  setBreakawayStance,
  teamPlanKey,
  toggleLeadout,
  toggleTryBreak,
  withIntentionEfforts,
} from "../../lib/tacticsPlan.js";
import { defaultOrderForStage, fetchTeamOrders, orderForStage, saveTacticsCard, tacticsCardBody } from "../../lib/tacticsOrdersAdapter.js";
import { attackKept7884, movedAttacks7884, replacedStages9993, shownOrder9993, writeShown9993 } from "../../lib/roleChangePlans9993.ts"; // #9993
import { roadOrdersAvailable, withoutRoadOrders } from "../../lib/tacticsProfileGate.ts"; // #7317
import { isStageLockedForTactics } from "../../lib/racePageTabs.js";
import { tacticsStartStage } from "./stagePageV2/stagePageV2Model.ts"; // #6570
import StagePlanBoard from "./StagePlanBoard.tsx"; // #7003
import { applyTeamPlanRoles, TEAM_PLAN_PICK_ROLE, buildTeamPlan, teamPlanWithRider, teamPlanDropsSprinter, costWordKey, effortCostWord, ORDER_TOGGLE_TASK, stanceCostWord, taskCostWord, TEAM_PLAN_KINDS, teamPlanFingerprint, teamPlanRouteFromProfile } from "./tacticsReady7864.ts";
import CostWord from "./CostWord.tsx"; // #7638
import { planRole, rideInWarning, taskChoiceKey } from "./StagePlanModel.ts";
import TeamPlanChoices7864 from "./TeamPlanChoices7864.tsx";
import { captainLosingRole } from "./captainChange.ts";
import { multiStagePlans7864, runStageFill7864, readStageRoles7864, stageFillError7864 } from "./tacticsMultiStage7864.ts";
import { tacticsOrderPayload7864, sameStageOrder7864 } from "../../lib/tacticsOrderPayload7864.ts";
import { fetchPlayerFeatureFlags } from "../../lib/playerFeatureFlags.js";
import { hardestPlanEffort, stagePlanReplacesControls, withStagePlanFields, withoutStagePlans } from "./StagePlanModel.ts"; // #7003
import { blockedReasonKey, oppositeOrderError } from "../../lib/oppositeOrders.js"; // #7003 spec §3
import { advanceBaseline, dirtyOrderStages, keepMineAfterConflict, runTacticsSave, withConfirmedVersions, stageEqual } from "../../lib/tacticsSaveFlow.ts"; // #7327
import TacticsSaveStatus from "./TacticsSaveStatus.tsx"; // #7327
import { useV6TacticsSaved } from "./v6/v6TacticsSaved.ts"; // #7778: løbssiden v6 får besked om et lykket gem
// #8297: det fælles taktikpanel (wireframe v6c). Kun løbssiden v6 vælger det; ellers som før.
import { TacticsSaveRefContext, useTacticsLayout, useTacticsRoute } from "../tactics/tacticsLayout.ts";
import { mountainStanceNote6912 } from "../tactics/stanceNote6912.ts"; // #6912
import { saveBadge } from "../tactics/tacticsPanelModel.ts";
import { otherUnsavedStages } from "../tactics/mobile/tacticsPhoneModel.ts"; // #8386
// Panelets dele hentes foerst, naar panelet vises (kun under v6): den gamle sides stykke vokser ikke.
const loadTactics = () => import("../tactics/index.ts");
const TacticsPanel = lazyWithRetry(() => loadTactics().then((m) => ({ default: m.TacticsPanel })));
const TacticsBoardV6c = lazyWithRetry(() => loadTactics().then((m) => ({ default: m.TacticsBoardV6c })));
const TeamPlanCards = lazyWithRetry(() => loadTactics().then((m) => ({ default: m.TeamPlanCards })));
// #8298: wireframe v6c's regler (rutedele, Easy | Medium | Hard, Day load, låsen). Ren logik, lille.
import {
  dayLoadOfEffort, dayLoadOfLegs, droppedLeg, effortForLevel, legsFromParts, levelOfEffort,
  partChoices, partTaskChoices, partTasks, preservesHuntAndDropped, routeParts, setPartTask, todayTasks, withLockedRiders,
} from "../tactics/tacticsV6cModel.ts";
import { applyQuickEffort, quickEffortOf, QUICK_EFFORTS } from "../tactics/quickEffort8356.ts";
import { canPressAgain, litWithAttack7884, memoryHolds, rememberEffort, stageListText as joinStages, teamPlanBehindEfforts, withoutEffort } from "../tactics/tacticsUndo8419.ts"; // #8419
import { changeWhen, keysOf, legsAtRealPlace7417, NO_ROOM, partsOfRider, samePlan, spotFor7417, switchesAt7417, whenOptions, withSwitchPlaces7417 } from "../tactics/chooseWhen7417.ts"; // #7417
import { rememberWhen7417, savedWhen7417 } from "../tactics/whenMemory7417.ts"; // #7417
import { NOT_IN_FINALE, riddenLegs7417, skippedTasks7417, placeError7417, withAttackZone7884 } from "../tactics/switchPlaces7417.ts"; // #7417
import { allHelpersOwnRace5574, canOwnRace5574, copyOwnRace5574, hasLeader5574, hasOwnRace5574, orderWithoutOwnRace5574, ownRaceClosedByFill5574, setOwnRace5574 } from "../tactics/ifCaptainDropped5574.ts"; // #5574
import { attackPlaceKey7884, oldAttack7884, planAsLastTask7884, planWithRoom7884, planWithoutAttack7884, planWithoutOldAttack7884, plansWithoutOldAttack7884, stagePlaces7884, withAttackRoute7884 } from "../tactics/longAttack7884Model.ts"; // #8828
import { afterEdit7884, attackMemoryFor, discardAttacks7884, keepAttackMemory, keepStartMemory7884, planUnderAttack7884, rememberAttack7884, restoreBeforeAttack7884, savedAttacks7884 } from "../tactics/attackMemory7884.ts"; // #7884
import { ATTACK_START, hasRestAfterStart7884, laterAttack7884, mayAttackFromStart7884, onlyStartAttack7884, planFromStart7884, startErrorOf7884, quickEffortAfterStart7884, startsWithAttack7884 } from "../tactics/attackFromStart7884.ts"; // #7884
import { ATTACK_OLD, ATTACK_REMOVE, ATTACK_SELF, ATTACK_STAY, carryStay7884, copyStay7884, hasStay7884, mayAttackSelf7884, orderWithoutStay7884, setStay7884, STAY_OFF, stayClosedByFill7884, stayForRolesShown7884, withoutHiddenStay7884 } from "../tactics/stayInBunch7884.ts"; // #7884
import { isLuxuryHelperRole, isTimeTrialProfile, setRiderPlan, suggestStagePlan, TASK_ROLES, validateStagePlanLegs, withJerseyHunt7855 } from "./StagePlanModel.ts";
import { waypointsFor } from "../../lib/stageRouteProfile.js";
import I18nReadyGate from "../I18nReadyGate.jsx"; // #8298: "tactics" er route-gatet

const API = import.meta.env.VITE_API_URL;

// Rollens navn i kolonnen. Ét sæt labels for hele fladen (tacticsOrders.roleLabel
// er SSOT'ens ord — "Domestique", ikke "Rider", jf. RACE_ENGINE_RULES §1).
const ROLE_KEY = {
  captain: "captain",
  co_captain: "co_captain", // #7239
  luxury_helper: "luxury_helper", // #5982
  sprint_captain: "sprint_captain",
  hunter: "hunter",
  helper: "helper",
  free_role: "free_role",
};
const roleKey = (role) => ROLE_KEY[role] || "helper";

// #6746: trinnet "protect" hedder efter rollen (spec taktik-roller §3): Arbejd for
// hjælper/jæger, Følg angrebene for kaptajn, delt kaptajn og spurtkaptajn, Kør offensivt for fri rolle.
const PROTECT_VARIANT = { captain: "follow", co_captain: "follow", sprint_captain: "follow", free_role: "free" };
const protectText = (t, role, part) => t(`intention.byRole.protect.${PROTECT_VARIANT[role] || "work"}.${part}`);

function stageLockTime(scheduledAt) {
  if (!scheduledAt) return null;
  const d = new Date(scheduledAt);
  if (Number.isNaN(d.getTime())) return null;
  const weekday = new Intl.DateTimeFormat(i18n.language || "en", { weekday: "short" }).format(d);
  return `${weekday} ${formatLocalTime(d)}`;
}

// Chip: valgt intention (guld-tekst på tonet flade) vs. "ikke valgt" (stiplet
// hairline, dæmpet). To tilstande, ingen tredje.
// #7638 (bag tactics_ready_7864): showCost saetter trinnets prisord efter navnet.
function IntentionChip({ t, effort, isDefault, role, muted = false, showCost = false }) {
  const cost = showCost ? <CostWord t={t} word={effortCostWord(effort)} testId="intention-cost" /> : null;
  if (isDefault) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-cz-border px-2.5 py-0.5 text-2xs font-medium text-cz-3 whitespace-nowrap">
        {t("intention.roleDefault")}
        {cost}
      </span>
    );
  }
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs font-semibold whitespace-nowrap ${
      muted ? "border-cz-border bg-cz-subtle text-cz-2" : "border-cz-accent/30 bg-cz-accent/10 text-cz-accent-t"
    }`}>
      {effort === "protect" ? protectText(t, role, "step") : t(`intention.step.${effort}`)}
      {cost}
    </span>
  );
}

// Den udfoldede vælger: ét trin pr. linje, én sætning i ord, ingen tal.
function IntentionPicker({ t, riderName, role, scopeLabel, steps, value, disabled, onPick, timeTrial = false, showCost = false, blockedFor = /** @type {(step: string) => string | null} */ (() => null) }) {
  return (
    <div data-testid="intention-picker" className="rounded-cz border border-cz-border bg-cz-card overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-3.5 py-2 border-b border-cz-border">
        <span className="text-xs font-semibold text-cz-1">
          {t("intention.pickerTitle", { name: riderName || "—", scope: scopeLabel })}
        </span>
        <span className="text-3xs text-cz-3 whitespace-nowrap">{t("intention.appliesToStageOnly")}</span>
      </div>
      {steps.map((step) => {
        const on = step === value;
        const blocked = on ? null : blockedFor(step); // #7003: et valg der modsiger dagens ordre
        return (
          <button
            key={step}
            type="button"
            disabled={disabled || !!blocked}
            title={blocked ? t(blocked) : undefined}
            aria-pressed={on}
            onClick={() => onPick(step)}
            className={`w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-left border-b border-cz-border last:border-b-0 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              on ? "bg-cz-accent/10" : "hover:bg-cz-subtle"
            }`}
          >
            <span className="w-3.5 shrink-0 text-cz-accent-t">
              {on && <CheckIcon size={14} aria-hidden="true" />}
            </span>
            <span className={`text-xs shrink-0 ${showCost ? "inline-flex items-baseline gap-1.5 sm:w-48" : "sm:w-32"} ${on ? "font-semibold text-cz-accent-t" : "font-medium text-cz-1"}`}>
              {step === "protect" ? protectText(t, role, "step") : t(`intention.step.${step}`)}
              {showCost && <CostWord t={t} word={effortCostWord(step)} testId="intention-step-cost" />}
            </span>
            <span className="text-xs text-cz-2 basis-full sm:basis-auto ps-[26px] sm:ps-0">
              {step === "protect" ? protectText(t, role, "why") : step === "save" && timeTrial ? t("intention.whyItt.save") : t(`intention.why.${step}`)}
            </span>
            {blocked ? (
              <span className="text-3xs text-cz-3 basis-full sm:basis-auto ps-[26px] sm:ps-0 sm:ms-auto">{t(blocked)}</span>
            ) : step === DEFAULT_EFFORT && (
              <span className={`text-3xs uppercase tracking-wider text-cz-3 sm:ms-auto whitespace-nowrap ${SENTENCE_CASE}`}>
                {t("intention.roleDefaultTag")}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// #4980: rolle-vælgeren. Samme grammatik som IntentionPicker (ét valg pr. linje,
// flueben til venstre, én sætning i ord) — to vælgere i samme kolonne-familie
// skal ikke se ud som to forskellige idéer. Forskellen står i hovedet og
// fodnoten: rollen gælder resten af løbet, intentionen kun den åbne etape.
//
// #6095 (beta, ejer 4/10): med `scopeChoice` vælger manageren først hvilke etaper
// valget gælder: "etape N og løbet ud" (forvalgt) eller "kun etape N". Tidligere
// etaper røres aldrig. Uden flaget: præcis den gamle vælger.
//
// Ejer 25/12 (Refs #8355): `captainLost(role)` giver navnet på den kaptajn, som valget ville tage rollen fra
// på flere etaper. Så skrives intet, før spilleren har svaret "Kun denne etape" eller "Resten af løbet".
function RolePicker({ t, riderName, scopeNote, value, disabled, onPick, onAsking, startAsk = null, captainLost, scopeChoice = false, scope = "rest", onScope, stageNumber, coCaptainOn = false, luxuryHelperOn = false }) {
  const [picked, setAskRole] = useState(/** @type {string | null} */ (null));
  const askRole = picked ?? startAsk; // spørgsmålet kan være flyttet hertil fra den vælger, der blev skjult
  const isCaptain = value === "captain";
  const questionRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  // I telefonens ark kan rækken stå nederst: spørgsmålet skal altid kunne ses.
  useEffect(() => { if (askRole) questionRef.current?.scrollIntoView({ block: "nearest" }); }, [askRole]);
  // Har spilleren selv valgt "Kun etape N", er svaret givet.
  const losingFor = (role) => (scopeChoice && (isCaptain || scope === "rest") ? captainLost?.(role) ?? null : null);
  // Fanen skal vide, at et svar mangler, så Gem kan føre spilleren hen til spørgsmålet.
  const unanswered = askRole != null && losingFor(askRole) != null;
  useEffect(() => {
    if (!unanswered) return undefined;
    onAsking?.(true);
    return () => onAsking?.(false);
  }, [unanswered, onAsking]);
  return (
    <div className="rounded-cz border border-cz-border bg-cz-card overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-3.5 py-2 border-b border-cz-border">
        <span className="text-xs font-semibold text-cz-1">
          {t("racePage.tactics.rolePickerTitle", { name: riderName || "—" })}
        </span>
        <span className="text-3xs text-cz-3 whitespace-nowrap">{scopeNote}</span>
      </div>
      {scopeChoice && !isCaptain && (
        <div className="px-3.5 py-2.5 border-b border-cz-border">
          <div className={`text-3xs uppercase tracking-wider text-cz-3 mb-1.5 ${SENTENCE_CASE}`}>{t("racePage.tactics.roleScopeLabel")}</div>
          <div role="radiogroup" aria-label={t("racePage.tactics.roleScopeLabel")} className="grid grid-cols-2 rounded-cz border border-cz-border overflow-hidden">
            {[
              ["rest", t("racePage.tactics.roleScopeRest", { number: stageNumber })],
              ["stage", t("racePage.tactics.roleScopeStageOnly", { number: stageNumber })],
            ].map(([key, label], i) => {
              const on = scope === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={disabled}
                  onClick={() => onScope?.(key)}
                  className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs transition-colors disabled:opacity-50 ${i ? "border-l border-cz-border" : ""} ${
                    on ? "bg-cz-accent/10 font-semibold text-cz-accent-t" : "font-medium text-cz-2 hover:bg-cz-subtle"
                  }`}
                >
                  {on && <CheckIcon size={12} aria-hidden="true" />}
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {SELECTABLE_ROLES.map((role) => {
        if (role === "co_captain" && !coCaptainOn && value !== "co_captain") return null; // #7239
        if (role === "luxury_helper" && !luxuryHelperOn && value !== "luxury_helper") return null; // #5982
        const on = role === value;
        const losing = losingFor(role);
        const asking = losing != null && askRole === role;
        const row = (
          <button
            key={role}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            aria-expanded={losing != null ? asking : undefined}
            onClick={() => (losing != null ? setAskRole(role) : onPick(role))} // et dobbelttryk må ikke lukke spørgsmålet igen
            className={`w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-left border-b border-cz-border last:border-b-0 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              on ? "bg-cz-accent/10" : asking ? "bg-cz-subtle" : "hover:bg-cz-subtle"
            }`}
          >
            <span className="w-3.5 shrink-0 text-cz-accent-t">
              {on && <CheckIcon size={14} aria-hidden="true" />}
            </span>
            <span className={`text-xs sm:w-32 shrink-0 ${on ? "font-semibold text-cz-accent-t" : "font-medium text-cz-1"}`}>
              {t(`tacticsOrders.roleLabel.${role}`)}
            </span>
            <span className="text-xs text-cz-2 basis-full sm:basis-auto ps-[26px] sm:ps-0">
              {t(`racePage.tactics.roleWhy.${role}`)}
            </span>
          </button>
        );
        if (!asking) return row;
        const question = t("racePage.tactics.captainHowLong", { name: losing });
        return [row, (
          <div key={`${role}-how-long`} ref={questionRef} data-role={role} role="group" aria-label={question} data-testid="captain-how-long" className="border-b border-cz-border bg-cz-subtle/50 px-3.5 py-2 sm:ps-10">
            <p role="status" className="m-0 text-sm font-semibold text-cz-1 sm:text-xs">{question}</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:flex">
              {[["stage", "captainThisStage"], ["rest", "captainRestOfRace"]].map(([key, label]) => (
                <button key={key} type="button" disabled={disabled} onClick={() => onPick(role, key)} className="inline-flex min-h-11 items-center justify-center rounded-cz border border-cz-border bg-cz-card px-3 py-1.5 text-sm font-semibold text-cz-1 hover:bg-cz-subtle disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 sm:text-xs [@media(pointer:coarse)]:min-h-11">
                  {t(`racePage.tactics.${label}`)}
                </button>
              ))}
            </div>
          </div>
        )];
      })}
      <p className="px-3.5 py-2 border-t border-cz-border text-3xs text-cz-3">
        {t(scopeChoice ? "racePage.tactics.roleExclusiveNoteScoped" : "racePage.tactics.roleExclusiveNote")}
      </p>
    </div>
  );
}

// #7638: `cost` (bag tactics_ready_7864) = opgavens prisord efter navnet. aria-label
// skjuler den synlige tekst for skaermlaesere, saa ordet skal med i navnet ogsaa.
function TogglePill({ t, label, ariaLabel, active, disabled, onClick, title, cost = /** @type {import("./tacticsReady7864.ts").TaskCostWord | null} */ (null) }) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-pressed={active}
      aria-label={cost ? `${ariaLabel}, ${t(costWordKey(cost))}` : ariaLabel}
      onClick={onClick}
      className={`inline-flex items-center gap-1 rounded-cz border px-2 py-1 text-3xs font-medium uppercase tracking-wide transition-colors shrink-0 disabled:opacity-60 disabled:pointer-events-none
        ${active ? "border-cz-accent bg-cz-accent/10 text-cz-accent-t" : "border-cz-accent/40 text-cz-accent-t bg-transparent hover:bg-cz-accent/5"} ${SENTENCE_CASE}`}
    >
      {/* Fluebenets plads reserveres altid: uden det skifter pillens BREDDE naar
          den slaas til, og hele knap-kolonnen hopper sidelaens. */}
      <CheckIcon size={10} aria-hidden="true" className={active ? "" : "invisible"} />
      {label}
      {cost && <CostWord t={t} word={cost} className="ms-0.5" testId="order-toggle-cost" />}
    </button>
  );
}

// #6570: initialStage = etapen etapeside 2.0's guld-knap naevner ("Set tactics
// for stage N"). Aaben etape → fanen aabner paa den; ellers dagens regel.
// #7865: stage = etapen styres udefra (løbssiden v6's ene etapestribe); hideStagePicker
// skjuler fanens egen vælger. Begge default = uændret.
/** Ved et etapeskift: Kassér gælder alle etaper og kan stadig fortrydes; "sæt alle tilbage" gælder kun etapen. */
const discardOnly = (note) => (note?.action === "discard" ? note : null);

/** #8419: planlægningssidens "Gem og luk" bruger fanens eget gem, altid den nyeste udgave. @param {{ save: (from?: unknown) => Promise<import("../tactics/tacticsLayout.ts").TacticsHostSaveResult>, saving: boolean }} props */
function HostSave({ save, saving }) {
  const hostRef = useContext(TacticsSaveRefContext);
  useEffect(() => {
    if (!hostRef) return undefined;
    hostRef.current = { save: () => save("host"), saving };
    return () => { hostRef.current = null; };
  }, [hostRef, save, saving]);
  return null;
}

export default function RaceTacticsTab({ raceId, profileByStage = {}, showOrders: showOrdersProp = false, initialStage = null, stage = null, hideStagePicker = false, onDirtyChange = /** @type {((dirty: boolean) => void) | undefined} */ (undefined) }) {
  const { t } = useTranslation("races");
  const { hasConsent } = /** @type {{ hasConsent: (category: "analytics") => boolean }} */ (useConsent());
  // #8297: "v6c" under løbssiden v6 (provider i RacePageV6), ellers "classic" = uændret.
  const layout = useTacticsLayout();
  const routeOverride = useTacticsRoute(); // løbssiden v6: den farvede rute (V6Route)
  // #8298: panelets tekster (eget namespace, hentes først med panelet). Klassisk = races (ubrugt).
  const { t: tt, ready: tacticsTextReady } = useTranslation(layout === "v6c" ? "tactics" : "races");
  // #8298: "Simple" (standard) | "All orders".
  const [allOrders, setAllOrders] = useState(false);
  // #6067: løbets regel-revision, bundet til DET løb den er læst for. Et skift
  // af raceId kan derfor aldrig arve et andet løbs revision, og en fejlet
  // læsning er legacy: "legacy" indtil læsningen for netop dette løb siger andet.
  const [revisionRead, setRevisionRead] = useState({ raceId: null, revision: "legacy" });
  useEffect(() => {
    let active = true;
    const settle = (revision) => { if (active) setRevisionRead({ raceId, revision }); };
    supabase
      .from("races")
      .select("engine_rules_revision, stages_completed")
      .eq("id", raceId)
      .maybeSingle()
      .then(({ data, error }) => settle(error ? "legacy" : surfaceRaceRulesRevision(data?.engine_rules_revision, data?.stages_completed)),
        () => settle("legacy"));
    return () => { active = false; };
  }, [raceId]);
  const rulesRevision = revisionRead.raceId === raceId ? revisionRead.revision : "legacy";
  const ordersGc = isOrdersGcRevision(rulesRevision);
  const showOrders = ordersVisible({ showOrders: showOrdersProp, revision: rulesRevision });
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    // Keep an open tab's calendar labels current across Copenhagen midnight.
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // null = henter, false = hentningen fejlede. At skelne dem er hele pointen:
  // en fejlet fetch maa ikke vises som "ingen taktik sat" (#2849).
  // #7327: typet efter stage-roles-svaret, saa kvitteringen kan laegges ind (withConfirmedVersions).
  const [roles, setRoles] = useState(/** @type {import("../../lib/tacticsSaveFlow.ts").RolesBody | false | null} */ (null));
  // #7003: typet efter fetchTeamOrders-svaret, saa checkJs kender felterne (fx stagePlanEnabled).
  const [orders, setOrders] = useState(/** @type {Awaited<ReturnType<typeof fetchTeamOrders>>} */ (null));
  const [draftMatrix, setDraftMatrix] = useState({});
  const [initialMatrix, setInitialMatrix] = useState({});
  const [ownOrders, setOrdersByStage] = useState({}); // spillerens egne valg; vises og gemmes som ordersByStage (#9993)
  const [initialOrdersByStage, setInitialOrdersByStage] = useState({});
  const [activeStage, setActiveStage] = useState(/** @type {number | null} */ (null));
  const [openRiderId, setOpenRiderId] = useState(null);
  // #4980: rolle-vælgeren har sin EGEN åbne-rytter — to vælgere i samme række
  // må aldrig stå udfoldet samtidig, og et klik i den ene lukker den anden.
  // Tælles: tabellens og telefonens vælger kan begge stå med spørgsmålet, og den ene må ikke melde den andens væk.
  const [questionsOpen, setQuestionsOpen] = useState(0);
  const setRoleQuestionOpen = useCallback((/** @type {boolean} */ on) => setQuestionsOpen((n) => n + (on ? 1 : -1)), []);
  const roleQuestionOpen = questionsOpen > 0;
  const [openRoleRiderId, setOpenRoleRiderId] = useState(null);
  // Tabel og telefon har hver sin vælger. Skifter bredden, mens der spørges, flytter Gem spørgsmålet til den, der ses.
  const [movedQuestion, setMovedQuestion] = useState(/** @type {{ riderId: string, role: string } | null} */ (null));
  if (movedQuestion && movedQuestion.riderId !== openRoleRiderId) setMovedQuestion(null);
  // #6095 (beta): "rest" = den åbne etape og løbet ud (forvalgt, ejer 4/10),
  // "stage" = kun den åbne etape. Nulstilles til "rest" når en vælger åbnes.
  const [roleScopeChoice, setRoleScopeChoice] = useState("rest");
  const [status, setStatus] = useState("idle"); // idle | saving | saved | error | partial | conflict (#7327)
  const [ready7864, setReady7864] = useState(false);
  // #7417: "Vælg hvornår". Hvilke steder rytterens felter slutter ved (nøgle: etape og rytter).
  const [chooseWhen7417, setChooseWhen7417] = useState(false);
  const [wantedWhen, setWantedWhen] = useState(/** @type {Record<string, readonly string[]>} */ ({}));
  // #8419: rytterne, som de var før Let, Normal eller Hård (nøgle: etape og rytter). Gælder kun, til der er
  // gemt eller hentet igen: `base` er de gemte ordrer, som hukommelsen hører til.
  const [effortMemory, setEffortMemory] = useState(/** @type {Record<string, import("../tactics/tacticsUndo8419.ts").EffortMemory | null>} */ ({}));
  const [attackMemory, setAttackMemory] = useState(/** @type {Record<string, import("../tactics/attackMemory7884.ts").AttackMemory7884[]>} */ ({})); // #7884
  const [savedAttackMemory, setSavedAttackMemory] = useState(/** @type {typeof attackMemory} */ ({})); // som den var ved sidste gem: den, Kassér går tilbage til
  // #8419: det sidste "sæt alle tilbage" eller Kassér. Vises, til kladden ændres igen (samme objekter).
  /** Et gem uden sikkert svar: gælder, til det gemte er hentet, også når spilleren ændrer noget imens. */
  const unsureSave = useRef(false);
  useEffect(() => { if (status === "error" || status === "partial") unsureSave.current = true; else if (status === "saved") unsureSave.current = false; }, [status]);
  const [undoNote, setUndoNote] = useState(/** @type {any} */ (null));
  const [discarding, setDiscarding] = useState(false); // Kassér henter det gemte: intet bliver gemt imens
  const [undoMoves, setUndoMoves] = useState({ reset: 0, discard: 0 }); // tæller op, så fokus følger med til Fortryd
  const [readyChoice, setReadyChoice] = useState(/** @type {import("./tacticsReady7864.ts").TeamPlanChoice | null} */ (null));
  const [bulkDrafts, setBulkDrafts] = useState(/** @type {Record<number, number>} */ ({})); // destination -> original source
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags) => { if (alive) { setReady7864(flags?.tactics_ready_7864 === true); setChooseWhen7417(flags?.choose_when_7417 === true); } });
    return () => { alive = false; };
  }, []);
  const [errorKey, setErrorKey] = useState(/** @type {string | null} */ (null));
  const [saveOutcome, setSaveOutcome] = useState(/** @type {any} */ (null)); // #7327: udfaldet pr. del
  const [reloadFailed, setReloadFailed] = useState(false); // "Hent den nye" kunne ikke hente: kladden står stadig
  // Løbet, hvis roller og ordrer er hentet. Hver for sig: ordrer kræves kun, når løbet viser dem.
  const rolesRaceRef = useRef(/** @type {string | null} */ (null));
  const ordersRaceRef = useRef(/** @type {string | null} */ (null));
  const showOrdersRef = useRef(showOrders);
  useEffect(() => { showOrdersRef.current = showOrders; }, [showOrders]);
  // #4992: rute-match-sorteringen. null = ingen sortering valgt → holdets
  // udtagelses-rækkefølge, præcis som før kolonnen fandtes (sortering er opt-in,
  // samme regel som holdudtagelses-panelet). Sat: "desc" | "asc".
  const [routeSortDir, setRouteSortDir] = useState(null);

  // #6462: etapeprofilerne (togets standard) i en ref, saa load ikke genskabes af en ny objekt-identitet.
  const profileByStageRef = useRef(profileByStage);
  useEffect(() => { profileByStageRef.current = profileByStage; }, [profileByStage]);
  // #8800: den styrede etape i en ref, saa load() (og et gem, der genindlaeser) aldrig
  // vaelger en anden etape end den, forælderen viser i striben.
  const stageRef = useRef(stage);
  useEffect(() => { stageRef.current = stage; }, [stage]);
  // #9933: svarer true, når fanen har fået det nye svar. Er løbet allerede hentet én gang, rører en fejlet
  // genindlæsning intet: kladden og de sidst kendte ordrer står (false tilbage).
  const load = useCallback(async () => {
    const failed = () => { if (rolesRaceRef.current !== raceId) setRoles(false); return false; };
    let rolesBody = null;
    let orderCtx = /** @type {Awaited<ReturnType<typeof fetchTeamOrders>>} */ (null); // #7003
    try {
      const headers = await authHeaders({ json: false });
      if (!headers) return failed();
      // #6462: togreglen for loebet kommer med team-orders-svaret (sprintTrainFlatOnly):
      // motorens revision, ogsaa for et loeb der endnu ikke er bundet.
      const [rolesRes, orderResult] = await Promise.all([
        apiFetch(`${API}/api/races/${raceId}/stage-roles`, { headers }),
        fetchTeamOrders({ raceId }).catch(() => null),
      ]);
      // #5242 (CodeRabbit-fund): et 2xx med tom/ikke-JSON krop giver apiFetch's
      // res.data:null — uden dette tjek ville rolesBody.stage_count nedenfor
      // (UDEN FOR denne try) kaste i stedet for at falde tilbage til roles:false.
      if (!rolesRes.ok || !rolesRes.data || typeof rolesRes.data !== "object") {
        return failed();
      }
      rolesBody = rolesRes.data;
      orderCtx = orderResult;
    } catch {
      return failed();
    }
    // Uden ordrerne må de kendte aldrig skiftes ud med standardordrer.
    if (!orderCtx && showOrdersRef.current && ordersRaceRef.current === raceId) return false;
    rolesRaceRef.current = raceId;
    ordersRaceRef.current = orderCtx ? raceId : null;

    const stageCount = rolesBody.stage_count ?? orderCtx?.stageCount ?? 0;
    const stageNumbers = Array.from({ length: stageCount }, (_, i) => i + 1);
    const seeded = buildDraftMatrix({
      riders: rolesBody.riders,
      overrides: rolesBody.overrides,
      stageNumbers,
      stagesCompleted: rolesBody.stages_completed ?? 0,
    });
    const seededOrders = {};
    for (const sn of stageNumbers) seededOrders[sn] = orderForStage(orderCtx, sn, profileByStageRef.current[sn]?.profile_type);

    // A newly accepted server draft owns the role basis, including conflict reloads.
    setReadyChoice(null);
    setBulkDrafts({});
    setRoles(rolesBody);
    setOrders(orderCtx);
    setDraftMatrix(seeded);
    setInitialMatrix(seeded);
    setOrdersByStage(seededOrders);
    setInitialOrdersByStage(seededOrders);
    setWantedWhen(savedWhen7417(raceId));
    setEffortMemory({}); // #8419: serverens svar er nu grundlaget
    setAttackMemory({});
    setSavedAttackMemory({});
    unsureSave.current = false;
    setActiveStage((current) => {
      // #8800: en etape styret udefra (v6-striben) vinder altid over fanens egen startregel.
      if (stageRef.current != null && stageNumbers.includes(stageRef.current)) return stageRef.current;
      if (current != null && stageNumbers.includes(current)) return current;
      const list = orderCtx?.stages?.length
        ? orderCtx.stages
        : stageNumbers.map((sn) => ({ stage_number: sn, locked: sn <= (rolesBody.stages_completed ?? 0) }));
      return tacticsStartStage(list, initialStage);
    });
    // NB: status/errorKey nulstilles bevidst IKKE her — "Gemt"-kvitteringen
    // (sat af save() lige før den awaiter load()) må ikke overskrives.
    return { matrix: seeded, orders: seededOrders };
  }, [raceId, initialStage]);

  useEffect(() => { load(); }, [load]);

  const stagesCompleted = roles?.stages_completed ?? 0;
  const stageCount = roles?.stage_count ?? 0;
  const stageNumbers = useMemo(
    () => Array.from({ length: stageCount }, (_, i) => i + 1),
    [stageCount],
  );
  const stageList = useMemo(() => {
    const byNumber = new Map((orders?.stages ?? []).map((s) => [s.stage_number, s]));
    return stageNumbers.map((sn) => {
      const meta = byNumber.get(sn);
      return {
        stage_number: sn,
        scheduled_at: meta?.scheduled_at ?? null,
        locked: meta
          ? meta.locked === true || orders?.raceCompleted === true
          : isStageLockedForTactics({ stageNumber: sn, stagesCompleted, raceCompleted: orders?.raceCompleted === true }),
      };
    });
  }, [stageNumbers, orders, stagesCompleted]);

  const editableStages = useMemo(
    () => stageList.filter((s) => !s.locked).map((s) => s.stage_number),
    [stageList],
  );
  const riders = useMemo(() => roles?.riders ?? [], [roles?.riders]);
  const lockedOverrides = useMemo(() => overridesIndex(roles?.overrides), [roles?.overrides]);

  // #4992: den rækkefølge BEGGE flader (tabel + mobil-liste) tegnes i. Uden en
  // valgt sortering er det holdets egen rækkefølge — listen må aldrig flytte sig
  // af sig selv, kun fordi manageren bad om det. Kopi, aldrig en mutation af
  // `riders` (den kommer fra svaret og læses også af holdplanen ovenfor).
  const visibleRiders = useMemo(
    () => (routeSortDir ? [...riders].sort(routeMatchComparator(activeStage, routeSortDir)) : riders),
    [riders, routeSortDir, activeStage],
  );

  const counts = useMemo(
    () => stageIntentionCounts({ matrix: draftMatrix, riders, stageNumber: activeStage }),
    [draftMatrix, riders, activeStage],
  );
  const untouched = useMemo(
    () => untouchedStages({ matrix: draftMatrix, riders, editableStages, exceptStage: activeStage }).filter(sn => bulkDrafts[sn] === undefined),
    [draftMatrix, riders, editableStages, activeStage, bulkDrafts],
  );

  // #9993: ordrerne, som de vises og gemmes. En plan, rytterens rolle ikke må køre, er skiftet til rollens
  // forslag; spillerens egen plan bliver i kladden og kommer igen, hvis rollen skiftes tilbage.
  const ordersByStage = useMemo(() => {
    if (!showOrders || orders?.stagePlanEnabled !== true) return ownOrders;
    const active = riders.filter((r) => !r.abandoned);
    /** Rute og roller på etapen, som serveren prøver planerne mod. */
    const stageRoles = (matrix, sn) => {
      const byId = new Map(active.map((r) => [r.rider_id, matrix[sn]?.[r.rider_id]?.race_role ?? baseRoleForRider(r)]));
      return {
        route: withJerseyHunt7855(teamPlanRouteFromProfile(profileByStage[sn]), stageCount > 1 && orders?.jerseyHunt7855 === true),
        roleOf: (id) => byId.get(id) ?? "free_role",
        riderIds: [...byId.keys()],
        places: stagePlaces7884(orders?.longAttack7884, sn),
        captainBunchSprint: orders?.captainBunchSprint9895 === true, // #9895
      };
    };
    // Kopi-etaper bygger allerede på etapens roller og gemmes samlet for sig.
    const fits = editableStages.filter((sn) => ownOrders[sn] && bulkDrafts[sn] === undefined && profileByStage[sn] != null
      && stagePlanReplacesControls(true, profileByStage[sn].profile_type ?? null));
    return { ...ownOrders, ...Object.fromEntries(fits.map((sn) => [sn, shownOrder9993(ownOrders[sn], {
      saved: stageRoles(initialMatrix, sn), draft: stageRoles(draftMatrix, sn),
      effortOf: (id) => effortForStage(intentionFor({ matrix: draftMatrix, stageNumber: sn, riderId: id }), profileByStage[sn].profile_type ?? null),
    })])) };
  }, [ownOrders, draftMatrix, initialMatrix, riders, orders, profileByStage, showOrders, stageCount, editableStages, bulkDrafts]);

  // #5159 (B1): intentioner og rollevalg ligger i kladder indtil Gem, og Gem er
  // TO sekventielle skrivninger naar ordrevisningen er aktiv. Et release-drevet
  // reload maa hverken kassere kladden eller ramme ned MELLEM de to kald.
  // Beregnes her — foer de tidlige returns — fordi et hook skal kaldes
  // ubetinget; `dirty` nedenfor er den samme sandhed, blot stage-lock-filtreret
  // til knappens tilstand.
  const ordersChanged = (value) => JSON.stringify(value) !== JSON.stringify(initialOrdersByStage);
  const draftDirty =
    isDirty(draftMatrix, initialMatrix) ||
    // #9993: en gammel plan, rollen ikke må køre, er ikke spillerens ændring. Den må ikke udløse "forlad uden at gemme".
    (showOrders && ordersChanged(ownOrders) && ordersChanged(ordersByStage));
  useReloadBlock(draftDirty || status === "saving", RELOAD_BLOCK_REASONS.DIRTY);
  // #9504: planlægningssiden spørger før et skift; den skal kende netop denne kladde, ikke andres spærrer.
  useEffect(() => { onDirtyChange?.(draftDirty || status === "saving"); }, [draftDirty, status, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  // #7865: en etape udefra åbnes som et klik i fanens egen vælger (kladden bevares).
  useEffect(() => {
    if (stage == null) return;
    setActiveStage(stage);
    setOpenRiderId(null);
    setOpenRoleRiderId(null);
    setUndoNote(discardOnly);
    setStatus((s) => (s === "saved" ? "idle" : s));
  }, [stage]);
  // #7778: et (delvist) lykket gem opdaterer v6-etapestriben straks; uden v6 er den null.
  const onV6Saved = useV6TacticsSaved();
  useEffect(() => { if (status === "saved" || status === "partial") onV6Saved?.(); }, [status, onV6Saved]);

  // Uden ordrer ventes der på, om løbet viser dem: ellers kunne en kladde begynde og straks forsvinde.
  const ordersUndecided = orders === null && !showOrdersProp && revisionRead.raceId !== raceId;
  if (roles === null || (roles && ordersUndecided)) {
    return (
      <Section>
        <SectionHeader title={t("racePage.tactics.title")} />
        <SkeletonLines lines={6} />
      </Section>
    );
  }
  // #9933: kunne ordrerne ikke hentes, viste fanen før standardordrer, og et gem lagde dem oven i holdets egne.
  if (roles === false || (showOrders && orders === null)) {
    return (
      <Section>
        <SectionHeader title={t("racePage.tactics.title")} />
        <p className="text-xs text-cz-3">{t("racePage.tactics.loadError")}</p>
        <div className="mt-3">
          <Button variant="secondary" size="sm" onClick={load}>{t("tacticsOrders.retry")}</Button>
        </div>
      </Section>
    );
  }
  // #5945: holdet står i startfeltet, men er under startgulvet og kan ikke fyldes op
  // (serverens start_outlook, samme regel som udtagelses-panelet). Så stiller det ikke
  // op, og en taktik-matrix for ryttere der aldrig starter ville bare lyve om at holdet
  // deltager. Banneret erstatter matrixen; teksten genbruger udtagelsens egen linje.
  if (roles.enabled && roles.start_outlook?.starts === false) {
    return (
      <Section>
        <SectionHeader title={t("racePage.tactics.title")} />
        <p role="status" data-testid="tactics-not-starting" className="text-xs text-cz-warning">
          {/* #6740: tre årsager, tre sætninger — afmeldt, kom ikke med ved start, under gulvet. */}
          {roles.start_outlook.reason === "did_not_start"
            ? t("racehub.column.didNotStartNote", { min: roles.start_outlook.min })
            : roles.start_outlook.reason === "withdrawn"
              ? t("racehub.column.withdrawnNote")
              : t("selection.willNotStart", { min: roles.start_outlook.min })}
        </p>
      </Section>
    );
  }
  // Flag OFF, eller holdet har ingen ryttere i løbet.
  if (!roles.enabled || riders.length === 0 || activeStage == null) {
    return (
      <Section>
        <SectionHeader title={t("racePage.tactics.title")} />
        <p className="text-xs text-cz-3">{t("tacticsOrders.empty")}</p>
      </Section>
    );
  }

  const isOneDay = stageCount <= 1;
  const saving = status === "saving";
  const activeMeta = stageList.find((s) => s.stage_number === activeStage) ?? { locked: false, scheduled_at: null };
  const stageLocked = activeMeta.locked;
  /** #7332: etapens profiltype (null for en ukendt/uvalgt etape). */
  const profileTypeOfStage = (stageNumber) => (stageNumber == null ? null : profileByStage[stageNumber]?.profile_type ?? null);
  const order = ordersByStage[activeStage] ?? orderForStage(orders, activeStage, profileByStage[activeStage]?.profile_type);
  const initialOrder = initialOrdersByStage[activeStage];
  const ordersDirty = JSON.stringify(order) !== JSON.stringify(initialOrder);
  // #8381: ordrekladden ligger pr. etape; "ikke gemt" og Gem tæller alle etapers ordrer (kopi-etaper gemmes af fill).
  const otherDirtyOrderStages = showOrders ? dirtyOrderStages(ordersByStage, initialOrdersByStage, editableStages).filter((sn) => sn !== activeStage && bulkDrafts[sn] === undefined) : [];
  const dirty = !stageLocked && (isDirty(draftMatrix, initialMatrix) || (showOrders && ordersDirty) || otherDirtyOrderStages.length > 0 || Object.keys(bulkDrafts).length > 0);
  const nextStage = nextEditableStage({ editableStages, stageNumber: activeStage });
  const lockTime = stageLockTime(activeMeta.scheduled_at);

  function pickIntention(riderId, effort) {
    detachBulkStages([activeStage]);
    setDraftMatrix((m) => setIntention({ matrix: m, stageNumber: activeStage, riderId, effort }));
    setOpenRiderId(null);
    if (status !== "idle") setStatus("idle");
  }

  // #4980: rollen skrives på ALLE ulåste etaper (den gælder resten af løbet),
  // ikke kun den åbne — og aldrig på en låst/kørende etape: `editableStages`
  // er netop de etaper vælgeren må røre. Gemmes af fanens eksisterende
  // "Gem etape N" sammen med intentionen (samme PUT, samme diff).
  function pickRole(riderId, role, scope = roleScopeChoice) {
    setReadyChoice(null);
    // #6095 (beta): med etape-valget rammer et rollevalg aldrig etaper FØR den
    // åbne. Uden flaget: uændret #4980-adfærd (alle ulåste etaper).
    const stages = roles?.role_scope_choice === true && stageCount > 1
      ? (scope === "stage" ? [activeStage] : editableStages.filter((sn) => sn >= activeStage))
      : editableStages;
    detachBulkStages(stages);
    setDraftMatrix((m) => applyRoleForRest({ matrix: m, riderId, role, stages }));
    setOpenRoleRiderId(null);
    if (status !== "idle") setStatus("idle");
  }

  function updateOrder(transform) {
    detachBulkStages([activeStage]);
    setOrdersByStage((cur) => ({ ...cur, [activeStage]: withoutHiddenStay7884(writeShown9993(cur[activeStage], order, transform(order))) }));
    if (status !== "idle") setStatus("idle");
  }

  // #8419: fortryd (ejer 28/12). Kladden, som den er nu, så "sæt alle tilbage" og Kassér kan tages tilbage.
  // Rytternes egne ordrer huskes, til etapen er gemt med kvittering; et mislykket gem glemmer intet.
  const forgetEfforts = (stages) => setEffortMemory((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !stages.includes(Number(id.split(":")[0])))));
  const rememberSavedAttacks = (stages) => setSavedAttackMemory((all) => savedAttacks7884(all, attackMemory, stages)); // #7884
  const rememberSavedWhen = (stages) => { if (chooseWhen7417) rememberWhen7417(raceId, stages, wantedWhen); }; // #7417
  /** @param {"reset" | "discard"} which */
  const moved = (which) => setUndoMoves((n) => ({ ...n, [which]: n[which] + 1 }));
  const undoSnapshot = () => ({ draftMatrix, ownOrders, wantedWhen, effortMemory, attackMemory, readyChoice, bulkDrafts });
  function undoLast() {
    const back = undoNote?.snapshot;
    if (!back || saving) return;
    if (undoNote.reloaded) {
      // Det gemte er hentet på ny: kun de kasserede etaper, der stadig er åbne, må ændres.
      const open = undoNote.stages.filter((sn) => editableStages.includes(sn));
      const pick = (all) => Object.fromEntries(open.filter((sn) => all?.[sn] !== undefined).map((sn) => [sn, all[sn]]));
      const ofStages = (all) => Object.fromEntries(Object.entries(all).filter(([id]) => open.includes(Number(id.split(":")[0]))));
      setDraftMatrix((now) => ({ ...now, ...pick(back.draftMatrix) }));
      setOrdersByStage((now) => ({ ...now, ...pick(back.ownOrders) }));
      setWantedWhen(ofStages(back.wantedWhen));
      setEffortMemory(ofStages(back.effortMemory));
      setAttackMemory(ofStages(back.attackMemory));
      setBulkDrafts(pick(back.bulkDrafts));
    } else {
      setDraftMatrix(back.draftMatrix);
      setOrdersByStage(back.ownOrders);
      setWantedWhen(back.wantedWhen);
      setEffortMemory(back.effortMemory);
      setAttackMemory(back.attackMemory);
      setReadyChoice(back.readyChoice);
      setBulkDrafts(back.bulkDrafts);
    }
    setUndoNote(null);
    moved(undoNote.action);
    setStatus("idle");
  }
  /** Rytternes rækker uden deres valg af indsats (withoutEffort), og stederne, de havde før. */
  function putRidersBack(entries) {
    const rows = new Map(entries.map((e) => [e.row.rider_id, e.row]));
    detachBulkStages([activeStage]);
    const sn = /** @type {number} */ (activeStage);
    const written = writeShown9993(ownOrders[sn], order, { ...order, riders: (order.riders ?? []).map((r) => rows.get(r.rider_id) ?? r) });
    // #9993: skjulte rollen hans egen plan, før han trykkede, er det den, der skal ligge i kladden igen.
    const drafts = new Map(entries.filter((e) => e.draft).map((e) => [e.row.rider_id, e.draft]));
    const next = { ...ownOrders, [sn]: drafts.size ? { ...written, riders: (written.riders ?? []).map((r) => drafts.get(r.rider_id) ?? r) } : written };
    setOrdersByStage(next);
    setWantedWhen((all) => {
      const kept = { ...all };
      for (const e of entries) { const id = `${activeStage}:${e.row.rider_id}`; if (e.wanted) kept[id] = e.wanted; else delete kept[id]; }
      return kept;
    });
    if (status !== "idle") setStatus("idle");
    return next;
  }
  /** #7884: ordren uden "Bliv i feltet" hos dem, hvis rolle på etapen ikke har valget. Så siger siden aldrig "gemt" om noget, serveren ikke gemmer. */
  const stayAsSaved = (o, sn) => o && stayForRolesShown7884(o, (id) => { const r = riders.find((x) => x.rider_id === id); return draftMatrix[sn]?.[id]?.race_role ?? (r ? baseRoleForRider(r) : null); });
  /** Det, der sendes for etapen (som et gem), og er det netop det, serveren har? */
  const savedAsDrafted = (sn, fresh) => {
    if (changedStages(draftMatrix, fresh.matrix).includes(sn)) return false;
    const mine = stayAsSaved(ordersByStage[sn], sn);
    if (!mine) return true;
    const sent = withoutRoadOrders(withIntentionEfforts(mine, (id) => effortForStage(intentionFor({ matrix: draftMatrix, stageNumber: sn, riderId: id }), profileTypeOfStage(sn))), profileTypeOfStage(sn));
    return sameStageOrder7864(sent, fresh.orders[sn]);
  };
  function resetEfforts({ back, normal, kind, kept }) {
    if (saving || stageLocked) return;
    const snapshot = undoSnapshot();
    const nextOrders = back.length ? putRidersBack(back) : ownOrders;
    const nextMatrix = normal.reduce((m, riderId) => setIntention({ matrix: m, stageNumber: activeStage, riderId, effort: "normal" }), draftMatrix);
    if (normal.length) { detachBulkStages([activeStage]); setDraftMatrix(nextMatrix); }
    setStatus("idle");
    setUndoNote({ action: "reset", kind, kept, count: back.length + normal.length, stage: activeStage, matrix: nextMatrix, orders: nextOrders, base: initialOrdersByStage, snapshot });
    moved("reset");
  }
  /** Kassér: samme omfang som Gem, alle ugemte etaper i taktikken. Truppen røres ikke. */
  async function discardTactics() {
    if (saving || stageLocked || status === "conflict") return;
    let stages = discardStages;
    if (!stages.length) return;
    const snapshot = undoSnapshot();
    let saved = { matrix: initialMatrix, orders: initialOrdersByStage };
    // Også når spilleren har ændret noget efter det gem: en etape uden kendt grundlag kan ikke stilles tilbage herfra.
    const reloaded = status === "error" || status === "partial" || unsureSave.current || (showOrders && stages.some((sn) => initialOrdersByStage[sn] == null));
    if (reloaded) {
      // Et gem uden sikkert svar: det sidst gemte hentes, før siden siger, at det er det, man ser.
      const before = status;
      setReloadFailed(false);
      setStatus("saving");
      setDiscarding(true);
      const fresh = await load();
      setDiscarding(false);
      if (!fresh) { setReloadFailed(true); setStatus(before); return; }
      saved = /** @type {Exclude<typeof fresh, boolean>} */ (fresh);
      stages = stages.filter((sn) => !savedAsDrafted(sn, fresh)); // nåede gemmet frem, er etapen ikke kasseret
    } else {
      setDraftMatrix(saved.matrix);
      setOrdersByStage(saved.orders);
      setBulkDrafts({});
      setReadyChoice(null);
      setEffortMemory({});
    }
    // #7884: et gemt angreb husker stadig opgaven, det dækker. Kun de kasserede etapers egne valg er glemt.
    // En etape, hvis gem nåede frem, er gemt med det, der huskes nu.
    const attacks = discardAttacks7884(attackMemory, savedAttacks7884(savedAttackMemory, attackMemory, discardStages.filter((sn) => !stages.includes(sn))), stages);
    setAttackMemory(attacks.now);
    setSavedAttackMemory(attacks.saved);
    setWantedWhen(savedWhen7417(raceId));
    setOpenRiderId(null);
    setOpenRoleRiderId(null);
    setSaveOutcome(null);
    setErrorKey(null);
    setReloadFailed(false);
    if (!stages.length) { setStatus("saved"); return; }
    setStatus("idle");
    setUndoNote({ action: "discard", reloaded, stages, stage: activeStage, matrix: saved.matrix, orders: saved.orders, base: saved.orders, snapshot });
    moved("discard");
  }

  /** Ved en ny plan for en anden rute må et gammelt sted ikke dukke op oven i den. */
  function forgetWhen(stages) {
    if (!chooseWhen7417) return;
    setWantedWhen((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !stages.includes(Number(id.split(":")[0])))));
  }
  function copyToNextStage() {
    if (nextStage == null) return;
    detachBulkStages([nextStage]);
    forgetEfforts([nextStage]);
    forgetWhen([nextStage]);
    // #7332: en enkeltstart som maal faar aldrig grupetto/protect (bliver Kør roligt).
    setDraftMatrix((m) => copyStageIntentions({ matrix: m, fromStage: activeStage, toStage: nextStage, riders, fromProfileType: profileTypeOfStage(activeStage), toProfileType: profileTypeOfStage(nextStage) }));
    // Kopiér ordrer uden rutens etapeplan. Målet er stadig en kladde.
    // #7003: planen haenger paa ruten. #8298: laasen hoerer til etapens plan og foelger ikke med.
    setOrdersByStage((cur) => {
      const copied = withoutStagePlans(cur[activeStage] ?? order);
      return { ...cur, [nextStage]: { ...copied, riders: (copied.riders ?? []).map(({ locked: _locked, ...r }) => r) } };
    });
    if (status !== "idle") setStatus("idle");
  }

  // #4992: samme cyklus-konvention som resten af sidens sorterbare kolonner
  // (klik på den aktive nøgle vender retningen). Første klik = bedst øverst,
  // fordi et højt rute-match er "godt" — samme default som holdudtagelsens
  // rute-match-kolonne (selectionDefaultSortDir: numerisk starter desc).
  function toggleRouteSort() {
    setRouteSortDir((dir) => (dir === "desc" ? "asc" : "desc"));
  }

  function openStage(stageNumber) {
    setActiveStage(stageNumber);
    setUndoNote(discardOnly);
    setOpenRiderId(null);
    setOpenRoleRiderId(null);
    if (status === "saved") setStatus("idle");
  }

  /** @param {unknown} [from] "host" = telefonens spørgsmål "Gem og luk"; knapperne sender deres klik. */
  async function save(from) {
    // Et ubesvaret spørgsmål om kaptajnen må ikke forsvinde i et gem: spilleren svarer først.
    const asked = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('[data-testid="captain-how-long"]')]);
    const question = asked.find((el) => el.getClientRects().length > 0); // tabel og telefon har hver sin vælger
    if (question) { question.scrollIntoView({ block: "center" }); /** @type {HTMLElement | null} */ (question.querySelector("button"))?.focus(); return "kept"; }
    // Spørgsmålet findes, men i den vælger, der ikke ses nu: vis det dér, hvor spilleren er. Intet gemmes imens.
    if (roleQuestionOpen && openRoleRiderId && asked[0]?.dataset.role) { setMovedQuestion({ riderId: openRoleRiderId, role: asked[0].dataset.role }); return "kept"; }
    if (stageLocked || !dirty) return;
    const headers = await authHeaders();
    if (!headers) return "kept";
    setStatus("saving");
    setReloadFailed(false);
    setErrorKey(null);
    // #7327: flowet bor i tacticsSaveFlow.ts. Hver del faar sin kvittering, kun det
    // manglende sendes igen, og kladden kasseres aldrig. Snapshot: det der sendes.
    const stage = /** @type {number} */ (activeStage); // gem-knappen findes kun med en aaben etape
    const draftSnapshot = draftMatrix;
    const bulkSnapshot = { ...bulkDrafts };
    const ordersSnapshot = Object.fromEntries(Object.entries(ordersByStage).map(([sn, o]) => [sn, stayAsSaved(o, Number(sn))]));
    const orderSnapshot = stayAsSaved(order, stage);
    // #7332: en enkeltstart gemmes aldrig med grupetto/protect fra fladen (bliver "save").
    // asStoredBySave: som serveren har etapen efter gemmet, saa kvitteringen kan sammenlignes.
    const normalize = (m, rs = riders) => asStoredBySave({ matrix: withIndividualTimeTrialEfforts({ matrix: m, profileByStage }), riders: rs });
    // #6095: serveren erstatter KUN `stages` og kun mod `base_versions`; hele kladden
    // sendes stadig i `overrides` (deploy-vinduet). "empty" = EMPTY_STAGE_VERSION.
    const stages = changedStages(draftMatrix, initialMatrix).filter((sn) => editableStages.includes(sn) && bulkSnapshot[sn] === undefined);
    // #8013 g: paa en kopi-etape ejer fill etapens egen ordre. Kildeetapens ordre er
    // stadig kun lokal, saa den sendes her (samme PUT som fra kilden); ellers ville
    // "Gemt" staa, mens kildens nye ordrer aldrig blev sendt.
    const fillSource = bulkSnapshot[stage];
    const ordersStage = fillSource ?? stage;
    const ordersStageSnapshot = fillSource === undefined ? orderSnapshot : ordersSnapshot[fillSource] ?? orderForStage(orders, fillSource, profileTypeOfStage(fillSource));
    const ordersNeeded = showOrders && (fillSource === undefined
      ? ordersDirty || stages.length > 0
      : JSON.stringify(ordersStageSnapshot) !== JSON.stringify(initialOrdersByStage[fillSource]) || stages.includes(fillSource));
    // #8381: ogsaa andre etapers aendrede ordrer sendes, hver med sin egen kvittering.
    const orderStages = [...new Set([...(ordersNeeded ? [ordersStage] : []), ...otherDirtyOrderStages])];
    const orderSnapshotOf = (sn) => (sn === ordersStage ? ordersStageSnapshot : ordersSnapshot[sn]);
    let ownRaceClosed = false; // #5574: lukkede reglen, mens siden var åben?
    let stayClosed = false; // #7884: det samme for "Bliv i feltet"
    // Det ordren gemmes som, også når den følger med rollerne.
    // #6647: bærer intentionens indsats; #7003: med etapeplanen foelger indsatsen opgaven.
    // #7317: ingen vej-ordrer paa enkeltstart/holdtidskoersel.
    const sentOrder = (sn) => withoutRoadOrders(withIntentionEfforts(orderSnapshotOf(sn), (riderId) => effortForStage(intentionFor({ matrix: draftSnapshot, stageNumber: sn, riderId }), profileTypeOfStage(sn))), profileTypeOfStage(sn));
    const stagePlan = orders?.stagePlanEnabled === true;
    const outcome = await runTacticsSave({
      stages,
      baseVersions: Object.fromEntries(stages.map((sn) => [sn, roles?.stage_versions?.[sn] ?? "empty"])),
      sentMatrix: normalize(draftSnapshot),
      baselineMatrix: normalize(initialMatrix),
      ordersNeeded: orderStages.length > 0,
      orderStages,
      ordersWithRoles: true,
    }, {
      putRoles: async (sts, base) => {
        const res = await apiFetch(`${API}/api/races/${raceId}/stage-roles`, { method: "PUT", headers, body: JSON.stringify({ overrides: diffToOverrides({ matrix: normalize(draftSnapshot), riders }), stages: sts, base_versions: base,
          // #9993: ordrerne følger med, så serveren gemmer hele planen eller intet. En server uden det svarer uden orders_saved, og ordrerne sendes for sig som før.
          ...(orderStages.length ? { orders: orderStages.map((sn) => ({ stage_number: sn, order: tacticsCardBody({ order: sentOrder(sn), stagePlan }) })) } : {}) }) });
        const data = /** @type {{ orders_saved?: number[], omitted_if_captain_dropped?: string[], omitted_stay_in_bunch?: string[], error?: string } | null} */ (res.data);
        if (res.ok && data?.omitted_if_captain_dropped?.length) ownRaceClosed = true; // #5574: gemt samlet, men uden valget
        if (res.ok && data?.omitted_stay_in_bunch?.length) stayClosed = true;
        return res.ok ? { ok: true, ordersSaved: Array.isArray(data?.orders_saved) ? data.orders_saved : [] } : { ok: false, status: res.status, error: data?.error ?? null };
      },
      readRoles: async () => {
        const res = await apiFetch(`${API}/api/races/${raceId}/stage-roles`, { headers });
        return res.ok && res.data && typeof res.data === "object" ? /** @type {import("../../lib/tacticsSaveFlow.ts").RolesBody} */ (res.data) : null;
      },
      matrixOf: (body) => normalize(buildDraftMatrix({ riders: body.riders, overrides: body.overrides, stageNumbers, stagesCompleted: body.stages_completed ?? 0 }), body.riders),
      putOrders: (sn = ordersStage) => saveTacticsCard({ raceId, stage: sn, order: sentOrder(sn), stagePlan })
        .then((saved) => { if (saved.ownRaceOff) ownRaceClosed = true; if (saved.stayOff) stayClosed = true; return saved; }),
    });
    if (outcome.status !== "conflict") {
      // Konflikt: versionerne flyttes FØRST ved "Behold mine" (overskrivningsbeskyttelsen).
      const receipt = outcome.receipt;
      if (receipt) setRoles((prev) => withConfirmedVersions(prev || null, receipt, outcome.confirmedStages));
      setInitialMatrix((prev) => advanceBaseline(prev, draftSnapshot, outcome.confirmedStages));
    }
    // En ordre der ikke blev bekræftet har ingen kvittering (null = stadig ugemt).
    if (outcome.parts.orders !== "notNeeded") setInitialOrdersByStage((prev) => ({ ...prev, ...Object.fromEntries(orderStages.map((sn) => [sn, outcome.ordersSaved.includes(sn) ? orderSnapshotOf(sn) : null])) }));
    // #9993: er rollen eller ordren gemt, er det viste nu spillerens egen plan (et nyt gem sender netop den).
    const settled = [
      ...(outcome.status === "conflict" ? [] : outcome.confirmedStages).filter((sn) => ordersSnapshot[sn]).map((sn) => [sn, ordersSnapshot[sn]]),
      ...outcome.ordersSaved.map((sn) => [sn, orderSnapshotOf(sn)]),
    ];
    if (settled.length) setOrdersByStage((cur) => ({ ...cur, ...Object.fromEntries(settled) }));
    if (outcome.ordersSaved.length) { forgetEfforts(outcome.ordersSaved); rememberSavedAttacks(outcome.ordersSaved); rememberSavedWhen(outcome.ordersSaved); }
    const dropClosed = () => {
      if (!ownRaceClosed && !stayClosed) return;
      const strip = (o) => { const kept = ownRaceClosed ? orderWithoutOwnRace5574(o) : o; return stayClosed ? orderWithoutStay7884(kept) : kept; };
      const withoutChoice = (byStage) => Object.fromEntries(Object.entries(byStage).map(([sn, o]) => [sn, o ? strip(o) : o]));
      setOrders((prev) => (prev ? { ...prev, ...(ownRaceClosed ? { helperIfCaptainDropped5574: false } : {}), ...(stayClosed ? { ownLateAttack7884: null } : {}) } : prev));
      setOrdersByStage(withoutChoice);
      setInitialOrdersByStage(withoutChoice);
    };
    dropClosed();
    // En etape er startet, mens fanen stod åben: hent låsene, så et nyt tryk gemmer resten uden en genindlæsning.
    const started = /_(stage_locked|race_completed)$/.test(outcome.errorKey ?? "");
    if (started) await refreshLocks(Object.fromEntries(outcome.confirmedStages.map((sn) => [sn, draftSnapshot[sn]])));
    const savedNow = [...outcome.confirmedStages, ...outcome.ordersSaved];
    if (savedNow.length) setOrders(prev => prev ? { ...prev, savedStageNumbers: [...new Set([...prev.savedStageNumbers, ...savedNow])] } : prev);
    if (outcome.status !== "saved" || !Object.keys(bulkSnapshot).length) {
      // I telefonens spørgsmål: valgene på den startede etape er væk, og blev intet gemt, siger beskeden heller ikke, at en del blev det.
      const startedInAsk = started && from === "host";
      setSaveOutcome({ ...outcome, choicesKept: !started && !ownRaceClosed });
      setErrorKey(started ? "stage_roles_stage_locked" : outcome.errorKey);
      setStatus(outcome.status === "failed" || (startedInAsk && !savedNow.length) ? "error" : outcome.status);
      if (outcome.status === "saved") { setOpenRiderId(null); setOpenRoleRiderId(null); }
      return started ? "stage_started" : outcome.status === "saved" ? undefined : "kept"; // etapens kladde er vaek, men ikke gemt: vaerten maa ikke tro, alt gik godt
    }
    // Each same-type group is one atomic fill. A failed/foreign destination
    // remains a draft; it is never promoted to an ordinary overwrite on retry.
    const confirmedBulk = [];
    let bulkError = /** @type {string | null} */ (null);
    for (const source of [...new Set(Object.values(bulkSnapshot))]) {
      const targets = Object.keys(bulkSnapshot).map(Number).filter(sn => bulkSnapshot[sn] === source);
      const sent = Object.fromEntries(targets.map(sn => [sn, withoutRoadOrders(withIntentionEfforts(ordersSnapshot[sn], id => effortForStage(intentionFor({ matrix: draftSnapshot, stageNumber: sn, riderId: id }), profileTypeOfStage(sn))), profileTypeOfStage(sn))]));
      const result = await runStageFill7864({
        stages: targets,
        write: async () => {
          const overrides = diffToOverrides({ matrix: normalize(draftSnapshot), riders });
          const response = await apiFetch(`${API}/api/races/${raceId}/tactics-fill`, { method: "POST", headers,
            body: JSON.stringify({ source_stage: source, plans: targets.map(sn => ({ stage_number: sn, overrides: overrides.filter(row => row.stage_number === sn), order: tacticsOrderPayload7864(sent[sn], true) })) }), // #8828: stigninger kopieres aldrig; planen er lagt på etapens egen rute
          });
          if (!response.ok) throw new Error(stageFillError7864(response.data));
          return response.data;
        },
        read: async () => {
          const [response, orderCtx] = await Promise.all([apiFetch(`${API}/api/races/${raceId}/stage-roles`, { headers }), fetchTeamOrders({ raceId })]);
          const body = readStageRoles7864(response.data);
          if (!response.ok || !body || !orderCtx) return null;
          const matrix = normalize(buildDraftMatrix({ riders: body.riders, overrides: body.overrides, stageNumbers, stagesCompleted: body.stages_completed ?? 0 }), body.riders);
          return { body, matrix, orderCtx, activeIds: new Set(body.riders.filter(r => !r.abandoned).map(r => r.rider_id)) };
        },
        rolesMatch: (fresh, sn) => stageEqual(fresh.matrix, normalize(draftSnapshot), sn),
        ordersMatch: (fresh, sn) => {
          const server = orderForStage(fresh.orderCtx, sn, profileTypeOfStage(sn));
          const kept = fresh.orderCtx.helperIfCaptainDropped5574 ? sent[sn] : orderWithoutOwnRace5574(sent[sn]);
          return sameStageOrder7864(fresh.orderCtx.ownLateAttack7884 ? kept : orderWithoutStay7884(kept), { ...server, riders: server.riders.filter(row => fresh.activeIds.has(row.rider_id)) });
        },
      });
      confirmedBulk.push(...result.confirmed);
      if (orders?.helperIfCaptainDropped5574 && ownRaceClosedByFill5574(result)) ownRaceClosed = true;
      if (orders?.ownLateAttack7884 && stayClosedByFill7884(result)) stayClosed = true;
      if (result.errorKey) bulkError = result.errorKey;
      const freshBody = result.readback?.body;
      if (freshBody) setRoles(prev => withConfirmedVersions(prev || null, freshBody, result.confirmed));
      const knownSaved = [...(result.receipt?.applied ?? []), ...(result.receipt?.preserved ?? []), ...result.confirmed];
      setOrders(prev => prev ? { ...prev, savedStageNumbers: [...new Set([...prev.savedStageNumbers, ...knownSaved])] } : prev);
    }
    setInitialMatrix(prev => advanceBaseline(prev, draftSnapshot, confirmedBulk));
    setInitialOrdersByStage(prev => ({ ...prev, ...Object.fromEntries(confirmedBulk.map(sn => [sn, ordersSnapshot[sn]])) }));
    if (confirmedBulk.length) setOrdersByStage((cur) => ({ ...cur, ...Object.fromEntries(confirmedBulk.map((sn) => [sn, ordersSnapshot[sn]])) }));
    forgetEfforts(confirmedBulk);
    rememberSavedAttacks(confirmedBulk);
    rememberSavedWhen(confirmedBulk);
    dropClosed(); // efter linjen over, som ellers lægger valget tilbage
    setBulkDrafts(prev => Object.fromEntries(Object.entries(prev).filter(([sn]) => !confirmedBulk.includes(Number(sn)))));
    const pending = Object.keys(bulkSnapshot).length - confirmedBulk.length;
    const someSaved = confirmedBulk.length > 0 || outcome.parts.roles === "saved" || outcome.parts.orders === "saved";
    const combined = pending ? (someSaved ? "partial" : "failed") : "saved";
    // #8013 b: delstatus viser de faktiske kvitteringer. Gemte roller/ordrer staar som
    // gemt; de manglende kopier staar allerede som "ikke gemt" i kopi-linjen.
    setSaveOutcome({ ...outcome, status: combined, choicesKept: !ownRaceClosed });
    setErrorKey(pending ? bulkError ?? "generic" : null);
    setStatus(combined === "failed" ? "error" : combined);
    if (!pending) { setOpenRiderId(null); setOpenRoleRiderId(null); }
    return pending ? "kept" : undefined;
  }

  /** #9993: de etaper, der er startet siden sidste hentning, låses; deres kladde bliver det, holdet kører med. Resten af kladden står. */
  async function refreshLocks(savedRoles) {
    const fresh = await fetchTeamOrders({ raceId }).catch(() => null);
    if (!fresh) return;
    const started = fresh.stages.filter((s) => s.locked === true || fresh.raceCompleted).map((s) => s.stage_number).filter((sn) => editableStages.includes(sn));
    const theirs = Object.fromEntries(started.map((sn) => [sn, orderForStage(fresh, sn, profileTypeOfStage(sn))]));
    setOrders(fresh);
    setOrdersByStage((cur) => ({ ...cur, ...theirs }));
    setInitialOrdersByStage((cur) => ({ ...cur, ...theirs }));
    setDraftMatrix((m) => ({ ...m, ...Object.fromEntries(started.map((sn) => [sn, savedRoles[sn] ?? initialMatrix[sn]])) }));
    detachBulkStages(started);
    forgetEfforts(started);
    forgetWhen(started);
  }

  // #7327: aegte konflikt med en anden fane. "Hent den nye" kasserer kladden efter
  // eksplicit valg; "Behold mine" tager serverens versioner og beholder egne etaper.
  async function loadNewAfterConflict() {
    const before = status;
    setReloadFailed(false);
    setStatus("saving"); // kontrollerne laast til genindlaesningen er faerdig (ellers overskriver load() nye valg)
    // Kunne den nye udgave ikke hentes, staar kladden og de to valg der stadig.
    if (!(await load())) { setReloadFailed(true); setStatus(before); return; }
    setSaveOutcome(null);
    setStatus("idle");
  }
  function keepMine() {
    const receipt = saveOutcome?.receipt;
    if (!receipt) return;
    const server = buildDraftMatrix({ riders: receipt.riders, overrides: receipt.overrides, stageNumbers, stagesCompleted: receipt.stages_completed ?? 0 });
    const next = keepMineAfterConflict({ draft: draftMatrix, baseline: initialMatrix, server });
    setRoles(receipt);
    setDraftMatrix(next.draft);
    setInitialMatrix(next.baseline);
    // #9993: har serveren allerede etapens nye roller, er det viste spillerens egen plan (som efter et gem).
    const settled = Object.keys(ordersByStage).filter((sn) => !stageEqual(draftMatrix, initialMatrix, Number(sn)) && stageEqual(next.draft, next.baseline, Number(sn)));
    setOrdersByStage((cur) => ({ ...cur, ...Object.fromEntries(settled.map((sn) => [sn, ordersByStage[sn]])) }));
    setReloadFailed(false);
    setSaveOutcome(null);
    setStatus("idle");
  }

  // Grunden i status-boksen: genindlæsningen fejlede, eller serverens egen fejlkode efter et delvist gem.
  // #9993: de fem ordrefejl er korte grunde til opgavemenuen ("Ikke til denne rolle."). Ved Gem står den hele sætning.
  const menuReason = /^stage_plan_(task_not_for_role|train_after_breakaway|breakaway_not_first|too_many_legs|terminal_not_last)$/.test(errorKey ?? "");
  const choicesKept = saveOutcome?.choicesKept !== false;
  const genericError = errorKey === "generic" || errorKey === "stage_roles_invalid_body";
  const fallbackErrorKey = choicesKept ? "intention.errors.generic" : "tacticsOrders.saveError";
  const saveErrorText = () => t(menuReason || (!choicesKept && genericError) ? fallbackErrorKey : [`intention.errors.${errorKey}`, fallbackErrorKey]);
  const saveReason = reloadFailed ? t("racePage.tactics.loadError")
    : status === "partial" && errorKey && !menuReason && i18n.exists(`races:intention.errors.${errorKey}`) ? t(genericError ? "tacticsOrders.saveError" : `intention.errors.${errorKey}`) : null;
  /** På en låst etape er statuslinjen væk: grunden til, at gemmet ikke lykkedes, står ved låsen. */
  const lockedReason = status === "error" && errorKey ? (reloadFailed ? t("racePage.tactics.loadError") : saveErrorText()) : saveReason;

  const scopeLabel = isOneDay
    ? t("intention.raceDayLower")
    : t("intention.stageLower", { number: activeStage });
  const intentionColumn = isOneDay
    ? t("intention.colIntentionRaceDay")
    : t("intention.colIntention", { number: activeStage });
  const ordersColumn = isOneDay
    ? t("racePage.tactics.colOrdersRaceDay")
    : t("racePage.tactics.colOrders", { number: activeStage });
  const routeMatchColumn = isOneDay
    ? t("racePage.tactics.colRouteMatchRaceDay")
    : t("racePage.tactics.colRouteMatch", { number: activeStage });
  const roleScope = isOneDay ? t("intention.thisRace") : t("intention.allRace");
  // Samme terraen-ord som hero'ens TERRAIN-blok. Bucket-navnet ("Flat" for en
  // rolling etape) staar side om side med hero'ens finere label paa den samme
  // skaerm nu hvor begge er synlige, og to ord for een etape laeses som en fejl.
  const stageProfileType = profileByStage[activeStage]?.profile_type;
  const toolbarNote = stageLocked
    ? (isOneDay
      ? t("racePage.tactics.lockedRaceDay")
      : lockTime
        ? t("racePage.tactics.lockedStage", { number: activeStage, time: lockTime })
        : t("racePage.tactics.lockedStageNoTime", { number: activeStage }))
    : profileByStage[activeStage]
      ? `${t(`detail.${profileLabelKey(stageProfileType)}`)}. ${t("intention.notSetNote")}`
      : t("intention.notSetNote");
  const footerLine = isOneDay
    ? t("intention.footerRaceDay", counts)
    : t("intention.footer", { stage: activeStage, ...counts });
  // "etaperne 4 og 5" — ikke "4, 5". Sidste led bindes med sprogets eget ord,
  // saa linjen laeses som en saetning og ikke som en liste.
  const stageListText = untouched.length <= 1
    ? untouched.join("")
    : [untouched.slice(0, -1).join(", "), untouched[untouched.length - 1]].join(t("intention.listAnd"));
  const untouchedLine = untouched.length === 0
    ? null
    : t(untouched.length === 1 ? "intention.footerUntouchedOne" : "intention.footerUntouchedMany", { stages: stageListText });

  // #4980: rytterens EFFEKTIVE rolle på den åbne etape (override → basis-rolle),
  // ikke race_entries-rollen alene. Uden dette ville kolonnen, holdplanen og
  // sprint-tog-logikken vise den rolle han blev udtaget i, sekundet efter
  // spilleren har givet kaptajnbåndet til en anden. Låst etape læses af de
  // GEMTE overrides ("det du sendte dem ud med"), præcis som effortFor.
  const roleFor = (rider) => (stageLocked
    ? resolveCell({ rider, stageNumber: activeStage, overridesMap: lockedOverrides }).race_role
    : draftMatrix[activeStage]?.[rider.rider_id]?.race_role ?? baseRoleForRider(rider));

  const captain = riders.find((r) => roleFor(r) === "captain") || null;
  const plan = teamPlanKey(order.breakaway_stance, captain?.name ?? null);
  const teamHasSprintCaptain = hasSprintCaptain(riders.map((r) => ({ role: roleFor(r) })));
  const teamHasLeader5574 = hasLeader5574(riders.map((r) => ({ role: roleFor(r), abandoned: r.abandoned })));
  const sprintCaptain = riders.find((r) => roleFor(r) === "sprint_captain") || null;
  const orderByRider = new Map((order.riders ?? []).map((r) => [r.rider_id, r]));
  // #7003: etapeplanen langs ruten (serverens svar: flag + femtrins-indsats + s5_profiles_v3).
  // Enkeltstart/holdtidskoersel beholder de almindelige indsats-kontroller.
  const stagePlanOn = showOrders && stagePlanReplacesControls(orders?.stagePlanEnabled === true, stageProfileType);
  const readyRiders = riders.map((rider) => ({ ...rider, role: roleFor(rider), baseRole: rider.race_role, routeMatch: stageRouteMatch(rider, activeStage) }));
  const readyRoute = teamPlanRouteFromProfile(profileByStage[activeStage]);
  const stageChoice = readyChoice && readyChoice.raceId === raceId && readyChoice.stage === activeStage ? readyChoice : null;
  const readySourceRoles = stageChoice?.sourceRoles;
  // Samme grundlag til holdplanerne og til rytteren, spilleren vælger i kortet (planPicks), så de følger de samme regler.
  const readyInput = { riders: readyRiders, route: readyRoute, order, locked: stageLocked, sourceRoles: readySourceRoles, captainBunchSprint: orders?.captainBunchSprint9895 === true, places: stagePlaces7884(orders?.longAttack7884, activeStage) };
  const readyPlans = /** @type {Record<import("./tacticsReady7864.ts").TeamPlanKind, import("./tacticsReady7864.ts").TeamPlanResult | null>} */ (Object.fromEntries(
    TEAM_PLAN_KINDS.map((kind) => {
      if (!ready7864 || !stagePlanOn) return [kind, null];
      // Rytteren, spilleren valgte i kortet, bærer planen, så længe kortet er valgt.
      return [kind, stageChoice?.pickedId && stageChoice.kind === kind ? teamPlanWithRider(kind, stageChoice.pickedId, readyInput) : buildTeamPlan(kind, readyInput)];
    }),
  ));
  const readyRoles = Object.fromEntries(riders.map((rider) => [rider.rider_id, planRole(roleFor(rider))]));
  // #8298: låste ryttere på den åbne etape beholder deres plan, når holdplanen skiftes (ejer 17/11, valg A).
  // Låsen gemmes med etapens ordre på serveren (`locked` pr. rytter, kun med etapeplanen).
  const lockedSet = new Set((order.riders ?? []).filter((r) => r.locked === true).map((r) => r.rider_id));
  /** Holdplanen som den lægges på kladden: låste ryttere uændrede (ordre og rolle). */
  const planWithLocks = (plan) => ({
    order: withLockedRiders(plan.order, order, lockedSet),
    roles: { ...plan.roles, ...Object.fromEntries([...lockedSet].map((id) => [id, readyRoles[id]])) },
    roleChanges: plan.roleChanges.filter((change) => !lockedSet.has(change.riderId)),
    editableRiderIds: plan.editableRiderIds.filter((id) => !lockedSet.has(id)),
  });
  const currentFingerprint = teamPlanFingerprint(order, readyRoles);
  // #8298 (Codex P1): en holdplan, der vil skifte en LÅST rytters rolle, kan ikke lægges på; ellers
  // beholder den låste sin rolle, mens planen giver den til en anden (fx to kaptajner), og serveren
  // afviser gemmet (stage_roles_role_overlap). Den låste rytter, der står i vejen, eller null.
  const lockedRoleConflict = (plan) => {
    const change = plan?.roleChanges?.find((c) => lockedSet.has(c.riderId));
    return change ? riders.find((r) => r.rider_id === change.riderId) ?? null : null;
  };
  // Ejer 25/12 (Refs #8355): Spurt uden sprinter og klassementet uden kaptajn. Spilleren vælger rytteren i
  // kortet. Hver mulighed er den færdige plan med ham i rollen, så en rytter i listen altid kan bruges.
  // Mangler ruten, findes ingen plan for nogen, og kortet er gråt som før.
  const planPicks = (kind) => (!ready7864 || !stagePlanOn || readyPlans[kind] || !TEAM_PLAN_PICK_ROLE[kind] ? [] : readyRiders
    .filter((rider) => !rider.abandoned)
    .flatMap((rider) => { const plan = teamPlanWithRider(kind, rider.rider_id, readyInput); return plan ? [{ rider, plan }] : []; }));
  const planRiderOptions = (kind) => planPicks(kind)
    .filter(({ plan }) => !lockedRoleConflict(plan))
    .sort((a, b) => (b.rider.routeMatch ?? -1) - (a.rider.routeMatch ?? -1));
  /** Den låste rytter, der spærrer kortet for alle. */
  const lockedPlanPick = (kind) => planPicks(kind).map(({ plan }) => lockedRoleConflict(plan)).find(Boolean) ?? null;
  // #8298 (ejer 17/11): det valgte kort afledes af rytternes planer, så det huskes efter gem.
  // Ryttere med eget valg (Easy | Medium | Hard) eller lås følger ikke holdets plan, men holdets
  // plan er stadig valgt: kortet er det, flest ryttere kører (mere end halvdelen af dem, der kører).
  // Valget i denne fane (readyChoice) vinder for den etape.
  const v6cSelectedPlan = () => {
    const active = riders.filter((r) => !r.abandoned).map((r) => r.rider_id);
    let best = /** @type {import("./tacticsReady7864.ts").TeamPlanKind | null} */ (null);
    let bestCount = 0;
    for (const kind of TEAM_PLAN_KINDS) {
      const plan = readyPlans[kind];
      if (!plan) continue;
      const rows = new Map((plan.order.riders ?? []).map((r) => [r.rider_id, JSON.stringify(r.plan ?? null)]));
      const count = active.filter((id) => rows.get(id) === JSON.stringify(orderByRider.get(id)?.plan ?? null) && planRole(roleFor(riders.find((r) => r.rider_id === id))) === plan.roles[id]).length;
      if (count > bestCount) { best = kind; bestCount = count; }
    }
    if (best && bestCount * 2 > active.length) return best;
    // #8419: ryttere med Let, Normal eller Hård taler ikke imod holdplanen, så den kendes, også når de er flest.
    const plans = Object.fromEntries(TEAM_PLAN_KINDS.map((kind) => [kind, readyPlans[kind] ? { rows: new Map((readyPlans[kind].order.riders ?? []).map((r) => [r.rider_id, r.plan ?? null])), roles: readyPlans[kind].roles } : null]));
    const rowsOf = (o) => { const byId = new Map((o?.riders ?? []).map((r) => [r.rider_id, r.plan ?? null])); return riders.filter((r) => !r.abandoned).map((r) => ({ id: r.rider_id, role: planRole(roleFor(r)), plan: byId.get(r.rider_id) ?? null })); };
    const route = withJerseyHunt7855(readyRoute, !isOneDay && orders?.jerseyHunt7855 === true);
    return teamPlanBehindEfforts(TEAM_PLAN_KINDS, plans, rowsOf(order), route, savedPlanKind(rowsOf(initialOrder)) ?? teamPlanBehindEfforts(TEAM_PLAN_KINDS, plans, rowsOf(initialOrder), route));
  };
  /** Holdplanen, som over halvdelen kørte, sidst der blev gemt. */
  const savedPlanKind = (rows) => TEAM_PLAN_KINDS.find((kind) => {
    const plan = readyPlans[kind];
    const byId = new Map((plan?.order.riders ?? []).map((r) => [r.rider_id, JSON.stringify(r.plan ?? null)]));
    return !!plan && rows.filter((r) => byId.get(r.id) === JSON.stringify(r.plan) && r.role === plan.roles[r.id]).length * 2 > rows.length;
  }) ?? null;
  const selectedTeamPlan = layout === "v6c" && ready7864 && stagePlanOn
    ? (readyChoice && readyChoice.raceId === raceId && readyChoice.stage === activeStage ? readyChoice.kind : v6cSelectedPlan())
    : (readyChoice && readyChoice.raceId === raceId && readyChoice.stage === activeStage && readyChoice.fingerprint === currentFingerprint ? readyChoice.kind : null);
  const savedStageNumbers = new Set([...(orders?.savedStageNumbers ?? []), ...(orders?.orders ?? []).map(row => row.stage_number), ...(Array.isArray(roles.overrides) ? roles.overrides : []).map(row => row.stage_number)]);
  const manualDraftStages = new Set([...changedStages(draftMatrix, initialMatrix), ...stageNumbers.filter(sn => JSON.stringify(ordersByStage[sn]) !== JSON.stringify(initialOrdersByStage[sn]))]);
  // #8419: det, Kassér gælder. Som draftDirty: en gemt plan, rollen ikke må køre længere (#9993), er ikke spillerens ændring.
  const discardStages = [...new Set([
    ...changedStages(draftMatrix, initialMatrix), ...Object.keys(bulkDrafts).map(Number),
    ...stageNumbers.filter((sn) => manualDraftStages.has(sn) && JSON.stringify(ownOrders[sn]) !== JSON.stringify(initialOrdersByStage[sn])),
  ])].sort((a, b) => a - b);
  const sameTypePlans = ready7864 && stagePlanOn && orders?.atomicStageSave === true && selectedTeamPlan && activeStage != null
    ? multiStagePlans7864({ sourceStage: activeStage, kind: selectedTeamPlan, stages: stageList, profiles: profileByStage, orders: ordersByStage, savedStages: savedStageNumbers, manualDraftStages, captainBunchSprint: orders?.captainBunchSprint9895 === true, placesFor: (sn) => stagePlaces7884(orders?.longAttack7884, sn),
      ridersFor: sn => riders.map(rider => ({ ...rider, role: draftMatrix[sn]?.[rider.rider_id]?.race_role ?? baseRoleForRider(rider), baseRole: rider.race_role, routeMatch: stageRouteMatch(rider, sn) })),
    }) : [];
  function detachBulkStages(stages) {
    setBulkDrafts(prev => Object.fromEntries(Object.entries(prev).filter(([sn]) => !stages.includes(Number(sn)))));
  }
  function applySameTypePlans() {
    if (saving || stageLocked || activeStage == null || Object.keys(bulkDrafts).length || !sameTypePlans.length) return;
    setDraftMatrix(matrix => sameTypePlans.reduce((next, item) => applyTeamPlanRoles(next, item.stage, item.plan.roleChanges, item.plan.editableRiderIds), matrix));
    setOrdersByStage(current => ({ ...current, ...Object.fromEntries(sameTypePlans.map(item => [item.stage, withoutHiddenStay7884(copyStay7884(order, copyOwnRace5574(order, item.plan.order)))])) }));
    forgetEfforts(sameTypePlans.map((item) => item.stage));
    forgetWhen(sameTypePlans.map((item) => item.stage));
    setBulkDrafts(Object.fromEntries(sameTypePlans.map(item => [item.stage, activeStage])));
    setStatus("idle");
  }
  /** @param {import("./tacticsReady7864.ts").TeamPlanResult} plan */
  function applyReadyPlan(plan, pickedId = null) {
    const stage = activeStage;
    if (!ready7864 || saving || stageLocked || stage == null || stage <= stagesCompleted) return;
    if (lockedRoleConflict(plan)) return; // #8298: kortet er spærret med forklaring
    detachBulkStages([stage]);
    forgetEfforts([stage]); // #8419: holdplanen er nu grundlaget; gamle egne ordrer må ikke dukke op oven i den
    const applied = planWithLocks(plan); // #8298: låste ryttere røres ikke
    const stays = carryStay7884(order, stageChoice?.hiddenStays ?? [], applied.order); // #7884
    setDraftMatrix((matrix) => applyTeamPlanRoles(matrix, stage, applied.roleChanges, applied.editableRiderIds));
    updateOrder(() => stays.order);
    setOpenRoleRiderId(null);
    setReadyChoice({ raceId, stage, kind: plan.kind, fingerprint: teamPlanFingerprint(stays.order, applied.roles), sourceRoles: plan.sourceRoles, pickedId, hiddenStays: stays.hidden });
  }
  const leadoutCount = ((stagePlanOn ? withStagePlanFields(order) : order).riders ?? []).filter((r) => r.leadout).length; // #7003: planens tog

  // Én rytters intention på den åbne etape. Låste etaper har ingen draft-celle
  // (buildDraftMatrix dækker kun de redigerbare) — de læses direkte af de
  // gemte overrides, så "det du sendte dem ud med" er sandt.
  // #7003 (spec §3): et indsatstrin der modsiger rytterens udbrud/tog i dag.
  const effortBlockedKey = (rider, step) => {
    const ro = orderByRider.get(rider.rider_id) || {};
    const roadOn = roadOrdersAvailable(stageProfileType); // #7317: skjulte vej-flag spaerrer aldrig en indsats paa tidskoersel
    return blockedReasonKey(step, { effort: effortFor(rider), try_break: roadOn && ro.try_break === true, leadout: roadOn && ro.leadout === true }, roleFor(rider), { teamHasSprintCaptain });
  };

  // #7332: paa en aaben enkeltstart vises grupetto/protect (gamle valg) som Kør roligt,
  // og vaelgeren har kun Kør roligt, Normal og Alt ud. En laast etape viser det der blev sendt.
  const effortFor = (rider) => (stageLocked
    ? resolveCell({ rider, stageNumber: activeStage, overridesMap: lockedOverrides }).effort
    : effortForStage(intentionFor({ matrix: draftMatrix, stageNumber: activeStage, riderId: rider.rider_id }), stageProfileType));
  const steps = effortsForStage(roles?.valid_efforts, stageProfileType);

  // #4980: rollen skrives fra den FØRSTE ulåste etape og løbet ud — noten i
  // vælgerens hoved siger det med det etapenummer det gælder fra, så et skift
  // midt i et etapeløb ikke kan læses som "kun i dag".
  // NB: hedder ikke firstOpenStage — det navn er en racePageTabs.js-hjaelper
  // (brugt af load() via tacticsStartStage); en lokal const med samme navn ville
  // forvirre og kunne skygge for den ved en senere direkte import.
  const firstEditableStage = editableStages.length ? editableStages[0] : activeStage;
  const roleScopeNote = isOneDay
    ? t("racePage.tactics.roleScopeRaceDay")
    : t("racePage.tactics.roleScope", { number: firstEditableStage });
  // #6095 (beta): manageren vælger selv "etape N og løbet ud" / "kun etape N".
  // Endagsløb har kun én etape, så valget giver ingen mening dér.
  const scopeChoice = roles.role_scope_choice === true && !isOneDay;
  // #7977: capability follows the same server gate as lineup and PUT validation.
  // An older response without the field retains the previous roster fallback.
  const { coCaptainOn, luxuryHelperOn } = tacticsRoleAvailability(roles, riders);
  const rolePickerScope = scopeChoice
    ? {
      scopeNote: t("intention.stage", { number: activeStage }),
      scopeChoice: true,
      scope: roleScopeChoice,
      onScope: setRoleScopeChoice,
      stageNumber: activeStage,
      coCaptainOn,
      luxuryHelperOn,
    }
    : { scopeNote: roleScopeNote, coCaptainOn, luxuryHelperOn };

  const surname = (name) => (name ? String(name).trim().split(/\s+/).slice(-1)[0] : null);
  // Kaptajnens rolle må ikke forsvinde fra de næste etaper ved en fejl. En udgået kaptajn tæller ikke.
  const activeRiderIds = new Set(riders.filter((r) => !r.abandoned).map((r) => String(r.rider_id)));
  const captainQuestionFor = (rider) => {
    const loser = (role) => {
      const id = !scopeChoice || activeStage == null ? null : captainLosingRole({ matrix: draftMatrix, riderId: rider.rider_id, role, activeStage, editableStages, activeRiderIds });
      return id == null ? null : riders.find((r) => String(r.rider_id) === id) ?? null;
    };
    return {
      captainLost: (role) => { const r = loser(role); return r ? surname(r.name) ?? "—" : null; },
      startAsk: movedQuestion && movedQuestion.riderId === rider.rider_id ? movedQuestion.role : null,
    };
  };

  const mobileTacticsAction = "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2";

  // Rene render-funktioner, IKKE nestede komponenter: en komponent defineret
  // inde i render remountes ved hver tastetryk-render (React ser en ny type),
  // hvilket ville lukke den udfoldede vaelger under fingeren.
  function renderRoleCell(rider, { mobile = false, inline = false } = {}) {
    const role = roleFor(rider);
    const open = openRoleRiderId === rider.rider_id;
    // Låst etape og udgåede ryttere er ren visning: serveren afviser dem
    // alligevel (stage_roles_stage_locked / stage_roles_rider_abandoned), og
    // en knap der ikke kan bruges er værre end ingen knap. Uden en eneste
    // ulåst etape (sidste dag kørt) er der intet tilbage at sætte rollen på.
    const canEdit = !stageLocked && !rider.abandoned && editableStages.length > 0;
    const summary = (
      <>
        <div className="text-cz-1 text-xs">{t(`tacticsOrders.roleLabel.${roleKey(role)}`)}</div>
        {/* #6095: med etape-valget kan rollen afvige pr. etape; "hele løbet" ville lyve. */}
        {!scopeChoice && <div className={`text-3xs uppercase tracking-wider text-cz-3 mt-0.5 ${SENTENCE_CASE}`}>{roleScope}</div>}
      </>
    );
    // #8298: v6c-tabellen paa computer: rolle, "hele loebet" og Skift paa EEN linje (raekken ~44 px, som wireframet).
    if (inline) {
      return (
        <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <span className="text-cz-1 text-xs">{t(`tacticsOrders.roleLabel.${roleKey(role)}`)}</span>
          {!scopeChoice && <span className={`text-3xs uppercase tracking-wider text-cz-3 ${SENTENCE_CASE}`}>{roleScope}</span>}
          {canEdit && (
            <button
              type="button"
              disabled={saving}
              aria-expanded={open}
              aria-label={t("racePage.tactics.changeRoleAria", { name: rider.name || "—" })}
              onClick={() => { setOpenRoleRiderId(open ? null : rider.rider_id); setOpenRiderId(null); setRoleScopeChoice("rest"); }}
              className="text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {open ? t("intention.close") : t("intention.change")}
            </button>
          )}
        </div>
      );
    }
    const compact = mobile && canEdit;
    const content = (
      <>
        {compact ? <div className="min-w-0">{summary}</div> : summary}
        {canEdit && (
          <button
            type="button"
            disabled={saving}
            aria-expanded={open}
            aria-label={t("racePage.tactics.changeRoleAria", { name: rider.name || "—" })}
            onClick={() => { setOpenRoleRiderId(open ? null : rider.rider_id); setOpenRiderId(null); setRoleScopeChoice("rest"); }}
            className={`text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap ${compact ? mobileTacticsAction : "mt-1"}`}
          >
            {open ? t("intention.close") : t("intention.change")}
          </button>
        )}
      </>
    );
    return compact ? <div className="flex items-center justify-between gap-2">{content}</div> : content;
  }

  // #4992: rute-match for den ÅBNE etape. Desktop bruger den delte FitBar
  // (bar + tal), præcis den samme visuelle grammatik som Hold-fanen og
  // holdudtagelsen — kolonnen skal læses som det samme signal, ikke som et nyt.
  // Mobil viser KUN tallet: baren ville koste bredde på en flade der aldrig må
  // scrolle vandret (#1834), og tallet er det man sorterer efter.
  function renderRouteMatchCell(rider, { numberOnly = false } = {}) {
    const score = stageRouteMatch(rider, activeStage);
    if (numberOnly) {
      return (
        <span className="font-data text-xs tabular-nums text-cz-2">
          {score == null ? "—" : score}
        </span>
      );
    }
    const timeLimitMark = renderTimeLimitMark(rider);
    if (timeLimitMark) return <div className="flex flex-col items-start gap-1"><FitBar score={score} />{timeLimitMark}</div>;
    return <FitBar score={score} />;
  }

  // #7715: varslet foer etapen, og samme sted efter den, hvorfor han roeg ud.
  function renderTimeLimitMark(rider) {
    if (showsTimeLimitOut(rider, activeStage)) return <TimeLimitRiskMark variant="out" />;
    // Med en etapeplan taeller planens haardeste indsats, ikke den gamle intention.
    const plan = stagePlanOn ? orderByRider.get(rider.rider_id)?.plan : null;
    const effort = Array.isArray(plan) && plan.length ? hardestPlanEffort(plan) : effortFor(rider);
    return showsTimeLimitRisk(rider, activeStage, effort) ? <TimeLimitRiskMark /> : null;
  }

  function renderIntentionCell(rider, { mobile = false } = {}) {
    if (rider.abandoned) {
      return (
        <span className="inline-flex items-center gap-1 text-xs text-cz-3">
          <LockIcon size={11} aria-hidden="true" />
          {t("intention.riderAbandoned")}
        </span>
      );
    }
    const effort = effortFor(rider);
    const isDefault = effort === DEFAULT_EFFORT;
    const open = openRiderId === rider.rider_id;
    const role = roleFor(rider);
    const todayText = effort === "protect" ? protectText(t, role, "today") : effort === "save" && isIndividualTimeTrialProfile(stageProfileType) ? t("intention.todayItt.save") : t(`intention.today.${effort}`);
    if (stageLocked) {
      return (
        <>
          <IntentionChip t={t} effort={effort} isDefault={isDefault} role={role} muted showCost={ready7864} />
          <p className="mt-1 text-3xs text-cz-3">
            {isDefault
              ? t("intention.nothingSet")
              : isOneDay
                ? t("racePage.tactics.whatYouSetRaceDay", { today: todayText })
                : t("racePage.tactics.whatYouSet", { number: activeStage, today: todayText })}
          </p>
        </>
      );
    }
    const chip = <IntentionChip t={t} effort={effort} isDefault={isDefault} role={role} showCost={ready7864} />;
    const action = (
      <button
        type="button"
        disabled={saving}
        aria-expanded={open}
        onClick={() => { setOpenRiderId(open ? null : rider.rider_id); setOpenRoleRiderId(null); }}
        className={`text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap ${mobile ? mobileTacticsAction : ""}`}
      >
        {open ? t("intention.close") : t(isDefault ? "intention.setIntention" : "intention.change")}
      </button>
    );
    const description = (
      <p className="mt-1 text-3xs text-cz-3">
        {isDefault
          ? t("intention.nothingSet")
          : t("intention.line", {
              role: t(`intention.roleWord.${role}`),
              today: todayText,
            })}
      </p>
    );
    if (mobile) {
      return (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">{chip}{description}</div>
          {action}
        </div>
      );
    }
    return (
      <>
        <div className="flex items-center gap-2.5 flex-wrap">{chip}{action}</div>
        {description}
      </>
    );
  }

  function renderOrdersCell(rider) {
    const id = rider.rider_id;
    const ro = orderByRider.get(id) || roleDefaultFor(defaultOrderForStage(orders, profileByStage[activeStage]?.profile_type), id);
    if (stageLocked || rider.abandoned) {
      return (
        <span className="inline-flex items-center gap-1 text-3xs text-cz-3">
          <LockIcon size={11} aria-hidden="true" />
          {t("racePage.tactics.locked")}
        </span>
      );
    }
    // #7317: ingen udbrud/tog paa tidskoersel — forklaringen staar een gang over listen.
    if (!roadOrdersAvailable(stageProfileType)) return <span className="text-3xs text-cz-3" aria-hidden="true">—</span>;
    const isSprintCaptain = roleFor(rider) === "sprint_captain";
    // #7003 (spec §3): et valg der modsiger rytterens andre ordrer kan ikke slaas til.
    const riderState = { effort: effortFor(rider), try_break: ro.try_break === true, leadout: ro.leadout === true };
    const breakBlocked = blockedReasonKey("try_break", riderState, roleFor(rider), { teamHasSprintCaptain });
    // Tog-knappen vises kun paa et hold med spurtkaptajn (og aldrig for ham selv).
    const trainShown = teamHasSprintCaptain && !isSprintCaptain;
    const trainBlocked = trainShown ? blockedReasonKey("leadout", riderState, roleFor(rider), { teamHasSprintCaptain }) : null;
    const conflict = oppositeOrderError(riderState, roleFor(rider), { teamHasSprintCaptain });
    // En gemt modsaetning forklares med selve reglen; ellers hvorfor en knap er graa.
    const reason = conflict ? `intention.errors.${conflict}` : breakBlocked || trainBlocked;
    return (
      <span className="flex flex-wrap items-center gap-2">
        {conflict && (
          <span data-testid="opposite-orders-pick-one" className={`text-3xs font-medium uppercase tracking-wide text-cz-warning ${SENTENCE_CASE}`}>
            {t("tacticsOrders.pickOne")}
          </span>
        )}
        <TogglePill
          t={t}
          cost={ready7864 ? taskCostWord(ORDER_TOGGLE_TASK.try_break) : null}
          label={t("tacticsOrders.tryBreak")}
          ariaLabel={t("tacticsOrders.tryBreakAria", { name: rider.name || "—" })}
          active={ro.try_break === true}
          disabled={saving || !!breakBlocked}
          title={breakBlocked ? t(breakBlocked) : undefined}
          onClick={() => updateOrder((o) => toggleTryBreak(o, id))}
        />
        {/* Sprint-toget kan kun sættes når holdet har en spurt-kaptajn at køre
            for — og han kører aldrig i sit eget tog. Hans plads holdes åben
            (`invisible`), så knap-kolonnerne står lige ned gennem listen. */}
        {teamHasSprintCaptain && (
          <span
            className={isSprintCaptain ? "hidden sm:inline-flex sm:invisible" : "inline-flex"}
            aria-hidden={isSprintCaptain}
          >
            <TogglePill
              t={t}
              cost={ready7864 ? taskCostWord(ORDER_TOGGLE_TASK.leadout) : null}
              label={t("tacticsOrders.leadout")}
              ariaLabel={t("tacticsOrders.leadoutAria", { name: rider.name || "—" })}
              active={ro.leadout === true}
              disabled={saving || isSprintCaptain || !!trainBlocked}
              title={trainBlocked ? t(trainBlocked) : undefined}
              onClick={() => updateOrder((o) => toggleLeadout(o, id))}
            />
          </span>
        )}
        {reason && <span className="basis-full text-3xs text-cz-3">{t(reason)}</span>}
      </span>
    );
  }

  // #8297: ruten, kopi-linjen og etapeplanen er de samme i begge udseender; de bygges
  // én gang her og sættes ind af det klassiske kort og af det fælles panel (v6c).
  /* #4979: profilen for den ABNE etape, over kortet. Rykker med etape-
     vaelgeren nedenfor, saa man ser hvad man saetter taktik til. */
  const routeCard = routeOverride !== undefined ? routeOverride : ready7864 && stagePlanOn ? (
    <div data-testid="race-stage-profile-row">
      <StageProfileCard profile={profileByStage[activeStage]} stageLabel={isOneDay ? null : t("intention.stage", { number: activeStage })} hasClassifications={!isOneDay} showClimbChoices />
    </div>
  ) : <RaceStageProfileRow
    profile={profileByStage[activeStage]}
    stageLabel={isOneDay ? null : t("intention.stage", { number: activeStage })}
    hasClassifications={!isOneDay}
  />;
  const multiStageShown = ready7864 && stagePlanOn && orders?.atomicStageSave === true && (sameTypePlans.length > 0 || Object.keys(bulkDrafts).length > 0);
  const multiStageRow = (
    <>
      {!Object.keys(bulkDrafts).length && <Button data-testid="team-plan-same-type" variant="secondary" size="sm" disabled={saving || stageLocked} onClick={applySameTypePlans}>
        {chooseWhen7417 && layout === "v6c"
          ? sameTypePlans.length === 1 ? tt("when7417.buildOne", { number: sameTypePlans[0].stage }) : tt("when7417.build", { numbers: sameTypePlans.map(item => item.stage).join(", ") })
          : sameTypePlans.length === 1
          ? t("intention.copyToStage", { number: sameTypePlans[0].stage })
          : t("intention.copyToStages", { numbers: sameTypePlans.map(item => item.stage).join(", ") })}
      </Button>}
      <span>{t(`detail.${profileLabelKey(stageProfileType)}`)}</span>
      {Object.keys(bulkDrafts).map(Number).sort((a,b) => a-b).map(sn => <span key={sn} className="font-data tabular-nums">{t("intention.stage", { number: sn })}: {t("racePage.tactics.saveStatus.notSaved")}</span>)}
      {errorKey === "stage_roles_conflict" && <Button variant="secondary" size="sm" disabled={saving} onClick={loadNewAfterConflict}>{t("racePage.tactics.saveStatus.loadNew")}</Button>}
    </>
  );
  // Rollens vælger under rækken (etapeplanen og det fælles panel bruger samme).
  const rolePickerFor = (rider) => (openRoleRiderId === rider.rider_id && !rider.abandoned && !stageLocked
    ? <RolePicker key={`${activeStage}:${rider.rider_id}`} t={t} riderName={rider.name} {...rolePickerScope} {...captainQuestionFor(rider)} onAsking={setRoleQuestionOpen} value={roleFor(rider)} disabled={saving} onPick={(role, scope) => pickRole(rider.rider_id, role, scope)} />
    : null);
  /* #7003: etapeplanen erstatter intentions- og ordre-kolonnerne, naar den er slaaet til. */
  const stagePlanBoard = stagePlanOn ? (
    <StagePlanBoard
      t={t}
      raceId={raceId}
      activeStage={activeStage}
      isOneDay={isOneDay}
      riders={visibleRiders}
      roleFor={roleFor}
      order={order}
      onChangeOrder={updateOrder}
      profile={profileByStage[activeStage]}
      stageLocked={stageLocked}
      stageCompleted={activeStage <= stagesCompleted}
      saving={saving}
      teamHasSprintCaptain={teamHasSprintCaptain}
      captainBunchSprint9895={orders?.captainBunchSprint9895 === true}
      jerseyHunt7855={orders?.jerseyHunt7855 === true}
      ready7864={ready7864}
      renderRoleCell={renderRoleCell}
      rolePickerFor={rolePickerFor}
      onEditorOpen={() => setOpenRoleRiderId(null)}
      roleDefaultFor={(id) => roleDefaultFor(defaultOrderForStage(orders, profileByStage[activeStage]?.profile_type), id)}
      effortFor={effortFor}
      routeMatch={{
        label: routeMatchColumn,
        title: t("racePage.tactics.sortRouteMatch"),
        mobileLabel: t("selection.routeMatch"),
        sortDir: routeSortDir,
        onSort: toggleRouteSort,
        renderCell: renderRouteMatchCell,
        renderMark: renderTimeLimitMark,
      }}
    />
  ) : null;

  // #8297/#8298: det fælles panel (wireframe v6c) med PRÆCIS samme tilstand og handlinger som
  // det klassiske kort ovenfor: samme gem (save), samme kopi, samme holdplaner, samme spærrede
  // valg. Visningen og teksterne er wireframets; reglerne for rutedele, Easy | Medium | Hard,
  // Day load og låsen bor i tactics/tacticsV6cModel.ts.
  function renderPanelV6c() {
    if (!tacticsTextReady) {
      return <Section><SectionHeader title={t("racePage.tactics.title")} /><SkeletonLines lines={6} /></Section>;
    }
    const timeTrial = isTimeTrialProfile(stageProfileType);
    const huntRoute = withJerseyHunt7855(readyRoute, !isOneDay && orders?.jerseyHunt7855 === true);
    const planRoute = chooseWhen7417 && orders?.chooseWhen7417 !== undefined ? withSwitchPlaces7417(huntRoute, orders.chooseWhen7417, activeStage) : huntRoute; // #7417: motorens egne steder
    const namedClimbs = waypointsFor(profileByStage[/** @type {number} */ (activeStage)] ?? null)
      .filter((w) => w.kind === "kom")
      .map((w) => ({ km: Number(w.km), name: w.name ?? null, summit: w.summit_finish === true }));
    // #7417: hver rytter har sine egne steder. Angrebets sted (#7884) vælges for sig, så felterne er de samme med og uden det.
    const whenOn = chooseWhen7417;
    const routePlaces = whenOn && stagePlanOn ? whenOptions(planRoute) : [];
    const sharedParts = stagePlanOn ? routeParts(planRoute, namedClimbs) : [];
    // #8828: "Angrib på"-stederne for etapen, kun når løbet tager imod dem (ellers null og intet valg).
    const places7884 = stagePlanOn ? stagePlaces7884(orders?.longAttack7884, activeStage) : null;
    const setRiderPlan7884 = (o, id, plan) => { const next = setRiderPlan(o, id, plan); return { ...next, riders: (next.riders ?? []).map((r) => (r.rider_id === id ? withAttackRoute7884(r, places7884?.fingerprint ?? null) : r)) }; };
    const activePlan = selectedTeamPlan ? readyPlans[selectedTeamPlan] : null;
    const leaderName = surname(activePlan?.target?.name ?? (selectedTeamPlan === "sprint" ? sprintCaptain?.name : captain?.name) ?? null);
    const effortLabel = (rider) => (step) => (step === "protect" ? protectText(t, roleFor(rider), "step") : t(`intention.step.${step}`));
    const effortReason = (rider) => (step) => {
      const key = effortBlockedKey(rider, step);
      return key ? t(key) : null;
    };
    const roleEditableFor = (rider) => !stageLocked && !rider.abandoned && editableStages.length > 0 && !saving;
    const planEditable = (rider) => !stageLocked && !rider.abandoned && !saving;
    let assistantCount = 0;
    // #8419: rytterne, "sæt alle tilbage" gælder: dem med Let, Normal eller Hård, og dem, der mistede egne ordrer ved det.
    const effortBack = /** @type {Array<ReturnType<typeof withoutEffort>>} */ ([]);
    const effortToNormal = /** @type {string[]} */ ([]);
    let effortKept = 0; // lyser, men er hans egne ordrer: "sæt alle tilbage" springer ham over og siger det

    // #9993: intet skiftes i stilhed. Ved rytteren står, at planen er rollens, og på hvilke etaper.
    // Kun etaper med den rolle, han har på den viste etape: ellers passer ordene ikke til rollen ved siden af.
    const roleplanNote = (id) => {
      if (stageLocked) return null;
      const rider = riders.find((r) => r.rider_id === id);
      const roleOn = (sn) => draftMatrix[sn]?.[id]?.race_role ?? baseRoleForRider(rider);
      const takesPlaces = (sn) => stagePlaces7884(orders?.longAttack7884, sn) !== null; // #7884
      const replaced = replacedStages9993(ownOrders, ordersByStage, id, takesPlaces);
      const sameRole = (all) => all.filter((sn) => roleOn(sn) === roleOn(activeStage));
      const line = (stages, oneDay, perStage) => {
        if (!stages.length) return null;
        return isOneDay ? tt(oneDay) : tt(perStage, { count: stages.length, stages: stages.join(", ") });
      };
      const attacks = movedAttacks7884(ownOrders, ordersByStage, id, takesPlaces); // #7884
      return [
        line(attacks.moved, "attack7884.moved", "attack7884.movedStages"),
        line(attacks.gone, "attack7884.gone", "attack7884.goneStages"),
        line(sameRole(replaced.plan).filter((sn) => !attackKept7884(ordersByStage, id, sn)), "orders.rolePlan", "orders.rolePlanStages"),
        line(sameRole(replaced.plan).filter((sn) => attackKept7884(ordersByStage, id, sn)), "attack7884.rolePlan", "attack7884.rolePlanStages"),
        line(sameRole(replaced.breakaway), "orders.roleBreakOff", "orders.roleBreakOffStages"),
        line(sameRole(replaced.leadout), "orders.roleLeadoutOff", "orders.roleLeadoutOffStages"),
      ].filter(Boolean).join(" ") || null;
    };

    const boardRiders = visibleRiders.map((rider) => {
      const id = rider.rider_id;
      const tacticsRoleValue = roleFor(rider);
      const role = planRole(tacticsRoleValue);
      const effort = effortFor(rider);
      const base = {
        id,
        name: rider.name,
        nation: typeof rider.nationality_code === "string" ? rider.nationality_code.toLowerCase() : null,
        abandoned: rider.abandoned === true,
        role: tacticsRoleValue, // #8386: telefonens sortering efter rollehierarkiet
        roleLabel: t(`tacticsOrders.roleLabel.${roleKey(tacticsRoleValue)}`),
        roleOpen: openRoleRiderId === id,
        roleEditable: roleEditableFor(rider),
        rolePicker: rolePickerFor(rider),
        rating: typeof rider.rating === "number" ? rider.rating : null,
        form: typeof rider.form === "number" ? Math.round(rider.form) : null,
        fatigue: typeof rider.fatigue === "number" ? Math.round(rider.fatigue) : null,
        routeMatch: stageRouteMatch(rider, activeStage),
        timeLimitMark: renderTimeLimitMark(rider),
        lock: rider.abandoned || !stagePlanOn ? null : { on: lockedSet.has(id), disabled: stageLocked || saving },
      };
      if (rider.abandoned) {
        return { ...base, today: [{ key: "abandoned", text: t("intention.riderAbandoned") }], level: null, levelEditable: false, levelText: "", onQuickEffort: null, parts: null, dropped: null, noPlanNote: null, steps: null, extras: [], dayLoad: null };
      }

      if (stagePlanOn) {
        const legsWithPlace = (() => { const p = orderByRider.get(id)?.plan; return Array.isArray(p) && p.length ? p : null; })();
        // #8828: rutedelene, Easy | Medium | Hard og I dag arbejder på planen uden "Angrib på"-stedet; stedet lægges på igen ved skrivning.
        const legs = legsWithPlace ? planWithoutAttack7884(legsWithPlace) : null;
        const assistant = suggestStagePlan({ role, route: planRoute, teamHasSprintCaptain, luxuryHelper: isLuxuryHelperRole(tacticsRoleValue), captainBunchSprint: orders?.captainBunchSprint9895 === true });
        if (legs && assistant && JSON.stringify(legsWithPlace) === JSON.stringify(assistant)) assistantCount += 1;
        // "Holdets plan" (ejer 17/11): Today's plan for rytteren, ellers assistentens forslag.
        const teamRow = activePlan?.order?.riders?.find((r) => r.rider_id === id)?.plan;
        const medium = Array.isArray(teamRow) && teamRow.length ? teamRow : assistant;
        const mediumBare = medium ? planWithoutAttack7884(medium) : null; // #7884: holdets plan kan have sit eget angrebssted
        const planned = legs ?? mediumBare;
        const attackKey = attackPlaceKey7884(legsWithPlace); // #8828
        const attackPlace = attackKey && places7884 ? places7884.places.find((p) => p.key === attackKey) ?? null : null;
        const rideRoute = withAttackZone7884(planRoute, attackPlace); // #7884: opgaverne, som motoren kører dem med angrebet
        // #7884: et angreb på de sidste 10 km er opgaven på de sidste 10 km, som i dag. Feltet dér viser det, og en anden opgave tager dets plads.
        const lastAttack = planAsLastTask7884(planned, attackPlace, planRoute);
        const row = orderByRider.get(id);
        const whenId = `${activeStage}:${id}`;
        const startAttack = !!places7884 && !attackPlace && startsWithAttack7884(legs); // "Fra start"
        const attackBefore = attackPlace || startAttack ? attackMemoryFor(attackMemory[whenId], row) : null;
        // Planen under angrebet: den opgave, det dækker på de sidste 10 km, tæller med, så intet valg fjerner den i stilhed.
        // Må hans nuværende rolle ikke køre den opgave, er den ikke med.
        const covered = lastAttack && planned ? planUnderAttack7884(planned, attackBefore) : planned;
        const shown = covered !== planned && validateStagePlanLegs(covered, role, planRoute) !== null ? planned : covered;
        const chosenWhen = wantedWhen[whenId] ?? null;
        const wanted = lastAttack && whenOn ? keysOf(lastAttack, planRoute, chosenWhen) : chosenWhen;
        const parts = whenOn && shown ? partsOfRider(shown, planRoute, wanted) : sharedParts;
        const boundaries = whenOn && shown ? keysOf(shown, planRoute, wanted) : [];
        const quickPlans = new Map(QUICK_EFFORTS.map(pick => [pick, (startAttack ? quickEffortAfterStart7884 : applyQuickEffort)(shown, role, pick, planRoute)]));
        const selected = JSON.stringify(legsWithPlace) === JSON.stringify(medium) ? null : quickEffortOf(legs, role);
        const memory = effortMemory[whenId] ?? null;
        // Med et valgt angreb er dagen hverken let, normal eller hård: så lyser en knap kun som svar på spillerens tryk.
        const level = attackPlace ? litWithAttack7884(memory, row) : startAttack && hasRestAfterStart7884(legs) ? (memoryHolds(memory, row) ? memory.pick : null) : selected && !quickPlans.get(selected)?.error ? selected : null;
        // #8419: tryk igen. Rækken fra før valget, ellers holdets plan, ellers rollen.
        const lostOwn = memoryHolds(memory, row) && (memory.own || !!memory.draft);
        // Egne ordrer, der bare lyser som et af de tre valg, må hverken tryk igen eller "sæt alle tilbage" slette.
        const removable = row && (lostOwn || (level && canPressAgain({ memory, row, team: medium, role, route: planRoute, level })));
        const back = row && removable && planEditable(rider)
          ? withoutEffort({ memory, row, team: medium, hasTeamPlan: !!activePlan, role, route: planRoute, places: places7884, roleDefault: roleDefaultFor(defaultOrderForStage(orders, stageProfileType), id) })
          : null;
        const nothingBack = (!!attackPlace || startAttack) && !!back && JSON.stringify(back.row) === JSON.stringify(row); // #7884: trykket ændrede intet
        if (back && !lockedSet.has(id)) { if (!nothingBack) effortBack.push(back); }
        else if (level && !back && planEditable(rider) && !lockedSet.has(id)) effortKept += 1;
        const choicesOf = (plan) => partChoices(plan, planRoute, parts) ?? parts.map(() => ({ task: "stay_sheltered" }));
        const activeChoices = choicesOf(lastAttack ?? shown), lastPart = parts.length - 1;
        const tasks = activeChoices.map((choice) => choice.task);
        const under = lastAttack ? choicesOf(shown).map((choice) => choice.task) : tasks; // opgaverne uden angrebet
        const editable = planEditable(rider);
        const orderParts = activeChoices.map((choice, index) => ({
          choice,
          editable,
          // #7884: angrebet vælges i sit eget felt, når løbet tager imod steder. Et gammelt angreb i planen står, til det skiftes.
          options: editable ? partTaskChoices(lastAttack && index === lastPart ? tasks : under, index, parts, role, planRoute, lastAttack && index === lastPart ? lastAttack : shown, { explain: whenOn, oneAttack: startAttack }).filter((option) => !places7884 || option.choice.task !== "attack" || choice.task === "attack").map((option) => {
            if (option.error || !attackPlace || (lastAttack && index === lastPart) || taskChoiceKey(option.choice) === taskChoiceKey(choice)) return { ...option, ...(startAttack && !option.error ? { legs: onlyStartAttack7884(option.legs) } : {}), attackLegs: null };
            const attackLegs = planWithRoom7884(option.legs, attackPlace, planRoute);
            return { ...option, attackLegs, error: attackLegs ? null : "stage_plan_invalid_leg" };
          }) : [],
        }));
        // #7884: et gammelt angreb i hans egen plan (de sidste 10 km eller fra starten) står i feltet "Angreb". Et nyt valg tager dets plads.
        const oldAttack = legs ? oldAttack7884(legs) : null;
        const attacksSelf = activeStage != null && orders?.ownLateAttack7884?.includes(activeStage) === true && mayAttackSelf7884(tacticsRoleValue, !!legs);
        /** Planen med stedet (null = uden et angreb), og planen under den. Null = det kan ikke lade sig gøre. */
        const planWith = (place) => {
          if (!shown) return null;
          const earlier = attackBefore?.row?.plan;
          const bases = oldAttack
            ? [...(Array.isArray(earlier) && earlier.length ? [earlier] : []), ...(startAttack && attackBefore?.first ? [planWithoutOldAttack7884(shown, attackBefore.first)] : []), ...plansWithoutOldAttack7884(shown, mediumBare)]
            : [Array.isArray(earlier) && earlier.length ? earlier : shown, shown];
          for (const base of bases) {
            const plan = validateStagePlanLegs(base, role, planRoute) === null ? planWithRoom7884(base, place, planRoute) : null;
            if (plan) return { plan, base };
          }
          return null;
        };
        /** Planen med angrebet fra start: den samme som opgaven "Angrib" på første del. Null = det kan ikke lade sig gøre. */
        const planStart = () => {
          const base = mayAttackFromStart7884(role) ? planWith(null)?.base : null; // uden et angreb
          if (!base) return { plan: null, base: null, error: null };
          const own = whenOn ? partsOfRider(base, planRoute, chosenWhen) : sharedParts;
          const plan = planFromStart7884(base, role, planRoute, own);
          return { plan, base, error: plan ? null : startErrorOf7884(base, role, planRoute, own) };
        };
        const tryExtraPlan = (next, instead = false) => {
          const legsNext = legsFromParts(next, parts, role, planRoute, droppedLeg(shown), shown);
          if (!preservesHuntAndDropped(shown, legsNext)) return null;
          if (placeError7417(legsNext, shown, planRoute)) return null; // #7417: motoren kan ikke køre det sådan
          if (startAttack) { const one = onlyStartAttack7884(legsNext); return { legs: one, base: one, withAttack: false }; }
          const withAttack = attackPlace && !instead ? planWithRoom7884(legsNext, attackPlace, planRoute) : null;
          return withAttack ? { legs: withAttack, base: legsNext, withAttack: true } : { legs: legsNext, base: legsNext, withAttack: false };
        };
        // #7417: stederne, som felterne viser dem, holder, når kun opgaven skifter.
        const keepWhen = () => { if (whenOn && shown) setWantedWhen((all) => ({ ...all, [whenId]: keysOf(shown, planRoute, wanted) })); };
        /** Dækker angrebet opgaven på de sidste 10 km, huskes den, til angrebet er væk. */
        const keepAttack = (remembered) => setAttackMemory((all) => ({ ...all, [whenId]: keepAttackMemory(all[whenId], remembered) }));
        const keepLast = (plan, base) => { if (lastAttack) keepAttack(afterEdit7884(plan, base)); };
        /** Dækker angrebet opgaven på første del, huskes den på samme måde. */
        const keepStart = (plan) => { if (startAttack) setAttackMemory((all) => ({ ...all, [whenId]: keepStartMemory7884(all[whenId] ?? [], attackBefore, plan) })); };
        const writeExtraPlan = (next) => {
          if (!editable || !next) return;
          keepWhen();
          keepStart(next.legs);
          if (next.withAttack) keepLast(next.legs, next.base);
          updateOrder((o) => attackPlace ? setRiderPlan7884(o, id, next.legs) : setRiderPlan(o, id, next.legs));
        };
        const firstOff = (() => { const m = partTasks(mediumBare, planRoute, parts)?.[0]; return m && m !== "breakaway" ? m : "stay_sheltered"; })();
        const lastOff = (() => { const m = partTasks(mediumBare, planRoute, parts); const v = m?.[m.length - 1]; return v && v !== "sprint_train" ? v : "ride_in"; })();
        const breakOn = tasks[0] === "breakaway";
        const trainOn = tasks.includes("sprint_train");
        const trainReason = tacticsRoleValue === "sprint_captain" ? tt("orders.trainSelf")
          : !TASK_ROLES.sprint_train.includes(role) ? tt("orders.notForRole")
            : !teamHasSprintCaptain ? tt("orders.noSprintCaptain")
              : breakOn ? tt("orders.trainAfterBreak") : null;
        const breakReason = TASK_ROLES.breakaway.includes(role) ? null : tt("orders.notForRole");
        const breakPlan = tryExtraPlan(setPartTask(under, 0, breakOn ? firstOff : "breakaway"));
        const trainPlan = trainOn ? tryExtraPlan(under.map((x) => x === "sprint_train" ? lastOff : x)) : tryExtraPlan(setPartTask(under, lastPart, "sprint_train"), !!lastAttack);
        const invalidPlan = tt("orders.quickInvalidPlan");
        return {
          ...base,
          today: legs ? todayTasks(attackPlace && legsWithPlace ? (whenOn ? riddenLegs7417(legsWithPlace, rideRoute) : legsWithPlace) : whenOn ? legsAtRealPlace7417(riddenLegs7417(legs, planRoute), planRoute) : legs, planRoute.climbs, leaderName) : [{ key: "effort", effort }],
          level: null,
          quickEffort: { role, value: level, errors: Object.fromEntries([...quickPlans].map(([pick, plan]) => [pick, plan.error])) },
          again: level && back ? back.back : null,
          levelEditable: editable,
          levelText: stageLocked ? (legs ? null : t("intention.roleDefault")) : null,
          parts: orderParts,
          when: whenOn && shown ? {
            skipped: attackPlace && legsWithPlace && !lastAttack ? skippedTasks7417(legsWithPlace, rideRoute) : skippedTasks7417(shown, planRoute),
            distanceKm: planRoute.distance_km,
            fields: parts.map((p, index) => {
              // Navn og afstand kommer fra motorens steder, også på en låst etape. Det sidste felt siger, hvor det begynder.
              const spot = (/** @type {number} */ i) => spotFor7417(boundaries[i], tasks[i + 1], routePlaces);
              const start = index > 0 && index === lastPart ? spot(index - 1) : null;
              const places = editable && index < lastPart - (lastAttack ? 1 : 0) && switchesAt7417(shown, planRoute, wanted, index) // et angreb på de sidste 10 km begynder dér
                ? routePlaces.flatMap((option) => { const next = changeWhen(shown, index, option.key, role, planRoute, wanted); return next ? [{ option, error: next.error ?? (attackPlace && !planWithRoom7884(next.legs, attackPlace, planRoute) ? "stage_plan_invalid_leg" : null) }] : []; })
                : [];
              return { label: p.label, start, end: index < lastPart ? spot(index) : null, value: boundaries[index] ?? null, places };
            }),
          } : null,
          onWhen: (index, key) => {
            const next = editable && shown ? changeWhen(shown, index, key, role, planRoute, wanted) : null;
            const withAttack = next && attackPlace ? planWithRoom7884(next.legs, attackPlace, planRoute) : null; // stedet for angrebet bliver stående
            if (!shown || !next || next.error || (attackPlace && !withAttack)) return;
            setWantedWhen((all) => ({ ...all, [whenId]: next.wanted }));
            if (withAttack) keepLast(withAttack, next.legs);
            keepStart(next.legs);
            // Kun en ændring i selve planen må ende i ordren.
            if (!samePlan(next.legs, shown)) updateOrder((o) => (withAttack ? setRiderPlan7884(o, id, withAttack) : setRiderPlan(o, id, next.legs)));
          },
          // #7884: ét valg af angreb: et sted, "Bliv i feltet" eller intet. Steder, der ikke passer i planens rækkefølge, kan ikke vælges.
          attack: places7884 || attacksSelf ? {
            value: attackPlace ? attackPlace.key : startAttack ? ATTACK_START : oldAttack ? ATTACK_OLD : attacksSelf && hasStay7884(row) ? ATTACK_STAY : ATTACK_SELF,
            later: places7884 ? laterAttack7884(legsWithPlace) : null,
            start: places7884 && (startAttack || mayAttackFromStart7884(role)) ? (() => { const from = startAttack ? null : planStart(); return { blocked: !!from && !from.plan, error: from?.error ?? null }; })() : null,
            self: attacksSelf, places: places7884?.places ?? [], blocked: new Set((places7884?.places ?? []).filter((p) => !planWith(p)).map((p) => p.key)),
            old: oldAttack && legs ? todayTasks(legs, planRoute.climbs, leaderName).find((x) => x.key === "attack" || x.key === "attackFinale" || x.key === "attackUnspecified") ?? null : null,
            editable,
          } : null,
          onAttack: (key) => {
            const place = places7884?.places.find((p) => p.key === key) ?? null, start = !!places7884 && key === ATTACK_START;
            if (!editable || (!place && !start && key !== ATTACK_SELF && key !== ATTACK_STAY && key !== ATTACK_REMOVE)) return;
            // Fjernes et angreb, står han, som han gjorde før: også uden egen plan, hvis han ingen havde.
            const earlier = place || start || !row ? null : restoreBeforeAttack7884(attackBefore, row);
            if (earlier && (!Array.isArray(earlier.plan) || !earlier.plan.length || validateStagePlanLegs(earlier.plan, role, planRoute) === null)) {
              updateOrder((o) => { const back = { ...o, riders: (o.riders ?? []).map((r) => (r.rider_id === id ? earlier : r)) }; return key === ATTACK_REMOVE ? back : setStay7884(back, id, key === ATTACK_STAY); });
              return;
            }
            // Uden et angreb i planen er der kun valget at skrive; en rytter uden egen plan får ikke en.
            const from = start ? planStart() : null;
            const next = start ? (from?.plan ? { plan: from.plan, base: from.base } : null) : place || attackPlace || oldAttack ? planWith(place) : null;
            if ((place || start) && !next) return;
            if ((place || start) && next && row) keepAttack(rememberAttack7884({ memory: attackBefore, row, plan: next.plan, base: next.base }));
            updateOrder((o) => { const chosen = setStay7884(o, id, key === ATTACK_STAY); return next ? setRiderPlan7884(chosen, id, next.plan) : chosen; });
          },
          stayOff: row?.[STAY_OFF] === true && mayAttackSelf7884(tacticsRoleValue, !!legs),
          dropped: droppedLeg(shown)?.task ?? null,
          noPlanNote: legs ? null : t("stagePlan.noPlan"),
          roleNote: roleplanNote(id),
          roleStage: activeStage,
          // #8458: kun spillerens egen plan (legs); den automatiske sidste del "når han er sat" tæller ikke.
          rideInWarning: rideInWarning(legs, tacticsRoleValue),
          // #5574: kun hjælpere, og kun når løbet kører med reglen.
          ifCaptain: orders?.helperIfCaptainDropped5574 && canOwnRace5574(tacticsRoleValue) ? { own: hasOwnRace5574(orderByRider.get(id)), editable, noLeader: !teamHasLeader5574 } : null,
          onIfCaptain: (own) => { if (editable) updateOrder((o) => setOwnRace5574(o, id, own)); },
          ownRaceOff: canOwnRace5574(tacticsRoleValue) && orderByRider.get(id)?.own_race_off === true,
          steps: null,
          extras: [
            { key: "tryBreak", on: breakOn, disabled: !editable || !!breakReason || !breakPlan, reason: breakReason ?? (!breakPlan ? invalidPlan : null), toggle: () => writeExtraPlan(breakPlan) },
            { key: "sprintTrain", on: trainOn, disabled: !editable || (!trainOn && !!trainReason) || !trainPlan, reason: (!trainOn ? trainReason : null) ?? (!trainPlan ? invalidPlan : null), toggle: () => writeExtraPlan(trainPlan) },
          ],
          dayLoad: legs ? dayLoadOfLegs(whenOn ? riddenLegs7417(legsWithPlace ?? legs, rideRoute) : legsWithPlace ?? legs) : dayLoadOfEffort(effort, false), // #8828: angrebet tæller med
          onLevel: null,
          onQuickEffort: (picked) => {
            // #8419: et nyt tryk på det samme valg fjerner det (også når valget gav holdets plan og derfor ikke lyser).
            if (level === picked && !back) return;
            if (back && (level === picked || (!attackPlace && lostOwn && memory.pick === picked))) {
              putRidersBack([back]);
              if (attackPlace || startAttack) setEffortMemory((all) => ({ ...all, [whenId]: null })); // #7884: knappen slukkes, også når planen var den samme
              return;
            }
            const next = quickPlans.get(picked)?.legs;
            if (!editable || !next) return;
            keepWhen();
            // #8912: som writeTasks: stedet følger med, når det stadig passer i den nye plans rækkefølge.
            // #7884: angriber han hele dagen (Hård i fri rolle), er det dét ene angreb. Et nyt tryk giver stedet igen.
            const withAttack = attackPlace && !oldAttack7884(next) ? planWithRoom7884(next, attackPlace, planRoute) : null;
            if (withAttack) keepLast(withAttack, next);
            keepStart(next);
            const write = (o) => (attackPlace ? setRiderPlan7884(o, id, withAttack ?? next) : setRiderPlan(o, id, next));
            if (row) {
              const draftRow = ownOrders[/** @type {number} */ (activeStage)]?.riders?.find((r) => r.rider_id === id);
              const remembered = rememberEffort({ memory, before: row, draft: draftRow ?? null, after: write({ riders: [row] }).riders[0], shown: level, team: medium, role, route: planRoute, wanted, pick: picked });
              setEffortMemory((all) => ({ ...all, [whenId]: remembered }));
            }
            updateOrder(write);
          },
          followTeam: editable && legs && medium && JSON.stringify(legsWithPlace) !== JSON.stringify(medium) ? () => updateOrder((o) => (places7884 ? setRiderPlan7884 : setRiderPlan)(o, id, medium)) : null,
          onPart: (index, choiceKey) => {
            const part = orderParts[index];
            if (!editable || !part || taskChoiceKey(part.choice) === choiceKey) return;
            const picked = part.options.find((option) => taskChoiceKey(option.choice) === choiceKey && !option.error);
            if (!picked) return;
            const { attackLegs, legs: pickedLegs } = picked;
            keepWhen();
            if (attackLegs) keepLast(attackLegs, pickedLegs);
            keepStart(pickedLegs);
            updateOrder((o) => attackPlace ? setRiderPlan7884(o, id, attackLegs ?? pickedLegs) : setRiderPlan(o, id, pickedLegs));
            trackJerseyHuntSelection(choiceKey, hasConsent("analytics"));
          },
        };
      }

      // Uden etapeplan (tidskørsel, eller planen er slået fra): Easy | Medium | Hard er indsats-trin.
      const ro = orderByRider.get(id) || roleDefaultFor(defaultOrderForStage(orders, stageProfileType), id);
      const roadOn = showOrders && roadOrdersAvailable(stageProfileType);
      const riderState = { effort, try_break: ro.try_break === true, leadout: ro.leadout === true };
      const breakBlocked = roadOn ? blockedReasonKey("try_break", riderState, tacticsRoleValue, { teamHasSprintCaptain }) : null;
      const trainBlocked = roadOn ? (tacticsRoleValue === "sprint_captain" ? "trainSelf" : !teamHasSprintCaptain ? "noSprintCaptain" : blockedReasonKey("leadout", riderState, tacticsRoleValue, { teamHasSprintCaptain })) : null;
      const reasonText = (key) => (key == null ? null : key === "trainSelf" || key === "noSprintCaptain" ? tt(`orders.${key}`) : t(key));
      const editable = !stageLocked && !saving;
      const level = levelOfEffort(effort);
      const canGoNormal = editable && level !== "medium" && steps.includes("normal") && !effortBlockedKey(rider, "normal"); // #8419
      if (canGoNormal) effortToNormal.push(id);
      return {
        ...base,
        again: canGoNormal ? "normal" : null,
        today: [{ key: "effort", effort }],
        level,
        levelEditable: editable,
        levelText: stageLocked ? (effort === DEFAULT_EFFORT ? t("intention.roleDefault") : effortLabel(rider)(effort)) : null,
        parts: null,
        dropped: null,
        noPlanNote: null,
        roleNote: roleplanNote(id),
          roleStage: activeStage,
        steps: { steps, value: effort, labelFor: effortLabel(rider), blocked: effortReason(rider), editable },
        extras: roadOn ? [
          { key: "tryBreak", on: ro.try_break === true, disabled: !editable || !!breakBlocked, reason: reasonText(breakBlocked), toggle: () => updateOrder((o) => toggleTryBreak(o, id)) },
          { key: "sprintTrain", on: ro.leadout === true, disabled: !editable || (ro.leadout !== true && !!trainBlocked), reason: reasonText(trainBlocked), toggle: () => updateOrder((o) => toggleLeadout(o, id)) },
        ] : [],
        dayLoad: dayLoadOfEffort(effort, timeTrial),
        onQuickEffort: null,
        onLevel: (picked) => {
          if (canGoNormal && picked === level) { pickIntention(id, "normal"); return; } // #8419: tryk igen
          const step = effortForLevel(picked, steps);
          if (step && !effortBlockedKey(rider, step)) pickIntention(id, step);
        },
        onPart: () => {},
        followTeam: null,
      };
    });
    const byId = new Map(boardRiders.map((r) => [r.id, r]));
    const helpersAlone5574 = !stageLocked && allHelpersOwnRace5574(boardRiders, new Set(boardRiders.filter((r) => r.ifCaptain?.own).map((r) => r.id)));

    const teamShown = showOrders && roadOrdersAvailable(stageProfileType);
    const captainSurname = surname(captain?.name ?? null);
    // Linjen under holdets valg, den samme på computer og telefon. Et endagsløb har intet klassement (#8355).
    // På bjerg i et løb med udbrudsreglerne siger den også prisen (#6912).
    const mountainNote = (stance) => mountainStanceNote6912({ stance, profileType: stageProfileType, isOneDay, breakawayRules: orders?.breakawayHold6912 === true, leaderName: captainSurname });
    const stanceNote = (stance) => {
      const mountain = mountainNote(stance);
      if (mountain) return tt(mountain.key, mountain.params ?? {});
      if (stance === "neutral") return isOneDay ? tt("team.reactsOneDay") : captainSurname ? tt("team.reacts", { name: captainSurname }) : tt("team.reactsNoLeader");
      const why = teamPlanKey(stance, captain?.name ?? null);
      return /** @type {string} */ (t(why.key, why.params));
    };
    const teamBar = teamShown ? (
      <>
        <b className="font-semibold text-cz-1">{tt("team.label")}</b>
        <span className="text-xs text-cz-3">{tt("team.question")}</span>
        <div role="group" aria-label={t("tacticsOrders.breakawayAria")} className="inline-flex max-w-full flex-wrap overflow-hidden rounded-cz border border-cz-border bg-cz-card">
          {BREAKAWAY_STANCES.map((stance) => (
            <button
              key={stance}
              type="button"
              disabled={stageLocked || saving}
              aria-pressed={order.breakaway_stance === stance}
              onClick={() => updateOrder((o) => setBreakawayStance(o, stance))}
              className={`border-s border-cz-border px-2.5 py-1.5 text-xs transition-colors first:border-s-0 disabled:pointer-events-none disabled:opacity-60 [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${
                order.breakaway_stance === stance ? "bg-cz-accent/10 font-semibold text-cz-accent-t" : "bg-cz-card font-medium text-cz-2 hover:text-cz-1"
              }`}
            >
              {tt(`team.${stance}`)}
            </button>
          ))}
        </div>
        <span className="text-xs text-cz-3">
          {/* #6912: linjerne er længere på bjerg. Alle tre holder pladsen, så tabellen ikke rykker ved et skift. */}
          {BREAKAWAY_STANCES.some(mountainNote) ? (
            <span className="grid">
              {BREAKAWAY_STANCES.map((stance) => (
                <span key={stance} aria-hidden={stance !== order.breakaway_stance} className={`[grid-area:1/1] ${stance === order.breakaway_stance ? "" : "invisible"}`}>
                  {stanceNote(stance)}
                </span>
              ))}
            </span>
          ) : stanceNote(order.breakaway_stance)}
        </span>
      </>
    ) : null;
    const planName = (kind, p) => (p?.target?.name && ["gc", "stage", "sprint"].includes(kind) ? t(`stagePlanReady.${kind}.named`, { name: surname(p.target.name) }) : t(`stagePlanReady.${kind}.name`));
    // #8386: telefonens udgave B (holdets felter, andre etapers ugemte ændringer). Samme valg og handlinger som ovenfor.
    const phone = {
      planValue: selectedTeamPlan ? planName(selectedTeamPlan, readyPlans[selectedTeamPlan]) : tt("phone.planNone"),
      team: teamShown ? {
        label: tt("team.label"), question: tt("team.question"), value: order.breakaway_stance, disabled: stageLocked || saving,
        options: BREAKAWAY_STANCES.map((stance) => ({ value: stance, label: tt(`team.${stance}`), note: stanceNote(stance) })),
        onPick: (stance) => updateOrder((o) => setBreakawayStance(o, stance)),
      } : null,
      unsavedStages: otherUnsavedStages({ activeStage, draftMatrix, initialMatrix, ordersByStage, initialOrdersByStage, includeOrders: showOrders, bulkStages: Object.keys(bulkDrafts) }),
    };
    // #8419: "sæt alle tilbage", Kassér og deres Fortryd (ejer 28/12, tegning 1e).
    const note = undoNote && status === "idle" && (undoNote.action === "discard" || undoNote.stage === activeStage) && undoNote.matrix === draftMatrix && undoNote.orders === ownOrders && undoNote.base === initialOrdersByStage ? undoNote : null;
    // Får nogen deres egne ordrer tilbage, må ordet ikke love holdets plan til alle.
    const backKind = !stagePlanOn ? "normal" : effortBack.some((b) => b.back === "own") ? "mixed" : activePlan ? "team" : "role";
    const undoShared = { undoLabel: tt("undo.undo"), disabled: saving, onUndo: undoLast };
    const resetNote = note?.action === "reset" ? note : null;
    const withKept = (text, key) => (resetNote?.kept ? `${text}, ${tt(`undo.${key}`, { count: resetNote.kept })}` : text);
    const resetUndo = stageLocked ? null : {
      ...undoShared, moves: undoMoves.reset,
      action: effortBack.length + effortToNormal.length ? tt(`undo.all.${backKind}`) : null,
      actionShort: effortBack.length + effortToNormal.length ? tt(`undo.allShort.${backKind}`) : null,
      done: resetNote ? withKept(tt(`undo.done.${resetNote.kind}`, { count: resetNote.count }), "kept") : null,
      doneShort: resetNote ? withKept(tt("undo.doneShort", { count: resetNote.count }), "keptShort") : null,
      onAction: () => resetEfforts({ back: effortBack, normal: effortToNormal, kind: backKind, kept: effortKept }),
    };
    const discardNote = note?.action === "discard" ? note : null;
    const stagesText = (key, list) => {
      const stages = joinStages(list, t("intention.listAnd"));
      return tt(stages === null ? `undo.${key}Many` : `undo.${key}`, { count: list.length, stages });
    };
    const discardedText = !discardNote || isOneDay ? tt("undo.discardedOneDay") : stagesText("discarded", discardNote.stages);
    const unsavedStages = [...new Set([...manualDraftStages, ...Object.keys(bulkDrafts).map(Number)])].sort((a, b) => a - b);
    const discardUndo = stageLocked ? null : {
      ...undoShared, moves: undoMoves.discard,
      action: dirty && discardStages.length && status !== "conflict" ? tt("undo.discardTactics") : null,
      actionShort: tt("undo.discard"),
      scope: isOneDay || !discardStages.length ? null : stagesText("scope", discardStages),
      done: discardNote ? discardedText : null,
      doneShort: discardNote ? discardedText : null,
    };
    const badge = saveBadge({ status: /** @type {import("../tactics/tacticsPanelModel.ts").TacticsSaveStatus} */ (status), dirty });
    // Hvad de kører, hvis intet mere gemmes: det viste, det sidst gemte, eller (uden gemt taktik på etapen) efter deres rolle.
    const sn = /** @type {number} */ (activeStage);
    const stageUnsaved = manualDraftStages.has(sn) || bulkDrafts[sn] !== undefined;
    const footerLine = !stageUnsaved ? "notSavedLine" : savedStageNumbers.has(sn) ? "lastSavedLine" : "byRoleLine";
    const statusLine = (
      <div className="space-y-0.5">
        {status === "error" && errorKey && (
          <p className="m-0 text-xs text-cz-danger">{reloadFailed ? t("racePage.tactics.loadError") : saveErrorText()}</p>
        )}
        {(status === "partial" || status === "conflict") && saveOutcome && (
          <TacticsSaveStatus t={t} parts={saveOutcome.parts} conflict={status === "conflict"} busy={saving} onLoadNew={loadNewAfterConflict} onKeepMine={keepMine}
            reason={saveReason} choicesKept={choicesKept} />
        )}
        {status === "idle" && reloadFailed && <p className="m-0 text-xs text-cz-danger">{t("racePage.tactics.loadError")}</p>}
        {status !== "error" && status !== "partial" && status !== "conflict" && <p className="m-0 text-xs text-cz-2">{tt(`footer.${footerLine}`)}</p>}
      </div>
    );
    const costWords = ["easy", "medium", "hard", "veryHard"];
    const costClass = { easy: "text-cz-success", medium: "text-cz-1", hard: "text-cz-warning", veryHard: "text-cz-danger" };
    const legend = (
      <>
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            {tt("legend.cost")}{" "}
            {costWords.map((w, i) => (
              <span key={w}>{i > 0 && " · "}<span className={`font-semibold ${costClass[w]}`}>{t(`stagePlanReady.price.${w}`)}</span></span>
            ))}
          </span>
          <span>
            {tt("legend.dayLoad")}{" "}
            {["easy", "light", "normal", "hard", "veryHard"].map((w, i) => (
              <span key={w}>{i > 0 && " · "}<span className={w === "veryHard" ? "text-cz-danger" : w === "hard" ? "text-cz-warning" : "text-cz-2"}>{tt(`dayLoad.${w}`)}</span></span>
            ))}
          </span>
        </p>
        <p className="m-0 @max-[58.5rem]/tactics:hidden">{tt("legend.sort")}</p>{/* #8386: telefonen har ingen kolonner */}
      </>
    );
    const ordersToggle = (
      <div role="group" aria-label={tt("panel.ordersView")} className="inline-flex overflow-hidden rounded-cz border border-cz-border bg-cz-card">
        {[false, true].map((all) => (
          <button
            key={String(all)}
            type="button"
            aria-pressed={allOrders === all}
            onClick={() => setAllOrders(all)}
            className={`border-s border-cz-border px-2.5 py-1.5 text-xs first:border-s-0 [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${allOrders === all ? "bg-cz-accent/10 font-semibold text-cz-accent-t" : "font-medium text-cz-2 hover:text-cz-1"}`}
          >
            {tt(all ? "panel.allOrders" : "panel.simple")}
          </button>
        ))}
      </div>
    );
    return (
      <I18nReadyGate ns="tactics" fallback={<Section><SectionHeader title={t("racePage.tactics.title")} /><SkeletonLines lines={6} /></Section>}>
      <Suspense fallback={<Section><SectionHeader title={t("racePage.tactics.title")} /><SkeletonLines lines={6} /></Section>}>
      <HostSave save={save} saving={saving} />
      <TacticsPanel
        route={routeCard}
        teamPlan={ready7864 && stagePlanOn ? {
          title: tt("panel.todaysPlan"),
          meta: tt("panel.planMeta"),
          body: (
            <>
              <TeamPlanCards
                groupLabel={tt("panel.todaysPlan")}
                plans={/** @type {typeof readyPlans} */ (Object.fromEntries(TEAM_PLAN_KINDS.map((kind) => [kind, lockedRoleConflict(readyPlans[kind]) ? null : readyPlans[kind]])))}
                active={selectedTeamPlan}
                disabled={saving || stageLocked}
                name={planName}
                description={(kind) => tt(`plan.${kind}`)}
                unavailable={(kind) => { const rider = lockedRoleConflict(readyPlans[kind]) ?? lockedPlanPick(kind); return rider ? tt("plan.lockedConflict", { name: rider.name ?? "" }) : null; }}
                riderPick={(kind) => {
                  const options = planRiderOptions(kind);
                  if (!options.length) return null;
                  const word = kind === "gc" ? "Captain" : "Sprinter", oneDay = isOneDay ? "OneDay" : "";
                  return {
                    text: tt(`plan.need${word}`),
                    action: tt(`plan.pick${word}`),
                    title: tt(`plan.${kind}PickTitle${oneDay}`, { number: activeStage }),
                    note: [
                      tt(`plan.${kind}PickNote${oneDay}`, { number: activeStage }),
                      options.some((o) => teamPlanDropsSprinter(o.plan)) && tt(`plan.gcPickSprinter${oneDay}`, { number: activeStage }),
                    ].filter(Boolean).join(" "),
                    columns: { rider: tt("col.rider"), role: tt("col.role"), routeMatch: tt("col.routeMatch") },
                    riders: options.map(({ rider }) => ({ id: rider.rider_id, name: rider.name ?? "—", role: t(`tacticsOrders.roleLabel.${roleKey(rider.role)}`), routeMatch: rider.routeMatch })),
                    onPick: (id) => { const picked = options.find((o) => o.rider.rider_id === id); if (picked) applyReadyPlan(picked.plan, id); },
                  };
                }}
                onApply={applyReadyPlan}
              />
              {multiStageShown && (
                <div data-testid="team-plan-multi-stage" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-cz-2">{multiStageRow}</div>
              )}
            </>
          ),
        } : null}
        title={isOneDay ? tt("panel.ordersForRaceDay") : tt("panel.ordersFor", { number: activeStage })}
        actions={(
          <>
            {ordersToggle}
            <Link to="/help?section=raceSelection" className="inline-flex h-8 items-center rounded-cz border border-cz-border bg-cz-card px-3 text-xs font-semibold text-cz-1 hover:bg-cz-subtle [@media(max-width:640px),(pointer:coarse)]:h-11">
              {tt("panel.howItWorks")}
            </Link>
          </>
        )}
        note={stageLocked ? toolbarNote : null}
        team={teamBar}
        teamNote={showOrders && !roadOrdersAvailable(stageProfileType)
          ? <p data-testid="time-trial-no-road-orders" className="m-0 mb-2 text-xs text-cz-2">{t("tacticsOrders.timeTrialNoRoadOrders")}</p>
          : null}
        warning={helpersAlone5574 ? tt("ifCaptain5574.allAlone") : null}
        board={(
          <TacticsBoardV6c
            riders={boardRiders.map(({ onLevel: _l, onQuickEffort: _q, onPart: _p, onWhen: _w, onAttack: _a, onIfCaptain: _i, followTeam, extras, ...rest }) => ({ ...rest, canFollowTeam: !!followTeam, extras: extras.map(({ toggle: _t, ...x }) => x) }))}
            partLabels={whenOn ? [] : sharedParts.map((p) => p.label)}
            allOrders={allOrders}
            followsRole={stagePlanOn && !activePlan}
            reset={resetUndo}
            question={movedQuestion}
            summary={stagePlanOn && activeStage != null ? { stage: activeStage, assistant: assistantCount } : null}
            taskLabel={(task) => t(`stagePlan.task.${task}`)}
            choiceLabel={(choice) => choice.hunt ? t(`stagePlan.huntChoice.${choice.hunt}`) : t(`stagePlan.task.${choice.task}`)}
            choiceReason={(error) => error === "stage_plan_invalid_leg" ? tt("orders.quickInvalidPlan")
              : !whenOn ? t(`intention.errors.${error}`, { defaultValue: tt("orders.quickInvalidPlan") }) // Slukket (#7417): som før.
              : error === "stage_plan_task_not_for_role" ? tt("orders.notForRole")
              : error === "stage_plan_train_after_breakaway" ? tt("orders.trainAfterBreak")
                : error === "stage_plan_breakaway_not_first" ? tt("orders.breakNotFirst")
                : error === "stage_plan_too_many_legs" ? tt("orders.tooManyTasks")
                : error === "stage_plan_terminal_not_last" ? tt("orders.nothingAfter")
                : error === NO_ROOM ? tt("when7417.noRoom")
                : error === NOT_IN_FINALE ? tt("when7417.notInFinale")
                  : t(`intention.errors.${error}`, { defaultValue: tt("orders.quickInvalidPlan") })}
            costLabel={(cost) => t(`stagePlanReady.price.${cost}`)}
            onRole={(id) => { setOpenRoleRiderId(openRoleRiderId === id ? null : id); setOpenRiderId(null); setRoleScopeChoice("rest"); }}
            onLevel={(id, level) => byId.get(id)?.onLevel?.(level)}
            onQuickEffort={(id, pick) => byId.get(id)?.onQuickEffort?.(pick)}
            normalEffortLabel={t("intention.step.normal")}
            onPart={(id, index, choiceKey) => byId.get(id)?.onPart(index, choiceKey)}
            onWhen={(id, index, key) => byId.get(id)?.onWhen?.(index, key)} // #7417
            onStep={(id, step) => pickIntention(id, step)}
            onExtra={(id, key) => byId.get(id)?.extras.find((x) => x.key === key)?.toggle()}
            onLock={(id) => updateOrder((o) => ({ ...o, riders: (o.riders ?? []).map((r) => (r.rider_id === id ? { ...r, locked: r.locked !== true } : r)) }))}
            onFollowTeam={(id) => byId.get(id)?.followTeam?.()}
            onIfCaptain={(id, own) => byId.get(id)?.onIfCaptain?.(own)} // #5574
            onAttack={(id, key) => byId.get(id)?.onAttack?.(key)} // #8828
          />
        )}
        legend={legend}
        phone={phone}
        reset={resetUndo}
        discard={discardUndo}
        onDiscard={discardTactics}
        footer={{
          locked: stageLocked,
          // #9993: startede etapen, mens fanen var åben, står grunden her. Ellers forsvinder ændringen uden et ord.
          lockedNote: <span>{lockedReason && <span className="block text-cz-danger">{lockedReason}</span>}{t("tacticsOrders.lockedNote")}</span>,
          badge,
          badgeLabels: { saved: t("racePage.tactics.saveStatus.saved"), notSaved: t("racePage.tactics.saveStatus.notSaved") },
          statusLine,
          copyLabel: nextStage == null ? null : whenOn && stagePlanOn ? tt("when7417.copy", { number: nextStage }) : t("intention.copyToStage", { number: nextStage }),
          onCopy: copyToNextStage,
          saveLabel: saving && !discarding
            ? t("intention.saving")
            : status === "partial" ? t("racePage.tactics.saveStatus.saveMissing") : Object.keys(bulkDrafts).length ? t("tacticsOrders.save") : isOneDay
              ? t("intention.saveRaceDay")
              : t("intention.save", { number: activeStage }),
          // #8419: på telefon står de ugemte etaper lige over knappen, så den må ikke kun nævne den viste.
          phoneSaveLabel: (!saving || discarding) && status !== "partial" && unsavedStages.some((n) => n !== activeStage) ? t("tacticsOrders.save") : null,
          saveDisabled: !(dirty || roleQuestionOpen) || saving || status === "conflict",
          onSave: save,
          busy: saving,
        }}
      />
      </Suspense>
      </I18nReadyGate>
    );
  }

  if (layout === "v6c") return renderPanelV6c();

  return (
    <>
      {routeCard}
    <section data-testid="race-tactics-tab" className="bg-cz-card border border-cz-border rounded-cz overflow-hidden">
      <HostSave save={save} saving={saving} />
      <div className="px-4 py-3 border-b border-cz-border flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold text-cz-1 text-sm">{t("racePage.tactics.title")}</h2>
          <p className="text-cz-3 text-xs mt-0.5">{t(isOneDay ? "racePage.tactics.helpRaceDay" : scopeChoice ? "racePage.tactics.helpScoped" : "racePage.tactics.help")}</p>
          {ordersGc && (
            <p data-testid="race-rules-revision" className="text-xs mt-1 text-cz-2">
              <span className="text-cz-3">{t("tacticsOrders.ordersGc.rulesLabel")}:</span>{" "}
              <span className="font-medium text-cz-1">{t("tacticsOrders.ordersGc.rulesName")}</span>
              {" · "}
              <Link to="/help?section=raceSelection" className="text-cz-accent-t hover:underline">
                {t("tacticsOrders.ordersGc.rulesHelp")}
              </Link>
            </p>
          )}
        </div>
        {!stageLocked && lockTime && !isOneDay && (
          <span className="font-data text-2xs text-cz-3 whitespace-nowrap tabular-nums">
            {t("racePage.tactics.stageMeta", { number: activeStage, time: lockTime })}
          </span>
        )}
      </div>

      {/* Etape-vælger: fanens egen toolbar inde i hairline-rammen. Låste etaper
          kan åbnes, men er read-only. Endagsløb har ingen vælger. */}
      <div className="px-4 py-2 border-b border-cz-border bg-cz-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        {!hideStagePicker && <div className="inline-flex rounded-cz border border-cz-border bg-cz-card overflow-x-auto max-w-full self-start">
          {isOneDay ? (
            <span className="px-3 py-1 text-xs font-semibold text-cz-accent-t bg-cz-accent/10 whitespace-nowrap">
              {t("intention.raceDay")}
            </span>
          ) : (
            stageList.map((s) => {
              const sn = s.stage_number;
              const on = sn === activeStage;
              // Next unfinished stage is not necessarily on today's calendar date (#5290).
              const isToday = Boolean(s.scheduled_at) && relativeDayKey(s.scheduled_at, new Date(nowMs)) === "today";
              return (
                <button
                  key={sn}
                  type="button"
                  disabled={saving}
                  aria-pressed={on}
                  // Eksplicit navn: sidens etape-stribe har ALLEREDE knapper der
                  // hedder "Etape 1". To kontroller med samme navn på samme side
                  // er tvetydigt for både skærmlæsere og tests.
                  aria-label={t(isToday ? "intention.stageTodayAria" : "intention.stageAria", { number: sn })}
                  onClick={() => openStage(sn)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs whitespace-nowrap border-s border-cz-border first:border-s-0 transition-colors ${
                    on
                      ? "bg-cz-accent/10 text-cz-accent-t font-semibold"
                      : s.locked
                        ? "text-cz-3 hover:text-cz-2"
                        : "text-cz-2 hover:text-cz-1"
                  }`}
                >
                  {s.locked && <LockIcon size={11} aria-hidden="true" />}
                  {isToday ? t("intention.stageToday", { number: sn }) : t("intention.stage", { number: sn })}
                </button>
              );
            })
          )}
        </div>}
        <p className="text-xs text-cz-2">{toolbarNote}</p>
      </div>

      {/* Holdplanen for den åbne etape: hvem kører der ledes for, hvad gør
          holdet med udbruddet, og hvor mange kører sprint-tog. Vises
          sammen med ordre-kolonnen (regel-revisionen afgør, se ordersVisible). */}
      {ready7864 && stagePlanOn && <TeamPlanChoices7864 t={t} plans={readyPlans} active={selectedTeamPlan} disabled={saving || stageLocked} onApply={applyReadyPlan} />}
      {multiStageShown && (
        <div data-testid="team-plan-multi-stage" className="flex flex-wrap items-center gap-2 border-b border-cz-border px-4 py-3 text-xs text-cz-2">
          {multiStageRow}
        </div>
      )}
      {showOrders && !roadOrdersAvailable(stageProfileType) && (
        <p data-testid="time-trial-no-road-orders" className="px-4 py-3 border-b border-cz-border text-xs text-cz-2">{t("tacticsOrders.timeTrialNoRoadOrders")}</p>
      )}
      {showOrders && roadOrdersAvailable(stageProfileType) && (
      <div className="px-4 py-3 border-b border-cz-border grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <p className={`text-3xs uppercase tracking-wide text-cz-3 ${SENTENCE_CASE}`}>{t("tacticsOrders.planLabel")}</p>
          <p className="text-xs text-cz-1 mt-0.5 leading-snug">{t(plan.key, plan.params)}</p>
        </div>
        <div>
          <p className={`text-3xs uppercase tracking-wide text-cz-3 mb-1 ${SENTENCE_CASE}`}>
            {t(ordersGc ? "tacticsOrders.ordersGc.stanceLabel" : "tacticsOrders.breakawayLabel")}
          </p>
          <div data-testid="breakaway-stance" role="group" aria-label={t("tacticsOrders.breakawayAria")} className={`flex rounded-cz border border-cz-border overflow-hidden ${ordersGc ? "w-full" : "w-fit"}`}>
            {BREAKAWAY_STANCES.map((stance) => (
              <button
                key={stance}
                type="button"
                disabled={stageLocked || saving}
                aria-pressed={order.breakaway_stance === stance}
                onClick={() => updateOrder((o) => setBreakawayStance(o, stance))}
                className={`px-2 py-1 text-3xs font-medium transition-colors disabled:opacity-60 disabled:pointer-events-none
                  ${ordersGc ? "flex-1 leading-tight border-s border-cz-border first:border-s-0" : ""}
                  ${ready7864 ? "inline-flex flex-col items-center justify-center gap-0.5 leading-tight" : ""}
                  ${order.breakaway_stance === stance ? "bg-cz-accent/10 text-cz-accent-t" : "bg-cz-card text-cz-2 hover:text-cz-1"}`}
              >
                {t(breakawayStanceLabelKey(stance, rulesRevision))}
                {/* #7638: holdningens pris for de ryttere, der jager (bag tactics_ready_7864). */}
                {ready7864 && <CostWord t={t} word={stanceCostWord(stance)} testId="stance-cost" />}
              </button>
            ))}
          </div>
          {ordersGc && (
            <p className="text-2xs text-cz-3 mt-1 leading-snug">{t("tacticsOrders.ordersGc.gcNote")}</p>
          )}
        </div>
        <div>
          <p className={`text-3xs uppercase tracking-wide text-cz-3 ${SENTENCE_CASE}`}>{t("tacticsOrders.leadout")}</p>
          <p className="text-xs text-cz-1 mt-0.5 leading-snug">
            {teamHasSprintCaptain
              ? t("racePage.tactics.sprintTrainRiders", { count: leadoutCount, name: sprintCaptain?.name || "—" })
              : t("racePage.tactics.sprintTrainNone")}
          </p>
        </div>
        {ordersGc && (
          <p data-testid="orders-gc-break-note" className="sm:col-span-3 text-2xs text-cz-3 leading-snug">
            {t("tacticsOrders.ordersGc.breakNote")}
          </p>
        )}
      </div>
      )}

      {/* #7003: etapeplanen erstatter intentions- og ordre-kolonnerne, naar den er slaaet til. */}
      {stagePlanBoard}
      {/* Desktop: tabel. Under sm: stablede kort (samme indhold, ingen vandret
          scroll — siden må aldrig overflowe på mobil, #1834). */}
      {!stagePlanOn && (
      <div className="hidden sm:block overflow-x-auto">
        {/* #4992: tabellen er sorterbar paa PRAECIS een kolonne (rute-match for
            den aabne etape). De oevrige headers er bevidst inaktive: rytter/
            rolle/intention/ordrer har ingen iboende orden manageren beder om. */}
        <table data-sortable className="w-full text-sm">
          <thead>
            <tr className="border-b border-cz-border">
              <th className={`px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3 ${SENTENCE_CASE}`}>{t("intention.colRider")}</th>
              <th className={`px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3 ${SENTENCE_CASE}`}>{t("intention.colRole")}</th>
              <SortableTh
                sortKey="routeMatch"
                sort={routeSortDir ? "routeMatch" : null}
                sortDir={routeSortDir}
                onSort={toggleRouteSort}
                title={t("racePage.tactics.sortRouteMatch")}
                className={`px-4 py-2 text-left font-medium text-xs uppercase tracking-wide whitespace-nowrap ${SENTENCE_CASE}`}
              >
                {routeMatchColumn}
              </SortableTh>
              <th className={`px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3 ${SENTENCE_CASE}`}>{intentionColumn}</th>
              {showOrders && <th className={`px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3 ${SENTENCE_CASE}`}>{ordersColumn}</th>}
            </tr>
          </thead>
          <tbody>
            {visibleRiders.map((rider) => {
              const editable = !rider.abandoned && !stageLocked;
              const openIntention = openRiderId === rider.rider_id && editable;
              const openRole = openRoleRiderId === rider.rider_id && editable;
              const expanded = openIntention || openRole;
              return [
                <tr key={rider.rider_id} className={`border-b border-cz-border ${expanded ? "" : "last:border-0"}`}>
                  <td className="px-4 py-2.5 align-top text-cz-1 font-medium">{rider.name || "—"}</td>
                  <td className="px-4 py-2.5 align-top">{renderRoleCell(rider)}</td>
                  <td className="px-4 py-2.5 align-top">{renderRouteMatchCell(rider)}</td>
                  <td className="px-4 py-2.5 align-top">{renderIntentionCell(rider)}</td>
                  {showOrders && <td className="px-4 py-2.5 align-top">{renderOrdersCell(rider)}</td>}
                </tr>,
                expanded ? (
                  <tr key={`${rider.rider_id}-picker`} className="border-b border-cz-border last:border-0 bg-cz-subtle">
                    <td colSpan={showOrders ? 5 : 4} className="px-4 pb-3.5 pt-0">
                      {openRole ? (
                        <RolePicker
                          t={t}
                          riderName={rider.name}
                          key={`${activeStage}:${rider.rider_id}`}
                          {...rolePickerScope}
                          {...captainQuestionFor(rider)} onAsking={setRoleQuestionOpen}
                          value={roleFor(rider)}
                          disabled={saving}
                          onPick={(role, scope) => pickRole(rider.rider_id, role, scope)}
                        />
                      ) : (
                        <IntentionPicker
                          t={t}
                          riderName={rider.name}
                          role={roleFor(rider)}
                          scopeLabel={scopeLabel}
                          steps={steps}
                          timeTrial={isIndividualTimeTrialProfile(stageProfileType)}
                          showCost={ready7864}
                          value={effortFor(rider)}
                          disabled={saving}
                          onPick={(step) => pickIntention(rider.rider_id, step)}
                          blockedFor={(step) => effortBlockedKey(rider, step)}
                        />
                      )}
                    </td>
                  </tr>
                ) : null,
              ];
            })}
          </tbody>
        </table>
      </div>
      )}

      {!stagePlanOn && (
      <ul className="sm:hidden divide-y divide-cz-border">
        {visibleRiders.map((rider) => {
          const editable = !rider.abandoned && !stageLocked;
          const openIntention = openRiderId === rider.rider_id && editable;
          const openRole = openRoleRiderId === rider.rider_id && editable;
          return (
            <li key={rider.rider_id} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-cz-1 font-medium text-sm min-w-0 truncate">{rider.name || "—"}</span>
                {/* Kun tallet paa mobil — ingen bar, ingen vandret scroll. Det
                    korte ord raekker: etapen staar allerede i vaelgeren og i
                    profil-raekken lige ovenfor. */}
                <span className="flex items-baseline gap-1.5 whitespace-nowrap shrink-0">
                  <span className={`text-3xs uppercase tracking-wider text-cz-3 ${SENTENCE_CASE}`}>{t("selection.routeMatch")}</span>
                  {renderRouteMatchCell(rider, { numberOnly: true })}
                </span>
              </div>
              <div className="mt-0.5">{renderRoleCell(rider, { mobile: true })}</div>
              {renderTimeLimitMark(rider) && <div className="mt-1.5">{renderTimeLimitMark(rider)}</div>}
              <div className="mt-2">{renderIntentionCell(rider, { mobile: true })}</div>
              {showOrders && <div className="mt-2">{renderOrdersCell(rider)}</div>}
              {openRole && (
                <div className="mt-2.5">
                  <RolePicker
                    t={t}
                    riderName={rider.name}
                    key={`${activeStage}:${rider.rider_id}`}
                    {...rolePickerScope}
                    {...captainQuestionFor(rider)} onAsking={setRoleQuestionOpen}
                    value={roleFor(rider)}
                    disabled={saving}
                    onPick={(role, scope) => pickRole(rider.rider_id, role, scope)}
                  />
                </div>
              )}
              {openIntention && (
                <div className="mt-2.5">
                  <IntentionPicker
                    t={t}
                    riderName={rider.name}
                    role={roleFor(rider)}
                    scopeLabel={scopeLabel}
                    steps={steps}
                    timeTrial={isIndividualTimeTrialProfile(stageProfileType)}
                    showCost={ready7864}
                    value={effortFor(rider)}
                    disabled={saving}
                    onPick={(step) => pickIntention(rider.rider_id, step)}
                    blockedFor={(step) => effortBlockedKey(rider, step)}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      )}

      {stageLocked ? (
        <p className="px-4 py-3 border-t border-cz-border text-3xs text-cz-3 flex items-center gap-1.5">
          <LockIcon size={12} aria-hidden="true" /> <span>{lockedReason && <span className="block text-cz-danger">{lockedReason}</span>}{t("tacticsOrders.lockedNote")}</span>
        </p>
      ) : (
        <div className="px-4 py-3 border-t border-cz-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            {!(ready7864 && stagePlanOn) && <p className="text-xs text-cz-3 tabular-nums">
              {untouchedLine ? `${footerLine} · ${untouchedLine}` : footerLine}
            </p>}
            {status === "error" && errorKey && (
              <p className="text-xs text-cz-danger">
                {reloadFailed ? t("racePage.tactics.loadError") : saveErrorText()}
              </p>
            )}
            {(status === "partial" || status === "conflict") && saveOutcome && (
              <TacticsSaveStatus t={t} parts={saveOutcome.parts} conflict={status === "conflict"} busy={saving} onLoadNew={loadNewAfterConflict} onKeepMine={keepMine}
                reason={saveReason} choicesKept={choicesKept} />
            )}
            {status === "idle" && reloadFailed && <p className="text-xs text-cz-danger">{t("racePage.tactics.loadError")}</p>}
            {status === "saved" && <p className="text-xs text-cz-success">{t("intention.saved")}</p>}
            {status === "idle" && dirty && <p className="text-xs text-cz-2">{t("intention.unsaved")}</p>}
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            {nextStage != null && (
              <Button variant="secondary" size="sm" disabled={saving} onClick={copyToNextStage}>
                {t("intention.copyToStage", { number: nextStage })}
              </Button>
            )}
            <Button variant="primary" size="sm" disabled={!(dirty || roleQuestionOpen) || saving || status === "conflict"} onClick={save}>
              {saving
                ? t("intention.saving")
                : status === "partial" ? t("racePage.tactics.saveStatus.saveMissing") : Object.keys(bulkDrafts).length ? t("tacticsOrders.save") : isOneDay
                  ? t("intention.saveRaceDay")
                  : t("intention.save", { number: activeStage })}
            </Button>
          </div>
        </div>
      )}
    </section>
    </>
  );
}
