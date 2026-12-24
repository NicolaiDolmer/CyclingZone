// #9447 · Kontakten empty_states_9447: seedet off, registreret begge steder i
// backenden, og siderne vælger kun den nye udgave, når den er tændt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const read = (...p: string[]) => readFileSync(join(repo, ...p), "utf8");

test("kontakten er registreret i backend, seedet off og står i FEATURE_REGISTRY", () => {
  const catalog = read("backend", "lib", "stageFlagCatalog.js");
  assert.equal(catalog.split('"empty_states_9447"').length - 1, 2, "både i tavlen og i spillerens liste");
  const sql = read("database", "2026-12-22-9447-empty-states-flag.sql");
  assert.match(sql, /'empty_states_9447',\s*'"off"'::jsonb/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(read("docs", "FEATURE_REGISTRY.yml"), /flag: empty_states_9447/);
});

test("den rolige linje har hverken ikon eller stiplet boks", () => {
  const src = read("frontend", "src", "components", "ui", "EmptyState.jsx");
  const line = src.slice(src.indexOf('if (variant === "line")'), src.indexOf("border-dashed"));
  assert.match(line, /data-empty-line/);
  assert.doesNotMatch(line, /\{icon/);
});
