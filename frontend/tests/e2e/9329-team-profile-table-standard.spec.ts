// #9329 · Holdprofilens ryttertabel på tabelstandarden (TASTE P25, variant B)
// bag kontakten `table_team_profile_9329`. Knapparret er ens i begge visninger.
// Telefonen (D-047) er ens med slukket og tændt kontakt.
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, RIVAL_TEAM } from "./fixtures.js";
import type { Page } from "@playwright/test";
import { ABILITY_KEYS, ABILITY_SHORT } from "../../src/lib/generated/abilityRegistry.js";

const FIRST = ["Asta", "Bo", "Carl", "Dan", "Erik", "Finn", "Gorm", "Hans", "Ivar", "Jens"];
const LAST = ["Alfa", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
const ROW_COUNT = 30;

// Opdigtede ryttere. Faldende værdi, så rækkefølgen ved sortering er kendt.
function mockRider(i: number, over: Record<string, unknown> = {}) {
  return {
    id: `tp-rider-${i}`,
    // Også et navn, der ikke kan stå på én linje i navnekolonnen.
    firstname: i === 10 ? "Frederik Christian Alexander" : FIRST[i % FIRST.length],
    lastname: `${LAST[i % LAST.length]} ${i + 1}`,
    birthdate: `${1994 + (i % 8)}-03-0${1 + (i % 9)}`,
    nationality_code: ["dk", "se", "no", "nl", "fr"][i % 5],
    market_value: 2000000 - i * 50000,
    salary: 200000 - i * 5000,
    prize_earnings_bonus: 0,
    current_production_value: null,
    is_u25: i % 4 === 0,
    is_academy: false,
    pending_team_id: null,
    primary_type: i === 1 ? "gc" : "climber",
    // Hver anden har én rolle, resten to.
    secondary_type: i % 2 === 0 ? null : i === 1 ? "brostensrytter" : "rouleur",
    rider_derived_abilities: Object.fromEntries(ABILITY_KEYS.map((key: string, n: number) => [key, 40 + ((i * 7 + n * 3) % 50)])),
    rider_condition: null,
    ...over,
  };
}
// Række 3 er på vej ud, så trupvalget (nuværende / næste sæson) vises.
const SQUAD = Array.from({ length: ROW_COUNT }, (_, i) => mockRider(i, i === 3 ? { pending_team_id: "team-other" } : {}));
const INCOMING = [mockRider(40, { firstname: "Karl", lastname: "Kommende" })];

async function openTeamProfile(page: Page, tableSwitch: boolean, hidden?: string, shared = false) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  if (shared) await page.addInitScript(() => localStorage.setItem("cz-tanstack-table-9074", "1"));
  if (tableSwitch) await page.addInitScript(() => localStorage.setItem("cz-table-standard:team_profile", "1"));
  if (hidden) {
    await page.route("**/api/me/ui-prefs", (route) => json(route, {
      prefs: { table_hidden_columns_team_profile: hidden }, available: true,
    }));
  }
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { table_team_profile_9329: tableSwitch, tanstack_table_9074: shared } }));
  await page.route("**/rest/v1/riders**", (route) => {
    const url = decodeURIComponent(route.request().url());
    if (route.request().method() !== "GET") return route.fallback();
    if (url.includes(`pending_team_id=eq.${RIVAL_TEAM.id}`)) return json(route, INCOMING);
    if (url.includes(`team_id=eq.${RIVAL_TEAM.id}`)) return json(route, SQUAD);
    return route.fallback();
  });
  await login(page);
  await page.goto(`/teams/${RIVAL_TEAM.id}`);
  await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
}

async function enableTableAndReload(page: Page) {
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { table_team_profile_9329: true } }));
  // Det friske svar huskes til næste besøg, når de gamle rækker allerede er tegnet.
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cz-table-standard:team_profile"))).toBe("1");
  await page.reload();
  await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
}

const headerTexts = (page: Page) => page.locator("thead th:visible").evaluateAll((ths) => ths.map((th) => (th.textContent ?? "").replace(/\u2060/g, "").trim()));
const firstNames = (page: Page, count = 2) => page.locator("tbody tr").evaluateAll((rows, n) => rows.slice(0, n).map((row) => row.querySelector("a")?.textContent?.trim() ?? ""), count);

test.describe("computer", () => {
  test.skip(({ isMobile }) => isMobile, "standardens ramme gælder computeren");

  async function checkFit(page: Page, columnCount: number, language: string) {
    const table = page.locator('[data-table-engine="standard"] table');
    await expect(table).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await page.evaluate(() => document.fonts.ready);
    await expect(table.locator("tbody tr a")).toHaveText(SQUAD.map(r => `${r.firstname} ${r.lastname}`));
    const overflow = await table.evaluate((el) => {
      const frame = el.parentElement!;
      // En afkortet tekst inde i en celle kan have eget overflow uden at gøre cellen bredere.
      const clipped = (node: Element) => node.clientWidth > 0 && node.scrollWidth > node.clientWidth;
      const cells = [...el.querySelectorAll("th, td")];
      return {
        page: document.documentElement.scrollWidth - window.innerWidth,
        table: frame.scrollWidth - frame.clientWidth,
        count: cells.length,
        cells: cells.filter(cell => clipped(cell) || [...cell.querySelectorAll("*:not(.sr-only)")].some(clipped))
          .map(cell => cell.textContent),
      };
    });
    expect(overflow, language).toEqual({ page: 0, table: 0, count: (ROW_COUNT + 1) * columnCount, cells: [] });
  }

  async function pickerLayout(page: Page) {
    await page.evaluate(() => document.fonts.ready);
    const current = page.getByRole("button", { name: `Nuværende trup (${ROW_COUNT})` });
    const next = page.getByRole("button", { name: `Næste sæson (${ROW_COUNT})` });
    await expect(current).toHaveAttribute("aria-pressed", "true");
    await expect(next).toHaveAttribute("aria-pressed", "false");
    const table = (await page.locator("table").boundingBox())!;
    const left = (await current.boundingBox())!;
    const right = (await next.boundingBox())!;
    expect(left.y + left.height).toBeLessThan(table.y);
    expect(right.y).toBe(left.y);
    expect(right.x).toBeGreaterThan(left.x);
    return [left, right].map(b => [b.width, b.height, b.x - table.x, table.y - b.y - b.height]);
  }

  test("1440 px: alle standardkolonner fra den slukkede tabel står i samme rækkefølge uden beskæring", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTeamProfile(page, false);
    const before = await headerTexts(page);
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    expect(before).toHaveLength(23);
    const layout = await pickerLayout(page);
    await page.screenshot({ path: test.info().outputPath("desktop-before.png") });
    expect(before).toEqual(["Nation", "Rytter", "Status", "Alder", "Naturlig rolle", "Værdi", ...ABILITY_KEYS.map(key => ABILITY_SHORT[key as keyof typeof ABILITY_SHORT])]);
    await enableTableAndReload(page);
    await expect(page.locator('[data-table-engine="standard"]')).toBeVisible();
    expect(await headerTexts(page)).toEqual(before);
    await checkFit(page, before.length, "da");
    await page.screenshot({ path: test.info().outputPath("desktop-after.png") });
    expect(await pickerLayout(page)).toEqual(layout);
    for (const language of ["en", "es", "fr", "nl"]) {
      await page.evaluate(lang => sessionStorage.setItem("e2e_lang", lang), language);
      await page.reload();
      await checkFit(page, before.length, language);
    }
  });

  test("et gammelt kontovalg kan skjule alder, men aldrig rytterens navn", async ({ page }) => {
    await openTeamProfile(page, true, "name,age");
    await expect.poll(() => headerTexts(page)).not.toContain("Alder");
    expect(await headerTexts(page)).toContain("Rytter");
    expect(await firstNames(page)).toEqual(["Asta Alfa 1", "Bo Bravo 2"]);
  });

  test("tanstack_table_9074 alene tænder ikke holdprofilens tabel", async ({ page }) => {
    await openTeamProfile(page, false, undefined, true);
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    expect(await headerTexts(page)).toHaveLength(23);
    await pickerLayout(page);
  });

  test("slukket kontakt: holdprofilen tegner den nuværende tabel uden standardens ramme", async ({ page }) => {
    await openTeamProfile(page, false);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(page.locator("[data-table-frame]")).toHaveCount(0);
    await expect(page.locator("[data-table-rail]")).toHaveCount(0);
    await expect(page.getByTestId("table-title-bar")).toHaveCount(0);
    await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
    // Trupvalget står som knaprække over tabellen, som før.
    await expect(page.getByRole("button", { name: `Næste sæson (${ROW_COUNT})` }).or(page.getByRole("radio", { name: `Næste sæson (${ROW_COUNT})` }))).toBeVisible();
    // Sorteringen virker som før: standard er værdi faldende; ét klik mere vender den.
    expect(await firstNames(page)).toEqual(["Asta Alfa 1", "Bo Bravo 2"]);
    await page.getByRole("columnheader", { name: /^Værdi/ }).getByRole("button").click();
    expect(await firstNames(page)).toEqual(["Jens Foxtrot 30", "Ivar Echo 29"]);
  });

  test("tændt kontakt: holdprofilens ryttertabel tegnes af StandardDataTable", async ({ page }) => {
    await openTeamProfile(page, true);
    const engine = page.locator('[data-table-engine="standard"]');
    await expect(engine).toHaveCount(1);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(engine.locator("[data-table-frame] table")).toHaveCount(1);
    expect(await page.locator("table").evaluateAll((tables) => tables.filter((table) => !table.closest('[data-table-engine="standard"]')).length)).toBe(0);
    await expect(engine.locator("tbody tr")).toHaveCount(ROW_COUNT);
    // Rækkerne bærer TanStack-rækkemodellens indeks.
    await expect(engine.locator("tbody tr[data-row-index]")).toHaveCount(ROW_COUNT);
  });

  test("tændt kontakt: sortering går gennem tabellens overskrifter og vender rækkerne", async ({ page }) => {
    await openTeamProfile(page, true);
    const value = page.getByRole("columnheader", { name: /^Værdi/ });
    await expect(value).toHaveAttribute("aria-sort", "descending");
    expect(await firstNames(page)).toEqual(["Asta Alfa 1", "Bo Bravo 2"]);
    await value.getByRole("button").click();
    await expect(value).toHaveAttribute("aria-sort", "ascending");
    expect(await firstNames(page)).toEqual(["Jens Foxtrot 30", "Ivar Echo 29"]);
    await page.getByRole("columnheader", { name: /^Alder/ }).getByRole("button").click();
    await expect(page.getByRole("columnheader", { name: /^Alder/ })).toHaveAttribute("aria-sort", /ascending|descending/);
    await expect(value).not.toHaveAttribute("aria-sort", /ascending|descending/);
  });

  test("tændt kontakt: knapparret over tabellen skifter mellem nuværende og næste sæson", async ({ page }) => {
    await openTeamProfile(page, true);
    await pickerLayout(page);
    await expect(page.getByTestId("table-title-bar").locator("select")).toHaveCount(0);
    const next = page.getByRole("button", { name: `Næste sæson (${ROW_COUNT})` });
    await next.click();
    await expect(next).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
    await expect(page.getByRole("row", { name: /Karl Kommende/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /Dan Delta 4/ })).toHaveCount(0);
    await page.getByRole("button", { name: `Nuværende trup (${ROW_COUNT})` }).click();
    await expect(page.getByRole("row", { name: /Dan Delta 4/ })).toBeVisible();
  });

  test("tændt kontakt: «Kolonner N/M» åbner kolonnearket; navnet er låst", async ({ page }) => {
    await openTeamProfile(page, true);
    const open = page.getByTestId("table-columns-open");
    const label = open.getByText("Kolonner", { exact: true });
    // Som i de andre tabeller: ikonet og tallene ses, ordet er til skærmlæseren.
    await expect(open).toHaveAccessibleName(/^Kolonner/);
    expect((await label.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    // Ejer 23/12: kun flaget. Landets navn er flagets titel og billedtekst.
    const flagCell = page.locator("tbody tr").first().locator("td").first();
    await expect(flagCell).toHaveText("");
    await expect(flagCell.getByRole("img")).toHaveAttribute("title", /\p{L}{4,}/u);
    const total = (await headerTexts(page)).length;
    expect(total).toBe(6 + ABILITY_KEYS.length);
    await expect(open).toContainText(`${total}/${total}`);
    await open.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("columns-shown").locator("li[data-panel-key]")).toHaveCount(total);
    await expect(sheet.getByRole("button", { name: "Skjul alle Rytter" })).toBeVisible();
    // Skjul alderen: kolonnen forsvinder fra tabellen, og tallet i knappen falder.
    await sheet.getByRole("button", { name: "Skjul Alder", exact: true }).click();
    await expect(page.getByRole("columnheader", { name: /^Alder/ })).toHaveCount(0);
    await expect(open).toContainText(`${total - 1}/${total}`);
    // Skjul hele evnegruppen.
    await sheet.getByRole("button", { name: "Skjul alle Evner" }).click();
    await expect(open).toContainText(`${total - 1 - ABILITY_KEYS.length}/${total}`);
    // Navnet kan ikke skjules.
    await expect(sheet.getByRole("button", { name: "Skjul Rytter", exact: true })).toHaveCount(0);
    await expect(open).toContainText(`${total - 1 - ABILITY_KEYS.length}/${total}`);
    await page.keyboard.press("Escape");
    const headers = await headerTexts(page);
    expect(headers).toContain("Rytter");
    expect(headers).not.toContain("Alder");
    expect(headers.length).toBe(total - 1 - ABILITY_KEYS.length);
    // Vis alle igen.
    await open.click();
    await sheet.getByRole("button", { name: "Vis alle Evner" }).click();
    await sheet.getByRole("button", { name: "Vis Alder", exact: true }).click();
    await expect(open).toContainText(`${total}/${total}`);
  });

  test("tændt kontakt: overskriften følger siden, navnet står fast, og skinnen står i bunden af skærmen", async ({ page }) => {
    // Smal computer med plads til færre kolonner end ved 1440 px.
    await page.setViewportSize({ width: 1100, height: 900 });
    await openTeamProfile(page, true);
    await expect(page.locator('[data-table-frame="page"]')).toHaveCount(1);
    const rail = page.locator("[data-table-rail]");
    await expect(rail).toHaveCount(1);
    const viewport = page.viewportSize()!;

    const measure = () => page.evaluate(() => {
      const table = document.querySelector("table")!;
      const scroller = table.parentElement!;
      const rows = [...document.querySelectorAll<HTMLTableRowElement>("tbody tr")];
      const name = rows[0].querySelector('td[data-cell="name"]')!;
      const railEl = document.querySelector("[data-table-rail]")!;
      const box = (el: Element) => el.getBoundingClientRect();
      return {
        tableWidth: box(table).width,
        scrollerLeft: box(scroller).left,
        nationWidth: box(rows[0].cells[0]).width,
        scrollerWidth: scroller.clientWidth,
        scrollLeft: scroller.scrollLeft,
        maxScrollLeft: scroller.scrollWidth - scroller.clientWidth,
        nameLeft: box(name).left,
        headTop: box(document.querySelector("thead th")!).top,
        railBottom: box(railEl).bottom,
        // #9329: To roller på én linje må ikke gøre rækken højere.
        rowHeights: rows.slice(0, 10).map((row) => box(row).height),
        twoRoleCount: rows.slice(0, 10).filter((row) => [...row.querySelectorAll("span[title] > span[aria-hidden]")].some((s) => (s.textContent ?? "").includes(" / "))).length,
        pageWidthOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });

    const start = await measure();
    expect(start.tableWidth).toBeGreaterThan(start.scrollerWidth);
    expect(start.pageWidthOverflow).toBeLessThanOrEqual(0);
    // Skinnen står i bunden af skærmen, selv om tabellens bund er længere nede.
    expect(Math.round(start.railBottom)).toBe(viewport.height);
    // Lave rækker: højst 37 px (den fælles tabels dense-celle). Rækken for en
    // rytter på vej ud har zonens 2 px kant over og under og må være 2 px højere.
    expect(start.rowHeights.length).toBeGreaterThan(0);
    expect(start.twoRoleCount).toBeGreaterThan(0);
    expect(start.rowHeights[0]).toBeLessThanOrEqual(37);
    for (const height of start.rowHeights) expect(height).toBeLessThanOrEqual(39);
    expect(new Set(start.rowHeights.map((h) => Math.round(h))).size).toBeLessThanOrEqual(2);

    // Vandret rul med skinnen: navnet bliver stående til højre for nationen.
    const target = Math.min(120, Math.floor(start.maxScrollLeft));
    expect(target).toBeGreaterThan(0);
    await rail.evaluate((el, x) => { el.scrollLeft = x; }, target);
    await expect.poll(async () => (await measure()).scrollLeft).toBe(target);
    const scrolled = await measure();
    expect(Math.round(scrolled.nameLeft)).toBe(Math.round(scrolled.scrollerLeft + scrolled.nationWidth));

    // Lodret rul af siden: overskriften står fast i toppen, skinnen i bunden.
    // Rul overskriften forbi toppen, mens tabellens bund stadig er under skærmen.
    await page.evaluate(top => window.scrollTo(0, top + 20), start.headTop);
    await expect.poll(async () => Math.round((await measure()).headTop)).toBe(0);
    expect(Math.round((await measure()).railBottom)).toBe(viewport.height);
  });

  test("tændt kontakt: evnerne står som den fælles brik, og rollen står som almindelig tekst", async ({ page }) => {
    await openTeamProfile(page, true);
    const row = page.locator("tbody tr").first();
    await expect(row.locator("[data-ability-value]")).toHaveCount(ABILITY_KEYS.length);
    // #9447 Fælles 4: naturlig rolle er tekst, ikke en guldtonet boks.
    const role = row.locator('span[title*="Bjergrytter"]').first();
    await expect(role).toBeVisible();
    await expect(role).not.toHaveClass(/bg-cz-accent/);
    await expect(page.locator("tbody tr").nth(1).getByText("Etapeløbsrytter / Brostensrytter", { exact: true })).toBeVisible();
  });

  test("slukket kontakt: værdien står i guld som før", async ({ page }) => {
    await openTeamProfile(page, false);
    await expect(page.locator("tbody tr").first().locator("span.text-cz-accent-t", { hasText: /\d/ })).not.toHaveCount(0);
  });

  test("tændt kontakt: værdien står uden guld (#9447: ingen guldtal)", async ({ page }) => {
    await openTeamProfile(page, true);
    const row = page.locator("tbody tr").first();
    await expect(row.locator("span.text-cz-1.font-semibold", { hasText: /\d/ }).first()).toBeVisible();
    await expect(row.locator("span.text-cz-accent-t", { hasText: /\d/ })).toHaveCount(0);
  });

  test("tændt kontakt: kolonnevalget sendes til kontoen under table_hidden_columns_team_profile", async ({ page }) => {
    await openTeamProfile(page, true);
    // Efter openTeamProfile: den senest lagte rute vinder over fællesmockene.
    const puts: unknown[] = [];
    await page.route("**/api/me/ui-prefs", async (route) => {
      if (route.request().method() === "PUT") {
        puts.push(route.request().postDataJSON());
        return json(route, { ok: true });
      }
      return json(route, { prefs: {}, available: true });
    });
    await page.getByTestId("table-columns-open").click();
    await page.getByRole("dialog").getByRole("button", { name: "Skjul Værdi", exact: true }).click();
    await expect.poll(() => puts.length).toBeGreaterThan(0);
    expect(puts.at(-1)).toEqual({
      prefs: { table_hidden_columns_team_profile: "value" },
      expected: { table_hidden_columns_team_profile: null },
    });
  });
});

test.describe("telefon", () => {
  test.skip(({ isMobile }) => !isMobile, "D-047 gælder telefonen");
  test.use({ viewport: { width: 390, height: 844 } });

  const snapshot = async (page: Page) => ({
    headers: await headerTexts(page),
    rows: await page.locator("tbody tr").count(),
    table: await page.locator("table").first().evaluate((table) => table.outerHTML.replace(/\s(id|for|aria-controls|aria-labelledby)="[^"]*"/g, "")),
    overflow: await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  });

  test("telefonens tabel er den samme med slukket og tændt kontakt", async ({ page }) => {
    await openTeamProfile(page, false);
    const off = await snapshot(page);
    // D-047: navn + præcis tre datakolonner.
    expect(off.headers).toEqual(["Rytter", "Værdi", "CLM", "SPR"]);
    expect(off.rows).toBe(ROW_COUNT);
    expect(off.overflow).toBeLessThanOrEqual(0);
    await expect(page.locator("tbody tr").nth(1).locator("td").first()).toContainText("Etapeløbsrytter/Brostensrytter");

    await enableTableAndReload(page);
    expect(await snapshot(page)).toEqual(off);
    // Telefonen har hverken titellinje med kolonneark eller skinne.
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    await expect(page.locator("[data-table-rail]")).toHaveCount(0);
  });

  async function capturePhone(page: Page, state: "before" | "after") {
    await page.evaluate(() => document.fonts.ready);
    // Vis både de gemte valg og de faktiske rækker under knapparret.
    await page.locator("table").evaluate(table => {
      window.scrollBy({ top: table.getBoundingClientRect().top - 260, behavior: "instant" });
    });
    await page.screenshot({ path: test.info().outputPath(`phone-${state}.png`) });
  }

  test("390 px: et gemt kolonnevalg overlever skiftet til tændt kontakt", async ({ page }) => {
    await openTeamProfile(page, false);
    await page.getByRole("button", { name: "TMP", exact: true }).click();
    const stored = () => page.evaluate(() => localStorage.getItem("cz:table-cols:v2:16ysc9r"));
    const choice = await stored();
    expect(JSON.parse(choice ?? "null")).toEqual(["climbing", "sprint", "tempo"]);
    // Sammenlign to genbesøg. Mens vælgeren er åben, er chiprækkens orden frosset.
    await page.reload();
    await expect.poll(() => headerTexts(page)).toEqual(["Rytter", "CLM", "TMP", "SPR"]);
    const saved = await snapshot(page);
    await capturePhone(page, "before");
    await enableTableAndReload(page);
    await expect.poll(() => headerTexts(page)).toEqual(saved.headers);
    expect(await stored()).toBe(choice);
    expect(await snapshot(page)).toEqual(saved);
    await capturePhone(page, "after");
  });
});
