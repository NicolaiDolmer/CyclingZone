import { test } from "node:test";
import assert from "node:assert/strict";
import { AUCTION_LEGACY_VISIBLE_STATS_KEY, AUCTION_PHONE_DEFAULTS, auctionPhoneOrder, auctionTableEngine, standardAuctionColumns } from "./auctionTableColumns.ts";
import { ABILITY_KEYS } from "./abilities.js";
import { choiceColumns, inStandardOrder, pinnedColumns } from "../components/ui/dataTable/standardColumns.ts";
import { changeOrder, legacyVisibleList, parseHidden, serializeHidden } from "./tableColumnChoice.ts";
import { TABLE_PREF_KEYS } from "./tableRegistry.ts";

const keys = ["nation", "name", "watch", "highestBid", "bidStatus", "timeLeft", "age", "status", "rating", "best_role", "potential", "value", "salary", "seller", "climbing", "sprint", "bid"];
const columns = inStandardOrder(standardAuctionColumns([
  ...keys.map(key => ({ key, header: key, sheetLabel: key, stickyEnd: key === "bid" })),
  { key: "bidTime", mobileOnly: true, sheetLabel: "Bid/time" },
]));

test("telefonen beholder samme tabel med begge kontaktstillinger, mens computeren følger kontakten", () => {
  const before = { ready: true, rowsShown: { current: false }, on: false };
  const base = { ...before, standard: false, before };
  const enabled = { ...base, on: true, standard: true };
  assert.deepEqual(auctionTableEngine(enabled, true), auctionTableEngine(base, true));
  assert.deepEqual(auctionTableEngine(enabled, true), base);
  assert.equal(auctionTableEngine(enabled, false), enabled);
  assert.equal(auctionTableEngine(base, false), base);
});

test("the 18 desktop defaults leave the remaining abilities available in the picker", () => {
  const allKeys = [...keys.filter(key => !ABILITY_KEYS.includes(key) && key !== "bid"), ...ABILITY_KEYS, "bid"];
  const ordered = inStandardOrder(standardAuctionColumns(
    allKeys.map(key => ({ key, header: key, sheetLabel: key, stickyEnd: key === "bid" })),
  ));
  const choices = choiceColumns(ordered);
  const { start, end } = pinnedColumns(ordered);
  const hidden = parseHidden("", choices);
  const visible = choices.filter(c => !hidden.has(c.key));
  assert.equal(visible.length, 18);
  assert.deepEqual([...start, ...visible.filter(c => !c.fixed).map(c => c.key), ...end], [
    "nation", "name", "watch", "age", "rating", "best_role", "potential", "status", "value", "salary",
    "highestBid", "bidStatus", "timeLeft", "seller", "climbing", "tempo", "punch", "bid",
  ]);
  const optional = ABILITY_KEYS.filter(key => !["climbing", "tempo", "punch"].includes(key));
  assert.deepEqual(hidden, new Set(optional));
  assert.deepEqual(parseHidden(undefined, choices), hidden);
  assert.equal(serializeHidden(hidden, choices), "");
  for (const key of optional) {
    assert.ok(choices.some(c => c.key === key && !c.locked && !c.fixed));
    const changed = new Set(optional.filter(k => k !== key));
    const saved = serializeHidden(changed, choices);
    assert.equal(saved, `+${key}`);
    assert.deepEqual(parseHidden(saved, choices), changed);
  }
  assert.deepEqual(AUCTION_PHONE_DEFAULTS, ["age", "rating", "highestBid"]);
});

test("phone keeps age, combined cells and the displayed order of both saved swaps", () => {
  assert.deepEqual(auctionPhoneOrder(["bidTime", "ratingPotential"]), AUCTION_PHONE_DEFAULTS);
  assert.deepEqual(auctionPhoneOrder(["salary", "value"]), ["age", "value", "salary"]);
  assert.deepEqual(auctionPhoneOrder(["seller", "bidTime"]), ["age", "highestBid", "seller"]);
  const move = changeOrder("salary", ["age", "salary", "value"], ["age", "rating", "value", "salary"], "age,value,salary,rating");
  assert.equal(move(undefined), "age,salary,value,rating");
  assert.equal(move(""), "age,rating,salary,value");
});

test("auction order keeps Status next to price and independent of rider badges", () => {
  assert.deepEqual(columns.map(c => c.key), [
    "nation", "name", "watch", "age", "rating", "best_role", "potential", "status", "value", "salary",
    "highestBid", "bidStatus", "timeLeft", "seller", "bid", "climbing", "sprint",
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
