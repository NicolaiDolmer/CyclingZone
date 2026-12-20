#!/usr/bin/env node
// merge-result-guard.mjs: auto-togets vagt mod merge-resultatet (#5271, ejer-ja 20/12).
//
// Baggrund: natten til 20/12 blev main roed tre gange (be719f3c7, 239242593, 6ca983415).
// Hver gang havde en PR groen CI paa en base fra foer nye vagter (#9544 ESLint over
// .ts/.tsx, #9547 pagineringsvagten). GitHub koerer PR-CI paa merge-ref'en fra
// pushtidspunktet, saa PR'en saa groen ud, og toget mergede den. Bagefter laaste roed
// main-CI hele toget.
//
// Vagten laver merge-resultatet lokalt, foer toget merger, og koerer de hurtige faste
// kontroller paa det:
//   1. et midlertidigt, detached worktree paa origin/main (scripts/merge-result-worktree.ps1,
//      node_modules fra den delte cache). Hovedcheckoutet skifter aldrig branch;
//   2. for hver PR i togets raekkefoelge: hent pull/N/head, kraev at hovedet er det vurderede
//      (-ExpectHead), merge det oven paa de PR'er foran i toget, der bestod (praecis den
//      tilstand main faar), og koer MERGE_RESULT_CHECKS (hurtigste foerst, stop ved foerste fejl);
//   3. fejler en kontrol (eller er der konflikt), nulstilles worktreet til foer PR'en, PR'en
//      tages ud af toget med en "VAGT:"-linje i loggen, og vagten gaar videre til naeste PR;
//   4. worktreet fjernes igen med Remove-WorktreeSafely (#7837).
// Dommen huskes pr. (main-tilstand, PR-hoved) i .claude/run/merge-result-guard.json, saa en
// PR der fejler, ikke koster ejerens CPU igen hvert 5. minut, foer enten main eller PR'en flytter sig.
//
// Kan vagten ikke bygge merge-resultatet (fetch, worktree, setup), merges intet i denne
// koersel (fail-closed): en roed main laaser toget laengere end en koersel, der springes over.
// En PR der aendrer en package-lock.json, slippes igennem med en linje i loggen: worktreets
// node_modules er bygget af mains lockfile og kan ikke doemme nye afhaengigheder. Main-CI
// og koeens egne tjek staar stadig vagt.
//
// Tests: node --test scripts/merge-result-guard.test.mjs

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATE_RELATIVE = join('.claude', 'run', 'merge-result-guard.json');
export const WORKTREE_RELATIVE = join('.claude', 'worktrees', 'merge-result-guard');
// Per kontrol; ESLint over hele frontend tager ca. 1 min paa PC1.
export const CHECK_TIMEOUT_MS = 5 * 60_000;
// Domme aeldre end dette glemmes (main og PR'er flytter sig alligevel).
export const VERDICT_MEMORY_MS = 3 * 24 * 60 * 60_000;
const OUTPUT_TAIL_LINES = 4;

// De faste kontroller, maalt 20/12 paa PC1 (samlet ca. 100 s): alle rene repo-tilstands-
// tjek fra ci.yml (static-guards og guard-jobbene) paa under 5 s, tsc, typecheck-baseline
// og til sidst ESLint med warning-budget (backend + frontend, 60 s). Bevidst udeladt:
// lint-unchecked-supabase-mutation (74 s alene), test-suiter, build og tjek der kraever
// PR-kontekst (patch notes, PR-body). Raekkefoelge: billigst foerst.
export const MERGE_RESULT_CHECKS = Object.freeze([
  ...[
    'lint-ui-slop.mjs', 'lint-rider-name.mjs', 'check-anti-slop.mjs', 'check-retired-route-links.mjs',
    'lint-t2-container-guard.mjs', 'check-locale-compare.mjs', 'check-rls-classification-coverage.mjs',
    'check-rate-limit-coverage.mjs', 'ci/check-workflow-checkout.mjs', 'lint-migration-idempotency.mjs',
    'lint-migration-function-settings.mjs', 'lint-constraint-form.mjs', 'check-required-ci-jobs.mjs',
    'lint-workflow-output-masking.mjs', 'check-dependabot-exceptions.mjs', 'lint-rankings-raceresults-fetch.mjs',
    'lint-riders-column-grant.mjs', 'lint-swallowed-catches.mjs', 'lint-silent-mutations.mjs',
    'lint-dropped-supabase-error.mjs', 'lint-getuser-guard.mjs', 'check-event-catalog.mjs',
    'lint-schema-columns.mjs', 'check-fetchallrows-order.mjs', 'check-maybesingle-unique-scope.mjs',
    'lint-postgrest-in-cap.mjs', 'lint-migration-locks.mjs', 'check-eslint-disable-count.mjs',
    'check-ts-core-ratchet.mjs', 'lint-pagination-guard.mjs', 'lint-unguarded-fetch-in-handler.mjs',
    'lint-finance-types.mjs',
  ].map((s) => ({ name: s.replace(/^ci\//, '').replace(/\.mjs$/, ''), command: `node scripts/${s}`, cwd: '.' })),
  { name: 'backend-tsc', command: 'npx tsc -p tsconfig.engine.json && npx tsc -p tsconfig.routes.json', cwd: 'backend' },
  { name: 'frontend-tsc', command: 'npm run typecheck', cwd: 'frontend' },
  { name: 'frontend-typecheck-baseline', command: 'node scripts/ci/typecheck-baseline.mjs', cwd: '.' },
  { name: 'eslint-warning-budget', command: 'node scripts/check-eslint-warning-budget.mjs', cwd: '.' },
]);

const SHA_RE = /^[0-9a-f]{40}$/i;

/**
 * Noeglen for en dom: main-SHA, hovederne for de PR'er foran i toget, der bestod, og PR'ens
 * eget hoved. Logisk, ikke merge-commit-SHA'en, som aendrer sig fra koersel til koersel.
 */
export function verdictKey(mainSha, priorHeads, headSha) {
  return `${mainSha}|${priorHeads.join(',')}|${headSha}`;
}

/**
 * Kan hele toget doemmes fra tidligere domme? Saa behoeves intet worktree (sparer ejerens CPU,
 * naar en fejlet PR staar stille). Returnerer null, hvis blot een PR mangler en dom.
 */
export function decideFromMemory(train, mainSha, verdicts) {
  const prior = [];
  const passed = [];
  const failed = [];
  for (const pr of train) {
    const v = verdicts[verdictKey(mainSha, prior, pr.headSha)];
    if (!v) return null;
    if (v.ok) { passed.push(pr.number); prior.push(pr.headSha); }
    else failed.push({ number: pr.number, reason: `${v.reason} (dom fra en tidligere koersel, uaendret main og hoved)`, output: [] });
  }
  return { passed, failed };
}

export function readState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.verdicts && typeof parsed.verdicts === 'object' ? parsed : { verdicts: {} };
  } catch {
    return { verdicts: {} };
  }
}

export function pruneState(state, now) {
  const verdicts = {};
  for (const [k, v] of Object.entries(state?.verdicts ?? {})) {
    const at = Date.parse(v?.at ?? '');
    if (Number.isFinite(at) && now.getTime() - at <= VERDICT_MEMORY_MS) verdicts[k] = v;
  }
  return { verdicts };
}

function writeStateAtomic(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

export function tailLines(text, n = OUTPUT_TAIL_LINES) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(-n);
}

/** Koerer kontrollerne i raekkefoelge og stopper ved den foerste, der fejler. */
export function runChecks({ cwd, checks = MERGE_RESULT_CHECKS, exec = defaultExec }) {
  for (const check of checks) {
    const res = exec(check.command, { cwd: join(cwd, check.cwd ?? '.'), timeout: CHECK_TIMEOUT_MS });
    if (res.status !== 0) {
      const why = res.timedOut ? `tidsfrist (${CHECK_TIMEOUT_MS / 60_000} min)` : `exit ${res.status}`;
      return { ok: false, check: check.name, reason: `${check.name} fejlede (${why})`, output: tailLines(res.output) };
    }
  }
  return { ok: true };
}

function defaultExec(command, { cwd, timeout }) {
  const res = spawnSync(command, {
    cwd, shell: true, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: process.env.CI ?? 'true' },
  });
  const timedOut = res.error?.code === 'ETIMEDOUT' || res.signal === 'SIGTERM';
  return { status: res.error ? -1 : res.status ?? -1, timedOut, output: `${res.stdout ?? ''}\n${res.stderr ?? ''}` };
}

function defaultGit(args, { cwd }) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
  return { status: res.error ? -1 : res.status ?? -1, stdout: (res.stdout ?? '').trim(), stderr: (res.stderr ?? '').trim() };
}

const SCRIPT_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));

function defaultWorktree(action, { path, repoRoot, baseRef = null }) {
  const res = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(SCRIPT_DIR, 'merge-result-worktree.ps1'),
    '-Action', action, '-Path', path, '-RepoRoot', repoRoot, ...(baseRef ? ['-BaseRef', baseRef] : [])], { encoding: 'utf8', windowsHide: true, timeout: 10 * 60_000 });
  return { ok: !res.error && res.status === 0, detail: tailLines(`${res.stdout ?? ''}\n${res.stderr ?? ''}`, 2).join(' | ') };
}

/**
 * Bygger merge-resultatet og doemmer hver PR i toget.
 * train: [{ number, headSha }] i togets raekkefoelge.
 * Returnerer { ok, passed: [numbers], failed: [{ number, reason }], reason, mainSha }.
 * ok=false betyder: vagten kunne ikke doemme (intet maa merges i denne koersel).
 */
export function guardTrain({
  train,
  repoRoot,
  now = new Date(),
  log = () => {},
  git = defaultGit,
  exec = defaultExec,
  worktree = defaultWorktree,
  checks = MERGE_RESULT_CHECKS,
  stateFile = join(repoRoot, STATE_RELATIVE),
  worktreePath = join(repoRoot, WORKTREE_RELATIVE),
  remote = 'origin',
  baseBranch = 'main',
}) {
  const passed = [];
  const failed = [];
  const fail = (reason) => ({ ok: false, passed: [], failed, reason, mainSha: null });
  if (!train?.length) return { ok: true, passed, failed, reason: 'tomt tog', mainSha: null };

  const fetched = git(['fetch', '--quiet', remote, baseBranch], { cwd: repoRoot });
  if (fetched.status !== 0) return fail(`git fetch ${remote} ${baseBranch} fejlede (${fetched.stderr.slice(0, 200)})`);
  const mainRes = git(['rev-parse', `refs/remotes/${remote}/${baseBranch}`], { cwd: repoRoot });
  const mainSha = mainRes.stdout;
  if (mainRes.status !== 0 || !SHA_RE.test(mainSha)) return fail(`${remote}/${baseBranch} kunne ikke laeses`);

  let state = pruneState(readState(stateFile), now);
  const prior = [];
  const remember = (pr, verdict) => {
    state.verdicts[verdictKey(mainSha, prior, pr.headSha)] = { pr: pr.number, ok: verdict.ok, reason: verdict.reason ?? null, at: now.toISOString() };
  };

  const known = decideFromMemory(train.filter((p) => SHA_RE.test(String(p.headSha))), mainSha, state.verdicts);
  if (known && train.every((p) => SHA_RE.test(String(p.headSha)))) {
    return { ok: true, passed: known.passed, failed: known.failed, reason: null, mainSha };
  }

  const created = worktree('Create', { path: worktreePath, repoRoot, baseRef: mainSha });
  if (!created.ok) return fail(`midlertidigt worktree kunne ikke laves (${created.detail || 'ukendt'})`);
  let result;
  try {
    const wt = { cwd: worktreePath };
    const reset = git(['reset', '--hard', '--quiet', mainSha], wt);
    if (reset.status !== 0) { result = fail('worktreet kunne ikke saettes til main'); return result; }
    let base = mainSha;
    for (const pr of train) {
      const label = `#${pr.number}`;
      if (!SHA_RE.test(String(pr.headSha))) { failed.push({ number: pr.number, reason: 'ukendt hoved-SHA' }); continue; }
      const got = git(['fetch', '--quiet', remote, `pull/${pr.number}/head`], wt);
      const fetchedHead = got.status === 0 ? git(['rev-parse', 'FETCH_HEAD'], wt).stdout : '';
      if (fetchedHead !== pr.headSha) {
        failed.push({ number: pr.number, reason: got.status !== 0 ? 'PR-hovedet kunne ikke hentes' : `hovedet er flyttet (${pr.headSha.slice(0, 7)} -> ${fetchedHead.slice(0, 7)})` });
        continue;
      }
      const merged = git(['-c', 'user.name=merge-result-guard', '-c', 'user.email=merge-result-guard@localhost',
        'merge', '--no-ff', '--no-edit', '--quiet', '-m', `merge-result-guard ${label}`, pr.headSha], wt);
      if (merged.status !== 0) {
        git(['merge', '--abort'], wt);
        git(['reset', '--hard', '--quiet', base], wt);
        const verdict = { ok: false, reason: 'konflikt med main og PR\'erne foran i toget' };
        remember(pr, verdict);
        failed.push({ number: pr.number, reason: verdict.reason });
        continue;
      }
      const cached = state.verdicts[verdictKey(mainSha, prior, pr.headSha)];
      let verdict;
      if (cached) {
        verdict = { ok: cached.ok, reason: cached.reason, cached: true };
      } else {
        const lockfiles = git(['diff', '--name-only', base, 'HEAD', '--', 'package-lock.json', '*/package-lock.json'], wt);
        if (lockfiles.status === 0 && lockfiles.stdout) {
          verdict = { ok: true, reason: 'aendrer package-lock.json; kontrollerne springes over (main-CI doemmer)' };
          log(`  VAGT: ${label} aendrer ${lockfiles.stdout.split(/\r?\n/).join(', ')}; merge-resultatet kan ikke doemmes med mains node_modules, slippes igennem.`);
        } else {
          const started = Date.now();
          const res = runChecks({ cwd: worktreePath, checks, exec });
          verdict = res.ok ? { ok: true, reason: null } : { ok: false, reason: res.reason, output: res.output };
          log(`  VAGT: ${label} merge-resultat ${res.ok ? 'bestod' : 'FEJLEDE'} paa ${Math.round((Date.now() - started) / 1000)} s.`);
        }
        remember(pr, verdict);
      }
      if (verdict.ok) {
        passed.push(pr.number);
        prior.push(pr.headSha);
        base = git(['rev-parse', 'HEAD'], wt).stdout;
      } else {
        git(['reset', '--hard', '--quiet', base], wt);
        failed.push({ number: pr.number, reason: `${verdict.reason}${verdict.cached ? ' (dom fra en tidligere koersel, uaendret main og hoved)' : ''}`, output: verdict.output ?? [] });
      }
    }
    result = { ok: true, passed, failed, reason: null, mainSha };
    return result;
  } finally {
    try { writeStateAtomic(stateFile, state); } catch (err) { log(`  VAGT: dommene kunne ikke gemmes (${err?.message ?? err}).`); }
    const removed = worktree('Remove', { path: worktreePath, repoRoot });
    if (!removed.ok) log(`  VAGT ADVARSEL: det midlertidige worktree ${worktreePath} kunne ikke fjernes (${removed.detail || 'ukendt'}).`);
  }
}

/**
 * Togets indgang: doemmer toget og logger "VAGT:"-linjer. Returnerer de PR-numre, der maa
 * merges (i samme raekkefoelge). ok=false: intet merges i denne koersel.
 */
export function runMergeResultGuard({ train, repoRoot, log = () => {}, now = new Date(), ...deps }) {
  let res;
  try {
    res = guardTrain({ train, repoRoot, log, now, ...deps });
  } catch (err) {
    res = { ok: false, passed: [], failed: [], reason: `uventet fejl: ${err?.message ?? err}`, mainSha: null };
  }
  if (!res.ok) {
    log(`  VAGT: merge-resultatet kunne ikke doemmes (${res.reason}); intet merges i denne koersel.`);
    return { ok: false, allowed: [], failed: res.failed, mainSha: null };
  }
  for (const f of res.failed) {
    log(`  VAGT: #${f.number} merges ikke: ${f.reason}.`);
    for (const line of f.output ?? []) log(`    | ${line}`);
  }
  const allowed = train.map((p) => p.number).filter((n) => res.passed.includes(n));
  return { ok: true, allowed, failed: res.failed, mainSha: res.mainSha };
}
