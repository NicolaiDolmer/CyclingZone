import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeAvailableForBid,
  computeWorstCaseReservation,
  formatBidWarning,
  getAuctionLeaderId,
  getAuctionLeaderName,
  getAuctionSellerLabel,
  getFinishedAuctionWinner,
  isAuctionTimeExpired,
  isManagerSeller,
} from "./auctionLogic.js";

const SELLER = "team-seller";
const BUYER = "team-buyer";
const RIVAL = "team-rival";

function auction(overrides = {}) {
  return {
    seller_team_id: SELLER,
    is_guaranteed_sale: false,
    rider: { team_id: SELLER },
    seller: { name: "Seller Team" },
    current_bidder_id: null,
    current_bidder: null,
    ...overrides,
  };
}

test("isManagerSeller — kræver både seller_team_id og rider.team_id match", () => {
  assert.equal(isManagerSeller(auction(), SELLER), true);
  assert.equal(isManagerSeller(auction({ rider: { team_id: RIVAL } }), SELLER), false);
  assert.equal(isManagerSeller(auction({ seller_team_id: null }), SELLER), false);
  assert.equal(isManagerSeller(null, SELLER), false);
});

test("isManagerSeller — vundet KØB-auktion (initiator = vinder) er IKKE et salg (#1886)", () => {
  // seller_team_id = auktionens initiator (api.js), ikke den økonomiske sælger.
  // Når man starter en auktion for at KØBE en free agent, bliver man selv
  // seller_team_id OG current_bidder_id. Efter man vinder bliver rytteren ens,
  // så seller_team_id===mig && rider.team_id===mig — men man er KØBEREN, ikke
  // sælgeren. Diskriminator: en ægte sælger byder aldrig på sin egen rytter.
  const wonBuyAuction = auction({
    seller_team_id: BUYER,
    rider: { team_id: BUYER },
    current_bidder_id: BUYER,
  });
  assert.equal(isManagerSeller(wonBuyAuction, BUYER), false);

  // Ægte salg: man lister sin egen rytter; rival byder (eller ingen byder endnu).
  // current_bidder_id er aldrig én selv, så det forbliver et salg.
  assert.equal(isManagerSeller(auction({ current_bidder_id: null }), SELLER), true);
  assert.equal(isManagerSeller(auction({ current_bidder_id: RIVAL }), SELLER), true);
});

test("getAuctionLeaderId — aktiv bidder vinder over seller fallback", () => {
  assert.equal(
    getAuctionLeaderId(auction({ current_bidder_id: BUYER })),
    BUYER,
  );
});

test("getAuctionLeaderId — seller fallback gælder kun non-guaranteed listing hvor rider har forladt seller", () => {
  assert.equal(
    getAuctionLeaderId(auction({ rider: { team_id: RIVAL } })),
    SELLER,
  );
  assert.equal(
    getAuctionLeaderId(auction({ is_guaranteed_sale: true, rider: { team_id: RIVAL } })),
    null,
  );
  assert.equal(
    getAuctionLeaderId(auction({ rider: { team_id: SELLER } })),
    null,
  );
});

test("getAuctionLeaderName — bidder-navn prioriteres, ellers seller-navn ved fallback", () => {
  assert.equal(
    getAuctionLeaderName(auction({
      current_bidder_id: BUYER,
      current_bidder: { name: "Buyer Team" },
      rider: { team_id: RIVAL },
    })),
    "Buyer Team",
  );
  assert.equal(
    getAuctionLeaderName(auction({ rider: { team_id: RIVAL } })),
    "Seller Team",
  );
  assert.equal(getAuctionLeaderName(auction()), null);
});

test("getAuctionSellerLabel — manager-listing viser holdnavn, ellers AI", () => {
  assert.equal(getAuctionSellerLabel(auction()), "Seller Team");
  assert.equal(getAuctionSellerLabel(auction({ seller: null })), "Manager");
  assert.equal(getAuctionSellerLabel(auction({ rider: { team_id: RIVAL } })), "AI");
  assert.equal(getAuctionSellerLabel(auction({ seller_team_id: null })), "AI");
});

test("getAuctionSellerLabel — vundet KØB-auktion viser AI, ikke initiatorens navn (#1886)", () => {
  // Samme conflation som isManagerSeller: initiator==vinder på en købt rytter.
  // Sælger-kolonnen skal vise "AI" (rytteren kom fra fri agent/AI), ikke
  // køberens eget holdnavn.
  const wonBuyAuction = auction({
    seller_team_id: BUYER,
    rider: { team_id: BUYER },
    current_bidder_id: BUYER,
    seller: { name: "Buyer Team" },
  });
  assert.equal(getAuctionSellerLabel(wonBuyAuction), "AI");
});

test("formatBidWarning — squad-cap warning resolver i18n-key med beregnet bøde og point (#1170)", () => {
  const calls = [];
  const t = (key, params) => { calls.push({ key, params }); return `[${key}]`; };
  const message = formatBidWarning({
    code: "squad_capacity_exceeded",
    totalAfter: 32,
    maxRiders: 30,
    exceedBy: 2,
    finePerRider: 1500,
    penaltyPointsPerRider: 4,
  }, t);

  assert.equal(message, "[auctions:warning.squadCapacity]");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.totalAfter, 32);
  assert.equal(calls[0].params.maxRiders, 30);
  assert.equal(calls[0].params.exceedBy, 2);
  assert.equal(calls[0].params.fine, "3,000"); // formatNumber(1500 * 2)
  assert.equal(calls[0].params.points, 8);     // 4 * 2
});

test("formatBidWarning resolves a rejected proxy through the existing localized error", () => {
  const t = (key, params) => key === "errors:api.insufficient_balance_after_proxy"
    ? `Available after commitments: ${params.available}` : key;
  const message = formatBidWarning({ code: "proxy_rejected", errorCode: "insufficient_balance_after_proxy", errorParams: { available: 700 } }, t);
  assert.equal(message, "Available after commitments: 700");
  assert.equal(formatBidWarning({ code: "proxy_rejected", errorCode: "insufficient_balance_after_proxy" }), null);
});

test("formatBidWarning — ignorerer ukendte warning-koder og manglende t", () => {
  const t = () => "skal-ikke-kaldes";
  assert.equal(formatBidWarning({ code: "other_warning" }, t), null);
  assert.equal(formatBidWarning(null, t), null);
  // Uden t (defensive): ingen crash, bare null.
  assert.equal(formatBidWarning({ code: "squad_capacity_exceeded", exceedBy: 1, finePerRider: 1, penaltyPointsPerRider: 1 }), null);
});

// ── #1184: worst-case reservation + tilgængelig-for-bud (klient-spejl af #44) ──

test("computeWorstCaseReservation — leading tæller MAX(pris, eget loft), ikke-leading tæller loft", () => {
  const auctions = [
    auction({ current_bidder_id: BUYER, current_price: 200_000 }),                       // leading uden proxy → 200k
    auction({ current_bidder_id: BUYER, current_price: 100_000, myProxyMax: 500_000 }),  // leading med proxy → 500k
    auction({ current_bidder_id: RIVAL, current_price: 50_000, myProxyMax: 300_000 }),   // ikke-leading med proxy → 300k
    auction({ current_bidder_id: RIVAL, current_price: 999_999 }),                       // ikke involveret → 0
  ];
  assert.equal(computeWorstCaseReservation(auctions, BUYER), 1_000_000);
  assert.equal(computeWorstCaseReservation([], BUYER), 0);
  assert.equal(computeWorstCaseReservation(null, BUYER), 0);
});

test("computeWorstCaseReservation — egen-rytter-listing uden bud reserverer IKKE penge", () => {
  // getAuctionLeaderId returnerer null for own-rider-listing → ingen finansiel forpligtelse.
  const ownListing = auction({ seller_team_id: BUYER, rider: { team_id: BUYER }, current_price: 400_000 });
  assert.equal(computeWorstCaseReservation([ownListing], BUYER), 0);
});

test("computeAvailableForBid — ny auktion: saldo minus hele reservationen", () => {
  const target = auction({ current_bidder_id: RIVAL, current_price: 100_000 });
  assert.equal(
    computeAvailableForBid({ balance: 1_000_000, reservedBalance: 300_000, auction: target, myTeamId: BUYER }),
    700_000,
  );
});

test("computeAvailableForBid — hæv eget førende bud: egen andel på DENNE auktion ekskluderes (backend-semantik)", () => {
  // Leder selv target-auktionen på 200k; reservation 300k inkluderer de 200k.
  // Et nyt bud erstatter de 200k — så kun 100k (andre auktioner) trækkes fra.
  const target = auction({ current_bidder_id: BUYER, current_price: 200_000 });
  assert.equal(
    computeAvailableForBid({ balance: 1_000_000, reservedBalance: 300_000, auction: target, myTeamId: BUYER }),
    900_000,
  );
});

test("computeAvailableForBid — eget autobud-loft på target ekskluderes også", () => {
  const target = auction({ current_bidder_id: RIVAL, current_price: 100_000, myProxyMax: 250_000 });
  assert.equal(
    computeAvailableForBid({ balance: 1_000_000, reservedBalance: 250_000, auction: target, myTeamId: BUYER }),
    1_000_000,
  );
});

// ── #3110: byd-knappen skal disable PRÆCIS ved countdown-grænsen 0 ──────────

test("isAuctionTimeExpired — false mens der stadig er tid tilbage (1ms før deadline)", () => {
  const end = "2026-08-04T12:00:00.000Z";
  const now = new Date("2026-08-04T11:59:59.999Z");
  assert.equal(isAuctionTimeExpired(end, now), false);
});

test("isAuctionTimeExpired — true PRÆCIS i samme millisekund som deadline (>=, matcher backend isAuctionExpired)", () => {
  const end = "2026-08-04T12:00:00.000Z";
  const now = new Date("2026-08-04T12:00:00.000Z");
  assert.equal(isAuctionTimeExpired(end, now), true);
});

test("isAuctionTimeExpired — true efter deadline er passeret", () => {
  const end = "2026-08-04T12:00:00.000Z";
  const now = new Date("2026-08-04T12:00:05.000Z");
  assert.equal(isAuctionTimeExpired(end, now), true);
});

test("isAuctionTimeExpired — manglende calculated_end blokerer aldrig (defensiv default)", () => {
  assert.equal(isAuctionTimeExpired(null), false);
  assert.equal(isAuctionTimeExpired(undefined), false);
});

test("computeAvailableForBid — klamper til 0 og tåler manglende input", () => {
  const target = auction({ current_bidder_id: RIVAL });
  assert.equal(
    computeAvailableForBid({ balance: 100_000, reservedBalance: 500_000, auction: target, myTeamId: BUYER }),
    0,
  );
  assert.equal(
    computeAvailableForBid({ balance: null, reservedBalance: null, auction: target, myTeamId: BUYER }),
    0,
  );
});

test("#8784 (kontrol 18/12): vinderen af en afsluttet auktion kommer kun fra auktionens egne data", () => {
  // Uden bud: ingen vinder, heller ikke sælgeren, uanset hvor rytteren er nu.
  for (const teamId of [BUYER, RIVAL, null, SELLER]) {
    assert.deepEqual(getFinishedAuctionWinner(auction({ status: "completed", current_bidder_id: null, rider: { team_id: teamId } })), { id: null, name: null });
  }
  const won = auction({ status: "completed", current_bidder_id: RIVAL, current_bidder: { id: RIVAL, name: "Rival CC" }, rider: { team_id: BUYER } });
  assert.deepEqual(getFinishedAuctionWinner(won), { id: RIVAL, name: "Rival CC" });
});
