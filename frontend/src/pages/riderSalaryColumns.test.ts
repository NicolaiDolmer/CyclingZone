// Rytterprofilen viste "~350 CZ$" i løn for hver rytter uden lønaftale: opslaget manglede
// current_production_value, så getRiderSalary regnede på reserveværdien 1000.
// Hver kolonneliste, hvis løn vises gennem den fælles formel, skal hente tallet.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getRiderSalary } from "../lib/marketValues.js";

const SRC = fileURLToPath(new URL("..", import.meta.url));
// Viser ikke løn for en rytter uden lønaftale: sammenligningen viser slet ikke løn, og
// rytterkortet viser kun den fastsatte løn.
const NO_ESTIMATE = new Set(["pages/RiderComparePage.jsx", "components/ui/RiderHoverCard.tsx"]);

function riderColumnLists(source: string): string[] {
  return [...source.matchAll(/`([^`]*)`|"([^"\n]*)"/g)].map((m) => m[1] ?? m[2])
    .filter((text) => /\bfirstname\b/.test(text) && /\bsalary\b/.test(text) || /\bprize_earnings_bonus, salary\b/.test(text));
}

test("hver kolonneliste med løn henter også det tal, lønnen regnes ud fra", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).map((f) => f.split(path.sep).join("/"))
    .filter((f) => /\.(jsx?|tsx?)$/.test(f) && !/\.test\.|^preview\/|patch-notes/.test(f));
  const found = files.flatMap((f) => riderColumnLists(readFileSync(path.join(SRC, f), "utf8")).map((text) => ({ f, text })));
  for (const page of ["pages/RiderStatsPage.jsx", "pages/RidersPage.jsx", "pages/WatchlistPage.jsx", "data/auctionData.ts"]) {
    assert.ok(found.some(({ f }) => f === page), `${page} læses af prøven`);
  }
  const missing = found.filter(({ f, text }) => !NO_ESTIMATE.has(f) && !/\bcurrent_production_value\b/.test(text)).map(({ f }) => f);
  assert.deepEqual(missing, []);
});

// Sider, der kan vise en rytter uden hold, skal også hente kontraktens slut og holdet.
// Uden dem viser isSalaryEstimate den gamle løn fra en udløbet kontrakt.
test("sider med ryttere uden hold henter kontraktens slut og holdet", () => {
  for (const page of ["pages/RiderStatsPage.jsx", "pages/RidersPage.jsx", "pages/WatchlistPage.jsx", "data/auctionData.ts"]) {
    const lists = riderColumnLists(readFileSync(path.join(SRC, page), "utf8")).filter((text) => /\bcurrent_production_value\b/.test(text));
    assert.ok(lists.length > 0, page);
    for (const text of lists) {
      assert.match(text, /\bcontract_end_season\b/, page);
      assert.match(text, /(?<!:)\bteam_id\b/, page);
    }
  }
});

test("uden lønaftale følger den viste løn rytteren; en fastsat løn vises uændret", () => {
  assert.notEqual(getRiderSalary({ salary: null, current_production_value: 10000 }), getRiderSalary({ salary: null }));
  assert.equal(getRiderSalary({ salary: 900, current_production_value: 10000 }), 900);
});
