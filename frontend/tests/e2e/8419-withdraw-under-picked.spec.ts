// #8419 (ejervalg 31/12): Afmeld og Ryd udtagelse staar lige under de udtagne ryttere, ikke under hele holdet.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

const RACE = "/planning/workbench?race=wb-preview";

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

async function open(page: Page, { empty = false } = {}) {
  const on = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, async (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return json(route, body(new URL(route.request().url())));
  });
  await on("**/api/races/*/selection", (u) => ({ ...planningSelectionSeed(u.pathname.split("/").at(-2)!)!, ...(empty ? { selection: null } : {}) }));
  await on("**/api/races/selection/season**", () => (empty ? { ...PLANNING_SEASON_SEED, entries: PLANNING_SEASON_SEED.entries.filter((e) => e.raceId !== "wb-preview") } : PLANNING_SEASON_SEED));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T12:00:00Z`));
  await login(page);
  await page.goto(RACE);
  await expect(rows(page).nth(10)).toBeVisible();
}
const actions = (page: Page) => page.getByTestId("planning-squad-actions").locator("visible=true");
const rows = (page: Page) => page.getByTestId("planning-squad-row").locator("visible=true");
const top = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!.y;

test("knapperne står mellem de udtagne og resten, og kun ét sted", async ({ page }) => {
  await open(page);
  const picked = await rows(page).evaluateAll((all) => all.filter((r) => r.classList.contains("bg-cz-subtle")).length);
  expect(picked).toBeGreaterThan(0);
  const y = await top(actions(page));
  expect(y).toBeGreaterThan(await top(rows(page).nth(picked - 1)));
  expect(y).toBeLessThan(await top(rows(page).nth(picked)));
  await expect(actions(page).getByRole("button", { name: "Ryd udtagelse" })).toHaveAccessibleDescription(/holdet stiller ikke op i løbet/);
  await expect(page.getByTestId("planning-withdraw").locator("visible=true")).toHaveCount(1);
  // Raekken spaender praecis over de kolonner, der vises.
  expect(await actions(page).locator("td").evaluate((td) => (td as HTMLTableCellElement).colSpan - [...td.closest("table")!.querySelectorAll("thead th")].filter((th) => getComputedStyle(th).display !== "none").length)).toBe(0);
  // Raekken maa ikke goere tabellen bredere end kortet.
  expect(await page.getByTestId("planning-squad-table").locator("visible=true").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
});

test("en rytter, der lige er valgt, flytter ikke knapperne; Ryd udtagelse heller ikke", async ({ page }) => {
  await open(page);
  const count = await rows(page).count();
  const before = await actions(page).evaluate((e) => [...e.parentElement!.children].indexOf(e));
  await rows(page).first().getByRole("checkbox").locator("visible=true").first().click();
  const free = rows(page).filter({ hasText: "Ignacio Moreno" });
  await free.getByRole("checkbox").locator("visible=true").first().click();
  await expect(free.getByRole("checkbox").locator("visible=true").first()).toBeChecked();
  expect(await top(free)).toBeGreaterThan(await top(actions(page))); // bliver under knapperne, til truppen er gemt
  expect(await actions(page).evaluate((e) => [...e.parentElement!.children].indexOf(e))).toBe(before);
  await actions(page).getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(rows(page)).toHaveCount(count);
  expect(await actions(page).evaluate((e) => [...e.parentElement!.children].indexOf(e))).toBe(before);
});

test("uden udtagne står knapperne under tabellen som før", async ({ page }) => {
  await open(page, { empty: true });
  await expect(actions(page)).toHaveCount(0);
  expect(await top(page.getByTestId("planning-withdraw").locator("visible=true"))).toBeGreaterThan(await top(rows(page).last()));
});

test("sorteret efter Udtaget står knapperne under tabellen som før", async ({ page }) => {
  await open(page);
  const sort = page.getByTestId("planning-sort-picked").locator("visible=true");
  if (await sort.count()) await sort.click();
  else await page.getByTestId("planning-squad-table").getByRole("columnheader").first().getByRole("button").first().click();
  await expect(actions(page)).toHaveCount(0);
  await expect(page.getByTestId("planning-withdraw").locator("visible=true")).toBeVisible();
  expect(await top(page.getByTestId("planning-withdraw").locator("visible=true"))).toBeGreaterThan(await top(rows(page).last()));
});

// Ejervalg 1/1: Afmeld spoerger foerst, og siger til, naar noget ikke er gemt.
for (const change of [false, true]) {
  test(`Afmeld spørger først${change ? " og siger, at ugemte ændringer forsvinder" : ""}`, async ({ page }) => {
    let sent = 0;
    await open(page);
    await page.route("**/api/races/*/withdrawal", (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
      sent += 1;
      return json(route, { ok: true, withdrawn: true });
    });
    const first = rows(page).first().getByRole("checkbox").locator("visible=true").first();
    if (change) await first.click();
    const button = page.getByTestId("planning-withdraw").locator("visible=true");
    const dialog = page.getByRole("dialog", { name: "Vil du afmelde holdet?" });
    await button.click();
    await expect(dialog).toContainText("Holdet stiller ikke op i");
    await expect(dialog.getByText("De forsvinder")).toHaveCount(change ? 1 : 0);
    const safe = dialog.getByRole("button", { name: "Fortryd", exact: true });
    await expect(safe).toBeFocused();
    await safe.click();
    await expect(dialog).toHaveCount(0);
    // Escape er også et nej: intet er sendt eller tabt.
    await button.click();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeVisible();
    await expect(first).toBeChecked({ checked: !change });
    expect(sent).toBe(0);
    await button.click();
    await dialog.getByRole("button", { name: "Afmeld", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => sent).toBe(1);
  });
}
