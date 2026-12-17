// #9447 · Auktionshistorik på tabelstandarden (TASTE P25) bag kontakten
// `tanstack_table_9074`.
//
// Slukket: siden tegner den gamle DataTable gennem EngineDataTable.
// Tændt på computeren: tabellen tegnes af den fælles TanstackDataTable med
// standardens ramme, kolonneark og lave rækker.
// Telefonen (D-047) er ens med slukket og tændt kontakt.
// Auktionerne er opdigtede (9447-auction-history.fixture.ts).
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import type { Page, TestInfo } from "@playwright/test";
import { buildHistory, routeHistory } from "./9447-auction-history.fixture.ts";

const HISTORY = buildHistory(34);
const PAGE_SIZE = 30;

async function openHistory(page: Page, tableSwitch: boolean) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { tanstack_table_9074: tableSwitch } }));
  await routeHistory(page, HISTORY);
  await login(page);
  await page.goto("/auctions/history");
  await expect(page.locator("tbody tr")).toHaveCount(PAGE_SIZE);
}

const desktopOnly = (testInfo: TestInfo) => test.skip(testInfo.project.name !== "desktop-chromium", "standardens ramme gælder computeren");
const phoneOnly = (testInfo: TestInfo) => test.skip(testInfo.project.name === "desktop-chromium", "D-047 gælder telefonen");

const headerTexts = (page: Page) => page.locator("thead th").evaluateAll((ths) => ths.map((th) => (th.textContent ?? "").replace(/[\u2060↑↓]/g, "").trim()));
const firstNames = (page: Page, count = 2) => page.locator("tbody tr").evaluateAll(
  (rows, n) => rows.slice(0, n).map((row) => row.querySelector('a[href^="/riders/"]')?.textContent?.trim() ?? ""),
  count,
);

test.describe("computer", () => {
  test.beforeEach(async ({}, testInfo) => desktopOnly(testInfo));

  test("slukket kontakt: historikken tegner den gamle tabel uden standardens ramme", async ({ page }) => {
    await openHistory(page, false);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(page.locator("[data-table-frame]")).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
  });

  test("tændt kontakt: historikkens tabel tegnes af TanstackDataTable, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await openHistory(page, true);
    const engine = page.locator('[data-table-engine="tanstack"]');
    await expect(engine).toHaveCount(1);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(engine.locator('[data-table-frame="page"] table')).toHaveCount(1);
    expect(await page.locator("table").evaluateAll((tables) => tables.filter((table) => !table.closest('[data-table-engine="tanstack"]')).length)).toBe(0);
    await expect(engine.locator("tbody tr[data-row-index]")).toHaveCount(PAGE_SIZE);
    await expect(page.locator("[data-table-rail]")).toHaveCount(1);
  });

  test("tændt kontakt: sortering går gennem tabellens overskrifter", async ({ page }) => {
    await openHistory(page, true);
    const time = page.getByRole("columnheader", { name: /^Tidspunkt/ });
    const price = page.getByRole("columnheader", { name: /^Pris/ });
    await expect(time).toHaveAttribute("aria-sort", "descending");
    const before = await firstNames(page);
    await price.getByRole("button").click();
    await expect(price).toHaveAttribute("aria-sort", /ascending|descending/);
    await expect(time).not.toHaveAttribute("aria-sort", /ascending|descending/);
    await expect.poll(() => firstNames(page)).not.toEqual(before);
  });

  test("tændt kontakt: filteret Alle, Købt, Solgt er den fælles Segmented", async ({ page }) => {
    await openHistory(page, true);
    const filter = page.getByRole("group").filter({ has: page.getByRole("button", { name: /^Købt/ }) });
    await expect(filter.getByRole("button", { name: "Alle" })).toHaveAttribute("aria-pressed", "true");
    await filter.getByRole("button", { name: /^Købt/ }).click();
    await expect(page.locator("tbody tr")).toHaveCount(7);
    await expect(filter.getByRole("button", { name: /^Købt/ })).toHaveAttribute("aria-pressed", "true");
  });

  test("tændt kontakt: «Kolonner N/M» åbner kolonnearket; rytter og budkrig er låst", async ({ page }) => {
    await openHistory(page, true);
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

  test("tændt kontakt: lave rækker, 26 px knapper, holdnavne på én linje og «Se budkrigen» i sin egen kolonne", async ({ page }) => {
    await openHistory(page, true);
    const rows = await page.locator("tbody tr").evaluateAll((trs) => trs.slice(0, 10).map((tr) => Math.round(tr.getBoundingClientRect().height)));
    expect(new Set(rows).size).toBe(1);
    expect(rows[0]).toBeLessThanOrEqual(37);
    const buttons = page.locator("tbody").getByRole("button", { name: "Se budkrigen" });
    expect(await buttons.count()).toBeGreaterThan(0);
    expect(Math.round((await buttons.first().boundingBox())!.height)).toBe(26);
    // Knappen står i sin egen celle, ikke i navnecellen.
    expect(await buttons.first().evaluate((b) => b.closest("td")!.querySelector('a[href^="/riders/"]'))).toBeNull();
    // Holdnavne står på én linje (afkortet med fuldt navn i title).
    const teamHeights = await page.locator("tbody span[title]").evaluateAll((spans) => spans
      .filter((s) => s.querySelector('a[href^="/teams/"]'))
      .map((s) => Math.round(s.getBoundingClientRect().height)));
    expect(teamHeights.length).toBeGreaterThan(0);
    expect(Math.max(...teamHeights)).toBeLessThanOrEqual(24);
    // «Aktive auktioner» er én grå knap til de aktive auktioner.
    await expect(page.getByRole("link", { name: "Aktive auktioner" })).toHaveAttribute("href", "/auctions");
  });

  test("tændt kontakt: «Se budkrigen» åbner budkrigen", async ({ page }) => {
    await openHistory(page, true);
    await page.locator("tbody").getByRole("button", { name: "Se budkrigen" }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
});

test.describe("telefon", () => {
  test.beforeEach(async ({}, testInfo) => phoneOnly(testInfo));

  const snapshot = async (page: Page) => ({
    headers: await headerTexts(page),
    rows: await page.locator("tbody tr").count(),
    table: await page.locator("table").first().evaluate((table) => table.outerHTML.replace(/\s(id|for|aria-controls|aria-labelledby)="[^"]*"/g, "")),
    overflow: await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  });

  test("telefonens tabel er den samme med slukket og tændt kontakt", async ({ page, browser }) => {
    await openHistory(page, false);
    const off = await snapshot(page);
    expect(off.headers).toEqual(["Nation", "Rytter", "Pris", "Tid", "Budkrig"]);
    expect(off.rows).toBe(PAGE_SIZE);
    expect(off.overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("button", { name: /Fuld tabel/i })).toBeVisible();

    const context = await browser.newContext({ ...test.info().project.use });
    const second = await context.newPage();
    try {
      await openHistory(second, true);
      const on = await snapshot(second);
      expect(on.headers).toEqual(off.headers);
      expect(on.table).toBe(off.table);
      expect(on.overflow).toBeLessThanOrEqual(0);
      await expect(second.getByTestId("table-columns-open")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
