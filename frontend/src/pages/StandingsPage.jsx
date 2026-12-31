import { useState, useEffect, useRef, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import TeamLink from "../components/TeamLink";
import LeaderBadge from "../components/LeaderBadge";
import FounderMark from "../components/FounderMark";
import CompareDrawer from "../components/CompareDrawer";
import { formatNumber } from "../lib/intl";
import { formatCz, getRiderMarketValue } from "../lib/marketValues";
import { ABILITY_SELECT, ABILITY_SHORT, flattenAbilities } from "../lib/abilities";
import { mergeStandings } from "../lib/standingsMerge";
import { fetchAllRows } from "../lib/supabasePagination";
import { fetchTeamStandings, fetchTeamRacePoints } from "../lib/rankingsApi.ts";
import { useRealtimeRefetch } from "../hooks/useRealtimeRefetch";
import { useIsMobileViewport } from "../hooks/useMediaQuery.ts";
import useFlipRows from "../hooks/useFlipRows";
import {
  EmptyState, ErrorState, Input, Select, Button, ZonePill, SkeletonLines, PodiumIcon, BlockedNote,
  ArrowUpIcon, ArrowDownIcon, CheckIcon,
} from "../components/ui";
import { useBlockedAction } from "../lib/useBlockedAction.js";
import { WRAP } from "../components/ui/dataTableStyles.js";
import { EngineDataTable, useTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { RULES_NUMBERS } from "../lib/rulesNumbers";
import { divColor } from "../lib/divisionColors.js";
import { POOL_ALL, matchesPoolTab } from "../lib/standingsPoolFilter.js";
import { applySeniorSquadFilter, filterSeniorSquadRows, withActiveSeniorPools } from "../lib/seniorScope.ts";
import UpdatedAtLine from "../components/rankings/UpdatedAtLine.tsx"; // #7664
import { startFreshnessProbe } from "../lib/rankingFreshness.ts";
import { loadRankingFreshness } from "../lib/rankingFreshnessApi.ts";
import { divisionLabel } from "../lib/divisionLabel.ts"; // #9464: "Division 2 A", ingen lang tankestreg

// #1608/#1688 4-tier-pyramide: divisions-fanerne dækker tier 1..MAX_DIVISION (4).
// Tier-tallet hentes fra den delte konstant-mirror (rulesNumbers), så frontend ikke
// drifter fra backend-MAX_DIVISION. ALL_DIVISIONS = [1,2,3,4].
const ALL_DIVISIONS = Array.from(
  { length: RULES_NUMBERS.maxDivision - RULES_NUMBERS.minDivision + 1 },
  (_, i) => RULES_NUMBERS.minDivision + i,
);
// #5315 (CodeRabbit-fund) — et ?division=-deep-link skal kun forvælges når
// værdien rent faktisk er en kendt tier. Et ukendt tal (fx ?division=99, en
// forkert URL eller en fremtidig ejer/tier-oprydning) skal falde tilbage til
// almindeligt divTab=1 OG stadig lade "mine"-auto-select sætte holdets egen
// division — ikke stå fast på en tom, ikke-eksisterende fane.
function parseDivisionParam(raw) {
  const n = Number(raw);
  return ALL_DIVISIONS.includes(n) ? n : null;
}
// Division-markør holdt inden for guld+navy-systemet (ingen fremmede hues):
// div 1 = fuld guld (--accent), div 2 = dyb guld (--accent-t), div 3 = neutral
// (--div-3, tema-bevidst channel-token i index.css). Vi gemmer selve CSS-var-
// navnet og bygger rgb()-strenge med alpha via divColor() — så vi undgår hex-
// alpha-konkatenering (#rrggbbNN) og holder farverne token-drevne.
// (#671 anti-drift — erstatter chart-1/chart-2 blaa/violet division-kodning.)
// DIV_VARS + divColor flyttet til ../lib/divisionColors.js (delt med race-hub S6-browse).
// Realtime: opdatér ranglisten live når en resultat-import skriver nye rækker (#783).
// #3035: races er finaliserings-signalet (bumpes pr. etape/løb) i stedet for den
// masseskrevne race_results, som er taget ud af realtime-publikationen.
const REALTIME_TABLES = ["season_standings", "races"];
// Online-prik: bruger anses som online hvis last_seen < 30 min (#5385, samme
// tærskel som backend/lib/presenceWindow.js ONLINE_WINDOW_MS).
const ONLINE_WINDOW_MS = 30 * 60 * 1000;
// #1529: "strong"-fremhævning på squad-styrke-linsen. Evne-skalaen er lavere
// (gns. ~40) end den gamle PCM-skala (gns. ~62), så 55 er den kalibrerede tærskel
// (genbrugt fra SeasonPreviewPage.jsx:14).
const STRONG_THRESHOLD = 55;
const LENS_STANDINGS = "standings";
const LENS_STRENGTH = "strength";

// #9329: `compact` er tabelstandardens 33 px række: kurven er 18 px høj og står
// som blok, så den ikke løfter rækken.
function MiniSparkline({ points, color, compact = false }) {
  if (!points || points.length < 2) return <span className="text-cz-3 text-xs">—</span>;
  const max = Math.max(...points, 1);
  const w = 60, h = compact ? 18 : 24, p = 2;
  const pts = points.map((v, i) => {
    const x = p + (i / (points.length - 1)) * (w - p * 2);
    const y = h - p - (v / max) * (h - p * 2);
    return `${x},${y}`;
  }).join(" ");
  return (
    <svg width={w} height={h} className={compact ? "block" : undefined}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.8" />
    </svg>
  );
}

// #2849 bølge 1 — mini andels-bar i den sticky navnecelles subline (point- eller
// værdi-andel af tierens topscorer). ProgressMeter (ui) har kun faste tone-farver
// (accent/success/danger/warning); denne bar skal følge divisionens egen farve
// (divColor), så bespoke markup bevares — ingen rå skygge involveret.
function ShareBar({ pct, color }) {
  return (
    <span className="mt-1 block h-1 w-full max-w-[120px] overflow-hidden rounded-full bg-cz-subtle">
      <span className="block h-1 rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
    </span>
  );
}

// Navnecellens linje. Klasserne står ordret (ingen skabelon-streng), ellers
// finder Tailwinds scanner dem ikke.
const TEAM_CELL = "flex min-w-0 items-center gap-2 [@media(max-width:640px)]:flex-wrap [@media(max-width:640px)]:gap-y-1";

export default function StandingsPage() {
  const navigate = useNavigate();
  const { t } = useTranslation("standings");
  const isMobile = useIsMobileViewport();
  // #9329: med kontakten tændt tegner den fælles TanStack-tabel stillingen. På
  // computer følger rækkerne tabelstandarden (33 px, kontroller 26 px, én værdi
  // pr. celle). Telefonen er D-047 som i dag, og slukket kontakt er uændret.
  const tableEngine = useTableEngine("standings");
  const standardRows = tableEngine.standard && !isMobile;
  // Standardrækken er én linje: tal og enhed brydes ikke, tabellen ruller i stedet til siden.
  const oneLine = (node) => (standardRows ? <span className="whitespace-nowrap">{node}</span> : node);
  const [searchParams, setSearchParams] = useSearchParams();
  const [standings, setStandings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // #7664: "Opdateret kl." (null = ingen linje, fx kontakten slukket).
  const [updatedAt, setUpdatedAt] = useState(/** @type {string | null} */ (null));
  // #5315 — ?division=<tier>&pool=<id> (fra Dashboardets "Full standings"-link,
  // se lib/standingsLink.ts) forvælger division+pulje-fane ved deep-link, så
  // siden lander direkte på managerens egen pulje i stedet for hele tieren.
  // parseDivisionParam validerer mod ALL_DIVISIONS (CodeRabbit-fund): et
  // ukendt/ugyldigt tal (fx ?division=99) skal IKKE laase divTab fast på en
  // tom fane — divTab falder til 1 (samme fallback som foer #5315), og
  // "mine"-effekten nedenfor faar stadig lov at saette holdets egen division.
  const [divTab, setDivTab] = useState(() => parseDivisionParam(searchParams.get("division")) ?? 1);
  // #5315 — samme validerede ?division=-værdi, men bag en ref: loadAllInner
  // nedenfor er bevidst memoized med tomme deps (#4068, kun stabile setters),
  // og en ref læses sikkert derfra uden at ESLints exhaustive-deps skal have
  // searchParams (en reaktiv værdi) med i den deps-liste. Initialiseres én
  // gang ved mount, hvilket er præcis det et sideload-deep-link skal reagere
  // på. null (ugyldig/manglende værdi) betyder "lad 'mine'-auto-select om det".
  const initialDivisionParam = useRef(parseDivisionParam(searchParams.get("division")));
  // #1688 pulje-sub-faner: valgt pulje inden for tieren (league_division_id) eller
  // POOL_ALL = hele tieren samlet. league_divisions hentes ved load.
  const [pools, setPools] = useState([]);
  // matchesPoolTab (#2879) normaliserer selv string- vs. integer-id, så
  // poolTab kan forblive en rå streng fra query-parameteren uden konvertering.
  const [poolTab, setPoolTab] = useState(() => searchParams.get("pool") || POOL_ALL);
  const [myTeamId, setMyTeamId] = useState(null);
  const [season, setSeason] = useState(null);
  const [racePoints, setRacePoints] = useState({});
  const [teamComp, setTeamComp] = useState({});
  const [podiums, setPodiums] = useState({});
  const [prizeEarned, setPrizeEarned] = useState({});
  // Online-status pr. hold beregnes ved load (Date.now() er en uren funktion og
  // må ikke kaldes under render — purity-reglen, #1609). realtime-refetch +
  // 60s-heartbeat'en i Layout opdaterer last_seen, og loadAll re-kører på
  // season_standings/race_results-events, så prikken er fersk nok.
  const [onlineIds, setOnlineIds] = useState(() => new Set());
  const [races, setRaces] = useState([]);

  // Visnings-linse (?view=strength åbner Linse B). Squad-styrke-aggregater lever
  // i egen state og hentes lazy — Linse A betaler ikke for evne-fetch (#1609 §3.3).
  const [lens, setLens] = useState(searchParams.get("view") === LENS_STRENGTH ? LENS_STRENGTH : LENS_STANDINGS);
  const [strength, setStrength] = useState(null); // { [team_id]: aggregat } | null = ikke hentet
  const [strengthLoading, setStrengthLoading] = useState(false);
  // #6322 (Codex): en fejlet styrke-hentning vises som fejl med 'Proev igen', aldrig som nuller.
  const [strengthError, setStrengthError] = useState(false);

  // Fri tekst-søgning (foldet ind fra TeamsPage, #1609).
  const [search, setSearch] = useState("");

  // Compare-drawer (folder Head-to-Head ind). Multi-select 2 rækker → Compare.
  const [selected, setSelected] = useState([]); // op til 2 team_id'er
  const [compareTeams, setCompareTeams] = useState(null); // { a, b } når drawer åben

  // #4068: loadAllInner refererer ingen reaktive værdier (kun stabile setters)
  // — memoized med tomme deps så identiteten er stabil på tværs af renders.
  const loadAllInner = useCallback(async () => {
    // #7664: startes FOER tallene laeses; bruges kun hvis svaret er kommet,
    // naar tallene er hentet (se lib/rankingFreshness.ts). Blokerer intet.
    const freshness = startFreshnessProbe(loadRankingFreshness);
    // #2444 · teams- og pools-queryen afhænger hverken af user eller activeSeason
    // (statisk reference-/holddata) — de kørte tidligere sidst i en 4-forespørgsels-
    // Promise.all, EFTER to sekventielle awaits (user → mine → season). Startet
    // her, samtidig med user/mine/season, sparer de fulde round-trips for begge.
    const teamsPromise = supabase.from("teams")
      // last_seen joinet ind (#1609) til online-prik — samme som TeamsPage.jsx:41.
      // #1688: league_division_id med, så holdet kan placeres i sin pulje-sub-fane.
      // #1718: AI-hold MED — divisioner der (næsten) kun er AI fremstod tomme da
      // is_ai-filteret holdt dem ude. is_ai joines ind så de kan markeres diskret.
      // Test- og frosne konti holdes stadig ude (de er ikke ægte konkurrenter).
      // S4 (27/9): parkerede hold har ingen pulje men beholder `division`, så de
      // talte med i divisionens tabel (D1 27 i stedet for 24). Kun hold MED pulje vises.
      .select("id, name, division, league_division_id, is_ai, user:user_id(last_seen)").eq("is_test_account", false).eq("is_frozen", false).not("league_division_id", "is", null).order("division").order("name");
    // #1688: alle 15 puljer (reference-data) til pulje-sub-fanerne. Offentlig
    // læse-policy findes (league-divisions-pyramid-migrationen).
    // #5648 (Y2): kun senior + ikke-pensionerede puljer for den aktive sæson
    // (delt filter/dom med backend's withSeniorSquadScope, spec-s4-struktur
    // risiko 3). Defensiv: retired_at-migrationen (#5642) er ikke kørt endnu.
    const poolsPromise = withActiveSeniorPools((scope) =>
      scope(supabase.from("league_divisions").select("id, tier, pool_index, label")).order("tier").order("pool_index"));

    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
    if (!user) { return; }

    // #2444 · "mine" (mit hold) og activeSeason er uafhængige af hinanden — kørte
    // tidligere som to sekventielle awaits efter hinanden.
    const [{ data: mine }, { data: activeSeason }] = await Promise.all([
      supabase.from("teams").select("id, name, division").eq("user_id", user.id).maybeSingle(),
      supabase.from("seasons").select("*").eq("status", "active").single(),
    ]);
    setMyTeamId(mine?.id);
    // #5315 — et ?division=-deep-link (se initialDivisionParam-refen ovenfor)
    // vinder over "mine"-auto-select: uden vagten ville dette load-kald (kørt
    // igen ved hver realtime-refetch) nulstille divTab til holdets EGEN
    // division ved hvert kald — normalt identisk med query-parameteren (den
    // ER managerens egen division), men vagten holder deep-linket stabilt
    // hvis det nogensinde peger på en anden division end den indloggede ejer.
    if (mine?.division && !initialDivisionParam.current) setDivTab(mine.division);
    setSeason(activeSeason);

    // #2444 · begge matview-reads afhænger kun af activeSeason.id (kendt nu) —
    // ikke af teamsRes/standingsRes/racesRes nedenfor. Startet HER (i stedet for
    // efter hovedbolkens Promise.all resolver) sparer endnu en fuld round-trip;
    // await'es sammen med `merged` længere nede.
    const extDataPromise = activeSeason
      ? fetchTeamStandings(activeSeason.id)
      : Promise.resolve([]);
    const progDataPromise = activeSeason
      ? fetchTeamRacePoints(activeSeason.id)
      : Promise.resolve([]);

    const [teamsRes, standingsRes, racesRes, poolsRes] = await Promise.all([
      teamsPromise,
      activeSeason
        ? supabase.from("season_standings")
            // #1688: league_division_id med (GRANT på plads i league-divisions-pyramid-
            // migrationen) + join til league_divisions for puljens label.
            // #5648: squad med i puljeembeddet — season_standings har ingen egen
            // squad-kolonne, så senior-dommen fældes i JS på det indlejrede pool.squad.
            .select("*, team:team_id(id, name, division, is_ai, league_division_id), pool:league_division_id(id, tier, pool_index, label, squad)")
            .eq("season_id", activeSeason.id)
            .order("total_points", { ascending: false })
        : Promise.resolve({ data: [] }),
      // #5648 (Y2): races.squad findes (A2 #5525) — direkte or-filter, ingen
      // fallback nødvendig.
      applySeniorSquadFilter(supabase.from("races")
        .select("id, name, edition_year, pool_race:pool_race_id(date_text)"))
        .eq("season_id", activeSeason?.id || "")
        .order("name"),
      poolsPromise,
    ]);
    setPools(poolsRes.data || []);

    // Index actual standings by team_id. #1718: AI-rækker beholdes nu — de skal
    // vises (markeres diskret i tabellen), ikke filtreres væk.
    // #5648: senior-scope på det indlejrede pool.squad (JS-dom, se seniorScope.ts).
    const standingsMap = {};
    filterSeniorSquadRows(standingsRes.data, (row) => row?.pool?.squad).forEach(s => {
      standingsMap[s.team_id] = s;
    });

    // Online-prik (#1609, foldet ind fra TeamsPage): last_seen < 5 min. Beregnes
    // her ved load (uren Date.now() må ikke ramme render-path'en).
    const now = Date.now();
    const online = new Set();
    (teamsRes.data || []).forEach(team => {
      const seen = team.user?.last_seen;
      if (seen && (now - new Date(seen).getTime()) < ONLINE_WINDOW_MS) online.add(team.id);
    });
    setOnlineIds(online);

    // All teams (#1718: inkl. AI), merged with standings (0 points as fallback).
    const merged = mergeStandings(teamsRes.data || [], standingsMap);

    setStandings(merged);
    setRaces(racesRes.data || []);

    // #2175: afledte hold-metrics kommer nu fra matviews i stedet for en client-agg
    // over ~38k race_results (den gamle uendelig-spinner-flaskehals). season_standings
    // dækker fortsat points/stage_wins/gc_wins (uændret, backend-vedligeholdt).
    //   team_standings_ext_mv  = holdkonkurrence, podier, præmie (skalar-kolonner)
    //   team_race_points_mv    = pr-løb-points → kumuleres client-side til grafen
    if (activeSeason && merged.length) {
      // BEGGE matview-reads pagineres via fetchAllRows: team_race_points_mv har
      // >1000 rækker (hold × løb), og PostgREST capper stille ved db-max-rows
      // (1000) → progressions-grafen mistede punkter for de sidste hold (#2206,
      // samme rod-årsag som rytterranglisten). Stabil .order() kræves af helper'en.
      // Queries allerede startet ovenfor (parallelt med hovedbolkens Promise.all).
      const [extData, progData] = await Promise.all([extDataPromise, progDataPromise]);

      // Skalar-kolonner. comp/podier keyes frit (UI slår op pr. team_id); præmie
      // begrænses til merged-hold (matcher den gamle prize[team_id]!==undefined-guard).
      const comp = {};
      const podiums = {};
      const prize = {};
      merged.forEach(s => { prize[s.team_id] = 0; });
      (extData || []).forEach(row => {
        comp[row.team_id] = { wins: Number(row.comp_wins) || 0, podiums: Number(row.comp_podiums) || 0 };
        const p = Number(row.podiums) || 0;
        if (p > 0) podiums[row.team_id] = p; // matcher countTeamPodiums: kun hold med podier
        if (row.team_id in prize) prize[row.team_id] = Number(row.prize_earned) || 0;
      });
      setTeamComp(comp);
      setPodiums(podiums);
      setPrizeEarned(prize);

      // Progressions-graf: pr-løb-points → kumuleret pr. hold over racesRes-
      // rækkefølgen (samme orden som før). Attribution = rytterens nuværende hold
      // (matview'ets ri.team_id, præcis som den gamle `r.rider?.team_id`).
      const pointsByTeamRace = {};
      (progData || []).forEach(row => {
        (pointsByTeamRace[row.team_id] ||= {})[row.race_id] = Number(row.race_points) || 0;
      });
      const prog = {};
      merged.forEach(s => {
        let cumul = 0;
        prog[s.team_id] = (racesRes.data || []).map(race => {
          cumul += pointsByTeamRace[s.team_id]?.[race.id] || 0;
          return cumul;
        });
      });
      setRacePoints(prog);
    }
    // #7664: kun naar rangliste-tallene faktisk er hentet ovenfor.
    setUpdatedAt(activeSeason && merged.length ? freshness.settled() : null);
  }, []);

  // #2175/#4068: loadAll pakket i try/catch/finally → en fejlet query viser
  // fejl-UI, ikke en uendelig spinner. Både useEffect og realtime-refetch
  // kalder wrapperen. Memoized (stabil så snart loadAllInner er det).
  const loadAll = useCallback(async () => {
    setError(null);
    try {
      await loadAllInner();
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [loadAllInner]);

  useEffect(() => { loadAll(); }, [loadAll]);
  useRealtimeRefetch("standings-live", REALTIME_TABLES, loadAll);

  // Lazy squad-styrke-fetch — kun når Linse B er aktiv, og kun én gang (#1609 §3.3).
  // Henter riders med ABILITY_SELECT (evner) + aggregerer trup-værdi/avg-evner/U25/
  // top-stjerne som SeasonPreviewPage.jsx:46-55. Linse A betaler aldrig for dette.
  // #6322: guard via ref og IKKE via strengthLoading i deps — effekten satte selv
  // strengthLoading, så re-run'et kørte cleanup (annullerede) og kasserede
  // resultatet → linsen blev stående på "…". Cleanup kører nu kun ved unmount.
  const strengthFetchStarted = useRef(false);
  const strengthMounted = useRef(true);
  useEffect(() => { strengthMounted.current = true; return () => { strengthMounted.current = false; }; }, []);
  useEffect(() => {
    if (lens !== LENS_STRENGTH || strength !== null || strengthError || strengthFetchStarted.current) return;
    strengthFetchStarted.current = true;
    (async () => {
      setStrengthLoading(true);
      // Paginér: ~4.9k ryttere er på hold, men PostgREST capper ved 1000 → uden
      // dette manglede trup-styrke for de fleste hold i Linse B (#2206).
      let riders = null;
      try {
        riders = await fetchAllRows(() => supabase
          .from("riders")
          .select(`id, team_id, firstname, lastname, market_value, is_u25, ${ABILITY_SELECT}`)
          .not("team_id", "is", null)
          // #6935: pensionerede ryttere tæller ikke med i trupstyrken (som TeamPage).
          .eq("is_retired", false)
          .order("id", { ascending: true }));
      } catch (err) {
        console.error("[StandingsPage] squad-styrke-fetch fejlede:", err);
      }
      if (riders === null) {
        // Fejl: gem ikke tomme aggregater som succes — tillad nyt forsøg ved næste linse-skift.
        strengthFetchStarted.current = false;
        if (strengthMounted.current) { setStrengthLoading(false); setStrengthError(true); }
        return;
      }
      const ridersByTeam = {};
      (riders || []).forEach(raw => {
        const r = flattenAbilities(raw);
        (ridersByTeam[r.team_id] ||= []).push(r);
      });
      const agg = {};
      Object.entries(ridersByTeam).forEach(([teamId, list]) => {
        const totalValue = list.reduce((s, r) => s + getRiderMarketValue(r), 0);
        const avgBj = list.length ? Math.round(list.reduce((s, r) => s + (r.climbing || 0), 0) / list.length) : 0;
        const avgSp = list.length ? Math.round(list.reduce((s, r) => s + (r.sprint || 0), 0) / list.length) : 0;
        const avgTt = list.length ? Math.round(list.reduce((s, r) => s + (r.time_trial || 0), 0) / list.length) : 0;
        const u25Count = list.filter(r => r.is_u25).length;
        const topRider = [...list].sort((a, b) => getRiderMarketValue(b) - getRiderMarketValue(a))[0];
        agg[teamId] = { totalValue, avgBj, avgSp, avgTt, u25Count, topRider, riderCount: list.length };
      });
      if (strengthMounted.current) { setStrength(agg); setStrengthLoading(false); }
    })();
  }, [lens, strength, strengthError]);

  // ?compare=1 deep-link (fra /head-to-head redirect): åbn drawer med eget hold som
  // A. Hold B vælges først når brugeren markerer en række — drawer'en åbnes da.
  // Vi venter på at myTeam er hentet og standings er klar.
  useEffect(() => {
    if (searchParams.get("compare") !== "1") return;
    if (!myTeamId) return;
    // Seed eget hold som første selection, så et enkelt række-klik fuldender parret.
    setSelected(prev => (prev.length === 0 ? [myTeamId] : prev));
    // Fjern flaget igen så et reload ikke re-seeder.
    const next = new URLSearchParams(searchParams);
    next.delete("compare");
    setSearchParams(next, { replace: true });
  }, [searchParams, myTeamId, setSearchParams]);

  function selectLens(next) {
    setLens(next);
    const params = new URLSearchParams(searchParams);
    if (next === LENS_STRENGTH) params.set("view", LENS_STRENGTH);
    else params.delete("view");
    setSearchParams(params, { replace: true });
  }

  function toggleSelect(teamId, e) {
    e.stopPropagation();
    setSelected(prev => {
      if (prev.includes(teamId)) return prev.filter(id => id !== teamId);
      if (prev.length >= 2) return [prev[1], teamId]; // hold seneste to
      return [...prev, teamId];
    });
  }

  function openCompare() {
    if (selected.length !== 2) return;
    const lookup = (id) => {
      const row = standings.find(s => s.team_id === id);
      return { id, name: row?.team?.name, division: row?.team?.division };
    };
    setCompareTeams({ a: lookup(selected[0]), b: lookup(selected[1]) });
  }

  // #3012: "Sammenlign"-knappen krævede altid præcis 2 valgte hold uden at sige
  // det — en spiller der klikkede med 0 eller 1 valgt fik intet svar.
  const compareBlockedReason = selected.length === 2
    ? null
    : selected.length === 1
      ? t("compare.blockedOne")
      : t("compare.blockedNone");
  const compareBlock = useBlockedAction(compareBlockedReason);

  const effectivePts = (s) => ((s?.total_points || 0) - (s?.penalty_points || 0));

  const matchesSearch = (s) => !search || (s.team?.name || "").toLowerCase().includes(search.toLowerCase());

  // Pulje-id pr. række: foretræk holdets pulje (team.league_division_id), fald tilbage
  // til standings-rækkens egen pulje-akse. Et 0-point-hold (uden standings-række) bærer
  // pulje på sit team-objekt fra teams-queryen.
  const rowPoolId = (s) => s.team?.league_division_id ?? s.league_division_id ?? null;

  // Puljerne i den valgte tier (sorteret efter pool_index) → pulje-sub-faner.
  const tierPools = pools
    .filter(p => p.tier === divTab)
    .sort((a, b) => a.pool_index - b.pool_index);
  const hasPoolSubtabs = tierPools.length > 1;

  const divStandingsBase = standings
    .filter(s => s.team?.division === divTab)
    // #1688/#2879: når tieren har flere puljer og en specifik pulje er valgt,
    // filtrér til den (matchesPoolTab normaliserer string- vs. integer-id).
    .filter(s => matchesPoolTab(rowPoolId(s), poolTab, hasPoolSubtabs))
    .sort((a, b) => effectivePts(b) - effectivePts(a));
  // Linse B sorteres efter trup-værdi; Linse A efter point. Søgning filtrerer begge.
  // #4374: s kan være undefined (tom division/pulje giver divRanked[0] === undefined,
  // linje ~446) — samme forsvars-mønster som effectivePts (linje 355). Uden `s?.` her
  // crashede hele Linse B ("Squad strength virker ikke", knud_r_flink 28/8).
  const strengthVal = (s) => (strength?.[s?.team_id]?.totalValue || 0);
  const divRanked = lens === LENS_STRENGTH
    ? [...divStandingsBase].sort((a, b) => strengthVal(b) - strengthVal(a))
    : divStandingsBase;
  const divStandings = divRanked.filter(matchesSearch);
  // #9493: placeringen hører til hele listen, ikke til søgeresultatet. Ellers stod
  // et søgt hold som nr. 1 med Fører-mærke.
  const rankIndexByTeam = new Map(divRanked.map((s, index) => [s.team_id, index]));

  // #2577: FLIP-reorder — rækker glider til nye pladser når data opdateres
  // (realtime refetch / linse-/fane-skifte) i stedet for at hoppe. Ref'en wires
  // ind pr. række via DataTable's rowProps-hook (#2849 bølge 1).
  const rowRef = useFlipRows([standings, divTab, poolTab, lens, search, strength]);

  // #2577: jersey handoff — puls på LeaderBadge når føringen skifter hold inden
  // for samme fane-kontekst (fane-/puljeskifte er ikke et "handoff").
  const leaderId = lens === LENS_STANDINGS ? (divRanked[0]?.team_id ?? null) : null;
  const leaderCtx = `${divTab}:${poolTab}`;
  const prevLeader = useRef({ ctx: leaderCtx, id: leaderId });
  const [leaderPulse, setLeaderPulse] = useState(false);
  useEffect(() => {
    const prev = prevLeader.current;
    prevLeader.current = { ctx: leaderCtx, id: leaderId };
    if (leaderId == null || prev.ctx !== leaderCtx || prev.id == null || prev.id === leaderId) return;
    setLeaderPulse(true);
    const timer = setTimeout(() => setLeaderPulse(false), 500);
    return () => clearTimeout(timer);
  }, [leaderId, leaderCtx]);

  const canPromote = divTab > RULES_NUMBERS.minDivision;
  const canRelegate = divTab < RULES_NUMBERS.maxDivision;

  // #1152/#1760: op-/nedrykning afgøres PR. PULJE — top 2 op til forælder-puljen, bund 4
  // ned delt til de to børne-puljer (binær-træ-engine, economyEngine.js PROMOTION_SLOTS=2
  // / RELEGATION_SLOTS=4). Zone-id'erne beregnes én gang fra tierens samlede point-
  // sorterede liste pr. pulje, så markeringen er identisk uanset hvilken fane man står på
  // og tallene summer korrekt (N puljer × 2 op, N puljer × 4 ned). Kun puljer med flere
  // hold end op+ned-pladser tilsammen får en zone (ellers ville hele puljen være markeret).
  const PROMOTE_N = 2;
  const RELEGATE_N = 4;
  const tierPointSorted = standings
    .filter(s => s.team?.division === divTab)
    .sort((a, b) => effectivePts(b) - effectivePts(a));
  const promoteIds = new Set();
  const relegateIds = new Set();
  const standingsByPool = new Map();
  for (const s of tierPointSorted) {
    const key = rowPoolId(s) ?? "__none__";
    if (!standingsByPool.has(key)) standingsByPool.set(key, []);
    standingsByPool.get(key).push(s);
  }
  standingsByPool.forEach(poolRows => {
    if (poolRows.length <= PROMOTE_N + RELEGATE_N) return;
    if (canPromote) poolRows.slice(0, PROMOTE_N).forEach(s => promoteIds.add(s.team_id));
    if (canRelegate) poolRows.slice(-RELEGATE_N).forEach(s => relegateIds.add(s.team_id));
  });
  const showStandingsMarks = lens === LENS_STANDINGS;
  const isPromotionRow = (s) => showStandingsMarks && promoteIds.has(s.team_id) && canPromote;
  const isRelegationRow = (s) => showStandingsMarks && relegateIds.has(s.team_id) && canRelegate;

  // #1760: nedryknings-destinationen (tieren under) kan være dormant — Div4-puljer åbnes
  // per pulje når en Div3-pulje er all-real (#1152), så Div3 relegerer reelt ikke før
  // Div4 er åbnet. Zonen vises stadig, men summarie-linjen forklarer udskydelsen.
  const relegationTargetTier = divTab + 1;
  const relegationDormant = canRelegate &&
    standings.filter(s => s.team?.division === relegationTargetTier).length === 0;

  // #1745/#1760: op-/nedrykningens regel. #8279 (rettelse 11): én linje i
  // tabellens fod i stedet for et kort mellem filtrene og tabellen (P1).
  const movementRule = !canPromote && !canRelegate
    ? null
    : canPromote && canRelegate
      ? (hasPoolSubtabs && poolTab === POOL_ALL
          ? t("movement.ruleBothPerPool", { up: PROMOTE_N, down: RELEGATE_N, pools: tierPools.length })
          : t("movement.ruleBoth", { up: PROMOTE_N, down: RELEGATE_N }))
      : canRelegate
        ? t("movement.ruleDown", { down: RELEGATE_N })
        : t("movement.ruleUp", { up: PROMOTE_N });

  const maxPts = effectivePts(divStandingsBase[0]) || 1;
  const maxValue = lens === LENS_STRENGTH ? (strengthVal(divRanked[0]) || 1) : 1;
  const color = divColor(divTab);
  const colorSoft = divColor(divTab, 0.38); // svarer til den tidligere hex-alpha "60"
  // #1608/#1688: faner for alle 4 tiers. Tællingen er pr. TIER (på tværs af puljer),
  // så fanens badge viser holdtallet i hele tieren.
  const divCounts = ALL_DIVISIONS.map(d => ({
    div: d,
    count: standings.filter(s => s.team?.division === d).length,
  }));

  // #2849 bølge 1 — sticky navnecellens fælles indhold (begge linser): compare-
  // toggle/rang, online-prik, holdlink og mærker. Begge linser deler cellen.
  // Fører og op-/nedrykningsmærker hører til pointvisningen.
  // #4749: rang-badgen ER compare-checkboxen, men uden en synlig kant lignede den
  // bare et rangtal — ingen affordance for at den kunne klikkes. Fast hairline-
  // kant (også i hvile) + udfyldt accent-kant + CheckIcon ved valg gør den
  // genkendelig som en checkbox, ikke som statisk tekst.
  function renderRankButton(s) {
    const i = rankIndexByTeam.get(s.team_id) ?? -1;
    const isSelected = selected.includes(s.team_id);
    return (
      <button
        type="button"
        onClick={(e) => toggleSelect(s.team_id, e)}
        aria-pressed={isSelected}
        aria-label={t("compare.select", { team: s.team?.name })}
        title={t("compare.selectHint")}
        className={`inline-flex ${standardRows ? "h-[26px] w-[26px]" : "h-6 w-6"} shrink-0 items-center justify-center rounded-cz border font-data text-xs font-bold transition-colors
          ${isSelected
            ? "border-cz-accent/40 bg-cz-accent/10 text-cz-accent-t"
            : "border-cz-border hover:border-cz-accent/50 hover:bg-cz-subtle " + (standardRows ? (i <= 2 ? "text-cz-1" : "text-cz-3") : i === 0 ? "text-cz-accent-t" : i <= 2 ? "text-cz-2" : "text-cz-3")}`}
      >
        {isSelected ? <CheckIcon size={13} aria-hidden="true" /> : (i + 1)}
      </button>
    );
  }

  function renderTeamCell(s) {
    const i = rankIndexByTeam.get(s.team_id) ?? -1;
    const isLeader = showStandingsMarks && i === 0;
    // #5471 (ejer 21/9: "Dette maa aldrig kunne ske"): paa mobil var navne-
    // cellen EEN flex-linje i ca. 90px med rang, prik, navn og op til fire
    // badges. Badges er `shrink-0`, navnet `min-w-0`, saa et Founder-hold i
    // zonen fik 0px navn og en raekke paa 500px. Nu er hele cellen EET barn af
    // DataTable-linjen, og under 640px WRAPPER det (samme moenster som
    // RiderNameCell): rang + prik + navn er een gruppe der altid staar sammen
    // paa foerste linje (`max-w-full`: er navnet bredere end cellen, bryder det
    // ved ordgraenserne INDE i gruppen), og badges rykker ned paa naeste linje i
    // stedet for at tage navnets plads. Desktop er uaendret (ingen wrap).
    return (
      <span className={standardRows ? `${TEAM_CELL} h-[18px]` : TEAM_CELL}>
        <span className="inline-flex min-w-0 max-w-full items-center gap-2">
          <span className="relative inline-flex shrink-0 items-center gap-2">
            {/* Ejer 23/12: på computeren står pladsen (og valget til sammenligning) i sin egen kolonne. */}
            {!standardRows && renderRankButton(s)}
            {/* Online-prik (#1609, foldet ind fra TeamsPage): grøn = last_seen < 5 min.
                #5471: paa mobil (<=640px) sidder prikken i rang-knappens hjoerne i stedet
                for paa sin egen plads. Navnecellen er ca. 90px bred paa 390px, og
                de 14px (prik + mellemrum) var forskellen paa at et ord som
                "Continental" staar helt eller braekkes midt over. Desktop uaendret. */}
            <span aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full [@media(max-width:640px)]:absolute [@media(max-width:640px)]:-right-0.5 [@media(max-width:640px)]:-top-0.5 ${onlineIds.has(s.team_id) ? "bg-cz-success" : "bg-cz-subtle"}`}
              title={onlineIds.has(s.team_id) ? t("onlineNow") : t("offline")} />
          </span>
          {/* #824: fra ranglisten forventer man holdets RESULTATER, ikke truppen.
              stopPropagation: rækken selv har et onClick (navigate, via rowProps) —
              uden dette ville linket først navigere, og row-klikket bagefter forsøge igen. */}
          <TeamLink id={s.team_id} tab="results" stopPropagation className="min-w-0 truncate">{s.team?.name}</TeamLink>
        </span>
        {/* #4649: Founder-mærke — synligt for ALLE, ikke kun køberen selv. */}
        <FounderMark teamId={s.team_id} />
        {isLeader && <LeaderBadge className={leaderPulse ? "cz-chip-pulse" : ""} />}
        {s.team_id === myTeamId && (
          <span className="shrink-0 rounded-full px-1.5 py-0.5 text-3xs font-bold uppercase"
            style={{ backgroundColor: "rgb(var(--me-badge-bg))", color: "rgb(var(--me-badge-fg))" }}>
            {t("youBadge")}
          </span>
        )}
        {/* #1718: diskret AI-markør (uden eget hue/emoji, samme dæmpede stil som
            rytter-ranglistens AI-tag) — AI-hold vises nu, men skal kunne skelnes. */}
        {s.team?.is_ai && (
          <span className="shrink-0 rounded border border-cz-border px-1 py-0.5 text-3xs font-medium uppercase text-cz-3">
            {t("aiBadge")}
          </span>
        )}
        {isPromotionRow(s) && (
          <ZonePill tone="success">
            <ArrowUpIcon size={10} className="inline -mt-px me-0.5" aria-hidden="true" />
            {t("promotionBadge")}
          </ZonePill>
        )}
        {isRelegationRow(s) && (
          <ZonePill tone="danger">
            <ArrowDownIcon size={10} className="inline -mt-px me-0.5" aria-hidden="true" />
            {t("relegationBadge")}
          </ZonePill>
        )}
      </span>
    );
  }

  // #2849 bølge 1 — per-række <tr>-props via DataTable's rowProps-hook: FLIP-ref
  // (#2577), helrække-klik til holdsiden, samt "dig"/compare-valgt-ringene og
  // leder-guld-tinten. Zone-tint (success/danger) sidder på <td> og maler derfor
  // OVEN PÅ <tr>'ens baggrund — leder-guld vinder aldrig over en zone (uændret
  // fra før migreringen: "gold never overrides a zone bar").
  function rowProps(s) {
    const i = rankIndexByTeam.get(s.team_id) ?? -1;
    const isMe = s.team_id === myTeamId;
    const isSelected = selected.includes(s.team_id);
    const isLeader = lens === LENS_STANDINGS && i === 0;
    // #2795-opfoelgning: begge markeringer laa som box-shadow paa <tr> og blev
    // malet under cellernes egen baggrund. De sidder nu paa cellerne (index.css).
    // Er raekken ogsaa leder, bruges kun kanten - fladetoningen ville ellers
    // daekke leder-guldet.
    const marks = [];
    if (isMe) marks.push(isLeader ? "cz-me-bar" : "cz-me");
    if (isSelected) marks.push("cz-compare");
    return {
      ref: rowRef(s.team_id),
      onClick: () => navigate(`/teams/${s.team_id}?tab=results`),
      className: `cursor-pointer${isLeader ? " bg-cz-accent/8" : ""}${marks.length ? " " + marks.join(" ") : ""}`,
    };
  }

  // Kolonner pr. linse — sticky navnecelle delt, resten skifter mellem point- og
  // trup-styrke-visning (uændret data/beregning, kun kolonne-recept).
  const standingsColumns = [
    {
      key: "team", header: t("thTeam"), sticky: true, slot: "name",
      render: renderTeamCell,
      // #9329: én værdi pr. celle. Andelsbjælken gentager pointkolonnen og udgår i standardrækken.
      ...(standardRows ? {} : { subline: (s) => <ShareBar pct={Math.round((effectivePts(s) / maxPts) * 100)} color={colorSoft} /> }),
    },
    // D-047 (#5102): sejre/podier folder ikke laengere ind i underlinjen — de er
    // chip-kolonner, saa et umaerket tal aldrig staar alene under holdnavnet.
    // #5471: paa mobil er talkolonnernes HEADERE det der afgoer navnets plads —
    // "ETAPESEJRE" gjorde kolonnen ca. 90px bred for et tal paa et ciffer.
    { key: "stageWins", header: t("thStageWins"), mobileHeader: t("thStageWinsShort"), numeric: true, render: (s) => s.stage_wins || 0 },
    {
      key: "teamComp", header: t("thTeamComp"), numeric: true,
      // Der er plads til hele ordet på computer, også ud over standardens 16ch.
      renderHeader: standardRows ? () => <span className="whitespace-nowrap">{t("thTeamComp")}</span> : undefined,
      render: (s) => teamComp[s.team_id]?.wins || 0,
    },
    { key: "podiums", header: t("thPodiums"), numeric: true, render: (s) => podiums[s.team_id] || 0 },
    {
      // #5471: den korte label paa mobil (thPrizeShort fandtes allerede) — et
      // langt header-ord tog plads fra holdnavnet paa 390px.
      key: "prize", header: t("thPrize"), mobileHeader: t("thPrizeShort"), numeric: true,
      render: (s) => oneLine(<>{formatNumber(prizeEarned[s.team_id] || 0)} <span className="text-3xs text-cz-3">CZ$</span></>),
    },
    {
      key: "points", header: t("thPoints"), numeric: true,
      render: (s) => {
        const eff = effectivePts(s);
        const penalty = s.penalty_points || 0;
        return oneLine(
          <>
            {/* #9329 (#9447): ingen guldtal i standardtabellen; tallet står i tekstfarven. */}
            <span className="font-bold" style={standardRows ? undefined : { color }}>{formatNumber(eff)}</span>
            {penalty > 0 && (
              <span className="ms-1.5 text-3xs text-cz-danger"
                title={t("penaltyTooltip", { penalty, earned: formatNumber(s.total_points || 0) })}>
                (−{penalty})
              </span>
            )}
          </>,
        );
      },
    },
    {
      key: "progress", header: t("thProgress"), fold: true, foldValue: () => "",
      render: (s) => <MiniSparkline points={racePoints[s.team_id] || []} color={color} compact={standardRows} />,
    },
  ];

  // #9329 (#9447): stærke evner (55 og derover) står med fed tekst, ikke i guld, i standardtabellen.
  const strongClass = standardRows ? "font-bold text-cz-1" : "font-bold text-cz-accent-t";
  const strengthColumns = [
    {
      key: "team", header: t("thTeam"), sticky: true, slot: "name",
      render: renderTeamCell,
      ...(standardRows ? {} : { subline: (s) => <ShareBar pct={Math.round((strengthVal(s) / maxValue) * 100)} color={colorSoft} /> }),
    },
    {
      key: "squadValue", header: t("thSquadValue"), mobileHeader: t("thSquadValueShort"), numeric: true,
      render: (s) => (strengthLoading && !strength?.[s.team_id]
        ? <span className="text-cz-3">…</span>
        : oneLine(<>{formatNumber(strength?.[s.team_id]?.totalValue || 0)} <span className="text-3xs text-cz-3">CZ$</span></>)),
    },
    { key: "riders", header: t("thRiders"), numeric: true, render: (s) => strength?.[s.team_id]?.riderCount || 0 },
    { key: "u25", header: t("thU25"), numeric: true, render: (s) => strength?.[s.team_id]?.u25Count || 0 },
    {
      key: "climb", header: ABILITY_SHORT.climbing, numeric: true,
      render: (s) => {
        const v = strength?.[s.team_id]?.avgBj || 0;
        return <span className={v >= STRONG_THRESHOLD ? strongClass : ""}>{v}</span>;
      },
    },
    {
      key: "sprint", header: ABILITY_SHORT.sprint, numeric: true,
      render: (s) => {
        const v = strength?.[s.team_id]?.avgSp || 0;
        return <span className={v >= STRONG_THRESHOLD ? strongClass : ""}>{v}</span>;
      },
    },
    {
      key: "tt", header: ABILITY_SHORT.time_trial, numeric: true,
      render: (s) => {
        const v = strength?.[s.team_id]?.avgTt || 0;
        return <span className={v >= STRONG_THRESHOLD ? strongClass : ""}>{v}</span>;
      },
    },
    {
      key: "topStar", header: t("thTopStar"), fold: true, foldValue: (s) => strength?.[s.team_id]?.topRider ? `${strength[s.team_id].topRider.firstname} ${strength[s.team_id].topRider.lastname}` : "",
      render: (s) => {
        const agg = strength?.[s.team_id];
        return agg?.topRider
          ? <span className={standardRows ? "whitespace-nowrap" : undefined} title={formatCz(getRiderMarketValue(agg.topRider))}>{agg.topRider.firstname} {agg.topRider.lastname}</span>
          : <span className="text-cz-3">—</span>;
      },
    },
  ];

  // #3104 etape C: siden er fane-indhold i Ranglister-hubben nu (RankingsHubPage
  // ejer PageHeader + faner), så egen PageHeader og yder-container udgik — samme
  // regel som RacePointsPage under #3102 etape 2. States renderer kun kropszonen.
  // #9329: rækkerne tegnes først, når motoren er valgt (et husket svar vælger
  // straks, ellers højst FLAG_WAIT_CAP_MS). Motoren skifter aldrig bagefter.
  if (loading || !tableEngine.ready) return (
    <div translate="no">
      <div className={`${WRAP} p-5`}>
        <SkeletonLines lines={6} />
      </div>
    </div>
  );

  // #2175: eksplicit fejl-tilstand med retry frem for uendelig spinner ved fejl.
  if (error) return (
    <div translate="no">
      <ErrorState
        title={t("loadError")}
        action={<Button size="sm" variant="secondary" onClick={() => { setLoading(true); loadAll(); }}>{t("retry")}</Button>}
      />
    </div>
  );

  const columns = lens === LENS_STANDINGS ? standingsColumns : strengthColumns;
  // #9329 (ejer 23/12): Plads er sin egen smalle kolonne allerførst, i begge visninger. Kun den
  // færdige tabel på computeren får den; telefonen og en slukket kontakt bruger `columns` som før.
  // Tallet er stadig knappen til Sammenlign, så kolonnen kan ikke skjules.
  const rankColumn = {
    key: "rank", slot: "rank", header: t("thRank"), numeric: true, locked: true,
    render: (s) => <span className="flex justify-end">{renderRankButton(s)}</span>,
  };
  // D-047 (#5102): stillingen handler om point, etapesejre og praemier; trup-
  // linsen om trupvaerdi, antal ryttere og U25-andel. Resten (podier, holdkonkurrence,
  // bjerg/sprint/enkeltstart) er et chip-tryk vaek.
  const mobileDefaults = lens === LENS_STANDINGS
    ? ["points", "stageWins", "prize"]
    : ["squadValue", "riders", "u25"];

  const choices = [
    {
      key: "division",
      ariaLabel: t("divisionSelectLabel"),
      value: divTab,
      onChange: (e) => { setDivTab(Number(e.target.value)); setPoolTab(POOL_ALL); },
      options: divCounts.map(({ div, count }) => ({
        value: div,
        label: `${t("division", { n: div })} (${count})`,
      })),
    },
    ...(hasPoolSubtabs ? [{
      key: "pool",
      ariaLabel: t("poolSelectLabel"),
      value: poolTab,
      onChange: (e) => setPoolTab(e.target.value),
      options: [
        { value: POOL_ALL, label: t("poolAll") },
        ...tierPools.map((pool) => {
          const count = standings.filter((row) => row.team?.division === divTab && rowPoolId(row) === pool.id).length;
          return { value: pool.id, label: `${divisionLabel(pool.label)} (${count})` };
        }),
      ],
    }] : []),
    {
      key: "lens",
      ariaLabel: t("lensSelectLabel"),
      value: lens,
      onChange: (e) => selectLens(e.target.value),
      options: [
        { value: LENS_STANDINGS, label: t("lens.standings") },
        { value: LENS_STRENGTH, label: t("lens.strength") },
      ],
    },
  ];
  const seasonContext = (
    <>
      {season ? t("season", { n: season.number }) : t("noActiveSeason")}
      {season && <UpdatedAtLine at={updatedAt} ns="standings" />}
    </>
  );
  // #8279: compare appears after selection and keeps its blocked-state explanation.
  const compareControls = selected.length > 0 ? (
    <div className="ms-auto flex flex-col items-end gap-1">
      {/* #4749: fast tæller ("1 af 2 valgt") uafhængigt af blokeret-tilstanden
          nedenfor — den skal vise fremdrift ved 0/1/2 valgte, ikke kun forklare
          hvorfor knappen er låst. */}
      <p className="text-cz-3 text-3xs tabular-nums">
        {t("compare.counter", { count: selected.length, max: 2 })}
      </p>
      <Button
        variant="secondary" size="sm"
        onClick={compareBlock.guard(openCompare)}
        {...compareBlock.blockedProps}
      >
        {t("compare.action", { count: selected.length })}
      </Button>
      {compareBlock.blocked && compareBlock.pulseKey > 0 && (
        <BlockedNote id={compareBlock.reasonId} pulseKey={compareBlock.pulseKey} className="text-3xs">
          {compareBlock.reason}
        </BlockedNote>
      )}
    </div>
  ) : null;
  const strengthUnavailable = lens === LENS_STRENGTH && strengthError;
  const emptyState = strengthUnavailable ? (
    <ErrorState
      title={t("strengthLoadError")}
      action={<Button size="sm" variant="secondary" onClick={() => setStrengthError(false)}>{t("retry")}</Button>}
    />
  ) : (
    <EmptyState
      icon={<PodiumIcon size={26} aria-hidden="true" />}
      title={search ? t("noMatch") : t("noData", { n: divTab })}
    />
  );
  const hasRows = divStandings.length > 0 && !strengthUnavailable;
  // #9329 (#9447 Fælles 2): med tændt kontakt ligger vælgere, søgning og Sammenlign
  // inde i tabellens ramme på computeren. Slukket kontakt er uændret.
  const desktopTitleBar = standardRows ? {
    page: "standings",
    choices,
    search: {
      value: search,
      onChange: (e) => setSearch(e.target.value),
      placeholder: t("searchPlaceholder"),
      testId: "standings-search",
      wide: true,
    },
    trailing: compareControls,
  } : null;
  const titleBar = !isMobile ? desktopTitleBar : {
    page: "standings",
    choices,
    className: "px-1! [&_label]:h-11! [&_label]:min-w-11 [&_label]:gap-0.5! [&_label]:px-0.5! [&_label]:text-xs! [&_button]:h-11! [&_button]:min-w-11! [&_input]:min-h-11",
    search: {
      value: search,
      onChange: (e) => setSearch(e.target.value),
      placeholder: t("searchPlaceholder"),
      testId: "standings-search",
    },
  };

  return (
    // #2253: translate="no" — standings-tabellerne re-renderer hyppigt;
    // browser-oversættere muterede tekst-noderne og udløste NotFoundError-crashes
    // (Sentry-events med url=/standings). Se PR #2272.
    <div translate="no">
      {!isMobile && (
        <>
          <p className="mb-3 text-[13px] text-cz-2">{seasonContext}</p>
          {!standardRows && <div className="mb-4 flex flex-wrap items-center gap-3">
            {choices.map(({ key, ariaLabel, value, onChange, options }) => (
              <Select key={key} size="sm" aria-label={ariaLabel} value={value} onChange={onChange}>
                {options.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </Select>
            ))}
            <div className="w-60">
              <Input type="text" size="sm" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("searchPlaceholder")} />
            </div>
            {compareControls}
          </div>}
        </>
      )}

      {/* Med tændt kontakt står tom-tilstanden inde i tabellen, så vælgerne i rammen bliver. */}
      {!isMobile && !hasRows && !standardRows ? emptyState : (
        <EngineDataTable data-sort-exempt="stilling: placeringen er selve indholdet"
          // Bevar D-047 og de gemte valg pr. visning på telefonen, også efter skift af bredde.
          engine={isMobile ? { ...tableEngine, standard: false, on: false } : tableEngine}
          standardProps={{
            tableId: "standings",
            fill: true,
            phoneDefaults: mobileDefaults,
            columns: [rankColumn, ...columns].map((column) => ({ ...column, sheetLabel: column.header })),
          }}
          virtualize={false}
          label={t("title")}
          columns={columns}
          rows={hasRows ? divStandings : []}
          rowKey={(s) => s.id}
          mobileDefaults={mobileDefaults}
          rowZone={(s) => (isPromotionRow(s) ? "success" : isRelegationRow(s) ? "danger" : null)}
          rowProps={rowProps}
          titleBar={titleBar}
          toolbar={/** @type {any} */ (isMobile ? compareControls : null)}
          empty={/** @type {any} */ (emptyState)}
          count={
            !hasRows ? null : lens === LENS_STANDINGS ? (
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-1.5 text-cz-accent-t">
                  <span className="h-2 w-2 rounded-sm bg-cz-accent" /> {t("legendLeader")}
                </span>
                {canPromote && (
                  <span className="inline-flex items-center gap-1.5 text-cz-success/70">
                    <span className="h-2 w-2 rounded-sm border border-cz-success/30 bg-cz-success-bg" /> {t("legendPromotion")}
                  </span>
                )}
                {canRelegate && (
                  <span className="inline-flex items-center gap-1.5 text-cz-danger/70">
                    <span className="h-2 w-2 rounded-sm border border-cz-danger/30 bg-cz-danger-bg" /> {t("legendRelegation")}
                  </span>
                )}
                <span className="ms-auto">{t("racesPlayed", { count: races.length })}</span>
                {!search && movementRule && (
                  <p className="basis-full text-cz-3">
                    {movementRule}
                    {relegationDormant && <> · {t("movement.dormant", { n: relegationTargetTier })}</>}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-4">
                {/* #9329: forklaringen viser tallet, som det står i tabellen: fed tekst, ikke guld. */}
                <span className={`inline-flex items-center gap-1.5 ${standardRows ? "" : "text-cz-accent-t"}`}>
                  {standardRows
                    ? <span className={`font-data ${strongClass}`} aria-hidden="true">{STRONG_THRESHOLD}</span>
                    : <span className="h-2 w-2 rounded-sm bg-cz-accent" />} {t("legendStrong", { n: STRONG_THRESHOLD })}
                </span>
                <span className="ms-auto">{t("strengthHint")}</span>
              </div>
            )
          }
        />
      )}

      {isMobile && <p className="mt-2 text-[13px] text-cz-2">{seasonContext}</p>}

      {compareTeams && (
        <CompareDrawer
          teamA={compareTeams.a}
          teamB={compareTeams.b}
          onClose={() => setCompareTeams(null)}
        />
      )}
    </div>
  );
}
