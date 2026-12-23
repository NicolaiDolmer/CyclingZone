import { test } from "node:test";
import assert from "node:assert/strict";
import { splitInTwo } from "./splitInTwo.ts";

test("et navn deles mellem to ord, så de to linjer er så lige lange som muligt", () => {
  assert.deepEqual(splitInTwo("Team Hansen Pro Cycling"), ["Team Hansen", "Pro Cycling"]);
  assert.deepEqual(splitInTwo("Bravo Van der Testenberghe"), ["Bravo Van der", "Testenberghe"]);
  assert.deepEqual(splitInTwo("AI"), ["AI", ""]);
  assert.deepEqual(splitInTwo("  Maximiliano   Vandenbroek Castellet "), ["Maximiliano", "Vandenbroek Castellet"]);
});

test("et kort navn deles aldrig", () => {
  assert.deepEqual(splitInTwo("  Ada   Pedersen "), ["Ada Pedersen", ""]);
  assert.deepEqual(splitInTwo("Mikkel Hansen Holm"), ["Mikkel Hansen Holm", ""]);
});
