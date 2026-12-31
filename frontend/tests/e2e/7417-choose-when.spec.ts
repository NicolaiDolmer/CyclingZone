// #7417: "Vælg hvornår". Rytteren kan skifte opgave ved en hvilken som helst stigning. Bag kontakten
// choose_when_7417: slukket er panelet som før, tændt har hvert felt sin egen knap.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000007417";
const STAGE = 2;
const NOW = new Date("2026-12-24T09:00:00Z");
const shots = process.env.CZ_7417_SHOTS === "1";
type Leg = { task: string; from?: { at: string; kom_index?: number } };
type Order = { breakaway_stance: string; riders: Array<{ rider_id: string; plan: Leg[] }> };
const riders = [
  { rider_id: "r1", name: "Ada Pedersen", race_role: "captain", nationality_code: "dk", rating: 61, form: 82, fatigue: 26 },
  { rider_id: "r2", name: "Mikkel Hansen", race_role: "helper", nationality_code: "nl", rating: 58, form: 77, fatigue: 33 },
  { rider_id: "r3", name: "Pavel Novak", race_role: "hunter", nationality_code: "fr", rating: 56, form: 79, fatigue: 30 },
];
const PLAN: Order = { breakaway_stance: "let_go", riders: [
  { rider_id: "r1", plan: [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }] },
  { rider_id: "r3", plan: [{ task: "breakaway" }, { task: "stay_sheltered", from: { at: "kom", kom_index: 2 } }] },
  { rider_id: "r2", plan: [{ task: "stay_sheltered" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }, { task: "ride_in", from: { at: "final_km" } }] },
] };

// Som serveren sender dem: stederne, hvor motoren skifter på ruten herunder.
const STAGE_PLACES = [{ at: "kom", kom_index: 0, km: 66 }, { at: "kom", kom_index: 1, km: 89 }, { at: "kom", kom_index: 2, km: 113 }, { at: "final_km", km: 140 }];
const PLACES = { 1: STAGE_PLACES, 2: STAGE_PLACES, 3: STAGE_PLACES };

async function openTactics(page: Page, on: boolean, language = "da", plan: Order = PLAN) {
  const race = {
    id: RACE_ID, name: "Tour des Alpes", race_type: "stage_race", race_class: "OtherWorldTourA", stages: 3, stages_completed: 1,
    edition_year: 2026, status: "active", engine_rules_revision: "s5_profiles_v3", season: { id: "season-e2e", number: 1 },
  };
  const saved: Order[] = [];
  let order: Order = plan;
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, tactics_ready_7864: true, choose_when_7417: on } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2, 3].map((stage_number) => ({
    race_id: RACE_ID, stage_number, profile_type: "high_mountain", finale_type: "long_climb", distance_km: 150, elevation_gain_m: 3400,
    climbs: [
      { name: "Col de la Colombière", crest_km: 66, length_km: 11, avg_gradient: 7, category: "1" },
      { name: "Col du Granier", crest_km: 89, length_km: 9, avg_gradient: 8, category: "1" },
      { name: null, crest_km: 113, length_km: 5, avg_gradient: 5, category: "3" },
      { name: "Plateau de Solaison", crest_km: 150, length_km: 11, avg_gradient: 9, category: "HC", summit_finish: true },
    ], sprints: [], sectors: [], segments: [{ kind: "flat", from_km: 0, to_km: 150 }],
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => json(route, { enabled: true, intention_enabled: true, stages_completed: 1, stage_count: 3, riders, overrides: [] }));
  await page.route(`**/api/races/${RACE_ID}/team-orders**`, (route) => {
    if (route.request().method() === "PUT") {
      order = route.request().postDataJSON() as Order;
      saved.push(order);
      return json(route, { ok: true });
    }
    return json(route, {
      stages_completed: 1, stage_count: 3, riders, stage_plan_enabled: true, choose_when_7417: on && PLACES,
      stages: [1, 2, 3].map((n) => ({ stage_number: n, locked: n === 1, scheduled_at: new Date(NOW.getTime() + (n - 1) * 86_400_000).toISOString() })),
      orders: [{ stage_number: STAGE, ...order }],
    });
  });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  if (shots) await page.setViewportSize({ width: phone ? 390 : 1440, height: 1000 });
  await login(page);
  await page.addInitScript((lang) => localStorage.setItem("cz_lang", lang), language);
  await page.goto(`/races/${RACE_ID}?stage=${STAGE}&tab=tactics`);
  const panel = page.locator('[data-race-page-version="v6"]').getByTestId("race-tactics-tab");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  return { panel, phone, saved };
}

/** Rytterens ordrer: arket på telefonen, rækken under rytteren på computeren. */
async function openRider(page: Page, panel: Locator, phone: boolean, id: string): Promise<Locator> {
  if (phone) {
    await panel.locator(`[data-tactics-phone-rider=${id}] button[aria-haspopup=dialog]`).click();
    return page.getByTestId("tactics-phone-rider-sheet");
  }
  await panel.locator(`[data-tactics-rider=${id}]`).filter({ visible: true }).getByRole("button", { name: /Ordrer|Orders/ }).first().click();
  return panel.locator(`[data-tactics-orders=${id}]`).filter({ visible: true });
}
// React Aria gør udløseren utilgængelig for skærmlæseren, mens dialogen er åben.
const when = (scope: Locator) => scope.locator('button[data-when-toggle][aria-label^="Vælg hvornår:"], button[data-when-toggle][aria-label^="Choose when:"]');

test("#7417: slukket er der ingen knap, og felterne er dem, holdet deler", async ({ page }) => {
  const { panel, phone } = await openTactics(page, false);
  const orders = await openRider(page, panel, phone, "r1");
  await expect(orders.getByText("Til Col de la Colombière", { exact: true })).toBeVisible();
  await expect(when(page.locator("body"))).toHaveCount(0);
  if (shots) await page.screenshot({ path: evidenceShotPath(`pr-screens/7417/foer-${phone ? "telefon" : "computer"}.png`), scale: "css" });
});

test("#7417: tændt vælger spilleren stigningen, og netop det bliver gemt", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, true);
  const orders = await openRider(page, panel, phone, "r1");
  await expect(when(orders), "han skifter kun opgave ét sted").toHaveCount(1);
  const save = (phone ? orders : panel).getByRole("button", { name: /^Gem etape 2/ }).filter({ visible: true }).first();
  const first = when(orders).first();
  await first.click();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  const places = page.locator("[data-when-place]");
  await expect(places).toHaveCount(4);
  await expect(places.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(places.nth(2)).toHaveAccessibleName(/Kategori 3\s*km 113 · 37\s+km til mål$/);
  if (shots) await page.screenshot({ path: evidenceShotPath(`pr-screens/7417/efter-${phone ? "telefon" : "computer"}.png`), scale: "css" });
  await places.nth(1).click();
  await expect(places).toHaveCount(0);
  await expect(when(orders).first()).toBeFocused();
  await expect(orders.getByText("Til Col du Granier", { exact: true })).toBeVisible();
  if (shots) await page.screenshot({ path: evidenceShotPath(`pr-screens/7417/valgt-${phone ? "telefon" : "computer"}.png`), scale: "css" });
  await save.click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual([
    { task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } },
  ]);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r3")?.plan, "de andre rytteres planer er urørte").toEqual(PLAN.riders[1].plan);
});

test("#7417: skifter han først på de sidste 10 km, kan skiftet også flyttes til den første stigning", async ({ page }) => {
  const late: Leg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, true, "da", { ...PLAN, riders: [{ rider_id: "r1", plan: late }] });
  const orders = await openRider(page, panel, phone, "r1");
  await expect(when(orders)).toHaveCount(1);
  await when(orders).click();
  const places = page.locator("[data-when-place]");
  await expect(places).toHaveCount(4);
  await page.locator('[data-when-place="kom:0"]').click();
  await expect(places).toHaveCount(0);
  await expect(when(orders)).toHaveCount(1);
  await expect(when(orders), "knappen er flyttet til feltet, hvor han nu skifter, og markeringen følger med").toBeFocused();
  await (phone ? orders : panel).getByRole("button", { name: /^Gem etape 2/ }).filter({ visible: true }).first().click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual([late[0], { task: "ride_for_result", from: { at: "kom", kom_index: 0 } }]);
});

test("#7417: Let giver ham én opgave, så der er intet skift at flytte. Et tryk mere giver planen og stedet tilbage", async ({ page }) => {
  const second: Leg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } }];
  const { panel, phone } = await openTactics(page, true, "da", { ...PLAN, riders: [{ rider_id: "r1", plan: second }] });
  const orders = await openRider(page, panel, phone, "r1");
  const label = orders.getByText("Til Col du Granier", { exact: true });
  await expect(label).toBeVisible();
  const easy = (phone ? orders : panel.locator("[data-tactics-rider=r1]")).getByRole("button", { name: /^Let/ }).filter({ visible: true }).first();
  await easy.click();
  await expect(label).toHaveCount(0);
  await expect(when(orders)).toHaveCount(0);
  await page.waitForTimeout(600); // længere fra hinanden end et dobbelttryk, som er ét valg (#8419)
  await easy.click();
  await expect(label).toBeVisible();
  await expect(when(orders)).toHaveCount(1);
});

test("#7417: med Alle ordrer står hver rytters egne steder hos ham selv", async ({ page }) => {
  const { panel, phone } = await openTactics(page, true);
  await panel.getByRole("button", { name: "Alle ordrer", exact: true }).filter({ visible: true }).click();
  const of = (id: string) => panel.locator(phone ? `[data-tactics-phone-orders=${id}]` : `[data-tactics-orders=${id}]`).filter({ visible: true });
  if (phone) {
    const shared = panel.locator("[data-tactics-phone] span:not(.sr-only)").filter({ hasText: /^Til Col de la Colombière$/ });
    await expect(shared).toHaveCount(1);
    await expect(of("r1").locator(".sr-only").first()).toHaveText("Til Col de la Colombière");
  } else {
    await expect(of("r1").getByText("Til Col de la Colombière", { exact: true })).toBeVisible();
  }
  await expect(of("r3").getByText("Til kategori 3, 37 km til mål", { exact: true })).toBeVisible();
  await expect(of("r3").getByText("Til Col de la Colombière", { exact: true })).toHaveCount(0);
  if (shots) {
    await of("r2").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: evidenceShotPath(`pr-screens/7417/alle-${phone ? "telefon" : "computer"}.png`), scale: "css" });
  }
});

test("#7417: et sted, der ville slette en opgave, er gråt med sin grund, og listen lukker ved et klik udenfor", async ({ page }) => {
  const { panel, phone } = await openTactics(page, true);
  const orders = await openRider(page, panel, phone, "r2");
  await when(orders).first().click();
  const lastTen = page.locator('[data-when-place="final_km"]');
  await expect(lastTen).toHaveAttribute("aria-disabled", "true");
  await expect(lastTen).toContainText("Så forsvinder opgaven imellem.");
  await lastTen.click({ force: true }); // et gråt sted er ikke til at trykke på; her prøves, at trykket intet gør
  await expect(lastTen, "et gråt sted ændrer intet").toBeVisible();
  await page.mouse.click(2, 2);
  await expect(lastTen).toHaveCount(0);
  await when(orders).nth(1).click();
  await expect(page.getByRole("dialog", { name: "Hvor skifter han opgave?" })).toHaveCount(1);
  await expect(when(orders).nth(1)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-when-place]")).toHaveCount(0);
});

test("#7417: listen kan åbnes og lukkes fra tastaturet, og den er stor nok til en finger", async ({ page }) => {
  const { panel, phone } = await openTactics(page, true, "en");
  const tooWide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const before = await tooWide(); // på en smal computerskærm er taktiktabellen selv for bred, også slukket
  const orders = await openRider(page, panel, phone, "r3");
  await expect(orders.getByText("To category 3, 37 km to go", { exact: true })).toBeVisible();
  const first = when(orders).first();
  await first.focus();
  const geometry = () => first.evaluate(button => {
    const sheet = button.closest('[role="dialog"]');
    return [button.getBoundingClientRect().top, sheet?.scrollHeight, document.documentElement.scrollHeight];
  });
  const closed = await geometry();
  await page.keyboard.press("Enter");
  const place = page.locator("[data-when-place]").first();
  await expect(place).toBeVisible();
  expect(await geometry()).toEqual(closed);
  expect(await tooWide(), "listen gør ikke siden bredere").toBeLessThanOrEqual(before);
  if (phone) expect((await place.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  await expect(place).toHaveCount(0);
  await expect(orders).toBeVisible();
  await expect(first).toBeFocused();
  expect(await tooWide()).toBeLessThanOrEqual(before);
  if (phone) expect(before).toBe(0);
});
