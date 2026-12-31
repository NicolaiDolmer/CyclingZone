import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: vælger spilleren en Sprinter, viger en kaptajn, som siden selv har valgt. Spillerens egen bliver.
const LINE = "Sprinteren er holdets leder. Du behøver ingen kaptajn.";
const isPhone = () => test.info().project.name.startsWith("mobile");

async function open(page: Page, sprintLeaderAllowed = true) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  const answer = (pattern: string, body: unknown) => page.route(pattern, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() !== "GET") return json(route, { ok: true });
    return json(route, body);
  });
  await answer("**/api/feature-flags**", { flags: { planning_workbench: true, planning_v2_default_8419: true } });
  await answer("**/api/races/selection/season**", PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", { ...planningSelectionSeed("wb-preview"), sprint_leader_allowed: sprintLeaderAllowed });
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto("/planning/workbench?race=wb-preview");
  await expect(role(page, "Nebiyu Berhane")).toHaveValue("captain");
}

const role = (page: Page, name: string) => page.getByRole("combobox", { name: `Rolle for ${name}` }).locator("visible=true");
const roles = (page: Page) => page.getByRole("combobox", { name: /^Rolle for/ }).locator("visible=true").evaluateAll((els) => els.map((el) => (el as HTMLSelectElement).value));
const line = (page: Page) => page.getByText(LINE).locator("visible=true");

test("sidens egen kaptajn forsvinder, når spilleren vælger en Sprinter, og truppen gemmes uden kaptajn", async ({ page }) => {
  await open(page);
  await role(page, "Nebiyu Berhane").selectOption("rider");
  await expect.poll(() => roles(page)).toContain("captain"); // siden valgte selv en ny
  await expect(line(page)).toHaveCount(0);
  await role(page, "Nebiyu Berhane").selectOption("sprint_captain");
  await expect.poll(() => roles(page)).not.toContain("captain");
  await expect(line(page).first()).toBeVisible();
  if (isPhone()) {
    const first = (await page.getByTestId("planning-squad-row").first().boundingBox())!;
    expect((await line(page).first().boundingBox())!.y).toBeLessThan(first.y);
    // Linjen spaender praecis over de kolonner, telefonen viser.
    const row = page.getByTestId("planning-sprinter-leads").locator("td");
    expect(await row.evaluate((td) => (td as HTMLTableCellElement).colSpan - [...td.closest("table")!.querySelectorAll("thead th")].filter((th) => getComputedStyle(th).display !== "none").length)).toBe(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const sent = page.waitForRequest((r) => r.method() === "PUT" && r.url().endsWith("/selection"));
  await page.getByRole("button", { name: "Gem trup" }).locator("visible=true").first().click();
  expect((await sent).postDataJSON()).toMatchObject({ captain_id: null, sprint_captain_id: "wb-r01" });
});

test("en kaptajn, spilleren selv har valgt eller gemt, bliver stående", async ({ page }) => {
  await open(page);
  await role(page, "Axel Andersson").selectOption("sprint_captain");
  await expect(role(page, "Nebiyu Berhane")).toHaveValue("captain"); // gemt
  await role(page, "Nebiyu Berhane").selectOption("rider");
  await role(page, "Axel Andersson").selectOption("rider"); // nu vælger siden en
  await expect.poll(() => roles(page)).toContain("captain");
  await role(page, "Robbe Bos").selectOption("captain"); // spillerens eget valg
  await role(page, "Axel Andersson").selectOption("sprint_captain");
  await expect(role(page, "Robbe Bos")).toHaveValue("captain");
  await expect(line(page)).toHaveCount(0);
});

test("løb, der kræver en kaptajn, er som i dag", async ({ page }) => {
  await open(page, false);
  await role(page, "Nebiyu Berhane").selectOption("rider");
  await role(page, "Nebiyu Berhane").selectOption("sprint_captain");
  await expect.poll(() => roles(page)).toContain("captain");
  await expect(line(page)).toHaveCount(0);
});

test("har holdet en delt kaptajn, bliver kaptajnen, og truppen kan gemmes", async ({ page }) => {
  await open(page);
  await role(page, "Nebiyu Berhane").selectOption("rider");
  await expect.poll(() => roles(page)).toContain("captain");
  await role(page, "Axel Andersson").selectOption("co_captain");
  await role(page, "Nebiyu Berhane").selectOption("sprint_captain");
  await expect.poll(() => roles(page)).toContain("captain");
  await expect(line(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Gem trup" }).locator("visible=true").first()).toBeEnabled();
});

test("Sprinter først og delt kaptajn bagefter: siden vælger en kaptajn, og truppen kan gemmes", async ({ page }) => {
  await open(page);
  await role(page, "Nebiyu Berhane").selectOption("rider");
  await role(page, "Nebiyu Berhane").selectOption("sprint_captain");
  await expect.poll(() => roles(page)).not.toContain("captain");
  await role(page, "Axel Andersson").selectOption("co_captain");
  await expect.poll(() => roles(page)).toContain("captain");
  await expect(role(page, "Axel Andersson")).toHaveValue("co_captain");
  await expect(role(page, "Nebiyu Berhane")).toHaveValue("sprint_captain");
  await expect(line(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Gem trup" }).locator("visible=true").first()).toBeEnabled();
});
