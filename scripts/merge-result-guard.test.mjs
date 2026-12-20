// Tests for merge-result-guard.mjs (#5271).
// Proeven: en PR der er groen paa en gammel base, men fejler lint paa merge-resultatet,
// bliver ikke merget. Bygges med rigtig git i en midlertidig mappe (bare remote + klon);
// kontrollen er et lille lint-script, der foerst kommer paa main EFTER PR'ens base.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import {
  MERGE_RESULT_CHECKS,
  VERDICT_MEMORY_MS,
  acquireLock,
  notifyMergeResultRejections,
  decideFromMemory,
  guardTrain,
  pruneState,
  runChecks,
  runMergeResultGuard,
  tailLines,
  verdictKey,
} from './merge-result-guard.mjs';

const NOW = new Date('2026-12-20T10:00:00Z');

function sh(cwd, ...args) {
  const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

// Lint-kontrollen der kommer paa main efter PR'ens base (som #9544 ESLint over .ts).
const LINT = "import { readdirSync, readFileSync } from 'node:fs';\n"
  + "const bad = readdirSync('src').filter((f) => readFileSync('src/' + f, 'utf8').includes('var '));\n"
  + "if (bad.length) { console.error('lint: var i ' + bad.join(', ')); process.exit(1); }\n";

/** Remote med main + PR-refs (refs/pull/N/head) og en klon (hovedcheckoutet). */
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'merge-result-guard-'));
  const remote = join(root, 'remote.git');
  const work = join(root, 'main');
  sh(root, 'init', '--bare', remote);
  sh(root, 'clone', remote, work);
  mkdirSync(join(work, 'src'));
  writeFileSync(join(work, 'src', 'a.js'), 'export const a = 1;\n');
  writeFileSync(join(work, 'lint.mjs'), "process.exit(0);\n");
  sh(work, 'add', '.');
  sh(work, 'commit', '-m', 'base');
  sh(work, 'push', 'origin', 'HEAD:main');
  const oldBase = sh(work, 'rev-parse', 'HEAD');

  const pushPr = (n, file, content, from = oldBase) => {
    sh(work, 'checkout', '--quiet', '--detach', from);
    writeFileSync(join(work, 'src', file), content);
    sh(work, 'add', '.');
    sh(work, 'commit', '-m', `pr ${n}`);
    const head = sh(work, 'rev-parse', 'HEAD');
    sh(work, 'push', 'origin', `HEAD:refs/pull/${n}/head`);
    return head;
  };
  // PR 1: bruger "var" - groen paa sin gamle base (lint.mjs var en no-op der).
  const pr1 = pushPr(1, 'b.js', 'var b = 2;\nexport { b };\n');
  // PR 2: ren kode.
  const pr2 = pushPr(2, 'c.js', 'export const c = 3;\n');
  // PR 3: roerer samme linje som main senere aendrer (konflikt).
  const pr3 = pushPr(3, 'a.js', 'export const a = 99;\n');

  // Main faar vagten EFTER PR'ernes base (+ en aendring i a.js).
  sh(work, 'checkout', '--quiet', '--detach', oldBase);
  writeFileSync(join(work, 'lint.mjs'), LINT);
  writeFileSync(join(work, 'src', 'a.js'), 'export const a = 7;\n');
  sh(work, 'add', '.');
  sh(work, 'commit', '-m', 'ny lint-vagt paa main');
  sh(work, 'push', 'origin', 'HEAD:main');
  sh(work, 'fetch', '--quiet', 'origin');
  sh(work, 'checkout', '--quiet', '-B', 'main', 'origin/main');
  return { root, remote, work, oldBase, pr1, pr2, pr3 };
}

// Stand-in for merge-result-worktree.ps1: en klon af remoten i tmp-mappen (ingen junctions,
// kontrollen har ingen afhaengigheder). Den rigtige fjernelse gaar via Remove-WorktreeSafely.
function cloneCheckout(remote) {
  return (action, { path, baseRef }) => {
    rmSync(path, { recursive: true, force: true });
    if (action === 'Remove') return { ok: true, detail: '' };
    const c = spawnSync('git', ['clone', '--quiet', '--no-checkout', remote, path], { encoding: 'utf8' });
    if (c.status !== 0) return { ok: false, detail: c.stderr };
    const co = spawnSync('git', ['checkout', '--quiet', '--detach', baseRef ?? 'origin/main'], { cwd: path, encoding: 'utf8' });
    return { ok: co.status === 0, detail: co.stderr };
  };
}

const LINT_CHECK = [{ name: 'lint', command: 'node lint.mjs', cwd: '.' }];

describe('proeven (#5271): groen paa gammel base, roed paa merge-resultatet', () => {
  const repo = makeRepo();
  after(() => rmSync(repo.root, { recursive: true, force: true }));

  it('PR 1 er groen paa sin egen (gamle) base', () => {
    const wt = join(repo.root, 'pr1-alone');
    sh(repo.root, 'clone', '--quiet', repo.remote, wt);
    sh(wt, 'fetch', '--quiet', 'origin', 'pull/1/head');
    sh(wt, 'checkout', '--quiet', '--detach', repo.pr1);
    assert.equal(runChecks({ cwd: wt, checks: LINT_CHECK }).ok, true);
  });

  it('toget [1, 2, 3]: 1 fejler lint, 3 har konflikt, kun 2 maa merges; hovedcheckoutet er uroert', () => {
    const lines = [];
    const before = sh(repo.work, 'rev-parse', '--abbrev-ref', 'HEAD');
    const beforeSha = sh(repo.work, 'rev-parse', 'HEAD');
    const res = runMergeResultGuard({
      train: [{ number: 1, headSha: repo.pr1 }, { number: 2, headSha: repo.pr2 }, { number: 3, headSha: repo.pr3 }],
      repoRoot: repo.work, now: NOW, log: (l) => lines.push(l), worktree: cloneCheckout(repo.remote), checks: LINT_CHECK,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.allowed, [2]);
    assert.deepEqual(res.failed.map((f) => f.number), [1, 3]);
    assert.match(res.failed[0].reason, /lint fejlede \(exit 1\)/);
    assert.match(res.failed[1].reason, /konflikt/);
    assert.ok(lines.some((l) => /VAGT: #1 merges ikke: lint fejlede/.test(l)), lines.join('\n'));
    assert.ok(lines.some((l) => /\| lint: var i b\.js/.test(l)), lines.join('\n'));
    // Hovedcheckoutet: samme branch og commit, og det midlertidige worktree er vaek.
    assert.equal(sh(repo.work, 'rev-parse', '--abbrev-ref', 'HEAD'), before);
    assert.equal(sh(repo.work, 'rev-parse', 'HEAD'), beforeSha);
    assert.equal(existsSync(join(repo.work, '.claude', 'worktrees', 'merge-result-guard')), false);
    assert.equal(sh(repo.work, 'worktree', 'list').split(/\r?\n/).length, 1);
  });

  it('anden koersel med uaendret main og hoveder: dommen huskes, intet worktree bygges', () => {
    let worktreeCalls = 0;
    const res = runMergeResultGuard({
      train: [{ number: 1, headSha: repo.pr1 }, { number: 2, headSha: repo.pr2 }, { number: 3, headSha: repo.pr3 }],
      repoRoot: repo.work, now: NOW, worktree: (...a) => { worktreeCalls++; return cloneCheckout(repo.remote)(...a); }, checks: LINT_CHECK,
    });
    assert.deepEqual(res.allowed, [2]);
    assert.equal(worktreeCalls, 0);
    assert.match(res.failed[0].reason, /tidligere koersel/);
  });

  it('en tidsfrist huskes ikke: naeste koersel doemmer igen', () => {
    let worktreeCalls = 0;
    const args = {
      train: [{ number: 2, headSha: repo.pr2 }], repoRoot: repo.work, now: NOW,
      stateFile: join(repo.root, 'timeout-state.json'),
      worktree: (...a) => { worktreeCalls++; return cloneCheckout(repo.remote)(...a); },
      checks: LINT_CHECK,
    };
    const first = runMergeResultGuard({ ...args, exec: () => ({ status: -1, timedOut: true, output: '' }) });
    assert.deepEqual(first.allowed, []);
    const second = runMergeResultGuard(args);
    assert.deepEqual(second.allowed, [2]);
    assert.equal(worktreeCalls, 4);
  });

  it('et flyttet hoved merges aldrig (kun det vurderede hoved)', () => {
    const res = runMergeResultGuard({
      train: [{ number: 2, headSha: 'f'.repeat(40) }],
      repoRoot: repo.work, now: NOW, worktree: cloneCheckout(repo.remote), checks: LINT_CHECK,
    });
    assert.deepEqual(res.allowed, []);
    assert.match(res.failed[0].reason, /hovedet er flyttet/);
  });
});

describe('fail-closed', () => {
  it('kan worktreet ikke laves, merges intet', () => {
    const repo = makeRepo();
    try {
      const lines = [];
      const res = runMergeResultGuard({
        train: [{ number: 2, headSha: repo.pr2 }], repoRoot: repo.work, now: NOW, log: (l) => lines.push(l),
        worktree: () => ({ ok: false, detail: 'setup-worktree.ps1 fejlede' }), checks: LINT_CHECK,
      });
      assert.equal(res.ok, false);
      assert.deepEqual(res.allowed, []);
      assert.ok(lines.some((l) => /intet merges i denne koersel/.test(l)));
    } finally {
      rmSync(repo.root, { recursive: true, force: true });
    }
  });

  it('kan main ikke hentes, merges intet', () => {
    const res = guardTrain({
      train: [{ number: 1, headSha: 'a'.repeat(40) }], repoRoot: '.', now: NOW,
      git: () => ({ status: 128, stdout: '', stderr: 'offline' }), worktree: () => assert.fail('intet worktree'),
      acquire: () => ({ ok: true, release() {} }),
    });
    assert.equal(res.ok, false);
    assert.match(res.reason, /git fetch/);
  });
});

describe('laas (Opus P1-1)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mrg-lock-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  it('en levende laas afviser en anden koersel (fail-closed); en doed overtages', () => {
    const file = join(dir, 'a.lock');
    const first = acquireLock(file, { now: NOW, pid: 111, alive: () => true });
    assert.equal(first.ok, true);
    const second = acquireLock(file, { now: NOW, pid: 222, alive: () => true });
    assert.equal(second.ok, false);
    assert.match(second.reason, /anden vagt koerer \(pid 111\)/);
    const takeover = acquireLock(file, { now: NOW, pid: 333, alive: () => false });
    assert.equal(takeover.ok, true);
    takeover.release();
    assert.equal(existsSync(file), false);
  });
  it('guardTrain med optaget laas: intet worktree, intet merges', () => {
    const res = runMergeResultGuard({
      train: [{ number: 1, headSha: 'a'.repeat(40) }], repoRoot: dir, now: NOW,
      acquire: () => ({ ok: false, reason: 'en anden vagt koerer (pid 9)' }),
      git: () => assert.fail('ingen git'), worktree: () => assert.fail('intet worktree'),
    });
    assert.equal(res.ok, false);
    assert.deepEqual(res.allowed, []);
  });
});

describe('notifyMergeResultRejections', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mrg-notify-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  it('een kommentar pr. hoved; flyttede hoveder kommenteres ikke', () => {
    const sent = [];
    const args = { repo: 'o/r', repoRoot: dir, now: NOW, comment: (n, body) => { sent.push([n, body]); return true; } };
    const rejected = [
      { number: 1, headSha: 'a'.repeat(40), reason: 'lint fejlede (exit 1)', output: ['lint: var i b.js'] },
      { number: 2, headSha: 'b'.repeat(40), reason: 'hovedet er flyttet (aaaaaaa -> bbbbbbb)' },
    ];
    notifyMergeResultRejections({ rejected, ...args });
    notifyMergeResultRejections({ rejected, ...args });
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 1);
    assert.match(sent[0][1], /merge-result-guard sha=a{40}/);
    assert.match(sent[0][1], /lint: var i b\.js/);
    assert.doesNotMatch(sent[0][1], /\u2014/);
  });
});

describe('timeout er ikke en dom (Opus P2-1)', () => {
  it('runChecks markerer tidsfrist og start-fejl som forbigaaende', () => {
    assert.equal(runChecks({ cwd: '.', checks: [{ name: 'a', command: 'a' }], exec: () => ({ status: -1, timedOut: true, output: '' }) }).transient, true);
    assert.equal(runChecks({ cwd: '.', checks: [{ name: 'a', command: 'a' }], exec: () => ({ status: 1, output: '' }) }).transient, false);
  });
});

describe('rene funktioner', () => {
  it('verdictKey er logisk (main + bestaaede hoveder foran + eget hoved)', () => {
    assert.equal(verdictKey('m', ['h1'], 'h2'), 'm|h1|h2');
  });
  it('decideFromMemory: null hvis blot een PR mangler en dom; foelger bestaaede hoveder', () => {
    const verdicts = { 'm||h1': { ok: true }, 'm|h1|h2': { ok: false, reason: 'lint' } };
    assert.equal(decideFromMemory([{ number: 1, headSha: 'h1' }, { number: 3, headSha: 'h3' }], 'm', verdicts), null);
    const r = decideFromMemory([{ number: 1, headSha: 'h1' }, { number: 2, headSha: 'h2' }], 'm', verdicts);
    assert.deepEqual(r.passed, [1]);
    assert.equal(r.failed[0].number, 2);
  });
  it('pruneState glemmer gamle domme', () => {
    const old = new Date(NOW.getTime() - VERDICT_MEMORY_MS - 1).toISOString();
    const st = pruneState({ verdicts: { a: { at: old }, b: { at: NOW.toISOString() } } }, NOW);
    assert.deepEqual(Object.keys(st.verdicts), ['b']);
  });
  it('runChecks stopper ved foerste fejl og giver halen af output', () => {
    const ran = [];
    const res = runChecks({
      cwd: '.', checks: [{ name: 'a', command: 'a' }, { name: 'b', command: 'b' }, { name: 'c', command: 'c' }],
      exec: (cmd) => { ran.push(cmd); return cmd === 'b' ? { status: 1, output: '1\n2\n3\n4\n5\n' } : { status: 0, output: '' }; },
    });
    assert.deepEqual(ran, ['a', 'b']);
    assert.equal(res.check, 'b');
    assert.deepEqual(res.output, ['2', '3', '4', '5']);
  });
  it('tailLines dropper tomme linjer', () => {
    assert.deepEqual(tailLines('a\n\nb\r\n', 4), ['a', 'b']);
  });
});

describe('MERGE_RESULT_CHECKS', () => {
  it('alle node-scripts findes, ESLint-budgettet koeres sidst, og natten 19-20/12 er daekket', () => {
    for (const c of MERGE_RESULT_CHECKS) {
      const m = /^node (scripts\/\S+)$/.exec(c.command);
      if (m) assert.ok(existsSync(m[1]), `${m[1]} mangler`);
    }
    const names = MERGE_RESULT_CHECKS.map((c) => c.name);
    assert.equal(names.at(-1), 'eslint-warning-budget');
    for (const n of ['lint-pagination-guard', 'backend-tsc', 'frontend-tsc']) assert.ok(names.includes(n), n);
  });
  it('hver kontrol staar ogsaa i ci.yml eller et required workflow (ingen opfundne kontroller)', () => {
    const wf = ['.github/workflows/ci.yml', '.github/workflows/frontend-typecheck.yml', '.github/workflows/ts-core-ratchet.yml']
      .map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const c of MERGE_RESULT_CHECKS) {
      const m = /^node (scripts\/\S+)$/.exec(c.command);
      if (m) assert.ok(wf.includes(m[1]), `${m[1]} koeres ikke i CI`);
    }
  });
});
