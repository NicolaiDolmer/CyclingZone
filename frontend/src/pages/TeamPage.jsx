import { useState, useEffect, useRef, useCallback } from "react";
import { useAmountFieldMessage } from "../lib/useAmountFieldMessage.ts";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import { useClientRiderFilters } from "../lib/useRiderFilters";
import { ABILITY_STATS as STATS, ABILITY_SELECT, flattenAbilities } from "../lib/abilities";
import { CONDITION_SELECT, flattenCondition, isRiderInjured } from "../lib/training.js";
import { supabase } from "../lib/supabase";
import { readViewerTeam } from "../data/useDataScope.ts";
import { leaveIfSessionLost } from "../lib/lostSession.ts";
import TeamUnknown from "../components/TeamUnknown.tsx";
import { sharedRequestCache, SHARED_KEYS, SHARED_TTL_MS, invalidateTransferListings2176 } from "../lib/sharedRequestCache.js";
import { statPlateStyle } from "../lib/statColor";
import AbilityValue from "../components/ui/AbilityValue.tsx";
import NationCell from "../components/rider/NationCell";
import RiderBadges from "../components/rider/RiderBadges";
import { squadBadgeKey } from "../lib/squadBadge.ts";
import RiderTypeBadge from "../components/rider/RiderTypeBadge";
import { getRiderAge, retirementRiskBadgeKey, contractExpiringBadgeKey, seasonNumberFromReferenceYear } from "../lib/riderAge.js";
import { isContractAwaitingRelease } from "../../../backend/lib/contractOfferEligibility.js"; // #6638
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { getRiderMarketValue, detectStartPriceTypo, formatCz } from "../lib/marketValues.js";
import { DEFAULT_MIN_HOURS, formatHour } from "../lib/auctionEndTime.js";
import { retireeAuctionLimit } from "../lib/auctionSeasonChange.ts";
import { useAuctionSeasonChange, useRiderAuctionMustEndBefore } from "../data/auctionSeasonChange.ts";
import { AuctionPauseNotice, RetireeAuctionNotice } from "../components/AuctionSeasonNotice.tsx";
import { useAuctionEndTimeSelector } from "../lib/useAuctionEndTimeSelector.js";
import { StartPriceTypoGuardModal } from "../components/StartPriceTypoGuardModal";
import { riderBestRole, riderOverallRating } from "../lib/riderRating";
import { useTypeColumnLabel } from "../lib/useTypeColumnLabel.ts";
import { getSquadLimits } from "../lib/dashboardSquadStats.js";
import { CLUB_RIDER_CAP } from "../lib/squadCaps.ts"; // #9366
import { formatNumber } from "../lib/intl";
import MoveSquadDialog from "../components/MoveSquadDialog.tsx"; // #5748
import LeavingAfterRaceBadge, { ReleasePendingLine } from "../components/rider/LeavingAfterRaceBadge.tsx"; // #8153
import { pendingRaceFromQuote, isPendingReleaseResult, pendingRaceLabel } from "../lib/pendingReleaseModel8153.ts"; // #8153
import { usePendingReleases8153 } from "../lib/usePendingReleases8153.ts"; // #8153
import ScoutablePotentiale from "../components/rider/ScoutablePotentiale";
import { useScouting } from "../lib/useScouting";
import { scoutSortValue } from "../lib/scouting";
import { potentialViewOf, prognosisViewOf, prognosisViewValue } from "../lib/potentialEstimateDisplay.ts"; // #8523
import { PrognosisValue } from "../components/rider/PotentialEstimate.tsx"; // #8523
import TeamTransferHistoryTab from "../components/TeamTransferHistoryTab";
import TeamStatsTab from "../components/TeamStatsTab";
import TeamDevelopmentTab from "../components/TeamDevelopmentTab";
import { useSquadGroupFilter, squadGroupFilterToolbar } from "../components/squad/SquadGroupFilter.tsx";
import { resolveApiError } from "../lib/apiError";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import { fetchRiderQuote, postRiderContractAction } from "../lib/riderContractActions.js";
import { currentSquadOf, hasMoveTarget } from "../lib/squadTarget.ts"; // #5748
import { extendCapGate } from "../lib/extendCapGate.js";
import { cycleSortState } from "../lib/riderSort";
import ContractsTab from "../components/team/ContractsTab.tsx"; // #6855
import { readSquadSort, writeSortParams, SQUAD_SORT_PARAM, SQUAD_DIR_PARAM } from "../components/team/contractsTabModel.ts"; // #6855
import { useIsMobileViewport } from "../hooks/useMediaQuery.ts";
import { useRiderReputation } from "../lib/useRiderReputation.ts";
import { useRolesFit } from "../components/team/useRolesFit.ts"; // #9447
import SquadPhoneLine from "../components/team/SquadPhoneLine.tsx"; // #9447
import { bestRoleRanks } from "../components/team/bestRoleRank.ts"; // #9447
import SquadActionLine from "../components/team/SquadActionLine.tsx"; // #9447
import { fetchLeadingSeats } from "../data/leadingSeats.ts"; // #9492
import { activeSquadAction, averageAge, clubRiderCount, countsTowardCap, matchesSquadAction, squadActions, sumOf } from "../components/team/squadActionModel.ts"; // #9447
import { riderReputationBandKey, riderReputationValue } from "../lib/riderReputationView.ts";
import { AmountInput, PageHeader, Button, BikeIcon, ChevronRightIcon, JerseyIcon, PageLoader, EmptyState, SkeletonLines, Tabs, TabList, Tab, Segmented } from "../components/ui";
import { controlClass } from "../components/ui/fieldStyles.js";
import { EngineDataTable, useTableEngine, useTanstackTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import TableTitleBar from "../components/ui/TableTitleBar.tsx"; // #9329
import TwoLines from "../components/ui/TwoLines.tsx"; // #9329
import { SQUAD_ABILITIES_VIEW_HIDDEN, standardSquadColumns } from "../components/team/squadStandardColumns.ts"; // #9329
import { buttonClass } from "../components/ui/buttonStyles.js";
import { useTeamIdentities } from "../lib/teamIdentities.ts"; // #5115

// #9156: højst så længe venter Mit hold på auktion-/transferliste-opslagene før visning.
const OWN_LISTINGS_FIRST_WAIT_MS = 1_500;

// #9447 (ejer 17/12): omdømme vises kun som ordet. Kolonnen sorterer stadig efter tallet.
function ReputationValue({ rider, enabled, t }) {
  const bandKey = enabled ? riderReputationBandKey(rider, enabled) : null;
  if (bandKey) return <span className="text-cz-2 whitespace-nowrap">{t(`squad.${bandKey}`)}</span>;
  const value = enabled ? null : riderReputationValue(rider, enabled);
  return <span className="text-cz-2 font-mono text-xs">{value == null ? "—" : Math.round(value)}</span>;
}

// Stat-kolonner = de 15 CZ-evner (delt config lib/abilities.js, importeret som STATS).
// #1529: erstattede de 14 PCM stat_*-kolonner — visningen viser nu evner.

function RiderActionModal({ rider, team, scouting, onClose, onAction, onMoveSquad, ddActive, seasonYear }) {
  const { t } = useTranslation(["team", "rider"]);
  // #5748: "Move squad"-fanen vises for enhver rytter med mindst ét lovligt mål
  // (squadTarget.hasMoveTarget): alle ungdomsryttere (opad er altid tilladt) og
  // seniorer i ungdomsalder. Målet vælges i den delte MoveSquadDialog, samme
  // komponent som rytterprofilen åbner. #3071: sæson-alder.
  const seasonAge = getRiderAge(rider.birthdate, seasonYear);
  const canMoveSquad = hasMoveTarget(currentSquadOf(rider, seasonAge), seasonAge);
  const riderValue = getRiderMarketValue(rider);
  const [auctionPrice, setAuctionPrice] = useState(riderValue);
  const [transferPrice, setTransferPrice] = useState(riderValue);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  // #671: success/fejl-farven blev tidligere udledt af om msg startede med
  // "✅" (emoji-som-state). Eksplicit boolean i stedet — ingen emoji i JSX.
  const [msgOk, setMsgOk] = useState(false);
  const [activeTab, setActiveTab] = useState("auction");
  // #778: flash-auktion (30 min) på egne ryttere — kun synlig under aktivt
  // Deadline Day (samme gating som RiderStatsPage's AuctionButton).
  const [flash, setFlash] = useState(false);
  // #2884/#3786: sælgeren vælger et konkret sluttidspunkt i stedet for at arve
  // den globale varighed. Delt hook (useAuctionEndTimeSelector) — samme
  // vindues-fetch + validering som rytterprofilens AuctionButton bruger.
  const seasonChange = useAuctionSeasonChange(); // #8875
  const mustEndBefore = useRiderAuctionMustEndBefore(rider.id, seasonChange != null);
  const { auctionWindow, endWall, setEndWall, endTimeIssue, endHours, endsAtIso } =
    useAuctionEndTimeSelector({ mustEndBefore });
  const retiree = retireeAuctionLimit(mustEndBefore, { minHours: ddActive ? 0.5 : DEFAULT_MIN_HOURS });
  // #3184: tastefejl-værn — ciffer-drop-mønster mellem startpris og Værdi.
  // { suspected, pattern, suggestedValue } fra detectStartPriceTypo, eller null
  // når dialogen ikke er vist. Non-blocking: sælgeren kan altid fortsætte.
  const [typoWarning, setTypoWarning] = useState(null);
  // #1719/#1720: server-beregnede previews (gebyr / ny løn) hentes når fanen
  // åbnes, så manageren ser tallet før bekræftelse.
  const [releaseQuote, setReleaseQuote] = useState(null);
  const [extendQuote, setExtendQuote] = useState(null);
  // #1779: hvis quote-kaldet fejler skal feltet vise en forklaring i stedet for
  // evig "indlæser…". { release, extend }. Kontraktforlængelse ramte det
  // TIDLIGERE også for akademiryttere (403 fra extend-quote), men er nu
  // tilladt direkte (#2179).
  const [quoteError, setQuoteError] = useState({ release: null, extend: null });
  // #4009: akademi-ryttere fyres via en separat rute (samme gebyr-formel,
  // egen owner/is_academy-guard backend-side) — samme "release"-fane, kun
  // stien varierer. Se RiderManageActions.jsx for rytterprofilens ækvivalent.
  const releasePath = rider.is_academy ? "academy-release-quote" : "release-quote";
  const releaseActionPath = rider.is_academy ? "academy-release" : "release";

  // #3164: samme stille loft-tjek (#3143, current season + 3) som rytter-
  // profilens RiderManageActions — hentet ved modal-mount i stedet for ved
  // fane-skift, så "Forlæng"-fanen kan vises deaktiveret FØR spilleren klikker
  // sig ind i en request der er dømt til at fejle. Reglen selv lever kun
  // backend-side (maxAllowedContractEndSeason); frontend læser blot
  // errorParams.maxSeason fra den EKSISTERENDE extend-quote-route.
  const [extendCapped, setExtendCapped] = useState(false);
  const [extendCapSeason, setExtendCapSeason] = useState(null);
  const [extendImpossible, setExtendImpossible] = useState(false); // #8875, se RiderManageActions
  // #3186 (Sentry CYCLINGZONE-45): rytter-profilens ækvivalente knap havde et
  // race-vindue — fanen startede ENABLED mens tjekket ovenfor stadig var i
  // flight, så et hurtigt klik kunne stadig nå en dømt-til-afvisning request.
  // extendCapChecking lukker samme vindue her: fanen er deaktiveret indtil vi
  // KENDER svaret, ikke kun når loftet er bekræftet. extendCapInfo er tælleren
  // ("Extensions used: X/3"), vist uanset om loftet er nået.
  const [extendCapChecking, setExtendCapChecking] = useState(true);
  const [extendCapInfo, setExtendCapInfo] = useState(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { ok, data } = await fetchRiderQuote(rider.id, "extend-quote");
        if (cancelled) return;
        if (data?.extensionCap) setExtendCapInfo(data.extensionCap);
        if (ok) setExtendQuote(data);
        else if (data?.errorCode === "contract_extension_cap_reached") {
          setExtendCapped(true);
          setExtendCapSeason(data?.errorParams?.maxSeason ?? null);
        } else if (/** @type {any} */ (data)?.errorCode === "rider_on_auction_contract_expired") {
          setExtendImpossible(true);
        }
      } catch { /* stille — fane-skiftet forsøger igen og viser den rigtige fejl */ }
      finally { if (!cancelled) setExtendCapChecking(false); }
    })();
    return () => { cancelled = true; };
  }, [rider.id]);
  // #3597: samme delte gate som rytter-profilen. Modalen lukker ganske vist
  // efter en succesfuld forlængelse (så den ramte ikke selve #3597-hullet),
  // men spærringen skal afledes af det SAMME kapacitets-tal begge steder —
  // to forskellige udledninger af "må man forlænge?" er præcis den divergens
  // der lod runde 2 se løst ud på den ene flade og ikke den anden.
  const extendCap = extendCapGate({
    capped: extendCapped,
    capInfo: extendCapInfo,
    capSeason: extendCapSeason,
  });

  // Squad-fanen viser kun egne ryttere → auktion må sættes mellem 0 og Værdi (ikke over).
  // auctionPrice === null (ugyldigt/ikke-parsbart format, #3495) tælles altid som fejl.
  const auctionPriceField = useAmountFieldMessage();
  const auctionPriceError = auctionPrice == null || auctionPrice > riderValue || auctionPrice < 0;
  // #3495: parseInt(e.target.value) uden NaN-guard — et tomt/ugyldigt felt
  // sendte tidligere NaN direkte til POST-body. transferPrice er nu number|null.
  const transferPriceInvalid = transferPrice == null || transferPrice < 1;

  // Hent quote ved skift til release/extend-fanen (kun én gang pr. åbning).
  useEffect(() => {
    let cancelled = false;
    async function fetchQuote(path, setter, errKey) {
      try {
        // #2007: delt fetch-helper (riderContractActions.js) — samme implementering
        // som rytter-profilens RiderManageActions, ingen dobbelt token-/fetch-kode.
        const { ok, data } = await fetchRiderQuote(rider.id, path);
        if (cancelled) return;
        if (path === "extend-quote" && data?.extensionCap) setExtendCapInfo(data.extensionCap);
        if (ok) {
          setter(data);
        } else {
          // #1779: vis fejl-årsagen (fx akademirytter) i stedet for evig "indlæser…".
          setQuoteError(prev => ({ ...prev, [errKey]: resolveApiError(data, t, t("auth:error.connectionFailed")) }));
        }
      } catch {
        if (!cancelled) setQuoteError(prev => ({ ...prev, [errKey]: t("auth:error.connectionFailed") }));
      }
    }
    if (activeTab === "release" && releaseQuote === null && quoteError.release === null) fetchQuote(releasePath, setReleaseQuote, "release");
    if (activeTab === "extend" && extendQuote === null && quoteError.extend === null) fetchQuote("extend-quote", setExtendQuote, "extend");
    return () => { cancelled = true; };
  }, [activeTab, rider.id, releaseQuote, extendQuote, quoteError, releasePath, t]);

  // #1719/#1720: begge handlinger er body-løse POST'er — serveren beregner
  // gebyr/løn fra rytter-state. Delt poster så fejl-/success-håndtering er ens.
  async function postRiderAction(path, successKey) {
    setLoading(true);
    try {
      // #2007: delt body-løs POST-helper (riderContractActions.js).
      const { ok, data } = await postRiderContractAction(rider.id, path);
      if (ok) {
        setMsgOk(true);
        // #8153: frigivelse midt i et etapeloeb er bestilt; rytteren bliver til efter sidste etape.
        setMsg(isPendingReleaseResult(data)
          ? t("rider:manage.release.pendingSuccess", {
            rider: `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim(),
            race: pendingRaceLabel(/** @type {any} */ (data).race, t("rider:manage.release.pendingRaceFallback")),
            fee: formatNumber(/** @type {any} */ (data).fee ?? 0),
          })
          : t(successKey));
        setTimeout(() => { onAction(); onClose(); }, 1500);
      }
      else {
        setMsgOk(false); setMsg(`${t("actionModal.errorPrefix")}${resolveApiError(data, t)}`);
        // #2718: en afvist kontrakt-handling var kun synlig i UI'et — nu tælles
        // den også i Sentry, så vi kan se HVOR tit spillere bliver afvist.
        reportActionFailure(`rider_${path.replace(/-/g, "_")}`, {
          reason: data?.errorCode || data?.error,
          context: { riderId: rider.id },
        });
      }
    } catch (cause) {
      setMsgOk(false); setMsg(t("auth:error.connectionFailed"));
      reportActionFailure(`rider_${path.replace(/-/g, "_")}`, { cause, context: { riderId: rider.id } });
    } finally {
      setLoading(false);
    }
  }

  // #3184: pre-submit-gate på "Start"-knappen. Fanger et formodet ciffer-drop
  // FØR POST'en — sælgeren ser dialogen, kan rette prisen med ét klik, eller
  // bekræfte at prisen er med vilje og fortsætte uændret.
  function handleAuctionSubmit() {
    const typo = detectStartPriceTypo(auctionPrice, rider);
    if (typo.suspected) { setTypoWarning(typo); return; }
    startAuction();
  }

  async function startAuction() {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${import.meta.env.VITE_API_URL}/api/auctions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          rider_id: rider.id,
          starting_price: auctionPrice,
          flash_auction: ddActive && flash,
          // #2884: kun med når sælgeren faktisk har valgt et tidspunkt og det er
          // gyldigt. Flash har sin egen faste længde og må ikke kombineres.
          ...(!(ddActive && flash) && endsAtIso ? { ends_at: endsAtIso } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { setMsgOk(true); setMsg(t("actionModal.auction.successMsg")); setTimeout(() => { onAction(); onClose(); }, 1500); }
      else { setMsgOk(false); setMsg(`${t("actionModal.errorPrefix")}${resolveApiError(data, t)}`); }
    } catch {
      setMsgOk(false); setMsg(t("auth:error.connectionFailed"));
    } finally {
      setLoading(false);
    }
  }

  async function listTransfer() {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${import.meta.env.VITE_API_URL}/api/transfers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ rider_id: rider.id, asking_price: transferPrice }),
      });
      const data = await res.json().catch(() => ({}));
      // #5089: den delte GET /api/transfers-kopi (RiderStatsPage's salgs-knap)
      // er stale efter en ny listing — ryd den uanset udfald.
      invalidateTransferListings2176();
      if (res.ok) { setMsgOk(true); setMsg(t("actionModal.transfer.successMsg")); setTimeout(() => { onAction(); onClose(); }, 1500); }
      else { setMsgOk(false); setMsg(`${t("actionModal.errorPrefix")}${resolveApiError(data, t)}`); }
    } catch {
      setMsgOk(false); setMsg(t("auth:error.connectionFailed"));
    } finally {
      setLoading(false);
    }
  }

  const tabLabels = {
    auction: t("actionModal.tabs.auction"),
    transfer: t("actionModal.tabs.transfer"),
    release: t("actionModal.tabs.release"),
    extend: t("actionModal.tabs.extend"),
    move: t("actionModal.tabs.move"),
  };
  const tabKeys = ["auction", "transfer", ...(extendImpossible ? [] : ["extend"]), "release", ...(canMoveSquad ? ["move"] : [])];

  return (
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="relative bg-cz-card border border-cz-border rounded-cz w-full max-w-md">
        <div className="flex items-start justify-between p-5 border-b border-cz-border">
          <div>
            <h2 className="text-cz-1 font-bold text-lg">{rider.firstname} {rider.lastname}</h2>
            <p className="text-cz-accent-t font-mono text-sm mt-0.5">{formatNumber(riderValue)} CZ$</p>
          </div>
          <button onClick={onClose} aria-label={t("common:actions.close")} className="text-cz-3 hover:text-cz-1 text-xl"><span aria-hidden="true">×</span></button>
        </div>
        <div className="p-5 border-b border-cz-border">
          {/* #1242: samme kvalitative scouting-præsentation som alle andre flader —
              det hardcodede rå tal (showValue) er fjernet.
              #2888 (ejer 24/7: "den tekst-beskrivelse af potentiale regner jeg med at
              fjerne overalt"): den kvalitative TEKST-label ("Verdensklasse-emne" osv.)
              flyttes til tooltip'en — dette var det sidste sted på holdsiden hvor den
              stod som synlig tekst. Stjernerne bærer informationen (skala-skiftet
              stjerner → 1-99 er #2454/#2006, ikke denne PR). */}
          {scouting.estimateFor(rider.id) !== null && (
            <div className="flex items-center justify-between mb-2 pb-2 border-b border-cz-border">
              <span className="text-cz-3 text-xs">{t("actionModal.potentialLabel")}</span>
              <ScoutablePotentiale rider={rider} scouting={scouting} labelAsTitle hideLevel />
            </div>
          )}
          <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
            {STATS.map(({ key, label }) => (
              <div key={key} className="flex items-center justify-between">
                <span className="text-cz-3 text-xs">{label}</span>
                <AbilityValue value={rider[key]} />
              </div>
            ))}
          </div>
        </div>
        <div className="p-5">
          <div className="flex gap-2 mb-4 flex-wrap">
            {tabKeys.map(tab => {
              // #3164/#3186: "Forlæng"-fanen deaktiveres FØR klik når rytteren
              // står på kontrakt-loftet (#3143) — ELLER mens vi endnu ikke ved
              // det (extendCapChecking, lukker samme race-vindue som #3186
              // fandt på rytter-profilen). #3597: spærringen kommer nu fra
              // extendCap.atCap (kapacitets-tallet fra extensionCap), ikke fra
              // det afvisnings-afledte extendCapped alene.
              const disabled = tab === "extend" && (extendCap.atCap || extendCapChecking);
              return (
                <button key={tab} type="button" onClick={() => !disabled && setActiveTab(tab)}
                  disabled={disabled}
                  title={extendCap.atCap && tab === "extend" ? t("actionModal.extend.capped", { season: extendCap.season }) : undefined}
                  className={`px-3 py-1.5 rounded-cz text-sm font-medium transition-all border disabled:opacity-40 disabled:pointer-events-none
                    ${activeTab === tab ? "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30" : "text-cz-2 border-cz-border hover:text-cz-1"}`}>
                  {tabLabels[tab]}
                </button>
              );
            })}
          </div>
          {activeTab === "auction" && seasonChange?.paused && <AuctionPauseNotice change={seasonChange} />}
          {activeTab === "auction" && !seasonChange?.paused && retiree && <RetireeAuctionNotice limit={retiree} className={retiree.possible ? "mb-3" : ""} />}
          {activeTab === "auction" && !seasonChange?.paused && retiree?.possible !== false && (
            <div>
              <p className="text-cz-2 text-xs mb-3">{t("actionModal.auction.description")}</p>
              {/* #778: flash-auktion på egne ryttere fra holdsiden — kun under Deadline Day */}
              {ddActive && (
                <label className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 mb-3 cursor-pointer select-none">
                  <div className="flex items-center gap-2">
                    <input type="checkbox" checked={flash} onChange={e => setFlash(e.target.checked)}
                      className="rounded accent-cz-danger" />
                    <span className="text-sm text-cz-danger font-medium">{t("actionModal.auction.flashLabel")}</span>
                  </div>
                  <span className="text-xs text-cz-3 sm:ms-0 ms-6">{t("actionModal.auction.flashHint")}</span>
                </label>
              )}
              {/* #2884: sælgeren vælger et konkret sluttidspunkt. Skjult under
                  flash-auktion, som har sin egen faste længde på 30 min. */}
              {auctionWindow && !(ddActive && flash) && (
                <div className="mb-3">
                  <label htmlFor="auction-end-time" className="block text-cz-2 text-xs mb-1">
                    {t("actionModal.auction.endLabel")}
                  </label>
                  <input
                    id="auction-end-time"
                    type="datetime-local"
                    value={endWall}
                    onChange={e => setEndWall(e.target.value)}
                    data-testid="team-auction-end-time-input"
                    className={`${controlClass({ error: Boolean(endTimeIssue) })} font-mono w-full`} />
                  <p className="text-cz-3 text-xs mt-1">
                    {t("actionModal.auction.endHint", { min: auctionWindow.min_hours, max: auctionWindow.max_hours })}
                    {endHours && ` ${t("actionModal.auction.endWindowHint", { open: formatHour(endHours.openHour), close: formatHour(endHours.closeHour) })}`}
                  </p>
                  {/* #2884: samme fire beskeder som serveren afviser med, hentet fra
                      errors:api.* i stedet for en kopi i team.json. Ét sted at rette,
                      og spilleren ser samme ordlyd uanset om fejlen fanges før eller
                      efter POST'en. */}
                  {endTimeIssue && (
                    <p className="text-cz-danger text-xs mt-1" data-testid="team-auction-end-time-error">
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
              <div className="flex gap-2">
                <AmountInput value={auctionPrice}
                  onValueChange={(v, meta) => { setAuctionPrice(v); auctionPriceField.track(meta); }}
                  onTextDiscarded={auctionPriceField.reset}
                  data-testid="team-auction-start-price-input"
                  wrapperClassName="flex-1"
                  className={`${controlClass({ error: auctionPriceError })} font-mono`} />
                <Button onClick={handleAuctionSubmit} disabled={loading || auctionPriceError || Boolean(endTimeIssue)}
                  className={ddActive && flash ? "bg-cz-danger! text-white! hover:brightness-110" : ""}>
                  {loading ? t("actionModal.loadingShort") : (ddActive && flash) ? t("actionModal.auction.startFlashButton") : t("actionModal.auction.startButton")}
                </Button>
              </div>
              {/* Er teksten ugyldig, viser feltet selv beskeden (#9409: kun én besked). */}
              {auctionPriceError && !auctionPriceField.invalid && (
                <p className="text-cz-danger text-xs mt-1.5">
                  {t("actionModal.auction.priceError", { amount: formatNumber(riderValue) })}
                </p>
              )}
            </div>
          )}
          {activeTab === "transfer" && (
            <div>
              <p className="text-cz-2 text-xs mb-3">{t("actionModal.transfer.description")}</p>
              <div className="flex gap-2">
                <AmountInput value={transferPrice}
                  onValueChange={v => setTransferPrice(v)}
                  data-testid="team-transfer-list-price-input"
                  wrapperClassName="flex-1"
                  className={`${controlClass({ error: transferPriceInvalid })} font-mono`} />
                <Button onClick={listTransfer} disabled={loading || transferPriceInvalid}>
                  {loading ? t("actionModal.loadingShort") : t("actionModal.transfer.listButton")}
                </Button>
              </div>
            </div>
          )}
          {/* #1720: Forlæng kontrakt — genforhandlet løn + ny udløbssæson som preview. */}
          {activeTab === "extend" && (
            <div>
              <p className="text-cz-2 text-xs mb-3">{t("actionModal.extend.description")}</p>
              {/* #1779: når quote-kaldet fejler (fx akademirytter) viste lønnen
                  tidligere evig "indlæser…". Vis i stedet fejl-årsagen + deaktivér
                  knappen, så det er tydeligt at handlingen ikke er mulig her. */}
              {quoteError.extend ? (
                <div className="rounded-cz border border-cz-danger/30 bg-cz-danger-bg px-3 py-2.5 text-cz-danger text-xs">
                  {quoteError.extend}
                </div>
              ) : (
                <>
                  <div className="space-y-1.5 mb-3 text-sm">
                    {/* #3186: tælleren er synlig FØR bekræftelse, uanset om
                        loftet er nået — samme begrundelse som rytter-profilen. */}
                    {extendCapInfo && (
                      <div className="flex items-center justify-between">
                        <span className="text-cz-3 text-xs">{t("actionModal.extend.capCounterLabel")}</span>
                        <span className="text-cz-2 font-mono">{extendCapInfo.usedExtensions}/{extendCapInfo.maxExtensions}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-cz-3 text-xs">{t("actionModal.extend.currentSalaryLabel")}</span>
                      <span className="text-cz-2 font-mono">{formatNumber(rider.salary || 0)} CZ$</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-cz-3 text-xs">{t("actionModal.extend.newSalaryLabel")}</span>
                      <span className="text-cz-1 font-mono font-bold">
                        {extendQuote ? `${formatNumber(extendQuote.newSalary)} CZ$` : t("actionModal.loadingShort")}
                      </span>
                    </div>
                    {extendQuote && (
                      <div className="flex items-center justify-between">
                        <span className="text-cz-3 text-xs">{t("actionModal.extend.newContractLabel")}</span>
                        <span className="text-cz-2 font-mono">
                          {t("actionModal.extend.newContractValue", { season: extendQuote.contract_end_season })}
                        </span>
                      </div>
                    )}
                  </div>
                  {/* #2718: mens tilbuddet hentes var knappen disabled og tavs —
                      samme døde klik som på rytterprofilen. Nu spinner + label. */}
                  <Button onClick={() => postRiderAction("extend-contract", "actionModal.extend.successMsg")}
                    loading={loading || !extendQuote} className="w-full">
                    {loading
                      ? t("actionModal.extend.workingButton")
                      : !extendQuote
                        ? t("actionModal.extend.loadingTermsButton")
                        : t("actionModal.extend.confirmButton")}
                  </Button>
                </>
              )}
            </div>
          )}
          {/* #1719: Fyr rytter — buyout-gebyr som preview + balance-gate. */}
          {activeTab === "release" && (
            <div>
              <p className="text-cz-2 text-xs mb-3">{t("actionModal.release.description")}</p>
              {/* #8153: rytteren koerer et etapeloeb -> frigivelsen venter til sidste etape. */}
              <ReleasePendingLine race={pendingRaceFromQuote(releaseQuote)} className="mb-3" />
              <div className="space-y-1.5 mb-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-cz-3 text-xs">{t("actionModal.release.feeLabel")}</span>
                  <span className="text-cz-danger font-mono font-bold">
                    {releaseQuote ? `${formatNumber(releaseQuote.fee)} CZ$` : t("actionModal.loadingShort")}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cz-3 text-xs">{t("actionModal.release.balanceLabel")}</span>
                  <span className="text-cz-2 font-mono">{formatNumber(team?.balance ?? 0)} CZ$</span>
                </div>
              </div>
              <p className="text-cz-3 text-xs mb-3">
                {releaseQuote && releaseQuote.fee === 0
                  ? t("actionModal.release.freeHint")
                  : t("actionModal.release.feeHint")}
              </p>
              {releaseQuote && releaseQuote.affordable === false && (
                <p className="text-cz-danger text-xs mb-3">{t("actionModal.release.cannotAfford")}</p>
              )}
              <Button onClick={() => postRiderAction(releaseActionPath, "actionModal.release.successMsg")}
                disabled={loading || (releaseQuote && releaseQuote.affordable === false)}
                className="w-full bg-cz-danger! text-white! hover:brightness-110">
                {loading ? t("actionModal.loadingShort") : t("actionModal.release.confirmButton")}
              </Button>
            </div>
          )}
          {/* #5748: "Move squad" — manageren vælger selv mål-truppen (senior,
              U23 eller junior) i den delte MoveSquadDialog, der viser pladser,
              løn og løb for det valgte mål. Fanen forklarer kort og overdrager.
              Den gamle fane viste en frontend-kopi af ungdomslønnen
              (projectYouthSalary), som #3784 netop havde fjernet fra dialogen. */}
          {activeTab === "move" && canMoveSquad && (
            <div>
              <p className="text-cz-2 text-xs mb-3">{t("actionModal.move.description")}</p>
              <Button onClick={() => { onClose(); onMoveSquad(rider); }}
                disabled={loading} className="w-full" data-testid="team-move-squad-open">
                {t("actionModal.move.openButton")}
              </Button>
            </div>
          )}
          {msg && <p className={`text-sm mt-3 ${msgOk ? "text-cz-success" : "text-cz-danger"}`}>{msg}</p>}
        </div>
      </div>
      {/* #3184: tastefejl-værn — separat overlay oven på selve modalen ved
          formodet ciffer-drop, søskende til (ikke indlejret i) hoved-panelet
          så vi ikke dobbelt-lægger to bg-black/70-lag. */}
      <StartPriceTypoGuardModal
        show={!!typoWarning}
        riderName={`${rider.firstname} ${rider.lastname}`}
        price={auctionPrice}
        marketValue={typoWarning?.suggestedValue ?? riderValue}
        busy={loading}
        onDismiss={() => setTypoWarning(null)}
        onFix={() => { setAuctionPrice(typoWarning?.suggestedValue ?? riderValue); setTypoWarning(null); }}
        onConfirm={() => { setTypoWarning(null); startAuction(); }}
      />
    </div>
  );
}

// #2183: kompakt badge på egen holdside når en rytter er under aktiv auktion —
// manageren skal ikke selv opdage det på /auctions. Egen live countdown (samme
// lokaliserede enheder som AuctionsPage's Countdown-komponent) + link direkte
// til "Min situation"-fanen, hvor rytteren står som sælger.
function OwnAuctionBadge({ auction }) {
  const { t } = useTranslation(["team", "auctions", "rider"]);
  const paused = useAuctionSeasonChange()?.paused; // #8875
  const [timeLeft, setTimeLeft] = useState("");

  useEffect(() => {
    function update() {
      if (paused) { setTimeLeft(t("auctions:seasonChange.pausedTimer")); return; }
      const diff = new Date(auction.calculated_end) - new Date();
      if (diff <= 0) { setTimeLeft(t("auctions:timer.expired")); return; }
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      setTimeLeft(
        h > 0 ? t("auctions:timer.hoursMinutes", { h, m })
        : m > 0 ? t("auctions:timer.minutesSeconds", { m, s })
        : t("auctions:timer.seconds", { s }),
      );
    }
    update();
    const tick = setInterval(update, 1000);
    return () => clearInterval(tick);
  }, [auction.calculated_end, t, paused]);

  return (
    <Link
      to="/auctions?tab=my-situation"
      onClick={e => e.stopPropagation()}
      title={t("team:squad.ownAuctionTooltip", { price: formatNumber(auction.current_price), timeLeft })}
      className="inline-flex items-center gap-1 max-sm:flex-wrap group-data-[wrap=tight]/squad:flex-wrap group-data-[two-lines]/table:flex-wrap group-data-[two-lines]/table:shrink text-3xs font-semibold uppercase tracking-wide leading-none px-1.5 py-0.5 rounded shrink-0 max-sm:shrink group-data-[wrap=tight]/squad:shrink bg-cz-accent/15 text-cz-accent-t hover:bg-cz-accent/25 transition-colors"
    >
      {t("rider:badges.label.auction")}
      <span className="font-mono normal-case tracking-normal">{formatNumber(auction.current_price)}</span>
    </Link>
  );
}

// #3810 (spillerforslag @thelamba/@jeppek): samme kompakte badge-mønster som
// OwnAuctionBadge ovenfor, men for egne ryttere der er sat på transferlisten.
// #9447: på telefon, og på computer når tabellen er trang (data-wrap="tight"), rykker
// prisen ned under ordet, når kolonnen er for smal, så den aldrig klippes (begge mærker).
// Udbudsprisen er med direkte i badget (@jeppek: "maybe price on the team
// sheet too") — prisen er den information der gør markøren handlingsbar uden
// at klikke ind på hver rytter. Ingen live-countdown (asking_price ændrer sig
// ikke i realtid som et bud gør), så komponenten er ren og uden egen timer.
function OwnTransferListingBadge({ listing }) {
  const { t } = useTranslation(["team", "rider"]);
  return (
    <Link
      to="/transfers?tab=market"
      onClick={e => e.stopPropagation()}
      title={t("team:squad.ownTransferListingTooltip", { price: formatNumber(listing.asking_price) })}
      className="inline-flex items-center gap-1 max-sm:flex-wrap group-data-[wrap=tight]/squad:flex-wrap group-data-[two-lines]/table:flex-wrap group-data-[two-lines]/table:shrink text-3xs font-semibold uppercase tracking-wide leading-none px-1.5 py-0.5 rounded shrink-0 max-sm:shrink group-data-[wrap=tight]/squad:shrink bg-cz-accent/15 text-cz-accent-t hover:bg-cz-accent/25 transition-colors"
    >
      {t("rider:badges.label.listed")}
      <span className="font-mono normal-case tracking-normal">{formatNumber(listing.asking_price)}</span>
    </Link>
  );
}

// #9447 (ejer 18/12): tal og enhed står på samme linje i sumlinjen. Kun når tabellen ellers
// ville rulle vandret (data-sums="split", useRolesFit), må enheden falde ned under tallet.
// Selve tallet har ingen mellemrum, der kan brydes ved, så det står altid i ét stykke.
const SUM_ONE_LINE = "whitespace-nowrap group-data-[sums=split]/squad:whitespace-normal";
// #9329: samme regel på den fælles tabel. Den sætter selv data-two-lines og data-sums, når alt
// undtagen evnerne ikke kan være i rammen på én linje (useColumnWidths).
const SUM_ONE_LINE_STANDARD = "whitespace-nowrap group-data-[sums=split]/table:whitespace-normal";
/** En tekst, der må stå på to linjer dér (Kontrakt, Bedste rolle nu, knappen). */
const TWO_LINE_TEXT = "inline-block leading-tight group-data-[two-lines]/table:w-min group-data-[two-lines=small]/table:text-xs";
function SumCz({ children, line = SUM_ONE_LINE }) {
  return <span className={`max-sm:text-[13px] ${line}`}>{children}</span>;
}

// Kolonnerne yderst i Overblik og navnet holder 8 px luft; resten holder 4 px på hver side.
const OVERVIEW_EDGE_COLUMNS = new Set(["name", "action"]);

function SquadTab({ tableEngine, riders, scouting, onSelectRider, ownAuctions, ownTransferListings, pendingReleases = {}, seasonYear, activeSeasonNumber, squadCap, leadingSeats, squadFilter, reputationOn }) {
  const { t, i18n } = useTranslation("team");
  // #1131: fulde stat-navne som native tooltip på de forkortede kolonne-headers.
  const { t: tRider } = useTranslation("rider");
  const { t: tRiders } = useTranslation("riders"); // #8523
  const { t: tTypes } = useTranslation("riderTypes"); // #9447
  const typeColumnLabel = useTypeColumnLabel(); // #5435
  // #1796: hele rytter-rækken navigerer til rytter-profilen (flest dead clicks på
  // /team var klik på værdi-/potentiale-cellen). Samme row-as-link-mønster som
  // /riders (RiderRow). Navn-linket + Handling-knappen stopper propagation.
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  // #1095: eksplicit "nuværende" vs "kommende" trup-visning i stedet for
  // vis/skjul-toggles — spillere med ind-/udgående ryttere skal tydeligt
  // kunne se begge tilstande.
  const [squadView, setSquadView] = useState("current");
  // #1929 (redesign 3/7): akademiryttere lever på holdet men uden for senior-cap'en (30)
  // og vises nu i SAMME tabel som seniorerne, styret af to gruppe-filtre (begge on som
  // default → hele holdet vist). Datakilden er den samme (loadAll henter is_academy).
  // #5075: filter-state'en er LØFTET op i TeamPage (props her) så Stats-fanen
  // kan dele nøjagtig samme state. #5631: grupperne er Senior / U23 / Junior
  // (Seniors / Academy med youth_squad_pages slukket), se SquadGroupFilter.tsx.
  // #2906 punkt 1 (ejer 25/7: "muligt/nemmere at se alle evner på samme tid"):
  // to kolonne-tilstande i stedet for én 25-kolonners tabel ingen skærm kan vise.
  // "overview" = de beskrivende kolonner (værdi, løn, status, kontrakt, handling);
  // "abilities" = navn + rating + de 15 evner, som TILSAMMEN er smallere end
  // 1280px-viewporten → alle 15 evner synlige på én gang uden vandret scroll.
  const [tableMode, setTableMode] = useState("overview");

  // Incoming = riders with pending_team_id = myTeam but team_id != myTeam
  // Outgoing = riders with team_id = myTeam but pending different team
  const incomingRiders = riders.filter(r => r._isIncoming);
  const outgoingRiders = riders.filter(r => r._isOutgoing);

  // #9447 (ejer 17/12): linjen med det, manageren kan gøre noget ved. Et tryk viser
  // netop de ryttere, punktet tæller: nuværende trup med alle grupper slået til.
  const [pickedAction, setPickedAction] = useState(null);
  const actionContext = { seasonNumber: activeSeasonNumber, squadCap, listings: ownTransferListings, leadingSeats };
  const actions = squadActions(riders, actionContext);
  const activeAction = activeSquadAction(pickedAction, actions);
  function pickAction(key) {
    if (key === activeAction) { setPickedAction(null); return; }
    setPickedAction(key);
    setSquadView("current");
    for (const [group, on] of Object.entries(squadFilter.visible)) if (!on) squadFilter.toggle(group);
  }

  // Nuværende = senior-truppen nu (inkl. udgående, ekskl. indgående).
  // Kommende = senior-truppen efter ventende transfers (uden udgående, med indgående).
  const currentCount  = riders.filter(r => !r._isIncoming && !r.is_academy).length;
  const upcomingCount = riders.filter(r => !r._isOutgoing && !r.is_academy).length;

  // #1929-redesign: ÉT samlet roster. Base = aktiv transfer-visning (akademiryttere
  // passerer begge ind-/udgående filtre) → filtrér efter gruppe-toggles (default begge on).
  // Gruppe-tællerne i filteret regnes på den aktive transfer-visning (viewRiders).
  const viewRiders = squadView === "upcoming"
    ? riders.filter(r => !r._isOutgoing)
    : riders.filter(r => !r._isIncoming);
  const bestRoleWord = (r) => {
    const { role } = riderBestRole(r);
    return role ? tTypes(`types.${role}`) : null;
  };
  const roleRanks = bestRoleRanks(viewRiders.map(bestRoleWord), i18n.language);
  const bestRoleRank = (r) => {
    const word = bestRoleWord(r);
    return word ? roleRanks.get(word) ?? null : null;
  };
  const displayRidersBase = viewRiders
    .filter(r => squadFilter.isVisible(r))
    .filter(r => !activeAction || matchesSquadAction(activeAction, r, actionContext))
    // #1162: dekorér med estimat-midtpunktet så potentiale-kolonnen kan sorteres
    // uden den rå (server-skjulte) potentiale.
    // #2906 punkt 2: `_ovr` = den samme 1-99-rating som rytterprofilen og
    // auktionerne viser (riderOverallRating, type-bevidst). Dekoreres her, så
    // rating-kolonnen kan sorteres via useClientRiderFilters' numeriske gren.
    .map(r => ({
      ...r,
      _scoutMid: scoutSortValue(scouting.estimateFor(r.id)),
      _progValue: prognosisViewValue(prognosisViewOf(scouting.estimateFor(r.id))), // #8523
      _ovr: riderOverallRating(r),
      _bestRoleRank: bestRoleRank(r), // #9447
    }));
  // #8523: tændt potential_estimate_display får Potentiale en egen kolonne lige efter Rating,
  // og Prognose (egne ryttere, samlet rating) står ved siden af. Slukket er alt som i dag.
  const estimateOn = displayRidersBase.some((r) => potentialViewOf(scouting.estimateFor(r.id)));
  const prognosisOn = estimateOn && displayRidersBase.some((r) => prognosisViewOf(scouting.estimateFor(r.id)));
  // #6855: sorteringen står i URL'en (sort/dir), så den huskes efter et klik ind på en rytter og tilbage.
  const [searchParams, setSearchParams] = useSearchParams();
  const riderFilters = useClientRiderFilters(displayRidersBase, seasonYear, readSquadSort(searchParams));
  const displayRiders = riderFilters.filtered;
  const sort = riderFilters.filters.sort;
  const sortDir = riderFilters.filters.sort_dir;
  function handleSort(key) {
    // #1755: delt cyklus-logik så holdsiden sorterer som de øvrige rytter-tabeller.
    const next = cycleSortState({ sort, dir: sortDir }, key);
    riderFilters.onChange("sort", next.sort);
    riderFilters.onChange("sort_dir", next.dir);
    setSearchParams((prev) => writeSortParams(prev, SQUAD_SORT_PARAM, SQUAD_DIR_PARAM, next), { replace: true });
  }

  const hasTransfers = incomingRiders.length > 0 || outgoingRiders.length > 0;

  // #9329: den fælles tabel bag `table_team_9329`, kun på computer. Dér står flaget i sin
  // egen faste kolonne foran navnet, og hver celle har én værdi på én linje.
  const standard = tableEngine.standard === true;
  const flagAtName = tableMode === "overview" && !isMobile && !standard;
  const sumLine = standard ? SUM_ONE_LINE_STANDARD : SUM_ONE_LINE;
  // Navnecellen på den fælles tabel er almindelig tekst, så prikken skal have sin egen form dér.
  const dot = `w-2 h-2 rounded-full shrink-0 ${standard ? "inline-block me-1.5" : ""}`;
  const nameColumn = {
    key: "name",
    header: t("squad.headers.rider"),
    sticky: true,
    sortKey: "firstname",
    // INGEN subline (ejer 25/7: "navnet er helligt"). Ryttertypen stod her et
    // øjeblik i evne-tilstanden — den hører hjemme i sin egen kolonne som alle
    // andre steder i appen. Telefonens linje 2 (flag, alder og Bedste rolle nu,
    // ejer 17/12) står i SquadPhoneLine.
    render: (r) => (
      <>
        {/* #9447 (ejer 17/12): på computer står flaget ved navnet i Overblik. Flaget bærer
            landets navn som title og aria-label. Evner har stadig sin egen kolonne. */}
        {flagAtName && <NationCell code={r.nationality_code} flagOnly className="shrink-0" />}
        {r._isIncoming && <span className={`${dot} bg-cz-success`} />}
        {r._isOutgoing && <span className={`${dot} bg-cz-danger`} data-testid="squad-outgoing-dot" />}
        <RiderLink id={r.id} stopPropagation
          className="text-cz-1 hover:text-cz-accent-t transition-colors">
          {r.firstname} {r.lastname}
        </RiderLink>
      </>
    ),
  };

  // #2906 punkt 2 / #2888 punkt 2: rating som TAL (1-99), ikke stjerner.
  // Farveplade via den DELTE statPlateStyle — nøjagtig samme behandling som
  // rytterprofilens hero (ejer 25/7: rating skal have farve, og den skal se ud
  // som den gør på profilen). At skalaen hælder mod gråt indtil #2890 er løst er
  // en accepteret afvejning; fixet sker ét sted (statColor), ikke her.
  const ratingColumn = {
    key: "rating",
    header: <span title={t("squad.headers.ratingTitle")}>{t("squad.headers.rating")}</span>,
    sortKey: "_ovr",
    numeric: true,
    compact: true,
    mobileLabel: t("squad.headers.rating"),
    // #9447 (ejer 17/12): kun tallet. Rollen står i sin egen kolonne lige efter.
    render: (r) => (Number.isFinite(r._ovr) ? (
      <span className="inline-flex items-center justify-center min-w-[30px] px-1.5 py-0.5 rounded-cz font-semibold"
        style={statPlateStyle(r._ovr)}>
        {r._ovr}
      </span>
    ) : <span className="text-cz-3">—</span>),
  };
  // #9447 (ejer 17/12): to rollekolonner. Her den rolle, ratingen gælder for lige nu;
  // typeColumn er den naturlige rolle.
  // #9447: kan tabellen stadig ikke stå uden vandret rul, efter at de naturlige roller er sat
  // under hinanden (data-wrap="tight", useRolesFit), må de lange tekster bryde mellem ordene
  // i stedet for at blive forkortet. Ellers én linje.
  const WRAP_WHEN_TIGHT = "sm:whitespace-nowrap group-data-[wrap=tight]/squad:whitespace-normal";
  const bestRoleColumn = {
    key: "best_role",
    header: tTypes("bestRole.label"),
    mobileLabel: tTypes("bestRole.label"),
    sortKey: "_bestRoleRank", // efter det viste ord
    compact: true,
    render: (r) => {
      const { role } = riderBestRole(r);
      return role && standard ? <span data-best-role="" className={`text-cz-2 ${TWO_LINE_TEXT}`}><TwoLines short text={tTypes(`types.${role}`)} /></span>
        : role ? <span data-best-role="" className={`text-cz-2 ${WRAP_WHEN_TIGHT}`}>{tTypes(`types.${role}`)}</span> : <span className="text-cz-3">—</span>;
    },
  };

  // #2888 punkt 3: sekundærtypen på egen linje — kolonnen var den bredeste
  // enkeltkolonne i tabellen ("Etapeløbsrytter / Bjergrytter" på én linje).
  // Ejer 25/7: typen skal ALTID stå i sin egen kolonne som den plejer, aldrig
  // som en del af navnecellen — derfor deles præcis samme definition af begge
  // tilstande i stedet for at evne-tilstanden opfinder sin egen placering.
  const typeColumn = {
    key: "type",
    // #5435: typen er anlægget ("Natural role") når rating-kontakten er tændt.
    // #9447 (ejer 17/12, valg 4): almindelig tekst som i rytterdatabasen, ingen guldtonet boks.
    header: typeColumnLabel,
    sortKey: "primary_type",
    compact: true,
    // Én linje, når der er plads, ellers under hinanden (useRolesFit sætter data-roles).
    render: (r) => (
      <>
        <span className="group-data-[roles=stacked]/squad:hidden group-data-[two-lines]/table:hidden">
          <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} appearance="line" className="sm:whitespace-nowrap" />
        </span>
        <span className="hidden group-data-[roles=stacked]/squad:inline group-data-[two-lines]/table:inline">
          <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} appearance="text" twoLines={standard} className={`group-data-[wrap=tight]/squad:whitespace-normal! ${standard ? TWO_LINE_TEXT : ""}`} />
        </span>
      </>
    ),
  };

  // Ejer-feedback 25/7: evne-tallene stod for langt fra hinanden — de skal læses
  // som ÉN matrix. `tight` (px-1) i stedet for `compact` (px-2) halverer gutteren
  // igen; adskillelsen kommer fra badgens egen farve, ikke fra luft.
  const abilityColumns = STATS.map(({ key, label }) => ({
    key,
    header: <span title={tRider(`racePreview.derived.${key}`)}>{label}</span>,
    mobileLabel: label,
    sortKey: key,
    numeric: true,
    tight: "matrix", // TASTE-tabel (ejer 4/12)
    render: (r) => <AbilityValue value={r[key]} />,
  }));

  // #4381 (spillerforslag @knud_r_flink 28/8, ejer-issue): Mit hold og Akademiet
  // viser SAMME datatype i to forskellige rækkefølger. Akademiets orden er
  // referencen (nation · navn · type · alder · potentiale · værdi · løn ·
  // kontrakt · handling); Mit holds tre ekstra kolonner (rating, popularitet,
  // status) sættes ind uden at bryde den delrækkefølge. Akademiet er IKKE rørt
  // i denne PR — kun Mit hold flytter sig.
  // #7032: nation som flag (delt NationCell) i desktop-kolonnen. Samme kolonne
  // genbruges i evne-tilstanden, saa nationen ikke forsvinder dér.
  const nationColumn = {
    key: "nation",
    header: t("squad.headers.nation"),
    sortKey: "nationality_code",
    fold: true,
    // #9447 (ejer 17/12): telefonens linje 2 er flag, alder og Bedste rolle nu.
    foldValue: (r) => (
      <SquadPhoneLine key="nation" code={r.nationality_code} age={getRiderAge(r.birthdate, seasonYear)} role={riderBestRole(r).role} />
    ),
    render: (r) => <NationCell code={r.nationality_code} flagOnly={standard} />,
  };
  const potentialColumn = {
    key: "potential",
    header: <span title={estimateOn ? tRiders("potentialNumber.potentialTitle") : t("squad.headers.potentialTitle")}>{t("squad.headers.potential")}</span>,
    mobileLabel: t("squad.headers.potential"),
    sortKey: "_scoutMid",
    compact: true,
    // #2849 bølge 6 + #2888: stjernerne alene — den kvalitative label ligger i
    // tooltip'en (labelAsTitle) og scout-niveauet i scouting-fanen (hideLevel).
    render: (r) => <ScoutablePotentiale rider={r} scouting={scouting} labelAsTitle hideLevel />,
  };
  // #8523: samlet prognose for egne ryttere ("fortsætter du den nuværende fart ...").
  const prognosisColumn = {
    key: "prognosis",
    header: <span title={tRiders("potentialNumber.prognosisTitle")}>{tRiders("potentialNumber.prognosis")}</span>,
    mobileLabel: tRiders("potentialNumber.prognosis"),
    sortKey: "_progValue",
    numeric: true,
    compact: true,
    render: (r) => {
      const view = prognosisViewOf(scouting.estimateFor(r.id));
      return view ? <PrognosisValue view={view} /> : <span className="text-cz-3">—</span>;
    },
  };
  const overviewColumns = [
    nationColumn,
    nameColumn,
    ratingColumn,
    bestRoleColumn,
    ...(estimateOn ? [potentialColumn, ...(prognosisOn ? [prognosisColumn] : [])] : []),
    typeColumn,
    // #1674: numerisk alder i egen kolonne (Status-badget viser kun U23/U25-tier).
    {
      key: "age",
      header: t("squad.headers.age"),
      sortKey: "birthdate",
      numeric: true,
      compact: true,
      // #9447: alderen står i telefonens linje 2 (nationColumn), men kolonnen foldes ikke:
      // så kan den vælges til og står i Fuld tabel, og gennemsnitsalderen står i
      // sumlinjen. `data-age` skjuler alderen i linje 2, når kolonnen vises.
      render: (r) => <span data-age="" className="text-cz-2">{getRiderAge(r.birthdate, seasonYear) ?? "—"}</span>,
      summaryKeep: true,
      summary: (rows) => {
        const age = averageAge(rows.map((r) => getRiderAge(r.birthdate, seasonYear)));
        return age == null ? null : (
          <span className={`font-normal text-cz-2 ${sumLine}`}>
            {t("squad.summary.averageAge", { age: formatNumber(age, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
          </span>
        );
      },
    },
    ...(estimateOn ? [] : [potentialColumn]),
    {
      key: "value",
      header: t("squad.headers.value"),
      sortKey: "value",
      numeric: true,
      compact: true,
      // #9447: aldrig guld-tal (TASTE P3). CZ$ står kun i sumlinjen (ejer 17/12).
      render: (r) => <span className="text-cz-1 font-semibold">{formatNumber(getRiderMarketValue(r))}</span>,
      summaryKeep: true,
      summary: (rows) => <SumCz line={sumLine}>{formatCz(sumOf(rows.map((r) => getRiderMarketValue(r))))}</SumCz>,
    },
    {
      key: "salary",
      header: t("squad.headers.salary"),
      sortKey: "salary",
      numeric: true,
      compact: true,
      render: (r) => <span className="text-cz-2">{formatNumber(r.salary || 0)}</span>,
      summaryKeep: true,
      summary: (rows) => <SumCz line={sumLine}>{formatCz(sumOf(rows.map((r) => r.salary)))}</SumCz>,
    },
    // #3956: popularitet var kun synlig på markedet/rytterprofilen (#3622) —
    // spillere efterspurgte den på holdoversigten (samme rå riders.popularity-
    // kolonne, samme kompakte visning som RidersPage). fold:true fordi mobil er
    // halvdelen af issuet: uden det kan tallet slet ikke findes på mobil.
    {
      key: "popularity",
      header: <span title={t(reputationOn ? "squad.headers.reputationWordTitle" /* #9447: kun ordet vises */ : "squad.headers.popularityTitle")}>{t(reputationOn ? "squad.headers.reputationLabel" : "squad.headers.popularity")}</span>,
      mobileLabel: t(reputationOn ? "squad.headers.reputationLabel" : "squad.headers.popularity"),
      sortKey: reputationOn ? "reputation" : "popularity",
      numeric: !reputationOn, // ordet står til venstre som anden tekst
      compact: true,
      render: (r) => <span className="group-data-[two-lines=small]/table:text-xs"><ReputationValue rider={r} enabled={reputationOn} t={t} /></span>,
    },
    // #1482: Status — alder + ind-/udgående som skanbare badges.
    // #1531: skade-badge når rytteren er skadet (injured_until i fremtiden).
    // #3097: retireRisk + contractExpiring — SAMME to mekanikker squad-risk-
    // spærren (#2748) tæller som "i risiko" ved et salg (backend/lib/
    // squadRiskGuard.js's isRiderAtRisk), nu synlige HER hvor salg besluttes,
    // ikke kun på auktionskort/rytterprofil. is_academy udelades — guarden
    // tæller kun senior-ryttere (fetchTeamRiskRows filtrerer is_academy=false).
    {
      key: "badges",
      header: t("squad.headers.badges"),
      compact: true,
      render: (r) => (
        <div className={`flex flex-wrap items-center gap-1 ${standard ? "group-data-[two-lines]/table:w-min group-data-[two-lines]/table:min-w-[4.25rem] group-data-[two-lines=tight]/table:min-w-[4.125rem] group-data-[two-lines=small]/table:min-w-[3.875rem] group-data-[two-lines]/table:gap-0.5 group-data-[two-lines]/table:py-1" : ""}`}>
          <RiderBadges badges={[
            isRiderInjured(r.injured_until) && "injured",
            r.is_academy && "academy",
            // #7233 (ejer 20/11): trupmærket efter riders.squad i stedet for et
            // aldersmærke; alderen står i sin egen kolonne. Senior = intet mærke.
            squadBadgeKey(r.squad),
            !r.is_academy && retirementRiskBadgeKey(r, seasonYear),
            !r.is_academy && contractExpiringBadgeKey(r, activeSeasonNumber),
            r._isIncoming && "incoming",
            r._isOutgoing && "outgoing",
          ]} />
          {/* #2183: egen aktiv auktion — badge + højeste bud + tid tilbage, link til auktionen. */}
          {!r._isIncoming && ownAuctions[r.id] && <OwnAuctionBadge auction={ownAuctions[r.id]} />}
          {/* #3810: egen aktiv transferliste-annonce — badge + udbudspris, link til markedet. */}
          {!r._isIncoming && ownTransferListings[r.id] && <OwnTransferListingBadge listing={ownTransferListings[r.id]} />}
          {/* #8153: frigivelsen er bestilt midt i et etapeloeb; han forlader holdet efter sidste etape. */}
          {!r._isIncoming && <LeavingAfterRaceBadge pending={pendingReleases[r.id]} className={standard ? "group-data-[two-lines]/table:whitespace-normal" : ""} />}
        </div>
      ),
    },
    // #1482: Kontraktudløb. #2888 forkortede cellen til "S4" af pladshensyn;
    // #4381 (ejer-issue efter spillerfeedback) omgør det: Akademiet skriver
    // "Until season 4", og de to flader skal formulere det ENS. Nøglen er den
    // samme ordlyd som academy.contractUntil, så begge sider arver én streng.
    {
      key: "contract",
      header: t("squad.headers.contract"),
      sortKey: "contract_end_season",
      compact: true,
      render: (r) => (standard && r.contract_end_season != null && !isContractAwaitingRelease(r.contract_end_season, activeSeasonNumber) ? (
        <span className={`text-cz-2 ${TWO_LINE_TEXT}`}><TwoLines short text={t("squad.headers.contractUntil", { season: r.contract_end_season })} /></span>
      ) : (
        <span className={`text-cz-2 ${WRAP_WHEN_TIGHT} group-data-[two-lines=small]/table:text-xs`}>
          {r.contract_end_season == null ? "—"
            : isContractAwaitingRelease(r.contract_end_season, activeSeasonNumber) ? t("squad.headers.contractExpired") /* #6638 */
            // Brydes kontrakten, bliver sæsonnummeret hos ordet foran ("Til / sæson 7").
            : t("squad.headers.contractUntil", { season: r.contract_end_season }).replace(/ (\S+)$/, "\u00a0$1")}
        </span>
      )),
    },
    {
      key: "action",
      header: t("squad.headers.action"),
      compact: true,
      render: (r) => (!r._isIncoming ? (
        // #5102/D-047: knappen bryder til to linjer paa mobil. Med nowrap er den
        // 107px bred, og saa er der kun 63px tilbage til NAVNET paa 393px —
        // navnet brød midt i et ord. "Navnet er helligt" (ejer 25/7) vinder
        // over knappens een-linjes-form.
        <button onClick={(e) => { e.stopPropagation(); onSelectRider(r); }}
          className={`${standard ? "px-2 group-data-[two-lines]/table:px-1.5 h-[26px] group-data-[two-lines]/table:h-[34px] pointer-coarse:h-11!" : "px-2 sm:px-3 py-1 min-h-[44px] sm:min-h-[30px]"} bg-cz-subtle hover:bg-cz-subtle text-cz-2 hover:text-cz-1 rounded text-xs transition-all border border-cz-border whitespace-normal ${WRAP_WHEN_TIGHT}`}>
          {standard ? <span className={TWO_LINE_TEXT}><TwoLines short text={t("squad.actionButton")} /></span> : t("squad.actionButton")}
        </button>
      ) : null),
    },
  ];

  // Evne-tilstand: navn (sticky) + rating + type + de 15 evner. Med tight-gutteren
  // er det ~830px på desktop → ingen vandret scroll, og typen beholder sin egen
  // kolonne i stedet for at ligge under navnet.
  const abilityModeColumns = [nationColumn, nameColumn, ratingColumn, bestRoleColumn, typeColumn, ...abilityColumns];
  // #9447 (ejer 17/12): Kontrakt og «Sælg / Auktion» skal kunne ses på 1440 px uden vandret rul.
  // Derfor smallere luft på computer, og flaget står ved navnet i stedet for i sin egen
  // kolonne. Evne-tilstanden er uændret; dér kan man sortere efter nation.
  // Telefonen får samme smallere luft, så hele navnet kan stå på én linje.
  const columns = tableMode === "abilities" ? abilityModeColumns
    : isMobile ? overviewColumns.map((col) => (col.sticky || col.fold ? col : { ...col, tight: true }))
    : overviewColumns.filter((col) => col !== nationColumn).map((col) => (OVERVIEW_EDGE_COLUMNS.has(col.key) ? { ...col, compact: true } : { ...col, tight: true }));

  // D-047 (#5102): Mit holds tre standardkolonner paa mobil. Ejer-beslutning
  // #7233 (ejer 24/11): rating, vaerdi og Status i Overblik. Loen kan
  // stadig vaelges i kolonnevaelgeren. Handlingen
  // ("Saelg / Auktion") er eet chip-tryk vaek og ligger desuden paa
  // rytterprofilen, som raekken selv linker til. Akademiet, Stab og Oensken
  // beholder handlingen som deres tredje, fordi den DER er sidens primaere
  // handling. I evne-tilstanden findes hverken vaerdi, loen eller handling, saa
  // dér er de tre OVR + de to foerste evner.
  const mobileDefaults = tableMode === "abilities"
    ? ["rating", ...STATS.slice(0, 2).map((s) => s.key)]
    : ["rating", "value", "badges"];

  // #4628 (audit 2026-09 række #2): kontrol-rækken lå som en LØSREVET række
  // mellem sidehovedet og tabellen — præcis PAGE_TEMPLATES' "no orphan action
  // rows". Kontrollerne styrer kun tabellen, så de flyttes ind i tabellens egen
  // toolbar (inde i hairline-rammen, over kolonne-headeren). De tre hånd-
  // rullede segment-idiomer er samtidig samlet i ÉT: kittets Segmented.
  // #8278 (rettelse 13): toolbaren findes kun, når der er noget i den. Overblik/
  // Evner er flyttet til DataTable's `viewModes` (nedenfor), så på mobil står den
  // i chip-rækken, og en tom toolbar-række på 44 px ville være ren chrome.
  const groupFilterToolbar = squadGroupFilterToolbar(squadFilter, viewRiders);
  /* #1095: segmenteret nuværende/kommende-visning */
  const seasonPicker = hasTransfers && (
    <Segmented
      label={t("squad.view.ariaLabel")}
      value={squadView}
      onChange={(view) => { setSquadView(view); setPickedAction(null); }}
      options={[
        { value: "current", label: t("squad.view.current", { count: currentCount }) },
        { value: "upcoming", label: t("squad.view.upcoming", { count: upcomingCount }) },
      ]}
    />
  );
  const squadToolbar = (groupFilterToolbar || hasTransfers) ? (
    <>
      {/* #1929-redesign: gruppe-filtre — inkludér/ekskludér seniorer og
          akademiryttere uafhængigt. Default begge på = hele holdet vist. Kun
          synligt når holdet har akademiryttere (ellers er der intet at filtrere).
          #3188: "Vis" + de to filter-piller ligger i deres EGEN wrapper, så et
          klik i mellemrummet fanges lokalt i stedet for at boble op til en række
          uden handler (1.306 dead clicks, Clarity 27/7-3/8).
          #5075: markup + state udtrukket, delt med Stats-fanen.
          #5631: Senior / U23 / Junior, se SquadGroupFilter.tsx. */}
      {groupFilterToolbar}
      {seasonPicker}
    </>
  ) : null;

  // #2906 punkt 1: kolonne-tilstand. "Evner" viser alle 15 evner samtidig.
  const squadViewModes = {
    label: t("squad.mode.ariaLabel"),
    value: tableMode,
    onChange: setTableMode,
    options: [
      { value: "overview", label: t("squad.mode.overview") },
      { value: "abilities", label: t("squad.mode.abilities") },
    ],
  };

  // #9329: alle kolonner i én tabel med evnerne sidst. Evner skjuler kun kolonner i
  // visningen, så spillerens gemte rækkefølge er den samme i begge.
  const standardColumns = standard
    ? standardSquadColumns([...overviewColumns, ...abilityColumns], (key) => tRider(`racePreview.derived.${key}`))
    : null;
  const standardViews = {
    ...squadViewModes,
    computer: true,
    options: squadViewModes.options.map((option) => (option.value === "abilities" ? { ...option, hidden: SQUAD_ABILITIES_VIEW_HIDDEN, shown: abilityColumns.filter((c) => standardColumns?.some((s) => s.key === c.key && s.slot === "abilities")).map((c) => c.key) } : option)),
  };
  // Samme knapper som i dag, i tabellens egen titellinje.
  const standardTitleBar = (columnsControl) => (
    <div className="flex items-start gap-x-3 border-b border-cz-border ps-4">
      <div className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2 py-1.5">
        {groupFilterToolbar}
        {seasonPicker}
        <Segmented {...squadViewModes} />
      </div>
      <TableTitleBar page="team" columns={columnsControl} className="shrink-0 border-b-0!" />
    </div>
  );

  const rolesRef = useRolesFit(flagAtName && tableEngine.ready,
    `${i18n.language}|${tableEngine.on}|${estimateOn}|${prognosisOn}|${reputationOn}|${displayRiders.map((r) => r.id).join()}`);

  return (
    <div ref={rolesRef} className="group/squad">
      <SquadActionLine actions={actions} active={activeAction} seasonNumber={activeSeasonNumber} onPick={pickAction} />
      {squadView === "upcoming" && (incomingRiders.length > 0 || outgoingRiders.length > 0) && (
        <p className="text-cz-3 text-xs mb-3">{t("squad.view.upcomingHint")}</p>
      )}

      {riders.length === 0 ? (
        (
          /* #1569: ægte tom trup (ny spiller) — gør blindgyden guidende med en
             primær CTA til markedet, så "hvad gør jeg nu?" har et svar.
             #2849 bølge 1: kanonisk EmptyState — action-slotten har undtagelsesvis
             to knapper (marked + auktioner) i stedet for T2-reglens ÉN, fordi
             begge CTA'er er del af godkendt scope (#1569) og dækkes af den
             colocated emptySquadCta-test. */
          <EmptyState
            icon={<BikeIcon size={26} aria-hidden="true" />}
            title={t("squad.emptyState")}
            description={t("squad.emptyStateBody")}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link to="/riders" className={`${buttonClass({ variant: "primary", size: "sm" })} inline-flex`}>
                  {t("squad.emptyStateCta")}
                </Link>
                <Link to="/auctions" className={`${buttonClass({ variant: "secondary", size: "sm" })} inline-flex`}>
                  {t("squad.emptyStateCtaAuctions")}
                </Link>
              </div>
            }
          />
        )
      ) : (
        /* #2888/#2906: truppen bruger nu den KANONISKE DataTable (T2-recipen) i
           stedet for sin egen kopi af tabel-markuppen. Rækken navigerer stadig
           til rytterprofilen (#1796) — det sker via DataTable's rowProps-hook,
           som blev tilføjet i #2849 bølge 1 og gjorde den gamle "DataTable kan
           ikke udtrykke denne tabel"-begrundelse forældet. Gevinsten er delt
           adfærd: mobil-fold (nation/alder/kontrakt ind i navnecellens
           underlinje), sticky navnekolonne, zone-tints og den nye `dense`-
           rækkehøjde rammer alle T2-tabeller på én gang, ikke kun holdsiden. */
        /* #9074: samme tabel-motor-valg som rytterdatabasen (TanStack bag
           tanstack_table_9074; slukket = den gamle DataTable, uændret).
           Kun Trups rækker venter på motorvalget (højst FLAG_WAIT_CAP_MS uden
           husket svar); siden, de andre faner og værktøjslinjen tegnes straks. */
        <EngineDataTable
          engine={tableEngine}
          label={t("tabs.squad", { count: displayRiders.length })}
          columns={standard ? standardColumns : columns}
          rows={tableEngine.ready ? displayRiders : []}
          rowKey={(r) => r.id}
          mobileDefaults={mobileDefaults}
          dense
          rowZone={(r) => (r._isIncoming ? "success" : r._isOutgoing ? "danger" : null)}
          rowProps={(r) => ({ onClick: () => navigate(`/riders/${r.id}`), className: "cursor-pointer" })}
          sort={sort}
          sortDir={sortDir}
          onSort={handleSort}
          toolbar={squadToolbar}
          viewModes={squadViewModes}
          /* Trup har ryttere, men den valgte visning/filter er tom. #4628:
             tomtilstanden swapper <tbody> i stedet for hele kortet, så
             filter-kontrollerne i toolbaren stadig kan slås fra igen. */
          empty={tableEngine.ready
            ? <EmptyState icon={<BikeIcon size={26} aria-hidden="true" />} title={t("squad.emptyView")} />
            : <SkeletonLines lines={4} />}
          count={t("squad.count", { count: displayRiders.length })}
          /* #9447: summen under sin egen kolonne. Evne-visningen har intet at lægge sammen. */
          summaryLabel={tableMode === "overview" ? t("squad.summary.total", { count: displayRiders.length }) : null}
          standardProps={{
            tableId: "team",
            columnGroups: [{ key: "abilities", label: t("squad.mode.abilities") }],
            views: standardViews,
            titleBar: standardTitleBar,
            twoLinesWhenNarrow: true,
            measureKey: squadView,
          }}
        />
      )}
    </div>
  );
}

const TEAM_TABS = ["squad", "contracts", "development", "stats", "transfers"]; // #6855

export function TeamPage() {
  const { t } = useTranslation("team");
  const { enabled: teamLookEnabled } = useTeamIdentities(); // #5115
  const scouting = useScouting();
  const reputationOn = useRiderReputation();
  // #3071: sæson-referenceår til alders-visning/badges/filtre (se riderAge.js).
  const seasonYear = useActiveSeasonYear();
  // #3097: kontrakt-udløb sammenlignes mod sæson-NUMMERET (contract_end_season
  // er et sæson-nummer, ikke et år) — udledt af seasonYear i stedet for en
  // ekstra fetch (seasonNumberFromReferenceYear er seasonReferenceYear's exakte
  // inverse, se riderAge.js).
  const activeSeasonNumber = seasonNumberFromReferenceYear(seasonYear);
  const [team, setTeam] = useState(null);
  const [riders, setRiders] = useState([]);
  // #6855: fanen står i URL'en (?tab=), så "tilbage" fra en rytter lander på samme fane.
  const [tabParams, setTabParams] = useSearchParams();
  const requestedTab = tabParams.get("tab") ?? "";
  const activeTab = TEAM_TABS.includes(requestedTab) ? requestedTab : "squad";
  const setActiveTab = (key) => setTabParams((prev) => { const next = new URLSearchParams(prev); next.set("tab", key); return next; }, { replace: true });
  // #5075: gruppe-filteret boede tidligere kun i SquadTab — Stats-fanen
  // manglede dermed helt til-/fravalget af akademiryttere. Løftet herop, så
  // Trup- og Stats-fanen deler PRÆCIS samme state i stedet for at hver fane
  // opfinder sin egen variant. Default = alle grupper på.
  // #5631: Senior / U23 / Junior (spillere 24/9), se SquadGroupFilter.tsx.
  const squadFilter = useSquadGroupFilter();
  const [selectedRider, setSelectedRider] = useState(null);
  const [loading, setLoading] = useState(true);
  const [teamUnknown, setTeamUnknown] = useState(false);
  const squadShownRef = useRef(false);
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  // #9074: motoren vælges samtidig med at data hentes (højst 800 ms, ellers den
  // gamle tabel), så Trup aldrig skifter tabel, efter rytterne står på skærmen.
  // #9329: computeren følger tabellens egen kontakt (table_team_9329). Telefonen beholder
  // dagens tabel, også når kontakten er tændt (ejer 23/12).
  const isMobile = useIsMobileViewport();
  const ownTable = useTableEngine("team", { shared: true });
  const phoneTable = useTanstackTableEngine();
  const tableEngine = isMobile ? phoneTable : ownTable;
  const [ddActive, setDdActive] = useState(false);
  // #5748: rytteren "Move squad"-dialogen er åben for (null = lukket).
  const [moveSquadRider, setMoveSquadRider] = useState(null);
  // #2499: værdi-delta pr. rytter (kompakt pil i værdi-kolonnen) — { [riderId]: { windows } }.
  // #2183: egne ryttere der lige nu er under aktiv auktion — { [riderId]: auctionRow }.
  // Genindlæses ved hver loadAll() (dvs. også efter en handling i RiderActionModal
  // starter en ny auktion) + holdes friskt via realtime-subscription nedenfor.
  const [ownAuctions, setOwnAuctions] = useState({});
  // #3810: egne ryttere der lige nu har en aktiv transferliste-annonce —
  // { [riderId]: transferListingRow }. Samme load-mønster som ownAuctions
  // ovenfor (genindlæses ved hver loadAll()), men uden realtime-subscription:
  // asking_price ændrer sig ikke live som et bud, kun via managerens egen
  // handling (som allerede trigger loadAll() via RiderActionModal's onAction).
  const [ownTransferListings, setOwnTransferListings] = useState({});
  // #9492: førende auktioner, der kan tage en seniorplads (leadingSeniorSeats); null = ukendt.
  const [leadingSeats, setLeadingSeats] = useState(/** @type {number | null} */ (null));
  // #8153: ventende frigivelser ("Leaves after {race}"); hentes igen, naar truppen genindlaeses.
  const pendingReleases = usePendingReleases8153(riders);
  // Ref'en holder ID'erne på nuværende (ikke-indgående) egne ryttere, så
  // realtime-callbacket kan filtrere uden at skulle re-subscribe ved hver rytter-ændring.
  const ownRiderIdsRef = useRef(new Set());

  useEffect(() => {
    ownRiderIdsRef.current = new Set(riders.filter(r => !r._isIncoming).map(r => r.id));
  }, [riders]);
  // #2183: realtime — hold auktionens pris/status friske mens manageren står på
  // holdsiden (nyt bud fra en anden manager, eller auktionen afsluttes/annulleres).
  useEffect(() => {
    const channel = supabase.channel("team-own-auctions")
      .on("postgres_changes", { event: "*", schema: "public", table: "auctions" }, payload => {
        const row = payload.eventType === "DELETE" ? payload.old : payload.new;
        if (!row?.rider_id || !ownRiderIdsRef.current.has(row.rider_id)) return;
        const stillActive = payload.eventType !== "DELETE" && ["active", "extended"].includes(payload.new?.status);
        setOwnAuctions(prev => {
          if (!stillActive) {
            if (!(row.rider_id in prev)) return prev;
            const next = { ...prev };
            delete next[row.rider_id];
            return next;
          }
          return { ...prev, [row.rider_id]: { ...prev[row.rider_id], ...payload.new } };
        });
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);
  // #2849 bølge 6: værdi-delta-pilen er fjernet fra truppen efter ejer-feedback,
  // og dermed også dens batch-hentning (POST /api/riders/value-trend) — den kørte
  // ved hvert besøg på holdsiden uden at noget længere brugte svaret.
  // Bevægelsen vises fortsat på rytterprofilens hero, som henter sin egen.

  // #778/#4068: action-modal'en skal vide om Deadline Day er aktiv for at kunne
  // tilbyde flash-auktion (30 min) — samme status-endpoint som RiderStatsPage.
  // Memoized (tomme deps, kun stabile setters) så mount-effekten nedenfor kan
  // liste den korrekt.
  const loadDdStatus = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return; // ingen session — flash-valget forbliver skjult
      // #5089: samme globale svar som RiderStatsPage bruger. Deles nu i stedet
      // for at blive hentet forfra pr. side-mount.
      const data = await sharedRequestCache.get(
        SHARED_KEYS.deadlineDayStatus,
        async () => {
          // catch-ok: bobler ud gennem sharedRequestCache.get() til loadDdStatus'
          // egen try/catch (non-critical: flash-valget forbliver skjult).
          const res = await fetch(`${import.meta.env.VITE_API_URL}/api/deadline-day/status`, { // catch-ok
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (!res.ok) throw new Error("dd_status_failed");
          return res.json();
        },
        SHARED_TTL_MS.deadlineDayStatus,
      );
      setDdActive(data?.active === true);
    } catch { /* non-critical: flash-valget falder bare tilbage til skjult */ }
  }, []);

  // #2183/#4068: henter aktive/forlængede auktioner på de rytter-id'er der lige
  // er hentet i loadAll() — kaldes med et eksplicit id-array (ikke `riders`-state)
  // for at undgå at ramme forrige render's trup. Non-critical: fejl efterlader
  // bare ownAuctions uændret/tom → badget forsvinder i stedet for at crashe siden.
  const loadOwnAuctions = useCallback(async (riderIds) => {
    if (!riderIds.length) { setOwnAuctions({}); return; }
    try {
      const { data, error } = await supabase
        .from("auctions")
        .select("id, rider_id, current_price, calculated_end, status, is_flash")
        .in("rider_id", riderIds)
        .in("status", ["active", "extended"]);
      if (error) return;
      setOwnAuctions(Object.fromEntries((data || []).map(a => [a.rider_id, a])));
    } catch {
      // non-critical — badget falder bare væk
    }
  }, []);

  // #3810/#4068: aktive transferliste-annoncer for holdets EGNE ryttere ("open"
  // eller "negotiating" — samme aktiv-definition som POST /api/transfers' #247-
  // tjek for "allerede listet"). transfer_listings er offentligt læsbar (RLS
  // "Public read", database/schema.sql) — samme direkte klient-forespørgsel som
  // loadOwnAuctions ovenfor, ingen ny endpoint nødvendig.
  const loadOwnTransferListings = useCallback(async (riderIds) => {
    if (!riderIds.length) { setOwnTransferListings({}); return; }
    try {
      const { data, error } = await supabase
        .from("transfer_listings")
        .select("id, rider_id, asking_price, status")
        .in("rider_id", riderIds)
        .in("status", ["open", "negotiating"]);
      if (error) return;
      setOwnTransferListings(Object.fromEntries((data || []).map(l => [l.rider_id, l])));
    } catch {
      // non-critical — badget falder bare væk
    }
  }, []);

  // #4068: loadAll memoized — deps er de to loadere den kalder (selv memoized
  // ovenfor med tomme deps, altså i praksis stabile), så identiteten er stabil
  // på tværs af renders og mount-effekten nedenfor kan liste den korrekt.
  // #6855: { silent: true } genindlæser uden PageLoader, så en åben fane (Kontrakter)
  // ikke afmonteres og mister sin kvittering eller advarsel.
  // #9021: { first: true } er sidens egen første indlæsning, der må dele rammens opslag af holdet.
  const loadAll = useCallback(async (/** @type {{ silent?: boolean, first?: boolean } | undefined} */ opts = undefined) => {
    if (opts?.silent !== true) setLoading(true);
    // #9021: sessionen ligger i browseren; et opslag på serveren kostede en hel ventetid.
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    // #1792: udløbet/ugyldig session → user=null. Er login væk, går siden til login. Kan holdet bare
    // ikke læses lige nu, siger siden det i stedet for at vise en tom trup.
    // En trup, der allerede vises, bliver stående.
    const failed = () => { if (!squadShownRef.current) setTeamUnknown(true); setLoading(false); };
    if (!user) await leaveIfSessionLost(() => mountedRef.current);
    const answer = user && await readViewerTeam(user.id, { join: opts?.first === true })
      .then((found) => ({ found }), (error) => { console.error("TeamPage team read failed", error); return null; });
    if (!answer) { failed(); return; }
    setTeamUnknown(false);
    const myTeam = answer.found;
    if (!myTeam) { setLoading(false); return; }
    setTeam(myTeam);

    // #9492: buddene læses FØR truppen. Backenden flytter rytteren, før den lukker
    // auktionen (auctionFinalization.js), så en auktion, der lukker imellem de to opslag,
    // tælles mindst én gang: højst for få ledige pladser, aldrig for mange. Svarer
    // opslaget ikke inden loftet, nævnes ledige pladser ikke, for et senere svar kunne
    // være læst efter truppen.
    let leadingTimer;
    const leadingSeatsNow = await Promise.race([
      fetchLeadingSeats(myTeam.id),
      new Promise(resolve => { leadingTimer = setTimeout(() => resolve(null), OWN_LISTINGS_FIRST_WAIT_MS); }),
    ]);
    clearTimeout(leadingTimer);

    // #2748: pensionerede ryttere vises ikke i truppen — de frigives ved
    // sæsonskiftet (retirementRelease.js) og kan hverken køre løb eller sælges.
    // Uden filteret ville de stå i listen og tælle med i trup-/løn-/værditotalerne
    // i vinduet mellem pensionering og frigivelse.
    // #5742: squad med i begge SELECT'er nedenfor — DEL B's U23/junior-optælling
    // tæller direkte på kolonnen (samme SSOT som U23-/juniorsiderne, #5688).
    const [ridersRes, pendingRes] = await Promise.all([
      supabase.from("riders")
        .select(`id, firstname, lastname, birthdate, market_value, salary, prize_earnings_bonus, current_production_value, is_u25, is_academy, squad, base_value, pending_team_id, nationality_code, primary_type, secondary_type, contract_end_season, popularity, reputation, ${ABILITY_SELECT}, ${CONDITION_SELECT}`)
        .eq("team_id", myTeam.id)
        .eq("is_retired", false)
        .order("market_value", { ascending: false }),
      supabase.from("riders")
        .select(`id, firstname, lastname, birthdate, market_value, salary, prize_earnings_bonus, current_production_value, is_u25, is_academy, squad, base_value, pending_team_id, nationality_code, primary_type, secondary_type, contract_end_season, popularity, reputation, ${ABILITY_SELECT}, ${CONDITION_SELECT}`)
        .eq("pending_team_id", myTeam.id)
        .eq("is_retired", false)
        .order("market_value", { ascending: false }),
    ]);

    if (ridersRes.error) { console.error("TeamPage riders read failed", ridersRes.error); failed(); return; }

    // #1529: evnerne kommer som joinet rider_derived_abilities-embed; flattenAbilities
    // løfter rider.climbing osv. op på rytter-objektet så render/sort virker uændret.
    // #1531: flattenCondition løfter rider_condition.injured_until op til skade-badget.
    const currentRiders = (ridersRes.data || []).map(r => ({
      ...flattenCondition(flattenAbilities(r)),
      _isOutgoing:  r.pending_team_id && r.pending_team_id !== myTeam.id,
    }));
    const incomingRiders = (pendingRes.data || []).map(r => ({ ...flattenCondition(flattenAbilities(r)), _isIncoming: true }));

    // #9156: auktions-linjen ("N of your riders are on auction") står OVER
    // fanerne og trup-tabellen. Kom den først efter siden var vist, skubbede den
    // faner og tabel 56 px ned (CLS målt 0,010 desktop / 0,020 telefon). Siden
    // vises derfor først, når begge opslag er svaret; de fejler stille selv.
    const riderIds = currentRiders.map(r => r.id);
    // Realtime-auktioner, der lander under ventetiden, skal allerede kende disse ryttere.
    ownRiderIdsRef.current = new Set(riderIds);
    // Loft: et opslag der aldrig svarer må ikke holde truppen tilbage.
    let capTimer;
    const cap = new Promise(resolve => { capTimer = setTimeout(resolve, OWN_LISTINGS_FIRST_WAIT_MS); });
    await Promise.race([Promise.all([loadOwnAuctions(riderIds), loadOwnTransferListings(riderIds)]), cap]);
    clearTimeout(capTimer);
    setLeadingSeats(leadingSeatsNow);
    setRiders([...currentRiders, ...incomingRiders]);
    squadShownRef.current = true;
    setLoading(false);
  }, [loadOwnAuctions, loadOwnTransferListings]);

  useEffect(() => { loadAll({ first: true }); loadDdStatus(); }, [loadAll, loadDdStatus]);

  const currentRiders = riders.filter(r => !r._isIncoming);
  // #1886: kun senior-ryttere tæller mod truploftet. Tallet står i fanen ("25/30", #9447),
  // ungdomsrytterne i tabellens gruppefilter og ind-/udgående i dens visningsvælger.
  const seniorCount  = currentRiders.filter(countsTowardCap).length;
  const squadCap     = getSquadLimits(team?.division).max;
  const clubCount    = clubRiderCount(riders); // #9366

  if (loading) return (
    <PageLoader />
  );
  if (teamUnknown) return <TeamUnknown />;

  const tabs = [
    // #9447 (ejer 17/12, valg 3b): antallet mod truploftet, rødt når holdet er over det.
    {
      key: "squad",
      label: (
        <>
          {t("tabs.squadName")}{" "}
          <span className={`ms-0.5 font-data text-[13px] tabular-nums ${seniorCount > squadCap ? "text-cz-danger" : "text-cz-3"}`} title={t("page.seniorCapTooltip", { cap: squadCap })}>
            {`${seniorCount}/${squadCap}`}
          </span>
        </>
      ),
    },
    { key: "contracts", label: t("tabs.contracts") }, // #6855
    // #3979 (ejer-beslutning 19/8, "Begge, A foerst" superseded samme
    // eftermiddag af "bundles med #3798"): sorterbar udviklings-status-tabel
    // ved siden af Squad — samme trup, ny visning (rating/prognose/loft).
    { key: "development", label: t("tabs.development") },
    { key: "stats", label: t("tabs.stats") },
    { key: "transfers", label: t("tabs.transfers") },
  ];

  return (
    // #2849 bølge 1: T2 wide-data-container (docs/design/PAGE_TEMPLATES.md) —
    // afløser #1186's ad hoc max-w-full; trup-tabellens 15 evne-kolonner har
    // stadig brug for bredden, nu inden for den kanoniske 1600px-cap.
    <div className="max-w-[1600px] mx-auto">
      <PageHeader
        // #3188: holdnavnet var ren tekst (h1, ingen hover/cursor-affordance) og
        // alligevel appens højeste dead-click-mål (Clarity: "Team Hansen Pro
        // CyclingMa..." 2052 dead clicks 27/7-3/8). Der er allerede en offentlig
        // holdprofil på /teams/:id med tre faner (Resultater/Palmarès/Klub) der
        // IKKE findes her på /team — så et rigtigt link er billigt og nyttigt,
        // ikke bare en affordance at fjerne. Samme <TeamLink>-mønster som
        // RiderProfileHero (#3068/#2227).
        title={team?.id
          ? <TeamLink id={team.id} className="hover:text-cz-accent-t transition-colors [overflow-wrap:anywhere]">{team.name || t("page.fallbackTitle")}</TeamLink>
          : (team?.name || t("page.fallbackTitle"))}
        // #9447: divisionen flyttede herop, da rækken med store tal udgik. Saldoen står kun i menuen.
        subtitle={[
          team?.manager_name && t("page.managerLabel", { name: team.manager_name }),
          team?.division && t("manager.division", { n: team.division }),
          team && t("page.clubCount", { count: clubCount, cap: CLUB_RIDER_CAP }),
        ].filter(Boolean).join(" · ") || undefined}
        // #5115: only while the page behind it is open for this player. The taller title row takes its 14 px
        // from the space around it, so the squad stands where it did, also if the button arrives late.
        // On a phone the button is a jersey alone, so a long team name keeps its one line.
        actionsInTitleRow={teamLookEnabled}
        className={teamLookEnabled ? "-mt-[7px] !mb-[17px]" : ""}
        actions={team && teamLookEnabled && (
          <Link to="/team/look" aria-label={t("page.look")} className={`${buttonClass({ variant: "secondary", size: "sm" })} no-underline max-sm:w-11 max-sm:!px-0`}>
            <JerseyIcon size={20} aria-hidden="true" className="sm:hidden" />
            <span className="max-sm:hidden">{t("page.look")}</span>
          </Link>
        )}
      />
      {/* #2183: egne ryttere på auktion skal stadig kunne ses uden at gå til
          /auctions. #8278 (rettelse 8): men som én stille linje, ikke et guld-
          banner øverst (PAGE_TEMPLATES "No banners at the top", #8070; guld er
          rationeret, P3). Linjen er en 44 px-trykflade (P16). */}
      {Object.keys(ownAuctions).length > 0 && (
        <Link
          to="/auctions?tab=my-situation"
          className="-mt-2 mb-5 flex min-h-11 items-center justify-between gap-3 border-b border-cz-border text-sm text-cz-2 hover:text-cz-1 transition-colors"
        >
          <span>{t("page.ownAuctionsLine", { count: Object.keys(ownAuctions).length })}</span>
          <ChevronRightIcon size={14} aria-hidden="true" />
        </Link>
      )}

      {/* #4628 (audit 2026-09 række #2): fanerne var tegnet som fire kantede
          knapper. PAGE_TEMPLATES er utvetydig — "Tabs are underline-tabs, never
          buttons ... never hand-roll a tab row". Kittets Tabs ejer også
          role="tablist", roving tabindex og Left/Right/Home/End (#4625), som
          den håndrullede række manglede. #3188's dead-click-læring (den aktive
          fane må ikke se klikbar ud) lever videre i Tab: den aktive knap har
          aria-selected og skifter ikke state ved et gentaget klik. */}
      <Tabs value={activeTab} onChange={setActiveTab} className="mb-3.5 sm:mb-4">
        <TabList label={t("tabs.ariaLabel")}>
          {tabs.map(tab => (
            <Tab key={tab.key} value={tab.key}>{tab.label}</Tab>
          ))}
        </TabList>
      </Tabs>

      {activeTab === "squad" && (
        <SquadTab tableEngine={tableEngine} riders={riders} scouting={scouting} onSelectRider={setSelectedRider} ownAuctions={ownAuctions} ownTransferListings={ownTransferListings} pendingReleases={pendingReleases} seasonYear={seasonYear} activeSeasonNumber={activeSeasonNumber} squadCap={squadCap} leadingSeats={leadingSeats}
          squadFilter={squadFilter} reputationOn={reputationOn} />
      )}
      {activeTab === "contracts" && (
        <ContractsTab riders={currentRiders} scouting={scouting} seasonYear={seasonYear} onChanged={() => loadAll({ silent: true })} />
      )}
      {activeTab === "development" && (
        <TeamDevelopmentTab riders={currentRiders} scouting={scouting} seasonYear={seasonYear} />
      )}
      {activeTab === "stats" && (
        // #5075: samme gruppe-filter-state som Trup-fanen ovenfor —
        // Statistik-fanen har ingen sum-/gennemsnitslinjer i dag, men rækkerne
        // filtreres på nøjagtig den samme delte state, så den viste liste
        // matcher Trup-fanens til-/fravalg.
        <TeamStatsTab riders={currentRiders}
          squadFilter={squadFilter} />
      )}
      {activeTab === "transfers" && team?.id && (
        <TeamTransferHistoryTab teamId={team.id} />
      )}

      {selectedRider && (
        <RiderActionModal rider={selectedRider} team={team} scouting={scouting} onClose={() => setSelectedRider(null)} onAction={loadAll} onMoveSquad={setMoveSquadRider} ddActive={ddActive} seasonYear={seasonYear} />
      )}

      {/* #5748: "Move squad" — SAMME dialog som rytterprofilen (MoveSquadDialog:
          tre trupper, pladser, løn/løb for det valgte mål via backendens quote,
          flytning via POST /api/riders/:id/squad). En afvisning vises i selve
          dialogen; en gennemført flytning lukker den og genindlæser truppen. */}
      {moveSquadRider && (
        <MoveSquadDialog
          rider={moveSquadRider}
          seasonYear={seasonYear}
          onClose={() => setMoveSquadRider(null)}
          onMoved={() => { setMoveSquadRider(null); loadAll(); }}
        />
      )}
    </div>
  );
}

export default TeamPage;
