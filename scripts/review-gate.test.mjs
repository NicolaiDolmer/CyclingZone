import { evaluateCodeRabbitNight } from './lib/review-coderabbit-night.mjs';
// node --test scripts/review-gate.test.mjs  (#6654)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  classifyFile,
  isTestFile,
  classifyRisk,
  parseCodexSummary,
  evaluateCodex,
  findClaudeVerdict,
  evaluateClaude,
  evaluateGate,
  formatReport,
  buildClaudeMarkerComment,
  parseIntroducedBy,
  reviewersOnPr,
  tallyReviewerStats,
  formatEscapedReport,
  shaMatchesHead,
  parseCodexReviewedCommit,
  parseCodexReviewState,
  codexStatusToState,
  codeRabbitSeverity,
  filesTruncated,
  mergeVerdict,
  CODEX_SUMMARY_MARKER,
  gateJobName,
  gateStatusPayload,
  pickGateStatus,
  gateRunIdFromUrl,
  isTrustedGateRun,
  verifyGateStatus,
  readTrustedGateStatus,
  needsRefresh,
  gateTargetFor,
  uniqueTargets,
  workflowRunPrNumbers,
  GATE_CONTEXT,
  TRUSTED_GATE_EVENT,
  SIGNAL_WORKFLOW_NAME,
} from "./review-gate.mjs";

const CODEX = "chatgpt-codex-connector[bot]";
const HEAD = "b1f0c58e2d4c6a8b0c2e4f6a8b0c2d4e6f8a0b2c";
const OLD = "512c930aa1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";

function summary(status, commit = "b1f0c58") {
  return [
    CODEX_SUMMARY_MARKER,
    "",
    "## Codex Review Summary",
    "",
    "| Review | Status | Commit | Review trigger |",
    "| --- | --- | --- | --- |",
    `| 📝 **Code Review** | ${status} | \`${commit}\` | Draft marked ready |`,
    "",
    "<details> <summary>About</summary></details>",
  ].join("\n");
}
const codexDone = { author: CODEX, association: "NONE", body: summary("✅ **Completed** <relative-time>x</relative-time>"), at: "2026-10-15T10:00:00Z" };
const marker = (verdict, at = "2026-10-15T11:00:00Z", association = "OWNER", sha = HEAD.slice(0, 7)) =>
  ({ author: "owner", association, body: `<!-- claude-review: ${verdict}${sha ? ` sha=${sha}` : ""} -->\n**Claude-review**`, at });

// ── classifyFile / classifyRisk ──

test("classifyFile: motor, database, workflows, penge og auth er hoejrisiko", () => {
  assert.equal(classifyFile("backend/lib/engine/v4/mechanics/lateAttack.ts"), "motor");
  assert.equal(classifyFile("database/2026-10-14-x.sql"), "database");
  assert.equal(classifyFile(".github/workflows/ci.yml"), "workflow");
  assert.equal(classifyFile("backend/lib/economyEngine.js"), "penge");
  assert.equal(classifyFile("backend/lib/prizePayoutEngine.js"), "penge");
  assert.equal(classifyFile("backend/lib/loanEngine.js"), "penge");
  assert.equal(classifyFile("backend/scripts/salaryUnifyRecompute.js"), "penge");
  assert.equal(classifyFile("backend/lib/authTokenVerification.js"), "auth");
  assert.equal(classifyFile("backend/routes/adminRoadmap.js"), "auth");
  assert.equal(classifyFile("frontend/src/lib/getAuthedUser.js"), "auth");
  assert.equal(classifyFile(".gitleaks.toml"), "sikkerhed");
});

// Kerne-motor og penge uden for backend/lib/engine/ (review-fund paa #6657):
// filerne der foer gled igennem som lav risiko.
const CORE_MOTOR_MONEY = Object.freeze({
  "backend/lib/raceSimulator.js": "motor",
  "backend/lib/raceEngineV4Bridge.js": "motor",
  "backend/lib/raceEngineFlag.js": "motor",
  "backend/lib/raceFinalizeState.js": "motor",
  "backend/lib/raceFinalizeWatch.js": "motor",
  "backend/lib/stageResultRpc.js": "motor",
  "backend/lib/availableBalance.js": "penge",
  "backend/lib/balanceRpc.js": "penge",
  "backend/lib/poolBalance.js": "penge",
  "backend/lib/transferExecution.js": "penge",
  "backend/lib/contractExpiryRelease.js": "penge",
  "backend/lib/sponsorContractsService.js": "penge",
  "backend/cron.js": "cron",
  "backend/routes/api.js": "api",
});

test("classifyFile: kerne-motor, penge, cron og routes er hoejrisiko", () => {
  for (const [f, reason] of Object.entries(CORE_MOTOR_MONEY)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("backend/lib/someWriteRpc.js"), "database");
  assert.equal(classifyFile("backend/lib/stageScheduler.js"), "motor");
  assert.equal(classifyFile("backend/lib/weeklyScheduler.js"), "cron");
  assert.equal(classifyFile("backend/routes/rankings.ts"), "api");
  assert.equal(classifyFile("backend/api/featureFlagsApi.js"), "api");
  assert.equal(classifyFile("backend/server.js"), "api");
  assert.equal(classifyFile("backend/routes/raceSelectionBulk.routes.test.js"), null, "route-tests er stadig tests");
  assert.equal(classifyFile("backend/cron.test.js"), null);
});

// Betaling/abonnement og webhooks (Codex-fund paa #6657): rigtige penge og
// signaturtjek gled igennem som lav risiko.
const BILLING_WEBHOOK = Object.freeze({
  "backend/lib/billingCheckout.js": "betaling",
  "backend/lib/billingPortal.js": "betaling",
  "backend/lib/aluntaWebhook.js": "betaling",
  "backend/lib/alunta.js": "betaling",
  "backend/lib/aluntaSubscriptionReconcile.js": "betaling",
  "backend/lib/subscriptionPlanInterval.js": "betaling",
  "backend/lib/entitlement.js": "betaling",
  "backend/scripts/reconcileAluntaSubscriptions.js": "betaling",
  "backend/lib/wageDeductionSweep.js": "penge",
  "backend/lib/resendWebhook.js": "sikkerhed",
  "backend/lib/opsWebhook.js": "sikkerhed",
});

test("classifyFile: betaling, abonnement og webhooks er hoejrisiko", () => {
  for (const [f, reason] of Object.entries(BILLING_WEBHOOK)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("backend/lib/billingCheckout.test.js"), null, "tests er stadig tests");
  assert.equal(classifyFile("frontend/src/pages/BillingPage.jsx"), null, "UI om betaling er ikke betalingskode");
});

// Codex-fund paa #6657 (runde 3): rytter-vaerdi-opdatering og ejer-allowlisten
// gled igennem som lav risiko.
const VALUE_OWNER_GATE = Object.freeze({
  "backend/lib/riderValueRefresh.js": "penge",
  "backend/lib/sundayValueSweep.js": "penge",
  "backend/lib/marketValueLevelCorrectionGate.js": "penge",
  "backend/lib/riderValuesBulkWriteFlag.js": "penge",
  "backend/lib/ownerGate.js": "auth",
});

test("classifyFile: rytter-vaerdi er penge, ownerGate er auth", () => {
  for (const [f, reason] of Object.entries(VALUE_OWNER_GATE)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("backend/lib/riderValueRefresh.test.js"), null, "tests er stadig tests");
  assert.equal(classifyFile("backend/lib/ownerGate.test.js"), null);
  assert.equal(classifyFile("frontend/src/components/RiderValueChart.jsx"), null, "UI om vaerdi er ikke oekonomikode");
});

// Codex-fund paa #6657 (runde 4): gaten selv og CORS/rate-limit gled igennem
// som lav risiko.
const GATE_SECURITY = Object.freeze({
  "scripts/review-gate.mjs": "review-gate",
  ".coderabbit.yaml": "review-gate",
  "scripts/merge-queue.ps1": "review-gate",
  "scripts/lib/league-check.ps1": "review-gate",
  ".github/workflows/review-gate.yml": "workflow",
  "backend/lib/corsOrigin.js": "sikkerhed",
  "backend/lib/rateLimiters.js": "sikkerhed",
  "backend/lib/discordDmRateGuard.js": "sikkerhed",
});

test("classifyFile: review-gaten selv og CORS/rate-limit er hoejrisiko", () => {
  for (const [f, reason] of Object.entries(GATE_SECURITY)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("scripts/review-gate.test.mjs"), null, "tests er stadig tests");
  assert.equal(classifyFile("backend/lib/corsOrigin.test.js"), null);
  assert.equal(classifyFile("backend/lib/rateLimiters.test.js"), null);
  assert.equal(classifyFile("scripts/test-league-check.ps1"), null, "test-scriptet aendrer ingen haandhaevelse");
  assert.equal(classifyFile("docs/review-gate-notes.md"), null);
  assert.equal(classifyRisk(["scripts/review-gate.mjs"]).level, "high");
});

// Codex-fund paa #6657 (runde 5): afmeldings-routen har intet session-login; det
// signerede token er eneste adgangskontrol foer service-role-skrivningen.
test("classifyFile: afmeldings-linket (emailUnsub*) er auth", () => {
  assert.equal(classifyFile("backend/lib/emailUnsubRoute.js"), "auth");
  assert.equal(classifyFile("backend/lib/emailUnsubToken.js"), "auth");
  assert.equal(classifyFile("backend/lib/emailUnsubUrl.js"), "auth");
  assert.equal(classifyFile("frontend/src/lib/unsubscribeLink.js"), "auth");
  assert.equal(classifyFile("backend/lib/emailUnsubRoute.test.js"), null, "tests er stadig tests");
  assert.equal(classifyRisk(["backend/lib/emailUnsubRoute.js"]).level, "high");
});

// Codex-fund paa #6657 (runde 6): Supabase-klienten (login/session/Bearer-header),
// route-handlerne bag routes/api.js, facilitetskoeb og CI-vagt-scripts gled
// igennem som lav risiko.
const ROUND6 = Object.freeze({
  "frontend/src/lib/supabase.ts": "auth",
  "backend/lib/facilityService.js": "penge",
  "backend/lib/facilityEngine.js": "penge",
  "backend/lib/facilityRoutesHandlers.js": "penge",
  "backend/lib/staffOverviewHandlers.js": "api",
  "backend/lib/teamPublicProfileHandlers.js": "api",
  "scripts/check-required-ci-jobs.mjs": "ci",
  "scripts/ci-required-checks.js": "ci",
  "scripts/ci/check-workflow-checkout.mjs": "ci",
  "scripts/ci/cron-source-map.json": "ci",
  "scripts/lint-swallowed-catches.mjs": "ci",
  "scripts/audit-rls-coverage.js": "ci",
  "scripts/i18n-check-keys.mjs": "ci",
  "scripts/tone-check-em-dash.mjs": "ci",
  "scripts/eslint-disable-baseline.js": "ci",
});

test("classifyFile: Supabase-klienten, *Handlers, faciliteter og CI-vagter er hoejrisiko", () => {
  for (const [f, reason] of Object.entries(ROUND6)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("frontend/src/lib/supabasePagination.js"), null, "kun den kanoniske klient");
  assert.equal(classifyFile("scripts/check-required-ci-jobs.test.mjs"), null, "tests er stadig tests");
  assert.equal(classifyFile("scripts/ci/cron-deploy-verification.test.mjs"), null);
  assert.equal(classifyFile("backend/lib/facilityService.test.js"), null);
  assert.equal(classifyFile("frontend/src/pages/FacilitiesPage.jsx"), null, "UI om faciliteter er ikke pengekode");
  assert.equal(classifyFile("scripts/make-wave-brief.mjs"), null, "vaerktoej uden for vagt-familien");
  assert.equal(classifyRisk(["frontend/src/lib/supabase.ts"]).level, "high");
});

test("hver CI-vagt som en workflow koerer, er hoejrisiko (vagt-familien er komplet)", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const tracked = new Set(execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split(/\r?\n/).filter(Boolean));
  const workflows = [...tracked].filter((f) => /^\.github\/(workflows|actions)\/.+\.ya?ml$/.test(f));
  const referenced = new Set();
  for (const wf of workflows) {
    const text = readFileSync(new URL(`../${wf}`, import.meta.url), "utf8");
    for (const m of text.matchAll(/scripts\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|ps1|sh|json)/g)) {
      if (tracked.has(m[0]) && !isTestFile(m[0])) referenced.add(m[0]);
    }
  }
  assert.ok(referenced.has("scripts/check-required-ci-jobs.mjs"), "workflows koerer check-required-ci-jobs");
  // En vagt = et script hvis navn siger check/lint/audit, eller som ligger i scripts/ci/.
  const isGuard = (f) => f.startsWith("scripts/ci/") || /(^|\/)(ci|check|lint|audit|i18n-check|tone-check)-[^/]+$/.test(f);
  const missing = [...referenced].filter((f) => isGuard(f) && classifyFile(f) === null);
  assert.deepEqual(missing, [], "CI-vagter uden hoejrisiko-regel (udvid ci-reglen + .coderabbit.yaml)");
});

test("classifyFile: authorize/authorization er auth, Author (forum) er ikke", () => {
  assert.equal(classifyFile("backend/lib/authorizeTeamAction.js"), "auth");
  assert.equal(classifyFile("backend/lib/requestAuthorization.js"), "auth");
  assert.equal(classifyFile("frontend/src/lib/authorisation.js"), "auth");
  assert.equal(classifyFile("backend/lib/forumAuthorName.js"), null);
});

test("classifyFile: RLS er case-sensitivt (urlState er ikke RLS)", () => {
  assert.equal(classifyFile("backend/lib/rlsAudit.js"), "auth");
  assert.equal(classifyFile("backend/lib/teamRlsPolicy.js"), "auth");
  assert.equal(classifyFile("backend/lib/applyRLSGrants.js"), "auth");
  assert.equal(classifyFile("frontend/src/lib/ridersUrlState.js"), null);
  assert.equal(classifyFile("frontend/src/lib/sentryDenyUrls.js"), null, "Urls er ikke RLS");
  assert.equal(classifyFile("backend/scripts/audit-rls-coverage.js"), "auth", "rls efter bindestreg");
  assert.equal(classifyFile("backend/lib/team_rls.js"), "auth", "rls efter underscore");
});

test("classifyFile: UI, docs, scripts og tests er lav risiko", () => {
  assert.equal(classifyFile("frontend/src/pages/RacePage.jsx"), null);
  assert.equal(classifyFile("docs/GITHUB_WORKFLOW.md"), null);
  assert.equal(classifyFile("scripts/make-wave-brief.mjs"), null);
  assert.equal(classifyFile("backend/lib/abilityRegistry.js"), null);
  assert.equal(classifyFile("backend/lib/economyEngine.test.js"), null, "test af pengekode aendrer ingen prod-adfaerd");
  assert.equal(classifyFile("backend/lib/engine/v4/foo.test.ts"), null);
  assert.equal(classifyFile("frontend/src/components/forum/ForumAuthorIdentity.jsx"), null, "Author er ikke auth");
  assert.equal(classifyFile("docs/economy-notes.md"), null, "docs om oekonomi er ikke pengekode");
});

test("classifyFile: Windows-stier normaliseres", () => {
  assert.equal(classifyFile("backend\\lib\\engine\\v4\\x.ts"), "motor");
});

test("classifyRisk: een hoejrisiko-fil goer hele PR'en hoejrisiko; labels risk:high/security ogsaa", () => {
  assert.deepEqual(classifyRisk(["docs/a.md", "frontend/src/x.jsx"], []), { level: "low", reasons: [] });
  const high = classifyRisk(["docs/a.md", "database/x.sql"], []);
  assert.equal(high.level, "high");
  assert.deepEqual(high.reasons, ["database: database/x.sql"]);
  assert.equal(classifyRisk(["docs/a.md"], ["Security"]).level, "high");
  assert.equal(classifyRisk(["docs/a.md"], ["risk:high"]).level, "high");
  assert.equal(classifyRisk(["docs/a.md"], ["risk:med"]).level, "low");
});

// Case-sensitiv glob-matcher (som CodeRabbit). path.posix.matchesGlob er
// case-INsensitiv paa Windows og ville skjule uoverensstemmelser lokalt.
// Understoetter det path_filters bruger: **, *, ?, [..] og {a,b}.
function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") { const end = glob.indexOf("]", i); re += glob.slice(i, end + 1); i = end; }
    else if (c === "{") { const end = glob.indexOf("}", i); re += `(?:${glob.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|\\]/g, "\\$&")).join("|")})`; i = end; }
    else re += c.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

test("globToRegExp: case-sensitiv og sti-bevidst", () => {
  assert.ok(globToRegExp("backend/**/*[Cc]ron*").test("backend/cron.js"));
  assert.ok(globToRegExp("backend/**/*[Rr]ls*").test("backend/lib/x/rlsAudit.js"));
  assert.ok(!globToRegExp("backend/**/*[Rr]ls*").test("frontend/src/lib/ridersUrlState.js"));
  assert.ok(!globToRegExp("{backend,frontend/src/lib}/**/*[Rr]ls*").test("frontend/src/lib/ridersUrlState.js"), "rlS er ikke rls");
  assert.ok(!globToRegExp("{backend,frontend/src/lib}/**/rls*").test("frontend/src/lib/sentryDenyUrls.js"), "Urls er ikke rls");
  assert.ok(!globToRegExp("{backend,frontend/src/lib}/**/*[_.-]rls*").test("frontend/src/lib/sentryDenyUrls.js"));
  assert.ok(globToRegExp("{backend,frontend/src/lib}/**/*[_.-]rls*").test("backend/scripts/audit-rls-coverage.js"));
  assert.ok(globToRegExp("{backend,frontend/src/lib}/**/*[Aa]uth*").test("frontend/src/lib/getAuthedUser.js"));
  assert.ok(!globToRegExp("backend/server.*").test("backend/lib/server.js"));
});

function coderabbitFilters() {
  const yaml = readFileSync(new URL("../.coderabbit.yaml", import.meta.url), "utf8");
  const block = yaml.split(/^\s*path_filters:\s*$/m)[1].split(/^\s*[a-z_]+:\s*$/m)[0];
  const all = [...block.matchAll(/^\s*-\s*"([^"]+)"\s*$/gm)].map((m) => m[1]);
  const globs = all.filter((g) => !g.startsWith("!"));
  const excludes = all.filter((g) => g.startsWith("!")).map((g) => g.slice(1));
  const globRes = globs.map(globToRegExp);
  const excludeRes = excludes.map(globToRegExp);
  return {
    globs,
    covered: (f) => globRes.some((g) => g.test(f)),
    excluded: (f) => excludeRes.some((g) => g.test(f)),
  };
}

test(".coderabbit.yaml: auto-review daekker alle hoejrisiko-stier og ingen lavrisiko-stier", () => {
  const { globs, covered } = coderabbitFilters();
  assert.ok(globs.length > 5, "positive path_filters fundet");
  const high = [
    "backend/lib/engine/v4/mechanics/lateAttack.ts", "database/2026-10-14-x.sql", ".github/workflows/ci.yml",
    "backend/lib/economyEngine.js", "backend/lib/seasonFinanceReport.js", "backend/lib/prizePayoutEngine.js",
    "backend/lib/loanEngine.js", "backend/lib/transferPriceBand.js", "backend/lib/midSeasonSponsor.js",
    "backend/lib/authTokenVerification.js", "backend/routes/adminRoadmap.js", "frontend/src/lib/getAuthedUser.js",
    "backend/lib/urlSafety.js", ".gitleaks.toml", "backend/lib/someWriteRpc.js", "backend/lib/weeklyScheduler.js",
    "backend/api/featureFlagsApi.js", "backend/server.js", "backend/lib/authorizeTeamAction.js",
    ...Object.keys(CORE_MOTOR_MONEY), ...Object.keys(BILLING_WEBHOOK), ...Object.keys(VALUE_OWNER_GATE),
    ...Object.keys(GATE_SECURITY), ...Object.keys(ROUND6), ...Object.keys(ROUND7), "backend/scripts/audit-rls-coverage.js",
  ];
  for (const f of high) {
    assert.ok(classifyFile(f), `klassifikatoren: ${f} er hoejrisiko`);
    assert.ok(covered(f), `.coderabbit.yaml mangler et filter for ${f}`);
  }
  for (const f of ["frontend/src/pages/RacePage.jsx", "docs/GITHUB_WORKFLOW.md", "scripts/make-wave-brief.mjs", "backend/lib/abilityRegistry.js", "frontend/src/lib/sentryDenyUrls.js", "scripts/test-league-check.ps1"]) {
    assert.equal(classifyFile(f), null);
    assert.ok(!covered(f), `${f} er lav risiko og maa ikke bruge CodeRabbit-kvote`);
  }
});

test(".coderabbit.yaml og klassifikatoren er enige om hver fil i repoet", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split(/\r?\n/).filter(Boolean);
  assert.ok(files.length > 1000, "git ls-files gav repoets filer");
  const { covered, excluded } = coderabbitFilters();
  const missing = [];
  const extra = [];
  for (const f of files) {
    if (excluded(f)) continue;
    const high = classifyFile(f) !== null;
    // Hoejrisiko => CodeRabbit-filter. Omvendt maa et filter kun ramme hoejrisiko-
    // filer eller tests ved siden af dem (tests reviewes gerne sammen med koden).
    if (high && !covered(f)) missing.push(f);
    if (!high && covered(f) && !isTestFile(f)) extra.push(f);
  }
  assert.deepEqual(missing, [], "hoejrisiko-filer uden CodeRabbit-filter (tilfoej glob i .coderabbit.yaml)");
  assert.deepEqual(extra, [], "CodeRabbit-filtre der rammer lavrisiko-filer (stram glob eller klassifikator)");
});

// ── Codex ──

test("parseCodexSummary: completed / pending / failed / ukendt", () => {
  assert.deepEqual(parseCodexSummary(codexDone.body), { state: "completed", commit: "b1f0c58" });
  assert.equal(parseCodexSummary(summary("⏳ **In progress**")).state, "pending");
  assert.equal(parseCodexSummary(summary("❌ **Failed**")).state, "failed");
  assert.equal(parseCodexSummary("ingen markoer | x | y |").state, "unknown");
});

// Codex-fund paa #6657 (runde 4): tilstanden skal komme fra Code Review-raekken,
// ikke fra en vilkaarlig anden raekke i samme summary.
function multiSummary(codeStatus, otherStatus, { machine = null, commit = "b1f0c58" } = {}) {
  return [
    CODEX_SUMMARY_MARKER,
    ...(machine ? [`<!-- codex-review-state:v1 ${JSON.stringify(machine)} -->`] : []),
    "| Review | Status | Commit | Review trigger |",
    "| --- | --- | --- | --- |",
    `| 📝 **Code Review** | ${codeStatus} | \`${commit}\` | Manual request |`,
    `| 🔒 **Security Review** | ${otherStatus} | \`${commit}\` | Manual request |`,
  ].join("\n");
}

test("parseCodexSummary: fejlet Code Review + gennemfoert Security Review -> failed (ikke completed)", () => {
  assert.equal(parseCodexSummary(multiSummary("❌ **Failed**", "✅ **Completed**")).state, "failed");
  assert.equal(parseCodexSummary(multiSummary("✅ **Completed**", "❌ **Failed**")).state, "completed", "security-raekken paavirker ikke code review");
  assert.equal(parseCodexSummary(multiSummary("✅ **Completed**", "⏳ **In progress**")).state, "completed");
  assert.equal(parseCodexSummary(multiSummary("⏳ **In progress**", "✅ **Completed**")).state, "pending");
  const failedMachine = { code_review: { commit_sha: HEAD, status: "failed" }, security_review: { commit_sha: HEAD, status: "completed" } };
  const body = multiSummary("❌ **Failed**", "✅ **Completed**", { machine: failedMachine });
  assert.deepEqual(parseCodexSummary(body), { state: "failed", commit: HEAD });
  assert.equal(evaluateCodex({ comments: [{ author: CODEX, body }], headSha: HEAD }).ok, false, "fejlet code review for HEAD maa aldrig give groen gate");
  // Maskin-status vinder over tabellen (tabellen kan vaere ude af trit).
  const machineDone = { code_review: { commit_sha: HEAD, status: "completed" } };
  assert.equal(parseCodexSummary(multiSummary("❌ **Failed**", "❌ **Failed**", { machine: machineDone })).state, "completed");
  const machineRunning = { code_review: { commit_sha: HEAD, status: "in_progress" } };
  assert.equal(parseCodexSummary(multiSummary("✅ **Completed**", "✅ **Completed**", { machine: machineRunning })).state, "pending");
});

test("parseCodexSummary: kun en Security Review-raekke er intet code review (fail-closed)", () => {
  const body = [CODEX_SUMMARY_MARKER, "| Review | Status | Commit | Review trigger |", "| --- | --- | --- | --- |",
    `| 🔒 **Security Review** | ✅ **Completed** | \`b1f0c58\` | Manual request |`].join("\n");
  assert.equal(parseCodexSummary(body).state, "unknown");
  assert.equal(evaluateCodex({ comments: [{ author: CODEX, body }], headSha: HEAD }).ok, false);
});

test("codexStatusToState", () => {
  assert.equal(codexStatusToState("completed"), "completed");
  assert.equal(codexStatusToState("in_progress"), "pending");
  assert.equal(codexStatusToState("failed"), "failed");
  assert.equal(codexStatusToState(null), "failed");
});

test("evaluateCodex: gennemfoert uden traade -> ok", () => {
  const r = evaluateCodex({ comments: [codexDone], headSha: HEAD });
  assert.equal(r.ok, true);
  assert.match(r.detail, /b1f0c58/);
});

test("evaluateCodex: uloeste Codex-traade blokerer, loeste og andres traade goer ikke", () => {
  const threads = [
    { author: "chatgpt-codex-connector", isResolved: false },
    { author: "chatgpt-codex-connector", isResolved: true },
    { author: "coderabbitai", isResolved: false },
  ];
  const r = evaluateCodex({ comments: [codexDone], threads, headSha: HEAD });
  assert.equal(r.ok, false);
  assert.equal(r.unresolved, 1);
  assert.match(r.detail, /1 uloest/);
  assert.equal(evaluateCodex({ comments: [codexDone], threads: threads.slice(1), headSha: HEAD }).ok, true, "CodeRabbit-traade er aldrig et krav");
});

test("evaluateCodex: intet review / koerer / fejlet -> ikke ok med handlingsanvisning", () => {
  assert.match(evaluateCodex({}).detail, /@codex review/);
  assert.equal(evaluateCodex({ comments: [{ author: CODEX, body: summary("In progress") }], headSha: HEAD }).state, "pending");
  assert.match(evaluateCodex({ comments: [{ author: CODEX, body: summary("Failed") }], headSha: HEAD }).detail, /fejlede/);
});

test("evaluateCodex: Codex-review for HEAD uden summary taeller som gennemfoert", () => {
  assert.equal(evaluateCodex({ reviews: [{ author: CODEX, body: "### 💡 Codex Review", commit: HEAD }], headSha: HEAD }).ok, true);
  assert.equal(evaluateCodex({ reviews: [{ author: CODEX, body: "**Reviewed commit:** `b1f0c58e2d`" }], headSha: HEAD }).ok, true);
});

test("evaluateCodex: 👍-reaktion er aldrig HEAD-bevis (kan ikke bindes til en SHA, #6657 Codex-fund)", () => {
  const thumbs = [{ author: CODEX, content: "+1", at: "2026-10-15T11:00:00Z" }];
  assert.equal(evaluateCodex({ reactions: thumbs, headSha: HEAD, headCommittedAt: "2026-10-15T10:00:00Z" }).ok, false,
    "👍 efter en (forfatter-styret) committer-dato er ikke nok");
  assert.equal(evaluateGate({ author: "x", files: ["docs/a.md"], reactions: thumbs, headSha: HEAD }).ok, false);
});

test("parseCodexSummary: codex-review-state-JSON giver den fulde SHA", () => {
  const state = `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${HEAD}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":null}} -->`;
  const body = summary("✅ **Completed**", "b1f0c58").replace(CODEX_SUMMARY_MARKER, `${CODEX_SUMMARY_MARKER}\n${state}`);
  assert.deepEqual(parseCodexSummary(body), { state: "completed", commit: HEAD });
  assert.deepEqual(parseCodexReviewState(body), { commit: HEAD, status: "completed" });
  assert.equal(parseCodexReviewState("<!-- codex-review-state:v1 {ugyldig} -->"), null);
  assert.equal(parseCodexReviewState(`<!-- codex-review-state:v1 {"code_review":{"commit_sha":null}} -->`), null);
  assert.equal(evaluateCodex({ comments: [{ author: CODEX, body }], headSha: HEAD }).ok, true);
});

test("evaluateCodex: foraeldet bevis fra et aeldre commit -> roed (#6657 review)", () => {
  const stale = { ...codexDone, body: summary("✅ **Completed**", OLD.slice(0, 7)) };
  const r = evaluateCodex({ comments: [stale], headSha: HEAD });
  assert.equal(r.ok, false);
  assert.equal(r.state, "stale");
  assert.match(r.detail, /512c930.*@codex review/);
  assert.equal(evaluateCodex({ reviews: [{ author: CODEX, body: "x", commit: OLD }], headSha: HEAD }).ok, false, "review paa gammelt commit");
  assert.equal(evaluateCodex({ comments: [codexDone] }).ok, false, "ukendt HEAD matcher intet");
  assert.equal(evaluateCodex({ comments: [stale, codexDone], headSha: HEAD }).ok, true, "frisk summary for HEAD -> groen");
});

test("shaMatchesHead + parseCodexReviewedCommit", () => {
  assert.equal(shaMatchesHead("b1f0c58", HEAD), true);
  assert.equal(shaMatchesHead(HEAD.toUpperCase(), HEAD), true);
  assert.equal(shaMatchesHead("b1f0c5", HEAD), false, "under 7 tegn er for tvetydigt");
  assert.equal(shaMatchesHead("512c930", HEAD), false);
  assert.equal(shaMatchesHead("b1f0c58", null), false);
  assert.equal(parseCodexReviewedCommit("**Reviewed commit:** `fda8692284`"), "fda8692284");
  assert.equal(parseCodexReviewedCommit("intet"), null);
});

test("evaluateCodex: en summary-kommentar fra en anden konto taeller ikke", () => {
  assert.equal(evaluateCodex({ comments: [{ ...codexDone, author: "someone" }] }).ok, false);
});

// ── Claude ──

test("findClaudeVerdict: seneste betroede markoer vinder; ubetroede ignoreres", () => {
  const items = [
    marker("blocking", "2026-10-15T09:00:00Z"),
    marker("clean", "2026-10-15T12:00:00Z"),
    marker("blocking", "2026-10-15T13:00:00Z", "NONE"),
  ];
  assert.deepEqual(findClaudeVerdict(items), { verdict: "clean", sha: "b1f0c58", at: "2026-10-15T12:00:00Z" });
  assert.equal(findClaudeVerdict([{ association: "OWNER", body: "claude-review: clean (ingen markoer)" }]), null);
});

test("evaluateClaude: kun paakraevet ved hoejrisiko; blocking og manglende blokerer", () => {
  const low = { level: "low", reasons: [] };
  const high = { level: "high", reasons: ["motor: x"] };
  assert.equal(evaluateClaude([], low).ok, true);
  assert.equal(evaluateClaude([], high, HEAD).ok, false);
  assert.match(evaluateClaude([], high, HEAD).detail, /post-claude-review/);
  assert.equal(evaluateClaude([marker("blocking")], high, HEAD).ok, false);
  assert.equal(evaluateClaude([marker("notes")], high, HEAD).ok, true);
  assert.equal(evaluateClaude([marker("clean")], high, HEAD).ok, true);
});

test("evaluateClaude: markoer for et aeldre commit eller uden sha= taeller ikke efter push (#6657 review)", () => {
  const high = { level: "high", reasons: ["motor: x"] };
  const stale = evaluateClaude([marker("clean", "2026-10-15T11:00:00Z", "OWNER", "512c930")], high, HEAD);
  assert.equal(stale.ok, false);
  assert.match(stale.detail, /512c930.*ikke HEAD b1f0c58/);
  assert.equal(evaluateClaude([marker("clean", "2026-10-15T11:00:00Z", "OWNER", null)], high, HEAD).ok, false, "markoer uden sha=");
  assert.equal(evaluateClaude([marker("clean")], high, null).ok, false, "ukendt HEAD matcher intet");
  // Ny markoer for HEAD efter en gammel blocking -> groen; blocking for HEAD efter clean for gammelt commit -> roed.
  assert.equal(evaluateClaude([marker("blocking", "2026-10-15T09:00:00Z", "OWNER", "512c930"), marker("clean", "2026-10-15T12:00:00Z")], high, HEAD).ok, true);
  assert.equal(evaluateClaude([marker("clean", "2026-10-15T13:00:00Z", "OWNER", "512c930"), marker("blocking", "2026-10-15T12:00:00Z")], high, HEAD).ok, false);
});

// ── Gaten samlet ──

test("evaluateGate: lav risiko kraever kun Codex", () => {
  const r = evaluateGate({ author: "NicolaiDolmer", files: ["docs/a.md"], comments: [codexDone], headSha: HEAD });
  assert.equal(r.ok, true);
  assert.equal(r.claude.required, false);
});

// Ejer 16/10: rule 35 (d) er rettet, saa en lav-risiko teknisk PR merges autonomt paa
// Codex + groen CI; opus-review kraeves kun paa hoejrisiko. Rapporten siger det.
test("evaluateGate: lav risiko teknisk PR er groen paa Codex, og rapporten siger at det er nok (rule 35 d)", () => {
  const r = evaluateGate({ author: "NicolaiDolmer", files: ["backend/lib/abilityRegistry.js"], comments: [codexDone], headSha: HEAD });
  assert.equal(r.ok, true);
  assert.equal(r.claude.required, false);
  assert.match(r.claude.detail, /Codex \+ groen CI er nok til autonom merge \(rule 35 d/);
  assert.match(formatReport(r, 1), /Claude \(kun hoejrisiko\): ok - .*Codex \+ groen CI er nok/);
});

test("evaluateGate: hoejrisiko kraever Codex OG Claude", () => {
  const base = { author: "NicolaiDolmer", files: ["backend/lib/engine/v4/x.ts"], headSha: HEAD };
  assert.equal(evaluateGate({ ...base, comments: [codexDone] }).ok, false, "Claude mangler");
  assert.equal(evaluateGate({ ...base, comments: [marker("clean")] }).ok, false, "Codex mangler");
  assert.equal(evaluateGate({ ...base, comments: [codexDone, marker("clean")] }).ok, true);
  assert.equal(evaluateGate({ ...base, comments: [codexDone, marker("blocking")] }).ok, false);
});

test("evaluateGate: groen gate bliver roed efter push til nyt HEAD indtil begge reviews er fornyet", () => {
  const evidence = { author: "NicolaiDolmer", files: ["backend/lib/engine/v4/x.ts"], comments: [codexDone, marker("clean")] };
  assert.equal(evaluateGate({ ...evidence, headSha: HEAD }).ok, true, "frisk bevis -> groen");
  const pushed = evaluateGate({ ...evidence, headSha: OLD });
  assert.equal(pushed.ok, false, "foraeldet bevis -> roed");
  assert.equal(pushed.codex.state, "stale");
  assert.equal(pushed.claude.ok, false);
});

test("evaluateGate: CodeRabbit er aldrig et krav (ingen CodeRabbit-data -> stadig groen)", () => {
  const r = evaluateGate({ author: "x", files: ["frontend/src/x.jsx"], comments: [codexDone], threads: [{ author: "coderabbitai", isResolved: false }], headSha: HEAD });
  assert.equal(r.ok, true);
});

test("evaluateGate: Dependabot er undtaget, draft er aldrig groen", () => {
  assert.equal(evaluateGate({ author: "dependabot[bot]", files: [".github/workflows/ci.yml"] }).ok, true);
  assert.equal(evaluateGate({ author: "x", draft: true, files: ["docs/a.md"], comments: [codexDone] }).ok, false);
});

test("formatReport: viser risiko, Codex, Claude og at CodeRabbit er valgfri", () => {
  const r = evaluateGate({ author: "x", files: ["database/x.sql"], comments: [codexDone] });
  const text = formatReport(r, 42);
  assert.match(text, /review-gate: roed \(PR #42\)/);
  assert.match(text, /database: database\/x\.sql/);
  assert.match(text, /CodeRabbit: valgfri/);
});

test("buildClaudeMarkerComment: markoeren parses tilbage af findClaudeVerdict", () => {
  const body = buildClaudeMarkerComment("notes", "512C930ABCDEF", "Smaating.");
  assert.deepEqual(findClaudeVerdict([{ association: "OWNER", body, at: "t" }]), { verdict: "notes", sha: "512c930abcdef", at: "t" });
  assert.throws(() => buildClaudeMarkerComment("ok", "abc1234"), /ukendt verdict/);
});

// ── Gate-status paa HEAD (#9055: workflow_run i stedet for pull_request_target) ──

const REPO = "o/r";
const RUN_URL = "https://github.com/o/r/actions/runs/77";
const okStatus = (extra = {}) => ({ id: 5, context: "review-gate", state: "success", target_url: RUN_URL,
  created_at: "2026-12-03T10:00:00Z", creator: { login: "github-actions[bot]" }, ...extra });
const trustedRun = (extra = {}) => ({ id: 77, event: "workflow_run", head_branch: "main",
  path: ".github/workflows/review-gate.yml", repository: { full_name: "o/r" }, ...extra });
const okJob = (extra = {}) => ({ name: gateJobName(42, HEAD), status: "completed", conclusion: "success", ...extra });
const verify = (o = {}) => verifyGateStatus({ status: okStatus(), run: trustedRun(), jobs: [okJob()], pr: 42, headSha: HEAD, repo: REPO, ...o });

test("gateJobName binder PR-nummer og fuld HEAD-SHA; workflow-YAML'en bruger praecis det navn", () => {
  assert.equal(gateJobName(9054, HEAD.toUpperCase()), `review-gate PR#9054 ${HEAD}`);
  const yml = readFileSync(new URL("../.github/workflows/review-gate.yml", import.meta.url), "utf8");
  assert.match(yml, /^    name: review-gate PR#\$\{\{ matrix\.pr \}\} \$\{\{ matrix\.sha \}\}$/m);
});

test("review-gate.yml: ingen pull_request_target, gaten koerer paa workflow_run fra signal-workflowen", () => {
  const dir = new URL("../.github/workflows/", import.meta.url);
  const yml = readFileSync(new URL("review-gate.yml", dir), "utf8");
  const signal = readFileSync(new URL("review-gate-signal.yml", dir), "utf8");
  assert.doesNotMatch(yml, /^\s+pull_request_target:/m);
  assert.doesNotMatch(signal, /^\s+pull_request_target:/m);
  assert.match(yml, new RegExp(`workflows: \\['${SIGNAL_WORKFLOW_NAME}'\\]`));
  assert.match(signal, new RegExp(`^name: ${SIGNAL_WORKFLOW_NAME}$`, "m"));
  assert.match(signal, /^permissions: \{\}$/m, "signal-workflowen har ingen rettigheder");
  assert.doesNotMatch(signal, /uses:|actions\/checkout/, "signal-workflowen koerer ingen kode");
  // Kun gate-jobbet maa skrive statusser, og dispatch kun paa default-branchen.
  assert.equal((yml.match(/statuses: write/g) || []).length, 1);
  assert.match(yml, /github\.event_name == 'workflow_dispatch' && github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  // Gate-jobbene checker scriptet ud fra main, aldrig PR'ens kode.
  const gateJobs = yml.split(/\n  unit-tests:/)[0];
  for (const m of gateJobs.matchAll(/uses: actions\/checkout@[^\n]+\n\s+with:\n\s+ref: ([^\n]+)/g)) {
    assert.equal(m[1].trim(), "${{ github.event.repository.default_branch }}");
  }
});

test("add-to-project.yml: pull_request i stedet for pull_request_target, fork-PR'er springes over", () => {
  const yml = readFileSync(new URL("../.github/workflows/add-to-project.yml", import.meta.url), "utf8");
  assert.doesNotMatch(yml, /^\s+pull_request_target:/m);
  assert.match(yml, /^\s+pull_request:/m);
  assert.match(yml, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
});

test("gateStatusPayload: success/failure/pending, context review-gate og max 140 tegn", () => {
  assert.deepEqual(gateStatusPayload({ ok: true, summary: "OK" }, { pr: 42, runUrl: RUN_URL }),
    { state: "success", context: GATE_CONTEXT, description: "PR#42: OK", target_url: RUN_URL });
  assert.equal(gateStatusPayload({ ok: false, summary: "x" }, { pr: 42, runUrl: RUN_URL }).state, "failure");
  assert.equal(gateStatusPayload(null, { pr: 42, runUrl: RUN_URL }).state, "failure", "ingen evaluering er aldrig groen");
  assert.equal(gateStatusPayload(null, { pr: 42, runUrl: RUN_URL, pending: true }).state, "pending");
  assert.equal(gateStatusPayload({ ok: false, summary: "y".repeat(300) }, { pr: 42, runUrl: RUN_URL }).description.length, 140);
});

test("pickGateStatus: nyeste review-gate-status vinder; andre contexts ignoreres", () => {
  const a = okStatus({ id: 1, created_at: "2026-12-03T09:00:00Z" });
  const b = okStatus({ id: 2, state: "failure", created_at: "2026-12-03T10:00:00Z" });
  const other = okStatus({ id: 3, context: "ci", created_at: "2026-12-03T11:00:00Z" });
  assert.equal(pickGateStatus([a, b, other]).id, 2);
  assert.equal(pickGateStatus([other]), null);
  assert.equal(pickGateStatus([okStatus({ id: 9, created_at: "t" }), okStatus({ id: 10, created_at: "t" })]).id, 10, "id bryder uafgjort");
});

test("gateRunIdFromUrl: kun koersler i dette repo", () => {
  assert.equal(gateRunIdFromUrl(RUN_URL, REPO), 77);
  assert.equal(gateRunIdFromUrl(`${RUN_URL}/attempts/2`, REPO), 77);
  assert.equal(gateRunIdFromUrl("https://github.com/evil/r/actions/runs/77", REPO), null);
  assert.equal(gateRunIdFromUrl("https://github.com/o/r/actions/runs/77/job/1", REPO), null);
  assert.equal(gateRunIdFromUrl("javascript:alert(1)", REPO), null);
});

test("isTrustedGateRun: kun mains YAML-events; dispatch kun paa default-branchen", () => {
  for (const event of ["workflow_run", "schedule", "issue_comment"]) assert.equal(isTrustedGateRun(trustedRun({ event }), { repo: REPO }), true, event);
  for (const event of ["pull_request", "pull_request_review", "push", "pull_request_target", "merge_group"]) {
    assert.equal(isTrustedGateRun(trustedRun({ event }), { repo: REPO }), false, event);
  }
  assert.equal(isTrustedGateRun(trustedRun({ event: "workflow_dispatch" }), { repo: REPO, dispatchOnDefault: true }), true);
  assert.equal(isTrustedGateRun(trustedRun({ event: "workflow_dispatch" }), { repo: REPO }), false,
    "et tag der hedder main paa et commit uden for main giver ogsaa head_branch main (review-fund #9055)");
  assert.equal(isTrustedGateRun(trustedRun({ event: "workflow_dispatch", head_branch: "evil" }), { repo: REPO }), false);
  assert.equal(isTrustedGateRun(trustedRun({ path: ".github/workflows/review-gate-signal.yml" }), { repo: REPO }), false);
  assert.equal(isTrustedGateRun(trustedRun({ repository: { full_name: "fork/r" } }), { repo: REPO }), false);
  assert.equal(isTrustedGateRun(null, { repo: REPO }), false);
});

test("verifyGateStatus: groen kun med fuldt bevis; roed/afventer kraever intet bevis", () => {
  assert.deepEqual(verify(), { bucket: "pass", reason: "review-gate groen" });
  assert.equal(verifyGateStatus({ status: null }), null);
  assert.equal(verify({ status: okStatus({ state: "pending" }), run: null, jobs: [] }).bucket, "pending");
  assert.equal(verify({ status: okStatus({ state: "failure" }), run: null, jobs: [] }).bucket, "fail");
  assert.equal(verify({ status: okStatus({ state: "error" }), run: null, jobs: [] }).bucket, "fail");
});

test("verifyGateStatus: et PR-styret job med samme navn kan ikke efterligne gaten (#6657, #9055)", () => {
  const cases = {
    "anden afsender": { status: okStatus({ creator: { login: "NicolaiDolmer" } }) },
    "ingen target_url": { status: okStatus({ target_url: "" }) },
    "target_url og run passer ikke": { run: trustedRun({ id: 78 }) },
    "pull_request-koersel af samme fil": { run: trustedRun({ event: "pull_request" }) },
    "dispatch paa en branch": { run: trustedRun({ event: "workflow_dispatch", head_branch: "feature" }) },
    "anden workflow-fil": { run: trustedRun({ path: ".github/workflows/ci.yml" }) },
    "job for en anden PR": { jobs: [okJob({ name: gateJobName(43, HEAD) })] },
    "job for et andet commit": { jobs: [okJob({ name: gateJobName(42, OLD) })] },
    "roedt job": { jobs: [okJob({ conclusion: "failure" })] },
    "aflyst job": { jobs: [okJob({ conclusion: "cancelled" })] },
    "ingen jobs": { jobs: [] },
    "ukendt HEAD": { headSha: "abc" },
  };
  for (const [why, o] of Object.entries(cases)) {
    const v = verify(o);
    assert.equal(v.bucket, "fail", why);
    assert.match(v.reason, /ikke betroet/, why);
  }
  assert.equal(verify({ jobs: [okJob({ status: "in_progress", conclusion: null })] }).bucket, "pending");
});

test("readTrustedGateStatus: I/O-kaeden giver een efterproevet raekke; pending henter ingen koersel", () => {
  const calls = [];
  const json = (statuses, run = trustedRun(), jobs = [okJob()]) => (args) => {
    calls.push(args.at(-1));
    if (/\/statuses\?/.test(args.at(-1))) return [statuses];
    if (/\/actions\/runs\/77\/jobs/.test(args.at(-1))) return [{ jobs }];
    if (/\/actions\/runs\/77$/.test(args.at(-1))) return run;
    if (/^repos\/o\/r$/.test(args.at(-1))) return { default_branch: "main" };
    if (/\/compare\/main\.\.\.c{40}$/.test(args.at(-1))) return { status: "diverged" };
    if (/\/compare\/main\.\.\./.test(args.at(-1))) return { status: "behind" };
    throw new Error(`uventet kald ${args.join(" ")}`);
  };
  const row = readTrustedGateStatus({ json: json([okStatus()]), repo: REPO, pr: 42, headSha: HEAD });
  assert.deepEqual([row.name, row.event, row.bucket], ["review-gate", TRUSTED_GATE_EVENT, "pass"]);
  assert.equal(readTrustedGateStatus({ json: json([]), repo: REPO, pr: 42, headSha: HEAD }), null);
  calls.length = 0;
  assert.equal(readTrustedGateStatus({ json: json([okStatus({ state: "pending" })]), repo: REPO, pr: 42, headSha: HEAD }).bucket, "pending");
  assert.equal(calls.length, 1, "kun status-opslaget");
  assert.equal(readTrustedGateStatus({ json: json([okStatus()], trustedRun({ event: "pull_request" })), repo: REPO, pr: 42, headSha: HEAD }).bucket, "fail");
  const dispatch = (sha) => trustedRun({ event: "workflow_dispatch", head_sha: sha });
  assert.equal(readTrustedGateStatus({ json: json([okStatus()], dispatch(OLD)), repo: REPO, pr: 42, headSha: HEAD }).bucket, "pass");
  assert.equal(readTrustedGateStatus({ json: json([okStatus()], dispatch("c".repeat(40))), repo: REPO, pr: 42, headSha: HEAD }).bucket, "fail",
    "dispatch fra et commit uden for main (fx tag 'main') er ikke betroet");
  assert.equal(readTrustedGateStatus({ json: json([okStatus()], dispatch(undefined)), repo: REPO, pr: 42, headSha: HEAD }).bucket, "fail");
  assert.throws(() => readTrustedGateStatus({ json: json([]), repo: REPO, pr: 42, headSha: "nope" }), /Missing PR head/);
  assert.throws(() => readTrustedGateStatus({ json: () => [{ message: "rate limit" }], repo: REPO, pr: 42, headSha: HEAD }), /incomplete/);
});

test("needsRefresh: kun ved manglende/afventende status eller skiftet udfald", () => {
  assert.equal(needsRefresh(null, true).refresh, true);
  assert.equal(needsRefresh({ state: "pending" }, false).refresh, true);
  assert.equal(needsRefresh({ state: "success" }, true).refresh, false);
  assert.equal(needsRefresh({ state: "failure" }, false).refresh, false);
  assert.deepEqual(needsRefresh({ state: "failure" }, true), { refresh: true, why: "nu groen" });
  assert.deepEqual(needsRefresh({ state: "success" }, false), { refresh: true, why: "nu roed" });
});

test("gateTargetFor: kun aabne, ready PR'er mod dette repo paa den forventede SHA", () => {
  const pull = (extra = {}) => ({ number: 42, state: "open", draft: false, head: { sha: HEAD }, base: { repo: { full_name: "o/r" } }, ...extra });
  assert.deepEqual(gateTargetFor(pull(), { repo: REPO }), { pr: 42, sha: HEAD });
  assert.deepEqual(gateTargetFor(pull(), { repo: REPO, sha: HEAD.toUpperCase() }), { pr: 42, sha: HEAD });
  assert.equal(gateTargetFor(pull(), { repo: REPO, sha: OLD }), null, "HEAD er flyttet: en nyere koersel tager den");
  assert.equal(gateTargetFor(pull({ draft: true }), { repo: REPO }), null);
  assert.equal(gateTargetFor(pull({ state: "closed" }), { repo: REPO }), null);
  assert.equal(gateTargetFor(pull({ base: { repo: { full_name: "other/r" } } }), { repo: REPO }), null);
  assert.equal(gateTargetFor(null, { repo: REPO }), null);
});

test("uniqueTargets + workflowRunPrNumbers: matrix-input uden dubletter; tom pull_requests er tom", () => {
  assert.deepEqual(uniqueTargets([{ pr: 9, sha: HEAD }, null, { pr: 3, sha: OLD }, { pr: 9, sha: HEAD }, { pr: 0, sha: HEAD }]),
    [{ pr: 3, sha: OLD }, { pr: 9, sha: HEAD }]);
  assert.deepEqual(workflowRunPrNumbers({ pull_requests: [{ number: 5 }, { number: 5 }, { number: "x" }] }), [5]);
  assert.deepEqual(workflowRunPrNumbers({ pull_requests: [] }), []);
  assert.deepEqual(workflowRunPrNumbers(undefined), []);
});

// ── Escaped defects ──

test("parseIntroducedBy: dansk og engelsk, flere PR'er paa linjen", () => {
  assert.deepEqual(parseIntroducedBy("Fejl i prod.\nIndfoert af: #6632 og #6633\nAndet #1"), [6632, 6633]);
  assert.deepEqual(parseIntroducedBy("Introduced by #10, #9"), [9, 10]);
  assert.deepEqual(parseIntroducedBy("indført af #77"), [77]);
  assert.deepEqual(parseIntroducedBy("ingen henvisning #5"), []);
});

test("reviewersOnPr + tallyReviewerStats: taeller fund og hvem der missede", () => {
  const prA = {
    number: 1,
    threads: [{ author: "chatgpt-codex-connector" }, { author: "coderabbitai" }, { author: "coderabbitai" }],
    comments: [{ author: CODEX, body: "summary" }, marker("notes")],
  };
  const prB = { number: 2, threads: [], comments: [{ author: CODEX, body: "summary" }] };
  assert.deepEqual(reviewersOnPr(prA), { touched: ["claude", "coderabbit", "codex"], findings: { codex: 1, claude: 1, coderabbit: 2 } });
  const stats = tallyReviewerStats({ prs: [prA, prB], escaped: [{ issue: 900, prs: [2] }, { issue: 901, prs: [] }] });
  assert.deepEqual(stats.codex, { reviewedPrs: 2, findings: 1, missed: 1, missedIssues: [900] });
  assert.deepEqual(stats.claude, { reviewedPrs: 1, findings: 1, missed: 0, missedIssues: [] });
  assert.equal(stats.coderabbit.findings, 2);
  const text = formatEscapedReport({ since: "2026-10-01", until: "2026-11-01", stats, escaped: [{ issue: 900, prs: [2] }, { issue: 901, prs: [] }], mergedCount: 2 });
  assert.match(text, /\| codex \| 2 \| 1 \| 1 \(#900\) \|/);
  assert.match(text, /uden "Indfoert af #PR": 1/);
});

test("tallyReviewerStats: indfoerende PR uden for perioden hentes via introducing", () => {
  const old = { number: 5, threads: [], comments: [marker("clean")] };
  const stats = tallyReviewerStats({ prs: [], escaped: [{ issue: 7, prs: [5] }], introducing: [old] });
  assert.equal(stats.claude.missed, 1);
  assert.equal(stats.claude.reviewedPrs, 0, "kun PR'er merget i perioden taeller som reviewet");
});

// Codex-fund paa #6657 (runde 7): markedet (kill switch), delegeret merge-
// haandhaevelse og gate-koersel-opslag paa pull_request_target.
const ROUND7 = Object.freeze({
  "backend/lib/marketPause.js": "penge",
  "backend/lib/marketUtils.js": "penge",
  "backend/lib/youthMarket.js": "penge",
  "scripts/wave-policy.mjs": "review-gate",
  "scripts/wave-ownership.mjs": "review-gate",
  "scripts/lib/merge-pr-owned.ps1": "review-gate",
});

test("classifyFile: markedet og delegeret merge-haandhaevelse er hoejrisiko (#6657)", () => {
  for (const [f, reason] of Object.entries(ROUND7)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("backend/lib/marketPause.test.js"), null, "tests er stadig tests");
  assert.equal(classifyFile("scripts/wave-policy.test.mjs"), null);
  assert.equal(classifyFile("frontend/src/pages/MarketPage.jsx"), null, "UI er ikke backend-pengekode");
  assert.equal(classifyFile("scripts/wave-capacity.mjs"), null, "kun haandhaevelsen, ikke al wave-tooling");
});

// Codex-fund paa #6657 (runde 8): nye kontos finans-gates er anti-misbrugsvaernet paa lan, overfoersel og
// auktion. Resten af listen er fundet ved at gennemgaa ALLE backend/lib-moduler der importerer
// economyEngine/balanceRpc/availableBalance/finance_transactions, og scripts/ + .claude/ + .github/ systematisk.
const ROUND8_MONEY = Object.freeze({
  "backend/lib/newAccountGates.js": "penge",
  "backend/lib/squadEnforcement.js": "penge",
  "backend/lib/scoutAssignmentService.js": "penge",
  "backend/lib/comebackService.js": "penge",
  "backend/lib/academyIntake.js": "penge",
  "backend/lib/academyGraduation.js": "penge",
  "backend/lib/boardConsequences.js": "penge",
  "backend/lib/seasonTransition.js": "penge",
  "backend/lib/seasonStartHooks.js": "penge",
  "backend/lib/seasonCarryOver.js": "penge",
  "backend/lib/seasonAutoTransition.js": "penge",
  "backend/lib/founderSeats.js": "betaling",
  "backend/lib/botDetection.js": "sikkerhed",
  "backend/lib/fairplayScoring.js": "sikkerhed",
  "backend/lib/betaAccess.js": "sikkerhed",
  "backend/lib/likeEscape.js": "sikkerhed",
  "backend/lib/betaResetService.js": "database",
  "backend/lib/relaunchOrchestrator.js": "database",
  "backend/lib/riderCleanupDeletion.js": "database",
  "backend/lib/resetFkAudit.js": "database",
});
const ROUND8_SECURITY_MERGE = Object.freeze({
  ".github/CODEOWNERS": "ci",
  ".github/dependabot.yml": "ci",
  ".github/codeql/codeql-config.yml": "ci",
  ".claude/settings.json": "ci",
  ".claude/workflows/wave.js": "ci",
  ".claude/hooks/block-dangerous-secret-commands.sh": "ci",
  ".claude/hooks/sanitize-secrets.ps1": "ci",
  "scripts/hooks/guard-agent-spawn.sh": "ci",
  "scripts/hooks/lib/scan-secrets.py": "ci",
  ".gitleaksignore": "sikkerhed",
  ".infisical.json": "sikkerhed",
  "backend/railway.json": "deploy",
  "frontend/vercel.json": "deploy",
  "frontend/.env.production": "deploy",
  "scripts/merge-queue-classify.mjs": "review-gate",
  "scripts/merge-queue-files.mjs": "review-gate",
  "scripts/wave-owner-override.mjs": "review-gate",
  "scripts/lib/git-merge-detection.ps1": "ci",
  "scripts/lib/league-audit-check.cjs": "ci",
  "scripts/lib/gh-retry.sh": "ci",
  "scripts/verify-lock.ps1": "ci",
  "scripts/verify-local.ps1": "ci",
  "scripts/preflight-pr.ps1": "ci",
  "scripts/guard-commit-branch.sh": "ci",
  "scripts/guard-node-modules-junction.mjs": "ci",
  "scripts/anti-slop-baseline.json": "ci",
  "scripts/ts-core-ratchet-baseline.json": "ci",
  "scripts/feature-registry-flag-expiry-baseline.json": "ci",
  "scripts/pre-push-hook.ps1": "sikkerhed",
  "scripts/install-git-hooks.ps1": "sikkerhed",
  "scripts/enable-github-security.ps1": "sikkerhed",
  "scripts/security-grants.sql": "sikkerhed",
  "scripts/apply-collab-branch-protection.sh": "sikkerhed",
  "scripts/seed-infisical.ps1": "sikkerhed",
  "scripts/rotate-supabase-key-dev-from-prod.ps1": "sikkerhed",
  "scripts/probe-railway-keys.sh": "sikkerhed",
  "scripts/get-test-token.mjs": "sikkerhed",
  "scripts/db-backup.mjs": "sikkerhed",
  "scripts/db-verify-restore.mjs": "sikkerhed",
  "scripts/set-vercel-domain-redirect.ps1": "sikkerhed",
  "frontend/src/pages/LoginPage.jsx": "auth",
  "frontend/src/pages/ResetPasswordPage.jsx": "auth",
  "frontend/src/components/admin/shared/useAdminAuth.js": "auth",
});
const ROUND8_PROD_SCRIPTS = Object.freeze({
  "backend/scripts/endSeasonS2.mjs": "prod-script",
  "backend/scripts/creditDivisionAdjustment-4376.mjs": "penge",
  "backend/scripts/dev/wipeSeason3Calendar.mjs": "prod-script",
  "backend/lib/dev/backfill3746Core.js": "prod-script",
  "scripts/ops/refund-6551-scout-missions.mjs": "prod-script",
  "scripts/ops/cancel-fairplay-auctions.mjs": "prod-script",
  "scripts/oneoff/2026-08-03-repair-ai-rider-fatigue-3015.sql": "prod-script",
  "scripts/migrations-manual/2026-06-10-669-fictional-rider-names-rename-PLAN.sql": "prod-script",
  "scripts/staging/Staging-Guard.ps1": "prod-script",
  "scripts/delete-orphan-test-teams.mjs": "prod-script",
  "scripts/trainingRecovery5928.apply.mjs": "prod-script",
  "scripts/winback-send.mjs": "prod-script",
  "scripts/season-signup-reminder-send.mjs": "prod-script",
  "scripts/run-value-event-5443.ps1": "prod-script",
  "scripts/sweep-forum-image-orphans.mjs": "prod-script",
  "scripts/import_riders.py": "prod-script",
});

test("classifyFile: nye kontos finans-gates og de oevrige penge-, sikkerheds- og reset-moduler er hoejrisiko (#6657 runde 8)", () => {
  for (const [f, reason] of Object.entries(ROUND8_MONEY)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("backend/lib/newAccountGates.test.js"), null, "tests er stadig tests");
  assert.equal(classifyFile("backend/lib/squadEnforcement.test.js"), null);
  assert.equal(classifyRisk(["backend/lib/newAccountGates.js"]).level, "high", "en PR der kun roerer gaten er hoejrisiko");
  assert.equal(classifyRisk(["backend/lib/newAccountGates.js"]).reasons[0], "penge: backend/lib/newAccountGates.js");
  // Bevidst lav risiko: gameplay/kosmetik i samme familier.
  // #8944 (ejer 30/11): academyFlag, seasonFormReset og squadEntryGate er nu traening/data og dermed hoejrisiko.
  for (const f of ["backend/lib/boardGoals.js", "backend/lib/managerParking.js", "backend/lib/seasonLookup.js", "backend/lib/humanTeamFilter.js"]) {
    assert.equal(classifyFile(f), null, `${f} er gameplay, ikke penge/sikkerhed`);
  }
});

test("classifyFile: review-/CI-konfiguration, hooks, lokale vagter, sikkerheds-vaerktoej og login er hoejrisiko (#6657 runde 8)", () => {
  for (const [f, reason] of Object.entries(ROUND8_SECURITY_MERGE)) assert.equal(classifyFile(f), reason, f);
  // Fixtures og tests til hookene, issue-templates og almindeligt vaerktoej er ikke vagter.
  for (const f of [".claude/hooks/test-fixtures/dangerous-env.json", ".claude/hooks/sanitize-secrets-tests/screenshot-data-uri-safe.json",
    ".github/ISSUE_TEMPLATE/bug.yml", ".github/PULL_REQUEST_TEMPLATE.md", "scripts/test-guard-commit-branch.sh", "scripts/test-sanitize-secrets.ps1",
    "scripts/test-block-dangerous-secret-commands.sh", "scripts/lib/patchNotesTransform.test.mjs", "scripts/wave-capacity.mjs",
    "scripts/discord/sweep-daily.mjs", "scripts/monday-numbers.mjs", "scripts/fairplay/3136-segmentation.sql", "frontend/src/pages/RacePage.jsx",
    "frontend/src/components/forum/ForumAuthorIdentity.jsx", "frontend/src/pages/LoginPage.test.jsx"]) {
    assert.equal(classifyFile(f), null, f);
  }
});

test("classifyFile: scripts der skriver til prod er hoejrisiko, men mere specifikke aarsager vinder (#6657 runde 8)", () => {
  for (const [f, reason] of Object.entries(ROUND8_PROD_SCRIPTS)) assert.equal(classifyFile(f), reason, f);
  assert.equal(classifyFile("backend/scripts/endSeasonS2.test.mjs"), null, "tests er stadig tests");
  assert.equal(classifyFile("scripts/ops/railway-log-watch.test.mjs"), null);
  assert.equal(classifyFile("scripts/report-orphan-worktree-dirs.mjs"), null, "worktree-rapport er ikke en prod-skrivning");
});

test("classifyFile: de nye regler er med i CodeRabbit-filtrene (spejlet fil for fil)", () => {
  const { covered } = coderabbitFilters();
  for (const f of [...Object.keys(ROUND8_MONEY), ...Object.keys(ROUND8_SECURITY_MERGE), ...Object.keys(ROUND8_PROD_SCRIPTS)]) {
    if (f.startsWith(".claude/hooks/test-fixtures/")) continue;
    assert.ok(covered(f), `.coderabbit.yaml mangler et filter for ${f}`);
  }
});

// Codex-fund paa #6657 (runde 8, P2): GitHub afkorter PR-fillisten ved 3000 filer. En liste der er kortere end
// PR'ens egen changed_files-taeller maa aldrig kunne give "lav risiko".
test("filesTruncated + classifyRisk: afkortet filliste er hoejrisiko (fail-closed)", () => {
  const docs = (n) => Array.from({ length: n }, (_, i) => `docs/note-${i}.md`);
  assert.equal(filesTruncated(docs(3000), 3001), true);
  assert.equal(filesTruncated(docs(3000), 3000), false, "komplet liste paa loftet er ikke afkortet");
  assert.equal(filesTruncated(docs(5), 5), false);
  assert.equal(filesTruncated(docs(5), null), false, "ukendt taeller, kort liste");
  assert.equal(filesTruncated(docs(3000), null), true, "ukendt taeller og liste paa API-loftet");
  assert.deepEqual(classifyRisk(docs(3), [], { changedFiles: 3 }), { level: "low", reasons: [] });
  const r = classifyRisk(docs(3000), [], { changedFiles: 3250 });
  assert.equal(r.level, "high");
  assert.match(r.reasons[0], /^filliste afkortet: GitHub gav 3000 af 3250 filer/);
  const unknown = classifyRisk(docs(3000));
  assert.equal(unknown.level, "high", "uden changed_files fejler loftet lukket");
  assert.match(unknown.reasons[0], /mindst 3000/);
});

test("evaluateGate: afkortet filliste kraever Claude-review (og lav risiko goer det ikke)", () => {
  const files = Array.from({ length: 3000 }, (_, i) => `docs/note-${i}.md`);
  const base = { author: "x", files, comments: [codexDone], headSha: HEAD };
  const truncated = evaluateGate({ ...base, changedFiles: 3400 });
  assert.equal(truncated.risk.level, "high");
  assert.equal(truncated.ok, false);
  assert.equal(truncated.claude.required, true);
  assert.equal(evaluateGate({ ...base, changedFiles: 3000 }).ok, true, "komplet liste af docs er lav risiko");
  const reviewed = evaluateGate({ ...base, changedFiles: 3400, comments: [codexDone, marker("clean")] });
  assert.equal(reviewed.ok, true, "med Claude-markoer for HEAD kan den afkortede PR passere");
});

test("ejer 20/10: kun P0/P1 (og ukendt grad) blokerer; P2/P3 noteres som opfoelgning", async () => {
  const { evaluateCodex, codexSeverity } = await import("./review-gate.mjs");
  const head = "abc1234def";
  const comments = [{ author: "chatgpt-codex-connector", body: "**Reviewed commit:** `abc1234def`\nCodex Review: Didn't find any major issues." }];
  const reviews = [{ author: "chatgpt-codex-connector", body: "**Reviewed commit:** `abc1234def`", commit: head }];
  const t = (sev, isResolved = false) => ({ author: "chatgpt-codex-connector", isResolved, severity: sev });
  assert.equal(codexSeverity("**<sub>![P2 Badge](https://img)</sub>** Foo"), "P2");
  assert.equal(codexSeverity("ingen badge"), null);
  const p2only = evaluateCodex({ comments, reviews, threads: [t("P2"), t("P3")], headSha: head });
  assert.equal(p2only.ok, true, p2only.detail);
  assert.match(p2only.detail, /2 P2\/P3-fund blokerer ikke/);
  const p1 = evaluateCodex({ comments, reviews, threads: [t("P1"), t("P2")], headSha: head });
  assert.equal(p1.ok, false);
  assert.equal(p1.unresolved, 1);
  const unknown = evaluateCodex({ comments, reviews, threads: [t(null)], headSha: head });
  assert.equal(unknown.ok, false, "ukendt grad blokerer");
});

// ── Ejer 27/10: forældede Codex-traade blokerer ikke efter ren Codex + Claude-markoer paa HEAD ──
const cleanReceipt = (commit) => ({ author: CODEX, association: "NONE", body: `<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Nice work!\n\n**Reviewed commit:** \`${commit.slice(0, 10)}\``, at: "2026-10-15T10:30:00Z" });
const oldP1 = { isResolved: false, author: CODEX, severity: "P1", commit: OLD };
const headP1 = { isResolved: false, author: CODEX, severity: "P1", commit: HEAD };

test("superseded: P1-traad fra aeldre commit blokerer ikke, naar Codex er ren paa HEAD og Claude-markoeren gaelder HEAD", () => {
  const r = evaluateGate({ author: "x", files: ["backend/lib/engine/v4/a.ts"], comments: [codexDone, cleanReceipt(HEAD), marker("clean")], threads: [oldP1], headSha: HEAD });
  assert.equal(r.codex.unresolved, 0);
  assert.equal(r.ok, true);
});

test("superseded: uden Claude-markoer paa HEAD blokerer den gamle traad stadig", () => {
  const r = evaluateGate({ author: "x", files: ["docs/a.md"], comments: [codexDone, cleanReceipt(HEAD)], threads: [oldP1], headSha: HEAD });
  assert.equal(r.codex.unresolved, 1);
  assert.equal(r.ok, false);
});

test("superseded: en blokerende markoer eller en ren kvittering paa et AELDRE commit fjerner ikke traaden", () => {
  assert.equal(evaluateGate({ author: "x", files: ["docs/a.md"], comments: [codexDone, cleanReceipt(HEAD), marker("blocking")], threads: [oldP1], headSha: HEAD }).codex.unresolved, 1);
  assert.equal(evaluateGate({ author: "x", files: ["docs/a.md"], comments: [codexDone, cleanReceipt(OLD), marker("clean")], threads: [oldP1], headSha: HEAD }).codex.unresolved, 1);
});

test("superseded: en traad paa selve HEAD eller uden kendt commit blokerer altid", () => {
  assert.equal(evaluateGate({ author: "x", files: ["docs/a.md"], comments: [codexDone, cleanReceipt(HEAD), marker("clean")], threads: [headP1], headSha: HEAD }).codex.unresolved, 1);
  assert.equal(evaluateGate({ author: "x", files: ["docs/a.md"], comments: [codexDone, cleanReceipt(HEAD), marker("clean")], threads: [{ ...oldP1, commit: null }], headSha: HEAD }).codex.unresolved, 1);
});

// Explicit owner's one-night exception; no general policy replacement.
const nightNow = Date.parse('2026-10-28T22:00:00Z');
const nightCheck = (patch={}) => ({name:'CodeRabbit',head_sha:HEAD,app:{slug:'coderabbitai'},status:'completed',conclusion:'success',output:{summary:'Result: Success - Review completed\nRun ID: test'},...patch});
const nightReview = (patch={}) => ({id:1,user:{login:'coderabbitai[bot]',type:'Bot'},commit_id:HEAD,state:'COMMENTED',submitted_at:'2026-10-27T22:00:00Z',body:'<!-- coderabbit-ai-generated:v1 -->\n**Actionable comments posted: 0**',...patch});
const nightData = (patch={}) => ({number:7313,author:'x',headSha:HEAD,files:['backend/lib/engine/v4/a.ts'],comments:[codexDone,cleanReceipt(HEAD),{author:'NicolaiDolmer',association:'OWNER',body:`<!-- coderabbit-substitute-renewed-20261028: pr=7313 sha=${HEAD} -->`}],reviews:[],threads:[],...patch});
const nightInput = (patch={}) => ({data:nightData(),checkRuns:[nightCheck()],rabbitReviews:[nightReview()],now:nightNow,repo:'NicolaiDolmer/CyclingZone',...patch});
test('night CodeRabbit: exact owner-authorized PR/HEAD, both actual reviews, completed check pass',()=>assert.equal(evaluateCodeRabbitNight(nightInput()).ok,true));
for(const [name,patch] of [
 ['other PR',{data:nightData({number:7314})}],
 ['other repository',{repo:'other/repo'}],
 ['expired',{now:Date.parse('2026-10-29T22:00:00Z')}],
 ['missing time',{now:undefined}],
 ['missing owner mandate',{data:nightData({comments:[codexDone,cleanReceipt(HEAD)]})}],
 ['missing Codex',{data:nightData({comments:[{association:'OWNER',body:`<!-- coderabbit-substitute-renewed-20261028: pr=7313 sha=${HEAD} -->`}]})}],
 ['draft',{data:nightData({draft:true})}],
 ['stale CodeRabbit',{rabbitReviews:[nightReview({commit_id:OLD})],checkRuns:[nightCheck({head_sha:OLD})]}],
 ['untrusted bot alone',{rabbitReviews:[nightReview({user:{login:'other',type:'Bot'}})],checkRuns:[]}],
 ['issues present',{rabbitReviews:[nightReview({body:'**Actionable comments posted: 1**'})]}],
 ['empty bot reply without completed review',{rabbitReviews:[nightReview({body:''})],checkRuns:[nightCheck({output:{summary:'Reply posted'}})]}],
 ['no check',{checkRuns:[]}],
 ['duplicate checks',{checkRuns:[nightCheck(),nightCheck()]}],
 ['wrong check app',{checkRuns:[nightCheck({app:{slug:'other'}})]}],
 ['stale check',{checkRuns:[nightCheck({head_sha:OLD})]}],
 ['running check',{checkRuns:[nightCheck({status:'in_progress',conclusion:null})]}],
 ['skipped check',{checkRuns:[nightCheck({conclusion:'skipped'})]}],
 ['open Rabbit thread',{data:nightData({threads:[{author:'coderabbitai[bot]',isResolved:false,commit:HEAD}]})}],
])test(`night CodeRabbit fails closed: ${name}`,()=>assert.equal(evaluateCodeRabbitNight(nightInput(patch)).ok,false));

test('night CodeRabbit: completed check alone cannot replace the review receipt',()=>assert.equal(evaluateCodeRabbitNight(nightInput({rabbitReviews:[]})).ok,false));
test('night CodeRabbit blocks body-only Major findings despite matching thread count',()=>assert.equal(evaluateCodeRabbitNight(nightInput({rabbitReviews:[nightReview({body:'**Actionable comments posted: 0**\nOutside diff range comments: Major finding'})]})).ok,false));
test('night CodeRabbit: skipped success text cannot count as a completed review',()=>assert.equal(evaluateCodeRabbitNight(nightInput({checkRuns:[nightCheck({output:{summary:'Review skipped'}})]})).ok,false));
test('night CodeRabbit: MEMBER cannot grant the owner exception',()=>assert.equal(evaluateCodeRabbitNight(nightInput({data:nightData({comments:[codexDone,cleanReceipt(HEAD),{author:'NicolaiDolmer',association:'MEMBER',body:`<!-- coderabbit-substitute-renewed-20261028: pr=7313 sha=${HEAD} -->`}]})})).ok,false));
test('night CodeRabbit: renewal excludes formerly allowed PR 7311',()=>assert.equal(evaluateCodeRabbitNight(nightInput({data:nightData({number:7311,comments:[codexDone,cleanReceipt(HEAD),{author:'NicolaiDolmer',association:'OWNER',body:`<!-- coderabbit-substitute-renewed-20261028: pr=7311 sha=${HEAD} -->`}]})})).ok,false));
test('CodeRabbit severity is read only from its explicit header',()=>{
 assert.equal(codeRabbitSeverity('**<picture><img src="x"></picture> Minor** · **Functional Correctness**'),'P2');
 assert.equal(codeRabbitSeverity('**Major** · **Functional Correctness**'),'P1');
 assert.equal(codeRabbitSeverity('**Critical** · **Security**'),'P0');
 assert.equal(codeRabbitSeverity('Minor in an ordinary paragraph'),null);
 // #7358 (CodeQL #383): indlejrede/ufuldstændige tags renses helt.
 assert.equal(codeRabbitSeverity('**<<b>img src=x>Major** · **Security**'),'P1');
 assert.equal(codeRabbitSeverity('**<sc<script>ript> Minor** · **Docs**'),'P2');
});
test('night CodeRabbit preserves owner P2 follow-up policy without changing normal gate',()=>{
 const r=evaluateCodeRabbitNight(nightInput({data:nightData({threads:[{author:'coderabbitai[bot]',isResolved:false,commit:HEAD,reviewId:1,rabbitSeverity:'P2'}]}),rabbitReviews:[nightReview({body:'**Actionable comments posted: 1**'})]}));
 assert.equal(r.ok,true);assert.equal(r.notes,1);
});
test('night CodeRabbit still blocks an explicit Major thread',()=>assert.equal(evaluateCodeRabbitNight(nightInput({data:nightData({threads:[{author:'coderabbitai[bot]',isResolved:false,commit:HEAD,rabbitSeverity:'P1'}]}),rabbitReviews:[nightReview({body:'**Actionable comments posted: 1**'})]})).ok,false));

test('night CodeRabbit reconciles repeated HEAD reviews with their own threads',()=>{
 const data=nightData({threads:[{author:'coderabbitai',commit:HEAD,reviewId:1,isResolved:false,rabbitSeverity:'P2'}]});
 const rabbitReviews=[nightReview({body:'**Actionable comments posted: 1**'}),nightReview({id:2,submitted_at:'2026-10-27T23:00:00Z'})];
 assert.equal(evaluateCodeRabbitNight(nightInput({data,rabbitReviews})).ok,true);
});
test('night CodeRabbit scans earlier HEAD bodies even after a clean repeated review',()=>{
 const rabbitReviews=[nightReview({body:'**Actionable comments posted: 0**\nMajor body-only finding'}),nightReview({id:2,submitted_at:'2026-10-27T23:00:00Z'})];
 assert.equal(evaluateCodeRabbitNight(nightInput({rabbitReviews})).ok,false);
});
test('night CodeRabbit rejects HEAD threads without an originating review',()=>{
 const data=nightData({threads:[{author:'coderabbitai',commit:HEAD,reviewId:99,isResolved:true,rabbitSeverity:'P2'}]});
 assert.equal(evaluateCodeRabbitNight(nightInput({data})).ok,false);
});


const zeroSummary = (patch={}) => ({author:'coderabbitai[bot]',authorType:'Bot',at:'2026-10-27T22:00:30Z',body:`No actionable comments were generated in the recent review.\nReviewing files that changed from the base of the PR and between ${OLD} and ${HEAD}.`,...patch});
const zeroInput = (summaryPatch={},checkPatch={}) => nightInput({data:nightData({comments:[...nightData().comments,zeroSummary(summaryPatch)]}),rabbitReviews:[],checkRuns:[nightCheck({started_at:'2026-10-27T22:00:00Z',completed_at:'2026-10-27T22:01:00Z',...checkPatch})]});
test('night CodeRabbit accepts documented zero-issue bot summary bound to reviewed HEAD and check window',()=>assert.equal(evaluateCodeRabbitNight(zeroInput()).ok,true));
for(const [name,patch,checkPatch] of [
 ['human copy',{authorType:'User'}],['other author',{author:'other[bot]'}],['stale head',{body:zeroSummary().body.replaceAll(HEAD,OLD)}],['old summary',{at:'2026-10-27T21:59:59Z'}],['future summary',{at:'2026-10-27T22:02:01Z'}],['missing timestamp',{at:null}],['missing review window',{}, {started_at:null}],['not explicitly clean',{body:zeroSummary().body.replace('No actionable','Some actionable')}],
])test(`night zero-issue receipt rejects ${name}`,()=>assert.equal(evaluateCodeRabbitNight(zeroInput(patch,checkPatch)).ok,false));
test('night zero summary never hides an earlier blocking review body',()=>{
 const i=zeroInput();i.rabbitReviews=[nightReview({body:'**Actionable comments posted: 0**\nMajor body-only finding'})];
 assert.equal(evaluateCodeRabbitNight(i).ok,false);
});

test('night CodeRabbit rejects body-only blockers in a trusted clean-summary even with a clean formal review',()=>{
 const i=zeroInput({body:zeroSummary().body+'\nMajor body-only finding'});i.rabbitReviews=[nightReview()];
 assert.equal(evaluateCodeRabbitNight(i).ok,false);
});

test('night CodeRabbit retains an older same-HEAD summary blocker after a newer clean receipt',()=>{
 const i=zeroInput();i.data.comments.push(zeroSummary({at:'2026-10-27T21:00:00Z',body:zeroSummary().body+'\nMajor body-only finding'}));
 assert.equal(evaluateCodeRabbitNight(i).ok,false);
});

test('night CodeRabbit retains blockers in Markdown quoted summaries',()=>{
 const i=zeroInput();i.data.comments.push(zeroSummary({body:zeroSummary().body.split('\n').map(l=>'  > '+l).join('\n')+'\nMajor body-only finding'}));
 assert.equal(evaluateCodeRabbitNight(i).ok,false);
});
test('night CodeRabbit accepts an authentic Markdown quoted zero summary',()=>{
 assert.equal(evaluateCodeRabbitNight(zeroInput({body:zeroSummary().body.split('\n').map(l=>'  > '+l).join('\n')})).ok,true);
});

test('night CodeRabbit accepts observed Last reviewed commit marker plus actual zero verdict',()=>{
 assert.equal(evaluateCodeRabbitNight(zeroInput({body:`> - Last reviewed commit: ${HEAD}\nNo actionable comments were generated in the recent review.`})).ok,true);
});
test('night CodeRabbit rejects contradictory same-summary HEAD claims even with a formal clean review',()=>{
 const i=zeroInput({body:zeroSummary().body+`\n> - Last reviewed commit: ${OLD}`});i.rabbitReviews=[nightReview()];
 assert.equal(evaluateCodeRabbitNight(i).ok,false);
});

test('renewal rejects the expired mandate marker even on the same HEAD',()=>{
 const data=nightData();data.comments=data.comments.map(c=>({...c,body:c.body?.replace('coderabbit-substitute-renewed-20261028:','coderabbit-substitute:')}));
 assert.equal(evaluateCodeRabbitNight(nightInput({data})).ok,false);
});
test('renewal remains valid immediately before its fixed deadline',()=>{
 assert.equal(evaluateCodeRabbitNight(nightInput({now:Date.parse('2026-10-29T21:59:59Z')})).ok,true);
});

// ── #8944 punkt 1 (ejer 30/11): traening og data kraever Codex + Claude ─────

const TRAINING_DATA_8944 = Object.freeze({
  "backend/lib/training.js": "traening",
  "backend/lib/dailyTraining.js": "traening",
  "backend/lib/trainNow.js": "traening",
  "backend/lib/trainingWeekPriority.js": "traening",
  "backend/lib/developmentXp.ts": "traening",
  "backend/lib/riderProgression.js": "traening",
  "backend/lib/potentialEstimateWriter.js": "traening",
  "backend/lib/riderFatigueNow.js": "traening",
  "backend/lib/seasonInjuryReset.js": "traening",
  "backend/lib/riderWear6110.js": "traening",
  "backend/lib/archetypePhysiology.js": "traening",
  "backend/lib/youthSeatPlan.js": "data",
  "backend/lib/youthPoolAssignment.js": "data",
  "backend/lib/academyGenerator.js": "data",
  "backend/lib/aiTeamRetirement.js": "data",
  "backend/lib/starterSquadAllocator.js": "data",
  "backend/lib/calendarGameDayRepair.js": "data",
  "backend/lib/riderOwnershipAudit.ts": "data",
  "backend/lib/riderRelease8153.js": "data",
  "backend/lib/countriesSeed.js": "data",
  "backend/lib/peakLeadupAllRows8180Flag.js": "traening",
  "backend/lib/riderPrognosis.js": "traening",
  "backend/lib/conditionModelV2.js": "traening",
  "backend/lib/medicalEffects.js": "traening",
  "backend/lib/conditionIllness.js": "traening",
  "backend/lib/trainNowInstantRecovery7737.js": "traening",
});

test("classifyFile: traening/udvikling og data er hoejrisiko (#8944)", () => {
  for (const [f, reason] of Object.entries(TRAINING_DATA_8944)) assert.equal(classifyFile(f), reason, f);
  // Tests er stadig tests; mere specifikke aarsager vinder paa navnet.
  assert.equal(classifyFile("backend/lib/training.test.js"), null);
  assert.equal(classifyFile("backend/scripts/backfillRiderTypes.js"), "prod-script");
  assert.equal(classifyFile("backend/lib/betaResetService.js"), "database");
  assert.equal(classifyFile("backend/lib/academyIntake.js"), "penge");
  // Visning uden for backend er ikke traening/data.
  assert.equal(classifyFile("frontend/src/pages/TrainingPage.jsx"), null);
  assert.equal(classifyFile("backend/lib/fictionalRiderMixPresets.js"), null, "Presets er ikke reset");
  // #8935-filerne: ungdomspladser er data, og hele PR'en kraever Claude oven i Codex.
  assert.equal(classifyRisk(["backend/lib/youthSeatPlan.js", "docs/YOUTH_RULES.md"]).level, "high");
  const head = "e".repeat(40);
  const codexOnHead = { author: "chatgpt-codex-connector[bot]", body: "Codex Review: Didn't find any major issues.", commit: head };
  const gate = evaluateGate({ author: "x", files: ["backend/lib/youthSeatPlan.js"], reviews: [codexOnHead], headSha: head });
  assert.equal(gate.codex.ok, true, "Codex er groen");
  const medical = evaluateGate({ author: "x", files: ["backend/lib/medicalEffects.js"], reviews: [codexOnHead], headSha: head });
  assert.equal(medical.ok, false, "Codex alene er ikke nok paa skade-/restitutionsberegning (Codex P1 #8949)");
  assert.equal(gate.ok, false, "Codex alene er ikke nok paa data");
  assert.match(gate.claude.detail, /mangler Claude-review-markoer/);
});

test("mergeVerdict: groen kun naar gaten er groen paa praecis det pinnede hoved (#8944)", () => {
  const head = "c".repeat(40);
  const green = { ok: true, risk: { level: "high" }, summary: "OK" };
  const red = { ok: false, risk: { level: "high" }, summary: "BLOKERET (hoejrisiko): Codex - 3 uloest(e) P0/P1-fund fra Codex" };
  assert.deepEqual(mergeVerdict(green, head, head), { ok: true, headSha: head, reason: "review-gate groen paa HEAD ccccccc (hoejrisiko: Codex + Claude)" });
  assert.equal(mergeVerdict(green, head, "").ok, true, "uden pinnet hoved gaelder det aktuelle");
  assert.equal(mergeVerdict(green, head.toUpperCase(), head).ok, true);
  const r = mergeVerdict(red, head, head);
  assert.equal(r.ok, false);
  assert.match(r.reason, /roed paa HEAD ccccccc: BLOKERET.*3 uloest/);
  assert.equal(mergeVerdict(green, head, "d".repeat(40)).ok, false, "andet hoved end det pinnede");
  assert.equal(mergeVerdict(green, null, head).ok, false, "ukendt hoved");
  assert.equal(mergeVerdict(green, "cccccccc", "").ok, false, "forkortet hoved godtages ikke");
  assert.equal(mergeVerdict(null, head, head).ok, false, "ingen evaluering");
  assert.equal(mergeVerdict({ ok: "true" }, head, head).ok, false, "kun boolsk true");
});
