// #3667 forward-guard, opdateret ved ejer-beslutning 3/12 (#9106).
//
// backend/lib/scoutingReport.js: `confidence = own || level >= maxLevel ? "high"
// : level >= 2 ? "medium" : "low"`. Chippen viste før "Fully/Partly/Barely scouted".
// Ejeren besluttede 3/12, at chippen skal vise sikkerhedsordet (Uncertain/Fair/
// Confident, DA Usikker/Rimelig/Sikker), samme ord som skønnet bruger overalt.
//
// Testen holder tre ting fast:
//   1) hver confidence-værdi har en forklarende titel i en+da, og sikkerhedsordene findes
//   2) komponenten slår titlen og sikkerhedsordet op (ellers er nøglerne døde)
//   3) de gamle "scouted"-mærkater er væk, så chippen ikke kan falde tilbage til dem
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CONFIDENCE_VALUES = ["high", "medium", "low"];
const LOCALES = ["en", "da"];
const EXPECTED_WORDS = {
  en: { unsure: "Uncertain", fair: "Fair", sure: "Confident" },
  da: { unsure: "Usikker", fair: "Rimelig", sure: "Sikker" },
};

function loadRiderLocale(lang) {
  const path = fileURLToPath(new URL(`../../../../public/locales/${lang}/rider.json`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8"));
}

function componentSource() {
  const path = fileURLToPath(new URL("./RiderScoutingTab.jsx", import.meta.url));
  return readFileSync(path, "utf8");
}

test("hver confidence-værdi har en forklarende titel, og sikkerhedsordene findes i begge sprog", () => {
  for (const lang of LOCALES) {
    const locale = loadRiderLocale(lang);
    const scouting = locale.profile.scouting;
    for (const value of CONFIDENCE_VALUES) {
      const title = scouting[`confidenceTitle_${value}`];
      assert.ok(title && title.trim(), `${lang}: profile.scouting.confidenceTitle_${value} mangler`);
    }
    assert.deepEqual(locale.potentialEstimate.certainty, EXPECTED_WORDS[lang]);
    assert.ok(
      scouting.verdictIsRead && scouting.verdictIsRead.trim(),
      `${lang}: profile.scouting.verdictIsRead mangler, dommen skal stå som en vurdering, ikke en kendsgerning`,
    );
  }
});

test("chippen slår titel og sikkerhedsord op", () => {
  const src = componentSource();
  assert.match(src, /confidenceTitle_\$\{verdict\.confidence\}/, "chippen mangler sit title-opslag");
  assert.match(src, /potentialEstimate\.certainty\.\$\{CERTAINTY_WORD\[verdict\.confidence\]/, "chippen viser ikke sikkerhedsordet");
  assert.match(src, /const CERTAINTY_WORD = \{ high: "sure", medium: "fair", low: "unsure" \}/);
  assert.match(src, /profile\.scouting\.verdictIsRead/, "verdict-kortet viser ikke verdictIsRead");
});

test("de gamle scouted-mærkater er fjernet (#9106)", () => {
  for (const lang of [...LOCALES, "es", "fr", "nl"]) {
    const scouting = loadRiderLocale(lang).profile.scouting;
    for (const value of CONFIDENCE_VALUES) {
      assert.equal(scouting[`confidence_${value}`], undefined, `${lang}: confidence_${value} skal være væk`);
    }
  }
  assert.doesNotMatch(componentSource(), /profile\.scouting\.confidence_\$\{/);
});
