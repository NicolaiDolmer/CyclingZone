// #9670: exercise the registered handler including the actual start-bid RPC.
import test from "node:test";
import assert from "node:assert/strict";
import { productionDatabase2176, migrationSource2176 } from "./__fixtures__/marketBeta2176Db.js";
import { purchase } from "./__fixtures__/coveredPurchase9670.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { autoAcceptAuctionEnd, registerAutoAcceptRoutes } from "./autoAccept2176.js";
import { DEFAULT_AUCTION_CONFIG } from "./auctionEngine.js";

const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const now = new Date("2026-12-21T11:00:00Z");
const price = 500_000;
const migration = "2026-12-21-9670-covered-auction-start.sql";

test("#9670: auto-accept checks available money with a pre-existing debt marker", async t => {
  const db = await productionDatabase2176(t);
  await db.exec(`
    ALTER TABLE teams ADD transfer_frozen boolean DEFAULT false, ADD is_frozen boolean DEFAULT false;
    UPDATE teams SET transfer_frozen = true, balance = ${price} WHERE id = '${id(1)}';
    UPDATE app_config SET value='"on"' WHERE key IN ('auto_accept_enabled','market_commitment_6181');
    UPDATE transfer_listings SET asking_price = ${price}, auto_accept_price = ${price};
    INSERT INTO riders(id, team_id) SELECT gen_random_uuid(), '${id(4)}' FROM generate_series(1,20);
    INSERT INTO app_config(key,value) VALUES ('auction_no_fall_9390','"on"');
  `);
  const noFall = await migrationSource2176("2026-12-20-9390-auction-no-fall.sql");
  await db.exec(noFall.match(/CREATE OR REPLACE FUNCTION public\.auction_no_fall_9390_on\(\)[\s\S]*?\$\$;/)[0]);
  await db.exec(await migrationSource2176(migration));
  await db.exec(noFall.match(/CREATE TRIGGER a_auction_start_frozen_gate_9390[\s\S]*?;/)[0]);
  const supabase = createPgFixtureClient(db, { rpcQueries: {
    start_auto_accept_auction_bid: p => [
      "SELECT start_auto_accept_auction_bid($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11::uuid[],$12,$13) AS result",
      [p.p_listing_id, p.p_buyer_team_id, p.p_expected_rider_id, p.p_expected_seller_team_id, p.p_expected_rider_value,
        p.p_expected_price, p.p_duration_minutes, p.p_calculated_end, p.p_max_riders, p.p_min_seller_riders,
        p.p_seller_at_risk_rider_ids, p.p_now, p.p_bid_amount],
    ],
  } });
  let handle;
  registerAutoAcceptRoutes({ get() {}, put() {}, post(path, ...handlers) {
    assert.equal(path, "/transfers/:id/auto-accept");
    handle = handlers.at(-1);
  } }, {
    supabase, now: () => now, assertMarketOpen: async () => true, assertAccountMayTrade: () => true,
    getAuctionConfig: async () => DEFAULT_AUCTION_CONFIG, getActiveSeasonNumber: async () => 1,
    marketState: async () => ({ squad_limits: { max: 30 } }), atRiskRiders: async () => [],
    signingAllowed: async () => null, seasonBoundary: async () => null,
    announce: async () => {}, recordIdentity: () => {},
  });
  const team = (await db.query("SELECT * FROM teams WHERE id=$1", [id(1)])).rows[0];
  const tryBid = async bid => {
    const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
    await handle({ team, params: { id: id(701) }, body: {
      expected_rider_id: id(101), expected_price: price, bid_amount: bid, duration_minutes: 60,
      expected_end_at: autoAcceptAuctionEnd(now, DEFAULT_AUCTION_CONFIG, 60).toISOString(),
    } }, res);
    return res;
  };
  assert.equal((await tryBid(price + 1)).body.errorCode, "start_bid_exceeds_balance");
  assert.deepEqual((await db.query("SELECT * FROM auctions")).rows, []);
  const accepted = await tryBid(price);
  assert.equal(accepted.code, 201);
  assert.deepEqual((await db.query("SELECT current_bidder_id, current_price FROM auctions")).rows,
    [{ current_bidder_id: team.id, current_price: price }]);

  // A marked seller is paid at once, and the money is his.
  await db.exec(`UPDATE teams SET transfer_frozen=true, balance=0 WHERE id='${id(4)}'; UPDATE teams SET balance=${price} WHERE id='${id(2)}';
    INSERT INTO riders(id,team_id) VALUES ('${id(208)}','${id(4)}')`);
  assert.equal((await purchase(db, { seller: id(4), buyer: id(2), rider: id(208), deal: id(902), amount: price, now })).payment_handled, true);
  assert.deepEqual((await db.query("SELECT id, balance FROM teams WHERE id = ANY($1::uuid[]) ORDER BY id", [[id(2), id(4)]])).rows,
    [{ id: id(2), balance: 0 }, { id: id(4), balance: price }]);
  await db.exec(`UPDATE teams SET balance=${price} WHERE id='${id(2)}'`);

  // A deferred sale is not free buying power for the marked seller.
  await db.exec(`
    UPDATE teams SET transfer_frozen=true, balance=0 WHERE id='${id(4)}';
    INSERT INTO app_config(key,value) VALUES ('sale_escrow_enabled','"on"') ON CONFLICT(key) DO UPDATE SET value=excluded.value;
    INSERT INTO riders(id,team_id) VALUES ('${id(209)}','${id(4)}'), ('${id(210)}','${id(3)}');
  `);
  const parked = { seller: id(4), buyer: id(2), rider: id(209), deal: id(903), amount: price, now, defer: true };
  assert.equal((await purchase(db, parked)).payment_handled, true);
  assert.deepEqual((await db.query("SELECT status FROM sale_escrows WHERE deal_id=$1", [parked.deal])).rows, [{ status: "held" }]);
  assert.equal((await db.query("SELECT balance FROM teams WHERE id=$1", [parked.seller])).rows[0].balance, 0);
  const spend = { seller: id(3), buyer: parked.seller, rider: id(210), deal: id(904), amount: price, now };
  assert.equal((await purchase(db, spend)).status, "buyer_insufficient_balance");
  const release = async () => (await db.query(
    "SELECT settle_sale_escrow(id, 'release', NULL, $2) AS result FROM sale_escrows WHERE deal_id=$1",
    [parked.deal, now.toISOString()])).rows[0].result.status;
  assert.equal(await release(), "released");
  assert.equal(await release(), "already_settled");
  assert.equal((await db.query("SELECT balance FROM teams WHERE id=$1", [parked.seller])).rows[0].balance, price);
  assert.equal((await purchase(db, spend)).payment_handled, true);
  assert.equal((await db.query("SELECT balance FROM teams WHERE id=$1", [parked.seller])).rows[0].balance, 0);
});
