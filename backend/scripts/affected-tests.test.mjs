import test from "node:test";
import assert from "node:assert/strict";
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
