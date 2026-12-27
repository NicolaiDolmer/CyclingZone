// #9951: taktikknappen på løbssiden siger hvad der mangler, eller at taktikken er gemt. Aldrig "x af 3".
// CZ_9951_SHOTS=<mappe> gemmer billeder af hovedet (375 og 1280 px).
import { expect, test } from "./e2e-base.js";
import type { Page } from "@playwright/test";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000009951";
const shots = process.env.CZ_9951_SHOTS;
const rider = (id: string, name: string, race_role: string) => ({ rider_id: id, name, race_role, form: 70, fatigue: 20, abandoned: false });
const TEAM = [rider("r1", "Ada Pedersen", "captain"), rider("r2", "Mikkel Hansen", "helper")];
const NO_CAPTAIN = TEAM.map((r) => ({ ...r, race_role: "helper" }));
const SPRINTER_LEADS = [rider("r1", "Ada Pedersen", "sprint_captain"), TEAM[1]];

interface Scenario {
  oneDay?: boolean;
  riders?: typeof TEAM;
  overrides?: { stage_number: number; rider_id: string; effort: string; race_role: string | null }[];
  saved?: number[];
  ordersHang?: boolean;
  locked?: boolean;
  /** Serverens raceAllowsCoCaptain (#6321): false = ældre løb, der kræver en kaptajn. */
  specialRoles?: boolean;
  v6?: boolean;
  lang?: "en" | "da";
}

async function openRace(page: Page, { oneDay = false, riders = TEAM, overrides = [], saved = [], ordersHang = false, locked = false, specialRoles = true, v6 = true, lang = "da" }: Scenario) {
  const stages = oneDay ? 1 : 3;
  const race = {
    id: RACE_ID, name: "Tour des Alpes", race_type: oneDay ? "single" : "stage_race", race_class: "OtherWorldTourA", stages,
    stages_completed: 0, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null,
  };
  const numbers = Array.from({ length: stages }, (_, i) => i + 1);
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(new Date("2099-06-30T11:00:00Z")); // fast ur: nedtællingen er ens i hver kørsel
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: v6 } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, numbers.map((stage_number) => ({
    race_id: RACE_ID, stage_number, profile_type: "flat", finale_type: null, distance_km: 180, elevation_gain_m: 300, climbs: [], sprints: [], sectors: [], weather: null,
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, numbers.map((stage_number) => ({
    stage_number, scheduled_at: `${locked ? 2020 : 2099}-07-0${stage_number}T12:00:00Z`,
  }))));
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => json(route, {
    enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"], stages_completed: 0, stage_count: stages,
    special_roles_allowed: specialRoles, riders, overrides, start_outlook: { starts: true, min: 6, reason: null },
  }));
  await page.route(`**/api/races/${RACE_ID}/team-orders**`, (route) => {
    if (ordersHang) return; // svaret kommer aldrig: knappen skal staa neutralt
    return json(route, {
      stage_count: stages, stages_completed: 0, riders, orders: [], saved_stage_numbers: saved,
      stages: numbers.map((n) => ({ stage_number: n, locked, scheduled_at: null })),
    });
  });
  await page.route(`**/api/races/${RACE_ID}/selection`, (route) => json(route, {
    enabled: true, eligible: true, withdrawn: false, lineup_locked: locked, race, size: { min: 6, max: 7 }, selection: null, availableCount: 6,
    riders: ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: `Rytter ${id.toUpperCase()}`, suitability: 50, stageSuitability: numbers.map(() => 50), form: 60, fatigue: 10, injured: false })),
  }));
  if (shots) await page.setViewportSize((page.viewportSize()?.width ?? 1280) < 768 ? { width: 375, height: 812 } : { width: 1280, height: 900 });
  await login(page);
  if (lang === "en") await page.addInitScript(() => window.localStorage.setItem("cz_lang", "en"));
  await page.goto(`/races/${RACE_ID}`);
  await expect(page.getByRole("heading", { name: "Tour des Alpes" })).toBeVisible();
}

const button = (page: Page) => page.getByRole("button").filter({ has: page.locator("[data-tactics-button]") });
const GOLD = /bg-cz-accent/;

async function shoot(page: Page, name: string) {
  if (!shots) return;
  const view = (page.viewportSize()?.width ?? 0) < 768 ? "telefon" : "computer";
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}-${view}.png` });
}

const CASES: { name: string; scenario: Scenario; text: string; gold: boolean }[] = [
  { name: "gemt-ordrer", scenario: { saved: [1] }, text: "Etape 1: Taktik gemt · Ret taktik", gold: false },
  { name: "gemt-gamle-roller", scenario: { overrides: [{ stage_number: 1, rider_id: "r2", effort: "protect", race_role: null }] }, text: "Etape 1: Taktik gemt · Ret taktik", gold: false },
  { name: "intet-gemt", scenario: {}, text: "Etape 1: Sæt taktik", gold: true },
  { name: "mangler-kaptajn", scenario: { riders: NO_CAPTAIN, saved: [1] }, text: "Etape 1: Vælg en kaptajn", gold: true },
  { name: "spurtkaptajn-gemt", scenario: { riders: SPRINTER_LEADS, saved: [1] }, text: "Etape 1: Taktik gemt · Ret taktik", gold: false },
  { name: "spurtkaptajn-intet-gemt", scenario: { riders: SPRINTER_LEADS }, text: "Etape 1: Sæt taktik", gold: true },
  { name: "spurtkaptajn-endagsloeb-gemt", scenario: { oneDay: true, riders: SPRINTER_LEADS, saved: [1] }, text: "Taktik gemt · Ret taktik", gold: false },
  { name: "spurtkaptajn-aeldre-loeb", scenario: { riders: SPRINTER_LEADS, saved: [1], specialRoles: false }, text: "Etape 1: Vælg en kaptajn", gold: true },
  { name: "mangler-ryttere", scenario: { riders: [] }, text: "Vælg ryttere", gold: true },
  { name: "henter", scenario: { ordersHang: true }, text: "Etape 1: Taktik", gold: false },
  { name: "endagsloeb-gemt", scenario: { oneDay: true, saved: [1] }, text: "Taktik gemt · Ret taktik", gold: false },
  { name: "endagsloeb-intet", scenario: { oneDay: true }, text: "Sæt taktik", gold: true },
  { name: "engelsk-gemt", scenario: { saved: [1], lang: "en" }, text: "Stage 1: Tactics saved · Edit tactics", gold: false },
  { name: "engelsk-kaptajn", scenario: { riders: NO_CAPTAIN, lang: "en" }, text: "Stage 1: Pick a captain", gold: true },
];

for (const { name, scenario, text, gold } of CASES) {
  test(`taktikknap (#9951): ${name}`, async ({ page }) => {
    await openRace(page, scenario);
    await expect(button(page)).toHaveText(text);
    if (gold) await expect(button(page)).toHaveClass(GOLD);
    else await expect(button(page)).not.toHaveClass(GOLD);
    await shoot(page, name);
  });
}

test("taktikknap (#9951): laast loeb har ingen knap", async ({ page }) => {
  await openRace(page, { locked: true, oneDay: true });
  await expect(page.getByRole("tab", { name: "Taktik" })).toBeVisible();
  await expect(button(page)).toHaveCount(0);
});

test("taktikknap (#9951): gemt foerer til Taktik", async ({ page }) => {
  await openRace(page, { saved: [1] });
  await button(page).click();
  await expect(page).toHaveURL(/tab=tactics/);
});

test("taktikknap (#9951): mangler ryttere foerer til udtagelsen paa Hold", async ({ page }) => {
  await openRace(page, { riders: [] });
  await button(page).click();
  await expect(page).toHaveURL(/tab=team/);
  await expect(page.getByTestId("race-selection-panel")).toBeVisible();
});

test("taktikknap (#9951): siden uden v6 bruger samme tekst", async ({ page }) => {
  await openRace(page, { v6: false, saved: [1] });
  await page.getByRole("tab", { name: "Etape", exact: true }).click();
  await expect(button(page).first()).toContainText("Taktik gemt · Ret taktik");
  await expect(page.getByText(/af 3 klar/)).toHaveCount(0);
});

test("taktikknap (#9951): siden uden v6 kender også spurtkaptajnen som leder", async ({ page }) => {
  await openRace(page, { v6: false, riders: SPRINTER_LEADS, saved: [1] });
  await page.getByRole("tab", { name: "Etape", exact: true }).click();
  await expect(button(page).first()).toContainText("Taktik gemt · Ret taktik");
});
