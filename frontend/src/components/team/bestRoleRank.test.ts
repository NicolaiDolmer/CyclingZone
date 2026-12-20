import { test } from "node:test";
import assert from "node:assert/strict";
import { bestRoleRanks } from "./bestRoleRank.ts";
import { compareRidersByFilter } from "../../lib/riderColumnSort.js";
import { cycleSortState } from "../../lib/riderSort.js";

const words = ["Tidskører", null, "Bjergrytter", "Årgangsrytter", "Bjergrytter", "Sprinter"];

function sorted(dir: "asc" | "desc") {
  const ranks = bestRoleRanks(words, "da");
  const rows = words.map((word) => ({ word, _bestRoleRank: word ? ranks.get(word) : null }));
  return rows.sort((a, b) => compareRidersByFilter(a, b, { sort: "_bestRoleRank", sort_dir: dir })).map((r) => r.word);
}

test("#9447: Bedste rolle nu sorteres efter det viste ord, uden rolle sidst i begge retninger", () => {
  assert.deepEqual(sorted("asc"), ["Bjergrytter", "Bjergrytter", "Sprinter", "Tidskører", "Årgangsrytter", null]);
  assert.deepEqual(sorted("desc"), ["Årgangsrytter", "Tidskører", "Sprinter", "Bjergrytter", "Bjergrytter", null]);
});

test("#9447: første tryk på Bedste rolle nu starter ved A, det næste vender", () => {
  const first = cycleSortState({ sort: "value", dir: "desc" }, "_bestRoleRank");
  assert.deepEqual(first, { sort: "_bestRoleRank", dir: "asc" });
  assert.equal(cycleSortState(first, "_bestRoleRank").dir, "desc");
});
