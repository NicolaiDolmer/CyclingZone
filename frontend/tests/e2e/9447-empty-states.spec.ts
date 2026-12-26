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

interface MockAuction { id: string; current_price: number; calculated_end: string; rider: { id: string; lastname: string; team_id: string | null } }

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
  /** Statuskode for hentningen af auktionerne; 200, når intet er sat. */
  status?: () => number;
  /** Rytterne på ønskelisten på serveren. */
  following?: () => string[];
}

type Send = (type: "INSERT" | "UPDATE", record: Record<string, unknown>) => void;

/** Auktionernes live-kanal. Kaldes før `openWatchlist`, og `connect` når siden er åben. */
async function mockLive(page: Page) {
  let send: Send | undefined;
  await page.routeWebSocket(/realtime\/v1\/websocket/, (socket) => {
    socket.onMessage((message) => {
      if (typeof message !== "string") return;
      const [joinRef, ref, topic, event, payload] = JSON.parse(message);
      if (event === "phx_join") {
        const changes = (payload.config?.postgres_changes ?? []).map((change: Record<string, unknown>, i: number) => ({ ...change, id: i + 1 }));
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: { postgres_changes: changes } }]));
        if (topic === "realtime:auctions-live") send = (type, record) => {
          const change = changes.find((item: { table: string }) => item.table === "auctions");
          socket.send(JSON.stringify([joinRef, null, topic, "postgres_changes", { ids: [change.id], data: {
            schema: "public", table: "auctions", type, commit_timestamp: NOW.toISOString(), columns: [], old_record: {}, record,
          } }]));
        };
      } else if (event === "heartbeat" || event === "phx_leave") {
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
      }
    });
  });
  return async (): Promise<Send> => {
    // Kanalen åbner kun med et rigtigt formet token.
    await page.addInitScript((user) => {
      const token = `${btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${btoa(JSON.stringify({ exp: 1893456000, role: "authenticated" }))}.fixture-signature`;
      localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({ access_token: token, refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1893456000, user }));
    }, TEST_USER);
    send = undefined;
    await page.goto("/watchlist");
    await expect.poll(() => typeof send).toBe("function");
    return send!;
  };
}

async function openWatchlist(page: Page, { on, auctions, onWrite, status, following }: Setup) {
  const suggestionReads: string[] = [];
  await page.clock.install({ time: NOW });
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: { empty_states_9447: on } }));
  await page.route("**/rest/v1/rider_watchlist**", (route) => {
    const request = route.request();
    if (request.method() === "GET" || request.method() === "OPTIONS") return json(route, (following?.() ?? []).map((rider_id) => ({ rider_id })));
    const status = onWrite?.(request) ?? 201;
    return json(route, status >= 400 ? { message: "afvist i prøven" } : [], status);
  });
  await page.route("**/rest/v1/auctions**", (route) => {
    // Auktionssidens egen hentning er den, der har sælgeren med.
    const url = route.request().url();
    if (page.url().endsWith("/watchlist") && url.includes("seller")) suggestionReads.push(url);
    const code = status?.() ?? 200;
    return json(route, code >= 400 ? { message: "fejl i prøven" } : auctions(), code);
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
  await openWatchlist(page, {
    on: true,
    auctions: () => [
      auction("a", "Alfa", 3 * HOUR, TEST_TEAM.id), auction("b", "Bravo", 4 * HOUR), auction("c", "Charlie", 5 * HOUR, "team-other"),
    ],
  });
  await expect(rowOf(page, "Bravo")).toBeVisible();
  await expect(rowOf(page, "Charlie")).toBeVisible();
  await expect(rowOf(page, "Alfa")).toHaveCount(0);
});

test("tændt: et nyt bud og en forlænget auktion ses med det samme, uden genindlæsning", async ({ page }) => {
  const connect = await mockLive(page);
  const row = auction("a", "Alfa", 2 * MINUTE);
  await openWatchlist(page, { on: true, auctions: () => [row, auction("b", "Bravo", 5 * HOUR)] });
  const send = await connect();
  await expect(rowOf(page, "Alfa")).toContainText("Ingen bud endnu");
  await expect(rowOf(page, "Alfa")).toContainText("120.000");

  const end = new Date(NOW.getTime() + 3 * HOUR).toISOString();
  send("UPDATE", { id: "a", rider_id: "rider-a", status: "extended", current_price: 135000, current_bidder_id: "team-other", calculated_end: end });
  await expect(rowOf(page, "Alfa")).toContainText("135.000");
  await expect(rowOf(page, "Alfa")).not.toContainText("Ingen bud endnu");
  await expect(rowOf(page, "Alfa")).not.toContainText("120.000");

  // En afsluttet auktion forsvinder med det samme.
  send("UPDATE", { id: "b", status: "completed" });
  await expect(rowOf(page, "Bravo")).toHaveCount(0);

  // Den gamle sluttid passerer; rytteren er her stadig med den nye tid.
  Object.assign(row, { current_price: 135000, current_bidder_id: "team-other", calculated_end: end, status: "extended" });
  await page.clock.runFor(2 * MINUTE + SECOND);
  await expect(rowOf(page, "Alfa")).toContainText("2t");
});

test("tændt: er der ingen auktioner, dukker en ny op af sig selv", async ({ page }) => {
  const connect = await mockLive(page);
  let served: MockAuction[] = [];
  await openWatchlist(page, { on: true, auctions: () => served });
  const send = await connect();
  await expect(page.locator("[data-empty-line]")).toBeVisible();
  await expect(suggestions(page)).toHaveCount(0);

  served = [auction("a", "Alfa", 3 * HOUR)];
  send("INSERT", { id: "a", rider_id: "rider-a", status: "active", current_price: 120000, calculated_end: served[0].calculated_end });
  await page.clock.runFor(SECOND);
  await expect(rowOf(page, "Alfa")).toBeVisible();
});

test("tændt: uden live-kanal hentes listen igen, når spilleren vender tilbage til fanen", async ({ page }) => {
  let served: MockAuction[] = [];
  await openWatchlist(page, { on: true, auctions: () => served });
  await expect(page.locator("[data-empty-line]")).toBeVisible();
  served = [auction("a", "Alfa", 3 * HOUR)];
  await page.clock.runFor(MINUTE);
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
  await expect(rowOf(page, "Alfa")).toBeVisible();
});

test("tændt: fejler en hentning undervejs, bliver listen stående, og der prøves igen", async ({ page }) => {
  let served = [auction("a", "Alfa", 2 * MINUTE), auction("b", "Bravo", 5 * HOUR)];
  let code = 200;
  await openWatchlist(page, { on: true, auctions: () => served, status: () => code });
  await expect(rowOf(page, "Alfa")).toBeVisible();

  code = 500;
  served = [auction("b", "Bravo", 5 * HOUR), auction("c", "Charlie", 6 * HOUR)];
  await page.clock.runFor(2 * MINUTE + SECOND);
  await expect(rowOf(page, "Alfa")).toHaveCount(0);
  await expect(rowOf(page, "Bravo")).toBeVisible();

  code = 200;
  await page.clock.runFor(31 * SECOND);
  await expect(rowOf(page, "Charlie")).toBeVisible();
});

test("tændt: fejler den første hentning, vises den rolige linje, og der prøves igen", async ({ page }) => {
  let code = 500;
  await openWatchlist(page, { on: true, auctions: () => [auction("a", "Alfa", 3 * HOUR)], status: () => code });
  await expect(page.locator("[data-empty-line]")).toBeVisible();
  await expect(suggestions(page)).toHaveCount(0);
  code = 200;
  await page.clock.runFor(31 * SECOND);
  await expect(rowOf(page, "Alfa")).toBeVisible();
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
  await openWatchlist(page, { on: true, auctions: () => served });
  await expect(rowOf(page, "Alfa")).toBeVisible();

  // Alfa slutter. Charlie er kommet til siden sidst.
  served = [auction("b", "Bravo", 5 * HOUR), auction("c", "Charlie", 6 * HOUR)];
  await page.clock.runFor(2 * MINUTE + SECOND);
  await expect(rowOf(page, "Charlie")).toBeVisible();
  await expect(rowOf(page, "Alfa")).toHaveCount(0);

  // Bravo når sin gamle sluttid, men er forlænget på serveren.
  served = [auction("b", "Bravo", 5 * HOUR + 10 * MINUTE), auction("c", "Charlie", 6 * HOUR)];
  await page.clock.fastForward(5 * HOUR);
  await expect(rowOf(page, "Bravo")).toBeVisible();
});

/** Skift side inde i appen, så dens cache lever videre (page.goto ville tømme den). */
const visit = (page: Page, path: string) => page.evaluate((to) => {
  history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}, path);

test("tændt: efter et sideskift vises et gammelt bud aldrig, heller ikke mens der hentes", async ({ page }) => {
  let price = 120000;
  await openWatchlist(page, { on: true, auctions: () => [{ ...auction("a", "Alfa", 3 * HOUR), current_price: price }] });
  await expect(rowOf(page, "Alfa")).toContainText("120.000");
  await visit(page, "/riders");
  await expect(suggestions(page)).toHaveCount(0);

  // Buddet falder, mens ingen kanal er åben, og svaret er langsomt.
  price = 135000;
  let release = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/rest/v1/auctions**", async (route) => { await hold; await route.fallback(); });
  await visit(page, "/watchlist");
  await expect(page.getByRole("main").locator(".cz-skeleton-static, .animate-pulse, [class*=skeleton]").first()).toBeVisible();
  await expect(page.getByRole("main").getByText("120.000")).toHaveCount(0);
  release();
  await expect(rowOf(page, "Alfa")).toContainText("135.000");
});

test("tændt: stjernen følger med til Auktioner, også når et bud falder imens", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "samme cache; på telefon er Auktioner ikke en tabel");
  const connect = await mockLive(page);
  const following: string[] = [];
  await openWatchlist(page, {
    on: true, auctions: () => [auction("a", "Alfa", 3 * HOUR)], following: () => (page.url().endsWith("/auctions") ? [] : following),
  });
  const send = await connect();
  await rowOf(page, "Alfa").getByRole("button", { name: "Tilføj til ønskeliste" }).click();
  await expect(page.locator("[data-empty-line]")).toContainText("Du følger 1 rytter.");
  send("UPDATE", { id: "a", status: "active", current_price: 135000, current_bidder_id: "team-other" });
  await expect(rowOf(page, "Alfa")).toContainText("135.000");
  await visit(page, "/auctions");
  const row = page.locator('[data-auction-row="a"]').filter({ visible: true }).first();
  await expect(row).toContainText("135.000");
  await expect(row.getByRole("button", { name: "Fjern fra ønskeliste" })).toBeVisible();
});

test("tændt: hverken visning, genforsøg eller stjerne henter holdet igen, så saldoen ikke blinker", async ({ page }) => {
  let teams = 0;
  let code = 200;
  await openWatchlist(page, { on: true, auctions: () => [auction("a", "Alfa", 3 * HOUR)], status: () => code });
  await expect(rowOf(page, "Alfa")).toBeVisible();
  await visit(page, "/riders");
  await expect(suggestions(page)).toHaveCount(0);
  await page.clock.runFor(2 * MINUTE);
  page.on("request", (request) => { if (/\/rest\/v1\/teams\?select=\*/.test(request.url())) teams += 1; });
  code = 500;
  await visit(page, "/watchlist");
  await page.clock.runFor(65 * SECOND);
  code = 200;
  await page.clock.runFor(31 * SECOND);
  await rowOf(page, "Alfa").getByRole("button", { name: "Tilføj til ønskeliste" }).click();
  await expect(page.locator("[data-empty-line]")).toContainText("Du følger 1 rytter.");
  expect(teams).toBe(0);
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
