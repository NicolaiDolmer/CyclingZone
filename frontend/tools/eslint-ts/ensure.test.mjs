import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureInstalled, isInstalled } from "./ensure.mjs";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "eslint-ts-"));
  writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3}');
  return dir;
}

const quiet = () => {};

test("installerer, når node_modules mangler, og springer over bagefter", () => {
  const dir = fixture();
  const calls = [];
  const run = (cmd, opts) => {
    calls.push([cmd, opts.cwd]);
    mkdirSync(join(dir, "node_modules"), { recursive: true });
  };
  assert.equal(isInstalled(dir), false);
  assert.equal(ensureInstalled({ dir, run, log: quiet }), true);
  assert.deepEqual(calls, [["npm ci --ignore-scripts --no-audit --no-fund", dir]]);
  assert.equal(isInstalled(dir), true);
  assert.equal(ensureInstalled({ dir, run, log: quiet }), false);
  assert.equal(calls.length, 1);
});

test("en ændret lockfil giver en ny installation", () => {
  const dir = fixture();
  const run = () => mkdirSync(join(dir, "node_modules"), { recursive: true });
  ensureInstalled({ dir, run, log: quiet });
  writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3,"x":1}');
  assert.equal(isInstalled(dir), false);
  assert.equal(ensureInstalled({ dir, run, log: quiet }), true);
});

test("en fejlet installation efterlader ingen markør", () => {
  const dir = fixture();
  const run = () => {
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    throw new Error("npm ci fejlede");
  };
  assert.throws(() => ensureInstalled({ dir, run, log: quiet }), /npm ci fejlede/);
  assert.equal(isInstalled(dir), false);
});
