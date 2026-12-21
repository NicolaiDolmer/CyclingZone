#!/usr/bin/env node
// Codex wave entry. No merge or broad process/worktree cleanup is performed.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { acquireWave, releaseWave, finishTracks, finalizeObservedWave, refreshObservedChildren, LONG_LOCK_ATTEMPTS, readWave, updateWave, hostBootId, validateTracks, getOpenPrs, getIssue, sharedRunDir, REPO } from './wave-policy.mjs';
import { generateBrief } from './make-wave-brief.mjs';
import { parseIssueRefs } from './merge-queue-closeout.mjs';
import { observeChildClose, persistChildStop, allChildrenObservedStopped } from './wave-child-lifecycle.mjs';
import { prepareWindowsJob, readJobProof } from './wave-windows-job.mjs';
import { assertBuildStop } from './lib/build-stop.mjs';
import { assertLaneCount, hostLaneCap } from './wave-capacity.mjs';
import { classifyStall, commitAgeMinutes, resolveTrackTimeoutMinutes, WAVE_FREEZE } from './wave-freeze.mjs';

const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const save = (p, data) => fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n');
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 30000 }).trim();
const gh = (...args) => JSON.parse(execFileSync('gh', [...args, '--repo', REPO], { encoding: 'utf8', timeout: 30000 }));

function modelSelection(role, track) {
  if (role !== 'reviewer') return { model: track.model ?? null, effort: track.effort ?? null };
  return {
    model: track.reviewerModel ?? track.model ?? null,
    // A newly selected model must not inherit another model's effort setting.
    effort: track.reviewerEffort ?? (track.reviewerModel ? null : track.effort ?? null),
  };
}

export function executionPlan(options, limit = hostLaneCap()) {
  const tracks = validateTracks(options.tracks);
  const lanes = options.lanes === undefined ? 2 : options.lanes;
  // #6615: cap per machine (scripts/wave-capacity.json), shared with wave-policy.mjs.
  assertLaneCount(lanes, limit);
  for (const track of tracks) {
    for (const key of ['model', 'effort', 'reviewerModel', 'reviewerEffort']) {
      if (track[key] !== undefined && (typeof track[key] !== 'string' || !track[key].trim())) {
        throw Error(`${key} must be a non-empty string for #${track.issue}`);
      }
    }
  }
  return {
    requestedLanes: options.lanes ?? null,
    lanes: Math.min(lanes, tracks.length),
    laneSource: options.lanes === undefined ? 'default' : 'explicit',
    verifyMax: 2,
    models: tracks.map(track => ({ issue: track.issue, worker: modelSelection('worker', track), reviewer: modelSelection('reviewer', track) })),
  };
}

// #7027: the Windows sandbox keeps everything under .git read-only, even when
// added with --add-dir (measured 21/10), so writers run git writes through
// command-only escalation (see WRITER_GIT_RULE). gh and npm need the network,
// which workspace-write turns off by default.
export const WRITER_GIT_RULE = 'Git metadata under .git is always read-only in this sandbox. Run every git command that writes (fetch, pull, rebase, commit, push) with command-only escalation through automatic approval review; never disable the sandbox, add writable directories or change config. A git write that fails without that escalation is not a blocker: request it and retry once.';

export function writerBrief(brief) {
  // The shared brief uses bash on PATH; the Windows wrapper resolves Git Bash.
  return brief.replace(/bash ("[^"\r\n]+\/guard-commit-branch)\.sh" (\S+) ("[^"\r\n]+") && /g,
    (_, guard, branch, dir) => `pwsh -File ${guard}.ps1" "${branch}" ${dir}; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; `);
}

export function childArgs(role, track, schema, output) {
  // Investigate tracks need scratch writes and network for evidence (e.g. a
  // prod SELECT) but no escalation; validateResult fails them if they leave the
  // worktree dirty, and .git stays read-only regardless.
  const sandbox = role === 'reviewer' ? ['--sandbox', 'read-only']
    : track.kind === 'investigate' ? ['--sandbox', 'workspace-write'] : ['--approve-for-me'];
  const args = ['exec', '-C', track.worktree, ...sandbox, '--json', '--output-schema', schema, '--output-last-message', output];
  if (role !== 'reviewer') args.push('-c', 'sandbox_workspace_write.network_access=true');
  const selection = modelSelection(role, track);
  if (selection.model) args.push('--model', selection.model);
  if (selection.effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(selection.effort)}`);
  // No model override by default. Scratch is per track, never a shared root.
  if (role !== 'reviewer') args.push('--add-dir', track.scratch);
  args.push('-');
  return args;
}

function resultSchema(role) {
  const properties = role === 'reviewer'
    ? { verdict: { type: 'string', enum: ['approved', 'changes_requested'] }, findings: { type: 'array', items: { type: 'string' } } }
    : { status: { type: 'string', enum: ['ready', 'blocked'] }, summary: { type: 'string' }, tests: { type: 'array', items: { type: 'string' } } };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

export async function runWave(options, supplied = {}) {
  const { root, runDir, owner } = options;
  const tracks = validateTracks(options.tracks);
  const deps = { now: () => Date.now(), bootId: hostBootId, readPrs: getOpenPrs, readIssue: getIssue, laneLimit: hostLaneCap, ...supplied };
  const execution = executionPlan(options, deps.laneLimit());
  const wave = await acquireWave(runDir, { runtime: 'codex', owner, pid: process.pid, bootId: deps.bootId(), dispatchStarted: false, processTracking: 'registered', children: [], cwd: root, now: deps.now(), tracks }, deps.readPrs, deps.readIssue);
  const evidence = path.join(runDir, 'waves', wave.waveId);
  fs.mkdirSync(evidence, { recursive: true });
  const report = path.join(evidence, 'report.json');
  const results = [], prepared = [];
  const outcome = { results, report, waveId: wave.waveId, cleanup: 'pending' };
  let terminationConfirmed = true, stopWave = false;
  const controller = new AbortController();
  const onSignal = () => { stopWave = true; controller.abort(); };
  process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
  let children = [], draining = false, released = false;
  const checkpoint = cleanup => {
    let current;
    try { current = readWave(runDir); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (current?.waveId === wave.waveId) children = current.children || [];
    outcome.cleanup = cleanup;
    save(report, { waveId: wave.waveId, runtime: 'codex', execution, results, cleanup, children,
      unstarted: tracks.filter(t => !results.some(r => r.branch === t.branch)).map(t => t.issue) });
  };
  let completing = null;
  const complete = () => {
    if (!draining || released) return Promise.resolve();
    if (completing) return completing;
    completing = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          let current = updateWave(runDir, wave.waveId, row => ({ ...row, state: 'draining', registrationClosed: true,
            terminationUnaccounted: !terminationConfirmed && !(row.children || []).length }), LONG_LOCK_ATTEMPTS);
          current = refreshObservedChildren(runDir, wave.waveId, deps.now(), undefined, LONG_LOCK_ATTEMPTS);
          checkpoint('retained-unconfirmed-child');
          if (process.platform !== 'win32' && terminationConfirmed && !allChildrenObservedStopped(current)) {
            // Preserve the existing non-Windows normal-release contract; no new same-boot opt-in.
            releaseWave(runDir, wave.waveId, true); released = true;
          } else released = finalizeObservedWave(runDir, wave.waveId, deps.now(), undefined, LONG_LOCK_ATTEMPTS).released;
          checkpoint(released ? 'owned-marker-only' : 'retained-unconfirmed-child');
          return;
        } catch (error) {
          checkpoint('retained-unconfirmed-child');
          if (!/Wave state lock busy/.test(error.message) || attempt === 2) return;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
    })().finally(() => { completing = null; });
    return completing;
  };
  const context = { root, runDir, evidence, wave, signal: controller.signal, now: deps.now,
    onChildStopped: complete, registrationClosed: () => draining };
  try {
    updateWave(runDir, wave.waveId, current => ({ ...current, dispatchStarted: true }));
    // Setup is serial: Git metadata and dependency setup must not race.
    for (const t of tracks) {
      if (controller.signal.aborted) throw Error('Wave interrupted during setup');
      await deps.prefilter(t, context);
      const preparedTrack = await deps.prepare(t, context);
      if (preparedTrack.kind !== 'investigate') await deps.verifyPermissions(preparedTrack, context);
      prepared.push(preparedTrack);
    }
    let next = 0;
    async function lane() {
      while (!stopWave && next < prepared.length) {
        const track = prepared[next++];
        const row = { issue: track.issue, branch: track.branch, worktree: track.worktree, state: 'running', reviews: 0, startedAt: deps.now() };
        results.push(row); checkpoint('pending');
        let writerStarted = false, terminationUnconfirmed = false;
        try {
          // Recheck live state directly before every writer, including a fixer.
          // No PR-count re-check: the shared cap was removed (ejer-beslutning
          // 22/9, #5510). The per-machine lane cap (#6615) and the verify semaphore (2) remain the brake.
          await deps.prefilter(track, context);
          writerStarted = true;
          row.worker = await deps.runAgent('worker', track, context);
          if (row.worker?.status !== 'ready') throw Error('Worker reported blocked or invalid result');
          row.evidence = await deps.validateResult(track, context);
          for (let round = 0; round < 2; round++) {
            row.state = 'review'; checkpoint('pending');
            row.review = await deps.runAgent('reviewer', track, { ...context, worker: row.worker, round });
            row.reviews++;
            if (row.review?.verdict === 'approved' && Array.isArray(row.review.findings) && !row.review.findings.length) {
              row.state = 'ready'; break;
            }
            if (row.review?.verdict !== 'changes_requested' || !Array.isArray(row.review.findings)) throw Error('Invalid independent review');
            row.state = 'changes_requested';
            if (round === 1) break;
            await deps.prefilter(track, context);
            row.worker = await deps.runAgent('fixer', track, { ...context, review: row.review });
            if (row.worker?.status !== 'ready') throw Error('Fixer blocked');
            row.evidence = await deps.validateResult(track, context);
          }
        } catch (e) {
          row.state = 'blocked'; row.error = e.message;
          if (e.terminationUnconfirmed) { terminationUnconfirmed = true; terminationConfirmed = false; stopWave = true; controller.abort(); }
          if (e.stopsWave) { stopWave = true; controller.abort(); }
        }
        // A blocked writer can still leave an open draft. Check live, after
        // the last child stopped, before handing its files back to the queue.
        try {
          if (row.state === 'blocked' && writerStarted && !terminationUnconfirmed) row.openPr = await deps.hasOpenPr(track);
          if (row.state === 'ready' || row.openPr) {
            row.finishedAt = deps.now();
            checkpoint('pending');
            finishTracks(runDir, wave.waveId, [track.branch]);
          }
        } catch (error) {
          row.state = 'blocked';
          row.finishError = error.message;
        }
        row.finishedAt ??= deps.now();
        checkpoint('pending');
      }
    }
    // At most one child process per lane (host cap, #6615), reviewers included; each lane reviews
    // serially with a fresh process. Main session remains the architect.
    const count = execution.lanes;
    await Promise.all(Array.from({ length: count }, lane));
    return outcome;
  } finally {
    process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
    draining = true; stopWave = true; controller.abort();
    await complete();
    // Never remove worktrees: unmerged branches and evidence are retained.
  }
}

export function codexCommand({ platform = process.platform, localAppData = process.env.LOCALAPPDATA, discover = () => JSON.parse(execFileSync('pwsh',
  ['-NoProfile', '-Command', '@(Get-Command codex -All -ErrorAction Stop | ForEach-Object { $_.Source }) | ConvertTo-Json -Compress'],
  { encoding: 'utf8', timeout: 10000 }).trim()) } = {}) {
  if (platform !== 'win32') return { file: 'codex', prefix: [] };
  const discovered = discover();
  const sources = (Array.isArray(discovered) ? discovered : [discovered]).filter(source => typeof source === 'string' && source.trim());
  // Desktop app updates its bundled CLI independently of the npm shim. Prefer
  // the app binary already on PATH; do not pin a version/hash or change models.
  const appBin = localAppData && `${path.win32.resolve(localAppData, 'OpenAI', 'Codex', 'bin').toLowerCase()}\\`;
  const source = sources.find(candidate => appBin
    && path.win32.resolve(candidate).toLowerCase().startsWith(appBin)
    && path.win32.basename(candidate).toLowerCase() === 'codex.exe') || sources[0];
  if (!source) throw Error('No Codex CLI found');
  return path.win32.extname(source).toLowerCase() === '.ps1'
    ? { file: 'pwsh', prefix: ['-NoProfile', '-File', source] } : { file: source, prefix: [] };
}

export function agentSpawnOptions(worktree, waveId, parentEnv = process.env) {
  return { cwd: worktree, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...parentEnv, CZ_WAVE_ID: waveId, CZ_VERIFY_RUNTIME: 'codex' } };
}

export async function runAgent(role, track, context) {
  const label = `${role}-${context.round || 0}`;
  const output = path.join(track.scratch, `${label}-result.json`);
  const schema = path.join(track.scratch, `${label}-schema.json`);
  save(schema, resultSchema(role));
  if (fs.existsSync(output)) throw Error(`Refusing stale result: ${output}`);
  const command = codexCommand();
  const prompt = context.fixturePrompt || (role === 'permission-probe'
    ? `Run ONLY the local Git metadata write probe, not project implementation. Execute node ${JSON.stringify(path.join(context.root,'scripts/codex-git-write-probe.mjs'))} --worktree ${JSON.stringify(track.worktree)} --branch ${JSON.stringify(track.branch)} --out ${JSON.stringify(path.join(track.scratch,'git-permissions.json'))}. If sandbox permissions block this specific command, request command-only escalation through automatic approval review. Do not disable sandboxing, add writable directories, change config, start agents, or touch main/other branches. Report ready only after the probe artifact says ok=true; otherwise blocked with the precise reason.`
    : role === 'reviewer'
    ? `READ-ONLY independent review. Read the brief below, inspect git diff ${track.reviewBase || track.base}...HEAD and tests. Do not trust the worker's summary. Check scope, ownership, requirements, SSOT, test evidence, privacy and regressions. No writes or agents. Approve only if there are no blocking findings.\n${track.brief}`
    : track.kind === 'investigate'
    ? `${track.brief}\nCodex runtime: the orchestrator already fetched origin/main into ${track.worktree} and saved the issue with comments in ${path.join(track.scratch, 'issue.md')}; skip git fetch/pull (.git is read-only). Network is on for read-only evidence (gh, prod SELECT). Write evidence only in ${track.scratch}; leave the worktree unchanged or the track fails. No agents.\n`
    : `${role === 'fixer' ? `Fix only these independently found issues: ${JSON.stringify(context.review)}\n` : ''}${writerBrief(track.brief)}\nCodex runtime: work ONLY in ${track.worktree}. No other agents, merge, prod writes, flag flips or changes to main. ${track.prNumber ? 'Preserve the existing PR status.' : 'Keep the PR draft for owner review.'} Never edit shared coordination files. Use the selected worktree in every shell call. ${WRITER_GIT_RULE} Return blocked if a required command still fails. Refs #${track.issue}, never Closes. Before every push run scripts/preflight-pr.ps1. Do not claim success from shell exit alone: inspect each command.\n`);
  const childKey = `${track.branch}-${label}`;
  const args = childArgs(role, track, schema, output);
  const launch = process.platform === 'win32'
    ? prepareWindowsJob(command, args, { scratch: track.scratch, label, worktree: track.worktree, wave: context.wave, childKey })
    : { file: command.file, args: [...command.prefix, ...args], job: undefined };
  const job = launch.job;
  const recordChild = (state, pid, observation = {}) => {
    if (state !== 'stopped' && context.registrationClosed?.()) throw Error('Child registration closed; spawn refused');
    return updateWave(context.runDir, context.wave.waveId, current => {
    if (current.registrationClosed && state !== 'stopped') throw Error('Child registration closed; spawn refused');
    if (state !== 'stopped' && current.finishedBranches?.includes(track.branch)) throw Error('Branch already finished; spawn refused');
    return { ...current, children: [...(current.children || []).filter(c => c.key !== childKey),
      { key: childKey, branch: track.branch, state, pid: pid ?? null, job, ...observation }] };
    }, LONG_LOCK_ATTEMPTS);
  };
  recordChild('starting', null);
  const child = spawn(launch.file, launch.args,
    agentSpawnOptions(track.worktree, context.wave.waveId));
  const processRecord = path.join(track.scratch, `${label}-process.json`);
  let completed = false, stopped = false, timedError = null;
  const started = context.now();
  // Raw agent/tool logs may contain private values. Keep local, outside git.
  let log;
  let rejectTermination;
  let stopTimer;
  const unconfirmed = new Promise((_, reject) => { rejectTermination = reject; });
  child.once('error', () => { if (!child.pid) completed = true; log?.end(); });
  const closed = observeChildClose(child, async observation => {
    completed = true; log?.end();
    const treeProof = job ? readJobProof(job, observation.pid) : null;
    const stoppedChild = { ...observation, closeObserved: true, closedAt: context.now(), job, treeProof };
    try {
      await persistChildStop(processRecord, { key: childKey, role, waveId: context.wave.waveId, state: 'stopped', ...stoppedChild },
        () => recordChild('stopped', observation.pid, stoppedChild));
    } finally { await context.onChildStopped?.(); }
  });
  async function stop(reason) {
    if (completed || stopped) return;
    stopped = true; timedError = reason;
    stopTimer = setTimeout(() => {
      if (!completed) { const e = Error('Child termination not observed after stop'); e.terminationUnconfirmed = true; rejectTermination(e); }
    }, 15000);
    try {
      if (job) fs.writeFileSync(job.stopFile, 'stop', { flag: 'wx' }); // The supervisor attests only after its job is empty.
      else child.kill('SIGTERM');
    } catch {
      // A failed control write is never evidence of stop. Close only our own
      // supervisor handle; missing kernel attestation keeps the wave blocked.
      child.kill('SIGTERM');
      const failure = Error('Stop request could not be persisted; termination unconfirmed');
      failure.terminationUnconfirmed = true;
      rejectTermination(failure);
    }
  }
  const onAbort = () => { void stop(Error('Wave interrupted')); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  let nextCheck = (role === 'permission-probe' ? 3 : role === 'reviewer' ? WAVE_FREEZE.REVIEW_TIMEOUT_MINUTES : track.kind === 'investigate' ? WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES : resolveTrackTimeoutMinutes(track.timeoutMinutes)) * 60000;
  const timer = setInterval(() => {
    const elapsed = context.now() - started;
    if (elapsed < nextCheck || completed || stopped) return;
    if (role === 'permission-probe' || role === 'reviewer' || track.kind === 'investigate') { void stop(Error(`${role} timeout`)); return; }
    let probe;
    try {
      const last = Number(git(track.worktree, 'log', '-1', '--format=%ct'));
      probe = classifyStall({ probeOk: true, lastCommitAgeMinutes: commitAgeMinutes(last, context.now() / 1000), elapsedMinutes: elapsed / 60000 });
    } catch { probe = classifyStall({ probeOk: false }); }
    if (probe.verdict === 'extend') nextCheck = elapsed + probe.extendMinutes * 60000;
    else { const e = Error(`Track stopped: ${probe.reason}`); e.stopsWave = probe.stopsWave; void stop(e); }
  }, 5000);
  try {
    recordChild('running', child.pid);
    save(processRecord, { pid: child.pid || null, role, waveId: context.wave.waveId, worktree: track.worktree, state: 'running' });
    log = fs.createWriteStream(path.join(track.scratch, `${label}.jsonl`), { flags: 'wx' });
    log.on('error', e => { void stop(e); });
    child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
    child.stdin.on('error', e => { if (e.code !== 'EPIPE') void stop(e); });
    child.stdin.end(prompt);
    if (context.signal.aborted) onAbort();
    const code = await Promise.race([closed, unconfirmed]);
    if (timedError) throw timedError;
    if (code !== 0) throw Error(`${role} exited ${code}; inspect private log ${track.scratch}`);
    const result = json(output);
    return result;
  } catch (e) {
    if (!completed) { await stop(e); await Promise.race([closed, unconfirmed]); }
    throw e;
  } finally {
    clearInterval(timer); clearTimeout(stopTimer); context.signal.removeEventListener('abort', onAbort);
    if (!completed) { const e = Error('Child termination not observed; wave marker retained'); e.terminationUnconfirmed = true; throw e; }
  }
}

function continuationBrief(brief, pr) {
  return brief.split('\n').filter(line => !line.startsWith('- Inden 10 min:') &&
    !line.startsWith("- Draft-PR'en SKAL") && !line.startsWith('- Push wip-commits mod draften') &&
    !line.includes('gh pr ready <N>') && !line.includes('gh pr create --draft')).join('\n')
    .replaceAll('`gh pr ready`', 'aflevering')
    .replace('allerede oprettet, tracker origin/main', `fortsæt åben PR #${pr.number}`)
    + `\nContinue PR #${pr.number} on its existing branch. Push updates to that branch and update that PR in place. Do not create another PR or change its draft status.\n`;
}

function assertUnclaimed(runDir, worktree) {
  const claims = path.join(runDir, 'agent-sessions');
  if (!fs.existsSync(claims)) return;
  for (const name of fs.readdirSync(claims)) {
    if (!name.endsWith('.json')) continue;
    const claim = json(path.join(claims, name));
    if (claim.cwd && !path.relative(worktree, claim.cwd)) throw Error('Worktree has an existing session claim');
  }
}

function assertPrivateModules(worktree) {
  for (const subdir of ['', 'backend', 'frontend', 'marketing']) {
    const dir = path.join(worktree, subdir);
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    const modules = fs.lstatSync(path.join(dir, 'node_modules'), { throwIfNoEntry: false });
    if (!modules?.isDirectory() || modules.isSymbolicLink()) throw Error('Worktree requires private node_modules');
  }
}

export function productionDeps(root, worktreesRoot, io = {}) {
  const runGit = io.git ?? git, runGh = io.gh ?? gh;
  const setup = io.setup ?? ((script, ...args) => execFileSync('pwsh',
    ['-NoProfile', '-File', path.join(root, 'scripts', script), ...args], { stdio: 'inherit', timeout: 1800000 }));
  const branchPrs = t => runGh('pr', 'list', '--head', t.branch, '--state', 'all', '--json',
    'number,state,url,headRefName,headRefOid,isCrossRepository,baseRefName,body');
  const ownPr = (t, prs) => {
    const [pr] = prs;
    if (prs.length !== 1 || pr.state !== 'OPEN' || pr.isCrossRepository !== false ||
      pr.headRefName !== t.branch || pr.baseRefName !== 'main' || (t.prNumber && pr.number !== t.prNumber)) return null;
    return parseIssueRefs(pr.body).some(ref => ref.issue === t.issue && ref.kind === 'refs') ? pr : null;
  };
  const checkWorktree = (worktree, branch) => {
    if (runGit(worktree, 'branch', '--show-current') !== branch) throw Error('Worker branch changed');
    if (runGit(worktree, 'status', '--porcelain')) throw Error('Uncommitted changes in worktree');
  };
  const checkDiff = (t, cwd, base, head) => {
    const files = runGit(cwd, 'diff', '--name-only', '-z', '--no-renames', `${base}...${head}`, '--').split('\0').filter(Boolean);
    if (!files.length) throw Error('Worker made no committed change');
    const allowed = file => [...t.ownership, ...(t.touches ?? [])].some(raw => {
      const prefix = raw.replaceAll('\\', '/').split('*')[0].replace(/\/$/, '');
      return file === prefix || file.startsWith(prefix + '/');
    });
    if (files.some(f => !allowed(f))) throw Error('PR exceeds file ownership');
  };
  return {
    hasOpenPr: t => Boolean(ownPr(t, branchPrs(t))),
    async prefilter(t, context) {
      const issue = runGh('issue', 'view', String(t.issue), '--json', 'state,labels');
      if (issue.state !== 'OPEN') throw Error(`Issue #${t.issue} is not open`);
      const merged = runGh('pr', 'list', '--state', 'merged', '--search', String(t.issue), '--limit', '100', '--json', 'number,title,headRefName');
      if (merged.some(p => p.headRefName === t.branch)) throw Error(`Branch ${t.branch} already merged`);
      // Scope-level merged matches need the architect's documented disposition.
      const covered = new Set(t.checkedMergedPrs || []);
      if (merged.some(p => !covered.has(p.number))) throw Error(`Read merged PR matches for #${t.issue} and record checkedMergedPrs before dispatch`);
      if (t.worktree && t.prNumber) {
        assertUnclaimed(context.runDir, t.worktree);
        checkWorktree(t.worktree, t.branch);
        const pr = ownPr(t, branchPrs(t));
        if (!pr || pr.headRefOid !== (t.validatedHead ?? t.base) ||
          pr.headRefOid !== runGit(t.worktree, 'rev-parse', 'HEAD')) throw Error('PR or HEAD changed before dispatch');
      }
    },
    async prepare(t, context) {
      const slug = t.branch.replaceAll('/', '-');
      const worktree = path.join(worktreesRoot, slug);
      const exists = fs.existsSync(worktree);
      const existing = branchPrs(t);
      const pr = ownPr(t, existing);
      if (existing.length && (!pr || t.kind === 'investigate' || !t.branch.startsWith('codex/'))) {
        throw Error(`Cannot continue foreign or inactive PR: ${t.branch}`);
      }
      if (exists && !pr) throw Error(`Existing worktree requires owner recovery: ${worktree}`);
      if (pr) assertUnclaimed(context.runDir, worktree);
      if (exists) {
        const common = cwd => path.resolve(runGit(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
        if (fs.lstatSync(worktree).isSymbolicLink() || path.resolve(runGit(worktree, 'rev-parse', '--show-toplevel')) !== path.resolve(worktree)
          || common(root) !== common(worktree)) throw Error('Foreign worktree');
        checkWorktree(worktree, t.branch);
        if (t.ownNodeModules) assertPrivateModules(worktree);
        if (runGit(worktree, 'rev-parse', 'HEAD') !== pr.headRefOid) throw Error('Worktree HEAD differs from open PR');
      }
      // new-worktree.ps1 branches from the cached origin/main; refresh it first,
      // because investigate tracks cannot fetch themselves (#7027).
      runGit(root, 'fetch', 'origin', 'main', ...(pr && !exists ? [t.branch] : []));
      if (pr) checkDiff(t, root, 'origin/main', pr.headRefOid);
      if (!exists) {
        const local = pr && runGit(root, 'for-each-ref', '--format=%(objectname) %(worktreepath)', `refs/heads/${t.branch}`);
        if (local) {
          // Never reset a divergent ref or check out a branch already held elsewhere.
          if (local !== pr.headRefOid || t.ownNodeModules) throw Error('Local PR branch requires worktree recovery');
          runGit(root, 'worktree', 'add', worktree, t.branch);
          setup('setup-worktree.ps1', '-WorktreeRoot', worktree, '-MainRepoRoot', root);
          setup('link-onedrive-context.ps1', '-RepoRoot', worktree);
        } else {
          setup('new-worktree.ps1', '-Branch', t.branch, '-RepoRoot', root, '-WorktreesRoot', worktreesRoot,
            ...(pr ? ['-FromBranch', pr.headRefOid] : []), ...(t.ownNodeModules ? ['-OwnNodeModules'] : []));
        }
      }
      const scratch = path.join(worktreesRoot, '.wave-scratch', context.wave.waveId, slug);
      fs.mkdirSync(scratch, { recursive: true });
      const base = runGit(worktree, 'rev-parse', 'HEAD');
      // #7027: investigate tracks run read-only without network, so they read the issue from scratch.
      if (t.kind === 'investigate') {
        if (base !== runGit(root, 'rev-parse', 'origin/main')) throw Error(`Investigate worktree for #${t.issue} is not at the fetched origin/main`);
        fs.writeFileSync(path.join(scratch, 'issue.md'), execFileSync('gh', ['issue', 'view', String(t.issue), '--comments', '--repo', REPO],
          { encoding: 'utf8', timeout: 30000 }));
      }
      const template = generateBrief({ ...t, slug, worktreePath: undefined, repoWorktreesRoot: worktreesRoot, scratchRoot: path.dirname(scratch) });
      const brief = pr ? continuationBrief(template, pr) : template;
      fs.writeFileSync(path.join(scratch, 'brief.md'), brief);
      save(path.join(context.evidence, `${slug}.json`), { issue: t.issue, worktree, branch: t.branch, base, scratch });
      return { ...t, worktree, base, brief, scratch, prNumber: pr?.number, validatedHead: pr?.headRefOid };
    },
    async verifyPermissions(track, context) {
      const proof = path.join(track.scratch,'git-permissions.json');
      if (fs.existsSync(proof)) throw Error('Refusing stale Git permission proof');
      const result = await runAgent('permission-probe',track,context);
      if (result?.status !== 'ready' || !fs.existsSync(proof)) throw Error('Git metadata write probe failed before dispatch');
      const evidence = json(proof);
      if (evidence.ok !== true || evidence.branch !== track.branch || path.resolve(evidence.worktree) !== path.resolve(track.worktree)) {
        throw Error('Git metadata permission proof does not match this worktree');
      }
    },
    runAgent,
    async validateResult(t) {
      checkWorktree(t.worktree, t.branch);
      if (t.kind === 'investigate') return;
      // The worker may have rebased. Preserve initial base for provenance,
      // but validate the current PR diff, not commits merged by other lanes.
      runGit(t.worktree, 'fetch', 'origin', 'main');
      t.reviewBase = runGit(t.worktree, 'merge-base', 'origin/main', 'HEAD');
      checkDiff(t, t.worktree, t.reviewBase, 'HEAD');
      const pr = ownPr(t, branchPrs(t));
      if (!pr || pr.headRefOid !== runGit(t.worktree, 'rev-parse', 'HEAD')) throw Error('PR missing or does not contain worker HEAD');
      if (pr.headRefOid === t.base) throw Error('Worker left the original PR HEAD unchanged');
      t.prNumber = pr.number;
      t.validatedHead = pr.headRefOid;
      return { pr: pr.url, commit: pr.headRefOid, reviewBase: t.reviewBase,
        // A reviewable handoff to the existing merge queue, never execution.
        ownerApprovedMergeCommand: ['pwsh', '-File', path.join(root, 'scripts/merge-queue.ps1'), '-Pr', String(pr.number)] };
    },
  };
}

async function cli() {
  const [configPath, mode = '--dry-run'] = process.argv.slice(2);
  if (!configPath || !['--dry-run', '--run'].includes(mode)) throw Error('Usage: codex-wave.mjs plan.json [--dry-run|--run]');
  const config = json(configPath);
  const execution = executionPlan(config);
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const main = path.dirname(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const worktreesRoot = `${main}-worktrees`;
  if (mode === '--dry-run') {
    assertBuildStop(config.tracks); // #7336: samme afvisning som --run (acquireWave)
    console.log(JSON.stringify({ runtime: 'codex', lanes: execution.lanes, verifyMax: 2, execution,
      runDir: sharedRunDir(root), worktreesRoot, tracks: config.tracks, mutation: false,
      merge: 'Main session follows AGENTS rule 35; use scripts/merge-queue.ps1 separately' }, null, 2));
    return;
  }
  const result = await runWave({ ...config, root, runDir: sharedRunDir(root), owner: `codex-wave-${process.pid}` }, productionDeps(root, worktreesRoot));
  console.log(JSON.stringify(result, null, 2));
  if (result.cleanup !== 'owned-marker-only' || result.results.some(r => r.state !== 'ready') || result.results.length !== config.tracks.length) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  cli().catch(e => { console.error(`codex-wave: ${e.message}`); process.exitCode = 1; });
}
