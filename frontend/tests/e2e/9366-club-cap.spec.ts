// #9366: Mit hold viser klubloftet, og afvisningen siger, når det er klubben, der er fuld.
// Kun opdigtede prøvedata.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { AUCTIONS, corsHeaders, installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_TEAM } from "./fixtures.js";
import { parseTable, restObject, wantsObject } from "../../src/preview/mockHandlers.js";

const preflight = (route: Route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()) });

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

type RiderRow = Record<string, unknown> & { id: string };
const OWN = RIDERS.find((r: { id: string }) => r.id === "rider-1") as RiderRow;
const squadRows = (prefix: string, count: number, extra: Record<string, unknown>): RiderRow[] => Array.from({ length: count }, (_, i) => ({
  ...OWN, id: `rider-9366-${prefix}-${i}`, firstname: "Rytter", lastname: `${prefix}${i}`, ...extra,
}));

async function openTeam(page: Page, u23: number, leading: Record<string, unknown>[] = []) {
  const own = [
    ...squadRows("s", 25, { is_academy: false, squad: "senior" }),
    ...squadRows("u", u23, { is_academy: true, squad: "u23" }),
    ...squadRows("j", 10, { is_academy: true, squad: "junior" }),
  ];
  const incoming = squadRows("i", 1, { is_academy: false, squad: "senior", pending_team_id: TEST_TEAM.id });
  await page.route("**/rest/v1/riders**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return preflight(route);
    const url = route.request().url();
    const rows = url.includes("pending_team_id=eq.") ? incoming : url.includes(`team_id=eq.${TEST_TEAM.id}`) ? own : RIDERS;
    return json(route, wantsObject(route.request().headers().accept || "") ? (rows[0] || {}) : rows);
  });
  await page.route("**/rest/v1/auctions**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return preflight(route);
    if (!route.request().url().includes(`current_bidder_id=eq.${TEST_TEAM.id}`)) return route.fallback();
    return json(route, leading);
  });
  await login(page);
  await page.goto("/team");
  await expect(page.getByRole("tab", { name: "Trup 25/30" })).toBeVisible({ timeout: 20_000 });
}

// Tallet er serverens: alle egne ryttere i alle tre trupper plus dem på vej ind.
test("#9366 Mit hold viser klubloftet ved siden af truppens pladser", async ({ page }) => {
  await openTeam(page, 22);
  await expect(page.locator("main header").getByText("58/60 i klubben")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

// Ejer 22/12: "Vis det laveste tal". Truppen har 4 pladser (25 og 1 på vej ind), klubben har 2.
test("#9366 ledige pladser er det laveste af trup og klub", async ({ page }) => {
  await openTeam(page, 22);
  const places = page.getByTestId("squad-action-line").getByRole("link");
  await expect(places).toContainText(/2\s*ledige pladser/);
  await expect(places).toHaveAttribute("href", "/auctions");
});

test("#9366 er klubben fuld, står der 0 ledige pladser, og det er ikke et link til Auktioner", async ({ page }) => {
  // 58 i klubben og to førende bud, det ene på en U23-rytter: serveren afviser næste bud.
  await openTeam(page, 22, [
    { id: "auction-9366-a", is_youth: false, reservation_squad: null }, { id: "auction-9366-b", is_youth: true, reservation_squad: "u23" },
  ]);
  const line = page.getByTestId("squad-action-line");
  await expect(line).toContainText(/0\s*ledige pladser/);
  await expect(line.getByRole("link")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("#9366 et bud, som klubloftet stopper, siger at det er klubben, der er fuld", async ({ page }) => {
  await page.route("**/rest/v1/auctions?*", (route: Route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET" || !url.includes("rider_id=eq.rider-2")) return route.fallback();
    return json(route, { ...restObject(parseTable(url), url), current_price: AUCTIONS[0].current_price });
  });
  await page.route("**/api/auctions/*/bid", (route: Route) => {
    if (route.request().method() === "OPTIONS") return preflight(route);
    return json(route, { error: "Your squad is full (60 riders).", errorCode: "squad_full_bid", errorParams: { maxRiders: 60 } }, 400);
  });
  await login(page);
  await page.goto("/riders/rider-2");
  await page.getByRole("button", { name: "Afgiv bud" }).click();
  await page.getByRole("dialog").getByRole("button").last().click();
  await expect(page.getByText(/Klubben kan højst have 60 ryttere på tværs af alle trupper/).first()).toBeVisible();
});
