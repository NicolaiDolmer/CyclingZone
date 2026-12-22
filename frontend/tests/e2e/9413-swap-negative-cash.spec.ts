// #9413: et nyt bytte fra ryttersiden kan bede om kontant (negativt beløb).
import type { Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { parseTable, restObject } from "../../src/preview/mockHandlers.js";

const preflight = (route: Route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()) });

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("#9413 nyt bytte fra ryttersiden kan bede om kontant med et negativt beløb", async ({ page }) => {
  const sent: unknown[] = [];
  await page.route("**/api/transfers/swaps", (route: Route) => {
    if (route.request().method() === "OPTIONS") return preflight(route);
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().postDataJSON());
    return json(route, { success: true });
  });
  await page.route("**/rest/v1/riders?*", (route: Route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET" || !url.includes("id=eq.rider-2") || !url.includes("pcm_id")) return route.fallback();
    return json(route, { ...restObject(parseTable(url), url), pending_team_id: null, pending_team: null });
  });
  await login(page);
  await page.goto("/riders/rider-2");
  await page.getByRole("button", { name: /Foreslå byttehandel/ }).click();
  const select = page.locator("select", { has: page.locator("option", { hasText: "Vælg rytter du tilbyder" }) });
  const panel = select.locator("xpath=..");
  await select.selectOption({ index: 1 });
  const input = panel.getByRole("textbox").first();
  const send = panel.getByRole("button", { name: "Send byttehandel" });
  // iPhones taltastatur har intet minustegn, så feltet skal bruge det almindelige tastatur.
  await expect(input).toHaveAttribute("inputmode", "text");

  // Et minus alene er ikke et beløb endnu og kan ikke sendes.
  await input.fill("-");
  await expect(send).toBeDisabled();
  await input.fill("-150.000");
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ requested_rider_id: "rider-2", cash_adjustment: -150000 });
});
