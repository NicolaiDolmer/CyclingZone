// #9329 · Ønskelisten på tabelstandarden (TASTE P25, variant B) bag kontakten
// `tanstack_table_9074`. node --test har ingen DOM, så dette er vagter på
// kildekoden; den tegnede tabel prøves i
// tests/e2e/9329-watchlist-table-standard.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TABLE_PREF_KEYS } from "../lib/tableRegistry.ts";
import { ABILITY_KEYS } from "../lib/generated/abilityRegistry.js";
import { mobileColumnsStorageKey, normalizeMobileColumnKeys } from "../components/ui/mobileTableColumns.ts";
import { watchlistHiddenColumns } from "./watchlistColumns.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "WatchlistPage.jsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const localesDir = join(here, "..", "..", "public", "locales");

test("ønskelisten tegner sin tabel gennem EngineDataTable, aldrig den gamle DataTable direkte eller en håndbygget tabel", () => {
  assert.equal((code.match(/<EngineDataTable\b/g) ?? []).length, 1, "siden skal have præcis ét kald til EngineDataTable");
  assert.match(code, /<EngineDataTable\s+engine=\{tableEngine\}/, "motoren skal komme fra useTanstackTableEngine");
  assert.match(code, /const tableEngine = useTanstackTableEngine\(\);/);
  assert.doesNotMatch(code, /<DataTable\b/, "siden må ikke tegne den gamle DataTable uden om motorvalget");
  assert.doesNotMatch(code, /\bDataTable\b(?<!EngineDataTable)/, "siden må ikke importere den gamle DataTable");
  assert.doesNotMatch(code, /<(table|thead|tbody|tr|th|td)\b/, "siden må ikke have sin egen tabel ved siden af den fælles");
  assert.doesNotMatch(code, /@tanstack\/react-table/, "TanStack bruges kun gennem den fælles tabel");
});

test("rækkerne tegnes først, når motoren er valgt, så tabellen aldrig skifter motor på skærmen", () => {
  assert.match(code, /if \(loading \|\| !tableEngine\.ready\) return/);
});

test("sortering og kolonnevalg går gennem den fælles tabels model", () => {
  const call = code.match(/<EngineDataTable[\s\S]*?\n {14}\/>/);
  assert.ok(call, "kaldet til EngineDataTable skal findes");
  assert.match(call[0], /hiddenColumns=\{standard \? hidden : null\}/, "skjulte kolonner gives til TanStacks kolonnesynlighed");
  assert.match(call[0], /sort=\{sort\}/);
  assert.match(call[0], /sortDir=\{sortDir\}/);
  assert.match(call[0], /onSort=\{handleSort\}/);
  assert.match(call[0], /columnsControl=\{columnSheet\}/, "«Kolonner N/M» står i den fælles titellinje");
  assert.match(code, /buildColumnSheet\(\{/, "kolonnearket bygges af den fælles buildColumnSheet");
  assert.doesNotMatch(code, /localStorage|cz:table-cols/, "siden må ikke gemme sit eget kolonnevalg ved siden af");
});

test("standardens form gælder kun med tændt kontakt på computeren", () => {
  assert.match(code, /const standard = tableEngine\.on && !isMobile;/);
  const call = code.match(/<EngineDataTable[\s\S]*?\n {14}\/>/);
  assert.ok(call);
  assert.match(call[0], /dense=\{standard\}/, "lave rækker kun på standarden");
  assert.match(code, /key: "action"[\s\S]{0,260}?stickyEnd: standard/, "rækkehandlingen står fast i højre kant på standarden");
  assert.match(code, /key: "rider"[^\n]*sticky: true/, "navnet står fast i venstre kant");
  assert.match(code, /mobileDefaults=\{\["rating", "value", "action"\]\}/, "telefonens tre datakolonner (D-047) er uændrede");
});

const original = ["nation", "rider", "compare", "star", "rating", "team", "badges", "age", "type", "value", "salary"];
const extras = ["potential", ...ABILITY_KEYS, "note", "action"];
const keys = [...original, ...extras];

test("1440 px: kun de oprindelige hele kolonner vises fra start, og gemte valg har forrang", () => {
  const hidden = watchlistHiddenColumns([...keys, "future"]);
  assert.deepEqual(keys.filter(key => !hidden.has(key)), original);
  assert.deepEqual([...hidden], [...extras, "future"]);
  assert.deepEqual([...watchlistHiddenColumns(keys, new Set())], []);
  assert.deepEqual([...watchlistHiddenColumns(keys, new Set(["rider", "salary"]))], ["salary"]);
});

test("telefonens lagernøgle bygger stadig på alle de oprindelige kolonner, også de skjulte", () => {
  const table = code.slice(code.indexOf("const columns = ["), code.indexOf("const sheetLabels = {"));
  const columns = [...table.matchAll(/key: "([a-z_]+)"|\.\.\.STATS\.map/g)].flatMap(match => match[1] ? [match[1]] : ABILITY_KEYS)
    .map(key => ({ key, sticky: key === "rider", fold: ["badges", "age", "type"].includes(key) }));
  assert.deepEqual(columns.map(c => c.key), keys);
  assert.equal(mobileColumnsStorageKey(columns), "cz:table-cols:v2:1busj3b");
  const saved = ["value", "action", "salary"];
  assert.deepEqual(normalizeMobileColumnKeys(saved, columns, ["rating", "value", "action"]), saved);
});

test("kolonnearket kender hver kolonne i tabellen; kun navn er låst", () => {
  const tableBlock = code.slice(code.indexOf("const columns = ["), code.indexOf("const sheetLabels = {"));
  const sheetBlock = code.slice(code.indexOf("const SHEET_COLUMNS = ["), code.indexOf("const SHEET_KEYS"));
  const keysIn = (block: string) => [...block.matchAll(/\bkey: "([a-z_]+)"/g)].map((m) => m[1]).sort();
  assert.ok(tableBlock.length > 0 && sheetBlock.length > 0);
  assert.deepEqual(keysIn(sheetBlock), keysIn(tableBlock), "arket og tabellen skal have de samme faste kolonner");
  assert.equal(keysIn(sheetBlock).length, 14);
  // Evnerne kommer i begge lister fra den delte STATS.
  assert.match(tableBlock, /\.\.\.STATS\.map\(/);
  assert.match(sheetBlock, /\.\.\.STATS\.map\(\(\{ key \}\) => \(\{ key, group: "abilities" \}\)\)/);
  assert.match(code, /label: sheetLabels\[c\.key\] \?\? tRider\(`racePreview\.derived\.\$\{c\.key\}`\)/, "evnernes navne kommer fra rytterens ordbog");
  const locked = [...sheetBlock.matchAll(/\{ key: "([a-z_]+)"[^}]*locked: true \}/g)].map((m) => m[1]);
  assert.deepEqual(locked, ["rider"]);
});

test("evnerne står som matrix med den fælles brik på standarden (TASTE P22)", () => {
  assert.match(code, /tight: "matrix"/);
  assert.match(code, /<AbilityValue value=\{entry\.rider\[key\]\} \/>/);
  assert.match(code, /import AbilityValue from "\.\.\/components\/ui\/AbilityValue\.tsx";/);
});

test("kontroller i en række er 26 px høje på standarden", () => {
  assert.match(code, /const ROW_CONTROL = "-my-1 h-\[26px\]";/);
  for (const control of ["CompareToggle", "WatchlistStar"]) {
    assert.match(code, new RegExp(`<${control}[\\s\\S]{0,260}?className=\\{standard \\? `), `${control} skal have standardens højde`);
  }
  assert.match(code, /className=\{standard \? `\$\{ROW_CONTROL\} whitespace-nowrap py-0` : "whitespace-nowrap"\}/, "Start auktion er 26 px på standarden");
});

test("kolonnearkets gruppenavne findes på alle fem sprog", () => {
  const keys = ["level", "economy", "abilities"];
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const dict = JSON.parse(readFileSync(join(localesDir, lang, "watchlist.json"), "utf8"));
    for (const key of keys) {
      const value = dict.columnGroups?.[key];
      assert.equal(typeof value, "string", `${lang}: columnGroups.${key} mangler`);
      assert.ok(value.length > 0);
      assert.doesNotMatch(value, /[–—]|\.$/, `${lang}: columnGroups.${key} må ikke have tankestreg eller punktum`);
    }
    assert.deepEqual(Object.keys(dict.columnGroups), keys);
  }
  for (const key of keys) assert.match(code, new RegExp(`t\\("columnGroups\\.${key}"\\)`));
});

test("kolonnevalget gemmes på kontoen under table_hidden_columns_watchlist (fælles regel på #9329)", () => {
  assert.match(code, /useAccountColumnChoice\("table_hidden_columns_watchlist", SHEET_KEYS, null, standard, DEFAULT_HIDDEN\)/, "kun på standarden hentes valget");
  assert.match(code, /hidden,\s*setHidden: accountColumns\.setHidden,/);
  assert.match(code, /watchlistHiddenColumns\(SHEET_KEYS, accountColumns\.hidden\)/);
  // #9466: nøglen kommer fra den fælles tabelliste, som både frontend og backend kender.
  assert.ok((TABLE_PREF_KEYS as readonly string[]).includes("table_hidden_columns_watchlist"), "nøglen skal være kendt i den fælles tabelliste");
  const choice = readFileSync(join(here, "..", "lib", "accountColumnChoice.ts"), "utf8");
  assert.match(choice, /"table_hidden_columns_watchlist"/);
});

test("søg og filtre står i tabellens titellinje på standarden; slukket står de over tabellen som før", () => {
  const call = code.match(/<EngineDataTable[\s\S]*?\n {14}\/>/);
  assert.ok(call);
  assert.match(call[0], /titleBar=\{standard \? \(\) => \(\s*<RiderFilters\s+layout="titleline"/);
  assert.match(code, /\{!standard && \(\s*<RiderFilters filters=/, "den gamle filterlinje står kun uden for standarden");
  assert.match(call[0], /empty=\{standard && filtered\.length === 0 \? filteredEmpty : undefined\}/, "ingen rækker efter filtre vises i rammen, så filtrene bliver stående");
});

test("naturlig rolle er almindelig tekst på standarden (#9447 Fælles 4)", () => {
  assert.match(code, /<RiderTypeBadge\b[^>]*appearance=\{standard \? "line" : "badge"\}/);
});

test("værdien står uden guld på standarden og i guld som før med slukket kontakt (#9447: ingen guldtal)", () => {
  assert.match(code, /<span className=\{standard \? "text-cz-1 font-semibold" : "font-bold text-cz-accent-t"\}>\s*\{formatCz\(getRiderMarketValue\(entry\.rider\)\)/);
});
