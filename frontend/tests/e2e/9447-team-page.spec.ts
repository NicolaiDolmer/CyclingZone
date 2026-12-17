// #9447 (ejerens valg 17/12) · Mit hold: antal i fanen, linjen med det, manageren kan
// gøre noget ved, rolle som tekst og sumlinjen. Samme indhold med tabelkontakten
// slukket og tændt. Reglerne bag hver sætning: src/components/team/squadActionModel.test.ts.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import {
  installNetworkMocks, login, stabilizePage, json, corsHeaders,
  revealMobileTableColumn, RIDERS, TEST_TEAM,
} from "./fixtures.js";
import { wantsObject } from "../../src/preview/mockHandlers.js";

type RiderRow = Record<string, unknown> & { id: string };

const OWN = RIDERS.find((r: { id: string }) => r.id === "rider-1") as RiderRow;
const VALUE = 573_334;
// 25 seniorer. Tre kontrakter udløber i den aktive sæson (mocken: sæson 1), to er til salg.
const SQUAD: RiderRow[] = Array.from({ length: 25 }, (_, i) => ({
  ...OWN,
  id: i === 0 ? OWN.id : `rider-9447-${i}`,
  firstname: i === 0 ? OWN.firstname : "Rytter",
  lastname: i === 0 ? OWN.lastname : `Nummer${i}`,
  is_academy: false,
  market_value: VALUE,
  salary: 10_000,
  contract_end_season: i < 3 ? 1 : 4,
}));
const LISTED = [SQUAD[1].id, SQUAD[9].id];

function preflight(route: Route): boolean {
  if (route.request().method() !== "OPTIONS") return false;
  void route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
  return true;
}

async function openTeam(page: Page, { tanstack, riders = SQUAD, listed = LISTED }: { tanstack: boolean; riders?: RiderRow[]; listed?: string[] }) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const flags = { tanstack_table_9074: tanstack };
  await page.route("**/api/feature-flags**", (route) => (preflight(route) ? undefined : json(route, { flags, ...flags })));
  await page.route("**/rest/v1/transfer_listings*", (route) => (preflight(route) ? undefined
    : json(route, listed.map((id, i) => ({ id: `listing-${i}`, rider_id: id, asking_price: 250_000, status: "open" })))));
  await page.route("**/rest/v1/riders**", (route) => {
    if (preflight(route)) return undefined;
    const url = route.request().url();
    const rows = url.includes("pending_team_id=eq.") ? [] : url.includes(`team_id=eq.${TEST_TEAM.id}`) ? riders : RIDERS;
    return json(route, wantsObject(route.request().headers().accept || "") ? (rows[0] || {}) : rows);
  });
  await login(page);
  await page.goto("/team");
  await expect(page.getByRole("tab", { name: /^Trup \d+\/\d+$/ })).toBeVisible({ timeout: 20_000 });
}

const bodyRows = (page: Page) => page.locator("main table tbody tr:visible");
const sumRow = (page: Page) => page.locator("main table tfoot:visible").first();
const digits = (text: string) => text.replace(/[^\d]/g, "");

for (const tanstack of [false, true]) {
  test(`#9447 Mit hold, tabelkontakten ${tanstack ? "tændt" : "slukket"}: fane, linje, filter og sum følges ad`, async ({ page }) => {
    await openTeam(page, { tanstack });
    const line = page.getByTestId("squad-action-line");
    const places = line.getByRole("link");
    const buttons = line.getByRole("button");

    await expect(page.getByRole("tab", { name: "Trup 25/30" })).toBeVisible();
    await expect(page.getByText(/^Manager: .+ · Division \d$/)).toBeVisible();
    await expect(places).toContainText("5");
    await expect(buttons).toHaveCount(2);
    await expect(buttons.nth(0)).toContainText("3");
    await expect(buttons.nth(1)).toContainText("2");

    await expect(bodyRows(page)).toHaveCount(25);
    await revealMobileTableColumn(page, /^Værdi$/);
    await expect(sumRow(page)).toContainText("25 ryttere");
    expect(digits(await sumRow(page).innerText())).toContain(String(25 * VALUE));

    // Ejer 17/12: CZ$ står kun i sumlinjen, aldrig i rækkerne.
    await expect(sumRow(page)).toContainText("CZ$");
    await expect(bodyRows(page).first()).toContainText("573.334");
    await expect(bodyRows(page).first()).not.toContainText("CZ$");

    // Et tryk filtrerer tabellen, og summen følger med.
    await buttons.nth(0).click();
    await expect(buttons.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(bodyRows(page)).toHaveCount(3);
    await expect(sumRow(page)).toContainText("3 ryttere");
    expect(digits(await sumRow(page).innerText())).toContain(String(3 * VALUE));

    await buttons.nth(1).click();
    await expect(bodyRows(page)).toHaveCount(2);

    // Andet tryk på samme punkt slår filteret fra.
    await buttons.nth(1).click();
    await expect(line.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(bodyRows(page)).toHaveCount(25);

    // Prisen i LISTE-mærket bliver inde i tabellens ramme, også på telefonen, hvor summen
    // gør Værdi-kolonnen bredere: den rykker ned under ordet i stedet for at blive klippet.
    const width = page.viewportSize()?.width ?? 1280;
    if (width >= 390 && width <= 640) {
      const badge = page.locator('main table a[href="/transfers?tab=market"]').first();
      await expect(badge).toContainText("250.000");
      expect(await badge.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(width - 16);
    }

    // Siden kan ikke rulle vandret, heller ikke med CZ$ ved summen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    // Ejer 17/12 (P16): på telefon er hvert punkt mindst 44 x 44 px og overlapper hverken
    // de andre punkter, fanerne over linjen eller knapperne under den.
    if (width <= 640) {
      const { targets, around } = await line.evaluate((el) => {
        const rect = (e: Element) => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { left, top, right, bottom }; };
        const visible = [...document.querySelectorAll("main a, main button")].filter((e) => !el.contains(e) && e.getBoundingClientRect().height > 0);
        return { targets: [...el.querySelectorAll("a, button")].map(rect), around: visible.map(rect) };
      });
      expect(targets).toHaveLength(3);
      targets.forEach((a, i) => {
        expect(a.bottom - a.top).toBeGreaterThanOrEqual(43.9);
        expect(a.right - a.left).toBeGreaterThanOrEqual(44);
        for (const b of [...targets.slice(i + 1), ...around]) {
          const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
          expect(overlap, JSON.stringify({ a, b })).toBe(false);
        }
      });
    }

    // Ejer 17/12: ledige pladser åbner Auktioner i stedet for at filtrere.
    await places.click();
    await expect(page).toHaveURL(/\/auctions$/);
  });
}

test("#9447 linjen er væk, når der intet er at gøre noget ved", async ({ page }) => {
  const full = Array.from({ length: 30 }, (_, i) => ({ ...SQUAD[24], id: `rider-9447-fuld-${i}` }));
  await openTeam(page, { tanstack: false, riders: full, listed: [] });
  await expect(page.getByRole("tab", { name: "Trup 30/30" })).toBeVisible();
  await expect(bodyRows(page)).toHaveCount(30);
  await expect(page.getByTestId("squad-action-line")).toHaveCount(0);
});
