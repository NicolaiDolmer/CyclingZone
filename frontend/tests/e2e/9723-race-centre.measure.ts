// #9723 · Måling af Løbscenteret, før (kontakt slukket) og efter (tændt), på samme build
// og samme testdata. Hvert datakald svares efter 60 ms, så forskellen er antallet af
// skridt, kald og tegnearbejde, ikke netværkets luner.
//   node tests/e2e/9723-race-centre.measure.ts <baseURL> [runder]
import { chromium } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { FROZEN_NOW, installRaceCentre, type SceneName } from "./9723-race-centre-data.ts";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const ROUNDS = Number(process.argv[3] || 7);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const browser = await chromium.launch();
for (const scene of ["live", "intet-live", "ingen-loeb-i-dag"] as SceneName[]) {
  for (const on of [false, true]) {
    const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    await stabilizePage(page);
    await page.clock.setFixedTime(FROZEN_NOW);
    await installNetworkMocks(page);
    await installRaceCentre(page, scene, { on, delayMs: 60 });
    await login(page);
    const shown: number[] = [];
    const settled: number[] = [];
    let calls: string[] = [];
    page.on("request", (r) => {
      if (/\/(rest\/v1|api)\//.test(r.url()) && r.method() !== "OPTIONS") calls.push(new URL(r.url()).pathname.replace(/^\/rest\/v1\//, ""));
    });
    const ready = on ? "[data-race-centre=v2] h2" : "main h2, main h3";
    let own: string[] = [];
    for (let i = 0; i <= ROUNDS; i += 1) {
      calls = [];
      const start = performance.now();
      await page.goto("/race-centre");
      await page.locator(ready).first().waitFor();
      const first = performance.now() - start;
      await page.waitForLoadState("networkidle");
      if (i === 0) continue; // opvarmning: kode i browserens lager og kontakten husket
      shown.push(first);
      settled.push(performance.now() - start - 500); // networkidle venter selv 500 ms
      own = calls.filter((c) => /^(teams|race|races|league_divisions|riders|team_youth)|\/api\/races|race_/.test(c));
    }
    console.log(`${scene} ${on ? "ny  " : "dagens"}: første løb ${Math.round(median(shown))} ms, alt hentet ${Math.round(median(settled))} ms, sidens kald ${own.length}, alle kald ${calls.length}`);
    await context.close();
  }
}
await browser.close();
