// #9248: en aegte PostgreSQL 17-database (PGlite eller en rigtig server) bygget af de indtjekkede
// migrationer, saa motor, RPC'er og triggere proeves sammen. Ingen kunstige tabeller eller svar.
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";

export const GUARD_MIGRATION = "2026-12-17-9248-race-slot-guard.sql";
export const GUARD_FLAG = "training_race_slot_guard_9248";

// The order follows the dependencies. #6470 supplies the current commit RPC.
const migrations = [
  'schema.sql',
  '2026-05-08-teams-is-test-account.sql',
  '2026-05-15-founder-supporter-waitlist.sql',
  '2026-05-16-app-config.sql',
  '2026-06-04-race-engine-physiology-schema.sql',
  '2026-06-06-race-stage-profiles.sql',
  '2026-06-06-rider-types.sql',
  '2026-06-07-race-engine-slice2.sql',
  '2026-06-07-ability-system-v2.sql',
  '2026-06-07-rider-progression-l0.sql',
  '2026-06-08-training-l2-teaser.sql',
  '2026-06-12-daily-training.sql',
  '2026-06-20-races-stage-progress.sql',
  '2026-06-22-races-league-division.sql',
  '2026-06-23-race-withdrawals.sql',
  '2026-06-29-rider-derived-ability-history.sql',
  '2026-07-05-facilities-staff-foundation.sql',
  '2026-07-11-training-week-plans.sql',
  '2026-07-12-race-v3-s4-incidents.sql',
  '2026-08-17-3489-staff-multi-slot.sql',
  '2026-08-18-3420-race-entries-rider-day-invariant.sql',
  '2026-08-24-4173-rider-binding-per-game-day.sql',
  '2026-08-25-4217-spaend-binding.sql',
  '2026-09-03-4201-assistant-mode.sql',
  '2026-09-03-4592-team-parked-at.sql',
  '2026-09-04-4147-race-finalize-state.sql',
  '2026-09-14-4846-training-tick-game-day.sql',
  '2026-09-15-4847-training-day-close-trigger.sql',
  '2026-09-15-4851-rider-training-scores.sql',
  '2026-09-21-5462-injury-race-days.sql',
  '2026-09-23-5246-late-fill-log.sql',
  '2026-09-24-5517-squad-leagues-races-teams.sql',
  '2026-09-29-5928-training-condition-date.sql',
  '2026-09-29-5928-training-condition-partial.sql',
  '2026-09-29-5928-training-condition-recovery.sql',
  '2026-09-29-5928-training-condition-initialization.sql',
  '2026-09-30-5860-shared-race-day-recovery.sql',
  '2026-09-30-5860-spent-race-days.sql',
  '2026-10-01-traen-nu-locks.sql',
  '2026-10-01-training-fatigue-rules.sql',
  '2026-10-01-training-groups.sql',
  '2026-10-10-6439-training-follows-rider.sql',
  '2026-10-12-6490-rider-training-seen.sql',
  '2026-10-17-6811-team-comeback-at.sql',
  '2026-10-19-6504-departed-training-riders.sql',
  '2026-10-19-6827-training-date-try-lock.sql',
  '2026-10-25-6461-train-now-whole-day.sql',
  '2026-11-04-6110-potential-estimates.sql',
  '2026-11-09-7737-train-now-instant.sql',
  '2026-11-10-7737-train-now-bonus.sql',
  '2026-11-10-7737-train-now-instant-beta.sql',
  '2026-11-13-8089-ny-rytter-starttilstand.sql',
  '2026-11-15-7982-settle-race-session.sql',
  '2026-11-21-7947-effort-executed-level.sql',
  '2026-11-22-8548-training-rotation.sql',
  '2026-12-05-9205-race-cancelled-no-field.sql',
  '2026-12-06-9231-race-cancelled-missed-date.sql',
  '2026-12-06-9231-start-list-owns-date.sql',
  '2026-12-07-9231-frozen-slot-skip-cancelled.sql',
  '2026-12-08-6470-training-chain-rebaseline.sql',
];

export const source = (name) => readFile(new URL("../../../database/" + name, import.meta.url), "utf8");

/**
 * Triggerne laeser "i dag" fra clock_timestamp(). Proeverne fryser den (hard rule 16), saa de ikke
 * afhaenger af den dag, de koeres.
 */
export const frozen = (ddl, now) => ddl.split("clock_timestamp()").join(`'${now}'::timestamptz`);

async function build(run, { now, guard }) {
  // Vanilla PostgreSQL has no Supabase Auth schema or API roles.
  await run(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT null::uuid';
  `);
  for (const migration of guard ? [...migrations, GUARD_MIGRATION] : migrations) {
    let ddl = await source(migration);
    if (migration === "schema.sql") {
      // The reference dump's policies depend on this function just after users exists.
      const adminDdl = await source("2026-05-15-founder-supporter-waitlist.sql");
      const definition = adminDdl.slice(adminDdl.indexOf("CREATE OR REPLACE FUNCTION public.is_admin()"), adminDdl.indexOf("-- 2. Tabel:"));
      assert.ok(definition);
      ddl = ddl.replace("-- league_divisions =", () => definition + "\n-- league_divisions =");
    }
    if (migration === "2026-05-08-teams-is-test-account.sql") {
      // The one line the chain needs from 2026-05-04-squad-enforcement.sql; the rest is the transfer market.
      ddl += "\nALTER TABLE public.riders ADD COLUMN IF NOT EXISTS acquired_at timestamptz DEFAULT now();";
    }
    if (migration === "2026-06-20-races-stage-progress.sql") {
      // schema-snapshot.json records this nullable integer; its original ALTER is not in the chain.
      const snapshot = JSON.parse(await source("schema-snapshot.json"));
      assert.ok(snapshot.relations.race_stage_schedule.columns.includes("game_day"));
      ddl += "\nALTER TABLE public.race_stage_schedule ADD COLUMN IF NOT EXISTS game_day integer;";
    }
    if (migration === "2026-12-06-9231-start-list-owns-date.sql" || migration === GUARD_MIGRATION) ddl = frozen(ddl, now);
    try { await run(ddl); } catch (error) {
      throw new Error(migration + ": " + error.message, { cause: error });
    }
  }
}

const pgliteExtensions = { btree_gist, uuid_ossp };
const pgliteHandle = (db) => ({ exec: (ddl) => db.exec(ddl), query: (text, values) => db.query(text, values), dump: () => db.dumpDataDir("none") });

/** En ny base af et dump (`dump()` ovenfor), saa en proevefil kun bygger kaeden én gang. */
export async function openPgliteDump(t, dump) {
  const db = await PGlite.create({ extensions: pgliteExtensions, loadDataDir: dump });
  t.after(() => db.close());
  return pgliteHandle(db);
}

/** PGlite: hele kaeden i processen, én forbindelse. */
export async function openPglite(t, { now, guard = true } = {}) {
  const db = new PGlite({ extensions: pgliteExtensions });
  t.after(() => db.close());
  await build((ddl) => db.exec(ddl), { now, guard });
  return pgliteHandle(db);
}

/** En rigtig server: noedvendig til samtidighed og laasetaelling. */
export async function openServer(t, port, { now, guard = true } = {}) {
  const local = { host: "127.0.0.1", port: Number(port), user: "postgres" };
  const admin = new pg.Pool({ ...local, database: "postgres" });
  const database = "test_training_9248_" + randomUUID().replaceAll("-", "");
  let db;
  try {
    assert.match((await admin.query("SHOW server_version")).rows[0].server_version, /^17\./);
    await admin.query("CREATE DATABASE " + database);
    db = new pg.Pool({ ...local, database });
  } catch (error) {
    await admin.end();
    throw error;
  }
  t.after(async () => {
    await db.end();
    try { await admin.query("DROP DATABASE " + database); }
    finally { await admin.end(); }
  });
  await build((ddl) => db.query(ddl), { now, guard });
  return { exec: (ddl) => db.query(ddl), query: (text, values) => db.query(text, values), connect: () => db.connect() };
}

// Translate the query shapes used by the engine to PostgreSQL, including
// the real named-argument RPC calls. No canned table rows or RPC results.
function identifier(name) {
  assert.match(name, /^[a-z_][a-z_0-9]*$/i);
  return '"' + name + '"';
}

function projection(name) {
  if (name === '*') return name;
  return name.split(',').map(col => {
    const [alias, expression] = col.trim().split(':');
    if (!expression && !alias.includes('->')) return identifier(alias);
    const [jsonColumn, op, jsonKey] = (expression ?? alias).split(/(->>?)/);
    return identifier(jsonColumn) + op + "'" + identifier(jsonKey).slice(1,-1) + "' AS " + identifier(expression ? alias : jsonKey);
  }).join(',');
}

export function transport(connection) {
  const sql = (text, values = []) => connection.query(text, values);
  const apiResult = async callback => {
    try { return { data: await callback(), error: null }; }
    catch (error) {
      if (!error.code) throw error;
      return { data: null, error };
    }
  };
  return {
    rpc(name, args) {
      return apiResult(async () => {
        const params = Object.entries(args);
        const asJson = key => ['p_report','p_abilities','p_conditions','p_history','p_race_history','p_scores','p_race_loads'].includes(key);
        const argsSql = params.map(([key], i) => identifier(key) + ' => $' + (i + 1)).join(',');
        const values = params.map(([key, val]) => asJson(key) ? JSON.stringify(val) : val);
        const { rows } = await sql('SELECT public.' + identifier(name) + '(' + argsSql + ') AS value', values);
        return rows[0].value;
      });
    },
    from(table) {
      const qualified = 'public.' + identifier(table);
      let fields = '*', single = false, patch = null, fresh = null, offset = null, limit = null;
      const where = [], order = [], values = [];
      const value = input => { values.push(input); return '$' + values.length; };
      const filter = (col, op, rhs) => where.push(identifier(col) + ' ' + op + ' ' + value(rhs));
      const query = {
        // The one embed the season gate reads: a stage, limited to the races of one season.
        select(cols) { fields = cols.replace(',races!inner(season_id)', ''); return query; },
        update(next) { patch = next; return query; },
        insert(row) { fresh = row; return query; },
        eq(col, rhs) {
          if (col === 'races.season_id') where.push('race_id IN (SELECT id FROM public.races WHERE season_id = ' + value(rhs) + ')');
          else filter(col, '=', rhs);
          return query;
        },
        neq(col, rhs) { filter(col, '<>', rhs); return query; },
        gte(col, rhs) { filter(col, '>=', rhs); return query; },
        lte(col, rhs) { filter(col, '<=', rhs); return query; },
        lt(col, rhs) { filter(col, '<', rhs); return query; },
        gt(col, rhs) { filter(col, '>', rhs); return query; },
        in(col, rhs) { where.push(identifier(col) + ' = ANY(' + value(rhs) + ')'); return query; },
        is(col, rhs) { assert.equal(rhs, null); where.push(identifier(col) + ' IS NULL'); return query; },
        not(col, op, rhs) { assert.equal(op, 'is'); assert.equal(rhs, null); where.push(identifier(col) + ' IS NOT NULL'); return query; },
        order(col, { ascending = true } = {}) { order.push(identifier(col) + (ascending ? ' ASC' : ' DESC')); return query; },
        range(from, to) { offset = from; limit = to - from + 1; return query; },
        limit(count) { limit = count; return query; },
        maybeSingle() { single = true; return query; },
        then(done, failed) {
          return apiResult(async () => {
            if (fresh) {
              const cols = Object.keys(fresh);
              await sql('INSERT INTO ' + qualified + '(' + cols.map(identifier).join(',') + ') VALUES (' + cols.map(col => value(fresh[col])).join(',') + ')', values);
              return null;
            }
            const predicate = where.length ? ' WHERE ' + where.join(' AND ') : '';
            const orderBy = order.length ? ' ORDER BY ' + order.join(',') : '';
            const pagination = (limit === null ? '' : ' LIMIT ' + value(limit)) + (offset === null ? '' : ' OFFSET ' + value(offset));
            const returning = projection(fields);
            const statement = patch ? 'UPDATE ' + qualified + ' SET ' + Object.entries(patch).map(([key, input]) => identifier(key) + '=' + value(input)).join(',')
              + predicate + ' RETURNING ' + returning : 'SELECT ' + returning + ' FROM ' + qualified + predicate + orderBy + pagination;
            const wrapped = patch ? 'WITH q AS (' + statement + ') SELECT row_to_json(q) AS value FROM q'
              : 'SELECT row_to_json(q) AS value FROM (' + statement + ') q';
            const { rows } = await sql(wrapped, values);
            if (single) assert.ok(rows.length <= 1, 'maybeSingle must not discard extra rows');
            return single ? rows[0]?.value ?? null : rows.map(row => row.value);
          }).then(done, failed);
        }
      };
      return query;
    }
  };
}
