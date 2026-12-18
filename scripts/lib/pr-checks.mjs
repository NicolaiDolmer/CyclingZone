import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATE_CONTEXT, readTrustedGateStatus } from '../review-gate.mjs';

const SHA_RE = /^[a-f0-9]{40}$/i;
const CHECK_FIELDS = 'name,bucket,state,link,workflow,event,startedAt';

function actionJob(link, repo) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/attempts\/\d+)?\/job\/(\d+)(?:[?#].*)?$/i.exec(link ?? '');
  return match?.[1].toLowerCase() === repo.toLowerCase() ? { run: Number(match[2]), job: Number(match[3]) } : null;
}

function scope(run) {
  return JSON.stringify([run.workflow_id, run.event, run.head_repository?.id, run.head_branch]);
}

function later(candidate, current) {
  return !current || candidate.created_at > current.created_at ||
    (candidate.created_at === current.created_at && candidate.id > current.id);
}

function apiRows(json, path, key) {
  const pages = json(['api', '--paginate', '--slurp', path]);
  if (!Array.isArray(pages) || !pages.length || pages.some(page => !Array.isArray(page?.[key]))) {
    throw new Error('GitHub returned an incomplete Actions response');
  }
  return pages.flatMap(page => page[key]);
}

/** Seneste ready_for_review paa PR'en (ISO-tid), eller null hvis den aldrig var kladde. */
function latestReadyAt(json, repo, number) {
  const pages = json(['api', '--paginate', '--slurp', 'repos/' + repo + '/issues/' + number + '/events?per_page=100']);
  if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) {
    throw new Error('GitHub returned an incomplete PR event response');
  }
  return pages.flat().filter(e => e?.event === 'ready_for_review' && e.created_at)
    .reduce((latest, e) => (!latest || e.created_at > latest ? e.created_at : latest), null);
}

function currentJob(row, job, run) {
  const conclusion = job.conclusion ?? '';
  const bucket = job.status !== 'completed' ? 'pending' :
    conclusion === 'success' ? 'pass' :
    ['skipped', 'neutral'].includes(conclusion) ? 'skipping' :
    conclusion === 'cancelled' ? 'cancel' : 'fail';
  return { ...row, link: job.html_url, startedAt: job.started_at, event: run.event,
    bucket, state: (conclusion || job.status || 'pending').toUpperCase() };
}

/**
 * #9055: review-gaten er en commit-status (context `review-gate`) fra mains workflow_run-koersel.
 * Raa `review-gate`-raekker fra `gh pr checks` bruges ALDRIG: de erstattes af een efterproevet raekke
 * fra readTrustedGateStatus (event = TRUSTED_GATE_EVENT), eller ingen hvis statussen mangler.
 */
function withTrustedGate({ required, all, gateRequired, requiredOnly, gate }) {
  const req = [...required];
  if (gateRequired) req.push(gate() ?? { name: GATE_CONTEXT, bucket: 'pending' });
  if (requiredOnly) return { required: req, all: req };
  const rest = [...all];
  const row = gate();
  if (row) rest.push(row);
  return { required: req, all: rest };
}

/**
 * #9079: de checks base-grenens beskyttelse kraever. `gh pr checks --required` viser kun
 * kraevede checks der allerede er rapporteret; et kraevet job der oprettes sent (fx
 * "CodeQL PR gate", der foerst oprettes efter analyserne) ville ellers ikke taelle med.
 */
export function readRequiredContexts({ json, repo, base = 'main' }) {
  const branch = json(['api', 'repos/' + repo + '/branches/' + encodeURIComponent(base)]);
  if (!branch || typeof branch !== 'object' || Array.isArray(branch)) throw new Error('GitHub returned an invalid branch response');
  const checks = branch.protection?.required_status_checks;
  if (!branch.protection?.enabled || !checks) return [];
  const names = [...(checks.contexts ?? []), ...(checks.checks ?? []).map(c => c?.context)];
  return [...new Set(names.filter(name => typeof name === 'string' && name))];
}

/** Kraevede contexts uden nogen raekke paa HEAD er ventende, aldrig groenne (#9079). */
export function addMissingRequired(required, contexts) {
  const present = new Set(required.map(row => row?.name));
  const missing = contexts.filter(name => name !== GATE_CONTEXT && !present.has(name));
  return [...required, ...missing.map(name => ({ name, bucket: 'pending', missing: true }))];
}

/** Use Actions run creation (not job start times) on the exact PR head. */
export function readLatestPrChecks({ repo, number, headSha, json, requiredOnly = false, base = 'main' }) {
  if (!SHA_RE.test(headSha)) throw new Error('Missing PR head for check lookup');
  let gateRow;
  const gate = () => (gateRow === undefined
    ? (gateRow = readTrustedGateStatus({ json, repo, pr: number, headSha }))
    : gateRow);
  const contexts = readRequiredContexts({ json, repo, base });
  const snapshot = readActionChecks({ repo, number, headSha, json, requiredOnly });
  const required = addMissingRequired(snapshot.required, contexts);
  const all = requiredOnly ? required : snapshot.all;
  const gateRequired = snapshot.gateRequired || contexts.includes(GATE_CONTEXT);
  return withTrustedGate({ required, all, gateRequired, requiredOnly, gate });
}

function readActionChecks({ repo, number, headSha, json, requiredOnly }) {
  const args = ['pr', 'checks', String(number), '--repo', repo];
  const options = { allowExit: [0, 1, 8] };
  const rawRequired = json([...args, '--required', '--json', CHECK_FIELDS], options) ?? [];
  const rawAll = requiredOnly ? rawRequired : json([...args, '--json', CHECK_FIELDS], options) ?? [];
  if (!Array.isArray(rawRequired) || !Array.isArray(rawAll)) throw new Error('GitHub returned an invalid PR check list');
  // The gate is handled by withTrustedGate; keep it out of the Actions bookkeeping below.
  const required = rawRequired.filter(row => row?.name !== GATE_CONTEXT);
  const all = rawAll.filter(row => row?.name !== GATE_CONTEXT);
  const gateRequired = rawRequired.length !== required.length;

  const rows = [...required, ...all];
  if (!rows.some(row => actionJob(row?.link, repo))) return { required, all, gateRequired };
  const runs = apiRows(json, 'repos/' + repo + '/actions/runs?head_sha=' + headSha + '&per_page=100', 'workflow_runs')
    .filter(run => run.head_sha === headSha && run.workflow_id && run.event && run.head_repository?.id && run.head_branch &&
      (!run.pull_requests?.length || run.pull_requests.some(pr => pr.number === Number(number))));
  const byId = new Map(runs.map(run => [run.id, run]));
  const newest = new Map();
  for (const run of runs) {
    const key = scope(run);
    if (later(run, newest.get(key))) newest.set(key, run);
  }

  const jobsByRun = new Map();
  const jobsFor = (run) => {
    if (!jobsByRun.has(run.id)) {
      jobsByRun.set(run.id, apiRows(json, 'repos/' + repo + '/actions/runs/' + run.id + '/jobs?filter=latest&per_page=100', 'jobs'));
    }
    return jobsByRun.get(run.id);
  };
  const runFor = (row) => byId.get(actionJob(row?.link, repo)?.run);
  const keep = (row) => {
    const action = actionJob(row?.link, repo);
    if (!action) return true; // Non-Actions status checks still come from the PR.
    const run = byId.get(action.run);
    return Boolean(run && newest.get(scope(run)).id === run.id &&
      (run.run_attempt <= 1 || jobsFor(run).some(job => job.id === action.job)));
  };

  const filteredRequired = required.filter(keep);
  const filteredAll = requiredOnly ? null : all.filter(keep);
  const context = (row, run) => JSON.stringify([scope(run), row.name]);
  const seen = new Set(filteredRequired.flatMap((row) => {
    const run = runFor(row);
    return run ? [context(row, run)] : [];
  }));
  const onlyUnknown = new Set();
  for (const row of required) {
    const run = runFor(row);
    if (!run) {
      const action = actionJob(row?.link, repo);
      const key = JSON.stringify([action?.run, row.name]);
      if (action && !onlyUnknown.has(key)) {
        filteredRequired.push({ name: row.name, bucket: 'pending' });
        onlyUnknown.add(key);
      }
      continue;
    }
    if (seen.has(context(row, run))) continue;
    const latest = newest.get(scope(run));
    // GitHub's rollup can pick a later *job* from an older rerun and omit the
    // same-named job from the newer workflow. Recover that context from Actions.
    const current = latest.status === 'queued' ? [] : jobsFor(latest).filter(job => job.name === row.name);
    const recovered = current.map(job => currentJob(row, job, latest));
    filteredRequired.push(...(recovered.length ? recovered : [{ name: row.name, bucket: 'pending' }]));
    for (const check of recovered) {
      if (filteredAll && !filteredAll.some(c => c.link === check.link)) filteredAll.push(check);
    }
    seen.add(context(row, run));
  }

  // #8802: paa en kladde springes jobs over (skipped = groent hos GitHub). Lige
  // efter `gh pr ready` er kladdens pull_request-koersel stadig den nyeste, til
  // ready_for_review-koerslen er oprettet. Et oversprunget required check fra en
  // koersel der er aeldre end seneste ready_for_review, er derfor forældet:
  // pending, aldrig groent. Et check der faktisk koerte (pass/fail, fx gitleaks
  // paa kladden), maalte samme HEAD og staar ved magt.
  const draftSkipped = (row) => row.bucket === 'skipping' && runFor(row)?.event === 'pull_request';
  const readyAt = filteredRequired.some(draftSkipped) ? latestReadyAt(json, repo, number) : null;
  const stale = (row) => Boolean(readyAt && draftSkipped(row) && runFor(row).created_at < readyAt);
  const current = readyAt
    ? filteredRequired.map(row => (stale(row) ? { name: row.name, bucket: 'pending' } : row))
    : filteredRequired;
  // A required gate row is re-added by withTrustedGate from the verified status.
  return { required: current, all: filteredAll ?? current, gateRequired };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [repo, number, headSha, mode] = process.argv.slice(2);
  try {
    const snapshot = readLatestPrChecks({ repo, number, headSha, requiredOnly: mode === '--required', json(args, { allowExit = [0] } = {}) {
      const result = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
      if (result.error || !allowExit.includes(result.status)) throw new Error('GitHub check lookup failed');
      return JSON.parse(result.stdout || 'null');
    } });
    process.stdout.write(JSON.stringify(snapshot) + '\n');
  } catch (error) {
    process.stderr.write('PR checks: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
