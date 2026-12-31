import { test, expect } from "./e2e-base.js";
import { AUCTIONS, RIVAL_TEAM, installNetworkMocks, json, stabilizePage } from "./fixtures.js";
import { mockAuctionChannel } from "./auctionChannelMock.ts";

const NOW = "2026-11-12T12:00:00Z";
const RIDER = "rider-2";
const AUCTION = "profile-catch-up";
// The join read is spread over 0.5-3.5 s, and Playwright's WebKit can align page timers to whole seconds,
// both for the read and for the render after it. Measured: up to 4.9 s, so the default 5 s is too tight.
const RECOVERY = { timeout: 10_000 };

test("#10064 rider recovery works after a failed first timeline and survives channel cleanup", async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await installNetworkMocks(page);
  await stabilizePage(page);
  const live = await mockAuctionChannel(page, new Date(NOW), { channel: `rider-bids-${AUCTION}`, holdJoin: true });
  const row = { ...AUCTIONS[0], id: AUCTION, rider_id: RIDER, current_price: 100000,
    calculated_end: "2026-11-12T13:00:00Z", status: "active", is_youth: false,
    seller_team_id: RIVAL_TEAM.id, seller: RIVAL_TEAM, current_bidder_id: RIVAL_TEAM.id, current_bidder: RIVAL_TEAM };
  const releaseRow = Promise.withResolvers<void>();
  const releaseTimeline = Promise.withResolvers<void>();
  let recovering = false;
  let rowReads = 0;
  let timelineReads = 0;
  await page.route(url => url.pathname === "/rest/v1/auctions" && url.searchParams.get("rider_id") === `eq.${RIDER}`,
    async route => {
      if (!recovering) return json(route, [row]);
      rowReads += 1;
      await releaseRow.promise;
      return json(route, []);
    });
  await page.route(`**/api/riders/${RIDER}/bid-timeline`, async route => {
    if (++timelineReads === 1) return json(route, { error: "fixture_unavailable" }, 503);
    await releaseTimeline.promise;
    return json(route, { auction_id: AUCTION, status: "completed", final_bid: 145000, winner_team_id: RIVAL_TEAM.id });
  });
  try {
    await page.goto(`/riders/${RIDER}?tab=history`);
    const bid = page.getByRole("textbox", { name: "Dit bud i CZ$" });
    await expect(bid).toBeVisible();
    expect(timelineReads).toBe(1);
    await live.confirm(() => { recovering = true; });
    await expect.poll(() => rowReads, RECOVERY).toBe(1);
    await live.send("UPDATE", { id: AUCTION, current_price: 145000, status: "active" });
    releaseTimeline.resolve();
    await live.waitForLeave();
    releaseRow.resolve();
    await expect(bid).toHaveCount(0);
    expect(rowReads).toBe(1);
    expect(timelineReads).toBe(2);
  } finally {
    releaseRow.resolve();
    releaseTimeline.resolve();
  }
});

test("#10064 rider recovery tries again when the corrective read fails", async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await installNetworkMocks(page);
  await stabilizePage(page);
  const live = await mockAuctionChannel(page, new Date(NOW), { channel: `rider-bids-${AUCTION}`, holdJoin: true });
  const row = { ...AUCTIONS[0], id: AUCTION, rider_id: RIDER, current_price: 100000,
    calculated_end: "2026-11-12T13:00:00Z", status: "active", is_youth: false,
    seller_team_id: RIVAL_TEAM.id, seller: RIVAL_TEAM, current_bidder_id: RIVAL_TEAM.id, current_bidder: RIVAL_TEAM };
  const releaseOlder = Promise.withResolvers<void>();
  let recovering = false;
  let rowReads = 0;
  await page.route(url => url.pathname === "/rest/v1/auctions" && url.searchParams.get("rider_id") === `eq.${RIDER}`,
    async route => {
      if (!recovering) return json(route, [row]);
      rowReads += 1;
      if (rowReads === 1) {
        await releaseOlder.promise;
        return json(route, [{ ...row, current_price: 135000 }]);
      }
      if (rowReads === 2) return json(route, { message: "fixture_unavailable" }, 400);
      return json(route, [{ ...row, current_price: 145000 }]);
    });
  await page.route(`**/api/riders/${RIDER}/bid-timeline`, route => json(route, { auction_id: AUCTION, status: "active", bid_timeline: [] }));
  try {
    await page.goto(`/riders/${RIDER}`);
    await expect(page.getByText("100.000 CZ$", { exact: true }).first()).toBeVisible();
    await live.confirm(() => { recovering = true; });
    await expect.poll(() => rowReads, RECOVERY).toBe(1);
    await live.send("UPDATE", { id: AUCTION, current_price: 145000, status: "active" });
    releaseOlder.resolve();
    await expect.poll(() => rowReads).toBe(2);
    // The next attempt waits 10 to 13 seconds.
    await expect(page.getByText("145.000 CZ$", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  } finally {
    releaseOlder.resolve();
  }
});

test("#10064 the rider page reads the bid at once when the network returns", async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await installNetworkMocks(page);
  await stabilizePage(page);
  await mockAuctionChannel(page, new Date(NOW), { channel: `rider-bids-${AUCTION}`, holdJoin: true });
  let price = 100000;
  await page.route(url => url.pathname === "/rest/v1/auctions" && url.searchParams.get("rider_id") === `eq.${RIDER}`,
    route => json(route, [{ ...AUCTIONS[0], id: AUCTION, rider_id: RIDER, current_price: price,
      calculated_end: "2026-11-12T13:00:00Z", status: "active", is_youth: false,
      seller_team_id: RIVAL_TEAM.id, seller: RIVAL_TEAM, current_bidder_id: RIVAL_TEAM.id, current_bidder: RIVAL_TEAM }]));
  await page.route(`**/api/riders/${RIDER}/bid-timeline`, route => json(route, { auction_id: AUCTION, status: "active", bid_timeline: [] }));
  await page.goto(`/riders/${RIDER}`);
  await expect(page.getByText("100.000 CZ$", { exact: true }).first()).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  price = 135000;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // Without the channel, the fallback would wait 5 to 8 seconds.
  await expect(page.getByText("135.000 CZ$", { exact: true }).first()).toBeVisible({ timeout: 4500 });
});

test("#10064 rider catch-up keeps the bid panel, draft, history tab and scroll", async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await installNetworkMocks(page);
  await stabilizePage(page);
  const live = await mockAuctionChannel(page, new Date(NOW), { channel: `rider-bids-${AUCTION}`, holdJoin: true });

  let price = 100000;
  let hold: Promise<void> | undefined;
  let held = 0;
  async function snapshotPrice() {
    const snapshot = price;
    if (hold) {
      held += 1;
      await hold;
    }
    return snapshot;
  }
  const row = { ...AUCTIONS[0], id: AUCTION, rider_id: RIDER, calculated_end: "2026-11-12T13:00:00Z",
    status: "active", is_youth: false, seller_team_id: RIVAL_TEAM.id, seller: RIVAL_TEAM,
    current_bidder_id: RIVAL_TEAM.id, current_bidder: RIVAL_TEAM };
  await page.route(url => url.pathname === "/rest/v1/auctions" && url.searchParams.get("rider_id") === `eq.${RIDER}`,
    async route => json(route, [{ ...row, current_price: await snapshotPrice() }]));
  await page.route(`**/api/riders/${RIDER}/bid-timeline`, async route => json(route, {
    auction_id: AUCTION, status: row.status,
    bid_timeline: [{ amount: await snapshotPrice(), bid_time: NOW, team_id: RIVAL_TEAM.id, team_name: RIVAL_TEAM.name }],
  }));
  await page.route("**/api/auctions/*/bid", route => json(route, { ok: true }));
  await page.goto(`/riders/${RIDER}`);
  const bid = page.getByRole("textbox", { name: "Dit bud i CZ$" });
  const priceLabel = (amount: string) => page.getByText(`${amount} CZ$`, { exact: true }).first();
  await expect(priceLabel("100.000")).toBeVisible();
  const history = page.getByRole("tab", { name: "Historik", exact: true });
  await history.click();
  await expect(history).toHaveAttribute("aria-selected", "true");
  const historyRows = page.getByTestId("rider-transfer-history");
  const historyBid = historyRows.locator(":scope > div").filter({ has: page.getByText("Bud", { exact: true }) });
  await expect(historyBid).toContainText("100.000 CZ$");
  await bid.fill("175000");
  await bid.blur();
  const draft = await bid.inputValue();
  expect(draft.replace(/\D/g, "")).toBe("175000");
  await page.evaluate(() => window.scrollTo(0, 180));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const scroll = await page.evaluate(() => window.scrollY);

  const reads: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (request.method() !== "GET") return;
    if (url.pathname === "/rest/v1/riders" || url.pathname === "/auth/v1/user" || url.pathname.endsWith("/bid-timeline")
      || (url.pathname === "/rest/v1/teams" && url.searchParams.get("select") === "id")
      || (url.pathname === "/rest/v1/auctions" && url.searchParams.has("rider_id"))
      || (["/rest/v1/auction_proxy_bids", "/rest/v1/auction_bids"].includes(url.pathname) && url.searchParams.has("auction_id"))) {
      reads.push(url.pathname);
    }
  });
  price = 135000;
  await live.confirm();
  await expect(priceLabel("135.000")).toBeVisible(RECOVERY);
  await expect(historyBid).toContainText("135.000 CZ$");
  await expect(bid).toHaveValue(draft);
  await expect(history).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  expect(reads.sort()).toEqual([`/api/riders/${RIDER}/bid-timeline`, "/rest/v1/auction_bids", "/rest/v1/auction_proxy_bids", "/rest/v1/auctions"]);

  const delayed = Promise.withResolvers<void>();
  const sendBid = (amount: number) => live.send("INSERT", { id: `bid-${amount}`, auction_id: AUCTION, amount,
    team_id: RIVAL_TEAM.id, bid_time: NOW }, "auction_bids");
  try {
    hold = delayed.promise;
    price = 145000;
    await sendBid(price);
    await expect.poll(() => held).toBe(2);
    hold = undefined;

    price = 150000;
    await sendBid(price);
    await expect(priceLabel("150.000")).toBeVisible();
    await expect(historyBid).toContainText("150.000 CZ$");
    const olderReplies = ["/rest/v1/auction_proxy_bids", "/rest/v1/auction_bids", `/api/riders/${RIDER}/bid-timeline`]
      .map(path => page.waitForResponse(response => new URL(response.url()).pathname === path));
    delayed.resolve();
    await Promise.all(olderReplies.map(async reply => (await reply).finished()));
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(priceLabel("150.000")).toBeVisible();
    await expect(historyBid).toContainText("150.000 CZ$");
    await expect(bid).toHaveValue(draft);
  } finally {
    delayed.resolve();
  }

  await page.getByRole("button", { name: "Afgiv bud" }).click();
  const confirm = page.getByRole("dialog", { name: "Bekræft bud" });
  const sent = page.waitForRequest(request => request.method() === "POST" && /\/api\/auctions\/[^/]+\/bid$/.test(new URL(request.url()).pathname));
  await confirm.getByRole("button", { name: "Byd", exact: true }).click();
  const request = await sent;
  expect(new URL(request.url()).pathname).toBe(`/api/auctions/${AUCTION}/bid`);
  expect(request.postDataJSON()).toMatchObject({ amount: 175000 });
});
