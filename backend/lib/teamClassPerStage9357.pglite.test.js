// #9357: holdklassementet pr. etape, bevist mod en ÆGTE PostgreSQL (PGlite), jf. AGENTS regel 43.
//
// ÆGTE her:
//   * den rigtige simulateStageByIndex (løbsmotoren, etape for etape) med den rigtige
//     resolveTeamClassPerStage9357 og den rigtige applyStageResultAtomic
//   * apply_stage_result, ordret fra database/2026-10-05-6185-race-results-breakaway-dropped.sql
//     (den nyeste definition): optimistisk lås på races.stages_completed + delete/insert af etapens rækker
//   * PR'ens egen migration database/2026-12-16-9357-team-class-per-stage.sql (kolonne + app_config-række)
//   * tabellerne races, race_results og app_config. Stemplet, kontakten, etapetælleren og alle
//     resultatrækker læses og skrives i databasen, og testene dømmer på de GEMTE rækker.
// IKKE ægte:
//   * motorens INPUT-tabeller (etapeprofiler, startliste, ryttere, evner, hold, sæson) er faste
//     rækker i hukommelsen. De rummer ingen værn, og intet af det testen dømmer på, gemmes i dem.
//   * races har kun de kolonner, etapestien selv læser og skriver, plus PR'ens kolonne. Andre
//     kontakters stempelkolonner findes ikke her; de læses derfor som "ikke stemplet" (slukket).
//   * sideeffekterne efter resultatskrivningen (stilling, træthed, bestyrelse, beskeder) er
//     injiceret som tomme funktioner, præcis som i motorens øvrige tests.
//   * PostgREST er erstattet af en tynd oversætter til SQL, som fejler højt på ukendte former.
//     Rettigheder (GRANT/REVOKE, RLS) prøves ikke: PGlite kører som ejer.
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { sanitizeForPglite } from "./testdb/sanitizeForPglite.js";
import { simulateRace, simulateStageByIndex } from "./raceRunner.js";
import { applyStageResultAtomic } from "./stageResultRpc.js";
import { ABILITY_KEYS } from "./raceSimulator.js";
import { DEMAND_VECTORS } from "./raceStageProfileGenerator.js";
import { teamGeneralClassification } from "./raceClassifications.js";
import { TEAM_CLASS_PER_STAGE_9357_FLAG_KEY as FLAG } from "./teamClassPerStage9357Flag.js";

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
const STAGE_RESULT_RPC = "2026-10-05-6185-race-results-breakaway-dropped.sql";
const MIGRATION_9357 = "2026-12-16-9357-team-class-per-stage.sql";
const REAL_TABLES = new Set(["races", "race_results", "app_config"]);

const u = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const SEASON = u(1);
const RACE = u(10);
const TEAMS = [u(100), u(200), u(300)];
// Hard rule 16: aldrig maskinens ur.
const NOW = new Date("2027-01-10T10:10:00Z");

const abil = (overrides = {}) => Object.assign(Object.fromEntries(ABILITY_KEYS.map((k) => [k, 50])), overrides);
const CLIMBER = { climbing: 95, endurance: 90, recovery: 85, punch: 70, time_trial: 20, tempo: 25, flat: 25 };
const TESTER = { time_trial: 96, tempo: 92, flat: 88, endurance: 80, climbing: 18, punch: 22, recovery: 30 };
const ALLROUND = { climbing: 74, time_trial: 74, tempo: 72, flat: 70, endurance: 76, recovery: 70, punch: 62 };
// Hold 1: seks jævne ryttere. Hold 2: tre bjergryttere + tre temporyttere (hver dag er tre af dem
// blandt de bedste, men ingen af dem er god samlet). Hold 3: svagere jævne ryttere.
const ENTRANTS = [
  ...[0, 1, 2, 3, 4, 5].map((i) => [u(1000 + i), TEAMS[0], abil(ALLROUND)]),
  ...[0, 1, 2].map((i) => [u(2000 + i), TEAMS[1], abil(CLIMBER)]),
  ...[3, 4, 5].map((i) => [u(2000 + i), TEAMS[1], abil(TESTER)]),
  ...[0, 1, 2, 3, 4, 5].map((i) => [u(3000 + i), TEAMS[2], abil({ ...ALLROUND, climbing: 60, time_trial: 60, endurance: 62 })]),
].map(([rider_id, team_id, abilities]) => ({ rider_id, team_id, abilities }));
const STAGES = [
  { stage_number: 1, profile_type: "high_mountain", demand_vector: DEMAND_VECTORS.high_mountain },
  { stage_number: 2, profile_type: "itt", demand_vector: DEMAND_VECTORS.itt },
  { stage_number: 3, profile_type: "mountain", demand_vector: DEMAND_VECTORS.mountain },
];
const RACE_ROW = { id: RACE, race_type: "stage_race", race_class: "ProSeries", season_id: SEASON, name: "Opdigtet Rundt", stages: 3, squad: "senior" };

function fixtures() {
  return {
    race_stage_profiles: STAGES.map((s) => ({ race_id: RACE, ...s })),
    race_entries: ENTRANTS.map((e) => ({ race_id: RACE, rider_id: e.rider_id, team_id: e.team_id })),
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
});
after(async () => { if (db) await db.close(); });

/** Frisk løb. `migrated: false` fjerner PR'ens kolonne og kontaktrække (tilstanden før migrationen). */
async function seed({ migrated = true, flag = null } = {}) {
  await db.exec(`
    TRUNCATE race_results, races, app_config CASCADE;
    ALTER TABLE races DROP COLUMN IF EXISTS ${FLAG};`);
  if (migrated) await db.exec(sqlFile(MIGRATION_9357));
  await db.query(
    "INSERT INTO races (id, season_id, name, race_type, stages, race_class) VALUES ($1, $2, $3, $4, $5, $6)",
    [RACE, SEASON, RACE_ROW.name, RACE_ROW.race_type, RACE_ROW.stages, RACE_ROW.race_class],
  );
  if (flag !== null) await setFlag(flag);
}
beforeEach(() => seed());

const setConfig = (key, value) => db.query(
  `INSERT INTO app_config (key, value) VALUES ($1, $2::jsonb)
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)],
);
const setFlag = (value) => setConfig(FLAG, value);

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
      assert.equal(op, "update", `${table}: kun select og update er oversat`);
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
    insert() { op = "insert"; return api; },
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

/** `crashBeforeWrite` kaster lige før apply_stage_result; intet er da skrevet for etapen. */
function makeClient({ crashBeforeWrite = false } = {}) {
  const state = fixtures();
  return {
    from: (table) => (REAL_TABLES.has(table) ? realTable(table) : fixtureTable(state[table] || [])),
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
      if (name !== "apply_stage_result") return { data: null, error: null };
      if (crashBeforeWrite) throw new Error("nedbrud foer skrivning");
      try {
        const { rows } = await db.query(
          "SELECT apply_stage_result($1::uuid, $2::integer, $3::integer, $4::integer, $5::jsonb) AS res",
          [args.p_race_id, args.p_stage_index, args.p_stage_number, args.p_total_stages, JSON.stringify(args.p_result_rows)],
        );
        return { data: rows[0].res, error: null };
      } catch (e) {
        return { data: null, error: pgError(e) };
      }
    },
  };
}

/** Én etape gennem den rigtige motor. `crashAfterWrite` kaster lige efter at apply_stage_result har gemt etapen. */
async function runStage(stageIndex, { crashBeforeWrite = false, crashAfterWrite = false } = {}) {
  const { rows: [race] } = await db.query("SELECT id, season_id, name, race_type, race_class, stages, squad, stages_completed, status FROM races WHERE id = $1", [RACE]);
  return simulateStageByIndex({
    supabase: makeClient({ crashBeforeWrite }),
    race,
    stageIndex,
    now: NOW,
    applyStageResult: async (client, args) => {
      const written = await applyStageResultAtomic(client, args);
      if (crashAfterWrite) throw new Error("nedbrud efter skrivning");
      return written;
    },
    ensureSeasonStandings: async () => {},
    updateStandings: async () => {},
    refreshYouthStandings: async () => {},
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async () => ({}),
    applyFatigue: async () => ({ updated: 0 }),
    checkV3Enabled: async () => true,
    checkV4Enabled: async () => false,
  });
}

/** Hele løbet på én gang gennem den rigtige motor og den rigtige apply_race_results_batch. */
async function runWholeRace() {
  const { rows: [race] } = await db.query("SELECT id, season_id, name, race_type, race_class, stages, squad, stages_completed, status FROM races WHERE id = $1", [RACE]);
  return simulateRace({
    supabase: makeClient(),
    race,
    now: NOW,
    ensureSeasonStandings: async () => {},
    updateStandings: async () => {},
    refreshYouthStandings: async () => {},
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async () => ({}),
    applyFatigue: async () => ({ updated: 0 }),
    loadStageGameDays: async () => new Map(),
    applyGrandTourRestDayFatigue: async () => ({ updated: 0 }),
    checkV3Enabled: async () => true,
    checkV4Enabled: async () => false,
  });
}

const stamp = async () => (await db.query(`SELECT ${FLAG} AS s, stages_completed AS n FROM races WHERE id = $1`, [RACE])).rows[0];
const savedRows = async (where = "") => (await db.query(
  `SELECT stage_number, result_type, rank, rider_id, team_id, finish_time, sprint_points, kom_points, bonus_seconds
     FROM race_results WHERE race_id = $1 ${where} ORDER BY stage_number, result_type, rank, rider_id, team_id`, [RACE],
)).rows;
/** Holdklassementets gemte rækkefølge efter en etape (team_day undervejs, team på sidste etape). */
const savedTeamOrder = async (stageNumber) => (await db.query(
  `SELECT team_id FROM race_results WHERE race_id = $1 AND stage_number = $2 AND result_type IN ('team', 'team_day') ORDER BY rank`,
  [RACE, stageNumber],
)).rows.map((r) => r.team_id);
/** Den nye regel, regnet uafhængigt af motoren på de GEMTE etaperækker til og med etapen. */
async function expectedNewOrder(stageNumber) {
  const stageRows = (await savedRows("AND result_type = 'stage'")).filter((r) => r.stage_number <= stageNumber);
  const gcType = stageNumber === STAGES.length ? "gc" : "leader";
  const gc = (await savedRows(`AND result_type = '${gcType}'`)).filter((r) => r.stage_number === stageNumber);
  return teamGeneralClassification({ stageRows, gc }).map((t) => t.team_id);
}
const withoutTeamRows = (rows) => rows.filter((r) => r.result_type !== "team" && r.result_type !== "team_day");

/** Hele løbet med slukket kontakt: den hidtidige regels gemte rækker, som alt andet måles mod. */
async function oldRuleBaseline() {
  await seed();
  for (const i of [0, 1, 2]) await runStage(i);
  const rows = await savedRows();
  const orders = [await savedTeamOrder(1), await savedTeamOrder(2), await savedTeamOrder(3)];
  await seed();
  return { rows, orders };
}

test("#9357 PGlite: migrationen kan køres to gange og føder kontakten slukket uden at røre en ejer-sat værdi", async () => {
  await db.exec(sqlFile(MIGRATION_9357));
  let { rows } = await db.query("SELECT value FROM app_config WHERE key = $1", [FLAG]);
  assert.deepEqual(rows, [{ value: "off" }]);
  await setFlag("on");
  await db.exec(sqlFile(MIGRATION_9357));
  ({ rows } = await db.query("SELECT value FROM app_config WHERE key = $1", [FLAG]));
  assert.deepEqual(rows, [{ value: "on" }], "anden kørsel må ikke nulstille kontakten");
  const { rows: cols } = await db.query(
    "SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'races' AND column_name = $1", [FLAG],
  );
  assert.deepEqual(cols, [{ data_type: "boolean", is_nullable: "YES", column_default: null }]);
  assert.deepEqual(await stamp(), { s: null, n: 0 }, "eksisterende løb står ustemplet");
});

test("#9357 PGlite: feltet skiller reglerne ad (ellers beviser resten intet)", async () => {
  const base = await oldRuleBaseline();
  await setFlag("on");
  for (const i of [0, 1, 2]) await runStage(i);
  assert.notDeepEqual(await savedTeamOrder(3), base.orders[2], "slutstillingen skal være forskellig under de to regler");
  assert.notDeepEqual(await savedTeamOrder(2), base.orders[1], "stillingen efter etape 2 skal være forskellig under de to regler");
});

test("#9357 PGlite: kontakt slukket: intet stempel, og løbet gemmes efter den hidtidige regel", async () => {
  const base = await oldRuleBaseline();
  for (const i of [0, 1, 2]) {
    await runStage(i);
    assert.equal((await stamp()).s, null, `etape ${i + 1}: intet stempel ved slukket kontakt`);
  }
  assert.deepEqual(await savedRows(), base.rows);
  assert.deepEqual((await stamp()).n, 3);
});

test("#9357 PGlite: kolonnen mangler (før migrationen): løbet køres efter den hidtidige regel, også med en tændt kontaktrække", async () => {
  const base = await oldRuleBaseline();
  await seed({ migrated: false, flag: "on" });
  for (const i of [0, 1, 2]) await runStage(i);
  assert.deepEqual(await savedRows(), base.rows);
  const { rows } = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'races' AND column_name = $1", [FLAG]);
  assert.equal(rows.length, 0, "testen må ikke have oprettet kolonnen");
});

test("#9357 PGlite: tændt fra start og slukket undervejs: løbet er stemplet og køres færdigt efter den nye regel", async () => {
  const base = await oldRuleBaseline();
  await setFlag("on");
  await runStage(0);
  assert.deepEqual(await stamp(), { s: true, n: 1 });
  await setFlag("off");
  await runStage(1);
  await runStage(2);
  assert.deepEqual(await stamp(), { s: true, n: 3 }, "stemplet overlever at kontakten slukkes");
  for (const n of [1, 2, 3]) assert.deepEqual(await savedTeamOrder(n), await expectedNewOrder(n), `etape ${n}: ny regel`);
  assert.notDeepEqual(await savedTeamOrder(3), base.orders[2]);
  assert.deepEqual(withoutTeamRows(await savedRows()), withoutTeamRows(base.rows), "kun holdklassementets rækker må afvige fra den hidtidige regel");
});

test("#9357 PGlite: tændt først efter etape 1: et løb i gang stemples aldrig og beholder den hidtidige regel", async () => {
  const base = await oldRuleBaseline();
  await runStage(0);
  await setFlag("on");
  await runStage(1);
  await runStage(2);
  assert.deepEqual(await stamp(), { s: null, n: 3 });
  assert.deepEqual(await savedRows(), base.rows);
});

test("#9357 PGlite: nedbrud FØR skrivning på etape 1: stemplet står, og genoptagelsen følger det, selv om kontakten slukkes imens", async () => {
  await setFlag("on");
  await assert.rejects(() => runStage(0, { crashBeforeWrite: true }), /nedbrud foer skrivning/u);
  assert.deepEqual(await stamp(), { s: true, n: 0 }, "stemplet er sat, etapen er ikke talt");
  assert.equal((await savedRows()).length, 0, "ingen resultatrækker er gemt");
  await setFlag("off");
  for (const i of [0, 1, 2]) await runStage(i);
  assert.deepEqual(await stamp(), { s: true, n: 3 });
  for (const n of [1, 2, 3]) assert.deepEqual(await savedTeamOrder(n), await expectedNewOrder(n), `etape ${n}: ny regel`);
});

test("#9357 PGlite: nedbrud FØR skrivning med slukket kontakt, tændt før genoptagelsen: løbet var ikke startet og stemples", async () => {
  await assert.rejects(() => runStage(0, { crashBeforeWrite: true }), /nedbrud foer skrivning/u);
  assert.deepEqual(await stamp(), { s: null, n: 0 });
  await setFlag("on");
  for (const i of [0, 1, 2]) await runStage(i);
  assert.deepEqual(await stamp(), { s: true, n: 3 });
  for (const n of [1, 2, 3]) assert.deepEqual(await savedTeamOrder(n), await expectedNewOrder(n), `etape ${n}: ny regel`);
});

// Genoptagelsen af en etape, der allerede er gemt og talt: forsøget taber den optimistiske lås i
// apply_stage_result. Det må hverken stemple løbet eller skrive etapens rækker om.
async function resumeCountedStage() {
  const before = await savedRows();
  const result = await runStage(0);
  assert.equal(result.skipped, "concurrent_lock_lost");
  assert.equal(result.rowsImported, 0, "genoptagelsen gemmer ingen rækker");
  assert.deepEqual(await savedRows(), before, "etape 1's gemte rækker er urørte");
}

test("#9357 PGlite: nedbrud EFTER skrivning på etape 1, slukket kontakt tændes før genoptagelsen: løbet er startet og stemples ikke", async () => {
  const base = await oldRuleBaseline();
  await assert.rejects(() => runStage(0, { crashAfterWrite: true }), /nedbrud efter skrivning/u);
  assert.deepEqual(await stamp(), { s: null, n: 1 }, "etapen er gemt og talt");
  await setFlag("on");
  await resumeCountedStage();
  assert.deepEqual(await stamp(), { s: null, n: 1 });
  await runStage(1);
  await runStage(2);
  assert.deepEqual(await stamp(), { s: null, n: 3 });
  assert.deepEqual(await savedRows(), base.rows);
});

test("#9357 PGlite: nedbrud EFTER skrivning på etape 1, tændt kontakt slukkes før genoptagelsen: stemplet løb køres færdigt efter den nye regel", async () => {
  await setFlag("on");
  await assert.rejects(() => runStage(0, { crashAfterWrite: true }), /nedbrud efter skrivning/u);
  assert.deepEqual(await stamp(), { s: true, n: 1 });
  await setFlag("off");
  await resumeCountedStage();
  await runStage(1);
  await runStage(2);
  assert.deepEqual(await stamp(), { s: true, n: 3 });
  for (const n of [1, 2, 3]) assert.deepEqual(await savedTeamOrder(n), await expectedNewOrder(n), `etape ${n}: ny regel`);
});

// ── Hele løbet på én gang (simulateRace) ────────────────────────────────────

test("#9357 PGlite hele løbet: tændt kontakt stempler løbet og gemmer holdklassementet efter den nye regel på hver etape", async () => {
  const base = await oldRuleBaseline();
  await setFlag("on");
  await runWholeRace();
  assert.equal((await stamp()).s, true, "løbet er stemplet ved start");
  for (const n of [1, 2, 3]) {
    assert.deepEqual(await savedTeamOrder(n), await expectedNewOrder(n), `etape ${n}: gemt rækkefølge = ny regel på de gemte etaperækker`);
  }
  assert.notDeepEqual(await savedTeamOrder(3), base.orders[2], "slutstillingen afviger fra den hidtidige regel");
  assert.notDeepEqual(await savedTeamOrder(2), base.orders[1], "stillingen efter etape 2 afviger fra den hidtidige regel");
  assert.deepEqual(withoutTeamRows(await savedRows()), withoutTeamRows(base.rows), "alle andre rækker er uændrede");
});

test("#9357 PGlite hele løbet: slukket kontakt giver intet stempel og præcis de rækker, etapestien gemmer i dag", async () => {
  const base = await oldRuleBaseline();
  await runWholeRace();
  assert.equal((await stamp()).s, null);
  assert.deepEqual(await savedRows(), base.rows);
});
