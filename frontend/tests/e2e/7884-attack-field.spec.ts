// #7884: feltet "Angreb" i rytterens ordrer. Rytteren vælger selv, bliver i feltet eller angriber fra et sted.
// Bag løbets regler (long_attack_7884 og own_late_attack_7884): uden dem er panelet som før.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { attackPlacesView7884 } from "../../../backend/lib/tacticAttackTrigger7884.js";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000007884";
const STAGE = 2;
const NOW = new Date("2026-12-24T09:00:00Z");
const shots = process.env.CZ_7884_SHOTS === "1";
type Leg = { task: string; from?: { at: string; kom_index?: number } };
type Rider = { rider_id: string; plan?: Leg[]; stay_in_bunch_7884?: boolean; long_attack_route_7884?: string };
type Order = { breakaway_stance: string; riders: Rider[] };
const riders = [
  { rider_id: "r1", name: "Ada Pedersen", race_role: "captain", nationality_code: "dk", rating: 61, form: 82, fatigue: 26, stage_fit: { 2: 90, 3: 90 } },
  { rider_id: "r2", name: "Mikkel Hansen", race_role: "helper", nationality_code: "nl", rating: 58, form: 77, fatigue: 33 },
  { rider_id: "r3", name: "Pavel Novak", race_role: "hunter", nationality_code: "fr", rating: 56, form: 79, fatigue: 30 },
];
const CLIMBS = [
  { name: "Col de la Colombière", crest_km: 66, length_km: 11, avg_gradient: 7, category: "1" },
  { name: "Col du Granier", crest_km: 89, length_km: 9, avg_gradient: 8, category: "3" },
  { name: null, crest_km: 113, length_km: 5, avg_gradient: 5, category: "3" },
  { name: "Mont Salève", crest_km: 137, length_km: 9, avg_gradient: 9, category: "HC" },
];
const PLACES = { fingerprint: "e2e-7884", places: [
  ...CLIMBS.map((c, i) => ({
    key: `climb:${i}`, kind: "climb", trigger: { at: "climb_start", kom_index: i },
    label: c.name ? { key: "climb", name: c.name, summit_finish: false } : { key: "climbUnnamed", category: c.category, km: c.crest_km, summit_finish: false },
    facts: { foot_km: c.crest_km - c.length_km, climbs_after: 3 - i, summit_finish: false, valley_after_km: null, category: c.category },
  })),
  { key: "finale", kind: "finale", trigger: { at: "finale" }, label: { key: "finale", from_km: 140 }, facts: { foot_km: 140, climbs_after: 0, summit_finish: false, valley_after_km: null, category: null } },
] };
const FOLLOW: Leg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }];
const PLAN: Order = { breakaway_stance: "let_go", riders: [
  { rider_id: "r1", plan: FOLLOW },
  { rider_id: "r2", plan: [{ task: "stay_sheltered" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }] },
  { rider_id: "r3", plan: [{ task: "breakaway" }] },
] };

async function openTactics(page: Page, { language = "da", plan = PLAN, own = true, places = true, when = true, fill = false, profile = null }: { language?: string; plan?: Order; own?: boolean; places?: boolean; when?: boolean; fill?: boolean; profile?: Record<string, unknown> | null } = {}) {
  const race = {
    id: RACE_ID, name: "Tour des Alpes", race_type: "stage_race", race_class: "OtherWorldTourA", stages: 3, stages_completed: 1,
    edition_year: 2026, status: "active", engine_rules_revision: "s5_profiles_v3", season: { id: "season-e2e", number: 1 },
  };
  const saved: Order[] = [];
  const filled = new Map<number, Order>();
  let order: Order = plan;
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, tactics_ready_7864: true, choose_when_7417: when } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2, 3].map((stage_number) => ({
    race_id: RACE_ID, stage_number, profile_type: "high_mountain", finale_type: "descent_finish", distance_km: 150, elevation_gain_m: 3400,
    climbs: CLIMBS, sprints: [], sectors: [], segments: [{ kind: "flat", from_km: 0, to_km: 150 }], ...profile,
  }))));
  const stagePlaces = profile ? attackPlacesView7884(profile) : PLACES; // en anden rute: serverens egne steder
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  let overrides: Array<{ stage_number: number }> = [];
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => {
    if (route.request().method() === "PUT") {
      // Som serveren: rollerne og ordrerne gemmes samlet.
      const body = route.request().postDataJSON() as { stages: number[]; overrides: Array<{ stage_number: number }>; orders?: Array<{ stage_number: number; order: Order }> };
      overrides = [...overrides.filter((o) => !body.stages.includes(o.stage_number)), ...body.overrides.filter((o) => body.stages.includes(o.stage_number))];
      for (const o of body.orders ?? []) { order = o.order; saved.push(order); }
      return json(route, { ok: true, orders_saved: (body.orders ?? []).map((o) => o.stage_number) });
    }
    return json(route, { enabled: true, intention_enabled: true, stages_completed: 1, stage_count: 3, riders, overrides });
  });
  await page.route(`**/api/races/${RACE_ID}/tactics-fill`, (route) => {
    const body = route.request().postDataJSON() as { plans: Array<{ stage_number: number; order: Order }> };
    for (const row of body.plans) filled.set(row.stage_number, row.order);
    return json(route, { ok: true, applied: body.plans.map((x) => x.stage_number), preserved: [], locked: [] });
  });
  await page.route(`**/api/races/${RACE_ID}/team-orders**`, (route) => {
    if (route.request().method() === "PUT") {
      order = route.request().postDataJSON() as Order;
      saved.push(order);
      return json(route, { ok: true });
    }
    return json(route, {
      stages_completed: 1, stage_count: 3, riders, stage_plan_enabled: true, atomic_stage_save: fill,
      long_attack_7884: places ? { 2: stagePlaces, 3: stagePlaces } : false, own_late_attack_7884: own ? [2, 3] : false,
      stages: [1, 2, 3].map((n) => ({ stage_number: n, locked: n === 1, scheduled_at: new Date(NOW.getTime() + (n - 1) * 86_400_000).toISOString() })),
      orders: [{ stage_number: STAGE, ...order }, ...[...filled].map(([stage_number, row]) => ({ stage_number, ...row }))],
    });
  });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  if (shots) await page.setViewportSize({ width: phone ? 390 : 1440, height: 1100 });
  await login(page);
  await page.addInitScript((lang) => localStorage.setItem("cz_lang", lang), language);
  await page.goto(`/races/${RACE_ID}?stage=${STAGE}&tab=tactics`);
  const panel = page.locator('[data-race-page-version="v6"]').getByTestId("race-tactics-tab");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  return { panel, phone, saved, filled };
}

/** Rytterens ordrer: arket på telefonen, rækken under rytteren på computeren. */
async function openRider(page: Page, panel: Locator, phone: boolean, id: string): Promise<Locator> {
  if (phone) {
    await panel.locator(`[data-tactics-phone-rider=${id}] button[aria-haspopup=dialog]`).click();
    return page.getByTestId("tactics-phone-rider-sheet");
  }
  await panel.locator(`[data-tactics-rider=${id}]`).filter({ visible: true }).getByRole("button", { name: /Ordrer|Orders|Órdenes|Consignes|Opdrachten/ }).first().click();
  return panel.locator(`[data-tactics-orders=${id}]`).filter({ visible: true });
}
/** Knappen, der åbner listen: "Vælg hvornår" i arket, feltet selv på computeren. */
const opener = (orders: Locator, phone: boolean) => (phone ? orders.locator("[data-attack-field] [data-when-toggle]") : orders.getByRole("button", { name: /^(Angreb|Attack): / }));
const choice = (orders: Locator, key: string) => orders.locator(`[data-attack-choice="${key}"]`);
const saveButton = (panel: Locator, orders: Locator, phone: boolean) => (phone ? orders : panel).getByRole("button", { name: /^Gem (etape 2|taktik)/ }).filter({ visible: true }).first();
/** Rytterens "I dag" og dagens belastning. */
const today = (panel: Locator, orders: Locator, phone: boolean, id = "r1") => (phone ? orders : panel.locator(`[data-tactics-rider=${id}]`).filter({ visible: true }));
const shot = async (page: Page, name: string, phone: boolean, focus?: Locator) => {
  if (!shots) return;
  if (focus) await focus.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: evidenceShotPath(`pr-screens/7884/${name}-${phone ? "telefon" : "computer"}.png`), scale: "css" });
};

test("#7884: uden løbets regler er der intet felt", async ({ page }) => {
  const { panel, phone } = await openTactics(page, { own: false, places: false });
  const orders = await openRider(page, panel, phone, "r1");
  await expect(orders.getByText(/^Ekstra ordrer$/i)).toBeVisible();
  await expect(orders.getByText("Angreb", { exact: true })).toHaveCount(0);
  await expect(opener(orders, phone)).toHaveCount(0);
  await shot(page, "foer", phone);
});

test("#7884: \"Bliv i feltet\" vælges, siges i dagens linje, koster intet og bliver gemt", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r1");
  await expect(orders.getByText("Rytteren vælger selv")).toBeVisible();
  await expect(today(panel, orders, phone)).toContainText("Hård dag");
  await shot(page, "intet-valgt", phone);
  await opener(orders, phone).click();
  await expect(choice(orders, "self")).toContainText("Kun sent på etapen, når kræfterne og chancen er der");
  await expect(orders.locator("[data-attack-choice]")).toHaveCount(8);
  await expect(choice(orders, "climb:1")).toContainText("fod km 80");
  await expect(choice(orders, "climb:2")).toContainText("Kategori 3 ved km 113");
  await expect(choice(orders, "finale")).toContainText("De sidste 10 km");
  if (phone) for (const key of ["self", "stay", "climb:0", "finale"]) expect((await choice(orders, key).boundingBox())!.height, key).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(phone ? 0 : 200);
  await shot(page, "aaben", phone, choice(orders, "climb:1"));
  await choice(orders, "stay").click();
  await expect(orders.locator("[data-attack-choice]")).toHaveCount(0);
  await expect(opener(orders, phone)).toBeFocused();
  await expect(today(panel, orders, phone)).toContainText("Bliver i ly · Følger de bedste · Bliver i feltet");
  await expect(today(panel, orders, phone)).toContainText("Hård dag");
  await shot(page, "bliv-i-feltet", phone);
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")).toMatchObject({ plan: FOLLOW, stay_in_bunch_7884: true });
  expect(saved.at(-1)?.riders.filter((r) => r.stay_in_bunch_7884).length, "kun ham").toBe(1);
  if (phone) await orders.getByRole("button", { name: "Fjern: Bliv i feltet" }).click();
  else { await opener(orders, phone).click(); await choice(orders, "self").click(); }
  await expect(orders.getByText("Rytteren vælger selv")).toBeVisible();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(1);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.stay_in_bunch_7884).toBeUndefined();
});

test("#7884: et sted til angrebet afløser \"Bliv i feltet\", viser prisen og bliver stående, når opgaverne skifter sted", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: FOLLOW, stay_in_bunch_7884: true }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await expect(orders.getByText("Bliv i feltet", { exact: true })).toBeVisible();
  await opener(orders, phone).click();
  await choice(orders, "climb:3").click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription(phone ? "Mont Salève, fra km 128 Meget hård" : "Mont Salève Meget hård");
  await expect(orders.getByText("Meget hård").first()).toBeVisible();
  await expect(today(panel, orders, phone)).toContainText("Angriber på Mont Salève");
  await expect(today(panel, orders, phone)).toContainText("Meget hård dag");
  if (phone) await expect(orders.getByText("Ét forsøg. Bliver han hentet, kører han videre med de kræfter, han har tilbage.")).toBeVisible();
  await shot(page, "sted", phone);
  // Opgavens eget skift flyttes; angrebet bliver.
  await orders.getByRole("button", { name: /^Vælg hvornår: Til Col de la Colombière/ }).click();
  await page.getByRole("button", { name: /Col du Granier.*km 89 / }).click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription(phone ? "Mont Salève, fra km 128 Meget hård" : "Mont Salève Meget hård");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r1");
  expect(mine?.plan).toEqual([{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 1 } }, { task: "attack", from: { at: "climb_start", kom_index: 3 } }]);
  expect(mine?.long_attack_route_7884).toBe("e2e-7884");
  expect(mine?.stay_in_bunch_7884).toBeUndefined();
});

test("#7884: \"Fra start\" står øverst for de roller, der kan i dag, siger hvad det betyder, og gemmer den samme plan", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  const start = choice(orders, "start");
  await expect(start).toContainText("Fra start");
  await expect(start).toContainText("Kører alt ud fra km 0. Går ikke efter morgenens udbrud.");
  await expect(start).toContainText("km 0");
  const y = async (key: string) => (await choice(orders, key).boundingBox())!.y;
  expect(await y("stay")).toBeLessThan(await y("start"));
  expect(await y("start")).toBeLessThan(await y("climb:0"));
  if (phone) expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Sætningen om ét forsøg gælder kun et angreb fra et sted.
  await expect(start).toHaveAccessibleDescription("Meget hård.");
  await expect(choice(orders, "climb:0")).toHaveAccessibleDescription(/^Meget hård\. Ét forsøg/);
  await shot(page, "fra-start-aaben", phone, start);
  await start.click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription(phone ? "Fra start Meget hård" : "Fra start Meget hård");
  await expect(today(panel, orders, phone)).toContainText("Meget hård");
  await shot(page, "fra-start-valgt", phone, opener(orders, phone));
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r1");
  // Præcis det, opgaven "Angrib" på første del giver i dag.
  expect(mine?.plan).toEqual([{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }]);
  expect(mine?.long_attack_route_7884).toBeUndefined();
});

test("#7884: der er kun ét angreb: fra start og et sted afløser hinanden, og fjernes det, står han som før", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r1");
  const pick = async (key: string) => { await opener(orders, phone).click(); await choice(orders, key).click(); };
  await pick("start");
  await pick("climb:3");
  const line = today(panel, orders, phone);
  await expect(line).toContainText("Angriber på Mont Salève");
  await pick("start");
  await expect(line).not.toContainText("Mont Salève");
  await opener(orders, phone).click();
  await expect(choice(orders, "start").locator("svg")).toHaveCount(1);
  await expect(choice(orders, "climb:3").locator("svg")).toHaveCount(0);
  await choice(orders, "stay").click();
  await expect(line).toContainText("Bliver i feltet");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r1");
  expect(mine?.plan).toEqual(FOLLOW);
  expect(mine?.stay_in_bunch_7884).toBe(true);
});

test("#7884: Let, Normal og Hård lader angrebet fra start stå, og et nyt tryk giver dagen igen", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  const line = today(panel, orders, phone);
  const easy = line.getByRole("button", { name: /^Let/ });
  await easy.click();
  await expect(easy).toHaveAttribute("aria-pressed", "true");
  await expect(opener(orders, phone)).toHaveAccessibleDescription("Fra start Meget hård");
  await page.waitForTimeout(450); // længere end et dobbelttryk
  await easy.click();
  await expect(easy).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(450); // længere end et dobbelttryk
  await easy.click();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual([{ task: "attack" }, { task: "stay_sheltered", from: { at: "kom", kom_index: 0 } }]);
});

test("#7884: opgaven, som angrebet fra start dækker, kommer igen, også når en anden del er ændret", async ({ page }) => {
  const plan: Leg[] = [{ task: "follow_moves" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  await orders.getByRole("button", { name: /^(De sidste 10 km|Sidste 10 km)/i }).filter({ hasText: /Kør for resultat/ }).first().click();
  await orders.locator('[data-task-choice="ride_in"]').click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription("Fra start Meget hård");
  if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click();
  else { await opener(orders, phone).click(); await choice(orders, "self").click(); }
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual([{ task: "follow_moves" }, { task: "ride_in", from: { at: "final_km" } }]);
});

test("#7884: angriber han hele dagen, og får midten en anden opgave, er der stadig kun ét angreb", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: [{ task: "breakaway" }] }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  await orders.getByRole("button", { name: /^Til de sidste 10 km/i }).filter({ hasText: /Angrib/ }).first().click();
  await orders.locator('[data-task-choice="follow_moves"]').click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription("Fra start Meget hård");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = () => saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan;
  expect(mine()).toEqual([{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }]);
  if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click();
  else { await opener(orders, phone).click(); await choice(orders, "self").click(); }
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(1);
  expect(mine()?.[0], "udbruddet kommer igen").toEqual({ task: "breakaway" });
});

test("#7884: Kassér glemmer også opgaven, som et kasseret angreb dækkede", async ({ page }) => {
  const plan: Leg[] = [{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
  let orders = await openRider(page, panel, phone, "r1");
  const pick = async (key: string) => { await opener(orders, phone).click(); await choice(orders, key).click(); };
  const remove = async () => { if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click(); else await pick("self"); };
  await remove();
  await orders.getByRole("button", { name: /^Til Col de la Colombière/i }).filter({ hasText: /Bliv i læ/ }).first().click();
  await orders.locator('[data-task-choice="ride_for_result"]').click();
  await pick("start");
  if (phone) await page.keyboard.press("Escape");
  // En ændring hos en anden rytter, så der er noget at kassere.
  const other = await openRider(page, panel, phone, "r2");
  await today(panel, other, phone, "r2").getByRole("button", { name: /^Let/ }).click();
  if (phone) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Kassér/ }).filter({ visible: true }).first().click();
  if (phone) orders = await openRider(page, panel, phone, "r1"); // på computeren er rækken stadig åben
  await remove();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan?.[0]).toEqual({ task: "stay_sheltered" });
});

test("#7884: angriber han fra start, kan midten få en opgave, også når han har en ordre for, hvis han bliver sat", async ({ page }) => {
  const dropped: Leg = { task: "ride_in", from: { at: "dropped" } };
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [...PLAN.riders.slice(0, 2), { rider_id: "r3", plan: [{ task: "breakaway" }, dropped] }] } });
  const orders = await openRider(page, panel, phone, "r3");
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  await orders.getByRole("button", { name: /^Til de sidste 10 km/i }).filter({ hasText: /Angrib/ }).first().click();
  await orders.locator('[data-task-choice="ride_for_result"]').click();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r3")?.plan).toEqual([{ task: "attack" }, { task: "ride_for_result", from: { at: "kom", kom_index: 0 } }, dropped]);
});

test("#7884: er angrebet gemt, husker Kassér stadig opgaven, det dækker", async ({ page }) => {
  const plan: Leg[] = [{ task: "follow_moves" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
  let orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBe(1);
  if (phone && await orders.isVisible()) await page.keyboard.press("Escape");
  // En ændring hos en anden rytter kasseres.
  const other = await openRider(page, panel, phone, "r2");
  await today(panel, other, phone, "r2").getByRole("button", { name: /^Let/ }).click();
  if (phone) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Kassér/ }).filter({ visible: true }).first().click();
  if (phone || !(await panel.locator("[data-tactics-orders=r1]").filter({ visible: true }).count())) orders = await openRider(page, panel, phone, "r1");
  if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click();
  else { await opener(orders, phone).click(); await choice(orders, "self").click(); }
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBe(2);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual(plan);
});

test("#7884: Kassér på en anden etape gør ikke et ugemt valg til det gemte", async ({ page }) => {
  const plan: Leg[] = [{ task: "follow_moves" }, { task: "ride_for_result", from: { at: "kom", kom_index: 0 } }, { task: "follow_moves", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
  const close = async (orders: Locator) => { if (phone && await orders.isVisible()) await page.keyboard.press("Escape"); };
  const open = async (id: string) => (phone || !(await panel.locator(`[data-tactics-orders=${id}]`).filter({ visible: true }).count()) ? openRider(page, panel, phone, id) : panel.locator(`[data-tactics-orders=${id}]`).filter({ visible: true }));
  const remove = async (orders: Locator) => { if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click(); else { await opener(orders, phone).click(); await choice(orders, "self").click(); } };
  const easyThenDiscard = async () => {
    const other = await open("r2");
    await today(panel, other, phone, "r2").getByRole("button", { name: /^Let/ }).click();
    await close(other);
    await page.getByRole("button", { name: /^Kassér/ }).filter({ visible: true }).first().click();
  };
  const stage = async (n: number) => {
    await page.getByRole("button", { name: new RegExp(`^Etape ${n} `) }).filter({ visible: true }).first().click();
    await expect(page.getByRole("heading", { name: `Ordrer til etape ${n}` }).filter({ visible: true }).first()).toBeVisible();
  };
  // Gemt på etape 2: angrebet fra start dækker "Følg de bedste".
  let orders = await open("r1");
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBe(1);
  // Ikke gemt: nu dækker det "Bliv i læ". Ordren ser ud som den gemte.
  await close(orders);
  orders = await open("r1");
  await remove(orders);
  await orders.getByRole("button", { name: /^Til / }).filter({ hasText: /Følg/ }).first().click();
  await orders.locator('[data-task-choice="stay_sheltered"]').click();
  await opener(orders, phone).click();
  await choice(orders, "start").click();
  await close(orders);
  await expect(page.getByRole("button", { name: /^Kassér/ }).filter({ visible: true }), "ordren er den gemte, så der er intet at kassere").toHaveCount(0);
  await stage(3);
  await easyThenDiscard();
  await stage(2);
  await page.waitForTimeout(700); // to tryk tæt på hinanden på samme knap er ét dobbelttryk (#8419)
  await easyThenDiscard();
  orders = await open("r1");
  await remove(orders);
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBe(2);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan, "den gemte opgave").toEqual(plan);
});

test("#7884: bliver han udbrudsjæger, gemmes \"Bliv i feltet\" ikke skjult, og siden siger det samme som serveren", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: [{ task: "stay_sheltered" }], stay_in_bunch_7884: true }, ...PLAN.riders.slice(1)] } });
  let orders = await openRider(page, panel, phone, "r1");
  await expect(today(panel, orders, phone)).toContainText("Bliver i feltet");
  const role = async (from: RegExp, to: RegExp) => {
    await today(panel, orders, phone).getByRole("button", { name: from }).first().click();
    const picker = phone ? orders : panel.locator("[data-tactics-rider=r1]").filter({ visible: true }).locator("xpath=following-sibling::tr[1]");
    await picker.getByRole("button", { name: to }).filter({ visible: true }).first().click();
  };
  await role(/^Kaptajn/, /^Udbrudsjæger/);
  await expect(today(panel, orders, phone)).not.toContainText("Bliver i feltet");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r1");
  expect(mine?.plan?.length).toBeGreaterThan(0);
  expect(mine?.stay_in_bunch_7884).toBeUndefined();
  if (!(await orders.isVisible())) orders = await openRider(page, panel, phone, "r1");
  await role(/^Udbrudsjæger/, /^Kaptajn/);
  await expect(today(panel, orders, phone), "valget er væk hos serveren, så siden viser det heller ikke").not.toContainText("Bliver i feltet");
});

for (const [first, last, label, keys] of [
  [{ at: "climb_start", kom_index: 0 }, { at: "climb_start", kom_index: 1 }, ["Col de la Colombière", "Col du Granier"], ["climb:0", "climb:1"]],
  [{ at: "climb_start", kom_index: 1 }, { at: "finale" }, ["Col du Granier", "De sidste 10 km"], ["climb:1", "finale"]],
] as const) {
  test(`#7884: en plan med angreb to steder (${keys.join(" og ")}): feltet viser begge, og et valg giver ét`, async ({ page }) => {
    const plan: Leg[] = [{ task: "stay_sheltered" }, { task: "attack", from: first }, { task: "attack", from: last }];
    const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan, long_attack_route_7884: "e2e-7884" }, ...PLAN.riders.slice(1)] } });
    const orders = await openRider(page, panel, phone, "r1");
    const field = phone ? orders.locator("[data-attack-chosen]") : opener(orders, phone);
    for (const name of label) await expect(field).toContainText(name);
    await expect(today(panel, orders, phone)).toContainText(`Angriber på ${label[0]}`);
    await expect(today(panel, orders, phone)).toContainText(keys[1] === "finale" ? "Angriber i finalen" : `Angriber på ${label[1]}`);
    if (!phone) expect(await field.locator(".truncate").evaluate((el) => el.scrollWidth <= el.clientWidth), "intet afskåret").toBe(true);
    await expect(orders.getByText(/Ét forsøg/)).toHaveCount(0);
    await shot(page, `to-steder-${keys[1].replace(":", "")}`, phone, field);
    await opener(orders, phone).click();
    const on = phone ? "aria-pressed" : "aria-checked";
    for (const key of keys) await expect(choice(orders, key)).toHaveAttribute(on, "true");
    await expect(orders.locator(`[data-attack-choice][${on}="true"]`)).toHaveCount(2);
    await expect(orders.getByText(/Ét forsøg/), "listen lover ikke ét forsøg").toHaveCount(0);
    await shot(page, `to-steder-${keys[1].replace(":", "")}-aaben`, phone, choice(orders, keys[1]));
    await choice(orders, keys[0]).click();
    await expect(field).not.toContainText(label[1]);
    await opener(orders, phone).click();
    await expect(orders.getByText(/Ét forsøg/).first()).toBeVisible();
    await opener(orders, phone).click();
    await saveButton(panel, orders, phone).click();
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan?.filter((leg) => leg.task === "attack")).toEqual([{ task: "attack", from: first }]);
  });
}

for (const [name, last, start, other, only] of [
  ["på en stigning", { at: "kom", kom_index: 1 }, "Fra start · Col du Granier", "climb:1", { at: "climb_start", kom_index: 1 }],
  ["på de sidste 10 km", { at: "final_km" }, "Fra start · De sidste 10 km", "finale", { at: "finale" }],
] as const) {
  test(`#7884: en gammel plan med to angreb, fra start og ${name}: feltet viser begge, og et valg giver ét`, async ({ page }) => {
    const plan: Leg[] = [{ task: "attack" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, { task: "attack", from: last }];
    const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
    const orders = await openRider(page, panel, phone, "r1");
    // Begge står i dagens linje og i feltet, og siden lover ikke ét forsøg.
    await expect(today(panel, orders, phone)).toContainText(other === "finale" ? "Angriber i finalen" : "Angriber på Col du Granier");
    await expect(today(panel, orders, phone)).toContainText("Angreb");
    const field = phone ? orders.locator("[data-attack-chosen]") : opener(orders, phone);
    await expect(field).toContainText(start);
    await expect(orders.getByText(/^Ét forsøg/)).toHaveCount(0);
    if (!phone) expect(await field.locator(".truncate").evaluate((el) => el.scrollWidth <= el.clientWidth), "intet afskåret").toBe(true);
    await shot(page, `to-angreb-${other.replace(":", "")}`, phone, field);
    await opener(orders, phone).click();
    const on = phone ? "aria-pressed" : "aria-checked";
    for (const key of ["start", other]) await expect(choice(orders, key)).toHaveAttribute(on, "true");
    await expect(orders.getByText(/Ét forsøg/), "listen lover ikke ét forsøg").toHaveCount(0);
    await choice(orders, other).click();
    await expect(field).not.toContainText("Fra start");
    await saveButton(panel, orders, phone).click();
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    const attacks = saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan?.filter((leg) => leg.task === "attack");
    expect(attacks).toEqual([{ task: "attack", from: only }]);
  });
}

test("#7884: har han allerede tre opgaver, kan han ikke angribe fra start, og siden siger hvorfor", async ({ page }) => {
  const plan: Leg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }, { task: "ride_in", from: { at: "dropped" } }];
  const { panel, phone } = await openTactics(page, { plan: { ...PLAN, riders: [...PLAN.riders.slice(0, 2), { rider_id: "r3", plan }] } });
  const orders = await openRider(page, panel, phone, "r3");
  await opener(orders, phone).click();
  await expect(choice(orders, "start")).toHaveAttribute("aria-disabled", "true");
  await expect(choice(orders, "start")).toContainText("Han kan højst have tre opgaver.");
  await shot(page, "fra-start-spaerret", phone, choice(orders, "start"));
  await choice(orders, "start").click({ force: true });
  await expect(today(panel, orders, phone, "r3"), "et tryk ændrer intet").toContainText("Normal dag");
});

test("#7884: en hjælper kan ikke angribe fra start, og et gemt angreb fra start står i feltet", async ({ page }) => {
  const { panel, phone } = await openTactics(page, { plan: { ...PLAN, riders: [PLAN.riders[0], PLAN.riders[1], { rider_id: "r3", plan: [{ task: "attack" }, { task: "ride_for_result", from: { at: "kom", kom_index: 1 } }] }] } });
  const helper = await openRider(page, panel, phone, "r2");
  await opener(helper, phone).click();
  await expect(choice(helper, "climb:0")).toBeVisible();
  await expect(choice(helper, "start")).toHaveCount(0);
  await page.keyboard.press("Escape");
  if (phone) await page.keyboard.press("Escape");
  const hunter = await openRider(page, panel, phone, "r3");
  await expect(opener(hunter, phone)).toHaveAccessibleDescription("Fra start Meget hård");
});

test("#7884: et gammelt angreb fra toppen begynder ved foden, siden siger det, og det kan gemmes", async ({ page }) => {
  const top: Leg[] = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 1 } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: top }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await expect(opener(orders, phone)).toHaveAccessibleDescription(phone ? "Col du Granier, fra km 80 Meget hård" : "Col du Granier Meget hård");
  const note = "Når du gemmer, begynder hans angreb ved foden af stigningen i stedet for på toppen. Etape 2.";
  if (phone) await expect(orders.getByText(note)).toBeVisible();
  else {
    await panel.locator("[data-tactics-rider=r1]").filter({ visible: true }).getByTestId("role-note-mark").click();
    await expect(panel.getByTestId("role-note")).toHaveText(note);
  }
  expect(saved, "intet er gemt, før spilleren gør det").toHaveLength(0);
  await shot(page, "gammelt-angreb", phone);
  await opener(orders, phone).click();
  await expect(choice(orders, "climb:1")).toHaveAttribute(phone ? "aria-pressed" : "aria-checked", "true");
  await choice(orders, "climb:3").click();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual([{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 3 } }]);
});

test("#7884: et gammelt angreb på de sidste 10 km står i feltet, og et nyt valg tager dets plads", async ({ page }) => {
  const last: Leg[] = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: last }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await expect(orders.getByText("Rytteren vælger selv")).toHaveCount(0);
  await expect(phone ? orders.locator("[data-attack-chosen=old]") : opener(orders, phone)).toContainText("Angriber i finalen");
  await opener(orders, phone).click();
  await expect(choice(orders, "old"), "det gamle angreb er markeret i listen").toHaveAttribute(phone ? "aria-pressed" : "aria-checked", "true");
  await choice(orders, "stay").click();
  await expect(today(panel, orders, phone)).toContainText("Bliver i ly · Bliver i feltet");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")).toMatchObject({ plan: [{ task: "stay_sheltered" }], stay_in_bunch_7884: true });
});

test("#7884: angrebet står i rutens rækkefølge, og hverken let, normal eller hård lyser", async ({ page }) => {
  const calm: Leg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
  const { panel, phone } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: calm }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  const lit = today(panel, orders, phone).getByRole("button", { pressed: true }).filter({ hasText: /^(Let|Normal|Hård)/ });
  await expect(lit).toHaveCount(1);
  await opener(orders, phone).click();
  await choice(orders, "climb:1").click();
  await expect(today(panel, orders, phone)).toContainText("Bliver i ly · Angriber på Col du Granier · Kører roligt i mål");
  await expect(today(panel, orders, phone)).toContainText("Meget hård dag");
  await expect(lit).toHaveCount(0);
  // Et tryk får svar på knappen, angrebet bliver stående, og et nyt tryk giver planen igen.
  const effort = (name: string) => today(panel, orders, phone).getByRole("button", { name: new RegExp(`^${name}`) });
  await effort("Normal").click();
  await expect(lit).toHaveText(/^Normal/);
  await expect(today(panel, orders, phone)).toContainText("Kører for et resultat · Angriber på Col du Granier");
  await shot(page, "normal-med-angreb", phone);
  await page.waitForTimeout(450); // længere end et dobbelttryk
  await effort("Normal").click();
  await expect(lit).toHaveCount(0);
  await expect(today(panel, orders, phone)).toContainText("Bliver i ly · Angriber på Col du Granier · Kører roligt i mål");
  // "Let" er det, han gør i forvejen. Også det tryk skal kunne ses og fjernes.
  await effort("Let").click();
  await expect(lit).toHaveText(/^Let/);
  await page.waitForTimeout(450); // længere end et dobbelttryk
  await effort("Let").click();
  await expect(lit).toHaveCount(0);
});

test("#7884: angriber en udbrudsjæger hele dagen, er det hans ene angreb, og et nyt tryk giver stedet igen", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r3");
  await opener(orders, phone).click();
  await choice(orders, "climb:3").click();
  const line = today(panel, orders, phone, "r3");
  await expect(line).toContainText("Angriber på Mont Salève");
  const hard = line.getByRole("button", { name: /^Hård/ });
  await hard.click();
  await expect(line).not.toContainText("Mont Salève");
  await expect(hard).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(450); // længere end et dobbelttryk
  await hard.click();
  await expect(line).toContainText("Angriber på Mont Salève");
  await page.waitForTimeout(450); // længere end et dobbelttryk
  await hard.click();
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r3");
  expect(mine?.plan).toEqual([{ task: "attack" }]);
  expect(mine?.long_attack_route_7884).toBeUndefined();
});

test("#7884: opgaven under et angreb på de sidste 10 km ændres ikke af et valg i et andet felt", async ({ page }) => {
  const plan: Leg[] = [{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }, { task: "ride_in", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "finale").click();
  await orders.getByRole("button", { name: /^Til de sidste 10 km/i }).filter({ hasText: /Følg angrebene/ }).first().click();
  await orders.locator('[data-task-choice="ride_for_result"]').click();
  if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click();
  else { await opener(orders, phone).click(); await choice(orders, "self").click(); }
  await expect(today(panel, orders, phone)).toContainText("Kører for et resultat · Kører roligt i mål");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan).toEqual([plan[0], { task: "ride_for_result", from: { at: "kom", kom_index: 0 } }, plan[2]]);
});

test("#7884: et angreb på de sidste 10 km er opgaven dér, og den gamle opgave kommer igen", async ({ page }) => {
  const plan: Leg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan, stay_in_bunch_7884: true }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "finale").click();
  await expect(today(panel, orders, phone)).toContainText("Bliver i ly · Angriber i finalen");
  const lastPart = orders.getByRole("button", { name: /^(De sidste 10 km|Sidste 10 km)/i }).filter({ hasText: /Angrib/ }).first();
  await expect(lastPart).toBeVisible();
  await shot(page, "finalen", phone);
  // Krydset på telefonen giver alt igen, også "Bliv i feltet". På computeren vælges "Bliv i feltet" i listen.
  if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click();
  else { await opener(orders, phone).click(); await choice(orders, "stay").click(); }
  await expect(today(panel, orders, phone)).toContainText("Kører for et resultat · Bliver i feltet");
  // En anden opgave på de sidste 10 km tager angrebets plads.
  await opener(orders, phone).click();
  await choice(orders, "finale").click();
  await lastPart.click();
  await orders.locator('[data-task-choice="follow_moves"]').click();
  await expect(today(panel, orders, phone)).not.toContainText("Angriber");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r1");
  expect(mine?.plan).toEqual([{ task: "stay_sheltered" }, { task: "follow_moves", from: { at: "final_km" } }]);
  expect(mine?.long_attack_route_7884).toBeUndefined();
  expect(mine?.stay_in_bunch_7884, "et valgt angreb fjerner det for alvor").toBeUndefined();
});

test("#7884: en hjælper uden egne opgaver står igen uden plan, når angrebet fjernes", async ({ page }) => {
  const { panel, phone } = await openTactics(page, { plan: { ...PLAN, riders: [PLAN.riders[0], { rider_id: "r2", stay_in_bunch_7884: true }, PLAN.riders[2]] } });
  const orders = await openRider(page, panel, phone, "r2");
  await expect(orders.getByText("Bliv i feltet", { exact: true })).toBeVisible();
  await opener(orders, phone).click();
  await choice(orders, "climb:3").click();
  await expect(today(panel, orders, phone, "r2")).toContainText("Angriber på Mont Salève");
  if (phone) { await orders.getByRole("button", { name: /^Fjern: / }).click(); await expect(orders.getByText("Bliv i feltet", { exact: true })).toBeVisible(); }
  else { await opener(orders, phone).click(); await choice(orders, "remove").click(); await expect(opener(orders, phone)).toContainText("Bliv i feltet"); }
  await opener(orders, phone).click();
  await expect(choice(orders, "stay"), "han har ingen plan, så han kan stadig vælge selv").toBeVisible();
});

test("#7884: holdplanen Etapesejr angriber fra foden med det samme, også når den bruges på flere etaper", async ({ page }) => {
  const { panel, phone, saved, filled } = await openTactics(page, { fill: true });
  if (phone) await page.getByTestId("tactics-phone-plan-field").click();
  await page.getByTestId("team-plan-stage").locator("visible=true").click();
  if (phone) await page.getByTestId("tactics-phone-plan-field").click();
  await page.getByTestId("team-plan-same-type").locator("visible=true").click();
  const save = page.getByRole("button", { name: "Gem taktik", exact: true }).filter({ visible: true }).first();
  await save.hover();
  await save.click();
  await expect.poll(() => filled.size).toBe(1);
  const attack = { task: "attack", from: { at: "climb_start", kom_index: 3 } };
  for (const order of [saved.at(-1), filled.get(3)]) {
    const mine = order?.riders.find((r) => r.rider_id === "r1");
    expect(mine?.plan).toEqual([{ task: "stay_sheltered" }, attack]);
    expect(mine?.long_attack_route_7884).toBe("e2e-7884");
  }
  await expect(page.getByTestId("team-plan-multi-stage")).toHaveCount(0);
  const orders = await openRider(page, panel, phone, "r1");
  await expect(today(panel, orders, phone)).toContainText("Bliver i ly · Angriber på Mont Salève");
  await expect(page.getByText(/ved foden af stigningen/)).toHaveCount(0);
  await expect(orders.getByRole("button", { name: /Følg holdets plan/ })).toHaveCount(0);
});

test("#7884: et angreb på de sidste 10 km kan fjernes, når kaptajnen er blevet hjælper", async ({ page }) => {
  const plan: Leg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const { panel, phone } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan }, ...PLAN.riders.slice(1)] } });
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await choice(orders, "finale").click();
  await expect(today(panel, orders, phone)).toContainText("Angriber i finalen");
  await today(panel, orders, phone).getByRole("button", { name: /^Kaptajn/ }).click();
  const picker = phone ? orders : panel.locator("[data-tactics-rider=r1]").filter({ visible: true }).locator("xpath=following-sibling::tr[1]");
  await picker.getByRole("button", { name: /^Hjælper/ }).filter({ visible: true }).first().click();
  await expect(today(panel, orders, phone).getByRole("button", { name: /^Hjælper/ }).first()).toBeVisible();
  await expect(today(panel, orders, phone)).toContainText("Angriber i finalen");
  if (phone) await orders.getByRole("button", { name: /^Fjern: / }).click();
  else { await opener(orders, phone).click(); await choice(orders, "remove").click(); }
  await expect(today(panel, orders, phone)).not.toContainText("Angriber");
});

test("#7884: \"Bliv i feltet\" kommer igen, når spilleren har prøvet Etapesejr og vælger en anden holdplan", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, { plan: { ...PLAN, riders: [{ rider_id: "r1", plan: FOLLOW, stay_in_bunch_7884: true }, ...PLAN.riders.slice(1)] } });
  const pick = async (kind: string) => {
    if (phone) await page.getByTestId("tactics-phone-plan-field").click();
    await page.getByTestId(`team-plan-${kind}`).locator("visible=true").click();
  };
  await pick("stage");
  await pick("gc");
  const orders = await openRider(page, panel, phone, "r1");
  await expect(today(panel, orders, phone)).toContainText("Bliver i feltet");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  const mine = saved.at(-1)?.riders.find((r) => r.rider_id === "r1");
  expect(mine?.stay_in_bunch_7884).toBe(true);
  expect(mine?.plan?.some((leg) => leg.task === "attack")).toBe(false);
});

test("#7884: en hjælper med opgaver angriber aldrig selv, så han får kun stederne", async ({ page }) => {
  const { panel, phone } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r2");
  await opener(orders, phone).click();
  await expect(choice(orders, "stay")).toHaveCount(0);
  await expect(orders.locator("[data-attack-choice]")).toHaveCount(phone ? 5 : 6); // computerens liste har også "Intet angreb"
  await expect(orders.getByText("Rytteren vælger selv")).toHaveCount(0);
});

test("#7884: listen virker fra tastaturet, og Escape giver knappen fokus igen", async ({ page }) => {
  const { panel, phone } = await openTactics(page, { language: "en" });
  const orders = await openRider(page, panel, phone, "r1");
  const button = opener(orders, phone);
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(choice(orders, "stay")).toContainText("Stay in the bunch");
  if (phone) { await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await expect(choice(orders, "stay")).toBeFocused(); await page.keyboard.press("Enter"); }
  else {
    await expect(choice(orders, "self")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(choice(orders, "stay")).toBeFocused();
    await page.keyboard.press("Enter");
  }
  await expect(button).toBeFocused();
  await expect(today(panel, orders, phone)).toContainText("Stays in the bunch");
});

for (const language of ["en", "es", "fr", "nl"]) {
  test(`#7884: feltet er oversat og bliver inde på skærmen (${language})`, async ({ page }) => {
    const { panel, phone } = await openTactics(page, { language });
    const orders = await openRider(page, panel, phone, "r1");
    const button = phone ? opener(orders, phone) : orders.getByRole("button", { name: /^(Attack|Ataque|Attaque|Aanval): / });
    await button.click();
    await expect(choice(orders, "stay")).toBeVisible();
    const text = (await orders.innerText()).toLowerCase();
    expect(text).not.toContain("attack7884");
    const width = page.viewportSize()!.width;
    for (const key of ["self", "start", "climb:2", "finale"]) { const box = (await choice(orders, key).boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width); }
    await shot(page, `aaben-${language}`, phone, choice(orders, "climb:1"));
  });
}

test("#7884: listen viser og siger, hvad der er valgt, og hvad det koster", async ({ page }) => {
  const { panel, phone } = await openTactics(page);
  const orders = await openRider(page, panel, phone, "r1");
  if (phone) await expect(opener(orders, phone)).toHaveAccessibleDescription("Rytteren vælger selv");
  await opener(orders, phone).click();
  await expect(choice(orders, "climb:3")).toHaveAccessibleDescription(/^Meget hård\. Ét forsøg\./);
  await expect(choice(orders, "climb:3").locator("svg")).toHaveCount(0);
  await choice(orders, "climb:3").click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription(phone ? "Mont Salève, fra km 128 Meget hård" : "Mont Salève Meget hård");
  await opener(orders, phone).click();
  await expect(choice(orders, "climb:3").locator("svg")).toHaveCount(1);
  await expect(choice(orders, "climb:1").locator("svg")).toHaveCount(0);
  // Fokusrammen ligger inden i rækken, så listens kant ikke klipper den.
  await page.keyboard.press("ArrowDown");
  await choice(orders, "climb:3").focus();
  expect(await choice(orders, "climb:3").evaluate((el) => getComputedStyle(el).outlineOffset)).toBe("-2px");
});

test("#7884: på en 1366 px bred og lav skærm kan hele listen ses, og et valgt sted flytter ikke de andre ordrer", async ({ page }) => {
  const { panel, phone } = await openTactics(page);
  test.skip(phone, "telefonen folder listen ud i arket");
  await page.setViewportSize({ width: 1366, height: 768 });
  const orders = await openRider(page, panel, phone, "r1");
  const extra = orders.getByText("Ekstra ordrer", { exact: true });
  const line = async () => Math.round(((await extra.boundingBox())?.y ?? 0) - ((await orders.getByText("De sidste 10 km", { exact: true }).first().boundingBox())?.y ?? 0));
  const button = opener(orders, phone);
  await button.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 560));
  await button.click();
  const menu = await page.getByRole("menu").boundingBox();
  expect(menu && menu.y >= 0 && menu.y + menu.height <= 768, JSON.stringify(menu)).toBe(true);
  const before = await extra.boundingBox();
  expect(await line()).toBe(0);
  await choice(orders, "climb:0").click(); // Col de la Colombière
  expect(await line()).toBe(0);
  expect(Math.abs(((await extra.boundingBox())?.x ?? 0) - (before?.x ?? 0))).toBeLessThan(6);
});

const PAVED = {
  profile_type: "cobbles", finale_type: "breakaway", distance_km: 200, elevation_gain_m: 1400,
  climbs: [
    { name: "Berendries", category: "3", crest_km: 131, length_km: 0.9, avg_gradient: 7 },
    { name: "Molenhoek", category: "4", crest_km: 150, length_km: 0.8, avg_gradient: 6 },
    { name: "Muur van Geraardsbergen", category: "3", crest_km: 186, length_km: 1.1, avg_gradient: 9.3 },
  ],
  sectors: [
    { kind: "cobbles", name: "Haaghoek", start_km: 112, length_km: 2 },
    { kind: "cobbles", name: "Paddestraat", start_km: 148, length_km: 2.4 },
    { kind: "gravel", name: "Holleweg", start_km: 160, length_km: 1.3 },
    { kind: "cobbles", name: "Muur van Geraardsbergen", start_km: 185, length_km: 1.1 },
  ],
  segments: [
    { kind: "flat", from_km: 0, to_km: 112 }, { kind: "cobbles", from_km: 112, to_km: 114, sector_name: "Haaghoek", stars: 2 },
    { kind: "flat", from_km: 114, to_km: 130.1 }, { kind: "climb", from_km: 130.1, to_km: 131, category: "3", avg_gradient: 7, top_elevation_m: 100 },
    { kind: "flat", from_km: 131, to_km: 148 }, { kind: "cobbles", from_km: 148, to_km: 150.4, sector_name: "Paddestraat", stars: 5 },
    { kind: "flat", from_km: 150.4, to_km: 160 }, { kind: "cobbles", from_km: 160, to_km: 161.3, sector_name: "Holleweg", stars: 3 },
    { kind: "flat", from_km: 161.3, to_km: 184.9 }, { kind: "climb", from_km: 184.9, to_km: 186, category: "3", avg_gradient: 9.3, top_elevation_m: 110 }, { kind: "flat", from_km: 186, to_km: 200 },
  ],
};
const DESCENT = {
  profile_type: "high_mountain", finale_type: "descent_finish", distance_km: 140,
  climbs: [{ name: "Col de Vence", category: "1", crest_km: 60, length_km: 10, avg_gradient: 7 }, { name: "Côte de Portet", category: "2", crest_km: 121, length_km: 8, avg_gradient: 8.4 }],
  segments: [{ kind: "flat", from_km: 0, to_km: 50 }, { kind: "climb", from_km: 50, to_km: 60, category: "1" }, { kind: "flat", from_km: 60, to_km: 113 }, { kind: "climb", from_km: 113, to_km: 121, category: "2" }, { kind: "descent", from_km: 121, to_km: 140 }],
};

test("#7884: et stykke brosten eller grus er et sted med navn, underlag og længde, og angrebet bliver gemt dér", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, { own: false, profile: PAVED }); // som ved tænding: egne sene angreb er en anden kontakt
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  for (const [key, text] of [
    ["sector:0", /Haaghoek\s*Brosten, 2 km\s*km 112/], ["climb:0", /Berendries\s*Kort bakke, 0,9 km\s*fod km 130/], ["sector:1", /Paddestraat\s*Hårde brosten og bakken Molenhoek, 2,4 km\s*km 148/],
    ["sector:2", /Holleweg\s*Grus, 1,3 km\s*km 160/], ["climb:2", /Muur van Geraardsbergen\s*Stejl bakke på brosten, 1,1 km\s*fod km 185/], ["finale", /De sidste 10 km\s*km 190/],
  ] as const) await expect(choice(orders, key)).toHaveText(text);
  await expect(choice(orders, "climb:1")).toHaveCount(0); // Molenhoek ligger i Paddestraat
  await expect(choice(orders, "sector:0")).toHaveAccessibleDescription(/^Meget hård\. Ét forsøg\./);
  if (phone) expect((await choice(orders, "sector:0").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, "brosten-aaben", phone, choice(orders, "sector:1"));
  await choice(orders, "sector:1").click();
  await expect(opener(orders, phone)).toHaveAccessibleDescription(phone ? "Paddestraat, fra km 148 Meget hård" : "Paddestraat Meget hård");
  await expect(today(panel, orders, phone)).toContainText("Angriber på Paddestraat");
  await shot(page, "brosten-valgt", phone, opener(orders, phone));
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan?.find((l) => l.task === "attack")?.from).toEqual({ at: "sector_start", sector_index: 1 });
});

test("#7884: begynder den sidste del på en top, siger siden toppen og afstanden, ikke 10 km", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, { own: false, profile: DESCENT });
  const orders = await openRider(page, panel, phone, "r1");
  await opener(orders, phone).click();
  await expect(choice(orders, "finale")).toHaveText(/Toppen af Côte de Portet\s*19 km til mål\s*km 121/);
  await shot(page, "sidste-del-aaben", phone, choice(orders, "finale"));
  await choice(orders, "finale").click();
  if (phone) await expect(opener(orders, phone)).toHaveAccessibleDescription("Toppen af Côte de Portet, 19 km til mål Meget hård");
  await saveButton(panel, orders, phone).click();
  await expect.poll(() => saved.at(-1)?.riders.find((r) => r.rider_id === "r1")?.plan?.at(-1)).toEqual({ task: "attack", from: { at: "finale" } });
});

for (const language of ["en", "es", "fr", "nl"]) {
  test(`#7884: stederne på brosten og grus er oversat og bliver inde på skærmen (${language})`, async ({ page }) => {
    const { panel, phone } = await openTactics(page, { language, profile: PAVED });
    const orders = await openRider(page, panel, phone, "r1");
    await (phone ? opener(orders, phone) : orders.getByRole("button", { name: /^(Attack|Ataque|Attaque|Aanval): / })).click();
    await expect(choice(orders, "sector:1")).toBeVisible();
    expect((await orders.innerText()).toLowerCase()).not.toContain("attack7884");
    const width = page.viewportSize()!.width;
    for (const key of ["sector:0", "sector:1", "sector:2", "climb:2"]) { const box = (await choice(orders, key).boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width); }
    await shot(page, `brosten-${language}`, phone, choice(orders, "sector:1"));
  });
}
