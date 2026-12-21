// #9447 (kontrol 17/12): maaler, om rolle-tabellerne bliver bredere end deres plads paa
// telefon, naar hver rolle har sprogets LAENGSTE navn. Alle fem sprog, 360 og 390 px,
// plus computer 1440 for traeningens Udvikling (rollen maa ikke loebe ind i alderen).
//
//   node pr-screens/9447-role-text/maal-klip.mjs <maerke>   # skriver klip-<maerke>.json
//
// Preview-mocken (kun proevedata). Navnene overskrives i browseren via window.__i18n
// (findes kun i dev/e2e-bygget), saa hver raekke viser sprogets laengste rollenavn.
import { createRequire } from "node:module";
import { writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../../frontend");
const require = createRequire(resolve(FRONTEND, "package.json"));
const tag = process.argv[2] || "nu";
const port = Number(process.env.CZ_SHOT_PORT || 5295);
const base = `http://127.0.0.1:${port}`;
const LANGS = (process.env.CZ_LANGS || "en,da,fr,es,nl").split(",");
const WIDTHS = (process.env.CZ_WIDTHS || "360,390").split(",").map(Number);

process.env.VITE_PREVIEW_MOCK = "1";
process.env.VITE_E2E = "1";
process.env.VITE_API_URL = base;
process.env.VITE_PUBLIC_APP_URL = base;
process.env.VITE_SUPABASE_URL = "https://cycling-zone-e2e.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "e2e-anon-key";

const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-19T00:00:00Z" });
const ONLY = process.env.CZ_ONLY ? process.env.CZ_ONLY.split(",") : null;
const NATURAL = /^(Natural role|Naturlig rolle|Rôle naturel|Rol natural|Natuurlijke rol|Type|Natural type)$/;

const longest = {};
for (const lang of LANGS) {
  const types = JSON.parse(readFileSync(resolve(FRONTEND, `public/locales/${lang}/riderTypes.json`), "utf8")).types;
  longest[lang] = Object.values(types).sort((a, b) => b.length - a.length)[0];
}

const TABLES = [
  { slug: "1-scoutrapporter", url: "/scouting?tab=reports" },
  { slug: "2-holdets-udvikling", url: "/team?tab=development" },
  { slug: "3-akademi-talenter", url: "/academy", tab: true },
  { slug: "4-ungdomstrup", url: "/squads/u23" },
  { slug: "6-holdudtagelse", url: "/races/race-free-1?tab=team", card: true },
  { slug: "7-traening-udvikling", url: "/training?tab=development&xp=1", unfold: true },
];

const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const { chromium } = require("playwright");
const server = await createServer({
  root: FRONTEND,
  configFile: resolve(FRONTEND, "vite.config.js"),
  server: { port, strictPort: true, host: "127.0.0.1", hmr: false, fs: { strict: false } },
  logLevel: "error",
});
await server.listen();
const results = [];
const browser = await chromium.launch({
  executablePath: process.env.CZ_CHROMIUM || undefined,
  args: ["--font-render-hinting=none", ...(process.env.CZ_CHROMIUM ? ["--no-sandbox"] : [])],
});
try {
  for (const lang of LANGS) {
    for (const vw of WIDTHS) {
      const phone = vw < 768;
      const ctx = await browser.newContext({ viewport: { width: vw, height: 844 }, isMobile: phone, hasTouch: phone });
      await ctx.addInitScript(([c, l]) => {
        localStorage.setItem("cz_consent_v1", c);
        localStorage.setItem("cz_lang", l);
        localStorage.setItem("cz-theme", "light");
      }, [CONSENT, lang]);
      for (const table of TABLES) {
        if (!phone && !table.unfold) continue;
        if (ONLY && !ONLY.includes(table.slug)) continue;
        const page = await ctx.newPage();
        await page.goto(base + table.url, { waitUntil: "load" });
        await page.waitForSelector("main", { timeout: 60000 });
        await page.waitForFunction(() => window.__i18n?.isInitialized, null, { timeout: 30000 });
        await page.evaluate(async ([l, name]) => {
          const i18n = window.__i18n;
          await i18n.loadNamespaces("riderTypes");
          const keys = Object.keys(i18n.getResourceBundle(l, "riderTypes").types);
          const types = Object.fromEntries(keys.map((k) => [k, name]));
          const short = Object.fromEntries(keys.map((k) => [k, name]));
          i18n.addResourceBundle(l, "riderTypes", { types, short }, true, true);
          await i18n.changeLanguage(l === "en" ? "da" : "en");
          await i18n.changeLanguage(l);
        }, [lang, longest[lang]]);
        await page.waitForTimeout(2500);
        if (table.tab) {
          const tab = page.getByRole("tab").nth(1);
          if (await tab.count()) { await tab.click(); await page.waitForTimeout(1200); }
        }
        if (phone && !table.card) {
          const chip = page.locator('[role="group"] button[aria-pressed]').filter({ hasText: NATURAL }).first();
          if (await chip.count() && (await chip.getAttribute("aria-pressed")) !== "true") {
            await chip.click();
            await page.waitForTimeout(800);
          }
        }
        if (table.unfold && phone) {
          const btn = page.locator('[data-testid="development-xp-row"] button[aria-expanded="false"]').first();
          if (await btn.count()) { await btn.click(); await page.waitForTimeout(800); }
        }
        const m = await page.evaluate(() => {
          const visible = (e) => e.getClientRects().length > 0;
          const roles = [...document.querySelectorAll('[title^="Natural role"],[title^="Naturlig rolle"],[title^="Rôle naturel"],[title^="Rol natural"],[title^="Natuurlijke rol"]')].filter(visible);
          const main = document.querySelector("main");
          const mr = main.getBoundingClientRect();
          const cs = getComputedStyle(main);
          const avail = mr.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          const tables = [...new Set(roles.map((r) => r.closest("table")).filter(Boolean))];
          const tableOver = tables.map((t) => {
            let box = t.parentElement;
            while (box && box !== main && getComputedStyle(box).overflowX === "visible") box = box.parentElement;
            const room = box && box !== main ? box.clientWidth : avail;
            return Math.round((t.getBoundingClientRect().width - room) * 10) / 10;
          });
          // Rollen selv: stikker den ud af sin celle (eller sit kort)?
          const roleOver = roles.map((r) => {
            const cell = r.closest("td,th,li") || r.parentElement.closest("div");
            return Math.round((r.scrollWidth - cell.clientWidth) * 10) / 10;
          });
          // Traening 1440: rollen maa ikke naa ind i naeste kolonne.
          let overlap = null;
          const xp = document.querySelector('[data-testid="development-xp-row"]');
          if (xp && window.innerWidth >= 1024) {
            const cells = roles.filter((r) => r.closest('[data-testid="development-xp-row"]'));
            overlap = Math.max(...cells.map((r) => {
              const cell = r.closest("td");
              let next = cell.nextElementSibling;
              while (next && !visible(next)) next = next.nextElementSibling;
              const rr = r.getBoundingClientRect();
              return next ? Math.round((rr.right - next.getBoundingClientRect().left) * 10) / 10 : -999;
            }));
          }
          return {
            roles: roles.length,
            fontPx: roles[0] ? parseFloat(getComputedStyle(roles[0]).fontSize) : null,
            tableOver: tables.length ? Math.max(...tableOver) : null,
            roleOver: roles.length ? Math.max(...roleOver) : null,
            overlap,
            cols: tables.length ? [...tables[0].querySelectorAll("thead th")].filter(visible).map((h) => `${h.textContent.trim().slice(0, 14)}=${Math.round(h.getBoundingClientRect().width)}`).join(" ") : null,
            pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        results.push({ table: table.slug, lang, vw, name: longest[lang], ...m });
        console.log(table.slug, lang, vw, JSON.stringify(m));
        await page.close();
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(HERE, `klip-${tag}.json`), `${JSON.stringify(results, null, 2)}\n`);
