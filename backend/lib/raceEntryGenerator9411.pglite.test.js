// #9411 / Sentry CYCLINGZONE-32 (prod 10/12 og 13/12): entry-sweepet lander oven i en
// løbsstart. Beviset mod en ÆGTE PostgreSQL (PGlite), jf. AGENTS regel 43.
//
// ÆGTE her (de committede migrationer, kørt i prod-rækkefølge):
//   * apply_race_entry_unit_batch med frysnings-vagten (sweep_race_lineup_frozen)
//   * no_rider_double_booking_day (race_entry_days) og binding_span-synkroniseringen
//   * race_day_participation + spent-day-vagten på race_entries (#5860)
//   * race_entries_a_inflight_guard (#7445) og de tre rolle-indekser
//   * løbsstarten selv: en race_simulation_runs-række, som triggeren gør til kørte løbsdage
// IKKE ægte: sweepets INPUT-tabeller (hold, ryttere, evner, form, strategi, etapeprofiler)
// er faste rækker i hukommelsen. De rummer ingen værn, og sweepet skriver aldrig i dem.
// PostgREST er erstattet af en tynd oversætter til SQL, som fejler højt på ukendte former.
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { sanitizeForPglite } from "./testdb/sanitizeForPglite.js";
import { runRaceEntryGenerator } from "./raceEntryGenerator.js";
import { loadEntrantsForRace } from "./raceRunner.js";

const BASE_DDL = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE races (
  id UUID PRIMARY KEY, name TEXT, race_class TEXT, squad TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled', stages_completed INTEGER NOT NULL DEFAULT 0,
  league_division_id INTEGER, season_id UUID NOT NULL, finalize_state JSONB, cancelled_at TIMESTAMPTZ
);
CREATE TABLE race_stage_schedule (
  race_id UUID REFERENCES races(id) ON DELETE CASCADE, game_day INTEGER,
  stage_number INTEGER DEFAULT 1, scheduled_at TIMESTAMPTZ
);
CREATE TABLE race_withdrawals (race_id UUID, team_id UUID, withdrawn_reason TEXT);
CREATE TABLE race_simulation_runs (
  id UUID DEFAULT gen_random_uuid(), race_id UUID, stage_number INTEGER, entrant_snapshot JSONB,
  created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (race_id, stage_number)
);
CREATE TABLE race_results (
  id UUID DEFAULT gen_random_uuid(), race_id UUID, stage_number INTEGER, rider_id UUID,
  result_type TEXT, imported_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE race_entries (
  race_id UUID NOT NULL REFERENCES races(id) ON DELETE CASCADE, rider_id UUID NOT NULL, team_id UUID,
  binding_span int4range, race_role TEXT NOT NULL DEFAULT 'helper',
  is_auto_filled BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  start_rescue_role TEXT, -- læses ved løbsstart
  PRIMARY KEY (race_id, rider_id)
);
-- database/2026-06-12-race-entries-roles.sql, ordret (resten af filen rører tabeller uden for testen).
CREATE UNIQUE INDEX uq_race_entries_captain ON public.race_entries(race_id, team_id) WHERE race_role = 'captain';
CREATE UNIQUE INDEX uq_race_entries_sprint_captain ON public.race_entries(race_id, team_id) WHERE race_role = 'sprint_captain';
CREATE UNIQUE INDEX uq_race_entries_hunter ON public.race_entries(race_id, team_id) WHERE race_role = 'hunter';
-- database/2026-07-17-race-entry-clears.sql, kun tabellen (uden teams-FK, RLS og grants): #9504's RPC læser den.
CREATE TABLE race_entry_clears (
  race_id UUID NOT NULL REFERENCES races(id) ON DELETE CASCADE, team_id UUID NOT NULL,
  cleared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (race_id, team_id)
);
`;

// Prod-rækkefølgen for alt, der skriver og vogter race_entries.
const MIGRATIONS = [
  "2026-08-24-4173-rider-binding-per-game-day.sql",
  "2026-08-24-4191-race-entry-days-diff-rebuild.sql",
  "2026-08-25-4217-spaend-binding.sql",
  "2026-08-27-1146-selection-bulk-rpc.sql",
  "2026-08-27-4283-selection-guard-spaend.sql",
  "2026-08-31-4534-selection-frozen-both-directions.sql",
  "2026-09-23-5246-late-fill-log.sql",
  "2026-09-30-5860-spent-race-days.sql",
  "2026-10-28-7153-manager-selection-rejoin.sql",
  "2026-11-01-7445-race-entries-inflight-guard.sql",
  "2026-12-17-9504-clear-mark-in-selection-rpc.sql",
  "2026-12-18-9504-clear-mark-in-unit-batch.sql",
];
const REAL_TABLES = new Set(["races", "race_stage_schedule", "race_entries", "race_day_participation", "race_entry_clears"]);

const u = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const SEASON = u(1);
const TOUR = u(10); // etapeløb, løbsdag 71, 74, 79
const ONEDAY = u(11); // endagsløb, løbsdag 72 (midt i etapeløbet)
const AI_TEAM = u(100);
const MANAGER_TEAM = u(200);
const rider = (teamNo, i) => u(teamNo * 1000 + i);
const AI = (i) => rider(1, i);
const MGR = (i) => rider(2, i);
// 59 sekunder efter etape 1's start, som i prod 13/12 (hard rule 16: aldrig maskinens ur).
const NOW = new Date("2027-01-10T10:10:59Z");

let db;
before(async () => {
  db = new PGlite();
  await db.exec(BASE_DDL);
  for (const file of MIGRATIONS) {
    await db.exec(sanitizeForPglite(readFileSync(new URL(`../../database/${file}`, import.meta.url), "utf8")));
  }
});
after(async () => { if (db) await db.close(); });

const abilities = (v) => ({
  climbing: v, time_trial: v, sprint: v, punch: v, endurance: v,
  cobblestone: v, acceleration: v, recovery: v, tactics: v, positioning: v,
});
const flatProfile = (raceId, n) => ({
  race_id: raceId, stage_number: n, profile_type: "flat", finale_type: null,
  demand_vector: { sprint: 0.8, endurance: 0.2, randomness: 0.5 },
});

// Sweepets input (ingen værn, læses kun).
function fixtures() {
  const state = {
    teams: [
      { id: AI_TEAM, is_ai: true, is_test_account: false, is_frozen: false, league_division_id: 5 },
      { id: MANAGER_TEAM, is_ai: false, is_test_account: false, is_frozen: false, league_division_id: 5 },
    ],
    riders: [], rider_derived_abilities: [], rider_condition: [],
    race_stage_profiles: [flatProfile(TOUR, 1), flatProfile(TOUR, 2), flatProfile(TOUR, 3), flatProfile(ONEDAY, 1)],
  };
  for (const [teamId, id] of [[AI_TEAM, AI], [MANAGER_TEAM, MGR]]) {
    for (let i = 0; i < 12; i++) {
      state.riders.push({ id: id(i), team_id: teamId, is_retired: false, is_academy: false, squad: "senior" });
      state.rider_derived_abilities.push({ rider_id: id(i), ...abilities(80 - i * 3) });
      state.rider_condition.push({ rider_id: id(i), fatigue: 0 });
    }
  }
  return state;
}

async function seed() {
  await db.exec(`
    SET session_replication_role = replica;
    TRUNCATE race_entry_clears, race_day_participation, race_entry_days, race_entries, race_simulation_runs, race_results,
      race_stage_schedule, races CASCADE;
    SET session_replication_role = DEFAULT;`);
  for (const [id, name] of [[TOUR, "Tour"], [ONEDAY, "Endagsløb"]]) {
    await db.query(
      "INSERT INTO races (id, name, race_class, league_division_id, season_id) VALUES ($1, $2, 'Class2', 5, $3)",
      [id, name, SEASON],
    );
  }
  for (const [raceId, stage, at, day] of [
    [TOUR, 1, "2027-01-10T10:10:00Z", 71], [TOUR, 2, "2027-01-10T18:10:00Z", 74], [TOUR, 3, "2027-01-11T16:10:00Z", 79],
    [ONEDAY, 1, "2027-01-10T14:10:00Z", 72],
  ]) {
    await db.query(
      "INSERT INTO race_stage_schedule (race_id, stage_number, scheduled_at, game_day) VALUES ($1, $2, $3, $4)",
      [raceId, stage, at, day],
    );
  }
  const entry = (raceId, riderId, teamId, role, auto) => db.query(
    "INSERT INTO race_entries (race_id, rider_id, team_id, race_role, is_auto_filled) VALUES ($1, $2, $3, $4, $5)",
    [raceId, riderId, teamId, role, auto],
  );
  // AI-holdet: etapeløbet står med de 6 SVAGESTE (forældet udtagelse). En frisk tildeling
  // vil give etapeløbet de 6 bedste og flytte de 6 svageste til endagsløbet.
  for (const [n, i] of [6, 7, 8, 9, 10, 11].entries()) await entry(TOUR, AI(i), AI_TEAM, n === 0 ? "captain" : "helper", true);
  // Managerholdet: alle 12 ryttere er valgt i hånden (ingen må røres).
  for (const [n, i] of [0, 1, 2, 3, 4, 5].entries()) await entry(TOUR, MGR(i), MANAGER_TEAM, n === 0 ? "captain" : "helper", false);
  for (const [n, i] of [6, 7, 8, 9, 10, 11].entries()) await entry(ONEDAY, MGR(i), MANAGER_TEAM, n === 0 ? "captain" : "helper", false);
}
beforeEach(seed);

// Løbsstarten som den sker i prod: etapens felt bogføres (triggeren skriver de kørte
// løbsdage i race_day_participation), og løbet tæller sin første etape.
async function startTour() {
  await db.query(
    `INSERT INTO race_simulation_runs (race_id, stage_number, entrant_snapshot)
     SELECT $1, 1, jsonb_agg(jsonb_build_object('rider_id', rider_id)) FROM race_entries WHERE race_id = $1`,
    [TOUR],
  );
  await db.query("UPDATE races SET stages_completed = 1 WHERE id = $1", [TOUR]);
}

const plain = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
const pgError = (e) => ({ message: e.message, code: e.code ?? null, details: e.detail ?? null });
const ident = (name) => { assert.match(name, /^[a-z_][a-z_0-9]*$/u, `ukendt kolonnenavn: ${name}`); return `"${name}"`; };

// PostgREST → SQL for de fire ægte tabeller. Kun de former sweepet bruger.
function realTable(table, client) {
  const where = [];
  const params = [];
  const order = [];
  let op = "select";
  let columns = "*";
  let payload = null;
  let upsertOptions = null;
  let limit = null;
  let offset = 0;
  let one = false;
  const P = (value) => { params.push(value); return `$${params.length}`; };
  const cmp = (key, sqlOp, value) => {
    if (key === "races.season_id") {
      where.push(`EXISTS (SELECT 1 FROM races r WHERE r.id = t.race_id AND r.season_id ${sqlOp} ${P(value)})`);
    } else {
      where.push(`t.${ident(key)} ${sqlOp} ${P(value)}`);
    }
    return api;
  };
  const projection = () => columns.split(",").map((c) => c.trim())
    .filter((c) => !c.includes("(")) // races!inner(season_id): kun filteret ovenfor bruges
    .map((c) => (c === "*" ? "t.*" : `t.${ident(c)}`)).join(", ");
  const whereSql = () => (where.length ? ` WHERE ${where.join(" AND ")}` : "");
  async function run() {
    if (op === "select") {
      const sql = `SELECT ${projection()} FROM ${ident(table)} t${whereSql()}`
        + (order.length ? ` ORDER BY ${order.join(", ")}` : "")
        + (limit != null ? ` LIMIT ${Number(limit)} OFFSET ${Number(offset)}` : "");
      const { rows } = await db.query(sql, params);
      const data = rows.map(plain);
      if (table === "races" && client.afterRacesRead) {
        const hook = client.afterRacesRead;
        client.afterRacesRead = null;
        await hook();
      }
      return { data: one ? (data[0] ?? null) : data, error: null };
    }
    let sql;
    if (op === "delete") {
      sql = `DELETE FROM ${ident(table)} t${whereSql()}`;
    } else if (op === "update") {
      const sets = Object.entries(payload).map(([k, v]) => `${ident(k)} = ${P(v)}`);
      sql = `UPDATE ${ident(table)} t SET ${sets.join(", ")}${whereSql()}`;
    } else {
      const rows = Array.isArray(payload) ? payload : [payload];
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      const values = rows.map((r) => `(${keys.map((k) => (r[k] === undefined ? "DEFAULT" : P(r[k]))).join(", ")})`);
      sql = `INSERT INTO ${ident(table)} (${keys.map(ident).join(", ")}) VALUES ${values.join(", ")}`;
      if (upsertOptions) {
        assert.equal(upsertOptions.ignoreDuplicates, true, "kun ON CONFLICT DO NOTHING er oversat");
        sql += ` ON CONFLICT (${upsertOptions.onConflict.split(",").map((c) => ident(c.trim())).join(", ")}) DO NOTHING`;
      }
    }
    try {
      const res = await db.query(sql, params);
      client.writes.push({ table, op, rows: res.affectedRows ?? 0 });
      return { data: null, error: null };
    } catch (e) {
      client.rejected.push({ table, op, message: e.message });
      return { data: null, error: pgError(e) };
    }
  }
  const api = {
    select(value = "*") { columns = value; return api; },
    eq: (k, v) => cmp(k, "=", v),
    neq: (k, v) => cmp(k, "<>", v),
    gt: (k, v) => cmp(k, ">", v),
    gte: (k, v) => cmp(k, ">=", v),
    lt: (k, v) => cmp(k, "<", v),
    lte: (k, v) => cmp(k, "<=", v),
    in(key, values) { where.push(`t.${ident(key)} = ANY(${P(values)})`); return api; },
    is(key, value) { assert.equal(value, null); where.push(`t.${ident(key)} IS NULL`); return api; },
    not(key, notOp, value) { assert.deepEqual([notOp, value], ["is", null]); where.push(`t.${ident(key)} IS NOT NULL`); return api; },
    order(key, { ascending = true } = {}) { order.push(`t.${ident(key)} ${ascending ? "ASC" : "DESC"}`); return api; },
    limit(n) { limit = n; return api; },
    range(first, last) { offset = first; limit = last - first + 1; return api; },
    maybeSingle() { one = true; return api; },
    single() { one = true; return api; },
    delete() { op = "delete"; return api; },
    update(values) { op = "update"; payload = values; return api; },
    insert(rows) { op = "insert"; payload = rows; return api; },
    upsert(rows, options) { op = "insert"; payload = rows; upsertOptions = options; return api; },
    then(resolve, reject) { return run().then(resolve, reject); },
  };
  return api;
}

// Input-tabellerne: faste rækker, kun læsning. Ukendt tabel = tom (som en tom prod-tabel).
function fixtureTable(rowsIn) {
  const filters = [];
  let one = false;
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
    insert: () => api, upsert: () => api, update: () => api, delete: () => api,
    then(resolve) {
      const rows = filters.reduce((acc, f) => acc.filter(f), rowsIn);
      return resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
    },
  };
  return api;
}

function makeClient() {
  const state = fixtures();
  const client = {
    writes: [], rejected: [], afterRacesRead: null, beforeBatch: null,
    from: (table) => (REAL_TABLES.has(table) ? realTable(table, client) : fixtureTable(state[table] || [])),
    async rpc(name, args = {}) {
      if (name === "apply_race_entry_unit_batch" && client.beforeBatch) {
        const hook = client.beforeBatch;
        client.beforeBatch = null;
        await hook();
      }
      try {
        if (name === "apply_race_entry_unit_batch") {
          const { rows } = await db.query(
            "SELECT apply_race_entry_unit_batch($1::uuid, $2::jsonb) AS res", [args.p_team_id, JSON.stringify(args.p_units)],
          );
          client.writes.push({ table: "race_entries", op: "batch", rows: rows[0].res });
          return { data: rows[0].res, error: null };
        }
        if (name === "find_spent_race_days") {
          const { rows } = await db.query(
            "SELECT * FROM find_spent_race_days($1::uuid, $2::uuid[])", [args.p_race_id, args.p_rider_ids],
          );
          return { data: rows.map(plain), error: null };
        }
      } catch (e) {
        client.rejected.push({ rpc: name, message: e.message });
        return { data: null, error: pgError(e) };
      }
      throw new Error(`rpc ${name} er ikke oversat i testen`);
    },
  };
  return client;
}

const sweep = (client) => runRaceEntryGenerator({ supabase: client, seasonId: SEASON, dryRun: false, now: NOW });
const field = async (raceId, teamId) => (await db.query(
  "SELECT rider_id FROM race_entries WHERE race_id = $1 AND team_id = $2 ORDER BY rider_id", [raceId, teamId],
)).rows.map((r) => r.rider_id);
const managerRows = async () => (await db.query(
  `SELECT race_id, rider_id, race_role, is_auto_filled, created_at::text AS created_at
     FROM race_entries WHERE team_id = $1 ORDER BY race_id, rider_id`, [MANAGER_TEAM],
)).rows;
// 0 dobbeltbookinger, målt i databasen: ingen rytter i to løb på samme løbsdag, og ingen
// rytter udtaget til et løb på en løbsdag, han har kørt i et ANDET løb.
async function doubleBookings() {
  const { rows } = await db.query(`
    SELECT (SELECT count(*)::int FROM (
              SELECT rider_id, season_id, game_day FROM race_entry_days
               GROUP BY 1, 2, 3 HAVING count(DISTINCT race_id) > 1) x) AS same_day,
           (SELECT count(*)::int FROM race_entry_days d
              JOIN race_day_participation p
                ON p.rider_id = d.rider_id AND p.season_id = d.season_id
               AND p.game_day = d.game_day AND p.race_id <> d.race_id) AS spent_day`);
  return rows[0];
}
const BEST_SIX = [0, 1, 2, 3, 4, 5].map(AI);
const WEAKEST_SIX = [6, 7, 8, 9, 10, 11].map(AI);
const messages = (client) => client.rejected.map((r) => r.message).join(" | ");

test("harnessen bruger de rigtige værn", async () => {
  const { rows } = await db.query(`
    SELECT (SELECT condeferrable FROM pg_constraint WHERE conname = 'no_rider_double_booking_day') AS day_deferrable,
           (SELECT count(*)::int FROM pg_trigger WHERE tgname IN
              ('race_entries_a_inflight_guard', 'race_entries_guard_spent_day', 'race_runs_guard_spent_day')) AS guards,
           (SELECT count(*)::int FROM pg_proc WHERE proname = 'apply_race_entry_unit_batch') AS batch_fn`);
  assert.deepEqual(rows[0], { day_deferrable: true, guards: 3, batch_fn: 1 });
  // Værnet selv: en rytter kan ikke stå i to løb på samme løbsdag.
  await assert.rejects(
    () => db.query("INSERT INTO race_entries (race_id, rider_id, team_id) VALUES ($1, $2, $3)", [ONEDAY, MGR(0), MANAGER_TEAM]),
    /rider_bound|no_rider_double_booking/,
  );
  await startTour();
  const spent = await db.query("SELECT count(*)::int AS n FROM race_day_participation WHERE race_id = $1 AND game_day = 71", [TOUR]);
  assert.equal(spent.rows[0].n, 12, "løbsstarten bogfører begge holds 6 ryttere som kørt på løbsdag 71");
});

test("#9411: løbet starter mellem sweepets to læsninger: det startede løb røres ikke, og intet afvises", async () => {
  const manualBefore = await managerRows();
  const client = makeClient();
  client.afterRacesRead = startTour; // `races` er læst som "ikke startet"; deltagelsen læses bagefter
  const res = await sweep(client);
  assert.equal(res.failed_units, 0, `ingen fejlet enhed (${(res.errors || []).join("; ")})`);
  assert.equal(res.replanned_units, 0, "løbet er kendt som startet fra den kørte løbsdag; intet planlægges om");
  assert.equal(client.rejected.length, 0, `databasen afviser intet (${messages(client)})`);
  assert.deepEqual(await field(TOUR, AI_TEAM), WEAKEST_SIX, "det startede etapeløbs felt er urørt");
  assert.deepEqual(await field(ONEDAY, AI_TEAM), BEST_SIX, "endagsløbet får de 6 frie ryttere");
  assert.deepEqual(await managerRows(), manualBefore, "ingen manuelle valg er ændret");
  assert.deepEqual(await doubleBookings(), { same_day: 0, spent_day: 0 });
});

test("#9411: løbet fryser efter læsningen: batchen afvises, enheden planlægges om, og næste sweep finder intet at rette", async () => {
  const manualBefore = await managerRows();
  const first = makeClient();
  first.beforeBatch = startTour; // alle læsninger er færdige; løbet starter lige før skrivningen
  const res = await sweep(first);
  assert.ok(
    first.rejected.some((r) => r.rpc === "apply_race_entry_unit_batch" && /sweep_race_lineup_frozen/.test(r.message)),
    `den ægte funktion afviser batchen, fordi løbet er frosset (${messages(first)})`,
  );
  assert.equal(res.failed_units, 0, `ingen fejlet enhed (${(res.errors || []).join("; ")})`);
  assert.equal(res.replanned_units, 1, "endagsløbets enhed planlægges om og tælles");
  assert.deepEqual(await field(TOUR, AI_TEAM), WEAKEST_SIX, "det frosne etapeløbs felt er urørt");
  assert.deepEqual(await managerRows(), manualBefore, "ingen manuelle valg er ændret i første sweep");
  assert.deepEqual(await doubleBookings(), { same_day: 0, spent_day: 0 });
  const afterFirst = await field(ONEDAY, AI_TEAM);

  // Genoptagelsen: næste sweep (en time senere i prod) ser løbet som startet fra begyndelsen.
  const second = makeClient();
  const res2 = await sweep(second);
  assert.equal(res2.failed_units, 0, `næste sweep fejler ikke (${(res2.errors || []).join("; ")})`);
  assert.equal(res2.replanned_units, 0, "næste sweep planlægger intet om");
  assert.equal(second.rejected.length, 0, `næste sweep får intet afvist (${messages(second)})`);
  assert.deepEqual(await field(TOUR, AI_TEAM), WEAKEST_SIX, "etapeløbets felt er stadig urørt");
  assert.deepEqual(await field(ONEDAY, AI_TEAM), BEST_SIX, "holdet står rettet op: endagsløbet har de 6 frie ryttere");
  assert.deepEqual(await managerRows(), manualBefore, "ingen manuelle valg er ændret efter næste sweep");
  assert.deepEqual(await doubleBookings(), { same_day: 0, spent_day: 0 });
  // Dokumentation af hvad første sweep efterlod (kan være færre end 6; næste sweep retter).
  assert.ok(afterFirst.every((id) => BEST_SIX.includes(id)), "første sweep satte kun frie ryttere ind");

  // Stabilt: et tredje sweep skriver ingenting.
  const third = makeClient();
  const res3 = await sweep(third);
  assert.equal(res3.failed_units, 0);
  assert.equal(third.rejected.length, 0);
  assert.equal(third.writes.filter((w) => w.op !== "batch" || w.rows.inserted || w.rows.removed || w.rows.role_updated).length, 0, "tredje sweep skriver ingenting");
});

// #9504/#8419: hele forløbet for en trup, spilleren har ryddet og gemt på den nye planlægningsside:
// gem (den rigtige RPC) → assistentens kørsler → løbsstart. Kontrollen uden mærket viser, at
// assistenten ellers ville have fyldt præcis det samme løb.
const saveEmpty = (cleared) => db.query(
  "SELECT replace_manager_race_selections($1::uuid, $2::jsonb, '[]'::jsonb, $3::timestamptz)",
  [MANAGER_TEAM, JSON.stringify([{ race_id: ONEDAY, rider_ids: [], roles: [], ...(cleared ? { cleared: true } : {}) }]), "2027-01-10T09:00:00Z"],
);
const START = { race: { id: ONEDAY, race_type: "single", race_class: "Class2", league_division_id: 5, season_id: SEASON }, stages: [flatProfile(ONEDAY, 1)] };
const starters = async (client) => (await loadEntrantsForRace({ supabase: client, ...START, persist: true, today: "2027-01-10", loadSettledRiderIds: async () => new Set() }))
  .filter((e) => e.team_id === MANAGER_TEAM).map((e) => e.rider_id).sort();
const MANAGER_FREE_SIX = [6, 7, 8, 9, 10, 11].map(MGR);

test("#9504: en ryddet trup er stadig tom efter to af assistentens kørsler og ved løbsstart; de andre løb er urørt", async () => {
  await saveEmpty(true);
  const tourBefore = (await managerRows()).filter((r) => r.race_id === TOUR);
  assert.equal(tourBefore.length, 6);
  for (const round of [1, 2]) {
    const client = makeClient();
    const res = await sweep(client);
    assert.equal(res.failed_units, 0, `kørsel ${round}: ingen fejl (${(res.errors || []).join("; ")})`);
    assert.deepEqual(await field(ONEDAY, MANAGER_TEAM), [], `kørsel ${round}: den ryddede trup er tom`);
  }
  assert.deepEqual(await starters(makeClient()), [], "ved løbsstart fylder assistenten den heller ikke");
  assert.deepEqual(await field(ONEDAY, MANAGER_TEAM), []);
  assert.deepEqual((await managerRows()).filter((r) => r.race_id === TOUR), tourBefore, "holdets andet løb er urørt");
});

test("#9504 kontrol: er truppen tom uden mærket, fylder assistentens kørsel den", async () => {
  await saveEmpty(false);
  await sweep(makeClient());
  assert.deepEqual(await field(ONEDAY, MANAGER_TEAM), MANAGER_FREE_SIX);
});

test("#9504 kontrol: er truppen tom uden mærket ved løbsstart, fylder assistenten den", async () => {
  await saveEmpty(false);
  assert.deepEqual(await starters(makeClient()), MANAGER_FREE_SIX);
});

test("#9504: ryddes truppen, mens assistentens kørsel er i gang, er den stadig tom bagefter", async () => {
  await saveEmpty(false);
  const client = makeClient();
  client.beforeBatch = () => saveEmpty(true); // alt er læst; rydningen når ind før første skrivning
  const res = await sweep(client);
  assert.equal(res.failed_units, 0, (res.errors || []).join("; "));
  assert.deepEqual(await field(ONEDAY, MANAGER_TEAM), []);
});
