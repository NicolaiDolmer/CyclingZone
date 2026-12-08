// Spor 9 (owner 5/12): the tab row stands in the same place on every tab, without an
// empty gap. On a phone Train now sits small in the header's top right corner (as on a
// computer), in a title row that keeps its 44 px height with or without the button,
// and the lock line shows on every tab, Program included. On Program Train now is a
// secondary button: one gold button per view, and the lock line names a button that is
// there. Measured on main: 27 px jump on desktop, 82 px on a phone.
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

test("Program keeps one gold button: Train now is secondary there", () => {
  assert.match(page, /variant=\{assistantPanelOpen \|\| !showHeaderTrainingActions \? "secondary" : "primary"\}/);
  assert.match(page, /actions=\{showHeaderTrainingActions \|\| trainingW1\s*\? \(primaryButton/);
});
