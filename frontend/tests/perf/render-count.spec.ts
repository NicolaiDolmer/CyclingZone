// Tæller for komponentarbejde ved commit på tunge sider (#9089, React Compiler før/efter).
//
// Tæller komponentarbejde registreret ved commit (se renderCounter.ts) på
// Mit hold, rytterdatabasen og løbssiden: først indlæsningen, derefter et par
// faste tryk. Tallet er det React Compiler skal sænke: en memoiseret komponent
// springes over, når dens props er uændrede.
//
// Selve tælleren ligger i renderCounter.ts og er prøvet mod kendte renderantal
// i renderCounter.test.ts.
//
// Kør (bygger først med den aktuelle CZ_REACT_COMPILER, så Playwright, kun desktop-chromium):
//   CZ_REACT_COMPILER=off node scripts/render-count.mjs --repeat-each 3
// Resultatet skrives som JSON til RENDER_COUNT_OUT (standard:
// test-results/render-count-<tilstand>.json), og hver kørsel gemmer tilstanden.
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import { installRenderCounter, type Stats } from "./renderCounter.ts";
import { REACT_COMPILER_MODE_FILE, reactCompilerMode } from "../../vite-plugins/react-compiler.js";
import { installNetworkMocks, login, stabilizePage, json, raceResultsRoute } from "../e2e/fixtures.js";

// Bygget og målingen læser samme miljøvariabel; tilstanden i dist tjekkes før
// hver måling (REACT_COMPILER_MODE_FILE).
const COMPILER = reactCompilerMode(process.env);
const OUT = process.env.RENDER_COUNT_OUT || `test-results/render-count-${COMPILER}.json`;
// Fast ur (regel 16): samme dato i alle målinger, så datoafhængig tekst og
// sortering ikke flytter tallene mellem to kørsler.
const FROZEN_NOW = new Date("2026-12-18T12:00:00Z");

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
  await page.waitForLoadState("networkidle");
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    const { stats } = (window as unknown as { __czRenders: { stats: Stats } }).__czRenders;
    const top = Object.entries(stats.byName)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    return { commits: stats.commits, commitWork: stats.commitWork, top };
  });
}

const RACE = {
  id: "race-e2e-1",
  name: "E2E Tour",
  race_type: "stage_race",
  race_class: "TourFrance",
  stages: 2,
  stages_completed: 2,
  edition_year: 2026,
  status: "completed",
  season: { id: "season-e2e", number: 1 },
  pool_race: null,
};
const rider = (id: string, first: string, last: string) => ({ id, firstname: first, lastname: last, nationality_code: "dk", team: { id: "team-x", name: "Team X" } });
const ADA = rider("rider-1", "Ada", "Pedersen");
const MIK = rider("rider-2", "Mikkel", "Hansen");
const row = (id: string, stage_number: number, result_type: string, rank: number, r: ReturnType<typeof rider>, points = 0, finish_time: string | null = null) => ({
  id, stage_number, result_type, rank, rider_id: r.id, rider_name: `${r.firstname} ${r.lastname}`,
  team_id: r.team.id, team_name: r.team.name, finish_time, points_earned: points, prize_money: 0, rider: r,
  in_breakaway: false, breakaway_caught: false,
});
const RESULTS = [
  row("r1", 1, "stage", 1, ADA, 100, "+0:00"), row("r2", 1, "stage", 2, MIK, 80, "+0:23"),
  row("j1", 1, "leader", 1, ADA), row("r3", 2, "stage", 1, MIK, 100, "+0:00"), row("r4", 2, "stage", 2, ADA, 80, "+0:14"),
  row("g1", 2, "gc", 1, ADA, 0, "+0:00"), row("g2", 2, "gc", 2, MIK, 0, "+0:09"), row("p1", 2, "points", 1, MIK),
  row("m1", 2, "mountain", 1, ADA), row("y1", 2, "young", 1, ADA), row("t1", 2, "team", 1, MIK),
];

type Scenario = { id: string; label: string; path: string; interact: (page: Page) => Promise<void>; mocks?: (page: Page) => Promise<void> };

const SCENARIOS: Scenario[] = [
  {
    id: "team",
    label: "Mit hold",
    path: "/team",
    async interact(page: Page) {
      const tabs = page.locator("main [role=tab]");
      await tabs.nth(1).click();
      await settle(page);
      await tabs.nth(0).click();
    },
  },
  {
    id: "riders",
    label: "Rytterdatabasen",
    path: "/riders",
    async interact(page: Page) {
      await page.locator('main th button:has-text("Alder")').first().click();
      await settle(page);
      await page.locator('main th button:has-text("Rating")').first().click();
    },
  },
  {
    id: "race",
    label: "Løbssiden",
    path: "/races/race-e2e-1",
    async mocks(page: Page) {
      await page.route("**/rest/v1/races**", (route) => {
        const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
        return json(route, wantsObject ? RACE : [RACE]);
      });
      await page.route("**/rest/v1/race_results**", raceResultsRoute(RESULTS));
      await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, []));
      await page.route("**/rest/v1/race_stage_passages**", (route) => json(route, []));
    },
    async interact(page: Page) {
      await page.getByRole("tab", { name: "Stillinger" }).click();
      await settle(page);
      await page.getByRole("button", { name: "Etape 1" }).click();
      await settle(page);
      await page.getByRole("button", { name: "Etape 2" }).click();
    },
  },
];

const results: Record<string, { label: string; path: string; runs: Array<{ compiler: string }> }> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};

for (const scenario of SCENARIOS) {
  test(`render count: ${scenario.label}`, async ({ page }) => {
    // Bygget skal have samme tilstand som den, resultatet gemmes under.
    const built = await page.request.get(`/${REACT_COMPILER_MODE_FILE}`);
    expect(built.ok(), "bygget mangler react-compiler-mode.txt (VITE_E2E=1?)").toBe(true);
    expect((await built.text()).trim(), "bygget har en anden compiler-tilstand end målingen").toBe(COMPILER);
    await page.clock.setFixedTime(FROZEN_NOW);
    await stabilizePage(page);
    await installNetworkMocks(page);
    if (scenario.mocks) await scenario.mocks(page);
    await login(page);
    await page.addInitScript(installRenderCounter);
    await page.goto(scenario.path);
    await expect(page.locator("main h1").first()).toBeVisible();
    await settle(page);
    const load = await snapshot(page);
    await page.evaluate(() => (window as unknown as { __czRenders: { reset: () => void } }).__czRenders.reset());
    await scenario.interact(page);
    await settle(page);
    const interaction = await snapshot(page);
    expect(load.commits, "tælleren fik ingen commits; hook-stubben virker ikke").toBeGreaterThan(0);
    const previous = (results[scenario.id]?.runs ?? []).filter((run) => run.compiler === COMPILER);
    const runs = [...previous, { compiler: COMPILER, load, interaction }];
    results[scenario.id] = { label: scenario.label, path: scenario.path, runs };
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log(`[${COMPILER}] ${scenario.label}: indlæsning ${load.commitWork} komponentarbejde ved commit / ${load.commits} commits · tryk ${interaction.commitWork} / ${interaction.commits}`);
  });
}
