import { retirementBannerSeason } from "../lib/retirementNotice.ts";
import ReservedBody from "../components/ui/ReservedBody.tsx";
import { useState, useEffect, useRef, useCallback } from "react";
import { useAmountFieldMessage } from "../lib/useAmountFieldMessage.ts";
import { useParams, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase, authHeaders } from "../lib/supabase"; // #4348: kanonisk kopi
import { getAuthedUser } from "../lib/getAuthedUser.js";
import { apiFetch } from "../lib/apiFetch.ts"; // #5089: Retry-After-respekt for development-historik
import { sharedApiFetch, TAB_SHARE_MS } from "../lib/tabShare.ts"; // #9369
import { whenTabVisible } from "../lib/whenTabVisible.ts"; // #9369
import { formatCz, getRiderMarketValue, getRiderSalary, isSalaryEstimate, detectStartPriceTypo, computeBidValueDelta } from "../lib/marketValues.js";
import { refreshMarketBalance } from "../data/marketBalance.ts";
import { sharedRequestCache, SHARED_KEYS, SHARED_TTL_MS, invalidateTransferListings2176, transferListingsKeyForHeaders2176 } from "../lib/sharedRequestCache.js";
import { fetchPlayerFeatureFlags } from "../lib/playerFeatureFlags.js";
import RiderAutoPriceStrip from "../components/transfers/buyerCard8016/RiderAutoPriceStrip.js"; // #8016
import { riderBestRole, riderOverallRating } from "../lib/riderRating";
import { RIDER_TYPE_KEYS } from "../lib/riderTypeKeys.js";
import { chartColor } from "../lib/chartPalette.js";
import { formatNumber } from "../lib/intl";
import { resolveApiError } from "../lib/apiError";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import RiderManageActions from "../components/rider/RiderManageActions.jsx";
import { PanelSlotContext, usePanelSlotState, useExclusivePanel, useAnyPanelOpen } from "../components/rider/panelSlot.ts"; // #8069 T02
import { useScouting } from "../lib/useScouting";
import { useTraining } from "../lib/useTraining";
import { useTrainingHistory } from "../lib/useTrainingHistory";
import { BidConfirmModal } from "../components/BidConfirmModal";
import { StartPriceTypoGuardModal } from "../components/StartPriceTypoGuardModal";
import { RacePriceModal } from "../components/RacePriceModal";
import { ConfettiModal } from "../components/ConfettiModal";
import OverbidToast from "../components/OverbidToast";
import CountdownRing from "../components/CountdownRing";
import { AuctionPauseNotice, RetireeAuctionNotice } from "../components/AuctionSeasonNotice.tsx";
import { useAuctionSeasonChange } from "../data/auctionSeasonChange.ts";
import { retireeAuctionLimit } from "../lib/auctionSeasonChange.ts";
import {
  isManagerSeller,
  getAuctionLeaderId,
  getAuctionLeaderName,
  getAuctionSellerLabel,
  computeWorstCaseReservation,
} from "../lib/auctionLogic";
import { useAuctionBidding } from "../lib/useAuctionBidding";
import { computeBidRoom, holdsSeniorSeat } from "../lib/auctionBidRoom";
import { createLatestLoadGate } from "../lib/latestLoadGate.ts";
import { createAuctionCatchUp } from "../data/auctionCatchUp.ts";
import { subscribeAuthedChannel } from "../lib/realtimeChannel.js";
import { fetchAcademySquadCounts, EMPTY_SQUAD_COUNTS } from "../lib/squadCaps.ts"; // #5568
import { BidRoomBlockNotice } from "../components/AuctionBidRoomNotice";
import { useAuctionEndTimeSelector } from "../lib/useAuctionEndTimeSelector.js";
import { DEFAULT_MIN_HOURS, FREE_AGENT_MIN_HOURS, formatHour } from "../lib/auctionEndTime.js";
import { isOverbidEvent, shouldFlashPrice } from "../lib/auctionsRealtime";
import { logEvent, logFirstEvent } from "../lib/logEvent";
import { ABILITY_KEYS, topAbilityKey } from "../lib/abilities.js";
import { ageForSeason, retirementBidWarningTier, seasonNumberFromReferenceYear } from "../lib/riderAge.js";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { useActionSummary } from "../hooks/useActionSummary.js";
import { AmountInput, BlockedNote, Button, Card, CheckIcon, ChevronLeftIcon, ErrorState, ExchangeIcon, LightningIcon, LockIcon, PageLoader, XIcon } from "../components/ui";
import { buttonClass } from "../components/ui/buttonStyles.js";
import { useChampionTitlesLoaded } from "../components/rider/ChampionJersey.tsx"; // #9181
import { useTalentMarksLoaded } from "../components/rider/TalentMark.tsx"; // #9181
import RiderProfileHero from "../components/rider/profile/RiderProfileHero.jsx";
import RiderSwitcherBar from "../components/rider/profile/RiderSwitcherBar.jsx";
import RiderProfileTabs from "../components/rider/profile/RiderProfileTabs.jsx";
import RiderAbilityColumns from "../components/rider/profile/RiderAbilityColumns.jsx";
import RiderTypeRadar from "../components/rider/profile/RiderTypeRadar.jsx";
import RiderOverviewPhysiology from "../components/rider/profile/RiderOverviewPhysiology.jsx";
import RiderPhysiologyTab from "../components/rider/profile/RiderPhysiologyTab.jsx";
import I18nReadyGate from "../components/I18nReadyGate.jsx";
import RiderTrainingTab from "../components/rider/profile/RiderTrainingTab.jsx";
import RiderDevelopmentTab from "../components/rider/profile/RiderDevelopmentTab.jsx";
import RiderAbilityHistoryPro from "../components/rider/profile/RiderAbilityHistoryPro.jsx";
import RiderScoutingTab from "../components/rider/profile/RiderScoutingTab.jsx";
import RiderHistoryTab from "../components/rider/profile/RiderHistoryTab.jsx";
import RiderResultsTab from "../components/rider/profile/RiderResultsTab.jsx";
import RiderPalmaresTab from "../components/rider/profile/RiderPalmaresTab.jsx";
import RiderInterestTab from "../components/rider/profile/RiderInterestTab.jsx";
import { useRiderReputation } from "../lib/useRiderReputation.ts";
import { OwnRiderLeavingBadge } from "../components/rider/LeavingAfterRaceBadge.tsx"; // #8153
import { SENTENCE_CASE } from "../components/ui/sentenceCase.ts"; // #8816

const API = import.meta.env.VITE_API_URL;

// #3203: dyb-link til en specifik fane via ?tab= (RiderLink's nye `tab`-prop
// — spejder-historikkens "link til rapporten" hopper direkte til Scouting-
// fanen i stedet for Overblik). Whitelisted mod RiderProfileTabs' faktiske
// nøgler nedenfor, så et ukendt/forkert tab-param falder tilbage til "overview"
// i stedet for at rendere en tom fane.
// #9181: hoejeste ekstra ventetid paa troeje/talentmaerke efter rytteren er hentet.
const HERO_MARKS_MAX_WAIT_MS = 1000;

const VALID_RIDER_TABS = [
  "overview", "physiology", "training", "development",
  "scouting", "history", "results", "palmares", "interest",
];

// Hent ALLE en rytters race_results til Resultater-fanen (PCS-tabel + totaler).
// Pagineret fordi PostgREST capper ved 1000 rækker/side — uden det ville en
// rytter med mange resultater få trunkerede sejrs-/præmie-totaler.
// #2000: udvidet med stage/point/løbs-metadata + terræn via race_pool
// (races.pool_race_id → race_pool.terrain_archetype; public-read, verificeret
// mod prod 2026-07-03). Grupperingen sker i lib/riderResultsTab.js.
// Returnerer { rows, failed } — en query-fejl (side 1 ELLER en senere side) må
// ikke ligne "ingen/få resultater" (#1338-princippet, review-fund): fanen viser
// en eksplicit fejl-tilstand i stedet for stille trunkerede totaler.
async function fetchAllRiderSeasonRows(riderId) {
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("race_results")
      .select(`rank, prize_money, points_earned, result_type, stage_number, team_name,
        race:race_id(id, name, race_type, race_class, stages, status, scheduled_for, squad,
          season:season_id(number), pool:pool_race_id(terrain_archetype))`)
      .eq("rider_id", riderId)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error || !data) return { rows, failed: true };
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return { rows, failed: false };
}

// Hero-handlingsrækkens trigger-knapper (ejer-feedback 3/7): kompakte, auto-
// bredde og med appens delte buttonStyles i stedet for fuldbredde-bjælker.
// Åben-tilstand = accent-tint så den udfoldede formular kobles visuelt til sin knap.
const TRIGGER_OPEN = "border-cz-accent/40! text-cz-accent-t! bg-cz-accent/5!";
const triggerClass = (open, variant = "secondary") =>
  `${buttonClass({ variant })} ${open ? TRIGGER_OPEN : ""}`;
// Udfoldede paneler/feedback: komponent-roden er display:contents, så panelet
// lægger sig i FULD bredde UNDER hele trigger-rækken (order-2) i stedet for at
// splitte rækken. Den tintede trigger viser hvilken knap panelet hører til.
const ACTION_PANEL = "order-2 w-full";

// Evne-rækker, power-stat-grid og race-physiology-preview er flyttet til de
// dedikerede Overblik-komponenter under components/rider/profile/ (#2000 stykke 2):
// RiderAbilityColumns (3-kort evne-grid), RiderTypeRadar (ryttertype-spider) og
// RiderOverviewPhysiology (compact fysiologi-teaser).

function SwapOfferButton({ rider, myTeamId }) {
  const { t } = useTranslation("rider");
  const [show, setShow]         = useExclusivePanel("swap");
  const [myRiders, setMyRiders] = useState([]);
  const [offeredId, setOfferedId] = useState("");
  const [cash, setCash]         = useState(0);
  const [cashValid, setCashValid] = useState(true); // #9409: falsk mens kontantfeltet er ugyldigt
  const [loading, setLoading]   = useState(false);
  const [result, setResult]     = useState(null);

  async function loadMyRiders() {
    const { data } = await supabase
      .from("riders")
      .select("id, firstname, lastname, market_value")
      .eq("team_id", myTeamId)
      .order("lastname");
    setMyRiders(data || []);
  }

  function openForm() {
    loadMyRiders();
    setShow(!show);
  }
  // #9409: feltet tegnes forfra, hver gang panelet åbnes, og viser da det gemte
  // (gyldige) beløb. Flaget skal følge med, ellers er Send spærret uden grund.
  useEffect(() => { setCashValid(true); }, [show]);

  async function sendSwap() {
    if (!offeredId || !cashValid) return; // #9409: aldrig 0 kontant i stedet for et ugyldigt beløb
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/transfers/swaps`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ offered_rider_id: offeredId, requested_rider_id: rider.id, cash_adjustment: cash }),
      });
      // #5242: catch'en herunder viste FOER "auth:error.connectionFailed" ved en
      // transportfejl; apiFetch kaster ikke laengere (#5322), og uden denne
      // gren ville resolveApiError({}, t) give en TOM fejltekst (ingen fallback).
      if (res.networkError) {
        setResult({ ok: false, msg: t("auth:error.connectionFailed") });
        return;
      }
      const data = res.data || {};
      if (res.ok) { setResult({ ok: true, msg: t("swapOffer.toast.success") }); setShow(false); }
      // #5242: 401/429 (res.unauthorized/res.limited) har ingen data.error —
      // uden fallback viste toasten kun errorPrefix'et og ingen begrundelse.
      else        { setResult({ ok: false, msg: `${t("swapOffer.toast.errorPrefix")} ${resolveApiError(data, t, t("errors:generic.unknown"))}` }); }
    } catch {
      setResult({ ok: false, msg: t("auth:error.connectionFailed") });
    } finally {
      setLoading(false);
      setTimeout(() => setResult(null), 4000);
    }
  }

  return (
    <div className="contents">
      {result && (
        <div className={`${ACTION_PANEL} px-3 py-2 rounded-cz text-sm border
          ${result.ok ? "bg-cz-success-bg text-cz-success border-cz-success/30" : "bg-cz-danger-bg text-cz-danger border-cz-danger/30"}`}>
          {result.msg}
        </div>
      )}
      <button type="button" onClick={openForm} className={triggerClass(show)}>
        {t("swapOffer.buttonOpen")}
      </button>
      {show && (
        <div className={`${ACTION_PANEL} flex flex-col gap-2`}>
          <select value={offeredId} onChange={e => setOfferedId(e.target.value)}
            className="w-full min-h-[44px] bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-base sm:text-sm focus:outline-hidden focus:border-cz-accent">
            <option value="">{t("swapOffer.selectRider")}</option>
            {myRiders.map(r => (
              <option key={r.id} value={r.id}>{r.firstname} {r.lastname} ({formatNumber(getRiderMarketValue(r))} CZ$)</option>
            ))}
          </select>
          <div className="flex items-center gap-2">
            <label className="text-cz-3 text-xs shrink-0">{t("swapOffer.cashLabel")}</label>
            <AmountInput value={cash} onValueChange={(v, meta) => { setCash(v ?? 0); setCashValid(meta.isValid); }}
              allowNegative
              inputMode="text" /* #9413: iPhones taltastatur har intet minustegn */
              wrapperClassName="flex-1"
              className="w-full min-h-[44px] bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-base sm:text-sm focus:outline-hidden focus:border-cz-accent" />
          </div>
          <p className="text-cz-3 text-xs">{t("swapOffer.cashHint")}</p>
          <button onClick={sendSwap} disabled={loading || !offeredId || !cashValid}
            className={buttonClass({ variant: "primary", fullWidth: true })}>
            {loading ? t("swapOffer.sending") : t("swapOffer.submit")}
          </button>
        </div>
      )}
    </div>
  );
}

function DirectOfferButton({ rider, seasonYear }) {
  const { t } = useTranslation("rider");
  const [show, setShow]       = useExclusivePanel("offer");
  // #8069 T02: guld kun naar ingen formular er aaben; ellers er formularens
  // afsendeknap sidens ene guld-knap.
  const anyPanelOpen = useAnyPanelOpen();
  const [amount, setAmount]   = useState(getRiderMarketValue(rider));
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult]   = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function performSendOffer() {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/transfers/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ rider_id: rider.id, offer_amount: amount, message }),
      });
      // #5242: samme netvaerksfejl-fix som SwapOfferButton.sendSwap() ovenfor.
      if (res.networkError) {
        setResult({ ok: false, msg: t("auth:error.connectionFailed") });
        return;
      }
      const data = res.data || {};
      if (res.ok) {
        logEvent("transfer_offer_sent", { rider_id: rider.id, amount });
        // #1583: aktiverings-funnel — kun brugerens FØRSTE transfer (de-dup pr. bruger).
        logFirstEvent("first_transfer", { rider_id: rider.id, amount });
        setResult({ ok: true, msg: t("directOffer.toast.success") }); setShow(false);
      }
      // #5242: samme 401/429-fallback som SwapOfferButton.sendSwap() ovenfor.
      else        { setResult({ ok: false, msg: `${t("directOffer.toast.errorPrefix")} ${resolveApiError(data, t, t("errors:generic.unknown"))}` }); }
    } catch {
      setResult({ ok: false, msg: t("auth:error.connectionFailed") });
    } finally {
      setLoading(false);
      setConfirmOpen(false);
      setTimeout(() => setResult(null), 4000);
    }
  }

  function sendOffer() {
    if (amount <= 0) return;
    setConfirmOpen(true);
  }
  return (
    <div className="contents">
      {result && (
        <div className={`${ACTION_PANEL} px-3 py-2 rounded-cz text-sm border
          ${result.ok ? "bg-cz-success-bg text-cz-success border-cz-success/30" : "bg-cz-danger-bg text-cz-danger border-cz-danger/30"}`}>
          {result.msg}
        </div>
      )}
      {/* Primær CTA i scouting-visningen (én accent-knap pr. kontekst). */}
      <button type="button" onClick={() => setShow(!show)} className={`${triggerClass(show, anyPanelOpen ? "secondary" : "primary")} inline-flex items-center gap-1`}>
        <ExchangeIcon size={14} aria-hidden="true" />
        {t("directOffer.buttonOpen")}
      </button>
      {show && (
        <div className={`${ACTION_PANEL} flex flex-col gap-2`}>
          <AmountInput value={amount} onValueChange={v => setAmount(v ?? 0)}
            placeholder={t("directOffer.amountPlaceholder")}
            className="w-full min-h-[44px] bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-base sm:text-sm focus:outline-hidden focus:border-cz-accent" />
          <input type="text" value={message} onChange={e => setMessage(e.target.value)}
            placeholder={t("directOffer.messagePlaceholder")}
            className="w-full min-h-[44px] bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-base sm:text-sm focus:outline-hidden focus:border-cz-accent" />
          <button onClick={sendOffer} disabled={loading || amount <= 0}
            className={buttonClass({ variant: "primary", fullWidth: true })}>
            {loading ? t("directOffer.sending") : t("directOffer.submit")}
          </button>
        </div>
      )}
      <BidConfirmModal
        show={confirmOpen}
        mode="transfer"
        riderName={`${rider.firstname} ${rider.lastname}`}
        amount={amount}
        retirementTier={retirementBidWarningTier(rider.birthdate, seasonYear)}
        busy={loading}
        onCancel={() => { if (!loading) setConfirmOpen(false); }}
        onConfirm={performSendOffer}
      />
    </div>
  );
}

// #1185: sæt rytteren til salg på transferlisten direkte fra profilen — før
// kun muligt via Min trup-modalen. Viser eksisterende åben listing (pris +
// redigér + fjern) hvis rytteren allerede er til salg; ellers pris-form der
// POSTer /api/transfers. Genbruger PATCH/DELETE /api/transfers/:id fra
// transferlistens egne kort. Fjern bruger in-app confirm (ikke window.confirm
// — upålidelig i mobile in-app-browsere).
function TransferListButton({ rider, onChanged }) {
  const { t } = useTranslation("rider");
  // #5917: U23-/Junior-tabellens Sælg-handling linker hertil med ?sell=1.
  const [searchParams] = useSearchParams();
  const [show, setShow]       = useExclusivePanel("sell", searchParams.get("sell") === "1");
  const [listing, setListing] = useState(/** @type {any} */ (null));
  const [price, setPrice]     = useState(getRiderMarketValue(rider));
  const [loading, setLoading] = useState(false);
  const [result, setResult]   = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // #2176: saelgerens valgfri auto-pris. Alt nedenfor er bag auto_accept_enabled;
  // slukket = formularen er uaendret.
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoPrice, setAutoPrice] = useState(/** @type {number | null} */ (null));
  const [autoFormatBad, setAutoFormatBad] = useState(false);

  useEffect(() => {
    let active = true;
    fetchPlayerFeatureFlags().then(flags => { if (active && flags.auto_accept_enabled === true) setAutoEnabled(true); }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;
        const headers = { Authorization: `Bearer ${session.access_token}` };
        // GET /api/transfers returnerer åbne listings — find rytterens egen.
        // Fejler kaldet, virker salgs-knappen stadig (POST svarer 409 hvis
        // rytteren allerede er listet).
        // #5089: listen er GLOBAL (samme svar uanset rytter), men blev hentet
        // forfra ved hvert eneste profil-mount. Nu deles den via
        // sharedRequestCache med kort TTL; hver mutation nedenfor invaliderer.
        const data = await sharedRequestCache.get(
          await transferListingsKeyForHeaders2176(headers),
          async () => {
            // catch-ok: bobler ud gennem sharedRequestCache.get() til effektens
            // egen try/catch (salgs-knappen virker stadig, se kommentar ovenfor).
            const res = await apiFetch(`${API}/api/transfers`, { headers }); // catch-ok
            if (!res.ok) throw new Error("transfer_listings_failed"); // apiFetch: ok:false ogsaa ved networkError, saa uaendret
            return res.data;
          },
          SHARED_TTL_MS.transferListings,
        );
        if (!cancelled && Array.isArray(data)) {
          const own = data.find(l => l.rider?.id === rider.id) || null;
          setListing(own);
          if (own) {
            setPrice(own.asking_price);
            setAutoPrice(Number(own.auto_accept_price) > 0 ? Number(own.auto_accept_price) : null);
          }
        }
      } catch { /* bevidst stille — se kommentar ovenfor */ }
    })();
    return () => { cancelled = true; };
  }, [rider.id]);

  const priceInvalid = !Number.isInteger(price) || price <= 0;
  const savedAutoPrice = listing && Number(listing.auto_accept_price) > 0 ? Number(listing.auto_accept_price) : null;
  // Auto-prisen skal vaere mindst udbudsprisen (lig med er tilladt).
  const autoBelowAsking = autoEnabled && autoPrice !== null && !priceInvalid && autoPrice < price;
  const autoInvalid = autoEnabled && (autoFormatBad || autoBelowAsking);

  function flashResult(ok, msg) {
    setResult({ ok, msg });
    setTimeout(() => setResult(null), 4000);
  }

  const autoApiError = (data) => resolveApiError(data || {}, (key, params) => String(t(key, /** @type {any} */ (params))), t("errors:generic.unknown"));
  // Optimistisk lås: en anden fane har ændret auto-prisen. Adoptér serverens pris, så næste forsøg
  // sender den rigtige forventede pris; ingen automatisk gentagelse.
  function serverAutoConflict(data) {
    if (data?.errorCode !== "auto_accept_price_changed") return null;
    const next = Number(data.errorParams?.autoAcceptPrice);
    invalidateTransferListings2176();
    return { price: next > 0 ? next : null };
  }
  // #2176: PUT /api/transfers/:id/auto-accept-price. null fjerner auto-prisen.
  function putAutoPrice(listingId, token, expected) {
    return apiFetch(`${API}/api/transfers/${listingId}/auto-accept-price`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ auto_accept_price: autoPrice, expected_auto_accept_price: expected }),
    });
  }

  async function submit() {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const autoChanged = autoEnabled && autoPrice !== (listing ? savedAutoPrice : null);
      // Hæves udbudsprisen, saettes auto-prisen foerst, ellers afviser PATCH at
      // udbudsprisen overstiger den gamle auto-pris. Ellers PATCH foerst.
      const autoFirst = !!listing && autoChanged && price > listing.asking_price;
      if (autoFirst) {
        const autoRes = await putAutoPrice(listing.id, session?.access_token, savedAutoPrice);
        if (autoRes.networkError) { flashResult(false, t("auth:error.connectionFailed")); return; }
        if (!autoRes.ok) {
          const conflict = serverAutoConflict(autoRes.data);
          if (conflict) setListing((l) => (l ? { ...l, auto_accept_price: conflict.price } : l));
          flashResult(false, `${t("sellRider.toast.autoNotSaved")} ${autoApiError(autoRes.data)}`);
          return;
        }
        invalidateTransferListings2176();
        setListing({ ...listing, auto_accept_price: autoPrice });
      }
      const res = await apiFetch(
        listing ? `${API}/api/transfers/${listing.id}` : `${API}/api/transfers`,
        {
          method: listing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify(listing ? { asking_price: price } : { rider_id: rider.id, asking_price: price }),
        }
      );
      // #5242: catch'en herunder viste FOER "auth:error.connectionFailed" ved en
      // transportfejl; grenen genindfoeres eksplicit (#5322).
      if (res.networkError) {
        flashResult(false, t("auth:error.connectionFailed"));
        return;
      }
      const data = res.data || {};
      if (res.ok) {
        // #5089: den delte transferliste er nu stale — ryd den, saa naeste
        // profil-mount ser den nye/ændrede listing i stedet for TTL-kopien.
        invalidateTransferListings2176();
        let nextListing = listing ? { ...listing, asking_price: price, ...(autoFirst ? { auto_accept_price: autoPrice } : {}) } : data;
        let autoError = /** @type {string | null} */ (null);
        let keepOpen = false;
        if (autoChanged && !autoFirst) {
          // Listingen staar, selv hvis auto-prisen fejler: vis fejlen, ret bagefter.
          const autoRes = await putAutoPrice(nextListing.id, session?.access_token, listing ? savedAutoPrice : null);
          if (autoRes.ok) nextListing = { ...nextListing, auto_accept_price: autoPrice };
          else {
            const conflict = serverAutoConflict(autoRes.data);
            if (conflict) { keepOpen = true; nextListing = { ...nextListing, auto_accept_price: conflict.price }; }
            autoError = autoRes.networkError ? t("auth:error.connectionFailed") : autoApiError(autoRes.data);
          }
        }
        setListing(nextListing);
        setShow(keepOpen);
        if (autoError) flashResult(false, `${t("sellRider.toast.autoNotSaved")} ${autoError}`);
        else flashResult(true, listing ? t("sellRider.toast.priceUpdated") : t("sellRider.toast.listed"));
        // #3490: siden viser nu udbudsprisen i hero-banneret uanset ejerskab —
        // hold det i sync med det man lige listede/ændrede, uden at vente på et
        // fuldt loadRider() (som TransferListButton ellers ikke selv trigger'er).
        onChanged?.();
      } else {
        // #5242: samme 401/429-fallback som SwapOfferButton.sendSwap() ovenfor.
        flashResult(false, `${t("sellRider.toast.errorPrefix")} ${resolveApiError(data, t, t("errors:generic.unknown"))}`);
      }
    } catch {
      flashResult(false, t("auth:error.connectionFailed"));
    } finally {
      setLoading(false);
    }
  }

  async function removeListing() {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/transfers/${listing.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      // #5242: samme netvaerksfejl-fix som submit() ovenfor.
      if (res.networkError) {
        flashResult(false, t("auth:error.connectionFailed"));
        return;
      }
      const data = res.data || {};
      if (res.ok) {
        invalidateTransferListings2176(); // #5089
        setListing(null);
        setAutoPrice(null);
        setAutoFormatBad(false); // Codex P2: en ugyldig auto-pris maa ikke blokere den naeste formular
        setPrice(getRiderMarketValue(rider));
        setShow(false);
        flashResult(true, t("sellRider.toast.removed"));
        onChanged?.(); // #3490: hero-banneret skal forsvinde med det samme
      } else {
        // #5242: samme 401/429-fallback som SwapOfferButton.sendSwap() ovenfor.
        flashResult(false, `${t("sellRider.toast.errorPrefix")} ${resolveApiError(data, t, t("errors:generic.unknown"))}`);
      }
    } catch {
      flashResult(false, t("auth:error.connectionFailed"));
    } finally {
      setLoading(false);
      setConfirmRemove(false);
    }
  }

  return (
    <div className="contents">
      {result && (
        <div className={`${ACTION_PANEL} px-3 py-2 rounded-cz text-sm border
          ${result.ok ? "bg-cz-success-bg text-cz-success border-cz-success/30" : "bg-cz-danger-bg text-cz-danger border-cz-danger/30"}`}>
          {result.msg}
        </div>
      )}
      {listing ? (
        <div className={`${ACTION_PANEL} rounded-cz border border-cz-border bg-cz-subtle p-3 flex flex-col gap-2`}>
          <p className="text-cz-2 text-sm">
            {t("sellRider.listedStatus", { amount: formatNumber(listing.asking_price) })}
          </p>
          {autoEnabled && savedAutoPrice !== null && (
            <p className="text-cz-2 text-sm" data-testid="seller-auto-price-status">
              {t("sellRider.autoStatus", { amount: formatNumber(savedAutoPrice) })}
            </p>
          )}
          {confirmRemove ? (
            <div className="flex gap-2">
              <button onClick={removeListing} disabled={loading}
                className="flex-1 min-h-[44px] py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm font-medium disabled:opacity-50 transition-all">
                {loading ? "..." : t("sellRider.confirmRemove")}
              </button>
              <button onClick={() => setConfirmRemove(false)} disabled={loading}
                className="flex-1 min-h-[44px] py-2 bg-cz-card text-cz-2 border border-cz-border rounded-cz text-sm hover:text-cz-1 disabled:opacity-50 transition-all">
                {t("sellRider.cancel")}
              </button>
            </div>
          ) : (
            <div className="flex gap-2">
              <button onClick={() => setShow(!show)}
                className="flex-1 min-h-[44px] py-2 bg-cz-card text-cz-2 border border-cz-border rounded-cz text-sm font-medium hover:text-cz-1 hover:border-cz-accent/40 transition-all">
                {show ? t("sellRider.hideEdit") : t(autoEnabled ? "sellRider.editPrices" : "sellRider.editPrice")}
              </button>
              <button onClick={() => { setShow(false); setConfirmRemove(true); }}
                className="flex-1 min-h-[44px] py-2 bg-cz-card text-cz-2 border border-cz-border rounded-cz text-sm font-medium hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30 transition-all">
                {t("sellRider.remove")}
              </button>
            </div>
          )}
        </div>
      ) : (
        <button type="button" onClick={() => setShow(!show)} className={`${triggerClass(show)} inline-flex items-center gap-1`}>
          <ExchangeIcon size={14} aria-hidden="true" />
          {t("sellRider.buttonOpen")}
        </button>
      )}
      {show && (
        <div className={`${ACTION_PANEL} flex flex-col gap-2`}>
          <p className="text-cz-3 text-xs">{t("sellRider.description")}</p>
          <AmountInput value={price}
            onValueChange={v => setPrice(v)}
            placeholder={t("sellRider.pricePlaceholder")}
            data-testid="transfer-list-price-input"
            className="w-full min-h-[44px] bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-base sm:text-sm focus:outline-hidden focus:border-cz-accent" />
          {autoEnabled && (
            <div className="flex flex-col gap-1">
              <label htmlFor="transfer-list-auto-price-input" className="text-cz-2 text-xs">{t("sellRider.autoLabel")}</label>
              <AmountInput value={autoPrice}
                id="transfer-list-auto-price-input"
                onValueChange={(v, meta) => { setAutoPrice(v); setAutoFormatBad(!meta.isValid); }}
                data-testid="transfer-list-auto-price-input" placeholder={undefined} errorMessage={undefined}
                aria-describedby="transfer-list-auto-price-help"
                aria-invalid={autoInvalid || undefined}
                className={`w-full min-h-[44px] bg-cz-subtle border rounded-cz px-3 py-2 text-cz-1 font-mono text-base sm:text-sm focus:outline-hidden ${autoBelowAsking ? "border-cz-danger focus:border-cz-danger" : "border-cz-border focus:border-cz-accent"}`} />
              {autoBelowAsking && <p role="alert" className="text-cz-danger text-xs" data-testid="transfer-list-auto-price-error">{t("sellRider.autoInvalid")}</p>}
              <p id="transfer-list-auto-price-help" className="text-cz-3 text-xs">{t("sellRider.autoHelp")}</p>
              {listing && <p className="text-cz-3 text-xs">{t("sellRider.autoEditHint")}</p>}
            </div>
          )}
          <button onClick={submit} disabled={loading || priceInvalid || autoInvalid}
            className={buttonClass({ variant: "primary", fullWidth: true })}>
            {loading ? t("sellRider.sending") : listing ? t(autoEnabled ? "sellRider.submitUpdatePrices" : "sellRider.submitUpdate") : t("sellRider.submit")}
          </button>
        </div>
      )}
    </div>
  );
}

// #254: Bid-panel på rytter-profil — Apple HIG sizing (≥44px), comfortable density
// matching AuctionCard. Bruger samme useAuctionBidding-hook som AuctionRow + AuctionCard
// så bid-flowet er identisk: balance-gate → confirm-modal → race-confirm ved 409.
// #9181: samme beregning i første render og hvert sekund derefter. Før var
// teksten tom i første billede, og linjen voksede 14 px et billede senere.
// urgent: null = uændret (en afsluttet/udløbet auktion beholder sin farve).
/** @param {any} end @param {any} status @param {any} t @param {boolean} [paused] */
function countdownState(end, status, t, paused = false) {
  if (status === "completed") return { text: t("countdown.completed"), urgent: null, msLeft: null };
  if (paused) return { text: t("countdown.paused"), urgent: false, msLeft: null }; // #8875
  const diff = new Date(end) - new Date();
  if (diff <= 0) return { text: t("countdown.expired"), urgent: null, msLeft: diff };
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const s = Math.floor((diff % 60000) / 1000);
  const text = h > 0 ? t("countdown.hoursMinutes", { h, m }) : m > 0 ? t("countdown.minutesSeconds", { m, s }) : t("countdown.seconds", { s });
  return { text, urgent: diff < 600000, msLeft: diff };
}

/** @param {{ end: any, status: any, paused?: boolean }} props */
function AuctionCountdown({ end, status, paused = false }) {
  const { t } = useTranslation("rider");
  // #2577: sidste 10s vises som countdown-ring i stedet for tekst (msLeft).
  const [{ text, urgent, msLeft }, setCountdown] = useState(() => {
    const first = countdownState(end, status, t, paused);
    return { ...first, urgent: first.urgent ?? false };
  });
  useEffect(() => {
    const update = () => setCountdown((prev) => {
      const next = countdownState(end, status, t, paused);
      return {
        text: next.text,
        urgent: next.urgent ?? prev.urgent,
        // En afsluttet auktion rører ikke ringens tid, som før.
        msLeft: status === "completed" ? prev.msLeft : next.msLeft,
      };
    });
    update();
    if (status === "completed") return undefined;
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [end, status, t, paused]);
  if (status !== "completed" && msLeft != null && msLeft > 0 && msLeft <= 10000) {
    return <CountdownRing closesAt={end} />;
  }
  return (
    <span className={`font-mono font-bold text-base tabular-nums ${urgent ? "text-cz-danger animate-pulse" : "text-cz-2"}`}>
      {text}
    </span>
  );
}

function RiderBidPanel({ auction, myTeamId, myBalance, reservedBalance, seniorCount, seniorLeads = 0, academySquadCounts, riderBirthdate, riderName, onBid, onSetProxy, onRemoveProxy, requestBidConfirm, isFlashing, seasonYear }) {
  // "auctions" loades med så hookets fejltekst (auctions:error.insufficientBalance)
  // kan resolves — uden den kastede klient-gaten TypeError (t var ikke givet videre)
  // og spilleren så ingen fejl overhovedet (#1184).
  // #2719: "common" tilføjet — knappernes loading-label bruger common:actions.
  const { t } = useTranslation(["rider", "auctions", "common"]);
  const r = auction?.rider;
  // #9181: panelet vises nu sammen med profilen, ofte før holdet er hentet.
  // Uden hold-id må intet matche: en auktion uden fører gav null === null og
  // viste "Du fører" og "Hæv" til alle, indtil holdet kom.
  const teamKnown = myTeamId != null;
  const isMyRider = teamKnown && r?.team_id === myTeamId;
  const seasonChange = useAuctionSeasonChange(); // #8875
  const paused = Boolean(seasonChange?.paused) && auction.status !== "completed";
  const isSeller  = teamKnown && isManagerSeller(auction, myTeamId);
  const imWinning = teamKnown && getAuctionLeaderId(auction) === myTeamId;
  const canBid    = !isMyRider && auction.status !== "completed";
  const wasOverbid = !imWinning && !isSeller && auction.myHighestBid != null && auction.current_bidder_id != null;
  // #3066: samme bud-plads-gate som AuctionsPage.jsx (AuctionRow/AuctionCard) —
  // rytterprofilens bud-panel manglede den helt, så et bud der er GARANTERET
  // afvist af serveren (fuld trup) kunne sendes uden forklaring. Et forsvars-
  // bud (imWinning) blokeres aldrig — du fører allerede.
  const bidRoom = computeBidRoom({ isYouth: auction.is_youth, seniorCount, seniorLeads, leadsThis: imWinning && holdsSeniorSeat(auction), heldSquad: imWinning ? auction.reservation_squad : null, academySquadCounts, birthdate: riderBirthdate, seasonYear });
  const roomBlocked = canBid && !imWinning && bidRoom.blocked;

  const {
    minBid, myProxy,
    bidAmount, setBidAmount, bidStatus, errorText, warningText,
    proxyExpanded, setProxyExpanded, proxyInput, setProxyInput,
    proxyStatus, proxyErrorText, bidBlock, proxyBlock, bidFieldMessageId, proxyFieldMessageId, resetBidText, resetProxyText,
    handleBid, handleSaveProxy, handleRemoveProxy,
  } = useAuctionBidding({
    auction, myBalance, reservedBalance, myTeamId, onBid, onSetProxy, onRemoveProxy, requestBidConfirm,
    riderName: riderName || t("auctionPanel.riderNameFallback"),
    // #2700: pensions-advarsel i bud-bekræftelsen — se useAuctionBidding.js.
    birthdate: r?.birthdate, seasonYear,
    t,
  });

  return (
    <div className={`rounded-cz border p-4 ${imWinning ? "border-cz-accent/40 bg-cz-accent/4" : "border-cz-border bg-cz-subtle"}`}>
      <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
        <p className={`inline-flex items-center gap-1 text-cz-3 text-xs uppercase tracking-widest ${SENTENCE_CASE}`}><LightningIcon size={12} aria-hidden="true" />{t("auctionPanel.activeLabel")}</p>
        <div className="flex items-center gap-1.5 flex-wrap">
          {imWinning && <span className={`text-3xs uppercase bg-cz-accent/15 text-cz-accent-t px-2 py-0.5 rounded font-semibold ${SENTENCE_CASE}`}>{t("auctionPanel.badges.leading")}</span>}
          {isSeller && <span className={`text-3xs uppercase bg-cz-info-bg text-cz-info px-2 py-0.5 rounded font-semibold ${SENTENCE_CASE}`}>{t("auctionPanel.badges.selling")}</span>}
          {wasOverbid && <span className={`text-3xs uppercase bg-cz-danger-bg text-cz-danger px-2 py-0.5 rounded font-semibold ${SENTENCE_CASE}`}>{t("auctionPanel.badges.outbid")}</span>}
          {auction.status === "extended" && <span className={`text-3xs uppercase bg-cz-warning-bg text-cz-warning px-2 py-0.5 rounded ${SENTENCE_CASE}`}>{t("auctionPanel.badges.extended")}</span>}
          {auction.is_flash && <span className={`text-3xs uppercase bg-cz-danger-bg text-cz-danger px-2 py-0.5 rounded ${SENTENCE_CASE}`}>{t("auctionPanel.badges.flash")}</span>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 mb-3">
        <div className={`bg-cz-card rounded-cz px-3 py-2 ${isFlashing ? "cz-pulse-flash" : ""}`}>
          <p className={`text-cz-3 text-3xs uppercase tracking-wider ${SENTENCE_CASE}`}>{t("auctionPanel.highestBid")}</p>
          <p className="text-cz-1 font-mono font-bold text-base">
            {formatNumber(auction.current_price)} CZ$
          </p>
          {getAuctionLeaderName(auction) && !imWinning && (
            <p className="text-cz-3 text-3xs truncate">{getAuctionLeaderName(auction)}</p>
          )}
        </div>
        <div className="bg-cz-card rounded-cz px-3 py-2">
          <p className={`text-cz-3 text-3xs uppercase tracking-wider ${SENTENCE_CASE}`}>{t("auctionPanel.timeLeft")}</p>
          <AuctionCountdown end={auction.calculated_end} status={auction.status} paused={paused} />
          <p className="text-cz-3 text-3xs truncate">{t("auctionPanel.sellerPrefix", { name: getAuctionSellerLabel(auction) })}</p>
        </div>
      </div>

      {canBid && paused && seasonChange ? (
        <AuctionPauseNotice change={seasonChange} />
      ) : !canBid ? (
        <p className="text-cz-3 text-xs text-center py-2">
          {isSeller ? t("auctionPanel.cannotBidOwn") : t("auctionPanel.fallbackDash")}
        </p>
      ) : roomBlocked ? (
        <BidRoomBlockNotice reason={bidRoom.reason} squad={bidRoom.academySquad} max={bidRoom.academyMax} t={t} />
      ) : (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <AmountInput
              value={bidAmount}
              onValueChange={(v, meta) => setBidAmount(v ?? 0, meta)}
              feedbackId={bidFieldMessageId}
              onTextDiscarded={resetBidText}
              aria-label={t("auctionPanel.bidInputAria")}
              wrapperClassName="min-w-0"
              className="w-full min-h-[44px] bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-base focus:outline-hidden focus:border-cz-accent"
            />
            <button
              type="button"
              onClick={handleBid}
              disabled={bidStatus === "loading"}
              {...bidBlock.blockedProps}
              aria-label={imWinning ? t("auctionPanel.bidRaiseAria") : t("auctionPanel.bidPlaceAria")}
              className={`${bidStatus === "error" || bidStatus === "success" || imWinning
                ? `min-h-[44px] px-4 py-2 rounded-cz text-sm font-semibold transition-colors border ${
                    bidStatus === "error" ? "bg-cz-danger-bg text-cz-danger border-cz-danger/30" :
                    bidStatus === "success" ? "bg-cz-success-bg text-cz-success border-cz-success/30" :
                    "bg-cz-accent/10 text-cz-accent-t border-cz-accent/40 hover:bg-cz-accent/25"} disabled:opacity-50`
                : buttonClass({ variant: "primary" })} whitespace-nowrap aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`}>
              {bidStatus === "loading" ? t("common:actions.loadingShort") : bidStatus === "error" ? t("auctionPanel.bidError") : bidStatus === "success" ? <CheckIcon size={16} aria-hidden="true" /> : imWinning ? t("auctionPanel.bidRaise") : t("auctionPanel.bidPlace")}
            </button>
          </div>
          <p className="text-3xs text-cz-3">{t("auctionPanel.minBid", { amount: formatNumber(minBid) })}</p>
          <BlockedNote id={bidBlock.reasonId} pulseKey={bidBlock.pulseKey} className="text-2xs">
            {bidBlock.reason}
          </BlockedNote>
          {bidStatus === "error" && errorText && <p className="text-2xs text-cz-danger">{errorText}</p>}
          {warningText && <p className="text-2xs text-cz-warning leading-snug">{warningText}</p>}

          {/* Autobud-loft */}
          <div className="mt-1">
            {myProxy && !proxyExpanded ? (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-3xs bg-cz-success-bg text-cz-success px-2 py-1 rounded-cz-pill">
                  {t("auctionPanel.proxy.display", { amount: formatNumber(myProxy) })}
                </span>
                <button
                  onClick={() => setProxyExpanded(true)}
                  aria-label={t("auctionPanel.proxy.editAria")}
                  className="min-h-[44px] px-3 text-xs text-cz-3 hover:text-cz-2"
                >
                  {t("auctionPanel.proxy.edit")}
                </button>
                <button
                  type="button"
                  onClick={handleRemoveProxy}
                  disabled={proxyStatus === "loading"}
                  aria-label={t("auctionPanel.proxy.removeAria")}
                  className="min-h-[44px] px-3 text-xs text-cz-3 hover:text-cz-danger disabled:opacity-50"
                >
                  {proxyStatus === "loading" ? t("common:actions.loadingShort") : t("auctionPanel.proxy.remove")}
                </button>
              </div>
            ) : !proxyExpanded ? (
              <button
                onClick={() => setProxyExpanded(true)}
                aria-label={t("auctionPanel.proxy.addAria")}
                className="min-h-[44px] rounded-cz border border-cz-accent/50 bg-cz-accent/10 px-3 text-xs font-bold text-cz-accent-t hover:bg-cz-accent/20"
              >
                {t("auctionPanel.proxy.addButton")}
              </button>
            ) : (
              <div className="flex flex-col gap-1">
                <div className="flex items-start gap-2">
                  <AmountInput
                    value={proxyInput}
                    onValueChange={(v, meta) => setProxyInput(v ?? 0, meta)}
                    feedbackId={proxyFieldMessageId}
                    onTextDiscarded={resetProxyText}
                    placeholder={t("auctionPanel.proxy.inputPlaceholder")}
                    aria-label={t("auctionPanel.proxy.inputAria")}
                    wrapperClassName="min-w-0 w-32"
                    className="w-full min-h-[44px] bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-base focus:outline-hidden focus:border-cz-accent"
                  />
                  <button
                    type="button"
                    onClick={handleSaveProxy}
                    disabled={proxyStatus === "loading"}
                    {...proxyBlock.blockedProps}
                    aria-label={t("auctionPanel.proxy.saveAria")}
                    className={`min-h-[44px] px-3 py-2 rounded-cz text-xs font-bold whitespace-nowrap
                      ${proxyStatus === "error" ? "bg-cz-danger-bg text-cz-danger border border-cz-danger/30" :
                        proxyStatus === "saved" ? "bg-cz-success-bg text-cz-success border border-cz-success/30" :
                        "bg-cz-card border border-cz-border text-cz-2 hover:border-cz-accent hover:text-cz-accent-t"}
                      disabled:opacity-50 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`}>
                    {proxyStatus === "loading" ? t("common:actions.loadingShort") : proxyStatus === "error" ? t("auctionPanel.proxy.error") : proxyStatus === "saved" ? t("auctionPanel.proxy.saved") : t("auctionPanel.proxy.save")}
                  </button>
                  <button
                    onClick={() => setProxyExpanded(false)}
                    aria-label={t("auctionPanel.proxy.cancelAria")}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center text-xs text-cz-3 hover:text-cz-2"
                  >
                    <XIcon size={14} aria-hidden="true" />
                  </button>
                </div>
                <BlockedNote id={proxyBlock.reasonId} pulseKey={proxyBlock.pulseKey} className="text-2xs">
                  {proxyBlock.reason}
                </BlockedNote>
                {proxyStatus === "error" && proxyErrorText && (
                  <p className="text-2xs text-cz-danger leading-tight">{proxyErrorText}</p>
                )}
              </div>
            )}
            {/* Fejl fra "fjern autobud" — panelet er foldet sammen når man fjerner. */}
            {!proxyExpanded && proxyStatus === "error" && proxyErrorText && (
              <p className="text-2xs text-cz-danger leading-tight mt-1">{proxyErrorText}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** @param {{ rider: any, auctionLabel: any, onStart: any, ddActive: any, isOwnRider: any, mustEndBefore?: string | null }} props */
function AuctionButton({ rider, auctionLabel, onStart, ddActive, isOwnRider, mustEndBefore = null }) {
  // "errors" tilføjet til de fire delte errors:api.auction_end_*-tekster —
  // samme strenge som holdsidens vælger (#2884), ikke en ny kopi.
  const { t } = useTranslation(["rider", "errors"]);
  const riderValue      = getRiderMarketValue(rider);
  // Ejer-feedback 3/7: pris-formularen var altid udfoldet og fyldte hero'en —
  // nu en kompakt trigger-knap der folder formularen ud (samme mønster som
  // salgs-/bud-knapperne).
  const [open, setOpen]             = useExclusivePanel("auction");
  const [price, setPrice]           = useState(riderValue);
  const [loading, setLoading]       = useState(false);
  const [flash, setFlash]           = useState(false);
  // #3184: tastefejl-værn — ciffer-drop-mønster mellem startpris og Værdi.
  // Kun relevant for egne ryttere: AI/fri-rytter-gulvet (price >= riderValue,
  // se priceError herunder) udelukker allerede enhver "for lidt"-pris.
  const [typoWarning, setTypoWarning] = useState(null);
  // #3786: samme sluttidspunkt-vælger som holdsidens RiderActionModal (#2884)
  // — manglede HELT her, så en auktion startet fra rytterprofilen altid fik
  // serverens globale standard-varighed uden at spilleren kunne se eller
  // vælge den. active=open: intet netværkskald før panelet rent faktisk er
  // foldet ud.
  const { auctionWindow, endWall, setEndWall, endTimeIssue, endHours, endsAtIso } =
    useAuctionEndTimeSelector({ active: open, minHours: rider?.team_id ? null : FREE_AGENT_MIN_HOURS, mustEndBefore });
  // #8875: ingen knap, der altid vil fejle. En flash-auktion (30 min) kan nås længst.
  const seasonChange = useAuctionSeasonChange();
  const retiree = retireeAuctionLimit(mustEndBefore, { minHours: rider?.team_id ? (ddActive ? 0.5 : DEFAULT_MIN_HOURS) : FREE_AGENT_MIN_HOURS });

  // Egne ryttere: pris må være mellem 0 og Værdi (ikke over). AI/fri rytter: Værdi er gulvet.
  // price === null (ugyldigt/ikke-parsbart format, #3495) tælles altid som fejl
  // — ellers ville et ugyldigt tal ikke coerce til noget der fejler tjekket.
  const priceField = useAmountFieldMessage();
  const priceError      = price == null || (isOwnRider ? (price > riderValue || price < 0) : (price < riderValue));

  // #3628: try/finally om onStart. Uden det kørte setLoading(false) aldrig når
  // kalderens fetch kastede på et tabt net — knappen blev stående på "Starter..."
  // OG er disabled={loading}, så spilleren hverken kunne se fejlen eller prøve
  // igen. Fejlbeskeden hører hjemme hos onStart (der ejer auctionError-fladen);
  // her ejer vi kun loading-flaget, så her ryddes kun det. Samme rollefordeling
  // som useAuctionBidding fik i #3619.
  // #3786: kun med når spilleren faktisk har valgt et gyldigt tidspunkt — flash
  // har sin egen faste 30-min-længde og må ikke kombineres (samme betingelse
  // som TeamPage.jsx's startAuction).
  const endsAtForSubmit = !(ddActive && flash) ? endsAtIso : null;

  async function submitAuction() {
    setLoading(true);
    try {
      await onStart(price, flash, endsAtForSubmit);
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit() {
    if (isOwnRider) {
      const typo = detectStartPriceTypo(price, rider);
      if (typo.suspected) { setTypoWarning(typo); return; }
    }
    submitAuction();
  }

  // Below the other buttons, so the row stays whole.
  if (seasonChange?.paused) return <AuctionPauseNotice change={seasonChange} className="order-last" />;
  if (retiree && !retiree.possible) return <RetireeAuctionNotice limit={retiree} className="order-last" />;

  return (
    <div className="contents">
      <button type="button" onClick={() => setOpen(!open)} className={triggerClass(open)}>
        {auctionLabel}
      </button>
      {open && (
        <div className={ACTION_PANEL}>
          {retiree && <RetireeAuctionNotice limit={retiree} className="mb-3" />}
          {/* #7220: flash (30 min) findes ikke for fri-transfer-ryttere. */}
          {ddActive && rider?.team_id && (
            <label className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 mb-3 cursor-pointer select-none">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={flash} onChange={e => setFlash(e.target.checked)}
                  className="rounded accent-cz-danger" />
                <span className="inline-flex items-center gap-1 text-sm text-cz-danger font-medium"><LightningIcon size={13} aria-hidden="true" />{t("auctionStart.flash.label")}</span>
              </div>
              <span className="text-xs text-cz-3 sm:ms-0 ms-6">{t("auctionStart.flash.hint")}</span>
            </label>
          )}
          {/* #3786: skjult under flash-auktion, som har sin egen faste 30-min-
              længde — samme betingelse som holdsidens vælger. */}
          {auctionWindow && !(ddActive && flash) && (
            <div className="mb-3">
              <label htmlFor="rider-auction-end-time" className="block text-cz-2 text-xs mb-1">
                {t("auctionStart.end.label")}
              </label>
              <input
                id="rider-auction-end-time"
                type="datetime-local"
                value={endWall}
                onChange={e => setEndWall(e.target.value)}
                data-testid="rider-auction-end-time-input"
                className={`w-full min-h-[44px] bg-cz-subtle border rounded-cz px-3 py-2 text-cz-1 text-base sm:text-sm font-mono focus:outline-hidden
                  ${endTimeIssue
                    ? "border-cz-danger/40 focus:border-cz-danger"
                    : "border-cz-border focus:border-cz-accent"}`} />
              <p className="text-cz-3 text-xs mt-1">
                {t("auctionStart.end.hint", { min: auctionWindow.min_hours, max: auctionWindow.max_hours })}
                {endHours && ` ${t("auctionStart.end.windowHint", { open: formatHour(endHours.openHour), close: formatHour(endHours.closeHour) })}`}
              </p>
              {/* #2884/#3786: samme fire beskeder som serveren afviser med
                  (errors:api.*) — ét sted at rette, samme ordlyd før og efter
                  POST'en, uanset hvilket flow spilleren startede auktionen fra. */}
              {endTimeIssue && (
                <p className="text-cz-danger text-xs mt-1" data-testid="rider-auction-end-time-error">
                  {t(`errors:api.auction_${endTimeIssue.code === "invalid_end_time" ? "end_invalid" : endTimeIssue.code}`, {
                    minHours: endTimeIssue.minHours,
                    maxHours: endTimeIssue.maxHours,
                    openHour: formatHour(endTimeIssue.openHour),
                    closeHour: formatHour(endTimeIssue.closeHour),
                    boundaryAt: endTimeIssue.boundaryAt,
                  })}
                </p>
              )}
            </div>
          )}
          <div className="flex flex-col sm:flex-row sm:items-start gap-2">
            <AmountInput
              value={price}
              onValueChange={(v, meta) => { setPrice(v); priceField.track(meta); }}
              onTextDiscarded={priceField.reset}
              data-testid="auction-start-price-input"
              wrapperClassName="min-w-0 flex-1"
              className={`w-full min-h-[44px] bg-cz-subtle border rounded-cz px-3 py-2 text-cz-1 text-base sm:text-sm font-mono focus:outline-hidden
                ${priceError
                  ? "border-cz-danger/40 focus:border-cz-danger"
                  : "border-cz-border focus:border-cz-accent"}`}
            />
            <button
              onClick={handleSubmit}
              disabled={loading || priceError || Boolean(!(ddActive && flash) && endTimeIssue)}
              className={`${buttonClass({ variant: flash ? "danger" : "primary" })} w-full sm:w-auto`}>
              {loading ? t("auctionStart.buttons.loading") : flash ? t("auctionStart.buttons.startFlash") : t("auctionStart.buttons.start")}
            </button>
          </div>
          {/* Er teksten ugyldig, viser feltet selv beskeden (#9409: kun én besked). */}
          {priceError && !priceField.invalid && (
            <p className="text-cz-danger text-xs mt-1.5">
              {t(isOwnRider ? "auctionStart.priceErrorOwn" : "auctionStart.priceError", { amount: formatNumber(riderValue) })}
            </p>
          )}
        </div>
      )}
      <StartPriceTypoGuardModal
        show={!!typoWarning}
        riderName={rider?.firstname ? `${rider.firstname} ${rider.lastname}` : undefined}
        price={price}
        marketValue={typoWarning?.suggestedValue ?? riderValue}
        busy={loading}
        onDismiss={() => setTypoWarning(null)}
        onFix={() => { setPrice(typoWarning?.suggestedValue ?? riderValue); setTypoWarning(null); }}
        onConfirm={() => { setTypoWarning(null); submitAuction(); }}
      />
    </div>
  );
}

/**
 * @typedef {{ teamId: string | null, balance: number, reserved: number | null, seniorCount: number | null, seniorLeads: number, academySquadCounts: any }} TeamSnapshot
 */

// #9181: profilen venter hoejst saa laenge paa markedsfeltet (auktion med
// holdets eget loft og bud, salgsliste) og holdets svar; derefter vises den, og
// markedsfeltet bliver staaende i ventetilstand, til det sidste svar er kommet.
const PROFILE_WAIT_MS = 2000;
// #9213: svarer holdet slet ikke, vises markedsfeltet uden holdets egne data
// efter dette loft, så spilleren ikke står med et skelet til næste reload.
const TEAM_WAIT_MS = 10_000;

// Fanerne der læser træningshistorikken (RiderTrainingTab, RiderDevelopmentTab).
const TRAINING_HISTORY_TABS = ["training", "development"];

export default function RiderStatsPage() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  // #3203: initial fane fra ?tab= hvis gyldig (deep-link fra spejder-historik/
  // andre flader), ellers uændret default "overview". Kun læst ved mount —
  // efterfølgende navigation via fanebjælken styrer som hidtil via setTab.
  const [tab, setTab] = useState(() => {
    const requested = searchParams.get("tab");
    return VALID_RIDER_TABS.includes(requested) ? requested : "overview";
  });
  const training = useTraining();
  // #9056: historikken (ca. 5 MB for et gennemsnitshold) hentes først, når en fane
  // der viser den, er åben. Én gang hentet bliver den stående for resten af besøget.
  const trainingHistory = useTrainingHistory({ enabled: TRAINING_HISTORY_TABS.includes(String(tab)) });
  // #8755: rosteret overlever key={id}-remountet, saa switcher-baren ikke
  // forsvinder (og pile-taster tabes) mens naeste rytters trup hentes igen.
  const [lastRoster, setLastRoster] = useState(/** @type {Array<{ id: string, firstname?: string, lastname?: string }>} */ ([]));
  // #9181: holdets svar overlever ogsaa remountet, saa bladring i switcher-
  // baren ikke venter paa hele hold-kaeden igen; det friske svar hentes stadig.
  const [lastTeam, setLastTeam] = useState(/** @type {TeamSnapshot | null} */ (null));
  return <RiderStats key={id} tab={tab} setTab={setTab} training={training} trainingHistory={trainingHistory} initialRoster={lastRoster} onRoster={setLastRoster} initialTeam={lastTeam} onTeam={setLastTeam} />;
}

/**
 * @param {{
 *   tab: string | null,
 *   setTab: (tab: string | null) => void,
 *   training: ReturnType<typeof useTraining>,
 *   trainingHistory: ReturnType<typeof useTrainingHistory>,
 *   initialRoster: Array<{ id: string, firstname?: string, lastname?: string }>,
 *   onRoster: (roster: Array<{ id: string, firstname?: string, lastname?: string }>) => void,
 *   initialTeam?: TeamSnapshot | null,
 *   onTeam?: (team: TeamSnapshot) => void,
 * }} props
 */
function RiderStats({ tab, setTab, training, trainingHistory, initialRoster, onRoster, initialTeam = null, onTeam }) {
  const { id } = useParams();
  // #8069 T02: handlingsraekkens formularer deler EN aaben-plads (een guld-knap).
  const panelSlot = usePanelSlotState();
  const navigate = useNavigate();
  const { t } = useTranslation("rider");
  const { t: tTypes } = useTranslation("riderTypes");
  const reputationOn = useRiderReputation();

  const scouting = useScouting();
  // #3071: sæson-referenceår (samme mønster som resten af appens sæson-hentning)
  // — erstatter det tidligere wall-clock `new Date().getFullYear()` nedenfor.
  const seasonYear = useActiveSeasonYear();
  // #3496 punkt 3: genvej til et åbent transfer-tilbud på DENNE rytter, på
  // samme måde som en aktiv auktion allerede vises på rytter-siden (se
  // activeAuction/RiderBidPanel nedenfor). Samme kanoniske "skal handles"-kilde
  // som Indbakken/Dashboard (#271 Slice A) — ingen dupliceret pending-logik.
  const { pending: pendingActions } = useActionSummary();
  const [rider, setRider]                   = useState(null);
  const [onWatchlist, setOnWatchlist]       = useState(false);
  const [watchlistId, setWatchlistId]       = useState(null);
  const [watchlistCount, setWatchlistCount] = useState(0);
  // #2748: definitivt pensions-varsel (motoren har allerede besluttet det, blot
  // ikke anvendt endnu) — hentet separat fra det direkte Supabase-select ovenfor,
  // fordi selve beslutningen kræver den SAMME seedede motor-logik som backend
  // bruger ved cutover (announcedRetirementAfterSeason, riderProgression.js) og
  // derfor ikke kan genberegnes rent i klienten.
  const [retirementStatus, setRetirementStatus] = useState(/** @type {import("../lib/retirementNotice.ts").RetirementStatus | null} */ (null));
  const announcedRetirement = Boolean(retirementStatus?.announced_retirement);
  const [visits, setVisits]                 = useState(null);
  const [seasonResults, setSeasonResults]   = useState(/** @type {Awaited<ReturnType<typeof fetchAllRiderSeasonRows>> | null} */ (null));
  const [reputationEvents, setReputationEvents] = useState([]);
  // Fejl-flag for resultat-hentningen (#1338-princippet): en query-fejl må ikke
  // ligne "ingen resultater" eller stille trunkerede totaler.
  const [marketLoading, setMarketLoading]   = useState(true);
  // #2000 Interesse: null = loader (fanen viser spinner, ikke "ingen interesse").
  const [interest, setInterest]             = useState(null);
  const [loading, setLoading]               = useState(true);
  // #9181: verdensmester-troejen og talentmaerket staar i profilens hoved og kom
  // efter visning (44-48 px hop hver paa telefon). Opslagene startes her, samtidig
  // med rytteren, og profilen venter paa dem hoejst 1 s efter, at rytteren selv er
  // hentet (paa langsomt net kom de ellers efter et loft talt fra mount). Allerede
  // hentet (fx ved navigation fra en anden rytter) = ingen ventetid.
  const championTitlesLoaded = useChampionTitlesLoaded();
  const talentMarksLoaded = useTalentMarksLoaded();
  const [heroMarksWaitExpired, setHeroMarksWaitExpired] = useState(false);
  useEffect(() => {
    if (loading) return undefined;
    const timer = setTimeout(() => setHeroMarksWaitExpired(true), HERO_MARKS_MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  const heroMarksPending = !(championTitlesLoaded && talentMarksLoaded) && !heroMarksWaitExpired;
  // Roster for switcher-baren (#2000): det VISTE holds trup, til prev/next + index.
  const [roster, setRoster]                 = useState(initialRoster);
  // #9181: holdet, hvis trup er hentet. Indtil da reserveres switcher-barens plads.
  const [rosterTeamId, setRosterTeamId]     = useState(/** @type {string | null} */ (null));
  const [myTeamId, setMyTeamId]             = useState(initialTeam?.teamId ?? null);
  // #9181: holdets svar (id, saldo, trup, bundne bud) er hentet, også uden
  // bruger eller hold. Markedsfeltet venter på det, så egne/fri ryttere ikke
  // viser forkerte knapper først (null === null) og så skifter. Ved bladring
  // starter siden med forrige rytters svar (initialTeam).
  const [teamResolved, setTeamResolved]     = useState(initialTeam != null);
  const [myBalance, setMyBalance]           = useState(initialTeam?.balance ?? 0);
  // #9213: null = de bundne bud er ikke hentet endnu. Så kendes den frie
  // saldo ikke, og budformularen lader serveren afgøre i stedet for at regne
  // med 0 bundet (for høj saldo, ingen advarsel).
  const [myReservedBalance, setMyReservedBalance] = useState(/** @type {number | null} */ (initialTeam?.reserved ?? null));
  // #3066: senior-/akademi-optælling til bud-plads-gaten (computeBidRoom) —
  // null = endnu ikke hentet (behandles som "ikke fuld", se auctionBidRoom.js).
  // Samme kilder som AuctionsPage.jsx's loadAll (#1308/#2701/#2748).
  const [seniorCount, setSeniorCount]       = useState(initialTeam ? initialTeam.seniorCount : null);
  // #9158: auctions the team leads hold a senior seat until it is full.
  const [seniorLeads, setSeniorLeads]       = useState(initialTeam?.seniorLeads ?? 0);
  // #5568: pr. ungdomstrup (U23 / junior), ikke hele akademiet mod et fladt loft.
  const [academySquadCounts, setAcademySquadCounts] = useState(initialTeam?.academySquadCounts ?? EMPTY_SQUAD_COUNTS);
  const [activeAuction, setActiveAuction]   = useState(null);
  // #3490: rytterens egen åbne transfer-listing (uanset ejerskab) — hero-
  // banneret viser udbudspris + værdi-afvigelse når rytteren FAKTISK er til
  // salg. null = ingen åben listing (banner-grenen renderer da slet ikke).
  const [transferListing, setTransferListing] = useState(null);
  const [auctionError, setAuctionError]     = useState(null);
  // #3012: separat fra auctionError da watchlist-toggle og auktionsbud er to
  // uafhængige handlinger på siden — en watchlist-fejl skal ikke overskrive
  // en igangværende auktionsfejl eller omvendt.
  const [watchlistError, setWatchlistError] = useState(null);
  // #2000 Historik: null = loader — [] betyder ægte "ingen handelshistorik".
  const [history, setHistory]               = useState(null);
  const [statHistory, setStatHistory]       = useState(/** @type {any} */ (null)); // null = loader, array = data, { error } = fejl
  const [projection, setProjection]         = useState(null); // #2100 fuzzy loft-projektion
  const [physBenchmark, setPhysBenchmark]   = useState(null);
  const [ddActive, setDdActive]             = useState(false);
  // #195: live bud-timeline for seneste auktion (aktiv eller completed).
  // Privacy-låst: backend lækker aldrig proxy_max — frontend respekterer samme kontrakt.
  /** @typedef {{ auction_id: string | null, status: string | null }} RiderAuctionTimeline */
  const [bidTimeline, setBidTimeline]       = useState(/** @type {RiderAuctionTimeline | null} */ (null));
  // #254: bid-confirm + race-confirm + confetti + overbid-toast + price-flash
  // mirror'er AuctionsPage så ryttersiden har samme UX som auktion-listen.
  const [bidConfirm, setBidConfirm]         = useState(null);
  const [bidConfirmBusy, setBidConfirmBusy] = useState(false);
  const [raceConfirm, setRaceConfirm]       = useState(null);
  const [celebration, setCelebration]       = useState(null);
  const [priceFlash, setPriceFlash]         = useState(false);
  const [toasts, setToasts]                 = useState([]);
  // Refs så channel-callback kan se nyeste state uden at re-subscribe
  const activeAuctionRef = useRef(null);
  const myTeamIdRef      = useRef(/** @type {string | null} */ (null));
  // #9181: holdets indlæsning; profilen venter på den ved første visning, så
  // markedsfeltet tegnes med de rigtige knapper og ikke skifter bagefter.
  const teamLoadRef      = useRef(/** @type {Promise<string | null | undefined> | null} */ (null));
  const teamKnownAtMountRef = useRef(initialTeam != null);
  const initialTeamIdRef = useRef(/** @type {string | null} */ (initialTeam?.teamId ?? null));
  // Holdets id, naar det kendes (fra forrige rytter eller fra loadMyTeam).
  const teamIdPromiseRef = useRef(/** @type {Promise<string | null | undefined> | null} */ (null));
  // Kun det nyeste auktionssvar maa vises (realtime kan overhale indlaesningen).
  const auctionGateRef = useRef(createLatestLoadGate());
  const bidTimelineGateRef = useRef(createLatestLoadGate());
  const auctionScopeRef = useRef(new AbortController());
  const riderRef = useRef(/** @type {{ id: string, team_id?: string | null } | null} */ (null));
  const marketRecoveryRef = useRef(/** @type {{
    catchUp: ReturnType<typeof createAuctionCatchUp>,
    refreshMarket: () => Promise<boolean>,
    refreshOnUpdate: (updated: Record<string, unknown>) => void,
  } | null} */ (null));
  // #9213: det samme for holdets svar (åbning, efter et bud, efter autobud).
  const teamGateRef = useRef(createLatestLoadGate());
  // #9213: holdets id, når det først kom efter loftet (TEAM_WAIT_MS). Så er
  // auktionen hentet uden holdets loft og højeste bud og hentes igen.
  const [lateTeamId, setLateTeamId] = useState(/** @type {string | null} */ (null));
  const lateRefetchRef = useRef(/** @type {string | null} */ (null));
  // #2000 stykke 5: stale-guard for development-fetchen (hurtig prev/next-switch).
  const developmentFetchIdRef = useRef(null);
  const projectionFetchIdRef = useRef(null); // #2100 samme stale-guard for projektionen
  // #2000 sidste faner: samme stale-guards for historik + interesse + de
  // datastroemme fanerne konsumerer (bid-timeline, visits, watchlist-count,
  // rider/seasonRows) — review-fund: uden guards kan hurtig prev/next i
  // switcheren lade forrige rytters sene svar overskrive den nyes.
  const historyFetchIdRef = useRef(null);
  const interestFetchIdRef = useRef(null);
  const visitsFetchIdRef = useRef(null);
  const watchlistCountFetchIdRef = useRef(null);
  const retirementStatusFetchIdRef = useRef(null); // #2748 samme stale-guard-mønster
  // #5089: hvilke fane-gatede datastroemme der allerede er hentet for DENNE
  // rytter. { riderId, keys } frem for et bart Set, saa et rytter-skift kan
  // nulstille synkront inde i effekten (ingen effekt-raekkefoelge at huske paa).
  const tabFetchedRef = useRef({ riderId: null, keys: new Set() });
  const riderFetchIdRef = useRef(null);
  const transferListingFetchIdRef = useRef(null); // #3490 samme stale-guard-mønster
  useEffect(() => { activeAuctionRef.current = activeAuction; }, [activeAuction]);
  useEffect(() => { myTeamIdRef.current = myTeamId; }, [myTeamId]);
  // #4448: t bruges KUN inde i realtime-channel-callbacken (celebration-teksten).
  // useTranslation giver t en ny identitet ved sprogskifte, så et direkte
  // dependency ville rive supabase-kanalen ned og gen-abonnere. Samme tRef-
  // mønster som AuctionsPage bruger til sin auktions-kanal.
  const tRef = useRef(t);
  useEffect(() => { tRef.current = t; }, [t]);

  // #2000: hent det VISTE holds trup til switcher-baren (prev/next + index).
  // Non-kritisk — fejler stille (switcheren skjules bare hvis rosteret mangler).
  const riderLoaded = rider != null;
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const teamId = rider?.team_id;
      // #8755: rytteren er null lige efter remountet; ryd kun for en hentet
      // rytter uden hold, ellers smides det cachede roster ud for tidligt.
      if (!teamId) { if (riderLoaded) setRoster([]); return; }
      try {
        const { data } = await supabase
          .from("riders")
          .select("id, firstname, lastname")
          .eq("team_id", teamId)
          .or("is_retired.is.null,is_retired.eq.false")
          .order("lastname");
        if (!cancelled) { setRoster(data || []); onRoster(data || []); }
      } catch {
        // catch-ok: truppen er ikke kritisk; uden den vises baren bare ikke.
      } finally {
        // #9181: også ved et kastet kald, ellers hænger baren uden tæller.
        if (!cancelled) setRosterTeamId(teamId);
      }
    })();
    return () => { cancelled = true; };
  }, [rider?.team_id, riderLoaded, onRoster]);

  // #2000 stykke 3: divisions-fysiologi-snit til Fysiologi-fanens benchmarks.
  // Hentes lazily når fanen åbnes (backend cacher pr. division). Fri agent/ingen
  // division → intet snit (fanen viser egne tal uden sammenligning). Non-kritisk.
  useEffect(() => {
    if (tab !== "physiology") return;
    const division = rider?.team?.division;
    if (!division) { setPhysBenchmark(null); return; }
    if (physBenchmark?.division === division) return; // allerede hentet
    let cancelled = false;
    (async () => {
      try {
        const h = await authHeaders();
        if (!h) return; // #4347/#4348: ingen session — fanen falder tilbage til egne tal
        const res = await apiFetch(`${API}/api/physiology/division-benchmark?division=${division}`, { headers: h });
        if (res.ok && !cancelled) setPhysBenchmark(res.data);
      } catch { /* non-kritisk: fanen falder tilbage til egne tal uden sammenligning */ }
    })();
    return () => { cancelled = true; };
  }, [tab, rider?.team?.division, physBenchmark?.division]);

  const loadWatchlistStatus = useCallback(async () => {
    const user = await getAuthedUser();
    if (!user) return;
    const { data } = await supabase.from("rider_watchlist")
      .select("id").eq("user_id", user.id).eq("rider_id", id).maybeSingle();
    if (data) { setOnWatchlist(true); setWatchlistId(data.id); }
    else      { setOnWatchlist(false); setWatchlistId(null); }
  }, [id]);

  const loadWatchlistCount = useCallback(async () => {
    // Reset kun ved rytter-skift (toggleWatchlist genkalder for SAMME rytter —
    // et ubetinget reset ville flashe tallet). Stale-guard mod sene svar.
    const fetchId = id;
    if (watchlistCountFetchIdRef.current !== fetchId) setWatchlistCount(0);
    watchlistCountFetchIdRef.current = fetchId;
    try {
      const h = await authHeaders();
      if (!h) return; // #4347/#4348: ingen session — tallet forbliver 0
      const res = await apiFetch(`${API}/api/riders/${fetchId}/watchlist-count`, { headers: h });
      const data = res.data || {};
      if (watchlistCountFetchIdRef.current !== fetchId) return;
      setWatchlistCount(data.count || 0);
    } catch { /* non-critical: tallet forbliver 0 for den nye rytter */ }
  }, [id]);

  // Popularitet (#957): unikke besøgende 24t/7d + trend. Non-critical — fejler
  // stille, men reset + stale-guard sikrer at Interesse-fanen aldrig viser
  // forrige rytters visningstal/trend.
  const loadVisits = useCallback(async () => {
    const fetchId = id;
    visitsFetchIdRef.current = fetchId;
    setVisits(null);
    try {
      const h = await authHeaders();
      if (!h) return; // #4347/#4348: ingen session — visits forbliver null
      const res = await apiFetch(`${API}/api/riders/${fetchId}/view-count`, { headers: h });
      const data = res.data;
      if (visitsFetchIdRef.current !== fetchId) return;
      setVisits(data);
    } catch { /* non-critical: TrendSub/summary håndterer visits=null */ }
  }, [id]);

  // #2748: definitivt pensions-varsel — synligt for ALLE viewere (ikke kun
  // ejeren), samme stale-guard-mønster som loadVisits ovenfor. Non-critical:
  // en fejl skal ikke brække resten af profilen, banneret vises bare ikke.
  const loadRetirementStatus = useCallback(async () => {
    const fetchId = id;
    retirementStatusFetchIdRef.current = fetchId;
    setRetirementStatus(null);
    try {
      const h = await authHeaders();
      if (!h) return; // #4347/#4348: ingen session — banneret vises bare ikke
      const res = await apiFetch(`${API}/api/riders/${fetchId}/retirement-status`, { headers: h });
      const data = res.data || {};
      if (retirementStatusFetchIdRef.current !== fetchId) return;
      setRetirementStatus(data);
    } catch { /* non-critical: banneret vises bare ikke for den nye rytter */ }
  }, [id]);

  // #3012: begge writes ignorerede tidligere { error } — en afvist
  // insert/delete lod stjernen (og watchlistId) stå i en tilstand serveren
  // aldrig så, uden feedback til spilleren.
  async function toggleWatchlist() {
    const user = await getAuthedUser();
    if (!user) return;
    setWatchlistError(null);
    if (onWatchlist) {
      const { error } = await supabase.from("rider_watchlist").delete().eq("id", watchlistId);
      if (error) {
        setWatchlistError(t("header.watchlistToggleFailed"));
        setTimeout(() => setWatchlistError(null), 4000);
        reportActionFailure("rider_watchlist_toggle", { reason: error.message, context: { riderId: id, op: "delete" } });
        return;
      }
      setOnWatchlist(false); setWatchlistId(null);
    } else {
      const { data, error } = await supabase.from("rider_watchlist")
        .insert({ user_id: user.id, rider_id: id }).select("id").single();
      if (error) {
        setWatchlistError(t("header.watchlistToggleFailed"));
        setTimeout(() => setWatchlistError(null), 4000);
        reportActionFailure("rider_watchlist_toggle", { reason: error.message, context: { riderId: id, op: "insert" } });
        return;
      }
      setOnWatchlist(true); setWatchlistId(data?.id);
      // Achievement check
      const h = await authHeaders();
      if (!h) return; // #4347/#4348: ingen session — spring den bonus-agtige check over
      apiFetch(`${API}/api/achievements/check`, {
        method: "POST", headers: h,
        body: JSON.stringify({ context: "watchlist_add" }),
      }).catch(() => {});
    }
    loadWatchlistCount();
  }

  const loadHistory = useCallback(async () => {
    // Reset up-front + stale-guard (samme mønster som loadDevelopmentHistory):
    // et rytter-skift må hverken vise forrige rytters historik eller lade et
    // sent svar overskrive den nyes.
    const fetchId = id;
    historyFetchIdRef.current = fetchId;
    setHistory(null);
    try {
      const h = await authHeaders();
      // #4347/#4348: ingen session — samme eksplicitte fejl-tilstand som et
      // afvist svar ville have givet, i stedet for at hænge i loading for evigt.
      if (!h) { if (historyFetchIdRef.current === fetchId) setHistory({ error: true }); return; }
      const res = await apiFetch(`${API}/api/riders/${fetchId}/history`, { headers: h });
      // Fejl må ikke ligne "ingen handelshistorik" (#1338-princippet) — fanen
      // viser en eksplicit kunne-ikke-hentes-tilstand i stedet for tom liste.
      const data = res.ok ? res.data : { error: true };
      if (historyFetchIdRef.current !== fetchId) return;
      setHistory(Array.isArray(data) || data?.error ? data : []);
    } catch {
      if (historyFetchIdRef.current === fetchId) setHistory({ error: true });
    }
  }, [id]);

  const loadInterest = useCallback(async () => {
    // #2000 Interesse: scoutet-af + aktivitetsfeed (backend aggregerer +
    // håndhæver privacy — team-navne kun til ejeren). Samme stale-guard.
    const fetchId = id;
    interestFetchIdRef.current = fetchId;
    setInterest(null);
    try {
      const h = await authHeaders();
      if (!h) { if (interestFetchIdRef.current === fetchId) setInterest({ error: true }); return; }
      const res = await apiFetch(`${API}/api/riders/${fetchId}/interest`, { headers: h });
      // Fejl må ikke ligne "ingen interesse" (#1338-princippet) — fanen viser
      // en eksplicit kunne-ikke-hentes-tilstand i stedet for nuller.
      const data = res.ok ? res.data : { error: true };
      if (interestFetchIdRef.current !== fetchId) return;
      setInterest(data);
    } catch {
      if (interestFetchIdRef.current === fetchId) setInterest({ error: true });
    }
  }, [id]);

  // RiderStats is keyed by rider. Only the newest history request in that
  // mount may publish, and a failed background read keeps the known rows.
  const loadBidTimeline = useCallback((signal = auctionScopeRef.current.signal) => bidTimelineGateRef.current.run(undefined, async () => {
    try {
      signal.throwIfAborted();
      const h = await authHeaders();
      signal.throwIfAborted();
      if (!h) return null;
      const res = await apiFetch(`${API}/api/riders/${id}/bid-timeline`, { headers: h, signal });
      signal.throwIfAborted();
      return res.ok ? /** @type {RiderAuctionTimeline | null} */ (res.data) : null;
    } catch {
      return null;
    }
  }, data => {
    if (data && !signal.aborted) setBidTimeline(data);
  }), [id]);

  const loadDevelopmentHistory = useCallback(async () => {
    // #2000 Part 2 / #918: evnevektor-snapshots fra det RLS-lukkede datalag
    // (rider_derived_ability_history) via backend-endpoint — erstatter den døde
    // PCM rider_stat_history-feed. Type-ratingen pr. ryttertype beregnes i
    // RiderDevelopmentTab via rating-SSOT'en (riderRating.js).
    // null = loader (fanen viser spinner, ikke misvisende empty-state); ryd
    // up-front (CodeRabbit #2015) så et rytter-skift ALDRIG viser forrige rytters
    // kurve. Stale-guard via ref: hurtig prev/next i switcheren må ikke lade et
    // SENT svar fra forrige rytter overskrive den nyes data (roster-mønstret).
    const fetchId = id;
    developmentFetchIdRef.current = fetchId;
    setStatHistory(null);
    try {
      const h = await authHeaders();
      if (!h) { if (developmentFetchIdRef.current === fetchId) setStatHistory({ error: true }); return; }
      // #5089: apiFetch, ikke bart fetch() — en 429 (rytter-switcher-byge) sætter
      // et Retry-After-vindue pr. url og skal IKKE tømme tabben til en tom kurve;
      // "limited" betyder "intet nyt endnu", ikke en fejl. Et 401 afleveres til
      // networkErrorGuards' session-rejected-kæde, som allerede tager over.
      const res = await apiFetch(`${API}/api/riders/${fetchId}/development`, { headers: h });
      if (developmentFetchIdRef.current !== fetchId) return; // stale svar — ny rytter er i gang
      if (res.limited || res.unauthorized) return; // stille backoff / session-kæden overtager
      // Spor 9 (5/12): a failed read is an error, not "no development yet" (wrong info).
      setStatHistory(res.ok ? res.data : { error: true });
    } catch {
      if (developmentFetchIdRef.current === fetchId) setStatHistory({ error: true });
    }
  }, [id]);

  const loadDevelopmentProjection = useCallback(async () => {
    // #2100: fuzzy loft-projektion til Udvikling-fanen. Backend maskerer alt (hidden for
    // uscoutede rivaler, capsMissing hvis ingen caps) → null her betyder bare "vis den
    // rene registrerede kurve". Samme stale-guard som development-historikken.
    const fetchId = id;
    projectionFetchIdRef.current = fetchId;
    setProjection(null);
    try {
      const h = await authHeaders();
      if (!h) { if (projectionFetchIdRef.current === fetchId) setProjection(null); return; }
      const res = await apiFetch(`${API}/api/riders/${fetchId}/development-projection`, { headers: h });
      const data = res.ok ? res.data : null;
      if (projectionFetchIdRef.current !== fetchId) return; // stale svar — ny rytter er i gang
      setProjection(data);
    } catch {
      if (projectionFetchIdRef.current === fetchId) setProjection(null);
    }
  }, [id]);

  // `onTeamId` faar holdets id, saa snart hold-raekken er kendt (null uden
  // bruger/hold eller ved fejl).
  const fetchMyTeam = useCallback(/** @param {(teamId: string | null) => void} [onTeamId] */ async (onTeamId) => {
    /** @type {TeamSnapshot} */
    const snapshot = { teamId: null, balance: 0, reserved: 0, seniorCount: null, seniorLeads: 0, academySquadCounts: EMPTY_SQUAD_COUNTS };
    try {
      const { data: { user } } = await supabase.auth.getUser();
      // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
      if (!user) return snapshot;
      const { data: t } = await supabase.from("teams").select("id, balance, division, name").eq("user_id", user.id).maybeSingle();
      if (!t?.id) return snapshot;
      // Holdets id er det samme ved hver indlæsning; det gives videre straks,
      // så budpanelets egne data kan hentes samtidig med trup-tallene.
      setMyTeamId(t.id);
      onTeamId?.(t.id);
      snapshot.teamId = t.id; snapshot.balance = t.balance || 0;

      // #3066: samme to tællinger som AuctionsPage.jsx's loadAll — akademiryttere
      // tæller ikke mod senior-cap (#1308), pensionerede tæller ikke med (#2748).
      // #1184: hent worst-case commitment (førende auktioner + autobud-lofter) så
      // bid-panelets klient-gate validerer mod TILGÆNGELIG saldo — samme semantik
      // som auktionssiden og backend-gaten (auctionRules.js).
      // #9181: alt hentes samtidig og sættes i samme render, så budpanelet ikke
      // skifter formular, når trup-tallet kommer.
      const [seniorCountRes, academySquadCountsRes, leadsRes, leadingRes, proxiesRes] = await Promise.all([
        supabase.from("riders").select("id", { count: "exact", head: true })
          .eq("team_id", t.id).eq("is_academy", false).eq("is_retired", false),
        fetchAcademySquadCounts(supabase, t.id),
        supabase.from("auctions").select("is_youth, reservation_squad")
          .eq("current_bidder_id", t.id).in("status", ["active", "extended"]).limit(500),
        supabase.from("auctions")
          .select("id, current_price, current_bidder_id")
          .in("status", ["active", "extended"])
          .eq("current_bidder_id", t.id),
        supabase.from("auction_proxy_bids")
          .select("auction_id, max_amount, auction:auction_id(id, current_price, current_bidder_id, status)")
          .eq("team_id", t.id),
      ]);
      if (seniorCountRes.count !== null && seniorCountRes.count !== undefined) snapshot.seniorCount = seniorCountRes.count;
      if (Array.isArray(leadsRes?.data)) snapshot.seniorLeads = leadsRes.data.filter(holdsSeniorSeat).length;
      snapshot.academySquadCounts = academySquadCountsRes;
      const proxyMaxByAuction = {};
      const proxyAuctions = [];
      for (const p of proxiesRes.data || []) {
        if (!["active", "extended"].includes(p.auction?.status)) continue;
        proxyMaxByAuction[p.auction_id] = p.max_amount;
        proxyAuctions.push(p.auction);
      }
      const seen = new Set();
      const committedAuctions = [];
      for (const a of [...(leadingRes.data || []), ...proxyAuctions]) {
        if (!a?.id || seen.has(a.id)) continue;
        seen.add(a.id);
        committedAuctions.push({ ...a, myProxyMax: proxyMaxByAuction[a.id] || null });
      }
      snapshot.reserved = computeWorstCaseReservation(committedAuctions, t.id);
      return snapshot;
    } finally {
      setTeamResolved(true);
      // Uden bruger/hold eller ved fejl: intet id (et allerede givet id staar).
      onTeamId?.(snapshot.teamId);
    }
  }, []);

  // Et helt svar sættes i én render. Kun et helt svar genbruges ved bladring;
  // et halvt (fejl) sættes ikke og hentes igen.
  const applyMyTeam = useCallback(/** @param {TeamSnapshot} snapshot */ (snapshot) => {
    if (snapshot.teamId) {
      setMyBalance(snapshot.balance);
      if (snapshot.seniorCount !== null) setSeniorCount(snapshot.seniorCount);
      setSeniorLeads(snapshot.seniorLeads);
      setAcademySquadCounts(snapshot.academySquadCounts);
      setMyReservedBalance(snapshot.reserved);
    }
    onTeam?.(snapshot);
  }, [onTeam]);

  // #9213: kun det nyeste holdsvar må sættes. Et ældre svar (fx åbningens
  // indlæsning, der hang), som lander efter et nyere (efter et bud), må ikke
  // skrive gammel saldo og gamle bundne bud tilbage.
  const loadMyTeam = useCallback(/** @param {(teamId: string | null) => void} [onTeamId] */ (onTeamId) =>
    teamGateRef.current.run(undefined, () => fetchMyTeam(onTeamId), applyMyTeam).then((snapshot) => snapshot.teamId),
  [fetchMyTeam, applyMyTeam]);

  // #254: Henter aktiv auktion på rytteren med ALLE felter bid-panelet skal bruge
  // (current_bidder, seller, min_increment, is_flash) + manager's eget proxy_max
  // og højeste bud. Kaldes initialt fra loadRider og igen fra realtime-channel
  // når et nyt bud lander eller auktionen opdateres.
  const fetchActiveAuctionRow = useCallback((signal = auctionScopeRef.current.signal) => supabase.from("auctions")
    .select(`id, current_price, min_increment, calculated_end, status, is_guaranteed_sale, is_flash, is_youth,
      seller_team_id, current_bidder_id, reservation_squad,
      seller:seller_team_id(id, name),
      current_bidder:current_bidder_id(id, name)`)
    .eq("rider_id", id).in("status", ["active", "extended"]).abortSignal(signal).maybeSingle(), [id]);

  // #9181: `prefetched` er auktionsrækken, hentet sammen med rytteren i
  // loadRider, og holdets id kommer fra holdets egen indlæsning. Så hentes
  // kun holdets loft og højeste bud bagefter, og panelet sættes først med dem:
  // budformularen regner tilgængelig saldo ud fra loftet (computeAvailableForBid)
  // og må ikke være aktiv uden det. Genbrug også det kendte hold-id i live-læsninger.
  const loadAuctionData = useCallback(/** @param {any} riderObj @param {any} prefetched @param {AbortSignal} signal */ async (riderObj, prefetched, signal) => {
    signal.throwIfAborted();
    const { data: row, error } = prefetched ?? await fetchActiveAuctionRow(signal);
    signal.throwIfAborted();
    if (error) throw error;

    if (!row) return null;

    // Embedded "rider" lader getAuctionLeaderId/isManagerSeller arbejde uden ekstra subquery
    const shown = { ...row, rider: riderObj ? { id: riderObj.id, team_id: riderObj.team_id } : null };

    let teamId = myTeamIdRef.current ?? await teamIdPromiseRef.current;
    signal.throwIfAborted();
    if (!teamId && (!prefetched || !teamIdPromiseRef.current)) {
      const { data: { user } } = await supabase.auth.getUser();
      signal.throwIfAborted();
      if (user?.id) {
        const { data: team } = await supabase.from("teams").select("id").eq("user_id", user.id).abortSignal(signal).maybeSingle();
        signal.throwIfAborted();
        teamId = team?.id ?? null;
      }
    }
    if (!teamId) return shown;
    const [proxyRes, myBidRes] = await Promise.all([
      supabase.from("auction_proxy_bids").select("max_amount")
        .eq("auction_id", row.id).eq("team_id", teamId).abortSignal(signal).maybeSingle(),
      supabase.from("auction_bids").select("amount")
        .eq("auction_id", row.id).eq("team_id", teamId)
        .order("amount", { ascending: false }).limit(1).abortSignal(signal).maybeSingle(),
    ]);
    signal.throwIfAborted();
    if (proxyRes.error) throw proxyRes.error;
    if (myBidRes.error) throw myBidRes.error;
    return {
      ...shown,
      myProxyMax: proxyRes.data?.max_amount || null,
      myHighestBid: myBidRes.data?.amount || null,
    };
  }, [fetchActiveAuctionRow]);

  // #9213: `seqIn` er nummeret fra det øjeblik, auktionsrækken blev hentet
  // (loadRider). Et realtime-kald, der starter imens, henter en nyere række og
  // skal vinde, også selv om det bliver færdigt først.
  const loadActiveAuctionFull = useCallback(/** @param {any} riderObj @param {any} [prefetched] @param {number} [seqIn] */ (riderObj, prefetched, seqIn, signal = auctionScopeRef.current.signal) =>
    auctionGateRef.current.run(seqIn, () => loadAuctionData(riderObj, prefetched, signal), data => {
      if (!signal.aborted) setActiveAuction(data);
    }).catch(error => {
      if (signal.aborted) return;
      console.error("rider auction read failed:", error);
      const catchUp = marketRecoveryRef.current?.catchUp;
      if (catchUp && !catchUp.isPending()) catchUp.channelLost();
    }),
  [loadAuctionData]);

  // #3490: rytterens EGEN åbne transferlisting, uanset ejerskab — samme
  // "vis markedstilstand på rytterens profil"-idé som loadActiveAuctionFull
  // ovenfor, blot for transferlisten. RLS'en giver public read på
  // transfer_listings ("Public read transfer_listings" USING (true)), så et
  // direkte select er nok — ingen join, ingen ejerskabs-check nødvendig.
  // status='open' er MARKEDETS definition af "faktisk til salg" (samme filter
  // som GET /api/transfers' default og TransfersPage's markedsvisning).
  const loadTransferListing = useCallback(async () => {
    const fetchId = id;
    transferListingFetchIdRef.current = fetchId;
    try {
      const { data } = await supabase.from("transfer_listings")
        .select("id, asking_price")
        .eq("rider_id", id).eq("status", "open").maybeSingle();
      if (transferListingFetchIdRef.current !== fetchId) return; // stale svar
      setTransferListing(data || null);
    } catch {
      if (transferListingFetchIdRef.current === fetchId) setTransferListing(null);
    }
  }, [id]);

  const loadRider = useCallback(async () => {
    // Race-engine-fundamentet (#676) hentes fejl-tolerant ved siden af rytteren, så
    // en manglende tabel/profil (fx i deploy-vinduet før migrationen er kørt, eller
    // for ryttere uden backfill) aldrig brækker rytter-siden — preview vises bare ikke.
    // Stale-guard (review-fund): hurtig prev/next må ikke lade forrige rytters
    // sene svar overskrive rider/seasonRows for den nye.
    // #9213: ét token pr. kald, ikke rytter-id'et. loadRider kører igen for
    // SAMME rytter, når fx omdømme-flaget kommer; det ældre kald (uden
    // omdømme-events) må ikke lande sidst og overskrive det nyere.
    const fetchId = {};
    const signal = auctionScopeRef.current.signal;
    riderFetchIdRef.current = fetchId;
    const safe = async (q) => { try { return await q; } catch { return { data: null }; } };
    const reputationEventsQuery = reputationOn
      ? safe(supabase.from("rider_reputation_events")
        .select("event_kind, race_class, form_points, floor_credit, occurred_at, race:race_id(name)")
        .eq("rider_id", id)
        .order("occurred_at", { ascending: false })
        .limit(5))
      : Promise.resolve({ data: [] });
    // #9181: markedets tilstand (aktiv auktion + salgsliste) afhænger kun af
    // rytter-id'et, så den hentes sammen med rytteren. Før startede den først
    // bagefter, og budpanelet (op til ~320 px) skubbede profilen ned, når det
    // kom ~3 kald senere end resten.
    // #9213: nummeret tages, når rækken hentes, ikke når den vises, så et
    // realtime-kald, der starter imens, vinder med den nyere række.
    const marketSeq = auctionGateRef.current.take();
    const marketPrefetch = Promise.all([Promise.resolve(fetchActiveAuctionRow(signal)).catch(error => ({ data: null, error })), loadTransferListing()]);
    const [riderRes, physRes, abilRes, progressRes, reputationEventsRes] = await Promise.all([
      // #1162: eksplicit kolonneliste — `select=*` på riders afvises efter
      // column-privilege-migrationen (potentiale er server-skjult; klienter får
      // kun det maskerede estimat via POST /api/scouting/estimates).
      // #2000: PCM stat_* droppet fra denne select — typeLabel afleder nu af de
      // udledte evner (rider_derived_abilities, hentet nedenfor). Ingen andre
      // visnings-flader på rytterprofilen læser riders.stat_* længere.
      // #3622: popularity tilføjet — samme rå kolonne som bestyrelsens star-score
      // (boardIdentity.calculateRiderStarScore) læser; klient-grant findes allerede
      // (2026-06-10-riders-potentiale-column-privilege.sql grantede alt undtagen
      // potentiale), så ingen ny migration er nødvendig.
      supabase.from("riders").select(`id, pcm_id, firstname, lastname, birthdate, height, weight,
        market_value, base_value, prize_earnings_bonus, salary, current_production_value, contract_length, contract_end_season, is_u25, is_retired, is_academy, squad, pending_team_id,
        nationality_code, primary_type, secondary_type, team_id, acquired_at, popularity, reputation,
        team:team_id(id, name, is_ai, is_bank, division),
        pending_team:pending_team_id(id, name)`).eq("id", id).single(),
      safe(supabase.from("rider_physiology_profiles").select("*").eq("rider_id", id).maybeSingle()),
      // #1162: eksplicit kolonneliste — hidden_potential er server-skjult (eksakt
      // invertérbar til potentiale: ungdom + seeded støj kan begge beregnes i
      // klienten), og select=* afvises efter column-privilege-migrationen.
      // #5423: registry keys keep the profile aligned with every other surface.
      safe(supabase.from("rider_derived_abilities").select(`rider_id, formula_version, ${ABILITY_KEYS.join(", ")}`).eq("rider_id", id).maybeSingle()),
      // #2000: ability_progress (0..1 pr. evne mod næste +1) i ET SEPARAT,
      // fejl-tolerant kald — så et eventuelt manglende kolonne-SELECT-grant i
      // deploy-vinduet (før 2026-06-29-ability-progress-client-select-grant.sql
      // er kørt) aldrig brækker hoved-evne-kaldet. Progress vises for ALLE ryttere.
      safe(supabase.from("rider_derived_abilities")
        .select("ability_progress").eq("rider_id", id).maybeSingle()),
      reputationEventsQuery,
    ]);
    // Markedsfeltet: auktionen med holdets loft og bud (budformularen må ikke
    // være aktiv uden loftet) og salgslisten.
    const marketDone = marketPrefetch
      .then(([auctionRowRes]) => (riderRes.data && !signal.aborted ? loadActiveAuctionFull(riderRes.data, auctionRowRes, marketSeq, signal) : null))
      .catch((error) => console.error("rider market read failed:", error));
    // Profilen venter på markedsfeltet og holdet, men højst PROFILE_WAIT_MS,
    // så en hængende forespørgsel aldrig holder profilen tilbage; markedsfeltet
    // bliver så stående i ventetilstand, til svaret kommer.
    const inTime = await Promise.race([
      Promise.all([marketDone, teamLoadRef.current]).then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), PROFILE_WAIT_MS)),
    ]);
    if (signal.aborted || riderFetchIdRef.current !== fetchId) return;
    const loadedRider = riderRes.data
      ? {
          ...riderRes.data,
          physiology: physRes.data || null,
          abilities: abilRes.data || null,
          // ability_progress: { <evne>: 0..1 } | null. Manglende rad/kolonne →
          // null → tomme/neutrale progress-bjælker (StatRow håndterer null).
          abilityProgress: progressRes.data?.ability_progress || null,
        }
      : riderRes.data;
    riderRef.current = loadedRider;
    marketRecoveryRef.current?.catchUp.settledRead();
    setRider(loadedRider);
    setReputationEvents(reputationOn ? (reputationEventsRes.data || []) : []);
    setLoading(false);

    const finishMarket = () => { if (!signal.aborted && riderFetchIdRef.current === fetchId) setMarketLoading(false); };
    if (inTime) finishMarket();
    else void marketDone.then(finishMarket);

    // Log besøg for ALLE ryttere (#963) — ikke kun hold-ejede. Endpointet
    // håndterer både besøgs-logging og det (team-gated) transferrygte internt.
    // Fyrer én gang pr. profil-mount (useEffect [id]) — ikke pr. re-render.
    if (riderRes.data?.id) {
      const h = await authHeaders();
      // #9369: et besøg tæller, når fanen vises første gang, ikke når den åbnes i baggrunden.
      if (h && !signal.aborted) whenTabVisible(() => {
        if (signal.aborted || riderFetchIdRef.current !== fetchId) return;
        apiFetch(`${API}/api/riders/${id}/view`, { method: "POST", headers: h }).catch(() => {});
      });
    }
  }, [id, fetchActiveAuctionRow, loadActiveAuctionFull, loadTransferListing, reputationOn]);

  const loadDdStatus = useCallback(async () => {
    try {
      const h = await authHeaders();
      if (!h) return; // #4347/#4348: ingen session — banneret falder tilbage til inaktiv
      // #5089: deadline day er GLOBAL tilstand, ikke rytter-specifik. Den blev
      // hentet forfra ved hver profil-mount og indgik i 429-burstet 10/9. Nu
      // deles svaret. Auth-tjekket ligger UDEN FOR cachen med vilje, saa en
      // manglende session aldrig kan blive cachet som "inaktiv".
      const data = await sharedRequestCache.get(
        SHARED_KEYS.deadlineDayStatus,
        async () => {
          // catch-ok: bobler ud gennem sharedRequestCache.get() til loadDdStatus'
          // egen try/catch (non-critical: banneret falder tilbage til inaktiv).
          const res = await sharedApiFetch(`${API}/api/deadline-day/status`, { headers: h }, { name: "deadline-day", maxAgeMs: TAB_SHARE_MS.deadlineDay }); // catch-ok
          if (!res.ok) throw new Error("dd_status_failed"); // apiFetch: ok:false ogsaa ved networkError, saa uaendret
          return res.data;
        },
        SHARED_TTL_MS.deadlineDayStatus,
      );
      setDdActive(data?.active === true);
    } catch { /* non-critical: deadline-day banner falls back to inactive */ }
  }, []);

  // #4448: alle load*-funktionerne er nu useCallback([id]), så listen herunder
  // er komplet og ESLint-verificeret. Effekten kører fortsat præcis når rytter-
  // id'et skifter — identiteterne er en ren funktion af `id`.
  //
  // #5089: KUN det hero'en og de altid-synlige flader bruger hentes her.
  // Profilen fyrede foer 13 API-kald pr. rytter uanset hvilken fane spilleren
  // stod paa, og de fleste af dem tegner en fane han maaske aldrig aabner.
  // Fane-dataene ligger i effekten nedenfor.
  //
  // NB paa aarsagen: loggen 10/9 viser at DISSE endpoints var blandt de
  // AFVISTE kald, ikke at fan-outen alene braendte budgettet (600/min) — se
  // #5089, som bevidst ikke kan afgoere om burstet kom fra en spiller eller et
  // script. Fan-outen skaeres fordi den er maalbart spildt, ikke fordi
  // kausaliteten er bevist. Backoff/Retry-After (#5089 punkt 2b/3/4) mangler
  // stadig, saa issuet lukkes ikke paa denne aendring.
  //
  // The route owns the reads and reconnect listeners even without a live auction.
  useEffect(() => {
    const auctionScope = new AbortController();
    auctionScopeRef.current = auctionScope;
    const { signal } = auctionScope;
    let marketReads = 0;
    /** @type {{ updated?: Record<string, unknown> } | null} */
    let recoveryRead = null;
    const catchUp = createAuctionCatchUp({
      current: () => !signal.aborted,
      busy: () => !riderRef.current || marketReads > 0,
      read: () => refreshMarket(true),
    });
    const readRow = () => loadActiveAuctionFull(riderRef.current, undefined, undefined, signal);

    async function refreshMarket(recovery = false) {
      if (signal.aborted) return false;
      const join = catchUp.beginRead();
      const shared = recovery ? { updated: /** @type {Record<string, unknown> | undefined} */ (undefined) } : null;
      if (shared) recoveryRead = shared;
      marketReads += 1;
      try {
        const [auction, timeline] = await Promise.all([readRow(), loadBidTimeline(signal)]);
        if (signal.aborted) return false;
        if (auction === undefined || timeline == null) {
          if (!catchUp.isPending()) catchUp.channelLost();
          return false;
        }
        // A live update can arrive after the server took the shared snapshot.
        const updated = shared?.updated;
        const row = /** @type {Record<string, unknown> | null} */ (auction);
        if (updated && row && row.id === updated.id
          && Object.entries(updated).some(([field, value]) => field in row && row[field] !== value)) {
          recoveryRead = null;
          if (await readRow() === undefined) return false;
        }
        catchUp.completeRead(join);
        return true;
      } finally {
        if (recoveryRead === shared) recoveryRead = null;
        marketReads -= 1;
        catchUp.settledRead();
      }
    }

    marketRecoveryRef.current = {
      catchUp,
      refreshMarket,
      refreshOnUpdate(updated) {
        if (recoveryRead) recoveryRead.updated = updated;
        else if (catchUp.isPending()) void refreshMarket(true);
        else void readRow();
      },
    };
    const offline = () => catchUp.channelLost(true);
    const online = () => {
      if (catchUp.isPending()) catchUp.settledRead();
      else offline();
    };
    const stop = () => {
      auctionScope.abort();
      catchUp.dispose();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    if (!navigator.onLine) offline();
    const { data: { subscription } } = supabase.auth.onAuthStateChange(event => {
      if (event === "SIGNED_OUT") stop();
    });
    void loadBidTimeline(signal).then(timeline => {
      if (timeline == null && !catchUp.isPending()) catchUp.channelLost();
    });
    return () => { stop(); subscription.unsubscribe(); };
  }, [loadActiveAuctionFull, loadBidTimeline]);

  useEffect(() => {
    /** @type {(teamId: string | null) => void} */
    let giveTeamId = () => {};
    const teamIdKnown = new Promise((resolve) => { giveTeamId = resolve; });
    // #9213: et hold, der aldrig svarer, må ikke låse markedsfeltet. Efter
    // loftet vises det uden holdets egne data. Kommer holdets id senere, hentes
    // auktionen igen med holdets loft og højeste bud (se lateTeamId).
    let idState = /** @type {"waiting" | "known" | "late"} */ ("waiting");
    /** @param {string | null} teamId */
    const onTeamId = (teamId) => {
      if (idState === "late" && teamId) setLateTeamId(teamId);
      idState = "known";
      giveTeamId(teamId);
    };
    const teamLoad = loadMyTeam(onTeamId).catch((error) => { console.error("team read failed:", error); return null; });
    const teamCap = setTimeout(() => {
      setTeamResolved(true);
      if (idState === "waiting") { idState = "late"; giveTeamId(null); }
    }, TEAM_WAIT_MS);
    void teamLoad.finally(() => clearTimeout(teamCap));
    // Kendt hold fra forrige rytter: profilen venter ikke, svaret opdateres bagefter.
    teamLoadRef.current = teamKnownAtMountRef.current ? null : teamLoad;
    teamIdPromiseRef.current = teamKnownAtMountRef.current ? Promise.resolve(initialTeamIdRef.current) : teamIdKnown;
    loadRider(); loadWatchlistStatus();
    loadDdStatus();
    loadRetirementStatus();
    return () => clearTimeout(teamCap);
  }, [
    loadRider, loadMyTeam, loadWatchlistStatus,
    loadDdStatus, loadRetirementStatus,
  ]);

  // #5089: fane-gatede datastroemme. Hver fane har allerede sin egen
  // loading-gate (`events == null` / `interest == null` / spinner i Udvikling),
  // saa spilleren ser praecis den samme flade som foer — den henter bare foerst
  // naar fanen faktisk aabnes, og hoejst EEN gang pr. (rytter, fane).
  //
  // Guarden nulstilles ved rytter-skift: uden det ville et hop A → B → A vise
  // B's historik under A's navn, fordi state'en stadig staar fra B.
  useEffect(() => {
    if (tabFetchedRef.current.riderId !== id) {
      tabFetchedRef.current = { riderId: id, keys: new Set() };
    }
    const once = (key, load) => {
      if (tabFetchedRef.current.keys.has(key)) return;
      tabFetchedRef.current.keys.add(key);
      load();
    };
    if (tab === "results" || tab === "palmares") {
      once("season-results", async () => {
        setSeasonResults(await fetchAllRiderSeasonRows(id));
      });
    } else if (tab === "history") {
      once("history", loadHistory);
    } else if (tab === "development") {
      once("development", loadDevelopmentHistory);
      once("development-projection", loadDevelopmentProjection);
    } else if (tab === "interest") {
      once("interest", loadInterest);
      once("view-count", loadVisits);
      once("watchlist-count", loadWatchlistCount);
    }
  }, [
    tab, id, loadHistory, loadDevelopmentHistory, loadDevelopmentProjection,
    loadInterest, loadVisits, loadWatchlistCount,
  ]);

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

  const timelineLive = bidTimeline?.status === "active" || bidTimeline?.status === "extended";
  const rowAuctionId = /** @type {{ id: string } | null} */ (activeAuction)?.id;
  const liveAuctionId = rowAuctionId && (rowAuctionId !== bidTimeline?.auction_id || timelineLive)
    ? rowAuctionId : timelineLive ? bidTimeline.auction_id : null;
  useEffect(() => {
    const market = marketRecoveryRef.current;
    const { signal } = auctionScopeRef.current;
    if (!liveAuctionId || !rider || !market || signal.aborted) return;
    const { catchUp, refreshMarket, refreshOnUpdate } = market;

    const unsubscribe = subscribeAuthedChannel(`rider-bids-${liveAuctionId}`, channel => channel
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "auction_bids",
        filter: `auction_id=eq.${liveAuctionId}`,
      }, () => { void refreshMarket(); })
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "auctions",
        filter: `id=eq.${liveAuctionId}`,
      }, payload => {
        if (signal.aborted) return;
        const updated = payload.new;
        const prev = activeAuctionRef.current;
        const myTeam = myTeamIdRef.current;
        if (prev && updated) {
          if (shouldFlashPrice(prev, updated)) {
            setPriceFlash(true);
            setTimeout(() => setPriceFlash(false), 1500);
          }
          if (isOverbidEvent(prev, updated, myTeam)) {
            const r = rider;
            pushOverbidToast({
              riderName: r ? `${r.firstname} ${r.lastname}` : "rytter",
              amount: updated.current_price,
            });
          }
        }
        if (updated?.status === "completed") {
          // Confetti hvis manager vandt
          const mergedForLeader = { ...(prev || {}), ...updated, rider: prev?.rider };
          if (myTeam && getAuctionLeaderId(mergedForLeader) === myTeam) {
            setCelebration({
              title: tRef.current("celebration.title"),
              subtitle: tRef.current("celebration.subtitle"),
              amount: updated.current_price,
            });
          }
          void refreshMarket();
        } else if (updated) {
          refreshOnUpdate(updated);
        }
      }), catchUp.channelReady, status => {
      if (status !== "SIGNED_OUT") catchUp.channelLost();
    });
    return unsubscribe;
  }, [liveAuctionId, rider]);

  // #254: bid-handlers — POST /bid, PATCH /proxy, DELETE /proxy.
  // Re-bruger samme endpoints som AuctionsPage; #194 race-confirm modtages
  // som 409 og overbringes til top-level RacePriceModal.
  // #9213: et bud eller autobud ændrer holdets reserverede saldo. Holdet hentes
  // igen, så både budformularen og det huskede svar til næste rytter er friske.
  // #9213: holdet kom efter loftet; auktionen blev vist uden holdets loft og
  // højeste bud (og kunne vise sælgeren en budformular). Hent den igen, én
  // gang, når både holdet og rytteren kendes.
  useEffect(() => {
    if (!lateTeamId || !rider || lateRefetchRef.current === lateTeamId) return;
    lateRefetchRef.current = lateTeamId;
    loadActiveAuctionFull(rider);
  }, [lateTeamId, rider, loadActiveAuctionFull]);

  function refreshMyTeam() {
    loadMyTeam().catch((error) => console.error("team refresh failed:", error));
  }

  async function handleAuctionBid(auctionId, amount, { skipExpectedPrice = false } = {}) {
    const { data: { session } } = await supabase.auth.getSession();
    const cur = activeAuctionRef.current;
    const body = { amount };
    if (!skipExpectedPrice && cur) body.expected_current_price = cur.current_price;
    const res = await apiFetch(`${API}/api/auctions/${auctionId}/bid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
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
        loadActiveAuctionFull(rider);
        return { ok: false, race: true };
      }
    }
    if (res.ok) {
      refreshMarketBalance();
      refreshMyTeam();
      apiFetch(`${API}/api/achievements/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ context: "auction_bid", data: { amount } }),
      }).catch(() => {});
      loadActiveAuctionFull(rider);
      const okData = res.data || {};
      return { ok: true, warnings: okData.warnings || [] };
    }
    const data = res.data || {};
    return { ok: false, error: resolveApiError(data, t, t("auctionPanel.errorFallback")) };
  }

  async function handleConfirmRaceBid() {
    if (!raceConfirm) return;
    const { auctionId, newMinBid } = raceConfirm;
    setRaceConfirm(null);
    await handleAuctionBid(auctionId, newMinBid, { skipExpectedPrice: true });
  }

  async function handleSetProxy(auctionId, maxAmount) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await apiFetch(`${API}/api/auctions/${auctionId}/proxy`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ max_amount: maxAmount }),
    });
    if (res.networkError) throw res.error ?? new Error("Network request failed"); // #5242/#3619, se handleAuctionBid
    if (res.ok) { refreshMarketBalance(); refreshMyTeam(); loadActiveAuctionFull(rider); return { ok: true }; }
    const data = res.data || {};
    return { ok: false, error: resolveApiError(data, t, t("auctionPanel.proxyErrorFallback")) };
  }

  // #2719: se AuctionsPage.handleRemoveProxy — samme tavse fejl, samme rettelse.
  async function handleRemoveProxy(auctionId) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await apiFetch(`${API}/api/auctions/${auctionId}/proxy`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (res.networkError) throw res.error ?? new Error("Network request failed"); // #5242/#3619, se handleAuctionBid
    if (res.ok) { refreshMarketBalance(); refreshMyTeam(); loadActiveAuctionFull(rider); return { ok: true }; }
    const data = res.data || {};
    return { ok: false, error: resolveApiError(data, t, t("auctionPanel.proxyRemoveErrorFallback")) };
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

  // #3628: hele kroppen i try/catch. supabase.auth.getSession() går selv på nettet
  // når token'et skal fornyes, og res.json() i fejl-grenen kastede på et non-JSON
  // svar (fx 502 fra proxy'en) — begge landede før i samme unhandled rejection som
  // fetch'en, og AuctionButton'ens loading-flag blev aldrig ryddet.
  // #3786: endsAtIso — spillerens valgte sluttidspunkt fra AuctionButton's
  // vælger (useAuctionEndTimeSelector), null hvis intet valgt/gyldigt. Samme
  // param som TeamPage.jsx's startAuction sender, blot navngivet efter kilden
  // (hooket har allerede udelukket flash-kombinationen, se AuctionButton).
  async function startAuction(startPrice, isFlash = false, endsAtIso = null) {
    setAuctionError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/auctions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          rider_id: id,
          starting_price: startPrice,
          flash_auction: isFlash,
          ...(endsAtIso ? { ends_at: endsAtIso } : {}),
        }),
      });
      // #5242: catch'en herunder viste FOER "errors:generic.networkError" +
      // reportActionFailure(reason:"network"); apiFetch kaster ikke laengere
      // (#5322), saa grenen genindfoeres eksplicit for at holde adfaerden og
      // telemetrien uaendret (ellers ville den generiske resolveApiError-tekst
      // vises i stedet, og ingen "network"-telemetri sendes).
      if (res.networkError) {
        setAuctionError(t("errors:generic.networkError"));
        setTimeout(() => setAuctionError(null), 5000);
        reportActionFailure("auction_start", {
          reason: "network",
          cause: res.error,
          context: { riderId: id, startPrice, flash: isFlash },
        });
        return;
      }
      if (res.ok) {
        // Squad-cap-warning er non-blocking siden #29 — vis besked hvis manager går over max.
        const data = res.data || {};
        const warning = (data.warnings || []).find(w => w?.code === "squad_capacity_exceeded");
        if (warning) {
          const fine = warning.finePerRider * warning.exceedBy;
          const points = warning.penaltyPointsPerRider * warning.exceedBy;
          alert(t("auctionStart.squadWarning", {
            total: warning.totalAfter,
            max: warning.maxRiders,
            exceedBy: warning.exceedBy,
            fine: formatNumber(fine),
            points,
          }));
        }
        refreshMarketBalance();
        navigate("/auctions");
      } else {
        const data = res.data || {};
        setAuctionError(resolveApiError(data, t, t("blocked.errorFallback")));
        setTimeout(() => setAuctionError(null), 5000);
      }
    } catch (cause) {
      setAuctionError(t("errors:generic.networkError"));
      setTimeout(() => setAuctionError(null), 5000);
      reportActionFailure("auction_start", {
        reason: "network",
        cause,
        context: { riderId: id, startPrice, flash: isFlash },
      });
    }
  }

  // Full-bleed-ruten får ingen Layout-padding (#2849 bølge 5) — loading/fejl-
  // grenene sætter derfor selv side-padding (RaceDetailPage-mønstret).
  // Behold profilens fuldbrede yderramme, når React genbruger den ved skift
  // fra indlæsning eller fejl. Breddeloftet hører til i den indre ramme.
  if (loading || heroMarksPending) return (
    <div>
      <div className="max-w-5xl mx-auto pt-6 px-4 md:px-8">
        <PageLoader label={t("page.loadingAria")} />
      </div>
    </div>
  );

  // #1338-princippet: en manglende rytter (forkert id ELLER en fejlet
  // hentning) må ikke ligne en tavs blank side — ErrorState med retry (samme
  // loadRider-kald som useEffect'en bruger, ingen ny hente-logik).
  if (!rider) return (
    <div>
      <div className="max-w-4xl mx-auto pt-8 px-4 md:px-8">
        <button onClick={() => navigate(-1)} className="inline-flex items-center gap-1 text-xs font-medium text-cz-2 hover:text-cz-1 transition-colors mb-4">
          <ChevronLeftIcon size={13} aria-hidden="true" />
          {t("page.back")}
        </button>
        <ErrorState
          title={t("page.notFound")}
          action={<Button size="sm" variant="secondary" onClick={loadRider}>{t("page.retry")}</Button>}
        />
      </div>
    </div>
  );

  // #2000 Part 2 / #918: type-meta (label + token-backet linje-farve fra den delte
  // chart-palette, ingen raw hex) til Udvikling-fanens type-rating-graf. Rækkefølge =
  // RIDER_TYPE_KEYS; rating beregnes i tabben.
  const developmentTypes = RIDER_TYPE_KEYS.map((key, i) => ({ key, label: tTypes(`types.${key}`), color: chartColor(i) }));
  // #9181: kræver et kendt hold; ellers giver en fri rytter null === null.
  const isMyRider  = myTeamId != null && rider.team_id === myTeamId;
  // Markedsfeltet venter på både rytterens marked og holdets svar.
  const marketPending = marketLoading || !teamResolved;
  const isFreeAgent = !rider.team_id;
  const isBankRider = Boolean(rider.team?.is_bank);
  const isAiRider = Boolean(rider.team?.is_ai);
  const isPendingTransfer = Boolean(rider.pending_team_id);
  const isRetired = Boolean(rider.is_retired);
  // #3496 punkt 3: åbent transfer-tilbud PÅ denne rytter, hvor jeg (ejeren) skal
  // tage stilling — samme genvejs-idé som den aktive auktion herunder.
  const pendingOfferOnRider = isMyRider
    ? pendingActions.transfer_offers.find(o => o.rider_id === rider.id) || null
    : null;

  // #2000 stykke 2 / #3721: progress-fraktion pr. evne til Træning-fanens
  // sæson-kvittering (RiderTrainingTab, PR #3717) — Overblik viste den samme
  // bjælke tidligere, men den dublet er fjernet (#3721; Overblik viser kun tal).
  // Egne ryttere foretrækker den friske training.progress (optimistisk efter et
  // tick); ellers DB'ens ability_progress. Bygges i SSOT-evne-rækkefølge.
  const overviewProgress = {};
  if (rider.abilities) {
    for (const key of ABILITY_KEYS) {
      const ownFrac = isMyRider ? training.progress?.[rider.id]?.[key] : undefined;
      overviewProgress[key] = ownFrac != null ? ownFrac : rider.abilityProgress?.[key];
    }
  }
  // #3650 (ejer-direktiv 17/8): egne akademi-ryttere kan nu OGSÅ sættes på
  // auktion — samme direkte-salg som transferlisten. isMyRider dækker både
  // senior og akademi for eget hold, så isMySeniorRider-udelukkelsen er væk.
  // #2264: bank/AI-ryttere er fjernet — backend har blokeret dem siden
  // 2026-06-30 (ai_rider_no_auction), så knappen gav kun en fejl.
  const canAuction  = (isFreeAgent || isMyRider) && !isPendingTransfer && !isRetired;
  const canDirectOffer = rider.team_id && myTeamId != null && rider.team_id !== myTeamId && !isBankRider && !isAiRider && !isPendingTransfer && !isRetired;
  const auctionLabel = isMyRider
    ? t("auctionStart.label.myRider")
    : t("auctionStart.label.free");
  // Racing-age (year-arithmetic) — matches U25/filter-logik andre steder i appen.
  // Ellers kunne profil vise "24 år" mens max_age=25-filteret tæller rytteren som 25.
  // #3071: sæson-år (useActiveSeasonYear), IKKE wall-clock — ellers fryser den
  // viste alder på launch-sæsonens tal efter et sæsonskifte.
  const age = ageForSeason(rider.birthdate, seasonYear);
  // #2000: type-label-fallbacken (vist når primary_type mangler) afledes nu af de
  // udledte CZ-evner via abilities.js-SSOT'en — ikke længere af PCM stat_*-kolonner.
  const typeLabel = (() => {
    const key = topAbilityKey(rider.abilities);
    return key ? t(`racePreview.derived.${key}`) : t("header.typeDefault");
  })();
  const riderValueLabel = formatCz(getRiderMarketValue(rider));
  // #2006: Overall 1-99-rating. Evnerne ligger på rider.abilities (rå rad fra
  // rider_derived_abilities) — riderOverallRating læser rider.climbing osv., så
  // vi fladter abilities ind sammen med den lagrede primary_type (ejer-direktiv:
  // samme type-model som den viste primær/sekundær-type).
  const overallRating = rider.abilities
    ? riderOverallRating({ ...rider.abilities, primary_type: rider.primary_type })
    : 0;
  // #5435: rollen bag tallet ("54 Climber"). Samme evne-objekt som
  // overallRating, så rolle og tal ikke kan komme fra hver sin kilde.
  // #7560: de naturlige typer afgør kun etiketten ved lighed. Cast: rider er
  // useState(null) og typer derfor som never i checkJs-typechecket.
  const { primary_type: heroPrimaryType = null, secondary_type: heroSecondaryType = null } = /** @type {any} */ (rider);
  const bestRoleKey = rider.abilities
    ? riderBestRole(rider.abilities, { primaryType: heroPrimaryType, secondaryType: heroSecondaryType }).role
    : null;
  // ── #2000 redesign — afledte hero-felter (ren visning, ingen ny data) ────────
  const divisionLabel = rider.team?.division != null
    ? t("profile.hero.divisionChip", { division: rider.team.division })
    : null;
  // #1287/#950: kommende hold ved handel til næste sæson — skjult ved self-pending
  // (pending_team == nuværende hold, fx intern handel — ikke et reelt holdskifte).
  const pendingTeam = rider.pending_team?.name && rider.pending_team.id !== rider.team?.id
    ? rider.pending_team
    : null;
  // Hero'en sætter selv "Løn"-etiketten — værdien er kun beløbet (~ = estimat
  // for fri agent, også med udløbet kontrakt). Før gav header.contractSalary
  // ("Salary CZ$") dublet-tekst: "Salary 42,000 Salary CZ$".
  const salarySeason = seasonNumberFromReferenceYear(seasonYear);
  const salaryText = `${isSalaryEstimate(rider, salarySeason) ? "~" : ""}${formatNumber(getRiderSalary(rider, salarySeason))} CZ$`;
  // Status-banner: auktion > transfer-listing > sidste sæson (pension) >
  // (#6934: akademi og kontrakt-udløb har ikke længere bjælke — U23/Junior-mærket
  // og Kontrakt-feltet i heroen bærer dem). #2748: "finalSeason" er
  // DEFINITIVT (ikke kun risiko) og synligt for ALLE viewere — en køber skal
  // kunne se det FØR et bud/handel, ikke kun ejeren (derfor ingen isMyRider-
  // gate her, i modsætning til expiry). #3490: "listed" er samme slags
  // markeds-tilstand som "auction" — synlig for ALLE, ejer inklusive, uanset
  // om rytteren i øvrigt er akademi/har udløbende kontrakt (markeds-tilstanden
  // er mere aktuel end de statiske info-bannere den ellers ville vise).
  let statusBanner = null;
  if (activeAuction) {
    const diff = new Date(activeAuction.calculated_end) - new Date();
    const h = Math.max(0, Math.floor(diff / 3600000));
    const m = Math.max(0, Math.floor((diff % 3600000) / 60000));
    statusBanner = {
      kind: "auction",
      endsIn: diff > 0 ? (h > 0 ? `${h}t ${m}m` : `${m}m`) : "—",
      highBid: formatCz(activeAuction.current_price),
    };
  } else if (transferListing) {
    statusBanner = {
      kind: "listed",
      price: formatCz(transferListing.asking_price),
      // #3191-mønster: unsigned pct+direction til VISNING (ValueDeltaBadge),
      // samme indikator som Transferlisten/Auktioner — null (rytter mangler
      // markedsværdi) skjuler badget stille i stedet for at vise noget forkert.
      valueDelta: computeBidValueDelta(transferListing.asking_price, rider),
    };
  } else if (announcedRetirement) {
    statusBanner = { kind: "finalSeason", season: retirementBannerSeason(retirementStatus, seasonNumberFromReferenceYear(seasonYear)) };
  }
  // Switcher: rytterens position i det viste holds trup.
  const rosterIdx = roster.findIndex((r) => String(r.id) === String(rider.id));
  const prevRider = rosterIdx > 0 ? roster[rosterIdx - 1] : null;
  const nextRider = rosterIdx >= 0 && rosterIdx < roster.length - 1 ? roster[rosterIdx + 1] : null;
  const hasSwitcher = roster.length > 1 && rosterIdx >= 0;
  // #9181: truppen hentes først, når rytteren er hentet, så baren kom efter
  // visning og skubbede hele profilen 77 px ned. Mens et holds trup hentes, står
  // baren med holdnavnet og uden naboer; et hold med én rytter mister den igen.
  const riderTeamId = /** @type {any} */ (rider).team_id ?? null;
  // En pensioneret rytter står aldrig i truppen (kaldet udelader dem), så for
  // ham reserveres intet.
  const switcherPending = !hasSwitcher && !isRetired && Boolean(riderTeamId) && rosterTeamId !== riderTeamId;

  return (
    // #2253: translate="no" — rytterprofilen (dynamiske stats/scouting-flader)
    // fik NotFoundError-crashes når browser-oversættere muterede tekst-noderne
    // (Sentry CYCLINGZONE-1P m.fl., url=/riders/:id). Se PR #2272.
    // #2849 bølge 5: /riders/:id er full-bleed (Layout giver ingen padding/cap) —
    // siden ejer selv hero-bånd + indre max-w-5xl-containere (T3, RaceDetailPage-mønstret).
    <div translate="no">
      {/* #254: Bid-modaler — confirm før bud, race-confirm ved 409 stale price, confetti på win, overbid-toast */}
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
      <RacePriceModal
        show={!!raceConfirm}
        newPrice={raceConfirm?.newPrice ?? 0}
        newMinBid={raceConfirm?.newMinBid ?? 0}
        onCancel={() => setRaceConfirm(null)}
        onConfirm={handleConfirmRaceBid}
      />
      <ConfettiModal
        show={!!celebration}
        onClose={() => setCelebration(null)}
        title={celebration?.title || ""}
        subtitle={celebration?.subtitle}
        amount={celebration?.amount}
      />
      <OverbidToast toasts={toasts} onDismiss={dismissToast} />

      {/* Ejer-runde 24/7 (2. iteration): hero'en er et KORT igen — ikke et
          full-bleed bånd. Guldlinjen (T3-signatur) følger kortets afrundede
          topkant som i #2000-originalen, switcheren er et indrykket kort,
          Back ligger over, og tabs står under kortet på sidens baggrund.
          Layout-ruten er stadig full-bleed — siden ejer selv sine containere. */}
      <div className="max-w-5xl mx-auto pt-4 md:pt-6 px-4 md:px-8">
        <button
          onClick={() => navigate(-1)}
          className="cz-profile-back-target inline-flex items-center gap-1 text-xs font-medium text-cz-2 hover:text-cz-1 transition-colors"
        >
          <ChevronLeftIcon size={13} aria-hidden="true" />
          {t("page.back")}
        </button>

        {(hasSwitcher || switcherPending) && (
          <RiderSwitcherBar
            prevRider={prevRider}
            nextRider={nextRider}
            teamId={rider.team?.id}
            teamName={rider.team?.name ?? t(isRetired ? "header.retired" : "header.freeAgent")}
            index={hasSwitcher ? rosterIdx + 1 : null}
            total={hasSwitcher ? roster.length : null}
            onNavigate={(rid) => navigate(`/riders/${rid}`)}
          />
        )}

        <section className="bg-cz-card border border-cz-border border-t-2 border-t-cz-accent rounded-cz overflow-hidden px-4 md:px-6 pt-5 pb-5">
          <RiderProfileHero
            rider={rider}
            viewer={isMyRider ? "own" : "scouting"}
            showTeam={!hasSwitcher && !switcherPending}
            overallRating={overallRating}
            bestRoleKey={bestRoleKey}
            age={age}
            seasonYear={seasonYear}
            typeLabel={typeLabel}
            divisionLabel={divisionLabel}
            valueLabel={riderValueLabel}
            salaryText={salaryText}
            isAiTeam={isAiRider}
            pendingTeam={pendingTeam}
            banner={marketPending ? null : statusBanner}
            scouting={scouting}
            onWatchlist={onWatchlist}
            onToggleWatchlist={toggleWatchlist}
            onCompare={() => navigate(`/compare?ids=${rider.id}`)}
            reputationEvents={reputationEvents}
            actions={
              /* Ejer-feedback 3/7: kompakt horisontal handlingsrække (prototypens
                 action row) — udvidede formularer folder ud i fuld bredde under
                 rækken (hver komponents wrapper skifter selv til w-full). Fuld-
                 bredde-elementer (notiser, fejl, bid-panel) er w-full-børn. */
              <PanelSlotContext.Provider value={panelSlot}>
              <ReservedBody name="rider-market" loading={marketPending} rows={3} rowHeight={44}>
              <div className="flex flex-wrap items-start gap-2">
                {isPendingTransfer && (
                  <p className="w-full text-cz-3 text-xs text-center py-2 bg-cz-subtle rounded-cz border border-cz-border">
                    <LockIcon size={12} aria-hidden="true" className="inline-block me-1 align-[-2px]" />
                    {t("blocked.pendingTransfer")}
                  </p>
                )}
                {/* #8153: frigivelsen er bestilt midt i et etapeloeb; han forlader holdet efter sidste etape. */}
                {isMyRider && !isRetired && <OwnRiderLeavingBadge riderId={/** @type {any} */ (rider).id} refreshKey={rider} className="w-full justify-center text-center py-2 text-xs" />}
                {isRetired && (
                  <p className="w-full text-cz-3 text-xs text-center py-2 bg-cz-subtle rounded-cz border border-cz-border">
                    {t("blocked.retired")}
                  </p>
                )}
                {auctionError && (
                  <div className="w-full px-3 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm">
                    {auctionError}
                  </div>
                )}
                {watchlistError && (
                  <div role="alert" className="w-full px-3 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm">
                    {watchlistError}
                  </div>
                )}
                {transferListing && !isMyRider && <RiderAutoPriceStrip riderId={id} />}
                {pendingOfferOnRider && (
                  <button type="button" onClick={() => navigate("/transfers")}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 bg-cz-accent/8
                      border border-cz-accent/20 rounded-cz text-left hover:bg-cz-accent/12 transition-colors">
                    <span className="flex items-center gap-2 text-cz-1 text-sm min-w-0">
                      <ExchangeIcon size={16} className="text-cz-accent-t shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {pendingOfferOnRider.price != null
                          ? t("offerShortcut.textWithPrice", {
                              price: formatNumber(pendingOfferOnRider.price),
                              team: pendingOfferOnRider.counterparty_team_name || t("offerShortcut.unknownTeam"),
                            })
                          : t("offerShortcut.text", {
                              team: pendingOfferOnRider.counterparty_team_name || t("offerShortcut.unknownTeam"),
                            })}
                      </span>
                    </span>
                    <span className="text-cz-accent-t text-xs font-medium shrink-0">{t("offerShortcut.cta")}</span>
                  </button>
                )}
                {activeAuction && (
                <div className="w-full">
                  <RiderBidPanel
                    key={activeAuction.id}
                    auction={activeAuction}
                    myTeamId={myTeamId}
                    myBalance={myBalance}
                    reservedBalance={myReservedBalance}
                    seniorCount={seniorCount}
                    seniorLeads={seniorLeads}
                    academySquadCounts={academySquadCounts}
                    riderBirthdate={rider.birthdate}
                    riderName={`${rider.firstname} ${rider.lastname}`}
                    onBid={handleAuctionBid}
                    onSetProxy={handleSetProxy}
                    onRemoveProxy={handleRemoveProxy}
                    requestBidConfirm={requestBidConfirm}
                    isFlashing={priceFlash}
                    seasonYear={seasonYear}
                  />
                </div>
              )}
              {/* #2007: egen-rytter-handlinger. Rækkefølge som prototypen:
                  Forlæng (guld) · Akademi · Sæt til salg · Start auktion · Frigiv
                  — markeds-knapperne injiceres FØR den destruktive Frigiv. */}
              {isMyRider && !isPendingTransfer && !isRetired ? (
                <RiderManageActions
                  rider={rider}
                  onChanged={loadRider}
                  seasonYear={seasonYear}
                  marketActions={
                    <>
                      {/* #1185: egne ryttere kan sættes til salg direkte herfra.
                          #3650: akademi-ryttere kan nu OGSÅ sættes til salg ELLER
                          på auktion direkte — salget graduerer dem atomisk til
                          senior hos køberen ved handlens gennemførelse (backend:
                          executeTransferOffer / auctionFinalization.js). */}
                      {isMyRider && <TransferListButton rider={rider} onChanged={loadTransferListing} />}
                      {canAuction && !activeAuction && <AuctionButton rider={rider} auctionLabel={auctionLabel} onStart={startAuction} ddActive={ddActive} isOwnRider={isMyRider} mustEndBefore={retirementStatus?.auction_must_end_before} />}
                    </>
                  }
                />
              ) : (
                canAuction && !activeAuction && <AuctionButton rider={rider} auctionLabel={auctionLabel} onStart={startAuction} ddActive={ddActive} isOwnRider={isMyRider} mustEndBefore={retirementStatus?.auction_must_end_before} />
              )}
              {canDirectOffer && <DirectOfferButton rider={rider} seasonYear={seasonYear} />}
              {canDirectOffer && <SwapOfferButton rider={rider} myTeamId={myTeamId} />}
            </div>
              </ReservedBody>
              </PanelSlotContext.Provider>
          }
        />
        </section>

        <RiderProfileTabs
          tabs={[
            { key: "overview",    label: t("profile.tabs.overview") },
            { key: "physiology",  label: t("profile.tabs.physiology") },
            { key: "training",    label: t("profile.tabs.training") },
            { key: "development", label: t("profile.tabs.development") },
            // Scouting-fanen bygges i egen slice (#2000) — viser indtil da en
            // "på vej"-flade med link til roadmappet (ejer-beslutning 3/7).
            { key: "scouting",    label: t("profile.tabs.scouting") },
            { key: "history",     label: t("profile.tabs.history") },
            { key: "results",     label: t("profile.tabs.results") },
            { key: "palmares",    label: t("profile.tabs.palmares") },
            { key: "interest",    label: t("profile.tabs.interest") },
          ]}
          activeTab={tab}
          onSelect={(key) => {
            setTab(key);
            // Telemetri pr. redesign-fane (#2000) — samme mønster som Udvikling.
            if (key === "development") logEvent("feature_rider_development_tab_opened", { rider_id: rider.id });
            if (key === "scouting") logEvent("feature_rider_scouting_tab_opened", { rider_id: rider.id });
            if (key === "history") logEvent("feature_rider_history_tab_opened", { rider_id: rider.id });
            if (key === "results") logEvent("feature_rider_results_tab_opened", { rider_id: rider.id });
            if (key === "palmares") logEvent("feature_rider_palmares_tab_opened", { rider_id: rider.id });
            if (key === "interest") logEvent("feature_rider_interest_tab_opened", { rider_id: rider.id });
          }}
        />
      </div>

      <div className="max-w-5xl mx-auto pt-5 px-4 md:px-8 pb-24 md:pb-16">
      {/* #2000 stykke 2 — Overblik: objektivt snapshot. Evne-kolonner (3 kort) +
          ryttertype-radar (ægte type-ratings) + compact fysiologi-teaser. Intet
          scout-verdikt her (det lever i Scouting). */}
      {tab === "overview" && (
        rider.abilities ? (
          <div className="flex flex-col gap-[13px]">
            <RiderAbilityColumns
              abilities={rider.abilities}
            />
            <div className={`grid grid-cols-1 ${rider.physiology ? "lg:grid-cols-2" : ""} gap-[13px] items-start`}>
              <RiderTypeRadar
                rider={rider}
                onGoScouting={() => setTab("scouting")}
              />
              {rider.physiology && (
                <RiderOverviewPhysiology
                  physiology={rider.physiology}
                  weight={rider.weight}
                  onGoFysiologi={() => setTab("physiology")}
                />
              )}
            </div>
          </div>
        ) : (
          <Card className="p-5">
            <p className="text-cz-3 text-sm py-2">{t("stats.abilitiesPending")}</p>
          </Card>
        )
      )}

      {/* #2000 sidste faner — Resultater (PCS-stil: totaler + udfoldelige etapeløb),
          Interesse (ægte interesse-signaler) og Historik (kompakt handels-tabel).
          key={id} nulstiller fanens lokale state (filter/udfoldning) ved rytter-skift. */}
      {(tab === "results" || tab === "palmares") && (
        <ReservedBody name="rider-season-results" loading={seasonResults == null} rows={4} rowHeight={44}>
          {tab === "results"
            ? <RiderResultsTab key={rider.id} seasonRows={seasonResults?.rows} loadFailed={seasonResults?.failed} />
            : <RiderPalmaresTab key={rider.id} riderId={rider.id} seasonRows={seasonResults?.rows} loadFailed={seasonResults?.failed} />}
        </ReservedBody>
      )}

      {tab === "interest" && (
        <RiderInterestTab
          viewer={isMyRider ? "own" : "scouting"}
          watchlistCount={watchlistCount}
          viewerWatching={onWatchlist}
          visits={visits}
          interest={interest}
        />
      )}

      {tab === "history" && <RiderHistoryTab events={history} bidTimeline={bidTimeline} />}

      {tab === "training" && (
        <I18nReadyGate ns="training">
          <RiderTrainingTab
            rider={rider}
            training={training}
            trainingHistory={trainingHistory}
            progress={overviewProgress}
            viewer={isMyRider ? "own" : "scouting"}
            isRetired={isRetired}
          />
        </I18nReadyGate>
      )}

      {/* #2000 stykke 5 — Udvikling: registreret rating-udvikling pr. type +
          vækst denne sæson + træningsdrevet udviklingslog (kun egne ryttere).
          Loft/projektion er BEVIDST udskudt til ejer-review (balance-følsomt). */}
      {tab === "development" && (
        <RiderDevelopmentTab
          rider={rider}
          history={statHistory}
          onRetry={loadDevelopmentHistory}
          types={developmentTypes}
          trainingHistory={trainingHistory}
          viewer={isMyRider ? "own" : "scouting"}
          projection={projection}
          training={training}
        />
      )}

      {/* #4649 Pro v1.1 del B: Pro-lag OVENPÅ Udvikling-fanen — evne-kurver
          pr. sæson (alle 15 evner, ikke kun type-ratingen ovenfor). Gratis
          spillere ser en kort Pro-note; intet gratis fjernes eller skjules. */}
      {tab === "development" && (
        <div className="mt-[13px]">
          <RiderAbilityHistoryPro riderId={rider.id} myTeamId={myTeamId} />
        </div>
      )}

      {tab === "physiology" && (
        <RiderPhysiologyTab physiology={rider.physiology} benchmark={physBenchmark} />
      )}

      {/* Scouting bygges i egen slice — "på vej"-flade med roadmap-link +
          stemme-opfordring (ejer-beslutning 3/7). Scout-flowet (estimat +
          scout-knap) lever indtil da i hero'en. */}
      {tab === "scouting" && <RiderScoutingTab key={rider.id} rider={rider} scouting={scouting} />}
      </div>
    </div>
  );
}
