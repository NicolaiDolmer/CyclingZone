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
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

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

// #8419: med den nye planlægningsside som standard fører samme trin til /planning/workbench. Hele rundvisningen
// skal kunne gås igennem dér, også på telefon, og hvert af de tre trin skal pege på noget synligt.
test("tour for first_squad_selected runs on the new planning page when it is the default", async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  const answer = (pattern, body) => page.route(pattern, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)));
  await page.addInitScript((p) => {
    if (sessionStorage.getItem("tour-seeded")) return;
    sessionStorage.setItem("tour-seeded", "1");
    window.localStorage.setItem("cz-onboarding-tour-step", JSON.stringify({ page: p, step: 0 }));
    // Det sværeste udgangspunkt: spilleren stod sidst på Taktik med løbslisten slået fra, så trin 1 og 2 var skjult.
    window.localStorage.setItem("cz-planning-view", JSON.stringify("tactics"));
    window.localStorage.setItem("cz-planning-list", "false");
  }, TOUR_PAGE_BY_STEP.first_squad_selected);

  await page.goto(STEP_ROUTE_AND_FIRST_ANCHOR.first_squad_selected.route);
  await expect(page).toHaveURL(/\/planning\/workbench/);

  const anchors = ["planning-race", "planning-actions", "planning-modes"];
  for (const [i, anchor] of anchors.entries()) {
    const tip = page.getByRole("dialog").filter({ hasText: `${i + 1}/3` });
    await expect(tip).toBeVisible();
    await expect(tip).not.toContainText("tour.");
    await expect(page.locator(`[data-tour="${anchor}"]`).locator("visible=true").first()).toBeInViewport();
    // Boksen må ikke ligge oven på det, den peger på.
    await expect.poll(async () => {
      const t = await tip.boundingBox();
      const a = await page.locator(`[data-tour="${anchor}"]`).locator("visible=true").first().boundingBox();
      return !!t && !!a && (t.y >= a.y + a.height || t.y + t.height <= a.y || t.x >= a.x + a.width || t.x + t.width <= a.x);
    }).toBe(true);
    await tip.getByRole("button", { name: i === 2 ? "Færdig" : /Næste/ }).click();
  }
  await expect(page.getByRole("dialog").filter({ hasText: "/3" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("cz-onboarding-tour-step"))).toBeNull();
});
