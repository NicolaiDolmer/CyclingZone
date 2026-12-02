import { expect, test } from "./e2e-base.js";
import { ACTIVE_SEASON, RIDERS, TEST_TEAM, corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

import { restRows } from "../../src/preview/mockHandlers.js";

const race = { id: "race-up-1", name: "Tour de Preview", startsAt: "2026-12-02T13:00:00Z" };
const returnedAt = "2026-12-01T10:00:00Z";
const evidenceDir = process.env.CZ_COMEBACK_EVIDENCE;
const baseline = process.env.CZ_COMEBACK_BASELINE === "1";
const layoutBefore = process.env.CZ_COMEBACK_LAYOUT_BEFORE === "1";

test("Dashboard guides a returning manager, persists on reload and clears after racing", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.clock.setFixedTime(new Date(returnedAt));
  await installNetworkMocks(page);
  await stabilizePage(page);
  let returned = false;
  let completed = false;
  let noRace = false;
  let failure: string | null = null;
  let statusCalls = 0;
  await page.route(/\/rest\/v1\/teams\?.*user_id=/, (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    }
    const team = {
      ...TEST_TEAM, division: 4, league_division_id: returned ? TEST_TEAM.league_division_id : null,
      parked_at: returned ? null : "2026-11-25T10:00:00Z",
      comeback_at: returned ? returnedAt : null, comeback_season_id: returned ? ACTIVE_SEASON.id : null,
    };
    return json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? team : [team]);
  });
  await page.route("**/rest/v1/riders?**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.searchParams.get("team_id") !== "eq." + TEST_TEAM.id) return route.fallback();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    const size = returned && !baseline ? 8 : 3;
    const riders = Array.from({ length: size }, (_, index) => ({
      ...RIDERS[0], id: "00000000-0000-4000-8000-00000000090" + index, team_id: TEST_TEAM.id,
      pending_team_id: null, is_retired: false, is_academy: false, squad: "senior",
    }));
    return json(route, riders);
  });
  await page.route("**/rest/v1/race_stage_schedule?**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    const rows = restRows("race_stage_schedule", request.url()).map((stage) =>
      stage.race_id === race.id
        ? { ...stage, scheduled_at: new Date(Date.parse(race.startsAt) + (stage.stage_number - 1) * 86_400_000).toISOString() }
        : stage
    );
    return json(route, rows);
  });
  await page.route("**/api/season/signup-status", (route) =>
    json(route, { enabled: true, eligible: !returned, parked: !returned, signed_up: false }));
  await page.route("**/api/season/comeback", (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    }
    if (failure) return json(route, { error: failure }, 409);
    returned = true;
    return json(route, { returned: true, division: 4 });
  });
  await page.route("**/api/season/comeback/dashboard", (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    }
    statusCalls += 1;
    return json(route, { comeback: completed ? { completed: true } : {
      division: 4, squad: { added: 5, seniorCount: 8 }, nextRace: noRace ? null : race,
    } });
  });

  await login(page);
  const card = page.getByTestId("season-signup-card");
  await expect(card).toBeVisible();
  const returnButton = card.getByRole("button");
  const viewport = testInfo.project.name === "desktop-chromium" ? "desktop" : "mobile";
  if (baseline) {
    await returnButton.click();
    await expect(card.getByText(/Division 4/i)).toBeVisible();
    if (evidenceDir) await page.screenshot({ path: evidenceDir + "/before-" + viewport + ".png" });
    return;
  }
  await expect(card).toContainText("færre end 8 seniorryttere");
  failure = "no_active_season";
  await returnButton.click();
  await expect(card.getByRole("alert")).toContainText("ingen aktiv sæson");
  failure = "no_pool_available";
  await returnButton.click();
  await expect(card.getByRole("alert")).toContainText("ingen ledig plads");
  failure = null;
  await returnButton.click();

  const guide = page.getByTestId("comeback-guide");
  await expect(guide.getByRole("listitem")).toHaveCount(3);
  await expect(guide).toContainText("5 starterryttere");
  await expect(guide.getByRole("link", { name: "Udtag holdet" }))
    .toHaveAttribute("href", "/races/" + race.id + "#selection");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(guide).toBeVisible();
  await expect(page.getByText("Division 4 · 8 ryttere", { exact: true })).toBeVisible();
  const selectionCard = page.getByTestId("team-selection-cta");
  const nextMove = page.locator('[data-dashboard-card="nextActions"]');
  await expect(guide).toContainText("om 1 dag 3 timer");
  await expect(nextMove).toContainText(race.name);
  if (layoutBefore) {
    await expect(selectionCard).toContainText("om 1 dag 3 timer");
    if (evidenceDir) await page.screenshot({ path: evidenceDir + "/before-" + viewport + ".png", fullPage: true });
    return;
  }
  await expect(selectionCard).toHaveCount(0);
  if (evidenceDir) await page.screenshot({ path: evidenceDir + "/after-" + viewport + ".png", fullPage: true });
  noRace = true;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(guide).toContainText("Dit første løb bliver i næste sæson.");
  await expect(guide.getByRole("link", { name: "Udtag holdet" })).toHaveCount(0);
  await expect(selectionCard).toHaveCount(0);
  await expect(nextMove).toContainText(race.name);
  completed = true;
  const callsBeforeCompletion = statusCalls;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect.poll(() => statusCalls).toBeGreaterThan(callsBeforeCompletion);
  await expect(guide).toHaveCount(0);
  await expect(selectionCard).toContainText("om 1 dag 3 timer");
});
