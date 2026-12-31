// #8737: det fælles vindue på React Aria, prøvet med rigtige tryk.
//  1. Bliver man overbudt, mens et vindue er åbent, kan beskeden lukkes, og
//     vinduet bliver stående. Før ramte trykket det mørke lag og lukkede vinduet.
//  2. "Ryd alt": den sikre knap har fokus. Ringen vises, når dialogen åbnes med
//     tastatur, og ikke efter et museklik.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { AUCTIONS, corsHeaders, installNetworkMocks, json, login, RIVAL_TEAM, stabilizePage, TEST_TEAM } from "./fixtures.js";
import { isPhoneViewport, openAuctionSheet } from "./auctionBidScope.ts";
import { mockAuctionChannel } from "./auctionChannelMock.ts";

const NOW = "2026-11-12T12:00:00Z";
const AUCTION_ID = "auction-window-8737";

/** Auktionssiden, hvor man fører. Svaret sender et højere bud fra en anden. */
async function openLeadingAuction(page: Page): Promise<() => Promise<void>> {
  await page.clock.install({ time: new Date(NOW) });
  await installNetworkMocks(page);
  await stabilizePage(page);
  let auction = {
    ...AUCTIONS[0], id: AUCTION_ID, current_price: 100000, status: "active",
    calculated_end: "2026-11-12T18:00:00Z",
    current_bidder_id: TEST_TEAM.id, current_bidder: { id: TEST_TEAM.id, name: TEST_TEAM.name },
    seller_team_id: RIVAL_TEAM.id, seller: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name },
    rider: { ...AUCTIONS[0].rider, team_id: RIVAL_TEAM.id },
  };
  await page.route("**/rest/v1/auctions?**", (route) => json(route, [auction]));
  const live = await mockAuctionChannel(page, new Date(NOW));
  await page.goto("/auctions?tab=all");
  await expect(page.locator(`[data-auction-row="${AUCTION_ID}"]`).filter({ visible: true })).toBeVisible();
  return async () => {
    const change = { id: AUCTION_ID, status: "active", current_price: 110000, current_bidder_id: RIVAL_TEAM.id, seller_team_id: RIVAL_TEAM.id, calculated_end: auction.calculated_end };
    auction = { ...auction, ...change, current_bidder: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name } };
    await live.send("UPDATE", change);
  };
}

/**
 * Overbudt, og beskeden lukkes med et tryk. Beskeden fjerner sig selv efter få sekunder, så sidens
 * ur står stille imens (#8505): en langsom maskine når altid at trykke, og beskeden kan kun
 * forsvinde, fordi "Luk" virker.
 */
async function getOutbidAndDismiss(page: Page, outbid: () => Promise<void>) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
  await outbid();
  const toast = page.getByTestId("overbid-toast-stack");
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Luk" }).click();
  await expect(toast).toBeHidden();
  await page.clock.resume();
}

test("overbudsbeskeden kan lukkes, mens auktionens ark er åbent", async ({ page }) => {
  const outbid = await openLeadingAuction(page);
  const sheet = await openAuctionSheet(page, AUCTION_ID);
  await expect(sheet).toBeVisible();
  await getOutbidAndDismiss(page, outbid);
  await expect(sheet).toBeVisible();
});

test("overbudsbeskeden kan lukkes, mens det fælles vindue er åbent", async ({ page }) => {
  test.skip(isPhoneViewport(page), "Kontakt ligger i sidemenuen; telefonen er dækket af arket ovenfor");
  const outbid = await openLeadingAuction(page);
  await page.getByRole("button", { name: "Kontakt", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Kontakt" });
  await expect(dialog).toBeVisible();
  await getOutbidAndDismiss(page, outbid);
  await expect(dialog).toBeVisible();
  // Vinduet henter fokus tilbage i næste billede, når beskedens knap er væk.
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
});

const RIDERS = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, name: `Rider ${i}`, primaryType: null, secondaryType: null, form: 50, fatigue: 10, injured: false }));
const DISTRIBUTION = {
  enabled: true, race_v3_enabled: false, season: { id: "s1", number: 1 }, currentDay: 24, focusDay: 24,
  timeline: { totalDays: 60, currentDay: 24, days: Array.from({ length: 60 }, (_, i) => ({ day: i + 1, dateText: null, terrain: "flat", hasMyRace: i === 23 })) },
  columns: [{
    id: "race-a", name: "Tour Belge", race_class: "ProSeries", race_type: "single", stages: 1, status: "scheduled",
    window: { start: 1, end: 1 }, bindingWindow: { start: 1, end: 1 }, size: { min: 6, max: 6 }, withdrawn: false,
    counts: { selected: 1, target: 6 }, riders: RIDERS,
    selection: { rider_ids: ["r0"], captain_id: "r0", sprint_captain_id: null, hunter_id: null, is_auto_filled: true },
  }],
  bindingMap: { r0: ["race-a"] },
};

async function openPlanning(page: Page) {
  await page.clock.setFixedTime(new Date(NOW));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/races/distribution**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const preview = request.url().includes("clear-preview");
    return json(route, preview ? { ok: true, races: [{ id: "race-a", name: "Tour Belge", startAt: Date.parse(NOW) + 15_120_000 }] } : DISTRIBUTION);
  });
  await login(page);
  await page.goto("/planning");
  return page.getByTestId("race-hub-board").getByRole("button", { name: "Ryd alt" });
}

for (const [how, ring] of [["mus", false], ["tastatur", true]] as const) {
  test(`Ryd alt åbnet med ${how}: den sikre knap har fokus ${ring ? "med" : "uden"} ring`, async ({ page }) => {
    const clearAll = await openPlanning(page);
    await expect(clearAll).toBeVisible();
    if (how === "mus") await clearAll.click();
    else { await clearAll.focus(); await page.keyboard.press("Enter"); }
    const keep = page.getByRole("dialog").getByRole("button", { name: "Behold min trup" });
    await expect(keep).toBeFocused();
    await expect(keep).toHaveCSS("outline-style", ring ? "solid" : "none");
  });
}
