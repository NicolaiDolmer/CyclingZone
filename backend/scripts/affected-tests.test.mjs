import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affectedSources, needsFullRun, selectAffectedTests } from "./affected-tests.mjs";

const SOURCES = new Map([
  ["backend/lib/money.js", "export const a = 1;"],
  ["backend/lib/loan.js", 'import { a } from "./money.js";'],
  ["backend/lib/loan.test.js", 'import { b } from "./loan.js";'],
  ["backend/lib/lazy.test.js", 'const m = await import("./money.js");'],
  ["backend/lib/reads.test.js", 'readFileSync(new URL("./money.js", import.meta.url));'],
  ["backend/lib/__fixtures__/schema.js", "const M = '2026-12-01-new.sql'; file(`../../database/${M}`);"],
  ["backend/lib/schema.test.js", "import { open } from './__fixtures__/schema.js';"],
  ["backend/lib/other.test.js", 'import { z } from "./other.js";'],
]);
const findTest = (dir, name) =>
  path.join(dir, readdirSync(dir, { recursive: true }).find((f) => path.basename(f) === name && !f.includes("node_modules")));
const tests = (changed) => [...affectedSources(changed, SOURCES)].filter((f) => f.includes(".test.")).sort();

test("follows imports backwards through several files", () => {
  assert.deepEqual(tests(["backend/lib/money.js"]), [
    "backend/lib/lazy.test.js", "backend/lib/loan.test.js", "backend/lib/reads.test.js",
  ]);
});

test("a changed test file is always selected, and nothing unrelated is", () => {
  assert.deepEqual(tests(["backend/lib/other.test.js"]), ["backend/lib/other.test.js"]);
});

test("a migration named in a fixture selects the tests using that fixture", () => {
  assert.deepEqual(tests(["database/2026-12-01-new.sql"]), ["backend/lib/schema.test.js"]);
});

test("a deleted file still selects the tests that import it", () => {
  assert.deepEqual(tests(["backend/lib/other.js"]), ["backend/lib/other.test.js"]);
});

test("guards that scan directories run for any change, also through a helper", () => {
  const guards = new Map([
    ["backend/lib/scan.js", 'readdirSync(dir)'],
    ["backend/lib/helperGuard.test.js", 'import "./scan.js";'],
    ["backend/lib/guard.test.js", "readdirSync(dir)"],
    ["backend/lib/plain.test.js", 'import "./money.js";'],
  ]);
  const picked = (changed) => [...affectedSources(changed, guards)].filter((f) => f.includes(".test.")).sort();
  assert.deepEqual(picked(["backend/lib/brandNew.js"]), ["backend/lib/guard.test.js", "backend/lib/helperGuard.test.js"]);
  assert.deepEqual(picked([]), []);
});

test("chains that leave backend and come back are followed, also without file endings", () => {
  const chain = new Map([
    ["backend/lib/engine.js", "export const a = 1;"],
    ["scripts/recovery.mjs", 'import "../backend/lib/engine.js";'],
    ["backend/lib/recovery.test.js", 'import "../../scripts/recovery.mjs";'],
    ["frontend/src/lib/causes.ts", 'import "./words";'],
    ["frontend/src/lib/words.ts", "export const w = 1;"],
    ["backend/lib/story.test.js", 'import "../../frontend/src/lib/causes.ts";'],
  ]);
  assert.ok(affectedSources(["backend/lib/engine.js"], chain).has("backend/lib/recovery.test.js"));
  assert.ok(affectedSources(["frontend/src/lib/words.ts"], chain).has("backend/lib/story.test.js"));
});

test("a guard is found through several helpers", () => {
  const guard = new Map([
    ["scripts/lint.mjs", "readdirSync(dir)"],
    ["backend/lib/helper.js", 'import "../../scripts/lint.mjs";'],
    ["backend/lib/guard.test.js", 'import "./helper.js";'],
  ]);
  assert.ok(affectedSources(["backend/lib/brandNew.js"], guard).has("backend/lib/guard.test.js"));
});

test("a computed import follows the bare file name, other mentions do not", () => {
  const computed = new Map([
    ["backend/lib/rider.js", "export const a = 1;"],
    ["backend/lib/form.js", 'import "./rider.js";'],
    ["backend/lib/computed.test.js", "await import(lib('form.js').href);"],
    ["backend/lib/literal.test.js", "await import('./other.js'); label('form.js');"],
  ]);
  const picked = affectedSources(["backend/lib/rider.js"], computed);
  assert.ok(picked.has("backend/lib/computed.test.js"));
  assert.ok(!picked.has("backend/lib/literal.test.js"));
});

test("the real repo selects the guards and chains the review found missing", () => {
  const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
  const names = ["financeTypeConstraintGuard.test.js", "trainingRecoveryApply.integration.test.js", "nyRytterFormkurve8089.test.js"];
  const files = names.map((name) => path.join(repoRoot, "backend", "lib", name));
  const picked = (changed) => selectAffectedTests(files, { repoRoot, changedFiles: [changed] }).files.map((f) => path.basename(f));
  assert.deepEqual(picked("backend/lib/dailyTrainingEngine.js"), names);
  assert.deepEqual(picked("database/2099-01-01-new.sql"), names.slice(0, 1));
  const scorecard = findTest(path.join(repoRoot, "backend"), "scoutTravelScorecard.test.js");
  const started = selectAffectedTests([scorecard], { repoRoot, changedFiles: ["backend/lib/scoutEngine.js"] });
  assert.deepEqual(started.files, [scorecard], "scriptet startes som underproces");
});

test("no changes runs nothing and says so", () => {
  const result = selectAffectedTests(["x"], { repoRoot: ".", changedFiles: [] });
  assert.deepEqual(result.files, []);
  assert.match(result.reason, /INGEN aendringer/);
});

test("import cycles terminate", () => {
  const cycle = new Map([["backend/a.js", 'import "./b.js";'], ["backend/b.js", 'import "./a.js";']]);
  assert.equal(affectedSources(["backend/a.js"], cycle).size, 2);
});

test("shared test setup and package files require the full suite", () => {
  for (const file of ["backend/package.json", "backend/package-lock.json", "package.json", "backend/test-setup.js", "backend/scripts/run-tests.js"]) {
    assert.equal(needsFullRun([file]), true, file);
  }
  assert.equal(needsFullRun(["backend/lib/money.js", "frontend/package.json"]), false);
  assert.equal(selectAffectedTests([], { repoRoot: ".", changedFiles: ["backend/package.json"] }).files, null);
});

test("a git failure falls back to the full suite", () => {
  const result = selectAffectedTests([], { repoRoot: "C:/findes/ikke/9303" });
  assert.equal(result.files, null);
  assert.match(result.reason, /git kunne ikke/);
});
