// Selvtest for scripts/ci/backend-test-shards.mjs (#7582).
//
//   node --test scripts/ci/backend-test-shards.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ALWAYS_RELEVANT_PREFIXES,
  DURATIONS_FILE,
  IGNORED_DIRS,
  NARROWED_DIRECTORY_READS,
  REPO_ROOT,
  SHARD_TOTAL,
  TEST_FILE_SUFFIXES,
  assignShards,
  buildDurationsFromLogs,
  classifyChangedFiles,
  collectBackendRelevantRefs,
  discoverBackendTestFiles,
  eventToLogLine,
  extractRepoReferences,
  formatVerifySummary,
  loadDurations,
  parseShardLog,
  parseShardSpec,
  relevanceOf,
  selectShardFiles,
  stripComments,
  verifyShardLogs,
} from "./backend-test-shards.mjs";

const TOPS = ["docs", "frontend", "scripts", "database", ".claude", "marketing", "setup.py"];

// ------------------------------------------------------------
// Drift mod backend/scripts/run-tests.js
// ------------------------------------------------------------

test("filsoegningen spejler run-tests.js (suffikser og ignorerede mapper)", () => {
  const runner = readFileSync(path.join(REPO_ROOT, "backend", "scripts", "run-tests.js"), "utf8");
  const suffixes = /TEST_FILE_SUFFIXES = Object\.freeze\(\[([^\]]*)\]\)/u.exec(runner);
  const ignored = /IGNORED_DIRS = new Set\(\[([^\]]*)\]\)/u.exec(runner);
  assert.ok(suffixes && ignored, "run-tests.js har skiftet form; opdater spejlet i backend-test-shards.mjs");
  const list = (s) => [...s.matchAll(/"([^"]+)"/gu)].map((m) => m[1]).sort();
  assert.deepEqual(list(suffixes[1]), [...TEST_FILE_SUFFIXES].sort());
  assert.deepEqual(list(ignored[1]), [...IGNORED_DIRS].sort());
});

test("run-tests.js videresender CLI-argumenter til node:test (forudsaetning for --test-shard)", () => {
  const runner = readFileSync(path.join(REPO_ROOT, "backend", "scripts", "run-tests.js"), "utf8");
  assert.match(runner, /const extraArgs = process\.argv\.slice\(2\)/u);
  assert.match(runner, /\.\.\.extraArgs/u);
});

test("discoverBackendTestFiles finder .test.js/.ts/.mjs og springer node_modules over", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bts-"));
  try {
    mkdirSync(path.join(dir, "lib", "engine"), { recursive: true });
    mkdirSync(path.join(dir, "node_modules", "x"), { recursive: true });
    for (const f of ["lib/a.test.js", "lib/engine/b.test.ts", "c.test.mjs", "lib/d.js", "lib/e.spec.js", "node_modules/x/f.test.js"]) {
      writeFileSync(path.join(dir, f), "");
    }
    assert.deepEqual(discoverBackendTestFiles(dir), ["c.test.mjs", "lib/a.test.js", "lib/engine/b.test.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("den rigtige backend har mange testfiler og economyEngine-filen (#3172)", () => {
  const files = discoverBackendTestFiles(path.join(REPO_ROOT, "backend"));
  assert.ok(files.length > 500, `forventede mange backend-testfiler, fandt ${files.length}`);
  assert.ok(files.includes("lib/economyEngine.test.js"));
});

// ------------------------------------------------------------
// Reporter
// ------------------------------------------------------------

test("eventToLogLine: test:summary med fil = ran, andre events med fil = seen", () => {
  const cwd = path.resolve("/repo/backend");
  assert.equal(eventToLogLine({ type: "test:summary", data: { file: path.join(cwd, "lib", "a.test.js") } }, cwd), "ran\tlib/a.test.js");
  assert.equal(eventToLogLine({ type: "test:start", data: { file: path.join(cwd, "lib", "a.test.js") } }, cwd), "seen\tlib/a.test.js");
  assert.equal(eventToLogLine({ type: "test:summary", data: {} }, cwd), null);
  assert.equal(eventToLogLine({ type: "test:plan", data: { file: undefined } }, cwd), null);
});

test("eventToLogLine: file://-URL normaliseres til relativ sti", () => {
  const cwd = path.resolve("/repo/backend");
  const url = new URL(`file://${path.join(cwd, "lib", "b.test.mjs").replaceAll("\\", "/").replace(/^(?!\/)/u, "/")}`).href;
  assert.equal(eventToLogLine({ type: "test:summary", data: { file: url } }, cwd), "ran\tlib/b.test.mjs");
});

// ------------------------------------------------------------
// Verify
// ------------------------------------------------------------

const DISCOVERED = ["lib/a.test.js", "lib/b.test.js", "lib/c.test.js", "lib/economyEngine.test.js", "x.test.mjs"];
const logs = (entries) => new Map(entries.map(([i, lines]) => [i, lines.join("\n")]));

test("verify: groen naar hver fil koerte i praecis een del, og tallene summerer til hele listen", () => {
  const result = verifyShardLogs({
    total: 3,
    discovered: DISCOVERED,
    logs: logs([
      [1, ["seen\tlib/economyEngine.test.js", "ran\tlib/a.test.js", "seen\tlib/a.test.js", "ran\tx.test.mjs"]],
      [2, ["ran\tlib/b.test.js", "seen\t../scripts/helper.mjs"]],
      [3, ["ran\tlib/c.test.js"]],
    ]),
  });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual([...result.perShard.entries()], [[1, 3], [2, 1], [3, 1]]);
  assert.equal(result.covered, DISCOVERED.length);
  assert.match(formatVerifySummary(result, 3), /\| \*\*Sum\*\* \| \*\*5\*\* \|/u);
});

test("verify: roed naar en fil ikke koerte i nogen del", () => {
  const result = verifyShardLogs({
    total: 3,
    discovered: DISCOVERED,
    logs: logs([
      [1, ["seen\tlib/economyEngine.test.js", "ran\tlib/a.test.js", "ran\tx.test.mjs"]],
      [2, ["ran\tlib/b.test.js"]],
      [3, []],
    ]),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["lib/c.test.js"]);
});

test("verify: roed naar en fil koerte i to dele", () => {
  const result = verifyShardLogs({
    total: 3,
    discovered: DISCOVERED,
    logs: logs([
      [1, ["seen\tlib/economyEngine.test.js", "ran\tlib/a.test.js", "ran\tx.test.mjs"]],
      [2, ["ran\tlib/b.test.js", "ran\tlib/a.test.js"]],
      [3, ["ran\tlib/c.test.js"]],
    ]),
  });
  assert.equal(result.ok, false);
  assert.equal(result.duplicated.length, 1);
  assert.match(result.duplicated[0], /lib\/a\.test\.js \(del 1, 2\)/u);
});

test("verify: roed naar en del-log mangler helt", () => {
  const result = verifyShardLogs({
    total: 3,
    discovered: ["lib/a.test.js"],
    logs: logs([[1, ["ran\tlib/a.test.js"]], [2, []]]),
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("del 3/3: log mangler")));
  assert.match(formatVerifySummary(result, 3), /log mangler/u);
});

// ------------------------------------------------------------
// Reference-scanner
// ------------------------------------------------------------

const refsOf = (src, file = "backend/lib/x.test.js") => extractRepoReferences(src, file, TOPS);

test("scanner: relativ import ud af backend/ loeses mod filens mappe", () => {
  const refs = refsOf('import { a } from "../../scripts/lint-finance-types.mjs";');
  assert.deepEqual(refs, [{ ref: "scripts/lint-finance-types.mjs", cut: false }, { ref: "scripts/lint-finance-types.mjs", cut: false }]);
});

test("scanner: relativ sti der bliver i backend/ taeller ikke", () => {
  assert.deepEqual(refsOf('import { a } from "../scripts/run-tests-args.mjs";', "backend/lib/x.test.js").filter((r) => r.ref.startsWith("scripts/run-tests")), [
    // (b) tager "scripts/..." konservativt med, selvom (a) loeser den ind i backend/.
    { ref: "scripts/run-tests-args.mjs", cut: false },
  ]);
  assert.deepEqual(refsOf('const x = "./fixtures/a.json";'), []);
});

test("scanner: join(ROOT, \"frontend\", \"src\") giver frontend/src", () => {
  const refs = refsOf('const FE = join(REPO_ROOT, "frontend", "src");');
  assert.deepEqual(refs, [{ ref: "frontend/src", cut: false }]);
});

test("scanner: join(here, \"..\", \"..\", \"frontend\", \"public\", \"locales\") loeses fra modulets mappe", () => {
  const refs = refsOf('const L = join(here, "..", "..", "frontend", "public", "locales");');
  assert.deepEqual(refs, [{ ref: "frontend/public/locales", cut: false }]);
});

test("scanner: join(BACKEND_ROOT, \"scripts\") er backend/scripts, ikke repo-scripts", () => {
  assert.deepEqual(refsOf('walk(join(BACKEND_ROOT, "scripts"), f);'), []);
});

test("scanner: dynamisk led afbryder stien (hele praefikset er relevant)", () => {
  const refs = refsOf("const p = `../../docs/snapshots/${id}/x.json`;");
  assert.ok(refs.some((r) => r.ref === "docs/snapshots" && r.cut));
});

test("scanner: sammenligninger og arrays med et top-level-navn er ikke stier", () => {
  assert.deepEqual(refsOf('if (entry === "scripts") continue; const roles = ["finance", "marketing"];'), []);
});

test("scanner: kommentarer og negerede globs taeller ikke", () => {
  assert.deepEqual(refsOf('// se .claude/learnings/2026-01-01-x.md og "docs/NOW.md"\nconst w = ["!/docs/**"];'), []);
});

test("scanner: prosa-strenge giver kun hele filnavne, aldrig mapper", () => {
  const refs = refsOf('lines.push(`Dette boer have et \\`.claude/learnings/\\`-indlaeg og se frontend/src/lib/x.js.`);');
  assert.deepEqual(refs, [{ ref: "frontend/src/lib/x.js", cut: false }]);
});

test("scanner: et top-level-navn der kun findes i PR'ens filliste (slettet fil) kan stadig matches", () => {
  const src = 'const ignore = readFileSync(join(REPO_ROOT, ".gitignore"), "utf8");';
  assert.deepEqual(extractRepoReferences(src, "backend/x.test.js", ["docs"]), []);
  assert.deepEqual(extractRepoReferences(src, "backend/x.test.js", ["docs", ".gitignore"]), [{ ref: ".gitignore", cut: false }]);
  const refs = collectBackendRelevantRefs(REPO_ROOT, { extraTopNames: [".gitignore"] });
  assert.ok(relevanceOf(".gitignore", refs), "backend-testene laeser .gitignore; en PR der sletter den skal koere dem");
});

test("stripComments bevarer strenge med // og /*", () => {
  const src = 'const u = "https://x.y/*z"; // kommentar\n/* blok */ const v = 1;';
  const out = stripComments(src);
  assert.match(out, /"https:\/\/x\.y\/\*z"/u);
  assert.doesNotMatch(out, /kommentar|blok/u);
});

// ------------------------------------------------------------
// Klassifikation
// ------------------------------------------------------------

const REFS = [
  { ref: "frontend/src", cut: false },
  { ref: "frontend/public/locales", cut: false },
  { ref: "docs/snapshots/49", cut: true },
  { ref: "docs", cut: false, topLevelExt: ".md" },
];

test("relevanceOf: backend/, ci.yml og testfiler overalt er altid relevante", () => {
  for (const f of ["backend/server.js", ".github/workflows/ci.yml", "scripts/ci/backend-test-shards.mjs", "marketing/app/x.test.tsx", "scripts/foo.test.mjs"]) {
    assert.ok(relevanceOf(f, []), f);
  }
  assert.ok(ALWAYS_RELEVANT_PREFIXES.includes("backend/"));
});

test("relevanceOf: naevnte stier, mapper og afbrudte praefikser", () => {
  assert.ok(relevanceOf("frontend/src/pages/X.jsx", REFS));
  assert.ok(relevanceOf("frontend/public/locales/da/help.json", REFS));
  assert.ok(relevanceOf("docs/snapshots/4931/a.json", REFS));
  assert.equal(relevanceOf("frontend/srcfoo/x.js", REFS), null);
  assert.equal(relevanceOf("frontend/tests/e2e/a.spec.ts", REFS), null);
});

test("relevanceOf: indsnaevret docs-laesning rammer kun docs/*.md paa topniveau", () => {
  assert.ok(relevanceOf("docs/NOW.md", REFS));
  assert.equal(relevanceOf("docs/design/TASTE.md", REFS), null);
  assert.equal(relevanceOf("docs/FEATURE_REGISTRY.yml", REFS), null);
});

test("classifyChangedFiles: ops-/docs-PR uden backend-relevans springer over", () => {
  const res = classifyChangedFiles([".github/workflows/roadmap-sync.yml", "docs/design/TASTE.md", ".claude/learnings/x.md"], REFS);
  assert.equal(res.needsBackend, false);
  assert.deepEqual(res.reasons, []);
});

test("classifyChangedFiles: een relevant fil er nok", () => {
  const res = classifyChangedFiles(["docs/design/TASTE.md", "frontend/src/App.jsx"], REFS);
  assert.equal(res.needsBackend, true);
  assert.equal(res.reasons[0].file, "frontend/src/App.jsx");
});

test("classifyChangedFiles: tom filliste koerer for sikkerheds skyld", () => {
  assert.equal(classifyChangedFiles([], REFS).needsBackend, true);
});

// ------------------------------------------------------------
// Den rigtige backend (kontrakt mod repoets nuvaerende tilstand)
// ------------------------------------------------------------

test("rigtig scanning: de kendte laesninger uden for backend/ er fundet", () => {
  const refs = collectBackendRelevantRefs(REPO_ROOT);
  const hit = (file) => relevanceOf(file, refs) !== null;
  // backend-tests laeser frontend-kilder og locales (paritets- og i18n-kontrakter).
  assert.ok(hit("frontend/src/lib/marketValues.js"));
  assert.ok(hit("frontend/public/locales/en/errors.json"));
  // Migrationer laeses af PGlite-testene.
  assert.ok(hit("database/2026-09-15-4619-riders-squad.sql"));
  // Topniveau-docs laeses af promisedTestFilesExist.
  assert.ok(hit("docs/GAME_INVARIANTS.md"));
  // Kode uden for backend/, som en backend-test importerer.
  assert.ok(hit("scripts/lint-finance-types.mjs"));
  assert.ok(hit("scripts/season-rehearsal/inner/resume.mjs"));
});

test("rigtig scanning: rene ops-filer er ikke relevante", () => {
  const refs = collectBackendRelevantRefs(REPO_ROOT);
  for (const f of [".github/workflows/roadmap-sync.yml", "scripts/build-stop.json", "AGENTS.md", "docs/design/TASTE.md"]) {
    assert.equal(relevanceOf(f, refs), null, f);
  }
});

test("indsnaevringen af docs-laesningen haenger stadig sammen med kilden", () => {
  for (const rule of NARROWED_DIRECTORY_READS) {
    const source = readFileSync(path.join(REPO_ROOT, rule.source), "utf8");
    assert.ok(
      source.includes(rule.marker),
      `${rule.source} indeholder ikke laengere markoeren; indsnaevringen er slaaet fra (konservativt), ret eller fjern reglen`,
    );
  }
});

test("ejer 28/11: ventende patch note-fragmenter og pr-screens udløser ikke backend-suiten", () => {
  const refs = [{ ref: "frontend/src", cut: false }];
  assert.equal(relevanceOf("frontend/src/data/patch-notes/pending/8719-s6-start.json", refs), null);
  assert.equal(relevanceOf("pr-screens/8853/before.png", refs), null);
  assert.equal(relevanceOf("frontend/src/data/patch-notes/released/7.638.json", refs), null);
  assert.ok(relevanceOf("frontend/src/data/patchNotes.js", refs), "kode under frontend/src scannes stadig af backend-tests");
  assert.ok(relevanceOf("backend/lib/a.js", refs));
});

// ------------------------------------------------------------
// Fordeling efter maalt koeretid (#6864)
// ------------------------------------------------------------

const TIMES = (files, extra = {}) => ({ files, defaultMs: 1000, overheadMs: [0, 0, 0], parallelism: 1, ...extra });
const flat = (parts) => parts.flat();

test("parseShardSpec: i/N med 1 <= i <= N, ellers fejl", () => {
  assert.deepEqual(parseShardSpec("2/3"), { index: 2, total: 3 });
  for (const bad of ["0/3", "4/3", "a/b", "1", "1/0", "", undefined, "1/3/5", "-1/3", "1.5/3"]) {
    assert.throws(() => parseShardSpec(bad), /BACKEND_TEST_SHARD/u, String(bad));
  }
});

test("eventToLogLine: test:summary med duration_ms skriver afrundede millisekunder som 3. kolonne", () => {
  const cwd = path.resolve("/repo/backend");
  const file = path.join(cwd, "lib", "a.test.js");
  assert.equal(eventToLogLine({ type: "test:summary", data: { file, duration_ms: 408.7413 } }, cwd), "ran\tlib/a.test.js\t409");
  // Andre events har ingen samlet filtid.
  assert.equal(eventToLogLine({ type: "test:start", data: { file, duration_ms: 5 } }, cwd), "seen\tlib/a.test.js");
});

test("parseShardLog: laeser filtid og tolererer gamle 2-kolonne-linjer", () => {
  const parsed = parseShardLog("ran\tlib/a.test.js\t409\nran\tlib/b.test.js\nseen\tlib/c.test.js\n");
  assert.deepEqual([...parsed.ran].sort(), ["lib/a.test.js", "lib/b.test.js"]);
  assert.deepEqual([...parsed.seen], ["lib/c.test.js"]);
  assert.deepEqual([...parsed.ranMs], [["lib/a.test.js", 409]]);
});

test("assignShards: hver fil i praecis een del, uanset input-raekkefoelge", () => {
  const files = Array.from({ length: 40 }, (_, i) => `lib/f${String(i).padStart(2, "0")}.test.js`);
  const times = TIMES(Object.fromEntries(files.map((f, i) => [f, 100 + ((i * 37) % 900)])));
  const a = assignShards(files, times, 3);
  const b = assignShards([...files].reverse(), times, 3);
  assert.deepEqual(a, b, "fordelingen skal ikke afhaenge af filraekkefoelgen");
  assert.equal(a.length, 3);
  assert.deepEqual(flat(a).sort(), [...files].sort());
  assert.equal(new Set(flat(a)).size, files.length, "ingen fil i to dele");
});

test("assignShards: ukendte og nye filer faar standardtiden og falder aldrig ud", () => {
  const files = ["lib/known.test.js", "lib/ny1.test.js", "lib/ny2.test.js", "lib/ny3.test.js"];
  const parts = assignShards(files, TIMES({ "lib/known.test.js": 5000 }, { defaultMs: 800 }), 3);
  assert.deepEqual(flat(parts).sort(), [...files].sort());
  // Den tunge kendte fil staar alene; de tre nye (800 ms hver) deler de to andre dele.
  assert.deepEqual(parts[0], ["lib/known.test.js"]);
  assert.equal(parts[1].length + parts[2].length, 3);
});

test("assignShards: en tidsliste-post for en fil der ikke findes mere, flytter intet", () => {
  const files = ["lib/a.test.js", "lib/b.test.js"];
  const parts = assignShards(files, TIMES({ "lib/a.test.js": 10, "lib/slettet.test.js": 99999 }), 3);
  assert.deepEqual(flat(parts).sort(), files);
});

test("assignShards: ekstra CI-trin pr. del (overhead) tages med i belastningen", () => {
  const files = ["lib/a.test.js", "lib/b.test.js", "lib/c.test.js", "lib/d.test.js"];
  const times = TIMES(Object.fromEntries(files.map((f) => [f, 1000])), { overheadMs: [0, 2500, 0] });
  const parts = assignShards(files, times, 3);
  // Del 2 har allerede 2500 ms; de fire filer fordeles paa del 1 og 3.
  assert.deepEqual(parts.map((p) => p.length), [2, 0, 2]);
});

test("assignShards: hver dels liste er sorteret efter filnavn (node:test sorterer selv sine argumenter)", () => {
  const files = ["e.test.js", "b.test.js", "a.test.js", "d.test.js", "c.test.js"];
  const parts = assignShards(files, TIMES({ "a.test.js": 10, "b.test.js": 900, "c.test.js": 500, "d.test.js": 700, "e.test.js": 20 }), 2);
  for (const part of parts) assert.deepEqual(part, [...part].sort(), part.join(","));
});

test("assignShards: overhead er vaegtid, filtiderne er overlappende (parallelism), saa overhead ganges op", () => {
  const files = ["lib/a.test.js", "lib/b.test.js", "lib/c.test.js", "lib/d.test.js"];
  const raw = TIMES(Object.fromEntries(files.map((f) => [f, 1000])), { overheadMs: [0, 1000, 0] });
  // parallelism 1: del 2 starter paa 1000 og faar lige saa meget som de andre.
  assert.deepEqual(assignShards(files, { ...raw, parallelism: 1 }, 3).map((p) => p.length), [2, 1, 1]);
  // parallelism 3: del 2 starter paa 3000 i filtid og faar ingen filer.
  assert.deepEqual(assignShards(files, { ...raw, parallelism: 3 }, 3).map((p) => p.length), [2, 0, 2]);
});

test("loadDurations: parallelism er et heltal >= 1 og er 1 som standard", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bts-dur-"));
  try {
    const write = (extra) => {
      const file = path.join(dir, "d.json");
      writeFileSync(file, JSON.stringify({ files: {}, defaultMs: 10, overheadMs: [0, 0, 0], ...extra }));
      return file;
    };
    assert.equal(loadDurations(write({})).parallelism, 1);
    assert.equal(loadDurations(write({ parallelism: 3 })).parallelism, 3);
    assert.throws(() => loadDurations(write({ parallelism: 0 })), /parallelism/u);
    assert.throws(() => loadDurations(write({ defaultMs: 0 })), /defaultMs/u);
    assert.throws(() => loadDurations(write({ files: [] })), /files/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assignShards: lige tider fordeles stabilt (lavest del ved lighed, navn-orden)", () => {
  const files = ["b.test.js", "a.test.js", "c.test.js", "d.test.js"];
  assert.deepEqual(assignShards(files, TIMES({}), 3), [["a.test.js", "d.test.js"], ["b.test.js"], ["c.test.js"]]);
});

test("selectShardFiles: delene er disjunkte, daekker alt, og ugyldig del giver fejl", () => {
  const files = Array.from({ length: 25 }, (_, i) => `lib/g${i}.test.js`);
  const times = TIMES(Object.fromEntries(files.map((f, i) => [f, 50 + i * 13])));
  const parts = [1, 2, 3].map((i) => selectShardFiles(`${i}/3`, files, times));
  assert.deepEqual(flat(parts).sort(), [...files].sort());
  assert.equal(new Set(flat(parts)).size, files.length);
  assert.throws(() => selectShardFiles("4/3", files, times), /BACKEND_TEST_SHARD/u);
});

test("verify: roed naar en fil koerte i en anden del end tidslisten tildelte den", () => {
  const discovered = ["lib/a.test.js", "lib/b.test.js", "lib/c.test.js"];
  const times = TIMES({ "lib/a.test.js": 3000, "lib/b.test.js": 2000, "lib/c.test.js": 1000 });
  const expected = assignShards(discovered, times, 3); // a -> 1, b -> 2, c -> 3
  assert.deepEqual(expected, [["lib/a.test.js"], ["lib/b.test.js"], ["lib/c.test.js"]]);
  const good = verifyShardLogs({
    total: 3,
    discovered,
    durations: times,
    logs: logs([[1, ["ran\tlib/a.test.js\t3000"]], [2, ["ran\tlib/b.test.js\t2000"]], [3, ["ran\tlib/c.test.js\t1000"]]]),
  });
  assert.equal(good.ok, true, good.errors.join("; "));
  // Alle filer koerte praecis een gang, men b og c har byttet del (fx node:test's egen fordeling).
  const swapped = verifyShardLogs({
    total: 3,
    discovered,
    durations: times,
    logs: logs([[1, ["ran\tlib/a.test.js"]], [2, ["ran\tlib/c.test.js"]], [3, ["ran\tlib/b.test.js"]]]),
  });
  assert.equal(swapped.ok, false);
  assert.equal(swapped.misassigned.length, 2);
  assert.match(swapped.errors.join(" "), /tidsliste/u);
});

test("verify: mangler, dubletter og manglende log er stadig roede med tidsliste", () => {
  const discovered = ["lib/a.test.js", "lib/b.test.js", "lib/c.test.js"];
  const times = TIMES({ "lib/a.test.js": 3000, "lib/b.test.js": 2000, "lib/c.test.js": 1000 });
  const missing = verifyShardLogs({ total: 3, discovered, durations: times, logs: logs([[1, ["ran\tlib/a.test.js"]], [2, ["ran\tlib/b.test.js"]], [3, []]]) });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ["lib/c.test.js"]);
  const dup = verifyShardLogs({
    total: 3,
    discovered,
    durations: times,
    logs: logs([[1, ["ran\tlib/a.test.js"]], [2, ["ran\tlib/b.test.js", "ran\tlib/a.test.js"]], [3, ["ran\tlib/c.test.js"]]]),
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.duplicated.length, 1);
  const noLog = verifyShardLogs({ total: 3, discovered, durations: times, logs: logs([[1, ["ran\tlib/a.test.js"]], [2, ["ran\tlib/b.test.js"]]]) });
  assert.equal(noLog.ok, false);
  assert.ok(noLog.errors.some((e) => e.includes("log mangler")));
});

test("verify: job-summary viser forventet og maalt filtid pr. del", () => {
  const discovered = ["lib/a.test.js", "lib/b.test.js"];
  const times = TIMES({ "lib/a.test.js": 120000, "lib/b.test.js": 60000 });
  const result = verifyShardLogs({
    total: 3,
    discovered,
    durations: times,
    logs: logs([[1, ["ran\tlib/a.test.js\t90000"]], [2, ["ran\tlib/b.test.js\t30000"]], [3, []]]),
  });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual([...result.measuredMs.entries()], [[1, 90000], [2, 30000], [3, 0]]);
  const summary = formatVerifySummary(result, 3);
  assert.match(summary, /Forventet/u);
  assert.match(summary, /\| 1\/3 \| 2\.0 \| 1\.5 \|/u);
});

test("buildDurationsFromLogs: samler filtid pr. fil fra del-logs og bevarer filer uden ny maaling", () => {
  const built = buildDurationsFromLogs(
    logs([[1, ["ran\tlib/a.test.js\t1500", "ran\tlib/b.test.js\t20"]], [2, ["ran\tlib/c.test.js\t700", "seen\tlib/x.test.js"]]]),
    { previous: { "lib/old.test.js": 300, "lib/a.test.js": 9 } },
  );
  assert.deepEqual(built, { "lib/a.test.js": 1500, "lib/b.test.js": 20, "lib/c.test.js": 700, "lib/old.test.js": 300 });
});

test("den committede tidsliste er gyldig, og hver rigtig testfil faar praecis en del", (t) => {
  const durations = loadDurations(DURATIONS_FILE);
  assert.ok(Number.isInteger(durations.defaultMs) && durations.defaultMs > 0);
  assert.equal(durations.overheadMs.length, SHARD_TOTAL);
  for (const ms of durations.overheadMs) assert.ok(Number.isInteger(ms) && ms >= 0);
  for (const [file, ms] of Object.entries(durations.files)) {
    assert.ok(Number.isInteger(ms) && ms > 0, `${file}: ${ms}`);
    assert.ok(TEST_FILE_SUFFIXES.some((s) => file.endsWith(s)), `${file} er ikke en testfil`);
  }
  const discovered = discoverBackendTestFiles(path.join(REPO_ROOT, "backend"));
  const known = discovered.filter((f) => f in durations.files).length;
  const parts = assignShards(discovered, durations, SHARD_TOTAL);
  assert.deepEqual(flat(parts).sort(), [...discovered].sort());
  // Friskhed og balance er IKKE en gate: en foraeldet liste goer kun delene mindre jaevne, og en
  // roed backend-changes ville blokere ogsaa urelaterede PR'er og hindre main i at give nye logs.
  const load = parts.map((p, i) => durations.overheadMs[i] * durations.parallelism + p.reduce((sum, f) => sum + (durations.files[f] ?? durations.defaultMs), 0));
  const spread = (Math.max(...load) - Math.min(...load)) / (load.reduce((a, b) => a + b, 0) / load.length);
  t.diagnostic(`tidsliste: ${known}/${discovered.length} filer kendes, spredning mellem delene ${(spread * 100).toFixed(1)} %`);
  if (known / discovered.length <= 0.75 || spread >= 0.05) {
    t.diagnostic("tidslisten boer fornyes: node scripts/ci/backend-test-shards.mjs durations --logs-dir <mappe> --write");
  }
  // Den store #3172-fil kan staa i hvilken som helst del, men er stadig kun i een.
  assert.equal(flat(parts).filter((f) => f === "lib/economyEngine.test.js").length, 1);
});

test("run-tests.js og ci.yml er koblet til tidsfordelingen, og de paakraevede navne er uaendrede", () => {
  const runner = readFileSync(path.join(REPO_ROOT, "backend", "scripts", "run-tests.js"), "utf8");
  assert.match(runner, /--backend-shard=/u);
  // Et tomt flag (--backend-shard=) skal naa parseShardSpec og fejle, ikke tavst koere hele suiten.
  assert.match(runner, /shardArg === undefined/u);
  // Flaget er et CLI-argument, ikke en miljoevariabel: run-tests.test.mjs og andre tests starter
  // run-tests.js som barn, og et arvet BACKEND_TEST_SHARD ville stille deres fixtures paa en del.
  assert.doesNotMatch(runner, /process\.env\.BACKEND_TEST_SHARD/u);
  assert.match(runner, /selectShardFiles/u);
  const ci = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ci, /--backend-shard=\$\{\{ matrix\.shard \}\}\/7/u);
  assert.doesNotMatch(ci, /--test-shard=/u, "node:test's egen fordeling efter antal filer maa ikke bruges ved siden af tidslisten");
  assert.match(ci, /\r?\n  backend-tests:\r?\n/u);
  assert.match(ci, /shard: \[1, 2, 3, 4, 5, 6, 7\]/u);
  assert.match(ci, /name: backend-test-shard \$\{\{ matrix\.shard \}\}\/7/u);
  assert.equal(SHARD_TOTAL, 7);
  assert.match(ci, /verify --logs-dir/u);
});

test("needs-backend: en aendret tidsliste udloeser backend-testene", () => {
  assert.ok(relevanceOf("scripts/ci/backend-test-durations.json", []));
  assert.ok(relevanceOf("scripts/ci/backend-test-assign.mjs", []));
});

test("assignShards: en enkelt lang fil taeller dobbelt, saa dens del faar faerre andre filer (#8505)", () => {
  const files = { "lib/lang.test.js": 240_000, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`lib/k${i}.test.js`, 60_000])) };
  const [first, second] = assignShards(Object.keys(files), TIMES(files), 2);
  assert.deepEqual([first.length, second.length], [3, 10]);
  assert.ok(first.includes("lib/lang.test.js"));
});
