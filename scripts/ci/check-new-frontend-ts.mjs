// AGENTS regel 31 (#6616, #9574): nye frontend-filer, også prøver, config og
// værktøj, er .ts/.tsx. Vagten tjekkede før kun frontend/src og frontend/tests,
// så nye .js/.mjs i vite-plugins/, scripts/ og config-filer i roden slap
// igennem (#9546). Nu gælder den hele frontend/.
//
// Undtaget: frontend/public/, hvor filerne serveres, som de er (fx en service
// worker), og en eksisterende JS-fil, der kun flyttes eller omdøbes til et
// andet JS-navn. En .ts/.tsx, der omdøbes til JS, tæller som ny.
//
//   node scripts/ci/check-new-frontend-ts.mjs [base-ref] [--strict]   (standard: origin/main)
//
// Kaldes af scripts/preflight-pr.ps1 og af static-guards i CI (mod HEAD^1, så
// en PR med en ny JS-fil afvises i CI, ikke kun lokalt). Mangler base-ref lokalt,
// springes vagten over i stedet for at fejle på git-infrastruktur. Med --strict
// (CI) fejler den i stedet, så en manglende base aldrig giver et falsk grønt.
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

// `git diff --name-status -z`: felterne er NUL-adskilte og stierne står ordret.
// Uden -z sætter git stier med fx "æ" i anførselstegn og escapes, og så ville
// en ny "frontend/æble.js" slippe forbi. R/C-poster har to stier, resten én.
export function parseNameStatusZ(out) {
  const fields = out.split("\0");
  const entries = [];
  for (let i = 0; i < fields.length; ) {
    const status = fields[i++];
    if (!status) continue;
    const count = /^[RC]/.test(status) ? 2 : 1;
    entries.push([status, ...fields.slice(i, i + count)].join("\t"));
    i += count;
  }
  return entries;
}

function changedSince(baseRef, cwd) {
  try {
    const out = execFileSync(
      "git",
      ["--no-pager", "diff", "-z", "--name-status", "--find-renames", "--diff-filter=ACR", `${baseRef}...HEAD`, "--", "frontend"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return parseNameStatusZ(out);
  } catch {
    return null;
  }
}

export function main({
  baseRef = "origin/main",
  strict = false,
  cwd = process.cwd(),
  log = console.log,
  error = console.error,
} = {}) {
  const changed = changedSince(baseRef, cwd);
  if (changed === null) {
    if (strict) {
      error(`  ${baseRef} kan ikke diffes mod HEAD (--strict) - vagten kan ikke tjekke PR'en`);
      return 1;
    }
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
  const args = process.argv.slice(2);
  const baseRef = args.find((arg) => !arg.startsWith("--"));
  process.exitCode = main({ baseRef: baseRef || undefined, strict: args.includes("--strict") });
}
