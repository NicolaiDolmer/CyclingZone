// Gengivelsestæller for tunge sider (#9089, React Compiler før/efter).
//
// Tæller hvor mange gange React-komponenter køres (render-funktionen kaldt) på
// Mit hold, rytterdatabasen og løbssiden: først indlæsningen, derefter et par
// faste tryk. Tallet er det React Compiler skal sænke: en memoiseret komponent
// springes over, når dens props er uændrede.
//
// Sådan tælles: en stub af React DevTools' globale hook (som også prod-buildet
// kalder) får hver commit. Kun de fibre React faktisk arbejdede på i commit'en
// besøges (et urørt undertræ genbruger forældrens gamle child-fiber), og en
// komponent tæller når React satte PerformedWork-flaget (= render kørt).
//
// Kør (bygger og starter e2e-serveren selv, kun desktop-chromium):
//   npx playwright test -c playwright.render-count.config.js
// Resultatet skrives som JSON til RENDER_COUNT_OUT (standard: test-results/render-count.json).
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import { installNetworkMocks, login, stabilizePage, json, raceResultsRoute } from "../e2e/fixtures.js";

const OUT = process.env.RENDER_COUNT_OUT || "test-results/render-count.json";

// Fibre er React-interne objekter uden offentlige typer.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fiber = any;
type Stats = { commits: number; renders: number; byName: Record<string, number> };

function installRenderCounter() {
  const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]); // Function, Class, ForwardRef, Memo, SimpleMemo
  const PERFORMED_WORK = 1;
  const stats: Stats = { commits: 0, renders: 0, byName: {} };
  const w = window as unknown as Record<string, unknown>;
  const nameOf = (fiber: Fiber): string => {
    let type = fiber.type;
    if (type && typeof type === "object") type = type.render || type.type || type;
    if (type && typeof type === "object" && type.render) type = type.render;
    return (type && (type.displayName || type.name)) || "anonymous";
  };
  const visit = (fiber: Fiber): void => {
    if (COMPONENT_TAGS.has(fiber.tag) && (fiber.flags & PERFORMED_WORK) === PERFORMED_WORK) {
      stats.renders += 1;
      const name = nameOf(fiber);
      stats.byName[name] = (stats.byName[name] || 0) + 1;
    }
    // Urørt undertræ: forælderen beholdt sin gamle child-fiber.
    if (fiber.alternate && fiber.child === fiber.alternate.child) return;
    for (let child = fiber.child; child; child = child.sibling) visit(child);
  };
  w.__czRenders = {
    stats,
    reset() {
      stats.commits = 0;
      stats.renders = 0;
      stats.byName = {};
    },
  };
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(this: { renderers: Map<number, unknown> }, renderer: unknown) {
      const id = this.renderers.size + 1;
      this.renderers.set(id, renderer);
      return id;
    },
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      stats.commits += 1;
      const current = root.current;
      if (current.alternate && current.child === current.alternate.child) return;
      for (let child = current.child; child; child = child.sibling) visit(child);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
}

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
    return { commits: stats.commits, renders: stats.renders, top };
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

const results: Record<string, { label: string; path: string; runs: unknown[] }> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};

for (const scenario of SCENARIOS) {
  test(`render count: ${scenario.label}`, async ({ page }) => {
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
    const runs = (results[scenario.id]?.runs ?? []).concat([{ load, interaction }]);
    results[scenario.id] = { label: scenario.label, path: scenario.path, runs };
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log(`${scenario.label}: indlæsning ${load.renders} gengivelser / ${load.commits} commits · tryk ${interaction.renders} / ${interaction.commits}`);
  });
}
