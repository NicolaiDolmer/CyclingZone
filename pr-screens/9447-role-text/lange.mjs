// #9447 runde 2: foer/efter-billeder med det LAENGSTE rollenavn i hvert sprog (dansk og
// engelsk, plus fransk for traeningen paa computer, hvor overlappet viste sig), paa computer
// (1440) og telefon (390 og 360). Dansk paa 360 tages i moerkt tema.
//
//   node pr-screens/9447-role-text/lange.mjs efter   # nuvaerende kode
//   node pr-screens/9447-role-text/lange.mjs foer    # kode fra main (skift filerne foerst:
//                                                    #  git checkout origin/main -- <filerne>)
//   node pr-screens/9447-role-text/lange.mjs saml    # saetter foer/efter sammen og sletter enkeltbillederne
//
// Preview-mocken (kun proevedata, aldrig rigtige spillerdata). Kun rollenavnene (types.*)
// overskrives i browseren via window.__i18n, saa alle ryttere faar sprogets laengste navn.
// Rollen faar en roed ramme. CZ_CHROMIUM peger paa en Chromium, hvis Playwrights egen mangler.
import { createRequire } from "node:module";
import { readFileSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../../frontend");
const require = createRequire(resolve(FRONTEND, "package.json"));
const mode = ["foer", "efter", "saml"].includes(process.argv[2]) ? process.argv[2] : "efter";
const port = Number(process.env.CZ_SHOT_PORT || 5296);
const base = `http://127.0.0.1:${port}`;
const { chromium } = require("playwright");
const launch = () => chromium.launch({
  executablePath: process.env.CZ_CHROMIUM || undefined,
  args: ["--font-render-hinting=none", ...(process.env.CZ_CHROMIUM ? ["--no-sandbox"] : [])],
});

const longest = {};
for (const lang of ["en", "da", "fr"]) {
  const types = JSON.parse(readFileSync(resolve(FRONTEND, `public/locales/${lang}/riderTypes.json`), "utf8")).types;
  longest[lang] = Object.values(types).sort((a, b) => b.length - a.length)[0];
}

const TABLES = {
  udvikling: { label: "Holdets udvikling", url: "/team?tab=development" },
  u23: { label: "Ungdomstrup (U23)", url: "/squads/u23" },
  udtagelse: { label: "Holdudtagelse (kort)", url: "/races/race-free-1?tab=team", card: true },
  traening: { label: "Træning: udvikling", url: "/training?tab=development&xp=1" },
};
// [tabel, sprog, bredde, moerkt]
const SHOTS = [
  ["traening", "da", 1440], ["traening", "en", 1440], ["traening", "fr", 1440],
  ["udvikling", "da", 1440], ["udvikling", "en", 1440],
  ...["udvikling", "u23", "udtagelse"].flatMap((t) => [
    [t, "en", 390], [t, "da", 390], [t, "en", 360], [t, "da", 360, true],
  ]),
];
const name = ([t, lang, vw, dark], m) => join(HERE, `lang-${t}-${lang}-${vw}${dark ? "-moerk" : ""}-${m}.png`);

if (mode === "saml") {
  await compose();
} else {
  await shoot();
}

async function shoot() {
  process.env.VITE_PREVIEW_MOCK = "1";
  process.env.VITE_E2E = "1";
  process.env.VITE_API_URL = base;
  process.env.VITE_PUBLIC_APP_URL = base;
  process.env.VITE_SUPABASE_URL = "https://cycling-zone-e2e.supabase.co";
  process.env.VITE_SUPABASE_ANON_KEY = "e2e-anon-key";
  const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-19T00:00:00Z" });
  const NATURAL = /^(Natural role|Naturlig rolle|Rôle naturel|Type)$/;
  const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
  const server = await createServer({
    root: FRONTEND,
    configFile: resolve(FRONTEND, "vite.config.js"),
    server: { port, strictPort: true, host: "127.0.0.1", hmr: false, fs: { strict: false } },
    logLevel: "error",
  });
  await server.listen();
  const browser = await launch();
  try {
    for (const shot of SHOTS) {
      const [t, lang, vw, dark] = shot;
      const table = TABLES[t];
      const phone = vw < 768;
      const ctx = await browser.newContext({ viewport: { width: vw, height: 844 }, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone });
      await ctx.addInitScript(([c, l, th]) => {
        localStorage.setItem("cz_consent_v1", c);
        localStorage.setItem("cz_lang", l);
        localStorage.setItem("cz-theme", th);
      }, [CONSENT, lang, dark ? "dark" : "light"]);
      const page = await ctx.newPage();
      await page.goto(base + table.url, { waitUntil: "load" });
      await page.waitForSelector("main", { timeout: 60000 });
      await page.waitForFunction(() => window.__i18n?.isInitialized, null, { timeout: 30000 });
      await page.evaluate(async ([l, long]) => {
        const i18n = window.__i18n;
        await i18n.loadNamespaces("riderTypes");
        const keys = Object.keys(i18n.getResourceBundle(l, "riderTypes").types);
        i18n.addResourceBundle(l, "riderTypes", { types: Object.fromEntries(keys.map((k) => [k, long])) }, true, true);
        await i18n.changeLanguage(l === "en" ? "da" : "en");
        await i18n.changeLanguage(l);
      }, [lang, longest[lang]]);
      await page.waitForTimeout(2500);
      if (phone && !table.card) {
        const chip = page.locator('[role="group"] button[aria-pressed]').filter({ hasText: NATURAL }).first();
        if (await chip.count() && (await chip.getAttribute("aria-pressed")) !== "true") {
          await chip.click();
          await page.waitForTimeout(800);
        }
      }
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      const clip = await page.evaluate((long) => {
        const visible = (e) => e.getClientRects().length > 0;
        let roles = [...document.querySelectorAll("[title]")].filter((e) => visible(e) && e.title.includes(long));
        roles = roles.filter((e) => !roles.some((o) => o !== e && o.contains(e)));
        roles[0]?.scrollIntoView({ block: "center", inline: "nearest" });
        for (const e of roles) e.style.outline = "2px solid #dc2626", e.style.outlineOffset = "2px";
        const boxes = roles.map((e) => e.getBoundingClientRect()).filter((r) => r.bottom > 0 && r.top < window.innerHeight);
        if (!boxes.length) return undefined;
        const main = document.querySelector("main").getBoundingClientRect();
        const top = Math.max(0, Math.min(...boxes.map((r) => r.top)) - 120);
        const bottom = Math.min(window.innerHeight, Math.max(...boxes.map((r) => r.bottom)) + 80);
        const x = Math.max(0, main.left);
        return { x, y: top, width: Math.min(window.innerWidth, main.right) - x, height: Math.max(80, bottom - top) };
      }, longest[lang]);
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      await page.screenshot({ path: name(shot, mode), ...(clip ? { clip } : {}) });
      console.log(name(shot, mode), clip ? "markeret" : "ingen rolle fundet", `sidescroll ${scroll}px`);
      await ctx.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

async function compose() {
  const img = (f) => `data:image/png;base64,${readFileSync(f).toString("base64")}`;
  const STYLE = `body { margin: 0; padding: 24px; background: #fff; font: 14px/1.4 system-ui, sans-serif; color: #111; }
    h1 { font-size: 18px; margin: 0 0 4px; } p { margin: 0 0 16px; color: #444; }
    .head { font-weight: 600; } img { display: block; max-width: 100%; border: 1px solid #ddd; }`;
  const groups = [
    { file: "samlet-lange-computer-1440.png", width: 1500, col: "120px 1fr 1fr", title: "Computer 1440 px, længste rollenavn",
      shots: SHOTS.filter((s) => s[2] === 1440) },
    { file: "samlet-lange-telefon-390.png", width: 980, col: "150px 1fr 1fr", title: "Telefon 390 px, længste rollenavn",
      shots: SHOTS.filter((s) => s[2] === 390) },
    { file: "samlet-lange-telefon-360.png", width: 920, col: "150px 1fr 1fr", title: "Telefon 360 px, længste rollenavn (dansk i mørkt tema)",
      shots: SHOTS.filter((s) => s[2] === 360) },
  ];
  const browser = await launch();
  try {
    for (const g of groups) {
      const rows = g.shots.map((s) => `<div class="head">${TABLES[s[0]].label}<br>${s[1].toUpperCase()}: ${longest[s[1]]}</div>
        <div><img src="${img(name(s, "foer"))}"></div><div><img src="${img(name(s, "efter"))}"></div>`).join("");
      const html = `<style>${STYLE} .grid { display: grid; grid-template-columns: ${g.col}; gap: 12px 16px; align-items: start; }</style>
        <h1>#9447 ${g.title}</h1><p>Prøvedata fra preview. Rød ramme = rytterens naturlige rolle.</p>
        <div class="grid"><div></div><div class="head">Før (main)</div><div class="head">Efter</div>${rows}</div>`;
      const page = await browser.newPage({ viewport: { width: g.width, height: 800 }, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: "load" });
      await page.screenshot({ path: join(HERE, g.file), fullPage: true });
      await page.close();
      console.log(g.file);
    }
  } finally {
    await browser.close();
  }
  for (const s of SHOTS) for (const m of ["foer", "efter"]) if (existsSync(name(s, m))) unlinkSync(name(s, m));
}
