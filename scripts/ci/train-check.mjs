#!/usr/bin/env node
// train-check.mjs (#8505): een faelles hovedkontrol pr. merge-tog.
//
// I dag venter merge-koeen paa en fuld ci.yml-koersel for HVER merge-SHA i toget. Den nye
// regel er een fuld kontrol af togets sidste commit, hvor de to diff-afhaengige kontroller
// (marketing-build og ny-fil-reglen for TypeScript) ser paa alt siden sidste groenne main.
//
// scripts/ci/train-check.json afgoer hvad der sker:
//   "shadow" (standard): alt regnes ud og logges, INTET bestemmes af det.
//   "on":                ci.yml bruger togets aendringer, og koeen noejes med sidste SHA.
//   alt andet, manglende eller ulaeselig fil: dagens regel, intet log.
//
// ci.yml:   node scripts/ci/train-check.mjs ci
// koeen:    node scripts/ci/train-check.mjs <prepare|verify|restore|shadow> --shas a,b,c [...]
//           Svaret er een JSON-linje paa stdout.
//
// Koeens regel: kun et POSITIVT bevis (groen koersel + beviset for at den daekkede hele
// toget) erstatter kontrollen pr. SHA. Alt andet starter de afbrudte koersler igen og
// falder tilbage til dagens regel, saa en kontrol aldrig gaar tabt.
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { newFrontendJsFiles } from './check-new-frontend-ts.mjs';
import { marketingChanged } from './detect-marketing-changes.mjs';
import { gitCommonRoot } from '../merge-queue-active-marker.mjs';

export const CONFIG_PATH = 'scripts/ci/train-check.json';
export const PROOF_JOB = 'marketing-changes';
const MARKETING_JOB = 'marketing-lint-build';
const PROOF_TITLE = 'train-check';
const NUMBERING_PREFIX = 'chore(patch-notes): nummerer ';
// GitHubs compare-API returnerer hoejst 300 filer: en fuld liste er ikke et bevis.
const COMPARE_FILE_CAP = 300;
// Saa mange groenne koersler undersoeges for bevis (tre opslag hver), saa trinnet holder sin tidsgraense.
const PROOF_LOOKBACK = 4;
const SHA = /^[0-9a-f]{40}$/;

export function parseMode(text) {
  try {
    const mode = JSON.parse(text)?.mode;
    return mode === 'on' || mode === 'shadow' ? mode : 'off';
  } catch {
    return 'off';
  }
}

const runsPath = (repo, query) => `repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&${query}`;

async function modeAt(gh, repo, sha) {
  const file = await gh(`repos/${repo}/contents/${CONFIG_PATH}?ref=${sha}`);
  return parseMode(Buffer.from(file?.content ?? '', 'base64').toString('utf8'));
}

/**
 * Seneste groenne, fulde main-kontrol foer `sha`, og filerne siden da.
 * Nummereringen af patch notes er groen paa een proeve og taeller aldrig. Med `requireOn`
 * skal koerslen have sit eget bevis; ellers daekkede den kun sit eget commit, og et aeldre
 * udgangspunkt bruges (saa et tog, koeen aldrig naaede at genoprette, ikke bliver glemt).
 */
export async function findBase({ gh, repo, sha, requireOn }) {
  const { workflow_runs: runs = [] } = await gh(runsPath(repo, 'status=success&per_page=10'));
  let looked = 0;
  for (const run of runs) {
    if (looked >= PROOF_LOOKBACK) return null;
    if (run.conclusion !== 'success' || run.head_sha === sha) continue;
    if (String(run.head_commit?.message ?? '').startsWith(NUMBERING_PREFIX)) continue;
    const diff = await gh(`repos/${repo}/compare/${run.head_sha}...${sha}`);
    if (diff.status !== 'ahead') continue; // nyere end sha, eller ikke i dens historik
    looked += 1;
    if (requireOn && (await readProof(gh, repo, await jobsOf(gh, repo, run)))?.mode !== 'on') continue;
    const files = diff.files ?? [];
    return files.length >= COMPARE_FILE_CAP ? null : { sha: run.head_sha, files };
  }
  return null;
}

const STATUS_LETTER = { added: 'A', copied: 'C', renamed: 'R' };
const nameStatus = (file) => {
  const letter = STATUS_LETTER[file.status] ?? 'M';
  return letter === 'R' ? `R\t${file.previous_filename ?? ''}\t${file.filename}` : `${letter}\t${file.filename}`;
};

/** Hvad ci.yml skal vurdere for `sha`. Uden et sikkert udgangspunkt bygges marketing altid. */
export async function coverage({ gh, repo, sha, before, mode }) {
  const base = await findBase({ gh, repo, sha, requireOn: mode === 'on' });
  if (!base) return { mode, base: before, marketing: true, offenders: [] };
  return {
    mode,
    base: base.sha,
    marketing: marketingChanged(base.files.map((file) => file.filename)),
    offenders: newFrontendJsFiles(base.files.map(nameStatus)),
  };
}

export const proofMessage = (c) => `mode=${c.mode} base=${c.base} marketing=${c.marketing} ts=${c.offenders.length ? 'red' : 'ok'}`;

export function parseProof(message) {
  const m = /^mode=(on|shadow) base=([0-9a-f]{40}) marketing=(true|false) ts=(ok|red)$/.exec(String(message ?? '').trim());
  return m && { mode: m[1], base: m[2], marketing: m[3] === 'true', ts: m[4] };
}

// Roed, udloebet eller fejlet opstart: koeen stopper paa det i dag, saa det goer den nye regel ogsaa.
// En afbrudt eller igangvaerende koersel er derimod daekket af togets sidste commit.
const stopsTrain = (run) => run?.status === 'completed' && !['success', 'cancelled'].includes(run.conclusion);
const marketingBuilt = (jobs) => jobs.some((job) => job.name === MARKETING_JOB && job.conclusion === 'success');

async function trainRuns(gh, repo, shas) {
  const { workflow_runs: runs = [] } = await gh(runsPath(repo, 'per_page=30'));
  return shas.map((sha) => runs.find((run) => run.head_sha === sha) ?? null);
}

const jobsOf = async (gh, repo, run) => (await gh(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs ?? [];

async function readProof(gh, repo, jobs) {
  const job = jobs.find((j) => j.name === PROOF_JOB);
  if (!job) return null;
  // Beviset ligger paa jobbets check-run. GitHub lover ikke, at den har samme nummer som jobbet.
  const checkRun = /\/check-runs\/(\d+)$/.exec(job.check_run_url ?? '')?.[1] ?? job.id;
  const notes = await gh(`repos/${repo}/check-runs/${checkRun}/annotations`);
  return parseProof(notes.find((note) => note.title === PROOF_TITLE)?.message);
}

/**
 * Daekker togets sidste koersel hele toget? Udgangspunktet skal ligge strengt foer togets
 * foerste commit. Naaede et tidligere commit i toget at blive groent foerst, er DET
 * udgangspunktet; saa skal dets eget bevis daekke resten. null = ikke bevist.
 */
async function trainProof(gh, repo, runs, shas) {
  const links = [];
  for (let i = shas.length - 1; ;) {
    const run = runs[i];
    if (run?.status !== 'completed' || run.conclusion !== 'success') return null;
    const jobs = await jobsOf(gh, repo, run);
    const proof = await readProof(gh, repo, jobs);
    if (!proof) return null;
    links.push({ proof, jobs });
    const earlier = shas.indexOf(proof.base);
    if (earlier < 0) {
      const { status } = await gh(`repos/${repo}/compare/${proof.base}...${shas[0]}`);
      return status === 'ahead' ? { base: proof.base, links } : null;
    }
    if (earlier >= i) return null;
    i = earlier;
  }
}

/** Afbryder togets mellemliggende koersler, men kun naar sidste SHA's koersel findes. */
export async function prepare({ gh, post, repo, shas }) {
  const last = shas.at(-1);
  if (shas.length < 2 || (await modeAt(gh, repo, last)) !== 'on') return { shared: false, reason: 'kontakten er ikke taendt' };
  const runs = await trainRuns(gh, repo, shas);
  if (!runs.at(-1)) return { shared: false, reason: 'ingen koersel for togets sidste commit endnu' };
  const open = runs.slice(0, -1).filter((run) => run && run.status !== 'completed');
  await Promise.allSettled(open.map((run) => post(`repos/${repo}/actions/runs/${run.id}/cancel`)));
  return { shared: true, cancelled: open.length };
}

/**
 * Starter togets afbrudte koersler igen og venter til de er i gang (hoejst `tries` maalinger, 6 min.).
 * GitHub kan bruge minutter paa at afslutte en afbrudt koersel, og foer det kan den ikke startes igen.
 */
export async function restore({ gh, post, repo, shas, pause = defaultPause, tries = 72 }) {
  if ((await modeAt(gh, repo, shas.at(-1))) !== 'on') return { restarted: 0 };
  const restarted = new Set();
  for (let i = 0; i < tries; i++) {
    // Et enkelt fejlet opslag maa ikke efterlade koersler afbrudt: proev igen ved naeste maaling.
    const found = await trainRuns(gh, repo, shas).catch(() => null);
    if (!found) { await pause(5000); continue; }
    const runs = found.slice(0, -1).filter(Boolean);
    const cancelled = runs.filter((run) => run.status === 'completed' && run.conclusion === 'cancelled');
    // En koersel under afbrydelse kan foerst startes igen, naar den er slut.
    if (cancelled.length === 0 && runs.every((run) => run.status === 'completed' || restarted.has(run.id))) break;
    const waiting = cancelled.filter((run) => !restarted.has(run.id));
    const results = await Promise.allSettled(waiting.map((run) => post(`repos/${repo}/actions/runs/${run.id}/rerun`)));
    results.forEach((result, n) => { if (result.status === 'fulfilled') restarted.add(waiting[n].id); });
    await pause(5000);
  }
  return { restarted: restarted.size };
}

/** Groent tog = sidste koersel groen OG bevis for at den daekkede hele toget. Ellers restore. */
export async function verify(deps) {
  const { gh, repo, shas } = deps;
  let reason = 'den faelles kontrol er ikke groen';
  try {
    const runs = await trainRuns(gh, repo, shas);
    if (runs.some(stopsTrain)) {
      reason = 'et commit i toget er roedt eller blev ikke gennemfoert';
    } else if (runs.at(-1)?.conclusion === 'success') {
      const proven = await trainProof(gh, repo, runs, shas);
      if (proven?.links.every(({ proof, jobs }) => proof.mode === 'on' && proof.ts === 'ok' && (!proof.marketing || marketingBuilt(jobs)))) return { green: true, base: proven.base };
      reason = 'intet bevis for at kontrollen daekkede hele toget';
    }
  } catch (err) {
    reason = `beviset kunne ikke laeses (${err.message})`;
  }
  return { green: false, reason, ...(await restore(deps)) };
}

const minutes = (jobs) => jobs.reduce((sum, job) => {
  const ms = Date.parse(job.completed_at) - Date.parse(job.started_at);
  return job.conclusion !== 'skipped' && ms > 0 ? sum + ms / 60_000 : sum;
}, 0);

/** Hvad den nye regel ville have afgjort. Rent opslag: skriver og aendrer intet paa GitHub. */
export async function shadow({ gh, repo, shas, current, solo }) {
  if (shas.length < 2 || solo) return { verdict: 'uaendret', agree: true, savedMinutes: 0, reason: solo ? 'tog med migration kontrolleres pr. SHA' : 'enkeltmerge' };
  const runs = await trainRuns(gh, repo, shas);
  const last = runs.at(-1);
  const jobs = await Promise.all(runs.map((run) => (run ? jobsOf(gh, repo, run) : [])));
  const savedMinutes = Math.round(jobs.slice(0, -1).reduce((sum, list) => sum + minutes(list), 0));
  const answer = (verdict, reason) => ({
    verdict,
    agree: verdict === 'ukendt' || current === 'ukendt' ? null : verdict === current,
    savedMinutes: verdict === 'groen' ? savedMinutes : 0,
    reason,
  });
  if (last?.status !== 'completed' || !['success', 'failure'].includes(last.conclusion)) return answer('ukendt', 'togets sidste commit har intet resultat');
  if (last.conclusion === 'failure') return answer('roed', 'togets sidste commit er roed; hver SHA kontrolleres');
  if (runs.some(stopsTrain)) return answer('roed', 'et tidligere commit i toget er roedt eller blev ikke gennemfoert');
  const proven = await trainProof(gh, repo, runs, shas);
  if (!proven) return answer('ukendt', 'intet bevis for hele toget; hver SHA kontrolleres');
  if (proven.links.some(({ proof }) => proof.ts === 'red')) return answer('roed', 'ny JS-fil i frontend/ et sted i toget');
  if (proven.links.some((link) => link.proof.marketing && !marketingBuilt(link.jobs))) return answer('ukendt', 'marketing ville blive bygget; det er ikke maalt paa det commit');
  return answer('groen', `daekker alt siden ${proven.base.slice(0, 8)}`);
}

export function shadowLine(result, current, count) {
  const agree = result.agree === null ? 'kan ikke afgoeres' : result.agree ? 'enig' : 'UENIG';
  return `[skygge #8505] tog paa ${count}: ny afgoerelse ${result.verdict}, gaeldende ${current} (${agree}). ${result.reason}. Sparet: ca. ${result.savedMinutes} maskinmin. Bestemmer intet.`;
}

function defaultPause(ms) { return new Promise((resolve) => { setTimeout(resolve, ms); }); }

const callGh = (args) => new Promise((resolve, reject) => {
  execFile('gh', ['api', ...args], { timeout: 20_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
    if (err) return reject(new Error(`gh api ${args.at(-1).split('?')[0]} fejlede`));
    try { return resolve(stdout.trim() ? JSON.parse(stdout) : null); } catch (parseErr) { return reject(parseErr); }
  });
});

/** Trinnets output. ci.yml bruger det kun, naar mode er 'on'. */
export const ciOutput = (c) => `mode=${c.mode}\nmarketing=${c.marketing}\nts=${c.offenders.length ? 'red' : 'ok'}\n`;

async function runCi() {
  const env = process.env;
  const mode = parseMode(readFileSync(new URL('./train-check.json', import.meta.url), 'utf8'));
  if (mode === 'off' || !SHA.test(env.PUSH_BEFORE) || !SHA.test(env.PUSH_AFTER)) return;
  const result = await coverage({ gh: (p) => callGh([p]), repo: env.REPO, sha: env.PUSH_AFTER, before: env.PUSH_BEFORE, mode });
  const message = proofMessage(result);
  console.log(`::notice title=${PROOF_TITLE}::${message}`);
  for (const file of result.offenders) console.log(`  ny JS-fil siden ${result.base.slice(0, 8)}: ${file}`);
  appendFileSync(env.GITHUB_OUTPUT, ciOutput(result));
  appendFileSync(env.GITHUB_STEP_SUMMARY, `train-check (#8505): \`${message}\`${mode === 'shadow' ? ' (skygge, bestemmer intet)' : ''}\n`);
}

export function queueArgs(argv) {
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const shas = String(value('--shas')).split(',');
  if (!shas.every((sha) => SHA.test(sha)) || !value('--repo')) throw new Error('--repo og --shas med fulde SHA\'er er paakraevet');
  return { repo: value('--repo'), shas, current: value('--current'), solo: argv.includes('--solo') };
}

async function runQueue(command, argv) {
  const { repo, shas, current, solo } = queueArgs(argv);
  const deps = { gh: (p) => callGh([p]), post: (p) => callGh(['-X', 'POST', p]), repo, shas };
  if (command !== 'shadow') return { prepare, verify, restore }[command](deps);
  if ((await modeAt(deps.gh, deps.repo, shas.at(-1))) !== 'shadow') return { line: null };
  const result = await shadow({ ...deps, current, solo });
  try {
    const dir = path.join(gitCommonRoot(path.dirname(fileURLToPath(import.meta.url))), '.claude', 'run');
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, 'train-check-shadow.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), shas, current, ...result })}\n`);
  } catch { /* logfilen er kun til maaling */ }
  return { ...result, line: shadowLine(result, current, shas.length) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...argv] = process.argv.slice(2);
  // Haard graense, saa koeen aldrig haenger paa et langsomt GitHub-svar.
  // verify og restore skal kunne naa at starte afbrudte koersler igen (kun naar kontakten er 'on').
  const limitMs = ['verify', 'restore'].includes(command) ? 480_000 : 30_000;
  setTimeout(() => { console.error('train-check: tidsgraense naaet'); process.exit(1); }, limitMs).unref();
  try {
    if (command === 'ci') await runCi();
    else if (['prepare', 'verify', 'restore', 'shadow'].includes(command)) console.log(JSON.stringify(await runQueue(command, argv)));
    else throw new Error('brug: train-check.mjs ci|prepare|verify|restore|shadow');
  } catch (err) {
    console.error(`train-check: ${err.message}`);
    process.exitCode = 1;
  }
}
