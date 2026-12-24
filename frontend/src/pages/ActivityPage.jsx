import { useState, useEffect, useRef } from "react";
import { supabase } from "../lib/supabase";
import { useTitlesTabCounts } from "../lib/useTitlesTabCounts.ts"; // #9447
import { TabCount } from "../components/ui/Tabs.jsx";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import RiderLink from "../components/RiderLink";
import { getRiderMarketValue } from "../lib/marketValues";
import { getEffectiveOfferAmount } from "../lib/offerAmount.js";
import WatchlistStar from "../components/WatchlistStar";
import { formatNumber, formatDate, formatRelativeTime } from "../lib/intl";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import { useAuctionSeasonChange } from "../data/auctionSeasonChange.ts";
import {
  CheckIcon,
  LightningIcon,
  ExchangeIcon,
  StarIcon,
  InboxIcon,
  UndoIcon,
  ChevronRightIcon,
  Button,
  Section,
  SectionStack,
  SectionHeader,
  SectionAction,
  EmptyState,
  ErrorState,
  SkeletonLines,
  ToastViewport,
} from "../components/ui";
import { isMyGuaranteedSale, isMyPurchase, isMySale, isSelfPurchase } from "../lib/auctionOutcome.ts";

const API = import.meta.env.VITE_API_URL;

/**
 * #9690: en afsluttet auktion i Historik, som forespørgslen i loadAll henter den.
 * @typedef {{
 *   id: string,
 *   current_price: number,
 *   guaranteed_price: number | null,
 *   actual_end: string | null,
 *   status: string,
 *   is_guaranteed_sale: boolean | null,
 *   seller_team_id: string | null,
 *   current_bidder_id: string | null,
 *   rider: { id: string, firstname: string, lastname: string, market_value: number | null, team_id: string | null } | null,
 *   seller: { name: string } | null,
 *   winner: { name: string } | null,
 * }} CompletedAuction
 */


function isAuctionSeller(auction, teamId) {
  return auction?.seller_team_id === teamId && auction?.rider?.team_id === teamId;
}

function getAuctionLeaderId(auction) {
  if (auction?.current_bidder_id) return auction.current_bidder_id;
  if (!auction?.is_guaranteed_sale && auction?.seller_team_id && auction?.rider?.team_id !== auction.seller_team_id) {
    return auction.seller_team_id;
  }
  return null;
}

function getAuctionLeaderName(auction) {
  if (auction?.current_bidder?.name) return auction.current_bidder.name;
  if (auction?.winner?.name) return auction.winner.name;
  if (getAuctionLeaderId(auction) === auction?.seller_team_id) return auction?.seller?.name;
  return null;
}

function Countdown({ end, status }) {
  const { t } = useTranslation("activity");
  const paused = useAuctionSeasonChange()?.paused; // #8875
  const [text, setText] = useState("");
  const [urgent, setUrgent] = useState(false);
  useEffect(() => {
    function update() {
      if (paused) { setText(t("countdown.paused")); setUrgent(false); return; }
      const diff = new Date(end) - new Date();
      if (diff <= 0) { setText(t("countdown.ended")); return; }
      setUrgent(diff < 600000);
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      if (h > 0) setText(`${h}t ${m}m`);
      else if (m > 0) setText(`${m}m ${s}s`);
      else setText(`${s}s`);
    }
    update();
    const iv = setInterval(update, 1000);
    return () => clearInterval(iv);
  }, [end, t, paused]);
  return (
    <span className={`font-mono text-xs font-bold tabular-nums whitespace-nowrap
      ${status === "extended" ? "text-cz-warning" : urgent ? "text-cz-danger" : "text-cz-2"}`}>
      {text}
    </span>
  );
}

// Status → badge styling. Labels resolved via t(labelKey) at render.
const OFFER_STATUS = {
  pending:               { labelKey: "offerStatus.pending",               cls: "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30" },
  countered:             { labelKey: "offerStatus.countered",             cls: "bg-cz-warning-bg text-cz-warning border-cz-warning/30" },
  awaiting_confirmation: { labelKey: "offerStatus.awaiting_confirmation", cls: "bg-cz-info-bg text-cz-info border-cz-info/30" },
  window_pending:        { labelKey: "offerStatus.window_pending",        cls: "bg-cz-info-bg text-cz-info border-cz-info/30" },
  accepted:              { labelKey: "offerStatus.accepted",              cls: "bg-cz-success-bg text-cz-success border-cz-success/30" },
  rejected:              { labelKey: "offerStatus.rejected",              cls: "bg-cz-danger-bg text-cz-danger border-cz-danger/30" },
  withdrawn:             { labelKey: "offerStatus.withdrawn",             cls: "bg-cz-subtle text-cz-3 border-cz-border" },
};

// Compact row used throughout all tabs.
// #2849 bølge 2: T1 row-list-recipe (docs/design/PAGE_TEMPLATES.md) — 13.5px/500
// titel + data-font 11px uppercase meta-linje, 13px lodret padding. 1px top-rules
// leveres af forælderens `divide-y divide-cz-border` (ingen border her i selve rowen).
function Row({ badge, badgeCls, rider, riderId, detail, amount, time, children, onClick }) {
  return (
    <div
      className="flex items-center gap-3 py-[13px] hover:bg-cz-subtle transition-colors cursor-pointer"
      onClick={onClick}>
      <span className={`text-3xs px-2 py-0.5 rounded-full border font-medium uppercase whitespace-nowrap shrink-0 ${badgeCls}`}>
        {badge}
      </span>
      <div className="flex-1 min-w-0">
        <RiderLink id={riderId} stopPropagation
          className="text-[13.5px] font-medium text-cz-1 hover:text-cz-accent-t transition-colors text-left truncate max-w-full block">
          {rider}
        </RiderLink>
        {detail && <p className="font-data text-2xs uppercase tracking-[.04em] text-cz-3 truncate">{detail}</p>}
      </div>
      {children}
      {amount != null && (
        <span className="text-cz-accent-t font-mono text-sm font-bold whitespace-nowrap shrink-0">
          {formatNumber(amount)} CZ$
        </span>
      )}
      {time && <span className="text-xs text-cz-3 whitespace-nowrap shrink-0">{time}</span>}
      <ChevronRightIcon size={16} aria-hidden="true" className="text-cz-3 shrink-0" />
    </div>
  );
}

export default function ActivityPage() {
  const navigate = useNavigate();
  const { t } = useTranslation("activity");
  const { t: tCommon } = useTranslation("common");
  const { t: tWatchlist } = useTranslation("watchlist");
  const titlesTabCounts = useTitlesTabCounts();
  const [tab, setTab] = useState("action");
  const [myTeamId, setMyTeamId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastLoaded, setLastLoaded] = useState(null);
  // #2849 bølge 2: terminal load-fejl (canonical ErrorState) — surfacerer fejl der
  // tidligere enten kastede uhåndteret (evig spinner) eller blev slugt. Ingen ny
  // fetch-logik: samme kald, blot med try/catch + explicit error-check.
  const [loadError, setLoadError] = useState(false);

  const [activeAuctions, setActiveAuctions]     = useState([]);
  const [completedAuctions, setCompletedAuctions] = useState(/** @type {CompletedAuction[]} */ ([]));
  const [sentOffers, setSentOffers]             = useState([]);
  const [receivedOffers, setReceivedOffers]     = useState([]);
  const [watchlist, setWatchlist]               = useState([]);
  // #3012: lokaliseret fejl-feedback for watchlist-fjernelse — samme klasse
  // som RidersPage/WatchlistPage's toggle (tavs { error }, delete-status kun i
  // konsollen indtil reload).
  const [toasts, setToasts] = useState([]);
  function dismissToast(id) { setToasts(prev => prev.filter(item => item.id !== id)); }
  // #3012: monotont tælle-ref i stedet for Date.now() — react-hooks/purity
  // flager impure globals (Date.now/Math.random) uanset kaldested, så en ref-
  // baseret tæller undgår problemet helt og bevarer unikke toast-id'er.
  const toastIdRef = useRef(0);
  function pushWatchlistRemoveErrorToast() {
    toastIdRef.current += 1;
    const id = `watchlist-remove-error-${toastIdRef.current}`;
    setToasts(prev => [...prev, { id, tone: "danger", title: t("watchlist.removeFailed") }]);
  }

  async function loadAll({ silent = false } = {}) {
    if (silent) setRefreshing(true); else setLoading(true);
    setLoadError(false);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
      if (!user) { return; }
      const { data: team } = await supabase.from("teams").select("id").eq("user_id", user.id).maybeSingle();
      if (!team) { return; }
      setMyTeamId(team.id);

      const { data: { session } } = await supabase.auth.getSession();
      const headers = { Authorization: `Bearer ${session.access_token}` };

      const [activeRes, completedRes, offersData, watchlistRes] = await Promise.all([
        supabase.from("auctions")
          .select(`id, current_price, calculated_end, status, is_guaranteed_sale, seller_team_id, current_bidder_id,
            rider:rider_id(id, firstname, lastname, market_value, team_id),
            seller:seller_team_id(name), current_bidder:current_bidder_id(name)`)
          .in("status", ["active", "extended"])
          .or(`seller_team_id.eq.${team.id},current_bidder_id.eq.${team.id}`)
          .order("calculated_end"),

        supabase.from("auctions")
          .select(`id, current_price, guaranteed_price, actual_end, status, is_guaranteed_sale, seller_team_id, current_bidder_id,
            rider:rider_id(id, firstname, lastname, market_value, team_id),
            seller:seller_team_id(name), winner:current_bidder_id(name)`)
          .eq("status", "completed")
          .or(`seller_team_id.eq.${team.id},current_bidder_id.eq.${team.id}`)
          .order("actual_end", { ascending: false })
          .limit(30),

        fetch(`${API}/api/transfers/my-offers`, { headers })
          .then(r => r.json())
          .catch(err => { console.warn("activity: my-offers load failed", err); return { sent: [], received: [] }; }),

        supabase.from("rider_watchlist")
          .select(`id, created_at, rider:rider_id(id, firstname, lastname, market_value, team:team_id(name))`)
          .eq("user_id", user.id)
          .order("created_at", { ascending: false }),
      ]);

      // #1350-mønster (delt med AuctionsPage): en supabase-fejl returnerer
      // { data: null, error } uden at kaste — uden dette tjek ville en fejlet
      // auktions-/watchlist-query se ud som en tom aktivitetsflade.
      if (activeRes.error || completedRes.error || watchlistRes.error) {
        setLoadError(true);
        return;
      }

      setActiveAuctions(activeRes.data || []);
      setCompletedAuctions(completedRes.data || []);
      setSentOffers(offersData.sent || []);
      setReceivedOffers(offersData.received || []);
      setWatchlist(watchlistRes.data || []);
      setLastLoaded(new Date());
    } catch (e) {
      // Netværk/auth-fejl der tidligere ville kaste uhåndteret og efterlade en
      // evig loading-spinner (loading blev aldrig sat til false).
      console.error("Activity load failed:", e);
      setLoadError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => { loadAll(); }, []);

  async function removeFromWatchlist(riderId) {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { error } = await supabase.from("rider_watchlist")
      .delete().eq("user_id", user.id).eq("rider_id", riderId);
    if (error) {
      pushWatchlistRemoveErrorToast();
      reportActionFailure("watchlist_rider_remove", { reason: error.message, context: { riderId } });
      return;
    }
    setWatchlist(prev => prev.filter(e => e.rider?.id !== riderId));
  }

  // "Needs action" — items that require the user's action
  const actionTransfers = [
    ...receivedOffers.filter(o => o.status === "pending"),
    ...sentOffers.filter(o => o.status === "countered"),
    ...receivedOffers.filter(o => o.status === "awaiting_confirmation" && !o.seller_confirmed),
    ...sentOffers.filter(o => o.status === "awaiting_confirmation" && !o.buyer_confirmed),
  ];
  const urgentAuctions = activeAuctions.filter(a => {
    const diff = new Date(a.calculated_end) - new Date();
    return diff > 0 && diff < 3600000;
  });
  const actionCount = actionTransfers.length;

  // Transfers tab — split active vs history
  const activeReceivedOffers = receivedOffers.filter(o => ["pending", "countered", "awaiting_confirmation"].includes(o.status));
  const activeSentOffers     = sentOffers.filter(o => ["pending", "countered", "awaiting_confirmation"].includes(o.status));
  const histReceivedOffers   = receivedOffers.filter(o => ["accepted", "rejected"].includes(o.status));
  const histSentOffers       = sentOffers.filter(o => ["accepted", "rejected"].includes(o.status));

  const TABS = [
    { key: "action",    label: t("tabs.action"),              count: actionCount },
    { key: "auctions",  label: tCommon("nav.item.auctions"),  count: activeAuctions.length },
    { key: "transfers", label: t("tabs.transfers"),           count: activeReceivedOffers.length + activeSentOffers.length },
    { key: "watchlist", label: tCommon("nav.item.watchlist"), count: watchlist.length },
    { key: "history",   label: t("tabs.history"),             count: 0 },
  ];
  // #9447: kun det, der venter på spilleren. Tilbud til besvarelse tælles kun på handlingsfanen.
  const waitingByTab = { action: actionCount, auctions: activeAuctions.length };

  return (
    <div>
      {/* #3104 etape C: siden er fane-indhold i Indbakken nu (/activity
          redirecter til /notifications?tab=activity) — NotificationsPage ejer
          PageHeader + primær-fanerne, så egen PageHeader og yder-container
          udgik. Det tidligere subtitle + refresh-cluster bliver som fane-intro
          (RacePointsPage-mønsteret fra #3102 etape 2). */}
      {/* Subtitlen bæres af Indbakkens PageHeader (page.subtitleActivity) — kun
          refresh-clusteret lever videre her, højrestillet over under-fanerne. */}
      <div className="mb-3 flex flex-wrap items-center justify-end gap-3">
        <span className="flex items-center gap-3">
          {lastLoaded && (
            <span className="hidden sm:inline text-[13px] text-cz-3">
              {t("lastUpdated", { time: formatDate(lastLoaded, null, { hour: "2-digit", minute: "2-digit" }) })}
            </span>
          )}
          <Button
            variant="secondary" size="sm"
            onClick={() => loadAll({ silent: true })}
            disabled={refreshing}
            iconLeft={<UndoIcon size={14} aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />}
            title={t("refreshTitle")}
          >
            {refreshing ? t("refreshing") : t("refresh")}
          </Button>
        </span>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 mb-5 overflow-x-auto pb-px">
        {TABS.map(tabItem => (
          <button key={tabItem.key} onClick={() => setTab(tabItem.key)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-cz text-sm font-medium whitespace-nowrap transition-all border shrink-0
              ${tab === tabItem.key
                ? "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30"
                : "text-cz-2 hover:text-cz-1 bg-cz-card border-cz-border"}`}>
            {tabItem.label}
            {titlesTabCounts && waitingByTab[tabItem.key] > 0 && <TabCount value={waitingByTab[tabItem.key]} />}
            {!titlesTabCounts && tabItem.count > 0 && (
              <span className={`text-xs font-mono rounded-full px-1.5 min-w-[18px] text-center leading-5
                ${tab === tabItem.key
                  ? (tabItem.key === "action" ? "bg-cz-accent-t text-white" : "bg-cz-accent/20 text-cz-accent-t")
                  : "bg-cz-subtle text-cz-2"}`}>
                {tabItem.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* #2849 bølge 2 — canonical states: chrome (header+tabs) renderer altid;
          kun kropszonen herunder swapper mellem loading/error/indhold. */}
      {loading ? (
        <Section>
          <SkeletonLines lines={5} />
        </Section>
      ) : loadError ? (
        <Section>
          <ErrorState
            description={t("loadError.message")}
            action={<Button size="sm" variant="secondary" onClick={() => loadAll()}>{t("loadError.retry")}</Button>}
          />
        </Section>
      ) : (
      <>
      {/* ── NEEDS ACTION ── */}
      {tab === "action" && (
        actionCount === 0 && urgentAuctions.length === 0 ? (
          <Section>
            <EmptyState icon={<CheckIcon size={26} aria-hidden="true" />} title={t("empty.actionTitle")} description={t("empty.actionSub")} />
          </Section>
        ) : (
          <SectionStack>
              {actionTransfers.length > 0 && (
                <Section>
                  <SectionHeader title={t("section.offersNeedResponse")} meta={String(actionTransfers.length)} />
                  <div className="divide-y divide-cz-border">
                  {actionTransfers.map(o => {
                    const isSent = sentOffers.some(s => s.id === o.id);
                    const cfg = OFFER_STATUS[o.status] || OFFER_STATUS.pending;
                    const counterpart = isSent ? o.seller?.name : o.buyer?.name;
                    return (
                      <Row key={o.id}
                        badge={t(cfg.labelKey)} badgeCls={cfg.cls}
                        rider={`${o.rider?.firstname} ${o.rider?.lastname}`}
                        riderId={o.rider?.id}
                        detail={isSent ? t("detail.to", { name: counterpart }) : t("detail.from", { name: counterpart })}
                        amount={getEffectiveOfferAmount(o)}
                        time={formatRelativeTime(o.updated_at)}
                        onClick={() => navigate("/transfers")} />
                    );
                  })}
                  </div>
                </Section>
              )}

              {urgentAuctions.length > 0 && (
                <Section>
                  <SectionHeader title={t("section.auctionsEndingSoon")} meta={String(urgentAuctions.length)} />
                  <div className="divide-y divide-cz-border">
                  {urgentAuctions.map(a => {
                    const isSelling = isAuctionSeller(a, myTeamId);
                    const isWinning = getAuctionLeaderId(a) === myTeamId;
                    const leaderName = getAuctionLeaderName(a);
                    return (
                      <Row key={a.id}
                        badge={isSelling ? t("badge.seller") : isWinning ? t("badge.winner") : t("badge.bidder")}
                        badgeCls={isSelling ? "bg-cz-info-bg text-cz-info border-cz-info/30"
                          : isWinning ? "bg-cz-success-bg text-cz-success border-cz-success/30"
                          : "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30"}
                        rider={`${a.rider?.firstname} ${a.rider?.lastname}`}
                        riderId={a.rider?.id}
                        detail={isSelling
                          ? (a.current_bidder ? t("detail.highestBidder", { name: a.current_bidder.name }) : t("detail.noBidsYet"))
                          : leaderName
                            ? t("detail.leader", { name: leaderName })
                            : t("detail.noLeaderYet")}
                        amount={a.current_price}
                        time={null}
                        onClick={() => navigate("/auctions")}>
                        <Countdown end={a.calculated_end} status={a.status} />
                      </Row>
                    );
                  })}
                  </div>
                </Section>
              )}
          </SectionStack>
          )
      )}

      {/* ── AUCTIONS ── */}
      {tab === "auctions" && (
        activeAuctions.length === 0 ? (
          <Section>
            <EmptyState icon={<LightningIcon size={26} aria-hidden="true" />} title={t("empty.auctionsTitle")} description={t("empty.auctionsSub")} />
          </Section>
        ) : (
          <Section>
            <SectionHeader title={t("section.activeAuctions")} meta={String(activeAuctions.length)} />
            <div className="divide-y divide-cz-border">
              {activeAuctions.map(a => {
                const isSelling = isAuctionSeller(a, myTeamId);
                const isWinning = getAuctionLeaderId(a) === myTeamId;
                const leaderName = getAuctionLeaderName(a);
                return (
                  <Row key={a.id}
                    badge={isSelling ? t("badge.seller") : isWinning ? t("badge.winner") : t("badge.bidder")}
                    badgeCls={isSelling ? "bg-cz-info-bg text-cz-info border-cz-info/30"
                      : isWinning ? "bg-cz-success-bg text-cz-success border-cz-success/30"
                      : "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30"}
                    rider={`${a.rider?.firstname} ${a.rider?.lastname}`}
                    riderId={a.rider?.id}
                    detail={isSelling
                      ? (a.current_bidder ? t("detail.highestBidder", { name: a.current_bidder.name }) : t("detail.noBidsYet"))
                      : leaderName
                        ? t("detail.leader", { name: leaderName })
                        : t("detail.noLeaderYet")}
                    amount={a.current_price}
                    time={null}
                    onClick={() => navigate("/auctions")}>
                    <Countdown end={a.calculated_end} status={a.status} />
                  </Row>
                );
              })}
            </div>
          </Section>
        )
      )}

      {/* ── TRANSFERS ── */}
      {tab === "transfers" && (
        <SectionStack>
          {activeReceivedOffers.length + activeSentOffers.length === 0 && (
            <Section>
              <EmptyState icon={<ExchangeIcon size={26} aria-hidden="true" />} title={t("empty.transfersTitle")} description={t("empty.transfersSub")} />
            </Section>
          )}

          {activeReceivedOffers.length > 0 && (
            <Section>
              <SectionHeader title={t("section.receivedOffers")} meta={String(activeReceivedOffers.length)} />
              <div className="divide-y divide-cz-border">
              {activeReceivedOffers.map(o => {
                const cfg = OFFER_STATUS[o.status] || OFFER_STATUS.pending;
                return (
                  <Row key={o.id}
                    badge={t(cfg.labelKey)} badgeCls={cfg.cls}
                    rider={`${o.rider?.firstname} ${o.rider?.lastname}`}
                    riderId={o.rider?.id}
                    detail={t("detail.from", { name: o.buyer?.name })}
                    amount={getEffectiveOfferAmount(o)}
                    time={formatRelativeTime(o.updated_at)}
                    onClick={() => navigate("/transfers")} />
                );
              })}
              </div>
            </Section>
          )}

          {activeSentOffers.length > 0 && (
            <Section>
              <SectionHeader title={t("section.sentOffers")} meta={String(activeSentOffers.length)} />
              <div className="divide-y divide-cz-border">
              {activeSentOffers.map(o => {
                const cfg = OFFER_STATUS[o.status] || OFFER_STATUS.pending;
                return (
                  <Row key={o.id}
                    badge={t(cfg.labelKey)} badgeCls={cfg.cls}
                    rider={`${o.rider?.firstname} ${o.rider?.lastname}`}
                    riderId={o.rider?.id}
                    detail={t("detail.to", { name: o.seller?.name })}
                    amount={getEffectiveOfferAmount(o)}
                    time={formatRelativeTime(o.updated_at)}
                    onClick={() => navigate("/transfers")} />
                );
              })}
              </div>
            </Section>
          )}
        </SectionStack>
      )}

      {/* ── WATCHLIST ── */}
      {tab === "watchlist" && (
        <Section>
          <SectionHeader
            title={tCommon("nav.item.watchlist")}
            action={<SectionAction onClick={() => navigate("/watchlist")}>{t("watchlist.goToFull")}</SectionAction>}
          />
          {titlesTabCounts && watchlist.length > 0 && (
            <p className="mb-2 font-data text-xs tabular-nums text-cz-3">{tWatchlist("subtitle", { count: watchlist.length })}</p>
          )}
          {watchlist.length === 0 ? (
            <EmptyState icon={<StarIcon size={26} aria-hidden="true" />} title={t("empty.watchlistTitle")}
              description={t("empty.watchlistSub")} />
          ) : (
            <div className="divide-y divide-cz-border">
              {watchlist.map(entry => {
                const r = entry.rider;
                return (
                  <div key={entry.id}
                    className="flex items-center gap-3 py-[13px] hover:bg-cz-subtle transition-colors">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <RiderLink id={r?.id}
                          className="text-[13.5px] font-medium text-cz-1 hover:text-cz-accent-t transition-colors text-left truncate">
                          {r?.firstname} {r?.lastname}
                        </RiderLink>
                        <WatchlistStar active onToggle={() => removeFromWatchlist(r?.id)} />
                      </div>
                      <p className="font-data text-2xs uppercase tracking-[.04em] text-cz-3 truncate">{r?.team?.name || t("watchlist.freeAgent")}</p>
                    </div>
                    <span className="text-cz-accent-t font-mono text-sm font-bold whitespace-nowrap shrink-0">
                      {formatNumber(getRiderMarketValue(r))} CZ$
                    </span>
                    <RiderLink id={r?.id} hoverCard={false}
                      className="text-cz-3 hover:text-cz-accent-t text-sm transition-colors shrink-0">
                      <ChevronRightIcon size={16} aria-hidden="true" />
                    </RiderLink>
                  </div>
                );
              })}
            </div>
          )}
        </Section>
      )}

      {/* ── HISTORY ── */}
      {tab === "history" && (
        completedAuctions.length + histSentOffers.length + histReceivedOffers.length === 0 ? (
          <Section>
            <EmptyState icon={<InboxIcon size={26} aria-hidden="true" />} title={t("empty.historyTitle")} description={t("empty.historySub")} />
          </Section>
        ) : (
          <SectionStack>
              {completedAuctions.length > 0 && (
                <Section>
                  <SectionHeader title={t("section.auctions")} meta={String(completedAuctions.length)} />
                  <div className="divide-y divide-cz-border">
                  {completedAuctions.map(a => {
                    // #9690: afgøres af vinder og sælger (lib/auctionOutcome.ts, samme
                    // regel som Auktionshistorik), aldrig af hvor rytteren står i dag.
                    // Fører-logikken ovenfor gælder kun aktive auktioner.
                    const iWon = isMyPurchase(a, myTeamId) || isSelfPurchase(a, myTeamId);
                    // Ved garanteret salg betaler banken guaranteed_price (backend/lib/auctionFinalization.js).
                    const iGuaranteed = isMyGuaranteedSale(a, myTeamId);
                    const iSold = isMySale(a, myTeamId) || iGuaranteed;
                    const noSale = !iWon && !iSold && a.seller_team_id === myTeamId && !a.current_bidder_id;
                    const badge = iWon ? t("badge.bought") : iSold ? t("badge.sold") : noSale ? t("badge.noBids") : t("badge.lost");
                    const badgeCls = iWon
                      ? "bg-cz-success-bg text-cz-success border-cz-success/30"
                      : iSold ? "bg-cz-info-bg text-cz-info border-cz-info/30"
                      : "bg-cz-subtle text-cz-3 border-cz-border";
                    return (
                      <Row key={a.id}
                        badge={badge} badgeCls={badgeCls}
                        rider={`${a.rider?.firstname} ${a.rider?.lastname}`}
                        riderId={a.rider?.id}
                        detail={iWon ? (a.seller?.name ? t("detail.from", { name: a.seller.name }) : "") : iSold && a.winner?.name ? t("detail.to", { name: a.winner.name }) : ""}
                        amount={noSale ? null : iGuaranteed ? (a.guaranteed_price ?? a.current_price) : a.current_price}
                        time={formatRelativeTime(a.actual_end)}
                        onClick={() => a.rider?.id && navigate(`/riders/${a.rider.id}`)} />
                    );
                  })}
                  </div>
                </Section>
              )}

              {(histReceivedOffers.length + histSentOffers.length) > 0 && (
                <Section>
                  <SectionHeader title={t("section.transfers")} meta={String(histReceivedOffers.length + histSentOffers.length)} />
                  <div className="divide-y divide-cz-border">
                  {[
                    ...histReceivedOffers.map(o => ({ ...o, _dir: "received" })),
                    ...histSentOffers.map(o => ({ ...o, _dir: "sent" })),
                  ]
                    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
                    .map(o => {
                      const cfg = OFFER_STATUS[o.status] || OFFER_STATUS.pending;
                      const isSent = o._dir === "sent";
                      return (
                        <Row key={`${o._dir}-${o.id}`}
                          badge={t(cfg.labelKey)} badgeCls={cfg.cls}
                          rider={`${o.rider?.firstname} ${o.rider?.lastname}`}
                          riderId={o.rider?.id}
                          detail={isSent ? t("detail.to", { name: o.seller?.name }) : t("detail.from", { name: o.buyer?.name })}
                          amount={o.offer_amount}
                          time={formatRelativeTime(o.updated_at)}
                          onClick={() => o.rider?.id && navigate(`/riders/${o.rider.id}`)} />
                      );
                    })}
                  </div>
                </Section>
              )}
          </SectionStack>
        )
      )}
      </>
      )}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
