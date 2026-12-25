// Rene matchers — delt mellem Playwright-fixtures (frontend/tests/e2e/fixtures.js)
// OG runtime-preview-mocken (installPreviewMock.js). Ingen route/@playwright/test-
// referencer (CORS/fulfill bliver i fixtures.js). Datakilden er seedData.js, så
// begge konsumenter serverer præcis det samme.
import { previewPlannerBoard } from "./plannerMock.js";
import { SCOUT_FREE_AGENT_ROWS } from "./scoutingMock.js"; // #9119
import { previewAuctionRows, previewMyAuctionBids } from "./auctionsTablePreviewMock.ts"; // #9329
import { isWorkbenchPreview, PLANNING_SEASON_SEED, PLANNING_STAGE_PROFILES, PLANNING_STAGE_SCHEDULE, PLANNING_RIDER_ROWS, PLANNING_EXTERNAL_BINDINGS, PLANNING_SEASON_LOAD, planningSelectionSeed, planningBrowseSeed } from "./planningWorkbenchMock.ts"; // #7535, #8419
import { previewAcademy, previewPotentialEstimateEnabled, previewProjection, previewReport } from "./potentialEstimateMock.ts";
import { raceHasReportableResults } from "../lib/raceResultVisibility.js";
import { FORUM_CATEGORY_ORDER } from "../components/forum/forumCategories.js";
import {
  TEST_USER,
  TEST_TEAM,
  RIVAL_TEAM,
  ACTIVE_SEASON,
  RIDERS,
  POOL_RACES,
  ROADMAP_ITEMS,
  KNOWN_ISSUES,
  KNOWN_ISSUE_UPDATES,
  AUCTIONS,
  SEED_RACES,
  SEED_RACE_ENTRIES,
  SEED_STAGE_PROFILES,
  SEED_STAGE_TIMELINE_RACE_DONE_1,
  SEED_STAGE_SCHEDULE,
  SEED_LEAGUE_DIVISIONS,
  SEED_STAGE_PASSAGES,
  SEED_RACE_RESULTS,
  SEED_RACE_INCIDENTS,
  SEED_RACE_STAGE_MOMENTS,
  SEED_RIDER_CAREER_EVENTS,
  SEED_RIDER_PALMARES_RESULTS,
  SEED_TEAM_SEASON_STANDINGS,
  SEED_TEAM_HALL_OF_FAME,
  SEED_SEASON_STANDINGS,
  SEED_RIDER_RANKINGS,
  SEED_RIDER_RACE_DAYS,
  SEED_RACE_POINTS,
  SEED_DISTRIBUTION,
  SEED_BROWSE,
  SEED_SELECTION,
  SEED_STAGE_ROLES,
  SEED_STAGE_ROLES_BY_RACE,
  SEED_PREVIEW_ONLY_RACES,
  SEED_STRATEGY,
  SEED_ACADEMY,
  SEED_ACADEMY_PNL,
  SEED_CALENDAR,
  SEED_CALENDAR_S2,
  SEED_DEVELOPMENT,
  SEED_PROJECTION,
  SEED_SCOUTING_REPORT,
  SEED_MANAGER_TRANSFERS,
  SEED_TRANSFER_HISTORY,
  SEED_TRADE_FEED,
  SEED_RIDER_HISTORY,
  seedManagerAchievements,
  SEED_SEASON_HONOURS,
  SEED_GLOBAL_RANK,
  SEED_GLOBAL_RANK_WEEKLY,
  SEED_GLOBAL_RANK_SEASON_START,
  COMPLETED_AUCTIONS,
  COMPLETED_AUCTION_BIDS,
  SEED_TEAM_RACE_POINTS_MV,
  SEED_TEAM_STANDINGS_EXT,
  SEED_YOUTH_STANDINGS,
  SEED_YOUTH_TEAMS,
  SEED_YOUTH_POOLS,
} from "./seedData.js";

// Tager Accept-strengen direkte (ikke et Playwright-request). PostgREST signalerer
// "returnér ét objekt frem for et array" via Accept: application/vnd.pgrst.object+json
// (supabase-js .single()/.maybeSingle()).
// Offentlig dummy-VAPID-noegle til preview (65 bytes, 0x04 + 0x04...), aldrig brugt til rigtig push.
export const PREVIEW_PUSH_PUBLIC_KEY = "BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

export function wantsObject(accept = "") {
  return (accept || "").includes("vnd.pgrst.object");
}

export function parseTable(requestUrl) {
  const url = new URL(requestUrl);
  const parts = url.pathname.split("/").filter(Boolean);
  return parts[parts.length - 1];
}

// #2863: PostgREST-RPC'er er POST mod /rest/v1/rpc/<navn>. Både preview-mocken
// og Playwright-fixturen svarede før med `{}`/`[]` på ENHVER POST mod /rest/v1,
// hvilket betød at en RPC-drevet flade var usynlig på preview. Returnerer null
// for alt der ikke er en rpc-sti, så kaldere kan falde tilbage til den gamle
// mutations-adfærd uændret.
export function parseRpc(requestUrl) {
  const url = new URL(requestUrl);
  const match = url.pathname.match(/\/rest\/v1\/rpc\/([^/]+)\/?$/);
  return match ? match[1] : null;
}

// undefined = "denne RPC har ingen mock" → kalderen falder tilbage til sin
// eksisterende POST-adfærd. Kun RPC'er der driver en synlig flade seedes her.
export function rpcResponse(name) {
  switch (name) {
    // #2863 sæsonens kåringer på /seasons.
    case "get_season_honours":
      return SEED_SEASON_HONOURS;
    // #3190: løbsdage pr. rytter — Mit Holds Stats-fane.
    case "get_rider_race_days":
      return SEED_RIDER_RACE_DAYS;
    // #4649: offentligt Founder-mærke (database/2026-09-03-4649-founder-public.sql).
    // Ny RPC — intet eksisterende preview/e2e-forløb kalder den, så seeded data
    // her ændrer ikke nogen eksisterende fladeadfærd. TEST_TEAM + RIVAL_TEAM
    // seedes som Founders, så Standings/holdside/forum kan skærmbilledes uden
    // ekstra opsætning.
    case "founder_public_list":
      return [
        { team_id: TEST_TEAM.id, founder_number: 7 },
        { team_id: RIVAL_TEAM.id, founder_number: 23 },
      ];
    default:
      return undefined;
  }
}

// #4649: Pro-tilstanden i preview styres af localStorage cz_mock_pro ("1"=Pro,
// alt andet/uset=fri) — DEFAULT UÆNDRET (ingen flag sat → samme "{}"-fallback
// som subscriptions altid har haft, se restRows/restObject nedenfor), så
// eksisterende Layout.jsx-sidebar-badge-adfærd på andre skærmbilleder/e2e ikke
// flytter sig. Kun skærmbilleder til DENNE PR sætter flaget eksplicit.
export function mockProEnabled() {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem("cz_mock_pro") === "1";
  } catch {
    return false;
  }
}

// #4226: "ingen aktiv sæson"-variant. localStorage cz_mock_no_active_season="1"
// (sættes af e2e via addInitScript, eller preview-URL'en ?noActiveSeason=on) gør
// at seasons-tabellen svarer tomt. Uden flag er adfærden uændret.
export function mockNoActiveSeason() {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem("cz_mock_no_active_season") === "1";
  } catch {
    return false;
  }
}

// #4226: PostgREST-statusfilteret (?status=eq.X / neq.X / in.(a,b)) på seasons.
// Returnerer true hvis ACTIVE_SEASON-rækken matcher. Uden status-param (eller et
// ukendt operator-format) matcher den som før, så eksisterende kaldere er uændrede.
export function seasonMatchesStatusFilter(requestUrl = "", season = ACTIVE_SEASON) {
  let raw;
  try {
    raw = new URL(requestUrl).searchParams.get("status");
  } catch {
    return true;
  }
  if (raw == null) return true;
  if (raw.startsWith("eq.")) return season.status === raw.slice(3);
  if (raw.startsWith("neq.")) return season.status !== raw.slice(4);
  const inMatch = raw.match(/^in\.\((.*)\)$/);
  if (inMatch) {
    return inMatch[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).includes(season.status);
  }
  return true;
}

function seasonRowsFor(requestUrl) {
  if (mockNoActiveSeason()) return [];
  return seasonMatchesStatusFilter(requestUrl) ? [ACTIVE_SEASON] : [];
}

export function restRows(table, requestUrl = "") {
  const url = new URL(requestUrl);
  switch (table) {
    case "users":
      return [{ id: TEST_USER.id, role: "manager", username: "Playwright Manager", login_streak: 3 }];
    // #8523: akademiets talenter er egen avl (signeret fra optaget), så talenttabellen i
    // akademisiden udgave A har rækker at vise. Kun useTalentOrigins læser tabellen.
    case "academy_intake":
      return (SEED_ACADEMY.roster ?? []).map((rider, i) => ({ id: `intake-${i + 1}`, rider_id: rider.id }));
    case "teams": {
      // #3197: en .eq("user_id", ...).maybeSingle()/.single()-forespørgsel (fx
      // "min egen pulje") skal få NETOP ét hold tilbage. Uden dette filter
      // returnerede mocken altid BEGGE testhold, og postgrest-js's klient-side
      // "forventede 1 række"-tjek kastede en PGRST116-fejl (2 rækker) — .data
      // endte tavst null, og ethvert "egen kontekst"-default (division/pulje)
      // faldt tilbage til "ingen tilknytning" på preview/e2e.
      const userIdMatch = url.search.match(/user_id=eq\.([^&]+)/);
      if (userIdMatch) {
        const id = decodeURIComponent(userIdMatch[1]);
        return [TEST_TEAM, RIVAL_TEAM].filter(t => t.user_id === id);
      }
      // #4869: samme klasse — en .eq("id", <teamId>).maybeSingle()-forespørgsel
      // (fx TeamProfilePage's "hent DETTE hold" eller en live-budsopslag på
      // current_bidder_id) manglede id-filteret, så mocken faldt igennem til
      // BEGGE testhold igen. .single() maskerede det (routede altid til
      // restObject() → ubetinget TEST_TEAM via Accept-header-genvejen
      // nedenfor); .maybeSingle() sender IKKE den header og ramte derfor
      // denne array-gren direkte, hvor 2 rækker udløste samme PGRST116-fejl.
      const idMatch = url.search.match(/(?:^|[?&])id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return [TEST_TEAM, RIVAL_TEAM].filter(t => t.id === id);
      }
      // #5631: ungdomsstillingens navneopslag (.in("id", teamIds)) - endpointet
      // sender kun team_id, klienten henter holdnavnet her.
      const teamIdIn = decodeURIComponent(url.search).match(/[?&]id=in\.\(([^)]*)\)/);
      if (teamIdIn) {
        const ids = new Set(teamIdIn[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")));
        const byId = new Map([...SEED_YOUTH_TEAMS, TEST_TEAM, RIVAL_TEAM].map(t => [t.id, t]));
        return [...byId.values()].filter(t => ids.has(t.id));
      }
      return [TEST_TEAM, RIVAL_TEAM];
    }
    case "rider_database_riders":
    case "riders": {
      if (url.search.includes("pending_team_id=eq.")) return [];
      // #3667: en .eq("id", riderId)-forespørgsel (rytterprofilen) blev IKKE
      // filtreret — mocken faldt igennem til hele RIDERS, og restObject tog
      // [0]. Enhver /riders/<id> viste derfor rider-1, uanset id'et i URL'en.
      // Konsekvensen var falsk grønt: en spec der troede den så på en RIVAL-
      // rytter (fx "potentiale er skjult indtil du scouter ham") så i
      // virkeligheden på ens egen, og ville blive grøn selv hvis skjulningen
      // gik i stykker. Samme rod-årsag og samme rettelse som `teams` ovenfor.
      // Ukendt id → tom liste, så profilen rammer sin "ikke fundet"-gren i
      // stedet for tavst at vise en tilfældig anden rytter.
      const idEq = url.search.match(/[?&]id=eq\.([^&]+)/);
      if (idEq) {
        const id = decodeURIComponent(idEq[1]);
        return RIDERS.filter(rider => rider.id === id);
      }
      const idIn = decodeURIComponent(url.search).match(/[?&]id=in\.\(([^)]*)\)/);
      if (idIn) {
        const ids = new Set(idIn[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")).filter(Boolean));
        return [...RIDERS, ...PLANNING_RIDER_ROWS, ...SCOUT_FREE_AGENT_ROWS].filter(rider => ids.has(rider.id)); // #7535: planlaegningssidens ryttere; #9119: spejderfund
      }
      if (url.search.includes("team_id=eq.team-e2e")) {
        return RIDERS.filter(rider => rider.team_id === TEST_TEAM.id);
      }
      return RIDERS;
    }
    // #3666: mocken havde INGEN handler for denne tabel, så rytterprofilens
    // evner altid var tomme på preview ("Evner endnu ikke beregnet"). Det
    // betød at rating-pladen, ryttertype-radaren og Fysiologi-fanen aldrig
    // kunne ses på preview — netop de flader omlægningen ændrer, og netop den
    // fejlklasse der har bidt før (ejeren skal kunne teste FØR live).
    // Evnerne ligger allerede embeddet på RIDERS; her serveres de som den
    // selvstændige tabel siden faktisk forespørger.
    // #7824: mestertitler på preview, så navnecellen og profilen kan ses med kontakten i beta.
    // ?jerseys=off viser siden som med kontakten slukket (betaAccessMock).
    // rider-2 (den ældste) har tre titler, så profilen viser listen; rider-1 er U23.
    case "rider_champion_titles":
      return [
        { rider_id: "rider-2", title: "world", scope: "", season_number: ACTIVE_SEASON.number },
        { rider_id: "rider-2", title: "continent", scope: "Europe", season_number: ACTIVE_SEASON.number },
        { rider_id: "rider-2", title: "national", scope: "DK", season_number: ACTIVE_SEASON.number },
        { rider_id: "rider-1", title: "u23_world", scope: "", season_number: ACTIVE_SEASON.number },
      ];
    case "rider_derived_abilities": {
      const rows = RIDERS
        .filter((r) => r.rider_derived_abilities)
        .map((r) => ({ rider_id: r.id, formula_version: 2, ...r.rider_derived_abilities,
          ...(url.searchParams.get("select")?.includes("riders:rider_database_riders!inner(") ? { riders: r } : {}),
        }));
      const idMatch = url.search.match(/rider_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return rows.filter((row) => row.rider_id === id);
      }
      return rows;
    }
    // #7879: talentmærker på preview, så navnecellen og profilen kan ses med kontakten i beta.
    case "rider_talent_marks":
      return [
        { rider_id: "rider-1", mark: "top_talent", rider_type: "sprinter" },
        { rider_id: "rider-2", mark: "next_gen", rider_type: null },
      ];
    case "auctions": {
      // #3401: AuctionHistoryPage forespørger .eq("status","completed") —
      // AuctionsPage's aktive liste (.in("status",["active","extended"])) skal
      // IKKE se den afsluttede budkrig-fixture (ville forstyrre core-smoke's
      // "Aktive (1)"-readiness-gate for /auctions).
      if (url.search.includes("status=eq.completed")) return COMPLETED_AUCTIONS;
      const rows = previewAuctionRows(AUCTIONS);
      // The balance query reserves only the current team's leading bids.
      const bidder = url.searchParams.get("current_bidder_id");
      return rows !== AUCTIONS && bidder?.startsWith("eq.")
        ? rows.filter(row => row.current_bidder_id === bidder.slice(3))
        : rows;
    }
    case "auction_bids": {
      // #3401: post-hammerslag-reveal. loadBidStats (AuctionHistoryPage) bruger
      // .in("auction_id", [...]) for aggregat-tal; openBidWar bruger
      // .eq("auction_id", id) for den fulde historik med holdnavne. auction_bids
      // er den eneste kilde — auction_proxy_bids (loftet) forbliver tom herunder,
      // ligesom i prod-RLS (kun ejer-teamet kan læse egne proxy-rækker).
      const eqMatch = url.search.match(/auction_id=eq\.([^&]+)/);
      if (eqMatch) {
        const id = decodeURIComponent(eqMatch[1]);
        return COMPLETED_AUCTION_BIDS.filter(b => b.auction_id === id);
      }
      const inMatch = decodeURIComponent(url.search).match(/auction_id=in\.\(([^)]*)\)/);
      if (inMatch) {
        const ids = new Set(inMatch[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")));
        return COMPLETED_AUCTION_BIDS.filter(b => ids.has(b.auction_id));
      }
      return previewMyAuctionBids(); // #9329: tom uden ?auctionRows
    }
    case "roadmap_items":
      return ROADMAP_ITEMS;
    // #6150: Known issues-fanen paa /roadmap.
    case "known_issues":
      return KNOWN_ISSUES;
    case "known_issue_updates":
      return KNOWN_ISSUE_UPDATES;
    // #3941: tom som standard — en aktiv notice ville ellers vise banneret i
    // ALLE siders visuelle snapshots (frontend-smoke rød 18/8). Shots-scriptet
    // 3941-race-control-banner.shots.mjs overlejrer selv SEED_OPS_NOTICES.
    case "ops_notices":
      return [];
    case "races": {
      // Per-pulje tæller-query (#1829) → puljens løb (uændret, holder dashboard-
      // snapshots stabile). id=eq.<id> → ét seed-løb (RaceDetailPage .single()).
      // Alle andre races-queries → hele race-hub-seedet (strategi/dashboard-lister).
      if (url.search.includes("league_division_id=eq")) {
        // #1906: Dashboards "næste løb"-liste joiner nu pool_race OG filtrerer på
        // puljen — den skal stadig se det fulde seed (SEED_RACES er alle i testholdets
        // pulje). Kun den rene tæller-query (#1829, selecter kun stages/status, intet
        // pool_race-join) får de minimale POOL_RACES-rows.
        if (url.search.includes("pool_race")) return SEED_RACES;
        return POOL_RACES;
      }
      // Ankret på ? eller & med vilje: et uankret /id=eq\./ matcher også inde i
      // "season_id=eq.…", så hubbens sæson-scopede query (#3102 etape 2) blev
      // læst som et opslag på ét løb med sæsonens id og gav tom liste.
      const idMatch = url.search.match(/[?&]id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        // #4632: preview-only-loeb (fx endagsloebet til intentions-fladen) kan
        // KUN slaas op paa id — de er bevidst ude af SEED_RACES saa
        // kalender-/dashboard-snapshots ikke flytter sig af en preview-fixture.
        return [...SEED_RACES, ...SEED_PREVIEW_ONLY_RACES].filter(r => r.id === id);
      }
      // #3333: Resultat-hubben henter nu status=completed ELLER igangværende
      // etapeløb (.or("status.eq.completed,stages_completed.gt.0")) — status
      // alene er IKKE en pålidelig "afsluttet"-markør (raceResultVisibility.js).
      // Matcher den nye .or(...)-formede query-streng (postgrest lægger den i et
      // uafkodet or=(…)-param, derfor decodeURIComponent). Falder tilbage til det
      // gamle rene status=eq.completed-mønster hvis en fremtidig kalder bruger det.
      const decodedSearch = decodeURIComponent(url.search);
      if (decodedSearch.includes("or=(status.eq.completed") && decodedSearch.includes("stages_completed.gt.0")) {
        return SEED_RACES.filter(raceHasReportableResults);
      }
      if (url.search.includes("status=eq.completed")) {
        return SEED_RACES.filter(r => r.status === "completed");
      }
      return SEED_RACES;
    }
    // #3751 — Dashboardets "Kommende løb"-kort filtrerer nu på holdets egne
    // race_entries (filterTeamEnteredRaces). team_id=eq er den eneste form
    // Dashboard bruger (ét hold ad gangen); ubetinget spørgsmål falder tilbage
    // til hele seedet, samme mønster som "races" ovenfor.
    case "race_entries": {
      const teamIdMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (teamIdMatch) {
        const teamId = decodeURIComponent(teamIdMatch[1]);
        return SEED_RACE_ENTRIES.filter(e => e.team_id === teamId);
      }
      return SEED_RACE_ENTRIES;
    }
    case "race_stage_profiles": {
      const idMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return [...SEED_STAGE_PROFILES, ...PLANNING_STAGE_PROFILES].filter(p => p.race_id === id);
      }
      // #7535: planlaegningssiden henter etapetyperne for flere loeb i ét kald (race_id=in.(a,b,c)).
      const profileIn = decodeURIComponent(url.search).match(/race_id=in\.\(([^)]*)\)/);
      if (profileIn) {
        const ids = new Set(profileIn[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")));
        return [...SEED_STAGE_PROFILES, ...PLANNING_STAGE_PROFILES].filter(p => ids.has(p.race_id));
      }
      return SEED_STAGE_PROFILES;
    }
    case "race_stage_schedule": {
      const idMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return SEED_STAGE_SCHEDULE.filter(s => s.race_id === id);
      }
      // #3197: Resultat-hubbens "seneste"-kort henter afviklingsdatoen for FLERE
      // løb i ét kald (race_id=in.(a,b,c)), samme mønster som race_results ovenfor.
      const inMatch = decodeURIComponent(url.search).match(/race_id=in\.\(([^)]*)\)/);
      if (inMatch) {
        const ids = new Set(inMatch[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")));
        return [...SEED_STAGE_SCHEDULE, ...PLANNING_STAGE_SCHEDULE].filter(s => ids.has(s.race_id));
      }
      return SEED_STAGE_SCHEDULE;
    }
    // #3197: Resultat-/Standings-/Kalender-fladens sæson/division/pulje-vælgere.
    case "league_divisions": {
      // #5631: ungdomsstillingens gruppe-opslag (.in("id", poolIds)). Uden
      // id-filter er svaret uændret (seniorpuljerne), så ingen pulje-vælger
      // eller snapshot ser ungdomsgrupperne.
      const poolIdIn = decodeURIComponent(url.search).match(/[?&]id=in\.\(([^)]*)\)/);
      if (poolIdIn) {
        const ids = new Set(poolIdIn[1].split(",").map(s => Number(s.trim())));
        return [...SEED_LEAGUE_DIVISIONS, ...SEED_YOUTH_POOLS].filter(d => ids.has(d.id));
      }
      return SEED_LEAGUE_DIVISIONS;
    }
    // Sub-4 (#2448): KOM/mellemsprint/mål-passager. Samme race_id=eq-scoping som
    // race_stage_profiles ovenfor — RaceDetailPage henter med .eq("race_id", raceId)
    // (RaceDetailPage.jsx:254-264) og filtrerer selv videre på stage_number/
    // waypoint_kind/waypoint_index (raceStagePassages.js).
    case "race_stage_passages": {
      const idMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return SEED_STAGE_PASSAGES.filter(p => p.race_id === id);
      }
      return SEED_STAGE_PASSAGES;
    }
    case "race_results": {
      // Den race-scopede query (RaceDetailPage: race_id=eq.<id>) får seed-resultater.
      // #4581-rest: RaceDetailPage henter nu KUN den viste etapes race_results
      // (.eq("race_id", id).eq("stage_number", n)) og APPENDER on-demand-hentede
      // etaper til den eksisterende liste (linje ~552 i RaceDetailPage.jsx). Uden
      // stage_number-filtret her svarer mocken med HELE datasættet for løbet ved
      // hvert kald, og samme række dubleres i visningen. Samme filter-mønster som
      // raceResultsRoute() i frontend/tests/e2e/fixtures.js.
      const idMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        const rows = SEED_RACE_RESULTS.filter(r => r.race_id === id);
        const stageMatch = url.search.match(/stage_number=eq\.([^&]+)/);
        if (stageMatch) {
          const stageNumber = decodeURIComponent(stageMatch[1]);
          // #7706: etapeplanen beder kun om maalraekkefoelgen (result_type=eq.stage).
          const typeMatch = url.search.match(/result_type=eq\.([^&]+)/);
          return rows.filter(r => String(r.stage_number ?? 1) === stageNumber && (!typeMatch || r.result_type === decodeURIComponent(typeMatch[1])));
        }
        return rows;
      }
      // #1997 S1: rytter-scopede query (RiderStatsPage.fetchAllRiderSeasonRows →
      // Resultater-/Palmarès-fanen: rider_id=eq.<id>) får palmarès-seedet
      // (race:-embed-shape). KUN rider-1 (Ada Pedersen) har seedede resultater —
      // andre ryttere ser den tilsigtede tomme tilstand.
      const riderMatch = url.search.match(/rider_id=eq\.([^&]+)/);
      if (riderMatch) {
        const id = decodeURIComponent(riderMatch[1]);
        return id === "rider-1" ? SEED_RIDER_PALMARES_RESULTS : [];
      }
      // #3102 etape 2: Resultat-hubben henter podiet for FLERE løb i ét kald
      // (race_id=in.(a,b,c) + rank≤3). Uden denne gren faldt den igennem til []
      // nedenfor, så hvert løbskort viste "ingen klassement" på preview.
      // supabase-js URL-koder parenteserne i in.(…), så matchet sker mod den
      // dekodede søgestreng — ikke url.search som den står.
      const inMatch = decodeURIComponent(url.search).match(/race_id=in\.\(([^)]*)\)/);
      if (inMatch) {
        const ids = new Set(
          inMatch[1].split(",").map(s => s.trim().replace(/^"|"$/g, ""))
        );
        const maxRank = Number(url.search.match(/rank=lte\.(\d+)/)?.[1] ?? Infinity);
        return SEED_RACE_RESULTS.filter(r => ids.has(r.race_id) && (r.rank ?? 0) <= maxRank);
      }
      // Alle andre race_results-queries (dashboard/standings/season-aggregater) →
      // tom, præcis som før → uændrede core-smoke-snapshots.
      return [];
    }
    // S4 (#1176): race_incidents (styrt/mekanisk defekt/DNF). Scoped på race_id
    // som race_results ovenfor; tabellen er ny (endnu ikke migreret i prod ved
    // denne slices merge) — mocken viser derfor kun seed for det race_id vi
    // faktisk har uheld på (race-done-2), alt andet degraderer til [] (samme
    // graceful-degradation som RaceDetailPage's egen forespørgsel).
    case "race_incidents": {
      const idMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return SEED_RACE_INCIDENTS.filter(i => i.race_id === id);
      }
      return [];
    }
    // S6 (#2355): race_stage_moments (why-rapport + story-tags). Samme scoping/
    // graceful-degradation-mønster som race_incidents ovenfor.
    case "race_stage_moments": {
      const idMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return SEED_RACE_STAGE_MOMENTS.filter(m => m.race_id === id);
      }
      return [];
    }
    // #3398 (Maiden Win Engine): rider_career_events — TRE forbrugere af samme
    // tabel (dashboard/MaidenWinMomentCard: team_id=eq.<id>, RaceDetailPage:
    // race_id=eq.<id>, RiderPalmaresTab: rider_id=eq.<id>). Tjekkes i den
    // rækkefølge query-strengen realistisk kan indeholde dem.
    case "rider_career_events": {
      const teamMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (teamMatch) {
        const id = decodeURIComponent(teamMatch[1]);
        return SEED_RIDER_CAREER_EVENTS.filter(e => e.team_id === id);
      }
      const raceMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (raceMatch) {
        const id = decodeURIComponent(raceMatch[1]);
        return SEED_RIDER_CAREER_EVENTS.filter(e => e.race_id === id);
      }
      const riderMatch = url.search.match(/rider_id=eq\.([^&]+)/);
      if (riderMatch) {
        const id = decodeURIComponent(riderMatch[1]);
        return SEED_RIDER_CAREER_EVENTS.filter(e => e.rider_id === id);
      }
      return [];
    }
    // #1997 holdside-slice: team-scopet query (TeamPalmaresTab: team_id=eq.<id>)
    // får sæson-historik-seedet. KUN TEST_TEAM har seedede standings — andre
    // hold (fx RIVAL_TEAM) ser den tilsigtede tomme tilstand.
    case "season_standings": {
      const idMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return id === TEST_TEAM.id ? SEED_TEAM_SEASON_STANDINGS : [];
      }
      // #3102 etape 2: den sæson-scopede query (Resultat-hubbens tophold-boks).
      // Lå før i default-grenen og gav [], så boksen aldrig kunne ses på preview.
      if (url.search.includes("season_id=eq.")) return SEED_SEASON_STANDINGS;
      return [];
    }
    // #3102 etape 2: rider_rankings_mv (hubbens topscorere + RiderRankingsPage).
    case "rider_rankings_mv":
      return SEED_RIDER_RANKINGS;
    // #2792/#3193: global_rank_mv — matview'et filtrerer AI-hold fra (se
    // seedData.js-kommentaren), så preview'et spejler den faktiske post-fix
    // kontrakt. team_id-scopet for GlobalRankWidget/TeamProfilePage
    // (.eq("team_id", id).maybeSingle()); uscopet for GlobalRankPage
    // (.select("*").order("global_rank")).
    case "global_rank_mv": {
      const idMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return SEED_GLOBAL_RANK.filter(r => r.team_id === id);
      }
      return SEED_GLOBAL_RANK;
    }
    case "global_rank_weekly_snapshot": {
      const idMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return SEED_GLOBAL_RANK_WEEKLY.filter(r => r.team_id === id);
      }
      return SEED_GLOBAL_RANK_WEEKLY;
    }
    case "global_rank_season_start_snapshot":
      return SEED_GLOBAL_RANK_SEASON_START;
    // #3102 etape 2: pointtabellen bag Point & præmier-fanen.
    case "race_points":
      return SEED_RACE_POINTS;
    // vk-movement-signals — hold-point PR. LØB. Dashboardets
    // bevægelses-signaler filtrerer på race_id=in.(...) (sidste løbsdags
    // race_id'er); StandingsPage's progressions-graf henter uscopet (kun
    // season_id, ingen race_id-filter) → hele seedet.
    case "team_race_points_mv": {
      let rows = SEED_TEAM_RACE_POINTS_MV;
      // #4997: team_id=eq. manglede helt, så ENHVER hold-scopet forespørgsel
      // fik hele seedet (alle tre hold) tilbage. NPS-gaten læser netop denne
      // view som head+count scopet på ét hold — uden filteret ville tælleren
      // være 6 i stedet for testholdets 2, og bundbaren ville dukke op i hvert
      // eneste dashboard-snapshot.
      const teamMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (teamMatch) {
        const teamId = decodeURIComponent(teamMatch[1]);
        rows = rows.filter((r) => r.team_id === teamId);
      }
      const inMatch = decodeURIComponent(url.search).match(/race_id=in\.\(([^)]*)\)/);
      if (inMatch) {
        const ids = new Set(inMatch[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")));
        return rows.filter((r) => ids.has(r.race_id));
      }
      const eqMatch = url.search.match(/race_id=eq\.([^&]+)/);
      if (eqMatch) {
        const id = decodeURIComponent(eqMatch[1]);
        return rows.filter((r) => r.race_id === id);
      }
      return rows;
    }
    case "hall_of_fame": {
      const idMatch = url.search.match(/team_id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        return id === TEST_TEAM.id ? SEED_TEAM_HALL_OF_FAME : [];
      }
      return SEED_TEAM_HALL_OF_FAME;
    }
    case "auction_proxy_bids":
    case "finance_transactions":
    case "notifications":
    case "player_events":
    case "rider_watchlist":
    case "roadmap_votes":
    case "known_issue_reports":
      return [];
    case "seasons":
      return seasonRowsFor(requestUrl);
    case "transfer_windows":
      return [{ id: "window-e2e", status: "open" }];
    // #4649: kun tilstedeværende når cz_mock_pro="1" — ellers uændret default
    // (tom liste → useSubscription ser {} → isPro/isFounder false, som i dag).
    case "subscriptions":
      return mockProEnabled()
        ? [{ team_id: TEST_TEAM.id, status: "active", current_period_end: "2099-01-01T00:00:00Z", is_founder: true }]
        : [];
    default:
      return [];
  }
}

export function restObject(table, requestUrl = "") {
  switch (table) {
    case "users":
      return { id: TEST_USER.id, role: "manager", username: "Playwright Manager", login_streak: 3 };
    case "teams":
      return TEST_TEAM;
    case "seasons":
      return seasonRowsFor(requestUrl)[0] ?? null;
    case "transfer_windows":
      return { id: "window-e2e", status: "open" };
    case "subscriptions":
      return mockProEnabled()
        ? { team_id: TEST_TEAM.id, status: "active", current_period_end: "2099-01-01T00:00:00Z", is_founder: true }
        : {};
    default:
      return restRows(table, requestUrl)[0] || {};
  }
}

// #2917 · GET /api/managers/:teamId — manglede helt, så ManagerProfilePage kollapsede
// til sin fejl-tilstand på preview og kunne ikke klik-testes før noget gik live.
// Kontrakten spejler routes/api.js: team/user/riders/season_history/achievements/
// transfer_activity, med redigerede hemmeligheder (#1666) og progress (#1008).
//
// Rival-holdet er bevidst uden oplåste achievements — det er den eneste vej til at
// se tomtilstanden på "Senest låst op" uden at rode i data.
export function managerProfile(teamId) {
  const isRival = teamId === RIVAL_TEAM.id;
  const team = isRival ? RIVAL_TEAM : TEST_TEAM;
  return {
    team: { id: team.id, name: team.name, division: team.division },
    user: {
      id: team.user_id,
      username: team.manager_name,
      last_seen: isRival ? "2026-07-24T19:00:00.000Z" : "2026-07-25T20:55:00.000Z",
      login_streak: isRival ? 1 : 9,
      is_online: !isRival,
      // #5012: to grene af Discord-kontaktlinjen demonstreres i preview/e2e
      // uden ekstra fixture-hold — TEST_TEAM har et gyldigt discord_id (samme
      // snowflake som /api/me/discord-status bruger, gitleaks:allow) og viser
      // derfor et direkte discord.com/users/-link; RIVAL_TEAM har KUN det
      // offentlige brugernavn og viser dermed kopi-til-udklipsholder-grenen.
      discord_handle: isRival ? "peloton_pete" : "nicolai.dolmer",
      discord_id: isRival ? null : "123456789012345678", // gitleaks:allow
    },
    riders: RIDERS.filter((rider) => rider.team_id === team.id),
    season_history: SEED_TEAM_SEASON_STANDINGS.filter((row) => row.team_id === team.id),
    achievements: seedManagerAchievements({ unlocked: !isRival }),
    transfer_activity: isRival ? [] : SEED_MANAGER_TRANSFERS,
    // #5000: antal forumindlaeg (traade + svar). Rival-holdet har et hoejere
    // tal end e2e-kontoen, saa preview viser begge stoerrelser af tallet.
    forum_stats: isRival ? { posts: 6, replies: 23, total: 29 } : { posts: 2, replies: 9, total: 11 },
  };
}

// #3199 — forum-seed til preview/Playwright. Pinned ejer-opslag med poll +
// almindelige spiller-opslag, samme shape som backend/lib/forum.js serverer.
// #4751: forfatter-shapen baerer nu ogsaa division (auto-signaturen). Ejeren
// har intet hold — bevidst, saa preview ogsaa viser den ulinkede tilstand.
const FORUM_AUTHOR_OWNER = { username: "dolmer", team_name: null, team_id: null, division: null };
const FORUM_AUTHOR_PETE = { username: "peloton_pete", team_name: "Thunder Cycling", team_id: RIVAL_TEAM.id, division: RIVAL_TEAM.division };
const FORUM_AUTHOR_SOFIE = { username: "sofie_r", team_name: "Nordjysk CC", team_id: "team-nordjysk", division: 4 };
const FORUM_AUTHOR_E2E = { username: "e2e", team_name: "E2E Racing", team_id: TEST_TEAM.id, division: TEST_TEAM.division };
// #4118/#3451: is_unread pr. tråd — pinned-1 og post-3 er læst (demonstrerer
// den umarkerede tilstand), post-2 og post-4 er ulæst (prik + fed titel på
// preview/e2e), så unread-status-mocken nedenfor har noget ægte at svare på.
const FORUM_POSTS = [
  // #4818: den officielle roadmap-kategori — ejer-opslag, alle må svare. Med i
  // seedet så preview/e2e kan vise BÅDE listen med kategorien øverst og en
  // tråd i den (ellers ville fanen altid stå tom i preview).
  {
    id: "forum-roadmap-1",
    seq: 5,
    // Traaden skal vaere aeldre end sit eget seneste svar (07:45), ellers viser
    // PostRow opslagets egen dato i stedet for svaret — en umulig raekkefoelge.
    created_at: "2026-08-05T20:00:00Z",
    category: "roadmap",
    title: "What I am building next",
    // Bevidst uden konkrete loefter: seedet vises i preview og paa
    // PR-screenshots, og en mock maa ikke se ud som et roadmap-tilsagn om
    // features der ikke er besluttet.
    excerpt: "This is where I post what I am working on. Ask me anything in here.",
    body: "This is where I post what I am working on. Ask me anything in here.",
    is_pinned: false,
    reply_count: 3,
    last_reply_at: "2026-08-06T07:45:00Z",
    // #5000: samme svar som forumPostDetail returnerer nederst i traaden (r3).
    last_reply_author: FORUM_AUTHOR_E2E,
    has_poll: false,
    is_unread: false,
    author: FORUM_AUTHOR_OWNER,
  },
  {
    id: "forum-pinned-1",
    seq: 4,
    created_at: "2026-08-05T09:00:00Z",
    category: "feedback_ideas",
    title: "Which feature should we build next?",
    excerpt: "Vote below. I read everything in here, so add a reply if your favourite is missing.",
    body: "Vote below. I read everything in here, so add a reply if your favourite is missing.",
    is_pinned: true,
    reply_count: 2,
    // #5000: seneste svars forfatter/tid skal beskrive det SAMME svar som
    // forumPostDetail returnerer nederst i traaden (r3, E2E kl. 07:45) —
    // ellers modellerer preview en liste/detalje-tilstand der ikke kan
    // opstaa i prod. Gaelder alle tre traade med svar herunder.
    last_reply_at: "2026-08-06T07:45:00Z",
    view_count: 148,
    last_reply_author: FORUM_AUTHOR_E2E,
    has_poll: true,
    is_unread: false,
    author: FORUM_AUTHOR_OWNER,
  },
  {
    id: "forum-post-2",
    seq: 3,
    created_at: "2026-08-05T18:45:00Z",
    category: "general",
    title: "Anyone else saving their sprinters for Deadline Day?",
    excerpt: "My squad is thin on climbers, but the auction prices this week are brutal.",
    body: "My squad is thin on climbers, but the auction prices this week are brutal. How are you all planning the last week of the transfer window?",
    is_pinned: false,
    reply_count: 3,
    last_reply_at: "2026-08-06T07:45:00Z",
    view_count: 62,
    last_reply_author: FORUM_AUTHOR_E2E,
    has_poll: false,
    is_unread: true,
    author: FORUM_AUTHOR_PETE,
    // #4819: opslag med det fulde loft paa 3 billeder. Stierne er relative
    // til bucketen forum-images — preview/e2e router selve filerne lokalt.
    images: [
      { path: "preview-user/forum-1.png", width: 1200, height: 800 },
      { path: "preview-user/forum-2.png", width: 1200, height: 800 },
      { path: "preview-user/forum-3.png", width: 1200, height: 800 },
    ],
  },
  {
    id: "forum-post-3",
    seq: 2,
    created_at: "2026-08-04T14:30:00Z",
    category: "feedback_ideas",
    title: "Idea: show rival tactics after the race",
    excerpt: "It would help new managers learn if we could see what tactics the podium teams used.",
    body: "It would help new managers learn if we could see what tactics the podium teams used once a race is finished.",
    is_pinned: false,
    reply_count: 1,
    last_reply_at: "2026-08-06T07:45:00Z",
    view_count: 9,
    last_reply_author: FORUM_AUTHOR_E2E,
    has_poll: false,
    is_unread: false,
    author: FORUM_AUTHOR_SOFIE,
  },
  {
    id: "forum-post-4",
    seq: 1,
    created_at: "2026-08-03T10:15:00Z",
    category: "general",
    title: "Welcome new managers from the open beta wave",
    excerpt: "Say hi and tell us where your club is from.",
    body: "Say hi and tell us where your club is from.",
    is_pinned: false,
    reply_count: 0,
    last_reply_at: null,
    // Traad uden svar: last_reply_author er null, og listen viser i stedet
    // opslagets egen dato — den gren skal ogsaa kunne ses paa preview.
    view_count: 4,
    last_reply_author: null,
    has_poll: false,
    is_unread: true,
    author: FORUM_AUTHOR_E2E,
  },
];

// #5011: de navne der kan @-tagges (GET /api/forum/mentionable-managers).
// Samme shape som backend serverer ({ name, team_id }) og bevidst de SAMME
// managere som forum-seedets forfattere — ejeren (dolmer) har intet hold og
// staar derfor ikke paa listen, praecis som i prod hvor ruten kun returnerer
// menneskestyrede hold.
const MENTIONABLE_MANAGERS = [
  { name: FORUM_AUTHOR_E2E.username, team_id: FORUM_AUTHOR_E2E.team_id },
  { name: FORUM_AUTHOR_SOFIE.username, team_id: FORUM_AUTHOR_SOFIE.team_id },
  { name: FORUM_AUTHOR_PETE.username, team_id: FORUM_AUTHOR_PETE.team_id },
];

// #3451: forum-pinned-1's "sidst læst FØR dette besøg" — sat mellem r2
// (07:20) og r3 (07:45) herunder, så preview/e2e viser den fulde fold+scroll-
// adfærd (2 tidligere svar foldet, r3 markeret som første ulæste) uden en
// separat seed-tråd. De andre tråde har ingen gemt læse-række (null =
// første besøg, uændret adfærd — samme default som en frisk konto).
const FORUM_VIEWER_LAST_READ_AT = { "forum-pinned-1": "2026-08-06T07:30:00Z" };

// #5013: abonnement pr. kategori i preview. Modul-lokal tilstand, saa PUT'en
// faktisk flytter noget og GET'en (samt de afledte is_unread/has_unread
// nedenfor) svarer paa det SAMME valg — ellers modellerer preview en tilstand
// der ikke kan opstaa i prod. Opt-out: tomt saet = foelger alle kategorier.
// Kataloget kommer fra #4818's fælles modul, aldrig en kopi her: preview skal
// vise praecis de kategorier prod kender (roadmap inkl.).
const FORUM_CATEGORY_KEYS = FORUM_CATEGORY_ORDER;
const forumMutedCategories = new Set();

export function forumCategoryMutes() {
  return {
    categories: FORUM_CATEGORY_KEYS.map((category) => ({
      category,
      muted: forumMutedCategories.has(category),
    })),
  };
}

/**
 * Nulstil til "foelger alle kategorier". Tilstanden er modul-lokal og deles
 * derfor af alle tests i den samme Node-proces — e2e-fixturen kalder denne ved
 * hver page-opsaetning, saa én tests klik aldrig kan laekke ind i den naeste.
 */
export function resetForumCategoryMutes() {
  forumMutedCategories.clear();
}

export function setForumCategoryMuteMock(category, muted) {
  if (!FORUM_CATEGORY_KEYS.includes(category)) return { ok: false };
  if (muted) forumMutedCategories.add(category);
  else forumMutedCategories.delete(category);
  return { ok: true, category, muted: Boolean(muted) };
}

/** Ulaest kun i kategorier spilleren stadig foelger — samme regel som forum.js. */
function forumPostsWithMutes() {
  return FORUM_POSTS.map((p) => ({
    ...p,
    is_unread: p.is_unread && !forumMutedCategories.has(p.category),
  }));
}

export function forumPostDetail(postId) {
  const post = FORUM_POSTS.find((p) => p.id === postId) || FORUM_POSTS[0];
  return {
    // #3517: opbakning på selve opslaget — statisk seed-tal, preview-mocken
    // sporer ikke reelle toggles (samme begrænsning som poll-stemmer nedenfor).
    post: { ...post, is_mine: post.author.username === "e2e", support_count: 14, supported_by_me: false },
    viewer_last_read_at: FORUM_VIEWER_LAST_READ_AT[post.id] ?? null,
    replies: post.id !== "forum-post-4" ? [
      {
        id: `${post.id}-r1`,
        seq: 1,
        created_at: "2026-08-05T21:05:00Z",
        body: "Great initiative. My vote went to race replays, the finale deserves it.",
        author: FORUM_AUTHOR_PETE,
        is_mine: false,
        support_count: 6,
        supported_by_me: true,
        quoted: null,
        // #4819: svar med ET billede — den anden ende af skalaen fra
        // opslagets tre.
        images: [{ path: "preview-user/forum-1.png", width: 1200, height: 800 }],
      },
      {
        id: `${post.id}-r2`,
        seq: 2,
        created_at: "2026-08-06T07:20:00Z",
        // #5011: @-tag i et svar — navnet rendres klikbart (MentionText) og er
        // det samme navn som MENTIONABLE_MANAGERS nedenfor serverer, saa
        // preview viser den ÆGTE kæde og ikke en hardkodet blaa streng.
        body: "Good shout @peloton_pete. Thanks for asking us directly in the game instead of only on Discord.",
        author: FORUM_AUTHOR_SOFIE,
        is_mine: false,
        support_count: 2,
        supported_by_me: false,
        // #3517: citér-svar — kompakt uddrag af r1 over eget svar.
        quoted: {
          id: `${post.id}-r1`,
          removed: false,
          excerpt: "Great initiative. My vote went to race replays, the finale deserves it.",
          author: FORUM_AUTHOR_PETE,
        },
      },
      {
        id: `${post.id}-r3`,
        seq: 3,
        created_at: "2026-08-06T07:45:00Z",
        body: "Whatever the original comment said, I second it.",
        author: FORUM_AUTHOR_E2E,
        is_mine: true,
        support_count: 0,
        supported_by_me: false,
        // #3517: citat af et siden slettet svar — lækker ALDRIG indhold.
        quoted: { id: `${post.id}-removed`, removed: true },
      },
    ] : [],
    poll: post.has_poll ? {
      total_votes: 23,
      my_option_id: null,
      options: [
        { id: "opt-1", idx: 0, label: "Race replays", votes: 11 },
        { id: "opt-2", idx: 1, label: "Team chemistry", votes: 7 },
        { id: "opt-3", idx: 2, label: "Historical stats hub", votes: 5 },
      ],
    } : null,
  };
}

// #1146: seed til saesonmatrixen (GET /api/races/selection/season). Formen er
// endpoint-kontrakten fra tests/e2e/1146-season-matrix.spec.js. Loebsnavne og
// dag/dato-fordelingen spejler den rigtige S3 D1-aabningsuge (28/8-31/8, maalt
// 27/8: to loebsdage pr. dato, fem paa 31/8, Giro-hviledag paa dag 10), saa
// preview viser samme kolonne-taethed og lane-overlap som prod ville.
const MATRIX_ABILITIES = (over = {}) => Object.fromEntries(
  ["climbing", "time_trial", "sprint", "punch", "endurance", "cobblestone", "acceleration",
    "recovery", "tactics", "positioning", "flat", "tempo", "durability", "aggression", "descending"]
    .map((k) => [k, over[k] ?? 58]),
);
const SEASON_MATRIX_SEED = {
  enabled: true,
  season: { id: "season-preview-3", number: 3 },
  ownPoolId: 1,
  readOnly: false,
  races: [
    { id: "smx-giro", name: "Giro della Penisola", raceClass: "GiroVuelta", stages: 18, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 1, gameDayEnd: 11, restGameDays: [10], sizeMin: 8, sizeMax: 8,
      demandVector: { climbing: 0.5, tempo: 0.3, recovery: 0.2 } },
    { id: "smx-tsa", name: "Tour of South Australia", raceClass: "OtherWorldTourA", stages: 6, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 1, gameDayEnd: 6, restGameDays: [], sizeMin: 7, sizeMax: 7,
      demandVector: { sprint: 0.5, flat: 0.5 } },
    { id: "smx-open", name: "De Openingsklassieker", raceClass: "OtherWorldTourC", stages: 1, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 1, gameDayEnd: 1, restGameDays: [], sizeMin: 6, sizeMax: 6,
      demandVector: { sprint: 0.7, positioning: 0.3 } },
    { id: "smx-ocean", name: "Ocean Road Classic", raceClass: "OtherWorldTourC", stages: 1, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 3, gameDayEnd: 3, restGameDays: [], sizeMin: 6, sizeMax: 6,
      demandVector: { cobblestone: 0.6, punch: 0.4 } },
    { id: "smx-harel", name: "Klassieker van Harelbeke", raceClass: "OtherWorldTourB", stages: 1, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 10, gameDayEnd: 10, restGameDays: [], sizeMin: 6, sizeMax: 6,
      demandVector: { punch: 0.8, climbing: 0.2 } },
  ],
  riders: [
    { id: "smx-r1", name: "Seungho Hong", primaryType: "gc", secondaryType: null, abilities: MATRIX_ABILITIES({ climbing: 74, recovery: 70 }), injured: false },
    { id: "smx-r2", name: "Lei Wu", primaryType: "gc", secondaryType: null, abilities: MATRIX_ABILITIES({ sprint: 66, flat: 68 }), injured: false },
    { id: "smx-r3", name: "Jack Marsh", primaryType: "climber", secondaryType: null, abilities: MATRIX_ABILITIES({ climbing: 71 }), injured: false },
    { id: "smx-r4", name: "Tao Han", primaryType: "tt", secondaryType: null, abilities: MATRIX_ABILITIES({ time_trial: 76, punch: 63 }), injured: false },
    { id: "smx-r5", name: "Mathis Dumas", primaryType: "brostensrytter", secondaryType: null, abilities: MATRIX_ABILITIES({ cobblestone: 75, punch: 66 }), injured: false },
    { id: "smx-r6", name: "Pieter Vermeulen", primaryType: "rouleur", secondaryType: null, abilities: MATRIX_ABILITIES({ tempo: 69, flat: 67 }), injured: false },
  ],
  entries: [
    { raceId: "smx-giro", riderId: "smx-r1", raceRole: "captain" },
    { raceId: "smx-giro", riderId: "smx-r5", raceRole: "helper" },
    { raceId: "smx-tsa", riderId: "smx-r2", raceRole: "captain" },
    { raceId: "smx-tsa", riderId: "smx-r6", raceRole: "helper" },
    { raceId: "smx-ocean", riderId: "smx-r4", raceRole: "free_role" },
  ],
  // #5301: ét afmeldt loeb i seeden, formet som prod-sagen (Discord 16/9,
  // egomadsen): et fler-dages loeb holdet har trukket sig fra, hvis BEVAREDE
  // opstilling (#4306) stadig ligger i `entries` ovenfor. Uden feltet her ville
  // preview vise praecis den bug fixet fjerner — r2/r6 laast ude af de
  // overlappende endagsloeb (smx-open dag 1, smx-ocean dag 3) af et loeb de
  // ikke stiller op i.
  withdrawnRaceIds: ["smx-tsa"],
  dayDates: [
    { gameDay: 1, date: "2026-08-28" }, { gameDay: 2, date: "2026-08-28" },
    { gameDay: 3, date: "2026-08-29" }, { gameDay: 4, date: "2026-08-29" },
    { gameDay: 5, date: "2026-08-30" }, { gameDay: 6, date: "2026-08-30" },
    { gameDay: 7, date: "2026-08-31" }, { gameDay: 8, date: "2026-08-31" },
    { gameDay: 9, date: "2026-08-31" }, { gameDay: 10, date: "2026-08-31" },
    { gameDay: 11, date: "2026-08-31" },
  ],
};

// `search` er valgfri (default "") så eksisterende kaldesteder — Playwright-
// fixtures og de øvrige preview-ruter — er uændrede. Kun ruter der faktisk
// filtrerer server-side (feedback-indbakken) læser den.
export function apiResponse(pathname, search = "") {
  const rankingQuery = new URLSearchParams(search);
  // #9499: flyt-dialogen spærrer, hvis løbene ikke kan hentes; standard er ingen løb at miste.
  if (pathname.endsWith("/move-race-impact")) return { locked: null, minRiders: 6, races: [] };
  if (pathname.endsWith("/api/rankings/honours")) return { data: SEED_SEASON_HONOURS };
  if (pathname.endsWith("/api/rankings/global")) {
    const teamId = rankingQuery.get("team_id");
    return { data: teamId ? SEED_GLOBAL_RANK.filter(row => row.team_id === teamId) : SEED_GLOBAL_RANK };
  }
  if (pathname.endsWith("/api/rankings/riders")) {
    let rows = SEED_RIDER_RANKINGS.filter(row => row.season_id === rankingQuery.get("season_id"));
    const riderIds = rankingQuery.get("rider_ids")?.split(",");
    if (riderIds) rows = rows.filter(row => riderIds.includes(row.rider_id));
    if (rankingQuery.get("top") === "5") rows = [...rows].sort((a, b) => Number(b.points) - Number(a.points)).slice(0, 5);
    return { data: rows };
  }
  // #5631: ungdomsstillingen (spor Y7 #5647). ?squad= påkrævet, ?pool= valgfri.
  if (pathname.endsWith("/api/rankings/youth/standings")) {
    const pool = rankingQuery.get("pool");
    return {
      data: SEED_YOUTH_STANDINGS.filter(row => row.squad === rankingQuery.get("squad")
        && (!pool || String(row.league_division_id) === pool)),
    };
  }
  if (pathname.endsWith("/api/rankings/standings")) {
    return { data: SEED_TEAM_STANDINGS_EXT.filter(row => row.season_id === rankingQuery.get("season_id")) };
  }
  if (pathname.endsWith("/api/rankings/race-points")) {
    let rows = SEED_TEAM_RACE_POINTS_MV;
    const seasonId = rankingQuery.get("season_id");
    const raceIds = rankingQuery.get("race_ids")?.split(",");
    if (seasonId) rows = rows.filter(row => row.season_id === seasonId);
    if (raceIds) rows = rows.filter(row => raceIds.includes(row.race_id));
    return { data: rows.map(({ team_id, race_id, race_points }) => ({ team_id, race_id, race_points })) };
  }
  if (pathname.endsWith("/api/rankings/race-count")) {
    return { count: SEED_TEAM_RACE_POINTS_MV.filter(row => row.team_id === rankingQuery.get("team_id")).length };
  }
  // #7535: planlaegningssiden (/planning/workbench) faar sit eget saesonseed; alt andet er uaendret.
  if (pathname.endsWith("/api/races/selection/season")) return isWorkbenchPreview() ? PLANNING_SEASON_SEED : SEASON_MATRIX_SEED;

  // Før de generiske endsWith-grene: managerprofilen bærer et id i pathen.
  const managerMatch = pathname.match(/\/api\/managers\/([^/]+)$/);
  if (managerMatch) return managerProfile(decodeURIComponent(managerMatch[1]));

  // #4118/#3451: nav-prik-kilden — samme FORUM_POSTS-seed som listen/detaljen
  // nedenfor, så preview/e2e viser den ÆGTE afledte tilstand i stedet for en
  // uafhængig hardkodet boolean der kan drifte fra listens is_unread-felter.
  if (pathname.endsWith("/api/forum/unread-status")) {
    // #5013: daempede kategorier taeller ikke med i nav-prikken.
    return { has_unread: forumPostsWithMutes().some((p) => p.is_unread) };
  }
  // #5013: spillerens abonnement pr. kategori.
  if (pathname.endsWith("/api/forum/category-mutes")) return forumCategoryMutes();
  // #5011: navnene autocomplete og den klikbare rendering slår op i.
  if (pathname.endsWith("/api/forum/mentionable-managers")) {
    return { managers: MENTIONABLE_MANAGERS };
  }
  // #3199: forum-liste + tråd-detalje.
  const forumPostMatch = pathname.match(/\/api\/forum\/posts\/([^/]+)$/);
  if (forumPostMatch) return forumPostDetail(decodeURIComponent(forumPostMatch[1]));
  if (pathname.endsWith("/api/forum/posts")) {
    const category = new URLSearchParams(search).get("category");
    const visible = forumPostsWithMutes().filter((p) => !category || p.category === category);
    return {
      pinned: visible.filter((p) => p.is_pinned),
      items: visible.filter((p) => !p.is_pinned),
      next_cursor: null,
      limit: 25,
    };
  }

  if (pathname.endsWith("/api/board/status")) {
    // #4519: en aktiv, forhandlet 1-årsplan (negotiation_status='completed')
    // med et bredt request_options-sæt, så board-request-preview-flowet
    // (BoardRequestPanel) kan klikkes igennem og skærmbilledes i preview —
    // uden dette faldt siden altid tilbage til baseline-fasen (plans: alle
    // null), hvor request-panelet aldrig renderer noget at klikke på.
    return {
      is_baseline_phase: false,
      setup_next_plan_type: null,
      plans: {
        "5yr": null,
        "3yr": null,
        "1yr": {
          board: {
            id: "board-preview-1yr",
            team_id: TEST_TEAM.id,
            plan_type: "1yr",
            focus: "star_signing",
            satisfaction: 62,
            budget_modifier: 1.10,
            negotiation_status: "completed",
            current_goals: "[]",
            seasons_completed: 0,
            cumulative_stage_wins: 0,
            cumulative_gc_wins: 0,
            plan_start_season_number: 1,
            renew_locked: false,
            renew_lock_code: null,
          },
          plan_duration: 1,
          seasons_remaining: 1,
          seasons_completed: 0,
          plan_progress_pct: 40,
          cumulative_stats: {},
          snapshots: [],
          satisfaction_events: [],
          is_expired: false,
          outlook: null,
          request_status: { active_season_number: 1, used_this_season: false, latest_request: null, supported: true },
          request_options: [
            { type: "lower_results_pressure", label_key: "requestDefs.lower_results_pressure.label", description_key: "requestDefs.lower_results_pressure.description", tradeoff_preview_key: "requestDefs.lower_results_pressure.tradeoffPreview", disabled: false, disabled_reason: null, disabled_reason_key: null, disabled_reason_params: {} },
            { type: "more_youth_focus", label_key: "requestDefs.more_youth_focus.label", description_key: "requestDefs.more_youth_focus.description", tradeoff_preview_key: "requestDefs.more_youth_focus.tradeoffPreview", disabled: false, disabled_reason: null, disabled_reason_key: null, disabled_reason_params: {} },
            { type: "more_results_focus", label_key: "requestDefs.more_results_focus.label", description_key: "requestDefs.more_results_focus.description", tradeoff_preview_key: "requestDefs.more_results_focus.tradeoffPreview", disabled: true, disabled_reason: null, disabled_reason_key: "requestReason.majorPivotUsed", disabled_reason_params: {} },
            { type: "ease_identity_requirements", label_key: "requestDefs.ease_identity_requirements.label", description_key: "requestDefs.ease_identity_requirements.description", tradeoff_preview_key: "requestDefs.ease_identity_requirements.tradeoffPreview", disabled: false, disabled_reason: null, disabled_reason_key: null, disabled_reason_params: {} },
          ],
          satisfaction_progress: null,
          passive_modifier: null,
          bonus_offer_progress: null,
        },
      },
      team: TEST_TEAM,
      riders: RIDERS.filter(rider => rider.team_id === TEST_TEAM.id),
      standing: null,
      identity_profile: null,
      auto_accept: null,
      active_loans_count: 0,
      team_members: [],
      active_consequences: [],
      bonus_offer: null,
      team_dna: null,
      dna_suggestions: [],
    };
  }

  // #3621: payloaden matcher nu computeFinanceForecast's faktiske felter. Den
  // gamle mock brugte navne endpointet aldrig har returneret (sponsor_income,
  // salary_cost, prize_estimate), så FinanceForecastCard rendrede en tom
  // pladsholder i hver række og faldt tilbage til sponsorDetail.fallback.
  // Prognose-kortet kunne altså slet ikke gennemklikkes på preview.
  // Tallene er sammenhængende med preview-holdet: division 2 (upkeep
  // 140.000), ingen lån, og samme kontrakt som /api/sponsor/contract nedenfor
  // (Vesna Robotics, garanteret base 180.000, start sæson 2). Preview-sæsonen
  // er nr. 1, så prognosen gælder sæson 2, og næste sæsons sponsor er her den
  // samme som den nuværende.
  if (pathname.endsWith("/api/me/finance-forecast")) {
    // #3899 (regnskabsopstilling): payloaden matcher nu computeFinanceForecast's
    // udvidede felter — sponsor split i base/variabel, præmie som interval
    // (prize_low/prize_high), staff/faciliteter aggregeret, og et lønsystem-
    // skifte fra sæson 3 (season 3-lønsystemet). seasonsAhead-param bygger en
    // rullende multi-sæson-serie ligesom den ægte route, så horisont-vælgeren
    // + multi-sæson-tabellens interval-kolonne kan ses på preview (#3721).
    const seasonsAhead = Math.max(
      1,
      Math.min(5, Number.parseInt(new URLSearchParams(search).get("seasonsAhead") ?? "1", 10) || 1)
    );
    const currentSeasonNumber = 1; // preview-sæsonen
    let balance = 500000;
    const forecasts = [];
    for (let i = 0; i < seasonsAhead; i++) {
      const seasonNumber = currentSeasonNumber + 1 + i;
      const usesProductionS3 = seasonNumber >= 3;
      // #3989: sæson 3+ prissættes efter rytterens nuværende leverance, og hele
      // populationen genberegnes ved cutover. Demo-truppen her bliver (bevidst)
      // en smule billigere end status quo, så preview-fladen viser BEGGE grene.
      const projectedSalary = usesProductionS3 ? -152000 - i * 4000 : -180000;
      const sponsorBase = 180000;
      const sponsorVariable = seasonNumber === 2 ? 0 : 12000 * i; // kontrakt dækker sæson 2-3, variabel derefter
      const projectedSponsor = sponsorBase + sponsorVariable;
      const prizePoint = 210000 + i * 6000;
      const prizeLow = Math.round(prizePoint * 0.8);
      const prizeHigh = Math.round(prizePoint * 1.2);
      // #3986: divisions-upkeep og stab/faciliteter er to adskilte linjer.
      const divisionUpkeep = -140000;
      const staffFacilities = -24910;
      const projectedNet = projectedSponsor + prizePoint + projectedSalary + divisionUpkeep + staffFacilities;
      const startingBalance = balance;
      const endingBalance = startingBalance + projectedNet;
      balance = endingBalance;

      forecasts.push({
        projected_sponsor: projectedSponsor,
        projected_sponsor_base: sponsorBase,
        projected_sponsor_variable: sponsorVariable,
        projected_prize: prizePoint,
        prize_low: prizeLow,
        prize_high: prizeHigh,
        projected_salary: projectedSalary,
        projected_loan_interest: 0,
        projected_upkeep: divisionUpkeep,
        projected_facility_upkeep: 0,
        projected_staff_salary: staffFacilities,
        projected_staff_facilities: staffFacilities,
        projected_academy_drift: 0,
        projected_net: projectedNet,
        confidence_low: projectedNet - (prizePoint - prizeLow),
        confidence_high: projectedNet + (prizeHigh - prizePoint),
        risk_tier: projectedNet >= 50000 ? "green" : projectedNet >= -50000 ? "yellow" : "red",
        warnings: [],
        season_number: seasonNumber,
        is_estimate: i > 0,
        estimate_basis: i === 0 ? "actual_state" : "rolling_status_quo",
        starting_balance: startingBalance,
        ending_balance: endingBalance,
        inputs: {
          sponsor_base: sponsorBase,
          sponsor_variable: sponsorVariable,
          sponsor_mode: seasonNumber <= 3 ? "contract" : "variable",
          sponsor_gross: projectedSponsor,
          sponsor_breakdown: {
            mode: seasonNumber <= 3 ? "contract" : "variable",
            season_number: seasonNumber,
            base: sponsorBase,
            variable: sponsorVariable,
            gross_sponsor: projectedSponsor,
            capped: false,
            per_race_day_rate: 450,
            sponsor_name: "Vesna Robotics",
          },
          board_modifier: 1.0,
          pullout_factor: 1.0,
          prize_basis: "rolling_avg",
          salary_basis: usesProductionS3 ? "contracts" : "status_quo",
          current_season_number: currentSeasonNumber + i,
          target_season_number: seasonNumber,
        },
      });
    }

    const tierOrder = { green: 0, yellow: 1, red: 2 };
    const worstRiskTier = forecasts.reduce(
      (worst, f) => (tierOrder[f.risk_tier] > tierOrder[worst] ? f.risk_tier : worst),
      "green"
    );

    return {
      ...forecasts[0],
      forecasts,
      summary: {
        from_season: forecasts[0].season_number,
        to_season: forecasts[forecasts.length - 1].season_number,
        total_net: forecasts.reduce((sum, f) => sum + f.projected_net, 0),
        ending_balance: forecasts[forecasts.length - 1].ending_balance,
        worst_risk_tier: worstRiskTier,
      },
    };
  }

  // #4011 — sæsonskifte-afregningen (Finance-siden, sektion "C"). Fem
  // synteriske ryttere (uafhængige af RIDERS/TEST_TEAM — kun brugt her, så
  // andre specs der stoler på RIDERS' facon forbliver upåvirkede) med en
  // current_production_value der giver samme ×2,2-billede som den ejer-
  // godkendte måling 20/8 (#3989/#3645: medianholdets S3-løn ≈ 2,2× dagens
  // frosne kontraktløn) — så preview-fladen viser PRÆCIS den historie
  // designet blev godkendt til, ikke en tilfældig demo-økonomi.
  //
  // REVISION 20/8 (read-only kode-revision): payload'en matcher nu den
  // rettede backend-facon — se backend/lib/seasonSwitchPreview.js's filhoved
  // for den fulde begrundelse. Sponsor er ÉT kombineret S2-felt
  // (sponsor_season_start) + en separat løbende-bonus-bucket
  // (sponsor_in_season_bonus); løn-trinnet er en RIGTIG charge; facility/
  // staff er to felter; lånerente er 0 her fordi preview-holdet (ligesom
  // /api/finance/loans-mocken nedenfor) ikke har aktive lån.
  if (pathname.endsWith("/api/finance/season-switch-preview")) {
    const SALARY_RATE_PRODUCTION = 0.35;
    const seasonSwitchRiders = [
      { id: "ss-r1", firstname: "Ada", lastname: "Pedersen", salary: 42000, current_production_value: 264600 },
      { id: "ss-r2", firstname: "Lucas", lastname: "Berg", salary: 38000, current_production_value: 239400 },
      { id: "ss-r3", firstname: "Mateo", lastname: "Rossi", salary: 51000, current_production_value: 321300 },
      { id: "ss-r4", firstname: "Sven", lastname: "Karlsson", salary: 29000, current_production_value: 182700 },
      { id: "ss-r5", firstname: "Théo", lastname: "Girard", salary: 33000, current_production_value: 207900 },
    ];
    const riderRows = seasonSwitchRiders.map((r) => {
      const s3 = Math.max(1, Math.round(r.current_production_value * SALARY_RATE_PRODUCTION));
      return {
        id: r.id,
        firstname: r.firstname,
        lastname: r.lastname,
        contract_salary: r.salary,
        s3_salary_projection: s3,
        delta: s3 - r.salary,
      };
    });
    const totalContract = riderRows.reduce((sum, r) => sum + r.contract_salary, 0);
    const totalProjection = riderRows.reduce((sum, r) => sum + r.s3_salary_projection, 0);

    const s3Mapped = {
      sponsor_base: 180000,
      sponsor_variable: 0,
      prize_low: 172200,
      prize_high: 260400,
      salary: -totalProjection,
      loan_interest: 0, // ingen aktive lån i preview-holdet (samme facit som /api/finance/loans nedenfor)
      upkeep: -140000,
      facility_upkeep: -9000,
      staff_salary: -15910,
      academy_drift: 0,
    };
    s3Mapped.net = s3Mapped.sponsor_base + s3Mapped.sponsor_variable + 210000 + s3Mapped.salary
      + s3Mapped.loan_interest + s3Mapped.upkeep + s3Mapped.facility_upkeep + s3Mapped.staff_salary + s3Mapped.academy_drift;

    // Følger den FAKTISKE processTeamSeasonPayroll-rækkefølge (se
    // simulateSeasonStartCash i backend/lib/seasonStartCash.ts): sponsor →
    // lånerente → løn → akademi → upkeep → facilitets-upkeep → staff-løn.
    const startingBalance = TEST_TEAM.balance;
    const steps = [];
    let running = startingBalance;
    steps.push({ key: "books_close", amount: null, balance_after: running });
    const applyStep = (key, amount, extra) => {
      running += amount;
      steps.push({ key, amount, balance_after: running, ...extra });
    };
    applyStep("sponsor", s3Mapped.sponsor_base + s3Mapped.sponsor_variable, { base: s3Mapped.sponsor_base, variable: s3Mapped.sponsor_variable });
    if (s3Mapped.loan_interest !== 0) applyStep("loan_interest", s3Mapped.loan_interest);
    applyStep("salary", s3Mapped.salary);
    if (s3Mapped.academy_drift !== 0) applyStep("academy_drift", s3Mapped.academy_drift);
    if (s3Mapped.upkeep !== 0) applyStep("upkeep", s3Mapped.upkeep);
    if (s3Mapped.facility_upkeep !== 0) applyStep("facility_upkeep", s3Mapped.facility_upkeep);
    if (s3Mapped.staff_salary !== 0) applyStep("staff_salary", s3Mapped.staff_salary);
    steps.push({ key: "start_s3", amount: null, balance_after: running });

    return {
      season: { current_number: ACTIVE_SEASON.number, next_number: ACTIVE_SEASON.number + 1 },
      s2: {
        // #4011 REVISION 20/8: ÉT kombineret realiseret sponsor-beløb (base +
        // rang/point-performance-bonus, som det faktisk blev krediteret) —
        // aldrig sammenlignet 1:1 med S3's rene `sponsor_base`.
        sponsor_season_start: 200000,
        // Løbsdags-/resultat-/mål-/underskriftsbonusser — en HELT ANDEN
        // strøm end S3's "variable" (rang/point-performance-bonus).
        sponsor_in_season_bonus: 6000,
        prize: 34000,
        upkeep: 0, // #1678: sæson 1 udskyder upkeep til efter første løb
        facility_upkeep: 0,
        staff_salary: 0,
        academy_drift: 0,
        division_adjustment: 0,
        // #4025: bogført ved sæsonens start; holdet har siden købt én rytter.
        salary_booked: -160000,
        salary_is_booked: true,
        net_to_date: 200000 + 6000 + 34000 - 160000,
        salary: -totalContract,
        salary_is_contract: true,
      },
      s3: s3Mapped,
      settlement: {
        transition_at: "2026-12-26T16:00:00.000Z",
        starting_balance: startingBalance,
        ending_balance: running,
        complete: true,
        steps,
      },
      riders: {
        rows: riderRows,
        summary: {
          rider_count: riderRows.length,
          total_contract_salary: totalContract,
          total_s3_salary_projection: totalProjection,
          total_delta: totalProjection - totalContract,
        },
      },
    };
  }

  if (pathname.endsWith("/api/finance/loans")) {
    return {
      loans: [],
      // Samme form som GET /api/finance/loans: max_principal har gebyret med.
      configs: [
        { division: 2, loan_type: "short", origination_fee_pct: 0.03, interest_rate_pct: 0.1, seasons: 1, debt_ceiling: 900000, max_principal: 873786, max_fee: 26214, max_total_debt: 900000 },
        { division: 2, loan_type: "long", origination_fee_pct: 0.05, interest_rate_pct: 0.08, seasons: 3, debt_ceiling: 900000, max_principal: 857143, max_fee: 42857, max_total_debt: 900000 },
      ],
      debt_ceiling: 900000,
      total_debt: 0,
    };
  }

  // Finance → Sponsor-fanen (SponsorFinanceSummary) og Sponsorer-siden.
  // "results"-arketypen med BEGGE bonusklausuler + et loft, og 3 løbsdage
  // (> 2 = trigger "Vis alle N løb"), så ejer-gennemklik viser ALLE elementer:
  // fast base, flere løbsdags-rækker, bonus-split (kombineret win+podium-
  // transaktion demonstrerer den proportionale opdeling), loft-linjen og
  // den fulde bund-forklaring.
  if (pathname.endsWith("/api/sponsor/contract")) {
    const contract = {
      id: "sponsor-preview-1",
      team_id: TEST_TEAM.id,
      sponsor_name: "Vesna Robotics",
      guaranteed_base: 180000,
      per_race_day_rate: 450,
      length_seasons: 2,
      start_season: 2,
      expires_after_season: 3,
      status: "active",
      variant: "results",
      bonus_clauses: [
        { type: "stage_win", amount: 8000 },
        { type: "podium", amount: 3500 },
        { type: "results_cap", amount: 50000 },
      ],
      results_bonus_paid: 15000,
      created_at: "2026-07-01T08:00:00.000Z",
    };
    return {
      contract,
      earnings: { base: 180000, signing: 5000, raceDays: 3150, results: 15000, objective: 0, total: 203150 },
      season: {
        number: 2,
        transactions: [
          { id: "tx-base", type: "sponsor", amount: 180000, description: "Sponsor season base", metadata: null, createdAt: "2026-07-01T08:00:00.000Z", raceId: null, raceName: null },
          { id: "tx-signing", type: "sponsor_signing_bonus", amount: 5000, description: "Sponsor — signing bonus (Vesna Robotics)", metadata: { code: "tx.sponsor.signingBonus", params: { sponsorName: "Vesna Robotics" } }, createdAt: "2026-07-01T08:00:01.000Z", raceId: null, raceName: null },
          { id: "tx-rd-1", type: "sponsor_race_day", amount: 1350, description: "Sponsor — race-day income", metadata: null, createdAt: "2026-07-10T18:00:00.000Z", raceId: "wp-1", raceName: "Tour de Preview" },
          { id: "tx-rd-2", type: "sponsor_race_day", amount: 1350, description: "Sponsor — race-day income", metadata: null, createdAt: "2026-07-20T18:00:00.000Z", raceId: "wp-2", raceName: "Giro di Preview" },
          { id: "tx-rd-3", type: "sponsor_race_day", amount: 450, description: "Sponsor — race-day income", metadata: null, createdAt: "2026-07-25T18:00:00.000Z", raceId: "wp-3", raceName: "Omloop Preview" },
          { id: "tx-bonus-1", type: "sponsor_result_bonus", amount: 11500, description: "Sponsor — result bonus (1 wins, 1 podiums)", metadata: { code: "tx.sponsor.resultBonus", params: { wins: 1, podiums: 1 } }, createdAt: "2026-07-25T18:05:00.000Z", raceId: "wp-3", raceName: "Omloop Preview" },
          { id: "tx-bonus-2", type: "sponsor_result_bonus", amount: 3500, description: "Sponsor — result bonus (0 wins, 1 podiums)", metadata: { code: "tx.sponsor.resultBonus", params: { wins: 0, podiums: 1 } }, createdAt: "2026-07-20T18:05:00.000Z", raceId: "wp-2", raceName: "Giro di Preview" },
        ],
      },
    };
  }

  // #3200 (DM v1): Beskeder-fanen skal kunne aabnes paa preview uden en
  // backend. Tom liste er den rigtige default her — de seedede samtaler bor i
  // e2e-fixturens installMessagesMocks, saa preview ikke faar paahittet post
  // fra managere der ikke findes.
  if (pathname.endsWith("/api/messages/conversations")) return { conversations: [] };
  if (pathname.endsWith("/api/messages/unread-count")) {
    return { unreadConversations: 0, unreadMessages: 0, hasUnread: false };
  }

  if (pathname.endsWith("/api/inbox/pending")) {
    return {
      transfer_offers: [],
      swap_offers: [],
      counts: { transfer_offers: 0, swap_offers: 0, total: 0 },
    };
  }

  // #2400: teamets egen transferhistorik (TeamTransferHistoryTab). Skal ligge
  // FØR de generiske /api/transfers*-grene nedenfor (disjunkt sti, men holder
  // rækkefølgen eksplicit robust hvis stien ændrer sig).
  if (pathname.match(/\/api\/teams\/[^/]+\/transfer-history$/)) return SEED_TRANSFER_HISTORY;
  // #5257: den globale handelsliste ("Alle handler"-fanen). Filtrene håndteres
  // her, ikke bare ignoreret — ellers ville et screenshot af et sat filter vise
  // den ufiltrerede liste og se ud som om filtret ikke virker.
  if (pathname.endsWith("/api/transfers/feed")) {
    const params = new URLSearchParams(search);
    const type = params.get("type");
    const division = params.get("division");
    const team = params.get("team");
    const limit = Number.parseInt(params.get("limit") ?? "25", 10) || 25;
    const offset = Number.parseInt(params.get("offset") ?? "0", 10) || 0;
    const matches = SEED_TRADE_FEED.filter((ev) => {
      if (type && ev.type !== type) return false;
      if (division && ![ev.from_team?.division, ev.to_team?.division].includes(Number(division))) return false;
      if (team && ![ev.from_team?.id, ev.to_team?.id].includes(team)) return false;
      return true;
    });
    return {
      events: matches.slice(offset, offset + limit),
      limit,
      offset,
      has_more: matches.length > offset + limit,
    };
  }
  if (pathname.endsWith("/api/online-count")) return { count: 1 };
  // Visnings-kontakterne: alle off her (Playwright deler denne fil). En spec
  // tænder en kontakt med sin egen route på /api/display-flags; preview-deployet
  // overstyrer i installPreviewMock.js. #6853: rating-kontakten er fjernet.
  if (pathname.endsWith("/api/display-flags")) return {};
  if (pathname.endsWith("/api/notifications")) return [];
  // #2884: skal ligge FØR /api/auctions — endsWith("/api/auctions") ville ellers
  // ikke fange den, men rækkefølgen holder de to adskilte hvis stien ændrer sig.
  // Spejler prod-vinduet (08-24) så sluttidspunkt-vælgeren kan testes på preview.
  if (pathname.endsWith("/api/auctions/window")) {
    return {
      weekday_open_hour: 8, weekday_close_hour: 24,
      weekend_open_hour: 8, weekend_close_hour: 24,
      min_hours: 1, max_hours: 48, timezone: "Europe/Copenhagen",
    };
  }
  if (pathname.endsWith("/api/auctions")) return previewAuctionRows(AUCTIONS);
  if (pathname.endsWith("/api/transfers")) return [];
  if (pathname.endsWith("/api/transfers/my-offers")) {
    return { sent: [], received: [], archivedSent: [], archivedReceived: [] };
  }
  // #3492: byttetilbud har samme arkiv-form som transfertilbud ovenfor.
  if (pathname.endsWith("/api/transfers/swaps")) {
    return { sent: [], received: [], archivedSent: [], archivedReceived: [] };
  }
  // NB: i preview-interceptoren (installPreviewMock) fanges /api/me/onboarding-
  // progress + /api/training/me af #2819-blokken FØR denne linje, så onboarding-
  // kortet har rigtige trin og /training har en roster at vise touren på. Denne
  // tomme variant rammes kun af Playwright-fixtures, hvor kortet bevidst forbliver
  // skjult så dashboard-snapshots ikke ændrer sig (samme lagdeling som scouting
  // nedenfor). Formen her er historisk og læses ikke af nogen komponent.
  if (pathname.endsWith("/api/me/onboarding-progress")) {
    return { steps: [], completed_steps: [], completion_pct: 0 };
  }
  // #9238: push slaaet til i preview, saa den samlede Notifikationer-side kan
  // ses. Noeglen er en offentlig dummy-VAPID-noegle (ikke en hemmelighed).
  if (pathname.endsWith("/api/push/config") || pathname.endsWith("/api/push/prefs")) {
    return {
      enabled: true,
      publicKey: PREVIEW_PUSH_PUBLIC_KEY,
      categories: { auctions: true, watchlist: false, transfers: true, deadlines: true, races: true, academy: false, board: false },
      quietHours: true,
      timezone: "Europe/Copenhagen",
    };
  }
  if (pathname.endsWith("/api/push/subscriptions") || pathname.endsWith("/api/push/test")) return { ok: true };
  if (pathname.endsWith("/api/me/email-prefs")) {
    return { prefs: { welcome: true, day1: true, race_digest: true, winback: true } };
  }
  // Fake sequential placeholder ID (not a secret; Discord client IDs are public) so the preview shows the connected DM-settings state.
  if (pathname.endsWith("/api/me/discord-status")) return { discord_id: "123456789012345678", dm_enabled: true, dm_prefs: { board_update: false }, bot_configured: true }; // gitleaks:allow
  // #4201: assistentens tilstand. Preview viser opt_in-tilstanden, saa kontakten
  // paa Profil-siden er synlig uden at noget flippes i prod (den staar proactive).
  if (pathname.endsWith("/api/me/assistant-settings")) {
    return {
      mode: "opt_in", late_fill_hours: 24, autopick_enabled: true,
      // #4983: paamindelsens kontakt er ALTID synlig (ikke gated paa opt_in).
      selection_reminder_enabled: true, selection_reminder_window_hours: 36,
    };
  }
  // #4983: paamindelsen foer udtagelsesfristen. Preview viser INGEN markering
  // som default, saa de oevrige skaermbilleder i korpuset er uaendrede — de to
  // tilstande (gul/roed) mockes pr. capture-script (4983-*.shots.mjs), samme
  // lagdeling som #3521's badge-tal.
  if (pathname.endsWith("/api/me/selection-reminder")) {
    return { enabled: true, tone: "none", count: 0, races: [], window_hours: 36, urgent_hours: 24 };
  }
  // #3102 etape 3: verdens-kataloget bor i Resultat-hubbens Arkiv-fane nu.
  // Returnerede før en tom liste med forkert shape ({pool, summary} forventes)
  // → fladen så død ud på preview. Lille men ægte pulje, så ejer-gennemklik
  // viser klasse-summering + filter + tabellen.
  if (pathname.endsWith("/api/race-pool")) {
    return {
      pool: [
        { id: "wp-1", name: "Tour de Preview", race_class: "TourFrance", race_type: "stage_race", stages: 3 },
        { id: "wp-2", name: "Giro di Preview", race_class: "GiroVuelta", race_type: "stage_race", stages: 3 },
        { id: "wp-3", name: "Omloop Preview", race_class: "ProSeries", race_type: "single", stages: 1 },
        { id: "wp-4", name: "Critérium Preview", race_class: "ProSeries", race_type: "single", stages: 1 },
        { id: "wp-5", name: "Klassiker Preview", race_class: "Class1", race_type: "single", stages: 1 },
      ],
      summary: {
        TourFrance: { count: 1, raceDays: 3 },
        GiroVuelta: { count: 1, raceDays: 3 },
        ProSeries: { count: 2, raceDays: 2 },
        Class1: { count: 1, raceDays: 1 },
      },
    };
  }
  // Race-hub (#prelive-harness, A2): board-aggregat + strategi-flade.
  // S6 (#1835): read-only "andre divisioner"-browse. Tjekkes FØR distribution (mere
  // specifik path) — selvom endsWith ikke ville krydse, holder rækkefølgen den tydelig.
  // #4102: ?season_number=2 → "next season" (SeasonPicker), samme match-mønster
  // som forum-kategori-filteret ovenfor.
  if (pathname.endsWith("/api/races/calendar")) {
    const seasonNumber = new URLSearchParams(search).get("season_number");
    return seasonNumber === String(SEED_CALENDAR_S2.season.number) ? SEED_CALENDAR_S2 : SEED_CALENDAR;
  }
  if (pathname.endsWith("/api/races/distribution/browse")) return isWorkbenchPreview() ? planningBrowseSeed() : SEED_BROWSE; // #8419 Startlister
  if (pathname.endsWith("/api/races/distribution")) return isWorkbenchPreview() ? { ...SEED_DISTRIBUTION, seasonLoadByRider: PLANNING_SEASON_LOAD, externalBindings: PLANNING_EXTERNAL_BINDINGS } : SEED_DISTRIBUTION; // #7535
  if (pathname.endsWith("/api/races/strategy")) return SEED_STRATEGY;
  // S5: udtagelses-panel (RaceSelectionPanel + HunterExplainer). /api/races/:id/selection.
  if (/\/api\/races\/[^/]+\/selection$/.test(pathname)) {
    const planning = isWorkbenchPreview() ? planningSelectionSeed(pathname.split("/").slice(-2)[0]) : null; // #7535
    return planning ?? SEED_SELECTION;
  }
  // #6993: race-done-1's loebslog + historie (etapesidens "How it unfolded" og vejret).
  // Kun det loeb; andre loeb har ingen log i preview, som foer.
  if (/\/api\/races\/race-done-1\/timeline$/.test(pathname) && new URLSearchParams(search).get("stage") === "1") {
    const { story, ...timeline } = SEED_STAGE_TIMELINE_RACE_DONE_1;
    return new URLSearchParams(search).get("story") === "1" ? { ...timeline, story } : timeline;
  }
  // #4632: loebsdagens intention (RaceIntentionPanel). /api/races/:id/stage-roles.
  // Svaret vaelges paa loebets id saa preview kan vise ALLE tre tilstande —
  // femtrins-skalaen, endagsloebet og flaget OFF (tre trin) — se
  // SEED_STAGE_ROLES_BY_RACE. Ukendt id falder tilbage til etapeloebet.
  const stageRolesMatch = pathname.match(/\/api\/races\/([^/]+)\/stage-roles$/);
  if (stageRolesMatch) {
    const raceId = decodeURIComponent(stageRolesMatch[1]);
    return SEED_STAGE_ROLES_BY_RACE[raceId] ?? SEED_STAGE_ROLES;
  }
  // NB: i preview-interceptoren (installPreviewMock) fanges /api/scouting/me af
  // scoutingMock.js FØR denne blok (med scoutSystemEnabled: true, så Scouting-
  // centralen kan klikkes igennem). Denne variant — uden flag — rammes kun af
  // Playwright-fixtures (fixtures.js kalder apiResponse direkte), hvor centralen
  // bevidst forbliver gated så nav-snapshots ikke ændrer sig.
  if (pathname.endsWith("/api/scouting/me")) {
    // BEVIDST uden scoutSystemEnabled her (jf. kommentaren ovenfor): live preview
    // får flaget fra scoutingMock.js; fixtures forbliver gated (nav-snapshots).
    return { slots: { total: 3, used: 0, remaining: 3 }, maxLevel: 3, levels: {}, teamId: TEST_TEAM.id };
  }
  // #2644 del 2: Scouting-centralens state — spejder, aktive/afsluttede opgaver,
  // kapacitet, jobConfig (priser/varigheder til MissionForm). Tom kø som default;
  // dækker targeting-valg-kortenes visning + form-submit-flow i preview.
  if (pathname.endsWith("/api/scouting/central")) {
    return {
      scout: { overall: 40, roleSkills: { evaluation: 40, reach: 40 }, isDefault: true },
      active: [],
      completed: [],
      capacity: 1,
      jobConfig: { targetEtaMinutes: 30, targetCostPerLevel: 1000, missionDays: 2, missionCost: 6000 },
    };
  }

  if (pathname.endsWith("/api/academy/visibility")) return { visible: SEED_ACADEMY.enabled === true };
  if (pathname.endsWith("/api/academy/me")) return previewPotentialEstimateEnabled() ? previewAcademy(SEED_ACADEMY) : SEED_ACADEMY; // #8523
  if (pathname.endsWith("/api/academy/pnl")) return SEED_ACADEMY_PNL;

  // #2466 "How your team did" — resultat-push for holdets seneste finaliserede
  // løb. Afledt af seed-løbet race-done-2 (Giro di Preview): Ada Pedersen nr. 2 i
  // GC + etapesejr på etape 1. recap-rækkerne er seedets stage-2-rækker 1:1, så
  // buildRaceRecap fortæller det samme i preview som i prod (soloWin + teamWon +
  // abandon/notableCrash fra SEED_RACE_INCIDENTS).
  if (pathname.endsWith("/api/dashboard/my-latest-result")) {
    const finalRows = SEED_RACE_RESULTS.filter(
      (r) => r.race_id === "race-done-2" && r.stage_number === 2
    );
    // #2886: sæson-historik + akkumulerede totaler. Afledt af seedet (ikke
    // hardkodet), så preview og prod svarer på samme regnestykke: point/præmie
    // = SUM over ALLE holdets rækker i løbet, best_rank = bedste rytter-rang i
    // gc/stage. Seedet har kun to gennemførte løb, så "Vis alle N"-knappen
    // (>5 tidligere løb) ses først i prod. Det viste løb filtreres fra, præcis
    // som backend gør.
    const seasonRaces = SEED_RACES
      .filter((ra) => ra.status === "completed")
      .map((ra) => {
        const mine = SEED_RACE_RESULTS.filter(
          (r) => r.race_id === ra.id && r.team_id === TEST_TEAM.id
        );
        const ranked = mine
          .filter((r) => r.rider_id && r.rank != null && ["gc", "stage"].includes(r.result_type))
          .map((r) => r.rank);
        return {
          race_id: ra.id,
          name: ra.name,
          race_type: ra.race_type,
          stages: ra.stages,
          best_rank: ranked.length ? Math.min(...ranked) : null,
          points: mine.reduce((s, r) => s + (r.points_earned || 0), 0),
          prize_money: mine.reduce((s, r) => s + (r.prize_money || 0), 0),
        };
      })
      .filter((r) => r.points > 0 || r.prize_money > 0);
    return {
      // seen:false — #2593 (del 2): matcher det ægte endpoints kontrakt (server-side
      // seen-flag i samme payload). false lader preview'ens "Nyt"-badge vises som
      // forventet ved gennemklik; POST /seen rammer den generiske "ok:true"-mock.
      race: { id: "race-done-2", name: "Giro di Preview", race_type: "stage_race", stages: 2, last_import: "2026-06-30T15:00:00.000Z", seen: false },
      placements: [
        { rider_id: RIDERS[0].id, firstname: "Ada", lastname: "Pedersen", rider_name: "Ada Pedersen", nationality_code: "dk", rank: 2, finish_time: "+0:22", points_earned: 40 },
      ],
      stage_wins: 1,
      totals: { points: 80, prize_money: 194000 },
      // #4697/#4698 — samme form som buildPrizeBreakdown/buildSponsorPayoutLine
      // (backend/lib/myTeamLatestResult.js), håndkomponeret så preview kan vise
      // fold-ud-sammensætningen uden at duplikere backend-beregningen her.
      // Grupperne summer til totals.prize_money (60000 + 120000 + 14000).
      prize_breakdown: {
        prize_total: 194000,
        points_total: 80,
        stages: [
          { stage_number: 1, amount: 60000, points: 40, riders: [{ rider_id: RIDERS[0].id, rider_name: "Ada Pedersen", rank: 1, amount: 60000 }] },
        ],
        classifications: [
          { classification: "gc", amount: 120000, points: 40, riders: [{ rider_id: RIDERS[0].id, rider_name: "Ada Pedersen", rank: 2, amount: 120000 }] },
        ],
        team_bonus: { amount: 14000, points: 0 },
      },
      sponsor_payout: {
        total: 6000,
        items: [
          { type: "sponsor_race_day", amount: 4500 },
          { type: "sponsor_result_bonus", amount: 1500 },
        ],
      },
      history: seasonRaces.filter((r) => r.race_id !== "race-done-2"),
      season_totals: {
        points: seasonRaces.reduce((s, r) => s + r.points, 0),
        prize_money: seasonRaces.reduce((s, r) => s + r.prize_money, 0),
        races: seasonRaces.length,
      },
      recap: {
        results: finalRows,
        incidents: SEED_RACE_INCIDENTS.filter((i) => i.race_id === "race-done-2"),
      },
    };
  }

  // S5 Season Planner: statisk board til read-only smoke (mutationer i preview går
  // gennem den stateful plannerMock, ikke her).
  if (pathname.endsWith("/api/peak-plans/board")) return previewPlannerBoard();

  // #2100 Udvikling-fane: registreret kurve + fuzzy loft-projektion. Projektion-ruten
  // tjekkes FØR /development (endsWith er disjunkt, men rækkefølgen holder intentionen klar).
  if (pathname.endsWith("/development-projection")) {
    if (previewPotentialEstimateEnabled()) return previewProjection(pathname.match(/\/api\/riders\/([^/]+)\//)?.[1], SEED_PROJECTION);
    return SEED_PROJECTION;
  }
  if (pathname.endsWith("/development")) return SEED_DEVELOPMENT;

  // #3708: rytterens egen historik (RiderHistoryTab, "History (Players)").
  // Uden denne faldt fladen tilbage til den generiske {} nedenfor → tom
  // historik på preview/e2e, selvom no_sale-filtreringen og AI-fallback'en
  // netop skal bevises her. Statisk fixture (samme mønster som SEED_DEVELOPMENT
  // ovenfor) — ikke id-filtreret, ægte backend filtrerer på rider_id.
  if (pathname.endsWith("/history") && /\/api\/riders\/[^/]+\/history$/.test(pathname)) return SEED_RIDER_HISTORY;

  // #3334: Scouting-fanens rapport — provenance (navngiven scout + tier) +
  // loft-bånd. Tjekkes FØR /scouting (disjunkt endsWith, samme mønster som
  // projection/development ovenfor).
  //
  // #3667: rapporten var id-blind og gav SEED_SCOUTING_REPORT (own: true, fuldt
  // bånd) for ENHVER rytter — også rivaler. Det kunne ikke ses før rytter-id-
  // filteret i restRows blev rettet i samme PR, fordi hver /riders/<id> alligevel
  // landede på ens egen rytter. Nu hvor en rival faktisk kan naas, skal mocken
  // spejle #1543: en uscoutet fremmed rytter får { hidden: true } og INTET
  // potentiale — ellers ville en spec kunne bevise det modsatte af prod.
  if (pathname.endsWith("/scouting-report")) {
    const idMatch = pathname.match(/\/api\/riders\/([^/]+)\/scouting-report$/);
    const rider = idMatch ? RIDERS.find(r => r.id === decodeURIComponent(idMatch[1])) : null;
    if (previewPotentialEstimateEnabled()) return previewReport(idMatch?.[1], SEED_SCOUTING_REPORT, rider ? rider.team_id === TEST_TEAM.id : true);
    if (rider && rider.team_id !== TEST_TEAM.id) {
      return { hidden: true, level: 0, maxLevel: SEED_SCOUTING_REPORT.maxLevel, own: false };
    }
    return SEED_SCOUTING_REPORT;
  }

  // #2842 admin-feedback-indbakke. Uden en seed her ville fladen stå tom på
  // preview, og ejeren kunne ikke se den før den var live (det har bidt før).
  // Indholdet er OPDIGTET — ægte indsendelser er fritekst fra spillere og hører
  // ikke til i et committed seed.
  if (pathname.endsWith("/api/admin/feedback")) return feedbackInboxResponse(search);

  return {};
}

// Filtrerer på status/kategori som den ægte route gør, så preview-fladen ikke
// viser "Nye 1" ved siden af tre rækker.
function feedbackInboxResponse(search) {
  const params = new URLSearchParams(search || "");
  const status = params.get("status");
  const category = params.get("category");
  const items = SEED_FEEDBACK_INBOX.items.filter(
    (i) => (!status || i.status === status) && (!category || i.category === category)
  );
  return { ...SEED_FEEDBACK_INBOX, items };
}

// Bevidst kun ét "svaret"-eksempel, så både den ubesvarede og den besvarede
// tilstand er synlig i preview uden at man skal skifte filter.
const SEED_FEEDBACK_INBOX = {
  items: [
    {
      id: "fb-3", seq: 3, created_at: "2026-07-25T18:42:00.000Z",
      category: "bug", status: "new",
      message: "The transfer summary says cash payment positive means I receive money, but my balance went down after I accepted an offer. Either the label is backwards or the payment is.",
      page_path: "/transfers", viewport: "1440x900",
      reply_message: null, replied_at: null,
      user: { id: "u-3", username: "Bergfahrer", email: "bergfahrer@example.com" },
      team: { id: "team-3", name: "Alpenwerk Pro" },
    },
    {
      id: "fb-2", seq: 2, created_at: "2026-07-24T09:15:00.000Z",
      category: "idea", status: "in_progress",
      message: "Would love to be able to compare two riders side by side before bidding. Right now I have to open two tabs and flip between them during the auction.",
      page_path: "/auctions", viewport: "390x844",
      reply_message: null, replied_at: null,
      user: { id: "u-2", username: "Domestique", email: "domestique@example.com" },
      team: { id: "team-2", name: "Nordkap Cycling" },
    },
    {
      id: "fb-1", seq: 1, created_at: "2026-07-22T20:03:00.000Z",
      category: "feedback", status: "closed",
      message: "Really enjoying the season calendar. One thing: the race list does not make it obvious which races my riders are already entered in.",
      page_path: "/races", viewport: "1280x800",
      reply_message: "Good catch. Entered races now show a jersey marker in the race list, shipping with this week's patch.",
      replied_at: "2026-07-23T07:30:00.000Z",
      user: { id: "u-1", username: "Rouleur", email: "rouleur@example.com" },
      team: null,
    },
  ],
  next_cursor: null,
  limit: 25,
  counts: { new: 1, in_progress: 1, closed: 1, total: 3 },
};
