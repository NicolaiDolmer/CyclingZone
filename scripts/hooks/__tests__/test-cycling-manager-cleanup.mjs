// Prøver for SessionStart-oprydningen scripts/hooks/cycling-manager-cleanup.sh (#8240).
//
// Hooken blev omskrevet til samlede git-opslag (een worktree-liste, een
// --merged-liste, een `git branch -D`) i stedet for 3-4 git-processer pr. gren.
// Prøverne laaser de samme filtre fast i et engangs-repo i temp-mappen:
// flettede feature-grene uden worktree slettes; alt andet bliver staaende.
// Grenen med merged claude/*-worktree under .claude/worktrees roeres ikke her
// (den sti kalder pwsh + OneDrive-arkiv); aktivitets-vagten dækkes af et nyt
// claude-worktree der skal blive staaende.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, readdirSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const hook = join(root, 'scripts/hooks/cycling-manager-cleanup.sh');
const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim();
const bash = process.platform === 'win32' ? join(resolve(execPath, '../../..'), 'bin', 'bash.exe') : 'bash';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
const commit = (cwd, file, msg) => { writeFileSync(join(cwd, file), msg); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', msg); };
const branches = (cwd) => git(cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').filter(Boolean).sort();
// Fast referencetid (regel 16): alt i repoet er gammelt i forhold til den, undtagen det proeven selv daterer.
const NOW_EPOCH = 1893456000; // 2030-01-01T00:00:00Z
const recent = new Date((NOW_EPOCH - 60) * 1000);
const old = new Date((NOW_EPOCH - 3 * 3600) * 1000);
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
// Arkiv og sessionsliste ligger ved siden af repoet, aldrig i OneDrive eller ~/.claude.
const runHook = (cwd, env = {}) => spawnSync(bash, ['--noprofile', '--norc', hook], { cwd, encoding: 'utf8', input: '{}', env: { ...process.env, CZ_WORKTREE_ARCHIVE_ROOT: join(cwd, '../archive'), CZ_CLAUDE_SESSIONS_DIR: join(cwd, '../sessions'), CZ_CLEANUP_NOW_EPOCH: String(NOW_EPOCH), ...env } });
const lockOf = (repo, name) => { const f = join(repo, '.git/worktrees', name, 'locked'); return existsSync(f) ? readFileSync(f, 'utf8') : null; };
const cleanupLog = (repo) => readFileSync(join(repo, '.claude/run/worktree-cleanup.log'), 'utf8');

// Engangs-repo med origin hvis sti indeholder repo-navnet (hookens fjernsikring).
function setup(originName) {
  const base = mkdtempSync(join(tmpdir(), 'cm-cleanup-'));
  const origin = join(base, `${originName}.git`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const repo = join(base, 'repo');
  execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
  git(repo, 'checkout', '-q', '-b', 'main');
  commit(repo, 'a.txt', 'one');
  commit(repo, 'b.txt', 'two');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  // Flettede grene (peger paa en commit paa main).
  for (const b of ['fix/merged', 'chore/merged', 'investigate/merged', 'docs/in-lane', 'claude/active']) git(repo, 'branch', b, 'main~1');
  // Ufflettet gren.
  git(repo, 'checkout', '-q', '-b', 'feat/unmerged');
  commit(repo, 'c.txt', 'three');
  git(repo, 'checkout', '-q', 'main');
  // Lane-worktree uden for repoet paa en flettet gren -> grenen skal bevares.
  git(repo, 'worktree', 'add', '-q', join(base, 'lane'), 'docs/in-lane');
  // Nyt (aktivt) claude-worktree under .claude/worktrees -> skal bevares.
  mkdirSync(join(repo, '.claude/worktrees'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', join(repo, '.claude/worktrees/active'), 'claude/active');
  // Forældreløs mappe uden .git -> skal ryddes.
  mkdirSync(join(repo, '.claude/worktrees/orphan/x'), { recursive: true });
  writeFileSync(join(repo, '.claude/worktrees/orphan/x/f'), 'x');
  utimesSync(join(repo, '.claude/worktrees/active'), recent, recent);
  // Hooken dot-sourcer arkiv-biblioteket fra repoets egen scripts-mappe.
  mkdirSync(join(repo, 'scripts/lib'), { recursive: true });
  for (const f of ['scripts/lib/archive-worktree-unversioned.ps1', 'scripts/lib/balance-internals.ps1', 'scripts/close-out-cleanup-junctions.ps1']) copyFileSync(join(root, f), join(repo, f));
  // origin/main rykker frem fra en anden klon -> lokal main skal fast-forwardes.
  const other = join(base, 'other');
  execFileSync('git', ['clone', '-q', origin, other], { stdio: 'ignore' });
  commit(other, 'd.txt', 'four');
  git(other, 'push', '-q', 'origin', 'main');
  return { base, repo, originHead: git(other, 'rev-parse', 'HEAD') };
}

test('CyclingZone-repo: kun flettede feature-grene uden worktree slettes, orphan arkiveres og ryddes, main fast-forwardes', { skip: !hasPwsh }, () => {
  const { base, repo, originHead } = setup('CyclingZone-origin');
  try {
    const res = runHook(repo);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(branches(repo), ['claude/active', 'docs/in-lane', 'feat/unmerged', 'investigate/merged', 'main']);
    assert.equal(existsSync(join(repo, '.claude/worktrees/orphan')), false, 'orphan-mappen skal vaere ryddet');
    assert.equal(existsSync(join(repo, '.claude/worktrees/active')), true, 'aktivt claude-worktree skal bevares');
    assert.equal(git(repo, 'rev-parse', 'main'), originHead, 'main skal vaere fast-forwardet til origin/main');
    const [day] = readdirSync(join(base, 'archive'));
    const [saved] = readdirSync(join(base, 'archive', day));
    assert.match(saved, /^orphan-/, 'indholdet skal vaere arkiveret foer sletning');
    assert.equal(existsSync(join(base, 'archive', day, saved, 'files.zip')), true);
    // Ingen besked i samtalen (#8331), kun een linje i den lokale log.
    assert.equal(res.stdout, '');
    assert.match(cleanupLog(repo), /ryddet: 0 worktree\(s\), 1 mappe\(r\), 2 gren\(e\)\n$/);
    // Anden koersel: intet tilbage at rydde -> ingen ny linje.
    const again = runHook(repo);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, '');
    assert.equal(cleanupLog(repo).trim().split('\n').length, 1);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('fremmed repo (origin uden CyclingZone i navnet) roeres ikke', () => {
  const { base, repo } = setup('some-other-project');
  try {
    const before = branches(repo);
    const res = runHook(repo);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '');
    assert.deepEqual(branches(repo), before);
    assert.equal(existsSync(join(repo, '.claude/worktrees/orphan')), true);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('uden for et git-repo: exit 0 og ingen output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-cleanup-nogit-'));
  try {
    const res = runHook(dir);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Samlet pwsh-fjernelse (#8246/#8269): to flettede, gamle claude/*-worktrees; det foerste
// er laast (fjernelsen fejler, det skal blive), det andet har en apostrof i stien (ps_q)
// og skal fjernes. Svaret er kandidatens indeks, saa et forkert indeks ville ramme det
// forkerte worktree/gren.
test('samlet pwsh-fjernelse: indeks-mapping og apostrof i sti', { skip: !hasPwsh }, () => {
  const { base, repo } = setup('CyclingZone-origin');
  try {
    const locked = join(repo, '.claude/worktrees/a-locked');
    const quoted = join(repo, ".claude/worktrees/b-o'quote");
    git(repo, 'branch', 'claude/locked', 'main~1');
    git(repo, 'branch', 'claude/quoted', 'main~1');
    git(repo, 'worktree', 'add', '-q', locked, 'claude/locked');
    git(repo, 'worktree', 'add', '-q', quoted, 'claude/quoted');
    git(repo, 'worktree', 'lock', locked);
    utimesSync(locked, old, old);
    utimesSync(quoted, old, old);
    const res = runHook(repo);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(existsSync(quoted), false, 'worktree med apostrof skal vaere fjernet');
    assert.equal(existsSync(locked), true, 'laast worktree skal blive');
    assert.equal(readdirSync(join(base, 'archive'), { recursive: true }).some((p) => p.includes('a-locked')), false, 'et laast worktree arkiveres ikke igen og igen');
    const bs = branches(repo);
    assert.equal(bs.includes('claude/quoted'), false, 'grenen for det fjernede worktree skal vaere slettet');
    assert.equal(bs.includes('claude/locked'), true, 'grenen for det beholdte worktree skal blive');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// 22/12: hooken toemte det worktree, en levende session arbejdede i, fordi grenen var ny
// og dermed "flettet". Baade worktrees og mapper uden .git skal nu blive staaende, uden besked.
test('en levende session i mappen: worktree og orphan roeres ikke, og der vises intet', { skip: !hasPwsh }, () => {
  const { base, repo } = setup('CyclingZone-origin');
  try {
    const live = join(repo, '.claude/worktrees/live');
    const orphan = join(repo, '.claude/worktrees/orphan');
    git(repo, 'branch', 'claude/live', 'main~1');
    git(repo, 'worktree', 'add', '-q', live, 'claude/live');
    utimesSync(live, old, old);
    mkdirSync(join(base, 'sessions'));
    for (const [pid, cwd] of [[process.pid, live], [process.ppid, join(orphan, 'x')]]) writeFileSync(join(base, 'sessions', `${pid}.json`), JSON.stringify({ pid, cwd }));
    // 22-23/12 blev 6 af 10 koersler afbrudt efter 10 s, og hentningen er det langsomme. Origins
    // upload-pack koerer under hentningen og kopierer laasen, som skal vaere sat FOER den.
    const p = (...s) => join(base, ...s).replaceAll('\\', '/');
    git(repo, 'config', 'remote.origin.uploadpack', `echo ja > '${p('hentet')}'; cp '${p('repo/.git/worktrees/live/locked')}' '${p('laas-under-hentning')}'; git-upload-pack`);
    const res = runHook(repo);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '');
    assert.equal(existsSync(p('hentet')), true, 'proeven skal faktisk have set hentningen');
    assert.equal(existsSync(p('laas-under-hentning')), true, 'laasen manglede, da hentningen gik i gang');
    assert.equal(existsSync(join(live, 'a.txt')), true, 'sessionens worktree skal vaere uroert');
    assert.match(lockOf(repo, 'live') ?? '', /^cz-session/, 'mappen skal vaere laast, saa gamle kopier af hooken ogsaa lader den vaere');
    assert.equal(lockOf(repo, 'active'), null, 'en mappe uden session laases ikke');
    assert.equal(branches(repo).includes('claude/live'), true);
    assert.equal(existsSync(join(orphan, 'x/f')), true, 'mappen med en session skal vaere uroert');
    assert.equal(existsSync(join(base, 'archive')), false, 'intet skal vaere arkiveret');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('sessionen er slut: laasen fjernes, og mappen ryddes i samme koersel', { skip: !hasPwsh }, () => {
  const { base, repo } = setup('CyclingZone-origin');
  try {
    const done = join(repo, '.claude/worktrees/done');
    git(repo, 'branch', 'claude/done', 'main~1');
    git(repo, 'worktree', 'add', '-q', done, 'claude/done');
    git(repo, 'worktree', 'lock', '--reason', 'cz-session: proeve', done);
    utimesSync(done, old, old);
    mkdirSync(join(base, 'sessions'));
    const res = runHook(repo);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(existsSync(done), false);
    assert.equal(branches(repo).includes('claude/done'), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// Et tag ved navn "origin/main" maa aldrig vinde over remote-branchen.
test('tag ved navn origin/main forvirrer ikke hooken', () => {
  const { base, repo, originHead } = setup('CyclingZone-origin');
  try {
    git(repo, 'tag', 'origin/main', git(repo, 'rev-parse', 'feat/unmerged'));
    const res = runHook(repo);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(git(repo, 'rev-parse', 'main'), originHead, 'main skal fast-forwardes til remote-branchen, ikke til tagget');
    assert.equal(branches(repo).includes('feat/unmerged'), true);
    assert.equal(branches(repo).includes('fix/merged'), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('logfilen i temp-mappen ryddes efter koerslen', () => {
  const { base, repo } = setup('CyclingZone-origin');
  const tmp = join(base, 'tmpdir');
  mkdirSync(tmp);
  try {
    const res = runHook(repo, { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(readdirSync(tmp), [], 'mktemp-logfilen skal vaere slettet');
  } finally { rmSync(base, { recursive: true, force: true }); }
});
