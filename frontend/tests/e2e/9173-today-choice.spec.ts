// #9173 og #8026 · I dag på den rigtige side (ejer 16/12: med eget program gælder en ændring kun i dag).
//
// De lette prøver (tests/ui/todayChoice9173.vitest.tsx) sætter selv sidens dele sammen. Her gør siden det, så en
// forkert kobling i TrainingPage.jsx bliver set: hvad sender et tryk, og hvad står der bagefter?
import { readFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_TEAM } from "./fixtures.js";

const words = (file: string) => JSON.parse(readFileSync(new URL(`../../public/locales/en/${file}.json`, import.meta.url), "utf8"));
const training = words("training");
const r5 = words("trainingR5");
const xp = words("trainingXp");

const DAY = "2026-12-22";
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const rider = (key: string, firstname: string, lastname: string) =>
  ({ ...RIDERS[0], id: `rider-9173-${key}`, firstname, lastname, team_id: TEST_TEAM.id, is_academy: false });
const OWN = rider("own", "Lukas", "Berg"); // har sit eget ugeprogram
const PLAIN = rider("plain", "Marco", "Vidal"); // har kun sit faste valg
const SQUAD = [OWN, PLAIN];
type Choice = { session: string | null; effort?: string | null };

/** En lille server i hukommelsen. `writes` er det, siden har sendt: vejen, rytterne og selve valget. */
async function openTraining(page: Page, isMobile: boolean, { trained = false, chosen = {} }: { trained?: boolean; chosen?: Record<string, Choice> } = {}) {
  const writes: unknown[] = [];
  const choices: Record<string, Choice> = { ...chosen };
  const answer = (url: string | RegExp, reply: (route: Route) => unknown) => page.route(url, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, reply(route)));

  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 950 });
  await page.clock.setFixedTime(new Date(`${DAY}T10:00:00Z`));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await answer("**/api/feature-flags**", () => ({ flags: { development_xp_model: true } }));
  await answer("**/rest/v1/riders**", () => SQUAD);
  // En kvittering med XP fra i går, så Udvikling viser den fane, spillerne ser.
  await answer("**/rest/v1/training_day_runs**", () => [{
    id: "run-9173", season_id: "season-e2e", squad: "senior", game_day: 1, created_at: "2026-12-21T20:00:00Z", tick_date: "2026-12-21",
    executed_by: "manager", bonus_applied: true,
    report: { riders: SQUAD.map((r) => ({ rider_id: r.id, focus: "tempo", intensity: "normal", xp: { tempo: 12 } })) },
  }]);
  await answer("**/api/training/me**", () => ({
    enabled: true, betaTester: true, teamId: TEST_TEAM.id, effortLevels: true,
    plans: Object.fromEntries(SQUAD.map((r) => [r.id, { focus: "endurance", intensity: "easy" }])),
    condition: Object.fromEntries(SQUAD.map((r) => [r.id, { form: 60, fatigue: 30, injured_until: null, risk: 0 }])),
    progress: {}, capped: {}, trainability: {}, smartDefaultFocus: {}, slots: { used: 2 }, weekPlan: null, racingToday: {}, todayRun: null,
    riderWeekPlans: { [OWN.id]: Object.fromEntries(DAYS.map((day) => [day, { session: "tempo", intensity: "normal" }])) },
  }));
  await answer("**/api/training/train-now**", () => ({
    enabled: true, available: !trained, locked: trained, settled: trained, instant: true, tickDate: DAY, todayRaces: [], shortRaces: [],
  }));
  await answer("**/api/training/programs", () => ({
    enabled: true, cellsEnabled: true, seeds: {}, assigned: { [OWN.id]: "fixture" },
    catalog: [{ key: "fixture", name: { en: "Road base", da: "Landevej" }, tagline: { en: "", da: "" }, targetTypes: [], audience: null,
      days: Object.fromEntries(DAYS.map((day) => [day, "tempo"])) }],
  }));
  await answer("**/api/training/programs/forecast/week", () => ({ available: false, days: [] }));
  await answer("**/api/training/programs/forecast", () => ({
    available: true, tickDate: DAY, riders: Object.fromEntries(SQUAD.map(({ id }) => [id, {
      fatigue: 35, band: "ok", raceSlots: [], ...(choices[id] ? { dateOverride: { ...choices[id], outcome: "trained", some: false } } : {}),
    }])),
  }));
  await answer("**/api/training/programs/day-overrides", (route) => {
    const method = route.request().method();
    const saved = (ids: string[]) => ids.map((riderId) => ({ riderId, date: DAY, ...choices[riderId] }));
    if (method === "GET") return { enabled: true, today: DAY, overrides: saved(Object.keys(choices)), recent: [] };
    const { riderIds, date, ...choice } = route.request().postDataJSON() as { riderIds: string[]; date: string; levelOnly?: true } & Choice;
    writes.push([`${method} today ${date}`, riderIds, choice]);
    for (const id of riderIds) {
      if (method === "DELETE") delete choices[id];
      else choices[id] = choice.levelOnly ? { session: null, effort: choice.effort } : choice;
    }
    return { ok: true, date, riderIds, overrides: method === "DELETE" ? [] : saved(riderIds) };
  });
  await answer("**/api/training/bulk", (route) => {
    const { riderIds, dayType } = route.request().postDataJSON() as { riderIds: string[]; dayType: string };
    writes.push(["POST plan", riderIds, dayType]);
    return { applied: riderIds.length, plans: Object.fromEntries(riderIds.map((id) => [id, { focus: "endurance", intensity: "rest" }])) };
  });
  await answer(/\/api\/training\/rider-9173-\w+$/, (route) => {
    const { dayType } = route.request().postDataJSON() as { dayType: string };
    writes.push(["POST plan", [route.request().url().split("/").pop()], dayType]);
    return { plan: { focus: "endurance", intensity: "rest" } };
  });
  await login(page);
  await page.addInitScript(() => window.localStorage.setItem("cz_lang", "en"));
  await page.goto("/training");
  await page.getByTestId("r5-overview").waitFor();
  return writes;
}

const row = (page: Page, r: { lastname: string }) => page.getByTestId("r5-row").filter({ hasText: r.lastname });
const effort = (page: Page, r: { lastname: string }, level: "rest" | "hard") =>
  row(page, r).getByTestId("r5-row-effort").getByRole("button", { name: r5.effort[level], exact: true });
const rest = (page: Page, r: { lastname: string }) => effort(page, r, "rest");
async function menu(page: Page, r: { lastname: string }, item: string) {
  await row(page, r).getByTestId("r5-row-menu").click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
/** Udvikling-fanen med rytteren foldet ud. */
async function openDevelopment(page: Page, r: { firstname: string; lastname: string }) {
  await page.getByRole("tab", { name: training.tabs.development }).click();
  await page.getByTestId("development-xp-row").filter({ hasText: r.lastname }).locator("button[aria-expanded]").click();
}

test("#9173 et tryk er dagens valg med eget program og det faste valg uden, fra alle sidens knapper", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const writes = await openTraining(page, isMobile);

  await rest(page, OWN).click();
  await expect(row(page, OWN).getByTestId("r5-only-today")).toHaveText(r5.dayOverride.todayHeading);
  await expect(row(page, OWN).getByTestId("r5-saved")).toBeVisible();
  await expect(rest(page, OWN)).toHaveAttribute("aria-pressed", "true");
  await menu(page, OWN, r5.yourDay.backToProgram);
  await expect(row(page, OWN).getByTestId("r5-only-today")).toHaveCount(0);
  await rest(page, PLAIN).click();
  await expect(row(page, PLAIN).getByTestId("r5-saved")).toBeVisible();
  await expect(row(page, PLAIN).getByTestId("r5-only-today")).toHaveCount(0);
  expect(writes.splice(0)).toEqual([
    [`PUT today ${DAY}`, [OWN.id], { session: "rest" }],
    [`DELETE today ${DAY}`, [OWN.id], {}],
    ["POST plan", [PLAIN.id], "rest"],
  ]);

  // Holdlinjen: ét tryk, hver rytter efter sin egen regel.
  await page.getByTestId("r5-team-line").getByRole("button", { name: r5.effort.rest, exact: true }).click();
  await expect(row(page, OWN).getByTestId("r5-only-today")).toBeVisible();
  expect(writes.splice(0)).toEqual([["POST plan", [PLAIN.id], "rest"], [`PUT today ${DAY}`, [OWN.id], { session: "rest" }]]);

  // Valgpanelet, åbnet fra kortet og fra Udvikling.
  const dialog = page.getByRole("dialog");
  const saveDay = async (day: "recovery" | "rest") => {
    await dialog.getByRole("radio", { name: training.dayPanel[`dayType_${day}`], exact: true }).click();
    await dialog.getByRole("button", { name: training.dayPanel.save, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  };
  await menu(page, OWN, r5.row.details);
  await page.getByRole("button", { name: training.card.changeDay, exact: true }).click();
  await saveDay("recovery");
  await openDevelopment(page, OWN);
  await page.getByRole("button", { name: xp.devFocus.changeFor.replace("{name}", `${OWN.firstname} ${OWN.lastname}`) }).click();
  await saveDay("rest");
  expect(writes).toEqual(["recovery", "rest"].map((session) => [`PUT today ${DAY}`, [OWN.id], { session }]));
});

test("#9173 når dagen er trænet, er der ingen knap for en rytter med eget program, for hans dag kan ikke ændres mere", async ({ page, isMobile }) => {
  await openTraining(page, isMobile, { trained: true });
  for (const [r, buttons] of [[OWN, 0], [PLAIN, 1]] as const) {
    await menu(page, r, r5.row.details);
    const card = page.locator(`#r5-card-${r.id}`);
    await expect(card).toBeVisible();
    await expect.soft(card.getByRole("button", { name: training.card.changeDay, exact: true })).toHaveCount(buttons);
  }
  for (const [r, buttons] of [[OWN, 0], [PLAIN, 1]] as const) {
    await openDevelopment(page, r);
    await expect.soft(page.getByTestId("development-xp-change-focus")).toHaveCount(buttons);
  }
});

test("#9173 uden program, men med et valg kun for i dag: Hård ændrer det valg, og kortet, valgpanelet og fanen kender stadig dagen", async ({ page, isMobile }) => {
  const writes = await openTraining(page, isMobile, { chosen: { [PLAIN.id]: { session: "rest" } } }); // valgt i går i dagsvælgeren
  await expect(row(page, PLAIN).getByTestId("r5-only-today")).toBeVisible();
  await effort(page, PLAIN, "hard").click();
  await expect(effort(page, PLAIN, "hard")).toHaveAttribute("aria-pressed", "true");
  expect(writes).toEqual([[`PUT today ${DAY}`, [PLAIN.id], { levelOnly: true, effort: "hard" }]]);

  // Dagen er hans faste træning på Hård. Ingen mangler en dag, så der står intet tal ved fanen.
  await expect.soft(page.getByRole("tab", { name: training.tabs.today })).toHaveText(training.tabs.today);
  await menu(page, PLAIN, r5.row.details);
  const card = page.locator(`#r5-card-${PLAIN.id}`);
  await expect.soft(card).toContainText(`${training.dayPanel.dayType_training} · ${training.dayPanel.session_endurance}`);
  await card.getByRole("button", { name: training.card.changeDay, exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("radio", { name: training.dayPanel.session_endurance })).toBeChecked({ timeout: 5_000 });
});
