import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureInstalled, INSTALL_COMMAND, isInstalled } from "./ensure.mjs";

const ENSURE_URL = new URL("./ensure.mjs", import.meta.url).href;
const quiet = () => {};
const fixedLock = { now: () => 0 };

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
  assert.equal(isInstalled(dir, fixedLock), false);
  assert.equal(ensureInstalled({ dir, run, log: quiet, lock: fixedLock }), true);
  assert.deepEqual(calls, [[INSTALL_COMMAND, dir]]);
  assert.equal(isInstalled(dir, fixedLock), true);
  assert.equal(ensureInstalled({ dir, run, log: quiet, lock: fixedLock }), false);
  assert.equal(calls.length, 1);
  assert.equal(existsSync(join(dir, ".install-lock")), false, "låsen frigives");
});

test("en ændret lockfil giver en ny installation", () => {
  const dir = fixture();
  const run = () => fakeInstall(dir);
  ensureInstalled({ dir, run, log: quiet, lock: fixedLock });
  writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3,"x":1}');
  assert.equal(isInstalled(dir, fixedLock), false);
  assert.equal(ensureInstalled({ dir, run, log: quiet, lock: fixedLock }), true);
});

test("en fejlet installation efterlader ingen markør og ingen lås", () => {
  const dir = fixture();
  const run = () => {
    fakeInstall(dir);
    throw new Error("npm ci fejlede");
  };
  assert.throws(() => ensureInstalled({ dir, run, log: quiet, lock: fixedLock }), /npm ci fejlede/);
  assert.equal(isInstalled(dir, fixedLock), false);
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});

test("omit=dev: dev-pakkerne tages med, og uden parser eller TS6 skrives ingen markør", () => {
  assert.match(INSTALL_COMMAND, /--include=dev/);
  const noParser = fixture();
  assert.throws(
    () => ensureInstalled({ dir: noParser, run: () => fakeInstall(noParser, { parser: false }), log: quiet, lock: fixedLock }),
    /@typescript-eslint\/parser/,
  );
  assert.equal(isInstalled(noParser, fixedLock), false);
  const noTs = fixture();
  assert.throws(
    () => ensureInstalled({ dir: noTs, run: () => fakeInstall(noTs, { tsVersion: null }), log: quiet, lock: fixedLock }),
    /typescript/,
  );
  assert.equal(isInstalled(noTs, fixedLock), false);
  const ts7 = fixture();
  assert.throws(
    () => ensureInstalled({ dir: ts7, run: () => fakeInstall(ts7, { tsVersion: "7.0.2" }), log: quiet, lock: fixedLock }),
    /forventede TypeScript 6/,
  );
  assert.equal(isInstalled(ts7, fixedLock), false);
});

// Kør indgreb i fs og Atomics i et separat barn. Det faste ur går frem ved
// hvert opslag, så en fejl i venteløkken ikke kan blokere resten af suiten.
function probe(dir, code, options = {}) {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { join } from "node:path";
    const { ensureInstalled, isInstalled } = await import(${JSON.stringify(ENSURE_URL)});
    const dir = ${JSON.stringify(dir)};
    let tick = 60_000;
    const attempt = () => ensureInstalled({
      dir, log() {}, run() { throw Error("install"); },
      lock: { now: () => tick++, waitMs: 20, pollMs: 7 },
    });
    ${code}
  `], { timeout: 15_000, ...options });
}

test("en langsom, levende ejer beholder låsen efter ventefristen", () => {
  const dir = fixture();
  const run = () => {
    utimesSync(join(dir, ".install-lock"), 1, 1);
    probe(dir, 'assert.throws(attempt, /ventede forgæves/);');
    fakeInstall(dir);
  };
  assert.equal(ensureInstalled({ dir, run, log: quiet, lock: fixedLock }), true);
});

test("en levende ejer med den gamle tomme låsemappe beholder låsen", () => {
  const dir = fixture();
  const lock = join(dir, ".install-lock");
  mkdirSync(lock);
  utimesSync(lock, 1, 1);
  probe(dir, 'assert.throws(attempt, /ventede forgæves/);');
  assert.ok(existsSync(lock));
});

function abandonedLock() {
  const dir = fixture();
  probe(dir, `
    ensureInstalled({
      dir, log() {}, lock: { now: () => 0 },
      run(cmd, options) {
        fs.writeFileSync(join(dir, "preload"), options.env?.NODE_OPTIONS?.split(" ").at(-1) ?? "");
        process.exit(0);
      },
    });
  `);
  assert.ok(existsSync(join(dir, ".install-lock")));
  return dir;
}

test("en efterladt lås fra en død proces blokerer ikke", () => {
  const dir = abandonedLock();
  let tick = 0;
  const lock = { waitMs: 20, pollMs: 1, now: () => tick++ };
  assert.equal(ensureInstalled({ dir, run: () => fakeInstall(dir), log: quiet, lock }), true);
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});

test("installationsprocessen holder låsen, selv om ESLint er afsluttet", () => {
  const dir = abandonedLock();
  // Node kører --require før --import, så også registreringen af npm bruger det faste ur.
  writeFileSync(join(dir, "clock.cjs"), `Date.now = () => ${CHILD_CLOCK};`);
  const preload = readFileSync(join(dir, "preload"), "utf8");
  const env = { ...process.env, NODE_OPTIONS: `--require=./clock.cjs ${preload}` };
  probe(dir, 'assert.throws(attempt, /ventede forgæves/);', { cwd: dir, env });
  probe(dir, 'assert.throws(attempt, /^Error: install$/);');
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});

test("en forsinket oprydning venter ved EPERM og skåner den næste ejer", () => {
  const dir = abandonedLock();
  utimesSync(join(dir, ".install-lock"), 1, 1);
  probe(dir, `
    const lock = join(dir, ".install-lock");
    const next = join(lock, "${process.pid}-abc");
    const remove = fs.rmdirSync;
    let attempts = 0;
    let paused = false;
    Atomics.wait = (_, __, ___, ms) => { paused = ms === 7; };
    fs.rmdirSync = (path) => {
      if (++attempts === 1) throw Object.assign(Error("busy"), { code: "EPERM" });
      if (attempts === 2) {
        assert.ok(paused);
        fs.renameSync(lock, join(dir, "old"));
        fs.mkdirSync(next, { recursive: true });
      }
      return remove(path);
    };
    syncBuiltinESMExports();
    assert.throws(attempt, /ventede forgæves/);
    assert.ok(fs.existsSync(next));
  `);
});

for (const code of ["EPERM", "EBUSY"]) {
  test(`${code} ved markørlæsning giver pause og et begrænset antal nye forsøg`, () => {
    const dir = fixture();
    ensureInstalled({ dir, run: () => fakeInstall(dir), log: quiet, lock: fixedLock });
    probe(dir, `
      const marker = join(dir, "node_modules", ".cz-eslint-ts-lock");
      const read = fs.readFileSync;
      const pauses = [];
      Atomics.wait = (_, __, ___, ms) => pauses.push(ms);
      let reads = 0;
      fs.readFileSync = (path, ...args) => {
        if (path === marker && ++reads !== 2) throw Object.assign(Error("busy"), { code: "${code}" });
        return read(path, ...args);
      };
      syncBuiltinESMExports();
      assert.equal(attempt(), false);
      assert.deepEqual(pauses, [7]);
      assert.throws(attempt, /ventede forgæves/);
    `);
  });

  test(`${code} ved oprettelse og fjernelse giver pause før nyt forsøg`, () => {
    const dir = fixture();
    probe(dir, `
      const pauses = [];
      Atomics.wait = (_, __, ___, ms) => pauses.push(ms);
      for (const op of ["mkdirSync", "rmdirSync"]) {
        const original = fs[op];
        let busy = true;
        fs[op] = (...args) => {
          if (!busy) return original(...args);
          busy = false;
          throw Object.assign(Error("busy"), { code: "${code}" });
        };
      }
      syncBuiltinESMExports();
      assert.throws(attempt, /^Error: install$/);
      assert.deepEqual(pauses, [7, 7]);
    `);
    assert.equal(existsSync(join(dir, ".install-lock")), false);
  });
}

test("markøren forsvinder netop som den læses", () => {
  const dir = fixture();
  ensureInstalled({ dir, run: () => fakeInstall(dir), log: quiet, lock: fixedLock });
  probe(dir, `
    const marker = join(dir, "node_modules", ".cz-eslint-ts-lock");
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => {
      if (path === marker) fs.unlinkSync(path);
      return read(path, ...args);
    };
    syncBuiltinESMExports();
    assert.equal(isInstalled(dir, { now: () => 0 }), false);
  `);
});

// Tre rigtige processer på samme tid: kun én kører installationen, de andre venter og
// finder markøren. Installationen tager 400 ms, så de overlapper med sikkerhed.
// Fast ur (regel 16): hvert barn får CHILD_CLOCK ind som `lock.now`, så en ventende
// kørsel aldrig rammer sin deadline. Barnet skriver, hvor mange gange uret blev læst.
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
  assert.equal(isInstalled(dir, fixedLock), true);
  assert.equal(existsSync(join(dir, ".install-lock")), false);
});
