import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { startTour, TOUR_PAGE_BY_STEP } from "../lib/onboardingTour.js";
import { useTraining } from "../lib/useTraining.js";
import { logEvent } from "../lib/logEvent.js";
import { authHeaders } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts";
import { buttonClass } from "./ui/buttonStyles.js";
import { XIcon, Button } from "./ui/index.js";
import {
  buildFirstDaySteps,
  hasChosenTrainingPlan,
  juniorCountFromPayload,
  youthRidersMissing,
} from "./firstDaySteps.ts";

const API = import.meta.env.VITE_API_URL;

// #8939 (ejervalg A 15/12, Refs #8084): kortet er "Your first day" med fire trin i
// fast raekkefoelge. Trin-reglerne bor i firstDaySteps.ts; her bor kun visningen.
//
// #2288/#3681: STEP_TARGETS er ruten pr. trin. Vagten i
// backend/lib/handheldCopyGuards.test.js pinner tabellen mod ruterne i
// frontend/tests/e2e/onboarding-tour-coverage.spec.js. first_squad_selected peger
// paa Planlaegnings-hubben, hvor tourens anker [data-tour='races-column'] bor.
const STEP_TARGETS = {
  youth_signed: "/academy",
  training_plan_chosen: "/training",
  first_squad_selected: "/planning",
  board_plan_set: "/board",
};

// Hent antallet paa Junior team (#5519-endpointet). null = ukendt (indlaeser,
// kontakten slukket med 409, eller fejl); saa staar trinnet aabent.
function useJuniorCount() {
  const [count, setCount] = useState(/** @type {number | null} */ (null));
  useEffect(() => {
    if (!API) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const headers = await authHeaders({ json: false });
        if (!headers || cancelled) return;
        const res = await apiFetch(`${API}/api/youth-squads`, { headers }, { source: "youth-squads" });
        if (!cancelled) setCount(res.ok ? juniorCountFromPayload(res.data) : null);
      } catch {
        if (!cancelled) setCount(null);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  return count;
}

// primary=false: dashboardets guld ejes allerede af et hoejere prioriteret kort
// (computeDashboardGoldCta, DASHBOARD_RULES: et nyt modul maa ikke tage guldet).
export default function OnboardingProgressCard({ progress, onDismiss, primary = true }) {
  const navigate = useNavigate();
  const { t } = useTranslation("dashboard");
  // useTraining() kaldes ubetinget (Rules of Hooks). Kortet monteres kun mens
  // onboarding er aaben (DashboardPage gater paa onboardingIncomplete), saa prisen er
  // een ekstra GET for netop de nye managers.
  const training = useTraining();
  const juniorCount = useJuniorCount();
  const [planBusy, setPlanBusy] = useState(false);
  const [planChosenLocally, setPlanChosenLocally] = useState(false);
  const [planError, setPlanError] = useState(false);

  if (!progress) return null;

  const trainingPlanChosen = planChosenLocally || hasChosenTrainingPlan(training);
  const { steps, completed, total, nextKey } = buildFirstDaySteps({
    serverSteps: progress.steps,
    juniorCount,
    trainingPlanChosen,
  });
  const tourPage = nextKey ? TOUR_PAGE_BY_STEP[nextKey] : null;
  const tourTarget = nextKey ? STEP_TARGETS[nextKey] : null;
  // Den anbefalede plan i eet klik: samme server-side smart-mode som assistentens
  // "Accept" paa traeningssiden (springer ryttere med en egen plan over). Kun naar
  // daglig traening er taendt og assistenten har et forslag; ellers et link.
  const recommendedRiderIds = Object.keys(training.smartDefaultFocus || {});
  const oneClickPlan = training.enabled && !training.loading && recommendedRiderIds.length > 0;

  function handleStartTour() {
    if (!tourPage || !tourTarget) return;
    startTour(tourPage);
    navigate(tourTarget);
  }

  async function handleUseRecommendedPlan() {
    if (planBusy) return;
    setPlanBusy(true);
    setPlanError(false);
    try {
      const result = await training.setPlanBulk(recommendedRiderIds, "training", "smart");
      // Delvist gemt (fx en rytter skiftede hold i en anden fane) er stadig en
      // valgt plan; kun et svar uden en eneste gemt rytter er en fejl.
      if (!result.ok && !(result.applied > 0)) {
        setPlanError(true);
        return;
      }
      setPlanChosenLocally(true);
      logEvent("onboarding_step2_one_click", { ridersPlanned: result.applied ?? 0 });
    } catch {
      setPlanError(true);
    } finally {
      setPlanBusy(false);
    }
  }

  function stepAction(step) {
    const target = STEP_TARGETS[step.key];
    if (step.key === "youth_signed" && !step.done) {
      // Kortets eneste gold primary (ejer 15/12), naar dashboardet ikke allerede
      // har givet guldet til et andet kort. Ukendt antal juniorer (indlaeser,
      // fejl, 409): intet tal, kun linket til akademiet.
      return (
        <Link to={target} className={buttonClass({ variant: primary ? "primary" : "secondary", size: "sm" })}>
          {juniorCount == null
            ? t("onboardingProgress.ctasDone.youth_signed")
            : t("onboardingProgress.ctas.youth_signed", { count: youthRidersMissing(juniorCount) })}
        </Link>
      );
    }
    if (step.key === "training_plan_chosen" && !step.done && oneClickPlan) {
      return (
        <Button type="button" variant="secondary" size="sm" loading={planBusy} onClick={handleUseRecommendedPlan}>
          {t("onboardingProgress.ctas.training_plan_chosen")}
        </Button>
      );
    }
    let labelKey = `onboardingProgress.ctas.${step.key}`;
    if (step.done) labelKey = `onboardingProgress.ctasDone.${step.key}`;
    else if (step.key === "training_plan_chosen") labelKey = "onboardingProgress.ctas.training_plan_chosen_link";
    else if (step.key === "board_plan_set" && step.autoSet) labelKey = "onboardingProgress.ctasDone.board_plan_set";
    return (
      <Link to={target} className={buttonClass({ variant: "secondary", size: "sm" })}>
        {t(labelKey)}
      </Link>
    );
  }

  function stepHint(step) {
    if (step.done) return null;
    // #5103: bestyrelsen kan have sat planen efter fristen, mens trinnet staar aabent.
    if (step.key === "board_plan_set") return step.autoSet ? t("onboardingProgress.hints.board_plan_set_auto") : null;
    return t(`onboardingProgress.hints.${step.key}`);
  }

  return (
    <div className="mb-4 px-4 py-3 bg-cz-card border border-cz-border rounded-cz">
      <div className="flex items-center justify-between gap-3 mb-1">
        <p className="text-cz-1 text-sm font-semibold">{t("onboardingProgress.title")}</p>
        <div className="flex items-center gap-1">
          <p className="text-cz-3 text-xs font-medium tabular-nums">
            <span className="hidden sm:inline">{t("onboardingProgress.count", { completed, total })}</span>
            <span className="sm:hidden">{t("onboardingProgress.countShort", { completed, total })}</span>
          </p>
          <button
            type="button"
            onClick={onDismiss}
            className="text-cz-3 hover:text-cz-1 p-1 shrink-0 [@media(max-width:640px),(pointer:coarse)]:min-h-11 [@media(max-width:640px),(pointer:coarse)]:min-w-11 inline-flex items-center justify-center"
            aria-label={t("onboardingProgress.dismissAria")}
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <ol>
        {steps.map((step, index) => {
          const hint = stepHint(step);
          return (
            <li
              key={step.key}
              data-first-day-step={step.key}
              className="flex items-center gap-3 py-2.5 border-t border-cz-border"
            >
              <span
                aria-hidden="true"
                className={`h-5 w-5 shrink-0 rounded-full grid place-items-center text-2xs tabular-nums border ${
                  step.done ? "bg-cz-success border-cz-success text-white" : "border-cz-border text-cz-2"
                }`}
              >
                {index + 1}
              </span>
              <div className="flex-1 min-w-0">
                <p className={`text-sm ${step.done ? "text-cz-3 line-through" : "text-cz-1"}`}>
                  {t(`onboardingProgress.steps.${step.key}`)}
                  {step.done && <span className="sr-only"> {t("onboardingProgress.doneSr")}</span>}
                </p>
                {hint && <p className="hidden sm:block text-xs text-cz-3 mt-0.5">{hint}</p>}
                {step.key === "training_plan_chosen" && planError && (
                  <p className="text-xs text-cz-danger mt-0.5">{t("onboardingProgress.planError")}</p>
                )}
              </div>
              <div className="shrink-0">{stepAction(step)}</div>
            </li>
          );
        })}
      </ol>
      {tourPage && (
        <div className="pt-2 border-t border-cz-border">
          <Button type="button" variant="secondary" size="sm" onClick={handleStartTour} className="min-h-11">
            {t("onboardingProgress.tour")}
          </Button>
        </div>
      )}
    </div>
  );
}
