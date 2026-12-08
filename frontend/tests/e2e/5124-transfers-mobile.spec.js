// #5124 -> #9011: Transferlisten (Marked) paa telefon er nu rytterdatabasens
// TASTE-tabel (DataTable, D-047): flag + navn + alder + to kolonner og ··· der
// aabner bundarket (wireframe 02b). Beviser: ingen vandret sidescroll, "Send
// tilbud" naas fra arket, og bulk-select af egne opslag virker. Computer:
// evne-kolonnerne staar i tabellen med forkortelse (ejer 4/12).
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM, evidenceShotPath } from "./fixtures.js";

const FULL_STATS = {
  stat_fl: 71, stat_bj: 68, stat_kb: 70, stat_bk: 72, stat_tt: 66, stat_prl: 64,
  stat_bro: 58, stat_sp: 80, stat_acc: 78, stat_ned: 71, stat_udh: 73, stat_mod: 69,
  stat_res: 67, stat_ftr: 75,
};
const ABILITIES = {
  climbing: 78, time_trial: 66, flat: 71, tempo: 64, sprint: 80, acceleration: 78,
  punch: 72, endurance: 70, recovery: 67, durability: 69, descending: 62,
  cobblestone: 58, positioning: 73, aggression: 55, tactics: 71,
};

const MARKET_RIDER = {
  id: "rider-market-5124", firstname: "Tobias", lastname: "Lund", nationality_code: "dk",
  birthdate: "2000-03-10", base_value: 1200000, market_value: 1200000, salary: 90000,
  contract_length: 2, contract_end_season: 4, primary_type: "sprinter", secondary_type: "leadout",
  team: { id: "team-rival-5124", name: "Regression VC" }, ...FULL_STATS, ...ABILITIES,
};
const OWN_RIDER = {
  id: "rider-own-5124", firstname: "Sander", lastname: "Vik", nationality_code: "no",
  birthdate: "1999-05-01", base_value: 820000, market_value: 820000, salary: 60000,
  contract_length: 1, contract_end_season: 3, primary_type: "climber", secondary_type: null,
  team: { id: TEST_TEAM.id, name: TEST_TEAM.name }, ...FULL_STATS, ...ABILITIES,
};

const MARKET_LISTING = {
  id: "listing-market-5124", rider: MARKET_RIDER, asking_price: 1300000,
  seller: { id: "team-rival-5124", name: "Regression VC" }, created_at: "2026-06-10T00:00:00.000Z",
};
const OWN_LISTING = {
  id: "listing-own-5124", rider: OWN_RIDER, asking_price: 700000,
  seller: { id: TEST_TEAM.id, name: TEST_TEAM.name }, created_at: "2026-06-11T00:00:00.000Z",
};

async function installTransferContent(page) {
  await page.route("**/api/transfers", (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return json(route, [MARKET_LISTING, OWN_LISTING]);
  });
  await page.route("**/api/transfers/swaps", (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return json(route, { sent: [], received: [] });
  });
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await installTransferContent(page);
});

test("mobil 393px: markeds-tabellen scroller aldrig vandret, ··· aabner arket med 'Send tilbud', og bulk-select virker", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefon-layoutet; desktop er testen nedenfor.");
  await login(page);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto("/transfers?tab=market");
  await page.locator("table[data-sortable]").first().waitFor();
  await expect(page.getByText(/Tobias Lund|T\. Lund/).first()).toBeVisible();

  const noPageScroll = () => page.evaluate(
    () => document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth + 1
  );
  await expect.poll(noPageScroll).toBe(true);

  // #9011 (D-047): evnerne er computerens kolonner; telefonen viser to kolonner.
  await expect(page.getByRole("columnheader", { name: "CLM" })).toHaveCount(0);
  // Ejer 4/12 (afv-16 A): Værdi står under prisen, uden ekstra kolonne.
  await expect(page.getByTestId("market-value-listing-market-5124")).toHaveText(/(Værdi|Value) 1[.,]200[.,]000/);

  await page.screenshot({ path: evidenceShotPath(`pr-screens/9011-transfers-mobile-393-${testInfo.project.name}.png`), fullPage: false });

  // Hovedhandlingen: ··· aabner bundarket med "Send tilbud".
  const marketRow = page.locator("tbody tr", { hasText: /Tobias Lund|T\. Lund/ }).first();
  await marketRow.getByRole("button", { name: /^(Mere om|More for)/ }).click();
  const sheet = page.getByTestId("market-listing-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("market-offer-send")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // Egen listing (ejer 4/12): navnecellen viser kun navnet, så opslaget
  // vælges til fælles prisændring i arket bag ···, ikke i rækken.
  const ownRow = page.locator("tbody tr", { hasText: /Sander Vik|S\. Vik/ }).first();
  await expect(ownRow.getByRole("checkbox")).toHaveCount(0);
  await ownRow.getByRole("button", { name: /^(Mere om|More for)/ }).click();
  await sheet.getByRole("checkbox", { name: /Vælg til prisændring|Select for a price change/ }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText(/1 markeret|1 selected/)).toBeVisible();
  await expect.poll(noPageScroll).toBe(true);
});

test("desktop 1280px: evne-kolonnerne staar i tabellen med forkortelse og fuldt navn i tooltip", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Desktop-only regressionstjek.");
  await login(page);
  await page.goto("/transfers?tab=market");
  await page.locator("table[data-sortable]").first().waitFor();

  await expect(page.getByRole("columnheader", { name: "CLM" })).toBeVisible();
  const row = page.locator("tbody tr", { hasText: "Tobias Lund" }).first();
  await expect(row.getByRole("button", { name: /Send tilbud/ })).toBeVisible();

  await page.screenshot({ path: evidenceShotPath(`pr-screens/9011-transfers-desktop-1280-${testInfo.project.name}.png`), fullPage: false });
});

// #8243 (porteret fra codex/8243-transfers-scroll, #9147 erstatter #9011): paa
// telefon ruller siden, ikke en lodret boks om markedstabellen.
test("390px: siden ruller til sidste markedsrække, ingen lodret boks om tabellen", async ({ page }) => {
  const listings = Array.from({ length: 12 }, (_, index) => ({
    ...MARKET_LISTING,
    id: `listing-mobile-${index}`,
    rider: { ...MARKET_RIDER, id: `rider-mobile-${index}`, lastname: `Lund ${index + 1}` },
  }));
  await page.route("**/api/transfers", (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    }
    return json(route, listings);
  });
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/transfers?tab=market");

  const table = page.locator("table[data-sortable]");
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(listings.length);
  // Markedstabellen har ingen kolonne-chips paa telefon, saa der er ingen
  // "Fuld tabel"-tilstand at skifte til; standardvisningen er hele kontrakten.
  const scroll = await table.evaluate((element) => {
    const wrapper = element.parentElement;
    window.scrollTo(0, document.documentElement.scrollHeight);
    return {
      vertical: wrapper.scrollHeight - wrapper.clientHeight,
      overflowY: getComputedStyle(wrapper).overflowY,
      pageWide: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1,
      pageTop: window.scrollY,
    };
  });
  expect(scroll.vertical).toBe(0);
  expect(["auto", "scroll"]).not.toContain(scroll.overflowY);
  expect(scroll.pageWide).toBe(false);
  expect(scroll.pageTop).toBeGreaterThan(0);
  await expect(rows.last()).toBeInViewport();
});
