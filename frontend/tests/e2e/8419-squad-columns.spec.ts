// #8419 · Truppens kolonner staar stille (ejer 29/12, tegning 2): et kryds flytter ingen kolonne, og løbets navn
// står på sin egen linje. Kun computeren; telefonen har ingen kolonner til rolle og status.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

const RACE = "wb-preview";
const LONG = "Klassieker van Brugge";
const MOVED = "Yeison Ferreyra";
const NOW = new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`);

test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name.startsWith("mobile"), "gælder computerens kolonner");
  await installNetworkMocks(page);
  await stabilizePage(page);
});

/** Løbet uden trup, så det første kryds er det første rollevalg. `many`: en skadet rytter med dato og flere mærker. */
async function open(page: Page, { width = 1440, lang = "", many = false, every = false, columns = null as string[] | null, race = LONG } = {}) {
  await page.setViewportSize({ width, height: 900 });
  const on = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, async (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return json(route, body(new URL(route.request().url())));
  });
  await on("**/api/races/*/selection", (url) => {
    const seed = planningSelectionSeed(url.pathname.split("/").at(-2)!)!;
    return {
      ...seed,
      selection: null,
      bound_riders: [...seed.bound_riders, ...(every ? [{ ...seed.bound_riders[0], rider_id: seed.riders.find((r) => r.name === "Joaquin Ibarra")!.id }] : [])].map((b) => ({ ...b, bound_race_name: race })),
      riders: seed.riders.map((r) => (many && r.name === "Jonas Baumann" ? { ...r, injured: true, outgoing: true } : every && r.name === "Joaquin Ibarra" ? { ...r, outgoing: true, overAge: true } : r)),
    };
  });
  await on("**/api/races/selection/season**", () => ({ ...PLANNING_SEASON_SEED, entries: PLANNING_SEASON_SEED.entries.filter((e: { race_id: string }) => e.race_id !== RACE) }));
  // Assistentens valg: Yeison Ferreyra kan flyttes hertil.
  await on("**/api/races/distribution**", () => ({ columns: [], externalBindings: {} }));
  await on("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true, tanstack_table_9074: true, race_page_v6: true } }));
  await page.clock.setFixedTime(NOW);
  await login(page);
  await page.addInitScript(([l, c]) => {
    if (l) { localStorage.setItem("cz_lang", l); sessionStorage.setItem("e2e_lang", l); }
    if (c) localStorage.setItem("cz-planning-squadColumns", c);
  }, [lang, columns ? JSON.stringify(columns) : ""]);
  await page.goto(`/planning/workbench?race=${RACE}`);
  await expect(row(page, MOVED)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}

const table = (page: Page) => page.getByTestId("planning-squad-table");
const row = (page: Page, name: string) => page.getByTestId("planning-squad-row").filter({ hasText: name });
const tick = (page: Page, name: string) => row(page, name).getByRole("checkbox").locator("visible=true").first().click();
/** Hvor hver kolonne begynder, rækkernes højde, og om tabellen ruller vandret. */
const shape = (page: Page) => table(page).evaluate((el) => ({
  left: [...el.querySelectorAll("th")].filter((h) => h.getClientRects().length).map((h) => Math.round(h.getBoundingClientRect().left)),
  heights: [...new Set([...el.querySelectorAll('[data-testid="planning-squad-row"]')].map((r) => Math.round(r.getBoundingClientRect().height)))],
  scroll: el.scrollWidth - el.clientWidth,
}));

for (const [name, options] of Object.entries({
  "1440 px": {}, "1920 px": { width: 1920 }, "1280 px": { width: 1280 }, "1200 px": { width: 1200 },
  "alle kolonner": { columns: ["status", "fatigue", "load"] }, "flere mærker": { many: true, width: 1280 }, "alle mærker 1280 px": { every: true, width: 1280 }, "alle mærker 1440 px": { every: true }, "alle mærker 1920 px": { every: true, width: 1920 },
  engelsk: { lang: "en" }, spansk: { lang: "es" }, fransk: { lang: "fr" }, nederlandsk: { lang: "nl" }, "fransk 1200 px": { lang: "fr", width: 1200 }, "spansk 1200 px": { lang: "es", width: 1200 }, "nederlandsk 1200 px": { lang: "nl", width: 1200 }, "engelsk 1200 px": { lang: "en", width: 1200 },
})) {
  test(`et kryds flytter ingen kolonne (${name})`, async ({ page }) => {
    await open(page, options);
    const before = await shape(page);
    await tick(page, MOVED);
    await expect(row(page, MOVED).locator("select:visible")).toBeVisible();
    await page.waitForTimeout(300);
    const after = await shape(page);
    if (process.env.SHOW_SHAPE) console.log(name, JSON.stringify({ before, after }));
    expect(after.left).toEqual(before.left);
    expect(after.heights).toEqual(before.heights);
    // Rækkerne er lige så høje som før ændringen; kun en rytter med mange mærker i en smal tabel må bryde.
    if (!/mærker/.test(name)) expect(Math.max(...before.heights)).toBeLessThanOrEqual(/1200/.test(name) ? 41 : 33);
    else expect(before.heights.filter((h) => h > 41).length).toBeLessThanOrEqual(1);
    // Et kryds mere (en hjælper) flytter heller ikke noget.
    await tick(page, "Zhen Ren");
    await page.waitForTimeout(200);
    expect((await shape(page)).left).toEqual(before.left);
    expect(before.scroll).toBeLessThanOrEqual(1);
    expect(after.scroll).toBeLessThanOrEqual(1);
  });
}

test("løbets navn står helt på sin egen linje, før og efter krydset", async ({ page }) => {
  await open(page, { width: 1920 });
  const mark = row(page, MOVED).getByTestId("planning-busy-race");
  const whole = () => mark.evaluate((el) => [...el.children].every((line) => line.scrollWidth <= line.clientWidth + 1));
  await expect(mark).toHaveText(`Kører${LONG}`);
  expect(await whole()).toBe(true);
  await tick(page, MOVED);
  await expect(mark).toHaveText(`Flyttes fra${LONG}`);
  expect(await whole()).toBe(true);
});

test("et meget langt løbsnavn gør ikke statuskolonnen bredere end før, og tabellen beholder Type", async ({ page }) => {
  const name = "Circuit des Vallons de la Haute Meuse";
  await open(page, { race: name });
  const mark = row(page, MOVED).getByTestId("planning-busy-race");
  await expect(mark).toHaveText(`Kører${name}`);
  expect((await mark.boundingBox())!.width).toBeLessThanOrEqual(160.5); // 10rem, som før
  await expect(table(page)).not.toHaveAttribute("data-tight", "true");
  await mark.hover();
  await expect(page.getByRole("tooltip")).toContainText(name); // hele navnet står i boblen
});

test("Rask igen bryder kun, når tabellen ellers ville rulle vandret", async ({ page }) => {
  await open(page, { width: 1200 });
  await expect(table(page)).toHaveAttribute("data-tight", "true");
  await expect(table(page)).not.toHaveAttribute("data-crowded", "true");
  for (const fit of await page.getByTestId("planning-fit-again").filter({ visible: true }).all())
    expect((await fit.boundingBox())!.height).toBeLessThanOrEqual(18); // én linje
});

for (const lang of ["es", "fr", "nl"]) test(`den smalleste tabel ruller ikke vandret, når den åbnes (${lang})`, async ({ page }) => {
  await open(page, { lang, width: 1024 });
  expect((await shape(page)).scroll).toBeLessThanOrEqual(1);
});
