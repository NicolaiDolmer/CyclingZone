// #9670: the season and the purchase run in the same DB. Reuse the market
// fixture's migrated function definitions, including later changes to #2176.
import assert from "node:assert/strict";
import { productionDatabase2176, migrationSource2176, MARKET_ATOMIC_2176 } from "./marketBeta2176Db.js";
import { PROD_TRIGGERS } from "./auctionNoFall9390Db.js";
import { FINANCE_ACTOR_TYPE, FINANCE_RELATED_ENTITY } from "../economyConstants.js";

export async function setupPurchases(t, db, sql) {
  const market = await productionDatabase2176(t);
  await market.exec(await migrationSource2176(MARKET_ATOMIC_2176));
  const names = [
    "auto_accept_lock_teams", "auto_accept_pair_2176", "auto_accept_direct_price_issue_unlocked",
    "auto_accept_direct_price_issue", "team_outgoing_auction_rider_ids", "auto_accept_outgoing_2176",
    "auto_accept_seller_outgoing_rider_ids", "auto_accept_claim_transfer",
    "auto_accept_claim_transfer_at_price", "auto_accept_claim_transfer_paid",
  ];
  await db.exec(`
    ALTER TABLE riders ADD acquired_at timestamptz;
    ALTER TABLE transfer_listings ADD id uuid, ADD seller_team_id uuid, ADD auto_accept_price bigint;
    CREATE TABLE sale_escrows (deal_type text, deal_id uuid);
    INSERT INTO app_config VALUES ('auction_no_fall_9390','"on"'),('market_commitment_6181','"on"'),('auto_accept_enabled','"on"');
  `);
  for (const name of names) {
    const { rows } = await market.query(
      "SELECT pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = $1", [name]);
    assert.ok(rows.length, name);
    for (const { ddl } of rows) await db.exec(ddl);
  }
  await db.exec(PROD_TRIGGERS);
  const migration = sql("2026-12-21-9670-covered-auction-start.sql");
  await db.exec(migration);
  await db.exec(migration);
}

export async function purchase(db, { rider, seller, buyer, deal, amount, now, defer = false }) {
  const payload = (paying) => ({
    type: paying ? "transfer_out" : "transfer_in", amount: paying ? -amount : amount,
    actor_type: FINANCE_ACTOR_TYPE.API, source_path: paying ? "transferExecution.executeTransferOffer.payer" : "transferExecution.executeTransferOffer.payee",
    reason_code: paying ? "transfer_purchase" : "transfer_sale",
    related_entity_type: FINANCE_RELATED_ENTITY.TRANSFER, related_entity_id: deal,
    idempotency_key: (paying ? "transfer_buyer:" : "transfer_seller:") + deal,
  });
  const { rows: [row] } = await db.query(
    "SELECT auto_accept_claim_transfer_paid($1,$2,$3,$9,$4,'{}',0,'{}',30,$5,$6,$7,$8,'{}') AS result",
    [rider, seller, buyer, now.toISOString(), amount, deal, payload(true), payload(false), defer]);
  return row.result;
}
