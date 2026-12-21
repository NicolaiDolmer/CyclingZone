// #9329 · Før/efter-billeder og mål af Transfers (Marked) på tabelstandarden.
// Ad-hoc capture-script, ikke en del af CI-suiten (testMatch fanger kun *.spec.*).
//
// Kører mod en MOCK-build (VITE_PREVIEW_MOCK=1), så intet spillerdata kommer med.
// Opslagene er opdigtede (9329-transfers-table.fixture.ts). «Før» er kontakten
// slukket (?newTables=off), «efter» er kontakten tændt (?newTables=transfers).
//
//   VITE_PREVIEW_MOCK=1 npx vite build --outDir <mappe>
//   node tests/e2e/9329-transfers-table.shots.ts <mappe> [outDir] [--exe=<chrome>]
//
// Skriver billederne og measurements.json i outDir (standard: pr-screens/9329-transfers).
import { chromium } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sirv from "sirv";
import { buildListings, installListings } from "./9329-transfers-table.fixture.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const DIST = resolve(positional[0] ?? resolve(__dirname, "../../dist"));
const OUT = resolve(positional[1] ?? resolve(__dirname, "../../../pr-screens/9329-transfers"));
// Valgfri: en allerede installeret browser, når Playwright-versionen ikke matcher cachen.
const CHROME_EXE = args.find((a) => a.startsWith("--exe="))?.slice(6);
if (!existsSync(resolve(DIST, "index.html"))) throw new Error(`Ingen build i ${DIST} (byg med VITE_PREVIEW_MOCK=1).`);
mkdirSync(OUT, { recursive: true });

const LISTINGS = buildListings(40);
const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;
type Device = keyof typeof VIEWPORTS;
type State = "before" | "after";
type Theme = "light" | "dark";

interface Measurement {
  file: string;
  state: State;
  device: Device;
  theme: Theme;
  position: string;
  engine: string;
  frame: string | null;
  rowHeight: number;
  controlHeight: number | null;
  wholeRowsAboveFold: number;
  /** Hvor den vandrette scrollbar står: afstand fra dens underkant til skærmens underkant (0 = på kanten, negativ = under skærmen). */
  scrollbarBottomToScreenEdge: number | null;
  scrollbarOnScreen: boolean | null;
  /** Antal rulleflader spilleren har lodret (siden, og evt. tabellens egen boks). */
  verticalScrollSurfaces: number;
  headerTop: number;
  pageScrollsSideways: boolean;
}

async function open(browser: Browser, base: string, state: State, device: Device, theme: Theme): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    viewport: VIEWPORTS[device],
    deviceScaleFactor: 2,
    isMobile: device === "phone",
    hasTouch: device === "phone",
    locale: "da-DK",
    colorScheme: theme,
  });
  const page = await context.newPage();
  await page.addInitScript((t: string) => {
    window.localStorage.setItem("cz_lang", "da");
    window.localStorage.setItem("cz-theme", t);
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1, necessary: true, analytics: false, marketing: false,
      email_marketing: false, updated_at: "2026-05-13T00:00:00.000Z",
    }));
  }, theme);
  await installListings(page, LISTINGS);
  if (state === "after") await page.addInitScript(() => localStorage.setItem("cz-table-standard:transfers", "1"));
  await page.goto(`/transfers?tab=market&newTables=${state === "after" ? "transfers" : "off"}`);
  await page.locator("table[data-sortable] tbody tr").first().waitFor();
  await page.waitForFunction((n) => document.querySelectorAll("table[data-sortable] tbody tr").length === n, LISTINGS.length);
  await page.evaluate(() => document.fonts.ready);
  if (state === "after" && device === "desktop") await page.locator('[data-table-engine="standard"]').waitFor();
  return page;
}

function measure(page: Page) {
  return page.evaluate(() => {
    const table = document.querySelector("table[data-sortable]") as HTMLTableElement;
    const rows = [...table.querySelectorAll("tbody tr")];
    const scroller = table.parentElement as HTMLElement;
    const rail = document.querySelector("[data-table-rail]") as HTMLElement | null;
    const viewport = window.innerHeight;
    const overflows = scroller.scrollWidth > scroller.clientWidth + 1;
    // Scrollbaren står i skinnen (tabelstandarden) eller i bunden af tabellens egen rulleflade.
    const bar = rail ?? scroller;
    const barBottom = bar.getBoundingClientRect().bottom;
    const style = getComputedStyle(scroller);
    const ownVertical = /(auto|scroll)/.test(style.overflowY) && scroller.scrollHeight > scroller.clientHeight + 1;
    const action = table.querySelector("tbody [data-testid^='market-action-'], tbody [data-testid^='market-more-']") as HTMLElement | null;
    return {
      engine: table.closest("[data-table-engine]")?.getAttribute("data-table-engine") ?? "DataTable (hidtidig)",
      frame: table.closest("[data-table-frame]")?.getAttribute("data-table-frame") ?? null,
      rowHeight: Math.round(rows[1].getBoundingClientRect().height * 10) / 10,
      controlHeight: action ? Math.round(action.getBoundingClientRect().height) : null,
      wholeRowsAboveFold: rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= viewport; }).length,
      scrollbarBottomToScreenEdge: overflows ? Math.round((viewport - barBottom) * 10) / 10 : null,
      scrollbarOnScreen: overflows ? barBottom <= viewport + 0.5 && barBottom > 0 : null,
      verticalScrollSurfaces: 1 + (ownVertical ? 1 : 0),
      headerTop: Math.round(table.querySelector("thead th")!.getBoundingClientRect().top * 10) / 10,
      pageScrollsSideways: document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth + 1,
    };
  });
}

/** Rul som en spiller: hjulet over tabellens midte (telefon: siden rulles). */
async function scrollDown(page: Page, device: Device) {
  if (device === "phone") {
    await page.evaluate(() => window.scrollTo(0, 600));
  } else {
    const box = await page.locator("table[data-sortable]").boundingBox();
    await page.mouse.move(box!.x + 300, Math.min(box!.y + 200, VIEWPORTS.desktop.height - 100));
    await page.mouse.wheel(0, 600);
  }
  await page.waitForTimeout(400);
}

const server = http.createServer(sirv(DIST, { single: true, dev: true }));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
// Scrollbarerne skal med på billederne (Playwright skjuler dem ellers i headless).
const browser = await chromium.launch({
  executablePath: CHROME_EXE,
  args: ["--font-render-hinting=none"],
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
const measurements: Measurement[] = [];
try {
  for (const state of ["before", "after"] as const) {
    for (const device of ["desktop", "phone"] as const) {
      for (const theme of ["light", "dark"] as const) {
        const page = await open(browser, base, state, device, theme);
        for (const position of ["top", "scrolled"] as const) {
          if (position === "scrolled") await scrollDown(page, device);
          const file = `${state}-${device}-${theme}-${position}.png`;
          await page.screenshot({ path: resolve(OUT, file) });
          measurements.push({ file, state, device, theme, position, ...(await measure(page)) });
        }
        // Efter, computer, lyst: tabellen rullet til siden, og kolonnearket.
        if (state === "after" && device === "desktop" && theme === "light") {
          await page.locator("[data-table-frame] [role='region']").evaluate((el) => { el.scrollLeft = 260; });
          await page.waitForTimeout(300);
          const sideways = "after-desktop-light-scrolled-sideways.png";
          await page.screenshot({ path: resolve(OUT, sideways) });
          measurements.push({ file: sideways, state, device, theme, position: "scrolled down and sideways", ...(await measure(page)) });
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.getByTestId("table-columns-open").click();
          await page.getByRole("dialog").waitFor();
          await page.waitForTimeout(300);
          await page.screenshot({ path: resolve(OUT, "after-desktop-light-column-sheet.png") });
        }
        await page.context().close();
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
writeFileSync(resolve(OUT, "measurements.json"), `${JSON.stringify(measurements, null, 2)}\n`);
console.table(measurements.map(({ file, engine, frame, rowHeight, controlHeight, wholeRowsAboveFold, scrollbarBottomToScreenEdge, verticalScrollSurfaces, headerTop }) => ({
  file, engine, frame, rowHeight, controlHeight, wholeRowsAboveFold, scrollbarBottomToScreenEdge, verticalScrollSurfaces, headerTop,
})));
