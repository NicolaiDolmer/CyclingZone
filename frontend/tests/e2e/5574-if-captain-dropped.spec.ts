// #5574: hjælperens ordre "Hvis kaptajnen er sat", og #9895: assistentens forslag til kaptajnen, når
// holdet har en Sprinter. Serveren siger pr. løb, om reglerne gælder: uden dem er siden som før.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage, TEST_TEAM } from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000005574";
const STAGE = 2;
const NOW = new Date("2026-12-26T09:00:00Z");
const shots = process.env.CZ_5574_SHOTS === "1";
type Row = { rider_id: string; plan?: Array<{ task: string; from?: unknown }>; if_captain_dropped?: string };
type Order = { breakaway_stance: string; riders: Row[] };
const riders = [
  { rider_id: "r1", name: "Ada Pedersen", race_role: "captain", nationality_code: "dk", rating: 61, form: 82, fatigue: 26 },
  { rider_id: "r2", name: "Mikkel Hansen", race_role: "helper", nationality_code: "nl", rating: 58, form: 77, fatigue: 33 },
  { rider_id: "r3", name: "Pavel Novak", race_role: "helper", nationality_code: "fr", rating: 56, form: 79, fatigue: 30 },
];
const HELPER = [{ task: "shelter_leader" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }];
const PLAN: Order = { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER }] };

async function openTactics(page: Page, on: boolean, { language = "da", plan = PLAN, closesOnSave = false, closesOnFill = false, atomic = false, team = riders, events = null as object[] | null } = {}) {
  const done = events ? STAGE : 1; // med et løbsreferat er etapen kørt
  const race = {
    id: RACE_ID, name: "Tour des Alpes", race_type: "stage_race", race_class: "OtherWorldTourA", stages: 3, stages_completed: done,
    edition_year: 2026, status: "active", engine_rules_revision: "s5_profiles_v3", season: { id: "season-e2e", number: 1 },
  };
  const saved: Order[] = [];
  const together: number[][] = []; // etaperne, hvis roller og ordrer kom i ét gem
  let order: Order = plan, open = on;
  let overrides: Array<{ stage_number: number; rider_id: string }> = [];
  const filled = new Map<number, Order>();
  const without = (o: Order): Order => ({ ...o, riders: o.riders.map(({ if_captain_dropped: _gone, ...row }) => row) });
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, tactics_ready_7864: true } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute(events ? riders.map((r, i) => ({ id: `result-${r.rider_id}`, rider_id: r.rider_id, rider_name: r.name, team_id: TEST_TEAM.id, team_name: TEST_TEAM.name, stage_number: STAGE, result_type: "stage", rank: [38, 14, 52][i], finish_time: `+${i}:20` })) : []));
  await page.route("**/api/races/*/timeline**", (route) => json(route, events ? { timeline_version: 2, events, story: null, created_at: "2026-12-25T16:00:00Z" } : null));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2, 3].map((stage_number) => ({
    race_id: RACE_ID, stage_number, profile_type: "high_mountain", finale_type: "long_climb", distance_km: 150, elevation_gain_m: 3400,
    climbs: [
      { name: "Col de la Colombière", crest_km: 66, length_km: 11, avg_gradient: 7, category: "1" },
      { name: "Plateau de Solaison", crest_km: 150, length_km: 11, avg_gradient: 9, category: "HC", summit_finish: true },
    ], sprints: [], sectors: [], segments: [{ kind: "flat", from_km: 0, to_km: 150 }],
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { stages: number[]; overrides: typeof overrides; orders?: Array<{ stage_number: number; order: Order }> };
      overrides = [...overrides.filter((o) => !body.stages.includes(o.stage_number)), ...body.overrides.filter((o) => body.stages.includes(o.stage_number))];
      if (atomic && body.orders) { // #9993: serveren gemmer roller og ordrer samlet og siger, hvem valget mangler for
        const mine = body.orders.find((o) => o.stage_number === STAGE);
        if (mine) { saved.push(mine.order); order = without(mine.order); }
        open = false;
        together.push(body.stages);
        return json(route, { ok: true, orders_saved: body.orders.map((o) => o.stage_number), omitted_if_captain_dropped: body.orders.flatMap((o) => o.order.riders.filter((r) => r.if_captain_dropped).map((r) => r.rider_id)) });
      }
      return json(route, { ok: true });
    }
    return json(route, { enabled: true, intention_enabled: true, stages_completed: done, stage_count: 3, riders: team, overrides });
  });
  // "Brug på flere etaper": reglen lukker, netop når kopien gemmes.
  await page.route(`**/api/races/${RACE_ID}/tactics-fill`, (route) => {
    const body = route.request().postDataJSON() as { plans: Array<{ stage_number: number; overrides: typeof overrides; order: Order }> };
    open = false;
    for (const plan of body.plans) { overrides = [...overrides, ...plan.overrides]; filled.set(plan.stage_number, without(plan.order)); }
    return json(route, { ok: true, applied: body.plans.map((x) => x.stage_number), preserved: [], locked: [], omitted_if_captain_dropped: [...new Set(body.plans.flatMap((x) => x.order.riders.filter((row) => row.if_captain_dropped).map((row) => row.rider_id)))] });
  });
  await page.route(`**/api/races/${RACE_ID}/team-orders**`, (route) => {
    if (route.request().method() === "PUT") {
      const sent = route.request().postDataJSON() as Order;
      saved.push(sent);
      if (!closesOnSave) { order = sent; return json(route, { ok: true }); }
      const omitted = sent.riders.filter((r) => r.if_captain_dropped).map((r) => r.rider_id);
      open = false;
      order = without(sent);
      return json(route, { ok: true, omitted_if_captain_dropped: omitted });
    }
    return json(route, {
      stages_completed: done, stage_count: 3, riders: team, stage_plan_enabled: true, atomic_stage_save: closesOnFill, helper_if_captain_dropped_5574: open,
      stages: [1, 2, 3].map((n) => ({ stage_number: n, locked: n <= done, scheduled_at: new Date(NOW.getTime() + (n - 1) * 86_400_000).toISOString() })),
      orders: [{ stage_number: STAGE, ...order }, ...[...filled].map(([stage_number, o]) => ({ stage_number, ...o }))],
    });
  });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  if (shots) await page.setViewportSize({ width: phone ? 390 : 1440, height: 1000 });
  await login(page);
  await page.addInitScript((lang) => localStorage.setItem("cz_lang", lang), language);
  await page.goto(`/races/${RACE_ID}?stage=${STAGE}&tab=tactics`);
  const panel = page.locator('[data-race-page-version="v6"]').getByTestId("race-tactics-tab");
  if (!events) await expect(panel).toBeVisible({ timeout: 15_000 });
  return { panel, phone, saved, together };
}

async function openRider(page: Page, panel: Locator, phone: boolean, id: string): Promise<Locator> {
  if (phone) {
    await panel.locator(`[data-tactics-phone-rider=${id}] button[aria-haspopup=dialog]`).click();
    return page.getByTestId("tactics-phone-rider-sheet");
  }
  await panel.locator(`[data-tactics-rider=${id}]`).filter({ visible: true }).getByRole("button", { name: /Ordrer|Orders/ }).first().click();
  return panel.locator(`[data-tactics-orders=${id}]`).filter({ visible: true });
}
const field = (scope: Locator) => scope.getByRole("button", { name: /^(Hvis kaptajnen er sat|If the captain is dropped):/ });
const shot = async (page: Page, name: string, phone: boolean) => {
  if (shots) await page.screenshot({ path: evidenceShotPath(`pr-screens/5574/${name}-${phone ? "telefon" : "computer"}.png`), scale: "css" });
};

test("#5574: uden reglen er der intet felt", async ({ page }) => {
  const { panel, phone } = await openTactics(page, false);
  const orders = await openRider(page, panel, phone, "r2");
  await expect(orders.getByText("Til Col de la Colombière", { exact: true })).toBeVisible();
  await expect(field(page.locator("body"))).toHaveCount(0);
  await shot(page, "foer", phone);
});

test("#5574: hjælperen kan køre sit eget løb, og netop det bliver gemt ved siden af planen", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, true);
  const orders = await openRider(page, panel, phone, "r2");
  await expect(field(orders)).toContainText("Følg planen");
  await shot(page, "efter", phone);
  await field(orders).click();
  await page.getByRole("menuitemradio", { name: /Kør dit eget løb/ }).click();
  await expect(field(orders)).toContainText("Kør dit eget løb");
  await expect(page.getByText("Eget løb, hvis kaptajnen er sat").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/^Alle hjælpere kører deres eget løb/).filter({ visible: true }), "kun den ene af de to hjælpere").toHaveCount(0);
  await shot(page, "valgt", phone);
  await (phone ? orders : panel).getByRole("button", { name: /^Gem etape 2/ }).filter({ visible: true }).first().click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r2")).toMatchObject({ if_captain_dropped: "own_race", plan: HELPER });
});

test("#5574: kaptajnen har ikke feltet", async ({ page }) => {
  const { panel, phone } = await openTactics(page, true);
  const orders = await openRider(page, panel, phone, "r1");
  await expect(orders.getByText("Til Col de la Colombière", { exact: true })).toBeVisible();
  await expect(field(page.locator("body"))).toHaveCount(0);
});

test("#5574: har alle hjælpere ordren, advarer siden om, at kaptajnen bliver alene", async ({ page }) => {
  const riderRows = ["r2", "r3"].map((rider_id) => ({ rider_id, plan: HELPER, if_captain_dropped: "own_race" }));
  const { panel, phone } = await openTactics(page, true, { plan: { breakaway_stance: "let_go", riders: riderRows } });
  await expect(panel.getByText("Alle hjælpere kører deres eget løb, hvis kaptajnen er sat. Så er kaptajnen alene.").filter({ visible: true })).toHaveCount(1);
  await panel.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot(page, "advarsel", phone);
});

for (const atomic of [false, true]) test(`#5574: lukker reglen, mens siden er åben, siger siden det, og planen er gemt (${atomic ? "samlet gem" : "hver for sig"})`, async ({ page }) => {
  const { panel, phone, saved, together } = await openTactics(page, true, { closesOnSave: true, atomic, plan: { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER, if_captain_dropped: "own_race" }] } });
  const orders = await openRider(page, panel, phone, "r2");
  await (phone ? orders : panel.locator("[data-tactics-rider=r2]")).getByRole("button", { name: /^(Let|Hård)/ }).filter({ visible: true }).first().click();
  if (atomic) { // kun et nyt rollevalg sender rollerne, og så følger ordren med i samme gem
    if (phone) { await page.keyboard.press("Escape"); await expect(orders).toHaveCount(0); await openRider(page, panel, phone, "r3"); }
    await (phone ? orders : panel.locator("tr[data-tactics-rider=r3]")).getByRole("button", { name: "Hjælper", exact: true }).first().click();
    await (phone ? orders : panel.locator("tr[data-tactics-rider=r3]").locator("xpath=following-sibling::tr[1]")).getByRole("button", { name: /^Fri rolle/ }).filter({ visible: true }).first().click();
  }
  await (phone ? orders : panel).getByRole("button", { name: phone && atomic ? "Gem taktik" : /^Gem etape 2/ }).filter({ visible: true }).first().click(); // rollen gælder flere etaper
  await expect.poll(() => saved.length).toBe(1);
  expect(together.length, "roller og ordre i samme gem").toBe(atomic ? 1 : 0);
  await expect(page.getByText('"Hvis kaptajnen er sat" gælder ikke i dette løb.', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(field(page.locator("body"))).toHaveCount(0);
  await shot(page, "lukket", phone);
});

test("#5574: bliver hjælperen kaptajn og hjælper igen, gælder hans valg stadig, og kaptajnen har det ikke", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, true, { plan: { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER, if_captain_dropped: "own_race" }] } });
  const orders = await openRider(page, panel, phone, "r2");
  const role = async (now: string, next: RegExp) => {
    const row = panel.locator("tr[data-tactics-rider=r2]");
    await (phone ? orders : row).getByRole("button", { name: now, exact: true }).filter({ visible: true }).first().click();
    await (phone ? orders : row.locator("xpath=following-sibling::tr[1]")).getByRole("button", { name: next }).filter({ visible: true }).first().click();
  };
  await expect(field(orders)).toContainText("Kør dit eget løb");
  await role("Hjælper", /^Kaptajn/);
  await expect(field(page.locator("body")), "en kaptajn har ikke feltet").toHaveCount(0);
  await role("Kaptajn", /^Hjælper/);
  if (!phone && !(await orders.isVisible())) await openRider(page, panel, phone, "r2");
  await expect(field(orders)).toContainText("Kør dit eget løb");
  await (phone ? orders : panel).getByRole("button", { name: /^(Gem etape 2|Gem taktik)/ }).filter({ visible: true }).first().click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r2")).toMatchObject({ if_captain_dropped: "own_race", plan: HELPER });
});

test("#5574: lukker reglen, mens holdets plan kopieres til flere etaper, siger siden det, og intet står som ugemt", async ({ page }) => {
  const { panel, phone, saved } = await openTactics(page, true, { closesOnFill: true, plan: { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER, if_captain_dropped: "own_race" }] } });
  if (phone) await page.getByTestId("tactics-phone-plan-field").click(); // telefonen har holdvalget i et ark
  await page.getByTestId("team-plan-gc").locator("visible=true").click();
  if (phone) await page.getByTestId("tactics-phone-plan-field").click();
  await page.getByTestId("team-plan-same-type").locator("visible=true").click();
  // Linjen "Etape 3 har ændringer" kom ind over ordrerne, og WebKit retter rulningen ved næste bevægelse: hen på knappen, så tryk. Om et hurtigt første tryk på en iPhone rammer ved siden af, er ikke afgjort.
  const save = page.getByRole("button", { name: "Gem taktik", exact: true }).filter({ visible: true }).first();
  await save.hover();
  await save.click();
  await expect(page.getByTestId("team-plan-multi-stage")).toHaveCount(0);
  expect(saved.at(-1)?.riders.find((r) => r.rider_id === "r2")?.if_captain_dropped, "valget var med, da der blev gemt").toBe("own_race");
  const orders = await openRider(page, panel, phone, "r2");
  await expect(page.getByText('"Hvis kaptajnen er sat" gælder ikke i dette løb.', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(field(page.locator("body"))).toHaveCount(0);
  await expect((phone ? orders : panel).getByRole("button", { name: /^Gem / }).filter({ visible: true, hasNot: page.locator(":disabled") }).and(page.locator(":enabled")), "intet at gemme").toHaveCount(0);
});

test("#5574: uden en kaptajn eller Sprinter siger siden, at valget ingen forskel gør", async ({ page }) => {
  const team = riders.map((r) => (r.rider_id === "r1" ? { ...r, race_role: "free_role" } : r));
  const { panel, phone } = await openTactics(page, true, { team, plan: { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER, if_captain_dropped: "own_race" }] } });
  await openRider(page, panel, phone, "r2");
  await expect(page.getByText("Holdet har hverken en kaptajn eller en Sprinter på etapen, så valget gør ingen forskel.").filter({ visible: true }).first()).toBeVisible();
  await shot(page, "uden-kaptajn", phone);
});

test("#5574: telefonens liste over alle ordrer viser valget ved siden af planens dele", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1280) >= 768, "listen findes kun på telefonen");
  const { panel, phone } = await openTactics(page, true, { plan: { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER, if_captain_dropped: "own_race" }] } });
  await panel.getByRole("button", { name: "Alle ordrer", exact: true }).click();
  await expect(panel.locator("[data-own-race-order]")).toHaveText("Eget løb, hvis kaptajnen er sat");
  await panel.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot(page, "alle-ordrer", phone);
});

test("#5574: feltet kan bruges fra tastaturet og gør ikke siden bredere", async ({ page }) => {
  const { panel, phone } = await openTactics(page, true, { language: "en" });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const before = await wide();
  const orders = await openRider(page, panel, phone, "r2");
  await expect(field(orders)).toContainText("Follow the plan");
  await field(orders).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Ride your own race").filter({ visible: true }).first()).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(before);
  if (phone) expect((await field(orders).boundingBox())!.height).toBeGreaterThanOrEqual(40);
});

test("#5574: efter etapen står der, hvor kaptajnen blev sat, og resten af planen dømmes ikke", async ({ page }) => {
  const leg = (rider_id: string, km: number, params: object) => ({ type: "stage_plan_leg", km, params: { rider_id, exact_km: km, ...params } });
  const events = [
    { type: "stage_start", km: 0, params: { exact_km: 0, distance_km: 150, field_count: 3, profile_type: "high_mountain" } },
    leg("r2", 0, { leg: 0, task: "shelter_leader", reason: "start" }),
    leg("r2", 66, { leg: 1, task: "tempo", reason: "kom", kom_index: 0 }),
    { type: "helper_own_race", km: 128, params: { rider_id: "r2", captain_id: "r1", phase: "on", reason: "dropped" } },
    { type: "helper_own_race", km: 149, params: { rider_id: "r3", captain_id: "r1", phase: "none", reason: "helper_dropped" } },
    { type: "finish", km: 150, params: { exact_km: 150, top: [] } },
  ];
  const { phone } = await openTactics(page, true, { events, plan: { breakaway_stance: "let_go", riders: [{ rider_id: "r2", plan: HELPER, if_captain_dropped: "own_race" }, { rider_id: "r3", if_captain_dropped: "own_race" }] } });
  await page.locator(`[data-race-strip] [data-stage="${STAGE}"]`).click(); // Taktik åbner på den næste etape; den kørte vælges i striben
  const after = page.locator('[data-race-section="tactics_after"]');
  const own = (id: string) => after.locator(`[data-plan-rider=${id}] [data-own-race]`);
  await expect(own("r2")).toContainText("Kaptajnen var sat. Kørte sit eget løb fra km 128.", { timeout: 15_000 });
  await expect(own("r2")).toContainText("14");
  await expect(own("r3")).toContainText("Blev selv sat.");
  await expect(own("r3"), "han havde ingen plan at følge").not.toContainText("planen");
  await expect(own("r1")).toHaveCount(0);
  await after.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot(page, "bagefter", phone);
});
