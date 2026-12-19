import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const expectedCopy = {
  en: ["U25", "Search for a rider above to start comparing"],
  da: ["U25", "Søg efter en rytter ovenfor for at starte sammenligning"],
  es: ["U25", "Busca un ciclista arriba para empezar a comparar"],
  fr: ["U25", "Cherche un coureur ci-dessus pour commencer à comparer"],
  nl: ["U25", "Zoek hierboven een renner om te beginnen met vergelijken"],
};

function readRiderLocale(language: string) {
  return JSON.parse(readFileSync(new URL(`../../public/locales/${language}/rider.json`, import.meta.url), "utf8"));
}

for (const [language, [ageBadge, searchPrompt]] of Object.entries(expectedCopy)) {
  // U25 = saesonalder <= 25 (UCI-reglen, #4587), saa maerket maa ikke sige "under 25".
  test(`${language}: comparison age badge uses the U25 term`, () => {
    assert.equal(readRiderLocale(language).compare.u25, ageBadge);
  });

  test(`${language}: empty comparison points to the search field above`, () => {
    assert.equal(readRiderLocale(language).compare.emptyTitle, searchPrompt);
  });
}

test("da: comparison subtitle calls rider abilities evner", () => {
  assert.equal(readRiderLocale("da").compare.subtitle, "Tilføj op til 3 ryttere, og sammenlign deres evner");
});
