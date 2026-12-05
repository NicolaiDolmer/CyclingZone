// #5124 -> #9011: Auktioner paa telefon. Siden er nu rytterdatabasens TASTE-
// tabel (DataTable, D-047): flag + navn + alder + to kolonner (Rating/
// Potentiale og Bud · tid) og ··· der aabner bundarket med budgivningen
// (wireframe 02c). Ingen sidescroll, og hovedhandlingen (byd) virker fra arket.
// Computer: samme tabel med den faste byd-blok i hoejre kant (sticky).
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders, evidenceShotPath } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("mobil 393px: tabellen uden sidescroll, ··· aabner bundarket, og 'Byd' virker derfra", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefon-layoutet; desktop er testen nedenfor.");
  await login(page);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto("/auctions");
  await expect(page.getByText(/Mikkel Hansen|M\. Hansen/).first()).toBeVisible();

  const noPageScroll = () => page.evaluate(
    () => document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth + 1
  );
  await expect.poll(noPageScroll).toBe(true);
  // Byd-blokken er computerens; paa telefon findes den ikke i tabellen.
  await expect(page.getByTestId("auction-chip-my-bids")).toBeVisible();

  await page.screenshot({ path: evidenceShotPath(`pr-screens/9011-auctions-mobile-393-${testInfo.project.name}.png`), fullPage: false });

  let body = null;
  await page.route("**/api/auctions/auction-1/bid", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    body = JSON.parse(request.postData() || "{}");
    return json(route, { ok: true, currentPrice: body.amount });
  });
  await page.locator("[data-auction-row='auction-1']").filter({ visible: true }).getByTestId("auction-more-auction-1").click();
  const sheet = page.getByTestId("auction-sheet");
  await expect(sheet).toBeVisible();
  await sheet.getByTestId("auction-sheet-bid").click();
  // Byd aabner bekraeftelsen (BidConfirmModal, delt med Transferlisten).
  await page.getByRole("dialog").getByRole("button", { name: "Byd", exact: true }).click();
  await expect.poll(() => body).not.toBeNull();
  expect(body.amount).toBeGreaterThan(0);
  await expect.poll(noPageScroll).toBe(true);
});

test("desktop 1280px: én tabel med byd-blokken i hoejre kant", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop-only regressionstjek.");
  // Uden live-feed er tabellen bred nok til byd-feltet i raekken.
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");

  await expect(page.locator("table[data-sortable]").filter({ visible: true })).toHaveCount(1);
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row.getByRole("button", { name: /^(Byd|Hæv)$/ })).toBeVisible();
  await expect(row.getByTestId("auction-more-auction-1")).toBeVisible();

  await page.screenshot({ path: evidenceShotPath(`pr-screens/9011-auctions-desktop-1280-${testInfo.project.name}.png`), fullPage: false });
});

test("desktop 1280px med live-feed: tabellen er smal, saa der bydes via ··· (#9011)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop-only regressionstjek.");
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "1"));
  await login(page);
  await page.goto("/auctions?tab=all");

  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row.getByTestId("auction-more-auction-1")).toBeVisible();
  // Knappen findes (auktionen kan bydes på), men er skjult i den smalle tabel.
  await expect(row.getByRole("button", { name: /^(Byd|Hæv)$/, includeHidden: true })).toHaveCount(1);
  await expect(row.getByRole("button", { name: /^(Byd|Hæv)$/, includeHidden: true })).toBeHidden();
  await row.getByTestId("auction-more-auction-1").click();
  await expect(page.getByTestId("auction-sheet").getByTestId("auction-sheet-bid")).toBeVisible();
});
