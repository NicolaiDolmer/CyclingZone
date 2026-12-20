import { test } from "node:test";
import assert from "node:assert/strict";
import { AUCTION_LEGACY_VISIBLE_STATS_KEY, AUCTION_PHONE_DEFAULTS, standardAuctionColumns } from "./auctionTableColumns.ts";
import { ABILITY_KEYS } from "./abilities.js";
import { choiceColumns, inStandardOrder, pinnedColumns } from "../components/ui/dataTable/standardColumns.ts";
import { legacyVisibleList, parseHidden } from "./tableColumnChoice.ts";
import { TABLE_PREF_KEYS } from "./tableRegistry.ts";

const keys = ["nation", "name", "watch", "highestBid", "bidStatus", "timeLeft", "age", "status", "rating", "potential", "value", "salary", "seller", "climbing", "sprint", "bid"];
const columns = inStandardOrder(standardAuctionColumns([
  ...keys.map(key => ({ key, header: key, sheetLabel: key, stickyEnd: key === "bid" })),
  { key: "bidTime", mobileOnly: true, sheetLabel: "Bid/time" },
]));

test("the 17 desktop defaults leave the remaining abilities available in the picker", () => {
  const allKeys = [...keys.filter(key => !ABILITY_KEYS.includes(key)), ...ABILITY_KEYS];
  const choices = choiceColumns(inStandardOrder(standardAuctionColumns(
    allKeys.map(key => ({ key, header: key, sheetLabel: key, stickyEnd: key === "bid" })),
  )));
  const hidden = parseHidden("", choices);
  assert.deepEqual(choices.filter(c => !hidden.has(c.key)).map(c => c.key), [
    "nation", "name", "watch", "rating", "potential", "age", "value", "salary",
    "highestBid", "bidStatus", "timeLeft", "status", "seller", "bid", "climbing", "tempo", "punch",
  ]);
  assert.equal(choices.length, 14 + ABILITY_KEYS.length);
  assert.ok(!parseHidden("+sprint", choices).has("sprint"));
  assert.deepEqual(AUCTION_PHONE_DEFAULTS, ["age", "rating", "highestBid"]);
});

test("auction order keeps Status next to price and independent of rider badges", () => {
  assert.deepEqual(columns.map(c => c.key), [
    "nation", "name", "watch", "rating", "potential", "age", "value", "salary",
    "highestBid", "bidStatus", "timeLeft", "status", "seller", "bid", "climbing", "sprint",
  ]);
  assert.deepEqual(pinnedColumns(columns), { start: ["nation", "name"], end: ["bid"] });
  const status = columns.find(c => c.key === "bidStatus");
  assert.equal(status?.group, "auction");
  assert.equal(status?.phoneColumn, false);
  assert.deepEqual(choiceColumns(columns).filter(c => c.locked).map(c => c.key), ["name", "bid"]);
});

test("legacy device selection hides only unselected abilities", () => {
  const migrate = legacyVisibleList(AUCTION_LEGACY_VISIBLE_STATS_KEY, ["climbing", "sprint"]);
  const choices = choiceColumns(columns);
  assert.deepEqual(migrate({ getItem: () => '["sprint"]' }, choices), new Set(["climbing"]));
  assert.equal(migrate({ getItem: () => null }, choices), null);
  for (const prefix of ["table_", "table_phone_"]) {
    for (const key of ["hidden_columns", "column_order"]) {
      assert.ok(TABLE_PREF_KEYS.some(k => k === `${prefix}${key}_auctions`));
    }
  }
});
