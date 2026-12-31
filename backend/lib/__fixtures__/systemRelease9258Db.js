// #9258: skema, testryttere og supabase-klient, delt af PGlite-forloebet og de samtidige
// proever mod PostgreSQL 17. Alle ryttere, hold og tal er syntetiske.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { prepareBetaDatabase2176 } from "./marketBeta2176Db.js";

export const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
export const BUYER = id(2), WITHDRAWN = id(3), TEAM = id(4);
export const VETERAN = id(201), EXPIRED = id(202), FREE_VETERAN = id(203), FREE_EXPIRED = id(204);
export const WITHDRAWN_VETERAN = id(205), WITHDRAWN_EXPIRED = id(206), YOUTH = id(207), SWAPPED = id(208), GRADUATE = id(209);
export const TOUR = id(5001), NOT_STARTED = id(5002), OTHER_TOUR = id(5003);
export const SEASON = id(7007), DEAL = id(8001);
export const SEASON_NUMBER = 7;
export const CUTOVER = new Date("2026-12-27T09:00:00.000Z");
export const FINISHED = new Date("2026-12-28T18:00:00.000Z");
export const RACE = { id: TOUR, race_type: "stage_race", name: "Test Tour" };

export const ATOMIC_MIGRATION = "2026-12-16-9258-atomic-system-release.sql";
export const MANAGER = id(77);
export const file = (name) => readFile(new URL(`../../../database/${name}`, import.meta.url), "utf8");
const ABILITIES = ["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery",
  "durability", "descending", "cobblestone", "positioning", "aggression", "tactics"];

/** `db`: PGlite eller en PostgreSQL-forbindelse med exec(sql) og query(sql, params). */
export async function prepareSystemRelease9258(db) {
  await prepareBetaDatabase2176(db);
  await db.exec(await file("2026-11-15-8153-pending-rider-releases.sql"));
  // To gange: migrationen er idempotent.
  for (let i = 0; i < 2; i += 1) await db.exec(await file(ATOMIC_MIGRATION));
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;
    ALTER TABLE teams ADD COLUMN is_ai boolean DEFAULT false, ADD COLUMN is_bank boolean DEFAULT false,
      ADD COLUMN is_frozen boolean DEFAULT false, ADD COLUMN is_test_account boolean DEFAULT false;
    ALTER TABLE riders ADD COLUMN firstname text, ADD COLUMN lastname text, ADD COLUMN birthdate text,
      ADD COLUMN primary_type text DEFAULT 'climber', ADD COLUMN secondary_type text, ADD COLUMN potentiale integer DEFAULT 3,
      ADD COLUMN is_u25 boolean DEFAULT false, ADD COLUMN current_production_value integer,
      ADD COLUMN retirement_notice_season integer, ADD COLUMN retirement_notice_after_season integer,
      ADD COLUMN retirement_notice_given_at timestamptz;
    CREATE TABLE rider_derived_abilities (rider_id uuid PRIMARY KEY, ability_caps jsonb,
      ${ABILITIES.map((a) => `${a} smallint DEFAULT 55`).join(", ")});
    CREATE TABLE rider_development_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid NOT NULL, season_id uuid NOT NULL,
      season_number integer, age integer, abilities jsonb, base_value integer, retired_this_season boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (rider_id, season_id));
    CREATE TABLE races (id uuid PRIMARY KEY, race_type text NOT NULL, status text NOT NULL DEFAULT 'scheduled', stages_completed integer NOT NULL DEFAULT 0, name text);
    CREATE TABLE race_entries (race_id uuid NOT NULL, rider_id uuid NOT NULL, team_id uuid NOT NULL, PRIMARY KEY (race_id, rider_id));
    CREATE TABLE race_withdrawals (race_id uuid NOT NULL, team_id uuid NOT NULL, PRIMARY KEY (race_id, team_id));
    CREATE TABLE academy_graduation (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, rider_id uuid, season_id uuid, status text DEFAULT 'pending',
      deadline timestamptz, created_at timestamptz DEFAULT now(), resolved_at timestamptz, from_squad text, to_squad text);
    ALTER TABLE riders ADD COLUMN ai_team_id uuid, ADD COLUMN promotion_pending_to text, ADD COLUMN promotion_pending_since timestamptz;
    INSERT INTO seasons(id) VALUES ('${SEASON}');`);
  await db.exec(await file("2026-11-20-6110-rider-wear.sql"));
  // Den foraeldede alder giver garanteret pension; de unge fortsaetter deres karriere.
  const rider = (r, team, birthdate, contractEnd) => `('${r}', '${team}', '${birthdate}', ${contractEnd}, 'Test', 'R${r.slice(-3)}')`;
  await db.exec(`
    INSERT INTO riders(id, team_id, birthdate, contract_end_season, firstname, lastname) VALUES
      ${rider(VETERAN, TEAM, "1988-03-01", 9)}, ${rider(FREE_VETERAN, TEAM, "1988-03-01", 9)},
      ${rider(WITHDRAWN_VETERAN, WITHDRAWN, "1988-03-01", 9)},
      ${rider(EXPIRED, TEAM, "2004-03-01", 6)}, ${rider(FREE_EXPIRED, TEAM, "2004-03-01", 6)},
      ${rider(WITHDRAWN_EXPIRED, WITHDRAWN, "2004-03-01", 6)};
    INSERT INTO rider_derived_abilities(rider_id) SELECT id FROM riders WHERE birthdate IS NOT NULL;
    INSERT INTO races(id, race_type, stages_completed) VALUES ('${TOUR}', 'stage_race', 3), ('${NOT_STARTED}', 'stage_race', 0), ('${OTHER_TOUR}', 'stage_race', 0);
    INSERT INTO race_entries(race_id, rider_id, team_id) VALUES
      ('${TOUR}', '${VETERAN}', '${TEAM}'), ('${TOUR}', '${EXPIRED}', '${TEAM}'),
      ('${TOUR}', '${WITHDRAWN_VETERAN}', '${WITHDRAWN}'), ('${TOUR}', '${WITHDRAWN_EXPIRED}', '${WITHDRAWN}'),
      ('${NOT_STARTED}', '${FREE_VETERAN}', '${TEAM}'), ('${NOT_STARTED}', '${FREE_EXPIRED}', '${TEAM}');
    INSERT INTO race_withdrawals VALUES ('${TOUR}', '${WITHDRAWN}');
    INSERT INTO transfer_listings(rider_id, seller_team_id, asking_price) VALUES ('${EXPIRED}', '${TEAM}', 1000), ('${VETERAN}', '${TEAM}', 1000);`);
  return db;
}

// ── supabase-klient over databasen ───────────────────────────────────────────────
const RPC_TYPES = {
  apply_rider_development: { p_rider_id: "uuid", p_season_id: "uuid", p_season_number: "integer", p_ability_patch: "jsonb", p_rider_patch: "jsonb", p_log: "jsonb" },
  execute_pending_rider_release_8153: { p_release_id: "uuid", p_now: "timestamptz" },
  defer_system_release_9258: { p_rider_id: "uuid", p_team_id: "uuid", p_race_id: "uuid", p_keep_agreed_deal: "boolean", p_now: "timestamptz" },
  order_rider_release_8153: {
    p_rider_id: "uuid", p_team_id: "uuid", p_race_id: "uuid", p_fee: "bigint", p_finance_payload: "jsonb",
    p_ordered_by: "uuid", p_now: "timestamptz", p_min_riders: "integer", p_at_risk_rider_ids: "uuid[]",
  },
  auto_accept_release_paid_2176: {
    p_rider_id: "uuid", p_team_id: "uuid", p_min_riders: "integer", p_at_risk_rider_ids: "uuid[]",
    p_academy: "boolean", p_fee: "bigint", p_finance_payload: "jsonb",
  },
  hold_sale_escrow: {
    p_deal_type: "text", p_deal_id: "uuid", p_payer_team_id: "uuid", p_payee_team_id: "uuid", p_amount: "bigint",
    p_rider_ids: "uuid[]", p_target_team_ids: "uuid[]", p_payer_payload: "jsonb", p_payee_payload: "jsonb", p_rider_restore: "jsonb",
  },
  settle_sale_escrow: { p_escrow_id: "uuid", p_outcome: "text", p_refund_payload: "jsonb", p_settled_at: "timestamptz" },
};
const OPERATORS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };
const pgError = (e) => ({ data: null, error: { code: e.code, message: e.message } });

/** `fail(op)` returnerer true for det kald, der skal doe (nedbrud eller laesefejl). */
export function client(db, { fail = () => false } = {}) {
  const crash = (op) => (fail(op) ? { data: null, error: { code: "XX000", message: `simulated crash: ${op.action} ${op.table ?? op.rpc}` } } : null);
  function query(table, action, payload = null) {
    const params = [];
    const where = [];
    let columns = "*", returning = null, order = [], limit = "", single = false;
    const param = (v) => { params.push(v); return `$${params.length}`; };
    async function run() {
      const crashed = crash({ table, action, payload, params });
      if (crashed) return crashed;
      const filter = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      let sql;
      if (action === "select") {
        // Eneste indlejrede opslag her: rytterens kommende loeb (raceEntryCleanup.js).
        const joined = columns.includes("races!inner");
        sql = joined
          ? `SELECT race_entries.race_id FROM race_entries JOIN races ON races.id = race_entries.race_id${filter}`
          : `SELECT ${columns} FROM ${table}${filter}`;
        if (order.length) sql += ` ORDER BY ${order.join(", ")}`;
        sql += limit;
      } else if (action === "update") {
        sql = `UPDATE ${table} SET ${Object.entries(payload).map(([k, v]) => `${k} = ${param(v)}`).join(", ")}${filter}`;
      } else {
        sql = `DELETE FROM ${table}${filter}`;
      }
      if (returning) sql += ` RETURNING ${returning}`;
      try {
        const { rows } = await db.query(sql, params);
        if (single) return { data: rows[0] ?? null, error: null };
        return { data: action === "select" || returning ? rows : null, error: null };
      } catch (e) {
        // best-effort: ingen fejl sluges; den returneres i `error`, som supabase-klienten goer.
        return pgError(e);
      }
    }
    const chain = {
      select(cols = "*") { if (action === "select") columns = cols; else returning = cols; return chain; },
      in(col, vs) { where.push(vs.length ? `${col}::text = ANY(${param(`{${vs.join(",")}}`)}::text[])` : "false"); return chain; },
      is(col, v) { assert.equal(v, null); where.push(`${col} IS NULL`); return chain; },
      not(col, op, v) { assert.deepEqual([op, v], ["is", null]); where.push(`${col} IS NOT NULL`); return chain; },
      or(expr) {
        // "a.in.(x,y),b.in.(x,y)" (swap_offers).
        const parts = [...expr.matchAll(/(\w+)\.in\.\(([^)]*)\)/g)].map(([, col, vs]) => `${col}::text = ANY(${param(`{${vs}}`)}::text[])`);
        assert.ok(parts.length, `ukendt or(): ${expr}`);
        where.push(`(${parts.join(" OR ")})`);
        return chain;
      },
      order(col, { ascending = true } = {}) { order.push(`${col} ${ascending ? "ASC" : "DESC"}`); return chain; },
      limit(n) { limit = ` LIMIT ${n}`; return chain; },
      range(from, to) { limit = ` LIMIT ${to - from + 1} OFFSET ${from}`; return run(); },
      single() { single = true; return run(); },
      maybeSingle() { single = true; return run(); },
      then(resolve, reject) { return run().then(resolve, reject); },
    };
    for (const [name, op] of Object.entries(OPERATORS)) {
      chain[name] = (col, v) => { where.push(`${col} ${op} ${param(v)}`); return chain; };
    }
    return chain;
  }
  return {
    from: (table) => ({
      select: (cols) => query(table, "select").select(cols),
      update: (patch) => query(table, "update", patch),
      delete: () => query(table, "delete"),
      upsert: async () => ({ data: null, error: null }), // evne-historikken (best-effort i motoren)
      async insert(row) {
        const crashed = crash({ table, action: "insert", payload: row });
        if (crashed) return crashed;
        const cols = Object.keys(row);
        try {
          await db.query(`INSERT INTO ${table}(${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
          return { data: null, error: null };
        } catch (e) {
          // best-effort: ingen fejl sluges; den returneres i `error`, som supabase-klienten goer.
          return pgError(e);
        }
      },
    }),
    async rpc(name, args) {
      const crashed = crash({ rpc: name, action: "rpc", payload: args });
      if (crashed) return crashed;
      const types = RPC_TYPES[name];
      assert.ok(types, `ukendt rpc ${name}`);
      const keys = Object.keys(types).filter((k) => k in args);
      const value = (v, type) => (v == null ? null : type === "jsonb" ? JSON.stringify(v) : type.endsWith("[]") ? `{${v.join(",")}}` : v);
      try {
        const res = await db.query(`SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}::${types[k]}`).join(", ")}) AS r`, keys.map((k) => value(args[k], types[k])));
        return { data: res.rows[0].r, error: null };
      } catch (e) {
        // best-effort: ingen fejl sluges; den returneres i `error`, som supabase-klienten goer.
        return pgError(e);
      }
    },
  };
}
