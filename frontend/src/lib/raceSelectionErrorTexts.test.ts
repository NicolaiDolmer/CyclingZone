// Fejlen vises som races:selection.errors.<kode> på planlægningssiden, løbets side og den gamle side.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const errors = (lang: string) => JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/races.json`, import.meta.url), "utf8")).selection.errors;

test("mangler truppen en leder, siger teksten sprinter, når løbet tillader det", () => {
  assert.equal(errors("en").selection_captain_or_sprinter_required, "Pick a captain or a sprinter among your selected riders.");
  assert.equal(errors("da").selection_captain_or_sprinter_required, "Vælg en kaptajn eller en sprinter blandt de udtagne ryttere.");
  assert.equal(errors("en").selection_captain_required, "Pick a captain among your selected riders.");
  for (const lang of ["es", "fr", "nl"]) assert.match(errors(lang).selection_captain_or_sprinter_required, /sprint/i, lang);
});
