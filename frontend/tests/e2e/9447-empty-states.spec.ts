// #9447 · De tomme sider bag kontakten `empty_states_9447`.
//
// Slukket: den tomme ønskeliste er den stiplede boks fra før, og forslagene hentes ikke.
// Tændt: rytterne på auktion står under linjen. Prøverne dækker stjernens skrivning,
// typekolonnen på computer, uret (samme som på Auktioner) og genhentning, når en
// auktion slutter. Kun opdigtede ryttere.
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, TEST_TEAM, TEST_USER } from "./fixtures.js";
import type { Page, Request } from "@playwright/test";

const NOW = new Date("2026-12-16T12:00:00Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

interface MockAuction { id: string; calculated_end: string; rider: { id: string; lastname: string; team_id: string | null } }

function auction(id: string, lastname: string, msToEnd: number, teamId: string | null = null): MockAuction {
  return {
    id,
    rider_id: `rider-${id}`,
    current_price: 120000,
    min_increment: 5000,
    current_bidder_id: null,
    seller_team_id: null,
    calculated_end: new Date(NOW.getTime() + msToEnd).toISOString(),
    status: "active",
    is_guaranteed_sale: false,
    is_flash: false,
    is_youth: false,
    seller: null,
    current_bidder: null,
    rider: {
      id: `rider-${id}`, firstname: "Test", lastname, birthdate: "2000-04-12", nationality_code: "dk",
      primary_type: "climber", secondary_type: "gc", market_value: 100000, salary: 10000,
      prize_earnings_bonus: 0, is_u25: false, team_id: teamId,
    },
  } as MockAuction;
}

interface Setup {
  on: boolean;
  auctions: () => MockAuction[];
  onWrite?: (request: Request) => number;
}

async function openWatchlist(page: Page, { on, auctions, onWrite }: Setup) {
  const suggestionReads: string[] = [];
  await page.clock.install({ time: NOW });
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: { empty_states_9447: on } }));
  await page.route("**/rest/v1/rider_watchlist**", (route) => {
    const request = route.request();
    if (request.method() === "GET" || request.method() === "OPTIONS") return json(route, []);
    const status = onWrite?.(request) ?? 201;
    return json(route, status >= 400 ? { message: "afvist i prøven" } : [], status);
  });
  await page.route("**/rest/v1/auctions**", (route) => {
    const url = route.request().url();
    if (!url.includes("calculated_end=gt.")) return json(route, auctions());
    suggestionReads.push(url);
    // Som databasen: filteret på rytterens hold afgør, hvem der er med.
    const excluded = new URL(url).searchParams.get("rider.or")?.match(/^\(team_id\.is\.null,team_id\.neq\.(.+)\)$/)?.[1];
    return json(route, auctions().filter((a) => !excluded || a.rider.team_id !== excluded));
  });
  await login(page);
  await page.goto("/watchlist");
  return suggestionReads;
}

const suggestions = (page: Page) => page.getByRole("table", { name: "Auktioner", exact: true });
const rowOf = (page: Page, lastname: string) => suggestions(page).getByRole("row", { name: new RegExp(lastname) });

test("slukket: den stiplede boks fra før, og ingen forslag hentes", async ({ page }) => {
  const reads = await openWatchlist(page, { on: false, auctions: () => [auction("a", "Alfa", 3 * HOUR)] });
  const cta = page.getByRole("button", { name: "Gå til Ryttere" });
  await expect(cta).toBeVisible();
  await expect(page.getByRole("main").locator(".border-dashed").filter({ has: cta })).toHaveCount(1);
  await expect(page.locator("[data-empty-line], [data-empty-list]")).toHaveCount(0);
  expect(reads).toEqual([]);
});

test("tændt: stjernen skriver til ønskelisten, og et tryk mere fjerner igen", async ({ page }) => {
  const writes: { method: string; body: unknown; query: string }[] = [];
  await openWatchlist(page, {
    on: true,
    auctions: () => [auction("a", "Alfa", 3 * HOUR), auction("b", "Bravo", 5 * HOUR)],
    onWrite: (request) => {
      writes.push({ method: request.method(), body: request.postDataJSON(), query: new URL(request.url()).search });
      return 201;
    },
  });
  await expect(page.locator("[data-empty-line]")).toContainText("Du følger ingen");

  await rowOf(page, "Bravo").getByRole("button", { name: "Tilføj til ønskeliste" }).click();
  await expect(page.locator("[data-empty-line]")).toContainText("Du følger 1 rytter.");
  await expect(page.getByRole("button", { name: "Vis min ønskeliste" })).toBeEnabled();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ method: "POST", body: { user_id: TEST_USER.id, rider_id: "rider-b" } });

  await rowOf(page, "Bravo").getByRole("button", { name: "Fjern fra ønskeliste" }).click();
  await expect(page.locator("[data-empty-line]")).toContainText("Du følger ingen");
  expect(writes).toHaveLength(2);
  expect(writes[1].method).toBe("DELETE");
  expect(writes[1].query).toContain(`user_id=eq.${TEST_USER.id}`);
  expect(writes[1].query).toContain("rider_id=eq.rider-b");
});

test("tændt: afvises skrivningen, bliver stjernen tom, og spilleren får det at vide", async ({ page }) => {
  await openWatchlist(page, { on: true, auctions: () => [auction("a", "Alfa", 3 * HOUR)], onWrite: () => 403 });
  await rowOf(page, "Alfa").getByRole("button", { name: "Tilføj til ønskeliste" }).click();
  await expect(page.getByText("Kunne ikke opdatere din ønskeliste. Prøv igen.")).toBeVisible();
  await expect(rowOf(page, "Alfa").getByRole("button", { name: "Tilføj til ønskeliste" })).toBeVisible();
  await expect(page.locator("[data-empty-line]")).toContainText("Du følger ingen");
});

test("tændt: typen står i sin egen kolonne på computer og slet ikke på telefon", async ({ page, isMobile }) => {
  await openWatchlist(page, { on: true, auctions: () => [auction("a", "Alfa", 3 * HOUR)] });
  await expect(rowOf(page, "Alfa")).toBeVisible();
  const header = suggestions(page).getByRole("columnheader", { name: "Naturlig rolle" });
  if (isMobile) {
    await expect(header).toHaveCount(0);
    await expect(suggestions(page)).not.toContainText("Bjergrytter");
    return;
  }
  await expect(header).toBeVisible();
  const cells = rowOf(page, "Alfa").getByRole("cell");
  const index = await header.evaluate((th) => (th as HTMLTableCellElement).cellIndex);
  await expect(cells.nth(index)).toContainText("Bjergrytter");
  await expect(cells.filter({ has: page.getByRole("link") })).not.toContainText("Bjergrytter");
});

test("tændt: spillerens egne ryttere foreslås ikke, men frie og andres gør", async ({ page }) => {
  const reads = await openWatchlist(page, {
    on: true,
    auctions: () => [
      auction("a", "Alfa", 3 * HOUR, TEST_TEAM.id), auction("b", "Bravo", 4 * HOUR), auction("c", "Charlie", 5 * HOUR, "team-other"),
    ],
  });
  await expect(rowOf(page, "Bravo")).toBeVisible();
  await expect(rowOf(page, "Charlie")).toBeVisible();
  await expect(rowOf(page, "Alfa")).toHaveCount(0);
  // Hver hentning har filteret med, så egne ryttere heller ikke blinker frem.
  expect(reads.length).toBeGreaterThan(0);
  for (const url of reads) expect(new URL(url).searchParams.get("rider.or")).toContain(TEST_TEAM.id);
});

test("tændt: telefonen viser tid tilbage, og intet ruller vandret", async ({ page, isMobile }) => {
  test.skip(!isMobile, "computeren er dækket af prøven mod Auktioner");
  await openWatchlist(page, { on: true, auctions: () => [auction("a", "Van der Testenberghe", 25 * MINUTE + 5 * SECOND), auction("b", "Bravo", 50 * HOUR)] });
  await page.clock.setFixedTime(NOW);
  await page.goto("/watchlist");
  await expect(suggestions(page).getByRole("columnheader", { name: "Tid tilbage" })).toBeVisible();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(rowOf(page, "Van der Testenberghe")).toContainText("25m 5s");
    await expect(rowOf(page, "Bravo")).toContainText("2d 2t");
    const over = await page.locator("[data-empty-list]").evaluate((el) => {
      const box = el.closest(".overflow-hidden") ?? el;
      return Math.max(el.scrollWidth - el.clientWidth, box.scrollWidth - box.clientWidth, document.documentElement.scrollWidth - innerWidth);
    });
    expect(over, `${width} px`).toBeLessThanOrEqual(0);
  }
});

test("tændt: når en auktion slutter, hentes listen igen, og en forlænget auktion kommer tilbage", async ({ page }) => {
  let served = [auction("a", "Alfa", 2 * MINUTE), auction("b", "Bravo", 5 * HOUR)];
  const reads = await openWatchlist(page, { on: true, auctions: () => served });
  await expect(rowOf(page, "Alfa")).toBeVisible();
  const before = reads.length;

  // Alfa slutter. Charlie er kommet til siden sidst.
  served = [auction("b", "Bravo", 5 * HOUR), auction("c", "Charlie", 6 * HOUR)];
  await page.clock.runFor(2 * MINUTE + SECOND);
  await expect(rowOf(page, "Charlie")).toBeVisible();
  await expect(rowOf(page, "Alfa")).toHaveCount(0);
  expect(reads.length).toBe(before + 1);

  // Bravo når sin gamle sluttid, men er forlænget på serveren.
  served = [auction("b", "Bravo", 5 * HOUR + 10 * MINUTE), auction("c", "Charlie", 6 * HOUR)];
  await page.clock.fastForward(5 * HOUR);
  await expect.poll(() => reads.length).toBe(before + 2);
  await expect(rowOf(page, "Bravo")).toBeVisible();
});

test("tændt: tid tilbage er ordret den samme som på Auktioner", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "på telefon er Auktioner ikke en tabel; telefonens tid har sin egen prøve");
  const rows = [
    auction("a", "Alfa", 45 * SECOND), auction("b", "Bravo", 25 * MINUTE + 5 * SECOND), auction("c", "Charlie", 90 * MINUTE),
    auction("d", "Delta", 7 * HOUR), auction("e", "Echo", 50 * HOUR),
  ];
  // Uret står stille, så de to sider læses på præcis samme tidspunkt.
  const read = async (table: ReturnType<typeof suggestions>) => {
    const out: Record<string, { text: string; tone: string }> = {};
    for (const { rider } of rows) {
      const clock = table.getByRole("row", { name: new RegExp(rider.lastname) }).locator("span.font-data.whitespace-nowrap.tabular-nums.text-xs").first();
      out[rider.lastname] = { text: (await clock.textContent()) ?? "", tone: (await clock.getAttribute("class"))?.match(/text-cz-\S+/)?.[0] ?? "" };
    }
    return out;
  };
  await openWatchlist(page, { on: true, auctions: () => rows });
  await page.clock.setFixedTime(NOW);
  await page.goto("/watchlist");
  await expect(rowOf(page, "Alfa")).toBeVisible();
  const watchlist = await read(suggestions(page));
  await page.goto("/auctions");
  const auctionTable = page.getByRole("table").filter({ hasText: "Alfa" }).first();
  await expect(auctionTable).toBeVisible();
  expect(watchlist).toEqual(await read(auctionTable));
  expect(watchlist.Alfa).toEqual({ text: "45s", tone: "text-cz-danger" });
  expect(watchlist.Charlie.tone).toBe("text-cz-warning");
});
