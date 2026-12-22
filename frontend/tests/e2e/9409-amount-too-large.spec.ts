// #9409 (Sentry CYCLINGZONE-BZ): et beløb over 2.000.000.000 CZ$ gav en 500 fra
// serveren. Feltet viser nu grænsen, og intet sendes, før beløbet er gyldigt.
// Beviser i browseren, for modbud, nyt bud, bytte-modbud og nyt bytte:
//   1. 5000000000 bliver stående i feltet, fejlen vises, Send er spærret, og der
//      går intet kald afsted.
//   2. Et bytte sendes aldrig med 0 kontant i stedet for et ugyldigt beløb. Tomt
//      felt betyder stadig 0, og et negativt gyldigt beløb kan sendes.
//   3. Rettes beløbet til et gyldigt tal, forsvinder fejlen, og det rigtige tal
//      sendes.
// CZ_9409_BEFORE=1 bruges kun til før-billedet (bygget uden rettelsen).
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM, RIVAL_TEAM, evidenceShotPath } from "./fixtures.js";
import { parseTable, restObject } from "../../src/preview/mockHandlers.js";

type Write = { method?: string; path: string; body: unknown };

const BEFORE = process.env.CZ_9409_BEFORE === "1";
const SHOT = BEFORE ? "before" : "after";
const TOO_LARGE = "5000000000";
const TOO_LARGE_TEXT = /Beløbet er for stort\. Det højeste er 2\.000\.000\.000 CZ\$/;

const rider = (id: string, firstname: string, lastname: string) => ({
  id, firstname, lastname, nationality_code: "dk", birthdate: "1999-04-12",
  base_value: 900000, market_value: 900000, salary: 70000,
  contract_length: 2, contract_end_season: 4, primary_type: "climber", secondary_type: null,
});
const ME = { id: TEST_TEAM.id, name: TEST_TEAM.name };
const RIVAL = { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name };
const STAMP = { created_at: "2026-12-10T08:00:00.000Z", updated_at: "2026-12-10T08:00:00.000Z" };

const RECEIVED_OFFER = {
  id: "offer-9409-received", rider: rider("rider-9409-a", "Villads", "Kragh"),
  buyer: RIVAL, seller: ME, offer_amount: 300000, counter_amount: null,
  status: "pending", round: 1, message: null, ...STAMP,
};
const SENT_OFFER = {
  id: "offer-9409-sent", rider: rider("rider-9409-b", "Storm", "Bækgaard"),
  buyer: ME, seller: RIVAL, offer_amount: 300000, counter_amount: 450000,
  status: "countered", round: 2, message: null, ...STAMP,
};
const RECEIVED_SWAP = {
  id: "swap-9409-received", proposing: RIVAL, receiving: ME,
  offered: rider("rider-9409-c", "Alfred", "Nyholm"), requested: rider("rider-9409-d", "Elias", "Thorup"),
  cash_adjustment: 100000, counter_cash: null, status: "pending", message: null, ...STAMP,
};
const SENT_SWAP = {
  id: "swap-9409-sent", proposing: ME, receiving: RIVAL,
  offered: rider("rider-9409-e", "Anton", "Ravn"), requested: rider("rider-9409-f", "Malthe", "Skov"),
  cash_adjustment: 100000, counter_cash: 250000, status: "countered", message: null, ...STAMP,
};

const groups = (sent: unknown[], received: unknown[]) => ({ sent, received, archivedSent: [], archivedReceived: [] });

/** Mocker tilbud og bytter, og samler alle skrivende kald. */
async function installMarketMocks(page: Page) {
  const writes: Write[] = [];
  const record = (route: Route) => {
    const request = route.request();
    writes.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() });
    return json(route, { success: true });
  };
  const preflight = (route: Route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()) });

  await page.route("**/api/transfers/my-offers**", (route: Route) => json(route, groups([SENT_OFFER], [RECEIVED_OFFER])));
  await page.route("**/api/transfers/swaps", (route: Route) => {
    const method = route.request().method();
    if (method === "OPTIONS") return preflight(route);
    if (method === "POST") return record(route);
    return json(route, groups([SENT_SWAP], [RECEIVED_SWAP]));
  });
  for (const pattern of ["**/api/transfers/offers/*", "**/api/transfers/swaps/*"]) {
    await page.route(pattern, (route: Route) => (route.request().method() === "OPTIONS" ? preflight(route) : record(route)));
  }
  return writes;
}

/** Skriv et ugyldigt beløb og kræv: teksten står, fejlen vises, Send er spærret, intet kald. */
async function expectBlocked(input: Locator, send: Locator, writes: Write[]) {
  await input.fill(TOO_LARGE);
  if (BEFORE) return;
  await expect(input).toHaveValue(TOO_LARGE);
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input.locator("xpath=following-sibling::p").filter({ hasText: TOO_LARGE_TEXT })).toBeVisible();
  await expect(send).toBeDisabled();
  // Klik i selve knappen (ikke et tvunget museklik: på telefon rammer det
  // bundmenuen, når knappen ligger under den).
  await send.evaluate((button) => (button as HTMLButtonElement).click());
  expect(writes).toHaveLength(0);
}

/** Ret til et gyldigt beløb og kræv, at netop det tal sendes. */
async function expectSends(input: Locator, send: Locator, writes: Write[], amount: number, match: Record<string, unknown>) {
  await input.fill(String(amount));
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body).toMatchObject(match);
  writes.length = 0;
}

/** Det inderste kort, der både rummer rytterens navn og kortets åbne-knap. */
function cardFor(page: Page, riderName: string, openLabel: string) {
  return page.locator("div", { hasText: riderName })
    .filter({ has: page.getByRole("button", { name: openLabel, exact: true }) })
    .last();
}

/** Telefonbillede med beløbsfeltet midt på skærmen, så bundmenuen ikke dækker det. */
async function shot(input: Locator, name: string, testInfo: TestInfo) {
  if (testInfo.project.name !== "mobile-chromium") return;
  await input.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await input.page().screenshot({ path: evidenceShotPath(`pr-screens/9409/raw/${name}-${SHOT}.png`) });
}

/** Knappen er spærret, og dens beskrivelse peger på en besked, der findes og siger `text`. */
async function expectBlockedWithDescription(button: Locator, text: RegExp) {
  await expect(button).toHaveAttribute("aria-disabled", "true");
  const id = await button.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  await expect(button.page().locator(`[id="${id}"]`)).toHaveText(text);
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("modbud og nyt bud: for stort beløb bliver stående, sendes ikke, og et rettet beløb sendes", async ({ page }, testInfo) => {
  const writes = await installMarketMocks(page);
  await login(page);

  // Modbud på et modtaget tilbud.
  await page.goto("/transfers?tab=received");
  const received = cardFor(page, "Villads Kragh", "Modbud");
  await received.getByRole("button", { name: "Modbud", exact: true }).click();
  const counterInput = received.locator(`#counter-${RECEIVED_OFFER.id}`);
  const counterSend = received.getByRole("button", { name: "Send", exact: true });
  await expectBlocked(counterInput, counterSend, writes);
  await shot(counterInput, "modbud", testInfo);
  if (BEFORE) return;
  await expectSends(counterInput, counterSend, writes, 350000, { action: "counter", counter_amount: 350000 });

  // Nyt bud på et sendt tilbud, hvor sælger har givet modbud.
  await page.goto("/transfers?tab=sent");
  const sent = cardFor(page, "Storm Bækgaard", "Nyt bud");
  await sent.getByRole("button", { name: "Nyt bud", exact: true }).click();
  const newInput = sent.getByRole("textbox").first();
  const newSend = sent.getByRole("button", { name: "Send", exact: true });
  await expectBlocked(newInput, newSend, writes);
  await expectSends(newInput, newSend, writes, 400000, { action: "new_offer", counter_amount: 400000 });
});

test("bytte-modbud: ugyldigt beløb sendes aldrig som 0; tomt felt er 0, og negativt beløb kan sendes", async ({ page }, testInfo) => {
  const writes = await installMarketMocks(page);
  await login(page);

  for (const [tab, name] of [["received", "Alfred Nyholm"], ["sent", "Anton Ravn"]]) {
    await page.goto(`/transfers?tab=${tab}`);
    const card = cardFor(page, name, "Modbud");
    const open = card.getByRole("button", { name: "Modbud", exact: true });
    const input = card.getByRole("textbox").first();
    const send = card.getByRole("button", { name: "Send", exact: true });

    await open.click();
    await expectBlocked(input, send, writes);
    if (tab === "received") await shot(input, "bytte-modbud", testInfo);
    if (BEFORE) return;

    // Tomt felt betyder stadig 0 kontant.
    await input.fill("");
    await expect(send).toBeEnabled();
    await send.click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toMatchObject({ action: "counter", counter_cash: 0 });
    writes.length = 0;

    // Negativt gyldigt beløb, og derefter et rettet positivt beløb.
    await open.click();
    await expectSends(input, send, writes, -50000, { action: "counter", counter_cash: -50000 });
    await open.click();
    await expectBlocked(input, send, writes);
    await expectSends(input, send, writes, 75000, { action: "counter", counter_cash: 75000 });

    // Luk og åbn panelet efter et ugyldigt beløb: feltet viser igen et gyldigt
    // tal, og så må Send ikke stå spærret uden forklaring.
    await open.click();
    await expectBlocked(input, send, writes);
    await open.click();
    await expect(input).toHaveCount(0);
    await open.click();
    await expect(input).toHaveValue("0");
    await expect(send).toBeEnabled();
    await send.click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toMatchObject({ action: "counter", counter_cash: 0 });
    writes.length = 0;
  }
});

test("nyt bytte fra ryttersiden: ugyldigt beløb sendes aldrig som 0; tomt felt er 0", async ({ page }, testInfo) => {
  const writes = await installMarketMocks(page);
  // Seed-rytteren er midt i et skifte, og så vises tilbudsknapperne ikke. Her
  // er han en almindelig rytter på et andet hold.
  await page.route("**/rest/v1/riders?*", (route: Route) => {
    const request = route.request();
    const url = request.url();
    if (request.method() !== "GET" || !url.includes("id=eq.rider-2") || !url.includes("pcm_id")) return route.fallback();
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

  await expectBlocked(input, send, writes);
  await shot(input, "nyt-bytte", testInfo);
  if (BEFORE) return;

  await input.fill("");
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ method: "POST", body: { requested_rider_id: "rider-2", cash_adjustment: 0 } });
  writes.length = 0;

  const toggle = page.getByRole("button", { name: /Foreslå byttehandel/ });
  await toggle.click();
  await select.selectOption({ index: 1 });
  await expectBlocked(input, send, writes);
  await expectSends(input, send, writes, 120000, { requested_rider_id: "rider-2", cash_adjustment: 120000 });

  // Luk og åbn panelet efter et ugyldigt beløb: Send må ikke stå spærret.
  await toggle.click();
  await select.selectOption({ index: 1 });
  await expectBlocked(input, send, writes);
  await toggle.click();
  await expect(input).toHaveCount(0);
  await toggle.click();
  await expect(input).toHaveValue("0");
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body).toMatchObject({ cash_adjustment: 0 });
});

test("masseprisretning: for stort beløb viser grænsen, og Anvend er spærret", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Afkrydsning i rækken findes kun på computer; feltet er det samme.");
  const writes = await installMarketMocks(page);
  const own = {
    id: "listing-9409-own", rider: { ...rider("rider-9409-g", "Viggo", "Lindberg"), team: { id: TEST_TEAM.id, name: TEST_TEAM.name } },
    asking_price: 700000, seller: { id: TEST_TEAM.id, name: TEST_TEAM.name }, created_at: "2026-12-10T08:00:00.000Z",
  };
  await page.route("**/api/transfers", (route: Route) => (route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, [own])));
  await page.route("**/api/transfers/bulk-price", (route: Route) => {
    writes.push({ path: "bulk-price", body: route.request().postDataJSON() });
    return json(route, { updated: [], failed: [] });
  });
  await login(page);
  await page.goto("/transfers?tab=market");
  await page.getByTestId(`bulk-select-${own.id}`).check();

  const editor = page.getByTestId("bulk-price-editor");
  const value = editor.getByTestId("bulk-price-value");
  const apply = editor.getByTestId("bulk-price-apply");
  for (const mode of ["Sæt pris", "Beløb CZ$"]) {
    await editor.getByRole("button", { name: mode, exact: true }).click();
    await value.fill(TOO_LARGE);
    await expect(editor.getByTestId("bulk-price-error")).toHaveText(TOO_LARGE_TEXT);
    await expect(apply).toBeDisabled();
  }
  // Bogstaver giver stadig den almindelige formatfejl, ikke grænsen.
  await value.fill("abc");
  await expect(editor.getByTestId("bulk-price-error")).not.toHaveText(TOO_LARGE_TEXT);
  expect(writes).toHaveLength(0);
});

test("bud og autobud ved startpris 0: ugyldig tekst spærrer knappen, så felt og sendt beløb aldrig er uenige", async ({ page }) => {
  const bids: Write[] = [];
  // En auktion uden bud og med startpris 0. Serveren afviser et bud på 0, så
  // feltet starter på det mindste gyldige bud (#9414).
  await page.route("**/rest/v1/auctions?*", (route: Route) => {
    const request = route.request();
    const url = request.url();
    if (request.method() !== "GET" || !url.includes("rider_id=eq.rider-2")) return route.fallback();
    return json(route, { ...restObject(parseTable(url), url), current_price: 0, starting_price: 0, current_bidder_id: null, current_bidder: null });
  });
  await page.route("**/api/auctions/*/*", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    bids.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    return json(route, { success: true });
  });
  await login(page);
  await page.goto("/riders/rider-2");

  const bidInput = page.getByRole("textbox", { name: "Dit bud i CZ$" });
  const bidButton = page.getByRole("button", { name: "Afgiv bud" });
  await expect(bidInput).toHaveValue("1");
  // Et tømt felt viser 0. WebKit tømmer feltet, før den skriver, så vent på 0'et,
  // ellers kan det lande oven i den nye tekst.
  await bidInput.fill("");
  await expect(bidInput).toHaveValue("0");
  await bidInput.fill(TOO_LARGE);
  await expect(bidInput).toHaveValue(TOO_LARGE);
  await expect(bidButton).toHaveAttribute("aria-disabled", "true");
  // Beskeden står præcis ét sted (under feltet), ikke også i en note ved knappen,
  // og knappens beskrivelse peger på den.
  await expect(page.getByText(TOO_LARGE_TEXT)).toHaveCount(1);
  await expect(page.getByText("Angiv et helt tal")).toHaveCount(0);
  await expectBlockedWithDescription(bidButton, TOO_LARGE_TEXT);
  await bidButton.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: /autobud/i }).first().click();
  const proxyInput = page.getByRole("textbox", { name: /autobud/i });
  const proxySave = page.getByRole("button", { name: /Gem autobud/i });
  await expect(proxyInput).toHaveValue("1");
  await proxyInput.fill("");
  await expect(proxyInput).toHaveValue("0");
  await proxyInput.fill(TOO_LARGE);
  await expect(proxyInput).toHaveValue(TOO_LARGE);
  // Én besked pr. felt (bud og autobud), ingen noter.
  await expect(page.getByText(TOO_LARGE_TEXT)).toHaveCount(2);
  await expectBlockedWithDescription(proxySave, TOO_LARGE_TEXT);
  await proxySave.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(bids).toHaveLength(0);

  // Et gyldigt bud åbner bekræftelsen med netop det tal.
  await bidInput.fill("25000");
  await expect(bidButton).not.toHaveAttribute("aria-disabled", "true");
  await bidButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(/25\.000/);
  // Helt til det sendte kald: det viste tal er præcis det, der sendes.
  await dialog.getByRole("button").last().click();
  await expect.poll(() => bids.length).toBe(1);
  expect(bids[0].path).toMatch(/\/api\/auctions\/[^/]+\/bid$/);
  expect(bids[0].body).toMatchObject({ amount: 25000 });
});

test("budarket på telefon: beskeden står kun under feltet, og ingen hængende spærring efter autobud-bekræftelsen", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chromium", "Budarket er telefonens vej til buddet.");
  const bids: Write[] = [];
  await page.route("**/api/auctions/*/*", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    bids.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    return json(route, { success: true });
  });
  await login(page);
  await page.goto("/auctions");
  await page.getByTestId("auction-more-auction-1").locator("visible=true").first().click();

  const sheet = page.getByTestId("auction-sheet");
  const bidInput = sheet.getByTestId("auction-sheet-bid-input");
  const bidButton = sheet.getByTestId("auction-sheet-bid");
  const note = sheet.getByRole("status");

  // 1) For stort beløb: grænsen står ét sted (under feltet), der er ingen note
  //    ved knappen, og knappens beskrivelse peger på feltets besked.
  await bidInput.fill(TOO_LARGE);
  await expect(bidInput).toHaveValue(TOO_LARGE);
  await expect(sheet.getByText(TOO_LARGE_TEXT)).toHaveCount(1);
  await expect(note).toHaveCount(0);
  await expect(sheet.getByText("Angiv et helt tal")).toHaveCount(0);
  await expectBlockedWithDescription(bidButton, TOO_LARGE_TEXT);
  // Spærret knap er nedtonet, som Send-knapperne.
  await expect(bidButton).toHaveCSS("opacity", "0.5");

  // 2) Åbn autobud-bekræftelsen med et gyldigt loft, og annullér. Arket tegnes
  //    forfra, og budfeltet viser igen et gyldigt tal. Spærringen skal da have
  //    den rigtige grund (under minimum), ikke den gamle om ugyldig tekst.
  const proxy = sheet.getByTestId("auction-sheet-proxy");
  await proxy.getByRole("button").first().click();
  const proxySave = proxy.getByRole("button", { name: "Gem autobud-loft" });
  // Feltet får først sit forslag (mindste bud) i en effekt efter åbningen. Vent
  // på det, ellers kan forslaget overskrive det, testen skriver.
  await expect(proxy.getByRole("textbox")).toHaveValue("50000");
  await proxy.getByRole("textbox").fill("60000");
  // Siger hvorfor, hvis knappen mod forventning er spærret (i stedet for et klik, der løber tør for tid).
  await expect(proxy.getByRole("status")).toHaveCount(0);
  await expect(proxySave).not.toHaveAttribute("aria-disabled", "true");
  await proxySave.click();
  const dialog = page.getByRole("dialog").filter({ hasText: /60\.000/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button").first().click();
  await expect(bidInput).toBeVisible();
  await expect(bidInput).not.toHaveValue(TOO_LARGE);
  await expect(sheet.getByText(TOO_LARGE_TEXT)).toHaveCount(0);
  await expect(sheet.getByText("Angiv et helt tal")).toHaveCount(0);
  // En anden årsag (for lavt bud) beholder sin note, og knappen peger på den.
  await expect(note.filter({ hasText: /Hæv dit bud til mindst/ })).toHaveCount(1);
  await expectBlockedWithDescription(bidButton, /Hæv dit bud til mindst 50\.000 CZ\$/);
  await expect(bidButton).toHaveCSS("opacity", "0.5");
  expect(bids).toHaveLength(0);

  // 3) Et gyldigt bud sender præcis det viste tal.
  await bidInput.fill("60000");
  await expect(bidButton).not.toHaveAttribute("aria-disabled", "true");
  await expect(bidButton).toHaveCSS("opacity", "1");
  await bidButton.click();
  const bidDialog = page.getByRole("dialog").filter({ hasText: /60\.000/ });
  await bidDialog.getByRole("button").last().click();
  await expect.poll(() => bids.length).toBe(1);
  expect(bids[0].path).toBe("/api/auctions/auction-1/bid");
  expect(bids[0].body).toMatchObject({ amount: 60000 });
});

test("tabelrækken på auktionssiden: beskeden står ét sted, og Byd peger på den", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Byd-feltet i rækken findes kun på bred skærm.");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await login(page);
  await page.goto("/auctions");
  const bidInput = page.getByRole("textbox", { name: "Dit bud i CZ$" }).locator("visible=true").first();
  const row = bidInput.locator("xpath=ancestor::tr[1]");
  const bidButton = row.getByRole("button", { name: "Byd", exact: true }).locator("visible=true");

  await bidInput.fill(TOO_LARGE);
  await expect(page.getByText(TOO_LARGE_TEXT)).toHaveCount(1);
  await expect(row.getByRole("status")).toHaveCount(0);
  await expectBlockedWithDescription(bidButton, TOO_LARGE_TEXT);
  await expect(bidButton).toHaveCSS("opacity", "0.5");

  // For lavt bud: noten står der stadig.
  await bidInput.fill("10");
  await expect(row.getByRole("status").filter({ hasText: /Hæv dit bud til mindst/ })).toHaveCount(1);
  await expectBlockedWithDescription(bidButton, /Hæv dit bud til mindst 50\.000 CZ\$/);
});

test("markedet: tilbudsform og ret listepris viser kun én besked ved et ugyldigt beløb", async ({ page }) => {
  await installMarketMocks(page);
  const mine = {
    id: "listing-9409-mine", rider: { ...rider("rider-9409-g", "Viggo", "Lindberg"), team: { id: TEST_TEAM.id, name: TEST_TEAM.name } },
    asking_price: 700000, seller: { id: TEST_TEAM.id, name: TEST_TEAM.name }, created_at: "2026-12-10T08:00:00.000Z",
  };
  const theirs = {
    id: "listing-9409-theirs", rider: { ...rider("rider-9409-h", "Oskar", "Vinther"), team: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name } },
    asking_price: 600000, seller: { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name }, created_at: "2026-12-10T08:00:00.000Z",
  };
  await page.route("**/api/transfers", (route: Route) => (route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, [mine, theirs])));
  await login(page);
  await page.goto("/transfers?tab=market");
  const sheet = page.getByTestId("market-listing-sheet");
  const open = (id: string) => page.getByTestId(`market-more-${id}`).or(page.getByTestId(`market-action-${id}`)).locator("visible=true").first().click();

  // Tilbud på en andens rytter.
  await open(theirs.id);
  const offerInput = sheet.getByTestId("market-offer-amount");
  const offerSend = sheet.getByTestId("market-offer-send");
  await offerInput.fill(TOO_LARGE);
  await expect(sheet.getByText(TOO_LARGE_TEXT)).toHaveCount(1);
  await expect(sheet.getByText("Angiv et tilbud over 0 CZ$")).toHaveCount(0);
  await expect(sheet.getByRole("status")).toHaveCount(0);
  await expectBlockedWithDescription(offerSend, TOO_LARGE_TEXT);
  // Spærret knap er nedtonet, som i auktionsbuddet.
  await expect(offerSend).toHaveCSS("opacity", "0.5");
  // En anden årsag (0 CZ$) beholder sin note.
  await offerInput.fill("0");
  await expect(sheet.getByText(TOO_LARGE_TEXT)).toHaveCount(0);
  await expectBlockedWithDescription(offerSend, /Angiv et tilbud over 0 CZ\$/);
  await offerInput.fill("650000");
  await expect(offerSend).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  // Ret prisen på egen rytter.
  await page.goto("/transfers?tab=market");
  await open(mine.id);
  await sheet.getByRole("button", { name: "Redigér pris" }).click();
  const priceInput = sheet.getByTestId("transfer-edit-price-input");
  const save = sheet.getByRole("button", { name: "Gem", exact: true });
  await priceInput.fill(TOO_LARGE);
  await expect(sheet.getByText(TOO_LARGE_TEXT)).toHaveCount(1);
  await expect(sheet.getByText("Angiv et helt tal over 0 CZ$")).toHaveCount(0);
  await expectBlockedWithDescription(save, TOO_LARGE_TEXT);
  await expect(save).toHaveCSS("opacity", "0.5");
  await priceInput.fill("0");
  await expectBlockedWithDescription(save, /Angiv et helt tal over 0 CZ\$/);
});
