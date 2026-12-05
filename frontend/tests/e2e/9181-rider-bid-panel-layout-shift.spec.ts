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
];

function answer(route: Route, rows: unknown) {
  const accept = route.request().headers()["accept"] ?? "";
  const list = Array.isArray(rows) ? rows : [rows];
  return json(route, accept.includes("vnd.pgrst.object") ? (list[0] ?? null) : list);
}
// The team's own cap and highest bid answer well after the auction itself.
const OWN_BID_DATA = /\/rest\/v1\/(teams|auction_proxy_bids|auction_bids)$/;
const OWN_BID_EXTRA_MS = 900;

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
      const extra = OWN_BID_DATA.test(url.pathname) ? OWN_BID_EXTRA_MS : 0;
      await new Promise((resolve) => setTimeout(resolve, delayFor(url.href) + extra));
      await route.fallback();
    },
  );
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
