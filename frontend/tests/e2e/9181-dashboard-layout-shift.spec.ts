import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, TEST_TEAM, TEST_USER } from "./fixtures.js";

// #9181: the dashboard is shown after at most 1.5 s, even when "Today's stages"
// and the squad-selection check have not answered yet. On a slow connection:
//   - the strip reserved a card while it loaded and vanished on a day without
//     stages, so the whole page moved ~270 px up (0.12 computer, 0.22 phone);
//   - "Pick your race team" arrived after the page was shown and pushed
//     everything below it 65 px down (0.11 computer).
// The device now remembers the last answers for the team and only reserves room
// where the answer usually is "yes". This guard replays a returning player on a
// day without stages whose squad was missing last time, with both answers
// landing after the 1.5 s budget, and fails when the page content moves.
// The sidebar's own shifts belong to the menu track (#9153) and are not counted.

test.skip(({ browserName }) => browserName === "webkit", "WebKit has no layout-shift entries");

type Shift = { value: number; hadRecentInput: boolean; sources: Array<{ sidebar: boolean; card: string | null; label: string }> };

// The main grid's auctions/transfers row sits below the fold and loads on its own;
// its small rest (~0.014 on a computer) is not what this guard is about. Leaving it
// out keeps the 0.02 budget a real margin: the bug this guards against moved the
// page by 0.12-0.23.
const OWN_FETCH_ROWS = new Set(["auctions", "transfers"]);
const counts = (source: Shift["sources"][number]) => !source.sidebar && !OWN_FETCH_ROWS.has(source.card ?? "");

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
// Both answers land well after the page's 1.5 s budget.
const LATE = /race_stage_schedule|\/api\/races\/[^/]+\/selection/;
const LATE_EXTRA_MS = 1500;

async function openDashboard(page: Page) {
  await page.clock.setFixedTime(new Date("2026-11-11T12:00:00Z"));
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: LIVE_FLAGS, ...LIVE_FLAGS }));
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname.startsWith("/rest/v1/"),
    async (route) => {
      const url = route.request().url();
      await new Promise((resolve) => setTimeout(resolve, delayFor(url) + (LATE.test(url) ? LATE_EXTRA_MS : 0)));
      await route.fallback();
    },
  );
  await page.addInitScript(([user, teamId]) => {
    localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00Z" }));
    localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({ access_token: "e2e-access-token", refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1794402000, user }));
    // A returning player: no stages today last time, a missing squad last time.
    // Seeded once, so the page's own answer is what a reload would read.
    if (!sessionStorage.getItem("cz-9181-seeded")) {
      sessionStorage.setItem("cz-9181-seeded", "1");
      localStorage.setItem("cz_dashboard_reserve_9181", JSON.stringify({ teamId, day: "2026-11-11", stages: false, squad: true }));
    }
    const shifts: unknown[] = [];
    (window as unknown as { __czShifts: unknown[] }).__czShifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as Array<{
        value: number; hadRecentInput: boolean; sources?: Array<{ node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }>;
      }>) {
        shifts.push({
          value: entry.value,
          hadRecentInput: entry.hadRecentInput,
          sources: (entry.sources ?? []).map((source) => {
            const element = source.node instanceof Element ? source.node : source.node?.parentElement ?? null;
            return {
              sidebar: Boolean(element?.closest("aside")),
              card: element?.closest("[data-dashboard-card]")?.getAttribute("data-dashboard-card") ?? null,
              label: `${element?.tagName.toLowerCase() ?? "#text"} "${(element?.textContent ?? "").trim().slice(0, 40)}" dy=${Math.round(source.currentRect.y - source.previousRect.y)}`,
            };
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  }, [TEST_USER, TEST_TEAM.id] as const);
  await page.goto("/dashboard");
}

for (const viewport of [{ name: "phone", width: 390, height: 844 }, { name: "computer", width: 1440, height: 900 }]) {
  test(`#9181: the dashboard stays still when today's stages and the squad check answer late (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openDashboard(page);
    // The squad check answers "missing" in the mocks, so the real card replaces its reserved place.
    await expect(page.getByTestId("team-selection-cta")).toBeVisible({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1500);
    const shifts = await page.evaluate(() => (window as unknown as { __czShifts: Shift[] }).__czShifts);
    const content = shifts.filter((shift) => !shift.hadRecentInput && shift.sources.some(counts));
    const total = content.reduce((sum, shift) => sum + shift.value, 0);
    const report = content.map((shift) => `${shift.value.toFixed(4)}: ${shift.sources.map((source) => source.label).join(" | ")}`).join("\n");
    expect(total, `page content moved after it was shown:\n${report}`).toBeLessThanOrEqual(0.02);
    // A day without stages never shows the strip, not even as a placeholder.
    await expect(page.locator('[data-dashboard-card="todayStages"] section, [data-dashboard-card="todayStages"] > *')).toHaveCount(0);
  });
}
