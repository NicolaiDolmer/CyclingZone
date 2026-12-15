import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ABILITY_KEYS, ABILITY_SHORT, ABILITY_FILTER_JOIN, topAbilityKey } from "./abilities.js";

// #9376 — et !inner()-join med tom kolonneliste refererer hele rækken, og
// authenticated har bevidst ikke SELECT på skjulte kolonner -> 403.
test("ABILITY_FILTER_JOIN har ikke-tom kolonneliste uden skjulte kolonner", () => {
  const m = ABILITY_FILTER_JOIN.match(/^rider_derived_abilities!inner\(([^)]*)\)$/);
  assert.ok(m, "forventer rider_derived_abilities!inner(...)");
  const cols = m[1].split(",").map((c) => c.trim()).filter(Boolean);
  assert.ok(cols.length > 0, "kolonnelisten må ikke være tom");
  assert.ok(!cols.includes("hidden_potential"));
  assert.ok(!cols.includes("ability_caps"));
});

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

test("ingen kildefil embedder rider_derived_abilities!inner() med tom liste", () => {
  const srcDir = fileURLToPath(new URL("..", import.meta.url));
  const bad = /rider_derived_abilities!inner\(\s*\)|ABILITY_TABLE\s*\+\s*["`]!inner\(\s*\)["`]|ABILITY_TABLE\}!inner\(\s*\)/;
  const offenders = walk(srcDir).filter((f) => bad.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
});

// #2000 — topAbilityKey driver type-label-fallbacken på rytterprofilen når
// riders.primary_type mangler. Den erstatter den gamle PCM-stat_*-afledning, så
// rytterprofilen ikke længere læser legacy-kolonner til visning.

test("topAbilityKey vælger den højeste evne", () => {
  const abilities = { climbing: 40, sprint: 82, flat: 55 };
  assert.equal(topAbilityKey(abilities), "sprint");
});

test("topAbilityKey bryder uafgjort mod den første evne i ABILITY_KEYS-rækkefølge", () => {
  // climbing kommer før time_trial i ABILITY_KEYS → climbing vinder ved lige værdi.
  const abilities = { time_trial: 70, climbing: 70 };
  assert.equal(topAbilityKey(abilities), "climbing");
});

test("topAbilityKey returnerer null for null/undefined", () => {
  assert.equal(topAbilityKey(null), null);
  assert.equal(topAbilityKey(undefined), null);
});

test("topAbilityKey returnerer null når ingen numeriske værdier findes", () => {
  assert.equal(topAbilityKey({ climbing: null, sprint: undefined, foo: "bar" }), null);
});

test("topAbilityKey ignorerer ikke-numeriske felter", () => {
  const abilities = { rider_id: "abc", formula_version: 3, climbing: 20, sprint: 5 };
  // formula_version er metadata på rækken, men numerisk — vi itererer kun ABILITY_KEYS,
  // så den tælles aldrig med.
  assert.equal(topAbilityKey(abilities), "climbing");
});

test("topAbilityKey håndterer en alle-nul-række (vælger første evne)", () => {
  const abilities = Object.fromEntries(ABILITY_KEYS.map((k) => [k, 0]));
  assert.equal(topAbilityKey(abilities), ABILITY_KEYS[0]);
});

test("hver ABILITY_KEY har en kort label (parity-guard)", () => {
  for (const key of ABILITY_KEYS) {
    assert.equal(typeof ABILITY_SHORT[key], "string", `ABILITY_SHORT mangler ${key}`);
  }
});
