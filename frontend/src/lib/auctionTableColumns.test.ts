import { test } from "node:test";
import assert from "node:assert/strict";
import { AUCTION_LEGACY_VISIBLE_STATS_KEY, AUCTION_PHONE_DEFAULTS, auctionPhoneOrder, auctionTableEngine, standardAuctionColumns } from "./auctionTableColumns.ts";
import { ABILITY_KEYS } from "./abilities.js";
import { choiceColumns, inStandardOrder, pinnedColumns } from "../components/ui/dataTable/standardColumns.ts";
import { changeHidden, changeOrder, deviceHiddenText, legacyVisibleList, markStandard, parseHidden, standardFor, usesOldStandard } from "./tableColumnChoice.ts";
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

const allKeys = [...keys.filter(key => !ABILITY_KEYS.includes(key) && key !== "bid"), ...ABILITY_KEYS, "bid"];
const ordered = inStandardOrder(standardAuctionColumns(
  allKeys.map(key => ({ key, header: key, sheetLabel: key, stickyEnd: key === "bid" })),
));
const choices = choiceColumns(ordered);
const now = (text: string, order = "") => parseHidden(text, standardFor(usesOldStandard(text, order, choices), choices));
const later = ABILITY_KEYS.filter((key: string) => !["climbing", "tempo", "punch"].includes(key));

test("alle kolonner og alle evner vises fra start på computeren", () => {
  const { start, end } = pinnedColumns(ordered);
  const visible = choices.filter(c => !now("").has(c.key));
  assert.deepEqual([...start, ...visible.filter(c => !c.fixed).map(c => c.key), ...end], [
    "nation", "name", "watch", "age", "rating", "best_role", "potential", "status", "value", "salary",
    "highestBid", "bidStatus", "timeLeft", "seller", ...ABILITY_KEYS, "bid",
  ]);
  for (const key of ABILITY_KEYS) assert.ok(choices.some(c => c.key === key && !c.locked && !c.fixed));
  assert.deepEqual(AUCTION_PHONE_DEFAULTS, ["age", "rating", "highestBid"]);
});

test("et valg gemt, da kun tre evner var vist fra start, viser stadig de samme kolonner", () => {
  assert.deepEqual(now("+sprint"), new Set(later.filter((key: string) => key !== "sprint")));
  assert.deepEqual(now("climbing,salary"), new Set([...later, "climbing", "salary"]));
  assert.deepEqual(now("", "salary,value"), new Set(later));
  // Et klik ændrer kun den ene kolonne, i det gamle valg som i det nye.
  const click = (text: string, key: string, hide: boolean) => {
    const old = usesOldStandard(text, "", choices);
    return markStandard(changeHidden([key], hide, standardFor(old, choices))(text), old, choices);
  };
  assert.deepEqual(now(click("+sprint", "salary", true)), new Set([...later.filter((key: string) => key !== "sprint"), "salary"]));
  assert.deepEqual(now(click("", "sprint", true)), new Set(["sprint"]));
});

test("et gammelt valg af evner på enheden viser netop de evner", () => {
  const legacy = legacyVisibleList(AUCTION_LEGACY_VISIBLE_STATS_KEY, ABILITY_KEYS);
  const device = legacy({ getItem: () => '["climbing","sprint"]' }, choices)!;
  assert.deepEqual(now(deviceHiddenText(device, choices, legacy.scope)), new Set(ABILITY_KEYS.filter((key: string) => !["climbing", "sprint"].includes(key))));
  // Også når valget er præcis de tre evner, der før var vist fra start.
  const same = legacy({ getItem: () => '["climbing","tempo","punch"]' }, choices)!;
  assert.deepEqual(now(deviceHiddenText(same, choices, legacy.scope)), new Set(later));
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
