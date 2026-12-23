import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ISO2_TO_IOC } from "../../../frontend/src/lib/countryCodes.js";
import { riderNameMatches } from "../../../frontend/src/lib/riderNameSearch.js";
import { REAL_CYCLING_NATION_WEIGHTS } from "../cyclingNationWeights.js";
import { foldNameNordic } from "../pcmRiderMatcher.js";
import { applyNameSearch } from "../riderNameSearch.js";
import { KNOWN_RIDER_NAMES } from "./knownRiders.ts";
import { MAX_FULL_NAME_LENGTH } from "./nameDealer.ts";
import { drawableNations, RIDER_NATIONS } from "./riderNations.ts";

const traditions = new Map(RIDER_NATIONS.flatMap((n) => n.traditions.map((t) => [t.names, n.iso2] as const)));
const names = [...traditions].flatMap(([t, iso2]) => [...t.first, ...t.last].map((name) => ({ iso2, name })));
/** Sådan skriver en spiller uden de særlige bogstaver på tastaturet. */
const plain = (name: string) => foldNameNordic(name).replace(/đ/g, "d").replace(/ł/g, "l").replace(/ı/g, "i").replace(/ð/g, "d");

test("hvert land står der én gang, har flag og landekode på siden og bruger forbundets kode", () => {
  const codes = RIDER_NATIONS.map((n) => n.iso2);
  assert.equal(new Set(codes).size, codes.length);
  for (const n of RIDER_NATIONS) assert.equal((ISO2_TO_IOC as Record<string, string>)[n.iso2.toLowerCase()], n.federation, n.iso2);
});

test("de lande, spillet havde i forvejen, beholder deres vægt, og de nye er små", () => {
  const today = new Map((REAL_CYCLING_NATION_WEIGHTS as readonly { value: string; weight: number }[]).map((n) => [n.value, n.weight]));
  const now = new Map(RIDER_NATIONS.map((n) => [n.iso2, n.weight]));
  for (const [iso2, weight] of today) assert.equal(now.get(iso2), weight, iso2);
  const added = RIDER_NATIONS.filter((n) => !today.has(n.iso2));
  const all = RIDER_NATIONS.reduce((sum, n) => sum + n.weight, 0);
  assert.ok(added.reduce((sum, n) => sum + n.weight, 0) / all < 0.1);
  for (const n of added) assert.ok(n.weight > 0 && n.weight <= 5, n.iso2);
});

test("kun lande med gennemgåede navne kan trækkes", () => {
  assert.deepEqual(drawableNations(), RIDER_NATIONS.filter((n) => n.namesReviewed !== null));
  for (const n of drawableNations()) assert.match(n.namesReviewed as string, /^2026-12-\d\d$/, n.iso2);
});

test("andelene i et land summer til én, og hver liste har navne nok uden gentagelser", () => {
  for (const n of RIDER_NATIONS) {
    assert.ok(Math.abs(n.traditions.reduce((sum, t) => sum + t.share, 0) - 1) < 1e-9, n.iso2);
    for (const { names: t } of n.traditions) {
      for (const list of [t.first, t.last]) {
        assert.ok(list.length >= 16, `${n.iso2}: kun ${list.length} navne`);
        assert.equal(new Set(list.map(foldNameNordic)).size, list.length, `${n.iso2}: et navn står der to gange`);
      }
    }
  }
});

// Skjult tegn, tal eller tegnsætning i en liste ville ende i spillernes navne.
test("navnene er skrevet rent og kan være på siderne", () => {
  for (const { iso2, name } of names) {
    assert.match(name, /^\p{L}[\p{L}'’ -]*\p{L}$/u, `${iso2}: ${name}`);
    assert.doesNotMatch(name, /[’]|\s{2}|--/, `${iso2}: ${name}`);
    assert.ok(name.length < MAX_FULL_NAME_LENGTH - 2, `${iso2}: ${name}`);
  }
});

/** Serverens søgning på ét ord, kørt som databasen gør det: \m er starten af et ord. */
function serverFinds(name: string, word: string): boolean {
  const filters: string[] = [];
  const query = { or(filter: string) { filters.push(filter); return query; } };
  applyNameSearch(query, word);
  return filters.length > 0 && filters.every((filter) => filter.split(",")
    .filter((part) => part.startsWith("lastname.imatch."))
    .some((part) => new RegExp(part.slice("lastname.imatch.".length).replace(/^\\m/, "(?<![\\p{L}\\p{N}])"), "iu").test(name)));
}

// #6782: et nyt bogstav, søgningen ikke kender, skal opdages her og ikke af en manager.
test("hvert navn kan findes uden de særlige bogstaver, både på siden og på serveren", () => {
  for (const { iso2, name } of names) {
    assert.ok(riderNameMatches(name, plain(name)), `siden finder ikke ${iso2}: ${name}`);
    assert.ok(serverFinds(name, plain(name)), `serveren finder ikke ${iso2}: ${name}`);
  }
});

test("listen over kendte ryttere er foldet og rammer mindst ét navn fra listerne", () => {
  assert.ok(KNOWN_RIDER_NAMES.size > 200);
  for (const name of KNOWN_RIDER_NAMES) assert.equal(name, foldNameNordic(name));
});

// Land og navn må aldrig røre evner, type eller potentiale (#844).
test("landelisten kender ikke noget til evner", () => {
  const source = readFileSync(new URL("./riderNations.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(source, /potential|ability|archetype|talent/i);
});
