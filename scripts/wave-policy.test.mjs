import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { acquireWave as acquireWaveLive, releaseWave, checkCapacity, validateTracks, handleHook as handleHookLive, updateWave, withIdleWaveLock, withWaveStateLock, stopWaveWatch,
  ownershipPrefix, ownershipOverlaps, activeTracks, enqueueTracks as enqueueTracksLive, intakeTracks as intakeTracksLive, finishTracks, readTracksFile, assertMergeAllowed, guardedMerge,
  flattenPrFilePages, findOwnershipConflicts, MAX_PENDING_TRACKS, assertCompatibleWithActive, sharedTouchPlan, trackTouches,
  requiredModel, designGateHits, assertDesignGate, assertPlayerReportEvidence, broadSharedDirectory } from './wave-policy.mjs';
import { assertWaveOwnership } from './wave-ownership.mjs';
import { assertLaneCount, currentHost, hostLaneCap, readWaveCapacity } from './wave-capacity.mjs';
import { normalizeBootId } from './wave-boot-identity.mjs';

// #7336: fixtures bruger opdigtede issues; byggestoppet slaas fra her og testes
// for sig i build-stop.test.mjs og i '#7336'-testene nedenfor.
const BUILD_STOP_OFF = path.join(mkdtempSync(path.join(tmpdir(), 'cz-build-stop-off-')), 'build-stop.json');
writeFileSync(BUILD_STOP_OFF, JSON.stringify({ active: false, since: '2026-10-29', finishList: [], cleanupList: [], brandList: [] }));
process.env.CZ_BUILD_STOP_FILE = BUILD_STOP_OFF;
process.env.CZ_BUILD_STOP_LOG = path.join(path.dirname(BUILD_STOP_OFF), 'brand-log.jsonl');

const now = 1790000000000;
const fixtureIssue = () => ({ labels: [], body: '' });
const acquireWave = (dir, request, readPrs, readIssue = fixtureIssue) => acquireWaveLive(dir, request, readPrs, readIssue);
const handleHook = (payload, dir, readPrs, now, boot, owner, limit, readIssue = fixtureIssue) => handleHookLive(payload, dir, readPrs, now, boot, owner, limit, readIssue);
const enqueueTracks = (dir, id, tracks, snapshot, readIssue = fixtureIssue) => enqueueTracksLive(dir, id, tracks, snapshot, readIssue);
const intakeTracks = (dir, id, finished, snapshot, options = {}) => intakeTracksLive(dir, id, finished, snapshot, { readIssue: fixtureIssue, ...options });
const track = (n) => ({ issue: n, branch: `codex/${n}-fixture`, ownership: [`fixtures/${n}.txt`], tier: 'TARGETED' });

test('#6335: broad shared directories are rejected in ownership and touches', () => {
  for (const raw of ['backend/lib', 'backend/routes', 'frontend/src/pages', 'BACKEND\\LIB\\', 'backend/lib///', 'backend/lib/**', 'backend/li*', 'frontend/src/page*', 'backend', 'frontend/src/*']) {
    for (const field of ['ownership', 'touches']) {
      assert.throws(() => validateTracks([{ ...track(1), [field]: [raw] }], { readDiff: () => [] }), /too broad/, `${field}: ${raw}`);
    }
  }
});

test('#6335: branch diff suggests only matching concrete paths and git failures stay rejected', () => {
  for (const field of ['ownership', 'touches']) {
    const broad = { ...track(1), [field]: ['backend/lib'] };
    assert.throws(() => validateTracks([broad], { readDiff: branch => {
      assert.equal(branch, broad.branch);
      return ['backend/lib/engine/v4/fixture.ts', 'backend/lib/trainingRunResponse.ts', 'scripts/other.mjs'];
    } }), error => {
      assert.match(error.message, /too broad/);
      assert.match(error.message, /branch diff: \["backend\/lib\/engine\/v4\/fixture.ts","backend\/lib\/trainingRunResponse.ts"\]/);
      assert.doesNotMatch(error.message, /scripts\/other/);
      return true;
    });
    for (const readDiff of [() => { throw Error('git failed'); }, () => null, () => []]) {
      assert.throws(() => validateTracks([broad], { readDiff }), /too broad/);
    }
    assert.throws(() => validateTracks([broad], { readDiff: () => { throw Error('git failed'); } }), /diff unavailable; declaration remains rejected/);
  }
});

test('#6335: workflow declaration mirror rejects the same broad paths', () => {
  const src = readFileSync(new URL('../.claude/workflows/wave.js', import.meta.url), 'utf8');
  const start = src.indexOf('const BROAD_SHARED_DIRECTORIES =');
  const end = src.indexOf('// End #6335 declaration mirror.');
  const normalizeStart = src.indexOf('function normalizeTrack(');
  const normalizeEnd = src.indexOf('// #6344: planlinjen');
  const mirror = new Function(`${src.slice(start, end)}; ${src.slice(normalizeStart, normalizeEnd)}; return { broadSharedDirectory, assertNarrowDeclarations, normalizeTrack };`)();
  for (const raw of ['backend/lib', 'BACKEND\\ROUTES\\', 'frontend/src/pages/**', 'backend/li*', 'frontend/src/*', 'backend/lib/engine/v4/', 'backend/lib/trainingRunResponse.ts', 'frontend/src/pages/Feature/', 'scripts/wave-*.mjs']) {
    assert.equal(mirror.broadSharedDirectory(raw), broadSharedDirectory(raw), raw);
    for (const field of ['ownership', 'touches']) {
      const run = () => mirror.assertNarrowDeclarations({ ...track(1), [field]: [raw] });
      if (broadSharedDirectory(raw)) {
        assert.throws(run, /too broad/);
        assert.throws(() => mirror.normalizeTrack({ ...track(1), [field]: [raw] }, 0), /too broad/);
      }
      else assert.doesNotThrow(run);
    }
  }
});
const request = (runtime = 'codex') => ({ runtime, owner: 'fixture-owner', pid: process.pid, now, tracks: [track(1)] });

test('#5509: admission reads player-report evidence before reserving either runtime', async (t) => {
  for (const runtime of ['codex', 'claude']) {
    const dir = fixture(t);
    let reads = 0;
    await assert.rejects(acquireWave(dir, request(runtime), async () => [], () => {
      reads++;
      return { labels: [{ name: 'player-report' }], body: 'SQL endpoint measured verified' };
    }), /Player-report evidence/);
    assert.equal(reads, 1);
    assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
  }
});

const measuredReport = (status = 'reproduces') => ({
  environment: 'prod', measuredAt: '2026-11-02T12:00:00Z',
  source: { kind: 'endpoint', query: 'GET /health' },
  result: { status, summary: 'Synthetic health probe differs from the approved expectation.' },
  evidence: { privatePointer: 'balance-internals/fixture-health.md' },
});
const reportIssue = evidence => ({ labels: ['player-report'], body: '### Prod-måling (SQL/endpoint + resultat)\n```player-report-evidence\n' + JSON.stringify(evidence) + '\n```\n' });

test('#5509: evidence contract rejects keywords, incomplete/placeholder evidence and already-green', () => {
  const check = issue => assertPlayerReportEvidence([track(1)], () => issue);
  assert.doesNotThrow(() => check(reportIssue(measuredReport())));
  const privateQuery = measuredReport();
  privateQuery.source = { kind: 'sql', privatePointer: 'balance-internals/fixture-query.sql' };
  assert.doesNotThrow(() => check(reportIssue(privateQuery)));
  const aggregate = measuredReport();
  aggregate.source = { kind: 'sql', query: 'SELECT count(*) AS failures FROM synthetic_probe' };
  aggregate.evidence = { aggregate: { metric: 'synthetic failures', value: 1, unit: 'requests' } };
  assert.doesNotThrow(() => check(reportIssue(aggregate)));
  for (const evidence of [null, {}, { ...measuredReport(), environment: 'staging' },
    { ...measuredReport(), source: { kind: 'sql', query: 'SQL endpoint measured verified' } },
    { ...measuredReport(), measuredAt: 'not measured' },
    { ...measuredReport(), result: { status: 'reproduces', summary: 'TODO' } },
    { ...measuredReport(), evidence: { privatePointer: 'balance-internals/../outside' } },
    { ...measuredReport(), evidence: { aggregate: 'SQL endpoint measured verified' } },
    { ...measuredReport(), evidence: {} }]) {
    assert.throws(() => check(reportIssue(evidence)), /Player-report evidence/);
  }
  const issue = reportIssue(measuredReport());
  assert.throws(() => check({ ...issue, body: issue.body + issue.body }), /one.*JSON section/);
  assert.throws(() => check({ ...issue, body: '```player-report-evidence\n{broken\n```' }), /invalid evidence JSON/);
  assert.throws(() => check(reportIssue(measuredReport('already-green'))), /already green.*stop/i);
  assert.throws(() => check(null), /cannot read issue/);
  assert.doesNotThrow(() => check({ labels: ['type:bug'], body: '' }));
  assert.doesNotThrow(() => check({ labels: [], body: null }));
  assert.doesNotThrow(() => assertPlayerReportEvidence([{ ...track(1), kind: 'investigate' }], () => assert.fail('investigation must not require evidence')));
});

test('#5509: Claude hook rejects missing measurement through shared admission before spawn', async t => {
  const dir = fixture(t);
  const payload = { session_id: 'fixture', tool_name: 'Workflow', tool_input: { name: 'wave', args: { tracks: [track(1)] } } };
  let reads = 0;
  await assert.rejects(handleHook(payload, dir, async () => [], now, undefined, () => process.pid, undefined,
    () => { reads++; return { labels: ['player-report'], body: '' }; }), /Player-report evidence/);
  assert.equal(reads, 1);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('#5509: rolling intake rechecks issue content and preserves the queue on rejection', t => {
  const { dir } = runningWave(t);
  const candidate = trackWith(2, ['docs/two.md']);
  const missing = () => ({ labels: ['player-report'], body: '' });
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [candidate], ownSnapshot, missing), /Player-report evidence/);
  enqueueTracks(dir, 'rolling-wave', [candidate], ownSnapshot, () => reportIssue(measuredReport()));
  assert.throws(() => intakeTracks(dir, 'rolling-wave', [], ownSnapshot, { readIssue: missing }), /Player-report evidence/);
  assert.equal(markerOf(dir).pendingTracks.length, 1);
});
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cz-wave-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('exclusive admission: competing runtimes cannot overwrite a live marker', async (t) => {
  const dir = fixture(t);
  const results = await Promise.allSettled([
    acquireWave(dir, request(), async () => []),
    acquireWave(dir, request('claude'), async () => []),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const winner = results.find(r => r.status === 'fulfilled').value;
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'wave-active.json'))).waveId, winner.waveId);
});

test('foreign, malformed and expired markers remain untouched', async (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'wave-active.json');
  for (const body of ['{broken', JSON.stringify({ runtime: 'claude', expiresAt: '2000-01-01' })]) {
    writeFileSync(file, body);
    await assert.rejects(acquireWave(dir, request(), async () => []), /active|exists/i);
    assert.equal(readFileSync(file, 'utf8'), body);
  }
});

test('capacity includes drafts and reserves all planned new PRs as info, never rejects on count', () => {
  const prs = [1, 2, 3, 4, 5, 6, 7].map(n => ({ number: n, headRefName: `other/${n}`, isDraft: true }));
  assert.deepEqual(checkCapacity(prs, [track(10)]), { open: 7, additional: 1, projected: 8 });
  assert.deepEqual(checkCapacity(prs, [track(10), track(11)]), { open: 7, additional: 2, projected: 9 });
});

// Ejer-beslutning 22/9 (variant B, #5510): loftet paa 8 er fjernet. En boelge
// maa ikke afvises fordi der allerede er 8+ aabne PR'er - lanerne (loft pr. maskine) og
// verifikations-semaforen (2) er fortsat bremsen.
test('a wave is not rejected at 8 or more open PRs', () => {
  const manyPrs = Array.from({ length: 12 }, (_, i) => ({ number: i, headRefName: `other/${i}`, isDraft: true }));
  assert.deepEqual(checkCapacity(manyPrs, [track(10), track(11), track(12)]), { open: 12, additional: 3, projected: 15 });
});

test('an unfetchable PR list still fails closed', () => {
  assert.throws(() => checkCapacity(null, [track(10)]), /PR/);
  assert.throws(() => checkCapacity(undefined, [track(10)]), /PR/);
});

test('network failure releases only our admission and no claim remains', async (t) => {
  const dir = fixture(t);
  await assert.rejects(acquireWave(dir, request(), async () => { throw Error('offline'); }), /offline/);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('cleanup requires ownership and observed child termination', async (t) => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, request(), async () => []);
  assert.throws(() => releaseWave(dir, 'foreign', true), /owner/);
  assert.throws(() => releaseWave(dir, wave.waveId, false), /stopped/);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), true);
  releaseWave(dir, wave.waveId, true);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('#9627: same issue permits separate branches, never shared exclusive ownership or slugs', () => {
  const first = track(1), second = { ...track(2), issue: 1 };
  assert.doesNotThrow(() => validateTracks([first, second]));
  for (const branch of [first.branch, 'CODEX-1-fixture']) {
    assert.throws(() => validateTracks([first, { ...second, branch }]), /duplicate/);
  }
  assert.throws(() => validateTracks([first, { ...second, ownership: ['fixtures'] }]), /ownership overlap/);
  assert.throws(() => validateTracks([{ ...second, touches: first.ownership }, first]), /ownership overlaps/);
  assert.doesNotThrow(() => assertCompatibleWithActive([first], [second]));
  const shared = [first, second].map(track => ({ ...track, touches: ['scripts/shared.mjs'] }));
  const plan = sharedTouchPlan([...shared, { ...track(3), issue: 1 }]);
  assert.deepEqual(plan.branchOrder, [first.branch, second.branch]);
  assert.deepEqual(plan.shared[0].branches, plan.branchOrder);
});

test('path traversal, duplicate branches and overlapping ownership fail before dispatch', () => {
  assert.throws(() => validateTracks([{ ...track(1), branch: '../main' }]), /branch/);
  assert.throws(() => validateTracks([track(1), track(1)]), /duplicate/);
  assert.throws(() => validateTracks([track(1), { ...track(2), ownership: ['fixtures'] }]), /overlap/);
  assert.throws(() => validateTracks([{ ...track(1), ownership: ['../outside'] }]), /path/);
  assert.throws(() => validateTracks([{ ...track(1), ownership: ['docs/NOW.md'] }]), /reserved/);
  assert.throws(() => validateTracks([{ ...track(1), ownership: ['docs'] }]), /reserved/);
  assert.throws(() => validateTracks([{ ...track(1), ownership: ['.'] }]), /path/);
  assert.throws(() => validateTracks([{ ...track(1), branch: 'codex/a-b' }, { ...track(2), branch: 'codex/a/b' }]), /duplicate/);
});

test('Claude Workflow admission uses the same code, no PR cap; dry-run never reserves', async (t) => {
  const dir = fixture(t);
  const payload = { session_id: 'claude-fixture', tool_name: 'Workflow', tool_input: {
    scriptPath: 'C:/Dev/CyclingZone/.claude/workflows/wave.js', args: { tracks: [track(1)] },
  } };
  // 8 already-open PRs (the old cap) must not block admission (ejer-beslutning 22/9, #5510).
  const full = async () => [1, 2, 3, 4, 5, 6, 7, 8].map(number => ({ number, headRefName: `other/${number}` }));
  payload.tool_input.args.dryRun = true;
  await handleHook(payload, dir, full, now);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
  payload.tool_input.args.dryRun = false;
  const wave = await handleHook(payload, dir, full, now, () => undefined, () => process.pid);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'wave-active.json'))).runtime, 'claude');
  assert.equal(wave.capacity.open, 8);
});

test('Claude wave-prefixed agents cannot join a Codex wave', async (t) => {
  const dir = fixture(t);
  await acquireWave(dir, request(), async () => []);
  await assert.rejects(handleHook({ tool_name: 'Agent', tool_input: { prompt: 'WAVE-LANE: fixture' } }, dir, async () => [], now), /codex/);
  await handleHook({ tool_name: 'Agent', tool_input: { prompt: 'READ-ONLY: fixture' } }, dir, async () => [], now);
});

test('Claude lane override cannot exceed the machine budget', async (t) => {
  const dir = fixture(t);
  await assert.rejects(handleHook({ session_id: 'fixture', tool_name: 'Workflow', tool_input: { name: 'wave', args: { lanes: 5, tracks: [track(1)] } } }, dir, async () => [], now,
    undefined, undefined, () => hostLaneCap('FIXTURE-UNKNOWN-HOST')), /Wave lanes must be an integer from 1 to 4 \(lane cap on FIXTURE-UNKNOWN-HOST/);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('#6615: lane cap is per machine; NICOLAIPC admits six, an unknown host rejects five', async (t) => {
  const workflow = lanes => ({ session_id: 'fixture', tool_name: 'Workflow', tool_input: { name: 'wave', args: { lanes, tracks: [track(1)] } } });
  const nicolai = () => hostLaneCap('NICOLAIPC');
  const unknown = () => hostLaneCap('FIXTURE-UNKNOWN-HOST');
  const over = fixture(t);
  await assert.rejects(handleHook(workflow(7), over, async () => [], now, undefined, () => process.pid, nicolai), /from 1 to 6 \(lane cap on NICOLAIPC/);
  await assert.rejects(handleHook(workflow(5), over, async () => [], now, undefined, () => process.pid, unknown), /from 1 to 4/);
  assert.equal(existsSync(path.join(over, 'wave-active.json')), false);
  const six = fixture(t);
  await handleHook(workflow(6), six, async () => [], now, undefined, () => process.pid, nicolai);
  assert.equal(JSON.parse(readFileSync(path.join(six, 'wave-active.json'))).runtime, 'claude');
});

test('#6615: wave-capacity.json is the shared source; host lookup is case-insensitive and fails closed', (t) => {
  const capacity = readWaveCapacity();
  assert.deepEqual(capacity, { NICOLAIPC: 6, NDOLMERPC: 4, default: 4 });
  assert.deepEqual(hostLaneCap('nicolaipc', capacity), { host: 'NICOLAIPC', cap: 6 });
  assert.deepEqual(hostLaneCap('DOLMERPC', capacity), { host: 'DOLMERPC', cap: 4 });
  assert.deepEqual(hostLaneCap('', capacity), { host: 'unknown', cap: 4 });
  assert.equal(hostLaneCap('default', { default: 4, DEFAULT: 9 }).cap, 4);
  assert.equal(currentHost(() => 'nicolaipc', {}), 'NICOLAIPC');
  assert.equal(currentHost(() => '', { COMPUTERNAME: 'dolmerpc' }), 'DOLMERPC');
  assert.throws(() => assertLaneCount(5, { host: 'X', cap: 4 }), /from 1 to 4 \(lane cap on X/);
  assert.equal(assertLaneCount(4, { host: 'X', cap: 4 }), 4);
  const dir = fixture(t);
  for (const bad of ['{"NICOLAIPC": 6}', '{"default": 0}', '{"default": 4, "X": 2.5}', '[4]', 'not json']) {
    const file = path.join(dir, 'capacity.json');
    writeFileSync(file, bad);
    assert.throws(() => readWaveCapacity(file));
  }
});

test('concurrent marker writers preserve every read-modify-write update', async t => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, request(), async () => []);
  const moduleUrl = new URL('./wave-policy.mjs', import.meta.url).href;
  const worker = `import { updateWave } from ${JSON.stringify(moduleUrl)};
    for (let i=0;i<10;i++) updateWave(${JSON.stringify(dir)}, ${JSON.stringify(wave.waveId)}, wave => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,8);
      return {...wave, writes:(wave.writes || 0)+1};
    });`;
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', worker], { windowsHide: true });
    let error = '';
    child.stderr.on('data', chunk => { error += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(Error(error)));
  })));
  for (const result of results) assert.equal(result.status, 'fulfilled', result.reason?.message);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'wave-active.json'))).writes, 40);
});

test('pre-merge idle check refuses even expired or legacy markers', t => {
  const dir = fixture(t);
  const call = () => spawnSync(process.execPath, [fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)), 'assert-idle', '--run-dir', dir], { encoding: 'utf8' });
  assert.equal(call().status, 0);
  writeFileSync(path.join(dir, 'wave-active.json'), '{"expiresAt":"2000-01-01"}');
  const blocked = call();
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /merge blocked/);
});

test('release CLI cannot remove another live session marker by knowing its waveId', t => {
  const dir = fixture(t);
  const marker = { waveId: 'foreign-live', runtime: 'codex', owner: 'another-session', pid: process.pid,
    ownerProcess: { pid: process.pid, createdAt: 'not-the-admitted-process', bootId: 'unknown' } };
  const file = path.join(dir, 'wave-active.json');
  writeFileSync(file, JSON.stringify(marker));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)),
    'release', '--run-dir', dir, '--wave-id', marker.waveId, '--children-stopped'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Another session owns this wave/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), marker);
});

test('same Claude session passes, another session is blocked, including resumeFromRunId', async t => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, { ...request('claude'), workflowRunId: 'fixture-run' }, async () => []);
  const input = { tool_name: 'Agent', tool_input: { prompt: 'WAVE-LANE: fixture' } };
  await handleHook({ ...input, session_id: wave.owner }, dir);
  await assert.rejects(handleHook({ ...input, session_id: 'foreign-session' }, dir), /Another session owns this wave/);
  const resume = { tool_name: 'Workflow', tool_input: { resumeFromRunId: 'fixture-run' } };
  await handleHook({ ...resume, session_id: wave.owner }, dir);
  await assert.rejects(handleHook({ ...resume, session_id: wave.owner, tool_input: { resumeFromRunId: 'older-run' } }, dir), /does not match/);
  await assert.rejects(handleHook({ ...resume, session_id: 'foreign-session' }, dir), /Another session owns this wave/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'wave-active.json'))).waveId, wave.waveId);
});

test('resume binding comes only from the admitted invocation response', async t => {
  const dir = fixture(t);
  const invocation = { session_id: 'fixture-owner', tool_use_id: 'fixture-invocation', tool_name: 'Workflow',
    tool_input: { name: 'wave', args: { tracks: [track(1)] } } };
  await handleHook(invocation, dir, async () => [], now, () => undefined, () => process.pid);
  const response = { ...invocation, hook_event_name: 'PostToolUse', tool_response: { runId: 'current-run' } };
  await handleHook({ ...response, tool_use_id: 'old-invocation' }, dir);
  const resume = { session_id: invocation.session_id, tool_name: 'Workflow', tool_input: { resumeFromRunId: 'current-run' } };
  await assert.rejects(handleHook(resume, dir), /does not match/);
  await handleHook(response, dir);
  await handleHook(resume, dir);
  await assert.rejects(handleHook({ ...response, tool_response: { runId: 'another-run' } }, dir), /Cannot change admitted/);
});

test('idle merge lock excludes admission through the whole merge callback', async t => {
  const dir = fixture(t);
  let admission;
  withIdleWaveLock(dir, () => { admission = acquireWave(dir, request(), async () => []); });
  await assert.rejects(admission, /Wave state lock busy/);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
  const wave = await acquireWave(dir, request(), async () => []);
  assert.throws(() => withIdleWaveLock(dir, () => assert.fail('must not execute a merge')), /merge blocked/);
  releaseWave(dir, wave.waveId, true);
  assert.equal(withIdleWaveLock(dir, () => 'fixture-merge-complete'), 'fixture-merge-complete');
});

test('resumeFromRunId without an admitted wave is rejected', async t => {
  await assert.rejects(handleHook({ session_id: 'fixture-owner', tool_name: 'Workflow',
    tool_input: { resumeFromRunId: 'fixture-run' } }, fixture(t)), /resume.*admission/i);
});

test('process proof accepts the admitted tree and rejects foreign trees, PID reuse and session mismatch', () => {
  const wave = { owner: 'session-a', ownerProcess: { pid: 10, createdAt: '100', bootId: 'boot' } };
  const observed = { bootId: 'boot', processes: [{ pid: 10, ppid: 1, createdAt: '100' },
    { pid: 11, ppid: 10, createdAt: '110' }, { pid: 20, ppid: 1, createdAt: '120' }] };
  assertWaveOwnership(wave, observed, 10, 'session-a');
  assertWaveOwnership(wave, observed, 11, 'session-a');
  assert.throws(() => assertWaveOwnership(wave, observed, 20, 'session-a'), /Another session owns/);
  assert.throws(() => assertWaveOwnership(wave, observed, 11, 'session-b'), /Another session owns/);
  assert.throws(() => assertWaveOwnership(wave, { ...observed, bootId: 'new-boot' }, 11), /Another session owns/);
  assert.throws(() => assertWaveOwnership(wave, { ...observed, processes: observed.processes.map(p => p.pid === 10 ? {...p, createdAt: '105'} : p) }, 11), /Another session owns/);
});

// #5533: Windows LastBootUpTime drifts sub-ms within one boot (23/9: +0.772 ms).
const markerTicks = '639256957975000000';
const driftedTicks = '639256957975007720';
const minutesLater = (BigInt(markerTicks) + 5n * 60n * 10_000_000n).toString();

test('process proof treats sub-second boot drift as the same boot and a restart as a new one', () => {
  const wave = { owner: 'session-a', ownerProcess: { pid: 10, createdAt: '100', bootId: markerTicks } };
  const processes = [{ pid: 10, ppid: 1, createdAt: '100' }, { pid: 11, ppid: 10, createdAt: '110' }];
  assertWaveOwnership(wave, { bootId: driftedTicks, processes }, 11, 'session-a');
  assertWaveOwnership(wave, { bootId: normalizeBootId(driftedTicks), processes }, 11, 'session-a');
  assert.throws(() => assertWaveOwnership(wave, { bootId: minutesLater, processes }, 11, 'session-a'), /Another session owns/);
  assert.throws(() => assertWaveOwnership({ ...wave, ownerProcess: { ...wave.ownerProcess, bootId: undefined } }, { bootId: undefined, processes }, 11), /Another session owns/);
});

test('owned release succeeds after sub-second boot drift and refuses after a restart', t => {
  const dir = fixture(t);
  const file = path.join(dir, 'wave-active.json');
  // Marker as written before #5533: raw ticks, owner = this test process.
  const marker = { waveId: 'drift-wave', runtime: 'claude', owner: 'fixture-owner', pid: process.pid, bootId: markerTicks,
    ownerProcess: { pid: process.pid, createdAt: 'fixture-created', bootId: markerTicks } };
  const snapshot = bootId => () => ({ bootId, processes: [{ pid: process.pid, ppid: 1, createdAt: 'fixture-created' }] });
  writeFileSync(file, JSON.stringify(marker));
  assert.throws(() => releaseWave(dir, marker.waveId, true, snapshot(minutesLater)), /Another session owns this wave; marker retained/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), marker);
  releaseWave(dir, marker.waveId, true, snapshot(normalizeBootId(driftedTicks)));
  assert.equal(existsSync(file), false);
});

test('watch cleanup is skipped only for a proven different boot, not for drift', () => {
  const wave = { watchPid: 424242, watchStarted: 'not-ticks', bootId: markerTicks };
  // Same boot: the watch must be stopped, so its identity is verified (and here rejected).
  assert.throws(() => stopWaveWatch(wave, normalizeBootId(driftedTicks)), /Unverified watch identity/);
  // Different boot: the old PID may belong to someone else; never touched.
  assert.doesNotThrow(() => stopWaveWatch(wave, minutesLater));
});

test('Windows release CLI frees a pre-#5533 marker whose raw boot ticks drifted', { skip: process.platform !== 'win32' }, async t => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, request(), async () => []);
  assert.match(wave.ownerProcess.bootId, /^\d+0000000$/);
  // Rewrite as an old marker: raw ticks half a second into the boot second.
  const raw = (BigInt(wave.ownerProcess.bootId) + 5_000_000n).toString();
  const file = path.join(dir, 'wave-active.json');
  writeFileSync(file, JSON.stringify({ ...wave, bootId: raw, ownerProcess: { ...wave.ownerProcess, bootId: raw } }));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)),
    'release', '--run-dir', dir, '--wave-id', wave.waveId, '--children-stopped'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(file), false);
});

test('process ownership and started dispatch cannot be rewritten into recoverable history', async t => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, request(), async () => []);
  assert.throws(() => updateWave(dir, wave.waveId, current => ({ ...current, pid: 999 })), /Cannot change wave ownership/);
  assert.throws(() => updateWave(dir, wave.waveId, current => { current.ownerProcess.pid = 999; return current; }), /Cannot change wave ownership/);
  updateWave(dir, wave.waveId, current => ({ ...current, dispatchStarted: true }));
  assert.throws(() => updateWave(dir, wave.waveId, current => ({ ...current, dispatchStarted: false })), /Cannot erase/);
});

test('release CLI in the admitted process tree succeeds', async t => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, request(), async () => []);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)),
    'release', '--run-dir', dir, '--wave-id', wave.waveId, '--children-stopped'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('merge queue dry-run stops at an existing wave before GitHub checks', { skip: process.platform !== 'win32' }, t => {
  const root = fixture(t);
  const init = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const run = path.join(root, '.claude', 'run');
  mkdirSync(run, { recursive: true });
  writeFileSync(path.join(run, 'wave-active.json'), '{"fixture":true}');
  const result = spawnSync('pwsh', ['-NoProfile', '-File', fileURLToPath(new URL('./merge-queue.ps1', import.meta.url)),
    '-Pr', '1', '-DryRun'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /Wave marker exists|Aktiv boelgemarkoer/);
  assert.equal(existsSync(path.join(run, 'wave-active.json')), true);
});

// ===== #5562: ownership-helpers, rullende optag og merge under boelge =====

// A modern, running Claude marker owned by this test process. Ownership is
// proven with an injected snapshot (no OS process listing), like the
// boot-drift release test above.
const ownerProcess = { pid: process.pid, createdAt: 'fixture-created', bootId: 'fixture-boot' };
const ownSnapshot = () => ({ bootId: 'fixture-boot', processes: [{ pid: process.pid, ppid: 1, createdAt: 'fixture-created' }] });
const foreignSnapshot = () => ({ bootId: 'fixture-boot', processes: [{ pid: process.pid, ppid: 1, createdAt: 'another-process' }] });
const trackWith = (n, ownership, extra = {}) => ({ issue: n, branch: `feat/${n}-fixture`, ownership, tier: 'TARGETED', model: 'sonnet', ...extra });
const markerOf = dir => JSON.parse(readFileSync(path.join(dir, 'wave-active.json'), 'utf8'));
function runningWave(t, extra = {}) {
  const dir = fixture(t);
  const file = path.join(dir, 'wave-active.json');
  const marker = { waveId: 'rolling-wave', runtime: 'claude', owner: 'fixture-owner', pid: process.pid, bootId: 'fixture-boot', ownerProcess,
    state: 'running', rollingIntake: true, dispatchStarted: true, tracks: [trackWith(1, ['scripts/one.mjs'])], ...extra };
  writeFileSync(file, JSON.stringify(marker));
  return { dir, file };
}
const prFiles = (...names) => names.map(filename => ({ filename }));

test('#9627: Codex finish is owner-only and releases just the named admitted branch without intake', t => {
  const first = track(1), other = { ...track(2), issue: 1 };
  const { dir } = runningWave(t, { runtime: 'codex', tracks: [first, other], pendingTracks: [track(3)] });
  const finish = snapshot => finishTracks(dir, 'rolling-wave', [first.branch, track(3).branch], snapshot);
  assert.throws(() => finish(foreignSnapshot), /Another session/);
  assert.throws(() => intakeTracks(dir, 'rolling-wave', [], ownSnapshot), /only for Claude/);
  assert.deepEqual(finish(ownSnapshot), { finishedBranches: [first.branch], ignoredFinished: [track(3).branch] });
  finish(ownSnapshot);
  assert.deepEqual(markerOf(dir).finishedBranches, [first.branch]);
  assert.deepEqual(activeTracks(markerOf(dir)), [other, track(3)]);
  assert.equal(assertMergeAllowed(dir, 42, () => prFiles(...first.ownership)).allowed, true);
  assert.throws(() => assertMergeAllowed(dir, 42, () => prFiles(...other.ownership)), /overlaps/);
});

test('#9627: a Codex child without confirmed stop keeps its branch reserved', t => {
  for (const child of [{ state: 'running' }, { state: 'stopped', closeObserved: true, job: {} }]) {
    const branch = track(1).branch;
    const { dir } = runningWave(t, { runtime: 'codex', tracks: [track(1)], children: [{ ...child, branch }] });
    assert.throws(() => finishTracks(dir, 'rolling-wave', [branch], ownSnapshot), /stop unconfirmed/);
    assert.deepEqual(activeTracks(markerOf(dir)), [track(1)]);
  }
});

test('#9627: registered Codex tracks cannot finish from a stopped probe or an unidentified live child', t => {
  const branch = track(1).branch;
  const { dir } = runningWave(t, { runtime: 'codex', tracks: [track(1)], processTracking: 'registered',
    children: [{ branch, key: 'probe', state: 'stopped', closeObserved: true }] });
  const evidence = path.join(dir, 'waves', 'rolling-wave');
  mkdirSync(evidence, { recursive: true });
  const save = state => writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    waveId: 'rolling-wave', results: [{ branch, state, finishedAt: 123 }],
  }));
  const finish = () => finishTracks(dir, 'rolling-wave', [branch], ownSnapshot);
  for (const state of ['running', 'review', 'blocked']) {
    save(state);
    assert.throws(finish, /terminal result/);
  }
  save('ready');
  updateWave(dir, 'rolling-wave', wave => ({ ...wave, children: [{ key: 'legacy', state: 'running' }] }));
  assert.throws(finish, /stop unconfirmed/);
  assert.deepEqual(activeTracks(markerOf(dir)), [track(1)]);
});

test('#6335: admission refuses broad declarations before creating a marker in either runtime', async t => {
  for (const runtime of ['codex', 'claude']) {
    for (const field of ['ownership', 'touches']) {
      const dir = fixture(t);
      await assert.rejects(acquireWave(dir, { ...request(runtime), tracks: [{ ...track(1), [field]: ['backend/lib'] }] },
        async () => { assert.fail('broad declaration reached PR lookup'); }), /too broad/);
      assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
    }
  }
});

test('#6335: narrow engine scope permits independent admission, enqueue and receipt merge', t => {
  const engine = trackWith(1, ['backend/lib/engine/v4/', 'backend/routes/raceFixture.ts']);
  const receipt = trackWith(2, ['backend/lib/trainingRunResponse.ts']);
  assert.doesNotThrow(() => validateTracks([engine, receipt]));
  const { dir, file } = runningWave(t, { tracks: [engine] });
  const before = readFileSync(file, 'utf8');
  for (const field of ['ownership', 'touches']) {
    assert.throws(() => enqueueTracks(dir, 'rolling-wave', [{ ...receipt, [field]: ['backend/lib'] }], ownSnapshot), /too broad/);
    assert.equal(readFileSync(file, 'utf8'), before, 'rejection must not narrow the active lock');
  }
  assert.equal(assertMergeAllowed(dir, 42, () => prFiles('backend/lib/trainingRunResponse.ts')).allowed, true);
  assert.throws(() => assertMergeAllowed(dir, 42, () => prFiles('backend/lib/engine/v4/fixture.ts')), /overlaps/);
  enqueueTracks(dir, 'rolling-wave', [receipt], ownSnapshot);
  assert.throws(() => assertMergeAllowed(dir, 42, () => prFiles('backend/lib/trainingRunResponse.ts')), /overlaps/);
  const legacy = runningWave(t, { tracks: [trackWith(1, ['backend/lib'])] });
  assert.throws(() => assertMergeAllowed(legacy.dir, 42, () => prFiles('backend/lib/trainingRunResponse.ts')), /overlaps/,
    'a pre-existing broad marker must keep its lock until explicitly corrected');
});
const HEAD = 'a'.repeat(40);
function mergeIo(overrides = {}) {
  const calls = [];
  // #5677: readMergedBranches/hasWorktree default to neutral (nothing merged,
  // every track has a worktree) so every PRE-#5677 test - none of which pass
  // these fields - keeps its old "every active track still holds its files"
  // behaviour unchanged. Only tests that exercise the new release logic
  // override one of the two.
  return { calls, readHead: () => HEAD, readFiles: () => prFiles('docs/other.md'), merge: (pr, repo, sha) => { calls.push({ pr, repo, sha }); return 'merged'; },
    readMergedBranches: () => new Set(), hasWorktree: () => true, ...overrides };
}

test('#5562: a glob that stops mid-segment overlaps every path with the same prefix, both ways', () => {
  assert.deepEqual(ownershipPrefix('scripts/wave-*.mjs'), { prefix: 'scripts/wave-', open: true });
  assert.deepEqual(ownershipPrefix('scripts/*'), { prefix: 'scripts', open: false });
  assert.deepEqual(ownershipPrefix('Scripts\\X.ps1'), { prefix: 'scripts/x.ps1', open: false });
  assert.equal(ownershipOverlaps('scripts/wave-*.mjs', 'scripts/wave-policy.mjs'), true);
  assert.equal(ownershipOverlaps('scripts/wave-policy.mjs', 'scripts/wave-*.mjs'), true);
  assert.equal(ownershipOverlaps('scripts/wave-*.mjs', 'scripts'), true);
  assert.equal(ownershipOverlaps('scripts/wave-*.mjs', 'scripts/wa*'), true);
  assert.equal(ownershipOverlaps('scripts/wave-*.mjs', 'scripts/wavx.mjs'), false);
  assert.equal(ownershipOverlaps('scripts/wave-*.mjs', 'scripts/wav'), false);
  assert.equal(ownershipOverlaps('scripts/x', 'scripts/xy'), false, 'a closed prefix still stops at a / boundary');
  const glob = { ...track(1), ownership: ['scripts/wave-*.mjs'] };
  const file = { ...track(2), ownership: ['scripts/wave-policy.mjs'] };
  assert.throws(() => validateTracks([glob, file]), /ownership overlap/);
  assert.throws(() => validateTracks([file, glob]), /ownership overlap/);
  assert.throws(() => validateTracks([{ ...track(1), ownership: ['docs/n*'] }]), /reserved/);
  assert.throws(() => validateTracks([{ ...track(1), ownership: ['*.md'] }]), /too broad/);
});

test('#5562: enqueue rejects overlap, duplicates, a second FULL and a foreign owner, and leaves the marker untouched', t => {
  const { dir, file } = runningWave(t, { tracks: [trackWith(1, ['scripts/one.mjs'], { tier: 'FULL' })] });
  const before = readFileSync(file, 'utf8');
  const rejected = [
    [[trackWith(2, ['scripts/one.mjs'])], /ownership overlap/],
    [[trackWith(2, ['scripts/*'])], /ownership overlap/],
    [[trackWith(2, ['scripts/on*'])], /ownership overlap/],
    [[trackWith(1, ['docs/other.md'])], /duplicate/],
    [[{ ...trackWith(2, ['docs/other.md']), branch: 'feat/1-fixture' }], /duplicate/],
    [[{ ...trackWith(2, ['docs/other.md']), branch: 'feat-1/fixture' }], /duplicate/],
    [[trackWith(2, ['docs/other.md'], { tier: 'FULL' })], /FULL/],
    [[trackWith(2, ['docs/now.md'])], /reserved/],
  ];
  for (const [tracks, error] of rejected) {
    assert.throws(() => enqueueTracks(dir, 'rolling-wave', tracks, ownSnapshot), error);
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/other.md'])], foreignSnapshot), /Another session owns this wave/);
  assert.throws(() => enqueueTracks(dir, 'another-wave', [trackWith(2, ['docs/other.md'])], ownSnapshot), /owner mismatch/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('#5562: enqueue checks the queue too, and needs a running Claude wave with rolling intake on', t => {
  const { dir } = runningWave(t);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'], { tier: 'FULL' })], ownSnapshot);
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(3, ['docs/two.md'])], ownSnapshot), /ownership overlap with running #2/);
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(3, ['docs/three.md'], { tier: 'FULL' })], ownSnapshot), /FULL/);
  const many = Array.from({ length: MAX_PENDING_TRACKS - 1 }, (_, i) => trackWith(100 + i, [`docs/p${i}.md`]));
  enqueueTracks(dir, 'rolling-wave', many, ownSnapshot);
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(200, ['docs/late.md'])], ownSnapshot), /pending/);
  for (const extra of [{ rollingIntake: false }, { rollingIntake: undefined }, { runtime: 'codex' }, { state: 'admitting' }]) {
    const other = runningWave(t, extra);
    const before = readFileSync(other.file, 'utf8');
    assert.throws(() => enqueueTracks(other.dir, 'rolling-wave', [trackWith(2, ['docs/two.md'])], ownSnapshot), /Rolling intake|Claude waves|not running/);
    assert.equal(readFileSync(other.file, 'utf8'), before);
  }
});

test('#5562: intake moves every pending track exactly once and marks only admitted branches finished', t => {
  const { dir, file } = runningWave(t);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md']), trackWith(3, ['docs/three.md'])], ownSnapshot);
  const before = readFileSync(file, 'utf8');
  assert.throws(() => intakeTracks(dir, 'rolling-wave', [], foreignSnapshot), /Another session owns this wave/);
  assert.equal(readFileSync(file, 'utf8'), before);
  const first = intakeTracks(dir, 'rolling-wave', ['feat/1-fixture', 'feat/999-unknown'], ownSnapshot);
  assert.deepEqual(first.taken.map(x => x.issue), [2, 3]);
  assert.deepEqual(first.ignoredFinished, ['feat/999-unknown']);
  assert.deepEqual(intakeTracks(dir, 'rolling-wave', [], ownSnapshot).taken, [], 'a second intake gets nothing');
  const marker = markerOf(dir);
  assert.deepEqual(marker.tracks.map(x => x.issue), [1, 2, 3]);
  assert.deepEqual(marker.pendingTracks, []);
  assert.deepEqual(marker.finishedBranches, ['feat/1-fixture']);
});

test('#5602: enqueue refuses an unknown model and an ownNodeModules track, and leaves the marker untouched', t => {
  const { dir, file } = runningWave(t);
  const before = readFileSync(file, 'utf8');
  for (const [extra, error] of [
    [{ model: 'haiku' }, /Invalid model for #2/],
    [{ model: 'Opus' }, /Invalid model/],
    [{ model: null }, /Invalid model/],
    [{ ownNodeModules: true }, /ownNodeModules track #2 cannot join a running wave/],
  ]) {
    assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'], extra)], ownSnapshot), error);
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  const noModel = trackWith(3, ['docs/three.md']);
  delete noModel.model;
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'], { model: 'opus', ownNodeModules: false }), noModel], ownSnapshot);
  assert.deepEqual(markerOf(dir).pendingTracks.map(x => x.issue), [2, 3], 'opus, sonnet or no model is fine');
});

test('#5602: a finished branch cannot be queued again, so its ownership cannot slip past the merge gate', t => {
  const { dir, file } = runningWave(t);
  intakeTracks(dir, 'rolling-wave', ['feat/1-fixture'], ownSnapshot);
  const before = readFileSync(file, 'utf8');
  for (const branch of ['feat/1-fixture', 'feat-1/fixture']) {
    assert.throws(() => enqueueTracks(dir, 'rolling-wave', [{ ...trackWith(2, ['docs/two.md']), branch }], ownSnapshot), /already ran in this wave/);
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  enqueueTracks(dir, 'rolling-wave', [trackWith(1, ['docs/one-followup.md'], { branch: 'feat/1-followup' })], ownSnapshot);
  assert.deepEqual(markerOf(dir).pendingTracks.map(x => x.branch), ['feat/1-followup'], 'a new branch for the same issue is still fine');
});

test('#5602: intake --peek counts the queue and marks finished branches, but moves nothing', t => {
  const { dir } = runningWave(t);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md']), trackWith(3, ['docs/three.md'])], ownSnapshot);
  assert.throws(() => intakeTracks(dir, 'rolling-wave', [], foreignSnapshot, { peek: true }), /Another session owns this wave/);
  const peeked = intakeTracks(dir, 'rolling-wave', ['feat/1-fixture', 'feat/999-unknown'], ownSnapshot, { peek: true });
  assert.equal(peeked.pending, 2);
  assert.deepEqual(peeked.taken, []);
  assert.equal(peeked.peek, true);
  assert.deepEqual(peeked.finishedBranches, ['feat/1-fixture']);
  assert.deepEqual(peeked.ignoredFinished, ['feat/999-unknown']);
  let marker = markerOf(dir);
  assert.deepEqual(marker.tracks.map(x => x.issue), [1]);
  assert.deepEqual(marker.pendingTracks.map(x => x.issue), [2, 3]);
  assert.equal(intakeTracks(dir, 'rolling-wave', [], ownSnapshot, { peek: true }).pending, 2, 'peeking twice loses nothing');
  const taken = intakeTracks(dir, 'rolling-wave', ['feat/1-fixture'], ownSnapshot);
  assert.deepEqual(taken.taken.map(x => x.issue), [2, 3]);
  assert.equal(taken.pending, 0);
  marker = markerOf(dir);
  assert.deepEqual(marker.finishedBranches, ['feat/1-fixture'], 'the idempotent --finished repeat adds no duplicate');
  assert.equal(intakeTracks(dir, 'rolling-wave', [], ownSnapshot, { peek: true }).pending, 0);
});

test('#7587: finish releases a built branch at once, moves and counts nothing, and is idempotent', t => {
  const { dir, file } = runningWave(t);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'])], ownSnapshot);
  const before = readFileSync(file, 'utf8');
  assert.throws(() => finishTracks(dir, 'rolling-wave', ['feat/1-fixture'], foreignSnapshot), /Another session owns this wave/);
  for (const empty of [[], undefined, ['  ']]) {
    assert.throws(() => finishTracks(dir, 'rolling-wave', empty, ownSnapshot), /at least one --finished branch/);
  }
  assert.equal(readFileSync(file, 'utf8'), before, 'a refused finish leaves the marker untouched');
  const r = finishTracks(dir, 'rolling-wave', ['feat/1-fixture', 'feat/999-unknown'], ownSnapshot);
  assert.deepEqual(r, { finishedBranches: ['feat/1-fixture'], ignoredFinished: ['feat/999-unknown'] });
  const marker = markerOf(dir);
  assert.deepEqual(marker.tracks.map(x => x.issue), [1], 'finish never takes a pending track');
  assert.deepEqual(marker.pendingTracks.map(x => x.issue), [2]);
  assert.deepEqual(activeTracks(marker).map(x => x.branch), ['feat/2-fixture'], 'the finished branch leaves the merge gate at once');
  finishTracks(dir, 'rolling-wave', ['feat/1-fixture'], ownSnapshot);
  assert.deepEqual(markerOf(dir).finishedBranches, ['feat/1-fixture'], 'a repeat adds no duplicate');
});

test('#5602: the lock-busy error says to retry first; watch and the run binding wait out a merge', t => {
  const dir = fixture(t);
  withWaveStateLock(dir, () => {
    assert.throws(() => withWaveStateLock(dir, () => 'x', 1), /Wave state lock busy after ~0 s \(another wave command or a merge holds it\); retry\. Only if its owner crashed/);
  });
  const src = readFileSync(fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)), 'utf8');
  assert.ok(src.includes('updateWave(dir, wave.waveId, current => ({ ...current, watchPid: pid, watchStarted: info.started }), LONG_LOCK_ATTEMPTS)'), 'watch must wait as long as intake');
  assert.ok(src.includes('updateWave(dir, wave.waveId, current => ({ ...current, workflowRunId: runId }), HOOK_LOCK_ATTEMPTS)'), 'the PostToolUse run binding must wait, inside the hook timeout');
});

test('#5562: a finished track releases its ownership to the next enqueue', t => {
  const { dir } = runningWave(t);
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['scripts/one.mjs'])], ownSnapshot), /ownership overlap/);
  intakeTracks(dir, 'rolling-wave', ['feat/1-fixture'], ownSnapshot);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['scripts/one.mjs'])], ownSnapshot);
  assert.deepEqual(activeTracks(markerOf(dir)).map(x => x.issue), [2]);
});

test('#5562: release reports queued tracks that were never taken', t => {
  const { dir } = runningWave(t);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'])], ownSnapshot);
  const released = releaseWave(dir, 'rolling-wave', true, ownSnapshot);
  assert.deepEqual(released.pendingNeverTaken, [{ issue: 2, branch: 'feat/2-fixture' }]);
  assert.deepEqual(released.tracks, [{ issue: 1, branch: 'feat/1-fixture' }]);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('#5562: readTracksFile accepts {tracks:[...]} and a bare array', t => {
  const dir = fixture(t);
  const wrapped = path.join(dir, 'wrapped.json'), bare = path.join(dir, 'bare.json'), bad = path.join(dir, 'bad.json');
  writeFileSync(wrapped, JSON.stringify({ tracks: [track(2)] }));
  writeFileSync(bare, JSON.stringify([track(3)]));
  writeFileSync(bad, JSON.stringify({ track: track(4) }));
  assert.deepEqual(readTracksFile(wrapped), [track(2)]);
  assert.deepEqual(readTracksFile(bare), [track(3)]);
  assert.throws(() => readTracksFile(bad), /array/);
});

test('#5562: enqueue/intake with injected issue reads and release CLI work in the admitted process tree', async t => {
  const dir = fixture(t);
  const wave = await acquireWave(dir, { ...request('claude'), rollingIntake: true }, async () => []);
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)), ...args, '--run-dir', dir], { encoding: 'utf8' });
  const next = path.join(dir, 'wave-next.json');
  writeFileSync(next, JSON.stringify({ tracks: [track(2), track(3)] }));
  // Network reads are injected in the child, never bypassed by a production env flag.
  const child = action => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { enqueueTracks, intakeTracks, readTracksFile } from ${JSON.stringify(new URL('./wave-policy.mjs', import.meta.url).href)};
     const readIssue = () => ({ labels: [], body: '' });
     const result = ${action}; console.log(JSON.stringify(result));`], { encoding: 'utf8' });
  const queued = child(`enqueueTracks(${JSON.stringify(dir)}, ${JSON.stringify(wave.waveId)}, readTracksFile(${JSON.stringify(next)}), undefined, readIssue)`);
  assert.equal(queued.status, 0, queued.stderr);
  const taken = child(`intakeTracks(${JSON.stringify(dir)}, ${JSON.stringify(wave.waveId)}, ['codex/1-fixture'], undefined, { readIssue })`);
  assert.equal(taken.status, 0, taken.stderr);
  assert.deepEqual(JSON.parse(taken.stdout).taken.map(x => x.issue), [2, 3]);
  assert.deepEqual(JSON.parse(taken.stdout).finishedBranches, ['codex/1-fixture']);
  // #5602: the cheap check's form - counts, moves nothing.
  const peek = cli('intake', '--wave-id', wave.waveId, '--peek');
  assert.equal(peek.status, 0, peek.stderr);
  assert.deepEqual(JSON.parse(peek.stdout), { taken: [], pending: 0, finishedBranches: ['codex/1-fixture'], ignoredFinished: [], peek: true });
  const released = cli('release', '--wave-id', wave.waveId, '--children-stopped');
  assert.equal(released.status, 0, released.stderr);
  assert.deepEqual(JSON.parse(released.stdout).pendingNeverTaken, []);
});

test('#5562: admission records whether the wave takes rolling intake', async t => {
  for (const [args, expected] of [[{ tracks: [track(1)] }, true], [{ tracks: [track(1)], rollingIntake: false }, false]]) {
    const dir = fixture(t);
    await handleHook({ session_id: 'claude-fixture', tool_name: 'Workflow', tool_input: { name: 'wave', args } }, dir, async () => [], now, () => undefined, () => process.pid);
    assert.equal(markerOf(dir).rollingIntake, expected);
  }
});

test('#5562: a lane spawn after the first dispatch does not touch the state lock', async t => {
  // Merges may now hold the lock during a wave; a spawn must not fail on it.
  const { dir } = runningWave(t, { dispatchStarted: true });
  const lane = { session_id: 'fixture-owner', tool_name: 'Agent', tool_input: { prompt: 'WAVE-LANE: fixture' } };
  await withWaveStateLock(dir, () => handleHook(lane, dir));
  const fresh = runningWave(t, { dispatchStarted: false });
  await handleHook(lane, fresh.dir);
  assert.equal(markerOf(fresh.dir).dispatchStarted, true);
});

test('#5562: disjoint files merge during a running wave, pinned to the checked head', t => {
  const { dir } = runningWave(t);
  const io = mergeIo();
  assert.equal(guardedMerge(dir, '42', 'owner/repo', io), 'merged');
  assert.deepEqual(io.calls, [{ pr: '42', repo: 'owner/repo', sha: HEAD }]);
  assert.deepEqual(assertMergeAllowed(dir, '42', () => prFiles('docs/other.md')), { allowed: true, wave: 'rolling-wave', pr: 42, files: 1 });
  assert.deepEqual(assertMergeAllowed(dir, undefined, () => assert.fail('no PR, no read')), { allowed: true, wave: 'rolling-wave' });
});

test('#5562: without a marker the merge is exactly the old idle merge', t => {
  const dir = fixture(t);
  const io = mergeIo({ readHead: () => assert.fail('no head read without a wave'), readFiles: () => assert.fail('no file read without a wave') });
  guardedMerge(dir, '42', 'owner/repo', io);
  assert.deepEqual(io.calls, [{ pr: '42', repo: 'owner/repo', sha: undefined }]);
  assert.deepEqual(assertMergeAllowed(dir, '42', () => assert.fail('no file read without a wave')), { allowed: true, wave: null });
});

test('#5562: overlap with the running wave blocks and names the file and the track', t => {
  const { dir } = runningWave(t);
  const io = mergeIo({ readFiles: () => prFiles('docs/other.md', 'scripts/one.mjs') });
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', io), /PR #42 file scripts\/one\.mjs overlaps running wave track #1/);
  assert.deepEqual(io.calls, []);
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('SCRIPTS/one.mjs')), /track #1/);
  assert.throws(() => assertMergeAllowed(dir, '42', () => [{ filename: 'docs/moved.mjs', previous_filename: 'scripts/one.mjs' }]), /file scripts\/one\.mjs/, 'a rename out of an owned path counts');
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'])], ownSnapshot);
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('docs/two.md')), /track #2/, 'queued tracks are part of the active set');
});

test('#5562: a glob that stops mid-segment blocks a matching PR file', t => {
  const { dir } = runningWave(t, { tracks: [trackWith(1, ['scripts/wave-*.mjs'])] });
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('scripts/wave-policy.mjs')), /track #1/);
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', mergeIo({ readFiles: () => prFiles('scripts/wave-freeze.mjs') })), /track #1/);
  assert.equal(assertMergeAllowed(dir, '42', () => prFiles('scripts/wavx.mjs')).allowed, true);
});

test('#5562: files owned by a finished track are free to merge', t => {
  const { dir } = runningWave(t, { tracks: [trackWith(1, ['scripts/one.mjs']), trackWith(2, ['docs/two.md'])] });
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('scripts/one.mjs')), /track #1/);
  intakeTracks(dir, 'rolling-wave', ['feat/1-fixture'], ownSnapshot);
  assert.equal(assertMergeAllowed(dir, '42', () => prFiles('scripts/one.mjs')).allowed, true);
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('docs/two.md')), /track #2/);
});

test('#5562: legacy, malformed and ownership-less markers still block every merge', t => {
  const modernWithout = { waveId: 'w', runtime: 'claude', owner: 'o' };
  for (const body of ['{"fixture":true}', '{broken', JSON.stringify(modernWithout),
    JSON.stringify({ ...modernWithout, tracks: [{ issue: 1, branch: 'feat/1-x' }] }),
    JSON.stringify({ ...modernWithout, tracks: [trackWith(1, ['a.md'])], pendingTracks: 'x' })]) {
    const dir = fixture(t);
    writeFileSync(path.join(dir, 'wave-active.json'), body);
    assert.throws(() => assertMergeAllowed(dir, undefined, () => []), /merge blocked/, body);
    assert.throws(() => assertMergeAllowed(dir, '42', () => []), /merge blocked/, body);
    const io = mergeIo({ readHead: () => assert.fail('a broken marker blocks before any GitHub read'), readFiles: () => assert.fail('no file read') });
    assert.throws(() => guardedMerge(dir, '42', 'owner/repo', io), /merge blocked/, body);
    assert.deepEqual(io.calls, []);
  }
});

test('#5562: an unfinished or unreadable PR file list blocks (fail-closed)', t => {
  const { dir } = runningWave(t);
  const readers = [() => { throw Error('offline'); }, () => ({ message: 'Not Found' }), () => [null], () => [{ filename: '' }],
    () => [{ filename: 'docs/a.md', previous_filename: 7 }], () => flattenPrFilePages([[{ filename: 'docs/a.md' }]], 2)];
  for (const readFiles of readers) {
    assert.throws(() => assertMergeAllowed(dir, '42', readFiles), /merge blocked/);
    const io = mergeIo({ readFiles });
    assert.throws(() => guardedMerge(dir, '42', 'owner/repo', io), /merge blocked/);
    assert.deepEqual(io.calls, []);
  }
  assert.throws(() => flattenPrFilePages({ message: 'x' }, 1), /not an array/);
  assert.throws(() => flattenPrFilePages([[{ filename: 'a' }], { x: 1 }], 1), /not an array/);
  assert.throws(() => flattenPrFilePages([[{ filename: 'a' }]], undefined), /incomplete/);
  assert.deepEqual(flattenPrFilePages([[{ filename: 'a' }], [{ filename: 'b' }]], 2), [{ filename: 'a' }, { filename: 'b' }]);
  assert.deepEqual(flattenPrFilePages([[]], 0), []);
  assert.deepEqual(findOwnershipConflicts({ tracks: [trackWith(1, ['docs/x.md'])] }, prFiles('docs/y.md')), []);
});

test('#5562: a push between the overlap check and the merge blocks it', t => {
  const { dir } = runningWave(t);
  let reads = 0;
  const moved = mergeIo({ readHead: () => (reads++ === 0 ? 'a' : 'b').repeat(40) });
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', moved), /head changed/);
  assert.deepEqual(moved.calls, []);
  const unknown = mergeIo({ readHead: () => undefined });
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', unknown), /head unavailable/);
  assert.deepEqual(unknown.calls, []);
});

test('#5562: only the merge call holds the state lock; the GitHub reads happen before it', t => {
  const { dir } = runningWave(t);
  const lockFree = () => withWaveStateLock(dir, () => 'free', 1);
  let during;
  const io = mergeIo({
    readHead: () => { assert.equal(lockFree(), 'free', 'head read must not hold the lock'); return HEAD; },
    readFiles: () => { assert.equal(lockFree(), 'free', 'file read must not hold the lock'); return prFiles('docs/other.md'); },
    merge: () => { try { lockFree(); during = 'free'; } catch (e) { during = e.message; } },
  });
  guardedMerge(dir, '42', 'owner/repo', io);
  assert.match(during, /lock busy/, 'the merge itself runs under the same lock as admission and intake');
});

test('#5562: intake waits out a merge that holds the state lock longer than the default wait', async t => {
  const { dir } = runningWave(t);
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'])], ownSnapshot);
  const moduleUrl = new URL('./wave-policy.mjs', import.meta.url).href;
  const releaseSignal = new Int32Array(new SharedArrayBuffer(4));
  const holderSource = `
    import { parentPort, workerData } from 'node:worker_threads';
    import { withWaveStateLock } from ${JSON.stringify(moduleUrl)};
    const { dir, releaseSignal } = workerData;
    withWaveStateLock(dir, () => {
      parentPort.postMessage('locked');
      Atomics.wait(releaseSignal, 0, 0);
    });`;
  const holder = new Worker(new URL(`data:text/javascript,${encodeURIComponent(holderSource)}`), {
    workerData: { dir, releaseSignal },
  });
  const exited = new Promise(resolve => holder.once('exit', resolve));
  const release = () => {
    Atomics.store(releaseSignal, 0, 1);
    Atomics.notify(releaseSignal, 0);
  };
  const realWait = Atomics.wait;
  try {
    assert.deepEqual(await once(holder, 'message'), ['locked']);
    // Count retries instead of racing the scheduler against a fixed release time.
    const shortWait = t.mock.method(Atomics, 'wait', () => 'timed-out');
    assert.throws(() => updateWave(dir, 'rolling-wave', w => w), /lock busy/, 'default callers still give up');
    const shortBudget = shortWait.mock.callCount();
    shortWait.mock.restore();
    let retries = 0;
    t.mock.method(Atomics, 'wait', (...args) => {
      retries++;
      if (retries <= shortBudget) return 'timed-out';
      release();
      return realWait(...args);
    });
    const taken = intakeTracks(dir, 'rolling-wave', [], ownSnapshot);
    assert.deepEqual(taken.taken.map(x => x.issue), [2]);
  } finally {
    release();
    await exited;
  }
  assert.equal(await exited, 0);
});

test('#5562: assert-merge-allowed CLI passes without a marker and blocks a legacy one before GitHub', t => {
  const dir = fixture(t);
  const call = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('./wave-policy.mjs', import.meta.url)), 'assert-merge-allowed', '--run-dir', dir, ...a], { encoding: 'utf8' });
  assert.equal(call().status, 0);
  assert.equal(call('--pr', '42').status, 0, 'no marker: no GitHub read needed');
  assert.equal(call('--pr', 'abc').status, 2);
  writeFileSync(path.join(dir, 'wave-active.json'), '{"expiresAt":"2000-01-01"}');
  const blocked = call('--pr', '42');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /Wave marker exists but is legacy or malformed; merge blocked/);
});

// ===== #5677: guarded-merge ownership release + state-lock fallback =====

test('#5677: a track whose own PR is already merged no longer holds its files', t => {
  const { dir } = runningWave(t); // tracks: [trackWith(1, ['scripts/one.mjs'])]
  const merged = { mergedBranches: new Set(['feat/1-fixture']) };
  assert.equal(assertMergeAllowed(dir, '42', () => prFiles('scripts/one.mjs'), undefined, merged).allowed, true);
  const io = mergeIo({ readFiles: () => prFiles('scripts/one.mjs'), readMergedBranches: () => new Set(['feat/1-fixture']) });
  assert.equal(guardedMerge(dir, '42', 'owner/repo', io), 'merged');
  // Without the merged signal the same file still blocks - safety unchanged.
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('scripts/one.mjs')), /track #1/);
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', mergeIo({ readFiles: () => prFiles('scripts/one.mjs') })), /track #1/);
});

test('#5677: a track that never started (no worktree) does not hold its files', t => {
  const { dir } = runningWave(t, { tracks: [trackWith(1, ['scripts/one.mjs']), trackWith(2, ['docs/two.md'])] });
  // Track 1 never got a worktree (never started); track 2 is still running.
  const release = { hasWorktree: branch => branch !== 'feat/1-fixture' };
  assert.equal(assertMergeAllowed(dir, '42', () => prFiles('scripts/one.mjs'), undefined, release).allowed, true, 'never-started track releases its files');
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('docs/two.md'), undefined, release), /track #2/, 'a running track still blocks');
  const io = mergeIo({ readFiles: () => prFiles('scripts/one.mjs'), hasWorktree: () => false });
  assert.equal(guardedMerge(dir, '42', 'owner/repo', io), 'merged');
  // Without the hasWorktree signal the same file still blocks - safety unchanged.
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('scripts/one.mjs')), /track #1/);
});

test('a queued track that no lane has taken holds no files, even with an old worktree', t => {
  const { dir } = runningWave(t, { tracks: [trackWith(1, ['scripts/one.mjs'])], pendingTracks: [trackWith(2, ['docs/two.md'])] });
  const merge = file => guardedMerge(dir, '42', 'owner/repo', mergeIo({ readFiles: () => prFiles(file), hasWorktree: () => true }));
  assert.equal(merge('docs/two.md'), 'merged');
  assert.throws(() => merge('scripts/one.mjs'), /track #1/, 'a running track still blocks');
  // Without the signal the queued track still blocks: other callers are unchanged.
  assert.throws(() => assertMergeAllowed(dir, '42', () => prFiles('docs/two.md')), /track #2/);
});

test('#5677: a lock busy past the fallback wait degrades to a lock-free read instead of failing outright', async t => {
  const { dir } = runningWave(t); // tracks: [trackWith(1, ['scripts/one.mjs'])]
  const moduleUrl = new URL('./wave-policy.mjs', import.meta.url).href;
  const ready = path.join(dir, 'holder-ready');
  // A separate process holds the SAME state lock for ~1.2 s - longer than
  // the short fallback wait this test gives guardedMerge below.
  const holderScript = `import { writeFileSync } from 'node:fs';
    const { withWaveStateLock } = await import(process.argv[1]);
    withWaveStateLock(process.argv[2], () => { writeFileSync(process.argv[3], 'x'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); });`;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', holderScript, moduleUrl, dir, ready], { windowsHide: true });
  const exited = new Promise(resolve => holder.once('close', resolve));
  while (!existsSync(ready)) await new Promise(r => setTimeout(r, 25));
  let warnedMs;
  const disjoint = mergeIo({ readFiles: () => prFiles('docs/other.md'), warnLockFallback: ms => { warnedMs = ms; } });
  assert.equal(guardedMerge(dir, '42', 'owner/repo', disjoint, 200), 'merged', 'a non-conflicting merge succeeds via the lock-free fallback');
  assert.equal(warnedMs, 200, 'the fallback warns with the timeout it waited');
  // The fallback's read-only assessment still blocks a REAL conflict - every
  // existing safety check keeps running, just without the lock.
  const overlapping = mergeIo({ readFiles: () => prFiles('scripts/one.mjs') });
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', overlapping, 200), /track #1/);
  assert.equal(await exited, 0);
});

// ---------------------------------------------------------------- touches (#5997)
const withTouches = (n, ownership, touches, extra = {}) => trackWith(n, ownership, { touches, ...extra });

test('#5997: tracks without touches behave exactly as before (backward compatible)', () => {
  const a = trackWith(1, ['scripts/a.mjs']), b = trackWith(2, ['scripts/b.mjs']);
  assert.deepEqual(validateTracks([a, b]), [a, b]);
  assert.deepEqual(trackTouches(a), []);
  assert.deepEqual(trackTouches({ ...a, touches: [] }), []);
  assert.deepEqual(sharedTouchPlan([a, b]), { shared: [], mergeOrder: [] });
  assert.throws(() => validateTracks([a, trackWith(2, ['scripts/a.mjs'])]), /ownership overlap/);
  assert.deepEqual(assertCompatibleWithActive([a], [b]), { shared: [], mergeOrder: [] });
  assert.throws(() => assertCompatibleWithActive([a], [trackWith(2, ['scripts/a.mjs'])]), /ownership overlap with running #1/);
});

test('#5997: admission matrix - ownership vs ownership and ownership vs touches block, touches vs touches is allowed', () => {
  const shared = 'frontend/src/pages/Shared.jsx';
  // own vs own: blocks (unchanged)
  assert.throws(() => validateTracks([trackWith(1, [shared]), trackWith(2, [shared])]), /ownership overlap/);
  // own vs other's touches: blocks in both orders, and for directories/globs
  assert.throws(() => validateTracks([trackWith(1, [shared]), withTouches(2, ['b/x.mjs'], [shared])]), /touches/);
  assert.throws(() => validateTracks([withTouches(2, ['b/x.mjs'], [shared]), trackWith(1, [shared])]), /touches/);
  assert.throws(() => validateTracks([trackWith(1, ['frontend/src/pages']), withTouches(2, ['b/x.mjs'], [shared])]), /too broad/);
  assert.throws(() => validateTracks([trackWith(1, ['frontend/src/pages/Sh*']), withTouches(2, ['b/x.mjs'], [shared])]), /touches/);
  // touches vs touches: allowed
  const a = withTouches(1, ['a/x.mjs'], [shared]), b = withTouches(2, ['b/x.mjs'], [shared]);
  assert.deepEqual(validateTracks([a, b]), [a, b]);
  // a track's own touches may overlap its own ownership (same branch)
  assert.doesNotThrow(() => validateTracks([withTouches(1, [shared], [shared])]));
  // touches follow the same path rules as ownership
  assert.throws(() => validateTracks([withTouches(1, ['a/x.mjs'], ['docs/now.md'])]), /reserved/);
  assert.throws(() => validateTracks([withTouches(1, ['a/x.mjs'], ['*.md'])]), /too broad/);
  assert.throws(() => validateTracks([withTouches(1, ['a/x.mjs'], '/etc')]), /touches/);
  assert.throws(() => validateTracks([withTouches(1, ['a/x.mjs'], [5])]), /touches/);
});

test('#5997: shared touches are listed and a merge order is derived (smallest footprint first, then issue number)', () => {
  const shared = 'frontend/src/pages/Shared.jsx';
  const big = withTouches(3, ['a/1.mjs', 'a/2.mjs'], [shared]);
  const small = withTouches(7, ['b/1.mjs'], [shared]);
  const alone = withTouches(9, ['c/1.mjs'], ['c/only.mjs']);
  const same = withTouches(5, ['d/1.mjs'], [shared]);
  const plan = sharedTouchPlan([big, small, alone, same]);
  assert.deepEqual(plan.shared, [{ path: shared, issues: [3, 5, 7] }]);
  assert.deepEqual(plan.mergeOrder, [5, 7, 3]);
  // a directory touch overlapping a file touch is listed under the more specific path
  const dir = sharedTouchPlan([withTouches(1, ['a/x'], ['frontend/src/pages']), withTouches(2, ['b/x'], [shared])]);
  assert.deepEqual(dir.shared, [{ path: shared, issues: [1, 2] }]);
});

test('#5997: the touches rules also hold against the running wave (assertCompatibleWithActive)', () => {
  const shared = 'frontend/src/pages/Shared.jsx';
  const active = [withTouches(1, ['a/x.mjs'], [shared])];
  assert.throws(() => assertCompatibleWithActive(active, [trackWith(2, [shared])]), /overlaps running #1's touches/);
  assert.throws(() => assertCompatibleWithActive(active, [trackWith(2, ['frontend/src/pages'])]), /overlaps running #1's touches/);
  assert.throws(() => assertCompatibleWithActive([trackWith(1, [shared])], [withTouches(2, ['b/x.mjs'], [shared])]), /touches overlap with running #1's ownership/);
  const plan = assertCompatibleWithActive(active, [withTouches(2, ['b/x.mjs'], [shared])]);
  assert.deepEqual(plan, { shared: [{ path: shared, issues: [1, 2] }], mergeOrder: [1, 2] });
});

test('#5997: admission stores the shared files in the marker; a marker without sharing stays unchanged', async t => {
  const dir = fixture(t);
  const shared = 'frontend/src/pages/Shared.jsx';
  const wave = await acquireWave(dir, { ...request('claude'), tracks: [withTouches(1, ['a/x.mjs'], [shared]), withTouches(2, ['b/x.mjs'], [shared])] }, async () => []);
  assert.deepEqual(wave.sharedTouches, { shared: [{ path: shared, issues: [1, 2] }], mergeOrder: [1, 2] });
  const dir2 = fixture(t);
  const plain = await acquireWave(dir2, request('claude'), async () => []);
  assert.equal('sharedTouches' in plain, false);
});

test('#5997: enqueue allows touches vs touches, reports them, and rejects ownership vs touches', t => {
  const shared = 'frontend/src/pages/Shared.jsx';
  const { dir, file } = runningWave(t, { tracks: [withTouches(1, ['scripts/one.mjs'], [shared])] });
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(2, [shared], { designGo: 'fixture' })], ownSnapshot), /overlaps running #1's touches/);
  const result = enqueueTracks(dir, 'rolling-wave', [withTouches(2, ['scripts/two.mjs'], [shared])], ownSnapshot);
  assert.deepEqual(result.sharedTouches, { shared: [{ path: shared, issues: [1, 2] }], mergeOrder: [1, 2] });
  // the marker carries the current plan (CodeRabbit)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).sharedTouches, result.sharedTouches);
  // the report covers the whole active set, so it still lists the earlier share
  assert.deepEqual(enqueueTracks(dir, 'rolling-wave', [trackWith(3, ['scripts/three.mjs'])], ownSnapshot).sharedTouches.mergeOrder, [1, 2]);
  // a wave without any share has no sharedTouches key
  const plain = runningWave(t);
  assert.equal('sharedTouches' in enqueueTracks(plain.dir, 'rolling-wave', [trackWith(3, ['scripts/three.mjs'])], ownSnapshot), false);
});

test('#5997: wave.js mirror of sharedTouchPlan gives the same plan as wave-policy.mjs (drift guard)', () => {
  const src = readFileSync(fileURLToPath(new URL('../.claude/workflows/wave.js', import.meta.url)), 'utf8');
  const start = src.indexOf('function touchPrefix(');
  const end = src.indexOf('// Hvad EET spor deler');
  assert.ok(start > 0 && end > start, 'mirror block not found in wave.js');
  const mirror = new Function(`${src.slice(start, end)}; return sharedTouchPlan;`)();
  const shared = 'frontend/src/pages/Shared.jsx';
  const sets = [
    [],
    [trackWith(1, ['a/x.mjs']), trackWith(2, ['b/x.mjs'])],
    [withTouches(3, ['a/1.mjs', 'a/2.mjs'], [shared]), withTouches(7, ['b/1.mjs'], [shared]), withTouches(9, ['c/1.mjs'], ['c/only.mjs']), withTouches(5, ['d/1.mjs'], ['Frontend\\src\\pages'])],
    [withTouches(1, ['a/x'], ['scripts/wave-*.mjs']), withTouches(2, ['b/x'], ['scripts/wave-policy.mjs']), withTouches(4, ['c/x'], ['scripts/wavx.mjs'])],
    [withTouches(1, ['a/x'], ['fixtures/shared///']), withTouches(2, ['b/x'], ['fixtures/shared/file.mjs'])],
  ];
  for (const set of sets) assert.deepEqual(mirror(set), sharedTouchPlan(set));
});

test('#5997: a malformed touches field in the marker fails closed; touches never block a merge by themselves', t => {
  const shared = 'frontend/src/pages/Shared.jsx';
  const bad = runningWave(t, { tracks: [{ ...trackWith(1, ['scripts/one.mjs']), touches: 'nope' }] });
  assert.throws(() => assertMergeAllowed(bad.dir, 42, () => prFiles('docs/other.md')), /malformed touches/);
  const ok = runningWave(t, { tracks: [withTouches(1, ['scripts/one.mjs'], [shared])] });
  assert.equal(assertMergeAllowed(ok.dir, 42, () => prFiles(shared)).allowed, true);
  assert.throws(() => assertMergeAllowed(ok.dir, 42, () => prFiles('scripts/one.mjs')), /overlaps running wave track #1/);
});

// ===== #6344: effort, automatisk opus og design-gate =====

test('#6344: risky files force opus/high and name the reason; plain tracks keep model and effort', () => {
  const plain = requiredModel(trackWith(1, ['scripts/x.mjs']));
  assert.deepEqual(plain, { model: 'sonnet', effort: 'medium', upgraded: false, reasons: [] });
  assert.equal(requiredModel(trackWith(1, ['scripts/x.mjs'], { effort: 'low' })).effort, 'low');
  const cases = [
    [['backend/lib/engine/v4/mechanics/x.ts'], /motor/],
    [['database/2026-10-08-x.sql'], /migration\/RLS/],
    [['supabase/migrations/x.sql'], /migration\/RLS/],
    [['backend/lib/billingCheckout.js'], /penge\/billing/],
    [['backend/lib/economyEngine.js'], /penge\/oekonomi/],
    [['backend/lib/authTokenVerification.js'], /sikkerhed/],
    [['.github/workflows/rls-audit.yml'], /sikkerhed/],
    [['.github/workflows/security-grants-audit.yml'], /sikkerhed/],
    [['backend/'], /motor/], // a broad ownership covers the engine: conservative upgrade
    [['backend/lib/billing*'], /penge\/billing/],
  ];
  for (const [ownership, why] of cases) {
    const r = requiredModel(trackWith(1, ownership));
    assert.equal(r.model, 'opus', ownership[0]);
    assert.equal(r.effort, 'high', ownership[0]);
    assert.equal(r.upgraded, true, ownership[0]);
    assert.match(r.reasons.join('; '), why, ownership[0]);
  }
  // touches count too, and an explicit low effort is still raised
  const viaTouch = requiredModel(withTouches(1, ['scripts/x.mjs'], ['backend/lib/engine/v4/y.ts'], { effort: 'low' }));
  assert.deepEqual([viaTouch.model, viaTouch.effort, viaTouch.upgraded], ['opus', 'high', true]);
  // already opus/high: no upgrade to report, but the reasons are still known
  const already = requiredModel(trackWith(1, ['database/x.sql'], { model: 'opus', effort: 'high' }));
  assert.equal(already.upgraded, false);
  // prose about auth/RLS is not security code; neighbours of risky paths are not risky
  for (const own of ['docs/security-notes.md', '.claude/learnings/2026-05-22-rls-x.md', 'backend/lib/prizeFixture.js', 'backend/lib/engineering.js', 'scripts/wave-policy.mjs']) {
    assert.equal(requiredModel(trackWith(1, [own])).model, 'sonnet', own);
  }
});

test('#6344: the design gate blocks player-facing ownership without designGo, with three exemptions', () => {
  for (const own of ['frontend/src/pages/X.jsx', 'frontend/public/locales/en/common.json', 'frontend/public/locales/da/help.json', 'frontend/', 'frontend/src/pages/X*']) {
    assert.deepEqual(designGateHits(trackWith(1, [own])), [own], own);
    assert.throws(() => assertDesignGate([trackWith(1, [own])]), /Design gate.*#1/, own);
  }
  const ui = ['frontend/src/pages/X.jsx'];
  assert.deepEqual(designGateHits(trackWith(1, ui, { designGo: '8/10 #1234' })), []);
  assert.deepEqual(designGateHits(trackWith(1, ui, { kind: 'investigate' })), []);
  assert.deepEqual(designGateHits(trackWith(1, ui, { noVisibleChange: true, noVisibleReason: 'refactor, same markup' })), []);
  // half an exemption is no exemption
  for (const extra of [{ designGo: '' }, { designGo: '   ' }, { designGo: true }, { noVisibleChange: true }, { noVisibleChange: true, noVisibleReason: ' ' }, { noVisibleChange: 'yes', noVisibleReason: 'x' }]) {
    assert.deepEqual(designGateHits(trackWith(1, ui, extra)), ui, JSON.stringify(extra));
  }
  assert.throws(() => assertDesignGate([trackWith(1, ui, { noVisibleChange: true })]), /noVisibleReason/);
  // not player-facing: backend, scripts, frontend tooling outside src/locales; touches never gate
  assert.deepEqual(designGateHits(trackWith(1, ['backend/routes/x.js', 'scripts/x.mjs', 'frontend/scripts/x.mjs', 'frontend/e2e/x.spec.js'])), []);
  assert.deepEqual(designGateHits(withTouches(1, ['scripts/x.mjs'], ['frontend/src/pages/X.jsx'])), []);
});

test('#6344: admission and enqueue refuse a player-facing track without designGo and leave no marker change', async t => {
  const dir = fixture(t);
  const ui = trackWith(1, ['frontend/src/pages/X.jsx']);
  await assert.rejects(acquireWave(dir, { ...request('claude'), tracks: [ui] }, async () => []), /Design gate/);
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false, 'no marker written');
  await assert.rejects(acquireWave(dir, { ...request('codex'), tracks: [ui] }, async () => []), /Design gate/, 'Codex shares the admission');
  const ok = await acquireWave(dir, { ...request('claude'), tracks: [{ ...ui, designGo: '8/10' }] }, async () => []);
  assert.equal(ok.state, 'running');
  const { dir: running, file } = runningWave(t);
  const before = readFileSync(file, 'utf8');
  assert.throws(() => enqueueTracks(running, 'rolling-wave', [trackWith(2, ['frontend/src/pages/Y.jsx'])], ownSnapshot), /Design gate.*#2/);
  assert.equal(readFileSync(file, 'utf8'), before);
  enqueueTracks(running, 'rolling-wave', [trackWith(2, ['frontend/src/pages/Y.jsx'], { noVisibleChange: true, noVisibleReason: 'test only' })], ownSnapshot);
  assert.deepEqual(markerOf(running).pendingTracks.map(x => x.issue), [2]);
});

test('#6344: enqueue refuses an unknown effort (wave.js would skip it later)', t => {
  const { dir, file } = runningWave(t);
  const before = readFileSync(file, 'utf8');
  for (const effort of ['max', 'High', null, 3]) {
    assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'], { effort })], ownSnapshot), /Invalid effort for #2/);
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  enqueueTracks(dir, 'rolling-wave', [trackWith(2, ['docs/two.md'], { effort: 'high' })], ownSnapshot);
});

test('#6344: wave.js mirror of requiredModel/designGateHits matches wave-policy.mjs, and lanes get effort (drift guard)', () => {
  const src = readFileSync(fileURLToPath(new URL('../.claude/workflows/wave.js', import.meta.url)), 'utf8');
  const start = src.indexOf('const TRACK_EFFORTS = [');
  const end = src.indexOf('// Slut paa #6344-spejlingen.');
  assert.ok(start > 0 && end > start, 'mirror block not found in wave.js');
  const mirror = new Function(`${src.slice(start, end)}; return { requiredModel, designGateHits };`)();
  const ui = 'frontend/src/pages/X.jsx';
  const sets = [
    trackWith(1, ['scripts/x.mjs']),
    trackWith(1, ['scripts/x.mjs'], { effort: 'low' }),
    trackWith(1, ['backend/lib/engine/v4/x.ts']),
    trackWith(1, ['Backend\\lib\\Economy*', 'database/']),
    trackWith(1, ['backend/lib/authTokenVerification.js'], { model: 'opus', effort: 'high' }),
    trackWith(1, ['docs/rls.md', '.claude/learnings/auth.md']),
    withTouches(1, ['scripts/x.mjs'], ['supabase/migrations/x.sql']),
    trackWith(1, [ui]),
    trackWith(1, [ui], { designGo: '8/10' }),
    trackWith(1, [ui], { kind: 'investigate' }),
    trackWith(1, [ui], { noVisibleChange: true }),
    trackWith(1, [ui], { noVisibleChange: true, noVisibleReason: 'x' }),
    trackWith(1, ['frontend/public/locales/en/help.json', 'frontend/']),
    withTouches(1, ['scripts/x.mjs'], [ui]),
  ];
  for (const t of sets) {
    assert.deepEqual(mirror.requiredModel(t), requiredModel(t), JSON.stringify(t));
    assert.deepEqual(mirror.designGateHits(t), designGateHits(t), JSON.stringify(t));
  }
  // every lane/recovery/fix agent() call that passes the track's model also passes its effort
  const calls = src.match(/model: track\.model(?:, effort: track\.effort)? \}/g) || [];
  assert.ok(calls.length >= 4, 'expected lane, recovery, investigate and fix calls');
  for (const c of calls) assert.match(c, /effort: track\.effort/);
});

test('#6861 (Codex P1): an expected head pins the merge even without a wave, and a changed head blocks it', t => {
  const idle = fixture(t);
  const io = mergeIo({ readHead: () => assert.fail('no head read without a wave'), readFiles: () => assert.fail('no file read without a wave') });
  const verified = 'e'.repeat(40); // != HEAD
  guardedMerge(idle, '42', 'owner/repo', io, 50, verified);
  assert.deepEqual(io.calls, [{ pr: '42', repo: 'owner/repo', sha: verified }]);
  const { dir } = runningWave(t);
  assert.throws(() => guardedMerge(dir, '42', 'owner/repo', mergeIo(), 50, verified), /head changed after verification/);
});

// #7336: byggestoppet sidder i den delte admission, saa begge runtimes rammes.
function withBuildStop(t, cfg) {
  const dir = fixture(t);
  const file = path.join(dir, 'build-stop.json');
  writeFileSync(file, JSON.stringify({ active: true, since: '2026-10-29', finishList: [{ issue: 2, area: 'race-engine' }], cleanupList: [], brandList: [{ issue: 3, reason: 'live og forkert', since: '2026-10-29' }], ...cfg }));
  const log = path.join(dir, 'brand-log.jsonl');
  const before = { file: process.env.CZ_BUILD_STOP_FILE, log: process.env.CZ_BUILD_STOP_LOG };
  process.env.CZ_BUILD_STOP_FILE = file;
  process.env.CZ_BUILD_STOP_LOG = log;
  t.after(() => { process.env.CZ_BUILD_STOP_FILE = before.file; process.env.CZ_BUILD_STOP_LOG = before.log; });
  return { log };
}

test('#7336: acquireWave afviser nyt arbejde under byggestop, foer markoeren skrives', async (t) => {
  withBuildStop(t);
  for (const runtime of ['claude', 'codex']) {
    const dir = fixture(t);
    await assert.rejects(acquireWave(dir, { ...request(runtime), tracks: [track(1)] }, async () => []), /Byggestop.*#1/);
    assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
  }
});

test('#7336: acquireWave optager finish- og brand-spor og logger kun brand', async (t) => {
  const { log } = withBuildStop(t);
  const dir = fixture(t);
  await acquireWave(dir, { ...request('claude'), tracks: [track(2), track(3)] }, async () => []);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map(l => [l.issue, l.channel]), [[3, 'claude']]);
});

test('#7336: rullende optag afviser nyt arbejde under byggestop', (t) => {
  withBuildStop(t);
  const { dir } = runningWave(t);
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(9, ['docs/nine.md'])], ownSnapshot), /Byggestop.*#9/);
});

test('#7336: en loggefejl ruller optaget tilbage og efterlader ingen markoer', async (t) => {
  withBuildStop(t);
  const dir = fixture(t);
  process.env.CZ_BUILD_STOP_LOG = dir; // en mappe kan ikke appendes til
  await assert.rejects(acquireWave(dir, { ...request('claude'), tracks: [track(3)] }, async () => []));
  assert.equal(existsSync(path.join(dir, 'wave-active.json')), false);
});

test('#7336: brand-loggen ligger i boelgens run-dir, ikke i kodens checkout', async (t) => {
  withBuildStop(t);
  delete process.env.CZ_BUILD_STOP_LOG;
  const dir = fixture(t);
  await acquireWave(dir, { ...request('codex'), tracks: [track(3)] }, async () => []);
  const line = JSON.parse(readFileSync(path.join(dir, 'build-stop-brand-log.jsonl'), 'utf8').trim());
  assert.deepEqual([line.issue, line.channel], [3, 'codex']);
});

test('#7336: en loggefejl ved rullende optag koeer intet', (t) => {
  withBuildStop(t);
  const { dir } = runningWave(t);
  process.env.CZ_BUILD_STOP_LOG = dir; // en mappe kan ikke appendes til
  assert.throws(() => enqueueTracks(dir, 'rolling-wave', [trackWith(3, ['docs/three.md'])], ownSnapshot));
  assert.equal((markerOf(dir).pendingTracks || []).length, 0);
});
