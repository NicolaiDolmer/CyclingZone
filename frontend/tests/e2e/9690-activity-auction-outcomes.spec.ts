// #9690 · Aktivitet > Historik: en afsluttet auktion afgøres af vinderen
// (current_bidder_id) og sælgeren (seller_team_id), aldrig af hvor rytteren
// står i dag. Samme regel som Auktionshistorik efter #9447 (lib/auctionOutcome.ts).
//
// Kun opdigtede prøvedata: navne, hold og beløb er fundet på.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { ACTIVE, ACTIVE_EXPECTED, CASES, DA, DA_COMMON, routeAuctions } from "./9690-activity-auction-outcomes.fixture.ts";

async function openActivity(page: Page, subTab: string) {
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  await installNetworkMocks(page);
  await stabilizePage(page);
  await routeAuctions(page);
  await login(page);
  await page.goto("/notifications?tab=activity");
  await page.getByRole("button", { name: new RegExp(`^${subTab}`) }).click();
}

/** Rytterens fornavn → mærke, detaljelinje og beløb, som rækken viser dem. */
const rowsByRider = (page: Page) => page.locator("div.cursor-pointer").filter({ has: page.locator('a[href^="/riders/rider-9690-"]') })
  .evaluateAll((rows) => Object.fromEntries(rows.map((row) => {
    const name = row.querySelector('a[href^="/riders/"]')?.textContent?.trim().split(" ")[0] ?? "";
    const badge = row.querySelector(":scope > span")?.textContent?.trim() ?? "";
    const detail = row.querySelector("p")?.textContent?.trim() ?? "";
    const amount = Array.from(row.querySelectorAll(":scope > span")).map((s) => s.textContent?.trim() ?? "").find((s) => s.endsWith("CZ$")) ?? null;
    return [name, { badge, detail, amount }];
  })));

test.describe("#9690 Aktivitet: afsluttede auktioner afgøres af vinder og sælger", () => {
  for (const c of CASES) {
    test(`${c.name} viser ${c.badge}`, async ({ page }) => {
      await openActivity(page, DA.tabs.history);
      await expect(page.locator(`a[href="/riders/${c.row.rider.id}"]`)).toBeVisible();
      const rows = await rowsByRider(page);
      expect(rows[c.rider]).toEqual({ badge: c.badge, detail: c.detail, amount: c.amount });
    });
  }

  test("aktive auktioner viser de samme mærker som før", async ({ page }) => {
    await openActivity(page, DA_COMMON.nav.item.auctions);
    await expect(page.locator(`a[href="/riders/${ACTIVE[0].rider.id}"]`)).toBeVisible();
    const rows = await rowsByRider(page);
    for (const e of ACTIVE_EXPECTED) {
      expect(rows[e.rider], e.rider).toMatchObject({ badge: e.badge, detail: e.detail });
    }
  });
});
