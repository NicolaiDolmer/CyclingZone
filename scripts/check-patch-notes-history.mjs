// Udgivne patch notes er historik: en PR maa tilfoeje nye udgaver, men ikke slette eller
// omskrive en udgivet (fx en klasse-codemod, der rammer prosa). Bevidste rettelser
// auditeres i PR'ens commits, version for version (se checkHistory nedenfor).
//
// Noterne bor i frontend/src/data/patch-notes/released/<version>.json, een fil pr. udgave
// (frontend/src/data/patch-notes/store.mjs). Filerne er ren JSON og parses, aldrig
// eksekveres. Den gamle frontend/src/data/patchNotes.js maa kun vaere det lille modul,
// der laeser lageret (LEGACY_SHIM_SOURCE): Vite-plugins importerer det, saa anden kode
// der kunne aendre den udgivne liste.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  LEGACY_FILE,
  LEGACY_SHIM_SOURCE,
  compareVersion,
  readEntriesAtRef,
  readReleased,
} from '../frontend/src/data/patch-notes/store.mjs';

// Intentional corrections are audited in the PR's commits, version by version:
// [patch-history-correction:VERSION] Reason: issue/link and explanation
// This never permits deletion of a published version.
export function checkHistory(base, head, messages = '') {
  const findings = [];
  for (const list of [base, head]) if (new Set(list.map(entry => entry.version)).size !== list.length) findings.push('Duplicate patch version');
  const published = new Set(base.map(entry => entry.version));
  const top = base.reduce((max, entry) => (max === null || compareVersion(entry.version, max) > 0 ? entry.version : max), null);
  for (const entry of head) {
    if (!published.has(entry.version) && top !== null && compareVersion(entry.version, top) <= 0) {
      findings.push(`New version ${entry.version} must be newer than the published ${top}`);
    }
  }
  for (const entry of base) {
    const current = head.find(item => item.version === entry.version);
    const marker = `[patch-history-correction:${entry.version}] Reason: `;
    const approved = messages.split(/\r?\n/).some(line => line.startsWith(marker) && line.slice(marker.length).trim().length > 0);
    if (!current) findings.push(`Deleted published version ${entry.version}`);
    else if (!isDeepStrictEqual(entry, current) && !approved) findings.push(`Changed published version ${entry.version}; intentional corrections require a standalone ${marker}<audit reference and explanation>`);
  }
  return findings;
}

/** Den gamle enkeltfil maa kun vaere modulet, der laeser lageret. */
export function checkLegacyModule(text) {
  if (text === null) return [`${LEGACY_FILE} is missing; it must export PATCHES from the store`];
  return text === LEGACY_SHIM_SOURCE ? [] : [`${LEGACY_FILE} must contain only the store module (LEGACY_SHIM_SOURCE in store.mjs); write notes as fragments in patch-notes/pending/`];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const git = (args, input) => {
    try {
      return execFileSync('git', ['-C', process.cwd(), ...args], { encoding: 'utf8', input, maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      throw new Error('Cannot read PR base/history from git; fetch full PR history before running this guard');
    }
  };
  const base = process.argv[2];
  if (!base || !/^[a-f0-9]{40}$/.test(base)) throw new Error('Pass the immutable PR base SHA (40 hex characters)');
  const legacyPath = join(process.cwd(), ...LEGACY_FILE.split('/'));
  const findings = [
    ...checkLegacyModule(existsSync(legacyPath) ? readFileSync(legacyPath, 'utf8') : null),
    ...checkHistory(readEntriesAtRef(git, base), readReleased(process.cwd()), git(['log', '--format=%B', `${base}..HEAD`])),
  ];
  findings.forEach(finding => console.error(finding));
  console.log(`Patch history: ${findings.length} finding(s).`);
  process.exitCode = findings.length ? 1 : 0;
}
