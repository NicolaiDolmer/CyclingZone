// #9329 · Rytterranglisten på tabelstandarden (TASTE P25) bag table_rider_rankings_9329.
// Kører med `node --test`: reglerne for kolonnevalget i begge former (kontakten
// slukket og tændt) og en kildekode-vagt for, at siden tegner med den fælles tabel.
import { tableFlagKey } from "../lib/tableRegistry.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COLUMNS_STORAGE_KEY,
  COLUMN_GROUP_LABEL_KEYS,
  OPTIONAL_COLS,
  RANK_COLUMN_KEY,
  RIDER_COLUMN_KEY,
  STANDARD_COLUMNS,
  WIN_VIEW_KEYS,
  defaultColumnVisibility,
  loadColumnVisibility,
  rankingStandardColumns,
  standardColumnKeys,
  usesTableStandard,
} from "./riderRankingsColumns.ts";
import { normalizeMobileColumnKeys, mobileColumnsStorageKey } from "../components/ui/mobileTableColumns.ts";
import { choiceColumns, columnProblems, inStandardOrder } from "../components/ui/dataTable/standardColumns.ts";
import { changeHidden, legacyShownMap, parseHidden, serializeHidden } from "../lib/tableColumnChoice.ts";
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
  assert.match(pageCode, /columns: standard \|\| showWins \? null : \{/);
  assert.match(pageCode, /isMobile \|\| standard \? OPTIONAL_COLS : visibleOptionalCols/);
});

// ── Kontakten tændt: tabelstandarden ─────────────────────────────────────────

test("standarden gælder kun på computer med kontakten tændt", () => {
  assert.equal(usesTableStandard(true, false), true);
  assert.equal(usesTableStandard(true, true), false, "telefonen tegner D-047-tabellen som før");
  assert.equal(usesTableStandard(false, false), false);
  assert.equal(usesTableStandard(false, true), false);
});

test("tændt: siden tegner med den fælles tabel og ikke med DataTable eller sin egen tabel", () => {
  assert.match(pageSource, /<EngineDataTable\b/, "tabellen skal tegnes af EngineDataTable (som vælger StandardDataTable)");
  assert.equal(tableFlagKey("rider_rankings"), "table_rider_rankings_9329");
  assert.match(pageCode, /const tableEngine = useTableEngine\("rider_rankings"\)/);
  assert.match(pageCode, /usesTableStandard\(tableEngine.standard, isMobile\)/);
  assert.doesNotMatch(pageCode, /useTanstackTableEngine|tanstack_table_9074|tableEngine\.on/);
  assert.doesNotMatch(pageCode, /<DataTable\b/, "siden må ikke tegne den gamle DataTable uden om motorvalget");
  assert.doesNotMatch(pageCode, /<(table|thead|tbody|tr|td|th)\b/, "siden må ikke have håndbygget tabel-markup");
  assert.doesNotMatch(pageSource, /from "\.\.\/components\/ui\/DataTable/, "DataTable må ikke importeres direkte");
});

const overview = [
  "rank", "nation", "rider", "badges", "team", "points", "stage_wins", "gc_wins", "classic_wins",
  "pts_wins", "mtn_wins", "young_wins", "total_wins", "prize_earned", "top3", "top10",
];

test("standardvisningen har præcis dagens kolonner i rækkefølge og kun trøjedage i reserve", () => {
  const cols = inStandardOrder(rankingStandardColumns(false, key => key));
  assert.deepEqual(columnProblems(cols), []);
  const hidden = parseHidden("", choiceColumns(cols));
  const keys = cols.map(c => c.key);
  assert.deepEqual(keys.filter(key => !hidden.has(key)), overview);
  assert.deepEqual(keys.filter(key => hidden.has(key)), ["yellow_days", "green_days", "polka_days", "white_days"]);
});

test("telefonen beholder dagens kolonnenøgle og også et valg fra de skjulte trøjedage", () => {
  const phone = (key: string) => ({ key, sticky: key === "rider", fold: ["nation", "badges", "team"].includes(key) });
  const old = [...overview.filter((key) => key !== RANK_COLUMN_KEY), "yellow_days", "green_days", "polka_days", "white_days"].map(phone);
  // Telefonen får ikke Plads-kolonnen; pladsen står i navnecellen som før.
  const current = standardColumnKeys(false).filter((key) => key !== RANK_COLUMN_KEY).map(phone);
  const saved = ["prize_earned", "yellow_days", "top3"];
  assert.equal(mobileColumnsStorageKey(current), mobileColumnsStorageKey(old));
  assert.deepEqual(normalizeMobileColumnKeys(saved, current), saved);
});

test("tændt: sortering og kolonnevalg går gennem tabellens egne props", () => {
  const call = pageSource.slice(pageSource.indexOf("<EngineDataTable"));
  for (const prop of ["sort={sortKey}", "sortDir={sortAsc ? \"asc\" : \"desc\"}", "onSort={handleSort}", "standardProps={{", 'tableId: "rider_rankings"', "legacyColumns,", "columnGroups:", "phoneDefaults,"]) {
    assert.ok(call.includes(prop), `EngineDataTable skal have ${prop}`);
  }
});

test("tændt: arket har alle kolonner i grupper, og navneblokken er låst", () => {
  const sheet = rankingStandardColumns(false, (key) => key);
  assert.deepEqual(sheet.map((c) => c.key), STANDARD_COLUMNS.map((c) => c.key));
  assert.deepEqual(sheet.filter((c) => c.locked).map((c) => c.key), [RANK_COLUMN_KEY, "nation", RIDER_COLUMN_KEY]);
  assert.deepEqual([...new Set(sheet.map((c) => c.group))], ["rider", "results", "wins", "jerseys"]);
  assert.equal(new Set(sheet.map((c) => c.key)).size, sheet.length, "ingen kolonne står to gange");
});

const choices = choiceColumns(rankingStandardColumns(false, key => key));
const legacy = legacyShownMap(COLUMNS_STORAGE_KEY);
test("tændt: det gamle enhedsvalg er startpunktet, og kun trøjedagene er skjult fra start", () => {
  const hidden = legacy(stored({ top3: false, yellow_days: true }), choices);
  assert.deepEqual(sorted(hidden ?? []), ["+yellow_days", "green_days", "polka_days", "top3", "white_days"]);
  assert.equal(legacy(memoryStorage(), choices), null);
  assert.equal(legacy(memoryStorage({ [COLUMNS_STORAGE_KEY]: "{ikke json" }), choices), null);
  assert.deepEqual(sorted(parseHidden("", choices)), JERSEY_DAYS);
  assert.match(pageCode, /legacyShownMap\(COLUMNS_STORAGE_KEY\)/);
  assert.equal(pageCode.match(/localStorage\.setItem\(COLUMNS_STORAGE_KEY/g)?.length, 1);
});

test("tændt: kontoens valg kan vise trøjedage og skjule andre kolonner", () => {
  const pref = "table_hidden_columns_rider_rankings";
  assert.equal(UI_PREF_SCHEMA[pref], "string");
  const hidden = new Set(["green_days", "team", "polka_days", "top10", "white_days"]);
  const text = serializeHidden(hidden, choices);
  assert.equal(text, "team,top10,+yellow_days");
  assert.deepEqual(parseUiPrefs({ [pref]: text }), { [pref]: text });
  assert.deepEqual(sorted(parseHidden(text, choices)), sorted(hidden));
  assert.deepEqual(sorted(parseHidden("rider,nation", choices)), JERSEY_DAYS);
});

test("en ændring før kontoen svarer bevarer resten af kontoens valg", () => {
  const hideTeam = changeHidden(["team"], true, choices, "top3");
  assert.equal(hideTeam("points,+yellow_days,future"), "team,points,+yellow_days,future");
  assert.equal(hideTeam(""), "team");
  assert.equal(hideTeam(undefined), "team,top3");
});

test("tændt: ingen guld-tal; slukket er tallene som før (fælles regel på #9329)", () => {
  assert.match(pageCode, /const hotNumber = standard \? "text-cz-1" : "text-cz-accent-t";/);
  assert.equal((pageCode.match(/hot=\{hotNumber\}/g) ?? []).length, 3, "alle sejrs- og resultattal følger reglen");
  assert.match(pageCode, /const rankColumn = \{[\s\S]*?<span className="font-bold">/, "nummer 1 står i tekstfarve med standarden");
});

test("ejer 23/12: Plads allerførst, så flag og navn, som i alle andre tabeller", () => {
  for (const wins of [false, true]) {
    assert.deepEqual(rankingStandardColumns(wins, (key) => key).slice(0, 3).map((c) => c.slot), ["rank", "nation", "name"]);
  }
  assert.doesNotMatch(pageCode, /rider-width|pinNation/, "siden flytter ikke længere selv flaget");
});

test("tændt: «Sejre» viser navneblokken, status, hold og de tre sejrstal", () => {
  assert.deepEqual(standardColumnKeys(true), ["rank", "nation", "rider", "badges", "team", "gc_wins", "classic_wins", "total_wins"]);
  const sheet = rankingStandardColumns(true, (key) => key);
  assert.deepEqual(sheet.filter((c) => c.locked).map((c) => c.sourceKey), ["rank", "nation", "rider", ...WIN_VIEW_KEYS]);
});

test("en ændring i «Sejre» bevarer andre valg og låser sejrstal", () => {
  const wins = choiceColumns(rankingStandardColumns(true, key => key));
  const text = "points,gc_wins,+yellow_days";
  assert.equal(changeHidden(["team"], true, wins)(text), "team,points,gc_wins,+yellow_days");
  assert.deepEqual(sorted(parseHidden("gc_wins,team", wins)), ["team"]);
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
