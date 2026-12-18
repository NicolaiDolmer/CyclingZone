// #8784: en push om en auktion åbner netop den auktion. "Byd igen" åbner kun
// budfeltet og byder aldrig; en gammel besked åbner den afsluttede auktion uden
// budfelt. Tallet på app-ikonet er "Skal handles", ikke de ulæste.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { AUCTIONS, evidenceShotPath, installNetworkMocks, json, login, RIVAL_TEAM, stabilizePage, TEST_TEAM } from "./fixtures.js";

const FINISHED = {
  ...AUCTIONS[0],
  id: "auction-finished-8784",
  status: "completed",
  current_price: 214000,
  current_bidder_id: RIVAL_TEAM.id,
  current_bidder: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name },
  // Fast tidspunkt i fortiden (AGENTS 24): status "completed" afgør visningen, ikke uret.
  calculated_end: "2026-08-04T18:12:00.000Z",
};

// Samme afsluttede auktion, men vores hold vandt den.
const FINISHED_MINE = {
  ...FINISHED,
  id: "auction-finished-mine-8784",
  current_bidder_id: TEST_TEAM.id,
  current_bidder: { id: TEST_TEAM.id, name: TEST_TEAM.name },
};
// Kontrol 18/12: afsluttet uden bud, og rytteren er siden skiftet hold. Sælgeren må
// aldrig udpeges som vinder, og udbudsprisen er intet højeste bud.
const FINISHED_NO_BIDS = {
  ...FINISHED,
  id: "auction-finished-nobids-8784",
  current_price: 150000,
  current_bidder_id: null,
  current_bidder: null,
  is_guaranteed_sale: false,
  seller_team_id: RIVAL_TEAM.id,
  seller: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name },
  rider: { ...AUCTIONS[0].rider, team_id: "team-elsewhere-8784" },
};
const FINISHED_ROWS = [FINISHED, FINISHED_MINE, FINISHED_NO_BIDS];
// Vores eget højeste bud på den afsluttede auktion, vi tabte.
const MY_FINISHED_BID = 180000;

/** Tæller alle skrivende kald til auktionerne: linket må aldrig give et. */
async function recordBids(page: Page): Promise<string[]> {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.method() !== "OPTIONS" && request.url().includes("/api/auctions")) writes.push(request.url());
  });
  return writes;
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  // Én afsluttet auktion slås op på id; mockens standard kender ikke id-filteret.
  await page.route("**/rest/v1/auctions?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has("id")) return route.fallback();
    const hit = FINISHED_ROWS.find((row) => params.get("id") === `eq.${row.id}`);
    return json(route, hit && params.get("status") === "eq.completed" ? [hit] : []);
  });
  // Arket for en afsluttet auktion slår vores eget højeste bud op.
  await page.route("**/rest/v1/auction_bids?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("auction_id") !== `eq.${FINISHED.id}` || params.get("team_id") !== `eq.${TEST_TEAM.id}`) return route.fallback();
    return json(route, [{ amount: MY_FINISHED_BID }]);
  });
});

test("tryk på beskeden åbner auktionen, og adressen ryddes", async ({ page }) => {
  await login(page);
  const writes = await recordBids(page);
  await page.goto("/auctions?auction=auction-1");
  const sheet = page.getByTestId("auction-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("auction-sheet-bid-input")).toBeVisible();
  await expect(sheet.getByTestId("auction-sheet-bid-input")).not.toBeFocused();
  await expect(page).not.toHaveURL(/[?&](auction|bid)=/);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  expect(writes).toEqual([]);
});

test("Byd igen åbner kun budfeltet og byder aldrig", async ({ page }) => {
  await login(page);
  const writes = await recordBids(page);
  await page.goto("/auctions?auction=auction-1&bid=1");
  const input = page.getByTestId("auction-sheet").getByTestId("auction-sheet-bid-input");
  await expect(input).toBeFocused();
  await expect(page).not.toHaveURL(/[?&](auction|bid)=/);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  expect(writes).toEqual([]);
});

for (const query of ["", "&bid=1"]) {
  test(`gammel besked om en afsluttet auktion: auktionen vises uden budfelt (${query || "tryk"})`, async ({ page }) => {
    await login(page);
    await page.goto(`/auctions?auction=${FINISHED.id}${query}`);
    const sheet = page.getByTestId("auction-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("214.000");
    await expect(sheet.getByTestId("auction-sheet-bid-input")).toHaveCount(0);
    await expect(sheet.getByTestId("auction-sheet-bid")).toHaveCount(0);
    await expect(sheet.getByTestId("auction-sheet-proxy")).toHaveCount(0);
    // En afsluttet auktion har en vinder, ikke en fører, og dit eget bud står der.
    await expect(sheet).toContainText(`Vundet af ${RIVAL_TEAM.name}`);
    await expect(sheet).not.toContainText("Fører:");
    await expect(sheet).not.toContainText("Du fører");
    await expect(sheet).toContainText("180.000");
  });
}

test("afsluttet auktion, vi vandt: arket siger Du vandt, ikke Du fører", async ({ page }) => {
  await login(page);
  await page.goto(`/auctions?auction=${FINISHED_MINE.id}`);
  const sheet = page.getByTestId("auction-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Du vandt");
  await expect(sheet).not.toContainText("Du fører");
  await expect(sheet.getByTestId("auction-sheet-bid-input")).toHaveCount(0);
});

test("afsluttet uden bud, rytteren er siden skiftet hold: ingen vinder og intet højeste bud", async ({ page }) => {
  await login(page);
  await page.goto(`/auctions?auction=${FINISHED_NO_BIDS.id}`);
  const sheet = page.getByTestId("auction-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Sluttede uden bud");
  await expect(sheet).not.toContainText("Vundet af");
  await expect(sheet).not.toContainText("150.000");
  await expect(sheet).not.toContainText("—");
  await expect(sheet.getByTestId("auction-sheet-bid-input")).toHaveCount(0);
});

// Fast ur til billedprøven (AGENTS regel 16): auktionen slutter 4 min. efter.
const SHOT_NOW = new Date("2026-10-13T12:00:00.000Z");

// Bevisbilleder til PR'en: før åbnede beskeden auktionslisten (/auctions), nu åbner
// den netop sin auktion. Skrives under test-results/evidence (fixtures.evidenceShotPath).
test("bevisbilleder: listen før, Byd igen og en afsluttet auktion efter", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile-webkit", "billederne tages i chromium");
  const file = (state: string) => evidenceShotPath(`pr-screens/8784/${testInfo.project.name}-${state}.png`);
  // Kun arket eller listens række: mockens saldolinje i toppen følger ikke budstillingen.
  const shot = (state: string) => page.getByRole("dialog").screenshot({ path: file(state) });
  if (testInfo.project.name === "mobile-chromium") await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(SHOT_NOW);
  // Byd igen sendes, når man er overbudt: Regression VC fører med 214.000, vores bud var 200.000, 4 min. tilbage.
  await page.route("**/rest/v1/auctions?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("id")) return route.fallback();
    return json(route, [{ ...AUCTIONS[0], current_price: 214000, current_bidder_id: RIVAL_TEAM.id, current_bidder: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name }, calculated_end: new Date(SHOT_NOW.getTime() + 4 * 60 * 1000).toISOString() }]);
  });
  await page.route("**/rest/v1/auction_bids?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("auction_id") || params.get("team_id") !== `eq.${TEST_TEAM.id}`) return route.fallback();
    return json(route, [{ auction_id: AUCTIONS[0].id, amount: 200000 }]);
  });
  await login(page);
  // Før: beskeden åbnede auktionslisten.
  await page.goto("/auctions");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  const box = await row.boundingBox();
  if (!box) throw new Error("rækken mangler");
  await page.screenshot({ path: file("before"), clip: { x: 0, y: Math.max(0, box.y - 140), width: page.viewportSize()!.width, height: box.height + 200 } });
  await page.goto("/auctions?auction=auction-1&bid=1");
  await expect(page.getByTestId("auction-sheet")).toContainText("Overbudt");
  await expect(page.getByTestId("auction-sheet").getByTestId("auction-sheet-bid-input")).toBeFocused();
  await shot("after-bid");
  await page.goto(`/auctions?auction=${FINISHED.id}`);
  await expect(page.getByTestId("auction-sheet")).toContainText("214.000");
  await shot("after-finished");
});

test("en auktion der ikke findes: auktionssiden vises som normalt", async ({ page }) => {
  await login(page);
  await page.goto("/auctions?auction=auction-unknown");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();
  await expect(page).not.toHaveURL(/[?&](auction|bid)=/);
  await expect(page.getByTestId("auction-sheet")).toHaveCount(0);
});

test("tallet på app-ikonet er 'Skal handles'; et fejlet opslag nulstiller det ikke", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: Array<number | "clear"> = [];
    Object.assign(window, { __badge: calls });
    Object.defineProperty(navigator, "setAppBadge", { configurable: true, value: async (n: number) => { calls.push(n); } });
    Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: async () => { calls.push("clear"); } });
  });
  let ok = true;
  await page.route("**/api/inbox/pending", (route) => ok
    ? json(route, { transfer_offers: [{ id: "t1" }, { id: "t2" }], swap_offers: [], counts: { transfer_offers: 2, swap_offers: 0, total: 2 } })
    : json(route, { error: "down" }, 500));
  await login(page);
  const badge = () => page.evaluate(() => (window as unknown as { __badge: Array<number | "clear"> }).__badge);
  await expect.poll(badge).toContain(2);
  expect((await badge()).at(-1)).toBe(2);

  ok = false;
  const failed = page.waitForResponse((r) => r.url().endsWith("/api/inbox/pending") && r.status() === 500);
  await page.goto("/auctions");
  await failed;
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();
  expect(await badge()).toEqual([]);
});
