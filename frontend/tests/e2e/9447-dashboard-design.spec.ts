// #9447: the dashboard follows the design rules the owner already approved.
// Balance only in the menu, the contract deadline as one line in the page header
// (no box), and placings without a hash sign.
import { readFileSync } from "node:fs";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, TEST_TEAM, RIDERS, ACTIVE_SEASON } from "./fixtures.js";

const DA = JSON.parse(readFileSync(new URL("../../public/locales/da/dashboard.json", import.meta.url), "utf8"));

async function mockSquad(page: import("@playwright/test").Page, expiring: () => number) {
  await page.route("**/rest/v1/teams?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("user_id") !== `eq.${TEST_TEAM.user_id}`) return route.fallback();
    return json(route, { ...TEST_TEAM, is_test_account: false, is_frozen: false, parked_at: null, retired_at: null });
  });
  await page.route("**/rest/v1/riders?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("team_id") !== `eq.${TEST_TEAM.id}` ||
      !url.searchParams.get("select")?.includes("contract_end_season")) return route.fallback();
    return json(route, Array.from({ length: 6 }, (_, i) => ({
      ...RIDERS[0], id: `senior-${i + 1}`, squad: "senior", is_academy: false, is_retired: false,
      contract_end_season: i < expiring() ? ACTIVE_SEASON.season_number : ACTIVE_SEASON.season_number + 2,
    })));
  });
}

test("#9447 the contract deadline is one line in the page header, not a box", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let expiring = 2;
  await mockSquad(page, () => expiring);

  await login(page);
  await page.goto("/dashboard");
  const header = page.locator("main header");
  const line = header.getByRole("link", { name: "2 rytteres kontrakter udløber ved sæsonskiftet" });
  await expect(line).toBeVisible();
  // Owner 17/12 (choice 3A): the line opens the contracts tab on My Team.
  await expect(line).toHaveAttribute("href", "/team?tab=contracts");

  // The line is the only contract warning: the box with its buttons is gone.
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(1);
  await expect(page.getByText(DA.contractWarning.cta, { exact: true })).toHaveCount(0);
  await expect(page.getByText(DA.contractWarning.letExpire, { exact: true })).toHaveCount(0);

  // The header stays inside the viewport on every project, phone included.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await line.boundingBox();
  const viewport = page.viewportSize();
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
  // On a phone the line is its own 44 px touch target (TASTE P16).
  if (viewport!.width < 640) expect(box!.height).toBeGreaterThanOrEqual(44);

  // No expiring contract: no line at all.
  expiring = 0;
  await page.reload();
  await expect(page.getByText("Division 2 · 6 ryttere")).toBeVisible();
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(0);
});

test("#9447 the balance is in the menu only, and placings carry no hash sign", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 0);

  await login(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: TEST_TEAM.name, exact: true })).toBeVisible();
  await expect(page.locator('main header a[href="/finance"]')).toHaveCount(0);

  for (const card of ["myLatestResult", "divStandings", "riderRanking"]) {
    const region = page.locator(`[data-dashboard-card="${card}"]`).first();
    await expect(region).toBeVisible();
    await expect(region).not.toContainText(/#\d/);
  }
});
