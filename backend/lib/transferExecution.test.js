import test from "node:test";
import assert from "node:assert/strict";
import { computeFrozenSalary } from "./contractSeed.js";

import {
  SWAP_WITHDRAWABLE_STATUSES,
  confirmSwapOffer,
  confirmTransferOffer,
  getListingCancelIssue,
  getListingPriceUpdateIssue,
  getSwapCancelIssue,
  getSwapExecutionIssue,
  getSwapWithdrawIssue,
  getTransferCancelIssue,
  getTransferExecutionIssue,
} from "./transferExecution.js";
import { OPEN_SWAP_STATUSES } from "./auctionRules.ts";
import { flushDeferredTransfersForRace } from "./stageRaceTransferDefer.js";

test("getTransferExecutionIssue rejects a buyer that would exceed the squad max", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 2,
      total_count: 15,
      squad_limits: { min: 14, max: 20 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 2,
      total_count: 20,
      squad_limits: { min: 14, max: 20 },
    },
    price: 50,
  });

  assert.equal(issue?.code, "buyer_squad_full");
  assert.equal(issue?.maxRiders, 20);
});

test("getTransferExecutionIssue rejects a seller that would fall below the squad min", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 1,
      total_count: 20,
      squad_limits: { min: 20, max: 30 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 1,
      total_count: 24,
      squad_limits: { min: 20, max: 30 },
    },
    price: 50,
  });

  assert.equal(issue?.code, "seller_squad_too_small");
  assert.equal(issue?.minRiders, 20);
});

// #8015: contract expiry and retirement risk remain informational during sales.
test("getTransferExecutionIssue permits the last rider sale despite expiring contracts", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 3,
      future_count: 1,
      at_risk_count: 1,
      squad_limits: { min: 0, max: 30 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 3,
      total_count: 5,
      squad_limits: { min: 0, max: 30 },
    },
    price: 50,
  });

  // The final owned rider may leave even when other contracts are expiring.
  assert.equal(issue, null);
});

test("getTransferExecutionIssue tillader et salg der PRÆCIST rammer MIN_RIDERS_FOR_RACE efter kombineret risiko", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 3,
      future_count: 10,
      at_risk_count: 1,
      squad_limits: { min: 0, max: 30 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 3,
      total_count: 5,
      squad_limits: { min: 0, max: 30 },
    },
    price: 50,
  });

  // 10 - 1 - 1 = 8 = MIN_RIDERS_FOR_RACE → OK, ingen violation ved selve grænsen.
  assert.equal(issue, null);
});

test("getTransferExecutionIssue rejects when the seller no longer owns the rider", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "other-team" },
    sellerState: {
      id: "seller-team",
      division: 3,
      total_count: 9,
      squad_limits: { min: 8, max: 10 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 3,
      total_count: 8,
      squad_limits: { min: 8, max: 10 },
    },
    price: 50,
  });

  assert.equal(issue?.code, "seller_no_longer_owns_rider");
});

test("getTransferExecutionIssue rejects when the buyer can no longer afford the rider", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 3,
      total_count: 9,
      squad_limits: { min: 8, max: 10 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 49,
      division: 3,
      total_count: 8,
      squad_limits: { min: 8, max: 10 },
    },
    price: 50,
  });

  assert.equal(issue?.code, "buyer_insufficient_balance");
});

test("getTransferExecutionIssue returns null when the transfer is still valid", () => {
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 2,
      total_count: 15,
      squad_limits: { min: 14, max: 20 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 2,
      total_count: 18,
      squad_limits: { min: 14, max: 20 },
    },
    price: 50,
  });

  assert.equal(issue, null);
});

test("getSwapExecutionIssue rejects when one of the riders has moved", () => {
  const issue = getSwapExecutionIssue({
    swap: {
      proposing_team_id: "proposing-team",
      receiving_team_id: "receiving-team",
    },
    offered: { team_id: "proposing-team" },
    requested: { team_id: "someone-else" },
    proposingState: { balance: 500 },
    receivingState: { balance: 500 },
    cash: 0,
  });

  assert.equal(issue?.code, "requested_rider_moved");
});

test("getSwapExecutionIssue rejects when the payer no longer has the cash adjustment", () => {
  const issue = getSwapExecutionIssue({
    swap: {
      proposing_team_id: "proposing-team",
      receiving_team_id: "receiving-team",
    },
    offered: { team_id: "proposing-team" },
    requested: { team_id: "receiving-team" },
    proposingState: { balance: 25 },
    receivingState: { balance: 500 },
    cash: 50,
  });

  assert.equal(issue?.code, "proposing_insufficient_balance");
});

// ── #44: commitment-aware balance checks ─────────────────────────────────────

test("getTransferExecutionIssue blocks transfer når buyerCommitment ville pushe i underbalance", () => {
  // Køber har 500 balance + 460 i bud → 40 tilgængelig. Transfer 50 skal afvises.
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 3,
      total_count: 9,
      squad_limits: { min: 8, max: 10 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 3,
      total_count: 8,
      squad_limits: { min: 8, max: 10 },
    },
    price: 50,
    buyerCommitment: 460,
  });
  assert.equal(issue?.code, "buyer_insufficient_balance");
});

test("getTransferExecutionIssue accepterer transfer når buyer har nok available", () => {
  // 500 balance, 100 i bud → 400 tilgængelig. Transfer 50 OK.
  const issue = getTransferExecutionIssue({
    rider: { team_id: "seller-team" },
    sellerState: {
      id: "seller-team",
      division: 3,
      total_count: 9,
      squad_limits: { min: 8, max: 10 },
    },
    buyerState: {
      id: "buyer-team",
      balance: 500,
      division: 3,
      total_count: 8,
      squad_limits: { min: 8, max: 10 },
    },
    price: 50,
    buyerCommitment: 100,
  });
  assert.equal(issue, null);
});

test("getSwapExecutionIssue blocks cash-swap når proposingCommitment ville pushe i underbalance", () => {
  // Foreslående har 25 balance med 0 commitment → 25 tilgængelig. Cash 50 → afvist.
  // Med 25 balance + 0 commitment + 50 cash skulle issue også vises.
  const issue = getSwapExecutionIssue({
    swap: { proposing_team_id: "p", receiving_team_id: "r" },
    offered: { team_id: "p" },
    requested: { team_id: "r" },
    proposingState: { balance: 100 },
    receivingState: { balance: 500 },
    cash: 50,
    proposingCommitment: 60,
  });
  assert.equal(issue?.code, "proposing_insufficient_balance");
});

test("getSwapExecutionIssue blocks cash-swap når receivingCommitment ville pushe i underbalance", () => {
  // Modtagende har 100 balance + 80 commitment → 20 tilgængelig. Cash -50 → afvist.
  const issue = getSwapExecutionIssue({
    swap: { proposing_team_id: "p", receiving_team_id: "r" },
    offered: { team_id: "p" },
    requested: { team_id: "r" },
    proposingState: { balance: 500 },
    receivingState: { balance: 100 },
    cash: -50,
    receivingCommitment: 80,
  });
  assert.equal(issue?.code, "receiving_insufficient_balance");
});

test("getTransferCancelIssue blocks manager cancel after both parties accepted", () => {
  assert.equal(
    getTransferCancelIssue({
      status: "window_pending",
      buyer_confirmed: true,
      seller_confirmed: true,
    })?.code,
    "deal_already_accepted"
  );

  assert.equal(
    getTransferCancelIssue({
      status: "awaiting_confirmation",
      buyer_confirmed: true,
      seller_confirmed: false,
    }),
    null
  );
});

test("getSwapCancelIssue blocks manager cancel after both parties accepted", () => {
  assert.equal(
    getSwapCancelIssue({
      status: "window_pending",
      proposing_confirmed: true,
      receiving_confirmed: true,
    })?.code,
    "deal_already_accepted"
  );

  assert.equal(
    getSwapCancelIssue({
      status: "awaiting_confirmation",
      proposing_confirmed: true,
      receiving_confirmed: false,
    }),
    null
  );
});

// ── #3669: afvis et FORHANDLET bytte ─────────────────────────────────────────
// En spiller sendte et bytte-med-kontanter, modtageren bød tilbage (status
// "countered"), og "Afvis"-knappen svarede "Ugyldig handling": routens
// withdraw-gren accepterede kun status "pending". Et forhandlet bytte kunne
// derfor hverken gennemføres eller droppes. Testene låser BEGGE levende
// forhandlings-tilstande fast, ikke kun den der blev rapporteret.

// Præcis det tilbud fra bug-rapporten: rytter-mod-rytter MED kontant-komponent,
// modbudt af modtageren. `counter_cash` er sat, `cash_adjustment` er det
// oprindelige beløb — status er dét der afgør afvisningen.
const NEGOTIATED_SWAP = {
  id: "swap-3669",
  proposing_team_id: "T-proposing",
  receiving_team_id: "T-receiving",
  status: "countered",
  cash_adjustment: 250_000,
  counter_cash: 400_000,
};

test("#3669: forslagsstilleren kan afvise et FORHANDLET bytte (countered) — ikke længere invalid_action", () => {
  assert.equal(getSwapWithdrawIssue(NEGOTIATED_SWAP, { teamId: "T-proposing" }), null);
});

test("#3669: et ikke-forhandlet (pending) bytte kan stadig trækkes — ingen regression", () => {
  assert.equal(
    getSwapWithdrawIssue(
      { ...NEGOTIATED_SWAP, status: "pending", counter_cash: null },
      { teamId: "T-proposing" },
    ),
    null,
  );
});

test("#3669: modtageren må IKKE trække forslagsstillerens bytte — heller ikke det forhandlede", () => {
  assert.equal(
    getSwapWithdrawIssue(NEGOTIATED_SWAP, { teamId: "T-receiving" })?.code,
    "not_proposing_team",
  );
  // Et helt uvedkommende hold afvises på samme kode (routen svarer 403 før
  // withdraw-grenen, men guarden må ikke selv åbne en dør).
  assert.equal(
    getSwapWithdrawIssue(NEGOTIATED_SWAP, { teamId: "T-outsider" })?.code,
    "not_proposing_team",
  );
  assert.equal(getSwapWithdrawIssue(NEGOTIATED_SWAP, {})?.code, "not_proposing_team");
  assert.equal(getSwapWithdrawIssue(null, { teamId: "T-proposing" })?.code, "swap_not_found");
});

test("#3669: withdraw åbner IKKE afsluttede eller bekræftelses-tilstande (dér ejer cancel/admin flowet)", () => {
  for (const status of ["awaiting_confirmation", "window_pending", "accepted", "rejected", "withdrawn"]) {
    assert.equal(
      getSwapWithdrawIssue({ ...NEGOTIATED_SWAP, status }, { teamId: "T-proposing" })?.code,
      "swap_not_withdrawable",
      `status "${status}" må ikke kunne trækkes via withdraw`,
    );
  }
});

test("#3669: tilstands-maskinen er komplet — hver ÅBEN bytte-tilstand har en udvej for forslagsstilleren", () => {
  // OPEN_SWAP_STATUSES er domænets sandhed om hvad "åben" betyder. Enhver åben
  // tilstand skal enten kunne trækkes (withdraw) eller annulleres (cancel, som
  // ejer awaiting_confirmation via getSwapCancelIssue). Falder en ny tilstand
  // ind uden udvej, fejler denne test i stedet for at ramme en spiller.
  const cancelOwned = ["awaiting_confirmation"];
  for (const status of OPEN_SWAP_STATUSES) {
    const withdrawable = SWAP_WITHDRAWABLE_STATUSES.includes(status);
    assert.ok(
      withdrawable || cancelOwned.includes(status),
      `åben bytte-tilstand "${status}" har ingen udvej for forslagsstilleren`,
    );
  }

  // Cancel-siden skal faktisk stå åben for den tilstand den ejer (ingen
  // dobbelt-lås når kun den ene part har bekræftet).
  assert.equal(
    getSwapCancelIssue({
      status: "awaiting_confirmation",
      proposing_confirmed: true,
      receiving_confirmed: false,
    }),
    null,
  );
});

test("getListingCancelIssue: ejer kan fjerne open/negotiating, fremmede afvises, lukkede er no-op", () => {
  // not_found — listing eksisterer ikke
  assert.equal(
    getListingCancelIssue(null, { teamId: "T1" })?.code,
    "not_found"
  );

  // not_owner — fremmed manager må ikke
  assert.equal(
    getListingCancelIssue(
      { seller_team_id: "T2", status: "open" },
      { teamId: "T1" }
    )?.code,
    "not_owner"
  );

  // already_closed — withdrawn/sold listing kan ikke lukkes igen.
  // 'withdrawn' og 'sold' er de eneste terminale states i CHECK-enum'en
  // (open|negotiating|sold|withdrawn).
  assert.equal(
    getListingCancelIssue(
      { seller_team_id: "T1", status: "withdrawn" },
      { teamId: "T1" }
    )?.code,
    "already_closed"
  );
  assert.equal(
    getListingCancelIssue(
      { seller_team_id: "T1", status: "sold" },
      { teamId: "T1" }
    )?.code,
    "already_closed"
  );

  // happy path — ejer fjerner open eller negotiating
  assert.equal(
    getListingCancelIssue(
      { seller_team_id: "T1", status: "open" },
      { teamId: "T1" }
    ),
    null
  );
  assert.equal(
    getListingCancelIssue(
      { seller_team_id: "T1", status: "negotiating" },
      { teamId: "T1" }
    ),
    null
  );
});

// #1185: inline pris-redigering — samme ejerskabs-/status-regler som cancel,
// plus pris-validering (positivt heltal).
test("getListingPriceUpdateIssue: ejer kan redigere pris på open/negotiating, ugyldig pris afvises", () => {
  // genbruger cancel-reglerne: not_found / not_owner / already_closed
  assert.equal(
    getListingPriceUpdateIssue(null, { teamId: "T1", askingPrice: 100 })?.code,
    "not_found"
  );
  assert.equal(
    getListingPriceUpdateIssue(
      { seller_team_id: "T2", status: "open" },
      { teamId: "T1", askingPrice: 100 }
    )?.code,
    "not_owner"
  );
  assert.equal(
    getListingPriceUpdateIssue(
      { seller_team_id: "T1", status: "sold" },
      { teamId: "T1", askingPrice: 100 }
    )?.code,
    "already_closed"
  );

  // pris-validering: 0, negativ, decimal og NaN afvises
  for (const bad of [0, -5, 1.5, NaN, undefined]) {
    assert.equal(
      getListingPriceUpdateIssue(
        { seller_team_id: "T1", status: "open" },
        { teamId: "T1", askingPrice: bad }
      )?.code,
      "invalid_price",
      `askingPrice=${bad} skal afvises`
    );
  }

  // happy path — open og negotiating med gyldigt heltal
  assert.equal(
    getListingPriceUpdateIssue(
      { seller_team_id: "T1", status: "open" },
      { teamId: "T1", askingPrice: 250000 }
    ),
    null
  );
  assert.equal(
    getListingPriceUpdateIssue(
      { seller_team_id: "T1", status: "negotiating" },
      { teamId: "T1", askingPrice: 1 }
    ),
    null
  );
});

// ── #19: "betal nu, registrér ved åbning" — integration via in-memory supabase ──
//
// Minimal in-memory Supabase-double der dækker query-kæderne i transferExecution.
// Ikke en fuld klon: nok til at køre confirm/flush end-to-end og asserte på penge,
// status og pending_team_id.

function rowsFor(db, table) {
  if (!db[table]) db[table] = [];
  // #1308: riders.is_academy er NOT NULL DEFAULT false i DB. Squad-cap-queries
  // filtrerer nu .eq("is_academy", false); fixtures uden feltet ville ellers
  // blive ekskluderet (undefined !== false). Default'er feltet ved læsning.
  // #2748: samme klasse for is_retired (NOT NULL DEFAULT false — verificeret mod
  // prod 23/7: 0 NULL-rækker ud af 7.034). Squad-cap-queries filtrerer nu også
  // .eq("is_retired", false), så en pensioneret rytter ikke optager en cap-plads.
  // #4619: samme klasse igen for riders.squad (NOT NULL DEFAULT 'senior',
  // database/2026-09-15-4619-riders-squad.sql). Senior-cap-queries filtrerer nu
  // også .eq("squad", "senior") via squads.applySeniorSquadFilter.
  if (table === "riders") {
    for (const r of db[table]) {
      if (r.is_academy === undefined) r.is_academy = false;
      if (r.is_retired === undefined) r.is_retired = false;
      if (r.squad === undefined) r.squad = "senior";
    }
  }
  return db[table];
}

function matches(row, filters) {
  return filters.every((f) => {
    const v = row[f.col];
    if (f.kind === "eq") return v === f.val;
    if (f.kind === "neq") return v !== f.val;
    if (f.kind === "in") return f.val.includes(v);
    if (f.kind === "gt") return v > f.val;
    if (f.kind === "isNull") return v === null || v === undefined;
    if (f.kind === "notNull") return v !== null && v !== undefined;
    return true;
  });
}

function makeSupabase(db, { claimTransfer = null, claimSwap = null, beforeRiderUpdate = null } = {}) {
  const finance = [];
  const seenIdempotencyKeys = new Set();

  function builder(table) {
    const state = { table, op: "select", filters: [], updateObj: null, insertObj: null, head: false };

    function applyMutation() {
      const rows = rowsFor(db, table);
      if (state.op === "update") {
        if (table === "riders") beforeRiderUpdate?.();
        const hit = rows.filter((r) => matches(r, state.filters));
        hit.forEach((r) => Object.assign(r, state.updateObj));
        return hit;
      }
      if (state.op === "insert") {
        const inserted = { id: `row-${rows.length + 1}`, ...state.insertObj };
        rows.push(inserted);
        return [inserted];
      }
      return rowsFor(db, table).filter((r) => matches(r, state.filters));
    }

    const api = {
      select(_cols, opts) { state.op = state.op === "select" ? "select" : state.op; if (opts?.head) state.head = true; return api; },
      update(obj) { state.op = "update"; state.updateObj = obj; return api; },
      insert(obj) { state.op = "insert"; state.insertObj = obj; return api; },
      eq(col, val) { state.filters.push({ kind: "eq", col, val }); return api; },
      neq(col, val) { state.filters.push({ kind: "neq", col, val }); return api; },
      in(col, val) { state.filters.push({ kind: "in", col, val }); return api; },
      gt(col, val) { state.filters.push({ kind: "gt", col, val }); return api; },
      range(from, to) { state.range = [from, to]; return api; },
      is(col, _val) { state.filters.push({ kind: "isNull", col }); return api; },
      not(col, _op, _val) { state.filters.push({ kind: "notNull", col }); return api; },
      or() { return api; },
      order() { return api; },
      limit() { return api; },
      single() { const r = applyMutation(); return Promise.resolve({ data: r[0] ?? null, error: null }); },
      maybeSingle() { const r = applyMutation(); return Promise.resolve({ data: r[0] ?? null, error: null }); },
      then(resolve, reject) {
        try {
          let r = applyMutation();
          if (state.range) r = r.slice(state.range[0], state.range[1] + 1);
          return Promise.resolve({ data: r, count: r.length, error: null }).then(resolve, reject);
        } catch (e) { return Promise.reject(e).then(resolve, reject); }
      },
    };
    return api;
  }

  return {
    _finance: finance,
    from(table) { return builder(table); },
    rpc(name, params) {
      if (name === "market_scope_2176") return Promise.resolve({data:(db.market_scope || []).includes(params.p_team_id),error:null});
      if (name === "team_outgoing_auction_rider_ids") {
        const ids = rowsFor(db,"auctions").filter(auction => ["active","extended"].includes(auction.status)
          && auction.current_bidder_id && auction.current_bidder_id !== params.p_team_id
          && auction.rider_id !== params.p_exclude_rider_id
          && rowsFor(db,"riders").some(rider => rider.id === auction.rider_id && rider.team_id === params.p_team_id && !rider.pending_team_id))
          .map(auction => auction.rider_id);
        return Promise.resolve({ data: ids, error: null });
      }
      if (name === "auto_accept_claim_transfer_paid" && claimTransfer) {
        return Promise.resolve({ data: claimTransfer(params), error: null });
      }
      if (["auto_accept_claim_swap","auto_accept_claim_swap_paid"].includes(name) && claimSwap) {
        return Promise.resolve({ data: claimSwap(params), error: null });
      }
      if (name === "auto_accept_claim_swap") {
        const offered = db.riders.find(rider => rider.id === params.p_offered_rider_id);
        const requested = db.riders.find(rider => rider.id === params.p_requested_rider_id);
        if (offered?.team_id !== params.p_proposing_team_id || requested?.team_id !== params.p_receiving_team_id) {
          return Promise.resolve({ data: { status: "rider_state_changed" }, error: null });
        }
        for (const [rider, teamId, patch] of [
          [offered, params.p_receiving_team_id, params.p_offered_patch],
          [requested, params.p_proposing_team_id, params.p_requested_patch],
        ]) {
          const placement = params.p_defer_registration
            ? { pending_team_id: teamId, updated_at: params.p_now }
            : { team_id: teamId, pending_team_id: null, acquired_at: params.p_now };
          Object.assign(rider, placement, patch);
        }
        return Promise.resolve({ data: { status: "claimed", offered_rider_id: offered.id }, error: null });
      }
      assert.equal(name, "increment_balance_with_audit");
      const key = params.p_finance_payload?.idempotency_key;
      if (key && seenIdempotencyKeys.has(key)) {
        return Promise.resolve({ data: null, error: { code: "23505" } });
      }
      if (key) seenIdempotencyKeys.add(key);
      const team = rowsFor(db, "teams").find((t) => t.id === params.p_team_id);
      if (team) team.balance += params.p_delta;
      finance.push({ team_id: params.p_team_id, ...params.p_finance_payload });
      return Promise.resolve({ data: team?.balance ?? 0, error: null });
    },
  };
}

function baseDb({ windowStatus }) {
  const sellerRiders = Array.from({ length: 9 }, (_, i) => ({
    id: `s-rider-${i}`, firstname: "S", lastname: `${i}`, team_id: "seller", pending_team_id: null,
  }));
  return {
    teams: [
      { id: "buyer", name: "Buyer FC", balance: 1000, division: 3, user_id: "u-buyer", is_bank: false },
      { id: "seller", name: "Seller FC", balance: 500, division: 3, user_id: "u-seller", is_bank: false },
    ],
    riders: [
      // #3620: contract_length/contract_end_season står EKSPLICIT som null.
      // Prod-SELECTen henter kolonnerne, så "udeladt i fixturen" ville modellere
      // en kolonne der ikke blev hentet — en helt anden tilstand end NULL, og
      // netop den forveksling er root cause i #3620.
      { id: "rider-1", firstname: "Alex", lastname: "Star", team_id: "seller", pending_team_id: null, salary: 0, prize_earnings_bonus: 0, contract_length: null, contract_end_season: null },
      ...sellerRiders,
      { id: "buyer-rider-1", firstname: "B", lastname: "One", team_id: "buyer", pending_team_id: null },
    ],
    transfer_offers: [],
    swap_offers: [],
    transfer_listings: [],
    auctions: [],
    auction_proxy_bids: [],
    seasons: [{ id: "season-1", status: "active" }],
    transfer_windows: [{ status: windowStatus, created_at: "2026-05-31" }],
    races: [],
    race_entries: [],
  };
}

// #1995: sæt rytteren ind i et AKTIVT fleretape-løb (stages_completed > 0).
function putRiderInActiveStageRace(db, riderId, raceId = "race-active") {
  if (!db.races.find((r) => r.id === raceId)) {
    db.races.push({ id: raceId, name: "Test Rundt", race_type: "stage_race", status: "scheduled", stages_completed: 1 });
  }
  db.race_entries.push({ race_id: raceId, rider_id: riderId });
}

test("#2176: atomic transfer claim refusing a raced seller floor stops before ownership and payment", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
  db.riders = db.riders.filter(r => r.id !== "s-rider-8"); // Seller has nine.
  db.transfer_offers.push({ id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, status: "awaiting_confirmation", buyer_confirmed: false, seller_confirmed: true });
  let claimed = false;
  const client = makeSupabase(db, {
    beforeRiderUpdate: () => {
      db.auctions.push({ id: "raced-start", rider_id: "s-rider-0", seller_team_id: "seller",
        current_bidder_id: "other-buyer", current_price: 200, status: "active" });
    },
    claimTransfer: params => {
      claimed = true;
      assert.equal(params.p_rider_id, "rider-1");
      assert.equal(params.p_seller_team_id, "seller");
      assert.equal(params.p_buyer_team_id, "buyer");
      assert.equal(params.p_now, "2026-11-09T10:00:00.000Z");
      return { status: "seller_squad_floor", min_riders: 8 };
    },
  });
  const result = await confirmTransferOffer({ supabase: client, offerId: "offer-1", confirmingTeamId: "buyer",
    now: new Date("2026-11-09T10:00:00Z") });
  assert.equal(result.ok, false);
  assert.equal(result.code, "seller_squad_risk_too_small");
  assert.deepEqual(result.errorParams, { minRiders: 8 });
  assert.equal(claimed, true);
  assert.equal(db.riders.find(r => r.id === "rider-1").team_id, "seller");
  assert.equal(client._finance.length, 0);
});

for (const atomic of [false, true]) {
  test(`#8034: a full club during ${atomic ? "atomic" : "legacy"} settlement returns a capacity error`, async () => {
    const db = baseDb({ windowStatus: "open" });
    db.app_config = atomic ? [{ key: "auto_accept_enabled", value: "on" }] : [];
    db.transfer_offers.push({ id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
      offer_amount: 200, status: "awaiting_confirmation", buyer_confirmed: false, seller_confirmed: true });
    const full = () => { throw new Error("club_roster_full"); };
    const client = makeSupabase(db, atomic ? { claimTransfer: full } : { beforeRiderUpdate: full });
    const notifications = [];
    const notifyTeamOwner = async (...args) => notifications.push(args);
    const result = await confirmTransferOffer({ supabase: client, offerId: "offer-1", confirmingTeamId: "buyer", notifyTeamOwner,
      now: new Date("2026-11-24T10:00:00Z") });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.equal(result.code, "club_roster_full");
    assert.equal(db.transfer_offers[0].status, "withdrawn");
    assert.deepEqual(notifications.map(([team, type, , , id, metadata]) => [team, type, id, metadata.messageCode]), [
      ["buyer", "transfer_offer_rejected", "offer-1", "notif.transfer.issue.clubRosterFull"],
      ["seller", "transfer_offer_rejected", "offer-1", "notif.transfer.issue.clubRosterFull"],
    ]);
    const retry = await confirmTransferOffer({ supabase: client, offerId: "offer-1", confirmingTeamId: "buyer", notifyTeamOwner,
      now: new Date("2026-11-24T10:01:00Z") });
    assert.equal(retry.ok, false);
    assert.notEqual(retry.code, "already_confirmed");
    assert.equal(notifications.length, 2);
    assert.equal(db.riders.find(rider => rider.id === "rider-1").team_id, "seller");
    assert.equal(client._finance.length, 0);
  });
}

test("#6181: claim refusing the buyer money under the team lock stops before ownership and payment", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
  db.transfer_offers.push({ id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, status: "awaiting_confirmation", buyer_confirmed: false, seller_confirmed: true });
  const client = makeSupabase(db, { claimTransfer: () => ({ status: "buyer_insufficient_balance" }) });
  const result = await confirmTransferOffer({ supabase: client, offerId: "offer-1", confirmingTeamId: "buyer",
    now: new Date("2026-11-09T10:00:00Z") });
  assert.equal(result.ok, false);
  assert.equal(result.code, "buyer_insufficient_balance");
  assert.equal(db.riders.find(r => r.id === "rider-1").team_id, "seller");
  assert.equal(client._finance.length, 0);
});

test("A7: a paid claim sends canonical audit payloads and skips both later payment calls", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
  db.transfer_offers.push({ id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, status: "awaiting_confirmation", buyer_confirmed: false, seller_confirmed: true });
  const client = makeSupabase(db, { claimTransfer: params => {
    assert.equal(params.p_deal_id, "offer-1");
    assert.equal(params.p_buyer_payload.amount, -200);
    assert.equal(params.p_buyer_payload.idempotency_key, "transfer_buyer:offer-1");
    assert.equal(params.p_seller_payload.amount, 200);
    assert.equal(params.p_seller_payload.idempotency_key, "transfer_seller:offer-1");
    assert.equal(params.p_buyer_payload.source_path, "transferExecution.executeTransferOffer.buyer");
    assert.equal(params.p_seller_payload.source_path, "transferExecution.executeTransferOffer.seller");
    Object.assign(db.riders.find(r => r.id === "rider-1"), { team_id: "buyer", pending_team_id: null });
    return { status: "claimed", rider_id: "rider-1", payment_handled: true };
  } });
  const result = await confirmTransferOffer({ supabase: client, offerId: "offer-1", confirmingTeamId: "buyer",
    now: new Date("2026-11-10T10:00:00Z") });
  assert.equal(result.ok, true);
  assert.equal(client._finance.length, 0, "JavaScript must not pay after the atomic RPC");
});

test("#2176: enabled claim preserves transfer wiring for inheritance, new contract, graduation and parking", async () => {
  for (const mode of ["inherit", "new-contract", "graduate", "parked"]) {
    const db = baseDb({ windowStatus: "open" });
    db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
    const rider = db.riders.find(row => row.id === "rider-1");
    if (mode === "inherit" || mode === "parked") Object.assign(rider, { salary: 700, contract_length: 2, contract_end_season: 9 });
    if (mode === "graduate") Object.assign(rider, { is_academy: true, squad: "junior" });
    if (mode === "parked") putRiderInActiveStageRace(db, rider.id);
    db.transfer_offers.push({ id: "offer-1", rider_id: rider.id, seller_team_id: "seller", buyer_team_id: "buyer",
      offer_amount: 200, status: "awaiting_confirmation", buyer_confirmed: false, seller_confirmed: true });
    let claimCalls = 0;
    const client = makeSupabase(db, {
      beforeRiderUpdate: () => { throw new Error("enabled claim must not fall through to legacy ownership update"); },
      claimTransfer: params => {
        claimCalls++;
        assert.equal(params.p_now, "2026-11-09T10:00:00.000Z");
        assert.equal(params.p_defer_registration, mode === "parked");
        if (mode === "inherit" || mode === "parked") assert.deepEqual(params.p_acquire_patch, {});
        if (mode === "graduate") assert.equal(params.p_acquire_patch.squad, "senior");
        Object.assign(rider, params.p_acquire_patch, mode === "parked"
          ? { pending_team_id: "buyer", updated_at: params.p_now }
          : { team_id: "buyer", pending_team_id: null, acquired_at: params.p_now });
        return { status: "claimed", rider_id: rider.id };
      },
    });
    const result = await confirmTransferOffer({ supabase: client, offerId: "offer-1", confirmingTeamId: "buyer",
      now: new Date("2026-11-09T10:00:00Z") });
    assert.equal(result.ok, true, mode);
    assert.equal(claimCalls, 1, mode);
    assert.equal(client._finance.length, 2, mode);
    assert.equal(rider.team_id, mode === "parked" ? "seller" : "buyer", mode);
    if (mode === "inherit" || mode === "parked") assert.equal(rider.salary, 700, mode);
    if (mode === "graduate") assert.equal(rider.is_academy, false);
  }
});

test("#2176 plus #6181: a transfer counts an outgoing auction once with both gates on", async () => {
  const db=baseDb({windowStatus:"open"});
  db.app_config=[{key:"auto_accept_enabled",value:"on"},{key:"market_commitment_6181",value:"on"}];
  db.auctions.push({id:"existing-outgoing",rider_id:"s-rider-0",current_bidder_id:"other-buyer",current_price:200,status:"active"});
  db.transfer_offers.push({id:"offer-1",rider_id:"rider-1",seller_team_id:"seller",buyer_team_id:"buyer",
    offer_amount:200,status:"awaiting_confirmation",buyer_confirmed:false,seller_confirmed:true});
  let claims=0;
  const client=makeSupabase(db,{claimTransfer:params=>{
    claims++;
    Object.assign(db.riders.find(rider=>rider.id===params.p_rider_id),params.p_acquire_patch,
      {team_id:params.p_buyer_team_id,pending_team_id:null,acquired_at:params.p_now});
    return {status:"claimed",rider_id:params.p_rider_id};
  }});
  const result=await confirmTransferOffer({supabase:client,offerId:"offer-1",confirmingTeamId:"buyer",now:new Date("2026-11-09T10:00:00Z")});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(claims,1);
  assert.equal(client._finance.length,2);
});

test("#16: confirmTransferOffer registrerer med det samme — selv med en 'closed' transfer_windows-række (altid-åben handel)", async () => {
  const db = baseDb({ windowStatus: "closed" }); // ignoreres nu — getTransferWindowOpen er altid true
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.action, "accepted", "altid-åben → registreres straks, ikke window_pending");

  const rider = db.riders.find((r) => r.id === "rider-1");
  assert.equal(rider.team_id, "buyer", "rytteren flyttes med det samme");
  assert.equal(rider.pending_team_id, null, "intet parkeres");

  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 800, "køber betaler nu");
  assert.equal(db.teams.find((t) => t.id === "seller").balance, 700, "sælger får pengene nu");

  assert.equal(db.transfer_offers[0].status, "accepted");
  assert.equal(supabase._finance.length, 2, "præcis to finance-posteringer (køber + sælger)");
});

// #16: flush-stien (flushWindowPendingOffers efter parkering) er udgået som testscenarie —
// med altid-åben handel parkeres intet, så confirm-stien udløser aldrig en window_pending-flush.
// flushWindowPendingOffers-funktionen bevares dvælende (admin-vindue-åbning), men er ikke
// længere nået fra confirm-stien, så der er intet at dobbelt-betalings-teste her.

test("#19: confirmTransferOffer flytter team_id med det samme når vinduet er åbent", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  const rider = db.riders.find((r) => r.id === "rider-1");
  assert.equal(rider.team_id, "buyer", "åbent vindue → team_id flyttes nu");
  assert.equal(rider.pending_team_id, null);
  assert.equal(db.transfer_offers[0].status, "accepted");
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 800);

  // #3582: bevægelses-log skrevet for det umiddelbare (ikke-parkerede) skifte.
  assert.equal(db.rider_ownership_events.length, 1);
  const event = db.rider_ownership_events[0];
  assert.equal(event.rider_id, "rider-1");
  assert.equal(event.from_team_id, "seller");
  assert.equal(event.to_team_id, "buyer");
  assert.equal(event.reason, "trade");
  assert.equal(event.related_entity_type, "transfer");
  assert.equal(event.related_entity_id, "offer-1");
});

// #7871 (ejer-krav 1): en gentagelse af en handel, hvis sale_escrow er refunderet,
// må hverken flytte rytteren igen eller kreditere sælger (køberens træk ville
// springes over som dublet). Handlen går i stale-grenen.
test("#7871: confirmTransferOffer efter en escrow-refusion flytter ikke rytteren og betaler intet", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  db.sale_escrows = [{ deal_type: "transfer", deal_id: "offer-1", status: "refunded" }];
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "stale_rider_state");
  const rider = db.riders.find((r) => r.id === "rider-1");
  assert.equal(rider.team_id, "seller", "rytteren bliver hos sælger");
  assert.equal(rider.pending_team_id, null);
  assert.equal(supabase._finance.length, 0, "ingen betaler, ingen krediteres");
  assert.equal(db.teams.find((t) => t.id === "seller").balance, 500);
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 1000);
});

// #2176: en refunderet handel er annulleret, også med kontakten tændt: ingen claim.
test("#2176: refunderet handel med auto_accept_enabled tændt springer claim over", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  db.sale_escrows = [{ deal_type: "transfer", deal_id: "offer-1", status: "refunded" }];
  const supabase = makeSupabase(db, {
    claimTransfer: () => { throw new Error("a refunded deal must not reach the claim"); },
    beforeRiderUpdate: () => { throw new Error("a refunded deal must not move the rider"); },
  });
  const result = await confirmTransferOffer({ supabase, offerId: "offer-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {} });
  assert.equal(result.code, "stale_rider_state");
  assert.equal(db.riders.find((r) => r.id === "rider-1").team_id, "seller");
  assert.equal(supabase._finance.length, 0);
});

function lockedSwapDb() {
  const db = baseDb({ windowStatus: "open" });
  db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
  db.swap_offers.push({
    id: "swap-1", offered_rider_id: "rider-1", requested_rider_id: "buyer-rider-1",
    proposing_team_id: "seller", receiving_team_id: "buyer", cash_adjustment: 100, counter_cash: null,
    status: "awaiting_confirmation", proposing_confirmed: true, receiving_confirmed: false,
  });
  return db;
}

test("#2176: tændt flyttes begge ben af et bytte i ét låst kald, aldrig i den gamle sti", async () => {
  const db = lockedSwapDb();
  let claims = 0;
  const supabase = makeSupabase(db, {
    beforeRiderUpdate: () => { throw new Error("enabled swap must not fall through to the unlocked update"); },
    claimSwap: (params) => {
      claims++;
      assert.equal(params.p_offered_rider_id, "rider-1");
      assert.equal(params.p_requested_rider_id, "buyer-rider-1");
      assert.equal(params.p_proposing_team_id, "seller");
      assert.equal(params.p_receiving_team_id, "buyer");
      assert.equal(params.p_defer_registration, false);
      db.riders.find((r) => r.id === "rider-1").team_id = "buyer";
      db.riders.find((r) => r.id === "buyer-rider-1").team_id = "seller";
      return { status: "claimed", offered_rider_id: "rider-1", requested_rider_id: "buyer-rider-1" };
    },
  });
  const result = await confirmSwapOffer({ supabase, swapId: "swap-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(claims, 1);
  assert.equal(supabase._finance.length, 2);
});

test("#2176: en auktion der starter under byttet stopper det før betaling", async () => {
  const db = lockedSwapDb();
  const supabase = makeSupabase(db, {
    beforeRiderUpdate: () => { throw new Error("enabled swap must not fall through to the unlocked update"); },
    claimSwap: () => ({ status: "rider_on_auction" }),
  });
  const result = await confirmSwapOffer({ supabase, swapId: "swap-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {} });
  assert.equal(result.ok, false);
  assert.equal(result.code, "stale_offered_rider_state");
  assert.equal(db.riders.find((r) => r.id === "rider-1").team_id, "seller");
  assert.equal(supabase._finance.length, 0);
  assert.equal(db.swap_offers[0].status, "withdrawn");
});

for (const [dbCode, responseCode, messageCode, text] of [
  ["club_roster_full", "swap_club_roster_full", "swapClubRosterFull", "One of the clubs has reached its limit for riders across all squads, so the swap can't go through."],
  ["swap_pending_registration", "swap_pending_registration", "swapPendingRegistration", "Wait for the earlier rider move to be registered before proposing this swap again."],
]) {
  test(`#8034: ${dbCode} cancels the swap and notifies both parties with the swap-specific reason`, async () => {
    const db = lockedSwapDb();
    const supabase = makeSupabase(db, {
      claimSwap: () => { throw Object.assign(new Error(dbCode), { details: "seller" }); },
    });
    const notifications = [];
    const result = await confirmSwapOffer({
      supabase, swapId: "swap-1", confirmingTeamId: "buyer",
      notifyTeamOwner: async (...args) => notifications.push(args),
      now: new Date("2026-11-24T10:00:00Z"),
    });
    assert.equal(result.status, 409);
    assert.equal(result.code, responseCode);
    assert.equal(result.error, text);
    assert.equal(db.swap_offers[0].status, "withdrawn");
    assert.deepEqual(notifications.map(([team, type, , message, id, metadata]) => [team, type, message, id, metadata.titleCode, metadata.messageCode, metadata.riderId]), [
      ["seller", "transfer_offer_rejected", text, "swap-1", "notif.transfer.issue.swapTitle", `notif.transfer.issue.${messageCode}`, "buyer-rider-1"],
      ["buyer", "transfer_offer_rejected", text, "swap-1", "notif.transfer.issue.swapTitle", `notif.transfer.issue.${messageCode}`, "buyer-rider-1"],
    ]);
    assert.equal(db.riders.find(rider => rider.id === "rider-1").team_id, "seller");
    assert.equal(db.riders.find(rider => rider.id === "buyer-rider-1").team_id, "buyer");
    assert.equal(supabase._finance.length, 0);
  });

}

test("beta cash-swap committed receipt prevents either legacy payment leg",async()=>{
  const db=lockedSwapDb();db.app_config=[{key:"auto_accept_enabled",value:"beta"},{key:"market_commitment_6181",value:"beta"}];
  let claims=0;
  const client=makeSupabase(db,{claimSwap:params=>{
    claims++;assert.equal(params.p_deal_id,"swap-1");assert.equal(params.p_cash,100);
    assert.equal(params.p_now,"2026-11-10T10:00:00.000Z");
    assert.equal(params.p_payment.payer_payload.idempotency_key,"swap_payer:swap-1");
    assert.equal(params.p_payment.payee_payload.idempotency_key,"swap_receiver:swap-1");
    db.riders.find(row=>row.id==="rider-1").team_id="buyer";
    db.riders.find(row=>row.id==="buyer-rider-1").team_id="seller";
    return{status:"claimed",offered_rider_id:"rider-1",payment_handled:true};
  }});
  const fixedNow = new Date("2026-11-10T10:00:00Z");
  const RealDate = globalThis.Date;
  let wallClockReads = 0;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (!args.length) wallClockReads++;
      super(...(args.length ? args : [fixedNow.getTime()]));
    }
    static now() { wallClockReads++; return fixedNow.getTime(); }
  };
  try {
    const result=await confirmSwapOffer({supabase:client,swapId:"swap-1",confirmingTeamId:"buyer",now:fixedNow});
    assert.equal(result.ok,true);assert.equal(claims,1);assert.equal(client._finance.length,0);
    assert.equal(wallClockReads,0,"the injected swap clock must reach all time-dependent helpers");
  } finally { globalThis.Date = RealDate; }
});

test("#2176: refunderet bytte med kontanter springer claim over, også tændt", async () => {
  const db = lockedSwapDb();
  db.sale_escrows = [{ deal_type: "swap", deal_id: "swap-1", status: "refunded" }];
  const supabase = makeSupabase(db, {
    claimSwap: () => { throw new Error("a refunded swap must not reach the claim"); },
  });
  const result = await confirmSwapOffer({ supabase, swapId: "swap-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {} });
  assert.equal(result.code, "stale_offered_rider_state");
  assert.equal(supabase._finance.length, 0);
});

// ── #3650: akademi-ryttere listes direkte på transfermarkedet (ejer-løfte i
// Discord 11/8) — salget graduerer atomisk til senior hos køberen ved handlens
// gennemførelse, samme graduatePatch-mønster som en graduate-sælg-auktion
// (academyGraduation.js) allerede bruger. #2881/#3620-invarianten (en
// EKSISTERENDE kontrakt arves UÆNDRET, aldrig regenereret) skal holde uændret
// gennem den nye vej.

test("#3650: confirmTransferOffer graduerer en akademi-rytter til senior hos køberen og arver den eksisterende kontrakt uændret", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.riders.push({
    id: "academy-rider-1", firstname: "Theo", lastname: "Talent",
    team_id: "seller", pending_team_id: null, is_academy: true,
    salary: 5_000, base_value: 50_000, prize_earnings_bonus: 0,
    current_production_value: 20_000, contract_length: 2, contract_end_season: 3,
  });
  db.transfer_offers.push({
    id: "offer-academy-1", rider_id: "academy-rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 300, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-academy-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.action, "accepted");

  const rider = db.riders.find((r) => r.id === "academy-rider-1");
  assert.equal(rider.team_id, "buyer", "rytteren flyttes til køberen");
  assert.equal(rider.is_academy, false, "graduerer til senior ved salget — lander IKKE i købers akademi");
  // #2881/#3620: en EKSISTERENDE kontrakt arves uændret — aldrig regenereret.
  assert.equal(rider.salary, 5_000, "eksisterende løn bevares uændret");
  assert.equal(rider.contract_length, 2, "eksisterende kontraktlængde bevares uændret");
  assert.equal(rider.contract_end_season, 3, "eksisterende udløbssæson bevares uændret");

  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 700, "køber betaler prisen");
  assert.equal(db.teams.find((t) => t.id === "seller").balance, 800, "sælger modtager prisen");
});

// #2793 (bølge 3-følgefund): en akademi-rytter der ALLEREDE er turneret 22
// (pending academy_graduation-row, override-vinduet ikke udløbet endnu) bliver
// solgt DIREKTE via transfermarkedet (#3845) i stedet for graduerings-vinduets
// "sell"-handling. Uden resolvePendingGraduationOnSale ville rækken hænge som
// 'pending', og academyGraduationSweep ville senere finde den efter deadline
// og forsøge at auto-resolve en rytter der allerede har skiftet ejer.
test("#2793: confirmTransferOffer resolver en hængende pending academy_graduation-row til 'sold' ved direkte transfer-salg", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.riders.push({
    id: "academy-rider-grad", firstname: "Elin", lastname: "Overdue",
    team_id: "seller", pending_team_id: null, is_academy: true,
    salary: 4_000, base_value: 40_000, prize_earnings_bonus: 0,
    current_production_value: 18_000, contract_length: 2, contract_end_season: 3,
  });
  db.academy_graduation = [
    { id: "grad-row-1", team_id: "seller", rider_id: "academy-rider-grad", status: "pending", deadline: "2026-08-24T00:00:00.000Z" },
  ];
  db.transfer_offers.push({
    id: "offer-academy-grad", rider_id: "academy-rider-grad", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 300, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-academy-grad", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true);
  const rider = db.riders.find((r) => r.id === "academy-rider-grad");
  assert.equal(rider.is_academy, false, "graduerer til senior ved salget");

  const grad = db.academy_graduation.find((g) => g.id === "grad-row-1");
  assert.equal(grad.status, "sold", "den hængende pending-row resolves så sweepet ikke dobbelt-kører");
  assert.ok(grad.resolved_at, "resolved_at stemplet");
});

test("#3650: confirmTransferOffer giver en kontraktløs akademi-rytter en frisk standard-kontrakt ved salg (samme create-if-missing-gate som promote())", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.riders.push({
    id: "academy-rider-2", firstname: "Nora", lastname: "Ny",
    team_id: "seller", pending_team_id: null, is_academy: true,
    salary: null, base_value: 40_000, prize_earnings_bonus: 0,
    current_production_value: 15_000, contract_length: null, contract_end_season: null,
  });
  db.transfer_offers.push({
    id: "offer-academy-2", rider_id: "academy-rider-2", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 150, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-academy-2", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true);
  const rider = db.riders.find((r) => r.id === "academy-rider-2");
  assert.equal(rider.team_id, "buyer");
  assert.equal(rider.is_academy, false, "graduerer til senior");
  assert.ok(rider.salary > 0, "kontraktløs rytter får en frisk standard-kontrakt (create-if-missing)");
  assert.equal(rider.contract_length, 2, "CONTRACT.DEFAULT_ACQUIRE_LENGTH");
  assert.equal(rider.contract_end_season, 2, "aktiv sæson (1) + længde (2) - 1");
});

test("#3650: confirmTransferOffer graduerer akademi-rytteren OGSÅ når holdskiftet parkeres (Model B, aktivt etapeløb) — handlen er fuldført uanset defer", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.riders.push({
    id: "academy-rider-3", firstname: "Iris", lastname: "Ung",
    team_id: "seller", pending_team_id: null, is_academy: true,
    salary: 3_000, base_value: 30_000, prize_earnings_bonus: 0,
    current_production_value: 10_000, contract_length: 1, contract_end_season: 1,
  });
  putRiderInActiveStageRace(db, "academy-rider-3");
  db.transfer_offers.push({
    id: "offer-academy-3", rider_id: "academy-rider-3", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 300, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-academy-3", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.action, "deferred_stage_race");

  const rider = db.riders.find((r) => r.id === "academy-rider-3");
  assert.equal(rider.team_id, "seller", "den fysiske flytning er parkeret til race-slut");
  assert.equal(rider.pending_team_id, "buyer");
  // #1995 Model B: handlen er FULDFØRT (penge + graduering) med det samme —
  // kun selve team_id-flytningen venter. Uden dette ville rytteren stå i
  // limbo som is_academy=true på et hold han er ved at forlade.
  assert.equal(rider.is_academy, false, "graduerer STRAKS, ikke først ved race-slut");
  assert.equal(rider.contract_length, 1, "eksisterende kontrakt uændret");
  assert.equal(rider.contract_end_season, 1, "eksisterende kontrakt uændret");
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 700, "penge flyttes straks");
});

// ── #3134: ung-konto-cooldown på store udgående transfers/swaps ───────────────

test("#3134: confirmTransferOffer blokerer en stor betaling fra en helt ny konto og annullerer handlen", async () => {
  const db = baseDb({ windowStatus: "closed" });
  db.teams.find((t) => t.id === "buyer").created_at = new Date().toISOString(); // oprettet lige nu
  db.app_config = [
    { key: "transfer_cooldown_hours", value: 24 },
    { key: "transfer_cooldown_amount_czk", value: 100 },
  ];
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "transfer_cooldown_active");
  assert.equal(db.transfer_offers[0].status, "withdrawn", "handlen annulleres, ikke bare afvist");
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 1000, "ingen penge flyttet");
  assert.equal(db.teams.find((t) => t.id === "seller").balance, 500, "ingen penge flyttet");
  assert.equal(supabase._finance.length, 0, "ingen finance-posteringer");
});

test("#3134: confirmTransferOffer tillader en betaling UNDER cooldown-tærsklen, selv fra en helt ny konto", async () => {
  const db = baseDb({ windowStatus: "closed" });
  db.teams.find((t) => t.id === "buyer").created_at = new Date().toISOString();
  db.app_config = [
    { key: "transfer_cooldown_hours", value: 24 },
    { key: "transfer_cooldown_amount_czk", value: 500 }, // over offer_amount (200) → cooldown gælder ikke
  ];
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true, "under tærsklen → cooldown blokerer ikke");
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 800);
});

test("#3134: confirmTransferOffer tillader en stor betaling så snart kontoen er ældre end cooldown-vinduet", async () => {
  const db = baseDb({ windowStatus: "closed" });
  db.teams.find((t) => t.id === "buyer").created_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(); // 25t gammel
  db.app_config = [
    { key: "transfer_cooldown_hours", value: 24 },
    { key: "transfer_cooldown_amount_czk", value: 100 },
  ];
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true, "kontoen er ældre end cooldown-vinduet → tilladt");
});

test("#3134: confirmSwapOffer blokerer udgående kontantbetaling fra en helt ny konto (proposing betaler)", async () => {
  const db = baseDb({ windowStatus: "closed" });
  for (let i = 0; i < 9; i++) {
    db.riders.push({ id: `r-rider-${i}`, firstname: "R", lastname: `${i}`, team_id: "buyer", pending_team_id: null });
  }
  db.riders.push({ id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null });
  db.teams.find((t) => t.id === "seller").created_at = new Date().toISOString(); // proposing = seller her, oprettet lige nu
  db.app_config = [
    { key: "transfer_cooldown_hours", value: 24 },
    { key: "transfer_cooldown_amount_czk", value: 100 },
  ];
  db.swap_offers.push({
    id: "swap-1", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 200, counter_cash: null, status: "awaiting_confirmation", // proposing (seller) betaler 200 kontant
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "transfer_cooldown_active");
  assert.equal(db.swap_offers[0].status, "withdrawn");
  assert.equal(db.riders.find((r) => r.id === "rider-1").team_id, "seller", "ingen ryttere byttet");
  assert.equal(supabase._finance.length, 0);
});

test("#3134: confirmSwapOffer gater den side der FAKTISK betaler (negativ cash → receiving betaler)", async () => {
  const db = baseDb({ windowStatus: "closed" });
  for (let i = 0; i < 9; i++) {
    db.riders.push({ id: `r-rider-${i}`, firstname: "R", lastname: `${i}`, team_id: "buyer", pending_team_id: null });
  }
  db.riders.push({ id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null });
  // "buyer" er receiving_team_id her og modtager negativ cash_adjustment → buyer betaler.
  db.teams.find((t) => t.id === "buyer").created_at = new Date().toISOString();
  db.app_config = [
    { key: "transfer_cooldown_hours", value: 24 },
    { key: "transfer_cooldown_amount_czk", value: 100 },
  ];
  db.swap_offers.push({
    id: "swap-1", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: -200, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "transfer_cooldown_active");
});

test("#16: confirmSwapOffer registrerer begge ryttere med det samme (altid-åben handel)", async () => {
  const db = baseDb({ windowStatus: "closed" }); // ignoreres — altid-åben
  // Giv modtager-holdet nok ryttere til at afgive én.
  for (let i = 0; i < 9; i++) {
    db.riders.push({ id: `r-rider-${i}`, firstname: "R", lastname: `${i}`, team_id: "buyer", pending_team_id: null });
  }
  db.riders.push({ id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null });
  db.swap_offers.push({
    id: "swap-1", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted", "altid-åben → byttehandel registreres straks");
  assert.equal(db.riders.find((r) => r.id === "rider-1").team_id, "buyer", "tilbudt rytter flyttet straks");
  assert.equal(db.riders.find((r) => r.id === "rider-1").pending_team_id, null);
  assert.equal(db.riders.find((r) => r.id === "req-rider").team_id, "seller", "ønsket rytter flyttet straks");
  assert.equal(db.riders.find((r) => r.id === "req-rider").pending_team_id, null);
  assert.equal(db.swap_offers[0].status, "accepted");

  // #3582: bevægelses-log skrevet for BEGGE byttede ryttere.
  assert.equal(db.rider_ownership_events.length, 2);
  const offeredEvent = db.rider_ownership_events.find((e) => e.rider_id === "rider-1");
  assert.equal(offeredEvent.from_team_id, "seller");
  assert.equal(offeredEvent.to_team_id, "buyer");
  assert.equal(offeredEvent.reason, "swap");
  assert.equal(offeredEvent.related_entity_id, "swap-1");
  const requestedEvent = db.rider_ownership_events.find((e) => e.rider_id === "req-rider");
  assert.equal(requestedEvent.from_team_id, "buyer");
  assert.equal(requestedEvent.to_team_id, "seller");
  assert.equal(requestedEvent.reason, "swap");
});

// #1748 (a) TOCTOU-guard: hvis rytteren kommer på en aktiv auktion mellem
// tilbuds-oprettelse og bekræftelse, skal bekræftelsen ANNULLERE handlen (rytteren
// må kun anskaffes ad ÉN vej). Auktionen vinder kanalen.
test("#1748: confirmTransferOffer annullerer handlen når rytteren er kommet på en aktiv auktion", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.transfer_offers.push({
    id: "offer-1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  // Rytteren er på en aktiv auktion — den må vinde kanalen.
  db.auctions.push({ id: "auc-1", rider_id: "rider-1", status: "active" });
  const supabase = makeSupabase(db);

  const notifs = [];
  const result = await confirmTransferOffer({
    supabase, offerId: "offer-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async (...args) => { notifs.push(args); },
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "rider_on_auction_transfer");
  assert.equal(result.status, 409);

  const rider = db.riders.find((r) => r.id === "rider-1");
  assert.equal(rider.team_id, "seller", "rytteren forbliver hos sælgeren — IKKE overført");
  assert.equal(db.transfer_offers[0].status, "withdrawn", "tilbuddet trækkes tilbage");
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 1000, "ingen betaling");
  assert.equal(db.teams.find((t) => t.id === "seller").balance, 500, "ingen betaling");
  assert.equal(supabase._finance.length, 0, "ingen finance-postering");
  // Begge parter får en annullerings-notif.
  assert.ok(notifs.some((n) => n[0] === "buyer" && n[1] === "transfer_offer_rejected"));
  assert.ok(notifs.some((n) => n[0] === "seller" && n[1] === "transfer_offer_rejected"));
});

// #3940 (swap-parallel til #1748(a)): hvis en af de to byttede ryttere kommer
// på en aktiv auktion mellem swap-oprettelse og bekræftelse, skal
// bekræftelsen ANNULLERE byttehandlen, samme regel som transfer-siden.
// Reproducerer forløbet fra #3940: en spiller sendte modbud, satte SAMME
// rytter på auktion (med bud), og modparten accepterede modbuddet. Denne
// test dækker det sidste skridt (confirm). Uden guarden ovenfor ville
// executeSwapOffer gennemføre byttet uden at kende til den aktive auktion.
test("#3940: confirmSwapOffer annullerer byttehandlen når en af rytterne er kommet på en aktiv auktion", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.swap_offers.push({
    id: "swap-1", offered_rider_id: "rider-1", requested_rider_id: "buyer-rider-1",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  // Rytteren tilbudt i byttehandlen er kommet på en aktiv auktion (med bud).
  db.auctions.push({ id: "auc-1", rider_id: "rider-1", status: "active" });
  const supabase = makeSupabase(db);

  const notifs = [];
  const result = await confirmSwapOffer({
    supabase, swapId: "swap-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async (...args) => { notifs.push(args); },
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "rider_on_auction_swap");
  assert.equal(result.status, 409);

  assert.equal(db.riders.find((r) => r.id === "rider-1").team_id, "seller", "ingen ryttere byttet");
  assert.equal(db.riders.find((r) => r.id === "buyer-rider-1").team_id, "buyer", "ingen ryttere byttet");
  assert.equal(db.swap_offers[0].status, "withdrawn", "byttetilbuddet trækkes tilbage");
  assert.equal(supabase._finance.length, 0, "ingen finance-postering");
  // Begge parter får en annullerings-notif.
  assert.ok(notifs.some((n) => n[0] === "seller" && n[1] === "transfer_offer_rejected"));
  assert.ok(notifs.some((n) => n[0] === "buyer" && n[1] === "transfer_offer_rejected"));
});

// ── #1309 kontrakt-on-acquire (transfer + swap) ──────────────────────────────

// Kontraktløs rytter (salary == null) der erhverves via transfer → standard-
// kontrakt oprettes i samme rider-update som ejerskabsskiftet.
test("#1309: confirmTransferOffer opretter standard-kontrakt for kontraktløs rytter", async () => {
  const db = baseDb({ windowStatus: "open" });
  // Erstat rider-1 med en kontraktløs free-agent-lignende rytter (salary null).
  const rider = db.riders.find((r) => r.id === "rider-1");
  rider.salary = null;
  rider.current_production_value = 1_000_000;
  rider.contract_length = null;
  rider.contract_end_season = null;
  db.transfer_offers.push({
    id: "offer-c1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-c1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  const moved = db.riders.find((r) => r.id === "rider-1");
  assert.equal(moved.team_id, "buyer");
  assert.equal(moved.salary, computeFrozenSalary({ current_production_value: 1_000_000 }), "salary = cpv 1_000_000 × satsen (#3989: division-blind)");
  assert.equal(moved.contract_length, 2);
  assert.equal(moved.contract_end_season, 2, "aktiv sæson 1 + 2 - 1");
});

// Rytter MED kontrakt (salary != null) → ejerskab skifter, men kontrakten arves
// UÆNDRET (salary/contract_length/contract_end_season røres ikke).
test("#1309: confirmTransferOffer arver eksisterende kontrakt uændret", async () => {
  const db = baseDb({ windowStatus: "open" });
  const rider = db.riders.find((r) => r.id === "rider-1");
  rider.salary = 42_000; // eksisterende kontrakt
  rider.base_value = 1_000_000;
  rider.prize_earnings_bonus = 0;
  rider.contract_length = 3;
  rider.contract_end_season = 4;
  db.transfer_offers.push({
    id: "offer-c2", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-c2", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  const moved = db.riders.find((r) => r.id === "rider-1");
  assert.equal(moved.team_id, "buyer", "ejerskab skifter");
  // Kontrakt UÆNDRET — aldrig regenereret.
  assert.equal(moved.salary, 42_000);
  assert.equal(moved.contract_length, 3);
  assert.equal(moved.contract_end_season, 4);
});

// Swap: en kontraktløs rytter får kontrakt ved erhvervelse; en rytter med
// kontrakt arver uændret.
test("#1309: confirmSwapOffer create-if-missing / inherit-if-present pr. rytter", async () => {
  const db = baseDb({ windowStatus: "open" });
  // Modtager-hold (buyer) skal kunne afgive en rytter.
  for (let i = 0; i < 9; i++) {
    db.riders.push({ id: `r-rider-${i}`, firstname: "R", lastname: `${i}`, team_id: "buyer", pending_team_id: null, salary: 10, contract_length: null, contract_end_season: null });
  }
  // offered (rider-1) = kontraktløs; requested (req-rider) = har kontrakt.
  const offered = db.riders.find((r) => r.id === "rider-1");
  offered.salary = null;
  offered.current_production_value = 500_000;
  db.riders.push({
    id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null,
    salary: 7_500, current_production_value: 999_999, contract_length: 1, contract_end_season: 1,
  });
  db.swap_offers.push({
    id: "swap-c1", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-c1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  // offered (kontraktløs) → ny kontrakt, nu på buyer
  const movedOffered = db.riders.find((r) => r.id === "rider-1");
  assert.equal(movedOffered.team_id, "buyer");
  assert.equal(movedOffered.salary, computeFrozenSalary({ current_production_value: 500_000 }), "cpv 500_000 × satsen (#3989: division-blind)");
  assert.equal(movedOffered.contract_length, 2);
  assert.equal(movedOffered.contract_end_season, 2);
  // requested (har kontrakt) → uændret, nu på seller
  const movedRequested = db.riders.find((r) => r.id === "req-rider");
  assert.equal(movedRequested.team_id, "seller");
  assert.equal(movedRequested.salary, 7_500);
  assert.equal(movedRequested.contract_length, 1);
  assert.equal(movedRequested.contract_end_season, 1);
});

// ── #1995: udskudt holdskifte når rytteren er i et AKTIVT fleretape-løb ────────

test("#1995: confirmTransferOffer parkerer holdskiftet (Model B) når rytteren er i et aktivt etapeløb", async () => {
  const db = baseDb({ windowStatus: "open" });
  putRiderInActiveStageRace(db, "rider-1");
  db.transfer_offers.push({
    id: "offer-d1", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const notifs = [];
  const result = await confirmTransferOffer({
    supabase, offerId: "offer-d1", confirmingTeamId: "buyer",
    notifyTeamOwner: async (...args) => { notifs.push(args); },
  });

  assert.equal(result.ok, true);
  assert.equal(result.action, "deferred_stage_race", "aktivt etapeløb → deferred, ikke window_pending");

  const rider = db.riders.find((r) => r.id === "rider-1");
  assert.equal(rider.team_id, "seller", "rytteren bliver hos sælgeren til race-slut");
  assert.equal(rider.pending_team_id, "buyer", "holdskiftet er parkeret på pending_team_id");

  // Model B: pengene flyttes STRAKS og handlen er fuldført (accepted).
  assert.equal(db.teams.find((t) => t.id === "buyer").balance, 800, "køber betaler nu");
  assert.equal(db.teams.find((t) => t.id === "seller").balance, 700, "sælger krediteres nu");
  assert.equal(db.transfer_offers[0].status, "accepted", "Model B: offer er accepted, ikke window_pending");

  // #2174 · Fuld "gennemført"-notifikation ved bekræftelsen — med etapeløbs-
  // varianten. Titel/besked er nu EN-first (locale-koder i metadata).
  const done = notifs.filter((n) => n[2] === "Transfer completed!");
  assert.equal(done.length, 2, "begge ejere notificeres ved bekræftelsen");
  assert.match(done[0][3], /stage race/, "beskeden forklarer at skiftet sker efter løbet");
  assert.equal(done[0][5]?.messageCode, "notif.transfer.completed.messageBuyerDeferred", "deferred locale-kode medsendes");
});

test("#1995: rytter i endnu-ikke-startet etapeløb (stages_completed=0) skifter straks", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.races.push({ id: "race-notstarted", name: "Fremtid Rundt", race_type: "stage_race", status: "scheduled", stages_completed: 0 });
  db.race_entries.push({ race_id: "race-notstarted", rider_id: "rider-1" });
  db.transfer_offers.push({
    id: "offer-d2", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  const result = await confirmTransferOffer({
    supabase, offerId: "offer-d2", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted", "ikke-startet løb → straks-skifte");
  assert.equal(db.riders.find((r) => r.id === "rider-1").team_id, "buyer");
});

test("#1995: confirmSwapOffer parkerer BEGGE ryttere hvis én er i et aktivt etapeløb", async () => {
  const db = baseDb({ windowStatus: "open" });
  for (let i = 0; i < 9; i++) {
    db.riders.push({ id: `r-rider-${i}`, firstname: "R", lastname: `${i}`, team_id: "buyer", pending_team_id: null });
  }
  db.riders.push({ id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null });
  putRiderInActiveStageRace(db, "rider-1"); // kun den tilbudte er låst
  db.swap_offers.push({
    id: "swap-d1", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-d1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "deferred_stage_race");
  const offered = db.riders.find((r) => r.id === "rider-1");
  const requested = db.riders.find((r) => r.id === "req-rider");
  assert.equal(offered.team_id, "seller");
  assert.equal(offered.pending_team_id, "buyer", "tilbudt rytter parkeret");
  assert.equal(requested.team_id, "buyer");
  assert.equal(requested.pending_team_id, "seller", "ønsket rytter parkeret (atomisk swap)");
  assert.equal(db.swap_offers[0].status, "accepted", "Model B: swap er accepted");
});

// Wire-test: parkering ved confirm → flush ved race-finalisering flytter rytteren.
test("#1995: flushDeferredTransfersForRace flytter parkeret rytter når løbet finaliseres", async () => {
  const db = baseDb({ windowStatus: "open" });
  putRiderInActiveStageRace(db, "rider-1", "race-x");
  db.transfer_offers.push({
    id: "offer-d3", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });
  const supabase = makeSupabase(db);

  await confirmTransferOffer({
    supabase, offerId: "offer-d3", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });
  assert.equal(db.riders.find((r) => r.id === "rider-1").pending_team_id, "buyer");

  // Løbet finaliseres → flush.
  const raceRow = db.races.find((r) => r.id === "race-x");
  raceRow.status = "completed";
  const notifs = [];
  const flushed = await flushDeferredTransfersForRace(
    supabase,
    { id: "race-x", race_type: "stage_race", name: "Test Rundt" },
    { notifyTeamOwner: async (...args) => { notifs.push(args); } }
  );

  assert.equal(flushed.ridersFlushed, 1);
  const rider = db.riders.find((r) => r.id === "rider-1");
  assert.equal(rider.team_id, "buyer", "flush flytter team_id");
  assert.equal(rider.pending_team_id, null, "parkering ryddet");
  assert.equal(notifs.length, 1, "én ankomst-besked til køberen");
  assert.equal(notifs[0][0], "buyer");

  // Idempotens: genkørsel flusher intet.
  const again = await flushDeferredTransfersForRace(
    supabase, { id: "race-x", race_type: "stage_race" }, { notifyTeamOwner: async () => {} }
  );
  assert.equal(again.ridersFlushed, 0, "genkørsel er no-op");
});

// ── #2797: swap-stien graduerer akademi-ryttere til senior, ligesom #3650 gør
// for direkte transfermarkeds-salg. Uden dette kunne en byttehandel omgå
// akademiets 8-plads-cap: en akademi-rytter der byttes ind landede som
// is_academy=true hos modparten, uden om det tjek der ellers kun kører ved
// intake/auktion/promote/demote → 9/8 (Discord-rapport 21/7, gentaget 10/8).

test("#2797: confirmSwapOffer graduerer en akademi-rytter til senior hos modtageren (offered-side) — modtagerens akademi kan aldrig ende over 8/8 via swap", async () => {
  const db = baseDb({ windowStatus: "open" });
  const rider = db.riders.find((r) => r.id === "rider-1");
  rider.is_academy = true; // sælgerens akademi-rytter tilbydes i byttet
  // Modtagerens (buyer) akademi er allerede fuld — 8/8 — netop scenariet fra
  // bug-rapporten. Grunder graduation-fixet håndhæves capen aldrig direkte
  // her, men riderens is_academy skal EFTER byttet være false, uanset.
  for (let i = 0; i < 8; i++) {
    db.riders.push({ id: `academy-full-${i}`, firstname: "A", lastname: `${i}`, team_id: "buyer", pending_team_id: null, is_academy: true });
  }
  db.riders.push({ id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null, is_academy: false });
  db.swap_offers.push({
    id: "swap-academy-1", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-academy-1", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  const moved = db.riders.find((r) => r.id === "rider-1");
  assert.equal(moved.team_id, "buyer", "rytteren skiftede hold");
  assert.equal(moved.is_academy, false, "graduerer til senior ved byttet — lander IKKE i modtagerens akademi (aldrig 9/8)");
  // Den anden ben af byttet (senior for senior) er upåvirket.
  assert.equal(db.riders.find((r) => r.id === "req-rider").team_id, "seller");
  assert.equal(db.riders.find((r) => r.id === "req-rider").is_academy, false);
  // Modtagerens akademi står stadig på 8 — ikke 9.
  const buyerAcademyCount = db.riders.filter((r) => r.team_id === "buyer" && r.is_academy === true).length;
  assert.equal(buyerAcademyCount, 8, "modtagerens akademi forbliver på 8/8 — den byttede rytter talte aldrig med");
});

test("#2797: confirmSwapOffer graduerer BEGGE sider hvis begge ryttere kommer fra en akademi", async () => {
  const db = baseDb({ windowStatus: "open" });
  const rider = db.riders.find((r) => r.id === "rider-1");
  rider.is_academy = true;
  db.riders.push({ id: "req-academy-rider", firstname: "Req", lastname: "Talent", team_id: "buyer", pending_team_id: null, is_academy: true });
  db.swap_offers.push({
    id: "swap-academy-2", offered_rider_id: "rider-1", requested_rider_id: "req-academy-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-academy-2", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  assert.equal(db.riders.find((r) => r.id === "rider-1").is_academy, false, "tilbudt akademi-rytter graduerer hos modtageren");
  assert.equal(db.riders.find((r) => r.id === "req-academy-rider").is_academy, false, "ønsket akademi-rytter graduerer hos den oprindelige ejer");
});

// #1995-varianten: når byttet parkeres (pending_team_id) fordi én rytter er i
// et aktivt etapeløb, skal is_academy graduere med det samme på det ben der
// parkeres — akademi-status følger tilbuddet, ikke først registreringen.
test("#2797: confirmSwapOffer graduerer akademi-rytteren ved PARKERING, ikke først ved registrering", async () => {
  const db = baseDb({ windowStatus: "open" });
  const rider = db.riders.find((r) => r.id === "rider-1");
  rider.is_academy = true;
  for (let i = 0; i < 9; i++) {
    db.riders.push({ id: `r-rider-${i}`, firstname: "R", lastname: `${i}`, team_id: "buyer", pending_team_id: null });
  }
  db.riders.push({ id: "req-rider", firstname: "Req", lastname: "Star", team_id: "buyer", pending_team_id: null });
  putRiderInActiveStageRace(db, "rider-1"); // kun den tilbudte er låst
  db.swap_offers.push({
    id: "swap-academy-3", offered_rider_id: "rider-1", requested_rider_id: "req-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });
  const supabase = makeSupabase(db);

  const result = await confirmSwapOffer({
    supabase, swapId: "swap-academy-3", confirmingTeamId: "buyer", notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "deferred_stage_race");
  const offered = db.riders.find((r) => r.id === "rider-1");
  assert.equal(offered.team_id, "seller", "endnu ikke flyttet — parkeret");
  assert.equal(offered.pending_team_id, "buyer");
  assert.equal(offered.is_academy, false, "graduerer allerede ved parkering, ikke først ved race-flush");
});

// ── #4619: `squad` skrives SAMMEN med `is_academy` på de ikke-graduerings-stier
//
// Efter backfill'en bærer `riders.squad` sandheden ('u23'/'junior' på
// ungdomsryttere). Stierne herunder (direkte transfersalg, byttehandel) er
// UAFHÆNGIGE af Graduation Day og flippede tidligere kun `is_academy`. Resultatet
// ville være en rytter med is_academy=false OG squad='u23': `effectiveSquad()`
// (squads.js) læser `squad` FØRST og kalder ham fortsat U23, og
// `countSquadMembers` tæller direkte på kolonnen — så han optager en U23-plads på
// KØBERENS loft uden at være akademirytter nogen steder.

test("#4619: confirmTransferOffer sætter squad='senior' sammen med is_academy=false ved salg af en U23-akademirytter", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.riders.push({
    id: "u23-rider-1", firstname: "Theo", lastname: "Talent",
    team_id: "seller", pending_team_id: null, is_academy: true, squad: "u23",
    salary: 5_000, base_value: 50_000, prize_earnings_bonus: 0,
    current_production_value: 20_000, contract_length: 2, contract_end_season: 3,
  });
  db.transfer_offers.push({
    id: "offer-u23-1", rider_id: "u23-rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 300, counter_amount: null, status: "awaiting_confirmation",
    buyer_confirmed: false, seller_confirmed: true,
  });

  const result = await confirmTransferOffer({
    supabase: makeSupabase(db), offerId: "offer-u23-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.ok, true);
  const rider = db.riders.find((r) => r.id === "u23-rider-1");
  assert.equal(rider.team_id, "buyer");
  assert.equal(rider.is_academy, false);
  assert.equal(rider.squad, "senior", "squad følger med — ellers optager han en U23-plads på køberens loft");
});

test("#4619: confirmSwapOffer sætter squad='senior' på BEGGE byttede ungdomsryttere (junior + u23)", async () => {
  const db = baseDb({ windowStatus: "open" });
  const offered = db.riders.find((r) => r.id === "rider-1");
  offered.is_academy = true;
  offered.squad = "junior";
  db.riders.push({
    id: "req-u23-rider", firstname: "Req", lastname: "Talent",
    team_id: "buyer", pending_team_id: null, is_academy: true, squad: "u23",
  });
  db.swap_offers.push({
    id: "swap-squad-1", offered_rider_id: "rider-1", requested_rider_id: "req-u23-rider",
    proposing_team_id: "seller", receiving_team_id: "buyer",
    cash_adjustment: 0, counter_cash: null, status: "awaiting_confirmation",
    proposing_confirmed: true, receiving_confirmed: false,
  });

  const result = await confirmSwapOffer({
    supabase: makeSupabase(db), swapId: "swap-squad-1", confirmingTeamId: "buyer",
    notifyTeamOwner: async () => {},
  });

  assert.equal(result.action, "accepted");
  const movedOffered = db.riders.find((r) => r.id === "rider-1");
  const movedRequested = db.riders.find((r) => r.id === "req-u23-rider");
  assert.equal(movedOffered.is_academy, false);
  assert.equal(movedOffered.squad, "senior", "junior-rytteren lander som senior hos modtageren");
  assert.equal(movedRequested.is_academy, false);
  assert.equal(movedRequested.squad, "senior", "U23-rytteren lander som senior hos den oprindelige ejer");
});


test("#2176: current auto-price conflict at atomic execution moves no rider and pays no money", async () => {
  const db = baseDb({ windowStatus: "open" });
  db.app_config = [{ key: "auto_accept_enabled", value: "on" }];
  db.transfer_offers.push({ id: "boundary", rider_id: "rider-1", seller_team_id: "seller", buyer_team_id: "buyer",
    offer_amount: 200, status: "awaiting_confirmation", buyer_confirmed: false, seller_confirmed: true });
  const client = makeSupabase(db, { claimTransfer: params => {
    assert.equal(params.p_price, 200);
    return { status: "offer_at_auto_accept_price", auto_accept_price: 200, listing_id: "listing" };
  } });
  const result = await confirmTransferOffer({ supabase: client, offerId: "boundary", confirmingTeamId: "buyer",
    now: new Date("2026-11-09T10:00:00Z") });
  assert.equal(result.ok, false);
  assert.equal(result.code, "offer_at_auto_accept_price");
  assert.equal(db.riders.find(r => r.id === "rider-1").team_id, "seller");
  assert.equal(client._finance.length, 0);
  assert.equal(db.transfer_offers.find(row => row.id === "boundary").status,"withdrawn");
  const retry = await confirmTransferOffer({supabase:client,offerId:"boundary",confirmingTeamId:"buyer",now:new Date("2026-11-09T10:00:01Z")});
  assert.equal(retry.code,"not_awaiting_confirmation");
  assert.equal(client._finance.length,0);
});


test("#2176: boundary recovery preserves a concurrently changed negotiation",async()=>{
  for (const changed of [
    {status:"countered",counter_amount:150,buyer_confirmed:false,seller_confirmed:false},
    {status:"awaiting_confirmation",counter_amount:150,buyer_confirmed:true,seller_confirmed:true},
    {status:"awaiting_confirmation",offer_amount:201,buyer_confirmed:true,seller_confirmed:true},
  ]) {
    const db=baseDb({windowStatus:"open"});
    db.app_config=[{key:"auto_accept_enabled",value:"on"}];
    const offer={id:"boundary-race",rider_id:"rider-1",seller_team_id:"seller",buyer_team_id:"buyer",offer_amount:200,counter_amount:null,status:"awaiting_confirmation",buyer_confirmed:false,seller_confirmed:true};
    db.transfer_offers.push(offer);
    const client=makeSupabase(db,{claimTransfer:()=>{
      Object.assign(offer,changed);
      return {status:"offer_at_auto_accept_price",auto_accept_price:200,listing_id:"listing"};
    }});
    const result=await confirmTransferOffer({supabase:client,offerId:offer.id,confirmingTeamId:"buyer",now:new Date("2026-11-09T10:00:00Z")});
    assert.equal(result.code,"offer_at_auto_accept_price");
    for (const [key,value] of Object.entries(changed)) assert.equal(offer[key],value);
    assert.equal(client._finance.length,0);
    assert.equal(db.riders.find(row=>row.id==="rider-1").team_id,"seller");
  }
});
