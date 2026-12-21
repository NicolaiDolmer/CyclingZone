import { test, expect } from "./e2e-base.js";
import {
  installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, evidenceShotPath,
} from "./fixtures.js";

// #3459 V3 - løbsdags-badge på trænings-siden (ejer-godkendt mockup 7/8, bag
// race_day_development_enabled efter #4277/#4375). Flaget er OFF i prod for S3,
// så racingToday-feltet
// mockes direkte her (samme teknik som training-report.spec.js) fordi
// /api/training/me kun leverer feltet når flaget er on server-side; testen
// verificerer derfor den fulde UI-kontrakt uden at afhænge af live flag-state.
//
// TEST_TEAM's roster har kun ÉN egen rytter i seedData (rider-1, Ada Pedersen;
// rider-2 tilhører RIVAL_TEAM) — kontrasten "badge vs. ingen badge" testes derfor
// SAMME rytter i to scenarier: racingToday sat (racer i dag) vs. feltet fraværende
// (samme kontrakt som "flag off" — backend udelader feltet helt, se
// apiTrainingMeRaceDay.routes.test.js), ikke to forskellige ryttere.

const BASE_TRAINING_ME = {
  enabled: true,
  betaTester: true,
  teamId: TEST_TEAM.id,
  slots: { total: null, used: 1, remaining: null },
  focuses: ["vo2max", "threshold", "sprint", "endurance", "technique", "aero"],
  intensities: ["easy", "normal", "hard", "rest"],
  plans: { "rider-1": { focus: "endurance", intensity: "hard" } },
  condition: { "rider-1": { form: 68, fatigue: 35, injured_until: null, risk: 0.02 } },
  progress: { "rider-1": { endurance: 0.4 } },
  todayRun: null,
  weekPlan: null,
  riderWeekPlans: {},
};

async function mockTrainingMe(page, overrides = {}) {
  await page.route("**/api/training/me**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return json(route, { ...BASE_TRAINING_ME, ...overrides });
  });
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  // #3643: denne spec maaler DESKTOP-rosterets indhold. Telefonen har siden
  // 18/9 sin egen visning (tabel med dagens loebsdage, mockup 2), og den er
  // daekket af 3643-training-mobile.spec.js. Viewporten saettes derfor
  // eksplicit, saa alle tre projekter bliver ved med at koere DENNE flade i
  // deres egen motor i stedet for at teste en flade der ikke findes laengere.
  await page.setViewportSize({ width: 1280, height: 900 });
  await installNetworkMocks(page);
});

const rowFor = (page) => page.getByTestId("r5-row").filter({ hasText: "Ada Pedersen" });

test("#3459 R5 renders the racing rider's name and race without writing their plan", async ({ page }, testInfo) => {
  await mockTrainingMe(page, { racingToday: { "rider-1": { race: "Trofeo Ligure" } } });
  const planWrites = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/training/rider-1")) planWrites.push(request.url());
  });
  await login(page);
  await page.goto("/training");

  const row = rowFor(page);
  await expect(row.getByTestId("r5-race-cell")).toHaveText("—");
  await expect(row).not.toContainText("Trofeo Ligure");
  await row.getByRole("button", { name: /Pas og detaljer for Ada Pedersen/ }).click();
  await expect(page.getByTestId("r5-sessions").getByText("Etape: Trofeo Ligure", { exact: true })).toBeVisible();
  const racing = page.getByTestId("r5-overview").getByRole("button", { name: /1.*løb/i });
  await expect(racing).toBeVisible();
  expect(planWrites).toHaveLength(0);

  const isMobile = testInfo.project.name.startsWith("mobile");
  const viewport = isMobile ? "mobile" : "desktop";
  await row.screenshot({ path: evidenceShotPath("pr-screens/3459-race-day-training-" + viewport + ".png") });
});

test("#3459 R5 displays the planned session when racingToday is absent", async ({ page }) => {
  await mockTrainingMe(page);
  await login(page);
  await page.goto("/training");

  const row = rowFor(page);
  await expect(row).toBeVisible();
  await expect(row.getByTestId("r5-race-cell")).toHaveCount(0);
  const daySelect = row.getByTestId("r5-row-training").getByRole("combobox");
  await expect(daySelect).toHaveValue("endurance");
  await expect(daySelect).toBeEnabled();
});
