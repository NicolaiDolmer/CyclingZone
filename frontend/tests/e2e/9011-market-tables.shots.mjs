// #9011: før/efter-billeder af Transfers (Marked) og Auktioner, computer 1440 og
// telefon 390, med røde rammer om det der er ændret. Kører mod en e2e-build
// (samme mocks som Playwright-fixtures), så ingen spillerdata kommer med.
// Potentiale vises som i prod med flaget potential_estimate_display tændt:
// et tal + sikkerhedsord i tooltip, Scout-knap for uscoutede, "Scout igen"
// for fremmede der kan scoutes mere, intet for egne og max-niveau.
//
//   node tests/e2e/9011-market-tables.shots.mjs <baseURL> <outDir> <before|after>

import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const { installNetworkMocks, TEST_TEAM, TEST_USER, json, corsHeaders } = await import(
  pathToFileURL(resolve(__dirname, "fixtures.js")).href
);

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const OUT = resolve(process.argv[3] || resolve(__dirname, "../../../pr-screens"));
const MODE = process.argv[4] === "before" ? "before" : "after";
mkdirSync(OUT, { recursive: true });

const ABILITY_KEYS = ["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression", "tactics"];
function abilities(seed) {
  return Object.fromEntries(ABILITY_KEYS.map((k, i) => [k, 50 + ((seed * 7 + i * 11) % 40)]));
}
const RIVAL = { id: "team-rival-9011", name: "Regression VC" };
const RIVAL2 = { id: "team-north-9011", name: "Northwind Cycling" };
function rider(id, firstname, lastname, nat, birth, value, salary, team, seed, primary = "rouleur") {
  return {
    id, firstname, lastname, nationality_code: nat, birthdate: birth, base_value: value, market_value: value,
    salary, contract_length: 2, contract_end_season: 3, is_u25: false, primary_type: primary, secondary_type: null,
    team_id: team?.id ?? null, team, ...abilities(seed),
  };
}
const R = {
  a: rider("r9011-a", "Tobias", "Lund", "dk", "2001-03-02", 1300000, 90000, RIVAL, 1, "climber"),
  b: rider("r9011-b", "Mathis", "Girard", "fr", "1998-07-11", 980000, 70000, RIVAL2, 2, "sprinter"),
  c: rider("r9011-c", "Jonas", "Vermeer", "nl", "2003-01-20", 640000, 45000, RIVAL, 3, "puncheur"),
  d: rider("r9011-d", "Sander", "Vik", "no", "1999-05-05", 700000, 52000, { id: TEST_TEAM.id, name: TEST_TEAM.name }, 4, "rouleur"),
  e: rider("r9011-e", "Lucas", "Moreno", "es", "2000-09-14", 1150000, 81000, null, 5, "time_trialist"),
};
// Potentiale i prod-tilstand (flag tændt): tal + ord, eller skjult.
const ESTIMATES = {
  "r9011-a": { level: 1, potentialView: { hidden: false, value: 78, certainty: "unsure", previousValue: null, previousCertainty: null, changedAt: null } },
  "r9011-b": { level: 3, potentialView: { hidden: false, value: 71, certainty: "sure", previousValue: null, previousCertainty: null, changedAt: null } },
  "r9011-c": { hidden: true, level: 0, potentialView: { hidden: true, reason: "unscouted" } },
  "r9011-d": { level: 3, potentialView: { hidden: false, value: 74, certainty: "sure", previousValue: null, previousCertainty: null, changedAt: null } },
  "r9011-e": { hidden: true, level: 0, potentialView: { hidden: true, reason: "unscouted" } },
};
// Fast fixtur-tidspunkt + frosset browserur (Codex #9147, AGENTS 16): samme
// nedtællinger og datoer i hver kørsel og i før/efter-billeder.
const FIXTURE_NOW = "2026-12-04T12:00:00.000Z";
const now = Date.parse(FIXTURE_NOW);
const hrs = (h) => new Date(now + h * 3600000).toISOString();
const LISTINGS = [
  { id: "l9011-a", rider: R.a, asking_price: 1250000, seller: RIVAL, created_at: hrs(-30) },
  // Auto-accept (#8016): køberen ser auto-prisen (ejer 4/12).
  { id: "l9011-b", rider: R.b, asking_price: 1100000, auto_accept_price: 1000000, seller: RIVAL2, created_at: hrs(-50) },
  { id: "l9011-c", rider: R.c, asking_price: 600000, seller: RIVAL, created_at: hrs(-8) },
  { id: "l9011-d", rider: R.d, asking_price: 720000, seller: { id: TEST_TEAM.id, name: TEST_TEAM.name }, created_at: hrs(-3) },
];
function auction(id, r, seller, price, endH, bidder, extra = {}) {
  return {
    id, rider_id: r.id, rider: r, seller_team_id: seller?.id ?? null, seller, seller_team: seller,
    starting_price: Math.round(price * 0.6), current_price: price, min_increment: 5000,
    calculated_end: hrs(endH), status: "active", is_guaranteed_sale: !seller, is_youth: false,
    current_bidder_id: bidder?.id ?? null, current_bidder: bidder ?? null, ...extra,
  };
}
const ME = { id: TEST_TEAM.id, name: TEST_TEAM.name };
const AUCTIONS = [
  auction("a9011-a", R.a, RIVAL, 1340000, 0.6, ME, { myHighestBid: 1340000 }),
  auction("a9011-b", R.b, RIVAL2, 1020000, 1.5, RIVAL, { myHighestBid: 990000 }),
  auction("a9011-c", R.c, RIVAL, 610000, 5, null),
  auction("a9011-e", R.e, null, 880000, 26, RIVAL2),
];

async function install(page) {
  await installNetworkMocks(page);
  const ok = (route, body) => (route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, body));
  await page.route("**/api/transfers", (route) => ok(route, LISTINGS));
  await page.route("**/api/transfers/swaps", (route) => ok(route, { sent: [], received: [] }));
  await page.route("**/rest/v1/auctions*", (route) => {
    const url = route.request().url();
    if (url.includes("status=eq.completed")) return ok(route, []);
    return ok(route, AUCTIONS);
  });
  const flags = { potential_estimate_display: true, auto_accept_enabled: true };
  await page.route("**/api/feature-flags*", (route) => ok(route, { ...flags, flags }));
  await page.route("**/api/market/auto-accept-config", (route) => ok(route, { weekday_open_hour: 0, weekday_close_hour: 24, weekend_open_hour: 0, weekend_close_hour: 24 }));
  // Eget autobud på Tobias Lund (ejer 4/12: autobud skal være let at se og sætte).
  await page.route("**/rest/v1/auction_proxy_bids*", (route) => ok(route, [{ auction_id: "a9011-a", max_amount: 1600000 }]));
  await page.route("**/api/scouting/estimates", (route) => {
    let ids = [];
    try { ids = JSON.parse(route.request().postData() || "{}").riderIds || []; } catch { /* tom */ }
    const estimates = {};
    for (const id of ids) if (ESTIMATES[id]) estimates[id] = ESTIMATES[id];
    return ok(route, { teamId: TEST_TEAM.id, maxLevel: 3, estimates });
  });
}

async function login(page) {
  await page.goto(`${BASE}/login`);
  await page.getByPlaceholder("din@email.dk").fill(TEST_USER.email);
  await page.locator("#auth-password").fill("playwright-password");
  await page.getByRole("button", { name: "Log ind" }).click();
  await page.waitForURL(/\/dashboard$/);
}

// Røde rammer om elementer (union af deres bokse), med en kort etiket.
async function frame(page, boxes) {
  await page.evaluate((list) => {
    document.querySelectorAll("[data-shot-frame]").forEach((n) => n.remove());
    for (const { selector, label, all } of list) {
      const nodes = [...document.querySelectorAll(selector)].filter((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const pick = all ? nodes : nodes.slice(0, 1);
      if (pick.length === 0) continue;
      const rects = pick.map((n) => n.getBoundingClientRect());
      const x1 = Math.min(...rects.map((r) => r.left)), y1 = Math.min(...rects.map((r) => r.top));
      const x2 = Math.max(...rects.map((r) => r.right)), y2 = Math.max(...rects.map((r) => r.bottom));
      const box = document.createElement("div");
      box.setAttribute("data-shot-frame", "");
      box.style.cssText = `position:absolute;left:${x1 + scrollX - 3}px;top:${y1 + scrollY - 3}px;width:${x2 - x1 + 6}px;height:${y2 - y1 + 6}px;border:3px solid #e11d2a;border-radius:6px;z-index:99999;pointer-events:none`;
      if (label) {
        const tag = document.createElement("span");
        tag.textContent = label;
        tag.style.cssText = "position:absolute;top:-22px;left:-3px;background:#e11d2a;color:#fff;font:600 12px/18px sans-serif;padding:1px 6px;border-radius:4px;white-space:nowrap";
        box.appendChild(tag);
      }
      document.body.appendChild(box);
    }
  }, boxes);
}

async function shoot(browser, { path, width, height, name, frames, afterLoad, crops }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: "da-DK" });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await page.addInitScript(() => {
    localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, decidedAt: "2026-01-01T00:00:00.000Z" }));
    localStorage.setItem("cz-auctions-show-feed", "0");
  });
  await install(page);
  await login(page);
  await page.goto(`${BASE}${path}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(800);
  if (afterLoad) await afterLoad(page);
  await frame(page, frames);
  const file = resolve(OUT, `9011-${MODE}-${name}-${width}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(file);
  // Udsnit pr. afvigelse (ejer 4/12: ét spørgsmål ad gangen, hvert med sit billede).
  for (const c of crops ?? []) {
    const box = await page.evaluate(({ selector, pad }) => {
      const nodes = [...document.querySelectorAll(selector)].filter((n) => n.getBoundingClientRect().width > 0);
      if (nodes.length === 0) return null;
      const rs = nodes.map((n) => n.getBoundingClientRect());
      const x = Math.max(0, Math.min(...rs.map((r) => r.left)) - pad), y = Math.max(0, Math.min(...rs.map((r) => r.top)) - pad);
      return { x, y, width: Math.min(innerWidth - x, Math.max(...rs.map((r) => r.right)) - x + pad), height: Math.min(innerHeight - y, Math.max(...rs.map((r) => r.bottom)) - y + pad) };
    }, { selector: c.selector, pad: c.pad ?? 28 });
    if (!box) { console.log(`MISSING crop ${c.name}`); continue; }
    const cropFile = resolve(OUT, "afvigelser", `9011-${c.name}.png`);
    mkdirSync(dirname(cropFile), { recursive: true });
    await page.screenshot({ path: cropFile, clip: box });
    console.log(cropFile);
  }
  await context.close();
}

const browser = await chromium.launch();
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const after = MODE === "after";
const openFirst = (sel, n = 0) => async (page) => { await page.locator(sel).nth(n).evaluate((el) => el.click()); await page.waitForTimeout(600); };

await shoot(browser, {
  ...desktop, name: "transfers", path: "/transfers?tab=market",
  frames: after
    ? [
      { selector: "[data-testid='table-title-bar']", label: "Én titellinje" },
      { selector: "[data-testid^='market-auto-price-']", label: "Auto-pris synlig for køber", all: true },
      { selector: "table[data-sortable] thead th:nth-last-child(-n+16)", label: "15 evner + handling", all: true },
    ]
    : [{ selector: "main table", label: "Gammel tabel" }],
  crops: after ? [
    { name: "afv-13-marker-alle-i-taellelinjen", selector: "[data-testid='market-select-all']", pad: 60 },
  ] : [],
});
await shoot(browser, {
  ...phone, name: "transfers", path: "/transfers?tab=market",
  frames: after
    ? [
      { selector: "[data-testid='table-chip-row']", label: "Chips" },
      { selector: "main table tbody tr:first-child td:nth-child(2)", label: "Fuldt navn" },
      { selector: "[data-testid^='market-auto-price-']", label: "Auto-pris", all: true },
      { selector: "[data-testid^='market-more-']", label: "···", all: true },
    ]
    : [{ selector: "main table", label: "Gammel tabel" }],
  crops: after ? [
    { name: "afv-03-chips-skjules-ikke-ved-scroll", selector: "[data-testid='table-chip-row']" },
    { name: "afv-04-nation-som-flagkolonne", selector: "main table tbody tr:nth-child(-n+2) td:nth-child(-n+2)" },
    { name: "afv-08-kompakt-scout-igen-lup", selector: "main table tbody tr:nth-child(3)" },
  ] : [],
});
if (after) {
  await shoot(browser, {
    ...phone, name: "transfers-sheet", path: "/transfers?tab=market",
    afterLoad: openFirst("[data-testid^='market-more-']", 3),
    frames: [{ selector: "[data-testid='market-listing-sheet']", label: "Bundark: auto-pris for køber" }],
  });
  await shoot(browser, {
    ...phone, name: "transfers-filtersheet", path: "/transfers?tab=market",
    afterLoad: openFirst("[data-testid='table-chip-row'] button", 0),
    frames: [{ selector: "[role='dialog']", label: "Filtre: sortering, land, type" }],
    crops: [{ name: "afv-14-sortering-i-filterarket-telefon", selector: "[role='dialog']", pad: 0 }],
  });
}
await shoot(browser, {
  ...desktop, name: "auctions", path: "/auctions?tab=all",
  frames: after
    ? [
      { selector: "[data-testid='auction-toggle-wishlist'], [data-testid='auction-toggle-hide-outbid']", label: "Ønskeliste · Mine bud · Skjul overbudte", all: true },
      { selector: "table[data-sortable] thead th:last-child, table[data-sortable] tbody td:last-child", label: "Byd-blok: + Autobud, autobud-status, afvigelse", all: true },
    ]
    : [{ selector: ".auction-bid-cell", label: "Gammel byd-kolonne", all: true }],
  crops: after ? [
    { name: "afv-01-byd-blok-autobud-og-mere", selector: "table[data-sortable] tbody tr:nth-child(-n+2) td:last-child" },
    { name: "afv-02-maerker-under-navnet", selector: "table[data-sortable] tbody tr:nth-child(-n+3) td:nth-child(-n+2)" },
    { name: "afv-06-skjul-overbudte-chip", selector: "[data-testid='auction-toggle-wishlist'], [data-testid='auction-toggle-hide-outbid']" },
  ] : [],
});
await shoot(browser, {
  ...phone, name: "auctions", path: "/auctions?tab=all",
  frames: after
    ? [
      { selector: "[data-testid='table-chip-row']", label: "Chips" },
      { selector: "main table tbody tr td:nth-child(2)", label: "Fulde navne + fører", all: true },
      { selector: "[data-testid^='auction-more-']", label: "···", all: true },
    ]
    : [{ selector: "[data-auction-row]", label: "Gamle kort", all: true }],
  crops: after ? [
    { name: "afv-07-bud-paa-telefon-via-ark", selector: "main table tbody tr:nth-child(-n+2)" },
    { name: "afv-12-sektioner-som-raekketoner", selector: "main table tbody tr:nth-child(-n+3)" },
  ] : [],
});
if (after) {
  await shoot(browser, {
    ...phone, name: "auctions-sheet", path: "/auctions?tab=all",
    afterLoad: openFirst("[data-testid^='auction-more-']", 0),
    frames: [{ selector: "[data-testid='auction-sheet']", label: "Bundark: autobud under Byd, mærker, type, popularitet" }],
    crops: [
      { name: "afv-05-type-popularitet-kontrakt-i-arket", selector: "[data-testid='auction-sheet'] dl", pad: 12 },
      { name: "afv-09-oenskeliste-stjerne-i-arket", selector: "[data-testid='auction-sheet'] > p:first-child", pad: 12 },
    ],
  });
  await shoot(browser, {
    ...desktop, name: "auctions-autobud", path: "/auctions?tab=all",
    afterLoad: openFirst("[data-testid^='auction-proxy-']", 1),
    frames: [{ selector: "[data-testid='auction-sheet-proxy']", label: "Autobud klar efter ét klik" }],
  });
}
await browser.close();
