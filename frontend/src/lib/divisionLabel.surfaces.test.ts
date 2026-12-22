// #9464: league_divisions.label er gemt som "Division 2 — A" (#6514). Hver flade,
// der viser puljens navn, skal køre det gennem divisionLabel(), så spilleren altid
// ser "Division 2 A". Pinnes på kilden: repoet kører node --test uden jsdom.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const src = join(dirname(fileURLToPath(import.meta.url)), "..");

const SURFACES: [file: string, shown: RegExp, count: number, raw: RegExp][] = [
  ["pages/DashboardPage.jsx", /label: divisionLabel\(ownPoolRow\.label\)/g, 1, /label: ownPoolRow\.label\b/],
  ["pages/ResultaterPage.jsx", /\{divisionLabel\(p\.label\)\}<\/option>/g, 1, /\{p\.label\}<\/option>/],
  ["pages/CalendarPage.jsx", /\{divisionLabel\(p\.label\)\}<\/option>/g, 2, /\{p\.label\}<\/option>|\$\{ev\.poolLabel\}/],
  ["pages/RiderRankingsPage.jsx", /label: divisionLabel\(p\.label\)/g, 1, /label: p\.label\b/],
  ["pages/StandingsPage.jsx", /\$\{divisionLabel\(pool\.label\)\}/g, 1, /\$\{pool\.label\}/],
  ["components/racehub/PoolPicker.jsx", /divisionLabel\(p\.label\) \|\|/g, 1, /=> p\.label \|\|/],
  ["components/racehub/DivisionStartLists.jsx", /divisionLabel\(data\.pool\.label\) \|\|/g, 1, /\(data\.pool\.label \|\|/],
  ["components/TeamPalmaresTab.jsx", /\{divisionLabel\(row\.pool\.label\)\}/g, 1, /\{row\.pool\.label\}/],
  ["components/calendar/RacePeekCard.tsx", /divisionLabel\(entry\.poolLabel\)/g, 1, /^\s*entry\.poolLabel,$/m],
];

for (const [file, shown, count, raw] of SURFACES) {
  test(`#9464: ${file} viser puljens navn uden lang tankestreg`, () => {
    const source = readFileSync(join(src, file), "utf8");
    assert.equal([...source.matchAll(shown)].length, count);
    assert.doesNotMatch(source, raw);
  });
}
