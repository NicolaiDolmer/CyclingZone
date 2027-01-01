import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Link, useLocation, useNavigationType, useSearchParams, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase } from "../lib/supabase";
import { formatNumber } from "../lib/intl";
import LockedSaleEscrows, { LockedSalesLine } from "../components/finance/LockedSaleEscrows.tsx"; // #6181
import { renderBackendMessage } from "../lib/backendMessage";
import { resolveLegacyFinanceMessage } from "../lib/legacyFinanceMessage";
import I18nReadyGate from "../components/I18nReadyGate.jsx";
import FinanceForecastCard from "../components/FinanceForecastCard";
import SeasonFinanceReportPanel from "../components/SeasonFinanceReportPanel";
import SponsorFinanceSummary from "../components/SponsorFinanceSummary.tsx";
import OnboardingTour from "../components/OnboardingTour";
import { LoanConfirmModal } from "../components/LoanConfirmModal";
import { startTour } from "../lib/onboardingTour";
import { logEvent } from "../lib/logEvent";
import { maxLoanNow } from "../lib/financeTelemetry.ts";
import {
  trackFinanceColumnToggled, trackFinanceForecastViewed, trackFinanceHistoryCategory, trackFinanceHistorySeason,
  trackFinanceHorizonChanged, trackFinanceLoanConfirmed, trackFinanceLoanStarted, trackFinanceTabOpened,
  trackFinanceTourFinished, trackFinanceTourStarted, trackFinanceViewed,
} from "../lib/financeEvents.ts";
import { FINANCE_CATEGORIES, buildCategoryOrFilter } from "../lib/financeCategories";
import { computeLoanRiskSummary } from "../lib/loanRisk";
import { computeReservedBalance } from "../lib/availableBalance";
import { useTableSort } from "../lib/useTableSort.js";
import SortableTh from "../components/ui/SortableTh.jsx";
import { useBlockedAction } from "../lib/useBlockedAction.js";
import { apiFetch } from "../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { leaveIfSessionLost } from "../lib/lostSession.ts";
import {
  AmountInput, Tabs, TabList, Tab, TabPanel,
  Card, Button, ErrorState, Select, ProgressMeter, PageLoader, BlockedNote,
  ChevronRightIcon, XIcon, PageHeader, DataTable, BookOpenIcon,
} from "../components/ui";
import { controlClass } from "../components/ui/fieldStyles.js";

const API = import.meta.env.VITE_API_URL;

// #3012: egen komponent (ikke inline i .map()) fordi useBlockedAction er et
// hook — kan ikke kaldes betinget/per-iteration inde i en liste uden at bryde
// rules-of-hooks. Hvert lån får sin egen instans, så hver knap har sin egen
// reasonId/pulseKey.
function RepayButton({ maxRepay, onStart, t }) {
  const blocked = maxRepay <= 0;
  const block = useBlockedAction(blocked ? t("loans.active.startRepayBlocked") : null);
  return (
    <div className="flex flex-col items-stretch gap-1">
      <Button
        variant="secondary" size="sm" fullWidth
        iconRight={<ChevronRightIcon size={14} aria-hidden="true" />}
        {...block.blockedProps}
        onClick={block.guard(onStart)}
      >
        {t("loans.active.startRepay")}
      </Button>
      {block.blocked && (
        <BlockedNote id={block.reasonId} pulseKey={block.pulseKey} className="text-3xs text-center">
          {block.reason}
        </BlockedNote>
      )}
    </div>
  );
}

// ?tab=-mønster for fanerne (#986). #7033: sæsonskifte-fanen er fjernet.
const FINANCE_TABS = ["overview", "loans", "sponsors", "history"];
// #2306: sentinel-værdi for "ingen sæson valgt" i Historik-fanens sæsonvælger —
// viser al historik uafhængig af sæson (default), i modsætning til `null`
// (loading-tilstand før sæsonlisten er hentet).
const ALL_SEASONS = "all";
const TX_PAGE_SIZE = 30;

// #3808: Løbspræmier-kortet (Overblik-fanen) manglede eksplicit sortering —
// backend leverede rows i beløbs-orden, ikke dato-orden, hvilket modsagde
// Historik-fanens dato-sortering (samme data, to modstridende ordener).
// Kanonisk sort-mønster (useTableSort/SortableTh, #1755/#2290): default
// nyeste-først, begge kolonner klik-sorterbare.
const PRIZE_SORT_DESC_FIRST_KEYS = new Set(["date", "amount"]);
const PRIZE_SORT_ACCESSORS = {
  date: (tx) => (tx.created_at ? new Date(tx.created_at).getTime() : null),
  amount: (tx) => (typeof tx.amount === "number" ? tx.amount : null),
};

function useTimeAgo(t) {
  return (d) => {
    if (!d) return t("timeAgo.unknown");
    const diff = new Date() - new Date(d);
    const m = Math.floor(diff / 60000);
    const h = Math.floor(diff / 3600000);
    const day = Math.floor(diff / 86400000);
    if (m < 1) return t("timeAgo.now");
    if (m < 60) return t("timeAgo.minutes", { m });
    if (h < 24) return t("timeAgo.hours", { h });
    return t("timeAgo.days", { d: day });
  };
}

export default function FinancePage() {
  const { t } = useTranslation("finance");
  // #666: tx.metadata.{code,params} renderes via backendMessages-namespace.
  const { t: tBackend } = useTranslation("backendMessages");
  const timeAgo = useTimeAgo(t);
  const navigate = useNavigate();

  // #986: faner (Overblik/Lån/Historik) synkroniseret til ?tab= så dyb-links
  // og repointede sæsonrapport-knapper lander rigtigt.
  const [searchParams, setSearchParams] = useSearchParams();
  // #7928 (F19): `?tab=sponsor` (ental) er en naturlig stavefejl i links og
  // åbnede overblikket i stedet for Sponsor-fanen.
  const rawTab = searchParams.get("tab") === "sponsor" ? "sponsors" : searchParams.get("tab");
  const activeTab = FINANCE_TABS.includes(rawTab) ? rawTab : "overview";
  const setTab = (tab) =>
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("tab", tab);
      return p;
    }, { replace: true });

  // #4025: åbningen tælles én gang pr. besøg, med den fane og det sted den begyndte.
  const { state: entryState } = useLocation();
  const navigationType = useNavigationType();
  const viewLoggedRef = useRef(false);
  useEffect(() => {
    if (viewLoggedRef.current) return;
    viewLoggedRef.current = true;
    trackFinanceViewed(activeTab, entryState, navigationType);
  }, [activeTab, entryState, navigationType]);

  // Kun spillerens egne faneklik; sidens egne skift (rundvisningen) bruger setTab.
  function openTab(tab) {
    if (tab !== activeTab) trackFinanceTabOpened(tab);
    setTab(tab);
  }

  const [loanData, setLoanData] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [team, setTeam] = useState(null);
  // #2305: sæson-scoped præmie-resumé, server-beregnet via finance-report.
  const [prizeSummary, setPrizeSummary] = useState({ seasonNumber: null, total: 0, raceCount: 0, allTimeTotal: 0, rows: [] });
  const [reservedBalance, setReservedBalance] = useState(0);
  const [forecast, setForecast] = useState(null);
  const [forecastLoading, setForecastLoading] = useState(true);
  const [seasonsAhead, setSeasonsAhead] = useState(1);
  // #4011: sæsonskifte-opgørelsen (S2/S3-opstilling) til forecast-kortet.
  const [seasonSwitch, setSeasonSwitch] = useState(null);

  // Onboarding v2 Slice 3 — tour-trin på /finance. #8069 T07: aktiveres fra
  // sidehovedets "Vis mig rundt" (første-besøgs-kortet over indholdet er væk, TASTE
  // F3: tip bor i rundvisningen); kortets løn- og lån-forklaring er to trin her. #986: tour peger nu på Overblik-fanens elementer
  // (balance-grid + gældsloft); transaktionshistorik flyttede til Historik-fanen.
  const tourSteps = useMemo(() => [
    {
      target: "[data-tour='finance-balance']",
      title: t("tour.balance.title"),
      body: t("tour.balance.body"),
    },
    {
      target: "[data-tour='finance-debt-ceiling']",
      title: t("tour.debtCeiling.title"),
      body: t("tour.debtCeiling.body"),
    },
    {
      target: "[data-tour='finance-balance']",
      title: t("hint.salary.title"),
      body: t("hint.salary.body"),
    },
    {
      target: "[data-tour='finance-tabs']",
      title: t("hint.loans.title"),
      body: t("hint.loans.body"),
    },
  ], [t]);

  useEffect(() => {
    if (!forecastLoading && forecast) logEvent("feature_finance_forecast_card_viewed");
  }, [forecastLoading, forecast]);

  // #4025: eventet ovenfor fyrer ved hver hentning (også ved ny horisont). Dette
  // tæller besøg, hvor kortet blev vist.
  const forecastViewLoggedRef = useRef(false);
  useEffect(() => {
    if (forecastViewLoggedRef.current || forecastLoading || !forecast || activeTab !== "overview") return;
    forecastViewLoggedRef.current = true;
    trackFinanceForecastViewed();
  }, [forecastLoading, forecast, activeTab]);

  async function refetchForecast(nextSeasonsAhead) {
    setForecastLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(
        `${API}/api/me/finance-forecast?seasonsAhead=${nextSeasonsAhead}`,
        { headers: { Authorization: `Bearer ${session.access_token}` } },
      );
      if (res.ok) {
        setForecast(res.data);
      }
    } finally {
      setForecastLoading(false);
    }
  }
  const [seasons, setSeasons] = useState([]);
  // #986/#2306: fælles sæson-vælger for Historik-fanen — styrer BÅDE
  // rapport-panelet OG transaktionslisten (issue #2306: vælgeren filtrerede
  // tidligere kun rapport-panelet, hvilket var forvirrende). Default = ALL_SEASONS
  // ("Alle") så listen viser al historik; rapport-panelet kræver en konkret
  // sæson og skjules når "Alle" er valgt.
  const [historySeasonId, setHistorySeasonId] = useState(ALL_SEASONS);
  // #2306: kategori-filter + range-based pagination for transaktionslisten.
  const [txCategory, setTxCategory] = useState("all");
  const [txPage, setTxPage] = useState(0);
  const [txHasMore, setTxHasMore] = useState(true);
  const [txLoadingMore, setTxLoadingMore] = useState(false);
  const [txError, setTxError] = useState(false);
  const [loading, setLoading] = useState(true);
  // #1350: terminal error-state for initial load — uden den kunne en rejected
  // request efterlade en permanent spinner. Settle altid loading i finally.
  const [loadError, setLoadError] = useState(false);
  const financesShownRef = useRef(false);
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [msg, setMsg] = useState({ text: "", type: "" });

  // Optag lån
  // #3495: loanAmount/repayAmount er number|null (parsed via AmountInput) —
  // var tidligere en rå streng parseInt'et flere steder, samme faktor-1000-
  // risiko som transferlistens pris-felt.
  const [loanType, setLoanType] = useState("short");
  const [loanAmount, setLoanAmount] = useState(null);
  const [takingLoan, setTakingLoan] = useState(false);
  // #2815: bekræftelses-dialog vist FØR submit når lånet ville skubbe total
  // gæld til ≥50% af divisionens loft (computeLoanRiskSummary) — se
  // lib/loanRisk.js for begrundelsen. Rent friktion+oplysning: blokerer intet
  // den samme POST ikke allerede ville acceptere, gælder ALLE hold ens.
  const [showLoanConfirm, setShowLoanConfirm] = useState(false);

  // Betal lån
  const [repayId, setRepayId] = useState(null);
  const [repayAmount, setRepayAmount] = useState(null);
  const [repaying, setRepaying] = useState(false);

  // #8069 T07: rundvisningen startes fra sidehovedet (ikke et kort over indholdet).
  // Codex-review #8315: turens trin peger paa Overblik-fanens elementer, og
  // TabPanel afmonterer inaktive faner. Skift derfor til Overblik foerst, saa
  // "Vis mig rundt" virker fra alle faner.
  function handleStartTour() {
    if (activeTab !== "overview") setTab("overview");
    startTour("finance");
    trackFinanceTourStarted();
  }

  // #4025: ét lån tælles som begyndt, første gang der står et beløb.
  const loanStartedRef = useRef(false);
  function changeLoanAmount(value) {
    if (value != null && !loanStartedRef.current) {
      loanStartedRef.current = true;
      trackFinanceLoanStarted(loanType);
    }
    setLoanAmount(value);
  }

  // #4068: loadAll er memoized (useCallback) så mount-effekten kan liste den
  // korrekt i sit dependency-array uden at ændre kald-hyppigheden. ?season=
  // læses via en ref (opdateret hver render) i stedet for direkte fra
  // `searchParams`, så loadAll's identitet IKKE ændrer sig — og dermed ikke
  // re-trigger mount-effekten — hver gang URL'en ændrer sig (fx fane-skift).
  const searchParamsRef = useRef(searchParams);
  useEffect(() => { searchParamsRef.current = searchParams; });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null. Er login væk, går siden til login; kan det bare
    // ikke fornyes lige nu, siger siden det i stedet for at vise 0 CZ$.
    // Tal, der allerede vises, bliver stående.
    if (!user) await leaveIfSessionLost(() => mountedRef.current);
    if (!user && financesShownRef.current) return;
    if (!user) throw new Error("no session");
    const { data: teamData, error: teamError } = await supabase.from("teams")
      .select("id, name, balance, division").eq("user_id", user.id).maybeSingle();
    if (teamError && financesShownRef.current) return;
    if (teamError) throw teamError;
    if (!teamData) { return; }
    setTeam(teamData);

    const { data: { session } } = await supabase.auth.getSession();
    const authHeaders = { Authorization: `Bearer ${session.access_token}` };
    const [loanRes, forecastRes, seasonSwitchRes, leadingRes, proxiesRes, seasonsRes] = await Promise.all([
      apiFetch(`${API}/api/finance/loans`, { headers: authHeaders }),
      apiFetch(`${API}/api/me/finance-forecast`, { headers: authHeaders }),
      // #4011: S2/S3-opgørelsen — kilde til forecast-kortets
      // to-kolonne-visning (Overblik).
      apiFetch(`${API}/api/finance/season-switch-preview`, { headers: authHeaders }),
      // #44: hent leading auktioner + proxies så vi kan vise reserveret balance
      supabase.from("auctions")
        .select("id, current_price")
        .in("status", ["active", "extended"])
        .eq("current_bidder_id", teamData.id),
      supabase.from("auction_proxy_bids")
        .select("auction_id, max_amount, auction:auction_id(status)")
        .eq("team_id", teamData.id),
      // #986: alle holdets sæsoner til Historik-fanens sæsonvælger (erstatter det
      // tidligere statiske "aktiv sæson"-opslag til sæsonrapport-linket).
      // #2763: sæson 0 (bogførings-sæson, 0 løb) filtreres ud — samme diskriminator
      // som #2600 (.gt("number", 0)).
      supabase.from("seasons").select("id, number, status").gt("number", 0).order("number", { ascending: false }),
    ]);

    const allSeasons = seasonsRes.data || [];
    setSeasons(allSeasons);
    const active = allSeasons.find((s) => s.status === "active");
    // Default Historik-sæson: behold eksisterende valg (loadAll kaldes igen efter
    // lån-handlinger), ellers ?season= hvis gyldig, ellers ALL_SEASONS (#2306:
    // "Alle" er default så transaktionslisten viser alt uden en ekstra klik).
    const seasonParam = searchParamsRef.current.get("season");
    setHistorySeasonId((prev) =>
      (prev && prev !== ALL_SEASONS ? prev : null)
        || (seasonParam && allSeasons.some((s) => s.id === seasonParam) ? seasonParam : null)
        || ALL_SEASONS,
    );

    // #5242: apiFetch kaster ikke laengere ved en transportfejl (#5322); disse
    // tre GET-kald blev FOER kastet videre til den ydre catch (setLoadError(true),
    // fuld side-fejl med retry) — grenen genindfoeres eksplicit, ellers ville en
    // offline-tilstand nu bare rendere en tavst tom side i stedet.
    if (loanRes.networkError || forecastRes.networkError || seasonSwitchRes.networkError) {
      throw new Error("network");
    }
    if (loanRes.ok) setLoanData(loanRes.data);
    if (forecastRes.ok) {
      setForecast(forecastRes.data);
    } else {
      setForecast(null);
    }
    if (seasonSwitchRes.ok) {
      setSeasonSwitch(seasonSwitchRes.data);
    } else {
      setSeasonSwitch(null);
    }
    // #44/#3508: worst-case commitment = MAX(current_price, my_proxy_max) for
    // leading + my_proxy_max for ikke-leading auktioner. Delt med Dashboard-
    // headeren via lib/availableBalance.js så tallene aldrig kan drifte.
    setReservedBalance(computeReservedBalance(leadingRes.data, proxiesRes.data));

    // #2305: præmie-kortet er sæson-scoped og server-beregnet. Genbruger
    // finance-report-endpointets prizes-blok (season-sum + antal løb + all-time)
    // i stedet for den tidligere ubegrænsede klient-side prize-query.
    const prizeSeason = active || allSeasons[0] || null;
    if (prizeSeason) {
      const reportRes = await apiFetch(
        `${API}/api/teams/${teamData.id}/finance-report?seasonId=${prizeSeason.id}`,
        { headers: authHeaders },
      );
      // #5242: !reportRes.ok daekker allerede networkError (apiFetch saetter
      // ok:false ogsaa ved transportfejl), saa dette konvergerer uaendret med
      // den tidligere kastede fejl der ramte den ydre catch.
      if (!reportRes.ok) {
        setLoadError(true);
        return;
      }
      const report = reportRes.data;
      const prizes = report.prizes || { season_total: 0, race_count: 0, all_time_total: 0, rows: [] };
      setPrizeSummary({
        seasonNumber: prizeSeason.number,
        total: prizes.season_total || 0,
        raceCount: prizes.race_count || 0,
        allTimeTotal: prizes.all_time_total || 0,
        rows: prizes.rows || [],
      });
    }
    financesShownRef.current = true;
    } catch (e) {
      // #1350: rejected request (netværk/auth) — vis retry-bar fejl i stedet for
      // at lade spinneren hænge for evigt.
      console.error("FinancePage loadAll failed", e);
      setLoadError(true);
    } finally {
      setForecastLoading(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  // #2306: transaktionslistens fetch er adskilt fra loadAll så sæson-/kategori-
  // filter + "vis flere"-pagination kan genkøre uden at re-hente hele resten af
  // Finance-siden (lån, forecast, præmie-kort m.v.).
  // #4448: memoized af samme grund som loadAll ovenfor — effekten nedenfor kan
  // nu liste fetchTxPage i sit dependency-array, så ESLint selv holder øje med
  // at filtrene er komplette (før var reglen slået fra her).
  //
  // teamId hives ud som en selvstændig værdi, så dependency'en er id-STRENGEN og
  // ikke hele `team`-objektet: et reload (retry) laver et nyt objekt med samme
  // id, og en objekt-dependency ville dermed give en ekstra transaktions-fetch
  // som den håndholdte `[team?.id, ...]` ikke gav. React Compiler afviser
  // `team?.id` direkte i arrayet, men en udtrukket const er den er tilfreds med.
  const teamId = team?.id;
  const fetchTxPage = useCallback(async (page, append) => {
    if (!teamId) return;
    if (append) setTxLoadingMore(true);
    try {
      let query = supabase.from("finance_transactions").select("*")
        .eq("team_id", teamId);
      if (historySeasonId && historySeasonId !== ALL_SEASONS) query = query.eq("season_id", historySeasonId);
      if (txCategory !== "all") {
        const orFilter = buildCategoryOrFilter(txCategory);
        if (orFilter) query = query.or(orFilter);
      }
      const from = page * TX_PAGE_SIZE;
      const to = from + TX_PAGE_SIZE - 1;
      const { data, error } = await query
        .order("created_at", { ascending: false })
        .range(from, to);
      // #1350-mønster: en Supabase-fejl returnerer { data: null, error } i
      // stedet for at reject — behandl som (retry-bar) fejl, aldrig tavst [].
      if (error) throw error;
      const rows = data || [];
      setTransactions((prev) => (append ? [...prev, ...rows] : rows));
      setTxHasMore(rows.length === TX_PAGE_SIZE);
      setTxError(false);
      setTxPage(page);
    } catch (e) {
      console.error("FinancePage fetchTxPage failed", e);
      setTxError(true);
    } finally {
      if (append) setTxLoadingMore(false);
    }
  }, [teamId, historySeasonId, txCategory]);

  // Nulstil til side 0 når team er klar, eller sæson-/kategori-filteret ændres.
  useEffect(() => {
    if (!teamId) return;
    fetchTxPage(0, false);
  }, [fetchTxPage, teamId]);

  function loadMoreTransactions() {
    fetchTxPage(txPage + 1, true);
  }

  // #3808: sorterbare kolonner på Løbspræmier-kortet, default nyeste først —
  // hook FØR de tidlige loading/error-returns nedenfor, ellers brydes
  // hook-rækkefølgen mellem renders.
  const { rows: sortedPrizeRows, sort: prizeSort, sortDir: prizeSortDir, handleSort: handlePrizeSort } =
    useTableSort(prizeSummary.rows, PRIZE_SORT_ACCESSORS, {
      initialSort: "date",
      initialDir: "desc",
      descFirstKeys: PRIZE_SORT_DESC_FIRST_KEYS,
    });

  function showMsg(text, type = "success") {
    setMsg({ text, type });
    setTimeout(() => setMsg({ text: "" }), 5000);
  }

  // #2815: den faktiske POST — udtrukket fra handleTakeLoan så den kan kaldes
  // enten direkte (lav-risiko lån) eller efter et bekræftet klik i
  // LoanConfirmModal (høj-risiko lån, ≥50% af loftet).
  async function submitLoan(amount) {
    setTakingLoan(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/finance/loans`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ loan_type: loanType, amount }),
      });
      // #5242: catch'en herunder viste FOER "auth:error.connectionFailed" ved en
      // transportfejl; apiFetch kaster ikke laengere (#5322), saa uden denne
      // gren ville !res.ok's generiske "errorPrefix + undefined" vises i stedet.
      if (res.networkError) {
        showMsg(t("auth:error.connectionFailed"), "error");
        setShowLoanConfirm(false);
        return;
      }
      const result = res.data || {};
      if (res.ok) {
        trackFinanceLoanConfirmed(loanType);
        loanStartedRef.current = false;
        showMsg(t("msg.loanCreated", { amount: formatNumber(amount) }));
        setLoanAmount(null);
        setShowLoanConfirm(false);
        loadAll();
      } else {
        // #1012: strukturerede engine-fejl (error.debtCapReached m.fl.) renderes
        // lokaliseret via backendMessages; rå error-string er fallback.
        // #5242: 401/429 (res.unauthorized/res.limited) har ingen data.error —
        // uden denne fallback viste toasten "Fejl: undefined".
        const errText = result.errorCode
          ? renderBackendMessage({ code: result.errorCode, params: result.errorParams }, tBackend, result.error)
          : result.error || t("errors:generic.unknown");
        showMsg(`${t("msg.errorPrefix")}${errText}`, "error");
        setShowLoanConfirm(false);
      }
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
      setShowLoanConfirm(false);
    } finally {
      setTakingLoan(false);
    }
  }

  function handleTakeLoan(e) {
    e.preventDefault();
    const amount = loanAmount;
    if (amount == null || amount < 1) return;
    // #2815: høj-gældsgrad-lån (≥50% af divisionens loft, computeLoanRiskSummary)
    // stopper her og viser LoanConfirmModal i stedet for at submitte med det
    // samme — samme tærskel uanset om beløbet blev tastet manuelt eller via
    // "Brug maks". Alt under tærsklen submitter uændret, uden ekstra klik.
    if (loanRisk.isHighDebt) {
      setShowLoanConfirm(true);
      return;
    }
    submitLoan(amount);
  }

  async function handleRepay(loanId, amount) {
    if (amount == null || amount < 1) return;
    setRepaying(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/finance/loans/${loanId}/repay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ amount }),
      });
      // #5242: samme netvaerksfejl-fix som submitLoan() ovenfor.
      if (res.networkError) {
        showMsg(t("auth:error.connectionFailed"), "error");
        return;
      }
      const result = res.data || {};
      if (res.ok) {
        showMsg(result.paid_off
          ? t("msg.loanRepaidFull")
          : t("msg.loanRepaidPartial", {
              paid: formatNumber(result.paid ?? 0),
              remaining: formatNumber(result.remaining ?? 0),
            }));
        setRepayId(null);
        setRepayAmount(null);
        loadAll();
      } else {
        // #1012: samme lokaliserede fejl-rendering som handleTakeLoan
        // (fx error.repayInsufficient med { available }).
        // #5242: samme 401/429-fallback som submitLoan() ovenfor.
        const errText = result.errorCode
          ? renderBackendMessage({ code: result.errorCode, params: result.errorParams }, tBackend, result.error)
          : result.error || t("errors:generic.unknown");
        showMsg(`${t("msg.errorPrefix")}${errText}`, "error");
      }
    } catch {
      showMsg(t("auth:error.connectionFailed"), "error");
    } finally {
      setRepaying(false);
    }
  }

  if (loading) return (
    <PageLoader label={t("page.loadingAria")} />
  );

  // #1350: terminal, retry-bar fejl ved fejlet initial load — aldrig en evig
  // spinner og aldrig en tom-state der ligner "ingen finansdata".
  if (loadError) return (
    <div className="mx-auto w-full max-w-4xl">
      <ErrorState
        title={t("loadError.message")}
        action={<Button variant="secondary" size="sm" onClick={loadAll}>{t("loadError.retry")}</Button>}
      />
    </div>
  );

  const activeLoans = (loanData?.loans || []).filter(l => l.status === "active");
  // #2304: total livstids-akkumuleret rente på tværs af aktive lån (gældskort-synlighed).
  const totalAccruedInterest = activeLoans.reduce((sum, l) => sum + (l.accrued_interest || 0), 0);
  // #1948: vis kun spiller-takbare lån (kort/langt). 'reset' (rentefrit, admin-givet til
  // minus-spillere efter præmie-fjernelse) og 'emergency' (auto-nødlån) må aldrig kunne
  // vælges eller optages af spillere — backend afviser dem også, dette skjuler dem i UI.
  const configs = (loanData?.configs || []).filter(c => c.loan_type === "short" || c.loan_type === "long");
  const selectedConfig = configs.find(c => c.loan_type === loanType);
  const loanAmountNum = loanAmount ?? 0;
  // #1012: max_principal/max_fee/max_total_debt kommer fra backend (samme formel
  // som serverens loft-validering — ingen klient-kopi der kan drifte).
  const maxPrincipal = selectedConfig?.max_principal ?? null;
  // #1012: max_total_debt er kun det nye lån med gebyr. Teksten siger, hvor stor gælden
  // bliver, så den nuværende gæld lægges til. Mangler et af tallene, vises linjen ikke.
  const debtNow = /** @type {any} */ (loanData)?.total_debt;
  const newLoanDebt = selectedConfig?.max_total_debt;
  const debtAtMaxLoan = Number.isFinite(debtNow) && Number.isFinite(newLoanDebt) ? debtNow + newLoanDebt : null;
  const exceedsMax = maxPrincipal != null && loanAmountNum > maxPrincipal;
  // #4025: pladsen under loftet er ikke det, man kan låne; gebyret tæller med.
  const maxLoan = maxLoanNow(configs);
  // #4025: markedet lukket, holdet fastfrosset eller for nyt. Årsagen i stedet for et beløb.
  const loanBlock = /** @type {any} */ (loanData)?.loan_block;
  const loanBlockText = loanBlock ? renderBackendMessage(loanBlock, /** @type {any} */ (tBackend)) : null;
  const loanFeeNum = selectedConfig ? Math.round(loanAmountNum * selectedConfig.origination_fee_pct) : 0;
  // #2815: risk-summary for det INDTASTEDE beløb — driver LoanConfirmModal
  // (isHighDebt). #6935: rente-prognosen er fjernet (kunne vise forkerte tal).
  const loanRisk = computeLoanRiskSummary({
    principal: loanAmountNum,
    fee: loanFeeNum,
    currentDebt: loanData?.total_debt || 0,
    debtCeiling: loanData?.debt_ceiling,
  });
  const loanLabel = (type) => t(`loans.types.${type}`, { defaultValue: type });
  const loanTermsTitle = t("loans.terms.title", { division: team?.division });
  const txLabel = (type) => t(`transactions.type.${type}`, { defaultValue: type });

  return (
    <div className="max-w-4xl mx-auto">
      <OnboardingTour pageKey="finance" steps={tourSteps}
        onFinish={trackFinanceTourFinished} />

      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        actions={
          <Button variant="ghost" size="sm" onClick={handleStartTour}>
            <BookOpenIcon size={14} aria-hidden="true" />
            {t("hint.showTour")}
          </Button>
        }
      />

      {msg.text && (
        // #1349 (WCAG 4.1.3): mutation-feedback annonceres til skærmlæsere.
        // Fejl = assertiv (role=alert), succes = høflig (role=status/aria-live).
        <div
          role={msg.type === "error" ? "alert" : "status"}
          aria-live={msg.type === "error" ? "assertive" : "polite"}
          className={`mb-4 px-4 py-3 rounded-cz text-sm border
          ${msg.type === "error"
            ? "bg-cz-danger-bg text-cz-danger border-cz-danger/30"
            : "bg-cz-success-bg text-cz-success border-cz-success/30"}`}>
          {msg.text}
        </div>
      )}

      <Tabs value={activeTab} onChange={openTab} className="mt-1">
        <div data-tour="finance-tabs">
          <TabList label={t("page.title")} className="mb-4">
            <Tab value="overview">{t("tabs.overview")}</Tab>
            <Tab value="loans">{t("tabs.loans")}</Tab>
            <Tab value="sponsors">{t("tabs.sponsors")}</Tab>
            <Tab value="history">{t("tabs.history")}</Tab>
          </TabList>
        </div>

        {/* ───────────────────────────── Overblik ───────────────────────────── */}
        <TabPanel value="overview">
          {/* Balance + gæld + præmier */}
          <div data-tour="finance-balance" className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
            <Card className="p-5">
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-1">{t("balance.label")}</p>
              <p className={`font-mono font-bold text-2xl ${(team?.balance || 0) >= 0 ? "text-cz-accent-t" : "text-cz-danger"}`}>
                {formatNumber(team?.balance || 0)} CZ$
              </p>
              {/* #6181 (udgave A): saldoen er det holdet kan bruge; laaste salgspenge staar under den. */}
              <LockedSalesLine refreshKey={/** @type {any} */ (team)?.balance} className="text-cz-2 text-xs mt-1" />
              <p className="text-cz-3 text-xs mt-1">{t("balance.division", { division: team?.division })}</p>
              {reservedBalance > 0 && (
                <p className="text-cz-3 text-xs mt-2 leading-snug">
                  {t("balance.available", { value: formatNumber(Math.max(0, (team?.balance || 0) - reservedBalance)) })}<br />
                  <span className="text-cz-2">{t("balance.lockedInBids", { value: formatNumber(reservedBalance) })}</span>
                </p>
              )}
            </Card>
            <Card data-tour="finance-debt-ceiling" className="p-5">
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-1">{t("debt.label")}</p>
              <p className={`font-mono font-bold text-2xl ${(loanData?.total_debt || 0) > 0 ? "text-cz-danger" : "text-cz-3"}`}>
                {loanData ? `${formatNumber(loanData.total_debt || 0)} CZ$` : "–"}
              </p>
              {loanData?.debt_ceiling && (
                <p className="text-cz-3 text-xs mt-1">
                  {t("debt.ceiling", { value: formatNumber(loanData.debt_ceiling) })}
                </p>
              )}
              {maxLoan != null && (
                <p className="text-cz-3 text-xs mt-2 leading-snug">
                  {loanBlockText || t("loans.take.maxBorrowable", { value: formatNumber(maxLoan) })}
                </p>
              )}
              {/* #2304: total livstids-akkumuleret rente på tværs af aktive lån —
                  synlighed for at et lån man ikke afdrager bliver dyrere. */}
              {totalAccruedInterest > 0 && (
                <p className="text-cz-warning text-xs mt-1">
                  {t("debt.accruedInterest", { value: formatNumber(totalAccruedInterest) })}
                </p>
              )}
            </Card>
            <Card className="col-span-2 md:col-span-1 p-5">
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-1">
                {prizeSummary.seasonNumber != null
                  ? t("prize.label", { season: prizeSummary.seasonNumber })
                  : t("prize.labelNoSeason")}
              </p>
              <p className={`font-mono font-bold text-2xl ${prizeSummary.total > 0 ? "text-cz-success" : "text-cz-3"}`}>
                {prizeSummary.total > 0 ? "+" : ""}{formatNumber(prizeSummary.total)} CZ$
              </p>
              <p className="text-cz-3 text-xs mt-1">{t("prize.raceCount", { count: prizeSummary.raceCount })}</p>
              <p className="text-cz-3 text-xs mt-1">{t("prize.allSeasons", { amount: formatNumber(prizeSummary.allTimeTotal) })}</p>
            </Card>
          </div>

          {/* #6181: een linje pr. laast salg; intet laast = intet vist. */}
          <LockedSaleEscrows refreshKey={/** @type {any} */ (team)?.balance} />

          {/* #986: én-linjes lån-resumé — fuld lån-administration på Lån-fanen */}
          <Card className="p-4 mb-4 flex items-center justify-between gap-3">
            <p className="text-cz-2 text-sm">
              {!loanData ? t("loadError.message") : activeLoans.length === 0
                ? t("loanSummary.none")
                : `${t("loanSummary.active", { count: activeLoans.length })} · ${t("loanSummary.owed", { value: formatNumber(loanData?.total_debt || 0) })}`}
            </p>
            {activeLoans.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => openTab("loans")}>{t("loanSummary.view")}</Button>
            )}
          </Card>

          {/* Slice 07g · Næste sæsons forecast + risk-tier.
              #4011: seasonSwitch tilføjer This season (S2)/Next season (S3)-
              kolonnerne — undefined indtil egen fetch lander, hvorefter
              kortet selv skifter til to-kolonne-visning (progressive
              enhancement, ingen ekstra loading-gate her). */}
          <I18nReadyGate ns="dashboard">
            <FinanceForecastCard
              forecast={forecast}
              loading={forecastLoading}
              seasonsAhead={seasonsAhead}
              onSeasonsAheadChange={(value) => {
                trackFinanceHorizonChanged(value);
                setSeasonsAhead(value);
                refetchForecast(value);
              }}
              seasonSwitch={seasonSwitch}
              onColumnToggle={(column) => trackFinanceColumnToggled(column === "s2" ? "this_season" : "next_season")}
            />
          </I18nReadyGate>

          {/* Løbspræmier — #3808: sorterbar tabel, default nyeste først (matcher
              Historik-fanens dato-orden i stedet for at modsige den med beløbs-orden). */}
          {prizeSummary.rows.length > 0 && (
            <Card className="p-5 mb-4">
              <h2 className="text-cz-1 font-semibold text-sm mb-3">{t("prizeList.title")}</h2>
              <div className="overflow-x-auto">
                <table data-sortable className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-cz-border">
                      <th className="px-3 py-2 text-start text-cz-3 font-normal">{t("prizeList.header.race")}</th>
                      <SortableTh sortKey="date" sort={prizeSort} sortDir={prizeSortDir} onSort={handlePrizeSort}
                        className="px-3 py-2 text-start">{t("prizeList.header.date")}</SortableTh>
                      <SortableTh sortKey="amount" sort={prizeSort} sortDir={prizeSortDir} onSort={handlePrizeSort}
                        className="px-3 py-2 text-end">{t("prizeList.header.amount")}</SortableTh>
                    </tr>
                  </thead>
                  <tbody>
                    {/* #1131: løbsnavne fik 690+ dead clicks (Clarity 5/6-12/6) — spillere forventer
                        navigation. Hele rækken er stadig ét klikmål til løbet når race_id findes
                        (bevaret uændret ved konverteringen til sorterbar tabel). */}
                    {sortedPrizeRows.map(tx => {
                      const clickable = Boolean(tx.race_id);
                      return (
                        <tr
                          key={tx.id}
                          onClick={clickable ? () => navigate(`/races/${tx.race_id}`) : undefined}
                          onKeyDown={clickable ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              navigate(`/races/${tx.race_id}`);
                            }
                          } : undefined}
                          tabIndex={clickable ? 0 : undefined}
                          role={clickable ? "link" : undefined}
                          title={clickable ? t("prizeList.viewRace") : undefined}
                          className={`border-b border-cz-border last:border-0 ${clickable
                            ? "cursor-pointer hover:bg-cz-subtle/60 focus-visible:bg-cz-subtle/60 focus-visible:outline-hidden"
                            : ""}`}
                        >
                          <td className="px-3 py-2 text-cz-2 font-medium max-w-0 w-full truncate">
                            {tx.race_name || tx.description || t("prizeList.fallbackName")}
                          </td>
                          <td className="px-3 py-2 text-cz-3 whitespace-nowrap">{timeAgo(tx.created_at)}</td>
                          <td className="px-3 py-2 text-end font-mono font-bold text-cz-success whitespace-nowrap">
                            +{formatNumber(tx.amount || 0)} CZ$
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </TabPanel>

        {/* ───────────────────────────── Lån ───────────────────────────── */}
        <TabPanel value="loans">
          {/* Aktive lån */}
          <Card className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-4">{t("loans.active.title")}</h2>
            {activeLoans.length === 0 ? (
              <p className="text-cz-3 text-sm">{t(loanData ? "loans.active.empty" : "loadError.message")}</p>
            ) : (
              <div className="flex flex-col gap-3">
                {activeLoans.map(loan => {
                  // #44: maxRepay = MIN(available_balance, amount_remaining). Penge låst i
                  // bud kan ikke bruges til at betale gæld (ellers ville auktioner kunne
                  // gå i minus ved finalization).
                  const availableBalance = Math.max(0, (team?.balance || 0) - reservedBalance);
                  const maxRepay = Math.min(availableBalance, loan.amount_remaining);
                  const repayPct = Math.min(100, Math.round((loan.amount_remaining / ((loan.principal || 1) + (loan.origination_fee || 0))) * 100));
                  return (
                    <Card key={loan.id} className="bg-cz-subtle p-4">
                      <div className="flex items-start justify-between mb-3">
                        <div>
                          <p className="text-cz-1 font-medium text-sm">
                            {loanLabel(loan.loan_type)}
                          </p>
                          <p className="text-cz-3 text-xs mt-0.5">{t("loans.active.createdAt", { when: timeAgo(loan.created_at) })}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-cz-danger font-mono font-bold text-sm">
                            {formatNumber(loan.amount_remaining || 0)} CZ$
                          </p>
                          <p className="text-cz-3 text-xs">{t("loans.active.remaining")}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-4 gap-2 mb-3 text-center">
                        <div>
                          <p className="text-cz-2 font-mono text-xs">{formatNumber(loan.principal || 0)}</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.principal")}</p>
                        </div>
                        <div>
                          <p className="text-cz-2 font-mono text-xs">{(loan.interest_rate * 100).toFixed(0)}%</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.interestPerSeason")}</p>
                        </div>
                        <div>
                          <p className="text-cz-2 font-mono text-xs">{loan.seasons_remaining}</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.seasonsRemaining")}</p>
                        </div>
                        {/* #2304: livstids-akkumuleret rente, synlig så spilleren ser at et
                            lån man ikke afdrager bliver dyrere. */}
                        <div>
                          <p className="text-cz-warning font-mono text-xs">{formatNumber(loan.accrued_interest || 0)}</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.accruedInterest")}</p>
                        </div>
                      </div>

                      {/* Progress bar — andel restgæld */}
                      <div className="mb-3">
                        <ProgressMeter value={repayPct} tone="danger" ariaLabel={t("loans.active.remaining")} />
                      </div>

                      {repayId === loan.id ? (
                        <div className="flex gap-2 items-start">
                          <AmountInput value={repayAmount}
                            onValueChange={v => setRepayAmount(v)}
                            placeholder={maxRepay > 0
                              ? t("loans.active.startRepayMaxPlaceholder", { value: formatNumber(maxRepay) })
                              : t("loans.active.repayPlaceholder")}
                            wrapperClassName="flex-1"
                            className={`${controlClass({ size: "sm" })} w-full`} />
                          <Button variant="primary" size="sm" onClick={() => handleRepay(loan.id, repayAmount)}
                            disabled={repaying || repayAmount == null || repayAmount < 1}>
                            {repaying ? t("loans.active.repayingBtn") : t("loans.active.repayBtn")}
                          </Button>
                          <Button variant="ghost" size="sm"
                            onClick={() => { setRepayId(null); setRepayAmount(null); }}
                            aria-label={t("loans.active.cancelRepayAria")}>
                            <XIcon size={14} aria-hidden />
                          </Button>
                        </div>
                      ) : (
                        <RepayButton
                          maxRepay={maxRepay}
                          t={t}
                          onStart={() => { setRepayId(loan.id); setRepayAmount(maxRepay > 0 ? maxRepay : null); }}
                        />
                      )}
                    </Card>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Optag lån */}
          <Card className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-4">{t("loans.take.title")}</h2>
            {configs.length === 0 ? (
              <p className="text-cz-3 text-sm">{t("loans.take.noConfig", { division: team?.division })}</p>
            ) : (
              <form onSubmit={handleTakeLoan}>
                <div className="grid grid-cols-2 gap-3 mb-4">
                  <div>
                    <label className="block text-cz-3 text-xs mb-1">{t("loans.take.typeLabel")}</label>
                    <Select value={loanType} onChange={e => setLoanType(e.target.value)} className="w-full">
                      {configs.map(c => (
                        <option key={c.loan_type} value={c.loan_type}>{loanLabel(c.loan_type)}</option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label className="block text-cz-3 text-xs mb-1">{t("loans.take.amountLabel")}</label>
                    <AmountInput value={loanAmount}
                      onValueChange={changeLoanAmount}
                      placeholder={t("loans.take.amountPlaceholder")}
                      className={`${controlClass()} w-full`} />
                  </div>
                </div>

                {/* #1012: max lånbart lige nu (gebyr-inkl.) — tal fra serverens egen formel */}
                {maxPrincipal != null && (
                  maxPrincipal > 0 ? (
                    <div className="flex items-center justify-between gap-2 -mt-2 mb-4">
                      <p className="text-cz-3 text-xs leading-snug">
                        {t("loans.take.maxBorrowable", { value: formatNumber(maxPrincipal) })}
                        {debtAtMaxLoan != null && (
                          <>
                            <br />
                            <span className="text-cz-2">
                              {t("loans.take.maxBorrowableDetail", {
                                fee: formatNumber(selectedConfig.max_fee || 0),
                                total: formatNumber(debtAtMaxLoan),
                                ceiling: formatNumber(selectedConfig.debt_ceiling || 0),
                              })}
                            </span>
                          </>
                        )}
                      </p>
                      {/* #2815: nedtonet fra en fremtrædende secondary-knap til en
                          tekst-agtig ghost-knap — max-lånbart-tallet er stadig ét klik
                          væk for en informeret spiller, men er ikke længere den mest
                          iøjnefaldende handling på siden. Selve friktionen ved høj
                          gældsgrad sidder i LoanConfirmModal (nedenfor), ikke her. */}
                      <Button type="button" variant="ghost" size="sm"
                        onClick={() => changeLoanAmount(maxPrincipal)}
                        className="shrink-0 text-cz-3">
                        {t("loans.take.useMax")}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-cz-danger text-xs -mt-2 mb-4 leading-snug">
                      {loanBlockText || t("loans.take.maxZero", { ceiling: formatNumber(selectedConfig.debt_ceiling || 0) })}
                    </p>
                  )
                )}

                {selectedConfig && loanAmountNum > 0 && (
                  <div className="bg-cz-subtle border border-cz-border rounded-cz p-3 mb-4">
                    <div className="grid grid-cols-3 gap-2 text-center text-xs">
                      <div>
                        <p className="text-cz-3">{t("loans.take.feeLabel", { pct: (selectedConfig.origination_fee_pct * 100).toFixed(0) })}</p>
                        <p className="text-cz-2 font-mono mt-0.5">
                          {t("loans.take.feeValue", { value: formatNumber(loanFeeNum) })}
                        </p>
                      </div>
                      <div>
                        <p className="text-cz-3">{t("loans.take.interestLabel")}</p>
                        <p className="text-cz-2 font-mono mt-0.5">{t("loans.take.interestValue", { pct: (selectedConfig.interest_rate_pct * 100).toFixed(0) })}</p>
                      </div>
                      <div>
                        <p className="text-cz-3">{t("loans.take.totalLabel")}</p>
                        <p className="text-cz-accent-t font-mono mt-0.5">
                          {t("loans.take.totalValue", { value: formatNumber(loanRisk.totalOwed) })}
                        </p>
                      </div>
                    </div>
                    {exceedsMax && !loanBlockText && (
                      <p className="text-cz-danger text-xs mt-2 text-center leading-snug">
                        {t("loans.take.exceedsMax", { value: formatNumber(maxPrincipal) })}
                      </p>
                    )}
                  </div>
                )}

                <Button type="submit" variant="primary" fullWidth
                  disabled={takingLoan || !loanAmount || exceedsMax}>
                  {takingLoan ? t("loans.take.processing") : t("loans.take.submit")}
                </Button>
              </form>
            )}
          </Card>

          {/* #2815: bekræftelses-dialog ved høj gældsgrad (≥50% af loftet) — samme
              tærskel for alle hold, ny som etableret. */}
          <LoanConfirmModal
            show={showLoanConfirm}
            principal={loanAmountNum}
            fee={loanFeeNum}
            newTotalDebt={loanRisk.newTotalDebt}
            ceilingPct={loanRisk.ceilingPct}
            debtCeiling={loanData?.debt_ceiling}
            busy={takingLoan}
            onCancel={() => setShowLoanConfirm(false)}
            onConfirm={() => submitLoan(loanAmountNum)}
          />

          {/* Lånebetingelser — kun spiller-takbare typer (kort/langt), jf. #1948 */}
          {configs.length > 0 && (
            <Card className="p-5 mb-4">
              <h2 className="text-cz-1 font-semibold text-sm mb-3">
                {loanTermsTitle}
              </h2>
              <DataTable data-sort-exempt="Fast laane-vilkaar opslag, 2 raekker"
                label={loanTermsTitle}
                rows={/** @type {any[]} */ (configs)}
                sort={undefined}
                sortDir={undefined}
                onSort={undefined}
                rowKey={(/** @type {any} */ c) => `${c.division}-${c.loan_type}`}
                columns={[
                  { key: "loan_type", header: t("loans.terms.headers.type"), sticky: true, render: (/** @type {any} */ c) => <span className="font-medium text-cz-1">{loanLabel(c.loan_type)}</span> },
                  { key: "origination_fee_pct", header: t("loans.terms.headers.fee"), numeric: true, render: (/** @type {any} */ c) => formatNumber(c.origination_fee_pct, { style: "percent", maximumFractionDigits: 0 }) },
                  { key: "interest_rate_pct", header: t("loans.terms.headers.interest"), numeric: true, render: (/** @type {any} */ c) => formatNumber(c.interest_rate_pct, { style: "percent", maximumFractionDigits: 0 }) },
                  { key: "seasons", header: t("loans.terms.headers.seasons"), numeric: true },
                  { key: "debt_ceiling", header: t("loans.terms.headers.debtCeiling"), numeric: true, render: (/** @type {any} */ c) => `${formatNumber(c.debt_ceiling || 0)} CZ$` },
                ]}
              />
            </Card>
          )}
        </TabPanel>

        {/* ───────────────────────────── Sponsor ───────────────────────────── */}
        <TabPanel value="sponsors">
          {/* #7928 F13 (ejer 4/12): Sponsorer er det fulde sted. Her står kun
              summen, garantien og etaperne + et link dertil. */}
          <SponsorFinanceSummary />
        </TabPanel>

        {/* ───────────────────────────── Historik ───────────────────────────── */}
        <TabPanel value="history">
          {seasons.length > 0 && (
            <div className="mb-4 flex items-center gap-2">
              <label htmlFor="finance-history-season" className="text-cz-3 text-xs">{t("history.seasonPicker")}</label>
              {/* #2306: vælgeren filtrerer nu BÅDE rapport-panelet OG
                  transaktionslisten nedenunder — "Alle" (default) viser al
                  historik uden sæson-filter. */}
              <Select id="finance-history-season" size="sm" value={historySeasonId}
                onChange={e => {
                  trackFinanceHistorySeason(e.target.value, seasons);
                  setHistorySeasonId(e.target.value);
                }} className="w-auto">
                <option value={ALL_SEASONS}>{t("history.allSeasons")}</option>
                {seasons.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.status === "active"
                      ? t("history.optionActive", { number: s.number })
                      : t("history.option", { number: s.number })}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {historySeasonId && historySeasonId !== ALL_SEASONS && team?.id && (
            <div className="mb-4">
              <SeasonFinanceReportPanel seasonId={historySeasonId} teamId={team.id} />
            </div>
          )}

          {/* Transaktionshistorik — sæson- og kategori-filtreret, range-based
              "vis flere"-pagination (#2306). */}
          <Card data-tour="finance-tx-history" className="p-5">
            <h2 className="text-cz-1 font-semibold text-sm mb-4">{t("transactions.history.title")}</h2>

            {/* Kategori-chips */}
            <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label={t("history.categoryFilterAria")}>
              {["all", ...FINANCE_CATEGORIES].map(cat => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    if (cat !== txCategory) trackFinanceHistoryCategory(cat);
                    setTxCategory(cat);
                  }}
                  aria-pressed={txCategory === cat}
                  className={`min-h-[32px] px-3 py-1 rounded-cz text-xs font-medium border transition-colors
                    ${txCategory === cat
                      ? "bg-cz-accent/10 text-cz-accent-t border-cz-accent/30"
                      : "text-cz-2 hover:text-cz-1 bg-cz-card border-cz-border"}`}
                >
                  {t(`history.category.${cat}`)}
                </button>
              ))}
            </div>

            {txError && (
              <div role="alert"
                className="mb-4 bg-cz-danger-bg border border-cz-danger/30 rounded-cz p-3 flex items-center justify-between gap-3">
                <p className="text-cz-danger text-xs">{t("history.txLoadError")}</p>
                <Button variant="secondary" size="sm" onClick={() => fetchTxPage(0, false)}>
                  {t("loadError.retry")}
                </Button>
              </div>
            )}

            {transactions.length === 0 ? (
              <p className="text-cz-3 text-sm">{t("transactions.history.empty")}</p>
            ) : (
              <div className="flex flex-col divide-y divide-cz-border">
                {transactions.map(tx => {
                  const rowInner = (
                    <>
                      <div className="flex-1 min-w-0 pe-3">
                        <p className="text-cz-2 text-xs truncate">{(() => {
                          const resolved = resolveLegacyFinanceMessage(tx);
                          if (resolved.code) {
                            return renderBackendMessage(resolved, tBackend, txLabel(tx.type));
                          }
                          if (resolved.typeKey) {
                            return t(resolved.typeKey, { defaultValue: txLabel(tx.type) });
                          }
                          return resolved.fallback || txLabel(tx.type);
                        })()}</p>
                        {/* #2326: rente/hovedstol-split på repayment-poster — vises kun
                            når metadata'en findes (gamle poster har den ikke). */}
                        {tx.metadata?.interest_paid != null && tx.metadata?.principal_paid != null && (
                          <p className="text-cz-3 text-xs mt-0.5">
                            {t("history.interestSplit", {
                              interest: formatNumber(tx.metadata.interest_paid),
                              principal: formatNumber(tx.metadata.principal_paid),
                            })}
                          </p>
                        )}
                        <p className="text-cz-3 text-xs mt-0.5">{timeAgo(tx.created_at)}</p>
                      </div>
                      <p className={`font-mono text-sm font-bold shrink-0 ${tx.amount >= 0 ? "text-cz-success" : "text-cz-danger"}`}>
                        {tx.amount >= 0 ? "+" : ""}{formatNumber(tx.amount || 0)} CZ$
                      </p>
                    </>
                  );
                  // #1131: samme klikmål-mønster som løbspræmie-listen — transaktioner
                  // med et tilknyttet løb navigerer til løbet.
                  return tx.race_id ? (
                    <Link key={tx.id} to={`/races/${tx.race_id}`} title={t("prizeList.viewRace")}
                      className="flex items-center justify-between py-2.5 group hover:bg-cz-subtle/60 transition-colors">
                      {rowInner}
                      <ChevronRightIcon size={16} aria-hidden className="text-cz-3 group-hover:text-cz-2 ms-2 shrink-0 transition-colors" />
                    </Link>
                  ) : (
                    <div key={tx.id} className="flex items-center justify-between py-2.5">
                      {rowInner}
                    </div>
                  );
                })}
              </div>
            )}

            {txHasMore && transactions.length > 0 && (
              <div className="mt-4 flex justify-center">
                <Button variant="secondary" size="sm" onClick={loadMoreTransactions} disabled={txLoadingMore}>
                  {txLoadingMore ? t("history.loadingMore") : t("history.loadMore")}
                </Button>
              </div>
            )}
          </Card>
        </TabPanel>
      </Tabs>
    </div>
  );
}
