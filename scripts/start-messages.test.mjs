// Startbeskeder kommer ved start, ikke midt i en samtale, og close-out overtager de
// to ugentlige opgaver (#8331).
//
// Tests: node --test scripts/start-messages.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/[\\/]$/, '');
const BASH = process.platform === 'win32' && existsSync('C:/Program Files/Git/bin/bash.exe') ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const posix = (p) => p.replaceAll('\\', '/');
const tmp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'start-messages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const start = (source) => JSON.stringify({ hook_event_name: 'SessionStart', ...(source ? { source } : {}) });
const hook = (script, source, { cwd = ROOT, env = {} } = {}) => {
  const res = spawnSync(BASH, [posix(join(ROOT, script))], { cwd, input: start(source), encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
};
const FILTER = `. "${posix(ROOT)}/scripts/hooks/lib/hook-source.sh"; hook_started_by_compact`;

test('kun source=compact tæller som forkortelse', () => {
  const run = (input) => spawnSync(BASH, ['-c', FILTER], { input, encoding: 'utf8' }).status;
  assert.equal(run('{"source":"compact"}'), 0);
  assert.equal(run('{\r\n  "source" : "compact"\r\n}'), 0);
  for (const input of [start('startup'), start('resume'), start('clear'), start(), '', 'ikke json', '{"prompt":"compact"}']) {
    assert.equal(run(input), 1, input);
  }
});

test('en stdin, der aldrig lukkes, holder ikke starten', async () => {
  const child = spawn(BASH, ['-c', FILTER], { stdio: ['pipe', 'ignore', 'ignore'] });
  const guard = setTimeout(() => child.kill(), 15_000);
  const code = await new Promise((done) => child.on('exit', done));
  clearTimeout(guard);
  child.stdin.destroy();
  assert.equal(code, 1);
});

// En ny startbesked i settings.json skal bruge filteret, eller staa her med en grund.
const ALWAYS = {
  'scripts/hooks/set-active-sessions.sh': 'advarslen om andre sessioner skal overleve en forkortelse',
  'scripts/hooks/setup-worktree-if-needed.sh': 'tavs, og deles med PreToolUse',
};
test('alle startbeskeder bruger filteret; advarslen om andre sessioner gør ikke', () => {
  const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8'));
  const scripts = settings.hooks.SessionStart.flatMap((g) => g.hooks).map((h) => /\$CLAUDE_PROJECT_DIR\/([^"]+)"/.exec(h.command)?.[1]);
  assert.ok(scripts.length > 0 && scripts.every(Boolean));
  // De to sidste kaldes fra de user-level hooks (scripts/install-user-hooks.ps1).
  for (const script of [...scripts, 'scripts/check-stale-branches.sh', 'scripts/hooks/cycling-manager-cleanup.sh']) {
    const uses = /^hook_started_by_compact && exit 0\r?$/m.test(readFileSync(join(ROOT, script), 'utf8'));
    assert.equal(uses, !ALWAYS[script], script);
  }
});

test('GitHub-beskederne slår kun op ved start', (t) => {
  const dir = tmp(t);
  const calls = join(dir, 'calls.txt');
  writeFileSync(join(dir, 'gh'), `#!/bin/bash\necho kald >> "${posix(calls)}"\necho 7\n`, { mode: 0o755 });
  const env = { PATH: `${dir}${delimiter}${process.env.PATH}` };
  for (const script of ['scripts/hooks/session-issue-flow.sh', 'scripts/hooks/session-owner-alert-digest.sh']) {
    writeFileSync(calls, '');
    assert.equal(hook(script, 'compact', { env }), '', script);
    assert.equal(readFileSync(calls, 'utf8'), '', `${script} kaldte gh ved forkortelse`);
    assert.notEqual(hook(script, 'startup', { env }), '', script);
    assert.match(readFileSync(calls, 'utf8'), /kald/, script);
  }
});

test('gamle grene giver én linje og intet sletteforslag', (t) => {
  const dir = tmp(t);
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
  const [origin, repo] = [join(dir, 'origin.git'), join(dir, 'repo')];
  const old = ['feat/a', 'feat/b', 'feat/c'];
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', repo);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'start');
  for (const b of old) git(repo, 'branch', b);
  git(repo, 'push', '-q', '-u', 'origin', 'main', ...old);
  git(repo, 'push', '-q', 'origin', '--delete', ...old);
  const out = hook('scripts/check-stale-branches.sh', 'startup', { cwd: repo });
  assert.match(out, /^3 lokale grene [^\n]+\n$/);
  assert.doesNotMatch(out, /branch -D/);
  assert.equal(hook('scripts/check-stale-branches.sh', 'compact', { cwd: repo }), '');
});

test('ingen ugentlige opgaver er aktive, og de gamle ligger i arkivet', (t) => {
  assert.deepEqual(readdirSync(join(ROOT, 'scripts/scheduled-tasks')).filter((f) => f.endsWith('.json')), []);
  for (const f of ['weekly-memory-audit', 'worktree-cleanup-weekly']) {
    assert.ok(existsSync(join(ROOT, `scripts/scheduled-tasks/arkiv/${f}.json`)), f);
    assert.ok(existsSync(join(ROOT, `scripts/scheduled-tasks/arkiv/${f}-prompt.md`)), f);
  }
  const home = tmp(t);
  const script = 'scripts/hooks/ensure-scheduled-tasks.sh';
  assert.equal(hook(script, 'startup', { env: { HOME: posix(home) } }), '');

  // Hooken virker stadig, hvis ejeren en dag siger ja til en ny opgave.
  const tasks = join(home, 'tasks');
  mkdirSync(tasks);
  writeFileSync(join(tasks, 'x.json'), '{\n  "taskId": "ny-opgave",\n  "description": "d"\n}\n');
  const env = { HOME: posix(home), CZ_SCHEDULED_TASKS_DIR: posix(tasks) };
  assert.match(hook(script, 'startup', { env }), /ny-opgave/);
  assert.equal(hook(script, 'compact', { env }), '');
});

test('hukommelsestjekket: lokalt målepunkt, vækst og dubletter', (t) => {
  const dir = tmp(t);
  const memory = join(dir, 'memory');
  const baseline = join(dir, 'sub', 'baseline.json');
  mkdirSync(memory);
  const env = { ...process.env, CZ_MEMORY_DIR: memory, CZ_MEMORY_BASELINE: baseline, CZ_MEMORY_NOW: '2026-01-05T12:00:00.000Z' };
  const growth = () => JSON.parse(execFileSync(process.execPath, [join(ROOT, 'scripts/audit-memory-dir.mjs'), '--growth'], { env, encoding: 'utf8' }));
  const note = (name, description, size) => writeFileSync(join(memory, name), `---\nname: ${name}\ndescription: ${description}\n---\n${'x'.repeat(size)}\n`);

  assert.equal(growth().growthPct, null);
  assert.equal(existsSync(baseline), false, 'en tom mappe må ikke blive målepunkt');

  note('a.md', 'holdets trøjer og farver', 4000);
  assert.equal(growth().growthPct, null);
  const first = readFileSync(baseline, 'utf8');
  assert.equal(JSON.parse(first).timestamp, env.CZ_MEMORY_NOW);

  env.CZ_MEMORY_NOW = '2026-01-12T11:59:59.000Z';
  note('b.md', 'noget helt andet om vejret i juli', 1000);
  const grown = growth();
  assert.ok(grown.growthPct > 10, String(grown.growthPct));
  assert.deepEqual(grown.duplicates, []);
  assert.equal(readFileSync(baseline, 'utf8'), first, 'et nyt målepunkt samme uge ville skjule langsom vækst');

  env.CZ_MEMORY_NOW = '2026-01-12T12:00:00.000Z';
  assert.ok(growth().growthPct > 10, 'meldes en gang til, når målepunktet er en uge gammelt');
  assert.equal(growth().growthPct, 0, 'derefter måles fra det nye punkt');

  note('c.md', 'holdets trøjer og farver', 10);
  assert.equal(growth().duplicates.length, 1);

  writeFileSync(baseline, 'ødelagt');
  assert.equal(growth().growthPct, null);
});

test('gamle samtaler tælles og røres aldrig', { skip: process.platform !== 'win32' && 'Windows-stier' }, (t) => {
  const dir = tmp(t);
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  // Git skriver den fulde sti; mappen med samtaler skal hedde det samme.
  const live = execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n')[0].slice('worktree '.length).trim().replaceAll('/', '\\');
  const old = join(dir, '.claude', 'projects', `${live.replace(/[:\\/.]/g, '-')}--claude-worktrees-gammel`);
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'samtale.jsonl'), '{}');
  const run = (...args) => spawnSync('pwsh', ['-NoProfile', '-File', join(ROOT, 'scripts/prune-stale-project-dirs.ps1'), '-RepoRoot', live, ...args], { env: { ...process.env, USERPROFILE: dir }, encoding: 'utf8' });
  const count = run('-CountOnly');
  assert.equal(count.status, 0, count.stderr);
  assert.match(count.stdout, /^\s*1 mapper med samtaler/);
  assert.notEqual(run('-CountOnly', '-Execute').status, 0);
  assert.ok(existsSync(join(old, 'samtale.jsonl')));
  assert.match(readFileSync(join(ROOT, 'scripts/close-out-cleanup.ps1'), 'utf8'), /prune-stale-project-dirs\.ps1"\) -CountOnly/);
});
