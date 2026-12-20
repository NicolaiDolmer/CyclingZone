// #9580: auktionsfladerne har ingen forkortelser ("fx", "min.") og ingen em-dash som
// tom værdi. Arket for din egen rytter (som du ikke selv har sat til salg) slutter
// uden streg, og rundvisningens trin om forlængelse skriver "for eksempel" ud.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { AUCTIONS, RIDERS, RIVAL_TEAM, TEST_TEAM, evidenceShotPath, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

// Fast ur (AGENTS regel 24): ingen prøve læser vægur. Auktionerne slutter 6 timer efter.
const SHOT_NOW = new Date("2026-10-13T12:00:00.000Z");
const FIXED_END = new Date(SHOT_NOW.getTime() + 6 * 60 * 60 * 1000).toISOString();
const OPEN_AUCTION = { ...AUCTIONS[0], calculated_end: FIXED_END };

// Din egen rytter på auktion, sat til salg af et andet hold: intet budfelt, ingen sælgerlinje.
const OWN_RIDER_AUCTION = {
  ...OPEN_AUCTION,
  id: "auction-own-rider-9580",
  seller_team_id: RIVAL_TEAM.id,
  rider: { ...RIDERS[1], team_id: TEST_TEAM.id },
};

async function mockOwnRiderAuction(page: Page) {
  await page.route("**/rest/v1/auctions?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("id")) return route.fallback();
    return json(route, [OWN_RIDER_AUCTION, OPEN_AUCTION]);
  });
}

// Rundvisningen står på trin 3 (tid tilbage og forlængelse).
async function openCountdownTourStep(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("cz-first-bid-shown", "1");
    // Kun på selve listen; et åbent ark skal ikke dækkes af rundvisningen.
    if (!location.search.includes("auction=")) {
      localStorage.setItem("cz-onboarding-tour-step", JSON.stringify({ page: "auctions", step: 2 }));
    }
  });
}

// Røde rammer om de steder, PR'en ændrer (kun i bevisbillederne).
async function markChanged(page: Page, pattern: RegExp, selector = "p, span, li") {
  await page.evaluate(([source, sel]) => {
    const re = new RegExp(source);
    for (const el of Array.from(document.querySelectorAll(sel))) {
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
      if (re.test(own)) (el as HTMLElement).style.outline = "3px solid #d00";
    }
  }, [pattern.source, selector]);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(SHOT_NOW);
  await stabilizePage(page);
  await installNetworkMocks(page);
  // Også rundvisningens liste bruger den faste sluttid, ikke seed-dataens Date.now().
  await mockOwnRiderAuction(page);
});

test("din egen rytter på auktion: arket slutter uden em-dash", async ({ page }) => {
  await login(page);
  await page.goto(`/auctions?auction=${OWN_RIDER_AUCTION.id}`);
  const sheet = page.getByTestId("auction-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("auction-sheet-bid-input")).toHaveCount(0);
  // Kontrakten skrives helt ud, og arket slutter uden en tom streg under fakta.
  await expect(sheet).toContainText("Udløber efter sæson");
  await expect(sheet).not.toContainText("Udl. efter s.");
  await expect(sheet.locator("p").filter({ hasText: /^\s*—\s*$/ })).toHaveCount(0);
});

test("rundvisningen om forlængelse skriver 'for eksempel' ud", async ({ page }) => {
  await openCountdownTourStep(page);
  await login(page);
  await page.goto("/auctions");
  await expect(page.getByText("Tid tilbage og auto-forlængelse")).toBeVisible();
  await expect(page.getByText(/for eksempel mod et autobud/)).toBeVisible();
  await expect(page.getByText(/\bfx\b/)).toHaveCount(0);
});

// Billeder til PR'en (skrives under test-results/evidence, committes ikke).
test("bevisbilleder #9580: arket for egen rytter og rundvisningens trin", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile-webkit", "billederne tages i chromium");
  const tag = process.env.SHOT_TAG ?? "after";
  const file = (state: string) => evidenceShotPath(`pr-screens/9580/${testInfo.project.name}-${state}-${tag}.png`);
  if (testInfo.project.name === "mobile-chromium") await page.setViewportSize({ width: 390, height: 844 });
  await openCountdownTourStep(page);
  await login(page);
  await page.goto("/auctions");
  const tourTitle = page.getByText("Tid tilbage og auto-forlængelse");
  await expect(tourTitle).toBeVisible();
  await markChanged(page, /fx mod|for eksempel mod/);
  await page.screenshot({ path: file("tour") });
  await page.evaluate(() => localStorage.removeItem("cz-onboarding-tour-step"));
  await page.goto(`/auctions?auction=${OWN_RIDER_AUCTION.id}`);
  await expect(page.getByTestId("auction-sheet")).toBeVisible();
  await markChanged(page, /^(Udl\. efter|Udløber efter)/);
  // Den tomme streg nederst i arket (et afsnit for sig), ikke tabellens tom-værdi ved Potentiale.
  await markChanged(page, /^\s*—\s*$/, "[data-testid='auction-sheet'] > p");
  await page.getByRole("dialog", { name: "Mikkel Hansen" }).screenshot({ path: file("sheet") });
});
