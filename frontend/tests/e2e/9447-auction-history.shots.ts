// #9447 · Før/efter-billeder og mål af Auktionshistorik på tabelstandarden.
// Ad-hoc capture-script, ikke en del af CI-suiten (testMatch fanger kun *.spec.*).
//
// Kører mod MOCK-builds (VITE_PREVIEW_MOCK=1), så intet spillerdata kommer med.
// Auktionerne er opdigtede (9447-auction-history.fixture.ts). «Før» er en build
// af main, «efter» er en build af grenen; begge tages med kontakten slukket
// (?tanstackTable=0) og tændt (?tanstackTable=1).
//
//   VITE_PREVIEW_MOCK=1 npx vite build --outDir <før>     (i en checkout af main)
//   VITE_PREVIEW_MOCK=1 npx vite build --outDir <efter>   (på grenen)
//   node tests/e2e/9447-auction-history.shots.ts <før> <efter> [outDir] [--exe=<chrome>]
//
// Skriver billederne og measurements.json i outDir (standard: pr-screens/9447-auction-history).
import { chromium } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sirv from "sirv";
import { buildHistory, installHistory } from "./9447-auction-history.fixture.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
if (positional.length < 2) throw new Error("Brug: node 9447-auction-history.shots.ts <før-build> <efter-build> [outDir] [--exe=<chrome>]");
const DIST = { foer: resolve(positional[0]), efter: resolve(positional[1]) } as const;
const OUT = resolve(positional[2] ?? resolve(__dirname, "../../../pr-screens/9447-auction-history"));
// Valgfri: en allerede installeret browser, når Playwright-versionen ikke matcher cachen.
const CHROME_EXE = args.find((a) => a.startsWith("--exe="))?.slice(6);
for (const dir of Object.values(DIST)) {
  if (!existsSync(resolve(dir, "index.html"))) throw new Error(`Ingen build i ${dir} (byg med VITE_PREVIEW_MOCK=1).`);
}
mkdirSync(OUT, { recursive: true });

const HISTORY = buildHistory(34);
const VIEWPORTS = {
  "1440": { width: 1440, height: 900 },
  "390": { width: 390, height: 844 },
  "360": { width: 360, height: 800 },
} as const;
type Build = keyof typeof DIST;
type Width = keyof typeof VIEWPORTS;
type Switch = "slukket" | "taendt";
type Theme = "lys" | "moerk";

async function open(browser: Browser, base: string, width: Width, state: Switch, theme: Theme): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    viewport: VIEWPORTS[width],
    deviceScaleFactor: 2,
    hasTouch: width !== "1440",
    locale: "da-DK",
    colorScheme: theme === "moerk" ? "dark" : "light",
  });
  const page = await context.newPage();
  await page.addInitScript((t: string) => {
    window.localStorage.setItem("cz_lang", "da");
    window.localStorage.setItem("cz-theme", t);
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1, necessary: true, analytics: false, marketing: false,
      email_marketing: false, updated_at: "2026-05-13T00:00:00.000Z",
    }));
  }, theme === "moerk" ? "dark" : "light");
  await installHistory(page, HISTORY);
  await page.goto(`/auctions/history?tanstackTable=${state === "taendt" ? 1 : 0}`);
  await page.locator("table[data-sortable] tbody tr").first().waitFor();
  await page.waitForFunction(() => document.querySelectorAll("table[data-sortable] tbody tr").length === 30);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  return page;
}

function measure(page: Page) {
  return page.evaluate(() => {
    const table = document.querySelector("table[data-sortable]") as HTMLTableElement;
    const rows = [...table.querySelectorAll("tbody tr")];
    const heights = rows.map((row) => Math.round(row.getBoundingClientRect().height * 10) / 10);
    const scroller = table.parentElement as HTMLElement;
    const button = [...table.querySelectorAll("tbody button")].find((b) => (b.textContent ?? "").trim() !== "" || b.getAttribute("aria-label")) as HTMLElement | undefined;
    return {
      engine: table.closest("[data-table-engine]")?.getAttribute("data-table-engine") ?? "DataTable",
      frame: table.closest("[data-table-frame]")?.getAttribute("data-table-frame") ?? null,
      columns: [...table.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").replace(/\u2060/g, "").trim()),
      rowHeightMin: Math.min(...heights),
      rowHeightMax: Math.max(...heights),
      wholeRowsAboveFold: rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= window.innerHeight; }).length,
      bidWarControl: button ? { width: Math.round(button.getBoundingClientRect().width), height: Math.round(button.getBoundingClientRect().height) } : null,
      tableWiderThanFrame: scroller.scrollWidth > scroller.clientWidth + 1,
      // Hvor meget en knap i tabellen stikker ud over tabellens ramme (0 = hel).
      buttonClipPx: Math.max(0, ...[...table.querySelectorAll("tbody button")].map((b) => Math.round(b.getBoundingClientRect().right - scroller.getBoundingClientRect().right))),
      pageScrollsSideways: document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth + 1,
      // Holdnavnets linje (spanet om linket): 20 px = én linje.
      teamNameLineHeights: [...new Set([...table.querySelectorAll("tbody a[href^='/teams/']")].map((a) => Math.round(a.parentElement!.getBoundingClientRect().height)))],
    };
  });
}

const browser = await chromium.launch({
  executablePath: CHROME_EXE,
  args: ["--font-render-hinting=none"],
  // Scrollbarerne skal med på billederne (Playwright skjuler dem ellers i headless).
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
const measurements: Record<string, unknown>[] = [];
try {
  for (const build of ["foer", "efter"] as Build[]) {
    const server = http.createServer(sirv(DIST[build], { single: true, dev: true }));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (const width of ["1440", "390", "360"] as Width[]) {
        for (const state of ["slukket", "taendt"] as Switch[]) {
          // «Før» er main i lyst tema; «efter» tages i lyst og mørkt tema.
          for (const theme of (build === "foer" ? ["lys"] : ["lys", "moerk"]) as Theme[]) {
            const page = await open(browser, base, width, state, theme);
            for (const position of ["top", "rullet"] as const) {
              if (position === "rullet") {
                await page.evaluate(() => window.scrollTo(0, 600));
                await page.waitForTimeout(300);
              }
              const file = `${build}-${width}-${state}-${theme}-${position}.png`;
              await page.screenshot({ path: resolve(OUT, file) });
              measurements.push({ file, ...(await measure(page)) });
            }
            await page.evaluate(() => window.scrollTo(0, 0));
            if (build === "efter" && width === "1440" && state === "taendt" && theme === "lys") {
              // Tabellen rullet til siden: navn og «Se budkrigen» står fast.
              await page.locator("[data-table-rail]").evaluate((el) => { el.scrollLeft = 9999; });
              await page.waitForTimeout(300);
              await page.screenshot({ path: resolve(OUT, "efter-1440-taendt-lys-rullet-til-siden.png") });
              await page.locator("[data-table-rail]").evaluate((el) => { el.scrollLeft = 0; });
              await page.getByTestId("table-columns-open").click();
              await page.getByRole("dialog").waitFor();
              await page.waitForTimeout(300);
              await page.screenshot({ path: resolve(OUT, "efter-1440-taendt-lys-kolonneark.png") });
              await page.keyboard.press("Escape");
            }
            if (build === "efter" && width === "390" && state === "taendt" && theme === "lys") {
              // «Fuld tabel»: alle kolonner er inden for rækkevidde på telefon.
              await page.getByRole("button", { name: "Fuld tabel" }).click();
              await page.waitForTimeout(400);
              await page.screenshot({ path: resolve(OUT, "efter-390-taendt-lys-fuld-tabel.png") });
            }
            await page.context().close();
          }
        }
      }
    } finally {
      server.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(resolve(OUT, "measurements.json"), `${JSON.stringify(measurements, null, 2)}\n`);
console.table(measurements.map(({ file, engine, frame, rowHeightMin, rowHeightMax, wholeRowsAboveFold, bidWarControl, tableWiderThanFrame, buttonClipPx, pageScrollsSideways, teamNameLineHeights }: any) => ({
  file, engine, frame, rowHeightMin, rowHeightMax, wholeRowsAboveFold, control: bidWarControl ? `${bidWarControl.width}x${bidWarControl.height}` : null, tableWiderThanFrame, buttonClipPx, pageScrollsSideways, teamNameLines: teamNameLineHeights.join("/"),
})));
