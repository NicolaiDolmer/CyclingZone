// #9329 · Måler første tegning og sortering med 3.200 rækker i de tre tabeller, i en bygget
// Storybook (npm run build-storybook). Medianen af RUNS kørsler; tiden går fra klikket, til
// browseren har malet de nye rækker.
//
//   node tests/storybook/table-perf.mjs [rækker]
import { chromium } from "@playwright/test";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../storybook-static/", import.meta.url));
const ROWS = Number(process.argv[2] ?? 3200);
const RUNS = 5;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

const server = createServer((req, res) => {
  const path = normalize(new URL(req.url, "http://x").pathname).replace(/^[\\/]+/, "");
  const file = join(ROOT, path);
  if (!file.startsWith(ROOT) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  return createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const median = (values) => Math.round([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]);

const browser = await chromium.launch();
const result = [];
for (const [device, viewport, cpu] of [["computer", { width: 1440, height: 900 }, 1], ["telefon, 4x langsommere", { width: 390, height: 844 }, 4]]) {
  for (const engine of ["old", "tanstack", "standard"]) {
    const first = [];
    const sorts = [];
    let nodes = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const page = await browser.newPage({ viewport });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      await page.addInitScript(() => {
        new MutationObserver((_, observer) => {
          if (!document.querySelector("[data-perf-sort] tbody tr")) return;
          observer.disconnect();
          requestAnimationFrame(() => setTimeout(() => { window.perfFirst = performance.now(); }));
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto(`${base}/iframe.html?id=perf-table--rows&viewMode=story&args=engine:${engine};rows:${ROWS}`);
      await page.waitForFunction(() => window.perfFirst);
      first.push(await page.evaluate(() => window.perfFirst - performance.getEntriesByType("navigation")[0].domInteractive));
      await page.waitForTimeout(500);
      sorts.push(await page.evaluate(() => new Promise((resolve) => {
        const button = [...document.querySelectorAll("th button")].find((b) => b.textContent.startsWith("Alder"));
        const start = performance.now();
        button.click();
        requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - start)));
      })));
      nodes = await page.evaluate(() => document.querySelectorAll("tbody tr").length);
      await page.close();
    }
    result.push({ enhed: device, tabel: engine, "første tegning (ms)": median(first), "sortering (ms)": median(sorts), "rækker i siden": nodes });
  }
}
await browser.close();
server.close();
console.table(result);
