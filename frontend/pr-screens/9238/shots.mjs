// #9238: billeder af Profil > Notifikationer (den samlede side).
//
//   node frontend/pr-screens/9238/shots.mjs <foer|efter> [da,en]
//
// Starter selv Vite med preview-mocken (VITE_PREVIEW_MOCK, ingen login, ingen
// backend, ingen prod-data). Push er slaaet til i mocken, og enheden lader som om
// den allerede abonnerer (falsk service worker-registrering), saa kortet viser
// den taendte tilstand. "foer" tages med mains filer tjekket midlertidigt ud.
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../..");
const require = createRequire(resolve(FRONTEND, "package.json"));
const STATE = process.argv[2] === "foer" ? "foer" : "efter";
const LANGS = (process.argv[3] || "da").split(",");

process.env.VITE_PREVIEW_MOCK = "1";
process.env.VITE_SUPABASE_URL = "https://cycling-zone-e2e.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "e2e-anon-key";

function findChromium() {
  if (process.env.CZ_CHROMIUM) return process.env.CZ_CHROMIUM;
  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : null;
  if (!base || !existsSync(base)) return undefined;
  const shell = readdirSync(base).filter((d) => d.startsWith("chromium_headless_shell-")).sort().pop();
  const exe = shell ? join(base, shell, "chrome-headless-shell-win64", "chrome-headless-shell.exe") : null;
  return exe && existsSync(exe) ? exe : undefined;
}

const KEY = "BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-26T00:00:00Z" });
const VIEW = { 390: { width: 390, height: 844 }, 1440: { width: 1440, height: 900 } };

const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const { chromium } = require("playwright");
const port = Number(process.env.CZ_SHOT_PORT || 5299);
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
  browser = await chromium.launch({ executablePath: findChromium() });
  for (const lang of LANGS) {
    for (const vw of [390, 1440]) {
      const ctx = await browser.newContext({ viewport: VIEW[vw], deviceScaleFactor: 2, colorScheme: "light" });
      await ctx.addInitScript(({ c, l, key }) => {
        try {
          localStorage.setItem("cz_consent_v1", c);
          localStorage.setItem("cz_lang", l);
          localStorage.setItem("cz-theme", "light");
        } catch { /* uden storage vises standarden */ }
        const b64 = key.replace(/-/g, "+").replace(/_/g, "/");
        const bytes = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (ch) => ch.charCodeAt(0));
        const sub = {
          endpoint: "https://push.invalid/preview",
          options: { applicationServerKey: bytes.buffer },
          toJSON: () => ({ endpoint: "https://push.invalid/preview", keys: { p256dh: "x", auth: "y" } }),
          unsubscribe: async () => true,
        };
        const reg = { pushManager: { getSubscription: async () => sub } };
        if (navigator.serviceWorker) navigator.serviceWorker.getRegistration = async () => reg;
        if (window.Notification) Object.defineProperty(window.Notification, "permission", { get: () => "granted" });
      }, { c: CONSENT, l: lang, key: KEY });
      const page = await ctx.newPage();
      await page.goto(`${base}/profile?tab=notifications`, { waitUntil: "load" });
      await page.waitForSelector('[data-testid="push-settings"]', { timeout: 30000 });
      await page.waitForTimeout(2000);
      const file = join(HERE, `notifikationer-${vw}-${STATE}${LANGS.length > 1 ? `-${lang}` : ""}.png`);
      await page.screenshot({ path: file, fullPage: true });
      // Udsnit af selve kortet; i "efter" faar det nye en roed ramme.
      if (STATE === "efter") {
        await page.evaluate(() => {
          const mark = (el) => { if (el) { el.style.outline = "3px solid #e11d48"; el.style.outlineOffset = "2px"; } };
          const card = document.querySelector('[data-testid="push-settings"]');
          card.querySelectorAll('[role="row"]').forEach((row) => {
            if (row.querySelector("span.uppercase") || row.querySelector('[id^="email-"]')) mark(row);
          });
          mark(card.querySelector('[data-testid="push-test"]'));
          mark(card.querySelector("#push-quiet-hours")?.closest("div.flex"));
          mark(card.querySelector('[role="row"]'));
        });
      }
      await page.addStyleTag({ content: "nav.fixed, .fixed.bottom-0 { display: none !important; }" });
      await page.locator('[data-testid="push-settings"]').screenshot({ path: join(HERE, `kort-${vw}-${STATE}.png`) });
      console.log(`ok ${file}`);
      await ctx.close();
    }
  }
} finally {
  if (browser) await browser.close();
  await server.close();
}
