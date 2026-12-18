import assert from 'node:assert/strict';
import test from 'node:test';
import { readLatestPrChecks as readChecks } from './pr-checks.mjs';
import { gateJobName, TRUSTED_GATE_EVENT } from '../review-gate.mjs';

const repo = 'o/r';
const head = 'a'.repeat(40);
const job = (runId, jobId, name, bucket) => ({
  name, bucket, link: 'https://github.com/o/r/actions/runs/' + runId + '/job/' + jobId,
});
const run = (id, extra = {}) => ({
  id, workflow_id: 10, status: 'completed', event: 'pull_request', head_sha: head,
  head_branch: 'branch', head_repository: { id: 3 }, created_at: '2026-11-24T11:10:00Z',
  run_attempt: 1, ...extra,
});
const EVENTS_RE = /issues\/42\/events/;
const STATUSES_RE = /\/commits\/[0-9a-f]{40}\/statuses\?/;
const BRANCH_RE = /^repos\/o\/r\/branches\/main$/;
// Default: no review-gate status on HEAD and no branch protection. Tests that cover
// the gate or required contexts pass their own json.
const UNPROTECTED = { protection: { enabled: false } };
function readLatestPrChecks({ json, branch = UNPROTECTED, ...rest }) {
  return readChecks({ ...rest, json(args, options) {
    if (STATUSES_RE.test(args.at(-1))) return [[]];
    if (BRANCH_RE.test(args.at(-1))) return branch;
    return json(args, options);
  } });
}
function read(required, all, runs, events = []) {
  return readLatestPrChecks({repo, number:42, headSha:head, json(args) {
    if (args[0] === 'pr') return args.includes('--required') ? required : all;
    if (EVENTS_RE.test(args.at(-1))) return [events];
    assert.match(args.at(-1), /actions\/runs\?head_sha=/);
    return [{workflow_runs:runs}];
  }});
}

test('latest workflow run replaces the entire older run, including a differently named cancelled matrix', () => {
  const old = job(11, 1, 'backend-tests', 'cancel');
  const placeholder = job(11, 2, 'backend-test-shard ' + '$' + '{{ matrix.shard }}/3', 'fail');
  const fresh = job(12, 3, 'backend-tests', 'pass');
  const oldStartedLater = {...old, startedAt:'2026-11-24T11:53:00Z'};
  const other = {name:'gitleaks',bucket:'pass',link:'https://third-party.example/check'};
  const result = read([oldStartedLater,fresh,other], [oldStartedLater,placeholder,fresh,other], [
    run(12,{created_at:'2026-11-24T11:20:00Z'}),run(11,{run_attempt:2}),
    run(13,{event:'push'}),run(14,{head_sha:'b'.repeat(40)}),run(15,{head_branch:'other'}),
    run(16,{created_at:'2026-11-24T11:30:00Z',pull_requests:[{number:43}]}),
  ]);
  assert.deepEqual(result.required, [fresh,other]);
  assert.deepEqual(result.all, [fresh,other]);
});

test('a newer run lacking the required check leaves it pending rather than using stale green', () => {
  const stale = job(11,1,'backend-tests','pass');
  const result = read([stale], [stale], [run(11),run(12,{status:'queued',created_at:'2026-11-24T11:20:00Z'})]);
  assert.equal(result.required.length,1);
  assert.equal(result.required[0].bucket,'pending');
  assert.deepEqual(result.all,[]);
});

test('when the selected run was retried, only current job executions count', () => {
  const stale = job(11,1,'backend-tests','fail');
  const fresh = job(11,2,'backend-tests','pass');
  const result = readLatestPrChecks({repo, number:42, headSha:head, json(args) {
    if (args[0] === 'pr') return [stale,fresh];
    if (EVENTS_RE.test(args.at(-1))) return [[]];
    if (args.at(-1).includes('/jobs?filter=latest')) return [{jobs:[{id:2}]}];
    return [{workflow_runs:[run(11,{run_attempt:2})]}];
  }});
  assert.deepEqual(result.required,[fresh]);
  assert.deepEqual(result.all,[fresh]);
});

test('repairs a required context that only appeared on the cancelled run in the PR rollup', () => {
  const old = job(11,1,'backend-tests','cancel');
  const newerShard = job(12,2,'backend-test-shard 1/3','pass');
  const latestLink = 'https://github.com/o/r/actions/runs/12/job/3';
  const result = readLatestPrChecks({repo, number:42, headSha:head, json(args) {
    if (args[0] === 'pr') return args.includes('--required') ? [old] : [old,newerShard];
    if (EVENTS_RE.test(args.at(-1))) return [[]];
    if (args.at(-1).includes('/jobs?filter=latest')) {
      return [{jobs:[{id:3,name:'backend-tests',status:'completed',conclusion:'success',html_url:latestLink}]}];
    }
    return [{workflow_runs:[run(11),run(12,{created_at:'2026-11-24T11:20:00Z'})]}];
  }});
  assert.deepEqual(result.required.map(({bucket,link})=>[bucket,link]), [['pass',latestLink]]);
  assert.deepEqual(result.all.map(row=>row.link), [newerShard.link,latestLink]);
});

test('unbound Actions jobs cannot lend a green required context to a different head', () => {
  const stale = job(11,1,'backend-tests','pass');
  const result = read([stale], [stale], [run(11,{head_sha:'b'.repeat(40)})]);
  assert.deepEqual(result.required,[{name:'backend-tests',bucket:'pending'}]);
  assert.deepEqual(result.all,[]);
});

// #9055: review-gaten er en commit-status fra mains workflow_run-koersel. Kun en efterproevet
// status taeller; raa `review-gate`-raekker (fx fra en PR-styret workflow) erstattes altid.
const GATE_RUN = 77;
const gateUrl = (id = GATE_RUN) => 'https://github.com/o/r/actions/runs/' + id;
const gateStatus = (state, extra = {}) => ({ id: 5, context: 'review-gate', state, description: 'PR#42: x',
  target_url: gateUrl(), created_at: '2026-12-03T10:00:00Z', creator: { login: 'github-actions[bot]' }, ...extra });
const gateRun = (extra = {}) => ({ id: GATE_RUN, event: 'workflow_run', head_branch: 'main',
  path: '.github/workflows/review-gate.yml', repository: { full_name: 'o/r' }, ...extra });
const gateJob = (extra = {}) => ({ name: gateJobName(42, head), status: 'completed', conclusion: 'success', ...extra });
function readGate({ statuses, runRow = gateRun(), jobs = [gateJob()], required = [], all = [], calls = [] }) {
  return readChecks({ repo, number: 42, headSha: head, json(args) {
    calls.push(args.at(-1));
    if (args[0] === 'pr') return args.includes('--required') ? required : all;
    if (BRANCH_RE.test(args.at(-1))) return UNPROTECTED;
    if (STATUSES_RE.test(args.at(-1))) return [statuses];
    if (/actions\/runs\/77\/jobs/.test(args.at(-1))) return [{ jobs }];
    if (/actions\/runs\/77$/.test(args.at(-1))) return runRow;
    throw new Error('unexpected ' + args.join(' '));
  } });
}
const spoof = { name: 'review-gate', bucket: 'pass', event: 'pull_request', link: 'https://example.test/x' };

test('a verified green review-gate status becomes the only gate row', () => {
  const result = readGate({ statuses: [gateStatus('success')], all: [spoof] });
  assert.deepEqual(result.all.map(({ name, event, bucket }) => [name, event, bucket]), [['review-gate', TRUSTED_GATE_EVENT, 'pass']]);
  assert.deepEqual(result.required, []);
});

test('raw review-gate rows never count, and no status means no gate row', () => {
  const result = readGate({ statuses: [], all: [spoof] });
  assert.deepEqual(result.all, []);
});

test('newest status wins; pending and failure need no proof', () => {
  const older = gateStatus('success', { id: 1, created_at: '2026-12-03T09:00:00Z' });
  const calls = [];
  const pending = readGate({ statuses: [older, gateStatus('pending')], calls });
  assert.equal(pending.all[0].bucket, 'pending');
  assert.ok(!calls.some(c => /actions\/runs\/77/.test(c)), 'pending is not verified against Actions');
  assert.equal(readGate({ statuses: [older, gateStatus('failure')] }).all[0].bucket, 'fail');
});

test('a green status that cannot be traced to the gate job on main for PR + HEAD is not trusted', () => {
  const bad = (opts) => readGate({ statuses: [gateStatus('success')], ...opts }).all[0];
  assert.equal(bad({ statuses: [gateStatus('success', { creator: { login: 'someone' } })] }).bucket, 'fail');
  assert.equal(bad({ statuses: [gateStatus('success', { target_url: 'https://github.com/evil/r/actions/runs/77' })] }).bucket, 'fail');
  assert.equal(bad({ runRow: gateRun({ event: 'pull_request' }) }).bucket, 'fail', 'PR-styret koersel af samme fil');
  assert.equal(bad({ runRow: gateRun({ event: 'push' }) }).bucket, 'fail');
  assert.equal(bad({ runRow: gateRun({ path: '.github/workflows/evil.yml' }) }).bucket, 'fail');
  assert.equal(bad({ jobs: [gateJob({ name: gateJobName(43, head) })] }).bucket, 'fail', 'andet PR-nummer');
  assert.equal(bad({ jobs: [gateJob({ name: gateJobName(42, 'b'.repeat(40)) })] }).bucket, 'fail', 'anden SHA');
  assert.equal(bad({ jobs: [gateJob({ conclusion: 'failure' })] }).bucket, 'fail', 'jobbet var roedt');
  assert.equal(bad({ jobs: [gateJob({ status: 'in_progress', conclusion: null })] }).bucket, 'pending');
  assert.match(bad({ runRow: gateRun({ event: 'pull_request' }) }).reason, /ikke betroet/);
});

test('a required review-gate context is replaced by the verified row, or pending when missing', () => {
  const required = [{ name: 'review-gate', bucket: 'pass', link: gateUrl() }];
  assert.equal(readGate({ statuses: [gateStatus('success')], required, all: required }).required[0].event, TRUSTED_GATE_EVENT);
  assert.deepEqual(readGate({ statuses: [], required, all: required }).required, [{ name: 'review-gate', bucket: 'pending' }]);
});

test('an unreadable status response fails closed', () => {
  assert.throws(() => readChecks({ repo, number: 42, headSha: head, json(args) {
    if (args[0] === 'pr') return [];
    if (BRANCH_RE.test(args.at(-1))) return UNPROTECTED;
    return [{ message: 'rate limited' }];
  } }), /incomplete review-gate response/);
});

// #8802: kladder springer jobs over (skipped = groent). Lige efter `gh pr ready`
// er kladdens koersel den nyeste, indtil ready_for_review-koerslen er oprettet.
const ready = (at) => ({event:'ready_for_review', created_at:at});

test('a skipped check from a draft run older than the latest ready_for_review never counts as green', () => {
  const skipped = job(11,1,'backend-tests','skipping');
  const ranOnDraft = job(11,2,'gitleaks','pass');
  const result = read([skipped,ranOnDraft], [skipped,ranOnDraft], [run(11)], [ready('2026-11-24T11:15:00Z')]);
  assert.deepEqual(result.required, [{name:'backend-tests',bucket:'pending'},ranOnDraft]);
  assert.deepEqual(result.all, [skipped,ranOnDraft]);
});

test('without a skipped required check the PR events are never fetched', () => {
  const check = job(11,1,'backend-tests','pass');
  const result = readLatestPrChecks({repo, number:42, headSha:head, json(args) {
    if (args[0] === 'pr') return [check];
    assert.doesNotMatch(args.at(-1), EVENTS_RE);
    return [{workflow_runs:[run(11)]}];
  }});
  assert.deepEqual(result.required, [check]);
});

test('the ready_for_review run itself counts once it exists', () => {
  const draftRun = job(11,1,'backend-tests','skipping');
  const readyRun = job(12,2,'backend-tests','pass');
  const result = read([draftRun,readyRun], [draftRun,readyRun],
    [run(11),run(12,{created_at:'2026-11-24T11:15:00Z'})], [ready('2026-11-24T11:15:00Z')]);
  assert.deepEqual(result.required, [readyRun]);
});

test('only the latest ready_for_review matters, and a PR that was never a draft is unaffected', () => {
  const check = job(12,1,'backend-tests','skipping');
  const runs = [run(12,{created_at:'2026-11-24T11:20:00Z'})];
  assert.deepEqual(read([check],[check],runs,[ready('2026-11-24T11:00:00Z'),{event:'convert_to_draft',created_at:'2026-11-24T11:05:00Z'}]).required, [check]);
  assert.deepEqual(read([check],[check],runs,[ready('2026-11-24T11:00:00Z'),ready('2026-11-24T11:30:00Z')]).required, [{name:'backend-tests',bucket:'pending'}]);
  assert.deepEqual(read([check],[check],runs,[]).required, [check]);
});

test('push runs and non-Actions checks are never marked stale by ready_for_review', () => {
  const pushCheck = job(13,1,'gitleaks','skipping');
  const external = {name:'vercel',bucket:'pass',link:'https://vercel.example/check'};
  const result = read([pushCheck,external],[pushCheck,external],[run(13,{event:'push'})],[ready('2026-11-24T11:15:00Z')]);
  assert.deepEqual(result.required, [pushCheck,external]);
});

test('an unreadable PR event response fails closed', () => {
  const check = job(11,1,'backend-tests','skipping');
  assert.throws(() => readLatestPrChecks({repo, number:42, headSha:head, json(args) {
    if (args[0] === 'pr') return [check];
    if (EVENTS_RE.test(args.at(-1))) return [{message:'rate limited'}];
    return [{workflow_runs:[run(11)]}];
  }}), /incomplete PR event response/);
});

// #9079: et kraevet job der oprettes sent (CodeQL PR gate efter analyserne) staar ikke i
// `gh pr checks --required`, foer det er rapporteret. Det skal taelle som ventende.
const protectedMain = (contexts) => ({ protection: { enabled: true, required_status_checks: { contexts, checks: contexts.map(context => ({ context, app_id: 1 })) } } });
function readProtected({ contexts, required, all = required, runs = [run(11)], events = [], requiredOnly = false }) {
  return readLatestPrChecks({ repo, number: 42, headSha: head, requiredOnly, branch: protectedMain(contexts), json(args) {
    if (args[0] === 'pr') return args.includes('--required') ? required : all;
    if (EVENTS_RE.test(args.at(-1))) return [events];
    return [{ workflow_runs: runs }];
  } });
}

test('a required check that is not reported yet counts as pending, never as green (#9079)', () => {
  const tests = job(11, 1, 'backend-tests', 'pass');
  for (const requiredOnly of [false, true]) {
    const result = readProtected({ contexts: ['backend-tests', 'CodeQL PR gate'], required: [tests], requiredOnly });
    assert.deepEqual(result.required, [tests, { name: 'CodeQL PR gate', bucket: 'pending', missing: true }]);
  }
});

test('a docs-only PR is not held: once every required check has reported, nothing is added (#9079)', () => {
  const tests = job(11, 1, 'backend-tests', 'pass');
  const gate = job(11, 2, 'CodeQL PR gate', 'pass');
  const result = readProtected({ contexts: ['backend-tests', 'CodeQL PR gate'], required: [tests, gate] });
  assert.deepEqual(result.required, [tests, gate]);
  assert.ok(result.required.every(row => row.bucket === 'pass'));
});

test('a draft PR is not held by a missing required check: skipped checks still count as reported (#9079)', () => {
  const skipped = job(11, 1, 'CodeQL PR gate', 'skipping');
  const result = readProtected({ contexts: ['CodeQL PR gate'], required: [skipped] });
  assert.deepEqual(result.required, [skipped]);
});

test('a required review-gate context in branch protection is handled by the verified gate row (#9079)', () => {
  const result = readProtected({ contexts: ['review-gate'], required: [] });
  assert.deepEqual(result.required, [{ name: 'review-gate', bucket: 'pending' }]);
});

test('an unreadable branch response fails closed (#9079)', () => {
  assert.throws(() => readChecks({ repo, number: 42, headSha: head, json(args) {
    if (BRANCH_RE.test(args.at(-1))) return [{ message: 'rate limited' }];
    return [];
  } }), /invalid branch response/);
});
