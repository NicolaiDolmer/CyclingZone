import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesSearch } from "./searchSelectFilter.ts";

test("tom søgning viser alt, og store/små bogstaver er ens", () => {
  assert.ok(matchesSearch("Danmark", "", "da"));
  assert.ok(matchesSearch("Danmark", "   ", "da"));
  assert.ok(matchesSearch("Danmark", "DAN", "da"));
  assert.ok(matchesSearch("Sydafrika", "afri", "da"));
  assert.ok(!matchesSearch("Danmark", "norge", "da"));
});

test("æ, ø og å findes, også som store bogstaver", () => {
  assert.ok(matchesSearch("Østrig", "østr", "da"));
  assert.ok(matchesSearch("Østrig", "ØSTR", "da"));
  assert.ok(matchesSearch("Færøerne", "færø", "da"));
  assert.ok(matchesSearch("Åland", "å", "da"));
});

test("skriver man æøå, matches kun det bogstav", () => {
  assert.ok(!matchesSearch("Norge", "ø", "da"));
  assert.ok(!matchesSearch("Danmark", "å", "da"));
  assert.ok(!matchesSearch("Malta", "æ", "da"));
});

test("uden specialtegn på tastaturet findes navnet stadig", () => {
  assert.ok(matchesSearch("Østrig", "ostrig", "da"));
  assert.ok(matchesSearch("Færøerne", "faeroerne", "da"));
  assert.ok(matchesSearch("Côte d'Ivoire", "cote", "en"));
  assert.ok(matchesSearch("Türkiye", "turk", "en"));
});

test("et navn skrevet med sammensatte tegn matcher det færdige tegn", () => {
  assert.ok(matchesSearch("Åland", "å".normalize("NFD"), "da"));
});
