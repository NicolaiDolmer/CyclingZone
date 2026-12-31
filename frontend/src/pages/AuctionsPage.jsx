import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAuctionData, useAuctionEvents } from "../data/auctionData.ts";


import { Link, NavLink, useSearchParams } from "react-router";
import RiderFilters, { DEFAULT_FILTERS } from "../components/RiderFilters";
import { useClientRiderFilters } from "../lib/useRiderFilters";
import { ABILITY_STATS } from "../lib/abilities";
import { ConfettiModal } from "../components/ConfettiModal";
import { RacePriceModal } from "../components/RacePriceModal";
import NationCell from "../components/rider/NationCell";
import RiderBadges from "../components/rider/RiderBadges";
import RiderNameCell from "../components/rider/RiderNameCell";
import SavedFilters, { useHideSavedFilters } from "../components/filters/SavedFilters.tsx";
import ValueDeltaBadge from "../components/rider/ValueDeltaBadge";
import RiderTypeBadge from "../components/rider/RiderTypeBadge";
import { riderReputationBandKey, riderReputationValue } from "../lib/riderReputationView.ts";
import { useScouting } from "../lib/useScouting";
import { scoutSortValue } from "../lib/scouting";
import OnboardingTour from "../components/OnboardingTour";
import { startTour } from "../lib/onboardingTour";
import { pickFirstBidRecommendation } from "../lib/firstBidRecommendation";
import AuctionsSidebarFeed from "../components/AuctionsSidebarFeed";
import OverbidToast from "../components/OverbidToast";
import CountdownRing from "../components/CountdownRing";
import { AuctionPauseNotice } from "../components/AuctionSeasonNotice.tsx";
import { useAuctionSeasonChange } from "../data/auctionSeasonChange.ts";
import WatchlistStar from "../components/WatchlistStar";
import { BidConfirmModal } from "../components/BidConfirmModal";
import useStatsToggle from "../lib/useStatsToggle";
import { logEvent } from "../lib/logEvent";
import { computeBidRoom, holdsSeniorSeat } from "../lib/auctionBidRoom";

import { BidRoomBlockNotice } from "../components/AuctionBidRoomNotice";
import {
  isOverbidEvent,
  shouldFlashPrice,
  filterBidEventsForFeed,
  getMyParticipatingAuctionIds,
  pruneStaleBidEvents,
} from "../lib/auctionsRealtime";
import {
  isManagerSeller,
  getAuctionLeaderId,
  getAuctionLeaderName,
  getFinishedAuctionWinner,
  getAuctionSellerLabel,
  computeWorstCaseReservation,
  isOverbidForMe,
} from "../lib/auctionLogic";
import { useAuctionBidding } from "../lib/useAuctionBidding";
import { useAuctionDeepLink } from "../lib/auctionDeepLink.ts";
import { formatNumber } from "../lib/intl";
import { resolveApiError } from "../lib/apiError";
import { computeBidValueDelta, getRiderSalary, isSalaryEstimate, getRiderMarketValue, formatCz } from "../lib/marketValues.js";
import { refreshMarketBalance, useMarketBalance } from "../data/marketBalance.ts";
import { parseAmountInput } from "../lib/amountInput.js";
import { riderBestRole, riderOverallRating } from "../lib/riderRating";
import { bestRoleRanks } from "../components/team/bestRoleRank.ts";
import TwoLines from "../components/ui/TwoLines.tsx";
import { useTypeColumnLabel } from "../lib/useTypeColumnLabel.ts";
import { ageBadgeKey, retirementRiskBadgeKey, ageForSeason, seasonNumberFromReferenceYear } from "../lib/riderAge";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { SortIndicator, SORT_BUTTON } from "../components/ui/SortableTh.jsx";
import { useIsMobileViewport, useMediaQuery } from "../hooks/useMediaQuery.ts";
import { cycleSortState } from "../lib/riderSort";
import { useRiderReputation } from "../lib/useRiderReputation.ts";
import {
  AmountInput, Button, TagIcon, EyeIcon, StarIcon, PageLoader,
  PageHeader, Section, EmptyState, ErrorState, BlockedNote, XIcon,
  Skeleton, Select, ArrowUpIcon, ArrowDownIcon, Tabs, TabList, Tab,
  MoreIcon,
} from "../components/ui";
import { EngineDataTable, useTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { legacyVisibleList } from "../lib/tableColumnChoice.ts";
import { AUCTION_GROUPS, AUCTION_LEGACY_VISIBLE_STATS_KEY, AUCTION_PHONE_DEFAULTS, auctionPhoneOrder, auctionTableEngine, standardAuctionColumns } from "../lib/auctionTableColumns.ts";
import { buttonClass } from "../components/ui/buttonStyles.js";
import { labelClass } from "../components/ui/fieldStyles.js";
import { TableSheet } from "../components/ui/TableTitleBar.tsx";
import {
  RatingPlate, PotentialCell, RatingPotentialStack, useAbilityColumns,
  abilityColumnsControl, amount, SheetFact, TopAbilities,
} from "../components/market/marketTableCells.tsx";



// Tidligere 30s — udvidet til 15 min (#1510406001751363584) så manageren kan se
// "de seneste bud" over en brugbar periode, ikke kun de sidste sekunder.
const BID_FEED_WINDOW_MS = 15 * 60 * 1000;

// Stat-kolonner = de 15 CZ-evner (delt config lib/abilities.js). #1529: erstattede
// de 14 PCM stat_*-kolonner — visningen viser nu evner. STATS = de bare evne-keys
// (til visibleStats-filter + join-select), fulde navne via rider-oversættelsen.
const STATS = ABILITY_STATS.map(s => s.key);

// #9011 (ejer 4/12, Skills A): alle 15 evner vises som standard og ruller inde
// i rammen, som i rytterdatabasen. Storage-key'et er bumpet (-v3), fordi
// useStatsToggle husker valget: uden bump ville alle beholde de fem fra #2464.
const AUCTION_DEFAULT_VISIBLE_STATS = STATS;
// #9329: nøglerne kolonnearket kan slå fra (navnet og Byd er låst).
const ALL_STATS = new Set(STATS);
const readLegacyStats = legacyVisibleList(AUCTION_LEGACY_VISIBLE_STATS_KEY, STATS);
function legacyColumns(storage, columns) {
  // useStatsToggle writes all stats even on a first visit. Only migrate a custom selection.
  const hidden = readLegacyStats(storage, columns);
  return hidden?.size ? hidden : null;
}
legacyColumns.scope = readLegacyStats.scope;

// #1777: aktiv fane lever i URL'en (?tab=) så browser-back fra en rytter-profil
// lander tilbage på den fane manageren stod på — ikke altid "Min situation".
const VALID_FILTERS = ["my-situation", "all", "other"];
const DEFAULT_FILTER = "my-situation";

// Onboarding v2 Slice 1b — tour-trin på /auctions (aktiveres fra Dashboard "Vis mig hvordan").
// i18n Fase 3b: konstrueres via t() ved render-tid så sproget følger user's locale.
function getAuctionsTourSteps(t) {
  return [
    // #8069 T10: indledningen fra det gamle foerste-buds-banner over listen er nu
    // rundvisningens foerste trin (TASTE F3: tip bor i rundvisningen, ikke i toppen).
    {
      target: "[data-tour='auctions-tabs']",
      title: t("auctions:hint.title"),
      body: t("auctions:hint.body"),
    },
    {
      target: "[data-tour='auctions-bid-input']",
      title: t("auctions:tour.placeBid.title"),
      body: t("auctions:tour.placeBid.body"),
    },
    {
      target: "[data-tour='auctions-countdown']",
      title: t("auctions:tour.countdown.title"),
      body: t("auctions:tour.countdown.body"),
    },
  ];
}

// #1755: SortTh er nu delt (components/rider/RiderSortTh) — fælles sort-adfærd
// + retnings-ikon på tværs af alle rytter-oversigter (auktion inkl.).


// ── Auction table row ─────────────────────────────────────────────────────────
// #3066: BidRoomBlockNotice flyttet til delt komponent
// (components/AuctionBidRoomNotice.jsx) så rytterprofilens bud-panel kan bruge
// nøjagtig samme forklaring — se filens header for hvorfor.

// #3099: "hvem fører?" må ikke kræve en mus. Desktop-rækken bar fører-navnet i en
// title-tooltip efter #228-kompakteringen — ingen visuel affordance for at beløbet
// var hoverbart, og på touch findes tooltippen slet ikke. Mobil-kortet viste det
// derimod som linje. Denne ene linje bruges nu af BEGGE layouts, så de ikke driver
// fra hinanden igen, og den renderes ALTID: uden bud siger den det eksplicit, så
// spilleren kan se at beløbet er startprisen, og så rækkehøjden er ens i hele
// tabellen (T2-subline: text-3xs / --text-3, jf. docs/design/PAGE_TEMPLATES.md).
function AuctionLeaderLine({ auction, t, className = "" }) {
  const leaderName = getAuctionLeaderName(auction);
  return (
    <span className={`block truncate text-3xs leading-tight text-cz-3 ${className}`}>
      {leaderName ? t("auctions:leader.line", { name: leaderName }) : getAuctionLeaderId(auction) ? <Skeleton className="h-3 w-20" /> : t("auctions:leader.none")}
    </span>
  );
}

// ── #9011: auktionstabellens dele ─────────────────────────────────────────────
// Ejer 4/12 (wireframe 02c): Auktioner er rytterdatabasens TASTE-tabel
// (DataTable). Computer: en fast blok i højre kant med Højeste bud + status,
// Tid og Byd, mens rytterens tal ruller under den. Telefon: Bud · tid i én
// kolonne og ··· der åbner et bundark med hele budgivningen (én gold-knap: Byd).
// Kortvisningen (AuctionCard), de tre "Mine auktioner"-sektioner og den
// håndbyggede tabel er erstattet af denne ene tabel; sektionerne er nu
// række-toner (grøn: du fører, rød: overbudt).

// Ejer 4/12 (afv-06): den faste blok skal være smal nok til, at Værdi står
// helt fremme ved 1440 px. Førerens navn afkortes (fuldt navn i tooltip).
const BID_GRID = "grid grid-cols-[9rem_4rem_auto] items-center gap-x-2";

// #9447: på berøringsskærm er skriften 16 px (ellers zoomer iPhone ind), vist i
// 75 % (= 12 px som på computeren), så rækken og kolonnerne har samme mål som før.
const TOUCH_BID_FIELD = "pointer-coarse:-my-1 pointer-coarse:origin-left pointer-coarse:scale-75 pointer-coarse:text-base";

function auctionState(auction, ctx) {
  const r = auction.rider;
  const isMyRider = r?.team_id === ctx.myTeamId;
  const isSeller = isManagerSeller(auction, ctx.myTeamId);
  const imWinning = getAuctionLeaderId(auction) === ctx.myTeamId;
  const isOverbid = isOverbidForMe(auction, ctx.myTeamId);
  const paused = Boolean(ctx.seasonChange?.paused) && auction.status !== "completed"; // #8875
  const canBid = !isMyRider && auction.status !== "completed" && !paused;
  // #9158: dine førende senior-bud tæller med i senior-pladserne, og et bud du
  // allerede fører, beholder sin plads (samme logik som main #9169).
  const bidRoom = computeBidRoom({ isYouth: auction.is_youth, seniorCount: ctx.seniorCount, seniorLeads: ctx.seniorLeads ?? 0, leadsThis: imWinning && holdsSeniorSeat(auction), heldSquad: imWinning ? auction.reservation_squad : null, academySquadCounts: ctx.academySquadCounts, birthdate: r?.birthdate, seasonYear: ctx.seasonYear });
  const roomBlocked = canBid && !imWinning && bidRoom.blocked;
  return { r, isMyRider, isSeller, imWinning, isOverbid, canBid, bidRoom, roomBlocked, paused };
}

function useRowBidding(auction, ctx, t) {
  const r = auction.rider;
  const { seasonYear } = ctx;
  const riderName = r ? `${r.firstname} ${r.lastname}` : t("auctions:fallback.rider");
  const bidding = useAuctionBidding({
    auction, myBalance: ctx.myBalance, reservedBalance: ctx.reservedBalance, myTeamId: ctx.myTeamId,
    onBid: ctx.handleBid, onSetProxy: ctx.handleSetProxy, onRemoveProxy: ctx.handleRemoveProxy,
    requestBidConfirm: ctx.requestBidConfirm, riderName, t,
    // #2700: pensions-advarsel i bud-bekræftelsen — se useAuctionBidding.js.
    birthdate: r?.birthdate, seasonYear,
  });
  return { ...bidding, riderName };
}

// Kompakt nedtælling (wireframe 02c punkt 3): rød under 1 time, gul under 2.
// Sidste 10 sekunder: ringen (#2577).
// Sluttidspunkt i brugerens tidszone med zone-mærke (fx "21:00 CET"), som før.
function endTimeLabel(end, lang) {
  if (!end) return null;
  return new Date(end).toLocaleTimeString(lang || "en", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
}

/** @param {{ end: any, status: any, paused?: boolean }} props */
function TimeLeft({ end, status, paused = false }) {
  const { t, i18n } = useTranslation("auctions");
  const [msLeft, setMsLeft] = useState(/** @type {number | null} */ (null));
  // #8290: layout effect, så en forlænget slut-tid når tallet i samme commit som prisen.
  useLayoutEffect(() => {
    if (status === "completed" || !end) return undefined;
    const update = () => setMsLeft(new Date(end).getTime() - Date.now());
    update();
    const tick = setInterval(update, 1000);
    return () => clearInterval(tick);
  }, [end, status]);
  if (status === "completed") return <span className="text-xs text-cz-3">{t("timer.completed")}</span>;
  if (paused) return <span className="text-xs text-cz-3">{t("seasonChange.pausedTimer")}</span>;
  if (msLeft == null) return null;
  if (msLeft <= 0) return <span className="text-xs text-cz-3">{t("timer.expired")}</span>;
  if (msLeft <= 10000) return <CountdownRing closesAt={end} />;
  const totalH = Math.floor(msLeft / 3600000);
  const d = Math.floor(totalH / 24);
  const m = Math.floor((msLeft % 3600000) / 60000);
  const s = Math.floor((msLeft % 60000) / 1000);
  const text = d > 0 ? t("timer.daysHours", { d, h: totalH % 24 })
    : totalH > 0 ? t("timer.hoursMinutes", { h: totalH, m })
    : m > 0 ? t("timer.minutesSeconds", { m, s })
    : t("timer.seconds", { s });
  const tone = msLeft < 3600000 ? "text-cz-danger" : msLeft < 7200000 ? "text-cz-warning" : "text-cz-2";
  return <span className={`whitespace-nowrap font-data text-xs tabular-nums ${tone}`} title={endTimeLabel(end, i18n.language) ?? undefined}>{text}</span>;
}

// Status under højeste bud i arket: Du fører (grøn), Overbudt (rød), ellers føreren.
function AuctionStatusLine({ auction, myTeamId, t, className = "" }) {
  // #8784: en push kan åbne en afsluttet auktion. Den har en vinder, ikke en fører.
  if (auction.status === "completed") {
    const { id: winnerId, name: winnerName } = getFinishedAuctionWinner(auction);
    if (winnerId && winnerId === myTeamId) {
      return <span className={`block text-3xs leading-tight text-cz-success ${className}`}>{t("auctions:leader.wonByYou")}</span>;
    }
    return (
      <span className={`block truncate text-3xs leading-tight text-cz-3 ${className}`}>
        {winnerName ? t("auctions:leader.wonBy", { name: winnerName }) : winnerId ? <Skeleton className="h-3 w-20" /> : t("auctions:leader.endedNoBids")}
      </span>
    );
  }
  if (getAuctionLeaderId(auction) === myTeamId) {
    return <span className={`block text-3xs leading-tight text-cz-success ${className}`}>{t("auctions:status.leading")}</span>;
  }
  if (isOverbidForMe(auction, myTeamId)) {
    // Som før #9011: dit eget højeste bud står ved "Overbudt".
    const mine = Number(auction.myHighestBid);
    return (
      <span className={`block text-3xs leading-tight text-cz-danger ${className}`}>
        {mine > 0 ? t("auctions:badge.outbid", { amount: formatNumber(mine) }) : t("auctions:status.outbid")}
      </span>
    );
  }
  return <AuctionLeaderLine auction={auction} t={t} className={className} />;
}

// afv-01: ét kort mærke ved buddet: Du fører / Overbudt, ellers førerens
// navn eller "Ingen bud endnu". #3099: føreren må aldrig kun stå i en tooltip.
// `mineOnly`: telefonens række viser kun din egen status (føreren står i arket).
function BidStatusTag({ auction, myTeamId, t, className = "", mineOnly = false, full = false }) {
  const leading = getAuctionLeaderId(auction) === myTeamId;
  const outbid = !leading && isOverbidForMe(auction, myTeamId);
  if (!leading && !outbid) {
    if (mineOnly) return null;
    const name = getAuctionLeaderName(auction);
    if (!name && auction.current_bidder_id) return null;
    // Ejer 23/12: i den færdige tabel står byderens hele navn, på højst to linjer.
    if (full) return <span className={`inline-block text-3xs leading-tight text-cz-3 ${className}`}><TwoLines text={name ?? t("auctions:leader.none")} /></span>;
    return <span title={name ?? t("auctions:leader.none")} className={`min-w-0 truncate text-3xs text-cz-3 ${name ? "max-w-[4.5rem]" : ""} ${className}`}>{name ?? t("auctions:leader.none")}</span>;
  }
  return (
    <span className={`text-3xs font-semibold uppercase tracking-[.04em] ${leading ? "text-cz-success" : "text-cz-danger"} ${className}`}>
      {leading ? t("auctions:status.leading") : t("auctions:status.outbid")}
    </span>
  );
}

// afv-01: det der før stod under buddet (dit eget bud, afvigelse fra
// vurderingen), samlet som tooltip. Føreren står synligt i mærket (#3099).
function bidDetailTitle(auction, myTeamId, t) {
  const parts = [];
  if (getAuctionLeaderId(auction) !== myTeamId && isOverbidForMe(auction, myTeamId) && Number(auction.myHighestBid) > 0) {
    parts.push(t("auctions:badge.outbid", { amount: formatNumber(Number(auction.myHighestBid)) }));
  }
  const delta = auction.current_bidder_id ? computeBidValueDelta(auction.current_price, auction.rider) : null;
  if (delta) parts.push(t(`auctions:valueDelta.${delta.direction}`, { pct: delta.pct }));
  return parts.join(" · ") || undefined;
}

// Auktionens egne mærker (ungdom, flash, forlænget, sælger) og alders-/
// pensionsmærkerne står i egen Status-kolonne på computeren (ejer 4/12,
// afv-02: navnecellen viser kun navnet).
function AuctionBadges({ auction, ctx, isRecommended, t, twoLines = false }) {
  const { r, isSeller, isMyRider, imWinning } = auctionState(auction, ctx);
  const words = [
    isRecommended && !imWinning && t("auctions:badge.firstBidPick"),
    isSeller && t("auctions:badge.seller"),
    isMyRider && !isSeller && t("auctions:badge.mine"),
    auction.status === "extended" && t("auctions:badge.extended"),
    auction.is_flash && t("auctions:badge.flash"),
    auction.is_youth && t("auctions:badge.youth"),
  ].filter(Boolean);
  const riderBadges = [ageBadgeKey(r, ctx.seasonYear), retirementRiskBadgeKey(r, ctx.seasonYear)].filter(Boolean);
  if (words.length === 0 && riderBadges.length === 0) return null;
  return (
    <span className={`inline-flex items-center gap-1.5 ${twoLines ? "in-data-[table-snug]:flex-col in-data-[table-snug]:items-start in-data-[table-snug]:gap-px" : ""}`}>
      {words.length > 0 && <span>{twoLines ? <TwoLines text={words.join(" · ")} /> : words.join(" · ")}</span>}
      {riderBadges.length > 0 && <RiderBadges badges={riderBadges} />}
    </span>
  );
}

function SortHeaderButton({ sortKey, label, sort, sortDir, onSort, className = "" }) {
  const { t } = useTranslation("common");
  const active = sort === sortKey;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      aria-description={t("table.sortable")}
      aria-pressed={active}
      className={`${SORT_BUTTON} ${active ? "text-cz-1" : "hover:text-cz-2"} ${className}`}
    >
      {label}
      <span aria-hidden="true">{"⁠"}</span>
      <SortIndicator active={active} dir={sortDir} />
    </button>
  );
}

// Computerens faste byd-blok (wireframe 02c punkt 9).
// `standard` (#9329, P25 punkt 4): kun handlingen (felt, Byd, autobud, ···) med
// 26 px høje kontroller; buddet og tiden står i deres egne kolonner.
function AuctionBidBlock({ auction, ctx, isFirst, isFlashing, onOpenSheet, standard = false }) {
  const { t } = useTranslation(["auctions", "common"]);
  const { canBid, imWinning, isSeller, bidRoom, roomBlocked, paused } = auctionState(auction, ctx);
  const { minBid, bidAmount, setBidAmount, bidStatus, errorText, warningText, bidBlock, bidFieldMessageId, resetBidText, handleBid, riderName, myProxy } = useRowBidding(auction, ctx, t);
  // #9329: en besked under feltet må ikke gøre kolonnen bredere, så andre kolonner skubbes ud.
  const noteWidth = standard ? "max-w-48 whitespace-normal" : "max-w-[320px]";
  return (
    <div className="flex flex-col gap-0.5">
      <div className={standard ? "flex items-center" : BID_GRID}>
        {!standard && (<>
        {/* afv-01 (ejer 4/12): rækken må ikke blive højere end før (ca. 40 px).
            Buddet står på én linje med ét kort status-mærke; føreren og
            afvigelsen fra vurderingen står i tooltippen og i arket (···). */}
        <span className="flex min-w-0 items-center justify-end gap-1.5 whitespace-nowrap" title={bidDetailTitle(auction, ctx.myTeamId, t)}>
          <BidStatusTag auction={auction} myTeamId={ctx.myTeamId} t={t} />
          <span className={`font-data text-sm font-semibold tabular-nums text-cz-1 ${isFlashing ? "cz-pulse-flash" : ""}`}>
            {formatNumber(auction.current_price ?? 0)}
          </span>
        </span>
        <span className="text-right" data-tour={isFirst ? "auctions-countdown" : undefined}>
          <TimeLeft end={auction.calculated_end} status={auction.status} paused={paused} />
        </span>
        </>)}
        {/* standard: feltet står til venstre i cellen, så felterne flugter ned gennem rækkerne (Byd og Hæv er ikke lige brede); ··· står yderst til højre. */}
        <span className={standard
          ? "flex flex-1 items-center gap-0.5"
          : "flex items-center gap-1.5"}>
          {/* Under 52rem tabelbredde (fx 1280 px med live-feed) er der ikke plads
              til både fast navn og fuld byd-blok: så bydes der via ··· som på
              telefonen, og evnerne kan ses midt i tabellen. */}
          <span className={`hidden items-center @min-[52rem]/auctions:flex ${standard ? "gap-0.5" : "gap-1.5"}`}>
          {canBid && !roomBlocked ? (
            <>
              <AmountInput
                value={bidAmount}
                onValueChange={(v, meta) => setBidAmount(v ?? 0, meta)}
                showPreview={false}
                feedbackId={bidFieldMessageId}
                onTextDiscarded={resetBidText}
                data-tour={isFirst ? "auctions-bid-input" : undefined}
                aria-label={t("auctions:bid.inputAria")}
                title={t("auctions:bid.minBid", { amount: formatNumber(minBid) })}
                wrapperClassName="contents"
                feedbackClassName="text-3xs text-cz-danger max-w-[90px] leading-tight"
                className={`${standard ? "w-20 px-2 pointer-fine:in-data-[table-snug]:w-18 pointer-fine:in-data-[table-snug]:px-1 pointer-coarse:-me-[1.667rem] pointer-coarse:w-[6.667rem]" : "w-20 px-2 pointer-coarse:-me-[1.667rem] pointer-coarse:w-[6.667rem]"} ${TOUCH_BID_FIELD} rounded-cz border border-cz-border bg-cz-card py-1 font-mono text-xs text-cz-1 focus:border-cz-accent focus:outline-hidden`}
              />
              {/* #4628: rækkeknapper er aldrig guld (T2); guld er bundarkets ene Byd. */}
              <button
                type="button"
                onClick={handleBid}
                disabled={bidStatus === "loading"}
                {...bidBlock.blockedProps}
                className={`whitespace-nowrap rounded-cz ${standard ? "px-3 pointer-fine:in-data-[table-snug]:px-1" : "px-3"} py-1 text-xs font-semibold transition-colors duration-150
                  ${bidStatus === "error" ? "border border-cz-danger/30 bg-cz-danger-bg text-cz-danger" :
                    bidStatus === "success" ? "border border-cz-success/30 bg-cz-success-bg text-cz-success" :
                    "border border-cz-border bg-transparent text-cz-1 hover:border-cz-3"}
                  disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
              >
                {bidStatus === "loading" ? t("common:actions.loadingShort") :
                  bidStatus === "error" ? t("auctions:bid.buttonError") :
                  bidStatus === "success" ? t("common:actions.success") :
                  imWinning ? t("auctions:bid.buttonRaise") : t("auctions:bid.buttonPlace")}
              </button>
            </>
          ) : roomBlocked ? (
            <BidRoomBlockNotice reason={bidRoom.reason} squad={bidRoom.academySquad} max={bidRoom.academyMax} t={t} twoLines={standard} />
          ) : (
            <span className="text-xs text-cz-3">{isSeller ? t("auctions:bid.sellerLabel") : "—"}</span>
          )}
          {/* Ejer 4/12: autobud er ét klik fra rækken; arket åbner med feltet klar. */}
          {canBid && !roomBlocked && (
            <button
              type="button"
              aria-haspopup="dialog"
              data-testid={`auction-proxy-${auction.id}`}
              aria-label={myProxy ? t("auctions:bid.proxy.edit") : undefined}
              // afv-01: autobud-loftet står i tooltippen og i arket, ikke som
              // ekstra linje under rækken.
              title={myProxy ? t("auctions:bid.proxy.display", { amount: formatNumber(myProxy) }) : undefined}
              data-proxy-limit={myProxy || undefined}
              onClick={() => onOpenSheet(true)}
              className={standard
                ? "whitespace-nowrap rounded-cz border border-transparent px-2 pointer-fine:in-data-[table-snug]:px-0.5 py-1 text-xs text-cz-2 transition-colors hover:text-cz-1"
                : "whitespace-nowrap rounded-cz px-2 py-1 text-xs text-cz-2 transition-colors hover:text-cz-1"}
            >
              {myProxy ? t("auctions:bid.proxy.editButton") : t("auctions:bid.proxy.buttonAdd")}
            </button>
          )}
          </span>
          {/* Profil og detaljer bor i arket (samme som telefonens ···). */}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={t("auctions:sheet.moreAria", { name: riderName })}
            data-testid={`auction-more-${auction.id}`}
            // Rundvisningens trin 2: når byd-feltet er skjult (smal tabel), er
            // ··· vejen til buddet. findVisibleTarget vælger det synlige mål.
            data-tour={isFirst ? "auctions-bid-input" : undefined}
            onClick={() => onOpenSheet(false)}
            className={`ms-auto inline-flex h-7 w-8 ${standard ? "pointer-fine:in-data-[table-snug]:h-6.5 pointer-fine:in-data-[table-snug]:w-6.5" : ""} flex-none items-center justify-center rounded-cz text-cz-2 transition-colors hover:text-cz-1`}
          >
            <MoreIcon size={16} aria-hidden="true" />
          </button>
        </span>
      </div>
      <BlockedNote id={bidBlock.reasonId} pulseKey={bidBlock.pulseKey} className={`${noteWidth} text-3xs`}>
        {bidBlock.reason}
      </BlockedNote>
      {bidStatus === "error" && errorText && <p className={`${noteWidth} text-3xs leading-tight text-cz-danger`}>{errorText}</p>}
      {warningText && <p className={`${noteWidth} text-3xs leading-tight text-cz-warning`}>{warningText}</p>}
    </div>
  );
}

// Autobud (#proxy): visning, redigér, fjern.
function ProxyControls({ bidding, t }) {
  const {
    myProxy, proxyExpanded, setProxyExpanded, proxyInput, setProxyInput,
    proxyStatus, proxyErrorText, proxyBlock, proxyFieldMessageId, resetProxyText, handleSaveProxy, handleRemoveProxy,
  } = bidding;
  if (!proxyExpanded) {
    return (
      <div className="flex flex-col gap-1">
        {myProxy ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-cz-pill bg-cz-success-bg px-2 py-0.5 text-2xs text-cz-success">
              {t("auctions:bid.proxy.display", { amount: formatNumber(myProxy) })}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setProxyExpanded(true)} aria-label={t("auctions:bid.proxy.edit")}>
              {t("auctions:bid.proxy.editButton")}
            </Button>
            {/* #2719: fjern-kaldet har loading- og fejl-state. */}
            <Button variant="ghost" size="sm" onClick={handleRemoveProxy} disabled={proxyStatus === "loading"} aria-label={t("auctions:bid.proxy.remove")}>
              {proxyStatus === "loading" ? t("common:actions.loadingShort") : t("auctions:bid.proxy.removeButton")}
            </Button>
          </div>
        ) : (
          <Button variant="secondary" size="sm" className="w-full" onClick={() => setProxyExpanded(true)} aria-label={t("auctions:bid.proxy.set")}>
            {t("auctions:bid.proxy.buttonAdd")}
          </Button>
        )}
        {proxyStatus === "error" && proxyErrorText && <p className="text-2xs text-cz-danger">{proxyErrorText}</p>}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-cz border border-cz-border p-3">
      <div className="flex items-center gap-2">
        <AmountInput
          value={proxyInput}
          onValueChange={(v, meta) => setProxyInput(v ?? 0, meta)}
          showPreview={false}
          feedbackId={proxyFieldMessageId}
          onTextDiscarded={resetProxyText}
          placeholder={t("auctions:bid.proxy.placeholder")}
          aria-label={t("auctions:bid.proxy.inputAria")}
          wrapperClassName="min-w-0 flex-1"
          feedbackClassName="text-3xs text-cz-danger leading-tight"
          className="min-h-11 w-full rounded-cz border border-cz-border bg-cz-card px-3 py-2 font-mono text-sm pointer-coarse:text-base text-cz-1 focus:border-cz-accent focus:outline-hidden"
        />
        <Button
          variant="secondary" size="sm"
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={handleSaveProxy}
          disabled={proxyStatus === "loading"}
          {...proxyBlock.blockedProps}
          aria-label={t("auctions:bid.proxy.save")}
        >
          {proxyStatus === "loading" ? t("common:actions.loadingShort") : proxyStatus === "error" ? t("auctions:bid.buttonError") : proxyStatus === "saved" ? t("common:actions.success") : t("auctions:bid.proxy.saveButton")}
        </Button>
        <button type="button" onClick={() => setProxyExpanded(false)} aria-label={t("auctions:bid.proxy.cancel")} className="inline-flex h-11 w-11 items-center justify-center text-cz-3 hover:text-cz-1">
          <XIcon size={14} aria-hidden="true" />
        </button>
      </div>
      <BlockedNote id={proxyBlock.reasonId} pulseKey={proxyBlock.pulseKey} className="text-2xs">{proxyBlock.reason}</BlockedNote>
      <p className="text-2xs leading-snug text-cz-3">{t("auctions:bid.proxy.help")}</p>
      {proxyStatus === "error" && proxyErrorText && <p className="text-2xs text-cz-danger">{proxyErrorText}</p>}
    </div>
  );
}

// Bundarket (wireframe 02c punkt 6): højeste bud, dit bud, værdi, rating og
// potentiale, nyt bud med minimum, én gold-knap (Byd), Autobud og Åbn profil.
function AuctionSheet({ auction, ctx, onClose, covered = false, startWithProxy = false, startWithBid = false }) {
  const { t, i18n } = useTranslation(["auctions", "common", "riders"]);
  const typeLabel = useTypeColumnLabel();
  const { r, canBid, imWinning, isSeller, bidRoom, roomBlocked, paused } = auctionState(auction, ctx);
  const bidding = useRowBidding(auction, ctx, t);
  const { minBid, bidAmount, setBidAmount, bidStatus, errorText, warningText, bidBlock, bidFieldMessageId, resetBidText, handleBid, riderName } = bidding;
  const age = ageForSeason(r?.birthdate, ctx.seasonYear);
  const valueDelta = auction.current_bidder_id ? computeBidValueDelta(auction.current_price, r) : null;
  const canProxy = canBid && !roomBlocked;
  // Åbnet fra rækkens "+ Autobud": feltet står klar med det samme. Kun ved
  // åbning (ref pr. auktion); senere ændringer styrer spilleren selv.
  const proxyOpenedForRef = useRef(/** @type {string | null} */ (null));
  const { setProxyExpanded } = bidding;
  useEffect(() => {
    if (proxyOpenedForRef.current === auction.id) return;
    proxyOpenedForRef.current = auction.id;
    if (startWithProxy && canProxy) setProxyExpanded(true);
  }, [auction.id, startWithProxy, canProxy, setProxyExpanded]);
  // #8784: "Byd igen" i en push åbner kun budfeltet. Buddet afgives altid her.
  const bidFieldRef = useRef(/** @type {HTMLLabelElement | null} */ (null));
  useEffect(() => {
    if (startWithBid) bidFieldRef.current?.querySelector("input")?.focus();
  }, [auction.id, startWithBid]);
  return (
    <TableSheet open={!covered} onClose={onClose} title={riderName} closeLabel={t("auctions:sheet.close")}>
      <div data-testid="auction-sheet" className="flex flex-col gap-3">
        <p className="flex items-center justify-between gap-2 text-xs text-cz-3">
          <span className="flex items-center gap-2">
            {r?.nationality_code && <NationCell code={r.nationality_code} flagOnly />}
            {/* #9580: ukendt alder giver ingen "— år"; kun sælgeren står der. */}
            {age != null ? t("auctions:sheet.meta", { seller: getAuctionSellerLabel(auction), age }) : getAuctionSellerLabel(auction)}
          </span>
          <span className="flex items-center gap-1.5">
            <TimeLeft end={auction.calculated_end} status={auction.status} paused={paused} />
            {auction.status !== "completed" && !paused && auction.calculated_end && (
              <span className="whitespace-nowrap text-3xs text-cz-3">{endTimeLabel(auction.calculated_end, i18n.language)}</span>
            )}
            {/* Ønskelisten var på telefonens kort før #9011; den bor nu her. */}
            {r?.id && ctx.toggleWatchlist && (
              <WatchlistStar active={ctx.watchlist?.has(r.id)} onToggle={() => ctx.toggleWatchlist(r.id)} />
            )}
          </span>
        </p>
        {/* Auktionens og rytterens mærker (ungdom, flash, forlænget, U25, pension …). */}
        <p className="text-3xs uppercase tracking-[.04em] text-cz-3 empty:hidden">
          <AuctionBadges auction={auction} ctx={ctx} isRecommended={false} t={t} />
        </p>
        <dl className="border-y border-cz-border py-1">
          <SheetFact label={t("auctions:table.highestBid")}>
            {/* Kontrol 18/12: en afsluttet auktion uden bud har intet højeste bud, kun en udbudspris; linjen under siger det. */}
            {auction.status === "completed" && !getFinishedAuctionWinner(auction).id ? null : formatCz(auction.current_price ?? 0)}
            <AuctionStatusLine auction={auction} myTeamId={ctx.myTeamId} t={t} className="text-2xs" />
          </SheetFact>
          {auction.myHighestBid ? (
            <SheetFact label={t("auctions:sheet.yourBid")}>{formatCz(auction.myHighestBid)}</SheetFact>
          ) : null}
          <SheetFact label={t("auctions:table.value")}>
            {formatCz(getRiderMarketValue(r))}
            <ValueDeltaBadge valueDelta={valueDelta} ns="auctions" className="ms-1 text-2xs" />
          </SheetFact>
          <SheetFact label={t("auctions:table.salary")}>
            {formatCz(getRiderSalary(r, seasonNumberFromReferenceYear(ctx.seasonYear)))}
            {r?.contract_end_season && !isSalaryEstimate(r, seasonNumberFromReferenceYear(ctx.seasonYear)) ? (
              <span className="ms-1 text-2xs text-cz-3">{t("auctions:card.contractExpires", { season: r.contract_end_season })}</span>
            ) : null}
          </SheetFact>
          {r?.primary_type && (
            <SheetFact label={typeLabel}>
              <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} />
            </SheetFact>
          )}
          {riderReputationValue(r, ctx.reputationOn) != null && (
            <SheetFact label={t(ctx.reputationOn ? "auctions:table.reputation" : "auctions:table.popularity")}>
              {Math.round(riderReputationValue(r, ctx.reputationOn))}
              {ctx.reputationOn && riderReputationBandKey(r, ctx.reputationOn) ? (
                <span className="ms-1 text-2xs text-cz-3">{t(riderReputationBandKey(r, ctx.reputationOn))}</span>
              ) : null}
            </SheetFact>
          )}
          <SheetFact label={t("riders:table.rating")}><RatingPlate rider={r} withRole roleVariant="full" /></SheetFact>
          <SheetFact label={t("auctions:table.potential")}><PotentialCell rider={r} scouting={ctx.scouting} /></SheetFact>
          <SheetFact label={t("auctions:sheet.strongestAbilities")}><TopAbilities rider={r} /></SheetFact>
        </dl>
        {canBid ? (
          roomBlocked ? (
            <BidRoomBlockNotice reason={bidRoom.reason} squad={bidRoom.academySquad} max={bidRoom.academyMax} t={t} />
          ) : (
            <div className="flex flex-col gap-2">
              <label ref={bidFieldRef} className="flex flex-col gap-1 text-xs text-cz-2">
                {t("auctions:sheet.newBid", { amount: formatNumber(minBid) })}
                <AmountInput
                  value={bidAmount}
                  onValueChange={(v, meta) => setBidAmount(v ?? 0, meta)}
                  feedbackId={bidFieldMessageId}
                onTextDiscarded={resetBidText}
                  data-testid="auction-sheet-bid-input"
                  wrapperClassName="min-w-0"
                  feedbackClassName="text-2xs text-cz-danger"
                  className="min-h-11 w-full rounded-cz border border-cz-border bg-cz-card px-3 py-2 font-mono text-sm pointer-coarse:text-base text-cz-1 focus:border-cz-accent focus:outline-hidden"
                />
              </label>
              <Button
                variant="primary"
                // En spærret knap er nedtonet som i tabelrækken og på ryttersiden.
                className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                data-testid="auction-sheet-bid"
                onClick={handleBid}
                loading={bidStatus === "loading"}
                disabled={bidStatus === "loading"}
                {...bidBlock.blockedProps}
              >
                {bidStatus === "error" ? t("auctions:bid.buttonError") :
                  bidStatus === "success" ? t("common:actions.success") :
                  imWinning ? t("auctions:bid.buttonRaise") : t("auctions:bid.buttonPlace")}
              </Button>
              <BlockedNote id={bidBlock.reasonId} pulseKey={bidBlock.pulseKey} className="text-2xs">{bidBlock.reason}</BlockedNote>
              {bidStatus === "error" && errorText && <p className="text-2xs text-cz-danger">{errorText}</p>}
              {warningText && <p className="text-2xs text-cz-warning">{warningText}</p>}
              {/* Ejer 4/12: autobud skal være let at sætte, så det står lige
                  under Byd i fuld bredde (ikke gemt ved siden af Åbn profil). */}
              <div data-testid="auction-sheet-proxy">
                <ProxyControls bidding={bidding} t={t} />
              </div>
            </div>
          )
        ) : (
          // #8784: en afsluttet auktion har intet budfelt og heller ingen tom streg.
          // #9580: din egen rytter uden budfelt viser heller ingen streg; arket slutter bare.
          isSeller ? <p className="text-xs text-cz-3">{t("auctions:bid.sellerLabel")}</p>
            : paused ? <AuctionPauseNotice change={ctx.seasonChange} /> : null
        )}
        {r?.id && (
          <Link to={`/riders/${r.id}`} className={`${buttonClass({ variant: "secondary", size: "sm" })} w-full justify-center`} data-testid="auction-open-profile">
            {t("auctions:sheet.openProfile")}
          </Link>
        )}
      </div>
    </TableSheet>
  );
}


// Et boolsk visningsvalg, der huskes i localStorage (privacy mode: kun i sessionen).
function useStoredFlag(key) {
  const [value, setValue] = useState(() => typeof window !== "undefined" && localStorage.getItem(key) === "1");
  useEffect(() => {
    if (typeof window === "undefined") return;
    try { localStorage.setItem(key, value ? "1" : "0"); } catch { /* privacy mode */ }
  }, [key, value]);
  return /** @type {const} */ ([value, setValue]);
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function AuctionsPage() {
  const { t, i18n } = useTranslation(["auctions", "common", "finance", "riders"]);
  const marketBalance = useMarketBalance();
  const seasonChange = useAuctionSeasonChange(); // #8875
  const reputationOn = useRiderReputation();
  const auctionsTourSteps = useMemo(() => getAuctionsTourSteps(t), [t]);
  // #1162: hoisted hertil (fra AuctionsContent) så rider-listen kan dekoreres med
  // estimat-midtpunkter (_scoutMid) til klient-side potentiale-sortering.
  const scouting = useScouting();
  // #3071: sæson-referenceår til alders-visning/badges (se riderAge.js).
  const seasonYear = useActiveSeasonYear();
  const { auctions, myTeamId, userId, watchlist, myBalance, currentRiderCount, academySquadCounts, loading, loadError, loadAll, request: apiFetch, getHeaders, setWatchlist, saveWatchlist, recentBids, teamNamesById, moneyPending, recovering, realtime } = useAuctionData();
  const hideSavedFilters = useHideSavedFilters(myTeamId); // #6584
  // #1351: lokaliseret feedback når en optimistisk watchlist-toggle rulles tilbage
  // efter en fejlet Supabase-write. { text } | null, auto-dismisses.
  const [watchlistError, setWatchlistError] = useState(null);
  // #1777: aktiv fane lever i URL'en (?tab=) — browser-back fra en rytter-profil
  // genskaber da den fane manageren stod på i stedet for altid at falde tilbage
  // til "Min situation". Default-fanen udelader param'en (ren /auctions-URL).
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const filter = VALID_FILTERS.includes(tabParam) ? tabParam : DEFAULT_FILTER;
  function setFilter(key) {
    setSearchParams(key === DEFAULT_FILTER ? {} : { tab: key }, { replace: true });
  }
  // #1569: ny spiller har ALTID en tom "Min situation" (ingen førende/overbudte/
  // solgte auktioner), så fladen åbnede på en tom fane og lignede et dødt marked.
  // Når data er loadet og situationen er tom, defaulter vi ÉN gang til 'all'-fanen
  // med de faktiske auktioner. Ref'en sikrer at vi kun gør det én gang (og aldrig
  // kæmper mod et bevidst fane-valg manageren selv tager bagefter).
  const didDefaultFilterRef = useRef(false);
  const [filterPicked, setFilterPicked] = useState(false);
  const [resolvedDefaultFilter, setResolvedDefaultFilter] = useState(/** @type {string | null} */ (null));
  function pickFilter(key) {
    setFilterPicked(true);
    didDefaultFilterRef.current = true; // manuelt valg → stop auto-default
    setFilter(key);
  }
  // Ønskeliste-filter — toggle der viser kun auktioner på ryttere i manager's wishlist.
  // Kombineres oven på den aktive filter-tab (my-situation/all/other).
  const [wishlistOnly, setWishlistOnly] = useState(
    () => typeof window !== "undefined" && localStorage.getItem("cz-auctions-wishlist-only") === "1",
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem("cz-auctions-wishlist-only", wishlistOnly ? "1" : "0");
    } catch {
      // localStorage kan være disabled (privacy mode); accepter tab af persistens
    }
  }, [wishlistOnly]);

  // #9011 (wireframe 02c): "Mine bud" og "Skjul overbudte" er chips. Skjul
  // overbudte afløser #4262's skjul-pr.-auktion: REN VISNING, buddet staar og
  // auktionen loeber videre. Begge huskes i localStorage.
  const [myBidsOnly, setMyBidsOnly] = useStoredFlag("cz-auctions-my-bids-only");
  const [hideOutbid, setHideOutbid] = useStoredFlag("cz-auctions-hide-outbid");
  const isMobile = useIsMobileViewport();
  const [sheetAuctionId, setSheetAuctionId] = useState(/** @type {string | null} */ (null));
  // Ejer 4/12: "+ Autobud" i rækken åbner arket med autobud-feltet klar.
  const [sheetProxy, setSheetProxy] = useState(false);
  const [sheetBid, setSheetBid] = useState(false);
  const openAuctionSheet = (/** @type {string} */ id, proxy = false, bid = false) => { setSheetProxy(proxy); setSheetBid(bid); setSheetAuctionId(id); };
  // #8784: en push åbner netop sin auktion (?auction=…), også når den er afsluttet.
  const finishedAuction = useAuctionDeepLink({ auctions, loading, openId: sheetAuctionId, onOpen: (id, bid) => openAuctionSheet(id, false, bid) });
  // "Live bud"-feed kan slås fra (#1510406001751363584) — default synligt, husket i localStorage.
  const [showFeed, setShowFeed] = useState(
    () => typeof window === "undefined" || localStorage.getItem("cz-auctions-show-feed") !== "0",
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem("cz-auctions-show-feed", showFeed ? "1" : "0");
    } catch {
      // localStorage kan være disabled (privacy mode); accepter tab af persistens
    }
  }, [showFeed]);
  // Ejer 23/12 (#9329): i den nye tabel er feltet lukket fra start, når skærmen er for smal til
  // hele tabellen ved siden af. Åbner spilleren det med knappen, huskes det på enheden for sig.
  const [showFeedBeside, setShowFeedBeside] = useState(readFeedBeside);
  const roomForFeed = useMediaQuery(ROOM_FOR_FEED);
  const [celebration, setCelebration] = useState(null);
  // #1569: når data er loadet, default ÉN gang til 'all' hvis manageren ingen
  // situation har (typisk ny spiller). Bruger samme situations-diskriminator som
  // render-koden nedenfor, så fanen vi åbner matcher den faktiske mySituationCount.
  useEffect(() => {
    // #1777: spring auto-default over hvis manageren selv har deep-linket/back-
    // navigeret til en fane (?tab= i URL'en), så vi ikke overskriver det valg.
    if (loading || didDefaultFilterRef.current || tabParam) return;
    const mySituation = auctions.some(a => {
      if (isManagerSeller(a, myTeamId)) return true; // sælger
      const leaderId = getAuctionLeaderId(a);
      if (leaderId === myTeamId) return true;         // fører
      if (a.myHighestBid && leaderId !== null && leaderId !== myTeamId) return true; // overbudt
      return false;
    });
    setResolvedDefaultFilter(!mySituation && filter === "my-situation" ? "all" : filter);
    didDefaultFilterRef.current = true; // Auto-default only once; manual choices win.
    if (!mySituation && filter === "my-situation") setFilter("all");
  }, [loading, auctions, myTeamId, filter, tabParam]); // eslint-disable-line react-hooks/exhaustive-deps -- setFilter er en lokal funktion, ikke en useState-setter; effekten er én-skuds via didDefaultFilterRef
  // Stats toggle (persisted i localStorage) — #2464: nøgle-evner synlige som
  // default (se AUCTION_DEFAULT_VISIBLE_STATS); samme opt-out-mønster som
  // RidersPage (#1006), hvor man klikker stats FRA i stedet for TIL.
  const deviceStats = useStatsToggle({
    storageKey: AUCTION_LEGACY_VISIBLE_STATS_KEY,
    defaultVisible: AUCTION_DEFAULT_VISIBLE_STATS,
  });
  // #9329 (TASTE P25): bag kontakten vælger motoren tabellen, og kolonnearket
  // dækker alle kolonner. Valget gemmes på kontoen; det gamle valg på enheden
  // (kun evnerne) er startpunktet, så ingen mister det.
  const tableEngine = auctionTableEngine(useTableEngine("auctions"), isMobile);
  const feedSqueezes = tableEngine.standard && !isMobile && !roomForFeed;
  const feedVisible = feedSqueezes ? showFeedBeside : showFeed;
  const { visibleStats, toggleStat, showAll, hideAll } = deviceStats;
  const { t: tCommon } = useTranslation("common");
  const { t: tRider } = useTranslation("rider");
  const { t: tTypes } = useTranslation("riderTypes");
  // Bag kontakten findes alle 15 evnekolonner; TanStacks kolonnesynlighed skjuler de fravalgte.
  const abilityColumns = useAbilityColumns(tableEngine.standard ? ALL_STATS : visibleStats, { read: (a) => a?.rider });
  // Bekræftelses-dialog for bud (auktionsbud, autobud-loft) — { mode, riderName, amount, onConfirm } | null
  const [bidConfirm, setBidConfirm] = useState(null);
  const [bidConfirmBusy, setBidConfirmBusy] = useState(false);
  // #194 race-confirm: { auctionId, newPrice, newMinBid } når server returnerer 409 price_changed
  const [raceConfirm, setRaceConfirm] = useState(null);
  // #9011: tabellen starter på "slutter først", som wireframet.
  const [auctionSort, setAuctionSort] = useState({ key: "calculated_end", dir: "asc" });
  // #8069 T10: manageren har ikke budt endnu → anbefalet raekke i listen (#3007)
  // og rundvisningen starter selv EN gang (i stedet for et banner over listen).
  const [needsFirstBid, setNeedsFirstBid] = useState(false);
  const [firstBidTourShown, setFirstBidTourShown] = useState(
    () => typeof window !== "undefined" && localStorage.getItem("cz-first-bid-shown") === "1",
  );
  // #196: realtime UX — recentBidEvents driver både ticker og sidebar-feed,
  // flashingAuctionIds driver pulse-animation, toasts vises ved overbud.
  const [recentBidEvents, setRecentBidEvents] = useState([]);
  const [flashingAuctionIds, setFlashingAuctionIds] = useState(() => new Set());
  const [toasts, setToasts] = useState([]);
  const [now, setNow] = useState(() => Date.now());

  // Refs så channel-callback kan se nyeste auctions/myTeamId uden at re-subscribe.
  // tRef tilføjet i Fase 3b så i18n-strings inde i channel-callback opdateres
  // uden at tear-down + recreate supabase-subscription ved language-skift.
  const myTeamIdRef = useRef(/** @type {string | null} */ (null));
  const tRef = useRef(t);
  useEffect(() => { myTeamIdRef.current = myTeamId; }, [myTeamId]);
  useEffect(() => { tRef.current = t; }, [t]);

  useEffect(() => { logEvent("auction_view"); }, []);

  // 1s tick: opdater "now" så ticker+sidebar relative-tid bevæger sig,
  // og prune events ældre end feed-vinduet ud af bufferen.
  useEffect(() => {
    const interval = setInterval(() => {
      const t = Date.now();
      setNow(t);
      setRecentBidEvents(prev => pruneStaleBidEvents(prev, t, BID_FEED_WINDOW_MS));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  function pushOverbidToast({ riderName, amount }) {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev, { id, riderName, amount }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 4000);
  }

  function dismissToast(id) {
    setToasts(prev => prev.filter(t => t.id !== id));
  }

  function flashAuctionPrice(auctionId) {
    setFlashingAuctionIds(prev => {
      const next = new Set(prev);
      next.add(auctionId);
      return next;
    });
    setTimeout(() => {
      setFlashingAuctionIds(prev => {
        const next = new Set(prev);
        next.delete(auctionId);
        return next;
      });
    }, 1500);
  }

  function handleSort(key) {
    // #1755: delt cyklus-logik for begge sort-domæner. current_price/calculated_end/
    // seller er AUKTIONS-niveau (bor på auktionen, ikke rytteren) og styres af
    // auctionSort; alt andet er rytter-niveau og styres af riderFilters. Begge bruger
    // nu samme klik-cyklus så retning + nøgle-skift opfører sig ens overalt.
    // #3067: seller tilføjet — "Sælger"-headeren var før en almindelig <th> midt i
    // rækken af sorterbare headers (samme TH_BASE-typografi), uden onSort. Det gav
    // 12 rage clicks i Clarity (spillerne prøvede at sortere på sælger som de andre
    // kolonner). Sorterer på getAuctionSellerLabel (samme tekst som cellen viser).
    if (key === "current_price" || key === "calculated_end" || key === "seller" || key === "bidStatus") {
      setAuctionSort(s => {
        const next = cycleSortState({ sort: s.key, dir: s.dir }, key);
        return { key: next.sort, dir: next.dir };
      });
    } else {
      const next = cycleSortState(
        { sort: riderFilters.filters.sort, dir: riderFilters.filters.sort_dir },
        key,
      );
      riderFilters.onChange("sort", next.sort);
      riderFilters.onChange("sort_dir", next.dir);
      setAuctionSort({ key: null, dir: "desc" });
    }
  }

  function activeSortDir(key) {
    if (key === "current_price" || key === "calculated_end" || key === "seller" || key === "bidStatus") return auctionSort.dir;
    return riderFilters.filters.sort_dir;
  }

  // Onboarding v2 Slice 1b — har manageren afgivet sit foerste bud?
  useEffect(() => {
    async function checkFirstBid() {
      try {
        const headers = await getHeaders();
        const res = await apiFetch(`/api/me/onboarding-progress`, {
          headers,
        });
        if (!res.ok) return; // dækker også limited/unauthorized (begge sætter ok:false)
        const prog = res.data;
        const firstBid = prog.steps?.find(s => s.key === "first_bid_placed");
        if (firstBid && !firstBid.done) setNeedsFirstBid(true);
      } catch {
        // best-effort — banneret skjult ved fejl
      }
    }
    checkFirstBid();
  }, [apiFetch, getHeaders]);

  // #8069 T10: rundvisningen starter EN gang, naar der er auktioner at pege paa
  // (ellers viser turen kun sin "target ikke fundet"-boks). Codex-review #8316:
  // "Min situation" kan vaere tom, selv om markedet har auktioner. Derfor ventes
  // der, til bud-feltet (rundvisningens trin 2) faktisk staar paa siden; foer det
  // bruges hverken rundvisningen eller noeglen op.
  useEffect(() => {
    if (!needsFirstBid || firstBidTourShown || auctions.length === 0) return;
    if (typeof document === "undefined" || !document.querySelector("[data-tour='auctions-bid-input']")) return;
    try { localStorage.setItem("cz-first-bid-shown", "1"); } catch { /* private browsing */ }
    setFirstBidTourShown(true);
    startTour("auctions");
  }, [needsFirstBid, firstBidTourShown, auctions, filter, wishlistOnly]);

  // #3007: kun beregnet mens manageren ikke har afgivet sit foerste bud (har ikke
  // budt endnu) — ingen grund til at gennemløbe auktionslisten hvert sekund
  // for etablerede managere. Se frontend/src/lib/firstBidRecommendation.js
  // for hvorfor "billigste med tid tilbage" er heuristikken.
  const firstBidRecommendation = useMemo(
    () => (needsFirstBid ? pickFirstBidRecommendation(auctions, { myTeamId, now }) : null),
    [needsFirstBid, auctions, myTeamId, now],
  );
  // #3007 målbarhed: log ÉN gang pr. besøg at en anbefaling faktisk kunne vises
  // (ikke hvert sekund `now` tikker, som ville oversvømme player_events).
  const loggedRecommendationShownRef = useRef(false);
  const loggedRecommendationClickedRef = useRef(false);
  useEffect(() => {
    if (firstBidRecommendation && !loggedRecommendationShownRef.current) {
      loggedRecommendationShownRef.current = true;
      logEvent("onboarding_first_bid_recommendation_shown");
    }
  }, [firstBidRecommendation]);


  useEffect(() => {
    if (!recentBids.length) return;
    setRecentBidEvents(previous => {
      const known = new Set(previous.map(event => event.id));
      const backfilled = recentBids.filter(bid => !known.has(bid.id)).map(bid => ({
        id: bid.id, auction_id: bid.auction_id, team_id: bid.team_id, amount: bid.amount, ts: Date.parse(bid.bid_time ?? ""),
      }));
      return pruneStaleBidEvents([...backfilled, ...previous], Date.now(), BID_FEED_WINDOW_MS);
    });
  }, [recentBids]);
  useAuctionEvents(realtime, (updated, previous) => {
    const myTeam = myTeamIdRef.current;
    if (!previous) return;
    if (myTeam && (getAuctionLeaderId(previous) === myTeam || getAuctionLeaderId(updated) === myTeam || previous.myProxyMax)) {
      refreshMarketBalance();
    }
    if (shouldFlashPrice(previous, updated)) flashAuctionPrice(updated.id);
    if (isOverbidEvent(previous, updated, myTeam)) {
      const rider = previous.rider;
      pushOverbidToast({
        riderName: rider ? `${rider.firstname} ${rider.lastname}` : tRef.current("auctions:fallback.rider"),
        amount: updated.current_price,
      });
    }
    if (updated.status === "completed" && previous.status !== "completed" && getAuctionLeaderId({ ...previous, ...updated }) === myTeam) {
      setCelebration({ title: tRef.current("auctions:celebration.title"), subtitle: tRef.current("auctions:celebration.subtitle"), amount: updated.current_price });
    }
  }, bid => {
    const timestamp = Date.now();
    setRecentBidEvents(previous => pruneStaleBidEvents([...previous, {
      id: bid.id, auction_id: bid.auction_id, team_id: bid.team_id, amount: bid.amount, ts: Date.parse(bid.bid_time ?? ""),
    }], timestamp, BID_FEED_WINDOW_MS));
  });

  async function handleBid(auctionId, amount, { skipExpectedPrice = false } = {}) {
    const headers = await getHeaders();

    const auction = auctions.find(a => a.id === auctionId);
    const body = { amount };
    if (!skipExpectedPrice && auction) {
      // #194 race-guard: send sidste pris vi så, så server kan returnere 409 hvis stale
      body.expected_current_price = auction.current_price;
    }
    // #5242: apiFetch — en byge af hurtige bud-klik mod SAMME auktion sætter et
    // Retry-After-vindue i stedet for at hamre bid-endpointet igen og igen; et
    // 401 afleveres én gang til networkErrorGuards i stedet for at give en
    // forvirrende bidFailed-besked oven i login-redirectet.
    const res = await apiFetch(`/api/auctions/${auctionId}/bid`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    // #5242/#3619: apiFetch returnerer networkError i stedet for at kaste. Uden
    // dette kast rammer et tabt netværk `!res.ok` her og viser den generiske
    // resolveApiError-fallback i stedet for useAuctionBidding.handleBid's
    // "errors:generic.networkError" + reportActionFailure(reason:"network").
    if (res.networkError) throw res.error ?? new Error("Network request failed");
    if (res.status === 409) {
      const raceData = res.data || {};
      if (raceData.error === "price_changed") {
        setRaceConfirm({
          auctionId,
          newPrice: raceData.currentPrice,
          newMinBid: raceData.minimumBid,
        });
        loadAll();
        return { ok: false, race: true };
      }
    }
    if (res.ok) {
      refreshMarketBalance();
      apiFetch(`/api/achievements/check`, {
        method: "POST",
        headers,
        body: JSON.stringify({ context: "auction_bid", data: { amount } }),
      }).catch(() => {});
      loadAll();
      // #6590: tilbyd push i kontekst (kun auktion der slutter i dag, flag on). Lazy, fail-closed.
      import("../pwa/push/offerPushAfterBid.ts").then((m) => m.offerPushAfterBid(auction?.calculated_end)).catch(() => {});
      const okData = res.data || {};
      return { ok: true, warnings: okData.warnings || [] };
    }
    const data = res.data || {};
    return { ok: false, error: resolveApiError(data, t, t("auctions:error.bidFailed")) };
  }

  async function handleConfirmRaceBid() {
    if (!raceConfirm) return;
    const { auctionId, newMinBid } = raceConfirm;
    setRaceConfirm(null);
    await handleBid(auctionId, newMinBid, { skipExpectedPrice: true });
  }

  async function handleSetProxy(auctionId, maxAmount) {
    const headers = await getHeaders();

    const res = await apiFetch(`/api/auctions/${auctionId}/proxy`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ max_amount: maxAmount }),
    });
    if (res.networkError) throw res.error ?? new Error("Network request failed"); // #5242/#3619, se handleBid
    if (res.ok) { refreshMarketBalance(); loadAll(); return { ok: true }; }
    const data = res.data || {};
    return { ok: false, error: resolveApiError(data, t, t("auctions:error.proxyFailed")) };
  }

  // #2719: returnerer nu { ok } så useAuctionBidding kan vise fejl + rapportere.
  // Tidligere blev responsen kastet væk: en fejlet DELETE så præcis ud som en
  // succes indtil næste reload, hvor autobud-badget dukkede op igen.
  async function handleRemoveProxy(auctionId) {
    const headers = await getHeaders();

    const res = await apiFetch(`/api/auctions/${auctionId}/proxy`, {
      method: "DELETE",
      headers,
    });
    if (res.networkError) throw res.error ?? new Error("Network request failed"); // #5242/#3619, se handleBid
    if (res.ok) { refreshMarketBalance(); loadAll(); return { ok: true }; }
    const data = res.data || {};
    return { ok: false, error: resolveApiError(data, t, t("auctions:error.proxyRemoveFailed")) };
  }

  function showWatchlistError() {
    setWatchlistError({ text: t("auctions:watchlist.toggleFailed") });
    setTimeout(() => setWatchlistError(null), 4000);
  }

  // #1351: optimistisk toggle der ruller tilbage hvis Supabase-write fejler.
  // Tidligere ignorerede vi insert/delete-error → stjernen blev hængende i
  // forkert state indtil reload. Nu genskabes forrige state + lokaliseret feedback.
  async function toggleWatchlist(riderId) {
    if (!userId) return;
    const inList = watchlist.has(riderId);
    // Optimistic update — UI flipper med det samme
    setWatchlist(prev => {
      const next = new Set(prev);
      if (inList) next.delete(riderId); else next.add(riderId);
      return next;
    });

    function rollback() {
      setWatchlist(prev => {
        const next = new Set(prev);
        // Genskab den FORRIGE tilstand uafhængigt af eventuelle mellemliggende toggles.
        if (inList) next.add(riderId); else next.delete(riderId);
        return next;
      });
      showWatchlistError();
    }

    try {
      await saveWatchlist(riderId, inList);
    } catch {
      // Netværks-/uventet fejl — behandl som fejlet write.
      rollback();
    }
  }

  function requestBidConfirm(payload) {
    setBidConfirm(payload);
  }

  async function handleBidConfirm() {
    if (!bidConfirm?.onConfirm) { setBidConfirm(null); return; }
    setBidConfirmBusy(true);
    try {
      await bidConfirm.onConfirm();
    } finally {
      setBidConfirmBusy(false);
      setBidConfirm(null);
    }
  }

  // #9329: Bedste rolle nu sorteres efter det viste ord, som på Mit hold (#9447).
  const auctionRiders = auctions.map(a => a.rider).filter(Boolean);
  const bestRoleWord = r => {
    const { role } = riderBestRole(r);
    return role ? tTypes(`types.${role}`) : null;
  };
  const roleRanks = bestRoleRanks(auctionRiders.map(bestRoleWord), i18n.language);
  const riderFilters = useClientRiderFilters(
    auctionRiders
      // _scoutMid (#1162) + _ovr (#2464): dekorationer så klient-side sortering
      // virker på potentiale- og OVR-kolonnerne via den generiske numeriske gren.
      .map(r => ({
        ...r,
        _scoutMid: scoutSortValue(scouting.estimateFor(r.id)),
        _ovr: riderOverallRating(r),
        _bestRoleRank: roleRanks.get(bestRoleWord(r) ?? "") ?? null,
      })),
    seasonYear,
  );
  const filteredRiderOrder = new Map(riderFilters.filtered.map((r, i) => [r.id, i]));

  const winningAuctions  = auctions.filter(a => getAuctionLeaderId(a) === myTeamId);
  // #44: worst-case reservation — delt klient-spejl af backendens commitment-
  // formel (auctionLogic.js / auctionRules.js). Reserveret staar i sidehovedets
  // meta-linje (#4628); selve bid-gaten beregner pr.-auktion-available i
  // useAuctionBidding (#1184).
  const reservedBalance = recovering ? null : computeWorstCaseReservation(auctions, myTeamId);
  const incomingCount    = winningAuctions.filter(a => a.rider?.team_id !== myTeamId).length;
  const outgoingCount    = auctions.filter(a => {
    if (a.rider?.team_id !== myTeamId) return false;
    const leaderId = getAuctionLeaderId(a);
    return leaderId !== null && leaderId !== myTeamId;
  }).length;
  const projectedRiderCount = currentRiderCount !== null ? currentRiderCount + incomingCount - outgoingCount : null;

  // Min situation-buckets — ekskluder overlap (sælger med ingen bud kommer kun i "Sælger", ikke "Leder")
  const mySellingAuctions = auctions.filter(a => isManagerSeller(a, myTeamId));
  const myLeadingAuctions = auctions.filter(a =>
    getAuctionLeaderId(a) === myTeamId && !isManagerSeller(a, myTeamId)
  );
  // #vk-auction-signals: samme diskriminator som rad-/kort-chippen (isOverbidForMe,
  // auctionLogic.js) — én kilde til sandhed for "Min situation"-tælleren og den
  // vedvarende overbudt-markering, så de aldrig kan komme ud af trit.
  const myOverbidAuctions = auctions.filter(a => isOverbidForMe(a, myTeamId));
  const mySituationIds = new Set([
    ...myLeadingAuctions.map(a => a.id),
    ...myOverbidAuctions.map(a => a.id),
    ...mySellingAuctions.map(a => a.id),
  ]);
  const mySituationCount = mySituationIds.size;
  // The existing no-involvement default must be visible in the first content
  // frame, including while its URL update is still pending. Manual/deep links win.
  const displayFilter = !loading && !tabParam && !filterPicked && filter === "my-situation"
    ? resolvedDefaultFilter ?? (mySituationCount === 0 ? "all" : "my-situation") : filter;
  const otherManagerCount = auctions.filter(a => a.rider?.team_id && a.rider.team_id !== myTeamId).length;

  function passesAuctionPriceFilter(a) {
    const price = a.current_price || 0;
    // #3495: parseInt("150.000") → 150 ramte filter-feltet ligesom bud-felterne.
    const minP = parseAmountInput(riderFilters.filters.min_auction_price);
    const maxP = parseAmountInput(riderFilters.filters.max_auction_price);
    if (minP.valid && price < minP.value) return false;
    if (maxP.valid && price > maxP.value) return false;
    return true;
  }

  function passesWishlistFilter(a) {
    if (!wishlistOnly) return true;
    return Boolean(a.rider?.id && watchlist.has(a.rider.id));
  }

  // #248: sortér efter rytter-filterets rækkefølge (evne/stat/navn/løn/potentiale).
  // Genbruges af både hoved-listen og "Min situation"-bucketsene, så evne-kolonner
  // også sorterer i de tre bucket-sektioner — ikke kun current_price/calculated_end,
  // som applyAuctionSort håndterer inde i AuctionList.
  const sortByRiderOrder = list => list.sort((a, b) => {
    const ai = a.rider ? (filteredRiderOrder.get(a.rider.id) ?? Infinity) : Infinity;
    const bi = b.rider ? (filteredRiderOrder.get(b.rider.id) ?? Infinity) : Infinity;
    return ai - bi;
  });

  const filtered = sortByRiderOrder(
    auctions.filter(a => {
      if (a.rider && !filteredRiderOrder.has(a.rider.id)) return false;
      if (!passesAuctionPriceFilter(a)) return false;
      if (!passesWishlistFilter(a)) return false;
      // #9011: chips "Mine bud" (auktioner jeg har budt paa) og "Skjul overbudte".
      if (myBidsOnly && !(a.myHighestBid || getAuctionLeaderId(a) === myTeamId)) return false;
      if (hideOutbid && isOverbidForMe(a, myTeamId)) return false;
      if (displayFilter === "my-situation") return mySituationIds.has(a.id);
      if (displayFilter === "other")        return a.rider?.team_id && a.rider.team_id !== myTeamId;
      return true;
    })
  );
  const tableRows = applyAuctionSort(filtered, {
    ...auctionSort,
    locale: i18n.language,
    statusLabel: (a) => bidStatusLabel(a, myTeamId, t),
  });
  const tableSort = auctionSort.key || riderFilters.filters.sort;
  const recommendedAuctionId = firstBidRecommendation?.id ?? null;
  // #9081: anbefalingen er en markeret raekke ("First pick"), ikke laengere en
  // knap (#8316). "Brugt" = manageren aabner bud-arket paa netop den raekke.
  // Én gang pr. besoeg, samme takt som _shown, saa forholdet er selve maalingen.
  const openAuctionSheetTracked = (/** @type {string} */ id, proxy = false) => {
    if (id && id === recommendedAuctionId && !loggedRecommendationClickedRef.current) {
      loggedRecommendationClickedRef.current = true;
      logEvent("onboarding_first_bid_recommendation_clicked", { proxy: Boolean(proxy) });
    }
    openAuctionSheet(id, proxy);
  };
  const sheetAuction = sheetAuctionId ? auctions.find(a => a.id === sheetAuctionId) ?? finishedAuction : null;
  const bidCtx = {
    myTeamId, myBalance, reservedBalance, seniorCount: currentRiderCount, seniorLeads: myLeadingAuctions.filter(holdsSeniorSeat).length, academySquadCounts, seasonYear, scouting,
    handleBid, handleSetProxy, handleRemoveProxy, requestBidConfirm,
    watchlist, toggleWatchlist, reputationOn, seasonChange,
  };
  const [phoneActionKey, setPhoneActionKey] = useState(AUCTION_PHONE_DEFAULTS.at(-1));
  const auctionColumns = buildAuctionColumns({
    phoneActionKey,
    t, tTypes, ctx: bidCtx, isMobile, standard: tableEngine.standard, watchlist, toggleWatchlist, abilityColumns,
    firstAuctionId: tableRows[0]?.id ?? null, recommendedAuctionId, flashingAuctionIds,
    onOpenSheet: openAuctionSheetTracked,
  });

  const FILTER_TABS = [
    { key: "my-situation", label: t("auctions:filter.mySituation", { count: mySituationCount }) },
    { key: "all",          label: t("auctions:filter.all", { count: auctions.length }) },
    { key: "other",        label: t("auctions:filter.otherManagers", { count: otherManagerCount }) },
  ];

  // #196: feed-events filtreres til auktioner manageren deltager i, og
  // auctionsById giver sidebar adgang til rytter-navn pr. event.
  const myParticipatingAuctionIds = getMyParticipatingAuctionIds(auctions);
  const feedEvents = filterBidEventsForFeed(recentBidEvents, myParticipatingAuctionIds);
  const auctionsById = auctions.reduce((acc, a) => { acc[a.id] = a; return acc; }, {});
  const tickerCount = recentBidEvents.length;

  return (
    // #2849 bølge 1: ÉN container-ramme om hele siden (T2, cap 1600px) —
    // erstatter det tidligere miks af max-w-full + spredte max-w-[1600px].
    <div className="max-w-[1600px] mx-auto">
      {/* #9011: arket portales til body med samme z-modal som bekraeftelserne.
          Mens bud-bekraeftelsen eller pris-ændringen er aaben, skjules arket
          (budstaten bor i AuctionSheet og overlever), og det vender tilbage bagefter. */}
      {sheetAuction && (
        <AuctionSheet
          key={sheetAuction.id}
          auction={sheetAuction}
          ctx={bidCtx}
          covered={!!bidConfirm || !!raceConfirm}
          startWithProxy={sheetProxy}
          startWithBid={sheetBid}
          onClose={() => setSheetAuctionId(null)}
        />
      )}
      <OnboardingTour
        pageKey="auctions"
        steps={auctionsTourSteps}
        finishLink={{ to: "/dashboard", label: t("common:nav.item.dashboard") }}
      />
      <ConfettiModal
        show={!!celebration}
        onClose={() => setCelebration(null)}
        title={celebration?.title || ""}
        subtitle={celebration?.subtitle}
        amount={celebration?.amount}
      />
      <RacePriceModal
        show={!!raceConfirm}
        newPrice={raceConfirm?.newPrice ?? 0}
        newMinBid={raceConfirm?.newMinBid ?? 0}
        onCancel={() => setRaceConfirm(null)}
        onConfirm={handleConfirmRaceBid}
      />

      <BidConfirmModal
        show={!!bidConfirm}
        mode={bidConfirm?.mode}
        riderName={bidConfirm?.riderName}
        amount={bidConfirm?.amount}
        retirementTier={bidConfirm?.retirementTier}
        settlesAfterValueUpdate={bidConfirm?.settlesAfterValueUpdate}
        busy={bidConfirmBusy}
        onCancel={() => { if (!bidConfirmBusy) setBidConfirm(null); }}
        onConfirm={handleBidConfirm}
      />

      <OverbidToast toasts={toasts} onDismiss={dismissToast} />

      {/* #1351: feedback når en watchlist-toggle blev rullet tilbage. */}
      {watchlistError && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 px-4 py-3 rounded-cz text-sm border bg-cz-danger-bg text-cz-danger border-cz-danger/30">
          {watchlistError.text}
        </div>
      )}

      {/* #8357: reserve the two balance rows before the auction data arrives
          so the header actions do not move when the values replace the skeleton.
          Action-slotten holder de to tilladte quiet utility actions (live-feed
          + Historik, PAGE_TEMPLATES' header-kontrakt); "Aktiv (N)"-linket er
          vaek, fordi man staar paa den side, og tallet nu staar i "All (N)"-fanen.
          Ingen guld-tint paa knapperne: guld er rationeret til leder-markoerer
          og den aktive fanes underline. */}
      <PageHeader
        mobileActionsBelow
        title={t("auctions:page.title")}
        subtitle={
          <span className="block font-data tabular-nums text-cz-2">
            {(loading || myTeamId) && (
              <span className="block min-h-11">
                {!loading && !moneyPending && marketBalance && marketBalance.mode !== "pending" ? (
                  <>
                    <span className="block text-xl font-semibold text-cz-1">
                      {marketBalance.mode === "available"
                        ? t("finance:balance.available", { value: formatNumber(marketBalance.value) })
                        : <>{t("auctions:stats.balance")} {formatNumber(marketBalance.value)} CZ$</>}
                    </span>
                    {marketBalance.locked > 0 && (
                      <span className="block text-xs">
                        {t("finance:balance.lockedInBids", { value: formatNumber(marketBalance.locked) })}
                      </span>
                    )}
                  </>
                ) : <Skeleton className="block h-7 w-36" />}
              </span>
            )}
            {!loading && myTeamId && !moneyPending && (
              <>
                {currentRiderCount !== null && (
                  <>{t("auctions:stats.ridersNow")} {currentRiderCount} · </>
                )}
                {projectedRiderCount !== null && projectedRiderCount !== currentRiderCount && (
                  <>{t("auctions:stats.projection")} {projectedRiderCount} · </>
                )}
              </>
            )}
            {/* #196: aggregat-ticker — rolling vindue, opdateres live via channel + 1s tick. */}
            <span data-testid="auctions-ticker" aria-live="polite">
              {t("auctions:ticker.bidCount", { count: tickerCount })}
            </span>
          </span>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                // Ejer 4/12 (#9147 afv-20): måler om live-feedet bruges, før
                // standarden besluttes. Kun synlig/skjult, ingen persondata.
                logEvent("auctions_feed_toggled", { visible: !feedVisible });
                if (feedSqueezes) {
                  saveFeedBeside(!feedVisible);
                  setShowFeedBeside(!feedVisible);
                } else setShowFeed(v => !v);
              }}
              aria-pressed={feedVisible}
              title={feedVisible ? t("auctions:filter.feedTitleOn") : t("auctions:filter.feedTitleOff")}
              className={`${buttonClass({ variant: "secondary", size: "sm" })} ${feedVisible ? "border-cz-3 text-cz-1" : ""}`}>
              <EyeIcon size={14} aria-hidden="true" className="text-cz-3" />
              {t("auctions:filter.feedButton")}
            </button>
            <NavLink to="/auctions/history" className={buttonClass({ variant: "secondary", size: "sm" })}>
              {t("auctions:nav.history")}
            </NavLink>
          </>
        }
      />

      {seasonChange?.paused && <AuctionPauseNotice change={seasonChange} className="mb-3" />}

      {/* #4628: de tre visnings-filtre er nu kanoniske underline-Tabs
          (PAGE_TEMPLATES: "Tabs are underline-tabs, never buttons"), ikke seks
          guld-tintede knapper i en loesreven raekke. Guld staar kun paa den
          aktive fanes 2 px underline. */}
      <div data-tour="auctions-tabs">
        <Tabs value={displayFilter} onChange={pickFilter} className="mb-3">
          <TabList label={t("auctions:page.title")}>
            {FILTER_TABS.map(tab => (
              <Tab key={tab.key} value={tab.key} className="tabular-nums">{tab.label}</Tab>
            ))}
          </TabList>
        </Tabs>
      </div>

      {loading || !tableEngine.ready ? (
        <PageLoader label={t("auctions:page.loadingAria")} />
      ) : loadError ? (
        // #1350: terminal, retry-bar fejl — aldrig en evig spinner og aldrig en
        // tom-state der ligner "ingen aktive auktioner". Canonical ErrorState
        // inde i en Section (chrome renderer altid, kun body swapper).
        <Section>
          <ErrorState
            description={t("auctions:loadError.message")}
            action={<Button size="sm" variant="secondary" onClick={loadAll}>{t("auctions:loadError.retry")}</Button>}
          />
        </Section>
      ) : (
        <AuctionsContent
          tableEngine={tableEngine}
          setPhoneActionKey={setPhoneActionKey}
          filter={displayFilter}
          rows={tableRows}
          totalCount={auctions.length}
          wishlistOnly={wishlistOnly}
          myBidsOnly={myBidsOnly}
          hideOutbid={hideOutbid}
          columns={auctionColumns}
          sort={tableSort}
          sortDir={activeSortDir(tableSort)}
          onSort={handleSort}
          rowZone={displayFilter === "my-situation" ? (a) => (getAuctionLeaderId(a) === myTeamId ? "success" : isOverbidForMe(a, myTeamId) ? "danger" : null) : null}
          rowProps={(a) => ({
            "data-auction-row": a.id,
            className: a.id === recommendedAuctionId ? "outline-solid outline-1 -outline-offset-1 outline-cz-accent/40" : undefined,
          })}
          titleBar={(columnsControl) => (
            <RiderFilters
              layout="titleline"
              titlePage="auctions"
              filters={riderFilters.filters}
              onChange={riderFilters.onChange}
              onReset={riderFilters.onReset}
              showTeamFilter={false}
              nationalities={riderFilters.nationalities}
              showAuctionPriceFilter={true}
              barChoices={false}
              activeChips
              leadChoices={[{
                key: "list",
                only: "phone",
                ariaLabel: t("auctions:filter.listLabel"),
                value: wishlistOnly ? "wishlist" : "all",
                onChange: (e) => setWishlistOnly(e.target.value === "wishlist"),
                options: [
                  { value: "all", label: t("auctions:filter.listAll") },
                  { value: "wishlist", label: t("auctions:filter.wishlistButton") },
                ],
              }]}
              chips={[
                { key: "my-bids", label: t("auctions:filter.myBids"), pressed: myBidsOnly, onClick: () => setMyBidsOnly(v => !v), testId: "auction-chip-my-bids" },
                { key: "hide-outbid", label: t("auctions:filter.hideOutbid"), pressed: hideOutbid, onClick: () => setHideOutbid(v => !v), testId: "auction-chip-hide-outbid" },
              ]}
              trailing={
                <span className="flex items-center gap-1.5 max-sm:hidden">
                  {[
                    { key: "wishlist", label: t("auctions:filter.wishlistButton"), on: wishlistOnly, set: setWishlistOnly },
                    { key: "my-bids", label: t("auctions:filter.myBids"), on: myBidsOnly, set: setMyBidsOnly },
                    { key: "hide-outbid", label: t("auctions:filter.hideOutbid"), on: hideOutbid, set: setHideOutbid },
                  ].map(({ key, label, on, set }) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={on}
                      data-testid={`auction-toggle-${key}`}
                      onClick={() => set(v => !v)}
                      className={`whitespace-nowrap rounded-cz border px-2.5 py-1 text-xs transition-colors ${on ? "border-cz-3 bg-cz-subtle text-cz-1" : "border-cz-border text-cz-2 hover:text-cz-1"}`}
                    >
                      {label}
                    </button>
                  ))}
                </span>
              }
              // #6584: i Play-appen uden Pro findes knappen ikke, så den aldrig åbner et tomt ark.
              saved={hideSavedFilters ? null : {
                children: (
                  <SavedFilters
                    userId={userId}
                    teamId={myTeamId}
                    filters={riderFilters.filters}
                    defaults={DEFAULT_FILTERS}
                    onApply={(saved) => {
                      riderFilters.setFilters({ ...DEFAULT_FILTERS, ...saved });
                      // Codex #9147: et gemt filter med egen rytter-sortering skal
                      // bestemme rækkefølgen (som på main), ikke standarden Tid.
                      if (saved?.sort && saved.sort !== DEFAULT_FILTERS.sort) setAuctionSort({ key: null, dir: "desc" });
                    }}
                  />
                ),
              }}
              columnsControl={columnsControl ?? abilityColumnsControl({
                  visible: visibleStats,
                  toggle: toggleStat,
                  showAll,
                  hideAll,
                  tCommon,
                  tRider,
                })}
              sheetExtra={
                <AuctionMobileSortControl
                  standard={tableEngine.standard}
                  // #9329: telefonens sortering følger telefonens egne evner (valget på
                  // enheden), aldrig computerens kolonneark.
                  visibleStats={deviceStats.visibleStats}
                  activeSortDir={activeSortDir}
                  handleSort={handleSort}
                  riderFiltersSort={riderFilters.filters.sort}
                  auctionSort={auctionSort}
                  reputationOn={reputationOn}
                />
              }
            />
          )}
          feedEvents={feedEvents}
          auctionsById={auctionsById}
          myTeamId={myTeamId}
          now={now}
          showFeed={feedVisible}
          nameOnOneLine={feedSqueezes && !feedVisible}
          teamNamesById={teamNamesById}
          // #4628: tomme tilstande skal have en vej videre (TASTE fork 4).
          onClearWishlist={() => setWishlistOnly(false)}
          onClearChips={() => { setMyBidsOnly(false); setHideOutbid(false); }}
          onBrowseAll={() => pickFilter("all")}
        />
      )}

    </div>
  );
}

function applyAuctionSort(list, auctionSort) {
  if (!auctionSort.key) return list;
  // #3067: seller sorterer alfabetisk på samme tekst som Sælger-kolonnen viser
  // (getAuctionSellerLabel — holdnavn eller "AI"), ikke numerisk som de to andre
  // auktions-niveau-nøgler.
  if (auctionSort.key === "bidStatus") {
    const { statusLabel, dir } = auctionSort;
    return [...list].sort((a, b) => (dir === "desc" ? -1 : 1) * statusLabel(a).localeCompare(statusLabel(b), auctionSort.locale));
  }
  if (auctionSort.key === "seller") {
    return [...list].sort((a, b) => {
      const cmp = getAuctionSellerLabel(a).localeCompare(getAuctionSellerLabel(b), "da");
      return auctionSort.dir === "desc" ? -cmp : cmp;
    });
  }
  return [...list].sort((a, b) => {
    const av = auctionSort.key === "calculated_end"
      ? new Date(a.calculated_end).getTime()
      : (a.current_price || 0);
    const bv = auctionSort.key === "calculated_end"
      ? new Date(b.calculated_end).getTime()
      : (b.current_price || 0);
    return auctionSort.dir === "desc" ? bv - av : av - bv;
  });
}

function AuctionMobileSortControl({ standard, visibleStats, activeSortDir, handleSort, riderFiltersSort, auctionSort, reputationOn }) {
  const { t } = useTranslation("auctions");
  const typeLabel = useTypeColumnLabel(); // #5435
  const visibleStatsArr = STATS.filter(k => visibleStats?.has(k));
  const options = [
    { key: "firstname", label: t("table.rider") },
    { key: "calculated_end", label: t("table.timeLeft") },
    { key: "current_price", label: t("table.highestBid") },
    { key: "nationality_code", label: t("table.nation") },
    ...(standard ? [{ key: "bidStatus", label: t("table.status") }] : []),
    { key: "is_u25", label: t(standard ? "table.badges" : "table.status") },
    { key: "primary_type", label: typeLabel },
    { key: "birthdate", label: t("table.age") },
    { key: "salary", label: t("table.salary") },
    { key: "value", label: t("table.value") },
    { key: reputationOn ? "reputation" : "popularity", label: t(reputationOn ? "table.reputation" : "table.popularity") },
    { key: "_ovr", label: t("riders:table.rating") },
    ...(standard ? [{ key: "_bestRoleRank", label: t("riderTypes:bestRole.label") }] : []),
    { key: "_scoutMid", label: t("table.potential") },
    ...visibleStatsArr.map((key) => ({ key, label: t(`rider:racePreview.derived.${key}`) })),
  ];
  const currentKey = auctionSort.key || riderFiltersSort;
  const currentDir = activeSortDir(currentKey);
  const dirAria = currentDir === "desc" ? t("mobileSort.descAria") : t("mobileSort.ascAria");

  return (
    <div className="md:hidden flex items-end gap-2 mb-3">
      <label className="flex-1 min-w-0">
        {/* Ejer 4/12 (afv-14): samme overskrift som arkets andre felter. */}
        <span className={labelClass()}>{t("mobileSort.label")}</span>
        <Select size="sm" value={currentKey} onChange={(e) => handleSort(e.target.value)} className="w-full">
          {options.map(({ key, label }) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
      </label>
      <button
        type="button"
        onClick={() => handleSort(currentKey)}
        aria-label={dirAria}
        title={dirAria}
        className="shrink-0 flex items-center justify-center px-3 py-[7px] rounded-cz border border-cz-border
          bg-cz-subtle text-cz-2 hover:text-cz-1 transition-colors"
      >
        {currentDir === "desc"
          ? <ArrowDownIcon size={16} aria-hidden="true" />
          : <ArrowUpIcon size={16} aria-hidden="true" />}
      </button>
    </div>
  );
}

function bidStatusLabel(auction, myTeamId, t) {
  if (getAuctionLeaderId(auction) === myTeamId) return t("auctions:status.leading");
  if (isOverbidForMe(auction, myTeamId)) return t("auctions:status.outbid");
  return getAuctionLeaderName(auction) ?? (auction.current_bidder_id ? "" : t("auctions:leader.none"));
}

function buildAuctionColumns({ phoneActionKey, t, tTypes, ctx, isMobile, standard = false, watchlist, toggleWatchlist, abilityColumns, firstAuctionId, recommendedAuctionId, flashingAuctionIds, onOpenSheet }) {
  const riderNameOf = (a) => (a.rider ? `${a.rider.firstname} ${a.rider.lastname}` : t("auctions:fallback.rider"));
  const nameCell = (a, phone) => {
    const r = a.rider;
    return (
      <>
        {!standard && r?.id && !isMobile && <WatchlistStar active={watchlist?.has(r.id)} onToggle={() => toggleWatchlist(r.id)} />}
        <RiderNameCell
          id={r?.id}
          firstname={r?.firstname}
          lastname={r?.lastname}
          stopPropagation
          wrap={phone}
          nameOnly={standard && phone}
          twoLines={standard && !phone}
          className="text-cz-1 transition-colors hover:text-cz-accent-t"
        />
      </>
    );
  };
  const columns = [
    {
      key: "nation",
      header: <span className="sr-only">{t("auctions:table.nation")}</span>,
      mobileLabel: t("auctions:table.nation"),
      compact: true,
      mobileLead: true,
      render: (a) => <NationCell code={a.rider?.nationality_code} flagOnly />,
    },
    {
      key: "name",
      header: t("auctions:table.rider"),
      sticky: true,
      sortKey: "firstname",
      // Låst ejer-regel (17/11, gentaget 4/12): navnecellen viser KUN navnet.
      // Mærker står i Status-kolonnen (computer); status ved buddet (telefon).
      render: (a, _, view) => standard && view.form === "table"
        ? <span data-testid="auction-rider-name" className="leading-tight in-data-[table-text=small]:text-xs">{nameCell(a, false)}</span>
        : nameCell(a, standard || isMobile),
    },
    ...(standard ? [
      {
        key: "watch",
        header: <><span className="sr-only">{t("auctions:filter.wishlistButton")}</span><StarIcon size={14} aria-hidden="true" /></>,
        mobileLabel: t("auctions:filter.wishlistButton"),
        render: (a) => a.rider?.id && <WatchlistStar active={watchlist?.has(a.rider.id)} onToggle={() => toggleWatchlist(a.rider.id)} />,
      },
      {
        key: "highestBid",
        header: t("auctions:table.highestBid"),
        phoneHeader: t("auctions:table.bidTime"),
        sortKey: "current_price",
        numeric: true,
        // Ejer 23/12: pris, status og tid tilbage kan altid ses ved budfeltet, også når der rulles.
        keep: true,
        render: (a, _, { form }) => (
          <span className="inline-flex flex-col items-end whitespace-nowrap" title={bidDetailTitle(a, ctx.myTeamId, t)}>
            <span className={`font-data text-sm in-data-[table-text=small]:text-xs font-semibold tabular-nums text-cz-1 ${flashingAuctionIds.has(a.id) ? "cz-pulse-flash" : ""}`}>
              {formatNumber(a.current_price ?? 0)}
            </span>
            {form === "phone" && <>
              <BidStatusTag auction={a} myTeamId={ctx.myTeamId} t={t} mineOnly className="leading-none" />
              <span data-tour={a.id === firstAuctionId ? "auctions-countdown" : undefined}>
                <TimeLeft end={a.calculated_end} status={a.status} paused={ctx.seasonChange?.paused} />
              </span>
            </>}
          </span>
        ),
      },
      {
        key: "bidStatus",
        header: t("auctions:table.status"),
        sortKey: "bidStatus",
        keep: true,
        render: (a) => (
          <span className="inline-block text-3xs leading-tight" title={bidDetailTitle(a, ctx.myTeamId, t)}>
            <BidStatusTag auction={a} myTeamId={ctx.myTeamId} t={t} full />
          </span>
        ),
      },
      {
        key: "timeLeft",
        header: t("auctions:table.timeLeft"),
        sortKey: "calculated_end",
        numeric: true,
        keep: true,
        compact: true,
        desktopOnly: true,
        render: (a) => (
          <span data-tour={a.id === firstAuctionId ? "auctions-countdown" : undefined}>
            <TimeLeft end={a.calculated_end} status={a.status} paused={ctx.seasonChange?.paused} />
          </span>
        ),
      },
    ] : []),
    {
      key: "age",
      header: t("auctions:table.age"),
      sortKey: "birthdate",
      numeric: true,
      compact: true,
      mobilePinned: true,
      mobileOrder: -1,
      render: (a) => <span className="text-xs text-cz-2">{ageForSeason(a.rider?.birthdate, ctx.seasonYear) ?? "—"}</span>,
    },
    // afv-02 (ejer 4/12): mærkerne (U25, ungdom, flash, forlænget …) har deres
    // egen kolonne, som før #9011, så navnecellen og rækken holdes lave.
    {
      key: "status",
      header: t(standard ? "auctions:table.badges" : "auctions:table.status"),
      desktopOnly: true,
      compact: true,
      render: (a) => (
        <span className={`${standard ? "inline-block leading-tight" : "whitespace-nowrap"} text-3xs uppercase tracking-[.04em] text-cz-3`}>
          <AuctionBadges auction={a} ctx={ctx} isRecommended={a.id === recommendedAuctionId} t={t} twoLines={standard} />
        </span>
      ),
    },
    {
      key: "rating",
      header: t("riders:table.rating"),
      phoneHeader: `${t("riders:table.rating")} ${t("auctions:table.potential")}`,
      sortKey: "_ovr",
      numeric: true,
      compact: true,
      desktopOnly: true,
      render: (a, _, view) => standard && view.form === "phone"
        ? <RatingPotentialStack rider={a.rider} scouting={ctx.scouting} />
        : <RatingPlate rider={a.rider} withRole={!standard} />,
    },
    // Ejer 23/12: rollen har sin egen kolonne med hele ordet, som i rytterdatabasen.
    ...(standard ? [{
      key: "best_role",
      header: tTypes("bestRole.label"),
      sortKey: "_bestRoleRank",
      desktopOnly: true,
      render: (a) => {
        const { role } = riderBestRole(a.rider ?? {});
        return role
          ? <span className="inline-block text-xs leading-tight text-cz-2" title={tTypes("bestRole.title", { role: tTypes(`types.${role}`) })}><TwoLines text={tTypes(`types.${role}`)} /></span>
          : <span className="text-cz-3">—</span>;
      },
    }] : []),
    {
      key: "potential",
      header: t("auctions:table.potential"),
      sortKey: "_scoutMid",
      desktopOnly: true,
      render: (a) => <PotentialCell rider={a.rider} scouting={ctx.scouting} compact={standard && "row"} />,
    },
    {
      key: "ratingPotential",
      header: `${t("riders:table.rating")} / ${t("auctions:table.potential")}`,
      // tracking-normal: den bredeste overskrift afgør, om tabellen passer ved 375 px.
      mobileHeader: <span className="block text-right tracking-normal">{t("riders:table.rating")}<br />{t("auctions:table.potential")}</span>,
      mobileLabel: `${t("riders:table.rating")} / ${t("auctions:table.potential")}`,
      sortKey: "_ovr",
      numeric: true,
      mobileOnly: true,
      render: (a) => <RatingPotentialStack rider={a.rider} scouting={ctx.scouting} />,
    },
    {
      key: "value",
      header: t("auctions:table.value"),
      sortKey: "value",
      numeric: true,
      render: (a) => <span className={standard ? "text-cz-2 in-data-[table-text=small]:text-xs" : "text-cz-2"}>{amount(getRiderMarketValue(a.rider))}</span>,
    },
    {
      key: "salary",
      header: t("auctions:table.salary"),
      sortKey: "salary",
      numeric: true,
      render: (a) => <span className={standard ? "text-cz-2 in-data-[table-text=small]:text-xs" : "text-cz-2"}>{amount(getRiderSalary(a.rider, seasonNumberFromReferenceYear(ctx.seasonYear)))}</span>,
    },
    {
      key: "bidTime",
      header: t("auctions:table.bidTime"),
      mobileLabel: t("auctions:table.bidTime"),
      sortKey: "calculated_end",
      numeric: true,
      mobileOnly: true,
      render: (a) => (
        <span className="inline-flex flex-col items-end gap-0.5">
          {/* Navnecellen er kun navnet: Du fører / Overbudt står som tekst over
              buddet (ikke kun farve, WCAG 1.4.1). Føreren står i arket. */}
          <BidStatusTag auction={a} myTeamId={ctx.myTeamId} t={t} mineOnly className="leading-none" />
          <span
            className={`font-semibold ${getAuctionLeaderId(a) === ctx.myTeamId ? "text-cz-success" : isOverbidForMe(a, ctx.myTeamId) ? "text-cz-danger" : "text-cz-1"} ${flashingAuctionIds.has(a.id) ? "cz-pulse-flash" : ""}`}
            title={bidDetailTitle(a, ctx.myTeamId, t)}
          >
            {amount(a.current_price ?? 0)}
          </span>
          <span data-tour={a.id === firstAuctionId ? "auctions-countdown" : undefined}>
            <TimeLeft end={a.calculated_end} status={a.status} paused={ctx.seasonChange?.paused} />
          </span>
        </span>
      ),
    },
    // afv-15 (ejer 4/12): Sælger står lige før evnerne, som før #9011, så Værdi
    // står fremme og ikke under byd-blokken ved 1440.
    {
      key: "seller",
      header: t("auctions:table.seller"),
      sortKey: "seller",
      render: (a) => <span data-testid="auction-seller" className={`${standard ? "inline-block leading-tight text-xs" : "whitespace-nowrap text-xs"} text-cz-2`}>{standard ? <TwoLines text={getAuctionSellerLabel(a)} /> : getAuctionSellerLabel(a)}</span>,
    },
    ...abilityColumns,
    {
      key: "bid",
      header: t("auctions:table.bid"),
      desktopOnly: true,
      stickyEnd: true,
      // Bag kontakten sorteres bud og tid i deres egne kolonners overskrifter.
      // compact: sammen med bud og tid skal handlingen kunne stå ved 1440 px med live-feed.
      ...(standard ? { compact: true } : {
        renderHeader: ({ sort, sortDir, onSort }) => (
          <span className={BID_GRID}>
            <SortHeaderButton sortKey="current_price" label={t("auctions:table.highestBid")} sort={sort} sortDir={sortDir} onSort={onSort} />
            <SortHeaderButton sortKey="calculated_end" label={t("auctions:table.timeLeft")} sort={sort} sortDir={sortDir} onSort={onSort} />
            <span>{t("auctions:table.bid")}</span>
          </span>
        ),
      }),
      render: (a) => (
        <AuctionBidBlock
          auction={a}
          ctx={ctx}
          standard={standard}
          isFirst={a.id === firstAuctionId}
          isFlashing={flashingAuctionIds.has(a.id)}
          onOpenSheet={(proxy = false) => onOpenSheet(a.id, proxy)}
        />
      ),
    },
    {
      key: "action",
      header: <span className="sr-only">{t("auctions:table.bid")}</span>,
      mobileLabel: t("auctions:table.bid"),
      compact: true,
      mobileOnly: true,
      mobilePinned: true,
      mobileOrder: 99,
      render: (a) => (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={t("auctions:sheet.moreAria", { name: riderNameOf(a) })}
          data-testid={`auction-more-${a.id}`}
          data-tour={a.id === firstAuctionId ? "auctions-bid-input" : undefined}
          onClick={() => onOpenSheet(a.id)}
          className="relative -me-1.5 inline-flex h-11 w-8 items-center justify-center rounded-cz text-cz-2 transition-colors after:absolute after:inset-y-0 after:-inset-x-1.5 after:content-[''] hover:text-cz-1"
        >
          <MoreIcon size={18} aria-hidden="true" />
        </button>
      ),
    },
  ];
  if (!standard) return columns;

  // Keep the sheet action on the right even when phone columns are reordered or hidden.
  const more = columns.find(col => col.key === "action").render;
  return standardAuctionColumns(columns).map(col => {
    const render = col.render;
    if (!render) return col;
    if (col.key === "bid") return { ...col, render: (a, i, view) => view.form === "full" ? more(a) : render(a, i, view) };
    if (col.key !== phoneActionKey) return col;
    return {
      ...col,
      render: (a, i, view) => view.form === "phone" ? (
        <span className="inline-flex items-center gap-1">
          {render(a, i, view)}
          {more(a)}
        </span>
      ) : render(a, i, view),
    };
  });
}

// Så bred skal skærmen være, før hele tabellen kan ses med Live bud ved siden af.
const ROOM_FOR_FEED = "(min-width: 112.5rem)";
const FEED_BESIDE_KEY = "cz-auctions-show-feed-beside";

function readFeedBeside() {
  try {
    return localStorage.getItem(FEED_BESIDE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveFeedBeside(open) {
  try {
    localStorage.setItem(FEED_BESIDE_KEY, open ? "1" : "0");
  } catch {
    // localStorage kan være disabled (privacy mode); valget gælder så kun nu.
  }
}

// ── Indhold: tabel + live bud-feed ────────────────────────────────────────────
function AuctionsContent(props) {
  const { t } = useTranslation("auctions");
  const {
    tableEngine, setPhoneActionKey,
    filter, rows, totalCount, wishlistOnly, myBidsOnly, hideOutbid,
    columns, sort, sortDir, onSort, rowZone, rowProps, titleBar,
    feedEvents, auctionsById, myTeamId, now, showFeed, nameOnOneLine, teamNamesById,
    onClearWishlist, onClearChips, onBrowseAll,
  } = props;
  const chipsOn = myBidsOnly || hideOutbid;
  // Tomme tilstande: en vej videre (#4628, TASTE fork 4). Tabellens titel-linje
  // bliver staaende, saa et filter der toemte listen kan slaas fra igen.
  const empty = (
    <EmptyState
      icon={wishlistOnly ? <StarIcon size={26} aria-hidden="true" /> : <TagIcon size={26} aria-hidden="true" />}
      title={
        wishlistOnly ? t("empty.wishlistNoResults")
          : filter === "my-situation" ? t("empty.noInvolvementMySituation") : t("empty.noResults")
      }
      description={
        wishlistOnly ? t("empty.wishlistHelp")
          : filter === "my-situation" ? t("empty.browseSuggestion") : t("empty.startAuctionSuggestion")
      }
      action={
        wishlistOnly ? (
          <Button size="sm" variant="secondary" onClick={onClearWishlist}>{t("empty.actionClearWishlist")}</Button>
        ) : chipsOn ? (
          <Button size="sm" variant="secondary" onClick={onClearChips}>{t("empty.actionClearFilters")}</Button>
        ) : filter === "my-situation" ? (
          <Button size="sm" variant="secondary" onClick={onBrowseAll}>{t("empty.actionBrowseAll")}</Button>
        ) : (
          <NavLink to="/riders" className={buttonClass({ variant: "secondary", size: "sm" })}>{t("empty.actionStartAuction")}</NavLink>
        )
      }
    />
  );

  return (
    <div className={showFeed ? (tableEngine.standard
      // Under 1024 px er der ikke plads til begge dele: så står Live bud under tabellen.
      ? "lg:grid lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-4 max-lg:[&>*+*]:mt-4"
      : "md:grid md:grid-cols-[minmax(0,1fr)_280px] md:gap-4") : ""}>
      <div className={`@container/auctions min-w-0 ${showFeed && tableEngine.standard ? "[container-name:auctions_with-feed]!" : ""}`}>
        <EngineDataTable
          engine={tableEngine}
          standardProps={{
            tableId: "auctions",
            // Keep the pinned name and multi-word headings compact on desktop.
            className: [
              "[&[data-table-form=table]_th]:tracking-normal",
              // Ejer 23/12: med Live bud lukket står rytterens navn på én linje, og resten kan rulles.
              nameOnOneLine ? "[&_[data-testid=auction-rider-name]_*]:whitespace-nowrap" : "",
              "@max-[73rem]/with-feed:[&[data-table-form=table]_th]:text-3xs",
              // #9442: samme rækkehøjde som den gamle tabel med Live bud ved siden af.
              "pointer-fine:@max-[73rem]/with-feed:[&[data-table-form=table]_td]:h-[43px]",
              "@max-[84rem]/auctions:[&[data-table-form=table]_:is(th,td):first-child]:pl-2",
              "@max-[84rem]/auctions:[&[data-table-form=table]_:is(th,td):last-child]:pr-0.5",
              "@max-[84rem]/auctions:[&[data-table-form=table]_:is(th,td):not(:first-child,:last-child)]:px-1",
              // Flaget må ikke røre navnet (ejer 23/12).
              "@max-[84rem]/auctions:[&[data-table-form=table]_:is([data-col-slot=name],[data-cell=name])]:pl-2!",
            ].join(" "),
            legacyColumns,
            onVisibleColumns: ({ viewport, keys }) => {
              if (viewport === "mobile") setPhoneActionKey(keys.at(-1));
            },
            phoneDefaults: AUCTION_PHONE_DEFAULTS,
            legacyPhoneOrder: auctionPhoneOrder,
            columnGroups: AUCTION_GROUPS.map(key => ({ key, label: t(`columnGroups.${key}`) })),
            // Keep each unsent bid mounted even when the row scrolls out of view.
            virtualize: false,
            // Ejer 23/12: kolonnerne bruger pladsen først; er den for lille, står lange navne på to linjer.
            shrink: true,
            fitText: true,
            // Alle evner vises fra start og ruller, som i dag. De gør ikke navne og beløb mindre;
            // det sker kun, når de øvrige kolonner heller ikke kan være i rammen.
            scrollGroup: "abilities",
            // 1024 px med Live bud åbent: også dér står status, pris og tid i egne kolonner.
            frameMin: 440,
          }}
          // Ejer 4/12 (afv-01): rækkerne må ikke være højere end før.
          dense
          mobileNameMinClass="min-w-20"
          label={t("page.title")}
          columns={columns}
          rows={rows}
          rowKey={(a) => a.id}
          rowZone={rowZone}
          rowProps={rowProps}
          sort={sort}
          sortDir={sortDir}
          onSort={onSort}
          mobileDefaults={["ratingPotential", "bidTime"]}
          mobileColumnCount={2}
          titleBar={titleBar}
          empty={empty}
        />
        {/* #2849 T2-kontrakt: count-linje under listen (docs/design/PAGE_TEMPLATES.md). */}
        {rows.length > 0 && (
          <p className="mt-2 font-data text-xs text-cz-3">
            {t("auctions:list.countLine", { shown: rows.length, total: totalCount })}
          </p>
        )}
      </div>
      {showFeed && (
        // #9329: siden ruller, ikke tabellen, så Live bud bliver stående ved siden af listen.
        <div className={tableEngine.standard ? "lg:sticky lg:top-4 lg:self-start" : ""}>
          <AuctionsSidebarFeed
            events={feedEvents}
            auctionsById={auctionsById}
            myTeamId={myTeamId}
            now={now}
            teamNamesById={teamNamesById}
          />
        </div>
      )}
    </div>
  );
}
