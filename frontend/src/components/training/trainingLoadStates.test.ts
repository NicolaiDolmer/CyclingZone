// Spor 9 (5/12): a failed read must show an error, never a state that says something false
// ("training is paused", "groups are off", "no development yet"). Source guards, the same
// pattern as TrainingPage.wiring.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("useTraining marks a failed first read as loadError", () => {
  const src = read("../../lib/useTraining.js");
  assert.match(src, /if \(!res\.ok && !hasLoaded\.current\) setLoadError\(true\);/);
  assert.match(src, /catch \{[^}]*if \(!hasLoaded\.current\) setLoadError\(true\);/);
  assert.match(src, /hasLoaded\.current = true;\s+setLoadError\(false\);/);
  assert.match(src, /loading, loadError, savingIds/);
});

test("the training page shows ErrorState before any content when the first read failed", () => {
  const src = read("../../pages/TrainingPage.jsx");
  const gate = src.indexOf("if (training.loadError)");
  assert.ok(gate > 0, "the page needs a loadError gate");
  assert.ok(gate < src.indexOf("<OnboardingTour pageKey=\"training\""), "the gate comes before the page content");
  assert.match(src.slice(gate, gate + 600), /<ErrorState[\s\S]*t\("pageLoadError"\)[\s\S]*training\.refresh\(\)/);
});

test("the Groups tab waits for the first answer and shows an error, not 'groups are off'", () => {
  const hook = read("./groups/useTrainingGroups.ts");
  assert.match(hook, /useState<"loading" \| "ready" \| "error">\("loading"\)/);
  assert.match(hook, /if \(!res\.ok\) \{ setStatus\(\(prev\) => \(prev === "ready" \? prev : "error"\)\); return; \}/);
  const tab = read("./r5/GroupsTabV2.tsx");
  const loading = tab.indexOf('groups.status === "loading"');
  const error = tab.indexOf('groups.status === "error"');
  const off = tab.indexOf("if (!groups.enabled)");
  assert.ok(loading > 0 && error > 0 && off > 0);
  assert.ok(loading < off && error < off, "loading and error come before the 'off' state");
});

test("a failed development read on the rider page is an error, not an empty curve", () => {
  const page = read("../../pages/RiderStatsPage.jsx");
  assert.match(page, /setStatHistory\(res\.ok \? res\.data : \{ error: true \}\)/);
  assert.doesNotMatch(page, /setStatHistory\(\[\]\)/);
  const tab = read("../rider/profile/RiderDevelopmentTab.jsx");
  assert.match(tab, /if \(!Array\.isArray\(history\)\) \{\s+return \(\s+<ErrorState/);
});
