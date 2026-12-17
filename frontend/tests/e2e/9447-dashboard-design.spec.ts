// #9447: the dashboard follows the design rules the owner already approved.
// Balance only in the menu, placings without a hash sign, and (owner 17/12) every
// warning is a row in "Next move": blocking rows red at the top, the contract
// deadline a neutral row at the bottom. No boxes above the cards.
import { readFileSync } from "node:fs";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, TEST_TEAM, RIDERS, ACTIVE_SEASON } from "./fixtures.js";

const DA = JSON.parse(readFileSync(new URL("../../public/locales/da/dashboard.json", import.meta.url), "utf8"));
const CONTRACT_ROW = "2 rytteres kontrakter udløber ved sæsonskiftet";
const SENIOR_ROW = "Seniortrup: 5 af 6. Du mangler 1 rytter for at stille til start.";

async function mockSquad(page: import("@playwright/test").Page, expiring: () => number, seniors: () => number = () => 6) {
  await page.route("**/rest/v1/teams?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("user_id") !== `eq.${TEST_TEAM.user_id}`) return route.fallback();
    return json(route, { ...TEST_TEAM, is_test_account: false, is_frozen: false, parked_at: null, retired_at: null });
  });
  await page.route("**/rest/v1/riders?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("team_id") !== `eq.${TEST_TEAM.id}` ||
      !url.searchParams.get("select")?.includes("contract_end_season")) return route.fallback();
    return json(route, Array.from({ length: seniors() }, (_, i) => ({
      ...RIDERS[0], id: `senior-${i + 1}`, squad: "senior", is_academy: false, is_retired: false,
      contract_end_season: i < expiring() ? ACTIVE_SEASON.season_number : ACTIVE_SEASON.season_number + 2,
    })));
  });
}

/** Top edge of a dashboard card, for comparing the order on the page. */
async function top(page: import("@playwright/test").Page, card: string) {
  const box = await page.locator(`[data-dashboard-card="${card}"]`).first().boundingBox();
  return box!.y;
}

test("#9447 the contract deadline is a neutral row at the bottom of Next move", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let expiring = 2;
  await mockSquad(page, () => expiring);

  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  const row = card.getByRole("link", { name: CONTRACT_ROW });
  await expect(row).toBeVisible();
  // Owner 17/12 (choice 3A): the row opens the contracts tab on My Team.
  await expect(row).toHaveAttribute("href", "/team?tab=contracts");
  // The row is the last one, and neutral: no danger tint.
  await expect(card.locator("li").last()).toHaveAttribute("data-dashboard-card", "contractWarning");
  await expect(row).not.toHaveClass(/bg-cz-danger-bg/);

  // The row is the only contract warning: no line under the team name, no box, no buttons.
  await expect(page.locator("main header").getByText(CONTRACT_ROW)).toHaveCount(0);
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(1);
  await expect(page.getByText(DA.contractWarning.cta, { exact: true })).toHaveCount(0);
  await expect(page.getByText(DA.contractWarning.letExpire, { exact: true })).toHaveCount(0);

  // A contract row alone never moves the card ahead of the result card: below it
  // on a phone, to its right on a wide screen.
  const order = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll("[data-dashboard-card]")).map((el) => el.getAttribute("data-dashboard-card"));
    return cards.indexOf("myLatestResult") < cards.indexOf("nextActions");
  });
  expect(order).toBe(true);

  // The row stays inside the viewport on every project, phone included.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await row.boundingBox();
  const viewport = page.viewportSize();
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);

  // No expiring contract: no row at all.
  expiring = 0;
  await page.reload();
  await expect(page.getByText("Division 2 · 6 ryttere")).toBeVisible();
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(0);
});

test("#9447 a blocking warning is a red row at the top, and Next move leads on a phone", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 2, () => 5);

  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  const senior = card.getByRole("link", { name: SENIOR_ROW });
  await expect(senior).toBeVisible();
  await expect(senior).toHaveAttribute("href", "/auctions");
  await expect(senior).toHaveClass(/bg-cz-danger-bg/);
  // Red first, the contract deadline last.
  await expect(card.locator("li").first()).toHaveAttribute("data-dashboard-card", "seniorStartsWarning");
  await expect(card.locator("li").last()).toHaveAttribute("data-dashboard-card", "contractWarning");

  // The old box above the cards is gone: the row is the only senior-start warning.
  await expect(page.locator('[data-dashboard-card="seniorStartsWarning"]')).toHaveCount(1);
  await expect(page.getByText(DA.seniorStartWarning.cta, { exact: true })).toHaveCount(0);

  // On a phone the card stands above the result card; on a wide screen they share a row.
  const viewport = page.viewportSize();
  const nextTop = await top(page, "nextActions");
  const resultTop = await top(page, "myLatestResult");
  if (viewport!.width < 1024) expect(nextTop).toBeLessThan(resultTop);
  else expect(Math.abs(nextTop - resultTop)).toBeLessThanOrEqual(1);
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
