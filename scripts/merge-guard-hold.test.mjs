// Merge-vagten og maerket `hold` (#8331, ejer 23/12). De seks punkter fra issuet:
// 1 egen aarsag, 2 "kan fortsaette nu", 3 uden grund efter 24 t, 4 rette modtager,
// 5 status lige foer visning. Roede checks, konflikt og manglende review er uaendret
// og proeves i merge-autotrain.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluatePr } from './merge-autotrain.mjs';
import {
  HOLD_REASON_GRACE_MS,
  LIVE_LOOKUP_TIMEOUT_MS,
  REASON,
  fetchLive,
  fetchWaitState,
  guardFindings,
  holdOf,
  hookLines,
  liveMergeSessions,
  nextGuardState,
  runMergeGuard,
  stillCurrent,
  visibleAlerts,
} from './merge-guard.mjs';
import { dueStallComments } from './merge-stall-comment.mjs';

const OWNER = 'ejeren';
const HEAD = 'a'.repeat(40);
const T0 = '2026-11-20T10:00:00Z';
const T1 = '2026-11-20T10:20:00Z';
const HOLD = { labels: [{ name: 'hold' }] };
const ASK_OWNER = /[Ss]poerg ejeren/;

const comment = (body, login = OWNER) => ({ author: { login }, body });
const line = (text, login) => comment(`note <!-- hold: ${text} -->`, login);
const marker = comment(`merge <!-- merge-autotrain: ejer-merge sha=${HEAD} -->`);

// En PR paa hold med ejerens markoer, vurderet af toget.
const held = (...comments) => evaluatePr({
  number: 8315, title: 'fix: noget', headRefOid: HEAD, headRefName: 'fix/a', baseRefName: 'main',
  isDraft: false, mergeable: 'MERGEABLE', ...HOLD, comments: [marker, ...comments],
}, { ownerLogin: OWNER });
const find = (e, waits) => guardFindings({ evaluations: [e], waits, now: new Date(T0) })[0];
const runs = (finding, times) => times.reduce(
  (s, now) => nextGuardState(s, [finding], { now: new Date(now), openNumbers: [finding.pr] }), null);

const base = mkdtempSync(join(tmpdir(), 'guard-hold-'));
after(() => rmSync(base, { recursive: true, force: true }));
const tempDir = () => mkdtempSync(join(base, 't-'));

describe('merge-vagt: PR paa hold', () => {
  it('holdOf: seneste linje fra ejeren gaelder; andres linjer og PR uden maerket taeller ikke', () => {
    assert.equal(holdOf({ number: 1, comments: [line('venter paa #7')] }, OWNER), null);
    const p = { number: 1, ...HOLD, author: { login: OWNER }, body: '<!-- hold: venter paa #5 -->' };
    assert.deepEqual(holdOf(p, OWNER).waitsFor, [5]);
    assert.deepEqual(holdOf({ ...p, comments: [line('venter paa #7 og #8, ikke #1')] }, OWNER).waitsFor, [7, 8]);
    assert.deepEqual(holdOf({ ...p, comments: [line('venter paa #7', 'someone')] }, OWNER).waitsFor, [5]);
    assert.deepEqual(holdOf({ ...p, comments: [line('venter paa https://github.com/o/r/pull/7 og /issues/8')] }, OWNER).waitsFor, [7, 8]);
    assert.equal(holdOf({ ...p, author: { login: 'someone' } }, OWNER).text, '');
  });

  it('1: hold med grund giver aldrig alert og heller ingen stilstandskommentar', () => {
    const e = held(line('venter paa #7'));
    assert.equal(e.branch, 'fix/a');
    const f = find(e, { 7: 'open' });
    assert.equal(f.reason, REASON.HOLD);
    assert.deepEqual(runs(f, [T0, T1, '2026-11-25T10:00:00Z']).alerts, []);
    assert.equal(find(e, { 7: null }).reason, REASON.HOLD, 'ukendt status: vent');
    const later = { seen: { 8315: { headSha: HEAD, since: T0 } }, now: new Date('2026-11-25T10:00:00Z') };
    assert.deepEqual(dueStallComments([e], later).notices, []);
    assert.equal(dueStallComments([{ ...e, hold: null }], later).notices.length, 1);
  });

  it('2: alt, den venter paa, er faerdigt: "kan fortsaette nu" ved foerste koersel', () => {
    const e = held(line('venter paa #7 og #8'));
    assert.equal(find(e, { 7: 'done', 8: 'open' }).reason, REASON.HOLD);
    const s = runs(find(e, { 7: 'done', 8: 'done' }), [T0]);
    assert.equal(s.alerts[0].reason, REASON.HOLD_READY);
    const [text] = hookLines(s, { now: new Date(T0) });
    assert.match(text, /kan fortsaette nu: #7, #8 er faerdig/);
    assert.doesNotMatch(text, ASK_OWNER);
    assert.equal(runs(find(e, { 7: 'done', 8: 'closed' }), [T0]).alerts[0].reason, REASON.HOLD_CLOSED);
  });

  it('3: uden begrundelse meldes foerst efter 24 timer', () => {
    const f = find(held());
    assert.equal(f.reason, REASON.HOLD_NO_REASON);
    const later = (ms) => new Date(Date.parse(T0) + ms).toISOString();
    assert.deepEqual(runs(f, [T0, T1, later(HOLD_REASON_GRACE_MS - 1)]).alerts, []);
    const s = runs(f, [T0, later(HOLD_REASON_GRACE_MS)]);
    assert.equal(s.alerts[0].reason, REASON.HOLD_NO_REASON);
    assert.doesNotMatch(hookLines(s, { now: new Date(s.updatedAt) })[0], ASK_OWNER);
    assert.equal(find(held(line('venter paa #7')), { 7: 'missing' }).reason, REASON.HOLD_NO_REASON);
  });

  it('fetchWaitState: PR og issue; lukket uden merge er ikke faerdig; fejl = ukendt', () => {
    const state = (stdout, status = 0, stderr = '') => fetchWaitState({ repo: 'o/r', number: 7, gh: () => ({ status, stdout, stderr }) });
    assert.equal(state('open,true,false\n'), 'open');
    assert.equal(state('closed,true,true\n'), 'done');
    assert.equal(state('closed,true,false\n'), 'closed');
    assert.equal(state('closed,false,false\n'), 'done');
    assert.equal(state('', 1, 'gh: Not Found (HTTP 404)'), 'missing');
    assert.equal(state('', 1, 'gh: This issue was deleted (HTTP 410)'), 'missing');
    assert.equal(state('', 1, 'HTTP 502'), null);
  });

  it('runMergeGuard slaar op, hvad PR\'en venter paa, og gemmer repo og gren', () => {
    const gh = (args) => { assert.match(args[1], /issues\/7$/); return { status: 0, stdout: 'closed,true,true\n', stderr: '' }; };
    const { state } = runMergeGuard({ evaluations: [held(line('venter paa #7'))], repo: 'o/r', now: new Date(T0), gh, file: join(tempDir(), 'g.json') });
    assert.equal(state.repo, 'o/r');
    assert.equal(state.alerts[0].reason, REASON.HOLD_READY);
    assert.equal(state.alerts[0].branch, 'fix/a');
  });
});

describe('merge-vagt: hvem ser linjen, og er den stadig sand', () => {
  it('4: kun merge-sessionen og PR\'ens egen gren; ukendt modtager = vis', () => {
    const alerts = [{ pr: 1, branch: 'fix/a' }, { pr: 2, branch: 'fix/b' }];
    const seenBy = (viewer) => visibleAlerts(alerts, viewer).map((a) => a.pr);
    assert.deepEqual(seenBy({ sessionId: 'm', branch: 'main', mergeSessions: ['m'] }), [1, 2]);
    assert.deepEqual(seenBy({ sessionId: 'x', branch: 'fix/b', mergeSessions: ['m'] }), [2]);
    assert.deepEqual(seenBy({ sessionId: 'x', branch: 'main', mergeSessions: ['m'] }), []);
    assert.deepEqual(seenBy({ sessionId: 'x', branch: '', mergeSessions: ['m'] }), []);
    assert.deepEqual(seenBy({ sessionId: 'x', branch: 'main', mergeSessions: [] }), [1, 2]);
    assert.deepEqual(seenBy({ sessionId: 'x', branch: 'main', mergeSessions: null }), [1, 2]);
    assert.deepEqual(seenBy({ sessionId: '', branch: 'main', mergeSessions: ['m'] }), [1, 2]);
  });

  it('liveMergeSessions: kun levende sessioner, hvis navn begynder med Merge', () => {
    const dir = tempDir();
    const put = (pid, name, sessionId) => writeFileSync(join(dir, `${pid}.json`), JSON.stringify({ pid, name, sessionId }));
    put(process.pid, 'Merge og til dørs', 'levende');
    put(99999999, 'Merge gammel', 'doed');
    put(process.ppid, 'Startbeskeder og merge-vagt', 'anden');
    writeFileSync(join(dir, '123.json'), '{halv');
    assert.deepEqual(liveMergeSessions(dir, Date.parse(T0)), ['levende']);
    assert.equal(liveMergeSessions(join(dir, 'findes-ikke'), Date.parse(T0)), null);
  });

  it('5: aktuel vises, uaktuel giver tom tekst, fejlet opslag vises som foer', () => {
    const s = runs({ pr: 8315, title: 'fix: noget', headSha: HEAD, reason: REASON.RED, detail: 'backend-tests' }, [T0, T1]);
    const show = (live, extra = {}) => hookLines(s, { now: new Date(T1), lookup: () => live, ...extra });
    const key = show({})[0].split('\t')[0];
    assert.match(show({ 8315: { state: 'OPEN', labels: [] } })[0], ASK_OWNER);
    for (const live of [{ state: 'MERGED', labels: [] }, { state: 'CLOSED', labels: [] }, { state: 'OPEN', labels: ['hold'] }]) {
      assert.deepEqual(show({ 8315: live }), [`${key}\t`]);
    }
    assert.match(show({})[0], ASK_OWNER, 'opslaget fejlede');
    // Kendte linjer slaas ikke op igen.
    const never = () => { throw new Error('maa ikke kaldes'); };
    assert.deepEqual(show({}, { seen: new Set([key]), lookup: never }), []);
    const ready = { reason: REASON.HOLD_READY };
    assert.equal(stillCurrent(ready, { state: 'OPEN', labels: ['hold'] }), true);
    assert.equal(stillCurrent(ready, { state: 'OPEN', labels: [] }), false, 'maerket er fjernet');
    assert.equal(stillCurrent({ reason: REASON.REOPEN_FAILED }, { state: 'CLOSED', labels: [] }), true);
    assert.equal(stillCurrent({ reason: REASON.REOPEN_FAILED }, { state: 'OPEN', labels: [] }), false);
  });

  it('fetchLive: eet kald med kort tidsgraense; fejl og timeout giver {}', () => {
    const calls = [];
    const answer = { data: { repository: { p1: { state: 'OPEN', labels: { nodes: [{ name: 'Hold' }] } }, p2: null } } };
    const gh = (args, opts) => { calls.push(opts); return { status: 0, stdout: JSON.stringify(answer), stderr: '' }; };
    assert.deepEqual(fetchLive({ repo: 'o/r', numbers: [1, 2], gh }), { 1: { state: 'OPEN', labels: ['hold'] } });
    assert.deepEqual(calls, [{ timeout: LIVE_LOOKUP_TIMEOUT_MS }]);
    assert.deepEqual(fetchLive({ repo: 'o/r', numbers: [1], gh: () => ({ status: 1, stdout: '', stderr: 'timeout' }) }), {});
    assert.deepEqual(fetchLive({ repo: undefined, numbers: [1], gh: () => { throw new Error('maa ikke kaldes'); } }), {});
  });

  it('hooken: fremmed session er tavs, egen gren ser linjen een gang, uaktuel linje huskes', () => {
    const dir = tempDir();
    assert.equal(spawnSync('git', ['init', '-q', '-b', 'fix/a'], { cwd: dir }).status, 0);
    const sessions = join(dir, 'sessions');
    mkdirSync(sessions);
    writeFileSync(join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, name: 'Merge og til dørs', sessionId: 'merge1' }));
    const file = join(dir, 'g.json');
    const live = join(dir, 'live.json');
    const put = (branch) => writeFileSync(file, JSON.stringify(
      runs({ pr: 9, title: 'x', branch, headSha: HEAD, reason: REASON.HOLD_READY, detail: '#7 er faerdig' }, [T0])));
    const setLive = (state) => writeFileSync(live, JSON.stringify({ 9: { state, labels: ['hold'] } }));
    const hook = fileURLToPath(new URL('./check-now-md.sh', import.meta.url)).replaceAll('\\', '/');
    const env = {
      ...process.env, HOME: dir, USERPROFILE: dir, MERGE_GUARD_FILE: file, MERGE_GUARD_LIVE_FILE: live,
      CZ_CLAUDE_SESSIONS_DIR: sessions, CHECK_NOW_MD_NOW_EPOCH: String(Date.parse(T0) / 1000),
    };
    const runHook = (id) => {
      const res = spawnSync('bash', [hook], { cwd: dir, input: JSON.stringify({ session_id: id }), encoding: 'utf8', env, timeout: 60_000 });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    };
    setLive('OPEN');
    put('fix/b');
    assert.doesNotMatch(runHook('fremmed'), /MERGE-VAGT/);
    assert.match(runHook('merge1'), /MERGE-VAGT: #9 .*kan fortsaette nu/);
    put('fix/a');
    assert.match(runHook('egen'), /MERGE-VAGT: #9 /);
    assert.doesNotMatch(runHook('egen'), /MERGE-VAGT/);
    setLive('MERGED');
    assert.doesNotMatch(runHook('sen'), /MERGE-VAGT/);
    setLive('OPEN');
    assert.doesNotMatch(runHook('sen'), /MERGE-VAGT/, 'noeglen er husket');
  });
});
