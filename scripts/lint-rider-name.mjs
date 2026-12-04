#!/usr/bin/env node
// scripts/lint-rider-name.mjs
// ============================================================
// Vagt for rytternavne (#9065, ejerkrav 3/12, gentaget fra #8324/#8587/#9029).
//
// REGEL: et rytternavn vises KUN via komponenten `RiderNameCell`
// (frontend/src/components/rider/RiderNameCell.jsx). Den giver altid et
// rigtigt link, hover-kortet, højreklik/langt tryk, trøje + talentmærke og
// flag; intet bygges fra bunden igen.
//
// Tre mønstre tælles pr. fil uden for komponentens egne filer:
//   riderlink — `<RiderLink` brugt direkte (skal gå gennem RiderNameCell)
//   hovercard — `RiderHoverCard` importeret eller renderet direkte
//   link      — eget JSX-link til en rytterprofil (`to=`/`href=` "/riders/...")
//
// Rækkeklik via `navigate(\`/riders/...\`)` er ikke en navnevisning og tælles ikke.
//
// FORWARD-GUARD med ratchet: kendte steder ligger i
// scripts/rider-name-baseline.json (pr. fil og mønster; må kun skrumpe).
// Vagten fejler, når en fil får flere end baseline, når en ny fil dukker op,
// og når baseline er større end koden (fremskridt skal låses med --update-baseline). Migreringsbølgerne skrumper baseline med --update-baseline.
//
// Brug:
//   node scripts/lint-rider-name.mjs                    # check (CI)
//   node scripts/lint-rider-name.mjs --update-baseline  # regenerér baseline
//
// Refs #9065, #8324.

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SRC = join(ROOT, "frontend", "src");
const BASELINE_PATH = join(ROOT, "scripts", "rider-name-baseline.json");

// Komponentens egne filer: her må mønstrene stå.
export const ALLOWED_FILES = new Set([
  "frontend/src/components/RiderLink.jsx",
  "frontend/src/components/rider/RiderNameCell.jsx",
  "frontend/src/components/rider/RiderNameIcon.tsx",
  "frontend/src/components/rider/RiderContextMenu.tsx",
  "frontend/src/components/ui/RiderHoverCard.tsx",
]);

export const PATTERNS = {
  riderlink: /<RiderLink\b/g,
  hovercard: /\bimport\s+RiderHoverCard\b|<RiderHoverCard\b/g,
  // Også bag en betingelse, to={id ? `/riders/${id}` : "#"} (Opus-review #9105),
  // og når udtrykket er brudt over flere linjer, to={\n  `/riders/${id}`\n} (Codex-review #9105).
  link: /\b(?:to|href)=\s*(?:\{[^}]*?)?["'`]\/riders\//g,
};

export function countPatterns(source) {
  const out = {};
  for (const [key, re] of Object.entries(PATTERNS)) {
    const n = (source.match(re) || []).length;
    if (n > 0) out[key] = n;
  }
  return out;
}

export function isScannedFile(relPath) {
  if (!/\.(jsx|tsx)$/.test(relPath)) return false;
  if (/(^|\/)__tests__\//.test(relPath) || /\.test\.(jsx|tsx)$/.test(relPath)) return false;
  return !ALLOWED_FILES.has(relPath);
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

export function scan(srcDir = SRC, root = ROOT) {
  const result = {};
  for (const full of walk(srcDir)) {
    const rel = relative(root, full).split("\\").join("/");
    if (!isScannedFile(rel)) continue;
    const counts = countPatterns(readFileSync(full, "utf8"));
    if (Object.keys(counts).length > 0) result[rel] = counts;
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

// Nye overtrædelser: flere i en fil end baseline, eller en fil uden baseline.
export function compare(baseline, current) {
  const violations = [];
  const shrunk = [];
  for (const [file, counts] of Object.entries(current)) {
    for (const [key, n] of Object.entries(counts)) {
      const allowed = baseline[file]?.[key] ?? 0;
      if (n > allowed) violations.push({ file, key, n, allowed });
    }
  }
  for (const [file, counts] of Object.entries(baseline)) {
    for (const [key, allowed] of Object.entries(counts)) {
      const n = current[file]?.[key] ?? 0;
      if (n < allowed) shrunk.push({ file, key, n, allowed });
    }
  }
  return { violations, shrunk };
}

const LABEL = {
  riderlink: "<RiderLink> brugt direkte",
  hovercard: "RiderHoverCard brugt direkte",
  link: "eget link til /riders/",
};

function main() {
  const current = scan();
  if (process.argv.includes("--update-baseline")) {
    writeFileSync(BASELINE_PATH, JSON.stringify(current, null, 2) + "\n");
    const total = Object.values(current).reduce((s, c) => s + Object.values(c).reduce((a, b) => a + b, 0), 0);
    console.log(`Baseline skrevet: ${Object.keys(current).length} filer, ${total} steder.`);
    return;
  }
  const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : {};
  const { violations, shrunk } = compare(baseline, current);
  if (violations.length > 0) {
    console.error("❌ Rytternavn uden om RiderNameCell (#9065):");
    for (const v of violations) console.error(`  ${v.file}: ${LABEL[v.key]} (${v.n}, tilladt ${v.allowed})`);
    console.error("Vis rytterens navn med <RiderNameCell>; den giver link, hover-kort, menu, trøje, talent og flag.");
    process.exit(1);
  }
  if (shrunk.length > 0) {
    // Stram ratchet (Opus-review #9105): et migreret sted skal låses i samme PR,
    // ellers kan en senere PR stille et nyt i samme fil uden at blive fanget.
    console.error("❌ Rytternavn-vagt: baselinen er højere end koden. Lås fremskridtet:");
    for (const v of shrunk) console.error(`  ${v.file}: ${LABEL[v.key]} (${v.n}, baseline ${v.allowed})`);
    console.error("Kør: node scripts/lint-rider-name.mjs --update-baseline");
    process.exit(1);
  } else {
    console.log("✅ Rytternavn-vagt: ingen nye steder uden om RiderNameCell.");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
