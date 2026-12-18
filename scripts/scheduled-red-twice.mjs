#!/usr/bin/env node
// scheduled-red-twice.mjs: et planlagt tjek, der er rødt to gange i træk, skal rettes
// eller slettes (#8331, learning 2026-12-15-planlagte-tjek-roede-i-ugevis.md).
//
// Finder hvert workflow med `schedule:` i .github/workflows/, læser dets to seneste
// afsluttede planlagte kørsler (annullerede og oversprungne tæller ikke) og samler dem,
// der fejlede begge gange, i ÉT stabilt issue (label `scheduled-red-twice`). Er der en
// grøn manuel kørsel efter den seneste fejl, står tjekket som "rettet, afventer næste
// planlagte kørsel". Ingen fund: et åbent issue lukkes med en kommentar.
// En grøn kørsel, hvor kun et "gate"-job kørte og resten blev sprunget over (fx Weekly
// Engine Drifts to crons, hvor den ene altid springer rapporten over), tæller ikke: den
// har ikke kørt selve tjekket.
//
// En manuel kørsel af et workflow med en `dry_run`-input beviser kun en rettelse, hvis
// workflowets `run-name` giver rigtige kørsler den eksplicitte markør "(live)", og
// kørslens titel bærer den. En dry-run leverer intet, og en kørsel uden markør (fx fra før
// markøren fandtes) kan have været en dry-run; ingen af dem må ligne en rettelse (#8331).
//
// Kan et workflow ikke afgøres (for mange ignorerede kørsler) eller ikke læses (API-fejl),
// står det i issuet som "uafgjort" eller "kunne ikke læses", og issuet lukkes aldrig på
// et ufuldstændigt grundlag (#8331). Deaktiverede workflows læses med `gh run list --all`.
//
// Workflowet bliver kun rødt, hvis selve tjekket ikke kan køre (API-fejl), ikke af fund:
// fundene står i issuet, så de ikke drukner i ugentlig rød støj.
//
//   node scripts/scheduled-red-twice.mjs --repo owner/name [--dry-run]
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER_LABEL = 'scheduled-red-twice';
export const LABEL_COLOR = 'B60205';
// GitHub afviser label-beskrivelser over 100 tegn (HTTP 422).
export const LABEL_DESC = 'Planlagte tjek røde to gange i træk (#8331). Bot-marker, rør ikke.';
export const ISSUE_TITLE = '[bot] Planlagte tjek røde to gange i træk: ret eller slet';

const RED = new Set(['failure', 'timed_out', 'startup_failure']);
const IGNORED = new Set(['cancelled', 'skipped', 'neutral', 'stale', '', null, undefined]);

/** Workflows med en `schedule:`-trigger: [{ file, name, dryRun }]. `dryRun`: 'none' | 'marked' | 'unmarked'. */
export function scheduledWorkflows(dir) {
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }))
    .filter(({ text }) => /^\s+schedule:\s*$/m.test(text))
    .map(({ file, text }) => ({
      file,
      name: (/^name:\s*['"]?(.+?)['"]?\s*$/m.exec(text) || [])[1] || file,
      dryRun: !/^\s+dry_run:\s*$/m.test(text) ? 'none' : /^run-name:.*\(live\)/m.test(text) ? 'marked' : 'unmarked',
    }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

const newestFirst = (runs) => [...runs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

/**
 * En grøn kørsel, hvor kun gate-job kørte, og alle andre job blev sprunget over.
 * @param {{ name: string, conclusion: string }[]} jobs
 */
export function isGateOnly(jobs) {
  if (!Array.isArray(jobs) || !jobs.length) return false;
  const ran = jobs.filter((j) => j.conclusion !== 'skipped');
  return ran.length > 0 && ran.length < jobs.length && ran.every((j) => /gate/i.test(String(j.name)) && j.conclusion === 'success');
}

/**
 * Status for ét workflow ud fra dets planlagte og manuelle kørsler. `scheduleComplete` og
 * `dispatchComplete` er falske, når der kan findes flere kørsler end dem, der blev hentet:
 * så bliver et resultat, der ellers ville være "intet fund" eller "rød", til 'undecided'.
 * En kørsel med `gateOnly: true` tæller som oversprunget. Kun en grøn manuel kørsel på main,
 * hvor mere end gate-jobbet kørte, markerer tjekket som rettet (#8331).
 * @returns {null | { state: 'red-twice' | 'fixed-pending' | 'undecided', runs: object[], fix?: object, reason?: string }}
 */
/** Kan en grøn manuel kørsel bevise en rettelse? Kun med markøren "(live)" i titlen, når workflowet har dry-run. */
export function provesFix(run, dryRun = 'none') {
  if (dryRun === 'none') return true;
  if (dryRun === 'unmarked') return false;
  const title = String(run.displayTitle ?? '');
  return title.includes('(live)') && !/dry-run/i.test(title);
}

export function classify(scheduleRuns, dispatchRuns = [], { scheduleComplete = true, dispatchComplete = true, dryRun = 'none' } = {}) {
  const settled = newestFirst(scheduleRuns).filter((r) => !IGNORED.has(r.conclusion) && !r.gateOnly);
  const lastTwo = settled.slice(0, 2);
  if (lastTwo.some((r) => !RED.has(r.conclusion))) return null;
  if (lastTwo.length < 2) {
    return scheduleComplete ? null : { state: 'undecided', runs: lastTwo, reason: 'for få afgjorte planlagte kørsler blandt de hentede' };
  }
  const fix = newestFirst(dispatchRuns).find((r) => r.conclusion === 'success' && !r.gateOnly && provesFix(r, dryRun)
    && (r.headBranch ?? 'main') === 'main' && String(r.createdAt) > String(lastTwo[0].createdAt));
  if (fix) return { state: 'fixed-pending', runs: lastTwo, fix };
  return dispatchComplete ? { state: 'red-twice', runs: lastTwo } : { state: 'undecided', runs: lastTwo, reason: 'for mange manuelle kørsler efter den seneste fejl til at se dem alle' };
}

const day = (iso) => String(iso).slice(0, 10);
const runLink = (r) => `[${day(r.createdAt)}](${r.url})`;

export function buildIssueBody(findings, now, repo) {
  const red = findings.filter((f) => f.state === 'red-twice');
  const pending = findings.filter((f) => f.state === 'fixed-pending');
  const undecided = findings.filter((f) => f.state === 'undecided');
  const errors = findings.filter((f) => f.state === 'error');
  const lines = [
    `Opdateret ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC af \`scripts/scheduled-red-twice.mjs\` (#8331).`,
    '',
    'Reglen: et planlagt tjek, der er rødt to gange i træk, **rettes eller slettes** (slet kun med ejerens ja). Ellers drukner det næste rigtige fund.',
    '',
  ];
  if (red.length) {
    lines.push(`### Ret eller slet (${red.length})`, '', '| Tjek | Fil | Røde kørsler |', '|---|---|---|');
    for (const f of red) lines.push(`| ${f.name} | [\`${f.file}\`](https://github.com/${repo}/blob/main/.github/workflows/${f.file}) | ${f.runs.map(runLink).join(', ')} |`);
    lines.push('');
  }
  if (pending.length) {
    lines.push(`### Rettet, afventer næste planlagte kørsel (${pending.length})`, '', '| Tjek | Røde kørsler | Grøn manuel kørsel |', '|---|---|---|');
    for (const f of pending) lines.push(`| ${f.name} | ${f.runs.map(runLink).join(', ')} | ${runLink(f.fix)} |`);
    lines.push('');
  }
  if (undecided.length) {
    lines.push(`### Uafgjort (${undecided.length})`, '', 'Tjekket kunne ikke afgøres ud fra de hentede kørsler, så issuet lukkes ikke.', '', '| Tjek | Røde kørsler fundet | Hvorfor |', '|---|---|---|');
    for (const f of undecided) lines.push(`| ${f.name} | ${f.runs.length ? f.runs.map(runLink).join(', ') : 'ingen'} | ${f.reason} |`);
    lines.push('');
  }
  if (errors.length) {
    lines.push(`### Kunne ikke læses (${errors.length})`, '', '| Tjek | Fil | Fejl |', '|---|---|---|');
    for (const f of errors) lines.push(`| ${f.name} | \`${f.file}\` | ${f.error} |`);
    lines.push('');
  }
  lines.push('Et rettet tjek køres én gang med `workflow_dispatch`, før opgaven kaldes færdig.');
  return lines.join('\n');
}

function defaultGh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Afsluttede kørsler på main for én event; `--all` tager deaktiverede workflows med. */
export function listRuns(gh, repo, file, event, limit = 5, extra = []) {
  const raw = gh(['run', 'list', '--repo', repo, '--workflow', file, '--all', '--event', event, '--branch', 'main', '--status', 'completed', ...extra, '--limit', String(limit), '--json', 'conclusion,createdAt,databaseId,displayTitle,headBranch,url']);
  return JSON.parse(raw || '[]');
}

function gateOnlyRun(gh, repo, run) {
  if (run.conclusion !== 'success') return false;
  const raw = gh(['run', 'view', String(run.databaseId), '--repo', repo, '--json', 'jobs']);
  return isGateOnly(JSON.parse(raw || '{}').jobs);
}

/** Lofterne for planlagte kørsler: hentes igen med et højere loft, til to afgjorte kørsler er fundet. */
export const SCHEDULE_LIMITS = [10, 40, 100];

/**
 * Planlagte kørsler på main, nyeste først, til og med de to seneste afgjorte.
 * Grønne kørsler med kun gate-job markeres `gateOnly`. Loftet gælder før filtreringen,
 * så er der for få afgjorte kørsler, hentes der flere (#8331). `complete` er falsk, hvis
 * også det højeste loft var fyldt uden to afgjorte kørsler.
 * @returns {{ runs: object[], complete: boolean }}
 */
export function listScheduleRuns(gh, repo, file) {
  const gateOnly = new Map();
  let out = [];
  let complete = false;
  for (const limit of SCHEDULE_LIMITS) {
    const runs = listRuns(gh, repo, file, 'schedule', limit);
    out = [];
    let settled = 0;
    for (const run of newestFirst(runs)) {
      if (settled >= 2) break;
      if (IGNORED.has(run.conclusion)) continue;
      if (!gateOnly.has(run.databaseId)) gateOnly.set(run.databaseId, gateOnlyRun(gh, repo, run));
      if (gateOnly.get(run.databaseId)) { out.push({ ...run, gateOnly: true }); continue; }
      out.push(run);
      settled += 1;
    }
    complete = settled >= 2 || runs.length < limit;
    if (complete) break;
  }
  return { runs: out, complete };
}

export const DISPATCH_LIMIT = 100;

/**
 * Manuelle kørsler på main oprettet efter `after` (ISO-tid); grønne med kun gate-job
 * markeres `gateOnly`. `complete` er falsk, hvis loftet var fyldt.
 * @returns {{ runs: object[], complete: boolean }}
 */
export function listDispatchRuns(gh, repo, file, after) {
  const runs = listRuns(gh, repo, file, 'workflow_dispatch', DISPATCH_LIMIT, ['--created', `>=${String(after).slice(0, 10)}`])
    .filter((r) => String(r.createdAt) > String(after))
    .map((run) => (gateOnlyRun(gh, repo, run) ? { ...run, gateOnly: true } : run));
  return { runs, complete: runs.length < DISPATCH_LIMIT };
}

/** Status for ét workflow; en læsefejl bliver til et fund i stedet for at vælte rapporten. */
export function checkWorkflow(gh, repo, wf) {
  try {
    const schedule = listScheduleRuns(gh, repo, wf.file);
    const first = classify(schedule.runs, [], { scheduleComplete: schedule.complete });
    if (!first || first.state !== 'red-twice') return first;
    const dispatch = listDispatchRuns(gh, repo, wf.file, first.runs[0].createdAt);
    return classify(schedule.runs, dispatch.runs, { dispatchComplete: dispatch.complete, dryRun: wf.dryRun });
  } catch (err) {
    return { state: 'error', runs: [], error: String(err?.message || err).split('\n')[0].slice(0, 200) };
  }
}

export function findExistingIssueNumber(gh, repo) {
  const raw = gh(['issue', 'list', '--repo', repo, '--label', MARKER_LABEL, '--state', 'open', '--json', 'number', '--limit', '5']);
  const list = JSON.parse(raw || '[]');
  return list.length ? list[0].number : null;
}

export function parseArgs(argv) {
  const o = { repo: process.env.GITHUB_REPOSITORY || '', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--repo') o.repo = argv[++i];
    else if (argv[i] === '--dry-run') o.dryRun = true;
    else throw new Error(`ukendt argument: ${argv[i]}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) throw new Error('brug --repo owner/name');
  return o;
}

export function main(argv = process.argv.slice(2), { gh = defaultGh, log = console.log, now = new Date(), workflowsDir } = {}) {
  const opts = parseArgs(argv);
  const dir = workflowsDir || fileURLToPath(new URL('../.github/workflows/', import.meta.url));
  const findings = [];
  for (const wf of scheduledWorkflows(dir)) {
    const status = checkWorkflow(gh, opts.repo, wf);
    if (status) findings.push({ ...wf, ...status });
  }
  const count = (s) => findings.filter((f) => f.state === s).length;
  log(`scheduled-red-twice: ${count('red-twice')} rød(e) to gange i træk, ${count('fixed-pending')} rettet og afventer planlagt kørsel, ${count('undecided')} uafgjort, ${count('error')} kunne ikke læses.`);
  for (const f of findings) log(`  ${f.state}: ${f.name} (${f.file})`);
  const body = buildIssueBody(findings, now, opts.repo);
  if (opts.dryRun) {
    log(`[dry-run] ville ${findings.length ? 'oprette/opdatere' : 'lukke'} issuet "${ISSUE_TITLE}".`);
    return { findings, body };
  }
  const existing = findExistingIssueNumber(gh, opts.repo);
  if (!findings.length) {
    if (existing) gh(['issue', 'close', String(existing), '--repo', opts.repo, '--comment', 'Ingen planlagte tjek er røde to gange i træk længere. Lukket af scripts/scheduled-red-twice.mjs.']);
    return { findings, body };
  }
  if (existing) {
    gh(['issue', 'edit', String(existing), '--repo', opts.repo, '--title', ISSUE_TITLE, '--body', body]);
  } else {
    gh(['label', 'create', MARKER_LABEL, '--repo', opts.repo, '-c', LABEL_COLOR, '-d', LABEL_DESC, '--force']);
    gh(['issue', 'create', '--repo', opts.repo, '--title', ISSUE_TITLE, '--label', MARKER_LABEL, '--body', body]);
  }
  return { findings, body };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    // Læsefejl står i issuet, men gør også jobbet rødt: så er selve tjekket ikke kørt helt.
    if (main().findings.some((f) => f.state === 'error')) process.exitCode = 1;
  } catch (err) {
    console.error(`scheduled-red-twice: ${err.message}`);
    process.exit(1);
  }
}
