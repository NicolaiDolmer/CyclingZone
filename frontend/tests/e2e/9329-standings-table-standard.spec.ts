// #9329: Stillingen (Ranglister > Liga) på tabelstandarden (TASTE P25), bag
// kontakten `table_standings_9329`.
//
// Specen vogter begge tilstande i en rigtig browser:
//   slukket: den gamle DataTable tegner tabellen som før (rækker, andelsbjælke, rangknap),
//   tændt:   den fælles StandardDataTable tegner tabellen (ikke den gamle DataTable
//            og ikke en håndbygget tabel), med standardens rækker, fast overskrift,
//            fast navn og scrollbar-skinne,
//   telefon: D-047 som i dag (navn og tre tal, ingen vandret rul), også med tændt kontakt.
// Rækkefølgen, op- og nedrykning og "dig"-markeringen er ens i begge tilstande.
import { test, expect } from "./e2e-base.js";
import { json } from "./fixtures.js";
import { FOUNDERS, openStandings, TEAMS } from "./lib/standings-mobile-mock.ts";
import type { Page, Route } from "@playwright/test";

const DESKTOP = { width: 1280, height: 900 };
// Smal og lav computer: tabellen er bredere end rammen, og siden er længere end skærmen.
// Standarden (siden ruller, Chromium) prøves på en lav skærm, så overskriften når toppen.
// Fallbacken (målt boks, WebKit) findes kun fra 600 px højde.
const NARROW_PAGE = { width: 1024, height: 420 };
const NARROW_BOX = { width: 1024, height: 600 };
const PHONE = { width: 390, height: 844 };
const ENGINE_CACHE_KEY = "cz-table-standard:standings";

/**
 * Sætter kontakten (svaret fra /api/feature-flags) og åbner siden igen.
 * Motoren vælges, før rækkerne tegnes, og skifter aldrig bagefter på samme side;
 * derfor sættes både svaret og det huskede svar før genindlæsningen.
 */
async function setSwitch(page: Page, on: boolean, { expectedValue = "1.480.000", shared = false } = {}) {
  await page.unroute("**/api/feature-flags**");
  await page.route("**/api/feature-flags**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return json(route, { flags: { table_standings_9329: on, tanstack_table_9074: shared } });
  });
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [ENGINE_CACHE_KEY, on ? "1" : "0"]);
  await page.reload();
  await expect(page.locator("table tbody tr")).toHaveCount(TEAMS.length);
  await expect(page.locator("table tbody")).toContainText(expectedValue);
  await page.evaluate(async () => { await document.fonts.ready; });
}

/** Logger ind og åbner stillingen med kontakten slukket eller tændt. */
async function openWithSwitch(page: Page, on: boolean, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await openStandings(page, { founders: false });
  await setSwitch(page, on);
}

/** Det spilleren læser i hver række: tekst, zone-mærker og markeringer. */
async function rowSignature(page: Page) {
  return page.locator("table tbody tr").evaluateAll((rows) =>
    rows.map((tr) => ({
      text: (tr.textContent || "").replace(/\s+/g, " ").trim(),
      me: /\bcz-me(?:-bar)?\b/.test(tr.className),
      zone: [...tr.querySelectorAll("td")].some((td) => /bg-cz-success-bg|--success-bg/.test(td.className))
        ? "op"
        : [...tr.querySelectorAll("td")].some((td) => /bg-cz-danger-bg|--danger-bg/.test(td.className))
          ? "ned"
          : null,
    })),
  );
}

async function tableFacts(page: Page) {
  return page.evaluate(() => {
    const tables = [...document.querySelectorAll("table")];
    const table = tables[0];
    const rows = [...table.querySelectorAll("tbody tr")];
    const rank = rows[1].querySelector("td button")!.getBoundingClientRect();
    return {
      tables: tables.length,
      standardTables: document.querySelectorAll('[data-table-engine="standard"] table').length,
      engineMarks: document.querySelectorAll("[data-table-engine]").length,
      frames: document.querySelectorAll("[data-table-frame]").length,
      modelRows: table.querySelectorAll("tbody tr[data-row-index]").length,
      headers: table.querySelectorAll("thead th").length,
      rowHeights: rows.map((tr) => Math.round(tr.getBoundingClientRect().height)),
      rankButton: { width: Math.round(rank.width), height: Math.round(rank.height) },
      // Andelsbjælken under holdnavnet (4 px høj, afrundet).
      shareBars: table.querySelectorAll("tbody td span.h-1.rounded-full.bg-cz-subtle").length,
      sortExempt: table.hasAttribute("data-sortable") && table.querySelectorAll("thead th button").length === 0,
      pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

// Et link med ellipsis kan være afkortet, selv om selve cellen passer.
async function expectWholeCells(page: Page) {
  const clipped = await page.locator("table").evaluate((table) => {
    const frame = table.parentElement!.getBoundingClientRect();
    const failures: string[] = [];
    for (const cell of table.querySelectorAll<HTMLElement>("th, td")) {
      const rect = cell.getBoundingClientRect();
      if (!rect.width || rect.left < Math.max(0, frame.left) - 1 || rect.right > Math.min(innerWidth, frame.right) + 1) {
        failures.push(`Uden for rammen: ${cell.innerText}`);
      }
      for (const el of [cell, ...cell.querySelectorAll<HTMLElement>("*")]) {
        if (el.clientWidth && el.scrollWidth > el.clientWidth) {
          failures.push(`${cell.innerText}: ${el.tagName} ${el.scrollWidth} > ${el.clientWidth}`);
        }
      }
    }
    return failures;
  });
  expect(clipped).toEqual([]);
}

test.describe("Stillingen på tabelstandarden (#9329)", () => {
  for (const lens of ["standings", "strength"]) {
    test(`1440 px: ${lens} har dagens kolonner i samme orden og hele navne og tal`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openStandings(page);
      await setSwitch(page, false);
      if (lens === "strength") {
        await page.route("**/rest/v1/riders*", (route) => {
          if (!route.request().url().includes("team_id=not.is.null")) return route.fallback();
          return json(route, TEAMS.map(({ id }, i) => ({
            id: i + 1, team_id: id, firstname: "Andreas", lastname: "Christiansen",
            market_value: 12_345_678 - i, is_u25: true,
          })));
        });
        await page.goto("/standings?view=strength");
        await expect(page.locator("table tbody")).toContainText("Andreas Christiansen");
      }
      const headers = page.locator("table thead th");
      const before = await headers.allTextContents();
      expect(before).toHaveLength(lens === "strength" ? 8 : 7);
      await expect(page.getByText(/^Founder$/)).toHaveCount(FOUNDERS.length);
      await expectWholeCells(page);
      const heights = (await tableFacts(page)).rowHeights;
      await setSwitch(page, true, { expectedValue: lens === "strength" ? "Andreas Christiansen" : "1.480.000" });
      await expect(page.locator('[data-table-engine="standard"] table')).toHaveCount(1);
      await expect(page.getByText(/^Founder$/)).toHaveCount(FOUNDERS.length);
      // Ejer 23/12: Plads er sin egen kolonne forrest på computeren.
      await expect(headers).toHaveText(["Plads", ...before]);
      const after = await tableFacts(page);
      expect(after.rowHeights).toHaveLength(heights.length);
      after.rowHeights.forEach((height, i) => expect(height).toBeLessThanOrEqual(heights[i]));
      await expectWholeCells(page);
      if (lens === "standings") {
        const lines = await page.locator('th[data-col-key="teamComp"]').evaluate((th) => {
          const range = document.createRange();
          range.selectNodeContents(th.querySelector("span")!);
          return range.getClientRects().length;
        });
        expect(lines, "Holdkonkurrence står på én linje").toBe(1);
      }
      await page.getByTestId("table-columns-open").click();
      const shown = page.getByTestId("columns-shown");
      await expect(shown.locator("li[data-panel-key]")).toHaveCount(before.length + 1);
      await expect(shown.locator("li[data-panel-key]")).toContainText(["Plads", ...before]);
      await expect(page.getByTestId("columns-hidden").locator("li")).toHaveCount(0);
    });
  }

  test("390 px: gemt valg af podier overlever tænding og genindlæsning", async ({ page }) => {
    await openWithSwitch(page, false, PHONE);
    await page.getByRole("button", { name: /Kolonner|Columns/ }).first().click();
    await page.getByRole("button", { name: /^(Podier|Podiums)$/ }).click();
    const saved = () => page.evaluate(() => localStorage.getItem("cz:table-cols:v2:x25ve3"));
    const choice = await saved();
    expect(JSON.parse(choice ?? "null")).toEqual(["stageWins", "prize", "podiums"]);
    await setSwitch(page, false);
    const headers = page.locator("table thead th");
    const before = await headers.allTextContents();
    expect(before).toHaveLength(4);
    expect(before.join(" ")).toMatch(/Podier|Podiums/i);
    const rows = await rowSignature(page);
    const facts = await tableFacts(page);
    await setSwitch(page, true);
    await expect(headers).toHaveText(before);
    expect(await rowSignature(page)).toEqual(rows);
    expect(await tableFacts(page)).toEqual(facts);
    expect(await saved()).toEqual(choice);
    // D-047 har intet motormærke. Gør samme side bred uden genindlæsning
    // for at bevise, at den faktisk kørte med kontakten tændt.
    await page.setViewportSize(DESKTOP);
    await expect(page.locator('[data-table-engine="standard"] table')).toHaveCount(1);
  });

  test("tanstack_table_9074 alene bevarer den gamle tabel", async ({ page }) => {
    await openWithSwitch(page, false, DESKTOP);
    const off = await tableFacts(page);
    await page.evaluate(() => localStorage.setItem("cz-tanstack-table-9074", "1"));
    await setSwitch(page, false, { shared: true });
    expect(await tableFacts(page)).toEqual(off);
    expect(off.engineMarks).toBe(0);
  });

  test("kontakten slukket: den gamle tabel tegner stillingen som før", async ({ page }) => {
    await openWithSwitch(page, false, DESKTOP);
    const facts = await tableFacts(page);
    expect(facts.tables).toBe(1);
    expect(facts.engineMarks, "TanStack-tabellen må ikke tegnes med slukket kontakt").toBe(0);
    expect(facts.frames).toBe(0);
    expect(facts.modelRows).toBe(0);
    // Som i dag: 24 px rangknap, andelsbjælke under hvert holdnavn, høje rækker.
    expect(facts.rankButton).toEqual({ width: 24, height: 24 });
    expect(facts.shareBars).toBe(TEAMS.length);
    expect(Math.min(...facts.rowHeights)).toBeGreaterThanOrEqual(55);
  });

  test("kontakten tændt: StandardDataTable tegner stillingen, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const facts = await tableFacts(page);
    expect(facts.tables, "siden har én tabel").toBe(1);
    expect(facts.standardTables, "tabellen skal stå i StandardDataTable (data-table-engine=standard)").toBe(1);
    expect(facts.frames, "tabelstandardens ramme").toBe(1);
    expect(facts.modelRows, "hver række kommer fra TanStacks rækkemodel").toBe(TEAMS.length);
    expect(facts.sortExempt, "stillingen har fast rækkefølge: ingen sorteringsknapper").toBe(true);
    await expect(page.getByRole("region", { name: /.+/ }).locator("table")).toHaveCount(1);
  });

  test("kontakten tændt på computer: standardens rækker, 26 px kontroller og én linje pr. række", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const facts = await tableFacts(page);
    const touch = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    expect(Math.max(...facts.rowHeights)).toBe(touch ? 45 : 33);
    expect(new Set(facts.rowHeights).size, "alle rækker er lige høje (ingen brudt linje)").toBeLessThanOrEqual(2);
    expect(facts.rankButton).toEqual({ width: 26, height: 26 });
    expect(facts.shareBars, "én værdi pr. celle: ingen andelsbjælke under navnet").toBe(0);
    expect(facts.headers).toBe(8);
    expect(facts.pageOverflowX).toBeLessThanOrEqual(0);
  });

  test("rækkefølge, op- og nedrykning og dig-markering er ens med slukket og tændt kontakt", async ({ page }) => {
    await openWithSwitch(page, false, DESKTOP);
    const off = await rowSignature(page);
    await setSwitch(page, true);
    await expect(page.locator('[data-table-engine="standard"] table')).toHaveCount(1);
    const on = await rowSignature(page);
    expect(on).toEqual(off);
    expect(off.map((row) => row.text.replace(/^\d+/, "").trim().startsWith(TEAMS[0].name)).indexOf(true)).toBe(0);
    expect(off.filter((row) => row.me)).toHaveLength(1);
    // Divisionsvælgeren står over tabellen som før.
    await expect(page.getByRole("combobox", { name: "Division" }).first()).toBeVisible();
  });

  test("kontakten tændt: overskriften står fast ved rul, navnet står fast ved rul til siden, og scrollbaren står nederst", async ({ page, browserName }) => {
    const NARROW = browserName === "chromium" ? NARROW_PAGE : NARROW_BOX;
    await openWithSwitch(page, true, NARROW);
    const frame = await page.locator("[data-table-frame]").getAttribute("data-table-frame");
    const before = await page.evaluate(() => {
      const table = document.querySelector("table")!;
      const scroller = table.parentElement!;
      return {
        overflowX: scroller.scrollWidth - scroller.clientWidth,
        nameLeft: table.querySelector("tbody tr td:nth-child(2)")!.getBoundingClientRect().left,
        secondLeft: table.querySelector("tbody tr td:nth-child(3)")!.getBoundingClientRect().left,
        firstRowTop: table.querySelector("tbody tr")!.getBoundingClientRect().top,
      };
    });
    expect(before.overflowX, "tabellen er bredere end rammen på en smal computer").toBeGreaterThan(40);

    if (frame === "page") {
      // Skinnen med scrollbaren står nederst på skærmen, før der er rullet.
      const rail = page.locator("[data-table-rail]");
      await expect(rail).toBeVisible();
      const railBox = (await rail.boundingBox())!;
      expect(railBox.y + railBox.height).toBeLessThanOrEqual(NARROW.height + 1);
      expect(railBox.y + railBox.height).toBeGreaterThan(NARROW.height - 4);
    }

    // Rul lodret: i sidens rulleflade (standarden) eller i tabellens boks (fallback).
    await page.evaluate(() => {
      const table = document.querySelector("table")!;
      for (let el = table.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        const overflowY = getComputedStyle(el).overflowY;
        if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1) {
          el.scrollBy(0, 4000);
          return;
        }
      }
      window.scrollBy(0, 4000);
    });
    await expect
      .poll(() => page.evaluate(() => document.querySelector("table tbody tr")!.getBoundingClientRect().top))
      .toBeLessThan(before.firstRowTop - 30);
    const scrolled = await page.evaluate(() => {
      const table = document.querySelector("table")!;
      const head = table.querySelector("thead th:last-child")!.getBoundingClientRect();
      return { headTop: head.top, headBottom: head.bottom, firstRowTop: table.querySelector("tbody tr")!.getBoundingClientRect().top };
    });
    expect(scrolled.headTop, "overskriften må ikke rulle ud af skærmen").toBeGreaterThanOrEqual(-0.5);
    expect(scrolled.headBottom, "overskriften dækker de rækker, der er rullet forbi").toBeGreaterThan(scrolled.firstRowTop);

    // Rul vandret i tabellens ramme: navnet bliver, tallene flytter sig.
    await page.evaluate(() => {
      document.querySelector("table")!.parentElement!.scrollLeft = 120;
    });
    await expect
      .poll(() => page.evaluate(() => document.querySelector("table tbody tr td:nth-child(3)")!.getBoundingClientRect().left))
      .toBeLessThan(before.secondLeft - 60);
    const nameLeft = await page.evaluate(() => document.querySelector("table tbody tr td:nth-child(2)")!.getBoundingClientRect().left);
    expect(Math.abs(nameLeft - before.nameLeft), "navnekolonnen står fast").toBeLessThanOrEqual(1);
  });

  test("kontakten tændt på computer: vælgere, søgning og Sammenlign ligger inde i tabellens ramme", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const engine = page.locator('[data-table-engine="standard"]');
    await expect(engine.getByRole("combobox", { name: "Division" }).first()).toBeVisible();
    await expect(engine.getByPlaceholder(/search|søg/i)).toBeVisible();
    // Ingen løsrevet vælgerrække over tabellen.
    await expect(page.getByRole("combobox", { name: "Division" })).toHaveCount(1);
    // Sammenlign dukker op i rammen, når et hold er valgt.
    await page.locator("table tbody tr").first().locator("td button").first().click();
    await expect(engine.getByRole("button", { name: /Sammenlign|Compare/ })).toBeVisible();
  });

  test("kontakten tændt: søgningen beholder den rigtige placering og vælgerne bliver ved intet fund (#9493)", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const engine = page.locator('[data-table-engine="standard"]');
    const search = engine.getByPlaceholder(/search|søg/i);
    await search.fill("Granite");
    const row = page.getByRole("row").filter({ hasText: "Granite Riders" });
    await expect(row).toBeVisible();
    await expect(page.getByText("Skybound Racing Collective")).toHaveCount(0);
    await expect(row.getByRole("button").first()).toHaveText("6");
    await expect(page.getByText(/^(Leader|Fører)$/)).toHaveCount(0);

    await search.fill("Skybound");
    const leader = page.getByRole("row").filter({ hasText: "Skybound Racing Collective" });
    await expect(leader.getByRole("button").first()).toHaveText("1");
    await expect(leader.getByText(/^(Leader|Fører)$/)).toBeVisible();

    // Intet fund: tom-tilstanden står i tabellen, og søgefeltet er der stadig.
    await search.fill("zzz-intet-hold");
    await expect(engine.getByPlaceholder(/search|søg/i)).toBeVisible();
    await expect(engine.getByRole("combobox", { name: "Division" }).first()).toBeVisible();
  });

  test("kontakten tændt: ingen tal i guld (point i tekstfarven)", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    // Kun talcellerne (højrestillede); "Dig"-mærket i navnecellen har sin egen farve og er ikke et tal.
    const styled = await page.locator("table tbody td.text-right span[style*='color']").count();
    expect(styled, "point må ikke farves med divisionens farve").toBe(0);
    await expect(page.locator("table tbody td.text-right .text-cz-accent-t")).toHaveCount(0);
  });

  test("kontakten tændt: top 3 skiller sig ud uden guld, og søgefeltet er lige så bredt som i dag", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const colors = await page.locator("table tbody tr td:first-child button").evaluateAll((buttons) => buttons.map((b) => getComputedStyle(b).color));
    expect(new Set(colors.slice(0, 3)).size, "1, 2 og 3 har samme farve").toBe(1);
    expect(colors[3], "4 og ned er dæmpet").not.toBe(colors[0]);
    await expect(page.locator("table tbody tr td:first-child button.text-cz-accent-t")).toHaveCount(0);
    const search = await page.locator('[data-table-engine="standard"]').getByPlaceholder(/search|søg/i).boundingBox();
    expect(search!.width).toBeGreaterThanOrEqual(239);
  });

  test("telefon: D-047 som i dag, også med tændt kontakt", async ({ page }) => {
    const phoneFacts = async () => ({
      ...(await tableFacts(page)),
      rows: await rowSignature(page),
      headerTexts: await page.locator("table thead th").allTextContents(),
    });
    await openWithSwitch(page, false, PHONE);
    const off = await phoneFacts();
    await setSwitch(page, true);
    const on = await phoneFacts();

    // Navn og præcis tre tal, ingen vandret rul.
    expect(on.headers).toBe(4);
    expect(on.pageOverflowX).toBeLessThanOrEqual(0);
    // Telefonformen er uændret: samme overskrifter, rækker, højder, rangknap og andelsbjælke.
    expect(on.headerTexts).toEqual(off.headerTexts);
    expect(on.rows).toEqual(off.rows);
    expect(on.rowHeights).toEqual(off.rowHeights);
    expect(on.rankButton).toEqual(off.rankButton);
    expect(on.shareBars).toBe(off.shareBars);
    // Kolonneknappen («Kolonner 3/5») åbner arket som før.
    await page.getByRole("button", { name: /Kolonner|Columns/ }).first().click();
    await expect(page.getByText(/Fuld tabel|Full table/).first()).toBeVisible();
  });
});
