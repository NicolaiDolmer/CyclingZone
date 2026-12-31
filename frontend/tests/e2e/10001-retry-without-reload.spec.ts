// Fejler en kodefil et øjeblik, henter appen den selv igen (lazyWithRetry.js).
// Lykkes det, må siden ikke genindlæses bagefter. Mangler filen helt, som efter
// et deploy, genindlæses siden præcis én gang.
// Login-sidens egen fil bruges: uden den er der ingen side at vise.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage } from "./fixtures.js";

const PAGE_FILE = "**/assets/LoginPage-*.js";
// Godt over de 250 ms, chunkErrors.js venter, plus sidens eget tjek af nettet.
const AFTER_RECOVERY_MS = 1500;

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

test("en fil, der lykkes i nyt forsøg, genindlæser ikke siden", async ({ page }) => {
  const documents = countDocuments(page);
  let requests = 0;
  const errors: string[] = [];
  page.on("console", (message) => { if (message.text().startsWith("cz-preload-error")) errors.push(message.text()); });
  await page.addInitScript(() => {
    window.addEventListener("vite:preloadError", () => console.log("cz-preload-error"));
  });
  await page.route(PAGE_FILE, (route: Route) => {
    requests += 1;
    return requests === 1 ? route.abort() : route.continue();
  });

  await page.goto("/login");
  await expect.poll(() => requests).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(AFTER_RECOVERY_MS);

  expect(errors.length, "importen fejlede virkelig").toBeGreaterThan(0);
  expect(documents.value).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("cz:recovery-budget"))).toBeNull();
  await expect(page.locator("input[type=email]")).toBeEditable();
});

test("en fil, der er skiftet ud ved et deploy, genindlæser siden præcis én gang, og så virker den", async ({ page }) => {
  const documents = countDocuments(page);
  // Den nye side kender den nye fil.
  await page.route(PAGE_FILE, (route: Route) => (documents.value > 1 ? route.continue() : route.fulfill({ status: 404, body: "" })));

  await page.goto("/login");
  await expect.poll(() => documents.value).toBe(2);
  await page.waitForTimeout(AFTER_RECOVERY_MS);

  expect(documents.value).toBe(2);
  await expect(page.locator("input[type=email]")).toBeEditable();
});

test("mangler filen også bagefter, genindlæses siden ikke i ring", async ({ page }) => {
  const documents = countDocuments(page);
  await page.route(PAGE_FILE, (route: Route) => route.fulfill({ status: 404, body: "" }));

  await page.goto("/login");
  await expect.poll(() => documents.value).toBe(2);
  await page.waitForTimeout(AFTER_RECOVERY_MS * 2);

  expect(documents.value).toBe(2);
});
