import { readFileSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, RIDERS, TEST_TEAM, TEST_USER } from "./fixtures.js";
import { riderLinkName } from "./lib/rider-link-name.ts";
import { testRiders } from "./lib/riders-standard-table.ts";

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
// (R5 since 21/11, W1 v2 since 3/12).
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

async function openSignedIn(page: Page, path: string, extraRoutes?: Setup, responseDelay = delayFor) {
  await page.clock.setFixedTime(new Date("2026-11-11T12:00:00Z"));
  await installNetworkMocks(page);
  // Registered after the shared mocks, so Playwright asks these first.
  await extraRoutes?.(page);
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname.startsWith("/rest/v1/"),
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, responseDelay(route.request().url())));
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

const RIDER_VIEWPORTS = [
  { width: 390, height: 844, project: "mobile-chromium" },
  { width: 1440, height: 900, project: "desktop-chromium" },
  { width: 1920, height: 1080, project: "desktop-chromium" },
];
const RIDER_LIST_URL = "**/rest/v1/rider_database_riders?*";
const SAVED_FILTERS_URL = "**/api/me/saved-filters";
const SAVED_EXAMPLE = "Prøvefilter";

type RidersReply = number | "error";
type RiderFixture = {
  stable: boolean;
  standard: boolean;
  reply: RidersReply;
  saved: boolean;
  pro?: boolean;
  waitForList?: Promise<void>;
  waitForSaved?: Promise<void>;
  onSavedRequest?: () => void;
};

function riderResponseDelay(url: string) {
  const { pathname } = new URL(url);
  if (pathname === "/api/feature-flags") return 120;
  if (pathname === "/rest/v1/rider_database_riders") return 700;
  if (pathname === "/api/me/saved-filters") return 900;
  return delayFor(url);
}

function riderRoutes(fixture: RiderFixture): Setup {
  return async (page) => {
    const flags = {
      ...LIVE_FLAGS,
      table_rider_database_9329: fixture.standard,
      tanstack_table_9074: true,
    };
    await page.addInitScript((stable) => {
      sessionStorage.setItem("test:riders-layout-9156", stable ? "1" : "0");
    }, fixture.stable);
    await page.route("**/api/feature-flags**", (route) => json(route, { flags }));
    // The returning account picks the standard table before the row response.
    // On a phone the page still selects its existing renderer.
    if (fixture.standard) {
      await page.addInitScript((userId) => {
        localStorage.setItem("cz-table-standard:rider_database", "1");
        localStorage.setItem(`cz-table-standard:rider_database:${userId}`, "1");
      }, TEST_USER.id);
    }
    await page.route("**/api/me/onboarding-progress", (route) => json(route, { steps: [] }));
    await page.route("**/rest/v1/subscriptions**", (route) => json(route, fixture.pro === false ? [] : {
      status: "active",
      current_period_end: "2027-01-18T12:00:00Z",
      last_event_at: "2026-11-01T00:00:00Z",
      is_founder: false,
    }));
    await page.route(SAVED_FILTERS_URL, async (route) => {
      fixture.onSavedRequest?.();
      await fixture.waitForSaved;
      return json(route, {
        available: true,
        filters: fixture.saved ? [{ id: "fixture-9156", name: SAVED_EXAMPLE, filters: { rider_type: "climber" } }] : [],
      });
    });
    await page.route(RIDER_LIST_URL, async (route) => {
      const request = route.request();
      const cors = corsHeaders(request);
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      await fixture.waitForList;
      if (fixture.reply === "error") return json(route, { code: "PGRST205", message: "Test fixture error" }, 404);
      const params = new URL(request.url()).searchParams;
      const allRiders = testRiders(fixture.reply);
      // The phone's default rating sort reads the candidate set, then asks
      // for details for the IDs on the chosen page.
      const idFilter = params.get("id")?.match(/^in\.\((.*)\)$/);
      if (idFilter) {
        const ids = new Set(idFilter[1].split(",").map((id) => id.replaceAll('"', "")));
        return json(route, allRiders.filter((rider) => ids.has(rider.id)));
      }
      const offset = Number(params.get("offset") ?? 0);
      const limit = Number(params.get("limit") ?? allRiders.length);
      const rows = allRiders.slice(offset, offset + limit);
      return route.fulfill({
        status: 200,
        headers: { ...cors, "content-range": rows.length ? `${offset}-${offset + rows.length - 1}/${fixture.reply}` : `*/${fixture.reply}` },
        json: rows,
      });
    });
  };
}

async function riderScreenshot(page: Page, testInfo: TestInfo, stage: string) {
  if (process.env.CZ_9156_SCREENSHOTS !== "1" || page.viewportSize()?.width === 1920) return;
  const buffer = await page.screenshot({
    animations: "disabled",
    style: '[data-tour="riders-list"] [data-testid="riders-saved-filter-slot"], [data-tour="riders-list"] tbody { outline: 2px solid red; outline-offset: -2px; }',
  });
  await testInfo.attach(stage, { body: buffer, contentType: "image/png" });
}

for (const { width, height, project } of RIDER_VIEWPORTS) {
  for (const standard of [true, false]) {
    for (const stable of [false, true]) {
      const variant = `${standard ? "standardkontakt tændt" : "standardkontakt slukket"}, ${stable ? "efter" : "før"}`;
      test(`#9156 Rytterdatabasen ${width}×${height}, ${variant}`, async ({ page }, testInfo) => {
        test.skip(testInfo.project.name !== project, `Measured by the ${project} project`);
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion: "reduce" });
        const listGate = Promise.withResolvers<void>();
        const savedGate = Promise.withResolvers<void>();
        const savedRequest = Promise.withResolvers<void>();
        const calls: Record<string, number> = {};
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (/^\/(api|auth\/v1|rest\/v1)\//.test(path) && request.method() !== "OPTIONS") {
            calls[path] = (calls[path] ?? 0) + 1;
          }
        });
        const fixture = {
          stable, standard, reply: 53, saved: true,
          waitForList: listGate.promise, waitForSaved: savedGate.promise, onSavedRequest: savedRequest.resolve,
        };
        try {
          await openSignedIn(page, "/riders", riderRoutes(fixture), riderResponseDelay);
          const list = page.locator('[data-tour="riders-list"]');
          const table = list.getByRole("table", { name: "Rytterdatabase", exact: true });
          const standardTable = list.locator('[data-table-engine="standard"]');
          await expect(standardTable).toHaveCount(standard && width > 640 ? 1 : 0);
          const body = table.locator("tbody");
          const header = table.locator("thead");
          await expect(body).toBeVisible();
          // Wait for the flag response and its render without tying the before
          // measurement to a selector added by the fix.
          await savedRequest.promise;
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          const pendingBody = await body.evaluate((el) => el.getBoundingClientRect().height);
          await riderScreenshot(page, testInfo, "henter");
          listGate.resolve();
          await expect(body.getByRole("row")).toHaveCount(50);
          const beforeSaved = await header.evaluate((el) => el.getBoundingClientRect().top + scrollY);
          savedGate.resolve();
          await expect(list.getByRole("button", { name: SAVED_EXAMPLE, exact: true })).toBeVisible();
          const { total: cls, report } = summarize(await settledShifts(page));
          const settledBody = await body.evaluate((el) => el.getBoundingClientRect().height);
          const afterSaved = await header.evaluate((el) => el.getBoundingClientRect().top + scrollY);
          const metrics = {
            viewport: { width, height },
            standard,
            stable,
            cls,
            pendingBody,
            settledBody,
            headerShiftFromSavedFilters: afterSaved - beforeSaved,
            pageScreens: await page.evaluate(() => document.documentElement.scrollHeight / innerHeight),
            clicksToLoad: 0,
            calls: Object.values(calls).reduce((sum, count) => sum + count, 0),
            callsByPath: calls,
          };
          await testInfo.attach("prøvemålinger", { body: JSON.stringify(metrics, null, 2), contentType: "application/json" });
          console.log(JSON.stringify(metrics));
          await riderScreenshot(page, testInfo, "indlæst");

          if (stable) {
            expect(pendingBody, "loading body reserves the height of a full page").toBeGreaterThanOrEqual(settledBody * 0.85);
            expect(Math.abs(afterSaved - beforeSaved), "late saved filters keep the table header in place").toBeLessThanOrEqual(2);
            expect(cls, `layout shifts during loading:\n${report}`).toBeLessThan(0.10);
          }
          const riderLink = body.getByRole("link", { name: /Testesen|Prøvdahl|Eksempelgaard|Van der Testenberghe|Demo/ }).first();
          await expect(riderLink).toHaveAttribute("href", /^\/riders\/test-rider-\d+$/);
          const next = page.getByRole("button", { name: "Næste", exact: true });
          await next.click();
          await expect(page).toHaveURL(/[?&]page=2\b/);
          await expect(body.getByRole("row")).toHaveCount(3);
          await expect(next).toBeDisabled();
          if (stable) {
            const columns = list.getByTestId("table-columns-open");
            await columns.click();
            await expect(page.getByRole("dialog")).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(page.getByRole("dialog")).toBeHidden();
            const nameSort = header.getByRole("button", { name: "Rytter", exact: true });
            await nameSort.click();
            await expect(nameSort.locator("..")).toHaveAttribute("aria-sort", "ascending");
            await list.getByRole("button", { name: SAVED_EXAMPLE, exact: true }).click();
            await expect(page).toHaveURL(/[?&]rider_type=climber\b/);
            await expect(page).not.toHaveURL(/[?&]page=2\b/);
          }
        } finally {
          listGate.resolve();
          savedGate.resolve();
        }
      });
    }
  }
}

for (const reply of [3, 0, "error"] as const) {
  test(`#9156 Rytterdatabasen: kompakt ved svar med ${reply}`, async ({ page, isMobile }) => {
    await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    await openSignedIn(page, "/riders?sort=firstname&sort_dir=asc", riderRoutes({
      stable: true, standard: true, reply, saved: false,
    }), riderResponseDelay);
    const list = page.locator('[data-tour="riders-list"]');
    const saveButton = list.getByRole("button", { name: "Gem nuværende filter" });
    await expect(saveButton).toBeVisible();
    const slot = list.getByTestId("riders-saved-filter-slot");
    const slotBounds = await slot.boundingBox();
    expect(slotBounds?.height, "an empty saved list only needs the save control").toBeLessThanOrEqual(57);
    const body = list.getByRole("table", { name: "Rytterdatabase", exact: true }).locator("tbody");
    if (reply === "error") {
      await expect(body.getByRole("button", { name: "Prøv igen" })).toBeVisible();
    } else if (reply === 0) {
      await expect(body.getByRole("button", { name: "Ryd alle filtre" })).toBeVisible();
    } else {
      await expect(body.getByRole("row")).toHaveCount(reply);
    }
    const bounds = await body.boundingBox();
    expect(bounds?.height, "no unused space for a 50-row page").toBeLessThan(300);
  });
}

test("#9156 Rytterdatabasen: ingen reserveret filterrække i Play-appen uden Pro", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Play-app viewport");
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page, "/riders?app=play&sort=firstname&sort_dir=asc", riderRoutes({
    stable: true, standard: true, reply: 3, saved: false, pro: false,
  }), riderResponseDelay);
  await expect(page.getByRole("link", { name: riderLinkName("Alfa Testesen") })).toBeVisible();
  await settledShifts(page);
  const slot = page.getByTestId("riders-saved-filter-slot");
  expect(await slot.evaluate((element) => element.getBoundingClientRect().height)).toBe(0);
});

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
