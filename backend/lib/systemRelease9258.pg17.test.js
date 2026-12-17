// #9258: to forbindelser paa samme tid mod en rigtig PostgreSQL 17. PGlite har kun een
// forbindelse og kan ikke vise laase. Her ses det, at den ene transaktion faktisk venter
// paa den anden, og hvad udfaldet bliver, uanset hvem der kommer foerst.
//
// Starter sin egen engangsklynge. Koeres med CZ9258_PG_BIN (mappen med initdb og pg_ctl)
// og CZ9258_PG_PORT (en ledig port); springes over uden. CI saetter CZ9258_REQUIRE_NATIVE=1,
// saa den aldrig kan springes over der. Fast ur (regel 16); alle data er syntetiske.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import {
  BUYER, CUTOVER, DEAL, EXPIRED, FINISHED, MANAGER, RACE, SEASON, TEAM, TOUR, VETERAN, client, id, prepareSystemRelease9258,
} from "./__fixtures__/systemRelease9258Db.js";
import { clearFlagStageCache } from "./featureStage.js";
import { executePendingReleasesForRace, runDeferredTransferHealSweep } from "./deferredTransferHealSweep.js";
import { flushDeferredTransfersForRace } from "./stageRaceTransferDefer.js";
import { SALE_ESCROW_FLAG_KEY } from "./saleEscrowFlow6181.js";

const bin = process.env.CZ9258_PG_BIN;
const port = Number(process.env.CZ9258_PG_PORT);
if (process.env.CZ9258_REQUIRE_NATIVE === "1") assert.ok(bin && port, "CI kraever PostgreSQL 17");

function run(name, args, ok = [0]) {
  const res = spawnSync(join(bin, name + (process.platform === "win32" ? ".exe" : "")), args, { stdio: "ignore", timeout: 60_000, windowsHide: true });
  assert.ok(ok.includes(res.status), res.error?.message ?? `${name} ${args[0]} exited ${res.status}`);
}

const DEFER = "SELECT defer_system_release_9258($1, $2, $3, $4, $5)->>'status' AS status";
const PARK = "UPDATE riders SET pending_team_id = $2 WHERE id = $1 AND team_id IS NOT NULL AND pending_team_id IS NULL";
const PRICE = 250000;

test("#9258 PG17: frigivelse, handel og auktion paa samme tid", { skip: !bin || !port }, async (t) => {
  const data = join(mkdtempSync(join(tmpdir(), "cz9258-")), "data");
  run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale"]);
  const open = [];
  async function connect(database) {
    const c = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database, ssl: false });
    await c.connect();
    open.push(c);
    return Object.assign(c, { exec: (sql) => c.query(sql) });
  }
  t.after(async () => {
    await Promise.allSettled(open.map((c) => c.end()));
    run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  });
  run("pg_ctl", ["-D", data, "-l", join(data, "server.log"), "-o",
    `-p ${port} -c listen_addresses=127.0.0.1 -c deadlock_timeout=200ms -c max_connections=60${process.platform === "win32" ? "" : " -c unix_socket_directories="}`, "-w", "start"]);

  const admin = await connect("postgres");
  assert.match((await admin.query("SHOW server_version")).rows[0].server_version, /^17\./);
  await admin.query("CREATE DATABASE base");
  const base = await connect("base");
  await prepareSystemRelease9258(base);
  await base.end();

  let seq = 0;
  /** En frisk kopi af basen og `n` forbindelser til den. */
  async function sessions(n) {
    const name = `t${seq += 1}`;
    await admin.query(`CREATE DATABASE ${name} TEMPLATE base`);
    return Promise.all(Array.from({ length: n }, () => connect(name)));
  }
  /** Start en forespoergsel paa `db`, og vent, til den er blokeret af en anden forbindelse. */
  async function startBlocked(watch, db, [sql, params]) {
    let settled = false;
    const done = db.query(sql, params).then((value) => ({ value }), (error) => ({ error })).finally(() => { settled = true; });
    for (;;) {
      if ((await watch.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [db.processID])).rows[0].n > 0) return { done };
      assert.equal(settled, false, "den skulle have ventet paa den anden transaktion");
    }
  }
  const defer = (r, keepDeal = true) => [DEFER, [r, TEAM, TOUR, keepDeal, CUTOVER]];
  const park = (r) => [PARK, [r, BUYER]];
  const auction = (r) => ["INSERT INTO auctions(rider_id, seller_team_id, calculated_end) VALUES ($1, $2, $3)", [r, TEAM, FINISHED]];
  const state = async (db, r) => (await db.query(`SELECT r.pending_team_id AS deal,
      (SELECT count(*)::int FROM pending_rider_releases p WHERE p.rider_id = r.id AND p.status = 'pending') AS releases,
      (SELECT count(*)::int FROM auctions a WHERE a.rider_id = r.id AND a.status = 'active') AS auctions
    FROM riders r WHERE r.id = $1`, [r])).rows[0];
  const balances = async (db) => (await db.query("SELECT id, balance::int AS balance FROM teams ORDER BY id")).rows;
  const finishRace = (db) => db.query("UPDATE races SET status = 'completed', stages_completed = 4 WHERE id = $1", [TOUR]);

  /** `first` holder sin transaktion aaben, mens `second` proever; saa afsluttes `first`. */
  async function race(first, second, { end = "COMMIT" } = {}) {
    const [a, b, watch] = await sessions(3);
    await a.query("BEGIN");
    await a.query(...first);
    const late = await startBlocked(watch, b, second);
    await a.query(end);
    const { value, error } = await late.done;
    return { db: watch, status: value?.rows[0]?.status, rowCount: value?.rowCount, error: error?.message };
  }

  await t.test("handlen foerst, ikke committet: frigivelsen venter paa den, og handlen vinder", async () => {
    const { db, status } = await race(park(EXPIRED), defer(EXPIRED));
    assert.equal(status, "kept_deal");
    assert.deepEqual(await state(db, EXPIRED), { deal: BUYER, releases: 0, auctions: 0 });
  });

  await t.test("handlen foerst, men den fortrydes: frigivelsen bestilles", async () => {
    const { db, status } = await race(park(EXPIRED), defer(EXPIRED), { end: "ROLLBACK" });
    assert.equal(status, "pending");
    assert.deepEqual(await state(db, EXPIRED), { deal: null, releases: 1, auctions: 0 });
  });

  await t.test("handlen foerst, men han stopper karrieren: pensionen vinder stadig", async () => {
    const { status } = await race(park(VETERAN), defer(VETERAN, false));
    assert.equal(status, "pending");
  });

  await t.test("frigivelsen foerst: handlen venter og afvises", async () => {
    const { db, error } = await race(defer(EXPIRED), park(EXPIRED));
    assert.match(error, /rider_pending_release_8153/);
    assert.deepEqual(await state(db, EXPIRED), { deal: null, releases: 1, auctions: 0 });
  });

  await t.test("frigivelsen foerst, men den doer, foer den er faerdig: handlen gaar igennem", async () => {
    const { db, rowCount } = await race(defer(EXPIRED), park(EXPIRED), { end: "ROLLBACK" });
    assert.equal(rowCount, 1);
    assert.deepEqual(await state(db, EXPIRED), { deal: BUYER, releases: 0, auctions: 0 });
  });

  await t.test("auktionen foerst: frigivelsen venter og lader auktionen koere", async () => {
    const { db, status } = await race(auction(EXPIRED), defer(EXPIRED));
    assert.equal(status, "rider_on_auction");
    assert.deepEqual(await state(db, EXPIRED), { deal: null, releases: 0, auctions: 1 });
  });

  await t.test("frigivelsen foerst: auktionen venter og afvises", async () => {
    const { db, error } = await race(defer(EXPIRED), auction(EXPIRED));
    assert.match(error, /rider_pending_release_8153/);
    assert.deepEqual(await state(db, EXPIRED), { deal: null, releases: 1, auctions: 0 });
  });

  await t.test("manageren bestiller, mens skiftet udskyder: een raekke, og gebyret kun ved hans egen", async () => {
    const order = [`SELECT order_rider_release_8153($1, $2, $3, 0, NULL, $4, $5, 0, '{}')->>'status' AS status`, [EXPIRED, TEAM, TOUR, MANAGER, CUTOVER]];
    for (const [first, second] of [[order, defer(EXPIRED)], [defer(EXPIRED), order]]) {
      const { db, status } = await race(first, second);
      assert.equal(status, "already_pending");
      assert.equal((await state(db, EXPIRED)).releases, 1);
    }
  });

  await t.test("loebets afslutning og det faste sweep samtidig: frigivet, betalt tilbage og besked praecis een gang", async () => {
    const [a, b] = await sessions(2);
    await a.query("INSERT INTO app_config(key, value) VALUES ($1, '\"on\"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [SALE_ESCROW_FLAG_KEY]);
    clearFlagStageCache();
    const before = await balances(a);
    // VETERAN er solgt med laast koebesum og har stoppet karrieren; EXPIRED forlader kun holdet.
    await a.query(...park(VETERAN));
    const leg = (type, amount, reason, key) => ({ type, amount, reason_code: reason, source_path: "test", related_entity_type: "transfer", related_entity_id: DEAL, idempotency_key: `${key}:${DEAL}` });
    const held = await client(a).rpc("hold_sale_escrow", {
      p_deal_type: "transfer", p_deal_id: DEAL, p_payer_team_id: BUYER, p_payee_team_id: TEAM, p_amount: PRICE, p_rider_ids: [VETERAN], p_target_team_ids: [BUYER],
      p_payer_payload: leg("transfer_out", -PRICE, "transfer_purchase", "transfer_buyer"), p_payee_payload: leg("transfer_in", PRICE, "transfer_sale", "transfer_seller"),
      p_rider_restore: { [VETERAN]: { is_academy: false, squad: "senior" } },
    });
    assert.equal(held.data?.status, "held", held.error?.message);
    assert.equal((await a.query(...defer(VETERAN, false))).rows[0].status, "pending");
    assert.equal((await a.query(...defer(EXPIRED))).rows[0].status, "pending");
    await a.query(`INSERT INTO rider_development_log(rider_id, season_id, season_number, age, retired_this_season) VALUES ($1, $2, 7, 38, true)`, [VETERAN, SEASON]);
    await finishRace(a);

    const sent = [];
    const opts = { now: FINISHED, notifyTeamOwner: async (_team, _type, _title, _message, riderId) => { sent.push(riderId); } };
    const [sa, sb] = [client(a), client(b)];
    const results = await Promise.all([
      (async () => { await flushDeferredTransfersForRace(sa, RACE, opts); return executePendingReleasesForRace(sa, RACE, opts); })(),
      runDeferredTransferHealSweep({ supabase: sb, ...opts }),
    ]);
    assert.deepEqual(results.map((r) => r.failed), [0, 0], JSON.stringify(results));
    assert.deepEqual(sent.filter((r) => r === VETERAN || r === EXPIRED).sort(), [VETERAN, EXPIRED].sort());
    assert.deepEqual((await a.query("SELECT id, team_id, pending_team_id, is_retired FROM riders WHERE id = ANY($1::uuid[]) ORDER BY id", [[VETERAN, EXPIRED]])).rows, [
      { id: VETERAN, team_id: null, pending_team_id: null, is_retired: true },
      { id: EXPIRED, team_id: null, pending_team_id: null, is_retired: false },
    ]);
    assert.deepEqual(await balances(a), before);
    assert.deepEqual((await a.query("SELECT status FROM sale_escrows")).rows, [{ status: "refunded" }]);
  });

  await t.test("mange paa een gang: ingen deadlock, og aldrig baade frigivelse og handel eller auktion", async () => {
    const riders = Array.from({ length: 40 }, (_, i) => id(6000 + i));
    const pool = await sessions(6);
    const [db] = pool;
    await db.query("INSERT INTO riders(id, team_id) SELECT unnest($1::uuid[]), $2", [riders, TEAM]);
    await db.query("INSERT INTO race_entries SELECT $1, unnest($2::uuid[]), $3", [TOUR, riders, TEAM]);
    const createAuction = (r) => ["SELECT create_market_auction_2176($1, $2, 0, '{}')", [JSON.stringify({
      rider_id: r, seller_team_id: TEAM, starting_price: 1, current_price: 1, current_bidder_id: null, min_increment: 1, calculated_end: FINISHED, is_flash: false }), TEAM]];
    const execute = (r) => ["SELECT execute_pending_rider_release_8153(p.id, $2) FROM pending_rider_releases p WHERE p.rider_id = $1 AND p.status = 'pending'", [r, FINISHED]];
    const actions = [defer, park, auction, createAuction, execute, defer];
    const errors = [];
    // Hver forbindelse gaar gennem alle ryttere; raekkefoelgen af handlinger forskydes, saa alle par moedes.
    await Promise.all(pool.map(async (c, lane) => {
      for (const [i, r] of riders.entries()) {
        for (let step = 0; step < actions.length; step += 1) {
          try { await c.query(...actions[(lane + i + step) % actions.length](r)); } catch (e) { errors.push(`${e.code} ${e.message}`); }
        }
      }
    }));
    const expected = /rider_pending_release_8153|uniq_auctions_one_active_per_rider/;
    assert.deepEqual([...new Set(errors.filter((m) => !expected.test(m)))], [], "ingen deadlock (40P01) eller andre fejl");
    const bad = await db.query(`SELECT r.id FROM riders r JOIN pending_rider_releases p ON p.rider_id = r.id AND p.status = 'pending'
      WHERE r.pending_team_id IS NOT NULL OR EXISTS (SELECT 1 FROM auctions a WHERE a.rider_id = r.id AND a.status IN ('active', 'extended'))`);
    assert.deepEqual(bad.rows, []);
    const seen = (await db.query("SELECT (SELECT count(*)::int FROM pending_rider_releases) AS releases, (SELECT count(*)::int FROM auctions) AS auctions")).rows[0];
    assert.ok(seen.releases > 0 && seen.auctions > 0, `begge udfald skal forekomme: ${JSON.stringify(seen)}`);
  });
});
