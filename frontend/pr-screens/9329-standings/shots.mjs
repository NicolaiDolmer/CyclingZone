// #9329: før/efter-billeder og mål for Stillingen (Ranglister > Liga) på tabelstandarden.
//
//   node frontend/pr-screens/9329-standings/shots.mjs <dist-mappe> <foer|efter> [ud-mappe]
//
// <dist-mappe> er et mock-build (ingen login, ingen backend, ingen prod-data):
//   VITE_PREVIEW_MOCK=1 VITE_SUPABASE_URL=https://cycling-zone-e2e.supabase.co \
//   VITE_SUPABASE_ANON_KEY=e2e-anon-key npx vite build --outDir <dist-mappe>
// "foer" er et build af main med kontakten slukket, "efter" et build af grenen med
// kontakten tændt (preview-mockens cz_mock_tanstack_table, samme som ?tanstackTable=1).
//
// Preview-mockens egen stilling har to hold. Scriptet lægger derfor en opdigtet
// division med 24 hold oven på mockens fetch (kun i browseren, intet i repoet
// ændres), så rul, zoner og hele rækker over folden kan måles.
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
const SEASON = "season-e2e";
const POOL_A = [
  "Skybound Racing Collective", "Vortex Pro Cycling", "Crest Continental", "Northern Lights Velo Club",
  "Granite Riders", "E2E Racing", "Hollow Tactics", "Meridian Cycling Team", "Blue Ridge Development",
  "Tailwind Syndicate", "Lowland Sprinters", "Coastal Breakaway Squad", "Harbour Wheelers", "Pine Valley Pro",
  "Ostwind Radteam", "Calanque Vélo", "Regression VC", "Fennholt Cycling", "Aldermoor Racing", "Brinkhaven CK",
  "Corvale Continental", "Dunmere Velo", "Eskerby Wheelers", "Marlow Ridge Team",
];
const idFor = (name, i) => (name === "E2E Racing" ? "team-e2e" : name === "Regression VC" ? "team-rival" : `mock-a-${i}`);
const poolA = POOL_A.map((name, i) => ({
  id: idFor(name, i), name, division: 2, league_division_id: 2, is_ai: i % 7 === 4, online: i % 3 === 0,
  pts: 2140 - i * 83, wins: Math.max(0, 9 - Math.floor(i / 2)), comp: Math.max(0, 4 - Math.floor(i / 5)),
  podiums: Math.max(1, 21 - i), prize: 1_480_000 - i * 57_500, penalty: i === 9 ? 25 : 0,
}));
const others = [
  ...["Orchard Lane Racing", "Saltmarsh Velo", "Quarry Hill CK", "Windrow Cycling", "Thornbury Pro", "Larkspur Team"]
    .map((name, i) => ({ id: `mock-b-${i}`, name, division: 2, league_division_id: 3, pts: 1500 - i * 140 })),
  ...["Highmoor Racing", "Vesterhav CK", "Arcadia Velo", "Brightwater Pro"]
    .map((name, i) => ({ id: `mock-1-${i}`, name, division: 1, league_division_id: 1, pts: 2600 - i * 210 })),
  ...["Juniper Road Team", "Kestrel Cycling", "Lindholm Velo", "Moorgate Racing"]
    .map((name, i) => ({ id: `mock-3-${i}`, name, division: 3, league_division_id: 4, pts: 900 - i * 120 })),
].map((t) => ({ is_ai: false, online: false, wins: 2, comp: 1, podiums: 6, prize: 400_000, penalty: 0, ...t }));
const ALL = [...poolA, ...others];
const POOLS = { 1: { id: 1, tier: 1, pool_index: 0, label: "Division 1" }, 2: { id: 2, tier: 2, pool_index: 0, label: "Division 2 — A" },
  3: { id: 3, tier: 2, pool_index: 1, label: "Division 2 — B" }, 4: { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" } };
const RACES = Array.from({ length: 8 }, (_, i) => ({ id: `mock-race-${i + 1}`, name: `Mock Classic ${i + 1}`, edition_year: 2026, pool_race: null }));
const MOCK = {
  season: SEASON,
  teams: ALL.map((t) => ({ id: t.id, name: t.name, division: t.division, league_division_id: t.league_division_id, is_ai: t.is_ai, online: t.online })),
  standings: ALL.map((t) => ({
    id: `ss-${t.id}`, team_id: t.id, season_id: SEASON, total_points: t.pts, penalty_points: t.penalty, stage_wins: t.wins,
    league_division_id: t.league_division_id,
    team: { id: t.id, name: t.name, division: t.division, is_ai: t.is_ai, league_division_id: t.league_division_id },
    pool: { ...POOLS[t.league_division_id], squad: null },
  })),
  ext: ALL.map((t) => ({ season_id: SEASON, team_id: t.id, comp_wins: t.comp, comp_podiums: t.comp + 2, podiums: t.podiums, prize_earned: t.prize })),
  racePoints: ALL.flatMap((t, ti) => RACES.map((r, ri) => ({
    team_id: t.id, race_id: r.id, race_points: Math.round((t.pts / RACES.length) * (0.55 + ((ti * 7 + ri * 13) % 10) / 11)),
  }))),
  races: RACES,
  founders: [{ team_id: "team-e2e", founder_number: 7 }, { team_id: "mock-a-3", founder_number: 12 }],
};

// Lægges oven på preview-mockens window.fetch. Mocken installerer sig selv ved
// at sætte window.fetch; derefter svarer dette lag på stillingens kald og sender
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
    const now = Date.now();
    if (path.endsWith("/rest/v1/teams") && query.includes("is_frozen")) {
      return json(mock.teams.map(({ online, ...t }) => ({ ...t, user: { last_seen: new Date(now - (online ? 5 : 3000) * 60000).toISOString() } })));
    }
    if (path.endsWith("/rest/v1/season_standings") && query.includes(`season_id=eq.${mock.season}`) && query.includes("pool:league_division_id")) {
      return json(mock.standings);
    }
    if (path.endsWith("/rest/v1/races") && query.includes("edition_year") && query.includes("pool_race")) return json(mock.races);
    if (path.endsWith("/api/rankings/standings")) return json({ data: mock.ext });
    if (path.endsWith("/api/rankings/race-points") && !query.includes("race_ids")) return json({ data: mock.racePoints });
    if (path.endsWith("/rest/v1/rpc/founder_public_list")) return json(mock.founders);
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
const VIEWS = [
  { key: "1440", width: 1440, height: 900, themes: ["light", "dark"] },
  { key: "390", width: 390, height: 844, themes: ["light", "dark"], phone: true },
  // Smal computer: tabellen er bredere end rammen, så scrollbarens plads kan ses.
  { key: "1024", width: 1024, height: 700, themes: ["light"] },
];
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
      await page.goto(`${base}/standings?division=2&pool=2`, { waitUntil: "load" });
      await page.waitForFunction((n) => document.querySelectorAll("table tbody tr").length >= n, POOL_A.length, { timeout: 30000 });
      await page.waitForTimeout(1200);
      const name = (step) => `stilling-${view.key}-${theme}-${step}-${STATE}`;
      const shot = async (step) => {
        results[name(step)] = await page.evaluate(measure);
        await page.screenshot({ path: join(OUT, `${name(step)}.png`) });
        console.log(`ok ${name(step)}`);
      };
      await shot("top");
      // Rul siden 520 px ned (samme afstand før og efter, så tallene kan sammenlignes).
      await page.evaluate(scrollPage, 520);
      await page.waitForTimeout(500);
      await shot("rullet");
      if (view.phone && theme === "light") {
        // Fuld tabel (D-047): kolonneknappen i titellinjen, så arkets «Fuld tabel».
        await page.evaluate(scrollPage, -5000);
        await page.getByRole("button", { name: /Kolonner/ }).first().click();
        await page.getByText("Fuld tabel", { exact: true }).click();
        await page.keyboard.press("Escape");
        await page.waitForTimeout(400);
        await page.evaluate(scrollPage, 520);
        await page.waitForTimeout(400);
        await shot("fuld-tabel-rullet");
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
writeFileSync(join(OUT, `maalinger-${STATE}.json`), `${JSON.stringify(results, null, 2)}\n`);
