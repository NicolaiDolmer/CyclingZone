import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// Ejer 25/12 (Refs #8355): spørgsmålet, når kaptajnens rolle ville forsvinde, rytterlisten i Spurt- og
// klassementskortet, teksten "kaptajn eller sprinter" og alle 11 kolonner fra 1210 px.
const RACE = "wb-preview";
type Rider = { rider_id: string; name: string; race_role: string; fit: number; nat?: string };
const TEAM: Rider[] = [
  { rider_id: "r1", name: "Nebiyu Berhane", race_role: "captain", fit: 80, nat: "ET" },
  { rider_id: "r2", name: "Axel Andersson", race_role: "helper", fit: 79, nat: "SE" },
  { rider_id: "r3", name: "Zhen Ren", race_role: "helper", fit: 78, nat: "CN" },
  { rider_id: "r4", name: "Raul Gil", race_role: "helper", fit: 77, nat: "ES" },
];
const noCaptain = TEAM.map((r) => ({ ...r, race_role: r.rider_id === "r4" ? "sprint_captain" : "helper" }));
const LONG: Rider[] = [
  { rider_id: "r1", name: "Maximiliano Alessandro Vandenbroucke-Rodríguez", race_role: "captain", fit: 80, nat: "ES" },
  { rider_id: "r2", name: "Bartholomeus van der Westhuizen", race_role: "co_captain", fit: 79, nat: "NL" },
  { rider_id: "r3", name: "Christopher Featherstonehaugh", race_role: "hunter", fit: 78, nat: "GB" },
  { rider_id: "r4", name: "Jean-Christophe de la Villardière", race_role: "luxury_helper", fit: 77, nat: "FR" },
  { rider_id: "r5", name: "Raul Gil", race_role: "sprint_captain", fit: 40, nat: "ES" },
];
const isPhone = () => test.info().project.use.hasTouch === true;

interface Options { riders?: Rider[]; stages?: number; where?: "race" | "planning"; lang?: string; route?: boolean; locked?: string[]; captainRule?: boolean }
type Put = { path: string; body: Record<string, unknown> };

async function open(page: Page, { riders = TEAM, stages = 4, where = "planning", lang = "da", route = true, locked = [], captainRule = false }: Options = {}) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  const puts: Put[] = [];
  const numbers = Array.from({ length: stages }, (_, i) => i + 1);
  const list = riders.map(({ fit, nat, ...r }) => ({ ...r, abandoned: false, nationality_code: nat, rating: 61, form: 72, fatigue: 30, stage_fit: Object.fromEntries(numbers.map((n) => [n, fit])) }));
  const race = {
    id: RACE, name: "Tour de Preview", race_type: stages > 1 ? "stage_race" : "single", race_class: "OtherWorldTourA", stages, stages_completed: 0, edition_year: 2026,
    status: "scheduled", season: { id: "season-e2e", number: 1 }, engine_rules_revision: "s5_profiles_v3",
  };
  const answer = (pattern: string, body: unknown) => page.route(pattern, async (r) => {
    const request = r.request();
    if (request.method() === "OPTIONS") return r.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() !== "GET") { puts.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() }); return json(r, { ok: true }); }
    return json(r, body);
  });
  await answer("**/api/feature-flags**", { flags: { race_page_v6: true, tactics_ready_7864: true, planning_workbench: true, planning_v2_default_8419: true } });
  await answer("**/api/races/selection/season**", PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", planningSelectionSeed(RACE));
  // Rollerne huskes, når de er gemt: siden læser dem igen og sender kun ordren, hvis serveren har det, den lige gemte.
  let savedRoles: unknown[] = [];
  const rolesBody = () => ({ enabled: true, intention_enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"], stage_count: stages, stages_completed: 0, riders: list, overrides: savedRoles, role_scope_choice: true, special_roles_allowed: true });
  await page.route(`**/api/races/${RACE}/stage-roles**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "GET") return json(route, rolesBody());
    const body = request.postDataJSON();
    puts.push({ path: new URL(request.url()).pathname, body });
    savedRoles = body.overrides ?? [];
    return json(route, { ok: true });
  });
  await answer(`**/api/races/${RACE}/team-orders**`, {
    stage_count: stages, stages_completed: 0, riders: list, stage_plan_enabled: true, ...(captainRule ? { captain_bunch_sprint_9895: true } : {}), stages: numbers.map((stage_number) => ({ stage_number, locked: false, scheduled_at: null })),
    orders: locked.length ? [{ stage_number: 1, breakaway_stance: "neutral", riders: list.map((r) => ({ rider_id: r.rider_id, locked: locked.includes(r.rider_id) })) }] : [],
  });
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  await page.route("**/rest/v1/race_stage_schedule**", (r) => json(r, []));
  await page.route("**/rest/v1/race_stage_profiles**", (r) => json(r, route ? numbers.map((stage_number) => ({
    race_id: RACE, stage_number, profile_type: "flat", finale_type: "bunch_sprint", distance_km: 176, elevation_gain_m: 900, climbs: [], sprints: [], sectors: [],
  })) : []));
  await page.route("**/rest/v1/races**", (r) => json(r, r.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await login(page);
  await page.addInitScript((value) => localStorage.setItem("cz_lang", value), lang);
  if (where === "race") await page.goto(`/races/${RACE}?stage=1&tab=tactics`);
  else {
    await page.goto(`/planning/workbench?race=${RACE}`);
    await page.getByTestId("planning-view-switch").locator("visible=true").getByRole("button").nth(1).click();
  }
  await expect(page.locator("[data-tactics-panel] [data-testid=race-tactics-tab]").locator("visible=true")).toBeVisible();
  return { puts };
}

/** Åbner rytterens rollevælger: i tabellen på computer, i hans ark på telefon. */
async function openRole(page: Page, name: string, role: string) {
  if (isPhone()) await page.locator("[data-tactics-phone-rider]").filter({ hasText: name }).getByRole("button").first().click();
  const at = isPhone() ? page.getByRole("dialog") : page.locator("tr[data-tactics-rider]").filter({ hasText: name });
  await at.getByRole("button", { name: role, exact: true }).first().click();
}
const pickRow = (page: Page, why: string) => page.getByRole("button", { name: new RegExp(why) }).locator("visible=true");
const HELPER = "Han arbejder for lederne", CAPTAIN = "Holdet kører for ham";
const question = (page: Page) => page.getByTestId("captain-how-long").locator("visible=true");
async function openPlans(page: Page) { if (isPhone()) await page.getByTestId("tactics-phone-plan-field").locator("visible=true").click(); }
const card = (page: Page, kind: string) => page.getByTestId(`team-plan-${kind}`).locator("visible=true");
async function save(page: Page) {
  if (await page.getByRole("dialog").locator("visible=true").count()) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Gem etape|^Gem taktik|^Gem løbsdagen/ }).locator("visible=true").first().click();
}
const overrides = (puts: Put[]) => (puts.find((p) => p.path.endsWith("/stage-roles"))?.body.overrides ?? []) as Array<{ stage_number: number; rider_id: string; race_role: string }>;
const inside = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

async function shot(page: Page, name: string, marked: Locator[]) {
  if (!process.env.SHOT_DIR) return;
  if (marked[0]) await marked[0].evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(250);
  for (const [i, locator] of marked.entries()) await locator.evaluate((node, index) => {
    const r = node.getBoundingClientRect(), box = document.createElement("div");
    box.dataset.shot = String(index);
    box.style.cssText = `position:fixed;z-index:99999;pointer-events:none;border:3px solid #d32f2f;border-radius:4px;left:${r.left - 2}px;top:${r.top - 2}px;width:${r.width + 4}px;height:${r.height + 4}px`;
    document.body.append(box);
  }, i);
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${isPhone() ? "telefon" : "computer"}.png` });
  await page.evaluate(() => document.querySelectorAll("[data-shot]").forEach((el) => el.remove()));
}

for (const [answer, stagesChanged] of [["Kun denne etape", [1]], ["Resten af løbet", [1, 2, 3, 4]]] as const) {
  test(`kaptajnen får en anden rolle: "${answer}" ændrer kun de etaper, spilleren svarer`, async ({ page }) => {
    const { puts } = await open(page);
    await openRole(page, "Nebiyu Berhane", "Kaptajn");
    await expect(page.getByText("Gælder for", { exact: true })).toHaveCount(0);
    await expect(question(page)).toHaveCount(0);
    await pickRow(page, HELPER).click();
    await expect(question(page)).toContainText("Berhane er kaptajn. Hvor længe gælder skiftet?");
    await expect(pickRow(page, HELPER)).toBeVisible(); // intet er skrevet endnu
    await shot(page, "rolleskift", [question(page)]);
    await inside(page);
    const buttons = question(page).getByRole("button");
    await expect(buttons).toHaveCount(2);
    if (isPhone()) for (const b of await buttons.all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await question(page).getByRole("button", { name: answer }).click();
    await expect(question(page)).toHaveCount(0);
    await save(page);
    await expect.poll(() => overrides(puts).filter((o) => o.rider_id === "r1" && o.race_role === "helper").map((o) => o.stage_number)).toEqual(stagesChanged);
  });
}

test("en anden rytter gøres til kaptajn: samme spørgsmål om den nuværende kaptajn", async ({ page }) => {
  const { puts } = await open(page);
  await openRole(page, "Axel Andersson", "Hjælper");
  await expect(page.getByText("Gælder for", { exact: true }).locator("visible=true")).toBeVisible();
  await pickRow(page, CAPTAIN).click();
  await expect(question(page)).toContainText("Berhane er kaptajn. Hvor længe gælder skiftet?");
  await shot(page, "ny-kaptajn", [question(page)]);
  await question(page).getByRole("button", { name: "Kun denne etape" }).click();
  await save(page);
  await expect.poll(() => overrides(puts).filter((o) => o.race_role === "captain").map((o) => `${o.stage_number}:${o.rider_id}`)).toContain("1:r2");
  expect(overrides(puts).filter((o) => o.stage_number > 1 && (o.rider_id === "r2" ? o.race_role === "captain" : o.rider_id === "r1" && o.race_role !== "captain"))).toEqual([]);
});

test("endagsløb: intet spørgsmål", async ({ page }) => {
  await open(page, { stages: 1 });
  await openRole(page, "Nebiyu Berhane", "Kaptajn");
  await pickRow(page, HELPER).click();
  await expect(question(page)).toHaveCount(0);
  await expect(pickRow(page, HELPER)).toHaveCount(0); // valgt og lukket
});

test("Spurt uden sprinter: spilleren vælger rytteren i kortet, og valget gælder kun etapen", async ({ page }) => {
  const { puts } = await open(page);
  await openPlans(page);
  await expect(card(page, "sprint")).toBeEnabled();
  await expect(card(page, "sprint")).toContainText("Vælg, hvem holdet skal spurte for.");
  await shot(page, "spurt-kort", [card(page, "sprint")]);
  await card(page, "sprint").click();
  const riders = page.getByTestId("team-plan-riders").locator("visible=true");
  await expect(riders).toContainText("Hvem spurter holdet for på etape 1?");
  await expect(riders.getByRole("button")).toHaveText([/Nebiyu Berhane/, /Axel Andersson/, /Zhen Ren/, /Raul Gil/]);
  await shot(page, "spurt-liste", [card(page, "sprint"), riders]);
  await inside(page);
  if (isPhone()) await expect(card(page, "gc")).toHaveCount(0); // trin 2: kun kortet og listen
  await page.getByTestId("team-plan-rider-r1").locator("visible=true").click();
  await expect(riders).toHaveCount(0);
  if (isPhone()) await expect(page.getByTestId("tactics-phone-plan-field").locator("visible=true")).toContainText("Spurt til Berhane");
  else await expect(card(page, "sprint")).toHaveAttribute("aria-pressed", "true");
  await save(page);
  await expect.poll(() => overrides(puts).filter((o) => o.race_role === "sprint_captain").map((o) => `${o.stage_number}:${o.rider_id}`)).toEqual(["1:r1"]);
  expect(overrides(puts).filter((o) => o.stage_number > 1 && o.rider_id === "r1" && o.race_role !== "captain")).toEqual([]);
});

test("Kør for klassementet uden kaptajn: samme liste, og rytteren bliver kaptajn", async ({ page }) => {
  await open(page, { riders: noCaptain });
  await openPlans(page);
  await expect(card(page, "gc")).toContainText("Planen kræver en kaptajn.");
  await card(page, "gc").click();
  const riders = page.getByTestId("team-plan-riders").locator("visible=true");
  // Holdet har en sprinter (Raul Gil), og et andet valg gør ham til hjælper på etapen.
  await expect(riders).toContainText("Vælger du en anden end din sprinter, bliver sprinteren hjælper på etape 1.");
  await shot(page, "kaptajn-liste", [card(page, "gc"), riders]);
  await inside(page);
  await page.getByTestId("team-plan-rider-r2").locator("visible=true").click();
  if (isPhone()) await expect(page.getByTestId("tactics-phone-plan-field").locator("visible=true")).toContainText("Andersson");
  else await expect(card(page, "gc")).toContainText("Andersson");
});

for (const [captainRule, tasks] of [[false, ["stay_sheltered", "ride_for_result"]], [true, ["stay_sheltered"]]] as const) {
  test(`Kør for klassementet, rytteren valgt i kortet, reglen om massespurten ${captainRule ? "tændt: ingen ordre om at spurte" : "slukket: som i dag"}`, async ({ page }) => {
    const { puts } = await open(page, { riders: noCaptain, captainRule });
    await openPlans(page);
    await card(page, "gc").click();
    await page.getByTestId("team-plan-rider-r1").locator("visible=true").click();
    await save(page);
    type Row = { rider_id: string; plan?: Array<{ task: string }> };
    const plan = () => puts.filter((p) => p.path.endsWith("/team-orders/1")).flatMap((p) => (p.body.riders ?? []) as Row[]).find((r) => r.rider_id === "r1")?.plan?.map((l) => l.task);
    await expect.poll(plan).toEqual(tasks);
  });
}

test("Kør for klassementet uden kaptajn og uden sprinter: ingen sætning om sprinteren", async ({ page }) => {
  await open(page, { riders: TEAM.map((r) => ({ ...r, race_role: "helper" })) });
  await openPlans(page);
  await card(page, "gc").click();
  const riders = page.getByTestId("team-plan-riders").locator("visible=true");
  await expect(riders).toContainText("Han bliver kaptajn på etape 1.");
  await expect(riders).not.toContainText("sprinter");
});

test("kun et ubesvaret spørgsmål: Gem kan trykkes og fører til spørgsmålet, og et dobbelttryk lukker det ikke", async ({ page }) => {
  const { puts } = await open(page);
  const gem = () => (isPhone() ? page.getByRole("dialog") : page).getByRole("button", { name: /^Gem etape|^Gem taktik|^Gem løbsdagen/ }).locator("visible=true").first();
  await openRole(page, "Nebiyu Berhane", "Kaptajn");
  await expect(gem()).toBeDisabled();
  await pickRow(page, HELPER).dblclick();
  await expect(question(page)).toBeVisible();
  await gem().click();
  await expect(question(page).getByRole("button", { name: "Kun denne etape" })).toBeFocused();
  expect(puts).toEqual([]);
  await pickRow(page, CAPTAIN).click(); // fortryd: han er stadig kaptajn
  await expect(question(page)).toHaveCount(0);
  await expect(gem()).toBeDisabled();
});

test("mangler ruten, står der ikke noget om en kaptajn eller sprinter i de grå kort", async ({ page }) => {
  await open(page, { riders: noCaptain, route: false });
  // Uden rute findes "Dagens plan" ikke, eller kortene er grå. Kaptajnteksten må aldrig stå der.
  if (await page.getByTestId("tactics-phone-plan-field").locator("visible=true").count()) await openPlans(page);
  for (const text of ["Planen kræver en kaptajn.", "Vælg, hvem holdet skal spurte for.", "Ingen kaptajn valgt endnu. Sæt din trup ovenfor."]) await expect(page.getByText(text)).toHaveCount(0);
  await expect(page.locator('[title*="kaptajn"][data-testid^="team-plan-"]')).toHaveCount(0);
});

test("en låst rytter kan ikke vælges i listen", async ({ page }) => {
  await open(page, { locked: ["r1"] });
  await openPlans(page);
  await card(page, "sprint").click();
  await expect(page.getByTestId("team-plan-riders").locator("visible=true").getByRole("button")).toHaveCount(3);
});

test("Escape lukker listen på computer og giver kortet fokus igen", async ({ page }) => {
  test.skip(isPhone(), "på telefon står listen i arket");
  await open(page);
  await card(page, "sprint").click();
  await page.getByTestId("team-plan-rider-r2").locator("visible=true").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("team-plan-riders")).toHaveCount(0);
  await expect(card(page, "sprint")).toBeFocused();
});

test("spilleren skifter fra Spurt til et andet kort: kaptajnen får sin rolle igen, og listen åbner ikke af sig selv", async ({ page }) => {
  const { puts } = await open(page);
  await openPlans(page);
  await card(page, "sprint").click();
  await page.getByTestId("team-plan-rider-r1").locator("visible=true").click();
  if (!isPhone()) await expect(card(page, "sprint")).toBeFocused();
  await openPlans(page);
  await card(page, "save").click();
  await openPlans(page);
  await expect(card(page, "sprint")).toContainText("Vælg sprinter");
  await expect(page.getByTestId("team-plan-riders")).toHaveCount(0);
  await save(page);
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  expect(overrides(puts).filter((o) => o.rider_id === "r1" && o.race_role !== "captain")).toEqual([]);
});

test("en delt kaptajn på holdet: kaptajnen kan ikke vælges til Spurt", async ({ page }) => {
  await open(page, { riders: TEAM.map((r) => r.rider_id === "r2" ? { ...r, race_role: "co_captain" } : r) });
  await openPlans(page);
  await card(page, "sprint").click();
  await expect(page.getByTestId("team-plan-riders").locator("visible=true").getByRole("button")).toHaveText([/Axel Andersson/, /Zhen Ren/, /Raul Gil/]);
});

test("spørgsmålet er synligt med det samme, og et gem venter på svaret", async ({ page }) => {
  const { puts } = await open(page);
  await openRole(page, "Nebiyu Berhane", "Kaptajn");
  await pickRow(page, HELPER).click();
  await question(page).getByRole("button", { name: "Kun denne etape" }).click();
  if (isPhone()) await page.keyboard.press("Escape");
  await openRole(page, "Nebiyu Berhane", "Hjælper");
  await expect(page.getByText("Gælder for", { exact: true }).locator("visible=true")).toBeVisible(); // kun kaptajn på de næste
  await pickRow(page, "Han kører sit eget løb").click();
  await expect(question(page)).toBeInViewport({ ratio: 0.95 });
  await (isPhone() ? page.getByRole("dialog") : page).getByRole("button", { name: /^Gem etape|^Gem taktik|^Gem løbsdagen/ }).locator("visible=true").first().click();
  await expect(question(page).getByRole("button", { name: "Kun denne etape" })).toBeFocused();
  expect(puts).toEqual([]);
});

for (const lang of ["es", "fr", "nl"]) test(`rytterlisten har plads til navnene (${lang})`, async ({ page }) => {
  await open(page, { lang, riders: TEAM.map((r) => r.rider_id === "r2" ? { ...r, race_role: "hunter" } : r) });
  await openPlans(page);
  await card(page, "sprint").click();
  const riders = page.getByTestId("team-plan-riders").locator("visible=true");
  expect(await riders.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  for (const name of await riders.locator("button > span:first-child").all()) expect(await name.evaluate((el) => (el as HTMLElement).offsetWidth)).toBeGreaterThanOrEqual(96); // uden listens korte bevægelse, når den åbner
  await shot(page, `liste-${lang}`, [riders]);
});

for (const lang of ["da", "en", "es", "fr", "nl"]) for (const where of ["planning", "race"] as const) {
  test(`alle 11 kolonner er synlige fra 1210 px (${where}, ${lang})`, async ({ page }) => {
    test.skip(isPhone(), "telefonen bruger en liste");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, { riders: [...LONG, ...TEAM.map((r) => ({ ...r, rider_id: `x${r.rider_id}`, race_role: "helper" }))], where, lang });
    const over: string[] = [];
    const fit = () => page.locator("table[data-sortable]").locator("visible=true").evaluate((t) => Object.keys((t.parentElement as HTMLElement).dataset).join() || "som før");
    for (const width of [1210, 1240, 1280, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(80);
      const m = await page.locator("table[data-sortable]").filter({ has: page.locator("tr[data-tactics-rider]") }).evaluateAll((all) => {
        const table = all.find((t) => (t as HTMLElement).offsetWidth > 0) as HTMLElement | undefined;
        if (!table) return null;
        const cut = [...table.querySelectorAll<HTMLElement>("td a, td button, td span, th")].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible").map((el) => el.textContent);
        return { room: table.parentElement!.clientWidth, table: table.offsetWidth, columns: table.querySelectorAll("thead th").length, height: table.offsetHeight, cut: cut.slice(0, 3) };
      });
      if (process.env.SHOT_DIR) console.log(where, lang, width, m ? await fit() : "", JSON.stringify(m));
      if (!m) { if (width >= 1210) over.push(`${width}: telefonlisten`); continue; }
      expect(m.columns).toBe(11);
      if (m.table > m.room) over.push(`${width}: ${m.table - m.room} px for bred`);
      if (width < 1920) expect(m.cut, `${width}: afskåret tekst`).toEqual([]);
      else expect(await fit(), 'bred skærm er som før').toBe('som før');
      if (width === 1280 && lang === "da") await shot(page, `kolonner-lange-navne-${where}`, []);
    }
    expect(over).toEqual([]);
  });
}

test("siden hopper ikke, når tabellen måles, og den er rullet helt i bund (1280 px)", async ({ page }) => {
  test.skip(isPhone(), "telefonen bruger en liste");
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page, { riders: [...LONG, ...TEAM.map((r) => ({ ...r, rider_id: `x${r.rider_id}`, race_role: "helper" }))], where: "race" });
  const table = page.locator("table[data-sortable]").locator("visible=true");
  const steps = () => table.evaluate((t) => Object.keys((t.parentElement as HTMLElement).dataset).length);
  await expect.poll(steps).toBeGreaterThan(0); // ellers måles der intet
  // Alt, der kan rulle, står i bund. Så tegnes tabellen igen, uden at den ændrer størrelse.
  const measure = () => table.evaluate((t) => {
    const out: number[] = [];
    for (let el: HTMLElement | null = t.parentElement; el; el = el.parentElement) out.push(Math.round(el.scrollTop));
    return out;
  });
  await table.evaluate((t) => { for (let el: HTMLElement | null = t.parentElement; el; el = el.parentElement) el.scrollTop = el.scrollHeight; });
  const before = await measure();
  expect(Math.max(...before)).toBeGreaterThan(0);
  await table.evaluate((t) => { t.parentElement!.style.paddingRight = "1px"; }); // vækker målingen
  await page.waitForTimeout(150);
  expect(await steps()).toBeGreaterThan(0);
  expect(await measure()).toEqual(before);
});

for (const allowed of [true, false]) test(`truppen: teksten om kaptajn eller sprinter står ${allowed ? "over felterne" : "ikke"}, når reglen ${allowed ? "gælder" : "ikke gælder"}`, async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const race = { id: RACE, name: "Tour de Preview", race_type: "single", race_class: "ProSeries", stages: 1, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null };
  await page.route("**/rest/v1/races**", (r) => json(r, r.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", (r) => json(r, []));
  await page.route(`**/api/races/${RACE}/selection`, (r) => json(r, {
    enabled: true, race, size: { min: 6, max: 8 }, selection: null, availableCount: TEAM.length, sprint_leader_allowed: allowed,
    riders: TEAM.map((rider) => ({ id: rider.rider_id, name: rider.name, suitability: rider.fit, form: 55, fatigue: 10, injured: false })),
  }));
  await login(page);
  await page.goto(`/races/${RACE}`);
  await page.getByRole("tab", { name: "Hold" }).click();
  const panel = page.getByTestId("race-selection-panel");
  await expect(panel).toBeVisible();
  const line = panel.getByTestId("captain-or-sprinter");
  for (const width of isPhone() ? [390, 360] : [1280]) {
    await page.setViewportSize({ width, height: isPhone() ? 760 : 900 });
    if (allowed) {
      await expect(line).toHaveText("Vælg en kaptajn eller en sprinter. Du kan også vælge begge.");
      const text = (await line.boundingBox())!, field = (await panel.getByRole("combobox").first().boundingBox())!;
      expect(text.y + text.height).toBeLessThanOrEqual(field.y);
    } else await expect(line).toHaveCount(0);
    await expect(panel.getByText("Sprinter (valgfri)")).toHaveCount(allowed ? 0 : 1);
    await inside(page);
    if (allowed) await shot(page, `trup-tekst-${width}`, [line]);
  }
});
