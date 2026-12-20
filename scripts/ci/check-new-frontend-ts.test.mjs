// #9574: preflight skal afvise nye JS-filer i hele frontend/, ikke kun i
// frontend/src og frontend/tests (AGENTS regel 31).
//
//   node --test scripts/ci/check-new-frontend-ts.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { main, newFrontendJsFiles, parseNameStatusZ } from "./check-new-frontend-ts.mjs";

test("nye JS-filer afvises overalt i frontend/, også uden for src og tests", () => {
  const added = [
    "frontend/vite-plugins/ny.js",
    "frontend/scripts/ny.mjs",
    "frontend/playwright.ny.config.js",
    "frontend/ny.config.cjs",
    "frontend/src/Ny.jsx",
    "frontend/tests/e2e/ny.spec.js",
  ];
  assert.deepEqual(newFrontendJsFiles(added.map((file) => `A\t${file}`)), added);
});

test("TypeScript, public/ og filer uden for frontend/ godtages", () => {
  const lines = [
    "A\tfrontend/vite-plugins/ny.ts",
    "A\tfrontend/src/Ny.tsx",
    "A\tfrontend/public/sw.js",
    "A\tbackend/lib/ny.js",
    "A\tscripts/ny.mjs",
    "A\tfrontend/src/data.json",
  ];
  assert.deepEqual(newFrontendJsFiles(lines), []);
});

test("omdøbning: .ts til .js afvises, flytning af en eksisterende JS-fil godtages", () => {
  assert.deepEqual(newFrontendJsFiles(["R100\tfrontend/vite-plugins/a.ts\tfrontend/vite-plugins/a.js"]), [
    "frontend/vite-plugins/a.js",
  ]);
  assert.deepEqual(newFrontendJsFiles(["R095\tfrontend/src/old.jsx\tfrontend/src/pages/old.jsx"]), []);
  assert.deepEqual(newFrontendJsFiles(["R100\tfrontend/src/a.js\tfrontend/src/a.ts"]), []);
  assert.deepEqual(newFrontendJsFiles(["C080\tfrontend/src/a.ts\tfrontend/src/b.js"]), ["frontend/src/b.js"]);
});

test("Windows-skråstreger og CRLF-rester normaliseres", () => {
  assert.deepEqual(newFrontendJsFiles(["A\tfrontend\\vite-plugins\\ny.js\r"]), ["frontend/vite-plugins/ny.js"]);
});

// Rigtig git: en ny .js i frontend/vite-plugins på en gren afvises, en ny .ts godtages.
function git(cwd, ...args) {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "ignore",
  });
}

function repoWith(file) {
  const dir = mkdtempSync(join(tmpdir(), "cz-ts-rule-"));
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, "frontend/src"), { recursive: true });
  writeFileSync(join(dir, "frontend/src/app.ts"), "export {};\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "feature");
  mkdirSync(join(dir, dirname(file)), { recursive: true });
  writeFileSync(join(dir, file), "export {};\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "ny fil");
  return dir;
}

test("vagten fejler på en ny .js i vite-plugins/ og består med .ts (rigtig git)", (t) => {
  const messages = [];
  const capture = { log: (m) => messages.push(m), error: (m) => messages.push(m) };
  const jsRepo = repoWith("frontend/vite-plugins/ny.js");
  const tsRepo = repoWith("frontend/vite-plugins/ny.ts");
  t.after(() => {
    rmSync(jsRepo, { recursive: true, force: true });
    rmSync(tsRepo, { recursive: true, force: true });
  });
  assert.equal(main({ baseRef: "main", cwd: jsRepo, ...capture }), 1);
  assert.ok(messages.some((m) => m.includes("frontend/vite-plugins/ny.js")));
  assert.equal(main({ baseRef: "main", cwd: tsRepo, ...capture }), 0);
});

test("mangler base-ref, springes vagten over i stedet for at fejle", (t) => {
  const repo = repoWith("frontend/vite-plugins/ny.js");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const messages = [];
  assert.equal(main({ baseRef: "origin/findes-ikke", cwd: repo, log: (m) => messages.push(m), error: () => {} }), 0);
  assert.match(messages.join("\n"), /sprunget over/);
});

test("-z-output: R/C-poster har to stier, og stier står ordret", () => {
  const out = "A\0frontend/æble.js\0R100\0frontend/a.ts\0frontend/a.js\0C080\0frontend/b.ts\0frontend/c.js\0";
  assert.deepEqual(parseNameStatusZ(out), [
    "A\tfrontend/æble.js",
    "R100\tfrontend/a.ts\tfrontend/a.js",
    "C080\tfrontend/b.ts\tfrontend/c.js",
  ]);
});

test("en ny .js med æ i navnet afvises (git citerer ikke-ASCII-stier uden -z)", (t) => {
  const repo = repoWith("frontend/vite-plugins/æble.js");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, "config", "core.quotePath", "true");
  const messages = [];
  const capture = { log: (m) => messages.push(m), error: (m) => messages.push(m) };
  assert.equal(main({ baseRef: "main", cwd: repo, ...capture }), 1);
  assert.ok(messages.some((m) => m.includes("frontend/vite-plugins/æble.js")), messages.join("\n"));
});

test("--strict (CI): mangler base-ref, fejler vagten i stedet for at springe over", (t) => {
  const repo = repoWith("frontend/vite-plugins/ny.ts");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const messages = [];
  const capture = { log: (m) => messages.push(m), error: (m) => messages.push(m) };
  assert.equal(main({ baseRef: "origin/findes-ikke", strict: true, cwd: repo, ...capture }), 1);
  assert.doesNotMatch(messages.join("\n"), /sprunget over/);
});

test("CI-formen HEAD^1 finder PR'ens nye JS-fil", (t) => {
  const repo = repoWith("frontend/vite-plugins/ny.js");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const messages = [];
  const capture = { log: (m) => messages.push(m), error: (m) => messages.push(m) };
  assert.equal(main({ baseRef: "HEAD^1", strict: true, cwd: repo, ...capture }), 1);
  assert.ok(messages.some((m) => m.includes("frontend/vite-plugins/ny.js")));
});
