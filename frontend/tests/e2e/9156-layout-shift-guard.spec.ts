import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, TEST_USER } from "./fixtures.js";

// #9156 (owner 4/12): "Mit hold" and "Daglig træning" jumped while they loaded.
// Measured with PerformanceObserver('layout-shift'):
//   - Mit hold: the "N of your riders are on auction" line arrived after the page
//     was shown and pushed the tabs and the squad table 56 px down.
//   - Daglig træning (phone): the gold button above the tabs depended on the
//     roster and arrived after it, 56 px. With a locked day the Train now note
//     arrived after first paint, 27 px (desktop).
// Every API answer is delayed by a fixed, path-dependent amount, so the answers
// land in a realistic, staggered order instead of all at once from the mocks.
// The guard fails when the tabs or the table move at all, and when the page's
// CLS passes Google's "good" line (0.1). The sidebar's own shifts belong to the
// menu track (#9153) and are reported separately in the failure message.

// WebKit (Safari) has no Layout Instability API, so there is nothing to measure there.
test.skip(({ browserName }) => browserName === "webkit", "WebKit has no layout-shift entries");

type ShiftSource = { sidebar: boolean; anchor: boolean; dy: number; label: string };
type Shift = { value: number; hadRecentInput: boolean; sources: ShiftSource[] };

function delayFor(url: string) {
  let hash = 0;
  for (const char of url.replace(/[?].*/, "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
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
              anchor: Boolean(element && (element.matches(anchors) || element.closest(anchors) || element.querySelector(anchors))),
              dy: Math.round(source.currentRect.y - source.previousRect.y),
              label: `${element?.tagName.toLowerCase() ?? "#text"} "${(element?.textContent ?? "").trim().slice(0, 40)}"`,
            };
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function openSignedIn(page: Page, path: string, extraRoutes?: (page: Page) => Promise<unknown>) {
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

const CASES = [
  { name: "Mit hold", path: "/team", ready: (page: Page) => expect(page.getByRole("tablist")).toBeVisible() },
  { name: "Daglig træning", path: "/training", ready: (page: Page) => expect(page.getByRole("tablist").first()).toBeVisible() },
];

for (const { name, path, ready } of CASES) {
  test(`#9156: ${name} keeps its tabs and table still while it loads`, async ({ page }) => {
    await openSignedIn(page, path);
    await ready(page);
    const { total, anchorMoves, report } = summarize(await settledShifts(page));
    expect(anchorMoves, `tabs or table moved after first paint:\n${report}`).toEqual([]);
    expect(total, `CLS over 0.1:\n${report}`).toBeLessThanOrEqual(0.1);
  });
}

test("#9156: Daglig træning stays still when the Train now check says the day is decided", async ({ page }) => {
  await openSignedIn(page, "/training", (target) => target.route("**/api/training/train-now**", async (route) => {
    // Slower than every other answer: the case that used to land after first paint.
    await new Promise((resolve) => setTimeout(resolve, 900));
    await json(route, { enabled: true, available: false, locked: true, settled: false, tickDate: "2026-11-11", todayRaces: [], instant: true });
  }));
  await expect(page.getByRole("tablist").first()).toBeVisible();
  const { total, anchorMoves, report } = summarize(await settledShifts(page));
  expect(anchorMoves, `tabs or table moved after first paint:\n${report}`).toEqual([]);
  expect(total, `CLS over 0.1:\n${report}`).toBeLessThanOrEqual(0.1);
});
