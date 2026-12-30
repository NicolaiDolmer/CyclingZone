// En fil, der kun hentes på forhånd, må ikke genindlæse siden: spilleren har ikke
// bedt om den endnu. Mangler den efter et deploy, reddes siden, når den skal bruges.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, login, stabilizePage } from "./fixtures.js";

// Godt over de 250 ms, chunkErrors.js venter, plus sidens eget tjek af nettet.
const AFTER_RECOVERY_MS = 1500;
const gone = (route: Route) => route.fulfill({ status: 404, body: "" });

function countDocuments(page: Page) {
  const count = { value: 0 };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) count.value += 1;
  });
  return count;
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("telefonens menu mangler efter et deploy: først et tryk på Menu genindlæser siden, og så virker den", async ({ page, isMobile }) => {
  test.skip(!isMobile, "kun telefon");
  await page.route("**/api/feature-flags**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(request), body: JSON.stringify({ flags: { sentence_case_8725: true, phone_nav_9465: true } }) });
  });
  let requests = 0;
  // Den nye side efter genindlæsningen kender den nye fil.
  const documents = countDocuments(page);
  let base = Infinity;
  await page.route("**/assets/PhoneMenuSheet-*.js", (route) => {
    requests += 1;
    return documents.value > base ? route.continue() : gone(route);
  });
  await login(page);
  await expect.poll(() => requests).toBeGreaterThan(0);
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  base = documents.value;
  expect(base, "kun login: intet er genindlæst").toBe(1);

  const button = page.locator("[data-mobile-quick-nav]").getByRole("button", { name: /^Menu/ });
  await button.click();
  await expect.poll(() => documents.value).toBe(base + 1);
  await button.click();
  await expect(page.getByRole("dialog", { name: "Menu", exact: true })).toBeVisible();
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  expect(documents.value).toBe(base + 1);
});

test("en side, der venter på tekster, og hvis fil mangler, genindlæses stadig præcis én gang", async ({ page }) => {
  await login(page);
  const documents = countDocuments(page);
  await page.route("**/assets/SponsorsPage-*.js", gone);
  await page.goto("/sponsors");
  await expect.poll(() => documents.value).toBe(2);
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  expect(documents.value).toBe(2);
});

test("en side, hvis fil kun fejler på forhånd, genindlæses ikke", async ({ page }) => {
  await login(page);
  const documents = countDocuments(page);
  let requests = 0;
  await page.route("**/assets/SponsorsPage-*.js", (route) => {
    requests += 1;
    return requests === 1 ? route.abort() : route.continue();
  });
  await page.goto("/sponsors");
  await expect.poll(() => requests).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  expect(documents.value).toBe(1);
});
