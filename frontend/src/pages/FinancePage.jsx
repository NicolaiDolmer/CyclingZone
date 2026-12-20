import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase } from "../lib/supabase";
import { formatNumber } from "../lib/intl";
import { useLockedSales } from "../components/finance/LockedSaleEscrows.tsx"; // #6181
import { renderBackendMessage } from "../lib/backendMessage";
import { resolveLegacyFinanceMessage } from "../lib/legacyFinanceMessage";
import I18nReadyGate from "../components/I18nReadyGate.jsx";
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
// #9479 (kontrol 17/12): til rådighed og låst i bud kommer fra samme hook og data som sidemenuen.
import { refreshMarketBalance, useMarketBalance } from "../data/marketBalance.ts";
import { useDataScope } from "../data/useDataScope.ts";
import { readAll } from "../lib/readAll.ts";
import { useBlockedAction } from "../lib/useBlockedAction.js";
import { apiFetch } from "../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import {
  AmountInput, Tabs, TabList, Tab, TabPanel,
  Card, Button, Select, ProgressMeter, PageLoader, BlockedNote,
  ChevronRightIcon, XIcon, PageHeader, DataTable,
} from "../components/ui";
import FinanceLoanSummary, { DebtAmount, UnknownAmount, activeLoansOf, isAmount } from "../components/finance/FinanceLoanSummary.tsx"; // #9447
import FinancePrizeTable from "../components/finance/FinancePrizeTable.tsx"; // #9447: flyttet til Historik
import { loadLoanGate } from "../components/finance/loanGate.ts"; // kontrol af e4c14870
import {
  FinanceBalanceCard, FinanceLedgerCard, FinanceWarnings, HelpCircleIcon,
} from "../components/finance/FinanceOverview.tsx"; // #9447: ejerens tegning okon2
import {
  balanceSeries, createForecastRetry, lastDayChange, latestRace, nextSeasonLedger, raceCountOf, thisSeasonLedger,
} from "../components/finance/financeOverviewModel.ts";
import { controlClass } from "../components/ui/fieldStyles.js";

const API = import.meta.env.VITE_API_URL;

// #3012: egen komponent (ikke inline i .map()) fordi useBlockedAction er et
// hook — kan ikke kaldes betinget/per-iteration inde i en liste uden at bryde
// rules-of-hooks. Hvert lån får sin egen instans, så hver knap har sin egen
// reasonId/pulseKey.
function RepayButton({ maxRepay, onStart, t }) {
  // Kontrol af f28a0093: et ukendt maksimum (null) blokerer ikke; serveren afgør beløbet.
  const blocked = maxRepay != null && maxRepay <= 0;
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

// Kontrol af f28a0093: ved lukket marked eller frosset hold er knappen blokeret
// med årsagen under (samme mønster som Betal rate), så der aldrig sendes en
// ansøgning, serveren afviser.
function TakeLoanSubmit({ blockReason, disabled, busy, t }) {
  const block = useBlockedAction(blockReason || null);
  return (
    <div className="flex flex-col items-stretch gap-1">
      <Button type="submit" variant="primary" fullWidth
        disabled={!block.blocked && disabled}
        {...block.blockedProps}
        onClick={block.guard(() => undefined)}>
        {busy ? t("loans.take.processing") : t("loans.take.submit")}
      </Button>
      {block.blocked && (
        <BlockedNote id={block.reasonId} pulseKey={block.pulseKey} className="text-xs text-center">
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
// #9447: regnskabskortets form. "switch" = een saeson ad gangen med skifteren;
// "both" = begge saesoner side om side fra 1024 px (som foer paa computer).
// Startvalget for skifteren. Ejerens svar 17/12 (A og A): begge side om side fra
// 1024 px, og Denne saeson foerst paa telefon.
/** @type {"switch" | "both"} */
const LEDGER_LAYOUT = /** @type {"switch" | "both"} */ ("both");
/** @type {"current" | "next"} */
const LEDGER_START = /** @type {"current" | "next"} */ ("current");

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

  /** @type {[any, Function]} */
  const [loanData, setLoanData] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [team, setTeam] = useState(null);
  /** @type {any} */
  const { team: sharedTeam } = useDataScope();
  const marketBalance = useMarketBalance(team?.balance ?? null);
  // #2305: sæson-scoped præmie-resumé, server-beregnet via finance-report.
  const [prizeSummary, setPrizeSummary] = useState(
    /** @type {{ seasonId: string | null, seasonNumber: number | null, total: number | null, raceCount: number | null, allTimeTotal: number | null, rows: any[] }} */
    // Kontrol af d4382897: uden nogen sæson er præmietallene ukendte (streger), aldrig 0.
    ({ seasonId: null, seasonNumber: null, total: null, raceCount: null, allTimeTotal: null, rows: [] }),
  );
  const [forecast, setForecast] = useState(/** @type {any} */ (null));
  const [forecastLoading, setForecastLoading] = useState(true);
  const [seasonsAhead, setSeasonsAhead] = useState(1);
  // Kontrol af f28a0093: kun det nyeste prognose-opslag må lande (hurtige
  // horisontskift), og en genindlæsning efter en lånehandling henter den valgte horisont.
  const forecastSeq = useRef(0);
  const seasonsAheadRef = useRef(1);
  const horizonOpened = useRef(false);
  // #4011: sæsonskifte-opgørelsen (S2/S3-opstilling) til forecast-kortet.
  const [seasonSwitch, setSeasonSwitch] = useState(/** @type {any} */ (null));
  // #9447 (okon2): sæsonens posteringer med after_balance til kurven og "Seneste døgn".
  // `at` er tidspunktet for hentningen: "Seneste døgn" regnes fra det (render er ren).
  const [seasonTxs, setSeasonTxs] = useState({ rows: /** @type {import("../components/finance/financeOverviewModel.ts").FinanceTx[]} */ ([]), at: 0 });
  const [dayTxs, setDayTxs] = useState({ rows: [], at: 0 });
  /** true = markedet er lukket (market_pause_level "all"); null = ukendt. */
  const [marketClosed, setMarketClosed] = useState(/** @type {boolean | null} */ (null));
  // Kontrol af e4c14870: serverens lånespærre for nye hold, spejlet (loanGate.ts).
  const [loanGate, setLoanGate] = useState(/** @type {any} */ ({ status: "unknown" }));
  // Kontrol af e4c14870: det nyeste prognoseopslag fejlede; det gamle svar vises ikke.
  const [forecastError, setForecastError] = useState(false);

  // Onboarding v2 Slice 3 — tour-trin på /finance. #8069 T07: aktiveres fra
  // sidehovedets "Vis mig rundt" (første-besøgs-kortet over indholdet er væk, TASTE
  // F3: tip bor i rundvisningen); kortets løn- og lån-forklaring er to trin her. #986: tour peger nu på Overblik-fanens elementer
  // (balance-grid + gældsloft); transaktionshistorik flyttede til Historik-fanen.
  // #9447 (okon2): rundvisningen startes fra spørgsmålstegnet i sidehovedet.
  // Trinene peger på de tre nye kort på Overblik og fanerne.
  const tourSteps = useMemo(() => [
    {
      target: "[data-tour='finance-balance']",
      title: t("tour.balance.title"),
      body: t("tour.balance.body"),
    },
    {
      target: "[data-tour='finance-ledger']",
      title: t("hint.salary.title"),
      body: t("hint.salary.body"),
    },
    {
      target: "[data-tour='finance-loans']",
      title: t("tour.debtCeiling.title"),
      body: t("tour.debtCeiling.body"),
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

  // Kontrol af d4382897: et 429 er ikke en fejl. Siden venter på apiFetch' vindue og
  // spørger så igen selv; der står ingen Prøv igen-knap imens, så der ikke kommer flere 429.
  // Kontrol af 53618492: styringen lukkes ved unmount, og igangværende opslag ugyldiggøres,
  // så et sent 429 ikke starter en ny timer.
  const [forecastRetry] = useState(() => createForecastRetry({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(/** @type {any} */ (handle)),
  }));
  const deferForecastRef = useRef(/** @type {null | ((res: any, seq: number, horizon: number) => boolean)} */ (null));
  function deferForecastOn429(res, seq, horizon) {
    const handled = forecastRetry.schedule(res, () => {
      if (seq === forecastSeq.current) refetchForecast(horizon);
    });
    if (!handled) return false;
    if (forecastRetry.isAlive()) {
      setForecast(null);
      setForecastError(false);
      setForecastLoading(true);
    }
    return true;
  }
  useEffect(() => { deferForecastRef.current = deferForecastOn429; });
  useEffect(() => {
    const seqRef = forecastSeq;
    forecastRetry.revive();
    return () => {
      seqRef.current += 1;
      forecastRetry.dispose();
    };
  }, [forecastRetry]);

  async function refetchForecast(nextSeasonsAhead) {
    forecastRetry.cancel();
    const seq = ++forecastSeq.current;
    let waiting = false;
    setForecastLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(
        `${API}/api/me/finance-forecast?seasonsAhead=${nextSeasonsAhead}`,
        { headers: { Authorization: `Bearer ${session.access_token}` } },
      );
      if (seq !== forecastSeq.current) return;
      waiting = deferForecastOn429(res, seq, nextSeasonsAhead);
      if (waiting) return;
      // Kontrol af e4c14870: fejler det nyeste opslag, står det gamle svar ikke
      // under den nye horisont; siden siger, at prognosen ikke kunne hentes.
      setForecast(res.ok ? res.data : null);
      setForecastError(!res.ok);
    } catch (e) {
      console.error("FinancePage forecast refetch failed", e);
      if (seq === forecastSeq.current) {
        setForecast(null);
        setForecastError(true);
      }
    } finally {
      if (!waiting && seq === forecastSeq.current) setForecastLoading(false);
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
  const [repayId, setRepayId] = useState(/** @type {string | null} */ (null));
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
    // Kontrol af bbc4df76: nummeret tages før første await. Ellers kunne et gammelt
    // kald (fx StrictMode-oprydning) få et højere nummer end det nye og vinde.
    const forecastSeqAt = ++forecastSeq.current;
    let forecastDeferred = false;
    try {
    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null; stop før user.id (finally rydder loading)
    if (!user) { return; }
    const { data: teamData } = await supabase.from("teams")
      .select("id, name, balance, division, transfer_frozen, created_at").eq("user_id", user.id).maybeSingle();
    if (!teamData) { return; }
    setTeam(teamData);

    const { data: { session } } = await supabase.auth.getSession();
    const authHeaders = { Authorization: `Bearer ${session.access_token}` };
    // Tjekkes igen før prognosekaldet (som refetchForecast): er et nyere opslag
    // startet under auth-opslagene, hentes prognosen ikke her.
    const forecastCurrent = forecastSeqAt === forecastSeq.current;
    const [loanRes, forecastRes, seasonSwitchRes, seasonsRes, pauseRes, gate] = await Promise.all([
      apiFetch(`${API}/api/finance/loans`, { headers: authHeaders }),
      forecastCurrent
        ? apiFetch(`${API}/api/me/finance-forecast?seasonsAhead=${seasonsAheadRef.current}`, { headers: authHeaders })
        : Promise.resolve(null),
      // #4011: S2/S3-opgørelsen — kilde til forecast-kortets
      // to-kolonne-visning (Overblik).
      apiFetch(`${API}/api/finance/season-switch-preview`, { headers: authHeaders }),
      // #986: alle holdets sæsoner til Historik-fanens sæsonvælger (erstatter det
      // tidligere statiske "aktiv sæson"-opslag til sæsonrapport-linket).
      // #2763: sæson 0 (bogførings-sæson, 0 løb) filtreres ud — samme diskriminator
      // som #2600 (.gt("number", 0)).
      supabase.from("seasons").select("id, number, status").gt("number", 0).order("number", { ascending: false }),
      // #9479 (kontrol 17/12): samme kilde som serverens assertMarketOpen. Er markedet
      // lukket, kan der ikke lånes, og "Max lån lige nu" står ikke.
      supabase.from("auction_timing_config").select("market_pause_level").eq("id", 1).maybeSingle(),
      // Kontrol af e4c14870: serverens lånespærre for nye hold (alder eller løbsdage).
      loadLoanGate(supabase, teamData.id, teamData.created_at),
    ]);
    setLoanGate(gate);
    // Som serveren: ingen række = intet stop. Et fejlet opslag = ukendt, så tallet skjules.
    setMarketClosed(pauseRes.error ? null : (pauseRes.data?.market_pause_level || "none") === "all");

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
    if (loanRes.networkError || forecastRes?.networkError || seasonSwitchRes.networkError) {
      throw new Error("network");
    }
    // En fejlet genindlæsning må ikke lade de gamle lånetal stå (kontrol 17/12).
    setLoanData(loanRes.ok ? loanRes.data : null);
    // Et nyere horisontskift under genindlæsningen vinder (kontrol af f28a0093).
    if (forecastRes && forecastSeqAt === forecastSeq.current) {
      forecastDeferred = deferForecastRef.current?.(forecastRes, forecastSeqAt, seasonsAheadRef.current) ?? false;
      if (!forecastDeferred) {
        setForecast(forecastRes.ok ? forecastRes.data : null);
        setForecastError(!forecastRes.ok);
      }
    }
    if (seasonSwitchRes.ok) {
      setSeasonSwitch(seasonSwitchRes.data);
    } else {
      setSeasonSwitch(null);
    }
    // #44/#3508 (#9479): bindingen i bud læses af useMarketBalance som i sidemenuen;
    // efter en lånehandling hentes holdet og bindingen igen der.
    refreshMarketBalance();

    // #2305: præmie-kortet er sæson-scoped og server-beregnet. Genbruger
    // finance-report-endpointets prizes-blok (season-sum + antal løb + all-time)
    // i stedet for den tidligere ubegrænsede klient-side prize-query.
    // #9447 (okon2, A1): saldoen over sæsonen læses af posteringernes after_balance.
    // Fejler hentningen, står siden uden kurve og uden "Seneste døgn" (intet gættet tal).
    // Posteringerne og finance-report hentes samtidig (kontrol 17/12): ingen af
    // dem venter paa den anden.
    const loadSeasonTxs = async () => {
      if (!active) return;
      try {
        /** @type {import("../components/finance/financeOverviewModel.ts").FinanceTx[]} */
        const rows = await readAll(() => supabase.from("finance_transactions")
          .select("id, created_at, amount, after_balance, type, reason_code, race_id, description, metadata")
          .eq("team_id", teamData.id)
          .eq("season_id", active.id));
        // readAll leverer id-orden. Bevar den for samtidige posteringer.
        rows.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
        setSeasonTxs({ rows, at: Date.now() });
      } catch (e) {
        console.error("FinancePage season postings failed", e);
        setSeasonTxs({ rows: [], at: 0 });
      }
    };

    // "Seneste døgn" (kontrol 17/12): døgnets posteringer fra alle sæsoner (også den
    // forrige, hvis skiftet var i døgnet) plus posteringerne på det seneste tidspunkt
    // før døgnet (ankeret; flere kan have samme tidspunkt). Samme tidspunkt bruges til
    // opslaget og til regningen, med en øvre grænse, så en postering, der lander
    // under opslaget, ikke tælles med. Fejler et opslag, eller er der flere
    // posteringer, end der hentes, står linjen ikke.
    const DAY_LIMIT = 500;
    const ANCHOR_LIMIT = 20;
    const loadDayTxs = async () => {
      const at = Date.now();
      const until = new Date(at).toISOString();
      const cutoff = new Date(at - 24 * 60 * 60 * 1000).toISOString();
      const cols = "id, created_at, amount, after_balance, type, reason_code, race_id, description, metadata";
      const [recentRes, anchorRes] = await Promise.all([
        supabase.from("finance_transactions").select(cols).eq("team_id", teamData.id)
          .gt("created_at", cutoff).lte("created_at", until)
          .order("created_at", { ascending: true }).order("id", { ascending: true })
          .limit(DAY_LIMIT),
        supabase.from("finance_transactions").select(cols).eq("team_id", teamData.id)
          .lte("created_at", cutoff)
          .order("created_at", { ascending: false }).order("id", { ascending: false })
          .limit(ANCHOR_LIMIT),
      ]);
      const recent = recentRes.data || [];
      const before = anchorRes.data || [];
      // Ankeret er alle posteringer på det seneste tidspunkt før døgnet. Fylder de
      // hele hentningen, kan der være flere, og så står linjen ikke.
      const anchorAt = Date.parse(String(before[0]?.created_at ?? ""));
      const anchor = before.filter((row) => Date.parse(String(row.created_at ?? "")) === anchorAt);
      if (recentRes.error || anchorRes.error || recent.length >= DAY_LIMIT || anchor.length >= ANCHOR_LIMIT) {
        setDayTxs({ rows: [], at: 0 });
        return;
      }
      setDayTxs({ rows: [...anchor, ...recent], at });
    };

    const prizeSeason = active || allSeasons[0] || null;
    const [, , reportRes] = await Promise.all([
      loadSeasonTxs(),
      loadDayTxs().catch((e) => {
        console.error("FinancePage last day postings failed", e);
        setDayTxs({ rows: [], at: 0 });
      }),
      prizeSeason
        ? apiFetch(`${API}/api/teams/${teamData.id}/finance-report?seasonId=${prizeSeason.id}`, { headers: authHeaders })
        : Promise.resolve(null),
    ]);
    if (prizeSeason && reportRes) {
      // #5242: !reportRes.ok daekker allerede networkError (apiFetch saetter
      // ok:false ogsaa ved transportfejl), saa dette konvergerer uaendret med
      // den tidligere kastede fejl der ramte den ydre catch.
      if (!reportRes.ok) {
        setLoadError(true);
        return;
      }
      const report = reportRes.data;
      // Kontrol af e4c14870: mangler præmieblokken, er tallene ukendte (streger), ikke 0.
      const prizes = report.prizes || null;
      setPrizeSummary({
        seasonId: prizeSeason.id,
        seasonNumber: prizeSeason.number,
        total: isAmount(prizes?.season_total) ? prizes.season_total : null,
        // Kontrol af f28a0093: løbene tælles af rækkerne (hvert løb én gang); serverens
        // race_count tæller også bonusposter uden løb.
        raceCount: Array.isArray(prizes?.rows) ? raceCountOf(prizes.rows) : null,
        allTimeTotal: isAmount(prizes?.all_time_total) ? prizes.all_time_total : null,
        rows: Array.isArray(prizes?.rows) ? prizes.rows : [],
      });
    }
    } catch (e) {
      // #1350: rejected request (netværk/auth) — vis retry-bar fejl i stedet for
      // at lade spinneren hænge for evigt.
      console.error("FinancePage loadAll failed", e);
      setLoadError(true);
    } finally {
      // Et nyere horisont-opslag slukker selv sin indlæsning.
      if (!forecastDeferred && forecastSeqAt === forecastSeq.current) setForecastLoading(false);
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

  // #4025 (#9523): rytteropdelingen af præmierne hentes først, når præmielinjen
  // foldes ud (include=prize_breakdown), og gemmes pr. sæson. Mens den hentes,
  // står løbene uden ryttere; fejler den, prøves der igen ved næste udfoldning.
  const [prizeBreakdownRows, setPrizeBreakdownRows] = useState(/** @type {Record<string, any[]>} */ ({}));
  const prizeBreakdownRequested = useRef(new Set());
  async function loadPrizeBreakdown(seasonId) {
    if (!seasonId || !teamId || prizeBreakdownRequested.current.has(seasonId)) return;
    prizeBreakdownRequested.current.add(seasonId);
    const { data: { session } } = await supabase.auth.getSession();
    const res = await apiFetch(`${API}/api/teams/${teamId}/finance-report?seasonId=${seasonId}&include=prize_breakdown`, {
      headers: { Authorization: `Bearer ${session?.access_token}` },
    });
    /** @type {any} */
    const report = res.data;
    const rows = res.ok ? report?.prizes?.rows : null;
    // Et fejlet opslag gemmes ikke som en tom opdeling (kontrol 17/12). Serveren giver
    // alle løb null, når opslaget fejler (api.js, finance-report); et enkelt løb uden
    // præmieresultater er også null og er ikke en fejl. Mangler feltet, eller er alle
    // løbs opdelinger null, prøves der igen ved næste udfoldning, og imens står kun
    // løbenes summer.
    const raceRows = Array.isArray(rows) ? rows.filter((row) => row?.race_id) : [];
    const failed = !Array.isArray(rows)
      || raceRows.some((row) => !("prize_breakdown" in row))
      || (raceRows.length > 0 && raceRows.every((row) => row.prize_breakdown == null));
    if (failed) {
      prizeBreakdownRequested.current.delete(seasonId);
      return;
    }
    setPrizeBreakdownRows((prev) => ({ ...prev, [seasonId]: rows }));
  }

  // #9447 (kontrol 17/12): præmierne i Historik følger sæsonvælgeren. En anden
  // sæson end den aktive hentes fra finance-report for den sæson; resultatet gemmes
  // med sin nøgle, så et gammelt svar aldrig vises under en ny sæson.
  const [historyPrizes, setHistoryPrizes] = useState(/** @type {{ key: string, summary: any, error: boolean } | null} */ (null));
  /** @type {any[]} */
  const seasonList = seasons;
  const activeSeasonId = seasonList.find((s) => s.status === "active")?.id ?? null;
  const prizeSeasonKey = txCategory === "prizes" && teamId && historySeasonId && historySeasonId !== ALL_SEASONS
    && historySeasonId !== activeSeasonId
    ? historySeasonId
    : null;
  useEffect(() => {
    if (!prizeSeasonKey || !teamId) return;
    let cancelled = false;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await apiFetch(`${API}/api/teams/${teamId}/finance-report?seasonId=${prizeSeasonKey}`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (cancelled) return;
      /** @type {any} */
      const report = res.data;
      const prizes = res.ok ? report?.prizes : null;
      setHistoryPrizes({
        key: prizeSeasonKey,
        error: !prizes,
        summary: prizes
          ? {
              seasonNumber: seasonList.find((s) => s.id === prizeSeasonKey)?.number ?? null,
              total: isAmount(prizes.season_total) ? prizes.season_total : null,
              raceCount: Array.isArray(prizes.rows) ? raceCountOf(prizes.rows) : null,
              allTimeTotal: isAmount(prizes.all_time_total) ? prizes.all_time_total : null,
              rows: Array.isArray(prizes.rows) ? prizes.rows : [],
            }
          : null,
      });
    })();
    return () => { cancelled = true; };
  }, [prizeSeasonKey, teamId, seasonList]);

  // #9447 (okon2): låste salg vises som én linje i balancekortet; hook FØR de
  // tidlige loading/error-returns nedenfor, så hook-rækkefølgen er den samme.
  const lockedSales = useLockedSales(/** @type {any} */ (team)?.balance);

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
        showMsg(errText, "error"); // Kontrol af d4382897: tom errorPrefix viste nøglen rå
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
    if (loanBlockReason) return;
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
        showMsg(errText, "error"); // Kontrol af d4382897: tom errorPrefix viste nøglen rå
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
    <div className="max-w-3xl mx-auto py-16">
      <div className="bg-cz-danger-bg border border-cz-danger/30 rounded-cz p-4 flex items-center justify-between gap-3"
        role="alert">
        <p className="text-cz-danger text-sm">{t("loadError.message")}</p>
        <Button variant="secondary" size="sm" onClick={loadAll}>{t("loadError.retry")}</Button>
      </div>
    </div>
  );

  // #9447: tom liste, når lånedata ikke er hentet; visningerne tjekker selv
  // loanData, så siden aldrig siger "ingen aktive lån" uden at vide det.
  // Kontrol af e4c14870: kendes lånene ikke (opslaget fejlede), står der aldrig "Ingen aktive lån".
  const knownLoans = activeLoansOf(loanData);
  const activeLoans = knownLoans ?? [];
  // #2304: total livstids-akkumuleret rente på tværs af aktive lån (gældskort-synlighed).
  // Kontrol af f28a0093: en ukendt rente på et lån gør summen ukendt (null), aldrig 0.
  const totalAccruedInterest = activeLoans.some((l) => !isAmount(l.accrued_interest))
    ? null
    : activeLoans.reduce((sum, l) => sum + l.accrued_interest, 0);
  // #1948: vis kun spiller-takbare lån (kort/langt). 'reset' (rentefrit, admin-givet til
  // minus-spillere efter præmie-fjernelse) og 'emergency' (auto-nødlån) må aldrig kunne
  // vælges eller optages af spillere — backend afviser dem også, dette skjuler dem i UI.
  const configs = (loanData?.configs || []).filter(c => c.loan_type === "short" || c.loan_type === "long");
  const selectedConfig = configs.find(c => c.loan_type === loanType);
  const loanAmountNum = loanAmount ?? 0;
  // #1012: max_principal/max_fee/max_total_debt kommer fra backend (samme formel
  // som serverens loft-validering — ingen klient-kopi der kan drifte).
  // #9479 (kontrol 17/12): er markedet lukket, holdet frosset, eller kendes det ikke,
  // kan der ikke lånes lige nu, og tallet står ikke (serveren afviser lånet).
  /** @type {any} */
  const teamInfo = team;
  // Kontrol af e4c14870: også serverens lånespærre for nye hold (alder eller løbsdage)
  // skal være klaret, før "Max lån lige nu" står (kun visningen; knappen blokeres ikke).
  const canBorrowNow = marketClosed === false && !teamInfo?.transfer_frozen && loanGate?.status === "allowed";
  // Kendt stop: årsagen står ved knappen. Ukendt status blokerer ikke (serveren afgør).
  // Kontrol af d4382897: lånespærren for nye hold blokerer aldrig knappen. Klienten skjuler
  // kun "Max lån lige nu"; serveren afgør lånet og sender sin egen besked (error.loanGate*),
  // som vises i submitLoan, når den afviser.
  const loanBlockReason = teamInfo?.transfer_frozen
    ? t("loans.take.blockedFrozen")
    : marketClosed === true
      ? t("loans.take.blockedMarketClosed")
      : null;
  const maxPrincipal = canBorrowNow ? selectedConfig?.max_principal ?? null : null;
  const exceedsMax = maxPrincipal != null && loanAmountNum > maxPrincipal;
  // #4025: pladsen under loftet er ikke det, man kan låne; gebyret tæller med.
  const maxLoan = canBorrowNow ? maxLoanNow(configs) : null;
  /** @type {any} */
  const loanInfo = loanData;
  const debtHeadroom = isAmount(loanInfo?.debt_ceiling) && isAmount(loanInfo?.total_debt)
    ? Math.max(0, loanInfo.debt_ceiling - loanInfo.total_debt)
    : null;
  const loanFeeNum = selectedConfig && isAmount(selectedConfig.origination_fee_pct) ? Math.round(loanAmountNum * selectedConfig.origination_fee_pct) : 0;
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
  // Postens navn: samme opslag som Historik-listen (#666), så "Seneste døgn" og
  // historikken altid kalder en postering det samme.
  const txName = (tx) => {
    const resolved = resolveLegacyFinanceMessage(tx);
    if (resolved.code) return renderBackendMessage(resolved, tBackend, txLabel(tx.type));
    if (resolved.typeKey) return t(resolved.typeKey, { defaultValue: txLabel(tx.type) });
    return resolved.fallback || txLabel(tx.type);
  };

  // #9447 (okon2): de tre kort på Overblik. Alt regnes i financeOverviewModel.ts,
  // som aldrig gætter et tal; mangler et felt, står linjen ikke.
  // Saldoen fra den fælles holdforespørgsel (samme som sidemenuen); null = ukendt, en streg.
  const balanceNow = sharedTeam?.balance ?? team?.balance ?? null;
  const balancePoints = balanceSeries(seasonTxs.rows, balanceNow, seasonTxs.at);
  const lastDay = lastDayChange(dayTxs.rows, dayTxs.at);
  const currentLedger = thisSeasonLedger(seasonSwitch, (prizeSummary.seasonId && prizeBreakdownRows[prizeSummary.seasonId]) || prizeSummary.rows, seasonTxs.rows, forecast?.inputs ?? null);
  // Seneste løb (kontrol af f28a0093): løbet med den nyeste præmiepost og hele
  // løbets beløb i sæsonen, ikke kun den nyeste post. Bonusposter uden løb tæller ikke.
  const latest = latestRace(prizeSummary.rows);
  const lastRace = latest
    ? { raceId: latest.raceId, name: latest.name || t("prizeList.fallbackName"), amount: latest.amount }
    : null;
  const nextLedger = nextSeasonLedger(forecast, seasonSwitch?.season?.next_number ?? null);
  // #4025: Overblikkets målinger går gennem financeEvents.ts, så den nye form
  // sender de samme hændelser som den gamle. Fold-ud har ingen hændelse i
  // kataloget endnu, så de sendes ikke; præmielinjens udfoldning henter dog
  // rytteropdelingen (#9523).
  const trackOverview = (event, props) => {
    if (event === "line_open" && props?.line === "prize" && props?.season === "current") {
      loadPrizeBreakdown(prizeSummary.seasonId);
    }
    if (event === "season_switch") {
      trackFinanceColumnToggled(props?.season === "current" ? "this_season" : "next_season");
    }
  };
  function loadHorizon(value) {
    seasonsAheadRef.current = value;
    setSeasonsAhead(value);
    refetchForecast(value);
  }
  // Spillerens eget valg af antal sæsoner tælles; at folde Flere sæsoner ud gør ikke.
  function changeHorizon(value) {
    trackFinanceHorizonChanged(value);
    loadHorizon(value);
  }

  return (
    <div className="max-w-4xl mx-auto">
      <OnboardingTour pageKey="finance" steps={tourSteps}
        onFinish={trackFinanceTourFinished} />

      <PageHeader
        title={t("page.title")}
        // Kontrol af e4c14870: undertitlen fra main er tilbage (T1-skabelonen har en undertitel).
        subtitle={t("page.subtitle")}
        actionsInTitleRow
        actions={
          // #9447 (okon2): kun titlen og spørgsmålstegnet, der starter rundvisningen.
          <button
            type="button"
            onClick={handleStartTour}
            aria-label={t("hint.showTour")}
            title={t("hint.showTour")}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-cz text-cz-2 transition-colors duration-150 hover:text-cz-1 focus-visible:outline-2 focus-visible:outline-cz-accent"
          >
            <HelpCircleIcon size={20} />
          </button>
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
          <TabList label={t("page.title")} className="mb-[10px]">
            <Tab value="overview">{t("tabs.overview")}</Tab>
            <Tab value="loans">{t("tabs.loans")}</Tab>
            <Tab value="sponsors">{t("tabs.sponsors")}</Tab>
            <Tab value="history">{t("tabs.history")}</Tab>
          </TabList>
        </div>

        {/* ───────────────────────────── Overblik ───────────────────────────── */}
        <TabPanel value="overview">
          {/* #9447 (ejerens tegning okon2): hvad har jeg, hvad får jeg, hvad skylder jeg.
              Samme rækkefølge på computer; kort 1 og 2 står side om side. */}
          <div className="flex flex-col gap-[10px]">
            <div className={`grid grid-cols-[minmax(0,1fr)] gap-[10px] md:grid-cols-2 md:items-start [&>*]:min-w-0 ${LEDGER_LAYOUT === "both" ? "lg:grid-cols-[minmax(0,1fr)]" : ""}`}>
              <FinanceBalanceCard
                balance={balanceNow}
                market={marketBalance}
                division={team?.division ?? null}
                points={balancePoints}
                lastDay={lastDay}
                lockedSales={lockedSales}
                txLabel={txName}
                lastRace={lastRace}
                onTrack={trackOverview}
              />
              <I18nReadyGate ns="dashboard">
                <div data-tour="finance-ledger">
                  <FinanceLedgerCard
                    nextSeasonNumber={seasonSwitch?.season?.next_number ?? null}
                    current={currentLedger}
                    next={nextLedger}
                    horizon={seasonsAhead}
                    onHorizon={changeHorizon}
                    forecastRows={seasonsAhead > 1 ? forecast?.forecasts ?? [] : []}
                    forecastSummary={seasonsAhead > 1 ? forecast?.summary ?? null : null}
                    onMoreSeasons={() => {
                      // Første udfoldning henter 2 sæsoner; vælger spilleren 1, bliver det ved det.
                      if (!horizonOpened.current && seasonsAhead < 2) loadHorizon(2);
                      horizonOpened.current = true;
                    }}
                    onTrack={trackOverview}
                    forecastLoading={forecastLoading}
                    forecastError={forecastError}
                    onForecastRetry={() => loadHorizon(seasonsAheadRef.current)}
                    layout={LEDGER_LAYOUT}
                    initialSeason={LEDGER_START}
                  />
                </div>
              </I18nReadyGate>
            </div>
            <FinanceWarnings warnings={forecast?.warnings} />
            <div data-tour="finance-loans">
              <FinanceLoanSummary loanData={loanData} accruedInterest={totalAccruedInterest} maxLoan={maxLoan} onOpenTab={openTab} />
            </div>
          </div>
        </TabPanel>

        {/* ───────────────────────────── Lån ───────────────────────────── */}
        <TabPanel value="loans">
          {/* #9447 (okon2): gæld, loft, plads under loftet og renten er flyttet hertil fra Overblik. */}
          <Card data-tour="finance-debt-ceiling" className="p-[14px] mb-4">
            <h2 className="text-cz-1 text-[15px] leading-[22px] font-semibold">{t("debt.label")}</h2>
            <DebtAmount loanData={loanData} />
            {isAmount(loanData?.debt_ceiling) && (
              <p className="text-cz-2 text-[13px] leading-[18px] tabular-nums mt-1">
                {t("debt.ceiling", { value: formatNumber(loanData.debt_ceiling) })}
              </p>
            )}
            {/* Som før: pladsen under loftet (loft minus gæld). Gebyret tæller med, så det
                er ikke det samme som det, man kan låne; det står på linjen herunder. */}
            {debtHeadroom != null && (
              <p className="text-cz-2 text-[13px] leading-[18px] tabular-nums">
                {t("debt.headroom", { value: formatNumber(debtHeadroom) })}
              </p>
            )}
            {/* #4025: det, man kan låne lige nu (gebyret tæller med), ikke pladsen under loftet. */}
            {maxLoan != null && (
              <p className="text-cz-2 text-[13px] leading-[18px] tabular-nums">
                {t("loans.take.maxBorrowable", { value: formatNumber(maxLoan) })}
              </p>
            )}
            {/* #2304: påløbet rente på de aktive lån. */}
            {totalAccruedInterest != null && totalAccruedInterest > 0 && (
              <p className="text-cz-warning-t text-[13px] leading-[18px] tabular-nums">
                {t("debt.accruedInterest", { value: formatNumber(totalAccruedInterest) })}
              </p>
            )}
            {/* Næste sæsons rente står her ved lånene, ikke som et minus i regnskabet. */}
            {Number(forecast?.projected_loan_interest) !== 0 && forecast?.projected_loan_interest != null && (
              <p className="text-cz-2 text-[13px] leading-[18px] tabular-nums mt-2">
                {t("dashboard:forecast.row.loanInterest")}: {formatNumber(Math.abs(forecast.projected_loan_interest))} CZ$.{" "}
                {t("dashboard:forecast.loanInterestDetail")}
              </p>
            )}
          </Card>

          {/* Aktive lån */}
          <Card className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-4">{t("loans.active.title")}</h2>
            {knownLoans == null ? (
              <p className="text-cz-3 text-sm">{t("debt.unavailable")}</p>
            ) : activeLoans.length === 0 ? (
              <p className="text-cz-3 text-sm">{t("loans.active.empty")}</p>
            ) : (
              <div className="flex flex-col gap-3">
                {activeLoans.map(loan => {
                  // #44: maxRepay = MIN(available_balance, amount_remaining). Penge låst i
                  // bud kan ikke bruges til at betale gæld (ellers ville auktioner kunne
                  // gå i minus ved finalization).
                  // Kontrol af f28a0093: er bindingen ukendt, faldes der ikke tilbage
                  // til den rå saldo; så står intet maksimum (maxRepay = null).
                  const spendable = marketBalance?.reservationKnown && marketBalance.value != null
                    ? Math.max(0, marketBalance.value)
                    : null;
                  const maxRepay = spendable == null || loan.amount_remaining == null
                    ? null
                    : Math.min(spendable, loan.amount_remaining);
                  // Kontrol af e4c14870: et beløb over et kendt maksimum afvises i feltet.
                  const repayTooHigh = repayId === loan.id && maxRepay != null && repayAmount != null && repayAmount > maxRepay;
                  const repayErrorId = `finance-repay-error-${loan.id}`;
                  const repayPct = isAmount(loan.amount_remaining) && isAmount(loan.principal)
                    ? Math.min(100, Math.round((loan.amount_remaining / ((loan.principal || 1) + (loan.origination_fee || 0))) * 100))
                    : null;
                  return (
                    <Card key={loan.id} className="bg-cz-subtle p-4">
                      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 mb-3">
                        <div className="min-w-0">
                          <p className="text-cz-1 font-medium text-sm break-words">
                            {loanLabel(loan.loan_type)}
                          </p>
                          <p className="text-cz-3 text-xs mt-0.5">{t("loans.active.createdAt", { when: timeAgo(loan.created_at) })}</p>
                        </div>
                        <div className="min-w-0 text-right">
                          <p className="text-cz-danger font-mono font-bold text-sm break-words">
                            {isAmount(loan.amount_remaining) ? `${formatNumber(loan.amount_remaining)} CZ$` : <UnknownAmount />}
                          </p>
                          <p className="text-cz-3 text-xs">{t("loans.active.remaining")}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3 text-center [&>*]:min-w-0 [&_p]:break-words">
                        <div>
                          <p className="text-cz-2 font-mono text-xs">{isAmount(loan.principal) ? formatNumber(loan.principal) : <UnknownAmount />}</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.principal")}</p>
                        </div>
                        <div>
                          {isAmount(loan.interest_rate) ? (
                          <p className="text-cz-2 font-mono text-xs">{(loan.interest_rate * 100).toFixed(0)}%</p>
                          ) : (
                            <p className="text-cz-2 font-mono text-xs"><UnknownAmount /></p>
                          )}
                          <p className="text-cz-3 text-xs">{t("loans.active.interestPerSeason")}</p>
                        </div>
                        <div>
                          <p className="text-cz-2 font-mono text-xs">{loan.seasons_remaining}</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.seasonsRemaining")}</p>
                        </div>
                        {/* #2304: livstids-akkumuleret rente, synlig så spilleren ser at et
                            lån man ikke afdrager bliver dyrere. */}
                        <div>
                          <p className="text-cz-warning font-mono text-xs">{isAmount(loan.accrued_interest) ? formatNumber(loan.accrued_interest) : <UnknownAmount />}</p>
                          <p className="text-cz-3 text-xs">{t("loans.active.accruedInterest")}</p>
                        </div>
                      </div>

                      {/* Progress bar — andel restgæld */}
                      {repayPct != null && (
                        <div className="mb-3">
                          <ProgressMeter value={repayPct} tone="danger" ariaLabel={t("loans.active.remaining")} />
                        </div>
                      )}

                      {repayId === loan.id ? (
                        <div>
                        {/* Kontrol af f28a0093: afdragsfeltet har en rigtig label. */}
                        <label htmlFor={`finance-repay-${loan.id}`} className="block text-cz-3 text-xs mb-1 break-words">
                          {t("loans.active.repayAmountLabel")}
                        </label>
                        <div className="flex gap-2 items-start">
                          <AmountInput id={`finance-repay-${loan.id}`} value={repayAmount}
                            onValueChange={v => setRepayAmount(v)}
                            aria-invalid={repayTooHigh || undefined}
                            aria-describedby={repayTooHigh ? repayErrorId : undefined}
                            placeholder={maxRepay != null && maxRepay > 0
                              ? t("loans.active.startRepayMaxPlaceholder", { value: formatNumber(maxRepay) })
                              : t("loans.active.repayPlaceholder")}
                            wrapperClassName="flex-1"
                            className={`${controlClass({ size: "sm" })} w-full`} />
                          <Button variant="primary" size="sm" onClick={() => handleRepay(loan.id, repayAmount)}
                            disabled={repaying || repayAmount == null || repayAmount < 1 || repayTooHigh}>
                            {repaying ? t("loans.active.repayingBtn") : t("loans.active.repayBtn")}
                          </Button>
                          <Button variant="ghost" size="sm"
                            onClick={() => { setRepayId(null); setRepayAmount(null); }}
                            aria-label={t("loans.active.cancelRepayAria")}>
                            <XIcon size={14} aria-hidden />
                          </Button>
                        </div>
                        {repayTooHigh && (
                          <p id={repayErrorId} role="alert" className="text-cz-danger text-xs mt-1 break-words">
                            {t("loans.active.repayExceedsMax", { value: formatNumber(maxRepay) })}
                          </p>
                        )}
                        </div>
                      ) : (
                        <RepayButton
                          maxRepay={maxRepay}
                          t={t}
                          onStart={() => { setRepayId(loan.id); setRepayAmount(/** @type {any} */ (maxRepay != null && maxRepay > 0 ? maxRepay : null)); }}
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
            {/* Kontrol af f28a0093: et fejlet opslag er ikke "ingen konfiguration". */}
            {!loanData ? (
              <p className="text-cz-3 text-sm">{t("debt.unavailable")}</p>
            ) : configs.length === 0 ? (
              <p className="text-cz-3 text-sm">{t("loans.take.noConfig", { division: team?.division })}</p>
            ) : (
              <form onSubmit={handleTakeLoan}>
                {/* #9479 (kontrol 17/12): labels er koblet til felterne, og lange navne og
                    beløb kan bryde (én kolonne på smalle skærme). */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4 [&>*]:min-w-0">
                  <div>
                    <label htmlFor="finance-loan-type" className="block text-cz-3 text-xs mb-1 break-words">{t("loans.take.typeLabel")}</label>
                    <Select id="finance-loan-type" value={loanType} onChange={e => setLoanType(e.target.value)} className="w-full">
                      {configs.map(c => (
                        <option key={c.loan_type} value={c.loan_type}>{loanLabel(c.loan_type)}</option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label htmlFor="finance-loan-amount" className="block text-cz-3 text-xs mb-1 break-words">{t("loans.take.amountLabel")}</label>
                    <AmountInput id="finance-loan-amount" value={loanAmount}
                      onValueChange={changeLoanAmount}
                      placeholder={t("loans.take.amountPlaceholder")}
                      className={`${controlClass()} w-full`} />
                  </div>
                </div>

                {/* #1012: max lånbart lige nu (gebyr-inkl.) — tal fra serverens egen formel */}
                {maxPrincipal != null && (
                  maxPrincipal > 0 ? (
                    <div className="flex items-center justify-between gap-2 -mt-2 mb-4">
                      <p className="min-w-0 break-words text-cz-3 text-xs leading-snug">
                        {/* Den valgte lånetypes max, under sit eget navn: "Max lån lige nu"
                            øverst er det største på tværs af lånetyperne. */}
                        {t("loans.take.maxForType", { value: formatNumber(maxPrincipal) })}
                        <br />
                        <span className="text-cz-2">
                          {/* Kontrol af e4c14870: ukendt gebyr, gæld eller loft er en streg, aldrig 0. */}
                          {t("loans.take.maxBorrowableDetail", {
                            fee: isAmount(selectedConfig.max_fee) ? formatNumber(selectedConfig.max_fee) : "–",
                            // Kontrol af d4382897: serverens max_total_debt er kun det nye lån med
                            // gebyr. Teksten siger, hvad gælden rammer, så den nuværende gæld lægges til.
                            total: isAmount(selectedConfig.max_total_debt) && isAmount(loanInfo?.total_debt)
                              ? formatNumber(loanInfo.total_debt + selectedConfig.max_total_debt)
                              : "–",
                            ceiling: isAmount(selectedConfig.debt_ceiling) ? formatNumber(selectedConfig.debt_ceiling) : "–",
                          })}
                        </span>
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
                      {t("loans.take.maxZero", { ceiling: isAmount(selectedConfig.debt_ceiling) ? formatNumber(selectedConfig.debt_ceiling) : "–" })}
                    </p>
                  )
                )}

                {selectedConfig && loanAmountNum > 0 && (
                  <div className="bg-cz-subtle border border-cz-border rounded-cz p-3 mb-4">
                    <div className="grid grid-cols-3 gap-2 text-center text-xs">
                      <div>
                        {isAmount(selectedConfig.origination_fee_pct) ? (
                        <p className="text-cz-3">{t("loans.take.feeLabel", { pct: (selectedConfig.origination_fee_pct * 100).toFixed(0) })}</p>
                        ) : (
                          <p className="text-cz-3">{t("loans.take.feeLabel", { pct: "–" })}</p>
                        )}
                        <p className="text-cz-2 font-mono mt-0.5">
                          {isAmount(selectedConfig.origination_fee_pct) ? t("loans.take.feeValue", { value: formatNumber(loanFeeNum) }) : <UnknownAmount />}
                        </p>
                      </div>
                      <div>
                        <p className="text-cz-3">{t("loans.take.interestLabel")}</p>
                        {isAmount(selectedConfig.interest_rate_pct) ? (
                        <p className="text-cz-2 font-mono mt-0.5">{t("loans.take.interestValue", { pct: (selectedConfig.interest_rate_pct * 100).toFixed(0) })}</p>
                        ) : (
                          <p className="text-cz-2 font-mono mt-0.5"><UnknownAmount /></p>
                        )}
                      </div>
                      <div>
                        <p className="text-cz-3">{t("loans.take.totalLabel")}</p>
                        <p className="text-cz-accent-t font-mono mt-0.5">
                          {isAmount(selectedConfig.origination_fee_pct) ? t("loans.take.totalValue", { value: formatNumber(loanRisk.totalOwed) }) : <UnknownAmount />}
                        </p>
                      </div>
                    </div>
                    {exceedsMax && (
                      <p className="text-cz-danger text-xs mt-2 text-center leading-snug">
                        {t("loans.take.exceedsMax", { value: formatNumber(maxPrincipal) })}
                      </p>
                    )}
                  </div>
                )}

                <TakeLoanSubmit t={t} busy={takingLoan} blockReason={loanBlockReason}
                  disabled={takingLoan || !loanAmount || exceedsMax} />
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
                  { key: "origination_fee_pct", header: t("loans.terms.headers.fee"), numeric: true, render: (/** @type {any} */ c) => isAmount(c.origination_fee_pct) ? formatNumber(c.origination_fee_pct, { style: "percent", maximumFractionDigits: 0 }) : <UnknownAmount /> },
                  { key: "interest_rate_pct", header: t("loans.terms.headers.interest"), numeric: true, render: (/** @type {any} */ c) => isAmount(c.interest_rate_pct) ? formatNumber(c.interest_rate_pct, { style: "percent", maximumFractionDigits: 0 }) : <UnknownAmount /> },
                  { key: "seasons", header: t("loans.terms.headers.seasons"), numeric: true },
                  { key: "debt_ceiling", header: t("loans.terms.headers.debtCeiling"), numeric: true, render: (/** @type {any} */ c) => isAmount(c.debt_ceiling) ? `${formatNumber(c.debt_ceiling)} CZ$` : <UnknownAmount /> },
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

          {/* #9447 (okon2): løbspræmierne og præmierne for alle sæsoner står under filteret
              Præmier. Kortet følger sæsonvælgeren ("Alle" og den aktive sæson: den aktive
              sæsons præmier) og står også, når sæsonen ingen præmier har, så summen for
              alle sæsoner aldrig forsvinder (kontrol 17/12). */}
          {txCategory === "prizes" && (() => {
            if (!prizeSeasonKey) return <FinancePrizeTable summary={prizeSummary} timeAgo={timeAgo} />;
            if (historyPrizes?.key !== prizeSeasonKey) return null;
            if (historyPrizes.error) {
              return <p role="alert" className="mb-4 text-cz-danger text-xs">{t("history.txLoadError")}</p>;
            }
            return <FinancePrizeTable summary={historyPrizes.summary} timeAgo={timeAgo} />;
          })()}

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
                  const txAmount = /** @type {any} */ (tx).amount;
                  const rowInner = (
                    <>
                      <div className="flex-1 min-w-0 pe-3">
                        {/* Kontrol af e4c14870: lange navne brydes, de afkortes ikke. */}
                        <p className="text-cz-2 text-xs [overflow-wrap:anywhere]">{(() => {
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
                      {/* Kontrol af e4c14870: et ukendt beløb er en streg, aldrig +0. */}
                      {isAmount(txAmount) ? (
                        <p className={`font-mono text-sm font-bold shrink-0 whitespace-nowrap ${txAmount >= 0 ? "text-cz-success" : "text-cz-danger"}`}>
                          {txAmount >= 0 ? "+" : ""}{formatNumber(txAmount)} CZ$
                        </p>
                      ) : (
                        <p className="font-mono text-sm shrink-0 text-cz-2"><UnknownAmount /></p>
                      )}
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
