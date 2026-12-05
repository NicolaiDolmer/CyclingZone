// #9074 · TanstackDataTable: virtualiseringens grænse og polstring, sorteringstilstand,
// og vagter for de kontrakter tabellen skal holde (TASTE P22).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VIRTUALIZE_ROW_THRESHOLD, shouldVirtualize, sortingStateFor, virtualPadding } from "./tanstackTableModel.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "TanstackDataTable.tsx"), "utf8");
const ridersPage = readFileSync(join(here, "../../../pages/RidersPage.jsx"), "utf8");

test("rytterdatabasens 50 rækker virtualiseres ikke; lange lister gør", () => {
  assert.equal(shouldVirtualize("auto", 50, true), false);
  assert.equal(shouldVirtualize("auto", VIRTUALIZE_ROW_THRESHOLD, true), false);
  assert.equal(shouldVirtualize("auto", VIRTUALIZE_ROW_THRESHOLD + 1, true), true);
  assert.equal(shouldVirtualize(true, 5, true), true);
  assert.equal(shouldVirtualize(false, 5000, true), false);
});

test("uden tabel-boks (siden scroller) tegnes alle rækker", () => {
  assert.equal(shouldVirtualize("auto", 5000, false), false);
  assert.equal(shouldVirtualize(true, 5000, false), false);
});

test("polstringen fylder præcis det, der ikke tegnes, uden overskriftens margen", () => {
  // Overskriften er 40 px (scrollMargin); rækkerne 10-19 af 100 á 50 px er tegnet.
  const items = [{ start: 40 + 500, end: 40 + 550 }, { start: 40 + 950, end: 40 + 1000 }];
  assert.deepEqual(virtualPadding(items, 5000, 40), { top: 500, bottom: 4000 });
  assert.deepEqual(virtualPadding([], 5000, 40), { top: 0, bottom: 0 });
});

test("sorteringstilstanden følger sidens sortKey, ikke kolonnens key", () => {
  const cols = [{ key: "name", sortKey: "firstname" }, { key: "value", sortKey: "value" }, { key: "compare" }];
  assert.deepEqual(sortingStateFor(cols, "firstname", "asc"), [{ id: "name", desc: false }]);
  assert.deepEqual(sortingStateFor(cols, "value", "desc"), [{ id: "value", desc: true }]);
  assert.deepEqual(sortingStateFor(cols, "unknown", "desc"), []);
  assert.deepEqual(sortingStateFor(cols, undefined, "desc"), []);
});

test("kontrakt: aria-sort kun på den aktive kolonne, knap i <th>, samme pil som i dag", () => {
  assert.match(source, /aria-sort=\{sortable \? ariaSortFor\(active, sortDir\) : undefined\}/);
  assert.match(source, /<button\s+type="button"\s+onClick=\{\(\) => onSort\?\.\(col\.sortKey as string\)\}/);
  assert.match(source, /<SortIndicator active=\{active\} dir=\{sortDir\} below=\{col\.tight === "matrix"\} \/>/);
});

test("kontrakt: samme cz-table-recipe og navnecelle som DataTable (intet ser anderledes ud)", () => {
  assert.match(source, /from "\.\.\/dataTableStyles\.js"/);
  assert.match(source, /renderStickyCell\(col, original, row\.index, foldCols\)/);
  // Telefonen er den uændrede D-047-gren i fase 1.
  assert.match(source, /if \(isMobile\) \{[\s\S]*<DataTable /);
});

test("kontrakt: celler læser den AKTUELLE kolonne, ikke en fanget closure", () => {
  // Siderne sender nye kolonne-literaler hver render (sammenlign/ønskeliste-state);
  // TanStack-definitionerne afhænger kun af kolonnesættets signatur.
  assert.match(source, /const colByKey = new Map\(columns\.map/);
  assert.match(source, /\[signature\]/);
});

test("rytterdatabasen vælger motoren på tanstack_table_9074 og gemmer kolonnevalget på kontoen", () => {
  assert.match(ridersPage, /setTanstackOn\(flags\.tanstack_table_9074 === true\)/);
  assert.match(ridersPage, /useAccountColumnChoice\(\s*"table_hidden_columns_rider_database"/);
  assert.match(ridersPage, /if \(!tanstack\) return <DataTable \{\.\.\.tableProps\} \/>;/);
  // Motoren hentes kun bag flaget (flag-off koster ingen bytes).
  assert.match(ridersPage, /lazyWithRetry\(\(\) =>\s*import\("\.\.\/components\/ui\/dataTable\/TanstackDataTable\.tsx"\)/);
});

const virtualRows = readFileSync(join(here, "VirtualRows.tsx"), "utf8");

test("kontrakt: scroll tegner kun nye rækker, og kolonnerne hopper ikke (målt 5/12: 27 → 56 fps)", () => {
  // Allerede tegnede rækker genbruges som samme element (React springer dem over).
  assert.match(virtualRows, /previous\.get\(item\.index\) \?\? renderRow\(/);
  // Overskrifterne låses til den største bredde, de har haft (kun vokse).
  assert.match(virtualRows, /th\.style\.minWidth = `\$\{width\}px`/);
  // Mens virtualiserings-koden hentes, tegnes ikke alle rækker.
  assert.match(source, /modelRows\.slice\(0, VIRTUAL_FALLBACK_ROWS\)/);
});

test("kontrakt: slukket kontakt = som main, også på netværket og i koden (review 5/12)", () => {
  // Kolonnevalget på kontoen hentes kun med kontakten tændt (ingen GET /api/me/ui-prefs ellers).
  assert.match(ridersPage, /"cz-riders-visible-stats",\s*tanstackOn,\s*\)/);
  // Bredde-låsen nulstilles på kolonnesættet, ikke kun antallet, og måler ikke hver render.
  assert.match(virtualRows, /\[scrollerRef, columnsKey, firstIndex, lastIndex, renderRow\]/);
  // Home/End venter på netop den række, ikke den første tegnede.
  assert.match(source, /tr\[data-row-index="\$\{target\}"\]/);
  // Ingen rå usynlige tegn i kilden.
  assert.doesNotMatch(source, /\u2060/);
});
