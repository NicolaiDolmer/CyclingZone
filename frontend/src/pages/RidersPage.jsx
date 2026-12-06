import { useState, useEffect, useLayoutEffect, useRef, useCallback, useId } from "react";
import { useTranslation } from "react-i18next";
import RiderFilters, { DEFAULT_FILTERS } from "../components/RiderFilters";
import { fetchRidersPage } from "../lib/useRiderFilters";
import { EMPTY_HIDDEN_RIDER_SCOPE, HIDDEN_RIDER_ID_CAP, isAdminProfile, loadAdminHiddenRiderScope } from "../lib/riderDbScope.ts";
import { useUserProfile } from "../lib/userProfile.jsx";
import { ABILITY_STATS as STATS } from "../lib/abilities";
import {
  filtersToSearchParams,
  initialFiltersFromUrlOrSession,
  searchParamsToFilters,
  saveFiltersToSession,
} from "../lib/ridersUrlState";
import { supabase } from "../lib/supabase";
import { loadRiderNationalities } from "../lib/riderNationalities.ts";
import { statPlateStyle } from "../lib/statColor";
import AbilityValue from "../components/ui/AbilityValue.tsx";
import { riderOverallRating } from "../lib/riderRating";
import { useTypeColumnLabel } from "../lib/useTypeColumnLabel.ts";
import { useIsMobileViewport } from "../hooks/useMediaQuery.ts";
import { WithBestRole } from "../components/rider/BestRoleTag.jsx";
import { useNavigate, Link, useSearchParams, useLocation, useNavigationType } from "react-router";
import NationCell from "../components/rider/NationCell";
import { logEvent } from "../lib/logEvent.js";
import { tableControlPayload } from "../components/ui/tableTitleBar.ts";
import RiderNameCell from "../components/rider/RiderNameCell";
import { riderShortName } from "../lib/riderName.ts";
import RiderBadges from "../components/rider/RiderBadges";
import RiderTypeBadge from "../components/rider/RiderTypeBadge";
import ScoutablePotentiale from "../components/rider/ScoutablePotentiale.jsx";
import { fetchPlayerFeatureFlags } from "../lib/playerFeatureFlags.js";
import {
  FLAG_WAIT_CAP_MS,
  decideEngine,
  defaultEngineStorage,
  engineAfterCap,
  readCachedEngine,
  writeCachedEngine,
} from "../lib/riderTableEngine.ts";
import { useScouting } from "../lib/useScouting.js";
import TeamCell from "../components/rider/TeamCell";
import { ageBadgeKey, getRiderAge, seasonNumberFromReferenceYear } from "../lib/riderAge";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { getRiderMarketValue, getRiderSalary } from "../lib/marketValues.js";
import RidersEmptyState from "../components/RidersEmptyState";
import OnboardingTour from "../components/OnboardingTour";
import WatchlistStar from "../components/WatchlistStar";
import SavedFilters from "../components/filters/SavedFilters.tsx";
import { CompareToggle, CompareBar, MAX_COMPARE } from "../components/CompareSelection";
import StatsToggle from "../components/StatsToggle";
import useStatsToggle from "../lib/useStatsToggle";
import { startTour } from "../lib/onboardingTour";
import { formatNumber } from "../lib/intl";
import { cycleSortState } from "../lib/riderSort";
import { loadWithRetry } from "../lib/lazyWithRetry.js";
import { reputationSortKey } from "../lib/reputationSort.ts";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import { useRiderReputation } from "../lib/useRiderReputation.ts";
import { riderReputationBandKey, riderReputationValue } from "../lib/riderReputationView.ts";
import {
  ExchangeIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  InfoIcon,
  Select,
  Button,
  PageHeader,
  DataTable,
  EmptyState,
  ErrorState,
  Skeleton,
  SkeletonLines,
  BikeIcon,
  ToastViewport,
} from "../components/ui";
import { buttonClass } from "../components/ui/buttonStyles.js";
import { useAccountColumnChoice } from "../lib/accountColumnChoice.ts";

const API = import.meta.env.VITE_API_URL;

// #8 — filtre persisteres i URL (primær) + sessionStorage (fallback) så de
// overlever navigation til rytter-detalje og tilbage.
const FILTER_DEFAULTS = { ...DEFAULT_FILTERS, page: 1 };

// #9065: på telefon sorteres efter Rating som standard (computer beholder
// Værdi). Afgøres én gang ved mount, så URL'ens udeladte standardværdier ikke
// skifter betydning, hvis vinduet krydser 640px undervejs.
const MOBILE_SORT_QUERY = "(max-width: 640px)";
export function filterDefaultsForViewport(isMobile) {
  return isMobile ? { ...FILTER_DEFAULTS, sort: "rating", sort_dir: "desc" } : FILTER_DEFAULTS;
}
function initialFilterDefaults() {
  const mobile = typeof window !== "undefined" && Boolean(window.matchMedia?.(MOBILE_SORT_QUERY).matches);
  return filterDefaultsForViewport(mobile);
}

function ReputationValue({ rider, enabled, t }) {
  const value = riderReputationValue(rider, enabled);
  const bandKey = riderReputationBandKey(rider, enabled);
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className="text-cz-2 font-mono text-xs">{value == null ? "—" : Math.round(value)}</span>
      {enabled && bandKey && <span className="text-cz-3 text-3xs uppercase">{t(`table.${bandKey}`)}</span>}
    </span>
  );
}

// Onboarding v2 Slice 1b — tour-trin på /riders (aktiveres fra Dashboard "Vis mig hvordan").
// Bygges fra t() ved render-tid, så sproget følger den aktive locale (Refs #487).
function buildRidersTourSteps(t) {
  return [
    {
      target: "[data-tour='riders-filters']",
      title: t("tour.filters.title"),
      body: t("tour.filters.body"),
    },
    {
      target: "[data-tour='riders-list']",
      title: t("tour.list.title"),
      body: t("tour.list.body"),
    },
    {
      target: "[data-tour='riders-watchlist']",
      title: t("tour.watchlist.title"),
      body: t("tour.watchlist.body"),
    },
  ];
}

// Stat-kolonner = de 15 CZ-evner (delt config lib/abilities.js, importeret som STATS).
// #1529: erstattede de 14 PCM stat_*-kolonner — visningen viser nu evner.

// #2849 bølge 2: DataTable's indbyggede sortable-header (sortKey/onSort) afløser
// den tidligere delte SortTh-komponent på denne side — samme cyklus-logik
// (cycleSortState), blot trigget af DataTable i stedet for en per-kolonne <th>.

// #1592: nye spillere kan ikke afkode de 15 evne-koder (CLM/TT/FLT/…) i kolonne-
// overskrifterne, og det blokerer det første rytter-valg. Hver stat-header får en
// `title`-tooltip med det fulde navn, og denne kollapsbare legende giver en altid-
// tilgængelig oversigt over alle koder → fulde navne. Begge genbruger samme kilde
// (rider:racePreview.derived.*), så tooltip og legende aldrig kan drifte fra hinanden.
function AbilityLegend({ t, tRider }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 text-cz-3 hover:text-cz-2 text-xs transition-colors"
      >
        {/* #4628: "?" i en boks var en tekst-glyf brugt som ikon (TASTE P7). */}
        <InfoIcon size={13} aria-hidden="true" />
        {t("abilityLegend.toggle")}
        {open ? <ChevronUpIcon size={12} aria-hidden="true" /> : <ChevronDownIcon size={12} aria-hidden="true" />}
      </button>
      {open && (
        <dl className="mt-2 p-3 bg-cz-subtle border border-cz-border rounded-cz max-w-3xl
          grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5">
          {STATS.map(({ key, label }) => (
            <div key={key} className="flex items-baseline gap-2 text-xs min-w-0">
              <dt className="font-mono text-3xs text-cz-accent-t/80 w-9 shrink-0">{label}</dt>
              <dd className="text-cz-2 truncate">{tRider(`racePreview.derived.${key}`)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

// Mobil-sorterings-kontrol (#9): på mobil er de fleste sortérbare kolonne-headers
// skjult (DataTable's `fold`), så Nation/Hold/Status/Type ikke kan sorteres.
// Denne select + retnings-toggle eksponerer NØJAGTIG de samme sort-nøgler som
// desktop-headerne og skriver til samme filters.sort/sort_dir via handleSort —
// ingen ny sort-logik. Synlig kun under sm-breakpointet (`sm:hidden`).
function MobileSortControl({ sort, sortDir, onSort, statCols, t, reputationOn, potentialSortOn, potentialLabel }) {
  const typeColumnLabel = useTypeColumnLabel(); // #6853: samme naturlige rolle-label som desktop
  // Samme nøgler + rækkefølge som desktop-kolonnerne (RidersPage's `columns`).
  // Labels genbruger table.*-nøglerne; stat-options bruger de internationale
  // korte evne-labels (oversættes ikke, jf. #487).
  const baseOptions = [
    { key: "firstname", label: t("table.rider") },
    { key: "nationality_code", label: t("table.nation") },
    { key: "rating", label: t("table.rating") },
    { key: "team_id", label: t("table.team") },
    { key: "is_u25", label: t("table.badges") },
    { key: "primary_type", label: typeColumnLabel },
    { key: "value", label: t("table.value") },
    ...(potentialSortOn ? [{ key: "potential", label: potentialLabel }] : []),
    { key: "salary", label: t("table.salary") },
    { key: reputationOn ? "reputation" : "popularity", label: t(reputationOn ? "table.reputationLabel" : "table.popularity") },
  ];
  const options = [...baseOptions, ...statCols.map(({ key, label }) => ({ key, label }))];
  const dirAria = sortDir === "desc" ? t("mobileSort.descAria") : t("mobileSort.ascAria");

  return (
    <div className="sm:hidden flex items-end gap-2 mb-3">
      <label className="flex-1 min-w-0">
        <span className="block text-cz-3 text-3xs uppercase tracking-wider mb-1">{t("mobileSort.label")}</span>
        <Select size="sm" value={sort} onChange={e => onSort(e.target.value)} className="w-full">
          {options.map(({ key, label }) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
      </label>
      <button
        type="button"
        onClick={() => onSort(sort)}
        aria-label={dirAria}
        title={dirAria}
        className="shrink-0 flex items-center justify-center px-3 py-[7px] rounded-cz border border-cz-border
          bg-cz-subtle text-cz-2 hover:text-cz-1 transition-colors"
      >
        {sortDir === "desc"
          ? <ArrowDownIcon size={16} aria-hidden="true" />
          : <ArrowUpIcon size={16} aria-hidden="true" />}
      </button>
    </div>
  );
}

// #9074: flaget vælger tabel-motoren. Begge får samme props; kun TanStack-
// tabellen kender kolonnevælgerens skjulte kolonner (columnVisibility). Motoren
// hentes kun, når flaget er tændt, så flag-off koster ingen bytes.
// G: motoren vælges først, når modulet er hentet, og tegnes så direkte (ingen
// React.lazy/Suspense). En lazy-komponent suspenderer ved første render, selv om
// modulet er hentet, og fallback'en (den gamle tabel) nåede at tegne rytterne
// i ~40 ms (målt 5/12 med husket svar).
/** @type {any} */
let LoadedTanstackDataTable = null;
const loadTanstackDataTable = () =>
  loadWithRetry(() =>
    import("../components/ui/dataTable/TanstackDataTable.tsx").then((m) => ({ default: m.TanstackDataTable })),
  ).then((m) => {
    LoadedTanstackDataTable = m.default;
  });
/** @param {{ tanstack: boolean, hiddenColumns: Set<string> } & Record<string, any>} props */
function RidersTable({ tanstack, hiddenColumns, ...props }) {
  /** @type {any} */
  const tableProps = props;
  if (!tanstack || !LoadedTanstackDataTable) return <DataTable {...tableProps} />;
  return <LoadedTanstackDataTable {...tableProps} hiddenColumns={hiddenColumns} />;
}

export default function RidersPage() {
  const { t } = useTranslation("riders");
  const { t: tCommon } = useTranslation("common");
  const { t: tRider } = useTranslation("rider"); // #1592: fulde evne-navne til tooltips + legende
  const reputationOn = useRiderReputation();
  const { t: tTypes } = useTranslation("riderTypes"); // #8280: korte type-navne i telefonens type-kolonne
  const isMobile = useIsMobileViewport();
  const typeColumnLabel = useTypeColumnLabel(); // #5435
  const navigate = useNavigate();
  // #3071: sæson-referenceår til alders-visning/badges/filtre (se riderAge.js).
  const seasonYear = useActiveSeasonYear();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const filterWriterId = useId();
  const scouting = useScouting();
  const [potentialSortOn, setPotentialSortOn] = useState(false);
  // #9074: tabellen på den fælles TanStack-DataTable bag tanstack_table_9074 (off = som i dag).
  // G: motoren vælges, før rytterne tegnes, og skifter aldrig bagefter (lib/riderTableEngine.ts).
  // null = ikke valgt endnu (tabellen står i indlæsning). Et husket svar vælger straks;
  // ellers ventes højst FLAG_WAIT_CAP_MS, så tegnes den nuværende tabel.
  const [engine, setEngine] = useState(/** @type {() => boolean | null} */ (() => {
    const cached = readCachedEngine(defaultEngineStorage());
    return cached === true ? null : cached; // tændt: først når motoren er hentet
  }));
  const tanstackOn = engine === true;
  const flagsReady = engine !== null;
  const rowsShownRef = useRef(false);
  useEffect(() => {
    let current = true;
    const choose = (on) => {
      if (!current) return;
      setEngine((prev) => decideEngine(prev, on, rowsShownRef.current));
    };
    // Tændt: motoren hentes, før den vælges, så den gamle tabel aldrig når at
    // tegne rytterne først.
    // Det nyeste bud vinder: et friskt "slukket" må ikke overhales af et husket
    // "tændt", hvis motoren bliver færdig med at hente bagefter.
    let latest = 0;
    const chooseLoaded = (on) => {
      const mine = ++latest;
      if (!on) return choose(false);
      return loadTanstackDataTable().then(
        () => { if (mine === latest) choose(true); },
        () => { if (mine === latest) choose(false); },
      );
    };
    if (readCachedEngine(defaultEngineStorage()) === true) chooseLoaded(true);
    const cap = setTimeout(() => {
      if (current) setEngine((prev) => engineAfterCap(prev));
    }, FLAG_WAIT_CAP_MS);
    fetchPlayerFeatureFlags()
      .then((flags) => {
        if (!current) return;
        setPotentialSortOn(flags.potential_estimate_display === true);
        const on = flags.tanstack_table_9074 === true;
        writeCachedEngine(defaultEngineStorage(), on);
        return chooseLoaded(on);
      })
      .catch(() => {});
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, []);
  const [riders, setRiders] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [watchlist, setWatchlist] = useState(new Set());
  const [activeAuctionRiders, setActiveAuctionRiders] = useState(new Set());
  const [userId, setUserId] = useState(null);
  // #9118: admin ser spillerens rytterliste. Rollen kommer fra den delte
  // brugerprofil, så spillere hverken får et ekstra kald eller venter. For admin
  // er mængden null, mens den hentes (listen venter). Se riderDbScope.ts.
  const { profile: viewerProfile } = useUserProfile();
  const viewerIsAdmin = isAdminProfile(viewerProfile);
  const [hiddenScope, setHiddenScope] = useState(
    /** @type {import("../lib/riderDbScope.ts").HiddenRiderScope | null} */ (EMPTY_HIDDEN_RIDER_SCOPE),
  );
  const [filterDefaults] = useState(initialFilterDefaults);
  const [filters, setFilters] = useState(() =>
    initialFiltersFromUrlOrSession(searchParams, filterDefaults),
  );
  const currentSearch = searchParams.toString();
  const [lastSearch, setLastSearch] = useState(currentSearch);
  // #5292: history can change the URL without unmounting this page. Restore
  // before effects run, so stale filters cannot overwrite the history entry.
  // Our own REPLACE can arrive after newer typing. Identify its writer rather
  // than comparing it to current input, or an older query can undo a clear.
  // POP must restore history even when that entry was originally written here.
  if (lastSearch !== currentSearch) {
    setLastSearch(currentSearch);
    const ownWrite = navigationType === "REPLACE" && location.state?.ridersFilterWriter === filterWriterId;
    if (!ownWrite && filtersToSearchParams(filters, filterDefaults).toString() !== currentSearch) {
      setFilters(searchParamsToFilters(searchParams, filterDefaults));
    }
  }
  const [nationalities, setNationalities] = useState([]);
  const [myTeam, setMyTeam] = useState(null);
  // #9116: holdets id til de gemte filtre (myTeam er utypet null-state).
  const myTeamId = /** @type {{ id?: string } | null} */ (myTeam)?.id ?? null;
  const [showEmptyState, setShowEmptyState] = useState(false);
  const [compareIds, setCompareIds] = useState([]);
  // #3012: fejl-feedback når en watchlist-toggle fejler, så den ikke tavst
  // divergerer fra serveren (spilleren så en stjerne der ikke rørte sig ved
  // næste reload, uden nogensinde at få at vide hvorfor — samme klasse fejl
  // som AuctionsPage.toggleWatchlist, #1351).
  const [toasts, setToasts] = useState([]);

  function dismissToast(id) {
    setToasts(prev => prev.filter(item => item.id !== id));
  }

  function showWatchlistError() {
    const id = `watchlist-error-${Date.now()}`;
    setToasts(prev => [...prev, { id, tone: "danger", title: t("watchlistToggleFailed") }]);
  }

  // #1006: skjul/vis stats-kolonner — samme mønster som auktionssiden, men
  // "omvendt" default: alle stats er synlige, og man klikker dem FRA.
  const deviceStats = useStatsToggle({
    storageKey: "cz-riders-visible-stats",
    defaultVisible: STATS.map(s => s.key),
  });
  // #9074: bag flaget gemmes evne-kolonnernes valg på kontoen (følger spilleren
  // på alle enheder); det gamle valg på enheden er startpunktet.
  const accountStats = useAccountColumnChoice(
    "table_hidden_columns_rider_database",
    STATS.map(s => s.key),
    "cz-riders-visible-stats",
    tanstackOn,
  );
  const { visibleStats, toggleStat, showAll, hideAll } = tanstackOn
    ? { visibleStats: accountStats.visible, toggleStat: accountStats.toggle, showAll: accountStats.showAll, hideAll: accountStats.hideAll }
    : deviceStats;
  const visibleStatCols = STATS.filter(s => visibleStats.has(s.key));

  const ridersTourSteps = buildRidersTourSteps(t);

  function toggleCompare(riderId) {
    setCompareIds(prev => {
      if (prev.includes(riderId)) return prev.filter(id => id !== riderId);
      if (prev.length >= MAX_COMPARE) return prev;
      return [...prev, riderId];
    });
  }

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return;
      setUserId(user.id);
      supabase.from("rider_watchlist").select("rider_id").eq("user_id", user.id)
        .then(({ data }) => setWatchlist(new Set((data || []).map(w => w.rider_id))));
    });
  }, []);

  // Onboarding v2 Slice 1b — load own team + first_rider_owned-status for empty-state
  useEffect(() => {
    async function loadOnboardingContext() {
      const [{ data: { user } }, { data: { session } }] = await Promise.all([
        supabase.auth.getUser(),
        supabase.auth.getSession(),
      ]);
      if (!user) return;
      const { data: team } = await supabase.from("teams")
        .select("id, balance, division")
        .eq("user_id", user.id).maybeSingle();
      if (team) setMyTeam(team);
      const token = session?.access_token;
      if (!token) return;
      try {
        const res = await fetch(`${API}/api/me/onboarding-progress`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const prog = await res.json();
        const firstRider = prog.steps?.find(s => s.key === "first_rider_owned");
        setShowEmptyState(firstRider ? !firstRider.done : false);
      } catch {
        // best-effort — empty-state forbliver skjult ved fejl
      }
    }
    loadOnboardingContext();
  }, []);

  useEffect(() => {
    // #8797: distinct i databasen (viewet), ikke over afkortede rytterrækker.
    loadRiderNationalities(supabase).then((codes) => { if (codes.length) setNationalities(codes); });
  }, []);

  // #3012: læs { error } fra begge writes. Var tidligere en tavs fejl — UI'et
  // flippede stjernen kun EFTER den awaitede skrivning, men ignorerede om den
  // fejlede, så en afvist insert/delete lod stjernen stå forkert indtil reload.
  async function toggleWatchlist(riderId) {
    if (!userId) return;
    if (watchlist.has(riderId)) {
      const { error } = await supabase.from("rider_watchlist").delete().eq("user_id", userId).eq("rider_id", riderId);
      if (error) {
        showWatchlistError();
        reportActionFailure("rider_watchlist_toggle", { reason: error.message, context: { riderId, op: "delete" } });
        return;
      }
      setWatchlist(prev => { const s = new Set(prev); s.delete(riderId); return s; });
    } else {
      const { error } = await supabase.from("rider_watchlist").insert({ user_id: userId, rider_id: riderId });
      if (error) {
        showWatchlistError();
        reportActionFailure("rider_watchlist_toggle", { reason: error.message, context: { riderId, op: "insert" } });
        return;
      }
      setWatchlist(prev => new Set([...prev, riderId]));
    }
  }

  // #4448: memoized så mount-/filter-effekten kan liste den i sit dependency-
  // array. Realtime-refetchen nedenfor bliver ved at gå gennem loadRidersRef —
  // den må IKKE gen-subscribe hver gang filtrene ændrer sig.
  const displaySort = filters.sort === "potential" && !potentialSortOn
    ? filterDefaults.sort
    : reputationSortKey(filters.sort, reputationOn);
  useEffect(() => {
    if (!viewerIsAdmin) {
      setHiddenScope(EMPTY_HIDDEN_RIDER_SCOPE);
      return undefined;
    }
    let cancelled = false;
    setHiddenScope(null);
    loadAdminHiddenRiderScope(supabase).then((scope) => {
      if (!cancelled) setHiddenScope(scope);
    });
    return () => { cancelled = true; };
  }, [viewerIsAdmin]);

  const loadSequence = useRef(0);
  const loadRiders = useCallback(async ({ silent = false } = {}) => {
    if (hiddenScope === null) return;
    const request = ++loadSequence.current;
    if (!silent) { setLoading(true); setError(null); }
    // Evnerne hentes via join + flades op på rytter-objektet i fetchRidersPage (#1529).
    // #3622: popularity tilføjet — samme rå kolonne som bestyrelsens star-score
    // (boardIdentity.calculateRiderStarScore) læser. Klient-grant findes allerede
    // (2026-06-10-riders-potentiale-column-privilege.sql grantede alt undtagen
    // potentiale), så ingen ny migration er nødvendig.
    const riderSelect = "id, firstname, lastname, birthdate, salary, market_value, prize_earnings_bonus, current_production_value, is_u25, nationality_code, primary_type, secondary_type, popularity, reputation, team:team_id(id, name), pending_team:pending_team_id(id, name)";
    try {
      const { rows, count } = await fetchRidersPage(supabase, {
        filters: { ...filters, sort: displaySort }, page: filters.page, pageSize: 50, riderSelect, seasonYear, hiddenRiderIds: hiddenScope.ids,
      });
      if (request !== loadSequence.current) return;
      setRiders(rows);
      setTotal(count);
      // Publish the search independently. Only query auction status for visible riders.
      setActiveAuctionRiders(new Set());
      if (rows.length === 0) return;
      void Promise.resolve(supabase.from("auctions").select("rider_id")
        .in("status", ["active", "extended"]).in("rider_id", rows.map(row => row.id)))
        .then(({ data, error: auctionError }) => {
          if (request !== loadSequence.current) return;
          if (auctionError) {
            console.error("load rider auction badges failed:", auctionError.message);
            return;
          }
          setActiveAuctionRiders(new Set((data ?? []).map(auction => auction.rider_id)));
        })
        .catch((auctionError) => {
          if (request === loadSequence.current) {
            console.error("load rider auction badges failed:", auctionError);
          }
        });
    } catch (err) {
      if (request !== loadSequence.current) return;
      console.error("loadRiders failed:", err.message);
      // #2849 bølge 2 (audit-fund): en fejlet HOVED-fetch (ikke-silent) surfaces nu
      // som ErrorState i stedet for en tavst tømt liste. Den stille realtime-refetch
      // (silent=true, se herunder) logger fortsat kun — en transient hikke i den
      // skal ikke erstatte en allerede-vist liste med en fejlflade.
      if (!silent) {
        setRiders([]);
        setTotal(0);
        setError(err);
      }
    } finally {
      if (request === loadSequence.current) setLoading(false);
    }
  }, [filters, seasonYear, displaySort, hiddenScope]);

  useEffect(() => { loadRiders(); return () => { loadSequence.current += 1; }; }, [loadRiders]);

  // #916: realtime — opdatér listen når en rytter skifter hold (fx solgt til AI-
  // hold), så TeamCell ikke bliver ved at vise "Fri" på stale data.
  // #3035 (audit 19/8): riders-subscriptionen var DØD — tabellen har aldrig været
  // i realtime-publikationen, og med 63k progression-updates/vindue skal den
  // heller ikke ind. Signalet er i stedet auctions-UPDATE (allerede publiceret,
  // offentligt læsbar): en auktion der lukker er præcis dér team_id skifter.
  // Stille refetch (ingen spinner), debounced fordi auktions-finalisering kan
  // opdatere mange rækker i én burst. Ref undgår stale filters-closure.
  const loadRidersRef = useRef(loadRiders);
  useEffect(() => { loadRidersRef.current = loadRiders; });
  useEffect(() => {
    let timer;
    const channel = supabase.channel("riders-page-live")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "auctions" }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => loadRidersRef.current?.({ silent: true }), 400);
      })
      .subscribe();
    return () => { clearTimeout(timer); supabase.removeChannel(channel); };
  }, []);

  // #5292 (mobile-webkit, 26/9): a history traversal is the one navigation
  // whose URL is the truth the moment it happens, so restore from the browser
  // event itself, not from the router's rendered location. BrowserRouter
  // commits location updates inside startTransition, and React may never
  // render the entries in between (our own REPLACE, then back): the render-
  // phase comparison above then sees the same search string as before while
  // the filters already moved on, and the input keeps the newer text. Only
  // while the traversal stays on this route; leaving is the router's job.
  useEffect(() => {
    const routePath = window.location.pathname;
    function restoreFromHistory() {
      if (window.location.pathname !== routePath) return;
      const next = searchParamsToFilters(new URLSearchParams(window.location.search), filterDefaults);
      const nextSearch = filtersToSearchParams(next, filterDefaults).toString();
      setFilters(prev => (filtersToSearchParams(prev, filterDefaults).toString() === nextSearch ? prev : next));
    }
    window.addEventListener("popstate", restoreFromHistory);
    return () => window.removeEventListener("popstate", restoreFromHistory);
  }, [filterDefaults]);

  // #8 — sync filters → URL + sessionStorage så de persisterer på tværs af
  // navigation (klik på rytter → tilbage).
  useEffect(() => {
    const params = filtersToSearchParams(filters, filterDefaults);
    if (params.toString() !== searchParams.toString()) {
      setSearchParams(params, {
        replace: true,
        state: { ...location.state, ridersFilterWriter: filterWriterId },
      });
    }
    saveFiltersToSession(filters);
  }, [filters, searchParams, setSearchParams, location.state, filterWriterId, filterDefaults]);

  // #229: scroll til toppen ved side-skift, så en ny side ikke starter i bunden
  // (window er scroll-containeren — <main> i Layout er ikke en overflow-scroll-boks).
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [filters.page]);

  function setFilter(key, value) {
    setFilters(f => ({ ...f, [key]: value, page: 1 }));
  }

  function onReset() {
    setFilters({ ...filterDefaults });
  }

  // #9065: mål hvilke kolonner der faktisk står fremme (standardvalget skal
  // afgøres af brug, ikke gæt). Kun kolonnenøgler og visning (telefon/computer),
  // og kun én gang pr. kolonnesæt pr. session, så målingen ikke støjer.
  const trackVisibleColumns = useCallback(({ viewport, keys }) => {
    const item = `${viewport}:${keys.join(",")}`;
    try {
      const storeKey = "cz:riders-column-set-logged";
      const seen = JSON.parse(window.sessionStorage.getItem(storeKey) ?? "[]");
      if (Array.isArray(seen) && seen.includes(item)) return;
      window.sessionStorage.setItem(storeKey, JSON.stringify([...(Array.isArray(seen) ? seen : []), item].slice(-20)));
    } catch {
      // Privat vindue: mål alligevel, bare uden dedup på tværs af genindlæsninger.
    }
    logEvent("table_control_used", tableControlPayload("rider_database", "column_set", item));
  }, []);

  function handleSort(key) {
    // #1755: delt cyklus-logik (klik aktiv nøgle = vend retning; ny nøgle =
    // skift + default-retning) så alle rytter-tabeller opfører sig ens.
    const next = cycleSortState({ sort: displaySort, dir: filters.sort_dir }, key);
    setFilters(f => ({ ...f, sort: next.sort, sort_dir: next.dir, page: 1 }));
    // #9065: mål hvilke kolonner spillere sorterer på (kun kolonnenøgle og
    // retning; ingen rytter-, hold- eller bruger-data i payloaden).
    logEvent("table_control_used", tableControlPayload("rider_database", "sort", `${next.sort}:${next.dir}`));
  }

  // #3045 — DataTable-kolonner (T2 wide-data-recipe). Sticky navnekolonne +
  // fold-kolonner skjules ≤640px og foldes ind i navnecellens underlinje i
  // stedet for at forsvinde sporløst. Portræt-kolonnekontrakten (#3045, samme
  // regel på tværs af rytterdatabase/holdside/ønskeliste): Rating + Type +
  // Værdi følger ALTID navnet — det er de tre ting man vurderer en rytter på
  // (hvor god, hvad laver han, hvad koster han). Nation/Hold/Status/Alder er
  // sekundær identitet og forbliver almindelige (scrollbare) kolonner i stedet
  // for at konkurrere om samme underlinje. Compare/watchlist forbliver egne,
  // altid-synlige kolonner (ikke fold — de er aktive kontroller, ikke
  // sekundær tekst). Numerik (alder/rating/værdi/løn/evner) højrestilles
  // tabular via DataTable's numeric-flag.
  const columns = [
    {
      key: "nation",
      header: t("table.nation"),
      sortKey: "nationality_code",
      // #9065 (ejer godkendt 01c 3/12): kun flaget (landets navn ligger i flagets
      // aria-label/title). På telefon står flaget foran navnet (mobileLead).
      render: (r) => <NationCell code={r.nationality_code} flagOnly />,
      mobileLead: true,
      mobileHeader: <span className="sr-only">{t("table.nation")}</span>,
    },
    {
      key: "name",
      header: t("table.rider"),
      sticky: true,
      sortKey: "firstname",
      render: (r) => (
        <RiderNameCell
          id={r.id}
          firstname={r.firstname}
          lastname={r.lastname}
          stopPropagation
          className="text-cz-1 hover:text-cz-accent-t transition-colors"
        />
      ),
      // #5383: paa mobil er navnekolonnen smal nok til at "Ada Pedersen" brod
      // til to linjer. Den korte form (#5350, ejer-valgt 18/9) staar paa een —
      // samme navneform som Mit Hold og traeningssiden.
      renderShort: (r) => (
        <RiderNameCell
          id={r.id}
          firstname={r.firstname}
          lastname={r.lastname}
          name={riderShortName(r)}
          stopPropagation
          className="text-cz-1 hover:text-cz-accent-t transition-colors"
        />
      ),
    },
    {
      key: "compare",
      header: (
        <span className="flex justify-center" title={t("table.compareTooltip")}>
          <ExchangeIcon size={14} aria-hidden="true" />
        </span>
      ),
      render: (r) => (
        <CompareToggle
          active={compareIds.includes(r.id)}
          disabled={compareIds.length >= MAX_COMPARE}
          onToggle={() => toggleCompare(r.id)}
        />
      ),
    },
    {
      key: "watchlist",
      // axe empty-table-header (#9147): stjernen er selvforklarende, men
      // kolonnen skal have et navn til skærmlæsere.
      header: <span className="sr-only">{tCommon("nav.item.watchlist")}</span>,
      render: (r) => (
        <WatchlistStar active={watchlist.has(r.id)} onToggle={() => toggleWatchlist(r.id)} />
      ),
    },
    // #3045: samlet 1-99-rating (samme model + plade-styling som holdsiden/
    // auktionskortet — riderOverallRating). Rytterdatabasen havde ingen
    // rating-kolonne overhovedet; den mangler nu for at kunne fold'es ind i
    // portræt-underlinjen som #1 af de 3 kontrakt-felter.
    // #4035: sortKey "rating" — ratingen er klient-udregnet (ikke en DB-kolonne
    // der kan ORDER BY'es direkte), så fetchRidersPage diverterer denne nøgle
    // til fetchRidersSortedByRating (useRiderFilters.js) — samme fetch-alt+
    // beregn+flet-mønster som løn-sorteringen (#2403).
    {
      key: "rating",
      header: <span title={t("table.ratingTitle")}>{t("table.rating")}</span>,
      mobileLabel: t("table.rating"),
      sortKey: "rating",
      numeric: true,
      compact: true,
      render: (r) => {
        const ovr = riderOverallRating(r);
        // #5435: bedste rolle nu ved tallet når kontakten er tændt.
        return Number.isFinite(ovr) ? (
          <WithBestRole rider={r}>
            <span className="inline-flex items-center justify-center min-w-[30px] px-1.5 py-0.5 rounded-cz font-semibold"
              style={statPlateStyle(ovr)}>
              {ovr}
            </span>
          </WithBestRole>
        ) : <span className="text-cz-3">—</span>;
      },
    },
    // #5292: keep value and the shared scout action beside rating, before
    // secondary identity columns, so desktop scouting is not off-screen.
    {
      key: "value",
      header: t("table.value"),
      sortKey: "value",
      numeric: true,
      // #9065: værdien står i almindelig blæk; guld er sidens ene primary (TASTE).
      render: (r) => <span className="text-cz-1 font-semibold max-sm:text-[13px]">{formatNumber(getRiderMarketValue(r))}</span>,
    },
    {
      key: "potential",
      header: tRider("header.potential"),
      sortKey: potentialSortOn ? "potential" : undefined,
      render: (r) => (
        <span className="contents [@media(max-width:640px),(pointer:coarse)]:[&_button]:min-h-11 [@media(max-width:640px),(pointer:coarse)]:[&_button:not([data-potential-value])]:min-w-11">
          <ScoutablePotentiale rider={r} scouting={scouting} showScout />
        </span>
      ),
    },
    {
      key: "team",
      header: t("table.team"),
      sortKey: "team_id",
      render: (r) => (
        <TeamCell
          team={r.team}
          freeLabel={t("table.teamFree")}
          pendingTeam={r.pending_team}
          pendingTitle={r.pending_team ? t("table.pendingTransfer", { team: r.pending_team.name }) : ""}
          stopPropagation
        />
      ),
    },
    // #1537: Status (badges) og ryttertype delt i hver sin kolonne — som
    // holdsiden (#1482), så begge kan sorteres uafhængigt.
    {
      key: "badges",
      header: t("table.badges"),
      sortKey: "is_u25",
      // #9065 (ejer godkendt 01c 3/12): status har sin egen kolonne med kittets
      // Badge og står aldrig i navnecellen. Ejer 3/12 (01d, valg A): på telefon
      // ligger Status i kolonnevælgeren, så navnet får plads. Vælges den, bruger
      // telefonen den korte tekst ("Auction"), fordi "On auction" ikke er plads til.
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1">
          <RiderBadges
            appearance="badge"
            short={isMobile}
            className={isMobile ? "px-1!" : ""}
            badges={[ageBadgeKey(r, seasonYear), activeAuctionRiders.has(r.id) && "auction"]}
          />
        </div>
      ),
    },
    // #1674: numerisk alder i egen kolonne (Status-badget viser kun U23/U25-tier).
    {
      key: "age",
      header: t("table.age"),
      sortKey: "birthdate",
      numeric: true,
      // #9065: alder er sin egen kolonne på telefon, lige efter navnet.
      mobilePinned: true,
      mobileOrder: -1,
      render: (r) => <span className="text-cz-2 text-xs">{getRiderAge(r.birthdate, seasonYear) ?? "—"}</span>,
    },
    {
      key: "type",
      // #5435: badget er anlægget ("Natural role") når rating-kontakten er tændt.
      header: typeColumnLabel,
      sortKey: "primary_type",
      // #8280 (P21): typen har sin egen kolonne også på telefon (ikke foldet ind i
      // navnecellen), så navnecellen kun bærer navnet. På telefon vælges den i
      // kolonne-arket. Telefon: korte navne (riderTypes.short, #5383) der må bryde ved
      // skråstregen; de fulde navne i et nowrap-badge sprængte 375 px.
      mobileLabel: typeColumnLabel,
      render: (r) => isMobile
        ? <span className="whitespace-normal text-xs text-cz-2">{[r.primary_type, r.secondary_type !== r.primary_type ? r.secondary_type : null].filter(Boolean).map((k) => tTypes(`short.${k}`)).join("/\u200b")}</span>
        : <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} appearance="text" />,
    },
    {
      key: "salary",
      header: t("table.salary"),
      sortKey: "salary",
      numeric: true,
      render: (r) => <span className="text-cz-2">{formatNumber(getRiderSalary(r))}</span>,
    },
    // #3622: popularitet var kun synlig i bestyrelsen (star-score-blandingen,
    // boardIdentity.calculateRiderStarScore); den rå værdi (samme kolonne, 0-100)
    // vises nu i markedet så en spiller kan finde ryttere over bestyrelsens
    // tærskel FØR køb. Plain tal (ikke ability-farvepladen — populationen er ikke
    // evne-kalibreret, statColor.js's fire-skala-advarsel). Sortérbar: rå
    // riders.popularity-kolonne, samme mønster som value/salary (applyRiderColumnSort).
    {
      key: "popularity",
      header: <span title={t(reputationOn ? "table.reputationTitle" : "table.popularityTitle")}>{t(reputationOn ? "table.reputationLabel" : "table.popularity")}</span>,
      mobileLabel: t(reputationOn ? "table.reputationLabel" : "table.popularity"),
      sortKey: reputationOn ? "reputation" : "popularity",
      numeric: true,
      compact: true,
      render: (r) => <ReputationValue rider={r} enabled={reputationOn} t={t} />,
    },
    // #9074: TanStack-tabellen får alle evne-kolonner og skjuler dem selv
    // (columnVisibility); den gamle tabel får kun de synlige.
    ...(tanstackOn ? STATS : visibleStatCols).map(({ key, label }) => ({
      key,
      header: <span title={tRider(`racePreview.derived.${key}`)}>{label}</span>,
      mobileLabel: label,
      sortKey: key,
      numeric: true,
      // #2849 bølge 6 + TASTE-tabel (ejer 4/12): evne-kolonnerne står som én matrix.
      tight: "matrix",
      render: (r) => <AbilityValue value={r[key]} />,
    })),
  ];

  // #8280 (P21): tabellen er altid monteret; loading/fejl/tom vises i dens tomme række.
  const showRows = flagsReady && !loading && !error;
  // Låsen sættes i samme commit, som rytterne tegnes i (før browseren maler).
  useLayoutEffect(() => {
    if (showRows) rowsShownRef.current = true;
  }, [showRows]);
  const tableEmpty = loading || !flagsReady ? (
    <SkeletonLines lines={6} />
  ) : error ? (
    // #2849 bølge 2 (audit-fund): en fejlet hoved-fetch viser ErrorState med retry,
    // ikke en tavs tom liste.
    <ErrorState
      title={t("loadError")}
      action={<Button size="sm" variant="secondary" onClick={() => loadRiders()}>{t("retry")}</Button>}
    />
  ) : riders.length === 0 ? (
    <EmptyState
      icon={<BikeIcon size={26} aria-hidden="true" />}
      title={tCommon("controls.noFilterResults")}
      action={<Button size="sm" onClick={onReset}>{tCommon("controls.clearFilters")}</Button>}
    />
  ) : null;

  // Computer: kolonne-knappen styrer evne-kolonnerne (tidligere "Vis stats" i
  // sidehovedet). Telefon: DataTable leverer sit eget kolonne-ark.
  const abilityColumnsControl = {
    label: tCommon("controls.statsToggleHeading"),
    count: visibleStats.size,
    total: STATS.length,
    items: STATS.map(({ key, label }) => ({ key, label, checked: visibleStats.has(key) })),
    onToggle: toggleStat,
    footer: visibleStats.size === STATS.length
      ? { label: tCommon("controls.statsToggleHideAll"), checked: false, onToggle: hideAll }
      : { label: tCommon("controls.statsToggleShowAll"), checked: false, onToggle: showAll },
  };

  return (
    <div className="mx-auto max-w-[1600px]">
      <OnboardingTour pageKey="riders" steps={ridersTourSteps} />
      {/* #4628 (slice 6 af #4622): den loesrevne "Vis stats / Min oenskeliste"-raekke
          under headeren var audit 2026-09's hovedfund paa /riders ("no orphan action
          rows", PAGE_TEMPLATES). Begge er quiet utility actions og bor i PageHeader's
          action-cluster — kontrakten tillader op til TO saadanne uden en primaer. */}
      <PageHeader
        title={t("page.title")}
        subtitle={loading || error
          ? <Skeleton className="inline-block h-3 w-20" />
          : t("page.subtitle", { count: formatNumber(total) })}
        actions={
          <>
            {/* #8280: på computer er evne-kolonnerne en del af kolonne-knappen i tabellens
                titellinje; på telefon (hvor kolonne-arket kun bytter de tre synlige
                kolonner) bliver "Vis stats" stående her. */}
            <span className="contents sm:hidden">
              <StatsToggle
                visibleStats={visibleStats}
                onToggleStat={toggleStat}
                onShowAll={showAll}
                onHideAll={hideAll}
              />
            </span>
            <Link
              to="/watchlist"
              data-tour="riders-watchlist"
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {t("page.watchlistLink", { count: watchlist.size })}
            </Link>
          </>
        }
      />

      {showEmptyState && myTeam && (
        <RidersEmptyState
          balance={myTeam.balance}
          onFilterByBudget={() => setFilter("max_value", String(myTeam.balance ?? ""))}
          onStartTour={() => startTour("riders")}
        />
      )}

      {/* #8280 (P21): kontrollerne er tabellens titellinje, inde i tabellens ramme
          (valg som ord, filter-ikon, kolonne-knap, søg). Tabellen er ALTID monteret:
          loading, fejl og "ingen resultater" vises i tabellens egen tomme række, så
          titellinjen (og søgefeltets fokus) står urørt mens listen hentes igen, og
          et filter der tømmer tabellen kan slås fra igen. Mobil-sortering ligger i
          filter-arket; gemte filtre står både i arket og i en ét-tryk-række under
          titellinjen (#9116, MOBILE_TASTE). */}
      {/* #9118: over loftet kan admin-visningen ikke skjule kandidaterne. Sig det
          åbent, så admin ikke tror, spillerne ser dem. Kun admin ser noten. */}
      {hiddenScope?.overCap && (
        <p role="status" className="mb-3 px-3 py-2 text-sm text-cz-2 border border-cz-border rounded-cz">
          {t("adminIntakeOverCap", { cap: HIDDEN_RIDER_ID_CAP })}
        </p>
      )}
      <div data-tour="riders-list">
        <RidersTable
          tanstack={tanstackOn}
          hiddenColumns={accountStats.hidden}
          label={t("page.title")}
          columns={columns}
          rows={showRows ? riders : []}
          rowKey={(r) => r.id}
          titleBar={(columnsControl) => (
            <>
            <RiderFilters
              layout="titleline"
              filters={filters}
              onChange={setFilter}
              onReset={onReset}
              showTeamFilter={false}
              nationalities={nationalities}
              showAiToggle={true}
              contractSeasonNumber={seasonNumberFromReferenceYear(seasonYear)}
              columnsControl={columnsControl ?? abilityColumnsControl}
              sheetExtra={
                <>
                  {/* #9: mobil-sortering — nation/hold/status er foldet ind i navnecellen
                      på telefon og kan ikke sorteres med en overskrift. */}
                  <MobileSortControl
                    sort={displaySort}
                    sortDir={filters.sort_dir}
                    onSort={handleSort}
                    reputationOn={reputationOn}
                    potentialSortOn={potentialSortOn}
                    potentialLabel={tRider("header.potential")}
                    statCols={visibleStatCols}
                    t={t}
                  />
                  {/* #9116: MOBILE_TASTE §Gemte filtre bevarer listen i filterarket ud over
                      rækken under titellinjen. Samme fælles liste og samme lager. */}
                  <SavedFilters
                    userId={userId}
                    teamId={myTeamId}
                    filters={filters}
                    defaults={filterDefaults}
                    onApply={(saved) => setFilters({ ...filterDefaults, ...saved, page: 1 })}
                  />
                </>
              }
            />
            {/* #9116 (ejer-go 4/12): gemte filtre på kontoen som synlig ét-tryk-række
                lige under titellinjen, på computer og telefon. Samme liste som på
                Auktioner og Transfermarked. */}
            <SavedFilters
              userId={userId}
              teamId={myTeamId}
              filters={filters}
              defaults={filterDefaults}
              onApply={(saved) => setFilters({ ...filterDefaults, ...saved, page: 1 })}
              className="border-b border-cz-border px-3 py-2 sm:px-4"
            />
            </>
          )}
          empty={/** @type {any} */ (tableEmpty)}
          /* #9065 (ejer godkendt 01c 3/12): standardsættet indtil der er data er
             Nation, Rytter, Alder, Rating, Værdi, Status. På telefon (ejer 3/12, 01d valg
             A og 01f valg B) er flag og alder faste, Rating og Potentiale er de to
             byttepladser, så Scout-knappen står fremme som før (#5292). Værdi og
             Status ligger i kolonnevælgeren. Målingen nedenfor afgør næste valg. */
          mobileDefaults={["rating", "potential"]}
          mobileColumnCount={2}
          onVisibleColumns={trackVisibleColumns}
          rowProps={(r) => ({ onClick: () => navigate(`/riders/${r.id}`), className: "cursor-pointer" })}
          sort={displaySort}
          sortDir={filters.sort_dir}
          onSort={handleSort}
          count={showRows && riders.length > 0
            ? t("pagination.showing", {
              from: Math.min((filters.page - 1) * 50 + 1, total),
              to: Math.min(filters.page * 50, total),
              total: formatNumber(total),
            })
            : null}
        />
      </div>

      {/* #1592: evne-kode-legenden staar UNDER tabellen (#4628) — samme plads som
          zone-forklaringen paa Stillinger. Den forklarer kolonner man foerst har
          set; over folden var den chrome foer data (TASTE P1/P9). */}
      <AbilityLegend t={t} tRider={tRider} />

      {/* Pagination. #4628: kanoniske sekundaere knapper i stedet for haandrullede
          bg-cz-subtle-flader (ingen guld, ingen egne stoerrelser). */}
      <div className="flex justify-end mt-4">
        <div className="grid grid-cols-2 gap-2 w-full sm:w-auto">
          <Button variant="secondary" size="sm" disabled={filters.page <= 1}
            iconLeft={<ChevronLeftIcon size={13} aria-hidden="true" />}
            onClick={() => setFilters(f => ({ ...f, page: f.page - 1 }))}>
            {t("pagination.prev")}
          </Button>
          <Button variant="secondary" size="sm" disabled={filters.page * 50 >= total}
            iconRight={<ChevronRightIcon size={13} aria-hidden="true" />}
            onClick={() => setFilters(f => ({ ...f, page: f.page + 1 }))}>
            {t("pagination.next")}
          </Button>
        </div>
      </div>

      <CompareBar ids={compareIds} onClear={() => setCompareIds([])} />
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
