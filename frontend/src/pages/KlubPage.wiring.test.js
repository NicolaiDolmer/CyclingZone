import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Source-string-guard for KlubPage-wiringen (spejler TrainingPage.wiring.test.js):
// læs kildefilen som tekst og assertér på nøgle-wiring, så vi fanger regression
// uden jsdom. Hooken er konsolideret til ét `facs`-objekt (kendt bug rettet), så
// enabled-gaten læses som `facs.enabled`.
const src = readFileSync(new URL("./KlubPage.jsx", import.meta.url), "utf8");

test("KlubPage bruger useFacilities + gater på enabled", () => {
  assert.match(src, /useFacilities\(\)/);
  assert.match(src, /if \(!facs\.enabled\)/);
  assert.match(src, /EmptyState/);
});

test("KlubPage kalder useFacilities præcis én gang (kendt bug rettet)", () => {
  const calls = src.match(/useFacilities\(\)/g) || [];
  assert.equal(calls.length, 1);
});

test("KlubPage rendrer sporene i TRACK_ORDER og staff-panelet", () => {
  assert.match(src, /TRACK_ORDER/);
  assert.match(src, /FacilityTrackCard/);
  assert.match(src, /StaffPanel/);
});

test("KlubPage bruger klub-namespace", () => {
  assert.match(src, /useTranslation\("klub"\)/);
});

test("KlubPage grupperer live faciliteter før coming-soon (#1441 Slice 1)", () => {
  assert.match(src, /groupedFacilities/);
  assert.match(src, /filter\(\(f\) => f\.effectLive\)/);
  assert.match(src, /filter\(\(f\) => !f\.effectLive\)/);
});

// #9447 (ejer 17/12, Fælles 1: "A: Kun i menuen"): saldoen står kun i menuen, og
// den løse linje med drift, løn og saldo mellem fanerne og kortene er væk
// (PAGE_TEMPLATES "no orphan action rows", TASTE P9 og §4 spørgsmål 4 og 6).
test("KlubPage viser hverken saldo eller en løs talrække mellem faner og kort (#9447)", () => {
  assert.ok(!/summary\.balance/.test(src), "saldoen står kun i menuen");
  assert.ok(!/summary\.(upkeep|wages)/.test(src), "ingen løs talrække mellem faner og indhold");
  assert.ok(!/seasonCost\.(balance|totalPayroll|totalUpkeep)/.test(src), "siden læser ikke summerne længere");
  assert.ok(!/page\.intro/.test(src), "introteksten er væk (TASTE: ingen intro mellem sidehoved og indhold)");
});

// #9447 (TASTE P13, PAGE_TEMPLATES "Numerals"): beløb skrives med CZ$ gennem den
// fælles formatCz, aldrig som et nøgent tal.
test("Klub-siden og dens dele skriver beløb med formatCz (#9447)", () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const card = read("../components/klub/FacilityTrackCard.tsx");
  const stair = read("../components/klub/TierStair.tsx");
  const panel = read("../components/klub/StaffPanel.jsx");
  assert.match(src, /value: formatCz\(pendingFacility\.upgradePrice\)/);
  for (const [name, text] of [["KlubPage", src], ["FacilityTrackCard", card]]) {
    assert.ok(!/formatNumber/.test(text), `${name} formaterer ikke beløb i hånden`);
  }
  assert.match(card, /formatCz\(upgradePrice\)/);
  assert.match(card, /amount: formatCz\(nextUpkeep\)/);
  // Ejer 17/12 (valg 2B): trappens trin viser kun tallet; CZ$ står på knap og driftslinje.
  assert.match(stair, /\{formatNumber\(row\.price\)\}/);
  assert.ok(!/formatCz/.test(stair), "trappens trin viser kun tallet (valg 2B)");
  assert.match(panel, /value: formatCz\(Math\.round\(firingStaff\.salary \* 0\.5\)\)/);
});

// #9447 (TASTE P4): Bebas er kun hero-navnet, så Klubs dialoger har titlen i
// sentence case i Inter Tight. (TASTE P3): ingen guld-kant på en række.
test("Klubs dialoger: titel uden Bebas, ingen guld-kant, skeleton ved indlæsning (#9447)", () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const confirm = read("../components/klub/ConfirmModal.jsx");
  const panel = read("../components/klub/StaffPanel.jsx");
  assert.match(confirm, /titleClassName=\{DIALOG_TITLE_CLASS\}/);
  assert.match(panel, /titleClassName=\{DIALOG_TITLE_CLASS\}/);
  assert.ok(!/font-display/.test(confirm + panel), "ingen Bebas i dialogerne");
  assert.ok(!/border-cz-accent/.test(panel), "ingen guld-kant på en række");
  assert.match(panel, /<SkeletonLines lines=\{3\} \/>/);
  // PAGE_TEMPLATES "Micro type": nye små labels får aldrig versaler uden
  // sentence-kontakten.
  for (const line of panel.split("\n").filter((l) => /\buppercase\b/.test(l))) {
    assert.match(line, /SENTENCE_CASE/, "versal-label følger sentence_case_8725");
  }
});

test("KlubPage: kort i et gitter (1 kolonne på telefon, 3 på desktop) og ét guld-kort", () => {
  assert.match(src, /grid-cols-1 md:grid-cols-2 xl:grid-cols-3/);
  assert.match(src, /primaryUpgradeTrack\(groupedFacilities\)/);
  assert.match(src, /primary=\{f\.track === primaryTrack\}/);
});

// #9447 (ejer 17/12, valg 1A): samlet løn for mit hold står én gang, under
// Personale-tabellen, og kun når holdet har ansatte.
test("Personale viser samlet løn for mit hold under tabellen (#9447)", () => {
  const page = readFileSync(new URL("./StaffOverviewPage.jsx", import.meta.url), "utf8");
  assert.match(page, /row\.teamId === myTeamId/);
  assert.match(page, /t\("table\.totalSalary", \{\s*amount: formatNumber\(myPayroll\)/);
  assert.match(page, /\{myPayroll != null && \(/);
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const json = JSON.parse(readFileSync(new URL(`../../public/locales/${lng}/staffOverview.json`, import.meta.url), "utf8"));
    assert.match(json.table.totalSalary, /\{amount\} CZ\$\//, `${lng} har totalSalary med {amount} CZ$`);
  }
});
