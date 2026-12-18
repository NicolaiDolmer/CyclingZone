#!/usr/bin/env node
// Ejer-go bundet til version (#9289 punkt 11). Se scripts/lib/owner-go-sha.mjs.
//
//   node scripts/owner-go-check.mjs --pr N [--head <sha>] [--repo o/r] [--json]
//     exit 0 = maa merges (ikke ejer-go, eller gyldigt ejer-go paa dette hoved)
//     exit 1 = ejer-go mangler eller er ugyldigt (aarsag paa stdout)
//     exit 2 = fejl (merge-koeen behandler det som 1: fail-closed)
//   --notify-stale: skriv EN kommentar paa PR'en, naar ejer-go er blevet ugyldigt
//     af en spillervendt aendring (bruges af .github/workflows/owner-go-stale.yml).
//     Exit 0 uanset dom.
//
// Kaldes af scripts/merge-queue.ps1 lige ved den live review-gate (plan,
// frisk-tjek og lige foer merge).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CATEGORY, DEFAULT_REPO, classifyPr, fetchMigrationFacts, fetchPrFromGh } from './merge-queue-classify.mjs';
import { alreadyWarned, evaluateOwnerGo, isPlayerFacing, ownerMarkers, reviewMarkers, staleCommentBody } from './lib/owner-go-sha.mjs';

export function parseArgs(argv) {
  const o = { repo: DEFAULT_REPO, json: false, notifyStale: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--pr') o.pr = Number(argv[++i]);
    else if (a === '--head') o.head = String(argv[++i] ?? '').toLowerCase();
    else if (a === '--repo') o.repo = argv[++i];
    else if (a === '--json') o.json = true;
    else if (a === '--notify-stale') o.notifyStale = true;
    else throw new Error(`ukendt argument: ${a}`);
  }
  if (!Number.isSafeInteger(o.pr) || o.pr <= 0) throw new Error('--pr N er paakraevet');
  if (o.head && !/^[0-9a-f]{40}$/.test(o.head)) throw new Error('--head skal vaere en fuld SHA');
  return o;
}

// gh med retry (som Invoke-GhWithRetry i koeen): en forbigaaende fejl maa ikke springe
// en PR over. 3 forsoeg, 2 s og 5 s pause.
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const defaultGh = (args, input) => {
  let last;
  for (const pause of [0, 2000, 5000]) {
    if (pause) sleepMs(pause);
    try {
      return execFileSync('gh', args, { encoding: 'utf8', input, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      last = err;
      // 404/422 er et svar, ikke en forbigaaende fejl.
      if (/\b(404|422)\b/.test(`${err?.stderr ?? ''} ${err?.message ?? ''}`)) break;
    }
  }
  throw last;
};

// gh pr view --json files viser hoejst 100 filer.
export const GH_FILES_CAP = 100;
const filePaths = (files) => (files ?? []).map((f) => (typeof f === 'string' ? f : f?.path)).filter(Boolean);
const filesUnknown = (files) => !Array.isArray(files) || !files.length || files.length >= GH_FILES_CAP;
// Hunk-overskrifter (@@ -a,b +c,d @@) flytter sig, naar main aendrer andre dele af filen.
const stripHunkHeaders = (patch) => patch.split('\n').filter((l) => !l.startsWith('@@')).join('\n');

// Filindhold ved et commit (null = filen findes ikke dér, 404). Kaster ved andre fejl.
const defaultFetchContent = (gh, repo) => (path, sha) => {
  const url = `repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`;
  try {
    return gh(['api', '-H', 'Accept: application/vnd.github.raw', url]);
  } catch (err) {
    if (/\b404\b/.test(`${err?.stderr ?? ''} ${err?.message ?? ''}`)) return null;
    throw err;
  }
};

// git merge-file -p <current> <base> <other>: current med (base -> other) flettet ind.
// Kaster ved konflikt (exit > 0).
const defaultMergeFile = (current, base, other) => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-go-'));
  const paths = [];
  const put = (name, text) => { const fp = join(dir, name); writeFileSync(fp, text); paths.push(fp); return fp; };
  try {
    return execFileSync('git', ['merge-file', '-p', put('cur', current), put('base', base), put('other', other)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    for (const fp of paths) unlinkSync(fp);
    rmdirSync(dir);
  }
};

/**
 * ALLE PR'ens egne filaendringer, der er forskellige ved `from` og ved `to` (ingen
 * filtrering; evaluateOwnerGo afgoer med allowlisten, hvad der kan baeres over).
 * Sammenligner PR'ens diff mod base (`base...from` og `base...to`, dvs. fra hver sin
 * merge-base) fil for fil, saa aendringer fra main, der er kommet ind ved update-branch,
 * ikke taeller. null = ukendt (fail-closed).
 *
 * Hunkens placering er en del af aendringen (Codex P1 9/12): samme patch-tekst et andet
 * sted i filen er en anden aendring. Ens patch-tekst med andre linjenumre godtages kun,
 * naar merge-basen har flyttet sig, og kun hvis `to`-indholdet er praecis `from` med
 * mains aendring (baseFrom -> baseTo) flettet ind (git merge-file). Ellers aendret.
 */
export function makePlayerFacingChanged({ repo, prFiles, base = 'main', gh = defaultGh, fetchContent, mergeFile = defaultMergeFile }) {
  const fetchRaw = fetchContent ?? defaultFetchContent(gh, repo);
  const cache = new Map();
  // mustExist: PR-siden af en fil, der ikke er slettet, skal findes. En 404 dér er en fejl
  // (sti, adgang), ikke en tom fil; ellers ville merge('', '', '') === '' give "same".
  const content = (p, sha, mustExist = false) => {
    const key = `${p}@${sha}`;
    if (!cache.has(key)) cache.set(key, fetchRaw(p, sha));
    const text = cache.get(key);
    if (text === null || text === undefined) {
      if (mustExist) throw new Error(`${p} findes ikke ved ${sha}`);
      return '';
    }
    return text;
  };
  // Filer, main har aendret mellem de to merge-baser (null = ukendt: alle regnes som aendret).
  let mainFiles;
  const mainTouched = (p, a, b) => {
    if (mainFiles === undefined) {
      try {
        const res = JSON.parse(gh(['api', `repos/${repo}/compare/${a.mergeBase}...${b.mergeBase}`]));
        const files = Array.isArray(res?.files) && res.files.length < 300 ? res.files : null;
        mainFiles = files && new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
      } catch {
        mainFiles = null;
      }
    }
    return mainFiles === null || mainFiles.has(p);
  };
  const ownDiff = (sha) => {
    const res = JSON.parse(gh(['api', `repos/${repo}/compare/${base}...${sha}`]));
    const files = Array.isArray(res?.files) ? res.files : null;
    // GitHub viser hoejst 300 filer i en sammenligning: flere = ukendt.
    if (!files || files.length >= 300) return null;
    const mergeBase = typeof res?.merge_base_commit?.sha === 'string' ? res.merge_base_commit.sha : null;
    const map = new Map();
    for (const f of files) {
      map.set(f.filename, { status: f.status, prev: f.previous_filename ?? null, patch: typeof f.patch === 'string' ? f.patch : null });
    }
    return { map, mergeBase };
  };
  // Kun en ren linjeforskydning fra main? Bevises med indholdet; enhver tvivl = nej.
  const onlyShiftedByMain = (p, from, to, a, b, x, y) => {
    try {
      return mergeFile(content(p, from, x.status !== 'removed'), content(p, a.mergeBase), content(p, b.mergeBase))
        === content(p, to, y.status !== 'removed');
    } catch {
      return false;
    }
  };
  return (from, to) => {
    if (filesUnknown(prFiles)) return null;
    let a;
    let b;
    try {
      a = ownDiff(from);
      b = ownDiff(to);
    } catch {
      return null;
    }
    if (!a || !b) return null;
    const changed = [];
    for (const p of new Set([...a.map.keys(), ...b.map.keys()])) {
      const x = a.map.get(p);
      const y = b.map.get(p);
      // Uden patch (binaer/for stor) kan lighed ikke bevises: aendret.
      let same = Boolean(x && y && x.status === y.status && x.prev === y.prev && x.patch !== null && y.patch !== null
        && stripHunkHeaders(x.patch) === stripHunkHeaders(y.patch));
      if (same) {
        const basesMoved = Boolean(a.mergeBase && b.mergeBase && a.mergeBase !== b.mergeBase);
        if (basesMoved && mainTouched(p, a, b)) {
          // Main har aendret filen: hverken ens eller forskellige linjenumre beviser samme
          // placering. Indholdet afgoer. Omdoebninger bevises ikke via indhold (fail-closed).
          same = !x.prev && onlyShiftedByMain(p, from, to, a, b, x, y);
        } else {
          // Filen er urort af main (eller samme base): linjenumrene skal vaere ens.
          same = x.patch === y.patch;
        }
      }
      if (!same) {
        changed.push(p);
        // Omdoebning: ogsaa det gamle navn med, saa backend/lib/x.js -> backend/test/x.js
        // ikke ser ud som "kun tests" (allowlisten skal holde for begge navne).
        for (const prev of [x?.prev, y?.prev]) if (prev && prev !== p) changed.push(prev);
      }
    }
    return [...new Set(changed)].sort();
  };
}

export function checkPr({ pr, repo, head, classification, gh = defaultGh, fork = pr?.isCrossRepository === true }) {
  const headSha = String(pr?.headRefOid ?? '').toLowerCase();
  if (head && head !== headSha) {
    return { valid: false, code: 'moved', reason: `PR'ens hoved er ${headSha.slice(0, 7)}, ikke det ventede ${head.slice(0, 7)}` };
  }
  // En PR fra en fork kraever altid ejerens markoer paa praecis dette hoved, uanset kategori og filer.
  if (fork && !ownerMarkers(pr?.comments, repo.split('/')[0]).some((m) => headSha && m.sha === headSha)) {
    return { valid: false, code: 'fork', reason: 'PR fra en fork (eller ukendt oprindelse) uden ejer-markoer paa hovedet' };
  }
  if (classification?.category !== CATEGORY.OWNER) {
    return { valid: true, code: 'not-owner-go', reason: `ikke ejer-go (kategori ${classification?.category ?? '?'})` };
  }
  // Kun spillervendte PR'er (#9289 pkt. 11). Ejer-go af andre grunde (migration, ops)
  // haandteres som hidtil. Ukendt/afkortet filliste = spillervendt (fail-closed).
  if (!filesUnknown(pr?.files) && !filePaths(pr?.files).some(isPlayerFacing)) {
    return { valid: true, code: 'not-player-facing', reason: 'ejer-go, men ingen spillervendte filer (UI, spillertekst eller spillertal)' };
  }
  const ownerLogin = repo.split('/')[0];
  return evaluateOwnerGo({
    headSha,
    markers: ownerMarkers(pr?.comments, ownerLogin),
    reviews: reviewMarkers(pr?.comments, ownerLogin),
    playerFacingChanged: makePlayerFacingChanged({ repo, prFiles: pr?.files, gh }),
  });
}

export function main(argv = process.argv.slice(2), { gh = defaultGh, log = (s) => process.stdout.write(`${s}\n`) } = {}) {
  const o = parseArgs(argv);
  const pr = fetchPrFromGh(o.pr, o.repo, (args) => gh(args));
  Object.assign(pr, fetchMigrationFacts(pr, o.repo, { runGh: (args) => gh(args) }));
  let classification;
  try { classification = classifyPr(pr); } catch { classification = { category: CATEGORY.OWNER }; }
  const verdict = checkPr({ pr, repo: o.repo, head: o.head, classification, gh, fork: pr.isCrossRepository !== false });
  if (o.notifyStale) {
    const headSha = String(pr.headRefOid ?? '').toLowerCase();
    if (verdict.code === 'stale' && !alreadyWarned(pr.comments, verdict.markerSha)) {
      gh(['api', '-X', 'POST', `repos/${o.repo}/issues/${o.pr}/comments`, '--input', '-'], JSON.stringify({ body: staleCommentBody({ verdict, headSha }) }));
      log(`PR #${o.pr}: ejer-go ugyldigt (${verdict.files.length} aendrede filer ud over tests/docs/CI); kommentar skrevet.`);
    } else {
      log(`PR #${o.pr}: ${verdict.reason}`);
    }
    return 0;
  }
  log(o.json ? JSON.stringify({ pr: o.pr, ...verdict }) : `PR #${o.pr}: ${verdict.valid ? 'OK' : 'BLOKERET'}: ${verdict.reason}`);
  return verdict.valid ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (err) {
    process.stdout.write(`owner-go-check: fejl: ${String(err?.message ?? err).split('\n')[0]}\n`);
    process.exitCode = 2;
  }
}
