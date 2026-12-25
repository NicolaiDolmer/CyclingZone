// Stop-hookens falske linjer (#8331, ejer 23/12):
//  - "Spoerg ejeren nu" for PR'er paa hold gik til alle sessioner, mens merge-sessionen koerte.
//  - "ikke pushet" kom, mens den paakraevede kontrol foer push stadig koerte.
// Alt andet skal stadig vises for Claude, og ved enhver tvivl vises linjen.
//  - Ejeren saa hver eneste hook-besked. De gaar nu kun til Claude (nederst).
//
// Tests: node --test scripts/stop-hook-noise.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function run(ctx, script, sessionId, extraEnv = {}, extraInput = {}) {
  const env = { ...process.env, HOME: ctx.home, USERPROFILE: ctx.home, OneDrive: join(ctx.home, 'od'), CHECK_NOW_MD_NOW_EPOCH: String(NOW_S), ...extraEnv };
  delete env.MERGE_GUARD_FILE;
  const input = JSON.stringify({ ...(sessionId ? { session_id: sessionId } : {}), cwd: ctx.repo, ...extraInput });
  const res = spawnSync('bash', [script.includes(':') || script.startsWith('/') ? script : hook(script)], { cwd: ctx.repo, input, encoding: 'utf8', env, timeout: 60_000 });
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

function session(ctx, { id, name, pid = process.pid, file = pid, ...rest }) {
  const dir = join(ctx.home, '.claude', 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${file}.json`), JSON.stringify({ pid, sessionId: id, name, ...rest }));
}

const shown = (out) => [...out.matchAll(/MERGE-VAGT: #(\d+)/g)].map((m) => Number(m[1])).filter((n, i, all) => all.indexOf(n) === i);

test('mens merge-sessionen koerer, er det kun den, der ser linjerne; koerer den ikke, ser alle dem', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD, RED, CONFLICT, REVIEW, BLOCKED, TRICKY]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', file: 999999 });
  assert.equal(run(ctx, 'check-now-md.sh', 'primaer'), '');
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 'merge-1')), [101, 102, 103, 104, 105, 106]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', pid: deadPid, file: 999999 });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 'primaer')), [101, 102, 103, 104, 105, 106]);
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

// Merge-sessionen staar "idle", hver gang den venter paa toget. En fane, der bare er aaben, taeller ikke.
test('en merge-session, der venter, taeller i 30 minutter; en efterladt fane goer ikke', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD]);
  const idle = (minutes) => ({ status: 'idle', updatedAt: NOW_S * 1000 - minutes * 60_000 });
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', ...idle(29) });
  assert.equal(run(ctx, 'check-now-md.sh', 's1'), '');
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', ...idle(31) });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 's1')), [101]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', status: 'idle' });
  assert.deepEqual(shown(run(ctx, 'check-now-md.sh', 's2')), [101], 'ukendt tid: vis linjen');
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs', status: 'busy', updatedAt: NOW_S * 1000 - 4 * 3_600_000 });
  assert.equal(run(ctx, 'check-now-md.sh', 's3'), '', 'en lang tur er stadig i gang');
});

test('en PR paa hold beder aldrig andre sessioner foelge op', (t) => {
  const ctx = setup(t);
  guardState(ctx, [HOLD]);
  assert.doesNotMatch(run(ctx, 'check-now-md.sh', 's1'), /foelg selv op/);
});

test('"kan fortsaette nu" paa hold beder aldrig om at spoerge ejeren', (t) => {
  const ctx = setup(t);
  const ready = { pr: 107, title: 'klar', reason: 'hold-kan-fortsaette', label: 'kan fortsaette nu', detail: '#7 er faerdig' };
  guardState(ctx, [ready]);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs' });
  const out = run(ctx, 'check-now-md.sh', 'merge-1');
  assert.match(out, /#107 .*har staaet paa hold siden .*kan fortsaette nu/);
  assert.doesNotMatch(out, /foelg selv op/);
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

// ── Ejeren ser intet; Claude faar teksten (ejer 23/12) ─────────────────────
//
// systemMessage vises for ejeren, og decision:block giver ejeren "stop hook problem".
// Kun hookSpecificOutput.additionalContext gaar til Claude alene.

function claudeOnly(out, event) {
  const parsed = JSON.parse(out);
  assert.deepEqual(Object.keys(parsed), ['hookSpecificOutput'], 'kun feltet, ejeren ikke ser');
  assert.deepEqual(Object.keys(parsed.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
  assert.equal(parsed.hookSpecificOutput.hookEventName, event);
  return parsed.hookSpecificOutput.additionalContext;
}

test('close-out-beskeden gaar kun til Claude, som selv haandterer den', (t) => {
  const ctx = setup(t);
  guardState(ctx, [RED, HOLD]);
  const text = claudeOnly(run(ctx, 'check-now-md.sh', 's1'), 'Stop');
  assert.deepEqual(shown(text), [102, 101]);
  assert.match(text, /AskUserQuestion/);
  assert.match(text, /Ejeren ser ikke denne besked/);
  assert.match(text, /gaaet i stykker for spillerne eller paa main, saa sig det til ejeren/);
  assert.doesNotMatch(text, /Spoerg ejeren nu/);
});

test('uden en anden merge-session skal Claude selv foelge op paa merge-vagten', (t) => {
  const ctx = setup(t);
  guardState(ctx, [RED]);
  assert.match(run(ctx, 'check-now-md.sh', 's1'), /Ingen anden merge-session koerer: foelg selv op/);
  session(ctx, { id: 'merge-1', name: 'Merge og til dørs' });
  assert.doesNotMatch(run(ctx, 'check-now-md.sh', 's2'), /foelg selv op/);
});

test('beskeden om lokalt arbejde gaar kun til Claude, ogsaa med danske tegn i grenens navn', (t) => {
  const ctx = aheadRepo(t);
  git(ctx.repo, 'checkout', '-q', '-b', 'æ-gren', '--track', 'origin/main');
  git(ctx.repo, 'commit', '-q', '--allow-empty', '-m', 'mere');
  const text = claudeOnly(stop(ctx), 'Stop');
  assert.match(text, /æ-gren er \d+ commit\(s\) ahead/);
  assert.match(text, /AskUserQuestion/);
});

for (const [script, prepare] of [
  ['check-now-md.sh', (t) => { const ctx = setup(t); guardState(ctx, [RED]); return ctx; }],
  ['cross-pc-stop-check.sh', (t) => aheadRepo(t)],
]) {
  test(`${script}: tavs, naar Claude allerede fortsatte, og punktet kommer efter naeste tur`, (t) => {
    const ctx = prepare(t);
    const env = { CROSS_PC_STOP_CHECK: 'always' };
    assert.equal(run(ctx, script, 's1', env, { stop_hook_active: true }), '');
    claudeOnly(run(ctx, script, 's1', env), 'Stop');
    assert.equal(run(ctx, script, 's1', env), '', 'een gang pr. session');
  });
}

// Mangler den faelles fil (eller node), maa ejeren ikke se en fejlkode, og punktet maa ikke gaa tabt.
for (const [script, prepare] of [
  ['check-now-md.sh', (t) => { const ctx = setup(t); mkdirSync(join(ctx.repo, 'docs')); writeFileSync(join(ctx.repo, 'docs', 'NOW.md'), 'linje\n'.repeat(31)); return ctx; }],
  ['cross-pc-stop-check.sh', (t) => aheadRepo(t)],
]) {
  test(`${script}: kan beskeden ikke sendes, er exit 0, og punktet kommer naeste gang`, (t) => {
    const ctx = prepare(t);
    const env = { CROSS_PC_STOP_CHECK: 'always' };
    const copy = join(ctx.home, 'kopi');
    mkdirSync(join(copy, 'hooks', 'lib'), { recursive: true });
    copyFileSync(hook(script), join(copy, script));
    copyFileSync(hook('hooks/lib/hook-cwd.sh'), join(copy, 'hooks', 'lib', 'hook-cwd.sh'));
    assert.equal(run(ctx, join(copy, script).replaceAll('\\', '/'), 's1', env), '');
    claudeOnly(run(ctx, script, 's1', env), 'Stop');
  });
}

test('Codex beholder sit eget format ved afslutning', (t) => {
  const ctx = setup(t);
  guardState(ctx, [RED]);
  const out = JSON.parse(run(ctx, 'check-now-md.sh', 's1', { CZ_HOOK_RUNTIME: 'codex' }));
  assert.deepEqual(Object.keys(out), ['decision', 'reason']);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /MERGE-VAGT: #102/);
  assert.match(readFileSync(hook('hooks/run-codex-hook.ps1'), 'utf8'), /Environment\['CZ_HOOK_RUNTIME'\] = 'codex'/);
});

test('vagten om andre sessioner gaar kun til Claude', (t) => {
  const python = ['python3', 'python'].find((p) => spawnSync(p, ['-c', '0']).status === 0);
  if (!python) { t.skip('python findes ikke'); return; }
  const ctx = setup(t);
  session(ctx, { id: 'anden', name: 'En anden session', cwd: ctx.repo, startedAt: NOW_S * 1000 - 5 * 60_000 });
  const res = spawnSync(python, [hook('hooks/lib/active_sessions_engine.py'), '--mode', 'start', '--repo-root', ctx.repo], {
    input: '{"session_id":"mig"}', encoding: 'utf8', env: { ...process.env, HOME: ctx.home, USERPROFILE: ctx.home, PYTHONIOENCODING: 'utf-8', CHECK_NOW_MD_NOW_EPOCH: String(NOW_S) },
  });
  const text = claudeOnly(res.stdout, 'SessionStart');
  assert.match(text, /MULTI-AI GATE[\s\S]*En anden session \(pid \d+, koert i 5m\)/);
  assert.match(text, /AskUserQuestion/);
});

test('manglende opgaver paa computeren meldes kun til Claude', (t) => {
  const ctx = setup(t);
  const tasks = join(ctx.home, 'tasks');
  mkdirSync(tasks);
  writeFileSync(join(tasks, 'ny.json'), JSON.stringify({ taskId: 'ny-opgave', description: 'Et "citat"', cronExpression: '0 7 * * 1', promptFile: 'ny.md' }));
  const text = claudeOnly(run(ctx, 'hooks/ensure-scheduled-tasks.sh', 's1', { CZ_SCHEDULED_TASKS_DIR: tasks.replaceAll('\\', '/') }), 'SessionStart');
  assert.match(text, /\n- \*\*taskId\*\*: `ny-opgave`\n/);
});

test('tip om dyre gh-opslag gaar kun til Claude', (t) => {
  const ctx = setup(t);
  const text = claudeOnly(run(ctx, 'hooks/lint-gh-issue.sh', 's1', {}, { tool_name: 'Bash', tool_input: { command: 'gh issue view 154 --comments' } }), 'PreToolUse');
  assert.match(text, /gh-lint[\s\S]*--jq "\.comments/);
});

test('intet hook-script i repoet sender systemMessage', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = spawnSync('git', ['ls-files', 'scripts/hooks', '.claude/hooks', '.githooks', 'scripts/*.sh', 'scripts/*.ps1', 'scripts/*.mjs', 'scripts/*.cjs', '.claude/settings.json', '.codex/hooks.json'], { cwd: root, encoding: 'utf8' })
    .stdout.split('\n').filter((f) => f && !f.includes('__tests__') && !f.includes('.test.'));
  assert.ok(files.includes('scripts/check-now-md.sh') && files.includes('scripts/link-onedrive-context.ps1') && files.includes('.claude/settings.json') && files.includes('scripts/hooks/lib/active_sessions_engine.py'));
  const offenders = files.filter((f) => readFileSync(join(root, f), 'utf8').split('\n').some((l) => /systemMessage/.test(l) && !/^\s*(#|\/\/|\*)/.test(l)));
  assert.deepEqual(offenders, []);
});
