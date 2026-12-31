// #8419 · Fortryd i Taktik (ejer 28/12, tegning 1e): tryk igen, sæt alle tilbage og Kassér, hver med Fortryd.
// Den rigtige planlægningsside og den rigtige løbsside, på computer og telefon.
import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, PLANNING_STAGE_PROFILES, PLANNING_STAGE_SCHEDULE, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

const FLAGS = Object.fromEntries("planning_workbench,planning_v2_default_8419,race_page_v6,stage_page_v2,stage_plan_v1,tactics_ready_7864,race_role_scope_choice,jersey_hunt_7855,team_chase_7730,started_field_lock_7733,race_centre_v2_9723,stage_plan_dropped_front_7635,titles_tabcounts_9447,sentence_case_8725,spoiler_shield_7859".split(",").map((k) => [k, true]));

type Role = { stage_number: number; rider_id: string; race_role: string; effort: string };

async function setup(page: Page, raceId: string, { lang = "", ready = true, roles = [] as Role[], orders = [] as Array<[number, any]>, raceExtra = {}, failPut = false, ownRace = false, stages = 0 } = {}) {
  const found = PLANNING_SEASON_SEED.races.find((r) => r.id === raceId)!;
  const seed = { ...found, stages: stages || found.stages };
  // Et langt etapeløb: løbets egne etaper gentaget, én om dagen.
  const own = <T extends { race_id: string }>(rows: T[]) => rows.filter((p) => p.race_id === raceId);
  const profiles = Array.from({ length: seed.stages }, (_, i) => ({ ...own(PLANNING_STAGE_PROFILES as any[])[stages ? i % 3 : i], stage_number: i + 1 }));
  const first = Date.parse(own(PLANNING_STAGE_SCHEDULE)[0].scheduled_at);
  const schedule = stages ? profiles.map((_, i) => ({ race_id: raceId, stage_number: i + 1, scheduled_at: new Date(first + i * 86400000).toISOString() })) : own(PLANNING_STAGE_SCHEDULE);
  const sel = planningSelectionSeed(raceId)!;
  const ids = sel.selection!.rider_ids;
  const riders = ids.map((id: string, i: number) => {
    const r = sel.riders.find((x: { id: string }) => x.id === id)!;
    return { rider_id: id, name: r.name, race_role: i === 0 ? "captain" : "helper", abandoned: false, form: r.form, fatigue: r.fatigue, stage_fit: Object.fromEntries(r.stageSuitability.map((v: number, s: number) => [s + 1, v])) };
  });
  const state = { roles, orders: new Map<number, any>(orders), marks: new Set<number>(), calls: [] as any[], failPut, loseAnswer: false };
  const on = (pattern: string, handle: (route: Route, url: URL) => unknown) => page.route(pattern, async (route) => {
    const q = route.request();
    if (q.method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(q) });
    else await handle(route, new URL(q.url()));
  });
  const race = { id: raceId, name: seed.name, race_type: seed.stages > 1 ? "stage_race" : "single", race_class: seed.raceClass, stages: seed.stages, stages_completed: 0, edition_year: 2026, status: "scheduled", engine_rules_revision: "s5_profiles_v3", season: { id: "season-e2e", number: 1 }, pool_race: null, ...raceExtra };
  await on("**/api/feature-flags**", (r) => json(r, { flags: { ...FLAGS, tactics_ready_7864: ready } }));
  await on("**/api/races/selection/season**", (r) => json(r, stages ? { ...PLANNING_SEASON_SEED, races: PLANNING_SEASON_SEED.races.map((x) => (x.id === raceId ? seed : x)) } : PLANNING_SEASON_SEED));
  await on("**/api/races/*/selection", (r, u) => json(r, planningSelectionSeed(u.pathname.split("/").at(-2)!)));
  await on("**/api/peak-plans/board**", (r) => json(r, previewPeakBoard()));
  await on("**/rest/v1/races**", (r) => json(r, (r.request().headers().accept || "").includes("vnd.pgrst.object") ? race : [race]));
  await on("**/rest/v1/race_results**", raceResultsRoute([]));
  await on("**/rest/v1/race_stage_profiles**", (r) => json(r, profiles));
  await on("**/rest/v1/race_stage_schedule**", (r) => json(r, schedule));
  await on(`**/api/races/${raceId}/stage-roles`, (route) => {
    const q = route.request();
    if (q.method() === "PUT") {
      if (state.failPut) return route.abort();
      const body = q.postDataJSON();
      state.calls.push({ kind: "roles", body });
      state.roles = [...state.roles.filter((o) => !body.stages.includes(o.stage_number)), ...body.overrides.filter((o: Role) => body.stages.includes(o.stage_number))];
      return json(route, { ok: true });
    }
    return json(route, { enabled: true, intention_enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"], stages_completed: 0, stage_count: seed.stages, riders, overrides: state.roles, role_scope_choice: true, special_roles_allowed: true });
  });
  await on(`**/api/races/${raceId}/team-orders**`, (route, u) => {
    const q = route.request();
    if (q.method() === "PUT") {
      if (state.failPut) return route.abort();
      const stage = Number(u.pathname.split("/").at(-1));
      const body = q.postDataJSON();
      state.calls.push({ kind: "orders", stage, body });
      state.orders.set(stage, body); state.marks.add(stage);
      if (state.loseAnswer) return route.abort();
      return json(route, { ok: true, order: body });
    }
    return json(route, {
      stage_count: seed.stages, stages_completed: 0, race_completed: false, riders, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"],
      stage_plan_enabled: true, atomic_stage_save: true, helper_if_captain_dropped_5574: ownRace, saved_stage_numbers: [...state.marks], jersey_hunt_7855: false, long_attack_7884: false,
      stages: Array.from({ length: seed.stages }, (_, i) => ({ stage_number: i + 1, locked: false, scheduled_at: schedule[i].scheduled_at })),
      orders: [...state.orders].map(([stage_number, b]) => ({ stage_number, ...b })),
    });
  });
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  if (lang) await page.addInitScript((l) => { localStorage.setItem("cz_lang", l); sessionStorage.setItem("e2e_lang", l); }, lang);
  return { state, riders };
}

const phone = () => test.info().project.name.startsWith("mobile");
const tab = (page: Page) => page.getByTestId("race-tactics-tab").filter({ visible: true }).first();


const RACE = "wb-preview"; // flad, bjerg, højt bjerg, enkeltstart
const LANGS = ["da", "en", "es", "fr", "nl"] as const;

test.beforeEach(async ({ page }) => { await installNetworkMocks(page); await stabilizePage(page); });

async function openBench(page: Page, raceId = RACE) {
  await page.goto(`/planning/workbench?race=${raceId}`);
  await page.getByTestId("planning-workbench").getByTestId("planning-view-switch").getByRole("button").nth(1).click();
  await expect(tab(page)).toBeVisible({ timeout: 15000 });
}
const openRacePage = async (page: Page) => {
  await page.goto(`/races/${RACE}?stage=1&tab=tactics`);
  await expect(tab(page)).toBeVisible({ timeout: 15000 });
};
const row = (page: Page, id: string) => tab(page).locator(`[data-tactics-rider="${id}"], [data-tactics-phone-rider="${id}"]`).filter({ visible: true }).first();
const effortButton = (page: Page, scope: Locator, n: number) => scope.getByRole("group").filter({ has: page.locator("button[aria-pressed]") }).first().getByRole("button").nth(n);
const step = (page: Page, id: string, n: number) => effortButton(page, row(page, id), n);
const EASY = 0, HARD = 2;
const pressed = (l: Locator, on: boolean) => expect(l).toHaveAttribute("aria-pressed", String(on));
const reset = (page: Page) => page.getByTestId(phone() ? "tactics-reset-phone" : "tactics-reset").filter({ visible: true }).first();
const discard = (page: Page) => page.getByTestId(phone() ? "tactics-discard-phone" : "tactics-discard").filter({ visible: true }).first();
const saveButton = (page: Page) => page.getByTestId("planning-tactics-save").filter({ visible: true }).or(page.locator("[data-tactics-phone-save] button.bg-cz-accent").filter({ visible: true })).first();
/** Længere fra hinanden end et dobbelttryk. */
const pause = (page: Page) => page.waitForTimeout(450);
/** Rækkens plads i panelet (siden må gerne rulle). */
const placeOf = async (page: Page, id: string) => Math.round((await row(page, id).boundingBox())!.y - (await tab(page).boundingBox())!.y);
const pickStage = async (page: Page, n: number) => { for (let i = 1; i < n; i++) await page.getByTestId("planning-stage-line").filter({ visible: true }).first().getByRole("button", { name: "Næste etape" }).click(); };

test("tryk igen fjerner valget; et dobbelttryk er ét valg, og fokus bliver", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id, easy = step(page, id, EASY), before = await row(page, id).innerText();
  await easy.dblclick();
  await pressed(easy, true);
  await pause(page);
  await expect(easy).toHaveAttribute("title", /igen/);
  await easy.click();
  await pressed(easy, false);
  await expect(easy).toBeFocused();
  expect(await row(page, id).innerText()).toBe(before);
  await expect(saveButton(page)).toBeDisabled(); // tilbage til det gemte: intet at gemme
  await pause(page);
  await page.keyboard.press("Enter");
  await pressed(easy, true);
});

test("eget løb (#5574) bliver stående: tryk igen, sæt alle tilbage, og Kassér med Fortryd", async ({ page }) => {
  const { state, riders } = await setup(page, RACE, { ownRace: true });
  await openBench(page);
  if (phone()) await tab(page).getByRole("button", { name: "Alle ordrer", exact: true }).click(); // kun dér står valget på telefon
  const id = riders[1].rider_id, easy = step(page, id, EASY);
  const mark = tab(page).getByText("Eget løb, hvis kaptajnen er sat").filter({ visible: true });
  await easy.click();
  await expect(mark).toHaveCount(0);
  const openOrders = () => row(page, id).getByRole("button", { name: /Ordrer/ }).first().click(); // computer: valget står i rytterens åbne ordrer
  if (phone()) await row(page, id).locator("button[aria-haspopup=dialog]").first().click();
  else await openOrders();
  await page.getByRole("button", { name: /^Hvis kaptajnen er sat:/ }).filter({ visible: true }).first().click();
  await page.getByRole("menuitemradio", { name: /Kør dit eget løb/ }).click();
  if (phone()) { await page.keyboard.press("Escape"); await expect(page.getByTestId("tactics-phone-rider-sheet")).toHaveCount(0); }
  await expect(mark.first()).toBeVisible();
  await pause(page);
  await easy.click();
  await pressed(easy, false);
  await expect(mark.first(), "tryk igen").toBeVisible();
  await pause(page);
  await easy.click();
  await pressed(easy, true);
  await reset(page).getByRole("button").click();
  await pressed(easy, false);
  await expect(mark.first(), "sæt alle tilbage").toBeVisible();
  await pause(page);
  await discard(page).getByRole("button").click();
  if (!phone()) await openOrders();
  await expect(mark, "Kassér").toHaveCount(0);
  await pause(page);
  await discard(page).getByRole("button").click();
  await expect(mark.first(), "Fortryd").toBeVisible();
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  const sent = state.calls.filter((c) => c.kind === "orders").at(-1).body.riders;
  expect(sent.filter((r: any) => r.if_captain_dropped).map((r: any) => r.rider_id)).toEqual([id]);
});

test("rytterens egne ordrer kommer tilbage, til der er gemt", async ({ page }) => {
  const own = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
  const { state, riders } = await setup(page, RACE);
  const id = riders[1].rider_id;
  state.orders.set(1, { breakaway_stance: "neutral", riders: riders.map((r: { rider_id: string }) => ({ rider_id: r.rider_id, plan: r.rider_id === id ? own : null })) });
  await openBench(page);
  const before = await row(page, id).innerText();
  await step(page, id, HARD).click();
  await pause(page);
  await step(page, id, EASY).click();
  await expect(step(page, id, EASY)).toHaveAttribute("title", /egne ordrer/);
  await pause(page);
  await step(page, id, EASY).click();
  expect(await row(page, id).innerText()).toBe(before);
  await expect(saveButton(page)).toBeDisabled();
  // Efter Gem huskes de gamle ordrer ikke. Planen har stadig hans egen afslutning, så et nyt tryk må ikke slette den.
  await step(page, id, HARD).click();
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  await expect(step(page, id, HARD)).not.toHaveAttribute("title", /igen/);
});

test("en plan, rollen har skjult, er der stadig efter tryk igen og rollen tilbage", async ({ page }) => {
  const own = [{ task: "shelter_leader" }, { task: "ride_in", from: { at: "final_km" } }];
  const { state, riders } = await setup(page, RACE);
  const { rider_id: id, name } = riders[1];
  state.orders.set(1, { breakaway_stance: "neutral", riders: riders.map((r: { rider_id: string }) => ({ rider_id: r.rider_id, plan: r.rider_id === id ? own : null })) });
  await openBench(page);
  const before = await row(page, id).innerText();
  const pickRole = async (from: string, to: RegExp) => {
    if (phone()) await row(page, id).getByRole("button").first().click();
    const card = phone() ? page.getByRole("dialog").last() : page.locator("tr[data-tactics-rider]").filter({ hasText: name });
    await card.getByRole("button", { name: from, exact: true }).first().click();
    const picker = phone() ? card : card.locator("xpath=following-sibling::tr[1]");
    await picker.getByRole("button", { name: to }).filter({ visible: true }).first().click();
    if (phone()) await page.keyboard.press("Escape");
  };
  await pickRole("Hjælper", /^Fri rolle/);
  await step(page, id, EASY).click();
  await pause(page);
  await step(page, id, EASY).click();
  await pickRole("Fri rolle", /^Hjælper/);
  expect(await row(page, id).innerText()).toBe(before);
  await expect(saveButton(page)).toBeDisabled();
  // Også når rollen skiftes tilbage før det andet tryk.
  await pickRole("Hjælper", /^Fri rolle/);
  await pause(page);
  await step(page, id, EASY).click();
  await pickRole("Fri rolle", /^Hjælper/);
  await pause(page);
  await step(page, id, EASY).click();
  expect(await row(page, id).innerText()).toBe(before);
  await expect(saveButton(page)).toBeDisabled();
});

test("sæt alle tilbage og Fortryd; låste ryttere røres ikke", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  const [a, b] = [riders[1].rider_id, riders[2].rider_id];
  await expect(reset(page).getByRole("button")).toHaveCount(0);
  const top = await placeOf(page, a);
  await step(page, a, EASY).click();
  await step(page, b, HARD).click();
  expect(await placeOf(page, a)).toBe(top); // rytterne står, hvor de stod
  const all = reset(page).getByRole("button", { name: "Sæt alle tilbage til deres rolle" });
  await all.dblclick(); // rammer ikke også Fortryd
  await pressed(step(page, a, EASY), false);
  await pressed(step(page, b, HARD), false);
  await expect(reset(page).getByRole("status")).toContainText(phone() ? "2 sat tilbage" : "2 ryttere sat tilbage til deres rolle");
  const undo = reset(page).getByRole("button", { name: "Fortryd" });
  await expect(undo).toBeFocused();
  if (phone()) expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await pause(page);
  await page.keyboard.press("Enter");
  await pressed(step(page, a, EASY), true);
  await pressed(step(page, b, HARD), true);
  await expect(all).toBeFocused();
});

test("Kassér gælder alle ugemte etaper, og Fortryd henter dem igen", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  const gem = async () => (await saveButton(page).boundingBox())!;
  const empty = await gem();
  await step(page, id, EASY).click();
  const one = await gem();
  await pickStage(page, 2);
  await step(page, id, HARD).click();
  await discard(page).getByRole("button", { name: phone() ? "Kassér" : "Kassér taktik" }).dblclick();
  await expect(discard(page).getByRole("status")).toContainText("Kasseret: etape 1 og 2");
  await pressed(step(page, id, HARD), false);
  await expect(saveButton(page)).toBeDisabled();
  const undo = discard(page).getByRole("button", { name: "Fortryd" });
  await expect(undo).toBeFocused();
  if (phone()) { const now = await gem(); expect(now.height).toBe(empty.height); expect(now.height).toBe(one.height); }
  await pause(page);
  await undo.click();
  await pressed(step(page, id, HARD), true);
  await expect(discard(page).getByRole("button", { name: /^Kassér/ })).toBeFocused();
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  // Knappen er også slukket, mens der gemmes, så begge etaper skal ventes ind.
  await expect.poll(() => state.calls.filter((c) => c.kind === "orders").map((c) => c.stage).sort()).toEqual([1, 2]);
});

test("en gemt plan, rollen ikke må køre længere, er ikke en ændring: Kassér nævner den ikke", async ({ page }) => {
  // Ny kaptajn i Trup: den gemte plan passer ikke til hans rolle på nogen etape (#9993). Spilleren har intet rørt i Taktik.
  const { state, riders } = await setup(page, RACE);
  const captain = riders[0].rider_id, id = riders[1].rider_id;
  const helperPlan = [{ task: "shelter_leader" }, { task: "ride_in", from: { at: "final_km" } }];
  for (const n of [1, 2, 3]) state.orders.set(n, plansFor(riders, captain, helperPlan));
  await openBench(page);
  await expect(row(page, captain)).toBeVisible();
  await expect(discard(page).getByRole("button")).toHaveCount(0);
  await pickStage(page, 2);
  await expect(discard(page).getByRole("button")).toHaveCount(0);
  await step(page, id, HARD).click();
  await discard(page).getByRole("button", { name: phone() ? "Kassér" : "Kassér taktik" }).click();
  await expect(discard(page).getByRole("status")).toContainText("Kasseret: etape 2");
  await expect(discard(page).getByRole("status")).not.toContainText(/1|3/);
});

test("en ny holdplan glemmer de gamle egne ordrer: et tryk henter dem ikke frem", async ({ page }) => {
  // Let oven i hans egne ordrer giver netop det, holdplanen "Spar kræfter" også giver ham: så lignede hukommelsen hans nye plan.
  const { state, riders } = await setup(page, RACE);
  const id = riders[1].rider_id;
  state.orders.set(1, plansFor(riders, id, [{ task: "shelter_leader" }, { task: "ride_in", from: { at: "final_km" } }]));
  await openBench(page);
  const own = await row(page, id).innerText();
  await step(page, id, EASY).click();
  if (phone()) await page.getByTestId("tactics-phone-plan-field").click();
  await page.getByTestId("team-plan-save").filter({ visible: true }).click();
  if (phone()) await page.keyboard.press("Escape");
  const team = await row(page, id).innerText();
  expect(team).not.toBe(own);
  await pause(page);
  await step(page, id, EASY).click();
  expect(await row(page, id).innerText()).toBe(team);
});

test("Kassér kan fortrydes fra en anden etape; et nyt valg fjerner beskeden", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  await discard(page).getByRole("button").click();
  await expect(discard(page).getByRole("button", { name: "Fortryd" })).toBeVisible();
  await pickStage(page, 2);
  await pause(page);
  await discard(page).getByRole("button", { name: "Fortryd" }).click();
  await page.getByTestId("planning-stage-line").filter({ visible: true }).first().getByRole("button", { name: "Forrige etape" }).click();
  await pressed(step(page, id, EASY), true);
  await pause(page);
  await discard(page).getByRole("button").click();
  await step(page, id, HARD).click();
  await expect(page.getByRole("button", { name: "Fortryd" }).filter({ visible: true })).toHaveCount(0);
});

test("et mislykket gem glemmer ikke rytterens egne ordrer", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  await step(page, id, HARD).click();
  await pause(page);
  state.failPut = true;
  await saveButton(page).click();
  await expect(discard(page).getByRole("button", { name: /^Kassér/ })).toBeEnabled({ timeout: 15000 });
  await step(page, id, HARD).click();
  await pressed(step(page, id, HARD), false);
});

test("nåede et usikkert gem frem, står der ikke kasseret", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  state.loseAnswer = true;
  await saveButton(page).click();
  await expect(discard(page).getByRole("button", { name: /^Kassér/ })).toBeEnabled({ timeout: 15000 });
  await discard(page).getByRole("button", { name: /^Kassér/ }).click();
  await expect(saveButton(page)).toBeDisabled();
  await pressed(step(page, id, EASY), true);
  await expect(page.getByText(/kasseret/i).filter({ visible: true })).toHaveCount(0);
});

const plansFor = (riders: Array<{ rider_id: string }>, id: string, plan: unknown) => ({ breakaway_stance: "neutral", riders: riders.map((r) => ({ rider_id: r.rider_id, plan: r.rider_id === id ? plan : null })) });

test("gemte egne ordrer, der lyser som Let, kan ikke forsvinde ved et tryk på Let", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  const id = riders[1].rider_id, easy = step(page, id, EASY);
  state.orders.set(1, plansFor(riders, id, [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }]));
  await openBench(page);
  const before = await row(page, id).innerText();
  await pressed(easy, true);
  await easy.click();
  await pressed(easy, true);
  expect(await row(page, id).innerText()).toBe(before);
  await expect(saveButton(page)).toBeDisabled();
  await expect(easy).not.toHaveAttribute("title", /igen/);
  // "Sæt alle tilbage" fjerner kun valg, knapperne har sat, ikke hans egne ordrer.
  await expect(reset(page).getByRole("button")).toHaveCount(0);
  await step(page, riders[2].rider_id, HARD).click();
  await reset(page).getByRole("button").click();
  await pressed(step(page, riders[2].rider_id, HARD), false);
  expect(await row(page, id).innerText()).toBe(before);
  await expect(saveButton(page)).toBeDisabled();
});

test("et gemt valg, som knappen selv har sat, kan stadig fjernes", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  const easy = step(page, riders[1].rider_id, EASY);
  await easy.click();
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  await expect(easy).toHaveAttribute("title", /rolle/);
  await pause(page);
  await easy.click();
  await pressed(easy, false);
});

test("et dobbelttryk på et valg, der ikke tænder, er også kun ét valg", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  const id = riders[1].rider_id, normal = step(page, id, 1);
  state.orders.set(1, plansFor(riders, id, [{ task: "stay_sheltered" }, { task: "tempo", from: { at: "final_km" } }]));
  await openBench(page);
  const before = await row(page, id).innerText();
  await normal.dblclick();
  await pressed(normal, false); // Normal er netop det, rollen kører
  expect(await row(page, id).innerText()).not.toBe(before);
  await pause(page);
  await normal.click();
  expect(await row(page, id).innerText()).toBe(before);
});

test("telefon: kun ordet Kassér kan trykkes, og det står ikke op ad Gem", async ({ page }) => {
  test.skip(!phone());
  const { riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  const button = discard(page).getByRole("button", { name: "Kassér", exact: true });
  const word = (await button.boundingBox())!, gem = (await saveButton(page).boundingBox())!;
  expect(word.width).toBeGreaterThanOrEqual(44);
  expect(word.height).toBeGreaterThanOrEqual(44);
  const mark = (await page.locator("[data-tactics-phone-save]").getByText("Ikke gemt", { exact: true }).filter({ visible: true }).first().boundingBox())!;
  await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
  for (const dx of [2, 8, 14]) await page.mouse.click(gem.x - dx, gem.y + gem.height / 2);
  await pressed(step(page, id, EASY), true);
  expect(gem.x - (word.x + word.width), "afstand til Gem").toBeGreaterThanOrEqual(24);
  const bar = (await page.locator("[data-tactics-phone-save]").filter({ visible: true }).first().boundingBox())!;
  expect(gem.width, "Gem er mindst lige så bred som med mærket ved siden af").toBeGreaterThanOrEqual(bar.width - mark.width - 12);
});

test("telefon: man kan se, at Kassér gælder flere etaper", async ({ page }) => {
  test.skip(!phone());
  const { riders } = await setup(page, RACE);
  await openBench(page);
  await step(page, riders[1].rider_id, EASY).click();
  await pickStage(page, 2);
  await step(page, riders[1].rider_id, HARD).click();
  await expect(page.locator("[data-tactics-phone-save]").getByText("Etape 1 og 2", { exact: true }).filter({ visible: true })).toBeVisible(); // før trykket
  await discard(page).getByRole("button", { name: "Kassér", exact: true }).click();
  const seen = discard(page).getByText("Kasseret: etape 1 og 2", { exact: true });
  await expect(seen).toBeVisible();
  expect((await seen.boundingBox())!.width).toBeGreaterThan(60); // ikke kun til skærmlæsere
});

test("Gem-knappen siger det samme som Gem gør, når flere etaper er ugemte", async ({ page }) => {
  test.skip(!phone()); // på computer siger knappen altid Gem taktik
  const { riders } = await setup(page, RACE);
  await openBench(page);
  await step(page, riders[1].rider_id, EASY).click();
  await expect(saveButton(page)).toHaveText("Gem etape 1");
  await pickStage(page, 2);
  await expect(saveButton(page), "kun etape 1 er ugemt").toHaveText("Gem taktik");
  await step(page, riders[1].rider_id, HARD).click();
  await expect(saveButton(page)).toHaveText("Gem taktik");
});

test("sæt alle tilbage siger, hvor mange der blev sprunget over", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  const id = riders[1].rider_id;
  state.orders.set(1, plansFor(riders, id, [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }]));
  await openBench(page);
  await step(page, riders[2].rider_id, HARD).click();
  await reset(page).getByRole("button").click();
  await pressed(step(page, id, EASY), true);
  await expect(reset(page).getByRole("status")).toContainText(phone() ? "1 sat tilbage, 1 har egne ordrer" : "1 rytter sat tilbage til sin rolle, 1 har egne ordrer");
});

for (const lang of LANGS) test(`telefon: 21 ugemte etaper fylder én linje (${lang})`, async ({ page }) => {
  test.skip(!phone());
  test.setTimeout(90000);
  const { riders } = await setup(page, RACE, { lang, stages: 21 });
  await openBench(page);
  const bar = page.locator("[data-tactics-phone-save]").filter({ visible: true }).first();
  const height = async () => Math.round((await bar.boundingBox())!.height);
  const lines = (l: Locator) => l.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; });
  await page.setViewportSize({ width: 360, height: 780 });
  await step(page, riders[1].rider_id, EASY).click();
  const one = await height();
  await pause(page);
  await step(page, riders[1].rider_id, EASY).click();
  // Rollen skiftes på denne og alle senere etaper.
  await row(page, riders[1].rider_id).getByRole("button").first().click();
  const sheet = page.getByRole("dialog").last();
  await sheet.locator('[data-testid="rider-role"], button[aria-expanded]').first().click();
  await sheet.getByRole("button", { name: /^(Fri rolle|Free role|Rol libre|Rôle libre|Vrije rol)/ }).filter({ visible: true }).first().click();
  await page.keyboard.press("Escape");
  const scope = bar.getByText(/1-21$/);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 780 });
    await expect(scope).toBeVisible();
    expect(await lines(scope), `${width} px`).toBe(1);
    expect(await height(), `${width} px`).toBe(one);
  }
  await page.setViewportSize({ width: 360, height: 780 });
  await discard(page).getByRole("button").click();
  const done = discard(page).getByRole("status").locator("[aria-hidden], :scope").filter({ hasText: "1-21" }).first();
  await expect(done).toBeVisible();
  expect(await lines(done)).toBe(1);
  expect(await height()).toBe(one);
  // Den længste liste, siden skriver (22 tegn), fylder heller ikke mere.
  const longest = discard(page).getByRole("status").getByText("10-12, 14-16 and 18-21");
  await done.evaluate((e) => { e.textContent = e.textContent!.replace("1-21", "10-12, 14-16 and 18-21"); });
  expect(await lines(longest)).toBe(1);
  expect(await height()).toBe(one);
});

for (const lang of LANGS) test(`telefon: beskeden om dem, der springes over, flytter ikke rytterne (${lang})`, async ({ page }) => {
  test.skip(!phone());
  const { state, riders } = await setup(page, RACE, { lang });
  state.orders.set(1, plansFor(riders, riders[1].rider_id, [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }]));
  await openBench(page);
  await page.setViewportSize({ width: 360, height: 780 });
  await step(page, riders[2].rider_id, HARD).click();
  const top = await placeOf(page, riders[1].rider_id);
  await reset(page).getByRole("button").click();
  await expect(reset(page).getByRole("status")).toContainText(/1 .+, 1 /);
  expect(await placeOf(page, riders[1].rider_id)).toBe(top);
});

test("et fejlet taktikgem viser hele beskeden, beholder valget og kan prøves igen", async ({ page }) => {
  if (phone()) await page.setViewportSize({ width: 360, height: 780 });
  const { state, riders } = await setup(page, RACE, { failPut: true });
  await openRacePage(page);
  const id = riders[1].rider_id;
  const effort = step(page, id, EASY);
  await effort.click();
  await pressed(effort, true);

  if (phone()) await row(page, id).locator("button[aria-haspopup=dialog]").click();
  const editor = phone() ? page.getByTestId("tactics-phone-rider-sheet").getByRole("dialog") : tab(page);
  const save = editor.getByRole("button", { name: "Gem etape 1", exact: true }).filter({ visible: true });
  await save.click();
  const message = editor.getByText("Din taktik blev ikke gemt. Dine valg er her stadig, så prøv igen.", { exact: true });
  await expect(message).toBeVisible();
  await save.scrollIntoViewIfNeeded();
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  // Både begyndelsen og slutningen af hver linje skal ligge frit, også over telefonens bundbjælke.
  expect(await message.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = [...range.getClientRects()].filter((line) => line.width > 0);
    return lines.length > 0 && lines.every(({ left, right, top, height }) =>
      [left + 1, right - 1].every((x) => el.contains(document.elementFromPoint(x, top + height / 2))));
  })).toBe(true);
  await pressed(phone() ? effortButton(page, editor, EASY) : effort, true);
  expect(state.calls).toEqual([]);
  await expect(save).toBeEnabled();
  state.failPut = false;
  await save.click();
  await expect.poll(() => state.marks.has(1)).toBe(true);
  await expect(message).toHaveCount(0);
});

test("Kassér efter et fejlet gem viser ikke Gemmer på Gem-knappen", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  await openRacePage(page);
  await step(page, riders[1].rider_id, EASY).click();
  state.failPut = true;
  const gem = tab(page).getByRole("button", { name: /^(Gem etape 1|Gemmer)/ }).filter({ visible: true }).first();
  await gem.click();
  await expect(discard(page).getByRole("button", { name: /^Kassér/ })).toBeEnabled({ timeout: 15000 });
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(`**/api/races/${RACE}/stage-roles`, async (route) => { await held; await route.fallback(); });
  const read = page.waitForRequest((r) => r.method() === "GET" && r.url().includes("/stage-roles"));
  await discard(page).getByRole("button", { name: /^Kassér/ }).click();
  await read;
  await expect(gem).toBeDisabled();
  await expect(gem).toHaveText("Gem etape 1");
  answer();
  await expect(discard(page).getByRole("status")).toContainText("Kasseret: etape 1");
});

test("linjen ved Gem siger, hvad de kører, hvis man ikke gemmer", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  const line = (text: string) => expect(tab(page).getByText(text, { exact: true }).filter({ visible: true })).toHaveCount(1);
  await line("Gør du intet, kører de præcis sådan her");
  await step(page, riders[1].rider_id, EASY).click();
  await line("Gør du intet, kører de efter deres roller");
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  await line("Gør du intet, kører de præcis sådan her");
  await step(page, riders[1].rider_id, HARD).click();
  await line("Gør du intet, kører de din sidst gemte taktik");
});

test("tidskørsel: tryk igen giver Normal, og Normal kan ikke fjernes", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  await pickStage(page, 4);
  const id = riders[1].rider_id;
  await expect(reset(page).getByRole("button")).toHaveCount(0);
  await step(page, id, EASY).click();
  await pause(page);
  await step(page, id, EASY).click();
  await pressed(step(page, id, 1), true);
  await pause(page);
  await step(page, id, 1).click();
  await pressed(step(page, id, 1), true);
  await step(page, id, HARD).click();
  await reset(page).getByRole("button", { name: "Sæt alle til Normal" }).click();
  await pressed(step(page, id, 1), true);
  await expect(reset(page).getByRole("button")).toHaveText("Fortryd");
});

test("holdplanen huskes, når de fleste har eget valg og siden hentes igen", async ({ page }) => {
  const { riders } = await setup(page, RACE);
  await openBench(page);
  if (phone()) await page.getByTestId("tactics-phone-plan-field").click();
  await page.locator('button[data-testid^="team-plan-"]:not([disabled]):not([data-testid="team-plan-same-type"])').filter({ visible: true }).first().click();
  if (phone()) await page.keyboard.press("Escape");
  for (const r of riders.slice(2)) if ((await step(page, r.rider_id, EASY).isEnabled())) await step(page, r.rider_id, EASY).click();
  await expect(reset(page).getByRole("button")).toHaveText("Sæt alle tilbage til holdets plan");
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  await openBench(page);
  await expect(reset(page).getByRole("button")).toHaveText("Sæt alle tilbage til holdets plan");
});

test("er et gem usikkert, hentes det gemte, før der står kasseret", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  state.failPut = true;
  await saveButton(page).click();
  await expect(discard(page).getByRole("button", { name: /^Kassér/ })).toBeEnabled({ timeout: 15000 });
  const read = page.waitForRequest((r) => r.method() === "GET" && r.url().includes("/team-orders"));
  await discard(page).getByRole("button", { name: /^Kassér/ }).click();
  await read;
  await expect(discard(page).getByRole("status")).toContainText("Kasseret: etape 1");
  await pressed(step(page, id, EASY), false);
});

test("en ændring efter et usikkert gem: Kassér henter stadig det gemte, og Fortryd rører kun den etape", async ({ page }) => {
  const { state, riders } = await setup(page, RACE);
  await openBench(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  state.failPut = true;
  await saveButton(page).click();
  await expect(discard(page).getByRole("button", { name: /^Kassér/ })).toBeEnabled({ timeout: 15000 });
  await step(page, riders[2].rider_id, HARD).click();
  // Imens er etape 2 gemt fra et andet sted, og etape 1 har fået en anden plan.
  const plan = (task: string) => ({ chase_intent: "situational", riders: riders.map((r) => ({ rider_id: r.rider_id, effort: "normal", try_break: false, leadout: false, plan: [{ task }] })) });
  state.orders.set(1, plan("stay_sheltered")); state.marks.add(1);
  state.orders.set(2, plan("stay_sheltered")); state.marks.add(2);
  const read = page.waitForRequest((r) => r.method() === "GET" && r.url().includes("/team-orders"));
  await discard(page).getByRole("button", { name: /^Kassér/ }).click();
  await read;
  await expect(discard(page).getByRole("status")).toContainText("Kasseret: etape 1");
  await pressed(step(page, riders[2].rider_id, EASY), true);
  await expect(saveButton(page)).toBeDisabled();
  await pause(page);
  await discard(page).getByRole("button", { name: "Fortryd" }).click();
  await pressed(step(page, riders[2].rider_id, HARD), true);
  state.failPut = false;
  state.calls.length = 0;
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  expect(state.calls.filter((c) => c.kind === "orders").map((c) => c.stage)).toEqual([1]);
  await pickStage(page, 2);
  await pressed(step(page, id, EASY), true);
});

test("telefon: rytterens ark kan trykke igen, og Kassér står der ikke", async ({ page }) => {
  test.skip(!phone());
  const { riders } = await setup(page, RACE);
  await openBench(page);
  await row(page, riders[1].rider_id).locator("button[aria-haspopup=dialog]").click();
  const sheet = page.getByTestId("tactics-phone-rider-sheet"), hard = sheet.getByRole("group", { name: /Indsats for/ }).getByRole("button").nth(HARD);
  await hard.click();
  await pressed(hard, true);
  await expect(sheet.getByRole("button", { name: "Kassér" })).toHaveCount(0);
  await pause(page);
  await hard.click();
  await pressed(hard, false);
});

for (const youth of [false, true]) test(`løbssiden har det samme${youth ? " i et ungdomsløb" : ""}`, async ({ page }) => {
  const { riders } = await setup(page, RACE, { raceExtra: youth ? { squad: "u23" } : {} });
  await openRacePage(page);
  const id = riders[1].rider_id;
  await step(page, id, EASY).click();
  await reset(page).getByRole("button").click();
  await pressed(step(page, id, EASY), false);
  await pause(page);
  await reset(page).getByRole("button", { name: "Fortryd" }).click();
  await pressed(step(page, id, EASY), true);
  await discard(page).getByRole("button", { name: /^Kassér/ }).click();
  await pressed(step(page, id, EASY), false);
  await expect(discard(page).getByRole("button", { name: "Fortryd" })).toBeFocused();
});

for (const lang of LANGS) test(`${lang}: intet er skåret af, og rækken er ikke højere`, async ({ page }) => {
  test.setTimeout(90000);
  const { riders } = await setup(page, RACE, { lang });
  await openBench(page);
  const id = riders[1].rider_id;
  for (const width of phone() ? [360, 390] : [1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    if (phone()) { // den længste sortering
      await page.getByTestId("tactics-phone-sort").filter({ visible: true }).click();
      await page.getByRole("menuitemradio").nth(1).click();
    }
    const y = await placeOf(page, id);
    await step(page, id, EASY).click();
    const box = page.getByTestId(/^tactics-reset/).filter({ visible: true }).first();
    const button = box.getByRole("button");
    await expect(button).toBeVisible();
    const fits = await button.evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth + 1, lines: Math.round((() => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().height; })() / 16) }));
    expect(fits.cut, `${lang} ${width}`).toBe(false);
    expect(fits.lines, `${lang} ${width}`).toBeLessThanOrEqual(2);
    expect(await placeOf(page, id), `${lang} ${width} rækken flyttede sig`).toBe(y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1), `${lang} ${width} side`).toBe(false);
    await pause(page);
    await step(page, id, EASY).click();
    await pause(page);
  }
});
