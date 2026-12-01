import test from "node:test";
import assert from "node:assert/strict";
import { splitPrizeSettlements } from "./adminPrizeSettlements.ts";

test("0 CZ$-afregninger holdes ude af de udestående udbetalinger (#5068)", () => {
  const { paying, zeroCash } = splitPrizeSettlements([{ id: "a", total_prize: 500 }, { id: "b", total_prize: 0 }]);
  assert.deepEqual(paying.map((r) => r.id), ["a"]);
  assert.deepEqual(zeroCash.map((r) => r.id), ["b"]);
  assert.deepEqual(splitPrizeSettlements(null), { paying: [], zeroCash: [] });
});
