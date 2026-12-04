// Regression-tests for buildRiderHistory (offentlig rytter-handelshistorik).
// #1994: rider-loan-privacy-testene (PUBLIC_LOAN_STATUSES/#105) er fjernet
// sammen med selve udlåns-featuren — loan_agreements har 0 rows i prod og
// er afviklet. #785 no_sale-testen dækker en uafhængig del af historikken
// (auktioner) og er bevaret.

import test from "node:test";
import assert from "node:assert/strict";

const { buildRiderHistory } = await import("./riderHistory.js");

const RIDER = "rider-X";

function auctionRow({ id, winner, price, date, guaranteed = false, freeAgent = false }) {
  return {
    id,
    status: "completed",
    rider_id: RIDER,
    current_price: price,
    actual_end: date,
    created_at: date,
    is_guaranteed_sale: guaranteed,
    seller: freeAgent ? null : { id: "team-seller", name: "Seller Team", is_ai: false },
    winner: winner ? { id: winner, name: `Team ${winner}` } : null,
  };
}

function ownershipRow({ auctionId }) {
  return { rider_id: RIDER, related_entity_type: "auction", related_entity_id: auctionId };
}

// Simpel in-memory Supabase-mock: understøtter kun de kald buildRiderHistory
// selv laver (select/eq/in/or/order), filtreret på RIDER-scopede tabeller.
// Kæden er selv "thenable" (som den ægte Supabase query builder), så den kan
// awaites/lægges i Promise.all uanset om sidste kald er .order() eller .eq()
// (rider_ownership_events-forespørgslen har ikke noget .order()-kald).
function makeSupabase(tableData) {
  function buildQuery(table) {
    const filters = { in: null, eq: [] };
    function finish() {
      const rows = (tableData[table] || []).filter((row) => {
        if (filters.in && !filters.in.values.includes(row[filters.in.column])) return false;
        for (const { column, value } of filters.eq) {
          if (row[column] !== value) return false;
        }
        return true;
      });
      return Promise.resolve({ data: rows, error: null });
    }
    const chain = {
      select() { return chain; },
      or() { return chain; },
      in(column, values) { filters.in = { column, values }; return chain; },
      eq(column, value) { filters.eq.push({ column, value }); return chain; },
      order() { return chain; },
      limit() { return chain; },
      then(onResolve, onReject) { return finish().then(onResolve, onReject); },
    };
    return chain;
  }
  return { from(table) { return buildQuery(table); } };
}

test("riderHistory — auktion uden bud markeres no_sale med price null (#785)", async () => {
  // Gennemført auktion uden vinder = rytteren blev IKKE solgt. Historikken må
  // ikke vise "Ukendt vandt af X" med den umødte startpris som beløb.
  const supabaseWithAuctions = makeSupabase({
    auctions: [
      auctionRow({ id: "A-nobids", winner: null, price: 106000, date: "2026-05-13T00:00:00Z" }),
      auctionRow({ id: "A-sold", winner: "team-buyer", price: 50000, date: "2026-05-12T00:00:00Z" }),
      auctionRow({ id: "A-guaranteed", winner: null, price: 25000, date: "2026-05-11T00:00:00Z", guaranteed: true }),
    ],
    transfer_offers: [],
    swap_offers: [],
    rider_ownership_events: [],
  });

  const events = await buildRiderHistory(supabaseWithAuctions, RIDER);
  const auctionEvents = events.filter((e) => e.type === "auction");
  assert.equal(auctionEvents.length, 3);

  const noBids = auctionEvents.find((e) => e.date === "2026-05-13T00:00:00Z");
  assert.equal(noBids.no_sale, true, "ingen bud → no_sale");
  assert.equal(noBids.price, null, "umødt startpris må ikke vises som handelsbeløb");
  assert.equal(noBids.buyer, null);

  const sold = auctionEvents.find((e) => e.date === "2026-05-12T00:00:00Z");
  assert.equal(sold.no_sale, false);
  assert.equal(sold.price, 50000);

  const guaranteed = auctionEvents.find((e) => e.date === "2026-05-11T00:00:00Z");
  assert.equal(guaranteed.no_sale, false, "garanteret AI-salg er et salg, ikke no_sale");
  assert.equal(guaranteed.price, 25000);
});

test("riderHistory — phantom free-agent-vinder uden ownership-bekræftelse skjules bag en senere bekræftet auktion (#4297)", async () => {
  // Reproducerer prod-fundet fra #4297 (rytter 425b7604…): to free-agent-
  // auktioner samme dag, samme vinder/pris, kun den SIDSTE har en matchende
  // rider_ownership_events-række. Den første må ikke vises som et selvstændigt salg.
  const supabase = makeSupabase({
    auctions: [
      auctionRow({ id: "A-phantom", winner: "team-x", price: 67104, date: "2026-08-26T13:36:37Z", freeAgent: true }),
      auctionRow({ id: "A-real", winner: "team-x", price: 67104, date: "2026-08-26T15:58:20Z", freeAgent: true }),
    ],
    transfer_offers: [],
    swap_offers: [],
    rider_ownership_events: [ownershipRow({ auctionId: "A-real" })],
  });

  const events = await buildRiderHistory(supabase, RIDER);
  const auctionEvents = events.filter((e) => e.type === "auction");
  assert.equal(auctionEvents.length, 2, "begge rækker bevares i datalaget");

  const phantom = auctionEvents.find((e) => e.date === "2026-08-26T13:36:37Z");
  assert.equal(phantom.no_sale, true, "ubekræftet, overhalet free-agent-vind vises ikke som salg");
  assert.equal(phantom.price, null);

  const real = auctionEvents.find((e) => e.date === "2026-08-26T15:58:20Z");
  assert.equal(real.no_sale, false, "den ownership-bekræftede auktion forbliver et rigtigt salg");
  assert.equal(real.price, 67104);
});

test("riderHistory — free-agent-vind uden ownership-række FØR audit-loggens lancering vises stadig som salg", async () => {
  // rider_ownership_events blev først skrevet fra #3582 (2026-08-18). En
  // ældre auktion uden matchende række er IKKE en fejl — den må ikke skjules.
  const supabase = makeSupabase({
    auctions: [
      auctionRow({ id: "A-preAudit", winner: "team-x", price: 40000, date: "2026-06-29T20:02:05Z", freeAgent: true }),
    ],
    transfer_offers: [],
    swap_offers: [],
    rider_ownership_events: [],
  });

  const events = await buildRiderHistory(supabase, RIDER);
  const auctionEvents = events.filter((e) => e.type === "auction");
  assert.equal(auctionEvents.length, 1);
  assert.equal(auctionEvents[0].no_sale, false, "før 18/8 er manglende ownership-række forventet, ikke en fejl");
  assert.equal(auctionEvents[0].price, 40000);
});

test("riderHistory — legitim gentaget free-agent-cyklus (begge bekræftet) beholder begge salg", async () => {
  // Rytter vindes free → ejes en periode → kontrakt udløber → vindes free
  // igen af et andet hold. Begge auktioner ER bekræftet af hver deres
  // ownership-række og skal IKKE fjerne hinanden.
  const supabase = makeSupabase({
    auctions: [
      auctionRow({ id: "A-first", winner: "team-a", price: 30000, date: "2026-07-01T00:00:00Z", freeAgent: true }),
      auctionRow({ id: "A-second", winner: "team-b", price: 32000, date: "2026-09-01T00:00:00Z", freeAgent: true }),
    ],
    transfer_offers: [],
    swap_offers: [],
    rider_ownership_events: [ownershipRow({ auctionId: "A-first" }), ownershipRow({ auctionId: "A-second" })],
  });

  const events = await buildRiderHistory(supabase, RIDER);
  const auctionEvents = events.filter((e) => e.type === "auction");
  assert.equal(auctionEvents.every((e) => e.no_sale === false), true, "begge bekræftede salg forbliver synlige");
});

test("#9117: karrierevej — akademi, oprykning, udgange og fri-agent-kontrakt bliver egne rækker", async () => {
  const TA = { id: "team-a", name: "Academy Team" };
  const TB = { id: "team-b", name: "Other Team" };
  const supabase = makeSupabase({
    auctions: [auctionRow({ id: "A-fa", winner: "team-c", price: 158681, date: "2026-11-15T07:00:00Z", freeAgent: true })],
    transfer_offers: [],
    swap_offers: [],
    rider_ownership_events: [
      { rider_id: RIDER, related_entity_type: "auction", related_entity_id: "A-fa" },
      { id: "e1", rider_id: RIDER, reason: "fair_play_sanction", occurred_at: "2026-11-09T08:30:05Z", from_team: TB, to_team: null },
      { id: "e2", rider_id: RIDER, reason: "release", occurred_at: "2026-11-01T00:00:00Z", from_team: TA, to_team: null },
      { id: "e3", rider_id: RIDER, reason: "free_agent_signing", occurred_at: "2026-11-02T00:00:00Z", from_team: null, to_team: TB },
      { id: "e4", rider_id: RIDER, reason: "admin", occurred_at: "2026-11-03T00:00:00Z", from_team: TA, to_team: TB },
      { id: "e5", rider_id: RIDER, reason: "retirement", occurred_at: "2026-11-20T00:00:00Z", from_team: { id: "team-c", name: "Team team-c" }, to_team: null },
    ],
    academy_intake: [{ id: "i1", rider_id: RIDER, status: "signed", source: "intake", signing_fee: 6898, created_at: "2026-10-10T22:08:17Z", resolved_at: "2026-10-11T03:00:46Z", team: TA }],
    academy_graduation: [{ id: "g1", rider_id: RIDER, status: "promoted", from_squad: "junior", to_squad: "u23", created_at: "2026-10-25T20:46:08Z", resolved_at: "2026-10-27T15:21:17Z", team: TA }],
  });
  const events = await buildRiderHistory(supabase, RIDER);
  assert.deepEqual(events.map((e) => e.type), [
    "retirement", "auction", "sanction", "signing", "release", "promotion", "academy",
  ]);
  const academy = events.find((e) => e.type === "academy");
  assert.equal(academy.price, 6898);
  assert.equal(academy.team.name, "Academy Team");
  assert.equal(academy.date, "2026-10-11T03:00:46Z");
  const auction = events.find((e) => e.type === "auction");
  assert.equal(auction.seller_is_free_agent, true, "fri-agent-auktion: sælger er ikke 'Unknown'");
  assert.equal(events.find((e) => e.type === "sanction").team.id, "team-b");
});

test("#9117: handel og bytte sender status med, så karrierevejen kan vente på vinduet", async () => {
  const S = { id: "team-s", name: "Seller" };
  const B = { id: "team-b", name: "Buyer" };
  const supabase = makeSupabase({
    auctions: [],
    transfer_offers: [{ id: "t1", rider_id: RIDER, status: "window_pending", offer_amount: 1000, counter_amount: null, updated_at: "2026-11-20T00:00:00Z", buyer: B, seller: S }],
    swap_offers: [{ id: "s1", status: "accepted", cash_adjustment: 0, counter_cash: null, updated_at: "2026-11-21T00:00:00Z", offered_rider_id: RIDER, requested_rider_id: "other", proposing: S, receiving: B }],
    rider_ownership_events: [],
    academy_intake: [],
    academy_graduation: [],
  });
  const events = await buildRiderHistory(supabase, RIDER);
  assert.equal(events.find((e) => e.type === "transfer").status, "window_pending");
  assert.equal(events.find((e) => e.type === "swap").status, "accepted");
});
