import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { supabase } from "../lib/supabase";
import { useNavigate, NavLink } from "react-router";
import { useTranslation } from "react-i18next";
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import NationCell from "../components/rider/NationCell";
import RiderBadges from "../components/rider/RiderBadges";
import AuctionBidWarModal from "../components/AuctionBidWarModal";
import { ageBadgeKey } from "../lib/riderAge";
import { HistoryControls } from "./AuctionHistoryMobile.tsx";
import { loadHistoryTotals } from "../lib/auctionHistoryPeriod.ts";
import { useAuctionHistoryCalendar } from "../data/useAuctionHistoryCalendar.ts";
import { seasonReferenceYear } from "../lib/riderAge.js";
import { formatNumber, formatDate } from "../lib/intl";
import {
  Card, Button, EmptyState, ErrorState, GavelIcon, FlameIcon,
  PageHeader, Section, Segmented, SkeletonLines,
  ChevronLeftIcon, ChevronRightIcon, ChevronDownIcon, AlertTriangleIcon,
} from "../components/ui";
import TableTitleBar from "../components/ui/TableTitleBar.tsx";
import Badge from "../components/ui/Badge.tsx";
import { buttonClass } from "../components/ui/buttonStyles.js";
// #9447 (TASTE P25): tabellen tegnes af den fælles tabel. Kontakten
// `tanstack_table_9074` vælger motoren i EngineDataTable; siden tegner aldrig
// selv en tabel.
import { EngineDataTable, useTanstackTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { buildColumnSheet } from "../components/ui/dataTable/columnSheet.ts";
import { useIsMobileViewport, useMediaQuery } from "../hooks/useMediaQuery";
import { useSortState } from "../lib/useTableSort.js";
import { resolveAuctionHistorySort, DEFAULT_AUCTION_HISTORY_SORT } from "../lib/auctionHistorySort.js";

// #9447 (TASTE P25 punkt 4): 33 px rækker på computeren = 6 px cellepolstring
// om 20 px indhold + 1 px hairline, som på Auktioner (#9442).
const STANDARD_ROW_CLASS = "[&_tbody_td]:py-1.5 max-[1200px]:[&_tr>.sticky.left-0]:min-w-28";
// Kontroller i en række er 26 px høje på standarden. `-my-1` lader de 26 px gå
// ind i cellens luft, så en række med en knap er lige så høj som en med tekst.
const ROW_CONTROL = "-my-1 h-[26px]";
// TASTE P13: en manglende værdi er en kort grund i dæmpet tekst, aldrig en streg.
const MISSING = "whitespace-nowrap font-sans text-xs text-cz-3";

function timeAgo(dateStr, t, { withYear, language }) {
  if (!dateStr) return null;
  const diff = new Date() - new Date(dateStr);
  const m = Math.floor(diff / 60000);
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  if (m < 1) return t("common:time.justNow");
  if (m < 60) return t("common:time.minutesAgo", { m });
  if (h < 24) return t("common:time.hoursAgo", { h });
  if (d < 7) return t("common:time.daysAgo", { d });
  // Telefonen udelader årstallet i år. Hele datoen står i tooltippen.
  return !withYear && new Date(dateStr).getFullYear() === new Date().getFullYear()
    ? new Date(dateStr).toLocaleDateString(language, { day: "numeric", month: "short" })
    : formatDate(dateStr);
}

// #244: self-purchase = manageren er BÅDE sælger og vinder. Skal vises neutralt
// (ingen +/- prefix, "Intern handel"-mærke) så det er tydeligt at handlen er en
// intern rytter-tilbagekøb og ikke et reelt nettoflow.
function isSelfPurchase(auction, teamId) {
  if (!auction?.current_bidder_id || !teamId) return false;
  return auction.current_bidder_id === teamId && auction.seller_team_id === teamId;
}

// #9447: en afsluttet auktion afgøres af vinderen (current_bidder_id), aldrig af
// hvor rytteren står i dag. Rytteren flytter videre efter hammerslaget (købt,
// fyret, solgt igen), så "rytteren står stadig hos sælgeren" (som de aktive
// auktioners fører-logik i lib/auctionLogic.js bruger) siger intet om historikken.
// Købt: mit hold vandt en andens auktion.
function isMyPurchase(auction, teamId) {
  return Boolean(teamId) && auction?.current_bidder_id === teamId && auction?.seller_team_id !== teamId;
}

// Solgt: jeg var sælger, og et andet hold vandt.
function isMySale(auction, teamId) {
  return Boolean(teamId) && auction?.seller_team_id === teamId
    && Boolean(auction?.current_bidder_id) && auction.current_bidder_id !== teamId;
}

export default function AuctionHistoryPage() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation(["auctions", "common"]);
  const { t: tRider } = useTranslation("rider");
  // #3071: sæson-referenceår til alders-badget (se riderAge.js).
  const { t: tFinance } = useTranslation("finance");
  const [retry, setRetry] = useState(0);
  const { calendar, calendarError, setCalendarError } = useAuctionHistoryCalendar(retry);
  const [selection, setSelection] = useState(/** @type {{current: number, number: number | "all"} | null} */ (null));
  const current = calendar?.current;
  const seasonYear = seasonReferenceYear(current);
  const selected = selection && selection.current === current ? selection.number : current;
  const period = useMemo(() => selected === "all" ? null :
    calendar?.periods.find(p => p.number === selected), [calendar, selected]);
  const inPeriod = useCallback((query) => {
    if (!period) return query;
    const ranged = query.gte("actual_end", period.from);
    return period.until ? ranged.lt("actual_end", period.until) : ranged;
  }, [period]);

  const isMobile = useIsMobileViewport();
  // #9447 (TASTE P25): historikken på tabelstandarden bag `tanstack_table_9074`.
  // Begge motorer bruger samme kolonner. Telefonen beholder D-047 og sin gemte rækkefølge.
  const tableEngine = useTanstackTableEngine();
  const standard = tableEngine.on && !isMobile;
  const narrowViewport = useMediaQuery("(max-width: 1199px)");
  const narrowTable = standard && narrowViewport;
  const legacy = !tableEngine.on && !isMobile;
  // Kolonnearkets valg (skjulte kolonnenøgler) går gennem TanStacks
  // kolonnesynlighed (`hiddenColumns`). Valget lever, til siden genindlæses:
  // kontovalget (lib/accountColumnChoice.ts) kender ikke denne tabels nøgle
  // endnu, og en ny nøgle kræver backendens UI_PREF_SCHEMA (uden for denne PR).
  const [hiddenColumns, setHiddenColumns] = useState(() => new Set());
  const [auctions, setAuctions] = useState([]);
  // `loading` er KUN den første hentning: hele tabellen er et skelet. Ved
  // senere filter-, sorterings- og sideskift står tabellen (og filteret i dens
  // bjælke) fast, så knappen ikke forsvinder under fingeren; kun rækkerne
  // skiftes ud med et skelet (se `fetching`).
  const [loading, setLoading] = useState(true);
  // #2849 bølge 2: terminal, retry-bar fejl-state — samme mønster som
  // AuctionsPage (#1350), så en fejlet historik-fetch viser canonical ErrorState
  // i stedet for at ligne en tom historik.
  const [loadError, setLoadError] = useState(false);
  const [myTeamId, setMyTeamId] = useState(/** @type {string | null} */ (null));
  const [filter, setFilter] = useState("all"); // all | won | sold | lost
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  // #246: stats fetched separat så de er korrekte på tværs af pagination —
  // tidligere blev de udregnet fra current page's 30 rækker, hvilket gjorde
  // counters inkonsistente med fane-filteret og misvisende totalt.
  const [stats, setStats] = useState(/** @type {{period: typeof period, totals?: Awaited<ReturnType<typeof loadHistoryTotals>>, error?: boolean, shown?: boolean} | null} */ (null));
  // #256: bud-tal pr. auktion — antal bud + antal forskellige hold der bød.
  // Client-side aggregation af auction_bids (public-read RLS) for de auktioner
  // der er synlige på den aktuelle side. Map: auctionId -> { bids, bidders }.
  const [bidStats, setBidStats] = useState({});
  // #9447: bud-tallene hentes efter rækkerne. "Ingen bud" må kun stå, når svaret
  // er kommet og er tomt; mens det hentes eller er fejlet, ved siden det ikke.
  const [bidStatsReady, setBidStatsReady] = useState(false);
  // #9447: en hentning er i gang (filter, sortering, side, "Prøv igen"). De gamle
  // rækker og antallet skjules, og tabellen viser et skelet i stedet for rækker
  // eller tom-teksten, til det nye svar er kommet.
  const [fetching, setFetching] = useState(false);
  // #9447: kun det seneste svar må vinde. Et sent svar på et gammelt filter
  // kasseres, så rækkerne altid hører til det valgte filter.
  const requestRef = useRef(0);
  // #9447: tællere og beløb følger rækkerne. Kun det seneste svar på tallene
  // vinder.
  const totalsRequestRef = useRef(0);
  // #9447: det udsnit (hold og periode via loadTotals) og den «Prøv igen» på
  // siden, som rækker og tal sidst blev startet sammen for. Ændrer det sig,
  // starter rækker og tal sammen ét sted (effekten under loadAuctions).
  const startedRef = useRef(/** @type {{loadTotals: (() => void) | null, retry: number}} */ ({ loadTotals: null, retry: -1 }));
  // #3401 post-hammerslag-reveal: den auktion hvis budkrig-modal er åben (eller
  // null). Selve bud-listen (MED holdnavne) hentes on-demand ved åbning i
  // stedet for at ligge i bidStats-aggregatet, så siden ikke skal hente hver
  // enkelt bud-række + team-join for alle 30 rækker på hver side-load.
  const [bidWarAuction, setBidWarAuction] = useState(null);
  const [bidWarBids, setBidWarBids] = useState([]);
  const [bidWarLoading, setBidWarLoading] = useState(false);
  const PER_PAGE = 30;
  // #2293: server-side kolonne-sort. Kun direkte auctions-kolonner er
  // sorterbare (se lib/auctionHistorySort.js); Pris + Tid er numeriske og
  // starter faldende ved første klik ("højeste/nyeste øverst").
  const { sort, sortDir, handleSort } = useSortState({
    initialSort: DEFAULT_AUCTION_HISTORY_SORT.sort,
    initialDir: DEFAULT_AUCTION_HISTORY_SORT.dir,
    descFirstKeys: new Set(["actual_end", "current_price"]),
  });

  const [teamError, setTeamError] = useState(false);
  async function loadMyTeam() {
    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
    if (!user) return;
    const { data: t } = await supabase.from("teams").select("id").eq("user_id", user.id).maybeSingle();
    if (t) setMyTeamId(t.id);
    else setTeamError(true);
  }

  // #256: hent bud-rækker for de synlige auktioner og aggregér client-side til
  // antal bud + antal forskellige hold pr. auktion. auction_bids har public-read
  // RLS (SELECT qual=true), så anon/authenticated får rækkerne uden service_role.
  // Kun én ekstra query pr. side (afgrænset af de max 30 synlige auction-ids).
  const loadBidStats = useCallback(async (auctionIds, requestId) => {
    if (!auctionIds || auctionIds.length === 0) {
      setBidStats({});
      setBidStatsReady(true);
      return;
    }
    const { data, error } = await supabase
      .from("auction_bids")
      .select("auction_id, team_id")
      .in("auction_id", auctionIds);
    if (requestId !== requestRef.current) return;
    if (error || !data) {
      setBidStats({});
      return;
    }
    const agg = {};
    for (const bid of data) {
      const entry = agg[bid.auction_id] || (agg[bid.auction_id] = { bids: 0, bidders: new Set() });
      entry.bids += 1;
      if (bid.team_id) entry.bidders.add(bid.team_id);
    }
    const next = {};
    for (const [auctionId, entry] of Object.entries(agg)) {
      next[auctionId] = { bids: entry.bids, bidders: entry.bidders.size };
    }
    setBidStats(next);
    setBidStatsReady(true);
  }, []);

  // Self-purchases count on both sides, without any cash flow (#244).
  // #9447: tallene hentes igen, hver gang rækkerne er hentet igen. De gamle tal
  // står, til de nye er kommet. Fejler en genhentning (siden er vist), bliver
  // listen stående, tallene forsvinder, og fejlen med «Prøv igen» står på
  // tallenes plads (shown). Fejler første hentning i perioden, bliver hele
  // siden en fejlside som før.
  const loadTotals = useCallback(() => {
    if (!myTeamId) return;
    const id = ++totalsRequestRef.current;
    const forPeriod = period;
    const won = () => inPeriod(supabase.from("auctions")
      .select("id, current_price, seller_team_id")
      .eq("status", "completed").eq("current_bidder_id", myTeamId));
    const sold = () => inPeriod(supabase.from("auctions")
      .select("id, current_price, current_bidder_id")
      .eq("status", "completed").eq("seller_team_id", myTeamId)
      .not("current_bidder_id", "is", null));
    loadHistoryTotals(myTeamId, won, sold).then(
      totals => { if (id === totalsRequestRef.current) setStats({ period: forPeriod, totals }); },
      () => {
        if (id !== totalsRequestRef.current) return;
        setStats(prev => ({
          period: forPeriod,
          error: true,
          shown: prev?.period === forPeriod && Boolean(prev?.totals || prev?.shown),
        }));
      },
    );
  }, [myTeamId, period, inPeriod, setStats]);

  // #4448: memoized så effekten nedenfor kan liste den — ESLint holder nu
  // selv øje med at filter/sortering/side er komplette. loadBidStats er
  // flyttet op over denne for at kunne stå i dependency-arrayet.
  // #9447: totalsStarted = tallene er startet sammen med rækkerne (første
  // visning, ny periode, «Prøv igen» på siden). Ellers henter nye rækker
  // tallene igen, når de er kommet.
  const loadAuctions = useCallback(async ({ totalsStarted = false } = {}) => {
    if (!myTeamId || !calendar) return;
    const requestId = ++requestRef.current;
    setLoadError(false);
    setFetching(true);
    setBidStatsReady(false);
    let query = supabase
      .from("auctions")
      .select(`id, current_price, actual_end, status, is_guaranteed_sale, seller_team_id, current_bidder_id,
        rider:rider_id(id, firstname, lastname, birthdate, is_u25, nationality_code, team_id),
        seller:seller_team_id(id, name),
        winner:current_bidder_id(id, name)`,
        { count: "exact" })
      .eq("status", "completed");

    // #246: filter på server-siden så pagination + count matcher den valgte fane.
    // Tidligere blev filteret applied client-side EFTER pagination, så "Købt" kunne
    // vise 0-1 rytter selvom manageren havde vundet flere — afhængigt af om de
    // tilfældigt lå på den side SQL'en hentede.
    if (filter === "won") {
      query = query.eq("current_bidder_id", myTeamId);
    } else if (filter === "sold") {
      // #9447: "Solgt" er mine auktioner, som nogen vandt (som tallet i filteret
      // og nøgletallet). En auktion uden bud er ikke et salg.
      query = query.eq("seller_team_id", myTeamId).not("current_bidder_id", "is", null);
    } else if (filter === "lost") {
      query = query.neq("current_bidder_id", myTeamId).neq("seller_team_id", myTeamId);
    }

    // #2293: server-side kolonne-sort via whitelist (resolveAuctionHistorySort);
    // ukendt/manglende sort/dir falder tilbage til actual_end desc.
    // #249: sekundær sortering på beløb (faldende) så auktioner med samme
    // primær-sort-værdi (fx samme sluttidspunkt) vises med højeste bud først.
    const { sort: safeSort, dir: safeDir } = resolveAuctionHistorySort(sort, sortDir);
    query = inPeriod(query).order(safeSort, { ascending: safeDir === "asc" });
    if (safeSort !== "current_price") {
      query = query.order("current_price", { ascending: false });
    }
    query = query.order("id").range((page - 1) * PER_PAGE, page * PER_PAGE - 1);

    // #2849 bølge 2: samme fejl-diskriminator som resten af koden ({data,error}
    // i stedet for kastet exception) — supabase returnerer error i stedet for at
    // reject'e, så den skal læses eksplicit for ikke at ligne en tom historik.
    const { data, count, error } = await query;
    if (requestId !== requestRef.current) return;
    setFetching(false);
    if (error) {
      // Fejlen vises i tabellens tomme tilstand, så filteret bliver stående.
      setAuctions([]);
      setTotal(0);
      setBidStats({});
      setLoadError(true);
      setLoading(false);
      return;
    }
    const rows = data || [];
    setAuctions(rows);
    setTotal(count || 0);
    setLoading(false);
    // Bud-tallene for de gamle rækker hører ikke til de nye.
    setBidStats({});
    loadBidStats(rows.map(a => a.id), requestId);
    // #9447: nye rækker henter tallene igen, så en auktion, der er sluttet, mens
    // siden stod åben, tæller med begge steder. En hentning, der startede sammen
    // med tallene, henter dem ikke en gang til.
    if (!totalsStarted) loadTotals();
  }, [myTeamId, filter, sort, sortDir, page, loadBidStats, calendar, inPeriod, loadTotals]);


  // #3401 post-hammerslag-reveal: fuld budhistorik MED holdnavne for ÉN
  // afsluttet auktion, hentet on-demand når manageren åbner "Se budkrigen".
  // Kun REALISEREDE bud (auction_bids.amount) — auction_proxy_bids (lofter)
  // forespørges ALDRIG herfra, jf. fair-play-grænsen i #3401.
  async function openBidWar(auction) {
    setBidWarAuction(auction);
    setBidWarBids([]);
    setBidWarLoading(true);
    const { data, error } = await supabase
      .from("auction_bids")
      .select("id, team_id, amount, bid_time, team:team_id(name)")
      .eq("auction_id", auction.id)
      .order("bid_time", { ascending: true });
    setBidWarBids(
      error || !data
        ? []
        : data.map(b => ({ ...b, team_name: b.team?.name }))
    );
    setBidWarLoading(false);
  }

  function closeBidWar() {
    setBidWarAuction(null);
    setBidWarBids([]);
  }


  // #9447: når siden forlades, kasseres svar, der er på vej, så de ikke starter
  // nye kald (budtal, tallene).
  useEffect(() => () => {
    requestRef.current += 1;
    totalsRequestRef.current += 1;
    startedRef.current = { loadTotals: null, retry: -1 };
  }, []);

  useEffect(() => { loadMyTeam(); }, []);
  // #9447: rækker og tal starter ét sted. Første visning, ny periode og «Prøv
  // igen» på siden henter begge samtidig; filter, sortering og side henter
  // rækkerne, og de henter tallene igen, når de er kommet.
  useEffect(() => {
    if (!myTeamId || !calendar) return;
    const started = startedRef.current;
    const fresh = started.loadTotals !== loadTotals || started.retry !== retry;
    startedRef.current = { loadTotals, retry };
    if (fresh) loadTotals();
    loadAuctions({ totalsStarted: fresh });
  }, [myTeamId, calendar, loadAuctions, loadTotals, retry]);

  // #246: hold pagination-state synkron med filter — uden dette kunne man stå
  // på side 5 i "Alle" og skifte til "Købt" som kun har 1 side, og lande på
  // tom side 5.
  // #2293: samme reset ved kolonne-sort-skift, ellers kan man stå på side 5 og
  // sortere om, og lande på en side der ikke matcher den nye rækkefølge.
  useEffect(() => { setPage(1); }, [filter, sort, sortDir, selected]);

  const totals = stats?.period === period ? stats?.totals : null;
  const { wins: myWins, sales: mySales, spent: totalSpent, earned: totalEarned } = totals ?? {};
  // #9447: tallene fejlede, efter at siden var vist. Ingen gamle tal; tallenes
  // egen fejltekst og «Prøv igen» (henter kun tallene) står på tallenes plads.
  // Listen står lige under, så teksten nævner tallene, ikke auktionerne.
  const totalsFailed = stats?.period === period && Boolean(stats?.error) && Boolean(stats?.shown);
  const totalsError = (
    <div role="alert" data-history-totals-error className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-cz-2">
      <span className="inline-flex items-center gap-1.5">
        <AlertTriangleIcon size={14} className="shrink-0 text-cz-danger" aria-hidden="true" />
        {t("history.totalsError")}
      </span>
      <Button size="sm" variant="secondary" onClick={loadTotals}>{t("auctions:loadError.retry")}</Button>
    </div>
  );
  const seasonPicker = calendar && (
    <div className="relative inline-flex min-h-11 max-w-full items-center gap-0.5 focus-within:ring-2 focus-within:ring-cz-accent">
      <span aria-hidden="true" className="text-xs font-semibold text-cz-1 [overflow-wrap:anywhere] max-[380px]:text-2xs">{selected === "all" ? tFinance("history.allSeasons") : tFinance("history.option", { number: selected })}</span>
      <ChevronDownIcon size={12} className="shrink-0" aria-hidden="true" />
    <select aria-label={tFinance("history.seasonPicker")}
      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      value={selected}
      onChange={event => {
        const value = event.target.value;
        if (current == null) return;
        setSelection({ current, number: value === "all" ? value : Number(value) });
        setPage(1);
        setFetching(true);
      }}>
      {calendar.periods.slice().reverse().map(p => (
        <option key={p.number} value={p.number}>{tFinance("history.option", { number: p.number })}</option>
      ))}
      <option value="all">{tFinance("history.allSeasons")}</option>
    </select>
    </div>
  );

  // På computer må lange holdnavne bryde, så hele navnet kan læses.
  const teamCell = (team, missing) => (team?.name ? (!isMobile ? (
    <TeamLink id={team.id} stopPropagation className={standard ? "block text-cz-2 leading-4 [overflow-wrap:anywhere] max-[1200px]:text-xs max-[1200px]:min-w-20" : "text-cz-2"}>{team.name}</TeamLink>
  ) : (
    <span className="block max-w-32 truncate" title={team.name}>
      <TeamLink id={team.id} stopPropagation className="text-cz-2">{team.name}</TeamLink>
    </span>
  )) : (
    <span className={MISSING}>{missing}</span>
  ));

  // #9447: en solgt rytter har altid en budkrig at vise; knappen afhænger ikke
  // af, at bud-tallene er hentet.
  const hasBidWar = (a) => Boolean(a.current_bidder_id) || (bidStats[a.id]?.bids ?? 0) > 0;

  const allColumns = [
    {
      key: "nation", mobileLead: true,
      header: narrowTable ? <span className="sr-only">{t("history.colNation")}</span> : t("history.colNation"),
      // Som Auktioner og Transfers: på telefonen er flag-kolonnens overskrift
      // kun for skærmlæsere, så kolonnen er så smal som flaget (D-047, 320 px).
      mobileHeader: <span className="sr-only">{t("history.colNation")}</span>,
      mobileLabel: t("history.colNation"),
      compact: true,
      render: (a) => <NationCell code={a.rider?.nationality_code} flagOnly={isMobile || narrowTable} />,
    },
    {
      key: "rider", header: t("table.rider"), sticky: !legacy,
      render: (a) => (
        <>
          <RiderLink id={a.rider?.id} stopPropagation
            className={`${isMobile ? "block min-h-6 [overflow-wrap:anywhere] " : ""}${standard ? "min-w-27 max-[1200px]:min-w-20 max-[1200px]:max-w-24 max-w-32 whitespace-normal [overflow-wrap:anywhere] " : ""}font-medium text-cz-1 transition-colors hover:text-cz-accent-t`}>
            {a.rider?.firstname} {a.rider?.lastname}
          </RiderLink>
          {isMobile && hasBidWar(a) && (
            <button type="button" className="block min-h-6 text-left text-xs text-cz-accent-t underline underline-offset-2"
              onClick={e => { e.stopPropagation(); openBidWar(a); }}>
              {t("history.viewBidWar")}
            </button>
          )}
          {legacy && hasBidWar(a) && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); openBidWar(a); }}
              className="mt-1 inline-flex items-center gap-1 text-3xs text-cz-accent-t hover:underline"
            >
              <GavelIcon size={11} aria-hidden="true" />
              {t("history.viewBidWar")}
            </button>
          )}
        </>
      ),
    },
    {
      key: "price", header: t("history.colPrice"), numeric: true, sortKey: "current_price",
      render: (a) => {
        if (!a.current_bidder_id) return <span className={MISSING}>{t("history.notSold")}</span>;
        // TASTE #9447: kun summer viser valuta på den nye tabel.
        const price = !legacy ? formatNumber(a.current_price) : `${formatNumber(a.current_price)} CZ$`;
        // #244: self-purchase = intet nettoflow (selv til selv): neutral pris
        // uden fortegn.
        // Mains opdeling (slukket på computer): beløbet må bryde som på main.
        const nowrap = legacy ? "" : "whitespace-nowrap ";
        if (isSelfPurchase(a, myTeamId)) return <span className={`${nowrap}font-bold text-cz-2`}>{price}</span>;
        const iWon = isMyPurchase(a, myTeamId);
        const iSold = isMySale(a, myTeamId);
        // TASTE P3: en pris, der hverken er min udgift eller min indtægt, står
        // i tekstfarven og fremhæves med vægt. Aldrig guld-tal.
        return (
          <span className={`${nowrap}font-bold ${iWon ? "text-cz-danger" : iSold ? "text-cz-success" : "text-cz-1"}`}>
            {iWon ? "-" : iSold ? "+" : ""}{price}
          </span>
        );
      },
    },
    {
      key: "time", header: narrowTable ? t("card.time") : t("history.colTime"), numeric: true, sortKey: "actual_end",
      // D-047: på telefonen er overskriften kort ("Tid"), så navnet får pladsen.
      mobileHeader: t("card.time"),
      render: (a) => {
        const when = timeAgo(a.actual_end, t, { withYear: !isMobile || selected === "all", language: i18n.language });
        return when
          ? <span className={`${isMobile || narrowTable ? "inline-block w-12 whitespace-normal " : legacy ? "" : "whitespace-nowrap "}text-xs text-cz-3`} title={formatDate(a.actual_end)}>{when}</span>
          : <span className={MISSING}>{t("history.noEndTime")}</span>;
      },
    },
    {
      key: "status", header: t("history.colStatus"),
      render: (a) => {
        const iWon = isMyPurchase(a, myTeamId);
        const iSold = isMySale(a, myTeamId);
        const noSale = !a.current_bidder_id;
        const iSelf = isSelfPurchase(a, myTeamId);
        const bids = bidStats[a.id];
        return (
          // På computer må mærker fordele sig på flere linjer før tal skubbes ud af rammen.
          <div className={`flex items-center gap-1 ${isMobile ? "flex-nowrap" : "flex-wrap"}`}>
            <RiderBadges appearance="badge" badges={[ageBadgeKey(a.rider, seasonYear)]} />
            {iSelf ? (
              <Badge title={tRider("badges.self")}>{t("history.badgeSelf")}</Badge>
            ) : iWon ? (
              <Badge tone="success" title={tRider("badges.bought")}>{t("history.badgeBought")}</Badge>
            ) : null}
            {!iSelf && iSold && !noSale && (
              <Badge tone="info" title={tRider("badges.sold")}>{t("history.badgeSold")}</Badge>
            )}
            {/* #vk-auction-signals: budkrigs-mærket står kun på rækker med 2+
                FORSKELLIGE budgivere. Antal bud og hold står i tooltippen. */}
            {bids && bids.bidders >= 2 && (
              <Badge
                tone="danger"
                icon={<FlameIcon size={12} aria-hidden="true" />}
                title={t("history.bidWarBadge", { bids: bids.bids, teams: bids.bidders })}
              >
                {t("history.bidWar")}
              </Badge>
            )}
          </div>
        );
      },
    },
    {
      key: "seller", header: t("table.seller"),
      render: (a) => teamCell(a.seller, t("history.noSeller")),
    },
    {
      key: "winner", header: t("history.colWinner"),
      render: (a) => (a.current_bidder_id
        ? teamCell(a.winner, t("history.unknownTeam"))
        : <span className={MISSING}>{t("history.noBids")}</span>),
    },
    {
      key: "bids", header: t("history.colBids"), numeric: true, compact: true,
      render: (a) => {
        const bids = bidStats[a.id];
        // På computer bevares både antal bud og antal hold.
        if (bids && bids.bids > 0 && !isMobile) return (
          <span className="whitespace-nowrap">
            <span className="text-cz-2">{t("history.bidsCount", { count: bids.bids })}</span>
            {" "}<span className={legacy || narrowTable ? "mt-0.5 block text-xs text-cz-3" : "ms-1 text-xs text-cz-3"}>{t("history.bidsUniqueBidders", { count: bids.bidders })}</span>
          </span>
        );
        if (bids && bids.bids > 0) return <span className="text-cz-2">{formatNumber(bids.bids)}</span>;
        // #9447: "Ingen bud" kun, når svaret er kommet og er tomt, og aldrig på
        // en solgt rytter (en vinder har budt).
        return bidStatsReady && !a.current_bidder_id
          ? <span className={MISSING}>{t("history.noBids")}</span>
          : null;
      },
    },
  ];
  const columnByKey = Object.fromEntries(allColumns.map((c) => [c.key, c]));
  // D-047 gemmer valget under en nøgle afledt af kolonnerne i denne rækkefølge.
  /** @type {import("../components/ui/dataTable/TanstackDataTable.tsx").TasteColumn[]} */
  const columns = (isMobile
    ? ["nation", "rider", "price", "time", "status", "seller", "winner", "bids"]
    : ["nation", "rider", "status", "seller", "winner", "bids", "price", "time"]
  ).map((key) => standard ? { ...columnByKey[key], compact: true, tight: narrowTable } : columnByKey[key]);

  // P25: the row action stays pinned and is not one of the eight data choices.
  if (standard) columns.push({
    key: "historyAction", header: <span className="sr-only">{t("history.viewBidWar")}</span>,
    stickyEnd: true, compact: true, tight: narrowTable, numeric: true,
    render: (a) => hasBidWar(a) ? (
      <Button variant="secondary" size="sm" className={`${ROW_CONTROL} whitespace-nowrap px-1 py-0`}
        onClick={(e) => { e.stopPropagation(); openBidWar(a); }}>
        {t("history.viewBidWar")}
      </Button>
    ) : null,
  });

  const sheetColumns = [
    { key: "nation", label: t("history.colNation"), group: "rider" },
    { key: "rider", label: t("table.rider"), group: "rider", locked: true },
    { key: "status", label: t("history.colStatus"), group: "rider" },
    { key: "seller", label: t("table.seller"), group: "auction" },
    { key: "winner", label: t("history.colWinner"), group: "auction" },
    { key: "bids", label: t("history.colBids"), group: "auction" },
    { key: "price", label: t("history.colPrice"), group: "auction" },
    { key: "time", label: t("history.colTime"), group: "auction" },
  ];
  const columnGroupLabels = {
    rider: t("table.rider"),
    auction: t("common:nav.item.auctions"),
  };
  const columnSheet = standard
    ? buildColumnSheet({
        columns: sheetColumns,
        hidden: hiddenColumns,
        setHidden: setHiddenColumns,
        groupLabel: (group) => columnGroupLabels[group] ?? t("common:table.titleBar.otherGroup"),
      })
    : null;
  const modes = {
    label: t("common:table.titleBar.filters"),
    value: filter,
    onChange: setFilter,
    options: [
      { value: "all", label: t("history.filterAll") },
      { value: "won", label: totalsFailed ? t("history.statBought") : t("history.filterBought", { count: myWins }) },
      { value: "sold", label: totalsFailed ? t("history.statSold") : t("history.filterSold", { count: mySales }) },
    ],
  };
  const pageCount = Math.ceil(total / PER_PAGE);
  if (teamError || calendarError || (stats?.period === period && stats?.error && !stats?.shown)) {
    return <ErrorState description={t("auctions:loadError.message")}
      action={<Button size="sm" variant="secondary" onClick={() => {
        if (teamError) { setTeamError(false); loadMyTeam(); }
        setCalendarError(false);
        setStats(null);
        setRetry(n => n + 1);
      }}>{t("auctions:loadError.retry")}</Button>} />;
  }
  if (!totals && !totalsFailed) return <Section><SkeletonLines lines={6} /></Section>;

  return (
    <div className={standard ? "max-w-[1600px] mx-auto" : "max-w-4xl mx-auto"}>
      {/* PAGE_TEMPLATES (sidehovedets handlinger) + TASTE P3: én stille grå
          knap tilbage til de aktive auktioner, spejlvendt af Auktioners
          «Historik». Antallet, der før stod i «Historik (N)», står nu i
          tællelinjen under tabellen. */}
      {isMobile ? (
        <>
          <header className="mb-1 flex flex-wrap items-center justify-between gap-x-2">
            <h1 className="text-xl font-bold">{t("common:nav.item.auctions")}</h1>
            <NavLink to="/auctions" className="inline-flex min-h-11 items-center text-xs font-semibold text-cz-accent-t">
              {t("history.activeAuctions")}
            </NavLink>
          </header>
          <div className="mb-3 grid grid-cols-[minmax(76px,0.78fr)_repeat(2,minmax(0,1.3fr))] items-center divide-x divide-cz-border rounded-cz border border-cz-border bg-cz-card py-1.5 text-2xs tabular-nums text-cz-2 min-[380px]:text-xs">
            <div className="px-1">{seasonPicker}</div>
            {totalsFailed ? <div className="col-span-2 px-1.5">{totalsError}</div> : [
              [t("history.statBought"), myWins, t("history.statSpent"), totalSpent],
              [t("history.statSold"), mySales, t("history.statEarned"), totalEarned],
            ].map(([label, count, amountLabel, amount]) => (
              <div key={label} className="px-1.5 [overflow-wrap:anywhere]">
                <div>{label} <strong className="font-semibold text-cz-1">{count}</strong></div>
                <div>{amountLabel} <strong className="font-semibold text-cz-1">{formatNumber(amount)} CZ$</strong></div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
      <PageHeader
        title={t("common:nav.item.auctions")}
        subtitle={t("auctions:history.subtitle")}
        actions={
          <NavLink to="/auctions" className={buttonClass({ variant: "secondary", size: "sm" })}>
            {t("history.activeAuctions")}
          </NavLink>
        }
      />

      {/* My stats */}
      {legacy && <>
      {seasonPicker}
      {totalsFailed ? <div className="mb-5">{totalsError}</div> : (
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
        {[
          { label: t("history.statBought"), value: myWins, color: "text-cz-accent-t" },
          { label: t("history.statSold"), value: mySales, color: "text-cz-info" },
          { label: t("history.statSpent"), value: `${formatNumber(totalSpent)} CZ$`, color: "text-cz-danger" },
          { label: t("history.statEarned"), value: `${formatNumber(totalEarned)} CZ$`, color: "text-cz-success" },
        ].map(s => (
          <Card key={s.label} className="p-3 text-center">
            <p className="text-cz-3 text-xs uppercase tracking-wider mb-1">{s.label}</p>
            <p className={`font-mono font-bold text-sm ${s.color}`}>{s.value}</p>
          </Card>
        ))}
      </div>
      )}
      </>}
        </>
      )}
      {loading || !tableEngine.ready ? (
        // #2849 bølge 2: canonical loading-state — chrome (Section) renderer altid,
        // kun body swapper; aldrig en spinner inde i et kort.
        // #9447: motoren vælges, før rækkerne tegnes, og skifter aldrig bagefter
        // (EngineDataTable.tsx).
        <Section><SkeletonLines lines={6} /></Section>
      ) : (
        <>
          <EngineDataTable
            engine={tableEngine}
            hiddenColumns={standard ? hiddenColumns : null}
            titleBar={isMobile ? control => <HistoryControls modes={modes} columns={control} /> : standard ? () => (
              <div data-history-controls className="flex flex-wrap items-center justify-between border-b border-cz-border">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 text-xs tabular-nums text-cz-2">
                  {seasonPicker}
                  {totalsFailed ? <div className="border-s border-cz-border ps-3">{totalsError}</div> : [
                    [t("history.statBought"), myWins, t("history.statSpent"), totalSpent, "text-cz-danger"],
                    [t("history.statSold"), mySales, t("history.statEarned"), totalEarned, "text-cz-success"],
                  ].map(([label, count, amountLabel, amount, color]) => (
                    <div className="flex flex-wrap gap-x-3 border-s border-cz-border ps-3" key={label}>
                      <span>{label} <strong className="font-semibold text-cz-1">{count}</strong></span>
                      <span>{amountLabel} <strong className={`whitespace-nowrap font-semibold ${color}`}>{formatNumber(amount)} CZ$</strong></span>
                    </div>
                  ))}
                </div>
                <div className="ms-auto">
                  <TableTitleBar page="auction-history" columns={columnSheet} trailing={<Segmented {...modes} />}
                    className="border-b-0! [&_[data-testid=table-columns-open]_.sr-only]:not-sr-only [&_[data-testid=table-columns-open]]:text-xs" />
                </div>
              </div>
            ) : null}
            dense={standard}
            className={standard ? STANDARD_ROW_CLASS : isMobile ? "[&_tbody_td]:py-1 [&_tbody_td]:h-[53px] [&_[data-name-stack]]:block" : undefined}
            label={t("common:nav.item.auctions")}
            columns={columns}
            // #9447: mens en ny side hentes, står skelettet i stedet for de gamle
            // rækker (kittets indlæsning), og filterlinjen bliver stående.
            rows={fetching ? [] : auctions}
            rowKey={(a) => a.id}
            rowProps={(a) => ({
              className: "cursor-pointer",
              onClick: () => a.rider?.id && navigate(`/riders/${a.rider.id}`),
            })}
            sort={sort}
            sortDir={sortDir}
            onSort={handleSort}
            mobileColumnCount={2}
            mobileDefaults={["price", "time"]}
            // Som Transfers: med en handlingskolonne blandt de tre skal navnet
            // kunne gå ned til 80 px, for at tabellen holder sig inden for 390 px.
            mobileNameMinClass="min-w-20"
            viewModes={legacy ? modes : null}
            count={!fetching && auctions.length > 0 ? t("auctions:list.countLine", { shown: auctions.length, total }) : null}
            empty={fetching ? (
              <div aria-busy="true"><SkeletonLines lines={6} /></div>
            ) : loadError ? (
              // #2849 bølge 2: canonical error-state, samme genbrugte kopi som
              // AuctionsPage's loadError (#1350) — retry er altid secondary sm.
              <ErrorState
                description={t("auctions:loadError.message")}
                action={<Button size="sm" variant="secondary" onClick={() => loadAuctions()}>{t("auctions:loadError.retry")}</Button>}
              />
            ) : (
              <EmptyState
                icon={<GavelIcon size={28} aria-hidden="true" />}
                title={
                  filter === "won" ? t("history.emptyWon")
                    : filter === "sold" ? t("history.emptySold")
                    : filter === "lost" ? t("history.emptyLost")
                    : t("history.emptyAll")
                }
              />
            )}
          />

          {/* Pagination */}
          {total > PER_PAGE && (
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-cz-3 text-xs">
                {t("history.pageOf", { page, total: pageCount })}
              </span>
              <div className="flex gap-2">
                <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}
                  iconLeft={<ChevronLeftIcon size={14} aria-hidden="true" />}>
                  {t("history.prev")}
                </Button>
                <Button variant="secondary" size="sm" disabled={page * PER_PAGE >= total} onClick={() => setPage(p => p + 1)}
                  iconRight={<ChevronRightIcon size={14} aria-hidden="true" />}>
                  {t("history.next")}
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {/* #3401: post-hammerslag-reveal af budkrigen — kun realiserede bud,
          aldrig proxy-lofter (se komponentens doc-comment). */}
      <AuctionBidWarModal
        open={Boolean(bidWarAuction)}
        onClose={closeBidWar}
        riderName={bidWarAuction?.rider ? `${bidWarAuction.rider.firstname} ${bidWarAuction.rider.lastname}` : ""}
        finalPrice={bidWarAuction?.current_price}
        winnerId={bidWarAuction?.current_bidder_id}
        bids={bidWarBids}
        loading={bidWarLoading}
      />
    </div>
  );
}
