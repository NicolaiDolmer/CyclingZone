// Spor 9 (5/12): a control's accessible name must contain its visible text (WCAG 2.5.3,
// label in name), and small icon buttons need a 24 px touch target (MOBILE_TASTE).
// Source guards, the same pattern as trainingLoadStates.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LANGS = ["en", "da", "es", "fr", "nl"];

test("the 'Use' button's hidden name starts with the visible word in every language", () => {
  for (const lang of LANGS) {
    const json = JSON.parse(read(`../../../public/locales/${lang}/training.json`));
    const visible: string = json.decision.use;
    const hidden: string = json.decision.useAria;
    assert.ok(hidden.startsWith(visible), `${lang}: "${hidden}" must start with "${visible}"`);
  }
});

test("the phone abilities button keeps its visible text as the name", () => {
  const src = read("./DevelopmentTabXp.tsx");
  const phoneButton = src.slice(src.indexOf("<Name row={row} short />"));
  const button = phoneButton.slice(0, phoneButton.indexOf("</button>"));
  assert.doesNotMatch(button, /aria-label=/, "no aria-label that replaces the visible ability text");
  assert.match(button, /<span className="sr-only">\{t\("developmentXp\.openAbilities"/);
});

test("a shortened rider name keeps the shown text first in the link name", () => {
  const src = read("../rider/RiderNameCell.jsx");
  assert.match(src, /aria-label=\{fullName && shown !== fullName \? `\$\{shown\} \(\$\{fullName\}\)` : undefined\}/);
});

test("jersey and talent icon buttons reach 24 px and keep 24 px between their centres", () => {
  for (const file of ["../rider/ChampionJersey.tsx", "../rider/TalentMark.tsx"]) {
    const src = read(file);
    assert.match(src, /className="relative inline-flex items-center justify-center rounded-cz p-0\.5 -my-0\.5 before:absolute before:-inset-0\.5 before:content-\[''\]/, file);
  }
});
