// Lageret for udgivne patch notes: én JSON-fil pr. udgave i released/ (store.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  LEGACY_FILE,
  LEGACY_SHIM_SOURCE,
  REPO_ROOT,
  RELEASED_DIR,
  compareVersion,
  isReleasedPath,
  parseEntry,
  parseLegacySource,
  readEntriesAtRef,
  readReleased,
  releasedPath,
  renderPatchesSource,
  serializeEntry,
  sortEntries,
} from "./store.mjs";

const entry = (version, extra = {}) => ({ version, date: "2026-12-01", changes: [], ...extra });

test("hver fil i released/ hedder sin version og er skrevet kanonisk (2 mellemrum, linjeskift til sidst)", () => {
  const dir = join(REPO_ROOT, ...RELEASED_DIR.split("/"));
  const names = readdirSync(dir);
  assert.ok(names.length > 1000, `for få udgaver: ${names.length}`);
  for (const name of names) {
    assert.match(name, /^\d+(?:\.\d+)+\.json$/, name);
    const text = readFileSync(join(dir, name), "utf8");
    assert.equal(text, serializeEntry(parseEntry(name, text)), `${name} er ikke kanonisk JSON; skriv den med store.mjs writeEntry`);
  }
});

test("readReleased: nyeste først, ingen dubletter", () => {
  const all = readReleased();
  for (let i = 1; i < all.length; i += 1) assert.ok(compareVersion(all[i - 1].version, all[i].version) > 0, `${all[i - 1].version} før ${all[i].version}`);
});

test("patchNotes.js er kun modulet, der læser lageret", () => {
  assert.equal(readFileSync(join(REPO_ROOT, ...LEGACY_FILE.split("/")), "utf8"), LEGACY_SHIM_SOURCE);
});

test("parseEntry: ugyldig JSON, forkert form og forkert filnavn afvises", () => {
  assert.throws(() => parseEntry("1.2.json", "{ nope"), /1\.2\.json: invalid JSON/);
  assert.throws(() => parseEntry("1.2.json", "[]"), /one JSON object/);
  assert.throws(() => parseEntry("1.2.json", JSON.stringify({ version: "x" })), /valid "version"/);
  // #8346: et fjerde led og en manglende/ugyldig dato afvises, ellers overser CI noten.
  assert.throws(() => parseEntry("7.638.0.1.json", JSON.stringify({ ...entry("7.638"), version: "7.638.0.1" })), /valid "version"/);
  assert.throws(() => parseEntry("1.2.json", JSON.stringify({ ...entry("1.2"), date: undefined })), /"date" as YYYY-MM-DD/);
  assert.throws(() => parseEntry("1.2.json", JSON.stringify({ ...entry("1.2"), date: "18-12-2026" })), /"date" as YYYY-MM-DD/);
  assert.throws(() => parseEntry("1.3.json", JSON.stringify(entry("1.2"))), /file name must be 1\.2\.json/);
  assert.deepEqual(parseEntry("1.2.json", serializeEntry(entry("1.2"))), entry("1.2"));
});

test("sortEntries: numerisk rækkefølge og dubletter afvises", () => {
  assert.deepEqual(sortEntries([entry("7.9"), entry("7.10"), entry("2.24.1")]).map((e) => e.version), ["7.10", "7.9", "2.24.1"]);
  assert.throws(() => sortEntries([entry("1.0"), entry("1.0")]), /duplicate version 1\.0/);
});

test("releasedPath og isReleasedPath", () => {
  assert.equal(releasedPath("7.638"), `${RELEASED_DIR}/7.638.json`);
  assert.ok(isReleasedPath(releasedPath("7.638")));
  assert.ok(isReleasedPath(releasedPath("7.638").replace(/\//g, "\\")));
  assert.ok(!isReleasedPath("frontend/src/data/patch-notes/pending/1-a.json"));
  assert.throws(() => releasedPath("../x"), /invalid patch notes version/);
});

test("renderPatchesSource giver den gamle tekstform, som parseLegacySource læser tilbage", () => {
  const list = [entry("1.1", { label: "x" }), entry("1.0")];
  const text = renderPatchesSource(list);
  assert.ok(text.startsWith('export const PATCHES = [\n{\n  "version": "1.1",'));
  assert.deepEqual(parseLegacySource(text), list);
});

/** Falsk git: svarer som ls-tree og cat-file --batch for et lille træ. */
function fakeGit(tree, legacy = null) {
  return (args, input) => {
    if (args[0] === "ls-tree") {
      if (!tree) throw new Error("not a tree");
      return Object.keys(tree).join("\n") + "\n";
    }
    if (args[0] === "cat-file") {
      return input.trim().split("\n").map((spec) => {
        const body = tree[spec.split("/").pop()];
        return `${"a".repeat(40)} blob ${Buffer.byteLength(body)}\n${body}\n`;
      }).join("");
    }
    if (args[0] === "show") {
      if (legacy === null) throw new Error("missing");
      return legacy;
    }
    throw new Error(`uventet git ${args.join(" ")}`);
  };
}

test("readEntriesAtRef: læser released/ (også æøå), falder tilbage til den gamle fil, ellers tom", () => {
  const tree = { "1.0.json": serializeEntry(entry("1.0")), "1.1.json": serializeEntry(entry("1.1", { label: "Sæsonstart" })) };
  assert.deepEqual(readEntriesAtRef(fakeGit(tree), "HEAD").map((e) => e.version), ["1.1", "1.0"]);
  assert.equal(readEntriesAtRef(fakeGit(tree), "HEAD")[0].label, "Sæsonstart");
  const legacy = renderPatchesSource([entry("0.9")]);
  assert.deepEqual(readEntriesAtRef(fakeGit(null, legacy), "old").map((e) => e.version), ["0.9"]);
  assert.deepEqual(readEntriesAtRef(fakeGit(null), "none"), []);
});
