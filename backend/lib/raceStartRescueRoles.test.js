// #9667: use the real partial indexes and stage write, even on the lightweight CI path.
// Set CZ_RESCUE_PG17_PORT and CZ_RESCUE_PSQL only for a fresh local PG17 cluster.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { effectiveStartRoles, startRescueRows } from "./raceStartRescueRoles.js";

const migration = path => readFile(new URL("../../database/" + path, import.meta.url), "utf8");
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const race = id(100);
const row = (n, team, role, auto = false) => ({
  race_id: race, rider_id: id(n), team_id: id(team), race_role: role,
  is_auto_filled: auto, auto_filled_source: auto ? "start_rescue" : null,
});
const insert = rows => "INSERT INTO race_entries SELECT * FROM jsonb_populate_recordset(NULL::race_entries, '" +
  JSON.stringify(rows).replaceAll("'", "''") + "'::jsonb)";
const entries = "SELECT jsonb_agg(to_jsonb(e) ORDER BY rider_id) FROM race_entries e";

async function database(t) {
  const port = process.env.CZ_RESCUE_PG17_PORT;
  if (!port) {
    const db = new PGlite();
    t.after(() => db.close());
    return async sql => {
      const results = await db.exec(sql);
      const value = results.flatMap(r => r.rows).map(r => Object.values(r)[0]).at(-1);
      return value;
    };
  }
  assert.match(port, /^\d+$/);
  const query = async sql => {
    const { stdout } = await promisify(execFile)(process.env.CZ_RESCUE_PSQL,
      ["-X", "-qAt", "-w", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres",
        "-h", "127.0.0.1", "-p", port, "-c", sql], { windowsHide: true });
    if (stdout.trim()) return JSON.parse(stdout.trim().split("\n").at(-1));
  };
  assert.equal(await query("SELECT current_setting('server_version_num')::int / 10000"), 17);
  assert.equal(await query("SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace"), 0);
  return query;
}

test("#9667: original selection, abort, reload and concurrent stage commit", async t => {
  const query = await database(t);
  const roles = await migration("2026-06-12-race-entries-roles.sql");
  const schema = process.env.CZ_RESCUE_SCHEMA_DIR
    ? await readFile(new URL("2026-12-21-9667-start-rescue-role.sql", process.env.CZ_RESCUE_SCHEMA_DIR), "utf8")
    : await migration("2026-12-21-9667-start-rescue-role.sql");
  const results = await migration("2026-10-05-6185-race-results-breakaway-dropped.sql");
  const stageWrite = results.match(/CREATE OR REPLACE FUNCTION public\.apply_stage_result\([\s\S]*?\$function\$;/)[0];
  await query(`CREATE TABLE race_entries(race_id uuid, rider_id uuid, team_id uuid,
    is_auto_filled boolean, auto_filled_source text, PRIMARY KEY(race_id,rider_id));
    ${roles}
    ${schema}
    ${schema}
    CREATE TABLE races(id uuid PRIMARY KEY, stages_completed int, scheduled_at timestamptz);
    INSERT INTO races VALUES ('${race}',0,'2026-10-28T15:00:00Z');
    CREATE TABLE race_results(race_id uuid, rider_id uuid, rider_name text, team_id uuid, team_name text,
      result_type text, rank int, stage_number int, finish_time text, prize_money bigint, points_earned int,
      in_breakaway boolean, breakaway_caught boolean, breakaway_dropped boolean, sprint_points int,
      kom_points int, bonus_seconds int);
    ${stageWrite}`);
  const injured = [row(1, 21, "captain"), row(2, 21, "sprint_captain")];
  const selected = [...injured, row(3, 22, "captain")];
  await query(insert(selected));
  const original = await query(entries);
  const picks = [row(4, 21, "captain", true), row(5, 21, "sprint_captain", true), row(6, 22, "helper", true)];
  await assert.rejects(query(insert(picks)), /uq_race_entries_captain/);
  const write = insert(startRescueRows(picks, injured));
  await query("BEGIN; " + write + "; ROLLBACK;");
  assert.deepEqual(await query(entries), original);
  const attempts = await Promise.allSettled([query(write), query(write)]);
  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.match(attempts.find(x => x.status === "rejected").reason.message, /duplicate key/);
  const stored = await query(entries);
  assert.equal(stored.length, 6);
  assert.deepEqual(stored.slice(0, 3), original);
  const fit = stored.slice(2);
  assert.deepEqual([...effectiveStartRoles(fit).values()], ["captain", "captain", "sprint_captain", "helper"]);
  assert.equal(effectiveStartRoles(stored).get(id(4)), "helper");
  const ids = fit.map(e => e.rider_id);
  assert.equal(effectiveStartRoles(stored, ids).get(id(4)), "captain");
  // A second interruption can disqualify the first substitute too. Its
  // historical role must not block a later valid pick or the other team.
  const next = [row(7, 21, "captain", true), row(8, 22, "helper", true)];
  await query("BEGIN; " + insert(startRescueRows(next, injured)) + "; COMMIT;");
  const retried = await query(entries);
  assert.equal(retried.length, 8);
  assert.deepEqual(retried.slice(0, 6), stored);
  const retryField = retried.filter(e => ![id(1), id(2), id(4)].includes(e.rider_id));
  assert.equal(effectiveStartRoles(retryField).get(id(7)), "captain");
  assert.equal(effectiveStartRoles(retryField).get(id(8)), "helper");
  assert.equal(effectiveStartRoles(retried.slice(2)).get(id(7)), "helper");
  const payload = JSON.stringify(retryField.map(({ rider_id, team_id }, i) => ({ rider_id, team_id, rank: i+1, result_type: "stage" })));
  const start = `SELECT apply_stage_result('${race}',0,1,1,'${payload}'::jsonb)`;
  const starts = await Promise.all([query(start), query(start)]);
  assert.deepEqual(starts.map(x => x.rows_imported).sort(), [0, retryField.length]);
  assert.equal((await query(start)).lock_won, false);
  assert.equal(await query("SELECT count(DISTINCT rider_id) FROM race_results"), retryField.length);
  assert.equal(await query("SELECT count(*) FROM race_results"), retryField.length);
  assert.equal(await query("SELECT count(*) FROM races WHERE stages_completed=1 AND scheduled_at='2026-10-28T15:00:00Z'"), 1);
  assert.deepEqual(await query(entries), retried);
});
