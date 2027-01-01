// #8419 (ejer 1/1): Afmeld paa Fordel ryttere spoerger foerst, med samme vindue og tekst som under loebet.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const ROSTER = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `Rider ${i}`, primaryType: null, secondaryType: null, form: 50 + i, fatigue: 10, injured: false }));
const column = (id: string, name: string, riderIds: string[], day: number) => ({
  id, name, race_class: "ProSeries", race_type: "single", stages: 1, status: "scheduled", window: { start: day, end: day }, bindingWindow: { start: day, end: day }, game_day: day,
  size: { min: 6, max: 6 }, withdrawn: false, counts: { selected: riderIds.length, target: 6 }, riders: ROSTER,
  selection: { rider_ids: riderIds, captain_id: riderIds[0] ?? null, sprint_captain_id: null, hunter_id: null, is_auto_filled: false },
});

async function open(page: Page, { fails = false, slowTexts = false } = {}) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  const board = {
    enabled: true, race_v3_enabled: false, season: { id: "s1", number: 1 }, currentDay: 24, focusDay: 24,
    timeline: { totalDays: 60, currentDay: 24, days: Array.from({ length: 60 }, (_, i) => ({ day: i + 1, dateText: null, terrain: "flat", hasMyRace: i === 23 })) },
    columns: [column("race-a", "Hamburger Klassiker", ["r0", "r1"], 1), column("race-b", "La Corsa dei Due Mari", ["r2"], 2)], bindingMap: {},
  };
  const calls: string[] = [];
  await page.route("**/api/races/distribution**", (route) => (route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, board)));
  await page.route("**/api/races/*/withdrawal", (route) => {
    const method = route.request().method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    calls.push(`${method} ${id}`);
    if (fails) return route.fulfill({ status: 409, headers: corsHeaders(route.request()), contentType: "application/json", body: JSON.stringify({ error: "selection_race_started" }) });
    board.columns.find((c) => c.id === id)!.withdrawn = method === "POST";
    return json(route, { ok: true });
  });
  let sendTexts = () => {};
  if (slowTexts) {
    const wait = new Promise<void>((done) => { sendTexts = done; });
    await page.route("**/locales/*/planning.json**", async (route) => { await wait; await route.continue(); });
  }
  await login(page);
  await page.goto("/planning");
  const col = (id: string) => page.locator(`#race-col-${id}`);
  await expect(col("race-a")).toBeVisible();
  return { calls, col, dialog: page.getByRole("dialog"), sendTexts };
}

test("Afmeld spørger først; Fortryd og Escape ændrer intet", async ({ page }) => {
  const { calls, col, dialog } = await open(page);
  const withdraw = col("race-a").getByRole("button", { name: "Afmeld", exact: true });
  await withdraw.click();
  await expect(dialog).toContainText("Vil du afmelde holdet?");
  await expect(dialog).toContainText("Holdet stiller ikke op i Hamburger Klassiker.");
  await expect(dialog).not.toContainText("ikke er gemt");
  await expect(dialog.getByRole("button", { name: "Fortryd" })).toBeFocused();
  await dialog.getByRole("button", { name: "Fortryd" }).click();
  await expect(dialog).toHaveCount(0);
  await withdraw.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(withdraw).toBeVisible();
  expect(calls).toEqual([]);
});

test("et ja afmelder kun det løb, der blev spurgt om, og gen-deltag spørger ikke", async ({ page }) => {
  const { calls, col, dialog } = await open(page);
  await col("race-b").getByRole("button", { name: "Afmeld", exact: true }).click();
  await expect(dialog).toContainText("La Corsa dei Due Mari");
  await dialog.getByRole("button", { name: "Afmeld", exact: true }).click();
  const reenter = col("race-b").getByRole("button", { name: /deltag/i });
  await expect(reenter).toBeVisible();
  await expect(col("race-a").getByRole("button", { name: "Afmeld", exact: true })).toBeVisible();
  await reenter.click();
  await expect(col("race-b").getByRole("button", { name: "Afmeld", exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(calls).toEqual(["POST race-b", "DELETE race-b"]);
});

test("ændringer, der ikke er gemt, nævnes kun ved det løb, de hører til", async ({ page }) => {
  const { col, dialog } = await open(page);
  await col("race-a").getByRole("button", { name: "Ryd udtagelse" }).click();
  await col("race-b").getByRole("button", { name: "Afmeld", exact: true }).click();
  await expect(dialog).not.toContainText("ikke er gemt");
  await dialog.getByRole("button", { name: "Fortryd" }).click();
  await col("race-a").getByRole("button", { name: "Afmeld", exact: true }).click();
  await expect(dialog).toContainText("Du har ændringer i løbet, der ikke er gemt. De forsvinder.");
});

test("fejler afmeldingen, siges det, og ændringerne bliver", async ({ page }) => {
  const { calls, col, dialog } = await open(page, { fails: true });
  await col("race-a").getByRole("button", { name: "Ryd udtagelse" }).click();
  await col("race-a").getByRole("button", { name: "Afmeld", exact: true }).click();
  await dialog.getByRole("button", { name: "Afmeld", exact: true }).click();
  await expect(page.getByTestId("race-hub-board").getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("race-hub-board").getByRole("button", { name: /^Gem/ })).toBeVisible();
  expect(calls).toEqual(["POST race-a"]);
});

test("er teksterne ikke hentet endnu, venter vinduet på dem og viser aldrig rå nøgler", async ({ page }) => {
  const { calls, col, dialog, sendTexts } = await open(page, { slowTexts: true });
  await col("race-a").getByRole("button", { name: "Afmeld", exact: true }).click();
  await page.waitForTimeout(400);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("withdrawAsk");
  sendTexts();
  await expect(dialog).toContainText("Vil du afmelde holdet?");
  expect(calls).toEqual([]);
});
