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
  confirmMeasurement,
  evaluate,
  formatValue,
  limitFor,
  main,
  median,
  pagesToConfirm,
  parseArgs,
  rebaseline,
  renderMarkdown,
  resolveStaticFile,
  roundUp,
  startStaticServer,
  summarizeRuns,
  tighten,
  validateBudget,
  riderListReply,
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
    for (const key of METRICS) assert.ok(!/^9{4,}$/.test(String(page.ceiling[key])), `${page.id}.${key} ligner en pladsholder`);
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
  // lcp-tolerance ved loft 3000: max(8 %, 150 ms) = 240 ms, så nyt loft = 2001 + 240, rundet op.
  assert.equal(next.pages[0].ceiling.lcp_ms, 2250);
  assert.equal(next.pages[0].ceiling.inp_ms, 100, "et dårligere tal hæver aldrig loftet");
  assert.equal(next.pages[0].ceiling.cls, 0.05, "et umålt tal rører intet");
  assert.deepEqual(changes.map((c) => c.key), ["lcp_ms"]);
  assert.equal(budget.pages[0].ceiling.lcp_ms, 3000, "input muteres ikke");
});

test("tighten counts the tolerance so a lucky run is not locked in", () => {
  const budget = budgetWith();
  // 2800 ms er 200 ms under loftet 3000, men tolerancen er 240 ms: det er støj, intet strammes.
  const noise = tighten(budget, measuredWith({ lcp_ms: 2800, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  assert.equal(noise.budget.pages[0].ceiling.lcp_ms, 3000);
  assert.deepEqual(noise.changes, []);
  // En reel forbedring strammes, men loftet får tolerancen med, så en normal måling bagefter stadig holder.
  const lucky = tighten(budget, measuredWith({ lcp_ms: 2000, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
  const ceiling = lucky.budget.pages[0].ceiling.lcp_ms;
  assert.equal(ceiling, 2240);
  const normalAgain = evaluate(lucky.budget, measuredWith({ lcp_ms: 2230, inp_ms: 100, cls: 0.05, transfer_kb: 500 }));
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

test("Ryttere is measured with a full page, the page players see (#9156)", () => {
  assert.equal(realBudget.pages.find((page) => page.id === "riders").riders, 50);
  const broken = structuredClone(realBudget);
  broken.pages.find((page) => page.id === "riders").riders = 0;
  assert.ok(validateBudget(broken).some((error) => error.includes("riders skal være")));
});

test("the rider list mock pages and looks up ids like the database", () => {
  const list = Array.from({ length: 60 }, (_, i) => ({ id: `r${i}` }));
  const url = "https://x.test/rest/v1/rider_database_riders";
  const first = riderListReply(list, `${url}?offset=0&limit=50`);
  assert.equal(first.rows.length, 50);
  assert.equal(first.range, "0-49/60");
  assert.equal(riderListReply(list, `${url}?offset=50&limit=50`).range, "50-59/60");
  assert.deepEqual(riderListReply(list, `${url}?id=in.("r3","r7")`).rows.map((rider) => rider.id), ["r3", "r7"]);
  assert.equal(riderListReply(list, `${url}?offset=60&limit=50`).range, "*/60");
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
  // Nye lofter = målt + støj: lcp 1500 + 240, cls 0.01 + 0.02, vægt 400 + 0,5 KB (vægten svinger næsten ikke).
  assert.deepEqual(after, { lcp_ms: 1740, inp_ms: 100, cls: 0.03, transfer_kb: 400.5 });
});

test("a lighter page locks almost all of the saving, but measuring noise does not", () => {
  const budget = budgetWith();
  const at = (kb) => tighten(budget, measuredWith({ lcp_ms: 3000, inp_ms: 100, cls: 0.05, transfer_kb: kb })).budget.pages[0].ceiling.transfer_kb;
  assert.equal(at(495), 495.5, "5 KB lettere låses, selv om tolerancen er 10 KB");
  assert.equal(at(499.8), 500);
});

const ONE_PAGE = { lcp_ms: 3000, inp_ms: 100, cls: 0.05, transfer_kb: 500 };

/** Kører main med --confirm og en falsk måling pr. runde; returnerer exit-kode og hvad der blev målt. */
async function confirmRun(rounds, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), "perf-budget-confirm-"));
  const budgetPath = join(dir, "budget.json");
  writeFileSync(budgetPath, JSON.stringify(budgetWith(ONE_PAGE)));
  const calls = [];
  const measure = async (_budget, options) => {
    calls.push(options);
    const round = rounds[Math.min(calls.length, rounds.length) - 1];
    if (round instanceof Error) throw round;
    return { pages: { p: { runs: [], problems: [], notes: [], ...round } }, problems: [], durationMs: 1 };
  };
  const code = await main(["--confirm", ...extra], { budgetPath, measure, log: () => {} });
  return { code, calls };
}
const good = { summary: ONE_PAGE };
const slow = { summary: { ...ONE_PAGE, lcp_ms: 9000 } };
const heavy = { summary: { ...ONE_PAGE, transfer_kb: 900 } };

test("--confirm measures once when all is well and stops nothing", async () => {
  const { code, calls } = await confirmRun([good]);
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
});

test("--confirm: one bad measurement does not stop a change, the same breach twice does", async () => {
  assert.equal((await confirmRun([slow, good])).code, 0);
  const twice = await confirmRun([slow, slow]);
  assert.equal(twice.code, 1);
  assert.deepEqual(twice.calls[1].only, ["p"], "kun siden med bruddet måles igen");
  assert.equal((await confirmRun([slow, heavy])).code, 0, "to forskellige udsving er ikke det samme brud");
  assert.equal((await confirmRun([heavy, heavy])).code, 1);
});

test("--confirm: a page that could not be measured gets a second chance, but never passes unmeasured", async () => {
  const failed = { summary: { ...ONE_PAGE, inp_ms: null }, problems: ["trykket mangler"] };
  assert.equal((await confirmRun([failed, good])).code, 0);
  assert.equal((await confirmRun([failed, failed])).code, 2);
  assert.equal((await confirmRun([failed, slow])).code, 0, "det første LCP-tal var fint");
});

test("a confirmed breach is traced, and a failing trace does not change the result", async () => {
  const traced = await confirmRun([slow, slow], ["--trace-dir", "spor"]);
  assert.equal(traced.code, 1);
  assert.deepEqual([traced.calls[2].only, traced.calls[2].runs, traced.calls[2].traceDir], [["p"], 1, "spor"]);
  assert.equal((await confirmRun([slow, slow, new Error("intet spor")], ["--trace-dir", "spor"])).code, 1);
  assert.equal((await confirmRun([slow, good], ["--trace-dir", "spor"])).calls.length, 2, "intet brud, intet spor");
});

test("confirmMeasurement keeps both measurements and leaves other pages alone", () => {
  const first = { pages: { a: { ...slow, problems: [], notes: [] }, b: { ...good, problems: [], notes: [] } }, durationMs: 2 };
  const merged = confirmMeasurement(first, { pages: { a: { ...good, problems: [], notes: ["x"] } }, durationMs: 3 });
  assert.equal(merged.pages.a.summary.lcp_ms, 3000);
  assert.equal(merged.pages.a.measurements.length, 2);
  assert.deepEqual(merged.pages.a.notes, ["anden måling: x"]);
  assert.deepEqual(merged.pages.b, first.pages.b);
  assert.deepEqual([merged.confirmed, merged.durationMs], [["a"], 5]);
});

test("pagesToConfirm picks breached and unmeasured pages only", () => {
  const evaluation = evaluate(budgetWith(ONE_PAGE), { pages: { p: { ...good, problems: [] } } });
  assert.deepEqual(pagesToConfirm(evaluation), []);
  assert.deepEqual(pagesToConfirm(evaluate(budgetWith(ONE_PAGE), { pages: { p: { ...slow, problems: [] } } })), ["p"]);
});

test("the 17 December numbers stay as the goal and the report shows how far a page is from them", () => {
  const goals = Object.fromEntries(realBudget.pages.map((p) => [p.id, p.goal.transfer_kb]));
  assert.deepEqual(goals, { notifications: 682, dashboard: 821, team: 703, training: 830, riders: 691 });
  const budget = budgetWith(ONE_PAGE);
  budget.pages[0].goal = { ...ONE_PAGE, transfer_kb: 400 };
  assert.match(renderMarkdown(evaluate(budget, measuredWith(ONE_PAGE)), budget), /Tungere end målet fra 17\/12: P 100 KB/);
});
