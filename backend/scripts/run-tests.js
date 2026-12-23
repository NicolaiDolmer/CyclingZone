// #3172: node:internal/test_runner intermittently corrupts worker-IPC data
// ("Unable to deserialize cloned data due to invalid or unsupported version").
// Root cause upstream: nodejs/node#64061, fixed by nodejs/node#64706 (merged
// 2026-07-26) — a signed/unsigned bug in the test runner's internal
// `processRawBuffer` that mishandles large IPC buffers streamed from a
// per-file test worker back to the parent process. That fix has not reached
// our pinned Node 24.x line yet.
//
// lib/economyEngine.test.js is by far the largest backend test file (100+
// top-level tests, 6500+ lines, ~250KB) — its per-worker result payload is
// the one large enough to trip the bug.
//
// A first fix (2026-08-03, PR #3222) ran this file alone in its own pass,
// theorizing the bug needed concurrent IPC traffic from other workers to
// trigger. That theory was WRONG: the isolated pass itself failed with the
// exact same deserialize error twice more the same evening (CI runs
// 30836291715 attempt 1 @17:20 and 30840936886 @18:22, both on the isolated
// Pass 1, zero other workers running). The bug is triggered by this file's
// payload size/shape alone, not by concurrency — isolating it from other
// workers only lowered the odds of hitting the exact buffer boundary that
// trips `processRawBuffer`, it didn't remove the vulnerable code path.
//
// Actual fix: run this one file with `--test-isolation=none`, which makes
// node:test execute it in the *same* process instead of spawning a child
// worker that streams results back over a socket via structured-clone IPC.
// With no IPC round-trip for this file, `processRawBuffer`/`FileTest.parseMessage`
// are never invoked for it, so the bug class cannot trigger regardless of
// payload size or concurrent load. Verified locally: 25/25 consecutive green
// runs, exit codes and failure-propagation confirmed correct (a deliberately
// failing test still exits 1), and the per-file `FileTest` wrapper line that
// appeared in every crash stack trace is absent from `--test-isolation=none`
// output — confirming the vulnerable path is structurally bypassed, not just
// avoided by timing.
//
// `--test-isolation=none` is scoped to Pass 1 ONLY (this one file). Pass 2
// (all other ~340 files) keeps the default process-per-file isolation
// unchanged — disabling isolation suite-wide would risk state/global leakage
// between unrelated test files, a much bigger blast radius than this one
// file needs. Any CLI args npm forwards (e.g. `--test-reporter=spec` from
// `npm test -- --test-reporter=spec`) are passed through to both passes
// unchanged, in addition to the isolation flag on Pass 1.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { needsVerifyLock, runVerification } from "../../scripts/run-verification.mjs";
import { localConcurrencyArgs, testArgumentBatches } from "./run-tests-args.mjs";
import { selectAffectedTests } from "./affected-tests.mjs";
import { selectShardFiles } from "../../scripts/ci/backend-test-assign.mjs";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (needsVerifyLock()) {
  process.exit(runVerification(process.execPath, process.argv.slice(1), {
    cwd: backendRoot,
    label: "backend test suite",
    lockRequired: true,
  }));
}

const ISOLATED_RELATIVE = path.join("lib", "economyEngine.test.js");
const IGNORED_DIRS = new Set(["node_modules", ".git"]);
const TEST_FILE_SUFFIXES = Object.freeze([".test.js", ".test.ts", ".test.mjs"]);

function findTestFiles(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      findTestFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile() && TEST_FILE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
      // .test.ts: kun lib/engine/v4/**/*.test.ts (#4030) — Node 24 koerer .ts
      // direkte via type stripping, ingen build-step. Andre .ts-testfiler
      // findes ikke i backend endnu; udvid mønsteret hvis flere kommer.
      // .test.mjs (#5579): testfiler til .mjs-scripts (fx
      // renderV4AnchorTable.test.mjs, der skal faelde §7b-drift). Indtil
      // #5579 samlede denne funktion dem ikke op, og CI kalder dem ikke
      // andre steder, saa de blev aldrig koert.
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function runNodeTest(extraArgs, files, isolationArgs = []) {
  const batches = testArgumentBatches(
    process.execPath,
    ["--test", "--import", "./test-setup.js", ...isolationArgs, ...localConcurrencyArgs(extraArgs), ...extraArgs],
    files
  );
  // Every batch runs even after a failure, so CI reports all failing tests as the
  // single invocation did before batching. The first non-zero status wins; a spawn
  // error still aborts at once.
  let firstFailure = 0;
  for (const args of batches) {
    const result = spawnSync(process.execPath, args, { stdio: "inherit", cwd: backendRoot });
    if (result.error) throw result.error;
    const status = result.status ?? 1;
    if (status !== 0 && firstFailure === 0) firstFailure = status;
  }
  return firstFailure;
}

// #6864: --backend-shard=i/N kører kun denne dels filer (flaget går ikke videre til node:test).
const SHARD_FLAG = "--backend-shard=";
const shardArg = process.argv.slice(2).find((arg) => arg.startsWith(SHARD_FLAG));
// #9303: --affected koerer kun de tests, aendringerne kan ramme. Hele pakken er
// standard uden flaget og koerer altid paa GitHub.
const AFFECTED_FLAG = "--affected";
const onlyAffected = process.argv.slice(2).includes(AFFECTED_FLAG);
const extraArgs = process.argv.slice(2).filter((arg) => arg !== shardArg && arg !== AFFECTED_FLAG);
const isolatedAbsolute = path.join(backendRoot, ISOLATED_RELATIVE);
const allTestFilesAbsolute = findTestFiles(backendRoot, []).sort();

if (!allTestFilesAbsolute.includes(isolatedAbsolute)) {
  // Guard-fail loudly rather than silently running everything together —
  // if the file moves/renames, this script must be updated with it.
  console.error(
    `run-tests.js: expected isolated file not found at ${ISOLATED_RELATIVE} (#3172 guard). ` +
      "Update backend/scripts/run-tests.js if the file moved or was renamed."
  );
  process.exit(1);
}

// #6864: delen fordeles efter målt køretid (scripts/ci/backend-test-durations.json).
// Uden flaget kører hele suiten som før. Et ugyldigt i/N stopper med fejl.
const toPosix = (file) => path.relative(backendRoot, file).split(path.sep).join("/");
const shardFiles =
  shardArg === undefined ? null : new Set(selectShardFiles(shardArg.slice(SHARD_FLAG.length), allTestFilesAbsolute.map(toPosix)));
const affected = onlyAffected
  ? selectAffectedTests(allTestFilesAbsolute, { repoRoot: path.resolve(backendRoot, "..") })
  : null;
const affectedFiles = affected?.files ? new Set(affected.files) : null;
if (affected) {
  console.log(
    affectedFiles
      ? `[run-tests] ${affectedFiles.size} af ${allTestFilesAbsolute.length} testfiler er beroert (${affected.reason}). GitHub koerer hele pakken.`
      : `[run-tests] Koerer alle testfiler: ${affected.reason}.`
  );
}
const inShard = (file) =>
  (!shardFiles || shardFiles.has(toPosix(file))) && (!affectedFiles || affectedFiles.has(file));

// Relative paths reduce argv size; bounded batches also keep a growing suite
// below Windows's CreateProcess limit, including flags and quoting (#6737).
const restFilesRelative = allTestFilesAbsolute
  .filter((file) => file !== isolatedAbsolute && inShard(file))
  .map((file) => path.relative(backendRoot, file));

if (inShard(isolatedAbsolute)) {
  console.log(
    `\n[run-tests] Pass 1/2: ${ISOLATED_RELATIVE} with --test-isolation=none ` +
      "(#3172 worker-IPC deserialize-bug guard — no child worker, no IPC, bug class cannot trigger)\n"
  );
  const isolatedStatus = runNodeTest(extraArgs, [ISOLATED_RELATIVE], ["--test-isolation=none"]);
  if (isolatedStatus !== 0) {
    process.exit(isolatedStatus);
  }
}

console.log(`\n[run-tests] Pass 2/2: remaining ${restFilesRelative.length} backend test files\n`);
// Uden filer ville `node --test` selv lede efter tests og koere alt.
const restStatus = restFilesRelative.length ? runNodeTest(extraArgs, restFilesRelative) : 0;
process.exit(restStatus);
