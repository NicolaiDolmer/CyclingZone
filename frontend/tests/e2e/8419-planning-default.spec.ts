import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: det, der skal være på plads, før den nye planlægningsside bliver standard for alle.
const NOW = new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`);
const race = (id: string, hours: number, tone: "warning" | "urgent") => ({
  id, name: "Omloop van de Denderstreek", hours_until: hours, tone, entry_count: 3, target_size: 6,
  deadline_at: new Date(NOW.getTime() + hours * 3_600_000).toISOString(),
});

async function setup(page: Page, v2Default: boolean, reminder?: { tone: string; races: ReturnType<typeof race>[] }) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: v2Default } }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  if (reminder) await answer("**/api/me/selection-reminder**", () => ({ enabled: true, count: reminder.races.length, window_hours: 36, urgent_hours: 24, ...reminder }));
  await page.clock.setFixedTime(NOW);
  await login(page);
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("kalenderlinks åbner Måned, når den nye side er standard", async ({ page }) => {
  await setup(page, true);
  await page.goto("/planning?tab=calendar");
  await expect(page.getByTestId("planning-workbench-page")).toHaveAttribute("data-mode", "month");
  await expect(page).toHaveURL(/\/planning\/workbench\?mode=month(&race=[\w-]+)?$/);
});

test("kalenderlinks bliver på den gamle side, når kontakten er slukket", async ({ page }) => {
  await setup(page, false);
  await page.goto("/planning?tab=calendar");
  await expect(page.getByRole("tab", { name: "Kalender" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name: "Prøv den nye planlægningsside" })).toBeVisible();
});

test("gamle links til Formplan åbner Sæson med Form, når den nye side er standard", async ({ page }) => {
  await setup(page, true);
  for (const link of ["/planner", "/planning?tab=form"]) {
    await page.goto(link);
    await expect(page.getByTestId("season-matrix-view")).toHaveAttribute("data-lens", "form");
    await expect(page.getByRole("tab", { name: "Kalender" })).toHaveCount(0);
  }
});

test("knappen til den nye side er væk, når den er standard", async ({ page }) => {
  await setup(page, true);
  await page.goto("/planning?tab=strategy");
  await expect(page.getByTestId("planning-strategy-page")).toBeVisible(); // sin egen side, uden de gamle faner
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Prøv den nye planlægningsside" })).toHaveCount(0);
});

for (const [name, tone, hours, text, cls] of [
  ["gul under 24 timer", "warning", 12, "næste frist om 12 t", "text-cz-warning"],
  ["neutral over 24 timer", "warning", 30, "næste frist om 30 t", null],
  ["rød, når holdet ikke stiller op", "urgent", 6, "Holdet stiller ikke op · om 6 t", "text-cz-danger"],
] as const) {
  test(`fristen står på sidehovedets ene linje: ${name} (#8339)`, async ({ page }) => {
    await setup(page, true, { tone, races: [race("wb-dender", hours, tone)] });
    await page.goto("/planning");
    const deadline = page.getByTestId("planning-head-deadline");
    await expect(deadline).toHaveText(text);
    if (cls) await expect(deadline).toHaveClass(new RegExp(cls));
    else await expect(deadline).not.toHaveClass(/text-cz-(warning|danger)/);
    await expect(page.locator("header").filter({ has: deadline }).locator("p")).toHaveText(new RegExp(`^Sæson \\d+ · \\d+ løb mangler en trup · ${text}$`));
  });
}

test("Formtop bruger almindelige bogstaver, ikke små versaler (TASTE)", async ({ page }) => {
  await setup(page, true);
  await page.route("**/api/peak-plans/board**", (route) => route.request().method() === "OPTIONS" ? route.fallback() : json(route, previewPeakBoard()));
  await page.goto("/planning?show=list");
  await page.getByTestId("planning-race-row").filter({ hasText: "Tour de Preview" }).first().click();
  await page.getByTestId("planning-workbench").getByText("Formtop", { exact: true }).locator("visible=true").first().click();
  const rows = page.getByTestId("planning-peak-row");
  await expect(rows.filter({ hasText: /Formtop \d/ }).first()).toBeVisible();
  const caps = await rows.evaluateAll((els) => els.flatMap((el) => [...el.querySelectorAll("*")]).filter((el) => getComputedStyle(el).textTransform === "uppercase").length);
  expect(caps).toBe(0);
});

// Ejerens valg 23/12: på telefonen åbner siden på det næste løb, med ét valg øverst.
test.describe("telefonens ene vælger", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!test.info().project.name.startsWith("mobile"), "kun telefon");
    await setup(page, true);
  });
  const modes = (page: Page) => page.locator('[data-tour="planning-modes"]');
  const nav = (page: Page) => page.getByTestId("planning-race-nav");

  test("siden åbner på løbet, pilene skifter løb, og valget huskes", async ({ page }) => {
    await page.goto("/planning/workbench");
    await expect(nav(page)).toBeVisible();
    await expect(page.getByTestId("planning-race-row")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const first = await page.getByTestId("planning-sheet-title").innerText();
    await nav(page).getByRole("button").last().click();
    await expect(page.getByTestId("planning-sheet-title")).not.toHaveText(first);
    await expect(page.getByTestId("planning-squad-row").first()).toBeVisible();

    await modes(page).getByRole("button", { name: "Liste" }).click();
    await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
    await expect(nav(page)).toHaveCount(0);
    await page.goto("/planning/workbench");
    await expect(modes(page).getByRole("button", { name: "Liste" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  });

  test("et link til et løb viser løbet, også når en anden visning er husket", async ({ page }) => {
    await page.goto("/planning/workbench");
    await modes(page).getByRole("button", { name: "Måned" }).click();
    await expect(page.getByTestId("planning-workbench-page")).toHaveAttribute("data-mode", "month");
    await page.goto("/planning/workbench?race=wb-dender");
    await expect(nav(page)).toContainText("Omloop van de Denderstreek");
  });

  test("en ugemt trup overlever en tur til Liste og Sæson", async ({ page }) => {
    await page.goto("/planning/workbench?race=wb-dender");
    await page.getByRole("button", { name: "Ryd udtagelse" }).click();
    await expect(page.getByTestId("planning-unsaved-marker")).toBeVisible();
    await modes(page).getByRole("button", { name: "Liste" }).click();
    await modes(page).getByRole("button", { name: "Sæson" }).click();
    await expect(page.getByTestId("planning-workbench-page")).toHaveAttribute("data-mode", "season");
    await modes(page).getByRole("button", { name: "Løb" }).click();
    await expect(page.getByTestId("planning-unsaved-marker")).toBeVisible();
    await expect(nav(page)).toContainText("Omloop van de Denderstreek");
  });
});
