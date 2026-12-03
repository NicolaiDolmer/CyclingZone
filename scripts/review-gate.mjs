#!/usr/bin/env node
// scripts/review-gate.mjs - risikostyret review-gate (#6654, ejer 15/10).
//
// Regel (AGENTS.md hard rule 35 + docs/GITHUB_WORKFLOW.md "Review-gate"):
//   - ALLE PR'er: Codex-review gennemfoert for PR'ens AKTUELLE HEAD og ingen
//     uloeste Codex-fund (en Codex-traad er loest naar den er markeret
//     "Resolve conversation"). Review-bevis fra et aeldre commit taeller ikke.
//   - HOEJRISIKO (motor, database/migrationer/RLS, penge/oekonomi, betaling/
//     abonnement, auth/sikkerhed/webhooks/CORS/rate-limit, cron, backend-routes/API
//     (inkl. *Handlers), traening/udvikling og data (#8944), workflows og CI-vagt-scripts, review-gaten selv (inkl.
//     .coderabbit.yaml og merge-koeen), review-/CI-konfiguration (CODEOWNERS, hooks, lokale vagter,
//     baselines), scripts der skriver til prod, deploy-konfiguration, nye kontos finans-gates og
//     andre moduler der debiterer/krediterer penge, en AFKORTET PR-filliste (GitHub max 3000 filer;
//     fail-closed), eller label
//     risk:high/security): derudover en
//     Claude-review-markoer for HEAD uden blokerende fund:
//         <!-- claude-review: clean|notes|blocking sha=<HEAD-commit> -->
//     Seneste markoer for HEAD fra en betroet konto (OWNER/MEMBER/COLLABORATOR)
//     gaelder. Efter et push skal der en ny markoer til.
//   - CodeRabbit er bonus, aldrig et krav. Dependabot er undtaget (Codex
//     reviewer ikke Dependabot-PR'er; rule 35 (c) daekker dem med CI).
//
// Alt herunder er rene funktioner; gh-kaldene ligger i main() nederst.
//
//   node scripts/review-gate.mjs evaluate --pr 6654 [--repo owner/name]
//   node scripts/review-gate.mjs post-claude-review --pr 6654 --verdict clean [--note "..."] [--expect-sha <sha>]
//   node scripts/review-gate.mjs merge-check --pr 6654 [--head <sha>]  # merge-koeens live-vagt (#8944)
//   node scripts/review-gate.mjs refresh [--pr 6654]          # start mains gate-workflow (workflow_dispatch)
//   node scripts/review-gate.mjs targets                      # CI: hvilke (PR, HEAD) skal evalueres
//   node scripts/review-gate.mjs gate --pr 6654 --head <sha> [--pending]  # CI: skriv status paa HEAD
//   node scripts/review-gate.mjs escaped-report [--since 2026-10-01] [--until 2026-11-01]
//
// Tests: node --test scripts/review-gate.test.mjs

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_REPO = "NicolaiDolmer/CyclingZone";
export const WORKFLOW_FILE = "review-gate.yml";
export const CODEX_LOGIN = "chatgpt-codex-connector";
export const CODERABBIT_LOGIN = "coderabbitai";
export const CODEX_SUMMARY_MARKER = "<!-- codex-pull-request-review-summary -->";
export const CLAUDE_MARKER_RE = /<!--\s*claude-review:\s*(clean|notes|blocking)(?:\s+sha=([0-9a-f]{7,40}))?\s*-->/i;
export const TRUSTED_ASSOCIATIONS = Object.freeze(["OWNER", "MEMBER", "COLLABORATOR"]);
export const HIGH_RISK_LABELS = Object.freeze(["risk:high", "security"]);
export const EXEMPT_AUTHORS = Object.freeze(["dependabot"]);
export const ESCAPED_DEFECT_LABEL = "escaped-defect";
export const LOW_RISK_CLAUDE_DETAIL =
  "ikke paakraevet (lav risiko); Codex + groen CI er nok til autonom merge (rule 35 d, ejer 16/10)";

// ── Risiko-klassifikation ──────────────────────────────────────────────────

const TEST_FILE_RE = /(^|\/)[^/]+\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/|(^|\/)tests?\//;
// Fejlsikker retning: hellere en Claude-review for meget end en motor-/pengefil
// der glider igennem som lav risiko. Noegleordene matcher hele filnavnet (ikke
// stien), uden forskel paa store/smaa bogstaver. HOLD I SYNC med path_filters i
// .coderabbit.yaml - testen i review-gate.test.mjs sammenligner dem fil for fil.
const backendName = (words) => new RegExp(`^backend\\/(.*\\/)?[^/]*(${words})[^/]*$`, "i");
const HIGH_RISK_RULES = Object.freeze([
  { reason: "motor", re: /^backend\/lib\/engine\// },
  { reason: "database", re: /^(database|supabase)\// },
  { reason: "workflow", re: /^\.github\/(workflows|actions)\// },
  // Hemmelighedsscanneren (+ dens ignore-liste, der kan skjule fund) og Infisical-opsaetningen.
  { reason: "sikkerhed", re: /^(\.gitleaks\.toml|\.gitleaksignore|\.infisical\.json|SECURITY\.md)$/ },
  // Deploy-konfiguration: backend-deploy (Railway) og frontend-headers/rewrites (Vercel).
  { reason: "deploy", re: /^(backend\/railway\.json|frontend\/vercel\.json|frontend\/\.env\.production)$/ },
  // Review-gaten selv: klassifikator/gate, CodeRabbit-daekningen og merge-koeens
  // haandhaevelse, inkl. det koeen delegerer til: wave-policy (assert-merge-allowed,
  // guarded-merge), wave-ownership (ejerskabstjek), wave-owner-override (ejer-undtagelse
  // fra ejerskabstjekket), merge-queue-* (klassifikation/filer) og merge-pr-owned
  // (head-pinning + --admin merge). En PR der svaekker dem svaekker reviewet af alle senere PR'er.
  { reason: "review-gate", re: /^(scripts\/review-gate\.mjs|\.coderabbit\.yaml|scripts\/merge-queue[^/]*|scripts\/lib\/league-check\.ps1|scripts\/wave-(policy|ownership|owner-override)\.mjs|scripts\/lib\/merge-pr-owned\.ps1)$/ },
  // Review-/CI-konfiguration uden for workflows: CODEOWNERS (hvem skal reviewe),
  // Dependabot og CodeQL, Claude-hooks (secret-blokering, agent-spawn, settings),
  // wave-orkestratoren og git-hooks. Test-fixtures til hookene er ikke hooks.
  { reason: "ci", re: /^(\.github\/(CODEOWNERS|dependabot\.yml|codeql\/)|\.claude\/(settings\.json|workflows\/|hooks\/(?!test-fixtures\/|sanitize-secrets-tests\/))|scripts\/hooks\/)/ },
  // CI-vagterne workflows koerer (check-required-ci-jobs, lint-*, audit-*, scripts/ci/ ...)
  // og deres baselines: en PR der svaekker en vagt er lige saa farlig som en der
  // aendrer workflow-YAML'en (Codex-fund #6657). Navnefamilien er kontrakten;
  // review-gate.test.mjs tjekker at hver vagt som en workflow koerer er med.
  // verify-/preflight-/guard-* er de lokale vagter (verify-lock, preflight-pr, guard-commit-branch),
  // scripts/lib/ er det de deler (js-source-scan, league-audit-check, gh-retry ...), og
  // baselines er baade .js og .json (en hoejere baseline svaekker ratchet'en).
  { reason: "ci", re: /^scripts\/(ci\/.+|(ci|check|lint|audit|i18n-check|tone-check|verify|preflight|guard)-[^/]+|[^/]+-baseline\.(js|json)|lib\/.+)$/ },
  // Sikkerheds-vaerktoej i scripts/: GitHub-/Supabase-sikkerhed, secrets (Infisical, noegle-rotation og
  // -probes), branch protection, git-hook-installation, test-tokens/-konti, DB-backup/-restore og domaene-opsaetning.
  { reason: "sikkerhed", re: /^scripts\/([^/]*(security|infisical|rotate|branch-protection|hook|get-test-token|setup-test-accounts|set-vercel)[^/]*|db-[^/]*|probe-[^/]*-keys[^/]*)$/ },
  // CORS-allowlisten (corsOrigin) og misbrugsvaernet (rateLimiters, DM-rate-guard).
  { reason: "sikkerhed", re: backendName("cors|rateLimit|rateGuard") },
  // Penge/oekonomi: backend-kode hvis filnavn handler om penge (saldo, overfoersler, kontrakter).
  // "value" = rytter-vaerdi (riderValueRefresh, sundayValueSweep, marketValue*): skriver
  // base_value og loenvaerdi for alle ryttere, ogsaa fra cron.
  // "facilit" = facilitetskoeb/-opgradering og personale-loen (facilityService debiterer
  // via economyEngine og tjekker saldo; Codex-fund #6657).
  // "market" = markedet: marketPause (kill switch + auktions-sluttider), marketUtils,
  // youthMarket, marketValue* (Codex-fund #6657).
  // Moduler hvis navn ikke siger penge, men som debiterer/krediterer eller gater penge (gennemgang
  // af alle backend/lib-moduler der importerer economyEngine/balanceRpc/availableBalance, runde 8):
  // "newAccount" = nye kontos finans-gates (anti-misbrug paa lan, overfoersel og auktion; importeres af
  // alle tre stier), "credit"/"debit" (kreditering/debitering), "squadEnforce" (auto-koeb + noedlaan ved vinduesluk), "scoutAssign" (debiterer
  // rejseomkostning), "comeback" (krediterer forholdsmaessig sponsor), "academyIntake"/"academyGraduat"
  // (saldo-gate og salg), "boardConsequence" (sponsor-pullout + haardblokke paa kob),
  // "seasonTransition"/"seasonStart"/"seasonCarryOver"/"seasonAutoTransition" (loen, renter, sponsor, praemier).
  { reason: "penge", re: backendName("econom|financ|salar|wage|prize|sponsor|loan|payout|price|pricing|payment|wallet|budget|debt|auction|bid|balance|transfer|contract|money|cash|revenue|income|expense|transaction|ledger|valuation|value|facilit|market|credit|debit|newAccount|squadEnforce|scoutAssign|comeback|academyIntake|academyGraduat|boardConsequence|seasonTransition|seasonStart|seasonCarryOver|seasonAutoTransition") },
  // Betaling/abonnement (rigtige penge): checkout, kundeportal, abonnementsstatus,
  // adgang til betalt indhold og betalingsudbyderens webhook.
  { reason: "betaling", re: backendName("billing|checkout|subscription|entitlement|alunta|refund|invoice|founder") },
  // Indgaaende webhooks: signaturtjek og afsender-validering er sikkerhedsflade.
  { reason: "sikkerhed", re: backendName("webhook|botDetection|fairplay|betaAccess|likeEscape") },
  // Motor uden for backend/lib/engine/: simulator, bro/flag, finalisering, etaperesultater.
  { reason: "motor", re: backendName("race|stage|finaliz|simulat|engine") },
  // Database-RPC-wrappere (skriver via Postgres-funktioner).
  { reason: "database", re: backendName("rpc") },
  // Destruktive/nulstillende flows: beta-reset og relaunch (sletter og genopbygger spillerdata),
  // rytter-oprydning med sletning og FK-reset-audit.
  { reason: "database", re: backendName("betaReset|relaunch|cleanupDeletion|resetFk") },
  // Planlagte job: kalder motor, finalisering og udbetalinger uden menneske i loopet.
  { reason: "cron", re: backendName("cron|scheduler") },
  // Auth/sikkerhed: backend + frontend-lib (login, tokens, admin-adgang, RLS/grants).
  // "Author" (forum) er ikke auth, men authorize/authorization er. ownerGate er
  // OWNER_USER_IDS-allowlisten (fail-closed) bag ejer-only admin-endpoints.
  // "unsub" = afmeldings-linket (emailUnsubRoute/-Token/-Url): ingen session-login,
  // det signerede token er eneste adgangskontrol foer en service-role-skrivning.
  { reason: "auth", re: /^(backend|frontend\/src\/lib)\/(.*\/)?[^/]*(auth(?!or)|authori[sz]|token|security|grant|permission|urlSafety|admin|ownerGate|unsub)[^/]*$/i },
  // RLS case-sensitivt og som ord: "rls" kun forrest i navnet eller efter _ . -,
  // ellers "Rls"/"RLS" (camelCase/versaler). "urlState" (rlS) og "denyUrls"
  // (Urls) er URL'er, ikke RLS.
  { reason: "auth", re: /^(backend|frontend\/src\/lib)\/(.*\/)?([^/]*[_.-])?rls[^/]*$|^(backend|frontend\/src\/lib)\/(.*\/)?[^/]*(Rls|RLS)[^/]*$/ },
  // Frontendens kanoniske Supabase-klient: login/signup/logout, session og
  // Authorization-headeren som alle API-kald bruger (Codex-fund #6657).
  { reason: "auth", re: /^frontend\/src\/lib\/supabase\.[^/]+$/ },
  // Login-/nulstil-adgangskode-siderne og admin-auth-hooken (useAdminAuth) uden for frontend/src/lib.
  { reason: "auth", re: /^frontend\/src\/(pages\/(Login|ResetPassword)[^/]*|(.*\/)?use[A-Za-z]*Auth[^/]*)$/ },
  // API-fladen (efter auth, saa admin-routes melder "auth"): hver route haandhaever
  // selv auth/ejerskab, og server.js monterer dem. *Handlers i backend/ er route-
  // logikken bag tynde wrappers i routes/api.js (service-role, ejerskabsfiltre;
  // Codex-fund #6657).
  { reason: "api", re: /^backend\/(routes|api)\/|^backend\/server\.[cm]?[jt]s$/ },
  { reason: "api", re: backendName("handlers") },
  // Catch-all til sidst, saa mere specifikke aarsager (penge, auth, motor ...) vinder paa navnet.
  // Scripts der skriver til prod eller er destruktive: backend/scripts (reparationer, saesonafslutning,
  // kreditering), scripts/ops, oneoff, migrations-manual og staging (Staging-Guard holder prod ude),
  // samt rod-scripts hvis navn siger slet/reparer/refunder/send/import. Koeres med service-role.
  { reason: "prod-script", re: /^(backend\/(scripts|lib\/dev)\/|scripts\/(ops|oneoff|migrations-manual|staging)\/)/ },
  { reason: "prod-script", re: /^scripts\/[^/]*(delete|repair|wipe|purge|-send|trainingRecovery|run-value-event|sync-dyn)[^/]*$|^scripts\/(sweep-|import_)[^/]*$/ },
  // Efter de specifikke aarsager (penge, database, auth, prod-script ...), saa de vinder paa navnet.
  // #8944 punkt 1 (ejer 30/11): traening og udvikling er tillid paa linje med motor og penge.
  // Daglig traening, traen-nu, ugeplaner, udvikling/XP, potentiale, progression, traethed,
  // skader, form og slid. Foer #8944 var ca. 200 af disse filer lav risiko (kun Codex).
  { reason: "traening", re: backendName("train|develop|progression|potential|fatigue|physiolog|injur|condition|medical|illness|recover|riderWear|dayForm|formReset|peak|prognos") },
  // #8944 punkt 1: data - kode der skaber, flytter, rydder op i eller reparerer spillerdata
  // (ryttere, hold, trupper, ungdom/akademi) uden et menneske i loopet: generatorer, sweeps,
  // seeding, reparation, oprydning, pensionering, frigivelse og import.
  { reason: "data", re: backendName("sweep|seed|backfill|generator|retire|cleanup|repair|youth|academy|squad|aiTeam|starter|riderOwnership|riderRelease|riderDerive|import") },
]);

const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
const login = (l) => String(l || "").replace(/\[bot\]$/i, "").toLowerCase();

/** Peger en (evt. forkortet, >= 7 tegn) commit-SHA paa HEAD? Ukendt HEAD matcher intet. */
export function shaMatchesHead(sha, headSha) {
  const a = String(sha || "").toLowerCase();
  const h = String(headSha || "").toLowerCase();
  return a.length >= 7 && h.length >= 7 && (h.startsWith(a) || a.startsWith(h));
}
const short = (sha) => String(sha || "?").slice(0, 7);

/** Testfil (aendrer ingen prod-adfaerd)? Filer under .github/ er aldrig "bare tests". */
export function isTestFile(path) {
  const p = norm(path);
  return TEST_FILE_RE.test(p) && !p.startsWith(".github/");
}

/** @returns {string|null} hoejrisiko-grunden for en fil, ellers null. Tests er aldrig hoejrisiko. */
export function classifyFile(path) {
  const p = norm(path);
  // Workflows er altid hoejrisiko; tests ellers aldrig (de aendrer ingen prod-adfaerd).
  if (isTestFile(p)) return null;
  for (const rule of HIGH_RISK_RULES) if (rule.re.test(p)) return rule.reason;
  return null;
}

/** GitHubs PR-fil-endpoint returnerer hoejst 3000 filer, uanset paginering. */
export const PR_FILES_API_CAP = 3000;

/**
 * Er fillisten afkortet? changedFiles er PR'ens egen taeller (meta.changed_files). Mangler den, er en
 * liste paa API-loftet ogsaa mistaenkelig. Afkortet liste = en motor-/penge-/auth-fil kan ligge uden
 * for den, saa risikoen kan ikke afgoeres fra listen (Codex-fund #6657, runde 8).
 */
export function filesTruncated(files = [], changedFiles = null) {
  if (Number.isInteger(changedFiles)) return files.length < changedFiles;
  return files.length >= PR_FILES_API_CAP;
}

/** @returns {{level: "high"|"low", reasons: string[]}} fail-closed: afkortet filliste = hoejrisiko. */
export function classifyRisk(files = [], labels = [], { changedFiles = null } = {}) {
  const reasons = [];
  if (filesTruncated(files, changedFiles)) {
    const total = Number.isInteger(changedFiles) ? changedFiles : `mindst ${PR_FILES_API_CAP}`;
    reasons.push(`filliste afkortet: GitHub gav ${files.length} af ${total} filer, risiko kan ikke afgoeres (fail-closed)`);
  }
  for (const label of labels) {
    if (HIGH_RISK_LABELS.includes(String(label).toLowerCase())) reasons.push(`label ${label}`);
  }
  for (const file of files) {
    const why = classifyFile(file);
    if (why) reasons.push(`${why}: ${norm(file)}`);
  }
  return { level: reasons.length > 0 ? "high" : "low", reasons };
}

// ── Codex ──────────────────────────────────────────────────────────────────

/**
 * Laeser Codex' "Review Summary"-kommentar (tabel: Review | Status | Commit | trigger).
 * @returns {{state: "completed"|"pending"|"failed"|"unknown", commit: string|null}}
 */
export function parseCodexSummary(body) {
  const text = String(body || "");
  if (!text.includes(CODEX_SUMMARY_MARKER)) return { state: "unknown", commit: null };
  const rows = text.split(/\r?\n/)
    .filter((l) => l.trim().startsWith("|"))
    .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
    .filter((cells) => cells.length >= 3 && !/^-+$/.test(cells[0]) && !/^review$/i.test(cells[0]));
  // Kun Code Review-raekken taeller (#6657 Codex-fund): en anden raekke (fx
  // Security Review) der er gennemfoert maa aldrig goere et fejlet code review
  // groent. En enkelt raekke uden "security" godtages som code review; ellers
  // skal raekken hedde "Code Review" - ingen match = ukendt (fail-closed).
  const isCodeReviewRow = (cells) => /code\s*review/i.test(cells[0]) && !/security/i.test(cells[0]);
  const codeRows = rows.filter(isCodeReviewRow);
  const row = codeRows.length > 0 ? codeRows[codeRows.length - 1]
    : rows.length === 1 && !/security/i.test(rows[0][0]) ? rows[0] : null;
  // Maskinlaesbar tilstand (<!-- codex-review-state:v1 {...} -->) gaelder code_review
  // alene og baerer den fulde SHA; den vinder over tabellen naar den findes.
  const machine = parseCodexReviewState(text);
  if (machine) {
    const state = codexStatusToState(machine.status ?? (row ? row[1] : null));
    return { state, commit: machine.commit };
  }
  if (!row) return { state: "unknown", commit: null };
  const commit = (row[2] || "").match(/[0-9a-f]{7,40}/i)?.[0] || null;
  return { state: codexStatusToState(row[1]), commit };
}

/** Codex-status (tabelcelle eller code_review.status) -> pending|completed|failed. Ukendt = failed. */
export function codexStatusToState(status) {
  const s = String(status ?? "");
  if (/in[\s_-]*progress|running|queued|pending|started|reviewing/i.test(s)) return "pending";
  if (/completed|done|finished/i.test(s)) return "completed";
  return "failed";
}

/** code_review fra Codex' "codex-review-state:v1"-JSON, ellers null. */
export function parseCodexReviewState(body) {
  const m = String(body || "").match(/<!--\s*codex-review-state:v1\s+(\{.*?\})\s*-->/s);
  if (!m) return null;
  try {
    const cr = JSON.parse(m[1])?.code_review;
    const sha = typeof cr?.commit_sha === "string" && /^[0-9a-f]{7,40}$/i.test(cr.commit_sha) ? cr.commit_sha.toLowerCase() : null;
    return sha ? { commit: sha, status: cr.status ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * Codex' alvorsgrad paa et fund ("![P1 Badge](...)" i traadens foerste kommentar).
 * Ejer-beslutning 20/10: kun P0/P1 blokerer merge; P2/P3 samles i et opfoelgnings-issue.
 * Ukendt grad (ingen badge) taeller som blokerende, saa intet fund slipper igennem stille.
 * @returns {"P0"|"P1"|"P2"|"P3"|null}
 */
export function codexSeverity(body) {
  return String(body || "").match(/!\[(P[0-3]) Badge\]/)?.[1] || null;
}

// #7358 (CodeQL #383): fjern tags til teksten er stabil og derefter alle resterende
// vinkelparenteser, så indlejrede tags ("<<b>x>") ikke efterlader et tag.
function stripTags(text) {
  let out = String(text);
  for (let prev = null; prev !== out;) { prev = out; out = out.replace(/<[^<>]*>/g, ''); }
  return out.replace(/[<>]/g, '');
}

/** CodeRabbit's bot-authored severity header, metadata only; Codex policy is unchanged. */
export function codeRabbitSeverity(body) {
  const header = String(body || '').split(/\r?\n/).find(line => line.startsWith('**') && line.includes('** ·'));
  const severity = (header == null ? null : stripTags(header))?.match(/\b(Critical|Major|Minor|Trivial)\*\*/i)?.[1]?.toLowerCase();
  return ({critical:'P0',major:'P1',minor:'P2',trivial:'P3'})[severity] ?? null;
}
/** Blokerer et uloest Codex-fund merge? Kun P0, P1 og ukendt grad. */
export function isBlockingSeverity(severity) {
  return severity == null || severity === "P0" || severity === "P1";
}

/** Codex' rene kvittering (ingen fund) paa et review. */
export const CODEX_CLEAN_RE = /didn['’]t find any major issues/i;

/** "**Reviewed commit:** `fda8692284`" i en Codex-review-krop. */
export function parseCodexReviewedCommit(body) {
  return String(body || "").match(/reviewed commit:\**\s*`?([0-9a-f]{7,40})/i)?.[1]?.toLowerCase() || null;
}

/**
 * Codex-bevis taeller kun for PR'ens aktuelle HEAD (headSha): summary-kommentarens
 * commit eller review.commit / "Reviewed commit". En 👍-reaktion taeller IKKE:
 * den baerer ingen SHA, og et tidspunkt kan ikke bindes sikkert til HEAD
 * (committer-datoen er forfatter-styret). Codex' summary-kommentar opdateres
 * ogsaa ved et rent review og baerer HEAD-commit'et.
 * @param {{comments?: object[], reviews?: object[], threads?: object[], headSha?: string}} input
 *   comments: {author, body}; reviews: {author, body, commit}; threads: {author, isResolved}
 * @returns {{ok: boolean, state: string, unresolved: number, detail: string}}
 */
export function evaluateCodex({ comments = [], reviews = [], threads = [], headSha = null, independentlyVerifiedHead = false } = {}) {
  const isCodex = (x) => login(x.author) === CODEX_LOGIN;
  // Ejer 27/10: en uloest Codex-traad fra et AELDRE commit er forældet, naar Codex selv har
  // kvitteret rent ("Didn't find any major issues") paa HEAD OG en uafhaengig Claude-markoer
  // (clean/notes) gaelder HEAD. Saa skal ejeren aldrig klikke "Resolve" paa rettede fund.
  const codexCleanOnHead = [...comments, ...reviews].some((c) => isCodex(c) && CODEX_CLEAN_RE.test(String(c.body || ""))
    && shaMatchesHead(c.commit || parseCodexReviewedCommit(c.body), headSha));
  const superseded = (t) => independentlyVerifiedHead && codexCleanOnHead && Boolean(t.commit) && !shaMatchesHead(t.commit, headSha);
  const open = threads.filter((t) => isCodex(t) && !t.isResolved && !superseded(t));
  const unresolved = open.filter((t) => isBlockingSeverity(t.severity ?? codexSeverity(t.body))).length;
  const followUps = open.length - unresolved;
  const followUpNote = followUps > 0 ? ` (${followUps} P2/P3-fund blokerer ikke: saml dem i et opfoelgnings-issue)` : "";
  const summaries = comments.filter(isCodex).map((c) => parseCodexSummary(c.body)).filter((s) => s.state !== "unknown");
  const summary = summaries.find((s) => shaMatchesHead(s.commit, headSha));
  const staleCommit = summaries.find((s) => !shaMatchesHead(s.commit, headSha))?.commit || null;
  let state = summary ? summary.state : "missing";
  if (state !== "pending" && state !== "completed") {
    const reviewedHead = reviews.some((r) => isCodex(r) && shaMatchesHead(r.commit || parseCodexReviewedCommit(r.body), headSha));
    if (reviewedHead) state = "completed";
    else if (state === "missing" && (summaries.length > 0 || reviews.some(isCodex))) state = "stale";
  }
  if (unresolved > 0) {
    return { ok: false, state, unresolved, detail: `${unresolved} uloest(e) P0/P1-fund fra Codex: ret dem og marker traaden "Resolve conversation"${followUpNote}` };
  }
  if (state === "completed") {
    return { ok: true, state, unresolved, detail: `Codex-review gennemfoert for HEAD ${short(headSha)}, ingen uloeste P0/P1-fund${followUpNote}` };
  }
  if (state === "pending") return { ok: false, state, unresolved, detail: "Codex-review koerer stadig" };
  if (state === "stale") {
    return { ok: false, state, unresolved, detail: `Codex-review gaelder et aeldre commit${staleCommit ? ` (${short(staleCommit)})` : ""}, ikke HEAD ${short(headSha)}: kommenter \`@codex review\`` };
  }
  if (state === "failed") return { ok: false, state, unresolved, detail: "Codex-review fejlede: kommenter `@codex review` paa PR'en" };
  return { ok: false, state, unresolved, detail: "intet Codex-review endnu: marker PR'en ready, eller kommenter `@codex review`" };
}

// ── Claude ─────────────────────────────────────────────────────────────────

/**
 * Seneste Claude-review-markoer fra en betroet konto.
 * @param {Array<{author?: string, association?: string, body?: string, at?: string}>} items
 * @returns {{verdict: "clean"|"notes"|"blocking", sha: string|null, at: string|null}|null}
 */
export function findClaudeVerdict(items = []) {
  let best = null;
  for (const item of items) {
    if (!TRUSTED_ASSOCIATIONS.includes(String(item.association || "").toUpperCase())) continue;
    const m = String(item.body || "").match(CLAUDE_MARKER_RE);
    if (!m) continue;
    const at = item.at || null;
    if (!best || String(at || "") >= String(best.at || "")) {
      best = { verdict: m[1].toLowerCase(), sha: m[2] ? m[2].toLowerCase() : null, at };
    }
  }
  return best;
}

export function evaluateClaude(items, risk, headSha = null) {
  // Gaten er CI-gulvet (ejer 15/10: lav risiko = Codex). Ejer 16/10: rule 35 (d) er rettet,
  // saa lav risiko merges autonomt paa Codex + groen CI; opus-review kun paa hoejrisiko.
  if (risk.level !== "high") return { required: false, ok: true, verdict: null, detail: LOW_RISK_CLAUDE_DETAIL };
  const hint = "`node scripts/review-gate.mjs post-claude-review --pr N --verdict clean`";
  // Kun markoerer for HEAD taeller; en markoer uden sha= eller for et aeldre commit er foraeldet efter et push.
  const found = findClaudeVerdict(items.filter((i) => {
    const m = String(i.body || "").match(CLAUDE_MARKER_RE);
    return Boolean(m) && shaMatchesHead(m[2], headSha);
  }));
  if (!found) {
    const any = findClaudeVerdict(items);
    if (any) {
      return { required: true, ok: false, verdict: null, detail: `hoejrisiko: Claude-review-markoeren gaelder ${any.sha ? `commit ${short(any.sha)}` : "intet commit (sha= mangler)"}, ikke HEAD ${short(headSha)}: review det nye commit og skriv ny markoer (${hint})` };
    }
    return { required: true, ok: false, verdict: null, detail: `hoejrisiko: mangler Claude-review-markoer for HEAD ${short(headSha)} (${hint})` };
  }
  if (found.verdict === "blocking") return { required: true, ok: false, verdict: found.verdict, detail: "Claude-review har blokerende fund" };
  return { required: true, ok: true, verdict: found.verdict, detail: `Claude-review: ${found.verdict}${found.sha ? ` (commit ${found.sha.slice(0, 7)})` : ""}` };
}

/** Selve gaten. Input er normaliseret PR-data (se fetchPrData); bevis bindes til headSha. */
export function evaluateGate({ author, draft = false, files = [], changedFiles = null, labels = [], comments = [], reviews = [], threads = [], headSha = null }) {
  const risk = classifyRisk(files, labels, { changedFiles });
  if (EXEMPT_AUTHORS.includes(login(author))) {
    return { ok: true, risk, exempt: true, codex: null, claude: null, summary: `undtaget: ${author} (rule 35 c - CI + dependency-review er gaten)` };
  }
  if (draft) {
    return { ok: false, risk, exempt: false, codex: null, claude: null, summary: "draft: gaten evalueres naar PR'en er ready" };
  }
  const claude = evaluateClaude([...comments, ...reviews], risk, headSha);
  const claudeMarkerOnHead = findClaudeVerdict([...comments, ...reviews].filter((i) => {
    const m = String(i.body || "").match(CLAUDE_MARKER_RE);
    return Boolean(m) && shaMatchesHead(m[2], headSha);
  }));
  const independentlyVerifiedHead = claudeMarkerOnHead?.verdict === "clean" || claudeMarkerOnHead?.verdict === "notes";
  const codex = evaluateCodex({ comments, reviews, threads, headSha, independentlyVerifiedHead });
  const ok = codex.ok && claude.ok;
  const summary = `${ok ? "OK" : "BLOKERET"} (${risk.level === "high" ? "hoejrisiko" : "lav risiko"}): Codex - ${codex.detail}; Claude - ${claude.detail}`;
  return { ok, risk, exempt: false, codex, claude, summary };
}

/**
 * #8944 punkt 1: merge-koeens sidste vagt. Koeen evaluerer gaten LIVE lige foer merget (ikke kun
 * check-status, der kan vaere foraeldet mens en refresh venter i Actions-koeen) og kraever at
 * evalueringen gaelder praecis det hoved, koeen har pinnet. Fail-closed: ukendt/forkert hoved = nej.
 * @returns {{ok: boolean, headSha: string|null, reason: string}}
 */
export function mergeVerdict(result, headSha, expectedHead) {
  const head = String(headSha || "").toLowerCase();
  const expected = String(expectedHead || "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, headSha: null, reason: "review-gate: PR-hovedet kunne ikke laeses" };
  if (expected && head !== expected) {
    return { ok: false, headSha: head, reason: `review-gate: hovedet er ${short(head)}, ikke det pinnede ${short(expected)}` };
  }
  if (!result || result.ok !== true) {
    return { ok: false, headSha: head, reason: `review-gate roed paa HEAD ${short(head)}: ${result?.summary || "ingen evaluering"}` };
  }
  return { ok: true, headSha: head, reason: `review-gate groen paa HEAD ${short(head)} (${result.risk?.level === "high" ? "hoejrisiko: Codex + Claude" : result.exempt ? "undtaget" : "lav risiko: Codex"})` };
}

export function formatReport(result, pr) {
  const lines = [
    `## review-gate: ${result.ok ? "groen" : "roed"} (PR #${pr})`,
    "",
    `- Risiko: **${result.risk.level === "high" ? "hoej" : "lav"}**`,
    ...result.risk.reasons.slice(0, 15).map((r) => `  - ${r}`),
    ...(result.risk.reasons.length > 15 ? [`  - ... og ${result.risk.reasons.length - 15} flere`] : []),
  ];
  if (result.exempt || !result.codex) {
    lines.push(`- ${result.summary}`);
  } else {
    lines.push(`- Codex (alle PR'er): ${result.codex.ok ? "ok" : "mangler"} - ${result.codex.detail}`);
    lines.push(`- Claude (kun hoejrisiko): ${result.claude.ok ? "ok" : "mangler"} - ${result.claude.detail}`);
    lines.push("- CodeRabbit: valgfri bonus, aldrig et krav.");
  }
  return lines.join("\n");
}

export function buildClaudeMarkerComment(verdict, sha, note = "") {
  const v = String(verdict || "").toLowerCase();
  if (!["clean", "notes", "blocking"].includes(v)) throw new Error(`ukendt verdict "${verdict}" (clean|notes|blocking)`);
  const shaPart = sha && /^[0-9a-f]{7,40}$/i.test(sha) ? ` sha=${sha.toLowerCase()}` : "";
  const human = { clean: "ingen fund", notes: "bemaerkninger, intet blokerende", blocking: "BLOKERENDE fund" }[v];
  return [`<!-- claude-review: ${v}${shaPart} -->`, `**Claude-review:** ${human}${sha ? ` (commit \`${sha.slice(0, 7)}\`)` : ""}.`, note ? `\n${note}` : ""]
    .join("\n").trim();
}

// ── Escaped defects (maanedlig opfoelgning) ─────────────────────────────────

/** PR-numre fra "Indfoert af: #123" / "Introduced by #123" i issue-tekst. */
export function parseIntroducedBy(text) {
  const out = new Set();
  const re = /(?:indf(?:oe|ø)rt\s+af|introduced\s+by)\s*:?([^\n]*)/gi;
  for (const m of String(text || "").matchAll(re)) {
    for (const n of m[1].matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  }
  return [...out].sort((a, b) => a - b);
}

/** Hvilke reviewere saa PR'en, og hvor mange fund (traade) postede de. */
export function reviewersOnPr(pr) {
  const seen = { codex: 0, claude: 0, coderabbit: 0 };
  const touched = new Set();
  for (const t of pr.threads || []) {
    const l = login(t.author);
    if (l === CODEX_LOGIN) { seen.codex += 1; touched.add("codex"); }
    if (l === CODERABBIT_LOGIN) { seen.coderabbit += 1; touched.add("coderabbit"); }
  }
  for (const c of [...(pr.comments || []), ...(pr.reviews || [])]) {
    const l = login(c.author);
    if (l === CODEX_LOGIN) touched.add("codex");
    if (l === CODERABBIT_LOGIN) touched.add("coderabbit");
    const m = String(c.body || "").match(CLAUDE_MARKER_RE);
    if (m && TRUSTED_ASSOCIATIONS.includes(String(c.association || "").toUpperCase())) {
      touched.add("claude");
      if (m[1].toLowerCase() !== "clean") seen.claude += 1;
    }
  }
  return { touched: [...touched].sort(), findings: seen };
}

/**
 * @param {{prs: object[], escaped: Array<{issue: number, prs: number[]}>, introducing: object[]}} input
 * @returns {Record<string, {reviewedPrs: number, findings: number, missed: number, missedIssues: number[]}>}
 */
export function tallyReviewerStats({ prs = [], escaped = [], introducing = [] }) {
  const stats = {};
  for (const name of ["codex", "claude", "coderabbit"]) stats[name] = { reviewedPrs: 0, findings: 0, missed: 0, missedIssues: [] };
  for (const pr of prs) {
    const r = reviewersOnPr(pr);
    for (const name of r.touched) stats[name].reviewedPrs += 1;
    for (const [name, n] of Object.entries(r.findings)) stats[name].findings += n;
  }
  const byNumber = new Map([...introducing, ...prs].map((p) => [p.number, p]));
  for (const defect of escaped) {
    for (const prNumber of defect.prs) {
      const pr = byNumber.get(prNumber);
      if (!pr) continue;
      for (const name of reviewersOnPr(pr).touched) {
        stats[name].missed += 1;
        if (!stats[name].missedIssues.includes(defect.issue)) stats[name].missedIssues.push(defect.issue);
      }
    }
  }
  return stats;
}

export function formatEscapedReport({ since, until, stats, escaped, mergedCount }) {
  const lines = [
    `## Review-gate: escaped defects ${since} -> ${until}`,
    "",
    `Mergede PR'er i perioden: ${mergedCount}. Issues med label \`${ESCAPED_DEFECT_LABEL}\`: ${escaped.length}` +
      ` (heraf uden "Indfoert af #PR": ${escaped.filter((e) => e.prs.length === 0).length}).`,
    "",
    "| Reviewer | PR'er reviewet | Fund postet | Slap igennem (fejl paa PR den reviewede) |",
    "| --- | ---: | ---: | --- |",
  ];
  for (const [name, s] of Object.entries(stats)) {
    const issues = s.missedIssues.length ? ` (${s.missedIssues.map((n) => `#${n}`).join(", ")})` : "";
    lines.push(`| ${name} | ${s.reviewedPrs} | ${s.findings} | ${s.missed}${issues} |`);
  }
  return lines.join("\n");
}

// ── gh-lim (kun I/O) ───────────────────────────────────────────────────────

function gh(args, { input } = {}) {
  return execFileSync("gh", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}
function ghLines(path) {
  const out = gh(["api", "--paginate", path, "--jq", ".[] | tojson"]).trim();
  return out ? out.split(/\r?\n/).map((l) => JSON.parse(l)) : [];
}
function ghJson(args) {
  return JSON.parse(gh(args));
}

function fetchThreads(repo, pr) {
  const [owner, name] = repo.split("/");
  const threads = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const q = `query($o:String!,$n:String!,$pr:Int!,$c:String){repository(owner:$o,name:$n){pullRequest(number:$pr){reviewThreads(first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{isResolved comments(first:1){nodes{author{login} body pullRequestReview{databaseId} originalCommit{oid}}}}}}}}`;
    const args = ["api", "graphql", "-f", `query=${q}`, "-f", `o=${owner}`, "-f", `n=${name}`, "-F", `pr=${pr}`];
    if (cursor) args.push("-f", `c=${cursor}`);
    const conn = ghJson(args).data.repository.pullRequest.reviewThreads;
    for (const t of conn.nodes) threads.push({ isResolved: t.isResolved, author: t.comments.nodes[0]?.author?.login || "", severity: codexSeverity(t.comments.nodes[0]?.body), reviewId: t.comments.nodes[0]?.pullRequestReview?.databaseId ?? null, rabbitSeverity: login(t.comments.nodes[0]?.author?.login) === CODERABBIT_LOGIN ? codeRabbitSeverity(t.comments.nodes[0]?.body) : null, commit: t.comments.nodes[0]?.originalCommit?.oid?.toLowerCase() || null });
    if (!conn.pageInfo.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  return threads;
}

export function fetchPrData(repo, pr) {
  const meta = ghJson(["api", `repos/${repo}/pulls/${pr}`]);
  const files = ghLines(`repos/${repo}/pulls/${pr}/files?per_page=100`).map((f) => f.filename);
  const comments = ghLines(`repos/${repo}/issues/${pr}/comments?per_page=100`)
    .map((c) => ({ author: c.user?.login, authorType: c.user?.type, association: c.author_association, body: c.body, at: c.updated_at || c.created_at }));
  const reviews = ghLines(`repos/${repo}/pulls/${pr}/reviews?per_page=100`)
    .map((r) => ({ author: r.user?.login, association: r.author_association, body: r.body, at: r.submitted_at, commit: r.commit_id }));
  return {
    number: pr,
    author: meta.user?.login,
    draft: Boolean(meta.draft),
    headSha: meta.head?.sha,
    labels: (meta.labels || []).map((l) => l.name),
    files, changedFiles: Number.isInteger(meta.changed_files) ? meta.changed_files : null, comments, reviews,
    threads: fetchThreads(repo, pr),
  };
}

// ── Gate-status paa PR'ens HEAD (#9055: workflow_run i stedet for pull_request_target) ──
//
// Tillidsmodel (se ogsaa headeren i .github/workflows/review-gate.yml):
//   - Gaten skriver en COMMIT-STATUS med context `review-gate` paa PR'ens HEAD. Status-API'et
//     binder ikke statussen til den koersel der skrev den, saa statussen alene beviser intet:
//     enhver workflow med `statuses: write` (fx en PR-styret pull_request-workflow paa en
//     samme-repo-branch) kunne skrive samme context.
//   - Derfor regnes en GROEN status kun som groen, naar den kan efterproeves: skrevet af
//     github-actions[bot], target_url peger paa en koersel af .github/workflows/review-gate.yml i
//     dette repo, koerslens event er et af dem hvor YAML'en ALTID kommer fra main (workflow_run,
//     schedule, issue_comment; workflow_dispatch kun paa main), og koerslen har et afsluttet,
//     groent job med navnet gateJobName(PR, HEAD). Jobnavnet saettes af mains YAML fra
//     resolve-jobbets output, og gate-jobbet ender kun groent naar det selv skrev `success` for
//     praecis det PR-nummer og den SHA.
//   - Roed og afventende status kraever ingen bevis: de kan kun blokere.
//   - Rest-risiko: en konto med skriveadgang kan gen-poste en AELDRE, aegte groen dom for samme
//     PR+HEAD. Merge-koeen evaluerer derfor stadig gaten live lige foer merget (merge-check, #8944).

/** Context-navnet paa commit-statussen (= check-navnet i `gh pr checks`). */
export const GATE_CONTEXT = "review-gate";
/** Sti til gate-workflowen; koersler herfra er de eneste der kan certificere en groen status. */
export const GATE_WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
/** Events hvor GitHub altid bruger default-branchens YAML. */
export const TRUSTED_GATE_EVENTS = Object.freeze(["workflow_run", "schedule", "issue_comment"]);
/** Markoer paa en raekke der er efterproevet af readTrustedGateStatus (aldrig et GitHub-event-navn). */
export const TRUSTED_GATE_EVENT = "review-gate-status-verified";
export const ACTIONS_BOT = "github-actions[bot]";
const SHA40_RE = /^[0-9a-f]{40}$/;

/** Gate-jobbets navn i en koersel: binder dommen til PR-nummer OG HEAD-SHA. */
export const gateJobName = (pr, sha) => `review-gate PR#${Number(pr)} ${String(sha).toLowerCase()}`;

/** Commit-status-payload for en dom. Beskrivelsen er max 140 tegn (GitHub-graense). */
export function gateStatusPayload(result, { pr, runUrl, pending = false }) {
  const state = pending ? "pending" : result?.ok ? "success" : "failure";
  const text = pending ? `PR#${Number(pr)}: evaluerer` : `PR#${Number(pr)}: ${result?.summary || "ingen evaluering"}`;
  const description = text.length > 140 ? `${text.slice(0, 139)}…` : text;
  return { state, context: GATE_CONTEXT, description, target_url: runUrl };
}

/** Nyeste `review-gate`-status paa et commit (GitHub lister nyeste foerst; id bryder uafgjort). */
export function pickGateStatus(statuses = []) {
  const rank = (s) => `${String(s.created_at || s.updated_at || "")}|${String(s.id ?? "").padStart(20, "0")}`;
  return statuses.filter((s) => s?.context === GATE_CONTEXT).sort((a, b) => rank(b).localeCompare(rank(a)))[0] || null;
}

/** Koersels-id fra en status' target_url, kun for dette repo. */
export function gateRunIdFromUrl(url, repo) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/attempts\/\d+)?\/?$/i.exec(String(url || ""));
  return m && m[1].toLowerCase() === String(repo).toLowerCase() ? Number(m[2]) : null;
}

/**
 * Er koerslen en betroet gate-koersel (YAML fra main)? workflow_dispatch kan startes paa en
 * vilkaarlig ref med den refs YAML. Den taeller kun paa default-branchen OG naar koerslens commit
 * er paa default-branchen (dispatchOnDefault, maalt via compare-API'et): et tag der hedder
 * "main" paa et commit uden for main giver ogsaa head_branch "main" (review-fund #9055).
 */
export function isTrustedGateRun(run, { repo, defaultBranch = "main", dispatchOnDefault = false } = {}) {
  if (!run) return false;
  if (String(run.repository?.full_name || "").toLowerCase() !== String(repo).toLowerCase()) return false;
  if (String(run.path || "").split("@")[0] !== GATE_WORKFLOW_PATH) return false;
  if (TRUSTED_GATE_EVENTS.includes(run.event)) return true;
  return run.event === "workflow_dispatch" && run.head_branch === defaultBranch && dispatchOnDefault === true;
}

/**
 * Efterproev den nyeste gate-status paa HEAD (ren funktion; I/O i readTrustedGateStatus).
 * @returns {{bucket: "pass"|"fail"|"pending", reason: string}|null} null = ingen status.
 */
export function verifyGateStatus({ status, run, jobs = [], pr, headSha, repo, defaultBranch = "main", dispatchOnDefault = false }) {
  if (!status) return null;
  if (status.state === "pending") return { bucket: "pending", reason: "review-gate afventer" };
  if (status.state !== "success") return { bucket: "fail", reason: `review-gate roed: ${status.description || status.state}` };
  const untrusted = (why) => ({ bucket: "fail", reason: `review-gate-status ikke betroet (${why})` });
  if (status.creator?.login !== ACTIONS_BOT) return untrusted(`skrevet af ${status.creator?.login || "ukendt"}`);
  if (!SHA40_RE.test(String(headSha || "").toLowerCase())) return untrusted("ukendt HEAD");
  const runId = gateRunIdFromUrl(status.target_url, repo);
  if (!runId || Number(run?.id) !== runId) return untrusted("peger ikke paa en gate-koersel");
  if (!isTrustedGateRun(run, { repo, defaultBranch, dispatchOnDefault })) return untrusted(`koersel ${runId} er ikke mains gate-workflow`);
  const name = gateJobName(pr, headSha);
  const job = jobs.find((j) => j?.name === name);
  if (!job) return untrusted(`koersel ${runId} evaluerede ikke PR#${Number(pr)} paa HEAD`);
  if (job.status !== "completed") return { bucket: "pending", reason: "review-gate afventer" };
  if (job.conclusion !== "success") return untrusted(`gate-jobbet i koersel ${runId} er ${job.conclusion}`);
  return { bucket: "pass", reason: "review-gate groen" };
}

function pagesOf(value, key) {
  if (!Array.isArray(value) || !value.length) throw new Error("GitHub returned an incomplete review-gate response");
  return value.flatMap((page) => {
    const rows = key ? page?.[key] : page;
    if (!Array.isArray(rows)) throw new Error("GitHub returned an incomplete review-gate response");
    return rows;
  });
}

/**
 * Laes og efterproev review-gaten paa PR'ens HEAD. `json(args)` koerer `gh` og parser JSON.
 * Returnerer en check-raekke ({name, event: TRUSTED_GATE_EVENT, bucket, ...}) eller null (ingen status).
 */
export function readTrustedGateStatus({ json, repo, pr, headSha }) {
  const head = String(headSha || "").toLowerCase();
  if (!SHA40_RE.test(head)) throw new Error("Missing PR head for review-gate lookup");
  const statuses = pagesOf(json(["api", "--paginate", "--slurp", `repos/${repo}/commits/${head}/statuses?per_page=100`]));
  const status = pickGateStatus(statuses);
  if (!status) return null;
  let run = null;
  let jobs = [];
  let defaultBranch = "main";
  let dispatchOnDefault = false;
  const runId = status.state === "success" ? gateRunIdFromUrl(status.target_url, repo) : null;
  if (runId) {
    run = json(["api", `repos/${repo}/actions/runs/${runId}`]);
    if (run?.event === "workflow_dispatch" && SHA40_RE.test(String(run.head_sha || ""))) {
      defaultBranch = json(["api", `repos/${repo}`])?.default_branch || "main";
      // identical/behind = koerslens commit er paa default-branchen (YAML'en har vaeret paa main).
      const cmp = json(["api", `repos/${repo}/compare/${defaultBranch}...${run.head_sha}`]);
      dispatchOnDefault = cmp?.status === "identical" || cmp?.status === "behind";
    }
    if (isTrustedGateRun(run, { repo, defaultBranch, dispatchOnDefault })) {
      jobs = pagesOf(json(["api", "--paginate", "--slurp", `repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`]), "jobs");
    }
  }
  const verdict = verifyGateStatus({ status, run, jobs, pr, headSha: head, repo, defaultBranch, dispatchOnDefault });
  return { name: GATE_CONTEXT, event: TRUSTED_GATE_EVENT, bucket: verdict.bucket, reason: verdict.reason,
    startedAt: status.created_at || null, link: status.target_url || "" };
}

/**
 * Skal en planlagt refresh skrive en ny status? Kun naar der ingen gate-status er, den afventer,
 * eller dens udfald ikke laengere matcher en frisk evaluering (spar runner-tid og stoej).
 */
export function needsRefresh(status, freshOk) {
  if (!status) return { refresh: true, why: "ingen review-gate-status paa HEAD" };
  if (status.state === "pending") return { refresh: true, why: "status afventer" };
  const wasOk = status.state === "success";
  if (wasOk === freshOk) return { refresh: false, why: `uaendret (${freshOk ? "groen" : "roed"})` };
  return { refresh: true, why: freshOk ? "nu groen" : "nu roed" };
}

/** Kan PR'en evalueres nu? Kun aabne, ready PR'er i dette repo paa netop den SHA (hvis givet). */
export function gateTargetFor(pull, { repo, sha = null } = {}) {
  if (!pull || pull.state !== "open" || pull.draft) return null;
  if (String(pull.base?.repo?.full_name || repo).toLowerCase() !== String(repo).toLowerCase()) return null;
  const head = String(pull.head?.sha || "").toLowerCase();
  if (!SHA40_RE.test(head)) return null;
  if (sha && head !== String(sha).toLowerCase()) return null; // HEAD er flyttet: nyere signal tager den.
  return { pr: Number(pull.number), sha: head };
}

/** Unikke maal, sorteret paa PR-nummer (matrix-input). */
export function uniqueTargets(targets = []) {
  const byPr = new Map();
  for (const t of targets) if (t && Number.isInteger(t.pr) && t.pr > 0) byPr.set(t.pr, t);
  return [...byPr.values()].sort((a, b) => a.pr - b.pr);
}

/** Kandidat-PR-numre fra en workflow_run-payload (pull_requests kan vaere tom, fx fork-PR'er). */
export function workflowRunPrNumbers(workflowRun) {
  return [...new Set((workflowRun?.pull_requests || []).map((p) => Number(p?.number)).filter((n) => Number.isInteger(n) && n > 0))];
}

/** Workflowen hvis afslutning starter gaten (navnet staar ogsaa i review-gate.yml's workflow_run). */
export const SIGNAL_WORKFLOW_NAME = "Review gate signal";

function readEventPayload() {
  const path = process.env.GITHUB_EVENT_PATH;
  return path ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/** Den efterproevede gate-status paa HEAD som {state}, eller null (review-fund #9055: aldrig raa status). */
function verifiedGateStateOn(repo, pr, sha) {
  const row = readTrustedGateStatus({ json: ghJson, repo, pr, headSha: sha });
  if (!row) return null;
  return { state: row.bucket === "pass" ? "success" : row.bucket === "pending" ? "pending" : "failure" };
}

/** Alle aabne, ready PR'er hvis gate-status skal skrives paa ny (planlagt/manuel refresh). */
function staleTargets(repo) {
  const out = [];
  for (const pull of ghLines(`repos/${repo}/pulls?state=open&per_page=100`)) {
    const target = gateTargetFor(pull, { repo });
    if (!target) continue;
    let status = null;
    try {
      status = verifiedGateStateOn(repo, target.pr, target.sha);
    } catch (err) {
      // Een ulaeselig PR (slettet koersel, API-fejl) maa ikke stoppe refresh af de andre: skriv den paa ny.
      console.error(`#${target.pr}: status kunne ikke efterproeves (${String(err.message).split(/\r?\n/)[0]})`);
    }
    const fresh = evaluateGate(fetchPrData(repo, target.pr));
    const decision = needsRefresh(status, fresh.ok);
    console.error(`#${target.pr}: ${decision.refresh ? "skrives" : "springes over"} (${decision.why})`);
    if (decision.refresh) out.push(target);
  }
  return out;
}

/** Hvilke (PR, HEAD) skal gate-jobbet evaluere for dette event? */
function resolveTargets(repo, eventName, payload) {
  if (eventName === "workflow_run") {
    const run = payload.workflow_run || {};
    const sha = String(run.head_sha || "").toLowerCase();
    if (!SHA40_RE.test(sha)) return [];
    let numbers = workflowRunPrNumbers(run);
    if (!numbers.length) numbers = ghLines(`repos/${repo}/commits/${sha}/pulls?per_page=100`).map((p) => Number(p.number));
    if (!numbers.length) {
      // Fork-PR'er: commit-opslaget kender ikke altid PR'en; find den paa HEAD-SHA blandt aabne PR'er.
      numbers = ghLines(`repos/${repo}/pulls?state=open&per_page=100`)
        .filter((p) => String(p.head?.sha || "").toLowerCase() === sha).map((p) => Number(p.number));
    }
    return uniqueTargets(numbers.map((n) => gateTargetFor(ghJson(["api", `repos/${repo}/pulls/${n}`]), { repo, sha })));
  }
  if (eventName === "issue_comment") {
    const n = Number(payload.issue?.number);
    if (!payload.issue?.pull_request || !Number.isInteger(n)) return [];
    return uniqueTargets([gateTargetFor(ghJson(["api", `repos/${repo}/pulls/${n}`]), { repo })]);
  }
  if (eventName === "workflow_dispatch" && /^\d+$/.test(String(payload.inputs?.pr || "").trim())) {
    return uniqueTargets([gateTargetFor(ghJson(["api", `repos/${repo}/pulls/${Number(payload.inputs.pr)}`]), { repo })]);
  }
  if (eventName === "schedule" || eventName === "workflow_dispatch") return uniqueTargets(staleTargets(repo));
  return [];
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function writeSummary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function isoDate(d) { return d.toISOString().slice(0, 10); }

// Een GraphQL-soegning pr. 25 PR'er (REST pr. PR ville sprenge GITHUB_TOKEN's timekvote).
const PR_REVIEW_FIELDS = "number comments(last:100){nodes{author{login} authorAssociation body}} " +
  "reviews(last:100){nodes{author{login} authorAssociation body}} " +
  "reviewThreads(first:100){nodes{isResolved comments(first:1){nodes{author{login}}}}}";

function toReviewShape(node) {
  const items = (conn) => (conn?.nodes || []).map((c) => ({ author: c.author?.login || "", association: c.authorAssociation, body: c.body }));
  return {
    number: node.number,
    comments: items(node.comments),
    reviews: items(node.reviews),
    threads: (node.reviewThreads?.nodes || []).map((t) => ({ isResolved: t.isResolved, author: t.comments.nodes[0]?.author?.login || "" })),
  };
}

function searchPrsForReport(searchQuery) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 40; page += 1) {
    const q = `query($q:String!,$c:String){search(query:$q,type:ISSUE,first:25,after:$c){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${PR_REVIEW_FIELDS}}}}}`;
    const args = ["api", "graphql", "-f", `query=${q}`, "-f", `q=${searchQuery}`];
    if (cursor) args.push("-f", `c=${cursor}`);
    const conn = ghJson(args).data.search;
    for (const node of conn.nodes) if (node && node.number) out.push(toReviewShape(node));
    if (!conn.pageInfo.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  return out;
}

function escapedReport(repo, since, until) {
  const escapedIssues = ghJson(["issue", "list", "--repo", repo, "--label", ESCAPED_DEFECT_LABEL, "--state", "all", "--limit", "200",
    "--search", `created:${since}..${until}`, "--json", "number,body,comments"]);
  const escaped = escapedIssues.map((i) => ({
    issue: i.number,
    prs: parseIntroducedBy([i.body, ...(i.comments || []).map((c) => c.body)].join("\n")),
  }));
  const prs = searchPrsForReport(`repo:${repo} is:pr is:merged merged:${since}..${until}`);
  const have = new Set(prs.map((p) => p.number));
  const missing = [...new Set(escaped.flatMap((e) => e.prs))].filter((n) => !have.has(n));
  const introducing = [];
  const [owner, name] = repo.split("/");
  for (let i = 0; i < missing.length; i += 10) {
    const chunk = missing.slice(i, i + 10);
    const fields = chunk.map((n) => `p${n}:pullRequest(number:${Number(n)}){${PR_REVIEW_FIELDS}}`).join(" ");
    const q = `query($o:String!,$n:String!){repository(owner:$o,name:$n){${fields}}}`;
    let repoData = {};
    try {
      repoData = ghJson(["api", "graphql", "-f", `query=${q}`, "-f", `o=${owner}`, "-f", `n=${name}`]).data.repository || {};
    } catch (err) {
      console.error(`escaped-report: kunne ikke hente ${chunk.map((n) => `#${n}`).join(" ")} (${String(err.message).split("\n")[0]})`);
    }
    for (const node of Object.values(repoData)) if (node && node.number) introducing.push(toReviewShape(node));
  }
  const stats = tallyReviewerStats({ prs, escaped, introducing });
  return formatEscapedReport({ since, until, stats, escaped, mergedCount: prs.length });
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  const repo = typeof args.repo === "string" ? args.repo : process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
  const pr = Number(args.pr);

  if (cmd === "evaluate") {
    if (!Number.isInteger(pr) || pr <= 0) { console.error("--pr <N> kraeves"); return 2; }
    const data = fetchPrData(repo, pr);
    const result = evaluateGate(data);
    const report = formatReport(result, pr);
    console.log(report);
    writeSummary(report);
    if (args.json) console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }

  if (cmd === "merge-check") {
    // #8944: read-only, koeres af scripts/merge-queue.ps1 foer hver merge. Een JSON-linje paa stdout.
    if (!Number.isInteger(pr) || pr <= 0) { console.error("--pr <N> kraeves"); return 2; }
    const data = fetchPrData(repo, pr);
    const verdict = mergeVerdict(evaluateGate(data), data.headSha, typeof args.head === "string" ? args.head : "");
    console.log(JSON.stringify(verdict));
    return verdict.ok ? 0 : 1;
  }

  if (cmd === "post-claude-review") {
    if (!Number.isInteger(pr) || pr <= 0) { console.error("--pr <N> kraeves"); return 2; }
    const head = ghJson(["api", `repos/${repo}/pulls/${pr}`]).head.sha;
    // #7658 (Codex P2): --expect-sha binder markoeren til det reviewede commit; flyttet HEAD = ingen markoer.
    if (typeof args["expect-sha"] === "string" && !shaMatchesHead(args["expect-sha"], head)) {
      console.error(`HEAD er ${String(head).slice(0, 7)}, ikke det reviewede ${args["expect-sha"].slice(0, 7)}: review det nye commit foer markoeren skrives.`);
      return 3;
    }
    const body = buildClaudeMarkerComment(args.verdict, head, typeof args.note === "string" ? args.note : "");
    gh(["pr", "comment", String(pr), "--repo", repo, "--body-file", "-"], { input: body });
    console.log(`Claude-review-markoer (${args.verdict}) skrevet paa #${pr}. Gaten genkoeres af workflowet.`);
    return 0;
  }

  if (cmd === "targets") {
    // CI (review-gate.yml, resolve-jobbet): skriver targets=<JSON> til GITHUB_OUTPUT (matrix-input).
    const targets = resolveTargets(repo, process.env.GITHUB_EVENT_NAME || "", readEventPayload());
    const line = `targets=${JSON.stringify(targets)}`;
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}
`);
    console.log(line);
    return 0;
  }

  if (cmd === "gate") {
    // CI (review-gate.yml, gate-jobbet `review-gate PR#N <sha>`): evaluer og skriv status paa HEAD.
    // Exit 0 KUN naar `success` er skrevet for praecis denne PR og SHA (bindingen i verifyGateStatus).
    const head = String(args.head || "").toLowerCase();
    if (!Number.isInteger(pr) || pr <= 0 || !SHA40_RE.test(head)) { console.error("--pr <N> og --head <sha> kraeves"); return 2; }
    const runId = process.env.GITHUB_RUN_ID;
    if (!/^\d+$/.test(String(runId || ""))) { console.error("gate koerer kun i GitHub Actions (GITHUB_RUN_ID mangler)"); return 2; }
    const runUrl = `https://github.com/${repo}/actions/runs/${runId}`;
    const post = (payload) => gh(["api", "-X", "POST", `repos/${repo}/statuses/${head}`, "--input", "-"], { input: JSON.stringify(payload) });
    if (args.pending) post(gateStatusPayload(null, { pr, runUrl, pending: true }));
    const data = fetchPrData(repo, pr);
    if (String(data.headSha || "").toLowerCase() !== head) {
      console.log(`#${pr}: HEAD er flyttet til ${short(data.headSha)}; en nyere koersel evaluerer det (ingen dom paa ${short(head)}).`);
      return 1;
    }
    if (data.draft) { console.log(`#${pr}: kladde; gaten evalueres naar PR'en er ready.`); return 1; }
    const result = evaluateGate(data);
    const report = formatReport(result, pr);
    console.log(report);
    writeSummary(report);
    post(gateStatusPayload(result, { pr, runUrl }));
    return result.ok ? 0 : 1;
  }

  if (cmd === "refresh") {
    // Lokalt: bed mains workflow om at skrive gaten paa ny (samme vej som den planlagte refresh).
    const ref = ghJson(["api", `repos/${repo}`]).default_branch || "main";
    const wf = ["workflow", "run", WORKFLOW_FILE, "--repo", repo, "--ref", ref];
    if (Number.isInteger(pr) && pr > 0) wf.push("-f", `pr=${pr}`);
    gh(wf);
    console.log(`review-gate.yml startet paa ${ref}${Number.isInteger(pr) && pr > 0 ? ` for #${pr}` : " (alle aabne ready PR'er)"}.`);
    return 0;
  }

  if (cmd === "escaped-report") {
    const now = new Date();
    // Default: hele forrige maaned (koeres den 1.: fra den 1. i forrige maaned til i gaar).
    const until = typeof args.until === "string" ? args.until : isoDate(new Date(now.getTime() - 24 * 3600 * 1000));
    const since = typeof args.since === "string" ? args.since : isoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
    const report = escapedReport(repo, since, until);
    console.log(report);
    writeSummary(report);
    return 0;
  }

  console.error("Brug: review-gate.mjs evaluate|merge-check|post-claude-review|refresh|targets|gate|escaped-report [--pr N] (se filens header)");
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`review-gate: ${err.stderr || err.message}`);
    process.exitCode = 1;
  }
}
