// Spor 9 (owner 5/12): the tab row stands in the same place on every tab, without an
// empty gap. On a phone Train now sits small in the header's top right corner (as on a
// computer), in a title row that keeps its 44 px height with or without the button,
// and the lock line shows on every tab, Program included. Program still has no Train
// now: one gold button per view. Measured on main: 27 px jump on desktop, 82 px on a phone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../../pages/TrainingPage.jsx", import.meta.url), "utf8");
const header = readFileSync(new URL("../ui/PageHeader.jsx", import.meta.url), "utf8");

test("the phone puts Train now in the header's title row", () => {
  assert.match(page, /actionsInTitleRow=\{isMobile\}/);
  assert.doesNotMatch(page, /mb-3 h-11 w-full/, "no full-width button row above the tabs");
});

test("the title row keeps its height with or without the button", () => {
  assert.match(header, /if \(actionsInTitleRow\) return \(/);
  assert.match(header, /<div className="flex min-h-11 items-center justify-between gap-3">/);
});

test("the lock line does not depend on the tab", () => {
  assert.match(page, /const showTrainNowExplanation = runNowInOverview \|\| primaryAction\.kind === "run" \|\| runNowBesidePrimary;/);
});

test("Program keeps one gold button: no Train now in its header", () => {
  assert.match(page, /actions=\{showHeaderTrainingActions\s*\n\s*\? \(primaryButton/);
  assert.match(page, /: \(isMobile && trainingW1 \? null : <span ref=\{setProgramR5Actions\} \/>\)\}/);
});
