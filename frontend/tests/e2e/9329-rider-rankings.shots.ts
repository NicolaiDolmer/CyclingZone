// #9329: før/efter-billeder og målinger af Rytterranglisten på tabelstandarden.
// Kører mod et mock-build (VITE_PREVIEW_MOCK=1), hvor kontakten table_rider_rankings_9329
// styres af ?newTables=off|rider_rankings (preview/betaAccessMock.js). Mockens to ryttere
// er for få til at vise rul, så scriptet lægger 60 opdigtede ryttere ind foran
// mockens fetch (kun i denne browser, intet i appens kode). Ingen spillerdata.
//
//   node tests/e2e/9329-rider-rankings.shots.ts <baseURL> <outDir>
//
// Skriver billeder (1440x900 og 390x844, lys og mørk, øverst og rullet) og
// measurements.json: rækkehøjde, hele rækker over folden, overskriftens top
// efter rul, navneblokkens venstre kant efter vandret rul og scrollbarens plads.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { rankingRiders, rankingStats, type RankingRider } from "./9329-rider-rankings.data.ts";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const OUT = resolve(process.argv[3] || "../artifacts/9329-rider-rankings");
mkdirSync(OUT, { recursive: true });

const RIDERS = rankingRiders(60);
const STATS = rankingStats(RIDERS);

// Lægges foran appens mock-fetch: appen sætter window.fetch = mock; sætteren
// gemmer mocken, og de to rangliste-kald besvares her.
function installRows({ riders, stats }: { riders: RankingRider[]; stats: Record<string, unknown>[] }) {
  const native = window.fetch;
  let app: typeof window.fetch | null = null;
  const reply = (body: unknown[]) => Promise.resolve(new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "content-range": `0-${Math.max(0, body.length - 1)}/${body.length}` },
  }));
  const outer = (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    const url = new URL(href, window.location.origin);
    if (url.pathname.endsWith("/api/rankings/riders") && !url.searchParams.has("top") && !url.searchParams.has("rider_ids")) {
      const seasonId = url.searchParams.get("season_id");
      return Promise.resolve(new Response(JSON.stringify({ data: stats.map((s) => ({ ...s, season_id: seasonId })) }), {
        status: 200, headers: { "content-type": "application/json" },
      }));
    }
    if (url.pathname.endsWith("/rest/v1/riders") && (url.searchParams.get("select") ?? "").includes("is_retired")) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const range = headers.get("range") ?? "";
      const from = Number(String(range).split("-")[0]) || Number(url.searchParams.get("offset")) || 0;
      return reply(from > 0 ? [] : riders);
    }
    return (app ?? native)(input, init);
  };
  Object.defineProperty(window, "fetch", {
    configurable: true,
    get: () => (app ? outer : native),
    set: (value: typeof window.fetch) => { app = value; },
  });
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const table = document.querySelector('table[aria-label]')!;
    const rows = [...table.querySelectorAll("tbody tr")];
    // Overskriftens celler står fast (ikke rækken), så cellen måles.
    const head = table.querySelector("thead th");
    const first = rows[0]?.getBoundingClientRect();
    const fold = window.innerHeight - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cz-mobile-nav-offset")) || 0);
    const whole = rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= fold; }).length;
    const rail = document.querySelector("[data-table-rail]");
    const scroller = (document.querySelector("[data-table-frame] > [role=region]") ?? table.parentElement)!;
    const sc = scroller.getBoundingClientRect();
    return {
      engine: document.querySelector("[data-table-engine]")?.getAttribute("data-table-engine") ?? "datatable",
      frame: document.querySelector("[data-table-frame]")?.getAttribute("data-table-frame") ?? null,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      scrollY: Math.round(window.scrollY),
      rowHeight: first ? Math.round(first.height * 10) / 10 : null,
      rowCount: rows.length,
      wholeRowsAboveFold: whole,
      headTop: Math.round(head!.getBoundingClientRect().top),
      firstRowTop: first ? Math.round(first.top) : null,
      nameCellLeft: Math.round(rows[0]?.firstElementChild?.getBoundingClientRect().left ?? -1),
      tableWidth: Math.round(table.getBoundingClientRect().width),
      cardWidth: Math.round(table.closest(".rounded-cz")?.getBoundingClientRect().width ?? 0),
      scrollerClientWidth: scroller.clientWidth,
      scrollerScrollWidth: scroller.scrollWidth,
      overflowsX: scroller.scrollWidth > scroller.clientWidth + 1,
      scrollerBottom: Math.round(sc.bottom),
      rail: rail ? { top: Math.round(rail.getBoundingClientRect().top), bottom: Math.round(rail.getBoundingClientRect().bottom), fromViewportBottom: Math.round(window.innerHeight - rail.getBoundingClientRect().bottom) } : null,
      ownScrollbarBelowViewport: !rail && scroller.scrollWidth > scroller.clientWidth + 1 ? Math.round(sc.bottom - window.innerHeight) : null,
      docScrollWidth: document.documentElement.scrollWidth,
    };
  });
}

// PW_CHROMIUM: sti til en anden Chromium end Playwrights egen (fx i en sky-container).
// Playwright skjuler scrollbarer i hovedløs tilstand; her skal de ses og måles.
const browser = await chromium.launch({
  args: ["--font-render-hinting=none"],
  ignoreDefaultArgs: ["--hide-scrollbars"],
  executablePath: process.env.PW_CHROMIUM || undefined,
});
const results: Record<string, Record<string, Awaited<ReturnType<typeof measure>> | null>> = {};
for (const mode of ["before", "after"]) {
  for (const [vw, vh, device] of [[1440, 900, "desktop"], [390, 844, "phone"]] as const) {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: vw, height: vh },
        deviceScaleFactor: 2,
        locale: "da-DK",
        hasTouch: device === "phone",
        isMobile: device === "phone",
      });
      await context.addInitScript(installRows, { riders: RIDERS, stats: STATS });
      await context.addInitScript(([t]) => {
        try {
          localStorage.setItem("cz-theme", t);
          localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, decidedAt: "2026-01-01T00:00:00.000Z" }));
        } catch { /* privat tilstand: temaet sættes også efter indlæsning */ }
      }, [theme]);
      if (mode === "after") await context.addInitScript(() => localStorage.setItem("cz-table-standard:rider_rankings", "1"));
      const page = await context.newPage();
      await page.goto(`${BASE}/standings?tab=riders&newTables=${mode === "after" ? "rider_rankings" : "off"}`);
      await page.locator("table[aria-label] tbody tr").nth(20).waitFor();
      await page.evaluate((t) => {
        if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
        else document.documentElement.removeAttribute("data-theme");
      }, theme);
      await page.waitForTimeout(400);
      const name = `${mode}-${vw}x${vh}-${theme}`;
      const top = await measure(page);
      await page.screenshot({ path: resolve(OUT, `${name}-top.png`) });
      await page.evaluate(() => window.scrollTo(0, 900));
      await page.waitForTimeout(300);
      const scrolled = await measure(page);
      await page.screenshot({ path: resolve(OUT, `${name}-scrolled.png`) });
      let sideways = null;
      if (device === "desktop") {
        await page.evaluate(() => {
          const el = document.querySelector("[data-table-rail]") ?? document.querySelector("[data-table-frame] > [role=region]") ?? document.querySelector("table[aria-label]")!.parentElement;
          el!.scrollLeft = 300;
        });
        await page.waitForTimeout(300);
        sideways = await measure(page);
        await page.screenshot({ path: resolve(OUT, `${name}-scrolled-sideways.png`) });
      }
      results[name] = { top, scrolled, sideways };
      if (device === "desktop") {
        // Kolonnevalget (arket med grupper efter, menuen før) og visningen «Sejre».
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          for (const el of document.querySelectorAll("[data-table-rail], [data-table-frame] > [role=region], .overflow-x-auto")) el.scrollLeft = 0;
        });
        await page.getByTestId("table-columns-open").click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: resolve(OUT, `${name}-columns.png`) });
        await page.keyboard.press("Escape");
        await page.locator('[data-testid="table-title-bar"] select').first().selectOption("wins");
        await page.waitForTimeout(400);
        results[name].wins = await measure(page);
        await page.screenshot({ path: resolve(OUT, `${name}-wins.png`) });
      }
      await context.close();
    }
  }
}
await browser.close();
writeFileSync(resolve(OUT, "measurements.json"), `${JSON.stringify(results, null, 2)}\n`);
for (const [name, r] of Object.entries(results)) {
  const { top, scrolled, sideways, wins } = r;
  if (!top || !scrolled) continue;
  console.log(name, JSON.stringify({ engine: top.engine, frame: top.frame, rowHeight: top.rowHeight, wholeTop: top.wholeRowsAboveFold, wholeScrolled: scrolled.wholeRowsAboveFold, headTopScrolled: scrolled.headTop, rail: top.rail, ownBarBelow: top.ownScrollbarBelowViewport, nameLeftSideways: sideways?.nameCellLeft, table: top.tableWidth, card: top.cardWidth, winsTable: wins?.tableWidth, winsCard: wins?.cardWidth, doc: top.docScrollWidth }));
}
