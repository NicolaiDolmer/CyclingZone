import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders } from "./fixtures.js";

// #8939 (ejervalg A 15/12, Refs #8084): dashboardkortet er "Your first day".
// Trin 2 er nu "Vælg en træningsplan": ét klik på "Brug den anbefalede plan"
// sætter assistentens anbefalede fokus for hele truppen (det eksisterende
// bulk-fokus-endpoint, session="smart", som #5241 indførte), men kører IKKE
// dagens træning. Trinnet er klaret, når holdet har en egen plan; en kørt
// træningsdag (serverens first_training_run) tæller ikke.
//
// Denne spec beviser: klik -> kun bulk-smart kaldes (ingen run-today) -> trin 2
// krydses af lokalt -> eventet fyrer; trin 1 er kortets eneste guld-knap og
// siger hvor mange ungdomsryttere der mangler; uden dagligt-træningsflag er
// trin 2 et link til træningssiden.

const ONBOARDING_PROGRESS_OPEN = {
  completed_count: 1,
  total_count: 4,
  dismissed: false,
  established: false,
  steps: [
    { key: "first_bid_placed", done: true },
    // Serverens trænings-signal er sat, men tæller ikke som et valg af plan.
    { key: "first_training_run", done: true },
    { key: "first_squad_selected", done: false },
    { key: "board_plan_set", done: false },
  ],
};

// Minimal /api/training/me — to ryttere uden eksisterende plan, så bulk-smart
// rammer begge (matcher TrainingPage.jsx's "Accept"-sti, ingen ny model).
function trainingMeResponse({ plans = {}, enabled = true } = {}) {
  return {
    enabled,
    teamId: "team-e2e",
    slots: { total: 4, used: 0, remaining: 4 },
    plans,
    todayRun: null,
    condition: {},
    progress: {},
    capped: {},
    trainability: {},
    smartDefaultFocus: { "rider-1": "sprint", "rider-2": "vo2max" },
    weekPlan: null,
    riderWeekPlans: {},
  };
}

const YOUTH_SQUADS = {
  seasonNumber: 6,
  squads: { u23: { riderIds: [] }, junior: { riderIds: ["junior-1", "junior-2"] } },
  caps: { u23: 30, junior: 30 },
};

function preflight(route) {
  const req = route.request();
  if (req.method() === "OPTIONS") {
    route.fulfill({ status: 204, headers: corsHeaders(req) });
    return true;
  }
  return false;
}

async function installOnboardingMocks(page, { plans = {}, enabled = true, progress = ONBOARDING_PROGRESS_OPEN, youth = YOUTH_SQUADS } = {}) {
  await page.route("**/api/me/onboarding-progress", route => preflight(route) || json(route, progress));
  await page.route("**/api/training/me", route => preflight(route) || json(route, trainingMeResponse({ plans, enabled })));
  await page.route("**/api/youth-squads", route => preflight(route) || json(route, youth));
  await page.route("**/api/training/bulk", route => preflight(route) || json(route, {
    ok: true,
    applied: 2,
    appliedRiderIds: ["rider-1", "rider-2"],
    skipped: { notOwned: [], noSlots: [], hasPlan: [] },
    plans: {
      "rider-1": { focus: "sprint", intensity: "normal" },
      "rider-2": { focus: "vo2max", intensity: "normal" },
    },
    slots: { total: 4, used: 2, remaining: 2 },
  }));
}

async function capturePlayerEvents(page) {
  const events = [];
  await page.route("**/rest/v1/player_events**", route => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    if (req.method() === "POST") {
      try {
        const body = JSON.parse(req.postData() || "{}");
        for (const row of Array.isArray(body) ? body : [body]) {
          if (row?.event_name) events.push({ name: row.event_name, data: row.event_data });
        }
      } catch { /* tom/ugyldig body — ignorér */ }
      return json(route, [], 201);
    }
    return json(route, []);
  });
  return events;
}

const card = page => page.locator('[data-dashboard-card="onboardingProgress"]');

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  // Analytics-consent TIL, ellers no-op'er onboarding_step2_one_click (samme
  // opsætning som funnel-events.spec.js).
  await page.addInitScript(() => {
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1,
      necessary: true,
      analytics: true,
      marketing: false,
      email_marketing: false,
      updated_at: "2026-05-13T00:00:00.000Z",
    }));
  });
});

test("eet klik vaelger den anbefalede plan uden at koere traeningen og krydser trin 2 af (#8939)", async ({ page }) => {
  await installOnboardingMocks(page);
  const events = await capturePlayerEvents(page);

  const bulkCalls = [];
  const runTodayCalls = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().includes("/api/training/bulk")) bulkCalls.push(req);
    if (req.method() === "POST" && req.url().includes("/api/training/run-today")) runTodayCalls.push(req);
  });

  await login(page);

  await expect(card(page)).toContainText("Din første dag");
  // Serverens first_training_run=true tæller ikke: 0 af 4 før klikket.
  await expect(card(page)).toContainText("0/4");
  const planButton = card(page).getByRole("button", { name: "Brug den anbefalede plan" });
  await expect(planButton).toBeVisible();

  await planButton.click();

  const trainingRow = card(page).locator('[data-first-day-step="training_plan_chosen"]');
  await expect(trainingRow.locator(".line-through")).toBeVisible();
  await expect(planButton).toHaveCount(0);
  await expect(trainingRow.getByRole("link", { name: "Se træning" })).toHaveAttribute("href", "/training");
  await expect(card(page)).toContainText("1/4");

  expect(bulkCalls).toHaveLength(1);
  expect(runTodayCalls).toHaveLength(0);
  const bulkBody = JSON.parse(bulkCalls[0].postData() || "{}");
  expect(bulkBody.session).toBe("smart");
  expect(new Set(bulkBody.riderIds)).toEqual(new Set(["rider-1", "rider-2"]));

  await expect.poll(() => events.filter(e => e.name === "onboarding_step2_one_click").length).toBe(1);
});

test("trin 1 siger hvor mange ungdomsryttere der mangler, og guldet viger for dashboardets (#8939)", async ({ page }) => {
  await installOnboardingMocks(page);
  await login(page);

  const youthRow = card(page).locator('[data-first-day-step="youth_signed"]');
  const youthCta = youthRow.getByRole("link", { name: "Hent 4 ryttere" });
  await expect(youthCta).toBeVisible();
  await expect(youthCta).toHaveAttribute("href", "/academy");
  // Kortet har hoejst een guld-knap, og den sidder paa ungdomstrinnet.
  await expect(card(page).locator("a.bg-cz-accent, button.bg-cz-accent")).toHaveCount(await youthCta.evaluate(el => (el.classList.contains("bg-cz-accent") ? 1 : 0)));
  // DASHBOARD_RULES: hoejst een guld-knap paa hele dashboardet. Ejer et andet kort
  // guldet (fx Saet din startliste), er ungdomsknappen sekundaer.
  const golds = await page.evaluate(() =>
    [...document.querySelectorAll("a.bg-cz-accent, button.bg-cz-accent")].filter(el => el.offsetParent !== null).length);
  expect(golds).toBeLessThanOrEqual(1);
});

test("et eksisterende plan-valg krydser trin 2 af uden knap (#8939)", async ({ page }) => {
  await installOnboardingMocks(page, { plans: { "rider-1": { focus: "sprint", intensity: "normal" } } });
  await login(page);

  const trainingRow = card(page).locator('[data-first-day-step="training_plan_chosen"]');
  await expect(trainingRow.locator(".line-through")).toBeVisible();
  await expect(card(page).getByRole("button", { name: "Brug den anbefalede plan" })).toHaveCount(0);
});

test("engelsk: kortet hedder Your first day med de samme fire trin (#8939)", async ({ page }) => {
  await installOnboardingMocks(page);
  await login(page);
  await page.evaluate(() => window.__i18n.changeLanguage("en"));

  await expect(card(page)).toContainText("Your first day");
  await expect(card(page).getByRole("link", { name: "Pick 4 riders" })).toBeVisible();
  await expect(card(page).getByRole("button", { name: "Use recommended plan" })).toBeVisible();
  await expect(card(page)).toContainText("Pick riders for your next race");
  await expect(card(page)).toContainText("Board plan");
});

test("uden dagligt-traeningsflag er trin 2 et link til traeningssiden (#8939)", async ({ page }) => {
  await installOnboardingMocks(page, { enabled: false });
  await login(page);

  await expect(card(page).getByRole("button", { name: "Brug den anbefalede plan" })).toHaveCount(0);
  await expect(card(page).getByRole("link", { name: "Vælg en plan" })).toHaveAttribute("href", "/training");
});

// Synligheden foelger kortets fire trin, ikke serverens gamle taelling (inkl. bud).
const completionCard = page => page.locator('[data-dashboard-card="onboardingCompletion"]');

test("aabent ungdomstrin viser kortet, selv om serveren siger 4/4 paa de gamle trin (#8939)", async ({ page }) => {
  await installOnboardingMocks(page, {
    plans: { "rider-1": { focus: "sprint", intensity: "normal" } },
    progress: {
      completed_count: 4,
      total_count: 4,
      dismissed: false,
      established: false,
      steps: [
        { key: "first_bid_placed", done: true },
        { key: "first_training_run", done: true },
        { key: "first_squad_selected", done: true },
        { key: "board_plan_set", done: true },
      ],
    },
  });
  await login(page);

  await expect(card(page)).toContainText("3/4");
  await expect(card(page).locator('[data-first-day-step="youth_signed"]').getByRole("link", { name: "Hent 4 ryttere" })).toBeVisible();
  await expect(completionCard(page)).toHaveCount(0);
});

test("alle fire nye trin klaret skjuler kortet, selv om serveren mangler sine gamle trin (#8939)", async ({ page }) => {
  await installOnboardingMocks(page, {
    plans: { "rider-1": { focus: "sprint", intensity: "normal" } },
    youth: {
      ...YOUTH_SQUADS,
      squads: { u23: { riderIds: [] }, junior: { riderIds: ["j-1", "j-2", "j-3", "j-4", "j-5", "j-6"] } },
    },
    progress: {
      completed_count: 2,
      total_count: 4,
      dismissed: false,
      established: false,
      steps: [
        { key: "first_bid_placed", done: false },
        { key: "first_training_run", done: false },
        { key: "first_squad_selected", done: true },
        { key: "board_plan_set", done: true },
      ],
    },
  });
  await login(page);

  await expect(completionCard(page)).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});
