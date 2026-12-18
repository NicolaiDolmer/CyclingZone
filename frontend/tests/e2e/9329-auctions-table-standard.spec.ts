// #9329: Auktioner på tabelstandarden (TASTE P25) bag kontakten `tanstack_table_9074`.
// Tændt: tabellen tegnes af den fælles TanstackDataTable (ikke den gamle DataTable,
// ikke en håndbygget tabel), overskriften følger siden, navnet står fast til venstre,
// Byd står fast til højre, og scrollbaren står i skinnen nederst på skærmen.
// Slukket: den samme tabel som før. Telefon: D-047 som før.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, corsHeaders, json, AUCTIONS } from "./fixtures.js";

const LEGACY_KEY = "cz-auctions-visible-stats-v3";
const PREF_KEY = "table_hidden_columns_auctions";

async function mockFlag(page: Page, on: boolean) {
  await page.route("**/api/feature-flags**", (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ flags: { tanstack_table_9074: on } }),
    });
  });
}

/** Kontoens visningsvalg (GET/PUT /api/me/ui-prefs) i testens egen hukommelse. */
async function mockUiPrefs(page: Page, initial: Record<string, unknown> = {}) {
  const state = { prefs: { ...initial }, puts: [] as Record<string, unknown>[] };
  await page.route("**/api/me/ui-prefs", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") {
      const body = JSON.parse(request.postData() || "{}");
      state.puts.push(body.prefs ?? {});
      state.prefs = { ...state.prefs, ...(body.prefs ?? {}) };
    }
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ ok: true, available: true, prefs: state.prefs }),
    });
  });
  return state;
}

/** Flere auktioner end skærmen kan vise, så siden ruller (samme rytterdata, egne id'er). */
async function mockManyAuctions(page: Page, count: number) {
  const rows = Array.from({ length: count }, (_, i) => (i === 0 ? AUCTIONS[0] : {
    ...AUCTIONS[0],
    id: `auction-9329-${i}`,
    rider_id: `rider-9329-${i}`,
    current_price: 50000 + i * 5000,
    rider: { ...AUCTIONS[0].rider, id: `rider-9329-${i}`, lastname: `Hansen ${i}` },
  }));
  await page.route("**/rest/v1/auctions?*", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (!request.url().includes("status=in.")) return route.fallback();
    return json(route, rows);
  });
}

const visibleTable = (page: Page) => page.locator("table[data-sortable]").filter({ visible: true });
const headerTexts = async (page: Page) =>
  (await visibleTable(page).locator("thead th").allTextContents()).map((text) => text.replace(/\u2060/g, "").trim());

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("Auktioner med tanstack_table_9074 tændt tegnes af TanstackDataTable, ikke af den gamle DataTable eller en håndbygget tabel", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel; telefonen har sin egen test nedenfor.");
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");

  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row).toBeVisible();
  // Den fælles TanStack-tabel sætter selv mærket; den gamle DataTable har det ikke.
  const engine = page.locator("[data-table-engine='tanstack']");
  await expect(engine).toHaveCount(1);
  // Sidens eneste synlige tabel er TanStack-tabellen, og auktionens række står i den.
  await expect(visibleTable(page)).toHaveCount(1);
  await expect(engine.locator("table[data-sortable]")).toHaveCount(1);
  await expect(engine.locator("[data-auction-row='auction-1']")).toHaveCount(1);
  await expect(page.locator("main table").filter({ visible: true })).toHaveCount(1);
  // Standardens ramme (TableFrame) omslutter tabellen.
  await expect(engine.locator("[data-table-frame] table[data-sortable]")).toHaveCount(1);
});

test("tændt på computer: bud og tid i hver sin kolonne, navn fast til venstre, Byd fast til højre, skinnen nederst på skærmen", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await mockManyAuctions(page, 40);
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row).toBeVisible();
  await expect(page.locator("[data-auction-row]").filter({ visible: true })).toHaveCount(40);

  const headers = await headerTexts(page);
  expect(headers.slice(0, 3)).toEqual(["Rytter", "Højeste bud", "Tid tilbage"]);
  expect(headers.at(-1)).toBe("Byd");
  expect(headers).not.toContain("Nation");
  // Sortering går gennem tabellens model: overskriften for den aktive kolonne bærer aria-sort.
  await expect(visibleTable(page).locator("thead th[aria-sort]")).toHaveText(/Tid tilbage/);
  await visibleTable(page).locator("thead th").filter({ hasText: "Højeste bud" }).getByRole("button").click();
  await expect(visibleTable(page).locator("thead th[aria-sort]")).toHaveText(/Højeste bud/);

  const layout = await page.evaluate(() => {
    const table = [...document.querySelectorAll<HTMLTableElement>("table[data-sortable]")].find((t) => t.offsetParent !== null)!;
    const scroller = table.parentElement!;
    const ths = [...table.querySelectorAll<HTMLElement>("thead th")];
    const tr = table.querySelector<HTMLElement>("tbody tr")!;
    const tds = [...tr.children] as HTMLElement[];
    const style = (el: Element) => getComputedStyle(el);
    const rail = document.querySelector<HTMLElement>("[data-table-rail]");
    const controls = [...tds.at(-1)!.querySelectorAll<HTMLElement>("input, button")].filter((el) => el.offsetParent !== null);
    return {
      frame: document.querySelector("[data-table-frame]")?.getAttribute("data-table-frame"),
      scrollY: window.scrollY,
      tableBottomBelowViewport: table.getBoundingClientRect().bottom > window.innerHeight,
      overflowY: style(scroller).overflowY,
      maxHeight: style(scroller).maxHeight,
      wide: scroller.scrollWidth > scroller.clientWidth,
      nameTh: { position: style(ths[0]).position, left: style(ths[0]).left },
      nameTd: { position: style(tds[0]).position, left: style(tds[0]).left },
      bidTh: { position: style(ths.at(-1)!).position, right: style(ths.at(-1)!).right },
      bidTd: { position: style(tds.at(-1)!).position, right: style(tds.at(-1)!).right },
      headTop: style(ths[1]).position,
      rowHeight: tr.getBoundingClientRect().height,
      controlHeights: controls.map((el) => Math.round(el.getBoundingClientRect().height)),
      railBottomVsViewport: rail ? Math.round(rail.getBoundingClientRect().bottom - window.innerHeight) : null,
      flagInName: Boolean(tds[0].querySelector("img, svg, [role='img']")),
    };
  });
  // Navnet (med flaget) står fast til venstre, Byd til højre (stickyEnd).
  expect(layout.nameTh).toEqual({ position: "sticky", left: "0px" });
  expect(layout.nameTd).toEqual({ position: "sticky", left: "0px" });
  expect(layout.bidTh).toEqual({ position: "sticky", right: "0px" });
  expect(layout.bidTd).toEqual({ position: "sticky", right: "0px" });
  expect(layout.flagInName).toBe(true);
  expect(layout.headTop).toBe("sticky");
  // Den faste 240 px-boks styrer ikke længere tabellen: rammen har ingen højdegrænse
  // i page-formen (Chromium), og fallback-boksen måler selv sin top.
  expect(layout.frame).toBe("page");
  expect(layout.overflowY).toBe("clip");
  expect(layout.maxHeight).toBe("none");
  // Tabellen er bredere end rammen og længere end skærmen: skinnen (scrollbaren)
  // står nederst på skærmen, før spilleren har rullet.
  expect(layout.wide).toBe(true);
  expect(layout.scrollY).toBe(0);
  expect(layout.tableBottomBelowViewport).toBe(true);
  expect(layout.railBottomVsViewport).toBe(0);
  // Rækker 33 px, kontroller 26 px (TASTE P25 punkt 4).
  expect(layout.rowHeight).toBeGreaterThanOrEqual(32.5);
  expect(layout.rowHeight).toBeLessThanOrEqual(33.5);
  expect(layout.controlHeights.length).toBeGreaterThanOrEqual(3);
  for (const height of layout.controlHeights) expect(height).toBe(26);

  // Overskriften følger siden: efter rul ned står den øverst på skærmen, og
  // rækkerne ruller ind under den. Skinnen står stadig nederst.
  await page.evaluate(() => window.scrollTo(0, 700));
  await expect.poll(() => page.evaluate(() => {
    const table = [...document.querySelectorAll<HTMLTableElement>("table[data-sortable]")].find((t) => t.offsetParent !== null)!;
    const head = table.querySelector("thead th")!.getBoundingClientRect();
    const firstRow = table.querySelector("tbody tr")!.getBoundingClientRect();
    const rail = document.querySelector("[data-table-rail]")!.getBoundingClientRect();
    return window.scrollY === 700 && Math.round(head.top) === 0 && firstRow.bottom < head.top && Math.round(rail.bottom) === window.innerHeight;
  })).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));

  // Budfelterne flugter ned gennem rækkerne, selv om Byd og Hæv ikke er lige brede.
  const inputLefts = await page.evaluate(() => {
    const table = [...document.querySelectorAll<HTMLTableElement>("table[data-sortable]")].find((t) => t.offsetParent !== null)!;
    return [...table.querySelectorAll<HTMLInputElement>("tbody td:last-child input")].map((input) => Math.round(input.getBoundingClientRect().left));
  });
  expect(inputLefts.length).toBeGreaterThan(1);
  expect(new Set(inputLefts).size).toBe(1);

  // Budgivningen i rækken virker som før.
  await expect(row.getByRole("button", { name: /^(Byd|Hæv)$/ })).toBeVisible();
  await expect(row.getByTestId("auction-more-auction-1")).toBeVisible();
});

test("tændt: det gamle valg på enheden flyttes med, og kolonnearket gemmer på kontoen", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Kolonnearket på computeren.");
  await mockFlag(page, true);
  const prefs = await mockUiPrefs(page);
  await page.addInitScript(([key]) => {
    window.localStorage.setItem("cz-auctions-show-feed", "0");
    // Spilleren havde valgt to evner på enheden, før kontakten blev tændt.
    if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, JSON.stringify(["climbing", "sprint"]));
  }, [LEGACY_KEY]);
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();

  // Kun de to evner fra det gamle valg vises; alle andre kolonner er der stadig.
  const before = await headerTexts(page);
  expect(before).toHaveLength(13);
  expect(before.slice(10, 12)).toEqual(["CLM", "SPR"]);
  expect(before.slice(0, 10)).toEqual(["Rytter", "Højeste bud", "Tid tilbage", "Alder", "Status", "Rating", "Potentiale", "Værdi", "Løn", "Sælger"]);
  expect(before.at(-1)).toBe("Byd");

  // «Kolonner N/M»: 13 af 28 (11 faste kolonner + 2 af de 17 evner).
  const columnsButton = page.getByRole("button", { name: /13\/28/ });
  await expect(columnsButton).toBeVisible();
  await columnsButton.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.locator("h3")).toHaveText(["Rytter", "Auktion", "Niveau", "Økonomi", "Evner"]);
  const economy = sheet.locator("section").filter({ has: page.locator("h3", { hasText: "Økonomi" }) });
  await economy.getByRole("button", { name: "Skjul alle" }).click();

  await expect.poll(() => headerTexts(page)).not.toContain("Værdi");
  expect(await headerTexts(page)).not.toContain("Løn");
  // Første ændring skriver hele valget (også det flyttede) til kontoen.
  await expect.poll(() => prefs.puts.length).toBeGreaterThan(0);
  const saved = String(prefs.puts.at(-1)?.[PREF_KEY] ?? "").split(",");
  expect(saved).toEqual(expect.arrayContaining(["value", "salary", "tempo", "time_trial"]));
  expect(saved).not.toContain("climbing");
  expect(saved).not.toContain("sprint");
  expect(saved).not.toContain("name");
  expect(saved).not.toContain("bid");
  // Det gamle valg bliver liggende, så en slukket kontakt viser det samme som før.
  expect(await page.evaluate((key) => window.localStorage.getItem(key), LEGACY_KEY)).toBe(JSON.stringify(["climbing", "sprint"]));
});

test("slukket: den gamle tabel med samme kolonner som før, og intet hentes fra kontoens kolonnevalg", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  await mockFlag(page, false);
  const prefs = await mockUiPrefs(page, { [PREF_KEY]: "value,salary" });
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();

  await expect(page.locator("[data-table-engine]")).toHaveCount(0);
  await expect(page.locator("[data-table-frame]")).toHaveCount(0);
  const headers = await headerTexts(page);
  expect(headers.slice(0, 9)).toEqual(["Nation", "Rytter", "Alder", "Status", "Rating", "Potentiale", "Værdi", "Løn", "Sælger"]);
  // Den faste byd-blok har stadig bud, tid og Byd i én overskrift.
  expect(headers.at(-1)).toMatch(/Højeste bud.*Tid tilbage.*Byd/s);
  expect(headers).toHaveLength(9 + 17 + 1);
  expect(prefs.puts).toHaveLength(0);
});

test("tændt på telefon: D-047 som før (navn + tre datakolonner uden vandret rul, ··· med 44 px trykflade)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefonens tabel.");
  await mockFlag(page, true);
  // Valget fra computerens kolonneark må ikke fjerne en af telefonens tre kolonner.
  await mockUiPrefs(page, { [PREF_KEY]: "age,value,salary" });
  await login(page);
  await page.goto("/auctions?tab=all");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row).toBeVisible();

  // Flag + navn + Alder + Rating/Potentiale + Bud · tid + ···.
  const headers = await headerTexts(page);
  expect(headers).toHaveLength(6);
  expect(headers[1]).toBe("Rytter");
  expect(headers[2]).toBe("Alder");
  expect(headers[3]).toMatch(/Rating\s*Potentiale/);
  expect(headers[4]).toBe("Bud · tid");
  await expect.poll(() => page.evaluate(
    () => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth + 1,
  )).toBe(true);
  const more = row.getByTestId("auction-more-auction-1");
  await expect(more).toBeVisible();
  expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Computerens byd-kolonne og de nye kolonner findes ikke på telefonen.
  expect(headers).not.toContain("Højeste bud");
  await more.click();
  await expect(page.getByTestId("auction-sheet").getByTestId("auction-sheet-bid")).toBeVisible();
});

test("tændt på telefon: sorteringen følger telefonens egne evner, ikke computerens kolonnevalg", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefonens sortering.");
  await mockFlag(page, true);
  // Computerens kolonneark har skjult Klatring og Sprint; telefonen må ikke miste dem.
  await mockUiPrefs(page, { [PREF_KEY]: "climbing,sprint" });
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: /^(Filtre|Filters)/ }).filter({ visible: true }).click();
  const sortSelect = page.getByRole("dialog").getByLabel(/Sort by|Sortér efter/);
  const options = await sortSelect.locator("option").allTextContents();
  expect(options).toContain("Klatring");
  expect(options).toContain("Sprint");
  await sortSelect.selectOption("climbing");
  await expect(sortSelect).toHaveValue("climbing");
});

test("tændt i boks-formen (Safari/Firefox) med over 100 auktioner: et indtastet bud går ikke tabt ved rul", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  // Chromium efterligner Safari/Firefox: uden single-axis-rul vælger tabellen boks-formen.
  await page.addInitScript(() => {
    const original = CSS.supports.bind(CSS);
    CSS.supports = ((...args: [string, string?]) => (String(args[0]).includes("single-axis") ? false : original(...(args as [string])))) as typeof CSS.supports;
  });
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await mockManyAuctions(page, 150);
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-table-engine] [data-table-frame]").first()).toHaveAttribute("data-table-frame", "box");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  const input = row.getByRole("textbox");
  await expect(input).toBeVisible();
  await input.fill("987654");
  // Rul tabellen helt ned og op igen: rækken må ikke tegnes forfra uden buddet.
  const scroller = page.locator("[data-table-engine] [data-table-frame] > [role=region]").first();
  // Boksen ruller selv, og listen er lang nok til, at rækkerne virtualiseres.
  expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 1000)).toBe(true);
  for (const top of [4000, 99999]) {
    await scroller.evaluate((el, y) => { el.scrollTop = y; }, top);
    await page.waitForTimeout(200);
  }
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  await expect(row).toBeVisible();
  await expect(row.getByRole("textbox")).toHaveValue(/987[.,\s]?654/);
});
