import { useState, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { useMarketData } from "../data/marketData.ts";

import AutoAcceptAuctionDialog from "../components/transfers/AutoAcceptAuctionDialog.js";
import BuyerCard8016 from "../components/transfers/buyerCard8016/BuyerCard8016.js"; // #8016
import { fetchPlayerFeatureFlags } from "../lib/playerFeatureFlags.js";
import { validTiming, readAutoListing, findCounterAutoListing } from "../lib/autoAccept2176.ts";
import RiderLink from "../components/RiderLink";
import MessageManagerButton from "../components/messages/MessageManagerButton.jsx"; // #3200
import TeamLink from "../components/TeamLink";
import RiderFilters, { DEFAULT_FILTERS } from "../components/RiderFilters";
import { useClientRiderFilters } from "../lib/useRiderFilters";
import { ConfettiModal } from "../components/ConfettiModal";
import { BidConfirmModal } from "../components/BidConfirmModal";
import { Flag } from "../components/Flag";
import { formatCz, getRiderMarketValue, getRiderSalary, computeBidValueDelta, computeValueDeviationPct } from "../lib/marketValues.js";
import { getEffectiveOfferAmount, isCounterAmount } from "../lib/offerAmount.js";
import { formatNumber, formatDate } from "../lib/intl";
import { resolveApiError } from "../lib/apiError";
// #5089: rytterprofilens salgs-knap laeser GET /api/transfers gennem en delt
// TTL-kopi (15 s). Hver listing-mutation HER skal rydde den noegle, ellers kan
// profilen vise en listing spilleren lige har fjernet/omprissat.
import { invalidateTransferListings2176 } from "../lib/sharedRequestCache.js";
import { sortRows } from "../lib/useTableSort.js";
import { previewBulkPriceAdjust } from "../lib/bulkPriceAdjust.js";
import { MAX_AMOUNT, parseAmountInput, parseAdjustmentValue } from "../lib/amountInput.js";
import { cycleSortState } from "../lib/riderSort.js";
// .tsx-modul importeret som .js (TypeScripts egen konvention — samme mønster som
// ReportTradeDialog.js i TeamTransferHistoryTab.jsx).
import TradeListPage from "./TradeListPage.js"; // #5257: "Alle handler"-fanens krop
import { useEmptyStatesEnabled } from "../lib/emptyStatesFlag.ts";
import ListedRiders from "../components/emptyStates/ListedRiders.tsx";
import { otherListings } from "../components/emptyStates/otherListings.ts";
import {
  AmountInput, EmptyState, ErrorState, ExchangeIcon, InboxIcon, PageLoader,
  PageHeader, Section, Button, Select, Tabs, TabList, Tab, BlockedNote,
  ArrowUpIcon, ArrowDownIcon, BikeIcon, ChevronRightIcon, SkeletonLines, CheckIcon, XIcon,
} from "../components/ui";
import { useBlockedAction, blockedByField } from "../lib/useBlockedAction.js";
import { useAmountFieldMessage } from "../lib/useAmountFieldMessage.ts";
import { useIsMobileViewport, useMediaQuery } from "../hooks/useMediaQuery.ts";
import { ABILITY_KEYS } from "../lib/abilities";
import { getRiderAge, retirementBidWarningTier } from "../lib/riderAge";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import NationCell from "../components/rider/NationCell";
import RiderNameCell from "../components/rider/RiderNameCell";
import TeamCell from "../components/rider/TeamCell";
import ValueDeltaBadge from "../components/rider/ValueDeltaBadge";
import { buttonClass } from "../components/ui/buttonStyles.js";
import { labelClass } from "../components/ui/fieldStyles.js";
import { MoreIcon } from "../components/ui";
import { EngineDataTable, useTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import TwoLines from "../components/ui/TwoLines.tsx";
import { bestRoleRanks } from "../components/team/bestRoleRank.ts";
import { legacyMarketHidden, MARKET_COLUMN_GROUPS, standardMarketColumns } from "../components/transfers/marketColumnChoice.ts";
import { TableSheet } from "../components/ui/TableTitleBar.tsx";
import SavedFilters, { useHideSavedFilters } from "../components/filters/SavedFilters.tsx";
import { riderBestRole, riderOverallRating } from "../lib/riderRating";
import { useScouting } from "../lib/useScouting.js";
import useStatsToggle from "../lib/useStatsToggle";
import { supabase } from "../lib/supabase";
import { Link } from "react-router";
import {
  RatingPlate, PotentialCell, RatingPotentialStack, SheetFact, useAbilityColumns, abilityColumnsControl,
} from "../components/market/marketTableCells.tsx";

// #2329: markedstabellens ÉN kanoniske sort-state (useSortState) — headers og
// de gamle knapper/evne-dropdown deler samme { sort, dir }, så de aldrig kan
// komme i konflikt. Erstattede den listing-niveau sortListings (#1185/#2031),
// som kun kunne rammes fra knapperne, ikke fra header-klik.
//
// #4628: de otte sorterings-knapper (#2031) og evne-dropdownen er fjernet —
// kolonneoverskrifterne sorterer allerede paa de samme noegler, saa fladen bar
// to idiomer for én state. Mobil-pariteten ligger nu i MarketSortControl.

// Numeriske kolonner + evner starter faldende ved første header-klik ("bedst/
// dyrest øverst"), som resten af sidens tabeller (riderSort-konventionen).
// #9329: med tabelstandarden tændt findes alle evner altid i kolonnesættet;
// kolonnearket skjuler dem (TanStacks kolonnesynlighed), i stedet for at siden
// fjerner dem fra sættet.
const ALL_ABILITY_KEYS = new Set(ABILITY_KEYS);

const MARKET_SORT_DESC_FIRST_KEYS = new Set(["age", "listed", "value", "salary", "price", "autoPrice", "rating", ...ABILITY_KEYS]);

// #9162: auto-prisen som tal, eller null naar opslaget ingen har (eller serveren
// ikke sender den, fordi auto-accept er slukket).
function listingAutoPrice(l) {
  const price = Number(l?.auto_accept_price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

// Accessorer pr. sorterbar kolonne. Rytterens evner er fladtgjort op på
// listing.rider[<key>] (flattenAbilities ved load) — se abilities.js (SSOT).
const NEWEST_FIRST = { sort: "listed", dir: /** @type {"asc" | "desc"} */ ("desc") };
const MARKET_SORT_ACCESSORS = {
  rider: (l) => (l.rider ? `${l.rider.firstname || ""} ${l.rider.lastname || ""}`.trim() || null : null),
  seller: (l) => l.seller?.name ?? null,
  // #3071: modul-konstant kan ikke se komponentens seasonYear-state — men
  // alders-SORTERING er ordinalt uafhængig af referenceåret (samme offset for
  // alle ryttere), så vi sorterer på det negerede fødselsår i stedet (ældre
  // fødselsår = højere alder). Ingen wall-clock involveret.
  age: (l) => (l.rider?.birthdate ? -new Date(l.rider.birthdate).getFullYear() : null),
  listed: (l) => (l.created_at ? new Date(l.created_at).getTime() : null),
  value: (l) => (l.rider ? getRiderMarketValue(l.rider) : null),
  salary: (l) => (l.rider ? getRiderSalary(l.rider) : null),
  price: (l) => l.asking_price ?? null,
  // #9162: opslag uden auto-pris sorteres sidst (sortRows' null-regel).
  autoPrice: (l) => listingAutoPrice(l),
  // #9011: rating-kolonnen (samme 1-99-tal som rytterdatabasen).
  rating: (l) => (l.rider ? riderOverallRating(l.rider) : null),
  ...Object.fromEntries(
    ABILITY_KEYS.map((key) => [key, (l) => (typeof l.rider?.[key] === "number" ? l.rider[key] : null)]),
  ),
};



// #987: faner kan deep-linkes via ?tab= (fx /transfers?tab=market fra nav'ens
// "Transferliste"-genvej). Ukendte værdier falder tilbage til "received".
// #2358: swap-fanen fjernet — swaps demoteres til en handling på rytterprofilen
// (SwapOfferButton, RiderStatsPage.jsx). Eksisterende åbne swap-tilbud er stadig
// synlige/besvarlige, blot flyttet ind i "received"/"sent" (se render nedenfor).
// #1994: loans-fanen fjernet — udlåns-featuren er afviklet.
// #5257: "trades" er den globale handelsliste (alle rytterskifter i spillet,
// nyeste øverst). Den er en REN læse-fane — den deler intet dataflow med de
// fire handels-faner, som alle handler om MINE egne tilbud.
const VALID_TABS = ["received", "sent", "archive", "market", "trades"];
const DEFAULT_TAB = "received";

// #58: de 6 sideordnede faner er grupperet i 3 handlingsorienterede modes, så en
// manager hurtigt ser "hvad skal jeg handle på nu?" uden at scanne 6 faner. Modes
// er ren UI-gruppering OVENPÅ det eksisterende ?tab=-dataflow: de gamle tab-værdier
// (og deres deep-links) router uændret — hvert mode peger blot på en delmængde af
// VALID_TABS. Rækkefølgen af faner i et mode = visnings-rækkefølge i sub-fane-båndet.
const TAB_MODES = [
  { key: "handle",       tabs: ["received"] },
  { key: "negotiations", tabs: ["sent", "archive"] },
  { key: "market",       tabs: ["market"] },
  // #5257 — "Alle handler": overblikket over hele spillets handelsaktivitet.
  // Ligger sidst, fordi den er til at ORIENTERE sig i, ikke til at handle i.
  { key: "trades",       tabs: ["trades"] },
];

// #4628 — mobil-sortering for markeds-tabellen. Paa mobil er de fleste sorterbare
// kolonneoverskrifter skjult (hidden sm/md:table-cell), saa saelger/alder/listet/
// loen ikke kan sorteres. Denne select + retnings-toggle eksponerer NOEJAGTIG de
// samme sort-noegler som headerne og skriver til samme marketSortState via
// handleMarketSort — ingen ny sort-logik. Synlig kun under sm-breakpointet.
// Samme komponent-moenster som RidersPage's MobileSortControl (#9).
function MarketSortControl({ sort, sortDir, onSort, statCols, t, autoPrice = false }) {
  const baseOptions = [
    { key: "rider", label: t("marketRow.rider") },
    { key: "seller", label: t("marketRow.seller") },
    { key: "age", label: t("marketRow.age") },
    { key: "listed", label: t("marketRow.listed") },
    { key: "rating", label: t("marketRow.rating") },
    { key: "value", label: t("marketRow.value") },
    { key: "salary", label: t("marketRow.salary") },
    { key: "price", label: t("marketRow.price") },
    ...(autoPrice ? [{ key: "autoPrice", label: t("autoAccept.autoPrice") }] : []),
  ];
  const options = [...baseOptions, ...statCols.map(({ key, label }) => ({ key, label }))];
  const dirAria = sortDir === "desc" ? t("marketSort.descAria") : t("marketSort.ascAria");

  return (
    <div className="sm:hidden flex items-end gap-2 mb-3">
      <label className="flex-1 min-w-0">
        {/* Ejer 4/12 (afv-14): samme overskrift som arkets andre felter. */}
        <span className={labelClass()}>{t("marketSort.label")}</span>
        <Select size="sm" value={sort} onChange={e => onSort(e.target.value)} className="w-full">
          {options.map(({ key, label }) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
      </label>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => onSort(sort)}
        aria-label={dirAria}
        title={dirAria}
        className="shrink-0"
      >
        {sortDir === "desc"
          ? <ArrowDownIcon size={16} aria-hidden="true" />
          : <ArrowUpIcon size={16} aria-hidden="true" />}
      </Button>
    </div>
  );
}

// tab → mode-opslag (afledt af TAB_MODES, så de aldrig kan divergere). Bruges til at
// udlede det aktive mode fra den aktive fane (som stadig lever i ?tab=).
const TAB_TO_MODE = Object.fromEntries(
  TAB_MODES.flatMap((m) => m.tabs.map((tab) => [tab, m.key])),
);

// #1529: stat-kolonnerne bruger de delte evnenøgler for tabellen og sorteringen.
// Erstattede de 14 PCM stat_*. Backend /api/transfers (+ my-offers/swaps) leverer
// rider_derived_abilities, som flades op på rytter-objektet (flattenAbilities) ved load.
//
// #2002: SwapCard's hurtig-preview er en KURATERET delmængde (4 evner) — men både
// rækkefølge og labels udledes af SSOT (abilities.js), så den aldrig kan divergere
// fra de andre evne-flader. Nøglerne holdes i ABILITY_KEYS-rækkefølge (guard-test i
// TransfersPage.abilities.test.js fejler hvis en nøgle er ukendt eller ude af orden),
// og navnet hentes fra den delte evneoversættelse.
const SWAP_PREVIEW_KEYS = ["climbing", "sprint", "flat", "time_trial"];

function useTimeAgo() {
  const { t } = useTranslation("transfers");
  return (d) => {
    if (!d) return t("relativeTime.dash");
    const diff = new Date() - new Date(d);
    const m = Math.floor(diff / 60000);
    const h = Math.floor(diff / 3600000);
    const day = Math.floor(diff / 86400000);
    if (m < 1) return t("relativeTime.justNow");
    if (m < 60) return t("relativeTime.minutes", { m });
    if (h < 24) return t("relativeTime.hours", { h });
    return t("relativeTime.days", { day });
  };
}

const STATUS_STYLE = {
  pending:                { color: "text-cz-accent-t",   bg: "bg-cz-accent/10 border-cz-accent/30" },
  countered:              { color: "text-cz-warning",  bg: "bg-cz-warning-bg border-cz-warning/30" },
  awaiting_confirmation:  { color: "text-cz-info",    bg: "bg-cz-info/20 border-cz-info/30" },
  accepted:               { color: "text-cz-success",   bg: "bg-cz-success-bg border-cz-success/30" },
  rejected:               { color: "text-cz-danger",     bg: "bg-cz-danger-bg border-cz-danger/30" },
  withdrawn:              { color: "text-cz-3",   bg: "bg-cz-subtle border-cz-border" },
};

const STATUS_LABEL_KEY = {
  pending: "status.pending",
  countered: "status.countered",
  awaiting_confirmation: "status.awaitingConfirmation",
  accepted: "status.accepted",
  rejected: "status.rejected",
  withdrawn: "status.withdrawn",
};

function statusCfg(t, status) {
  const style = STATUS_STYLE[status] || STATUS_STYLE.pending;
  const labelKey = STATUS_LABEL_KEY[status] || STATUS_LABEL_KEY.pending;
  return { ...style, label: t(labelKey) };
}

// #3200 (ejer-valg 3, 8/9): "Skriv til modparten" paa et tilbud. Aabner
// DM-traaden med den anden manager og citerer handlen som foerste linje.
// Citatet baerer KUN tal begge parter allerede kan se paa dette kort
// (rytter, det effektive beloeb, dato) - ingen skjulte tal.
function OfferMessageButton({ offer, counterparty }) {
  if (!counterparty?.id) return null;
  const amount = getEffectiveOfferAmount(offer);
  const riderName = [offer.rider?.firstname, offer.rider?.lastname].filter(Boolean).join(" ");
  return (
    <div className="mb-3">
      <MessageManagerButton
        teamId={counterparty.id}
        managerName={counterparty.name}
        context={{
          kind: "transfer_offer",
          refId: offer.id,
          riderName: riderName || null,
          amount: amount ?? null,
          occurredAt: offer.updated_at || offer.created_at || null,
        }}
      />
    </div>
  );
}

// ── Modtaget tilbud ──────────────────────────────────────────────────────────
function ReceivedOfferCard({ offer, onAction, showArchive = true, autoListing = /** @type {{ asking_price: number, auto_accept_price: number } | null} */ (null) }) {
  const { t } = useTranslation("transfers");
  const timeAgo = useTimeAgo();
  const [counterAmt, setCounterAmt] = useState(offer.offer_amount || 0);
  const [msg, setMsg] = useState("");
  const [mode, setMode] = useState(null);
  const [loading, setLoading] = useState(false);

  const autoPrice = Number(autoListing?.auto_accept_price);
  const counterBlocked = autoPrice > 0 && counterAmt >= autoPrice;
  const isPending = offer.status === "pending";
  const isAwaiting = offer.status === "awaiting_confirmation";
  // #6463: sælgerens eget modbud står åbent → sælgeren kan trække det tilbage.
  const isCountered = offer.status === "countered";
  const canArchive = showArchive && ["accepted", "rejected", "withdrawn"].includes(offer.status);
  const cfg = statusCfg(t, offer.status);
  // #4156: ét beløb, én kilde — samme regel som backend afregner efter.
  const priceNum = getEffectiveOfferAmount(offer);
  const price = priceNum != null ? formatNumber(priceNum) : "";

  async function doAction(action, extra = {}) {
    setLoading(true);
    try {
      await onAction(offer.id, action, extra);
      setMode(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    // #2849 bølge 2: kanonisk section-card-recipe (Section = 20px/16px mobil-
    // padding, ingen skygge). Bølge 6: statusfarven sendes nu som `borderClass`-prop.
    // Via className tabte den cascaden mod Cards egen hairline — og kun for GULD:
    // `.border-cz-info/30` ligger efter `.border-cz-border` i bundtet og virkede,
    // mens `.border-cz-accent/30` ligger før og forsvandt tavst. Resultatet var at
    // "afventer dig"-tilbud aldrig fik deres guldkant, mens "afventer modpart" fik sin.
    <Section
      borderClass={isAwaiting ? "border-cz-info/30" : isPending ? "border-cz-accent/30" : "border-cz-border"}
      className={`transition-all ${isAwaiting || isPending ? "" : "opacity-70"}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 mb-3">
        <div className="min-w-0">
          <RiderLink id={offer.rider?.id}
            className="text-cz-1 font-semibold hover:text-cz-accent-t transition-colors block">
            {offer.rider?.nationality_code && <Flag code={offer.rider.nationality_code} className="me-1" />}{offer.rider?.firstname} {offer.rider?.lastname}
          </RiderLink>
          <p className="text-cz-3 text-xs">{t("offerCard.from")}: <TeamLink id={offer.buyer?.id} className="hover:text-cz-accent-t transition-colors">{offer.buyer?.name || "—"}</TeamLink> · {t("offerCard.round", { round: offer.round || 1 })} · {timeAgo(offer.created_at)}</p>
        </div>
        <div className="flex flex-col gap-1 items-end shrink-0">
          <span className={`text-3xs uppercase px-2 py-1 rounded-full border font-medium ${cfg.bg} ${cfg.color}`}>
            {cfg.label}
          </span>
        </div>
      </div>

      <div className="bg-cz-subtle rounded-cz px-4 py-3 mb-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          {/* #4156: etiket OG beløb følger den samme værdi-baserede regel. Den
              gamle status-betingelse viste det oprindelige bud igen, så snart et
              modbud blev accepteret (status skifter væk fra "countered"). */}
          <p className="text-cz-3 text-xs uppercase tracking-wider mb-0.5">
            {isCounterAmount(offer) ? t("offerCard.counterLabel") : t("offerCard.offerLabel")}
          </p>
          <p className="text-cz-accent-t font-mono font-bold text-xl">
            {formatNumber(priceNum)} CZ$
          </p>
        </div>
        <div className="sm:text-right">
          <p className="text-cz-3 text-xs">{t("offerCard.value")}</p>
          <p className="text-cz-2 font-mono text-sm">{formatCz(getRiderMarketValue(offer.rider))}</p>
          <p className="text-cz-3 text-xs mt-1">
            {offer.rider?.contract_length != null ? t("offerCard.salary") : t("offerCard.estSalary")}:{" "}
            <span className="text-cz-2 font-mono">{formatCz(getRiderSalary(offer.rider))}</span>
          </p>
          {offer.rider?.contract_length != null ? (
            <p className="text-cz-3 text-3xs">{t("offerCard.contractExpires", { season: offer.rider.contract_end_season })}</p>
          ) : (
            <p className="text-cz-3 text-3xs">{t("offerCard.noContract")}</p>
          )}
        </div>
      </div>

      {offer.message && (
        <div className="bg-cz-subtle rounded-cz px-3 py-2 mb-3 text-cz-2 text-xs italic">
          &quot;{offer.message}&quot;
        </div>
      )}

      <OfferMessageButton offer={offer} counterparty={offer.buyer} />

      {isPending && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button onClick={() => doAction("accept")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-success-bg text-cz-success border border-cz-success/25 rounded-cz text-sm font-medium hover:bg-cz-success/15 transition-all disabled:opacity-50">
              <CheckIcon size={14} aria-hidden="true" />
              {t("offerCard.buttons.accept")}
            </button>
            <button onClick={() => setMode(mode === "counter" ? null : "counter")}
              className={`min-h-[44px] flex-1 py-2 rounded-cz text-sm font-medium border transition-all inline-flex items-center justify-center gap-1
                ${mode === "counter"
                  ? "bg-cz-warning-bg text-cz-warning border-cz-warning/30"
                  : "bg-cz-subtle text-cz-2 border-cz-border hover:bg-cz-subtle"}`}>
              <ExchangeIcon size={13} aria-hidden="true" />
              {t("offerCard.buttons.counter")}
            </button>
            <button onClick={() => doAction("reject")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm font-medium hover:bg-cz-danger-bg transition-all disabled:opacity-50">
              <XIcon size={14} aria-hidden="true" />
              {t("offerCard.buttons.reject")}
            </button>
          </div>

          {mode === "counter" && (
            <div className="bg-cz-subtle rounded-cz p-3 flex flex-col gap-2">
              {autoListing && autoPrice > 0 && t("autoAccept.listPrice",{defaultValue:""}) && t("autoAccept.autoPrice",{defaultValue:""}) && t("autoAccept.buyerOffer",{defaultValue:""}) && <dl className="text-xs space-y-1" data-testid="auto-counter-prices">
                {[["listPrice",autoListing.asking_price],["autoPrice",autoPrice],["buyerOffer",offer.offer_amount]].map(([key,amount]) => (
                  <div key={key} className="flex justify-between gap-3"><dt>{t(`autoAccept.${key}`,{defaultValue:""})}</dt><dd className="font-mono tabular-nums">{formatCz(amount)}</dd></div>
                ))}
              </dl>}
              <label htmlFor={`counter-${offer.id}`} className="text-cz-3 text-xs uppercase tracking-wider">{t("offerCard.form.counterLabel")}</label>
              <div className="flex flex-col sm:flex-row gap-2">
                <AmountInput id={`counter-${offer.id}`} value={counterAmt}
                  aria-invalid={counterBlocked || undefined}
                  aria-describedby={counterBlocked ? `counter-boundary-${offer.id}` : undefined}
                  onValueChange={v => setCounterAmt(v ?? 0)}
                  wrapperClassName="min-w-0 flex-1"
                  className={`w-full bg-cz-subtle border ${counterBlocked ? "border-cz-danger" : "border-cz-border"} rounded-cz px-3 py-2 text-cz-1 font-mono focus-visible:outline-2 focus-visible:outline-cz-accent`} />
                <button onClick={() => doAction("counter", { counter_amount: counterAmt, message: msg })}
                  disabled={loading || counterAmt <= 0 || counterBlocked}
                  className={`${buttonClass({ variant: "primary" })} w-full sm:w-auto`}>
                  {autoPrice > 0 ? t("autoAccept.sendCounter",{defaultValue:t("offerCard.buttons.send")}) : t("offerCard.buttons.send")}
                </button>
              </div>
              {counterBlocked && <div id={`counter-boundary-${offer.id}`} role="alert" className="text-xs text-cz-danger">
                <p>{t("autoAccept.counterBoundary",{price:formatCz(autoPrice)})}</p><p>{t("autoAccept.onlyBuyer")}</p>
              </div>}
              <input type="text" value={msg} onChange={e => setMsg(e.target.value)}
                placeholder={t("offerCard.form.messageBuyer")}
                className="bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm focus:outline-hidden" />
            </div>
          )}
        </div>
      )}

      {isAwaiting && (
        <div className="flex flex-col gap-2">
          {offer.seller_confirmed ? (
            <div className="bg-cz-info-bg border border-cz-info/20 rounded-cz px-4 py-3 text-center">
              <p className="text-cz-info text-sm font-medium">{t("offerCard.awaiting.sellerAccepted")}</p>
              <p className="text-cz-3 text-xs mt-1">{price} CZ$ · {offer.buyer?.name}</p>
            </div>
          ) : (
            <div className="flex gap-2">
              <button onClick={() => doAction("confirm")} disabled={loading}
                className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-info-bg text-cz-info border border-cz-info/25 rounded-cz text-sm font-medium hover:bg-cz-info/15 transition-all disabled:opacity-50">
                <CheckIcon size={14} aria-hidden="true" />
                {t("offerCard.buttons.confirmDeal", { amount: price })}
              </button>
            </div>
          )}
          <button onClick={() => doAction("cancel")} disabled={loading}
            className="min-h-[44px] w-full py-2 bg-cz-danger-bg text-cz-danger/70 border border-cz-danger/15 rounded-cz text-sm
              hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30 transition-all disabled:opacity-50">
            {t("offerCard.buttons.cancelDeal")}
          </button>
        </div>
      )}

      {isCountered && (
        <Button variant="secondary" size="sm" fullWidth
          onClick={() => doAction("withdraw_counter")} disabled={loading}>
          {t("offerCard.buttons.withdrawCounter")}
        </Button>
      )}

      {canArchive && (
        <Button variant="secondary" size="sm" fullWidth className="mt-3"
          onClick={() => doAction("archive")} disabled={loading}>
          {t("offerCard.buttons.archive")}
        </Button>
      )}
    </Section>
  );
}

// ── Sendt tilbud ─────────────────────────────────────────────────────────────
function SentOfferCard({ offer, onAction, showArchive = true }) {
  const { t } = useTranslation("transfers");
  const timeAgo = useTimeAgo();
  const [newAmt, setNewAmt] = useState(offer.counter_amount || offer.offer_amount || 0);
  const [msg, setMsg] = useState("");
  const [mode, setMode] = useState(null);
  const [loading, setLoading] = useState(false);

  const isCountered = offer.status === "countered";
  const isPending = offer.status === "pending";
  const isAwaiting = offer.status === "awaiting_confirmation";
  const isActive = isCountered || isPending || isAwaiting;
  const canArchive = showArchive && ["accepted", "rejected", "withdrawn"].includes(offer.status);
  const cfg = statusCfg(t, offer.status);
  // #4156: ét beløb, én kilde — samme regel som backend afregner efter.
  const priceNum = getEffectiveOfferAmount(offer);
  const price = priceNum != null ? formatNumber(priceNum) : "";
  // Mens modbuddet STÅR ÅBENT (status "countered") er de to beløb konkurrerende
  // forslag, og begge vises side om side. I alle andre tilstande er der kun ét
  // beløb i spil — det effektive. Før #4156 viste kortet altid det rå
  // offer_amount, så et ACCEPTERET modbud lignede en handel til dit eget bud.
  const primaryAmount = isCountered ? offer.offer_amount : priceNum;
  const primaryLabel = isCountered || !isCounterAmount(offer)
    ? t("offerCard.yourBidLabel")
    : t("offerCard.counterAmountLabel");

  async function doAction(action, extra = {}) {
    setLoading(true);
    try {
      await onAction(offer.id, action, extra);
      setMode(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    // #2849 bølge 2: kanonisk section-card-recipe, status-border via className-
    // override (samme mønster som ReceivedOfferCard/AuctionsPage bølge 1).
    <Section className={`transition-all
      ${isAwaiting ? "border-cz-info/30" : isCountered ? "border-cz-warning/30" : isActive ? "border-cz-border" : "border-cz-border opacity-60"}`}>
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 mb-3">
        <div className="min-w-0">
          <RiderLink id={offer.rider?.id}
            className="text-cz-1 font-semibold hover:text-cz-accent-t transition-colors block">
            {offer.rider?.nationality_code && <Flag code={offer.rider.nationality_code} className="me-1" />}{offer.rider?.firstname} {offer.rider?.lastname}
          </RiderLink>
          <p className="text-cz-3 text-xs">{t("offerCard.to")}: <TeamLink id={offer.seller?.id} className="hover:text-cz-accent-t transition-colors">{offer.seller?.name || "—"}</TeamLink> · {t("offerCard.round", { round: offer.round || 1 })} · {timeAgo(offer.updated_at)}</p>
        </div>
        <div className="flex flex-col gap-1 items-end shrink-0">
          <span className={`text-3xs uppercase px-2 py-1 rounded-full border font-medium ${cfg.bg} ${cfg.color}`}>
            {cfg.label}
          </span>
        </div>
      </div>

      <div className="bg-cz-subtle rounded-cz px-4 py-3 mb-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <p className="text-cz-3 text-xs uppercase tracking-wider mb-0.5">{primaryLabel}</p>
            <p className="text-cz-1 font-mono font-bold text-lg">{formatNumber(primaryAmount)} CZ$</p>
          </div>
          {isCountered && offer.counter_amount && (
            <div className="sm:text-right">
              {/* Modbuddet kommer fra SÆLGER her — "Dit modbud" (counterLabel)
                  hører til sælgerens eget kort. #4156. */}
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-0.5">{t("offerCard.counterAmountLabel")}</p>
              <p className="text-cz-warning font-mono font-bold text-lg">{formatNumber(offer.counter_amount)} CZ$</p>
            </div>
          )}
        </div>
      </div>

      {offer.message && (
        <div className="bg-cz-subtle rounded-cz px-3 py-2 mb-3 text-cz-2 text-xs italic">
          &quot;{offer.message}&quot;
        </div>
      )}

      <OfferMessageButton offer={offer} counterparty={offer.seller} />

      {isCountered && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2">
            <button onClick={() => doAction("accept_counter")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-success-bg text-cz-success border border-cz-success/25 rounded-cz text-sm font-medium hover:bg-cz-success/15 disabled:opacity-50">
              <CheckIcon size={14} aria-hidden="true" />
              {t("offerCard.buttons.acceptCounter", { amount: formatNumber(offer.counter_amount) })}
            </button>
            <button onClick={() => setMode(mode === "new_offer" ? null : "new_offer")}
              className={`min-h-[44px] px-4 py-2 rounded-cz text-sm font-medium border transition-all
                ${mode === "new_offer"
                  ? "bg-cz-info-bg text-cz-info border-cz-info/30"
                  : "bg-cz-subtle text-cz-2 border-cz-border hover:bg-cz-subtle"}`}>
              {t("offerCard.buttons.newOffer")}
            </button>
            <button onClick={() => doAction("withdraw")} disabled={loading}
              className="min-h-[44px] px-4 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm font-medium hover:bg-cz-danger-bg disabled:opacity-50">
              {t("offerCard.buttons.withdraw")}
            </button>
          </div>

          {mode === "new_offer" && (
            <div className="bg-cz-subtle rounded-cz p-3 flex flex-col gap-2">
              <label className="text-cz-3 text-xs uppercase tracking-wider">{t("offerCard.form.newOfferLabel")}</label>
              <div className="flex flex-col sm:flex-row gap-2">
                <AmountInput value={newAmt}
                  onValueChange={v => setNewAmt(v ?? 0)}
                  wrapperClassName="min-w-0 flex-1"
                  className="w-full bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono focus:outline-hidden focus:border-cz-accent" />
                <button onClick={() => doAction("new_offer", { counter_amount: newAmt, message: msg })}
                  disabled={loading || newAmt <= 0}
                  className={`${buttonClass({ variant: "primary" })} w-full sm:w-auto`}>
                  {t("offerCard.buttons.send")}
                </button>
              </div>
              <input type="text" value={msg} onChange={e => setMsg(e.target.value)}
                placeholder={t("offerCard.form.messagePlaceholder")}
                className="bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm focus:outline-hidden" />
            </div>
          )}
        </div>
      )}

      {isPending && (
        <Button variant="secondary" size="sm" fullWidth
          className="text-cz-3 hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30"
          onClick={() => doAction("withdraw")} disabled={loading}>
          {t("offerCard.buttons.withdrawOffer")}
        </Button>
      )}

      {isAwaiting && (
        <div className="flex flex-col gap-2">
          {offer.buyer_confirmed ? (
            <div className="bg-cz-info-bg border border-cz-info/20 rounded-cz px-4 py-3 text-center">
              <p className="text-cz-info text-sm font-medium">{t("offerCard.awaiting.buyerConfirmed")}</p>
              <p className="text-cz-3 text-xs mt-1">{price} CZ$ · {offer.seller?.name}</p>
            </div>
          ) : (
            <button onClick={() => doAction("confirm")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] w-full py-2 bg-cz-info-bg text-cz-info border border-cz-info/25 rounded-cz text-sm font-medium hover:bg-cz-info/15 transition-all disabled:opacity-50">
              <CheckIcon size={14} aria-hidden="true" />
              {t("offerCard.buttons.confirmDeal", { amount: price })}
            </button>
          )}
          <button onClick={() => doAction("cancel")} disabled={loading}
            className="min-h-[44px] w-full py-2 bg-cz-danger-bg text-cz-danger/70 border border-cz-danger/15 rounded-cz text-sm
              hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30 transition-all disabled:opacity-50">
            {t("offerCard.buttons.cancelDeal")}
          </button>
        </div>
      )}

      {canArchive && (
        <Button variant="secondary" size="sm" fullWidth className="mt-3"
          onClick={() => doAction("archive")} disabled={loading}>
          {t("offerCard.buttons.archive")}
        </Button>
      )}
    </Section>
  );
}

// ── Swap offer card ──────────────────────────────────────────────────────────
function SwapCard({ swap, myTeamId, onAction, showArchive = true }) {
  const { t } = useTranslation("transfers");
  const [counterCash, setCounterCash] = useState(swap.counter_cash ?? swap.cash_adjustment ?? 0);
  // #9409: et ugyldigt felt giver null, som gemmes som 0. Uden dette flag kunne
  // et modbud blive sendt med 0 kontant i stedet for det tastede beløb.
  const [counterCashValid, setCounterCashValid] = useState(true);
  const [mode, setMode] = useState(null);
  const [loading, setLoading] = useState(false);
  // Feltet tegnes forfra, hver gang modbud-panelet åbnes, og viser da det gemte
  // (gyldige) beløb. Flaget skal følge med, ellers er Send spærret uden grund.
  useEffect(() => { setCounterCashValid(true); }, [mode]);

  const isProposing     = swap.proposing?.id === myTeamId;
  const isReceiving     = swap.receiving?.id === myTeamId;
  const isPending       = swap.status === "pending";
  const isCountered     = swap.status === "countered";
  const isAwaiting      = swap.status === "awaiting_confirmation";
  // #3492: samme arkiv-affordance som transfertilbud har haft siden 30/4 —
  // uden den voksede Forhandlinger-fanen monotont med afsluttede bytteforslag.
  const canArchive = showArchive && ["accepted", "rejected", "withdrawn"].includes(swap.status);
  const cfg = statusCfg(t, swap.status);

  const effectiveCash = isCountered ? swap.counter_cash : swap.cash_adjustment;
  const cashLabel = effectiveCash === 0 ? t("swapCard.pureSwap")
    : effectiveCash > 0 ? t("swapCard.cashFrom", { amount: formatNumber(effectiveCash), team: swap.proposing?.name })
    : t("swapCard.cashFrom", { amount: formatNumber(Math.abs(effectiveCash)), team: swap.receiving?.name });

  async function doAction(action, extra = {}) {
    setLoading(true);
    try {
      await onAction(swap.id, action, extra);
      setMode(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    // #2849 bølge 2: kanonisk section-card-recipe, status-border via className-override.
    <Section className={`transition-all
      ${isAwaiting ? "border-cz-info/30" : isCountered ? "border-cz-warning/30" : isPending ? "border-cz-border" : "border-cz-border opacity-60"}`}>

      <div className="flex items-start justify-between mb-3">
        <div>
          <p className="text-cz-3 text-xs">
            {isProposing ? `${t("offerCard.to")}: ${swap.receiving?.name}` : `${t("offerCard.from")}: ${swap.proposing?.name}`}
          </p>
        </div>
        <span className={`text-3xs uppercase px-2 py-1 rounded-full border font-medium ${cfg.bg} ${cfg.color}`}>
          {cfg.label}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 mb-3">
        {[
          { label: isProposing ? t("swapCard.youOffer") : t("swapCard.theyOffer"), rider: swap.offered },
          { label: isProposing ? t("swapCard.youWant")  : t("swapCard.theyWant"),  rider: swap.requested },
        ].map(({ label, rider }) => (
          <RiderLink key={rider?.id} id={rider?.id}
            aria-label={rider ? `${rider.firstname} ${rider.lastname}` : undefined}
            className="group block bg-cz-subtle rounded-cz px-3 py-2 transition-colors hover:ring-1 hover:ring-cz-accent/30 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-cz-accent/40">
            <p className="text-cz-3 text-3xs uppercase tracking-wider mb-1">{label}</p>
            <p className="text-cz-1 text-sm font-semibold transition-colors group-hover:text-cz-accent-t">
              {rider?.firstname} {rider?.lastname}
            </p>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
              {SWAP_PREVIEW_KEYS.map((key) => (
                <span key={key} className="text-3xs text-cz-3">
                  {t(`rider:racePreview.derived.${key}`)}
                  <span className="ms-1 font-data tabular-nums text-cz-2">{rider?.[key] ?? "—"}</span>
                </span>
              ))}
            </div>
          </RiderLink>
        ))}
      </div>

      <div className={`rounded-cz px-3 py-2 mb-3 text-xs text-center font-medium
        ${effectiveCash === 0 ? "bg-cz-subtle text-cz-2" : "bg-cz-accent/10 text-cz-accent-t/80"}`}>
        {cashLabel}
        {isCountered && <span className="text-cz-warning ms-2">{t("swapCard.counterTag")}</span>}
      </div>

      {swap.message && (
        <div className="bg-cz-subtle rounded-cz px-3 py-2 mb-3 text-cz-2 text-xs italic">
          &quot;{swap.message}&quot;
        </div>
      )}

      {isPending && isReceiving && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <button onClick={() => doAction("accept")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-success-bg text-cz-success border border-cz-success/25 rounded-cz text-sm font-medium hover:bg-cz-success/15 disabled:opacity-50">
              <CheckIcon size={14} aria-hidden="true" />
              {t("swapCard.buttons.accept")}
            </button>
            <button onClick={() => setMode(mode === "counter" ? null : "counter")}
              className={`min-h-[44px] flex-1 py-2 rounded-cz text-sm font-medium border transition-all inline-flex items-center justify-center gap-1
                ${mode === "counter" ? "bg-cz-warning-bg text-cz-warning border-cz-warning/30" : "bg-cz-subtle text-cz-2 border-cz-border hover:bg-cz-subtle"}`}>
              <ExchangeIcon size={13} aria-hidden="true" />
              {t("swapCard.buttons.counter")}
            </button>
            <button onClick={() => doAction("reject")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm font-medium hover:bg-cz-danger-bg disabled:opacity-50">
              <XIcon size={14} aria-hidden="true" />
              {t("swapCard.buttons.reject")}
            </button>
          </div>
          {mode === "counter" && (
            <div className="bg-cz-subtle rounded-cz p-3 flex flex-col gap-2">
              <label className="text-cz-3 text-xs uppercase tracking-wider">{t("swapCard.form.cashReceiveLabel")}</label>
              <div className="flex gap-2">
                <AmountInput value={counterCash}
                  onValueChange={(v, meta) => { setCounterCash(v ?? 0); setCounterCashValid(meta.isValid); }}
                  allowNegative
                  wrapperClassName="flex-1"
                  className="w-full bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono focus:outline-hidden focus:border-cz-accent" />
                {/* #2843: counter_cash gemmes i SAMME konvention som cash_adjustment
                    (schema: positiv = proposing betaler receiving; transferExecution
                    vælger payer med `cash > 0 ? proposing : receiving`). Feltet
                    prefilles på linje ~450 med den RÅ lagrede værdi, så input'et ER
                    i rå konvention. For den modtagende part betyder positiv altså
                    "jeg modtager", præcis som cashReceiveLabel lover — værdien må
                    derfor IKKE negeres på vej ud. */}
                <button onClick={() => doAction("counter", { counter_cash: counterCash })}
                  disabled={loading || !counterCashValid}
                  className={buttonClass({ variant: "primary" })}>
                  {t("swapCard.buttons.send")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {isPending && isProposing && (
        <Button variant="secondary" size="sm" fullWidth
          className="text-cz-3 hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30"
          onClick={() => doAction("withdraw")} disabled={loading}>
          {t("swapCard.buttons.withdraw")}
        </Button>
      )}

      {isCountered && isProposing && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <button onClick={() => doAction("accept_counter")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] flex-1 py-2 bg-cz-success-bg text-cz-success border border-cz-success/25 rounded-cz text-sm font-medium hover:bg-cz-success/15 disabled:opacity-50">
              <CheckIcon size={14} aria-hidden="true" />
              {t("swapCard.buttons.acceptCounter")}
            </button>
            <button onClick={() => setMode(mode === "counter" ? null : "counter")}
              className={`min-h-[44px] flex-1 py-2 rounded-cz text-sm font-medium border transition-all inline-flex items-center justify-center gap-1
                ${mode === "counter" ? "bg-cz-warning-bg text-cz-warning border-cz-warning/30" : "bg-cz-subtle text-cz-2 border-cz-border hover:bg-cz-subtle"}`}>
              <ExchangeIcon size={13} aria-hidden="true" />
              {t("swapCard.buttons.counter")}
            </button>
            <button onClick={() => doAction("withdraw")} disabled={loading}
              className="min-h-[44px] px-4 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm hover:bg-cz-danger-bg disabled:opacity-50">
              {t("swapCard.buttons.rejectShort")}
            </button>
          </div>
          {mode === "counter" && (
            <div className="bg-cz-subtle rounded-cz p-3 flex flex-col gap-2">
              <label className="text-cz-3 text-xs uppercase tracking-wider">{t("swapCard.form.cashPayLabel")}</label>
              <div className="flex gap-2">
                <AmountInput value={counterCash}
                  onValueChange={(v, meta) => { setCounterCash(v ?? 0); setCounterCashValid(meta.isValid); }}
                  allowNegative
                  wrapperClassName="flex-1"
                  className="w-full bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono focus:outline-hidden focus:border-cz-accent" />
                <button onClick={() => doAction("counter", { counter_cash: counterCash })}
                  disabled={loading || !counterCashValid}
                  className={buttonClass({ variant: "primary" })}>
                  {t("swapCard.buttons.send")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {isAwaiting && (
        <div className="flex flex-col gap-2">
          {(isProposing ? swap.proposing_confirmed : swap.receiving_confirmed) ? (
            <div className="bg-cz-info-bg border border-cz-info/20 rounded-cz px-4 py-3 text-center">
              <p className="text-cz-info text-sm font-medium">{t("swapCard.awaiting.selfConfirmed")}</p>
            </div>
          ) : (
            <button onClick={() => doAction("confirm")} disabled={loading}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] w-full py-2 bg-cz-info-bg text-cz-info border border-cz-info/25 rounded-cz text-sm font-medium hover:bg-cz-info/15 disabled:opacity-50">
              <CheckIcon size={14} aria-hidden="true" />
              {t("swapCard.buttons.confirmSwap")}
            </button>
          )}
          <button onClick={() => doAction("cancel")} disabled={loading}
            className="min-h-[44px] w-full py-2 bg-cz-danger-bg text-cz-danger/70 border border-cz-danger/15 rounded-cz text-sm
              hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30 transition-all disabled:opacity-50">
            {t("swapCard.buttons.cancelSwap")}
          </button>
        </div>
      )}

      {canArchive && (
        <Button variant="secondary" size="sm" fullWidth className="mt-3"
          onClick={() => doAction("archive")} disabled={loading}>
          {t("swapCard.buttons.archive")}
        </Button>
      )}
    </Section>
  );
}

// ── Egne listings: redigér pris + fjern (#1185) ──────────────────────────────
// Fjern-flowet bruger in-app confirm i stedet for window.confirm — native
// confirm-dialoger undertrykkes i visse mobile in-app-browsere/PWA-kontekster,
// så knappen virkede ikke for alle på mobil. Eneste player-facing window.confirm
// i appen lå her.
function OwnListingActions({ listing, riderName, onRemove, onUpdatePrice }) {
  const { t } = useTranslation("transfers");
  const [mode, setMode] = useState(null); // null | "edit" | "confirmRemove"
  const [price, setPrice] = useState(listing.asking_price || 0);
  const [busy, setBusy] = useState(false);

  const priceInvalid = !Number.isInteger(price) || price <= 0;
  // #3012: knappen var disabled uden nogen synlig grund — spilleren kunne ikke
  // se HVAD der gjorde prisen ugyldig.
  // #9409: er teksten i feltet ugyldig, viser feltet selv beskeden, og noten her udelades.
  const priceField = useAmountFieldMessage();
  const priceBlock = blockedByField(
    useBlockedAction(!busy && priceInvalid ? t("transferCard.priceInvalid") : null),
    !busy && priceField.invalid && priceField.feedbackId,
  );

  async function savePrice() {
    setBusy(true);
    try {
      // Luk kun edit-formen ved succes — ved fejl (toast vises af parent)
      // beholder vi formen åben så prisen kan rettes uden at genåbne.
      const ok = await onUpdatePrice(listing.id, price);
      if (ok) setMode(null);
    } finally {
      setBusy(false);
    }
  }

  async function performRemove() {
    setBusy(true);
    try {
      await onRemove(listing.id, riderName);
    } finally {
      setBusy(false);
    }
  }

  if (mode === "edit") {
    return (
      <div className="bg-cz-subtle rounded-cz p-3 flex flex-col gap-2">
        <label className="text-cz-3 text-xs uppercase tracking-wider">{t("transferCard.editPriceLabel")}</label>
        <div className="flex flex-col sm:flex-row gap-2">
          <AmountInput value={price}
            onValueChange={(v, meta) => { setPrice(v); priceField.track(meta); }}
            feedbackId={priceField.feedbackId}
            onTextDiscarded={priceField.reset}
            data-testid="transfer-edit-price-input"
            wrapperClassName="min-w-0 flex-1"
            className="w-full min-h-[44px] bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-sm focus:outline-hidden focus:border-cz-accent" />
          <div className="flex gap-2">
            <Button variant="primary" size="sm" className="flex-1 sm:flex-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={priceBlock.guard(savePrice)} loading={busy}
              disabled={busy} {...priceBlock.blockedProps}>
              {t("transferCard.savePrice")}
            </Button>
            <Button variant="secondary" size="sm" className="flex-1 sm:flex-none"
              onClick={() => { setMode(null); setPrice(listing.asking_price || 0); }} disabled={busy}>
              {t("transferCard.cancel")}
            </Button>
          </div>
        </div>
        {priceBlock.reason && (
          <BlockedNote id={priceBlock.reasonId} pulseKey={priceBlock.pulseKey} className="text-2xs">
            {priceBlock.reason}
          </BlockedNote>
        )}
      </div>
    );
  }

  if (mode === "confirmRemove") {
    return (
      <div className="bg-cz-subtle rounded-cz p-3 flex flex-col gap-2">
        <p className="text-cz-2 text-sm">{t("transferCard.removeConfirm", { riderName })}</p>
        <div className="flex gap-2">
          <button onClick={performRemove} disabled={busy}
            className="flex-1 min-h-[44px] py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm font-medium hover:bg-cz-danger-bg disabled:opacity-50 transition-all">
            {busy ? t("transferCard.removing") : t("transferCard.confirmRemoveButton")}
          </button>
          <Button variant="secondary" size="sm" className="flex-1"
            onClick={() => setMode(null)} disabled={busy}>
            {t("transferCard.cancel")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      <Button variant="secondary" size="sm"
        aria-label={t("transferCard.editPriceAria", { riderName })}
        onClick={() => { setPrice(listing.asking_price || 0); setMode("edit"); }}>
        {t("transferCard.editPrice")}
      </Button>
      <Button variant="secondary" size="sm"
        aria-label={t("transferCard.removeAria", { riderName })}
        className="hover:bg-cz-danger-bg hover:text-cz-danger hover:border-cz-danger/30"
        onClick={() => setMode("confirmRemove")}>
        {t("transferCard.removeListing")}
      </Button>
    </div>
  );
}

// ── Market-tabellen (#1523 → #9011) ─────────────────────────────────────────
// #9011 (ejer 4/12, wireframe 02b): markedet er rytterdatabasens TASTE-tabel
// (DataTable). Den transferliste-specifikke funktionalitet (tilbud, redigér/
// fjern, auto-accept) bor i rækkens ark: bundark på telefon, panel til højre på
// computer, åbnet fra ···/handlingsknappen.

// Bud-form (ikke-egen listing) — samme felter/validering som TransferCard.
function MarketOfferForm({ listing, onOffer, seasonYear, layout = "inline", onConfirmChange = /** @type {((open: boolean) => void) | null} */ (null) }) {
  const { t } = useTranslation("transfers");
  const [offerAmt, setOfferAmt] = useState(listing.asking_price || 0);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const riderName = listing.rider ? `${listing.rider.firstname} ${listing.rider.lastname}` : t("transferCard.ridersForSale");
  useEffect(() => {
    onConfirmChange?.(confirmOpen);
  }, [confirmOpen, onConfirmChange]);

  async function performSendOffer() {
    setLoading(true);
    try {
      await onOffer(listing.rider?.id, offerAmt, msg);
      setConfirmOpen(false);
    } finally {
      setLoading(false);
    }
  }

  // #3012: knappen var disabled ved offerAmt<=0 uden nogen synlig grund.
  // #9409: er teksten i feltet ugyldig, viser feltet selv beskeden, og noten her udelades.
  const offerField = useAmountFieldMessage();
  const offerBlock = blockedByField(
    useBlockedAction(!loading && offerAmt <= 0 ? t("offerCard.form.offerAmountBlocked") : null),
    !loading && offerField.invalid && offerField.feedbackId,
  );

  // #9011: i rækkens ark (wireframe 02b punkt 6) står felterne under hinanden,
  // og "Send tilbud" er arkets ene gold-knap i fuld bredde.
  if (layout === "sheet") {
    return (
      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs text-cz-2">
          {t("marketRow.offerLabel")}
          <AmountInput value={offerAmt}
            onValueChange={(v, meta) => { setOfferAmt(v ?? 0); offerField.track(meta); }}
            feedbackId={offerField.feedbackId}
            onTextDiscarded={offerField.reset}
            data-testid="market-offer-amount"
            wrapperClassName="min-w-0"
            className="w-full min-h-[44px] bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-sm focus:outline-hidden focus:border-cz-accent" />
        </label>
        <input type="text" value={msg} onChange={e => setMsg(e.target.value)}
          placeholder={t("transferCard.messagePlaceholder")}
          aria-label={t("transferCard.messagePlaceholder")}
          className="min-h-[44px] bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm focus:outline-hidden focus:border-cz-accent" />
        <Button variant="primary" className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          data-testid="market-offer-send"
          onClick={offerBlock.guard(() => setConfirmOpen(true))}
          loading={loading} disabled={loading} {...offerBlock.blockedProps}>
          {t("marketRow.offer")}
        </Button>
        {offerBlock.reason && (
          <BlockedNote id={offerBlock.reasonId} pulseKey={offerBlock.pulseKey} className="text-2xs">
            {offerBlock.reason}
          </BlockedNote>
        )}
        <BidConfirmModal
          show={confirmOpen}
          mode="transfer"
          riderName={riderName}
          amount={offerAmt}
          retirementTier={retirementBidWarningTier(listing.rider?.birthdate, seasonYear)}
          busy={loading}
          onCancel={() => { if (!loading) setConfirmOpen(false); }}
          onConfirm={performSendOffer}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col sm:flex-row gap-2">
        <AmountInput value={offerAmt}
          onValueChange={(v, meta) => { setOfferAmt(v ?? 0); offerField.track(meta); }}
          feedbackId={offerField.feedbackId}
          onTextDiscarded={offerField.reset}
          aria-label={t("offerCard.form.newOfferLabel")}
          wrapperClassName="min-w-0 flex-1"
          className="w-full min-h-[44px] bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 font-mono text-sm focus:outline-hidden focus:border-cz-accent" />
        <Button variant="primary" size="sm" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={offerBlock.guard(() => setConfirmOpen(true))}
          loading={loading} disabled={loading} {...offerBlock.blockedProps}>
          {t("transferCard.send")}
        </Button>
      </div>
      {offerBlock.reason && (
        <BlockedNote id={offerBlock.reasonId} pulseKey={offerBlock.pulseKey} className="text-2xs">
          {offerBlock.reason}
        </BlockedNote>
      )}
      <input type="text" value={msg} onChange={e => setMsg(e.target.value)}
        placeholder={t("transferCard.messagePlaceholder")}
        className="bg-cz-card border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-xs focus:outline-hidden focus:border-cz-accent" />
      <BidConfirmModal
        show={confirmOpen}
        mode="transfer"
        riderName={riderName}
        amount={offerAmt}
        retirementTier={retirementBidWarningTier(listing.rider?.birthdate, seasonYear)}
        busy={loading}
        onCancel={() => { if (!loading) setConfirmOpen(false); }}
        onConfirm={performSendOffer}
      />
    </div>
  );
}

// #9011 (wireframe 02b punkt 6): rækkens ark. Alle tal om rytteren, så den
// eneste gold-knap (Send tilbud) og Åbn profil. Egne opslag: redigér/fjern.
// Auto-accept (#8016): købekortet.
function MarketListingSheet({ listing, myTeamId, seasonYear, scouting, onClose, onOffer, onRemove, onUpdatePrice, onStartAuction, selected = false, onToggleSelect, sellerLink = false }) {
  const { t } = useTranslation("transfers");
  const { t: tRider } = useTranslation("rider");
  const rider = listing.rider;
  const isOwn = listing.seller?.id === myTeamId;
  const riderName = rider ? `${rider.firstname} ${rider.lastname}` : t("transferCard.ridersForSale");
  const valueDelta = computeBidValueDelta(listing.asking_price, rider);
  const age = getRiderAge(rider?.birthdate, seasonYear);
  // Bud-bekraeftelsen aabnes inde fra arket: imens ejer den Escape og Tab.
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <TableSheet open paused={confirmOpen} onClose={onClose} title={riderName} closeLabel={t("marketRow.close")}>
      <div data-testid="market-listing-sheet" className="flex flex-col gap-3">
        <p className="flex items-center gap-2 text-xs text-cz-3">
          {rider?.nationality_code && <NationCell code={rider.nationality_code} flagOnly />}
          {/* Ejer 24/12: Sælger og Til salg er slået fra fra start på computer, så holdets side og datoen kan nås her. */}
          {sellerLink ? (
            <span>
              <TeamLink id={listing.seller?.id} tab={undefined} className="text-cz-2 underline-offset-2 hover:text-cz-1 hover:underline">{listing.seller?.name ?? "—"}</TeamLink>
              {" · "}{t("marketRow.sheetAge", { age: age ?? "—" })}
            </span>
          ) : t("marketRow.sheetMeta", { seller: listing.seller?.name ?? "—", age: age ?? "—" })}
        </p>
        <dl className="border-y border-cz-border py-1">
          {sellerLink && listing.created_at && (
            <SheetFact label={t("marketRow.listed")}>{formatDate(listing.created_at, null, { day: "numeric", month: "short" })}</SheetFact>
          )}
          <SheetFact label={t("marketRow.price")}>{formatCz(listing.asking_price)}</SheetFact>
          <SheetFact label={t("marketRow.value")}>
            {formatCz(getRiderMarketValue(rider))}
            <ValueDeltaBadge valueDelta={valueDelta} ns="transfers" as="span" className="ms-1 text-2xs" />
          </SheetFact>
          <SheetFact label={t("marketRow.salary")}>{formatCz(getRiderSalary(rider))}</SheetFact>
          <SheetFact label={t("marketRow.rating")}><RatingPlate rider={rider} /></SheetFact>
          <SheetFact label={tRider("header.potential")}><PotentialCell rider={rider} scouting={scouting} /></SheetFact>
          {onStartAuction && Number(listing.auto_accept_price) > 0 && isOwn && (
            <SheetFact label={t("autoAccept.listingAutoPrice")}>
              <span data-testid="listing-auto-price">{formatCz(Number(listing.auto_accept_price))}</span>
            </SheetFact>
          )}
        </dl>
        {isOwn && onToggleSelect && (
          // Telefonen har ingen markeringskolonne: opslaget vælges til
          // fælles prisændring her.
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-cz-2">
            <input
              type="checkbox"
              data-testid={`sheet-bulk-select-${listing.id}`}
              checked={selected}
              onChange={onToggleSelect}
              className="h-[18px] w-[18px] flex-none cursor-pointer accent-cz-accent"
            />
            {t("marketRow.selectInSheet")}
          </label>
        )}
        {isOwn ? (
          <OwnListingActions listing={listing} riderName={riderName} onRemove={onRemove} onUpdatePrice={onUpdatePrice} />
        ) : onStartAuction && Number(listing.auto_accept_price) > 0 ? (
          <BuyerCard8016 listing={listing} onOffer={onOffer} seasonYear={seasonYear} onStartAuction={onStartAuction} onConfirmChange={setConfirmOpen} />
        ) : (
          <MarketOfferForm listing={listing} onOffer={onOffer} seasonYear={seasonYear} layout="sheet" onConfirmChange={setConfirmOpen} />
        )}
        {rider?.id && (
          <Link to={`/riders/${rider.id}`} className={buttonClass({ variant: "ghost", size: "sm" })} data-testid="market-open-profile">
            {t("marketRow.openProfile")}
          </Link>
        )}
      </div>
    </TableSheet>
  );
}

// ── Bulk-prisredigering (#2451) ──────────────────────────────────────────────
// Football Manager-inspireret liste-redigering: markér flere EGNE listinger
// (checkboxes i tabellen) og anvend én pris-justering på dem alle i ét klik —
// i stedet for redigér-pris-dialogen pr. rytter (OwnListingActions). Den
// relative justering ("+10% på alle markerede") er dét der gør bulk hurtigere
// end at redigere sekventielt (ejer-direktiv, #2451). Kun synlig når mindst én
// egen listing er markeret — resten af tiden er tabellen uændret.
/** @type {Array<"percent" | "amount" | "set">} */
const BULK_MODES = ["percent", "amount", "set"];
const BULK_PREVIEW_VISIBLE = 5;

function BulkPriceEditor({ selectedListings, onApply, onClear, busy }) {
  const { t } = useTranslation("transfers");
  const [mode, setMode] = useState(/** @type {"percent" | "amount" | "set"} */ ("percent"));
  const [rawValue, setRawValue] = useState("");

  // #3495: parseFloat("150.000", "set") ville have samme faktor-1000-fejl
  // som transferlistens pris-felt — parseAdjustmentValue er mode-bevidst
  // (set/amount = heltals-CZ$ med tusind-normalisering, percent = decimal).
  const parsedValue = parseAdjustmentValue(rawValue, mode);
  const hasValue = rawValue.trim() !== "" && parsedValue.valid;
  const value = parsedValue.valid ? parsedValue.value : null;
  const preview = hasValue && value !== null
    ? previewBulkPriceAdjust(selectedListings, { mode, value })
    : [];
  const changedCount = preview.filter(p => p.changed).length;
  const showInvalid = rawValue.trim() !== "" && !parsedValue.valid;

  // Rytternavn pr. listing-id til preview-rækkerne (selectedListings bærer
  // rider-objektet, previewBulkPriceAdjust kender kun id/from/to).
  const riderNameById = new Map(
    selectedListings.map(l => [l.id, l.rider ? `${l.rider.firstname} ${l.rider.lastname}` : "—"]),
  );

  return (
    <Section data-testid="bulk-price-editor" borderClass="border-cz-accent/30" className="mb-3 flex flex-col gap-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <span className="text-cz-1 text-sm font-semibold">
          {t("bulkPrice.selected", { count: selectedListings.length })}
        </span>
        <Button variant="ghost" size="sm" className="self-start sm:self-auto"
          onClick={onClear} disabled={busy}>
          {t("bulkPrice.clear")}
        </Button>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="flex gap-1 flex-wrap">
          {BULK_MODES.map(m => (
            <Button key={m} variant="secondary" size="sm" disabled={busy}
              onClick={() => setMode(m)}
              className={mode === m ? "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30" : ""}>
              {t(`bulkPrice.mode.${m}`)}
            </Button>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <input
            type="text"
            inputMode={mode === "percent" ? "decimal" : "numeric"}
            data-testid="bulk-price-value"
            value={rawValue}
            onChange={e => setRawValue(e.target.value)}
            placeholder={t(`bulkPrice.valuePlaceholder.${mode}`)}
            aria-label={t("bulkPrice.valueLabel")}
            aria-invalid={showInvalid || undefined}
            className={`w-full min-h-[44px] bg-cz-subtle border rounded-cz px-3 py-2
              text-cz-1 font-mono text-sm focus:outline-hidden
              ${showInvalid ? "border-cz-danger focus:border-cz-danger" : "border-cz-border focus:border-cz-accent"}`}
          />
          {showInvalid && (
            <p className="text-2xs text-cz-danger mt-1" data-testid="bulk-price-error">
              {parsedValue.reason === "too_large"
                ? t("common:amountInput.tooLarge", { max: formatNumber(MAX_AMOUNT) })
                : t("common:amountInput.invalid")}
            </p>
          )}
          {!showInvalid && hasValue && mode !== "percent" && (
            <p className="text-2xs text-cz-3 mt-1 tabular-nums">
              {t("common:amountInput.parsedPreview", { amount: formatNumber(value) })}
            </p>
          )}
        </div>
      </div>

      {/* Preview: rytter + nuværende pris → ny pris, så justeringen aldrig er en
          overraskelse efter "Anvend". */}
      <div className="bg-cz-subtle rounded-cz p-3">
        <p className="text-cz-3 text-3xs uppercase tracking-wider mb-2">{t("bulkPrice.previewTitle")}</p>
        {preview.length === 0 ? (
          <p className="text-cz-3 text-xs">{t("bulkPrice.previewEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {preview.slice(0, BULK_PREVIEW_VISIBLE).map(p => (
              <li key={p.id} className="flex items-center justify-between text-xs gap-2">
                <span className="text-cz-2 truncate">{riderNameById.get(p.id)}</span>
                <span className="font-mono whitespace-nowrap">
                  <span className="text-cz-3">{formatNumber(p.from)}</span>
                  <ChevronRightIcon size={12} aria-hidden="true" className="inline mx-1 text-cz-3" />
                  <span className={p.changed ? "text-cz-accent-t font-bold" : "text-cz-3"}>{formatNumber(p.to)}</span>
                  <span className="text-cz-3"> CZ$</span>
                </span>
              </li>
            ))}
            {preview.length > BULK_PREVIEW_VISIBLE && (
              <li className="text-cz-3 text-3xs">{t("bulkPrice.previewMore", { count: preview.length - BULK_PREVIEW_VISIBLE })}</li>
            )}
          </ul>
        )}
      </div>

      <Button
        variant="primary" size="sm" className="w-full sm:w-auto sm:self-end"
        data-testid="bulk-price-apply"
        onClick={() => onApply({ mode, value })}
        disabled={busy || !hasValue || changedCount === 0}>
        {busy ? t("bulkPrice.applying") : t("bulkPrice.apply", { count: changedCount })}
      </Button>
    </Section>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────
export default function TransfersPage() {
  const { t } = useTranslation("transfers");
  const { t: tCommon } = useTranslation("common");
  const { t: tRider } = useTranslation("rider");
  const listingStats = ABILITY_KEYS.map((key) => ({ key, label: t(`rider:racePreview.derived.${key}`) }));
  const navigate = useNavigate();
  // #3071: sæson-referenceår til alders-visning/filtre (se riderAge.js).
  const seasonYear = useActiveSeasonYear();
  // #987: aktiv fane lever i URL'en (?tab=) så nav-genvejen "Transferliste"
  // (/transfers?tab=market) og delte links lander på den rigtige fane.
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab = VALID_TABS.includes(tabParam) ? tabParam : DEFAULT_TAB;
  function setTab(key) {
    setSearchParams(key === DEFAULT_TAB ? {} : { tab: key }, { replace: true });
  }
  // #1569: en ny spiller har ALLE handels-faner tomme (ingen tilbud/swaps/
  // archive), så default-fanen 'received' var en tom blindgyde. Når data er loadet
  // og alle handels-faner er tomme — og manageren ikke selv har deep-linket en
  // fane — defaulter vi ÉN gang til 'market'-fanen, hvor der faktisk er ryttere.
  const didDefaultTabRef = useRef(false);
  const [autoAccept, setAutoAccept] = useState(false);
  const [auctionTiming, setAuctionTiming] = useState(/** @type {import("../lib/autoAccept2176.ts").AuctionTiming | null} */ (null));
  const [auctionListing, setAuctionListing] = useState(/** @type {import("../components/transfers/AutoAcceptAuctionDialog.tsx").AutoListing | null} */ (null));
  const [auctionDraft, setAuctionDraft] = useState(/** @type {{ bid: number, duration: number } | null} */ (null));
  const [auctionNow, setAuctionNow] = useState(/** @type {Date | null} */ (null));
  const { listings, sentOffers, receivedOffers, archivedSentOffers, archivedReceivedOffers, sentSwaps, receivedSwaps, archivedSentSwaps, archivedReceivedSwaps, myTeamId, myBalance, loading, hasData, failurePresentation, error: dataError, loadAll, request: apiFetch, getHeaders, refreshListings } = useMarketData();
  const hideSavedFilters = useHideSavedFilters(myTeamId); // #6584
  const [celebration, setCelebration] = useState(null);
  const [msg, setMsg] = useState({ text: "", type: "success" });
  // #2329: markedstabellens ÉN kanoniske sort-state — delt af header-klik
  // (klik = cycleSortState, samme klik-cyklus som resten af siden via
  // useSortState) OG de gamle knapper/evne-dropdown (klik = præcis
  // sort+retning). Samme { sort, dir } uanset indgang, så de aldrig kan
  // komme i konflikt.
  const [marketSortState, setMarketSortState] = useState({ sort: "listed", dir: "desc" });
  // Bedste rolle nu findes kun i den færdige tabel; ellers gælder de nyeste først, også ved næste tryk.
  function shownSort(state) {
    return state.sort === "bestRole" && !standardDesktop ? NEWEST_FIRST : state;
  }
  // Knappen forsvinder, når den er brugt; så flyttes tastaturets plads til teksten, der læses op.
  const sortNoteRef = useRef(/** @type {HTMLSpanElement | null} */ (null));
  function sortNewestFirst() {
    flushSync(() => setMarketSortState(NEWEST_FIRST));
    sortNoteRef.current?.focus({ preventScroll: true });
  }
  function handleMarketSort(key) {
    setMarketSortState((cur) => cycleSortState(shownSort(cur), key, MARKET_SORT_DESC_FIRST_KEYS));
  }
  // #9011: markedet er en DataTable (rytterdatabasens TASTE-tabel). Rækkens
  // handlinger bor i et ark (bundark på telefon, panel på computer).
  const [sheetListingId, setSheetListingId] = useState(/** @type {string | null} */ (null));
  const isMobile = useIsMobileViewport();
  // #9447: tomme faner som rolig linje bag kontakten empty_states_9447.
  const emptyLine = /** @type {{ variant: "card" | "line", framed: boolean }} */ (
    useEmptyStatesEnabled() ? { variant: "line", framed: false } : { variant: "card", framed: true });
  const scouting = useScouting();
  // Den gamle tabel starter med alle evner. Bevar sættet til telefonens lagernøgle.
  const {
    visibleStats: marketStats, toggleStat: toggleMarketStat, showAll: showAllMarketStats, hideAll: hideAllMarketStats,
  } = useStatsToggle({ storageKey: "cz-market-visible-stats", defaultVisible: ABILITY_KEYS });
  const tableEngine = useTableEngine("transfers");
  const standardDesktop = tableEngine.standard && !isMobile;
  const roomyBar = useMediaQuery("(min-width: 1400px)");
  const widestBar = useMediaQuery("(min-width: 1600px)");
  // Bedste rolle nu findes kun i den færdige tabel på computer; uden den står de nyeste øverst.
  const { sort: marketSort, dir: marketSortDir } = shownSort(marketSortState);
  const [marketShown, setMarketShown] = useState(/** @type {string[] | null} */ (null));
  const { t: tTypes, i18n } = useTranslation("riderTypes");
  const marketAbilityCols = useAbilityColumns(standardDesktop ? ALL_ABILITY_KEYS : marketStats);
  // Telefonens listevalg i titellinjen ("Alle opslag ▾", wireframe 02b punkt 1).
  const [marketList, setMarketList] = useState("all");
  // Gemte filtre gemmes på kontoen (SavedFilters, #9116).
  const [userId, setUserId] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    let current = true;
    supabase.auth.getUser().then(({ data }) => {
      if (current) setUserId(data?.user?.id ?? null);
    });
    return () => { current = false; };
  }, []);

  // #2451: bulk-prisredigering — markering af FLERE egne listinger til én samlet
  // pris-justering ("+10% på alle markerede"), i stedet for redigér-pris-dialogen
  // pr. rytter (OwnListingActions). Selection lever på id — filtreres/sorteres
  // listen om, forbliver markeringen intakt (kun rensning ved eksplicit "ryd").
  const [selectedListingIds, setSelectedListingIds] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  function toggleListingSelection(id) {
    setSelectedListingIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function clearListingSelection() {
    setSelectedListingIds(new Set());
  }

  useEffect(() => { if (dataError && failurePresentation === "error") showMsg(t("auth:error.connectionFailed"), "error"); }, [dataError, failurePresentation, t]);
  useEffect(() => {
    let active = true;
    fetchPlayerFeatureFlags().then(async flags => {
      if (!active || flags.auto_accept_enabled !== true) return;
      const response = await apiFetch(`/api/market/auto-accept-config`, { headers: await getHeaders() });
      if (active && response.ok && validTiming(response.data)) { setAuctionTiming(response.data); setAutoAccept(true); }
    }).catch(() => {});
    return () => { active = false; };
  }, [apiFetch, getHeaders]);
  useEffect(() => {
    if (!auctionListing) return;
    const timer = setInterval(() => setAuctionNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, [auctionListing]);
  function openAutoAuction(listing, draft) {
    const current = readAutoListing(listing);
    if (!current) return;
    setAuctionNow(new Date());
    setAuctionDraft(draft); // #8016: beloeb + laengde fra koebers kort
    setAuctionListing(current);
  }
  async function refreshAutoListing() {
    const listingRows = await refreshListings();
    if (!listingRows) return null;
    const current = listingRows.find(row => row.id === auctionListing?.id);
    await loadAll();
    return readAutoListing(current);
  }
  async function startAutoAuction(request) {
    const current = auctionListing;
    if (!current) return { ok: false, data: null };
    const response = await apiFetch(`/api/transfers/${current.id}/auto-accept`, {
      method: "POST", headers: await getHeaders(), body: JSON.stringify(request),
    });
    if (response.ok) { invalidateTransferListings2176(); loadAll(); }
    return response;
  }


  // #1569: én-skuds default-til-'market' når alle handels-faner er tomme.
  // Gates på: data loadet, intet eksplicit ?tab= i URL'en, og alle handels-
  // arrays tomme. Ref'en sikrer at vi kun gør det én gang.
  useEffect(() => {
    if (loading || !hasData || dataError || didDefaultTabRef.current || tabParam) return;
    const allTradeTabsEmpty =
      receivedOffers.length === 0 &&
      sentOffers.length === 0 &&
      archivedReceivedOffers.length === 0 &&
      archivedSentOffers.length === 0 &&
      receivedSwaps.length === 0 &&
      sentSwaps.length === 0 &&
      archivedReceivedSwaps.length === 0 &&
      archivedSentSwaps.length === 0;
    didDefaultTabRef.current = true;
    if (allTradeTabsEmpty) setTab("market");
  }, [loading, hasData, dataError, tabParam, receivedOffers, sentOffers, archivedReceivedOffers, archivedSentOffers, receivedSwaps, sentSwaps, archivedReceivedSwaps, archivedSentSwaps]); // eslint-disable-line react-hooks/exhaustive-deps -- setTab er en lokal funktion, ikke en useState-setter; effekten er én-skuds via didDefaultTabRef

  function showMsg(text, type = "success") {
    setMsg({ text, type });
    setTimeout(() => setMsg({ text: "" }), 4000);
  }

  async function handleOffer(riderId, amount, message, doneText) {
    try {
      const res = await apiFetch(`/api/transfers/offer`, {
        method: "POST",
        headers: await getHeaders(),
        body: JSON.stringify({ rider_id: riderId, offer_amount: amount, message }),
      });
      const data = res.data || {};
      if (res.ok) { showMsg(doneText || t("toast.offerSent")); loadAll(); setTab("sent"); return true; }
      showMsg(resolveApiError(data, t), "error");
      return false;
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
      return false;
    }
  }

  async function handleRemoveListing(listingId) {
    try {
      const res = await apiFetch(`/api/transfers/${listingId}`, {
        method: "DELETE",
        headers: await getHeaders(),
      });
      const data = res.data || {};
      // #5089: ryd den delte GET /api/transfers-kopi uanset udfald — rytter-
      // profilens salgs-knap maa aldrig vise en listing der er fjernet her.
      invalidateTransferListings2176();
      if (res.ok) {
        showMsg(t("toast.listingRemoved"));
        loadAll();
      } else {
        showMsg(resolveApiError(data, t, t("toast.listingRemoveFailed")), "error");
      }
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
    }
  }

  // #1185: inline pris-redigering — før skulle listingen fjernes + genoprettes.
  // Returnerer true ved succes så OwnListingActions kun lukker edit-formen da.
  async function handleUpdateListingPrice(listingId, askingPrice) {
    try {
      const res = await apiFetch(`/api/transfers/${listingId}`, {
        method: "PATCH",
        headers: await getHeaders(),
        body: JSON.stringify({ asking_price: askingPrice }),
      });
      const data = res.data || {};
      invalidateTransferListings2176(); // #5089, se handleRemoveListing
      if (res.ok) {
        showMsg(t("toast.priceUpdated"));
        loadAll();
        return true;
      }
      showMsg(resolveApiError(data, t, t("toast.priceUpdateFailed")), "error");
      return false;
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
      return false;
    }
  }

  async function handleOfferAction(offerId, action, extra = {}) {
    try {
      const res = await apiFetch(`/api/transfers/offers/${offerId}`, {
        method: "PATCH",
        headers: await getHeaders(),
        body: JSON.stringify({ action, ...extra }),
      });
      const data = res.data || {};
      if (res.ok) {
        if (action === "confirm" && data.action === "accepted") {
          setCelebration({
            title: t("celebration.transferDone.title"),
            subtitle: t("celebration.transferDone.subtitle"),
            amount: data.price || 0,
            icon: <ExchangeIcon size={56} className="text-cz-accent-t" aria-hidden="true" />,
          });
          apiFetch(`/api/achievements/check`, {
            method: "POST",
            headers: await getHeaders(),
            body: JSON.stringify({ context: "transfer_done", data: {} }),
          }).catch(() => {});
        } else {
          const msgs = {
            accept:          t("toast.offerAcceptedBuyer"),
            accept_counter:  t("toast.offerAcceptedSeller"),
            confirm:         t("toast.confirmedAwaiting"),
            cancel:          t("toast.dealCancelled"),
            reject:          t("toast.transferRejected"),
            counter:         t("toast.counterSent"),
            new_offer:       t("toast.newOfferSent"),
            withdraw:        t("toast.offerWithdrawn"),
            withdraw_counter: t("toast.counterWithdrawn"),
            archive:         t("toast.offerArchived"),
          };
          showMsg(msgs[action] || t("toast.updated"));
        }
        loadAll();
      } else {
        showMsg(resolveApiError(data, t), "error");
      }
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
    }
  }

  async function handleSwapAction(swapId, action, extra = {}) {
    try {
      const res = await apiFetch(`/api/transfers/swaps/${swapId}`, {
        method: "PATCH",
        headers: await getHeaders(),
        body: JSON.stringify({ action, ...extra }),
      });
      const data = res.data || {};
      if (res.ok) {
        if (action === "confirm" && data.action === "accepted") {
          setCelebration({
            title: t("celebration.swapDone.title"),
            subtitle: t("celebration.swapDone.subtitle"),
            amount: 0,
            icon: <ExchangeIcon size={56} className="text-cz-accent-t" aria-hidden="true" />,
          });
        } else {
          const msgs = {
            accept:         t("toast.swapAccepted"),
            accept_counter: t("toast.swapAccepted"),
            confirm:        t("toast.swapConfirmedAwaiting"),
            cancel:         t("toast.swapCancelled"),
            reject:         t("toast.swapRejected"),
            counter:        t("toast.counterSent"),
            withdraw:       t("toast.proposalWithdrawn"),
            archive:        t("toast.swapArchived"),
          };
          showMsg(msgs[action] || t("toast.updated"));
        }
        loadAll();
      } else {
        showMsg(resolveApiError(data, t), "error");
      }
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
    }
  }

  // #2358: swap-fanen er væk — pending swap-tilbud tælles nu med i received/sent-
  // fanens badge (samme fane de nu vises i), i stedet for eget "swaps"-badge.
  const pendingReceived = receivedOffers.filter(o =>
    o.status === "pending" || (o.status === "awaiting_confirmation" && !o.seller_confirmed)
  ).length + receivedSwaps.filter(s =>
    s.status === "pending" || (s.status === "awaiting_confirmation" && !s.receiving_confirmed)
  ).length;
  const pendingSent = sentOffers.filter(o =>
    o.status === "countered" || (o.status === "awaiting_confirmation" && !o.buyer_confirmed)
  ).length + sentSwaps.filter(s =>
    s.status === "countered" || (s.status === "awaiting_confirmation" && !s.proposing_confirmed)
  ).length;

  // #3492: arkiv-tælleren dækker BÅDE tilbud og bytteforslag — de deler fane.
  const archivedCount =
    archivedReceivedOffers.length + archivedSentOffers.length +
    archivedReceivedSwaps.length + archivedSentSwaps.length;

  // #58: pr-fane label + badge, delt af mode-båndet og sub-fane-båndet. Nøglerne
  // matcher VALID_TABS; rækkefølgen styres af TAB_MODES.
  const tabMeta = {
    received: { label: t("tabs.received"), badge: pendingReceived },
    sent:     { label: t("tabs.sent"),     badge: pendingSent },
    archive:  { label: t("tabs.archive",  { count: archivedCount }) },
    market:   { label: t("tabs.market",   { count: listings.length }) },
    // #5257: ingen tæller — antallet af handler i hele spillet er ikke et tal
    // manageren skal handle på, og det ville kræve en ekstra count-query.
    trades:   { label: t("tabs.trades") },
  };
  // #58: aktivt mode udledes af den aktive fane (som stadig lever i ?tab=). Klik på
  // et mode åbner modets FØRSTE fane; er man allerede i modet bevares underfanen.
  const activeMode = TAB_TO_MODE[tab] || TAB_MODES[0].key;
  function selectMode(modeKey) {
    const mode = TAB_MODES.find((m) => m.key === modeKey);
    if (!mode) return;
    if (mode.tabs.includes(tab)) return; // allerede i modet — bevar underfane
    setTab(mode.tabs[0]);
  }
  // Sum af pending-badges pr. mode → tydelig "handling påkrævet"-markør på mode-niveau.
  const modeBadge = Object.fromEntries(
    TAB_MODES.map((m) => [m.key, m.tabs.reduce((sum, k) => sum + (tabMeta[k]?.badge || 0), 0)]),
  );
  // Underfaner vises kun for modes med >1 fane (i praksis "Forhandlinger").
  const activeModeTabs = (TAB_MODES.find((m) => m.key === activeMode)?.tabs) || [];
  const showSubTabs = activeModeTabs.length > 1;

  const riderFilters = useClientRiderFilters(listings.map(l => l.rider).filter(Boolean), seasonYear);
  const filteredIds = new Set(riderFilters.filtered.map(r => r.id));
  // #2522: min/max_asking_price filtrerer på listing.asking_price — IKKE et
  // rytter-felt, så useClientRiderFilters (som kun kender rytter-objektet) kan
  // ikke anvende det. Samme mønster som AuctionsPage.passesAuctionPriceFilter:
  // filtreres her på selve listingen, uden om rytter-filter-hooket.
  function passesAskingPriceFilter(listing) {
    const price = listing.asking_price ?? 0;
    // #3495: parseInt("150.000") → 150 ramte filter-feltet ligesom
    // listepris-felterne — samme normaliserede parser her.
    const minP = parseAmountInput(riderFilters.filters.min_asking_price);
    const maxP = parseAmountInput(riderFilters.filters.max_asking_price);
    if (minP.valid && price < minP.value) return false;
    if (maxP.valid && price > maxP.value) return false;
    return true;
  }
  // #3191: samme mønster som passesAskingPriceFilter ovenfor — %-afvigelsen er
  // et forhold mellem listing.asking_price og rytterens vurdering, ikke et rent
  // rytter-felt, så useClientRiderFilters kan ikke anvende det. Signeret pct
  // (computeValueDeviationPct): negativ = under vurdering, positiv = over.
  // Kan ikke beregnes (fx rytter ikke loadet) → ekskludér FØRST når filteret
  // rent faktisk er sat, i stedet for at inkludere noget vi ikke kan verificere.
  function passesValueDeviationFilter(listing) {
    const minP = parseFloat(riderFilters.filters.min_value_deviation_pct);
    const maxP = parseFloat(riderFilters.filters.max_value_deviation_pct);
    if (isNaN(minP) && isNaN(maxP)) return true;
    const pct = computeValueDeviationPct(listing.asking_price, listing.rider);
    if (pct == null) return false;
    if (!isNaN(minP) && pct < minP) return false;
    if (!isNaN(maxP) && pct > maxP) return false;
    return true;
  }
  // #9162: auto-pris-filtrene (kun med auto-accept taendt). Et sat min/max
  // udelukker opslag uden auto-pris, ligesom "Har auto-pris".
  function passesAutoPriceFilter(listing) {
    if (!autoAccept) return true;
    const f = riderFilters.filters;
    const minP = parseAmountInput(f.min_auto_price);
    const maxP = parseAmountInput(f.max_auto_price);
    if (!f.auto_price_only && !minP.valid && !maxP.valid) return true;
    const price = listingAutoPrice(listing);
    if (price == null) return false;
    if (minP.valid && minP.value != null && price < minP.value) return false;
    if (maxP.valid && maxP.value != null && price > maxP.value) return false;
    return true;
  }
  // #9011: telefonens listevalg (Alle opslag / Mine opslag / Andre managere).
  function passesListChoice(listing) {
    if (marketList === "mine") return listing.seller?.id === myTeamId;
    if (marketList === "others") return listing.seller?.id !== myTeamId;
    return true;
  }
  // Rytter-filtrene styrer hvilke listings der vises; rækkefølgen styres af den
  // kanoniske markedstabel-sort-state (#2329, se MARKET_SORT_ACCESSORS ovenfor).
  // #9329: Bedste rolle nu sorteres efter det viste ord, som på Auktioner.
  const bestRoleWord = (rider) => {
    const { role } = riderBestRole(rider ?? {});
    return role ? tTypes(`types.${role}`) : null;
  };
  const roleRanks = bestRoleRanks(listings.map((l) => bestRoleWord(l.rider)), i18n.language);
  const filteredListings = sortRows(
    listings.filter(l => (!l.rider || filteredIds.has(l.rider.id)) && passesAskingPriceFilter(l) && passesValueDeviationFilter(l) && passesAutoPriceFilter(l) && passesListChoice(l)),
    marketSort === "bestRole" ? (l) => roleRanks.get(bestRoleWord(l.rider) ?? "") ?? null : MARKET_SORT_ACCESSORS[marketSort] ?? null,
    marketSortDir,
  );

  // #2451: bulk-kandidater = egne listinger blandt de FILTREREDE/synlige rækker
  // (samme filter/synlighed som tabellen), så "Markér alle viste" aldrig vælger
  // noget der ikke ses i den aktuelle filtrering.
  const myVisibleListings = filteredListings.filter(l => l.seller?.id === myTeamId);
  const selectedListings = filteredListings.filter(l => selectedListingIds.has(l.id));

  // #9011 (wireframe 02b): kolonnerne. Computer: Rytter (fast), Sælger, Alder,
  // Til salg, Rating, Potentiale, Værdi, Løn, Udbudspris, 15 evner, handling
  // (fast i højre kant). Telefon: flag + navn, Alder, Rating/Potentiale i én
  // kolonne, Pris og ··· (bundark).
  const sheetListing = sheetListingId ? listings.find((l) => l.id === sheetListingId) ?? null : null;
  const marketRiderName = (l) => (l.rider ? `${l.rider.firstname} ${l.rider.lastname}` : t("transferCard.ridersForSale"));
  const marketColumns = [
    // Låst ejer-regel (17/11, gentaget 4/12): navnecellen viser KUN navnet.
    // #2451-markeringen har sin egen smalle kolonne, og kun når egne opslag
    // er i listen; "Dit opslag" er rækkens tone (rowProps) + tekst for
    // skærmlæsere her.
    ...(myVisibleListings.length > 0 ? [{
      key: "select",
      header: <span className="sr-only">{t("marketRow.ownListing")}</span>,
      mobileLabel: t("marketRow.ownListing"),
      compact: true,
      // Ejer 4/12: telefonen har ikke plads til en ekstra kolonne (··· blev
      // klippet ved 390 px). Der vælges opslag i arket og via "Markér alle".
      desktopOnly: true,
      render: (l) => (l.seller?.id === myTeamId
        ? <span className="inline-flex items-center">{listingSelectBox(l)}<span className="sr-only">{t("marketRow.ownListing")}</span></span>
        : null),
    }] : []),
    {
      key: "nation",
      header: <span className="sr-only">{t("marketRow.nation")}</span>,
      mobileLabel: t("marketRow.nation"),
      compact: true,
      mobileLead: true,
      render: (l) => <NationCell code={l.rider?.nationality_code} flagOnly />,
    },
    {
      key: "name",
      header: t("marketRow.rider"),
      sticky: true,
      sortKey: "rider",
      render: (l) => marketNameCell(l),
    },
    {
      key: "seller",
      header: t("marketRow.seller"),
      sortKey: "seller",
      // Ejer 4/12 (afv-01): én linje, så rækken holder højden.
      render: (l) => <span className="whitespace-nowrap"><TeamCell team={l.seller} freeLabel="—" stopPropagation /></span>,
    },
    {
      key: "age",
      header: t("marketRow.age"),
      sortKey: "age",
      numeric: true,
      compact: true,
      mobilePinned: true,
      mobileOrder: -1,
      render: (l) => <span className="text-xs text-cz-2">{getRiderAge(l.rider?.birthdate, seasonYear) ?? "—"}</span>,
    },
    {
      key: "listed",
      header: t("marketRow.listed"),
      sortKey: "listed",
      render: (l) => (
        <span className="whitespace-nowrap text-xs text-cz-3">
          {l.created_at ? formatDate(l.created_at, null, { day: "numeric", month: "short" }) : "—"}
        </span>
      ),
    },
    {
      key: "rating",
      header: t("marketRow.rating"),
      sortKey: "rating",
      numeric: true,
      compact: true,
      desktopOnly: true,
      render: (l) => <RatingPlate rider={l.rider} />,
    },
    // Ejer 24/12: rollen med hele ordet, kun i den færdige tabel på computer.
    ...(standardDesktop ? [{
      key: "bestRole",
      header: tTypes("bestRole.label"),
      sortKey: "bestRole",
      render: (l) => {
        const word = bestRoleWord(l.rider);
        return word
          ? <span className="inline-block text-xs leading-tight text-cz-2" title={tTypes("bestRole.title", { role: word })}><TwoLines text={word} /></span>
          : <span className="text-cz-3">—</span>;
      },
    }] : []),
    {
      key: "potential",
      header: tRider("header.potential"),
      desktopOnly: true,
      // Som på Auktioner: lup ved tallet, så alle evner kan ses ved 1440 px.
      render: (l) => <PotentialCell rider={l.rider} scouting={scouting} compact={standardDesktop && "row"} />,
    },
    {
      key: "ratingPotential",
      header: `${t("marketRow.rating")} / ${tRider("header.potential")}`,
      // tracking-normal: "POTENTIALE" er den bredeste overskrift og afgør, om
      // tabellen passer ved 375 px (målt).
      mobileHeader: <span className="block text-right tracking-normal">{t("marketRow.rating")}<br />{tRider("header.potential")}</span>,
      mobileLabel: `${t("marketRow.rating")} / ${tRider("header.potential")}`,
      sortKey: "rating",
      numeric: true,
      // Ét kort tal-par: halv gutter, så tabellen passer ved 375 px.
      compact: true,
      mobileOnly: true,
      render: (l) => <RatingPotentialStack rider={l.rider} scouting={scouting} />,
    },
    {
      key: "value",
      header: t("marketRow.value"),
      sortKey: "value",
      numeric: true,
      render: (l) => <span className="text-cz-2">{formatNumber(getRiderMarketValue(l.rider))}</span>,
    },
    {
      key: "salary",
      header: t("marketRow.salary"),
      sortKey: "salary",
      numeric: true,
      render: (l) => <span className="text-cz-2">{formatNumber(getRiderSalary(l.rider))}</span>,
    },
    {
      key: "price",
      header: t("marketRow.price"),
      mobileHeader: t("marketRow.priceShort"),
      sortKey: "price",
      numeric: true,
      render: (l) => (
        <span className="inline-flex flex-col items-end">
          {/* Ejer 4/12 (afv-01): én linje pr. række. "x% over/under" (#3191)
              står i tooltip og i arket ved Værdi. */}
          <span className="font-semibold text-cz-1" title={priceDeltaTitle(l)}>{formatNumber(l.asking_price)}</span>
          {/* Ejer 4/12 (afv-16, variant A): telefonen viser Værdi under prisen,
              så den kan sammenlignes uden en ekstra kolonne. */}
          {isMobile && (
            <span className="whitespace-nowrap text-3xs tabular-nums text-cz-2" data-testid={`market-value-${l.id}`}>
              {t("marketRow.value")} {formatNumber(getRiderMarketValue(l.rider))}
            </span>
          )}
          {/* Telefon: "Dit opslag" som synlig tekst under prisen (rækketonen ses
              ikke i de faste celler). Navnecellen er kun navnet. */}
          {isMobile && l.seller?.id === myTeamId && <span className="whitespace-nowrap text-3xs text-cz-accent-t">{t("marketRow.ownListing")}</span>}
          {/* Ejer 4/12: auto-accept skal kunne ses, når man vil købe. På
              computer har den egen kolonne (#9162); telefonen beholder den
              under prisen, så den ses uden at vælge kolonnen. */}
          {autoAccept && isMobile && l.seller?.id !== myTeamId && listingAutoPrice(l) != null && (
            // To linjer (etiket over beløb): på én linje gjorde den Pris-
            // kolonnen så bred, at ··· blev klippet af kortets kant ved 390 px.
            <span className="text-right text-3xs font-medium leading-tight text-cz-accent-t" data-testid={`market-auto-price-${l.id}`}>
              <span className="block whitespace-nowrap">{t("autoAccept.autoPrice")}</span>
              <span className="block whitespace-nowrap">{formatNumber(listingAutoPrice(l))}</span>
            </span>
          )}
        </span>
      ),
    },
    // #9162 (ejer 4/12): auto-prisen som egen kolonne, sorterbar og filtrerbar.
    ...(autoAccept ? [{
      key: "autoPrice",
      header: t("autoAccept.autoPrice"),
      sortKey: "autoPrice",
      numeric: true,
      render: (l) => {
        const price = listingAutoPrice(l);
        return price == null
          ? <span className="text-cz-3">—</span>
          // #9329: tabelstandarden har ét guld-element pr. visning; tal står i tekstfarven.
          : <span className={standardDesktop ? "font-medium text-cz-1" : "font-medium text-cz-accent-t"} data-testid={`market-auto-price-col-${l.id}`}>{formatNumber(price)}</span>;
      },
    }] : []),
    ...marketAbilityCols,
    {
      key: "action",
      header: <span className="sr-only">{t("marketRow.action")}</span>,
      mobileLabel: t("marketRow.action"),
      compact: true,
      stickyEnd: true,
      mobilePinned: true,
      mobileOrder: 99,
      render: (l) => {
        const isOwn = l.seller?.id === myTeamId;
        const riderName = marketRiderName(l);
        if (isMobile) {
          return (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={t("marketRow.moreAria", { riderName })}
              data-testid={`market-more-${l.id}`}
              onClick={() => setSheetListingId(l.id)}
              className="relative -me-1.5 inline-flex h-11 w-8 items-center justify-center rounded-cz text-cz-2 transition-colors after:absolute after:inset-y-0 after:-inset-x-1.5 after:content-[''] hover:text-cz-1"
            >
              <MoreIcon size={18} aria-hidden="true" />
            </button>
          );
        }
        return (
          // #9329: 26 px kontrol, hvor tabelstandarden bruger den lille tekst (ellers 30 px).
          <span className={standardDesktop ? "contents in-data-[table-text=small]:[&_button]:py-1" : "contents"}>
            <Button
              variant="secondary"
              size="sm"
              aria-haspopup="dialog"
              data-testid={`market-action-${l.id}`}
              aria-label={isOwn ? t("marketRow.manageAria", { riderName }) : t("marketRow.offerAria", { riderName })}
              onClick={() => setSheetListingId(l.id)}
            >
              {isOwn ? t("marketRow.manage") : t("marketRow.offer")}
            </Button>
          </span>
        );
      },
    },
  ];

  // Listen kan være sorteret efter en kolonne, der er slået fra: så siger titellinjen det.
  const sortColumn = marketColumns.find((c) => c.sortKey === marketSort);
  const sortWord = sortColumn?.mobileLabel ?? sortColumn?.header;
  const hiddenSort = !standardDesktop || !marketShown || !sortColumn || marketShown.includes(sortColumn.key) ? null
    : marketSort === "listed" ? t(marketSortDir === "desc" ? "marketSort.hiddenNewest" : "marketSort.hiddenOldest", { column: sortWord })
      : t("marketSort.hidden", { column: sortWord });
  // Uden kolonnen Til salg er der ingen overskrift at trykke på for at få de nyeste øverst igen.
  const canSortNewest = standardDesktop && marketShown && !marketShown.includes("listed") && !(marketSort === "listed" && marketSortDir === "desc");

  // Titellinjen må ikke få en linje mere; ellers står teksten i tællelinjen, der altid kan ses. Målt på fem sprog:
  // fra 1600 px er der plads, fra 1400 px kun på dansk og engelsk uden knappen. Er et land eller
  // en rolle valgt, kan ordet være langt, og så er titellinjen præcis som uden teksten.
  const { nationality_code: country, rider_type: naturalRole, best_role: bestRole } = riderFilters.filters;
  const noteInBar = !country && !naturalRole && !bestRole && (widestBar || (roomyBar && !canSortNewest && /^(da|en)/.test(i18n.language)));
  const sortNote = (hiddenSort || canSortNewest) ? (
    <span className="inline-flex items-center gap-3">
      {hiddenSort && <span ref={sortNoteRef} tabIndex={-1} className="whitespace-nowrap text-xs text-cz-2" data-testid="market-hidden-sort">{hiddenSort}</span>}
      {canSortNewest && (
        <button type="button" data-testid="market-sort-newest" onClick={sortNewestFirst} className="min-h-7 whitespace-nowrap text-xs text-cz-2 underline-offset-2 hover:text-cz-1 hover:underline">
          {t("marketSort.newest")}
        </button>
      )}
    </span>
  ) : null;

  function marketNameCell(l) {
    const rider = l.rider;
    return (
      <RiderNameCell
        id={rider?.id}
        firstname={rider?.firstname}
        lastname={rider?.lastname}
        stopPropagation
        wrap={isMobile}
        className="text-cz-1 transition-colors hover:text-cz-accent-t"
      />
    );
  }

  function priceDeltaTitle(l) {
    const delta = computeBidValueDelta(l.asking_price, l.rider);
    return delta ? t(`valueDelta.${delta.direction}`, { pct: delta.pct }) : undefined;
  }

  function listingSelectBox(l) {
    return (
      <input
        type="checkbox"
        data-testid={`bulk-select-${l.id}`}
        aria-label={t("marketRow.selectAria", { riderName: marketRiderName(l) })}
        checked={selectedListingIds.has(l.id)}
        onChange={() => toggleListingSelection(l.id)}
        className="h-[18px] w-[18px] min-w-[18px] flex-none cursor-pointer accent-cz-accent"
      />
    );
  }

  function selectAllVisibleMine() {
    setSelectedListingIds(new Set(myVisibleListings.map(l => l.id)));
  }

  // #2451: ét PATCH-kald for hele batchen (bulk-price-endpointet), i stedet for
  // ét kald pr. rytter — undgår at ramme marketWriteLimiter (30/min) ved store
  // markeringer og giver ét samlet svar (updated/failed) til toasten.
  async function handleBulkApply(adjustment) {
    const preview = previewBulkPriceAdjust(selectedListings, adjustment).filter(p => p.changed);
    if (preview.length === 0) {
      showMsg(t("bulkPrice.toastNoChange"), "error");
      return;
    }
    setBulkBusy(true);
    try {
      const res = await apiFetch(`/api/transfers/bulk-price`, {
        method: "PATCH",
        headers: await getHeaders(),
        body: JSON.stringify({ updates: preview.map(p => ({ id: p.id, asking_price: p.to })) }),
      });
      const data = res.data || {};
      // #5089: bulk-endpointet svarer 200 selv med delvise fejl (`failed[]`),
      // saa noeglen ryddes uanset udfald — se handleRemoveListing.
      invalidateTransferListings2176();
      if (res.ok) {
        const updatedCount = data.updated?.length || 0;
        const failedCount = data.failed?.length || 0;
        if (failedCount > 0 && updatedCount > 0) {
          showMsg(t("bulkPrice.toastPartial", { updated: updatedCount, failed: failedCount }), "error");
        } else if (failedCount > 0 && updatedCount === 0) {
          showMsg(t("bulkPrice.toastFailed"), "error");
        } else {
          showMsg(t("bulkPrice.toastSuccess", { count: updatedCount }));
        }
        clearListingSelection();
        loadAll();
      } else {
        showMsg(resolveApiError(data, t, t("bulkPrice.toastFailed")), "error");
      }
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
    } finally {
      setBulkBusy(false);
    }
  }

  // #1675: market-fanen viser en bred evne-tabel (15 kolonner) og bruger fuld
  // content-bredde (Layout's WIDE_CONTENT_ROUTES giver /transfers T2's 1600px-
  // cap). De kort-baserede faner (modtaget/sendt/arkiv) begrænser kun deres eget
  // kortindhold til en læsbar kolonne (se max-w-3xl-wrapperne nedenfor) — header/
  // tabs/toast forbliver i den konstante T2-container (#2849 bølge 2).
  return (
    // #2849 bølge 2: T2 wide-data-container (docs/design/PAGE_TEMPLATES.md) —
    // KONSTANT uanset fane (afløser den fane-betingede max-w-full/max-w-4xl-
    // ternary, som fik header/tabs/toast til at skifte bredde ved fane-skift).
    // Kort-fanerne (received/sent/archive) begrænser selv deres indhold til en
    // læsbar kolonne (samme princip som RacesPage's kalender-fane), markeds-
    // fanens tabel bruger den fulde 1600px-cap.
    <div className="max-w-[1600px] mx-auto">
      <ConfettiModal
        show={!!celebration}
        onClose={() => setCelebration(null)}
        title={celebration?.title || ""}
        subtitle={celebration?.subtitle}
        amount={celebration?.amount}
        icon={celebration?.icon}
      />

      {/* #4628 (slice 6 af #4622): balancen stod som et loesrevet stat-kort mellem
          sidehovedet og fanerne — 1 tal i ~90 px chrome foer data (audit 2026-09).
          Den bor nu i sidehovedets meta-linje (samme ét-tals-recipe som Ryttere's
          "463 riders"), saa foerste listing rykker over folden. */}
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitleWithBalance", { balance: formatNumber(myBalance) })}
      />

      {msg.text && (
        // #9329: siden ruller, ikke tabellen, så svaret følger med ned til den række, spilleren står ved.
        <div role={standardDesktop ? "status" : undefined} className={`${standardDesktop && tab === "market" ? "sticky top-2 z-sticky " : ""}mb-4 px-4 py-3 rounded-cz text-sm border
          ${msg.type === "error"
            ? "bg-cz-danger-bg text-cz-danger border-cz-danger/30"
            : "bg-cz-success-bg text-cz-success border-cz-success/30"}`}>
          {msg.text}
        </div>
      )}

      {/* #58: primær navigation = 3 handlingsorienterede modes (Skal handles /
          Forhandlinger / Marked). Modet er den øverste beslutning ("hvad skal jeg
          handle på nu?"); de gamle faner lever videre som underfaner i modet.
          #2849 bølge 2: delt Tabs-mønster (RacesPage) i stedet for håndrullede
          rounded-pill-knapper — badge-tallet bæres videre som Tab-children. */}
      <Tabs value={activeMode} onChange={selectMode} className="mb-3">
        <TabList label={t("page.title")}>
          {TAB_MODES.map(m => (
            <Tab key={m.key} value={m.key}>
              {t(`modes.${m.key}`)}
              {modeBadge[m.key] > 0 && (
                <span className="ms-2 bg-cz-accent text-cz-on-accent text-3xs font-black px-1.5 py-0.5 rounded-full">
                  {modeBadge[m.key]}
                </span>
              )}
            </Tab>
          ))}
        </TabList>
      </Tabs>

      {/* #58: sekundært underfane-bånd — kun for modes med flere faner (Forhandlinger).
          "Skal handles" og "Marked" har hver kun én fane, så de skjuler dette bånd. */}
      {showSubTabs && (
        <Tabs value={tab} onChange={setTab} className="mb-5">
          <TabList label={t(`modes.${activeMode}`)}>
            {activeModeTabs.map(key => {
              const meta = tabMeta[key];
              return (
                <Tab key={key} value={key}>
                  {meta.label}
                  {meta.badge > 0 && (
                    <span className="ms-2 bg-cz-accent text-cz-on-accent text-3xs font-black px-1.5 py-0.5 rounded-full">
                      {meta.badge}
                    </span>
                  )}
                </Tab>
              );
            })}
          </TabList>
        </Tabs>
      )}

      {loading ? (
        <PageLoader />
      ) : failurePresentation === "waiting" && !hasData ? (
        <Section data-testid="market-read-waiting">
          <SkeletonLines lines={5} />
          <Button size="sm" variant="secondary" className="mt-4" onClick={loadAll}>{t("tradeList.retry")}</Button>
        </Section>
      ) : dataError && !hasData ? (
        <ErrorState title={t("auth:error.connectionFailed")} action={<Button size="sm" variant="secondary" onClick={loadAll}>{t("tradeList.retry")}</Button>} />
      ) : (
        <div>
          {/* #5257 — Alle handler: hele spillets handelsaktivitet, nyeste øverst.
              Egen fil (TradeListPage.tsx) med eget dataflow; den får kun sit eget
              hold-id (til "kun mit hold"-filtret) og en vej tilbage til markedet
              fra sin tomme tilstand. */}
          {tab === "trades" && (
            <TradeListPage myTeamId={myTeamId} onBrowseMarket={() => selectMode("market")} />
          )}
          {tab === "received" && (
            // #2849 bølge 2: kort-baserede faner beholder en læsbar kolonne (T1-
            // bredde) INDE i den konstante T2-container — bredden er nu FAST
            // (ikke betinget af hvilken fane der er aktiv), så header/tabs/toast
            // ikke længere skifter bredde ved fane-skift.
            <div className="flex flex-col gap-3 max-w-3xl">
              {receivedOffers.length === 0 && receivedSwaps.length === 0 ? (
                <Section>
                  {/* #4628 (TASTE fork 4): titlen er en handling, ikke en beskrivelse
                      af hvad der mangler, og der er én knap der foerer derhen. */}
                  <EmptyState
                    {...emptyLine}
                    icon={<ExchangeIcon size={26} aria-hidden="true" />}
                    title={t("empty.received")}
                    description={t("empty.receivedHint")}
                    action={
                      <Button variant="secondary" size="sm" onClick={() => selectMode("market")}>
                        {t("empty.ctaBrowseMarket")}
                      </Button>
                    }
                  />
                </Section>
              ) : (
                receivedOffers.map(o => (
                  <ReceivedOfferCard key={o.id} offer={o} onAction={handleOfferAction} autoListing={autoAccept ? findCounterAutoListing(listings, o, myTeamId) : null} />
                ))
              )}
              {/* #2358: swap-fanen er fjernet — modtagne bytteforslag vises her, så de
                  fortsat kan ses/besvares (nye forslag foreslås fra rytterprofilen). */}
              {receivedSwaps.length > 0 && (
                <div>
                  <p className="text-cz-3 text-xs uppercase tracking-wider mb-2 mt-2">{t("sections.receivedProposals")}</p>
                  <div className="flex flex-col gap-3">
                    {receivedSwaps.map(s => (
                      <SwapCard key={s.id} swap={s} myTeamId={myTeamId} onAction={handleSwapAction} />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "sent" && (
            <div className="flex flex-col gap-3 max-w-3xl">
              {sentOffers.length === 0 && sentSwaps.length === 0 ? (
                <Section>
                  <EmptyState
                    {...emptyLine}
                    icon={<ExchangeIcon size={26} aria-hidden="true" />}
                    title={t("empty.sent")}
                    description={t("empty.sentHint")}
                    action={
                      <Button variant="secondary" size="sm" onClick={() => selectMode("market")}>
                        {t("empty.ctaBrowseMarket")}
                      </Button>
                    }
                  />
                  {emptyLine.variant === "line" && otherListings(listings, myTeamId).length > 0 ? (
                    <ListedRiders listings={otherListings(listings, myTeamId)} seasonYear={seasonYear} />
                  ) : null}
                </Section>
              ) : (
                sentOffers.map(o => (
                  <SentOfferCard key={o.id} offer={o} onAction={handleOfferAction} />
                ))
              )}
              {/* #2358: sendte bytteforslag (proposeret fra rytterprofilen) vises her. */}
              {sentSwaps.length > 0 && (
                <div>
                  <p className="text-cz-3 text-xs uppercase tracking-wider mb-2 mt-2">{t("sections.sentProposals")}</p>
                  <div className="flex flex-col gap-3">
                    {sentSwaps.map(s => (
                      <SwapCard key={s.id} swap={s} myTeamId={myTeamId} onAction={handleSwapAction} />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "archive" && (
            <div className="flex flex-col gap-4 max-w-3xl">
              {archivedCount === 0 ? (
                <Section>
                  <EmptyState
                    {...emptyLine}
                    icon={<InboxIcon size={26} aria-hidden="true" />}
                    title={t("empty.archive")}
                    description={t("empty.archiveHint")}
                    action={
                      <Button variant="secondary" size="sm" onClick={() => setTab("sent")}>
                        {t("empty.ctaSeeSent")}
                      </Button>
                    }
                  />
                </Section>
              ) : (
                <>
                  {archivedReceivedOffers.length > 0 && (
                    <div>
                      <p className="text-cz-3 text-xs uppercase tracking-wider mb-2">{t("sections.archivedReceived")}</p>
                      <div className="flex flex-col gap-3">
                        {archivedReceivedOffers.map(o => (
                          <ReceivedOfferCard key={o.id} offer={o} onAction={handleOfferAction} showArchive={false} />
                        ))}
                      </div>
                    </div>
                  )}
                  {archivedSentOffers.length > 0 && (
                    <div>
                      <p className="text-cz-3 text-xs uppercase tracking-wider mb-2">{t("sections.archivedSent")}</p>
                      <div className="flex flex-col gap-3">
                        {archivedSentOffers.map(o => (
                          <SentOfferCard key={o.id} offer={o} onAction={handleOfferAction} showArchive={false} />
                        ))}
                      </div>
                    </div>
                  )}
                  {/* #3492: arkiverede bytteforslag bor i samme fane som de
                      arkiverede tilbud — de vises også sammen i received/sent. */}
                  {archivedReceivedSwaps.length > 0 && (
                    <div>
                      <p className="text-cz-3 text-xs uppercase tracking-wider mb-2">{t("sections.archivedReceivedProposals")}</p>
                      <div className="flex flex-col gap-3">
                        {archivedReceivedSwaps.map(s => (
                          <SwapCard key={s.id} swap={s} myTeamId={myTeamId} onAction={handleSwapAction} showArchive={false} />
                        ))}
                      </div>
                    </div>
                  )}
                  {archivedSentSwaps.length > 0 && (
                    <div>
                      <p className="text-cz-3 text-xs uppercase tracking-wider mb-2">{t("sections.archivedSentProposals")}</p>
                      <div className="flex flex-col gap-3">
                        {archivedSentSwaps.map(s => (
                          <SwapCard key={s.id} swap={s} myTeamId={myTeamId} onAction={handleSwapAction} showArchive={false} />
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "market" && (
            <div>
              {/* #4628: introteksten er flyttet til Hjaelp (help.json). */}
              {/* #2451: bulk-prisredigering — editoren vises kun når noget er markeret. */}
              {selectedListingIds.size > 0 && (
                // I lave vinduer (telefon på tværs) er feltet højere end pladsen: dér ruller det med, så "Anvend" kan nås.
                <div className={standardDesktop ? "[@media(min-height:640px)]:sticky top-2 z-dropdown" : "contents"}>
                  <BulkPriceEditor
                    selectedListings={selectedListings}
                    onApply={handleBulkApply}
                    onClear={clearListingSelection}
                    busy={bulkBusy}
                  />
                </div>
              )}
              {/* #9011 (ejer 4/12, wireframe 02b): rytterdatabasens TASTE-tabel.
                  Titellinjen bærer listevalg, søg, filtre og kolonner; telefonen
                  har chip-rækken (Filtre N, aktive filtre, Gemte filtre sidst). */}
              <EngineDataTable
                // Telefonen beholder DataTable og lagernøglen for sit eget kolonnesæt.
                engine={isMobile ? { ...tableEngine, standard: false, on: false } : tableEngine}
                standardProps={{
                  tableId: "transfers",
                  // Overskrifter på flere ord brydes, før tabellen ruller til siden. Med auto-pris er
                  // rammen fyldt ved 1440 px: pilene må ikke skubbe de sidste evner ud.
                  shrink: true,
                  tightHeads: autoAccept,
                  fitText: true,
                  columns: standardDesktop ? standardMarketColumns(marketColumns) : marketColumns,
                  legacyColumns: legacyMarketHidden,
                  onVisibleColumns: ({ keys }) => setMarketShown(keys),
                  columnGroups: MARKET_COLUMN_GROUPS.map((key) => ({ key, label: t(`marketColumns.groups.${key}`) })),
                  // Bevar skriftstørrelsen på evnerne og giv alle 17 plads i T2-rammen.
                  className: [
                    // Tællelinjen med Markér alle skal kunne nås uden at rulle til sidste opslag.
                    "[&>div:has(>[data-market-count])]:sticky [&>div:has(>[data-market-count])]:bottom-0",
                    "[&>div:has(>[data-market-count])]:z-table-head [&_[data-table-frame]]:[--cz-mobile-nav-offset:2rem]",
                    // Under 768 px har skærmen en fast bundmenu på 56 px: linjen og skinnen står over den.
                    "max-md:[&>div:has(>[data-market-count])]:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-md:[&_[data-table-frame]]:[--cz-mobile-nav-offset:calc(5.5rem+env(safe-area-inset-bottom))]",
                    // Den lille tekst og de smalle felter kun, når kolonnerne ellers ikke kan være der (ejer 23/12).
                    "data-[table-text=small]:[&_th]:tracking-tight data-[table-text=small]:[&_td]:text-xs data-[table-text=small]:[&_:is(td,th)]:px-1",
                    // Evnernes navne må ikke røre hinanden, og matrixen skal stå fri af naboerne (ejer 23/12).
                    // Med auto-pris har alle overskrifter evnernes størrelse, så sorteringspilen kan stå ved ordet.
                    autoAccept ? "data-[table-text=small]:[&_th]:text-3xs" : "data-[table-text=small]:[&_th.text-center]:text-3xs",
                    // Med auto-pris er rammen fyldt ved 1440 px, så dér 3 px mellem evnerne, ellers 4.
                    autoAccept ? "data-[table-text=small]:[&_:is(td,th).text-center]:px-[1.5px]" : "data-[table-text=small]:[&_:is(td,th).text-center]:px-0.5",
                    "[&_:not(.text-center)+.text-center]:pl-1.5 [&_.text-center+:not(.text-center)]:pl-1.5",
                    "data-[table-text=small]:[&_:not(.text-center)+.text-center]:pl-1!",
                    "data-[table-text=small]:[&_[data-ability-value]]:min-w-5 data-[table-text=small]:[&_[data-ability-value]]:px-0.5",
                    "data-[table-text=small]:[&_td]:font-data data-[table-text=small]:[&_td_button]:px-1 data-[table-text=small]:[&_td_button]:gap-0.5 data-[table-text=small]:[&_[data-potential-value]]:mx-0",
                    !autoAccept && "data-[table-text=small]:[&_td[data-cell=name]]:text-sm",
                  ].filter(Boolean).join(" "),
                }}
                // Ejer 4/12 (afv-01): lave rækker, som før.
                dense
                mobileNameMinClass="min-w-20"
                label={t("modes.market")}
                columns={marketColumns}
                // Rækkerne tegnes først, når tabellen er valgt (EngineDataTable.tsx).
                rows={tableEngine.ready ? filteredListings : []}
                rowKey={(l) => l.id}
                rowProps={(l) => (selectedListingIds.has(l.id)
                  ? { className: "bg-cz-subtle" }
                  : l.seller?.id === myTeamId ? { className: "bg-cz-accent/5", "data-own-listing": "" } : null)}
                sort={marketSort}
                sortDir={marketSortDir}
                onSort={handleMarketSort}
                mobileDefaults={["ratingPotential", "price"]}
                mobileColumnCount={2}
                titleBar={(columnsControl) => (
                  <RiderFilters
                    layout="titleline"
                    titlePage="transfer_market"
                    titleTour="transfers-market-filters"
                    trailing={noteInBar && sortNote}
                    filters={riderFilters.filters}
                    onChange={riderFilters.onChange}
                    onReset={riderFilters.onReset}
                    showTeamFilter={false}
                    showAskingPriceFilter={true}
                    showValueDeviationFilter={true}
                    showAutoPriceFilter={autoAccept}
                    nationalities={riderFilters.nationalities}
                    bestRoleChoice
                    activeChips
                    leadChoices={[{
                      key: "list",
                      only: "phone",
                      ariaLabel: t("marketList.label"),
                      value: marketList,
                      onChange: (e) => setMarketList(e.target.value),
                      options: ["all", "mine", "others"].map((v) => ({ value: v, label: t(`marketList.${v}`) })),
                    }]}
                    // #6584: i Play-appen uden Pro findes knappen ikke, så den aldrig åbner et tomt ark.
                    saved={hideSavedFilters ? null : {
                      children: (
                        <SavedFilters
                          userId={userId}
                          teamId={myTeamId}
                          filters={riderFilters.filters}
                          defaults={DEFAULT_FILTERS}
                          onApply={(saved) => riderFilters.setFilters({ ...DEFAULT_FILTERS, ...saved })}
                        />
                      ),
                    }}
                    columnsControl={columnsControl ?? abilityColumnsControl({
                      visible: marketStats,
                      toggle: toggleMarketStat,
                      showAll: showAllMarketStats,
                      hideAll: hideAllMarketStats,
                      tCommon,
                      tRider,
                    })}
                    sheetExtra={
                      /* #4628: mobil-sortering (samme nøgler som overskrifterne). */
                      <MarketSortControl
                        sort={marketSort}
                        sortDir={marketSortDir}
                        onSort={handleMarketSort}
                        statCols={listingStats}
                        t={t}
                        autoPrice={autoAccept}
                      />
                    }
                  />
                )}
                empty={!tableEngine.ready ? (
                  <SkeletonLines lines={4} />
                ) : listings.length === 0 ? (
                  <EmptyState
                    {...emptyLine}
                    inTable
                    icon={<BikeIcon size={26} aria-hidden="true" />}
                    title={t("empty.marketNoListings")}
                    description={t("empty.marketNoListingsHint")}
                    action={
                      <Button variant="secondary" size="sm" onClick={() => navigate("/team")}>
                        {t("empty.ctaListRider")}
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    {...emptyLine}
                    inTable
                    icon={<ExchangeIcon size={26} aria-hidden="true" />}
                    title={t("empty.marketNoMatches")}
                    description={t("empty.marketNoMatchesHint")}
                    action={
                      <Button variant="secondary" size="sm" onClick={() => { riderFilters.onReset(); setMarketList("all"); }}>
                        {tCommon("controls.clearFilters")}
                      </Button>
                    }
                  />
                )}
                count={tableEngine.ready && filteredListings.length > 0 ? (
                  <span
                    data-market-count={standardDesktop ? "" : undefined}
                    className={`flex flex-wrap items-center justify-between gap-2${standardDesktop ? " min-h-8 border-t border-cz-border bg-cz-card px-2" : ""}`}
                  >
                    <span>{t("marketRow.countLine", { shown: filteredListings.length, total: listings.length })}</span>
                    {!noteInBar && sortNote}
                    {/* #2451: "Markér alle" er en stille kontrol, kun når der er egne opslag blandt de viste. */}
                    {selectedListingIds.size === 0 && myVisibleListings.length > 0 && (
                      <button type="button" data-testid="market-select-all" onClick={selectAllVisibleMine} className="min-h-11 text-cz-2 underline-offset-2 hover:text-cz-1 hover:underline sm:min-h-0">
                        {t("bulkPrice.selectAllVisible", { count: myVisibleListings.length })}
                      </button>
                    )}
                  </span>
                ) : null}
              />
              {sheetListing && (
                <MarketListingSheet
                  sellerLink={standardDesktop}
                  listing={sheetListing}
                  myTeamId={myTeamId}
                  seasonYear={seasonYear}
                  scouting={scouting}
                  onClose={() => setSheetListingId(null)}
                  onOffer={async (riderId, amt, msg, doneText) => {
                    // Kun ved et sendt tilbud: ved fejl bliver arket staaende
                    // med beloeb og besked, saa man kan proeve igen.
                    if (await handleOffer(riderId, amt, msg, doneText)) setSheetListingId(null);
                  }}
                  onRemove={handleRemoveListing}
                  onStartAuction={autoAccept ? (...args) => { setSheetListingId(null); return openAutoAuction(...args); } : undefined}
                  onUpdatePrice={handleUpdateListingPrice}
                  selected={selectedListingIds.has(sheetListing.id)}
                  // Kun telefonen: computeren har markeringskolonnen.
                  onToggleSelect={isMobile ? () => toggleListingSelection(sheetListing.id) : undefined}
                />
              )}
            </div>
          )}
        </div>
      )}
      {auctionListing && auctionDraft && auctionTiming && auctionNow && <AutoAcceptAuctionDialog listing={auctionListing} timingConfig={auctionTiming} now={auctionNow} getNow={() => new Date()}
        bid={auctionDraft.bid} duration={auctionDraft.duration} onDone={(text) => { showMsg(text); window.scrollTo({ top: 0 }); }}
        onCancel={() => setAuctionListing(null)} onSubmit={startAutoAuction} onRefresh={refreshAutoListing} />}
    </div>
  );
}
