// Lint-staged config for pre-commit hook.
//
// IMPORTANT: tasks MUST receive `files` and pass them explicitly to eslint.
// Earlier version `() => "npm run lint --prefix frontend"` returned a fixed
// command without file-args, which made lint-staged treat ALL files matching
// the glob (including untracked ones) as candidates for the index-update
// step — sweeping unrelated user work into the commit. Reproduced 2026-05-20
// in commit 471ceee (reverted in e0e0aeb).
//
// ESLint v10 (flat config) discovers eslint.config.js automatically by
// walking up from the file location, so we can invoke the installed ESLint
// from the repo root without a --prefix.
//
// Trade-off vs. the old "full-directory lint" pattern: pre-commit only
// lints staged files, not the whole frontend/backend dir. Full lint runs
// on the CI side (warning-budget job in ci.yml), so we are not losing
// coverage — only shifting it from local pre-commit to CI.

// JSON.stringify handles double-quotes AND backslashes (CodeQL flagged the
// hand-rolled escaper for missing backslash-escape, which would be incorrect
// for filenames containing literal backslashes on Windows).
const escape = (f) => JSON.stringify(f);

export default {
  // #5271: .ts/.tsx med, så hooks-, dark mode- og RTL-vagten også gælder TypeScript.
  "frontend/**/*.{js,jsx,ts,tsx}": (files) => `node frontend/node_modules/eslint/bin/eslint.js ${files.map(escape).join(" ")}`,
  "backend/**/*.js": (files) => `node backend/node_modules/eslint/bin/eslint.js ${files.map(escape).join(" ")}`,
  // #639 forward-guard: SQL string-literal lint catches unescaped apostrophes
  // (e.g. `claim'et` instead of `claim''et`) that would otherwise abort
  // auto-migrate on ON_ERROR_STOP=1 (the #635 bug shape).
  "database/**/*.sql": (files) => [
    `node scripts/lint-sql-strings.mjs ${files.map(escape).join(" ")}`,
    // #4943 forward-guard: INSERT INTO (cols) VALUES (...) column/value count
    // mismatch (e.g. 4 columns, 3 values) — same silent-until-CI failure
    // class as #639 above: auto-migrate aborts mid-file on ON_ERROR_STOP=1
    // before the schema_migrations row lands. Recipe: script header.
    `node scripts/lint-sql-insert-arity.mjs ${files.map(escape).join(" ")}`,
    // #401 forward-guard: NEW database/2026-*.sql migrations must use idempotent
    // DDL so a re-run (recovery replay / partial re-apply / fresh rebuild from
    // the migration log) is a no-op, not an error. The script filters to
    // 2026-*.sql basenames + respects the historical whitelist, so passing the
    // staged paths is safe. Rule + recipes: docs/MIGRATIONS.md.
    `node scripts/lint-migration-idempotency.mjs ${files.map(escape).join(" ")}`,
    // #4163 forward-guard: en migration der DROPPER en kritisk constraint skal
    // give den tilbage i sin FULDE form. #4155 droppede no_rider_double_booking
    // for at skrive en ny game_day-akse og genskabte den uden DEFERRABLE —
    // batch-RPC'en (#3934) kunne derefter ikke køre, og entry-generator-sweepen
    // stod i deterministisk dødvande timer før S3's første løbsdag. Vagten
    // respekterer REMEDIATED-historikken. Regel: docs/MIGRATIONS.md.
    `node scripts/lint-constraint-form.mjs ${files.map(escape).join(" ")}`,
  ],
  // #1068 forward-guard: i18n leak-check (DA-in-EN locale values + hardcoded
  // Danish strings in player-facing code). The script always does a full-repo
  // scan against scripts/i18n-leaks-baseline.json (ratchet) — the staged file
  // args are passed per the lint-staged convention above but ignored, so the
  // result is deterministic regardless of what is staged.
  "{frontend/public/locales/**/*.json,frontend/src/**/*.js,frontend/src/**/*.jsx,backend/routes/**/*.js,backend/lib/**/*.js}":
    (files) => `node scripts/i18n-check-leaks.mjs ${files.map(escape).join(" ")}`,
  // #671 Plan 3 forward-guard: UI anti-drift (raa hex + slop-tells + emoji-som-
  // ikon i frontend/src). Scriptet laver altid en fuld-repo-scan mod
  // scripts/ui-slop-baseline.json (ratchet) — staged-args passeres per
  // lint-staged-konventionen men ignoreres, saa resultatet er deterministisk.
  "frontend/src/**/*.{js,jsx,ts,tsx,css}": (files) =>
    `node scripts/lint-ui-slop.mjs ${files.map(escape).join(" ")}`,
};
