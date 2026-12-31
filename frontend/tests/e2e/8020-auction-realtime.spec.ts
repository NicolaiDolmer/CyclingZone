import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, TEST_TEAM, RIVAL_TEAM, AUCTIONS, json, evidenceShotPath, waitForStableSnapshotTarget } from "./fixtures.js";
import { openAuctionBidScope, isPhoneViewport, openAuctionSheet } from "./auctionBidScope.ts";
import { mockAuctionChannel } from "./auctionChannelMock.ts";
import type { Page } from "@playwright/test";

const NOW = "2026-11-12T12:00:00Z";
// The join read is spread over 0.5-3.5 s, and Playwright's WebKit can align page timers to whole seconds,
// both for the read and for the render after it. Measured: up to 4.9 s, so the default 5 s is too tight.
const RECOVERY = { timeout: 10_000 };
async function finishFirstJoin(page: Page, live: Awaited<ReturnType<typeof mockAuctionChannel>>) {
  // The initial join read is independent of the delta whose request budget is measured below.
  const [response, team] = await Promise.all([page.waitForResponse(reply => {
    const url = new URL(reply.url());
    return url.pathname === "/rest/v1/auctions" && (url.searchParams.get("select") ?? "").includes("seller:")
      && reply.request().method() === "GET";
  }), page.waitForResponse(reply => {
    const url = new URL(reply.url());
    return url.pathname === "/rest/v1/teams" && url.searchParams.has("user_id") && reply.request().method() === "GET";
  }), live.confirm()]);
  await Promise.all([response.finished(), team.finished()]);
  await expect(page.locator("main header .cz-skeleton-static")).toHaveCount(0);
}

for (const ownBid of [false, true]) {
  test(`#10064 catch-up keeps the row, scroll position and unsent bid (${ownBid ? "with participation" : "no participation"})`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(NOW));
    await installNetworkMocks(page);
    await stabilizePage(page);
    const live = await mockAuctionChannel(page, new Date(NOW), { holdJoin: true });
    const rows = Array.from({ length: 32 }, (_, i) => ({
      ...AUCTIONS[0], id: `catch-up-${i}`, rider_id: `catch-up-rider-${i}`,
      current_price: 100000, calculated_end: new Date(Date.parse(NOW) + (3600 + i) * 1000).toISOString(),
      seller_team_id: RIVAL_TEAM.id, seller: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name },
      current_bidder_id: RIVAL_TEAM.id, current_bidder: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name },
      is_youth: false, status: "active", rider: { ...AUCTIONS[0].rider, id: `catch-up-rider-${i}`, team_id: RIVAL_TEAM.id },
    }));
    await page.route("**/rest/v1/auctions?**", route => json(route,
      new URL(route.request().url()).searchParams.has("current_bidder_id") ? [] : rows));
    await page.route("**/rest/v1/auction_bids?**", route => {
      const url = new URL(route.request().url());
      if (url.searchParams.has("team_id")) return json(route, ownBid ? [{ auction_id: rows[20]!.id, amount: 90000 }] : []);
      return route.fallback();
    });
    await page.route("**/api/auctions/*/bid", route => json(route, { ok: true }));
    await page.goto("/auctions?tab=all");
    await page.locator('[data-auction-row="catch-up-20"]:visible').evaluate(el => el.scrollIntoView({ block: "center" }));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const sheet = await openAuctionSheet(page, rows[20]!.id);
    await expect(sheet).toContainText("100.000");
    const bid = sheet.getByTestId("auction-sheet-bid-input");
    await bid.fill("175000");
    await bid.blur();
    const draft = await bid.inputValue();
    expect(draft.replace(/\D/g, "")).toBe("175000");
    const rowOrder = () => page.locator("[data-auction-row]:visible").evaluateAll(items => items.map(el => el.getAttribute("data-auction-row")));
    const before = await rowOrder();
    expect(before).toContain(rows[20]!.id);
    const scroll = await page.evaluate(() => window.scrollY);

    const reads: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      const table = url.pathname.split("/").pop();
      if (!url.pathname.startsWith("/rest/v1/") || !table || !["auctions", "auction_bids", "riders", "auction_proxy_bids", "rider_watchlist"].includes(table)) return;
      if (request.method() === "GET" || request.method() === "HEAD") reads.push(table);
    });
    rows[20] = { ...rows[20]!, current_price: 135000 };
    await live.confirm();
    await expect(sheet).toContainText("135.000", RECOVERY);
    await expect(page.locator("main header .cz-skeleton-static")).toHaveCount(0);
    await expect(bid).toHaveValue(draft);
    expect(await rowOrder()).toEqual(before);
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
    const expected = ["auction_bids", "auction_proxy_bids", "auction_proxy_bids", "auctions", "auctions", "rider_watchlist", "riders"];
    if (ownBid) expected.unshift("auction_bids");
    expect(reads.sort()).toEqual(expected);

    await sheet.getByRole("button", { name: "Byd", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Bekræft bud" });
    const sent = page.waitForRequest(request => request.method() === "POST" && /\/api\/auctions\/[^/]+\/bid$/.test(new URL(request.url()).pathname));
    await confirm.getByRole("button", { name: "Byd", exact: true }).click();
    const request = await sent;
    expect(new URL(request.url()).pathname).toBe(`/api/auctions/${rows[20]!.id}/bid`);
    expect(request.postDataJSON()).toMatchObject({ amount: 175000 });
  });
}

test("#10064 a reconnect leaves bids open and keeps the last balance until the new one is complete", async ({ page }) => {
  await page.clock.install({ time: new Date(NOW) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
  const live = await mockAuctionChannel(page, new Date(NOW), { holdJoin: true });
  const base = { ...AUCTIONS[0], status: "active", calculated_end: "2026-11-12T13:00:00Z",
    seller_team_id: RIVAL_TEAM.id, seller: RIVAL_TEAM, rider: { ...AUCTIONS[0].rider, team_id: RIVAL_TEAM.id } };
  const won = { ...base, id: "missed-win", rider_id: "won-rider", current_price: 150000,
    current_bidder_id: TEST_TEAM.id, current_bidder: TEST_TEAM, rider: { ...base.rider, id: "won-rider" } };
  const remaining = { ...won, id: "other-reservation", rider_id: "remaining-rider", current_price: 50000,
    rider: { ...base.rider, id: "remaining-rider" } };
  const target = { ...base, id: "new-bid", rider_id: "target-rider", current_price: 100000,
    current_bidder_id: RIVAL_TEAM.id, current_bidder: RIVAL_TEAM, rider: { ...base.rider, id: "target-rider" } };
  const releaseList = Promise.withResolvers<void>();
  const releaseReservation = Promise.withResolvers<void>();
  let purchased = false;
  let listHeld = false;
  let reservationHeld = false;
  await page.route("**/rest/v1/auctions?**", async route => {
    const reservation = new URL(route.request().url()).searchParams.has("current_bidder_id");
    if (purchased) {
      if (reservation) { reservationHeld = true; await releaseReservation.promise; }
      else { listHeld = true; await releaseList.promise; }
    }
    const leads = purchased ? [remaining] : [won, remaining];
    return json(route, reservation ? leads : [...leads, target]);
  });
  await page.route("**/rest/v1/auction_proxy_bids?**", route => json(route, purchased ? [] : [
    { auction_id: won.id, max_amount: 300000, auction: { status: "active" } },
  ]));
  await page.route(url => url.pathname === "/rest/v1/teams" && url.searchParams.has("user_id"),
    route => json(route, { ...TEST_TEAM, balance: purchased ? 350000 : 500000 }));
  await page.route("**/api/auctions/new-bid/bid", route => json(route, { error: "insufficient_balance" }, 400));
  const balance = page.locator("main header");
  const sidebar = page.locator("aside.bg-cz-sidebar").filter({ visible: true });

  await page.goto("/auctions?tab=all");
  await expect(page.locator('[data-auction-row="new-bid"]:visible')).toBeVisible();
  await finishFirstJoin(page, live);
  await expect(balance).toContainText("150.000 CZ$ til rådighed");
  await expect(sidebar).toContainText("150.000 CZ$ til rådighed");
  try {
    await live.disconnect();
    await live.confirm(() => { purchased = true; });
    await page.clock.runFor(13_000);
    await expect.poll(() => listHeld).toBe(true);
    await expect(balance).toContainText("150.000 CZ$ til rådighed");
    const sheet = await openAuctionSheet(page, target.id);
    const bid = sheet.getByTestId("auction-sheet-bid-input");
    await bid.fill("200000");
    await bid.blur();
    await sheet.getByRole("button", { name: "Byd", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Bekræft bud" });
    const sent = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/api/auctions/new-bid/bid"));
    await confirm.getByRole("button", { name: "Byd", exact: true }).click();
    expect((await sent).postDataJSON()).toMatchObject({ amount: 200000 });

    releaseList.resolve();
    await expect.poll(() => reservationHeld).toBe(true);
    await expect(balance).toContainText("150.000 CZ$ til rådighed");
    await expect(sidebar).toContainText("150.000 CZ$ til rådighed");
    releaseReservation.resolve();
    await expect(balance).toContainText("300.000 CZ$ til rådighed");
    await expect(sidebar).toContainText("300.000 CZ$ til rådighed");
  } finally {
    releaseList.resolve();
    releaseReservation.resolve();
  }
});

for (const width of [375, 1440]) {
  test(`#8020 committed closing-seconds delta reaches price and countdown before 400ms at ${width}px`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(NOW));
    await page.setViewportSize({ width, height: 900 });
    await installNetworkMocks(page); await stabilizePage(page);
    const live = await mockAuctionChannel(page, new Date(NOW), { holdJoin: true });
    const initial = { ...AUCTIONS[0], id: "auction-realtime-8020", current_price: 100000,
      calculated_end: "2026-11-12T12:00:05Z", status: "active", current_bidder_id: RIVAL_TEAM.id,
      current_bidder: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name }, seller_team_id: RIVAL_TEAM.id,
      seller: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name }, rider: { ...AUCTIONS[0].rider, team_id: RIVAL_TEAM.id },
    };
    let rows = [initial];
    await page.route("**/rest/v1/auctions?**", route => json(route, rows));
    // #8290 (installed after routeWebSocket so it wraps the mock socket): the 350 ms guard measures the app,
    // from the realtime message arriving in the browser to the DOM showing it, never the test harness.
    // The watch is armed and awaited BEFORE the send, and the DOM watch starts synchronously inside the
    // socket's own message dispatch (our listener is registered in the constructor, so it runs before
    // the app's onmessage). An earlier version armed the watch with an un-awaited evaluate: under CI load
    // it landed after the DOM had already changed and then waited for the next unrelated mutation (the
    // 1 s countdown tick), which is the 700-1000 ms that failed CI while the app itself took tens of ms.
    // page.clock.setFixedTime only freezes Date; timers and performance.now keep running in real time
    // (its fake performance drops performance.mark entries, so in-page timing reads performance.now()).
    await page.addInitScript(() => {
      type Watch = { marker: string; id: string; kind: "closing" | "removed"; receivedAt?: number; changedAt?: number; staleRing?: boolean };
      let armed: Watch | undefined;
      const done = (watch: Watch) => {
        const rows = [...document.querySelectorAll(`[data-auction-row="${watch.id}"]`)];
        const row = rows.find(el => el.getBoundingClientRect().height > 0);
        if (watch.kind === "removed") return rows.length === 0;
        const price = !!row?.textContent?.includes("125.000"), ring = !!row?.querySelector('[role="timer"]');
        // #8290 root cause: the new price used to commit while the closing ring stayed one more render pass
        // (the countdown read the new end in a passive effect). Any observed DOM state with both is a regression.
        if (price && ring) watch.staleRing = true;
        return price && !ring;
      };
      const start = (watch: Watch) => {
        watch.receivedAt = performance.now();
        const observer = new MutationObserver(() => {
          if (watch.changedAt === undefined && done(watch)) { watch.changedAt = performance.now(); observer.disconnect(); }
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      };
      const Native = window.WebSocket;
      Reflect.set(window, "WebSocket", class extends Native {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args);
          this.addEventListener("message", event => {
            if (armed && armed.receivedAt === undefined && typeof event.data === "string" && event.data.includes("postgres_changes") && event.data.includes(armed.marker)) start(armed);
          });
        }
      });
      Reflect.set(window, "__rtArm", (watch: Watch) => { armed = watch; });
      Reflect.set(window, "__rtResult", () => armed && armed.receivedAt !== undefined && armed.changedAt !== undefined
        ? { visible: true, elapsed: armed.changedAt - armed.receivedAt, staleRing: armed.staleRing === true } : null);
    });
    const reads: Array<{method: string; path: string}> = [];
    let observing = false;
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      // #8290: /api/feature-flags is viewer config, never auction or money data. Its startup fetches are
      // driven by auth events (the rider-name icon re-asks on onAuthStateChange's initial session), so on a
      // loaded runner the last pair can land after the window opens. A realtime delta never triggers it.
      if (observing && request.method() !== "OPTIONS" && path !== "/api/feature-flags" && (path.startsWith("/rest/v1/") || path.startsWith("/api/"))) reads.push({ method: request.method(), path });
    });
    await page.goto("/auctions?tab=all");
    const row = page.locator('[data-auction-row="auction-realtime-8020"]:visible').first();
    await expect(row).toBeVisible(); await expect(row.getByRole("timer")).toContainText("0:05");
    await finishFirstJoin(page, live);
    await waitForStableSnapshotTarget(page);
    observing = true;
    // Elapsed = browser receives the realtime message -> DOM shows the change, both read in the page.
    // The 5 s poll ceiling only keeps a genuine failure from hanging; the guard is the 350 ms assertion.
    const arm = (kind: "closing" | "removed", marker: string) =>
      page.evaluate(watch => (Reflect.get(window, "__rtArm") as (w: unknown) => void)(watch), { id: initial.id, kind, marker });
    const finish = async () => {
      const read = () => page.evaluate(() => (Reflect.get(window, "__rtResult") as () => { visible: boolean; elapsed: number; staleRing: boolean } | null)());
      await expect.poll(read, { timeout: 5000 }).not.toBeNull();
      return (await read()) ?? { visible: false, elapsed: Number.POSITIVE_INFINITY, staleRing: false };
    };
    await arm("closing", '"current_price":125000');
    rows = [{ ...initial, current_price: 125000, calculated_end: "2026-11-12T12:02:00Z" }];
    await live.send("UPDATE", { id: initial.id, current_price: 125000, calculated_end: rows[0].calculated_end });
    const result = await finish();
    expect(result.visible).toBe(true); expect(result.elapsed).toBeLessThan(350);
    expect(result.staleRing, "price and closing ring must leave the stale state in the same commit").toBe(false);
    await page.waitForTimeout(500); expect(reads).toEqual([]);
    await arm("removed", '"status":"completed"');
    rows = [];
    await live.send("UPDATE", { id: initial.id, status: "completed", current_bidder_id: RIVAL_TEAM.id });
    const removed = await finish();
    expect(removed.visible).toBe(true); expect(removed.elapsed).toBeLessThan(350);
    await page.waitForTimeout(500); expect(reads).toEqual([]);
    await live.send("INSERT", { id: "unrelated-bid", auction_id: "unrelated", team_id: RIVAL_TEAM.id, amount: 100, bid_time: NOW }, "auction_bids");
    await page.waitForTimeout(500); expect(reads).toEqual([]);
    await test.info().attach("realtime-closing-proof", { body: JSON.stringify({ width, closesInSeconds: 5, extensionSeconds: 120, visibleMs: result.elapsed, resourceReads: reads.length, myTeam: TEST_TEAM.id }), contentType: "application/json" });
  });
}


test("#8020 own settlement removes the row but waits for fresh money reads before another bid", async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW)); await page.setViewportSize({ width: 375, height: 900 });
  await installNetworkMocks(page); await stabilizePage(page);
  const live = await mockAuctionChannel(page, new Date(NOW), { holdJoin: true });
  const base = { ...AUCTIONS[0], status: "active", calculated_end: "2026-11-12T12:05:00Z", seller_team_id: RIVAL_TEAM.id, seller: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name } };
  const own = { ...base, id: "own-settles-a", rider_id: "own-settles-rider", current_price: 50000, current_bidder_id: TEST_TEAM.id, current_bidder: { id: TEST_TEAM.id, name: TEST_TEAM.name }, rider: { ...AUCTIONS[0].rider, id: "own-settles-rider", team_id: RIVAL_TEAM.id } };
  const other = { ...base, id: "other-b", rider_id: "other-rider", current_price: 100000, current_bidder_id: RIVAL_TEAM.id, current_bidder: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name }, rider: { ...AUCTIONS[0].rider, id: "other-rider", team_id: RIVAL_TEAM.id } };
  let rows = [own, other]; let holding = false, teamHeld = false, snapshotHeld = false;
  const settledBalance = 410000;
  let release!: () => void; const fresh = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/rest/v1/auctions?**", async route => {
    if (route.request().method() !== "GET") return route.fallback();
    const bidder = new URL(route.request().url()).searchParams.get("current_bidder_id");
    if (holding) {
      if (!bidder) snapshotHeld = true;
      await fresh;
    }
    return json(route, bidder ? rows.filter(row => bidder === `eq.${row.current_bidder_id}`) : rows);
  });
  await page.route("**/rest/v1/teams?**", async route => {
    if (route.request().method() !== "GET" || !new URL(route.request().url()).searchParams.has("user_id")) return route.fallback();
    if (holding) { teamHeld = true; await fresh; }
    return json(route, { ...TEST_TEAM, balance: holding ? settledBalance : 500000 });
  });
  let posts = 0;
  let postedAmount = 0;
  await page.route("**/api/auctions/other-b/bid", route => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    postedAmount = route.request().postDataJSON().amount;
    rows = [{ ...other, current_price: postedAmount, current_bidder_id: TEST_TEAM.id, current_bidder: { id: TEST_TEAM.id, name: TEST_TEAM.name } }];
    return json(route, { ok: true });
  });
  await page.goto("/auctions?tab=all");
  const ownRow = page.locator('[data-auction-row="own-settles-a"]:visible');
  const otherRow = page.locator('[data-auction-row="other-b"]:visible');
  await expect(ownRow).toBeVisible(); await expect(otherRow).toBeVisible();
  await finishFirstJoin(page, live);
  try {
    rows = [other]; holding = true;
    await live.send("UPDATE", { id: own.id, status: "completed", current_bidder_id: null, seller_team_id: null });
    await expect(page.locator('[data-auction-row="own-settles-a"]')).toHaveCount(0);
    await expect.poll(() => teamHeld && snapshotHeld).toBe(true);
    await expect(page.locator("main header .cz-skeleton-static")).toBeVisible();
    await page.screenshot({ path: evidenceShotPath("pr-screens/8020-own-settlement-pending.png"), fullPage: true });
    // #9011: paa telefon ligger budgivningen i bundarket bag raekkens ···.
    const scope = await openAuctionBidScope(page, "other-b");
    const bid = scope.getByRole("button", { name: "Byd", exact: true });
    await bid.click();
    const confirm = page.getByRole("dialog").filter({ hasNot: page.getByTestId("auction-sheet") });
    await confirm.getByRole("button").last().click();
    // Mens pengene genlaeses, kan der ikke bydes igen: bekraeftelsen er optaget,
    // og paa telefon er bundarket skjult saa laenge (#9011).
    await expect(confirm.getByRole("button").last()).toBeDisabled();
    if (isPhoneViewport(page)) await expect(page.getByTestId("auction-sheet")).toHaveCount(0);
    else await expect(bid).toBeDisabled();
    expect(posts).toBe(0);
    release();
    await expect.poll(() => posts).toBe(1);
    const format = new Intl.NumberFormat("da-DK");
    await expect(page.locator("main header")).toContainText(`${format.format(settledBalance - postedAmount)} CZ$ til rådighed`);
    await expect(page.locator("main header")).toContainText(`${format.format(postedAmount)} CZ$ låst i bud`);
    await expect(page.locator("main header .cz-skeleton-static")).toHaveCount(0);
    await page.screenshot({ path: evidenceShotPath("pr-screens/8020-own-settlement-confirmed.png"), fullPage: true });
  } finally { release(); }
});
