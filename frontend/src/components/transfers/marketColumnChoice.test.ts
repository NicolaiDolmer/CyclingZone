// #9329 · Transferlistens kolonneark: grupper, låste kolonner og det gamle valg.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ABILITY_KEYS } from "../../lib/abilities.js";
import { UI_PREF_SCHEMA, UI_PREF_STRING_MAX } from "../../lib/userUiPrefs.ts";
import { columnCounts, columnSheetGroups } from "../ui/dataTable/tanstackTableModel.ts";
import {
  MARKET_COLUMN_GROUPS,
  MARKET_COLUMN_PREF,
  MARKET_HIDEABLE_KEYS,
  MARKET_LEGACY_VISIBLE_KEY,
  legacyMarketHidden,
  marketSheetColumns,
  mergeMarketHidden,
  resolveMarketHidden,
} from "./marketColumnChoice.ts";

const label = (key: string) => `label:${key}`;
const storage = (value: string | null) => ({ getItem: (key: string) => (key === MARKET_LEGACY_VISIBLE_KEY ? value : null) });

test("arket har alle tabellens kolonner i fem grupper, i tabellens rækkefølge", () => {
  const columns = marketSheetColumns(label, { autoPrice: true });
  assert.deepEqual(columns.map((c) => c.key), [
    "nation", "name", "seller", "age", "listed", "rating", "potential", "value", "salary", "price", "autoPrice",
    ...ABILITY_KEYS,
    "action",
  ]);
  const groups = columnSheetGroups(columns, new Set());
  assert.deepEqual(groups.map((g) => g.key), [...MARKET_COLUMN_GROUPS]);
  assert.equal(groups.find((g) => g.key === "abilities")?.items.length, ABILITY_KEYS.length);
  // Teksten kommer fra siden (kolonnens egen overskrift, evnens fulde navn).
  assert.equal(columns.find((c) => c.key === "climbing")?.label, "label:climbing");
});

test("nation, navn og rækkehandling er låst, alle andre kolonner kan skjules", () => {
  const columns = marketSheetColumns(label, { autoPrice: true });
  assert.deepEqual(columns.filter((c) => c.locked).map((c) => c.key), ["nation", "name", "action"]);
  assert.deepEqual(columns.filter((c) => !c.locked).map((c) => c.key), [...MARKET_HIDEABLE_KEYS]);
});

test("auto-prisen står kun i arket, når auto-accept er tændt, men kan altid gemmes", () => {
  const off = marketSheetColumns(label, { autoPrice: false });
  assert.equal(off.some((c) => c.key === "autoPrice"), false);
  // Nation, navn, 8 valgbare faste kolonner, alle evner og rækkehandlingen.
  assert.equal(columnCounts(off, new Set()).total, 2 + 8 + ABILITY_KEYS.length + 1);
  assert.equal(columnCounts(marketSheetColumns(label, { autoPrice: true }), new Set()).total, 2 + 9 + ABILITY_KEYS.length + 1);
  assert.ok(MARKET_HIDEABLE_KEYS.includes("autoPrice"));
});

test("det gamle valg på enheden (synlige evner) bliver til skjulte evner og intet andet", () => {
  const visible = ABILITY_KEYS.filter((key) => key !== "climbing" && key !== "tactics");
  const hidden = legacyMarketHidden(storage(JSON.stringify(visible)));
  assert.deepEqual([...(hidden ?? [])].sort(), ["climbing", "tactics"]);
  // Det gamle valg kendte ikke de øvrige kolonner: de vises.
  assert.equal(hidden?.has("seller"), false);
  assert.equal(legacyMarketHidden(storage(null)), null);
  assert.equal(legacyMarketHidden(storage("ikke json")), null);
});

test("markedet viser 11 faste kolonner og seks evner som standard, også efter genbesøg", () => {
  const allLegacy = legacyMarketHidden(storage(JSON.stringify(ABILITY_KEYS)));
  for (const legacy of [null, allLegacy]) {
    const hidden = resolveMarketHidden(false, "", legacy);
    for (const autoPrice of [false, true]) {
      const columns = marketSheetColumns(label, { autoPrice });
      assert.deepEqual(columns.filter((c) => !hidden.has(c.key)).map((c) => c.key), [
        "nation", "name", "seller", "age", "listed", "rating", "potential", "value", "salary", "price",
        "climbing", "tempo", "punch", "sprint", "acceleration", "flat", "action",
      ]);
    }
  }
});

test("resten af evnerne og auto-prisen kan vælges, men starter slået fra", () => {
  const columns = marketSheetColumns(label, { autoPrice: true });
  const hidden = resolveMarketHidden(false, undefined, null);
  const optional = columns.filter((column) => hidden.has(column.key));
  assert.deepEqual(optional.map((column) => column.key), ["autoPrice", ...ABILITY_KEYS.slice(6)]);
  assert.ok(optional.every((column) => !column.locked));
  assert.equal(columnCounts(columns, hidden).count, 17);
});

test("kontoens valg vinder, når det kendes; ellers bruges det gamle valg én gang som startpunkt", () => {
  const legacy = new Set(["climbing"]);
  assert.deepEqual([...resolveMarketHidden(false, "", legacy)], ["autoPrice", "climbing"]);
  // Kendt valg på kontoen: det gamle valg bruges ikke længere, heller ikke når alt vises ("").
  assert.deepEqual([...resolveMarketHidden(true, "", legacy)], []);
  assert.deepEqual([...resolveMarketHidden(true, "seller,sprint", legacy)].sort(), ["seller", "sprint"]);
  // Ukendte og låste nøgler i den gemte tekst smides væk.
  assert.deepEqual([...resolveMarketHidden(true, "name,action,findes_ikke,age", null)], ["age"]);
});

test("arket ændrer kun det valgte felt og bevarer kontoens øvrige valg", () => {
  const previous = new Set(["climbing"]);
  const next = new Set(["climbing", "seller"]);
  assert.equal(mergeMarketHidden(undefined, previous, next), "seller,climbing");
  assert.equal(mergeMarketHidden("salary,+jersey_days", previous, next), "seller,salary,+jersey_days");
  assert.equal(mergeMarketHidden("seller,salary", next, previous), "salary");
});

test("nøglen findes i frontendens allowliste, og alle kolonner skjult kan gemmes", () => {
  assert.equal(UI_PREF_SCHEMA[MARKET_COLUMN_PREF], "string");
  const all = mergeMarketHidden(undefined, new Set(), new Set(MARKET_HIDEABLE_KEYS));
  assert.ok(all.length > 0 && all.length <= UI_PREF_STRING_MAX, `længde ${all.length}`);
});
