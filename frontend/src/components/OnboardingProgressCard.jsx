import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { startTour, TOUR_PAGE_BY_STEP } from "../lib/onboardingTour.js";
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

/**
 * Kilderne til de fire trin, hentet EEN gang for hele dashboardet (#8939).
 *
 * DashboardPage kalder hooken foer siden vises, fordi kortets synlighed afhaenger
 * af de samme trin som kortet viser; kortet faar resultatet som prop og henter
 * intet selv. `enabled` er kun sand, mens kortet er relevant for holdet
 * (firstDayVisibility.candidate), saa etablerede hold ikke betaler for de to GETs.
 *
 * - Junior team: GET /api/youth-squads (#5519). null = ukendt (kontakten slukket
 *   med 409, eller fejl); saa staar trinnet aabent.
 * - Traening: GET /api/training/me, kun de felter trinnet og eet-klik-knappen laeser.
 *   null = ukendt; saa staar trinnet aabent, og knappen bliver et link.
 * `settled` = begge svar er kommet (eller fejlet).
 */
export function useFirstDayProgress({ progress, enabled }) {
  const [junior, setJunior] = useState(() => ({ settled: false, count: /** @type {number | null} */ (null) }));
  const [training, setTraining] = useState(() => ({ settled: false, snapshot: /** @type {any} */ (null) }));
  const [planChosenLocally, setPlanChosenLocally] = useState(false);

  useEffect(() => {
    if (!enabled || !API) return undefined;
    let cancelled = false;
    void (async () => {
      /** @type {Record<string, string> | null} */
      let headers = null;
      try { headers = await authHeaders({ json: false }); } catch { headers = null; }
      if (cancelled) return;
      if (!headers) {
        setJunior({ settled: true, count: null });
        setTraining({ settled: true, snapshot: null });
        return;
      }
      const read = async (path, source) => {
        try { return await apiFetch(`${API}${path}`, { headers }, { source }); } catch { return null; }
      };
      const [youthRes, trainingRes] = await Promise.all([
        read("/api/youth-squads", "youth-squads"),
        read("/api/training/me", "training-me"),
      ]);
      if (cancelled) return;
      setJunior({ settled: true, count: youthRes?.ok ? juniorCountFromPayload(youthRes.data) : null });
      const data = /** @type {any} */ (trainingRes?.ok ? trainingRes.data : null);
      setTraining({
        settled: true,
        snapshot: data && typeof data === "object"
          ? {
            loading: false,
            plans: data.plans ?? null,
            weekPlan: data.weekPlan ?? null,
            riderWeekPlans: data.riderWeekPlans ?? null,
            dailyTrainingEnabled: data.enabled === true,
            smartDefaultFocus: data.smartDefaultFocus ?? {},
          }
          : null,
      });
    })();
    return () => { cancelled = true; };
  }, [enabled]);

  const snapshot = training.snapshot;
  const state = buildFirstDaySteps({
    serverSteps: progress?.steps,
    juniorCount: junior.count,
    trainingPlanChosen: planChosenLocally || hasChosenTrainingPlan(snapshot),
  });
  const recommendedCount = Object.keys(snapshot?.smartDefaultFocus || {}).length;

  // Den anbefalede plan i eet klik: samme server-side smart-mode som assistentens
  // "Accept" paa traeningssiden (POST /api/training/bulk med session "smart", som
  // springer ryttere med en egen plan over). Samme kontrakt som useTraining.setPlanBulk:
  // { ok, applied }, hvor ok=false ogsaa daekker ryttere serveren sprang over.
  const applyRecommendedPlan = useCallback(async () => {
    const recommendedRiderIds = Object.keys(snapshot?.smartDefaultFocus || {});
    if (!API || recommendedRiderIds.length === 0) return { ok: false, applied: 0 };
    try {
      const headers = await authHeaders();
      if (!headers) return { ok: false, applied: 0 };
      const res = await apiFetch(`${API}/api/training/bulk`, {
        method: "POST",
        headers,
        body: JSON.stringify({ riderIds: recommendedRiderIds, dayType: "training", session: "smart" }),
      });
      if (!res.ok) return { ok: false, applied: 0 };
      const data = /** @type {any} */ (res.data || {});
      const applied = Number(data.applied) || 0;
      const skipped = [...(data.skipped?.notOwned ?? []), ...(data.skipped?.noSlots ?? [])];
      if (applied > 0) logEvent("training_focus_set_bulk", { dayType: "training", session: "smart", applied });
      return { ok: skipped.length === 0, applied };
    } catch {
      return { ok: false, applied: 0 };
    }
  }, [snapshot]);
  const markTrainingPlanChosen = useCallback(() => setPlanChosenLocally(true), []);

  return {
    settled: !API || (junior.settled && training.settled),
    state,
    juniorCount: junior.count,
    oneClickPlan: snapshot?.dailyTrainingEnabled === true && recommendedCount > 0,
    applyRecommendedPlan,
    markTrainingPlanChosen,
  };
}

// primary=false: dashboardets guld ejes allerede af et hoejere prioriteret kort
// (computeDashboardGoldCta, DASHBOARD_RULES: et nyt modul maa ikke tage guldet).
// firstDay: resultatet af useFirstDayProgress (DashboardPage ejer det, saa kortet og
// dets synlighed altid regner paa de samme fire trin).
export default function OnboardingProgressCard({ progress, firstDay, onDismiss, primary = true }) {
  const navigate = useNavigate();
  const { t } = useTranslation("dashboard");
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState(false);

  if (!progress || !firstDay) return null;

  const { juniorCount, oneClickPlan } = firstDay;
  const { steps, completed, total, nextKey } = firstDay.state;
  const tourPage = nextKey ? TOUR_PAGE_BY_STEP[nextKey] : null;
  const tourTarget = nextKey ? STEP_TARGETS[nextKey] : null;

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
      const result = await firstDay.applyRecommendedPlan();
      // Delvist gemt (fx en rytter skiftede hold i en anden fane) er stadig en
      // valgt plan; kun et svar uden en eneste gemt rytter er en fejl.
      if (!result.ok && !(result.applied > 0)) {
        setPlanError(true);
        return;
      }
      firstDay.markTrainingPlanChosen();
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
