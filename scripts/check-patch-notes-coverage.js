#!/usr/bin/env node
// Blocking patch-note coverage (#8961), superseding the advisory in #3638.
// Paths deliberately err on the side of requesting an explicit explanation:
// a file classifier cannot determine whether a runtime change affects players.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

// Compatibility for the close-out draft generator; touching this log alone
// does not satisfy coverage for a new player-facing change.
const PATCH_NOTES_DATA_FILE = "frontend/src/data/patchNotes.js";
const PATCH_NOTES_FRAGMENT = /^frontend\/src\/data\/patch-notes\/pending\/[^/]+\.json$/;
const NON_RUNTIME = /(?:^|\/)(?:__tests__|__fixtures__|tests?|fixtures|e2e)(?:\/|$)|\.(?:test|spec)\.[^/]+$|\.d\.[cm]?ts$/i;
const BACKEND_RUNTIME = /^backend\/(?:(?:lib|api|routes|services|middleware|utils|config|locales)\/|[^/]+\.[cm]?[jt]s$)/;
const MARKETING_RUNTIME = /^marketing\/(?:(?:src|public|app|pages|components|lib|styles|locales)\/|[^/]+\.(?:html|css|[cm]?[jt]sx?|astro)$)/;

function isUserFacingFile(file) {
  if (PATCH_NOTES_FRAGMENT.test(file)) return false;
  if (NON_RUNTIME.test(file)) return false;
  if (/^frontend\/(?:src|public)\//.test(file)) return true;
  return BACKEND_RUNTIME.test(file) || MARKETING_RUNTIME.test(file);
}

function classifyFiles(files, noteFiles = files) {
  return {
    userFacingFiles: files.filter(isUserFacingFile),
    patchNoteTouched: noteFiles.some((file) => PATCH_NOTES_FRAGMENT.test(file)),
  };
}

function hasCoverageOptOut(body) {
  // Ignore template instructions and examples, which are not declarations.
  const prose = (body || "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  let fence = null;
  for (const line of prose.split(/\r?\n/)) {
    const marker = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const match = line.match(/^[ \t]*Ingen patch note:[ \t]*(\S.*?)[ \t]*$/i);
    if (match && !/^(?:<[^>]*>|\[[^\]]*\])$/.test(match[1])) return true;
  }
  return false;
}

function hasOptOut(body) {
  // The close-out tool also reads historical PRs under the old convention.
  // New coverage decisions deliberately use only hasCoverageOptOut below.
  return hasCoverageOptOut(body) || /^\s*patch-notes:\s*n\/a\s*[-–—]+\s*\S.*$/im.test(body || "");
}

function evaluate({ changedFiles, noteFiles = changedFiles, prBody }) {
  const { userFacingFiles, patchNoteTouched } = classifyFiles(changedFiles, noteFiles);
  if (userFacingFiles.length === 0) return { flagged: false, reason: "no-user-facing-files", userFacingFiles };
  if (patchNoteTouched) return { flagged: false, reason: "patch-notes-updated", userFacingFiles };
  if (hasCoverageOptOut(prBody)) return { flagged: false, reason: "opt-out-line", userFacingFiles };
  return { flagged: true, reason: "missing-patch-note", userFacingFiles };
}

function readChanges(env) {
  const base = env.PATCH_NOTES_BASE_REF || "origin/main";
  const head = env.PATCH_NOTES_HEAD_REF || "HEAD";
  const diff = (filter) => execFileSync("git", ["diff", "--name-only", "-z", "--no-renames",
    ...filter, `${base}...${head}`, "--"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    .split("\0").filter(Boolean);
  return { changedFiles: diff([]), noteFiles: diff(["--diff-filter=ACM"]) };
}

function readEvent(env) {
  if (!env.GITHUB_EVENT_PATH) {
    if (env.GITHUB_ACTIONS === "true") throw new Error("GITHUB_EVENT_PATH is required in CI");
    return null;
  }
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  if (!event.pull_request) throw new Error("Pull request metadata is missing");
  return event.pull_request;
}

function main(options = {}) {
  const env = options.env || process.env;
  const log = options.log || console.log;
  const report = (message) => {
    log(message);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, message + "\n");
  };
  try {
    const changes = (options.readChanges || readChanges)(env);
    const pr = (options.readEvent || readEvent)(env);
    const result = evaluate({ ...changes, prBody: pr?.body || "" });
    if (!result.flagged) {
      report(`patch-notes-coverage: ok (${result.reason}, ${result.userFacingFiles.length} user-facing file(s) checked).`);
      return 0;
    }
    report([
      "### Patch notes coverage: FAILED",
      "",
      "Denne PR rører spillerkode uden et patch note-fragment eller en begrundet undtagelse.",
      "Tilføj et fragment i `frontend/src/data/patch-notes/pending/` (format i `frontend/src/data/patch-notes/README.md`),",
      "eller en selvstændig linje i PR-body: `Ingen patch note: <grund>`.",
      "Ved slukket kontakt: angiv kontaktnavnet og skriv noten ved tænding. Labels fritager ikke.",
      "",
      "**Brugerrettede filer:**",
      ...result.userFacingFiles.map((file) => `- \`${file}\``),
      "",
      "Filstier er et konservativt signal, ikke en semantisk vurdering af spillerpåvirkning.",
    ].join("\n"));
    return 1;
  } catch (error) {
    log(`patch-notes-coverage: could not evaluate coverage (${error.message}).`);
    return 1;
  }
}

module.exports = { PATCH_NOTES_DATA_FILE, isUserFacingFile, classifyFiles, hasOptOut, hasCoverageOptOut, evaluate, main };
if (require.main === module) process.exitCode = main();
