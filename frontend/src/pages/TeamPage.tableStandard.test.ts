// #9329 · Mit hold på tabelstandarden (TASTE P25) bag kontakten `table_team_9329`.
// node --test har ingen DOM, så dette er modellen og vagter på kildekoden; den tegnede
// tabel prøves i tests/e2e/9329-squad-table-standard.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQUAD_ABILITIES_VIEW_HIDDEN, standardSquadColumns } from "../components/team/squadStandardColumns.ts";
import { choiceColumns, columnProblems, inStandardOrder } from "../components/ui/dataTable/standardColumns.ts";
import { tableFlagKey } from "../lib/tableRegistry.ts";
import { ABILITY_KEYS } from "../lib/abilities.js";

const source = readFileSync(new URL("./TeamPage.jsx", import.meta.url), "utf8");
const code = source.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, "").replace(/^\s*\/\/.*$/gm, "");
const call = code.match(/<EngineDataTable[\s\S]*?\n {8}\/>/)?.[0] ?? "";

// Sidens egen rækkefølge i dag (Overblik), derefter evnerne.
const OVERVIEW = ["nation", "name", "rating", "best_role", "potential", "prognosis", "type", "age", "value", "salary", "popularity", "badges", "contract", "action"];
const page = [...OVERVIEW.map((key) => ({ key, header: key })), ...(ABILITY_KEYS as string[]).map((key) => ({ key, header: key, mobileLabel: key.slice(0, 3), tight: "matrix" as const }))];
const columns = standardSquadColumns(page, (key) => `hele ordet ${key}`);

test("kolonnerne står i standardens rækkefølge, og ingen af dagens kolonner mangler", () => {
  assert.deepEqual(columnProblems(columns), []);
  assert.deepEqual(inStandardOrder(columns).map((c) => c.key), [
    "nation", "name", "rating", "best_role", "potential", "prognosis", "type", "age", "value", "salary", "contract", "badges",
    "popularity", "action", ...ABILITY_KEYS,
  ]);
  assert.equal(columns.length, page.length);
  assert.ok(columns.every((c) => !c.defaultHidden), "intet er skjult fra start");
});

test("navnet og «Sælg / Auktion» kan hverken skjules eller flyttes", () => {
  const choice = choiceColumns(columns);
  assert.deepEqual(choice.filter((c) => c.locked).map((c) => c.key), ["name", "action"]);
  assert.deepEqual(choice.filter((c) => c.fixed).map((c) => c.key), ["nation", "name", "action"]);
});

test("tal og ord har tæt luft, så Kontrakt ses uden vandret rul ved 1440 px (ejer 17/12)", () => {
  const roomy = columns.filter((c) => !c.tight).map((c) => c.key);
  assert.deepEqual(roomy, ["nation", "name", "action"]);
});

test("evnerne er en matrix med hele ordet i kolonnevælgeren", () => {
  const abilities = columns.filter((c) => c.slot === "abilities");
  assert.deepEqual(abilities.map((c) => c.key), ABILITY_KEYS);
  assert.ok(abilities.every((c) => c.tight === "matrix" && c.sheetLabel === `hele ordet ${c.key}` && c.group === "abilities"));
});

test("Evner viser det samme som i dag: flag, navn, Rating, begge roller og de 15 evner", () => {
  const hidden = new Set(SQUAD_ABILITIES_VIEW_HIDDEN);
  assert.deepEqual(inStandardOrder(columns).filter((c) => !hidden.has(c.key)).map((c) => c.key), ["nation", "name", "rating", "best_role", "type", ...ABILITY_KEYS]);
});

test("siden vælger tabel med sin egen kontakt; telefonen følger den fælles kontakt som i dag", () => {
  assert.equal(tableFlagKey("team"), "table_team_9329");
  assert.match(code, /const ownTable = useTableEngine\("team", \{ shared: true \}\);/);
  assert.match(code, /const phoneTable = useTanstackTableEngine\(\);/);
  assert.match(code, /const tableEngine = isMobile \? phoneTable : ownTable;/);
  assert.match(code, /const standard = tableEngine\.standard === true;/);
});

test("kaldet sender standardens valg ved siden af dagens; slukket er kolonner, knapper og sum uændret", () => {
  assert.match(call, /columns=\{standard \? standardColumns : columns\}/);
  assert.match(call, /mobileDefaults=\{mobileDefaults\}/);
  assert.match(call, /toolbar=\{squadToolbar\}/);
  assert.match(call, /viewModes=\{squadViewModes\}/);
  assert.match(call, /summaryLabel=\{tableMode === "overview" \?/);
  assert.match(call, /standardProps=\{\{\s*tableId: "team",/);
  assert.doesNotMatch(code, /cz:table-cols/, "siden gemmer ikke sit eget kolonnevalg");
});

test("knapperne over tabellen er de samme på standarden: grupper, næste sæson og Overblik/Evner", () => {
  const bar = code.match(/const standardTitleBar = [\s\S]*?\n {2}\);/)?.[0] ?? "";
  assert.match(bar, /\{groupFilterToolbar\}/);
  assert.match(bar, /\{seasonPicker\}/);
  assert.match(bar, /<Segmented \{\.\.\.squadViewModes\} \/>/);
  assert.match(bar, /<TableTitleBar page="team" columns=\{columnsControl\}/);
});
