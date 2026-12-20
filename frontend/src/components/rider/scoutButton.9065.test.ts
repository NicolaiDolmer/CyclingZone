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
  assert.match(scoutable, /const scoutable = !ownRider && lookOpen;/);
  assert.match(scoutable, /const scoutButton = showScout && scoutable && !pending &&/);
});

// #8878 (ejer 27/11): over maks-niveau åbner kun serverens svar for et nyt kig.
test("på maks-niveau følger knappen serverens rescoutable, i tabel, hero og rapport", () => {
  assert.match(scoutable, /const lookOpen = level < maxLevel \|\| \(scoutSystemEnabled && estimate\.rescoutable === true\);/);
  const tab = readFileSync(join(here, "profile/RiderScoutingTab.jsx"), "utf8");
  assert.match(tab, /const lookOpen = level < maxLevel \|\| \(scoutSystemEnabled && report\?\.rescoutable === true\);/);
  assert.match(tab, /canLookAgain=\{!report\.own && lookOpen\}/);
});

const estimate = readFileSync(join(here, "PotentialEstimate.tsx"), "utf8");

test("uscoutet med Scout-knap viser kun knappen; '?' kun uden knap (ejer 3/12, valg A)", () => {
  assert.match(estimate, /if \(!aiTeam && action\) \{/);
});

test("sikkerhedsordet ligger i en Tooltip, der åbner ved tryk, ikke i title=", () => {
  assert.match(estimate, /<Tooltip label=\{`\$\{certaintyWord\}/);
  assert.doesNotMatch(estimate, /title=\{`\$\{certaintyWord\}/);
});
