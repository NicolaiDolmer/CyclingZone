// #9329 · Mit holds trup på den fælles tabel (TASTE P25, variant B) bag kontakten
// `table_team_9329`. Slukket er tabellen den samme som i dag, og telefonen er den samme
// i begge tilfælde (ejer 23/12).
import { expect, test } from "./e2e-base.js";
import type { Page } from "@playwright/test";
import { ABILITY_KEYS } from "../../src/lib/generated/abilityRegistry.js";
import { ASKING_PRICE, CURRENT_BID, LISTED, ON_AUCTION, SQUAD, openSquad } from "./9329-squad-table.fixture.ts";

const standard = (page: Page) => page.locator('[data-table-engine="standard"]');
const rows = (page: Page) => page.locator("main table tbody tr");
const row = (page: Page, r: { firstname: string; lastname: string }) => rows(page).filter({ has: page.getByRole("link", { name: `${r.firstname} ${r.lastname}`, exact: true }) }).first();
const headKeys = (page: Page) => standard(page).locator("thead th").evaluateAll((ths) => ths.map((th) => (th as HTMLElement).dataset.colKey));
const amount = (n: number) => n.toLocaleString("da-DK");
const ABILITIES = [...ABILITY_KEYS] as string[];
const LEADING = ["nation", "name", "rating", "best_role", "potential", "prognosis", "type", "age", "value", "salary", "contract", "badges", "popularity"];

/** Afkortet tekst eller noget, der stikker ud af sin celle. */
const clipped = (page: Page) => standard(page).locator("table").evaluate((el) => [...el.querySelectorAll("th, td")]
  .filter((cell) => cell.clientWidth > 0 && cell.scrollWidth > cell.clientWidth + 1)
  .map((cell) => cell.textContent));

test.describe("computer", () => {
  test.skip(({ isMobile }) => isMobile, "standardens form gælder computeren");

  test("slukket kontakt: tabellen er dagens", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: false });
    await expect(standard(page)).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(SQUAD.length);
    await expect(page.locator("main thead th:visible")).toHaveCount(13);
    await expect(page.locator("main tfoot")).toContainText("CZ$");
  });

  test("tændt: standardens rækkefølge med alle evner sidst, og hver række er 33 px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await expect(standard(page)).toHaveAttribute("data-table-form", "table");
    expect(await headKeys(page)).toEqual([...LEADING, ...ABILITIES, "action"]);
    const heights = await rows(page).evaluateAll((trs) => [...new Set(trs.map((tr) => Math.round(tr.getBoundingClientRect().height * 10) / 10))]);
    expect(heights).toEqual([33]);
    expect(await clipped(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("1440 px: kontrakten og «Sælg / Auktion» ses uden vandret rul", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    const action = (await page.getByRole("button", { name: "Sælg / Auktion" }).first().boundingBox())!;
    const contract = (await standard(page).locator('th[data-col-key="contract"]').boundingBox())!;
    const frame = (await standard(page).boundingBox())!;
    expect(action.x + action.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(action.height).toBe(26);
    expect(contract.x + contract.width).toBeLessThanOrEqual(action.x);
  });

  test("statusmærkerne står på én linje med pris, bud og udløb, og tallene er rene", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await expect(row(page, LISTED).getByRole("link", { name: /LISTE/i })).toContainText(amount(ASKING_PRICE));
    await expect(row(page, ON_AUCTION).getByRole("link", { name: /AUK/i })).toContainText(amount(CURRENT_BID));
    await expect(row(page, SQUAD[2]).getByText("UDLØB", { exact: true })).toBeVisible();
    await expect(row(page, SQUAD[3]).getByText("UD", { exact: true })).toBeVisible();
    const dot = (await row(page, SQUAD[3]).getByTestId("squad-outgoing-dot").boundingBox())!;
    expect([dot.width, dot.height], "prikken ved navnet er synlig").toEqual([8, 8]);
    await expect(rows(page).filter({ hasText: "CZ$" })).toHaveCount(0);
  });

  test("sumlinjen har alder, værdi og løn under deres egne kolonner", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    const foot = standard(page).locator("tfoot");
    await expect(foot).toContainText(`${SQUAD.length} ryttere`);
    const sum = (key: "market_value" | "salary") => SQUAD.reduce((total, r) => total + Number(r[key]), 0);
    for (const [key, text] of [["value", `${amount(sum("market_value"))} CZ$`], ["salary", `${amount(sum("salary"))} CZ$`], ["age", " år"]] as const) {
      const cell = foot.locator("td, th").filter({ hasText: text }).last();
      const under = (await cell.boundingBox())!;
      const head = (await standard(page).locator(`th[data-col-key="${key}"]`).boundingBox())!;
      expect(Math.abs(under.x + under.width - head.x - head.width), key).toBeLessThanOrEqual(1);
    }
    // Summen følger gruppefilteret.
    await page.getByTestId("squad-group-filter").getByRole("button", { name: /^Senior/ }).click();
    await expect(foot).toContainText("5 ryttere");
  });

  test("grupperne, næste sæson og Overblik/Evner virker som i dag", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    const groups = page.getByTestId("squad-group-filter").getByRole("button");
    await expect(groups).toHaveCount(3);
    await groups.nth(0).click();
    await expect(rows(page)).toHaveCount(5);
    await groups.nth(0).click();
    await page.getByRole("button", { name: /^Næste sæson/ }).click();
    await expect(page.getByRole("link", { name: "Bonaventure Alexander Kommende" })).toBeVisible();
    expect(await clipped(page), "også et meget langt navn står helt").toEqual([]);

    await page.getByRole("button", { name: "Evner", exact: true }).click();
    await expect.poll(() => headKeys(page)).toEqual(["nation", "name", "rating", "best_role", "type", ...ABILITIES]);
    // Rulleområdet er tabellens egen ramme, og skinnen er kun der, når der er noget at rulle til.
    await expect.poll(() => standard(page).locator("table").evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth), "alle evner uden vandret rul").toBeLessThanOrEqual(1);
    await expect(standard(page).locator("[data-table-rail]")).toHaveCount(0);
    await page.getByRole("button", { name: "Overblik", exact: true }).click();
    await expect.poll(() => headKeys(page)).toEqual([...LEADING, ...ABILITIES, "action"]);
  });

  test("spillerens egen rækkefølge er den samme efter et besøg i Evner", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true, prefs: { table_column_order_team: "value,rating", table_hidden_columns_team: "salary" } });
    const own = await headKeys(page);
    expect(own.indexOf("value")).toBeLessThan(own.indexOf("rating"));
    expect(own).not.toContain("salary");
    await page.getByRole("button", { name: "Evner", exact: true }).click();
    await expect.poll(() => headKeys(page)).not.toContain("value");
    await page.getByRole("button", { name: "Overblik", exact: true }).click();
    await expect.poll(() => headKeys(page)).toEqual(own);
  });

  test("rækken åbner rytteren, knappen åbner salget, og sorteringen står i adressen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await standard(page).locator('th[data-col-key="value"] button').click();
    await expect(page).toHaveURL(/sort=value/);
    await page.getByRole("button", { name: "Sælg / Auktion" }).first().click();
    await expect(page).toHaveURL(/\/team/);
    await expect(page.getByRole("tab", { name: "Transferliste" }).or(page.getByRole("button", { name: "Transferliste" })).first()).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("1920 px: evnerne ses uden at skifte visning, på alle fem sprog uden afkortet tekst", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openSquad(page, { tableSwitch: true });
    const seen = await standard(page).evaluate((el) => {
      const action = el.querySelector('th[data-col-key="action"]')!.getBoundingClientRect().left;
      return [...el.querySelectorAll('th[data-col-slot="abilities"]')].filter((th) => th.getBoundingClientRect().right <= action + 1).length;
    });
    test.info().annotations.push({ type: "evner synlige ved 1920 px", description: String(seen) });
    expect(seen).toBeGreaterThanOrEqual(5);
    for (const lang of ["en", "es", "fr", "nl"]) {
      await page.evaluate((l) => sessionStorage.setItem("e2e_lang", l), lang);
      await page.goto("/team");
      await expect(rows(page)).toHaveCount(SQUAD.length);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await page.evaluate(() => document.fonts.ready);
      expect(await clipped(page), lang).toEqual([]);
      expect(await rows(page).evaluateAll((trs) => Math.max(...trs.map((tr) => tr.getBoundingClientRect().height))), lang).toBeLessThanOrEqual(33.1);
    }
  });
});

test("telefon 390 px: præcis den samme tabel med slukket og tændt kontakt", async ({ page, isMobile, browser }, testInfo) => {
  test.skip(!isMobile, "telefonens tabel");
  const look = async (target: Page, tableSwitch: boolean) => {
    await target.setViewportSize({ width: 390, height: 844 });
    await openSquad(target, { tableSwitch });
    await expect(standard(target)).toHaveCount(0);
    return target.locator("main").evaluate((main) => {
      const table = main.querySelector("table")!;
      const cells = [...table.querySelectorAll("th, td")].map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width), Math.round(b.height)].join("/"); });
      return { text: (main as HTMLElement).innerText.replace(/\d+t \d+m|\d+m \d+s/g, ""), cells };
    });
  };
  const off = await look(page, false);
  const context = await browser.newContext({ ...testInfo.project.use });
  const on = await look(await context.newPage(), true);
  await context.close();
  expect(on).toEqual(off);
});
