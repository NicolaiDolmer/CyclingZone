// #9504: en trup ryddet og gemt på den nye planlægningsside skal huskes som ryddet, så
// assistenten ikke fylder den igen. Rutens egen kode køres her (udtrukket fra api.js, som
// rowCap8797-prøven): de tunge opslag er stubbede, mens markeringen skrives i en ægte Postgres
// (PGlite) med migrationens egen tabel og læses med assistentens egen læser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetchWithRetry } from "./supabaseFetchRetry.js";
import { dropClearMarks, isConfirmedClear, isRaceClearedForTeam, loadClearedTeamIds, saveWithClearMarks } from "./raceEntryClears.js";

const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const migration = readFileSync(new URL("../../database/2026-07-17-race-entry-clears.sql", import.meta.url), "utf8");
const TEAM = "00000000-0000-4000-8000-0000000000aa";
const RACE = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"];

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE ROLE authenticated; CREATE TABLE races (id uuid PRIMARY KEY); CREATE TABLE teams (id uuid PRIMARY KEY);
    CREATE TABLE race_entries (race_id uuid, rider_id uuid DEFAULT gen_random_uuid(), team_id uuid);
    INSERT INTO teams VALUES ('${TEAM}'); INSERT INTO races VALUES ${RACE.map((id) => `('${id}')`).join(",")};`);
  await db.exec(migration);
  return db;
}

/** Den del af Supabase-klienten, ruterne bruger, oven på PGlite. `failMark(n)`: den n'te skrivning af mærket fejler; `failUndo`: det samme for oprydningen;
 *  `lostMark(n)`: mærket skrives, men svaret går tabt (522); `failRiders`: holdets ryttere kan ikke læses; `failCheck`: mærket kan ikke læses. */
function client(db, { failMark = () => false, failUndo = false, lostMark = () => false, failRiders = false, failCheck = false } = {}) {
  let marks = 0;
  const run = (sql, params) => db.query(sql, params).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error }));
  return {
    db,
    from(table) {
      if (table === "race_entries") {
        const params = [], where = [];
        const add = (sql) => (column, value) => { params.push(value); where.push(`${column} ${sql.replace("?", `$${params.length}`)}`); return q; };
        const q = { select: () => q, order: () => q, range: () => q, eq: add("= ?"), in: add("= ANY(?)"),
          then: (ok, no) => (failRiders ? Promise.resolve({ data: null, error: { message: "kan ikke læses" } })
            : run(`SELECT race_id FROM race_entries WHERE ${where.join(" AND ")}`, params)).then(ok, no) };
        return q;
      }
      if (table !== "race_entry_clears") {
        const rows = table === "races" ? RACE.map((id) => ({ id })) : [];
        const q = { select: () => q, eq: (_c, v) => { q.id = v; return q; }, in: () => q,
          maybeSingle: async () => ({ data: rows.find((r) => r.id === q.id) ?? null, error: null }),
          then: (ok) => ok({ data: rows, error: null }) };
        return q;
      }
      return {
        // Som PostgREST: ignoreDuplicates er DO NOTHING, og svaret har kun de rækker, der blev skrevet.
        upsert: (rows, { onConflict, ignoreDuplicates = false }) => {
          const n = ++marks;
          const written = failMark(n) ? Promise.resolve({ data: null, error: { message: "nede" } })
            : run(`INSERT INTO race_entry_clears (race_id, team_id, cleared_at) SELECT race_id, team_id, cleared_at FROM json_to_recordset($1) AS r(race_id uuid, team_id uuid, cleared_at timestamptz)
               ON CONFLICT (${onConflict}) DO ${ignoreDuplicates ? "NOTHING" : "UPDATE SET cleared_at = EXCLUDED.cleared_at"} RETURNING race_id`, [JSON.stringify(rows)])
              .then((answer) => (lostMark(n) ? { data: null, error: { message: "svaret gik tabt" }, status: 522 } : answer));
          return Object.assign(written, { select: () => written });
        },
        select: (columns) => {
          const params = [], where = [];
          const add = (sql) => (column, value) => { params.push(value); where.push(`${column} ${sql.replace("?", `$${params.length}`)}`); return q; };
          const read = () => (failCheck ? Promise.resolve({ data: null, error: { message: "kan ikke læses" } })
            : run(`SELECT ${columns} FROM race_entry_clears WHERE ${where.join(" AND ")}`, params));
          const q = { eq: add("= ?"), in: add("= ANY(?)"), then: (ok, no) => read().then(ok, no),
            maybeSingle: () => read().then(({ data, error }) => ({ data: data?.[0] ?? null, error })) };
          return q;
        },
        delete: () => ({ eq: (c, first) => ({ eq: (d, second) => ({
          lt: (_e, at) => run(`DELETE FROM race_entry_clears WHERE ${c} = $1 AND ${d} = $2 AND cleared_at < $3`, [first, second, at]),
          in: (e, ids) => failUndo ? Promise.resolve({ error: { message: "nede" } })
            : run(`DELETE FROM race_entry_clears WHERE ${c} = $1 AND ${d} = $2 AND ${e} = ANY($3)`, [first, second, ids]) }) }) }),
      };
    },
  };
}

const AsyncFunction = (async () => {}).constructor;
/** Rutens handler med stubbede naboer; alt omkring race_entry_clears er den rigtige kode. */
async function call(marker, supabase, { params = {}, body, save = async () => {}, errors = [] }) {
  // Mærket har millisekunder, og to kald fra en spiller ligger aldrig i det samme.
  for (const t0 = Date.now(); Date.now() <= t0;) await new Promise(setImmediate);
  const start = api.indexOf("{\n", api.indexOf("async (req, res) =>", api.indexOf(`router.put("${marker}"`)));
  const source = api.slice(start + 1, api.indexOf("\n});\n", start));
  const saved = [];
  const deps = {
    supabase, saved, isConfirmedClear, dropClearMarks, saveWithClearMarks: (x) => saveWithClearMarks({ ...x, sleep: async () => {} }), SELECTION_BULK_MAX: 60, DID_NOT_START_REASON: "x", START_LIST_DATE_SETTLED_ERROR: "y",
    isViewerBetaTester: async () => false, isRaceEngineV2Enabled: async () => true, isRaceLineupLockedNow: async () => false,
    prepareSelectionChange: async ({ body: b }) => ({ ok: true, riderIds: b.rider_ids, freeRoleIds: [], ctx: { riders: [] } }),
    loadTeamBindingContext: async () => ({ thisWindow: null, otherRaces: [] }), findRiderBindingConflicts: () => [],
    classifyBulkSelectionConflicts: () => [], loadLockedRaceIds: async () => new Set(), selectionRoleFor: () => "helper",
    saveSelection: async (x) => { await save(x); saved.push(x.riderIds); },
    saveSelectionBulk: async (x) => { await save(x); saved.push(...x.changes.map((c) => c.rider_ids)); },
    resolveSelectionWarnings: async () => {}, recordFirstLineupSet: async () => {}, invalidateNamespace: () => {}, captureException: (e) => errors.push(e.message),
    findRejoinConflicts: async () => [], resolveBindingConflictDetails: async () => ({ resolvable: [], blocking: [] }),
  };
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await new AsyncFunction("req", "res", ...Object.keys(deps), source)({ team: { id: TEAM }, user: { id: "u" }, params, body }, res, ...Object.values(deps));
  return { ...res, saved };
}
const SINGLE = "/races/:raceId/selection";
const BULK = "/races/selection/bulk";
const isCleared = async (supabase, raceId) => (await loadClearedTeamIds({ supabase, raceId })).has(TEAM);

test("ét løb: ryddet og gemt på den nye side huskes; gemmes der en rytter igen, er mærket væk", async (t) => {
  const supabase = client(await database(t));
  const save = (body) => call(SINGLE, supabase, { params: { raceId: RACE[0] }, body });
  assert.equal((await save({ rider_ids: [], cleared: true })).code, 200);
  assert.equal(await isCleared(supabase, RACE[0]), true);
  assert.equal((await save({ rider_ids: [], cleared: true })).code, 200, "samme gem igen er ufarligt");
  assert.equal((await save({ rider_ids: ["r1"], captain_id: "r1" })).code, 200);
  assert.equal(await isCleared(supabase, RACE[0]), false);
});

test("ét løb: et tomt gem uden flag (den gamle side) og et flag med ryttere sætter intet mærke", async (t) => {
  const supabase = client(await database(t));
  await call(SINGLE, supabase, { params: { raceId: RACE[0] }, body: { rider_ids: [] } });
  await call(SINGLE, supabase, { params: { raceId: RACE[1] }, body: { rider_ids: ["r1"], cleared: true } });
  assert.equal(await isCleared(supabase, RACE[0]), false);
  assert.equal(await isCleared(supabase, RACE[1]), false);
});

test("mange løb: kun de løb, spilleren har ryddet, huskes", async (t) => {
  const supabase = client(await database(t));
  const res = await call(BULK, supabase, { body: { changes: [
    { raceId: RACE[0], rider_ids: [], cleared: true },
    { raceId: RACE[1], rider_ids: ["r1"], captain_id: "r1" },
    { raceId: RACE[2], rider_ids: [] },
  ] } });
  assert.deepEqual(res.body, { ok: true, saved: 3 });
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, false, false]);
});

const CLEAR = { rider_ids: [], cleared: true };
const single = (supabase, body, save, errors) => call(SINGLE, supabase, { params: { raceId: RACE[0] }, body, save, errors });
const bulk = (supabase, body, save, errors) => call(BULK, supabase, { body: { changes: [{ raceId: RACE[0], ...body }] }, save, errors });
const fails = async () => { throw new Error("gemmet fejlede"); };
const addRiders = (db, ...raceIds) => db.query("INSERT INTO race_entries (race_id, team_id) SELECT unnest($1::uuid[]), $2", [raceIds, TEAM]);
const removeRiders = (db, ...raceIds) => db.query("DELETE FROM race_entries WHERE team_id = $2 AND race_id = ANY($1)", [raceIds, TEAM]);
/** Holdet har en rytter i løb 0, som det har, før spilleren rydder. */
async function withRiders(t, options) {
  const supabase = client(await database(t), options);
  await addRiders(supabase.db, RACE[0]);
  return supabase;
}

for (const [name, put] of [["ét løb", single], ["mange løb", bulk]]) {
  test(`${name}: kan mærket ikke skrives, er ingen rytter slettet, og spilleren får en fejl`, async (t) => {
    const res = await put(client(await database(t), { failMark: () => true }), CLEAR);
    assert.equal(res.code, 500);
    assert.deepEqual(res.saved, [], "truppen må ikke tømmes uden mærke");
  });

  test(`${name}: mærket står, før rytterne fjernes, og en fejl midtvejs fjerner ingen ryttere`, async (t) => {
    const supabase = client(await database(t));
    let markedFirst = null;
    const res = await put(supabase, CLEAR, async () => { markedFirst = await isCleared(supabase, RACE[0]); throw new Error("nede"); });
    assert.equal(markedFirst, true);
    assert.equal(res.code, 500);
    assert.deepEqual(res.saved, []);
  });

  test(`${name}: fejler gemmet, er dets eget mærke væk igen, og rytterne taget ud én for én holder ikke holdet hjemme`, async (t) => {
    const supabase = await withRiders(t);
    assert.equal((await put(supabase, CLEAR, fails)).code, 500);
    assert.equal(await isCleared(supabase, RACE[0]), false, "mærket må ikke stå og vente");
    await removeRiders(supabase.db, RACE[0]); // den sidste rytter er taget ud
    assert.equal((await put(supabase, { rider_ids: [] })).code, 200);
    assert.equal(await isCleared(supabase, RACE[0]), false, "assistenten skal kunne udtage holdet");
  });

  test(`${name}: er truppen tømt, men svaret tabt, bliver mærket stående, så assistenten ikke fylder løbet`, async (t) => {
    const supabase = await withRiders(t);
    const lost = async () => { await removeRiders(supabase.db, RACE[0]); await fails(); };
    assert.equal((await put(supabase, CLEAR, lost)).code, 500);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });

  test(`${name}: kan holdets ryttere ikke læses efter et fejlet gem, bliver mærket stående, og det meldes`, async (t) => {
    const supabase = await withRiders(t, { failRiders: true });
    const errors = [];
    assert.equal((await put(supabase, CLEAR, fails, errors)).code, 500);
    assert.equal(await isCleared(supabase, RACE[0]), true);
    assert.ok(errors.includes("race_entry_clears undo: kan ikke læses"), errors.join(" | "));
  });

  test(`${name}: går svaret på mærket tabt én gang, prøves det igen, og løbet er ryddet og gemt`, async (t) => {
    const supabase = await withRiders(t, { lostMark: (n) => n === 1 });
    const res = await put(supabase, CLEAR);
    assert.equal(res.code, 200);
    assert.deepEqual(res.saved, [[]]);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });

  test(`${name}: går svaret på mærket tabt hver gang, fjernes mærket igen, og ingen rytter er slettet`, async (t) => {
    const supabase = await withRiders(t, { lostMark: () => true });
    const res = await put(supabase, CLEAR);
    assert.equal(res.code, 500);
    assert.deepEqual(res.saved, []);
    assert.equal(await isCleared(supabase, RACE[0]), false);
  });

  test(`${name}: lykkes mærket først i andet forsøg, og fejler gemmet, er mærket også væk`, async (t) => {
    const supabase = await withRiders(t, { lostMark: (n) => n === 1 });
    assert.equal((await put(supabase, CLEAR, fails)).code, 500);
    assert.equal(await isCleared(supabase, RACE[0]), false);
  });

  test(`${name}: fejler gemmet, bliver et mærke, der fandtes før, stående`, async (t) => {
    const supabase = client(await database(t));
    assert.equal((await put(supabase, CLEAR)).code, 200);
    await addRiders(supabase.db, RACE[0]);
    assert.equal((await put(supabase, CLEAR, fails)).code, 500);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });

  test(`${name}: fejler gemmet, mens en anden fane rydder løbet, bliver den anden fanes mærke stående`, async (t) => {
    const supabase = await withRiders(t);
    const other = async () => { assert.equal((await put(supabase, CLEAR)).code, 200); await fails(); };
    assert.equal((await put(supabase, CLEAR, other)).code, 500);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });

  test(`${name}: kan mærket ikke fjernes igen, meldes det, og gemmets egen fejl skjules ikke`, async (t) => {
    const errors = [];
    const res = await put(await withRiders(t, { failUndo: true }), CLEAR, fails, errors);
    assert.equal(res.code, 500);
    assert.ok(errors.includes("race_entry_clears undo: nede"), errors.join(" | "));
    assert.match(`${errors.join(" | ")} ${JSON.stringify(res.body)}`, /gemmet fejlede/);
  });

  test(`${name}: fejler kun den anden skrivning af mærket, er løbet stadig ryddet og gemt`, async (t) => {
    const supabase = client(await database(t), { failMark: (n) => n === 2 });
    const res = await put(supabase, CLEAR);
    assert.equal(res.code, 200);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });

  test(`${name}: to faner, rytter gemt midt i en rydning, ender aldrig tom uden mærke`, async (t) => {
    const supabase = client(await database(t));
    // Fane B gemmer en rytter, efter fane A har sat mærket, men før A fjerner rytterne.
    const other = async () => { await new Promise((r) => setTimeout(r, 5)); await put(supabase, { rider_ids: ["r1"], captain_id: "r1" }); assert.equal(await isCleared(supabase, RACE[0]), false); };
    assert.equal((await put(supabase, CLEAR, other)).code, 200);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });

  test(`${name}: to faner, rytter gemt midt i en rydning, og den anden skrivning af mærket fejler: spilleren får en fejl`, async (t) => {
    const supabase = client(await database(t), { failMark: (n) => n === 2 });
    // Fane A sætter mærket, fane B gemmer en rytter og fjerner mærket, A tømmer truppen, og A's sidste mærkeskrivning fejler.
    const other = async () => { await new Promise((r) => setTimeout(r, 5)); await put(supabase, { rider_ids: ["r1"], captain_id: "r1" }); };
    const res = await put(supabase, CLEAR, other);
    assert.equal(await isCleared(supabase, RACE[0]), false);
    assert.equal(res.code, 500, "en tom trup uden mærke må ikke meldes som gemt");
  });

  test(`${name}: fejler den anden skrivning af mærket, og kan mærket ikke læses, får spilleren en fejl`, async (t) => {
    const errors = [];
    const res = await put(client(await database(t), { failMark: (n) => n === 2, failCheck: true }), CLEAR, undefined, errors);
    assert.equal(res.code, 500);
    assert.ok(errors.some((e) => e.startsWith("race_entry_clears upsert")), errors.join(" | "));
  });

  test(`${name}: to faner, en rydning midt i et gem med ryttere beholder sit nyere mærke`, async (t) => {
    const supabase = client(await database(t));
    // Fane A rydder løbet, mens fane B's gem er undervejs; B's oprydning må kun fjerne ældre mærker.
    const other = async () => { await new Promise((r) => setTimeout(r, 5)); await put(supabase, CLEAR); };
    assert.equal((await put(supabase, { rider_ids: ["r1"], captain_id: "r1" }, other)).code, 200);
    assert.equal(await isCleared(supabase, RACE[0]), true);
  });
}

test("mange løb: fejler gemmet, fjernes kun de mærker, det selv skrev", async (t) => {
  const supabase = client(await database(t));
  await single(supabase, CLEAR); // løb 0 er ryddet i forvejen
  await addRiders(supabase.db, ...RACE);
  const changes = RACE.map((raceId) => ({ raceId, ...CLEAR }));
  assert.equal((await call(BULK, supabase, { body: { changes }, save: fails })).code, 500);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, false, false]);
});

test("Ryd dag/alt: går svaret tabt, beholder de tømte løb mærket, og kun løb med ryttere mister det", async (t) => {
  const supabase = client(await database(t));
  await addRiders(supabase.db, ...RACE);
  const save = async () => { await removeRiders(supabase.db, RACE[0], RACE[1]); await fails(); };
  await assert.rejects(saveWithClearMarks({ supabase, teamId: TEAM, raceIds: RACE, save }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, true, false]);
});

test("gennem den rigtige klient: et 522 på mærket prøves igen, højst 3 gange og aldrig som overskrivning; andre fejl prøves ikke igen", async () => {
  const run = async (failures, status = 522) => {
    const first = [], waits = [];
    let saves = 0;
    const baseFetch = async (_url, init) => {
      const prefer = new Headers(init?.headers).get("prefer") ?? "";
      if (init?.method !== "POST") return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      if (saves === 0) first.push(prefer);
      return saves === 0 && first.length <= failures ? new Response('{"message":"nede"}', { status }) : new Response(null, { status: 201 });
    };
    const supabase = createClient("https://x.supabase.co", "service-key", { global: { fetch: createSupabaseFetchWithRetry(baseFetch) } });
    const result = await saveWithClearMarks({ supabase, teamId: TEAM, raceIds: [RACE[0]], save: async () => { saves += 1; }, sleep: async (ms) => { waits.push(ms); } })
      .then(() => "gemt", () => "fejl");
    assert.ok(first.every((p) => p.includes("resolution=ignore-duplicates")), first.join(" | "));
    return { result, saves, waits, tries: first.length };
  };
  assert.deepEqual(await run(1), { result: "gemt", saves: 1, waits: [300], tries: 2 });
  assert.deepEqual(await run(9), { result: "fejl", saves: 0, waits: [300, 1000], tries: 3 });
  assert.deepEqual(await run(9, 403), { result: "fejl", saves: 0, waits: [], tries: 1 });
});

test("visningen: et løb er kun ryddet, når mærket findes og truppen er tom", async (t) => {
  const supabase = client(await database(t));
  const shown = (riderCount) => isRaceClearedForTeam({ supabase, teamId: TEAM, raceId: RACE[0], riderCount });
  assert.equal(await shown(0), false, "tomt uden mærke");
  await single(supabase, CLEAR);
  assert.equal(await shown(0), true);
  assert.equal(await shown(3), false, "et gammelt mærke ved siden af ryttere tæller ikke");
});

test("visningen: kan mærket ikke læses, er svaret ukendt og fejlen meldt; udtagelsen lukker ikke", async () => {
  const errors = [];
  const ask = (maybeSingle, riderCount = 0) => isRaceClearedForTeam({ supabase: { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle }) }) }) }) },
    teamId: TEAM, raceId: RACE[0], riderCount, onError: (e) => errors.push(e.message) });
  assert.equal(await ask(async () => ({ data: null, error: { message: "nede" } })), null);
  assert.equal(await ask(async () => { throw new Error("afbrudt"); }), null);
  assert.deepEqual(errors, ["race_entry_clears (selection): nede", "race_entry_clears (selection): afbrudt"]);
  assert.equal(await ask(async () => { throw new Error("må ikke spørges"); }, 2), false, "med ryttere er løbet ikke ryddet");
  assert.match(api, /isRaceClearedForTeam\(\{[^;]*onError: captureException \}\)/);
});

test("Ryd dag/alt sletter også først rytterne, når mærket er skrevet", () => {
  const route = api.slice(api.indexOf('router.post("/races/distribution/clear"'));
  const body = route.slice(0, route.indexOf("\n});\n"));
  const wrap = body.indexOf("await saveWithClearMarks({");
  assert.ok(wrap > 0 && body.indexOf('from("race_entries")') > wrap);
});
