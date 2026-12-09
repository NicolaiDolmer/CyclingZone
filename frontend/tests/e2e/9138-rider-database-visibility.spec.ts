import { test, expect } from "./e2e-base.js";
import { corsHeaders, evidenceShotPath, installNetworkMocks, json, login, RIDERS, stabilizePage } from "./fixtures.js";
import { riderLinkName } from "./lib/rider-link-name.ts";

test("admin rider database uses the filtered server view from the first request", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-08T10:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/users?*", (route) =>
    json(route, { id: "00000000-0000-0000-0000-000000000001", role: "admin" }));
  const hidden = Array.from({ length: 1_600 }, (_, index) => ({
    ...RIDERS[0], id: `hidden-${index}`, firstname: "Jonas", lastname: "Akademisen", team_id: null,
  }));
  let rawListReads = 0;
  let hiddenIdReads = 0;
  await page.route("**/rest/v1/riders?*", (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.get("select")?.includes("prize_earnings_bonus")) return route.fallback();
    rawListReads++;
    return json(route, [...RIDERS, ...hidden]);
  });
  await page.route("**/rest/v1/rpc/offered_intake_rider_ids*", (route) => {
    hiddenIdReads++;
    return json(route, hidden.map(({ id }) => id));
  });
  await page.route("**/rest/v1/rider_database_riders?*", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { ...corsHeaders(request), "content-range": `0-${RIDERS.length - 1}/${RIDERS.length}` },
      body: JSON.stringify(RIDERS),
    });
  });
  await login(page);
  const listed = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/rest/v1/rider_database_riders" && response.ok());
  await page.goto("/riders?sort=firstname&sort_dir=asc");
  await listed;
  const list = page.locator('[data-tour="riders-list"]');
  await expect(list.getByRole("link", { name: riderLinkName("Ada Pedersen") }).first()).toBeVisible();
  await expect(list).not.toContainText("Akademisen");
  expect(rawListReads).toBe(0);
  expect(hiddenIdReads).toBe(0);
  await page.screenshot({ path: evidenceShotPath(`pr-screens/9138/admin-${testInfo.project.name}.png`) });
});

test("missing rider database view surfaces a load error", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-08T10:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/rider_database_riders?*", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return json(route, {
      code: "PGRST205",
      message: "Could not find the table 'public.rider_database_riders' in the schema cache",
    }, 404);
  });
  await login(page);
  await page.goto("/riders?sort=firstname&sort_dir=asc");
  const list = page.locator('[data-tour="riders-list"]');
  const alert = list.getByRole("alert");
  await expect(alert).toContainText("Kunne ikke indlæse rytterne");
  await expect(alert.getByRole("button")).toBeVisible();
  await expect(list.getByRole("link", { name: riderLinkName("Ada Pedersen") })).toHaveCount(0);
});
