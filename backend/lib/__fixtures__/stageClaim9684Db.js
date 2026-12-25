// #9684: the stage claim on the real SQL. PGlite by default; with CZ_TEST_PG_BIN the same tests
// run on PostgreSQL 17 with several connections, and with CZ9684_REST_IMAGE through PostgREST too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetchWithRetry } from "../supabaseFetchRetry.js";
import { openTestDb } from "../testdb/openTestDb.ts";
import { STAGE_WRITE_TABLES } from "../stageClaim.js";

export const MIGRATION = "2026-12-24-9684-stage-claim-lease.sql";
// Replaces three of its functions, so that an old takeover never waits for the owner.
export const NO_DEADLOCK = "2026-12-25-9684-stage-claim-deadlock.sql";
export const WAY_BACK = "rollback/9684-stage-claim-lease.down.sql";
export const REST_IMAGE = process.env.CZ9684_REST_IMAGE;
export const file = name => readFile(new URL("../../../database/" + name, import.meta.url), "utf8");
export const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const pick = (sql, name) => {
  const found = sql.match(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`));
  assert.ok(found, `${name} is in the migration`);
  return found[0];
};

/** A database with the real functions the claim calls and the real #4753 lock on the claim table. */
export async function openClaimDb(t, { migration } = {}) {
  const { db, connect } = await openTestDb(t);
  const retirement = await file("2026-09-09-4753-ai-pool-retirement.sql");
  const plain = STAGE_WRITE_TABLES.filter(name => !["races", "rider_condition", "seasons", "notifications", "board_profiles", "board_satisfaction_events", "race_simulation_runs"].includes(name));
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);
    INSERT INTO app_config VALUES ('ai_team_retire_enabled','true'),('ai_pool_retirement_v2_enabled','true');
    CREATE TABLE races(id uuid PRIMARY KEY, stages int, stages_completed int DEFAULT 0, status text DEFAULT 'scheduled',
      finalize_state jsonb, finalize_updated_at timestamptz, prize_paid_at timestamptz);
    CREATE TABLE race_results(race_id uuid REFERENCES races ON DELETE CASCADE, rider_id uuid, rider_name text, team_id uuid, team_name text,
      result_type text, rank int, stage_number int, finish_time text, prize_money bigint, points_earned int,
      in_breakaway boolean, breakaway_caught boolean, breakaway_dropped boolean, sprint_points int, kom_points int, bonus_seconds int);
    CREATE TABLE race_stage_schedule(race_id uuid, stage_number int, scheduled_at timestamptz);
    CREATE TABLE race_simulation_runs(race_id uuid REFERENCES races ON DELETE CASCADE, note text);
    ${["rider_condition", "seasons", "notifications", "board_profiles", "board_satisfaction_events"].map(name => `CREATE TABLE ${name}(race_id uuid, note text);`).join("\n")}
    ${plain.map(name => `CREATE TABLE ${name}(race_id uuid REFERENCES races ON DELETE CASCADE, note text);`).join("\n")}`);
  await db.exec(await file("2026-08-20-race-stage-claims.sql"));
  for (const name of ["ai_pool_retirement_enabled", "lock_ai_retirement_race_claim"]) await db.exec(pick(retirement, name));
  await db.exec(retirement.match(/CREATE TRIGGER trg_ai_retirement_claim_lock[\s\S]*?;/)[0]);
  await db.exec(pick(await file("2026-10-05-6185-race-results-breakaway-dropped.sql"), "apply_stage_result"));
  for (const name of ["2026-12-21-9615-stage-atomic-resume.sql", "2026-12-05-9205-race-cancelled-no-field.sql", "2026-12-06-9231-race-cancelled-missed-date.sql"]) await db.exec(await file(name));
  await db.exec("SET lock_timeout = 0");
  const sql = migration === undefined ? await file(MIGRATION) + await file(NO_DEADLOCK) : migration;
  if (sql) { await db.exec(sql); await db.exec(sql); }
  await db.exec("GRANT USAGE ON SCHEMA public TO service_role; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role");
  return { db, connect };
}

const literal = value => value === null ? "NULL" : typeof value === "number" ? String(value)
  : typeof value === "object" ? "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb" : "'" + String(value).replaceAll("'", "''") + "'";

/**
 * supabase-js against the database. The builder is the real one; this transport does the part of
 * PostgREST the claim relies on: one transaction per request, with the headers as a setting.
 */
export function sqlClient(db) {
  return createClient("http://127.0.0.1:1", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createSupabaseFetchWithRetry(async (address, init) => {
      const url = new URL(address);
      const name = url.pathname.split("/").at(-1);
      const body = init.body ? JSON.parse(init.body) : null;
      const headers = {};
      new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
      const where = [...url.searchParams].filter(([, v]) => v.startsWith("eq.")).map(([k, v]) => `${k}=${literal(v.slice(3))}`).join(" AND ");
      const statement = url.pathname.includes("/rpc/")
        ? `SELECT ${name}(${Object.entries(body).map(([k, v]) => `${k} => ${literal(v)}`).join(",")}) AS value`
        : init.method === "DELETE" ? `DELETE FROM ${name} WHERE ${where}`
          : init.method === "PATCH" ? `UPDATE ${name} SET ${Object.entries(body).map(([k, v]) => `${k}=${literal(v)}`).join(",")} WHERE ${where}`
            : `INSERT INTO ${name}(${Object.keys(body).join(",")}) VALUES (${Object.values(body).map(literal).join(",")})`;
      try {
        await db.exec("BEGIN");
        await db.query("SELECT set_config('request.headers',$1,true)", [JSON.stringify(headers)]);
        const { rows } = await db.query(statement);
        await db.exec("COMMIT");
        return url.pathname.includes("/rpc/") ? Response.json(rows[0].value) : new Response(null, { status: 204 });
      } catch (error) {
        // best-effort: nothing is hidden. The error is the response, as PostgREST sends it.
        await db.exec("ROLLBACK");
        return Response.json({ code: error.code, message: error.message }, { status: 400 });
      }
    }) },
  });
}

/** supabase-js through a real PostgREST container in front of the same database. */
export async function restClient(t, db) {
  const { rows: [{ port, name }] } = await db.query("SELECT inet_server_port() AS port, current_database() AS name");
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const rest = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const secret = "a-secret-that-only-exists-in-this-test-database";
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({ role: "service_role" })}`;
  const token = `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  const docker = (...args) => spawnSync("docker", args, { encoding: "utf8", timeout: 120_000 });
  const container = `cz9684-${rest}`;
  const started = docker("run", "--detach", "--rm", "--network", "host", "--name", container,
    "--env", `PGRST_DB_URI=postgres://postgres@127.0.0.1:${port}/${name}`, "--env", "PGRST_DB_SCHEMAS=public",
    "--env", "PGRST_DB_ANON_ROLE=anon", "--env", `PGRST_JWT_SECRET=${secret}`, "--env", `PGRST_SERVER_PORT=${rest}`, REST_IMAGE);
  assert.equal(started.status, 0, started.stderr);
  t.after(() => { docker("rm", "--force", container); });
  // supabase-js calls /rest/v1/<path>; PostgREST itself has no prefix.
  const client = createClient(`http://127.0.0.1:${rest}`, token, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createSupabaseFetchWithRetry((address, init) => fetch(String(address).replace("/rest/v1/", "/"), init)) },
  });
  for (let i = 0; ; i += 1) {
    const { error } = await client.from("races").select("id").limit(1);
    if (!error) return client;
    assert.ok(i < 100, `PostgREST never answered: ${error.message}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
