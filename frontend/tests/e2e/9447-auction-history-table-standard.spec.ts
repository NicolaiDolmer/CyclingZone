// #9447 · Auktionshistorik på tabelstandarden (TASTE P25) bag kontakten
// `tanstack_table_9074`.
//
// Slukket på computer: mains opdeling ordret (ejer 17/12, 3A), gennem den
// gamle DataTable i EngineDataTable, så tabellen passer i sidens bredde.
// Tændt på computer: den fælles TanstackDataTable med standardens ramme,
// kolonneark og lave rækker.
// Telefonen (D-047) er ens med slukket og tændt kontakt.
//
// Dataprøverne læser hver række og sammenligner med prøvedataene: købt,
// solgt, intern handel, usolgt og andres handler, prisens fortegn og hvert
// filter. Auktionerne er opdigtede (9447-auction-history.fixture.ts).
import { readFileSync } from "node:fs";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import type { Page } from "@playwright/test";
import { LONG_TEAM_NAME, OWN_TEAM, buildHistory, isRowsRequest, routeHistory, type HistoryData, type RouteOptions } from "./9447-auction-history.fixture.ts";

const HISTORY = buildHistory(34);
const PAGE_SIZE = 30;
const DA = JSON.parse(readFileSync(new URL("../../public/locales/da/auctions.json", import.meta.url), "utf8"));

type Auction = HistoryData["auctions"][number];
const riderName = (a: Auction) => `${a.rider.firstname} ${a.rider.lastname}`;
const bySortDefault = (rows: Auction[]) => rows.slice().sort((a, b) =>
  String(b.actual_end).localeCompare(String(a.actual_end)) || b.current_price - a.current_price);

// Hvad siden skal vise for en auktion, set fra mit hold.
const iBought = (a: Auction) => a.current_bidder_id === OWN_TEAM.id && a.seller_team_id !== OWN_TEAM.id;
const iSold = (a: Auction) => a.seller_team_id === OWN_TEAM.id && a.current_bidder_id != null && a.current_bidder_id !== OWN_TEAM.id;
const isSelf = (a: Auction) => a.current_bidder_id === OWN_TEAM.id && a.seller_team_id === OWN_TEAM.id;
const WON = HISTORY.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id);
const SOLD = HISTORY.auctions.filter((a) => a.seller_team_id === OWN_TEAM.id && a.current_bidder_id != null);

const daNumber = (n: number) => new Intl.NumberFormat("da-DK").format(n);

async function openHistory(page: Page, tableSwitch: boolean, options: RouteOptions = {}, data: HistoryData = HISTORY) {
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { tanstack_table_9074: tableSwitch } }));
  await routeHistory(page, data, options);
  await login(page);
  await page.goto("/auctions/history");
}

async function openLoaded(page: Page, tableSwitch: boolean, options: RouteOptions = {}, data: HistoryData = HISTORY) {
  await openHistory(page, tableSwitch, options, data);
  await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
}

async function captureTable(page: Page, enabled: boolean) {
  if (!process.env.AUCTION_HISTORY_SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: `${process.env.AUCTION_HISTORY_SHOTS}/${page.viewportSize()!.width}-${enabled ? "on" : "off"}.png`,
    scale: "css", animations: "disabled",
  });
}

const headerTexts = (page: Page) => page.locator("thead th").evaluateAll((ths) => ths.map((th) => (th.textContent ?? "").replace(/[\u2060↑↓]/g, "").trim()));
const firstNames = (page: Page, count = 2) => page.locator("tbody tr").evaluateAll(
  (rows, n) => rows.slice(0, n).map((row) => row.querySelector('a[href^="/riders/"]')?.textContent?.trim() ?? ""),
  count,
);
/** Rytternavn → rækkens synlige tekst. */
const rowTexts = (page: Page) => page.locator("tbody tr").evaluateAll((rows) => Object.fromEntries(rows
  .map((row) => [row.querySelector('a[href^="/riders/"]')?.textContent?.trim() ?? "", (row as HTMLElement).innerText.replace(/\s+/g, " ")])
  .filter(([name]) => name)));
/** Rytternavn → teksten i de valgte kolonner (efter overskriftens plads). */
const columnTexts = (page: Page, ...indexes: number[]) => page.locator("tbody tr").evaluateAll((rows, idx) => Object.fromEntries(rows
  .map((row) => [
    row.querySelector('a[href^="/riders/"]')?.textContent?.trim() ?? "",
    idx.map((i) => ((row as HTMLTableRowElement).cells[i]?.innerText ?? "").replace(/\s+/g, " ").trim()),
  ])
  .filter(([name]) => name)), indexes) as Promise<Record<string, string[]>>;
/** Antal bud og antal forskellige hold på en auktion i prøvedataene. */
const bidStatsOf = (a: Auction) => {
  const bids = HISTORY.bids.filter((b) => b.auction_id === a.id);
  return { bids: bids.length, teams: new Set(bids.map((b) => b.team_id)).size };
};
const filterButton = (page: Page, name: RegExp | string) => page.getByRole("group").getByRole("button", { name });

/** Hver række viser købt/solgt/intern handel og prisens fortegn efter vinderen. */
async function expectRowsMatchData(page: Page, rows: Auction[], { badges, currency }: { badges: boolean; currency: boolean }) {
  const texts = await rowTexts(page);
  expect(Object.keys(texts).length).toBe(rows.length);
  for (const a of rows) {
    const text = texts[riderName(a)];
    expect(text, riderName(a)).toBeDefined();
    if (!currency) expect(text).not.toContain("CZ$");
    const amount = `${daNumber(a.current_price)}${currency ? " CZ$" : ""}`;
    if (!a.current_bidder_id) {
      expect(text, riderName(a)).toContain(DA.history.notSold);
    } else if (iBought(a)) {
      expect(text, riderName(a)).toContain(`-${amount}`);
    } else if (iSold(a)) {
      expect(text, riderName(a)).toContain(`+${amount}`);
    } else {
      expect(text, riderName(a)).toContain(amount);
      expect(text, riderName(a)).not.toContain(`-${amount}`);
      expect(text, riderName(a)).not.toContain(`+${amount}`);
    }
    if (!badges) continue;
    const words = text.split(" ");
    expect(words.includes(DA.history.badgeBought), `${riderName(a)} Købt`).toBe(iBought(a));
    expect(words.includes(DA.history.badgeSold), `${riderName(a)} Solgt`).toBe(iSold(a));
    expect(text.includes(DA.history.badgeSelf), `${riderName(a)} intern`).toBe(isSelf(a));
  }
}

test.describe("data", () => {
  test("prøvedataene har forskelligt antal købte og solgte og alle rækkens tilstande", () => {
    expect(WON.length).not.toBe(SOLD.length);
    // Et køb, hvor rytteren siden har forladt mit hold, og min auktion uden bud,
    // hvor rytteren har forladt mit hold: begge narrede den gamle logik.
    expect(HISTORY.auctions.some((a) => iBought(a) && a.rider.team_id !== OWN_TEAM.id)).toBe(true);
    expect(HISTORY.auctions.some((a) => a.seller_team_id === OWN_TEAM.id && !a.current_bidder_id && a.rider.team_id !== OWN_TEAM.id)).toBe(true);
    // Et salg, hvor rytteren står hos køberen, som i spillet.
    expect(HISTORY.auctions.some((a) => iSold(a) && a.rider.team_id === a.current_bidder_id)).toBe(true);
    expect(HISTORY.auctions.some(isSelf)).toBe(true);
  });

  for (const tableSwitch of [false, true]) {
    test(`${tableSwitch ? "tændt" : "slukket"} kontakt: hver række viser købt, solgt og pris efter vinderen, ikke efter hvor rytteren står i dag`, async ({ page }, testInfo) => {
      const phone = testInfo.project.name !== "desktop-chromium";
      await openLoaded(page, tableSwitch);
      await expectRowsMatchData(page, bySortDefault(HISTORY.auctions).slice(0, PAGE_SIZE), { badges: !phone, currency: !phone && !tableSwitch });
    });

    test(`${tableSwitch ? "tændt" : "slukket"} kontakt: hvert filter viser sine rækker, og tallet i filteret passer`, async ({ page }, testInfo) => {
      const phone = testInfo.project.name !== "desktop-chromium";
      await openLoaded(page, tableSwitch);
      await expect(filterButton(page, /^Alle$/i)).toHaveAttribute("aria-pressed", "true");
      await expect(filterButton(page, new RegExp(`^${DA.history.badgeBought} \\(${WON.length}\\)$`, "i"))).toBeVisible();
      await expect(filterButton(page, new RegExp(`^${DA.history.badgeSold} \\(${SOLD.length}\\)$`, "i"))).toBeVisible();

      await filterButton(page, /^Købt/i).click();
      await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(WON.length);
      await expectRowsMatchData(page, bySortDefault(WON), { badges: !phone, currency: !phone && !tableSwitch });

      await filterButton(page, /^Solgt/i).click();
      await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(SOLD.length);
      await expectRowsMatchData(page, bySortDefault(SOLD), { badges: !phone, currency: !phone && !tableSwitch });

      await filterButton(page, /^Alle$/i).click();
      await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    });
  }
});

test.describe("computer", () => {
  test.skip(({ isMobile }) => isMobile, "computerens tabel");

  test("slukket kontakt: mains opdeling ordret, og tabellen passer i sidens bredde", async ({ page }) => {
    await openLoaded(page, false);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(page.locator("[data-table-frame]")).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    expect(await headerTexts(page)).toEqual(["Nation", "Rytter", "Status", "Sælger", "Vinder", "Bud", "Pris", "Tidspunkt"]);
    const fit = await page.locator("table").evaluate((table) => ({ table: table.getBoundingClientRect().width, frame: table.parentElement!.clientWidth }));
    expect(fit.table).toBeLessThanOrEqual(fit.frame);
    // «Se budkrigen» står under navnet som på main.
    const button = page.locator("tbody").getByRole("button", { name: "Se budkrigen" }).first();
    expect(await button.evaluate((b) => Boolean(b.closest("td")!.querySelector('a[href^="/riders/"]')))).toBe(true);
  });

  for (const enabled of [false, true]) {
    test(`Bud viser antal bud og hold, og datoen har årstal (${enabled ? "tændt" : "slukket"})`, async ({ page }) => {
      await openLoaded(page, enabled);
      const headers = await headerTexts(page);
      const cells = await columnTexts(page, headers.indexOf("Bud"), headers.indexOf("Tidspunkt"));
      const rows = bySortDefault(HISTORY.auctions).slice(0, PAGE_SIZE);
      for (const a of rows) {
        const [bidsText, timeText] = cells[riderName(a)];
        const { bids, teams } = bidStatsOf(a);
        if (bids > 0) {
          expect(bidsText, riderName(a)).toBe(`${bids} bud ${teams} hold`);
        } else {
          expect(bidsText, riderName(a)).toBe(DA.history.noBids);
        }
        expect(timeText, riderName(a)).toMatch(new RegExp(`\\b${new Date(a.actual_end).getUTCFullYear()}$`));
      }
      // Prøvedataene har rækker, hvor antal bud og antal hold er forskellige, og
      // både ét og to hold, så et forkert holdtal ses.
      expect(rows.some((a) => bidStatsOf(a).bids > bidStatsOf(a).teams)).toBe(true);
      expect(rows.some((a) => bidStatsOf(a).teams === 1)).toBe(true);
      expect(rows.some((a) => bidStatsOf(a).teams === 2)).toBe(true);
    });
  }

  test("tændt kontakt: historikkens tabel tegnes af TanstackDataTable, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await openLoaded(page, true);
    const engine = page.locator('[data-table-engine="tanstack"]');
    await expect(engine).toHaveCount(1);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(engine.locator('[data-table-frame="page"] table')).toHaveCount(1);
    expect(await page.locator("table").evaluateAll((tables) => tables.filter((table) => !table.closest('[data-table-engine="tanstack"]')).length)).toBe(0);
    await expect(engine.locator("tbody tr[data-row-index]")).toHaveCount(PAGE_SIZE);
    await page.setViewportSize({ width: 1440, height: 960 });
    await expect(page.locator("[data-table-rail]")).toHaveCount(0);
    await page.setViewportSize({ width: 700, height: 960 });
    await expect(page.locator("[data-table-rail]")).toHaveCount(1);
  });

  test("tændt kontakt: sortering går gennem tabellens overskrifter", async ({ page }) => {
    await openLoaded(page, true);
    const time = page.getByRole("columnheader", { name: /^Tid/ });
    const price = page.getByRole("columnheader", { name: /^Pris/ });
    await expect(time).toHaveAttribute("aria-sort", "descending");
    const before = await firstNames(page);
    await price.getByRole("button").click();
    await expect(price).toHaveAttribute("aria-sort", /ascending|descending/);
    await expect(time).not.toHaveAttribute("aria-sort", /ascending|descending/);
    await expect.poll(() => firstNames(page)).not.toEqual(before);
  });

  test("tændt kontakt: «Kolonner N/M» åbner kolonnearket; rytteren er låst", async ({ page }) => {
    await openLoaded(page, true);
    const open = page.getByTestId("table-columns-open");
    await expect(open).toContainText("8/8");
    await open.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Sælger", exact: true }).click();
    await expect(page.getByRole("columnheader", { name: /^Sælger/ })).toHaveCount(0);
    await expect(open).toContainText("7/8");
    await sheet.getByRole("button", { name: "Rytter", exact: true }).click({ force: true });
    await expect(open).toContainText("7/8");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: /^Rytter/ })).toHaveCount(1);
  });

  function measureCells(target: Page) {
    return target.locator("table").evaluate((table) => {
      const frame = table.parentElement!.getBoundingClientRect();
      const left = Math.max(0, frame.left);
      const right = Math.min(window.innerWidth, frame.right);
      const clipped = Array.from(table.querySelectorAll<HTMLElement>("th, td")).filter((cell) => {
        const rect = cell.getBoundingClientRect();
        if (!rect.width || rect.left < left - 1 || rect.right > right + 1) return true;
        return [cell, ...cell.querySelectorAll<HTMLElement>("*")].some((el) =>
          el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && !el.classList.contains("sr-only"));
      }).map((cell) => cell.innerText);
      const rows = Array.from(table.querySelectorAll("tbody tr"), (row) => ({
        height: row.getBoundingClientRect().height,
        rider: row.querySelector("a")!.textContent,
        action: row.querySelector("button")?.innerText.trim(),
      }));
      return { rows, clipped };
    });
  }

  test("1440 px: samme otte kolonner og handlinger, ingen afskæring eller højere rækker", async ({ page, browser }) => {
    const measure = async (target: Page, enabled: boolean) => {
      await target.setViewportSize({ width: 1440, height: 960 });
      await openLoaded(target, enabled);
      await expect(target.locator('[data-table-engine="tanstack"]')).toHaveCount(enabled ? 1 : 0);
      await expect(target.locator("tbody tr").first()).toContainText("Budkrig");
      await target.evaluate(() => document.fonts.ready);
      expect(await headerTexts(target)).toEqual(["Nation", "Rytter", "Status", "Sælger", "Vinder", "Bud", "Pris", "Tidspunkt", ...(enabled ? ["Se budkrigen"] : [])]);
      await captureTable(target, enabled);
      const measured = await measureCells(target);
      expect(measured.clipped).toEqual([]);
      expect(measured.rows).toHaveLength(PAGE_SIZE);
      return measured.rows;
    };
    const before = await measure(page, false);
    const second = await browser.newPage({ ...test.info().project.use });
    try {
      const after = await measure(second, true);
      for (const [i, row] of after.entries()) {
        expect(row.rider).toBe(before[i].rider);
        expect(row.action).toBe(before[i].action);
        expect(row.height, row.rider ?? "").toBeLessThanOrEqual(before[i].height);
      }
      if (process.env.AUCTION_HISTORY_SHOTS) {
        for (const rows of [before, after]) {
          const heights = rows.map(row => row.height);
          console.log("1440 px", rows.length, "rows", Math.min(...heights), Math.max(...heights));
        }
      }
      expect(after.some(row => row.height === 33 && row.action)).toBe(true);
    } finally {
      await second.close();
    }
  });

  test("1440 px: lange navne og beløb er hele på alle fem sprog", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    const data = buildHistory(34);
    data.auctions[0].rider.lastname = "van der Linden Andersen";
    data.auctions[0].current_price = 123456789;
    await openLoaded(page, true, {}, data);
    for (const lang of ["da", "en", "es", "fr", "nl"]) {
      await page.evaluate((locale) => sessionStorage.setItem("e2e_lang", locale), lang);
      await page.reload();
      await expect(page.locator('[data-table-engine="tanstack"] tbody tr')).toHaveCount(PAGE_SIZE);
      await expect(page.locator("tbody tr").first()).toContainText("van der Linden Andersen");
      const locale = JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/auctions.json`, import.meta.url), "utf8"));
      await expect(page.locator("tbody tr").first()).toContainText(locale.history.bidWar);
      await page.evaluate(() => document.fonts.ready);
      expect((await measureCells(page)).clipped, lang).toEqual([]);
    }
  });

  test("tændt kontakt: 26 px budknap i højre kant og hele holdnavne", async ({ page }) => {
    await openLoaded(page, true);
    const buttons = page.locator("tbody").getByRole("button", { name: "Se budkrigen" });
    expect(await buttons.count()).toBeGreaterThan(0);
    expect(Math.round((await buttons.first().boundingBox())!.height)).toBe(26);
    expect(await buttons.first().evaluate(b => b.closest("td") === b.closest("tr")?.lastElementChild)).toBe(true);
    await expect(page.getByRole("link", { name: LONG_TEAM_NAME }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Aktive auktioner" })).toHaveAttribute("href", "/auctions");
  });

  test("C3: én linje på computer og plads til sæsonvalg ved 1024 px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openLoaded(page, true);
    const controls = page.locator("[data-history-controls]");
    await expect(controls).toContainText("CZ$");
    expect((await controls.boundingBox())!.height).toBeLessThanOrEqual(46);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(controls.getByRole("combobox")).toBeVisible();
    await expect(controls.getByRole("button", { name: /Kolonner/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    const overlap = await page.locator("tbody tr").evaluateAll(rows => rows.some(row => {
      const cells = row.querySelectorAll("td");
      return cells[7].getBoundingClientRect().right > cells[8].getBoundingClientRect().left + 1;
    }));
    expect(overlap).toBe(false);
    await page.locator("tbody tr").first().getByRole("button", { name: "Se budkrigen" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("tændt kontakt: «Se budkrigen» åbner budkrigen", async ({ page }) => {
    await openLoaded(page, true);
    await page.locator("tbody").getByRole("button", { name: "Se budkrigen" }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("et sent svar på et gammelt valg vinder ikke over et nyere filter, og gamle rækker står ikke uden tegn på indlæsning", async ({ page }) => {
    let slow = false;
    await openLoaded(page, true, {
      // Rækkekald uden filter («Alle») svarer sent, når `slow` er sat.
      delay: (url) => (slow && isRowsRequest(url) && !url.includes("current_bidder_id=eq") && !url.includes("seller_team_id=eq") ? 1500 : 0),
    });
    slow = true;
    await page.getByRole("columnheader", { name: /^Pris/ }).getByRole("button").click();
    // Mens det hentes, står skelettet i stedet for de gamle rækker.
    await expect(page.locator('tbody [aria-busy="true"]')).toBeVisible();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(0);
    await filterButton(page, /^Købt/i).click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(WON.length);
    // Det sene svar på «Alle» lander nu; rækkerne skal stadig være de købte.
    await page.waitForTimeout(2000);
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(WON.length);
    const names = new Set(WON.map(riderName));
    for (const name of Object.keys(await rowTexts(page))) expect(names.has(name), name).toBe(true);
  });

  test("«Prøv igen» viser skelettet, ikke tom-teksten, mens der hentes", async ({ page }) => {
    let fail = true;
    let slow = false;
    await openHistory(page, true, { failRows: () => fail, delay: (url) => (slow && isRowsRequest(url) ? 1500 : 0) });
    const retry = page.getByRole("button", { name: DA.loadError.retry });
    await expect(retry).toBeVisible();
    fail = false;
    slow = true;
    await retry.click();
    await expect(page.locator('tbody [aria-busy="true"]')).toBeVisible();
    await expect(page.getByText(DA.history.emptyAll)).toHaveCount(0);
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    await expect(page.getByText(DA.history.emptyAll)).toHaveCount(0);
  });

  for (const tableSwitch of [false, true]) {
    test(`${tableSwitch ? "tændt" : "slukket"} kontakt: «Ingen bud» står ikke på en solgt rytter, selv når buddene ikke findes`, async ({ page }) => {
      // En solgt auktion har en vinder og dermed et bud, også hvis budrækken
      // mangler. Siden må kun skrive «Ingen bud» om auktioner uden vinder.
      const sold = HISTORY.auctions.filter((a) => a.current_bidder_id).map((a) => a.id);
      const stripped = { ...HISTORY, bids: HISTORY.bids.filter((b) => !sold.slice(0, 6).includes(b.auction_id)) };
      await openLoaded(page, tableSwitch, {}, stripped);
      const texts = await rowTexts(page);
      for (const a of bySortDefault(HISTORY.auctions).slice(0, PAGE_SIZE)) {
        expect(texts[riderName(a)].includes(DA.history.noBids), riderName(a)).toBe(!a.current_bidder_id);
      }
    });
  }

  test("«Ingen bud» står ikke på en solgt rytter, når bud-kaldet fejler", async ({ page }) => {
    await openLoaded(page, true, { bidsStatus: 500 });
    const texts = await rowTexts(page);
    const rows = bySortDefault(HISTORY.auctions).slice(0, PAGE_SIZE);
    for (const a of rows.filter((r) => r.current_bidder_id)) {
      expect(texts[riderName(a)], riderName(a)).not.toContain(DA.history.noBids);
      expect(texts[riderName(a)], riderName(a)).toContain(DA.history.viewBidWar);
    }
  });
});

test("sæsonvalg afgrænser både rækker og nøgletal og kan skifte til alle sæsoner", async ({page}) => {
  const data = buildHistory(34);
  const old = data.auctions.find(iBought)!;
  old.actual_end = "2026-09-30T23:59:59.000Z";
  await openLoaded(page, true, {}, data);
  const picker = page.getByRole("combobox", {name: "Sæson", exact: true});
  await expect(picker).toHaveValue("7");
  await expect(filterButton(page, /^Købt/i)).toContainText(`(${WON.length-1})`);
  await picker.selectOption("6");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText(riderName(old));
  await expect(filterButton(page, /^Købt/i)).toContainText("(1)");
  await picker.selectOption("all");
  await expect(filterButton(page, /^Købt/i)).toContainText(`(${WON.length})`);
  await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
});

test.describe("telefon", () => {
  test.skip(({ isMobile }) => !isMobile, "D-047 gælder telefonen");

  const snapshot = async (page: Page) => ({
    headers: await headerTexts(page),
    rows: await page.locator("tbody tr").count(),
    table: await page.locator("table").first().evaluate((table) => table.outerHTML.replace(/\s(id|for|aria-controls|aria-labelledby)="[^"]*"/g, "")),
    overflow: await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  });

  test("telefonens tabel er den samme med slukket og tændt kontakt", async ({ page, browser }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openLoaded(page, false);
    const off = await snapshot(page);
    await captureTable(page, false);
    expect(off.headers).toEqual(["Nation", "Rytter", "Pris", "Tid"]);
    expect(off.rows).toBe(PAGE_SIZE);
    expect(off.overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("button", { name: /Fuld tabel/i })).toBeVisible();

    const context = await browser.newContext({ ...test.info().project.use });
    const second = await context.newPage();
    try {
      await second.setViewportSize({ width: 390, height: 844 });
      await openLoaded(second, true);
      const on = await snapshot(second);
      await captureTable(second, true);
      expect(on.headers).toEqual(off.headers);
      expect(on.table).toBe(off.table);
      expect(on.overflow).toBeLessThanOrEqual(0);
      await expect(second.getByTestId("table-columns-open")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("390 px: et gemt valg af Bud overlever skift til tændt kontakt", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openLoaded(page, false);
    await page.getByRole("button", { name: "Kolonner", exact: true }).click();
    const bids = page.getByRole("dialog", { name: "Kolonner" }).getByRole("button", { name: "Bud", exact: true });
    await bids.click();
    await expect(bids).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: "Bud", exact: true })).toBeVisible();
    const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("cz:table-cols:v2:")));
    await expect.poll(async () => (await stored()).some(([, value]) => JSON.parse(value).includes("bids"))).toBe(true);
    const choice = await stored();
    const saved = await headerTexts(page);
    expect(saved).toContain("Bud");
    expect(saved).toHaveLength(4);
    await page.route("**/api/feature-flags", (route) => json(route, { flags: { tanstack_table_9074: true } }));
    await page.reload();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("cz-tanstack-table-9074"))).toBe("1");
    await expect.poll(() => headerTexts(page)).toEqual(saved);
    expect(await stored()).toEqual(choice);
    // Motorvalget er dækket særskilt fra start på computer.
  });

  test("på 360 og 390 px står hele «Se budkrigen»-knappen inden for tabellen", async ({ page }) => {
    await openLoaded(page, true);
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(300);
      const clip = await page.locator("table").first().evaluate((table) => {
        const frame = table.parentElement!.getBoundingClientRect();
        return Math.max(0, ...[...table.querySelectorAll("tbody button")].map((b) => b.getBoundingClientRect().right - frame.right));
      });
      expect(clip, `${width} px`).toBeLessThanOrEqual(0.5);
    }
  });
});

test.describe("tællere og beløb følger rækkerne", () => {
  for (const tableSwitch of [false, true]) {
    test(`${tableSwitch ? "tændt" : "slukket"} kontakt: et køb, der slutter, mens siden står åben, tæller med, når jeg skifter filter, og tallene hentes én gang`, async ({ page }) => {
      const data = buildHistory(34);
      // Tallenes forespørgsler (købt og solgt): afsluttede auktioner uden
      // rytter-felterne. Sidens øvrige auktionskald (aktive) tæller ikke med.
      const totalsCalls: string[] = [];
      page.on("request", (request) => {
        const url = request.url();
        if (request.method() === "GET" && url.includes("/rest/v1/auctions?") && url.includes("status=eq.completed") && !isRowsRequest(url)) totalsCalls.push(url);
      });
      await openLoaded(page, tableSwitch, {}, data);
      const won = data.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id).length;
      const boughtFilter = (n: number) => filterButton(page, new RegExp(`^${DA.history.badgeBought} \\(${n}\\)$`, "i"));
      await expect(boughtFilter(won)).toBeVisible();
      // Første hentning: én forespørgsel for købt og én for solgt, ikke to af hver.
      await expect.poll(() => totalsCalls.length).toBe(2);

      // Et køb, der sluttede efter siden blev åbnet (nyest af alle).
      const newest = data.auctions.map((a) => String(a.actual_end)).sort().at(-1)!;
      const template = data.auctions.find((a) => iBought(a) && a.seller_team_id)!;
      data.auctions.unshift({
        ...template,
        id: "auction-9447-late",
        actual_end: new Date(Date.parse(newest) + 60_000).toISOString(),
        rider: { ...template.rider, id: "rider-9447-late", firstname: "Late", lastname: "Buyer" },
      });

      await filterButton(page, /^Købt/i).click();
      await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(won + 1);
      await expect(page.getByRole("link", { name: "Late Buyer" })).toBeVisible();
      // Tallet i filteret følger rækkerne: én ny hentning af tallene.
      await expect(boughtFilter(won + 1)).toBeVisible();
      await expect.poll(() => totalsCalls.length).toBe(4);
    });
  }

  test("tændt kontakt: sideskift og sortering henter tallene én gang hver, også når sorteringen sender mig til side 1", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Sortering i overskrifterne er computerens");
    const totalsCalls: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (request.method() === "GET" && url.includes("/rest/v1/auctions?") && url.includes("status=eq.completed") && !isRowsRequest(url)) totalsCalls.push(url);
    });
    await openLoaded(page, true);
    await expect.poll(() => totalsCalls.length).toBe(2);
    await page.getByRole("button", { name: new RegExp(DA.history.next, "i") }).click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(HISTORY.auctions.length - PAGE_SIZE);
    await expect.poll(() => totalsCalls.length).toBe(4);
    // Sorteringen henter rækkerne for side 2 og straks for side 1; kun det
    // seneste svar henter tallene igen.
    await page.getByRole("columnheader", { name: /^Pris/ }).getByRole("button").click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    await expect.poll(() => totalsCalls.length).toBe(6);
    await page.waitForTimeout(1000);
    expect(totalsCalls.length).toBe(6);
  });
  /** Tallenes kald (købt og solgt), ikke rækkerne og ikke sidens aktive auktioner. */
  const countTotals = (page: Page) => {
    const calls: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (request.method() === "GET" && url.includes("/rest/v1/auctions?") && url.includes("status=eq.completed") && !isRowsRequest(url)) calls.push(url);
    });
    return calls;
  };
  /** Et køb, der sluttede efter siden blev åbnet (nyest af alle). */
  const addLatePurchase = (data: HistoryData) => {
    const newest = data.auctions.map((a) => String(a.actual_end)).sort().at(-1)!;
    const template = data.auctions.find((a) => iBought(a) && a.seller_team_id)!;
    data.auctions.unshift({
      ...template,
      id: "auction-9447-late",
      actual_end: new Date(Date.parse(newest) + 60_000).toISOString(),
      rider: { ...template.rider, id: "rider-9447-late", firstname: "Late", lastname: "Buyer" },
    });
  };
  const boughtFilter = (page: Page, n: number) => filterButton(page, new RegExp(`^${DA.history.badgeBought} \\(${n}\\)$`, "i"));

  test("hurtigt skift Alle, Købt, Alle: de seneste rækker henter tallene igen", async ({ page }) => {
    const data = buildHistory(34);
    const totalsCalls = countTotals(page);
    // Købts rækker svarer sent, så Alle overhaler dem.
    const slowWon = { on: false };
    await openLoaded(page, true, { delay: (url) => slowWon.on && isRowsRequest(url) && url.includes("current_bidder_id=eq.") ? 1500 : 0 }, data);
    const won = data.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id).length;
    await expect.poll(() => totalsCalls.length).toBe(2);
    addLatePurchase(data);
    slowWon.on = true;
    await filterButton(page, /^Købt/i).click();
    await filterButton(page, /^Alle/i).click();
    await expect(page.getByRole("link", { name: "Late Buyer" })).toBeVisible();
    await expect(boughtFilter(page, won + 1)).toBeVisible();
    await page.waitForTimeout(2000);
    // Kun det seneste svar (Alle) henter tallene; Købts sene svar kasseres.
    expect(totalsCalls.length).toBe(4);
  });

  test("første hentning af rækker fejler: «Prøv igen» henter også tallene igen", async ({ page }) => {
    const data = buildHistory(34);
    const totalsCalls = countTotals(page);
    const rowsFail = { on: true };
    await openHistory(page, true, { failRows: () => rowsFail.on }, data);
    const won = data.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id).length;
    const retry = page.getByRole("button", { name: DA.loadError.retry });
    await expect(retry).toBeVisible();
    await expect.poll(() => totalsCalls.length).toBe(2);
    addLatePurchase(data);
    rowsFail.on = false;
    await retry.click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    await expect(boughtFilter(page, won + 1)).toBeVisible();
    await expect.poll(() => totalsCalls.length).toBe(4);
  });

  for (const tableSwitch of [false, true]) {
    test(`${tableSwitch ? "tændt" : "slukket"} kontakt: fejler tallene efter et filterskift, bliver listen stående uden gamle tal, og «Prøv igen» henter kun tallene`, async ({ page }) => {
      const data = buildHistory(34);
      const totalsCalls = countTotals(page);
      const rowsCalls: string[] = [];
      page.on("request", (request) => { if (request.method() === "GET" && isRowsRequest(request.url())) rowsCalls.push(request.url()); });
      const totalsFail = { on: false };
      await openLoaded(page, tableSwitch, { failTotals: () => totalsFail.on }, data);
      const won = data.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id).length;
      await expect(boughtFilter(page, won)).toBeVisible();
      // Beløbene står på siden, før tallene fejler.
      await expect(page.getByText(DA.history.statSpent).first()).toBeVisible();
      addLatePurchase(data);
      totalsFail.on = true;
      await filterButton(page, /^Købt/i).click();
      const note = page.locator("[data-history-totals-error]");
      await expect(note).toBeVisible();
      // Tallenes egen fejltekst: listen står lige under, så sidens tekst om
      // auktionerne står ikke her.
      await expect(note).toContainText(DA.history.totalsError);
      await expect(page.getByText(DA.loadError.message)).toHaveCount(0);
      // Listen og filtrene står: rækkerne for Købt er hentet, også det sene køb.
      await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(won + 1);
      await expect(page.getByRole("link", { name: "Late Buyer" })).toBeVisible();
      await expect(filterButton(page, new RegExp(`^${DA.history.statBought}$`, "i"))).toBeVisible();
      // Ingen gamle tal: hverken antallet i filtrene eller beløbene.
      await expect(boughtFilter(page, won)).toHaveCount(0);
      await expect(page.getByText(DA.history.statSpent)).toHaveCount(0);
      await expect(page.getByText(DA.history.statEarned)).toHaveCount(0);
      // «Prøv igen» henter kun tallene, ikke rækkerne.
      const rowsBefore = rowsCalls.length;
      const totalsBefore = totalsCalls.length;
      totalsFail.on = false;
      await note.getByRole("button", { name: DA.loadError.retry }).click();
      await expect(boughtFilter(page, won + 1)).toBeVisible();
      await expect(note).toHaveCount(0);
      await expect(page.getByText(DA.history.statSpent).first()).toBeVisible();
      await expect.poll(() => totalsCalls.length).toBe(totalsBefore + 2);
      expect(rowsCalls.length).toBe(rowsBefore);
    });
  }

  test("fejler tallene ved første visning, viser siden sin fejlside som før", async ({ page }) => {
    await openHistory(page, true, { failTotals: () => true });
    await expect(page.getByText(DA.loadError.message)).toBeVisible();
    await expect(page.getByRole("button", { name: DA.loadError.retry })).toBeVisible();
    await expect(page.locator("[data-history-totals-error]")).toHaveCount(0);
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(0);
  });

  test("tallene fejler første gang, et køb slutter, «Prøv igen» på siden: både rækker og tal har købet med", async ({ page }) => {
    const data = buildHistory(34);
    const totalsFail = { on: true };
    await openHistory(page, true, { failTotals: () => totalsFail.on }, data);
    const won = data.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id).length;
    const retry = page.getByRole("button", { name: DA.loadError.retry });
    await expect(page.getByText(DA.loadError.message)).toBeVisible();
    addLatePurchase(data);
    totalsFail.on = false;
    await retry.click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    await expect(page.getByRole("link", { name: "Late Buyer" })).toBeVisible();
    await expect(boughtFilter(page, won + 1)).toBeVisible();
  });

  test("tallene fejler første gang, «Prøv igen», så slutter et køb, og jeg skifter til Købt: tallet følger med, og tallene hentes én gang", async ({ page }) => {
    const data = buildHistory(34);
    const totalsCalls = countTotals(page);
    const totalsFail = { on: true };
    await openHistory(page, true, { failTotals: () => totalsFail.on }, data);
    const won = data.auctions.filter((a) => a.current_bidder_id === OWN_TEAM.id).length;
    await expect(page.getByText(DA.loadError.message)).toBeVisible();
    totalsFail.on = false;
    await page.getByRole("button", { name: DA.loadError.retry }).click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(PAGE_SIZE);
    await expect(boughtFilter(page, won)).toBeVisible();
    await page.waitForTimeout(500);
    const before = totalsCalls.length;
    addLatePurchase(data);
    await filterButton(page, /^Købt/i).click();
    await expect(page.locator('tbody a[href^="/riders/"]')).toHaveCount(won + 1);
    await expect(boughtFilter(page, won + 1)).toBeVisible();
    await expect.poll(() => totalsCalls.length).toBe(before + 2);
    await page.waitForTimeout(1000);
    expect(totalsCalls.length).toBe(before + 2);
  });

  test("når jeg forlader siden, starter et sent svar ingen nye kald", async ({ page }) => {
    const data = buildHistory(34);
    const after: string[] = [];
    let left = false;
    page.on("request", (request) => {
      const url = request.url();
      if (!left || request.method() !== "GET") return;
      if (url.includes("/auction_bids") || (url.includes("/rest/v1/auctions?") && url.includes("status=eq.completed") && !isRowsRequest(url))) after.push(url);
    });
    const slow = { on: false };
    await openLoaded(page, true, { delay: (url) => slow.on && isRowsRequest(url) ? 1500 : 0 }, data);
    slow.on = true;
    await filterButton(page, /^Købt/i).click();
    // Forlad siden i appen (uden genindlæsning), mens rækkerne er på vej.
    left = true;
    await page.evaluate(() => {
      window.history.pushState({}, "", "/patch-notes");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page).toHaveURL(/\/patch-notes$/);
    await page.waitForTimeout(2500);
    expect(after).toEqual([]);
  });
});
