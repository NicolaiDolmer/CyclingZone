import { appendFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";
import { previewPlannerBoard } from "../../src/preview/plannerMock.js";

// #8419: det, den gamle planlægningsside kunne, kan den nye også (ejer 23/12).
const RACE = { id: "wb-rovigo", name: "Gran Premio di Rovigo", race_type: "single", race_class: "Class1", stages: 1, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null };

// Billeder til ejeren (kun med SHOT_DIR).
async function shot(page: Page, name: string) {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${test.info().project.name}.png` });
}

async function open(page: Page, path: string, { peaks = true } = {}) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  const seasons = [{ id: "s1", number: 1, status: "active" }, { id: "s2", number: 2, status: "upcoming" }];
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await answer("**/api/races/selection/season**", (url) => (url.searchParams.get("season_number") === "2"
    ? { ...PLANNING_SEASON_SEED, season: { id: "s2", number: 2 }, readOnly: true, entries: [], races: PLANNING_SEASON_SEED.races.map((race) => ({ ...race, status: "scheduled", lineupLocked: false })) }
    : PLANNING_SEASON_SEED));
  if (peaks) await answer("**/api/peak-plans/board**", (url) => (url.searchParams.get("season_number") === "2"
    ? { ...previewPlannerBoard(), season: { id: "s2", number: 2 }, availableSeasons: seasons, divisionPending: true, expectedDivision: 3 }
    : { ...previewPlannerBoard(), availableSeasons: seasons }));
  await page.route("**/rest/v1/races**", (route) => json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? RACE : [RACE]));
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

// MÅLING (#8419): hele forløbet for hvert gennemløb. Må ikke merges.
type Row = { net: string[]; t0: number; ventet: number };
const rows = new Map<string, Row>();
test.beforeEach(async ({ page }, info) => {
  const row: Row = { net: [], t0: Date.now(), ventet: /én åbning/.test(info.title) ? 2 : 3 };
  rows.set(info.testId + info.repeatEachIndex, row);
  const name = (url: string) => new URL(url).pathname;
  const note = (text: string) => row.net.push(`${Date.now()} ${text}`);
  page.on("request", (r) => { if (r.isNavigationRequest()) note(`DOKUMENT ${name(r.url())}`); else if (/RowCapAlarm-/.test(r.url())) note(`HENTER ${name(r.url())}`); });
  page.on("response", (r) => { if (/RowCapAlarm-/.test(r.url()) || (r.status() >= 400 && /assets/.test(r.url()))) note(`SVAR ${r.status()} ${name(r.url())}`); });
  page.on("requestfailed", (r) => { if (/assets/.test(r.url())) note(`TABT ${name(r.url())} ${r.failure()?.errorText}`); });
  page.on("pageerror", (e) => note(`SIDEFEJL ${String(e).slice(0, 160)}`));
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const w = window as any;
    const now = performance.now.bind(performance); const origin = performance.timeOrigin;
    const doc = Number(localStorage.getItem("zz:doc") ?? 0) + 1;
    localStorage.setItem("zz:doc", String(doc));
    const ids = new WeakMap<object, number>(); let next = 0;
    const log = (kind: string, data: object = {}) => {
      try { localStorage.setItem("zz:log", `${localStorage.getItem("zz:log") ?? ""}${JSON.stringify({ t: Math.round(origin + now()), doc, kind, ...data })}\n`); } catch { /* fuld */ }
    };
    log.id = (e: unknown) => { if (!e || typeof e !== "object") return `ikke-objekt:${typeof e}`; if (!ids.has(e)) ids.set(e, ++next); return ids.get(e); };
    w.__cz = log; w.__czNr = doc;
    const fremmed = (e: Event) => (e.constructor as any).constructor !== Function;
    w.__czImp = (n: string, load: () => Promise<unknown>, ejer?: number) => {
      const via = w.__czVia ?? "direkte"; const result = load();
      result.then(() => { if (/RowCapAlarm/.test(n)) log("IMPORT-OK", { fil: n, via }); }, (e) => log("IMPORT-FEJL", { ejer, fil: n, via, id: log.id(e), tekst: String(e).slice(0, 160) }));
      return result;
    };
    log("START", { sti: location.pathname + location.search });
    addEventListener("vite:preloadError", (e) => log("HAENDELSE vite:preloadError", { fremmed: fremmed(e), id: log.id((e as any).payload), tekst: String((e as any).payload).slice(0, 160) }), true);
    addEventListener("unhandledrejection", (e) => log("HAENDELSE unhandledrejection", { id: log.id(e.reason), tekst: String(e.reason).slice(0, 160) }), true);
    addEventListener("error", (e) => { const el = e.target as any; log("HAENDELSE error", el?.tagName ? { element: el.tagName, url: String(el.src ?? el.href).split("/").pop() } : { tekst: String(e.message).slice(0, 160) }); }, true);
    for (const type of ["pagehide", "pageshow", "beforeunload"]) addEventListener(type, (e) => log(type, { bfcache: (e as PageTransitionEvent).persisted }), true);
  });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test.afterEach(async ({ page }, info) => {
  const row = rows.get(info.testId + info.repeatEachIndex);
  const side = await page.evaluate(() => localStorage.getItem("zz:log") ?? "").catch((e) => JSON.stringify({ kind: `LOG KUNNE IKKE LAESES ${e}` }));
  appendFileSync("measure-raw.jsonl", `${JSON.stringify({ ventet: row?.ventet, nr: info.repeatEachIndex, status: info.status, fejl: info.errors.map((e) => String(e.message).slice(0, 600)), net: row?.net, side: side.split("\n").filter(Boolean).map((line) => JSON.parse(line)) })}\n`);
});

test("bevis: rettelsen ligger i den side, der måles på", async ({ page }) => {
  const files: string[] = [];
  page.on("response", (r) => { if (/assets\/.*\.js/.test(r.url())) files.push(r.url()); });
  await login(page);
  await page.waitForTimeout(2000);
  let found = 0;
  for (const url of new Set(files)) {
    const code = await (await page.request.get(url)).text();
    if (code.includes("FREMMED") && code.includes("FORLADT")) { found += 1; console.log(`BEVIS rettelsen findes i ${url.split("/").pop()}`); }
  }
  expect(found).toBeGreaterThan(0);
});
test("maaling: én åbning", async ({ page }) => {
  await open(page, "/planning/workbench");
  await page.waitForTimeout(2500);
});

test("Tilbage fra løbssiden fører til samme løb i planlægningen, også efter et skift af fane", async ({ page }) => {
  await open(page, "/planning/workbench?race=wb-rovigo");
  await page.locator('a[href="/races/wb-rovigo"]').locator("visible=true").first().click();
  await expect(page).toHaveURL(/\/races\/wb-rovigo/);
  await page.getByRole("tab", { name: "Hold", exact: true }).click();
  await expect(page).toHaveURL(/tab=/);
  await page.getByRole("link", { name: "Tilbage", exact: true }).click();
  await expect(page).toHaveURL(/\/planning\/workbench\?.*race=wb-rovigo/);
  await expect(page.getByTestId("planning-workbench")).toHaveAccessibleName("Gran Premio di Rovigo");
});

test("et løb åbnet fra Sæson: browserens tilbage fører til Sæson igen", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await page.getByTestId("season-timeline").getByRole("button", { name: "Gran Premio di Rovigo" }).click();
  await expect(page).toHaveURL(/race=wb-rovigo/);
  await expect(page.getByTestId("season-matrix-view")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/mode=season/);
  await expect(page.getByTestId("season-timeline")).toBeVisible();
});

test("er løbet allerede valgt, fører browserens tilbage også til Sæson igen", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season&race=wb-rovigo");
  await page.getByTestId("season-timeline").getByRole("button", { name: "Gran Premio di Rovigo" }).click();
  await expect(page.getByTestId("season-matrix-view")).toHaveCount(0);
  await expect(page.getByTestId("planning-workbench")).toHaveAccessibleName("Gran Premio di Rovigo");
  await page.goBack();
  await expect(page).toHaveURL(/mode=season/);
  await expect(page.getByTestId("season-timeline")).toBeVisible();
});

test("etapens tal ligger aldrig oven i etapeknapperne, og en tidskørsel nævnes én gang", async ({ page, isMobile }) => {
  test.skip(isMobile, "bredden af panelet på computer");
  const stages = ["itt", "ttt", "itt_hilly", "itt"].map((type, i) => ({
    race_id: "wb-preview", stage_number: i + 1, profile_type: type, finale_type: "solo_tt", distance_km: 8, elevation_gain_m: 64,
  }));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, stages));
  await page.setViewportSize({ width: 1009, height: 900 });
  await open(page, "/planning/workbench?race=wb-preview");
  const line = page.getByTestId("planning-stage-line");
  const meta = line.getByTestId("planning-stage-meta").locator("visible=true");
  for (const width of [1009, 1240, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [i, name] of ["Enkeltstart", "Holdtidskørsel", "Kuperet enkeltstart"].entries()) {
      await line.getByRole("button", { name: `Vis etape ${i + 1}`, exact: true }).click();
      await expect(meta).toHaveText(new RegExp(`${name}$`));
      const text = (await meta.boundingBox())!;
      expect(text.height).toBeLessThan(24); // én linje
      for (const button of await line.getByRole("button").all()) {
        const box = (await button.boundingBox())!;
        const apart = box.x >= text.x + text.width || box.x + box.width <= text.x || box.y >= text.y + text.height || box.y + box.height <= text.y;
        expect(apart).toBe(true);
      }
    }
  }
});

test("en kommende sæson siger, hvornår den starter, og at divisionen kun er forventet", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await expect(page.getByTestId("season-starts-on")).toHaveCount(0);
  await page.getByRole("combobox", { name: "Sæson" }).selectOption({ label: "Sæson 2 (kommende)" });
  await expect(page).toHaveURL(/season=2/);
  await expect(page.getByTestId("season-starts-on")).toHaveText(/^Starter \p{L}+\.? \d+\. \S+/u);
  await expect(page.getByTestId("season-expected-division")).toHaveText("Viser division 3, som du er i nu. Din division i sæson 2 afgøres ved sæsonskiftet.");
  // Skrivebeskyttet: intet løb beder om ryttere endnu.
  const future = page.getByTestId("season-timeline");
  await expect(future.locator('button[data-state="planned"]').first()).toBeVisible();
  await expect(future.locator('button[data-state="missing"]')).toHaveCount(0);
  await expect(future.getByText("0/6", { exact: true })).toHaveCount(0);
  await expect(future.getByText("Mangler ryttere", { exact: true })).toHaveCount(0);
  await expect(future.getByRole("listitem").filter({ hasText: "Kommende" })).toBeVisible();
  // Tabellen beder heller ikke om ryttere: "0/8" stod i løbets hoved.
  await expect(page.getByTestId("season-matrix-entries").getByText(/^0\/\d+$/)).toHaveCount(0);
  await shot(page, "saeson2");
  await page.reload();
  await expect(page.getByTestId("season-expected-division")).toBeVisible();
  await page.getByRole("combobox", { name: "Sæson" }).selectOption({ label: "Sæson 1 (aktuel)" });
  await expect(page).not.toHaveURL(/season=/);
  await expect(page.getByTestId("season-expected-division")).toHaveCount(0);
  // Tilbage fra den kommende sæson åbner tidslinjen igen ved i dag, også på telefon.
  await expect(page.getByTestId("season-timeline").getByText("I dag", { exact: true })).toBeInViewport();
});

test("Form siger, at næste sæson kan ses, og fører derhen (#2883)", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  const nudge = page.getByTestId("next-season-nudge");
  await expect(nudge).toContainText("Sæson 2 er åben for planlægning");
  await shot(page, "naeste-saeson");
  await nudge.getByRole("button", { name: "Afvis" }).click();
  await expect(nudge).toHaveCount(0);
  await page.reload();
  await page.getByTestId("next-season-nudge").getByRole("button", { name: "Skift til sæson 2" }).click();
  await expect(page).toHaveURL(/season=2/);
  await expect(page.getByTestId("next-season-nudge")).toHaveCount(0);
});

test("rollen forklares i løbets terræn: hover og tastatur på computer, ?-knappen på telefon", async ({ page, isMobile }) => {
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [
    { race_id: "wb-preview", stage_number: 1, profile_type: "mountain", finale_type: "long_climb", distance_km: 160, elevation_gain_m: 3200 },
  ]));
  await open(page, "/planning/workbench?race=wb-preview");
  const captain = page.getByTestId("planning-squad-row").filter({ has: page.locator("select").locator("visible=true").filter({ has: page.locator('option[value="captain"]:checked') }) }).first();
  const text = "Din beskyttede leder i bjergene. Holdet trækker ham op til toppen.";
  const bubble = page.getByRole("tooltip");
  if (isMobile) {
    await captain.getByTestId("planning-role-help").click();
  } else {
    await expect(page.getByTestId("planning-role-help").locator("visible=true")).toHaveCount(0);
    await captain.getByRole("combobox", { name: /^Rolle for/ }).hover();
  }
  await expect(bubble).toHaveText(text);
  const box = (await bubble.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await shot(page, "rolle");
  if (isMobile) return;
  await page.mouse.move(2, 2);
  await expect(bubble).toHaveCount(0);
  await captain.getByRole("combobox", { name: /^Rolle for/ }).focus();
  await expect(bubble).toHaveText(text);
});

test("delt kaptajn og luksushjælper forklares også", async ({ page, isMobile }) => {
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [
    { race_id: "wb-preview", stage_number: 1, profile_type: "mountain", finale_type: "long_climb", distance_km: 160, elevation_gain_m: 3200 },
  ]));
  await open(page, "/planning/workbench");
  await page.route("**/api/races/*/selection", (route) => (route.request().method() === "GET"
    ? json(route, { ...planningSelectionSeed("wb-preview"), sprint_leader_allowed: true })
    : route.fallback()));
  await page.goto("/planning/workbench?race=wb-preview");
  const role = page.getByRole("combobox", { name: /^Rolle for/ }).locator("visible=true").nth(1);
  for (const [value, text] of [["co_captain", "Beskyttet som kaptajnen. Kaptajnen får hjælp først."], ["luxury_helper", "Han sparer sig og arbejder for kaptajnen på den afgørende stigning. Stigningen ændrer du i etapeplanen."]]) {
    await role.selectOption(value);
    const row = page.getByTestId("planning-squad-row").filter({ has: page.locator("select").locator("visible=true").filter({ has: page.locator(`option[value="${value}"]:checked`) }) }).first();
    if (isMobile) await row.getByTestId("planning-role-help").click();
    else { await page.mouse.move(2, 2); await row.getByRole("combobox", { name: /^Rolle for/ }).hover(); }
    await expect(page.getByRole("tooltip")).toHaveText(text);
    // Rollens navn skal kunne ses helt i vælgeren.
    expect(await role.evaluate((el: HTMLSelectElement) => {
      const css = getComputedStyle(el);
      const pen = document.createElement("canvas").getContext("2d")!;
      pen.font = css.font;
      return el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) - pen.measureText(el.selectedOptions[0].text).width;
    })).toBeGreaterThanOrEqual(0);
    expect(await page.getByTestId("planning-squad-table").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await shot(page, `rolle-${value}`);
    if (isMobile) {
      // Boblen dækker hverken rytterens navn eller rollevælgeren, heller ikke når rækken står nederst på skærmen.
      // Boblen flytter sig først efter rulningen, så målet gentages, til den er på plads.
      const clear = () => expect(async () => {
        const bubble = (await page.getByRole("tooltip").boundingBox())!;
        const select = (await role.boundingBox())!;
        expect(bubble.y).toBeGreaterThanOrEqual(select.y + select.height);
        expect(bubble.x + bubble.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      }).toPass({ timeout: 5000 });
      await clear();
      const help = row.getByTestId("planning-role-help");
      // Så langt ned, at knappen lige netop kan trykkes over bjælken med Gem trup.
      const free = await help.evaluate((el) => {
        const hit = () => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.left + b.width / 2, b.bottom - 2)); };
        el.scrollIntoView({ block: "end", behavior: "instant" }); // helt nede, bag bjælkerne
        for (let i = 0; i < 100 && !hit(); i++) window.scrollBy({ top: 4, behavior: "instant" });
        return { hit: hit(), below: window.innerHeight - el.getBoundingClientRect().bottom };
      });
      expect(free.hit).toBe(true);
      expect(free.below, "rækken står nederst").toBeLessThan(260);
      await expect(page.getByRole("tooltip")).toHaveText(text);
      await clear();
    }
    if (isMobile) await page.keyboard.press("Escape");
  }
});

test("Topper her og Formhul her står på rytterens linje, uden at linjen bliver højere på computer", async ({ page, isMobile }) => {
  await page.route("**/api/peak-plans/board**", (route) => (route.request().method() === "OPTIONS" ? route.fallback() : json(route, previewPeakBoard())));
  await open(page, "/planning/workbench?race=wb-navarra", { peaks: false });
  const marks = page.getByTestId("planning-form-mark").locator("visible=true");
  await expect(marks.filter({ hasText: "Topper her" })).toHaveCount(1);
  const dip = marks.filter({ hasText: "Formhul her" }).first();
  await expect(dip).toBeVisible();
  if (!isMobile) {
    const heights = await page.getByTestId("planning-squad-row").evaluateAll((rows) => [...new Set(rows.map((row) => Math.round(row.getBoundingClientRect().height)))]);
    expect(Math.max(...heights)).toBeLessThanOrEqual(38);
    const table = await page.getByTestId("planning-squad-table").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(table).toBeLessThanOrEqual(1);
  }
  await dip.click();
  await expect(page.getByRole("tooltip")).toHaveText("Formhul efter en formtop (-3 form)");
  await shot(page, "form");
});
