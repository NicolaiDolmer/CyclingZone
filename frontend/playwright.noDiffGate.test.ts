// #9289: spaerren mod fuld lokal e2e uden frontend-aendring. Se playwright.noDiffGate.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, hasSpecFilter, ALLOW_ENV } from "./playwright.noDiffGate.ts";

const full = ["node", "playwright", "test"];
const local: Record<string, string | undefined> = {};

test("fuld suite lokalt uden frontend-diff spaerres (8/12-tilfaeldet: kun backend/docs eller ingen diff)", () => {
  assert.equal(decide({ env: local, argv: full, changedFiles: [] }).block, true);
  assert.equal(decide({ env: local, argv: full, changedFiles: ["backend/lib/x.js", "docs/NOW.md"] }).block, true);
});

test("frontend-diff tillader fuld suite, ogsaa med Windows-stier", () => {
  assert.equal(decide({ env: local, argv: full, changedFiles: ["frontend/src/App.jsx"] }).block, false);
  assert.equal(decide({ env: local, argv: full, changedFiles: ["frontend\\src\\App.jsx"] }).block, false);
});

test("CI, override og ukendt git spaerrer aldrig", () => {
  assert.equal(decide({ env: { CI: "true" }, argv: full, changedFiles: [] }).block, false);
  assert.equal(decide({ env: { [ALLOW_ENV]: "1" }, argv: full, changedFiles: [] }).block, false);
  assert.equal(decide({ env: local, argv: full, changedFiles: null }).block, false);
});

test("maalrettede koersler er altid tilladt; flag alene er ikke et filter", () => {
  assert.equal(hasSpecFilter([...full, "tests/e2e/foo.spec.ts"]), true);
  assert.equal(hasSpecFilter([...full, "--project=desktop-chromium", "foo"]), true);
  assert.equal(hasSpecFilter([...full, "-g", "auktion"]), true);
  assert.equal(hasSpecFilter([...full, "--project", "desktop-chromium"]), false);
  assert.equal(hasSpecFilter([...full, "--workers=1", "--update-snapshots"]), false);
  assert.equal(hasSpecFilter(full), false);
  for (const f of ["--list", "--only-changed", "--only-changed=origin/main", "--last-failed", "--ui", "--debug"]) {
    assert.equal(hasSpecFilter([...full, f]), true, f);
  }
  assert.equal(decide({ env: local, argv: [...full, "foo.spec.ts"], changedFiles: [] }).block, false);
});
