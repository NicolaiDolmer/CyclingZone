// #9158: a full senior squad must not block a bid on a young rider on the
// normal market when his own youth team has room. The bid button stays
// enabled. #9193: the bid area does not say which team he joins.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders, AUCTIONS, evidenceShotPath } from "./fixtures.js";

const SQUAD_COUNTS: Record<"senior" | "junior" | "u23", number> = { senior: 30, junior: 7, u23: 17 };

async function installSquadState(page: Page) {
  // Senior count (is_academy=false) and youth counts (squad=eq.<squad>) are HEAD count queries.
  await page.route("**/rest/v1/riders?*", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const url = request.url();
    const squad = /squad=eq\.(junior|u23)/.exec(url)?.[1] as "junior" | "u23" | undefined;
    const isSeniorCount = request.method() === "HEAD" && url.includes("is_academy=eq.false");
    if (request.method() !== "HEAD" || (!squad && !isSeniorCount)) return route.fallback();
    const count = squad ? SQUAD_COUNTS[squad] : SQUAD_COUNTS.senior;
    return route.fulfill({ status: 200, headers: { ...corsHeaders(request), "Content-Range": `*/${count}` }, body: "" });
  });
  // A free junior (season age 17 in season 1) on a normal auction.
  const youngRider = { ...AUCTIONS[0].rider, birthdate: "2009-05-01", team_id: null };
  const auction = { ...AUCTIONS[0], is_youth: false, seller_team_id: null, seller_team: null, rider: youngRider };
  await page.route("**/rest/v1/auctions?*", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (!request.url().includes("status=in.")) return route.fallback();
    return json(route, [auction]);
  });
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await installSquadState(page);
});

test("#9158: full senior squad, free junior with junior-team room -> bid allowed, no team hint", async ({ page }, testInfo) => {
  await login(page);
  await page.goto("/auctions");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true }).first();
  await expect(row).toBeVisible();
  // Bring the bid area into view (on a phone it sits below the rider stats).
  await row.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await page.waitForTimeout(500);
  await page.screenshot({ path: evidenceShotPath(`pr-screens/9158-young-market-bid-${testInfo.project.name}.png`), fullPage: false });

  await expect(row.getByText(/senior-trup er fuld|senior squad is full/i)).toHaveCount(0);
  // #9193: ingen tekst om hvilket hold rytteren kommer på, hverken i rækken
  // eller i bundarket.
  const teamHint = /ryger|juniorhold|U23-hold|junior team|U23 team|senior squad$/i;
  await expect(row.getByText(teamHint)).toHaveCount(0);
  // #9147 (TASTE-tabel): naar tabellen er smal (telefon, 1280 px med live-feed)
  // staar buddet i bundarket bag ···; ellers i rækkens faste byd-blok.
  const rowBid = row.getByRole("button", { name: /Afgiv bud|Place bid/ });
  if (await rowBid.isVisible()) {
    await expect(rowBid).toBeEnabled();
    return;
  }
  await row.getByTestId("auction-more-auction-1").click();
  const sheet = page.getByTestId("auction-sheet");
  await expect(sheet.getByText(/senior-trup er fuld|senior squad is full/i)).toHaveCount(0);
  await expect(sheet.getByText(teamHint)).toHaveCount(0);
  await expect(sheet.getByTestId("auction-sheet-bid")).toBeEnabled();
});
