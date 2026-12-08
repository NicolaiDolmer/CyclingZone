// #6181 + #2176 · Pengelaas PR 5: backend-siden af M3
// (database/2026-11-07-6181-m3-market-commitment.sql).
//
// Ejer-beslutning 5 (7/11): en vinder maa aldrig mangle penge eller plads ved
// auktionens slut. Selve laasen ligger i databasen: tre triggere tjekker penge og
// plads under holdlaasen (samme noegle som increment_balance_with_audit), naar et
// bud, et autobud eller en auktion med en startbyder skrives. Denne fil:
//
//   1. laeser kontakten market_commitment_6181 (kun "on"/true taender),
//   2. oversaetter triggerens fejl ("market_gate_6181:<kode>") til de fejlkoder,
//      ruterne allerede bruger (ingen ny spillertekst),
//   3. giver proxy-cascaden et for-tjek af penge OG plads (samme SQL-regel som
//      triggeren), saa et autobud uden plads stoppes paent i stedet for at
//      vaelte cascaden,
//   4. lader transfer-bekraeftelsen taelle koeberens foerende auktioner som
//      pladser og saelgerens ryttere paa auktion som udgaaende (gulvet),
//   5. goer POST /auctions' startbud til et krav om penge (worst case, ogsaa
//      autobud uden foering) og plads, ikke kun en advarsel.
//
// Kontakten slukket = bit-identisk: hver funktion her returnerer null/false eller
// lader tilstanden vaere uroert, foer den laver et eneste opslag ud over selve
// kontakten. Triggerfejl kan kun opstaa, naar kontakten er taendt i databasen.
import { fetchAuctionCommitment } from "./availableBalance.js";
import { getMinimumAuctionBid } from "./auctionRules.ts";
import { MAX_SQUAD_SIZE } from "./marketUtils.js";
import { CLUB_RIDER_CAP } from "./squads.js";
import { fetchAtRiskCount } from "./squadRiskGuard.js";
import { isMarketProtectionEnabled2176, marketProtectedTeamIds2176 } from "./marketBeta2176.ts";

export const MARKET_COMMITMENT_FLAG = "market_commitment_6181";
export const MARKET_GATE_PREFIX = "market_gate_6181:";
const ACTIVE = ["active", "extended"];

export function isMarketCommitmentValueOn(value) {
  return value === true || value === "on";
}

// Laeses friskt: databasens triggere laeser samme raekke ved hvert bud, og
// backenden maa ikke koere med en anden tilstand end databasen i et minut.
export async function isMarketCommitment6181On(supabase) {
  // A failed read is unknown, not proof that the database gate is off.
  // Missing/off values still preserve the pre-migration legacy path.
  const { data, error } = await supabase.from("app_config")
    .select("value").eq("key", MARKET_COMMITMENT_FLAG).maybeSingle();
  if (error) throw new Error(`marketCommitment6181: flag lookup failed: ${error.message}`);
  return isMarketCommitmentValueOn(data?.value);
}

/** Triggerens kode ("insufficient_available_balance" | "squad_full" | "price_changed"), ellers null. */
export function marketGateCode(error) {
  if (!error || error.code !== "P0001") return null;
  const msg = String(error.message || "");
  const at = msg.indexOf(MARKET_GATE_PREFIX);
  if (at < 0) return null;
  const code = msg.slice(at + MARKET_GATE_PREFIX.length).trim().split(/\s/)[0];
  return code || null;
}

/** Context is produced by the accepted SQL bid while holding its auction lock. */
export function readBidContext6181(data) {
  const price = Number(data?.expectedPrice);
  const matchedTeam = data?.matchedTeam ?? null;
  const matchRejected = data?.matchRejected ?? null;
  const tieResolved = data?.tieResolved ?? false;
  if (!data || !Number.isSafeInteger(price) || price < 0 || typeof data.placed !== 'boolean' ||
      !(data.previousLeader === null || typeof data.previousLeader === 'string') ||
      !(data.expectedLeader === null || typeof data.expectedLeader === 'string') ||
      (data.placed && (!data.expectedLeader || price <= 0)) || typeof tieResolved !== 'boolean' ||
      !(matchedTeam === null || typeof matchedTeam === 'string') ||
      !(matchRejected === null || ['insufficient_available_balance','squad_full'].includes(matchRejected)) ||
      (matchedTeam !== null && (!data.placed || !data.expectedLeader || !tieResolved || matchedTeam !== data.previousLeader ||
        matchedTeam === data.expectedLeader || matchRejected !== null)) ||
      (matchRejected !== null && (!data.placed || !data.previousLeader || !tieResolved))) {
    throw new Error('marketCommitment6181: invalid accepted-bid context');
  }
  return { previousLeader:data.previousLeader, expectedPrice:price, expectedLeader:data.expectedLeader, placed:data.placed,
    tieResolved, matchedTeam, matchRejected };
}

// Disponibelt beloeb til fejlbeskeden: saldo minus forpligtelsen uden denne auktion.
// null = ukendt (opslaget fejlede); beskeden maa saa ikke paastaa et tal.
async function availableExcluding(supabase, teamId, auctionId) {
  const [teamRes, commitRes] = await Promise.all([
    supabase.from("teams").select("balance").eq("id", teamId).maybeSingle(),
    supabase.rpc("team_market_commitment", { p_team_id: teamId, p_exclude_auction_id: auctionId ?? null }),
  ]);
  if (teamRes?.error || commitRes?.error || teamRes?.data == null || commitRes?.data == null) {
    console.error("[marketCommitment6181] could not read available balance for message", {
      teamId,
      error: teamRes?.error?.message || commitRes?.error?.message || "no data",
    });
    return null;
  }
  return Math.max(0, (Number(teamRes.data.balance) || 0) - (Number(commitRes.data) || 0));
}

/**
 * PATCH /auctions/:id/proxy, taendt: et saenket loft frigiver kun penge, saa et
 * overforpligtet hold skal kunne gemme det. Slukket => false (ruten er uaendret).
 *
 * @param {{ marketGateOn: boolean, proxies: Array<{ auction_id: string, max_amount: number|string }>, auctionId: string, nextMax: number }} args
 */
export function isLoweredProxy6181({ marketGateOn, proxies, auctionId, nextMax }) {
  if (!marketGateOn) return false;
  const standing = (proxies || []).find((p) => p.auction_id === auctionId);
  return standing != null && nextMax <= Number(standing.max_amount);
}

const SQUAD_FULL_BODY = (maxRiders = MAX_SQUAD_SIZE) => ({
  error: `Your squad is full (${maxRiders} riders). Sell a rider before you bid on a new one.`,
  errorCode: "squad_full_bid",
  errorParams: { maxRiders },
});

/**
 * Oversaet en triggerfejl til et HTTP-svar med en eksisterende fejlkode.
 * Returnerer null, hvis fejlen ikke kommer fra M3-gaten.
 *
 * @param {any} supabase
 * @param {any} error  fejlen fra insert/upsert
 * @param {{ kind: "bid" | "proxy" | "start", teamId: string, auctionId?: string | null }} ctx
 * @returns {Promise<{ status: number, body: Record<string, unknown> } | null>}
 */
export async function marketGateResponse6181(supabase, error, { kind, teamId, auctionId = null }) {
  const code = marketGateCode(error);
  if (code === "club_roster_full" || error?.message === "club_roster_full") return { status: 400, body: SQUAD_FULL_BODY(CLUB_RIDER_CAP) };
  if (!code) return null;
  if (code === "squad_full") return { status: 400, body: SQUAD_FULL_BODY() };

  if (code === "price_changed" && auctionId) {
    const { data: fresh, error: freshError } = await supabase.from("auctions").select("current_price, current_bidder_id").eq("id", auctionId).maybeSingle();
    if (freshError) console.error("[marketCommitment6181] could not read price for 409", { auctionId, error: freshError.message });
    return {
      status: 409,
      body: {
        error: "price_changed",
        currentPrice: fresh?.current_price ?? null,
        minimumBid: fresh ? getMinimumAuctionBid(fresh.current_price, { hasActiveBid: Boolean(fresh.current_bidder_id) }) : null,
      },
    };
  }

  if (kind === "start") {
    return {
      status: 400,
      body: { error: "The starting bid exceeds your available balance, including active auction leads", errorCode: "start_bid_exceeds_balance" },
    };
  }

  const available = await availableExcluding(supabase, teamId, auctionId);
  if (available === null) {
    return {
      status: 400,
      body: {
        error: "Your available balance doesn't cover this after your existing bids and auto-bids.",
        errorCode: "insufficient_balance_amount_unknown",
      },
    };
  }
  if (kind === "proxy") {
    return {
      status: 400,
      body: {
        error: `You have ${available.toLocaleString("da-DK")} CZ$ left after your existing bids and auto-bids`,
        errorCode: "insufficient_balance_after_proxy",
        errorParams: { available },
      },
    };
  }
  return {
    status: 400,
    body: {
      error: `You have ${available.toLocaleString("da-DK")} CZ$ left after your existing bids`,
      errorCode: "insufficient_balance_after_bids",
      errorParams: { available },
    },
  };
}

/**
 * Bud-ruten, taendt: triggeren har allerede sat pris og foerer under laasen.
 * Den gamle ubetingede opdatering kunne overskrive et hoejere bud, der landede
 * imellem; her opdateres kun, hvis prisen stadig er lavere (fx hvis kontakten
 * blev slaaet til i databasen mellem buddet og dette kald).
 */
export async function syncBidLeader6181(supabase, { auctionId, amount, teamId, openingAtStartPrice = false }) {
  const query = supabase
    .from("auctions")
    .update({ current_price: amount, current_bidder_id: teamId })
    .eq("id", auctionId)
    .in("status", ["active", "extended"]);
  // Before the reservation migration, a first bid can equal the start price.
  // Require both old values so this fallback never displaces a real leader.
  const { error } = await (openingAtStartPrice
    ? query.eq("current_price", amount).is("current_bidder_id", null)
    : query.lt("current_price", amount));
  if (error) console.error("[marketCommitment6181] leader sync failed", { auctionId, error: error.message });
}

/**
 * For-tjek til proxy-cascaden (canAffordAutoBidFn): penge OG plads med samme
 * SQL-regel som triggeren. Selve skrivningen er stadig gated af triggeren; dette
 * tjek goer bare, at et autobud uden plads behandles som udtoemt i stedet for at
 * vaelte cascaden. Pengesti: en laesefejl kastes (#2997).
 */
export async function canAffordAutoBid6181(supabase, teamId, autoBidAmount, auctionId, { checkSeat = true, checkProxyCap = true } = {}) {
  const [auctionRes, proxyRes] = await Promise.all([
    supabase.from("auctions").select("current_bidder_id, is_youth").eq("id", auctionId).maybeSingle(),
    checkProxyCap ? supabase.from("auction_proxy_bids").select("max_amount").eq("auction_id", auctionId).eq("team_id", teamId).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (auctionRes?.error) throw new Error(`canAffordAutoBid6181: could not load auction ${auctionId}: ${auctionRes.error.message}`);
  if (proxyRes?.error) throw new Error(`canAffordAutoBid6181: could not load proxy for ${teamId}: ${proxyRes.error.message}`);
  const auction = auctionRes?.data;
  if (!auction) return false;
  const amount = Math.max(Number(autoBidAmount) || 0, Number(proxyRes?.data?.max_amount) || 0);
  const { data: issue, error } = await supabase.rpc("market_bid_issue_6181", {
    p_team_id: teamId,
    p_auction_id: auctionId,
    p_amount: amount,
    p_seat: checkSeat && !auction.is_youth && auction.current_bidder_id !== teamId,
  });
  if (error) throw new Error(`canAffordAutoBid6181: market_bid_issue_6181 failed for ${teamId}: ${error.message}`);
  return issue == null;
}

export async function canAffordAutoBidScoped2176(supabase, teamId, amount, auctionId) {
  const checkSeat = await isMarketProtectionEnabled2176(supabase, { teamId, auctionId });
  return canAffordAutoBid6181(supabase, teamId, amount, auctionId, { checkSeat, checkProxyCap: checkSeat });
}

/**
 * Ren regel: juster to markedstilstande (getTeamMarketState) med markedets
 * forpligtelser. Koeberens foerende auktioner er pladser, han allerede har lovet
 * vaek; saelgerens egne ryttere paa auktion er paa vej ud (gulvet). Muterer kun
 * future_count, som alle trup-tjek laeser.
 */
export function applyMarketSeatCounts({ buyerState = null, sellerState = null, buyerLeading = 0, sellerOutgoing = 0 } = {}) {
  if (buyerState && buyerLeading > 0) {
    buyerState.future_count = (buyerState.future_count ?? buyerState.total_count ?? 0) + buyerLeading;
    buyerState.market_leading_count = buyerLeading;
  }
  if (sellerState && sellerOutgoing > 0) {
    sellerState.future_count = (sellerState.future_count ?? sellerState.total_count ?? 0) - sellerOutgoing;
    sellerState.market_outgoing_auction_count = sellerOutgoing;
  }
}

async function countLeadingAuctions(supabase, teamId) {
  const { count, error } = await supabase
    .from("auctions")
    .select("id", { count: "exact", head: true })
    .in("status", ACTIVE)
    .eq("current_bidder_id", teamId);
  if (error) throw new Error(`marketCommitment6181: could not count leading auctions for ${teamId}: ${error.message}`);
  return count || 0;
}

async function fetchOutgoingAuctionRiderIds(supabase, teamId, excludeRiderId) {
  const { data, error } = await supabase.rpc("team_outgoing_auction_rider_ids", {
    p_team_id: teamId,
    p_exclude_rider_id: excludeRiderId ?? null,
  });
  if (error) throw new Error(`marketCommitment6181: could not load outgoing auctions for ${teamId}: ${error.message}`);
  return Array.isArray(data) ? data.filter(Boolean) : [];
}

// En rytter paa auktion, der ogsaa er i risiko (kontraktudloeb/pension), maa kun
// taelles een gang: risiko-taellingen genberegnes uden auktionsrytterne.
async function applySellerOutgoing(supabase, sellerState, excludeRiderId, seasonNumber) {
  const ids = await fetchOutgoingAuctionRiderIds(supabase, sellerState.id, excludeRiderId);
  if (ids.length > 0 && seasonNumber != null && sellerState.at_risk_count != null) {
    sellerState.at_risk_count = await fetchAtRiskCount(supabase, sellerState.id, seasonNumber, {
      excludeRiderIds: [excludeRiderId, ...ids].filter(Boolean),
    });
  }
  applyMarketSeatCounts({ sellerState, sellerOutgoing: ids.length });
}

/**
 * Transfer-bekraeftelse (executeTransferOffer): taendt => koeberens foerende
 * auktioner og saelgerens ryttere paa auktion indgaar i trup-tjekkene.
 * Slukket => ingen opslag, ingen mutation.
 */
export async function applyTransferMarketCommitment6181(supabase, { buyerState, sellerState, riderId = null, seasonNumber = null }) {
  const protectedTeams = await marketProtectedTeamIds2176(supabase, [buyerState?.id, sellerState?.id].filter(Boolean));
  const buyerLeading = buyerState?.id && protectedTeams.has(buyerState.id) ? await countLeadingAuctions(supabase, buyerState.id) : 0;
  applyMarketSeatCounts({ buyerState, buyerLeading });
  if (sellerState?.id && protectedTeams.has(sellerState.id)) {
    await applySellerOutgoing(supabase, sellerState, riderId, seasonNumber);
    return true;
  }
  return false;
}

/**
 * Saelgers gulv (POST /auctions paa egen rytter, frigivelse): taendt => holdets
 * andre ryttere paa auktion taeller som udgaaende. Slukket => uroert.
 */
export async function applySellerOutgoingAuctions6181(supabase, sellerState, excludeRiderId = null, { seasonNumber = null } = {}) {
  if (!sellerState?.id || !(await isMarketProtectionEnabled2176(supabase, { teamId: sellerState.id }))) return false;
  await applySellerOutgoing(supabase, sellerState, excludeRiderId, seasonNumber);
  return true;
}

/**
 * Ren regel for POST /auctions' startbyder: worst case-forpligtelse (ogsaa
 * autobud uden foering) + startprisen skal kunne betales, og der skal vaere en
 * plads (future_count + foerende auktioner + 1 <= loftet). null = ok.
 */
export function getAuctionStartCommitmentIssue({ balance, commitment, price, seatsInUse, maxRiders = MAX_SQUAD_SIZE }) {
  if ((Number(balance) || 0) - (Number(commitment) || 0) < (Number(price) || 0)) {
    return { code: "start_bid_exceeds_balance" };
  }
  if ((Number(seatsInUse) || 0) + 1 > maxRiders) {
    return { code: "squad_full_bid", maxRiders };
  }
  return null;
}

/**
 * POST /auctions: taendt => startbyderen skal have penge og plads (ellers et
 * HTTP-svar med de eksisterende fejlkoder). Slukket => null uden opslag, og
 * ruten koerer sit gamle tjek uaendret.
 *
 * @returns {Promise<{ status: number, body: Record<string, unknown> } | null>}
 */
// #9158: youthSeatAvailable = the opening bidder gets a youth-squad seat for a
// young rider when the senior squad is full, so the senior seat count is
// skipped (the database reservation trigger still holds 30/30/60).
export async function auctionStartCommitmentResponse6181(supabase, { teamId, teamState, price, youthSeatAvailable = false }) {
  if (!teamId || !(await isMarketProtectionEnabled2176(supabase, { teamId }))) return null;
  const [commitment, leading] = await Promise.all([
    fetchAuctionCommitment(supabase, teamId),
    countLeadingAuctions(supabase, teamId),
  ]);
  const issue = getAuctionStartCommitmentIssue({
    balance: teamState?.balance,
    commitment,
    price,
    seatsInUse: youthSeatAvailable ? 0 : (teamState?.future_count ?? teamState?.total_count ?? 0) + leading,
  });
  if (!issue) return null;
  if (issue.code === "squad_full_bid") return { status: 400, body: SQUAD_FULL_BODY() };
  return {
    status: 400,
    body: { error: "The starting bid exceeds your available balance, including active auction leads", errorCode: "start_bid_exceeds_balance" },
  };
}
