// #7136: a manager can sign up while the season change is taking stopped teams out. The sweep, the
// migration and the locks are the real ones; teams, managers and staff are made up. Runs on PGlite, and
// with CZ_TEST_PG_BIN on PostgreSQL 17, where two connections meet each other's locks.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runParkingSweep } from "./managerParking.js";
import { NATIVE, openTestDb } from "./testdb/openTestDb.ts";
import { pgSupabase } from "./testdb/pgSupabase.ts";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const NOW = new Date("2099-01-23T18:00:00Z");
const LONG_AGO = "2098-10-01T00:00:00Z", SIGNED = "2099-01-23T18:00:01Z";
const SEASON = id(906);
const GONE = id(1), STOPPING = id(2), ACTIVE = id(3), PAUSED = id(4), BACK = id(5), TEST_TEAM = id(6);
const MIGRATION = new URL("../../database/2026-12-31-7136-parked-staff.sql", import.meta.url);

async function setup(t) {
  const { db, connect } = await openTestDb(t);
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL);
    CREATE TABLE users (id uuid PRIMARY KEY, last_seen timestamptz);
    CREATE TABLE subscriptions (id uuid PRIMARY KEY, team_id uuid, status text, current_period_end timestamptz, last_event_at timestamptz);
    CREATE TABLE teams (id uuid PRIMARY KEY, name text, division integer DEFAULT 4, league_division_id integer, user_id uuid,
      is_ai boolean DEFAULT false, is_bank boolean DEFAULT false, is_test_account boolean DEFAULT false, is_frozen boolean DEFAULT false,
      parked_at timestamptz, next_season_signup_at timestamptz, balance bigint DEFAULT 500);
    CREATE TABLE team_staff (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL REFERENCES teams(id),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','fired')), fired_season integer);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb, description text, updated_at timestamptz);
    INSERT INTO seasons VALUES ('${SEASON}', 6, 'active'), ('${id(907)}', 7, 'upcoming');
    INSERT INTO users VALUES ('${id(11)}', '${LONG_AGO}'), ('${id(12)}', '2099-01-23T09:00:00Z');
    INSERT INTO teams (id, user_id, is_frozen, is_test_account, parked_at, next_season_signup_at) VALUES
      ('${GONE}', '${id(11)}', false, false, '${LONG_AGO}', NULL),
      ('${STOPPING}', '${id(11)}', false, false, NULL, NULL),
      ('${ACTIVE}', '${id(12)}', false, false, NULL, '2099-01-20T00:00:00Z'),
      ('${PAUSED}', '${id(11)}', true, false, '${LONG_AGO}', NULL),
      ('${BACK}', '${id(12)}', false, false, '${LONG_AGO}', '2099-01-20T00:00:00Z'),
      ('${TEST_TEAM}', '${id(11)}', false, true, '${LONG_AGO}', '2099-01-20T00:00:00Z');
    INSERT INTO team_staff (team_id) SELECT id FROM teams;
    INSERT INTO team_staff (team_id, status, fired_season) VALUES ('${GONE}', 'fired', 4);`);
  const source = await readFile(MIGRATION, "utf8").catch(() => "");
  if (source) { await db.exec(source); await db.exec(source); }
  return { db, connect };
}

const team = async (db, teamId) => (await db.query(`SELECT parked_at IS NOT NULL AS out, next_season_signup_at IS NOT NULL AS signed,
  (SELECT count(*)::int FROM team_staff s WHERE s.team_id = t.id AND s.status = 'active') AS staff FROM teams t WHERE id = $1`, [teamId])).rows[0];
const signUp = (db, teamId) => db.query("UPDATE teams SET next_season_signup_at = $2 WHERE id = $1", [teamId, SIGNED]);
const marker = async (db) => (await db.query("SELECT value FROM app_config")).rows.map((row) => row.value);

/** Hele sweepen. Placeringen og de nye ryttere er ikke emnet her: `fill` sætter kun holdet ind igen. */
function sweep(db, { client = pgSupabase(db), fill, ...extra } = {}) {
  return runParkingSweep({
    supabase: client, seasonId: SEASON, mandateSeasonNumber: 7, now: NOW, abilitiesOn: false,
    pickDivision: async () => ({ division: 4, leagueDivisionId: 40 }),
    reconcileAiTeams: async () => {}, ensureReturningMandate: async () => {},
    fill: fill ?? (async ({ team: row }) => {
      const { rows } = await db.query("UPDATE teams SET parked_at = NULL, league_division_id = 40 WHERE id = $1 AND parked_at IS NOT NULL RETURNING id", [row.id]);
      return rows.length ? {} : null;
    }),
    ...extra,
  });
}
/** En klient, der lader noget ske, lige før sweepen kalder `name` første gang. */
function before(db, name, work) {
  const client = pgSupabase(db);
  let done = false;
  const once = async () => { if (!done) { done = true; await work(); } };
  return { ...client, async rpc(rpcName, args) { if (rpcName.startsWith(name)) await once(); return client.rpc(rpcName, args); } };
}
/** Vent, til en forbindelse holdes tilbage af en anden, eller til arbejdet blev færdigt uden at vente. */
async function blocked(watch, work) {
  let settled = false;
  work.finally(() => { settled = true; }).catch(() => {});
  while (!settled) {
    const { rows: [{ n }] } = await watch.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0");
    if (n > 0) return true;
  }
  return false;
}

test("#7136 kun hold, hvis manager er stoppet, mister ansatte, og ingen penge flyttes", async (t) => {
  const { db } = await setup(t);
  const result = await sweep(db);
  assert.equal(result.signupsResetError, null);
  assert.equal(result.staffReleased, 2);
  assert.deepEqual(await team(db, GONE), { out: true, signed: false, staff: 0 });
  assert.deepEqual(await team(db, STOPPING), { out: true, signed: false, staff: 0 });
  assert.deepEqual(await team(db, ACTIVE), { out: false, signed: false, staff: 1 });
  assert.deepEqual(await team(db, PAUSED), { out: true, signed: false, staff: 1 });
  assert.deepEqual(await team(db, BACK), { out: false, signed: false, staff: 1 });
  assert.equal((await team(db, TEST_TEAM)).staff, 1);
  assert.deepEqual((await db.query("SELECT fired_season AS season, count(*)::int AS n FROM team_staff WHERE status = 'fired' GROUP BY 1 ORDER BY 1")).rows,
    [{ season: 4, n: 1 }, { season: 6, n: 2 }]);
  assert.deepEqual((await db.query("SELECT DISTINCT balance::int AS balance FROM teams")).rows, [{ balance: 500 }]);
  assert.deepEqual(await marker(db), [SEASON]);
  assert.equal((await sweep(db)).alreadySwept, true);
});

for (const [who, teamId] of [["var taget ud i forvejen", GONE], ["blev taget ud i samme kørsel", STOPPING]]) {
  test(`#7136 tilmelding efter at listen er hentet: holdet (${who}) kommer ind og beholder sine ansatte`, async (t) => {
    const { db } = await setup(t);
    const result = await sweep(db, { client: before(db, "finish_", () => signUp(db, teamId)) });
    assert.equal(result.signupsResetError, null);
    assert.deepEqual(await team(db, teamId), { out: false, signed: false, staff: 1 });
    assert.equal(result.staffReleased, 1);
    assert.equal(result.unpark.unparked, 2);
    assert.deepEqual(await marker(db), [SEASON]);
  });
}

test("#7136 tilmelding, efter at listen er hentet, men før holdet tages ud: det bliver", async (t) => {
  const { db } = await setup(t);
  const client = pgSupabase(db);
  let signed = false;
  await sweep(db, { client: { ...client, from(table) {
    const query = client.from(table);
    const update = query.update.bind(query);
    query.update = (row) => {
      const chain = update(row);
      if (!row.parked_at) return chain;
      const then = chain.then.bind(chain);
      chain.then = (resolve, reject) => Promise.resolve(signed ? null : signUp(db, STOPPING)).then(() => { signed = true; }).then(() => then(resolve, reject));
      return chain;
    };
    return query;
  } } });
  assert.equal(signed, true);
  assert.deepEqual(await team(db, STOPPING), { out: false, signed: false, staff: 1 });
});

test("#7136 kan holdet ikke sættes ind, beholder det tilmelding og ansatte, og skiftet bliver færdigt", async (t) => {
  const { db } = await setup(t);
  const result = await sweep(db, { fill: async () => { throw new Error("ingen plads i prøven"); },
    client: before(db, "finish_", () => signUp(db, GONE)) });
  assert.equal(result.signupsResetError, null);
  assert.deepEqual(result.unpark.failedTeamIds.toSorted(), [GONE, BACK]);
  for (const teamId of [GONE, BACK]) assert.deepEqual(await team(db, teamId), { out: true, signed: true, staff: 1 });
  assert.deepEqual(await marker(db), [SEASON]);
});

test("#7136 fejler afslutningen, er ingen opsagt og ingen tilmelding brugt, og næste kørsel gør det færdigt", async (t) => {
  const { db } = await setup(t);
  await db.exec("ALTER TABLE app_config ADD CONSTRAINT stop CHECK (key <> 'manager_parking_sweep_season_id')");
  const failed = await sweep(db);
  assert.match(failed.signupsResetError, /stop/);
  assert.equal((await team(db, GONE)).staff, 1);
  assert.equal((await team(db, ACTIVE)).signed, true);
  await db.exec("ALTER TABLE app_config DROP CONSTRAINT stop");
  assert.equal((await sweep(db)).staffReleased, 2);
  assert.equal((await team(db, GONE)).staff, 0);
});

test("#7136 funktionen: kun serveren må kalde den, kun for den aktive sæson og kun én gang", async (t) => {
  const { db } = await setup(t);
  const finish = async (season = SEASON) => (await db.query("SELECT public.finish_parking_sweep_7136($1, $2, $3) AS r", [season, [BACK], NOW.toISOString()])).rows[0].r;
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(finish(), { code: "42501" });
    await db.exec("RESET ROLE");
  }
  await assert.rejects(finish(id(907)), { code: "55000" });
  await db.exec("SET ROLE service_role");
  assert.deepEqual(await finish(), { waiting_team_ids: [], staff_released: 1, signups_reset: 1 });
  await db.exec("RESET ROLE");
  await signUp(db, ACTIVE);
  assert.deepEqual(await finish(), { waiting_team_ids: [], staff_released: 0, signups_reset: 0 });
  assert.equal((await team(db, ACTIVE)).signed, true);
});

test("#7136 PG17: en manager, der tilmelder sig midt i opsigelsen, beholder sine ansatte", { skip: !NATIVE }, async (t) => {
  const { db, connect } = await setup(t);
  const manager = await connect(), watch = await connect();
  await manager.exec("BEGIN");
  await signUp(manager, GONE); // Ikke gemt endnu: skiftet kan ikke se den, kun vente på den.
  const change = sweep(db);
  const waited = await blocked(watch, change);
  await manager.exec("COMMIT");
  const result = await change;
  assert.deepEqual(await team(db, GONE), { out: false, signed: false, staff: 1 });
  assert.equal(waited, true, "skiftet skal vente på tilmeldingen");
  assert.equal(result.signupsResetError, null);
});

test("#7136 PG17: bliver tilmeldingen ikke gemt, gælder reglen", { skip: !NATIVE }, async (t) => {
  const { db, connect } = await setup(t);
  const other = await connect(), watch = await connect();
  await other.exec("BEGIN");
  await signUp(other, GONE);
  const change = sweep(db);
  assert.equal(await blocked(watch, change), true);
  await other.exec("ROLLBACK");
  await change;
  assert.deepEqual(await team(db, GONE), { out: true, signed: false, staff: 0 });
});

test("#7136 PG17: en tilmelding, der kommer, efter at skiftet har låst, venter og bliver stående", { skip: !NATIVE }, async (t) => {
  const { db, connect } = await setup(t);
  const manager = await connect(), watch = await connect();
  await db.exec("BEGIN");
  await db.query("SELECT public.finish_parking_sweep_7136($1, $2, $3)", [SEASON, [BACK], NOW.toISOString()]);
  const late = signUp(manager, GONE);
  assert.equal(await blocked(watch, late), true, "tilmeldingen skal vente på skiftet");
  await db.exec("COMMIT");
  await late;
  assert.deepEqual(await team(db, GONE), { out: true, signed: true, staff: 0 });
});
