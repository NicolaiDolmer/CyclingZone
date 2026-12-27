// #8665 (ejer 24/12): naar Railway har overset et merge, giver toget KUN besked. Sessionen faar
// linjen fra merge-vagten, og samlelisten #9056 faar een kommentar. Discord bruges ikke (#9031).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { run } from './merge-autotrain.mjs';
import { DIGEST_ISSUE, REASON, hookLines, nextMissedDeploy, runMergeGuard } from './merge-guard.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const T0 = new Date('2026-12-28T01:00:00Z');
const T1 = new Date('2026-12-28T01:05:00Z');
const missed = (over = {}) => ({ action: 'missed', headSha: SHA, runId: 7, ...over });

const base = mkdtempSync(join(tmpdir(), 'guard-deploy-'));
let files = 0;
const tempFile = () => join(base, `f${files++}.json`);
after(() => {
  for (const f of readdirSync(base)) unlinkSync(join(base, f));
  rmdirSync(base);
});

// En vagt-koersel ad gangen mod samme tilstandsfil; alle gh-kald opsamles.
const guardRuns = () => {
  const file = tempFile();
  const calls = [];
  const go = (deploy, { now = T0, dryRun = false, ok = true } = {}) => runMergeGuard({
    evaluations: [], repo: 'o/r', repoRoot: base, file, now, dryRun, deploy,
    gh: (args) => { calls.push(args); return { status: ok ? 0 : 1, stdout: '' }; },
  });
  return { file, calls, go, saved: () => JSON.parse(readFileSync(file, 'utf8')) };
};

describe('merge-vagt: Railway har overset et merge (#8665)', () => {
  it('nextMissedDeploy: huskes, mens toget er laast, og glemmes naar Railway eller main er i orden', () => {
    const first = nextMissedDeploy(null, missed(), T0);
    assert.deepEqual(first, { headSha: SHA, runId: 7, since: T0.toISOString(), digest: false });
    const sent = { ...first, digest: true };
    assert.equal(nextMissedDeploy(sent, missed(), T1), sent, 'samme merge: tidspunkt og kvittering bevares');
    assert.equal(nextMissedDeploy(sent, { action: 'none', headSha: SHA }, T1), sent, 'Deploy verify koerer igen');
    assert.equal(nextMissedDeploy(sent, { action: 'none' }, T1), sent, 'ukendt svar sletter ikke beskeden');
    assert.equal(nextMissedDeploy(sent, { action: 'rerun', headSha: OTHER }, T1), sent, 'et nyt docs-commit loeser det ikke');
    assert.equal(nextMissedDeploy(sent, { action: 'rerun', headSha: SHA }, T1), null, 'Railway har den nu');
    assert.equal(nextMissedDeploy(sent, null, T1), null, 'laasen er haevet');
    assert.equal(nextMissedDeploy(sent, missed({ headSha: OTHER }), T1).digest, false, 'et nyt overset merge meldes igen');
    assert.equal(nextMissedDeploy(null, { action: 'rerun', headSha: SHA }, T1), null);
  });

  it('een kommentar paa samlelisten pr. overset merge; en fejlet proeves igen', () => {
    const { calls, go, saved } = guardRuns();
    go(missed(), { ok: false });
    assert.equal(saved().deployMissed.digest, false);
    go(missed(), { now: T1 });
    go(missed(), { now: T1 });
    assert.equal(calls.length, 2, 'een fejlet, een sendt, derefter tavs');
    const [cmd, sub, issue, repoFlag, repo, bodyFlag, body] = calls[1];
    assert.deepEqual([cmd, sub, issue, repoFlag, repo, bodyFlag], ['issue', 'comment', String(DIGEST_ISSUE), '--repo', 'o/r', '--body']);
    assert.equal(DIGEST_ISSUE, 9056);
    assert.match(body, /^<!-- owner-alert-digest -->\n/);
    assert.match(body, /aaaaaaa/);
    assert.match(body, /ejerens ja/);
  });

  it('dry-run og et deploy, der bare er langsomt, skriver intet', () => {
    const dry = guardRuns();
    dry.go(missed(), { dryRun: true });
    assert.deepEqual([dry.calls, existsSync(dry.file)], [[], false]);
    const slow = guardRuns();
    const { state } = slow.go({ action: 'rerun', headSha: SHA, runId: 7 });
    assert.deepEqual([slow.calls, state.alerts], [[], []]);
  });

  it('merge-sessionen faar linjen uden opslag; andre kun, hvis ingen merge-session koerer', () => {
    const { go, saved } = guardRuns();
    go(missed());
    const state = saved();
    assert.equal(state.alerts[0].reason, REASON.DEPLOY_MISSED);
    const lookup = () => { throw new Error('der er ingen PR at slaa op'); };
    const lines = (viewer, seen) => hookLines(state, { now: T1, viewer, seen, lookup });
    const [line, ...rest] = lines({ sessionId: 'm', mergeSessions: ['m'] });
    assert.deepEqual(rest, []);
    const [key, text] = line.split('\t');
    assert.match(text, /Railway har ikke registreret aaaaaaa/);
    assert.match(text, /kun efter ejerens ja/);
    assert.match(text, /run 7/);
    assert.doesNotMatch(line, /undefined|null|NaN/);
    assert.deepEqual(lines({ sessionId: 'm', mergeSessions: ['m'] }, new Set([key])), [], 'een gang pr. session');
    assert.deepEqual(lines({ sessionId: 'x', branch: 'fix/a', mergeSessions: ['m'] }), []);
    assert.equal(lines({ sessionId: 'x', branch: 'fix/a', mergeSessions: [] }).length, 1);
    go(null, { now: T1 });
    assert.deepEqual(saved().alerts, [], 'vaek, naar laasen er haevet');
  });

  it('toget giver vagten svaret, mens det er laast, og intet naar main er groen', async () => {
    const blockFile = tempFile();
    writeFileSync(blockFile, JSON.stringify({ pr: 61, exit: 75, at: T0.toISOString() }));
    const seen = [];
    const verified = { ok: false, reason: 'pending', deployState: 'pending', headSha: SHA, run: { id: 7 } };
    const opts = {
      argv: [], now: T0, repoRoot: base, blockFile, out: () => {}, readMarker: () => null, evaluate: () => [],
      checkMain: () => verified, healDeploy: () => 'missed', guard: ({ deploy }) => { seen.push(deploy); },
      notifyStalls: () => {}, requestReviews: () => {}, runQueue: () => { throw new Error('maa ikke kaldes'); },
    };
    assert.equal((await run(opts)).action, 'blocked');
    await run({ ...opts, healDeploy: () => { throw new Error('gh nede'); } });
    await run({ ...opts, checkMain: () => ({ ok: true, reason: 'groen' }) });
    assert.deepEqual(seen, [missed(), missed({ action: 'none' }), null]);
  });
});
