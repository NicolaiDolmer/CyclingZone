// #9329 · Auktioners kolonneark: grupper, låste kolonner og flytningen af det
// gamle valg på enheden (cz-auctions-visible-stats-v3) til kontoens valg.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUCTION_HIDDEN_COLUMNS_PREF,
  AUCTION_LEGACY_VISIBLE_STATS_KEY,
  AUCTION_LOCKED_COLUMNS,
  auctionChoiceKeys,
  auctionSheetColumns,
  visibleAbilityKeys,
} from "./auctionTableColumns.ts";
import { legacyHiddenColumns, mergeOwnedHiddenColumns, parseHiddenColumns } from "./accountColumnChoice.ts";
import { UI_PREF_SCHEMA, UI_PREF_STRING_MAX } from "./userUiPrefs.ts";
import { ABILITY_STATS } from "./abilities.js";
import { buildColumnSheet } from "../components/ui/dataTable/columnSheet.ts";

const STATS: string[] = ABILITY_STATS.map((s: { key: string }) => s.key);
const LABELS = {
  name: "Rider", age: "Age", status: "Status", highestBid: "Highest bid", timeLeft: "Time left",
  seller: "Seller", bid: "Bid", rating: "Rating", potential: "Potential", value: "Value", salary: "Salary",
  ability: (key: string) => `ability:${key}`,
};
const storageWith = (value: unknown) => ({
  getItem: (key: string) => (key === AUCTION_LEGACY_VISIBLE_STATS_KEY ? JSON.stringify(value) : null),
});

test("kontoens nøgle for Auktioner findes i ui-prefs-skemaet som tekst", () => {
  assert.equal(AUCTION_HIDDEN_COLUMNS_PREF, "table_hidden_columns_auctions");
  assert.equal(UI_PREF_SCHEMA[AUCTION_HIDDEN_COLUMNS_PREF], "string");
});

test("navnet og Byd er låst og kan ikke vælges fra; alle andre computerkolonner kan", () => {
  const keys = auctionChoiceKeys(STATS);
  for (const locked of AUCTION_LOCKED_COLUMNS) assert.equal(keys.includes(locked), false, `${locked} må ikke kunne skjules`);
  assert.deepEqual(keys.slice(0, 9), ["age", "status", "highestBid", "timeLeft", "seller", "rating", "potential", "value", "salary"]);
  assert.deepEqual(keys.slice(9), STATS);
  assert.equal(new Set(keys).size, keys.length, "ingen nøgle står to gange");
});

test("alle kolonner skjult på én gang kan stadig gemmes (under tekstgrænsen)", () => {
  const keys = auctionChoiceKeys(STATS);
  const text = mergeOwnedHiddenColumns(undefined, new Set(keys), keys);
  assert.ok(text.length > 0 && text.length <= UI_PREF_STRING_MAX, `${text.length} tegn`);
  assert.deepEqual([...parseHiddenColumns(text, keys)], keys);
});

test("kolonnearket: fem grupper i fast orden, navn og Byd låst", () => {
  const columns = auctionSheetColumns(STATS, LABELS);
  assert.deepEqual([...new Set(columns.map((c) => c.group))], ["rider", "auction", "level", "economy", "abilities"]);
  assert.deepEqual(columns.filter((c) => c.locked).map((c) => c.key), ["name", "bid"]);
  assert.equal(columns.length, 11 + STATS.length);
  assert.equal(columns.find((c) => c.key === STATS[0])?.label, `ability:${STATS[0]}`);
  // Arket og kontovalget dækker de samme kolonner (minus de låste).
  assert.deepEqual(columns.filter((c) => !c.locked).map((c) => c.key).sort(), auctionChoiceKeys(STATS).sort());
});

test("flytning: det gamle valg kendte kun evnerne, så kun fravalgte evner bliver skjult", () => {
  // Spilleren havde tre evner synlige på enheden.
  const visibleBefore = [STATS[0], STATS[3], STATS[6]];
  const hidden = legacyHiddenColumns(storageWith(visibleBefore), AUCTION_LEGACY_VISIBLE_STATS_KEY, STATS);
  assert.ok(hidden);
  assert.deepEqual(visibleAbilityKeys(STATS, hidden), visibleBefore, "de samme evner vises efter flytningen");
  for (const key of ["age", "status", "highestBid", "timeLeft", "seller", "rating", "potential", "value", "salary"]) {
    assert.equal(hidden.has(key), false, `${key} må ikke forsvinde ved flytningen`);
  }
  // Skrevet til kontoen i kolonnesættets orden og læst tilbage: samme valg.
  const keys = auctionChoiceKeys(STATS);
  const stored = mergeOwnedHiddenColumns("+jersey_days", hidden, keys);
  assert.ok(stored.split(",").includes("+jersey_days"), "andre kolonners valg bevares");
  const roundTrip = parseHiddenColumns(stored, keys);
  assert.deepEqual(visibleAbilityKeys(STATS, roundTrip), visibleBefore);
});

test("flytning: var hele kolonnesættet brugt som det gamle valgs omfang, forsvandt alle andre kolonner (derfor legacyKeys)", () => {
  const hiddenWrong = legacyHiddenColumns(storageWith([STATS[0]]), AUCTION_LEGACY_VISIBLE_STATS_KEY, auctionChoiceKeys(STATS));
  assert.equal(hiddenWrong?.has("value"), true);
  const hiddenRight = legacyHiddenColumns(storageWith([STATS[0]]), AUCTION_LEGACY_VISIBLE_STATS_KEY, STATS);
  assert.equal(hiddenRight?.has("value"), false);
});

test("flytning: intet gammelt valg = alle kolonner vises", () => {
  assert.equal(legacyHiddenColumns({ getItem: () => null }, AUCTION_LEGACY_VISIBLE_STATS_KEY, STATS), null);
  assert.deepEqual(visibleAbilityKeys(STATS, new Set()), STATS);
});

test("kolonneknappen tæller alle kolonner (N/M), og en gruppe kan skjules uden at røre de låste", () => {
  const columns = auctionSheetColumns(STATS, LABELS);
  let hidden = new Set<string>([STATS[1], STATS[2]]);
  const sheet = () => buildColumnSheet({ columns, hidden, setHidden: (next) => { hidden = next; }, groupLabel: (g) => g });
  assert.equal(sheet().total, columns.length);
  assert.equal(sheet().count, columns.length - 2);
  sheet().groups?.find((g) => g.key === "auction")?.onHideAll();
  assert.deepEqual([...hidden].sort(), [STATS[1], STATS[2], "highestBid", "seller", "timeLeft"].sort());
  assert.equal(hidden.has("bid"), false, "Byd er låst");
  sheet().onToggle("name");
  assert.equal(hidden.has("name"), false, "navnet er låst");
  sheet().groups?.find((g) => g.key === "abilities")?.onShowAll();
  assert.deepEqual([...hidden].sort(), ["highestBid", "seller", "timeLeft"]);
});
