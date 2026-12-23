import { test } from "node:test";
import assert from "node:assert/strict";
import { ABILITY_KEYS } from "../../lib/abilities.js";
import { parseHidden, serializeHidden } from "../../lib/tableColumnChoice.ts";
import { tableFlagKey, tableHiddenPrefKey, tableOrderPrefKey } from "../../lib/tableRegistry.ts";
import { UI_PREF_SCHEMA, UI_PREF_STRING_MAX } from "../../lib/userUiPrefs.ts";
import { choiceColumns, columnProblems, inStandardOrder, pinnedColumns } from "../ui/dataTable/standardColumns.ts";
import { legacyMarketHidden, standardMarketColumns } from "./marketColumnChoice.ts";

const keys = [
  "select", "nation", "name", "seller", "age", "listed", "rating", "potential",
  "value", "salary", "price", "autoPrice", ...ABILITY_KEYS, "action",
];
const market = keys.map((key) => ({ key, header: key, stickyEnd: key === "action" }));
const standard = standardMarketColumns(market);
const choices = choiceColumns(standard);

test("Transfers har egen kontakt og egne kontonøgler til valg og rækkefølge", () => {
  assert.equal(tableFlagKey("transfers"), "table_transfers_9329");
  assert.equal(UI_PREF_SCHEMA[tableHiddenPrefKey("transfers")], "string");
  assert.equal(UI_PREF_SCHEMA[tableOrderPrefKey("transfers")], "string");
});

test("alle computerkolonner følger den gamle tabel, også uden egne opslag og auto-pris", () => {
  for (const select of [false, true]) {
    for (const autoPrice of [false, true]) {
      const current = market.filter(({ key }) => (select || key !== "select") && (autoPrice || key !== "autoPrice"));
      const columns = inStandardOrder(standardMarketColumns([...current, { key: "ratingPotential", mobileOnly: true }]));
      assert.deepEqual(columnProblems(columns), []);
      assert.deepEqual(columns.map(c => c.key), current.map(c => c.key));
      assert.deepEqual([...parseHidden("", choiceColumns(columns))], []);
    }
  }
});

test("markering, nation, navn og handling står fast og kan ikke skjules", () => {
  assert.deepEqual(pinnedColumns(standard), { start: ["select", "nation", "name"], end: ["action"] });
  assert.deepEqual(choices.filter(c => c.locked).map(c => c.key), ["select", "nation", "name", "action"]);
  const hidden = serializeHidden(new Set(keys), choices);
  assert.ok(hidden.length > 0 && hidden.length <= UI_PREF_STRING_MAX);
  assert.deepEqual([...parseHidden(hidden, choices)], keys.slice(3, -1));
});

test("arket bruger hele evnenavnet, alle evner kan slås fra samlet", () => {
  assert.deepEqual(standard.filter(c => c.group === "abilities").map(c => c.key), ABILITY_KEYS);
  const [col] = standardMarketColumns([{ key: "climbing", header: "CLM", mobileLabel: "Klatring" }]);
  assert.equal(col.sheetLabel, "Klatring");
});

test("et gammelt valg skjuler kun fravalgte evner og rører aldrig telefonens nøgle", () => {
  const storage = (value: string | null) => ({ getItem(key: string) {
    assert.equal(key, "cz-market-visible-stats");
    return value;
  } });
  assert.equal(legacyMarketHidden(storage(null), choices), null);
  assert.equal(legacyMarketHidden(storage("ikke json"), choices), null);
  assert.deepEqual(legacyMarketHidden(storage(JSON.stringify(ABILITY_KEYS)), choices), new Set());
  assert.deepEqual(legacyMarketHidden(storage(JSON.stringify(ABILITY_KEYS.slice(2))), choices), new Set(ABILITY_KEYS.slice(0, 2)));
  assert.deepEqual(legacyMarketHidden(storage("[]"), choices), new Set(ABILITY_KEYS));
});
