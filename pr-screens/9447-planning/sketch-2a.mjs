// #9447 valg 2A: skitse af telefonens top med kontrollerne samlet (390 px, proevedata).
//
//   node pr-screens/9447-planning/sketch-2a.mjs
//
// Ikke bygget kode: skitsen flytter sidens egne dele rundt i browseren (ingen nye
// komponenter, farver eller tekster) og fotograferer foer og efter. Resultat:
// pr-screens/9447-planning/skitse-2a-390.png. Samme preview-mock og proevedata som shots.mjs.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../../frontend");
const require = createRequire(resolve(FRONTEND, "package.json"));
process.env.VITE_PREVIEW_MOCK = "1";
process.env.VITE_SUPABASE_URL = "https://cycling-zone-e2e.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "e2e-anon-key";
const port = Number(process.env.CZ_SHOT_PORT || 5349);
process.env.VITE_API_URL = `http://127.0.0.1:${port}`;
const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-26T00:00:00Z" });

const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const { chromium } = require("playwright");
const server = await createServer({
  root: FRONTEND, configFile: resolve(FRONTEND, "vite.config.js"),
  server: { port, strictPort: true, host: "127.0.0.1", hmr: false, fs: { strict: false } }, logLevel: "error",
});
await server.listen();
const HEIGHT = 900;
let browser = null;
try {
  browser = await chromium.launch({ executablePath: process.env.CZ_CHROMIUM || undefined, args: ["--font-render-hinting=none"] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: "light" });
  await ctx.addInitScript(({ c }) => {
    localStorage.setItem("cz_consent_v1", c); localStorage.setItem("cz_lang", "da");
    localStorage.setItem("cz-theme", "light"); localStorage.setItem("cz_mock_sentence_case", "1");
  }, { c: CONSENT });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/planning`, { waitUntil: "load" });
  await page.waitForSelector('[data-testid="race-hub-board"]', { timeout: 60000 });
  await page.evaluate(() => window.__i18n.changeLanguage("da"));
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-sentence-case"), null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  // Bundmenuen ligger fast over siden; skjult paa begge billeder, saa toppen kan sammenlignes.
  await page.addStyleTag({ content: "nav.fixed, .fixed.bottom-0 { display: none !important; }" });
  const firstRiderY = () => page.evaluate(() => Math.round(document.querySelector('[data-testid="race-rider-name"]').getBoundingClientRect().top + window.scrollY));
  const shot = async (name) => page.screenshot({ path: join(HERE, name), clip: { x: 0, y: 0, width: 390, height: HEIGHT }, fullPage: true });

  const yNow = await firstRiderY();
  await shot("_skitse-nu.png");

  const fit = await page.evaluate(() => {
    const board = document.querySelector('[data-testid="race-hub-board"]');
    const toggle = [...document.querySelectorAll('[role="group"]')].find((g) => /Sæson/.test(g.textContent));
    const toggleRow = toggle.parentElement;
    const band = board.children[0];
    const scopeWrap = band.querySelector('[role="group"]').parentElement;
    const headingRow = board.children[1];
    const h2 = headingRow.querySelector("h2");
    const meta = headingRow.querySelector("span");
    const w = (el) => Math.round(el.getBoundingClientRect().width);
    const need = w(h2) + w(toggle) + w(scopeWrap.firstElementChild) + 2 * 10;
    // Raekke 1: overskrift + Saeson/Dag. Raekke 2: visning (scope) + holdstrategi/antal.
    const row1 = document.createElement("div");
    row1.className = "flex items-center justify-between gap-2.5 mb-2";
    row1.append(h2, toggle);
    const row2 = document.createElement("div");
    row2.className = "flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 mb-2";
    row2.append(scopeWrap.firstElementChild, meta);
    scopeWrap.remove();
    toggleRow.remove();
    headingRow.remove();
    // Tidslinjen bliver en smal raekke: kun mindre luft i baandet, intet nyt udseende.
    band.classList.remove("py-3", "mb-4");
    band.classList.add("py-2", "mb-3");
    board.prepend(row1, row2);
    return { need, available: Math.round(board.getBoundingClientRect().width) };
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  const ySketch = await firstRiderY();
  await shot("_skitse-2a.png");
  console.log(JSON.stringify({ yNow, ySketch, saved: yNow - ySketch, oneRow: fit }));

  // Saml de to billeder side om side med en markering af foerste rytterraekke.
  const data = (f) => `data:image/png;base64,${readFileSync(join(HERE, f)).toString("base64")}`;
  const sheet = await browser.newPage({ viewport: { width: 1000, height: 1200 }, deviceScaleFactor: 2 });
  const col = (title, img, y, note) => `
    <div style="width:390px">
      <h2>${title}</h2><p class="n">${note}</p>
      <div style="position:relative;width:390px;height:${HEIGHT}px;border:1px solid #999">
        <img src="${img}" style="width:390px;display:block">
        ${y < HEIGHT ? `<div style="position:absolute;left:0;right:0;top:${y}px;border-top:2px dashed #c0392b"></div>
        <div style="position:absolute;right:4px;top:${y - 22}px;background:#c0392b;color:#fff;font:600 12px system-ui;padding:2px 6px">Første rytter: ${y} px</div>` : ""}
      </div></div>`;
  await sheet.setContent(`<!doctype html><html><body style="margin:24px;font-family:system-ui;color:#111">
    <h1 style="font-size:22px;margin:0 0 4px">Valg 2A · telefon 390 px · skitse med prøvedata</h1>
    <p style="margin:0 0 16px;font-size:13px;max-width:860px">Skitse, ikke bygget og ikke godkendt udseende. Sidens egne dele er flyttet rundt; intet nyt er tegnet. Bundmenuen er skjult på begge. Overskrift, Sæson/Dag og visning kan ikke stå på én linje: de kræver ${fit.need} px, telefonen har ${fit.available} px. Skitsen bruger derfor to rækker.</p>
    <style>h2{font-size:16px;margin:0 0 2px}.n{font-size:12px;margin:0 0 8px;color:#444;min-height:32px}</style>
    <div style="display:flex;gap:40px">
      ${col("Nu (efter denne PR)", data("_skitse-nu.png"), yNow, "Sæson/Dag, så bånd med visning og tidslinje, så Trup-fordeling.")}
      ${col("Skitse 2A", data("_skitse-2a.png"), ySketch, "Række 1: Trup-fordeling + Sæson/Dag. Række 2: visning + Holdstrategi. Smal tidslinje.")}
    </div></body></html>`);
  await sheet.waitForTimeout(300);
  await sheet.screenshot({ path: join(HERE, "skitse-2a-390.png"), fullPage: true });
  console.log("ok skitse-2a-390.png");
} finally {
  if (browser) await browser.close();
  await server.close();
}
