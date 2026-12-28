// #8665 (ejer 24/12): naar Railway har overset et merge, giver toget KUN besked. Sessionen faar
// linjen fra merge-vagten, og samlelisten #9056 faar een kommentar. Discord bruges ikke (#9031).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { RAILWAY_ENVIRONMENT, fetchDeployGap, run } from './merge-autotrain.mjs';
import { DEPLOY_GRACE_MS, DIGEST_ISSUE, REASON, hookLines, nextMissedDeploy, runMergeGuard } from './merge-guard.mjs';

const FROM = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const NEWER = 'c'.repeat(40);
const gap = (over = {}) => ({ from: FROM, head: HEAD, ...over });
const T0 = new Date('2026-12-28T01:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60_000);
const DUE = DEPLOY_GRACE_MS / 60_000;

const base = mkdtempSync(join(tmpdir(), 'guard-deploy-'));
let files = 0;
const tempFile = () => join(base, `f${files++}.json`);
after(() => {
  for (const f of readdirSync(base)) unlinkSync(join(base, f));
  rmdirSync(base);
});

// En vagt-koersel ad gangen mod samme tilstandsfil; alle gh-kald opsamles.
const guardRuns = (file = tempFile()) => {
  const calls = [];
  const go = (deployGap, min, { dryRun = false, ok = true } = {}) => runMergeGuard({
    evaluations: [], repo: 'o/r', repoRoot: base, file, now: at(min), dryRun, deployGap,
    gh: (args) => { calls.push(args); return { status: ok ? 0 : 1, stdout: '' }; },
  }).state;
  return { file, calls, go, saved: () => JSON.parse(readFileSync(file, 'utf8')) };
};

describe('merge-vagt: Railway har overset en serveraendring (#8665)', () => {
  it('fetchDeployGap: beviset er Railways nyeste deployment mod main; tvivl er ukendt, ikke "i orden"', () => {
    const ask = ({ rows = [{ sha: FROM }], diff, fail = '' }) => {
      const paths = [];
      const gh = ([, path]) => {
        paths.push(path);
        if (fail && path.includes(fail)) return { status: 1, stdout: '' };
        return { status: 0, stdout: JSON.stringify(path.includes('/compare/') ? diff : rows) };
      };
      return { result: fetchDeployGap({ repo: 'o/r', gh }), paths };
    };
    const diff = (...names) => ({ files: names.map((filename) => ({ filename })), commits: [{ sha: NEWER }, { sha: HEAD }] });
    const docs = Array(300).fill('docs/a.md');
    const found = ask({ diff: diff('docs/NOW.md', 'backend/server.js') });
    assert.deepEqual(found.result, gap(), 'et senere docs-commit skjuler ikke aendringen');
    assert.deepEqual(found.paths, [
      `repos/o/r/deployments?environment=${encodeURIComponent(RAILWAY_ENVIRONMENT)}&per_page=1`,
      `repos/o/r/compare/${FROM}...main`,
    ]);
    assert.equal(ask({ diff: diff('frontend/src/App.jsx', 'docs/NOW.md') }).result, false);
    const moved = { files: [{ filename: 'docs/old.js', previous_filename: 'backend/old.js' }], commits: [{ sha: HEAD }] };
    assert.deepEqual(ask({ diff: moved }).result, gap(), 'flyttet ud af backend');
    assert.equal(ask({ diff: { files: [], commits: [] } }).result, false, 'Railway har main');
    assert.equal(ask({ diff: diff(...docs) }).result, null, 'afkortet liste');
    assert.deepEqual(ask({ diff: diff(...docs.slice(1), 'backend/server.js') }).result, gap());
    assert.equal(ask({ diff: diff('backend/a.js'), fail: 'deployments' }).result, null);
    assert.equal(ask({ diff: diff('backend/a.js'), fail: 'compare' }).result, null);
    assert.equal(ask({ rows: [], diff: diff('backend/a.js') }).result, null);
  });

  it('nextMissedDeploy: uret bevares, til Railway beviseligt er med', () => {
    const first = nextMissedDeploy(null, gap(), T0);
    assert.deepEqual(first, { ...gap(), since: T0.toISOString(), digest: false });
    assert.equal(nextMissedDeploy(first, gap({ head: NEWER }), at(5)), first, 'main flytter sig: samme hul');
    assert.equal(nextMissedDeploy(first, null, at(5)), first, 'ukendt svar sletter ikke beskeden');
    assert.equal(nextMissedDeploy(first, false, at(5)), null, 'Railway er med');
    assert.equal(nextMissedDeploy(first, gap({ from: NEWER }), at(5)).since, at(5).toISOString(), 'nyt hul, nyt ur');
    assert.equal(nextMissedDeploy(null, null, T0), null);
  });

  it('een kommentar paa samlelisten, foerst efter fristen; en fejlet proeves igen', () => {
    const { calls, go, saved } = guardRuns();
    assert.deepEqual([go(gap(), 0).alerts, go(gap(), DUE - 1).alerts, calls], [[], [], []], 'et almindeligt deploy er tavst');
    assert.equal(go(gap(), DUE, { ok: false }).alerts.length, 1);
    assert.equal(saved().deployMissed.digest, false);
    for (const [g, min] of [[gap(), DUE + 5], [null, DUE + 10], [gap({ head: NEWER }), DUE + 15]]) assert.equal(go(g, min).alerts.length, 1);
    assert.equal(calls.length, 2, 'een fejlet, een sendt, derefter tavs, ogsaa efter en gh-fejl');
    const body = calls[1].at(-1);
    assert.deepEqual(calls[1].slice(0, -1), ['issue', 'comment', String(DIGEST_ISSUE), '--repo', 'o/r', '--body']);
    assert.equal(DIGEST_ISSUE, 9056);
    assert.match(body, /^<!-- owner-alert-digest -->\n.*bbbbbbb/);
    assert.match(body, /ejerens ja/);
    assert.deepEqual(go(false, DUE + 20).alerts, []);
    assert.equal(saved().deployMissed, undefined, 'vaek, naar Railway er med');
  });

  it('dry-run skriver intet, og kan kvitteringen ikke gemmes, skrives der heller ingen kommentar', () => {
    const { file, calls, go, saved } = guardRuns();
    go(gap(), 0);
    go(gap(), DUE, { dryRun: true });
    assert.deepEqual([calls, saved().updatedAt], [[], T0.toISOString()]);
    const tmp = `${file}.${process.pid}.tmp`; // en mappe paa kladdefilens plads: skrivningen fejler
    mkdirSync(tmp);
    go(gap(), DUE);
    rmdirSync(tmp);
    assert.deepEqual([calls, saved().deployMissed.digest], [[], false]);
    go(gap(), DUE + 5);
    assert.equal(calls.length, 1, 'proeves igen, naar filen kan skrives');
  });

  it('merge-sessionen faar linjen uden opslag; andre kun, hvis ingen merge-session koerer', () => {
    const { go, saved } = guardRuns();
    go(gap(), 0);
    go(gap(), DUE);
    const state = saved();
    assert.equal(state.alerts[0].reason, REASON.DEPLOY_MISSED);
    const lookup = () => { throw new Error('der er ingen PR at slaa op'); };
    const lines = (viewer, seen) => hookLines(state, { now: at(DUE + 1), viewer, seen, lookup });
    const merge = { sessionId: 'm', mergeSessions: ['m'] };
    const [line, ...rest] = lines(merge);
    assert.deepEqual(rest, []);
    const [key, text] = line.split('\t');
    assert.match(text, /nyeste udlaegning er aaaaaaa, men main \(bbbbbbb\)/);
    assert.match(text, /kun ud igen efter ejerens ja/);
    assert.doesNotMatch(line, /undefined|null|NaN/);
    assert.deepEqual(lines(merge, new Set([key])), [], 'een gang pr. session');
    assert.deepEqual(lines({ sessionId: 'x', branch: 'fix/a', mergeSessions: ['m'] }), []);
    assert.equal(lines({ sessionId: 'x', branch: 'fix/a', mergeSessions: [] }).length, 1);
  });

  it('toget spoerger i hver koersel, ogsaa naar det ikke er laast, og CLI\'en bruger det rigtige opslag', async () => {
    const seen = [];
    await run({
      argv: [], now: T0, repoRoot: base, blockFile: tempFile(), out: () => {}, readMarker: () => null, evaluate: () => [],
      findGap: ({ repo }) => { assert.ok(repo); return gap(); }, guard: ({ deployGap }) => { seen.push(deployGap); },
      notifyStalls: () => {}, requestReviews: () => {}, runQueue: () => { throw new Error('maa ikke kaldes'); },
    });
    assert.deepEqual(seen, [gap()]);
    assert.match(readFileSync(new URL('./merge-autotrain.mjs', import.meta.url), 'utf8'), /await run\(\{ findGap: fetchDeployGap \}\);/);
  });
});
