import { test } from "node:test";
import assert from "node:assert/strict";
import { findPluralSuffixViolations } from "./i18n-check-plural-suffix.mjs";

test("flagger _one/_other-noegler, også indlejret", () => {
  const locale = {
    hero: {
      assistant_one: "{count} rider rides the assistant's plan",
      assistant_other: "{count} riders ride the assistant's plan",
    },
    top_other: "x",
  };
  assert.deepEqual(findPluralSuffixViolations(locale, "fixture.json"), [
    "fixture.json → hero.assistant_one",
    "fixture.json → hero.assistant_other",
    "fixture.json → top_other",
  ]);
});

test("flagger _few/_many kun naar en _one/_other-soeskende findes", () => {
  const locale = { days_one: "a", days_few: "b", days_many: "c" };
  assert.deepEqual(findPluralSuffixViolations(locale, "f.json"), [
    "f.json → days_one",
    "f.json → days_few",
    "f.json → days_many",
  ]);
});

test("almindelige ord paa _many/_few og ICU-flertal er rene", () => {
  const locale = {
    bulk_price_too_many: "Max {max} listings per call",
    chase_too_few: "Too few riders",
    group_merged: "{riders} {count, plural, one {rejoins} other {rejoin}} a group.",
    group_merged_many: "{count} riders regroup.",
    hero: { assistant: "{count, plural, one {# rider rides} other {# riders ride}} the plan" },
  };
  assert.deepEqual(findPluralSuffixViolations(locale, "f.json"), []);
});
