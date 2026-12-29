// #8737 trin 1: positionssporet bevist mod en ÆGTE PostgreSQL (PGlite), jf. AGENTS regel 43.
//
// ÆGTE her:
//   * den rigtige simulateStageByIndex med motor v4 (loadRaceEngineV4, broen og positionssporet),
//     den rigtige persistStageTimelines og den rigtige applyStageResultAtomic
//   * apply_stage_result, ordret fra database/2026-10-05-6185-race-results-breakaway-dropped.sql
//   * tidslinje-tabellen fra database/2026-08-17-2410-race-stage-timelines.sql og PR'ens egen
//     migration database/2026-12-20-8737-rider-track.sql (kolonne + app_config-række)
//   * tabellerne races, race_results, race_stage_timelines og app_config. Testene dømmer på de
//     GEMTE rækker: resultater, tidslinje og spor, læst tilbage fra databasen.
// IKKE ægte:
//   * motorens INPUT-tabeller (etapeprofiler, startliste, ryttere, evner, hold, sæson) er faste
//     rækker i hukommelsen, og sideeffekterne efter resultatskrivningen er tomme funktioner,
//     som i #9357-testen, som harnessen er taget fra.
//   * PostgREST er erstattet af en tynd oversætter til SQL, som fejler højt på ukendte former.
//     Rettigheder (RLS) prøves ikke: PGlite kører som ejer.
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { sanitizeForPglite } from "./testdb/sanitizeForPglite.js";
import { simulateStageByIndex } from "./raceRunner.js";
import { applyStageResultAtomic } from "./stageResultRpc.js";
import { ABILITY_KEYS } from "./raceSimulator.js";
import { DEMAND_VECTORS } from "./raceStageProfileGenerator.js";
import { RIDER_TRACK_8737_FLAG_KEY as FLAG } from "./riderTrack8737Flag.js";
import { riderTrackSamples } from "./riderTrack8737.ts";

const BASE_DDL = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE app_config (
  key TEXT PRIMARY KEY, value JSONB NOT NULL, description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by UUID
);
CREATE TABLE races (
  id UUID PRIMARY KEY, season_id UUID NOT NULL, name TEXT, race_type TEXT, stages INTEGER,
  status TEXT NOT NULL DEFAULT 'scheduled', race_class TEXT, squad TEXT NOT NULL DEFAULT 'senior',
  stages_completed INTEGER NOT NULL DEFAULT 0, league_division_id INTEGER,
  finalize_state JSONB, finalize_updated_at TIMESTAMPTZ, engine_rules_revision TEXT, prize_paid_at TIMESTAMPTZ
);
CREATE TABLE race_results (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, race_id UUID NOT NULL REFERENCES races(id),
  stage_number INTEGER NOT NULL DEFAULT 1, result_type TEXT NOT NULL, rank INTEGER,
  rider_id UUID, rider_name TEXT, team_id UUID, team_name TEXT, finish_time TEXT,
  points_earned INTEGER NOT NULL DEFAULT 0, prize_money BIGINT NOT NULL DEFAULT 0,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  in_breakaway BOOLEAN NOT NULL DEFAULT false, breakaway_caught BOOLEAN NOT NULL DEFAULT false,
  sprint_points INTEGER, kom_points INTEGER, bonus_seconds INTEGER
);
`;
const sqlFile = (name) => sanitizeForPglite(readFileSync(new URL(`../../database/${name}`, import.meta.url), "utf8"));
// Brug hele #9615-migrationen: sanitizeForPglite fjerner ellers GRANT og REVOKE.
const atomicMigration = readFileSync(new URL("../../database/2026-12-21-9615-stage-atomic-resume.sql", import.meta.url), "utf8");
const STAGE_RESULT_RPC = "2026-10-05-6185-race-results-breakaway-dropped.sql";
const TIMELINES = "2026-08-17-2410-race-stage-timelines.sql";
const MIGRATION_8737 = "2026-12-20-8737-rider-track.sql";
const RULE_MIGRATIONS = ["2026-12-26-9895-captain-bunch-sprint.sql", "2026-12-26-5574-if-captain-dropped.sql"]; // #9895 og #5574
const REAL_TABLES = new Set(["races", "race_results", "app_config", "race_stage_timelines"]);

const u = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const SEASON = u(1);
const RACE = u(10);
const TEAMS = Array.from({ length: 8 }, (_, i) => u(100 + i));
// Hard rule 16: aldrig maskinens ur.
const NOW = new Date("2027-01-10T10:10:00Z");

const abil = (seed) => Object.fromEntries(ABILITY_KEYS.map((k, i) => [k, 40 + ((seed * 13 + i * 7) % 50)]));
const ENTRANTS = TEAMS.flatMap((team_id, t) => [0, 1, 2, 3, 4, 5].map((s) => ({ rider_id: u(1000 + t * 10 + s), team_id, abilities: abil(t * 6 + s) })));
const STAGES = [
  { stage_number: 1, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat, distance_km: 176 },
  { stage_number: 2, profile_type: "itt", demand_vector: DEMAND_VECTORS.itt, distance_km: 28 },
  { stage_number: 3, profile_type: "mountain", demand_vector: DEMAND_VECTORS.mountain, distance_km: 162 },
];

/** Roller, ordrer og en flad massespurt til #9895 og #5574; tom i de andre proever. */
const NO_TACTICS = { roles: {}, orders: [], finales: {} };
let tactics = NO_TACTICS;

function fixtures() {
  return {
    race_stage_profiles: STAGES.map((s) => ({ race_id: RACE, ...s, ...(tactics.finales[s.stage_number] ? { finale_type: tactics.finales[s.stage_number] } : {}) })),
    race_team_orders: tactics.orders,
    race_entries: ENTRANTS.map((e) => ({ race_id: RACE, rider_id: e.rider_id, team_id: e.team_id, ...(tactics.roles[e.rider_id] ? { race_role: tactics.roles[e.rider_id] } : {}) })),
    riders: ENTRANTS.map((e, i) => ({ id: e.rider_id, team_id: e.team_id, firstname: `R${i}`, lastname: "Test", is_u25: false, is_academy: false, is_retired: false, squad: "senior" })),
    rider_derived_abilities: ENTRANTS.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
    teams: TEAMS.map((id, i) => ({ id, name: `Hold ${i + 1}`, is_ai: false })),
    seasons: [{ id: SEASON, number: 6, status: "active", race_days_completed: 9, race_days_total: 60 }],
  };
}

let db;
before(async () => {
  db = new PGlite();
  await db.exec(BASE_DDL);
  await db.exec(sqlFile(STAGE_RESULT_RPC));
  await db.exec(sqlFile(TIMELINES));
  await db.exec(atomicMigration);
});
after(async () => { if (db) await db.close(); });

/** Frisk løb. `migrated: false` fjerner PR'ens kolonne (tilstanden før migrationen). */
async function seed({ migrated = true, flag = null } = {}) {
  await db.exec(`
    TRUNCATE race_stage_timelines, race_results, races, app_config CASCADE;
    ALTER TABLE race_stage_timelines DROP COLUMN IF EXISTS rider_track;`);
  if (migrated) await db.exec(sqlFile(MIGRATION_8737));
  await db.query("INSERT INTO races (id, season_id, name, race_type, stages, race_class) VALUES ($1, $2, 'Opdigtet Rundt', 'stage_race', 3, 'ProSeries')", [RACE, SEASON]);
  if (flag !== null) await setFlag(flag);
}
beforeEach(async () => { tactics = NO_TACTICS; await seed(); });

const setFlag = (value) => db.query(
  `INSERT INTO app_config (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [FLAG, JSON.stringify(value)],
);

const plain = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
const pgError = (e) => ({ message: e.message, code: e.code ?? null, details: e.detail ?? null });
const ident = (name) => { assert.match(name, /^[a-z_][a-z_0-9]*$/u, `ukendt kolonnenavn: ${name}`); return `"${name}"`; };

// PostgREST → SQL for de tre ægte tabeller. Kun de former etapestien bruger.
function realTable(table) {
  const where = [];
  const params = [];
  const order = [];
  let op = "select";
  let columns = "*";
  let payload = null;
  let returning = false;
  let limit = null;
  let offset = 0;
  let one = false;
  const P = (value) => { params.push(value); return `$${params.length}`; };
  const cmp = (key, sqlOp, value) => { where.push(`t.${ident(key)} ${sqlOp} ${P(value)}`); return api; };
  const projection = () => columns.split(",").map((c) => c.trim()).filter(Boolean)
    .map((c) => (c === "*" ? "t.*" : `t.${ident(c)}`)).join(", ");
  const whereSql = () => (where.length ? ` WHERE ${where.join(" AND ")}` : "");
  async function run() {
    try {
      if (op === "select") {
        const sql = `SELECT ${projection()} FROM ${ident(table)} t${whereSql()}`
          + (order.length ? ` ORDER BY ${order.join(", ")}` : "")
          + (limit != null ? ` LIMIT ${Number(limit)} OFFSET ${Number(offset)}` : "");
        const data = (await db.query(sql, params)).rows.map(plain);
        return { data: one ? (data[0] ?? null) : data, error: null };
      }
      if (op === "insert") {
        const rows = Array.isArray(payload) ? payload : [payload];
        const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const values = rows.map((r) => `(${cols.map((c) => { const v = r[c] ?? null; return P(v !== null && typeof v === "object" ? JSON.stringify(v) : v); }).join(", ")})`);
        await db.query(`INSERT INTO ${ident(table)} (${cols.map(ident).join(", ")}) VALUES ${values.join(", ")}`, params);
        return { data: null, error: null };
      }
      if (op === "delete") {
        await db.query(`DELETE FROM ${ident(table)} t${whereSql()}`, params);
        return { data: null, error: null };
      }
      assert.equal(op, "update", `${table}: kun select, insert, delete og update er oversat`);
      const sets = Object.entries(payload).map(([k, v]) => `${ident(k)} = ${P(v !== null && typeof v === "object" ? JSON.stringify(v) : v)}`);
      const sql = `UPDATE ${ident(table)} t SET ${sets.join(", ")}${whereSql()}${returning ? ` RETURNING ${projection()}` : ""}`;
      const res = await db.query(sql, params);
      const data = returning ? res.rows.map(plain) : null;
      return { data: returning && one ? (data[0] ?? null) : data, error: null };
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e;
      return { data: null, error: pgError(e) };
    }
  }
  const api = {
    select(value = "*") { columns = value; if (op !== "select") returning = true; return api; },
    eq: (k, v) => cmp(k, "=", v),
    neq: (k, v) => cmp(k, "<>", v),
    lt: (k, v) => cmp(k, "<", v),
    lte: (k, v) => cmp(k, "<=", v),
    gt: (k, v) => cmp(k, ">", v),
    gte: (k, v) => cmp(k, ">=", v),
    in(key, values) { where.push(`t.${ident(key)} = ANY(${P(values)})`); return api; },
    is(key, value) { assert.equal(value, null); where.push(`t.${ident(key)} IS NULL`); return api; },
    not(key, notOp, value) {
      if (notOp === "is") { assert.equal(value, null); where.push(`t.${ident(key)} IS NOT NULL`); return api; }
      assert.equal(notOp, "in", `not.${notOp} er ikke oversat`);
      const list = String(value).replace(/^\(|\)$/gu, "").split(",").map((v) => v.trim()).filter(Boolean);
      where.push(`NOT (t.${ident(key)}::text = ANY(${P(list)}))`);
      return api;
    },
    order(key, { ascending = true } = {}) { order.push(`t.${ident(key)} ${ascending ? "ASC" : "DESC"}`); return api; },
    limit(n) { limit = n; return api; },
    range(first, last) { offset = first; limit = last - first + 1; return api; },
    maybeSingle() { one = true; return api; },
    single() { one = true; return api; },
    update(values) { op = "update"; payload = values; return api; },
    insert(values) { op = "insert"; payload = values; return api; },
    upsert() { op = "upsert"; return api; },
    delete() { op = "delete"; return api; },
    then(resolve, reject) { return run().then(resolve, reject); },
  };
  return api;
}

// Input-tabellerne: faste rækker. Ukendt tabel = tom (som en tom prod-tabel). Skrivninger er no-op.
function fixtureTable(rowsIn) {
  const filters = [];
  let one = false;
  let write = false;
  const api = {
    select: () => api,
    eq(c, v) { filters.push((r) => r[c] === v); return api; },
    neq(c, v) { filters.push((r) => r[c] !== v); return api; },
    in(c, v) { filters.push((r) => v.includes(r[c])); return api; },
    gte(c, v) { filters.push((r) => r[c] != null && r[c] >= v); return api; },
    gt(c, v) { filters.push((r) => r[c] != null && r[c] > v); return api; },
    lte(c, v) { filters.push((r) => r[c] != null && r[c] <= v); return api; },
    lt(c, v) { filters.push((r) => r[c] != null && r[c] < v); return api; },
    is(c, v) { filters.push((r) => (r[c] ?? null) === v); return api; },
    not(c, _op, v) { filters.push((r) => (r[c] ?? null) !== v); return api; },
    or: () => api, order: () => api, range: () => api, limit: () => api,
    maybeSingle() { one = true; return api; },
    single() { one = true; return api; },
    insert() { write = true; return api; },
    upsert() { write = true; return api; },
    update() { write = true; return api; },
    delete() { write = true; return api; },
    then(resolve) {
      if (write) return resolve({ data: one ? null : [], error: null });
      const rows = filters.reduce((acc, f) => acc.filter(f), rowsIn);
      return resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
    },
  };
  return api;
}

/** PostgREST-klienten: de ægte tabeller i PGlite, resten faste rækker. */
function makeClient({ failRunsWrite = false } = {}) {
  const state = fixtures();
  return {
    // `failRunsWrite`: berigelsens første skrivning (race_simulation_runs) fejler, som et udfald
    // midt i efterforløbet. Resultatet er da gemt og markeret; tidslinje og spor er ikke skrevet.
    from: (table) => (failRunsWrite && table === "race_simulation_runs"
      ? Object.assign(fixtureTable(state[table] || []), { delete: () => ({ eq: () => ({ in: async () => ({ error: { message: "nedbrud i berigelsen" } }) }) }) })
      : REAL_TABLES.has(table) ? realTable(table) : fixtureTable(state[table] || [])),
    async rpc(name, args = {}) {
      if (name === "apply_race_results_batch") {
        try {
          const { rows } = await db.query(
            "SELECT apply_race_results_batch($1::uuid, $2::integer[], $3::jsonb) AS res",
            [args.p_race_id, args.p_stage_numbers, JSON.stringify(args.p_result_rows)],
          );
          return { data: rows[0].res, error: null };
        } catch (e) {
          return { data: null, error: pgError(e) };
        }
      }
      if (!["apply_stage_result", "apply_stage_result_with_finalize_9615"].includes(name)) return { data: null, error: null };
      try {
        const { rows } = await db.query(
          `SELECT ${ident(name)}($1::uuid, $2::integer, $3::integer, $4::integer, $5::jsonb) AS res`,
          [args.p_race_id, args.p_stage_index, args.p_stage_number, args.p_total_stages, JSON.stringify(args.p_result_rows)],
        );
        return { data: rows[0].res, error: null };
      } catch (e) {
        return { data: null, error: pgError(e) };
      }
    },
  };
}

/**
 * Én etape gennem den rigtige motor v4. `failRunsWrite` lader berigelsen fejle: efter at resultatet er gemt og
 * markeret, men før tidslinje og spor skrives.
 */
async function runStage(stageIndex, { failRunsWrite = false, crashAfterCommit = false } = {}) {
  const { rows: [race] } = await db.query("SELECT id, season_id, name, race_type, race_class, stages, squad, stages_completed, status FROM races WHERE id = $1", [RACE]);
  return simulateStageByIndex({
    supabase: makeClient({ failRunsWrite }),
    race,
    stageIndex,
    now: NOW,
    applyStageResult: async (client, args) => {
      const result = await applyStageResultAtomic(client, args);
      if (crashAfterCommit && result.lockWon) throw new Error("afbrudt efter commit");
      return result;
    },
    ensureSeasonStandings: async () => {},
    updateStandings: async () => {},
    refreshYouthStandings: async () => {},
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async () => ({}),
    applyFatigue: async () => ({ updated: 0 }),
    checkV3Enabled: async () => true,
    checkV4Enabled: async () => true,
    checkTimelineEnabled: async () => true,
    // Som prod (app_config race_finalize_resumable_enabled = "on", 20/12): et afbrudt efterforløb
    // genoptages fra races.finalize_state, og berigelsen (inkl. tidslinje og spor) køres igen.
    checkFinalizeResumable: async () => true,
  });
}

const savedResults = async () => (await db.query(
  `SELECT stage_number, result_type, rank, rider_id, team_id, finish_time, sprint_points, kom_points, bonus_seconds, in_breakaway, breakaway_caught
     FROM race_results WHERE race_id = $1 ORDER BY stage_number, result_type, rank, rider_id, team_id`, [RACE],
)).rows;
const hasTrackColumn = async () => (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'race_stage_timelines' AND column_name = 'rider_track'")).rows.length === 1;
const savedTimelines = async () => (await db.query(
  `SELECT stage_number, timeline_version, events${(await hasTrackColumn()) ? ", rider_track, pg_column_size(rider_track) AS track_bytes" : ""}
     FROM race_stage_timelines WHERE race_id = $1 ORDER BY stage_number`, [RACE],
)).rows;
const runAll = async () => { for (const i of [0, 1, 2]) await runStage(i); };

/** Kontakten slukket: grundlinjen alt andet måles mod. */
async function baseline() {
  await seed();
  await runAll();
  const out = { results: await savedResults(), timelines: await savedTimelines() };
  await seed();
  return out;
}

test("#8737 PGlite: migrationen kan køres to gange, kolonnen er nullable, og kontakten fødes slukket uden at røre en ejer-sat værdi", async () => {
  await db.exec(sqlFile(MIGRATION_8737));
  let { rows } = await db.query("SELECT value FROM app_config WHERE key = $1", [FLAG]);
  assert.deepEqual(rows, [{ value: "off" }]);
  await setFlag("on");
  await db.exec(sqlFile(MIGRATION_8737));
  ({ rows } = await db.query("SELECT value FROM app_config WHERE key = $1", [FLAG]));
  assert.deepEqual(rows, [{ value: "on" }], "anden kørsel må ikke nulstille kontakten");
  const { rows: cols } = await db.query("SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'race_stage_timelines' AND column_name = 'rider_track'");
  assert.deepEqual(cols, [{ data_type: "jsonb", is_nullable: "YES", column_default: null }]);
});

test("#8737 PGlite: kontakten slukket: tidslinjerne gemmes, intet spor", async () => {
  await runAll();
  const timelines = await savedTimelines();
  assert.deepEqual(timelines.map((t) => t.stage_number), [1, 2, 3]);
  for (const t of timelines) assert.equal(t.rider_track, null, `etape ${t.stage_number}: intet spor ved slukket kontakt`);
});

test("#8737 PGlite: kontakten tændt: resultater og tidslinje er bit-identiske, og sporet gemmes for vejetaperne", async () => {
  const base = await baseline();
  await setFlag("on");
  await runAll();
  assert.deepEqual(await savedResults(), base.results, "resultaterne må ikke ændre sig");
  const timelines = await savedTimelines();
  assert.deepEqual(timelines.map(({ stage_number, timeline_version, events }) => ({ stage_number, timeline_version, events })), base.timelines.map(({ stage_number, timeline_version, events }) => ({ stage_number, timeline_version, events })), "tidslinjen må ikke ændre sig");
  const [flat, itt, mountain] = timelines;
  assert.equal(itt.rider_track, null, "enkeltstarten har intet spor i v1");
  for (const t of [flat, mountain]) {
    const track = t.rider_track;
    assert.equal(track.version, 1);
    assert.equal(track.riders.length, ENTRANTS.length);
    assert.equal(track.frames.at(-1).km, track.distance_km);
    // Sporet læst tilbage fra databasen kan udfoldes til hver 100 m de sidste 10 km.
    const samples = riderTrackSamples(track, { windowKm: 10, stepKm: 0.1 });
    assert.equal(samples.length, 101);
    assert.ok(samples.at(-1).riders.length > 0);
    // Motorens sluttid for hver gemt etaperytter = frontens tid + gruppens hul (se riderTrack8737.test.js).
    assert.ok(t.track_bytes > 0 && t.track_bytes < 20_000, `etape ${t.stage_number}: ${t.track_bytes} B på disken`);
  }
});

test("#8737 PGlite: genoptagelse: nedbrud efter at etape 3 er gemt, før tidslinjen; genoptagelsen giver én række og samme spor", async () => {
  await setFlag("on");
  await runAll();
  const uninterrupted = await savedTimelines();
  const results = await savedResults();
  await seed({ flag: "on" });
  await runStage(0);
  await runStage(1);
  await assert.rejects(() => runStage(2, { failRunsWrite: true }), /nedbrud i berigelsen/u);
  assert.deepEqual((await savedTimelines()).map((t) => t.stage_number), [1, 2], "etape 3 er gemt, men tidslinjen er endnu ikke skrevet");
  const { rows: [{ fs }] } = await db.query("SELECT finalize_state AS fs FROM races WHERE id = $1", [RACE]);
  assert.ok(fs?.done?.includes("write"), "markeringen siger: resultatet er skrevet");
  await runStage(2); // genoptagelsen: resultatet skrives ikke igen, efterforløbet køres færdigt
  const after = await savedTimelines();
  assert.deepEqual(after.map((t) => t.stage_number), [1, 2, 3], "præcis én tidslinje pr. etape efter genoptagelsen");
  for (const t of after) {
    const ref = uninterrupted.find((r) => r.stage_number === t.stage_number);
    assert.deepEqual(t.rider_track, ref.rider_track, `etape ${t.stage_number}: samme spor som uden nedbrud`);
    assert.deepEqual(t.events, ref.events, `etape ${t.stage_number}: samme tidslinje som uden nedbrud`);
  }
  assert.ok(after[2].rider_track, "etape 3 har sit spor efter genoptagelsen");
  assert.deepEqual(await savedResults(), results, "resultaterne er de samme som uden nedbrud");
});

test("#8737 PGlite: kolonnen mangler (før migrationen) og kontakten er tændt: tidslinjen gemmes stadig, uden spor", async () => {
  const base = await baseline();
  await seed({ migrated: false });
  await setFlag("on");
  await runAll();
  assert.equal(await hasTrackColumn(), false, "testen må ikke have oprettet kolonnen");
  const timelines = await savedTimelines();
  assert.deepEqual(timelines.map((t) => t.events), base.timelines.map((t) => t.events));
  assert.deepEqual(await savedResults(), base.results);
});

// #9615: kill lige efter COMMIT, før raceRunner kan udføre sin næste skrivning.
// En ny klient genlæser løbet. Både resultater og film sammenlignes med uafbrudt kørsel.

const atomicKey = "race_stage_atomic_resume_9615";
const checkpoint = async () => (await db.query(
  "SELECT stages_completed, finalize_state, finalize_updated_at FROM races WHERE id = $1", [RACE],
)).rows[0];
const resultIds = async () => (await db.query(
  "SELECT id, points_earned, prize_money FROM race_results WHERE race_id = $1 ORDER BY id", [RACE],
)).rows;

for (const index of [1, 2]) {
  for (const enabled of [false, true]) {
    test(`#9615 etape ${index + 1}, atomisk genstart ${enabled ? "til" : "fra"}: afbrudt efter resultat`, async () => {
      await setFlag("on");
      await runAll();
      const reference = await savedTimelines();
      const results = await savedResults();
      await seed({ flag: "on" });
      await db.query("INSERT INTO app_config (key, value) VALUES ($1, $2::jsonb)", [atomicKey, JSON.stringify(enabled ? "on" : "off")]);
      for (let i = 0; i < index; i++) await runStage(i);
      await assert.rejects(() => runStage(index, { crashAfterCommit: true }), /afbrudt efter commit/u);
      const state = await checkpoint();
      assert.equal(state.stages_completed, index + 1);
      const saved = await resultIds();
      assert.ok((await savedResults()).some((row) => row.stage_number === index + 1));
      assert.equal((await savedTimelines()).length, index);
      if (enabled) {
        assert.deepEqual(state.finalize_state?.done, ["write"]);
        assert.equal(state.finalize_state.stage_number, index + 1);
        assert.equal(state.finalize_state.stage_index, index);
        assert.equal(state.finalize_state.final, index === 2);
        assert.ok(state.finalize_updated_at);
      } else {
        assert.equal(state.finalize_state, null);
      }
      await runStage(index);
      assert.deepEqual(await resultIds(), saved, "ingen omskrivning af resultater eller præmiefelter");
      assert.equal((await checkpoint()).finalize_state, null);
      for (let i = index + 1; i < 3; i++) await runStage(i);
      assert.deepEqual(await savedResults(), results);
      // Den gamle vej reproducerer hullet. Med markøren skal ALLE etaper være identiske.
      assert.deepEqual(await savedTimelines(), enabled ? reference : reference.filter((r) => r.stage_number !== index + 1));
      if (enabled) {
        const ids = await resultIds();
        await assert.rejects(() => runStage(index), /re-simulation blocked/u);
        assert.deepEqual(await resultIds(), ids);
        assert.deepEqual(await savedTimelines(), reference);
      }
    });
  }
}

// Prober den samme RPC som afviklingen. Også ved en sen fejl SKAL tælleren og
// samtlige rækker rulles tilbage, så en ny afvikling kan vinde præcis én gang.
test("#9615: kun ejeren af skrivelåsen ændrer markøren, og et hold bevares", async () => {
  const write = () => applyStageResultAtomic(makeClient(), {
    raceId: RACE, stageIndex: 0, stageNumber: 1, totalStages: 3, atomicResume: true,
    resultRows: [{ stage_number: 1, rider_id: ENTRANTS[0].rider_id, team_id: TEAMS[0], result_type: "stage", rank: 1 }],
  });
  const held = { condition_recovery_hold: { stage_number: 1 } };
  await db.query("UPDATE races SET finalize_state = $1::jsonb WHERE id = $2", [JSON.stringify(held), RACE]);
  await assert.rejects(write, { message: /Stage checkpoint unavailable/u });
  assert.deepEqual(await checkpoint(), { stages_completed: 0, finalize_state: held, finalize_updated_at: null });
  assert.deepEqual(await savedResults(), []);
  await db.query("UPDATE races SET finalize_state = NULL WHERE id = $1", [RACE]);
  assert.deepEqual(await write(), { lockWon: true, rowsImported: 1 });
  const committed = await checkpoint();
  assert.deepEqual(committed.finalize_state.done, ["write"]);
  assert.deepEqual(await write(), { lockWon: false, rowsImported: 0 });
  assert.deepEqual(await checkpoint(), committed);
  assert.equal((await savedResults()).length, 1);
  await assert.rejects(() => applyStageResultAtomic(makeClient(), {
    raceId: RACE, stageIndex: 1, stageNumber: 2, totalStages: 3, atomicResume: true,
    resultRows: [{ stage_number: 2, rider_id: ENTRANTS[0].rider_id, team_id: TEAMS[0], result_type: "stage", rank: 1 }],
  }), { message: /Stage checkpoint unavailable/u });
  assert.deepEqual(await checkpoint(), committed);
  assert.equal((await savedResults()).length, 1);
});

test("#9615: slukket ved installation, geninstallation bevarer valg, kun service har adgang", async () => {
  await db.exec(atomicMigration);
  const read = async () => (await db.query("SELECT value FROM app_config WHERE key = $1", [atomicKey])).rows[0].value;
  assert.equal(await read(), "off");
  await db.query("UPDATE app_config SET value = $1::jsonb WHERE key = $2", [JSON.stringify("on"), atomicKey]);
  await db.exec(atomicMigration);
  assert.equal(await read(), "on");
  for (const role of ["anon", "authenticated", "service_role"]) {
    const { rows } = await db.query(
      "SELECT has_function_privilege($1::name, 'public.apply_stage_result_with_finalize_9615(uuid,integer,integer,integer,jsonb)', 'EXECUTE') AS allowed",
      [role],
    );
    assert.equal(rows[0].allowed, role === "service_role");
  }
});

// #9895 og #5574 gennem den rigtige afvikler: reglen stemples ved foerste etape, foelger loebet til maal, og
// et afbrudt og genoptaget loeb giver samme resultater og samme tidslinje som et uafbrudt.
const RULES = ["captain_bunch_sprint_9895", "helper_if_captain_dropped_5574"];
const setRules = async (value) => { for (const key of RULES) await db.query("UPDATE app_config SET value = $1::jsonb WHERE key = $2", [JSON.stringify(value), key]); };
const stamps = async () => (await db.query(`SELECT ${RULES.join(", ")} FROM races WHERE id = $1`, [RACE])).rows[0];
const ruleRun = async () => ({ results: await savedResults(), timelines: await savedTimelines() });

/** Hvert hold har en kaptajn, der skal spurte til sidst, og hjaelpere med ordren "hvis kaptajnen saettes af: eget loeb". */
async function seedRules(value, { atomic = false } = {}) {
  tactics = {
    finales: { 1: "flat_sprint" },
    roles: Object.fromEntries(ENTRANTS.map((e, i) => [e.rider_id, i % 6 === 0 ? "captain" : "helper"])),
    orders: TEAMS.flatMap((team_id, t) => STAGES.map(({ stage_number }) => ({
      race_id: RACE, team_id, stage_number, breakaway_stance: "neutral",
      riders: ENTRANTS.slice(t * 6, t * 6 + 6).map((e, i) => (i === 0
        ? { rider_id: e.rider_id, effort: "save", plan: [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }] }
        : { rider_id: e.rider_id, effort: "normal", if_captain_dropped: "own_race" })),
    }))),
  };
  await seed();
  await db.exec("ALTER TABLE races DROP COLUMN IF EXISTS captain_bunch_sprint_9895, DROP COLUMN IF EXISTS helper_if_captain_dropped_5574");
  for (const file of RULE_MIGRATIONS) await db.exec(sqlFile(file));
  await setRules(value);
  if (atomic) await db.query("INSERT INTO app_config (key, value) VALUES ($1, '\"on\"'::jsonb)", [atomicKey]);
}

test("#9895 og #5574 PGlite: slukket er loebet som foer migrationerne, og intet stemples; taendt aendrer det", async () => {
  await seedRules("off");
  await db.exec("ALTER TABLE races DROP COLUMN captain_bunch_sprint_9895, DROP COLUMN helper_if_captain_dropped_5574");
  await db.query("DELETE FROM app_config WHERE key = ANY($1)", [RULES]);
  await runAll();
  const before = await ruleRun();
  await seedRules("off");
  await runAll();
  assert.deepEqual(await ruleRun(), before);
  assert.deepEqual(await stamps(), { captain_bunch_sprint_9895: null, helper_if_captain_dropped_5574: null });
  for (const key of RULES) {
    await seedRules("off");
    await db.query("UPDATE app_config SET value = '\"on\"'::jsonb WHERE key = $1", [key]);
    await runAll();
    assert.notDeepEqual((await ruleRun()).results, before.results, `${key}: reglen skal kunne ses i loebet, ellers beviser proeven intet`);
  }
});

for (const index of [0, 1, 2]) {
  test(`#9895 og #5574 PGlite: afbrudt efter etape ${index + 1}, kontakten slukket imens, og genoptaget: samme loeb`, async () => {
    await seedRules("on", { atomic: true });
    await runAll();
    const whole = await ruleRun();
    assert.deepEqual(await stamps(), { captain_bunch_sprint_9895: true, helper_if_captain_dropped_5574: true });
    await seedRules("on", { atomic: true });
    for (let i = 0; i < index; i++) await runStage(i);
    await assert.rejects(() => runStage(index, { crashAfterCommit: true }), /afbrudt efter commit/u);
    const ids = await resultIds();
    await setRules("off"); // et loeb i gang skifter aldrig regel
    await runStage(index);
    assert.deepEqual(await resultIds(), ids, "genoptagelsen skriver ikke resultatet igen");
    for (let i = index + 1; i < 3; i++) await runStage(i);
    assert.deepEqual(await ruleRun(), whole);
  });
}

test("#9895 og #5574 PGlite: berigelsen fejler, og genoptagelsen giver samme tidslinje", async () => {
  await seedRules("on");
  await runAll();
  const whole = await ruleRun();
  await seedRules("on");
  for (const i of [0, 1]) await runStage(i);
  await assert.rejects(() => runStage(2, { failRunsWrite: true }), /nedbrud i berigelsen/u);
  await setRules("off");
  await runStage(2);
  assert.deepEqual(await ruleRun(), whole);
});

test("#9895 og #5574 PGlite: taendt midt i et loeb aendrer intet; noedstoppet fjerner reglen fra naeste etape", async () => {
  await seedRules("off");
  await runAll();
  const off = await ruleRun();
  await seedRules("off");
  await runStage(0);
  await setRules("on");
  for (const i of [1, 2]) await runStage(i);
  assert.deepEqual(await ruleRun(), off);
  assert.deepEqual(await stamps(), { captain_bunch_sprint_9895: null, helper_if_captain_dropped_5574: null });
  await seedRules("on");
  await runAll();
  const on = await ruleRun();
  await seedRules("on");
  await runStage(0);
  await setRules("stop");
  for (const i of [1, 2]) await runStage(i);
  const stopped = await ruleRun();
  const stage = (run, n) => run.timelines.find((t) => t.stage_number === n).events;
  assert.deepEqual(stage(stopped, 1), stage(on, 1));
  assert.equal(JSON.stringify([stage(stopped, 2), stage(stopped, 3)]).includes("helper_own_race"), false);
});
