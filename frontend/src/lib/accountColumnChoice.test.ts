// #9074 · Kolonnevælgerens valg på kontoen: tekstformat og overgangen fra det gamle enheds-valg.
import { test } from "node:test";
import assert from "node:assert/strict";
import { legacyHiddenColumns, parseHiddenColumns, serializeHiddenColumns } from "./accountColumnChoice.ts";

const KEYS = ["CLM", "TT", "FLT", "SPR"];

test("gemt tekst giver kun kendte nøgler", () => {
  assert.deepEqual([...parseHiddenColumns("TT, SPR,old_key", KEYS)], ["TT", "SPR"]);
  assert.deepEqual([...parseHiddenColumns("", KEYS)], []);
  assert.deepEqual([...parseHiddenColumns(null, KEYS)], []);
});

test("teksten skrives i kolonnesættets orden, så samme valg giver samme tekst", () => {
  assert.equal(serializeHiddenColumns(new Set(["SPR", "CLM"]), KEYS), "CLM,SPR");
  assert.equal(serializeHiddenColumns(new Set(), KEYS), "");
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
