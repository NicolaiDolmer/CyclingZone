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

/** Ord i tabelhovedet, der står på mere end én linje. */
const brokenHeaderWords = (page: Page) => page.getByRole("table", { name: "Rytterrangliste" }).evaluate((table) => {
  const broken: string[] = [];
  for (const th of table.querySelectorAll("thead th")) {
    const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      for (const match of node.data.matchAll(/[\p{L}\d']+/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return broken;
});

for (const width of [360, 390]) {
  test(`#9495 ingen overskrift på rytterranglisten brydes inde i et ord på ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route("**/api/rankings/riders?**", (route: Route) => {
      if (route.request().method() === "OPTIONS") return preflight(route);
      const params = new URL(route.request().url()).searchParams;
      if (params.has("top") || params.has("rider_ids")) return route.fallback();
      // Store præmiebeløb gør Tjent præmie bred, ligesom i spillet.
      return json(route, { data: SEED_RIDER_RANKINGS.slice(0, 2).map((row: object) => ({ ...row, prize_earned: 2_345_678 })) });
    });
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
    expect(await brokenHeaderWords(page)).toEqual([]);
    expect(await table.evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
  });
}
