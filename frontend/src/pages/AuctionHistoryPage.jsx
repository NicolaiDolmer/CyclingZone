import { useState, useEffect, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { useNavigate, NavLink } from "react-router";
import { useTranslation } from "react-i18next";
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import NationCell from "../components/rider/NationCell";
import RiderBadges from "../components/rider/RiderBadges";
import AuctionBidWarModal from "../components/AuctionBidWarModal";
import { ageBadgeKey } from "../lib/riderAge";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { formatNumber, formatDate } from "../lib/intl";
import {
  Card, Button, EmptyState, ErrorState, GavelIcon, FlameIcon,
  PageHeader, Section, SkeletonLines,
  ChevronLeftIcon, ChevronRightIcon,
} from "../components/ui";
import Badge from "../components/ui/Badge.tsx";
import { buttonClass } from "../components/ui/buttonStyles.js";
// #9447 (TASTE P25): tabellen tegnes af den fælles tabel. Kontakten
// `tanstack_table_9074` vælger motoren i EngineDataTable; siden tegner aldrig
// selv en tabel.
import { EngineDataTable, useTanstackTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { buildColumnSheet } from "../components/ui/dataTable/columnSheet.ts";
import { useIsMobileViewport } from "../hooks/useMediaQuery";
import { useSortState } from "../lib/useTableSort.js";
import { resolveAuctionHistorySort, DEFAULT_AUCTION_HISTORY_SORT } from "../lib/auctionHistorySort.js";

// #9447 (TASTE P25 punkt 4): 33 px rækker på computeren = 6 px cellepolstring
// om 20 px indhold + 1 px hairline, som på Auktioner (#9442).
const STANDARD_ROW_CLASS = "[&_tbody_td]:py-1.5";
// Kontroller i en række er 26 px høje på standarden. `-my-1` lader de 26 px gå
// ind i cellens luft, så en række med en knap er lige så høj som en med tekst.
const ROW_CONTROL = "-my-1 h-[26px]";
// TASTE P13: en manglende værdi er en kort grund i dæmpet tekst, aldrig en streg.
const MISSING = "whitespace-nowrap font-sans text-xs text-cz-3";

function timeAgo(dateStr, t) {
  if (!dateStr) return null;
  const diff = new Date() - new Date(dateStr);
  const m = Math.floor(diff / 60000);
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  if (m < 1) return t("common:time.justNow");
  if (m < 60) return t("common:time.minutesAgo", { m });
  if (h < 24) return t("common:time.hoursAgo", { h });
  if (d < 7) return t("common:time.daysAgo", { d });
  // Ét kort tal pr. celle: i år uden årstal (hele datoen står i tooltippen).
  return new Date(dateStr).getFullYear() === new Date().getFullYear()
    ? formatDate(dateStr, null, { day: "numeric", month: "short" })
    : formatDate(dateStr);
}

function isAuctionSeller(auction, teamId) {
  return auction?.seller_team_id === teamId && auction?.rider?.team_id === teamId;
}

// #244: self-purchase = manageren er BÅDE sælger og vinder. Skal vises neutralt
// (ingen +/- prefix, "(selv)"-badge) så det er tydeligt at handlen er en intern
// rytter-tilbagekøb og ikke et reelt nettoflow.
function isSelfPurchase(auction, teamId) {
  if (!auction?.current_bidder_id || !teamId) return false;
  return auction.current_bidder_id === teamId && auction.seller_team_id === teamId;
}

function getAuctionLeaderId(auction) {
  if (auction?.current_bidder_id) return auction.current_bidder_id;
  if (!auction?.is_guaranteed_sale && auction?.seller_team_id && auction?.rider?.team_id !== auction.seller_team_id) {
    return auction.seller_team_id;
  }
  return null;
}

export default function AuctionHistoryPage() {
  const navigate = useNavigate();
  const { t } = useTranslation(["auctions", "common"]);
  const { t: tRider } = useTranslation("rider");
  // #3071: sæson-referenceår til alders-badget (se riderAge.js).
  const seasonYear = useActiveSeasonYear();
  const isMobile = useIsMobileViewport();
  // #9447 (TASTE P25): historikken på tabelstandarden bag `tanstack_table_9074`.
  // Slukket = den fælles DataTable. Tændt = den fælles TanStack-tabel
  // (EngineDataTable), og på computeren (`standard`) desuden standardens form:
  // lave rækker, 26 px knapper, flaget i den faste navnecelle, «Se budkrigen»
  // fast i højre kant og kolonnearket. Telefonen (D-047) er ens i begge tilstande.
  const tableEngine = useTanstackTableEngine();
  const standard = tableEngine.on && !isMobile;
  // Kolonnearkets valg (skjulte kolonnenøgler) går gennem TanStacks
  // kolonnesynlighed (`hiddenColumns`). Valget lever, til siden genindlæses:
  // kontovalget (lib/accountColumnChoice.ts) kender ikke denne tabels nøgle
  // endnu, og en ny nøgle kræver backendens UI_PREF_SCHEMA (uden for denne PR).
  const [hiddenColumns, setHiddenColumns] = useState(() => new Set());
  const [auctions, setAuctions] = useState([]);
  // `loading` er KUN den første hentning. Filteret står nu i tabellens egen
  // bjælke; skiftede tabellen ud med et skelet ved hvert filter-, sorterings-
  // eller sideskift, forsvandt knappen under fingeren (og fokus med den).
  // Rækkerne bliver derfor stående, til de nye er hentet.
  const [loading, setLoading] = useState(true);
  // #2849 bølge 2: terminal, retry-bar fejl-state — samme mønster som
  // AuctionsPage (#1350), så en fejlet historik-fetch viser canonical ErrorState
  // i stedet for at ligne en tom historik.
  const [loadError, setLoadError] = useState(false);
  const [myTeamId, setMyTeamId] = useState(null);
  const [filter, setFilter] = useState("all"); // all | won | sold | lost
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  // #246: stats fetched separat så de er korrekte på tværs af pagination —
  // tidligere blev de udregnet fra current page's 30 rækker, hvilket gjorde
  // counters inkonsistente med fane-filteret og misvisende totalt.
  const [stats, setStats] = useState({ wins: 0, sales: 0, spent: 0, earned: 0 });
  // #256: bud-tal pr. auktion — antal bud + antal forskellige hold der bød.
  // Client-side aggregation af auction_bids (public-read RLS) for de auktioner
  // der er synlige på den aktuelle side. Map: auctionId -> { bids, bidders }.
  const [bidStats, setBidStats] = useState({});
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

  async function loadMyTeam() {
    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
    if (!user) return;
    const { data: t } = await supabase.from("teams").select("id").eq("user_id", user.id).maybeSingle();
    if (t) setMyTeamId(t.id);
  }

  // #256: hent bud-rækker for de synlige auktioner og aggregér client-side til
  // antal bud + antal forskellige hold pr. auktion. auction_bids har public-read
  // RLS (SELECT qual=true), så anon/authenticated får rækkerne uden service_role.
  // Kun én ekstra query pr. side (afgrænset af de max 30 synlige auction-ids).
  const loadBidStats = useCallback(async (auctionIds) => {
    if (!auctionIds || auctionIds.length === 0) {
      setBidStats({});
      return;
    }
    const { data, error } = await supabase
      .from("auction_bids")
      .select("auction_id, team_id")
      .in("auction_id", auctionIds);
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
  }, []);

  // #4448: memoized så effekten nedenfor kan liste den — ESLint holder nu
  // selv øje med at filter/sortering/side er komplette. loadBidStats er
  // flyttet op over denne for at kunne stå i dependency-arrayet.
  const loadAuctions = useCallback(async () => {
    if (!myTeamId) return;
    setLoadError(false);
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
      query = query.eq("seller_team_id", myTeamId);
    } else if (filter === "lost") {
      query = query.neq("current_bidder_id", myTeamId).neq("seller_team_id", myTeamId);
    }

    // #2293: server-side kolonne-sort via whitelist (resolveAuctionHistorySort);
    // ukendt/manglende sort/dir falder tilbage til actual_end desc.
    // #249: sekundær sortering på beløb (faldende) så auktioner med samme
    // primær-sort-værdi (fx samme sluttidspunkt) vises med højeste bud først.
    const { sort: safeSort, dir: safeDir } = resolveAuctionHistorySort(sort, sortDir);
    query = query.order(safeSort, { ascending: safeDir === "asc" });
    if (safeSort !== "current_price") {
      query = query.order("current_price", { ascending: false });
    }
    query = query.range((page - 1) * PER_PAGE, page * PER_PAGE - 1);

    // #2849 bølge 2: samme fejl-diskriminator som resten af koden ({data,error}
    // i stedet for kastet exception) — supabase returnerer error i stedet for at
    // reject'e, så den skal læses eksplicit for ikke at ligne en tom historik.
    const { data, count, error } = await query;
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
    loadBidStats(rows.map(a => a.id));
  }, [myTeamId, filter, sort, sortDir, page, loadBidStats]);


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

  // #246: aggregat-stats korrekt på tværs af alle ikke-kun-aktuel-side
  // afsluttede auktioner. Henter prisrækker for vundne + solgte og summerer
  // klient-side (Supabase REST har ikke SUM aggregate uden RPC).
  // #244: self-purchases (sælger=køber) tæller som Win OG Sale i counters
  // (begge dele er sande), men ekskluderes fra Brugt/Tjent — der er intet
  // reelt nettoflow når manageren køber sin egen rytter tilbage.
  const loadStats = useCallback(async () => {
    if (!myTeamId) return;
    const [wonRes, soldRes] = await Promise.all([
      supabase
        .from("auctions")
        .select("current_price, seller_team_id", { count: "exact" })
        .eq("status", "completed")
        .eq("current_bidder_id", myTeamId),
      supabase
        .from("auctions")
        .select("current_price, current_bidder_id", { count: "exact" })
        .eq("status", "completed")
        .eq("seller_team_id", myTeamId)
        .not("current_bidder_id", "is", null),
    ]);
    const wins = wonRes.count || 0;
    const sales = soldRes.count || 0;
    const spent = (wonRes.data || [])
      .filter(a => a.seller_team_id !== myTeamId)
      .reduce((s, a) => s + (a.current_price || 0), 0);
    const earned = (soldRes.data || [])
      .filter(a => a.current_bidder_id !== myTeamId)
      .reduce((s, a) => s + (a.current_price || 0), 0);
    setStats({ wins, sales, spent, earned });
  }, [myTeamId]);

  useEffect(() => { loadMyTeam(); }, []);
  useEffect(() => { loadAuctions(); loadStats(); }, [loadAuctions, loadStats]);

  // #246: hold pagination-state synkron med filter — uden dette kunne man stå
  // på side 5 i "Alle" og skifte til "Købt" som kun har 1 side, og lande på
  // tom side 5.
  // #2293: samme reset ved kolonne-sort-skift, ellers kan man stå på side 5 og
  // sortere om, og lande på en side der ikke matcher den nye rækkefølge.
  useEffect(() => { setPage(1); }, [filter, sort, sortDir]);

  const { wins: myWins, sales: mySales, spent: totalSpent, earned: totalEarned } = stats;

  // TASTE P5 + P21: et holdnavn står på én linje. Er det længere end kolonnen,
  // afkortes det, og hele navnet står i tooltippen.
  const teamCell = (team, missing) => (team?.name ? (
    <span className="block max-w-40 truncate" title={team.name}>
      <TeamLink id={team.id} stopPropagation className="text-cz-2">{team.name}</TeamLink>
    </span>
  ) : (
    <span className={MISSING}>{missing}</span>
  ));

  const columns = [
    {
      key: "nation",
      header: t("history.colNation"),
      mobileLabel: t("history.colNation"),
      compact: true,
      mobileLead: true,
      // På standarden står flaget i navnecellen (kun én kolonne kan stå fast til venstre).
      ...(standard ? { mobileOnly: true } : null),
      render: (a) => <NationCell code={a.rider?.nationality_code} flagOnly={isMobile} />,
    },
    {
      // Låst ejer-regel (TASTE P21): navnecellen viser kun navnet.
      key: "rider", header: t("table.rider"), sticky: true,
      render: (a) => (
        <>
          {standard && <NationCell code={a.rider?.nationality_code} flagOnly />}
          <RiderLink id={a.rider?.id} stopPropagation
            className="font-medium text-cz-1 transition-colors hover:text-cz-accent-t">
            {a.rider?.firstname} {a.rider?.lastname}
          </RiderLink>
        </>
      ),
    },
    // #9447 (som Auktioner, #9442): pris og tid står lige efter navnet, så de
    // ses uden vandret rul i sidens smalle bredde (max-w-4xl).
    {
      key: "price", header: t("history.colPrice"), numeric: true, sortKey: "current_price",
      render: (a) => {
        if (!a.current_bidder_id) return <span className={MISSING}>{t("history.notSold")}</span>;
        const price = `${formatNumber(a.current_price)} CZ$`;
        // #244: self-purchase = intet nettoflow (selv til selv): neutral pris
        // uden fortegn.
        if (isSelfPurchase(a, myTeamId)) return <span className="whitespace-nowrap font-bold text-cz-2">{price}</span>;
        const iWon = getAuctionLeaderId(a) === myTeamId;
        const iSold = isAuctionSeller(a, myTeamId);
        // TASTE P3: en pris, der hverken er min udgift eller min indtægt, står
        // i tekstfarven og fremhæves med vægt. Aldrig guld-tal.
        return (
          <span className={`whitespace-nowrap font-bold ${iWon ? "text-cz-danger" : iSold ? "text-cz-success" : "text-cz-1"}`}>
            {iWon ? "-" : iSold ? "+" : ""}{price}
          </span>
        );
      },
    },
    {
      key: "time", header: t("history.colTime"), numeric: true, sortKey: "actual_end",
      // D-047: på telefonen er overskriften kort ("Tid"), så navnet får pladsen.
      mobileHeader: t("card.time"),
      render: (a) => {
        const when = timeAgo(a.actual_end, t);
        return when
          ? <span className="whitespace-nowrap text-xs text-cz-3" title={formatDate(a.actual_end)}>{when}</span>
          : <span className={MISSING}>{t("history.noEndTime")}</span>;
      },
    },
    {
      key: "status", header: t("history.colStatus"),
      render: (a) => {
        const iWon = getAuctionLeaderId(a) === myTeamId;
        const iSold = isAuctionSeller(a, myTeamId);
        const noSale = !a.current_bidder_id;
        const iSelf = isSelfPurchase(a, myTeamId);
        const bids = bidStats[a.id];
        return (
          // TASTE P25 punkt 4: mærkerne står på én linje, så rækken ikke vokser.
          <div className="flex flex-nowrap items-center gap-1">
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
        return bids && bids.bids > 0
          ? <span className="text-cz-2">{formatNumber(bids.bids)}</span>
          : <span className={MISSING}>{t("history.noBids")}</span>;
      },
    },
    {
      // #3401: post-hammerslag-reveal. Kun auktioner, der fik bud, har en
      // budkrig at vise. #9447: handlingen har sin egen kolonne (TASTE P21),
      // fast i højre kant på standarden (P25 punkt 2). På telefon er den én af
      // de tre datakolonner (D-047), som et ikon med 44 px trykflade.
      key: "bidWar",
      header: <span className="sr-only">{t("history.bidWar")}</span>,
      mobileLabel: t("history.bidWar"),
      stickyEnd: standard,
      render: (a) => {
        const bids = bidStats[a.id];
        if (!bids || bids.bids <= 0) return null;
        const open = (e) => { e.stopPropagation(); openBidWar(a); };
        return isMobile ? (
          <Button variant="secondary" size="sm" onClick={open} className="px-0"
            aria-label={t("history.viewBidWar")} title={t("history.viewBidWar")}>
            <GavelIcon size={16} aria-hidden="true" />
          </Button>
        ) : (
          <span className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={open}
              className={standard ? `${ROW_CONTROL} whitespace-nowrap py-0` : "whitespace-nowrap"}>
              {t("history.viewBidWar")}
            </Button>
          </span>
        );
      },
    },
  ];

  // #9447 (TASTE P25 punkt 5): «Kolonner N/M» i titellinjen åbner kolonnearket.
  // Navnet og rækkehandlingen er låst. Flaget hører til navnecellen på
  // standarden (som på Auktioner) og er derfor ikke en række i arket.
  const sheetColumns = [
    { key: "rider", label: t("table.rider"), group: "rider", locked: true },
    { key: "status", label: t("history.colStatus"), group: "rider" },
    { key: "price", label: t("history.colPrice"), group: "auction" },
    { key: "time", label: t("history.colTime"), group: "auction" },
    { key: "seller", label: t("table.seller"), group: "auction" },
    { key: "winner", label: t("history.colWinner"), group: "auction" },
    { key: "bids", label: t("history.colBids"), group: "auction" },
    { key: "bidWar", label: t("history.bidWar"), group: "auction", locked: true },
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
  const pageCount = Math.ceil(total / PER_PAGE);

  return (
    <div className="max-w-4xl mx-auto">
      {/* PAGE_TEMPLATES (sidehovedets handlinger) + TASTE P3: én stille grå
          knap tilbage til de aktive auktioner, spejlvendt af Auktioners
          «Historik». Antallet, der før stod i «Historik (N)», står nu i
          tællelinjen under tabellen. */}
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
            titleBar={standard ? { page: "auction-history", columns: columnSheet } : null}
            dense={standard}
            className={standard ? STANDARD_ROW_CLASS : undefined}
            label={t("common:nav.item.auctions")}
            columns={columns}
            rows={auctions}
            rowKey={(a) => a.id}
            rowProps={(a) => ({
              className: "cursor-pointer",
              onClick: () => a.rider?.id && navigate(`/riders/${a.rider.id}`),
            })}
            sort={sort}
            sortDir={sortDir}
            onSort={handleSort}
            mobileDefaults={["price", "time", "bidWar"]}
            // Som Transfers: med en handlingskolonne blandt de tre skal navnet
            // kunne gå ned til 80 px, for at tabellen holder sig inden for 390 px.
            mobileNameMinClass="min-w-20"
            // PAGE_TEMPLATES: filteret er kittets Segmented i tabellens egen
            // bjælke (computer) og de første piller i chip-rækken (telefon).
            viewModes={{
              label: t("common:table.titleBar.filters"),
              value: filter,
              onChange: setFilter,
              options: [
                { value: "all", label: t("history.filterAll") },
                { value: "won", label: t("history.filterBought", { count: myWins }) },
                { value: "sold", label: t("history.filterSold", { count: mySales }) },
              ],
            }}
            count={auctions.length > 0 ? t("auctions:list.countLine", { shown: auctions.length, total }) : null}
            empty={loadError ? (
              // #2849 bølge 2: canonical error-state, samme genbrugte kopi som
              // AuctionsPage's loadError (#1350) — retry er altid secondary sm.
              <ErrorState
                description={t("auctions:loadError.message")}
                action={<Button size="sm" variant="secondary" onClick={loadAuctions}>{t("auctions:loadError.retry")}</Button>}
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
