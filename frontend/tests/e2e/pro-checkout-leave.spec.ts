// Et svar fra betalingen må kun sende spilleren videre, hvis man stadig står på /pro.
// Betalingssiden er opfundet og besvares her i prøven. Der laves aldrig et rigtigt køb.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

const CHECKOUT_URL = "https://checkout.example.test/session/1";
const BUY = /^(Videre til betaling|Continue to payment)$/;
// Godt over den tid, en omdirigering tager, når svaret er kommet.
const AFTER_ANSWER_MS = 1000;

async function openPro(page: Page) {
  const calls: Route[] = [];
  const paymentVisits = { value: 0 };
  await page.route("**/api/billing/checkout", (route) => { calls.push(route); });
  await page.route("https://checkout.example.test/**", (route) => {
    paymentVisits.value += 1;
    return route.fulfill({ contentType: "text/html", body: "<h1>payment</h1>" });
  });
  await login(page);
  await page.goto("/pro");
  return { calls, paymentVisits };
}

async function clickBuy(page: Page, calls: Route[]) {
  const before = calls.length;
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: BUY }).click();
  await expect.poll(() => calls.length).toBe(before + 1);
}

// Kaldet kan være afbrudt af siden, og så kan det ikke længere besvares.
const answer = (route: Route) => route.fulfill({ json: { checkout_url: CHECKOUT_URL } }).catch(() => {});

/** Et klik på et link i appen: samme dokument, ny side. */
const goInApp = (page: Page, path: string) => page.evaluate((to) => {
  const link = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].find((a) => a.getAttribute("href") === to);
  if (!link) throw new Error(`intet link til ${to}`);
  link.click();
}, path);

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("et normalt køb sender videre til betaling præcis én gang", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  expect(calls[0].request().postDataJSON()).toMatchObject({ interval: "semiannual", terms_accepted: true });
  await answer(calls[0]);
  await expect(page).toHaveURL(CHECKOUT_URL);
  expect(paymentVisits.value).toBe(1);
  expect(calls.length).toBe(1);
});

test("er spilleren gået til en anden side i appen, bliver man der og kan købe igen bagefter", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  await goInApp(page, "/dashboard");
  await expect(page.getByRole("button", { name: BUY })).toHaveCount(0);
  await answer(calls[0]);
  await page.waitForTimeout(AFTER_ANSWER_MS);
  expect(paymentVisits.value).toBe(0);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goBack();
  await clickBuy(page, calls);
  await answer(calls[1]);
  await expect(page).toHaveURL(CHECKOUT_URL);
});

test("kommer svaret, mens den næste side stadig hentes, sendes man heller ikke til betaling", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  const held: Route[] = [];
  await page.route("**/assets/HelpPage-*.js", (route) => { held.push(route); });
  await clickBuy(page, calls);
  await goInApp(page, "/help");
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: BUY })).toBeVisible();
  await answer(calls[0]);
  await page.waitForTimeout(AFTER_ANSWER_MS);
  expect(paymentVisits.value).toBe(0);
  for (const route of held) await route.continue();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole("button", { name: BUY })).toHaveCount(0);
});

test("er en helt ny side åbnet, sendes man ikke til betaling", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  await page.goto("/dashboard");
  await answer(calls[0]);
  await page.waitForTimeout(AFTER_ANSWER_MS);
  expect(paymentVisits.value).toBe(0);
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("fejler kaldet, vises fejlen, og knappen virker igen", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  await calls[0].abort();
  await expect(page.locator("p.text-cz-danger")).toBeVisible();
  await expect(page.getByRole("button", { name: BUY })).toBeEnabled();
  expect(paymentVisits.value).toBe(0);
});
