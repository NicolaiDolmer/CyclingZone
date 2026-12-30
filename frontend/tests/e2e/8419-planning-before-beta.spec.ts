import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: fundene fra kontrollerne af den nye planlægningsside, der skal være rettet før beta.
const NOW = new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`);
const ON = { planning_workbench: true, planning_v2_default_8419: true };
const LONG_RACE = "Kasseienklassieker van Geraardsbergen";
const LONG_NAMES = [["Wilhelmina", "Wolfsberg"], ["Jean-Christophe", "Vandenbroucke-Rochefoucauld"], ["", "Enmellemrumsløsogmegetlangnavn"]];
const isPhone = () => test.info().project.name.startsWith("mobile");

async function setup(page: Page) {
  const flags = { answer: async (route: Route) => json(route, { flags: ON }) };
  const on = (pattern: string, handle: (route: Route) => unknown) => page.route(pattern, async (route) => {
    if (route.request().method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    else await handle(route);
  });
  await on("**/api/feature-flags**", (route) => flags.answer(route));
  await on("**/api/races/selection/season**", (route) => json(route, {
    ...PLANNING_SEASON_SEED,
    races: PLANNING_SEASON_SEED.races.map((race) => (race.id === "wb-dender" ? { ...race, name: LONG_RACE } : race)),
  }));
  await on("**/api/races/*/selection", (route) => json(route, planningSelectionSeed(new URL(route.request().url()).pathname.split("/").at(-2)!)));
  await on("**/api/peak-plans/board**", (route) => {
    const board = previewPeakBoard();
    return json(route, { ...board, riders: board.riders.map((rider, i) => (LONG_NAMES[i] ? { ...rider, firstname: LONG_NAMES[i][0], lastname: LONG_NAMES[i][1] } : rider)) });
  });
  await page.clock.setFixedTime(NOW);
  await login(page);
  return flags;
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("kan kontakterne ikke læses, bliver spilleren på den nye side", async ({ page }) => {
  const flags = await setup(page);
  flags.answer = (route) => route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" });
  await page.goto("/planning/workbench");
  await expect(page.getByTestId("planning-workbench-page")).toBeVisible();
  await expect(page).toHaveURL(/\/planning\/workbench/);
});

test("er kontakten læst som slukket, vises den gamle side", async ({ page }) => {
  const flags = await setup(page);
  flags.answer = (route) => json(route, { flags: { planning_workbench: false, planning_v2_default_8419: false } });
  await page.goto("/planning/workbench");
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible();
  await expect(page).toHaveURL(/\/planning$/);
});

test("er kontakten læst som slukket, og fejler næste læsning, bliver den gamle side stående", async ({ page }) => {
  const flags = await setup(page);
  flags.answer = (route) => json(route, { flags: { planning_workbench: false, planning_v2_default_8419: false } });
  const read = page.waitForResponse((r) => r.url().includes("/api/feature-flags") && r.ok() && Boolean(r.request().headers().authorization));
  await page.goto("/dashboard");
  await read;
  flags.answer = (route) => route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" });
  for (const later of [61_000, 10 * 60_000]) {
    await page.clock.setFixedTime(new Date(NOW.getTime() + later));
    // Skift side i appen uden at hente den igen, så det seneste svar stadig er kendt.
    await page.evaluate(() => { history.pushState({}, "", "/planning/workbench"); dispatchEvent(new PopStateEvent("popstate")); });
    await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible();
    await expect(page).toHaveURL(/\/planning$/);
    await page.evaluate(() => { history.pushState({}, "", "/dashboard"); dispatchEvent(new PopStateEvent("popstate")); });
    await expect(page).toHaveURL(/\/dashboard$/);
  }
});

test("den gamle side blinker ikke frem, når svaret om kontakterne er over et minut gammelt", async ({ page }) => {
  const flags = await setup(page);
  const read = page.waitForResponse((r) => r.url().includes("/api/feature-flags") && r.ok() && Boolean(r.request().headers().authorization));
  await page.goto("/dashboard");
  await read;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  flags.answer = async (route) => { await held; await json(route, { flags: ON }); };
  await page.clock.setFixedTime(new Date(NOW.getTime() + 61_000));
  if (isPhone()) await page.getByRole("button", { name: "Åbn menu" }).click();
  const link = page.locator('a[href="/planning"]').locator("visible=true").first();
  if (!(await link.count())) await page.getByRole("button", { name: "Planlægning", exact: true }).locator("visible=true").first().click();
  await link.click();
  await expect(page.getByTestId("planning-skeleton")).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/skelet-${test.info().project.name}.png` });
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toHaveCount(0);
  release();
  await expect(page.getByTestId("planning-workbench-page")).toBeVisible();
});

test("Form: lange rytternavne står helt fri af ratingen", async ({ page }) => {
  test.skip(isPhone(), "telefonen har sin egen visning af Form");
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page);
  await page.goto("/planning/workbench?mode=season&form=season");
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  const longest = page.getByLabel(LONG_NAMES[2][1], { exact: true });
  await expect(longest).toBeVisible();
  if (process.env.SHOT_DIR) {
    await longest.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/form-lange-navne.png` });
  }
  const names = page.getByTestId("planner-rail-name");
  for (const [first, last] of LONG_NAMES) {
    const name = names.and(page.getByLabel(`${first} ${last}`.trim(), { exact: true }));
    await expect(name).toBeVisible();
    const text = (await name.textContent())!.replace(/\s/g, "");
    // Et navn, der er delt midt i ordet, har en bindestreg ved bruddet.
    if (first) expect(text).toBe(`${first}${last}`);
    else { expect(text).toContain("-"); expect(text.replaceAll("-", "")).toBe(last); }
    expect(Number(await name.getAttribute("font-size"))).toBeGreaterThanOrEqual(12);
  }
  const ratingLeft = (await page.getByTestId("planner-rail-rating").first().boundingBox())!.x;
  await expect.poll(() => names.evaluateAll((els, left) => els.filter((el) => el.getBoundingClientRect().right > left).map((el) => el.textContent), ratingLeft)).toEqual([]);
});

test("Form: optakt, kurve og formtop holder sig mellem ratingen og status", async ({ page }) => {
  test.skip(isPhone(), "telefonens visning af Form har ingen kurve");
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page);
  await page.goto("/planning/workbench?mode=season&form=season");
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  await expect(page.getByTestId("planner-leadup").first()).toBeVisible();
  // Målene er lagenes egne, før de klippes: kurven er den, der begynder ved diagrammets kant.
  const lanes = await page.getByTestId("planner-lane-layers").evaluateAll((groups) => groups.map((group) => {
    const side = (el: Element) => { const box = el.getBoundingClientRect(); return [box.left, box.right]; };
    const curve = side(group.querySelector("path")!);
    const layers = [...group.querySelectorAll("rect, path")].map(side);
    return { left: Math.min(...layers.map(([left]) => left)) - curve[0], right: Math.max(...layers.map(([, right]) => right)) - curve[1] };
  }));
  expect(lanes.length).toBeGreaterThan(1);
  for (const lane of lanes) {
    expect(lane.left).toBeGreaterThanOrEqual(-1);
    expect(lane.right).toBeLessThanOrEqual(1);
  }
  const ratingRight = await page.getByTestId("planner-rail-rating").first().evaluate((el) => el.getBoundingClientRect().right);
  const leadups = await page.getByTestId("planner-leadup").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
  expect(Math.min(...leadups)).toBeGreaterThan(ratingRight);
});

test("Sæson: den fulde tabel viser hele navnet på et endagsløb på en smal skærm", async ({ page }) => {
  test.skip(!isPhone(), "computeren er dækket af 8419-planning-choices.spec.ts");
  await setup(page); // season_matrix_mobile er slukket: telefonen får den fulde tabel
  await page.goto("/planning/workbench?mode=season");
  const header = page.getByTestId("season-matrix-desktop").locator("th").filter({ hasText: LONG_RACE });
  await header.scrollIntoViewIfNeeded();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/saeson-tabel-${test.info().project.name}.png` });
  const [th, text] = [(await header.boundingBox())!, (await header.getByText(LONG_RACE, { exact: true }).boundingBox())!];
  expect(text.height).toBeGreaterThan(text.width * 4);
  expect(text.x).toBeGreaterThanOrEqual(th.x);
  expect(text.x + text.width).toBeLessThanOrEqual(th.x + th.width + 0.5);
  expect(text.y).toBeGreaterThanOrEqual(th.y);
});

test("Form: en formtop kan trækkes til et andet løb", async ({ page }) => {
  test.skip(isPhone(), "telefonens visning af Form har ingen kurve at trække i");
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page);
  // Én rytter med én formtop fra i dag og fem dage frem, så afstanden mellem håndtagene er fem dage.
  await page.route("**/api/peak-plans/board**", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const board = previewPeakBoard();
    const rider = board.riders.find((r) => r.peaks.some((p) => p.targetRaceId === "wb-preview"))!;
    return json(route, { ...board, riders: [{ ...rider, peaks: rider.peaks.filter((p) => p.targetRaceId === "wb-preview") }] });
  });
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  await page.route("**/api/peak-plans/*", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS" || request.url().includes("/board")) return route.fallback();
    sent.push({ url: new URL(request.url()).pathname, method: request.method(), body: request.postDataJSON() });
    return json(route, { ok: true });
  });
  await page.goto("/planning/workbench?mode=season&form=season");
  await page.getByTestId("season-matrix-view").getByRole("button", { name: "Form", exact: true }).click();
  const handles = page.locator('svg rect[style*="grab"]');
  await expect(handles).toHaveCount(2);
  await handles.first().scrollIntoViewIfNeeded();
  const centre = async (i: number) => { const b = (await handles.nth(i).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const [from, to] = [await centre(0), await centre(1)];
  const perDay = (to.x - from.x) / 5;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 18 * perDay, from.y, { steps: 8 }); // Klassieker van de Kempen er 18 dage fremme
  await page.mouse.up();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].method).toBe("PATCH");
  expect(sent[0].body).toEqual({ target_race_id: "wb-kempen" });
});
