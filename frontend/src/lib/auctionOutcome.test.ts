// #9690: den fælles regel for afsluttede auktioner (lib/auctionOutcome.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isMyGuaranteedSale, isMyPurchase, isMySale, isSelfPurchase, type AuctionOutcomeFields } from "./auctionOutcome.ts";

const ME = "team-me";
const OTHER = "team-other";
const THIRD = "team-third";

const outcome = (a: AuctionOutcomeFields & { rider?: { team_id: string | null } }) => ({
  self: isSelfPurchase(a, ME),
  bought: isMyPurchase(a, ME),
  sold: isMySale(a, ME),
  guaranteed: isMyGuaranteedSale(a, ME),
});
const NONE = { self: false, bought: false, sold: false, guaranteed: false };

test("rytterens hold i dag ændrer intet: kun vinder og sælger tæller", () => {
  for (const riderTeam of [ME, OTHER, THIRD, null]) {
    const rider = { team_id: riderTeam };
    assert.deepEqual(outcome({ seller_team_id: OTHER, current_bidder_id: ME, rider }), { ...NONE, bought: true }, `købt, rytter hos ${riderTeam}`);
    assert.deepEqual(outcome({ seller_team_id: null, current_bidder_id: ME, rider }), { ...NONE, bought: true }, `fri rytter købt, rytter hos ${riderTeam}`);
    assert.deepEqual(outcome({ seller_team_id: ME, current_bidder_id: OTHER, rider }), { ...NONE, sold: true }, `solgt, rytter hos ${riderTeam}`);
    assert.deepEqual(outcome({ seller_team_id: ME, current_bidder_id: null, rider }), NONE, `uden bud, rytter hos ${riderTeam}`);
    assert.deepEqual(outcome({ seller_team_id: ME, current_bidder_id: null, is_guaranteed_sale: true, rider }), { ...NONE, guaranteed: true }, `garanteret, rytter hos ${riderTeam}`);
    assert.deepEqual(outcome({ seller_team_id: OTHER, current_bidder_id: THIRD, rider }), NONE, `tabt, rytter hos ${riderTeam}`);
    assert.deepEqual(outcome({ seller_team_id: ME, current_bidder_id: ME, rider }), { ...NONE, self: true }, `intern handel, rytter hos ${riderTeam}`);
  }
});

test("et garanteret salg med en vinder er et almindeligt salg", () => {
  assert.deepEqual(outcome({ seller_team_id: ME, current_bidder_id: OTHER, is_guaranteed_sale: true }), { ...NONE, sold: true });
});

test("en andens garanterede salg er ikke mit", () => {
  assert.deepEqual(outcome({ seller_team_id: OTHER, current_bidder_id: null, is_guaranteed_sale: true }), NONE);
});

test("uden mit hold er intet mit", () => {
  const a = { seller_team_id: null, current_bidder_id: null, is_guaranteed_sale: true };
  for (const teamId of [null, undefined, ""]) {
    assert.equal(isMyPurchase(a, teamId), false);
    assert.equal(isMySale(a, teamId), false);
    assert.equal(isSelfPurchase(a, teamId), false);
    assert.equal(isMyGuaranteedSale(a, teamId), false);
  }
});
