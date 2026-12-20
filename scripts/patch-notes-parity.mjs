#!/usr/bin/env node
// patch-notes-parity.mjs: ser spillerne præcis det samme før og efter en ændring af lageret?
//
// Sammenligner patch notes ved en git-ref (default origin/main) med arbejdstræet: hele
// listen (antal, rækkefølge, tekst), filerne siden henter (patch-notes.json og alle
// patch-notes-data/*), og roadmappets kobling fra issue til note. Måler også, hvor meget
// roadmappets Done-fane henter (gzip/brotli som CDN'en sender).
//
//   node scripts/patch-notes-parity.mjs [--ref <ref>]
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { readEntriesAtRef, readReleased, REPO_ROOT } from '../frontend/src/data/patch-notes/store.mjs';
import { buildPatchNotesV2Files, buildByIssue } from '../frontend/vite-plugins/patch-notes-v2.ts';
import { patchNotesByIssue } from '../frontend/src/lib/roadmapModel.ts';

const git = (args, input) => execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
const refIdx = process.argv.indexOf('--ref');
const ref = refIdx > 0 ? process.argv[refIdx + 1] : 'origin/main';

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const sizes = (s) => {
  const buf = Buffer.from(s, 'utf8');
  return { raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length, br: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length };
};

const before = readEntriesAtRef(git, ref);
const after = readReleased();
const failures = [];
const check = (label, ok) => { console.log(`${ok ? 'OK ' : 'FEJL'} ${label}`); if (!ok) failures.push(label); };

check(`antal udgaver: ${before.length} før, ${after.length} efter`, before.length === after.length);
check('rækkefølge (versioner i samme orden)', isDeepStrictEqual(before.map((p) => p.version), after.map((p) => p.version)));
check('indhold (hver udgave felt for felt)', isDeepStrictEqual(before, after));
check('patch-notes.json (den gamle side) byte for byte', JSON.stringify(before) === JSON.stringify(after));

const filesBefore = buildPatchNotesV2Files(before);
const filesAfter = buildPatchNotesV2Files(after);
const names = [...new Set([...Object.keys(filesBefore), ...Object.keys(filesAfter)])].sort();
const differing = names.filter((n) => filesBefore[n] !== filesAfter[n]);
check(`patch-notes-data/* (den nye side): ${names.length} filer, ${differing.length} forskellige`, differing.length === 0);

const fullIndex = patchNotesByIssue(after);
const slimIndex = patchNotesByIssue(JSON.parse(JSON.stringify(buildByIssue(after))));
check(`roadmap: kobling issue -> note ens (${fullIndex.size} issues)`, isDeepStrictEqual([...fullIndex.entries()], [...slimIndex.entries()]));

const full = sizes(JSON.stringify(after));
const slim = sizes(JSON.stringify(buildByIssue(after)));
console.log('\nRoadmappets Done-fane henter:');
console.log(`  før  /patch-notes.json            ${kb(full.raw)} rå, ${kb(full.gzip)} gzip, ${kb(full.br)} brotli`);
console.log(`  efter /patch-notes-data/by-issue.json ${kb(slim.raw)} rå, ${kb(slim.gzip)} gzip, ${kb(slim.br)} brotli`);

if (failures.length) {
  console.error(`\npatch-notes-parity: ${failures.length} forskel(le)`);
  process.exitCode = 1;
} else {
  console.log('\npatch-notes-parity: spillerne ser det samme');
}
