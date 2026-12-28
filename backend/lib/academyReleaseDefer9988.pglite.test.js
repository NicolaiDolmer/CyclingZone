// #9988: en junior, som manageren frigiver mellem to etaper, koerer loebet faerdigt og forlader
// holdet bagefter, praecis som en senior (#8153). Den rigtige rute mod de rigtige migrationer.
// PGlite som standard; med CZ_TEST_PG_BIN koerer samme proeve paa PostgreSQL 17.
// Fast ur (regel 16). Alle ryttere, hold og tal er syntetiske.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { openTestDb } from "./testdb/openTestDb.ts";
import { FINISHED, MANAGER, RACE, TEAM, TOUR, VETERAN, client, file, id, prepareSystemRelease9258 } from "./__fixtures__/systemRelease9258Db.js";
import { clearFlagStageCache } from "./featureStage.js";
import * as defer from "./riderReleaseDefer8153.js";
import { releaseRiderUnderTeamLock } from "./autoAccept2176.js";
import { isMarketAtomicPayments2176 } from "./marketBeta2176.ts";
import { closePendingGraduationOnRelease } from "./academyGraduationRelease.ts";
import { FINANCE_ACTOR_TYPE, FINANCE_REASON, FINANCE_RELATED_ENTITY } from "./economyConstants.js";
import { executePendingReleasesForRace } from "./deferredTransferHealSweep.js";
import { isEligibleRider } from "./riderEligibility.js";
import { getParkedRiderReleaseIssue } from "./parkedRiderGuard6181.js";

const JUNIOR = id(301), SENIOR_MATE = id(302);
const FEE = 500;
const ORDERED = new Date("2026-12-28T10:00:00Z");
/** Rutens ur: new Date() og Date.now() staar stille paa ORDERED. */
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [ORDERED.getTime()])); }
  static now() { return ORDERED.getTime(); }
}
const OWNERSHIP = ["2026-08-18-3582-rider-ownership-audit.sql", "2026-10-19-6504-release-ownership-trigger.sql",
  "2026-11-01-7246-contract-history.sql", "2026-12-04-9117-fair-play-sanction-reason.sql"];
const DEFER_SQL = "2026-12-31-9988-academy-release-defer.sql";
const ACTOR_SQL = "2026-12-31-9988-paid-release-actor.sql";
const ROLLBACK_SQL = "rollback/9988-academy-release-defer.down.sql";

async function database(t, { migrated = true } = {}) {
  clearFlagStageCache();
  const { db } = await openTestDb(t);
  await prepareSystemRelease9258(db);
  for (const name of OWNERSHIP) await db.exec(await file(name));
  // To gange: migrationerne er idempotente.
  if (migrated) for (let i = 0; i < 2; i += 1) for (const name of [DEFER_SQL, ACTOR_SQL]) await db.exec(await file(name));
  await db.exec(`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS number integer, ADD COLUMN IF NOT EXISTS status text;
    UPDATE app_config SET value = '"on"' WHERE key = 'release_defer_8153';
    INSERT INTO riders(id, team_id, birthdate, contract_end_season, squad, is_academy, firstname, lastname) VALUES
      ('${JUNIOR}', '${TEAM}', '2009-03-01', 9, 'junior', true, 'Test', 'Junior');
    INSERT INTO race_entries VALUES ('${TOUR}', '${JUNIOR}', '${TEAM}');
    INSERT INTO academy_graduation(team_id, rider_id, status, deadline, to_squad)
      VALUES ('${TEAM}', '${JUNIOR}', 'pending', '2027-01-10T09:00:00Z', 'u23');`);
  return db;
}

const source = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** Den registrerede rute, koert mod databasen. Kun opslag, der ikke hoerer til sagen, er faste svar. */
async function call(db, method, path, riderId) {
  const supabase = client(db);
  let handler;
  const start = source.indexOf(`router.${method}("${path}"`);
  assert.ok(start >= 0, path);
  const cleared = [];
  vm.runInNewContext(source.slice(start, source.indexOf("\n});", start) + 4), {
    ...defer, router: { [method]: (...args) => { handler = args.at(-1); } }, console, Date: FixedDate, supabase,
    FINANCE_ACTOR_TYPE, FINANCE_REASON, FINANCE_RELATED_ENTITY,
    releaseRiderUnderTeamLock, isMarketAtomicPayments2176,
    closePendingGraduationOnRelease: (sb, args) => closePendingGraduationOnRelease(sb, { ...args, now: ORDERED }),
    requireAuth() {}, marketWriteLimiter() {}, invalidateNamespace() {},
    captureException: (err) => { throw err; },
    orderPendingRelease: (sb, args) => defer.orderPendingRelease(sb, { ...args, now: ORDERED, notifyTeamOwner: async () => {} }),
    loadOwnedAcademyRiderForAction: async () => ({ rider: (await db.query("SELECT * FROM riders WHERE id = $1", [riderId])).rows[0] }),
    getParkedRiderReleaseIssue, assertRiderNotOnActiveAuction: async () => ({}), lockedRiderIssueById: async () => null,
    resolveContractSeasonNumber: async () => 7, computeReleaseBuyoutFee: () => FEE, releaseFeeAvailableResponse6181: async () => null,
    clearFutureRaceEntriesSafe: async ({ riderId: r }) => {
      cleared.push(r);
      await db.query("DELETE FROM race_entries WHERE rider_id = $1", [r]);
    },
    closeTransferListingsForRiders: async () => {},
    findPendingGraduation: async () => (await db.query("SELECT id FROM academy_graduation WHERE rider_id = $1 AND status = 'pending'", [riderId])).rows[0] ?? null,
  });
  let status = 200, body;
  const res = { status(code) { status = code; return res; }, json(value) { body = value; return res; } };
  const { rows: [team] } = await db.query("SELECT balance::int AS balance FROM teams WHERE id = $1", [TEAM]);
  await handler({ team: { id: TEAM, balance: team.balance }, user: { id: MANAGER }, params: { id: riderId }, body: {} }, res);
  return { status, body: JSON.parse(JSON.stringify(body)), cleared };
}
const quote = (db) => call(db, "get", "/riders/:id/academy-release-quote", JUNIOR);
const release = (db) => call(db, "post", "/riders/:id/academy-release", JUNIOR);
const rider = async (db) => (await db.query(
  "SELECT team_id, squad, is_academy, salary, contract_end_season, is_retired FROM riders WHERE id = $1", [JUNIOR])).rows[0];
const rides = async (db) => (await db.query("SELECT 1 FROM race_entries WHERE race_id = $1 AND rider_id = $2", [TOUR, JUNIOR])).rows.length === 1
  && isEligibleRider(await rider(db), { teamId: TEAM, squad: "junior" });
const charged = async (db) => (await db.query("SELECT amount::int AS amount FROM finance_transactions")).rows.map((r) => r.amount);
const graduation = async (db) => (await db.query("SELECT status FROM academy_graduation WHERE rider_id = $1", [JUNIOR])).rows[0].status;
const resolvedAt = async (db) => (await db.query("SELECT resolved_at FROM academy_graduation WHERE rider_id = $1", [JUNIOR])).rows[0].resolved_at?.toISOString();
const exits = async (db, r = JUNIOR) => (await db.query(
  "SELECT from_team_id, reason, actor_type, actor_id, meta FROM rider_ownership_events WHERE rider_id = $1", [r])).rows;
const actors = async (db, r = JUNIOR) => (await exits(db, r)).map((e) => [e.reason, e.actor_type, e.actor_id]);
const finish = async (db) => {
  await db.query("UPDATE races SET status = 'completed', stages_completed = 4 WHERE id = $1", [TOUR]);
  return executePendingReleasesForRace(client(db), RACE, { now: FINISHED, notifyTeamOwner: async () => {} });
};

test("frigiv en junior mellem to etaper: han koerer faerdig og forlader holdet bagefter", async (t) => {
  const db = await database(t);
  assert.deepEqual((await quote(db)).body.pendingRace, { id: TOUR, name: null }, "dialogen siger, at frigivelsen venter");

  const out = await release(db);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(await rides(db), true, "han er stadig i startfeltet til naeste etape");
  assert.deepEqual(out.body, { pending: true, race: { id: TOUR, name: null }, fee: FEE });
  assert.deepEqual([(await rider(db)).team_id, out.cleared, await exits(db)], [TEAM, [], []]);
  assert.deepEqual(await charged(db), [-FEE]);
  assert.equal(await graduation(db), "released", "oprykningen er lukket, saa ingen anden vej afgoer ham imens");
  assert.equal(await resolvedAt(db), ORDERED.toISOString());

  for (const again of [await quote(db), await release(db)]) {
    assert.deepEqual([again.status, again.body.errorCode], [409, "rider_release_already_pending"]);
  }
  assert.deepEqual(await charged(db), [-FEE], "gebyret traekkes een gang");

  assert.equal((await finish(db)).executed, 1);
  assert.equal((await finish(db)).executed, 0);
  assert.deepEqual(await rider(db), { team_id: null, squad: "senior", is_academy: false, salary: null, contract_end_season: null, is_retired: false });
  assert.deepEqual(await charged(db), [-FEE]);
  assert.deepEqual(await exits(db), [{ from_team_id: TEAM, reason: "release", actor_type: "api", actor_id: MANAGER,
    meta: { contract_length: 2, contract_end_season: 9 } }]);
});

test("koden er ude foer migrationen: intet trukket, intet aendret, og svaret paastaar ikke, at han er vaek", async (t) => {
  const db = await database(t, { migrated: false });
  const out = await release(db);
  assert.deepEqual([out.status, out.body.errorCode], [503, "academy_disabled"]);
  for (const lang of ["en", "da"]) {
    const { api } = JSON.parse(readFileSync(new URL(`../../frontend/public/locales/${lang}/errors.json`, import.meta.url), "utf8"));
    assert.ok(api[out.body.errorCode], `${lang}: siden har en tekst til koden`);
  }
  assert.deepEqual([(await rider(db)).team_id, await rides(db), await charged(db), await graduation(db)], [TEAM, true, [], "pending"]);
  for (const name of [DEFER_SQL, ACTOR_SQL]) await db.exec(await file(name));
  assert.equal((await release(db)).body.pending, true, "samme klik lykkes, naar migrationen er koert");
});

test("en solgt junior, der venter paa sit nye hold, kan ikke frigives, og svaret siger hvorfor", async (t) => {
  const db = await database(t);
  await db.query("UPDATE riders SET pending_team_id = $1 WHERE id = $2", [id(9), JUNIOR]);
  for (const out of [await quote(db), await release(db)]) {
    assert.deepEqual([out.status, out.body.errorCode], [409, "rider_pending_transfer_release"]);
  }
  assert.deepEqual(await charged(db), []);
});

test("uden for et etapeloeb frigives junioren straks, og haendelsen naevner manageren", async (t) => {
  const db = await database(t);
  await db.query("DELETE FROM race_entries WHERE rider_id = $1", [JUNIOR]);
  assert.equal((await quote(db)).body.pendingRace, null);
  const out = await release(db);
  assert.deepEqual([out.status, out.body.success, out.cleared], [200, true, [JUNIOR]]);
  assert.deepEqual([(await rider(db)).team_id, await graduation(db), await charged(db)], [null, "released", [-FEE]]);
  assert.equal(await resolvedAt(db), ORDERED.toISOString());
  assert.deepEqual(await actors(db), [["release", "api", MANAGER]]);
});

test("slukket kontakt: frigives straks som foer", async (t) => {
  const db = await database(t);
  await db.exec(`UPDATE app_config SET value = '"off"' WHERE key = 'release_defer_8153'`);
  assert.equal("pendingRace" in (await quote(db)).body, false);
  assert.equal((await release(db)).body.success, true);
  assert.equal((await rider(db)).team_id, null);
});

test("aktoeren foelger ikke med: systemets frigivelse i samme transaktion staar stadig som system", async (t) => {
  const db = await database(t);
  await db.query("SELECT defer_system_release_9258($1, $2, $3, false, $4)", [VETERAN, TEAM, TOUR, FINISHED]);
  await release(db);
  const { rows } = await db.query("SELECT id, rider_id FROM pending_rider_releases ORDER BY ordered_by NULLS LAST");
  assert.deepEqual(rows.map((r) => r.rider_id), [JUNIOR, VETERAN]);
  await db.exec(`BEGIN;
    SELECT execute_pending_rider_release_8153('${rows[0].id}', '${FINISHED.toISOString()}');
    SELECT execute_pending_rider_release_8153('${rows[1].id}', '${FINISHED.toISOString()}');
    COMMIT;`);
  assert.deepEqual(await actors(db), [["release", "api", MANAGER]]);
  assert.deepEqual(await actors(db, VETERAN), [["release", "system", null]]);
});

test("en ukendt aktoer vaelter ikke haendelsen: den skrives som system", async (t) => {
  const db = await database(t);
  await db.exec(`BEGIN;
    SELECT set_config('cz.ownership_actor_type', 'nogen', true), set_config('cz.ownership_actor_id', 'ikke-et-id', true);
    UPDATE riders SET team_id = NULL WHERE id = '${JUNIOR}';
    COMMIT;`);
  assert.deepEqual(await actors(db), [["release", "system", null]]);
});

test("en ventende junior taeller ikke mod seniortruppens gulv, og han er ikke selv bundet af det", async (t) => {
  const db = await database(t);
  const order = async (r, floor) => (await db.query(
    "SELECT order_rider_release_8153($1, $2, $3, 0, '{}', $4, $5, $6, '{}')->>'status' AS status", [r, TEAM, TOUR, MANAGER, FINISHED, floor])).rows[0].status;
  await db.exec(`INSERT INTO riders(id, team_id) VALUES ('${SENIOR_MATE}', '${TEAM}')`);
  const { rows: [{ n: seniors }] } = await db.query(
    "SELECT count(*)::int AS n FROM riders WHERE team_id = $1 AND squad = 'senior' AND NOT is_academy AND NOT is_retired", [TEAM]);
  assert.equal(await order(JUNIOR, seniors + 5), "pending");
  assert.equal(await order(SENIOR_MATE, seniors - 1), "pending", "juniorens frigivelse er ikke en senior-afgang");
  assert.equal(await order(VETERAN, seniors - 1), "squad_floor", "gulvet for seniorer gaelder som foer");
});

test("vejen tilbage: funktionerne er igen som foer, og migrationerne kan koeres paa ny", async (t) => {
  const db = await database(t, { migrated: false });
  const functions = "('order_rider_release_8153','execute_pending_rider_release_8153','record_rider_team_exit','auto_accept_release_paid_2176')";
  const defs = async () => (await db.query(`SELECT proname, pg_get_functiondef(oid) AS def FROM pg_proc WHERE proname IN ${functions} ORDER BY proname`)).rows;
  const before = await defs();
  assert.equal(before.length, 4);
  for (const name of [DEFER_SQL, ACTOR_SQL]) await db.exec(await file(name));
  const after = await defs();
  after.forEach((f, i) => assert.notEqual(f.def, before[i].def, f.proname));
  for (let i = 0; i < 2; i += 1) await db.exec(await file(ROLLBACK_SQL));
  assert.deepEqual(await defs(), before);
  for (const name of [DEFER_SQL, ACTOR_SQL]) await db.exec(await file(name));
  assert.deepEqual(await defs(), after);
  const { rows: [acl] } = await db.query(
    `SELECT bool_or(has_function_privilege('authenticated', oid, 'EXECUTE')) AS client FROM pg_proc WHERE proname IN ${functions}`);
  assert.equal(acl.client, false);
});
