import { readFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { AUCTIONS, installNetworkMocks, json, RIDERS, TEST_TEAM, TEST_USER } from "./fixtures.js";

// #9181: on a rider with a live auction the market area reserved 132 px while
// it loaded, but the bid panel needs 210-360 px. The auction was fetched only
// after the rider, through four calls in a row (user, auction, team, bids), so
// the panel arrived ~2 s after the profile and pushed the tabs and abilities
// down. The countdown also rendered empty in its first frame and grew a line
// one frame later. The auction row is now fetched together with the rider and
// the panel is drawn in the same frame as the profile. This guard delays the
// team's own bid data and fails if the market area changes height after it is
// first shown. Own riders, free riders and the team's own auction must not
// show another team's buttons first (the team was unknown, so null === null).

test.skip(({ browserName }) => browserName === "webkit", "Layout check runs in Chromium only");

function delayFor(url: string) {
  let hash = 0;
  for (const char of new URL(url).pathname) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 120 + (hash % 7) * 90;
}

function liveFlags(): Record<string, boolean> {
  const registry = readFileSync(new URL("../../../docs/FEATURE_REGISTRY.yml", import.meta.url), "utf8");
  const flags: Record<string, boolean> = {};
  for (const entry of registry.split(/\r?\n(?= {2}- id:)/)) {
    const flag = entry.match(/\n\s+flag:\s*(\w+)/)?.[1];
    if (flag && /\n\s+state:\s*live\b/.test(entry)) flags[flag] = true;
  }
  return flags;
}

const LIVE_FLAGS = liveFlags();
// Labels that must only appear for the right owner.
const DIRECT_OFFER = "Send transfertilbud";
const EXTEND = "Forlæng kontrakt";
const BID_FORM = "Min. bud";

type Scenario = {
  name: string;
  riderId: string;
  /** Replaces the rider row (e.g. a free rider). */
  rider?: Record<string, unknown>;
  /** Replaces the active auctions; [] = no auction. */
  auctions?: Array<Record<string, unknown>>;
  /** The team's own highest bid on the auction (answers late, like the rest of its bid data). */
  myBid?: number;
  /** The team's existing autobid cap on the auction. */
  myCap?: number;
  /** The team row never answers. */
  hangTeam?: boolean;
  /** The profile's first team row answers only after this many ms (past the 10 s ceiling). */
  slowTeamMs?: number;
  /** The rider's auction lookup never answers. */
  hangMarket?: boolean;
  /** The switcher pages through a roster of two: rider-1 and rider-2. */
  pagedRoster?: boolean;
  /** The test's own routes; registered last, so they answer before the shared mocks. */
  routes?: (page: Page) => Promise<void>;
  /** Text that shows the market area is finished. */
  ready: string;
  /** Text the market area must never show, not even for one frame. */
  never: string[];
};

const SCENARIOS: Scenario[] = [
  // rider-2 belongs to the rival team and is on auction in the fixtures.
  { name: "rival auction", riderId: "rider-2", ready: BID_FORM, never: [EXTEND] },
  { name: "own rider", riderId: "rider-1", auctions: [], ready: EXTEND, never: [DIRECT_OFFER, BID_FORM] },
  {
    name: "free rider", riderId: "rider-2", auctions: [],
    rider: { ...RIDERS[1], team_id: null, team: null, pending_team_id: null, pending_team: null },
    ready: "Start auktion", never: [EXTEND, DIRECT_OFFER],
  },
  {
    name: "own auction", riderId: "rider-1",
    auctions: [{ ...AUCTIONS[0], rider_id: "rider-1", rider: RIDERS[0], seller_team_id: TEST_TEAM.id, seller_team: TEST_TEAM, seller: { id: TEST_TEAM.id, name: TEST_TEAM.name } }],
    ready: EXTEND, never: [BID_FORM, DIRECT_OFFER],
  },
  {
    // The team bid earlier and a third team now leads: the "outbid" badge
    // comes with the team's bid data, after the panel itself.
    name: "outbid", riderId: "rider-2", myBid: 60000,
    auctions: [{ ...AUCTIONS[0], current_price: 70000, current_bidder_id: "team-third", current_bidder: { id: "team-third", name: "Third VC" } }],
    ready: "Du er overbudt", never: [EXTEND],
  },
  {
    // An existing autobid cap: the bid form needs it to work out the free
    // balance, so the panel must never show "add a cap" first.
    name: "existing cap", riderId: "rider-2", myCap: 80000,
    ready: "Autobud: max 80.000", never: ["Sæt autobud loft", EXTEND],
  },
];

function answer(route: Route, rows: unknown) {
  const accept = route.request().headers()["accept"] ?? "";
  const list = Array.isArray(rows) ? rows : [rows];
  return json(route, accept.includes("vnd.pgrst.object") ? (list[0] ?? null) : list);
}
// The team's own cap and highest bid answer well after the auction itself.
// The team's cap and highest bid on this auction (filtered by auction_id)
// answer a little after the auction row. The bid form needs them (the cap
// decides the free balance), so the profile waits for them, up to a ceiling.
function isOwnBidData(url: URL) {
  return /\/rest\/v1\/(auction_proxy_bids|auction_bids)$/.test(url.pathname) && url.search.includes("auction_id=eq.");
}
const OWN_BID_EXTRA_MS = 250;

async function openProfile(page: Page, scenario: Scenario) {
  await page.clock.setFixedTime(new Date("2026-11-11T12:00:00Z"));
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: LIVE_FLAGS, ...LIVE_FLAGS }));
  if (scenario.auctions) {
    const auctions = scenario.auctions;
    await page.route("**/rest/v1/auctions**", (route) => {
      if (route.request().url().includes("status=eq.completed")) return route.fallback();
      return answer(route, auctions);
    });
  }
  if (scenario.pagedRoster) {
    await page.route(
      (url) => url.pathname === "/rest/v1/riders" && url.searchParams.get("select") === "id,firstname,lastname" && url.searchParams.has("team_id"),
      (route) => json(route, RIDERS.slice(0, 2).map((rider) => ({ id: rider.id, firstname: rider.firstname, lastname: rider.lastname }))),
    );
  }
  if (scenario.myCap != null) {
    const max_amount = scenario.myCap;
    await page.route("**/rest/v1/auction_proxy_bids**", (route) => {
      if (!route.request().url().includes("auction_id=eq.")) return route.fallback();
      return answer(route, [{ max_amount }]);
    });
  }
  if (scenario.hangMarket) {
    await page.route("**/rest/v1/auctions**", (route) => {
      if (!route.request().url().includes("rider_id=eq.")) return route.fallback();
      return new Promise(() => {});
    });
  }
  if (scenario.hangTeam) await page.route("**/rest/v1/teams**", () => new Promise(() => {}));
  if (scenario.slowTeamMs != null) {
    const wait = scenario.slowTeamMs;
    let first = true;
    // Only the profile's own team read (loadMyTeam); the app shell reads the team too.
    await page.route((url) => url.pathname === "/rest/v1/teams" && url.searchParams.get("select") === "id,balance,division,name", async (route) => {
      if (!first) return route.fallback();
      first = false;
      await new Promise((resolve) => setTimeout(resolve, wait));
      return route.fallback();
    });
  }
  if (scenario.myBid != null) {
    const amount = scenario.myBid;
    await page.route("**/rest/v1/auction_bids**", (route) => {
      if (!route.request().url().includes(`team_id=eq.${TEST_TEAM.id}`)) return route.fallback();
      return answer(route, [{ amount }]);
    });
  }
  if (scenario.rider) {
    const rider = scenario.rider;
    await page.route("**/rest/v1/riders**", (route) => {
      if (!route.request().url().includes(`id=eq.${scenario.riderId}`)) return route.fallback();
      return answer(route, rider);
    });
  }
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname.startsWith("/rest/v1/"),
    async (route) => {
      const url = new URL(route.request().url());
      const extra = isOwnBidData(url) ? OWN_BID_EXTRA_MS : 0;
      await new Promise((resolve) => setTimeout(resolve, delayFor(url.href) + extra));
      await route.fallback();
    },
  );
  if (scenario.routes) await scenario.routes(page);
  await page.addInitScript((user) => {
    localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00Z" }));
    localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({ access_token: "e2e-access-token", refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1794402000, user }));
    // Every distinct height of the market area, frame by frame.
    const heights: Array<{ height: number; busy: string | null }> = [];
    (window as unknown as { __czMarket: typeof heights }).__czMarket = heights;
    // Every text the market area showed, frame by frame.
    const texts: string[] = [];
    (window as unknown as { __czMarketText: typeof texts }).__czMarketText = texts;
    const sample = () => {
      const region = document.querySelector('[data-loading-region="rider-market"]');
      if (region) {
        const height = Math.round(region.getBoundingClientRect().height);
        const last = heights[heights.length - 1];
        if (!last || last.height !== height) heights.push({ height, busy: region.getAttribute("aria-busy") });
        const text = (region as HTMLElement).innerText;
        if (texts[texts.length - 1] !== text) texts.push(text);
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, TEST_USER);
  await page.goto(`/riders/${scenario.riderId}`);
}

for (const scenario of SCENARIOS) for (const viewport of [{ name: "phone", width: 390, height: 844 }, { name: "computer", width: 1440, height: 900 }]) {
  test(`#9181: the market area is drawn with the profile and keeps its height (${scenario.name}, ${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openProfile(page, scenario);
    const market = page.locator('[data-loading-region="rider-market"]');
    await expect(market.getByText(scenario.ready).first()).toBeVisible({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1500);
    const heights = await page.evaluate(() => (window as unknown as { __czMarket: Array<{ height: number; busy: string | null }> }).__czMarket);
    const report = heights.map((entry) => `${entry.height}px busy=${entry.busy}`).join(" -> ");
    // A pixel of sub-pixel rounding while fonts settle is not a shift.
    const sizes = heights.map((entry) => entry.height);
    expect(Math.max(...sizes) - Math.min(...sizes), `market area changed height after it was shown: ${report}`).toBeLessThanOrEqual(2);
    expect(heights[0].busy, `market area started as a placeholder: ${report}`).toBe("false");
    const texts = await page.evaluate(() => (window as unknown as { __czMarketText: string[] }).__czMarketText);
    for (const label of scenario.never) {
      const frame = texts.find((text) => text.includes(label));
      expect(frame, `market area showed "${label}" for another owner: ${JSON.stringify(frame)}`).toBeUndefined();
    }
  });
}

test("#9181: a team request that never answers does not hold the profile back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openProfile(page, { ...SCENARIOS[0], hangTeam: true });
  await expect(page.getByRole("tablist")).toBeVisible({ timeout: 10_000 });
  // The market area keeps its placeholder while the team is unknown ...
  const market = page.locator('[data-loading-region="rider-market"]');
  await expect(market).toHaveAttribute("aria-busy", "true");
  // ... #9213: but not forever. After the 10 s ceiling it shows the auction
  // without the team's own data, so the player can still act without a reload.
  await expect(market).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  await expect(market.getByText(BID_FORM).first()).toBeVisible();
});

test("#9213: a bid on the profile reads the team again, so the free balance is fresh", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The profile's own team read (loadMyTeam) counts the team's leading
  // auctions by squad; no other read on the page asks for exactly that.
  let teamReads = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/rest/v1/auctions" && url.searchParams.get("select") === "is_youth,reservation_squad"
      && url.searchParams.get("current_bidder_id") === `eq.${TEST_TEAM.id}`) teamReads += 1;
  });
  await openProfile(page, {
    ...SCENARIOS[0],
    routes: async (p) => {
      await p.route("**/api/auctions/auction-1/bid", (route) => json(route, { success: true, bid_placed: true, new_price: 55000, warnings: [] }));
    },
  });
  const market = page.locator('[data-loading-region="rider-market"]');
  await expect(market.getByText(BID_FORM).first()).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  const before = teamReads;
  expect(before, "the team was read once when the profile opened").toBeGreaterThan(0);
  await market.getByRole("button", { name: /^(Afgiv bud|Place bid)$/ }).first().click();
  // A bid can ask for confirmation first (large bid, retiring rider).
  const confirm = page.getByRole("dialog").getByRole("button", { name: /^(Byd|Bid|Afgiv bud|Place bid)$/i });
  await confirm.click({ timeout: 2_000 }).catch(() => {});
  await expect.poll(() => teamReads, { message: "the team was not read again after the bid", timeout: 10_000 }).toBeGreaterThan(before);
});

test("#9213: a team that answers after the ceiling reloads the auction with the team's own data", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  // The team has a cap of 80,000 on this auction. Its first team read answers
  // only after the 10 s ceiling, so the panel is first shown without the cap.
  await openProfile(page, { ...SCENARIOS[5], slowTeamMs: 11_000 });
  const market = page.locator('[data-loading-region="rider-market"]');
  await expect(market).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  // When the team arrives, the auction is read again with the team's cap and
  // highest bid; without that the panel kept "add a cap" for the rest of the visit.
  await expect(market.getByText("Autobud: max 80.000").first()).toBeVisible({ timeout: 15_000 });
});

test("#9213: an older team answer that lands after a newer one is not shown", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  // The profile's first team read lands after the ceiling and says the team
  // has a huge sum bound in another auction (no free balance). The read after
  // the bid answers at once: nothing is bound. The old answer must not win.
  let leadingReads = 0;
  let oldAnswered = false;
  let bids = 0;
  const routes = async (p: Page) => {
    await p.route(
      (url) => url.pathname === "/rest/v1/auctions" && url.searchParams.get("select") === "id,current_price,current_bidder_id"
        && url.searchParams.get("current_bidder_id") === `eq.${TEST_TEAM.id}`,
      async (route) => {
        leadingReads += 1;
        if (leadingReads > 1) return json(route, []);
        await new Promise((resolve) => setTimeout(resolve, 16_000));
        await json(route, [{ id: "auction-elsewhere", current_price: 999_000_000_000, current_bidder_id: TEST_TEAM.id }]);
        oldAnswered = true;
      },
    );
    await p.route("**/api/auctions/auction-1/bid", (route) => {
      bids += 1;
      return json(route, { success: true, bid_placed: true, new_price: 55000, warnings: [] });
    });
  };
  await openProfile(page, { ...SCENARIOS[0], routes });
  const market = page.locator('[data-loading-region="rider-market"]');
  await expect(market).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  const bid = async () => {
    await market.getByRole("button", { name: /^(Afgiv bud|Place bid)$/ }).first().click();
    const confirm = page.getByRole("dialog").getByRole("button", { name: /^(Byd|Bid|Afgiv bud|Place bid)$/i });
    await confirm.click({ timeout: 2_000 }).catch(() => {});
  };
  // The bound sum is unknown here, so the server decides (#9213).
  await bid();
  await expect.poll(() => bids, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => leadingReads, { message: "the bid did not read the team again", timeout: 10_000 }).toBeGreaterThan(1);
  await expect.poll(() => oldAnswered, { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(500);
  // The newer answer (nothing bound) stands, so the next bid is sent too.
  await bid();
  await expect.poll(() => bids, { message: "the old team answer blocked the bid as over the balance", timeout: 10_000 }).toBe(2);
});

test("#9181: paging to the next rider reuses the team and shows the market at once", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openProfile(page, { ...SCENARIOS[1], pagedRoster: true });
  const market = page.locator('[data-loading-region="rider-market"]');
  await expect(market.getByText(EXTEND).first()).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  // Start a fresh record, then page to the next rider (a rival's rider).
  await page.evaluate(() => {
    (window as unknown as { __czMarket: unknown[] }).__czMarket.length = 0;
    (window as unknown as { __czMarketText: unknown[] }).__czMarketText.length = 0;
  });
  // From here the team never answers: only the remembered answer can show
  // the next rider's market area.
  await page.route("**/rest/v1/teams**", () => new Promise(() => {}));
  await page.getByRole("button", { name: /M\. Hansen/ }).first().click();
  await expect(page).toHaveURL(/\/riders\/rider-2$/);
  // rider-2 is already traded in the fixtures, so its market area says so.
  await expect(market.getByText(/Rytteren er handlet/).first()).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  const heights = await page.evaluate(() => (window as unknown as { __czMarket: Array<{ height: number; busy: string | null }> }).__czMarket);
  const report = heights.map((entry) => `${entry.height}px busy=${entry.busy}`).join(" -> ");
  expect(heights.some((entry) => entry.busy === "true"), `market area waited for the team again: ${report}`).toBe(false);
  const texts = await page.evaluate(() => (window as unknown as { __czMarketText: string[] }).__czMarketText);
  // The first record is still the previous rider's page, before the click.
  expect(texts[0]).toContain(EXTEND);
  expect(texts.slice(1).find((text) => text.includes(EXTEND)), "the next rider showed the previous rider's own-rider buttons").toBeUndefined();
});

test("#9181: a market lookup that never answers does not hold the profile back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openProfile(page, { ...SCENARIOS[0], hangMarket: true });
  await expect(page.getByRole("tablist")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-loading-region="rider-market"]')).toHaveAttribute("aria-busy", "true");
});
