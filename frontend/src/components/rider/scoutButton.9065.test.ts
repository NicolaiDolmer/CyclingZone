import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #9065 (ejer 3/12): en Scout-knap, der ikke kan bruges, vises ikke. Estimatet med
// `potentialView` bærer intet niveau, så komponenten skal også læse levelFor fra
// /scouting/me. node --test har ingen DOM, så reglen holdes af en kilde-tekst-guard.

const here = dirname(fileURLToPath(import.meta.url));
const scoutable = readFileSync(join(here, "ScoutablePotentiale.jsx"), "utf8");

test("niveauet falder tilbage til levelFor, når estimatet ikke bærer det", () => {
  assert.match(scoutable, /estimate\.level \?\? scouting\.levelFor\?\.\(riderId\) \?\? 0/);
});

test("Scout-knappen vises kun for fremmede ryttere under maks-niveau", () => {
  assert.match(scoutable, /const scoutable = !ownRider && level < maxLevel;/);
  assert.match(scoutable, /const scoutButton = showScout && scoutable && !pending &&/);
});
