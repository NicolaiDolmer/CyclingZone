import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// SortIndicator deles af SortableTh, DataTable og Table.Th.
//
// #3188 gav en inaktiv sorterbar kolonne en dæmpet to-vejs-pil, så en
// overskrift ikke "lignede en kontrol, men intet skete" på touch.
// #9065 (ejer 3/12) afløste det: pilene på ALLE sorterbare overskrifter fyldte
// for meget. Nu viser kun den AKTIVE sortering en pil. En inaktiv kolonne er
// stadig en knap og viser en svag pil ved hover og tastaturfokus; skærmlæsere
// hører "sortable" (aria-description) og retningen (aria-sort, kun på den
// aktive <th>). Mønstret er modern-web-guidance `sortable-table`.
//
// Kilde-tekst-test (samme mønster som table.source.test.js/page.source.test.js)
// fremfor render — .test.js køres via rå `node --test` uden JSX-loader, så en
// .jsx-fil kan ikke importeres direkte her.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "SortableTh.jsx"), "utf8");
const dataTable = readFileSync(join(here, "DataTable.jsx"), "utf8");
const table = readFileSync(join(here, "Table.jsx"), "utf8");

function sortIndicatorBody() {
  const match = src.match(/export function SortIndicator\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(match, "kunne ikke finde SortIndicator-funktionskroppen i SortableTh.jsx");
  return match[1];
}

test("#9065: en inaktiv kolonne viser ingen pil i hvile, men en svag pil ved hover og fokus", () => {
  const body = sortIndicatorBody();
  assert.match(body, /opacity-0/, "inaktiv pil skal være skjult i hvile");
  assert.match(body, /group-hover\/sort:opacity-50/, "hover på knappen skal vise den svage pil");
  assert.match(body, /group-focus-visible\/sort:opacity-50/, "tastaturfokus skal vise den svage pil");
  assert.doesNotMatch(src, /\bSortIcon\b/, "den dæmpede to-vejs-pil (#3188) er afløst af #9065");
});

test("SortIndicator returnerer aldrig null: pladsen er reserveret, så overskriften ikke hopper", () => {
  const body = sortIndicatorBody();
  assert.doesNotMatch(body, /return\s+null/);
  assert.match(body, /aria-hidden="true"/, "pilen er dekorativ; retningen bæres af aria-sort");
});

test("SortIndicator viser ArrowUpIcon/ArrowDownIcon for den AKTIVE kolonne, styret af dir", () => {
  const body = sortIndicatorBody();
  assert.match(src, /import\s*\{[^}]*\bArrowUpIcon\b[^}]*\bArrowDownIcon\b[^}]*\}/);
  assert.match(body, /ArrowUpIcon/);
  assert.match(body, /ArrowDownIcon/);
  assert.match(body, /dir\s*!==\s*["']desc["']/, "retningsvalget skal stadig afhænge af sortDir");
});

test("aria-sort kun på den aktive kolonne, aldrig \"none\" (sortable-table, #9065)", () => {
  const helper = src.match(/export function ariaSortFor\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(helper, "ariaSortFor mangler");
  assert.match(helper[1], /if\s*\(!active\)\s*return undefined/);
  for (const [name, file] of [["SortableTh.jsx", src], ["DataTable.jsx", dataTable], ["Table.jsx", table]]) {
    assert.match(file, /aria-sort=\{[^}]*ariaSortFor\(active,\s*sortDir\)/, `${name} skal bruge ariaSortFor`);
    assert.doesNotMatch(file, /:\s*["']none["']\)?\s*:\s*undefined|["']none["']\}/, `${name} må ikke sætte aria-sort="none"`);
  }
});

test("alle tre sorterbare overskrifter: klik på en <button> i <th> med aria-description", () => {
  for (const [name, file] of [["SortableTh.jsx", src], ["DataTable.jsx", dataTable], ["Table.jsx", table]]) {
    assert.match(
      file,
      /<button\s+type="button"\s+onClick=\{\(\)\s*=>\s*onSort\((?:col\.)?sortKey\)\}\s+aria-description=\{t\(["']table\.sortable["']\)\}/,
      `${name}: sorteringen skal ejes af en native <button> med aria-description`,
    );
    // Regressions-guard for #4989-fundet: <th> må IKKE selv have onClick
    // (den ikke-fokuserbare klikflade tastatur-brugere ikke kunne nå).
    assert.doesNotMatch(file, /<th\s[^>]*onClick=/, `${name}: onClick må ikke ligge direkte på <th>`);
  }
});

test("den aktive overskrift er blæk, ikke guld (én gold primary pr. view, TASTE)", () => {
  for (const file of [src, dataTable, table]) {
    assert.doesNotMatch(file, /active \? "text-cz-accent-t\/80"/);
  }
});

test("aria-sort bliver på <th> (den semantiske tabel-celle), selvom klikket sidder på en indre <button>", () => {
  const thBlock = src.match(/<th\s+title=\{title\}[\s\S]*?>/);
  assert.ok(thBlock, "kunne ikke finde <th>-åbningstagget (med title-prop) i SortableTh.jsx");
  assert.match(thBlock[0], /aria-sort=/, "aria-sort skal stå på <th>, ikke kun på den indre knap");
});
