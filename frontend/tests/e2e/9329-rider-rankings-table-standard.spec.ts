// #9329 · Rytterranglisten på tabelstandarden (TASTE P25, docs/design/TABLE_STANDARD.md)
// bag kontakten table_rider_rankings_9329.
//
// Slukket: siden tegnes som før (den gamle DataTable, den gamle kolonne-menu).
// Tændt på computer: tabellen tegnes af den fælles StandardDataTable. Testen
// «tabellen tegnes af StandardDataTable» fejler, hvis siden tegner den gamle
// DataTable eller en håndbygget tabel i stedet.
// Tændt på telefon: D-047-tabellen som i dag (navn + tre kolonner uden rul til siden).
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { rankingRiders, rankingStats } from "./9329-rider-rankings.data.ts";
import { tableLegibility } from "./lib/table-legibility";

const RIDERS = rankingRiders(60);
const STATS = rankingStats(RIDERS);
const LEGACY_KEY = "cz.riderRankings.columns";
const ACCOUNT_KEY = "table_hidden_columns_rider_rankings";

type UiPrefsLog = { gets: number; puts: Record<string, unknown>[] };

async function openRankings(
  page: Page,
  { engine, shared = false, legacyColumns, accountPrefs, prefsLog }: {
    engine: boolean | (() => boolean);
    shared?: boolean;
    legacyColumns?: Record<string, boolean>;
    accountPrefs?: Record<string, unknown>;
    prefsLog?: UiPrefsLog;
  },
) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  // Enheden husker kontakten, som ved ethvert besøg efter det første. Ellers står den gamle tabel
  // med vilje, hvis svaret kommer efter rækkerne, og på en travl maskine målte prøven så den forkerte.
  if (engine === true) await page.addInitScript(() => localStorage.setItem("cz-table-standard:rider_rankings", "1"));
  // Små labels som i drift; versaler er bredere.
  await page.addInitScript(() => localStorage.setItem("cz_sentence_case_8725", "1"));
  // Kontoens visningsvalg (GET/PUT /api/me/ui-prefs). Kaldene logges, så testene kan se,
  // hvad siden gemmer på kontoen, og at den slukkede side ikke spørger.
  const serverPrefs: Record<string, unknown> = { ...(accountPrefs ?? {}) };
  await page.route("**/api/me/ui-prefs**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") {
      const prefs = (JSON.parse(request.postData() || "{}").prefs ?? {}) as Record<string, unknown>;
      prefsLog?.puts.push(prefs);
      Object.assign(serverPrefs, prefs);
      return json(route, { ok: true, prefs: serverPrefs, available: true });
    }
    if (prefsLog) prefsLog.gets += 1;
    return json(route, { prefs: serverPrefs, available: true });
  });
  await page.route("**/api/feature-flags**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, { flags: { sentence_case_8725: true, tanstack_table_9074: shared, table_rider_rankings_9329: typeof engine === "function" ? engine() : engine } });
  });
  await page.route("**/api/rankings/riders?**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const params = new URL(request.url()).searchParams;
    if (params.has("top") || params.has("rider_ids")) return route.fallback();
    return json(route, { data: STATS.map((row) => ({ ...row, season_id: params.get("season_id") })) });
  });
  await page.route("**/rest/v1/riders?**", (route) => {
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    if (request.method() !== "GET" || !(params.get("select") ?? "").includes("is_retired")) return route.fallback();
    const from = Number((request.headers().range ?? "").split("-")[0]) || Number(params.get("offset")) || 0;
    return json(route, from > 0 ? [] : RIDERS);
  });
  if (legacyColumns) {
    await page.addInitScript(([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    }, [LEGACY_KEY, JSON.stringify(legacyColumns)] as const);
  }
  await login(page);
  await page.goto("/standings?tab=riders");
  const table = page.getByRole("table", { name: "Rytterrangliste" });
  await expect(table.locator("tbody tr").first()).toBeVisible();
  return table;
}

// Det friske svar gemmer en forhåndshentning til næste besøg. Behold alle visningsvalg.
async function reloadWithEngine(page: Page) {
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cz-table-standard:rider_rankings"))).toBe("1");
  // Kommer svaret, efter at rækkerne er vist, bliver den gamle tabel stående til næste besøg.
  await page.reload();
}

async function checkWidths(table: Locator) {
  await table.page().evaluate(() => document.fonts.ready);
  const clipped = await table.locator("th, td").evaluateAll(cells => cells.flatMap(cell =>
    [cell, ...cell.querySelectorAll("*")].filter(el =>
      el.clientWidth > 0 && el.scrollWidth > el.clientWidth && !el.closest(".sr-only")
    ).map(el => [cell.textContent, el.tagName, el.scrollWidth, el.clientWidth])
  ));
  expect(clipped.slice(0, 10)).toEqual([]);
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 640;
const firstRiderHref = (table: ReturnType<Page["getByRole"]>) =>
  table.locator("tbody tr").first().getByRole("link").first();

test.describe("Rytterranglisten bag table_rider_rankings_9329 (#9329)", () => {
  // Ejer 23/12: pladsen har sin egen kolonne allerførst, og flaget står før navnet.
  const standardOrder = ([rider, nation, ...rest]: string[]) => ["Plads", nation, rider, ...rest];

  test("1440 px: dagens kolonner plus Plads, flag før navn og ingen afskårne celler", async ({ page }) => {
    test.skip(isPhone(page), "kun computer");
    await page.setViewportSize({ width: 1440, height: 900 });
    let enabled = false;
    const table = await openRankings(page, { engine: () => enabled });
    const headers = async () => (await table.getByRole("columnheader").allTextContents()).map(text => text.replaceAll("\u2060", ""));
    const view = page.getByRole("combobox", { name: "Visning", exact: true });
    const heights = () => table.locator("tbody tr").evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
    await page.evaluate(() => document.fonts.ready);
    const before = await heights();
    const overview = await headers();
    const region = page.locator("[data-table-frame] [role=region]");
    const sideways = () => table.evaluate(el => el.parentElement!.scrollWidth - el.parentElement!.clientWidth);
    const beforeScroll = await sideways();
    expect(overview).toHaveLength(15);
    await view.selectOption("wins");
    const beforeWins = await heights();
    const wins = await headers();
    expect(wins).toHaveLength(7);

    enabled = true;
    await reloadWithEngine(page);
    await expect(page.locator('[data-table-engine="standard"] tbody tr')).toHaveCount(RIDERS.length);
    await expect(table.getByRole("columnheader")).toHaveCount(overview.length + 1);
    expect(await headers()).toEqual(standardOrder(overview));
    await checkWidths(table);
    expect((await heights()).every((height, i) => height <= before[i])).toBe(true);
    // Ejer 23/12: hele ord og luft går forud; tabellen må rulle, men aldrig længere end i dag.
    expect(await sideways()).toBeLessThanOrEqual(beforeScroll);
    await page.getByTestId("table-columns-open").click();
    const sheet = page.getByRole("dialog");
    for (const day of ["Gule dage", "Grønne dage", "Prikdage", "Hvide dage"]) {
      await sheet.getByRole("button", { name: `Vis ${day}`, exact: true }).click();
    }
    await page.keyboard.press("Escape");
    await expect(table.getByRole("columnheader")).toHaveCount(20);
    await checkWidths(table);
    await view.selectOption("wins");
    expect(await headers()).toEqual(standardOrder(wins));
    expect((await heights()).every((height, i) => height <= beforeWins[i])).toBe(true);
    await checkWidths(table);
    expect(await region.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("1440 px: alle standardkolonner er hele på de øvrige fire sprog", async ({ page }) => {
    test.skip(isPhone(page), "kun computer");
    await page.setViewportSize({ width: 1440, height: 900 });
    await openRankings(page, { engine: true });
    const table = page.locator('[data-table-engine="standard"] table');
    for (const [lang, rank] of Object.entries({ en: "Rank", es: "Puesto", fr: "Rang", nl: "Plaats" })) {
      await page.evaluate(code => sessionStorage.setItem("e2e_lang", code), lang);
      await page.reload();
      await expect(table.locator("tbody tr")).toHaveCount(RIDERS.length);
      await expect(table.locator("th").first()).toHaveText(rank);
      await expect(table.locator("th")).toHaveCount(16);
      await checkWidths(table);
      const { cut, tight, brokenHeads } = await tableLegibility(page);
      expect({ cut, tight, brokenHeads }, lang).toEqual({ cut: [], tight: [], brokenHeads: [] });
    }
  });

  test("390 px: et telefonvalg fra den slukkede tabel overlever tænding og genindlæsning", async ({ page }) => {
    test.skip(!isPhone(page), "kun telefon");
    await page.setViewportSize({ width: 390, height: 844 });
    let enabled = false;
    const table = await openRankings(page, { engine: () => enabled, accountPrefs: { [ACCOUNT_KEY]: "yellow_days" } });
    const snapshot = () => table.locator("th, td").allTextContents();
    const saved = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("cz:table-cols:v2:")));
    const initial = await snapshot();
    await page.getByTestId("table-columns-open").click();
    await page.getByRole("dialog").getByRole("button", { name: "Gule dage", exact: true }).click();
    await page.keyboard.press("Escape");
    const yellow = table.getByRole("columnheader", { name: "Gule dage", exact: true });
    await expect(yellow).toBeVisible();
    const choice = await saved();
    expect(choice).toHaveLength(1);
    expect(JSON.parse(choice[0][1])).toContain("yellow_days");
    const before = await snapshot();
    expect(before).not.toEqual(initial);
    enabled = true;
    await reloadWithEngine(page);
    await expect(yellow).toBeVisible();
    expect(await snapshot()).toEqual(before);
    expect(await saved()).toEqual(choice);
    expect(await table.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("tanstack_table_9074 alene tænder ikke rytterranglisten", async ({ page }) => {
    // Selv et husket ja til ranglisten taber til det friske nej.
    await page.addInitScript(() => localStorage.setItem("cz-table-standard:rider_rankings", "1"));
    const table = await openRankings(page, { engine: false, shared: true });
    await expect.poll(() => page.evaluate(() => localStorage.getItem("cz-table-standard:rider_rankings"))).toBeNull();
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(table.getByRole("columnheader")).toHaveCount(isPhone(page) ? 4 : 15);
    if (!isPhone(page)) await expect(page.getByTestId("table-columns-open")).toContainText("2/6");
  });

  test("kontakten slukket: siden tegnes af den gamle tabel som før", async ({ page }) => {
    const prefsLog: UiPrefsLog = { gets: 0, puts: [] };
    const table = await openRankings(page, { engine: false, prefsLog });
    await expect(page.locator('[data-table-engine="standard"]')).toHaveCount(0);
    await expect(page.locator("[data-table-frame]")).toHaveCount(0);
    await expect(page.locator("[data-table-rail]")).toHaveCount(0);
    await expect(firstRiderHref(table)).toHaveAttribute("href", "/riders/rider-9329-1");
    if (isPhone(page)) return;

    // Nation er sin egen kolonne, og kolonne-knappen er den gamle menu med de seks valgfri.
    await expect(table.getByRole("columnheader", { name: "Nation", exact: true })).toBeVisible();
    await expect(page.getByTestId("table-columns-open")).toContainText("2/6");
    await expect(table.getByRole("columnheader", { name: "Top 3", exact: true })).toBeVisible();
    await expect(table.getByRole("columnheader", { name: "Gule dage", exact: true })).toHaveCount(0);
    // Slukket spørger siden ikke kontoen om kolonnevalget (som før, også på netværket).
    expect(prefsLog.gets + prefsLog.puts.length).toBe(0);
  });

  test("kontakten tændt: tabellen tegnes af StandardDataTable (ikke DataTable eller egen tabel)", async ({ page }) => {
    test.skip(isPhone(page), "telefonen har sin egen test nedenfor");
    const table = await openRankings(page, { engine: true });

    const engine = page.locator('[data-table-engine="standard"]');
    await expect(engine).toHaveCount(1);
    await expect(engine.getByRole("table", { name: "Rytterrangliste" })).toHaveCount(1);
    // Kun ÉN tabel i sidens indhold, og den ligger i TanStack-tabellens ramme.
    await expect(page.locator("main table")).toHaveCount(1);
    await expect(engine.locator("[data-table-frame] table")).toHaveCount(1);
    await expect(table.locator("tbody tr")).toHaveCount(RIDERS.length);

    // Sortering går gennem tabellens model: aria-sort følger klikket.
    const points = table.getByRole("columnheader", { name: "Point", exact: true });
    await expect(points).toHaveAttribute("aria-sort", "descending");
    await points.getByRole("button").click();
    await expect(points).toHaveAttribute("aria-sort", "ascending");
    await expect(firstRiderHref(table)).toHaveAttribute("href", `/riders/rider-9329-${RIDERS.length}`);
    await points.getByRole("button").click();
    await expect(firstRiderHref(table)).toHaveAttribute("href", "/riders/rider-9329-1");

    // Ingen guld-tal (fælles regel på #9329): hverken nummer 1 eller den sorterede kolonne.
    await expect(table.locator("tbody .text-cz-accent-t")).toHaveCount(0);
  });

  test("kontakten tændt: fast overskrift, fast navneblok, skinne nederst og lave rækker", async ({ page }) => {
    test.skip(isPhone(page), "tabelstandardens computer-krav");
    await page.setViewportSize({ width: 1024, height: 900 });
    const table = await openRankings(page, { engine: true });
    const frame = page.locator("[data-table-frame]");
    const mode = await frame.getAttribute("data-table-frame");

    // Tabelstandardens rækkehøjde med mus.
    const rowHeights = await table.locator("tbody tr").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
    expect(Math.max(...rowHeights)).toBeLessThanOrEqual(33);
    expect(Math.max(...rowHeights) - Math.min(...rowHeights)).toBeLessThanOrEqual(1);

    const nation = table.getByRole("columnheader", { name: "Nation", exact: true });
    const nationButton = nation.getByRole("button");
    // Første klik er faldende (som på den slukkede side): SLO øverst, derefter BEL.
    await nationButton.click();
    await expect(table.locator("tbody tr").first().locator(".fi-si")).toHaveCount(1);
    await expect(nation).toHaveAttribute("aria-sort", "descending");
    await nationButton.click();
    await expect(table.locator("tbody tr").first().locator(".fi-be")).toHaveCount(1);

    test.skip(mode !== "page", "browseren tegner rammen som boks (ældre CSS); resten gælder side-rul");

    // Skinnen står nederst på skærmen, når tabellen er bredere end rammen.
    const rail = page.locator("[data-table-rail]");
    await expect(rail).toBeVisible();
    const railGap = await rail.evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);
    expect(Math.abs(railGap)).toBeLessThanOrEqual(1);

    // Overskriften står fast, når siden ruller.
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    const headTop = await table.locator("thead th").first().evaluate((th) => th.getBoundingClientRect().top);
    expect(headTop).toBeGreaterThanOrEqual(0);
    expect(headTop).toBeLessThanOrEqual(2);

    // Navneblokken står fast ved rul til siden (skinnen flytter tabellen).
    const nameCell = table.locator("tbody tr").nth(30).locator("td").nth(2);
    const flag = table.locator("tbody tr").nth(30).locator("td").nth(1);
    const flagLeft = await flag.evaluate(td => td.getBoundingClientRect().left);
    const before = await nameCell.evaluate((td) => td.getBoundingClientRect().left);
    await rail.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    await expect.poll(() => frame.locator("[role=region]").evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    const after = await nameCell.evaluate((td) => td.getBoundingClientRect().left);
    expect(Math.abs(await flag.evaluate(td => td.getBoundingClientRect().left) - flagLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("kontakten tændt: søgning beholder rytterens rigtige placering (#9493)", async ({ page }) => {
    test.skip(isPhone(page), "telefonen er den gamle tabel, som #9493 selv tester");
    const table = await openRankings(page, { engine: true });
    // De opdigtede ryttere 7, 27 og 47 hedder alle Gianni Novak.
    await page.getByRole("searchbox").fill("Gianni Novak");
    const rows = table.locator("tbody tr");
    await expect(rows).toHaveCount(3);
    const ranks = await rows.evaluateAll((trs) => trs.map((tr) => tr.querySelector("td")?.textContent?.trim().match(/^\d+/)?.[0]));
    expect(ranks).toEqual(["7", "27", "47"]);
  });

  test("kontakten tændt: pil ned og Enter åbner næste rytter, ikke landets flag", async ({ page }) => {
    test.skip(isPhone(page), "piletasterne hører til computerens tabel");
    const table = await openRankings(page, { engine: true });
    const rows = table.locator("tbody tr");
    // Flaget er en knap til landet som i dag, men piletasterne går fra rytter til rytter.
    await expect(rows.first().locator("td").nth(1).getByRole("button")).toHaveCount(1);

    await rows.first().getByRole("link", { name: /.+/ }).first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(":focus")).toHaveAttribute("href", "/riders/rider-9329-2");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(":focus")).toHaveAttribute("href", "/riders/rider-9329-3");
    await page.keyboard.press("ArrowUp");
    await expect(page.locator(":focus")).toHaveAttribute("href", "/riders/rider-9329-2");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/riders\/rider-9329-2$/);
  });

  test("kontakten tændt: «Kolonner N/M» åbner arket med grupper, og valget gemmes på kontoen", async ({ page }) => {
    test.skip(isPhone(page), "telefonen bruger sit eget ark");
    const prefsLog: UiPrefsLog = { gets: 0, puts: [] };
    const table = await openRankings(page, { engine: true, prefsLog });
    const open = page.getByTestId("table-columns-open");
    await expect(open).toContainText("16/20");

    await open.click();
    const sheet = page.getByRole("dialog");
    for (const group of ["Rytter", "Resultater", "Sejre", "Trøjedage"]) {
      await expect(sheet.getByText(group, { exact: true }).first()).toBeVisible();
    }
    // Navneblokken er låst; alt andet kan slås til og fra.
    await expect(sheet.getByRole("button", { name: "Skjul Rytter", exact: true })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Skjul Nation", exact: true })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Skjul Hold", exact: true }).click();
    await sheet.getByRole("button", { name: "Vis Gule dage", exact: true }).click();
    await page.keyboard.press("Escape");

    await expect(open).toContainText("16/20");
    await expect(table.getByRole("columnheader", { name: "Hold", exact: true })).toHaveCount(0);
    await expect(table.getByRole("columnheader", { name: "Gule dage", exact: true })).toBeVisible();
    // Kontoen får de skjulte kolonner i tabellens rækkefølge; det gamle enhedsvalg røres ikke.
    await expect.poll(() => prefsLog.puts.at(-1)?.[ACCOUNT_KEY]).toBe("team,+yellow_days");
    expect(prefsLog.puts.every((prefs) => Object.keys(prefs).join() === ACCOUNT_KEY)).toBe(true);
    expect(await page.evaluate((key) => window.localStorage.getItem(key), LEGACY_KEY)).toBeNull();

    // «Sejre»: kun navneblokken, status, hold og de tre sejrstal; valget for hold følger med.
    await page.getByRole("combobox", { name: "Visning", exact: true }).selectOption("wins");
    await expect(open).toContainText("7/8");
    const headers = await table.getByRole("columnheader").allInnerTexts();
    // Overskrifterne står med store bogstaver (CSS), så sammenligningen er uden hensyn til det.
    expect(headers.slice(3).map((text) => text.replace(/[^\p{L} ]/gu, "").replace(/\s+/g, " ").trim().toLowerCase()))
      .toEqual(["status", "samlet", "klassikere", "sejre i alt"]);
    await expect(page.locator('[data-table-engine="standard"]')).toHaveCount(1);
  });

  test("Sejre bevarer Overbliks skjulte sejrstal ved et nyt kolonnevalg", async ({ page }) => {
    test.skip(isPhone(page), "kun computer");
    const table = await openRankings(page, { engine: true, accountPrefs: { [ACCOUNT_KEY]: "gc_wins" } });
    const gc = table.getByRole("columnheader", { name: "Samlet", exact: true });
    const view = page.getByRole("combobox", { name: "Visning", exact: true });
    await expect(gc).toHaveCount(0);
    await view.selectOption("wins");
    await expect(gc).toBeVisible();
    await page.getByTestId("table-columns-open").click();
    await page.getByRole("button", { name: "Skjul Hold", exact: true }).click();
    await page.keyboard.press("Escape");
    await view.selectOption("overview");
    await expect(table.getByRole("columnheader", { name: "Point", exact: true })).toBeVisible();
    await expect(gc).toHaveCount(0);
    await expect(table.getByRole("columnheader", { name: "Hold", exact: true })).toHaveCount(0);
  });

  test("kontakten tændt: det gamle enhedsvalg er startpunktet", async ({ page }) => {
    test.skip(isPhone(page), "telefonen bruger sit eget ark");
    const table = await openRankings(page, {
      engine: true,
      legacyColumns: { top3: false, top10: true, yellow_days: true, green_days: false, polka_days: false, white_days: false },
    });
    await expect(page.getByTestId("table-columns-open")).toContainText("16/20");
    await expect(table.getByRole("columnheader", { name: "Top 3", exact: true })).toHaveCount(0);
    await expect(table.getByRole("columnheader", { name: "Top 10", exact: true })).toBeVisible();
    await expect(table.getByRole("columnheader", { name: "Gule dage", exact: true })).toBeVisible();
  });

  test("kontakten tændt: kontoens valg vinder over det gamle enhedsvalg", async ({ page }) => {
    test.skip(isPhone(page), "telefonen bruger sit eget ark");
    const table = await openRankings(page, {
      engine: true,
      legacyColumns: { top3: false },
      accountPrefs: { [ACCOUNT_KEY]: "top10,+yellow_days" },
    });
    await expect(page.getByTestId("table-columns-open")).toContainText("16/20");
    await expect(table.getByRole("columnheader", { name: "Top 3", exact: true })).toBeVisible();
    await expect(table.getByRole("columnheader", { name: "Top 10", exact: true })).toHaveCount(0);
    await expect(table.getByRole("columnheader", { name: "Gule dage", exact: true })).toBeVisible();
  });

  test("390 px: navn og de samme tre kolonner uden rul til siden", async ({ page }) => {
    test.skip(!isPhone(page), "kun telefon");
    await page.setViewportSize({ width: 390, height: 844 });
    let enabled = false;
    const table = await openRankings(page, { engine: () => enabled });
    const before = await table.locator("th, td").allTextContents();
    enabled = true;
    await reloadWithEngine(page);
    await expect(table.locator("tbody tr")).toHaveCount(RIDERS.length);
    expect(await table.locator("th, td").allTextContents()).toEqual(before);
    await expect(page.locator("[data-table-frame]")).toHaveCount(0);
    await expect(table.getByRole("columnheader")).toHaveCount(4);
    const width = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await table.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(width);
    // «Fuld tabel» findes stadig i kolonne-arket.
    await page.getByTestId("table-columns-open").click();
    await expect(page.getByRole("button", { name: "Fuld tabel", exact: true })).toBeVisible();
  });
});
