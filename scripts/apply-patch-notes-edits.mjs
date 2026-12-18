// Anvender håndskrevne overskrifter + audience-verdikter (fra titel-workflow'et)
// på de udgivne patch notes (frontend/src/data/patch-notes/released/<version>.json).
// Idempotent: matcher pr. "version#index"-key og skriver kun de udgaver, der ændres.
//   node scripts/apply-patch-notes-edits.mjs scripts/_title-edits.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readReleased, writeEntry } from "../frontend/src/data/patch-notes/store.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const editsPath = process.argv[2] || join(__dirname, "_title-edits.json");

const editsRaw = JSON.parse(readFileSync(editsPath, "utf8"));
const editsArr = Array.isArray(editsRaw) ? editsRaw : (editsRaw.edits || []);
const byKey = new Map(editsArr.map((e) => [e.key, e]));

const PATCHES = readReleased();
const changed = new Set();

let titlesSet = 0;
let audienceFlips = 0;
for (const p of PATCHES) {
  p.changes.forEach((c, i) => {
    const e = byKey.get(`${p.version}#${i}`);
    if (!e) return;
    if (c.en && c.en.body && e.en_title) { c.en.title = e.en_title; titlesSet++; changed.add(p); }
    if (c.da && c.da.body && e.da_title) { c.da.title = e.da_title; titlesSet++; changed.add(p); }
    if (e.audience && e.audience !== c.audience) { c.audience = e.audience; audienceFlips++; changed.add(p); }
  });
}

// En udgivet note er historik: check-patch-notes-history.mjs kræver en
// [patch-history-correction:VERSION]-linje i commit-beskeden for hver ændret udgave.
for (const entry of changed) writeEntry(entry);
console.log(`Applied ${byKey.size} edits: ${titlesSet} titles set, ${audienceFlips} audience flips.`);
