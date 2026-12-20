import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureInstalled, INSTALL_COMMAND, isInstalled } from "./ensure.mjs";

const ENSURE_URL = new URL("./ensure.mjs", import.meta.url).href;
const quiet = () => {};

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "eslint-ts-"));
  writeFileSync(join(dir, "package.json"), '{"name":"fixture","private":true}');
  writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3}');
  return dir;
}

function writePkg(dir, name, version) {
  const p = join(dir, "node_modules", name);
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
  writeFileSync(join(p, "index.js"), "module.exports = {};\n");
}

/** Det, `npm ci` efterlader: parseren og TypeScript 6. */
function fakeInstall(dir, { tsVersion = "6.0.2", parser = true } = {}) {
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  if (parser) writePkg(dir, "@typescript-eslint/parser", "8.75.0");
  if (tsVersion) writePkg(dir, "typescript", tsVersion);
}

test("installerer, når node_modules mangler, og springer over bagefter", () => {
  const dir = fixture();
  const calls = [];
  const run = (cmd, opts) => {
    calls.push([cmd, opts.cwd]);
    fakeInstall(dir);
  };
  assert.equal(isInstalled(dir), false);
  assert.equal(ensureInstalled({ dir, run, log: quiet }), true);
  assert.deepEqual(calls, [[INSTALL_COMMAND, dir]]);
  assert.equal(isInstalled(dir), true);
  assert.equal(ensureInstalled({ dir, run, log: quiet }), false);
  assert.equal(calls.length, 1);
  assert.equal(existsSync(join(dir, ".install-lock")), false, "låsen frigives");
});

test("en ændret lockfil giver en ny installation", () => {
  const dir = fixture();
  const run = () => fakeInstall(dir);
  ensureInstalled({ dir, run, log: quiet });
  writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3,"x":1}');
  assert.equal(isInstalled(dir), false);
  assert.equal(ensureInstalled({ dir, run, log: quiet }), true);
});

test("en fejlet installation efterlader ingen markør og ingen lås", () => {
  const dir = fixture();
  const run = () => {
    fakeInstall(dir);
    throw new Error("npm ci fejlede");
  };
  assert.throws(() => ensureInstalled({ dir, run, log: quiet }), /npm ci fejlede/);
  assert.equal(isInstalled(dir), false);
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});

test("omit=dev: dev-pakkerne tages med, og uden parser eller TS6 skrives ingen markør", () => {
  assert.match(INSTALL_COMMAND, /--include=dev/);
  const noParser = fixture();
  assert.throws(
    () => ensureInstalled({ dir: noParser, run: () => fakeInstall(noParser, { parser: false }), log: quiet }),
    /@typescript-eslint\/parser/,
  );
  assert.equal(isInstalled(noParser), false);
  const noTs = fixture();
  assert.throws(() => ensureInstalled({ dir: noTs, run: () => fakeInstall(noTs, { tsVersion: null }), log: quiet }), /typescript/);
  assert.equal(isInstalled(noTs), false);
  const ts7 = fixture();
  assert.throws(
    () => ensureInstalled({ dir: ts7, run: () => fakeInstall(ts7, { tsVersion: "7.0.2" }), log: quiet }),
    /forventede TypeScript 6/,
  );
  assert.equal(isInstalled(ts7), false);
});

test("en efterladt lås fra en død proces blokerer ikke", () => {
  const dir = fixture();
  mkdirSync(join(dir, ".install-lock"));
  // Fast ur (regel 16): låsen er sat 60 s før "nu", langt over waitMs.
  const LOCKED_AT = Date.parse("2026-12-01T12:00:00Z");
  utimesSync(join(dir, ".install-lock"), new Date(LOCKED_AT), new Date(LOCKED_AT));
  const now = () => LOCKED_AT + 60_000;
  assert.equal(ensureInstalled({ dir, run: () => fakeInstall(dir), log: quiet, lock: { waitMs: 1000, pollMs: 10, now } }), true);
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});

// Tre rigtige processer på samme tid: kun én kører installationen, de andre venter og
// finder markøren. Installationen tager 400 ms, så de overlapper med sikkerhed.
// Fast ur (regel 16): hvert barn får CHILD_CLOCK ind som `lock.now`. Uret står stille før
// låsens mtime, så en ventende kørsel aldrig ser låsen som efterladt og aldrig rammer
// sin deadline, uanset maskinens hastighed. Barnet skriver, hvor mange gange uret blev læst.
const CHILD_CLOCK = Date.parse("2000-01-01T00:00:00Z");
function child(dir, logFile, readyFile, clockFile) {
  const code = `
    import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    const { ensureInstalled } = await import(${JSON.stringify(ENSURE_URL)});
    const dir = ${JSON.stringify(dir)};
    const pkg = (name, version) => {
      const p = join(dir, "node_modules", name);
      mkdirSync(p, { recursive: true });
      writeFileSync(join(p, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
      writeFileSync(join(p, "index.js"), "module.exports = {};");
    };
    const run = () => {
      appendFileSync(${JSON.stringify(logFile)}, "install\\n");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
      pkg("@typescript-eslint/parser", "8.75.0");
      pkg("typescript", "6.0.2");
    };
    // Startlinje: alle tre børn er klar, før nogen af dem tjekker markøren.
    appendFileSync(${JSON.stringify(readyFile)}, "ready\\n");
    while (readFileSync(${JSON.stringify(readyFile)}, "utf8").split("\\n").length <= 3) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    let reads = 0;
    const now = () => (reads++, ${CHILD_CLOCK});
    ensureInstalled({ dir, run, log: () => {}, lock: { pollMs: 20, now } });
    writeFileSync(${JSON.stringify(clockFile)}, String(reads));
  `;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (status) => (status === 0 ? resolve() : reject(new Error(`exit ${status}: ${err}`))));
  });
}

test("tre samtidige lint-kørsler installerer kun én gang", { timeout: 60_000 }, async () => {
  const dir = fixture();
  const logFile = join(dir, "installs.log");
  writeFileSync(logFile, "");
  const readyFile = join(dir, "ready.log");
  writeFileSync(readyFile, "");
  const clocks = [1, 2, 3].map((i) => join(dir, `clock-${i}.txt`));
  await Promise.all(clocks.map((clockFile) => child(dir, logFile, readyFile, clockFile)));
  assert.equal(readFileSync(logFile, "utf8"), "install\n");
  // Alle tre børn tog låsen med det faste ur, ikke væguret.
  for (const clockFile of clocks) assert.ok(Number(readFileSync(clockFile, "utf8")) > 0, clockFile);
  assert.equal(isInstalled(dir), true);
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});
