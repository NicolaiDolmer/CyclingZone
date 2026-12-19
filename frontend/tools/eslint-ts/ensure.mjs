// ensure.mjs: sørger for, at frontend/tools/eslint-ts er installeret, før ESLint
// læser typescript-eslint derfra (#5271). Kaldes fra frontend/eslint.config.js, så
// CI-lint, preflight, lint-staged og editoren installerer mappen uden et ekstra trin.
//
// Mappen installeres med `npm ci`, når node_modules mangler, eller når lockfilen er
// ændret siden sidste installation (markøren gemmer lockfilens hash).
// - Lås: to lint-kørsler på samme tid (lint-staged + editor, flere CI-jobs) må ikke
//   begge køre `npm ci` i samme node_modules. Låsen er en mappe (mkdir er atomisk);
//   den, der venter, tjekker markøren igen, når låsen er fri.
// - `--include=dev`: med NODE_ENV=production eller omit=dev ville npm springe
//   pakkerne over. Markøren skrives først, når parseren og TypeScript 6 kan findes.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const MARKER = "node_modules/.cz-eslint-ts-lock";
const LOCK = ".install-lock";
export const INSTALL_COMMAND = "npm ci --include=dev --ignore-scripts --no-audit --no-fund";
const WAIT_MS = 10 * 60 * 1000; // længere end en npm ci; derefter regnes låsen for efterladt
const POLL_MS = 200;

export function lockHash(dir = DIR) {
  return createHash("sha256").update(readFileSync(join(dir, "package-lock.json"))).digest("hex");
}

export function isInstalled(dir = DIR) {
  const marker = join(dir, MARKER);
  return existsSync(marker) && readFileSync(marker, "utf8").trim() === lockHash(dir);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Tag låsen. En lås, der er ældre end WAIT_MS, er efterladt af en død proces og fjernes. */
function acquireLock(dir, { waitMs = WAIT_MS, pollMs = POLL_MS, now = Date.now } = {}) {
  const lock = join(dir, LOCK);
  const deadline = now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      return () => rmdirSync(lock);
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    let age = 0;
    try {
      age = now() - statSync(lock).mtimeMs;
    } catch {
      continue; // låsen blev frigivet imellem
    }
    if (age > waitMs) {
      try {
        rmdirSync(lock);
      } catch {
        // en anden proces nåede det først
      }
      continue;
    }
    if (now() > deadline) throw new Error(`eslint-ts: ventede forgæves på ${lock}`);
    sleep(pollMs);
  }
}

/** Kast, hvis installationen mangler parseren eller TypeScript 6 (fx omit=dev). */
export function verifyInstall(dir = DIR) {
  const req = createRequire(join(dir, "package.json"));
  req.resolve("@typescript-eslint/parser");
  const ts = JSON.parse(readFileSync(req.resolve("typescript/package.json"), "utf8"));
  if (!String(ts.version).startsWith("6.")) {
    throw new Error(`eslint-ts: forventede TypeScript 6 i ${dir}, fandt ${ts.version}`);
  }
}

export function ensureInstalled({ dir = DIR, run = execSync, log = console.error, lock = {} } = {}) {
  if (isInstalled(dir)) return false;
  const release = acquireLock(dir, lock);
  try {
    if (isInstalled(dir)) return false; // en anden kørsel installerede, mens vi ventede
    log("eslint-ts: installerer frontend/tools/eslint-ts (typescript-eslint med TypeScript 6, #5271) ...");
    // Én fast kommandostreng (npm er en .cmd-fil på Windows). --ignore-scripts: ingen af
    // pakkerne har brug for dem.
    run(INSTALL_COMMAND, { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    verifyInstall(dir);
    writeFileSync(join(dir, MARKER), `${lockHash(dir)}\n`);
    return true;
  } finally {
    release();
  }
}

/** typescript-eslint fra denne mappe, så den finder TypeScript 6 her og ikke roden (TS7). */
export function loadTypescriptEslint(dir = DIR) {
  ensureInstalled({ dir });
  return createRequire(join(dir, "package.json"))("typescript-eslint");
}
