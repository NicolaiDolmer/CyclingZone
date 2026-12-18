#!/usr/bin/env node

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// Udgivne patch notes: én fil pr. udgave i RELEASED_DIR (frontend/src/data/patch-notes/store.mjs).
const STORE_MODULE = path.join(__dirname, "..", "frontend", "src", "data", "patch-notes", "store.mjs");
const RELEASED_DIR = "frontend/src/data/patch-notes/released";
const LEGACY_FILE = "frontend/src/data/patchNotes.js";
const NOW_FILE = "docs/NOW.md";
// Forward-guard mod stille core-smoke patch-notes-snapshot-drift (#1853→#1862,
// #1864→#1874): /patch-notes åbner nyeste entry by default, så en ny top-version
// vokser first paint forbi den maskede visual-diff-threshold. frontend-smoke er
// kun ADVISORY → driften blokerede ikke merge og slap igennem 2×. Denne required
// guard (kører i frontend-build) kræver at snapshots refreshes i SAMME PR.
// Siden #2211 er /patch-notes skipSnapshot:true (intet pixel-snapshot at drifte),
// så kravet er betinget af at ruten faktisk snapshottes i core-smoke.spec.js —
// genaktiveres snapshottet, re-armeres guarden automatisk.
const SMOKE_SPEC_FILE = "frontend/tests/e2e/core-smoke.spec.js";
const SNAPSHOT_PREFIX = "frontend/tests/e2e/core-smoke.spec.js-snapshots/patch-notes-";
// Escape-hatch til den sjældne nye top-entry der er verificeret sub-threshold:
// sæt token'en ALENE på sin egen linje i en commit-besked i PR'en (#2535 —
// substring-match citerede token'en fra andre beskeder/kommentarer utilsigtet).
const SNAPSHOT_OPT_OUT = "[patch-notes-snapshot-ok]";

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
}

function tryRun(command, args) {
  try {
    return run(command, args);
  } catch {
    return "";
  }
}

function repoRoot() {
  return run("git", ["rev-parse", "--show-toplevel"]);
}

function readFile(root, file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

function parseVersions(content) {
  return [...content.matchAll(/"?version"?:\s*["'](\d+(?:\.\d+){1,2})["']/g)].map(match => match[1]);
}

// #3773 — en notes `date` må aldrig ligge i fremtiden. Fejlen har ramt fire noter
// (7.117, 7.121, 7.126, 7.127), alle med præcis én dag frem, og alle fordi datoen
// blev UDLEDT af et dokument i stedet for målt. Guarden er billig og ville have
// fanget dem alle fire på skrivetidspunktet.
function parseDatedVersions(content) {
  return [...content.matchAll(/"?version"?:\s*["'](\d+(?:\.\d+){1,2})["'],\s*"?date"?:\s*["'](\d{4}-\d{2}-\d{2})["']/g)]
    .map(match => ({ version: match[1], date: match[2] }));
}

// Dansk lokaldato, ikke UTC — CI kører i UTC, og en note skrevet en aften i CEST
// ville ellers se ud som "i morgen" i to timer af døgnet (natbølger rammer præcis
// det vindue).
function todayInCopenhagen() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" }).format(new Date());
}

// #8346: version og dato læses fra de parsede objekter, ikke med regex fra teksten. Regexen
// ovenfor overså 7.638.0.1 (og dermed både versionen og datoen) og en dato, der står før
// version i JSON'en.
const VERSION_FORMAT = /^\d+(?:\.\d+){1,2}$/;
function invalidVersions(patches) {
  return (patches || []).map(p => p && p.version).filter(v => typeof v !== "string" || !VERSION_FORMAT.test(v)).map(String);
}

/** Noter med en dato efter `today` (YYYY-MM-DD), eller uden en gyldig dato. */
function futureDated(patches, today) {
  return (patches || [])
    .map(p => ({ version: String(p.version), date: String(p.date) }))
    .filter(entry => !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || entry.date > today);
}

function compareVersion(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function changedFiles(baseRef) {
  const diff = tryRun("git", ["diff", "--name-only", `${baseRef}...HEAD`]);
  return diff ? diff.split(/\r?\n/).filter(Boolean) : [];
}

function commitMessages(baseRef) {
  // To-dot range: kun commits på HEAD som ikke er i baseRef (PR'ens egne commits).
  return tryRun("git", ["log", "--format=%B", `${baseRef}..HEAD`]);
}

// Opt-out kræver at token'en står ALENE på sin egen linje i en commit-besked —
// ellers opter en besked der blot CITERER/nævner token'en (fx i en postmortem-
// beskrivelse eller en anden guards fejlbesked) PR'en ud utilsigtet (#2535).
function hasOptOutToken(messages, token) {
  return messages
    .split(/\r?\n/)
    .some((line) => line.trim() === token);
}

function arraysEqual(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// True hvis /patch-notes-ruten pixel-snapshottes i core-smoke.spec.js (dvs. har
// et entry uden skipSnapshot:true). Mangler filen/entry'et, eller er ruten
// skipSnapshot, findes der intet snapshot at drifte → refresh-kravet skippes.
function patchNotesRouteIsSnapshotted(root) {
  let spec;
  try {
    spec = readFile(root, SMOKE_SPEC_FILE);
  } catch {
    return false;
  }
  const entry = spec.match(/\{[^{}]*path:\s*["']\/patch-notes["'][^{}]*\}/);
  if (!entry) return false;
  return !/skipSnapshot:\s*true/.test(entry[0]);
}

function fail(message) {
  console.error(`patch-notes-check: ${message}`);
  process.exitCode = 1;
}

// #8346: en PR skriver sin note som et fragment i frontend/src/data/patch-notes/pending/
// (uden version og dato); merge-toget giver nummer og dato efter et verificeret tog
// (scripts/patch-notes-number.mjs). Fragmenterne valideres her med samme regler som en ny
// post: alle eksporterede missing*-regler nedenfor (rollout, flag, og hvad der kommer til)
// koeres paa hvert fragment, plus format, em-dash og doede produkttermer.
async function checkPendingFragments() {
  const { validatePendingDir } = await import(pathToFileURL(path.join(__dirname, "patch-notes-number.mjs")).href);
  const newEntryChecks = Object.entries(module.exports)
    .filter(([name, fn]) => /^missing[A-Z]/.test(name) && typeof fn === "function");
  const { fragments, errors } = await validatePendingDir(repoRoot(), { newEntryChecks });
  for (const error of errors) fail(`pending patch note: ${error}`);
  return fragments.length;
}

// #4308: en syntaksfejl i en note maa fanges her, ikke foerst i frontend-build. Lageret
// parser hver fil og kontrollerer, at filnavnet er versionen (store.mjs parseEntry), saa
// en fejl i een fil stopper vagten med filens navn.
function loadStore() {
  return import(pathToFileURL(STORE_MODULE).href);
}

function gitIn(root) {
  return (args, input) => execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 512 * 1024 * 1024,
  });
}

// #6014: hver spillervendt change i en NY version skal bære en udrulnings-markering
// (docs/PATCH_NOTES_RULES.md §2a). Historiske versioner (allerede på base) røres ikke.
const ROLLOUTS = ["live", "beta", "beta_to_live", "switched_on", "event"];
function missingRollout(patches, baseVersions) {
  const known = new Set(baseVersions);
  const bad = [];
  for (const p of patches || []) {
    if (known.has(p.version)) continue;
    (p.changes || []).forEach((c, i) => {
      if (c.audience === "player" && !ROLLOUTS.includes(c.rollout)) bad.push(`${p.version}#${i}`);
    });
  }
  return bad;
}

// #6154: en NY beta-note skal pege paa sin kontakt (`flag`), saa patch notes-siden kan
// skifte maerket til "Now live" naar kontakten er on for alle (PATCH_NOTES_RULES §2a).
// Eksisterende noter uden `flag` er undtaget: kun versioner der ikke findes paa base tjekkes.
function missingFlag(patches, baseVersions) {
  const known = new Set(baseVersions);
  const bad = [];
  for (const p of patches || []) {
    if (known.has(p.version)) continue;
    (p.changes || []).forEach((c, i) => {
      const beta = c.rollout === "beta" || (!c.rollout && c.stage === "beta");
      if (c.audience === "player" && beta && !c.flag) bad.push(`${p.version}#${i}`);
    });
  }
  return bad;
}

// #8049: en NY spillervendt note skal bære sit område (`area`), så den nye patch notes-side
// kan gruppere ugen efter område (PATCH_NOTES_RULES §2b). Listen SKAL matche PATCH_NOTE_AREAS i
// frontend/src/lib/patchNotes.js (låst af patchNotesArea.test.ts). Gamle noter røres ikke;
// deres område slås op i frontend/src/lib/patchNotesArea.ts.
const PATCH_NOTE_AREAS = [
  "tactics", "races", "engine", "training", "development", "market",
  "academy", "board", "economy", "interface", "mobile", "help",
];
function missingArea(patches, baseVersions) {
  const known = new Set(baseVersions);
  const bad = [];
  for (const p of patches || []) {
    if (known.has(p.version)) continue;
    (p.changes || []).forEach((c, i) => {
      if (c.audience === "player" && !PATCH_NOTE_AREAS.includes(c.area)) bad.push(`${p.version}#${i}`);
    });
  }
  return bad;
}

async function main() {
  const root = repoRoot();
  const baseRef = process.env.PATCH_NOTES_BASE_REF || "origin/main";
  const eventName = process.env.GITHUB_EVENT_NAME || "";
  const store = await loadStore();

  let patches;
  try {
    patches = store.readReleased(root);
  } catch (error) {
    fail(`${RELEASED_DIR} could not be read: ${error && /** @type {any} */ (error).message}`);
    return;
  }
  const versions = patches.map(p => p.version);
  const badVersions = invalidVersions(patches);
  if (badVersions.length > 0) {
    fail(`Invalid PatchNotes versions (use 2 or 3 numeric parts): ${badVersions.join(", ")}.`);
    return;
  }

  if (versions.length === 0) {
    fail(`No version entries found in ${RELEASED_DIR}.`);
    return;
  }

  const duplicates = versions.filter((version, index) => versions.indexOf(version) !== index);
  if (duplicates.length > 0) {
    fail(`Duplicate PatchNotes versions: ${[...new Set(duplicates)].join(", ")}.`);
  }

  for (let i = 1; i < versions.length; i += 1) {
    if (compareVersion(versions[i - 1], versions[i]) <= 0) {
      fail(`Versions must be newest-first: ${versions[i - 1]} appears before ${versions[i]}.`);
      break;
    }
  }

  const today = todayInCopenhagen();
  const future = futureDated(patches, today);
  if (future.length > 0) {
    fail(
      `PatchNotes dated in the future (today is ${today} in Europe/Copenhagen): `
      + `${future.map(entry => `${entry.version} → ${entry.date}`).join(", ")}. `
      + `A note's date is when it shipped, so it can never be later than today. `
      + `Measure the date (\`date\`), do not infer it from a document or a filename.`
    );
  }

  const changed = changedFiles(baseRef);
  const patchNotesChanged = changed.some(file => store.isReleasedPath(file) || file === LEGACY_FILE);
  const nowChanged = changed.includes(NOW_FILE);
  // Base-ref'en kan vaere fra foer flytningen til released/ (een fil); lageret laeser begge.
  let baseEntries = [];
  try {
    baseEntries = store.readEntriesAtRef(gitIn(root), baseRef);
  } catch {
    baseEntries = [];
  }
  const baseVersions = baseEntries.map(e => e.version);

  // Ændringer der IKKE rører den parsede versionsliste (kommentarer, typos,
  // formattering) skal ikke tvinge et version-bump (#2535). Enhver reel
  // ændring — ny entry, kollision, re-ordering — ændrer listen og rammer
  // stadig bump-kravet nedenfor (#154-beskyttelsen).
  const versionsUnchanged = baseVersions.length > 0 && arraysEqual(versions, baseVersions);

  const noRollout = baseVersions.length > 0 ? missingRollout(patches, baseVersions) : [];
  if (noRollout.length > 0) {
    fail(
      `New player changes without a valid "rollout" (${ROLLOUTS.join("|")}): ${noRollout.join(", ")}. `
      + `See docs/PATCH_NOTES_RULES.md §2a.`
    );
  }

  const noArea = baseVersions.length > 0 ? missingArea(patches, baseVersions) : [];
  if (noArea.length > 0) {
    fail(
      `New player changes without a valid "area" (${PATCH_NOTE_AREAS.join("|")}): ${noArea.join(", ")}. `
      + `See docs/PATCH_NOTES_RULES.md §2b.`
    );
  }

  const noFlag = baseVersions.length > 0 ? missingFlag(patches, baseVersions) : [];
  if (noFlag.length > 0) {
    fail(
      `New beta changes without a "flag" (the feature flag key): ${noFlag.join(", ")}. `
      + `See docs/PATCH_NOTES_RULES.md §2a.`
    );
  }

  if (patchNotesChanged && baseVersions.length > 0 && !versionsUnchanged) {
    const currentTop = versions[0];
    const baseTop = baseVersions[0];
    const addedNewTopVersion = compareVersion(currentTop, baseTop) > 0;
    if (!addedNewTopVersion) {
      fail(`Top PatchNotes version ${currentTop} must be greater than ${baseRef}'s ${baseTop}.`);
    }
    if (addedNewTopVersion && eventName === "pull_request") {
      console.log(
        `patch-notes-check: note: new files in ${RELEASED_DIR} still work, but a fragment in `
        + `frontend/src/data/patch-notes/pending/ avoids conflicts; the merge train numbers it (#8346).`
      );
    }
    if (!nowChanged && eventName === "pull_request") {
      fail(`${NOW_FILE} must be updated when a new version lands in ${RELEASED_DIR}.`);
    }
    // En ny top-version flytter /patch-notes' first paint → core-smoke-snapshots
    // SKAL refreshes i samme PR, ellers driver de stille (advisory frontend-smoke).
    // Kun relevant hvis ruten faktisk snapshottes (ikke skipSnapshot, jf. #2211).
    if (addedNewTopVersion && eventName === "pull_request" && patchNotesRouteIsSnapshotted(root)) {
      const snapshotChanged = changed.some((file) => file.startsWith(SNAPSHOT_PREFIX));
      const optedOut = hasOptOutToken(commitMessages(baseRef), SNAPSHOT_OPT_OUT);
      if (!snapshotChanged && !optedOut) {
        fail(
          `New PatchNotes version ${currentTop} added but core-smoke snapshots were not ` +
          `refreshed. /patch-notes opens the newest entry by default, so a new version grows ` +
          `first paint past the visual-diff threshold. Run \`cd frontend && npm run ` +
          `test:e2e:update\` and commit the updated ${SNAPSHOT_PREFIX}*.png files ` +
          `(or add ${SNAPSHOT_OPT_OUT} on its own line in a commit message if the new entry is ` +
          `verified sub-threshold).`
        );
      }
    }
  }

  const pending = await checkPendingFragments();

  if (!process.exitCode) {
    console.log(`patch-notes-check: ok (${versions.length} versions, top ${versions[0]}, ${pending} pending fragment(s)).`);
  }
}

module.exports = {
  parseVersions,
  parseDatedVersions,
  invalidVersions,
  futureDated,
  todayInCopenhagen,
  compareVersion,
  hasOptOutToken,
  arraysEqual,
  patchNotesRouteIsSnapshotted,
  missingRollout,
  missingFlag,
  missingArea,
  PATCH_NOTE_AREAS,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(`patch-notes-check: unexpected error: ${(error && error.stack) || error}`);
    process.exitCode = 1;
  });
}
