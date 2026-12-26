// #9329: Auktioner på tabelstandarden (TASTE P25) bag kontakten `table_auctions_9329`.
// Tændt på computer: tabellen tegnes af den fælles StandardDataTable (ikke den gamle DataTable,
// ikke en håndbygget tabel), overskriften følger siden, navnet står fast til venstre,
// Byd står fast til højre, og scrollbaren står i skinnen nederst på skærmen.
// Slukket: den samme tabel som før. Telefon: D-047 som før.
import { openRiders, STANDARD_ON } from "./lib/riders-standard-table.ts";
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { ABILITY_KEYS } from "../../src/lib/generated/abilityRegistry.js";
import { TEST_TEAM, installNetworkMocks, login, stabilizePage, corsHeaders, json, AUCTIONS } from "./fixtures.js";

const LEGACY_KEY = "cz-auctions-visible-stats-v3";
const PREF_KEY = "table_hidden_columns_auctions";
const NOW = Date.parse("2026-12-20T14:00:00Z");

async function mockFlag(page: Page, on: boolean) {
  if (on) await page.addInitScript(() => localStorage.setItem("cz-table-standard:auctions", "1"));
  await page.route("**/api/feature-flags**", (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ flags: { table_auctions_9329: on, tanstack_table_9074: !on } }),
    });
  });
}

/** Kontoens visningsvalg (GET/PUT /api/me/ui-prefs) i testens egen hukommelse. */
async function mockUiPrefs(page: Page, initial: Record<string, unknown> = {}) {
  const state = { prefs: { ...initial }, puts: [] as Record<string, unknown>[] };
  await page.route("**/api/me/ui-prefs", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") {
      const body = JSON.parse(request.postData() || "{}");
      state.puts.push(body.prefs ?? {});
      state.prefs = { ...state.prefs, ...(body.prefs ?? {}) };
    }
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ ok: true, available: true, prefs: state.prefs }),
    });
  });
  return state;
}

/** Flere auktioner end skærmen kan vise, så siden ruller (samme rytterdata, egne id'er). */
async function mockManyAuctions(page: Page, count: number, longValues: boolean | "typical" = false) {
  await page.clock.setFixedTime(new Date(NOW));
  const first = { ...AUCTIONS[0], calculated_end: new Date(NOW + 6 * 3_600_000).toISOString() };
  const rows = Array.from({ length: count }, (_, i) => (i === 0 ? first : {
    ...first,
    id: `auction-9329-${i}`,
    rider_id: `rider-9329-${i}`,
    current_bidder_id: i === 1 ? TEST_TEAM.id : "other-team",
    current_bidder: i === 1 ? TEST_TEAM : { id: "other-team", name: i === 2 && longValues ? "Team Hansen Pro Cycling" : "Alpine CC" },
    current_price: 50000 + i * 5000,
    ...(longValues === "typical" ? { seller: { id: first.seller_team_id, name: "Northern Lights Velo Club" }, current_price: 975000, is_flash: i % 6 === 1 } : longValues && i === 1 ? { seller: { id: first.seller_team_id, name: "Vandenbroek Cycling" }, current_price: 6175000, is_flash: true } : {}),
    rider: {
      ...AUCTIONS[0].rider, id: `rider-9329-${i}`, lastname: `Hansen ${i}`,
      ...(longValues === "typical" ? { firstname: "Bastien", lastname: "van der Heijden", market_value: 4345678, salary: 434567 } : longValues && i === 1 ? {
        firstname: "Maximiliano", lastname: "Vandenbroek Castellet", market_value: 12345678, salary: 1234567,
      } : {}),
    },
  }));
  await page.route("**/rest/v1/auctions?*", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (!request.url().includes("status=in.")) return route.fallback();
    if (request.url().includes("current_bidder_id=eq.")) return json(route, rows.filter(a => a.current_bidder_id === TEST_TEAM.id));
    return json(route, rows);
  });
}

const visibleTable = (page: Page) => page.locator("table[data-sortable]").filter({ visible: true });
/** Så langt ruller tabellen til siden, når evnerne ikke tælles med: de må rulle (ejer 26/12). */
const sidewaysBesideAbilities = (page: Page) => visibleTable(page).evaluate((table, keys) => {
  const frame = table.parentElement!;
  const abilities = [...table.querySelectorAll<HTMLElement>("thead th")].filter((th) => keys.includes(th.dataset.colKey!));
  return frame.scrollWidth - frame.clientWidth - abilities.reduce((sum, th) => sum + th.offsetWidth, 0);
}, ABILITY_KEYS as string[]);
/** Antal tekstlinjer i et element. */
const lineCount = (el: Element) => {
  // Kun teksten: feltet omkring den har sin egen højde og er ikke en linje.
  const tops = new Set<number>();
  const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (text.nextNode()) {
    if (!text.currentNode.textContent?.trim()) continue;
    range.selectNodeContents(text.currentNode);
    for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top / 4));
  }
  return tops.size;
};
const headerTexts = async (page: Page) =>
  (await visibleTable(page).locator("thead th").allTextContents()).map((text) => text.replace(/\u2060/g, "").trim());

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("Auktioner med table_auctions_9329 tændt tegnes af StandardDataTable, ikke af den gamle DataTable eller en håndbygget tabel", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel; telefonen har sin egen test nedenfor.");
  await mockFlag(page, false);
  await mockUiPrefs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockManyAuctions(page, 16, true);
  await login(page);
  await page.goto("/auctions?tab=all");

  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row).toBeVisible();
  await expect(page.locator("[data-table-engine]")).toHaveCount(0);
  const rows = visibleTable(page).locator("tbody tr[data-auction-row]");
  await expect(rows).toHaveCount(16);
  await page.evaluate(() => document.fonts.ready);
  // Sammenlign alle rækker med den almindelige, lave række fra dagens visning.
  const legacyHeight = (await row.boundingBox())!.height;
  const sideways = () => visibleTable(page).evaluate((table) => table.parentElement!.scrollWidth - table.parentElement!.clientWidth);
  const legacyScroll = await sideways();
  // Ejer 26/12: alle evner vises fra start, præcis som i dag.
  const abilityHeads = (await headerTexts(page)).filter((head) => /^[A-Z]{2,3}$/.test(head));
  expect(abilityHeads).toHaveLength(ABILITY_KEYS.length);
  await mockFlag(page, true);
  await page.reload();
  await expect(row).toBeVisible();
  // Den fælles TanStack-tabel sætter selv mærket; den gamle DataTable har det ikke.
  const engine = page.locator("[data-table-engine='standard']");
  await expect(engine).toHaveCount(1);
  // Sidens eneste synlige tabel er TanStack-tabellen, og auktionens række står i den.
  await expect(visibleTable(page)).toHaveCount(1);
  await expect(engine.locator("table[data-sortable]")).toHaveCount(1);
  await expect(engine.locator("[data-auction-row='auction-1']")).toHaveCount(1);
  await expect(page.locator("main table").filter({ visible: true })).toHaveCount(1);
  // Standardens ramme (TableFrame) omslutter tabellen.
  await expect(engine.locator("[data-table-frame] table[data-sortable]")).toHaveCount(1);
  const heads = visibleTable(page).locator("thead th");
  expect(await heads.evaluateAll(cells => cells.map(c => c.getAttribute("data-col-key")))).toEqual([
    "nation", "name", "watch", "age", "rating", "best_role", "potential", "status", "value", "salary",
    "highestBid", "bidStatus", "timeLeft", "seller", ...ABILITY_KEYS, "bid",
  ]);
  await page.evaluate(() => document.fonts.ready);
  await expect(rows).toHaveCount(16);
  // Ejer 23/12: på en almindelig skærm er Live bud lukket fra start. Så står hele navnet på én
  // linje, og alt til og med Mærker kan ses, uden at Byd dækker det.
  const feed = page.getByTestId("auctions-sidebar-feed");
  const feedButton = page.getByRole("button", { name: "Live bud" });
  await expect(feed).toHaveCount(0);
  await expect(feedButton).toHaveAttribute("aria-pressed", "false");
  const riderName = visibleTable(page).locator("[data-auction-row='auction-9329-1'] td").nth(1).getByRole("link");
  expect(await riderName.evaluate(lineCount)).toBe(1);
  const headBox = async (key: string) => (await visibleTable(page).locator(`thead th[data-col-key=${key}]`).boundingBox())!;
  const badges = await headBox("status");
  expect(badges.x + badges.width).toBeLessThanOrEqual((await headBox("bid")).x + 1);
  // Knappen åbner feltet, og enheden husker det.
  await feedButton.click();
  await expect(feed).toBeVisible();
  await page.reload();
  await expect(rows).toHaveCount(16);
  await expect(feed).toBeVisible();
  await expect(feedButton).toHaveAttribute("aria-pressed", "true");
  const heights = await rows.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
  expect([...new Set(heights)]).toEqual([legacyHeight]);
  const longRow = visibleTable(page).locator("[data-auction-row='auction-9329-1'] td");
  const fullName = "Maximiliano Vandenbroek Castellet";
  // Ejer 23/12: hele navnet, på højst to linjer, aldrig afkortet.
  await expect(longRow.nth(1)).toHaveText(fullName);
  expect(await longRow.nth(1).getByRole("link").evaluate(lineCount)).toBe(2);
  // Byderens navn: hele navnet på højst to linjer.
  const statusAt = await visibleTable(page).locator("thead th").evaluateAll((heads) => heads.findIndex((head) => (head as HTMLElement).dataset.colKey === "bidStatus"));
  const bidder = visibleTable(page).locator("[data-auction-row='auction-9329-2'] td").nth(statusAt);
  await expect(bidder).toHaveText("Team Hansen Pro Cycling");
  expect(await bidder.evaluate(lineCount)).toBeLessThanOrEqual(2);
  await expect(longRow.nth(5)).toHaveText("Bjergrytter");
  await expect(longRow.nth(8)).toHaveText("12.345.678");
  await expect(longRow.nth(9)).toHaveText("1.234.567");
  await expect(longRow.nth(13)).toHaveText("Vandenbroek Cycling");
  expect((await headerTexts(page)).slice(3)).toEqual([
    "Alder", "Rating", "Bedste rolle nu", "Potentiale", "Mærker", "Værdi", "Løn", "Højeste bud", "Status", "Tid tilbage",
    "Sælger", ...abilityHeads, "Byd",
  ]);
  await expect(feed).toBeInViewport({ ratio: 1 });
  const panel = (await feed.boundingBox())!;
  const frame = (await engine.locator("[data-table-frame]").boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(frame.x + frame.width);
  expect(panel.y).toBeLessThan(frame.y + frame.height);
  expect(panel.y + panel.height).toBeGreaterThan(frame.y);
  await expect(longRow.last().getByRole("textbox")).toHaveValue("6175001");
  await expect(longRow.last().getByRole("button", { name: /Autobud/ })).toBeVisible();
  // Nothing may be cut off inside its own cell, the rider name included. Since 23/12 the names
  // are whole and the best role is a column, so with the live feed open at 1440 px the table
  // scrolls sideways (far less than the old one). Flag, name and bid must always be in view.
  const violations = await visibleTable(page).evaluate((table: HTMLTableElement) => {
    const scroller = table.parentElement!;
    const frame = scroller.getBoundingClientRect();
    const errors: string[] = [];
    for (const row of table.rows) {
      for (const cell of row.cells) {
        const box = cell.getBoundingClientRect();
        const key = table.rows[0].cells[cell.cellIndex].dataset.colKey;
        const label = `row ${row.rowIndex} ${key}`;
        const pinned = key === "nation" || key === "name" || key === "bid";
        if (!box.width || cell.scrollWidth > cell.clientWidth + 1 ||
          (pinned && (box.left < frame.left - 1 || box.right > Math.min(innerWidth, frame.right) + 1))) errors.push(label);
        if (key === "bid" && row.rowIndex > 0) {
          const controls = [...cell.querySelectorAll("input, button")].filter(el => el.getBoundingClientRect().width);
          const input = cell.querySelector("input");
          const bounds = controls.map(el => el.getBoundingClientRect());
          if (!input || bounds.length < 4 || bounds.some((r, i) =>
            Math.abs(r.y - bounds[0].y) > 1 || (i > 0 && r.left < bounds[i - 1].right))) {
            errors.push(`${label}: bid controls`);
          }
        }
        for (const control of cell.querySelectorAll("input, button")) {
          const rect = control.getBoundingClientRect();
          if (rect.width && (rect.left < box.left - 1 || rect.right > box.right + 1 ||
              control.scrollWidth > control.clientWidth + 1)) errors.push(`${label}: ${control.tagName}`);
        }
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.textContent?.trim() || node.parentElement?.closest(".sr-only, .invisible")) continue;
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            if (rect.left < box.left - 1 || rect.right > box.right + 1 ||
                rect.top < box.top - 1 || rect.bottom > box.bottom + 1) errors.push(`${label}: ${node.textContent}`);
          }
        }
      }
    }
    return errors;
  });
  expect(violations).toEqual([]);
  expect(await sideways()).toBeLessThan(legacyScroll * 0.8);

  // Ejer 23/12: ved 1920 px bruger kolonnerne pladsen, så kun evnerne ligger uden for rammen,
  // og tabellen begynder ved sidens egen kant.
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(() => sidewaysBesideAbilities(page)).toBeLessThanOrEqual(0);
  // På den brede skærm gælder dagens valg: Live bud står åbent ved siden af hele tabellen.
  await expect(feed).toBeInViewport({ ratio: 1 });
  const left = async (selector: string) => (await page.locator(selector).filter({ visible: true }).first().boundingBox())!.x;
  expect(Math.abs((await left("[data-table-engine='standard']")) - (await left("main h1")))).toBeLessThanOrEqual(1);

  // Bredder målt på få, korte rækker må ikke få tabellen til at rulle, når alle rækker vises.
  const search = page.getByTestId("table-title-bar").getByRole("searchbox").filter({ visible: true });
  await search.fill("Hansen 5");
  await expect(rows).toHaveCount(1);
  // En ny rammebredde måler forfra, nu kun på den ene korte række.
  const frameWidth = () => visibleTable(page).evaluate((table) => table.parentElement!.clientWidth);
  const wide = await frameWidth();
  await page.setViewportSize({ width: 1800, height: 900 });
  await expect.poll(frameWidth).toBeLessThan(wide);
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(frameWidth).toBe(wide);
  await search.fill("");
  await expect(rows).toHaveCount(16);
  await expect.poll(() => sidewaysBesideAbilities(page)).toBeLessThanOrEqual(0);
});

test("med Live bud åbent ved 1920 px har navn og tal dagens tekststørrelse, og kun evnerne ruller (ejer 23/12 og 26/12)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  await mockFlag(page, true);
  await mockUiPrefs(page);
  // Beløb som på de dyreste almindelige auktioner. Først større beløb end det må gøre teksten lille.
  await mockManyAuctions(page, 16, "typical");
  await login(page);
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto("/auctions?tab=all");
  await expect(visibleTable(page).locator("tbody tr[data-auction-row]")).toHaveCount(16);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("auctions-sidebar-feed")).toBeInViewport({ ratio: 1 });
  // Knapper og mærker bliver smallere, før teksten gør.
  await expect(page.locator("[data-table-engine='standard']").filter({ visible: true })).toHaveAttribute("data-table-snug", "");
  expect(await visibleTable(page).evaluate((table: HTMLTableElement) => ["name", "highestBid", "value"].map((key) => {
    const cell = table.tBodies[0].rows[1].cells[table.querySelector<HTMLTableCellElement>(`th[data-col-key="${key}"]`)!.cellIndex];
    const leaf = [...cell.querySelectorAll("*")].find((el) => !el.children.length && /[\p{L}\d]{2}/u.test(el.textContent ?? ""))!;
    return parseFloat(getComputedStyle(leaf).fontSize);
  }))).toEqual([14, 14, 14]);
  expect(await sidewaysBesideAbilities(page)).toBeLessThanOrEqual(0);
});

test("pris, status og tid tilbage kan altid ses ved Byd, uanset bredde, rul og Live bud (ejer 23/12)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  test.setTimeout(90_000);
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await mockManyAuctions(page, 16, true);
  await login(page);
  await page.goto("/auctions?tab=all");
  const feed = page.getByTestId("auctions-sidebar-feed");
  const covered = () => visibleTable(page).evaluate((table: HTMLTableElement) => {
    const frame = table.parentElement!.getBoundingClientRect();
    const row = table.tBodies[0].rows[1];
    return [...table.tHead!.rows[0].cells].flatMap((head, i) => {
      const key = head.dataset.colKey!;
      if (!["highestBid", "bidStatus", "timeLeft"].includes(key)) return [];
      return [head, row.cells[i]].flatMap((cell) => {
        const box = cell.getBoundingClientRect();
        const y = box.top + box.height / 2;
        const open = [box.left + 3, box.left + box.width / 2, box.right - 3].every((x) =>
          x > frame.left && x < frame.right && cell.contains(document.elementFromPoint(x, y)));
        return open ? [] : [`${cell.tagName} ${key}`];
      });
    });
  });
  for (const open of [false, true]) {
    if (((await feed.count()) > 0) !== open) await page.getByRole("button", { name: "Live bud" }).click();
    await expect(feed).toHaveCount(open ? 1 : 0);
    for (const width of [1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const share of [0, 0.5, 1]) {
        await visibleTable(page).evaluate((table, part) => {
          const box = table.parentElement!;
          box.scrollLeft = (box.scrollWidth - box.clientWidth) * part;
        }, share);
        await expect.poll(covered, `${width} px, Live bud ${open ? "åbent" : "lukket"}, rullet ${share}`).toEqual([]);
      }
    }
  }
});

test("ved 1024 px ses alder, rating og bedste rolle uden at rulle, og et klik med en lille bevægelse på en fast kolonne flytter den ikke (ejer 23/12)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await mockManyAuctions(page, 16);
  await login(page);
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("/auctions?tab=all");
  const keys = () => visibleTable(page).locator("thead th").evaluateAll((heads) => heads.map((head) => (head as HTMLElement).dataset.colKey));
  await expect.poll(() => visibleTable(page).evaluate((table: HTMLTableElement) => [...table.tHead!.rows[0].cells].filter((head) => {
    const box = head.getBoundingClientRect();
    return [box.left + 3, box.right - 3].every((x) => head.contains(document.elementFromPoint(x, box.top + box.height / 2)));
  }).map((head) => head.dataset.colKey))).toEqual(expect.arrayContaining(["name", "watch", "age", "rating", "best_role"]));
  const before = await keys();
  const box = (await visibleTable(page).locator("thead th[data-col-key=highestBid] button").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 14, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await keys()).toEqual(before);
  // Slip lige ved kanten af de faste kolonner: kolonnen lander dér, ikke sidst i tabellen.
  const age = (await visibleTable(page).locator("thead th[data-col-key=age] button").boundingBox())!;
  const edge = (await visibleTable(page).locator("thead th[data-col-key=highestBid]").boundingBox())!;
  await page.mouse.move(age.x + age.width / 2, age.y + age.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x - 3, age.y + age.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await keys()).indexOf("age")).toBeGreaterThan(before.indexOf("potential") - 1);
  const after = await keys();
  expect(after.indexOf("age")).toBeLessThan(after.indexOf("highestBid"));
});

test("tændt på computer: bud og tid i hver sin kolonne, navn fast til venstre, Byd fast til højre, skinnen nederst på skærmen", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  await mockFlag(page, true);
  await mockManyAuctions(page, 40);
  // Opt into all abilities so this test always exercises horizontal scrolling.
  await mockUiPrefs(page, { [PREF_KEY]: "+sprint,+acceleration,+flat,+time_trial,+endurance,+durability,+recovery,+aggression,+tactics,+teamwork,+leadership,+descending,+cobblestone,+positioning" });
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row).toBeVisible();
  await expect(page.locator("[data-auction-row]").filter({ visible: true })).toHaveCount(40);

  const headers = await headerTexts(page);
  expect(headers.slice(0, 2)).toEqual(["Nation", "Rytter"]);
  const price = headers.indexOf("Højeste bud");
  expect(headers.slice(price, price + 3)).toEqual(["Højeste bud", "Status", "Tid tilbage"]);
  expect(headers.at(-1)).toBe("Byd");

  // Sortering går gennem tabellens model: overskriften for den aktive kolonne bærer aria-sort.
  await expect(visibleTable(page).locator("thead th[aria-sort]")).toHaveText(/Tid tilbage/);
  await visibleTable(page).locator("thead th").filter({ hasText: "Højeste bud" }).getByRole("button").click();
  await expect(visibleTable(page).locator("thead th[aria-sort]")).toHaveText(/Højeste bud/);

  const layout = await page.evaluate(() => {
    const table = [...document.querySelectorAll<HTMLTableElement>("table[data-sortable]")].find((t) => t.offsetParent !== null)!;
    const scroller = table.parentElement!;
    const ths = [...table.querySelectorAll<HTMLElement>("thead th")];
    const tr = table.querySelector<HTMLElement>("tbody tr")!;
    const tds = [...tr.children] as HTMLElement[];
    const style = (el: Element) => getComputedStyle(el);
    const rail = document.querySelector<HTMLElement>("[data-table-rail]");
    const controls = [...tds.at(-1)!.querySelectorAll<HTMLElement>("input, button")].filter((el) => el.offsetParent !== null);
    return {
      frame: document.querySelector("[data-table-frame]")?.getAttribute("data-table-frame"),
      scrollY: window.scrollY,
      tableBottomBelowViewport: table.getBoundingClientRect().bottom > window.innerHeight,
      overflowY: style(scroller).overflowY,
      maxHeight: style(scroller).maxHeight,
      wide: scroller.scrollWidth > scroller.clientWidth,
      riderLeft: tds[1].getBoundingClientRect().left - tds[0].getBoundingClientRect().right,
      riderPin: style(tds[1]).position,
      nameTh: { position: style(ths[0]).position, left: style(ths[0]).left },
      nameTd: { position: style(tds[0]).position, left: style(tds[0]).left },
      bidTh: { position: style(ths.at(-1)!).position, right: style(ths.at(-1)!).right },
      bidTd: { position: style(tds.at(-1)!).position, right: style(tds.at(-1)!).right },
      headTop: style(ths[1]).position,
      rowHeight: tr.getBoundingClientRect().height,
      controlHeights: controls.map((el) => Math.round(el.getBoundingClientRect().height)),
      railBottomVsViewport: rail ? Math.round(rail.getBoundingClientRect().bottom - window.innerHeight) : null,
      flagInNation: Boolean(tds[0].querySelector("img, svg, [role='img']")),
    };
  });
  // Navnet og flaget står fast til venstre, Byd til højre (stickyEnd).
  expect(layout.nameTh).toEqual({ position: "sticky", left: "0px" });
  expect(layout.nameTd).toEqual({ position: "sticky", left: "0px" });
  expect(layout.bidTh).toEqual({ position: "sticky", right: "0px" });
  expect(layout.bidTd).toEqual({ position: "sticky", right: "0px" });
  expect(layout.riderLeft).toBeCloseTo(0, 0);
  expect(layout.riderPin).toBe("sticky");
  expect(layout.flagInNation).toBe(true);
  expect(layout.headTop).toBe("sticky");
  // Den faste 240 px-boks styrer ikke længere tabellen: rammen har ingen højdegrænse
  // i page-formen (Chromium), og fallback-boksen måler selv sin top.
  expect(layout.frame).toBe("page");
  expect(layout.overflowY).toBe("clip");
  expect(layout.maxHeight).toBe("none");
  // Tabellen er bredere end rammen og længere end skærmen: skinnen (scrollbaren)
  // står nederst på skærmen, før spilleren har rullet.
  expect(layout.wide).toBe(true);
  expect(layout.scrollY).toBe(0);
  expect(layout.tableBottomBelowViewport).toBe(true);
  expect(layout.railBottomVsViewport).toBe(0);
  // Rækker 33 px, kontroller 26 px (TASTE P25 punkt 4).
  expect(layout.rowHeight).toBeGreaterThanOrEqual(32.5);
  expect(layout.rowHeight).toBeLessThanOrEqual(33.5);
  expect(layout.controlHeights.length).toBeGreaterThanOrEqual(3);
  for (const height of layout.controlHeights) expect(height).toBe(26);

  // Overskriften følger siden: efter rul ned står den øverst på skærmen, og
  // rækkerne ruller ind under den. Skinnen står stadig nederst.
  await page.evaluate(() => window.scrollTo(0, 700));
  await expect.poll(() => page.evaluate(() => {
    const table = [...document.querySelectorAll<HTMLTableElement>("table[data-sortable]")].find((t) => t.offsetParent !== null)!;
    const head = table.querySelector("thead th")!.getBoundingClientRect();
    const firstRow = table.querySelector("tbody tr")!.getBoundingClientRect();
    const rail = document.querySelector("[data-table-rail]")!.getBoundingClientRect();
    return window.scrollY === 700 && Math.round(head.top) === 0 && firstRow.bottom < head.top && Math.round(rail.bottom) === window.innerHeight;
  })).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));

  // Budfelterne flugter ned gennem rækkerne, selv om Byd og Hæv ikke er lige brede.
  const inputLefts = await page.evaluate(() => {
    const table = [...document.querySelectorAll<HTMLTableElement>("table[data-sortable]")].find((t) => t.offsetParent !== null)!;
    return [...table.querySelectorAll<HTMLInputElement>("tbody td:last-child input")].map((input) => Math.round(input.getBoundingClientRect().left));
  });
  expect(inputLefts.length).toBeGreaterThan(1);
  expect(new Set(inputLefts).size).toBe(1);

  // Budgivningen i rækken virker som før.
  await expect(row.getByRole("button", { name: /^(Byd|Hæv)$/ })).toBeVisible();
  await expect(row.getByTestId("auction-more-auction-1")).toBeVisible();
});

test("tændt: det gamle valg på enheden flyttes med, og kolonnearket gemmer på kontoen", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Kolonnearket på computeren.");
  await mockFlag(page, true);
  const prefs = await mockUiPrefs(page);
  await page.addInitScript(([key]) => {
    window.localStorage.setItem("cz-auctions-show-feed", "0");
    // Spilleren havde valgt to evner på enheden, før kontakten blev tændt.
    if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, JSON.stringify(["climbing", "sprint"]));
  }, [LEGACY_KEY]);
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();

  // Kun de to evner fra det gamle valg vises; alle andre kolonner er der stadig.
  const before = await headerTexts(page);
  expect(before.slice(-3)).toEqual(["CLM", "SPR", "Byd"]);
  expect(before).toContain("Status");
  expect(before).toContain("Værdi");
  await page.getByTestId("table-columns-open").click();
  const sheet = page.getByTestId("column-panel");
  await sheet.getByRole("button", { name: /Skjul alle.*Økonomi/ }).click();

  await expect.poll(() => headerTexts(page)).not.toContain("Værdi");
  expect(await headerTexts(page)).not.toContain("Løn");
  // Første ændring skriver hele valget (også det flyttede) til kontoen.
  await expect.poll(() => prefs.puts.length).toBeGreaterThan(0);
  const saved = String(prefs.puts.at(-1)?.[PREF_KEY] ?? "").split(",");
  expect(saved).toEqual(expect.arrayContaining(["value", "salary", "tempo", "punch", "+sprint"]));
  expect(saved).not.toContain("climbing");
  expect(saved).not.toContain("sprint");
  expect(saved).not.toContain("name");
  expect(saved).not.toContain("bid");
  // Det gamle valg bliver liggende, så en slukket kontakt viser det samme som før.
  expect(await page.evaluate((key) => window.localStorage.getItem(key), LEGACY_KEY)).toBe(JSON.stringify(["climbing", "sprint"]));
});

test("slukket: den gamle tabel med samme kolonner som før, og intet hentes fra kontoens kolonnevalg", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  await mockFlag(page, false);
  const prefs = await mockUiPrefs(page, { [PREF_KEY]: "value,salary" });
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();

  await expect(page.locator("[data-table-engine]")).toHaveCount(0);
  await expect(page.locator("[data-table-frame]")).toHaveCount(0);
  const headers = await headerTexts(page);
  expect(headers.slice(0, -1)).toEqual([
    "Nation", "Rytter", "Alder", "Status", "Rating", "Potentiale", "Værdi", "Løn", "Sælger",
    "CLM", "TMP", "PCH", "SPR", "ACC", "FLT", "TT", "END", "DUR", "REC", "AGR", "TAC", "TWK", "LDR", "DSC", "COB", "POS",
  ]);
  // Den faste byd-blok har stadig bud, tid og Byd i én overskrift.
  expect(headers.at(-1)).toMatch(/Højeste bud.*Tid tilbage.*Byd/s);
  expect(headers).toHaveLength(9 + 17 + 1);
  expect(prefs.puts).toHaveLength(0);
});

test("390 px: et valg gemt i den gamle telefonvælger overlever aktivering og genindlæsning", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium");
  await page.setViewportSize({ width: 390, height: 844 });
  await mockFlag(page, false);
  const prefs = await mockUiPrefs(page, { [PREF_KEY]: "value,salary" });
  await mockManyAuctions(page, 2, true);
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(visibleTable(page).locator("tbody tr").first()).toBeVisible();
  expect(await headerTexts(page)).toEqual(["Nation", "Rytter", "Alder", "RatingPotentiale", "Bud · tid", "Byd"]);
  await page.getByTestId("table-columns-open").click();
  const panel = page.getByRole("dialog");
  for (const name of ["Løn", "Værdi"]) await panel.getByRole("button", { name, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => headerTexts(page)).toEqual(["Nation", "Rytter", "Alder", "Værdi", "Løn", "Byd"]);
  const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("cz:table-cols:v2:")));
  const original = await stored();
  const savedHeaders = await headerTexts(page);
  const savedLayout = async () => {
    await page.evaluate(() => document.fonts.ready);
    return visibleTable(page).evaluate(table => ({
      width: table.scrollWidth,
      frame: table.parentElement!.clientWidth,
      columns: [...table.querySelectorAll("th")].map(cell => cell.getBoundingClientRect().width),
    }));
  };
  const before = await savedLayout();
  expect(original.map(([, value]) => JSON.parse(value))).toContainEqual(["salary", "value"]);
  await mockFlag(page, true);
  for (let reload = 0; reload < 2; reload++) {
    await page.reload();
    await expect.poll(() => headerTexts(page)).toEqual(savedHeaders);
    await expect(visibleTable(page).locator("[data-auction-row='auction-9329-1']")).toContainText("1.234.567");
    await expect(page.getByTestId("auction-more-auction-1")).toBeInViewport();
    expect(await stored()).toEqual(original);
    expect(await savedLayout()).toEqual(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  expect(prefs.puts.flatMap(p => Object.keys(p)).filter(k => k.startsWith("table_phone_"))).toEqual([]);
  // Det er stadig samme vælger. Et nyt valg med kontakten tændt virker også efter tilbageskift.
  await page.getByTestId("table-columns-open").click();
  await panel.getByRole("button", { name: "Sælger", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => headerTexts(page)).toEqual(["Nation", "Rytter", "Alder", "Værdi", "Sælger", "Byd"]);
  await mockFlag(page, false);
  await page.reload();
  await expect.poll(() => headerTexts(page)).toEqual(["Nation", "Rytter", "Alder", "Værdi", "Sælger", "Byd"]);
});

test("390 px: samme overskrifter, knapper, 2/5-vælger og mærke over buddet før og efter aktivering", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefonens tabel.");
  await page.setViewportSize({ width: 390, height: 844 });
  await mockFlag(page, false);
  // Valget fra computerens kolonneark må ikke fjerne en af telefonens tre kolonner.
  await mockUiPrefs(page, { [PREF_KEY]: "age,value,salary" });
  await mockManyAuctions(page, 2);
  await login(page);
  await page.goto("/auctions?tab=all");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  await expect(row).toBeVisible();

  const phoneLayout = async () => {
    await expect(row).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByTestId("table-columns-open").getByText("2/5")).toBeVisible();
    const buttons = await page.locator('[data-testid="table-title-bar"] button:visible, [data-testid="table-chip-row"] button:visible')
      .evaluateAll(nodes => nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [node.getAttribute("data-testid"), node.textContent, x, y, width, height];
      }));
    const headers = await headerTexts(page);
    const price = visibleTable(page).locator("[data-auction-row='auction-9329-1'] td").nth(headers.indexOf("Bud · tid"));
    const badge = await price.getByText("Du fører").boundingBox();
    const amount = await price.getByText(/^55[.,\s]?000$/).boundingBox();
    expect(badge!.y + badge!.height).toBeLessThanOrEqual(amount!.y);
    return { headers, buttons, badge, amount };
  };
  const before = await phoneLayout();
  const phoneTable = await visibleTable(page).screenshot();
  expect(before.headers).toEqual(["Nation", "Rytter", "Alder", "RatingPotentiale", "Bud · tid", "Byd"]);
  expect(before.buttons.length).toBeGreaterThan(2);
  await mockFlag(page, true);
  await page.reload();
  expect(await phoneLayout()).toEqual(before);
  expect((await visibleTable(page).screenshot()).equals(phoneTable)).toBe(true);
  await expect.poll(() => page.evaluate(
    () => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth + 1,
  )).toBe(true);
  const more = row.getByTestId("auction-more-auction-1");
  await expect(more).toBeVisible();
  expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await more.click();
  await expect(page.getByTestId("auction-sheet").getByTestId("auction-sheet-bid")).toBeVisible();
});

test("tændt på telefon: sorteringen følger telefonens egne evner, ikke computerens kolonnevalg", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop-chromium", "Telefonens sortering.");
  await mockFlag(page, true);
  // Computerens kolonneark har skjult Klatring og Sprint; telefonen må ikke miste dem.
  await mockUiPrefs(page, { [PREF_KEY]: "climbing,sprint" });
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-auction-row='auction-1']").filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: /^(Filtre|Filters)/ }).filter({ visible: true }).click();
  const sortSelect = page.getByRole("dialog").getByLabel(/Sort by|Sortér efter/);
  const options = await sortSelect.locator("option").allTextContents();
  expect(options).toContain("Klatring");
  expect(options).toContain("Sprint");
  await sortSelect.selectOption("climbing");
  await expect(sortSelect).toHaveValue("climbing");
});

test("tændt i boks-formen (Safari/Firefox) med over 100 auktioner: et indtastet bud går ikke tabt ved rul", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Computerens tabel.");
  // Chromium efterligner Safari/Firefox: uden single-axis-rul vælger tabellen boks-formen.
  await page.addInitScript(() => {
    const original = CSS.supports.bind(CSS);
    CSS.supports = ((...args: [string, string?]) => (String(args[0]).includes("single-axis") ? false : original(...(args as [string])))) as typeof CSS.supports;
  });
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await mockManyAuctions(page, 150);
  await page.addInitScript(() => window.localStorage.setItem("cz-auctions-show-feed", "0"));
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-table-engine=standard] [data-table-frame]").first()).toHaveAttribute("data-table-frame", "box");
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  const input = row.getByRole("textbox");
  await expect(input).toBeVisible();
  await input.fill("987654");
  // Rul tabellen helt ned og op igen: rækken må ikke tegnes forfra uden buddet.
  const scroller = page.locator("[data-table-engine] [data-table-frame] > [role=region]").first();
  // Boksen ruller selv, og listen er lang nok til, at rækkerne virtualiseres.
  expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 1000)).toBe(true);
  for (const top of [4000, 99999]) {
    await scroller.evaluate((el, y) => { el.scrollTop = y; }, top);
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(3000);
    await expect(row).not.toBeInViewport();
  }
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  await expect(row).toBeVisible();
  await expect(input).toBeInViewport();
  await expect(row.getByRole("textbox")).toHaveValue(/987[.,\s]?654/);
});

for (const count of [400, 401]) {
  test(`standard table without override: ${count} rows`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await openRiders(page, { flags: STANDARD_ON, riders: count });
    const table = page.locator("[data-table-engine=standard] table");
    await expect(table).toHaveAttribute("aria-rowcount", String(count + 1));
    const rendered = table.locator("tbody tr[data-row-index]");
    if (count === 400) {
      await expect(rendered).toHaveCount(count);
      await expect(table.locator("[data-virtual-spacer]")).toHaveCount(0);
    } else {
      await expect(table.locator("[data-virtual-spacer]").first()).toBeAttached();
      await expect.poll(() => rendered.count()).toBeLessThan(count);
    }
  });
}

test("Status is sortable and hideable without changing Highest bid", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await mockManyAuctions(page, 3);
  await login(page);
  await page.goto("/auctions?tab=all");
  const table = visibleTable(page);
  const status = table.locator('th[data-col-key="bidStatus"]');
  await expect(status).toBeVisible();
  const index = (await headerTexts(page)).indexOf("Status");
  const cells = table.locator("tbody tr");
  const labels = () => cells.locator(`td:nth-child(${index + 1})`).allTextContents();
  expect(await labels()).toEqual(expect.arrayContaining(["Ingen bud endnu", "Du fører", "Alpine CC"]));
  for (const price of await cells.locator(`td:nth-child(${index})`).allTextContents()) expect(price).toMatch(/^[\d.,\s]+$/);
  for (const direction of ["ascending", "descending"]) {
    await status.getByRole("button").click();
    await expect(status).toHaveAttribute("aria-sort", direction);
    const sorted = ["Alpine CC", "Du fører", "Ingen bud endnu"];
    expect(await labels()).toEqual(direction === "descending" ? sorted.reverse() : sorted);
  }
  await page.getByTestId("table-columns-open").click();
  await page.getByRole("button", { name: "Skjul Status", exact: true }).click();
  await expect(status).toHaveCount(0);
  expect(await headerTexts(page)).toContain("Højeste bud");
});

test("Live bud bliver stående ved siden af listen, når siden ruller (#9329)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Live bud står kun ved siden af tabellen på computeren.");
  await mockFlag(page, true);
  await mockUiPrefs(page);
  await page.setViewportSize({ width: 1440, height: 700 });
  await mockManyAuctions(page, 40, true);
  await login(page);
  await page.goto("/auctions?tab=all");
  await expect(page.locator("[data-table-engine='standard']")).toHaveCount(1);
  await page.getByRole("button", { name: "Live bud" }).click();
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await expect(page.getByTestId("auctions-sidebar-feed")).toBeInViewport({ ratio: 1 });
});
