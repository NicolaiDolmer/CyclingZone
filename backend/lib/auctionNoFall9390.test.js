// #9390: backend side of the switch. Database rules are covered by
// auctionNoFall9390.pglite.test.js.
import assert from "node:assert/strict";
import test from "node:test";
import { auctionNoFallCode, isAuctionNoFallValueOn, settleDeferredCharges9390 } from "./auctionNoFall9390.js";

test("#9390: only on/true turns the switch on", () => {
  assert.equal(isAuctionNoFallValueOn("on"), true);
  assert.equal(isAuctionNoFallValueOn(true), true);
  for (const v of [undefined, null, "off", false, "beta", "true"]) assert.equal(isAuctionNoFallValueOn(v), false);
});

test("#9390: database refusals map to their codes", () => {
  assert.equal(auctionNoFallCode({ code: "P0001", message: "rider_on_auction_9390: rider x is on auction y" }), "rider_on_auction_9390");
  assert.equal(auctionNoFallCode({ code: "P0001", message: "team_transfer_frozen_9390" }), "team_transfer_frozen_9390");
  assert.equal(auctionNoFallCode({ code: "P0001", message: "market_gate_6181:squad_full" }), null);
  assert.equal(auctionNoFallCode({ code: "23505", message: "rider_on_auction_9390" }), null);
  assert.equal(auctionNoFallCode(null), null);
});

test("#9390: settlement runs once per team and survives a failing team", async () => {
  const calls = [];
  const supabase = {
    rpc: async (name, args) => {
      calls.push(args.p_team_id);
      return args.p_team_id === "bad" ? { data: null, error: { message: "boom" } } : { data: 2, error: null };
    },
  };
  const errors = [];
  const paid = await settleDeferredCharges9390(supabase, ["a", null, "a", "bad", "b"], { onError: (e) => errors.push(e.teamId) });
  assert.deepEqual(calls, ["a", "bad", "b"]);
  assert.equal(paid, 4);
  assert.deepEqual(errors, ["bad"]);
});

function flagClient({ on, auction = null, expired = [] }) {
  const log = [];
  const supabase = {
    log,
    rpc: async (name) => {
      log.push(`rpc:${name}`);
      if (name === "claim_auction_finalization_9390") return { data: { claimed: true, status: "active", reservation_squad: "senior" }, error: null };
      return { data: 0, error: null };
    },
    from(table) {
      log.push(`from:${table}`);
      const chain = {
        select: () => chain, eq: () => chain, in: () => chain, is: () => chain, not: () => chain,
        lte: async () => ({ data: expired, error: null }),
        limit: async () => ({ data: [], error: null }),
        maybeSingle: async () => ({ data: table === "app_config" ? (on ? { value: "on" } : null) : auction, error: null }),
        then: (res) => Promise.resolve({ data: [], error: null }).then(res),
      };
      return chain;
    },
  };
  return supabase;
}

test("#9390: with the switch on, the close claims the auction before reading it", async () => {
  const { finalizeAuctionById } = await import("./auctionFinalization.js");
  const on = flagClient({ on: true });
  const res = await finalizeAuctionById({ supabase: on, auctionId: "a1", notifyTeamOwner: async () => {} });
  assert.equal(res.code, "not_found");
  const claimAt = on.log.indexOf("rpc:claim_auction_finalization_9390");
  assert.ok(claimAt >= 0 && claimAt < on.log.indexOf("from:auctions"));
  const off = flagClient({ on: false });
  await finalizeAuctionById({ supabase: off, auctionId: "a1", notifyTeamOwner: async () => {} });
  assert.equal(off.log.includes("rpc:claim_auction_finalization_9390"), false);
});

test("#9390: the auctions cron pays waiting expenses only with the switch on", async () => {
  const { finalizeExpiredAuctions } = await import("./auctionFinalization.js");
  const on = flagClient({ on: true });
  await finalizeExpiredAuctions({ supabase: on, notifyTeamOwner: async () => {} });
  assert.ok(on.log.includes("rpc:settle_all_deferred_charges_9390"));
  const off = flagClient({ on: false });
  await finalizeExpiredAuctions({ supabase: off, notifyTeamOwner: async () => {} });
  assert.equal(off.log.includes("rpc:settle_all_deferred_charges_9390"), false);
});
