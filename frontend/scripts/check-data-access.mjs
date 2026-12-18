#!/usr/bin/env node
// frontend/scripts/check-data-access.mjs
// ============================================================
// Datalags-guard, #6494 trin 1.
//
// REGEL: UI (pages/, components/, hooks/) henter aldrig selv. Nye læsninger og skrivninger
// går gennem typede hooks i frontend/src/data/ (TanStack Query, se docs/FRONTEND_DATA_RULES.md),
// ikke et direkte `supabase.from(`, `supabase.rpc(` eller `apiFetch(` i en komponent.
//
// Samme ratchet-form som check-fetch-wiring.mjs: de eksisterende kaldsteder står i baseline'en
// og flyttes side for side (trin 2). Guarden fejler kun, hvis en fil får FLERE direkte kald end
// sin baseline, eller en ny fil dukker op med sådanne kald. Falder et tal, siger den det, så
// baseline'en kan strammes i samme PR som flytningen.
//
// Kørsel: `npm test` i frontend/ kører check-data-access.test.mjs, der fejler på samme
// betingelse, så guarden gælder i CI uden et nyt job.
//
// Brug:
//   node scripts/check-data-access.mjs                  # tjek
//   node scripts/check-data-access.mjs --update-baseline # skriv baseline (kun ved stramning)
//
// Refs #6494.

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
export const BASELINE_PATH = join(FRONTEND_ROOT, "scripts", "data-access-baseline.json");
const UI_DIRS = ["pages", "components", "hooks"].map((dir) => join(FRONTEND_ROOT, "src", dir));

// `supabase.from(` / `supabase .rpc(` også over linjeskift (kædede kald), samt de lokale
// aliasser repoet bruger for klienten (`db`, `sb`). `apiFetch(` uden et ord-tegn eller punktum
// foran, så `myApiFetch(` og `x.apiFetch(` ikke tæller.
const PATTERNS = [
  /\b(?:supabase|db|sb)\s*\.\s*(?:from|rpc)\s*\(/g,
  /(?<![\w.$])apiFetch\s*\(/g,
];

export function countDirectAccess(source) {
  // Kommentarer tæller ikke: en forklaring af reglen må gerne nævne kaldet.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  let count = 0;
  for (const pattern of PATTERNS) count += (code.match(pattern) ?? []).length;
  return count;
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(jsx?|tsx?)$/.test(entry) && !/\.(test|spec|stories)\.[jt]sx?$/.test(entry)) out.push(full);
  }
  return out;
}

export function scanUi() {
  const findings = {};
  for (const dir of UI_DIRS) {
    for (const file of walk(dir)) {
      const count = countDirectAccess(readFileSync(file, "utf8"));
      if (count > 0) findings[relative(FRONTEND_ROOT, file).replace(/\\/g, "/")] = count;
    }
  }
  return findings;
}

export function compareAgainstBaseline(findings, baselineFiles) {
  const violations = [];
  const shrunk = [];
  for (const [file, count] of Object.entries(findings)) {
    const allowed = baselineFiles[file] ?? 0;
    if (count > allowed) {
      violations.push(allowed === 0
        ? `${file}: ${count} direkte kald i en fil uden baseline. Hent via en hook i src/data/ (docs/FRONTEND_DATA_RULES.md).`
        : `${file}: ${count} direkte kald (baseline tillader ${allowed}). Det nye kald skal gå via src/data/.`);
    }
  }
  for (const [file, allowed] of Object.entries(baselineFiles)) {
    const current = findings[file] ?? 0;
    if (current < allowed) shrunk.push(`${file}: ${current}/${allowed}`);
  }
  return { violations, shrunk };
}

export function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return {};
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8")).files ?? {};
}

function buildBaseline(findings) {
  const files = {};
  for (const file of Object.keys(findings).sort()) files[file] = findings[file];
  return {
    $comment:
      "Direkte datakald i UI (supabase.from/rpc, apiFetch) pr. fil. Ratchet: må kun skrumpe. Genereret af frontend/scripts/check-data-access.mjs --update-baseline. Nye kald går via frontend/src/data/. Refs #6494.",
    files,
  };
}

function main() {
  const findings = scanUi();
  if (process.argv.includes("--update-baseline")) {
    const { violations } = compareAgainstBaseline(findings, readBaseline());
    if (violations.length && existsSync(BASELINE_PATH)) {
      console.error("❌ Baseline skrives ikke, mens der er nye direkte kald:\n  " + violations.join("\n  "));
      process.exit(1);
    }
    writeFileSync(BASELINE_PATH, JSON.stringify(buildBaseline(findings), null, 2) + "\n");
    const total = Object.values(findings).reduce((sum, n) => sum + n, 0);
    console.log(`✅ Baseline skrevet (${Object.keys(findings).length} filer, ${total} direkte kald).`);
    return;
  }
  const { violations, shrunk } = compareAgainstBaseline(findings, readBaseline());
  if (shrunk.length) console.log(`ℹ️  ${shrunk.length} fil(er) har færre direkte kald end baseline; stram den med --update-baseline:\n  ${shrunk.join("\n  ")}`);
  if (violations.length) {
    console.error(`❌ ${violations.length} fil(er) henter direkte i UI:\n  ${violations.join("\n  ")}`);
    process.exit(1);
  }
  console.log("✅ Ingen nye direkte datakald i UI.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
