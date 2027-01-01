// #8419 · Spørgsmålet om ugemte ændringer på telefonen (ejer 29/12, tegning 4): det står nederst, hvor Gem
// står, og ses altid. Computeren er uændret.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, PLANNING_STAGE_PROFILES, PLANNING_STAGE_SCHEDULE, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

const FLAGS = Object.fromEntries("planning_workbench,planning_v2_default_8419,race_page_v6,stage_page_v2,stage_plan_v1,tactics_ready_7864,race_role_scope_choice,phone_nav_9465".split(",").map((k) => [k, true]));
const RACE = "wb-preview";
const LANGS = ["da", "en", "es", "fr", "nl"] as const;
const CLOSE = { da: "Luk", en: "Close", es: "Cerrar", fr: "Fermer", nl: "Sluiten" };
type Setup = { lang?: string; path?: string; selectionError?: boolean; tacticsError?: boolean; lockedStages?: number; loadError?: boolean; oldSheet?: boolean; askCaptain?: boolean };

async function open(page: Page, { lang = "", path = `/planning/workbench?show=list`, selectionError = false, tacticsError = false, lockedStages = 0, loadError = false, oldSheet = false, askCaptain = false }: Setup = {}) {
  const seed = PLANNING_SEASON_SEED.races.find((r) => r.id === RACE)!;
  const sel = planningSelectionSeed(RACE)!;
  const riders = sel.selection!.rider_ids.map((id: string, i: number) => {
    const r = sel.riders.find((x: { id: string }) => x.id === id)!;
    return { rider_id: id, name: r.name, race_role: i === 0 ? "captain" : "helper", abandoned: false, form: r.form, fatigue: r.fatigue, stage_fit: Object.fromEntries(r.stageSuitability.map((v: number, s: number) => [s + 1, v])) };
  });
  const own = <T extends { race_id: string }>(rows: T[]) => rows.filter((p) => p.race_id === RACE);
  const state = { calls: [] as string[], roles: [] as any[], orders: new Map<number, any>(), selectionError, tacticsError, loadError, conflict: false, ordersError: false, oldServer: false, lockedStages, puts: 0, slow: null as Promise<void> | null };
  const on = (pattern: string, handle: (route: Route, url: URL) => unknown) => page.route(pattern, async (route) => {
    const q = route.request();
    if (q.method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(q) });
    else await handle(route, new URL(q.url()));
  });
  await on("**/api/feature-flags**", (r) => json(r, { flags: { ...FLAGS, phone_nav_9465: !oldSheet } }));
  await on("**/api/races/selection/season**", (r) => json(r, { ...PLANNING_SEASON_SEED, races: PLANNING_SEASON_SEED.races.map((x) => (x.id === RACE ? { ...x, stagesCompleted: lockedStages } : x)) }));
  await on("**/api/races/*/selection", (r, u) => {
    if (r.request().method() !== "PUT") return state.loadError ? r.abort() : json(r, planningSelectionSeed(u.pathname.split("/").at(-2)!));
    state.calls.push("squad");
    return state.selectionError ? r.fulfill({ status: 409, headers: corsHeaders(r.request()), contentType: "application/json", body: JSON.stringify({ error: "selection_race_started" }) }) : json(r, { ok: true, saved: 1 });
  });
  await on("**/api/peak-plans/board**", (r) => json(r, previewPeakBoard()));
  await on("**/rest/v1/race_results**", raceResultsRoute([]));
  await on("**/rest/v1/race_stage_profiles**", (r) => json(r, own(PLANNING_STAGE_PROFILES as any[])));
  await on("**/rest/v1/race_stage_schedule**", (r) => json(r, own(PLANNING_STAGE_SCHEDULE)));
  await on(`**/api/races/${RACE}/stage-roles`, async (r) => {
    if (r.request().method() === "PUT") {
      state.puts += 1;
      await state.slow;
      if (state.tacticsError) return r.abort();
      if (state.conflict) return r.fulfill({ status: 409, headers: corsHeaders(r.request()), contentType: "application/json", body: JSON.stringify({ error: "stage_roles_conflict", errors: ["stage_roles_conflict"] }) });
      const body = r.request().postDataJSON();
      // Som den rigtige server (#9993): hele planen gemmes, eller intet. En ældre server tager ikke ordrerne med.
      const together = state.oldServer || state.ordersError ? [] : (body.orders ?? []) as { stage_number: number; order: unknown }[];
      if ([...body.stages, ...together.map((o) => o.stage_number)].some((sn: number) => sn <= state.lockedStages)) return r.fulfill({ status: 409, headers: corsHeaders(r.request()), contentType: "application/json", body: JSON.stringify({ error: "team_orders_stage_locked" }) });
      if (body.stages.length) state.calls.push("roles");
      for (const o of together) { state.calls.push(`orders ${o.stage_number}`); state.orders.set(o.stage_number, o.order as never); }
      state.roles = [...state.roles.filter((o) => !body.stages.includes(o.stage_number)), ...body.overrides];
      return json(r, { ok: true, ...(together.length ? { orders_saved: together.map((o) => o.stage_number) } : {}) });
    }
    return json(r, { enabled: true, role_scope_choice: askCaptain, intention_enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"], stages_completed: state.lockedStages, stage_count: seed.stages, riders, overrides: state.roles, stage_versions: {} });
  });
  await on(`**/api/races/${RACE}/team-orders**`, async (r, u) => {
    if (r.request().method() === "PUT") {
      state.puts += 1;
      await state.slow;
      if (state.tacticsError) return r.abort();
      const stage = Number(u.pathname.split("/").at(-1)), body = r.request().postDataJSON();
      if (state.ordersError) return r.abort();
      if (stage <= state.lockedStages) return r.fulfill({ status: 409, headers: corsHeaders(r.request()), contentType: "application/json", body: JSON.stringify({ error: "team_orders_stage_locked" }) });
      state.calls.push(`orders ${stage}`);
      state.orders.set(stage, body);
      return json(r, { ok: true, order: body });
    }
    return json(r, {
      stage_count: seed.stages, stages_completed: state.lockedStages, race_completed: false, riders, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"],
      stage_plan_enabled: true, saved_stage_numbers: [...state.orders.keys()],
      stages: Array.from({ length: seed.stages }, (_, i) => ({ stage_number: i + 1, locked: i < state.lockedStages, scheduled_at: own(PLANNING_STAGE_SCHEDULE)[i]?.scheduled_at })),
      orders: [...state.orders].map(([stage_number, b]) => ({ stage_number, ...b })),
    });
  });
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  if (lang) await page.addInitScript((l) => { localStorage.setItem("cz_lang", l); sessionStorage.setItem("e2e_lang", l); }, lang);
  await page.goto(path);
  return state;
}

const sheet = (page: Page) => page.getByTestId("planning-race-sheet");
const bar = (page: Page) => page.getByTestId("planning-unsaved-bar").filter({ visible: true });
const bench = (page: Page) => page.getByTestId("planning-workbench");
const close = (page: Page) => sheet(page).getByRole("button", { name: "Luk", exact: true }).last();
const openSheet = async (page: Page, name = "Tour de Preview") => {
  await page.getByTestId("planning-race-row").filter({ hasText: name }).first().click();
  await expect(bench(page)).toHaveAccessibleName(name);
  await expect(bench(page).getByRole("checkbox").first()).toBeVisible();
};
/** Fjern den sidste valgte rytter, langt nede i listen. */
const removeRider = async (page: Page) => bench(page).getByRole("checkbox", { checked: true }).last().click();
const addRiders = async (page: Page, count: number) => { for (let i = 0; i < count; i++) await bench(page).locator('[role="checkbox"][aria-checked="false"]:not([aria-disabled="true"]), input[type="checkbox"]:not(:checked):not(:disabled)').filter({ visible: true }).first().click(); };
const toTactics = async (page: Page) => {
  await page.getByTestId("planning-view-switch").getByRole("button").nth(1).click();
  await expect(page.getByTestId("race-tactics-tab").filter({ visible: true }).first()).toBeVisible();
};
const setHard = (page: Page) => page.locator("[data-tactics-phone-rider]").filter({ visible: true }).nth(1).getByRole("group").filter({ has: page.locator("button[aria-pressed]") }).first().getByRole("button").nth(2).click();
/** Lige efter første etapes start. */
const own1 = () => new Date(PLANNING_STAGE_SCHEDULE.find((x) => x.race_id === RACE && x.stage_number === 1)!.scheduled_at).getTime() + 60_000;
/** Tæller, hvor mange gange en skærmlæser får teksten: hvert synligt live-område, den dukker op i, tæller én gang. */
const countReadings = (page: Page, text: string) => page.addInitScript((wanted) => {
  const w = window as unknown as { readings: number };
  w.readings = 0;
  const live = '[role="status"],[role="alert"],[aria-live="polite"],[aria-live="assertive"]';
  const seen = (el: Element) => (el.textContent ?? "").includes(wanted) && el.getClientRects().length > 0;
  new MutationObserver((changes) => {
    const areas = new Set<Element>();
    for (const change of changes) for (const node of change.addedNodes) {
      if (!(node instanceof Element) || !node.isConnected || !seen(node)) continue;
      for (const el of [node, ...node.querySelectorAll(live)]) if (el.matches(live) && seen(el)) areas.add(el);
      const around = node.parentElement?.closest(live);
      if (around) areas.add(around);
    }
    w.readings += areas.size;
  }).observe(document, { childList: true, subtree: true });
}, text);
const readings = (page: Page) => page.evaluate(() => (window as unknown as { readings: number }).readings);
/** Hele spørgsmålet står på skærmen, og hver knap er mindst 44 px høj. */
async function inView(page: Page) {
  const size = page.viewportSize()!, box = (await bar(page).boundingBox())!;
  expect(box.y).toBeGreaterThan(size.height / 2);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  for (const b of await bar(page).getByRole("button").all()) {
    const r = (await b.boundingBox())!;
    expect(Math.round(r.height)).toBeGreaterThanOrEqual(44);
    expect(r.x).toBeGreaterThanOrEqual(box.x);
    expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width);
    expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
}

test.beforeEach(async ({ page }) => {
  test.skip(!test.info().project.name.startsWith("mobile"), "kun telefonen");
  await installNetworkMocks(page);
  await stabilizePage(page);
});

for (const oldSheet of [false, true]) test(`krydset: spørgsmålet står nederst, listen bliver, og tastaturet går frem og tilbage${oldSheet ? " (det gamle ark)" : ""}`, async ({ page }) => {
  await open(page, { oldSheet });
  await openSheet(page);
  await removeRider(page);
  const last = bench(page).getByRole("checkbox", { checked: true }).last(), y = (await last.boundingBox())!.y;
  await close(page).click();
  await expect(bar(page)).toHaveCount(1);
  await inView(page);
  expect(Math.abs((await last.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("planning-sheet-save")).toHaveCount(0); // i stedet for Kassér ændringer og Gem trup
  await expect(bar(page).locator("button.bg-cz-accent")).toHaveText("Gem og luk");
  await expect(bar(page).getByRole("button", { name: "Bliv her" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByTestId("planning-sheet-save")).toBeVisible();
  await expect(close(page)).toBeFocused();
  await close(page).click();
  await bar(page).getByRole("button", { name: "Kassér", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
});

test("Gem og luk gemmer truppen; går det galt, står grunden i spørgsmålet", async ({ page }) => {
  const state = await open(page, { selectionError: true });
  await openSheet(page);
  await removeRider(page);
  await close(page).click();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(bar(page).getByRole("alert")).toHaveText("Løbet er gået i gang, så truppen er låst.");
  await expect(sheet(page).getByText("Løbet er gået i gang, så truppen er låst.")).toHaveCount(1); // læses kun op én gang
  await inView(page);
  state.selectionError = false;
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.calls).toEqual(["squad", "squad"]);
});

test("for mange ryttere: grunden står over knapperne, og Gem og luk er grå", async ({ page }) => {
  await open(page);
  await openSheet(page);
  const max = Number((await bench(page).innerText()).match(/\d+ af (\d+)\s+valgt/)![1]);
  await addRiders(page, max + 1 - (await bench(page).getByRole("checkbox", { checked: true }).count()));
  await close(page).click();
  await expect(bar(page)).toContainText(`${max + 1} valgt, plads til ${max}. Fjern 1 rytter, så kan du gemme.`);
  await expect(bar(page).getByRole("button", { name: "Gem og luk" })).toBeDisabled();
  await inView(page);
});

// Ejer 31/12, tegning 5: antallet står på selve knappen, så det også ses langt nede i listen.
const SAVE = { da: ["Gem trup", "af"], en: ["Save squad", "of"], es: ["Guardar equipo", "de"], fr: ["Enregistrer l'équipe", "sur"], nl: ["Selectie opslaan", "van"] } as const;
const saveBar = (page: Page) => page.getByTestId("planning-sheet-save").filter({ visible: true });
for (const lang of LANGS) test(`Gem viser antallet, og for mange siger, hvor mange der skal fjernes (${lang}, 360 px)`, async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page, { lang });
  await openSheet(page);
  const [label, of] = SAVE[lang];
  const checked = bench(page).getByRole("checkbox", { checked: true }), save = saveBar(page).getByRole("button").last();
  const picked = await checked.count(), max = PLANNING_SEASON_SEED.races.find((r) => r.id === RACE)!.sizeMax;
  await expect(save).toHaveAccessibleName(`${label} · ${picked} ${of} ${max}`);
  await removeRider(page);
  await expect(save).toHaveAccessibleName(`${label} · ${picked - 1} ${of} ${max}`);
  await expect(save).toBeEnabled();
  // Tallet deles aldrig, og hele teksten kan være i knappen.
  const number = saveBar(page).getByTestId("planning-save-count").locator("span").last();
  expect(await number.evaluate((el) => el.getClientRects().length)).toBe(1);
  expect(await save.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  await addRiders(page, max + 1 - (picked - 1));
  await expect(save).toHaveAccessibleName(`${label} · ${max + 1} ${of} ${max}`);
  await expect(save).toBeDisabled();
  if (lang === "da") await expect(saveBar(page)).toContainText(`${max + 1} valgt, plads til ${max}. Fjern 1 rytter, så kan du gemme.`);
});

test("computeren: linjen nederst siger det samme, og knappen er uden antal", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, { path: `/planning/workbench?race=${RACE}` });
  const max = PLANNING_SEASON_SEED.races.find((r) => r.id === RACE)!.sizeMax;
  await expect(bench(page).getByRole("checkbox").first()).toBeVisible();
  await addRiders(page, max + 1 - (await bench(page).getByRole("checkbox", { checked: true }).count()));
  await expect(bench(page).getByText(`${max + 1} valgt, plads til ${max}. Fjern 1 rytter, så kan du gemme.`).filter({ visible: true }).first()).toBeVisible();
  await expect(bench(page).getByRole("button", { name: "Gem trup", exact: true }).first()).toBeDisabled();
});

test("Gem og luk gemmer også taktikken, også fra Trup og sammen med en ugemt trup", async ({ page }) => {
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await close(page).click();
  await inView(page);
  await expect(page.locator("[data-tactics-phone-save]").filter({ visible: true })).toHaveCount(0); // kun ét sæt knapper
  await bar(page).getByRole("button", { name: "Bliv her" }).click();
  await page.getByTestId("planning-view-switch").getByRole("button").first().click();
  await removeRider(page);
  await close(page).click();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.calls.at(-1)).toBe("squad"); // taktikken først, ellers går den tabt
  expect(state.calls).toContain("orders 1");
});

test("taktikken kan ikke gemmes: arket bliver, og grunden står i spørgsmålet", async ({ page }) => {
  const state = await open(page, { tacticsError: true });
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await close(page).click();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(bar(page).getByText("Din taktik blev ikke gemt. Dine valg er her stadig, så prøv igen.", { exact: true })).toBeVisible();
  await expect(bar(page).getByRole("button", { name: "Gem og luk" })).toBeEnabled();
  await inView(page);
  state.tacticsError = false;
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.calls).toContain("orders 1");
});

test("står Taktik på en låst etape, gemmer Gem og luk stadig de andre etaper", async ({ page }) => {
  const state = await open(page, { lockedStages: 1 });
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await page.getByTestId("planning-stage-line").filter({ visible: true }).first().getByRole("button", { name: /Forrige etape/ }).click();
  await expect(page.locator("[data-tactics-phone-save]").filter({ visible: true })).toHaveCount(0); // Gem er der ikke
  await close(page).click();
  await inView(page);
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.calls).toContain("orders 2");
});

test("er taktikken ændret et andet sted, bliver spilleren på sin etape", async ({ page }) => {
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  const line = page.getByTestId("planning-stage-line").filter({ visible: true }).first();
  for (let i = 0; i < 3; i++) await line.getByRole("button", { name: /Næste etape/ }).click(); // tidskørslen: valget gemmes som indsats
  const there = await line.innerText();
  const riderId = (await page.locator("[data-tactics-phone-rider]").filter({ visible: true }).nth(1).getAttribute("data-tactics-phone-rider"))!;
  await setHard(page);
  state.conflict = true;
  state.roles = [{ stage_number: 4, rider_id: riderId, race_role: "helper", effort: "save" }]; // gemt fra en anden enhed
  await close(page).click();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(bar(page).getByRole("button", { name: "Behold mine" })).toBeVisible();
  await expect(bar(page).getByRole("button", { name: "Gem og luk" })).toBeEnabled();
  const answered = page.waitForResponse((r) => r.request().method() === "PUT").then(() => performance.now());
  const pressed = performance.now();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click(); // igen, mens konflikten står
  await expect(bar(page).getByRole("button", { name: "Gem og luk" })).toBeEnabled({ timeout: 15_000 });
  // Serveren svarer straks. Før ventede siden mindst et sekund, før den sendte, og et til, før knappen kom igen.
  const sent = await answered;
  expect(sent - pressed, "ventetid, før der sendes").toBeLessThan(900);
  expect(performance.now() - sent, "ventetid efter svaret").toBeLessThan(900);
  expect(await line.innerText()).toBe(there);
});

test("er fanens eget gem på vej, venter Gem og luk på det og sender ikke igen", async ({ page }) => {
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  let answer = () => {};
  state.slow = new Promise<void>((resolve) => { answer = resolve; });
  await sheet(page).getByRole("button", { name: /^Gem etape|^Gem taktik/ }).filter({ visible: true }).first().click();
  await expect.poll(() => state.puts).toBe(1);
  await close(page).click();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await page.waitForTimeout(4500); // længere end den gamle ventetid, også i WebKit
  expect(state.puts, "det samme gem er kun sendt én gang").toBe(1);
  await expect(bar(page).getByRole("button", { name: "Gem og luk" })).toBeDisabled();
  answer();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.puts).toBe(1);
});

for (const kind of ["konflikt", "delvist gem"]) test(`${kind}: taktikkens besked læses op én gang pr. gem, og ikke igen ved Bliv her`, async ({ page }) => {
  const title = kind === "konflikt" ? "Taktikken er ændret i et andet vindue" : "Kun en del af planen blev gemt";
  await countReadings(page, title);
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  const line = page.getByTestId("planning-stage-line").filter({ visible: true }).first();
  for (let i = 0; i < 3; i++) await line.getByRole("button", { name: /Næste etape/ }).click(); // tidskørslen: både roller og ordrer gemmes
  const riderId = (await page.locator("[data-tactics-phone-rider]").filter({ visible: true }).nth(1).getAttribute("data-tactics-phone-rider"))!;
  await setHard(page);
  if (kind === "konflikt") {
    state.conflict = true;
    state.roles = [{ stage_number: 4, rider_id: riderId, race_role: "helper", effort: "save" }];
  } else state.ordersError = true;
  await close(page).click();
  const save = bar(page).getByRole("button", { name: "Gem og luk" });
  const presses = kind === "konflikt" ? [1, 2] : [1]; // efter et delvist gem mangler kun ordren: næste fejl har en anden tekst
  for (const times of presses) {
    await save.click();
    await expect(save).toBeEnabled();
    await expect(bar(page)).toContainText(title);
    expect(await readings(page)).toBe(times);
  }
  await bar(page).getByRole("button", { name: "Bliv her" }).click();
  await expect(sheet(page).getByText(title).filter({ visible: true }).first()).toBeVisible(); // den ses stadig i Taktik
  expect(await readings(page)).toBe(presses.length);
});

test("trup-gemmets fejl læses op én gang, også efter Bliv her og et nyt kryds", async ({ page }) => {
  const text = "Løbet er gået i gang, så truppen er låst.";
  await countReadings(page, text);
  await open(page, { selectionError: true });
  await openSheet(page);
  await removeRider(page);
  await close(page).click();
  await bar(page).getByRole("button", { name: "Gem og luk" }).click();
  await expect(bar(page)).toContainText(text);
  expect(await readings(page)).toBe(1);
  await bar(page).getByRole("button", { name: "Bliv her" }).click();
  await expect(sheet(page).getByText(text)).toBeVisible();
  await close(page).click();
  await expect(bar(page)).toContainText(text);
  expect(await readings(page)).toBe(1);
});

test("etapen starter, mens arket er åbent: et nyt tryk gemmer resten", async ({ page }) => {
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  const line = page.getByTestId("planning-stage-line").filter({ visible: true }).first();
  const hard = (rider: number) => page.locator("[data-tactics-phone-rider]").filter({ visible: true }).nth(rider).getByRole("group").filter({ has: page.locator("button[aria-pressed]") }).first().getByRole("button").nth(2);
  await hard(1).click();
  await expect(hard(1)).toHaveAttribute("aria-pressed", "true");
  await line.getByRole("button", { name: /Næste etape/ }).click();
  await expect(hard(1)).toHaveAttribute("aria-pressed", "false"); // etape 2 er kommet frem
  await hard(2).click();
  await expect(hard(2)).toHaveAttribute("aria-pressed", "true");
  await line.getByRole("button", { name: /Forrige etape/ }).click();
  await close(page).click();
  state.lockedStages = 1;
  await page.clock.setFixedTime(own1());
  const save = bar(page).getByRole("button", { name: "Gem og luk" });
  await save.click();
  await expect(save).toBeEnabled();
  expect(state.calls).toEqual([]); // intet er gemt endnu
  await expect(bar(page)).toContainText("En af ændringerne er på en etape, der allerede er startet, og kan ikke gemmes.");
  await expect(bar(page)).not.toContainText("Kun en del af planen blev gemt"); // intet blev gemt
  await expect(bar(page)).not.toContainText("Dine valg er her stadig"); // ikke valget på den startede etape
  await save.click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.calls).toContain("orders 2");
});

test("etapen starter, og kun noget blev gemt: boksen siger det, men ikke at alle valg er her", async ({ page }) => {
  const state = await open(page);
  state.oldServer = true;
  await openSheet(page);
  await toTactics(page);
  const line = page.getByTestId("planning-stage-line").filter({ visible: true }).first();
  const hard = (rider: number) => page.locator("[data-tactics-phone-rider]").filter({ visible: true }).nth(rider).getByRole("group").filter({ has: page.locator("button[aria-pressed]") }).first().getByRole("button").nth(2);
  await hard(1).click();
  await expect(hard(1)).toHaveAttribute("aria-pressed", "true");
  for (let i = 0; i < 3; i++) await line.getByRole("button", { name: /Næste etape/ }).click();
  await expect(line).toContainText("Etape 4 af 4"); // tidskørslen: valget gemmes som rolle, før ordrerne
  await expect(hard(1)).toHaveAttribute("aria-pressed", "false");
  await hard(2).click();
  await expect(hard(2)).toHaveAttribute("aria-pressed", "true");
  await close(page).click();
  state.lockedStages = 1;
  await page.clock.setFixedTime(own1());
  const save = bar(page).getByRole("button", { name: "Gem og luk" });
  await save.click();
  await expect(save).toBeEnabled();
  await expect(bar(page)).toContainText("Kun en del af planen blev gemt");
  await expect(bar(page)).toContainText("En af ændringerne er på en etape, der allerede er startet, og kan ikke gemmes.");
  await expect(bar(page)).not.toContainText("Dine valg er her stadig");
  expect(state.calls).toContain("roles");
  await save.click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.calls).toContain("orders 4");
});

test("den sidste åbne etape starter imens: grunden står i spørgsmålet, også fra Trup", async ({ page }) => {
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await page.getByTestId("planning-view-switch").getByRole("button").first().click();
  await close(page).click();
  state.lockedStages = 4;
  await page.clock.setFixedTime(own1());
  const save = bar(page).getByRole("button", { name: "Gem og luk" });
  await save.click();
  await expect(bar(page)).toContainText("En af ændringerne er på en etape, der allerede er startet, og kan ikke gemmes.");
  await expect(bar(page)).not.toContainText("Dine valg er her stadig");
  expect(state.calls).toEqual([]);
  await expect(save).toBeEnabled();
  await save.click(); // intet mere at gemme: spilleren sidder ikke fast
  await expect(sheet(page)).toHaveCount(0);
});

test("skifter gemmet etape, følger Match med", async ({ page }) => {
  await open(page, { lockedStages: 1, tacticsError: true });
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await page.getByTestId("planning-view-switch").getByRole("button").first().click();
  const match = page.getByTestId("planning-match-scope").filter({ visible: true });
  await match.selectOption("0"); // etapen, der er kørt
  await close(page).click();
  const save = bar(page).getByRole("button", { name: "Gem og luk" });
  await save.click();
  await expect(save).toBeEnabled();
  await bar(page).getByRole("button", { name: "Bliv her" }).click();
  await expect(match).toHaveValue("1");
});

test("i et bredt ark er der kun én guldknap, mens der spørges", async ({ page }) => {
  await open(page);
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await page.setViewportSize({ width: 1010, height: 844 });
  await close(page).click();
  await expect(bar(page)).toBeVisible();
  await expect(sheet(page).locator("button.bg-cz-accent").filter({ visible: true })).toHaveCount(1);
});

test("arkets pile: Gem og åbn gemmer taktikken og åbner næste løb", async ({ page }) => {
  const state = await open(page);
  await openSheet(page);
  await toTactics(page);
  await setHard(page);
  await sheet(page).getByRole("button", { name: /Næste løb/ }).click();
  await inView(page);
  await bar(page).getByRole("button", { name: "Gem og åbn" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(bench(page)).not.toHaveAccessibleName("Tour de Preview");
  expect(state.calls).toContain("orders 1");
});

test("løbet direkte på siden: spørgsmålet står over bundmenuen, også bag Liste", async ({ page }) => {
  await open(page, { path: `/planning/workbench?race=${RACE}&show=race` });
  await expect(bench(page).getByRole("checkbox").first()).toBeVisible();
  await removeRider(page);
  await page.getByTestId("planning-race-nav").getByRole("button", { name: /Næste løb/ }).click();
  await inView(page);
  const nav = page.locator("nav").filter({ visible: true }).last();
  if (await nav.count()) expect((await bar(page).boundingBox())!.y + (await bar(page).boundingBox())!.height).toBeLessThanOrEqual((await nav.boundingBox())!.y + 1);
  await bar(page).getByRole("button", { name: "Bliv her" }).click();
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await page.getByTestId("planning-race-row").filter({ hasNotText: "Tour de Preview" }).first().click();
  await expect(bar(page)).toHaveCount(1);
  await inView(page);
});

const question = (page: Page) => page.getByTestId("captain-how-long").filter({ visible: true });
/** Et ubesvaret spørgsmål om kaptajnen i tabellen, og en anden ændring, der kan gemmes. */
const askForCaptain = async (page: Page) => {
  await expect(bench(page).getByRole("checkbox").first()).toBeVisible();
  await toTactics(page);
  const rows = page.locator("tr[data-tactics-rider]").filter({ visible: true });
  await rows.nth(2).getByRole("button", { name: /^Hård/ }).first().click();
  await rows.nth(1).getByRole("button", { name: "Hjælper", exact: true }).first().click();
  await page.getByRole("button", { name: /Holdet kører for ham/ }).filter({ visible: true }).first().click();
  await expect(question(page)).toHaveCount(1);
};
const viaList = async (page: Page) => {
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await expect(question(page)).toHaveCount(0);
  await page.getByTestId("planning-race-row").filter({ hasNotText: "Tour de Preview" }).first().click();
};
/** Uden svar gemmes intet, og løbet bliver. Med et svar gemmer næste tryk det hele, også kaptajnen. */
const answerFirst = async (page: Page, state: Awaited<ReturnType<typeof open>>) => {
  const riderSheet = page.getByTestId("tactics-phone-rider-sheet");
  for (const again of [true, false]) {
    await bar(page).getByRole("button", { name: "Gem og åbn" }).click();
    await expect(question(page)).toBeInViewport();
    await expect(bench(page)).toHaveAccessibleName("Tour de Preview");
    expect(state.calls).toEqual([]);
    // Lukkes rytterens ark uden svar, spørger næste tryk igen.
    if (again && await riderSheet.count()) { await page.keyboard.press("Escape"); await expect(riderSheet).toHaveCount(0); }
  }
  await question(page).getByRole("button", { name: "Resten af løbet" }).click();
  if (await riderSheet.count()) await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: "Gem og åbn" }).click();
  await expect(bench(page)).not.toHaveAccessibleName("Tour de Preview");
  expect(state.calls).toEqual(expect.arrayContaining(["roles", "orders 1"]));
  expect(new Set(state.roles.filter((r) => r.race_role === "captain").map((r) => r.rider_id)).size).toBe(1);
};

test("spørgsmålet om kaptajnen falder ikke bort bag Liste (lille skrift i browseren: tabel i smalt vindue)", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 852 });
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.documentElement.style.setProperty("font-size", "12px", "important")));
  const state = await open(page, { path: `/planning/workbench?race=${RACE}&show=race`, askCaptain: true });
  await askForCaptain(page);
  await viaList(page);
  await answerFirst(page, state);
});

for (const list of [false, true]) test(`vinduet bliver smalt, mens der spørges om kaptajnen: spørgsmålet følger med${list ? ", også bag Liste" : ""}`, async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  const state = await open(page, { path: `/planning/workbench?race=${RACE}&show=race`, askCaptain: true });
  await askForCaptain(page);
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(question(page)).toHaveCount(0);
  if (list) await viaList(page);
  else await page.getByTestId("planning-race-nav").getByRole("button", { name: /Næste løb/ }).click();
  await answerFirst(page, state);
});

for (const lang of LANGS) test(`der er plads ved 360 og 390 px (${lang})`, async ({ page }) => {
  await open(page, { lang });
  await openSheet(page);
  await removeRider(page);
  await sheet(page).getByRole("button", { name: CLOSE[lang], exact: true }).last().click();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await inView(page);
    expect((await bar(page).boundingBox())!.height).toBeLessThanOrEqual(150);
  }
});
