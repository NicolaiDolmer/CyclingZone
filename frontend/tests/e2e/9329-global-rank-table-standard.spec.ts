// #9329: Verdensranglisten (Ranglister > Global Rank) på tabelstandarden (TASTE P25),
// bag kontakten `table_global_rank_9329`.
//
// Specen vogter begge tilstande i en rigtig browser:
//   slukket: den gamle DataTable tegner tabellen som før,
//   tændt:   den fælles StandardDataTable tegner tabellen (ikke den gamle DataTable
//            og ikke en håndbygget tabel), med standardens rækker, fast overskrift,
//            fast navn og scrollbar-skinne,
//   telefon: som i dag (navn og point, ingen vandret rul), også med tændt kontakt.
// Rækkefølgen, fører- og "dig"-markeringen, sideskift og divisionsvælger er ens i begge tilstande.
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";
import type { Page, Route } from "@playwright/test";
import { mobileColumnsStorageKey } from "../../src/components/ui/mobileTableColumns.ts";

const DESKTOP = { width: 1280, height: 900 };
// Smal computer: ranglisten deler bredden med sidepanelet, så tabellen er bredere end sin ramme.
const NARROW = { width: 1024, height: 700 };
const PHONE = { width: 390, height: 844 };
const ENGINE_CACHE_KEY = "cz-table-standard:global_rank";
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
    return json(route, { flags: { table_global_rank_9329: on } });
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
      // Den gamle navnecelle har en skjult kopi af divisionen til telefonen.
      text: (tr as HTMLTableRowElement).innerText.replace(/\s+/g, " ").trim(),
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
      standardTables: document.querySelectorAll('[data-table-engine="standard"] table').length,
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
  test("1440 px: samme tre standardkolonner i samme rækkefølge uden afskæring", async ({ page }) => {
    await openWithSwitch(page, false, { width: 1440, height: 900 });
    const headers = page.locator("table thead th:visible");
    await expect(headers).toHaveText(["Manager & hold", "Division", "Point"]);
    const before = await headers.allTextContents();
    const off = await tableFacts(page);
    await setSwitch(page, true);
    await expect(page.locator('[data-table-engine="standard"] table')).toHaveCount(1);
    // Ejer 23/12: Plads og Ændring er hver sin kolonne forrest på computeren.
    await expect(headers).toHaveText(["Plads", "Ændring", ...before]);
    const on = await tableFacts(page);
    expect(on.rowHeights.every((h, i) => h <= off.rowHeights[i])).toBe(true);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const clipped = await page.locator("table").evaluate((table) => {
      const bounds = table.parentElement!.getBoundingClientRect();
      const cells = [...table.querySelectorAll<HTMLElement>("th, td, th > span, td .truncate")];
      return cells.filter((cell) => {
        const rect = cell.getBoundingClientRect();
        return rect.left < Math.max(0, bounds.left) - 0.5 ||
          rect.right > Math.min(innerWidth, bounds.right) + 0.5 ||
          cell.scrollWidth > cell.clientWidth + 1;
      }).map((cell) => cell.innerText);
    });
    expect(clipped).toEqual([]);
    await expect(page.locator("table tbody td:visible")).toHaveCount(5 * PAGE_SIZE);
  });

  test("kolonnevælgeren kan skjule og gendanne division uden at flytte navn eller point", async ({ page }) => {
    await openWithSwitch(page, true, { width: 1440, height: 900 });
    const headers = page.locator("table thead th:visible");
    await page.getByTestId("table-columns-open").click();
    const sheet = page.getByRole("dialog", { name: "Kolonner" });
    await expect(sheet.getByRole("button", { name: "Skjul Manager & hold" })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Skjul Division", exact: true }).click();
    await expect(headers).toHaveText(["Plads", "Ændring", "Manager & hold", "Point"]);
    await sheet.getByRole("button", { name: "Vis Division", exact: true }).click();
    await expect(headers).toHaveText(["Plads", "Ændring", "Manager & hold", "Division", "Point"]);
  });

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

  test("kontakten tændt: StandardDataTable tegner ranglisten, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const facts = await tableFacts(page);
    expect(facts.tables, "siden har én tabel").toBe(1);
    expect(facts.standardTables, "tabellen skal stå i StandardDataTable (data-table-engine=standard)").toBe(1);
    expect(facts.frames, "tabelstandardens ramme").toBe(1);
    expect(facts.modelRows, "hver række kommer fra TanStacks rækkemodel").toBe(PAGE_SIZE);
    expect(facts.sortButtons, "ranglisten har fast rækkefølge: ingen sorteringsknapper").toBe(0);
    await expect(page.getByRole("region", { name: /.+/ }).locator("table")).toHaveCount(1);
  });

  test("kontakten tændt på computer: standardens rækker og én linje pr. række", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const facts = await tableFacts(page);
    const touch = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    expect(Math.max(...facts.rowHeights)).toBeLessThanOrEqual(touch ? 45 : 33);
    expect(new Set(facts.rowHeights).size, "alle rækker er lige høje (ingen brudt linje)").toBeLessThanOrEqual(2);
    expect(facts.headers).toBe(5);
    expect(facts.pageOverflowX).toBeLessThanOrEqual(0);
  });

  test("rækkefølge, fører- og dig-markering, sideskift og divisionsvælger er ens med slukket og tændt kontakt", async ({ page }) => {
    await openWithSwitch(page, false, DESKTOP);
    const off = await rowSignature(page);
    await setSwitch(page, true);
    await expect(page.locator('[data-table-engine="standard"] table')).toHaveCount(1);
    // Ejer 23/12: pladsen og ændringen har hver sin kolonne, så tallet står uden "#", og
    // "ingen ændring" er en streg. Holdet, mærkerne, divisionen og pointene er de samme.
    const rest = (rows: Awaited<ReturnType<typeof rowSignature>>) =>
      rows.map((row) => ({ ...row, text: row.text.replace(/^#?(\d+) ?/, "$1 ").replace(/^(\d+) [·-] /, "$1 ") }));
    const on = await rowSignature(page);
    expect(rest(on)).toEqual(rest(off));
    expect(on[0].text.startsWith("1 ")).toBe(true);
    expect(on.filter((row) => row.leader)).toHaveLength(1);
    expect(on.filter((row) => row.me)).toHaveLength(1);
    expect(on[2].text).toContain(TEST_TEAM.name);

    // Sideskift: side 2 har de sidste ti hold.
    await page.getByRole("button", { name: /^(Næste|Next)/ }).click();
    await expect(page.locator("table tbody tr")).toHaveCount(TEAM_COUNT - PAGE_SIZE);
    await expect(page.locator("table tbody tr").first()).toContainText(new RegExp(`^${PAGE_SIZE + 1}`));
    await expect(page.locator('[data-table-engine="standard"] table tbody tr[data-row-index]')).toHaveCount(TEAM_COUNT - PAGE_SIZE);

    // Divisionsvælgeren står over tabellen og filtrerer som før.
    await page.getByRole("combobox").first().selectOption("1");
    await expect(page.locator("table tbody tr")).toHaveCount(12);
    await expect(page.locator("table tbody tr").first()).toContainText(RANKS[0].name);
  });

  test("kontakten tændt på computer: division og søgning ligger i tabellens ramme; slukket står de over tabellen", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const engine = page.locator('[data-table-engine="standard"]');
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
    await expect(page.locator("table tbody tr[data-row-index] td").first()).toHaveText("1");

    // Intet fund: den tomme tilstand står inde i tabellen, og valgene bliver stående.
    await search.fill("zzz-intet-hold");
    await expect(page.locator("table tbody tr[data-row-index]")).toHaveCount(0);
    await expect(engine.getByTestId("global-rank-search")).toHaveValue("zzz-intet-hold");
    await expect(engine.getByRole("combobox", { name: /Division/i })).toHaveCount(1);

    await setSwitch(page, false);
    await expect(page.locator('[data-table-engine="standard"]')).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: /Division/i }), "slukket kontakt: vælgeren står over tabellen som før").toHaveCount(1);
  });

  test("kontakten tændt: top 3 skiller sig ud uden guld, og søgefeltet er lige så bredt som i dag", async ({ page }) => {
    await openWithSwitch(page, true, DESKTOP);
    const colors = await page.locator("table tbody tr[data-row-index] td:first-child span.font-bold").evaluateAll((spans) => spans.map((s) => getComputedStyle(s).color));
    expect(new Set(colors.slice(0, 3)).size, "1, 2 og 3 har samme farve").toBe(1);
    expect(colors[3], "4 og ned er dæmpet").not.toBe(colors[0]);
    await expect(page.locator("table tbody tr td:first-child .text-cz-accent-t")).toHaveCount(0);
    expect((await page.getByTestId("global-rank-search").boundingBox())!.width).toBeGreaterThanOrEqual(239);
  });

  test("kontakten tændt ved 1024 px (valg A, #9447): hele pointtallet og hele navnet står i rammen, og overskriften står fast ved rul", async ({ page }) => {
    await openWithSwitch(page, true, NARROW);
    const before = await page.evaluate(() => {
      const table = document.querySelector("table")!;
      // En smal ramme bruger overflow:clip, også på en computer.
      const scroller = table.parentElement!;
      const right = scroller.getBoundingClientRect().right;
      const points = [...table.querySelectorAll("tbody tr td:last-child span")];
      const names = [...table.querySelectorAll<HTMLElement>("tbody td[data-cell=name] a")];
      return {
        overflowX: table.scrollWidth - scroller.clientWidth,
        pointsCut: points.filter((el) => el.getBoundingClientRect().right > right + 0.5).length,
        points: points.length,
        truncated: names.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => ({ title: el.title, text: el.textContent })),
        firstRowTop: table.querySelector("tbody tr")!.getBoundingClientRect().top,
        pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(before.points).toBe(PAGE_SIZE);
    expect(before.overflowX, "tabellen er ikke bredere end rammen").toBeLessThanOrEqual(0);
    expect(before.pointsCut, "intet pointtal er skåret af ved rammens kant").toBe(0);
    expect(before.truncated, "et langt holdnavn står på to linjer og skæres ikke af (ejer 23/12)").toEqual([]);
    expect(before.pageOverflowX, "tabellen skubber ikke sidepanelet ud af siden").toBeLessThanOrEqual(0);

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
    expect(off.headerTexts).toEqual(["Manager & hold", "Point"]);
    expect(on.pageOverflowX).toBeLessThanOrEqual(0);
    // Telefonformen er uændret: samme overskrifter, rækker og højder.
    expect(on.headerTexts).toEqual(off.headerTexts);
    expect(on.rows).toEqual(off.rows);
    expect(on.rowHeights).toEqual(off.rowHeights);
    expect(on.engineMarks).toBe(off.engineMarks);
    // Ranglisten har ingen skjulte kolonner, så der er ingen kolonneknap i nogen af tilstandene.
    expect(on.columnButtons).toBe(off.columnButtons);
  });

  test("390 px: det gemte valg af point læses og bevares, når kontakten tændes", async ({ page }) => {
    // Division er foldet ind under holdet. Point er den eneste gyldige datakolonne,
    // så der er ingen vælger. Kontrollér også læsningen, da standarden ser ens ud.
    const key = mobileColumnsStorageKey([{ key: "team", sticky: true }, { key: "division", fold: true }, { key: "score" }])!;
    const saved = JSON.stringify(["score"]);
    await openWithSwitch(page, false, PHONE);
    await page.evaluate(([k, value]) => localStorage.setItem(k, value), [key, saved]);
    await page.addInitScript((k) => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (name) {
        const value = get.call(this, name);
        if (this === localStorage && name === k) document.documentElement.dataset.savedRankColumns = value ?? "";
        return value;
      };
    }, key);
    for (const on of [false, true]) {
      await setSwitch(page, on);
      await expect(page.locator("html")).toHaveAttribute("data-saved-rank-columns", saved);
      await expect(page.locator("table thead th:visible")).toHaveText(["Manager & hold", "Point"]);
      await expect(page.locator("table tbody tr").first().locator("td").last()).toHaveText(/10[., ]?150/);
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(saved);
    }
    // Begge motorer bruger samme telefonvisning. Udvid uden genindlæsning,
    // så testen også opdager, hvis kontakten slet ikke valgte TanStack.
    await page.setViewportSize(DESKTOP);
    await expect(page.locator('[data-table-engine="standard"] table')).toHaveCount(1);
  });
});
