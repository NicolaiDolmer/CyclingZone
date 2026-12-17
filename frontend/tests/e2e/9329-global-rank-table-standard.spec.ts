// #9329: Verdensranglisten (Ranglister > Global Rank) på tabelstandarden (TASTE P25),
// bag kontakten `tanstack_table_9074`.
//
// Specen vogter begge tilstande i en rigtig browser:
//   slukket: den gamle DataTable tegner tabellen som før,
//   tændt:   den fælles TanstackDataTable tegner tabellen (ikke den gamle DataTable
//            og ikke en håndbygget tabel), med standardens rækker, fast overskrift,
//            fast navn og scrollbar-skinne,
//   telefon: som i dag (navn og point, ingen vandret rul), også med tændt kontakt.
// Rækkefølgen, fører- og "dig"-markeringen, sideskift og divisionsvælger er ens i begge tilstande.
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";
import type { Page, Route } from "@playwright/test";

const DESKTOP = { width: 1280, height: 900 };
// Smal computer: ranglisten deler bredden med sidepanelet, så tabellen er bredere end sin ramme.
const NARROW = { width: 1024, height: 700 };
const PHONE = { width: 390, height: 844 };
const ENGINE_CACHE_KEY = "cz-tanstack-table-9074";
const PAGE_SIZE = 50;

// Opdigtede hold (ingen rigtige spillerhold). Navnene er lange nok til at presse
// navnecellen, og hvert niende hold er nyt (intet sidste-uge-tal, "Rookie"-mærke).
const NAME_PARTS = [
  "Skybound Racing Collective", "Vortex Pro Cycling", "Northern Lights Velo Club", "Crest Continental",
  "Granite Riders", "Hollow Tactics", "Meridian Cycling Team", "Blue Ridge Development",
  "Tailwind Syndicate", "Lowland Sprinters", "Coastal Breakaway Squad", "Harbour Wheelers",
];
const TEAM_COUNT = 60;
const RANKS = Array.from({ length: TEAM_COUNT }, (_, i) => {
  const mine = i === 2;
  const rookie = i % 9 === 6;
  return {
    team_id: mine ? TEST_TEAM.id : `g-${i + 1}`,
    name: mine ? TEST_TEAM.name : `${NAME_PARTS[i % NAME_PARTS.length]} ${String.fromCharCode(65 + Math.floor(i / NAME_PARTS.length))}`,
    division: i < 12 ? 1 : i < 36 ? 2 : 3,
    banked_points: rookie ? 0 : 8200 - i * 118,
    season_points: 1950 - i * 21,
    global_points: 10150 - i * 139,
    active_recent: true,
    is_rookie: rookie,
    global_rank: i + 1,
  };
});
const WEEKLY = RANKS.filter((r) => !r.is_rookie).map((r, i) => ({
  team_id: r.team_id,
  global_rank: Math.max(1, r.global_rank + [0, 1, -1, 2, 0, -2, 3][i % 7]),
}));
const SEASON_START = RANKS.filter((r) => !r.is_rookie).map((r, i) => ({
  team_id: r.team_id,
  global_rank: r.global_rank + [1, 4, 0, 7, 2, 0, 11][i % 7],
}));

async function waitForRows(page: Page, count = PAGE_SIZE) {
  await expect(page.locator("table tbody tr")).toHaveCount(count);
  await expect(page.locator("table tbody tr").first()).toContainText(RANKS[0].name);
}

/**
 * Sætter kontakten (svaret fra /api/feature-flags) og åbner siden igen.
 * Motoren vælges, før rækkerne tegnes, og skifter aldrig bagefter på samme side;
 * derfor sættes både svaret og det huskede svar før genindlæsningen.
 */
async function setSwitch(page: Page, on: boolean) {
  await page.unroute("**/api/feature-flags**");
  await page.route("**/api/feature-flags**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return json(route, { flags: { tanstack_table_9074: on } });
  });
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [ENGINE_CACHE_KEY, on ? "1" : "0"]);
  await page.reload();
  await waitForRows(page);
}

/** Logger ind og åbner verdensranglisten med kontakten slukket eller tændt. */
async function openWithSwitch(page: Page, on: boolean, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/rankings/global*", (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const teamId = new URL(request.url()).searchParams.get("team_id");
    return json(route, { data: teamId ? RANKS.filter((r) => r.team_id === teamId) : RANKS });
  });
  await page.route("**/rest/v1/global_rank_weekly_snapshot*", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return json(route, WEEKLY);
  });
  await page.route("**/rest/v1/global_rank_season_start_snapshot*", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return json(route, SEASON_START);
  });
  await login(page);
  await page.goto("/standings?tab=global");
  await waitForRows(page);
  await setSwitch(page, on);
}

/** Det spilleren læser i hver række: tekst og markeringer. */
async function rowSignature(page: Page) {
  return page.locator("table tbody tr").evaluateAll((rows) =>
    rows.map((tr) => ({
      text: (tr.textContent || "").replace(/\s+/g, " ").trim(),
      me: /\bcz-me(?:-bar)?\b/.test(tr.className),
      leader: tr.className.includes("bg-cz-accent/8"),
    })),
  );
}

async function tableFacts(page: Page) {
  return page.evaluate(() => {
    const tables = [...document.querySelectorAll("table")];
    const table = tables[0];
    const rows = [...table.querySelectorAll("tbody tr")];
    return {
      tables: tables.length,
      tanstackTables: document.querySelectorAll('[data-table-engine="tanstack"] table').length,
      engineMarks: document.querySelectorAll("[data-table-engine]").length,
      frames: document.querySelectorAll("[data-table-frame]").length,
      modelRows: table.querySelectorAll("tbody tr[data-row-index]").length,
      headers: table.querySelectorAll("thead th").length,
      rowHeights: rows.map((tr) => Math.round(tr.getBoundingClientRect().height)),
      sortButtons: table.querySelectorAll("thead th button").length,
      pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

test.describe("Verdensranglisten på tabelstandarden (#9329)", () => {
  test("kontakten slukket: den gamle tabel tegner ranglisten som før", async ({ page }) => {
    await openWithSwitch(page, false, DESKTOP);
    const facts = await tableFacts(page);
    expect(facts.tables).toBe(1);
    expect(facts.engineMarks, "TanStack-tabellen må ikke tegnes med slukket kontakt").toBe(0);
    expect(facts.frames).toBe(0);
    expect(facts.modelRows).toBe(0);
    expect(facts.headers).toBe(3);
    // Som i dag: luftige rækker (49 px og opefter, når navnet brydes).
    expect(Math.min(...facts.rowHeights)).toBeGreaterThanOrEqual(45);
  });

  test("kontakten tændt: TanstackDataTable tegner ranglisten, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const facts = await tableFacts(page);
    expect(facts.tables, "siden har én tabel").toBe(1);
    expect(facts.tanstackTables, "tabellen skal stå i TanstackDataTable (data-table-engine=tanstack)").toBe(1);
    expect(facts.frames, "tabelstandardens ramme").toBe(1);
    expect(facts.modelRows, "hver række kommer fra TanStacks rækkemodel").toBe(PAGE_SIZE);
    expect(facts.sortButtons, "ranglisten har fast rækkefølge: ingen sorteringsknapper").toBe(0);
    await expect(page.getByRole("region", { name: /.+/ }).locator("table")).toHaveCount(1);
  });

  test("kontakten tændt på computer: standardens rækker og én linje pr. række", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const facts = await tableFacts(page);
    // Standarden er 33 px. Den fælles tabels tekstceller måler 35 til 36 px i dag
    // (20 px linje + 14 px luft + 1 px hairline); siden selv fylder højst 18 px.
    expect(Math.max(...facts.rowHeights)).toBeLessThanOrEqual(36);
    expect(new Set(facts.rowHeights).size, "alle rækker er lige høje (ingen brudt linje)").toBeLessThanOrEqual(2);
    expect(facts.headers).toBe(3);
    expect(facts.pageOverflowX).toBeLessThanOrEqual(0);
  });

  test("rækkefølge, fører- og dig-markering, sideskift og divisionsvælger er ens med slukket og tændt kontakt", async ({ page }) => {
    await openWithSwitch(page, false, DESKTOP);
    const off = await rowSignature(page);
    await setSwitch(page, true);
    await expect(page.locator('[data-table-engine="tanstack"] table')).toHaveCount(1);
    const on = await rowSignature(page);
    expect(on).toEqual(off);
    expect(on[0].text.startsWith(`#1`)).toBe(true);
    expect(on.filter((row) => row.leader)).toHaveLength(1);
    expect(on.filter((row) => row.me)).toHaveLength(1);
    expect(on[2].text).toContain(TEST_TEAM.name);

    // Sideskift: side 2 har de sidste ti hold.
    await page.getByRole("button", { name: /^(Næste|Next)/ }).click();
    await expect(page.locator("table tbody tr")).toHaveCount(TEAM_COUNT - PAGE_SIZE);
    await expect(page.locator("table tbody tr").first()).toContainText(`#${PAGE_SIZE + 1}`);
    await expect(page.locator('[data-table-engine="tanstack"] table tbody tr[data-row-index]')).toHaveCount(TEAM_COUNT - PAGE_SIZE);

    // Divisionsvælgeren står over tabellen og filtrerer som før.
    await page.getByRole("combobox").first().selectOption("1");
    await expect(page.locator("table tbody tr")).toHaveCount(12);
    await expect(page.locator("table tbody tr").first()).toContainText(RANKS[0].name);
  });

  test("kontakten tændt på computer: division og søgning ligger i tabellens ramme; slukket står de over tabellen", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const engine = page.locator('[data-table-engine="tanstack"]');
    const division = engine.getByRole("combobox", { name: /Division/i });
    await expect(division, "divisionsvælgeren står i tabellens ramme").toHaveCount(1);
    await expect(page.getByRole("combobox", { name: /Division/i }), "kun én divisionsvælger").toHaveCount(1);
    const search = engine.getByTestId("global-rank-search");
    await expect(search, "søgningen står i tabellens ramme").toHaveCount(1);

    await division.selectOption("1");
    await expect(page.locator("table tbody tr[data-row-index]")).toHaveCount(12);
    await division.selectOption("all");
    await search.fill(RANKS[0].name);
    await expect(page.locator("table tbody tr[data-row-index]")).toHaveCount(1);
    await expect(page.locator("table tbody tr[data-row-index]").first()).toContainText("#1");

    // Intet fund: den tomme tilstand står inde i tabellen, og valgene bliver stående.
    await search.fill("zzz-intet-hold");
    await expect(page.locator("table tbody tr[data-row-index]")).toHaveCount(0);
    await expect(engine.getByTestId("global-rank-search")).toHaveValue("zzz-intet-hold");
    await expect(engine.getByRole("combobox", { name: /Division/i })).toHaveCount(1);

    await setSwitch(page, false);
    await expect(page.locator('[data-table-engine="tanstack"]')).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: /Division/i }), "slukket kontakt: vælgeren står over tabellen som før").toHaveCount(1);
  });

  test("kontakten tændt: overskriften står fast ved rul, navnet står fast ved rul til siden, og scrollbaren står nederst", async ({ page }) => {
    await openWithSwitch(page, true, NARROW);
    const frame = await page.locator("[data-table-frame]").getAttribute("data-table-frame");
    const before = await page.evaluate(() => {
      const table = document.querySelector("table")!;
      const scroller = table.parentElement!;
      return {
        overflowX: scroller.scrollWidth - scroller.clientWidth,
        nameLeft: table.querySelector("tbody tr td")!.getBoundingClientRect().left,
        secondLeft: table.querySelector("tbody tr td:nth-child(2)")!.getBoundingClientRect().left,
        firstRowTop: table.querySelector("tbody tr")!.getBoundingClientRect().top,
        pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(before.overflowX, "tabellen er bredere end rammen på en smal computer").toBeGreaterThan(20);
    expect(before.pageOverflowX, "tabellen ruller i sin ramme og skubber ikke sidepanelet ud af siden").toBeLessThanOrEqual(0);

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
          el.scrollBy(0, 900);
          return;
        }
      }
      window.scrollBy(0, 900);
    });
    await expect
      .poll(() => page.evaluate(() => document.querySelector("table tbody tr")!.getBoundingClientRect().top))
      .toBeLessThan(before.firstRowTop - 200);
    const scrolled = await page.evaluate(() => {
      const table = document.querySelector("table")!;
      const head = table.querySelector("thead th:last-child")!.getBoundingClientRect();
      return { headTop: head.top, headBottom: head.bottom, firstRowTop: table.querySelector("tbody tr")!.getBoundingClientRect().top };
    });
    expect(scrolled.headTop, "overskriften må ikke rulle ud af skærmen").toBeGreaterThanOrEqual(-0.5);
    expect(scrolled.headBottom, "overskriften dækker de rækker, der er rullet forbi").toBeGreaterThan(scrolled.firstRowTop);

    // Rul vandret i tabellens ramme: navnet bliver, tallene flytter sig.
    await page.evaluate((dx) => {
      document.querySelector("table")!.parentElement!.scrollLeft = dx;
    }, before.overflowX);
    await expect
      .poll(() => page.evaluate(() => document.querySelector("table tbody tr td:nth-child(2)")!.getBoundingClientRect().left))
      .toBeLessThan(before.secondLeft - 15);
    const nameLeft = await page.evaluate(() => document.querySelector("table tbody tr td")!.getBoundingClientRect().left);
    expect(Math.abs(nameLeft - before.nameLeft), "navnekolonnen står fast").toBeLessThanOrEqual(1);
  });

  test("telefon: som i dag, også med tændt kontakt", async ({ page }) => {
    const phoneFacts = async () => ({
      ...(await tableFacts(page)),
      rows: await rowSignature(page),
      headerTexts: await page.locator("table thead th:visible").allTextContents(),
      columnButtons: await page.getByRole("button", { name: /Kolonner|Columns/ }).count(),
    });
    await openWithSwitch(page, false, PHONE);
    const off = await phoneFacts();
    await setSwitch(page, true);
    const on = await phoneFacts();

    // Navn og point, divisionen står under navnet. Ingen vandret rul.
    expect(on.headerTexts).toHaveLength(2);
    expect(on.pageOverflowX).toBeLessThanOrEqual(0);
    // Telefonformen er uændret: samme overskrifter, rækker og højder.
    expect(on.headerTexts).toEqual(off.headerTexts);
    expect(on.rows).toEqual(off.rows);
    expect(on.rowHeights).toEqual(off.rowHeights);
    expect(on.engineMarks).toBe(off.engineMarks);
    // Ranglisten har ingen skjulte kolonner, så der er ingen kolonneknap i nogen af tilstandene.
    expect(on.columnButtons).toBe(off.columnButtons);
  });
});
