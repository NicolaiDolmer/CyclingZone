// #9465: de otte flader, der står fast i toppen, skal gå fri af telefonens
// statuslinje, når phone_nav_9465 er tændt. Den gamle topbjælke gav pladsen før.
// Hver flade åbnes i en rigtig browser med 47 px statuslinje (Chromium kan
// efterligne den), siden rulles, og fladens indhold skal stå under de 47 px og
// kunne trykkes. Data er fixtures og preview-prøvedata, ingen rigtige spillere.
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, raceResultsRoute, RIDERS, stabilizePage } from "./fixtures.js";
import { clubMockRoute } from "../../src/preview/clubMock.js";
import { installSurveyRoutes } from "../../src/preview/surveyMock.js";

const TOP = 47;
const RACE_ID = "00000000-0000-4000-8000-000000009465";
const NOW = new Date("2026-11-26T12:00:00Z");

test.skip(({ browserName, isMobile }) => browserName !== "chromium" || !isMobile, "kun Chromium kan efterligne statuslinjen, og fladerne prøves på telefon");

async function answer(page: Page, url: string | RegExp, body: unknown) {
  await page.route(url, (route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, body));
}

async function start(page: Page, context: BrowserContext, flags: Record<string, boolean> = {}) {
  await answer(page, "**/api/feature-flags**", { flags: { sentence_case_8725: true, phone_nav_9465: true, ...flags } });
  await login(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: TOP, bottom: 34 } } as never);
}

/** Statuslinjens stribe er på siden, og intet i fladen, man skal kunne læse eller trykke på, ligger under den. */
async function expectClear(page: Page, surface: Locator) {
  await expect(surface).toBeVisible();
  expect((await page.locator("[data-phone-status-strip]").boundingBox())!.height).toBe(TOP);
  const covered = await surface.evaluate((el, top) => {
    const parts = [...el.querySelectorAll<HTMLElement>("button, a, h1, h2, h3, p, [role=tab], [role=progressbar], span")]
      .filter((part) => { const r = part.getBoundingClientRect(); return r.width > 1 && r.height > 1 && !part.closest(".sr-only"); });
    return { count: parts.length, hidden: parts.filter((part) => part.getBoundingClientRect().top < top - 0.5).map((part) => part.outerHTML.slice(0, 120)) };
  }, TOP);
  expect(covered.count).toBeGreaterThan(0);
  expect(covered.hidden).toEqual([]);
}

/** En klæbende række: rul siden, til rækken sidder fast, og mål den dér. */
async function expectStuckBelowStatusBar(page: Page, bar: Locator) {
  await expect(bar).toBeVisible();
  await page.evaluate(() => { document.body.style.paddingBottom = "1500px"; });
  const rest = await bar.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  await page.evaluate((y) => window.scrollTo(0, y), rest + 60);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(rest - TOP);
  const y = (await bar.boundingBox())!.y;
  expect(y, "rækken sidder fast, og ikke længere nede end under statuslinjen").toBeLessThanOrEqual(TOP + 8.5);
  expect(y).toBeGreaterThanOrEqual(TOP - 0.5);
  await expectClear(page, bar);
}

const sticky = (inner: Locator) => inner.locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " sticky ")][1]');

const RACE = {
  id: RACE_ID, name: "E2E Rundt", race_type: "stage_race", race_class: "ProSeries", stages: 4, stages_completed: 1,
  edition_year: 2026, status: "active", engine_rules_revision: "s5_profiles_v3", season: { id: "season-e2e", number: 1 }, pool_race: null,
};
async function mockRace(page: Page, race: Record<string, unknown> = RACE) {
  await page.clock.setFixedTime(NOW);
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  const stages = Array.from({ length: Number(race.stages) }, (_, i) => i + 1);
  await answer(page, "**/rest/v1/race_stage_profiles**", stages.map((stage_number) => ({ stage_number, profile_type: "hilly", distance_km: 160, elevation_gain_m: 900, climbs: [], sprints: [], sectors: [] })));
  await answer(page, "**/rest/v1/race_stage_schedule**", stages.map((stage_number) => ({ race_id: race.id, stage_number, scheduled_at: new Date(NOW.getTime() + (stage_number - 1 + (race.status === "scheduled" ? 2 : 0)) * 86_400_000 - 3_600_000).toISOString() })));
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("holdsammenligningen fra stillingen", async ({ page, context }) => {
  await start(page, context);
  await page.goto("/standings");
  const pick = page.getByRole("button", { name: /^Vælg .* til sammenligning$/ }).filter({ visible: true });
  await pick.nth(0).click();
  await pick.nth(1).click();
  await page.getByRole("button", { name: /^Sammenlign/ }).filter({ visible: true }).last().click();
  const drawer = page.locator('aside[role="dialog"]');
  await expectClear(page, drawer);
  await drawer.getByRole("button").first().click();
  await expect(drawer).toHaveCount(0);
});

test("rytterens lille profil fra holdudtagelsen", async ({ page, context }) => {
  const race = { ...RACE, race_type: "single", stages: 1, stages_completed: 0, status: "scheduled" };
  await mockRace(page, race);
  await answer(page, `**/api/races/${RACE_ID}/selection`, {
    enabled: true, race, size: { min: 6, max: 8 }, selection: null, availableCount: 8,
    riders: Array.from({ length: 8 }, (_, i) => ({ id: `sel-r${i}`, name: `Rider ${i}`, suitability: 70 - i, form: 55, fatigue: 10, injured: false })),
  });
  await start(page, context);
  await page.goto(`/races/${RACE_ID}`);
  await page.getByRole("tab", { name: "Hold" }).click();
  await page.getByTestId("race-selection-panel").getByRole("button", { name: /Rider 0/ }).click();
  const modal = page.getByTestId("rider-mini-profile-modal");
  await expectClear(page, modal);
  await modal.getByRole("button", { name: /luk/i }).click();
  await expect(modal).toBeHidden();
});

test("skift mellem holdets ryttere på rytterprofilen", async ({ page, context }) => {
  await page.route((url) => url.pathname === "/rest/v1/riders" && url.searchParams.get("select") === "id,firstname,lastname" && url.searchParams.has("team_id"),
    (route) => json(route, RIDERS.map((r: { id: string; firstname: string; lastname: string }) => ({ id: r.id, firstname: r.firstname, lastname: r.lastname }))));
  await start(page, context);
  await page.goto(`/riders/${RIDERS[0].id}`);
  await expectStuckBelowStatusBar(page, page.locator("main .sticky.bg-cz-elevated"));
});

test("skift mellem stabens folk på stabsprofilen", async ({ page, context }) => {
  await page.route(/\/api\/(club|staff)\//, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const url = new URL(request.url());
    const res = clubMockRoute(request.method(), url.pathname, url.search, null);
    return res ? json(route, res.body, res.status) : route.fallback();
  });
  await start(page, context);
  await page.goto("/klub?tab=staff");
  // Rækken er selve linket til profilen; "Dit hold" har flere i staben, så skifteren er der.
  await page.getByRole("row").filter({ hasText: "Dit hold" }).filter({ visible: true }).first().getByRole("cell").first().click();
  await expect(page).toHaveURL(/\/staff\/staff-/);
  await expectStuckBelowStatusBar(page, page.locator("main .sticky.bg-cz-elevated"));
});

for (const v6 of [false, true]) {
  test(`fanerne på løbssiden, ${v6 ? "den nye udgave" : "den nuværende udgave"}`, async ({ page, context }) => {
    await mockRace(page);
    await start(page, context, { race_page_v6: v6 });
    await page.goto(`/races/${RACE_ID}`);
    const root = page.locator(v6 ? '[data-race-page-version="v6"]' : "[data-race-page]:not([data-race-page-version])");
    await expectStuckBelowStatusBar(page, sticky(root.getByRole("tab").first()));
  });
}

test("ugemte ændringer i holdudtagelsen", async ({ page, context }) => {
  const riders = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `Rider ${i}`, primaryType: null, secondaryType: null, form: 50 + i, fatigue: 10, injured: false }));
  await answer(page, "**/api/races/distribution**", {
    enabled: true, race_v3_enabled: false, season: { id: "s1", number: 1 }, currentDay: 24, focusDay: 24,
    timeline: { totalDays: 60, currentDay: 24, days: Array.from({ length: 60 }, (_, i) => ({ day: i + 1, dateText: null, terrain: "flat", hasMyRace: i === 23 })) },
    columns: [{
      id: "race-a", name: "Hamburger Klassiker", race_class: "ProSeries", race_type: "single", stages: 1, status: "scheduled",
      window: { start: 1, end: 1 }, bindingWindow: { start: 1, end: 1 }, size: { min: 6, max: 6 }, withdrawn: false, counts: { selected: 2, target: 6 },
      riders, selection: { rider_ids: ["r0", "r1"], captain_id: "r0", sprint_captain_id: null, hunter_id: null, is_auto_filled: true },
    }],
    bindingMap: {},
  });
  await start(page, context);
  await page.goto("/planning");
  const board = page.getByTestId("race-hub-board");
  await board.getByRole("button", { name: /Rider 1/ }).first().click();
  await board.getByRole("button", { name: /Sprint-kaptajn/ }).click();
  await expectStuckBelowStatusBar(page, sticky(board.getByRole("button", { name: "Kassér" })));
  await board.getByRole("button", { name: "Kassér" }).click();
  await expect(board.getByRole("button", { name: "Kassér" })).toHaveCount(0);
});

test("fremdriften i spørgeskemaet", async ({ page, context }) => {
  await installSurveyRoutes(page);
  await start(page, context);
  await page.goto("/survey/2026-09-features");
  await expectStuckBelowStatusBar(page, sticky(page.getByRole("progressbar")));
});
