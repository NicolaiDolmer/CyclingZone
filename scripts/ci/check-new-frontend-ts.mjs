// AGENTS regel 31 (#6616, #9574): nye frontend-filer, også prøver, config og
// værktøj, er .ts/.tsx. Vagten tjekkede før kun frontend/src og frontend/tests,
// så nye .js/.mjs i vite-plugins/, scripts/ og config-filer i roden slap
// igennem (#9546). Nu gælder den hele frontend/.
//
// Undtaget: frontend/public/, hvor filerne serveres, som de er (fx en service
// worker), og en eksisterende JS-fil, der kun flyttes eller omdøbes til et
// andet JS-navn. En .ts/.tsx, der omdøbes til JS, tæller som ny.
//
//   node scripts/ci/check-new-frontend-ts.mjs [base-ref]   (standard: origin/main)
//
// Kaldes af scripts/preflight-pr.ps1. Mangler base-ref lokalt, springes vagten
// over i stedet for at fejle på git-infrastruktur.
import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const JS_FILE = /\.(?:[cm]?js|jsx)$/;
const EXEMPT_PREFIXES = ["frontend/public/"];

const normalize = (file) => file.trim().replaceAll("\\", "/");
const isJs = (file) => JS_FILE.test(file);
const inScope = (file) => file.startsWith("frontend/") && !EXEMPT_PREFIXES.some((prefix) => file.startsWith(prefix));

// Linjer fra `git diff --name-status`: "A\tsti", "R100\tgammel\tny", "C075\tkilde\tny".
export function newFrontendJsFiles(nameStatusLines) {
  const offenders = [];
  for (const line of nameStatusLines) {
    const [status = "", ...paths] = line.split("\t").map(normalize);
    const target = paths.at(-1);
    if (!target || !inScope(target) || !isJs(target)) continue;
    const isNew = status.startsWith("A") || status.startsWith("C");
    const fromNonJs = status.startsWith("R") && !isJs(paths[0] ?? "");
    if (isNew || fromNonJs) offenders.push(target);
  }
  return offenders;
}

function changedSince(baseRef, cwd) {
  try {
    const out = execFileSync(
      "git",
      ["--no-pager", "diff", "--name-status", "--find-renames", "--diff-filter=ACR", `${baseRef}...HEAD`, "--", "frontend"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out.split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }
}

export function main({ baseRef = "origin/main", cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  const changed = changedSince(baseRef, cwd);
  if (changed === null) {
    log(`  (${baseRef} mangler lokalt - sprunget over)`);
    return 0;
  }
  const offenders = newFrontendJsFiles(changed);
  if (offenders.length === 0) {
    log(`  (ingen nye .js/.jsx/.mjs/.cjs-filer under frontend/ mod ${baseRef})`);
    return 0;
  }
  for (const file of offenders) error(`  NY JS-fil: ${file} (skal være .ts/.tsx, AGENTS regel 31)`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main({ baseRef: process.argv[2] || undefined });
}
