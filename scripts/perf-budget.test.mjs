// Enhedstest af fartloftet (#9079). Ingen browser: kun regnestykkerne,
// "må kun blive bedre"-reglen, budgetfilen og serverens filopslag.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  BUDGET_PATH,
  METRICS,
  buildStaticIndex,
  calibrateSlowdown,
  evaluate,
  formatValue,
  limitFor,
  main,
  median,
  parseArgs,
  rebaseline,
  renderMarkdown,
  resolveStaticFile,
  roundUp,
  startStaticServer,
  summarizeRuns,
  tighten,
  validateBudget,
} from "./perf-budget.mjs";

const realBudget = JSON.parse(readFileSync(BUDGET_PATH, "utf8"));

function budgetWith(ceiling = { lcp_ms: 3000, inp_ms: 100, cls: 0.05, transfer_kb: 500 }) {
  const budget = structuredClone(realBudget);
  budget.pages = [{ ...structuredClone(realBudget.pages[0]), id: "p", label: "P", path: "/p", baseline: { ...ceiling }, ceiling: { ...ceiling } }];
  return budget;
}
const measuredWith = (summary) => ({ pages: { p: { summary, problems: [] } } });

test("the committed budget is valid and covers the five core pages", () => {
  assert.deepEqual(validateBudget(realBudget), []);
  assert.deepEqual(realBudget.pages.map((p) => p.path).sort(), ["/dashboard", "/notifications", "/riders", "/team", "/training"]);
  assert.equal(realBudget.runs, 3);
  assert.deepEqual(realBudget.targets, { lcp_ms: 2500, inp_ms: 200, cls: 0.1 });
});

test("the committed ceilings are measured numbers, not placeholders", () => {
  assert.match(String(realBudget.baseline_measured_at), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(realBudget.profile.cpu.reference_score > 0, "reference_score kommer fra målingen");
  for (const page of realBudget.pages) {
    for (const key of METRICS) assert.ok(page.ceiling[key] < 9999, `${page.id}.${key} ligner en pladsholder`);
  }
});

test("median picks the middle and ignores missing values", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([null, 5, undefined]), 5);
  assert.equal(median([]), null);
});

test("a metric needs a majority of runs, so one failed run of three is tolerated but two are not", () => {
  const ok = summarizeRuns([{ lcp_ms: 1000 }, { error: "x" }, { lcp_ms: 3000 }]);
  assert.equal(ok.lcp_ms, 2000);
  const bad = summarizeRuns([{ lcp_ms: 1000 }, { error: "x" }, { error: "y" }]);
  assert.equal(bad.lcp_ms, null);
});

test("roundUp never rounds below the measured value and drops float noise", () => {
  assert.equal(roundUp("lcp_ms", 2501), 2510);
  assert.equal(roundUp("lcp_ms", 2510), 2510);
  assert.equal(roundUp("cls", 0.1), 0.1);
  assert.equal(roundUp("cls", 0.0301), 0.031);
  assert.equal(roundUp("transfer_kb", 698.41), 698.5);
  assert.equal(roundUp("inp_ms", 57), 64);
});

test("CPU slowdown scales with the host so a faster machine is braked harder", () => {
  assert.equal(calibrateSlowdown({ nominal: 4, referenceScore: 1000, hostScore: 2000 }), 8);
  assert.equal(calibrateSlowdown({ nominal: 4, referenceScore: 1000, hostScore: 500 }), 2);
  assert.equal(calibrateSlowdown({ nominal: 4, referenceScore: null, hostScore: 2000 }), 4);
  assert.equal(calibrateSlowdown({ nominal: 4, referenceScore: 1000, hostScore: 100 }), 1, "aldrig under 1x");
  assert.equal(calibrateSlowdown({ nominal: 4, referenceScore: 100, hostScore: 100000 }), 20, "loftet på 20x");
});

test("tolerance is the larger of percent and absolute margin", () => {
  assert.equal(limitFor("lcp_ms", 1000, { lcp_ms: { pct: 10, abs: 150 } }), 1150);
  assert.equal(limitFor("lcp_ms", 10000, { lcp_ms: { pct: 10, abs: 150 } }), 11000);
  assert.equal(limitFor("cls", 0.05, {}), 0.05);
});

test("a value within ceiling plus tolerance passes, above it is a breach", () => {
  const budget = budgetWith();
  const within = evaluate(budget, measuredWith({ lcp_ms: 3100, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  assert.equal(within.status, "ok");
  const over = evaluate(budget, measuredWith({ lcp_ms: 9000, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  assert.equal(over.status, "over");
  assert.deepEqual(over.breaches.map((b) => [b.page, b.key]), [["p", "lcp_ms"]]);
});

test("a missing metric is a measurement problem, not a pass", () => {
  const result = evaluate(budgetWith(), measuredWith({ lcp_ms: 1000, inp_ms: null, cls: 0, transfer_kb: 10 }));
  assert.equal(result.status, "error");
  assert.match(result.problems.join("\n"), /p: INP kunne ikke måles/);
});

test("--only limits evaluation to the chosen pages", () => {
  const result = evaluate(realBudget, { pages: {} }, { only: ["riders"] });
  assert.deepEqual(result.pages.map((p) => p.id), ["riders"]);
});

test("within-target flag compares against the 2.5 s / 200 ms / 0.1 targets", () => {
  const result = evaluate(budgetWith({ lcp_ms: 9000, inp_ms: 300, cls: 0.2, transfer_kb: 500 }), measuredWith({ lcp_ms: 8000, inp_ms: 150, cls: 0.2, transfer_kb: 400 }));
  const flags = Object.fromEntries(result.pages[0].metrics.map((m) => [m.key, m.withinTarget]));
  assert.deepEqual(flags, { lcp_ms: false, inp_ms: true, cls: false, transfer_kb: null });
});

test("tighten only ever lowers a ceiling", () => {
  const budget = budgetWith();
  const { budget: next, changes } = tighten(budget, measuredWith({ lcp_ms: 2001, inp_ms: 900, cls: null, transfer_kb: 500 }));
  // lcp-tolerance ved loft 3000: max(15 %, 150 ms) = 450 ms, så nyt loft = 2001 + 450, rundet op.
  assert.equal(next.pages[0].ceiling.lcp_ms, 2460);
  assert.equal(next.pages[0].ceiling.inp_ms, 100, "et dårligere tal hæver aldrig loftet");
  assert.equal(next.pages[0].ceiling.cls, 0.05, "et umålt tal rører intet");
  assert.deepEqual(changes.map((c) => c.key), ["lcp_ms"]);
  assert.equal(budget.pages[0].ceiling.lcp_ms, 3000, "input muteres ikke");
});

test("tighten counts the tolerance so a lucky run is not locked in", () => {
  const budget = budgetWith();
  // 2600 ms er 400 ms under loftet 3000, men tolerancen er 450 ms: det er støj, intet strammes.
  const noise = tighten(budget, measuredWith({ lcp_ms: 2600, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  assert.equal(noise.budget.pages[0].ceiling.lcp_ms, 3000);
  assert.deepEqual(noise.changes, []);
  // En reel forbedring strammes, men loftet får tolerancen med, så en normal måling bagefter stadig holder.
  const lucky = tighten(budget, measuredWith({ lcp_ms: 2000, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  const ceiling = lucky.budget.pages[0].ceiling.lcp_ms;
  assert.equal(ceiling, 2450);
  const normalAgain = evaluate(lucky.budget, measuredWith({ lcp_ms: 2400, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  assert.equal(normalAgain.status, "ok", "en normal måling efter en heldig må ikke slå det nye loft");
});

test("one failed run out of three is only a note when the majority still measured", () => {
  const budget = budgetWith();
  const runs = [{ lcp_ms: 2000, inp_ms: 50, cls: 0.01, transfer_kb: 400 }, { error: "kørsel 2 fejlede: timeout" }, { lcp_ms: 2100, inp_ms: 60, cls: 0.01, transfer_kb: 400 }];
  const measured = { pages: { p: { runs, summary: summarizeRuns(runs), problems: [], notes: ["kørsel 2 fejlede: timeout"] } }, problems: [] };
  const result = evaluate(budget, measured);
  assert.equal(result.status, "ok", "flertallet målte; én fejlet kørsel gør ikke målingen ugyldig");
  assert.deepEqual(result.notes, ["p: kørsel 2 fejlede: timeout"]);
  // To af tre fejlede: intet flertal, så tallene er umålte og målingen er en fejl.
  const bad = [runs[0], { error: "x" }, { error: "y" }];
  const failed = evaluate(budget, { pages: { p: { runs: bad, summary: summarizeRuns(bad), problems: [], notes: ["x", "y"] } }, problems: [] });
  assert.equal(failed.status, "error");
});

test("validateBudget rejects a ceiling above day one", () => {
  const budget = budgetWith();
  budget.pages[0].ceiling.lcp_ms = budget.pages[0].baseline.lcp_ms + 1;
  assert.match(validateBudget(budget).join("\n"), /lofter må kun sænkes/);
});

test("validateBudget requires interactions and one action per step", () => {
  const budget = budgetWith();
  budget.pages[0].interactions = [];
  assert.match(validateBudget(budget).join("\n"), /kan INP ikke måles/);
  budget.pages[0].interactions = [{ tap: "a", press: "Enter" }];
  assert.match(validateBudget(budget).join("\n"), /præcis én af tap\/type\/press/);
});

test("validateBudget catches duplicate ids and bad paths", () => {
  const budget = structuredClone(realBudget);
  budget.pages[1].id = budget.pages[0].id;
  budget.pages[2].path = "team";
  const errors = validateBudget(budget).join("\n");
  assert.match(errors, /brugt to gange/);
  assert.match(errors, /path skal starte med \//);
});

test("rebaseline sets baseline and ceiling to the measurement and keeps an existing CPU reference", () => {
  const budget = budgetWith();
  const next = rebaseline(budget, measuredWith({ lcp_ms: 1234, inp_ms: 50, cls: 0.0123, transfer_kb: 321.01 }), { date: "2026-12-17", hostScore: 2345.6 });
  assert.deepEqual(next.pages[0].baseline, { lcp_ms: 1240, inp_ms: 56, cls: 0.013, transfer_kb: 321.1 });
  assert.deepEqual(next.pages[0].ceiling, next.pages[0].baseline);
  assert.equal(next.baseline_measured_at, "2026-12-17");
  // Målingen er kalibreret mod den eksisterende reference; den må ikke byttes ud.
  assert.equal(next.profile.cpu.reference_score, budget.profile.cpu.reference_score);
  // Uden reference var målingen ukalibreret, så maskinens score bliver referencen.
  const uncalibrated = budgetWith();
  uncalibrated.profile.cpu.reference_score = null;
  assert.equal(rebaseline(uncalibrated, measuredWith({ lcp_ms: 1234, inp_ms: 50, cls: 0.0123, transfer_kb: 321.01 }), { date: "2026-12-17", hostScore: 2345.6 }).profile.cpu.reference_score, 2346);
  assert.throws(() => rebaseline(budgetWith(), measuredWith({ lcp_ms: 1 }), { date: "x" }), /ikke målt/);
});

test("report shows value, ceiling and targets side by side and marks breaches", () => {
  const budget = budgetWith();
  const md = renderMarkdown(evaluate(budget, measuredWith({ lcp_ms: 9000, inp_ms: 50, cls: 0, transfer_kb: 100 })), budget);
  assert.match(md, /Mål: LCP 2,50 s · INP 200 ms · CLS 0,1/);
  assert.match(md, /\| P \(`\/p`\) \| ❌ 9,00 s \| 3,00 s \| ✅ 50 ms \| 100 ms/);
  assert.match(md, /\*\*Over loftet:\*\*/);
  assert.equal(formatValue("cls", null), "ikke målt");
});

// dist ligger i en undermappe, så "secret.txt" er en ægte fil lige uden for den.
function makeDist() {
  const parent = mkdtempSync(join(tmpdir(), "perf-budget-test-"));
  const dist = join(parent, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(dist, "help"));
  writeFileSync(join(parent, "secret.txt"), "secret");
  writeFileSync(join(dist, "app.html"), "app");
  writeFileSync(join(dist, "index.html"), "landing");
  writeFileSync(join(dist, "help", "index.html"), "help");
  writeFileSync(join(dist, "assets", "a.js"), "js");
  return dist;
}

test("static file lookup serves files, folders and the app shell, and refuses escapes", () => {
  const dist = makeDist();
  const index = buildStaticIndex(dist);
  assert.equal(resolveStaticFile(index, "/assets/a.js?v=1"), join(dist, "assets", "a.js"));
  assert.equal(resolveStaticFile(index, "/help"), join(dist, "help", "index.html"));
  assert.equal(resolveStaticFile(index, "/help/"), join(dist, "help", "index.html"));
  assert.equal(resolveStaticFile(index, "/"), join(dist, "index.html"));
  assert.equal(resolveStaticFile(index, "/riders"), join(dist, "app.html"));
  assert.equal(resolveStaticFile(index, "/assets"), join(dist, "app.html"), "en mappe uden index.html giver app-skallen");
  assert.equal(resolveStaticFile(index, "/assets/missing.js"), null, "et manglende stykke er 404, ikke app-skallen");
  assert.equal(resolveStaticFile(index, "/../../etc/passwd"), null, "kan ikke forlade dist");
  assert.equal(resolveStaticFile(index, "/%E0%A4%A"), null);
});

test("static file lookup never leaves dist through dot segments, encoding or backslashes", () => {
  const dist = makeDist();
  const index = buildStaticIndex(dist);
  for (const url of ["/../secret.txt", "../secret.txt", "/%2e%2e%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"]) {
    assert.equal(resolveStaticFile(index, url), null, url);
  }
  // Bagudskråstreg deler kun stier på Windows; andre steder er det et ukendt navn, som giver app-skallen.
  const backslash = sep === "\\" ? null : join(dist, "app.html");
  for (const url of ["/..\\secret.txt", "/%2e%2e%5csecret.txt"]) {
    assert.equal(resolveStaticFile(index, url), backslash, url);
  }
  assert.equal(resolveStaticFile(index, "/assets/../help"), join(dist, "help", "index.html"), ".. inden for dist virker stadig");
});

test("the static server answers 200 and 404 from the lookup", async () => {
  const server = await startStaticServer(makeDist(), { http2Enabled: false });
  try {
    const get = async (path) => {
      const res = await fetch(server.origin + path);
      return [res.status, await res.text()];
    };
    assert.deepEqual(await get("/assets/a.js"), [200, "js"]);
    assert.deepEqual(await get("/riders"), [200, "app"]);
    assert.deepEqual(await get("/assets/missing.js"), [404, "not found"]);
    assert.deepEqual(await get("/..%2fsecret.txt"), [404, "not found"]);
  } finally {
    await server.close();
  }
});

test("argument parsing rejects unknown flags and bad combinations", () => {
  assert.deepEqual(parseArgs(["--only", "a", "--only", "b", "--runs", "2"]).only, ["a", "b"]);
  assert.throws(() => parseArgs(["--nope"]), /Ukendt argument/);
  assert.throws(() => parseArgs(["--runs", "0"]), /--runs/);
  assert.throws(() => parseArgs(["--update", "--rebaseline"]), /enten/);
});

test("main re-evaluates a saved measurement and returns 0, 1 or 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "perf-budget-main-"));
  const budgetPath = join(dir, "budget.json");
  writeFileSync(budgetPath, JSON.stringify(budgetWith()));
  const save = (summary) => {
    const file = join(dir, `m-${Math.random()}.json`);
    writeFileSync(file, JSON.stringify({ measured: measuredWith(summary) }));
    return file;
  };
  const quiet = () => {};
  assert.equal(await main(["--from", save({ lcp_ms: 1000, inp_ms: 50, cls: 0, transfer_kb: 100 })], { budgetPath, log: quiet }), 0);
  assert.equal(await main(["--from", save({ lcp_ms: 99999, inp_ms: 50, cls: 0, transfer_kb: 100 })], { budgetPath, log: quiet }), 1);
  assert.equal(await main(["--from", save({ lcp_ms: 1000, inp_ms: null, cls: 0, transfer_kb: 100 })], { budgetPath, log: quiet }), 2);
  assert.equal(await main(["--only", "nope"], { budgetPath, log: quiet }), 2);
});

test("--update through main lowers a beaten ceiling on disk and never raises one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "perf-budget-update-"));
  const budgetPath = join(dir, "budget.json");
  writeFileSync(budgetPath, JSON.stringify(budgetWith()));
  const file = join(dir, "m.json");
  writeFileSync(file, JSON.stringify({ measured: measuredWith({ lcp_ms: 1500, inp_ms: 150, cls: 0.01, transfer_kb: 400 }) }));
  // inp 150 er over loftet 100 + 40 ms tolerance: exit 1, men lofterne sænkes stadig dér hvor tallet er bedre.
  assert.equal(await main(["--from", file, "--update"], { budgetPath, log: () => {} }), 1);
  const after = JSON.parse(readFileSync(budgetPath, "utf8")).pages[0].ceiling;
  // Nye lofter = målt + tolerance: lcp 1500 + 450, cls 0.01 + 0.02, vægt 400 + max(2 % af 500, 5) KB.
  assert.deepEqual(after, { lcp_ms: 1950, inp_ms: 100, cls: 0.03, transfer_kb: 410 });
});
