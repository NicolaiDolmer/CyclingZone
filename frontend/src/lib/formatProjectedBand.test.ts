import { test } from "node:test";
import assert from "node:assert/strict";
import { bandMidValue } from "./formatProjectedBand.ts";

test("bandMidValue: midten af båndet, afrundet (#9132)", () => {
  assert.equal(bandMidValue(60, 70), 65);
  assert.equal(bandMidValue(64, 69), 67);
  assert.equal(bandMidValue(15, 15), 15);
});

test("bandMidValue: uden top er tallet bunden", () => {
  assert.equal(bandMidValue(50, null), 50);
  assert.equal(bandMidValue(50, undefined), 50);
});
