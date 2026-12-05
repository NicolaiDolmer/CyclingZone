import { expect, test } from "./e2e-base.js";
import {
  installNetworkMocks,
  json,
  login,
  stabilizePage,
  TEST_TEAM,
  RIVAL_TEAM,
  RIDERS,
} from "./fixtures.js";
import type { Page, TestInfo } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

async function captureBeta2176(page: Page, info: TestInfo, name: string, action = "Send") {
  const send = page.getByRole("button", { name: action, exact: true });
  // Keep the real form action above the fixed mobile navigation in evidence.
  await send.evaluate(element => element.scrollIntoView({ block: "center", inline: "nearest" }));
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(send).toBeEnabled();
  const navigation = page.locator("[data-mobile-quick-nav]");
  if (await navigation.isVisible()) {
    const [actionBox, navigationBox] = await Promise.all([send.boundingBox(), navigation.boundingBox()]);
    if (!actionBox || !navigationBox) throw new Error("Screenshot actions must have layout boxes");
    expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(navigationBox.y);
  }
  const directory = resolve("../pr-screens/2176-beta");
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, `${info.project.name}-${name}.png`), fullPage: true });
}

const timing = {
  weekday_open_hour: 8,
  weekday_close_hour: 24,
  weekend_open_hour: 8,
  weekend_close_hour: 24,
};
const rider = {
  ...RIDERS[0],
  id: "auto-rider",
  firstname: "Ada",
  lastname: "Pedersen",
  nationality_code: "dk",
};
function listing(own = false, price = 600000) {
  return {
    id: "auto-listing",
    rider,
    seller: own ? TEST_TEAM : RIVAL_TEAM,
    asking_price: 200000,
    auto_accept_price: price,
    status: "open",
  };
}
async function setup(page: Page, { enabled = true, seller = false, listingEligible = true, offerEligible = true } = {}) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.clock.setFixedTime(new Date("2026-11-09T10:00:00Z"));
  await page.route("**/api/feature-flags", (route) =>
    json(route, { flags: { auto_accept_enabled: enabled } })
  );
  await page.route("**/api/market/auto-accept-config", (route) => json(route, timing));
  await page.route("**/api/transfers", (route) => {
    const row: Partial<ReturnType<typeof listing>> = listing(seller);
    if (!listingEligible) delete row.auto_accept_price;
    return json(route, [row]);
  });
  await page.route("**/api/transfers/my-offers", (route) =>
    json(route, {
      sent: [],
      received: seller
        ? [
            {
              id: "auto-offer",
              rider,
              buyer: RIVAL_TEAM,
              offer_amount: 300000,
              status: "pending",
              round: 1,
              auto_accept_eligible: offerEligible,
            },
          ]
        : [],
    })
  );
  await login(page);
  await page.goto(`/transfers?tab=${seller ? "received" : "market"}`);
  await expect(page.getByRole("button", { name: seller ? "Modbud" : /Ada Pedersen/, exact: seller })).toBeVisible({ timeout: 20000 });
}
// #8016 variant B: beloeb og laengde vaelges paa koebers kort; dialogen er bekraeftelsen.
// #9011: køberkortet ligger i markedsrækkens ark (selv en dialog); bekræftelser
// er den ANDEN dialog.
function confirmDialog(page: Page) {
  return page.getByRole("dialog").filter({ hasNot: page.getByTestId("market-listing-sheet") });
}
async function openCard(page: Page) {
  await setup(page);
  await page.getByRole("button", { name: /Ada Pedersen/ }).click();
  return page.getByTestId("buyer-card-8016");
}
async function chooseAuction(card: ReturnType<Page["getByTestId"]>) {
  await card.getByRole("button", { name: /^Start auktion\s*Offentlig/ }).click();
}
async function openBuyer(page: Page, amount = "600000") {
  const card = await openCard(page);
  await chooseAuction(card);
  await card.getByLabel("Dit åbningsbud (CZ$)").fill(amount);
  await card.getByRole("button", { name: "Start auktion", exact: true }).click();
  return page.getByRole("dialog");
}
test("OFF preserves direct negotiations and shows no start dialog", async ({ page }) => {
  await setup(page, { enabled: false });
  await page.getByRole("button", { name: /Ada Pedersen/ }).click();
  await expect(page.getByRole("button", { name: "Start auktion", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("listing-auto-price")).toHaveCount(0);
  await expect(confirmDialog(page)).toHaveCount(0);
});
test("seller cannot send a counter at or above the current auto-price", async ({ page }) => {
  await setup(page, { seller: true });
  await page.getByRole("button", { name: "Modbud", exact: true }).click();
  await expect(page.getByTestId("auto-counter-prices")).toContainText("Listepris");
  const amount = page.getByLabel("Dit modbud (CZ$)");
  await amount.fill("599999");
  await expect(page.getByRole("button", { name: "Send modbud", exact: true })).toBeEnabled();
  await amount.fill("600000");
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Send modbud", exact: true })).toBeDisabled();
  await expect(page.getByText("Kun køberen kan starte den.")).toBeVisible();
  await amount.fill("700000");
  await expect(page.getByRole("button", { name: "Send modbud", exact: true })).toBeDisabled();
});
test("buyer uses free active duration, immediate end preview and Escape", async ({ page }) => {
  const card = await openCard(page);
  await chooseAuction(card);
  await card.getByLabel("Dit åbningsbud (CZ$)").fill("600000");
  await card.getByLabel("timer", { exact: true }).fill("0");
  await card.getByLabel("min", { exact: true }).fill("29");
  await expect(card.getByRole("button", { name: "Start auktion", exact: true })).toBeDisabled();
  await card.getByLabel("min", { exact: true }).fill("30");
  await expect(card.getByRole("button", { name: "Start auktion", exact: true })).toBeEnabled();
  await expect(card.getByTestId("buyer-card-summary")).toHaveText(
    "Starter en offentlig auktion: 600.000 CZ$ i 0 t 30 min. Pengene bindes, mens du fører."
  );
  await card.getByRole("button", { name: "Start auktion", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("buyer-auction-confirm-rows")).toContainText("starter en auktion");
  await expect(dialog.getByTestId("buyer-auction-confirm-rows")).toContainText("Mens du fører");
  await expect(dialog).toContainText("08:00-24:00");
  await expect(dialog).toContainText("11.30");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
test("#8016: an amount for the other choice offers a one-tap switch and keeps the amount", async ({ page }) => {
  const card = await openCard(page);
  // Kortet aabner paa udbudsprisen og buddet.
  await expect(card.getByLabel("Dit tilbud (CZ$)")).toHaveValue("200000");
  await expect(card.getByTestId("listing-auto-price")).toContainText(/600\.000/);
  await card.getByLabel("Dit tilbud (CZ$)").fill("650000");
  await expect(card.getByTestId("buyer-card-error")).toHaveText("Tilbud fra 600.000 CZ$ går gennem en auktion.");
  await expect(card.getByRole("button", { name: "Send bud til sælgeren", exact: true })).toBeDisabled();
  await card.getByRole("button", { name: "Start en auktion med dette beløb", exact: true }).click();
  await expect(card.getByLabel("Dit åbningsbud (CZ$)")).toHaveValue("650000");
  await expect(card.getByTestId("buyer-card-error")).toHaveCount(0);
  // Tilbage til buddet: beloebet staar, og fejlen staar ved det rigtige valg.
  await card.getByRole("button", { name: /^Byd på listen/ }).click();
  await expect(card.getByLabel("Dit tilbud (CZ$)")).toHaveValue("650000");
  await card.getByLabel("Dit tilbud (CZ$)").fill("300000");
  await chooseAuction(card);
  await expect(card.getByTestId("buyer-card-error")).toHaveText("Mindst 600.000 CZ$ for at starte auktion.");
  await card.getByRole("button", { name: "Send det som bud i stedet", exact: true }).click();
  await expect(card.getByTestId("buyer-card-summary")).toContainText("Sender et bud til sælgeren: 300.000 CZ$.");
});
test("#8016: a bid uses the same offer call and says it is a bid in the confirmation and the result", async ({ page }) => {
  const card = await openCard(page);
  const bodies: unknown[] = [];
  await page.route("**/api/transfers/offer", async (route) => {
    bodies.push(route.request().postDataJSON());
    await json(route, { id: "offer-1", status: "pending" }, 201);
  });
  await card.getByLabel("Dit tilbud (CZ$)").fill("300000");
  await card.getByRole("button", { name: "Send bud til sælgeren", exact: true }).click();
  const dialog = confirmDialog(page);
  await expect(dialog.getByTestId("buyer-bid-confirm-rows")).toContainText("sender et bud");
  await expect(dialog.getByTestId("buyer-bid-confirm-rows")).toContainText("Ingen, før handlen går igennem");
  await dialog.getByRole("button", { name: "Send bud til sælgeren", exact: true }).click();
  await expect(page.getByText(/^Bud sendt til sælgeren: 300\.000 CZ\$ for Ada Pedersen\./)).toBeVisible();
  expect(bodies).toEqual([{ rider_id: "auto-rider", offer_amount: 300000, message: "" }]);
});
test("#8016: a started auction says so in the result", async ({ page }) => {
  const dialog = await openBuyer(page, "650000");
  await page.route("**/api/transfers/auto-listing/auto-accept", (route) =>
    json(route, { status: "started", auction_id: "auction-test" }, 201)
  );
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/^Auktion startet: 650\.000 CZ\$ for Ada Pedersen, slutter /)).toBeVisible();
});
test("a stale price refresh requires a second explicit submit", async ({ page }) => {
  const bodies: unknown[] = [];
  const dialog = await openBuyer(page);
  await page.route("**/api/transfers/auto-listing/auto-accept", async (route) => {
    bodies.push(route.request().postDataJSON());
    await json(
      route,
      { errorCode: "auto_accept_price_changed", errorParams: { autoAcceptPrice: 700000 } },
      409
    );
  });
  await page.route("**/api/transfers", (route) => json(route, [listing(false, 700000)]));
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  // #8016: beloebet er spillerens eget; under den nye auto-pris kan han ikke bekraefte.
  await expect(dialog.getByTestId("auto-accept-minimum")).toHaveText("Mindst 700.000 CZ$ for at starte auktion.");
  await expect(dialog.getByRole("button", { name: "Start auktion", exact: true })).toBeDisabled();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    expected_price: 600000,
    bid_amount: 600000,
    duration_minutes: 30,
  });
});
test("rapid submissions reserve the editable bid once and cannot dismiss pending", async ({
  page,
}) => {
  let count = 0;
  let finish: (() => void) | undefined;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const dialog = await openBuyer(page, "800000");
  await page.route("**/api/transfers/auto-listing/auto-accept", async (route) => {
    count++;
    expect(route.request().postDataJSON()).toMatchObject({
      expected_price: 600000,
      bid_amount: 800000,
    });
    await wait;
    await json(route, { status: "started", auction_id: "auction-test" }, 201);
  });
  await dialog.locator("form").evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect.poll(() => count).toBe(1);
  await expect(dialog.getByRole("link", { name: "Ada Pedersen" })).toHaveCount(0);
  await expect(dialog.getByText("Ada Pedersen", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "true"
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tilbage", exact: true }).last()).toBeDisabled();
  finish?.();
  await expect(dialog).toHaveCount(0);
  expect(count).toBe(1);
});

test("crossing closing time refreshes Ends before a binding submit", async ({ page }) => {
  const dialog = await openBuyer(page);
  await page.clock.setFixedTime(new Date("2026-11-09T22:29:45Z"));
  // Refresh the preview clock without any commitment first.
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  await expect(dialog).toContainText("23.59");
  let requests = 0;
  await page.route("**/api/transfers/auto-listing/auto-accept", async (route) => {
    requests++;
    await json(route, { errorCode: "auto_accept_rider_unavailable" }, 409);
  });
  await page.clock.setFixedTime(new Date("2026-11-09T22:30:05Z"));
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  await expect(dialog).toContainText("08.00");
  await expect(dialog.getByTestId("auto-accept-end-updated")).toHaveText(
    "Sluttiden er opdateret. Tjek den, og tryk igen."
  );
  expect(requests).toBe(0);
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  await expect.poll(() => requests).toBe(1);
});
test("owner 10/11: a changed end time shows the server's time and needs a second click", async ({ page }) => {
  const bodies: Record<string, unknown>[] = [];
  const dialog = await openBuyer(page);
  // The server's clock is 5 minutes ahead of the browser's fixed 10:00:00Z.
  const serverEnd = "2026-11-09T10:35:00.000Z";
  await page.route("**/api/transfers/auto-listing/auto-accept", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      await json(route, { errorCode: "auto_accept_end_changed", errorParams: { endsAt: serverEnd, serverNow: "2026-11-09T10:05:00.000Z" } }, 409);
    } else {
      await json(route, { ok: true }, 200);
    }
  });
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Auktionens sluttid er ændret");
  await expect(dialog).toContainText("11.35");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ duration_minutes: 30, expected_end_at: "2026-11-09T10:30:00.000Z" });
  await dialog.getByRole("button", { name: "Start auktion", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toMatchObject({ duration_minutes: 30, expected_end_at: serverEnd });
});

type Call = { method: string; url: string; body: Record<string, unknown> | null };
async function setupSeller(
  page: Page,
  { enabled = true, listed = false, autoPrice = 600000, putStatus = 200 } = {}
) {
  const calls: Call[] = [];
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/api/feature-flags", (route) =>
    json(route, { flags: { auto_accept_enabled: enabled } })
  );
  const existing = {
    id: "own-listing",
    rider: { id: "rider-1" },
    seller: TEST_TEAM,
    asking_price: 200000,
    auto_accept_price: autoPrice,
    status: "open",
  };
  await page.route("**/api/transfers", (route) => {
    const request = route.request();
    if (request.method() === "GET") return json(route, listed ? [existing] : []);
    if (request.method() !== "POST") return route.fallback();
    const body = request.postDataJSON();
    calls.push({ method: "POST", url: request.url(), body });
    return json(
      route,
      { id: "new-listing", rider: { id: "rider-1" }, asking_price: body.asking_price, status: "open" },
      201
    );
  });
  await page.route("**/api/transfers/*", (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") return route.fallback();
    calls.push({ method: "PATCH", url: request.url(), body: request.postDataJSON() });
    return json(route, { id: "own-listing", status: "open" });
  });
  await page.route("**/api/transfers/*/auto-accept-price", (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    calls.push({ method: "PUT", url: request.url(), body });
    if (putStatus !== 200) {
      return json(route, { errorCode: "auto_accept_price_changed", errorParams: { autoAcceptPrice: 650000 } }, putStatus);
    }
    return json(route, { listing_id: "x", auto_accept_price: body.auto_accept_price, status: "updated" });
  });
  await login(page);
  await page.goto(listed ? "/riders/rider-1" : "/riders/rider-1?sell=1");
  return calls;
}
test("seller sets an optional auto-price, validated against the asking price", async ({ page }) => {
  const calls = await setupSeller(page);
  const price = page.getByTestId("transfer-list-price-input");
  const auto = page.getByTestId("transfer-list-auto-price-input");
  await expect(auto).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(/En køber, der kan se auto-prisen/)).toBeVisible();
  const submit = page.getByRole("button", { name: "Sæt til salg", exact: true }).last();
  await price.fill("200000");
  await auto.fill("199999");
  await expect(page.getByTestId("transfer-list-auto-price-error")).toHaveText(
    "Auto-prisen skal være mindst prisen."
  );
  await expect(auto).toHaveAttribute("aria-invalid", "true");
  await expect(submit).toBeDisabled();
  await auto.fill("200000");
  await expect(submit).toBeEnabled();
  await auto.fill("600000");
  await submit.click();
  await expect(page.getByText(/På transferlisten for 200\.000/)).toBeVisible();
  await expect(page.getByTestId("seller-auto-price-status")).toContainText(/Auto-pris 600\.000/);
  expect(calls.map((c) => c.method)).toEqual(["POST", "PUT"]);
  expect(calls[0].body).toMatchObject({ asking_price: 200000 });
  expect(calls[1].url).toContain("/api/transfers/new-listing/auto-accept-price");
  expect(calls[1].body).toEqual({ auto_accept_price: 600000, expected_auto_accept_price: null });
});
test("a failed auto-price save keeps the listing and shows the error", async ({ page }) => {
  await setupSeller(page, { putStatus: 409 });
  const auto = page.getByTestId("transfer-list-auto-price-input");
  await expect(auto).toBeVisible({ timeout: 20000 });
  await page.getByTestId("transfer-list-price-input").fill("200000");
  await auto.fill("600000");
  await page.getByRole("button", { name: "Sæt til salg", exact: true }).last().click();
  await expect(page.getByText(/Auto-prisen blev ikke gemt/)).toBeVisible();
  await expect(page.getByText(/På transferlisten for 200\.000/)).toBeVisible();
});
test("a changed auto-price from another tab is adopted and needs a second explicit save", async ({ page }) => {
  const calls = await setupSeller(page, { listed: true, putStatus: 409 });
  await expect(page.getByText(/På transferlisten for 200.000/)).toBeVisible({ timeout: 20000 });
  await page.getByRole("button", { name: "Redigér priser", exact: true }).click();
  await page.getByTestId("transfer-list-auto-price-input").fill("700000");
  await page.getByRole("button", { name: "Opdatér priser", exact: true }).click();
  await expect(page.getByText(/Auto-prisen blev ikke gemt/)).toBeVisible();
  await expect(page.getByTestId("seller-auto-price-status")).toContainText(/Auto-pris 650.000/);
  await expect(page.getByTestId("transfer-list-auto-price-input")).toBeVisible();
  await page.getByRole("button", { name: "Opdatér priser", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.method === "PUT").length).toBe(2);
  expect(calls.filter((c) => c.method === "PUT")[1].body).toEqual({ auto_accept_price: 700000, expected_auto_accept_price: 650000 });
});
test("seller edits and removes the auto-price on an existing listing", async ({ page }) => {
  const calls = await setupSeller(page, { listed: true });
  await expect(page.getByText(/På transferlisten for 200\.000/)).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("seller-auto-price-status")).toContainText(/Auto-pris 600\.000/);
  await page.getByRole("button", { name: "Redigér priser", exact: true }).click();
  const auto = page.getByTestId("transfer-list-auto-price-input");
  await expect(auto).toHaveValue("600000");
  await expect(page.getByText("Eksisterende bud bliver aldrig til en auktion. Åbne forhandlinger på eller over den nye pris kan ikke længere accepteres, hvis køberen kan se auto-prisen.")).toBeVisible();
  // Raising the asking price sets the auto-price first, so the asking price never passes the old one.
  await page.getByTestId("transfer-list-price-input").fill("250000");
  await auto.fill("700000");
  await page.getByRole("button", { name: "Opdatér priser", exact: true }).click();
  await expect(page.getByTestId("seller-auto-price-status")).toContainText(/Auto-pris 700\.000/);
  expect(calls.map((c) => c.method)).toEqual(["PUT", "PATCH"]);
  expect(calls[0].body).toEqual({ auto_accept_price: 700000, expected_auto_accept_price: 600000 });
  // Empty field removes the auto-price.
  await page.getByRole("button", { name: "Redigér priser", exact: true }).click();
  await auto.fill("");
  await page.getByRole("button", { name: "Opdatér priser", exact: true }).click();
  await expect(page.getByTestId("seller-auto-price-status")).toHaveCount(0);
  const last = calls[calls.length - 1];
  expect(last.method).toBe("PUT");
  expect(last.body).toEqual({ auto_accept_price: null, expected_auto_accept_price: 700000 });
});
test("#8016: a buyer sees the auto price on a listed rider's page", async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { auto_accept_enabled: true } }));
  const other = RIDERS[1];
  await page.route("**/api/transfers", (route) =>
    json(route, [{ id: "rival-listing", rider: { id: other.id }, seller: RIVAL_TEAM, asking_price: 200000, auto_accept_price: 600000, status: "open" }])
  );
  await page.route("**/rest/v1/transfer_listings**", (route) => json(route, { id: "rival-listing", asking_price: 200000 }));
  await login(page);
  await page.goto(`/riders/${other.id}`);
  const strip = page.getByTestId("rider-auto-price");
  await expect(strip).toContainText(/600\.000/, { timeout: 20000 });
  await expect(strip).toContainText("Byd 600.000 CZ$ eller mere for at starte en offentlig auktion.");
  await expect(strip.getByRole("link", { name: "Gå til transferlisten" })).toHaveAttribute("href", "/transfers?tab=market");
});
test("OFF: the seller form has no auto-price field and the old button label", async ({ page }) => {
  const calls = await setupSeller(page, { enabled: false, listed: true });
  await expect(page.getByRole("button", { name: "Redigér pris", exact: true })).toBeVisible({ timeout: 20000 });
  await page.getByRole("button", { name: "Redigér pris", exact: true }).click();
  await expect(page.getByTestId("transfer-list-price-input")).toBeVisible();
  await expect(page.getByTestId("transfer-list-auto-price-input")).toHaveCount(0);
  await expect(page.getByTestId("seller-auto-price-status")).toHaveCount(0);
  expect(calls).toHaveLength(0);
});
test("an eligible buyer sees the approved auto-price row", async ({ page }, info) => {
  await setup(page);
  await page.getByRole("button", { name: /Ada Pedersen/ }).click();
  const row = page.getByTestId("listing-auto-price");
  await expect(row).toContainText("Auto-pris");
  await expect(row).toContainText("Byd dette eller mere for at starte en offentlig auktion.");
  await expect(row).toContainText(/600\.000/);
  if (process.env.BETA2176_SCREENSHOTS) {
    // Clicking a far-right action scrolls the existing wide table. Bring its
    // first columns back into view, as a user can, before capturing evidence.
    await row.evaluate((element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollWidth > parent.clientWidth) parent.scrollLeft = 0;
      }
    });
    await expect(row).toBeInViewport();
    await captureBeta2176(page, info, "eligible", "Send bud til sælgeren");
  }
});

for (const enabled of [false, true]) test(`beta-ineligible pair, viewer flag=${enabled}: ordinary negotiation without auto-price`, async ({ page }, info) => {
  await setup(page, { enabled, listingEligible: false });
  await page.getByRole("button", { name: /Ada Pedersen/ }).click();
  await expect(page.getByTestId("listing-auto-price")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start auktion", exact: true })).toHaveCount(0);
  if (process.env.BETA2176_SCREENSHOTS) {
    await page.getByRole("button", { name: /Ada Pedersen/ }).evaluate((element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollWidth > parent.clientWidth) parent.scrollLeft = 0;
      }
    });
    await captureBeta2176(page, info, `ineligible-${enabled}`);
  }
});

test("beta seller and non-beta counterparty can negotiate above the hidden auto-price", async ({ page }, info) => {
  await setup(page, { seller: true, offerEligible: false });
  await page.getByRole("button", { name: "Modbud", exact: true }).click();
  const amount = page.getByLabel("Dit modbud (CZ$)");
  await amount.fill("700000");
  await expect(page.getByTestId("auto-counter-prices")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  if (process.env.BETA2176_SCREENSHOTS) {
    await captureBeta2176(page, info, "ordinary-counter");
  }
});
