import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { apiResponse } from "../../src/preview/mockHandlers.js";
import type { Page } from "@playwright/test";

// #1012: lånekortet siger, hvor stor gælden bliver med det største lån. Serverens
// max_total_debt er kun det nye lån med gebyr, så holdets nuværende gæld skal med.

type LoanBody = { total_debt?: number | null; configs: Record<string, unknown>[] };

async function openLoans(page: Page, change?: (body: LoanBody) => void) {
  await page.route("**/api/finance/loans", (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    const body = structuredClone(apiResponse("/api/finance/loans")) as LoanBody;
    change?.(body);
    return json(route, body);
  });
  await login(page);
  await page.goto("/finance");
  await page.getByRole("tab", { name: "Lån", exact: true }).click();
}

// Tallene er computeMaxLoanPrincipal for et loft på 900.000 og en gæld på 260.000.
const withDebt = (body: LoanBody) => {
  body.total_debt = 260000;
  Object.assign(body.configs[0], { max_principal: 621359, max_fee: 18641, max_total_debt: 640000 });
  Object.assign(body.configs[1], { max_principal: 609524, max_fee: 30476, max_total_debt: 640000 });
};

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("the loan card adds the debt the team already has", async ({ page }) => {
  await openLoans(page, withDebt);
  await expect(page.getByText(/Største lån lige nu: 621\.359 CZ\$/)).toBeVisible();
  await expect(page.getByText(/Gebyret på 18\.641 CZ\$ .* rammer 900\.000 CZ\$ af loftet på 900\.000 CZ\$/)).toBeVisible();
  await expect(page.getByText(/640\.000/)).toHaveCount(0);

  await page.locator("select", { has: page.locator('option[value="long"]') }).selectOption("long");
  await expect(page.getByText(/Gebyret på 30\.476 CZ\$ .* rammer 900\.000 CZ\$ af loftet på 900\.000 CZ\$/)).toBeVisible();
});

test("the loan card is unchanged for a team without debt", async ({ page }) => {
  await openLoans(page);
  await expect(page.getByText(/Gebyret på 26\.214 CZ\$ .* rammer 900\.000 CZ\$ af loftet på 900\.000 CZ\$/)).toBeVisible();
});

for (const missing of ["total_debt", "max_total_debt"] as const) {
  test(`the loan card leaves the debt line out when ${missing} is missing`, async ({ page }) => {
    await openLoans(page, (body) => {
      withDebt(body);
      if (missing === "total_debt") delete body.total_debt;
      else for (const config of body.configs) config.max_total_debt = null;
    });
    await expect(page.getByText(/Største lån lige nu: 621\.359 CZ\$/)).toBeVisible();
    await expect(page.getByText(/af loftet på/)).toHaveCount(0);
  });
}
