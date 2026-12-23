// #9495: ingen overskrift på rytterranglisten brydes inde i et ord på en telefon.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { SEED_RIDER_RANKINGS } from "../../src/preview/seedData.js";

const preflight = (route: Route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()) });

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

const rankingTable = (page: Page) => page.getByRole("table").first();

/** Hvert ord i tabelhovedet, og hvor mange linjer det står på. */
const headerWordLines = (page: Page) => rankingTable(page).evaluate((table) => {
  const words: { word: string; lines: number }[] = [];
  for (const th of table.querySelectorAll("thead th")) {
    const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      for (const match of node.data.matchAll(/[\p{L}\d']+/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        words.push({ word: match[0], lines: lines.size });
      }
    }
  }
  return words;
});

/** Ord i tabelhovedet, der står på mere end én linje. */
const brokenHeaderWords = async (page: Page) => (await headerWordLines(page)).filter(({ lines }) => lines > 1).map(({ word }) => word);

const mockRanking = (page: Page) => page.route("**/api/rankings/riders?**", (route: Route) => {
  if (route.request().method() === "OPTIONS") return preflight(route);
  const params = new URL(route.request().url()).searchParams;
  if (params.has("top") || params.has("rider_ids")) return route.fallback();
  // Store præmiebeløb gør Tjent præmie bred, ligesom i spillet.
  return json(route, { data: SEED_RIDER_RANKINGS.slice(0, 2).map((row: object) => ({ ...row, prize_earned: 2_345_678 })) });
});

for (const width of [360, 390]) {
  test(`#9495 Sejre i alt og de andre standardoverskrifter brydes ikke inde i et ord på ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockRanking(page);
    await login(page);
    await page.goto("/standings?tab=riders");
    const table = page.getByRole("table", { name: "Rytterrangliste" });
    await expect(table.getByRole("columnheader", { name: "Sejre i alt", exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await brokenHeaderWords(page)).toEqual([]);
    expect(await table.evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    await page.getByRole("combobox", { name: "Visning", exact: true }).selectOption("wins");
    await expect(table.getByRole("columnheader", { name: "Klassikere", exact: true })).toBeVisible();
    // "Klassikere" stod med ét bogstav pr. linje her: kun "Sejre i alt" var rettet.
    expect(await brokenHeaderWords(page)).toEqual([]);
    expect(await table.evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
  });
}

// Tre lange overskrifter samtidig: ingen kolonne må skubbes ud over skærmen.
for (const lang of ["da", "nl", "fr"]) {
  test(`#9495 tre lange kolonner bliver inden for skærmen på 375 px (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 844 });
    await mockRanking(page);
    await login(page);
    await page.addInitScript((lng) => {
      window.localStorage.setItem("cz_lang", lng);
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key: string) {
        return key.startsWith("cz:table-cols:") ? JSON.stringify(["stage_wins", "gc_wins", "classic_wins"]) : read.call(this, key);
      };
    }, lang);
    await page.goto("/standings?tab=riders");
    const label = { da: "Klassikere", nl: "Klassiekers", fr: "Classiques" }[lang]!;
    const header = page.getByRole("columnheader", { name: label, exact: true });
    await expect(header).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await header.evaluate((node) => node.closest("table")!.getBoundingClientRect().right)).toBeLessThanOrEqual(375 - 16 + 1);
    expect(await brokenHeaderWords(page)).toEqual([]);
  });
}

// De længste overskrifter, en spiller kan vælge: et ord må stå på to linjer, aldrig flere.
for (const lang of ["da", "en", "nl", "fr", "es"]) {
  test(`#9495 de tre længste kolonner får højst to linjer pr. ord på 375 px (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 844 });
    await mockRanking(page);
    await login(page);
    await page.addInitScript((lng) => {
      window.localStorage.setItem("cz_lang", lng);
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key: string) {
        return key.startsWith("cz:table-cols:") ? JSON.stringify(["pts_wins", "mtn_wins", "young_wins"]) : read.call(this, key);
      };
    }, lang);
    await page.goto("/standings?tab=riders");
    await expect(rankingTable(page).getByRole("columnheader")).toHaveCount(4);
    await page.evaluate(() => document.fonts.ready);
    expect((await headerWordLines(page)).filter(({ lines }) => lines > 2)).toEqual([]);
    expect(await rankingTable(page).evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(375 - 16 + 1);
  });
}
