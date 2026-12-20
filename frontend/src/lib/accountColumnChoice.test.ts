// #9074 · Kolonnevælgerens valg på kontoen: tekstformat og overgangen fra det gamle enheds-valg.
import { test } from "node:test";
import assert from "node:assert/strict";
import { legacyHiddenColumns, mergeOwnedHiddenColumns, parseHiddenColumns } from "./accountColumnChoice.ts";

const KEYS = ["CLM", "TT", "FLT", "SPR"];

test("gemt tekst giver kun kendte nøgler", () => {
  assert.deepEqual([...parseHiddenColumns("TT, SPR,old_key", KEYS)], ["TT", "SPR"]);
  assert.deepEqual([...parseHiddenColumns("", KEYS)], []);
  assert.deepEqual([...parseHiddenColumns(null, KEYS)], []);
});

test("teksten skrives i kolonnesættets orden, så samme valg giver samme tekst", () => {
  assert.equal(mergeOwnedHiddenColumns(undefined, new Set(["SPR", "CLM"]), KEYS), "CLM,SPR");
  assert.equal(mergeOwnedHiddenColumns("", new Set(), KEYS), "");
});

test("#9516: et klik i den gamle tabel rører kun dens egne kolonner i kontoens valg", () => {
  // Codex' fund: "salary,+jersey_days" fra den færdige tabel blev til "sprint".
  const stats = ["sprint", "climbing", "tt"];
  assert.equal(mergeOwnedHiddenColumns("salary,+jersey_days", new Set(["sprint"]), stats), "sprint,salary,+jersey_days");
  assert.equal(mergeOwnedHiddenColumns("salary,sprint,+jersey_days", new Set(), stats), "salary,+jersey_days");
  assert.equal(mergeOwnedHiddenColumns("+sprint,salary", new Set(["tt"]), stats), "tt,+sprint,salary");
});

test("#9516: kan teksten ikke gemmes, bliver kontoens valg stående", () => {
  const tokens = Array.from({ length: 16 }, (_, i) => `k${String(i).padStart(2, "0")}${"o".repeat(56)}`);
  const long = [...tokens, "z".repeat(38)].join(",");
  assert.equal(long.length, 998);
  assert.equal(mergeOwnedHiddenColumns(long, new Set(["CLM", "TT"]), KEYS), long);
});

test("det gamle valg (synlige nøgler på enheden) bliver til skjulte nøgler", () => {
  const storage = { getItem: (key: string) => (key === "cz-riders-visible-stats" ? JSON.stringify(["CLM", "FLT"]) : null) };
  assert.deepEqual([...(legacyHiddenColumns(storage, "cz-riders-visible-stats", KEYS) ?? [])], ["TT", "SPR"]);
});

test("intet gammelt valg, ødelagt JSON eller intet lager = null (alle vises)", () => {
  assert.equal(legacyHiddenColumns({ getItem: () => null }, "k", KEYS), null);
  assert.equal(legacyHiddenColumns({ getItem: () => "{nope" }, "k", KEYS), null);
  assert.equal(legacyHiddenColumns({ getItem: () => JSON.stringify({ a: 1 }) }, "k", KEYS), null);
  assert.equal(legacyHiddenColumns(null, "k", KEYS), null);
});
