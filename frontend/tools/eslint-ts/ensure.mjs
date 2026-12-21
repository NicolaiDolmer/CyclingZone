// ensure.mjs: sørger for, at frontend/tools/eslint-ts er installeret, før ESLint
// læser typescript-eslint derfra (#5271). Kaldes fra frontend/eslint.config.js, så
// CI-lint, preflight, lint-staged og editoren installerer mappen uden et ekstra trin.
//
// Mappen installeres med `npm ci`, når node_modules mangler, eller når lockfilen er
// ændret siden sidste installation (markøren gemmer lockfilens hash).
// - Lås: to lint-kørsler på samme tid (lint-staged + editor, flere CI-jobs) må ikke
//   begge køre `npm ci` i samme node_modules. Låsen tages med atomisk mkdir;
//   den, der venter, tjekker markøren igen, når låsen er fri.
// - `--include=dev`: med NODE_ENV=production eller omit=dev ville npm springe
//   pakkerne over. Markøren skrives først, når parseren og TypeScript 6 kan findes.
import { execSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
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

export function isInstalled(dir = DIR, lock = {}) {
  const path = join(dir, MARKER);
  let marker;
  try {
    retryFor(path, lock)(() => {
      marker = readFileSync(path, "utf8");
      return true;
    });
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

const token = () => `${process.pid}-${randomUUID()}`;

function retryFor(lock, { waitMs = WAIT_MS, pollMs = POLL_MS, now = Date.now } = {}) {
  return (operation) => {
    const deadline = now() + waitMs;
    for (;;) {
      try {
        if (operation()) return;
      } catch (err) {
        if (err.code !== "EPERM" && err.code !== "EBUSY") throw err;
      }
      if (now() > deadline) throw new Error(`eslint-ts: ventede forgæves på ${lock}`);
      sleep(pollMs);
    }
  };
}

function acquireLock(dir, options) {
  const lock = join(dir, LOCK);
  const owner = token();
  const retry = retryFor(lock, options);

  function removeEmptyLock() {
    retry(() => {
      try {
        rmdirSync(lock);
      } catch (err) {
        if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(err.code)) throw err;
      }
      return true;
    });
  }

  // Kun den, der fjernede netop dette token, må fjerne selve låsen.
  // Hvis npm nåede at registrere sig imens, afviser rmdir den ikke-tomme mappe.
  function release(observed) {
    const path = join(lock, observed);
    try {
      for (const child of readdirSync(path)) {
        if (!ownerIsDead(child)) return false;
        rmdirSync(join(path, child));
      }
      rmdirSync(path);
    } catch (err) {
      if (err.code === "ENOENT") return true;
      if (err.code === "ENOTEMPTY" || err.code === "EEXIST") return false;
      throw err;
    }
    removeEmptyLock();
    return true;
  }

  retry(() => {
    try {
      mkdirSync(lock);
      return true;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    // En tom mappe kan tilhøre en ældre version eller en ejer på vej ind.
    let entries;
    try {
      entries = readdirSync(lock);
    } catch (err) {
      if (err.code === "ENOENT") return false;
      throw err;
    }
    if (entries.length === 1 && ownerIsDead(entries[0])) release(entries[0]);
    return false;
  });
  try {
    retry(() => {
      mkdirSync(join(lock, owner));
      return true;
    });
  } catch (err) {
    removeEmptyLock();
    throw err;
  }
  return { owner, release: () => retry(() => release(owner)) };
}

// npm kan overleve editoren. Indlæs dette modul før npm starter, så også
// npm holder låsen. Er ejerens token allerede væk, må npm ikke starte.
const parent = new URL(import.meta.url).searchParams.get("installOwner");
if (parent) {
  const path = join(LOCK, parent, token());
  retryFor(LOCK)(() => {
    mkdirSync(path);
    return true;
  });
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
  if (isInstalled(dir, lock)) return false;
  const { owner, release } = acquireLock(dir, lock);
  try {
    if (isInstalled(dir, lock)) return false; // en anden kørsel installerede, mens vi ventede
    log("eslint-ts: installerer frontend/tools/eslint-ts (typescript-eslint med TypeScript 6, #5271) ...");
    // Én fast kommandostreng (npm er en .cmd-fil på Windows). --ignore-scripts: ingen af
    // pakkerne har brug for dem.
    const preload = new URL(import.meta.url);
    preload.searchParams.set("installOwner", owner);
    const options = [process.env.NODE_OPTIONS, `--import=${preload.href}`].filter(Boolean).join(" ");
    run(INSTALL_COMMAND, {
      cwd: dir, stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, NODE_OPTIONS: options },
    });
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
