import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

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
  await expect(page).toHaveURL(/\/planning\/workbench\?mode=month$/);
});

test("kalenderlinks bliver på den gamle side, når kontakten er slukket", async ({ page }) => {
  await setup(page, false);
  await page.goto("/planning?tab=calendar");
  await expect(page.getByRole("tab", { name: "Kalender" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name: "Prøv den nye planlægningsside" })).toBeVisible();
});

test("knappen til den nye side er væk, når den er standard", async ({ page }) => {
  await setup(page, true);
  await page.goto("/planning?tab=strategy");
  await expect(page.getByRole("tab", { name: "Strategi" })).toHaveAttribute("aria-selected", "true");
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
  await page.goto("/planning");
  await page.getByTestId("planning-race-row").filter({ hasText: "Tour de Preview" }).first().click();
  await page.getByTestId("planning-workbench").getByText("Formtop", { exact: true }).locator("visible=true").first().click();
  const rows = page.getByTestId("planning-peak-row");
  await expect(rows.filter({ hasText: /Formtop \d/ }).first()).toBeVisible();
  const caps = await rows.evaluateAll((els) => els.flatMap((el) => [...el.querySelectorAll("*")]).filter((el) => getComputedStyle(el).textTransform === "uppercase").length);
  expect(caps).toBe(0);
});
