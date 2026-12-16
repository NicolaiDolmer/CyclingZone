// #2819 — forward-guard: hvert onboarding-trin i TOUR_PAGE_BY_STEP SKAL lande på en
// side der rent faktisk mounter <OnboardingTour> med et synligt første trin.
//
// Baggrunden: first_training_run og first_squad_selected var mappet til ingenting, så
// dashboardets "Show me how"-knap forsvandt tavst på 2 af 4 trin. Den fejl er usynlig
// i unit-tests (mappet er bare et objekt) og i build/lint — den viser sig først som en
// manglende knap i UI'et. Denne test lukker begge halvdele af hullet:
//   1) et trin uden tour-side (regression til det gamle hul), og
//   2) en tour-side hvis data-tour-anker er forsvundet fra markup'en (så touren ville
//      falde til "target ikke fundet"-fallbacken i stedet for at pege på noget).
//
// Kører i alle projekter, altså også mobile-chromium/mobile-webkit: touren skal virke
// på mobil, hvor over halvdelen af trafikken er.
import { test, expect } from "./e2e-base.js";
import {
  installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, makeBoardStatus,
} from "./fixtures.js";
import { TOUR_PAGE_BY_STEP } from "../../src/lib/onboardingTour.js";

// Trænings-fladen har ingen /api/training/me i standard-fixturen — uden den er
// rosteret tomt og fokus-/progress-ankrene findes ikke.
const TRAINING_ME = {
  enabled: true,
  teamId: TEST_TEAM.id,
  slots: { total: 2, used: 1 },
  todayRun: null,
  plans: { "rider-1": { focus: "sprint", intensity: "normal" } },
  condition: {
    "rider-1": { form: 72, fatigue: 38, risk: 0.02, injured_until: null },
    "rider-2": { form: 64, fatigue: 51, risk: 0.03, injured_until: null },
  },
  progress: {
    "rider-1": { sprint: 0.82, acceleration: 0.41 },
    "rider-2": { climbing: 0.35, punch: 0.22, tempo: 0.18 },
  },
  capped: {},
  trainability: {},
  smartDefaultFocus: { "rider-2": "vo2max" },
  weekPlan: null,
  riderWeekPlans: {},
};

// Trin → (rute, det data-tour-anker touren peger på i sit FØRSTE trin).
// Ruten skal matche STEP_TARGETS i OnboardingProgressCard.jsx.
// #8939: youth_signed har bevidst ingen tour (anchor: null). Trinnet har sin egen
// guld-knap til Akademiet, og kortet viser kun "Show me how" for trin med en tour.
const STEP_ROUTE_AND_FIRST_ANCHOR = {
  youth_signed: { route: "/academy", anchor: null },
  training_plan_chosen: { route: "/training", anchor: "training-focus" },
  // #3102 etape 3: boardet bor på Planlægnings-hubbens Holdudtagelse-fane nu.
  first_squad_selected: { route: "/planning", anchor: "races-column" },
  board_plan_set: { route: "/board", anchor: "board-plans" },
};
const TOURED_STEPS = Object.entries(STEP_ROUTE_AND_FIRST_ANCHOR).filter(([, { anchor }]) => anchor);

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/training/me**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return json(route, TRAINING_ME);
  });
  // Standard-fixturen er baseline-fase, hvor board'et kun viser observations-
  // banneret og data-tour='board-plans' derfor ikke findes. Den eksisterende
  // board-tour peger på den non-baseline flade (samme som board-*.spec.js bruger).
  await page.route("**/api/board/status**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return json(route, makeBoardStatus());
  });
  await login(page);
});

test("every onboarding step maps to a page that mounts a tour", async () => {
  // Rent data-tjek: et trin uden side er præcis den regression #2819 lukkede.
  for (const [step] of TOURED_STEPS) {
    expect(TOUR_PAGE_BY_STEP[step], `step ${step} has no tour page`).toBeTruthy();
  }
  expect(Object.keys(TOUR_PAGE_BY_STEP).sort()).toEqual(
    TOURED_STEPS.map(([step]) => step).sort(),
  );
});

for (const [step, { route, anchor }] of TOURED_STEPS) {
  test(`tour for ${step} renders a real first step on ${route}`, async ({ page, isMobile }, testInfo) => {
    const training = step === "training_plan_chosen";
    const width = isMobile ? 390 : 1440;
    if (training) {
      await page.setViewportSize({ width, height: isMobile ? 844 : 900 });
      await page.clock.setFixedTime(new Date("2026-11-23T12:00:00Z"));
    }
    const tourPage = TOUR_PAGE_BY_STEP[step];
    // Samme localStorage-nøgle/-form som lib/onboardingTour.js' startTour().
    await page.addInitScript((p) => {
      window.localStorage.setItem("cz-onboarding-tour-step", JSON.stringify({ page: p, step: 0 }));
    }, tourPage);

    await page.goto(route);

    const target = page.locator(`[data-tour="${anchor}"]`);
    const tip = page.getByRole("dialog").filter({ hasText: /1\// }).first();
    if (training) {
      const firstControl = page.getByTestId("r5-row-training").first();
      await expect(firstControl).toBeVisible();
      if (process.env.CZ_9338_TOUR_CAPTURE === "1") {
        await firstControl.scrollIntoViewIfNeeded();
        const tour = (await target.count()) ? tip : page.getByRole("button", { name: "Afslut tour", exact: true });
        await expect(tour).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: testInfo.outputPath(width + ".png"), animations: "disabled" });
        console.log("9338 tour " + width + " " + JSON.stringify(await tour.innerText()));
      }
      await expect(target).toHaveCount(1);
      await expect(target).toBeVisible();
      await expect(firstControl.locator("..")).toHaveAttribute("data-tour", anchor);
    } else {
      await expect(target.first()).toBeAttached();
    }
    await expect(tip).toBeVisible();
    await expect(tip).not.toContainText("tour.");
  });
}
