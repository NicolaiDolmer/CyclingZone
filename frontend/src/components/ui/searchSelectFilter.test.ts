import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesSearch, matchesSearchTerm } from "./searchSelectFilter.ts";
import { getCountrySearchTerms } from "../../lib/countryUtils.js";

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
  assert.ok(matchesSearch("Østrig", "oestrig", "da"));
  assert.ok(matchesSearch("Færøerne", "faeroerne", "da"));
  assert.ok(matchesSearch("Åland", "aland", "da"));
  assert.ok(matchesSearch("Åland", "aaland", "da"));
  assert.ok(matchesSearch("Côte d'Ivoire", "cote", "en"));
  assert.ok(matchesSearch("Türkiye", "turk", "en"));
});

test("et navn skrevet med sammensatte tegn matcher det færdige tegn", () => {
  assert.ok(matchesSearch("Åland", "å".normalize("NFD"), "da"));
});

test("skjulte søgeord findes med og uden specialtegn", () => {
  const terms = getCountrySearchTerms("AT") ?? [];
  const found = (query: string) => terms.some((term: string) => matchesSearchTerm(term, query, "da"));
  for (const query of ["østerrig", "Østerrig", "osterrig", "oesterrig", "øster"]) assert.ok(found(query), query);
  for (const query of ["", "  ", "norge", "østrup"]) assert.ok(!found(query), query);
  assert.equal(getCountrySearchTerms("DK"), undefined);
});
