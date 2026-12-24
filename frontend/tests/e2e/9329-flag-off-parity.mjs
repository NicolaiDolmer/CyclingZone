// #9329 · Bevis for "slukket kontakt = præcis som før": tegner de samme sider fra to
// builds (før og efter) med slukkede kontakter og sammenligner hele siden, element for
// element, og billedet, pixel for pixel. Kun testdata.
//
//   node tests/e2e/9329-flag-off-parity.mjs <baseURL før> <baseURL efter>
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { RIVAL_TEAM } from "./fixtures.js";
import { openRiders } from "./lib/riders-standard-table.ts";

const [BEFORE, AFTER] = process.argv.slice(2);
const PATHS = ["/riders", "/riders?min_age=20", "/auctions", "/transfers", "/team", "/watchlist", "/standings", "/standings?tab=riders", "/standings?tab=global", `/teams/${RIVAL_TEAM.id}`];
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const browser = await chromium.launch();
let failed = 0;
for (const size of SIZES) {
  for (const shared of [false, true]) {
    for (const path of PATHS) {
      const capture = async (baseURL) => {
        const phone = size.width < 640;
        const context = await browser.newContext({ baseURL, viewport: size, locale: "da-DK", hasTouch: phone, isMobile: phone, reducedMotion: "reduce" });
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date("2026-12-17T12:00:00Z"));
        await openRiders(page, { flags: { tanstack_table_9074: shared } });
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(800);
        const html = await page.locator("#root").innerHTML();
        const result = {
          html: html.replace(/_r_[0-9a-z]+_/g, "_r_").replace(/react-aria\d+-/g, "react-aria-").replace(/class="([^"]*)"/g, (_, c) => `class="${c.trim().split(/\s+/).join(" ")}"`).replace(/(\/assets\/[\w.]+?)-[\w-]{8}\./g, "$1.").replaceAll(baseURL, ""),
          image: (await page.screenshot({ animations: "disabled" })).toString("base64"),
          rows: await page.locator("tbody tr").count(),
        };
        await context.close();
        return result;
      };
      const a = await capture(BEFORE);
      const b = await capture(AFTER);
      const same = a.html === b.html;
      // Samme side kan give en enkelt anden pixel fra gang til gang (indtoning, skrift).
      // Et billede tæller som ens, hvis det findes magen til i op til fire forsøg.
      const before = new Set([a.image]);
      const after = new Set([b.image]);
      const match = () => [...after].some((image) => before.has(image));
      for (let i = 0; i < 3 && !match(); i += 1) {
        before.add((await capture(BEFORE)).image);
        after.add((await capture(AFTER)).image);
      }
      const sameImage = match();
      if (!sameImage) {
        writeFileSync(`parity-${failed}-before.png`, Buffer.from(a.image, "base64"));
        writeFileSync(`parity-${failed}-after.png`, Buffer.from(b.image, "base64"));
      }
      if (!same || !sameImage) failed += 1;
      console.log(`${same ? "ens" : "FORSKEL"} | billede ${sameImage ? "ens" : "FORSKEL"} | ${size.width} px | fælles kontakt ${shared ? "tændt" : "slukket"} | ${path} | ${a.rows} rækker`);
      if (!same) {
        const i = [...a.html].findIndex((char, n) => char !== b.html[n]);
        console.log("  før:  ", a.html.slice(Math.max(0, i - 120), i + 160));
        console.log("  efter:", b.html.slice(Math.max(0, i - 120), i + 160));
      }
    }
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
