import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, TEST_TEAM, TEST_USER } from "./fixtures.js";

// #8940: første oplevelse efter bekræftelseslinket. En ny manager uden hold
// (team_name/manager_name i signup-metadata) skal se ÉN rolig klar-skærm mens
// holdet oprettes, og derefter dashboardet uden at siden genindlæses (#2102's
// hårde reload er væk) og uden at siderne monteres med et tomt hold.

const NEW_USER = {
  ...TEST_USER,
  user_metadata: { ...(TEST_USER.user_metadata || {}), team_name: "Testhold", manager_name: "Test Manager" },
};

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  // Mere specifikke ruter registreres efter de delte mocks og vinder derfor.
  await page.route("**/auth/v1/token?**", (route) => json(route, {
    access_token: "e2e-access-token",
    token_type: "bearer",
    expires_in: 3600,
    refresh_token: "e2e-refresh-token",
    user: NEW_USER,
  }));
  await page.route("**/auth/v1/user**", (route) => json(route, NEW_USER));
});

test("new manager sees one calm ready screen, then the dashboard without a reload (#8940)", async ({ page }) => {
  const state = { created: false, squad: false, sponsor: false };
  const team = () => ({
    ...TEST_TEAM,
    name: "Testhold",
    manager_name: "Test Manager",
    created_at: new Date().toISOString(),
    starter_squad_allocated_at: state.squad ? new Date().toISOString() : null,
  });
  let dashboardCallsBeforeReady = 0;

  await page.route("**/rest/v1/teams**", async (route) => {
    const request = route.request();
    if (request.method() === "GET" && /user_id=eq\.[^&]+/.test(request.url())) {
      const wantsObject = (request.headers().accept || "").includes("vnd.pgrst.object");
      if (!state.created) return json(route, wantsObject ? null : []);
      return json(route, wantsObject ? team() : [team()]);
    }
    return route.fallback();
  });
  const headCount = (n) => (route) => route.fulfill({
    status: 200,
    headers: { "Content-Range": n > 0 ? `0-${n - 1}/${n}` : "*/0", "Access-Control-Expose-Headers": "Content-Range" },
    contentType: "application/json",
    body: "[]",
  });
  await page.route("**/rest/v1/riders**", (route) => headCount(state.squad ? 12 : 0)(route));
  await page.route("**/rest/v1/sponsor_contracts**", (route) => headCount(state.sponsor ? 1 : 0)(route));
  // Både sidernes kald og Layouts egne (Klub/Scouting-nav, indbakke) må først
  // ske, når holdet er klar; ellers får de "intet hold" og henter aldrig igen.
  for (const pattern of ["**/api/dashboard/**", "**/api/club/facilities**", "**/api/scouting/me**", "**/api/inbox/pending**"]) {
    await page.route(pattern, (route) => {
      if (!state.sponsor) dashboardCallsBeforeReady += 1;
      return route.fallback();
    });
  }

  let releasePut;
  const putReleased = new Promise((resolve) => { releasePut = resolve; });
  await page.route("**/api/teams/my", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    state.created = true;
    await putReleased;
    return json(route, { team: team(), created: true }, 201);
  });

  await login(page);

  const heading = page.getByRole("heading", { name: "Gør Testhold klar" });
  await expect(heading).toBeVisible();
  // Markør på vinduet: forsvinder den, er siden blevet genindlæst.
  await page.evaluate(() => { window.__czNoReload = true; });

  // Trinene hakkes af efterhånden som data findes, mens dashboardet ikke findes.
  await expect(page.locator('[data-step="team"]')).toHaveAttribute("data-state", "done");
  state.squad = true;
  await expect(page.getByText("12 ryttere på kontrakt")).toBeVisible();
  state.sponsor = true;
  await expect(page.getByText("Sponsoraftale underskrevet")).toBeVisible();
  expect(dashboardCallsBeforeReady).toBe(0);
  await expect(page.locator("aside")).toHaveCount(0);

  releasePut();
  await expect(heading).toBeHidden();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator("aside").first()).toBeAttached();
  expect(await page.evaluate(() => window.__czNoReload === true)).toBe(true);
});
