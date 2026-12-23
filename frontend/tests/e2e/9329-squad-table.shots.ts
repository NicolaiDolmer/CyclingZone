// #9329 · Før/efter-billeder og mål af Mit holds trup på tabelstandarden.
// Ad-hoc capture-script, ikke en del af CI-suiten (testMatch fanger kun *.spec.*).
//
// Kører mod e2e-buildet (`npm run test:e2e -- tests/e2e/9329-squad-table-standard.spec.ts`
// lægger det i dist). Alle ryttere er opdigtede (9329-squad-table.fixture.ts).
//
//   node tests/e2e/9329-squad-table.shots.ts <dist> <outDir>
import { chromium } from "@playwright/test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sirv from "sirv";
import { openSquad } from "./9329-squad-table.fixture.ts";

const [dist, out] = process.argv.slice(2);
if (!dist || !out) throw new Error("Brug: node tests/e2e/9329-squad-table.shots.ts <dist> <outDir>");
mkdirSync(resolve(out), { recursive: true });
const server = http.createServer(sirv(resolve(dist), { single: true, dev: true }));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const browser = await chromium.launch({ args: ["--font-render-hinting=none"], ignoreDefaultArgs: ["--hide-scrollbars"] });
const measured: Record<string, unknown>[] = [];
try {
  for (const [width, height] of [[1440, 900], [1920, 1080], [390, 844]] as const) {
    // Tredje billede, kun på computer: spilleren har selv flyttet Status hen efter navnet.
    for (const look of width < 640 ? ["foer", "efter"] : ["foer", "efter", "efter-status-foerst"]) {
      const tableSwitch = look !== "foer";
      const phone = width < 640;
      const context = await browser.newContext({ baseURL: base, viewport: { width, height }, locale: "da-DK", isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1 });
      const page = await context.newPage();
      await openSquad(page, { tableSwitch, ...(look === "efter-status-foerst" ? { prefs: { table_column_order_team: "badges,rating,best_role,potential,prognosis,type,age,value,salary,contract,popularity" } } : {}) });
      for (const view of ["Overblik", "Evner"]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        await page.waitForTimeout(400);
        const file = `mit-hold-${width}-${look}-${view.toLowerCase()}.png`;
        await page.locator("main table").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: resolve(out, file) });
        measured.push({ file, ...(await page.evaluate(() => {
          const table = document.querySelector("main table")!;
          const trs = [...table.querySelectorAll("tbody tr")];
          const ths = [...table.querySelectorAll("thead th")].filter((th) => th.getBoundingClientRect().width > 0);
          const box = table.parentElement!;
          return {
            rowHeights: [...new Set(trs.map((tr) => Math.round(tr.getBoundingClientRect().height * 10) / 10))],
            rowsOnScreen: trs.filter((tr) => { const b = tr.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }).length,
            tableWidth: table.scrollWidth,
            frameWidth: box.clientWidth,
            columns: ths.map((th) => `${(th as HTMLElement).dataset.colKey ?? th.textContent}:${Math.round(th.getBoundingClientRect().width)}`),
          };
        })) });
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
writeFileSync(resolve(out, "measurements.json"), JSON.stringify(measured, null, 2));
for (const m of measured) console.log(JSON.stringify(m));
