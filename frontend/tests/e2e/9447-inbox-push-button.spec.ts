// #9447 (ejer 17/12): push-tilbuddet i indbakken er én stille knap "Slå push til"
// til højre i filterrækken øverst i Mine-rammen, ikke et kort over listen.
//
// Prøven efterligner browserens push-API med pushFake.ts, så den kører ens i
// alle tre projekter, også iPhone-projektet (som installeret app).
// Den måler ejerens to krav:
//   1. Et afslag eller "Ikke nu" fra før (gemt af det gamle kort i
//      cz.pushInboxCard.v1) respekteres stadig: 14 dages pause, og efter 3
//      gange spørger indbakken ikke mere.
//   2. Knappen forsvinder, når push er slået til.
// Og to krav fra kontrollen: målingen tæller kun en knap, spilleren kan se, og en
// fejl efter spillerens ja er ikke et "Ikke nu".
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { installPushFake, type PushFake } from "./pushFake.ts";

const STORAGE_KEY = "cz.pushInboxCard.v1";
// Fast ur for både prøvedata og browseren (AGENTS.md hard rule 16): "Ikke nu"
// for X dage siden regnes fra NOW, og appen skriver sit "Ikke nu" med NOW.
const NOW = Date.parse("2026-12-17T12:00:00.000Z");

type OpenOptions = { path?: string; subscribeStatus?: number };

async function openInbox(page: Page, fake: PushFake, { path = "/notifications", subscribeStatus = 200 }: OpenOptions = {}) {
  await page.clock.setFixedTime(NOW);
  await installNetworkMocks(page);
  await stabilizePage(page);
  await installPushFake(page, { ...fake, now: NOW });
  const calls = { config: 0, subscribe: 0, subscribeStatus, events: [] as string[] };
  // Målingen kræver et ja til statistik; stabilizePage sætter nej.
  await page.addInitScript(() => {
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1, necessary: true, analytics: true, marketing: false, email_marketing: false,
      updated_at: "2026-05-13T00:00:00.000Z",
    }));
  });
  await page.route("**/rest/v1/player_events**", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      for (const row of Array.isArray(body) ? body : [body]) if (row?.event_name) calls.events.push(row.event_name);
    }
    return json(route, []);
  });
  await page.route("**/api/push/config**", (route) => {
    calls.config += 1;
    return json(route, { enabled: true, publicKey: "BA", categories: {}, quietHours: true, timezone: "Europe/Copenhagen" });
  });
  await page.route("**/api/push/subscriptions**", (route) => {
    if (route.request().method() === "POST") calls.subscribe += 1;
    return json(route, { ok: calls.subscribeStatus === 200 }, calls.subscribeStatus);
  });
  await login(page);
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Indbakke" })).toBeVisible();
  if (path !== "/notifications") return calls;
  // Mine-rammens filter er tegnet: knappen kan nu vises eller er bevidst væk.
  await expect(page.getByRole("combobox", { name: "Filtrér notifikationer" })).toBeAttached();
  return calls;
}

/** Den synlige knap (computer: trailing i titellinjen, telefon: søskende i samme række). */
function pushButton(page: Page) {
  return page.getByRole("button", { name: "Slå push til" }).filter({ visible: true });
}

test("knappen står i Mine-rammens filterrække, ikke som kort, og sidehovedet holder højst to handlinger", async ({ page }) => {
  await openInbox(page, { permission: "default" });
  const button = pushButton(page);
  await expect(button).toHaveCount(1);
  await expect(page.getByTestId("push-inbox-card")).toHaveCount(0);

  // Knappen er stille (aldrig gold) og står i rammens første række, til højre for filteret.
  await expect(button).not.toHaveClass(/bg-cz-accent/);
  const filter = page.getByTestId("table-title-bar").first();
  const filterBox = await filter.boundingBox();
  const buttonBox = await button.boundingBox();
  expect(filterBox && buttonBox).toBeTruthy();
  expect(buttonBox!.y).toBeGreaterThanOrEqual(filterBox!.y - 1);
  expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(filterBox!.y + filterBox!.height + 1);
  expect(buttonBox!.x).toBeGreaterThan(filterBox!.x + filterBox!.width / 2 - buttonBox!.width);

  // PT L26: knappen er ikke lagt i sidehovedet.
  const header = page.locator("header", { has: page.getByRole("heading", { name: "Indbakke" }) });
  await expect(header.getByRole("button", { name: "Slå push til" })).toHaveCount(0);
  expect(await header.getByRole("button").count()).toBeLessThanOrEqual(2);
});

test("et 'Ikke nu' inden for 14 dage fra det gamle kort respekteres", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default", dismissals: { dismissals: 1, daysAgo: 3 } });
  await expect(pushButton(page)).toHaveCount(0);
  // Reglerne afgøres lokalt: ingen API-kald for en spiller, der har sagt nej.
  expect(calls.config).toBe(0);
});

test("efter 3 gange 'Ikke nu' spørger indbakken ikke mere, heller ikke efter pausen", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default", dismissals: { dismissals: 3, daysAgo: 60 } });
  await expect(pushButton(page)).toHaveCount(0);
  expect(calls.config).toBe(0);
});

test("efter 14 dages pause kommer knappen igen", async ({ page }) => {
  await openInbox(page, { permission: "default", dismissals: { dismissals: 1, daysAgo: 15 } });
  await expect(pushButton(page)).toHaveCount(1);
});

test("et afslag i browseren skjuler knappen", async ({ page }) => {
  const calls = await openInbox(page, { permission: "denied" });
  await expect(pushButton(page)).toHaveCount(0);
  expect(calls.config).toBe(0);
});

test("knappen vises ikke, når push allerede er slået til på enheden", async ({ page }) => {
  const calls = await openInbox(page, { permission: "granted", subscribed: true });
  await expect(pushButton(page)).toHaveCount(0);
  expect(calls.config).toBe(0);
});

test("knappen vises ikke, når enheden abonnerer, selv om browseren ikke er spurgt endnu", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default", subscribed: true });
  await expect.poll(() => calls.config).toBe(1);
  await page.waitForTimeout(300);
  await expect(pushButton(page)).toHaveCount(0);
});

test("tryk og ja: push slås til, knappen forsvinder og en kvittering peger på Indstillinger", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default", answer: "granted" });
  const button = pushButton(page);
  await expect(button).toHaveCount(1);
  await button.click();
  await expect.poll(() => calls.subscribe).toBe(1);
  await expect(pushButton(page)).toHaveCount(0);
  await expect(page.getByText("Klaret. Du kan altid ændre det under Profil, Notifikationer.")).toBeVisible();
});

test("tryk og nej i browserens dialog tæller som 'Ikke nu'", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default", answer: "denied" });
  await pushButton(page).click();
  await expect(pushButton(page)).toHaveCount(0);
  expect(calls.subscribe).toBe(0);
  const stored = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "null"), STORAGE_KEY);
  expect(stored?.dismissals).toBe(1);
  expect(stored?.lastDismissedAt).toBe(NOW);
});

test("tilbuddet måles først, når spilleren ser knappen på fanen Mine, og kun én gang", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default" }, { path: "/notifications?tab=ligaen" });
  const optIn = () => calls.events.filter((name) => name === "push_optin_offered" || name === "push_optin_shown").sort();
  // Reglerne har sagt ja, men knappen står på en anden fane.
  await expect.poll(() => calls.config).toBe(1);
  await page.waitForTimeout(800);
  await expect(pushButton(page)).toHaveCount(0);
  expect(optIn()).toEqual([]);

  await page.getByRole("tab", { name: /^Mine/ }).click();
  await expect(pushButton(page)).toHaveCount(1);
  await expect.poll(optIn).toEqual(["push_optin_offered", "push_optin_shown"]);

  await page.getByRole("tab", { name: "Ligaen" }).click();
  await page.getByRole("tab", { name: /^Mine/ }).click();
  await expect(pushButton(page)).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(optIn()).toHaveLength(2);
});

test("ja i browseren, men serveren fejler: knappen bliver, fejlen vises, og det er ikke et 'Ikke nu'", async ({ page }) => {
  const calls = await openInbox(page, { permission: "default", answer: "granted" }, { subscribeStatus: 500 });
  await pushButton(page).click();
  await expect(page.getByText("Det lykkedes ikke. Prøv igen.")).toBeVisible();
  await expect(pushButton(page)).toBeEnabled();
  expect(await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)).toBeNull();

  // Samme knap virker, når serveren er tilbage.
  calls.subscribeStatus = 200;
  await pushButton(page).click();
  await expect(page.getByText("Klaret. Du kan altid ændre det under Profil, Notifikationer.")).toBeVisible();
  await expect(pushButton(page)).toHaveCount(0);
});
