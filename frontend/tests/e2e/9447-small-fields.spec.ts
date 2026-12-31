// #9447 · iPhone zoomer ind, når et felt med skrift under 16 px får fokus. Reglen står ét sted
// (index.css) og gælder alle felter på berøringsskærme. Kun opdigtede prøvedata.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

const PAGES = [
  "/dashboard", "/finance", "/transfers", "/watchlist", "/scouting", "/training", "/team?tab=results",
  "/planning?view=season", "/planning?tab=form", "/races/race-e2e-1", "/auctions/history", "/riders",
];

// Skriftklasserne på de små felter i spillet i dag.
const SMALL = ["text-2xs", "text-xs", "text-[12px]", "text-[12.5px]", "text-[13px]", "text-sm"];

const touch = (page: Page) => page.evaluate(() => matchMedia("(pointer: coarse)").matches);

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
});

test("alle slags felter har 16 px skrift på berøring og er uændrede på computer", async ({ page }) => {
  const sizes = await page.evaluate((classes) => classes.flatMap((name) =>
    ["input", "select", "textarea"].map((tag) => {
      const box = document.createElement("div");
      const field = document.createElement(tag);
      const text = document.createElement("span");
      field.className = text.className = name;
      box.append(field, text);
      document.body.append(box);
      const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
      const row = { field: `${tag}.${name}`, size: size(field), text: size(text) };
      box.remove();
      return row;
    })), SMALL);
  expect(sizes.every((row) => row.text < 16)).toBe(true);
  const isTouch = await touch(page);
  for (const row of sizes) expect.soft(row.size, row.field).toBe(isTouch ? 16 : row.text);
});

test("siderne har ingen felter under 16 px på berøring og bliver ikke bredere", async ({ page }) => {
  test.skip(!(await touch(page)), "kun berøringsskærme");
  test.setTimeout(90_000);
  let seen = 0;
  for (const path of PAGES) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const { fields, overflow } = await page.evaluate(() => ({
      fields: [...document.querySelectorAll<HTMLElement>("input, select, textarea")]
        .filter((el) => el.checkVisibility() && !el.matches("[type=checkbox], [type=radio], [type=range], [type=file]"))
        .map((el) => ({ name: el.getAttribute("aria-label") ?? el.id ?? el.tagName, size: parseFloat(getComputedStyle(el).fontSize) })),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    seen += fields.length;
    expect.soft(fields.filter((field) => field.size < 16), path).toEqual([]);
    expect.soft(overflow, `${path} ruller sidelæns`).toBeLessThanOrEqual(0);
  }
  expect(seen).toBeGreaterThan(5);
});

test("træningens vælgere har plads til den større skrift på 360 px", async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("mobile"), "kun berøringsskærme");
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/training");
  const tools = page.getByTestId("r5-mobile-tools");
  await expect(tools).toBeVisible();
  const outside = await tools.evaluate((row) => {
    const right = row.getBoundingClientRect().right;
    return [...row.querySelectorAll("select, button")].filter((el) => el.getBoundingClientRect().right > right).map((el) => el.textContent?.slice(0, 20));
  });
  expect.soft(outside, "knapper uden for kortet").toEqual([]);
  // Bogstaver som g og p skæres af, hvis linjen er lavere end skriften.
  const cut = await page.locator("select").evaluateAll((els) => els.filter((el) => getComputedStyle(el).appearance === "none" && el.getClientRects().length > 0 && getComputedStyle(el).opacity !== "0")
    .map((el) => { const s = getComputedStyle(el); return { name: el.getAttribute("aria-label"), room: el.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom), need: parseFloat(s.fontSize) * 1.25 }; })
    .filter((f) => f.room < f.need));
  expect.soft(cut, "afskåret tekst").toEqual([]);
});

test("hvor teksten tegnes i lille skrift oven på feltet, viser den det valgte", async ({ page }) => {
  test.skip(!(await touch(page)), "kun berøringsskærme");
  for (const width of [360, 820, 1180]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/training");
    const drawn = page.locator("[data-small-select-text]:visible");
    await expect(drawn.first()).toBeVisible();
    const rows = await drawn.evaluateAll((all) => all.map((el) => {
      const field = el.parentElement!.querySelector("select")!;
      const css = getComputedStyle(field);
      return { shown: el.textContent, chosen: field.selectedOptions[0]?.textContent, size: parseFloat(css.fontSize), color: css.color, small: getComputedStyle(el).fontSize };
    }));
    for (const row of rows) expect.soft(row, `${width}`).toMatchObject({ shown: row.chosen, size: 16, color: "rgba(0, 0, 0, 0)", small: "12px" });
  }
});

test("formplanens valgte løb vises i samme størrelse som før, og menuen under er 16 px på berøring", async ({ page }) => {
  await page.goto("/planning?tab=form");
  const field = page.getByRole("combobox", { name: /Peak target for|Peak-mål for/ }).first();
  await expect(field).toBeVisible();
  // #8419: det valgte løb tegnes af siden selv, og selve menuen ligger usynligt oven på.
  const label = field.locator("xpath=preceding-sibling::span[1]");
  await expect(label).toBeVisible();
  const chosen = await field.evaluate((el: HTMLSelectElement) => el.selectedOptions[0].textContent ?? "");
  await expect(label).toHaveText(chosen);
  expect(await label.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(12.5);
  if (await touch(page)) expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(16);
});
