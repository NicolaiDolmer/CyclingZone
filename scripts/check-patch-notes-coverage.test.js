const test = require("node:test");
const assert = require("node:assert/strict");

const {
  isUserFacingFile,
  classifyFiles,
  hasCoverageOptOut: hasOptOut,
  evaluate,
} = require("./check-patch-notes-coverage.js");

const { main } = require("./check-patch-notes-coverage.js");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

test("#8961 marketing/lib runtime cannot bypass coverage", () => {
  assert.equal(isUserFacingFile("marketing/lib/t.ts"), true);
  assert.equal(evaluate({changedFiles: ["marketing/lib/t.ts"], prBody: ""}).flagged, true);
  assert.equal(isUserFacingFile("marketing/lib/attribution.test.ts"), false);
});

test("#8961 covers backend runtime, marketing and non-code frontend assets", () => {
  for (const file of ["backend/lib/aiTeamFrozenState8614.js", "backend/api/flags.js", "backend/cron.js",
    "marketing/src/pages/index.astro", "marketing/public/hero.webp", "frontend/public/favicon.svg", "frontend/src/data/config.json"]) {
    assert.equal(isUserFacingFile(file), true, file);
  }
});

test("#8961 excludes specs, fixtures, declarations and operations", () => {
  for (const file of ["frontend/src/page.spec.tsx", "frontend/src/env.d.ts", "frontend/src/__tests__/page.tsx",
    "backend/lib/__fixtures__/scenario.js", "backend/lib/thing.test.mjs", "backend/scripts/ops/reset.mjs",
    "marketing/tests/landing.spec.ts", "marketing/package-lock.json"]) {
    assert.equal(isUserFacingFile(file), false, file);
  }
});

test("#8961 only accepts an explicit exception with a real same-line reason", () => {
  assert.equal(hasOptOut("## Patch notes\nIngen patch note: intern refaktorering\n"), true);
  assert.equal(hasOptOut("Ingen patch note: slukket kontakt example_flag; note ved tænding"), true);
  for (const body of ["Ingen patch note:", "Ingen patch note: \n## Test", "Ingen patch note: <grund>",
    "<!-- Ingen patch note: eksempel -->", "<!--\nIngen patch note: eksempel\n-->",
    "```\nIngen patch note: eksempel\n```", "text Ingen patch note: reason"]) {
    assert.equal(hasOptOut(body), false, body);
  }
});

test("#8961 deleted fragments do not cover player changes", () => {
  assert.equal(evaluate({changedFiles: ["frontend/src/App.jsx", "frontend/src/data/patch-notes/pending/8961-note.json"],
    noteFiles: [], prBody: ""}).flagged, true);
});

test("#8961 main returns blocking and passing exit codes", () => {
  const check = (changedFiles, prBody = "") => main({readChanges: () => ({changedFiles, noteFiles: changedFiles}),
    readEvent: () => ({body: prBody}), log: () => {}, env: {}});
  assert.equal(check(["frontend/src/App.jsx"]), 1);
  assert.equal(check(["frontend/src/App.jsx"], "Ingen patch note: intern omlægning"), 0);
  assert.equal(check(["scripts/tool.js"]), 0);
});

test("#8961 measurement errors fail closed", () => {
  for (const failure of ["readChanges", "readEvent"]) {
    assert.equal(main({readChanges: () => ({changedFiles: [], noteFiles: []}), readEvent: () => null,
      [failure]: () => { throw new Error("measurement unavailable"); }, log: () => {}, env: {}}), 1);
  }
});

test("#8961 CLI fails when the base ref is unavailable", () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, "check-patch-notes-coverage.js")], {
    encoding: "utf8", env: {...process.env, PATCH_NOTES_BASE_REF: "refs/heads/nonexistent-8961", GITHUB_EVENT_PATH: ""},
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /could not evaluate/i);
});

test("#8961 workflow rechecks PR-body edits, respects drafts and uses actual PR SHAs", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/patch-notes-coverage-check.yml"), "utf8");
  assert.match(workflow, /types:.*edited/);
  assert.match(workflow, /if:.*!github.event.pull_request.draft/);
  assert.match(workflow, /name: patch-notes-coverage\r?\n/);
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /PATCH_NOTES_BASE_REF:.*pull_request.base.sha/);
  assert.match(workflow, /PATCH_NOTES_HEAD_REF:.*pull_request.head.sha/);
});

test("#8961 preserves the close-out generator's data-path export", () => {
  assert.equal(require("./check-patch-notes-coverage.js").PATCH_NOTES_DATA_FILE, "frontend/src/data/patchNotes.js");
});

test("#8961 historical close-out parsing cannot bypass new coverage decisions", () => {
  const body = "patch-notes: n/a - historical internal change";
  assert.equal(require("./check-patch-notes-coverage.js").hasOptOut(body), true);
  assert.equal(evaluate({changedFiles: ["frontend/src/App.jsx"], prBody: body}).flagged, true);
});

// ---- File classification -------------------------------------------------

test("isUserFacingFile: frontend/src component/page files are user-facing", () => {
  assert.equal(isUserFacingFile("frontend/src/pages/RacesPage.jsx"), true);
  assert.equal(isUserFacingFile("frontend/src/components/admin/SeasonCycleSection.jsx"), true);
  assert.equal(isUserFacingFile("frontend/src/lib/logEvent.js"), true);
  assert.equal(isUserFacingFile("frontend/src/App.css"), true);
});

test("isUserFacingFile: locales files are user-facing", () => {
  assert.equal(isUserFacingFile("frontend/public/locales/en/banners.json"), true);
  assert.equal(isUserFacingFile("frontend/public/locales/da/banners.json"), true);
});

test("isUserFacingFile: test files under frontend/src are excluded", () => {
  assert.equal(isUserFacingFile("frontend/src/App.authRestore.test.js"), false);
  assert.equal(isUserFacingFile("frontend/src/pages/PatchNotesPage.test.js"), false);
  assert.equal(isUserFacingFile("frontend/src/components/admin/sections/BalanceDriftWatchSection.guard.test.js"), false);
});

test("isUserFacingFile: runtime and assets count, docs and migrations are separate", () => {
  assert.equal(isUserFacingFile("backend/routes/api.js"), true);
  assert.equal(isUserFacingFile("frontend/public/favicon.svg"), true);
  assert.equal(isUserFacingFile("docs/NOW.md"), false);
  assert.equal(isUserFacingFile("database/2026-05-16-app-config.sql"), false);
});

test("classifyFiles: editing the numbered log does not replace a pending fragment", () => {
  const { patchNoteTouched } = classifyFiles([
    "frontend/src/pages/RacesPage.jsx",
    "frontend/src/data/patchNotes.js",
  ]);
  assert.equal(patchNoteTouched, false);
});

test("#8346 classifyFiles: a new pending fragment counts as a patch note", () => {
  const { userFacingFiles, patchNoteTouched } = classifyFiles([
    "frontend/src/pages/RacesPage.jsx",
    "frontend/src/data/patch-notes/pending/8069-planning-deadline.json",
  ]);
  assert.equal(patchNoteTouched, true);
  assert.deepEqual(userFacingFiles, ["frontend/src/pages/RacesPage.jsx"]);
});

test("#8346 classifyFiles: the fragment README is not a patch note", () => {
  const { patchNoteTouched } = classifyFiles([
    "frontend/src/pages/RacesPage.jsx",
    "frontend/src/data/patch-notes/README.md",
  ]);
  assert.equal(patchNoteTouched, false);
});

test("classifyFiles: PatchNotesPage.jsx alone does not count as the data file", () => {
  // The rendering component is not the source of truth; frontend/src/data/patchNotes.js is.
  const { patchNoteTouched } = classifyFiles([
    "frontend/src/pages/RacesPage.jsx",
    "frontend/src/pages/PatchNotesPage.jsx",
  ]);
  assert.equal(patchNoteTouched, false);
});

// ---- Opt-out / skip parsing ------------------------------------------------

test("hasOptOut: matches the explicit convention", () => {
  assert.equal(hasOptOut("Some body text.\n\nIngen patch note: pure refactor, no UI change\n"), true);
});

test("hasOptOut: the old convention no longer bypasses coverage", () => {
  assert.equal(hasOptOut("PATCH-NOTES: N/A — internal tooling only"), false);
  assert.equal(hasOptOut("patch-notes: n/a – docs cleanup"), false);
});

test("hasOptOut: does not match free-text prose without the marker", () => {
  assert.equal(hasOptOut("Ingen brugerrettet UI-ændring i denne PR."), false);
  assert.equal(hasOptOut("This is a refactor er ikke brugerrettet, see body."), false);
});

test("hasOptOut: requires a reason after the dash, not just the marker", () => {
  assert.equal(hasOptOut("patch-notes: n/a"), false);
  assert.equal(hasOptOut("patch-notes: n/a —"), false);
});

test("labels never bypass coverage for player code", () => {
  for (const labels of [["docs-only"], ["backend-only"], [], undefined]) {
    assert.equal(evaluate({changedFiles: ["frontend/src/App.jsx"], labels, prBody: ""}).flagged, true);
  }
});

// ---- Design principle 5 (#3564): prove the guard against #623's 4 known
// real misses. File lists below are the ACTUAL changed files from the merge
// commits (verified against git history: 0b645cb9, d1173aa3, c97c413b,
// 8befaca1) — not synthetic examples.

test("known miss #601 (payroll-summary, 0b645cb9): would have been flagged", () => {
  const changedFiles = [
    "backend/lib/economyEngine.js",
    "backend/lib/economyInvariants.test.js",
    "backend/lib/loanEngine.js",
    "backend/lib/seasonTransition.js",
    "backend/lib/seasonTransition.test.js",
    "backend/routes/api.js",
    "frontend/src/components/admin/SeasonCycleSection.jsx",
  ];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, true);
  assert.ok(result.userFacingFiles.includes("frontend/src/components/admin/SeasonCycleSection.jsx"));
  assert.ok(result.userFacingFiles.includes("backend/lib/economyEngine.js"));
});

test("known miss #456 (survey-CTA banner, d1173aa3): would have been flagged", () => {
  const changedFiles = [
    "database/2026-05-16-app-config.sql",
    "docs/NOW.md",
    "frontend/public/locales/da/banners.json",
    "frontend/public/locales/en/banners.json",
    "frontend/src/components/SurveyBanner.jsx",
    "frontend/src/i18n/index.js",
    "frontend/src/lib/logEvent.js",
    "frontend/src/pages/DashboardPage.jsx",
  ];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, true);
  assert.equal(result.userFacingFiles.length, 6);
  assert.ok(result.userFacingFiles.includes("frontend/src/components/SurveyBanner.jsx"));
  assert.ok(result.userFacingFiles.includes("frontend/public/locales/da/banners.json"));
});

test("known miss #145 (bid-input clearing bug, c97c413b): would have been flagged", () => {
  const changedFiles = ["frontend/src/pages/AuctionsPage.jsx"];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, true);
  assert.deepEqual(result.userFacingFiles, ["frontend/src/pages/AuctionsPage.jsx"]);
});

test("known miss #112 (xlsx ArrayBuffer security fix, 8befaca1): would have been flagged", () => {
  const changedFiles = ["frontend/src/pages/RacesPage.jsx"];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, true);
  assert.deepEqual(result.userFacingFiles, ["frontend/src/pages/RacesPage.jsx"]);
});

// ---- Non-flagging controls (must NOT fire) ---------------------------------

test("control: same shape as #601 but with a pending fragment", () => {
  const changedFiles = [
    "backend/routes/api.js",
    "frontend/src/components/admin/SeasonCycleSection.jsx",
    "frontend/src/data/patch-notes/pending/601-note.json",
  ];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, false);
  assert.equal(result.reason, "patch-notes-updated");
});

test("control: docs-only label cannot suppress a player change", () => {
  const changedFiles = ["frontend/src/pages/AuctionsPage.jsx"];
  const result = evaluate({ changedFiles, prBody: "", labels: ["docs-only"], patchNotesContent: "" });
  assert.equal(result.flagged, true);
  assert.equal(result.reason, "missing-patch-note");
});

test("control: explicit opt-out line in PR body suppresses the flag", () => {
  const changedFiles = ["frontend/src/pages/AuctionsPage.jsx"];
  const body = "## Hvad\nRefactor.\n\nIngen patch note: internal refactor, no behaviour change\n";
  const result = evaluate({ changedFiles, prBody: body, labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, false);
  assert.equal(result.reason, "opt-out-line");
});

test("control: backend runtime alone still requires coverage", () => {
  const changedFiles = ["backend/lib/economyEngine.js", "backend/routes/api.js"];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, true);
  assert.equal(result.reason, "missing-patch-note");
});

test("control: test-file-only frontend change never flags", () => {
  const changedFiles = ["frontend/src/App.authRestore.test.js"];
  const result = evaluate({ changedFiles, prBody: "", labels: [], patchNotesContent: "" });
  assert.equal(result.flagged, false);
  assert.equal(result.reason, "no-user-facing-files");
});

test("#8346 control: a pending fragment satisfies the guard, and no version is suggested", () => {
  const changedFiles = [
    "frontend/src/pages/AuctionsPage.jsx",
    "frontend/src/data/patch-notes/pending/8260-auto-bid-colour.json",
  ];
  const result = evaluate({ changedFiles, prBody: "", labels: [] });
  assert.equal(result.flagged, false);
  assert.equal(result.reason, "patch-notes-updated");
  assert.equal(evaluate({ changedFiles: ["frontend/src/pages/AuctionsPage.jsx"], prBody: "", labels: [] }).suggestedVersion, undefined);
});

// Actual complete changed-file lists from the #8961 audit, fetched via gh pr view.
const historicalPRs = [
  {
    "pr": 8823,
    "changedFiles": [
      "backend/lib/__fixtures__/aiTeamFrozenState8614.golden.json",
      "backend/lib/__fixtures__/aiTeamFrozenState8614Race.golden.json",
      "backend/lib/__fixtures__/aiTeamFrozenState8614RaceScenarios.js",
      "backend/lib/__fixtures__/aiTeamFrozenState8614Scenarios.js",
      "backend/lib/__fixtures__/aiTeamFrozenState8614Settle.golden.json",
      "backend/lib/__fixtures__/aiTeamFrozenState8614SettleScenarios.js",
      "backend/lib/aiTeamFrozenState8614.js",
      "backend/lib/aiTeamFrozenState8614.test.js",
      "backend/lib/featureStage.js",
      "backend/lib/raceRunner.js",
      "backend/lib/seasonTransition.js",
      "backend/lib/seasonTransitionReadiness.js",
      "backend/lib/stageFlagCatalog.js",
      "backend/lib/trainingDateClose.js",
      "backend/lib/trainingSettleRaceSession7982.js",
      "backend/scripts/ops/aiTeamFrozenReset8614.mjs",
      "database/2026-11-26-8614-ai-team-frozen-state-flag.sql",
      "docs/FEATURE_REGISTRY.yml",
      "docs/FEATURE_STATUS.md",
      "docs/RACE_ENGINE_RULES.md",
      "docs/TRAINING_RULES.md"
    ],
    "flagged": true
  },
  {
    "pr": 8730,
    "changedFiles": [
      ".claude/learnings/2026-11-25-race-hero-layout-shift.md",
      "frontend/src/components/race/v6/V6RaceHeroCard.tsx",
      "frontend/src/components/spoiler/SpoilerShield.tsx",
      "frontend/src/components/spoiler/useRacePageSpoiler.tsx",
      "frontend/src/components/spoiler/useSpoilerShield.ts",
      "frontend/src/pages/RaceDetailPage.jsx",
      "frontend/tests/e2e/8409-spoiler-cover.spec.ts",
      "pr-screens/8709-race-layout-shift.png"
    ],
    "flagged": true
  },
  {
    "pr": 8731,
    "changedFiles": [
      "frontend/src/pages/RidersPage.jsx",
      "frontend/tests/e2e/8709-rider-search.spec.ts",
      "pr-screens/8709-rider-search-loading.png"
    ],
    "flagged": true
  },
  {
    "pr": 8732,
    "changedFiles": [
      ".claude/learnings/2026-11-26-8732-login-namespace-shell.md",
      "frontend/src/App.authRestore.test.js",
      "frontend/src/App.jsx",
      "frontend/src/components/race/stagePageV2/StageTabV2.tsx",
      "frontend/src/components/rider/profile/RiderPalmaresTab.jsx",
      "frontend/src/i18n/index.js",
      "frontend/src/i18n/messages.da.js",
      "frontend/src/i18n/messages.es.ts",
      "frontend/src/i18n/messages.fr.ts",
      "frontend/src/i18n/messages.nl.ts",
      "frontend/src/pages/DashboardPage.jsx",
      "frontend/src/pages/FinancePage.jsx",
      "frontend/src/pages/RiderStatsPage.jsx",
      "frontend/tests/e2e/auth-landing.spec.ts",
      "frontend/tests/e2e/dashboard-stable-loading.spec.ts",
      "scripts/i18n-check-namespace-inline.mjs"
    ],
    "flagged": true
  },
  {
    "pr": 8733,
    "changedFiles": [
      "frontend/src/pages/RiderStatsPage.jsx",
      "frontend/tests/e2e/8709-rider-profile.spec.ts",
      "frontend/typecheck-baseline.json",
      "pr-screens/8709-rider-profile-loading.png"
    ],
    "flagged": true
  },
  {
    "pr": 8734,
    "changedFiles": [
      "backend/lib/potentialEstimateRead.routes.test.js",
      "backend/routes/api.js",
      "frontend/src/App.authRestore.test.js",
      "frontend/src/App.jsx",
      "frontend/src/components/Layout.jsx",
      "frontend/src/lib/academyNavVisibility.js",
      "frontend/src/lib/academyNavVisibility.test.js",
      "frontend/src/lib/featureFlagRequests.test.ts",
      "frontend/src/lib/featureFlagRequests.ts",
      "frontend/src/lib/userProfile.jsx",
      "frontend/src/lib/userProfile.test.js",
      "frontend/src/lib/userProfileCache.js",
      "frontend/src/preview/mockHandlers.js",
      "frontend/tests/e2e/season-start-guide.spec.js",
      "frontend/typecheck-baseline.json"
    ],
    "flagged": true
  },
  {
    "pr": 8832,
    "changedFiles": [
      "backend/api/featureFlagsApi.test.js",
      "backend/lib/stageFlagCatalog.js",
      "database/2026-11-26-8725-sentence-case-flag.sql",
      "docs/FEATURE_REGISTRY.yml",
      "docs/FEATURE_STATUS.md",
      "docs/design/PAGE_TEMPLATES.md",
      "docs/design/TASTE.md",
      "frontend/pr-screens/8725/menu-390-efter-da.png",
      "frontend/pr-screens/8725/menu-390-foer-da.png",
      "frontend/pr-screens/8725/rytterdatabase-1440-efter-da.png",
      "frontend/pr-screens/8725/rytterdatabase-1440-foer-da.png",
      "frontend/pr-screens/8725/rytterdatabase-390-efter-da.png",
      "frontend/pr-screens/8725/rytterdatabase-390-foer-da.png",
      "frontend/pr-screens/8725/rytterprofil-1440-efter-da.png",
      "frontend/pr-screens/8725/rytterprofil-1440-foer-da.png",
      "frontend/pr-screens/8725/rytterprofil-390-efter-da.png",
      "frontend/pr-screens/8725/rytterprofil-390-foer-da.png",
      "frontend/pr-screens/8725/shots.mjs",
      "frontend/pr-screens/8816/annoteret-idag-efter.png",
      "frontend/pr-screens/8816/menu-1440-efter-lys.png",
      "frontend/pr-screens/8816/menu-1440-efter-moerk.png",
      "frontend/pr-screens/8816/menu-1440-foer-lys.png",
      "frontend/pr-screens/8816/menu-1440-foer-moerk.png",
      "frontend/pr-screens/8816/menu-390-efter-lys.png",
      "frontend/pr-screens/8816/menu-390-efter-moerk.png",
      "frontend/pr-screens/8816/menu-390-foer-lys.png",
      "frontend/pr-screens/8816/menu-390-foer-moerk.png",
      "frontend/pr-screens/8816/rytterprofil-1440-efter.png",
      "frontend/pr-screens/8816/rytterprofil-1440-foer.png",
      "frontend/pr-screens/8816/rytterprofil-390-efter.png",
      "frontend/pr-screens/8816/rytterprofil-390-foer.png",
      "frontend/pr-screens/8816/shots.mjs",
      "frontend/public/locales/da/common.json",
      "frontend/public/locales/en/common.json",
      "frontend/src/components/DiscordJoinLink.jsx",
      "frontend/src/components/Layout.jsx",
      "frontend/src/components/Layout.nav8816.test.ts",
      "frontend/src/components/rider/PotentialEstimate.tsx",
      "frontend/src/components/rider/RiderTypeBadge.jsx",
      "frontend/src/components/rider/profile/RiderAbilityHistoryPro.jsx",
      "frontend/src/components/rider/profile/RiderDevelopmentTab.jsx",
      "frontend/src/components/rider/profile/RiderHistoryTab.jsx",
      "frontend/src/components/rider/profile/RiderInterestTab.jsx",
      "frontend/src/components/rider/profile/RiderPalmaresTab.jsx",
      "frontend/src/components/rider/profile/RiderPhysiologyTab.jsx",
      "frontend/src/components/rider/profile/RiderProfileHero.jsx",
      "frontend/src/components/rider/profile/RiderResultsTab.jsx",
      "frontend/src/components/rider/profile/RiderScoutingTab.jsx",
      "frontend/src/components/rider/profile/RiderSwitcherBar.jsx",
      "frontend/src/components/rider/profile/RiderTrainingScoreCard.tsx",
      "frontend/src/components/rider/profile/RiderTrainingTab.jsx",
      "frontend/src/components/rider/profile/RiderTypeRadar.jsx",
      "frontend/src/components/ui/CollapsibleSection.jsx",
      "frontend/src/components/ui/DataTable.jsx",
      "frontend/src/components/ui/Divider.jsx",
      "frontend/src/components/ui/HeroStats.jsx",
      "frontend/src/components/ui/RiderHoverCard.tsx",
      "frontend/src/components/ui/Section.jsx",
      "frontend/src/components/ui/badgeStyles.js",
      "frontend/src/components/ui/chipStyles.js",
      "frontend/src/components/ui/dataTableStyles.js",
      "frontend/src/components/ui/fieldStyles.js",
      "frontend/src/components/ui/sentenceCase.ts",
      "frontend/src/components/ui/tableStyles.js",
      "frontend/src/index.css",
      "frontend/src/lib/navOpenGroups.test.ts",
      "frontend/src/lib/navOpenGroups.ts",
      "frontend/src/lib/sentenceCaseFlag.test.ts",
      "frontend/src/lib/sentenceCaseFlag.ts",
      "frontend/src/pages/RiderStatsPage.jsx",
      "frontend/src/preview/betaAccessMock.js"
    ],
    "flagged": true
  },
  {
    "pr": 8958,
    "changedFiles": [
      "database/2026-12-01-8719-roadmap-prioritering.sql",
      "docs/FEATURE_REGISTRY.yml",
      "docs/FEATURE_STATUS.md",
      "docs/MASTERPLAN.md"
    ],
    "flagged": false
  }
];
for (const fixture of historicalPRs) {
  test(`#8961 historical PR #${fixture.pr}: expected ${fixture.flagged ? "red" : "green"}`, () => {
    const prBody = "patch-notes: n/a - previous exception convention";
    const result = evaluate({...fixture, prBody, labels: ["backend-only"]});
    assert.equal(result.flagged, fixture.flagged);
    assert.equal(main({readChanges: () => ({changedFiles: fixture.changedFiles, noteFiles: fixture.changedFiles}),
      readEvent: () => ({body: prBody}), log: () => {}, env: {}}), fixture.flagged ? 1 : 0);
  });
}
