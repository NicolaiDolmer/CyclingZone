// Patch notes-lageret: én JSON-fil pr. udgave i released/<version>.json.
//
// Før lå alle udgaver i ét 2,3 MB-modul (../patchNotes.js), som 128 af 810 commits på 30
// dage rørte; konflikter og dubletter gav 13 learnings. Nu får hver udgave sin egen fil:
// merge-toget tilføjer nye filer (scripts/patch-notes-number.mjs), og en rettelse af en
// gammel note rører kun dens egen fil.
//
// Kun Node bruger modulet (scripts, Vite-plugins, tests). Browseren henter de byggede
// JSON-filer (vite-plugins/patch-notes-json.js og patch-notes-v2.ts), aldrig dette lager.
//
// Rækkefølgen er versionsnummeret, nyeste først. Den gamle liste var præcis den rækkefølge
// (strengt faldende, tjekket ved flytningen), så spillerne ser samme liste.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
/** Repo-roden, set fra frontend/src/data/patch-notes/. */
export const REPO_ROOT = resolve(HERE, "..", "..", "..", "..");
/** Sti fra repo-roden (skråstreger, også på Windows). */
export const RELEASED_DIR = "frontend/src/data/patch-notes/released";
/** Den tidligere enkeltfil; nu et lille modul, der eksporterer PATCHES fra lageret. */
export const LEGACY_FILE = "frontend/src/data/patchNotes.js";
/**
 * Det eneste indhold, LEGACY_FILE må have: et modul, der eksporterer PATCHES fra lageret.
 * Vite-plugins og tests importerer det; check-patch-notes-history.mjs kræver præcis denne tekst.
 */
export const LEGACY_SHIM_SOURCE = `// Patch notes bor i patch-notes/released/<version>.json, én fil pr. udgave (store.mjs).
// Skriv aldrig noter her: en PR lægger et fragment i patch-notes/pending/, og merge-toget
// giver det nummer og dato (patch-notes/README.md). Kun Node importerer dette modul.
import { readReleased } from "./patch-notes/store.mjs";

export const PATCHES = readReleased();
`;
export const RELEASED_FILE_RE = /^frontend\/src\/data\/patch-notes\/released\/[^/]+\.json$/;
// Samme format som CI's versionstjek (check-patch-notes-version.js): 2 eller 3 dele. Et
// fjerde led (7.638.0.1) ville sortere og vises, men CI ville ikke se det (#8346).
export const VERSION_RE = /^\d+(?:\.\d+){1,2}$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEADER = "export const PATCHES = [";

export function isReleasedPath(file) {
  return RELEASED_FILE_RE.test(String(file ?? "").replace(/\\/g, "/"));
}

export function compareVersion(a, b) {
  const left = String(a).split(".").map(Number);
  const right = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

export function releasedFileName(version) {
  if (!VERSION_RE.test(String(version))) throw new Error(`invalid patch notes version: ${String(version).slice(0, 40)}`);
  return `${version}.json`;
}

export function releasedPath(version) {
  return `${RELEASED_DIR}/${releasedFileName(version)}`;
}

/** Filens indhold: 2 mellemrums indryk og linjeskift til sidst (samme form som før). */
export function serializeEntry(entry) {
  return `${JSON.stringify(entry, null, 2)}\n`;
}

/** Parse og kontrollér én fil. name er filnavnet (fx "7.638.json"). */
export function parseEntry(name, text) {
  let entry;
  try {
    entry = JSON.parse(text);
  } catch (err) {
    throw new Error(`${name}: invalid JSON (${err?.message ?? err})`);
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${name}: must be one JSON object`);
  if (typeof entry.version !== "string" || !VERSION_RE.test(entry.version)) throw new Error(`${name}: needs a valid "version"`);
  if (typeof entry.date !== "string" || !DATE_RE.test(entry.date)) throw new Error(`${name}: needs a "date" as YYYY-MM-DD`);
  if (name !== releasedFileName(entry.version)) throw new Error(`${name}: file name must be ${releasedFileName(entry.version)}`);
  return entry;
}

/** Sortér nyeste først og afvis dubletter. */
export function sortEntries(entries) {
  const sorted = [...entries].sort((a, b) => compareVersion(b.version, a.version));
  for (let i = 1; i < sorted.length; i += 1) {
    if (compareVersion(sorted[i - 1].version, sorted[i].version) === 0) throw new Error(`duplicate version ${sorted[i].version}`);
  }
  return sorted;
}

/** Alle udgivne patch notes fra arbejdstræet, nyeste først. */
export function readReleased(root = REPO_ROOT) {
  const dir = join(root, ...RELEASED_DIR.split("/"));
  const names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  return sortEntries(names.map((name) => parseEntry(name, readFileSync(join(dir, name), "utf8"))));
}

/** Skriv én udgave (ny eller rettet). */
export function writeEntry(entry, root = REPO_ROOT) {
  const file = join(root, ...releasedPath(entry.version).split("/"));
  writeFileSync(file, serializeEntry(entry), "utf8");
  return file;
}

/**
 * Hele listen i det gamle tekstformat (`export const PATCHES = [` + én post pr. udgave).
 * Til scripts, der søger i teksten med regex (fx `"version": "7.1"`, refs); formatet er
 * det kanoniske, som filen havde for de fleste poster.
 */
export function renderPatchesSource(entries) {
  const body = entries.map((entry) => JSON.stringify(entry, null, 2)).join(",\n");
  return `${HEADER}\n${body}${body ? "\n" : ""}];\n`;
}

/** renderPatchesSource(readReleased(root)): erstatning for readFileSync(patchNotes.js). */
export function readPatchesSource(root = REPO_ROOT) {
  return renderPatchesSource(readReleased(root));
}

/** Den gamle enkeltfil som data (`export const PATCHES = [...]`, ren JSON efter headeren). */
export function parseLegacySource(source) {
  const text = String(source);
  if (!text.startsWith(HEADER)) throw new Error(`${LEGACY_FILE} does not start with "${HEADER}"`);
  return JSON.parse(text.slice(HEADER.length - 1).trim().replace(/;\s*$/, ""));
}

/**
 * Udgaverne, som de var ved en git-ref. Har ref'en released/, læses den (ét git-kald med
 * cat-file --batch); ellers den gamle enkeltfil (refs fra før flytningen). git(args, input)
 * returnerer stdout som tekst; input sendes på stdin. Returnerer [] når ref'en har ingen af delene.
 */
export function readEntriesAtRef(git, ref) {
  let listing = "";
  try {
    listing = String(git(["ls-tree", "--name-only", `${ref}:${RELEASED_DIR}`]));
  } catch {
    listing = "";
  }
  const names = listing.split(/\r?\n/).map((line) => line.trim()).filter((name) => name.endsWith(".json"));
  if (names.length) {
    const out = String(git(["cat-file", "--batch"], names.map((name) => `${ref}:${RELEASED_DIR}/${name}`).join("\n") + "\n"));
    return sortEntries(splitBatch(out, names));
  }
  let legacy = "";
  try {
    legacy = String(git(["show", `${ref}:${LEGACY_FILE}`]));
  } catch {
    return [];
  }
  return legacy.startsWith(HEADER) ? parseLegacySource(legacy) : [];
}

function splitBatch(out, names) {
  const entries = [];
  let pos = 0;
  const buf = Buffer.from(out, "utf8");
  for (const name of names) {
    const nl = buf.indexOf(0x0a, pos);
    const header = buf.subarray(pos, nl).toString("utf8");
    const match = /^[0-9a-f]+ blob (\d+)$/.exec(header);
    if (!match) throw new Error(`git cat-file: unexpected reply for ${name}: ${header.slice(0, 80)}`);
    const size = Number(match[1]);
    const body = buf.subarray(nl + 1, nl + 1 + size).toString("utf8");
    entries.push(parseEntry(name, body));
    pos = nl + 1 + size + 1;
  }
  return entries;
}
