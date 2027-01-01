import type { Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: målstigningen har altid sit navn på ruten, og intet navn rammer et andet, et mærke eller et højdetal.
// Opdigtet etape med to hårde toppe tæt på målet, hvor navnet før manglede.
const STAGE = {
  race_id: "wb-preview", stage_number: 1, profile_type: "mountain", finale_type: "long_climb", distance_km: 160, elevation_gain_m: 3200,
  climbs: [
    { name: "Mont Ouest", category: "3", crest_km: 30, length_km: 4, avg_gradient: 6 },
    { name: "Col du Milieu", category: "1", crest_km: 112, length_km: 10, avg_gradient: 7 },
    { name: "Col de la Porte", category: "1", crest_km: 138, length_km: 11, avg_gradient: 7.5 },
    { name: "Mont Final", category: "1", crest_km: 160, length_km: 9, avg_gradient: 8 },
  ],
  sprints: [{ km: 60, kind: "intermediate" }],
};

test("ruten på Planlægning: målstigningen har sit navn, og navnene rammer intet", async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await answer("**/rest/v1/race_stage_profiles**", () => [STAGE]);
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  const phone = test.info().project.name.startsWith("mobile");
  const widths = phone ? [page.viewportSize()!.width] : [1440, 1280, 1024];
  await page.goto("/planning/workbench?race=wb-preview");
  const route = page.getByTestId("planning-big-profile").locator("svg[role=img]").first();
  const toggle = page.getByTestId("planning-profile-toggle").first();
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  for (const width of widths) {
    if (!phone) await page.setViewportSize({ width, height: 900 });
    await expect(route.locator("[data-route-label=climb]").filter({ hasText: /Mont\s*Final/ }), `${width}`).toBeVisible();
    const hits = await route.evaluate((svg) => {
      const box = (e: Element) => { const r = e.getBoundingClientRect(); return { t: e.textContent, l: r.left, r: r.right, o: r.top + 2, u: r.bottom - 2 }; };
      const names = [...svg.querySelectorAll("[data-route-label=climb]")].map(box);
      const rest = [...svg.querySelectorAll("rect[width='22'], circle[r='8'], text")].filter((e) => !e.closest("[data-route-label=climb]")).map(box);
      return names.flatMap((a, i) => [...names.slice(i + 1), ...rest].filter((b) => a.l < b.r && b.l < a.r && a.o < b.u && b.o < a.u).map((b) => `${a.t} × ${b.t}`));
    });
    expect(hits, `${width}`).toEqual([]);
    // Målstigningens navn må ikke stå lige over en anden stignings mærke, for så ligner det dens navn.
    const above = await route.evaluate((svg) => {
      const name = [...svg.querySelectorAll("[data-route-label=climb]")].find((e) => e.textContent!.replace(/\s/g, "").includes("MontFinal"))!.getBoundingClientRect();
      const marks = [...svg.querySelectorAll("rect[width='22']")].map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left).slice(0, -1);
      return marks.filter((m) => name.left < m.right && m.left < name.right && m.top > name.top && m.top - name.bottom < 11).length;
    });
    expect(above, `${width}`).toBe(0);
  }
});
