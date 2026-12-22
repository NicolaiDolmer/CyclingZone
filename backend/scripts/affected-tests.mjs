// Finder de backend-testfiler, en aendring kan ramme (#9303). GitHub koerer altid
// hele pakken, foer en PR merges; lokalt er de beroerte filer nok.
//
// En testfil er beroert, naar den selv, eller noget den bygger paa, er aendret.
// Kanterne i grafen er bevidst brede, saa vi hellere vaelger for mange end for faa:
//   1. alle relative stier i en streng ("./x.js"), dvs. import, import(), new URL, readFile
//   2. et rent filnavn i en streng, naar filen importerer med en beregnet sti, fx lib("x.js"),
//      eller starter andre scripts som underproces (path.join(DIR, "x.js"))
//   3. et aendret filnavn, der naevnes i en fil (fx en migration sat sammen af `${navn}`)
//   4. vagter, der selv gennemsoeger mapper (readdir), ogsaa gennem hjaelpere i flere led,
//      vaelges altid: enhver ny eller aendret fil kan ramme dem, uden at en sti naevner den
// Grafen laeser backend/, scripts/ og frontend/src, for kaeder gaar ud af backend og ind igen.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const RELATIVE_STRING_RE = /["'`](\.{1,2}\/[^"'`\s$]+)["'`]/g;
const BARE_FILE_RE = /["'`]([\w.-]+\.(?:js|mjs|cjs|ts|mts|jsx|tsx))["'`]/g;
// import(sti) eller import(`${base}/x`), dvs. ikke import("./x.js").
const COMPUTED_IMPORT_RE = /\bimport\(\s*(?!["'\s)])(?!`[^`$]*`)/;
const STARTS_PROCESS_RE = /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\(|\bnew Worker\(/;
const SCANS_DIRECTORIES_RE = /\breaddir(?:Sync)?\b/;
const TEST_RE = /\.test\.(?:js|ts|mjs)$/;
const SOURCE_RE = /\.(?:js|mjs|cjs|ts|mts|jsx|tsx)$/;
const SOURCE_ROOTS = ["backend", "scripts", "frontend/src"];
// Frontend importerer ofte uden endelse ("../lib/supabase").
const IMPLIED_ENDINGS = ["", ".js", ".ts", ".jsx", ".tsx", "/index.js", "/index.ts"];
const SKIPPED_DIRS = new Set(["node_modules", ".git"]);

// Aendres en af disse, kan alle tests vaere ramt.
const RUN_ALL_RE =
  /^(?:backend\/(?:package(?:-lock)?\.json|test-setup\.js|tsconfig[^/]*\.json|scripts\/(?:run-tests|run-tests-args|affected-tests)\.m?js)|package(?:-lock)?\.json)$/;

export function needsFullRun(changedFiles) {
  return changedFiles.some((file) => RUN_ALL_RE.test(file));
}

// Tests, der gennemsoeger mapper, selv eller gennem hjaelpere i flere led.
function directoryGuards(sources, dependents) {
  const seen = new Set();
  const queue = [...sources].filter(([, text]) => SCANS_DIRECTORIES_RE.test(text)).map(([file]) => file);
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...(dependents.get(file) ?? []));
  }
  return [...seen].filter((file) => TEST_RE.test(file));
}

// Pure: `sources` er Map<repo-relativ posix-sti, indhold>. Returnerer Set af beroerte stier.
export function affectedSources(changedFiles, sources) {
  const changed = new Set(changedFiles);
  const names = [...new Set(changedFiles.map((file) => path.posix.basename(file)))];
  const dependents = new Map();
  const queue = [];
  const affected = new Set();
  const mark = (file) => {
    if (affected.has(file)) return;
    affected.add(file);
    queue.push(file);
  };

  const addEdge = (target, file) => {
    if (target === file) return;
    if (!dependents.has(target)) dependents.set(target, new Set());
    dependents.get(target).add(file);
  };
  const byBasename = new Map();
  for (const file of [...sources.keys(), ...changed]) {
    const name = path.posix.basename(file);
    if (!byBasename.has(name)) byBasename.set(name, new Set());
    byBasename.get(name).add(file);
  }

  for (const [file, text] of sources) {
    for (const [, specifier] of text.matchAll(RELATIVE_STRING_RE)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
      for (const ending of IMPLIED_ENDINGS) {
        if (!ending || sources.has(target + ending) || changed.has(target + ending)) addEdge(target + ending, file);
      }
    }
    if (COMPUTED_IMPORT_RE.test(text) || STARTS_PROCESS_RE.test(text)) {
      for (const [, name] of text.matchAll(BARE_FILE_RE)) {
        for (const target of byBasename.get(name) ?? []) addEdge(target, file);
      }
    }
    if (changed.has(file) || names.some((name) => text.includes(name))) mark(file);
  }
  if (changed.size) for (const guard of directoryGuards(sources, dependents)) mark(guard);
  for (const file of changed) mark(file);
  while (queue.length) for (const file of dependents.get(queue.pop()) ?? []) mark(file);
  return affected;
}

function readSources(dir, repoRoot, out = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) readSources(absolute, repoRoot, out);
    } else if (entry.isFile() && SOURCE_RE.test(entry.name)) {
      out.set(path.relative(repoRoot, absolute).split(path.sep).join("/"), readFileSync(absolute, "utf8"));
    }
  }
  return out;
}

function changedFilesFromGit(repoRoot) {
  const git = (...args) =>
    execFileSync("git", ["--no-pager", "-c", "core.quotePath=false", ...args], { cwd: repoRoot, encoding: "utf8" });
  // --no-renames: en omdoebt fil taeller baade med sit gamle og sit nye navn.
  const outputs = [
    git("diff", "--name-only", "--no-renames", "origin/main...HEAD"),
    git("diff", "--name-only", "--no-renames", "HEAD"),
    git("ls-files", "--others", "--exclude-standard"),
  ];
  return [...new Set(outputs.join("\n").split(/\r?\n/).filter(Boolean))].sort();
}

// Returnerer { files, reason }. `files: null` betyder "koer alle".
export function selectAffectedTests(testFilesAbsolute, { repoRoot, changedFiles } = {}) {
  let changed = changedFiles;
  if (!changed) {
    try {
      changed = changedFilesFromGit(repoRoot);
    } catch (error) {
      return { files: null, reason: `git kunne ikke vise aendringerne (${error.message.split("\n")[0]})` };
    }
  }
  if (needsFullRun(changed)) return { files: null, reason: "en faelles testfil eller pakkefil er aendret" };
  if (!changed.length) return { files: [], reason: "INGEN aendringer mod origin/main, saa INGEN backend-proever koeres" };
  const sources = new Map();
  for (const root of SOURCE_ROOTS) {
    const absolute = path.join(repoRoot, root);
    if (existsSync(absolute)) readSources(absolute, repoRoot, sources);
  }
  const affected = affectedSources(changed, sources);
  const files = testFilesAbsolute.filter((file) => affected.has(path.relative(repoRoot, file).split(path.sep).join("/")));
  return { files, reason: `${changed.length} aendrede filer` };
}
