// #8875: while the season changes the auctions are paused, and a rider who retires at the change
// is auctioned before it or not at all. Nobody sees a button the server would refuse. While the
// switch is off the answers lack both fields, and the pages are as before (the last test).
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { AUCTIONS, evidenceShotPath, installNetworkMocks, json, login, MOBILE_COLUMN_ACTION, RIDERS, revealMobileTableColumn, stabilizePage } from "./fixtures.js";

const MINUTE = 60_000;
const WINDOW = { weekday_open_hour: 0, weekday_close_hour: 24, weekend_open_hour: 0, weekend_close_hour: 24, min_hours: 1, max_hours: 48, timezone: "Europe/Copenhagen" };
const PAUSE = "Sæson 7 gøres klar. Auktionerne holder pause og fortsætter, når den åbner. Dine bud gælder stadig.";
const TOO_LATE = "Han stopper karrieren, når sæsonen slutter. Det er for sent at sætte ham på auktion.";
const START = "Sæt til auktion";
const SELL = /^(Sell \/ Auction|Sælg \/ Auktion)$/;

const EXTEND = /^Forlæng/;
const RELEASE = /^Fyr/;

type Server = { paused?: boolean; changeInMinutes?: number | null; retires?: boolean };

/** The two answers the server gives when the switch is on. changeInMinutes null = switch off. */
async function serverSays(page: Page, { paused = false, changeInMinutes = 3000, retires = false }: Server) {
  const changeAt = changeInMinutes == null ? null : new Date(Date.now() + changeInMinutes * MINUTE).toISOString();
  await page.route("**/api/auctions/window", (route) => json(route,
    changeAt ? { ...WINDOW, season_change: { paused, change_at: changeAt, season: paused ? 7 : null } } : WINDOW));
  await page.route("**/api/riders/*/retirement-status**", (route) => json(route, {
    announced_retirement: retires, retirement_after_season: retires ? 6 : null,
    ...(retires && changeAt ? { auction_must_end_before: changeAt } : {}),
  }));
}

/** The shared mock gives every rider the same auction. From here on nobody is on auction. */
async function noAuctions(page: Page) {
  await page.route("**/rest/v1/auctions?**", (route) => json(route, []));
}

/** Written to pr-screens only on request (evidenceShotPath). */
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: evidenceShotPath(`pr-screens/8875-${name}.png`) });
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
});

test("the pause: no bid field anywhere, and the reason stands where it was", async ({ page }) => {
  await serverSays(page, { paused: true, changeInMinutes: -5 });
  await page.goto("/auctions");
  await expect(page.getByTestId("auction-pause").first()).toHaveText(PAUSE);
  await expect(page.locator(`[data-auction-row="${AUCTIONS[0].id}"]`).getByText("Pause", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Byd/ })).toHaveCount(0);
  await shot(page, "auktioner-pause");

  await page.goto(`/riders/${AUCTIONS[0].rider_id}`);
  await expect(page.getByTestId("auction-pause")).toHaveText(PAUSE);
  await expect(page.getByRole("button", { name: /^Byd/ })).toHaveCount(0);
  await shot(page, "rytter-pause");

  await noAuctions(page);
  await page.goto(`/riders/${RIDERS[0].id}`);
  await expect(page.getByTestId("auction-pause")).toHaveText(PAUSE);
  await expect(page.getByRole("button", { name: START })).toHaveCount(0);
});

test("a rider who retires: too late means no button, on his page and on the team page", async ({ page }) => {
  await serverSays(page, { retires: true, changeInMinutes: 20 });
  await noAuctions(page);
  await page.goto(`/riders/${RIDERS[0].id}`);
  await expect(page.getByTestId("auction-retiree")).toHaveText(TOO_LATE);
  await expect(page.getByRole("button", { name: START })).toHaveCount(0);
  await shot(page, "stopper-for-sent");

  await page.goto("/team");
  await revealMobileTableColumn(page, MOBILE_COLUMN_ACTION);
  await page.getByRole("button", { name: SELL }).first().click();
  await expect(page.getByTestId("auction-retiree")).toHaveText(TOO_LATE);
  await expect(page.getByTestId("team-auction-end-time-input")).toHaveCount(0);
});

test("a rider who retires: with time left, the end time stops before the change", async ({ page }) => {
  await serverSays(page, { retires: true, changeInMinutes: 6 * 60 });
  await noAuctions(page);
  await page.goto(`/riders/${RIDERS[0].id}`);
  await page.getByRole("button", { name: START }).click();
  await expect(page.getByTestId("auction-retiree")).toContainText("Auktionen skal derfor være færdig før");
  const input = page.getByTestId("rider-auction-end-time-input");
  await expect(input).not.toHaveValue("");
  const latest = await input.inputValue(); // the usual suggestion, 12 hours ahead, is moved back
  await expect(page.getByTestId("rider-auction-end-time-error")).toHaveCount(0);
  await shot(page, "stopper-foer-skiftet");

  const later = new Date(`${latest}:00Z`);
  later.setUTCMinutes(later.getUTCMinutes() + 1);
  await input.fill(later.toISOString().slice(0, 16));
  await expect(page.getByTestId("rider-auction-end-time-error")).toContainText("Han stopper karrieren");
});

test("a contract that ran out on auction: no extend button, on his page and on the team page", async ({ page }) => {
  await serverSays(page, {});
  await page.route("**/api/riders/*/extend-quote**", (route) => json(route, { error: "ran out", errorCode: "rider_on_auction_contract_expired" }, 409));
  await noAuctions(page);
  await page.goto(`/riders/${RIDERS[0].id}`);
  await expect(page.getByRole("button", { name: RELEASE }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: EXTEND })).toHaveCount(0);

  await page.goto("/team");
  await revealMobileTableColumn(page, MOBILE_COLUMN_ACTION);
  await page.getByRole("button", { name: SELL }).first().click();
  await expect(page.getByRole("button", { name: RELEASE }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: EXTEND })).toHaveCount(0);
});

test("switch off: the pages are as before", async ({ page }) => {
  await serverSays(page, { changeInMinutes: null, retires: true });
  await noAuctions(page);
  await page.goto(`/riders/${RIDERS[0].id}`);
  await expect(page.getByRole("button", { name: START })).toBeVisible();
  await page.unroute("**/rest/v1/auctions?**");
  await page.goto("/auctions");
  await expect(page.locator(`[data-auction-row="${AUCTIONS[0].id}"]`)).toBeVisible();
  await expect(page.getByTestId("auction-pause")).toHaveCount(0);
  await expect(page.getByText("Pause", { exact: true })).toHaveCount(0);
});
