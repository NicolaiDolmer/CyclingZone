// #9390: an auction with a winner can never fall (owner 16/12). One scenario per
// hole, each run three ways against PGlite with the real prod function bodies
// (read 20/12) and the real migration SQL:
//   prod      - prod bodies only: the hole is open (the fall is possible)
//   off       - migration applied, switch off: identical to prod
//   on        - migration applied, switch on: the hole is closed
// AGENTS rule 43: every scenario fails without the fix.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { FUTURE, PROD_TRIGGERS, SCHEMA } from "./__fixtures__/auctionNoFall9390Db.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { enforceTeamSquadCompliance } from "./squadEnforcement.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const BUYER = id(1);
const OTHER = id(2);
const SELLER = id(3);
const MIGRATION = new URL("../../database/2026-12-20-9390-auction-no-fall.sql", import.meta.url);
const AUTO_SALE = new URL("../../database/2026-12-20-9618-squad-auto-sale.sql", import.meta.url);
const ROLLBACK = new URL("../../database/manual/2026-12-20-9390-auction-no-fall-rollback.sql", import.meta.url);
const PROD = new URL("./__fixtures__/auctionNoFall9390Prod.sql", import.meta.url);

const MODES = ["prod", "off", "on"];

// exec() runs a multi-statement string as one implicit transaction, where
// CREATE INDEX CONCURRENTLY is refused; auto-migrate runs `psql -f` (autocommit).
// So the CONCURRENTLY statement runs on its own, as it does in prod.
const CONCURRENT_INDEX = /^CREATE INDEX CONCURRENTLY[^;]*;/gm;
async function applyMigration(db, sql) {
  const parts = sql.split(CONCURRENT_INDEX);
  const indexes = sql.match(CONCURRENT_INDEX) || [];
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].trim()) await db.exec(parts[i]);
    if (indexes[i]) await db.query(indexes[i]);
  }
}

async function setup(t, mode) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(SCHEMA);
  // The fixture is alphabetical; SQL bodies refer to later functions.
  await db.exec("SET check_function_bodies = off");
  await db.exec(await readFile(PROD, "utf8"));
  await db.exec("SET check_function_bodies = on");
  await db.exec(PROD_TRIGGERS);
  // Prod flags 20/12: the money lock is on, atomic payments on.
  await db.exec(`INSERT INTO public.app_config VALUES ('market_commitment_6181', '"on"'), ('auto_accept_enabled', '"on"')`);
  if (mode !== "prod") {
    const migration = await readFile(MIGRATION, "utf8");
    await applyMigration(db, migration);
    await applyMigration(db, migration); // idempotent
  }
  if (mode === "on") {
    await db.exec(`INSERT INTO public.app_config VALUES ('auction_no_fall_9390', '"on"')`);
  }
  // Season 6 = reference year 2031: born 2014 -> season age 17 (junior); 2000 -> no youth squad.
  await db.query("INSERT INTO public.seasons VALUES ($1, 'active', 6)", [id(900)]);
  for (const team of [BUYER, OTHER, SELLER]) {
    await db.query("INSERT INTO public.teams(id, user_id, balance) VALUES ($1, $1, 1000000)", [team]);
  }
  return db;
}

async function riders(db, team, n, { squad = "senior", academy = false, birthdate = "2000-01-01" } = {}) {
  await db.query(
    `INSERT INTO public.riders(id, team_id, squad, is_academy, birthdate)
     SELECT gen_random_uuid(), $1, $2, $3, $4 FROM generate_series(1, $5::int)`,
    [team, squad, academy, birthdate, n]);
}

let nextId = 100;
// An auction of a SELLER rider; the bidder opens it with a lead at `price`.
async function auction(db, { bidder = BUYER, price = 100000, birthdate = "2000-01-01", youth = false, end = FUTURE } = {}) {
  const rider = id(nextId++);
  const auctionId = id(nextId++);
  await db.query("INSERT INTO public.riders(id, team_id, squad, birthdate) VALUES ($1, $2, 'senior', $3)",
    [rider, youth ? null : SELLER, birthdate]);
  await db.query(
    `INSERT INTO public.auctions(id, rider_id, seller_team_id, current_bidder_id, status, current_price, starting_price, calculated_end, is_youth)
     VALUES ($1, $2, $3, $4, 'active', $5, $5, $6, $7)`,
    [auctionId, rider, youth ? null : SELLER, bidder, price, end, youth]);
  return { auctionId, rider };
}

// Runs `act`; returns "ok" or the error message.
async function attempt(act) {
  try {
    await act();
    return "ok";
  } catch (err) {
    return err.message;
  }
}

function expectOpenThenClosed(mode, outcome, blockedBy) {
  if (mode === "on") {
    assert.match(outcome, blockedBy, `on: expected block, got ${outcome}`);
  } else {
    assert.equal(outcome, "ok", `${mode}: expected the old behaviour`);
  }
}

const balance = async (db, team) => Number((await db.query("SELECT balance FROM public.teams WHERE id = $1", [team])).rows[0].balance);

for (const mode of ["off", "on"]) {
  test(`#9618 (${mode}): tvangssalg krediterer kun en flyttet rytter, også ved genkørsel`, async (t) => {
    const db = await setup(t, mode);
    await db.exec(`
      ALTER TABLE teams ADD name text;
      ALTER TABLE riders ADD firstname text, ADD lastname text, ADD acquired_at date, ADD created_at date;
      CREATE TABLE races(id uuid, race_type text, status text, stages_completed int);
      CREATE TABLE transfer_listings(rider_id uuid, status text);
    `);
    const saleSql = await readFile(AUTO_SALE, "utf8");
    await db.exec(saleSql);
    await db.exec(saleSql);
    const newest = id(71), older = id(72);
    await db.query("INSERT INTO transfer_listings VALUES ($1, 'open')", [older]);
    const listing = async () => (await db.query("SELECT status FROM transfer_listings")).rows[0].status;
    await db.query(`INSERT INTO riders(id, team_id, squad, market_value, acquired_at) VALUES
      ($1, $3, 'senior', 100, '2026-12-19'), ($2, $3, 'senior', 200, '2026-12-18')`, [newest, older, SELLER]);
    const startAuction = (rider, status) => db.query(`INSERT INTO auctions
      (id, rider_id, seller_team_id, current_bidder_id, status, current_price, starting_price)
      VALUES (gen_random_uuid(), $1, $2, $3, $4, 100, 100)`, [rider, SELLER, BUYER, status]);
    let lateAuction = mode === "on";
    if (!lateAuction) await startAuction(newest, "active");
    const client = createPgFixtureClient({
      async query(sql, params) {
        // Auktionen starter efter udvælgelsen, lige før den atomiske RPC.
        if (lateAuction && sql.startsWith("SELECT squad_auto_sale_atomic")) {
          lateAuction = false;
          await startAuction(newest, "extended");
        }
        return db.query(sql, params);
      },
    }, { rpcQueries: {
      squad_auto_sale_atomic: p => ["SELECT squad_auto_sale_atomic($1,$2,$3,$4) AS result",
        [p.p_team_id, p.p_rider_id, p.p_window_key, p.p_finance_payload]],
      increment_balance_with_audit: p => ["SELECT increment_balance_with_audit($1,$2,$3) AS result",
        [p.p_team_id, p.p_delta, p.p_finance_payload]],
    } });
    // Ingen løbstilmeldinger i denne prøve. Klienten understøtter ikke PostgREST-joinet.
    const supabase = { ...client, from: table => table === "race_entries"
      ? { select() { return this; }, eq() { return this; }, data: [], error: null }
      : client.from(table) };
    const run = () => enforceTeamSquadCompliance({
      supabase, teamId: SELLER, windowId: id(73), limitsOverride: { min: 0, max: 1 },
      now: new Date("2026-12-20T12:00:00Z"),
    });
    const credits = async () => (await db.query(`SELECT team_id, amount::int, idempotency_key, actor_type,
      source_path, reason_code, related_entity_type, (after_balance - before_balance)::int AS delta
      FROM finance_transactions WHERE type = 'auto_squad_sale'`)).rows;
    const owned = async () => (await db.query("SELECT id FROM riders WHERE team_id = $1 ORDER BY id", [SELLER])).rows;
    const before = await balance(db, SELLER);
    if (lateAuction) {
      await assert.rejects(run, /rider_on_auction_9390/);
      assert.deepEqual(await owned(), [{ id: newest }, { id: older }]);
      assert.equal(await balance(db, SELLER), before);
      assert.deepEqual(await credits(), []);
    }
    // Fejl ved INSERT i saldo-RPC'en, efter både ejerskift og saldoopdatering.
    await db.exec("ALTER TABLE finance_transactions ADD CONSTRAINT reject_sale CHECK (type <> 'auto_squad_sale')");
    await assert.rejects(run, /reject_sale/);
    assert.deepEqual(await owned(), [{ id: newest }, { id: older }]);
    assert.equal(await balance(db, SELLER), before);
    assert.deepEqual(await credits(), []);
    assert.equal(await listing(), "open");
    await db.exec("ALTER TABLE finance_transactions DROP CONSTRAINT reject_sale");
    assert.deepEqual((await run()).sales.map(s => [s.riderId, s.credit]), [[older, 200]]);
    assert.equal(await listing(), "sold");
    assert.equal((await run()).code, "within_limits");
    assert.deepEqual(await owned(), [{ id: newest }]);
    assert.deepEqual(await credits(), [{
      team_id: SELLER, amount: 200, delta: 200, idempotency_key: `squad_auto_sale:${id(73)}:${older}`,
      actor_type: "cron", source_path: "squadEnforcement.executeAutoSale",
      reason_code: "squad_auto_sale", related_entity_type: "season",
    }]);
  });
}

test("#9618: kun service_role kan sælge, forkert ejer og genbrugt nøgle ruller tilbage", async (t) => {
  const db = await setup(t, "prod");
  await db.exec(await readFile(AUTO_SALE, "utf8"));
  const rider = id(74);
  await db.query("INSERT INTO riders(id, team_id, ai_team_id, market_value) VALUES ($1,$2,$3,200)", [rider, SELLER, OTHER]);
  const sell = team => db.query("SELECT squad_auto_sale_atomic($1,$2,$3,'{}')", [team, rider, id(75)]);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(() => sell(SELLER), { code: "42501" });
    await db.exec("RESET ROLE");
  }
  await db.exec("SET ROLE service_role");
  await assert.rejects(() => sell(BUYER), { code: "P0002" });
  await sell(SELLER);
  await assert.rejects(() => sell(SELLER), { code: "P0002" });
  await db.exec("RESET ROLE");
  const owner = async () => (await db.query("SELECT team_id FROM riders WHERE id = $1", [rider])).rows[0].team_id;
  assert.equal(await owner(), OTHER);
  // Selv hvis rytteren er kommet tilbage, skal den unikke nøgle rulle flytningen tilbage.
  await db.query("UPDATE riders SET team_id = $1 WHERE id = $2", [SELLER, rider]);
  await assert.rejects(() => sell(SELLER), { code: "23505" });
  assert.equal(await owner(), SELLER);
  assert.equal(await balance(db, SELLER), 1000200);
  assert.equal((await db.query("SELECT * FROM finance_transactions")).rows.length, 1);
});

for (const mode of MODES) {
  test(`#9390 hole 1 (${mode}): a debit cannot spend the money locked in a lead`, async (t) => {
    const db = await setup(t, mode);
    await auction(db, { price: 800000 });
    const outcome = await attempt(() => db.query(
      "SELECT public.increment_balance_with_audit($1, -500000, $2::jsonb)",
      [BUYER, JSON.stringify({ type: "admin_adjustment", amount: -500000, idempotency_key: "t1" })]));
    expectOpenThenClosed(mode, outcome, /insufficient_available_balance/);
    // A direct balance write without a finance row is held to the same floor.
    const direct = await attempt(() => db.query("UPDATE public.teams SET balance = 100000 WHERE id = $1", [BUYER]));
    expectOpenThenClosed(mode, direct, /insufficient_available_balance/);
  });

  test(`#9390 hole 1 (${mode}): the winner's own payment is measured without that auction`, async (t) => {
    const db = await setup(t, mode);
    const { auctionId } = await auction(db, { price: 800000 });
    await auction(db, { price: 100000 });
    await db.query("SELECT public.increment_balance_with_audit($1, -800000, $2::jsonb)", [BUYER, JSON.stringify({
      type: "transfer_out", amount: -800000, reason_code: "auction_winner_payment", related_entity_type: "auction",
      related_entity_id: auctionId, idempotency_key: `auction_winner:${auctionId}`,
    })]);
    assert.equal(await balance(db, BUYER), 200000);
    // Over-committed (allowed today: a lowered autobid): the payment still lands,
    // because the rider has already moved to the winner when it is made.
    await db.query("UPDATE public.auctions SET status = 'completed' WHERE id = $1", [auctionId]);
    const { auctionId: second } = await auction(db, { price: 50000 });
    await db.query("UPDATE public.auctions SET current_price = 900000 WHERE id NOT IN ($1, $2)", [auctionId, second]);
    await db.query("SELECT public.increment_balance_with_audit($1, -50000, $2::jsonb)", [BUYER, JSON.stringify({
      type: "transfer_out", amount: -50000, reason_code: "auction_winner_payment", related_entity_type: "auction",
      related_entity_id: second, idempotency_key: `auction_winner:${second}`,
    })]);
    assert.equal(await balance(db, BUYER), 150000);
  });

  test(`#9390 hole 2 (${mode}): a fixed expense waits until money is free`, async (t) => {
    const db = await setup(t, mode);
    const { auctionId } = await auction(db, { price: 800000 });
    await db.query("SELECT public.increment_balance_with_audit($1, -500000, $2::jsonb)",
      [BUYER, JSON.stringify({ type: "salary", amount: -500000, idempotency_key: "wage:1" })]);
    if (mode !== "on") {
      // The hole: the salary took money the lead needs, so the close would fall.
      assert.equal(await balance(db, BUYER), 500000);
      return;
    }
    assert.equal(await balance(db, BUYER), 1000000);
    const debt = (await db.query("SELECT public.team_market_commitment($1) AS c", [BUYER])).rows[0].c;
    assert.equal(Number(debt), 1300000, "spend checks count the full waiting expense");
    // Codex P1 (21a38ea): a voluntary purchase cannot take money the expense is owed,
    // even though the discretionary guard measures after the debit.
    assert.match(await attempt(() => db.query("SELECT public.increment_balance_with_audit($1, -100000, $2::jsonb)",
      [BUYER, JSON.stringify({ type: "facility_purchase", amount: -100000, idempotency_key: "upgrade:1" })])),
      /insufficient_available_balance/);
    // A second call with the same key does not store it twice.
    await db.query("SELECT public.increment_balance_with_audit($1, -500000, $2::jsonb)",
      [BUYER, JSON.stringify({ type: "salary", amount: -500000, idempotency_key: "wage:1" })]);
    assert.equal(Number((await db.query("SELECT count(*) AS n FROM public.team_deferred_charges_9390")).rows[0].n), 1);
    // The waiting debt counts against a new bid.
    const { auctionId: other } = await auction(db, { bidder: OTHER, price: 1000 });
    assert.match(await attempt(() => db.query("INSERT INTO public.auction_bids(auction_id, team_id, amount) VALUES ($1, $2, 2000)", [other, BUYER])),
      /insufficient_available_balance/);
    // A smaller, newer expense that would fit waits behind the older one.
    await db.query("SELECT public.increment_balance_with_audit($1, -10000, $2::jsonb)",
      [BUYER, JSON.stringify({ type: "upkeep", amount: -10000, idempotency_key: "upkeep:1" })]);
    assert.equal(await balance(db, BUYER), 1000000);
    // Still locked: nothing is paid.
    assert.equal((await db.query("SELECT public.settle_deferred_charges_9390($1) AS n", [BUYER])).rows[0].n, 0);
    // The auction is paid and closes; then the expense is paid in full.
    await db.query("SELECT public.increment_balance_with_audit($1, -800000, $2::jsonb)", [BUYER, JSON.stringify({
      type: "transfer_out", amount: -800000, reason_code: "auction_winner_payment", related_entity_type: "auction",
      related_entity_id: auctionId, idempotency_key: `auction_winner:${auctionId}`,
    })]);
    await db.query("UPDATE public.auctions SET status = 'completed' WHERE id = $1", [auctionId]);
    assert.equal((await db.query("SELECT public.settle_all_deferred_charges_9390() AS n")).rows[0].n, 2);
    assert.equal(await balance(db, BUYER), -310000);
    const row = (await db.query("SELECT amount, after_balance, metadata FROM public.finance_transactions WHERE idempotency_key = 'wage:1'")).rows[0];
    assert.equal(Number(row.amount), -500000);
    assert.equal(Number(row.after_balance), -300000);
    assert.ok(row.metadata.deferred_9390_at);
  });

  test(`#9390 hole 2 (${mode}): a waiting expense never stops an autobid reserved before it`, async (t) => {
    if (mode !== "on") return; // only the switch-on rule is under test
    const db = await setup(t, mode);
    const { auctionId } = await auction(db, { bidder: OTHER, price: 1000 });
    await db.query("INSERT INTO public.auction_proxy_bids(auction_id, team_id, max_amount) VALUES ($1, $2, 800000)", [auctionId, BUYER]);
    await db.query("SELECT public.increment_balance_with_audit($1, -500000, $2::jsonb)",
      [BUYER, JSON.stringify({ type: "salary", amount: -500000, idempotency_key: "wage:proxy" })]);
    // The autobid counters within its reserved ceiling.
    assert.equal(await attempt(() => db.query(
      "INSERT INTO public.auction_bids(auction_id, team_id, amount, is_proxy) VALUES ($1, $2, 2000, true)", [auctionId, BUYER])), "ok");
    // Raising the ceiling above what was reserved must also cover the waiting debt.
    assert.match(await attempt(() => db.query(
      "UPDATE public.auction_proxy_bids SET max_amount = 900000 WHERE auction_id = $1 AND team_id = $2", [auctionId, BUYER])),
      /insufficient_available_balance/);
  });

  test(`#9390 hole 5 (${mode}): the leader's autobid keeps the lead's seat`, async (t) => {
    if (mode !== "on") return; // only the switch-on rule is under test
    const db = await setup(t, mode);
    const { auctionId } = await auction(db, { price: 1000 });
    await db.query("INSERT INTO public.auction_proxy_bids(auction_id, team_id, max_amount) VALUES ($1, $2, 50000)", [auctionId, BUYER]);
    const { rows } = await db.query("SELECT reservation_squad FROM public.auction_proxy_bids WHERE auction_id = $1", [auctionId]);
    assert.equal(rows[0].reservation_squad, "senior");
  });

  test(`#9390 hole 3 (${mode}): a rider on auction cannot be moved, retired or deleted`, async (t) => {
    const db = await setup(t, mode);
    const { rider } = await auction(db);
    expectOpenThenClosed(mode, await attempt(() => db.query("UPDATE public.riders SET team_id = $2 WHERE id = $1", [rider, OTHER])), /rider_on_auction_9390/);
    expectOpenThenClosed(mode, await attempt(() => db.query("UPDATE public.riders SET is_retired = true WHERE id = $1", [rider])), /rider_on_auction_9390/);
    if (mode === "on") {
      assert.match(await attempt(() => db.query("DELETE FROM public.riders WHERE id = $1", [rider])), /rider_on_auction_9390/);
      // The settlement itself: the rider goes to the leader.
      assert.equal(await attempt(() => db.query("UPDATE public.riders SET team_id = $2 WHERE id = $1", [rider, BUYER])), "ok");
    }
  });

  test(`#9390 hole 4 (${mode}): no bid gets in after the close has claimed the auction`, async (t) => {
    const db = await setup(t, mode);
    const { auctionId } = await auction(db, { bidder: OTHER, price: 100000 });
    if (mode !== "prod") {
      await db.query("SELECT public.claim_auction_finalization_9390($1)", [auctionId]);
    } else {
      // Prod has no claim: the close reads the row while a bid with an earlier
      // client clock is still on its way.
      await db.query("UPDATE public.auctions SET calculated_end = now() WHERE id = $1", [auctionId]);
    }
    const outcome = await attempt(() => db.query(
      "INSERT INTO public.auction_bids(auction_id, team_id, amount, bid_time) VALUES ($1, $2, 200000, now() - interval '1 second')",
      [auctionId, BUYER]));
    // off: claim ran but the clock check is off, so the late bid still lands.
    expectOpenThenClosed(mode, outcome, /auction_expired_at_insert/);
  });

  test(`#9390 hole 4b (${mode}): a youth seat is counted the same way at bid and at close`, async (t) => {
    const db = await setup(t, mode);
    await riders(db, BUYER, 29);
    await riders(db, BUYER, 29, { squad: "junior", academy: true, birthdate: "2014-01-01" });
    // Academy rider whose move into the junior squad waits for a stage race:
    // he still fills a senior seat, and the close (count_team_squad_members)
    // also counts him as junior.
    await riders(db, BUYER, 1, { squad: "senior", academy: true, birthdate: "2014-01-01" });
    const closeCount = (await db.query("SELECT public.count_team_squad_members($1, 'junior') AS n", [BUYER])).rows[0].n;
    assert.equal(Number(closeCount), 30, "the close sees a full junior squad");
    const outcome = await attempt(() => auction(db, { birthdate: "2014-06-15", price: 1000 }));
    expectOpenThenClosed(mode, outcome, /squad_full/);
  });

  test(`#9390 hole 5 (${mode}): an autobid takes its seat at once`, async (t) => {
    const db = await setup(t, mode);
    await riders(db, BUYER, 29);
    const a1 = await auction(db, { bidder: OTHER, price: 1000 });
    const a2 = await auction(db, { bidder: OTHER, price: 1000 });
    await db.query("INSERT INTO public.auction_proxy_bids(auction_id, team_id, max_amount) VALUES ($1, $2, 50000)", [a1.auctionId, BUYER]);
    const outcome = await attempt(() => db.query(
      "INSERT INTO public.auction_proxy_bids(auction_id, team_id, max_amount) VALUES ($1, $2, 50000)", [a2.auctionId, BUYER]));
    // prod/off: both autobids stand, both can win, one seat: the second close falls.
    expectOpenThenClosed(mode, outcome, /squad_full/);
    if (mode === "on") {
      const seat = (await db.query("SELECT reservation_squad FROM public.auction_proxy_bids WHERE auction_id = $1", [a1.auctionId])).rows[0];
      assert.equal(seat.reservation_squad, "senior");
      // Raising the live autobid keeps its seat.
      assert.equal(await attempt(() => db.query("UPDATE public.auction_proxy_bids SET max_amount = 60000 WHERE auction_id = $1", [a1.auctionId])), "ok");
      // A lead by the same team elsewhere is also refused while the autobid holds the last seat.
      assert.match(await attempt(() => auction(db, { price: 1000 })), /squad_full/);
    }
  });

  test(`#9390 hole 6 (${mode}): original debt gate before #9670`, async (t) => {
    const db = await setup(t, mode);
    await db.query("UPDATE public.teams SET transfer_frozen = true WHERE id = $1", [BUYER]);
    expectOpenThenClosed(mode, await attempt(() => auction(db)), /team_transfer_frozen_9390/);
    if (mode === "prod") return; // the snapshot predates the #9390 trigger
    await db.exec(await readFile(new URL("../../database/2026-12-21-9670-covered-auction-start.sql", import.meta.url), "utf8"));
    assert.equal(await attempt(() => auction(db)), "ok");
    await db.query("UPDATE public.teams SET is_frozen = true WHERE id = $1", [BUYER]);
    expectOpenThenClosed(mode, await attempt(() => auction(db)), /team_transfer_frozen_9390/);
    await db.query("UPDATE public.teams SET transfer_frozen = true WHERE id = $1", [SELLER]);
    assert.equal(await attempt(() => auction(db, { bidder: null })), "ok");
  });
}

test("#9390: the rollback restores the prod bodies byte for byte", async (t) => {
  const db = await setup(t, "on");
  await db.exec(await readFile(ROLLBACK, "utf8"));
  const prod = await readFile(PROD, "utf8");
  for (const [, name, md5] of prod.matchAll(/^-- (\w+) md5\(prosrc\)=([0-9a-f]{32})$/gm)) {
    const { rows } = await db.query("SELECT prosrc FROM pg_proc WHERE proname = $1", [name]);
    assert.equal(rows.length, 1, name);
    assert.equal(createHash("md5").update(rows[0].prosrc).digest("hex"), md5, name);
  }
  const { rows } = await db.query("SELECT count(*) AS n FROM pg_proc WHERE proname LIKE '%9390%'");
  assert.equal(Number(rows[0].n), 0);
});
