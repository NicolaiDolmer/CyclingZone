// #9504: en trup ryddet og gemt på den nye planlægningsside skal huskes som ryddet, så
// assistenten ikke fylder den igen. Rutens egen kode køres her (udtrukket fra api.js, som
// rowCap8797-prøven): de tunge opslag er stubbede. Holdudtagelsens RPC er efterlignet i en ægte
// Postgres (PGlite) med migrationens egen tabel: hele gemmet eller intet, og mærket følger
// truppen, som i database/2026-12-17-9504-clear-mark-in-selection-rpc.sql (selve SQL'en prøves
// på en rigtig PostgreSQL i backend/lib/testdb/clearMarkInSelection9504.pg.test.js). Mærket
// læses med assistentens egen læser. "Ryd dag/alt" skriver stadig selv mærket (saveWithClearMarks).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetchWithRetry } from "./supabaseFetchRetry.js";
import { isConfirmedClear, isConfirmedDbRejection, isRaceClearedForTeam, loadClearedTeamIds, saveWithClearMarks } from "./raceEntryClears.js";
import { saveSelection } from "./raceSelection.js";

// AGENTS regel 16: proever laeser aldrig vaeguret.
const FIXED_CLOCK = () => new Date("2026-12-18T09:00:00Z");

const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const migration = readFileSync(new URL("../../database/2026-07-17-race-entry-clears.sql", import.meta.url), "utf8");
const batchMigration = readFileSync(new URL("../../database/2026-12-18-9504-clear-mark-in-unit-batch.sql", import.meta.url), "utf8");
const TEAM = "00000000-0000-4000-8000-0000000000aa";
const RACE = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"];

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE ROLE authenticated; CREATE TABLE races (id uuid PRIMARY KEY); CREATE TABLE teams (id uuid PRIMARY KEY);
    CREATE TABLE race_entries (race_id uuid, rider_id uuid DEFAULT gen_random_uuid(), team_id uuid, is_auto_filled boolean NOT NULL DEFAULT false);
    CREATE TABLE race_entry_days (rider_id uuid, game_day int, CONSTRAINT no_rider_double_booking_day UNIQUE (rider_id, game_day) DEFERRABLE);
    INSERT INTO teams VALUES ('${TEAM}'); INSERT INTO races VALUES ${RACE.map((id) => `('${id}')`).join(",")};`);
  await db.exec(migration);
  await db.exec(batchMigration);
  return db;
}

/** Den del af Supabase-klienten, ruterne bruger, oven på PGlite. `failMark(n)`: den n'te skrivning af mærket fejler; `failUndo`: det samme for oprydningen;
 *  `lostMark(n)`: mærket skrives, men svaret går tabt (522); `failRiders`: holdets ryttere kan ikke læses (eller `failRiders(n)`: den n'te læsning fejler); `failCheck`: mærket kan ikke læses.
 *  `beforeMark()`: kører lige før mærket skrives (fx assistentens insert); `failPurge`: sletningen af auto-rester fejler, "rejected" (databasens kode) eller "lost" (svaret tabt efter commit). */
function client(db, { failMark = () => false, failUndo = false, lostMark = () => false, failRiders = false, failCheck = false, beforeMark = async () => {}, afterRiderRead = async () => {}, failPurge = null } = {}) {
  let marks = 0;
  let riderReads = 0;
  const run = (sql, params) => db.query(sql, params).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error }));
  return {
    db,
    async rpc(name, { p_team_id, p_units }) {
      assert.equal(name, "apply_race_entry_unit_batch");
      assert.equal(p_team_id, TEAM);
      assert.deepEqual(p_units, []);
      const { data, error } = await run("SELECT apply_race_entry_unit_batch($1, $2) AS result", [p_team_id, JSON.stringify(p_units)]);
      return { data: data?.[0].result, error };
    },
    from(table) {
      if (table === "race_entries") {
        const params = [], where = [];
        const add = (sql) => (column, value) => { params.push(value); where.push(`${column} ${sql.replace("?", `$${params.length}`)}`); return q; };
        let deleting = false;
        const remove = () => {
          if (failPurge === "rejected") return Promise.resolve({ data: null, error: { message: "afvist", code: "57014" }, status: 400 });
          const done = run(`DELETE FROM race_entries WHERE ${where.join(" AND ")} RETURNING race_id`, params);
          return failPurge === "lost" ? done.then(() => ({ data: null, error: { message: "svaret gik tabt" }, status: 522 })) : done;
        };
        const q = { select: (columns) => { q.columns = columns; return q; }, order: () => q, range: () => q, limit: () => q, eq: add("= ?"), in: add("= ANY(?)"),
          delete: () => { deleting = true; return q; },
          then: (ok, no) => (deleting ? remove() : read()).then(ok, no) };
        async function read() {
          const n = ++riderReads;
          if (typeof failRiders === "function" ? failRiders(n) : failRiders) return { data: null, error: { message: "kan ikke læses" } };
          const result = await run(`SELECT ${q.columns} FROM race_entries WHERE ${where.join(" AND ")}`, params);
          await afterRiderRead(n);
          return result;
        }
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
          const written = Promise.resolve(n === 1 ? beforeMark() : undefined).then(() => (failMark(n) ? Promise.resolve({ data: null, error: { message: "nede" } })
            : run(`INSERT INTO race_entry_clears (race_id, team_id, cleared_at) SELECT race_id, team_id, cleared_at FROM json_to_recordset($1) AS r(race_id uuid, team_id uuid, cleared_at timestamptz)
               ON CONFLICT (${onConflict}) DO ${ignoreDuplicates ? "NOTHING" : "UPDATE SET cleared_at = EXCLUDED.cleared_at"} RETURNING race_id`, [JSON.stringify(rows)])
              .then((answer) => (lostMark(n) ? { data: null, error: { message: "svaret gik tabt" }, status: 522 } : answer))));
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

/** Som replace_manager_race_selections efter #9504: hele gemmet eller intet, og mærket følger truppen. */
async function rpc(db, changes, now) {
  await db.transaction(async (tx) => {
    for (const c of changes) {
      await tx.query("DELETE FROM race_entries WHERE race_id = $1 AND team_id = $2", [c.race_id, TEAM]);
      if (c.rider_ids.length) {
        await tx.query("INSERT INTO race_entries (race_id, team_id) SELECT $1, $2 FROM generate_series(1, $3)", [c.race_id, TEAM, c.rider_ids.length]);
        await tx.query("DELETE FROM race_entry_clears WHERE race_id = $1 AND team_id = $2", [c.race_id, TEAM]);
      } else if (c.cleared === true) {
        await tx.query(`INSERT INTO race_entry_clears (race_id, team_id, cleared_at) VALUES ($1, $2, $3)
          ON CONFLICT (race_id, team_id) DO UPDATE SET cleared_at = EXCLUDED.cleared_at`, [c.race_id, TEAM, now.toISOString()]);
      }
    }
  });
}

const AsyncFunction = (async () => {}).constructor;
/** Rutens handler med stubbede naboer. `save(x)` styrer RPC'en: `x.write()` gemmer atomisk; kaster `save`
 *  før `write`, er gemmet afvist, og kaster den efter, er det gemt, men svaret tabt. */
async function call(marker, supabase, { params = {}, body, save = (x) => x.write(), errors = [] }) {
  const start = api.indexOf("{\n", api.indexOf("async (req, res) =>", api.indexOf(`router.put("${marker}"`)));
  const source = api.slice(start + 1, api.indexOf("\n});\n", start));
  const saved = [];
  const deps = {
    supabase, saved, isConfirmedClear, SELECTION_BULK_MAX: 60, DID_NOT_START_REASON: "x", START_LIST_DATE_SETTLED_ERROR: "y",
    isViewerBetaTester: async () => false, isRaceEngineV2Enabled: async () => true, isRaceLineupLockedNow: async () => false,
    prepareSelectionChange: async ({ body: b }) => ({ ok: true, riderIds: b.rider_ids, freeRoleIds: [], ctx: { riders: [] } }),
    loadTeamBindingContext: async () => ({ thisWindow: null, otherRaces: [] }), findRiderBindingConflicts: () => [],
    classifyBulkSelectionConflicts: () => [], loadLockedRaceIds: async () => new Set(), selectionRoleFor: () => "helper",
    saveSelection: async (x) => {
      const change = { race_id: x.race.id, rider_ids: x.riderIds, ...(x.cleared ? { cleared: true } : {}) };
      await save({ ...x, write: () => rpc(supabase.db, [change], x.now) });
      saved.push(x.riderIds);
    },
    saveSelectionBulk: async (x) => {
      await save({ ...x, write: () => rpc(supabase.db, x.changes, x.now) });
      saved.push(...x.changes.map((c) => c.rider_ids));
    },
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
const riderCount = async (supabase, raceId) => (await supabase.db.query("SELECT count(*)::int AS n FROM race_entries WHERE race_id = $1 AND team_id = $2", [raceId, TEAM])).rows[0].n;
/** Trup og mærke for løb 0. */
const squad = async (supabase) => ({ riders: await riderCount(supabase, RACE[0]), cleared: await isCleared(supabase, RACE[0]) });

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

test("PUT-ruterne skriver ikke selv mærket; flaget går med til RPC'en", async () => {
  for (const marker of [SINGLE, BULK]) {
    const start = api.indexOf(`router.put("${marker}"`);
    const body = api.slice(start, api.indexOf("\n});\n", start));
    assert.doesNotMatch(body, /race_entry_clears|saveWithClearMarks|dropClearMarks/, marker);
    assert.match(body, /isConfirmedClear\(/, marker);
  }
  // saveSelection bygger ændringen til replace_manager_race_selections med flaget (og uden, når det ikke gælder).
  const sent = [];
  const supabase = { rpc: async (name, args) => { sent.push({ name, changes: args.p_changes }); return { error: null }; } };
  const race = { id: RACE[0], status: "scheduled", stages_completed: 0 };
  const base = { supabase, race, teamId: TEAM, captainId: null, managerSave: true, now: new Date("2026-12-17T10:00:00Z") };
  await saveSelection({ ...base, riderIds: [], cleared: true });
  await saveSelection({ ...base, riderIds: [] });
  assert.deepEqual(sent, [
    { name: "replace_manager_race_selections", changes: [{ race_id: RACE[0], rider_ids: [], roles: [], cleared: true }] },
    { name: "replace_manager_race_selections", changes: [{ race_id: RACE[0], rider_ids: [], roles: [] }] },
  ]);
});

const CLEAR = { rider_ids: [], cleared: true };
const RIDERS = { rider_ids: ["r1"], captain_id: "r1" };
const single = (supabase, body, save, errors) => call(SINGLE, supabase, { params: { raceId: RACE[0] }, body, save, errors });
const bulk = (supabase, body, save, errors) => call(BULK, supabase, { body: { changes: [{ raceId: RACE[0], ...body }] }, save, errors });
const fails = async () => { throw new Error("gemmet fejlede"); };
const rejected = async () => { const e = new Error("afvist"); e.code = "selection_race_started"; throw e; };
const addRiders = (db, ...raceIds) => db.query("INSERT INTO race_entries (race_id, team_id) SELECT unnest($1::uuid[]), $2", [raceIds, TEAM]);
const removeRiders = (db, ...raceIds) => db.query("DELETE FROM race_entries WHERE team_id = $2 AND race_id = ANY($1)", [raceIds, TEAM]);
/** Holdet har en rytter i løb 0, som det har, før spilleren rydder. */
async function withRiders(t, options) {
  const supabase = client(await database(t), options);
  await addRiders(supabase.db, RACE[0]);
  return supabase;
}

for (const [name, put] of [["ét løb", single], ["mange løb", bulk]]) {
  test(`${name}: delvis lagring: et afvist gem på et tomt løb efterlader intet nyt mærke`, async (t) => {
    const supabase = client(await database(t));
    assert.equal((await put(supabase, CLEAR, rejected)).code, 409);
    assert.equal(await isCleared(supabase, RACE[0]), false);
  });

  test(`${name}: to faner: et forsinket gem med ryttere og en rydning bagefter ender tom og ryddet`, async (t) => {
    // failMark: den anden skrivning af mærket fejler; ruterne skriver det ikke længere selv.
    const supabase = client(await database(t), { failMark: (n) => n === 2 });
    let release, pB;
    const gate = new Promise((r) => { release = r; });
    // B gemmer ryttere, men svaret er forsinket; A tømmer truppen bagefter og melder succes.
    const aSave = async (x) => {
      pB = put(supabase, RIDERS, async (y) => { await y.write(); await gate; });
      await new Promise((r) => setTimeout(r, 10));
      await x.write();
    };
    const res = await put(supabase, CLEAR, aSave);
    release();
    await pB;
    assert.equal(res.code, 200);
    assert.deepEqual(await squad(supabase), { riders: 0, cleared: true });
  });

  test(`${name}: et afvist gem fjerner ingen ryttere og bevarer et mærke, der fandtes før`, async (t) => {
    const supabase = await withRiders(t);
    assert.equal((await put(supabase, CLEAR, rejected)).code, 409);
    assert.deepEqual(await squad(supabase), { riders: 1, cleared: false });
    await removeRiders(supabase.db, RACE[0]); // den sidste rytter er taget ud
    assert.equal((await put(supabase, { rider_ids: [] })).code, 200);
    assert.equal(await isCleared(supabase, RACE[0]), false, "assistenten skal kunne udtage holdet");
    assert.equal((await put(supabase, CLEAR)).code, 200);
    assert.equal((await put(supabase, RIDERS, fails)).code, 500);
    assert.deepEqual(await squad(supabase), { riders: 0, cleared: true });
  });

  test(`${name}: er truppen tømt, men svaret tabt, er løbet ryddet og mærket`, async (t) => {
    const supabase = await withRiders(t);
    const lost = async (x) => { await x.write(); await fails(); };
    assert.equal((await put(supabase, CLEAR, lost)).code, 500);
    assert.deepEqual(await squad(supabase), { riders: 0, cleared: true });
  });

  test(`${name}: to faner, ryttere gemt, før rydningen skriver: tom og ryddet`, async (t) => {
    const supabase = client(await database(t));
    const other = async (x) => { assert.equal((await put(supabase, RIDERS)).code, 200); await x.write(); };
    assert.equal((await put(supabase, CLEAR, other)).code, 200);
    assert.deepEqual(await squad(supabase), { riders: 0, cleared: true });
  });

  test(`${name}: to faner, en rydning midt i et gem med ryttere: sidste gem vinder, og trup og mærke passer sammen`, async (t) => {
    const supabase = client(await database(t));
    const other = async (x) => { assert.equal((await put(supabase, CLEAR)).code, 200); await x.write(); };
    assert.equal((await put(supabase, RIDERS, other)).code, 200);
    assert.deepEqual(await squad(supabase), { riders: 1, cleared: false });
  });
}

test("mange løb: et afvist gem ruller alle løb tilbage, og et mærke, der fandtes før, bliver stående", async (t) => {
  const supabase = client(await database(t));
  await single(supabase, CLEAR); // løb 0 er ryddet i forvejen
  await addRiders(supabase.db, RACE[1], RACE[2]);
  const changes = RACE.map((raceId) => ({ raceId, ...CLEAR }));
  assert.equal((await call(BULK, supabase, { body: { changes }, save: rejected })).code, 409);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, false, false]);
  assert.deepEqual(await Promise.all(RACE.map((id) => riderCount(supabase, id))), [0, 1, 1]);
});

// #9504 (kontrol 5): ukendt udfald fjerner intet mærke. Løb 2 har stadig ryttere set udefra, fordi
// sletningen endnu ikke er committet; den kan committe bagefter, så mærket skal blive stående.
test("Ryd dag/alt: går svaret tabt, bliver alle mærker stående, også på løb, der stadig ser ud til at have ryttere", async (t) => {
  const supabase = client(await database(t));
  await addRiders(supabase.db, ...RACE);
  const save = async () => { await removeRiders(supabase.db, RACE[0], RACE[1]); await fails(); };
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, true, true]);
});

// En bekræftet afvisning (serveren svarede): intet er slettet, så alle gemmets nye mærker fjernes.
const denied = async () => { const e = new Error("gemmet fejlede"); e.rejected = true; throw e; };

test("Ryd dag/alt: afvises gemmet, får løb, der var tomme i forvejen, ikke en ny markering", async (t) => {
  const supabase = client(await database(t));
  await addRiders(supabase.db, RACE[0]); // løb 1 og 2 er tomme uden markering
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: denied }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, false, false]);
});

test("Ryd dag/alt: afvises gemmet, bliver en markering, der fandtes før på et tomt løb, stående", async (t) => {
  const supabase = client(await database(t));
  await single(supabase, CLEAR); // løb 0 er ryddet i forvejen
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: denied }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, false, false]);
});

// #9504 (kontrol 2/3): en bekræftet afvisning kræver ingen genlæsning; alle gemmets nye mærker fjernes,
// også når rytterne ikke kan læses.
test("Ryd dag/alt: bekræftet afvisning: alle gemmets nye mærker fjernes, uden at rytterne genlæses", async (t) => {
  const supabase = client(await database(t), { failRiders: (n) => n > 1 }); // kun læsningen før gemmet lykkes
  await addRiders(supabase.db, ...RACE);
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: denied }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, false, false]);
});

// #9504 (kontrol 3/5): rytterne blev fjernet, og svaret gik tabt. Udfaldet er ukendt, så mærkerne bliver
// stående uden nogen genlæsning (den kunne se en sletning, der endnu ikke er committet).
test("Ryd dag/alt: ukendt udfald: alle mærker bliver stående, og rytterne genlæses ikke", async (t) => {
  const supabase = client(await database(t), { failRiders: (n) => n > 1 }); // kun læsningen før gemmet lykkes
  await addRiders(supabase.db, ...RACE);
  const errors = [];
  const lost = async () => { await removeRiders(supabase.db, ...RACE); await fails(); };
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: lost, onError: (e) => errors.push(e.message) }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, true, true]);
  assert.deepEqual(errors, [], "ingen genlæsning, så ingen genlæsningsfejl");
});

// Codex P1 på #9507: et løb, der var tomt FØR gemmet, kan sletningen ikke ændre. Ved ukendt udfald mister
// det derfor dette gems nye mærke; ellers sprang assistenten løbet over, selv om spilleren fik en fejl.
test("Ryd dag/alt: ukendt udfald: løb, der var tomme i forvejen, mister det nye mærke; de andre beholder det", async (t) => {
  let saving = false;
  const supabase = client(await database(t), { failRiders: () => saving });
  await addRiders(supabase.db, RACE[1]); // løb 0 og 2 er tomme før gemmet
  const lost = async () => { saving = true; await removeRiders(supabase.db, RACE[1]); await fails(); };
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: lost }), /gemmet fejlede/);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, true, false]);
});

// Codex P1 på #9506 (kontrol 9): en anden fane sætter ryttere ind i et løb, der var tomt ved læsningen. Gemmet
// sender kun løb med ryttere til sletningen, så de ryttere bliver; mister løbet sit nye mærke, er truppen intakt.
test("Ryd dag/alt: et løb, der var tomt ved læsningen, sendes ikke til sletningen", async (t) => {
  let sent = null;
  const supabase = client(await database(t), { failRiders: () => sent !== null });
  await addRiders(supabase.db, RACE[1]);
  const lost = async (ids) => { sent = ids; await addRiders(supabase.db, RACE[0]); await fails(); };
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: lost }), /gemmet fejlede/);
  assert.deepEqual(sent, [RACE[1]]);
  assert.equal(await riderCount(supabase, RACE[0]), 1, "den anden fanes rytter er ikke slettet");
});

// Codex P1 på #9506 (69c9972e): assistenten indsætter i et løb, der var tomt ved læsningen, før mærket
// står. Rydningen sletter de auto-rækker; ellers kørte assistentens trup, selv om Ryd svarede ok.
const addAuto = (db, raceId) => db.query("INSERT INTO race_entries (race_id, team_id, is_auto_filled) VALUES ($1, $2, true)", [raceId, TEAM]);
const emptyIds = (supabase) => async (ids) => { await removeRiders(supabase.db, ...ids); };

test("Ryd dag/alt: assistentens ryttere fra før mærket i et løb, der var tomt, slettes", async (t) => {
  const db = await database(t);
  const supabase = client(db, { beforeMark: () => addAuto(db, RACE[0]) });
  await addRiders(db, RACE[1]);
  await saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) });
  assert.deepEqual(await Promise.all(RACE.map((id) => riderCount(supabase, id))), [0, 0, 0]);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, true, true]);
});

test("Ryd dag/alt: en anden fanes manuelle ryttere i et løb, der var tomt, røres ikke; assistentens rester andre steder slettes", async (t) => {
  const db = await database(t);
  const supabase = client(db, { beforeMark: async () => { await addRiders(db, RACE[0]); await addAuto(db, RACE[0]); await addAuto(db, RACE[2]); } });
  await saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) });
  assert.equal(await riderCount(supabase, RACE[0]), 2, "løbet med en manuel udtagelse er urørt");
  assert.equal(await riderCount(supabase, RACE[2]), 0);
});

test("Ryd dag/alt: afvises sletningen af assistentens rester, kaster Ryd, og ingen nye mærker står", async (t) => {
  const db = await database(t);
  const supabase = client(db, { beforeMark: () => addAuto(db, RACE[0]), failPurge: "rejected" });
  let saves = 0;
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: async () => { saves += 1; } }), /purge/);
  assert.equal(saves, 0);
  assert.equal(await riderCount(supabase, RACE[0]), 1);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, false, false]);
});

test("Ryd dag/alt: ved tabt svar på sletning af rester beholder kun det berørte løb sit nye mærke (#9581)", async (t) => {
  const db = await database(t);
  const supabase = client(db, { beforeMark: () => addAuto(db, RACE[0]), failPurge: "lost" });
  await addRiders(db, RACE[1]);
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) }), /purge/);
  assert.deepEqual(await Promise.all(RACE.map((id) => riderCount(supabase, id))), [0, 1, 0]);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, false, false]);

  // Ved et nyt, vellykket Ryd skal spillerens valg gælde alle løbene.
  const retry = client(db);
  await saveWithClearMarks({ clock: FIXED_CLOCK, supabase: retry, teamId: TEAM, raceIds: RACE, save: emptyIds(retry) });
  assert.deepEqual(await Promise.all(RACE.map((id) => riderCount(supabase, id))), [0, 0, 0]);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, true, true]);
});

test("Ryd dag/alt: en igangværende assistentudtagelse, der bliver synlig efter mærket, slettes stadig (#9581)", async (t) => {
  const db = await database(t);
  const supabase = client(db, { afterRiderRead: async (n) => {
    if (n === 2) await addAuto(db, RACE[0]);
  } });
  await saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) });
  assert.equal(await riderCount(supabase, RACE[0]), 0);
  assert.equal(await isCleared(supabase, RACE[0]), true);
});

test("Ryd dag/alt: tabt svar efter en sen assistentudtagelse beskytter kun det ryddede løb (#9581)", async (t) => {
  const db = await database(t);
  const supabase = client(db, { failPurge: "lost", afterRiderRead: async (n) => {
    if (n === 2) await addAuto(db, RACE[0]);
  } });
  await addRiders(db, RACE[1]);
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) }), /purge/);
  assert.deepEqual(await Promise.all(RACE.map((id) => riderCount(supabase, id))), [0, 1, 0]);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [true, false, false]);
});

test("Ryd dag/alt: fejler holdlåsen, slettes ingen ryttere og ingen nye mærker står (#9581)", async (t) => {
  const db = await database(t);
  const supabase = client(db, { beforeMark: () => addAuto(db, RACE[0]) });
  supabase.rpc = async () => ({ error: { message: "låsefejl" } });
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) }), /låsefejl/);
  assert.deepEqual(await squad(supabase), { riders: 1, cleared: false });
  assert.equal(await isCleared(supabase, RACE[2]), false);
});

test("Ryd dag/alt: ved tabt svar beskyttes en anden fanes manuelle valg, også sammen med auto-ryttere (#9581)", async (t) => {
  const db = await database(t);
  const supabase = client(db, { failPurge: "lost", beforeMark: async () => {
    await addAuto(db, RACE[0]);
    await addRiders(db, RACE[0]);
    await addAuto(db, RACE[1]);
  } });
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: emptyIds(supabase) }), /purge/);
  assert.deepEqual(await Promise.all(RACE.map((id) => riderCount(supabase, id))), [2, 0, 0]);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, true, false]);
});

test("Ryd dag/alt: kan de manuelle ryttere ikke læses før sletningen af rester, kaster Ryd uden at slette", async (t) => {
  const db = await database(t);
  const supabase = client(db, { beforeMark: () => addAuto(db, RACE[0]), failRiders: (n) => n === 2 });
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: async () => {} }));
  assert.equal(await riderCount(supabase, RACE[0]), 1);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, false, false]);
});

test("Ryd dag/alt: kan holdets ryttere ikke læses før gemmet, skrives intet", async (t) => {
  const supabase = client(await database(t), { failRiders: true });
  let saves = 0;
  await assert.rejects(saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: RACE, save: async () => { saves += 1; } }));
  assert.equal(saves, 0);
  assert.deepEqual(await Promise.all(RACE.map((id) => isCleared(supabase, id))), [false, false, false]);
});

test("gennem den rigtige klient: et 522 på mærket prøves igen, højst 3 gange og aldrig som overskrivning; andre fejl prøves ikke igen", async () => {
  const run = async (failures, status = 522) => {
    const first = [], waits = [];
    let saves = 0;
    const baseFetch = async (_url, init) => {
      const prefer = new Headers(init?.headers).get("prefer") ?? "";
      if (init?.method !== "POST" || String(_url).includes("/rpc/")) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      if (saves === 0) first.push(prefer);
      return saves === 0 && first.length <= failures ? new Response('{"message":"nede"}', { status }) : new Response(null, { status: 201 });
    };
    const supabase = createClient("https://x.supabase.co", "service-key", { global: { fetch: createSupabaseFetchWithRetry(baseFetch) } });
    const result = await saveWithClearMarks({ clock: FIXED_CLOCK, supabase, teamId: TEAM, raceIds: [RACE[0]], save: async () => { saves += 1; }, sleep: async (ms) => { waits.push(ms); } })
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
  // #9504 (kontrol 4): kun databasens egen fejlkode bekræfter afvisningen; gateway-fejl og tabte svar er ukendt udfald.
  assert.match(body, /\.rejected = isConfirmedDbRejection\(delErr, delStatus\)/);
  // #9506 kontrol 9: sletningen gælder kun de løb, saveWithClearMarks sender (dem med ryttere før gemmet).
  assert.match(body, /\.in\("race_id", idsToEmpty\)/);
});

test("kun databasens egen fejlkode tæller som bekræftet afvisning, aldrig et gateway-svar (#9504, kontrol 4)", () => {
  // Gateway og tabte svar: databasen kan have slettet, før svaret gik tabt.
  for (const status of [502, 503, 504, 0, 520, 522]) {
    assert.equal(isConfirmedDbRejection({ message: "Bad Gateway", code: "" }, status), false, `status ${status}`);
    assert.equal(isConfirmedDbRejection({ message: "x", code: "57014" }, status), false, `status ${status} med kode`);
  }
  // Databasen svarede selv med en SQLSTATE: sætningen er rullet tilbage.
  assert.equal(isConfirmedDbRejection({ message: "denied", code: "42501" }, 403), true);
  assert.equal(isConfirmedDbRejection({ message: "raise", code: "P0001" }, 400), true);
  assert.equal(isConfirmedDbRejection({ message: "timeout", code: "57014" }, 500), true);
  // Ingen kode, PostgRESTs egne koder og en tabt forbindelse (klasse 08) bekræfter intet.
  assert.equal(isConfirmedDbRejection({ message: "fetch failed" }, 500), false);
  assert.equal(isConfirmedDbRejection({ message: "x", code: "PGRST000" }, 400), false);
  assert.equal(isConfirmedDbRejection({ message: "x", code: "08006" }, 500), false);
  assert.equal(isConfirmedDbRejection(null, 400), false);
});
