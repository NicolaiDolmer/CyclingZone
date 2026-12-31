import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: det, den gamle planlægningsside kunne, som manglede eller var dårligere på den nye.
const RACE_ID = "wb-preview";
const DONE = 2; // etape 1 og 2 er kørt
const race = PLANNING_SEASON_SEED.races.find((r) => r.id === RACE_ID)!;
const isPhone = () => test.info().project.name.startsWith("mobile");

async function open(page: Page, path: string, opts: { boardFails?: boolean; seasonFails?: () => boolean; trainNowLockByRace?: Record<string, unknown>; selection?: Record<string, unknown> } = {}) {
  const on = (pattern: string, handle: (route: Route, url: URL) => unknown) => page.route(pattern, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(request) });
    else await handle(route, new URL(request.url()));
  });
  const fail = (route: Route) => route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" });
  await on("**/api/feature-flags**", (route) => json(route, { flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await on("**/api/races/selection/season**", (route) => (opts.seasonFails?.() ? fail(route) : json(route, {
    ...PLANNING_SEASON_SEED,
    ...(opts.trainNowLockByRace ? { trainNowLockByRace: opts.trainNowLockByRace } : {}),
    races: PLANNING_SEASON_SEED.races.map((r) => (r.id === RACE_ID ? { ...r, stagesCompleted: DONE, raceClass: "GiroVuelta" } : r)),
  })));
  await on("**/api/races/*/selection", (route, url) => json(route, { ...planningSelectionSeed(url.pathname.split("/").at(-2)!), ...opts.selection }));
  await on("**/api/peak-plans/board**", (route) => (opts.boardFails ? fail(route) : json(route, previewPeakBoard())));
  await on(`**/api/races/${RACE_ID}/team-orders`, (route) => json(route, {
    stage_count: race.stages, stages_completed: DONE, riders: [], orders: [], saved_stage_numbers: [DONE + 1],
    stages: Array.from({ length: race.stages }, (_, i) => ({
      stage_number: i + 1,
      scheduled_at: new Date(Date.parse(`${PLANNING_PREVIEW_TODAY}T15:00:00Z`) + (i - DONE) * 86_400_000).toISOString(),
      locked: i < DONE,
    })),
  }));
  await on(`**/api/races/${RACE_ID}/stage-roles`, (route) => json(route, {
    enabled: true, // som serveren svarer; uden den er panelet kun en kort tomtekst, og siden krymper under et tryk
    stage_count: race.stages, stages_completed: DONE, overrides: [],
    riders: [{ rider_id: "wb-r01", name: "Nebiyu Berhane", race_role: "captain" }, { rider_id: "wb-r07", name: "Axel Andersson", race_role: "helper" }],
  }));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

const noSidewaysScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("Taktik åbner på den næste etape, der kan få taktik, med tid og plan pr. etape", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  const strip = bench.getByTestId("planning-tactics-strip");
  await expect(strip).toBeVisible();
  const current = strip.locator('[aria-current], [aria-pressed="true"], [aria-selected="true"]').first();
  await expect(current).toContainText(String(DONE + 1));
  await expect(strip).toContainText("Gemt");
  await noSidewaysScroll(page);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/taktik-${test.info().project.name}.png` });
});

test("Trup: flere end pladserne er en kladde, og grunden står ved Gem", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  const free = bench.getByRole("checkbox", { name: /^Vælg / }).locator("visible=true").and(bench.locator("input:not(:checked):not(:disabled)"));
  await free.first().check();
  await expect(bench.getByText(/9 valgt, plads til 8\. Fjern 1 rytter/).locator("visible=true").first()).toBeVisible();
  await expect(bench.getByRole("button", { name: "Kassér ændringer" }).locator("visible=true").first()).toBeVisible();
  await bench.getByTestId("planning-squad-row").last().scrollIntoViewIfNeeded();
  if (!isPhone()) {
    const bar = bench.getByTestId("planning-sticky-save");
    await expect(bar).toBeInViewport();
    await expect(bar.getByRole("button")).toHaveCount(2);
  }
  await noSidewaysScroll(page);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/trup-${test.info().project.name}.png` });
});

test("Rutematch: rollen ses, og en rytter kan udtages og gemmes derfra", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Rutematch", exact: true }).click();
  const grid = view.getByTestId("season-route-grid");
  await expect(grid.getByRole("button", { name: /Nebiyu Berhane.*Kaptajn/ }).first()).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/rutematch-${test.info().project.name}.png` });
  await grid.getByRole("button", { name: /Fei Fu.*Criterium Preview/ }).click();
  await page.getByRole("dialog").getByRole("option", { name: /Hjælper/ }).first().click();
  await expect(view.getByRole("button", { name: /^Gem plan/ })).toBeVisible();
  await noSidewaysScroll(page);
});

test("Rutematch på telefon: løbsmenuen springer til løbet og følger med, når man ruller", async ({ page }) => {
  test.skip(!isPhone(), "telefon");
  await open(page, "/planning/workbench?mode=season");
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Rutematch", exact: true }).click();
  const grid = view.getByTestId("season-route-grid");
  const menu = view.getByLabel("Løb", { exact: true });
  await menu.selectOption({ label: "Vuelta a Navarra" });
  const header = grid.getByRole("columnheader", { name: /Vuelta a Navarra/ });
  // Hele kolonnen staar til hoejre for den faste navnekolonne og inde i gitteret.
  await expect.poll(async () => {
    const [box, col, names] = await Promise.all([grid.boundingBox(), header.boundingBox(), grid.getByRole("columnheader").first().boundingBox()]);
    return !!box && !!col && !!names && col.x >= names.x + names.width - 2 && col.x + col.width <= box.x + box.width + 2;
  }).toBe(true);
  await grid.evaluate((el) => { el.scrollLeft = 0; });
  await expect(menu).not.toHaveValue("wb-navarra");
  await noSidewaysScroll(page);
});

test("Rutematch kan prøve igen efter en fejl, og sæsonvælgeren overlever, at formplanen fejler", async ({ page }) => {
  let failing = true;
  await open(page, "/planning/workbench?mode=season", { boardFails: true, seasonFails: () => failing });
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Rutematch", exact: true }).click();
  const retry = view.getByRole("button", { name: "Prøv igen" });
  await expect(retry).toBeVisible();
  failing = false;
  await retry.click();
  await expect(view.getByTestId("season-route-grid")).toBeVisible();
  await expect(view.getByRole("combobox", { name: "Sæson" })).toHaveValue("1");
});

test("piletaster skifter visning, og Holdstrategi bærer løbet med", async ({ page }) => {
  test.skip(isPhone(), "tastatur");
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const tabs = page.getByTestId("planning-view-switch");
  await tabs.getByRole("button", { name: "Trup" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("button", { name: "Taktik" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("planning-strategy-link")).toHaveAttribute("href", new RegExp(`race=${RACE_ID}`));
});

for (const width of [800, 1024]) {
  test(`ingen vandret rulning ved ${width} px i Trup, Taktik, Rutematch og Form`, async ({ page }) => {
    test.skip(test.info().project.name !== "desktop-chromium", "bredden sættes her");
    await page.setViewportSize({ width, height: 900 });
    await open(page, `/planning/workbench?race=${RACE_ID}`);
    const shoot = async (name: string) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${width}.png` }); };
    await expect(page.getByTestId("planning-squad-row").first()).toBeVisible();
    await noSidewaysScroll(page);
    await shoot("trup");
    await page.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
    await expect(page.getByTestId("planning-tactics-strip")).toBeVisible();
    await noSidewaysScroll(page);
    await shoot("taktik");
    await page.goto("/planning/workbench?mode=season");
    for (const name of ["Rutematch", "Form"]) {
      await page.getByTestId("season-matrix-view").getByRole("button", { name, exact: true }).click();
      await noSidewaysScroll(page);
      await shoot(name.toLowerCase());
    }
  });
}

test("telefon: rollens forklaring ligger over arket og kan læses", async ({ page }) => {
  test.skip(!isPhone(), "arket findes kun på telefon");
  await open(page, "/planning/workbench");
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await page.getByTestId("planning-race-row").filter({ hasText: race.name }).click();
  const sheet = page.getByTestId("planning-race-sheet");
  await sheet.getByTestId("planning-role-help").first().click();
  const bubble = page.getByRole("tooltip");
  await expect(bubble).toBeVisible();
  // Det, der ligger øverst midt i boblen, er boblen selv.
  expect(await bubble.evaluate((el) => {
    const b = el.getBoundingClientRect();
    (el as HTMLElement).style.pointerEvents = "auto";
    return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
  })).toBe(true);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/boble-ark-${test.info().project.name}.png` });
});

test("telefon: et hurtigt tryk på et løb i Liste åbner arket, også før adressen kender visningen", async ({ page }) => {
  test.skip(!isPhone(), "Liste som egen visning findes kun på telefon");
  await open(page, "/planning/workbench");
  await page.getByRole("button", { name: "Liste", exact: true }).click(); // huskes til næste besøg
  await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  // Tryk på løbet i samme øjeblik, rækken kommer frem.
  await page.addInitScript(() => {
    const watch = new MutationObserver(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-testid="planning-race-row"]')].find((el) => el.textContent?.includes("Tour de Preview"));
      if (row) { watch.disconnect(); row.click(); }
    });
    watch.observe(document, { childList: true, subtree: true });
  });
  await page.goto("/planning/workbench");
  await expect(page.getByTestId("planning-race-sheet")).toContainText("Tour de Preview");
  await expect(page.getByRole("button", { name: "Liste", exact: true, includeHidden: true })).toHaveAttribute("aria-pressed", "true");
});

test("Trup: fjernes kaptajnen, får en anden rytter rollen, og truppen står samlet øverst", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  await expect(bench.getByTestId("planning-squad-row").first()).toBeVisible();
  const ticks = await bench.getByTestId("planning-squad-row").evaluateAll((rows) => rows.map((r) => r.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked ?? false));
  const chosen = ticks.filter(Boolean).length;
  expect(chosen).toBeGreaterThan(1);
  expect(ticks.slice(0, chosen).every(Boolean)).toBe(true);
  await bench.getByRole("checkbox", { name: "Vælg Nebiyu Berhane" }).locator("visible=true").uncheck();
  await expect(bench.getByText(/vælg en kaptajn/i).locator("visible=true")).toHaveCount(0);
});

test("Trup: en kaptajn, spilleren har fravalgt, får ikke rollen igen ved næste valg", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  const role = bench.getByRole("combobox", { name: "Rolle for Nebiyu Berhane" }).locator("visible=true");
  await expect(role).toHaveValue("captain");
  await role.selectOption("rider");
  await expect(role).toHaveValue("rider");
  const others = bench.getByRole("checkbox", { name: /^Vælg (?!Nebiyu Berhane)/ }).locator("visible=true").and(bench.locator("input:checked:not(:disabled)"));
  await others.last().uncheck();
  await expect(role).toHaveValue("rider");
  await expect(bench.getByText(/vælg en kaptajn/i).locator("visible=true")).toHaveCount(0); // en anden har rollen
});

test("Taktik: fejler hentningen af en kørt etape, siger siden det, og Prøv igen henter det hele", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  let broken = true;
  await page.route("**/rest/v1/race_results**", (route) => {
    // Kun opslaget for hele løbet fejler (det uden rytternavne); etapens egne resultater kommer frem.
    if (broken && !route.request().url().includes("rider_name")) return route.fulfill({ status: 400, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" });
    return json(route, [{ id: "res-1", stage_number: 1, result_type: "stage", rank: 1, rider_id: "wb-r01", rider_name: "Nebiyu Berhane", team_id: TEST_TEAM.id }]);
  });
  const bench = page.getByTestId("planning-workbench");
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  // Panelet er klar, når holdets ryttere står der; før det kan siden ændre højde.
  await expect(bench.getByTestId("planning-tactics")).toContainText("Berhane");
  await bench.getByTestId("planning-tactics-strip").locator("[data-stage=\"1\"]").first().click();
  const after = bench.getByTestId("planning-tactics-after");
  await expect(after).toContainText("Planlægningen kunne ikke indlæses");
  broken = false;
  await after.getByRole("button", { name: "Prøv igen" }).click();
  await expect(after).not.toContainText("Planlægningen kunne ikke indlæses");
  await expect(bench.getByTestId("planning-tactics-strip").locator("[data-stage=\"1\"]").first()).toContainText("Berhane");
});

test("Taktik: fristen for næste etape og gemt-mærket står på siden", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  await page.route("**/api/races/*/timeline**", (route) => json(route, { timeline_version: 2, created_at: "2026-12-14T15:00:00Z", events: [
    { type: "stage_start", km: 0, params: { exact_km: 0, exact_time: 0, distance_km: 190, field_count: 2, profile_type: "flat" } },
    { type: "finish", km: 190, params: { exact_km: 190, exact_time: 16000, win_type: "sprint", top: [{ rider_id: "wb-r01", rank: 1, gap: 0 }, { rider_id: "wb-r07", rank: 2, gap: 0 }] } },
  ] }));
  await page.route("**/rest/v1/race_results**", (route) => json(route, [1, 2].map((rank) => ({
    id: `res-${rank}`, stage_number: 1, result_type: "stage", rank, rider_id: rank === 1 ? "wb-r01" : "wb-r07", rider_name: rank === 1 ? "Nebiyu Berhane" : "Axel Andersson", team_id: TEST_TEAM.id,
  }))));
  const bench = page.getByTestId("planning-workbench");
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  await expect(bench.getByTestId("planning-tactics-lock")).toContainText(String(DONE + 1));
  await bench.getByTestId("planning-tactics-strip").locator("[data-stage=\"1\"]").first().click();
  await expect(bench.getByTestId("planning-tactics-after")).toContainText("Berhane"); // etape 1 er kørt: planen mod det, der skete
  await noSidewaysScroll(page);
});

test("Formtop: rutematch, rating og risiko ses, før spilleren vælger", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Formtop" }).click();
  const peak = bench.getByTestId("planning-peak");
  for (const name of ["Rating", "Rutematch", ...(isPhone() ? [] : ["Type", "Alder", "Løbsdage"])]) await expect(peak.getByRole("columnheader", { name }).first()).toBeVisible();
  await expect(peak.getByTestId("planning-peak-dip-risk").or(peak.getByTestId("planning-peak-locks-now")).locator("visible=true").first()).toBeVisible();
  await noSidewaysScroll(page);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/formtop-${test.info().project.name}.png`, fullPage: true });
});

test("Rutematch: antal udtagne og Træn nu-låsen står i gitteret", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season", { trainNowLockByRace: { [RACE_ID]: { riderIds: ["wb-r01"], pressedAt: `${PLANNING_PREVIEW_TODAY}T08:12:00Z` } } });
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Rutematch", exact: true }).click();
  const grid = view.getByTestId("season-route-grid");
  await expect(grid.getByTestId("season-route-status").filter({ hasText: /\d+\/8/ }).first()).toBeVisible();
  await expect(grid.locator('td[data-locked="true"]')).toHaveCount(1);
  await expect(grid.locator('td[data-locked="true"] button')).toHaveAttribute("aria-label", /Nebiyu Berhane/);
  await noSidewaysScroll(page);
});

test("Et løb åbnet fra Sæson har en synlig vej tilbage", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await page.getByTestId("season-timeline").getByRole("button").first().click();
  await page.getByTestId("planning-back-to-season").click();
  await expect(page.getByTestId("season-matrix-view")).toBeVisible();
  await expect(page.getByTestId("planning-back-to-season")).toHaveCount(0);
});

test("Holdstrategi er sin egen side med vej tilbage til det samme løb", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  await page.getByTestId("planning-strategy-link").click();
  const strategy = page.getByTestId("planning-strategy-page");
  await expect(strategy.getByRole("heading", { name: "Holdstrategi", level: 1 })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/strategi-${test.info().project.name}.png` });
  await strategy.getByRole("link", { name: "Tilbage til planlægning" }).click();
  await expect(page).toHaveURL(new RegExp(`/planning/workbench\\?.*race=${RACE_ID}`));
  await expect(page.getByTestId("planning-workbench")).toContainText(race.name);
});

test("Form: et tryk på en rytter i listen flytter ikke listen", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  const lens = page.getByTestId("season-form-lens");
  const list = lens.getByTestId("season-form-list");
  await expect(list).toBeVisible();
  const top = () => list.evaluate((el) => (el as HTMLElement).offsetTop);
  const before = await top();
  await list.getByRole("button", { name: /Nebiyu Berhane|Berhane/ }).locator("visible=true").first().click();
  await expect(lens.getByTestId("season-form-drawer")).toBeInViewport();
  expect(await top()).toBe(before);
});

test("Form viser målene først og kurven under Sæson, og valget overlever en genindlæsning", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  const lens = page.getByTestId("season-form-lens");
  const squad = lens.getByRole("button", { name: "Trup", exact: true });
  const season = lens.getByRole("button", { name: "Sæson", exact: true });
  const mine = lens.getByRole("button", { name: "Mine løb", exact: true });
  const curve = lens.locator("svg, button").filter({ hasText: "Tour de Preview" }).locator("visible=true").first();
  await expect(squad).toHaveAttribute("aria-pressed", "true");
  await expect(lens.getByTestId("season-form-list")).toBeVisible();
  await expect(curve).toHaveCount(0);
  await expect(mine).toHaveCount(0); // valget af løb ændrer kun kurven
  await season.click();
  await expect(lens.getByTestId("season-form-list")).toHaveCount(0);
  await expect(curve).toBeVisible();
  const [a, b] = [(await season.boundingBox())!, (await mine.boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThan(4); // samme linje, også på telefon
  await noSidewaysScroll(page);
  await page.reload();
  await expect(season).toHaveAttribute("aria-pressed", "true");
  await expect(curve).toBeVisible();
});

test("Alle sæsoner står i én menu, der holder sig på skærmen, og en tidligere sæson lover ikke redigering", async ({ page }) => {
  const seasons = [1, 2, 3, 4, 5].map((number) => ({ id: `s${number}`, number, status: number < 4 ? "completed" : number === 4 ? "active" : "upcoming" }));
  await open(page, "/planning/workbench?mode=season");
  await page.route("**/api/peak-plans/board**", (route) => (route.request().method() === "OPTIONS" ? route.fallback() : json(route, { ...previewPeakBoard(), availableSeasons: seasons })));
  await page.route("**/api/races/selection/season**", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const number = Number(new URL(route.request().url()).searchParams.get("season_number") ?? 4);
    return json(route, { ...PLANNING_SEASON_SEED, season: { ...PLANNING_SEASON_SEED.season, number }, readOnly: number !== 4 });
  });
  await page.reload();
  const view = page.getByTestId("season-matrix-view");
  const menu = view.getByRole("combobox", { name: "Sæson" });
  await expect(menu.locator("option")).toHaveText(["Sæson 5 (kommende)", "Sæson 4 (aktuel)", "Sæson 3 (forrige)", "Sæson 2", "Sæson 1"]);
  await expect(menu).toHaveValue("4");
  const box = (await menu.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width - 12);
  if (isPhone()) expect(box.height).toBeGreaterThanOrEqual(44);
  await noSidewaysScroll(page);
  await menu.selectOption("1");
  await expect(page).toHaveURL(/season=1/);
  await expect(view.getByText("Skrivebeskyttet", { exact: true })).toBeVisible();
  await expect(view.getByText(/Redigering åbner automatisk/)).toHaveCount(0);
  await menu.selectOption("5");
  await expect(view.getByText(/Redigering åbner automatisk/)).toBeVisible();
});

test("Et sæsonskift i Form beholder løbsvalg og rytter, og et forsinket svar lægger sig ikke over den nye sæson", async ({ page }) => {
  const board = previewPeakBoard();
  const boardFor = (number: number) => ({
    ...board, season: { id: `s${number}`, number },
    availableSeasons: [1, 2, 3].map((n) => ({ id: `s${n}`, number: n, status: n < 3 ? "completed" : "active" })),
    riders: number === 2 ? board.riders.slice(0, 1) : board.riders,
  });
  let releaseSlow = () => {};
  const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
  let slowDone = false;
  await open(page, "/planning/workbench?mode=season&form=season");
  await page.route("**/api/peak-plans/board**", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const number = Number(new URL(route.request().url()).searchParams.get("season_number") ?? 3);
    if (number === 2) await slow;
    await json(route, boardFor(number));
    if (number === 2) slowDone = true;
  });
  await page.reload();
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Form", exact: true }).click();
  const lens = view.getByTestId("season-form-lens");
  await lens.getByRole("button", { name: "Alle løb", exact: true }).click();
  const menu = view.getByRole("combobox", { name: "Sæson" });
  await menu.selectOption("2");
  await expect(menu).toHaveValue("2");
  await menu.selectOption("1");
  await expect(menu).toHaveValue("1");
  releaseSlow();
  await expect.poll(() => slowDone).toBe(true);
  await expect(lens.getByRole("button", { name: "Alle løb", exact: true })).toHaveAttribute("aria-pressed", "true");
  await lens.getByRole("button", { name: "Trup", exact: true }).click();
  await expect(lens.getByTestId("season-form-list")).toContainText(`${board.riders.length} ryttere`, { ignoreCase: true });
});

test("Form: en kommende sæson i Trup viser vej til ruterne under Sæson", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season&season=2");
  await page.route("**/api/peak-plans/board**", (route) => (route.request().method() === "OPTIONS" ? route.fallback() : json(route, {
    ...previewPeakBoard(), season: { id: "s2", number: 2 }, divisionPending: true, expectedDivision: 3,
    races: previewPeakBoard().races.map((r, i) => ({ ...r, isMine: false, division: 2 + (i % 2) })),
  })));
  await page.reload();
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  const lens = page.getByTestId("season-form-lens");
  await expect(lens).toContainText("Din division i sæson 2 afgøres ved sæsonskiftet");
  await expect(lens).toContainText("Under Sæson kan du se ruterne i alle divisioner.");
  await lens.getByRole("button", { name: "Sæson", exact: true }).click();
  await expect(lens).toContainText("Vælg en anden division ovenfor");
  await expect(lens.getByRole("combobox")).toBeVisible();
});

test("Et smalt kort på computer viser alle tal uden at rulle, også i Formtop", async ({ page }) => {
  test.skip(isPhone(), "gælder kort ved siden af løbslisten");
  for (const width of [800, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width === 800) await open(page, `/planning/workbench?race=${RACE_ID}`);
    const bench = page.getByTestId("planning-workbench");
    for (const [tab, id] of [["Trup", "planning-squad-row"], ["Formtop", "planning-peak-row"]] as const) {
      await bench.getByTestId("planning-view-switch").getByRole("button", { name: tab }).click();
      const table = bench.locator("table", { has: page.getByTestId(id) });
      await expect(table).toBeVisible();
      await expect.poll(() => table.evaluate((el) => el.scrollWidth - el.parentElement!.clientWidth), `${tab} ved ${width}`).toBeLessThanOrEqual(1);
    }
  }
});

test("Telefon: tidslinjen åbner ved i dag, også efter den kommende sæson", async ({ page }) => {
  test.skip(!isPhone(), "på computer er hele sæsonen synlig");
  await open(page, "/planning/workbench?mode=season");
  const line = page.getByTestId("season-timeline");
  // Kun vandret: står "I dag" inden for tidslinjens egen ramme? (Siden selv må gerne være rullet nedad.)
  const todayShown = () => line.getByText("I dag", { exact: true }).evaluate((el) => {
    const label = el.getBoundingClientRect();
    const frame = el.closest(".overflow-x-auto")!.getBoundingClientRect();
    return label.left >= frame.left && label.right <= frame.right;
  });
  await expect.poll(todayShown).toBe(true);
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("combobox", { name: "Sæson" }).selectOption({ label: "Sæson 2 (kommende)" });
  await expect(line.getByRole("button").first()).toBeAttached();
  await line.locator(".overflow-x-auto").evaluate((el) => { el.scrollLeft = 0; }); // spilleren ser den kommende sæson fra start
  await view.getByRole("combobox", { name: "Sæson" }).selectOption({ label: "Sæson 1 (aktuel)" });
  await expect.poll(todayShown).toBe(true);
});

test("Telefon: Match står helt inde i kortet, og ruten er fremme i Taktik", async ({ page }) => {
  test.skip(!isPhone(), "gælder telefonens tabel og ark");
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  const table = bench.locator("table", { has: page.getByTestId("planning-squad-row") });
  await expect(table).toBeVisible();
  await expect.poll(() => table.evaluate((el) => el.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  await expect(bench.getByTestId("planning-profile-toggle")).toHaveAttribute("aria-expanded", "true");
  await noSidewaysScroll(page);
});

test("Et løb, holdet har meldt fra, siger det også efter start", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`, { selection: { withdrawn: true, lineup_locked: true } });
  const bench = page.getByTestId("planning-workbench");
  await expect(bench.getByTestId("planning-withdrawn-locked")).toContainText("Du har meldt fra til dette løb");
  await expect(bench.getByTestId("planning-squad-row")).toHaveCount(0);
  await expect(bench).not.toContainText(/af 8 valgt/);
  // Taktikken kan ikke gemmes her, saa der er ingen graa Gem-knap.
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  await expect(bench.getByTestId("planning-tactics-save")).toHaveCount(0);
});

test("Et løb, holdet ikke stillede op i, har stadig sin startliste", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`, { selection: { withdrawn: true, did_not_start: true, lineup_locked: true } });
  const bench = page.getByTestId("planning-workbench");
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Startlister" }).click();
  await expect(bench.getByTestId("planning-other-divisions")).toBeVisible();
});

test("Taktik: de sidste 10 km er mærket på ruten", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  await expect(bench.locator("[data-route-final-km]")).toHaveCount(0);
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  await expect(bench.getByTestId("planning-profile-legend").first()).toContainText("sidste 10 km");
  await expect(bench.locator("[data-route-final-km]").first()).toBeAttached();
});

test("Kan sæsonen ikke hentes, er der stadig vej til de andre divisioners startlister", async ({ page }) => {
  await open(page, "/planning/workbench", { seasonFails: () => true });
  const link = page.getByTestId("planning-other-divisions");
  await expect(link).toHaveAttribute("href", /day=auto&scope=others/);
  await link.click();
  await expect(page.getByTestId("planning-distribute")).toBeVisible();
});

test("Fortryd og Gem for Handlinger er fri, når man ruller ned i truppen", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  await expect(page.getByTestId("planning-squad-row").first()).toBeVisible();
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click();
  await page.getByTestId("planning-squad-row").last().evaluate((el) => el.scrollIntoView({ block: "end" }));
  // Knappen skal være øverst dér, hvor den står: ellers rammer trykket noget andet.
  for (const id of ["planning-bulk-undo", "planning-bulk-save"]) {
    await expect.poll(() => page.getByTestId(id).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
  }
});

test("Alle tal står inde i kortet på en smal telefon", async ({ page }) => {
  test.skip(!isPhone(), "gælder telefonens tabel");
  await page.setViewportSize({ width: 360, height: 800 });
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  await expect(page.getByTestId("planning-squad-row").first()).toBeVisible();
  await expect.poll(() => page.getByTestId("planning-squad-table").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("Assistentens rytter kan flyttes hertil, og efter gem står han ikke længere som optaget", async ({ page }) => {
  await page.route("**/api/races/distribution**", (route) => json(route, { columns: [], externalBindings: {} }));
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  const row = bench.getByTestId("planning-squad-row").filter({ hasText: "Yeison Ferreyra" });
  await expect(row).toContainText(isPhone() ? "I Omloop" : "KørerOmloop");
  // Truppen er fuld: gør plads først.
  await bench.getByTestId("planning-squad-row").filter({ hasText: "Axel Andersson" }).getByRole("checkbox").locator("visible=true").first().uncheck();
  await row.getByRole("checkbox").locator("visible=true").first().check();
  await expect(row).toContainText(isPhone() ? "Flyttes fra Omloop" : "Flyttes fraOmloop");
  await bench.getByRole("button", { name: /^Gem trup/ }).locator("visible=true").first().click();
  await expect(bench.getByText("Gemt", { exact: false }).first()).toBeVisible();
  await expect(row).not.toContainText("Omloop");
  await expect(row.getByRole("checkbox").locator("visible=true").first()).toBeEnabled();
});

test("En kladde fra Handlinger kan gemmes på det åbne løb", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  await expect(bench.getByTestId("planning-squad-row").first()).toBeVisible();
  const save = bench.getByRole("button", { name: /^Gem trup/ }).locator("visible=true").first();
  await expect(save).toBeDisabled();
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  await expect(save).toBeEnabled();
  // Rydningen skal bære spillerens mærke, ellers må assistenten fylde løbet igen (#9504).
  const [sent] = await Promise.all([page.waitForRequest((r) => r.method() === "PUT" && r.url().includes(`/api/races/${RACE_ID}/selection`)), save.click()]);
  expect(sent.postDataJSON()).toMatchObject({ rider_ids: [], cleared: true });
});

test("Etapeprofilen er åben første gang på computer, kan foldes til én linje, og valget huskes for alle løb", async ({ page }) => {
  test.skip(isPhone(), "telefonen starter med profilen foldet sammen");
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const toggle = page.getByTestId("planning-profile-toggle").locator("visible=true").first();
  const line = page.getByTestId("planning-stage-line").locator("visible=true").first();
  const profile = page.getByTestId("planning-route-profile").locator("visible=true").first();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const openHeight = (await profile.boundingBox())!.height;
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(line).toContainText("km");
  expect((await profile.boundingBox())!.height).toBeLessThan(openHeight / 3);
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.goto("/planning/workbench?race=wb-dender");
  await expect(page.getByTestId("planning-workbench").getByText("Omloop van de Denderstreek").first()).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});
