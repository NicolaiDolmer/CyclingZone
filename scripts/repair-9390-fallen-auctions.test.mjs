import assert from "node:assert/strict";
import test from "node:test";
import { classifyFallenAuctions, run } from "./repair-9390-fallen-auctions.mjs";

const A = (id, extra = {}) => ({ id, status: "completed", current_bidder_id: "buyer", actual_end: "2026-08-01T00:00:00Z", ...extra });

test("#9390 repair: only unpaid, undelivered completed auctions with a winner are candidates", () => {
  const { candidates, deliveredUnpaid } = classifyFallenAuctions({
    auctions: [
      A("fell"),
      A("paid-by-key"),
      A("paid-youth-key"),
      A("paid-by-row"),
      A("delivered"),
      A("no-winner", { current_bidder_id: null }),
      A("cancelled", { status: "cancelled" }),
      A("other-team-paid"),
    ],
    financeRows: [
      { idempotency_key: "auction_winner:paid-by-key", amount: -1 },
      { idempotency_key: "youth_auction_winner:paid-youth-key", amount: -1 },
      { related_entity_type: "auction", related_entity_id: "paid-by-row", team_id: "buyer", amount: -5 },
      // The seller's credit is not the winner's payment.
      { related_entity_type: "auction", related_entity_id: "other-team-paid", team_id: "seller", amount: 5 },
    ],
    ownershipEvents: [{ related_entity_type: "auction", related_entity_id: "delivered" }],
  });
  assert.deepEqual(candidates.map((a) => a.id), ["fell", "other-team-paid"]);
  assert.deepEqual(deliveredUnpaid.map((a) => a.id), ["delivered"]);
});

function fakeSupabase(auctions) {
  const updates = [];
  return {
    updates,
    from(table) {
      const q = {
        _update: null,
        select() { return q; }, order() { return q; }, eq(col, v) { q[col] = v; return q; }, not() { return q; }, in() { return q; },
        range: () => q,
        update(patch) { q._update = patch; return q; },
        then(res, rej) {
          if (q._update) {
            updates.push({ id: q.id, ...q._update });
            return Promise.resolve({ data: [{ id: q.id }], error: null }).then(res, rej);
          }
          return Promise.resolve({ data: table === "auctions" ? auctions : [], error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

test("#9390 repair: dry-run writes nothing", async () => {
  const supabase = fakeSupabase([A("fell")]);
  const res = await run({ supabase, log: () => {} });
  assert.equal(res.candidates.length, 1);
  assert.equal(res.cancelled, 0);
  assert.equal(supabase.updates.length, 0);
});

test("#9390 repair: --apply refuses without an archive and archives before it writes", async () => {
  const supabase = fakeSupabase([A("fell")]);
  await assert.rejects(run({ supabase, apply: true, log: () => {} }), /archive/);
  assert.equal(supabase.updates.length, 0);
  const written = [];
  const res = await run({ supabase, apply: true, archivePath: "x.json", log: () => {}, write: async (p, body, opts) => { written.push([p, JSON.parse(body), opts]); } });
  assert.equal(written.length, 1);
  assert.equal(written[0][1].auctions[0].id, "fell");
  assert.deepEqual(written[0][2], { flag: "wx" }, "an existing archive is never overwritten");
  assert.equal(res.cancelled, 1);
  assert.deepEqual(supabase.updates, [{ id: "fell", status: "cancelled", cancelled_at: "2026-08-01T00:00:00Z", rider_market_value_at_close: null, rider_base_value_at_close: null }]);
});
