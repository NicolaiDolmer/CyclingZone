import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const expectedCopy = {
  en: ["Under 25", "Search for a rider above to start comparing"],
  da: ["Under 25", "Søg efter en rytter ovenfor for at starte sammenligning"],
  es: ["Menor de 25", "Busca un ciclista arriba para empezar a comparar"],
  fr: ["Moins de 25 ans", "Cherche un coureur ci-dessus pour commencer à comparer"],
  nl: ["Onder 25", "Zoek hierboven een renner om te beginnen met vergelijken"],
};

function readRiderLocale(language: string) {
  return JSON.parse(readFileSync(new URL(`../../public/locales/${language}/rider.json`, import.meta.url), "utf8"));
}

for (const [language, [under25, searchPrompt]] of Object.entries(expectedCopy)) {
  test(`${language}: comparison spells out the age badge`, () => {
    assert.equal(readRiderLocale(language).compare.under25, under25);
  });

  test(`${language}: empty comparison points to the search field above`, () => {
    assert.equal(readRiderLocale(language).compare.emptyTitle, searchPrompt);
  });
}

test("da: comparison subtitle calls rider abilities evner", () => {
  assert.equal(readRiderLocale("da").compare.subtitle, "Tilføj op til 3 ryttere, og sammenlign deres evner");
});
