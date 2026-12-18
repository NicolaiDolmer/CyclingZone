#!/usr/bin/env node
// Tone-guard: AI-slop i spillertekst. Refs #8944 punkt 4.
//
// Hvorfor: 30/11 naaede AI-slop ejeren to gange i S6-mailen (klicheer,
// opsaetning + afsloering, spejl-slogans, sentimentale win-back-floskler).
// Ejeren besluttede en CI-forbudsliste, der vokser ved hver afvisning.
// Listen bor i scripts/tone-slop-patterns.json (moenstre + forklaring + forslag).
//
// Scope (spillertekst):
//   1. frontend/public/locales/**/*.json + marketing/locales/**/*.json
//      (inkl. help.json) + frontend/src/data/patch-notes/released/*.json.
//      Kun vaerdier, ikke noegler.
//   2. backend/lib/emailTemplates.js,
//      frontend/src/pages/PatchNotesPage.jsx: kun string-literals,
//      kommentarer strippes.
//
// To tilstande:
//   --base-ref <ref>  PR-tilstand: KUN ny slop paa linjer, PR'en tilfoejer,
//                     fejler (se pickBlocking). Eksisterende tekst taelles
//                     og naevnes, men blokerer ikke.
//   (ingen)           Rapport-tilstand: alle fund listes, exit 0.
//   --summary         Kun antal pr. fil og pr. moenster (ingen tekst).
//
// Undtagelser (JS/JSX): en linje med `tone-check-slop:disable-line`, eller
// linjen lige efter `tone-check-slop:disable-next-line`, springes over.
// JSON kan ikke baere kommentarer: brug "allow" i tone-slop-patterns.json
// ({ "file": "...", "contains": "..." }) med en grund.
//
// Brug:
//   node scripts/tone-check-slop.mjs --base-ref origin/main
//   node scripts/tone-check-slop.mjs --summary

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const PATTERNS_FILE = "scripts/tone-slop-patterns.json";
// JSON-mapper med spillertekst: sprogfilerne og de udgivne patch notes (een fil pr. udgave).
const LOCALE_DIRS = ["frontend/public/locales", "marketing/locales", "frontend/src/data/patch-notes/released"];
const SOURCE_FILES = [
  "backend/lib/emailTemplates.js",
  "frontend/src/pages/PatchNotesPage.jsx",
];
const DISABLE_LINE = "tone-check-slop:disable-line";
const DISABLE_NEXT = "tone-check-slop:disable-next-line";

// ---------- Moenstre ----------

export function loadPatterns(raw) {
  const data = typeof raw === "string" ? JSON.parse(raw) : raw;
  const seen = new Set();
  const patterns = (data.patterns ?? []).map((p) => {
    if (!p.id || !p.regex || !p.why || !p.suggestion) {
      throw new Error(`tone-slop-patterns: moenster mangler felter: ${JSON.stringify(p)}`);
    }
    if (seen.has(p.id)) throw new Error(`tone-slop-patterns: dublet-id ${p.id}`);
    seen.add(p.id);
    return { ...p, re: new RegExp(p.regex, "giu") };
  });
  return { patterns, allow: data.allow ?? [] };
}

// ---------- Linje -> tekst der skal tjekkes ----------

// Strenge-literals paa en linje ("...", '...', `...`), med escapes.
const LITERAL_RE = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

function stripLineComment(line) {
  // Fjern // kommentar uden for strenge (URL'er i strenge bevares).
  let inQ = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === "\\") i++;
      else if (c === inQ) inQ = null;
    } else if (c === '"' || c === "'" || c === "`") inQ = c;
    else if (c === "/" && line[i + 1] === "/") return line.slice(0, i);
  }
  return line;
}

export function textsForJsLines(source) {
  // Returnerer [{ line, text }] for hver linje med string-literals.
  const out = [];
  let inBlock = false;
  let skipNext = false;
  source.split("\n").forEach((rawLine, i) => {
    let line = rawLine;
    const disabled = skipNext || rawLine.includes(DISABLE_LINE);
    skipNext = rawLine.includes(DISABLE_NEXT);
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end === -1) return;
      line = line.slice(end + 2);
      inBlock = false;
    }
    line = line.replace(/\/\*[\s\S]*?\*\//g, "");
    const open = line.indexOf("/*");
    if (open !== -1 && !/["'`][^"'`]*\/\*/.test(line)) {
      line = line.slice(0, open);
      inBlock = true;
    }
    line = stripLineComment(line);
    if (disabled) return;
    const lits = line.match(LITERAL_RE);
    if (!lits) return;
    out.push({ line: i + 1, text: lits.map((l) => l.slice(1, -1)).join(" | ") });
  });
  return out;
}

export function textsForJsonLines(source) {
  // Pretty-printet JSON: en vaerdi pr. linje. Noeglen strippes.
  const out = [];
  source.split("\n").forEach((rawLine, i) => {
    const valuePart = rawLine.replace(/^\s*"(?:[^"\\]|\\.)*"\s*:\s*/, "");
    const lits = valuePart.match(/"(?:[^"\\]|\\.)*"/g);
    if (!lits) return;
    out.push({ line: i + 1, text: lits.map((l) => l.slice(1, -1)).join(" | ") });
  });
  return out;
}

export function findSlop(texts, file, { patterns, allow }) {
  const found = [];
  const allowed = allow.filter((a) => a.file === file);
  for (const { line, text } of texts) {
    if (allowed.some((a) => text.includes(a.contains))) continue;
    for (const p of patterns) {
      // Hver forekomst er et fund, saa en ekstra forekomst i en linje, der
      // allerede havde moenstret, faar antallet til at stige.
      for (const m of text.matchAll(p.re)) {
        found.push({ file, line, id: p.id, match: m[0], why: p.why, suggestion: p.suggestion, text });
      }
    }
  }
  return found;
}

export function scanSource(source, file, cfg) {
  const texts = file.endsWith(".json") ? textsForJsonLines(source) : textsForJsLines(source);
  return findSlop(texts, file, cfg);
}

// ---------- Aendrede linjer (git diff) ----------

export function parseAddedLines(diffText) {
  // Unified diff med --unified=0 -> Map(file -> Set(linjenumre i ny version)).
  const added = new Map();
  let file = null;
  let lineNo = 0;
  for (const l of diffText.split("\n")) {
    if (l.startsWith("+++ ")) {
      const p = l.slice(4).trim();
      file = p === "/dev/null" ? null : p.replace(/^b\//, "");
      if (file && !added.has(file)) added.set(file, new Set());
      continue;
    }
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      lineNo = Number(h[1]);
      continue;
    }
    if (!file) continue;
    if (l.startsWith("+")) added.get(file).add(lineNo++);
    else if (l.startsWith(" ")) lineNo++;
  }
  return added;
}

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function resolveBase(baseRef) {
  // Merge-base giver tre-punkts-semantik (kun PR'ens egne aendringer).
  // Shallow clone uden merge-base: brug ref'en direkte.
  try {
    return git(["merge-base", baseRef, "HEAD"]).trim();
  } catch {
    return baseRef;
  }
}

const PATHSPECS = [...LOCALE_DIRS, ...SOURCE_FILES];

export function isTarget(path) {
  if (SOURCE_FILES.includes(path)) return true;
  return path.endsWith(".json") && LOCALE_DIRS.some((d) => path.startsWith(`${d}/`));
}

function gitAddedLines(base) {
  const diff = git([
    "diff", "--unified=0", "--no-color", "--no-ext-diff", "-M",
    "--src-prefix=a/", "--dst-prefix=b/", base, "HEAD", "--", ...PATHSPECS,
  ]);
  return parseAddedLines(diff);
}

// Aendrede spillertekst-filer paa hver side af sammenligningen. En omdoebt
// fil taeller under sin GAMLE sti paa base og sin NYE sti nu, ogsaa ved en ren
// omdoebning uden hunks, saa dens eksisterende fund hverken ser nye ud eller
// kan opveje ny slop andre steder. Slettede filer taeller kun paa base.
export function parseChangedPaths(nameStatus) {
  const basePaths = [];
  const currentPaths = [];
  for (const line of nameStatus.split("\n")) {
    const parts = line.split("\t");
    const status = parts[0]?.[0];
    if (!status) continue;
    if (status === "R" || status === "C") {
      if (status === "R") basePaths.push(parts[1]);
      currentPaths.push(parts[2]);
    } else if (status === "A") {
      currentPaths.push(parts[1]);
    } else if (status === "D") {
      basePaths.push(parts[1]);
    } else {
      basePaths.push(parts[1]);
      currentPaths.push(parts[1]);
    }
  }
  return { basePaths: basePaths.filter(isTarget), currentPaths: currentPaths.filter(isTarget) };
}

function gitChangedPaths(base) {
  return parseChangedPaths(git(["diff", "--name-status", "-M", base, "HEAD", "--", ...PATHSPECS]));
}

function gitShow(base, file) {
  try {
    return git(["show", `${base}:${file}`]);
  } catch {
    return null; // filen fandtes ikke paa base
  }
}

// Et fund blokerer, naar moenstret optraeder flere gange i de aendrede filer
// end paa base OG fundet staar paa en linje PR'en tilfoejer. Saa blokerer
// hverken en redigering af en linje med gammel slop eller en omdoebt/flyttet
// fil. Taelles pr. moenster (ikke pr. fil), saa tekst flyttet mellem filer
// ikke ser ny ud.
export function pickBlocking(current, baseFindings, addedLines) {
  const key = (f) => f.id;
  const baseCount = new Map();
  for (const f of baseFindings) baseCount.set(key(f), (baseCount.get(key(f)) ?? 0) + 1);
  const groups = new Map();
  for (const f of current) {
    if (!groups.has(key(f))) groups.set(key(f), []);
    groups.get(key(f)).push(f);
  }
  const blocking = [];
  for (const [k, list] of groups) {
    if (list.length <= (baseCount.get(k) ?? 0)) continue;
    const onAdded = list.filter((f) => addedLines.get(f.file)?.has(f.line));
    blocking.push(...(onAdded.length ? onAdded : list));
  }
  return blocking;
}

// ---------- Koersel ----------

function walkJson(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walkJson(p, out);
    else if (f.endsWith(".json")) out.push(p);
  }
  return out;
}

function targetFiles() {
  const files = [];
  for (const dir of LOCALE_DIRS) {
    const abs = join(ROOT, dir);
    if (existsSync(abs)) {
      for (const f of walkJson(abs)) files.push(relative(ROOT, f).replaceAll("\\", "/"));
    }
  }
  for (const f of SOURCE_FILES) if (existsSync(join(ROOT, f))) files.push(f);
  return files;
}

function fmt(f) {
  return (
    `  ${f.file}:${f.line}  [${f.id}] "${f.match}"\n` +
    `      Hvorfor: ${f.why}\n` +
    `      I stedet: ${f.suggestion}`
  );
}

function main(argv) {
  const baseIdx = argv.indexOf("--base-ref");
  const baseRef = baseIdx !== -1 ? argv[baseIdx + 1] : null;
  const summary = argv.includes("--summary");
  const cfg = loadPatterns(readFileSync(join(ROOT, PATTERNS_FILE), "utf8"));
  const files = targetFiles();

  const all = [];
  for (const f of files) all.push(...scanSource(readFileSync(join(ROOT, f), "utf8"), f, cfg));

  if (summary) {
    const byFile = new Map();
    const byId = new Map();
    for (const f of all) {
      byFile.set(f.file, (byFile.get(f.file) ?? 0) + 1);
      byId.set(f.id, (byId.get(f.id) ?? 0) + 1);
    }
    console.log(`tone-check-slop: ${all.length} fund i eksisterende spillertekst (${files.length} filer scannet)\n`);
    console.log("Pr. fil:");
    for (const [k, v] of [...byFile].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(4)}  ${k}`);
    console.log("\nPr. moenster:");
    for (const [k, v] of [...byId].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(4)}  ${k}`);
    return 0;
  }

  if (!baseRef) {
    for (const f of all) console.log(fmt(f));
    console.log(`\ntone-check-slop: ${all.length} fund (rapport-tilstand, blokerer ikke).`);
    return 0;
  }

  const base = resolveBase(baseRef);
  const added = gitAddedLines(base);
  const { basePaths, currentPaths } = gitChangedPaths(base);
  const baseFindings = [];
  for (const f of basePaths) {
    const src = gitShow(base, f);
    if (src !== null) baseFindings.push(...scanSource(src, f, cfg));
  }
  const changed = new Set(currentPaths);
  const blocking = pickBlocking(all.filter((f) => changed.has(f.file)), baseFindings, added);
  const existing = all.length - blocking.length;

  if (blocking.length) {
    console.error(`tone-check-slop: ${blocking.length} AI-slop-fund i tekst, som denne PR tilfoejer:\n`);
    for (const f of blocking) {
      console.error(fmt(f));
      if (process.env.GITHUB_ACTIONS) {
        console.log(`::error file=${f.file},line=${f.line}::AI-slop [${f.id}] "${f.match}". ${f.why} I stedet: ${f.suggestion}`);
      }
    }
    console.error(
      `\nForbudslisten: ${PATTERNS_FILE}. Undtagelse i JS: // ${DISABLE_LINE} (med grund).` +
        `\nEjerens godkendte formuleringer: docs/voice/OWNER_VOICE.md.`,
    );
    if (existing) console.error(`(${existing} eksisterende fund uden for PR'ens linjer blokerer ikke.)`);
    return 1;
  }

  console.log(
    `tone-check-slop: OK, ingen ny AI-slop i spillertekst. ` +
      `(${existing} eksisterende fund blokerer ikke; se dem med --summary.)`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
