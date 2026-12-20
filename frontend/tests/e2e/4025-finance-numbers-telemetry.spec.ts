import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { apiResponse } from "../../src/preview/mockHandlers.js";
import type { Page } from "@playwright/test";

// #4025: Økonomi viser den bogførte løn og det maksimale lån, og besøget måles
// uden beløb. Kører mod den byggede kode med samtykke til måling.

type EventRow = { event_name: string; event_data: Record<string, unknown> };

async function captureEvents(page: Page): Promise<EventRow[]> {
  const events: EventRow[] = [];
  await page.route("**/rest/v1/player_events**", (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    if (req.method() === "POST") events.push(...[JSON.parse(req.postData() || "[]")].flat());
    return json(route, [], req.method() === "POST" ? 201 : 200);
  });
  return events;
}

// Skifteren står kun, når siden viser én sæson ad gangen; viser den begge, er der intet at trykke på.
async function showThisSeason(page: Page) {
  await page.getByTestId("finance-ledger-card").waitFor();
  const button = page.getByRole("group", { name: /sæson/i }).getByRole("button", { name: "Denne sæson", exact: true });
  if (await button.isVisible()) await button.click();
}

const named = (events: EventRow[], name: string) => events.filter((e) => e.event_name === name).map((e) => e.event_data);

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.addInitScript(() => {
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1, necessary: true, analytics: true, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00.000Z",
    }));
  });
});

test("finance shows the booked wages and the real max loan, and counts one visit", async ({ page }) => {
  const events = await captureEvents(page);
  await login(page);
  await page.goto("/finance");
  await expect(page.getByText("Max lån lige nu: 873.786 CZ$")).toBeVisible();
  await expect(page.getByText(/Plads under loftet/)).toHaveCount(0);
  await expect(page.getByText(/Underskrevne kontrakter/)).toHaveCount(0);
  // #9479: den bogførte løn står under Denne sæson; hvilken sæson siden åbner på, vælger ejeren.
  await showThisSeason(page);
  await expect(page.getByText(/[-−]160\.000/).first()).toBeAttached();

  // Lånemaksimum står på begge faner. Vent på den valgte fane, så WebKit
  // ikke klikker tilbage, mens Overblik stadig er aktiv.
  const openedTabs = () => named(events, "finance_tab_opened").map((e) => e.tab);
  const loans = page.getByRole("tab", { name: "Lån", exact: true });
  await loans.click();
  await expect(loans).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/Max lån lige nu: 873\.786 CZ\$/)).toBeVisible();
  await expect.poll(openedTabs).toEqual(["loans"]);
  const overview = page.getByRole("tab", { name: "Overblik", exact: true });
  await overview.click();
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await expect.poll(openedTabs).toEqual(["loans", "overview"]);
  // #9479: antal sæsoner står under Flere sæsoner (okon2).
  await page.getByRole("button", { name: "Flere sæsoner", exact: true }).click();
  await page.getByRole("combobox").first().selectOption("3");

  await expect.poll(() => named(events, "finance_horizon_changed").length).toBe(1);
  expect(named(events, "finance_viewed")).toEqual([
    { device: expect.stringMatching(/^(phone|desktop)$/), tab: "overview", from: "direct" },
  ]);
  expect(named(events, "finance_forecast_viewed")).toHaveLength(1);
  expect(openedTabs()).toEqual(["loans", "overview"]);
  expect(named(events, "finance_horizon_changed")[0]).toMatchObject({ seasons: 3 });
  expect(JSON.stringify(events.filter((e) => e.event_name.startsWith("finance_")).map((e) => e.event_data))).not.toMatch(/\d{4,}/);
});

test("finance says so when no wages are booked", async ({ page }) => {
  await page.route("**/api/finance/season-switch-preview*", (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    const body = structuredClone(apiResponse("/api/finance/season-switch-preview")) as { s2: Record<string, unknown> };
    Object.assign(body.s2, { salary_booked: null, salary_is_booked: false });
    return json(route, body);
  });
  await login(page);
  await page.goto("/finance");
  await showThisSeason(page);
  await expect(page.getByText("Ingen løn bogført i denne sæson")).toBeVisible();
});

test("the sponsor payout in the inbox is recorded as the way in", async ({ page }) => {
  const events = await captureEvents(page);
  const row = {
    id: "n-sponsor", type: "sponsor_paid", title: "Sponsor payout", message: "Your sponsor paid.",
    is_read: true, created_at: "2026-05-13T00:00:00.000Z", related_id: null, metadata: null,
  };
  await page.route("**/rest/v1/notifications**", (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    return json(route, [row]);
  });
  await login(page);
  await page.goto("/notifications");
  await page.getByText("Your sponsor paid.").click();
  await expect(page).toHaveURL(/\/finance/);
  await expect.poll(() => named(events, "finance_viewed")).toEqual([
    { device: expect.stringMatching(/^(phone|desktop)$/), tab: "overview", from: "inbox", notification: "sponsor_paid" },
  ]);
});
