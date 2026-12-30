// #9329 · Transfers (Marked) på tabelstandarden (TASTE P25, variant B) bag
// `table_transfers_9329`.
//
// Kontakten slukket: den hidtidige tabel, intet nyt netværkskald.
// Kontakten tændt på computer: den fælles StandardDataTable tegner tabellen
// (ejerens krav 17/12), nation har sin egen kolonne, og navnet står
// fast til venstre, rækkehandlingen til højre, og scrollbaren står nederst på
// skærmen. Kolonnearket skjuler kolonner gennem tabellens model og gemmer valget.
// Telefon: præcis samme DOM med kontakten tændt som slukket.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, stabilizePage, TEST_USER } from "./fixtures.js";
import { ABILITY_KEYS, buildListings } from "./9329-transfers-table.fixture.ts";
const ENGINE_CACHE_KEY = "cz-table-standard:transfers";

const LISTINGS = buildListings(40);
const LEGACY_KEY = "cz-market-visible-stats";
const PREF_KEY = "table_hidden_columns_transfers";
const ORDER_KEY = "table_column_order_transfers";
// Ejer 26/12: alle dagens kolonner vises fra start; Bedste rolle nu er ny.
const TOTAL = 13 + ABILITY_KEYS.length;
const SHOWN = TOTAL;
// Med alle kolonner ruller tabellen lidt ved 1440 px, mod 382 px i den gamle (målt 26/12).
const SCROLL = 100;
const AUTO_SCROLL = 200;
const LISTED_HIDDEN = { [PREF_KEY]: "seller,listed,std.2" };

interface Setup {
  flagOn: boolean;
  sharedOnly?: boolean;
  autoPrice?: boolean;
  /** Kontoens gemte valg (GET /api/me/ui-prefs). Udeladt = intet gemt. */
  storedPrefs?: Record<string, unknown>;
  /** Det gamle valg på enheden: de SYNLIGE evner (useStatsToggle). */
  legacyVisible?: string[];
}

async function setup(page: Page, { flagOn, sharedOnly, autoPrice, storedPrefs, legacyVisible }: Setup) {
  const prefCalls: { method: string; body: unknown }[] = [];
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.addInitScript(
    ({ user, legacyKey, legacy }) => {
      localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({
        access_token: "e2e-access-token", refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1893456000, user,
      }));
      if (legacy) localStorage.setItem(legacyKey, JSON.stringify(legacy));
    },
    { user: TEST_USER, legacyKey: LEGACY_KEY, legacy: legacyVisible ?? null },
  );
  const preflight = (route: Route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
  const listings = autoPrice ? LISTINGS.map(l => ({ ...l, auto_accept_price: 1750000 })) : LISTINGS;
  if (autoPrice) {
    await page.route("**/api/scouting/me", (route) => route.request().method() === "OPTIONS" ? preflight(route) : json(route, {
      teamId: "team-e2e", slots: { total: 1, remaining: 1, used: 0 },
    }));
    await page.route("**/api/scouting/estimates", (route) => route.request().method() === "OPTIONS" ? preflight(route) : json(route, {
      estimates: { "r9329-0": { level: 1, potentialView: { hidden: false, value: 78, certainty: "unsure" } } },
    }));
    await page.route("**/api/market/auto-accept-config", (route) => route.request().method() === "OPTIONS" ? preflight(route) : json(route, {
      weekday_open_hour: 8, weekday_close_hour: 24, weekend_open_hour: 8, weekend_close_hour: 24,
    }));
  }
  await page.route("**/api/transfers", (route) => (route.request().method() === "OPTIONS" ? preflight(route) : route.request().method() === "GET" ? json(route, listings) : route.fallback()));
  await page.route("**/api/transfers/swaps", (route) => (route.request().method() === "OPTIONS" ? preflight(route) : json(route, { sent: [], received: [] })));
  // Små labels er tændt for alle i drift; versaler er bredere og måler ikke det, spillerne ser.
  await page.addInitScript(() => localStorage.setItem("cz_sentence_case_8725", "1"));
  // Enheden husker kontakten, som ved ethvert besøg efter det første. Ellers står den gamle tabel med
  // vilje, hvis svaret kommer efter rækkerne, og på en travl maskine målte prøven så den forkerte.
  if (flagOn && !sharedOnly) await page.addInitScript(() => localStorage.setItem("cz-table-standard:transfers", "1"));
  const flags = sharedOnly ? { tanstack_table_9074: true } : { table_transfers_9329: flagOn, auto_accept_enabled: !!autoPrice, sentence_case_8725: true };
  await page.route("**/api/feature-flags", (route) => (route.request().method() === "OPTIONS" ? preflight(route) : json(route, { flags })));
  await page.route("**/api/me/ui-prefs", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return preflight(route);
    prefCalls.push({ method: request.method(), body: request.method() === "PUT" ? JSON.parse(request.postData() || "{}") : null });
    return json(route, request.method() === "PUT" ? { ok: true } : { prefs: storedPrefs ?? {} });
  });
  return { prefCalls };
}

async function openMarket(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto("/transfers?tab=market");
  await expect(page.locator("table[data-sortable] tbody tr").first()).toBeVisible();
  await expect(page.locator("table[data-sortable] tbody tr")).toHaveCount(LISTINGS.length);
  await page.evaluate(() => document.fonts.ready);
}

/** Tabellens mål, læst i browseren. */
function measure(page: Page) {
  return page.evaluate(() => {
    const table = document.querySelector("table[data-sortable]") as HTMLTableElement;
    const rows = [...table.querySelectorAll("tbody tr")];
    const scroller = table.parentElement as HTMLElement;
    const rail = document.querySelector("[data-table-rail]");
    const viewport = window.innerHeight;
    return {
      engine: table.closest("[data-table-engine]")?.getAttribute("data-table-engine") ?? null,
      frame: table.closest("[data-table-frame]")?.getAttribute("data-table-frame") ?? null,
      tablesInMain: document.querySelectorAll("main table").length,
      tablesInEngine: document.querySelectorAll("[data-table-engine='standard'] table").length,
      scrollerClass: scroller.className,
      // Sidste række står på tabellens kant og er en halv pixel lavere; alle andre er ens.
      rowHeights: [...new Set(rows.slice(0, -1).map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10))],
      lastRowHeight: Math.round(rows[rows.length - 1].getBoundingClientRect().height * 10) / 10,
      wholeRowsAboveFold: rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= viewport; }).length,
      controlHeights: [...new Set([...table.querySelectorAll("tbody button")].map((b) => Math.round(b.getBoundingClientRect().height)))],
      overflows: scroller.scrollWidth > scroller.clientWidth + 1,
      scrollerBottom: Math.round(scroller.getBoundingClientRect().bottom),
      railBottom: rail ? Math.round(rail.getBoundingClientRect().bottom) : null,
      viewport,
    };
  });
}

const headerNames = (page: Page) => page.locator("table[data-sortable] thead th").allInnerTexts();

// Flag og handling har kun skærmlæsertekst. Sorteringsikoner tilføjer et usynligt ordsammenføjningstegn.
const marketHeaders = (page: Page) => page.locator("table[data-sortable] thead th").evaluateAll(
  (headers) => headers.map((h) => h.textContent!.replaceAll("\u2060", "").trim()),
);

// `scroll`: så meget må tabellen rulle til siden. Så ligger den faste Handling med vilje over evnerne.
async function checkDesktopFit(page: Page, scroll = 0) {
  const table = page.locator("table[data-sortable]");
  const problems = await table.evaluate((element, scroll) => {
    const frame = element.parentElement!.getBoundingClientRect();
    const errors: string[] = [];
    for (const row of (element as HTMLTableElement).rows) {
      let edge = frame.left;
      for (const cell of row.cells) {
        const { left, right } = cell.getBoundingClientRect();
        const label = `[${row.rowIndex},${cell.cellIndex}] ${cell.textContent}`;
        // En fast handling kan ligge hen over evner, selv om ingen celle selv har overløb.
        const last = cell.cellIndex === row.cells.length - 1;
        if ((!(scroll && last) && left < edge - 1) || ((!scroll || last) && right > frame.right + 1)) errors.push(`${label} uden for rammen eller overlap`);
        edge = right;
        for (const node of [cell, ...cell.querySelectorAll<HTMLElement>("*")]) {
          if (node.clientWidth && !node.closest(".sr-only") && node.scrollWidth > node.clientWidth + 1) {
            errors.push(`${label} kræver ${node.scrollWidth} px, har ${node.clientWidth} px`);
          }
        }
      }
    }
    return errors;
  }, scroll);
  expect(await table.evaluate(el => el.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(scroll + 1);
  expect(problems).toEqual([]);
}

async function checkRiderCells(page: Page) {
  const row = page.locator("table[data-sortable] tbody tr").first();
  const nameCell = row.locator("td", { has: page.locator('a[href^="/riders/"]') });
  await expect(nameCell).toContainText(/\S/);
  await expect(nameCell.locator('[role="img"]')).toHaveCount(0);
  const nationCell = nameCell.locator("xpath=preceding-sibling::td[1]");
  await expect(nationCell.locator('[role="img"]')).toBeVisible();
  return nameCell;
}

test.describe("computer", () => {
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "desktop-chromium", "Computerens tabel; telefonen har sin egen test nedenfor.");
  });

  test("kontakten slukket: den hidtidige tabel tegnes, og kontoens valg hentes ikke", async ({ page }) => {
    const { prefCalls } = await setup(page, { flagOn: false });
    await openMarket(page, 1440, 900);
    const m = await measure(page);
    expect(m.engine).toBeNull();
    expect(m.frame).toBeNull();
    await expect(page.locator("[data-table-engine]")).toHaveCount(0);
    await expect(page.locator("[data-table-rail]")).toHaveCount(0);
    // Den hidtidige rulleboks (100dvh minus den faste --table-sticky-offset).
    expect(m.scrollerClass).toContain("table-sticky-offset");
    // Som i dag: 45 px rækker og 30 px knap.
    expect(m.rowHeights).toEqual([45]);
    expect(m.controlHeights).toContain(30);
    // Nation er sin egen kolonne (ingen flag i navnecellen), og evnevælgeren er den gamle.
    await checkRiderCells(page);
    await expect(page.getByTestId("table-columns-open")).toContainText(`${ABILITY_KEYS.length}/${ABILITY_KEYS.length}`);
    // Intet nyt netværkskald, og intet nyt gemt valg.
    expect(prefCalls).toEqual([]);
  });

  test("tanstack_table_9074 alene bevarer den gamle tabel", async ({ page }) => {
    const { prefCalls } = await setup(page, { flagOn: false, sharedOnly: true });
    await openMarket(page, 1440, 900);
    expect((await measure(page)).engine).toBeNull();
    await expect(page.getByTestId("table-columns-open")).toContainText("17/17");
    expect(prefCalls).toEqual([]);
  });

  test("alle dagens kolonner og Bedste rolle nu, uden klip eller overlap", async ({ page, context }) => {
    await setup(page, { flagOn: false });
    await openMarket(page, 1440, 900);
    const before = await marketHeaders(page);
    const choices = await page.getByTestId("table-choices").innerText();
    const beforeRows = (await measure(page)).rowHeights;
    expect(before).toHaveLength(12 + ABILITY_KEYS.length);
    expect(before.at(-1)).toBe("Handling");
    const after = await context.newPage();
    await after.addInitScript(([engine, legacy]) => {
      localStorage.removeItem(engine);
      localStorage.removeItem(legacy);
    }, [ENGINE_CACHE_KEY, LEGACY_KEY]);
    await setup(after, { flagOn: true });
    await openMarket(after, 1440, 900);
    const result = await measure(after);
    expect(result.engine).toBe("standard");
    const expected = [...before];
    expected.splice(expected.indexOf("Rating") + 1, 0, "Bedste rolle nu");
    expect(expected).toHaveLength(SHOWN);
    expect(await marketHeaders(after)).toEqual(expected);
    expect(result.rowHeights).toEqual([33]);
    expect(Math.max(...result.rowHeights)).toBeLessThanOrEqual(Math.max(...beforeRows));
    expect(await after.getByTestId("table-choices").innerText()).toBe(choices);
    for (const id of ["table-saved-open", "table-filters-open", "table-columns-open"]) {
      await expect(after.getByTestId(id)).toBeInViewport({ ratio: 1 });
    }
    await expect(after.getByTestId("table-title-bar").getByRole("searchbox")).toBeInViewport({ ratio: 1 });
    await expect(after.locator("[data-testid^='market-action-']")).toHaveCount(LISTINGS.length);
    await checkDesktopFit(after, SCROLL);
    const selectAll = after.getByTestId("market-select-all");
    await expect(selectAll).toBeInViewport({ ratio: 1 });
    await selectAll.click();
    await expect(after.locator('[data-testid^="bulk-select-"]:checked')).toHaveCount(6);
    await after.close();
  });

  test("auto-pris og Scout igen står hele ved 1440 px", async ({ page }) => {
    await setup(page, { flagOn: true, autoPrice: true });
    await openMarket(page, 1440, 900);
    await expect(page.locator('[data-table-engine="standard"] [data-testid^="market-auto-price-col-"]')).toHaveCount(LISTINGS.length);
    await expect(page.getByRole("button", { name: "Scout igen", exact: true })).toBeVisible();
    await checkDesktopFit(page, AUTO_SCROLL);
    // Pilen står ved siden af det ord, der sorteres efter. Den må aldrig skubbe de sidste evner ud.
    for (const key of ["price", "autoPrice", "rating", "age", "bestRole"]) {
      await page.locator(`table[data-sortable] th[data-col-key="${key}"] button`).click();
      await expect(page.locator(`th[data-col-key="${key}"]`)).toHaveAttribute("aria-sort", /ascending|descending/);
      await checkDesktopFit(page, AUTO_SCROLL);
    }
  });

  test("kontakten tændt: StandardDataTable tegner tabellen, ikke den gamle DataTable eller en håndbygget tabel", async ({ page }) => {
    await setup(page, { flagOn: true });
    await openMarket(page, 1440, 900);
    const m = await measure(page);
    // Ejerens krav 17/12: tabellen SKAL køre på TanStack.
    expect(m.engine).toBe("standard");
    expect(m.frame === "page" || m.frame === "box").toBe(true);
    // Sidens eneste tabel er den fælles TanStack-tabel.
    expect(m.tablesInMain).toBe(1);
    expect(m.tablesInEngine).toBe(1);
    await expect(page.getByTestId("table-columns-open")).toContainText(`${SHOWN}/${TOTAL}`);
    await checkDesktopFit(page, SCROLL);
    // Rullet helt til højre går den sidste evne fri af den faste Handling.
    expect(await page.locator("table[data-sortable]").evaluate((el: HTMLTableElement) => {
      const frame = el.parentElement!;
      frame.scrollLeft = frame.scrollWidth;
      const cells = [...el.tBodies[0].rows[0].cells].slice(-2).map((cell) => cell.getBoundingClientRect());
      frame.scrollLeft = 0;
      return cells[0].right - cells[1].left;
    })).toBeLessThanOrEqual(1);
    // Den gamle rulleboks med den faste 240 px bruges ikke.
    expect(m.scrollerClass).not.toContain("table-sticky-offset");
    await expect(page.locator("table[data-sortable]")).toHaveAttribute("aria-rowcount", String(LISTINGS.length + 1));
  });

  test("kontakten tændt: tætte rækker med 26 px kontroller og scrollbar nederst på skærmen", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: { [PREF_KEY]: "" } });
    await openMarket(page, 1024, 900);
    const m = await measure(page);
    expect(m.rowHeights).toEqual([33]);
    expect(m.lastRowHeight).toBeLessThanOrEqual(33);
    expect(Math.max(...m.controlHeights)).toBeLessThanOrEqual(26);
    await expect(page.locator("[data-testid^='market-action-']").first()).toHaveJSProperty("offsetHeight", 26);
    // Tabellen er bredere end rammen, så der er noget at rulle.
    expect(m.overflows).toBe(true);
    const count = await page.locator("[data-market-count]").boundingBox();
    expect(Math.round(count!.y + count!.height)).toBe(m.viewport);
    if (m.frame === "page") {
      // Skinnen er synlig lige over tællelinjen med Markér alle.
      expect(m.railBottom).toBe(Math.round(count!.y));
    } else {
      // Fallback: boksen er målt fra sin egen top, så dens bund står på skærmen.
      expect(m.scrollerBottom).toBeLessThanOrEqual(m.viewport);
    }
  });

  test("kontakten tændt: prisfeltet for flere opslag kan ses, når man markerer langt nede på siden", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: { [PREF_KEY]: "" } });
    await openMarket(page, 1440, 900);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.getByTestId("market-select-all").click();
    await expect(page.getByTestId("bulk-price-editor")).toBeInViewport({ ratio: 1 });
    // Svaret fra serveren skal også kunne ses der, hvor spilleren står.
    await page.route("**/api/transfers/bulk-price", (route) => (route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, { updated: [], failed: [{ id: "x" }] })));
    await page.getByTestId("bulk-price-value").fill("5");
    await page.getByTestId("bulk-price-apply").click();
    const answer = page.locator("main").getByRole("status").filter({ hasText: /\S/ }).first();
    await expect(answer).toBeInViewport({ ratio: 1 });
  });

  test("kontakten tændt: i et lavt vindue kan Anvend i prisfeltet nås", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: { [PREF_KEY]: "" } });
    await openMarket(page, 740, 360);
    await page.getByTestId("market-select-all").click();
    await page.getByTestId("bulk-price-value").fill("5");
    // Prøven ruller som en spiller og kræver, at intet (fx bundmenuen) dækker knappen.
    await page.getByTestId("bulk-price-apply").click({ trial: true, timeout: 5_000 });
  });

  test("kontakten tændt: i et vindue under 768 px står tællelinjen og skinnen over bundmenuen", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: { [PREF_KEY]: "" } });
    await openMarket(page, 720, 900);
    const count = (await page.locator("[data-market-count]").boundingBox())!;
    expect(Math.round(count.y + count.height)).toBeLessThanOrEqual(900 - 56);
    const m = await measure(page);
    if (m.frame === "page") expect(m.railBottom).toBeLessThanOrEqual(Math.round(count.y) + 1);
  });

  test("kontakten tændt: nation står separat, navn står fast til venstre og handlingen til højre", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: { [PREF_KEY]: "" } });
    await openMarket(page, 1024, 900);
    const frame = page.locator("[data-table-frame] [role='region']");
    const firstRow = page.locator("table[data-sortable] tbody tr").first();
    const nameCell = await checkRiderCells(page);
    const actionCell = firstRow.locator("td").last();

    // Vandret rul: navnet bliver ved rammens venstre kant, handlingen ved den højre.
    await frame.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    await expect.poll(() => frame.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
    const box = await frame.boundingBox();
    const name = await nameCell.boundingBox();
    const action = await actionCell.boundingBox();
    expect(name!.x).toBeGreaterThan(box!.x);
    expect(name!.x).toBeLessThan(box!.x + 100);
    expect(Math.round(action!.x + action!.width)).toBe(Math.round(box!.x + box!.width));
    await expect(nameCell).toContainText(/\S/);

    // Lodret rul på siden: overskriften står øverst på skærmen (i sidens form).
    const mode = await page.locator("[data-table-frame]").getAttribute("data-table-frame");
    if (mode === "page") {
      await page.evaluate(() => window.scrollTo(0, 500));
      await expect.poll(() => page.evaluate(() => Math.round(document.querySelector("table[data-sortable] thead th")!.getBoundingClientRect().top))).toBe(0);
    }
  });

  test("kontakten tændt: kolonnearket viser alle kolonner i grupper og skjuler gennem tabellens model", async ({ page }) => {
    const { prefCalls } = await setup(page, { flagOn: true });
    await openMarket(page, 1440, 900);
    const open = page.getByTestId("table-columns-open");
    await expect(open).toContainText(`${SHOWN}/${TOTAL}`);
    await open.click();
    const sheet = page.getByRole("dialog");
    for (const key of ["select", "nation", "name", "action"]) {
      await expect(sheet.locator(`[data-panel-key="${key}"]`)).toBeAttached();
      await expect(sheet.locator(`[data-panel-key="${key}"] [data-act="hide"]`)).toHaveCount(0);
    }
    await sheet.locator('[data-panel-key="salary"] [data-act="hide"]').click();
    await expect(page.getByRole("columnheader", { name: "Løn" })).toHaveCount(0);
    await expect.poll(() => prefCalls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      prefs: { [PREF_KEY]: "salary,std.2" },
      expected: { [PREF_KEY]: null },
    });
    await sheet.locator("#columns-abilities-hide").click();
    await expect(open).toContainText(`${SHOWN - 1 - ABILITY_KEYS.length}/${TOTAL}`);
    expect((await headerNames(page)).some((h) => /^CLM/.test(h.trim()))).toBe(false);
    expect((await measure(page)).rowHeights).toEqual([33]);
    await expect(page.locator("[data-testid^='market-action-']")).toHaveCount(LISTINGS.length);
    await expect.poll(() => prefCalls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      prefs: { [PREF_KEY]: ["salary", ...ABILITY_KEYS, "std.2"].join(",") },
      expected: { [PREF_KEY]: "salary,std.2" },
    });
  });

  test("kontakten tændt: det gamle valg på enheden er startpunktet, og kontoens valg vinder", async ({ page }) => {
    const [first, second, ...rest] = ABILITY_KEYS as string[];
    await setup(page, { flagOn: true, legacyVisible: rest });
    await openMarket(page, 1440, 900);
    await expect(page.getByTestId("table-columns-open")).toContainText(`${TOTAL - 3}/${TOTAL}`);
    await page.getByTestId("table-columns-open").click();
    for (const key of [first, second]) {
      await expect(page.getByTestId("columns-hidden").locator(`[data-panel-key="${key}"]`)).toBeVisible();
    }

    // Samme enhed, men kontoen har et valg: det gamle valg bruges ikke.
    const other = await page.context().newPage();
    await setup(other, { flagOn: true, legacyVisible: rest, storedPrefs: { [PREF_KEY]: "salary" } });
    await openMarket(other, 1440, 900);
    await expect(other.getByTestId("table-columns-open")).toContainText(`${TOTAL - 2}/${TOTAL}`);
    await expect(other.getByRole("columnheader", { name: "Løn" })).toHaveCount(0);
    await other.close();
  });

  for (const [name, prefs, hidden] of [
    ["en skjult kolonne", { [PREF_KEY]: "salary" }, ["Løn"]],
    ["en ændret rækkefølge", { [ORDER_KEY]: "price,seller,age" }, []],
    ["skjult Sælger", { [PREF_KEY]: "seller" }, ["Sælger"]],
  ] as const) {
    test(`et valg gemt før ændringen viser de samme kolonner: ${name}`, async ({ page }) => {
      const { prefCalls } = await setup(page, { flagOn: true, storedPrefs: prefs });
      await openMarket(page, 1440, 900);
      for (const column of ["Sælger", "Til salg", "Løn", "Alder"]) {
        await expect(page.locator("table[data-sortable] thead th").filter({ hasText: column })).toHaveCount((hidden as readonly string[]).includes(column) ? 0 : 1);
      }
      await expect(page.locator('th[data-col-key="bestRole"]')).toHaveCount(0);
      // Til salg kan ses, så linjen om sorteringen er der ikke.
      await expect(page.getByTestId("market-hidden-sort")).toHaveCount(0);
      expect(prefCalls.filter((c) => c.method === "PUT")).toEqual([]);
    });
  }

  test("linjen om sortering står kun, når kolonnen er skjult; sælgerens side og datoen står i arket", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: LISTED_HIDDEN });
    await openMarket(page, 1440, 900);
    const line = page.getByTestId("market-hidden-sort");
    await expect(line).toHaveText("Sorteret: Til salg, nyeste først");
    await expect(line).toBeInViewport({ ratio: 1 });
    await checkDesktopFit(page);
    // En smallere skærm får ikke en linje mere i titellinjen; teksten står i tællelinjen.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(page.locator("[data-market-count]").getByTestId("market-hidden-sort")).toBeInViewport({ ratio: 1 });
    await expect(line).toHaveCount(1);
    expect((await page.getByTestId("table-title-bar").boundingBox())!.height).toBeLessThan(50);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("table-columns-open").click();
    await page.getByTestId("columns-hidden").locator('[data-panel-key="listed"] [data-act="show"]').click();
    await expect(page.locator('th[data-col-key="listed"]')).toHaveCount(1);
    await expect(line).toHaveCount(0);
    await page.keyboard.press("Escape");
    const newest = page.getByTestId("market-sort-newest");
    await expect(newest).toHaveCount(0);
    await page.locator('th[data-col-key="price"] button').click();
    await expect(line).toHaveCount(0);
    // Kan man se Til salg, sorterer man på overskriften; ellers fører knappen tilbage til de nyeste.
    await expect(newest).toHaveCount(0);
    await page.getByTestId("table-columns-open").click();
    await page.locator('[data-panel-key="listed"] [data-act="hide"]').click();
    await page.keyboard.press("Escape");
    await newest.click();
    await expect(line).toHaveText("Sorteret: Til salg, nyeste først");
    await expect(newest).toHaveCount(0);
    // Knappen er væk, men tastaturets plads er her stadig.
    await expect(line).toBeFocused();

    await page.locator("[data-testid^='market-action-']").first().click();
    const sheet = page.getByTestId("market-listing-sheet");
    await expect(sheet.locator('a[href^="/teams/"]')).toHaveText(/\S/);
    await expect(sheet).toContainText("Til salg");
  });

  test("linjen om sortering giver aldrig titellinjen en linje mere, heller ikke på spansk og fransk", async ({ page }) => {
    await setup(page, { flagOn: true, storedPrefs: LISTED_HIDDEN });
    await openMarket(page, 1440, 900);
    const height = async () => (await page.getByTestId("table-title-bar").boundingBox())!.height;
    for (const lang of ["da", "en", "es", "fr", "nl"]) {
      await page.evaluate((next) => (window as unknown as { __i18n: { changeLanguage: (l: string) => Promise<unknown> } }).__i18n.changeLanguage(next), lang);
      for (const width of [1400, 1440, 1600]) {
        await page.setViewportSize({ width, height: 900 });
        await expect.poll(height, { message: `${lang} ${width}` }).toBeLessThan(50);
        await expect(page.getByTestId("market-hidden-sort")).toBeInViewport({ ratio: 1 });
      }
    }
    // Er et land valgt, kan ordet være langt: så er titellinjen som uden teksten, og teksten står i tællelinjen.
    const country = page.getByTestId("table-title-bar").getByRole("combobox").first();
    await expect(country).toHaveValue("Alle landen");
    await country.click();
    await page.getByRole("option").nth(1).click();
    await expect(country).not.toHaveValue("Alle landen");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    for (const width of [1400, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(height, { message: `land valgt ${width}` }).toBeLessThan(50);
      await expect(page.locator("[data-market-count]").getByTestId("market-hidden-sort")).toBeInViewport({ ratio: 1 });
    }
    await country.click();
    await page.getByRole("option").first().click();
    await expect(country).toHaveValue("Alle landen");
    // Den længste udgave: sorteret efter en skjult kolonne med langt navn, og knappen tilbage til de nyeste.
    await page.locator('th[data-col-key="bestRole"] button').click();
    await page.getByTestId("table-columns-open").click();
    await page.locator('[data-panel-key="bestRole"] [data-act="hide"]').click();
    await page.keyboard.press("Escape");
    for (const width of [1400, 1500, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(height, { message: `skjult rolle ${width}` }).toBeLessThan(50);
      await expect(page.getByTestId("market-hidden-sort")).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId("market-sort-newest")).toBeInViewport({ ratio: 1 });
    }
  });

  test("kontakten tændt: sortering og rækkehandling virker som før", async ({ page }) => {
    await setup(page, { flagOn: true });
    await openMarket(page, 1440, 900);
    // Udbudspris: første klik sorterer faldende (dyrest øverst), næste stigende.
    const price = page.getByRole("columnheader", { name: /Udbudspris/ });
    await price.getByRole("button").click();
    await expect(price).toHaveAttribute("aria-sort", "descending");
    const prices = LISTINGS.map((l) => Number(l.asking_price));
    const firstPrice = async () => Number((await page.locator("table[data-sortable] tbody tr").first().locator("td .font-semibold.text-cz-1").first().innerText()).replace(/\D/g, ""));
    await expect.poll(firstPrice).toBe(Math.max(...prices));
    await price.getByRole("button").click();
    await expect(price).toHaveAttribute("aria-sort", "ascending");
    await expect.poll(firstPrice).toBe(Math.min(...prices));

    // Rækkens knap åbner arket med tilbuddet.
    await page.locator("[data-testid^='market-action-']").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
});

test("telefon 390 x 844: gemt kolonnevalg overlever at kontakten tændes", async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefonens tabel.");
  // Enheden viser kun nogle af evnerne på computer. Telefonens valg er uafhængigt.
  await setup(page, { flagOn: false, legacyVisible: ABILITY_KEYS.slice(0, 2) });
  await openMarket(page, 390, 844);
  await expect(page.getByRole("columnheader", { name: "Løn" })).toHaveCount(0);
  await page.getByTestId("table-columns-open").click();
  const salary = page.getByRole("dialog").getByRole("button", { name: "Løn" });
  await salary.click();
  await expect(salary).toHaveAttribute("aria-pressed", "true");
  const choices = (target: Page) => target.evaluate((legacyKey) => Object.fromEntries(
    Object.entries(localStorage).filter(([key]) => key.startsWith("cz:table-cols:") || key === legacyKey),
  ), LEGACY_KEY);
  const saved = await choices(page);
  expect(Object.values(saved).some((value) => value.includes('"salary"'))).toBe(true);
  const headers = await marketHeaders(page);

  const second = await context.newPage();
  const { prefCalls } = await setup(second, { flagOn: true });
  await openMarket(second, 390, 844);
  await expect.poll(() => second.evaluate((key) => localStorage.getItem(key), ENGINE_CACHE_KEY)).toBe("1");
  await expect(second.getByRole("columnheader", { name: "Løn" })).toBeVisible();
  expect(await marketHeaders(second)).toEqual(headers);
  expect(await choices(second)).toEqual(saved);
  expect(prefCalls).toEqual([]);
  await second.close();
});

test("telefon 390 x 844: tabellen er præcis den samme med kontakten tændt som slukket", async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefonens tabel.");
  const snapshot = async (target: Page, flagOn: boolean) => {
    const { prefCalls } = await setup(target, { flagOn });
    await target.setViewportSize({ width: 390, height: 844 });
    await target.goto("/transfers?tab=market");
    await expect(target.locator("table[data-sortable] tbody tr").first()).toBeVisible();
    if (flagOn) {
      await expect.poll(() => target.evaluate((key) => localStorage.getItem(key), ENGINE_CACHE_KEY)).toBe("1");
    }
    expect(prefCalls).toEqual([]);
    await target.evaluate(() => document.fonts.ready);
    return target.evaluate(() => {
      const table = document.querySelector("table[data-sortable]") as HTMLElement;
      // Tabellens kort: titellinje, chips, tabel og tællelinje.
      const card = (table.closest("[data-table-engine]") ?? table.closest("div.rounded-cz")?.parentElement ?? table.parentElement) as HTMLElement;
      const rows = [...table.querySelectorAll("tbody tr")];
      return {
        // React Aria giver landefeltet nye id'er ved hver indlæsning.
        html: (table.closest("div.rounded-cz") as HTMLElement).outerHTML.replace(/="react-aria[^"]*"/g, '="react-aria"'),
        engine: card.getAttribute("data-table-engine"),
        frames: document.querySelectorAll("[data-table-frame], [data-table-rail]").length,
        rowHeights: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))],
        tableWidth: Math.round(table.getBoundingClientRect().width),
        pageScrolls: document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth + 1,
      };
    });
  };
  const off = await snapshot(page, false);
  const second = await context.newPage();
  await second.addInitScript((key) => localStorage.removeItem(key), ENGINE_CACHE_KEY);
  const on = await snapshot(second, true);
  // Telefonen får hverken TanStacks ramme eller skinne; DOM'en er den samme.
  expect(on.engine).toBeNull();
  expect(on.frames).toBe(0);
  expect(on.rowHeights).toEqual(off.rowHeights);
  expect(on.tableWidth).toBe(off.tableWidth);
  expect(on.pageScrolls).toBe(false);
  expect(on.html).toBe(off.html);
  await second.close();
});
