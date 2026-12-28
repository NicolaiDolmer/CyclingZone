// #9329 · Ønskelisten på tabelstandarden (TASTE P25, variant B) bag kontakten
// `table_watchlist_9329`.
//
// Slukket: siden tegner den nuværende DataTable, som før.
// Tændt på computeren: tabellen tegnes af den fælles StandardDataTable (valgt
// gennem EngineDataTable) med standardens ramme: overskriften følger siden,
// navnet står fast til venstre og handlingen til højre, skinnen står i bunden
// af skærmen, og «Kolonner N/M» åbner kolonnearket.
// Telefonen (D-047) er ens med slukket og tændt kontakt.
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import type { Page } from "@playwright/test";
import { ABILITY_KEYS } from "../../src/lib/generated/abilityRegistry.js";

const FIRST = ["Asta", "Bo", "Carl", "Dan", "Erik", "Finn", "Gorm", "Hans", "Ivar", "Jens"];
const LAST = ["Alfa", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
const ROW_COUNT = 30;

// Opdigtede ryttere. Hver tredje er fri agent og har derfor «Start auktion».
const WATCHLIST_ROWS = Array.from({ length: ROW_COUNT }, (_, i) => {
  const free = i % 3 === 0;
  const rider: Record<string, unknown> = {
    id: `wl-rider-${i}`,
    firstname: FIRST[i % FIRST.length],
    lastname: `${LAST[i % LAST.length]} ${i + 1}`,
    team_id: free ? null : "team-rival",
    team: free ? null : { id: "team-rival", name: "Regression VC" },
    birthdate: `${1994 + (i % 8)}-03-0${1 + (i % 9)}`,
    nationality_code: ["dk", "se", "no", "nl", "fr"][i % 5],
    // Faldende værdi: rækkefølgen ved sortering på værdi er kendt.
    market_value: 2000000 - i * 50000,
    salary: 200000 - i * 5000,
    prize_earnings_bonus: 0,
    is_u25: i % 4 === 0,
    primary_type: i === 1 ? "gc" : "climber",
    // Bo har to lange roller, der skal kunne bryde i telefonens navnecelle.
    secondary_type: i === 1 ? "brostensrytter" : i % 2 === 0 ? null : "rouleur",
  };
  // Evnerne kommer som en indlejret relation (lib/abilities.js: ABILITY_SELECT).
  rider.rider_derived_abilities = Object.fromEntries(ABILITY_KEYS.map((key: string, n: number) => [key, 40 + ((i * 7 + n * 3) % 50)]));
  return { id: `wl-${i}`, note: i === 3 ? "Følg op i næste sæson" : null, created_at: `2026-06-01T10:${String(i).padStart(2, "0")}:00.000Z`, rider };
});

async function openWatchlist(page: Page, tableSwitch: boolean, shared = false) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  // Enheden husker kontakten, som ved ethvert besøg efter det første.
  if (tableSwitch) await page.addInitScript(() => localStorage.setItem("cz-table-standard:watchlist", "1"));
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { table_watchlist_9329: tableSwitch, tanstack_table_9074: shared } }));
  await page.route("**/rest/v1/rider_watchlist**", (route) => json(route, route.request().method() === "GET" ? WATCHLIST_ROWS : []));
  await page.route("**/rest/v1/auctions**", (route) => json(route, []));
  await page.route("**/rest/v1/transfer_listings**", (route) => json(route, []));
  await login(page);
  await page.goto("/watchlist");
  await expect(page.locator("tbody tr").first()).toBeVisible();
}

/** Navnene i første kolonne-række, i den rækkefølge de står på skærmen. */
const headerTexts = (page: Page) => page.locator("thead th").evaluateAll((ths) => ths.map((th) => (th.textContent ?? "").replace(/\u2060/g, "").trim()));
const firstNames = (page: Page, count = 3) => page.locator("tbody tr").evaluateAll((rows, n) => rows.slice(0, n).map((row) => row.querySelector("a")?.textContent?.trim() ?? ""), count);

test.describe("computer", () => {
  test.skip(({ isMobile }) => !!isMobile, "standardens ramme gælder computeren");

  test("slukket kontakt: ønskelisten tegner den nuværende tabel uden standardens ramme", async ({ page }) => {
    await openWatchlist(page, false);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(page.locator("[data-table-frame]")).toHaveCount(0);
    await expect(page.locator("[data-table-rail]")).toHaveCount(0);
    await expect(page.getByTestId("table-title-bar")).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
    // Sorteringen virker som før: standard er værdi faldende; ét klik mere vender den.
    expect(await firstNames(page, 2)).toEqual(["Asta Alfa 1", "Bo Bravo 2"]);
    await page.getByRole("columnheader", { name: /^Værdi/ }).getByRole("button").click();
    expect(await firstNames(page, 2)).toEqual(["Jens Foxtrot 30", "Ivar Echo 29"]);
  });

  test("den fælles kontakt alene bevarer ønskelistens gamle tabel", async ({ page }) => {
    await openWatchlist(page, false, true);
    await expect(page.locator("[data-table-engine], [data-table-frame]")).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    await expect(page.locator("thead th")).toHaveCount(14 + ABILITY_KEYS.length);
    await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
  });

  test("tændt kontakt: ønskelistens tabel tegnes af StandardDataTable, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await openWatchlist(page, true);
    // Kun StandardDataTable sætter data-table-engine="standard" på sin rod, og
    // kun dens ramme (TableFrame) sætter data-table-frame. Den gamle DataTable
    // og en håndbygget tabel har ingen af delene.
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
    await openWatchlist(page, true);
    const value = page.getByRole("columnheader", { name: /^Værdi/ });
    await expect(value).toHaveAttribute("aria-sort", "descending");
    expect(await firstNames(page, 2)).toEqual(["Asta Alfa 1", "Bo Bravo 2"]);
    await value.getByRole("button").click();
    await expect(value).toHaveAttribute("aria-sort", "ascending");
    expect(await firstNames(page, 2)).toEqual(["Jens Foxtrot 30", "Ivar Echo 29"]);
    await page.getByRole("columnheader", { name: /^Løn/ }).getByRole("button").click();
    await expect(page.getByRole("columnheader", { name: /^Løn/ })).toHaveAttribute("aria-sort", /ascending|descending/);
    await expect(value).not.toHaveAttribute("aria-sort", /ascending|descending/);
  });

  test("1440 px: samme hele kolonner som slukket i samme orden, uden afskæring", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openWatchlist(page, false);
    const allHeaders = () => page.locator("thead th").evaluateAll(ths => ths.map(th => {
      const copy = th.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(".sr-only").forEach(el => el.remove());
      return copy.textContent!.replace(/\u2060/g, "").trim() || (th.querySelector("svg") ? "compare" : "star");
    }));
    const rowHeights = () => page.locator("tbody tr").evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
    await page.evaluate(() => document.fonts.ready);
    const off = await allHeaders();
    expect(off).toHaveLength(14 + ABILITY_KEYS.length);
    expect(off[11]).toBe("Potentiale");
    expect(off.slice(-2)).toEqual(["Note", "Handling"]);
    const heights = await rowHeights();

    await page.route("**/api/feature-flags", route => json(route, { flags: { table_watchlist_9329: true } }));
    await page.reload();
    await expect(page.locator("[data-table-engine=standard] tbody tr")).toHaveCount(ROW_COUNT);
    await page.evaluate(() => document.fonts.ready);
    // Ejer 23/12: Bedste rolle nu står i sin egen kolonne efter Rating. Resten er som før.
    const on = await allHeaders();
    expect(on[on.indexOf("Rating") + 1]).toBe("Bedste rolle nu");
    expect(on.filter(text => text !== "Bedste rolle nu")).toEqual(off);
    await expect(page.locator("[data-table-engine=standard] [data-best-role]")).toHaveCount(0);
    expect((await rowHeights()).every((height, i) => height <= heights[i])).toBe(true);
    const clipped = await page.locator("th, td").evaluateAll(cells => cells.flatMap(cell =>
      [cell, ...cell.querySelectorAll("*")].filter(el =>
        !el.closest(".sr-only") && el.clientWidth > 0 && el.scrollWidth > el.clientWidth
      ).map(el => [el.textContent, el.scrollWidth, el.clientWidth])
    ));
    expect(clipped).toEqual([]);

    // scrollWidth opdager ikke tekst skjult bag en fast kolonne. Tilsammen skal begyndelsen,
    // et enkelt ryk og enden af rullefladen vise hele indholdet i hver kolonne.
    const covered = await page.locator("table").evaluate(table => {
      const scroller = table.parentElement!;
      const missed: string[] = [];
      // Uden rul til og med Værdi, så Løn og Potentiale, til sidst første evne til Note.
      for (const [scroll, from, to] of [[0, 2, 11], [300, 11, 13], [scroller.scrollWidth, 13, -1]]) {
        scroller.scrollLeft = scroll;
        for (const row of table.querySelectorAll("tr")) {
          const cells = [...row.cells];
          const left = cells[1].getBoundingClientRect().right;
          const right = cells.at(-1)!.getBoundingClientRect().left;
          for (const cell of cells.slice(from, to)) {
            const range = document.createRange();
            range.selectNodeContents(cell);
            if ([...range.getClientRects()].some(r => r.left < left - 0.5 || r.right > right + 0.5)) {
              missed.push(cell.textContent ?? "");
            }
          }
        }
      }
      scroller.scrollLeft = 0;
      return missed;
    });
    expect(covered).toEqual([]);
    // Den faste handling dækker helt ud til kanten, så intet titter frem ved siden af den.
    const widths = await page.locator("thead th").evaluateAll(ths => ths.map(th => th.getBoundingClientRect().width));
    expect(widths.filter(width => Math.abs(width - Math.round(width)) > 0.01)).toEqual([]);

    const start = page.getByRole("button", { name: "Start auktion" }).first();
    await expect(start).toBeInViewport({ ratio: 1 });
    const bids: unknown[] = [];
    await page.route("**/api/auctions", route => {
      if (route.request().method() === "POST") bids.push(route.request().postDataJSON());
      return json(route, []);
    });
    await start.click();
    await expect.poll(() => bids).toEqual([{ rider_id: "wl-rider-0", starting_price: 2000000 }]);
  });

  test("kolonnearket starter med alle kolonner, låser navnet og kan skjule kolonner", async ({ page }) => {
    await openWatchlist(page, true);
    const open = page.getByTestId("table-columns-open");
    const total = 15 + ABILITY_KEYS.length;
    await expect(open).toContainText(`${total}/${total}`);
    await open.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.locator('[data-panel-key="rider"] [data-act="hide"]')).toHaveCount(0);
    await sheet.locator('[data-panel-key="salary"] [data-act="hide"]').click();
    await expect(page.getByRole("columnheader", { name: /^Løn/ })).toHaveCount(0);
    await sheet.locator("#columns-abilities-hide").click();
    await expect(open).toContainText(`${total - 1 - ABILITY_KEYS.length}/${total}`);
    await page.keyboard.press("Escape");
    const headers = await headerTexts(page);
    expect(headers).toContain("Rytter");
    expect(headers).toContain("Handling");
    expect(headers).not.toContain("Løn");
  });

  test("tændt kontakt: overskriften følger siden, navn og handling står fast, og skinnen står i bunden af skærmen", async ({ page }) => {
    await openWatchlist(page, true);
    await expect(page.locator('[data-table-frame="page"]')).toHaveCount(1);
    const rail = page.locator("[data-table-rail]");
    await expect(rail).toHaveCount(1);
    const viewport = page.viewportSize()!;

    const measure = () => page.evaluate(() => {
      const table = document.querySelector("table")!;
      const scroller = table.parentElement!;
      const rows = [...document.querySelectorAll("tbody tr")];
      const first = rows[0];
      const name = first.querySelector('[data-cell="name"]')!;
      const action = first.lastElementChild!;
      const railEl = document.querySelector("[data-table-rail]")!;
      const box = (el: Element) => el.getBoundingClientRect();
      return {
        tableWidth: box(table).width,
        scrollerLeft: box(scroller).left,
        scrollerRight: box(scroller).right,
        scrollerWidth: scroller.clientWidth,
        scrollLeft: scroller.scrollLeft,
        nameLeft: box(name).left,
        actionRight: box(action).right,
        headTop: box(document.querySelector("thead th")!).top,
        railBottom: box(railEl).bottom,
        // Alle rækker måles. #9329 (ejer 23/12): to roller står på to linjer, men gør ikke rækken højere.
        rowHeights: rows.map((row) => box(row).height),
        twoRoleHeights: rows.filter((row) => [...row.querySelectorAll("span[title]")].some((s) => s.querySelectorAll(":scope > span[aria-hidden]").length === 2)).map((row) => box(row).height),
        pageWidthOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });

    const start = await measure();
    expect(start.tableWidth).toBeGreaterThan(start.scrollerWidth);
    expect(start.pageWidthOverflow).toBeLessThanOrEqual(0);
    // Skinnen står i bunden af skærmen, selv om tabellens bund er længere nede.
    expect(Math.round(start.railBottom)).toBe(viewport.height);
    // Lave rækker: alle ens, og 33 px i standardtabellen.
    expect(start.rowHeights.length).toBeGreaterThan(0);
    expect(start.twoRoleHeights.length).toBeGreaterThan(0);
    expect(new Set(start.rowHeights.map((h) => Math.round(h))).size).toBe(1);
    expect(start.rowHeights[0]).toBe(33);

    // Vandret rul med skinnen: navnet bliver til venstre, handlingen til højre.
    await rail.evaluate((el) => { el.scrollLeft = 500; });
    await expect.poll(async () => (await measure()).scrollLeft).toBe(500);
    const scrolled = await measure();
    expect(Math.round(scrolled.nameLeft)).toBe(Math.round(start.nameLeft));
    expect(Math.round(scrolled.actionRight)).toBe(Math.round(scrolled.scrollerRight));

    // Lodret rul af siden: overskriften står fast i toppen, skinnen i bunden.
    // Rul lige forbi tabellens top, så dens bund stadig er under skærmen (ved
    // bunden står skinnen under sidste række i stedet).
    await page.evaluate(() => {
      const top = document.querySelector("[data-table-frame] thead")!.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, top + 120);
    });
    await expect.poll(async () => Math.round((await measure()).headTop)).toBe(0);
    expect(Math.round((await measure()).railBottom)).toBe(viewport.height);
  });

  test("tændt kontakt: kolonnevalget sendes til kontoen under table_hidden_columns_watchlist", async ({ page }) => {
    await openWatchlist(page, true);
    // Efter openWatchlist: den senest lagte rute vinder over fællesmockene.
    const puts: unknown[] = [];
    await page.route("**/api/me/ui-prefs", async (route) => {
      if (route.request().method() === "PUT") {
        puts.push(route.request().postDataJSON());
        return json(route, { ok: true });
      }
      return json(route, { prefs: {}, available: true });
    });
    await page.getByTestId("table-columns-open").click();
    await page.getByRole("dialog").locator('[data-panel-key="salary"] [data-act="hide"]').click();
    await expect.poll(() => puts.length).toBeGreaterThan(0);
    expect(puts.at(-1)).toEqual({
      prefs: { table_hidden_columns_watchlist: "salary" },
      expected: { table_hidden_columns_watchlist: null },
    });
  });

  test("409: et klik ændrer kun den valgte kolonne på den nyere konto", async ({ page }) => {
    await openWatchlist(page, true);
    const puts: unknown[] = [];
    await page.route("**/api/me/ui-prefs", async route => {
      if (route.request().method() !== "PUT") return json(route, { prefs: {}, available: true });
      puts.push(route.request().postDataJSON());
      if (puts.length === 1) {
        return route.fulfill({ status: 409, json: { prefs: { table_hidden_columns_watchlist: "salary" } } });
      }
      return json(route, { ok: true });
    });
    await page.getByTestId("table-columns-open").click();
    await page.getByRole("dialog").locator('[data-panel-key="age"] [data-act="hide"]').click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1]).toEqual({
      prefs: { table_hidden_columns_watchlist: "age,salary" },
      expected: { table_hidden_columns_watchlist: "salary" },
    });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("table-columns-open")).toContainText(`${13 + ABILITY_KEYS.length}/${15 + ABILITY_KEYS.length}`);
    await expect(page.getByRole("columnheader", { name: /^(Løn|Alder)/ })).toHaveCount(0);
  });

  test("1440 px: hele filterboksen er lige så tilgængelig med begge kontaktstillinger", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openWatchlist(page, false);
    const name = page.getByTestId("filter-name");
    const checkPanel = async () => {
      await expect(name).toBeVisible();
      for (const label of ["Land", "Naturlig rolle", "Bedste rolle nu"]) {
        await expect(page.getByRole("combobox", { name: label })).toBeVisible();
      }
      for (const range of [/^Værdi CZ/, /^Løn CZ/, /^Alder \(min-max\)/]) {
        const pair = page.locator("label").filter({ hasText: range }).locator("..").getByRole("spinbutton");
        await expect(pair).toHaveCount(2);
        await expect(pair.first()).toBeVisible();
        await expect(pair.last()).toBeVisible();
      }
      for (const toggle of ["Fri agent", "U25", "U23"]) {
        await expect(page.getByRole("button", { name: toggle, exact: true })).toBeVisible();
      }
      const abilities = page.getByRole("button", { name: /Evne-filtre/i });
      await abilities.click();
      for (const bound of ["min", "max"]) {
        await expect(page.locator(`[data-testid^="stat-${bound}-"]:visible`)).toHaveCount(ABILITY_KEYS.length);
      }
      await abilities.click();
    };
    await checkPanel();
    await page.route("**/api/feature-flags", route => json(route, { flags: { table_watchlist_9329: true } }));
    await page.reload();
    await expect(page.getByTestId("table-columns-open")).toBeVisible();
    await checkPanel();
    await name.fill("Bravo 2");
    await expect(page.locator("tbody tr a").first()).toContainText("Bravo 2");
    await name.fill("ingen rytter hedder sådan");
    await expect(page.getByText("Ingen ryttere matcher dine filtre")).toBeVisible();
    await expect(name).toBeVisible();
    await page.getByTestId("filter-reset").click();
    await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
  });

  test("tændt kontakt: naturlig rolle står som almindelig tekst", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openWatchlist(page, true);
    const row = page.locator("tbody tr").nth(1);
    const role = row.locator('span[title*="Etapeløbsrytter"]');
    await expect(role).toBeVisible();
    await expect(role).not.toHaveClass(/bg-cz-accent/);
    await expect(role.locator('span[aria-hidden="true"]')).toHaveText(["Etapeløbsrytter", "Brostensrytter"]);
    // Også med to lange roller skal hele værdien stå før den faste handling.
    const value = await row.getByText("1.950.000", { exact: true }).boundingBox();
    const action = await row.locator("td").last().boundingBox();
    expect(value!.x + value!.width).toBeLessThanOrEqual(action!.x);
  });

  test("tændt kontakt: finder filteret ingen, står der kun beskeden og ikke også 0 af 0", async ({ page }) => {
    await openWatchlist(page, true);
    await expect(page.getByText(/Viser 1/)).toBeVisible();
    await page.getByPlaceholder(/Søg rytter/).first().fill("zzz-ingen");
    await expect(page.locator("tbody tr[data-row-index]")).toHaveCount(0);
    await expect(page.getByText(/af 0\b/)).toHaveCount(0);
  });

  test("slukket kontakt: værdien står i guld som før", async ({ page }) => {
    await openWatchlist(page, false);
    await expect(page.locator("tbody tr").first().locator("span.text-cz-accent-t", { hasText: /\d/ })).not.toHaveCount(0);
  });

  test("tændt kontakt: værdien står uden guld (#9447: ingen guldtal)", async ({ page }) => {
    await openWatchlist(page, true);
    const row = page.locator("tbody tr").first();
    await expect(row.locator("span.text-cz-1.font-semibold", { hasText: /\d/ }).first()).toBeVisible();
    await expect(row.locator("span.text-cz-accent-t", { hasText: /\d/ })).toHaveCount(0);
  });

  test("tændt kontakt: kontroller i en række er 26 px høje, og hver celle har én linje", async ({ page }) => {
    await openWatchlist(page, true);
    const row = page.locator("tbody tr").first();
    const heights = await row.evaluate((tr) => [...tr.querySelectorAll("button")].map((button) => button.getBoundingClientRect().height));
    // Sammenlign, ønskeliste-stjerne, note og «Start auktion».
    expect(heights.length).toBe(4);
    for (const height of heights) expect(height).toBe(26);
    await expect(row.getByRole("button", { name: "Start auktion" })).toBeVisible();
    // Evnerne står som den fælles brik.
    await expect(row.locator("[data-ability-value]")).toHaveCount(ABILITY_KEYS.length);
  });
});

test.describe("telefon", () => {
  test.skip(({ isMobile }) => !isMobile, "D-047 gælder telefonen");

  // D-047: navn + præcis tre datakolonner, ingen vandret rul af siden.
  const snapshot = async (page: Page) => ({
    headers: await headerTexts(page),
    rows: await page.locator("tbody tr").count(),
    table: await page.locator("table").first().evaluate((table) => table.outerHTML.replace(/\s(id|for|aria-controls|aria-labelledby)="[^"]*"/g, "")),
    overflow: await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  });

  test("telefonens tabel er den samme med slukket og tændt kontakt", async ({ page, browser }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWatchlist(page, false);
    const off = await snapshot(page);
    expect(off.headers).toEqual(["Rytter", "Rating", "Værdi", "Handling"]);
    expect(off.rows).toBe(ROW_COUNT);
    expect(off.overflow).toBeLessThanOrEqual(0);

    const context = await browser.newContext({ ...test.info().project.use });
    const second = await context.newPage();
    try {
      await second.setViewportSize({ width: 390, height: 844 });
      await openWatchlist(second, true);
      const on = await snapshot(second);
      expect(on.headers).toEqual(off.headers);
      expect(on.table).toBe(off.table);
      expect(on.overflow).toBeLessThanOrEqual(0);
      // Telefonen har hverken titellinje med kolonneark eller skinne.
      await expect(second.getByTestId("table-columns-open")).toHaveCount(0);
      await expect(second.locator("[data-table-rail]")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("390 px: et gemt valg på telefonen overlever tænding i samme browser", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWatchlist(page, false);
    await page.getByRole("button", { name: "Løn", exact: true }).click();
    const saved = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("cz:table-cols:v2:")));
    const choice = await saved();
    expect(choice.map(([key]) => key)).toEqual(["cz:table-cols:v2:1busj3b"]);
    expect(JSON.parse(choice[0][1])).toEqual(["value", "action", "salary"]);
    const selected = ["Rytter", "Værdi", "Løn", "Handling"];
    await expect.poll(() => headerTexts(page)).toEqual(selected);
    const off = await snapshot(page);
    expect(off.overflow).toBeLessThanOrEqual(0);

    await page.route("**/api/feature-flags", (route) => json(route, { flags: { table_watchlist_9329: true } }));
    await page.route("**/api/me/ui-prefs", (route) => json(route, {
      prefs: { table_hidden_columns_watchlist: "salary,value" }, available: true,
    }));
    await page.reload();
    await expect.poll(() => headerTexts(page)).toEqual(selected);
    await expect(page.locator("tbody tr")).toHaveCount(ROW_COUNT);
    expect(await saved()).toEqual(choice);
    expect(await snapshot(page)).toEqual(off);
  });
});
