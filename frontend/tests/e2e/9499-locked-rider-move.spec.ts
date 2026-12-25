import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, RIDERS, stabilizePage } from "./fixtures.js";
import { wantsObject } from "../../src/preview/mockHandlers.js";

// Klokkeslættene følger spillerens ur (#9090), og prøverne forventer dansk tid; GitHub kører i UTC.
test.use({ timezoneId: "Europe/Copenhagen" });

// #9499: en rytter låst af "Træn nu" beholder sin plads i dagens løb, og flyt-dialogen
// nævner de løb, en fri rytter mister. Kører på dansk (stabilizePage).
const LOCK_PARAMS = { rider: "Ada Pedersen", race: "Tour du Léman", time: "15:00" };
const OWN = RIDERS.find((r: { id: string }) => r.id === "rider-1") as Record<string, unknown> & { id: string };
const RIDER = { ...OWN, birthdate: "2007-04-12", squad: "senior", is_academy: false };

async function api(page: Page, pattern: string, status: number, body: unknown) {
  await page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({ status, headers: corsHeaders(request), contentType: "application/json", body: JSON.stringify(body) });
  });
}

async function openProfile(page: Page) {
  await page.route("**/rest/v1/riders**", (route: Route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET" || !/[?&]id=eq\.rider-1/.test(url)) return route.fallback();
    return json(route, wantsObject(route.request().headers().accept || "") ? RIDER : [RIDER]);
  });
  await login(page);
  await page.goto("/riders/rider-1");
}

async function shot(page: Page, name: string) {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${test.info().project.name}.png` });
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await api(page, "**/api/riders/*/academy-demote-quote**", 200, {
    currentSalary: 17000, newSalary: 17000, keepsContract: true, racesCleared: 2, racesOngoing: 0, targetSquad: "u23", squadUsed: 1, squadMax: 30,
  });
});

test("låst rytter: dialogen siger hvorfor og hvornår, og knappen er spærret (#9499)", async ({ page }) => {
  await api(page, "**/api/riders/*/move-race-impact**", 200, {
    locked: { errorCode: "rider_locked_for_race_move", errorParams: LOCK_PARAMS }, minRiders: 6, races: [],
  });
  await openProfile(page);
  await page.getByTestId("move-squad-button").click();
  const dialog = page.getByTestId("move-squad-dialog");
  await expect(dialog.getByTestId("move-locked")).toHaveText(
    "Ada Pedersen kører Tour du Léman i dag kl. 15:00 og er låst, fordi du har trykket på Træn nu. Du kan flytte rytteren, når løbet er slut.");
  await expect(dialog.getByTestId("move-squad-confirm")).toBeDisabled();
  await expect(dialog.getByTestId("move-lost-races")).toHaveCount(0);
  await dialog.getByTestId("move-locked").scrollIntoViewIfNeeded();
  await shot(page, "laast");
});

test("fri rytter: løb, starttid og for få ryttere nævnes, og flytning er tilladt (#9499)", async ({ page }) => {
  await api(page, "**/api/riders/*/move-race-impact**", 200, {
    locked: null, minRiders: 6, races: [
      { raceId: "a", name: "Tour du Léman", startsAt: "2026-12-17T14:00:00Z", ridersLeft: 5 },
      { raceId: "b", name: "Circuit des Frontières", startsAt: "2026-12-20T11:00:00Z", ridersLeft: 7 },
    ],
  });
  await openProfile(page);
  await page.getByTestId("move-squad-button").click();
  const dialog = page.getByTestId("move-squad-dialog");
  const races = dialog.getByTestId("move-lost-races");
  await expect(races).toContainText("Tour du Léman");
  await expect(races).toContainText("15:00");
  await expect(races).toContainText("Du har 5 af mindst 6 ryttere i Tour du Léman. Udtag en mere før start.");
  await expect(races.getByText(/af mindst/)).toHaveCount(1);
  await expect(dialog.getByTestId("move-squad-confirm")).toBeEnabled();
  const box = await dialog.evaluate((el) => ({ x: el.scrollWidth - el.clientWidth, bottom: el.getBoundingClientRect().bottom - window.innerHeight }));
  expect(box.x).toBeLessThanOrEqual(0);
  await shot(page, "fri");
});

test("løbene kan ikke hentes: dialogen siger det og lader ingen flytte i blinde (#9499)", async ({ page }) => {
  await api(page, "**/api/riders/*/move-race-impact**", 500, { error: "x" });
  await openProfile(page);
  await page.getByTestId("move-squad-button").click();
  const dialog = page.getByTestId("move-squad-dialog");
  await expect(dialog.getByText("Serveren returnerede en fejl", { exact: false })).toBeVisible();
  await expect(dialog.getByTestId("move-squad-confirm")).toBeDisabled();
});

test("fyring af en låst rytter siger det samme (#9499)", async ({ page }) => {
  await api(page, "**/api/riders/*/release-quote**", 409, { error: "locked", errorCode: "rider_locked_for_race_release", errorParams: LOCK_PARAMS });
  await openProfile(page);
  await page.getByRole("button", { name: "Fyr rytter" }).click();
  const message = page.getByText("Du kan fyre rytteren, når løbet er slut.", { exact: false });
  await expect(message).toBeVisible();
  await message.scrollIntoViewIfNeeded();
  await shot(page, "fyr");
});
