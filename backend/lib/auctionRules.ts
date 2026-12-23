import { SQUAD_FINE_AMOUNT, SQUAD_PENALTY_POINTS } from "./squadEnforcement.js";

type NumericInput = number | string | null | undefined;
type OptionalId = string | null | undefined;

type AuctionRider = {
  is_retired?: boolean | null;
  is_academy?: boolean | null;
  team_id?: OptionalId;
  pending_team_id?: OptionalId;
};

import { CLUB_RIDER_CAP } from "./squads.js";

type TeamSquadState = {
  rider_count?: number | null;
  club_count?: number | null;
  squad_limits?: { max?: number | null } | null;
  future_count?: number | null;
  total_count?: number | null;
};

type SquadBidOptions = {
  teamState?: TeamSquadState | null;
  activeLeadingCount?: number;
  alreadyLeadingThisAuction?: boolean;
};

type LeadingAuction = { id: string; current_price?: NumericInput };
type AuctionProxy = { auction_id?: OptionalId; max_amount?: NumericInput };
type SquadBidWarning = {
  code: "squad_capacity_exceeded";
  totalAfter: number;
  maxRiders: number;
  exceedBy: number;
  finePerRider: number;
  penaltyPointsPerRider: number;
};

// Hard block: ny auktion på rytter der har vundet en tidligere auktion og
// afventer overførsel (pending_team_id sat). Uden denne gate kunne enhver
// re-auktionere en rytter der allerede er på vej til et andet hold —
// finalize-steget ville senere annullere den nye auktion via stale-owner-tjek
// i auctionFinalization.js, men UX'en er ødelagt: bud afgivet, leder
// notificeres "auktion annulleret", penge bundet i mellemtiden.
//
// Rammer alle managers (også winneren selv) — rytteren er ikke fysisk på noget
// hold endnu og kan ikke sælges videre før transfervinduet flusher pending → team_id.
export function getAuctionStartIssue({
  rider,
  requestingTeamId,
}: { rider?: AuctionRider | null; requestingTeamId?: OptionalId } = {}) {
  if (rider?.is_retired) {
    return { code: "rider_retired" };
  }
  // #3650 (ejer-direktiv 17/8): akademi-ryttere kan nu sættes PÅ AUKTION af
  // deres EGET hold — samme direkte-salg som transferlisten allerede tillader
  // (#1824-guarden lempet i POST /transfers). Salget graduerer atomisk til
  // senior hos køberen ved handlens gennemførelse (auctionFinalization.js'
  // graduatePatch, samme mønster som en graduate-sælg-auktion "#932" allerede
  // bruger). Et frit/AI-ejet akademi-prospekt (IKKE ejet af den anmodende
  // manager) er stadig blokeret — det hører til intake-/graduation-flowet, ikke
  // det åbne marked. Uden own-team-undtagelsen kunne enhver manager auktionere
  // et andet holds akademi-prospekt. Spejler is_academy-GUARD-lempelsen i
  // POST /transfers + loadOwnedSeniorRiderForAction (transfer/fyr-flow uændret).
  if (rider?.is_academy && rider?.team_id !== requestingTeamId) {
    return { code: "rider_is_academy" };
  }
  if (rider?.pending_team_id) {
    return { code: "rider_pending_transfer" };
  }
  return null;
}

// #1089: dobbelt-salgs-guard mellem auktioner og byttehandler.
// En rytter på aktiv auktion må ikke samtidig indgå i en byttehandel — ellers
// kan samme rytter både blive solgt på auktionen og byttet væk. Auktioner kan
// ikke annulleres af manageren selv, så konflikten skal blokeres ved kilden.
export const ACTIVE_AUCTION_STATUSES = ["active", "extended"];

// Åbne swap-tilstande = handlen kan stadig blive til noget. window_pending er
// IKKE med: dér er rytterne allerede parkeret på pending_team_id, som
// getAuctionStartIssue blokerer separat.
export const OPEN_SWAP_STATUSES = ["pending", "countered", "awaiting_confirmation"];

// Gate for POST /api/transfers/swaps: ingen af de to ryttere i byttehandlen må
// have en aktiv auktion. activeAuctionRiderIds = rider_id'er med status i
// ACTIVE_AUCTION_STATUSES (kalderen querier auctions for de to ryttere).
export function getSwapAuctionConflict({
  offeredRiderId,
  requestedRiderId,
  activeAuctionRiderIds = [],
}: {
  offeredRiderId?: OptionalId;
  requestedRiderId?: OptionalId;
  activeAuctionRiderIds?: readonly string[];
} = {}) {
  const active = new Set(activeAuctionRiderIds);
  if (offeredRiderId && active.has(offeredRiderId)) {
    return { code: "offered_rider_on_auction" };
  }
  if (requestedRiderId && active.has(requestedRiderId)) {
    return { code: "requested_rider_on_auction" };
  }
  return null;
}

// #1748 (a): én rytter må kun kunne anskaffes ad ÉN vej ad gangen. En rytter på
// en AKTIV auktion (status active/extended) må ikke samtidig kunne købes/bydes på
// via transfer-markedet — ellers kan samme rytter både vindes på auktionen OG
// købes via transfer, og en af handlerne efterlader penge bundet / et halvt salg.
// Symmetrisk med getSwapAuctionConflict (swap-siden) og getAuctionStartSwapIssue
// (auktion-vs-swap). activeAuctionRiderIds = rider_id'er med status i
// ACTIVE_AUCTION_STATUSES (kalderen querier auctions for den/de relevante ryttere).
export function getTransferAuctionConflict({
  riderId,
  activeAuctionRiderIds = [],
}: { riderId?: OptionalId; activeAuctionRiderIds?: readonly string[] } = {}) {
  if (riderId && new Set(activeAuctionRiderIds).has(riderId)) {
    return { code: "rider_on_auction" };
  }
  return null;
}

// #3963: en rytter på en AKTIV auktion må ikke kunne fyres (POST
// /riders/:id/release). release nulstiller kun rider-rækken (team_id = NULL)
// og rører ALDRIG selve auktionsrækken, så uden denne gate kører auktionen
// videre uden ejer frem til finalize — hvor "implicit first bid"-fallbacket i
// getEffectiveAuctionBidderId (auctionFinalization.js) tidligere gjorde
// fyreren til sin egen (eneste) byder på rytteren han netop havde fyret, uden
// nogensinde at have budt. Symmetrisk med getTransferAuctionConflict/
// getSwapAuctionConflict — samme single-source-of-truth
// (getActiveAuctionRiderIds) som de øvrige "kun ÉN vej ad gangen"-gates.
export function getReleaseAuctionConflict({
  riderId,
  activeAuctionRiderIds = [],
}: { riderId?: OptionalId; activeAuctionRiderIds?: readonly string[] } = {}) {
  if (riderId && new Set(activeAuctionRiderIds).has(riderId)) {
    return { code: "rider_on_auction" };
  }
  return null;
}

// Symmetrisk gate for POST /api/auctions (#1089): en rytter der er TILBUDT i et
// åbent swap-tilbud kan ikke sættes på auktion — manageren har selv oprettet
// swap-tilbuddet og må trække det tilbage først. Vi blokerer bevidst IKKE på
// "rytteren er ØNSKET i andres swap-tilbud": det ville lade enhver manager
// låse andres ryttere ude af auktionsmarkedet ved blot at sende swap-forslag.
export function getAuctionStartSwapIssue({
  riderId,
  openSwapOfferedRiderIds = [],
}: { riderId?: OptionalId; openSwapOfferedRiderIds?: readonly string[] } = {}) {
  if (riderId && new Set(openSwapOfferedRiderIds).has(riderId)) {
    return { code: "rider_in_open_swap" };
  }
  return null;
}

// Startpris-gate for ny auktion (POST /api/auctions).
// - Egen rytter: pris skal være mellem 0 og Værdi (sælg billigt hvis du vil, men
//   ingen kunstig inflation over rytterens Værdi).
// - AI/fri rytter: pris skal mindst matche Værdi (markedsgulv mod low-balling).
// Tom/udeladt pris = intet issue (route defaulter til Værdi).
export function getAuctionStartPriceIssue({
  startingPrice,
  riderValue,
  isOwnRider = false,
}: { startingPrice?: NumericInput; riderValue?: NumericInput; isOwnRider?: boolean } = {}) {
  if (startingPrice === null || startingPrice === undefined || startingPrice === "") {
    return null;
  }
  const price = Number(startingPrice);
  const value = Number(riderValue) || 0;
  if (!Number.isFinite(price)) {
    return { code: "invalid_start_price" };
  }
  if (isOwnRider) {
    if (price < 0 || price > value) {
      return { code: "own_price_out_of_range", riderValue: value };
    }
  } else if (price < value) {
    return { code: "below_value_floor", riderValue: value };
  }
  return null;
}

// Min-step = +1 CZ$ over current price når der allerede er bud.
// Hvis ingen har budt endnu (asking-price på egen-rytter-salg), tillad match-bud.
// #9414: dog mindst 1 CZ$, for et bud på 0 afvises. Spejles af frontend/src/lib/marketValues.js.
export function getMinimumAuctionBid(
  currentPrice: NumericInput,
  { hasActiveBid = true }: { hasActiveBid?: boolean } = {}
) {
  const price = Number(currentPrice) || 0;
  return hasActiveBid ? price + 1 : Math.max(1, price);
}

export function getAuctionInitialBidderId({
  riderTeamId,
  managerTeamId,
}: { riderTeamId?: OptionalId; managerTeamId?: OptionalId } = {}) {
  if (!managerTeamId || riderTeamId === managerTeamId) {
    return null;
  }

  return managerTeamId;
}

// Hard blocks: bud afvises hvis disse rammer.
// Squad-cap håndteres separat som warning — gameplay-reglen tillader at gå over max
// MIDT i transfervinduet (squadEnforcement-cron auto-sælger + bøder ved vindue-luk).
//
// reservedBalance = worst-case commitment EXKL. denne auktion (kalderen ekskluderer
// auctionId før den kalder computeWorstCaseCommitment).
// proxyMax (optional) = proxy-loft som indsendes med buddet. Hvis sat, gates
// MAX(amount, proxyMax) mod balancen — så et 50K-bud med proxy 600K kun accepteres
// hvis manageren også har råd til 600K.
export function getAuctionBidIssue({
  amount,
  proxyMax = null,
  currentPrice,
  currentBidderId = null,
  teamBalance,
  reservedBalance = 0,
}: {
  amount?: NumericInput;
  proxyMax?: NumericInput;
  currentPrice?: NumericInput;
  currentBidderId?: OptionalId;
  teamBalance?: NumericInput;
  reservedBalance?: number;
} = {}) {
  const numericAmount = Number(amount);
  const minimumBid = getMinimumAuctionBid(currentPrice, {
    hasActiveBid: Boolean(currentBidderId),
  });

  if (!Number.isFinite(numericAmount) || numericAmount < minimumBid) {
    return { code: "bid_below_minimum", minimumBid };
  }

  const numericProxyMax = Number(proxyMax) || 0;
  const thisAuctionWorstCase = Math.max(numericAmount, numericProxyMax);
  const totalCommitment = reservedBalance + thisAuctionWorstCase;
  if ((Number(teamBalance) || 0) < totalCommitment) {
    return { code: "insufficient_available_balance", totalCommitment };
  }

  return null;
}

// Gate for PATCH /api/auctions/:id/proxy. Worst-case commitment hvis proxy sættes:
// - Hvis manageren leder den auktion: MAX(current_price, new_proxy_max)
// - Hvis ikke leder: new_proxy_max (proxy kan trigger til fulde beløb)
// otherCommitment = worst-case commitment EXKL. denne auktion.
export function getProxyMaxIssue({
  proxyMax,
  currentPrice,
  isLeading = false,
  teamBalance,
  otherCommitment = 0,
}: {
  proxyMax?: NumericInput;
  currentPrice?: NumericInput;
  isLeading?: boolean;
  teamBalance?: NumericInput;
  otherCommitment?: NumericInput;
} = {}) {
  const numericMax = Number(proxyMax);
  if (!Number.isFinite(numericMax) || numericMax <= 0) {
    return { code: "invalid_proxy_max" };
  }

  const thisAuctionContribution = isLeading
    ? Math.max(Number(currentPrice) || 0, numericMax)
    : numericMax;

  const totalCommitment = (Number(otherCommitment) || 0) + thisAuctionContribution;
  if ((Number(teamBalance) || 0) < totalCommitment) {
    return {
      code: "insufficient_available_balance",
      availableBalance: computeAvailableBalance({
        teamBalance,
        commitment: otherCommitment,
      }),
    };
  }

  return null;
}

// PATCH /proxy skal fungere som et reelt autobud når manageren ikke allerede
// fører: byd minimumsprisen og gem max-loftet i samme handling.
export function getProxyOpeningBidAmount({
  proxyMax,
  currentPrice,
  currentBidderId = null,
  isLeading = false,
}: {
  proxyMax?: NumericInput;
  currentPrice?: NumericInput;
  currentBidderId?: OptionalId;
  isLeading?: boolean;
} = {}) {
  if (isLeading) return null;

  const minimumBid = getMinimumAuctionBid(currentPrice, {
    hasActiveBid: Boolean(currentBidderId),
  });
  const numericMax = Number(proxyMax);
  if (!Number.isFinite(numericMax) || numericMax < minimumBid) return null;

  return minimumBid;
}

// Reserved balance per auktion = MAX(current_price, eget proxy_max).
// Stale proxies (max < current_price) regner med current_price — proxy'en kan ikke
// længere overbyde den manuelt-budte pris, så manageren har reelt forpligtet
// current_price på den auktion. Uden proxy: current_price (manageren leder).
export function computeReservedBalance({
  leadingAuctions = [],
  proxiesByAuctionId = {},
}: {
  leadingAuctions?: readonly LeadingAuction[];
  proxiesByAuctionId?: Readonly<
    Record<string, Pick<AuctionProxy, "max_amount"> | null | undefined>
  >;
} = {}) {
  return leadingAuctions.reduce((sum, row) => {
    const currentPrice = Number(row.current_price) || 0;
    const proxyMax = Number(proxiesByAuctionId[row.id]?.max_amount) || 0;
    return sum + Math.max(currentPrice, proxyMax);
  }, 0);
}

// Worst-case total commitment across ALL auctions hvor manageren er involveret.
// - Leading uden proxy: current_price (skal betales hvis ingen overbyder)
// - Leading med proxy: MAX(current_price, proxy_max) (proxy kan eskalere)
// - Ikke-leading med proxy: proxy_max (worst case = proxy trigger fuldt)
// - Ikke-leading uden proxy: 0 (manager er ikke involveret)
//
// Bruges som canonical "hvor mange penge skylder jeg potentielt?"-svar.
// Hard-gates på balance-reducerende actions (bud, proxy-set, lån-repay, transfer)
// bruger denne — så manageren aldrig kan committe sig til mere end de har på
// kontoen, og dermed aldrig kan vinde en auktion uden råd til at betale.
export function computeWorstCaseCommitment({
  leadingAuctions = [],
  allMyProxies = [],
}: {
  leadingAuctions?: readonly (Partial<LeadingAuction> | null | undefined)[];
  allMyProxies?: readonly (AuctionProxy | null | undefined)[];
} = {}) {
  const proxyByAuctionId = new Map<string, number>();
  for (const proxy of allMyProxies) {
    if (proxy?.auction_id != null) {
      proxyByAuctionId.set(proxy.auction_id, Number(proxy.max_amount) || 0);
    }
  }

  const seenAuctionIds = new Set<string>();
  let total = 0;

  for (const auction of leadingAuctions) {
    if (auction?.id == null) continue;
    const currentPrice = Number(auction.current_price) || 0;
    const proxyMax = proxyByAuctionId.get(auction.id) ?? 0;
    total += Math.max(currentPrice, proxyMax);
    seenAuctionIds.add(auction.id);
  }

  for (const proxy of allMyProxies) {
    if (proxy?.auction_id == null) continue;
    if (seenAuctionIds.has(proxy.auction_id)) continue;
    total += Number(proxy.max_amount) || 0;
  }

  return total;
}

// Available balance = balance - worst-case commitment, klampet til 0.
// "Hvor mange penge kan jeg bruge på en ny ting uden at bryde mine eksisterende
// auktions-forpligtelser?"
export function computeAvailableBalance({
  teamBalance,
  commitment,
}: {
  teamBalance?: NumericInput;
  commitment?: NumericInput;
}) {
  const balance = Number(teamBalance) || 0;
  const reserved = Number(commitment) || 0;
  return Math.max(0, balance - reserved);
}

// Gate for actions der reducerer balance med et fast beløb (lån-repay, peer-loan
// buyout, transfer-køb, swap-cash). Returnerer null = OK, eller fejl-objekt med
// availableBalance så endpoint kan vise dansk fejl.
export function getSpendIssue({
  teamBalance,
  commitment,
  attemptedSpend,
}: { teamBalance?: NumericInput; commitment?: NumericInput; attemptedSpend?: NumericInput } = {}) {
  const available = computeAvailableBalance({ teamBalance, commitment });
  const spend = Number(attemptedSpend) || 0;
  if (spend > available) {
    return { code: "insufficient_available_balance", availableBalance: available };
  }
  return null;
}

// #194 race-confirm: returner true hvis frontend's expected_current_price ikke
// matcher det server lige har læst. Undefined/null/non-numeric = ingen check
// (bagudkompat med ældre clients der ikke sender feltet — first-commit-wins som før).
export function isExpectedPriceStale(expectedPrice: NumericInput, currentPrice: NumericInput) {
  if (expectedPrice === undefined || expectedPrice === null) return false;
  const expected = Number(expectedPrice);
  if (!Number.isFinite(expected)) return false;
  return expected !== Number(currentPrice);
}

// #1694 HARD block: efter #16 (transfervinduet afskaffet) håndhæver
// auctionFinalization squad-cap'en HARDT ved tildeling (softCapBuffer:0), fordi
// squadEnforcement-cron'ens vindue-luk — der før auto-solgte over-cap-ryttere —
// aldrig fyrer længere (vinduet er altid åbent). Den gamle "byd frit, ryd op ved
// vindue-luk"-model er derfor død. Bud-gaten SKAL nu matche finalize-gaten:
// reservér én plads pr. auktion manageren fører (worst case: alle vindes),
// symmetrisk med pengereservationen i computeWorstCaseCommitment. Ellers kan en
// manager byde sig til flere vindere end der er plads til og TABE en auktion de
// fører, fordi pladsen forsvinder ved tildeling (#1694b) — eller få en vundet
// rytter afvist trods plads, fordi UI lod dem byde (#1694a).
//
// baseCount = future_count (SAMME tæller som getIncomingSquadViolation i finalize,
// så gaterne aldrig divergerer). alreadyLeadingThisAuction tæller IKKE en ekstra
// plads: at højne sit eget bud på en auktion man allerede fører fylder ikke en ny
// plads, så et forsvars-bud blokeres aldrig (kerne-kravet i #1694b). activeLeadingCount
// = antal andre auktioner manageren fører (EXKL. denne).
//
// Restrisiko (bevidst ikke dækket her, kræver cross-kanal pladsreservation):
// hvis truppen fyldes via en ANDEN kanal (akademi-graduation, lån) EFTER manageren
// allerede fører ≥1 auktion, kan finalize stadig afvise. Sjældent; finalize har
// fortsat sin hard-gate som defense-in-depth.
export function getAuctionBidSquadBlock({
  teamState,
  activeLeadingCount = 0,
  alreadyLeadingThisAuction = false,
}: SquadBidOptions = {}) {
  const maxRiders = teamState?.squad_limits?.max;
  if (!maxRiders) return null;

  const baseCount = Math.max(teamState?.rider_count ?? 0, teamState?.future_count ?? teamState?.total_count ?? 0);
  const reservedWins = alreadyLeadingThisAuction ? activeLeadingCount : activeLeadingCount + 1;
  const projected = baseCount + reservedWins;

  if (projected > maxRiders) {
    return { code: "squad_full_bid", maxRiders, projected };
  }
  return null;
}

// #2701 bud-gate: respekterer at en ung rytter (ungdomsauktion) er egnet til BÅDE
// senior-truppen OG akademiet. Wrapper getAuctionBidSquadBlock (senior 30-cap) og
// tilføjer akademi-cap-grenen. Ren funktion → unit-testbar; api.js mapper resultatet
// til HTTP-svar.
//   - Ikke-youth (senior-auktion): blokér når senior er fuld (uændret 30-cap-adfærd).
//   - Youth-auktion: blokér KUN når BEGGE er fulde. Har mindst én plads, går rytteren
//     dertil ved gevinst (senior-først, akademi-fallback), så buddet tillades.
// Et forsvars-bud på en auktion man allerede fører blokeres aldrig (arves fra
// senior-gaten, som returnerer null når alreadyLeadingThisAuction).
export function getAuctionBidRoomBlock({
  isYouth = false,
  teamState,
  academyCount = 0,
  academySlots,
  activeLeadingCount = 0,
  activeLeadingSeniorCount = activeLeadingCount,
  alreadyLeadingThisAuction = false,
}: SquadBidOptions & {
  isYouth?: boolean;
  academyCount?: number;
  academySlots?: number | null;
  activeLeadingSeniorCount?: number;
} = {}) {
  const reservedWins = activeLeadingCount + 1;
  if (!alreadyLeadingThisAuction && teamState?.club_count != null && teamState.club_count + reservedWins > CLUB_RIDER_CAP) {
    return { code: "squad_full_bid", maxRiders: CLUB_RIDER_CAP, projected: teamState.club_count + reservedWins };
  }
  const seniorBlock = getAuctionBidSquadBlock({
    teamState,
    activeLeadingCount: activeLeadingSeniorCount,
    alreadyLeadingThisAuction,
  });

  if (!isYouth) {
    return seniorBlock;
  }

  // Youth: en fuld senior-trup blokerer kun hvis akademiet OGSÅ er fuldt.
  const academyFull = Number.isFinite(academySlots) && academyCount >= (academySlots as number);
  if (seniorBlock && academyFull) {
    return {
      code: "no_eligible_room_bid",
      maxRiders: seniorBlock.maxRiders,
      maxAcademy: academySlots,
    };
  }
  return null;
}

// Non-blocking advarsler: manager må stadig byde, men UI viser konsekvensen.
export function getAuctionBidWarnings({
  teamState,
  activeLeadingCount = 0,
  alreadyLeadingThisAuction = false,
}: SquadBidOptions = {}) {
  const warnings: SquadBidWarning[] = [];
  const maxRiders = teamState?.squad_limits?.max;
  if (!maxRiders) return warnings;

  const reservedWins = alreadyLeadingThisAuction ? activeLeadingCount : activeLeadingCount + 1;
  const totalAfter = (teamState!.total_count || 0) + reservedWins;
  if (totalAfter > maxRiders) {
    const exceedBy = totalAfter - maxRiders;
    warnings.push({
      code: "squad_capacity_exceeded",
      totalAfter,
      maxRiders,
      exceedBy,
      finePerRider: SQUAD_FINE_AMOUNT,
      penaltyPointsPerRider: SQUAD_PENALTY_POINTS,
    });
  }
  return warnings;
}
