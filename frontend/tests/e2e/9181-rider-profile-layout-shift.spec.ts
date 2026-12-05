import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, RIDERS, TEST_USER } from "./fixtures.js";

// #9181: rider profiles had the worst layout-shift numbers in the field. Three
// things arrived after the profile was shown and pushed it down:
//   - the switcher bar: the squad is fetched only once the rider is known, and
//     the bar appeared 77 px tall above the whole profile;
//   - the world champion jersey and the talent mark in the hero (44-48 px each
//     on a phone), whose shared lookups ran several calls in a row;
//   - the jersey lookup also restarted on every SIGNED_IN, which Supabase sends
//     when the tab gets focus again, so the jersey vanished and came back.
// This guard lets the squad and both lookups answer late and fails when the
// profile content moves after it is shown. Sidebar shifts belong to #9153.

test.skip(({ browserName }) => browserName === "webkit", "WebKit has no layout-shift entries");

type Shift = { value: number; hadRecentInput: boolean; sources: Array<{ sidebar: boolean; label: string }> };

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
const RIDER = RIDERS[0];
const isRoster = (url: URL) =>
  url.pathname === "/rest/v1/riders" && url.searchParams.get("select") === "id,firstname,lastname" && url.searchParams.has("team_id");
// The squad answers long after the profile is shown; the marks a little after.
const LATE_EXTRA_MS = 1500;
const MARKS = /rider_talent_marks|rider_champion_titles/;
const MARKS_EXTRA_MS = 400;

async function openProfile(page: Page) {
  await page.clock.setFixedTime(new Date("2026-11-11T12:00:00Z"));
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: LIVE_FLAGS, ...LIVE_FLAGS }));
  // A squad of two, so the switcher bar has neighbours.
  await page.route(isRoster, (route) => json(route, RIDERS.map((r) => ({ id: r.id, firstname: r.firstname, lastname: r.lastname }))));
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname.startsWith("/rest/v1/"),
    async (route) => {
      const url = new URL(route.request().url());
      const extra = isRoster(url) ? LATE_EXTRA_MS : MARKS.test(url.pathname) ? MARKS_EXTRA_MS : 0;
      await new Promise((resolve) => setTimeout(resolve, delayFor(url.href) + extra));
      await route.fallback();
    },
  );
  await page.addInitScript((user) => {
    localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00Z" }));
    localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({ access_token: "e2e-access-token", refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1794402000, user }));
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
              label: `${element?.tagName.toLowerCase() ?? "#text"} "${(element?.textContent ?? "").trim().slice(0, 40)}" dy=${Math.round(source.currentRect.y - source.previousRect.y)}`,
            };
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  }, TEST_USER);
  await page.goto(`/riders/${RIDER.id}`);
}

for (const viewport of [{ name: "phone", width: 390, height: 844 }, { name: "computer", width: 1440, height: 900 }]) {
  test(`#9181: the rider profile stays still when the squad and the marks answer late (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openProfile(page);
    // The switcher fills in its neighbours once the squad has answered.
    await expect(page.getByText("1 / 2")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("rider-hero-marks")).not.toBeEmpty();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1500);
    const shifts = await page.evaluate(() => (window as unknown as { __czShifts: Shift[] }).__czShifts);
    const content = shifts.filter((shift) => !shift.hadRecentInput && shift.sources.some((source) => !source.sidebar));
    const total = content.reduce((sum, shift) => sum + shift.value, 0);
    const report = content.map((shift) => `${shift.value.toFixed(4)}: ${shift.sources.map((source) => source.label).join(" | ")}`).join("\n");
    expect(total, `profile content moved after it was shown:\n${report}`).toBeLessThanOrEqual(0.02);
  });
}
