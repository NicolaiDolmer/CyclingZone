// #9684: PGlite covers the SQL contract in CI. For actual concurrency set
// CZ_STAGE_LOCK_PORT / CZ_STAGE_PSQL to a disposable empty local PostgreSQL 17.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { PGlite } from "@electric-sql/pglite";
import { tryClaimStage } from "./stageClaim.js";

const migration = name => readFile(new URL("../../database/" + name, import.meta.url), "utf8");
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
const json = value => literal(JSON.stringify(value)) + "::jsonb";
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");

async function database(t) {
  const port = process.env.CZ_STAGE_LOCK_PORT;
  if (!port) {
    const db = new PGlite();
    t.after(() => db.close());
    return async sql => {
      const results = await db.exec(sql);
      return results.flatMap(r => r.rows).map(row => Object.values(row)[0]).at(-1);
    };
  }
  assert.match(port, /^\d+$/);
  const query = async sql => {
    const { stdout } = await promisify(execFile)(process.env.CZ_STAGE_PSQL,
      ["-X", "-qAt", "-w", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
        "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", "postgres", "-c", sql],
      { windowsHide: true });
    if (stdout.trim()) return JSON.parse(stdout.trim().split("\n").at(-1));
  };
  assert.equal(await query("SELECT current_setting('server_version_num')::int / 10000"), 17);
  assert.equal(await query("SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace"), 0);
  return query;
}

// Each query on PG17 opens its own connection. Run the production JS lease
// protocol against the real functions, including its exact DELETE predicate.
function client(query) {
  // Exercise the real PostgREST builder. The transport runs only local SQL.
  const rest = createClient("http://127.0.0.1:1", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (_url, init) => {
      const tag = new Headers(init.headers).get("x-cz-stage-claim");
      assert.ok(tag);
      const table = new URL(_url).pathname.split("/").at(-1);
      assert.ok(["race_stage_moments", "board_profiles", "board_satisfaction_events"].includes(table));
      const statement = init.method === "DELETE" ? "DELETE FROM race_stage_moments"
        : "INSERT INTO " + table + " VALUES (" + literal(JSON.parse(init.body).moment_key) + ")";
      try {
        await query("BEGIN; SET LOCAL request.headers=" + literal(JSON.stringify({ "x-cz-stage-claim": tag })) +
          "; " + statement + "; COMMIT;");
        return new Response(null, { status: 204 });
      } catch (error) {
        if (!process.env.CZ_STAGE_LOCK_PORT) await query("ROLLBACK");
        if (error.code !== "P9684" && !error.stderr?.includes("P9684")) throw error;
        return Response.json({ code: "P9684", message: "Stage ownership changed" }, { status: 409 });
      }
    } },
  });
  return {
    async rpc(name, args) {
      const named = Object.entries(args).map(([k, v]) =>
        k + " => " + (typeof v === "object" ? json(v) : literal(v)));
      try {
        return { data: await query("SELECT " + name + "(" + named.join(",") + ")") };
      } catch (error) {
        if (error.code === "P9684" || error.stderr?.includes("P9684")) return { error: { code: "P9684" } };
        throw error;
      }
    },
    from(table) {
      if (table !== "race_stage_claims") return rest.from(table);
      assert.equal(table, "race_stage_claims");
      const predicates = [];
      return {
        delete() { return this; },
        eq(key, value) { predicates.push(key + "=" + literal(value)); return this; },
        then(ok, fail) { return query("DELETE FROM race_stage_claims WHERE " + predicates.join(" AND ")).then(() => ok({}), fail); },
      };
    },
  };
}

test("#9684: stale owners cannot release, commit, finish or erase the next checkpoint", async t => {
  const query = await database(t);
  const claims = await migration("2026-08-20-race-stage-claims.sql");
  const proposed = await migration("proposals/9684-stage-claim.sql");
  const results = await migration("2026-10-05-6185-race-results-breakaway-dropped.sql");
  const apply = results.match(/CREATE OR REPLACE FUNCTION public\.apply_stage_result\([\s\S]*?\$function\$;/)[0];
  await query(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE races(id uuid PRIMARY KEY, stages int, stages_completed int, status text,
      finalize_state jsonb, finalize_updated_at timestamptz);
    CREATE TABLE race_results(race_id uuid, rider_id uuid, rider_name text, team_id uuid, team_name text,
      result_type text, rank int, stage_number int, finish_time text, prize_money bigint, points_earned int,
      in_breakaway boolean, breakaway_caught boolean, breakaway_dropped boolean, sprint_points int,
      kom_points int, bonus_seconds int);
    CREATE TABLE board_profiles(moment_key text);
    CREATE TABLE board_satisfaction_events(moment_key text);
    CREATE TABLE race_stage_moments(moment_key text);
    CREATE TABLE notifications(id int);
    CREATE TABLE race_entries(id int);
    CREATE TABLE race_simulation_runs(id int);
    CREATE TABLE race_simulation_rider_scores(id int);
    CREATE TABLE race_stage_engine_inputs(id int);
    CREATE TABLE race_stage_passages(id int);
    CREATE TABLE race_incidents(id int);
    CREATE TABLE race_stage_timelines(id int);
    CREATE TABLE rider_condition(id int);
    CREATE TABLE training_race_loads(id int);
    ${claims}
    ${apply}
    ${proposed}
    ${proposed}`);
  const invalid = id(90);
  await query("INSERT INTO races VALUES (" + literal(invalid) + ",1,3,'scheduled',null,null)");
  const owner = await tryClaimStage(client(query), { raceId: invalid, stageIndex: 0 });
  for (const action of [() => owner.checkpoint(null), () => owner.complete(1)]) {
    await assert.rejects(action(), err => !err.benign && (err.code === "P9686" || err.stderr?.includes("P9686")));
  }
  const lost = { status: 409, benign: true };
  for (const resume of [false, true]) {
    const raceId = id(resume ? 2 : 1);
    const key = "race_id=" + literal(raceId) + " AND stage_index=0";
    const expire = () => query("UPDATE race_stage_claims SET claimed_at='2000-01-01T00:00:00Z' WHERE " + key);
    const acquire = () => tryClaimStage(client(query), { raceId, stageIndex: 0 });
    const read = () => query(`SELECT jsonb_build_array(c.lease_id, r.status, r.stages_completed, r.finalize_state,
      (SELECT count(*) FROM race_results WHERE race_id=r.id)) FROM races r
      JOIN race_stage_claims c ON c.race_id=r.id AND c.stage_index=0 WHERE r.id='${raceId}'`);
    const args = { p_race_id: raceId, p_stage_index: 0, p_stage_number: 1, p_total_stages: 1,
      p_result_rows: [{ rider_id: id(3), rank: 1, result_type: "stage" }] };
    const commit = owner => owner.resultClient.rpc("apply_stage_result", args);
    await query("INSERT INTO races(id,stages,stages_completed,status) VALUES (" + literal(raceId) + ",1,0,'scheduled')");
    const a = await acquire();
    assert.equal(a.claimed, true);
    if (resume) {
      assert.equal((await commit(a)).data.lock_won, true);
      await a.checkpoint({ done: ["write"] });
    }
    await a.renew();
    const delayedDelete = a.client.from("race_stage_moments").delete().eq("moment_key", "current");
    const delayedInsert = a.client.from("race_stage_moments").insert({ moment_key: "stale" });
    const before = await read();
    await expire();
    const attempts = await Promise.all([acquire(), acquire()]);
    assert.equal(attempts.filter(x => x.claimed).length, 1);
    const b = attempts.find(x => x.claimed);
    assert.equal((await b.client.from("race_stage_moments").insert({ moment_key: "current" })).error, null);
    assert.equal((await delayedDelete).error?.code, "P9684");
    assert.equal((await delayedInsert).error?.code, "P9684");
    for (const table of ["board_profiles", "board_satisfaction_events"]) {
      assert.equal((await a.client.from(table).insert({ moment_key: "stale" })).error.code, "P9684");
      assert.equal((await b.client.from(table).insert({ moment_key: "current" })).error, null);
    }
    assert.deepEqual(await query("SELECT jsonb_agg(moment_key) FROM race_stage_moments"), ["current"]);
    assert.equal((await b.client.from("race_stage_moments").delete().eq("moment_key", "current")).error, null);
    const current = await read();
    assert.notEqual(current[0], before[0]);
    assert.deepEqual(current.slice(1), before.slice(1));
    t.diagnostic((resume ? "resume" : "start") + ": A expired, one concurrent takeover won");
    const rejectStale = async (old, expected) => {
      let dispatched = false;
      await assert.rejects(old.guardCallback(() => { dispatched = true; })(), lost);
      assert.equal(dispatched, false);
      await old.release();
      assert.deepEqual(await read(), expected);
      assert.equal((await acquire()).claimed, false);
      for (const attempt of [() => old.renew(), () => commit(old), () => old.checkpoint(null),
        () => old.checkpoint({ done: ["stale"] }), () => old.complete(1),
        () => old.cancel("cancel_race_without_field")({ now: new Date("2026-11-02T15:00:00Z") })]) {
        await assert.rejects(attempt(), lost);
        assert.deepEqual(await read(), expected);
      }
      assert.equal((await acquire()).claimed, false);
    };
    await rejectStale(a, current);
    if (!resume) assert.equal((await commit(b)).data.lock_won, true);
    await b.checkpoint({ done: ["write", "standings"] });
    const partial = await read();
    assert.deepEqual(partial.slice(1), ["scheduled", 1, { done: ["write", "standings"] }, 1]);
    await expire();
    const c = await acquire();
    assert.equal(c.claimed, true);
    const finalLease = await read();
    assert.notEqual(finalLease[0], partial[0]);
    assert.deepEqual(finalLease.slice(1), partial.slice(1));
    await rejectStale(a, finalLease);
    await rejectStale(b, finalLease);
    assert.equal(await c.guardCallback(x => x)("resumed"), "resumed");
    await query("UPDATE races SET stages=" + (resume ? "3" : "NULL") + " WHERE id=" + literal(raceId));
    await c.complete(1);
    await c.checkpoint(null);
    assert.deepEqual((await read()).slice(1), ["completed", 1, null, 1]);
    t.diagnostic("A and B fenced, C resumed, one result, completed, checkpoint cleared");
  }
});
