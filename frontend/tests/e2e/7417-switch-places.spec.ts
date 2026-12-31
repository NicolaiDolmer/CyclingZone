// #7417: "Vælg hvornår" viser de steder, serveren siger, motoren skifter ved. Her ligger 10 km-grænsen inde i
// nedkørslen mod mål, så den sidste top og de sidste 10 km er ét skift.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000007418";
const NOW = new Date("2026-12-24T09:00:00Z");
type Leg = { task: string; from?: { at: string; kom_index?: number } };
type Order = { breakaway_stance: string; riders: Array<{ rider_id: string; plan: Leg[] }> };
const rider = { rider_id: "r1", name: "Ada Pedersen", race_role: "captain", nationality_code: "dk", rating: 61, form: 82, fatigue: 26 };
const PLACES = { 1: [{ at: "kom", kom_index: 0, km: 60 }, { at: "kom", kom_index: 1, km: 96 }, { at: "kom", kom_index: 2, km: 160 }, { at: "final_km", km: 160 }] };

async function openOrders(page: Page, places: unknown, plan: Leg[]) {
  const race = { id: RACE_ID, name: "Tour des Alpes", race_type: "stage_race", race_class: "OtherWorldTourA", stages: 1, stages_completed: 0, edition_year: 2026, status: "active", engine_rules_revision: "s5_profiles_v3", season: { id: "season-e2e", number: 1 } };
  const saved: Order[] = [];
  let order: Order = { breakaway_stance: "let_go", riders: [{ rider_id: "r1", plan }] };
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, tactics_ready_7864: true, choose_when_7417: true } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [{
    race_id: RACE_ID, stage_number: 1, profile_type: "mountain", finale_type: "descent", distance_km: 175, elevation_gain_m: 3000,
    climbs: [[60, "Første top"], [95, "Midterste top"], [160, "Sidste top"]].map(([crest_km, name]) => ({ name, crest_km, length_km: 9, avg_gradient: 7, category: "1" })),
    sprints: [], sectors: [], segments: [{ kind: "flat", from_km: 0, to_km: 175 }],
  }]));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => json(route, { enabled: true, intention_enabled: true, stages_completed: 0, stage_count: 1, riders: [rider], overrides: [] }));
  await page.route(`**/api/races/${RACE_ID}/team-orders**`, (route) => {
    if (route.request().method() === "PUT") { order = route.request().postDataJSON() as Order; saved.push(order); return json(route, { ok: true }); }
    return json(route, { stages_completed: 0, stage_count: 1, riders: [rider], stage_plan_enabled: true, choose_when_7417: places, stages: [{ stage_number: 1, locked: false, scheduled_at: new Date(NOW.getTime() + 86_400_000).toISOString() }], orders: [{ stage_number: 1, ...order }] });
  });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  await login(page);
  await page.addInitScript(() => localStorage.setItem("cz_lang", "da"));
  await page.goto(`/races/${RACE_ID}?stage=1&tab=tactics`);
  const panel = page.locator('[data-race-page-version="v6"]').getByTestId("race-tactics-tab");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  if (phone) await expect(async () => { // Siden kan stadig hente, når rytteren står der første gang.
    if (!(await page.getByTestId("tactics-phone-rider-sheet").isVisible())) await panel.locator("[data-tactics-phone-rider=r1] button[aria-haspopup=dialog]").click({ timeout: 2_000 });
    await expect(page.getByTestId("tactics-phone-rider-sheet")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  else await panel.locator("[data-tactics-rider=r1]").filter({ visible: true }).getByRole("button", { name: /Ordrer/ }).first().click();
  const orders = phone ? page.getByTestId("tactics-phone-rider-sheet") : panel.locator("[data-tactics-orders=r1]").filter({ visible: true });
  return { orders, saved, save: (phone ? orders : panel).getByRole("button", { name: /^Gem/ }).filter({ visible: true }).first() };
}
const start: Leg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }];

test("#7417: siden viser motorens steder, og to steder med samme skift er ét", async ({ page }) => {
  const { orders, saved, save } = await openOrders(page, PLACES, start);
  await orders.getByRole("button", { name: /^Vælg hvornår:/ }).first().click();
  const places = page.locator("[data-when-place]").filter({ visible: true });
  await expect(places).toHaveCount(3);
  await expect(places.nth(1), "kilometeren er der, hvor motoren skifter").toHaveText(/km 96 · 79\s+km til mål$/);
  await expect(places.nth(2)).toHaveText(/Sidste top.*km 160 · 15\s+km til mål$/);
  await places.nth(1).click();
  await save.click();
  await expect.poll(() => saved.at(-1)?.riders[0]?.plan).toEqual([{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } }]);
});

test("#7417: ligger de sidste 10 km i nedkørslen, siger feltet stedet og afstanden til mål", async ({ page }) => {
  const { orders } = await openOrders(page, PLACES, start);
  await expect(orders.getByText("Til Sidste top", { exact: true })).toBeVisible();
  await expect(orders.getByText(/^Fra Sidste top, 15\s+km til mål$/)).toBeVisible();
  await expect(orders.getByText("De sidste 10 km", { exact: true })).toHaveCount(0);
});

test("#7417: kan stederne ikke hentes, er der ingen knap, og det gemte sted står der stadig", async ({ page }) => {
  const { orders } = await openOrders(page, false, [start[0], { task: "follow_moves", from: { at: "kom", kom_index: 1 } }]);
  await expect(orders.getByText("Til Midterste top", { exact: true })).toBeVisible();
  await expect(orders.getByRole("button", { name: /^Vælg hvornår:/ })).toHaveCount(0);
});
