// #9447: tegn paa mere paa fanerækker paa telefon, foer/efter.
//
// Ad-hoc capture-script (ikke i CI-suiten; testMatch fanger kun *.spec.*).
// Mock-data fra fixtures.js, aldrig rigtige spillerdata.
//
//   node tests/e2e/9447-tabs-overflow.shots.mjs <outDir> <before|after> [distDir] [port]
//
// Telefon: 360 og 390 px bred (Android-profil, touch), lys og moerk, dansk.
// Computer: 1440 x 900, lys. Scriptet starter SELV en statisk server paa den
// givne dist-mappe og lukker den igen. PW_CHROMIUM_PATH peger paa en lokal
// Chromium, hvis Playwrights egen ikke er installeret.

import { chromium, devices } from "@playwright/test";
import http from "node:http";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sirv from "sirv";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(__dirname, "../..");
const { installNetworkMocks, login, stabilizePage, waitForStableSnapshotTarget } = await import(
  pathToFileURL(resolve(__dirname, "fixtures.js")).href
);

const OUT = resolve(process.argv[2] || resolve(FRONTEND, "../pr-screens/9447-mobile-shared"));
const LABEL = process.argv[3] || "after";
const DIST = resolve(process.argv[4] || resolve(FRONTEND, "dist"));
const PORT = Number(process.argv[5] || 4391);
const BASE = `http://127.0.0.1:${PORT}`;

const PHONE_PAGES = [
  { path: "/team", name: "mit-hold" },
  { path: "/transfers", name: "transfers" },
  { path: "/standings", name: "ranglister" },
  { path: "/auctions", name: "auktioner" },
];
const DESKTOP_PAGES = [{ path: "/team", name: "mit-hold" }];

const server = http.createServer(sirv(DIST, { single: "app.html", etag: true, dev: true }));
await new Promise((ok) => server.listen(PORT, "127.0.0.1", ok));
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_PATH || undefined,
  args: ["--font-render-hinting=none"],
});

async function capture({ contextOptions, pages, suffix, theme, scrollToTabs }) {
  const context = await browser.newContext({ ...contextOptions, baseURL: BASE, colorScheme: theme });
  const page = await context.newPage();
  await page.addInitScript((t) => window.localStorage.setItem("cz-theme", t), theme);
  await page.clock.setFixedTime(new Date("2026-09-29T21:00:00Z"));
  await installNetworkMocks(page);
  await stabilizePage(page);
  await login(page);
  for (const { path, name } of pages) {
    await page.goto(path);
    await page.locator("main h1").first().waitFor({ state: "visible" });
    await page.locator('[role="tablist"]').first().waitFor({ state: "visible" });
    await page.waitForLoadState("networkidle");
    await waitForStableSnapshotTarget(page);
    if (scrollToTabs) {
      // Fanerækken skal vaere i billedet; siden rulles kun, hvis den ligger under folden.
      await page.evaluate(() => {
        const list = document.querySelector('[role="tablist"]');
        if (!list) return;
        const top = list.getBoundingClientRect().top;
        if (top > window.innerHeight * 0.5) window.scrollBy(0, top - 160);
      });
      await page.waitForTimeout(150);
    }
    const file = resolve(OUT, `${name}-${suffix}-${theme}-${LABEL}.png`);
    await page.screenshot({ path: file });
    console.log(file);
  }
  await context.close();
}

try {
  for (const width of [360, 390]) {
    for (const theme of ["light", "dark"]) {
      await capture({
        contextOptions: { ...devices["Pixel 5"], viewport: { width, height: 800 }, deviceScaleFactor: 2 },
        pages: PHONE_PAGES,
        suffix: String(width),
        theme,
        scrollToTabs: true,
      });
    }
  }
  await capture({
    contextOptions: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    pages: DESKTOP_PAGES,
    suffix: "1440",
    theme: "light",
    scrollToTabs: false,
  });
} finally {
  await browser.close();
  await new Promise((ok) => server.close(ok));
}
