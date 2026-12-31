import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mobileColumnsStorageKey, normalizeMobileColumnKeys } from "../components/ui/mobileTableColumns.ts";
import { choiceColumns, inStandardOrder } from "../components/ui/dataTable/standardColumns.ts";
import { tableFlagKey } from "../lib/tableRegistry.ts";

// #9329: Stillingen på tabelstandarden (TASTE P25), bag `table_standings_9329`.
// node --test har ingen DOM, så dette er kildevagter (samme mønster som
// TeamPage.squadTable.test.js). Browserbeviset for begge tilstande står i
// tests/e2e/9329-standings-table-standard.spec.ts.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "StandingsPage.jsx"), "utf8");
// Kommentarer nævner de gamle navne; vagterne læser kun koden.
const code = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("begge motorer får dagens kolonner, i samme rækkefølge og med telefonens hidtidige nøgler", () => {
  assert.match(code, /const columns = lens === LENS_STANDINGS \? standingsColumns : strengthColumns;/);
  assert.match(code, /columns=\{columns\}/);
  assert.match(code, /const mobileDefaults = lens === LENS_STANDINGS\s+\? \["points", "stageWins", "prize"\]\s+: \["squadValue", "riders", "u25"\];/);
  const recipes = [...code.matchAll(/const (?:standings|strength)Columns = \[([\s\S]*?)\n\s*\];/g)];
  assert.equal(recipes.length, 2);
  const expected = [
    { keys: ["team", "stageWins", "teamComp", "podiums", "prize", "points", "progress"],
      storage: "cz:table-cols:v2:x25ve3", saved: ["stageWins", "prize", "podiums"] },
    { keys: ["team", "squadValue", "riders", "u25", "climb", "sprint", "tt", "topStar"],
      storage: "cz:table-cols:v2:10j6wb", saved: ["u25", "sprint", "tt"] },
  ];
  recipes.forEach(([, recipe], i) => {
    const columns = [...recipe.matchAll(/key: "(\w+)"([^\n]*)/g)].map(([, key, props]) => ({
      key, sticky: props.includes("sticky: true"), fold: props.includes("fold: true"),
      slot: props.includes('slot: "name"') ? "name" as const : undefined,
      defaultHidden: props.includes("defaultHidden: true"),
    }));
    const { keys, storage, saved } = expected[i];
    assert.deepEqual(columns.map((c) => c.key), keys);
    const standard = choiceColumns(inStandardOrder(columns));
    assert.deepEqual(standard.filter((c) => !c.defaultHidden).map((c) => c.key), keys);
    assert.deepEqual(standard.filter((c) => c.locked).map((c) => c.key), ["team"]);
    assert.equal(mobileColumnsStorageKey(columns), storage);
    assert.deepEqual(normalizeMobileColumnKeys(saved, columns), saved);
  });
});

test("kun Stillingens egen kontakt vælger StandardDataTable på computer", () => {
  assert.equal(tableFlagKey("standings"), "table_standings_9329");
  assert.match(code, /const tableEngine = useTableEngine\("standings"\);/);
  assert.doesNotMatch(code, /useTanstackTableEngine|tanstack_table_9074|tableEngine\.on/);
  assert.match(code, /engine=\{isMobile \? \{ \.\.\.tableEngine, standard: false, on: false \} : tableEngine\}/);
  assert.match(code, /standardProps=\{\{\s*tableId: "standings",/);
  assert.match(code, /sheetLabel: column\.header/);
  assert.equal(code.match(/<EngineDataTable\b/g)?.length, 1, "siden har præcis én tabel");
});

test("kontakten tændt: ingen gammel DataTable og ingen håndbygget tabel ved siden af", () => {
  assert.doesNotMatch(code, /<DataTable\b/, "den gamle DataTable må ikke kaldes direkte; EngineDataTable vælger motoren");
  assert.doesNotMatch(code, /[{,]\s*DataTable\s*[,}]/, "DataTable må ikke importeres på siden");
  assert.doesNotMatch(code, /<(?:table|thead|tbody|tr|th|td)\b/, "siden må ikke tegne sin egen tabel");
  assert.doesNotMatch(code, /<Table\b/, "siden må ikke bruge den håndrullede Table-primitiv");
  assert.doesNotMatch(code, /TanstackDataTable/, "TanStack-tabellen vælges kun gennem EngineDataTable");
});

test("ingen egen sortering eller kolonnevisning: stillingen har fast rækkefølge", () => {
  assert.match(
    code,
    /<EngineDataTable data-sort-exempt="stilling: placeringen er selve indholdet"/,
    "undtagelsen fra sortering skal stå på tabellen",
  );
  assert.doesNotMatch(code, /\bsortKey\b|\bonSort\b|useTableSort|SortableTh/, "ingen sortering uden om TanStacks model");
  assert.doesNotMatch(code, /hiddenColumns|useAccountColumnChoice/, "ingen egen kolonnevisning ved siden af tabellen");
});

test("ejer 23/12: Plads er sin egen kolonne i begge visninger, og Sammenlign følger med", () => {
  assert.match(code, /key: "rank", slot: "rank", header: t\("thRank"\), numeric: true, locked: true,\s+render: \(s\) => <span className="flex justify-end">\{renderRankButton\(s\)\}<\/span>/);
  assert.match(code, /columns: \[rankColumn, \.\.\.columns\]\.map\(/);
  assert.match(code, /\{!standardRows && renderRankButton\(s\)\}/, "slukket og på telefon står pladsen i navnecellen som før");
  assert.equal(code.match(/toggleSelect\(s\.team_id, e\)/g)?.length, 1, "én knap til Sammenlign pr. hold");
});

test("op- og nedrykning, mig-markering og FLIP går uændret gennem tabellens props", () => {
  assert.match(code, /rowZone=\{\(s\) => \(isPromotionRow\(s\) \? "success" : isRelegationRow\(s\) \? "danger" : null\)\}/);
  assert.match(code, /rowProps=\{rowProps\}/);
  assert.match(code, /rowKey=\{\(s\) => s\.id\}/);
  assert.match(code, /mobileDefaults=\{mobileDefaults\}/);
  assert.match(code, /titleBar=\{titleBar\}/);
});

test("kontakten slukket er uændret: standardrækken gælder kun med tændt kontakt på computer", () => {
  assert.match(code, /const standardRows = tableEngine\.standard && !isMobile;/);
  assert.match(code, /standardRows \? "h-\[26px\] w-\[26px\]" : "h-6 w-6"/, "rangknappen er 26 px i standardrækken og 24 px ellers");
  assert.equal(
    code.match(/\.\.\.\(standardRows \? \{\} : \{ subline: \(s\) => <ShareBar /g)?.length,
    2,
    "andelsbjælken bliver stående i begge linser, når kontakten er slukket og på telefon",
  );
  assert.match(code, /compact=\{standardRows\}/, "udviklingskurven er kun lav i standardrækken");
});

test("rækkerne tegnes først, når motoren er valgt", () => {
  assert.match(code, /if \(loading \|\| !tableEngine\.ready\) return \(/);
});

test("navnecellens klasser står ordret, så Tailwind finder dem", () => {
  assert.match(
    code,
    /const TEAM_CELL = "flex min-w-0 items-center gap-2 \[@media\(max-width:640px\)\]:flex-wrap \[@media\(max-width:640px\)\]:gap-y-1";/,
  );
  assert.doesNotMatch(code, /gap-y-1\$\{/, "en klasse der støder op til en skabelon-værdi findes ikke af scanneren");
});

test("ingen guldtal i standardtabellen: point og stærke evner står i tekstfarven", () => {
  assert.match(code, /style=\{standardRows \? undefined : \{ color \}\}/, "point har kun divisionens farve med slukket kontakt");
  assert.match(code, /const strongClass = standardRows \? "font-bold text-cz-1" : "font-bold text-cz-accent-t";/);
  assert.equal(code.match(/v >= STRONG_THRESHOLD \? strongClass : ""/g)?.length, 3, "alle tre evnekolonner bruger strongClass");
});

test("vælgere og søgning ligger i tabellens ramme på computeren med tændt kontakt", () => {
  assert.match(code, /const desktopTitleBar = standardRows \? \{/);
  assert.match(code, /trailing: compareControls,/, "Sammenlign står i rammen");
  assert.match(code, /const titleBar = !isMobile \? desktopTitleBar : \{/, "telefonens titellinje er uændret");
  assert.match(code, /\{!standardRows && <div className="mb-4 flex flex-wrap items-center gap-3">/, "den gamle vælgerrække står kun med slukket kontakt");
  assert.match(code, /!isMobile && !hasRows && !standardRows \? emptyState/, "tom-tilstanden står i tabellen, så vælgerne bliver");
});
