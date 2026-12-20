import test from "node:test";
import assert from "node:assert/strict";
import { countDirectAccess, compareAgainstBaseline, readBaseline, scanUi } from "./check-data-access.mjs";

test("counts direct supabase and apiFetch calls, also across line breaks and aliases", () => {
  assert.equal(countDirectAccess(`await supabase.from("teams").select("*")`), 1);
  assert.equal(countDirectAccess(`await supabase\n  .from("riders")\n  .select()`), 1);
  assert.equal(countDirectAccess(`db.from("x"); sb.rpc("y"); supabase.rpc("z")`), 3);
  assert.equal(countDirectAccess(`const r = await apiFetch(\`\${API}/api/x\`)`), 1);
});

test("ignores comments, Array.from and look-alike names", () => {
  assert.equal(countDirectAccess(`// supabase.from("x") er forbudt\n/* apiFetch( */`), 0);
  assert.equal(countDirectAccess(`Array.from(set); myApiFetch(1); client.apiFetch(2)`), 0);
  assert.equal(countDirectAccess(`const url = "https://example.com"; apiFetch(url)`), 1);
});

test("a new call fails; a file in baseline may shrink", () => {
  const base = { "src/pages/A.jsx": 2 };
  assert.equal(compareAgainstBaseline({ "src/pages/A.jsx": 3 }, base).violations.length, 1);
  assert.equal(compareAgainstBaseline({ "src/pages/New.tsx": 1 }, base).violations.length, 1);
  const shrink = compareAgainstBaseline({ "src/pages/A.jsx": 1 }, base);
  assert.equal(shrink.violations.length, 0);
  assert.equal(shrink.shrunk.length, 1);
});

test("guard: UI has no direct data calls beyond the committed baseline (#6494)", () => {
  const { violations } = compareAgainstBaseline(scanUi(), readBaseline());
  assert.deepEqual(violations, [], "Hent via en hook i src/data/ (docs/FRONTEND_DATA_RULES.md)");
});
