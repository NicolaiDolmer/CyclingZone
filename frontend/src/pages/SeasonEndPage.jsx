import { useState, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { financeLinkState } from "../lib/financeTelemetry.ts";
import { getSeasonHonours } from "../lib/rankingsApi.ts";
import { supabase, authHeaders } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts";
import { Link, useNavigate, useParams } from "react-router";
import { computeExpectedRacePrize } from "../lib/expectedPrizeCalculator";
import { formatCz } from "../lib/marketValues";
import { isSeniorSquad } from "../lib/seniorScope.ts";
import { aggregateJerseyWins, fetchJerseyWinnerRows } from "../lib/seasonJerseyWins.ts";
import { formatNumber, formatDate } from "../lib/intl";
import { dateTextToDayOfYear } from "../lib/raceCalendar";
import { latestScheduledMsByRace } from "../lib/raceCompletionDate.js";
import LeaderBadge from "../components/LeaderBadge";
import SeasonHonours from "../components/SeasonHonours";
import { RULES_NUMBERS } from "../lib/rulesNumbers";
import { fetchAllRows } from "../lib/supabasePagination";
import { readAll } from "../lib/readAll.ts";
import { useNextSeasonDivisions } from "../data/useNextSeasonDivisions.ts";
import { divColor } from "../lib/divisionColors.js";
import { normalizeHonours, isMissingFunctionError } from "../lib/seasonHonours";
import { pickDefaultSeason } from "../lib/seasonEndDefault.js";
import { buildTeamPointSeries, computeSeasonMovement, resolveSeasonMovement, pickRecapHighlights, pickMyClassicKing, finishedGroupKey, finishedGroupName, finishedGroupSize } from "../lib/seasonRecapData.js";
import { isMissingTableError, buildDocumentaryCardStats } from "../lib/seasonDocumentaryData.js";
import { exportSeasonDocumentaryPng, downloadBlob } from "../lib/seasonDocumentaryExport.js";
import SeasonRecapHero from "../components/SeasonRecapHero.jsx";
import BoardVerdictCard from "../components/BoardVerdictCard.tsx";
import SeasonDocumentary from "../components/SeasonDocumentary.jsx";
import {
  CoinIcon, ExchangeIcon, BikeIcon, FlagIcon, TrophyIcon, CrownIcon, PageLoader,
  PageHeader, Section, SectionHeader, Card, Table, Th, Td, EmptyState, ErrorState,
  Button, Select, ZonePill, FlameIcon, PodiumIcon, LightningIcon,
  ArrowUpIcon, ArrowDownIcon,
} from "../components/ui";
import { buttonClass } from "../components/ui/buttonStyles.js";
import Badge from "../components/ui/Badge.tsx";
import { SENTENCE_CASE, STAT_LABEL_SENTENCE_SIZE } from "../components/ui/sentenceCase.ts";
import { GROUP_CLOSED_EMBED, isClosedGroupRace } from "../lib/closedGroupRaces.ts";

/** @import { Tables } from "../types/database.types.ts" */
/** @typedef {Tables<"seasons">} Season */
/** @typedef {Pick<Tables<"teams">, "id" | "name" | "is_ai">} StandingsTeam */
/** @typedef {Pick<Tables<"league_divisions">, "label" | "pool_index">} StandingsPool */
/** @typedef {Tables<"season_standings"> & { team: StandingsTeam | null, pool: StandingsPool | null }} StandingRow */
/** @typedef {{ status: "loading" | "ready" | "failed", rows: StandingRow[] }} Standings */
/** @typedef {{ key: string, div: number, pool: StandingsPool | null, rows: StandingRow[], hasStoredRanks: boolean }} StandingsGroup */
/** @typedef {Pick<Tables<"races">, "id" | "name" | "race_type" | "race_class" | "stages" | "status" | "squad">} CalendarRace */
/** @typedef {{ rider: Pick<Tables<"riders">, "id" | "firstname" | "lastname">, count: number }} RaceWinner */
/** @typedef {{
 *   prize: { team: StandingsTeam | null | undefined, amount: number } | null,
 *   stageKing: RaceWinner | null,
 *   classicKing: RaceWinner | null
 * }} SeasonWinners */
/** @typedef {{
 *   standingsRow: StandingRow,
 *   divisionSize: number | null,
 *   groupName: string,
 *   movement: ReturnType<typeof resolveSeasonMovement>,
 *   nextSeasonStandingDivision: number | null,
 *   prizeWon: number,
 *   classicWins: number,
 *   highlightInputs: Parameters<typeof pickRecapHighlights>[0]
 * }} TeamRecap */

// Label resolves via t("status.<key>") ved render — se seasonEnd-namespacet.
// #9447: løbets status er kittets ene `Badge` i neutral tone (TASTE P8, P12).
// Ordet bærer betydningen; ingen egne farver pr. status.
const RACE_STATUS_KEYS = new Set(["completed", "active", "scheduled"]);

// #2752/#2361 — oversætter ÉN teamRecap.highlights-post (ren data fra
// pickRecapHighlights, lib/seasonRecapData.js) til SeasonRecapHero's
// {id, icon, label, value}-kontrakt. i18n/format-lag hører hjemme HER (siden),
// ikke i det rene lib — samme adskillelse som resten af filen (movement-tone/
// -nøgle bor i seasonRecapCopy.js, teksten hentes her via t()).
//
// #season-recap-polish (18/8) — tre NYE kinds ("turningPoint"/"biggestResult"/
// "rival") er pickRecapHighlights' garanti-fallback, bygget af #3402's
// dokumentar-facts i stedet for division-/sæson-brede tal. Ikonerne er bevidst
// FORSKELLIGE fra de tre oprindelige (CoinIcon/ExchangeIcon/TrophyIcon), så et
// hold der ser en blanding af "rigtige" og fallback-highlights ikke tror det
// samme bedrift er nævnt to gange.
function mapRecapHighlight(h, t, myDivision) {
  // #5753 · bestyrelsens dom er en rigere række (citat + knap) end de andre, så
  // den sendes som færdig node; heroen renderer den i samme liste.
  if (h.kind === "boardVerdict") {
    return {
      id: "boardVerdict",
      node: (
        <BoardVerdictCard
          goalsMet={h.goalsMet}
          goalsTotal={h.goalsTotal}
          confidenceBefore={h.confidenceBefore}
          confidenceAfter={h.confidenceAfter}
          chairman={h.chairman}
          meetingAvailable={h.meetingAvailable}
        />
      ),
    };
  }
  if (h.kind === "prizeLeader") {
    return { id: "prizeLeader", icon: CoinIcon, label: t("recap.highlight.prizeLeader", { division: myDivision }), value: formatCz(h.amount ?? 0) };
  }
  if (h.kind === "biggestSale") {
    return { id: "biggestSale", icon: ExchangeIcon, label: t("recap.highlight.biggestSale"), value: formatCz(h.amount ?? 0) };
  }
  if (h.kind === "stageKing") {
    return {
      id: "stageKing", icon: TrophyIcon,
      label: t("recap.highlight.stageKing", { name: h.name }),
      value: t("recap.highlight.stageKingValue", { count: h.wins }),
    };
  }
  // #5390 · samme rytter-highlight-mønster som stageKing lige ovenfor, bare for
  // klassikersejre (endagsløb) — "rytter-highlights hvor etapesejre allerede vises".
  if (h.kind === "classicKing") {
    return {
      id: "classicKing", icon: CrownIcon,
      label: t("recap.highlight.classicKing", { name: h.name }),
      value: t("recap.highlight.classicKingValue", { count: h.wins }),
    };
  }
  if (h.kind === "turningPoint") {
    return {
      id: "turningPoint", icon: FlameIcon,
      label: t("recap.highlight.turningPoint"),
      value: t("recap.highlight.turningPointValue", { race: h.race, points: formatNumber(h.points) }),
    };
  }
  if (h.kind === "biggestResult") {
    return {
      id: "biggestResult", icon: PodiumIcon,
      label: t("recap.highlight.biggestResult"),
      value: t("recap.highlight.biggestResultValue", { rider: h.rider, race: h.race }),
    };
  }
  // rival
  return {
    id: "rival", icon: LightningIcon,
    label: t("recap.highlight.rival", { team: h.team }),
    value: t(h.ahead ? "recap.highlight.rivalBeatenBy" : "recap.highlight.rivalBehindBy", { n: formatNumber(h.gap) }),
  };
}

// #9447 (TASTE P13): uden mindst to løb er der ingen kurve at tegne. Cellen
// siger hvorfor (`emptyLabel`) i stedet for at vise en tankestreg.
function MiniLineChart({ data, color, emptyLabel }) {
  if (!data || data.length < 2) return <span className="whitespace-nowrap text-cz-3 text-xs">{emptyLabel}</span>;
  const max = Math.max(...data, 1);
  const min = Math.min(...data);
  const range = max - min || 1;
  const w = 80, h = 30, pad = 3;
  const pts = data.map((v, i) => {
    const x = pad + (i / (data.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x},${y}`;
  }).join(" ");
  return (
    <svg width={w} height={h} className="overflow-visible">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={pts.split(" ").pop().split(",")[0]} cy={pts.split(" ").pop().split(",")[1]}
        r="2.5" fill={color} />
    </svg>
  );
}

export default function SeasonEndPage() {
  const { t } = useTranslation(["seasonEnd", "standings"]);
  const navigate = useNavigate();
  const { seasonId: urlSeasonId } = useParams();
  const [seasons, setSeasons] = useState(/** @type {Season[]} */ ([]));
  const [selectedSeason, setSelectedSeason] = useState(/** @type {Season | null} */ (null));
  const [standings, setStandings] = useState(/** @type {Standings} */ ({ status: "loading", rows: [] }));
  const nextSeasonDivisions = useNextSeasonDivisions(selectedSeason, seasons);
  const [races, setRaces] = useState(/** @type {CalendarRace[]} */ ([]));
  // #9447: "Kræver 2 løb" må kun stå, når kalenderen faktisk er hentet.
  const [racesLoaded, setRacesLoaded] = useState(false);
  const [racePoints, setRacePoints] = useState([]);
  // #9461 · {team_id: [{ name, total }]}, ét punkt pr. løb holdet har resultater i.
  // null = ikke hentet, så hverken en kurve eller "Kræver 2 løb" vises på et gæt.
  const [pointsByTeam, setPointsByTeam] = useState(/** @type {Record<string, Array<{name: string, total: number}>> | null} */ (null));
  // #6961 · trøjevindere pr. hold. null = ikke hentet / fejlet → kolonnen skjules
  // i stedet for at vise et forkert 0 (best-effort, vælter aldrig resten af siden).
  const [jerseyByTeam, setJerseyByTeam] = useState(/** @type {Record<string, any> | null} */ (null));
  const jerseySeasonRef = useRef(/** @type {Season["id"] | null} */ (null));
  const [winners, setWinners] = useState(/** @type {SeasonWinners | null} */ (null));
  const seasonLoadRef = useRef(0);
  // #2863 Blokken har sin EGEN state, adskilt fra `error` ovenfor. Blokken er
  // additiv: get_season_honours() applies efter merge, og ~150 managere lander
  // på denne side samtidig ved cutover. En manglende eller fejlende RPC må
  // derfor aldrig kunne tage slutstilling og kalender med sig ned.
  //   status: "loading" | "ready" | "failed" | "unavailable"
  //   "unavailable" = funktionen findes ikke endnu → blokken rendres slet ikke.
  const [honours, setHonours] = useState({ status: "loading", data: null });
  // #3402 — sæsondokumentaren: samme uafhængige status-state som honours
  // ovenfor, af PRÆCIS samme grund (season_documentaries er additiv, en
  // manglende/fejlende dokumentar må aldrig kunne tage resten af siden med
  // sig ned ved cutover). "unavailable" dækker BÅDE "migrationen mangler
  // endnu" og "sweepen har ikke nået dette hold endnu" — begge er "intet at
  // vise", ikke en fejl.
  const [documentary, setDocumentary] = useState({ status: "loading", data: null });
  // #season-recap-polish (18/8) — "Turning point"-rækken på delekortet vil vise
  // en RIGTIG kalenderdato (ikke facts.bestRaceDay's rå race_id), afledt af
  // race_stage_schedule.scheduled_at — SAMME kilde/mønster som "Seneste"-
  // kortenes dato (raceCompletionDate.js #3197: rå pool_race.date_text har
  // intet årstal og blev eksplicit flagget forvirrende af ejeren). Egen,
  // isoleret, best-effort fetch: en fejl her degraderer bare kortets
  // turning-point-værdi til løbsnavnet i stedet for datoen (buildDocumentaryCardStats),
  // den må ALDRIG kunne vælte resten af siden.
  const [turningPointDate, setTurningPointDate] = useState(null);
  // #5753 · bestyrelsens dom (GET /api/board/verdict/:seasonId). Ren visnings-
  // bonus: null = ingen highlight. Ingen fejl-tilstand, for en manglende dom må
  // aldrig kunne vælte recappen (samme isolation som loadDocumentary).
  const [boardVerdict, setBoardVerdict] = useState(null);
  const boardVerdictSeasonRef = useRef(null);
  const [myTeamId, setMyTeamId] = useState(/** @type {StandingsTeam["id"] | null | undefined} */ (null));
  // #2752/#2361 — nutids-division + navn på MIT hold. division bruges KUN som
  // fallback-kilde til "hvilken division fik jeg næste sæson" (resolveNextDivision),
  // navnet til recap-heroens overskrift (samme felt som teams.name andre steder).
  const [myTeamDivision, setMyTeamDivision] = useState(null);
  const [myTeamName, setMyTeamName] = useState(null);
  // #2752/#2361 — den valgte sæsons per-hold "årbog": min slutstilling, faktisk
  // op-/nedrykning og op til 3 highlights. null = intet at vise (ingen egen
  // række i denne sæsons standings, eller sæsonen er ikke completed endnu).
  const [teamRecap, setTeamRecap] = useState(/** @type {TeamRecap | null} */ (null));
  const [loading, setLoading] = useState(true);
  // #2849 bølge 3 — canonisk ErrorState i stedet for stille fejl-degradering.
  // { type: "init" } = sæson-listen kunne ikke hentes; { type: "season", season } =
  // den valgte sæsons data fejlede (headeren/sæson-vælgeren forbliver synlig).
  const [error, setError] = useState(null);

  const loadInit = async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
      if (!user) { setLoading(false); return; }
      const { data: myTeam } = await supabase.from("teams").select("id, division, name").eq("user_id", user.id).maybeSingle();
      setMyTeamId(myTeam?.id);
      setMyTeamDivision(myTeam?.division ?? null);
      setMyTeamName(myTeam?.name ?? null);

      // #2763: sæson 0 (åbne-beta-fasens bogførings-sæson, 0 løb) er ikke en rigtig
      // spillesæson og må aldrig tilbydes i spillerens sæson-vælger (samme
      // diskriminator som #2600's .gt("number", 0) i backend/routes/api.js).
      const { data: seasonsData } = await supabase.from("seasons")
        .select("*").gt("number", 0).order("number", { ascending: false });
      setSeasons(seasonsData || []);
      setLoading(false);
    } catch (e) {
      console.error("SeasonEndPage: failed to load seasons", e);
      setError({ type: "init" });
      setLoading(false);
    }
  };

  const changeSeason = (season) => {
    if (!season) return;
    navigate(`/seasons/${season.id}`);
  };

  // #2863 — sæsonens bedste ryttere. Egen fetch, egen fejl-håndtering, bevidst
  // IKKE en del af loadSeason's try/catch: blokken er en tilføjelse til
  // opsamlingen, ikke en forudsætning for den.
  const loadHonours = async (season) => {
    setHonours({ status: "loading", data: null });
    try {
      const { data, error: honoursError } = await getSeasonHonours(season.id);
      if (honoursError) throw honoursError;
      setHonours({ status: "ready", data: normalizeHonours(data) });
    } catch (e) {
      // Migrationen (database/2026-07-26-2863-season-honours.sql) applies EFTER
      // merge. I vinduet indtil da svarer PostgREST "could not find the
      // function" — så udelader vi blokken i stedet for at vise en fejl for
      // noget der endnu ikke er slået til.
      if (isMissingFunctionError(e)) {
        setHonours({ status: "unavailable", data: null });
        return;
      }
      // Alt andet er en ægte fejl og skal SES. en tom liste der ser bevidst ud
      // er værre end en synlig fejl (#1851-klassen).
      console.error("SeasonEndPage: get_season_honours failed", e);
      setHonours({ status: "failed", data: null });
    }
  };

  // #3402 — dokumentaren læses fra season_documentaries (cachet/persisteret af
  // backend/lib/seasonDocumentarySweep.js), IKKE genereret client-side — "alle
  // læser samme tekst" (issue-AC). Egen fetch, egen state, samme isolations-
  // begrundelse som loadHonours ovenfor.
  const loadDocumentary = async (season) => {
    if (!myTeamId || season.status !== "completed") {
      setDocumentary({ status: "unavailable", data: null });
      return;
    }
    setDocumentary({ status: "loading", data: null });
    try {
      const { data, error: docError } = await supabase
        .from("season_documentaries")
        .select("*")
        .eq("season_id", season.id)
        .eq("team_id", myTeamId)
        .maybeSingle();
      if (docError) throw docError;
      // null = enten migrationen mangler ikke (tabellen findes), men sweepen
      // har endnu ikke nået dette hold, ELLER holdet ikke havde en
      // standings-række denne sæson. Begge er "intet at vise", ikke en fejl.
      setDocumentary(data ? { status: "ready", data } : { status: "unavailable", data: null });
    } catch (e) {
      if (isMissingTableError(e)) {
        setDocumentary({ status: "unavailable", data: null });
        return;
      }
      console.error("SeasonEndPage: failed to load season documentary", e);
      setDocumentary({ status: "failed", data: null });
    }
  };

  // #5753 · egen, best-effort fetch: flag slået fra, intet mandat, 4xx/5xx,
  // 429-backoff eller netværksfejl giver alle bare "ingen dom" (null). Svaret
  // gemmes kun hvis brugeren stadig står på samme sæson (et sent svar fra en
  // tidligere valgt sæson kasseres).
  const loadBoardVerdict = async (season) => {
    boardVerdictSeasonRef.current = season.id;
    setBoardVerdict(null);
    if (season.status !== "completed") return;
    try {
      const headers = await authHeaders({ json: false });
      if (!headers) return;
      const res = await apiFetch(`/api/board/verdict/${season.id}`, { headers }, { source: "season-end-board-verdict" });
      if (!res.ok || !res.data?.enabled) return;
      if (boardVerdictSeasonRef.current !== season.id) return;
      setBoardVerdict({ ...res.data, seasonId: season.id });
    } catch (e) {
      console.error("SeasonEndPage: failed to load board verdict", e);
    }
  };

  const loadJerseys = async (season, raceIds) => {
    jerseySeasonRef.current = season.id;
    setJerseyByTeam(null);
    try {
      const rows = await fetchJerseyWinnerRows(supabase, raceIds);
      if (jerseySeasonRef.current === season.id) setJerseyByTeam(aggregateJerseyWins(rows));
    } catch (e) {
      console.error("SeasonEndPage: jersey winners failed", e);
    }
  };

  /** @param {Season} season */
  const loadSeason = async (season) => {
    const requestId = ++seasonLoadRef.current;
    if (season.id !== selectedSeason?.id) setRaces([]);
    setSelectedSeason(season);
    setError(null);
    setStandings({ status: "loading", rows: [] });
    setTeamRecap(null);
    setWinners(null);
    // Nulstil troejekolonnen ved hvert saesonskift, ogsaa hvis races-kaldet
    // fejler: ellers kan forrige saesons tal (eller et sent svar) blive staaende.
    jerseySeasonRef.current = season.id;
    setJerseyByTeam(null);
    loadHonours(season);
    loadDocumentary(season);
    loadBoardVerdict(season);
    setRacesLoaded(false);
    setPointsByTeam(null);
    try {
      /** @type {Promise<StandingRow[]>} */
      const standingsRead = readAll(() => supabase.from("season_standings")
        .select("*, team:team_id(id, name, is_ai), pool:league_division_id(label, pool_index)")
        .eq("season_id", season.id));
      const [allStandings, racesRes, racePointsRes] = await Promise.all([
        standingsRead.catch(e => {
          console.error("SeasonEndPage: failed to load season standings", e);
          return null;
        }),
        supabase.from("races")
          .select(`id, name, race_type, race_class, stages, stages_completed, status, cancel_reason, edition_year, squad, scheduled_for, pool_race:pool_race_id(date_text), ${GROUP_CLOSED_EMBED}`)
          .eq("season_id", season.id)
          .order("name"),
        supabase.from("race_points").select("race_class, result_type, rank, points"),
      ]);
      if (requestId !== seasonLoadRef.current) return;
      setRacePoints(racePointsRes.data || []);
      if (!racesRes.error) loadJerseys(season, (racesRes.data || []).filter(r => isSeniorSquad(r.squad)).map(r => r.id));

      // readAll returns id order. The stable sort preserves it for ties and matches PostgreSQL's DESC NULLS FIRST.
      allStandings?.sort((a, b) => a.division - b.division
        || (b.total_points ?? Infinity) - (a.total_points ?? Infinity));
      const standings = (allStandings ?? []).filter(s => !s.team?.is_ai);
      const humanTeamIds = new Set(standings.map(s => s.team_id));
      setStandings(allStandings ? { status: "ready", rows: allStandings } : { status: "failed", rows: [] });

      // Kalenderen sorteres kronologisk (efter løbsdato), ikke alfabetisk (#823).
      // Datoen ligger i pool_race.date_text ("D/M…") → sortér klient-side som på
      // dashboardet. Pointgrafen følger i stedet det tidspunkt, løbet blev kørt.
      const sortedRaces = (racesRes.data || []).filter(r => !isClosedGroupRace(r)).sort(
        (a, b) => dateTextToDayOfYear(a.pool_race?.date_text) - dateTextToDayOfYear(b.pool_race?.date_text)
      );
      setRaces(sortedRaces);
      setRacesLoaded(!racesRes.error);

      // #2891: aggregeringen sker server-side. Før hentede vi HELE race_results
      // for sæsonen med fetchAllRows (459.347 rækker = 459 OFFSET-sider, hvor
      // hver side er dyrere end den forrige → ~9,5 minutters DB-tid pr.
      // sidevisning, og et kast fra supabasePagination når 8 s-loftet rammes).
      // De rå rækker blev udelukkende brugt til tre aggregeringer, som RPC'en
      // nu leverer direkte: præmie pr. hold pr. løb, præmie-leder (= sum heraf)
      // og etapesejre pr. rytter. ~4.756 rækker, ~510 ms i ét kald.
      const { data: recap, error: recapError } = await supabase
        .rpc("get_season_recap", { p_season_id: season.id });
      if (requestId !== seasonLoadRef.current) return;
      // Kast eksplicit (#1851-klassen): et tavst `|| []` ville vise en tom
      // recap som om sæsonen ingen resultater havde.
      if (recapError) throw new Error(`get_season_recap: ${recapError.message}`);

      // { race_id: { team_id: prize } } — allerede i opslags-form fra serveren.
      const prizeByRace = recap?.team_race_prize || {};
      // #9461: point pr. hold pr. løb, samme form. Mangler nøglen, vises ingen
      // kurve; præmiepenge må aldrig stå under et navn, der lover point.
      const teamRacePoints = recap?.team_race_points ?? null;
      const stageKings = recap?.stage_kings || [];
      // #5390 · samme "top 5 sorteret faldende"-kontrakt som stage_kings, bare
      // for klassikersejre (endagsløb). team_classic_wins/team_classic_king er
      // { team_id: ... }, kun menneskehold, begge attribueret PÅ RESULTAT-
      // TIDSPUNKTETS hold af RPC'en selv — IKKE klient-side matchet mod
      // riders' nuværende team_id (ville kunne vise en sejr på et hold
      // rytteren blot er solgt TIL, se seasonRecapData.js/pickMyClassicKing).
      const classicKings = recap?.classic_kings || [];
      const teamClassicWins = recap?.team_classic_wins || {};
      const teamClassicKing = recap?.team_classic_king || {};

      setPointsByTeam(teamRacePoints ? buildTeamPointSeries(sortedRaces, teamRacePoints) : null);

      // Vindere
      const teamMeta = Object.fromEntries(standings.map(s => [s.team_id, s.team]));

      // 1. Præmie-leader: sum af aggregatet per menneskehold.
      /** @type {Record<string, number>} */
      const prizeByTeam = {};
      Object.values(prizeByRace).forEach(perTeam => {
        Object.entries(perTeam || {}).forEach(([teamId, prize]) => {
          if (!humanTeamIds.has(teamId)) return;
          prizeByTeam[teamId] = (prizeByTeam[teamId] || 0) + (Number(prize) || 0);
        });
      });
      const prizeTop = Object.entries(prizeByTeam).sort((a, b) => b[1] - a[1])[0];
      const prizeWinner = prizeTop ? { team: teamMeta[prizeTop[0]], amount: prizeTop[1] } : null;

      // Mit holds salg til recap-highlightet. #9957: adgangsreglen giver kun egne
      // rækker, så sæson-brede transfer-tal må ikke regnes her i browseren.
      // #3331: pagineret, så PostgREST's 1000-loft aldrig skærer tavst.
      const txData = await fetchAllRows(() => supabase
        .from("finance_transactions")
        .select("team_id, amount, description")
        .eq("season_id", season.id)
        .eq("type", "transfer_in")
        .order("id", { ascending: true }));
      const sells = txData || [];

      // 4. Stage-king: RPC'en returnerer top 5 sorteret faldende, så [0] er
      //    vinderen. Bevidst UDEN is_ai-filter, præcis som før — en AI-rytter
      //    kan stadig vinde flest etaper.
      const stageTop = stageKings[0];
      const stageKing = stageTop
        ? {
            rider: {
              id: stageTop.rider_id,
              firstname: stageTop.firstname,
              lastname: stageTop.lastname,
            },
            count: stageTop.wins,
          }
        : null;

      // 5. Klassiker-konge (#5390): samme mønster som stage-king lige ovenfor —
      //    RPC'en returnerer allerede top 5 sorteret faldende, så [0] er vinderen.
      const classicTop = classicKings[0];
      const classicKing = classicTop
        ? {
            rider: {
              id: classicTop.rider_id,
              firstname: classicTop.firstname,
              lastname: classicTop.lastname,
            },
            count: classicTop.wins,
          }
        : null;

      if (requestId !== seasonLoadRef.current) return;
      setWinners({ prize: prizeWinner, stageKing, classicKing });

      // #2752/#2361 — per-hold recap: kun for MIT hold, kun for en completed
      // sæson (der er intet "facit" for en sæson der stadig kører). To små,
      // MÅLRETTEDE ekstra opslag (maks 1 + maks 5 rækker) — ingen af dem er i
      // nærheden af #2891-klassens problem (459k-rækkers offset-paginering).
      const myStandingsRow = standings.find(s => s.team_id === myTeamId);
      if (myTeamId && myStandingsRow && season.status === "completed") {
        const nextSeasonMeta = seasons.find(s => s.number === season.number + 1);
        let nextSeasonStandingDivision = null;
        if (nextSeasonMeta) {
          const { data: nextRow } = await supabase
            .from("season_standings")
            .select("division")
            .eq("team_id", myTeamId)
            .eq("season_id", nextSeasonMeta.id)
            .maybeSingle();
          nextSeasonStandingDivision = nextRow?.division ?? null;
        }
        const movement = resolveSeasonMovement({
          finishedDivision: myStandingsRow.division,
          nextSeasonStandingDivision,
          nextSeasonStatus: nextSeasonMeta?.status ?? null,
          currentTeamDivision: myTeamDivision,
        });

        // Min egen største salg denne sæson — samme `sells`-liste sæsonens
        // transfer-vinder allerede er fundet i. Egen reduce (ikke afhængig af
        // at `sells` allerede er sorteret af koden ovenfor) filtreret+sorteret
        // til mit team_id, så en fremtidig omrokering af koden ovenfor ikke
        // kan ændre hvilken af mine egne salg der regnes som "størst".
        const myBiggestSale = sells.reduce((best, t) => {
          if (t.team_id !== myTeamId) return best;
          const amt = Math.abs(t.amount);
          return (!best || amt > Math.abs(best.amount)) ? t : best;
        }, null);

        // Etapekonge PÅ MIT HOLD: stageKings er allerede sorteret faldende efter
        // wins (RPC'ens ORDER BY), så første match herunder er mit holds bedste
        // — selv når det ikke er sæsonens overordnede nr. 1. Her tæller
        // rytterens nuværende hold, for stage_kings bærer ikke holdet fra løbet.
        let myStageKing = null;
        if (stageKings.length) {
          // pagination-safe: stage_kings har LIMIT 5 i get_season_recap, så
          // .in() slår højst 5 id'er op — provably bounded, langt under
          // PostgREST's 1000-loft (#3331).
          const { data: kingRiders } = await supabase
            .from("riders").select("id, team_id")
            .in("id", stageKings.map(k => k.rider_id));
          const teamByRiderId = Object.fromEntries((kingRiders || []).map(r => [r.id, r.team_id]));
          const mine = stageKings.find(k => teamByRiderId[k.rider_id] === myTeamId);
          if (mine) myStageKing = { riderId: mine.rider_id, name: `${mine.firstname} ${mine.lastname}`, wins: mine.wins };
        }
        // Klassikerkonge PÅ MIT HOLD (#5390): IKKE et client-side match mod
        // riders' nuværende team_id (se pickMyClassicKing) — RPC'en leverer
        // allerede team_classic_king pr. hold, attribueret på resultat-
        // tidspunktets hold, så intet ekstra opslag er nødvendigt her.
        const myClassicKing = pickMyClassicKing(teamClassicKing, myTeamId);

        // #season-recap-polish (18/8) — de rene INPUTS til pickRecapHighlights
        // gemmes i stedet for det FÆRDIGE resultat: dokumentar-facts (den
        // garanterede fallback-kilde) ankommer via loadDocumentary's egen,
        // separate async fetch og kan derfor være klar FØR, SAMTIDIG med
        // eller (typisk) LIDT EFTER denne blok — se teamRecapHighlights-
        // useMemo'en nedenfor, som kombinerer disse inputs med
        // documentary.data?.facts hver gang ét af dem ændrer sig.
        if (requestId !== seasonLoadRef.current) return;
        setTeamRecap({
          standingsRow: myStandingsRow,
          divisionSize: finishedGroupSize(allStandings ?? [], myStandingsRow),
          groupName: finishedGroupName(myStandingsRow),
          movement,
          nextSeasonStandingDivision,
          prizeWon: prizeByTeam[myTeamId] || 0,
          // #5390 · mit holds klassikersejre denne sæson — recap-heroens 5.
          // statistik-tile (kun vist når > 0, se SeasonRecapHero/buildRecapStatKeys).
          classicWins: Number(teamClassicWins[myTeamId]) || 0,
          highlightInputs: {
            myTeamId,
            divisionStandings: standings.filter(s => s.division === myStandingsRow.division),
            prizeByTeam,
            myBiggestSale,
            myStageKing,
            myClassicKing,
          },
        });
      }
    } catch (e) {
      if (requestId !== seasonLoadRef.current) return;
      console.error("SeasonEndPage: failed to load season data", e);
      setError({ type: "season", season });
    }
  };

  useEffect(() => { loadInit(); }, []);

  useEffect(() => {
    if (!seasons.length) return;
    /** @type {Season | null | undefined} */
    let target = null;
    if (urlSeasonId) target = seasons.find(s => s.id === urlSeasonId);
    // #2752: uden en :seasonId i url'en faldt siden altid tilbage til den AKTIVE
    // sæson — lige efter et sæsonskifte er den tom (ingen løb kørt endnu), så
    // spilleren så EmptyState i stedet for det sæsonafslut de netop fik en
    // notifikation om. pickDefaultSeason foretrækker den seneste COMPLETED sæson
    // i et kort vindue efter transitionen, ellers uændret adfærd (aktiv sæson).
    if (!target) target = pickDefaultSeason(seasons);
    if (target && target.id !== selectedSeason?.id) loadSeason(target);
  }, [urlSeasonId, seasons]); // eslint-disable-line react-hooks/exhaustive-deps -- selectedSeason?.id er bevidst udeladt: den sættes AF loadSeason, så en dependency ville give en løkke

  // #2849 bølge 3 — canonisk retry: kører PRÆCIS den samme fetch der fejlede
  // (loadInit for sæson-listen, loadSeason(season) for den valgte sæsons data).
  const retryLoad = () => {
    if (error?.type === "season" && error.season) loadSeason(error.season);
    else loadInit();
  };

  // #2863: blokken retry'er KUN sit eget kald — resten af siden er allerede
  // hentet og skal ikke gen-hentes for at prøve ét RPC-kald igen.
  const retryHonours = () => { if (selectedSeason) loadHonours(selectedSeason); };
  // #3402 — samme "retry KUN sit eget kald"-mønster som retryHonours.
  const retryDocumentary = () => { if (selectedSeason) loadDocumentary(selectedSeason); };

  // #season-recap-polish (18/8) — de tre garanti-fallback-highlights (og
  // delekortets "Turning point"-række) genberegnes hver gang enten teamRecap's
  // rå inputs ELLER documentary.data ændrer sig, i stedet for at blive låst
  // fast på det øjeblik loadSeason kørte (documentary ankommer via sin egen,
  // senere async fetch — se loadDocumentary ovenfor).
  const teamRecapHighlights = useMemo(() => {
    if (!teamRecap?.highlightInputs) return [];
    return pickRecapHighlights({
      ...teamRecap.highlightInputs,
      documentaryFacts: documentary.data?.facts || null,
      boardVerdict,
    });
  }, [teamRecap, documentary.data, boardVerdict]);

  // #season-recap-polish (18/8) — "Turning point"-rækkens rigtige kalenderdato
  // (race_stage_schedule.scheduled_at for facts.bestRaceDay.race_id, IKKE den
  // rå pool_race.date_text — se raceCompletionDate.js #3197). Egen, isoleret,
  // best-effort fetch: nøjagtig samme "visnings-bonus, fejl må aldrig vælte
  // resten"-mønster som ResultaterPage.jsx's egen race_stage_schedule-opslag.
  useEffect(() => {
    const raceId = documentary.data?.facts?.bestRaceDay?.race_id;
    if (!raceId) { setTurningPointDate(null); return undefined; }
    let cancelled = false;
    (async () => {
      // pagination-safe: .eq() på ÉT race_id — max ~21 etaper pr. løb
      // (#3331-audit-tallet ResultaterPage.jsx's egen race_stage_schedule-
      // opslag bruger), langt under PostgREST's 1000-loft.
      const { data, error: scheduleError } = await supabase
        .from("race_stage_schedule")
        .select("race_id, scheduled_at")
        .eq("race_id", raceId);
      if (cancelled) return;
      if (scheduleError) { setTurningPointDate(null); return; }
      const map = latestScheduledMsByRace(data || []);
      setTurningPointDate(map.get(raceId) ?? null);
    })();
    return () => { cancelled = true; };
  }, [documentary.data]);

  const turningPointDateLabel = turningPointDate
    ? formatDate(new Date(turningPointDate), "medium", { timeZone: "Europe/Copenhagen" })
    : null;

  // #season-recap-polish (18/8) — heroens ene gold-CTA. Bygger det SAMME
  // delbare PNG-kort som SeasonDocumentary.jsx's (nu fjernede) egen download-
  // knap gjorde, samme filnavn-mønster — bare med data fra siden i stedet for
  // dokumentar-sektionen, så knappen virker selv når dokumentaren (endnu) er
  // "unavailable"/"failed" (kortet degraderer da til kun "Final points").
  const handleDownloadShareCard = async () => {
    if (!teamRecap) return;
    const facts = documentary.data?.facts || null;
    const stats = buildDocumentaryCardStats(facts, teamRecap.standingsRow, formatNumber, t, {
      turningPointDateLabel,
    });
    const size = teamRecap.divisionSize;
    const blob = await exportSeasonDocumentaryPng({
      eyebrow: t("documentary.card.eyebrow", { number: selectedSeason?.number }),
      teamName: myTeamName || "—",
      meta: t(size == null ? "recap.shareCardMetaNoSize" : "recap.shareCardMeta", {
        division: teamRecap.groupName,
        rank: teamRecap.standingsRow.rank_in_division,
        size,
      }),
      stats,
    });
    downloadBlob(blob, `cycling-zone-season-${selectedSeason?.number ?? "x"}-documentary.png`);
  };

  const seasonExpectedTotal = useMemo(() => {
    if (!races.length || !racePoints.length) return 0;
    // #6935: ungdomsløb (squad != senior) udbetaler ingen præmiepenge.
    return races.filter((race) => isSeniorSquad(race.squad)).reduce((sum, race) => sum + computeExpectedRacePrize({
      raceClass: race.race_class,
      raceType: race.race_type,
      stages: race.stages,
      racePoints,
    }), 0);
  }, [races, racePoints]);

  const standingsGroups = useMemo(() => {
    /** @type {Map<string, StandingsGroup>} */
    const groups = new Map();
    let ownGroupKey;
    // #9978: hold uden gruppe kørte ikke med. Eget hold og hold med point bliver stående,
    // og fandtes der slet ingen grupper den sæson, vises alle.
    const hideUngrouped = selectedSeason?.status === "completed"
      && standings.rows.some(row => row.league_division_id != null);
    for (const row of standings.rows) {
      if (hideUngrouped && row.league_division_id == null && row.team_id !== myTeamId && !row.total_points) continue;
      const key = finishedGroupKey(row);
      if (row.team_id === myTeamId && row.league_division_id != null) ownGroupKey = key;
      let group = groups.get(key);
      if (!group) {
        group = { key, div: row.division ?? RULES_NUMBERS.maxDivision, pool: row.pool, rows: [], hasStoredRanks: false };
        groups.set(key, group);
      }
      if (row.rank_in_division != null) group.hasStoredRanks = true;
      if (!row.team?.is_ai) group.rows.push(row);
    }

    for (const { rows, hasStoredRanks } of groups.values()) {
      if (hasStoredRanks) rows.sort((a, b) => (a.rank_in_division ?? Infinity) - (b.rank_in_division ?? Infinity));
    }
    return [...groups.values()].filter(group => group.rows.length > 0).sort((a, b) => {
      const ownGroupFirst = Number(b.key === ownGroupKey) - Number(a.key === ownGroupKey);
      return ownGroupFirst || a.div - b.div || (a.pool?.pool_index ?? Infinity) - (b.pool?.pool_index ?? Infinity);
    });
  }, [standings, myTeamId, selectedSeason?.status]);

  if (loading) return (
    <PageLoader />
  );

  // #2849 bølge 3 — sæson-listen kunne ikke hentes: ingen sæson-vælger at vise endnu,
  // så hele siden bliver ErrorState under en minimal header.
  if (error?.type === "init") {
    return (
      <div className="max-w-4xl mx-auto">
        <PageHeader title={t("titleFallback")} />
        <ErrorState
          title={t("loadError")}
          action={<Button variant="secondary" size="sm" onClick={retryLoad}>{t("retry")}</Button>}
        />
      </div>
    );
  }

  const myPoints = (myTeamId && pointsByTeam?.[myTeamId]) || [];
  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader
        title={selectedSeason ? t("title", { number: selectedSeason.number }) : t("titleFallback")}
        subtitle={t("subtitle", { status: selectedSeason?.status === "active" ? t("statusOngoing") : t("statusCompleted") })}
        actions={
          <>
            {selectedSeason && myTeamId && (
              <Button
                variant="secondary" size="sm"
                onClick={() => navigate(`/finance?tab=history&season=${selectedSeason.id}`, { state: financeLinkState("season_end") })}>
                {t("financeReport")}
              </Button>
            )}
            <Select
              size="sm"
              value={selectedSeason?.id || ""}
              onChange={e => {
                const s = seasons.find(s => s.id === e.target.value);
                changeSeason(s);
              }}
              aria-label={t("common:a11y.selectSeason")}
            >
              {seasons.map(s => (
                <option key={s.id} value={s.id}>
                  {t("seasonOption", { number: s.number, status: s.status === "active" ? t("statusOngoing") : t("statusCompleted") })}
                </option>
              ))}
            </Select>
          </>
        }
      />

      {error?.type === "season" ? (
        <ErrorState
          title={t("loadError")}
          action={<Button variant="secondary" size="sm" onClick={retryLoad}>{t("retry")}</Button>}
        />
      ) : (
        <div className="flex flex-col gap-[14px]">
          {/* #2752/#2361 — den personlige "årbog"-hero for MIT hold. Står
              ØVERST, over den sæson-brede SeasonHonours nedenfor (design-
              beslutning fra draft-PR #3283: de to læses som ét "sæson
              opsummeret"-øjeblik, ikke to urelaterede kort). Kun for en
              completed sæson hvor mit hold rent faktisk har en række. */}
          {selectedSeason && teamRecap && (
            <SeasonRecapHero
              seasonNumber={selectedSeason.number}
              teamName={myTeamName || "—"}
              division={teamRecap.standingsRow.division}
              divisionSize={teamRecap.divisionSize}
              groupName={teamRecap.groupName}
              rank={teamRecap.standingsRow.rank_in_division}
              movement={teamRecap.movement}
              points={teamRecap.standingsRow.total_points}
              stageWins={teamRecap.standingsRow.stage_wins}
              prizeWon={teamRecap.prizeWon}
              classicWins={teamRecap.classicWins}
              highlights={teamRecapHighlights.map(h => mapRecapHighlight(h, t, teamRecap.standingsRow.division))}
              onDownloadCard={handleDownloadShareCard}
            />
          )}

          {/* #3402 — sæsondokumentaren: narrativ årbog oven på #2752-recappen,
              lige under SeasonRecapHero (samme "mit holds sæson"-klynge, adskilt
              fra den sæson-brede SeasonHonours nedenfor). "unavailable" = enten
              migrationen mangler endnu, sweepen har ikke nået dette hold endnu,
              eller holdet ikke havde en standings-række — ingen blok, ingen fejl. */}
          {documentary.status !== "unavailable" && (
            <SeasonDocumentary
              status={documentary.status}
              data={documentary.data}
              onRetry={retryDocumentary}
              seasonNumber={selectedSeason?.number}
            />
          )}

          {/* #2863 Sæsonens bedste ryttere. Står ØVERST og uden for
              standings-guarden nedenfor: listerne er årbogssidens overskrift,
              og den bygger på race_results (via rider_rankings_mv), ikke på om
              der findes menneskehold i slutstillingen. "unavailable" =
              migrationen er ikke applied endnu → ingen blok. */}
          {honours.status !== "unavailable" && (
            <SeasonHonours
              honours={honours.data}
              loading={honours.status === "loading"}
              failed={honours.status === "failed"}
              onRetry={retryHonours}
              provisional={selectedSeason?.status !== "completed"}
              seasonNumber={selectedSeason?.number}
            />
          )}

          {standings.status === "ready" && standingsGroups.length === 0 ? (
            <EmptyState
              icon={<FlagIcon size={26} aria-hidden="true" />}
              title={t("empty.title")}
              description={t("empty.body")}
              action={
                <Link to="/planning?tab=calendar" className={buttonClass({ variant: "primary", size: "sm" })}>
                  {t("empty.cta")}
                </Link>
              }
            />
          ) : (
        <>
          {/* Sæsonens vindere */}
          {/* #9957: "Størst transfer" og "Mest aktive" kommer tilbage, når serveren regner dem. */}
          {winners && <div className={`grid grid-cols-2 gap-3 ${winners.classicKing?.rider ? "lg:grid-cols-3" : ""}`}>
            {standings.status === "ready" && (
              <WinnerCard
                icon={CoinIcon}
                title={t("winners.prize.title")}
                primary={winners.prize?.team?.name}
                secondary={winners.prize ? t("winners.prize.secondary", { amount: formatCz(winners.prize.amount) }) : t("winners.prize.empty")}
                hasData={!!winners.prize?.team?.id}
                onClick={() => winners.prize?.team?.id && navigate(`/teams/${winners.prize.team.id}`)}
              />
            )}
            <WinnerCard
              icon={BikeIcon}
              title={t("winners.stageKing.title")}
              primary={winners.stageKing?.rider
                ? `${winners.stageKing.rider.firstname} ${winners.stageKing.rider.lastname}`
                : null}
              secondary={winners.stageKing
                ? t("winners.stageKing.secondary", { count: winners.stageKing.count })
                : t("winners.stageKing.empty")}
              hasData={!!winners.stageKing?.rider?.id}
              onClick={() => winners.stageKing?.rider?.id && navigate(`/riders/${winners.stageKing.rider.id}`)}
            />
            {/* #5390 · "rytter-highlight hvor etapesejre allerede vises" — samme
                kort-mønster som Stage king lige ovenfor, bare for klassiker-
                sejre (endagsløb). TASTE P11: kortet vises slet ikke uden en
                vinder, i stedet for at vise "—"/"0" for noget der ikke findes. */}
            {winners.classicKing?.rider && (
              <WinnerCard
                icon={CrownIcon}
                title={t("winners.classicKing.title")}
                primary={`${winners.classicKing.rider.firstname} ${winners.classicKing.rider.lastname}`}
                secondary={t("winners.classicKing.secondary", { count: winners.classicKing.count })}
                hasData
                onClick={() => navigate(`/riders/${winners.classicKing.rider.id}`)}
              />
            )}
          </div>}

          {/* Kalender */}
          {races.length > 0 && (
            <Section>
              <SectionHeader
                title={t("calendar.heading", { count: races.length })}
                meta={t("calendar.summary", {
                  completed: races.filter(r => r.status === "completed").length,
                  scheduled: races.filter(r => r.status === "scheduled").length,
                })}
              />
              {seasonExpectedTotal > 0 && (
                <p className="text-cz-3 text-xs mb-4" title={t("calendar.expectedTotalTooltip")}>
                  {t("calendar.expectedTotal")} <span className="text-cz-2 font-mono">{formatCz(seasonExpectedTotal)}</span>
                </p>
              )}
              <div className="flex flex-col">
                {races.map(race => {
                  const statusKey = race.status && RACE_STATUS_KEYS.has(race.status) ? race.status : "scheduled";
                  const expectedPrize = isSeniorSquad(race.squad) ? computeExpectedRacePrize({
                    raceClass: race.race_class,
                    raceType: race.race_type,
                    stages: race.stages,
                    racePoints,
                  }) : 0;
                  return (
                    <div key={race.id}
                      onClick={() => navigate(`/race-archive/${encodeURIComponent(race.name)}`)}
                      className="flex items-center gap-3 py-2.5 border-b border-cz-border last:border-0 -mx-1 px-1 rounded hover:bg-cz-subtle cursor-pointer transition-colors">
                      <div className="flex-1 min-w-0">
                        <p className="text-cz-1 text-sm font-medium truncate">{race.name}</p>
                        <p className="text-cz-3 text-xs">
                          {race.race_type === "stage_race" ? t("calendar.stageRace", { count: race.stages }) : t("calendar.oneDay")}
                          {expectedPrize > 0 ? <span className="text-cz-2 font-mono"> · {formatCz(expectedPrize)}</span> : ""}
                        </p>
                      </div>
                      <Badge>{t(`status.${statusKey}`)}</Badge>
                    </div>
                  );
                })}
              </div>
            </Section>
          )}

          {selectedSeason && standings.status === "failed" && (
            <ErrorState
              title={t("standings:loadError")}
              action={<Button variant="secondary" size="sm" onClick={() => loadSeason(selectedSeason)}>{t("standings:retry")}</Button>}
            />
          )}
          {/* #9978: Mærkerne følger holdenes division efter sæsonskiftet. */}
          {standingsGroups.map(({ key, div, pool, rows, hasStoredRanks }) => {
            const color = divColor(div);
            const headingId = `season-standings-${key}`;
            return (
              <Card key={key} className="overflow-hidden">
                <div className="flex items-center justify-between px-5 py-4 border-b border-cz-border"
                  style={{ borderLeft: `3px solid ${color}` }}>
                  <h2 id={headingId} className="font-bold text-sm" style={{ color }}>
                    {t("division", { div: finishedGroupName({ division: div, pool }) })}
                  </h2>
                </div>
                <Table aria-labelledby={headingId} data-sort-exempt="Slutstilling, fast orden efter placering">
                  <thead>
                    <tr className="border-b border-cz-border">
                      <Th className="w-8">{t("table.rank")}</Th>
                      <Th>{t("table.team")}</Th>
                      <Th numeric className="hidden sm:table-cell">{t("table.stageWins")}</Th>
                      <Th numeric className="hidden sm:table-cell">{t("table.gcWins")}</Th>
                      {jerseyByTeam && <Th numeric className="hidden sm:table-cell">{t("table.jerseys")}</Th>}
                      <Th numeric>{t("table.points")}</Th>
                      <Th numeric className="hidden md:table-cell">{t("table.progression")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((s, index) => {
                      const isMe = s.team_id === myTeamId;
                      const rank = hasStoredRanks ? s.rank_in_division : index + 1;
                      const isLeader = pool != null && rank === 1; // #9978: hold uden gruppe kørte ikke om en førsteplads
                      const prog = (pointsByTeam?.[s.team_id] || []).map(p => p.total);
                      const ownNextDivision = isMe && teamRecap && teamRecap.standingsRow.season_id === selectedSeason?.id
                        ? teamRecap.nextSeasonStandingDivision
                        : undefined;
                      const nextDivision = selectedSeason?.status === "completed" && s.season_id === selectedSeason.id
                        ? ownNextDivision ?? nextSeasonDivisions?.get(s.team_id)
                        : undefined;
                      const movement = computeSeasonMovement(s.division, nextDivision);
                      const isPromotion = movement === "promoted";
                      const isRelegation = movement === "relegated";
                      const rowMarks = [
                        isPromotion && "cz-zone-up",
                        isRelegation && "cz-zone-down",
                        isMe && (isLeader ? "cz-me-bar" : "cz-me"),
                      ].filter(Boolean).join(" ");
                      return (
                        <tr
                          key={s.id}
                          className={`border-b border-cz-border last:border-0 hover:bg-cz-subtle cursor-pointer transition-colors ${rowMarks}
                            ${isLeader ? "bg-cz-accent/8" : isPromotion ? "bg-cz-success-bg" : isRelegation ? "bg-cz-danger-bg" : ""}`}
                          onClick={() => navigate(`/teams/${s.team_id}`)}>
                          <Td>
                            {rank != null && (
                              <span className={`font-mono font-bold text-sm
                                ${isLeader ? "text-cz-1" : rank === 2 ? "text-cz-2" : "text-cz-3"}`}>
                                #{rank}
                              </span>
                            )}
                          </Td>
                          <Td>
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-cz-1">
                                {s.team?.name}
                              </span>
                              {isLeader && <LeaderBadge />}
                              {isMe && <span className="text-3xs font-bold uppercase px-1.5 py-0.5 rounded-full" style={{ backgroundColor: "rgb(var(--me-badge-bg))", color: "rgb(var(--me-badge-fg))" }}>{t("you")}</span>}
                              {isPromotion && (
                                <ZonePill tone="success">
                                  <ArrowUpIcon size={10} className="inline -mt-px me-0.5" aria-hidden="true" />
                                  {t("promotion")}
                                </ZonePill>
                              )}
                              {isRelegation && (
                                <ZonePill tone="danger">
                                  <ArrowDownIcon size={10} className="inline -mt-px me-0.5" aria-hidden="true" />
                                  {t("relegation")}
                                </ZonePill>
                              )}
                            </div>
                          </Td>
                          <Td numeric className="hidden sm:table-cell">
                            {s.stage_wins || 0}
                          </Td>
                          <Td numeric className="hidden sm:table-cell">
                            {s.gc_wins || 0}
                          </Td>
                          {jerseyByTeam && (
                            <Td numeric className="hidden sm:table-cell">
                              {jerseyByTeam[s.team_id]?.total || 0}
                            </Td>
                          )}
                          <Td numeric>
                            <span className="font-mono font-bold text-cz-1">
                              {formatNumber(s.total_points) || 0}
                            </span>
                          </Td>
                          <Td numeric className="hidden md:table-cell">
                            <MiniLineChart data={prog} color={color} emptyLabel={racesLoaded && pointsByTeam ? t("table.progressionEmpty") : null} />
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </Card>
            );
          })}

          {/* Full point progression for my team */}
          {myPoints.length > 1 && (
            <Section>
              <SectionHeader title={t("myProgression")} />
              <PointChart
                points={myPoints}
                color="rgb(var(--accent))" />
            </Section>
          )}
        </>
          )}
        </div>
      )}
    </div>
  );
}

function WinnerCard({ icon: Icon, title, primary, secondary, onClick, hasData }) {
  return (
    <button
      onClick={onClick}
      disabled={!hasData}
      className={`bg-cz-card border border-cz-border rounded-cz p-3 text-left transition-colors ${
        hasData ? "hover:border-cz-accent/30 cursor-pointer" : "cursor-default"
      }`}>
      <div className="flex items-center gap-1.5 mb-1.5">
        {Icon && <Icon size={15} className="text-cz-accent shrink-0" aria-hidden="true" />}
        <span className={`text-cz-3 text-3xs uppercase tracking-wider font-semibold ${SENTENCE_CASE} ${STAT_LABEL_SENTENCE_SIZE} sentence:text-cz-2`}>{title}</span>
      </div>
      {/* #9447 (TASTE P13): uden en vinder står grunden alene (`secondary`),
          aldrig en tankestreg som værdi. */}
      {primary != null && <p className="text-cz-1 font-bold text-sm truncate">{primary}</p>}
      <p className="text-cz-3 text-xs truncate mt-0.5">{secondary}</p>
    </button>
  );
}

function PointChart({ points, color }) {
  if (!points || points.length < 2) return null;
  const data = points.map(p => p.total);
  const max = Math.max(...data, 1);
  const w = 100, h = 80, padX = 5, padY = 8;
  const pts = data.map((v, i) => {
    const x = padX + (i / (data.length - 1)) * (w - padX * 2);
    const y = h - padY - (v / max) * (h - padY * 2);
    return { x, y, v, label: points[i].name };
  });
  const polyline = pts.map(p => `${p.x},${p.y}`).join(" ");

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-32" preserveAspectRatio="none">
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map(t => (
          <line key={t} x1={padX} x2={w - padX}
            y1={padY + t * (h - padY * 2)} y2={padY + t * (h - padY * 2)}
            className="stroke-cz-border" strokeWidth="0.5" />
        ))}
        {/* Area fill */}
        <polygon
          points={`${pts[0].x},${h - padY} ${polyline} ${pts[pts.length-1].x},${h - padY}`}
          fill={color} fillOpacity="0.08" />
        {/* Line */}
        <polyline points={polyline} fill="none" stroke={color} strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {/* #9461: kun holdets første og seneste løb. Et navn og et tal pr. løb lå oven i
          hinanden, når sæsonen har flere hundrede løb, og gjorde siden for bred. */}
      <div className="flex justify-between gap-4 mt-2 text-xs text-cz-3">
        {[pts[0], pts[pts.length - 1]].map((p, i) => (
          <div key={i} className={`min-w-0 ${i === 1 ? "text-right" : ""}`}>
            <p className="text-cz-1 font-data tabular-nums">{formatNumber(p.v)}</p>
            <p className="truncate">{p.label}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
