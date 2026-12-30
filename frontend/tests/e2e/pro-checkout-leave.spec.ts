// Et svar fra betalingen må kun sende spilleren videre, hvis man stadig står på /pro.
// Betalingssiden er opfundet og besvares her i prøven. Der laves aldrig et rigtigt køb.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

const CHECKOUT_URL = "https://checkout.example.test/session/1";
const BUY = /^(Videre til betaling|Continue to payment)$/;

async function openPro(page: Page) {
  const calls: Route[] = [];
  const paymentVisits = { value: 0 };
  await page.route("**/api/billing/checkout", (route) => { calls.push(route); });
  await page.route("https://checkout.example.test/**", (route) => {
    paymentVisits.value += 1;
    return route.fulfill({ contentType: "text/html", body: "<h1>payment</h1>" });
  });
  await page.route("**/barrier", (route) => route.fulfill({ body: "ok" }));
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

/** Svarer på købet og vender først tilbage, når siden har haft svaret i hånden. */
async function answer(page: Page, route: Route) {
  await route.fulfill({ json: { checkout_url: CHECKOUT_URL } }).catch(() => {});
  const response = await route.request().response();
  // Intet svar betyder, at siden har afbrudt kaldet. Så er der ikke noget at sende videre på.
  if (!response) return;
  await response.finished();
  // Et kald, siden selv sender bagefter, når først frem efter en eventuel omdirigering.
  await page.evaluate(async () => {
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    await fetch("/barrier");
  }).catch(() => {});
}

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
  await answer(page, calls[0]);
  await expect(page).toHaveURL(CHECKOUT_URL);
  expect(paymentVisits.value).toBe(1);
  expect(calls.length).toBe(1);
});

test("er spilleren gået til en anden side i appen, bliver man der og kan købe igen bagefter", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  await goInApp(page, "/dashboard");
  await expect(page.getByRole("button", { name: BUY })).toHaveCount(0);
  await answer(page, calls[0]);
  expect(paymentVisits.value).toBe(0);
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goBack();
  await clickBuy(page, calls);
  await answer(page, calls[1]);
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
  await answer(page, calls[0]);
  expect(paymentVisits.value).toBe(0);
  for (const route of held) await route.continue();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole("button", { name: BUY })).toHaveCount(0);
});

test("er en helt ny side åbnet, sendes man ikke til betaling", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  await page.goto("/dashboard");
  await answer(page, calls[0]);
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

/** Svaret på den næste side holdes tilbage, så adressen stadig er /pro, mens den hentes. */
async function holdNextPage(page: Page) {
  const held: Route[] = [];
  await page.route("**/dashboard", (route) => {
    if (route.request().isNavigationRequest()) held.push(route);
    else void route.fallback();
  });
  return held;
}

// Safari afbryder selv kaldet, når en ny side er på vej. Chromium gør ikke.
test("er en helt ny side på vej, sendes man ikke til betaling, mens den hentes", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  const held = await holdNextPage(page);
  await clickBuy(page, calls);
  await page.evaluate(() => { window.location.assign("/dashboard"); });
  await expect.poll(() => held.length).toBe(1);
  await answer(page, calls[0]);
  expect(paymentVisits.value).toBe(0);
  await held[0].fallback();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(paymentVisits.value).toBe(0);
});

test("vælger man at blive på siden, virker knappen igen", async ({ page }) => {
  const { calls, paymentVisits } = await openPro(page);
  await clickBuy(page, calls);
  await page.evaluate(() => {
    window.addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = "x"; }, { once: true });
  });
  const dialog = page.waitForEvent("dialog");
  await page.evaluate(() => { setTimeout(() => window.location.assign("/dashboard"), 0); });
  await (await dialog).dismiss();
  await expect(page.getByRole("button", { name: BUY })).toBeEnabled();
  await expect(page.locator("p.text-cz-danger")).toHaveCount(0);
  await clickBuy(page, calls);
  await answer(page, calls[1]);
  await expect(page).toHaveURL(CHECKOUT_URL);
  expect(paymentVisits.value).toBe(1);
});

test("går man tilbage fra betaling, er knappen ikke låst", async ({ page }) => {
  const { calls } = await openPro(page);
  const payments: Route[] = [];
  // Et tomt svar lader siden stå, præcis som den blev forladt.
  await page.route("https://checkout.example.test/**", (route) => { payments.push(route); return route.fulfill({ status: 204 }); });
  await clickBuy(page, calls);
  await answer(page, calls[0]);
  await expect.poll(() => payments.length).toBe(1);
  await expect(page.getByRole("button", { name: BUY })).toBeDisabled();
  // Playwright gemmer ikke sider til tilbageknappen, så browserens besked om det sendes her.
  await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await expect(page.getByRole("button", { name: BUY })).toBeEnabled();
});
