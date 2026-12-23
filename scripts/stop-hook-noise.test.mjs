// Stop-hookens falske linjer (#8331, ejer 23/12):
//  - "Spoerg ejeren nu" for PR'er paa hold gik til alle sessioner, mens merge-sessionen koerte.
//  - "ikke pushet" kom, mens den paakraevede kontrol foer push stadig koerte.
// Alt andet skal stadig vises, og ved enhver tvivl vises linjen.
//
// Tests: node --test scripts/stop-hook-noise.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url)).replaceAll('\\', '/');
const NOW_S = 1_800_000_000;
const deadPid = spawnSync(process.execPath, ['-e', '0']).pid;

function git(cwd, ...args) {
  const res = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'stop-noise-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), '.claude/\n');
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-q', '-m', 'start');
  return { home, repo };
}

function run(ctx, script, sessionId, extraEnv = {}) {
  const env = { ...process.env, HOME: ctx.home, USERPROFILE: ctx.home, OneDrive: join(ctx.home, 'od'), CHECK_NOW_MD_NOW_EPOCH: String(NOW_S), ...extraEnv };
  delete env.MERGE_GUARD_FILE;
  const input = JSON.stringify(sessionId ? { session_id: sessionId, cwd: ctx.repo } : { cwd: ctx.repo });
  const res = spawnSync('bash', [hook(script)], { cwd: ctx.repo, input, encoding: 'utf8', env, timeout: 60_000 });
  assert.ifError(res.error);
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

// ── Merge-vagtens linjer ───────────────────────────────────────────────────

const HOLD = { pr: 101, title: 'paa hold', reason: 'andet', label: 'anden aarsag', detail: 'label hold' };
const RED = { pr: 102, title: 'roed', reason: 'roede-checks', label: 'roede checks', detail: 'backend-tests' };
const CONFLICT = { pr: 103, title: 'konflikt', reason: 'konflikt', label: 'konflikt med main', detail: 'mergeable=CONFLICTING' };
const REVIEW = { pr: 104, title: 'review', reason: 'review-mangler', label: 'review mangler paa hovedet', detail: 'review-gate' };
const BLOCKED = { pr: 105, title: 'anden etiket', reason: 'andet', label: 'anden aarsag', detail: 'label do-not-merge' };
const TRICKY = { pr: 106, title: 'x (anden aarsag: label hold; 2 koersler i traek)', reason: 'roede-checks', label: 'roede checks', detail: 'lint' };

function guardState(ctx, alerts) {
  mkdirSync(join(ctx.repo, '.claude', 'run'), { recursive: true });
  const at = new Date(NOW_S * 1000).toISOString();
  writeFileSync(join(ctx.repo, '.claude', 'run', 'merge-guard.json'),
    JSON.stringify({ version: 1, updatedAt: at, alerts: alerts.map((a) => ({ since: at, runs: 2, suggestion: 's', ...a })) }));
}

function session(ctx, { id, name, pid = process.pid, file = pid }) {
  const dir = join(ctx.home, '.claude', 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${file}.json`), JSON.stringify({ pid, sessionId: id, name }));
}

const shown = (out) => [...out.matchAll(/MERGE-VAGT: #(\d+)/g)].map((m) => Number(m[1])).filter((n, i, all) => all.indexOf(n) === i);

test('andre sessioner ser ikke PR\'er paa hold, mens merge-sessionen koerer, men alt andet', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD, RED, CONFLICT, REVIEW, BLOCKED, TRICKY]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs' });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 'primaer')), [102, 103, 104, 105, 106]);
});

test('kun PR\'er paa hold: ingen besked til den primaere session', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD]);
  session(ctx, { id: 'primaer', name: 'Cycling Zone primær session' });
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', file: 999999 });
  assert.equal(run(ctx, 'check-now-md.sh', 'primaer'), '');
});

test('merge-sessionen selv ser stadig PR\'er paa hold', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs' });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 'merge-1')), [101]);
});

test('stopper merge-sessionen, vises hold igen i samme session', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', file: 999999 });
  assert.equal(run(ctx, 'check-now-md.sh', 'primaer'), '');
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', pid: deadPid, file: 999999 });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 'primaer')), [101], 'en skjult linje maa ikke vaere husket som vist');
});

test('i tvivl vises hold: ingen sessionsliste, eller hookens egen session er ukendt', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD]);
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 'primaer')), [101]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs' });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', '')), [101]);
});

// ── "ikke pushet" under forhaandstjekket ───────────────────────────────────

function aheadRepo(t) {
  const ctx = setup(t);
  git(ctx.repo, 'init', '-q', '--bare', join(ctx.home, 'origin.git'));
  git(ctx.repo, 'remote', 'add', 'origin', join(ctx.home, 'origin.git'));
  git(ctx.repo, 'push', '-q', '-u', 'origin', 'main');
  git(ctx.repo, 'commit', '-q', '--allow-empty', '-m', 'lokal');
  return ctx;
}

function slot(ctx, { dir = 'verify-slots-light', kind = 'slot', label = 'preflight-pr', worktree = ctx.repo, pid = process.pid, minutesAgo = 5 } = {}) {
  const abs = join(ctx.repo, '.claude', 'run', dir);
  mkdirSync(abs, { recursive: true });
  const file = join(abs, `${kind}-20270115T080000000-${pid}-abcdef12.json`);
  writeFileSync(file, JSON.stringify({ pid, label, runtime: 'claude', worktree, acquiredAt: new Date(NOW_S * 1000 - minutesAgo * 60_000).toISOString() }));
  return file;
}

const stop = (ctx) => run(ctx, 'cross-pc-stop-check.sh', 's1', { CROSS_PC_STOP_CHECK: 'always' });

for (const where of [{ kind: 'slot' }, { kind: 'waiting' }, { dir: 'verify-slots' }]) {
  test(`"ikke pushet" tier under forhaandstjekket for samme mappe: ${JSON.stringify(where)}`, (t) => {
    const ctx = aheadRepo(t);
    slot(ctx, where);
    assert.equal(stop(ctx), '');
  });
}

test('"ikke pushet" kommer i samme session, naar forhaandstjekket er slut', (t) => {
  const ctx = aheadRepo(t);
  const file = slot(ctx);
  assert.equal(stop(ctx), '');
  rmSync(file);
  assert.match(stop(ctx), /ikke pushet/);
});

for (const where of [null, { pid: deadPid }, { worktree: join(tmpdir(), 'et-andet-sted') }, { label: 'lint' }, { minutesAgo: 300 }]) {
  test(`"ikke pushet" vises uden et levende forhaandstjek for mappen: ${JSON.stringify(where)}`, (t) => {
    const ctx = aheadRepo(t);
    if (where) slot(ctx, where);
    assert.match(stop(ctx), /ikke pushet/);
  });
}

test('ugemt arbejde vises stadig under forhaandstjekket', (t) => {
  const ctx = aheadRepo(t);
  slot(ctx);
  writeFileSync(join(ctx.repo, 'ny.txt'), 'x');
  const out = stop(ctx);
  assert.match(out, /uncommitted/);
  assert.doesNotMatch(out, /ikke pushet/);
});
