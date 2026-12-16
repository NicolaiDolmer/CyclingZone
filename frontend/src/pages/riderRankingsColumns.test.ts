// #9329 · Rytterranglisten på tabelstandarden (TASTE P25) bag tanstack_table_9074.
// Kører med `node --test`: reglerne for kolonnevalget i begge former (kontakten
// slukket og tændt) og en kildekode-vagt for, at siden tegner med den fælles tabel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COLUMNS_STORAGE_KEY,
  COLUMN_GROUP_LABEL_KEYS,
  HIDEABLE_KEYS,
  OPTIONAL_COLS,
  RIDER_COLUMN_KEY,
  STANDARD_COLUMNS,
  WIN_VIEW_KEYS,
  defaultColumnVisibility,
  defaultHiddenColumns,
  hiddenInView,
  loadColumnVisibility,
  mergeHiddenFromSheet,
  readHiddenColumns,
  sheetColumns,
  standardColumnKeys,
  usesTableStandard,
  writeHiddenColumns,
} from "./riderRankingsColumns.ts";
import { buildColumnSheet } from "../components/ui/dataTable/columnSheet.ts";
import { columnCounts } from "../components/ui/dataTable/tanstackTableModel.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pageSource = readFileSync(join(__dirname, "RiderRankingsPage.jsx"), "utf8");
// Kommentarer nævner tabel-elementer i tekst; vagten gælder kun selve koden.
const pageCode = pageSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const localesDir = join(__dirname, "..", "..", "public", "locales");

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}
const stored = (value: unknown) => memoryStorage({ [COLUMNS_STORAGE_KEY]: JSON.stringify(value) });
const sorted = (set: Iterable<string>) => [...set].sort();
const JERSEY_DAYS = ["green_days", "polka_days", "white_days", "yellow_days"];

// ── Kontakten slukket: som før ───────────────────────────────────────────────

test("slukket: standardvalget er top 3 og top 10 vist, trøjedagene skjult", () => {
  assert.deepEqual(defaultColumnVisibility(), {
    top3: true, top10: true, yellow_days: false, green_days: false, polka_days: false, white_days: false,
  });
  assert.deepEqual(loadColumnVisibility(memoryStorage()), defaultColumnVisibility());
  assert.deepEqual(loadColumnVisibility(null), defaultColumnVisibility());
});

test("slukket: det gemte valg læses, og kun de seks valgfri kolonner", () => {
  const visible = loadColumnVisibility(stored({ top3: false, yellow_days: true, team: false, points: false, ukendt: true }));
  assert.equal(visible.top3, false);
  assert.equal(visible.yellow_days, true);
  assert.equal(visible.top10, true, "kolonne uden gemt valg følger standarden");
  assert.deepEqual(Object.keys(visible).sort(), OPTIONAL_COLS.map((c) => c.key).sort());
});

test("slukket: ulæseligt eller forkert formet lager giver standardvalget", () => {
  for (const raw of ["{ikke json", "[\"top3\"]", "null", "7"]) {
    assert.deepEqual(loadColumnVisibility(memoryStorage({ [COLUMNS_STORAGE_KEY]: raw })), defaultColumnVisibility(), raw);
  }
});

test("slukket: siden bruger stadig den gamle kolonne-menu og sin egen nation-kolonne", () => {
  assert.match(pageSource, /standard\s*\?\s*buildColumnSheet\(/, "kolonnearket må kun bygges med tabelstandarden");
  assert.match(pageSource, /\.\.\.\(standard \? \[\] : \[\{\s*key: "nation"/, "nation-kolonnen står som før, når standarden er slukket");
  assert.match(pageSource, /hiddenColumns=\{standard \? hiddenInView\(hiddenCols, showWins\) : null\}/, "uden standarden må tabellen ikke få skjulte kolonner");
  assert.match(pageSource, /dense=\{standard\}/, "rækkehøjden ændres kun med standarden");
});

// ── Kontakten tændt: tabelstandarden ─────────────────────────────────────────

test("standarden gælder kun på computer med kontakten tændt", () => {
  assert.equal(usesTableStandard(true, false), true);
  assert.equal(usesTableStandard(true, true), false, "telefonen tegner D-047-tabellen som før");
  assert.equal(usesTableStandard(false, false), false);
  assert.equal(usesTableStandard(false, true), false);
});

test("tændt: siden tegner med den fælles tabel og ikke med DataTable eller sin egen tabel", () => {
  assert.match(pageSource, /<EngineDataTable\b/, "tabellen skal tegnes af EngineDataTable (som vælger TanstackDataTable)");
  assert.match(pageSource, /engine=\{tableEngine\}/, "motorvalget skal komme fra useTanstackTableEngine");
  assert.match(pageSource, /useTanstackTableEngine\(\)/);
  assert.doesNotMatch(pageCode, /<DataTable\b/, "siden må ikke tegne den gamle DataTable uden om motorvalget");
  assert.doesNotMatch(pageCode, /<(table|thead|tbody|tr|td|th)\b/, "siden må ikke have håndbygget tabel-markup");
  assert.doesNotMatch(pageSource, /from "\.\.\/components\/ui\/DataTable/, "DataTable må ikke importeres direkte");
});

test("tændt: sortering og kolonnevalg går gennem tabellens egne props", () => {
  const call = pageSource.slice(pageSource.indexOf("<EngineDataTable"));
  for (const prop of ["sort={sortKey}", "sortDir={sortAsc ? \"asc\" : \"desc\"}", "onSort={handleSort}", "hiddenColumns={"]) {
    assert.ok(call.includes(prop), `EngineDataTable skal have ${prop}`);
  }
});

test("tændt: arket har alle kolonner i grupper, og navneblokken er låst", () => {
  const sheet = sheetColumns(false, (key) => key);
  assert.deepEqual(sheet.map((c) => c.key), STANDARD_COLUMNS.map((c) => c.key));
  assert.deepEqual(sheet.filter((c) => c.locked).map((c) => c.key), [RIDER_COLUMN_KEY]);
  assert.deepEqual([...new Set(sheet.map((c) => c.group))], ["rider", "results", "wins", "jerseys"]);
  assert.equal(new Set(sheet.map((c) => c.key)).size, sheet.length, "ingen kolonne står to gange");
});

test("tændt: tælleren «Kolonner N/M» er 14 af 18 med standardvalget", () => {
  const hidden = defaultHiddenColumns();
  assert.deepEqual(sorted(hidden), JERSEY_DAYS);
  assert.deepEqual(columnCounts(sheetColumns(false, (key) => key), hidden), { count: 14, total: 18 });
  const sheet = buildColumnSheet({
    columns: sheetColumns(false, (key) => key),
    hidden,
    setHidden: () => {},
    groupLabel: (group) => COLUMN_GROUP_LABEL_KEYS[group] ?? group,
    label: "Vis kolonner",
  });
  assert.equal(sheet.count, 14);
  assert.equal(sheet.total, 18);
});

test("tændt: det gamle enhedsvalg er startpunktet (ingen mister et valg)", () => {
  const hidden = readHiddenColumns(stored({ top3: false, top10: true, yellow_days: true, green_days: false, polka_days: false, white_days: false }));
  assert.deepEqual(sorted(hidden), ["green_days", "polka_days", "top3", "white_days"]);
  assert.deepEqual(sorted(readHiddenColumns(memoryStorage())), JERSEY_DAYS, "intet gemt valg = standarden");
  assert.deepEqual(sorted(readHiddenColumns(memoryStorage({ [COLUMNS_STORAGE_KEY]: "{ikke json" }))), JERSEY_DAYS);
});

test("tændt: valget gemmes i den gamle form, så den slukkede side læser det uændret", () => {
  const storage = memoryStorage();
  const hidden = new Set(["team", "top10", "green_days", "polka_days", "white_days"]);
  writeHiddenColumns(storage, hidden);
  const raw = JSON.parse(storage.getItem(COLUMNS_STORAGE_KEY) ?? "null");
  assert.deepEqual(Object.keys(raw).sort(), [...HIDEABLE_KEYS].sort());
  assert.equal(raw.team, false);
  assert.equal(raw.yellow_days, true);
  assert.deepEqual(sorted(readHiddenColumns(storage)), sorted(hidden), "frem og tilbage giver samme valg");
  assert.deepEqual(loadColumnVisibility(storage), {
    top3: true, top10: false, yellow_days: true, green_days: false, polka_days: false, white_days: false,
  });
  assert.equal(RIDER_COLUMN_KEY in raw, false, "navneblokken kan ikke slås fra og gemmes ikke");
});

test("tændt: «Sejre» viser navneblokken, status, hold og de tre sejrstal", () => {
  assert.deepEqual(standardColumnKeys(true), ["rider", "badges", "team", "gc_wins", "classic_wins", "total_wins"]);
  const sheet = sheetColumns(true, (key) => key);
  assert.deepEqual(sheet.filter((c) => c.locked).map((c) => c.key), ["rider", ...WIN_VIEW_KEYS]);
});

test("tændt: «Sejre» skjuler resten gennem tabellens kolonnesynlighed", () => {
  const hidden = hiddenInView(new Set(["team", "gc_wins", "points"]), true);
  const inView = new Set(standardColumnKeys(true));
  for (const column of STANDARD_COLUMNS) {
    if (!inView.has(column.key)) assert.ok(hidden.has(column.key), `${column.key} skal være skjult i «Sejre»`);
  }
  assert.ok(hidden.has("team"), "spillerens eget valg gælder i visningen");
  assert.equal(hidden.has("gc_wins"), false, "visningens låste sejrstal kan ikke skjules");
  assert.equal(hidden.has(RIDER_COLUMN_KEY), false);
  assert.deepEqual(sorted(hiddenInView(new Set(["team", RIDER_COLUMN_KEY]), false)), ["team"], "navneblokken skjules aldrig");
});

test("tændt: en ændring i «Sejre» rører ikke valget for kolonner uden for visningen", () => {
  const current = new Set(["points", "gc_wins", "yellow_days"]);
  const merged = mergeHiddenFromSheet(current, new Set(["team"]), true);
  assert.deepEqual(sorted(merged), ["gc_wins", "points", "team", "yellow_days"]);
  assert.deepEqual(sorted(mergeHiddenFromSheet(merged, new Set(), true)), ["gc_wins", "points", "yellow_days"], "status og hold kan vises igen");
  assert.deepEqual(sorted(mergeHiddenFromSheet(current, new Set(["top3"]), false)), ["top3"], "«Overblik» ejer hele valget");
});

test("gruppenavnene findes på alle fem sprog", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const rankings = JSON.parse(readFileSync(join(localesDir, lang, "riders.json"), "utf8")).rankings;
    for (const labelKey of new Set(Object.values(COLUMN_GROUP_LABEL_KEYS))) {
      const value = rankings[labelKey.replace("rankings.", "")];
      assert.equal(typeof value, "string", `${lang}: ${labelKey} mangler`);
      assert.ok(value.trim().length > 0 && !/[—–]/.test(value), `${lang}: ${labelKey} må ikke være tom eller have tankestreg`);
    }
  }
});
