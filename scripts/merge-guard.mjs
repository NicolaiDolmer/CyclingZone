#!/usr/bin/env node
// merge-guard.mjs: merge-vagten i auto-toget (#8331, ejer 20/11).
//
// Baggrund: PR'er med ejerens merge-markoer gik i staa i stilhed. Set 20/11:
// markoer paa et gammelt commit (efter merge af main), hoved-CI der aldrig startede
// paa HEAD, og review-gate roed fordi det nye hoved ikke var reviewet. Auto-toget
// sprang dem bare over, koersel efter koersel.
//
// Vagten koeres af scripts/merge-autotrain.mjs efter vurderingen og:
//   1. finder hver aaben PR med en ejer-markoer, der IKKE er eligible i koerslen,
//      og klassificerer aarsagen (guardFindings, ren funktion);
//   2. taeller i .claude/run/merge-guard.json hvor mange koersler i traek hver
//      PR+aarsag er sprunget over (nulstilles naar PR'en er vaek eller eligible);
//   3. selvhelbreder KUN "CI ikke startet": een gang pr. hoved-SHA lukkes og
//      genaabnes PR'en (samme greb som manuelt 20/11), saa CI faar en ny chance.
//      Intet andet goeres automatisk: en markoer flyttes aldrig (ejerens go er
//      bundet til den SHA, ejeren har set);
//   4. skriver PR'en i `alerts`, naar den er sprunget over to koersler i traek af
//      samme aarsag, og logger "MERGE-VAGT: #N ...". Stop-hooken
//      (scripts/check-now-md.sh) laeser alerts og beder Claude spoerge ejeren.
//
// Maerket `hold` (ejer 23/12): en PR paa hold er ikke gaaet i staa. Den, der saetter
// maerket, skriver hvorfor i en kommentar (eller i PR-teksten) med ejerens konto:
//   <!-- hold: venter paa #N -->     (#N = PR eller issue; flere numre = alle)
//   <!-- hold: ejeren tester loerdag -->
// Vagten er tavs, til det, den venter paa, er faerdigt; saa melder den "kan fortsaette
// nu". Uden begrundelse melder den efter 24 timer. Den beder aldrig om at spoerge ejeren.
//
// Overset udlaegning (#8665, ejer 24/12 "Kun give besked"): har main serveraendringer, som
// Railway ikke har registreret efter DEPLOY_GRACE_MS, melder vagten det til merge-sessionen og
// een gang paa samlelisten #9056. Beviset er Railways egne deployments, ikke togets laas: laasen
// haeves af et senere commit uden backend, selv om aendringen stadig mangler. Vagten udlaegger
// aldrig noget; det kraever ejerens ja.
//
// CLI (til Stop-hooken; exit altid 0):
//   node scripts/merge-guard.mjs hook-lines [--file <sti>] [--now-epoch <sek>]
//        [--session-id <id>] [--branch <gren>] [--seen-file <sti>]
//   skriver "noegle<TAB>tekst" pr. aktuel alert. Uden --file: MERGE_GUARD_FILE
//   eller <hoved-checkout>/.claude/run/merge-guard.json. En alert vises kun i
//   merge-sessionen og paa PR'ens egen gren (visibleAlerts), og PR'ens status slaas
//   op lige foer visning. Tom tekst = ikke laengere aktuel: hooken husker kun noeglen.
//
// Tests: node --test scripts/merge-autotrain.test.mjs

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { gitCommonRoot } from './merge-queue-active-marker.mjs';

export const GUARD_RELATIVE = join('.claude', 'run', 'merge-guard.json');
// Hoved-workflowet "CI (AI-Autopilot)".
export const CI_WORKFLOW_FILE = 'ci.yml';
// Saa laenge maa et nyt hoved vente paa sin foerste CI-koersel, foer den kaldes "ikke startet".
export const CI_START_GRACE_MS = 15 * 60_000;
// Alert foerst efter to koersler i traek med samme aarsag (een koersel kan vaere tilfaeldig).
export const ALERT_AFTER_RUNS = 2;
// Stop-hooken ignorerer en tilstand, auto-toget ikke har skrevet laenge (opgaven staar stille).
export const HOOK_MAX_AGE_MS = 6 * 60 * 60_000;
// Saa laenge huskes en genstart pr. PR+SHA (een gang pr. hoved, ogsaa hvis PR'en en
// koersel ikke kunne vurderes).
export const RESTART_MEMORY_MS = 30 * 24 * 60 * 60_000;
// En fejlet genaabning meldes, til PR'en ses aaben igen, dog hoejst saa laenge.
export const REOPEN_ALERT_MS = 7 * 24 * 60 * 60_000;
// Saa laenge maa en PR staa paa hold uden begrundelse, foer vagten melder det.
export const HOLD_REASON_GRACE_MS = 24 * 60 * 60_000;
// Opslaget lige foer visning maa ikke holde Stop-hooken; ved timeout vises linjen.
export const LIVE_LOOKUP_TIMEOUT_MS = 5_000;
export const HOLD_LABEL = 'hold';
/** Samlelisten for advarsler, der ikke rammer spillerne (#9031, docs/OWNER_ALERT_ROUTING.md). */
export const DIGEST_ISSUE = 9056;
/**
 * Saa laenge maa Railway vaere om at registrere en serveraendring, foer den er overset.
 * Maalt 20/12-27/12: 111 af 112 kom inden for 5 min; den sidste var netop natten til 23/12 (9 timer).
 */
export const DEPLOY_GRACE_MS = 20 * 60_000;

export const REASON = Object.freeze({
  DRAFT: 'kladde',
  CONFLICT: 'konflikt',
  CI_NOT_STARTED: 'ci-ikke-startet',
  RED: 'roede-checks',
  REVIEW: 'review-mangler',
  STALE_MARKER: 'gammel-markoer',
  PENDING: 'checks-afventer',
  REOPEN_FAILED: 'genaabning-fejlede',
  HOLD: 'hold',
  HOLD_READY: 'hold-kan-fortsaette',
  HOLD_CLOSED: 'hold-grund-lukket',
  HOLD_NO_REASON: 'hold-uden-grund',
  DEPLOY_MISSED: 'udlaegning-overset',
  OTHER: 'andet',
});

const LABEL = Object.freeze({
  [REASON.DRAFT]: 'kladde',
  [REASON.CONFLICT]: 'konflikt med main',
  [REASON.CI_NOT_STARTED]: 'CI ikke startet paa hovedet',
  [REASON.RED]: 'roede checks',
  [REASON.REVIEW]: 'review mangler paa hovedet',
  [REASON.STALE_MARKER]: 'markoer paa gammelt commit',
  [REASON.PENDING]: 'checks afventer',
  [REASON.REOPEN_FAILED]: 'lukket af vagten, men IKKE genaabnet',
  [REASON.HOLD]: 'paa hold med vilje',
  [REASON.HOLD_READY]: 'kan fortsaette nu',
  [REASON.HOLD_CLOSED]: 'det, den venter paa, er lukket uden merge',
  [REASON.HOLD_NO_REASON]: 'paa hold uden begrundelse',
  [REASON.OTHER]: 'anden aarsag',
});

const SUGGESTION = Object.freeze({
  [REASON.DRAFT]: 'markér PR\'en klar (gh pr ready), hvis den er faerdig',
  [REASON.CONFLICT]: 'merge main ind og loes konflikten; ejeren giver derefter nyt go paa det nye hoved',
  [REASON.CI_NOT_STARTED]: 'vagten har allerede lukket+genaabnet een gang paa dette hoved; tjek Actions eller push et nyt commit',
  [REASON.RED]: 'ret de roede checks',
  [REASON.REVIEW]: 'bed Codex/Claude om review af det nye hoved',
  [REASON.STALE_MARKER]: 'vis ejeren det nye hoved; nyt "merge" giver en ny markoer (vagten flytter aldrig en markoer)',
  [REASON.PENDING]: 'vent paa CI',
  [REASON.REOPEN_FAILED]: 'genaabn PR\'en straks: gh pr reopen',
  [REASON.HOLD]: 'vent',
  [REASON.HOLD_READY]: 'fjern maerket hold, hvis intet andet holder den',
  [REASON.HOLD_CLOSED]: 'afgoer, om PR\'en stadig skal vente; ret hold-linjen eller fjern maerket',
  [REASON.HOLD_NO_REASON]: 'skriv hvorfor i en kommentar, fx <!-- hold: venter paa #N -->, eller fjern maerket',
  [REASON.OTHER]: 'se auto-togets log for aarsagen',
});

// Checks der afventer er normalt (CI kan staa i GitHubs koe i over en time): ingen alert.
// En PR paa hold med en begrundelse er heller ikke gaaet i staa.
const SILENT = new Set([REASON.PENDING, REASON.HOLD]);
const HOLD_REASONS = new Set([REASON.HOLD, REASON.HOLD_READY, REASON.HOLD_CLOSED, REASON.HOLD_NO_REASON]);
// Meldes ved foerste koersel: et opslag har vist, at ventetiden er slut.
const AT_ONCE = new Set([REASON.HOLD_READY, REASON.HOLD_CLOSED]);

const OWNER_MARKER_GLOBAL_RE = /<!--\s*merge-autotrain:\s*ejer-merge\s+sha=([0-9a-f]{7,40})\s*-->/gi;

const HOLD_LINE_RE = /<!--\s*hold:\s*([\s\S]*?)\s*-->/gi;

const lower = (s) => String(s ?? '').toLowerCase();
const sha7 = (s) => String(s ?? '').slice(0, 7);

// ── Ren kerne ──────────────────────────────────────────────────────────────

/** Seneste ejer-markoer-SHA (kommentarer i kronologisk raekkefoelge), uanset hoved. null = ingen. */
export function latestOwnerMarkerSha(comments, ownerLogin) {
  const owner = lower(ownerLogin);
  if (!owner) return null;
  let latest = null;
  for (const c of comments ?? []) {
    if (lower(c?.author?.login) !== owner) continue;
    for (const m of String(c?.body ?? '').matchAll(OWNER_MARKER_GLOBAL_RE)) latest = m[1].toLowerCase();
  }
  return latest;
}

/**
 * PR'ens hold: null uden maerket, ellers { text, waitsFor }. Seneste linje i ejerens
 * kommentarer vinder; ellers PR-teksten, hvis ejeren har skrevet PR'en. Andres linjer taeller ikke.
 */
export function holdOf(pr, ownerLogin) {
  const labels = (pr?.labels ?? []).map((l) => lower(typeof l === 'string' ? l : l?.name));
  if (!labels.includes(HOLD_LABEL)) return null;
  const owner = lower(ownerLogin);
  const byOwner = (x) => owner !== '' && lower(x?.author?.login) === owner;
  let text = '';
  for (const source of [pr, ...(pr?.comments ?? [])].filter(byOwner)) {
    for (const m of String(source.body ?? '').matchAll(HOLD_LINE_RE)) text = m[1];
  }
  const waitsFor = [...new Set([...text.matchAll(/(?:#|\/(?:pull|issues)\/)(\d+)/g)].map((m) => Number(m[1])))].filter((n) => n !== Number(pr?.number));
  return { text, waitsFor };
}

/** Aarsagen for en PR paa hold. `waits` = { [nummer]: 'done'|'closed'|'open'|'missing' }; mangler = ukendt, vent. */
export function classifyHold(hold, waits = {}) {
  const list = (state) => hold.waitsFor.filter((n) => waits[n] === state).map((n) => `#${n}`).join(', ');
  if (!hold.text) return { reason: REASON.HOLD_NO_REASON, detail: '' };
  if (list('missing')) return { reason: REASON.HOLD_NO_REASON, detail: `${list('missing')} findes ikke` };
  if (list('closed')) return { reason: REASON.HOLD_CLOSED, detail: list('closed') };
  if (hold.waitsFor.length && hold.waitsFor.every((n) => waits[n] === 'done')) {
    return { reason: REASON.HOLD_READY, detail: `${list('done')} er faerdig` };
  }
  return { reason: REASON.HOLD, detail: hold.text };
}

/** Kraever klassifikationen CI-fakta (koersler + commit-tid)? Kun naar checks ikke er groenne. */
export function needsCiFacts(e) {
  return Boolean(e?.ownerMarkerSha) && !e?.eligible && String(e?.reason ?? '').startsWith('checks:');
}

/** Ingen koersel af hoved-CI for hovedet, og hovedet er aeldre end fristen. Ukendt = nej (ingen genstart). */
export function ciNotStarted(facts, now) {
  if (!facts || facts.ciRuns !== 0) return false;
  const t = Date.parse(String(facts.headCommittedAt ?? ''));
  return Number.isFinite(t) && now.getTime() - t > CI_START_GRACE_MS;
}

/** Aarsagen til at en PR med ejer-markoer ikke er eligible. */
export function classifyStall(e, facts, now, waits) {
  if (e?.hold) return classifyHold(e.hold, waits);
  const reason = String(e?.reason ?? '');
  if (reason === 'draft') return { reason: REASON.DRAFT, detail: '' };
  if (/^mergeable=(CONFLICTING|DIRTY)/i.test(reason)) return { reason: REASON.CONFLICT, detail: reason };
  if (reason.startsWith('checks:') && ciNotStarted(facts, now)) {
    return { reason: REASON.CI_NOT_STARTED, detail: `ingen ${CI_WORKFLOW_FILE}-koersel for ${sha7(e?.headSha)}` };
  }
  const red = /^checks: roed: (.*)$/.exec(reason);
  if (red) return { reason: REASON.RED, detail: red[1] };
  if (reason.startsWith('checks: afventer')) return { reason: REASON.PENDING, detail: reason.replace(/^checks: /, '') };
  // review-gate fejler (venter ikke), naar review mangler; "afventer" er workflowet i koe.
  if (reason === 'review-gate afventer') return { reason: REASON.PENDING, detail: reason };
  if (/review-gate/.test(reason)) return { reason: REASON.REVIEW, detail: reason };
  const head = lower(e?.headSha);
  const marker = lower(e?.ownerMarkerSha);
  if (marker && !head.startsWith(marker)) {
    return { reason: REASON.STALE_MARKER, detail: `markoer ${sha7(marker)}, hoved ${sha7(head)}` };
  }
  return { reason: REASON.OTHER, detail: reason };
}

/**
 * Fund: hver PR med ejer-markoer, der ikke er eligible i denne koersel.
 * `ciFacts` = { [pr]: { ciRuns, headCommittedAt } } for PR'er hvor needsCiFacts er sand.
 * `waits` = status for de numre, PR'er paa hold venter paa (classifyHold).
 */
export function guardFindings({ evaluations, ciFacts = {}, waits = {}, now = new Date() }) {
  return (evaluations ?? [])
    .filter((e) => e?.ownerMarkerSha && !e.eligible && Number.isSafeInteger(e.number))
    .map((e) => ({
      pr: e.number,
      title: String(e.title ?? ''),
      headSha: String(e.headSha ?? ''),
      markerSha: e.ownerMarkerSha,
      branch: String(e.branch ?? ''),
      ...classifyStall(e, ciFacts[e.number], now, waits),
    }));
}

/** PR'er der skal lukkes+genaabnes nu: CI ikke startet, og ikke allerede forsoegt paa samme hoved. */
export function restartCandidates(findings, prev) {
  const done = prev?.restarts ?? {};
  return (findings ?? []).filter((f) => f.reason === REASON.CI_NOT_STARTED && done[f.pr]?.headSha !== f.headSha);
}

export function alertFor(entry) {
  return {
    pr: entry.pr,
    title: entry.title,
    branch: entry.branch ?? '',
    reason: entry.reason,
    label: LABEL[entry.reason] ?? entry.reason,
    detail: entry.detail ?? '',
    since: entry.since,
    runs: entry.count,
    suggestion: SUGGESTION[entry.reason] ?? SUGGESTION[REASON.OTHER],
  };
}

/**
 * Naeste tilstand. Samme PR+aarsag som sidst = taelleren stiger og `since` bevares;
 * ny aarsag = starter forfra; PR uden fund (eligible, lukket, merget, uden markoer)
 * = nulstillet.
 * Genstarter huskes i RESTART_MEMORY_MS uanset om PR'en blev vurderet: en PR der
 * midlertidigt ikke kunne vurderes, maa ikke faa samme hoved genstartet igen
 * (Codex P2). En fejlet genaabning bliver i alerts, til PR'en er SET aaben igen
 * (`openNumbers` = de vurderede PR'er) eller er over REOPEN_ALERT_MS gammel.
 */
export function nextGuardState(prev, findings, { now = new Date(), openNumbers = [] } = {}) {
  const at = now.toISOString();
  const prevEntries = prev?.entries ?? {};
  const entries = {};
  for (const f of findings ?? []) {
    const old = prevEntries[f.pr];
    const same = old && old.reason === f.reason;
    entries[f.pr] = {
      pr: f.pr,
      title: f.title,
      headSha: f.headSha,
      branch: f.branch ?? '',
      reason: f.reason,
      detail: f.detail ?? '',
      since: same ? old.since : at,
      count: same ? (Number(old.count) || 0) + 1 : 1,
    };
  }
  const open = new Set((openNumbers ?? []).map(Number));
  const ageMs = (iso) => now.getTime() - Date.parse(String(iso ?? ''));
  const restarts = {};
  for (const [n, r] of Object.entries(prev?.restarts ?? {})) if (ageMs(r?.at) < RESTART_MEMORY_MS) restarts[n] = r;
  const reopenFailed = {};
  for (const [n, a] of Object.entries(prev?.reopenFailed ?? {})) {
    if (!open.has(Number(n)) && ageMs(a?.since) < REOPEN_ALERT_MS) reopenFailed[n] = a;
  }
  const state = { version: 1, updatedAt: at, entries, restarts, reopenFailed, alerts: [] };
  return withAlerts(state);
}

/**
 * #8665: serveraendringer paa main, som Railway ikke har registreret, eller null.
 * `gap` = { from: nyeste SHA hos Railway, head: main }, false = Railway er med, og
 * null/undefined = ukendt (saa bevares det, vi vidste). `digest` = skrevet paa samlelisten.
 */
export function nextMissedDeploy(prev, gap, now) {
  if (gap === false) return null;
  if (!gap || prev?.from === gap.from) return prev ?? null;
  return { from: gap.from, head: gap.head, since: now.toISOString(), digest: false };
}

const missedDue = (m, now) => Boolean(m) && now - Date.parse(m.since) >= DEPLOY_GRACE_MS;

export function missedDeployDigest({ from, head }, repo) {
  return ['<!-- owner-alert-digest -->', `**merge-tog** · serverændringer på main (${sha7(head)}) er ikke lagt ud`, '',
    `Railways nyeste udlægning er ${sha7(from)}. Enten har Railway overset ændringerne, eller også er en ældre udgave lagt ud igen. De lægges kun ud efter ejerens ja. Genkør derefter Deploy verify. Forskellen: https://github.com/${repo}/compare/${from}...${head}`].join('\n');
}

function isDue(entry, now) {
  if (SILENT.has(entry.reason)) return false;
  if (AT_ONCE.has(entry.reason)) return true;
  if (entry.reason === REASON.HOLD_NO_REASON) return now - Date.parse(entry.since) >= HOLD_REASON_GRACE_MS;
  return entry.count >= ALERT_AFTER_RUNS;
}

/** alerts = vedvarende fejlede genaabninger + PR'er, der er sprunget over laenge nok (isDue). */
export function withAlerts(state) {
  const now = Date.parse(state.updatedAt);
  const stalled = Object.values(state.entries ?? {})
    .filter((e) => isDue(e, now))
    .map(alertFor);
  const missed = missedDue(state.deployMissed, now) ? [{ ...state.deployMissed, reason: REASON.DEPLOY_MISSED }] : [];
  state.alerts = [...missed, ...[...Object.values(state.reopenFailed ?? {}), ...stalled].sort((a, b) => a.pr - b.pr)];
  return state;
}

const COPENHAGEN = new Intl.DateTimeFormat('da-DK', { timeZone: 'Europe/Copenhagen', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
const clean = (s, max = 80) => String(s ?? '').replace(/[\t\r\n]+/g, ' ').replace(/"/g, '\'').slice(0, max);

export function alertLine(a) {
  const since = Number.isFinite(Date.parse(a?.since)) ? COPENHAGEN.format(new Date(a.since)) : '?';
  if (a?.reason === REASON.DEPLOY_MISSED) return `MERGE-VAGT: Railways nyeste udlaegning er ${sha7(a.from)}, men main (${sha7(a.head)}) har nyere serveraendringer (set ${since}). De er ikke lagt ud. Forslag: tjek Railway, laeg kun ud igen efter ejerens ja, og genkoer derefter Deploy verify.`;
  const detail = a?.detail ? `: ${clean(a.detail, 120)}` : '';
  if (HOLD_REASONS.has(a?.reason)) return `MERGE-VAGT: #${a?.pr} "${clean(a?.title)}" har staaet paa hold siden ${since}, ${a?.label}${detail}. Forslag: ${a?.suggestion ?? ''}.`;
  return `MERGE-VAGT: #${a?.pr} "${clean(a?.title)}" har ejerens markoer, men staar stille siden ${since} (${a?.label ?? a?.reason}${detail}; ${a?.runs ?? '?'} koersler i traek). Forslag: ${a?.suggestion ?? ''}.`;
}

/**
 * Hvilke alerts skal DENNE session se? Merge-sessionen ser alle; andre kun PR'en paa deres
 * egen gren. Er sessionen ukendt, eller koerer der ingen merge-session, vises alle: en
 * advarsel maa ikke forsvinde, fordi modtageren mangler. mergeSessions = null: ukendt.
 */
export function visibleAlerts(alerts, { sessionId = '', branch = '', mergeSessions = null } = {}) {
  if (!sessionId || !mergeSessions?.length || mergeSessions.includes(sessionId)) return alerts;
  return alerts.filter((a) => branch && a?.branch === branch);
}

/**
 * Er alerten stadig sand? `live` = { state, labels } hentet lige nu; mangler = ukendt, vis som foer.
 * En fejlet genaabning er netop en LUKKET PR, saa den er foerst loest, naar PR'en er aaben igen.
 */
export function stillCurrent(alert, live) {
  if (!live) return true;
  if (alert?.reason === REASON.REOPEN_FAILED) return live.state === 'CLOSED';
  if (live.state !== 'OPEN') return false;
  return live.labels.includes(HOLD_LABEL) === HOLD_REASONS.has(alert?.reason);
}

/** Linjer til Stop-hooken: "noegle<TAB>tekst". Tom, hvis tilstanden er for gammel eller ugyldig. */
export function hookLines(state, { now = new Date(), viewer = {}, seen = new Set(), lookup = () => ({}) } = {}) {
  const updated = Date.parse(String(state?.updatedAt ?? ''));
  if (!Number.isFinite(updated) || now.getTime() - updated > HOOK_MAX_AGE_MS) return [];
  const fresh = visibleAlerts(Array.isArray(state?.alerts) ? state.alerts : [], viewer)
    .map((a) => ({ a, key: `merge-guard:${a?.pr ?? sha7(a?.from)}:${a?.reason}:${a?.since}`.replace(/\s+/g, '') }))
    .filter(({ key }) => !seen.has(key));
  if (!fresh.length) return [];
  const numbers = fresh.map(({ a }) => a.pr).filter(Number.isSafeInteger);
  const live = numbers.length ? lookup(numbers) : {};
  return fresh.map(({ a, key }) => {
    if (!stillCurrent(a, live[a.pr])) return `${key}\t`;
    return `${key}\t${alertLine(a)}${HOLD_REASONS.has(a.reason) ? '' : ' Spoerg ejeren nu.'}`;
  });
}

// ── IO ─────────────────────────────────────────────────────────────────────

export function readGuardState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeGuardState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

function defaultGh(args, { timeout = 60_000 } = {}) {
  const res = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 });
  if (res.error) return { status: -1, stdout: '', stderr: String(res.error.message ?? res.error) };
  return { status: res.status, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
}

/** Antal koersler af hoved-CI for SHA'en + hovedets commit-tid. Kaster ved gh-fejl. */
export function fetchCiFacts({ repo, headSha, gh = defaultGh }) {
  const runs = gh(['run', 'list', '--repo', repo, '--workflow', CI_WORKFLOW_FILE, '--commit', headSha, '--limit', '5', '--json', 'databaseId']);
  if (runs.status !== 0) throw new Error(`gh run list exit ${runs.status}: ${runs.stderr.trim().slice(0, 160)}`);
  const commit = gh(['api', `repos/${repo}/commits/${headSha}`, '--jq', '.commit.committer.date']);
  if (commit.status !== 0) throw new Error(`gh api commits exit ${commit.status}: ${commit.stderr.trim().slice(0, 160)}`);
  const list = JSON.parse(runs.stdout || '[]');
  return { ciRuns: Array.isArray(list) ? list.length : 0, headCommittedAt: commit.stdout.trim() };
}

/** Status for det, en PR paa hold venter paa. Issue-API'et svarer for baade PR'er og issues. null = ukendt. */
export function fetchWaitState({ repo, number, gh = defaultGh }) {
  const res = gh(['api', `repos/${repo}/issues/${number}`, '--jq', '[.state, (.pull_request != null), (.pull_request.merged_at != null)] | join(",")']);
  if (res.status !== 0) return /HTTP 4(?:04|10)/.test(res.stderr) ? 'missing' : null;
  const [state, isPr, merged] = res.stdout.trim().split(',');
  if (state === 'open') return 'open';
  if (state !== 'closed') return null;
  return isPr === 'true' && merged !== 'true' ? 'closed' : 'done';
}

/** PR'ernes status lige nu i EET kald: { [pr]: { state, labels } }. Fejl eller timeout = {} (vis som foer). */
export function fetchLive({ repo, numbers, gh = defaultGh }) {
  const [owner, name] = String(repo ?? '').split('/');
  const wanted = numbers.filter(Number.isSafeInteger);
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name ?? '') || !wanted.length) return {};
  const fields = wanted.map((n) => `p${n}: pullRequest(number: ${n}) { state labels(first: 100) { nodes { name } } }`).join(' ');
  const res = gh(['api', 'graphql', '-f', `query={ repository(owner: "${owner}", name: "${name}") { ${fields} } }`], { timeout: LIVE_LOOKUP_TIMEOUT_MS });
  const live = {};
  try {
    const found = JSON.parse(res.stdout)?.data?.repository ?? {};
    for (const n of wanted) {
      const p = found[`p${n}`];
      if (p?.state && Array.isArray(p.labels?.nodes)) live[n] = { state: p.state, labels: p.labels.nodes.map((l) => lower(l?.name)) };
    }
  } catch { /* intet brugbart svar: alle linjer vises */ }
  return live;
}

// Samme regel som scripts/hooks/lib/running-work.mjs: en merge-session venter paa toget som "idle". Efter 30 min er den kun en aaben fane.
const MERGE_SESSION_IDLE_MS = 30 * 60_000;

/** Levende merge-sessioner: navnet begynder med "Merge" (fx "Merge og til dørs"). null = listen kan ikke laeses. */
export function liveMergeSessions(dir = process.env.CZ_CLAUDE_SESSIONS_DIR || join(homedir(), '.claude', 'sessions'), nowMs = Date.now()) {
  let files;
  try { files = readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)); } catch { return null; }
  const ids = [];
  for (const f of files) {
    try {
      const s = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (!s.sessionId || !/^merge\b/i.test(String(s.name ?? ''))) continue;
      if (String(s.status ?? '').toLowerCase() === 'idle' && !(nowMs - Number(s.updatedAt) < MERGE_SESSION_IDLE_MS)) continue;
      process.kill(Number(s.pid), 0);
      ids.push(s.sessionId);
    } catch { /* doed proces eller halvskrevet fil */ }
  }
  return ids;
}

/** Luk + genaabn (som manuelt 20/11). Genaabningen proeves to gange; en lukket PR maa ikke blive liggende. */
export function restartPr(number, { repo, gh = defaultGh }) {
  const closed = gh(['pr', 'close', String(number), '--repo', repo]);
  if (closed.status !== 0) return { ok: false, closed: false, reopened: false, error: closed.stderr.trim().slice(0, 160) };
  let reopened = gh(['pr', 'reopen', String(number), '--repo', repo]);
  if (reopened.status !== 0) reopened = gh(['pr', 'reopen', String(number), '--repo', repo]);
  if (reopened.status !== 0) return { ok: false, closed: true, reopened: false, error: reopened.stderr.trim().slice(0, 160) };
  return { ok: true, closed: true, reopened: true };
}

/**
 * Een vagt-koersel efter auto-togets vurdering. Fail-soft: fejl logges, toget koerer videre.
 * Dry-run: klassificerer og logger, men genstarter intet og skriver ingen tilstand.
 */
export function runMergeGuard({ evaluations, repo, repoRoot, now = new Date(), dryRun = false, deployGap = null, gh = defaultGh, file = null, log = () => {} }) {
  const stateFile = file ?? join(repoRoot, GUARD_RELATIVE);
  const prev = readGuardState(stateFile);
  const ciFacts = {};
  for (const e of (evaluations ?? []).filter(needsCiFacts)) {
    try {
      ciFacts[e.number] = fetchCiFacts({ repo, headSha: e.headSha, gh });
    } catch (err) {
      log(`  vagt: #${e.number}: CI-fakta kunne ikke hentes (${err?.message ?? err}).`);
    }
  }
  const waits = {};
  for (const n of new Set((evaluations ?? []).filter((e) => e?.ownerMarkerSha).flatMap((e) => e.hold?.waitsFor ?? []))) {
    waits[n] = fetchWaitState({ repo, number: n, gh });
    if (!waits[n]) log(`  vagt: #${n} (en PR paa hold venter paa den) kunne ikke slaas op.`);
  }
  const findings = guardFindings({ evaluations, ciFacts, waits, now });
  for (const f of findings) log(`  vagt: #${f.pr} har ejer-markoer, men er ikke klar: ${LABEL[f.reason] ?? f.reason}${f.detail ? ` (${f.detail})` : ''}.`);
  const state = nextGuardState(prev, findings, { now, openNumbers: (evaluations ?? []).map((e) => e?.number) });
  state.repo = repo;
  const missed = nextMissedDeploy(prev?.deployMissed, deployGap, now);
  if (missed) {
    state.deployMissed = missed;
    withAlerts(state);
    if (!dryRun && !missed.digest && missedDue(missed, now.getTime())) {
      // Kvitteringen gemmes foerst: kan den ikke gemmes, skrives intet, for ellers kom
      // kommentaren igen ved hver koersel. Fejler kommentaren, proeves den naeste gang.
      try {
        missed.digest = true;
        writeGuardState(stateFile, state);
        missed.digest = gh(['issue', 'comment', String(DIGEST_ISSUE), '--repo', repo, '--body', missedDeployDigest(missed, repo)]).status === 0;
      } catch { missed.digest = false; }
      log(`  vagt: overset udlaegning ${missed.digest ? 'er skrevet' : 'kunne ikke skrives'} paa samlelisten #${DIGEST_ISSUE}.`);
    }
  }
  const restarted = [];
  for (const f of restartCandidates(findings, prev)) {
    if (dryRun) { log(`  DRY-RUN: MERGE-VAGT ville lukke+genaabne #${f.pr} (CI ikke startet paa ${sha7(f.headSha)}).`); continue; }
    const res = restartPr(f.pr, { repo, gh });
    // Registreres ogsaa ved fejl, saa samme hoved aldrig proeves igen.
    state.restarts[f.pr] = { headSha: f.headSha, at: now.toISOString(), ok: res.ok };
    restarted.push({ pr: f.pr, ...res });
    if (res.ok) {
      log(`  MERGE-VAGT: #${f.pr} lukket+genaabnet, fordi CI ikke startede paa ${sha7(f.headSha)}.`);
    } else if (res.closed && !res.reopened) {
      state.reopenFailed[f.pr] = alertFor({ pr: f.pr, title: f.title, reason: REASON.REOPEN_FAILED, detail: res.error, since: now.toISOString(), count: 1 });
      withAlerts(state);
      log(`  MERGE-VAGT: #${f.pr} blev lukket, men genaabning FEJLEDE (${res.error}). Genaabn straks.`);
    } else {
      log(`  MERGE-VAGT: #${f.pr} kunne ikke lukkes til genstart (${res.error}).`);
    }
  }
  for (const a of state.alerts) log(`  ${alertLine(a)}`);
  if (!dryRun) {
    try { writeGuardState(stateFile, state); } catch (err) { log(`  vagt: tilstanden kunne ikke gemmes (${err?.message ?? err}).`); }
  }
  return { findings, state, restarted };
}

function parseCli(argv) {
  const out = { cmd: argv[0], file: process.env.MERGE_GUARD_FILE || null, nowEpoch: null, sessionId: '', branch: '', seenFile: null };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--file') out.file = argv[++i] ?? null;
    else if (argv[i] === '--now-epoch') out.nowEpoch = Number(argv[++i]);
    else if (argv[i] === '--session-id') out.sessionId = argv[++i] ?? '';
    else if (argv[i] === '--branch') out.branch = argv[++i] ?? '';
    else if (argv[i] === '--seen-file') out.seenFile = argv[++i] || null;
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const cli = parseCli(process.argv.slice(2));
    if (cli.cmd === 'hook-lines') {
      const file = cli.file ?? join(gitCommonRoot(process.cwd()) ?? process.cwd(), GUARD_RELATIVE);
      const now = Number.isFinite(cli.nowEpoch) && cli.nowEpoch > 0 ? new Date(cli.nowEpoch * 1000) : new Date();
      const state = readGuardState(file);
      let seen = new Set();
      try { if (cli.seenFile) seen = new Set(readFileSync(cli.seenFile, 'utf8').split(/\r?\n/)); } catch { /* ingen liste: intet er set */ }
      // MERGE_GUARD_LIVE_FILE erstatter opslaget i testene (samme form som fetchLive).
      const lookup = (numbers) => (process.env.MERGE_GUARD_LIVE_FILE
        ? JSON.parse(readFileSync(process.env.MERGE_GUARD_LIVE_FILE, 'utf8'))
        : fetchLive({ repo: state.repo, numbers }));
      const viewer = { sessionId: cli.sessionId, branch: cli.branch, mergeSessions: liveMergeSessions(undefined, now.getTime()) };
      for (const line of hookLines(state, { now, viewer, seen, lookup })) process.stdout.write(`${line}\n`);
    }
  } catch { /* fail-soft: hooken maa aldrig fejle pga. vagten */ }
  process.exitCode = 0;
}
