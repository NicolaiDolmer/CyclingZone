#!/usr/bin/env node
// patch-notes-split.mjs: flytter patch notes fra den gamle enkeltfil til én fil pr. udgave.
//
// Engangsflytning, men idempotent: findes der stadig poster i frontend/src/data/patchNotes.js
// (fx efter en rebase, hvor merge-toget har nummereret nye noter ind i den gamle fil), skrives
// de til frontend/src/data/patch-notes/released/<version>.json, og patchNotes.js erstattes af
// det lille modul, der læser lageret. Ellers gør scriptet intet.
//
//   node scripts/patch-notes-split.mjs          flyt (skriver i arbejdstræet, committer intet)
//   node scripts/patch-notes-split.mjs --check  exit 1, hvis der er noget at flytte
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  REPO_ROOT, RELEASED_DIR, LEGACY_FILE, LEGACY_SHIM_SOURCE, parseLegacySource, writeEntry, sortEntries,
} from '../frontend/src/data/patch-notes/store.mjs';


export function splitLegacy(root = REPO_ROOT) {
  const legacyPath = join(root, ...LEGACY_FILE.split('/'));
  const source = existsSync(legacyPath) ? readFileSync(legacyPath, 'utf8') : '';
  if (source === LEGACY_SHIM_SOURCE) return { moved: 0 };
  const entries = sortEntries(parseLegacySource(source));
  mkdirSync(join(root, ...RELEASED_DIR.split('/')), { recursive: true });
  for (const entry of entries) writeEntry(entry, root);
  writeFileSync(legacyPath, LEGACY_SHIM_SOURCE, 'utf8');
  return { moved: entries.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const check = process.argv.includes('--check');
  const legacyPath = join(REPO_ROOT, ...LEGACY_FILE.split('/'));
  const pending = existsSync(legacyPath) && readFileSync(legacyPath, 'utf8') !== LEGACY_SHIM_SOURCE;
  if (check) {
    console.log(pending ? `patch-notes-split: ${LEGACY_FILE} har stadig poster; kør node scripts/patch-notes-split.mjs` : 'patch-notes-split: intet at flytte');
    process.exitCode = pending ? 1 : 0;
  } else {
    const { moved } = splitLegacy();
    console.log(moved ? `patch-notes-split: ${moved} udgave(r) skrevet til ${RELEASED_DIR}/` : 'patch-notes-split: intet at flytte');
  }
}
