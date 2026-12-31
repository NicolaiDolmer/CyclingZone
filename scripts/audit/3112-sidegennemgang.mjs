// scripts/audit/3112-sidegennemgang.mjs: billeder og maalinger til sidegennemgangen 31/12 (#8073).
//
// Koerer KUN mod en bygget mock (VITE_PREVIEW_MOCK=1) paa denne maskine. Ingen konto,
// ingen backend, ingen prod-data: alt uden for den lokale server afvises.
//   1. byg frontend med VITE_PREVIEW_MOCK=1 og e2eBuildEnv(<port>) (frontend/playwright.e2eEnv.ts)
//   2. node frontend/scripts/e2e-static-server.mjs --host 127.0.0.1 --port <port>
//   3. node scripts/audit/3112-sidegennemgang.mjs <uddatamappe> [side ...]
// Uddata (billeder + maalinger.json) hoerer til i den private mappe, aldrig i kodelageret.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { freemem } from "node:os";
import { resolve } from "node:path";

const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium } = require("playwright");
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const BASE = new URL(process.env.CZ_PREVIEW_URL || "http://127.0.0.1:4391");
if (!["127.0.0.1", "localhost"].includes(BASE.hostname)) throw new Error("Kun lokal mock");
const [OUT_ARG, ...only] = process.argv.slice(2);
if (!OUT_ARG) throw new Error("Angiv uddatamappe");
const OUT = resolve(OUT_ARG);
mkdirSync(OUT, { recursive: true });

// Kontakter, der er taendt for alle i drift, men slukket som standard i mocken.
const LIVE = new URLSearchParams({
  racePageV6: "on", sentenceCase: "on", menuTitles: "1", emptyStates: "1", shortcuts: "1",
  calmInbox: "1", seasonDigest: "1", raceCentreV2: "1", crossSeason: "1", captainRules: "1",
  newTables: "rider_database,team,auctions,transfers,watchlist,team_profile,standings,global_rank",
  auctionRows: "40",
}).toString();

export const PAGES = {
  dashboard: "/dashboard", team: "/team", riders: "/riders", rider: "/riders/rider-1",
  race: "/races/race-up-1", training: "/training", planning: "/planning/workbench",
  "planning-old": "/planning", auctions: "/auctions", inbox: "/notifications",
  watchlist: "/watchlist", scouting: "/scouting",
};
// Ekstra visninger, der ikke faar egne point, men bruges som bevis.
const EXTRA = { "race-done": "/races/race-done-2", "scouting-reports": "/scouting?tab=reports" };
const TARGETS = process.env.CZ_EXTRA ? EXTRA : PAGES;
const EMPTY = process.env.CZ_EMPTY === "1"; // tomme sider: samme sider, men uden raekker
const VIEWS = [
  { w: 390, h: 844, touch: true }, { w: 768, h: 1024, touch: true },
  { w: 1440, h: 900 }, { w: 1920, h: 1080 },
];
// Kun maaling: TASTE §4 spoergsmaal 2 (1280x900) og 2a/15 (375x667).
const PROBES = [{ w: 1280, h: 900, probe: true }, { w: 375, h: 667, touch: true, probe: true }];

async function waitForMemory() {
  while (freemem() / 2 ** 30 < 6) {
    console.log("venter: under 6 GB ledig hukommelse");
    await new Promise((r) => setTimeout(r, 15000));
  }
}

/* c8 ignore start: koerer i browseren */
// Efterproevning af uenigheder: kanter paa inaktive valg (3:1), hvem der har skaeve hjoerner,
// og hvilke kolonner der ikke kan sorteres.
function strid() {
  const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3]));
  const lum = (c) => { const f = c.map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const bag = (e) => { const l = []; for (let n = e; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3]) l.push(c); if (c[3] === 1) break; } return l.reverse().reduce((b, c) => over(c, b), [255, 255, 255]); };
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden"; };
  const navn = (e) => (e.getAttribute("aria-label") || e.innerText || e.placeholder || e.tagName).trim().replace(/\s+/g, " ").slice(0, 28);
  const main = document.querySelector("main"), alle = [...main.querySelectorAll("*")].filter(vis);
  const kanter = alle.filter((e) => /^(BUTTON|SELECT|INPUT)$/.test(e.tagName) && parseFloat(getComputedStyle(e).borderTopWidth) > 0).map((e) => {
    const b = bag(e.parentElement), k = over(rgba(getComputedStyle(e).borderTopColor), b), [x, y] = [lum(k), lum(b)].sort((p, q) => q - p);
    return `${((x + 0.05) / (y + 0.05)).toFixed(2)} ${navn(e)}`;
  });
  return {
    kanter: [...new Set(kanter)],
    hjoerner: [...new Set(alle.filter((e) => ["2px", "4px"].includes(getComputedStyle(e).borderTopLeftRadius)).map((e) => `${getComputedStyle(e).borderTopLeftRadius} ${e.tagName} ${navn(e)}`))].slice(0, 8),
    usorterede: [...main.querySelectorAll("table")].filter(vis).map((t) => [...t.querySelectorAll("thead tr:last-child th")].filter((h) => !h.querySelector("button") && !h.hasAttribute("aria-sort")).map((h) => h.innerText.trim() || "(tom)").join(" / ")),
    valgfelter: [...main.querySelectorAll("select")].filter(vis).map((e) => navn(e).slice(0, 18) + ":" + (e.className.includes("appearance-none") ? "kit" : "raa")).slice(0, 6),
    holdnavne: ["E2E Racing", "Regression VC", "Alpine Loop CC", "Northgate Velo"].flatMap((n) => alle.filter((e) => !e.children.length && e.textContent.trim() === n).slice(0, 3).map((e) => `${n}:${e.closest("a") ? "link" : "tekst"}`)),
    streger: alle.filter((e) => !e.children.length && /^[—–-]$/.test(e.textContent.trim())).length,
  };
}
// Mocken har kun een rytter paa holdet og to i databasen. Et erfarent hold fyldes op her,
// i browseren, med opdigtede navne. Ingen produktkode og ingen seed-fil aendres.
function fillData(empty) {
  const F = "Luca Mateo Jonas Emil Viktor Noah Rasmus Elias Sven Felix Hugo Oskar Tomas Marek Diego Pierre Andrea Kasper Niels Jakob Bastian Ruben Milan Aurelien".split(" ");
  const L = "Halvorsrud Vandenbroek Lindkvist Bergmann Alvarsson Ferrandis Kowalik Brandtner Okafora Verbeeck Christoffersen Montalbano Dvoracek Steinbacher Echeverria Delacroix Rosenqvist Van der Meulen-Janssens".split(" ");
  const N = ["dk", "be", "it", "fr", "es", "nl", "no", "de", "gb", "si", "co", "au"];
  const T = [["sprinter", "rouleur"], ["climber", "gc"], ["puncheur", "sprinter"], ["rouleur", null], ["gc", "climber"], ["baroudeur", "puncheur"]];
  const seed = (i, k, m) => ((i * 7919 + k * 104729) % 1000) / 1000 * m;
  const rider = (base, i, own) => {
    const v = Math.round((40 + seed(i, 1, 2400)) * 1000), t = T[i % T.length];
    const ab = base.rider_derived_abilities && !Array.isArray(base.rider_derived_abilities)
      ? Object.fromEntries(Object.entries(base.rider_derived_abilities).map(([k, x], j) => [k, typeof x === "number" ? Math.max(4, Math.round(x * 0.45 + seed(i, j + 3, 22))) : x])) : base.rider_derived_abilities;
    const c = { ...base, id: `${own ? "own" : "db"}-${i}`, firstname: F[i % F.length], lastname: i === 18 ? "Van der Meulen-Janssens" : L[(i * 5) % 17], nationality_code: N[i % N.length], birthdate: `${1991 + (i * 3) % 17}-0${1 + i % 9}-1${i % 9}`, market_value: v, base_value: v, salary: Math.round(v / 14 / 100) * 100, primary_type: t[0], secondary_type: t[1], is_u25: 1991 + (i * 3) % 17 > 2001, contract_end_season: 1 + i % 4, rider_derived_abilities: ab };
    if ("pending_team_id" in c || "pending_team" in c) { c.pending_team_id = null; c.pending_team = null; }
    return c;
  };
  const many = (rows, n, own) => rows.concat(Array.from({ length: n - rows.length }, (_, i) => rider(rows[i % rows.length], i + 2, own)));
  const deep = (o) => {
    if (!o || typeof o !== "object") return o;
    if (Array.isArray(o)) return o.map(deep);
    const r = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === "dayOverrides" ? v : deep(v)]));
    if (r["rider-1"] && typeof r["rider-1"] === "object") for (let i = 2; i <= 24; i++) {
      const c = structuredClone(r["rider-1"]);
      delete c.dateOverride; // valget for i dag hoerer kun til den foerste rytter
      if (typeof c.form === "number") c.form = Math.round(35 + seed(i, 9, 55));
      if (typeof c.fatigue === "number") c.fatigue = Math.round(5 + seed(i, 11, 75));
      if (typeof c.now === "number" && c.prog) { c.now = 12 + Math.round(seed(i, 5, 20)); c.prog = c.ceil = { lo: c.now + 6, hi: c.now + 14 }; }
      r[`own-${i}`] = c;
    }
    return r;
  };
  const ago = (h) => new Date(Date.now() - h * 36e5).toISOString();
  const note = (i, h, type, title, message, read) => ({ id: `n-${i}`, user_id: "u", type, title, message, related_id: `x-${i}`, is_read: read, created_at: ago(h), metadata: {} });
  const inbox = (rows) => [
    note(1, 0.4, "race_result", "Tour de Preview: stage 2 is finished", "Your best rider finished 4th. The team earned 38 points.", false),
    note(2, 1.5, "transfer_offer_received", "New offer", "Alpine Grit offers 420,000 CZ$ for Luca Halvorsrud.", false),
    note(3, 5, "scout_report_ready", "Scout report ready", "Your scout has finished the report on Mateo Bergmann.", false),
    ...rows.map((r, i) => ({ ...r, created_at: ago(7 + i / 3) })),
    note(4, 20, "auction_won", "Auction won", "Viktor Verbeeck joins your team for 120,000 CZ$.", true),
    note(5, 28, "board_update", "The board has a new goal", "Finish in the top half of your division.", true),
    note(6, 52, "contract_expiring", "Contract ends this season", "Noah Okafora's contract ends when the season does.", true),
    note(7, 76, "race_result", "Omloop Preview is finished", "Your best rider won. The team earned 45 points.", true),
    note(8, 100, "sponsor_paid", "Sponsor payment", "Your sponsor paid 60,000 CZ$.", true),
  ];
  const patch = (u, d) => {
    if (/\/rest\/v1\/surveys|\/rest\/v1\/known_issues/.test(u) && Array.isArray(d)) return [];
    if (/signup-status/.test(u)) return { ...d, eligible: false };
    if (/onboarding-progress/.test(u)) return { ...d, established: true, dismissed: true, steps: (d.steps || []).map((x) => ({ ...x, done: true })) };
    if (empty) {
      if (/\/rest\/v1\/(riders|rider_database_riders|auctions|rider_watchlist|notifications|rider_career_events)\?/.test(u) && Array.isArray(d)) return [];
      if (/scouting\/central/.test(u)) return { ...d, active: [], completed: [], teamHistory: [], queue: [] };
      if (/my-latest-result|recent-results|rider-ranking/.test(u)) return null;
      return d;
    }
    if (/\/rest\/v1\/riders\?/.test(u) && Array.isArray(d) && d.length === 1 && /[?&]team_id=eq\.team-e2e/.test(u)) return many(d, 24, true);
    if (/rider_database_riders\?/.test(u) && Array.isArray(d) && d.length > 1) return many(d, 50, false);
    if (/rider_watchlist\?select=id/.test(u) && Array.isArray(d) && !d.length && window.__base) return many(window.__base, 14, false).map((r, i) => ({ id: `w-${i}`, note: i % 4 ? null : "Wait for the price to drop", created_at: ago(i * 30), rider: r }));
    if (/\/rest\/v1\/notifications\?select=(\*|%2A)/.test(u) && Array.isArray(d)) return inbox(d);
    if (/\/api\//.test(u) && !/\/selection|day-overrides/.test(u)) return deep(d);
    return d;
  };
  const native = window.fetch;
  let cur = null; // foer mocken er sat, skal den se browserens egen fetch, ellers kalder de hinanden i ring
  const w = async (input, init) => {
    const u = typeof input === "string" ? input : input.url;
    if (!empty && /rider_watchlist\?select=id/.test(u) && !window.__base) {
      try { window.__base = await (await cur("https://cycling-zone-e2e.supabase.co/rest/v1/rider_database_riders?select=id&offset=0&limit=50")).json(); } catch { /* mocken svarer ikke: tom liste */ }
    }
    const res = await cur(input, init);
    if (!/\/(rest\/v1|api)\//.test(u)) return res;
    try {
      const d = await res.clone().json(), out = patch(u, d);
      if (out === d) return res;
      const h = new Headers(res.headers), n = Array.isArray(out) ? out.length : 1;
      h.set("content-range", n ? `0-${n - 1}/${n}` : "*/0");
      return new Response(JSON.stringify(out), { status: res.status, headers: h });
    } catch { return res; }
  };
  Object.defineProperty(window, "fetch", { configurable: true, get: () => (cur ? w : native), set: (v) => { cur = v; } });
}
function measure() {
  const main = document.querySelector("main") || document.body;
  const vis = (el) => {
    const c = getComputedStyle(el), r = el.getBoundingClientRect();
    return c.visibility !== "hidden" && c.display !== "none" && +c.opacity > 0 && r.width > 0 && r.height > 0;
  };
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 50)}"`;
  const all = [...main.querySelectorAll("*")].filter(vis);
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
  const gold = (s) => { const m = s.match(/(\d+), (\d+), (\d+)(?:, ([\d.]+))?/); return m && (m[4] === undefined || +m[4] > 0.9) && +m[1] > 200 && +m[2] > 160 && +m[2] < 225 && +m[3] < 120; };
  const uniq = (a) => [...new Set(a)];
  const h1 = main.querySelector("h1"), hr = h1?.getBoundingClientRect();
  const y = (el) => Math.round(el.getBoundingClientRect().top + scrollY);
  const tables = [...main.querySelectorAll("table,[role=table],[role=grid]")].filter(vis);
  const rows = [...main.querySelectorAll("tbody tr,[role=row]")].filter(vis);
  const inter = all.filter((e) => e.matches("button,a[href],input,select,textarea,[role=button],[role=tab],[role=switch],[role=checkbox],summary"));
  const small = inter.filter((e) => {
    if (e.matches("input[type=hidden]")) return false;
    const r = (e.closest("label") || e).getBoundingClientRect();
    return r.width < 43.5 || r.height < 43.5;
  });
  const clipped = all.filter((e) => own(e) && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && /hidden|clip/.test(getComputedStyle(e).overflowX));
  const outside = all.filter((e) => own(e) && e.getBoundingClientRect().right > innerWidth + 1 && !e.closest("[class*=overflow-x-auto],[class*=overflow-auto]"));
  const text = all.map(own).join("\n");
  const secs = [...main.querySelectorAll("section,[class*=bg-cz-card]")].filter(vis)
    .filter((e) => !e.parentElement.closest("section,[class*=bg-cz-card]") && e.getBoundingClientRect().height > 40);
  return {
    h1: h1 && { text: h1.innerText, top: Math.round(hr.top + scrollY), bottom: Math.round(hr.bottom + scrollY), size: getComputedStyle(h1).fontSize, font: getComputedStyle(h1).fontFamily.split(",")[0] },
    mainWidth: Math.round((main.firstElementChild || main).getBoundingClientRect().width),
    containerWidth: Math.round(((h1 && h1.closest("[class*=max-w]")) || main).getBoundingClientRect().width),
    pageHeight: document.documentElement.scrollHeight, screens: +(document.documentElement.scrollHeight / innerHeight).toFixed(1),
    pageOverflowX: document.documentElement.scrollWidth - innerWidth,
    tables: tables.map((t) => ({ cols: [...t.querySelectorAll("thead th,[role=columnheader]")].filter(vis).map((x) => x.innerText.trim().replace(/\s+/g, " ")).slice(0, 40), sortable: t.querySelectorAll("th button,th[aria-sort],[role=columnheader][aria-sort]").length, exempt: t.closest("[data-sort-exempt]")?.dataset.sortExempt || t.dataset.sortExempt || null, cls: String(t.className).slice(0, 80), rows: t.querySelectorAll("tbody tr").length, top: y(t), scrollX: t.parentElement.scrollWidth - t.parentElement.clientWidth })),
    firstRowTop: rows[0] ? y(rows[0]) : null, rowHeight: rows[1] ? Math.round(rows[1].getBoundingClientRect().height) : null,
    fullRowsVisible: rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }).length,
    cards: secs.map((e) => ({ top: y(e), h: Math.round(e.getBoundingClientRect().height), title: (e.querySelector("h2,h3")?.innerText || "").slice(0, 50) })).slice(0, 25),
    goldButtons: inter.filter((e) => gold(getComputedStyle(e).backgroundColor)).map((e) => `${name(e)} y=${y(e)}`),
    shadows: uniq(all.filter((e) => { const s = getComputedStyle(e).boxShadow; return s !== "none" && !/^(rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?)+$/.test(s) && !e.closest("[role=dialog]"); }).map((e) => name(e) + " " + getComputedStyle(e).boxShadow.slice(0, 80))).slice(0, 12),
    gradients: uniq(all.filter((e) => /gradient/.test(getComputedStyle(e).backgroundImage)).map(name)).slice(0, 12),
    radii: all.reduce((a, e) => { const r = getComputedStyle(e).borderTopLeftRadius; if (r !== "0px") a[r] = (a[r] || 0) + 1; return a; }, {}),
    leftBars: uniq(all.filter((e) => { const c = getComputedStyle(e); return parseFloat(c.borderLeftWidth) >= 2 && parseFloat(c.borderTopWidth) < 2; }).map(name)).slice(0, 8),
    fontSizes: all.filter(own).reduce((a, e) => { const f = getComputedStyle(e).fontSize; a[f] = (a[f] || 0) + 1; return a; }, {}),
    bebas: uniq(all.filter((e) => own(e) && /bebas/i.test(getComputedStyle(e).fontFamily.split(",")[0])).map((e) => own(e).slice(0, 40))).slice(0, 12),
    uppercase: uniq(all.filter((e) => own(e) && getComputedStyle(e).textTransform === "uppercase").map((e) => own(e).slice(0, 30))).slice(0, 12),
    glyphs: uniq(text.match(/[→←↔↑↓›«»✓✕✦▲▼○ⓘ★☆•]|\p{Extended_Pictographic}/gu) || []),
    emDash: uniq(text.split("\n").filter((l) => /\u2014/.test(l)).map((l) => l.trim().slice(0, 70))).slice(0, 10),
    comingSoon: /coming soon|kommer snart/i.test(text),
    dashed: all.filter((e) => getComputedStyle(e).borderTopStyle === "dashed").map((e) => e.innerText.trim().replace(/\s+/g, " ").slice(0, 120)).slice(0, 8),
    interactive: inter.length, smallTargets: small.length,
    smallSamples: uniq(small.map((e) => { const r = e.getBoundingClientRect(); return `${name(e)} ${Math.round(r.width)}x${Math.round(r.height)}`; })).slice(0, 40),
    clipped: uniq(clipped.map((e) => `${name(e)} ${e.scrollWidth}>${e.clientWidth}`)).slice(0, 20),
    outside: uniq(outside.map(name)).slice(0, 12),
    nativeSelects: main.querySelectorAll("select").length,
  };
}
/* c8 ignore stop */

const file = resolve(OUT, "maalinger.json");
const results = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const browser = await chromium.launch();
const lang = process.env.CZ_LANG_AUDIT || "en";
const SHORT = EMPTY || !!process.env.CZ_EXTRA || lang !== "en"; // kun 390 og 1440, lyst

const SPOT = process.env.CZ_STRID === "1"; // kun efterproevning: 390 og 1440, lyst og moerkt, ingen billeder

for (const [id, path] of Object.entries(TARGETS)) {
  if (only.length && !only.includes(id)) continue;
  for (const v of SHORT || SPOT ? [VIEWS[0], VIEWS[2]] : [...VIEWS, ...PROBES]) for (const theme of v.probe || SHORT ? ["light"] : ["light", "dark"]) {
    await waitForMemory();
    const ctx = await browser.newContext({ viewport: { width: v.w, height: v.h }, hasTouch: !!v.touch, isMobile: !!v.touch && v.w < 700, colorScheme: theme, reducedMotion: "reduce", locale: "en-GB", timezoneId: "Europe/Copenhagen", serviceWorkers: "block" });
    await ctx.route("**/*", (r) => (new URL(r.request().url()).origin === BASE.origin ? r.continue() : r.abort()));
    await ctx.addInitScript(([t, l]) => {
      localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-12-31T00:00:00Z" }));
      localStorage.setItem("cz-theme", t); localStorage.setItem("cz_lang", l);
      window.__cls = 0; window.__shifts = [];
      new PerformanceObserver((list) => { for (const e of list.getEntries()) { window.__cls += e.value; for (const s of e.sources || []) if (s.node) window.__shifts.push(`${e.value.toFixed(3)} t=${Math.round(e.startTime)} ${(s.node.innerText || s.node.nodeName || "").trim().replace(/\s+/g, " ").slice(0, 50)}`); } }).observe({ type: "layout-shift", buffered: true });
    }, [theme, lang]);
    await ctx.addInitScript(fillData, EMPTY);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    const key = `${v.w}-${theme}${lang === "en" ? "" : "-" + lang}`;
    try {
      // To besoeg: foerste gang paa en ny enhed vaelger tabellerne den gamle udgave, hvis raekkerne
      // kommer foer svaret om kontakten (useTableEngine). En fast spiller ser den nye.
      const href = new URL(`${path}${path.includes("?") ? "&" : "?"}${LIVE}`, BASE).href;
      await page.goto(href, { waitUntil: "load" });
      await page.waitForTimeout(2500);
      await page.goto(href, { waitUntil: "load" });
      await page.locator("main").first().waitFor({ timeout: 15000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(2500);
      const m = await page.evaluate(measure);
      m.cls = await page.evaluate(() => +window.__cls.toFixed(4));
      m.shifts = await page.evaluate(() => window.__shifts.slice(0, 12));
      m.finalPath = new URL(page.url()).pathname; m.errors = errors;
      m.strid = await page.evaluate(strid);
      if (!v.probe && !SPOT) {
        await page.screenshot({ path: resolve(OUT, `${id}-${key}.png`) });
        await page.screenshot({ path: resolve(OUT, `${id}-${key}-hel.png`), fullPage: true });
        await page.evaluate(AXE);
        m.axe = await page.evaluate(async () => (await window.axe.run("main", { runOnly: ["color-contrast", "button-name", "link-name", "label", "select-name", "nested-interactive"] })).violations.map((x) => ({ id: x.id, n: x.nodes.length, ex: x.nodes.slice(0, 6).map((n) => n.html.replace(/class="[^"]*"/g, "").slice(0, 90) + " | " + (n.any[0]?.message || "").slice(0, 150)) })));
      }
      (results[id] ||= {})[key] = m;
      console.log("ok", id, key, m.finalPath === path ? "" : "OMDIRIGERET " + m.finalPath);
    } catch (e) { console.log("FEJL", id, key, String(e).slice(0, 200)); (results[id] ||= {})[key] = { error: String(e).slice(0, 300) }; }
    await ctx.close();
    writeFileSync(file, JSON.stringify(results, null, 1));
  }
}
await browser.close();
