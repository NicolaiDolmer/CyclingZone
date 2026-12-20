import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import RiderFilters from "../components/RiderFilters";
import { useClientRiderFilters } from "../lib/useRiderFilters";
import { ABILITY_STATS as STATS, ABILITY_SELECT, flattenAbilities } from "../lib/abilities";
import { supabase } from "../lib/supabase";
import { useNavigate } from "react-router";
import NationCell from "../components/rider/NationCell";
import RiderNameCell from "../components/rider/RiderNameCell";
import RiderBadges from "../components/rider/RiderBadges";
import RiderTypeBadge from "../components/rider/RiderTypeBadge";
import TeamCell from "../components/rider/TeamCell";
import { ageBadgeKey, getRiderAge } from "../lib/riderAge";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { useIsMobileViewport } from "../hooks/useMediaQuery";
import { statStyle, statPlateStyle } from "../lib/statColor";
import { riderOverallRating } from "../lib/riderRating";
import { useTypeColumnLabel } from "../lib/useTypeColumnLabel.ts";
import { WithBestRole } from "../components/rider/BestRoleTag.jsx";
import { formatCz, getRiderMarketValue, getRiderSalary } from "../lib/marketValues.js";
import { formatNumber } from "../lib/intl";
import { cycleSortState } from "../lib/riderSort";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import {
  ExchangeIcon, CheckIcon, PageLoader, ToastViewport,
  PageHeader, Button, EmptyState, StarIcon, FilterIcon,
  ChevronLeftIcon, ChevronRightIcon, Input, SearchIcon,
} from "../components/ui";
import ScoutablePotentiale from "../components/rider/ScoutablePotentiale";
import { useScouting } from "../lib/useScouting";
import { scoutSortValue } from "../lib/scouting";
import WatchlistStar from "../components/WatchlistStar";
import { CompareToggle, CompareBar, MAX_COMPARE } from "../components/CompareSelection";
import AbilityValue from "../components/ui/AbilityValue.tsx";
import { EngineDataTable, useTanstackTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { buildColumnSheet } from "../components/ui/dataTable/columnSheet.ts";
import { useAccountColumnChoice } from "../lib/accountColumnChoice.ts";

// Stat-kolonner = de 15 CZ-evner (delt config lib/abilities.js, importeret som STATS).
// #1529: erstattede de 14 PCM stat_*-kolonner — visningen viser nu evner.
// #2849 bølge 2: tabellen migreret til den kanoniske DataTable (T2 wide-data,
// docs/design/PAGE_TEMPLATES.md) — sorterings-UI leveres nu af DataTable selv,
// så den lokale SortTh-header er væk; cyklus-logikken (handleSort) er uændret.

const PAGE_SIZE = 50;
// #9329 (TASTE P25 punkt 4): kontroller i en række er 26 px høje på computeren.
// `-my-1` lader de 26 px gå 4 px ind i cellens luft over og under, så en række
// med en kontrol er lige så høj som en række med tekst.
const ROW_CONTROL = "-my-1 h-[26px]";
const ROW_ICON_CONTROL = `${ROW_CONTROL} inline-flex w-[26px] items-center justify-center`;
// Matches ToastViewport's default auto-dismiss duration (#2467).
const TOAST_DURATION_MS = 4000;

// #9329: en kontrol i en række står som blok på standarden. Som tekst på en
// linje (inline) løfter dens grundlinje linjen, og rækken bliver højere end en
// række med ren tekst. Uden for standarden tegnes kontrollen som før.
function RowControl({ block, children }) {
  return block ? <span className="flex">{children}</span> : children;
}

// #9329 (TASTE P25 punkt 5): kolonnearkets kolonner i arkets rækkefølge og
// grupper. Navnet og rækkehandlingen er låst. Nøglerne er også det, kontovalget
// gemmer under `table_hidden_columns_watchlist`.
const SHEET_COLUMNS = [
  { key: "nation", group: "rider" },
  { key: "rider", group: "rider", locked: true },
  { key: "team", group: "rider" },
  { key: "badges", group: "rider" },
  { key: "age", group: "rider" },
  { key: "type", group: "rider" },
  { key: "rating", group: "level" },
  { key: "potential", group: "level" },
  { key: "value", group: "economy" },
  { key: "salary", group: "economy" },
  ...STATS.map(({ key }) => ({ key, group: "abilities" })),
  { key: "compare", group: "list" },
  { key: "star", group: "list" },
  { key: "note", group: "list" },
  { key: "action", group: "list", locked: true },
];
const SHEET_KEYS = SHEET_COLUMNS.map((c) => c.key);

export default function WatchlistPage() {
  const navigate = useNavigate();
  const { t } = useTranslation("watchlist");
  // #3045: mobil-fold-tekst for ryttertype (samme namespace som /riders' #2849 bølge 2).
  const { t: tTypes } = useTranslation("riderTypes");
  const typeColumnLabel = useTypeColumnLabel(); // #5435
  // #4036: mobil-fold-tekst for markeds-status (RiderBadges' korte labels — se nedenfor).
  const { t: tRider } = useTranslation("rider");
  const scouting = useScouting();
  // #5122: styrer baade det udenfor-fold soegefelt og hvorvidt RiderFilters'
  // eget "q"-felt skjules — se kommentaren ved render-stedet.
  const isMobile = useIsMobileViewport();
  // #3071: sæson-referenceår til alders-visning/badges/filtre (se riderAge.js).
  const seasonYear = useActiveSeasonYear();
  // #9329 (TASTE P25): ønskelisten på tabelstandarden bag `tanstack_table_9074`.
  // Slukket = den nuværende DataTable, uændret. Tændt = den fælles TanStack-tabel
  // (EngineDataTable), og på computeren (`standard`) desuden standardens form:
  // 26 px kontroller, én linje pr. celle, evne-matrix, fast handling i højre kant
  // og kolonnearket. Telefonen (D-047) er uændret i begge tilstande.
  const tableEngine = useTanstackTableEngine();
  const standard = tableEngine.on && !isMobile;
  // Kolonnearkets valg (skjulte kolonnenøgler) gemmes på kontoen under
  // `table_hidden_columns_watchlist` og går gennem TanStacks kolonnesynlighed.
  // Backendens allowliste får nøglen i den fælles PR (#9466); indtil da afviser
  // serveren den, og valget lever i den lokale kopi på enheden. Slukket eller
  // på telefon hentes intet. Ønskelisten har intet gammelt valg på enheden.
  const accountColumns = useAccountColumnChoice("table_hidden_columns_watchlist", SHEET_KEYS, null, standard);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState(null);
  const [editingNote, setEditingNote] = useState(null);
  const [noteText, setNoteText] = useState("");
  const [page, setPage] = useState(1);
  const [compareIds, setCompareIds] = useState([]);
  const [actionError, setActionError] = useState("");
  const [auctionRiderIds, setAuctionRiderIds] = useState(() => new Set());
  // #4036 (spiller-rapport 20/8): fast-pris transferliste-status pr. rytter,
  // adskilt fra auktion — samme "open"/"negotiating" aktiv-definition som
  // TeamPage's loadOwnTransferListings (#3810). transfer_listings er offentligt
  // læsbar (RLS "Public read"), så ingen ny endpoint nødvendig.
  const [listedRiderIds, setListedRiderIds] = useState(() => new Set());
  const [toasts, setToasts] = useState([]);

  function dismissToast(id) {
    setToasts(prev => prev.filter(item => item.id !== id));
  }

  function toggleCompare(riderId) {
    setCompareIds(prev => {
      if (prev.includes(riderId)) return prev.filter(id => id !== riderId);
      if (prev.length >= MAX_COMPARE) return prev;
      return [...prev, riderId];
    });
  }

  async function loadWatchlist() {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
    if (!user) { setLoading(false); return; }
    setUserId(user.id);
    const { data } = await supabase
      .from("rider_watchlist")
      .select(`id, note, created_at,
        rider:rider_id(id, firstname, lastname, birthdate, market_value, is_u25,
          salary, current_production_value, team_id, nationality_code, primary_type, secondary_type, prize_earnings_bonus, ${ABILITY_SELECT},
          team:team_id(id, name))`)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    // Evnerne joines via rider_derived_abilities + flades op på rytter-objektet
    // (rider.climbing osv.) så render + klient-sort virker uændret (#1529).
    // #1918: et orphaned rider_id-join (slettet rytter) giver rider=null. Frasortér
    // ved kilden, så hverken filter-map (l.~138), render-loopet eller sort kan
    // deref'e e.rider.id på null og vælte hele siden.
    const list = (data || [])
      .filter(e => e.rider)
      .map(e => ({ ...e, rider: flattenAbilities(e.rider) }));
    setEntries(list);

    // #251: markér ryttere der allerede er i en aktiv auktion, så vi kan vise
    // status-badge + undgå at tilbyde "Start auktion" (ellers fejler backend
    // med en sen in-app fejl-popup). Auktioner er læsbare for alle (auktionshus).
    const riderIds = list.map(e => e.rider?.id).filter(Boolean);
    if (riderIds.length) {
      const { data: auctions } = await supabase
        .from("auctions")
        .select("rider_id")
        .in("status", ["active", "extended"])
        .in("rider_id", riderIds);
      setAuctionRiderIds(new Set((auctions || []).map(a => a.rider_id)));

      // #4036: rytteren kan samtidig være under aktiv fast-pris-liste (uafhængig
      // af auktion) — vis begge status-ikoner, prisen behøver ikke stå her
      // (spilleren klikker ind for detaljer).
      const { data: listings } = await supabase
        .from("transfer_listings")
        .select("rider_id")
        .in("status", ["open", "negotiating"])
        .in("rider_id", riderIds);
      setListedRiderIds(new Set((listings || []).map(l => l.rider_id)));
    } else {
      setAuctionRiderIds(new Set());
      setListedRiderIds(new Set());
    }
    setLoading(false);
  }

  useEffect(() => { loadWatchlist(); }, []);

  function pushToast(tone, title) {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev, { id, tone, title }]);
  }

  // #3012: begge writes ignorerede tidligere { error } og flippede UI'et før
  // svaret overhovedet var kendt — en afvist delete/update lod raekken/noten
  // stå forkert indtil reload uden nogen feedback.
  async function removeFromWatchlist(riderId) {
    const { error } = await supabase.from("rider_watchlist")
      .delete().eq("user_id", userId).eq("rider_id", riderId);
    if (error) {
      pushToast("danger", t("removeFailed"));
      reportActionFailure("watchlist_rider_remove", { reason: error.message, context: { riderId } });
      return;
    }
    setEntries(prev => prev.filter(e => e.rider.id !== riderId));
  }

  async function saveNote(entryId) {
    const { error } = await supabase.from("rider_watchlist")
      .update({ note: noteText }).eq("id", entryId);
    if (error) {
      pushToast("danger", t("noteSaveFailed"));
      reportActionFailure("watchlist_note_save", { reason: error.message, context: { entryId } });
      return;
    }
    setEntries(prev => prev.map(e => e.id === entryId ? { ...e, note: noteText } : e));
    setEditingNote(null);
  }

  async function startAuction(rider) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${import.meta.env.VITE_API_URL}/api/auctions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ rider_id: rider.id, starting_price: getRiderMarketValue(rider) }),
    });
    if (res.ok) {
      // Vis squad-cap-warning hvis bud bringer manager over max (#29 — non-blocking).
      const data = await res.json().catch(() => ({}));
      const warning = (data.warnings || []).find(w => w?.code === "squad_capacity_exceeded");
      if (warning) {
        const fine = warning.finePerRider * warning.exceedBy;
        const points = warning.penaltyPointsPerRider * warning.exceedBy;
        const message = t("auctionStarted", {
          total: warning.totalAfter,
          max: warning.maxRiders,
          exceed: warning.exceedBy,
          fine: formatNumber(fine),
          points,
        });
        // #2467: native alert() replaced with the shared Toast component (same
        // pattern as ToastViewport elsewhere in the codebase). The translated
        // message uses "\n\n" to separate a short headline from the detail.
        // alert() used to block until dismissed, so the navigate() below only ran
        // once the manager had actually read the message — delay the navigate by
        // the toast's visible duration so a non-blocking toast doesn't get
        // whisked away by the route change before it can be read.
        const [toastTitle, ...toastRest] = message.split("\n\n");
        const toastId = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setToasts(prev => [...prev, {
          id: toastId,
          tone: "warning",
          title: toastTitle,
          description: toastRest.join("\n\n"),
        }]);
        setTimeout(() => navigate("/auctions"), TOAST_DURATION_MS);
        return;
      }
      navigate("/auctions");
    } else {
      // #864-fund 5: ingen rå backend-fejl via native alert() — vis oversat in-app besked.
      setActionError(t("auctionError"));
      setTimeout(() => setActionError(""), 5000);
    }
  }

  // #1162: dekorér med estimat-midtpunkt så potentiale-kolonnen kan sorteres
  // uden den rå (server-skjulte) potentiale. #3045: _ovr = samme 1-99-rating
  // som holdsiden/auktionerne (riderOverallRating) — bruges til rating-
  // kolonnen der foldes ind i portræt-underlinjen.
  const riderFilters = useClientRiderFilters(
    entries.map(e => ({
      ...e.rider,
      _scoutMid: scoutSortValue(scouting.estimateFor(e.rider.id)),
      _ovr: riderOverallRating(e.rider),
    })),
    seasonYear,
  );
  const filteredRiders = new Set(riderFilters.filtered.map(r => r.id));
  const sort = riderFilters.filters.sort;
  const sortDir = riderFilters.filters.sort_dir;
  function handleSort(key) {
    // #1755: delt cyklus-logik så watchlist sorterer som de øvrige rytter-tabeller.
    const next = cycleSortState({ sort, dir: sortDir }, key);
    riderFilters.onChange("sort", next.sort);
    riderFilters.onChange("sort_dir", next.dir);
    setPage(1);
  }
  const filtered = entries.filter(e => filteredRiders.has(e.rider.id))
    .sort((a, b) => {
      const ai = riderFilters.filtered.findIndex(r => r.id === a.rider.id);
      const bi = riderFilters.filtered.findIndex(r => r.id === b.rider.id);
      return ai - bi;
    });
  const total = filtered.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const visible = filtered.slice(pageStart, pageStart + PAGE_SIZE);

  useEffect(() => { setPage(1); }, [riderFilters.filters]);

  // #9329: motoren vælges, før rækkerne tegnes, og skifter aldrig bagefter
  // (EngineDataTable.tsx). Et husket svar vælger straks; ellers ventes der højst
  // FLAG_WAIT_CAP_MS, samtidig med at ønskelisten hentes.
  if (loading || !tableEngine.ready) return (
    <PageLoader />
  );

  // #3045 — kolonne-definitioner til den kanoniske DataTable. Sticky
  // navnecelle (rytter). Portræt-kolonnekontrakten (samme regel som rytter-
  // databasen/holdsiden): Rating + Type + Værdi foldes ind i navnecellens
  // underlinje ≤640px — de tre ting man vurderer en rytter på. Nation/Hold/
  // Status/Alder er sekundær identitet og forbliver almindelige (scrollbare)
  // kolonner. Compare/stjerne/note/handling er interaktive og foldes IKKE ind
  // i mobil-underlinjen (giver ikke mening som tekst) — de forbliver
  // almindelige kolonner der scroller vandret bag den pinnede navnekolonne.
  const columns = [
    {
      key: "nation", header: t("thNation"), sortKey: "nationality_code",
      render: (entry) => <NationCell code={entry.rider.nationality_code} />,
    },
    {
      key: "rider", header: t("thRider"), sticky: true, sortKey: "firstname",
      render: (entry) => (
        <RiderNameCell id={entry.rider.id} firstname={entry.rider.firstname} lastname={entry.rider.lastname} />
      ),
    },
    {
      key: "compare",
      header: (
        <span title={t("compareTooltip")} className="flex justify-center">
          <ExchangeIcon size={14} aria-hidden="true" className="text-cz-3" />
        </span>
      ),
      compact: standard,
      render: (entry) => (
        <RowControl block={standard}>
          <CompareToggle
            active={compareIds.includes(entry.rider.id)}
            disabled={compareIds.length >= MAX_COMPARE}
            onToggle={() => toggleCompare(entry.rider.id)}
            className={standard ? `${ROW_CONTROL} min-w-[26px]` : ""}
          />
        </RowControl>
      ),
    },
    {
      // Standarden: kolonnen har et navn til skærmlæsere (som rytterdatabasen, #9147).
      key: "star", header: standard ? <span className="sr-only">{t("common:nav.item.watchlist")}</span> : "",
      compact: standard,
      render: (entry) => (
        <RowControl block={standard}>
          <WatchlistStar
            active
            onToggle={() => removeFromWatchlist(entry.rider.id)}
            className={standard ? ROW_ICON_CONTROL : ""}
          />
        </RowControl>
      ),
    },
    // #3045: samlet 1-99-rating (samme model + plade-styling som holdsiden/
    // auktionskortet — riderOverallRating). Ønskelisten havde ingen rating-
    // kolonne overhovedet.
    {
      key: "rating",
      header: <span title={t("thRatingTitle")}>{t("thRating")}</span>,
      mobileLabel: t("thRating"),
      sortKey: "_ovr",
      numeric: true,
      compact: standard,
      render: (entry) => {
        const ovr = riderOverallRating(entry.rider);
        // #5435: bedste rolle nu ved tallet når kontakten er tændt.
        return Number.isFinite(ovr) ? (
          <WithBestRole rider={entry.rider}>
            <span className={standard
              ? "-my-0.5 inline-flex items-center justify-center min-w-[30px] px-1.5 py-0.5 rounded-cz font-semibold leading-[18px]"
              : "inline-flex items-center justify-center min-w-[30px] px-1.5 py-0.5 rounded-cz font-semibold"}
              style={statPlateStyle(ovr)}>
              {ovr}
            </span>
          </WithBestRole>
        ) : <span className="text-cz-3">—</span>;
      },
    },
    {
      key: "team", header: t("thTeam"), sortKey: "team_id",
      render: (entry) => (standard
        ? <span className="whitespace-nowrap"><TeamCell team={entry.rider.team} freeLabel={t("teamFree")} /></span>
        : <TeamCell team={entry.rider.team} freeLabel={t("teamFree")} />),
    },
    {
      key: "badges", header: t("thBadges"), sortKey: "is_u25",
      // #4036: markeds-status (auktion/transferliste) skal være synlig UDEN
      // vandret scroll på mobil — ikke kun i desktop-tabellen. fold:true føjer
      // den derfor til sticky-rytterkolonnens underlinje ≤640px, samme mønster
      // som rating/type/værdi allerede bruger (PAGE_TEMPLATES-opskriften).
      fold: true,
      foldValue: (entry) => {
        const parts = [];
        if (auctionRiderIds.has(entry.rider.id)) parts.push(tRider("badges.label.auction"));
        if (listedRiderIds.has(entry.rider.id)) parts.push(tRider("badges.label.listed"));
        return parts.join(" · ");
      },
      render: (entry) => (
        <div className={standard ? "flex flex-nowrap items-center gap-1" : "flex flex-wrap items-center gap-1"}>
          {/* #4036: auktion/transferliste-status direkte i ønskelisten — spilleren
              skal se dette UDEN at klikke ind på hver rytter (prisen behøver ikke
              stå her, kun status). */}
          <RiderBadges badges={[
            ageBadgeKey(entry.rider, seasonYear),
            auctionRiderIds.has(entry.rider.id) && "auction",
            listedRiderIds.has(entry.rider.id) && "listed",
          ]} />
        </div>
      ),
    },
    {
      key: "age", header: t("thAge"), fold: true, numeric: true, sortKey: "birthdate",
      compact: standard,
      foldValue: (entry) => String(getRiderAge(entry.rider.birthdate, seasonYear) ?? "—"),
      render: (entry) => getRiderAge(entry.rider.birthdate, seasonYear) ?? "—",
    },
    {
      // #5435: badget er anlægget ("Natural role") når rating-kontakten er tændt.
      key: "type", header: typeColumnLabel, fold: true, sortKey: "primary_type",
      compact: standard,
      foldValue: (entry) => {
        const r = entry.rider;
        if (!r.primary_type) return "";
        const primary = tTypes(`types.${r.primary_type}`);
        const hasSecondary = r.secondary_type && r.secondary_type !== r.primary_type;
        return hasSecondary ? `${primary}/${tTypes(`types.${r.secondary_type}`)}` : primary;
      },
      // #9447 Fælles 4 (ejer 17/12): naturlig rolle er almindelig tekst på standarden.
      render: (entry) => (
        <RiderTypeBadge
          primaryType={entry.rider.primary_type}
          secondaryType={entry.rider.secondary_type}
          appearance={standard ? "line" : "badge"}
          className={standard ? "whitespace-nowrap" : ""}
        />
      ),
    },
    {
      key: "value", header: t("thValue"), numeric: true, sortKey: "value",
      compact: standard,
      render: (entry) => (
        // #9329 + #9447: ingen guldtal på standarden; værdien står som i rytterdatabasen.
        <span className={standard ? "text-cz-1 font-semibold" : "font-bold text-cz-accent-t"}>
          {formatCz(getRiderMarketValue(entry.rider)).replace(" CZ$", "")}
        </span>
      ),
    },
    {
      key: "salary", header: t("thSalary"), numeric: true, sortKey: "salary",
      render: (entry) => formatNumber(getRiderSalary(entry.rider)),
    },
    {
      key: "potential", header: t("thPotential"), sortKey: "_scoutMid",
      render: (entry) => (standard
        ? <span className="whitespace-nowrap"><ScoutablePotentiale rider={entry.rider} scouting={scouting} /></span>
        : <ScoutablePotentiale rider={entry.rider} scouting={scouting} />),
    },
    // #9329 + TASTE P22 (ejer 4/12): på standarden står evnerne som én matrix
    // med den fælles brik (AbilityValue) og evnens fulde navn i overskriftens
    // tooltip, som i rytterdatabasen. Slukket: kolonnerne er som før.
    ...STATS.map(({ key, label }) => (standard ? {
      key,
      header: <span title={tRider(`racePreview.derived.${key}`)}>{label}</span>,
      numeric: true,
      sortKey: key,
      tight: "matrix",
      render: (entry) => <AbilityValue value={entry.rider[key]} />,
    } : {
      key, header: label, numeric: true, sortKey: key,
      render: (entry) => (
        <span
          className="inline-block min-w-[28px] text-center text-xs font-mono px-1 py-0.5 rounded"
          style={statStyle(entry.rider[key] || 0)}
        >
          {entry.rider[key] || "—"}
        </span>
      ),
    })),
    {
      key: "note", header: t("thNote"),
      render: (entry) => (
        editingNote === entry.id ? (
          <div className={standard ? "-my-1 flex gap-1" : "flex gap-1"}>
            <input type="text" value={noteText} onChange={e => setNoteText(e.target.value)}
              onKeyDown={e => e.key === "Enter" && saveNote(entry.id)}
              className="flex-1 bg-cz-subtle border border-cz-border rounded px-2 py-1
                text-cz-1 text-xs focus:outline-hidden focus:border-cz-accent w-20"
              autoFocus placeholder={t("notePlaceholder")} aria-label={t("notePlaceholder")} />
            <button onClick={() => saveNote(entry.id)} aria-label={t("common:a11y.saveNote")}
              className="text-cz-success text-xs px-1"><CheckIcon size={14} aria-hidden="true" /></button>
          </div>
        ) : (
          <button onClick={() => { setEditingNote(entry.id); setNoteText(entry.note || ""); }}
            className={standard
              ? `${ROW_CONTROL} block max-w-24 truncate whitespace-nowrap text-xs text-cz-3 transition-colors hover:text-cz-2`
              : "text-cz-3 hover:text-cz-2 text-xs truncate max-w-24 block mx-auto transition-colors"}>
            {entry.note || t("addNote")}
          </button>
        )
      ),
    },
    {
      key: "action", header: t("thAction"),
      // #9329 (TASTE P25 punkt 2): rækkehandlingen står fast i højre kant på computeren.
      stickyEnd: standard,
      render: (entry) => {
        const r = entry.rider;
        const isFree = !r.team_id;
        const inAuction = auctionRiderIds.has(r.id);
        return (
          <div className="flex items-center justify-center gap-1.5">
            {inAuction ? (
              <span className="text-3xs px-2 py-0.5 rounded border font-medium uppercase
                bg-cz-accent/10 text-cz-accent-t border-cz-accent/30 whitespace-nowrap">
                {t("inAuction")}
              </span>
            ) : isFree ? (
              <Button variant="secondary" size="sm" onClick={() => startAuction(r)}
                className={standard ? `${ROW_CONTROL} whitespace-nowrap py-0` : "whitespace-nowrap"}>
                {t("startAuction")}
              </Button>
            ) : (
              <span className="text-cz-3 text-xs">—</span>
            )}
          </div>
        );
      },
    },
  ];

  // #9329 (TASTE P25 punkt 5): «Kolonner N/M» i titellinjen åbner kolonnearket
  // med alle tabellens kolonner i grupper. Navnet og rækkehandlingen er låst.
  // Listen er arkets rækkefølge; tabellens rækkefølge er uændret.
  const sheetLabels = {
    nation: t("thNation"),
    rider: t("thRider"),
    team: t("thTeam"),
    badges: t("thBadges"),
    age: t("thAge"),
    type: typeColumnLabel,
    rating: t("thRating"),
    potential: t("thPotential"),
    value: t("thValue"),
    salary: t("thSalary"),
    compare: t("compareTooltip"),
    star: t("common:nav.item.watchlist"),
    note: t("thNote"),
    action: t("thAction"),
  };
  const sheetColumns = SHEET_COLUMNS.map((c) => ({
    ...c,
    label: sheetLabels[c.key] ?? tRider(`racePreview.derived.${c.key}`),
  }));
  const columnGroupLabels = {
    rider: t("thRider"),
    level: t("columnGroups.level"),
    economy: t("columnGroups.economy"),
    abilities: t("columnGroups.abilities"),
    list: t("common:nav.item.watchlist"),
  };
  const columnSheet = standard
    ? buildColumnSheet({
        columns: sheetColumns,
        hidden: accountColumns.hidden,
        setHidden: accountColumns.setHidden,
        groupLabel: (group) => columnGroupLabels[group] ?? t("common:table.titleBar.otherGroup"),
      })
    : null;

  // Ingen rækker efter filtrene. På standarden står den i tabellens ramme under
  // titellinjen, så søg og filtre bliver stående og kan nulstilles.
  const filteredEmpty = (
    <EmptyState
      icon={<FilterIcon size={26} aria-hidden="true" />}
      title={t("common:controls.noFilterResults")}
      action={
        <Button variant="secondary" size="sm" onClick={riderFilters.onReset}>
          {t("common:controls.clearFilters")}
        </Button>
      }
    />
  );

  return (
    <div className="mx-auto max-w-[1600px]">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle", { count: entries.length })}
        // #2849 bølge 2: kun ÉN gold primary-knap pr. view — når ønskelisten er
        // tom, er EmptyState'ens egen CTA den ene primary, så header-knappen
        // udelades i stedet for at duplikere den (samme mål, to gold-knapper).
        actions={entries.length > 0 ? (
          <Button variant="primary" size="sm" onClick={() => navigate("/riders")}>
            {t("addRiders")}
          </Button>
        ) : null}
      />

      {actionError && (
        <div role="alert" className="mb-4 rounded-cz border border-cz-danger/30 bg-cz-danger-bg px-4 py-2.5 text-sm text-cz-danger">
          {actionError}
        </div>
      )}

      {entries.length === 0 ? (
        <EmptyState
          icon={<StarIcon size={26} aria-hidden="true" />}
          title={t("emptyTitle")}
          description={t("emptyBody")}
          action={<Button size="sm" onClick={() => navigate("/riders")}>{t("emptyCta")}</Button>}
        />
      ) : (
        <>
          {/* #5122: soegefeltet var kun tilgaengeligt inde bag RiderFilters'
              mobil-fold (panelOpen), skjult indtil man klikkede den aabent —
              "umuligt at soege" paa mobil. Denne staar UDEN for folden og er
              synlig som det foerste under sidehovedet paa mobil, uden klik.
              isMobile (useIsMobileViewport, samme 640px-graense som Tailwinds
              sm — D-047) styrer BEGGE sider af det samme valg: feltet vises
              her OG skjules i RiderFilters' panel (hideFields=["q"]) saa der
              aldrig staar to soegefelter naar folden aabnes paa mobil.
              Desktop uaendret: isMobile er false, feltet her renderes slet
              ikke, og RiderFilters viser sit oprindelige felt som foer. */}
          {isMobile && (
            <div className="relative mb-3">
              <SearchIcon
                size={15}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cz-3"
              />
              <Input
                type="search"
                data-testid="watchlist-mobile-search"
                value={riderFilters.filters.q}
                onChange={e => riderFilters.onChange("q", e.target.value)}
                placeholder={t("searchPlaceholder")}
                aria-label={t("searchAria")}
                className="pl-8"
              />
            </div>
          )}
          {!standard && (
            <RiderFilters filters={riderFilters.filters} onChange={riderFilters.onChange} onReset={riderFilters.onReset} showTeamFilter={false} nationalities={riderFilters.nationalities} hideFields={isMobile ? ["q"] : []} />
          )}

          {filtered.length === 0 && !standard ? filteredEmpty : (
            <>
              <EngineDataTable
                engine={tableEngine}
                hiddenColumns={standard ? accountColumns.hidden : null}
                /* #9329 + #9447 Fælles 2 (ejer 17/12): på standarden står søg og
                   filtre i tabellens titellinje sammen med «Kolonner N/M», som
                   på rytterdatabasen. Slukket står filtrene over tabellen som før. */
                titleBar={standard ? () => (
                  <RiderFilters
                    layout="titleline"
                    titlePage="watchlist"
                    titleTour="watchlist-filters"
                    filters={riderFilters.filters}
                    onChange={riderFilters.onChange}
                    onReset={riderFilters.onReset}
                    showTeamFilter={false}
                    nationalities={riderFilters.nationalities}
                    activeChips
                    columnsControl={columnSheet}
                  />
                ) : null}
                dense={standard}
                label={t("title")}
                columns={columns}
                rows={visible}
                empty={standard && filtered.length === 0 ? filteredEmpty : undefined}
                rowKey={(entry) => entry.id}
                /* D-047 (#5102): oenskelistens POINT er handlingen — "Start
                   auktion" / "I auktion"-status. Den er derfor en af de tre
                   standardkolonner paa mobil (cellen er een lille knap eller ét
                   badge, saa bredden holder); loen er et chip-tryk vaek. */
                mobileDefaults={["rating", "value", "action"]}
                sort={sort}
                sortDir={sortDir}
                onSort={handleSort}
                count={t("pagination", {
                  from: total === 0 ? 0 : pageStart + 1,
                  to: Math.min(pageStart + PAGE_SIZE, total),
                  total: formatNumber(total),
                })}
              />

              {filtered.length > 0 && (
                <>
                  {/* Pagination */}
                  <div className="mt-3 flex justify-end gap-2">
                    <Button variant="secondary" size="sm" disabled={safePage <= 1}
                      iconLeft={<ChevronLeftIcon size={13} aria-hidden="true" />}
                      onClick={() => setPage(p => Math.max(1, p - 1))}>
                      {t("prev")}
                    </Button>
                    <Button variant="secondary" size="sm" disabled={safePage >= pageCount}
                      iconRight={<ChevronRightIcon size={13} aria-hidden="true" />}
                      onClick={() => setPage(p => Math.min(pageCount, p + 1))}>
                      {t("next")}
                    </Button>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}

      <CompareBar ids={compareIds} onClear={() => setCompareIds([])} />
      <ToastViewport toasts={toasts} onDismiss={dismissToast} duration={TOAST_DURATION_MS} />
    </div>
  );
}
