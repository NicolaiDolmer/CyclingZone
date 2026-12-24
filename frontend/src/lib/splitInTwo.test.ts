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

test("en smal celle kan dele også en kort tekst", () => {
  assert.deepEqual(splitInTwo("Til sæson 2", 0), ["Til", "sæson 2"]);
  assert.deepEqual(splitInTwo("Sælg / Auktion", 0), ["Sælg /", "Auktion"]);
});

test("et meget langt ord uden mellemrum deles midt i, så det ikke skubber de andre kolonner ud", () => {
  const word = "Supercalifragilisticexpialidocious";
  const [first, second] = splitInTwo(word);
  assert.equal(first + second, word);
  assert.equal(first.length, second.length);
  assert.deepEqual(splitInTwo("Donaudampfschifffahrt"), ["Donaudampfschifffahrt", ""]);
  assert.deepEqual(splitInTwo("Vandenbroucke-Testenbergherinnen"), ["Vandenbroucke-", "Testenbergherinnen"]);
});
