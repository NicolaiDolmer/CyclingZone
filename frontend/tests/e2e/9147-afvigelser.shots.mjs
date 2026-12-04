// #9147: ét FØR/EFTER-billede pr. afvigelse (main mod PR-branchen), computer
// 1440 eller telefon 390, med røde rammer og en kort anbefaling. Samme mocks
// som 9011-market-tables.shots.mjs, så ingen spillerdata kommer med.

import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const { installNetworkMocks, TEST_TEAM, TEST_USER, json, corsHeaders } = await import(
  pathToFileURL(resolve(__dirname, "fixtures.js")).href
);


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
const now = Date.now();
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


// Kørsel: node tests/e2e/9147-afvigelser.shots.mjs <mainURL> <prURL> [outDir]
// Begge URL'er er e2e-builds (VITE_E2E=1) af hhv. main og PR-branchen.
const MAIN = process.argv[2];
const PR = process.argv[3];
const DEST = resolve(process.argv[4] || resolve(__dirname, "../../../artifacts/9147"));
mkdirSync(DEST, { recursive: true });

// Røde rammer (union af de fundne elementers bokse) med en kort etiket.
// "a || b" prøver flere selektorer; "text=Foo" finder elementer hvis tekst
// starter med Foo (main-siden har ikke altid test-id'er).
async function frame(page, list, color = "#e11d2a") {
  await page.evaluate(({ list, color }) => {
    document.querySelectorAll("[data-shot-frame]").forEach((n) => n.remove());
    const find = (sel) => {
      // "col=Værdi": hele kolonnen under overskriften, der starter med teksten.
      if (sel.startsWith("col=")) {
        const want = sel.slice(4).toLowerCase();
        const th = [...document.querySelectorAll("main table th")].find((n) => (n.textContent || "").trim().toLowerCase().startsWith(want));
        if (!th) return [];
        const table = th.closest("table");
        return [th, ...[...table.querySelectorAll("tbody tr")].map((tr) => tr.children[th.cellIndex]).filter(Boolean)];
      }
      if (sel.startsWith("text=")) {
        const want = sel.slice(5).toLowerCase();
        return [...document.querySelectorAll("button, label, span, p, summary")]
          .filter((n) => (n.textContent || "").trim().toLowerCase().startsWith(want) && n.children.length <= 3);
      }
      try { return [...document.querySelectorAll(sel)]; } catch { return []; }
    };
    for (const { selector, label, labelBelow } of list) {
      // "sel#1" = kun det første synlige element for den selektor.
      const visible = (n) => {
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
      };
      const nodes = selector.split(" || ").flatMap((part) => {
        const firstOnly = part.endsWith("#1");
        const hits = find(firstOnly ? part.slice(0, -2) : part).filter(visible);
        return firstOnly ? hits.slice(0, 1) : hits;
      });
      if (nodes.length === 0) { console.log(`MISSING ${selector}`); continue; }
      const rs = nodes.map((n) => n.getBoundingClientRect());
      const x1 = Math.max(4, Math.min(...rs.map((r) => r.left))), y1 = Math.max(4, Math.min(...rs.map((r) => r.top)));
      const x2 = Math.min(innerWidth - 4, Math.max(...rs.map((r) => r.right))), y2 = Math.min(innerHeight - 4, Math.max(...rs.map((r) => r.bottom)));
      const box = document.createElement("div");
      box.setAttribute("data-shot-frame", "");
      box.style.cssText = `position:fixed;left:${x1 - 3}px;top:${y1 - 3}px;width:${x2 - x1 + 6}px;height:${y2 - y1 + 6}px;border:3px solid ${color};border-radius:6px;z-index:2147483647;pointer-events:none`;
      if (label) {
        const tag = document.createElement("span");
        tag.textContent = label;
        tag.style.cssText = `position:absolute;${!labelBelow && y1 > 30 ? "top:-22px" : "bottom:-22px"};left:-3px;background:${color};color:#fff;font:600 12px/18px sans-serif;padding:1px 6px;border-radius:4px;white-space:nowrap`;
        box.appendChild(tag);
      }
      document.body.appendChild(box);
    }
  }, { list, color });
}

async function capture(browser, base, { width, height, path, load, frames, feed = false }) {
  // Telefon = touch (pointer: coarse), som ejerens Android: skjulte sorteringspile fylder ikke.
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: "da-DK", ...(width < 500 ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.text().startsWith("MISSING")) console.log(`  ${base === MAIN ? "før" : "efter"}: ${m.text()}`); });
  await page.addInitScript((feed) => {
    localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, decidedAt: "2026-01-01T00:00:00.000Z" }));
    // Live-feeden er til som standard for spillerne; "feed: true" viser den.
    localStorage.setItem("cz-auctions-show-feed", feed ? "1" : "0");
  }, feed);
  await install(page);
  // Egne bud (Tobias fører jeg, Mathis er jeg overbudt på), så "overbudt"-
  // tilstanden findes på begge sider.
  await page.route("**/rest/v1/auction_bids*", (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    const url = decodeURIComponent(route.request().url());
    return json(route, url.includes("bid_time") ? [] : [{ auction_id: "a9011-a", amount: 1340000 }, { auction_id: "a9011-b", amount: 990000 }]);
  });
  await page.goto(`${base}/login`);
  await page.getByPlaceholder("din@email.dk").fill(TEST_USER.email);
  await page.locator("#auth-password").fill("playwright-password");
  await page.getByRole("button", { name: "Log ind" }).click();
  await page.waitForURL(/\/dashboard$/);
  await page.goto(`${base}${path}`);
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(800);
  if (load) await load(page).catch((e) => console.log(`  load fejlede: ${e.message.split("\n")[0]}`));
  if (process.env.ROWS) {
    const ws = await page.evaluate(() => { const t = document.querySelector("main table"); const tr = t?.querySelector("tbody tr"); return t ? `tabel ${Math.round(t.getBoundingClientRect().width)} i ${Math.round(t.parentElement.getBoundingClientRect().width)}; celler ${[...(tr?.children ?? [])].map((c) => Math.round(c.getBoundingClientRect().width)).join("/")}; padding ${[...(tr?.children ?? [])].map((c) => getComputedStyle(c).paddingLeft).join("/")}; indhold-bredder ${[...(tr?.children ?? [])].map((c) => Math.round(Math.max(0, ...[...c.children].map((e) => e.getBoundingClientRect().width)))).join("/")}; indhold-højder ${[...(tr?.children ?? [])].map((c) => Math.round(Math.max(0, ...[...c.querySelectorAll("*")].map((e) => e.getBoundingClientRect().height)))).join("/")}` : ""; });
    console.log(`  ${base === MAIN ? "før" : "efter"} bredde: ${ws}`);
    const hs = await page.evaluate(() => [...document.querySelectorAll("main table tbody tr")].filter((tr) => tr.getBoundingClientRect().height > 0).map((tr) => Math.round(tr.getBoundingClientRect().height)));
    console.log(`  ${base === MAIN ? "før" : "efter"} rækkehøjder: ${hs.join(", ")}`);
  }
  await frame(page, frames);
  const buf = await page.screenshot({ fullPage: false });
  await context.close();
  return buf.toString("base64");
}

const click = (sel, n = 0) => async (page) => { await page.locator(sel).nth(n).evaluate((el) => el.click()); await page.waitForTimeout(600); };
const intoView = (sel) => async (page) => { await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: "center" }), sel); await page.waitForTimeout(300); };
const D = { width: 1440, height: 900 };
const P = { width: 390, height: 844 };
const P375 = { width: 375, height: 812 };

// Hver post: id, titel, hvad der er ændret, anbefaling, og før/efter-opsætning.
const ITEMS = [
  {
    id: "auto-pris", size: D, path: "/transfers?tab=market",
    title: "Nyt (ejer 4/12, #9162): auto-pris som egen kolonne, sorterbar",
    change: "Køberen ser auto-prisen i sin egen kolonne på computer og kan sortere på den. Telefon: auto-prisen står under prisen som før.",
    rec: "Klar til go: ejerens eget ønske, bygget som beskrevet.",
    before: { frames: [{ selector: "main table thead th:nth-child(8) || main table tbody td:nth-child(8)", label: "Kun udbudspris" }] },
    after: { frames: [{ selector: "table[data-sortable] thead th:nth-child(11) || table[data-sortable] tbody td:nth-child(11)", label: "Auto-pris-kolonne" }] },
  },
  {
    id: "auto-pris-filter", size: P, path: "/transfers?tab=market",
    title: "Nyt (#9162): filter 'Har auto-pris' og auto-pris min-max",
    change: "Filterarket får en til/fra-knap 'Har auto-pris' og et beløbsinterval for auto-prisen. Kun synligt, når auto-accept er tændt.",
    rec: "Klar til go.",
    before: { frames: [{ selector: "text=Flere filtre", label: "Intet auto-pris-filter" }] },
    after: {
      load: async (page) => { await click("[data-testid='table-chip-row'] button")(page); await intoView("[data-testid='filter-auto-price-min']")(page); },
      frames: [{ selector: "[data-testid^='filter-auto-price']", label: "Auto-pris min-max" }, { selector: "text=Har auto-pris", label: "Har auto-pris" }],
    },
  },
  {
    id: "rettet-bedste-rolle", size: D, path: "/auctions?tab=all",
    title: "Rettet: bedste rolle står igen ved rating på Auktioner",
    change: "Før stod bedste rolle ved OVR-tallet (længere ude i tabellen, her rullet frem). Nu står den igen ved rating, som i rytterdatabasen.",
    rec: "Klar til go (genskaber det, der var der).",
    before: { load: async (page) => { await page.evaluate(() => { const t = document.querySelector("main table"); let el = t?.parentElement; while (el && el.scrollWidth <= el.clientWidth) el = el.parentElement; if (el) el.scrollLeft = 520; }); await page.waitForTimeout(300); }, frames: [{ selector: "main table tbody td:nth-child(11)", label: "OVR + bedste rolle" }] },
    after: { frames: [{ selector: "col=Rating", label: "Rating + bedste rolle" }] },
  },
  {
    id: "afv-01", size: D, path: "/auctions?tab=all",
    title: "afv-01 (ejer 4/12): lave rækker, buddet på én linje",
    change: "Rækkehøjde målt i alle rækker: Auktioner 46 px før, 43 px nu. Transfers 61 px før, 45 px nu. Buddet står på én linje med ét kort mærke: Du fører, Overbudt, førerens navn eller 'Ingen bud endnu'. 'x% over/under' og autobud-loftet står i tooltip og i arket (···). Sælger står på én linje.",
    rec: "Bygget efter ejerens svar: byd-blokken bliver, rækkerne er lavere end før.",
    before: { frames: [{ selector: ".auction-bid-cell", label: "Før: byd-kolonne, 46 px" }] },
    after: { frames: [{ selector: "table[data-sortable] tbody tr:nth-child(-n+4) td:last-child > *", label: "Efter: én linje, 43 px" }] },
  },
  {
    id: "afv-02", size: D, path: "/auctions?tab=all",
    title: "afv-02 (ejer 4/12): mærker i egen Status-kolonne, navnecellen kun navn",
    change: "U25 og de andre mærker står i en smal Status-kolonne ved Alder, aldrig i navnecellen (låst regel 17/11). Transfers: 'Dit opslag' er en tone på rækken, og markeringsfeltet har sin egen smalle kolonne på computeren (på telefon vælges opslaget i arket).",
    rec: "Bygget efter ejerens beslutning.",
    before: { frames: [{ selector: "col=Status", label: "Status-kolonne" }] },
    after: { frames: [{ selector: "col=Status", label: "Status-kolonne" }, { selector: "col=Rytter", label: "Kun navnet" }] },
  },
  {
    id: "afv-03", size: P, path: "/transfers?tab=market",
    title: "afv-03: telefonens chip-række bliver stående",
    change: "Før: søgefelt, tre vælgere og sortering fyldte toppen. Nu: én chip-række (Filtre N, Gemte filtre), som ikke skjules ved scroll.",
    rec: "Behold. Listen starter højere oppe, og filtrene er ét tryk væk.",
    before: { frames: [{ selector: "main input[placeholder] || main select", label: "Før: felter i toppen" }] },
    after: { frames: [{ selector: "[data-testid='table-chip-row']", label: "Chip-række" }] },
  },
  {
    id: "afv-04", size: D, path: "/auctions?tab=all",
    title: "afv-04: nation som flag-kolonne uden landekode",
    change: "Før: flag + kode (DEN). Nu: kun flaget i en smal kolonne, som i rytterdatabasen.",
    rec: "Behold. Samme som rytterdatabasen.",
    before: { frames: [{ selector: "main table tbody td:nth-child(2) || main table thead th:nth-child(2)", label: "Flag + kode" }] },
    after: { frames: [{ selector: "table[data-sortable] tbody td:first-child", label: "Kun flag" }] },
  },
  {
    id: "afv-05", size: P, path: "/auctions?tab=all",
    title: "afv-05: roller, værdi, løn og sælger står i arket på telefon",
    change: "Før: kortet viste bud, vurdering, løn, sælger og roller. Nu: rækken viser rating/potentiale og bud; resten (også bedste rolle ved rating) står i arket (···).",
    rec: "Behold. Rækken bliver kort, og alt findes ét tryk væk.",
    before: { frames: [{ selector: "[data-auction-row]", label: "Før: alt i kortet" }] },
    after: { load: click("[data-testid^='auction-more-']"), frames: [{ selector: "[data-testid='auction-sheet'] dl", label: "Efter: i arket" }] },
  },
  {
    id: "afv-06", size: D, path: "/auctions?tab=my-situation",
    title: "afv-06: 'Skjul overbudte' i stedet for skjul pr. auktion (#4262)",
    change: "Før: et lille X på hver overbudt auktion under Mine auktioner. Nu: én knap, Skjul overbudte, der skjuler dem alle.",
    rec: "Behold. Én knap i stedet for et X pr. række; buddene står uændret.",
    before: { frames: [{ selector: "main button[aria-label*='kjul'] || main button[title*='kjul']", label: "X pr. auktion" }] },
    after: { frames: [{ selector: "[data-testid='auction-toggle-hide-outbid']", label: "Skjul overbudte" }] },
  },
  {
    id: "afv-07", size: P, path: "/auctions?tab=all",
    title: "afv-07: bud på telefon gives via arket",
    change: "Før: byd-felt i hvert kort. Nu: ··· i rækken åbner arket med Byd og autobud.",
    rec: "Behold. Rækken har plads til fulde navne og føreren.",
    before: { load: intoView("[data-auction-row] input"), frames: [{ selector: "[data-auction-row] input", label: "Byd i kortet" }] },
    after: { frames: [{ selector: "[data-testid^='auction-more-']", label: "··· åbner arket" }] },
  },
  {
    id: "afv-08", size: P, path: "/transfers?tab=market",
    title: "afv-08: kompakt Scout igen (lup) på telefon",
    change: "'Scout igen' vises som potentialet + en lup-knap, så kolonnen holder sig smal.",
    rec: "Behold. Samme handling, mindre plads.",
    before: { frames: [{ selector: "main table", label: "Før: intet potentiale i listen" }] },
    after: { frames: [{ selector: "main table tbody tr:nth-child(3) td:nth-child(4)", label: "78 + lup" }] },
  },
  {
    id: "afv-09", size: P, path: "/auctions?tab=all",
    title: "afv-09: ønskeliste-stjernen står i arket på telefon",
    change: "Før: stjerne i kortet. Nu: stjernen står ved navnet øverst i arket.",
    rec: "Behold. Rækken holdes ren; stjernen er ét tryk væk.",
    before: { frames: [{ selector: "[data-auction-row] button[title*='nske']", label: "Stjerne i kortet" }] },
    after: { load: click("[data-testid^='auction-more-']"), frames: [{ selector: "[data-testid='auction-sheet'] > p:first-child", label: "Stjerne i arket" }, { selector: "[data-testid='sheet-top-abilities']", label: "Fulde evnenavne", labelBelow: true }, { selector: "[data-testid='auction-sheet'] [data-best-role]", label: "Fuld rolle" }] },
  },
  {
    id: "afv-12", size: P, path: "/auctions?tab=my-situation",
    title: "afv-12: sektioner vises som rækketoner",
    change: "Før: kort i sektioner. Nu: én liste, hvor føring er grøn og overbudt er rød.",
    rec: "Behold. Samme oplysning, mindre rullen.",
    before: { frames: [{ selector: "[data-auction-row]", label: "Kort" }] },
    after: { frames: [{ selector: "main table tbody tr:nth-child(-n+3)", label: "Rækketoner" }] },
  },
  {
    id: "afv-13", size: P, path: "/transfers?tab=market",
    title: "afv-13: 'Markér alle' står i tællelinjen",
    change: "Før: en stor knap over tabellen og et felt i hver række. Nu: et stille link under tabellen ved 'Viser X af Y'. Ét opslag vælges i arket (···), så rækken kun viser navnet.",
    rec: "Behold. Bruges sjældent, så det behøver ikke en stor knap.",
    before: { frames: [{ selector: "text=Markér alle", label: "Før: stor knap" }] },
    after: { load: intoView("[data-testid='market-select-all']"), frames: [{ selector: "[data-testid='market-select-all']", label: "Efter: i tællelinjen", labelBelow: true }] },
  },
  {
    id: "afv-19", size: P, path: "/transfers?tab=market",
    title: "afv-19 (ejer 4/12): telefonen vælger ét opslag i arket",
    change: "Før: et felt foran navnet i hver række. Nu: rækken viser kun navnet; i arket (···) står 'Vælg til prisændring på flere opslag'. 'Dit opslag' er en tone på rækken.",
    rec: "Bygget efter ejerens regel om, at navnecellen kun viser navnet.",
    before: { frames: [{ selector: "main input[type=checkbox]#1", label: "Felt i rækken" }] },
    after: { load: click("[data-own-listing] [data-testid^='market-more-'], [data-own-listing] button[aria-haspopup]"), frames: [{ selector: "[data-testid^='sheet-bulk-select-']", label: "Vælg i arket", labelBelow: true }] },
  },
  {
    id: "afv-14", size: P, path: "/transfers?tab=market",
    title: "afv-14: sortering ligger i filterarket på telefon",
    change: "Før: 'Sortér efter' over listen. Nu: øverst i Filtre-arket med samme overskrift, og kolonneoverskrifterne kan stadig trykkes.",
    rec: "Behold. Frigør plads over listen.",
    before: { frames: [{ selector: "text=Sortér efter", label: "Sortér efter" }] },
    after: { load: click("[data-testid='table-chip-row'] button"), frames: [{ selector: "[role='dialog'] div.sm\\:hidden", label: "Sortér efter (øverst i arket)", labelBelow: true }] },
  },
  {
    id: "afv-15", size: D, path: "/auctions?tab=all",
    title: "afv-15 (besluttet 4/12: Flyt Sælger): Værdi står fremme ved 1440",
    change: "Byd-blokken er 516 px bred. Med wireframets rækkefølge lå Værdi under den. Nu står Sælger lige før evnerne (som før), så rækkefølgen er Rytter, Alder, Rating, Potentiale, Værdi, Løn, Sælger.",
    rec: "Bygget efter ejerens valg: Sælger står lige før evnerne, som før. Værdi står fremme foran byd-blokken.",
    before: { frames: [{ selector: "main table thead th:nth-child(7) || main table tbody td:nth-child(7)", label: "Værdi synlig" }] },
    after: { frames: [{ selector: "col=Værdi", label: "Værdi synlig", labelBelow: true }] },
  },
  {
    id: "afv-16", size: P, path: "/transfers?tab=market",
    title: "afv-16: Transfers-telefon i dag (grundlag for variant A og B)",
    change: "Rækker 67 px (før 89 px). Navnecellen viser kun navnet; 'Dit opslag' er en tone på rækken, og opslaget vælges i arket (···) eller med 'Markér alle'. Værdi og 'x% over/under' står i arket.",
    rec: "Ejeren vil have Værdi fremme: vælg variant A eller B.",
    before: { frames: [{ selector: "col=Værdi", label: "Værdi-kolonne" }] },
    after: { frames: [{ selector: "main table tbody tr:nth-child(-n+3) td:nth-child(5)", label: "Pris, én linje" }, { selector: "[data-testid='table-title-bar'] button[aria-haspopup]", label: "Kolonnevalg" }] },
  },
  {
    id: "afv-17", size: P, path: "/auctions?tab=all",
    title: "afv-17 (besluttet 4/12: ja): fem stærkeste evner i arket",
    change: "Før: auktionskortet viste fem evner. Nu: arket (···) viser rytterens fem stærkeste evner; fuldt navn i tooltip. Rækken holdes kort.",
    rec: "Bygget efter ejerens ja: arket viser de fem stærkeste evner, som det gamle kort. Rækken forbliver kort.",
    before: { load: intoView("[data-auction-row] input"), frames: [{ selector: "text=Klatring#1 || text=Enkelt#1", label: "Evner i kortet" }] },
    after: { load: click("[data-testid^='auction-more-']"), frames: [{ selector: "[data-testid='sheet-top-abilities']", label: "Fem stærkeste evner", labelBelow: true }] },
  },
  {
    id: "afv-18", size: P, path: "/auctions?tab=all",
    title: "afv-18 (ejer 4/12): 'Skriv til modparten' er fjernet fra auktioner",
    change: "Før: auktionskortet havde 'Skriv til modparten' (besked til sælgeren, #3200). Nu: hverken række, ark eller computerens række har den. Transfers beholder knappen.",
    rec: "Bygget efter ejerens beslutning: en besked giver ingen mening i en auktion.",
    before: { load: intoView("[data-auction-row] input"), frames: [{ selector: "text=Skriv til modparten#1", label: "Besked til sælger" }] },
    after: { load: click("[data-testid^='auction-more-']"), frames: [{ selector: "[data-testid='auction-open-profile']", label: "Ingen besked-knap herunder" }] },
  },
  {
    id: "afv-20", size: D, path: "/auctions?tab=all", feed: true,
    title: "afv-20 variant 1: 1440 px med live-feed, fuld byd-blok",
    change: "Live-feeden er til som standard, så tabellen har ca. 870 px. Med den fulde byd-blok er der kun plads til Alder, Status og en del af Rating; Potentiale, Værdi og evnerne skal rulles frem i en smal stribe.",
    rec: "Byd-feltet står i rækken, men resten af rækken er svær at læse. Jeg anbefaler variant 2.",
    before: { frames: [] },
    after: { frames: [{ selector: "table[data-sortable] tbody tr:nth-child(-n+4) td:last-child", label: "Byd-blok med felt", labelBelow: true }] },
  },
  {
    id: "afv-21", size: { width: 1280, height: 800 }, path: "/auctions?tab=all", feed: true,
    title: "afv-21 (ny): 1280 px med live-feed: bud via ···",
    change: "Ved 1280 px med live-feed har tabellen kun ca. 710 px. Med den fulde byd-blok var der 54 px tilbage mellem navnet og blokken, så ingen kolonne kunne læses. Nu: når tabellen er under ca. 830 px, viser rækken højeste bud, tid og ···, og man byder i arket som på telefonen. Bredere skærme har byd-feltet i rækken som før.",
    rec: "Behold. Alternativ: fuld byd-blok også her, men så kan evnerne og Værdi kun ses i en 54 px smal stribe.",
    before: { frames: [] },
    after: { frames: [{ selector: "table[data-sortable] tbody tr:nth-child(-n+4) td:last-child", label: "Bud via ···", labelBelow: true }] },
  },
  {
    id: "afv-20-b", size: D, path: "/auctions?tab=all", feed: true,
    title: "afv-20 variant 2: 1440 px med live-feed, bud via ···",
    change: "Samme skærm, men når tabellen er smallere end ca. 1000 px, viser rækken kun højeste bud, tid og ···; man byder i arket som på telefonen. Uden live-feed (eller på bredere skærme) står byd-feltet i rækken som i afv-01.",
    rec: "Variant 2. Rating og Potentiale kan læses ved siden af navnet (Værdi og evnerne rulles frem), og buddet er ét klik væk.",
    before: { frames: [] },
    after: { frames: [{ selector: "table[data-sortable] tbody tr:nth-child(-n+4) td:last-child", label: "Bud via ···", labelBelow: true }] },
  },
  // afv-16-varianter (ejer 4/12: "begge dele inde"). Prototyper: EFTER-siden
  // tages mod et midlertidigt build med varianten, som ikke committes.
  {
    id: "afv-16-a", size: P375, path: "/transfers?tab=market",
    title: "afv-16 variant A: Værdi under prisen (ingen ny kolonne)",
    change: "Pris-cellen får en linje mere: prisen fed, under den \"Værdi 700.000\". Rækken bliver ikke højere, fordi Rating/Potentiale allerede står i to linjer. Kun rækker med auto-pris vokser lidt (67 til 73 px). Ingen vandret scroll.",
    rec: "A. Pris og Værdi står fremme uden scroll, og rækken holder højden.",
    before: { frames: [{ selector: "col=Værdi", label: "Værdi-kolonne" }] },
    after: { frames: [{ selector: "main table tbody tr:nth-child(-n+3) td:nth-child(5)", label: "Pris + Værdi" }] },
  },
  {
    id: "afv-16-b", size: P375, path: "/transfers?tab=market",
    title: "afv-16 variant B: tre standardkolonner, vandret scroll",
    change: "Navnet står fast til venstre; Rating/Potentiale, Værdi og Pris er standardkolonner. Ved 375 px er der ikke plads til alle tre: Pris og ··· ligger uden for skærmen, til man ruller vandret.",
    rec: "Værdi får egen kolonne, men prisen (det man køber på) skal rulles frem. Derfor anbefales A.",
    before: { frames: [{ selector: "col=Værdi", label: "Værdi-kolonne" }] },
    after: { frames: [{ selector: "main table thead th:nth-child(5) || main table tbody tr:nth-child(-n+3) td:nth-child(5)", label: "Værdi-kolonne" }] },
  },
];

async function compose(browser, item, beforeB64, afterB64) {
  const isPhone = item.size.width < 500;
  const w = isPhone ? 390 : 720;
  const h = isPhone ? 844 : 450;
  const context = await browser.newContext({ viewport: { width: w * 2 + 72, height: 400 }, deviceScaleFactor: isPhone ? 1 : 2 });
  const page = await context.newPage();
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  await page.setContent(`<!doctype html><html><body style="margin:0;font:14px/1.45 system-ui,sans-serif;background:#f4f2ec;color:#16171d">
  <div id="c" style="padding:20px 24px;display:inline-block">
    <div style="font-weight:700;font-size:17px;margin-bottom:4px;max-width:${w * 2 + 24}px">${esc(item.title)}</div>
    <div style="max-width:${w * 2 + 24}px;margin-bottom:12px;color:#3b3d46">${esc(item.change)}</div>
    <div style="display:flex;gap:24px">
      <figure style="margin:0"><figcaption style="font-weight:700;margin-bottom:6px">FØR (live nu)</figcaption><img src="data:image/png;base64,${beforeB64}" style="width:${w}px;height:${h}px;border:1px solid #c9c6bb;display:block"></figure>
      <figure style="margin:0"><figcaption style="font-weight:700;margin-bottom:6px">EFTER (PR #9147)</figcaption><img src="data:image/png;base64,${afterB64}" style="width:${w}px;height:${h}px;border:1px solid #c9c6bb;display:block"></figure>
    </div>
    <div style="margin-top:12px;padding:10px 12px;background:#fff;border-left:4px solid #b8860b;max-width:${w * 2}px"><b>Anbefaling:</b> ${esc(item.rec)}</div>
  </div></body></html>`);
  const file = resolve(DEST, `${item.id}.png`);
  await page.locator("#c").screenshot({ path: file });
  await context.close();
  console.log(file);
}

const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const browser = await chromium.launch();
for (const item of ITEMS) {
  if (only && !only.has(item.id)) continue;
  console.log(item.id);
  // W375=1: telefon-poster måles ved 375 px (mindste almindelige bredde).
  if (process.env.W375 && item.size.width < 500) item.size = P375;
  const b = await capture(browser, MAIN, { ...item.size, path: item.path, feed: item.feed, ...item.before });
  const a = await capture(browser, PR, { ...item.size, path: item.path, feed: item.feed, ...item.after });
  await compose(browser, item, b, a);
}
await browser.close();
