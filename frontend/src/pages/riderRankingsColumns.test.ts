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
  OPTIONAL_COLS,
  RIDER_COLUMN_KEY,
  STANDARD_COLUMNS,
  WIN_VIEW_KEYS,
  defaultColumnVisibility,
  defaultHiddenColumns,
  hiddenInView,
  loadColumnVisibility,
  mergeHiddenFromSheet,
  RANKINGS_COLUMN_PREF,
  readHiddenColumns,
  resolveHiddenColumns,
  serializeRankingsHidden,
  sheetColumns,
  standardColumnKeys,
  usesTableStandard,
} from "./riderRankingsColumns.ts";
import { buildColumnSheet } from "../components/ui/dataTable/columnSheet.ts";
import { columnCounts } from "../components/ui/dataTable/tanstackTableModel.ts";
import { UI_PREF_SCHEMA, parseUiPrefs } from "../lib/userUiPrefs.ts";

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

test("tændt: navneblokken har intet fokusmål før rytteren, og aria-sort står ikke på «Nation Rytter»", () => {
  const block = pageSource.slice(pageSource.indexOf("const riderColumn = standard"), pageSource.indexOf("    : {\n      key: RIDER_COLUMN_KEY"));
  assert.ok(block.length > 0, "den standardiserede navneblok findes");
  assert.match(block, /\{standardCountry\(rider\)\}/, "flaget i navneblokken er standardCountry (uden knap)");
  assert.doesNotMatch(block, /rankingCountry\(rider\)/, "knap-flaget hører kun til den slukkede side");
  assert.doesNotMatch(block, /^\s+sortKey:/m, "en sortKey ville sætte nationens aria-sort på den samlede overskrift");
  assert.match(block, /aria-pressed=\{nationSortActive\}/, "nationens knap bærer selv sin tilstand");
  const flag = pageSource.slice(pageSource.indexOf("function standardCountry"), pageSource.indexOf("export default function"));
  assert.doesNotMatch(flag, /<button|<Tooltip/, "flaget i tabelstandarden er uden knap og uden Tooltip");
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

test("tændt: valget gemmes på kontoen under table_hidden_columns_rider_rankings (fælles regel, #9329)", () => {
  assert.equal(RANKINGS_COLUMN_PREF, "table_hidden_columns_rider_rankings");
  assert.equal(UI_PREF_SCHEMA[RANKINGS_COLUMN_PREF], "string", "nøglen findes i frontendens skema");
  const hidden = new Set(["green_days", "team", "polka_days", "top10", "white_days"]);
  const text = serializeRankingsHidden(hidden);
  assert.equal(text, "team,top10,green_days,polka_days,white_days", "tabellens rækkefølge, stabil tekst");
  assert.deepEqual(parseUiPrefs({ [RANKINGS_COLUMN_PREF]: text }), { [RANKINGS_COLUMN_PREF]: text }, "den lokale kopi beholder valget");
  assert.deepEqual(sorted(resolveHiddenColumns(true, text, new Set())), sorted(hidden), "frem og tilbage giver samme valg");
  assert.equal(serializeRankingsHidden(new Set([RIDER_COLUMN_KEY, "ukendt"])), "", "navneblokken og ukendte nøgler gemmes ikke");
});

test("en ændring før kontoen svarer bevarer resten af kontoens valg", () => {
  const before = new Set(["yellow_days", "green_days"]);
  const after = new Set(["team", "green_days"]);
  assert.equal(serializeRankingsHidden(after, before, "points,yellow_days,future"), "team,points,future");
  assert.equal(serializeRankingsHidden(after, before, ""), "team");
  assert.equal(serializeRankingsHidden(after, before, undefined), "team,green_days");
});

test("tændt: kontoens valg vinder over enheden, når det kendes; ellers er det gamle valg startpunktet", () => {
  const legacy = readHiddenColumns(stored({ top3: false }));
  assert.deepEqual(sorted(resolveHiddenColumns(false, undefined, legacy)), sorted(["top3", ...JERSEY_DAYS]));
  assert.deepEqual(sorted(resolveHiddenColumns(true, "", legacy)), [], "\"\" på kontoen = alle kolonner vises");
  assert.deepEqual(sorted(resolveHiddenColumns(true, "badges,ukendt", legacy)), ["badges"]);
});

test("tændt: siden skriver ikke længere det gamle enhedsvalg (det flyttes til kontoen)", () => {
  assert.match(pageCode, /useUiPref\(RANKINGS_COLUMN_PREF, "", standard\)/, "kun kald til kontoen med standarden");
  assert.doesNotMatch(pageCode, /writeHiddenColumns/);
  const setItems = pageCode.match(/localStorage\.setItem\(COLUMNS_STORAGE_KEY/g) ?? [];
  assert.equal(setItems.length, 1, "kun den slukkede sides egen kolonnevælger skriver den gamle nøgle");
});

test("tændt: ingen guld-tal; slukket er tallene som før (fælles regel på #9329)", () => {
  assert.match(pageCode, /const hotNumber = standard \? "text-cz-1" : "text-cz-accent-t";/);
  assert.equal((pageCode.match(/hot=\{hotNumber\}/g) ?? []).length, 3, "alle sejrs- og resultattal følger reglen");
  assert.match(pageCode, /\$\{RANK_SLOT\}[^`]*i === 0 \? "text-cz-1"/, "nummer 1 står i tekstfarve med standarden");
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
