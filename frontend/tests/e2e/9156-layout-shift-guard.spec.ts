import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, RIDERS, TEST_TEAM, TEST_USER } from "./fixtures.js";

// #9156 (owner 4/12): "Mit hold" and "Daglig træning" jumped while they loaded.
// Measured with PerformanceObserver('layout-shift'):
//   - Mit hold: the "N of your riders are on auction" line arrived after the page
//     was shown and pushed the tabs and the squad table 56 px down.
//   - Daglig træning (phone, without R5): the gold button above the tabs depended
//     on the roster and arrived after it, 56 px. With a decided day the Train now
//     note arrived after first paint, 27 px on a computer, 57 px on a phone.
// Every API answer is delayed by a fixed, path-dependent amount, so the answers
// land in a realistic, staggered order instead of all at once from the mocks.
// Each page runs with the mocks' default flags and with every flag the registry
// marks live (docs/FEATURE_REGISTRY.yml), which is the page players get
// (training_page_r5 since 21/11, W1 v2 since 3/12).
// The guard fails when the tabs or the table move at all, and when the page's
// CLS passes Google's "good" line (0.1). The sidebar's own shifts belong to the
// menu track (#9153) and are listed in the failure message.

// WebKit (Safari) has no Layout Instability API, so there is nothing to measure there.
test.skip(({ browserName }) => browserName === "webkit", "WebKit has no layout-shift entries");

type ShiftSource = { sidebar: boolean; anchor: boolean; dy: number; label: string };
type Shift = { value: number; hadRecentInput: boolean; sources: ShiftSource[] };
type Setup = (page: Page) => Promise<unknown>;

// Hashed on the path only, so the order is the same on every port (CI 4173, worktrees others).
function delayFor(url: string) {
  let hash = 0;
  for (const char of new URL(url).pathname) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 120 + (hash % 7) * 90;
}

async function recordShifts(page: Page) {
  await page.addInitScript(() => {
    const shifts: unknown[] = [];
    (window as unknown as { __czShifts: unknown[] }).__czShifts = shifts;
    const anchors = '[role="tablist"], table';
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as Array<{
        value: number; hadRecentInput: boolean;
        sources?: Array<{ node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }>;
      }>) {
        shifts.push({
          value: entry.value,
          hadRecentInput: entry.hadRecentInput,
          sources: (entry.sources ?? []).map((source) => {
            const element = source.node instanceof Element ? source.node : source.node?.parentElement ?? null;
            return {
              sidebar: Boolean(element?.closest("aside")),
              anchor: Boolean(element && (element.matches(anchors) || element.querySelector(anchors))),
              dy: Math.round(source.currentRect.y - source.previousRect.y),
              label: `${element?.tagName.toLowerCase() ?? "#text"} "${(element?.textContent ?? "").trim().slice(0, 40)}"`,
            };
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function openSignedIn(page: Page, path: string, extraRoutes?: Setup) {
  await page.clock.setFixedTime(new Date("2026-11-11T12:00:00Z"));
  await installNetworkMocks(page);
  // Registered after the shared mocks, so Playwright asks these first.
  await extraRoutes?.(page);
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname.startsWith("/rest/v1/"),
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, delayFor(route.request().url())));
      await route.fallback();
    },
  );
  await page.addInitScript((user) => {
    localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00Z" }));
    localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({ access_token: "e2e-access-token", refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1794402000, user }));
  }, TEST_USER);
  await recordShifts(page);
  await page.goto(path);
}

async function settledShifts(page: Page) {
  await page.waitForLoadState("networkidle");
  // Late layout work (fonts, a lazy chunk, a second render) lands within this window.
  await page.waitForTimeout(1500);
  return page.evaluate(() => (window as unknown as { __czShifts: Shift[] }).__czShifts);
}

function summarize(shifts: Shift[]) {
  const counted = shifts.filter((shift) => !shift.hadRecentInput);
  const total = counted.reduce((sum, shift) => sum + shift.value, 0);
  const content = counted.filter((shift) => shift.sources.some((source) => !source.sidebar));
  const anchorMoves = content.flatMap((shift) => shift.sources.filter((source) => !source.sidebar && source.anchor && source.dy !== 0));
  const describe = (list: Shift[]) => list.map((shift) => `${shift.value.toFixed(4)}: ${shift.sources.map((s) => `${s.sidebar ? "[menu] " : ""}${s.label} dy=${s.dy}`).join(" | ")}`).join("\n");
  return { total, anchorMoves, report: describe(counted) };
}

// Every flag the registry marks as live, read at run time so the guard follows prod.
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
const OWN_RIDER = RIDERS.find((rider: { team_id?: string }) => rider.team_id === TEST_TEAM.id);

const withLiveFlags: Setup = (page) => page.route("**/api/feature-flags**", (route) => json(route, { flags: LIVE_FLAGS, ...LIVE_FLAGS }));

// One of the team's own riders is on auction, so the line above the tabs shows
// (seeded here, not borrowed from a mock that ignores the rider filter).
const withOwnAuction: Setup = (page) => page.route("**/rest/v1/auctions**", (route) => {
  if (!new URL(route.request().url()).searchParams.has("rider_id")) return route.fallback();
  return json(route, [{ id: "own-auction-9156", rider_id: OWN_RIDER?.id, current_price: 150000, calculated_end: "2026-11-12T12:00:00Z", status: "active", is_flash: false }]);
});

// The Train now check says the day is decided, slower than every other answer:
// the note it brings used to land after first paint.
// It answers 900 ms after the request in total (the shared delay included), under the
// page's 1.5 s cap with margin, so the page waits for it.
const DECIDED_DAY_ANSWER_MS = 900;
const withDecidedDay: Setup = (page) => page.route("**/api/training/train-now**", async (route) => {
  const remaining = DECIDED_DAY_ANSWER_MS - delayFor(route.request().url());
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, remaining)));
  await json(route, { enabled: true, available: false, locked: true, settled: false, tickDate: "2026-11-11", todayRaces: [], instant: true });
});

const all = (...setups: Setup[]): Setup => async (page) => {
  for (const setup of setups) await setup(page);
};

const CASES: Array<{ name: string; path: string; routes?: Setup }> = [
  { name: "Mit hold", path: "/team", routes: withOwnAuction },
  { name: "Mit hold with live flags", path: "/team", routes: all(withOwnAuction, withLiveFlags) },
  { name: "Daglig træning", path: "/training" },
  { name: "Daglig træning with live flags", path: "/training", routes: withLiveFlags },
  { name: "Daglig træning on a decided day", path: "/training", routes: withDecidedDay },
  { name: "Daglig træning on a decided day with live flags", path: "/training", routes: all(withDecidedDay, withLiveFlags) },
];

test("#9156: the fixtures and the registry give what the guard needs", () => {
  expect(OWN_RIDER, "a rider on the test team").toBeTruthy();
  expect(LIVE_FLAGS.training_page_r5, "training_page_r5 is live in the registry").toBe(true);
});

for (const { name, path, routes } of CASES) {
  test(`#9156: ${name} keeps its tabs and table still while it loads`, async ({ page }) => {
    await openSignedIn(page, path, routes);
    await expect(page.getByRole("tablist").first()).toBeVisible();
    const { total, anchorMoves, report } = summarize(await settledShifts(page));
    expect(anchorMoves, `tabs or table moved after first paint:\n${report}`).toEqual([]);
    expect(total, `CLS over 0.1:\n${report}`).toBeLessThanOrEqual(0.1);
  });
}
