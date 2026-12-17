// #9329: før/efter-billeder og mål for Verdensranglisten (Ranglister > Global Rank) på tabelstandarden.
//
//   node frontend/pr-screens/9329-global-rank/shots.mjs <dist-mappe> <foer|efter> [ud-mappe]
//
// <dist-mappe> er et mock-build (ingen login, ingen backend, ingen prod-data):
//   VITE_PREVIEW_MOCK=1 VITE_SUPABASE_URL=https://cycling-zone-e2e.supabase.co \
//   VITE_SUPABASE_ANON_KEY=e2e-anon-key npx vite build --outDir <dist-mappe>
// "foer" er et build af main med kontakten slukket, "efter" et build af grenen med
// kontakten tændt (preview-mockens cz_mock_tanstack_table, samme som ?tanstackTable=1).
//
// Preview-mockens egen rangliste har fire hold. Scriptet lægger derfor en opdigtet
// rangliste med 64 hold oven på mockens fetch (kun i browseren, intet i repoet
// ændres), så rul, sideskift og hele rækker over folden kan måles.
// Skriver PNG'er og maalinger-<tilstand>.json i ud-mappen.
import { createRequire } from "node:module";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../..");
const require = createRequire(resolve(FRONTEND, "package.json"));
const sirv = require("sirv");
const { chromium } = require("playwright");

const DIST = resolve(process.argv[2] || join(FRONTEND, "dist"));
const STATE = process.argv[3] === "foer" ? "foer" : "efter";
const OUT = resolve(process.argv[4] || HERE);
if (!existsSync(join(DIST, "index.html"))) throw new Error(`Intet build i ${DIST}`);
mkdirSync(OUT, { recursive: true });

// ── Opdigtede hold (ingen rigtige spillerhold) ───────────────────────────────
const NAMES = [
  "Étoile du Léman", "Regression VC", "E2E Racing", "Skybound Racing Collective", "Vortex Pro Cycling", "Crest Continental",
  "Northern Lights Velo Club", "Granite Riders", "Hollow Tactics", "Meridian Cycling Team", "Blue Ridge Development",
  "Tailwind Syndicate", "Lowland Sprinters", "Coastal Breakaway Squad", "Harbour Wheelers", "Pine Valley Pro",
  "Ostwind Radteam", "Calanque Vélo", "Fennholt Cycling", "Aldermoor Racing", "Brinkhaven CK", "Corvale Continental",
  "Dunmere Velo", "Eskerby Wheelers", "Marlow Ridge Team", "Orchard Lane Racing", "Saltmarsh Velo", "Quarry Hill CK",
  "Windrow Cycling", "Thornbury Pro", "Larkspur Team", "Highmoor Racing", "Vesterhav CK", "Arcadia Velo",
  "Brightwater Pro", "Juniper Road Team", "Kestrel Cycling", "Lindholm Velo", "Moorgate Racing", "Nordkyst CK",
  "Ashcombe Wheelers", "Birchfield Racing", "Cinder Path Velo", "Drayton Cycling Union", "Elmstead Pro", "Foxhollow CK",
  "Glenmoor Racing", "Hartwell Velo", "Ironbridge Team", "Jutland Coast Racing", "Kingsmere Cycling", "Loxley Road Club",
  "Mistral Équipe", "Netherby Wheelers", "Oakhurst Pro", "Penrose Velo", "Quillfeather Racing", "Rookwood CK",
  "Stonegate Cycling", "Tidewater Team", "Underhill Velo", "Vale Royal Racing", "Westering Wheelers", "Yarrow Bank CK",
];
const idFor = (name, i) => (name === "E2E Racing" ? "team-e2e" : name === "Regression VC" ? "team-rival" : `mock-g-${i}`);
const RANKS = NAMES.map((name, i) => {
  const rookie = i % 9 === 6;
  const banked = rookie ? 0 : 8200 - i * 118;
  const season = 1950 - i * 21 + (rookie ? 600 : 0);
  return {
    team_id: idFor(name, i), name, division: i < 12 ? 1 : i < 36 ? 2 : 3, banked_points: banked, season_points: season,
    global_points: 10150 - i * 139, active_recent: true, is_rookie: rookie, global_rank: i + 1,
  };
});
// Sidste uges og sæsonstartens placering: nogle hold er rykket op, andre ned, nye hold mangler.
const MOCK = {
  ranks: RANKS,
  weekly: RANKS.filter((r) => !r.is_rookie).map((r, i) => ({ team_id: r.team_id, global_rank: Math.max(1, r.global_rank + [0, 1, -1, 2, 0, -2, 3][i % 7]) })),
  seasonStart: RANKS.filter((r) => !r.is_rookie).map((r, i) => ({ team_id: r.team_id, global_rank: r.global_rank + [1, 4, 0, 7, 2, 0, 11][i % 7] })),
};
const MIN_ROWS = 50;

// Lægges oven på preview-mockens window.fetch. Mocken installerer sig selv ved
// at sætte window.fetch; derefter svarer dette lag på ranglistens kald og sender
// resten videre til mocken.
function installOverlay(mock) {
  let inner = window.fetch;
  let armed = false;
  const json = (body) => {
    const n = Array.isArray(body) ? body.length : 1;
    return Promise.resolve(new Response(JSON.stringify(body), {
      status: 200, headers: { "content-type": "application/json", "content-range": `0-${Math.max(0, n - 1)}/${n}` },
    }));
  };
  const overlay = (input, init) => {
    let path = "";
    let query = "";
    try {
      const u = new URL(typeof input === "string" ? input : input.url, window.location.origin);
      path = u.pathname;
      query = decodeURIComponent(u.search);
    } catch { /* ukendt adresse: mocken svarer */ }
    if (path.endsWith("/api/rankings/global") && !query.includes("team_id")) return json({ data: mock.ranks });
    if (path.endsWith("/rest/v1/global_rank_weekly_snapshot") && !query.includes("team_id=eq")) return json(mock.weekly);
    if (path.endsWith("/rest/v1/global_rank_season_start_snapshot")) return json(mock.seasonStart);
    return inner(input, init);
  };
  Object.defineProperty(window, "fetch", {
    configurable: true,
    get() { return armed ? overlay : inner; },
    set(next) { inner = next; armed = true; },
  });
}

// Sidens lodrette rulleflade: nærmeste forælder der kan rulle lodret, ellers vinduet.
function scrollPage(dy) {
  const tables = [...document.querySelectorAll("table")];
  let el = tables[tables.length - 1]?.parentElement ?? null;
  while (el && el !== document.documentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) { el.scrollBy(0, dy); return "element"; }
    el = el.parentElement;
  }
  window.scrollBy(0, dy);
  return "window";
}

// Mål i den synlige skærm: hele rækker over folden, overskriftens plads og
// den vandrette scrollbars plads (skinnen eller rulleboksens egen bund).
function measure() {
  const tables = [...document.querySelectorAll("table")];
  const table = tables[tables.length - 1];
  if (!table) return null;
  const navOffset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cz-mobile-nav-offset")) || 0;
  const fold = window.innerHeight - navOffset;
  // Sticky sidder på <th>, ikke på <thead>: mål cellen.
  const head = table.querySelector("thead th:last-child").getBoundingClientRect();
  const rows = [...table.querySelectorAll("tbody tr")].map((tr) => tr.getBoundingClientRect());
  const scroller = table.parentElement;
  const sRect = scroller.getBoundingClientRect();
  const overflowX = Math.round(scroller.scrollWidth - scroller.clientWidth);
  const rail = document.querySelector("[data-table-rail]");
  const railRect = rail ? rail.getBoundingClientRect() : null;
  const nameCell = table.querySelector("tbody tr td");
  const barBottom = railRect ? railRect.bottom : sRect.bottom;
  const round = (n) => Math.round(n * 10) / 10;
  return {
    motor: table.closest("[data-table-engine]")?.getAttribute("data-table-engine") ?? "datatable",
    ramme: document.querySelector("[data-table-frame]")?.getAttribute("data-table-frame") ?? null,
    raekker: rows.length,
    raekkehoejde: rows[1] ? round(rows[1].height) : null,
    heleRaekkerOverFolden: rows.filter((r) => r.top >= Math.max(0, head.bottom) - 0.5 && r.bottom <= fold + 0.5).length,
    overskriftTop: round(head.top),
    overskriftSynlig: head.top >= -0.5 && head.bottom <= fold,
    tabelBredde: Math.round(table.getBoundingClientRect().width),
    rammeBredde: Math.round(sRect.width),
    vandretOverloeb: overflowX,
    skinne: Boolean(railRect),
    scrollbarBund: overflowX > 1 ? round(barBottom) : null,
    scrollbarSynlig: overflowX > 1 ? barBottom <= fold + 0.5 && barBottom > 0 : null,
    navnVenstre: nameCell ? round(nameCell.getBoundingClientRect().left) : null,
    fold,
    sideRul: Math.round(Math.max(window.scrollY, ...(() => {
      const tops = [0];
      for (let el = table.parentElement; el; el = el.parentElement) {
        const oy = getComputedStyle(el).overflowY;
        if (oy === "auto" || oy === "scroll") tops.push(el.scrollTop);
      }
      return tops;
    })())),
  };
}

const server = http.createServer(sirv(DIST, { single: true, dev: true }));
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;
const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-26T00:00:00Z" });
// CZ_VALG=A (#9447): kun 1024 px med tændt kontakt, to billeder: "i dag" og valg A
// (holdnavnet afkortes med "...", så pointene står helt inde i rammen). Valg A er
// kun CSS lagt på i browseren til billedet; der er ingen rettelse i koden.
const VALG_A = process.env.CZ_VALG === "A";
const VIEWS = VALG_A ? [{ key: "1024", width: 1024, height: 700, themes: ["light"] }] : [
  { key: "1440", width: 1440, height: 900, themes: ["light", "dark"] },
  { key: "390", width: 390, height: 844, themes: ["light", "dark"], phone: true },
  // Smal computer: tabellen er bredere end rammen, så scrollbarens plads kan ses.
  { key: "1024", width: 1024, height: 700, themes: ["light"] },
];

// Valg A: afkort holdnavnet så meget, at tabellen ikke længere er bredere end rammen.
function truncateNames() {
  const table = document.querySelector('[data-table-engine="tanstack"] table');
  let scroller = table.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
  const over = table.scrollWidth - scroller.clientWidth;
  const links = [...table.querySelectorAll("tbody td:first-child a")];
  const widest = Math.max(...links.map((a) => a.getBoundingClientRect().width));
  const cap = Math.max(60, Math.floor(widest - Math.max(0, over) - 16));
  const style = document.createElement("style");
  style.textContent = `[data-table-engine="tanstack"] tbody td:first-child a{display:inline-block;max-width:${cap}px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}`;
  document.head.appendChild(style);
  return { overFoer: over, navnLoft: cap };
}

// Står pointene helt inde i rammen? (højre kant af pointcellen mod rammens højre kant)
function pointFacts() {
  const table = document.querySelector('[data-table-engine="tanstack"] table');
  let scroller = table.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
  const cells = [...table.querySelectorAll("tbody tr td:last-child span")];
  const right = scroller.getBoundingClientRect().right;
  return {
    tabelBredde: Math.round(table.scrollWidth),
    rammeBredde: Math.round(scroller.clientWidth),
    vandretRul: table.scrollWidth > scroller.clientWidth,
    pointAfskaaret: cells.filter((c) => c.getBoundingClientRect().right > right + 0.5).length,
    pointCeller: cells.length,
    afkortedeNavne: [...table.querySelectorAll("tbody td:first-child a")].filter((a) => a.scrollWidth > a.clientWidth + 1).length,
  };
}
const results = {};
// Headless skjuler ellers scrollbarer; billederne skal vise, hvor scrollbaren står.
const browser = await chromium.launch({ executablePath: process.env.CZ_CHROMIUM || undefined, ignoreDefaultArgs: ["--hide-scrollbars"] });
try {
  for (const view of VIEWS) {
    for (const theme of view.themes) {
      const ctx = await browser.newContext({
        viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2,
        colorScheme: theme, hasTouch: Boolean(view.phone), isMobile: Boolean(view.phone),
      });
      await ctx.addInitScript(({ consent, theme: th, on }) => {
        try {
          localStorage.setItem("cz_consent_v1", consent);
          localStorage.setItem("cz_lang", "da");
          localStorage.setItem("cz-theme", th);
          localStorage.setItem("cz_mock_tanstack_table", on ? "1" : "0");
        } catch { /* uden storage vises standarden */ }
      }, { consent: CONSENT, theme, on: STATE === "efter" });
      await ctx.addInitScript(installOverlay, MOCK);
      const page = await ctx.newPage();
      await page.goto(`${base}/standings?tab=global`, { waitUntil: "load" });
      await page.waitForFunction((n) => document.querySelectorAll("table tbody tr").length >= n, MIN_ROWS, { timeout: 30000 });
      await page.waitForTimeout(1200);
      const name = (step) => `verdensrangliste-${view.key}-${theme}-${step}-${STATE}`;
      const shot = async (step) => {
        results[name(step)] = await page.evaluate(measure);
        await page.screenshot({ path: join(OUT, `${name(step)}.png`) });
        console.log(`ok ${name(step)}`);
      };
      if (VALG_A) {
        const shotA = async (variant) => {
          const key = `verdensrangliste-1024-${variant}`;
          results[key] = await page.evaluate(pointFacts);
          await page.screenshot({ path: join(OUT, `${key}.png`) });
          console.log(`ok ${key}`);
        };
        await shotA("i-dag");
        results["verdensrangliste-1024-valg-a-css"] = await page.evaluate(truncateNames);
        await page.waitForTimeout(300);
        await shotA("valg-a");
        await ctx.close();
        continue;
      }
      await shot("top");
      // Rul siden 520 px ned (samme afstand før og efter, så tallene kan sammenlignes).
      await page.evaluate(scrollPage, 520);
      await page.waitForTimeout(500);
      await shot("rullet");
      if (view.phone && theme === "light") {
        // Fuld tabel (D-047) findes kun, når tabellen har en kolonneknap.
        const kolonner = page.getByRole("button", { name: /Kolonner/ });
        results[`verdensrangliste-${view.key}-kolonneknap-${STATE}`] = { findes: (await kolonner.count()) > 0 };
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
writeFileSync(join(OUT, VALG_A ? "maalinger-valg-a-1024.json" : `maalinger-${STATE}.json`), `${JSON.stringify(results, null, 2)}\n`);
