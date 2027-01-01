// #9074 · TanstackDataTable: virtualiseringens grænse og polstring, sorteringstilstand,
// og vagter for de kontrakter tabellen skal holde (TASTE P22).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  VIRTUALIZE_ROW_THRESHOLD,
  ariaRowCount,
  assertUniqueSortKeys,
  duplicateSortKeys,
  shouldVirtualize,
  sortingStateFor,
  virtualPadding,
} from "./tanstackTableModel.ts";
import { ABILITY_STATS } from "../../../lib/abilities.js";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "TanstackDataTable.tsx"), "utf8");
const ridersPage = readFileSync(join(here, "../../../pages/RidersPage.jsx"), "utf8");
const engineTable = readFileSync(join(here, "EngineDataTable.tsx"), "utf8");
const teamPage = readFileSync(join(here, "../../../pages/TeamPage.jsx"), "utf8");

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
  assert.match(engineTable, /const on = flags\.tanstack_table_9074 === true;/);
  assert.match(engineTable, /return \{ on: engine === true, ready: engine !== null, rowsShown \};/);
  assert.match(ridersPage, /const engine = useTableEngine\("rider_database", \{ shared: true \}\);\s+const tableEngine = isMobile && engine\.standard \? \{ \.\.\.engine\.before, standard: false \} : engine;/);
  assert.match(ridersPage, /const tanstackOn = tableEngine\.on;/);
  assert.match(ridersPage, /<EngineDataTable\s+engine=\{tableEngine\}/);
  assert.match(ridersPage, /useAccountColumnChoice\(\s*"table_hidden_columns_rider_database"/);
  assert.match(engineTable, /if \(!Tanstack\) return <DataTable \{\.\.\.props\} \/>;/);
  // Motoren hentes kun bag flaget (flag-off koster ingen bytes).
  assert.match(engineTable, /loadWithRetry\(\(\) =>\s*import\("\.\/TanstackDataTable\.tsx"\)/);
  // G: ingen React.lazy/Suspense: fallback'en tegnede den gamle tabel, før TanStack var klar.
  for (const src of [engineTable, ridersPage, teamPage]) assert.doesNotMatch(src, /lazyWithRetry\(|<Suspense/);
  // Siderne importerer aldrig TanStack-modulet selv; kun hooken henter det, og kun tændt.
  for (const src of [ridersPage, teamPage]) assert.doesNotMatch(src, /TanstackDataTable\.tsx|loadTanstackDataTable/);
  // Erklæringen + ét kald (i chooseLoaded, som kun henter ved tændt).
  assert.equal(engineTable.match(/loadTanstackDataTable\(\)/g)?.length, 2);
  assert.match(engineTable, /if \(!on\) return choose\(false\);\s*return loadTanstackDataTable\(\)\.then\(/);
});

test("Trup bruger samme motor-valg, og kun Trups rækker venter på det", () => {
  // #9329: på telefon altid den fælles kontakts tabel; på computer også, når Mit holds egen er slukket.
  assert.match(teamPage, /const ownTable = useTableEngine\("team", \{ shared: true \}\);\s*const phoneTable = useTanstackTableEngine\(\);\s*const tableEngine = isMobile \? phoneTable : ownTable;/);
  // Slukket = som før: siden og de andre faner venter aldrig på motorvalget (review 6/12).
  assert.match(teamPage, /if \(loading\) return \(\s*<PageLoader \/>/);
  assert.doesNotMatch(teamPage, /!tableEngine\.ready\) return/);
  assert.match(teamPage, /rows=\{tableEngine\.ready \? displayRiders : \[\]\}/);
  assert.match(teamPage, /empty=\{tableEngine\.ready\s*\?[\s\S]{0,200}?: <SkeletonLines /);
  assert.match(teamPage, /<SquadTab tableEngine=\{tableEngine\}/);
  assert.match(teamPage, /<EngineDataTable\s+engine=\{tableEngine\}/);
  // Den gamle DataTable bruges ikke længere direkte på siden.
  assert.doesNotMatch(teamPage, /<DataTable\b/);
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

// ── #9074 tjekliste C/F/G (før tænding) ─────────────────────────────────────

test("C: dublet-sortKeys findes og afvises; unikke og manglende sortKeys er fine", () => {
  assert.deepEqual(duplicateSortKeys([{ sortKey: "a" }, { sortKey: "b" }, {}, { sortKey: undefined }]), []);
  assert.deepEqual(duplicateSortKeys([{ sortKey: "a" }, { sortKey: "b" }, { sortKey: "a" }, { sortKey: "a" }]), ["a"]);
  assert.throws(() => assertUniqueSortKeys([{ sortKey: "value" }, { sortKey: "value" }], "Ryttere"), /\["value"\]/);
  assert.doesNotThrow(() => assertUniqueSortKeys([{ sortKey: "value" }, { sortKey: "rating" }]));
  // Komponenten afviser i udvikling, før kolonnerne bruges.
  assert.match(source, /if \(import\.meta\.env\.DEV\) assertUniqueSortKeys\(columns, label\)/);
});

test("C: rytterdatabasens kolonner har ingen dublet-sortKeys (begge grene af hver ternary tæller)", () => {
  const keys: string[] = [];
  for (const [, expr] of ridersPage.matchAll(/sortKey:\s*([^,\n]+),/g)) {
    if (expr.trim() === "key") continue; // evne-kolonnerne: ABILITY_STATS nedenfor
    keys.push(...[...expr.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  }
  keys.push(...ABILITY_STATS.map((s: { key: string }) => s.key));
  assert.ok(keys.length > 20, `fandt kun ${keys.length} sortKeys — regex'en har mistet kolonnerne`);
  assert.deepEqual(duplicateSortKeys(keys.map((sortKey) => ({ sortKey }))), []);
});

test("F: aria-rowindex og aria-rowcount sættes altid, ikke kun ved virtualisering", () => {
  assert.equal(ariaRowCount(50, true), 51);
  assert.equal(ariaRowCount(0, true), 2); // overskrift + tom/indlæsnings-række
  assert.equal(ariaRowCount(0, false), 1);
  assert.match(source, /aria-rowcount=\{ariaRowCount\(modelRows\.length, Boolean\(empty\), hasSummary\)\}/);
  assert.match(source, /<tr aria-rowindex=\{1\}>/);
  assert.match(source, /aria-rowindex=\{index \+ 2\}/);
  assert.doesNotMatch(source, /aria-row(index|count)=\{(measure|virtual) \?/);
});

test("G: rytterne tegnes først når flagene er læst (ingen motorskift med rækker på skærmen)", () => {
  assert.match(ridersPage, /const flagsReady = tableEngine\.ready;/);
  assert.match(ridersPage, /const showRows = flagsReady && !loading && !error;/);
  assert.match(ridersPage, /const tableEmpty = loading \|\| !flagsReady \? \(/);
  // Loftet: uden svar inden FLAG_WAIT_CAP_MS tegnes den nuværende tabel.
  assert.match(engineTable, /setTimeout\(\(\) => \{\s*if \(current\) setEngine\(\(prev\) => engineAfterCap\(prev\)\);\s*\}, FLAG_WAIT_CAP_MS\)/);
  assert.match(engineTable, /clearTimeout\(cap\)/);
  // Låsen: svar efter at rytterne er tegnet ændrer ikke motoren, kun det huskede svar.
  assert.match(engineTable, /setEngine\(\(prev\) => decideEngine\(prev, on, rowsShown\.current\)\)/);
  assert.match(engineTable, /useRowsShownLock\(engine, hasRows\);/);
  assert.match(engineTable, /useLayoutEffect\(\(\) => \{\s*if \(shown\) engine\.rowsShown\.current = true;/);
  assert.match(engineTable, /writeCachedEngine\(defaultEngineStorage\(\), on\);/);
  // Tændt: motoren er hentet, før den vælges, og det nyeste bud vinder.
  assert.match(engineTable, /\(\) => \{ if \(mine === latest\) choose\(true\); \}/);
});
