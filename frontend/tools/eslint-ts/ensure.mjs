// ensure.mjs: sørger for, at frontend/tools/eslint-ts er installeret, før ESLint
// læser typescript-eslint derfra (#5271). Kaldes fra frontend/eslint.config.js, så
// CI-lint, preflight, lint-staged og editoren installerer mappen uden et ekstra trin.
//
// Mappen installeres med `npm ci`, når node_modules mangler, eller når lockfilen er
// ændret siden sidste installation (markøren gemmer lockfilens hash).
// - Lås: to lint-kørsler på samme tid (lint-staged + editor, flere CI-jobs) må ikke
//   begge køre `npm ci` i samme node_modules. Låsen udgives med atomisk rename;
//   den, der venter, tjekker markøren igen, når låsen er fri.
// - `--include=dev`: med NODE_ENV=production eller omit=dev ville npm springe
//   pakkerne over. Markøren skrives først, når parseren og TypeScript 6 kan findes.
import { execSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const MARKER = "node_modules/.cz-eslint-ts-lock";
const LOCK = ".install-lock";
export const INSTALL_COMMAND = "npm ci --include=dev --ignore-scripts --no-audit --no-fund";
const WAIT_MS = 10 * 60 * 1000;
const POLL_MS = 200;

export function lockHash(dir = DIR) {
  return createHash("sha256").update(readFileSync(join(dir, "package-lock.json"))).digest("hex");
}

export function isInstalled(dir = DIR) {
  let marker;
  try {
    marker = readFileSync(join(dir, MARKER), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
  return marker.trim() === lockHash(dir);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ownerIsDead(owner) {
  const match = /^([1-9]\d*)-[a-f0-9-]+$/.exec(owner);
  if (!match) return false;
  try {
    process.kill(Number(match[1]), 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH"; // fx EPERM beviser ikke, at processen er død
  }
}

// Fjern kun den observerede ejers undermappe. Hvis en anden venter kom
// først, rammer vi aldrig dens nye token. rmdir kan kun fjerne en tom mappe.
function removeLock(lock, owner) {
  if (owner) {
    try {
      rmdirSync(join(lock, owner));
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  try {
    rmdirSync(lock);
  } catch (err) {
    // Allerede væk eller erstattet af en ny, ikke-tom lås.
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(err.code)) throw err;
  }
  return true;
}

const busy = (err) => ["EPERM", "EBUSY"].includes(err.code);
const occupied = (err) => busy(err) || ["EEXIST", "ENOTEMPTY"].includes(err.code);

function acquireLock(dir, { waitMs = WAIT_MS, pollMs = POLL_MS, now = Date.now } = {}) {
  const lock = join(dir, LOCK);
  const owner = `${process.pid}-${randomUUID()}`;
  const candidate = `${lock}-${owner}`;

  function retry(operation) {
    const deadline = now() + waitMs;
    for (;;) {
      try {
        if (operation()) return;
      } catch (err) {
        if (!busy(err) && err.code !== "ENOENT") throw err;
      }
      if (now() > deadline) throw new Error(`eslint-ts: ventede forgæves på ${lock}`);
      sleep(pollMs);
    }
  }

  // Udgiv kun en ikke-tom mappe. rename kan ikke erstatte en anden
  // ikke-tom mappe, heller ikke mellem to venteres oprydningsforsøg.
  try {
    retry(() => {
      mkdirSync(join(candidate, owner), { recursive: true });
      try {
        renameSync(candidate, lock);
        return true;
      } catch (err) {
        if (!occupied(err)) throw err;
      }
      const entries = readdirSync(lock);
      if (!entries.length || (entries.length === 1 && ownerIsDead(entries[0]))) {
        removeLock(lock, entries[0]);
      }
      return false;
    });
  } catch (err) {
    retry(() => removeLock(candidate, owner));
    throw err;
  }
  return () => retry(() => removeLock(lock, owner));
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
