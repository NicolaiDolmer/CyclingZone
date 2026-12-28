// #8931: fanen "Deltag" på U23 team- og Junior team-siden (ejerens valg 23/12, forslag 2).
import { test, expect } from "./e2e-base.js";
import type { Page, Route } from "@playwright/test";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { installOptOutMocks } from "./5944-mocks.ts";
import { previewSeatAnswer, previewSeatSquads, previewYouthSeat, type SeatState } from "../../src/preview/youthSeatMock.ts";
import type { YouthSquad } from "../../src/lib/youthSquadPages.ts";

interface SeatMock {
  state: SeatState | null; calls: string[]; fail?: number;
  /** GET svarer først, når denne er færdig. */
  hold?: Promise<void>;
  /** Skrivningen lykkes på serveren, men svaret når aldrig frem. */
  lost?: SeatState;
}

async function openSquad(page: Page, squad: YouthSquad, mock: SeatMock) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await installOptOutMocks(page, { available: true, trainOnly: false, puts: [] });
  // Serveren siger det samme om kontakten som svaret om pladsen.
  await page.route("**/api/feature-flags", (route: Route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, { flags: { youth_squad_pages: true, youth_join: mock.state !== null } }));
  await page.route("**/api/youth-seat**", async (route: Route) => {
    const request = route.request();
    const method = request.method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (method === "GET" && mock.hold) await mock.hold;
    if (method === "GET") return json(route, mock.state ? { available: true, ...previewYouthSeat(squad, mock.state) } : { available: false });
    mock.calls.push(`${method} ${new URL(request.url()).pathname}`);
    if (mock.lost) { mock.state = mock.lost; return route.abort("timedout"); }
    if (mock.fail) return json(route, { error: "youth_seat" }, mock.fail);
    const answer = previewSeatAnswer(squad, method, mock.state);
    return json(route, answer);
  });
  const { state } = mock;
  if (state) await page.route("**/api/youth-squads", (route: Route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, previewSeatSquads(state)));
  await login(page);
  await page.goto(`/squads/${squad}`);
  await expect(page.getByTestId(`squad-page-${squad}`)).toBeVisible();
}

const tabs = (page: Page) => page.getByRole("tablist").getByRole("tab");
const races = (page: Page) => page.locator('[data-testid^="youth-race-opt-out-"]');

test("#8931 slukket: ingen fane, truppen er åben, og løbsvalget er der", async ({ page }) => {
  await openSquad(page, "junior", { state: null, calls: [] });
  await expect(tabs(page).first()).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("youth-join")).toHaveCount(0);
  await expect(tabs(page)).toHaveCount(6);
  await expect(races(page).filter({ visible: true })).toHaveCount(1);
});

test("#8931 et langsomt svar om pladsen: siden kommer alligevel, og fanen kommer til uden at skifte indholdet", async ({ page }) => {
  let release = () => {};
  const mock: SeatMock = { state: "ready", calls: [], hold: new Promise<void>((done) => { release = done; }) };
  await openSquad(page, "junior", mock);
  await expect(page.getByRole("link", { name: "Oskar Lind" })).toBeVisible();
  await expect(races(page)).toHaveCount(0);
  release();
  await expect(tabs(page)).toHaveCount(7);
  await expect(page.getByRole("link", { name: "Oskar Lind" })).toBeVisible();
  await expect(page.getByTestId("youth-join")).toHaveCount(0);
  await page.getByRole("link", { name: "Oskar Lind" }).click();
  await expect(page).toHaveURL(/\/riders\//);
  await page.goBack();
  await expect(page.getByRole("link", { name: "Oskar Lind" }), "tilbage lander, hvor manageren var").toBeVisible();
  await expect(tabs(page)).toHaveCount(7);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await tabs(page).first().click();
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "ready");
});

test("#8931 svaret går tabt, men holdet er med: siden siger ikke, at det gik galt", async ({ page }) => {
  await openSquad(page, "junior", { state: "ready", calls: [], lost: "in" });
  const join = page.getByTestId("youth-join");
  await join.getByRole("button", { name: /Join races|Deltag i løb/ }).click();
  await expect(join).toHaveAttribute("data-state", "in");
  await expect(join.getByRole("alert")).toHaveCount(0);
});

for (const squad of ["junior", "u23"] as const) {
  test(`#8931 ${squad}: klar, deltag og udtag ryttere`, async ({ page }) => {
    const mock: SeatMock = { state: "ready", calls: [] };
    await openSquad(page, squad, mock);
    const join = page.getByTestId("youth-join");
    await expect(tabs(page).first()).toHaveAttribute("aria-selected", "true");
    await expect(join).toHaveAttribute("data-state", "ready");
    await expect(races(page).filter({ visible: true }), "løbsvalget er der som i dag").toHaveCount(1);

    const button = join.getByRole("button", { name: /Join races|Deltag i løb/ });
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual((page.viewportSize()?.width ?? 0) <= 640 ? 44 : 28);
    await button.click();
    await expect(join).toHaveAttribute("data-state", "in");
    expect(mock.calls).toEqual([`POST /api/youth-seat/${squad}`]);
    await expect(join.getByRole("heading", { level: 2 }).first()).toBeFocused();
    await expect(join.getByRole("link", { name: /Pick riders|Udtag ryttere/ })).toHaveAttribute("href", /^\/races\/youth-race-[ju]1\?tab=team$/);
    await expect(races(page).filter({ visible: true })).toHaveCount(1);
  });
}

test("#8931 mangler ryttere: tilmeld dig nu, og se vejene til flere, også mens du venter", async ({ page }) => {
  const mock: SeatMock = { state: "training-short", calls: [] };
  await openSquad(page, "junior", mock);
  const join = page.getByTestId("youth-join");
  await expect(join.getByRole("heading", { level: 2 }).first()).toHaveText(/You need 2 more riders|Du mangler 2 ryttere/);
  await expect(join.getByRole("button")).toHaveCount(1);
  await expect(join.locator('a[href="/squads/u23"]')).toBeVisible();
  await expect(join.locator('a[href="/academy"]')).toBeVisible();
  await expect(join.locator('a[href="/auctions"]')).toBeVisible();
  await expect(join.locator('a[href="/team"]')).toHaveCount(0);
  await join.getByRole("button", { name: /Join races|Deltag i løb/ }).click();
  await expect(join).toHaveAttribute("data-state", "waiting");
  expect(mock.calls).toEqual(["POST /api/youth-seat/junior"]);
  await expect(join.getByRole("heading", { level: 2 }).first()).toHaveText(/signed up, but need 2 more riders|tilmeldt, men mangler 2 ryttere/);
  await expect(join.locator('a[href="/auctions"]')).toBeVisible();
});

test("#8931 alt fyldt: tilmeld dig, se din plads i køen, og fortryd", async ({ page }) => {
  await openSquad(page, "junior", { state: "full", calls: [] });
  const join = page.getByTestId("youth-join");
  await expect(join).toHaveAttribute("data-state", "full");
  await join.getByRole("button", { name: /Join races|Deltag i løb/ }).click();
  await expect(join).toHaveAttribute("data-state", "waiting");
  await expect(join).toContainText(/2 teams are ahead of you|2 hold er foran dig/);
  await join.getByRole("button", { name: /Cancel sign-up|Fortryd tilmelding/ }).click();
  await expect(join).toHaveAttribute("data-state", "full");
});

test("#8931 en ny rytter i truppen tæller med, når manageren kommer tilbage til siden", async ({ page }) => {
  const mock: SeatMock = { state: "training-short", calls: [] };
  await openSquad(page, "junior", mock);
  const join = page.getByTestId("youth-join");
  await join.locator('a[href="/academy"]').click();
  await expect(join).toHaveCount(0);
  mock.state = "ready";
  await page.goBack();
  await expect(join).toHaveAttribute("data-state", "ready");
});

test("#8931 venter: tilmeldingen kan fortrydes, og man kan melde sig igen", async ({ page }) => {
  const mock: SeatMock = { state: "waiting", calls: [] };
  await openSquad(page, "junior", mock);
  const join = page.getByTestId("youth-join");
  await expect(join).toContainText("Giro della Penisola");
  await join.getByRole("button", { name: /Cancel sign-up|Fortryd tilmelding/ }).click();
  await expect(join).toHaveAttribute("data-state", "withdrawn");
  expect(mock.calls).toEqual(["DELETE /api/youth-seat/junior"]);
  await expect(join.getByRole("button", { name: /Join races|Deltag i løb/ })).toBeVisible();
});

test("#8931 fejl ved tryk: siden siger det, og knappen er der stadig", async ({ page }) => {
  await openSquad(page, "junior", { state: "ready", calls: [], fail: 500 });
  const join = page.getByTestId("youth-join");
  const button = join.getByRole("button", { name: /Join races|Deltag i løb/ });
  await button.click();
  await expect(join.getByRole("alert")).toBeVisible();
  await expect(button).toBeEnabled();
  await expect(join).toHaveAttribute("data-state", "ready");
});

test("#8931 pladsen har ændret sig: siden viser det, der gælder nu", async ({ page }) => {
  const mock: SeatMock = { state: "ready", calls: [], fail: 409 };
  await openSquad(page, "junior", mock);
  const join = page.getByTestId("youth-join");
  await expect(join).toHaveAttribute("data-state", "ready");
  mock.state = "full";
  await join.getByRole("button", { name: /Join races|Deltag i løb/ }).click();
  await expect(join).toHaveAttribute("data-state", "full");
  await expect(join.getByRole("alert")).toHaveCount(0);
});

test("#8931 manageren kan skifte til Trup, og alt kan ses uden at rulle sidelæns", async ({ page }) => {
  await openSquad(page, "junior", { state: "training", calls: [] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await tabs(page).nth(1).click();
  await expect(page.getByTestId("youth-join")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Oskar Lind" })).toBeVisible();
});

test("#8931 tilbage fra en rytter lander på Trup, ikke på Deltag", async ({ page }) => {
  await openSquad(page, "junior", { state: "ready", calls: [] });
  await tabs(page).nth(1).click();
  await page.getByRole("link", { name: "Oskar Lind" }).click();
  await expect(page).toHaveURL(/\/riders\//);
  await page.goBack();
  await expect(page.getByRole("link", { name: "Oskar Lind" })).toBeVisible();
  await expect(page.getByTestId("youth-join")).toHaveCount(0);
});

test("#8931 Deltag er lukket, mens siden er åben: siden siger, at trykket ikke gik igennem", async ({ page }) => {
  const mock: SeatMock = { state: "ready", calls: [], fail: 409 };
  await openSquad(page, "junior", mock);
  const join = page.getByTestId("youth-join");
  await expect(join).toHaveAttribute("data-state", "ready");
  mock.state = null;
  await join.getByRole("button", { name: /Join races|Deltag i løb/ }).click();
  await expect(join).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveText(/Couldn't sign you up|Du blev ikke tilmeldt/);
});

test("#8931 Kalender uden en gruppe fører til Deltag", async ({ page }) => {
  await openSquad(page, "junior", { state: "ready", calls: [] });
  await tabs(page).nth(2).click();
  await page.getByTestId("youth-races-no-pool").getByRole("button", { name: /^(Join|Deltag)$/ }).click();
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "ready");
});

test("#9955 Kalender: et hold, der mangler ryttere, kan se hvor mange, og knappen fører til Deltag", async ({ page }) => {
  await openSquad(page, "junior", { state: "short", calls: [] });
  await tabs(page).nth(2).click();
  const empty = page.getByTestId("youth-races-no-pool");
  await expect(empty).toContainText(/You need 2 more riders|Du mangler 2 ryttere/);
  await expect(empty).toContainText(/Du har 4, fordi 1 er på vej til et andet hold\.|You have 4, because 1 is leaving for another team\./);
  await empty.getByRole("button", { name: /^(Join|Deltag)$/ }).click();
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "short");
});

test("#9955 Stilling før sæsonens første løb: manglen vises også dér, og knappen fører til Deltag", async ({ page }) => {
  await openSquad(page, "junior", { state: "short", calls: [] });
  await page.route("**/api/rankings/youth/standings**", (route: Route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, { data: [] }));
  await tabs(page).filter({ hasText: /^(Standings|Stilling)$/ }).click();
  await expect(page.getByText(/You need 2 more riders|Du mangler 2 ryttere/)).toBeVisible();
  await page.getByRole("link", { name: /^(Join|Deltag)$/ }).click();
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "short");
});

test("#9955 Stilling, når andre hold har kørt løb: titlen siger, hvor mange holdet mangler", async ({ page }) => {
  await openSquad(page, "junior", { state: "short", calls: [] });
  const row = { season_id: "s", squad: "junior", league_division_id: 911, team_id: "another-team", rank_in_pool: 1, total_points: 30, wins: 1, podiums: 1, races: 1 };
  await page.route("**/api/rankings/youth/standings**", (route: Route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, { data: [row] }));
  await tabs(page).filter({ hasText: /^(Standings|Stilling)$/ }).click();
  await expect(page.getByText(/^(You need 2 more riders|Du mangler 2 ryttere)$/)).toBeVisible();
  await expect(page.getByRole("link", { name: /^(All groups|Alle grupper)$/ })).toBeVisible();
});

test("#9955 siden Ungdomsløb siger det samme og fører til Deltag, og et hold, der ikke mangler nogen, ser intet nyt", async ({ page }) => {
  const mock: SeatMock = { state: "short", calls: [] };
  await openSquad(page, "junior", mock);
  await page.goto("/youth-races?squad=junior");
  await expect(page.getByTestId("youth-races-junior")).toContainText(/Du har 4, fordi 1 er på vej til et andet hold\.|You have 4, because 1 is leaving for another team\./);
  await tabs(page).nth(1).click();
  const empty = page.getByTestId("youth-races-no-pool");
  await expect(empty).toContainText(/You need 2 more riders|Du mangler 2 ryttere/);
  await empty.getByRole("link", { name: /^(Join|Deltag)$/ }).click();
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "short");
  mock.state = "ready";
  await page.goto("/youth-races?squad=junior");
  await expect(page.getByTestId("youth-races-junior")).toBeVisible();
  await tabs(page).nth(1).click();
  await expect(page.getByTestId("youth-races-no-pool")).toContainText(/No youth group for your team yet|Dit hold har ingen ungdomsgruppe endnu/);
  await tabs(page).first().click();
  await expect(page.getByTestId("youth-races-junior")).not.toContainText(/Du har \d+[.,]|You have \d+[.,]/);
});

test("#8931 telefon: løbene kan rammes med en finger", async ({ page }) => {
  await openSquad(page, "junior", { state: "ready", calls: [] });
  const race = page.getByTestId("youth-join").getByRole("link", { name: "De Vlaamse Ronde" });
  const least = (page.viewportSize()?.width ?? 0) <= 640 ? 44 : 16;
  expect((await race.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(least);
});

test("#8931 fanerne virker stadig, når Deltag er forsvundet", async ({ page }) => {
  const mock: SeatMock = { state: "ready", calls: [] };
  await openSquad(page, "junior", mock);
  await tabs(page).nth(2).click();
  await expect(page).toHaveURL(/tab=calendar/);
  mock.state = null;
  await page.reload();
  await expect(tabs(page)).toHaveCount(6);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await tabs(page).first().click();
  await expect(tabs(page).first()).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name: "Oskar Lind" })).toBeVisible();
});

test("#8931 køen giver pladsen, mens siden er åben: løbsvalget følger med", async ({ page }) => {
  const mock: SeatMock = { state: "waiting", calls: [] };
  await page.clock.setFixedTime(new Date("2026-12-29T12:00:00Z"));
  await openSquad(page, "junior", mock);
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "waiting");
  let reads = 0;
  page.on("request", (r) => { if (r.method() === "GET" && r.url().includes("/api/youth-race-opt-out")) reads += 1; });
  mock.state = "in";
  // Pladsen er frisk i 30 sekunder; derefter hentes den igen, når manageren vender tilbage til siden.
  await page.clock.setFixedTime(new Date("2026-12-29T12:01:00Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByTestId("youth-join")).toHaveAttribute("data-state", "in");
  await expect.poll(() => reads).toBeGreaterThan(0);
});
