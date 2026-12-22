// #9447 · Skrivefelter uden zoom på iPhone og søgbart land i Rytterdatabasen.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { openRiders } from "./lib/riders-standard-table.ts";
import { riderSearchInput } from "./lib/riders-title-bar.ts";
import { corsHeaders, json } from "./fixtures.js";

const CODES = ["at", "be", "dk", "es", "fo", "fr", "nl", "no"];

async function open(page: Page, path = "/riders") {
  await openRiders(page, {}, path);
  await page.route("**/rest/v1/rider_nationality_codes*", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, CODES.map((nationality_code) => ({ nationality_code }))));
  await page.reload();
}

const country = (page: Page) => page.getByRole("combobox", { name: "Land", exact: true });
const code = (page: Page) => new URL(page.url()).searchParams.get("nationality_code");
// React Aria holder listen skjult, til den er placeret; vent til den ses og staar
// stille, foer der trykkes.
async function listShown(page: Page) {
  await expect.poll(() => page.getByRole("listbox").evaluate((list) => {
    const popover = list.parentElement!;
    return getComputedStyle(popover).opacity === "1" && popover.getAnimations().length === 0;
  })).toBe(true);
}
const touch = (page: Page) => page.evaluate(() => matchMedia("(pointer: coarse)").matches);

test("land kan søges med æøå, 'alle' står først, og adressen er som før", async ({ page }) => {
  await open(page);
  await expect(country(page)).toHaveValue("Alle lande");
  await country(page).click();
  const options = page.getByRole("option");
  await expect(options).toHaveCount(CODES.length + 1);
  await expect(options.first()).toHaveText("Alle lande");

  await country(page).pressSequentially("øst");
  await expect(options).toHaveText(["Østrig"]);
  await listShown(page);
  await options.first().click();
  await expect(country(page)).toHaveValue("Østrig");
  await expect.poll(() => code(page)).toBe("at");

  // Listen er lukket (også ud-toningen), før feltet trykkes igen.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await country(page).click();
  await listShown(page);
  // Østrig staar nederst: listen maa rulle til det, uden at siden ruller og lukker den.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole("option", { name: "Alle lande", exact: true }).click();
  await expect(country(page)).toHaveValue("Alle lande");
  await expect.poll(() => code(page)).toBeNull();
});

test("tastaturet alene: skriv, pil ned, Enter; Escape fortryder", async ({ page }) => {
  await open(page);
  await country(page).focus();
  await expect.poll(() => country(page).evaluate((el: HTMLInputElement) => el.selectionEnd)).toBe("Alle lande".length);
  await page.keyboard.type("faer");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(country(page)).toHaveValue("Færøerne");
  await expect.poll(() => code(page)).toBe("fo");

  await country(page).fill("zzzz");
  await expect(page.getByText("Ingen resultater fundet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(country(page)).toHaveValue("Færøerne");
  await expect.poll(() => code(page)).toBe("fo");
});

test("et land fra adressen står i feltet", async ({ page }) => {
  await open(page, "/riders?nationality_code=dk");
  await expect(country(page)).toHaveValue("Danmark");
  await expect.poll(() => code(page)).toBe("dk");
});

test("en kode med store bogstaver i adressen giver ikke landet to gange", async ({ page }) => {
  await open(page, "/riders?nationality_code=DK");
  await expect(country(page)).toHaveValue("Danmark");
  await country(page).click();
  await expect(page.getByRole("option", { name: "Danmark", exact: true })).toHaveCount(1);
});

test("feltet med fokus ligger ikke oven på det næste valg", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 360, height: 780 });
  await country(page).click();
  const field = (await country(page).boundingBox())!;
  const next = (await page.getByTestId("table-choices").locator("label:has(select)").filter({ visible: true }).first().boundingBox())!;
  expect(field.width).toBeGreaterThanOrEqual(44);
  expect(field.x + field.width).toBeLessThanOrEqual(next.x + 0.5);
});

test("berøringsskærm: mindst 16 px skrift og 44 px trykflader; computeren er uændret", async ({ page }) => {
  await open(page);
  const isTouch = await touch(page);
  const fontSize = (el: HTMLElement) => parseFloat(getComputedStyle(el).fontSize);
  await country(page).click();
  await listShown(page);
  const inputSize = await country(page).evaluate(fontSize);
  if (isTouch) {
    expect(inputSize).toBeGreaterThanOrEqual(16);
    expect((await country(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await page.getByRole("option").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  } else {
    expect(inputSize).toBeLessThan(16);
  }
  await page.keyboard.press("Escape");
  const searchSize = await (await riderSearchInput(page)).evaluate(fontSize);
  if (isTouch) expect(searchSize).toBeGreaterThanOrEqual(16);
  else expect(searchSize).toBeLessThan(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("åben liste består axe", async ({ page }) => {
  await open(page);
  await country(page).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  // aria-hidden-focus: mens listen er åben, skjuler React Aria alt udenfor for skærmlæsere (WAI-ARIA combobox).
  const results = await new AxeBuilder({ page })
    .include("[data-testid='table-title-bar']").include("[role='listbox']")
    .disableRules(["aria-hidden-focus"]).analyze();
  expect(results.violations).toEqual([]);
});
