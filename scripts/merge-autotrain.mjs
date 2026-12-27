#!/usr/bin/env node
// merge-autotrain.mjs: auto-tog for merge-koeen (#7654, ejer-valg 4/11).
//
// Baggrund: merges gik for langsomt, fordi et tog kun koerte naar en session
// huskede at starte det. Dette script koeres af en Windows-planlagt opgave paa
// PC1 (scripts/install-merge-autotrain-task.ps1, hvert 20. minut) og:
//   1. lister aabne, ikke-draft PR'er mod main;
//   2. vaelger dem der er klar: paakraevede checks groenne, review-gate groen
//      (samme regel som scripts/lib/league-check.ps1), MERGEABLE, og en
//      staaende kategori fra scripts/merge-queue-classify.mjs (hard rule 35).
//      EJER-GO koerer kun med ejerens eksplicitte merge-markoer (se nedenfor).
//      Dependabot-PR'er faar togets egen dom (#9373): kun minor/patch efter Dependabots
//      commit-metadata og et deterministisk diff-tjek er kategori (c); resten er ejer-go;
//   3. kalder scripts/merge-queue.ps1 EEN gang med ET samlet tog (ejer 17/11, #8331):
//      op til TRAIN_MAX_BATCH klare PR'er, hoejst TRAIN_MAX_DEPLOY deploy-PR'er sidst i toget (solo alene).
//      Hver PR vurderes frisk lige foer koeen startes, og koeen faar det vurderede
//      hoved pr. PR (-ExpectHead); et andet hoved merges aldrig (Codex P1 #7657).
//      Koeen faar -CiTimeoutMinutes 90 (17/11: 25 min gav falsk timeout og laaste toget,
//      mens main-CI stod i GitHubs koe). Kun hvis ingen anden koe koerer (tog-markoeren
//      fra #7633: levende markoer = goer intet; koeen tager den selv atomisk, exit 3).
//
// Ejerens merge-markoer: EJER-GO-PR'er (ogsaa dem med den klaebende
// klassifikator-markoer "merge-queue-category: ejer-go") medtages KUN naar en
// kommentar fra repo-ejerens konto indeholder
//   <!-- merge-autotrain: ejer-merge sha=<head-sha, min. 7 hex> -->
// og SHA'en matcher PR'ens nuvaerende hoved. Den skrives kun efter ejerens
// ordrette "merge" (hard rule 35). Et nyt push goer markoeren ugyldig, saa et
// go aldrig daekker kode ejeren ikke har set. Kommentarer fra andre konti
// ignoreres (repoet er offentligt).
//
// Gen-bestilling af Codex-review (#7654, ejer 23/11): efter update-branch eller merge af
// main i en PR staar Codex-reviewet paa det gamle hoved, og ingen bestilte et nyt, saa PR'en
// stod stille. For hver aaben, ikke-draft PR med ejer-markoer eller staaende kategori, hvor
// review-gatens Codex-del mangler paa HEAD, skriver toget EN `@codex review`-kommentar
// (idempotent pr. hoved: ikke naar en bestilling allerede daekker hovedet. Togets egen bestilling
// baerer en skjult markoer med hoved-SHA'en; en manuel bestilling daekker, hvis den er skrevet
// efter hovedets commit).
// Svarede Codex "Something went wrong", bestilles igen hoejst een gang i timen. Ejer-markoerer
// roeres aldrig.
//
// Merge-resultat-vagten (#5271, ejer-ja 20/12): lige foer koeen startes, bygger
// scripts/merge-result-guard.mjs merge-resultatet (origin/main + toget i raekkefoelge) i et
// midlertidigt worktree og koerer de faste kontroller. En PR der fejler, tages ud af toget
// ("VAGT:"-linje i loggen); kan vagten ikke doemme, merges intet i koerslen.
//
// Merge-koeen genkontrollerer selv checks, review-gate, liga-audit og boelge-
// ownership foer hvert merge; udvaelgelsen her er kun forfilteret.
//
// CLI (exit altid 0, fail-soft):
//   node scripts/merge-autotrain.mjs [--dry-run] [--log] [--repo owner/name]
//   --dry-run  laeser og viser beslutningerne; ingen koe eller tilstand.
//   --log      skriver ogsaa til .claude/run/merge-autotrain.log (bruges af den planlagte opgave).
//
// Tests: node --test scripts/merge-autotrain.test.mjs

import { readLatestPrChecks } from './lib/pr-checks.mjs';
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CATEGORY, CATEGORY_LABEL, DEFAULT_REPO, OWNER_GO_MARKER, classifyPr, fetchMigrationFacts, formatClassification } from './merge-queue-classify.mjs';
import { gitCommonRoot, markerFilePath, readActiveMarker } from './merge-queue-active-marker.mjs';
import { deploymentAttemptState, handedOffRunVerdict } from './ci/deploy-verification-state.mjs';
import { GUARD_MAX_ROUNDS, notifyMergeResultRejections, runMergeResultGuard } from './merge-result-guard.mjs';
import { classifyPrFiles, mustRunAlone, needsRailwayVerification, touchesVercel } from './merge-queue-files.mjs';
import { createAffectedCronJobs } from './ci/cron-deploy-verification.mjs';
import { holdOf, latestOwnerMarkerSha, runMergeGuard } from './merge-guard.mjs';
import { evaluateOwnerGo, ownerMarkers, reviewMarkers } from './lib/owner-go-sha.mjs';
import { checkPr } from './owner-go-check.mjs';
import { runStallComments } from './merge-stall-comment.mjs';
import { CODEX_LOGIN, EXEMPT_AUTHORS, TRUSTED_GATE_EVENT, evaluateCodex } from './review-gate.mjs';
import { actionTagKey, lockfileProblem, manifestProblem, usesProblem, versionBumpKind } from './dependabot-evidence.mjs';

export const LOG_RELATIVE = join('.claude', 'run', 'merge-autotrain.log');
// Samme loft som merge-queue.ps1's -MaxBatch (testen laaser de to sammen).
// Ejer 23/12: 5 -> 8. I 22 af 26 tog blev klare PR'er tilbage og ventede en hel runde.
export const TRAIN_MAX_BATCH = 8;
// Ejer 20/11: op til 3 deploy-PR'er pr. tog, ejer 23/12: 5 (koeen understoetter det siden 23/10, -MaxDeployBatch);
// togets sidste merge-SHA baerer deploy-verifikationen, og koeen lukker selv toget, hvis den sidste
// PR ikke daekker togets deploy-maal (Codex P1 #7104). En solo-PR (migration/motor) koerer altid alene.
export const TRAIN_MAX_DEPLOY = 5;
// main-CI tog 76-110 min i koe-spidser 16-17/11; sendes eksplicit til koeen.
export const QUEUE_CI_TIMEOUT_MINUTES = 90;
// merge-queue.ps1: 2 = nogle PR'er sprunget over, men det merged er verificeret; 3 = en anden koe ejer markoeren.
export const QUEUE_EXIT_PARTIAL = 2;
export const QUEUE_EXIT_BUSY = 3;
// Codex P1 (#7657): en koe der sluttede uden exit 0 (main-CI/deploy roed eller uverificeret)
// laaser toget paa tvaers af koersler, til main's HEAD er positivt verificeret.
export const BLOCK_RELATIVE = join('.claude', 'run', 'merge-autotrain-block.json');
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
// #8665: 'pending' er deploy-verify's SLUTSVAR for et attempt og aendrer sig aldrig af sig selv.
// Et laast tog spoerger derfor igen (gh run rerun) i stedet for at laese det samme svar hvert
// 5. minut. Loftet holder et reelt doedt deploy fra at koere i ring.
export const DEPLOY_MAX_ATTEMPTS = 12;
// Et pending-attempt har ventet ca. 40 min. Mangler Railways deployment stadig efter det andet,
// har Railway overset merget (natten til 23/12), og flere genkoersler hjaelper ikke. Foerst fra
// attempt 2: GitHubs liste kan halte efter Railway (#5489), saa der spoerges altid een gang til.
export const MISSED_MIN_ATTEMPTS = 2;
export const RAILWAY_ENVIRONMENT = 'fantastic-connection / production';

// Labels der altid holder en PR ude af toget.
export const HOLD_LABELS = Object.freeze(['claude:blocked', 'codex:blocked-access', 'do-not-merge', 'hold']);

export const OWNER_MERGE_MARKER_RE = /<!--\s*merge-autotrain:\s*ejer-merge\s+sha=([0-9a-f]{7,40})\s*-->/i;

// ── Ren kerne ──────────────────────────────────────────────────────────────

/** Paakraevede checks: mindst eet, og alle pass/skipping (som `gh pr checks --required` exit 0). */
export function requiredChecksStatus(checks) {
  const list = Array.isArray(checks) ? checks : [];
  if (!list.length) return { green: false, reason: 'ingen paakraevede checks fundet' };
  const notGreen = list.filter((c) => !['pass', 'skipping'].includes(String(c?.bucket ?? '')));
  if (notGreen.length) {
    const pending = notGreen.some((c) => c?.bucket === 'pending');
    return { green: false, reason: `${pending ? 'afventer' : 'roed'}: ${notGreen.map((c) => c?.name ?? '?').slice(0, 3).join(', ')}` };
  }
  if (!list.some((c) => c?.bucket === 'pass')) return { green: false, reason: 'kun skippede paakraevede checks' };
  return { green: true, reason: 'groen' };
}

// #9055: kun raekken scripts/lib/pr-checks.mjs har efterproevet (mains workflow_run-koersel, jobnavn
// bundet til PR + HEAD) taeller. Et raat `review-gate` fra en PR-styret workflow har aldrig dette event.
const isTrustedReviewGate = (c) => c?.name === 'review-gate' && c?.event === TRUSTED_GATE_EVENT;

function startedAtMs(c) {
  const t = Date.parse(String(c?.startedAt ?? ''));
  // Spejler league-check.ps1: uden (gyldigt) starttidspunkt sorteres koerslen som nyest.
  return Number.isFinite(t) && new Date(t).getUTCFullYear() > 1 ? t : Number.MAX_SAFE_INTEGER;
}

/** Review-gate (#6654, #9055): den efterproevede status paa HEAD skal vaere pass. */
export function reviewGateStatus(allChecks) {
  const runs = (Array.isArray(allChecks) ? allChecks : []).filter(isTrustedReviewGate);
  if (!runs.length) return { green: false, reason: 'intet betroet review-gate paa HEAD' };
  const latest = [...runs].sort((a, b) => startedAtMs(b) - startedAtMs(a))[0];
  if (latest.bucket === 'pass') return { green: true, reason: 'groen' };
  if (latest.bucket === 'pending') return { green: false, reason: 'review-gate afventer' };
  return { green: false, reason: latest.reason || 'review-gate roed' };
}

/** Ejerens merge-markoer, skrevet fra ejerens konto, paa praecis det nuvaerende hoved. */
export function ownerMarkerOnHead(comments, { headSha, ownerLogin }) {
  const head = String(headSha ?? '').toLowerCase();
  const owner = String(ownerLogin ?? '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head) || !owner) return false;
  return ownerMarkers(comments, owner).some((m) => head.startsWith(m.sha));
}

/**
 * Togets ejer-go-dom (#9289 pkt. 11), samme som koeens `checkPr`:
 * spillervendt PR -> evaluateOwnerGo (go baeres kun over ikke-spillervendte eller
 * review-daekkede UI-deltaer); ejer-go af andre grunde (migration, ops) -> markoer
 * paa praecis HEAD, saa et go paa A aldrig daekker en DROP TABLE paa B.
 */
export function ownerGoApproved(pr, { ownerLogin, ownerGo }) {
  const opts = { headSha: pr?.headRefOid, ownerLogin };
  if (!ownerGo) return hasOwnerMergeApproval(pr?.comments, opts);
  if (ownerGo.code === 'not-player-facing' || ownerGo.code === 'not-owner-go') return ownerMarkerOnHead(pr?.comments, opts);
  return Boolean(ownerGo.valid) && ownerGo.code !== 'moved';
}

// Samme dom som merge-koeen (owner-go-check.mjs, #9289 pkt. 11): toget og koeen er enige.
// Uden `playerFacingChanged` kan et flyttet hoved ikke afgoeres: kun markoer paa HEAD gaelder.
export function hasOwnerMergeApproval(comments, { headSha, ownerLogin, playerFacingChanged = () => null }) {
  const head = String(headSha ?? '').toLowerCase();
  const owner = String(ownerLogin ?? '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head) || !owner) return false;
  return evaluateOwnerGo({
    headSha: head,
    markers: ownerMarkers(comments, owner),
    reviews: reviewMarkers(comments, owner),
    playerFacingChanged,
  }).valid;
}

function labelNames(labels) {
  return (labels ?? []).map((l) => String(typeof l === 'string' ? l : l?.name ?? '').toLowerCase()).filter(Boolean);
}

/**
 * Vurderer een PR. `ready` = alt groent;
 * `eligible` = ready og maa koere i toget uden ejeren (eller med ejerens markoer).
 */
/** Afslag der ikke kraever check- eller klassifikationskald. null = gaa videre. */
export function precheck(pr, { baseBranch = 'main' } = {}) {
  if (pr?.isDraft) return 'draft';
  if (String(pr?.baseRefName ?? '') !== baseBranch) return `base er ikke ${baseBranch}`;
  const held = labelNames(pr?.labels).find((l) => HOLD_LABELS.includes(l));
  if (held) return `label ${held}`;
  if (pr?.mergeable !== 'MERGEABLE') return `mergeable=${pr?.mergeable ?? 'UNKNOWN'}`;
  return null;
}

/**
 * Udloeser PR'en et deploy (samme regel som merge-queue.ps1: backend, Railway eller
 * Vercel), eller skal den koere alene (migration/motor)? Ukendt filliste = ja (fail-safe).
 */
export function deployImpact(files, affected) {
  const paths = Array.isArray(files) ? files.map((f) => (typeof f === 'string' ? f : f?.path)) : null;
  if (!paths?.length || paths.some((p) => typeof p !== 'string')) return { deploys: true, solo: true, needRailway: true, touchesVercel: true };
  const { touchesBackend, touchesRailway } = classifyPrFiles(paths);
  const solo = mustRunAlone(paths);
  const needRailway = paths.some((path) => path.startsWith('backend/')) || needsRailwayVerification(paths, { affected });
  const needVercel = touchesVercel(paths);
  return { deploys: Boolean(touchesBackend || touchesRailway || needVercel || solo), solo, needRailway, touchesVercel: needVercel };
}

export function evaluatePr(pr, { requiredChecks, allChecks, classification, ownerLogin, baseBranch = 'main', deploy = null, ownerGo = null }) {
  const out = {
    number: Number(pr?.number),
    title: String(pr?.title ?? ''),
    headSha: String(pr?.headRefOid ?? ''),
    ready: false,
    eligible: false,
    deploys: deploy ? Boolean(deploy.deploys) : true,
    solo: deploy ? Boolean(deploy.solo) : true,
    needRailway: deploy?.needRailway !== false,
    touchesVercel: deploy?.touchesVercel !== false,
    // Ejer 19/12: PR'er med label 'prio' (byggesten, der goer andet arbejde hurtigere) koerer foerst.
    prio: labelNames(pr?.labels).includes('prio'),
    category: classification?.category ?? null,
    classification: classification ? formatClassification(classification) : null,
    reason: '',
    // Merge-vagten (#8331): seneste ejer-markoer uanset hoved.
    ownerMarkerSha: latestOwnerMarkerSha(pr?.comments, ownerLogin),
    branch: String(pr?.headRefName ?? ''),
    hold: holdOf(pr, ownerLogin),
  };
  const no = (reason) => ({ ...out, reason });
  const pre = precheck(pr, { baseBranch });
  if (pre) return no(pre);
  const req = requiredChecksStatus(requiredChecks);
  if (!req.green) return no(`checks: ${req.reason}`);
  const gate = reviewGateStatus(allChecks);
  if (!gate.green) return no(gate.reason);
  const ready = { ...out, ready: true };
  if (!classification) return { ...ready, reason: 'kunne ikke klassificeres (ejer-go)' };
  if (classification.category !== CATEGORY.OWNER) return { ...ready, eligible: true, reason: `staaende kategori ${classification.category}` };
  if (ownerGoApproved(pr, { ownerLogin, ownerGo })) {
    return { ...ready, eligible: true, reason: 'ejer-go med gyldig ejer-merge-markoer for nuvaerende hoved' };
  }
  return { ...ready, reason: 'klar, men kraever ejer-go' };
}

// ── Dependabot minor/patch via toget (#9373, ejer 14/12, #9289 pkt. 1) ────
//
// Ventejobbet dependabot-auto-merge.yml er fjernet: det holdt en runner i op til 30 min
// med `gh pr checks --watch`. Toget merger nu selv Dependabot-PR'er med KUN minor/patch,
// efter rule 35 (c): paakraevede checks groenne, review-gate groen (Dependabot er undtaget
// fra Codex-kravet, men gaten skal staa groen paa HEAD) og et deterministisk diff-tjek.
// Samme merge-sti som alle andre: kategori (c) -> merge-queue.ps1 med -ExpectHead.
// Dommen erstatter klassifikatorens for Dependabot-forfattere: gruppe-PR'er ("bump the
// x group with N updates") har ingen version i titlen og ville ellers altid blive ejer-go.
// Fail-closed: enhver tvivl (manglende metadata, for stor diff, fremmed fil) = ejer-go.

export const DEPENDABOT_LOGINS = Object.freeze(['dependabot[bot]', 'app/dependabot', 'dependabot']);
const DEPENDABOT_COMMIT_AUTHOR = 'dependabot[bot]';
const ALLOWED_UPDATE_TYPES = Object.freeze(['version-update:semver-minor', 'version-update:semver-patch']);

export function isDependabotAuthor(author) {
  const login = String(typeof author === 'string' ? author : author?.login ?? '').toLowerCase();
  return DEPENDABOT_LOGINS.includes(login);
}

export { versionBumpKind };

const TEXT_VERSION = '`?v?(\\d+(?:\\.\\d+){0,2}(?:-[0-9A-Za-z.-]*[0-9A-Za-z])?)`?';
const FROM_TO_RE = new RegExp(`\\bfrom\\s+${TEXT_VERSION}\\s+to\\s+${TEXT_VERSION}`, 'gi');
const TABLE_ROW_RE = /^\|[^|\n]*\|\s*`([^`\n]+)`\s*\|\s*`([^`\n]+)`\s*\|\s*$/gm;

/**
 * Dependabots egne linjer i body: tabelraekker og "Bumps ..."/"Updates ..."-linjer uden for
 * <details>-blokkene. Release notes og changelogs inde i blokkene naevner andre pakkers
 * versioner (fx "Bump foo from 7.x to 8.x" i en afhaengigheds historik) og taeller ikke.
 */
function dependabotOwnLines(body) {
  let text = String(body ?? '');
  for (let prev = null; prev !== text;) {
    prev = text;
    text = text.replace(/<details>(?:(?!<details>)[\s\S])*?<\/details>/gi, '');
  }
  return text.split(/\r?\n/).filter((l) => /^\s*(\||bumps\b|updates\b)/i.test(l)).join('\n');
}

/** Naevner titel/body en major-opdatering? ("semver-major", "from 1.x to 2.x" eller tabelraekke). */
export function textMentionsMajor(title, body) {
  if (/semver-major/i.test(`${title ?? ''}\n${body ?? ''}`)) return true;
  const text = `${title ?? ''}\n${dependabotOwnLines(body)}`;
  for (const m of text.matchAll(FROM_TO_RE)) if (versionBumpKind(m[1], m[2]) === 'major') return true;
  for (const m of text.matchAll(TABLE_ROW_RE)) if (versionBumpKind(m[1], m[2]) === 'major') return true;
  return false;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * update-type for een `dependency-name`-post. Sikkerheds-/indirekte opdateringer har ingen
 * update-type; som dependabot/fetch-metadata udledes den da af beskedens egen
 * "[navn](...) from A to B"- eller "`navn` from A to B"-linje. null = ukendt.
 */
function updateTypeOf(entry, message) {
  const explicit = /^\s*update-type:\s*(\S+)\s*$/m.exec(entry)?.[1];
  if (explicit) return explicit.toLowerCase();
  // YAML citerer navne der starter med @ ("@scope/pkg"); beskedens linje bruger det rene navn.
  const name = entry.split('\n')[0].trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!name) return null;
  const re = new RegExp(`(?:\\[${escapeRe(name)}\\]\\([^)\\s]*\\)|\`${escapeRe(name)}\`)\\s+from\\s+${TEXT_VERSION}\\s+to\\s+${TEXT_VERSION}`, 'i');
  const m = re.exec(message);
  const kind = m ? versionBumpKind(m[1], m[2]) : null;
  return kind && kind !== 'same' ? `version-update:semver-${kind}` : null;
}

/**
 * Dependabots egne metadata (commit-beskedens `updated-dependencies:`-blok, samme kilde som
 * dependabot/fetch-metadata). Hvert ikke-merge-commit skal vaere skrevet af Dependabot og baere
 * blokken; merge-commits (update-branch fra main) skal vaere lavet af GitHub
 * selv, og deres indhold daekkes af diff-tjekket. Alle commits skal vaere signerede. Kun semver-minor/patch godtages.
 */
export function dependabotCommitFacts(commits) {
  const list = Array.isArray(commits) ? commits.flat() : [];
  if (!list.length) return { ok: false, reason: 'ingen commits' };
  const types = [];
  for (const c of list) {
    const sha = String(c?.sha ?? '?').slice(0, 7);
    if (c?.commit?.verification?.verified !== true) return { ok: false, reason: `commit ${sha} er ikke signeret` };
    // Signaturen hoerer til committeren: baade Dependabots commits og update-branch er GitHubs egne.
    if (String(c?.committer?.login ?? '').toLowerCase() !== 'web-flow') return { ok: false, reason: `commit ${sha} er ikke lavet af GitHub` };
    if (Array.isArray(c?.parents) && c.parents.length > 1) continue;
    const login = String(c?.author?.login ?? '').toLowerCase();
    if (login !== DEPENDABOT_COMMIT_AUTHOR) return { ok: false, reason: `commit ${sha} er ikke fra Dependabot (${login || 'ukendt forfatter'})` };
    const message = String(c?.commit?.message ?? '');
    const start = message.search(/^updated-dependencies:\s*$/m);
    if (start < 0) return { ok: false, reason: `commit ${sha} mangler Dependabot-metadata` };
    const block = message.slice(start).split(/^\.\.\.\s*$/m)[0];
    const entries = block.split(/^-\s+dependency-name:/m).slice(1);
    if (!entries.length) return { ok: false, reason: `commit ${sha} mangler dependency-name` };
    for (const entry of entries) {
      const type = updateTypeOf(entry, message);
      if (!type) return { ok: false, reason: `commit ${sha}: update-type ukendt for ${entry.split('\n')[0].trim() || '?'}` };
      types.push(type);
    }
  }
  if (!types.length) return { ok: false, reason: 'ingen Dependabot-commits' };
  const bad = types.find((t) => !ALLOWED_UPDATE_TYPES.includes(t));
  if (bad) return { ok: false, reason: `metadata: ${bad}` };
  const kinds = [...new Set(types.map((t) => t.replace('version-update:semver-', '')))].sort();
  return { ok: true, kinds, reason: `metadata ${kinds.join('+')}` };
}

const PACKAGE_JSON_RE = /(^|\/)package\.json$/;
const PACKAGE_LOCK_RE = /(^|\/)package-lock\.json$/;
const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
function changedLines(patch) {
  const removed = [];
  const added = [];
  for (const line of String(patch).split('\n')) {
    if (line.startsWith('---') || line.startsWith('+++')) return null;
    if (line.startsWith('-')) removed.push(line.slice(1).replace(/\r$/, ''));
    else if (line.startsWith('+')) added.push(line.slice(1).replace(/\r$/, ''));
  }
  return removed.length && removed.length === added.length ? { removed, added } : null;
}

/** Workflow: kun `uses:`-linjer, hver bevist mod actionens tag (dependabot-evidence.mjs). */
function workflowVerdict(patch, tagShas) {
  const lines = changedLines(patch);
  if (!lines) return 'ikke kun parvise linjeaendringer';
  for (let i = 0; i < lines.removed.length; i++) {
    const problem = usesProblem(lines.removed[i], lines.added[i], tagShas);
    if (problem) return problem;
  }
  return null;
}

/**
 * Deterministisk diff-tjek paa PR'ens REST-filliste (med `patch`): kun
 * package.json og package-lock.json (hele filen sammenlignet foer/efter) og
 * `uses:`-versionslinjer i .github/workflows (SHA slaaet op mod tagget). Ingen nye, slettede eller omdoebte filer, og
 * ingen andre filer. Manglende diff eller manglende bevis giver ejer-go.
 * @param {{ files?: Map<string, {before: string, after: string}>, tagShas?: Map<string, string> }} [evidence]
 */
export function dependabotDiffVerdict(restFiles, evidence = {}) {
  const files = Array.isArray(restFiles) ? restFiles.flat() : [];
  if (!files.length) return { ok: false, reason: 'ingen filer' };
  for (const f of files) {
    const path = String(f?.filename ?? '');
    if (f?.status !== 'modified' || (f?.previous_filename && f.previous_filename !== path)) {
      return { ok: false, reason: `${path || '?'}: status ${f?.status ?? 'ukendt'}` };
    }
    const problemOf = PACKAGE_LOCK_RE.test(path) ? lockfileProblem : PACKAGE_JSON_RE.test(path) ? manifestProblem : null;
    if (problemOf) {
      const pair = evidence.files?.get(path);
      const problem = problemOf(pair?.before, pair?.after);
      if (problem) return { ok: false, reason: `${path}: ${problem}` };
      continue;
    }
    if (!WORKFLOW_FILE_RE.test(path)) return { ok: false, reason: `fremmed fil: ${path}` };
    if (typeof f.patch !== 'string' || !f.patch) return { ok: false, reason: `${path}: diff mangler (for stor)` };
    const problem = workflowVerdict(f.patch, evidence.tagShas);
    if (problem) return { ok: false, reason: `${path}: ${problem}` };
  }
  return { ok: true, reason: `diff-tjek ok (${files.length} filer)` };
}

// Klassifikatorens eneste blinde vinkel for Dependabot: gruppe-titler uden version og
// workflow-filer giver "ukendt bump eller filer ud over package*.json". Kun DEN aarsag
// erstattes af togets dom.
const DEPENDABOT_BLIND_SPOT = 'Dependabot: ukendt bump';

/** Er klassifikatorens ejer-go KUN dens Dependabot-blinde vinkel? Ellers staar ejer-go. */
export function dependabotBlindSpotOnly(shared) {
  return !shared || shared.category !== CATEGORY.OWNER || String(shared.reason ?? '').startsWith(DEPENDABOT_BLIND_SPOT);
}

/**
 * Koeen skriver selv den blinde vinkel som klaebende markoer. Uden de markoerer ser
 * klassifikatoren PR'en igen, saa en roed linje (release/ops-fil, risk:high ...) altid bliver
 * tjekket. Kun koeens egne (ejerens login) fjernes: repoet er offentligt, og alle kan kommentere.
 */
export function withoutBlindSpotMarkers(comments, ownerLogin) {
  return (comments ?? []).filter((c) => {
    const body = String(c?.body ?? '');
    const own = Boolean(ownerLogin) && String(c?.author?.login ?? '').toLowerCase() === String(ownerLogin).toLowerCase();
    return !(own && body.includes(OWNER_GO_MARKER) && body.includes(`[${DEPENDABOT_BLIND_SPOT}`));
  });
}

/**
 * Togets dom over en Dependabot-PR som klassifikation: kategori (c) kun naar klassifikatoren
 * (`shared`, alle ejerens roede linjer: release/ops-filer, risk:high, klaebende ejer-go ...)
 * ikke har andet imod den end sin blinde vinkel, titel/body ikke naevner major, metadata er
 * minor/patch og diff-tjekket er rent. Ellers ejer-go med aarsag.
 * null = ikke en Dependabot-PR (klassifikatoren bruges uaendret).
 */
export function dependabotClassification(pr, { restFiles, commits, evidence, shared = null }) {
  if (!isDependabotAuthor(pr?.author)) return null;
  if (!dependabotBlindSpotOnly(shared)) return shared;
  const done = (category, reason) => ({ category, label: CATEGORY_LABEL[category], reason, ownerGo: category === CATEGORY.OWNER });
  if (textMentionsMajor(pr?.title, pr?.body)) return done(CATEGORY.OWNER, 'Dependabot major (titel/body)');
  const meta = dependabotCommitFacts(commits);
  if (!meta.ok) return done(CATEGORY.OWNER, `Dependabot: ${meta.reason}`);
  const diff = dependabotDiffVerdict(restFiles, evidence);
  if (!diff.ok) return done(CATEGORY.OWNER, `Dependabot: ${diff.reason}`);
  return done(CATEGORY.C_SAFE, `Dependabot ${meta.kinds.join('+')}: ${meta.reason}, ${diff.reason}`);
}

/**
 * A deploy train keeps every prefix verifiable if a later PR is skipped.
 * Railway-only and Vercel-only PRs therefore form separate chains, each
 * optionally ending with PRs that cover both targets. Keep the oldest deploy
 * eligible for this train, then use spare places for compatible PRs.
 */
function selectCompatibleDeploys(deploys, limit) {
  const first = deploys[0];
  if (!first) return [];
  if (first.solo !== false) return [first];

  const candidates = deploys.filter((entry) => entry.solo === false);
  const railway = (entry) => entry.needRailway !== false;
  const vercel = (entry) => entry.touchesVercel !== false;
  const plans = [
    candidates.filter((entry) => !vercel(entry) || railway(entry)),
    candidates.filter((entry) => !railway(entry) || vercel(entry)),
  ].map((plan) => plan.slice(0, limit)).filter((plan) => plan.includes(first));
  plans.sort((a, b) => {
    if (a.length !== b.length) return b.length - a.length;
    const firstDifference = a.findIndex((entry, index) => entry !== b[index]);
    return firstDifference === -1 ? 0 : a[firstDifference].number - b[firstDifference].number;
  });
  const targetCount = (entry) => Number(railway(entry)) + Number(vercel(entry));
  return (plans[0] ?? []).sort((a, b) => targetCount(a) - targetCount(b) || a.number - b.number);
}

export function selectTrain(evaluations, { maxBatch = TRAIN_MAX_BATCH, maxDeploy = TRAIN_MAX_DEPLOY } = {}) {
  const eligible = (evaluations ?? []).filter((e) => e?.eligible)
    .sort((a, b) => Number(Boolean(b.prio)) - Number(Boolean(a.prio)) || a.number - b.number);
  const deploys = selectCompatibleDeploys(
    eligible.filter((e) => e.deploys !== false),
    Math.max(0, Math.min(maxDeploy, maxBatch)),
  );
  const quiet = eligible.filter((e) => e.deploys === false);
  const room = Math.max(0, maxBatch - deploys.length);
  return [...quiet.slice(0, room), ...deploys].map((entry) => entry.number);
}

/** Gaa intet, hvis en koe allerede koerer (levende tog-markoer). */
export function decideAction({ activeMarker, train }) {
  if (activeMarker) return { run: false, reason: `merge-koe koerer allerede (pid ${activeMarker.pid}, startet ${activeMarker.startedAt})` };
  if (!train.length) return { run: false, reason: 'ingen klare PR\'er i staaende kategori' };
  return { run: true, reason: `${train.length} PR'er klar: ${train.map((n) => `#${n}`).join(', ')}` };
}

// IO og vedvarende sikkerhedslaas.

export function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

function runGhRaw(args) {
  const res = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  if (res.error) throw res.error;
  return { status: res.status, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
}

function ghJson(args, { allowExit = [0] } = {}) {
  const res = runGhRaw(args);
  if (!allowExit.includes(res.status)) throw new Error(`gh ${args.slice(0, 2).join(' ')} exit ${res.status}: ${res.stderr.trim().slice(0, 200)}`);
  return JSON.parse(res.stdout || 'null');
}

function ghText(args) {
  const res = runGhRaw(args);
  if (res.status !== 0) {
    const err = new Error(res.stderr.trim().slice(0, 300));
    err.stderr = res.stderr;
    throw err;
  }
  return res.stdout;
}

const PR_FIELDS = 'number,title,body,labels,author,comments,isDraft,mergeable,baseRefName,headRefName,headRefOid,baseRefOid,changedFiles,isCrossRepository';

const waitForMergeability = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function refreshUnknownMergeability(pr, { repo, gh, log, pause }) {
  // REST starts GitHub's background mergeability calculation. Null stays unknown.
  for (let attempt = 0; attempt <= 3; attempt++) {
    let fresh;
    try {
      fresh = gh.json(['api', 'repos/' + repo + '/pulls/' + pr.number]);
    } catch {
      // A transient read failure consumes the same bounded retry budget as null.
    }
    if (fresh?.state === 'open' && fresh.head?.sha === pr.headRefOid && fresh.base?.ref === pr.baseRefName) {
      if (fresh.draft) return { ...pr, isDraft: true };
      if (typeof fresh.mergeable === 'boolean') {
        return { ...pr, mergeable: fresh.mergeable ? 'MERGEABLE' : 'CONFLICTING', baseRefOid: fresh.base.sha ?? pr.baseRefOid };
      }
    }
    if (attempt < 3) pause(15_000);
  }
  log('  #' + pr.number + ': mergeable=UNKNOWN efter fire REST-opslag.');
  return pr;
}

/**
 * Den fulde filliste til klassifikationen (REST, pagineret): GraphQL-listen i
 * `gh pr list` kan vaere afkortet, og en omdoebning skal ogsaa vurderes paa sin
 * kildesti (kode flyttet ind under docs/ maa ikke blive "docs"). Kildestien
 * taeller som slettet, saa en omdoebt migration altid er ejer-go.
 * null = listen er ufuldstaendig (klassifikationen bliver da ejer-go).
 */
export function completeFileList(restFiles, changedFiles) {
  const list = Array.isArray(restFiles) ? restFiles.flat() : [];
  if (!list.length || !Number.isSafeInteger(changedFiles) || list.length !== changedFiles) return null;
  const files = [];
  for (const f of list) {
    if (!f?.filename) return null;
    files.push({ path: f.filename, additions: Number(f.additions) || 0, deletions: Number(f.deletions) || 0 });
    if (f.previous_filename && f.previous_filename !== f.filename) {
      files.push({ path: f.previous_filename, additions: 0, deletions: Math.max(1, Number(f.deletions) || 0) });
    }
  }
  return files;
}

/**
 * Henter beviserne til dependabotDiffVerdict: hver package.json/lockfil ved PR'ens merge-base og HEAD, og
 * commit-SHA'en bag hvert action-tag i de tilfoejede uses-linjer. Et fejlet opslag kastes
 * videre, saa PR'en bliver ejer-go.
 */
export function fetchDependabotEvidence(pr, { repo, gh, restFiles }) {
  const files = (Array.isArray(restFiles) ? restFiles.flat() : []).filter((f) => f?.status === 'modified');
  const pairs = new Map();
  const tagShas = new Map();
  const json = files.filter((f) => PACKAGE_LOCK_RE.test(f.filename) || PACKAGE_JSON_RE.test(f.filename));
  if (json.length) {
    const base = String(gh.text(['api', `repos/${repo}/compare/${pr.baseRefOid}...${pr.headRefOid}`, '--jq', '.merge_base_commit.sha'])).trim();
    if (!/^[0-9a-f]{40}$/.test(base)) throw new Error('merge-base kunne ikke slaas op');
    const read = (path, ref) => gh.text(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/${path}?ref=${ref}`]);
    for (const { filename } of json) pairs.set(filename, { before: read(filename, base), after: read(filename, pr.headRefOid) });
  }
  for (const f of files) {
    if (!WORKFLOW_FILE_RE.test(f.filename)) continue;
    for (const line of changedLines(f.patch ?? '')?.added ?? []) {
      const key = actionTagKey(line);
      if (!key || tagShas.has(key)) continue;
      const at = key.lastIndexOf('@');
      tagShas.set(key, String(gh.text(['api', `repos/${key.slice(0, at)}/commits/${encodeURIComponent(key.slice(at + 1))}`, '--jq', '.sha'])).trim());
    }
  }
  // Fillisten er hentet pr. PR-nummer, beviserne pr. SHA: hovedet maa ikke have flyttet sig.
  const head = String(gh.text(['api', `repos/${repo}/pulls/${pr.number}`, '--jq', '.head.sha'])).trim();
  if (head !== pr.headRefOid) throw new Error('hovedet har flyttet sig');
  return { files: pairs, tagShas };
}

/**
 * Repoet er offentligt, og klassifikatoren stoler paa titel, body og forfatternavn. En PR
 * fra en fork er derfor altid ejer-go; mangler oplysningen, gaelder det samme (fail-closed).
 */
export function requireOwnerForForks(pr, classification) {
  if (pr?.isCrossRepository === false) return classification;
  return { category: CATEGORY.OWNER, label: 'kraever ejer-go', reason: 'PR fra en fork (eller ukendt oprindelse)', ownerGo: true };
}

/** Vurderer een PR (checks, review-gate, fuld filliste, klassifikation). */
export function evaluateOne(pr, { repo, ownerLogin, gh, log = () => {}, pause = waitForMergeability, affected }) {
  // Billige afslag foerst: ingen check- eller klassifikationskald for drafts/konflikter.
  if (precheck(pr) === 'mergeable=UNKNOWN') pr = refreshUnknownMergeability(pr, { repo, gh, log, pause });
  if (precheck(pr)) return evaluatePr(pr, { ownerLogin });
  const { required: requiredChecks, all: allChecks } = readLatestPrChecks({
    repo, number: pr.number, headSha: pr.headRefOid, json: gh.json,
  });
  // Klassifikationen kraever kun groenne paakraevede checks (review-gate er ikke paakraevet):
  // en PR med roed/manglende review-gate skal ogsaa kendes som staaende kategori (#7654).
  const facts = requiredChecksStatus(requiredChecks).green
    ? classifyForTrain(pr, { repo, gh, log, affected, ownerLogin })
    : { classification: null, deploy: null, ownerGo: null };
  return evaluatePr(pr, { requiredChecks, allChecks, ...facts, ownerLogin });
}

/**
 * Fuld filliste, deploy-virkning og kategori for een PR. Dependabot-forfattere faar togets
 * egen dom (dependabotClassification, #9373); alle andre klassificeres uaendret.
 * Fejl eller ufuldstaendig filliste = classification null (ejer-go).
 */
export function classifyForTrain(pr, { repo, gh = DEFAULT_GH, log = () => {}, affected, ownerLogin = String(repo).split('/')[0] }) {
  let classification = null;
  let deploy = null;
  let ownerGo = null;
  try {
    const rest = gh.json(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr.number}/files?per_page=100`]);
    const files = completeFileList(rest, pr.changedFiles);
    if (!files) {
      log(`  #${pr.number}: fillisten er ufuldstaendig; behandles som ejer-go.`);
    } else {
      deploy = deployImpact(files, affected);
      const full = { ...pr, files };
      Object.assign(full, fetchMigrationFacts(full, repo, { runGh: gh.text }));
      const dependabot = isDependabotAuthor(pr.author);
      const shared = requireOwnerForForks(pr, classifyPr(dependabot ? { ...full, comments: withoutBlindSpotMarkers(pr.comments, ownerLogin) } : full));
      if (!dependabot || !dependabotBlindSpotOnly(shared)) {
        classification = shared;
      } else {
        // Saettes foerst, naar alle beviser er hentet: et fejlet opslag skal give ejer-go,
        // ikke klassifikatorens dom, som kun ser titel og filnavne.
        const commits = gh.json(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr.number}/commits?per_page=100`]);
        const evidence = fetchDependabotEvidence(pr, { repo, gh, restFiles: rest });
        classification = dependabotClassification(pr, { restFiles: rest, commits, evidence, shared });
      }
      if (classification.category === CATEGORY.OWNER) {
        const prFiles = files.map((f) => ({ path: f?.filename ?? f?.path }));
        ownerGo = checkPr({ pr: { ...pr, files: prFiles }, repo, classification, gh: (args) => gh.text(args) });
      }
    }
  } catch (err) {
    log(`  #${pr.number}: klassifikation fejlede (${err?.message ?? err}); behandles som ejer-go.`);
  }
  return { classification, deploy, ownerGo };
}

const DEFAULT_GH = { json: ghJson, text: ghText };

export function collectEvaluations({ repo, ownerLogin, gh = DEFAULT_GH, log = () => {}, pause = waitForMergeability, affected }) {
  const prs = gh.json(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', PR_FIELDS]) ?? [];
  const evaluations = [];
  for (const pr of prs) {
    try {
      evaluations.push(evaluateOne(pr, { repo, ownerLogin, gh, log, pause, affected }));
    } catch (err) {
      log(`  #${pr.number}: kunne ikke vurderes (${err?.message ?? err}); springes over.`);
    }
  }
  return evaluations;
}

/** Frisk vurdering af een PR lige foer koeen startes for den. */
export function reevaluatePr(number, { repo, ownerLogin, gh = DEFAULT_GH, log = () => {}, pause = waitForMergeability, affected }) {
  const pr = gh.json(['pr', 'view', String(number), '--repo', repo, '--json', PR_FIELDS]);
  return evaluateOne(pr, { repo, ownerLogin, gh, log, pause, affected });
}

// ── Gen-bestilling af Codex-review (#7654) ─────────────────────────────────

export const CODEX_REQUEST_COMMENT = '@codex review';
// Toget binder sin bestilling til hoved-SHA'en med en skjult markoer (Codex P2 paa PR'en): committer-datoen er
// forfatter-styret og kan ligge foer en bestilling paa det forrige hoved eller i fremtiden.
export const CODEX_REQUEST_MARKER_RE = /<!--\s*merge-autotrain:\s*codex-review-request\s+sha=([0-9a-f]{7,40})\s*-->/i;
export const codexRequestBody = (headSha) => `${CODEX_REQUEST_COMMENT}\n\n<!-- merge-autotrain: codex-review-request sha=${String(headSha).toLowerCase()} -->`;
// Hoejst een gen-bestilling i timen, naar Codex svarede med en fejl.
export const CODEX_RETRY_MS = 60 * 60_000;
// Kun en kommentar der STARTER med bestillingen taeller: review-gatens egne kommentarer
// naevner `@codex review` midt i en forklaring og er ikke en bestilling.
const CODEX_REQUEST_RE = /^\s*@codex\s+review\b/i;
const CODEX_ERROR_RE = /something went wrong/i;
const STANDING_CATEGORIES = new Set([CATEGORY.A_BRAND_FIX, CATEGORY.B_ENGINE_V4, CATEGORY.C_SAFE, CATEGORY.D_ADDITIVE_MIGRATION]);
// Afslag fra precheck() der ikke giver mening at bruge en review paa (UNKNOWN maa gerne, det er kortvarigt).
const NO_REVIEW_REASON_RE = /^(draft|base er ikke|label |mergeable=(CONFLICTING|DIRTY))/i;

const botLogin = (l) => String(l ?? '').replace(/^app\//i, '').replace(/\[bot\]$/i, '').toLowerCase();
const timeMs = (iso) => Date.parse(String(iso ?? ''));

/**
 * Hvilke vurderede PR'er kan komme i betragtning? Ikke klar (klar = gaten er groen, dvs.
 * Codex har reviewet hovedet), ikke draft/hold/konflikt, og enten ejer-markoer eller staaende
 * kategori. Ejer-go uden markoer er ejerens og faar ingen automatik.
 */
export function codexReviewCandidates(evaluations) {
  return (evaluations ?? []).filter((e) => e
    && Number.isSafeInteger(e.number)
    && !e.ready
    && !NO_REVIEW_REASON_RE.test(String(e.reason ?? ''))
    && (e.ownerMarkerSha || STANDING_CATEGORIES.has(e.category)));
}

/**
 * Skal der bestilles en Codex-review af hovedet nu? Ren funktion.
 * Input er rene REST-former: comments {author, body, createdAt}, reviews {author, body, commit, submittedAt}.
 * Samme Codex-regler som review-gaten (evaluateCodex): kun bevis paa PR'ens aktuelle HEAD taeller.
 * @returns {{request: boolean, reason: string}}
 */
export function decideCodexRerequest({ comments = [], reviews = [], headSha, headCommittedAt, isDraft = false, author = '', ownerLogin = '', now = new Date() }) {
  if (isDraft) return { request: false, reason: 'draft' };
  if (EXEMPT_AUTHORS.includes(botLogin(author))) return { request: false, reason: 'undtaget fra Codex-krav' };
  const codex = evaluateCodex({ comments, reviews, headSha });
  if (codex.state === 'completed') return { request: false, reason: 'Codex har reviewet hovedet' };
  // Et 'koerer'-resume paa hovedet maa ikke skjule en fejlbesked nyere end bestillingen (Codex P2): Codex opdaterer ikke altid resumeet.
  const pending = codex.state === 'pending';
  const headAt = timeMs(headCommittedAt);
  const head = String(headSha ?? '').toLowerCase();
  const owner = botLogin(ownerLogin);
  const isCodex = (x) => botLogin(x?.author) === CODEX_LOGIN;
  // En bestilling daekker hovedet, naar den er togets egen (ejerens konto + markoer) og bundet til SHA'en,
  // ellers (manuel bestilling) naar den er skrevet efter hovedets commit.
  const requestAts = comments
    .filter((c) => !isCodex(c) && CODEX_REQUEST_RE.test(String(c?.body ?? '')))
    .map((c) => {
      const at = timeMs(c.createdAt);
      const bound = owner && botLogin(c.author) === owner ? CODEX_REQUEST_MARKER_RE.exec(String(c.body ?? ''))?.[1]?.toLowerCase() : null;
      const covers = bound ? head.startsWith(bound) : Number.isFinite(headAt) && Number.isFinite(at) && at > headAt;
      return covers && Number.isFinite(at) ? at : null;
    })
    .filter((t) => t !== null);
  if (!requestAts.length) {
    if (pending) return { request: false, reason: 'Codex-review koerer' };
    // Uden kendt hovedtidspunkt kan en manuel bestilling ikke vurderes: hellere ingen kommentar end en dobbelt.
    if (!Number.isFinite(headAt)) return { request: false, reason: 'hovedets tidspunkt ukendt' };
    return { request: true, reason: 'ingen bestilling paa hovedet' };
  }
  const lastRequest = Math.max(...requestAts);
  const errorAts = [...comments.map((c) => ({ x: c, at: timeMs(c?.createdAt) })), ...reviews.map((r) => ({ x: r, at: timeMs(r?.submittedAt) }))]
    .filter(({ x, at }) => isCodex(x) && CODEX_ERROR_RE.test(String(x?.body ?? '')) && Number.isFinite(at))
    .map(({ at }) => at);
  const errored = codex.state === 'failed' || errorAts.some((t) => t > lastRequest);
  if (pending && !errored) return { request: false, reason: 'Codex-review koerer' };
  if (!errored) return { request: false, reason: 'allerede bestilt efter hovedets commit' };
  if (now.getTime() - lastRequest < CODEX_RETRY_MS) return { request: false, reason: 'Codex fejlede, men der er bestilt inden for den seneste time' };
  return { request: true, reason: 'Codex fejlede paa hovedet; ny bestilling (hoejst en i timen)' };
}

/** Rene REST-fakta til decideCodexRerequest. Kaster ved gh-fejl. */
export function fetchCodexFacts(number, { repo, gh = DEFAULT_GH }) {
  const flat = (pages) => (Array.isArray(pages) ? pages.flat() : []);
  const meta = gh.json(['api', `repos/${repo}/pulls/${number}`]);
  const headSha = String(meta?.head?.sha ?? '');
  if (!/^[0-9a-f]{40}$/i.test(headSha)) throw new Error('hoved-SHA ukendt');
  const comments = flat(gh.json(['api', '--paginate', '--slurp', `repos/${repo}/issues/${number}/comments?per_page=100`]))
    .map((c) => ({ author: c?.user?.login ?? '', body: c?.body ?? '', createdAt: c?.created_at ?? '' }));
  const reviews = flat(gh.json(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${number}/reviews?per_page=100`]))
    .map((r) => ({ author: r?.user?.login ?? '', body: r?.body ?? '', commit: r?.commit_id ?? null, submittedAt: r?.submitted_at ?? '' }));
  const headCommittedAt = String(gh.text(['api', `repos/${repo}/commits/${headSha}`, '--jq', '.commit.committer.date'])).trim();
  return { headSha, isDraft: Boolean(meta?.draft), author: meta?.user?.login ?? '', comments, reviews, headCommittedAt };
}

/**
 * Bestiller Codex-review paa de PR'er hvor den mangler paa hovedet. Hoejst een kommentar pr. PR
 * pr. koersel, aldrig paa drafts, fail-soft pr. PR. Dry-run logger kun. Returnerer PR-numrene.
 */
export function requestStaleCodexReviews({ evaluations, repo, now = new Date(), dryRun = false, gh = DEFAULT_GH, log = () => {} }) {
  const requested = [];
  for (const e of codexReviewCandidates(evaluations)) {
    try {
      const facts = fetchCodexFacts(e.number, { repo, gh });
      const verdict = decideCodexRerequest({ ...facts, ownerLogin: repo.split('/')[0], now });
      if (!verdict.request) continue;
      if (dryRun) { log(`  DRY-RUN: ville gen-bestille review: #${e.number} (HEAD ${facts.headSha.slice(0, 7)}) - ${verdict.reason}.`); continue; }
      gh.text(['pr', 'comment', String(e.number), '--repo', repo, '--body', codexRequestBody(facts.headSha)]);
      requested.push(e.number);
      log(`  gen-bestilt review: #${e.number} (HEAD ${facts.headSha.slice(0, 7)})`);
    } catch (err) {
      log(`  #${e.number}: gen-bestilling af review fejlede (${err?.message ?? err}).`);
    }
  }
  return requested;
}

/**
 * Maa koeen startes for PR'en nu? Den skal stadig vaere eligible, og hovedet maa
 * ikke have flyttet sig siden udvaelgelsen (ejer-go og kategori gaelder et hoved).
 */
export function confirmBeforeQueue(selected, fresh) {
  if (!fresh?.eligible) return { ok: false, reason: `ikke laengere klar (${fresh?.reason ?? 'ukendt'})` };
  if (!/^[0-9a-f]{40}$/i.test(String(fresh.headSha)) || fresh.headSha !== selected.headSha) {
    return { ok: false, reason: `hovedet har flyttet sig (${String(selected.headSha).slice(0, 7)} -> ${String(fresh.headSha).slice(0, 7)})` };
  }
  return { ok: true, reason: 'uaendret og klar' };
}

export function readBlock(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && Number.isInteger(parsed.pr) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Codex P1 (#7657): er main's aktuelle HEAD positivt verificeret? CI (main) skal vaere
 * faerdig og groen. Findes en deploy-verify-koersel for samme SHA, afgoer koeens egen
 * klassifikator det (deploy-verification-state.mjs): releasen skal vaere 'released' og
 * release checks 'ok'. Workflowets samlede conclusion taeller ikke, for "Deployment
 * still pending" slutter ogsaa groent. Alt andet (koerer, roed, ukendt, fejl) = nej.
 */
export function mainVerifiedFromRuns({ headSha, ciRuns = [], deploy = null }) {
  if (!/^[0-9a-f]{40}$/i.test(String(headSha))) return { ok: false, reason: 'main-HEAD ukendt' };
  const ci = ciRuns.find((r) => r.headSha === headSha);
  if (!ci) return { ok: false, reason: `ingen CI (main) for ${headSha.slice(0, 7)} endnu` };
  if (ci.status !== 'completed' || ci.conclusion !== 'success') return { ok: false, reason: `CI (main) ${headSha.slice(0, 7)}: ${ci.status}/${ci.conclusion || '-'}` };
  if (deploy) {
    const state = deploymentAttemptState(deploy.run, deploy.jobs, headSha, 1);
    if (state !== 'released') return { ok: false, reason: `deploy ${headSha.slice(0, 7)}: ${state}`, deployState: state, run: deploy.run, headSha };
    const verdict = handedOffRunVerdict(deploy.run, deploy.jobs);
    if (verdict !== 'ok') return { ok: false, reason: `release checks ${headSha.slice(0, 7)}: ${verdict}` };
  }
  return { ok: true, reason: `main ${headSha.slice(0, 7)} groen${deploy ? ' og released' : ''}` };
}

/**
 * #8665: hvad skal et laast tog goere ved et deploy, der stod 'pending', da attemptet sluttede?
 *   'missed' = Railway har aldrig registreret merget (ingen deployment for SHA'en): meld det;
 *   'rerun'  = spoerg igen, for et nyt attempt kan give det rigtige svar;
 *   'none'   = koerer stadig, loftet er naaet, eller beviset er ulaeseligt (roer intet).
 * needsRailway=null (ukendt) giver aldrig 'missed'. Funktionen udlaegger aldrig noget selv.
 */
export function pendingDeployAction({ verified, deployments, needsRailway = null }) {
  const run = verified?.run;
  if (verified?.deployState !== 'pending' || run?.status !== 'completed' || !Number.isSafeInteger(run?.id)) return 'none';
  if (!Number.isSafeInteger(run.run_attempt)) return 'none';
  if (needsRailway === true && Array.isArray(deployments) && run.run_attempt >= MISSED_MIN_ATTEMPTS
    && !deployments.some((d) => d?.environment === RAILWAY_ENVIRONMENT)) return 'missed';
  return run.run_attempt >= DEPLOY_MAX_ATTEMPTS ? 'none' : 'rerun';
}

/**
 * Den eneste skrivende handling er `gh run rerun` af Deploy verify, som
 * venter paa deployet og smoke-tester det, men aldrig udlaegger.
 * Fail-soft: kan beviset ikke hentes, gaettes der ikke paa et overset deploy, og laasen staar.
 */
export function healPendingDeploy({ repo, verified, dryRun = false, log = () => {}, gh = runGhRaw }) {
  if (verified?.deployState !== 'pending' || verified?.run?.status !== 'completed') return 'none';
  const json = (args) => {
    const res = gh(args);
    return res.status === 0 ? JSON.parse(res.stdout || 'null') : null;
  };
  const deployments = json(['api', `repos/${repo}/deployments?sha=${verified.headSha}&per_page=100`]);
  const commit = json(['api', `repos/${repo}/commits/${verified.headSha}`]);
  // GitHub afkorter fillisten ved 300; en tom eller afkortet liste er ukendt, ikke "nej".
  const files = Array.isArray(commit?.files) && commit.files.length > 0 && commit.files.length < 300 ? commit.files : null;
  const needsRailway = files ? deployImpact(files.map((f) => f?.filename)).needRailway : null;
  const action = pendingDeployAction({ verified, deployments, needsRailway });
  const { id, run_attempt: attempt } = verified.run;
  if (action === 'missed') {
    log(`  OVERSET UDLAEGNING: Railway har ikke registreret ${verified.headSha.slice(0, 7)}. Toget udlaegger aldrig selv; udlaegningen kraever ejerens ja. Genkoer derefter Deploy verify (run ${id}).`);
  } else if (action === 'rerun' && dryRun) {
    log(`  DRY-RUN: ville genkoere Deploy verify (run ${id}).`);
  } else if (action === 'rerun') {
    log(gh(['run', 'rerun', String(id), '--repo', repo]).status === 0
      ? `  Genkoerer Deploy verify (run ${id}, attempt ${attempt + 1} af hoejst ${DEPLOY_MAX_ATTEMPTS}).`
      : `  Deploy verify (run ${id}) kunne ikke genkoeres; proever igen naeste koersel.`);
  } else if (attempt >= DEPLOY_MAX_ATTEMPTS) {
    log(`  Deploy verify (run ${id}) er stadig pending efter ${attempt} attempts; toget spoerger ikke mere. Undersoeg udlaegningen.`);
  }
  return action;
}

/**
 * #8665: har main serveraendringer, som Railway aldrig har registreret? { from, head }, false
 * (Railway er med) eller null (ukendt: gh fejlede, eller GitHub afkortede fillisten ved 300).
 */
export function fetchDeployGap({ repo, affected, gh = runGhRaw }) {
  const json = (path) => {
    const res = gh(['api', path]);
    return res.status === 0 ? JSON.parse(res.stdout || 'null') : null;
  };
  try {
    const rows = json(`repos/${repo}/deployments?environment=${encodeURIComponent(RAILWAY_ENVIRONMENT)}&per_page=1`);
    const from = Array.isArray(rows) ? rows[0]?.sha : null;
    if (!/^[0-9a-f]{40}$/i.test(String(from))) return null;
    const diff = json(`repos/${repo}/compare/${from}...main`);
    if (!Array.isArray(diff?.files) || !Array.isArray(diff?.commits)) return null;
    if (!diff.files.length) return false;
    if (deployImpact(diff.files.flatMap((f) => (f?.previous_filename ? [f.filename, f.previous_filename] : [f?.filename])), affected).needRailway) return { from, head: String(diff.commits.at(-1)?.sha ?? 'main') };
    return diff.files.length < 300 ? false : null;
  } catch {
    return null;
  }
}

function defaultCheckMain({ repo }) {
  const head = runGhRaw(['api', `repos/${repo}/commits/main`, '--jq', '.sha']);
  if (head.status !== 0) return { ok: false, reason: 'main-HEAD kunne ikke hentes' };
  const headSha = head.stdout.trim();
  const json = (args, what) => {
    const res = runGhRaw(args);
    if (res.status !== 0) throw new Error(`${what} fejlede`);
    return JSON.parse(res.stdout || 'null');
  };
  try {
    const ciRuns = json(['run', 'list', '--repo', repo, '--workflow', 'ci.yml', '--branch', 'main', '--limit', '20', '--json', 'headSha,status,conclusion'], 'gh run list ci.yml');
    const deployRuns = json(['run', 'list', '--repo', repo, '--workflow', 'deploy-verify.yml', '--branch', 'main', '--limit', '20', '--json', 'databaseId,headSha'], 'gh run list deploy-verify.yml');
    const match = (deployRuns || []).find((r) => r.headSha === headSha);
    let deploy = null;
    if (match) {
      const run = json(['api', `repos/${repo}/actions/runs/${match.databaseId}`], 'deploy-run');
      const jobs = json(['api', `repos/${repo}/actions/runs/${match.databaseId}/attempts/${run.run_attempt}/jobs?per_page=100`], 'deploy-jobs');
      deploy = { run, jobs };
    }
    return mainVerifiedFromRuns({ headSha, ciRuns: ciRuns || [], deploy });
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err) };
  }
}

const SCRIPT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * Argumenterne til merge-queue.ps1 for et samlet tog. -ExpectHead har een SHA pr. PR i
 * samme raekkefoelge (Codex P1 #7657), -MaxDeployBatch TRAIN_MAX_DEPLOY (5, ejer 23/12) lader koeen selv haandhaeve
 * deploy-reglen, og -CiTimeoutMinutes er sat eksplicit (#8331).
 */
export function queueArgs({ script, train, repo, expectHeads }) {
  const args = ['-NoProfile', '-NonInteractive', '-File', script, '-Pr', train.join(','), '-Repo', repo,
    '-MaxBatch', String(TRAIN_MAX_BATCH), '-MaxDeployBatch', String(TRAIN_MAX_DEPLOY), '-CiTimeoutMinutes', String(QUEUE_CI_TIMEOUT_MINUTES)];
  if (expectHeads?.length) args.push('-ExpectHead', expectHeads.join(','));
  return args;
}

// Koeen koeres fra samme checkout som dette script (den planlagte opgave peger paa hoved-checkoutet).
function defaultRunQueue({ train, repo, logFile, expectHeads }) {
  const repoRoot = SCRIPT_ROOT;
  const script = join(repoRoot, 'scripts', 'merge-queue.ps1');
  // Codex P1 (#7657): koeen merger kun de hoveder, der blev vurderet og godkendt her.
  const args = queueArgs({ script, train, repo, expectHeads });
  let fd = null;
  try {
    if (logFile) fd = openSync(logFile, 'a');
    const res = spawnSync('pwsh', args, { cwd: repoRoot, windowsHide: true, stdio: ['ignore', fd ?? 'inherit', fd ?? 'inherit'] });
    return res.error ? -1 : res.status ?? -1;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function rotateLog(file) {
  try {
    if (statSync(file).size > LOG_ROTATE_BYTES) renameSync(file, `${file}.1`);
  } catch { /* ingen log endnu */ }
}

export function parseArgs(argv) {
  const out = { dryRun: false, log: false, repo: DEFAULT_REPO };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--log') out.log = true;
    else if (a === '--repo') out.repo = argv[++i] ?? DEFAULT_REPO;
  }
  return out;
}

/**
 * Een koersel. Alle IO-afhaengigheder kan injiceres (tests).
 * Raekkefoelge: tog-markoer -> vurdering -> frisk tjek af hver PR -> koe (eet samlet tog).
 */
export async function run({
  argv = process.argv.slice(2),
  now = new Date(),
  // Sikkerhedslaas og log ligger hos hoved-checkoutet (som tog-markoeren), ogsaa fra et worktree.
  repoRoot = gitCommonRoot(SCRIPT_ROOT) ?? SCRIPT_ROOT,
  readMarker = () => readActiveMarker(markerFilePath({ cwd: SCRIPT_ROOT })),
  evaluate = (opts) => collectEvaluations(opts),
  reevaluate = (n, opts) => reevaluatePr(n, opts),
  runQueue = defaultRunQueue,
  checkMain = defaultCheckMain,
  healDeploy = healPendingDeploy,
  findGap = () => null, // CLI'en giver fetchDeployGap; tests roerer ikke netvaerket
  blockFile = null,
  guard = runMergeGuard,
  notifyStalls = runStallComments,
  requestReviews = requestStaleCodexReviews,
  mergeResultGuard = runMergeResultGuard,
  notifyGuardRejections = notifyMergeResultRejections,
  out =(line) => process.stdout.write(`${line}\n`),
} = {}) {
  const opts = parseArgs(argv);
  const logFile = opts.log && !opts.dryRun ? join(repoRoot, LOG_RELATIVE) : null;
  if (logFile) { mkdirSync(dirname(logFile), { recursive: true }); rotateLog(logFile); }
  const log = (line) => {
    out(line);
    if (logFile) { try { appendFileSync(logFile, `${line}\n`, 'utf8'); } catch { /* fail-soft */ } }
  };
  const ownerLogin = opts.repo.split('/')[0];
  log(`[${now.toISOString()}] merge-auto-tog${opts.dryRun ? ' (DRY-RUN)' : ''}`);

  const activeMarker = readMarker();
  if (activeMarker) {
    log(`  Goer intet: ${decideAction({ activeMarker, train: [] }).reason}.`);
    return { action: 'skip-active', train: [] };
  }
  const blockPath = blockFile ?? join(repoRoot, BLOCK_RELATIVE);
  let block = readBlock(blockPath);
  if (block) {
    const verified = checkMain({ repo: opts.repo });
    if (!verified.ok) {
      log(`  LAAST: #${block.pr} sluttede med exit ${block.exit} (${block.at}); main er ikke verificeret (${verified.reason}). Ingen nye merges.`);
      try { healDeploy({ repo: opts.repo, verified, dryRun: opts.dryRun, log }); } catch (err) { log(`  Genforespoergslen fejlede (${err?.message ?? err}); laasen staar.`); }
    } else {
      log(`  Laasen fra #${block.pr} haeves: ${verified.reason}.`);
      if (!opts.dryRun) { try { unlinkSync(blockPath); } catch { /* allerede vaek */ } }
      block = null;
    }
  }

  const affected = createAffectedCronJobs();
  let evaluations;
  try {
    evaluations = evaluate({ repo: opts.repo, ownerLogin, log, affected });
  } catch (err) {
    log(`  Kunne ikke liste PR'er (${err?.message ?? err}); proever igen naeste koersel.`);
    return { action: 'error', train: [] };
  }
  log(`  ${evaluations.length} aabne PR'er vurderet, ${evaluations.filter((x) => x.ready).length} klar.`);
  for (const e of evaluations.filter((x) => x.ready)) log(`  #${e.number} klar: ${e.reason}${e.classification ? ` [${e.classification}]` : ''}`);
  // Merge-vagten (#8331): PR'er med ejer-markoer der staar stille; fail-soft.
  try { guard({ evaluations, repo: opts.repo, repoRoot, now, dryRun: opts.dryRun, deployGap: findGap({ repo: opts.repo, affected }), log }); } catch (err) { log(`  MERGE-VAGT fejlede (${err?.message ?? err}).`); }
  try { notifyStalls({ evaluations, repo: opts.repo, repoRoot, now, dryRun: opts.dryRun, log }); }
  catch { log('  Stilstandsbeskeder kunne ikke afstemmes.'); }
  // Gen-bestilling af Codex-review paa et flyttet hoved (#7654); fail-soft, flytter aldrig en markoer.
  try { requestReviews({ evaluations, repo: opts.repo, now, dryRun: opts.dryRun, log }); } catch (err) { log(`  gen-bestilling af review fejlede (${err?.message ?? err}).`); }
  const train = selectTrain(evaluations);
  const decision = decideAction({ activeMarker: null, train });

  if (block) {
    return { action: 'blocked', train };
  }
  if (!decision.run) {
    log(`  Ingen koe: ${decision.reason}.`);
    return { action: 'none', train };
  }
  if (opts.dryRun) {
    log(`  DRY-RUN: ville koere merge-queue.ps1 -Pr "${train.join(',')}" -Repo ${opts.repo} som eet tog (${decision.reason}).`);
    return { action: 'dry-run', train };
  }
  // ET samlet tog (ejer 17/11, #8331). Frisk vurdering af hver PR lige foer koeen
  // startes: et push efter udvaelgelsen maa ikke arve kategori eller ejer-go, og koeen
  // faar det friske hoved pr. PR (-ExpectHead) og merger aldrig et andet (Codex P1 #7657).
  const byNumber = new Map(evaluations.map((e) => [e.number, e]));
  const freshByNumber = new Map(); // n -> frisk vurdering, eller null naar PR'en springes over
  const confirmOne = (n) => {
    if (freshByNumber.has(n)) return freshByNumber.get(n);
    let fresh = null;
    try {
      fresh = reevaluate(n, { repo: opts.repo, ownerLogin, log, affected });
      const confirm = confirmBeforeQueue(byNumber.get(n), fresh);
      if (!confirm.ok) { log(`  #${n}: ${confirm.reason}; springes over.`); fresh = null; }
    } catch (err) {
      log(`  #${n}: frisk vurdering fejlede (${err?.message ?? err}); springes over.`);
      fresh = null;
    }
    freshByNumber.set(n, fresh);
    return fresh;
  };
  // Merge-resultat-vagten (#5271): PR-CI kan vaere groen mod en gammel main. Vagten bygger
  // merge-resultatet (origin/main + toget i raekkefoelge) i et midlertidigt worktree og koerer
  // de faste kontroller; en PR der fejler, tages ud af toget. Kan vagten ikke doemme, merges intet.
  // Opus-dom P1-2: en afvist PR maa ikke blive ved med at optage en plads i toget. Afviste PR'er
  // udelukkes, og toget vaelges igen (hoejst GUARD_MAX_ROUNDS runder; dommene huskes, saa en
  // kendt afvisning koster ingen ny bygning).
  const rejected = new Map();
  let candidates = train;
  let guardedTrain = [];
  let allowed = [];
  for (let round = 1; round <= GUARD_MAX_ROUNDS && candidates.length; round++) {
    const confirmed = candidates.map(confirmOne).filter(Boolean);
    // Deploy-reglen igen paa de friske vurderinger (en PR kan have aendret filer).
    const preGuardTrain = selectTrain(confirmed);
    if (!preGuardTrain.length) break;
    const confirmedBy = new Map(confirmed.map((e) => [e.number, e]));
    const guarded = mergeResultGuard({
      train: preGuardTrain.map((n) => ({ number: n, headSha: confirmedBy.get(n).headSha })),
      repoRoot, log, now,
    });
    if (!guarded.ok) return { action: 'guard-blocked', train: preGuardTrain, guardFailed: guarded.failed };
    guardedTrain = preGuardTrain;
    allowed = guarded.allowed;
    for (const f of guarded.failed) rejected.set(f.number, { ...f, headSha: confirmedBy.get(f.number)?.headSha ?? null });
    if (!guarded.failed.length) break;
    // Nye kandidater: samme udvaelgelse uden de afviste og dem, der er sprunget over.
    const next = selectTrain(evaluations.filter((e) => !rejected.has(e.number) && freshByNumber.get(e.number) !== null));
    if (next.every((n) => allowed.includes(n))) break;
    candidates = next;
  }
  if (rejected.size) {
    try { notifyGuardRejections({ rejected: [...rejected.values()], repo: opts.repo, repoRoot, now, log }); }
    catch (err) { log(`  VAGT: afvisningen kunne ikke skrives paa PR'en (${err?.message ?? err}).`); }
  }
  // Kun PR'er vagten har doemt i den sidste runde, i samme raekkefoelge. Et udsnit af et gyldigt
  // tog holder deploy-reglen; selectTrain koeres ikke igen, for den kunne tage en udoemt PR ind.
  const finalTrain = guardedTrain.filter((n) => allowed.includes(n));
  if (!finalTrain.length) {
    log(rejected.size ? '  Ingen koe: vagten lod ingen PR\'er passere.' : '  Ingen koe: ingen PR\'er bekraeftet ved den friske vurdering.');
    return { action: 'none', train: [], guardFailed: [...rejected.values()] };
  }
  if (readMarker()) {
    log('  En anden merge-koe er startet; toget venter til naeste koersel.');
    return { action: 'skip-active', train: finalTrain };
  }
  const expectHeads = finalTrain.map((n) => freshByNumber.get(n).headSha);
  log(`  Starter merge-queue.ps1 -Pr "${finalTrain.join(',')}" -Repo ${opts.repo} som eet tog (CI-frist ${QUEUE_CI_TIMEOUT_MINUTES} min).`);
  const code = runQueue({ train: finalTrain, repo: opts.repo, logFile, expectHeads });
  log(`  merge-queue.ps1 (${finalTrain.map((n) => `#${n}`).join(', ')}) sluttede med exit ${code}.`);
  const results = [{ prs: finalTrain, exit: code }];
  if (code === QUEUE_EXIT_BUSY) {
    // Koeen tog ikke markoeren (en anden koe naaede foerst): intet er merget, ingen laas.
    log('  En anden merge-koe ejer markoeren; intet merget. Proever igen naeste koersel.');
  } else if (code !== 0 && code !== QUEUE_EXIT_PARTIAL) {
    // Codex P1 (#7657): roed/uverificeret main eller deploy stopper toget, og laasen
    // holder paa tvaers af koersler, til main er positivt verificeret. Exit 2 (nogle
    // PR'er sprunget over) er verificeret af koeen selv og laaser ikke.
    try { writeState(blockPath, { pr: finalTrain[0], prs: finalTrain, exit: code, at: now.toISOString() }); } catch (err) { log(`  ADVARSEL: laasen kunne ikke gemmes (${err?.message ?? err}).`); }
    log(`  Toget sluttede med exit ${code}; laast til main er verificeret.`);
  }
  return { action: 'queue', train: finalTrain, queued: finalTrain, results };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    await run({ findGap: fetchDeployGap });
  } catch (err) {
    process.stdout.write(`merge-auto-tog ADVARSEL: uventet fejl: ${err?.message ?? err}\n`);
  }
  process.exitCode = 0;
}
