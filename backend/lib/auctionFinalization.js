import {
  closeTransferListingsForRiders,
  ensureNoError,
  expectMaybeSingle,
  expectMutationAffectingRows,
  getIncomingSquadViolation,
  getOutgoingSquadViolation,
  getSquadRiskViolation,
  getTeamMarketState,
  withdrawOpenTransferDealsForRiders,
  MARKET_SQUAD_LIMITS,
} from "./marketUtils.js";
import { fetchAtRiskCount } from "./squadRiskGuard.js";
import { incrementBalanceWithAudit, DUPLICATE_VIOLATION_CODE } from "./balanceRpc.js";
import { clearFutureRaceEntriesSafe } from "./raceEntryCleanup.js";
import { getRidersInActiveStageRace } from "./stageRaceTransferDefer.js";
import { saleEscrowPayment, saleEscrowStatusForDeal, squadRestoreImage } from "./saleEscrowFlow6181.js";
import { isSaleLockedForDeal } from "./saleEscrowView6181.js";
import { computeFrozenSalary, cappedContractTerm } from "./contractSeed.js";
import { notifyIfContractExpiresThisSeason, buildKeyedNotification, notifyAndClearWatchlistForRiders } from "./notificationService.js";
import { ACADEMY } from "./academyFlag.js";
import { resolvePendingGraduationOnSale } from "./academyGraduation.js";
import { applySeniorSquadFilter, seniorSquadPatch, youthSquadPatch, academyPlacementSquad, squadCapRpcArgs, isYouthSquad, CLUB_RIDER_CAP, SQUAD_CAPS } from "./squads.js";
import { recordRiderOwnershipEvent, RIDER_OWNERSHIP_REASON } from "./riderOwnershipAudit.ts";
import { buildRiderValueSnapshot, updateDealWithValueSnapshot } from "./dealValueSnapshot.js";
import { safeReconcileOrphanPausedListings, safeResumePausedTransferListings } from "./auctionTransferListPause.ts";
import { auctionContractPatch, isAuctionsCrossSeasonOn, leadHeldThroughSeasonChange, releaseExpiredAfterAuctions, settleOutsideSeasonChange } from "./auctionSeasonChange8875.ts";
import { captureException } from "./sentry.js";
import { isAuctionNoFall9390On, claimAuctionFinalization9390, settleDeferredCharges9390, settleAllDeferredCharges9390 } from "./auctionNoFall9390.ts";
import {
  FINANCE_ACTOR_TYPE,
  FINANCE_REASON,
  FINANCE_RELATED_ENTITY,
} from "./economyConstants.js";

export const AUCTION_SQUAD_LIMITS = MARKET_SQUAD_LIMITS;

const FINALIZABLE_STATUSES = ["active", "extended"];

// Database rows and the Supabase client are untyped in the backend; the callers inject the callbacks.
/** @typedef {(...args: any[]) => any} Callback */
/** @typedef {Record<number, any>} SquadLimits */

/** @type {Callback} */
const NOOP = async () => {};

// #4734 · Auktions-notifikationer baerer noegle + parametre.
//
// Foer: hvert kaldsted skrev title/message som HARDCODET DANSK prosa, ogsaa til
// managers med users.language = "en". Nu kommer baade koden og EN-fallbacken fra
// samme noegle i frontend/public/locales/*/backendMessages.json, saa frontend kan
// rendre dem i modtagerens sprog (#666-kontrakten) og et 3. sprog daekkes
// automatisk af delta-oversaetteren (#4733).
//
// notifyTeamOwner-signaturen her er positionel (teamId, type, title, message,
// relatedId, metadata) og injiceres af kalderen, saa helperen leverer de tre
// felter i den raekkefoelge frem for at aendre alle kaldsteder til objekt-form.
/**
 * @param {Callback} notifyTeamOwner
 * @param {string} teamId
 * @param {string} type
 * @param {any} keys
 * @param {string} relatedId
 * @param {Record<string, unknown>} [metadata]
 */
function auctionNotify(notifyTeamOwner, teamId, type, keys, relatedId, metadata = {}) {
  const payload = buildKeyedNotification({ ...keys, metadata });
  return notifyTeamOwner(teamId, type, payload.title, payload.message, relatedId, payload.metadata);
}

/** @param {{ rider?: { team_id?: string | null } | null, seller_team_id?: string | null } | null | undefined} auction */
export function sellerOwnsAuctionRider(auction) {
  return Boolean(auction?.rider && auction.rider.team_id === auction.seller_team_id);
}

// #6474: et hold kan aldrig byde på sin EGEN rytter (bid-ruten afviser det,
// "cannot_bid_own_rider"). Ejer højestbydende allerede rytteren ved finalize, er
// han derfor flyttet til vinderen af en tidligere, afbrudt finalize-kørsel. På en
// fri-agent-/AI-auktion står initiativtageren (= vinderen) som seller_team_id, og
// uden denne genkendelse blev han regnet som sælger og fik både "Købt"- og
// "Solgt"-posten — købesummen tilbage for en rytter han kun havde købt. På et
// almindeligt salg blev auktionen i stedet annulleret som "stale owner".
/** @param {{ rider?: { team_id?: string | null } | null, current_bidder_id?: string | null } | null | undefined} auction */
export function riderAlreadyWithAuctionWinner(auction) {
  return Boolean(
    auction?.rider?.team_id &&
    auction.current_bidder_id &&
    auction.rider.team_id === auction.current_bidder_id
  );
}

/** @param {{ user_id?: string | null, is_ai?: boolean | null } | null | undefined} team */
function isHumanManagedTeam(team) {
  return Boolean(team?.user_id) && !team?.is_ai;
}

/** @param {any} auction @param {boolean} sellerOwned */
function getHistorySellerTeamId(auction, sellerOwned) {
  return sellerOwned ? auction.seller_team_id : null;
}

// #3401 post-hammerslag-reveal: når en auktion lukker MED en vinder, fik de
// øvrige budgivere hidtil ALDRIG at vide hvem der endte med at snuppe rytteren
// — kun de løbende "du er overbudt"-notifikationer (anonyme, jf. proxy-
// beskyttelsen) mens auktionen stadig kørte. Denne funktion sender ÉN
// afsluttende "auction_lost"-notifikation pr. tabende hold, MED vinderens navn.
//
// Fair-play-grænse (regelændring ejer-godkendt 5/8, #3401): "dit maks" her er
// hver tabers egen HØJESTE REALISEREDE bud (auction_bids.amount — hvad de
// faktisk lagde), ALDRIG deres proxy-loft (auction_proxy_bids.max_amount).
// Funktionen læser og forespørger auction_proxy_bids-tabellen ALDRIG — hverken
// egne eller andres lofter/aktive strategier kan lække herfra, uanset om
// proxy-rækken stadig eksisterer på finaliseringstidspunktet.
//
// Fire-and-forget, samme princip som kontraktudløb-notifikationen ovenfor: en
// fejlet berigelses-notifikation må ALDRIG kunne rulle en allerede-committet
// finalisering tilbage, så hele funktionen er indpakket i try/catch og
// fejler stille (logget, ikke kastet).
/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {Callback} args.notifyTeamOwner
 * @param {any} args.auction
 * @param {any} args.rider
 * @param {string} args.winnerId
 * @param {number} args.price
 */
async function notifyLosingAuctionBidders({
  supabase,
  notifyTeamOwner,
  auction,
  rider,
  winnerId,
  price,
}) {
  if (!notifyTeamOwner || !auction?.id || !rider) return;
  try {
    const { data: bidRows, error } = await supabase
      .from("auction_bids")
      .select("team_id, amount")
      .eq("auction_id", auction.id);
    if (error || !bidRows?.length) return;

    // Højeste REALISEREDE bud pr. tabende hold (proxy-cascade-bud lander også
    // i auction_bids, jf. proxyBidding.js — så dette dækker BÅDE manuelle og
    // autobud-drevne tabere, uden nogensinde at røre auction_proxy_bids).
    const maxByTeam = new Map();
    for (const row of bidRows) {
      if (!row.team_id || row.team_id === winnerId) continue;
      const prevMax = maxByTeam.get(row.team_id) ?? 0;
      if (row.amount > prevMax) maxByTeam.set(row.team_id, row.amount);
    }
    if (maxByTeam.size === 0) return;

    // best-effort: en fejlet navne-lookup falder tilbage til en generisk label
    // nedenfor i stedet for at vælte den allerede-committede finalisering.
    const { data: winnerTeam, error: winnerTeamError } = await supabase
      .from("teams")
      .select("name")
      .eq("id", winnerId)
      .maybeSingle();
    if (winnerTeamError) {
      console.error(
        `  ⚠️  notifyLosingAuctionBidders: vinder-navn-opslag fejlede for auktion ${auction.id}:`,
        winnerTeamError.message
      );
    }
    const winnerName = winnerTeam?.name || "Another manager";
    const riderName = `${rider.firstname} ${rider.lastname}`;

    for (const [teamId, yourMax] of maxByTeam) {
      const overBid = price - yourMax;
      await notifyTeamOwner(
        teamId,
        "auction_lost",
        "You lost the bidding war",
        `${winnerName} snatched ${riderName} for ${price} CZ$ — ${overBid} CZ$ over your top bid of ${yourMax} CZ$.`,
        auction.id,
        {
          riderId: rider.id,
          titleCode: "notif.auctionLostToRival.title",
          titleParams: {},
          messageCode: "notif.auctionLostToRival.message",
          messageParams: { winnerName, rider: riderName, price, overBid, yourMax },
        }
      ).catch(() => {
        // best-effort: én tabers notif-fejl må ikke stoppe de øvrige i loopet.
      });
    }
  } catch (e) {
    // best-effort: se funktionens doc-comment — en fejlet reveal-notifikation
    // må ALDRIG kunne rulle den allerede-committede finalisering tilbage.
    console.error(
      `  ⚠️  notifyLosingAuctionBidders fejlede for auktion ${auction?.id} (ikke-fatal):`,
      /** @type {any} */ (e).message
    );
  }
}

/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {any} args.auction
 * @param {string} args.status
 * @param {string} args.actualEnd
 * @param {boolean} args.sellerOwned
 * @param {string | null} [args.currentBidderId]
 */
async function closeAuction({
  supabase,
  auction,
  status,
  actualEnd,
  sellerOwned,
  currentBidderId,
}) {
  /** @type {Record<string, unknown>} */
  const payload = {
    status,
    actual_end: actualEnd,
    seller_team_id: getHistorySellerTeamId(auction, sellerOwned),
  };

  if (currentBidderId) {
    payload.current_bidder_id = currentBidderId;
  }

  // #2226: frys rytterens værdi på lukke-tidspunktet. auction.rider er læst af
  // finalizeAuctionById (rider:rider_id(*)) FØR finaliseringen muterer rytteren.
  const snapshot = status === "completed"
    ? buildRiderValueSnapshot(auction.rider, { suffix: "at_close" })
    : {};
  await updateDealWithValueSnapshot(supabase, {
    table: "auctions",
    id: auction.id,
    payload,
    snapshot,
  });
}

// #6320: står rytterens NYESTE academy_graduation-række for (hold, rytter) som
// 'sold'? Det er kendetegnet for en løbende graduate-auktion (createGraduateAuction
// via resolveGraduation → finishGraduation 'sold'). Et frivilligt #3650-salg af
// egen akademirytter har ingen. Kun den nyeste række tæller (én pr. sæson,
// #4484): en ældre 'sold'-række der aldrig blev restemplet må ikke gøre en
// senere frivillig auktion til en graduate-auktion. Kaster ved læsefejl
// (expectMaybeSingle) — kalderen ligger før enhver skrivning.
/** @param {{ supabase: any, auction: any }} args */
async function resolveAuctionSellerContext({ supabase, auction }) {
  // #6474: rytteren er allerede hos vinderen (afbrudt tidligere kørsel). Den
  // nuværende ejer er køberen og må aldrig udbetales som sælger. Den egentlige
  // sælger er den, rytteren kom FRA i kørslens ejerskabs-hændelse (samme
  // idempotency-nøgle som recordRiderOwnershipEvent nedenfor) — fri agent =
  // ingen. sellerOwned=false: sælger-gulvet er irrelevant, rytteren er allerede
  // væk. Læsefejl kaster før enhver pengebevægelse, så cron'en prøver igen.
  if (riderAlreadyWithAuctionWinner(auction)) {
    const priorEvent = await expectMaybeSingle(
      supabase
        .from("rider_ownership_events")
        .select("from_team_id")
        .eq("idempotency_key", `ownership:auction_winner:${auction.id}`)
    );
    // Hændelsen skrives best-effort (kan mangle, hvis kørslen stoppede før den,
    // eller insert fejlede stille). Så er auktionens sælger den oprindelige ejer
    // på et almindeligt salg; på en fri-agent-auktion er sælgeren = vinderen og
    // filtreres fra af ulighedstjekket nedenfor.
    const originalOwnerId = priorEvent?.from_team_id ?? auction.seller_team_id ?? null;
    return {
      sellerOwned: false,
      actualSellerTeamId:
        originalOwnerId && originalOwnerId !== auction.current_bidder_id ? originalOwnerId : null,
      actualSeller: null,
      staleHumanOwner: false,
      riderAlreadyWithWinner: true,
    };
  }

  const sellerOwned = sellerOwnsAuctionRider(auction);
  if (sellerOwned) {
    return {
      sellerOwned,
      actualSellerTeamId: auction.seller_team_id,
      actualSeller: null,
      staleHumanOwner: false,
    };
  }

  const riderOwnerTeamId = auction?.rider?.team_id ?? null;
  if (!riderOwnerTeamId) {
    return {
      sellerOwned: false,
      actualSellerTeamId: null,
      actualSeller: null,
      staleHumanOwner: false,
    };
  }

  const actualSeller = await expectMaybeSingle(
    supabase
      .from("teams")
      .select("id, name, balance, user_id, is_ai")
      .eq("id", riderOwnerTeamId)
  );

  if (!actualSeller) {
    return {
      sellerOwned: false,
      actualSellerTeamId: null,
      actualSeller: null,
      staleHumanOwner: true,
    };
  }

  if (isHumanManagedTeam(actualSeller)) {
    return {
      sellerOwned: false,
      actualSellerTeamId: null,
      actualSeller,
      staleHumanOwner: true,
    };
  }

  return {
    sellerOwned: false,
    actualSellerTeamId: actualSeller.id,
    actualSeller,
    staleHumanOwner: false,
  };
}

/** @param {any} auction @param {boolean} sellerOwned @returns {string | null} */
function getEffectiveAuctionBidderId(auction, sellerOwned) {
  if (auction.current_bidder_id) {
    return auction.current_bidder_id;
  }

  // #3963: rytteren har lige nu INGEN ejer (auction.rider.team_id === null).
  // For en almindelig (ikke-ungdoms) auktion kan det kun ske på én måde:
  // sælgeren ejede rytteren ved oprettelsen (isOwnRider=true → INGEN implicit
  // startbud, jf. getAuctionInitialBidderId i api.js) og fyrede/frigav ham
  // siden via POST /riders/:id/release, som ALDRIG rører selve auktionsrækken
  // — den kører videre uden bud til finalize. En auktion på en rytter
  // sælgeren IKKE ejede (fx en fri agent, se POST /auctions "rider is a free
  // agent") får derimod ALTID et rigtigt current_bidder_id fra oprettelsen
  // (samme getAuctionInitialBidderId sætter manageren som første bud, når
  // riderTeamId !== managerTeamId) og fanges derfor aldrig af denne gren.
  //
  // Fallbacket herunder ("implicit first bid", #932, "Safeguard implicit
  // auction first bids") var tiltænkt EGTE forældreløse legacy-rækker, men
  // ramte i praksis også denne fyrings-sti: sælgeren endte som eneste (og
  // selv-)byder på en rytter han netop havde fyret, blev debiteret for det,
  // og fik ham tilbage på truppen uden om det normale bud-forløb — uden
  // nogensinde selv at have budt. Falder IKKE tilbage til sælgeren når
  // rytteren er ejerløs; behandles i stedet som usolgt (ingen effektiv
  // byder — closeAuction sætter status "completed", ingen penge flytter, og
  // rytteren forbliver fri agent, klar til en ny auktion).
  if (!auction.is_guaranteed_sale && !sellerOwned && auction.seller_team_id && auction.rider?.team_id) {
    return auction.seller_team_id;
  }

  return null;
}

// #2456 "usolgt = væk": en ungdomsauktion der ender UDEN at rytteren bliver
// optaget (ingen bud, eller vinderen kunne ikke optage: akademi fuldt / ingen
// råd) sletter rytteren — han forlader sporten. Fri-agent-listen i akademiet er
// fjernet, så der er ingen tilstand at falde tilbage på; en holdløs ungdomsrytter
// ville være en usynlig spøgelsesrytter (#2257).
//
// Guards (TOCTOU + #1847):
//   1. Kaldes KUN efter at auktionen er lukket (atomisk claim i no-bid-stien /
//      closeAuction i cancel-stierne) — et nyt bud kan ikke lande på en lukket
//      auktion (bid-ruten kræver status active/extended).
//   2. #1847: har rytteren race_results, beholdes han — sletning ville sætte
//      race_results.rider_id = NULL (ON DELETE SET NULL) og skabe nye orphans.
//      En usolgt ungdomsrytter har normalt 0 resultater, men vi verificerer i
//      stedet for at antage.
//   3. Selve DELETE er conditional, scoped til rider-id (ejer-låst guard i
//      #2456): slet KUN hvis rytteren stadig er holdløs (team_id IS NULL,
//      pending_team_id IS NULL) og uden for et akademi. Er han imens optaget ad
//      en parallel sti, rammer den 0 rækker og rytteren bevares.
//
// Bemærk: riders-FK'en fra auctions er ON DELETE CASCADE, så den lukkede
// auktionsrække (og dens bud) følger med rytteren ud.
/** @param {{ supabase: any, rider: any }} args */
async function deleteUnsoldYouthRider({ supabase, rider }) {
  // #2627/ejer-beslutning 18/7: en rytter hvis intake-tilbud UDLØB (inaktiv
  // manager svarede aldrig) slettes IKKE ved usolgt auktion — han forbliver i
  // spillet som fri agent (team_id=null, is_academy=false) og kan hentes igen:
  // synlig via ryttersidens fri-agent-filter og kan sættes på auktion af enhver
  // manager (POST /api/auctions tillader frie agenter). #2456's "usolgt = væk"
  // gælder fortsat for AFVISTE kandidater (et aktivt hold har taget stilling).
  const { data: expiredIntake, error: expErr } = await supabase
    .from("academy_intake")
    .select("id")
    .eq("rider_id", rider.id)
    .eq("status", "expired")
    .limit(1);
  ensureNoError(expErr);
  if ((expiredIntake ?? []).length > 0) {
    return false;
  }

  const { data: resultRows, error: resErr } = await supabase
    .from("race_results")
    .select("id")
    .eq("rider_id", rider.id)
    .limit(1);
  ensureNoError(resErr);
  if ((resultRows ?? []).length > 0) {
    console.warn(
      `  ⚠️  Usolgt ungdomsrytter ${rider.id} har race_results — beholdes (#1847-guard, ingen nye orphans)`
    );
    return false;
  }

  // #4619: trup-leddet er delt (squads.applySeniorSquadFilter). Det er en
  // SIKKERHEDS-gate på en sletning — den må kun ramme en rytter der reelt er
  // gradueret ud i seniortruppen, og et strengere prædikat kan derfor kun gøre
  // sletningen mere forsigtig, aldrig bredere.
  const { data: deleted, error: delErr } = await applySeniorSquadFilter(
    supabase
      .from("riders")
      .delete()
      .eq("id", rider.id)
      .is("team_id", null)
      .is("pending_team_id", null)
  ).select("id");
  ensureNoError(delErr);
  const wasDeleted = (deleted ?? []).length > 0;
  // #2524: rider_watchlist har ingen FK-cascade — uden dette hook forsvinder
  // rytteren tavst fra enhver managers ønskeliste (frontend-orphan-filter,
  // WatchlistPage.jsx #1918). Notificér + ryd KUN når sletningen faktisk landede.
  if (wasDeleted) {
    await notifyAndClearWatchlistForRiders({ supabase, riders: [rider] });
  }
  return wasDeleted;
}

// #2648 (intake-udløb v2, ejer-beslutning 18/7): stammer en vundet ungdomsauktion
// fra et UDLØBET intake-tilbud (auction.expired_intake_team_id sat — kun stemplet
// af academyIntakeExpirySweep for kandidater der bestod ejerskabs-guarden #2646),
// krediteres bud-summen den manager i stedet for at forblive et rent sink.
// Udtrukket (#2754) så BÅDE akademi-placeringen OG senior-fallbacken krediterer
// ens — kompensationen afhænger af HVEM der mistede rytteren, ikke af hvor han
// endte. idempotency_key gør cron-retries sikre (23505 no-op'er, ingen dobbelt-credit).
/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {any} args.auction
 * @param {any} args.rider
 * @param {number} args.price
 * @param {string} args.activeSeasonId
 * @param {Callback} args.notifyTeamOwner
 */
async function creditIntakeExpiryCompensationIfNeeded({
  supabase,
  auction,
  rider,
  price,
  activeSeasonId,
  notifyTeamOwner,
}) {
  if (!auction.expired_intake_team_id) return;
  const compensation = await incrementBalanceWithAudit(
    supabase,
    {
      teamId: auction.expired_intake_team_id,
      delta: price,
      payload: {
        type: "transfer_in",
        amount: price,
        description: `Kompensation: udløbet intake-tilbud for ${rider.firstname} ${rider.lastname} solgt på auktion`,
        metadata: {
          code: "tx.intakeExpiryCompensation",
          params: { riderName: `${rider.firstname} ${rider.lastname}` },
        },
        season_id: activeSeasonId,
        actor_type: FINANCE_ACTOR_TYPE.CRON,
        actor_id: null,
        source_path: "auctionFinalization.finalizeYouthAuctionRecord.intakeExpiryCompensation",
        reason_code: FINANCE_REASON.INTAKE_EXPIRY_AUCTION_COMPENSATION,
        related_entity_type: FINANCE_RELATED_ENTITY.AUCTION,
        related_entity_id: auction.id,
        idempotency_key: `intake_expiry_compensation:${auction.id}`,
      },
    },
    { allowDuplicate: true }
  );

  if (!compensation.skipped) {
    await notifyTeamOwner(
      auction.expired_intake_team_id,
      "academy_intake_expired_compensation",
      "Academy intake offer expired: rider sold",
      `Your academy intake offer for ${rider.firstname} ${rider.lastname} expired, and he was sold at auction. You received ${price} CZ$.`,
      auction.id,
      {
        riderId: rider.id,
        titleCode: "notif.intakeExpiryCompensation.title",
        titleParams: {},
        messageCode: "notif.intakeExpiryCompensation.message",
        messageParams: { rider: `${rider.firstname} ${rider.lastname}`, amount: price },
      }
    );
  }
}

// #2701 (ejer-regel 19/7): SENIOR-FØRST. En ung auktions-vinder placeres på
// senior-truppen når holdet har plads dér (+ råd) — akademiet er KUN fallback når
// senior er fuldt. Returnerer {placed:true} ved succes; ellers {placed:false,
// reason:"insufficient_balance"|"squad_full"}. squad_full → kalderen prøver akademi-
// fallback; insufficient_balance → auktionen kan ikke gennemføres (samme pris begge
// steder) → annulleres. Placerer med senior-semantik (senior-kontrakt + løn + tæller
// mod 30-cap), IKKE akademi-semantik. Kapacitet + balance læses via de SAMME helpers
// som senior-auktions-stien (getTeamMarketState/getIncomingSquadViolation) → samme
// filter som UI'et og RLS-neutralt (jf. [[feedback_match_ui_filter_for_capacity_logic]]).
//
// Retry-sikkerhed: ved success lukkes auktionen 'completed' af kalderen, så en
// cron-retry ser not_finalizable og stopper. Skulle en retry alligevel nå hertil
// (crash mellem debit og closeAuction), no-op'er idempotency_key debiten (23505).
/**
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {{id: string, current_bidder_id?: string|null}} auction
 * @param {string} bidderId
 * @param {string} squad
 */
async function getAuctionPromotionAllowance(supabase, auction, bidderId, squad) {
  if (auction.current_bidder_id !== bidderId) return 0;
  const { data, error } = await supabase.rpc("auction_promotion_allowance_7323", {
    p_auction_id: auction.id, p_team_id: bidderId, p_squad: squad,
  });
  if (error) throw new Error(`Could not check the winning bid capacity: ${error.message}`);
  return Number.isInteger(data) && data > 0 ? data : 0;
}

/**
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {{id: string, current_bidder_id?: string|null}} auction
 * @param {string} bidderId
 * @param {Parameters<typeof getIncomingSquadViolation>[0]} buyer
 */
async function getAuctionIncomingSquadViolation(supabase, auction, bidderId, buyer) {
  if (auction.current_bidder_id === bidderId && Object.hasOwn(auction, "reservation_squad")) {
    // Use projected registrations only to consume a place already reserved.
    // The incoming half of a swap can register before the outgoing half.
    buyer = { ...buyer, rider_count: buyer.future_count ?? buyer.rider_count };
    if ((buyer.club_count ?? 0) >= CLUB_RIDER_CAP) {
      const { data: registeredCount, error } = await supabase.rpc("auction_settlement_club_count_8034", { p_team: bidderId });
      if (error || !Number.isInteger(registeredCount)) {
        throw new Error(`Could not check the winning bid club capacity: ${error?.message ?? "invalid count"}`);
      }
      buyer.club_count = registeredCount;
    }
  }
  const violation = getIncomingSquadViolation(buyer, { softCapBuffer: 0 });
  if (!violation || violation.scope === "club") return violation;
  const allowance = await getAuctionPromotionAllowance(supabase, auction, bidderId, "senior");
  return getIncomingSquadViolation(buyer, { softCapBuffer: allowance }) ? violation : null;
}

// #9158: the "you won" message names the youth squad a market rider lands in.
const WON_MESSAGE_CODES = Object.freeze({
  now: { senior: "notif.auction.wonMessage", junior: "notif.auction.wonMessageJunior", u23: "notif.auction.wonMessageU23" },
  deferred: { senior: "notif.auction.wonMessageDeferred", junior: "notif.auction.wonMessageDeferredJunior", u23: "notif.auction.wonMessageDeferredU23" },
});

// #9158: the youth squad a normal-market winner lands in, or null for a senior
// landing. Only the winning lead's own stored reservation counts (the database
// set it under the club lock when the senior squad was full).
/**
 * @param {any} auction
 * @param {string} bidderId
 * @returns {"u23" | "junior" | null}
 */
export function marketYouthLandingSquad(auction, bidderId) {
  if (auction?.is_youth) return null;
  if (auction?.current_bidder_id !== bidderId) return null;
  return isYouthSquad(auction?.reservation_squad) ? auction.reservation_squad : null;
}

// #9158: club cap as for every acquisition, plus a seat in the reserved youth
// squad. count_team_squad_members excludes this rider and his own lead.
/**
 * @param {any} supabase
 * @param {any} auction
 * @param {string} bidderId
 * @param {any} buyer
 * @param {"u23" | "junior"} squad
 */
async function getMarketYouthLandingViolation(supabase, auction, bidderId, buyer, squad) {
  const violation = await getAuctionIncomingSquadViolation(supabase, auction, bidderId, buyer);
  if (violation?.scope === "club") return violation;
  const { data: used, error } = await supabase.rpc("count_team_squad_members", {
    p_team_id: bidderId, p_squad: squad, p_exclude_rider_id: auction.rider.id,
  });
  if (error || !Number.isInteger(used)) {
    throw new Error(`Could not check the winning bid youth capacity: ${error?.message ?? "invalid count"}`);
  }
  return used + 1 > SQUAD_CAPS[squad] ? { scope: "squad", squad, maxRiders: SQUAD_CAPS[squad] } : null;
}

/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {any} args.auction
 * @param {any} args.rider
 * @param {string} args.bidderId
 * @param {number} args.price
 * @param {string} args.actualEnd
 * @param {number} args.activeSeasonNumber
 * @param {string} args.activeSeasonId
 * @param {Callback} args.notifyTeamOwner
 * @param {Callback} args.logActivity
 * @param {Callback} args.awardXP
 * @param {SquadLimits} [args.squadLimits]
 */
async function tryPlaceYouthWinnerOnSenior({
  supabase,
  auction,
  rider,
  bidderId,
  price,
  actualEnd,
  activeSeasonNumber,
  activeSeasonId,
  notifyTeamOwner,
  logActivity,
  awardXP,
  squadLimits = AUCTION_SQUAD_LIMITS,
}) {
  const winnerContractPatch = auctionContractPatch(rider, activeSeasonNumber);
  // On retry the delivered rider already occupies the place. Continue into
  // the idempotent debit without treating the delivery as another acquisition.
  if (!riderAlreadyWithAuctionWinner(auction) || rider.is_academy) {
    const baseBuyerState = await getTeamMarketState(supabase, bidderId);
    const buyer = {
      ...baseBuyerState,
      squad_limits: squadLimits[baseBuyerState.division || 3] || baseBuyerState.squad_limits,
    };
    if (buyer.balance < price && !(await leadHeldThroughSeasonChange(supabase, auction.id, bidderId))) { // #8875
      return { placed: false, reason: "insufficient_balance" };
    }
    const squadViolation = await getAuctionIncomingSquadViolation(supabase, auction, bidderId, buyer);
    if (squadViolation) {
      return { placed: false, reason: squadViolation.scope === "club" ? "club_full" : "squad_full" };
    }

    try {
      await expectMutationAffectingRows(
        supabase
          .from("riders")
          .update({
            team_id: bidderId,
            pending_team_id: null,
            acquired_at: actualEnd,
            ...seniorSquadPatch(),
            ...winnerContractPatch,
          })
          .eq("id", rider.id),
        /** @type {any} */ ({ context: `youth_senior_placement auction=${auction.id} rider=${rider.id}` })
      );
    } catch (error) {
      if (/** @type {any} */ (error)?.message === "club_roster_full") return { placed: false, reason: "club_full" };
      // The locked database gate also sees places reserved by other auctions.
      if (/** @type {any} */ (error)?.message === "squad_full") return { placed: false, reason: "squad_full" };
      throw error;
    }
  }

  await clearFutureRaceEntriesSafe({ supabase, riderId: rider.id, label: "youth_auction_senior_win" });
  await closeTransferListingsForRiders(supabase, [rider.id], "sold");

  // #3582: bevægelses-log — best-effort, kaster aldrig (se modul-header).
  await recordRiderOwnershipEvent(supabase, {
    riderId: rider.id,
    riderFirstname: rider.firstname,
    riderLastname: rider.lastname,
    fromTeamId: null, // ungdomsauktion: ingen sælger, rytteren var fri
    toTeamId: bidderId,
    reason: RIDER_OWNERSHIP_REASON.AUCTION_WIN,
    relatedEntityType: "auction",
    relatedEntityId: auction.id,
    actorType: FINANCE_ACTOR_TYPE.CRON,
    occurredAt: actualEnd,
    idempotencyKey: `ownership:youth_auction_winner:${auction.id}`,
  });

  // Debit: bud-summen er et sink (ingen sælger), præcis som akademi-placeringen.
  // SAMME idempotency_key som akademi-vinder-debiten (`youth_auction_winner:<id>`):
  // højst én af de to stier debiterer nogensinde for en given auktion (senior-først:
  // akademi-RPC'en køres kun som fallback når denne sti afviste på squad_full, og
  // den bruger samme nøgle), og nøglen gør en cron-retry sikker uanset hvilken sti
  // der kørte.
  await incrementBalanceWithAudit(
    supabase,
    {
      teamId: bidderId,
      delta: -price,
      payload: {
        type: "academy_signing",
        amount: -price,
        description: `Vandt ungdomsrytter ${rider.firstname} ${rider.lastname} på auktion (placeret på senior-truppen)`,
        metadata: {
          code: "tx.youthAuctionWin",
          params: { riderName: `${rider.firstname} ${rider.lastname}` },
        },
        season_id: activeSeasonId,
        actor_type: FINANCE_ACTOR_TYPE.CRON,
        actor_id: null,
        source_path: "auctionFinalization.finalizeYouthAuctionRecord.seniorFallback",
        reason_code: FINANCE_REASON.AUCTION_WINNER_PAYMENT,
        related_entity_type: FINANCE_RELATED_ENTITY.AUCTION,
        related_entity_id: auction.id,
        idempotency_key: `youth_auction_winner:${auction.id}`,
      },
    },
    { allowDuplicate: true }
  );

  await notifyIfContractExpiresThisSeason({
    supabase, teamId: bidderId, seasonNumber: activeSeasonNumber, now: new Date(actualEnd),
    rider: { ...rider, ...winnerContractPatch, squad: "senior", is_academy: false },
    notify: ({ teamId, type, title, message, relatedId, metadata }) =>
      notifyTeamOwner(teamId, type, title, message, relatedId, metadata),
  });
  await awardXP(bidderId, "auction_won");
  await auctionNotify(
    notifyTeamOwner,
    bidderId,
    "auction_won",
    {
      titleCode: "notif.auction.wonYouthTitle",
      messageCode: "notif.auction.wonYouthSeniorMessage",
      messageParams: { rider: `${rider.firstname} ${rider.lastname}`, price },
    },
    auction.id,
    { riderId: rider.id }
  );
  await logActivity("auction_won", {
    team_id: bidderId,
    rider_id: rider.id,
    rider_name: `${rider.firstname} ${rider.lastname}`,
    amount: price,
  });

  // #3401: øvrige budgivere på denne ungdomsauktion får post-hammerslag-reveal
  // med vinderens navn (se funktionens doc-comment for fair-play-grænsen).
  await notifyLosingAuctionBidders({ supabase, notifyTeamOwner, auction, rider, winnerId: bidderId, price });

  return { placed: true };
}

// #1308 Fase B / #2701: finalisér en ungdomsauktion. Ingen sælger
// (seller_team_id=NULL), rytteren er fri (team_id=NULL).
// SENIOR-FØRST placering (ejer-regel 19/7): har vinderen plads på senior-truppen
// (+ råd), placeres rytteren dér med senior-kontrakt (tæller mod 30-cap). Er senior
// fuldt, falder vi tilbage til AKADEMIET (is_academy=true, loft pr. ungdomstrup #5432, ungdoms-
// kontrakt, betalt som academy_signing-sink). Er BEGGE fulde → auktionen annulleres
// og rytteren slettes (#2456 "usolgt = væk"). Ingen råd → annulleres uanset (samme
// pris begge steder). Ingen bud → rytteren slettes.
// #2648 (intake-udløb v2): er auction.expired_intake_team_id sat (kun for
// intake-udløbs-auktioner, jf. academyIntakeExpirySweep), krediteres bud-
// summen den manager i stedet for at forblive et rent sink — kompensation
// for det udløbne intake-tilbud (ejer-beslutning 18/7). Gælder BEGGE placeringer.
/**
 * @param {{
 *   supabase: import("@supabase/supabase-js").SupabaseClient,
 *   auction: { id: string },
 *   actualEnd: string,
 *   bidderId: string,
 *   rider: { id: string, firstname?: string | null, lastname?: string | null },
 *   notifyTeamOwner: Parameters<typeof auctionNotify>[0],
 *   slots: number,
 *   code: string
 * }} args
 */
async function cancelYouthAuctionNoRoom({ supabase, auction, actualEnd, bidderId, rider, notifyTeamOwner, slots, code }) {
  await closeAuction({ supabase, auction, status: "cancelled", actualEnd, sellerOwned: false, currentBidderId: undefined });
  await auctionNotify(
    notifyTeamOwner,
    bidderId,
    "auction_lost",
    {
      titleCode: "notif.auction.cancelledNoRoomTitle",
      messageCode: "notif.auction.cancelledNoRoomMessage",
      messageParams: { rider: [rider.firstname, rider.lastname].filter(Boolean).join(" "), slots },
    },
    auction.id,
    { riderId: rider.id },
  );
  const riderDeleted = await deleteUnsoldYouthRider({ supabase, rider });
  return { ok: true, code, auction_id: auction.id, rider_deleted: riderDeleted };
}

/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {any} args.auction
 * @param {Callback} args.notifyTeamOwner
 * @param {Callback} [args.logActivity]
 * @param {Callback} [args.awardXP]
 * @param {string} args.actualEnd
 * @param {string} args.activeSeasonId
 * @param {number} args.activeSeasonNumber
 */
async function finalizeYouthAuctionRecord({
  supabase,
  auction,
  notifyTeamOwner,
  logActivity = NOOP,
  awardXP = NOOP,
  actualEnd,
  activeSeasonId,
  activeSeasonNumber,
}) {
  const rider = auction.rider;
  const bidderId = auction.current_bidder_id || null;

  // Ingen bud → rytteren slettes (#2456 "usolgt = væk").
  //
  // TOCTOU-guard: claim auktionen ATOMISK med en conditional UPDATE der kun
  // rammer hvis status stadig er finalizable OG der stadig ikke er nogen byder.
  // Et bud der racer med finaliseringen (dets insert passerede
  // reject_late_auction_bid-triggeren lige før udløb, men current_bidder_id-
  // skrivningen lander efter vores read) gør claimen til 0 rækker → rytteren
  // røres IKKE, og næste finalize-pass gennemfører auktionen med vinderen.
  // Buddet vinder altid over sletningen.
  if (!bidderId) {
    const { data: claimed, error: claimErr } = await supabase
      .from("auctions")
      .update({ status: "completed", actual_end: actualEnd, seller_team_id: null })
      .eq("id", auction.id)
      .in("status", FINALIZABLE_STATUSES)
      .is("current_bidder_id", null)
      .select("id");
    ensureNoError(claimErr);
    if ((claimed ?? []).length === 0) {
      return { ok: true, code: "youth_bid_raced", auction_id: auction.id };
    }
    const riderDeleted = await deleteUnsoldYouthRider({ supabase, rider });
    return { ok: true, code: "youth_no_bids", auction_id: auction.id, rider_deleted: riderDeleted };
  }

  const price = auction.current_price;

  // #2701 SENIOR-FØRST: forsøg senior-placering før akademiet. Har vinderen plads
  // på senior (+ råd), lander rytteren dér med senior-kontrakt.
  const tryPlaceOnSenior = () => tryPlaceYouthWinnerOnSenior({
    supabase,
    auction,
    rider,
    bidderId,
    price,
    actualEnd,
    activeSeasonNumber,
    activeSeasonId,
    notifyTeamOwner,
    logActivity,
    awardXP,
  });
  const reservedYouthSeat = auction.reservation_squad && auction.reservation_squad !== "senior";
  const senior = reservedYouthSeat ? { placed: false, reason: "squad_full" } : await tryPlaceOnSenior();
  const completeOnSenior = async () => {
    await creditIntakeExpiryCompensationIfNeeded({
      supabase,
      auction,
      rider,
      price,
      activeSeasonId,
      notifyTeamOwner,
    });
    await closeAuction({
      supabase,
      auction,
      status: "completed",
      actualEnd,
      sellerOwned: false,
      currentBidderId: auction.current_bidder_id ? null : bidderId,
    });
    return { ok: true, code: "youth_completed_senior", auction_id: auction.id, academy: false, senior: true };
  };
  if (senior.placed) return completeOnSenior();

  // Ingen råd → hverken senior eller akademi kan gennemføres (samme pris begge
  // steder) → annullér + slet (#2456; en holdløs ungdomsrytter = spøgelsesrytter).
  if (senior.reason === "insufficient_balance") {
    await closeAuction({ supabase, auction, status: "cancelled", actualEnd, sellerOwned: false });
    await auctionNotify(
      notifyTeamOwner,
      bidderId,
      "auction_lost",
      {
        titleCode: "notif.auction.cancelledTitle",
        messageCode: "notif.auction.cancelledUnaffordable",
        messageParams: { rider: `${rider.firstname} ${rider.lastname}` },
      },
      auction.id,
      { riderId: rider.id }
    );
    const riderDeleted = await deleteUnsoldYouthRider({ supabase, rider });
    return { ok: true, code: "cancelled_insufficient_balance", auction_id: auction.id, rider_deleted: riderDeleted };
  }

  if (senior.reason === "club_full") {
    return cancelYouthAuctionNoRoom({ supabase, auction, actualEnd, bidderId, rider, notifyTeamOwner, slots: CLUB_RIDER_CAP, code: "club_roster_full" });
  }

  // senior.reason === "squad_full" → senior fuldt. AKADEMI-fallback: placér i
  // akademiet med ungdomskontrakt (samme løn-/kontrakt-model som signAcademyCandidate;
  // akademiryttere bypasser senior-cap + transfervindue).
  // #3989: løn = current_production_value × den globale sats. Vinderens division
  // er irrelevant — samme rytter koster det samme uanset hvilket hold han lander
  // på. Det tidligere teams-opslag efter `division` er dermed fjernet.
  const salary = computeFrozenSalary({
    current_production_value: rider.current_production_value,
  });
  // #7138: ungdomsauktionens aftale følger det fælles loft (indeværende + 1).
  const youthTerm = cappedContractTerm(activeSeasonNumber, ACADEMY.CONTRACT_LENGTH);
  const contractEndSeason = youthTerm.contract_end_season;
  // #5432: rytteren lander i den ungdomstrup hans sæsonalder hører til, og det er
  // DEN trups loft (squads.js SQUAD_CAPS) der tælles mod — ikke et fladt akademital.
  const academySquad = isYouthSquad(auction.claimed_reservation_squad_9390)
    ? auction.claimed_reservation_squad_9390
    : academyPlacementSquad(rider.birthdate, activeSeasonNumber);
  const squadArgs = squadCapRpcArgs(academySquad);
  squadArgs.p_squad_cap += await getAuctionPromotionAllowance(supabase, auction, bidderId, academySquad);

  // #1558: cap-check (loft pr. mål-trup, #5432) + balance-check + rider-update
  // (squad + is_academy i én skrivning) + debit sker
  // ATOMISK i én RPC under pg_advisory_xact_lock(team_id) — samme lock-nøgle
  // som increment_balance_with_audit, så de serialiserer på samme team. Det
  // lukker BÅDE finalize-vs-finalize OG finalize-vs-signAcademyCandidate-racen,
  // som tidligere kunne give to debiteringer (forskellige idempotency-keys). RPC'en
  // er den autoritative akademi-gate; idempotency_key gør cron-retries sikre.
  const { data: acq, error: acqErr } = await supabase.rpc("finalize_academy_acquisition", {
    p_team_id: bidderId,
    p_rider_id: rider.id,
    p_price: price,
    p_salary: salary,
    p_contract_length: youthTerm.contract_length,
    p_contract_end_season: contractEndSeason,
    p_acquired_at: actualEnd,
    p_finance_payload: {
      type: "academy_signing",
      amount: -price,
      description: `Vandt ungdomsrytter ${rider.firstname} ${rider.lastname} på auktion`,
      metadata: {
        code: "tx.youthAuctionWin",
        params: { riderName: `${rider.firstname} ${rider.lastname}` },
      },
      season_id: activeSeasonId,
      actor_type: FINANCE_ACTOR_TYPE.CRON,
      actor_id: null,
      source_path: "auctionFinalization.finalizeYouthAuctionRecord.winner",
      reason_code: FINANCE_REASON.AUCTION_WINNER_PAYMENT,
      related_entity_type: FINANCE_RELATED_ENTITY.AUCTION,
      related_entity_id: auction.id,
      // Cron-retry-sikring: en gen-finalize af samme auktion må ikke double-pay.
      idempotency_key: `youth_auction_winner:${auction.id}`,
    },
    ...squadArgs,
  });

  // 23505 (idempotency_key-dublet) = cron-retry af en allerede-betalt auktion.
  // Behandl som "allerede gennemført" — luk auktionen completed uden notifikation.
  if (acqErr) {
    if (acqErr.code === DUPLICATE_VIOLATION_CODE) {
      await closeAuction({ supabase, auction, status: "completed", actualEnd, sellerOwned: false });
      return { ok: true, code: "youth_completed", auction_id: auction.id, academy: true, duplicate: true };
    }
    if (acqErr.message === "club_roster_full") {
      return cancelYouthAuctionNoRoom({ supabase, auction, actualEnd, bidderId, rider, notifyTeamOwner, slots: CLUB_RIDER_CAP, code: "club_roster_full" });
    }
    throw acqErr;
  }

  // Akademi fuldt (cap nået inde i låsen). Senior blev allerede forsøgt FØRST
  // (senior-først, #2701) og afviste på squad_full → BEGGE trupper er fulde →
  // annullér + slet (#2456; en holdløs ungdomsrytter ville være en spøgelsesrytter).
  // Bemærk: bud-gaten (#2701, api.js) blokerer normalt bud når begge er fulde, så
  // dette er nu primært en race-backstop (plads fyldt efter buddet blev afgivet).
  if (acq?.code === "academy_full") {
    // #8875/#8721: blev han ét år ældre ved skiftet, er hans nye ungdomstrup måske fuld. Har vinderen
    // en seniorplads, lander han dér, før handlen annulleres.
    if (reservedYouthSeat && (await isAuctionsCrossSeasonOn(supabase)) && (await tryPlaceOnSenior()).placed) {
      return completeOnSenior();
    }
    return cancelYouthAuctionNoRoom({ supabase, auction, actualEnd, bidderId, rider, notifyTeamOwner, slots: squadArgs.p_squad_cap, code: "academy_full" });
  }

  // Utilstrækkelig balance (verificeret inde i låsen) → annullér; rytteren blev
  // ikke optaget → han slettes (#2456, samme begrundelse som academy_full).
  if (acq?.code === "insufficient_balance") {
    await closeAuction({ supabase, auction, status: "cancelled", actualEnd, sellerOwned: false });
    await auctionNotify(
      notifyTeamOwner,
      bidderId,
      "auction_lost",
      {
        titleCode: "notif.auction.cancelledTitle",
        messageCode: "notif.auction.cancelledUnaffordable",
        messageParams: { rider: `${rider.firstname} ${rider.lastname}` },
      },
      auction.id,
      { riderId: rider.id }
    );
    const riderDeleted = await deleteUnsoldYouthRider({ supabase, rider });
    return { ok: true, code: "cancelled_insufficient_balance", auction_id: auction.id, rider_deleted: riderDeleted };
  }

  // Rytteren var allerede optaget (vundet af en parallel sti) → annullér uden
  // debit (lukker det omvendte tab: køber debiteret uden at få rytteren).
  if (acq?.code === "already_assigned") {
    await closeAuction({ supabase, auction, status: "cancelled", actualEnd, sellerOwned: false });
    await auctionNotify(
      notifyTeamOwner,
      bidderId,
      "auction_lost",
      {
        titleCode: "notif.auction.cancelledTitle",
        messageCode: "notif.auction.cancelledAlreadyTaken",
        messageParams: { rider: `${rider.firstname} ${rider.lastname}` },
      },
      auction.id,
      { riderId: rider.id }
    );
    return { ok: true, code: "cancelled_already_assigned", auction_id: auction.id };
  }

  if (!acq?.ok) {
    throw new Error(`finalize_academy_acquisition uventet svar: ${JSON.stringify(acq)}`);
  }

  // Defensivt: luk evt. åbne transfer_listings (en fri ungdom bør ikke have nogen).
  await closeTransferListingsForRiders(supabase, [rider.id], "sold");

  // #3582: bevægelses-log — best-effort, kaster aldrig (se modul-header).
  await recordRiderOwnershipEvent(supabase, {
    riderId: rider.id,
    riderFirstname: rider.firstname,
    riderLastname: rider.lastname,
    fromTeamId: null, // ungdomsauktion: ingen sælger, rytteren var fri
    toTeamId: bidderId,
    reason: RIDER_OWNERSHIP_REASON.AUCTION_WIN,
    relatedEntityType: "auction",
    relatedEntityId: auction.id,
    actorType: FINANCE_ACTOR_TYPE.CRON,
    occurredAt: actualEnd,
    idempotencyKey: `ownership:youth_auction_winner:${auction.id}`,
  });

  await notifyIfContractExpiresThisSeason({
    supabase, teamId: bidderId, seasonNumber: activeSeasonNumber, now: new Date(actualEnd),
    rider: { ...rider, contract_end_season: contractEndSeason, squad: squadArgs.p_squad, is_academy: true },
    notify: ({ teamId, type, title, message, relatedId, metadata }) =>
      notifyTeamOwner(teamId, type, title, message, relatedId, metadata),
  });
  await awardXP(bidderId, "auction_won");
  await auctionNotify(
    notifyTeamOwner,
    bidderId,
    "auction_won",
    {
      titleCode: "notif.auction.wonYouthTitle",
      messageCode: "notif.auction.wonYouthAcademyMessage",
      messageParams: { rider: `${rider.firstname} ${rider.lastname}`, price },
    },
    auction.id,
    { riderId: rider.id }
  );
  await logActivity("auction_won", {
    team_id: bidderId,
    rider_id: rider.id,
    rider_name: `${rider.firstname} ${rider.lastname}`,
    amount: price,
  });

  // #3401: øvrige budgivere på denne ungdomsauktion (akademi-fallback) får
  // post-hammerslag-reveal med vinderens navn (se funktionens doc-comment).
  await notifyLosingAuctionBidders({ supabase, notifyTeamOwner, auction, rider, winnerId: bidderId, price });

  // #2648 (intake-udløb v2, ejer-beslutning 18/7): denne auktion stammer fra et
  // udløbet intake-tilbud NETOP HVIS auction.expired_intake_team_id er sat —
  // en kolonne stemplet KUN af academyIntakeExpirySweep, og KUN for kandidater
  // der bestod ejerskabs-guarden (#2646) på udløbs-tidspunktet. Almindelige
  // ungdomsauktioner (manager-initieret afvisning via rejectAcademyCandidate)
  // har feltet NULL og udløser derfor ALDRIG kreditering — genbruger #2646-
  // guarden ved konstruktion i stedet for at gen-udlede "hvem mistede
  // rytteren" fra et status-felt ved finalisering (præcis den fejlklasse
  // hændelsen 18/7 handlede om).
  //
  // Placeret FØR closeAuction (samme rækkefølge-princip som resten af filen —
  // se finalizeAuctionRecord's senior-gren, hvor betaling/kreditering altid
  // sker inden auktionen lukkes): crasher processen mellem betaling og
  // credit, forbliver auktionen "active/extended", og en cron-retry når
  // hertil igen — idempotency_key gør re-forsøget sikkert (23505 no-op'er i
  // stedet for at dobbelt-betale). Lukkede vi auktionen FØRST, ville en
  // retry stoppe ved "already_completed" og kompensationen aldrig blive
  // forsøgt igen.
  await creditIntakeExpiryCompensationIfNeeded({
    supabase,
    auction,
    rider,
    price,
    activeSeasonId,
    notifyTeamOwner,
  });

  await closeAuction({
    supabase,
    auction,
    status: "completed",
    actualEnd,
    sellerOwned: false,
    currentBidderId: auction.current_bidder_id ? null : bidderId,
  });

  return { ok: true, code: "youth_completed", auction_id: auction.id, academy: true };
}

/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {any} args.auction
 * @param {Callback} args.notifyTeamOwner
 * @param {Callback} [args.discordNotify]
 * @param {Callback} [args.logActivity]
 * @param {Callback} [args.awardXP]
 * @param {SquadLimits} [args.squadLimits]
 * @param {Date} [args.now]
 */
async function finalizeAuctionRecord({
  supabase,
  auction,
  notifyTeamOwner,
  discordNotify = NOOP,
  logActivity = NOOP,
  awardXP = NOOP,
  squadLimits = AUCTION_SQUAD_LIMITS,
  now = new Date(),
}) {
  if (!FINALIZABLE_STATUSES.includes(auction.status)) {
    return {
      ok: false,
      code: auction.status === "completed" ? "already_completed" : "not_finalizable",
      auction,
    };
  }

  const actualEnd = now.toISOString();

  // #2918: en rytter kan pensioneres (riders.is_retired=true) MENS hans auktion
  // stadig løber — season-transitionens rider_progression-fase sætter feltet
  // uden at røre auctions (retirementRelease.js frigiver kun trup-pladsen,
  // team_id → null; auctions rører den ALDRIG), og der er ingen fysisk
  // balance-reservation ved bud (jf. auctionCancellation.js: "din balance er
  // igen disponibel" ved cancel — bud reserverer aldrig faktisk saldo), så en
  // betaling kan KUN ske her ved finalize. Guarden ligger FØR is_youth-grenen
  // og FØR sælger-kontekst/pris-flyt, så den dækker BEGGE auktionstyper, og
  // ingen cent når at flytte for en rytter der aldrig kan starte et løb igen.
  // auction.rider er allerede select("*")'et af finalizeAuctionById
  // (rider:rider_id(*)), så is_retired kræver ingen ekstra query.
  //
  // Cancel-semantik spejler cancelAuctionByAdmin: status → "cancelled", ingen
  // debit/kredit (der var aldrig en at fortryde), begge parter får en
  // "auction_cancelled"-notifikation (samme type admin-cancel bruger). Modsat
  // resten af filens rå danske notifikationstekster holder vi os her til
  // EN-first fallback-tekst + i18n-metadata-koder (ingen rå dansk i backend,
  // #1068) — nye kald, ny præcedens fremadrettet.
  //
  // is_retired er permanent (sættes aldrig tilbage til false), så guarden
  // dækker risikoen uanset HVORNÅR cron-sweepet (hvert 60. sekund, cron.js)
  // når frem til denne auktion — deraf er en enkelt guard her tilstrækkelig;
  // se PR-beskrivelsen for hvorfor retirementRelease.js IKKE også skal
  // annullere aktive auktioner.
  if (auction.rider?.is_retired) {
    await closeAuction({
      supabase,
      auction,
      status: "cancelled",
      actualEnd,
      sellerOwned: sellerOwnsAuctionRider(auction),
    });

    const riderName = `${auction.rider.firstname} ${auction.rider.lastname}`;

    if (auction.current_bidder_id) {
      await notifyTeamOwner(
        auction.current_bidder_id,
        "auction_cancelled",
        "Auction cancelled: rider retired",
        `${riderName} retired before the auction could complete. You have not been charged.`,
        auction.id,
        {
          riderId: auction.rider.id,
          titleCode: "notif.auctionCancelledRetired.title",
          titleParams: {},
          messageCode: "notif.auctionCancelledRetired.messageBidder",
          messageParams: { rider: riderName },
        }
      );
    }

    if (auction.seller_team_id) {
      await notifyTeamOwner(
        auction.seller_team_id,
        "auction_cancelled",
        "Auction cancelled: rider retired",
        `${riderName} retired before the auction on him could complete. The auction was cancelled.`,
        auction.id,
        {
          riderId: auction.rider.id,
          titleCode: "notif.auctionCancelledRetired.title",
          titleParams: {},
          messageCode: "notif.auctionCancelledRetired.messageSeller",
          messageParams: { rider: riderName },
        }
      );
    }

    return {
      ok: true,
      code: "cancelled_retired",
      auction_id: auction.id,
    };
  }

  // 07d Fase B / #240: Slå aktiv sæson op én gang så audit-payloads kan stamp'e
  // season_id eksplicit. DB-trigger fill_finance_tx_season() er en safety-net,
  // men callsites skal være selv-dokumenterende. activeSeasonId kan være null
  // i edge-cases (ingen aktiv sæson registreret) — lad triggeren tage over.
  const { data: activeSeason, error: activeSeasonError } = await supabase
    .from("seasons")
    .select("id, number")
    .eq("status", "active")
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (activeSeasonError) throw activeSeasonError;
  const activeSeasonId = activeSeason?.id ?? null;
  // #5847: auctions still finalize between season end and next season start.
  // Finance has no active season_id in that gap, but a newly acquired rider
  // must receive a contract for the upcoming season, never season 1.
  let activeSeasonNumber = Number(activeSeason?.number);
  if (!Number.isInteger(activeSeasonNumber) || activeSeasonNumber < 1) {
    const { data: upcomingSeason, error: upcomingError } = await supabase
      .from("seasons")
      .select("number")
      .eq("status", "upcoming")
      .order("number", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (upcomingError) throw upcomingError;
    if (upcomingSeason?.number != null) {
      activeSeasonNumber = Number(upcomingSeason.number);
    } else {
      const { data: completedSeason, error: completedError } = await supabase
        .from("seasons")
        .select("number")
        .eq("status", "completed")
        .order("number", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (completedError) throw completedError;
      activeSeasonNumber = Number(completedSeason?.number) + 1;
    }
  }
  if (!Number.isInteger(activeSeasonNumber) || activeSeasonNumber < 1) {
    throw new Error("Auction finalization could not resolve an acquisition season");
  }

  // #1308 Fase B: ungdomsauktioner (is_youth) har ingen sælger og placerer
  // vinderen i akademiet (loft pr. ungdomstrup) frem for senior-truppen. Håndteres i en
  // dedikeret gren, så seller-resolution / squad-cap / transfervindue-pending
  // (ren senior-semantik) ikke forvansker youth-flowet.
  if (auction.is_youth) {
    return finalizeYouthAuctionRecord({
      supabase,
      auction,
      notifyTeamOwner,
      logActivity,
      awardXP,
      actualEnd,
      activeSeasonId,
      activeSeasonNumber,
    });
  }

  const {
    sellerOwned,
    actualSellerTeamId,
    actualSeller: _actualSeller,
    staleHumanOwner,
    riderAlreadyWithWinner = false,
  } = await resolveAuctionSellerContext({
    supabase,
    auction,
  });

  if (staleHumanOwner) {
    await closeAuction({
      supabase,
      auction,
      status: "cancelled",
      actualEnd,
      sellerOwned,
    });

    if (auction.current_bidder_id) {
      await auctionNotify(
        notifyTeamOwner,
        auction.current_bidder_id,
        "auction_lost",
        {
          titleCode: "notif.auction.cancelledTitle",
          messageCode: "notif.auction.cancelledOwnerChanged",
          messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}` },
        },
        auction.id,
        { riderId: auction.rider.id }
      );
    }

    if (auction.seller_team_id) {
      await auctionNotify(
        notifyTeamOwner,
        auction.seller_team_id,
        "auction_lost",
        {
          titleCode: "notif.auction.cancelledTitle",
          messageCode: "notif.auction.cancelledNotOnTeam",
          messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}` },
        },
        auction.id,
        { riderId: auction.rider.id }
      );
    }

    return {
      ok: true,
      code: "cancelled_stale_owner",
      auction_id: auction.id,
    };
  }

  const effectiveBidderId = getEffectiveAuctionBidderId(auction, sellerOwned);

  if (effectiveBidderId) {
    const price = auction.current_price;
    const baseBuyerState = await getTeamMarketState(supabase, effectiveBidderId);
    const buyer = {
      ...baseBuyerState,
      squad_limits:
        squadLimits[baseBuyerState.division || 3] || baseBuyerState.squad_limits,
    };

    // #6474: ved en gentaget kørsel er rytteren allerede leveret til køberen.
    // Den første kørsel nåede kun dertil, fordi saldo- og trup-tjekket var
    // bestået; et nyt afslag her ville lukke auktionen UDEN betaling, mens
    // køberen beholder rytteren. Retry'en gennemfører derfor betalingen.
    // #8875: førte holdet auktionen, da skiftet startede, står handlen, også når lønnen tog pengene.
    if (!buyer || (!riderAlreadyWithWinner && buyer.balance < price
      && !(await leadHeldThroughSeasonChange(supabase, auction.id, effectiveBidderId)))) {
      await closeAuction({
        supabase,
        auction,
        status: "cancelled",
        actualEnd,
        sellerOwned,
      });

      await auctionNotify(
        notifyTeamOwner,
        effectiveBidderId,
        "auction_lost",
        {
          titleCode: "notif.auction.cancelledTitle",
          messageCode: "notif.auction.cancelledBuyerBalance",
          messageParams: {
            rider: `${auction.rider.firstname} ${auction.rider.lastname}`,
            balance: buyer?.balance || 0,
          },
        },
        auction.id,
        { riderId: auction.rider.id }
      );

      if (auction.seller_team_id) {
        await auctionNotify(
          notifyTeamOwner,
          auction.seller_team_id,
          "auction_lost",
          {
            titleCode: "notif.auction.cancelledTitle",
            messageCode: "notif.auction.cancelledBuyerBalanceSeller",
            messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}` },
          },
          auction.id,
          { riderId: auction.rider.id }
        );
      }

      return {
        ok: true,
        code: "cancelled_insufficient_balance",
        auction_id: auction.id,
      };
    }

    // #1995: er rytteren i et AKTIVT fleretape-løb, parkeres holdskiftet på
    // pending_team_id (han kører løbet færdigt for sælgeren) og flushes når
    // løbet finaliseres. Betaling + auktions-lukning sker straks (Model B).
    const deferTeamChange =
      (await getRidersInActiveStageRace(supabase, [auction.rider.id])).length > 0;
    // #9158: a normal-market lead that reserved a youth seat (the senior squad
    // was full when the bid was placed) lands in that youth squad.
    const marketYouthSquad = marketYouthLandingSquad(auction, effectiveBidderId);
    // #6474: rytteren tæller allerede med i køberens trup ved en retry (se saldo-tjekket).
    const squadViolation = riderAlreadyWithWinner ? null
      : marketYouthSquad
        ? await getMarketYouthLandingViolation(supabase, auction, effectiveBidderId, buyer, marketYouthSquad)
        : await getAuctionIncomingSquadViolation(supabase, auction, effectiveBidderId, buyer);
    if (squadViolation) {
      // #9390: handlen faldt — ingen betaling, rytteren bliver. Lukkes som
      // "cancelled" (samme som saldo-afslaget ovenfor), så historik, statistik
      // og bedrifter, der læser status="completed" + current_bidder_id som et
      // køb, ikke viser et køb, der aldrig skete.
      await closeAuction({
        supabase,
        auction,
        status: "cancelled",
        actualEnd,
        sellerOwned,
      });

      await auctionNotify(
        notifyTeamOwner,
        effectiveBidderId,
        "auction_lost",
        {
          titleCode: "notif.auction.cancelledSquadFullTitle",
          messageCode: "notif.auction.cancelledSquadFullMessage",
          messageParams: {
            rider: `${auction.rider.firstname} ${auction.rider.lastname}`,
            division: buyer.division || 3,
            maxRiders: squadViolation.maxRiders,
          },
        },
        auction.id,
        { riderId: auction.rider.id }
      );

      if (auction.seller_team_id) {
        await auctionNotify(
          notifyTeamOwner,
          auction.seller_team_id,
          "auction_lost",
          {
            titleCode: "notif.auction.cancelledTitle",
            messageCode: "notif.auction.cancelledWinnerSquadFull",
            messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}` },
          },
          auction.id,
          { riderId: auction.rider.id }
        );
      }

      return {
        ok: true,
        code: "squad_full",
        auction_id: auction.id,
      };
    }

    // #2836: sælger-gulvet (MIN_RIDERS_FOR_RACE=8) tjekkes hidtil KUN ved
    // auktions-OPRETTELSE (#2748/#2834, api.js "isOwnRider"-grenen). Mellem
    // oprettelse og finalisering kan der gå dage — sælgeren kan i mellemtiden
    // miste ryttere ad andre veje (kontraktudløb/pension ved sæsonskifte,
    // andre salg/handler), så holdet kan ende under minimummet ved selve
    // overdragelsen uden nogen kontrol. Genbruger PRÆCIS samme diskriminator
    // som oprettelses-gaten og transferExecution's sælger-tjek
    // (getOutgoingSquadViolation + getSquadRiskViolation), så invarianten er
    // én kilde, ikke to divergerende implementationer.
    //
    // Kun relevant når sælgeren FAKTISK ejer rytteren (sellerOwned) — en
    // AI/fri-agent-sælger eller banken har intet løbs-hold at beskytte.
    // Kører FØR ejerskabsskiftet og FØR nogen penge flytter (samme placering
    // som buyer-squad_full ovenfor), så et brud aldrig kan kræve refundering
    // — pengene har simpelthen ikke bevæget sig endnu.
    if (sellerOwned) {
      /** @type {any} */
      const sellerState = await getTeamMarketState(supabase, actualSellerTeamId);
      sellerState.at_risk_count = await fetchAtRiskCount(supabase, actualSellerTeamId, activeSeasonNumber, /** @type {any} */ ({
        excludeRiderIds: [auction.rider.id],
      }));
      const sellerFloorViolation =
        getOutgoingSquadViolation(sellerState) ||
        getSquadRiskViolation(sellerState, { outgoingCount: 1 });

      if (sellerFloorViolation) {
        // #9390: samme som trup-fuld-grenen — en faldet handel lukkes "cancelled".
        await closeAuction({
          supabase,
          auction,
          status: "cancelled",
          actualEnd,
          sellerOwned,
        });

        await auctionNotify(
          notifyTeamOwner,
          effectiveBidderId,
          "auction_lost",
          {
            titleCode: "notif.auction.cancelledTitle",
            messageCode: "notif.auction.cancelledSellerFloorBuyer",
            messageParams: {
              rider: `${auction.rider.firstname} ${auction.rider.lastname}`,
              minRiders: sellerFloorViolation.minRiders,
            },
          },
          auction.id,
          { riderId: auction.rider.id }
        );

        await auctionNotify(
          notifyTeamOwner,
          actualSellerTeamId,
          "auction_lost",
          {
            titleCode: "notif.auction.cancelledSellerFloorTitle",
            messageCode: "notif.auction.cancelledSellerFloorSeller",
            messageParams: {
              rider: `${auction.rider.firstname} ${auction.rider.lastname}`,
              minRiders: sellerFloorViolation.minRiders,
            },
          },
          auction.id,
          { riderId: auction.rider.id }
        );

        return {
          ok: true,
          code: "seller_squad_floor",
          auction_id: auction.id,
        };
      }
    }

    // #1309 kontrakt-on-acquire: vinderen erhverver rytteren → opret standard-
    // kontrakt hvis kontraktløs (salary == null); ellers arves den uændret.
    // Skrives både ved åbent vindue (team_id nu) og lukket vindue (pending_team_id),
    // fordi den generiske pending-flush ved vindue-åbning kun flytter team_id og
    // IKKE rører kontraktfelterne.
    const winnerContractPatch = auctionContractPatch(auction.rider, activeSeasonNumber);
    // #932: en graduate-salgs-auktion (akademirytter solgt af sit eget hold) skal
    // lande hos vinderen som SENIOR — ikke i vinderens akademi.
    // #4619: patchen sætter BEGGE trup-felter. Et bart is_academy=false ville
    // efter backfill'en efterlade squad='u23'/'junior' på rytteren, og både
    // effectiveSquad() og countSquadMembers ville fortsat regne ham som
    // ungdomsrytter — dvs. han ville optage en U23-/junior-plads på vinderens
    // loft uden at være i noget akademi.
    const riderGraduatesOnSale = auction.rider?.is_academy === true;
    // #6920: en FRI rytter med squad='u23'/'junior' og is_academy=false (frigivet
    // fra et akademi eller fra ungdomspuljen) skal også lande som senior. Uden
    // patchen beholdt han ungdomstruppen hos vinderen: talte på U23-loftet uden
    // at være i akademiet og kunne ikke flyttes.
    const graduatePatch = marketYouthSquad
      ? youthSquadPatch(marketYouthSquad)
      : riderGraduatesOnSale || isYouthSquad(auction.rider?.squad) ? seniorSquadPatch() : {};
    // #3580: samme verifikation som senior-ungdomsplaceringen ovenfor — en
    // UPDATE der (fx pga. en samtidig sletning/race) rammer 0 rækker skal
    // ALDRIG kunne efterlade finance-benet nedenfor til at gennemføre alene.
    // Gælder BEGGE grene: den umiddelbare overdragelse OG #1995-parkeringen
    // (pending_team_id) — begge er lige så meget "ejerskabet ændrede sig
    // faktisk" som den direkte team_id-sti.
    // #3582: capture FØR mutationen — rider_ownership_events skal afspejle
    // hvem der FAKTISK havde rytteren, ikke den allerede-opdaterede værdi.
    const ownershipFromTeamId = auction.rider.team_id;
    // #6181 ejer-krav 1 (#7871): en gentaget kørsel efter en escrow-refusion må
    // hverken flytte rytteren igen (opdateringen nedenfor har ingen ejer-guard)
    // eller kreditere sælger (køberens træk springes over som dublet, sælgers
    // kredit ikke). Salget er annulleret: auktionen lukkes uden handel.
    const priorSaleEscrow = actualSellerTeamId && price > 0
      ? await saleEscrowStatusForDeal(supabase, { dealType: "auction", dealId: auction.id })
      : "none";
    if (priorSaleEscrow === "refunded") {
      await closeAuction({ supabase, auction, status: "cancelled", actualEnd, sellerOwned, currentBidderId: null });
      return { ok: true, code: "sale_escrow_refunded", auction_id: auction.id };
    }
    await expectMutationAffectingRows(
      supabase
        .from("riders")
        .update(
          deferTeamChange
            ? {
                pending_team_id: effectiveBidderId,
                // #3330: updated_at stemples eksplicit ved parkering (ingen
                // auto-touch-trigger på riders) så ownershipInvariantWatch's
                // forward-guard kan måle pending-alder pålideligt.
                updated_at: actualEnd,
                ...winnerContractPatch,
                ...graduatePatch,
              }
            : {
                team_id: effectiveBidderId,
                pending_team_id: null,
                acquired_at: actualEnd,
                ...winnerContractPatch,
                ...graduatePatch,
              }
        )
        .eq("id", auction.rider.id),
      /** @type {any} */ ({ context: `auction=${auction.id} rider=${auction.rider.id}` })
    );

    // #2793 (bølge 3-følgefund): rytteren graduerede lige (graduatePatch ovenfor)
    // via et DIREKTE salg (#3845) — resolver en evt. hængende PENDING
    // academy_graduation-row hos sælgeren så academyGraduationSweep ikke senere
    // finder den og forsøger at auto-resolve en rytter der allerede er solgt.
    if (riderGraduatesOnSale && auction.seller_team_id) {
      await resolvePendingGraduationOnSale(supabase, /** @type {any} */ ({
        teamId: auction.seller_team_id, riderId: auction.rider.id, now: new Date(actualEnd),
      }));
    }

    // #1906 defense-in-depth: rytteren er solgt — ryd hans fremtidige race_entries
    // så de ikke hænger ved som ghost og phantom-binder en ægte rytter. #2579: også
    // i defer-stien (rytteren bliver hos sælger KUN for det aktive løb til race-slut,
    // jf. #1995) — uden dette kunne en rytter der allerede var manuelt udtaget til et
    // ANDET, ikke-startet løb hos sælger blive hængende der efter salget. Rammer kun
    // scheduled/stages_completed=0-løb, så det aktive låste løb (flushen rydder ved
    // race-slut) er strukturelt udelukket.
    await clearFutureRaceEntriesSafe({ supabase, riderId: auction.rider.id, label: "auction_win" });

    // #3582: bevægelses-log — KUN når ejerskabet faktisk flyttede (team_id).
    // Ved #1995-parkering (deferTeamChange) er rytteren STADIG hos sælgeren —
    // den hændelse logges i stedet af stageRaceTransferDefer.js's
    // flushParkedRider, som er hvor team_id faktisk ændrer sig. Best-effort,
    // kaster aldrig (se modul-header).
    if (!deferTeamChange) {
      await recordRiderOwnershipEvent(supabase, {
        riderId: auction.rider.id,
        riderFirstname: auction.rider.firstname,
        riderLastname: auction.rider.lastname,
        fromTeamId: ownershipFromTeamId,
        toTeamId: effectiveBidderId,
        reason: RIDER_OWNERSHIP_REASON.AUCTION_WIN,
        relatedEntityType: "auction",
        relatedEntityId: auction.id,
        actorType: FINANCE_ACTOR_TYPE.CRON,
        occurredAt: actualEnd,
        idempotencyKey: `ownership:auction_winner:${auction.id}`,
      });
    }

    // #822: rytteren er solgt — luk alle åbne transfer_listings så han ikke
    // står som zombie-"til salg" på transfermarkedet. Gælder også ved lukket
    // vindue (pending_team_id): salget er bindende og betalt, så et åbent
    // listing ville kunne dobbelt-sælge rytteren.
    await closeTransferListingsForRiders(supabase, [auction.rider.id], "sold");
    // #1748 (a): træk OGSÅ åbne transfer-/swap-TILBUD på rytteren tilbage — ikke
    // kun listings — så en modpart ikke kan bekræfte et gammelt tilbud efter
    // auktionssalget og forsøge en dobbelt-overdragelse.
    await withdrawOpenTransferDealsForRiders(supabase, [auction.rider.id]);

    // Slice 07c: balance + finance_transactions atomic via RPC.
    // 07d Fase B / #240: cron-finalizer → actor_type=cron, actor_id=null,
    // season_id eksplicit + idempotency_key så cron-retries ikke double-pay.
    // #6181: parkeret + sale_escrow_enabled → saelgers penge laases til holdskiftet.
    const auctionPayment = await saleEscrowPayment(supabase, { parked: deferTeamChange && Boolean(actualSellerTeamId) && actualSellerTeamId !== effectiveBidderId && price > 0, dealType: "auction", dealId: auction.id, riderIds: [auction.rider.id], targetTeamIds: [effectiveBidderId], priorEscrow: priorSaleEscrow, riderRestore: [squadRestoreImage(auction.rider, graduatePatch)] });
    await auctionPayment.incrementBalanceWithAudit(supabase, {
      teamId: effectiveBidderId,
      delta: -price,
      payload: {
        type: "transfer_out",
        amount: -price,
        description: `Købt ${auction.rider.firstname} ${auction.rider.lastname} på auktion`,
        metadata: {
          code: "tx.auctionBuy",
          params: { riderName: `${auction.rider.firstname} ${auction.rider.lastname}` },
        },
        season_id: activeSeasonId,
        actor_type: FINANCE_ACTOR_TYPE.CRON,
        actor_id: null,
        source_path: "auctionFinalization.finalizeAuctionRecord.buyer",
        reason_code: FINANCE_REASON.AUCTION_WINNER_PAYMENT,
        related_entity_type: FINANCE_RELATED_ENTITY.AUCTION,
        related_entity_id: auction.id,
        idempotency_key: `auction_winner:${auction.id}`,
      },
    }, { allowDuplicate: true });

    if (actualSellerTeamId) {
      await auctionPayment.incrementBalanceWithAudit(supabase, {
        teamId: actualSellerTeamId,
        delta: price,
        payload: {
          type: "transfer_in",
          amount: price,
          description: `Solgt ${auction.rider.firstname} ${auction.rider.lastname} på auktion`,
          metadata: {
            code: "tx.auctionSell",
            params: { riderName: `${auction.rider.firstname} ${auction.rider.lastname}` },
          },
          season_id: activeSeasonId,
          actor_type: FINANCE_ACTOR_TYPE.CRON,
          actor_id: null,
          source_path: "auctionFinalization.finalizeAuctionRecord.seller",
          reason_code: FINANCE_REASON.AUCTION_SELLER_PAYOUT,
          related_entity_type: FINANCE_RELATED_ENTITY.AUCTION,
          related_entity_id: auction.id,
          idempotency_key: `auction_seller:${auction.id}`,
        },
      }, { allowDuplicate: true });
    }

    await awardXP(effectiveBidderId, "auction_won");
    if (sellerOwned) {
      await awardXP(auction.seller_team_id, "auction_sold");
    }

    await auctionNotify(
      notifyTeamOwner,
      effectiveBidderId,
      "auction_won",
      {
        titleCode: "notif.auction.wonTitle",
        // #9158: name the youth squad when a young market rider lands there.
        messageCode: WON_MESSAGE_CODES[deferTeamChange ? "deferred" : "now"][marketYouthSquad ?? "senior"],
        messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}`, price },
      },
      auction.id,
      { riderId: auction.rider.id }
    );

    await notifyIfContractExpiresThisSeason({
      supabase, teamId: effectiveBidderId, seasonNumber: activeSeasonNumber, now,
      // #9158: en ung markedsrytter kan lande i sin ungdomstrup.
      rider: { ...auction.rider, ...winnerContractPatch, ...(marketYouthSquad ? youthSquadPatch(marketYouthSquad) : { squad: "senior", is_academy: false }) },
      notify: ({ teamId, type, title, message, relatedId, metadata }) =>
        notifyTeamOwner(teamId, type, title, message, relatedId, metadata),
    });

    discordNotify({
      riderName: `${auction.rider.firstname} ${auction.rider.lastname}`,
      finalPrice: price,
      teamId: effectiveBidderId,
    }).catch(() => {});

    // #3549: sælgeren (auction.seller_team_id) og køberen (effectiveBidderId) kan
    // være SAMME hold — fx et hold der byder på en auktion, hvor de selv står som
    // seller_team_id, men rytteren imens er overgået til en anden faktisk ejer
    // (AI/free-agent-gensalg af egen tidligere rytter — udtrykkeligt tilladt af
    // #194-bid-reglen i routes/api.js: "Allow bidding on own auction ONLY for
    // AI/free rider auctions"). Uden denne guard fik holdet BÅDE "Du vandt
    // auktionen!"-beskeden ovenfor OG denne sælger-besked — to næsten identiske
    // notifikationer om samme hammerslag (#3549, samme symptom som #1693).
    // Modtageren har allerede fået hele historien via købs-beskeden, så
    // sælger-beskeden er ren støj i det tilfælde.
    if (auction.seller_team_id && auction.seller_team_id !== effectiveBidderId) {
      // #6181: er saelgers penge laast til holdskiftet, siger saelgerens besked det.
      const sellerLocked = sellerOwned && await isSaleLockedForDeal(supabase, { parked: deferTeamChange, dealType: "auction", dealId: auction.id });
      await auctionNotify(
        notifyTeamOwner,
        auction.seller_team_id,
        // #3549 forward-guard: egen type (ikke "auction_won") så købers og
        // sælgers besked aldrig igen kan kollidere på type alene.
        "auction_sold",
        {
          titleCode: "notif.auction.soldTitle",
          messageCode: sellerLocked ? "notif.saleEscrow.lockedMessage" : sellerOwned ? "notif.auction.soldMessage" : "notif.auction.boughtMessage",
          messageParams: sellerLocked
            ? { riderName: `${auction.rider.firstname} ${auction.rider.lastname}`, price }
            : { rider: `${auction.rider.firstname} ${auction.rider.lastname}`, price },
        },
        auction.id,
        { riderId: auction.rider.id }
      );
    }

    await logActivity("auction_won", {
      team_id: effectiveBidderId,
      team_name: buyer.name,
      rider_id: auction.rider.id,
      rider_name: `${auction.rider.firstname} ${auction.rider.lastname}`,
      amount: price,
    });

    // #3401: øvrige budgivere på denne auktion får post-hammerslag-reveal med
    // vinderens navn (se funktionens doc-comment for fair-play-grænsen).
    await notifyLosingAuctionBidders({
      supabase,
      notifyTeamOwner,
      auction,
      rider: auction.rider,
      winnerId: effectiveBidderId,
      price,
    });

    await closeAuction({
      supabase,
      auction,
      status: "completed",
      actualEnd,
      sellerOwned,
      currentBidderId: auction.current_bidder_id ? null : effectiveBidderId,
    });

    return {
      ok: true,
      code: "completed",
      auction_id: auction.id,
      seller_owned: sellerOwned,
    };
  }

  const bankTeam = auction.is_guaranteed_sale
    ? await expectMaybeSingle(
        supabase
          .from("teams")
          .select("id, balance, division")
          .eq("is_bank", true)
      )
    : null;

  if (auction.is_guaranteed_sale && sellerOwned && bankTeam) {
    const salePrice = auction.guaranteed_price;

    // #1309 kontrakt-on-acquire: banken erhverver den usolgte rytter → giv også
    // bank-holdte ryttere en kontrakt hvis kontraktløs, så "ejede ryttere har
    // altid salary != null" holder for ALLE ejede (også bankens), og en senere
    // gen-auktion/handel arver kontrakten uændret.
    // #3580: samme verifikation som de øvrige ejerskabsskift ovenfor — bank-
    // salget krediterer sælgeren nedenfor, så overdragelsen til banken skal
    // være bekræftet FØRST.
    await expectMutationAffectingRows(
      supabase
        .from("riders")
        .update({
          team_id: bankTeam.id,
          pending_team_id: null,
          acquired_at: actualEnd,
          ...auctionContractPatch(auction.rider, activeSeasonNumber),
          // #932/#4495: samme graduate-flip som vinder-stien. En akademirytter
          // der ryger til banken paa en garanteret handel skal lande som SENIOR
          // — banken har intet akademi, og en is_academy=true rytter hos banken
          // ville vaere praecis den samme fastlaaste tilstand som #4495.
          // #4619: begge trup-felter, af samme grund som vinder-stien ovenfor.
          ...(auction.rider?.is_academy ? seniorSquadPatch() : {}),
        })
        .eq("id", auction.rider.id),
      /** @type {any} */ ({ context: `guaranteed_bank_sale auction=${auction.id} rider=${auction.rider.id}` })
    );

    // #1906 defense-in-depth: rytteren forlod sælgeren (solgt til banken) — ryd hans
    // fremtidige race_entries så de ikke hænger ved som ghost og phantom-binder en ægte rytter.
    await clearFutureRaceEntriesSafe({ supabase, riderId: auction.rider.id, label: "auction_bank_sale" });

    // #3582: bevægelses-log — best-effort, kaster aldrig (se modul-header).
    await recordRiderOwnershipEvent(supabase, {
      riderId: auction.rider.id,
      riderFirstname: auction.rider.firstname,
      riderLastname: auction.rider.lastname,
      fromTeamId: auction.seller_team_id,
      toTeamId: bankTeam.id,
      reason: RIDER_OWNERSHIP_REASON.GUARANTEED_BANK_SALE,
      relatedEntityType: "auction",
      relatedEntityId: auction.id,
      actorType: FINANCE_ACTOR_TYPE.CRON,
      occurredAt: actualEnd,
      idempotencyKey: `ownership:auction_bank_sale:${auction.id}`,
    });

    // #776: guaranteed-sale til banken er også et salg — luk åbne
    // transfer_listings så rytteren ikke står som zombie-"til salg".
    await closeTransferListingsForRiders(supabase, [auction.rider.id], "sold");
    // #1748 (a): træk også åbne transfer-/swap-tilbud tilbage ved bank-salget.
    await withdrawOpenTransferDealsForRiders(supabase, [auction.rider.id]);

    // Slice 07c: balance + finance_transactions atomic via RPC.
    // 07d Fase B / #240: season_id eksplicit + idempotency_key per auction.
    await incrementBalanceWithAudit(supabase, {
      teamId: auction.seller_team_id,
      delta: salePrice,
      payload: {
        type: "transfer_in",
        amount: salePrice,
        description: `Garanteret AI-salg: ${auction.rider.firstname} ${auction.rider.lastname}`,
        metadata: {
          code: "tx.guaranteedAiSale",
          params: { riderName: `${auction.rider.firstname} ${auction.rider.lastname}` },
        },
        season_id: activeSeasonId,
        actor_type: FINANCE_ACTOR_TYPE.CRON,
        actor_id: null,
        source_path: "auctionFinalization.finalizeAuctionRecord.guaranteedBankSale",
        reason_code: FINANCE_REASON.AUCTION_GUARANTEED_BANK_SALE,
        related_entity_type: FINANCE_RELATED_ENTITY.AUCTION,
        related_entity_id: auction.id,
        idempotency_key: `auction_bank_sale:${auction.id}`,
      },
    }, { allowDuplicate: true });

    await auctionNotify(
      notifyTeamOwner,
      auction.seller_team_id,
      // #3549 forward-guard: samme sælger-type som den almindelige sælger-besked
      // ovenfor — "solgt" er den semantisk korrekte type, ikke "vundet".
      "auction_sold",
      {
        titleCode: "notif.auction.soldToAiTitle",
        messageCode: "notif.auction.soldToAiMessage",
        messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}`, price: salePrice },
      },
      auction.id,
      { riderId: auction.rider.id }
    );
  } else if (auction.seller_team_id) {
    await auctionNotify(
      notifyTeamOwner,
      auction.seller_team_id,
      "auction_lost",
      {
        titleCode: "notif.auction.expiredNoBidsTitle",
        messageCode: "notif.auction.expiredNoBidsMessage",
        messageParams: { rider: `${auction.rider.firstname} ${auction.rider.lastname}` },
      },
      auction.id,
      { riderId: auction.rider.id }
    );
  }

  await closeAuction({
    supabase,
    auction,
    status: "completed",
    actualEnd,
    sellerOwned,
  });

  return {
    ok: true,
    code: auction.is_guaranteed_sale && sellerOwned && bankTeam ? "guaranteed_sale" : "no_bids",
    auction_id: auction.id,
    seller_owned: sellerOwned,
  };
}

/**
 * #8875: gjort op under et mærke, saa saesonskiftet aldrig starter mellem to af opgoerelsens skrivninger.
 * @param {any} options
 */
export async function finalizeAuctionById(options) {
  return settleOutsideSeasonChange(options.supabase, options.auctionId, () => settleAuctionById(options), { endedBy: options.endedBy });
}

/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {string} args.auctionId
 * @param {Callback} args.notifyTeamOwner
 * @param {Callback} [args.discordNotify]
 * @param {Callback} [args.logActivity]
 * @param {Callback} [args.awardXP]
 * @param {SquadLimits} [args.squadLimits]
 * @param {Date} [args.now]
 */
async function settleAuctionById({
  supabase,
  auctionId,
  notifyTeamOwner,
  discordNotify = NOOP,
  logActivity = NOOP,
  awardXP = NOOP,
  squadLimits = AUCTION_SQUAD_LIMITS,
  now = new Date(),
}) {
  // #9390: claim the row first. A bid in flight finishes before we read; a bid
  // after this is refused by the database, so the close sees the final leader.
  const noFall = await isAuctionNoFall9390On(supabase);
  const claim = noFall ? await claimAuctionFinalization9390(supabase, auctionId) : null;
  const auction = await expectMaybeSingle(
    supabase
      .from("auctions")
      .select("*, rider:rider_id(*)")
      .eq("id", auctionId)
  );
  // #9390: the seat the lead reserved; a youth rider who does not fit the senior
  // squad lands in that youth squad, the one the bid was counted against.
  if (auction && claim?.claimed) auction.claimed_reservation_squad_9390 = claim.reservation_squad ?? null;

  if (!auction) {
    return {
      ok: false,
      code: "not_found",
      auction_id: auctionId,
    };
  }

  const result = await finalizeAuctionRecord({
    supabase,
    auction,
    notifyTeamOwner,
    discordNotify,
    logActivity,
    awardXP,
    squadLimits,
    now,
  });
  // #4211: usolgt -> transferlisten er tilbage; solgt -> den pausede listing lukkes.
  await safeResumePausedTransferListings(supabase, { riderIds: [auction.rider_id] });
  // #9390: money locked by this auction is free now; pay waiting expenses.
  if (noFall) {
    await settleDeferredCharges9390(supabase, [auction.current_bidder_id, auction.seller_team_id], {
      onError: ({ teamId, error }) => console.error(`  ⚠️ #9390 settle ${teamId}:`, error.message),
    });
  }
  return result;
}

/**
 * @param {object} args
 * @param {any} args.supabase
 * @param {Callback} args.notifyTeamOwner
 * @param {Callback} [args.discordNotify]
 * @param {Callback} [args.logActivity]
 * @param {Callback} [args.awardXP]
 * @param {SquadLimits} [args.squadLimits]
 * @param {Date} [args.now]
 * @param {Callback} [args.onError]
 */
export async function finalizeExpiredAuctions({
  supabase,
  notifyTeamOwner,
  discordNotify = NOOP,
  logActivity = NOOP,
  awardXP = NOOP,
  squadLimits = AUCTION_SQUAD_LIMITS,
  now = new Date(),
  onError = () => {},
}) {
  const { data: expired, error } = await supabase
    .from("auctions")
    .select("id")
    .in("status", FINALIZABLE_STATUSES)
    .lte("calculated_end", now.toISOString());

  ensureNoError(error);

  const results = [];

  for (const auction of expired || []) {
    try {
      results.push(await finalizeAuctionById({
        supabase,
        auctionId: auction.id,
        notifyTeamOwner,
        discordNotify,
        logActivity,
        awardXP,
        squadLimits,
        now,
        endedBy: now, // #8875: saesonen kan aabne undervejs og give auktionen mere tid
      }));
    } catch (error) {
      onError({ auctionId: auction.id, error });
      results.push({
        ok: false,
        code: "error",
        auction_id: auction.id,
        error: /** @type {any} */ (error).message,
      });
    }
  }
  await safeReconcileOrphanPausedListings(supabase); // #4211: forladte pauser
  // #8875: usolgte ryttere, hvis kontrakt udloeb ved skiftet, er fri nu.
  try {
    await releaseExpiredAfterAuctions(supabase, { closed: results.some((result) => result.ok), now });
  } catch (error) {
    captureException(error, { tags: { flow: "auction-finalization", stage: "release-expired-8875" } });
  }
  // #9390: pay waiting fixed expenses for every team whose money is free now.
  try {
    if (await isAuctionNoFall9390On(supabase)) await settleAllDeferredCharges9390(supabase);
  } catch (error) {
    console.error("  ⚠️ #9390 settle-all:", error instanceof Error ? error.message : error);
  }

  return results;
}
