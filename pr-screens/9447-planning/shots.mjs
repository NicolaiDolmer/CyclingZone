// #9447: billeder af Planlaegning > Holdudtagelse (dags-boardet) paa computer og telefon.
//
//   node pr-screens/9447-planning/shots.mjs <foer|efter>
//
// Kontakten sentence_case_8725 er taendt for alle i prod siden 4/12 (FEATURE_REGISTRY),
// men slukket som standard i preview-mocken. Billederne tages derfor med mockens egen
// kontakt taendt (cz_mock_sentence_case), saa de viser siden, som spillerne ser den.
//
// Starter selv Vite med preview-mocken (VITE_PREVIEW_MOCK: ingen login, ingen backend,
// kun proevedata fra src/preview/seedData.js). "foer" tages med mains udgave af de tre
// filer tjekket midlertidigt ud.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../../frontend");
const require = createRequire(resolve(FRONTEND, "package.json"));
const STATE = process.argv[2] === "foer" ? "foer" : "efter";

process.env.VITE_PREVIEW_MOCK = "1";
process.env.VITE_SUPABASE_URL = "https://cycling-zone-e2e.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "e2e-anon-key";
const port = Number(process.env.CZ_SHOT_PORT || 5347);
// Boardet afviser en tom API-adresse (#5291). Mocken svarer selv paa alle /api-kald,
// saa adressen peger bare paa Vite-serveren; intet forlader maskinen.
process.env.VITE_API_URL = `http://127.0.0.1:${port}`;

const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-26T00:00:00Z" });
// Telefonen er en rigtig touch-enhed (coarse pointer), saa P16-gulvet maales som paa en telefon.
const VIEW = {
  390: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  1440: { viewport: { width: 1440, height: 900 } },
};

const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const { chromium } = require("playwright");
const server = await createServer({
  root: FRONTEND,
  configFile: resolve(FRONTEND, "vite.config.js"),
  server: { port, strictPort: true, host: "127.0.0.1", hmr: false, fs: { strict: false } },
  logLevel: "error",
});
await server.listen();
const base = `http://127.0.0.1:${port}`;
let browser = null;
try {
  browser = await chromium.launch({
    executablePath: process.env.CZ_CHROMIUM || undefined,
    args: ["--font-render-hinting=none"],
  });
  for (const vw of [1440, 390]) {
    const ctx = await browser.newContext({ ...VIEW[vw], deviceScaleFactor: 2, colorScheme: "light" });
    await ctx.addInitScript(({ c }) => {
      try {
        localStorage.setItem("cz_consent_v1", c);
        localStorage.setItem("cz_lang", "da");
        localStorage.setItem("cz-theme", "light");
        localStorage.setItem("cz_mock_sentence_case", "1");
      } catch { /* uden storage vises standarden */ }
    }, { c: CONSENT });
    const page = await ctx.newPage();
    await page.goto(`${base}/planning`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="race-hub-board"]', { timeout: 60000 });
    // Proevebrugeren har engelsk i sin profil; billederne tages paa dansk som ejerens fund.
    await page.evaluate(() => window.__i18n.changeLanguage("da"));
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-sentence-case"), null, { timeout: 15000 });
    await page.waitForTimeout(1500);
    const file = join(HERE, `planning-${vw}-${STATE}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(`ok ${file}`);
    // Maal: klippes noget i baandet, og hvor store er trykfladerne?
    const facts = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
      const board = document.querySelector('[data-testid="race-hub-board"]');
      const band = board.firstElementChild;
      const remove = [...board.querySelectorAll("button")].find((b) => /^(Fjern|Remove)/.test(b.getAttribute("aria-label") || ""));
      return {
        viewport: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        band: box(band),
        bandScrollWidth: band.scrollWidth,
        scope: [...band.querySelectorAll("button")].slice(0, 3).map((b) => ({ t: b.textContent, ...box(b) })),
        remove: remove ? box(remove) : null,
      };
    });
    console.log(JSON.stringify(facts));
    // Udsnit af baandet og det foerste loebskort. Bundmenuen ligger fast over siden paa
    // telefon og daekker ellers rytterraekken paa helsidebilledet; den skjules kun her.
    await page.addStyleTag({ content: "nav.fixed, .fixed.bottom-0 { display: none !important; }" });
    const suffix = `${vw}-${STATE}.png`;
    await page.locator('[data-testid="race-hub-board"] > div').first().screenshot({ path: join(HERE, `baand-${suffix}`) });
    await page.locator('[id^="race-col-"]').first().screenshot({ path: join(HERE, `kort-${suffix}`) });
    await ctx.close();
  }
} finally {
  if (browser) await browser.close();
  await server.close();
}
