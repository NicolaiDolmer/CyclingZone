// ensure.mjs: sørger for, at frontend/tools/eslint-ts er installeret, før ESLint
// læser typescript-eslint derfra (#5271). Kaldes fra frontend/eslint.config.js, så
// CI-lint, preflight, lint-staged og editoren installerer mappen uden et ekstra trin.
//
// Mappen installeres med `npm ci`, når node_modules mangler, eller når lockfilen er
// ændret siden sidste installation (markøren gemmer lockfilens hash).
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const MARKER = "node_modules/.cz-eslint-ts-lock";

export function lockHash(dir = DIR) {
  return createHash("sha256").update(readFileSync(join(dir, "package-lock.json"))).digest("hex");
}

export function isInstalled(dir = DIR) {
  const marker = join(dir, MARKER);
  return existsSync(marker) && readFileSync(marker, "utf8").trim() === lockHash(dir);
}

export function ensureInstalled({ dir = DIR, run = execSync, log = console.error } = {}) {
  if (isInstalled(dir)) return false;
  log("eslint-ts: installerer frontend/tools/eslint-ts (typescript-eslint med TypeScript 6, #5271) ...");
  // Én fast kommandostreng (npm er en .cmd-fil på Windows). --ignore-scripts: ingen af
  // pakkerne har brug for dem.
  run("npm ci --ignore-scripts --no-audit --no-fund", { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  writeFileSync(join(dir, MARKER), `${lockHash(dir)}\n`);
  return true;
}

/** typescript-eslint fra denne mappe, så den finder TypeScript 6 her og ikke roden (TS7). */
export function loadTypescriptEslint(dir = DIR) {
  ensureInstalled({ dir });
  return createRequire(join(dir, "package.json"))("typescript-eslint");
}
