// Spor 9 (owner 5/12, "reserve the height"): Program keeps its single gold button,
// so it has no Train now and no explanation line, but the space they take on the
// other tabs is held, so the tab row stands in the same place on every tab
// (measured on main: 27 px jump on desktop, 82 px on a phone).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../pages/TrainingPage.jsx", import.meta.url), "utf8");

test("Program holds the explanation line's height invisibly", () => {
  assert.match(src, /const reserveHeaderSpace = !showHeaderTrainingActions;/);
  assert.match(src, /<div aria-hidden="true" className="invisible" data-testid="training-train-now-note-reserve">\s*<TrainNowNote [^>]*showExplanation className="mb-3" \/>/);
});

test("Program holds the phone's gold-button row", () => {
  assert.match(src, /isMobile && reserveHeaderSpace && \(primaryButton \|\| rosterMayRevealPrimary\) && \(\s*<div aria-hidden="true" className="mb-3 h-11" data-testid="training-primary-reserve" \/>/);
});

test("Program on the phone adds no empty header slot", () => {
  assert.match(src, /actions=\{showHeaderTrainingActions \? \(isMobile \? null : primaryButton\) : \(isMobile && trainingW1 \? null : <span ref=\{setProgramR5Actions\} \/>\)\}/);
});
