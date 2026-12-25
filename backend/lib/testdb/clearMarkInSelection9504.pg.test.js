// #9504: the "cleared" mark (race_entry_clears) is written by replace_manager_race_selections
// in the same transaction as the squad. These cases run against a real PostgreSQL, with
// several connections at once: PGlite has one connection and cannot show locks.
//
// Starts its own throwaway cluster. Run with CZ9504_PG_BIN (the folder with initdb and
// pg_ctl) and CZ9504_PG_PORT (a port, or "auto" for a free one the OS picks; CI uses auto so
// no fixed port can collide on the runner); skipped without them, and CZ9504_REQUIRE_NATIVE=1
// makes the skip an error. Never touches a real database. Fixed clock; all data synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { sanitizeForPglite } from "./sanitizeForPglite.js";
import { probeUnitBatchRpc } from "../raceEntryGenerator.js";

const bin = process.env.CZ9504_PG_BIN;
const portSetting = process.env.CZ9504_PG_PORT;
if (process.env.CZ9504_REQUIRE_NATIVE === "1") assert.ok(bin && portSetting, "CZ9504_PG_BIN and CZ9504_PG_PORT are required");

// Port 0 lets the OS hand out a port that is free right now; it is released before Postgres binds it.
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const DATABASE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../database");
const MIGRATION = "2026-12-17-9504-clear-mark-in-selection-rpc.sql";
const FN = "public.replace_manager_race_selections(uuid,jsonb,jsonb,timestamptz)";

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = id(1), SEASON = id(4), RIDER = id(2), OTHER = id(3);
const A = id(10), B = id(11), C = id(12);
const NOW = "2026-12-17T10:00:00.000Z";
const LATER = "2026-12-17T10:05:00.000Z";

// Same prerequisite chain as managerSelectionRejoin.integration.test.js (#7153).
const BASE_DDL = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; -- som Supabase
CREATE TABLE teams (id UUID PRIMARY KEY);
CREATE TABLE races (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status TEXT NOT NULL DEFAULT 'scheduled',
  stages_completed INTEGER NOT NULL DEFAULT 0,
  league_division_id INTEGER,
  season_id UUID NOT NULL DEFAULT gen_random_uuid()
);
CREATE TABLE race_stage_schedule (
  race_id UUID REFERENCES races(id) ON DELETE CASCADE,
  game_day INTEGER,
  stage_number INTEGER DEFAULT 1,
  scheduled_at TIMESTAMPTZ
);
CREATE TABLE race_withdrawals (race_id UUID, team_id UUID, withdrawn_reason TEXT);
CREATE TABLE race_entries (
  race_id UUID NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL,
  team_id UUID,
  binding_span int4range,
  race_role TEXT NOT NULL DEFAULT 'helper',
  is_auto_filled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (race_id, rider_id)
);
`;
const PREREQUISITES = [
  "2026-08-24-4173-rider-binding-per-game-day.sql",
  "2026-08-24-4191-race-entry-days-diff-rebuild.sql",
  "2026-08-25-4217-spaend-binding.sql",
  "2026-08-27-1146-selection-bulk-rpc.sql",
  "2026-08-27-4283-selection-guard-spaend.sql",
  "2026-08-31-4534-selection-frozen-both-directions.sql",
  "2026-09-23-5246-late-fill-log.sql",
];
const raw = (name) => readFileSync(join(DATABASE_DIR, name), "utf8");

// On failure the message carries the tool's own output and the end of the server log, so a
// CI run shows why the cluster would not start (the log file is gone with the runner).
function run(name, args, logFile) {
  const res = spawnSync(join(bin, name), args, { encoding: "utf8", timeout: 60_000 });
  if (res.status === 0) return;
  let log = "";
  try { log = logFile ? readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n") : ""; } catch { /* no log yet */ }
  assert.fail([res.error?.message ?? `${name} ${args.at(-1)} exited ${res.status}`,
    res.stdout, res.stderr, log && `server log:\n${log}`].filter(Boolean).join("\n"));
}

test("#9504 PG: the cleared mark follows the squad in one transaction", { skip: !bin || !portSetting }, async (t) => {
  const port = portSetting === "auto" ? await freePort() : Number(portSetting);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536, `CZ9504_PG_PORT must be a port or "auto", got ${portSetting}`);
  const data = join(mkdtempSync(join(tmpdir(), "cz9504-")), "data");
  run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale"]);
  const serverLog = join(data, "server.log");
  let started = false;
  const open = [];
  async function connect(database) {
    const c = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database, ssl: false });
    await c.connect();
    c.on("error", () => {});
    open.push(c);
    return c;
  }
  t.after(async () => {
    await Promise.allSettled(open.map((c) => c.end()));
    if (started) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"], serverLog);
  });
  // Same server flags as the #9258 PG17 step that starts fine on the CI runner.
  run("pg_ctl", ["-D", data, "-l", serverLog, "-o",
    `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c max_connections=60`, "-w", "start"], serverLog);
  started = true;

  const admin = await connect("postgres");
  const version = (await admin.query("SHOW server_version_num")).rows[0].server_version_num;
  // Prod er PostgreSQL 17; CI kraever den (CZ9504_REQUIRE_NATIVE=1). Lokalt er 16+ nok.
  const min = process.env.CZ9504_REQUIRE_NATIVE === "1" ? 170000 : 160000;
  assert.ok(Number(version) >= min, `PostgreSQL ${min / 10000}+ expected, got ${version}`);
  await admin.query("CREATE DATABASE base");
  const base = await connect("base");
  await base.query(BASE_DDL);
  const span = raw("2026-08-21-4075-monument-normal-gameday.sql").match(/CREATE OR REPLACE FUNCTION public\.race_entries_binding_span[\s\S]*?\$\$;/i)[0];
  await base.query(span);
  for (const name of PREREQUISITES) await base.query(sanitizeForPglite(raw(name)));
  await base.query(raw("2026-08-18-3420-race-entries-rider-day-invariant.sql").match(/create trigger trg_race_withdrawals_resync_binding[\s\S]*?;/i)[0]);
  await base.query(raw("2026-07-17-race-entry-clears.sql"));
  await base.query(raw("2026-10-28-7153-manager-selection-rejoin.sql"));
  // The live version today; the migration under test is applied per case below.
  await base.query(`INSERT INTO teams VALUES ('${TEAM}');
    INSERT INTO races (id, season_id) VALUES ('${A}', '${SEASON}'), ('${B}', '${SEASON}'), ('${C}', '${SEASON}');
    INSERT INTO race_stage_schedule (race_id, game_day, scheduled_at)
      VALUES ('${A}', 3, '2026-12-18T10:00:00Z'), ('${B}', 5, '2026-12-20T10:00:00Z'), ('${C}', 5, '2026-12-20T10:00:00Z');
    -- Som Supabase: service_role har tabelrettigheder; funktionen er SECURITY INVOKER.
    GRANT USAGE ON SCHEMA public TO service_role, authenticated, anon;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;`);
  await base.end();

  let seq = 0;
  /** A fresh copy of the base with the migration applied twice, and `n` connections to it. */
  async function sessions(n, { migrate = true } = {}) {
    const name = `t${seq += 1}`;
    await admin.query(`CREATE DATABASE ${name} TEMPLATE base`);
    const dbs = await Promise.all(Array.from({ length: n }, () => connect(name)));
    if (migrate) {
      await dbs[0].query(raw(MIGRATION));
      await dbs[0].query(raw(MIGRATION));
    }
    return dbs;
  }
  const change = (race, riders, extra = {}) => ({ race_id: race, rider_ids: riders, roles: riders.map(() => "helper"), ...extra });
  const SAVE = `SELECT ${FN.replace(/\(.*/, "")}($1::uuid, $2::jsonb, '[]'::jsonb, $3::timestamptz)`;
  const save = (db, changes, now = NOW) => db.query(SAVE, [TEAM, JSON.stringify(changes), now]);
  const state = async (db, race = A) => ({
    riders: (await db.query("SELECT rider_id FROM race_entries WHERE race_id = $1 AND team_id = $2 ORDER BY rider_id", [race, TEAM])).rows.map((r) => r.rider_id),
    mark: (await db.query("SELECT cleared_at FROM race_entry_clears WHERE race_id = $1 AND team_id = $2", [race, TEAM])).rows[0]?.cleared_at?.toISOString() ?? null,
  });
  /** Start a query on `db`, and wait until another connection blocks it. */
  async function startBlocked(watch, db, sql, params) {
    let settled = false;
    const done = db.query(sql, params).then((value) => ({ value }), (error) => ({ error })).finally(() => { settled = true; });
    for (;;) {
      if ((await watch.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [db.processID])).rows[0].n > 0) return done;
      assert.equal(settled, false, "it should have waited for the other transaction");
    }
  }

  await t.test("the migration keeps signature, owner rights and body for callers without the field", async () => {
    const [db] = await sessions(1);
    const fn = (await db.query(`SELECT pg_get_function_identity_arguments('${FN}'::regprocedure) AS args,
      pg_get_function_result('${FN}'::regprocedure) AS result,
      has_function_privilege('anon', '${FN}', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', '${FN}', 'EXECUTE') AS authed,
      has_function_privilege('service_role', '${FN}', 'EXECUTE') AS service,
      (SELECT count(*)::int FROM pg_proc WHERE proname = 'replace_manager_race_selections') AS overloads`)).rows[0];
    assert.deepEqual(fn, {
      args: "p_team_id uuid, p_changes jsonb, p_auto_releases jsonb, p_now timestamp with time zone",
      result: "void", anon: false, authed: false, service: true, overloads: 1,
    });
    // The only change to the body is the #9504 block.
    const strip = (s) => s.replace(/\s+/g, " ").trim();
    const body = (await db.query(`SELECT prosrc FROM pg_proc WHERE oid = '${FN}'::regprocedure`)).rows[0].prosrc;
    const block = raw(MIGRATION).match(/ {4}-- #9504:[\s\S]*?-- Empty without the flag[^\n]*\n/)[0];
    assert.ok(body.includes(block));
    const old = raw("2026-10-28-7153-manager-selection-rejoin.sql").match(/\$function\$([\s\S]*)\$function\$/)[1];
    assert.equal(strip(body.replace(block, "")), strip(old));
  });

  await t.test("cleared: true on an empty squad sets the mark at p_now; riders remove it", async () => {
    const [db] = await sessions(1);
    await save(db, [change(A, [RIDER])]);
    await save(db, [change(A, [], { cleared: true })]);
    assert.deepEqual(await state(db), { riders: [], mark: NOW });
    await save(db, [change(A, [], { cleared: true })], LATER);
    assert.deepEqual(await state(db), { riders: [], mark: LATER });
    await save(db, [change(A, [RIDER])]);
    assert.deepEqual(await state(db), { riders: [RIDER], mark: null });
  });

  await t.test("empty without the flag leaves the mark as it is (old page, other callers)", async () => {
    const [db] = await sessions(1);
    await save(db, [change(A, [])]);
    assert.deepEqual(await state(db), { riders: [], mark: null });
    await save(db, [change(A, [], { cleared: true })]);
    await save(db, [change(A, [], { cleared: false })], LATER);
    assert.deepEqual(await state(db), { riders: [], mark: NOW });
    await save(db, [change(A, [])], LATER);
    assert.deepEqual(await state(db), { riders: [], mark: NOW });
  });

  await t.test("a rejected save leaves no new mark and keeps the old one (was: partial write)", async () => {
    const [db] = await sessions(1);
    await db.query("UPDATE races SET stages_completed = 1 WHERE id = $1", [B]);
    // A is cleared in the same bulk as a started race B: everything rolls back.
    await assert.rejects(save(db, [change(A, [], { cleared: true }), change(B, [])]), /selection_race_started/);
    assert.deepEqual(await state(db), { riders: [], mark: null });
    await save(db, [change(A, [], { cleared: true })]);
    await assert.rejects(save(db, [change(A, [RIDER]), change(B, [])], LATER), /selection_race_started/);
    assert.deepEqual(await state(db), { riders: [], mark: NOW });
  });

  await t.test("without the migration, cleared is ignored (the app's own mark is still needed in step 1)", async () => {
    const [db] = await sessions(1, { migrate: false });
    await save(db, [change(A, [], { cleared: true })]);
    assert.deepEqual(await state(db), { riders: [], mark: null });
  });

  await t.test("two tabs at once: the second save is refused while the first holds the team lock", async () => {
    const [tabA, tabB] = await sessions(2);
    await tabA.query("BEGIN");
    await save(tabA, [change(A, [RIDER])]);
    // B does not wait (pg_try_advisory_xact_lock) and writes nothing.
    await assert.rejects(save(tabB, [change(A, [], { cleared: true })]), /selection_save_busy/);
    await tabA.query("COMMIT");
    assert.deepEqual(await state(tabB), { riders: [RIDER], mark: null });
    // B's retry lands after A: empty and marked, never empty without the mark.
    await save(tabB, [change(A, [], { cleared: true })], LATER);
    assert.deepEqual(await state(tabA), { riders: [], mark: LATER });
  });

  await t.test("two tabs at once, either order: squad and mark always agree", async () => {
    for (const order of [["clear", "riders"], ["riders", "clear"]]) {
      const [tabA, tabB] = await sessions(2);
      await save(tabA, [change(A, [OTHER])]);
      const write = { clear: [change(A, [], { cleared: true })], riders: [change(A, [RIDER])] };
      const [first, second] = order;
      await tabA.query("BEGIN");
      await save(tabA, write[first]);
      const busy = save(tabB, write[second]);
      await assert.rejects(busy, /selection_save_busy/);
      await tabA.query("COMMIT");
      await save(tabB, write[second], LATER);
      const final = await state(tabA);
      if (second === "clear") assert.deepEqual(final, { riders: [], mark: LATER }, order.join(" then "));
      else assert.deepEqual(final, { riders: [RIDER], mark: null }, order.join(" then "));
    }
  });

  await t.test("a clear that rolls back takes its mark with it", async () => {
    const [tabA, tabB] = await sessions(2);
    await save(tabA, [change(A, [RIDER])]);
    await tabA.query("BEGIN");
    await save(tabA, [change(A, [], { cleared: true })]);
    // Not visible to another connection before commit.
    assert.deepEqual(await state(tabB), { riders: [RIDER], mark: null });
    await tabA.query("ROLLBACK");
    assert.deepEqual(await state(tabB), { riders: [RIDER], mark: null });
  });

  await t.test("a race-state change holding the race row: the save fails fast and writes no mark", async () => {
    const [tabA, other] = await sessions(2);
    await other.query("BEGIN");
    await other.query("SELECT 1 FROM races WHERE id = $1 FOR UPDATE", [A]);
    await assert.rejects(save(tabA, [change(A, [], { cleared: true })]), /selection_save_busy/);
    await other.query("ROLLBACK");
    assert.deepEqual(await state(tabA), { riders: [], mark: null });
  });

  await t.test("as service_role (as the backend calls it): works; authenticated and anon may not call it", async () => {
    const [db] = await sessions(1);
    await db.query("SET ROLE service_role");
    await save(db, [change(A, [], { cleared: true })]);
    assert.deepEqual(await state(db), { riders: [], mark: NOW });
    await save(db, [change(A, [RIDER])], LATER);
    assert.deepEqual(await state(db), { riders: [RIDER], mark: null });
    for (const role of ["authenticated", "anon"]) {
      await db.query(`SET ROLE ${role}`);
      await assert.rejects(save(db, [change(A, [], { cleared: true })]), /permission denied for function/, role);
    }
    await db.query("RESET ROLE");
    assert.deepEqual(await state(db), { riders: [RIDER], mark: null });
  });

  await t.test("a late failure after the first mark write rolls the mark back", async () => {
    const [db] = await sessions(1);
    await db.query("SET ROLE service_role");
    await save(db, [change(A, [RIDER])]);
    // In the replace loop: A is cleared and marked first, then B is found closed.
    await db.query("RESET ROLE");
    await db.query("UPDATE races SET status = 'cancelled' WHERE id = $1", [B]);
    await db.query("SET ROLE service_role");
    await assert.rejects(save(db, [change(A, [], { cleared: true }), change(B, [OTHER])]), /selection_race_not_open/);
    assert.deepEqual(await state(db), { riders: [RIDER], mark: null });
    // At the very end: the deferred double-booking check fails after every mark is written.
    await db.query("RESET ROLE");
    await db.query("UPDATE races SET status = 'scheduled' WHERE id = $1", [B]);
    await db.query("SET ROLE service_role");
    await assert.rejects(save(db, [change(A, [], { cleared: true }), change(C, [OTHER]), change(B, [OTHER])]), /selection_rider_bound/);
    assert.deepEqual(await state(db), { riders: [RIDER], mark: null });
  });

  await t.test("the migration gives up after lock_timeout instead of queueing behind a lock", async () => {
    const [deploy, holder, watch] = await sessions(3, { migrate: false });
    await holder.query("BEGIN");
    await holder.query(raw("2026-10-28-7153-manager-selection-rejoin.sql").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));
    const started = performance.now(); // monotont ur (regel 16)
    const result = await startBlocked(watch, deploy, raw(MIGRATION));
    assert.match(result.error?.message ?? "", /lock timeout/);
    const waited = performance.now() - started;
    assert.ok(waited >= 2500 && waited < 10_000, `waited ${waited} ms`);
    await deploy.query("ROLLBACK");
    await holder.query("ROLLBACK");
    // Nothing was half applied: the old function still ignores the flag.
    await save(deploy, [change(A, [], { cleared: true })]);
    assert.deepEqual(await state(deploy), { riders: [], mark: null });
    // Without the competing lock the same file goes through.
    await deploy.query(raw(MIGRATION));
    await save(deploy, [change(A, [], { cleared: true })], LATER);
    assert.deepEqual(await state(deploy), { riders: [], mark: LATER });
  });

  // #9504, review round 2: the assistant's write RPC checks the mark again under the team lock.
  const BATCH_MIGRATION = "2026-12-18-9504-clear-mark-in-unit-batch.sql";
  const BATCH_FN = "public.apply_race_entry_unit_batch(uuid,jsonb)";
  const unit = (race, rider) => ({ race_id: race, vacate: [], deletes: [], inserts: [{ rider_id: rider, race_role: "helper" }], promotions: [] });
  const batch = (db, units) => db.query("SELECT public.apply_race_entry_unit_batch($1::uuid, $2::jsonb) AS r", [TEAM, JSON.stringify(units)])
    .then((res) => res.rows[0].r);
  async function batchSessions(n, { migrate = true } = {}) {
    const dbs = await sessions(n);
    if (migrate) {
      await dbs[0].query(raw(BATCH_MIGRATION));
      await dbs[0].query(raw(BATCH_MIGRATION));
    }
    return dbs;
  }

  await t.test("unit batch: signature, rights and body are unchanged apart from the #9504 check", async () => {
    const [before] = await batchSessions(1, { migrate: false });
    const facts = (db) => db.query(`SELECT pg_get_function_identity_arguments('${BATCH_FN}'::regprocedure) AS args,
      pg_get_function_result('${BATCH_FN}'::regprocedure) AS result, p.prosecdef AS definer, p.proconfig AS config,
      has_function_privilege('anon', '${BATCH_FN}', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', '${BATCH_FN}', 'EXECUTE') AS authed,
      has_function_privilege('service_role', '${BATCH_FN}', 'EXECUTE') AS service,
      (SELECT count(*)::int FROM pg_proc WHERE proname = 'apply_race_entry_unit_batch') AS overloads
      FROM pg_proc p WHERE p.oid = '${BATCH_FN}'::regprocedure`).then((res) => res.rows[0]);
    const old = await facts(before);
    const [db] = await batchSessions(1);
    assert.deepEqual(await facts(db), old);
    const strip = (x) => x.replace(/\s+/g, " ").trim();
    const body = (await db.query(`SELECT prosrc FROM pg_proc WHERE oid = '${BATCH_FN}'::regprocedure`)).rows[0].prosrc;
    const src = raw(BATCH_MIGRATION);
    const added = [
      src.match(/\n {2}-- #9504: has the manager[\s\S]*?-- end #9504\n/)[0],
      src.match(/ {4}-- #9504: skip units[\s\S]*?end if;\n/)[0],
      "  v_skipped_cleared uuid[] := '{}'::uuid[];\n  v_skipped_moves uuid[] := '{}'::uuid[];\n  v_skip uuid[];\n  v_skip_riders uuid[];\n  v_new uuid[];\n",
      ",\n    'skipped_cleared', to_jsonb(v_skipped_cleared),\n    'skipped_moves', to_jsonb(v_skipped_moves)",
    ];
    for (const piece of added) assert.ok(body.includes(piece), piece);
    const base = raw("2026-09-23-5246-late-fill-log.sql").match(/\$batch\$([\s\S]*)\$batch\$/)[1];
    assert.equal(strip(added.reduce((b, piece) => b.replace(piece, ""), body)), strip(base));
  });

  await t.test("unit batch: a cleared race is skipped and reported; other units are still written", async () => {
    const [db] = await batchSessions(1);
    await save(db, [change(A, [], { cleared: true })]);
    const result = await batch(db, [unit(A, RIDER), unit(B, OTHER)]);
    assert.deepEqual(result, { inserted: 1, removed: 0, role_updated: 0, skipped_cleared: [A], skipped_moves: [] });
    assert.deepEqual(await state(db, A), { riders: [], mark: NOW });
    assert.deepEqual((await state(db, B)).riders, [OTHER]);
  });

  await t.test("unit batch: a manual rider overrides a stale mark (same rule as the assistant, #2599)", async () => {
    const [db] = await batchSessions(1);
    await db.query("INSERT INTO race_entry_clears (race_id, team_id, cleared_at) VALUES ($1, $2, $3)", [A, TEAM, NOW]);
    await db.query("INSERT INTO race_entries (race_id, rider_id, team_id, is_auto_filled) VALUES ($1, $2, $3, false)", [A, OTHER, TEAM]);
    const result = await batch(db, [unit(A, RIDER)]);
    assert.deepEqual(result, { inserted: 1, removed: 0, role_updated: 0, skipped_cleared: [], skipped_moves: [] });
  });

  // #9504, review round 4: a move into a cleared race must not take the rider out of the source race.
  const move = (race, { del = [], ins = [] }) => ({
    race_id: race, vacate: [], deletes: del, inserts: ins.map((r) => ({ rider_id: r, race_role: "helper" })), promotions: [],
  });
  const seedAuto = (db, race, rider) =>
    db.query("INSERT INTO race_entries (race_id, rider_id, team_id, is_auto_filled) VALUES ($1, $2, $3, true)", [race, rider, TEAM]);

  // #9667: use the real role indexes, the selection and stage-role tables and both RPC versions.
  const rescueMigration = "2026-12-24-9667-batch-rescue-role.sql";
  async function rescueSessions(n, migrate = true) {
    const clients = await batchSessions(n);
    const db = clients[0];
    await db.query(raw("2026-06-12-race-entries-roles.sql"));
    await db.query(raw("2026-12-21-9667-start-rescue-role.sql"));
    await db.query("CREATE TABLE riders(id uuid PRIMARY KEY)");
    await db.query(raw("2026-07-12-race-v3-s1-work-cost.sql").match(/CREATE TABLE IF NOT EXISTS public\.race_stage_roles\s*\([\s\S]*?\n\);/)[0]);
    if (migrate) {
      await db.query(raw(rescueMigration));
      await db.query(raw(rescueMigration));
    }
    return clients;
  }
  const seedRescue = (db, race, rider, role = "captain") => db.query(
    "INSERT INTO race_entries(race_id,team_id,rider_id,race_role,is_auto_filled,auto_filled_source,start_rescue_role) VALUES($1,$2,$3,'helper',true,'start_rescue',$4)",
    [race, TEAM, rider, role]);
  const lineup = async db => (await db.query("SELECT race_id,rider_id,race_role,start_rescue_role,is_auto_filled FROM race_entries ORDER BY race_id,rider_id")).rows;
  const promote = (rider, role) => ({ rider_id: rider, race_role: role });
  const switchUnits = role => [move(C, { ins: [OTHER] }), { ...move(B, { del: [OTHER] }), promotions: [promote(RIDER, role)] }];

  await t.test("#9667 old batch rejects a promotion and rolls back the paired move", async () => {
    const [db] = await rescueSessions(1, false);
    await seedRescue(db, B, RIDER);
    await seedAuto(db, B, OTHER);
    const before = await lineup(db);
    await assert.rejects(batch(db, switchUnits("captain")), { code: "23514", constraint: "race_entries_start_rescue_role_check" });
    assert.deepEqual(await lineup(db), before);
  });

  await t.test("#9667 interruption, concurrent retry and replay keep one move and one promotion", async () => {
    const [first, retry, watch] = await rescueSessions(3);
    await seedRescue(first, B, RIDER);
    await seedAuto(first, B, OTHER);
    await seedRescue(first, A, id(7), "sprint_captain");
    const before = await lineup(watch);
    const units = switchUnits("captain");
    await first.query("BEGIN");
    await batch(first, units);
    assert.deepEqual(await lineup(watch), before);
    await first.query("ROLLBACK");
    assert.deepEqual(await lineup(watch), before);
    await first.query("BEGIN");
    await batch(first, units);
    const pending = batch(retry, units).then(value => ({ value }), error => ({ error }));
    try {
      const deadline = performance.now() + 5000;
      while (!(await watch.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [retry.processID])).rows[0].n) {
        assert.ok(performance.now() < deadline, "retry should wait for the team lock");
      }
      assert.deepEqual(await lineup(watch), before);
    } finally {
      await first.query("COMMIT");
    }
    const result = await pending;
    assert.ifError(result.error);
    assert.equal(result.value.inserted, 0);
    assert.equal(result.value.removed, 0);
    const after = await lineup(watch);
    assert.deepEqual(after, [before[0], { ...before[1], race_role: "captain", start_rescue_role: null },
      { ...before[2], race_id: C }]);
    await batch(retry, units);
    assert.deepEqual(await lineup(watch), after);
  });

  for (const role of ["helper", "sprint_captain"]) await t.test("#9667 a moved substitute becomes " + role + " without changing manager choices", async () => {
    const [db] = await rescueSessions(1);
    await seedRescue(db, B, RIDER);
    await db.query("INSERT INTO riders VALUES ($1),($2)", [OTHER, id(8)]);
    await db.query("INSERT INTO race_entries (race_id,team_id,rider_id,race_role) VALUES ($1,$2,$3,'captain'),($4,$2,$5,'captain')", [B, TEAM, OTHER, C, id(8)]);
    await db.query("INSERT INTO race_stage_roles(race_id,stage_number,rider_id,race_role) VALUES ($1,1,$2,'captain'),($3,1,$4,'captain')", [B, OTHER, C, id(8)]);
    const orders = async () => (await db.query("SELECT * FROM race_stage_roles ORDER BY race_id")).rows;
    const original = await orders();
    const before = await lineup(db);
    const units = [{ ...move(C, {}), inserts: [promote(RIDER, role)] }, { ...move(B, { del: [RIDER] }), promotions: [promote(OTHER, "helper")] }];
    await batch(db, units);
    await batch(db, units);
    const after = await lineup(db);
    assert.deepEqual(after.filter(e => !e.is_auto_filled), before.filter(e => !e.is_auto_filled));
    assert.deepEqual(after.filter(e => e.rider_id === RIDER), [{ ...before[0], race_id: C, race_role: role, start_rescue_role: null }]);
    assert.deepEqual(await orders(), original);
  });

  await t.test("#9667 a new role on the spot retires only that rider's start role, also when the role is helper", async () => {
    const [db] = await rescueSessions(1);
    await seedRescue(db, B, RIDER);
    await seedRescue(db, B, id(7), "sprint_captain");
    const before = await lineup(db);
    await batch(db, [{ ...move(B, {}), promotions: [promote(RIDER, "helper")] }]);
    assert.deepEqual(await lineup(db), before.map(e => e.rider_id === RIDER ? { ...e, start_rescue_role: null } : e));
  });

  await t.test("#9667 a manager captain prevents a conflicting automatic promotion and the paired move", async () => {
    const [db] = await rescueSessions(1);
    await seedRescue(db, B, RIDER);
    await seedAuto(db, B, OTHER);
    await db.query("INSERT INTO race_entries (race_id,team_id,rider_id,race_role) VALUES ($1,$2,$3,'captain')", [B, TEAM, id(8)]);
    const before = await lineup(db);
    await assert.rejects(batch(db, switchUnits("captain")), { code: "23505" });
    assert.deepEqual(await lineup(db), before);
  });

  await t.test("unit batch: a move into a cleared race is rejected whole; the rider stays in the source race", async () => {
    const [db] = await batchSessions(1);
    await save(db, [change(A, [], { cleared: true })]);
    await seedAuto(db, B, RIDER);
    await seedAuto(db, C, OTHER);
    // B -> A moves RIDER (A is cleared); C -> B moves OTHER (B is now skipped): a chain.
    const result = await batch(db, [move(A, { ins: [RIDER] }), move(B, { del: [RIDER], ins: [OTHER] }), move(C, { del: [OTHER] })]);
    assert.deepEqual(result, { inserted: 0, removed: 0, role_updated: 0, skipped_cleared: [A], skipped_moves: [B, C].sort() });
    assert.deepEqual((await state(db, A)).riders, []);
    assert.deepEqual((await state(db, B)).riders, [RIDER]);
    assert.deepEqual((await state(db, C)).riders, [OTHER]);
  });

  await t.test("unit batch: the same move into a race that is not cleared is written", async () => {
    const [db] = await batchSessions(1);
    await seedAuto(db, B, RIDER);
    const result = await batch(db, [move(A, { ins: [RIDER] }), move(B, { del: [RIDER] })]);
    assert.deepEqual(result, { inserted: 1, removed: 1, role_updated: 0, skipped_cleared: [], skipped_moves: [] });
    assert.deepEqual((await state(db, A)).riders, [RIDER]);
    assert.deepEqual((await state(db, B)).riders, []);
  });

  await t.test("unit batch: a clear that commits while the batch waits for the team lock keeps the race empty", async () => {
    for (const migrate of [true, false]) {
      const [tab, tick, watch] = await batchSessions(3, { migrate });
      // The assistant read the marks before this point: none. The manager clears and saves.
      await tab.query("BEGIN");
      await save(tab, [change(A, [], { cleared: true })]);
      // The tick's batch starts now and waits for the team lock the save holds.
      let settled = false;
      const pending = batch(tick, [unit(A, RIDER)]).then((value) => ({ value }), (error) => ({ error })).finally(() => { settled = true; });
      while ((await watch.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [tick.processID])).rows[0].n === 0) {
        assert.equal(settled, false, "the batch should wait for the save's team lock");
      }
      await tab.query("COMMIT");
      const done = await pending;
      assert.equal(done.error, undefined, done.error?.message);
      assert.deepEqual(done.value.skipped_cleared ?? [], migrate ? [A] : []);
      const final = await state(watch, A);
      // Without the migration the old body writes the rider after the clear (the bug).
      assert.deepEqual(final, migrate ? { riders: [], mark: NOW } : { riders: [RIDER], mark: NOW }, migrate ? "with the migration" : "without it");
    }
  });

  // #9506, check 6: the backend deploys before auto-migrate applies this migration. The generator
  // probes the RPC with an empty batch and writes no new riders until the new version answers.
  await t.test("unit batch: the version probe tells the old RPC from the new one", async () => {
    for (const migrate of [false, true]) {
      const [db] = await batchSessions(1, { migrate });
      const client = {
        rpc: (name, params) => db.query(`SELECT public.${name}($1::uuid, $2::jsonb) AS r`, [params.p_team_id, JSON.stringify(params.p_units)])
          .then((res) => ({ data: res.rows[0].r, error: null }), (e) => ({ data: null, error: { code: e.code, message: e.message } })),
      };
      const probe = await probeUnitBatchRpc(client);
      if (migrate) assert.equal(probe, null, "the new RPC passes the probe");
      else {
        assert.ok(probe?.teamLockUnavailable, "the old RPC fails the probe");
        assert.match(probe.message, /migration pending/);
      }
      assert.equal((await db.query("SELECT count(*)::int AS n FROM race_entries")).rows[0].n, 0, "the probe writes nothing");
    }
  });
});
