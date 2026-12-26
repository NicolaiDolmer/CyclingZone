import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { forgetKnownConfigKeys, MAX_BATCHED_KEYS, MAX_CONCURRENT_READS, pageReadsClient, warm } from "./pageReads8389.js";
import { clearFlagStageCache, readFlagStage } from "./featureStage.js";
import { clearPrivateConfigCache, readPrivateConfigEntry } from "./privateConfig.ts";
import { loadTrainingScoreRows, scoreWindows } from "./trainingPageReads8389.js";

/** Lille klient, der husker hvert sendt opslag og svarer med `answer(kald)`. */
function recorder(answer) {
  const sent = [];
  const chain = (call) => {
    const query = {};
    for (const m of ["select", "eq", "in", "gte", "lt", "gt", "order", "limit", "range", "maybeSingle", "insert", "update"]) query[m] = (...args) => { call.steps.push([m, ...args]); return query; };
    query.then = (ok, fail) => { sent.push(call); return Promise.resolve().then(() => answer(call, sent.length)).then(ok, fail); };
    return query;
  };
  return { sent, from: (table) => chain({ table, steps: [] }), rpc: (name, args) => chain({ rpc: name, args, steps: [] }) };
}
const flag = (db, key) => db.from("app_config").select("value").eq("key", key).maybeSingle();

beforeEach(() => forgetKnownConfigKeys());

test("samme læsning sendes én gang, og hver kalder får sin egen kopi", async () => {
  const raw = recorder(() => ({ data: [{ id: 1, tags: ["a"] }], error: null }));
  const db = pageReadsClient(raw, { page: "p" });
  // pagination-safe: falsk klient, ingen database.
  const [a, b] = await Promise.all([db.from("riders").select("id").in("id", [2, 1]), db.from("riders").select("id").in("id", [1, 2])]);
  a.data[0].tags.push("ændret");
  assert.deepEqual(b.data, [{ id: 1, tags: ["a"] }]);
  assert.equal(raw.sent.length, 1);
  await db.from("riders").select("id").in("id", [1, 3]);
  assert.equal(raw.sent.length, 2);
});

test("to sidevisninger deler aldrig rækker", async () => {
  let n = 0;
  const raw = recorder(() => ({ data: [{ n: ++n }], error: null }));
  // pagination-safe: falsk klient, ingen database.
  const read = () => pageReadsClient(raw, { page: "p" }).from("riders").select("id");
  assert.deepEqual([(await read()).data[0].n, (await read()).data[0].n], [1, 2]);
});

test("en fejl huskes ikke: næste kalder spørger igen", async () => {
  const raw = recorder((_c, n) => (n === 1 ? { data: null, error: { message: "boom" } } : { data: [], error: null }));
  const db = pageReadsClient(raw, { page: "p" });
  // pagination-safe: falsk klient, ingen database.
  assert.equal((await db.from("riders").select("id")).error.message, "boom");
  assert.equal((await db.from("riders").select("id")).error, null);
});

test("skrivninger og ukendte databasefunktioner går altid direkte igennem", async () => {
  const raw = recorder(() => ({ data: null, error: null }));
  const db = pageReadsClient(raw, { page: "p", rpcs: ["kun_laes"] });
  await db.from("x").insert({ a: 1 }); await db.from("x").insert({ a: 1 });
  await db.rpc("skriv", {}); await db.rpc("skriv", {});
  await db.rpc("kun_laes", { a: 1 }); await db.rpc("kun_laes", { a: 1 }); await db.rpc("kun_laes", { a: 2 });
  assert.equal(raw.sent.length, 6);
});

test("en kontakt, der ændres mens siden hentes, læses igen og gemmes aldrig med den gamle værdi", async () => {
  const values = { a: "off", b: "off" };
  const raw = recorder(({ steps }) => (steps[1][0] === "in"
    ? { data: steps[1][2].map((key) => ({ key, value: values[key] })), error: null }
    : { data: { value: values[steps[1][2]] }, error: null }));
  const first = pageReadsClient(raw, { page: "p" });
  await flag(first, "a"); await flag(first, "b");
  const db = pageReadsClient(raw, { page: "p" });
  assert.equal(await readFlagStage(db, "a"), "off"); // henter a og b samlet
  values.a = "on"; values.b = "on";
  clearFlagStageCache(); // det, admin-skrivningen gør
  assert.equal(await readFlagStage(db, "b"), "on");
  assert.equal(await readFlagStage(db, "a"), "on");
});

test("kontakter samles i ét opslag og læses friskt ved hver sidevisning", async () => {
  const values = { a: "on", b: "off" };
  const raw = recorder(({ steps }) => (steps[1][0] === "in"
    ? { data: steps[1][2].filter((k) => k in values).map((key) => ({ key, value: values[key] })), error: null }
    : { data: steps[1][2] in values ? { value: values[steps[1][2]] } : null, error: null }));
  const view = async () => { const db = pageReadsClient(raw, { page: "p" }); return (await Promise.all(["a", "b", "mangler"].map((k) => flag(db, k)))).map((r) => r.data?.value ?? null); };
  assert.deepEqual(await view(), ["on", "off", null]);
  raw.sent.length = 0; values.a = "off";
  assert.deepEqual(await view(), ["off", "off", null]);
  assert.equal(raw.sent.length, 1);
});

test("fejler det samlede opslag, spørges der på hver kontakt, og dens egen fejl når frem", async () => {
  let down = false;
  const raw = recorder(({ steps }) => (down && (steps[1][0] === "in" || steps[1][2] === "a") ? { data: null, error: { message: "nede" } } : { data: { value: "on" }, error: null }));
  await Promise.all([flag(pageReadsClient(raw, { page: "p" }), "a"), flag(pageReadsClient(raw, { page: "p" }), "b")]);
  down = true;
  const db = pageReadsClient(raw, { page: "p" });
  assert.equal((await flag(db, "a")).error.message, "nede");
  assert.equal((await flag(db, "b")).data.value, "on");
});

test("listen over huskede kontakter har et loft", async () => {
  const raw = recorder(() => ({ data: null, error: null }));
  const db = pageReadsClient(raw, { page: "p" });
  for (let i = 0; i < MAX_BATCHED_KEYS + 5; i += 1) await flag(db, `k${i}`);
  raw.sent.length = 0;
  await flag(pageReadsClient(raw, { page: "p" }), "k0");
  assert.equal(raw.sent[0].steps[1][2].length, MAX_BATCHED_KEYS);
});

test("en opvarmning, der fejler, når aldrig siden", async () => {
  warm(() => { throw new Error("synkron"); });
  warm(async () => { throw new Error("asynkron"); });
  await new Promise((resolve) => setImmediate(resolve));
});

test("én sidevisning har aldrig flere opslag i gang end loftet, og en fejl giver pladsen videre", async () => {
  let open = 0; let peak = 0;
  const raw = recorder(async (_c, n) => {
    open += 1; peak = Math.max(peak, open);
    await new Promise((resolve) => setImmediate(resolve));
    open -= 1;
    if (n % 3 === 0) throw new Error("forbindelsen røg");
    return n % 3 === 1 ? { data: null, error: { message: "nede" } } : { data: [], error: null };
  });
  const db = pageReadsClient(raw, { page: "p" });
  const total = MAX_CONCURRENT_READS * 4;
  // pagination-safe: falsk klient, ingen database.
  const done = await Promise.allSettled(Array.from({ length: total }, (_, i) => db.from("riders").select("id").eq("id", i)));
  assert.equal(done.length, total);
  assert.equal(raw.sent.length, total);
  assert.equal(peak, MAX_CONCURRENT_READS);
});

test("de private indstillinger huskes på tværs af sidevisninger, som uden sidens klient", async () => {
  clearPrivateConfigCache();
  const raw = recorder(() => ({ data: { value: { a: 1 } }, error: null }));
  const schema = (value) => value;
  const read = (db) => readPrivateConfigEntry(db, "proeve", { schema, log: {} });
  await read(pageReadsClient(raw, { page: "p" }));
  await read(pageReadsClient(raw, { page: "p" }));
  await read(raw);
  assert.equal(raw.sent.length, 1);
  clearPrivateConfigCache();
});

test("vinduerne dækker hver dato før `before` præcis én gang", () => {
  for (const days of [1, 2, 3, 7, 40]) {
    const windows = scoreWindows({ since: "2026-11-15", before: "2026-12-15", days });
    for (let d = Date.parse("2026-11-13T12:00:00Z"); d <= Date.parse("2026-12-17T12:00:00Z"); d += 86_400_000) {
      const date = new Date(d).toISOString().slice(0, 10);
      const hits = windows.filter((w) => date >= w.from && date < w.before).length;
      assert.equal(hits, date >= "2026-11-15" && date < "2026-12-15" ? 1 : 0, `${days} ${date}`);
    }
  }
  assert.deepEqual(scoreWindows({ since: "2026-12-15", before: "2026-12-15", days: 3 }), []);
});

/** `perDay(dag)` rækker pr. dato i december; svarer som PostgREST med højst 1000 rækker. */
function scoreTable(perDay) {
  const all = [];
  for (let day = 15; day >= 1; day -= 1) for (let i = 0; i < perDay(day); i += 1) all.push({ id: `${String(i).padStart(4, "0")}-${String(day).padStart(2, "0")}`, tick_date: `2026-12-${String(day).padStart(2, "0")}` });
  const raw = recorder(({ steps }) => {
    const arg = (m) => steps.find((s) => s[0] === m);
    const byDate = steps.some((s) => s[0] === "order" && s[1] === "tick_date");
    const rows = all.filter((r) => r.tick_date >= arg("gte")[2] && (!arg("lt") || r.tick_date < arg("lt")[2]) && (!arg("gt") || r.id > arg("gt")[2]));
    if (!byDate) rows.sort((a, b) => (a.id < b.id ? -1 : 1));
    return { data: rows.slice(0, arg("limit")[1]), error: null };
  });
  return { all, raw };
}

test("træningsscorer: samme rækker og rækkefølge som ét opslag, forklaringer kun for i dag", async () => {
  const shapes = { lille: () => 20, praecis_en_side: (d) => (d === 14 ? 1000 : 0), stor: () => 270, taet: () => 400, over_en_side_paa_en_dag: () => 1300, ujaevn: (d) => (d > 12 ? 30 : 900), tom: () => 0 };
  for (const [name, perDay] of Object.entries(shapes)) {
    for (const since of ["2026-12-02", "2026-12-14", "2026-12-15"]) {
      const { all, raw } = scoreTable(perDay);
      const rows = await loadTrainingScoreRows({ supabase: raw, teamId: "t", since, today: "2026-12-15" });
      assert.deepEqual(rows, all.filter((r) => r.tick_date >= since), `${name} ${since}`);
      for (const { steps } of raw.sent) assert.equal(steps[0][1].includes("contributions"), !steps.some((s) => s[0] === "lt"));
    }
  }
});

test("træningsscorer: et hold under 1000 rækker koster to opslag, ikke ét pr. vindue", async () => {
  const { raw } = scoreTable(() => 60);
  await loadTrainingScoreRows({ supabase: raw, teamId: "t", since: "2026-11-15", today: "2026-12-15" });
  assert.equal(raw.sent.length, 2);
});

test("opvarmningens stab-opslag melder aldrig selv en fejl: det gør rutens eget kald", async () => {
  const { readFileSync } = await import("node:fs");
  const selection = readFileSync(new URL("./selectionPageReads8389.js", import.meta.url), "utf8");
  const training = readFileSync(new URL("./trainingPageReads8389.js", import.meta.url), "utf8");
  assert.match(selection, /loadTrainingStaffContext\(db, teamId, \{ track: "medical", captureExceptionFn: null \}\)/);
  assert.match(selection, /loadDoctorReportForSelection\(\{[^;]*captureExceptionFn: null \}\);/);
  assert.match(training, /loadTeamFatigueForecast\(\{[^;]*captureExceptionFn: null \}\);/);
  const { loadTeamMedicalBonus } = await import("./medicalEffects.js");
  const down = recorder(() => ({ data: null, error: { message: "nede" } }));
  const errors = [];
  const original = console.error;
  console.error = (line) => errors.push(line);
  try {
    assert.equal(await loadTeamMedicalBonus(down, "hold", { captureExceptionFn: null }), 0);
    assert.equal(errors.length, 0);
    await loadTeamMedicalBonus(down, "hold");
    assert.equal(errors.length, 1, "det rigtige kald melder stadig");
  } finally { console.error = original; }
});
