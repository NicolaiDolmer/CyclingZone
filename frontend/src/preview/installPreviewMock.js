// Letvægts window.fetch-interceptor til Vercel preview-deploys (VITE_PREVIEW_MOCK).
// Genbruger de delte matchers (samme datakilde som Playwright-fixtures). Ingen
// service worker, ingen ny dep. Mutationer → optimistisk OK. Realtime (WS) urørt.
//
// Interceptoren må ALDRIG kaste: enhver umatchet route eller fejl falder tilbage
// til den ægte fetch, så Vite-assets/HMR/WS stadig virker. Bag VITE_PREVIEW_MOCK-
// guarden i main.jsx ⇒ prod tree-shaker hele preview/-mappen væk.
import { parseTable, parseRpc, rpcResponse, wantsObject, restRows, restObject, apiResponse, mockProEnabled, setForumCategoryMuteMock } from "./mockHandlers.js";
import { clubMockRoute } from "./clubMock.js";
import { clubPreview } from "./club5087.ts";
import { plannerMockRoute } from "./plannerMock.js";
import { scoutingMockRoute } from "./scoutingMock.js";
import { previewEstimate, previewPotentialEstimateEnabled, previewScoutLevels, previewOwnRidersLearnOnly } from "./potentialEstimateMock.ts";
import { contractsBatchMockRoute } from "./contractsBatchMock.ts"; // #6855
import { previewLockedSalesPayload } from "./lockedSalesMock.ts"; // #6181
import { boardMeetingMockRoute } from "./boardMeetingMock.js";
import { betaAccessMockRoute, previewMidnightSettlementEnabled } from "./betaAccessMock.js"; // #5259, #9435
import { seasonChangePreviewRoute } from "./seasonChange9785PreviewMock.ts"; // #9785
import { spoilerShieldPreviewRoute } from "./spoilerShieldPreviewMock.ts"; // #8388
import { trainingProgramsMockRoute, previewSingleRaceDay, seedPreviewWeekBlocks, PREVIEW_TRAINING_PROGRAMS } from "./trainingProgramsMock.js"; // #4629, #9173
import { trainingGroupsMockRoute } from "../components/training/groups/trainingGroupsPreviewMock.ts"; // #6000
import { trainingFatigueRulesMockRoute } from "./trainingFatigueRulesMock.js"; // #4854
import { trainingPlanMockRoute } from "./trainingPlanPreviewMock.ts"; // #9173
import { withFatigueNowPreview } from "./fatigueNow7801PreviewMock.ts"; // #7801
import { withXpLinesPreview } from "./xpLinesPreviewMock.ts"; // #7947
import { trainingReceiptMock } from "./trainingReceiptMock.ts";
import { isWorkbenchPreview } from "./planningWorkbenchMock.ts"; // #7535
import { trainNowPreviewRoute, trainNowSelectionPreview, trainNowBoardPreview, trainNowSeasonPreview } from "../components/training/TrainNowPreviewMock.ts"; // #4847/#6139/#6383
import { raceStartBoardPreview, raceStartPreviewNotifications } from "./raceStartPreviewMock.ts"; // #6740
import { lockWarningPreviewActive, lockWarningSchedule, lockWarningStageRoles, lockWarningTeamOrders } from "./lockWarning7866PreviewMock.ts"; // #7866
import {
  TEST_USER, TEST_TEAM, SEED_ONBOARDING_PROGRESS, SEED_TRAINING, SEED_SCOUT_ESTIMATES,
  SEED_TEAM_ORDERS,
  SEED_TEAM_ORDERS_BY_RACE,
  ACTIVE_SEASON, SEED_TEAM_RACE_POINTS_MV,
} from "./seedData.js";
import { SEED_SURVEY } from "./surveyMock.js";
import { previewYouthSquadsPayload, previewYouthRiderRows } from "./youthSquadsMock.ts"; // #5519
import { previewSeatAnswer, previewSeatSquads, previewSeatState, previewYouthSeat } from "./youthSeatMock.ts"; // #8931
import { NPS_MIN_RACE_DAYS } from "../lib/npsGating.js";
import { buildMockSurveyResults } from "./surveyResultsMock.js"; // #4943
import { stagePlanPreviewActive, stagePlanPreviewTimeline, withStagePlanPreview } from "../components/race/StagePlanPreviewMock.ts"; // #7003
import { luxuryHelperPreviewActive, withLuxuryHelperSelection, withLuxuryHelperStageRoles, withSeasonRoles } from "./luxuryHelperPreviewMock.ts"; // #5982
import { film7861Profiles, film7861Results, film7861Timeline } from "./raceFilm7861PreviewMock.ts"; // #7861
import { longAttackPreviewActive, withLongAttackPreview, withOwnLateAttackPreview } from "./longAttack7884PreviewMock.ts"; // #8828
import { captainRulesPreviewActive } from "./captainRules5574PreviewMock.ts"; // #5574, #9895
import { breakawayRulesPreviewActive } from "./breakawayRules6912PreviewMock.ts"; // #6912
import { attackStory8045Profiles, attackStory8045Results, attackStory8045Timeline } from "./attackStory8045PreviewMock.ts"; // #8045
import { withSponsor7928Preview } from "./sponsorBoard7928PreviewMock.ts"; // #7928
import { teamLookPreviewRoute } from "./teamLook5115PreviewMock.ts"; // #5115
import { withRaceCancelled9205Preview } from "./raceCancelled9205PreviewMock.ts"; // #9205

// [epic #4592 del 3] "Tilmeld dig næste sæson" (#452) — statefuld in-memory
// toggle, samme princip som klubMock/plannerMock: POST flipper den, GET
// spejler den, så et før/efter-screenshot-par kan tages på ægte klik i
// stedet for to statiske payloads.
let previewSeasonSignupSignedUp = false;

// Læs Accept-headeren robust: init.headers kan være en Headers-instans, et plain
// objekt, eller helt fraværende (når input er et Request-objekt med egne headers).
function readAccept(input, init) {
  const h = init && init.headers;
  if (h) {
    if (typeof Headers !== "undefined" && h instanceof Headers) return h.get("accept") || "";
    if (typeof h.get === "function") return h.get("accept") || "";
    return h.accept || h.Accept || "";
  }
  // Fald tilbage til Request-objektets headers (fetch(new Request(url, {headers}))).
  if (input && typeof input !== "string" && input.headers && typeof input.headers.get === "function") {
    return input.headers.get("accept") || "";
  }
  return "";
}

// #4981 · indbakkens bud-aggregat. Bevidst KUN her og ikke i mockHandlers.js
// (samme lagdeling som NPS-bundbaren og onboarding-mocken nedenfor):
// Playwright-fixtures deler mockHandlers, og notifikations-rækker her ville
// flytte eksisterende snapshots. mockHandlers svarer [] for "notifications", så
// indbakken stod tom på preview og grupperingen kunne hverken ses eller klikkes
// igennem. To auktioner dækker begge tilstande:
//   auc-proxy-1 — fire autobud-hævninger, ingen tabt føring (ren bøtte).
//   auc-proxy-2 — nyeste er en hævning, men to ældre var reelle føringstab
//                 (blandet bøtte, så indbakkens "heraf N"-linje kan ses).
// Tal og navne er opdigtet preview-data, ikke prod-tal.
function proxyOutbidRow(id, auctionId, createdAt, { bidderName, riderName, amount }) {
  return {
    id,
    user_id: TEST_USER.id,
    type: "auction_proxy_outbid",
    // EN-fallback (player-facing copy er EN-først). Den viste tekst kommer fra
    // metadata-koderne nedenfor; fallbacken ses kun hvis en kode mangler.
    title: "Your auto-bid held the lead",
    message: `${bidderName} tried to outbid you on ${riderName}. Your auto-bid rose to ${amount.toLocaleString("en-US")} CZ$ to stay ahead.`,
    related_id: auctionId,
    is_read: false,
    created_at: createdAt,
    metadata: {
      titleCode: "notif.autoBidRaised.title",
      titleParams: {},
      messageCode: "notif.autoBidRaised.message",
      messageParams: { riderName, bidderName, amount },
    },
  };
}

// Samme form som backend/lib/transferNotifications.js'
// buildAuctionOutbidNotification: EN-fallback + {titleCode,messageCode}, saa den
// udfoldede liste er lokaliseret ligesom i prod og ikke viser dansk i et EN-UI.
function outbidRow(id, auctionId, createdAt, { bidderName, riderName, amount }) {
  return {
    id,
    user_id: TEST_USER.id,
    type: "auction_outbid",
    title: "You've been outbid!",
    message: `${bidderName} bid ${amount.toLocaleString("en-US")} CZ$ on ${riderName}`,
    related_id: auctionId,
    is_read: false,
    created_at: createdAt,
    metadata: {
      titleCode: "notif.transfer.auctionOutbid.title",
      titleParams: {},
      messageCode: "notif.transfer.bidReceived.message",
      messageParams: { bidderName, amount, riderName },
    },
  };
}

const PREVIEW_AUTOBID_NOTIFICATIONS = [
  proxyOutbidRow("prev-proxy-1-4", "auc-proxy-1", "2026-08-05T10:42:00.000Z", { bidderName: "Northwind Cycling", riderName: "Théo Journal", amount: 412000 }),
  proxyOutbidRow("prev-proxy-1-3", "auc-proxy-1", "2026-08-05T10:31:00.000Z", { bidderName: "Northwind Cycling", riderName: "Théo Journal", amount: 388000 }),
  proxyOutbidRow("prev-proxy-1-2", "auc-proxy-1", "2026-08-05T10:18:00.000Z", { bidderName: "Solera Continental", riderName: "Théo Journal", amount: 361000 }),
  proxyOutbidRow("prev-proxy-1-1", "auc-proxy-1", "2026-08-05T10:04:00.000Z", { bidderName: "Solera Continental", riderName: "Théo Journal", amount: 340000 }),
  proxyOutbidRow("prev-proxy-2-3", "auc-proxy-2", "2026-08-05T09:55:00.000Z", { bidderName: "Alpine Grit", riderName: "Mats Verhoeven", amount: 214000 }),
  outbidRow("prev-proxy-2-2", "auc-proxy-2", "2026-08-05T09:40:00.000Z", { bidderName: "Alpine Grit", riderName: "Mats Verhoeven", amount: 198000 }),
  outbidRow("prev-proxy-2-1", "auc-proxy-2", "2026-08-05T09:22:00.000Z", { bidderName: "Alpine Grit", riderName: "Mats Verhoeven", amount: 176000 }),
];

function jsonResponse(data, status = 200, extraHeaders = {}) {
  const count = Array.isArray(data) ? data.length : data ? 1 : 0;
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      // PostgREST-stil Content-Range så supabase-js' count-parsing ikke crasher.
      "content-range": `0-${Math.max(count - 1, 0)}/${count}`,
      ...extraHeaders,
    },
  });
}

// #5519: U23 team- og Junior team-siderne er ON på preview-deployet (ejeren
// skal kunne se dem før flaget flippes), men kan slås fra med ?youthSquads=off
// for et før/efter-par af menuen og Akademiets Coming soon-kort. Valget huskes i
// localStorage (cz_mock_youth_squads), så det overlever navigation.
function previewYouthSquadsEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("youthSquads");
    if (param === "on") localStorage.setItem("cz_mock_youth_squads", "1");
    if (param === "off") localStorage.setItem("cz_mock_youth_squads", "0");
    return localStorage.getItem("cz_mock_youth_squads") !== "0";
  } catch {
    return true;
  }
}

// #4226: ?noActiveSeason=on|off husker "ingen aktiv sæson"-varianten (se
// mockNoActiveSeason i mockHandlers.js) i localStorage, så den overlever navigation.
function applyNoActiveSeasonParam() {
  try {
    const param = new URLSearchParams(window.location.search).get("noActiveSeason");
    if (param === "on") localStorage.setItem("cz_mock_no_active_season", "1");
    if (param === "off") localStorage.removeItem("cz_mock_no_active_season");
  } catch {
    // localStorage utilgængelig — flaget forbliver ikke sat.
  }
}


// #9116: preview-mockens gemte filtre på "kontoen". Ligger i sessionStorage, så
// de overlever en genindlæsning ligesom en rigtig konto.
const PREVIEW_SAVED_FILTERS_KEY = "cz_mock_account_saved_filters";
function readPreviewSavedFilters() {
  try { return JSON.parse(sessionStorage.getItem(PREVIEW_SAVED_FILTERS_KEY) || "[]"); } catch { return []; }
}
function writePreviewSavedFilters(list) {
  try { sessionStorage.setItem(PREVIEW_SAVED_FILTERS_KEY, JSON.stringify(list)); } catch { /* kun preview */ }
}

export function installPreviewMock() {
  applyNoActiveSeasonParam();
  const realFetch = window.fetch.bind(window);

  const mockFetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const method = (
      (init && init.method) ||
      (typeof input !== "string" && input && input.method) ||
      "GET"
    ).toUpperCase();
    const accept = readAccept(input, init);

    try {
      const teamLook = teamLookPreviewRoute(url, method, init); // #5115: ?teamLook=on
      if (teamLook) return teamLook;
      if (method === "GET" || (method === "POST" && url.includes("/rest/v1/rpc/founder_public_list"))) {
        const club = clubPreview(window.location, url, wantsObject(accept));
        if (club !== undefined) return jsonResponse(club);
      }
      // Supabase Auth.
      if (/\/auth\/v1\/token/.test(url)) {
        return jsonResponse({
          access_token: "preview-token",
          token_type: "bearer",
          expires_in: 3600,
          refresh_token: "preview-refresh",
          user: TEST_USER,
        });
      }
      if (/\/auth\/v1\/user/.test(url)) return jsonResponse(TEST_USER);
      // Catch-all for øvrige Supabase-auth-kald (signup, logout, recover, …) så
      // de bliver inde i mocken — ellers falder fx sign-out igennem til ægte
      // fetch mod sentinel-URL'en og fejler i preview.
      if (/\/auth\/v1\//.test(url)) return jsonResponse({ message: "ok" });

      // #7855: med `?stagePlan=1` koerer preview-loebet paa den revision, hvor etapeplanen findes.
      // Seedet har ingen revision, saa boardet ellers aldrig kan ses paa et startet loeb.
      if (method === "GET" && stagePlanPreviewActive() && /\/rest\/v1\/races\?/.test(url) && /select=engine_rules_revision/.test(url)) {
        return jsonResponse({ engine_rules_revision: "s5_profiles_v3", stages_completed: 2 });
      }

      // #4997 · NPS-bundbaren. Gaten er "holdet har mindst NPS_MIN_RACE_DAYS
      // afsluttede løbsdage", læst som head+count på team_race_points_mv.
      // Det delte seed giver testholdet 2 løbsdage, så baren ville aldrig
      // kunne SES på preview. Bevidst KUN her og ikke i mockHandlers:
      // Playwright-fixtures deler den fil, og en synlig bundbar ville flytte
      // hvert eneste dashboard-snapshot (samme lagdeling som onboarding- og
      // taktik-mocken nedenfor). Ejeren skal kunne klikke baren igennem på
      // preview før den går live.
      if (/\/rest\/v1\/team_race_points_mv/.test(url) && /team_id=eq\./.test(url)) {
        const own = SEED_TEAM_RACE_POINTS_MV.filter((r) => r.team_id === TEST_TEAM.id);
        const rows = own.slice();
        while (rows.length < NPS_MIN_RACE_DAYS && own.length > 0) {
          rows.push({ ...own[0], race_id: `preview-nps-race-${rows.length}` });
        }
        return jsonResponse(rows);
      }

      // #4943 · Rolle-opslaget bag admin-fladens rute-guard. Bevidst KUN på
      // /admin/surveys-stien og kun her: mockHandlers' "users"-case deles med
      // Playwright-fixtures, og en global admin-rolle ville åbne admin-menuen
      // i hvert eneste visuelle snapshot (samme lagdeling som NPS-bundbaren
      // ovenfor). Guarden i selve siden er dermed stadig ægte — den svarer bare
      // "ja" på præcis den ene rute preview skal kunne vise.
      if (/\/rest\/v1\/users/.test(url) && method === "GET"
          && window.location.pathname.startsWith("/admin/surveys")) {
        const row = { id: TEST_USER.id, role: "admin", username: "Preview Admin", login_streak: 3 };
        return jsonResponse(wantsObject(accept) ? row : [row]);
      }

      // #4943 · SurveyInviteCard øverst på dashboardet (flyttet dertil ved
      // ejer-bestilling 8/9). Bevidst KUN her og ikke i mockHandlers.js (samme
      // lagdeling som NPS-bundbaren ovenfor): Playwright-fixtures deler
      // mockHandlers via frontend/tests/e2e/fixtures.js, og et synligt kort her
      // ville flytte de eksisterende dashboard-snapshots — 4943-survey.spec.js
      // styrer selv skema-tilstanden via installSurveyRoutes(). Skemaet svares
      // her som permanent "open" og uden completion, så ejeren altid kan se
      // kortet på preview.
      if (method === "GET" && /\/rest\/v1\/surveys/.test(url)) {
        return jsonResponse(wantsObject(accept) ? SEED_SURVEY : [SEED_SURVEY]);
      }
      if (method === "GET" && /\/rest\/v1\/survey_completions/.test(url)) {
        return jsonResponse(wantsObject(accept) ? null : []);
      }

      // #4981 · indbakkens bud-aggregat, se PREVIEW_AUTOBID_NOTIFICATIONS ovenfor.
      // Skal stå FØR den generiske REST-blok, som ellers svarer [] for tabellen.
      if (method === "GET" && /\/rest\/v1\/notifications/.test(url)) {
        // #6740: ?raceStart=injured|dns lægger de to nye beskeder øverst.
        const rows = [...raceStartPreviewNotifications(TEST_USER.id), ...PREVIEW_AUTOBID_NOTIFICATIONS];
        return jsonResponse(wantsObject(accept) ? rows[0] : rows);
      }

      // #5519: rytter-opslaget fra U23 team-/Junior team-siden. Svarer KUN når
      // opslaget gælder netop preview-ungdomsrytterne (youthSquadsMock.ts).
      if (method === "GET") {
        const youthRows = previewYouthRiderRows(url);
        if (youthRows) return jsonResponse(wantsObject(accept) ? youthRows[0] ?? null : youthRows);
      }

      // Supabase REST (PostgREST).
      if (/\/rest\/v1\//.test(url)) {
        if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
          // #2863: en RPC med seed-data svares FØR den generiske mutations-linje,
          // ellers ville enhver RPC-drevet flade stå tom på preview.
          const rpcName = parseRpc(url);
          if (rpcName === "get_team_result_history_page") return jsonResponse({ code: "PGRST202" }, 404);
          const rpcPayload = rpcResponse(rpcName);
          if (rpcPayload !== undefined) return jsonResponse(rpcPayload);
          // Optimistisk mutation: ét objekt eller tomt array afhængig af Prefer/Accept.
          return jsonResponse(wantsObject(accept) ? {} : []);
        }
        const table = parseTable(url);
        // #7866: ?lockWarning=1 lader etape 3 i race-live-1 laase om 28 min.
        if (table === "race_stage_schedule" && !wantsObject(accept) && lockWarningPreviewActive()) {
          return jsonResponse(lockWarningSchedule(restRows(table, url), url));
        }
        if (!wantsObject(accept)) {
          const filmRows = attackStory8045Results(url, restRows(table, url)) ?? attackStory8045Profiles(url, restRows(table, url)) // #8045 (?attackStoryStage=1)
            ?? film7861Results(url, restRows(table, url)) ?? film7861Profiles(url, restRows(table, url)); // #7861
          if (filmRows) return jsonResponse(filmRows);
        }
        return jsonResponse(wantsObject(accept) ? restObject(table, url) : restRows(table, url));
      }

      // Statefuld Klub-mock (#1441 A3): rout /api/club/* + /api/staff/* (#2450
      // personale-oversigt, samme mock-modul) FØR den generiske /api/-blok, så
      // køb/ansæt/fyr muterer in-memory-state og gennemklikket er ægte.
      if (/\/api\/(club|staff)\//.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = clubMockRoute(method, u.pathname, u.search, body);
        if (res) return jsonResponse(res.body, res.status);
      }

      // Statefuld Season Planner-mock (#1834-test-flow): rout /api/peak-plans* FØR
      // den generiske /api/-blok, så sæt/om-målret/fjern/auto-plan muterer state og
      // gennemklikket er ægte (samme mønster som clubMock).
      if (/\/api\/peak-plans/.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = plannerMockRoute(method, u.pathname, u.search, body);
        if (res) return jsonResponse(res.body, res.status);
      }

      // #4557 (S-M2c): statefuld aarsmoede-mock — rout /api/board/room +
      // /api/board/meeting* FØR den generiske /api-blok, saa fokus-skift og
      // underskrift muterer in-memory-state (samme moenster som clubMock).
      if (/\/api\/board\/(room|meeting)/.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = boardMeetingMockRoute(method, u.pathname, body);
        if (res) return jsonResponse(res.body, res.status);
      }

      if (method === "POST" && /\/api\/scouting\/sort-riders$/.test(url)) {
        const { riderIds, page, pageSize, direction } = JSON.parse(init.body);
        const scored = riderIds.map((id) => [id, previewEstimate(id, SEED_SCOUT_ESTIMATES[id]).potentialView]);
        scored.sort(([a, av], [b, bv]) => {
          if (av.hidden !== bv.hidden) return av.hidden ? 1 : -1;
          return (av.hidden ? 0 : (direction === "asc" ? av.value - bv.value : bv.value - av.value)) || a.localeCompare(b);
        });
        const from = (page - 1) * pageSize;
        return jsonResponse({ ids: scored.slice(from, from + pageSize).map(([id]) => id), count: scored.length });
      }

      // #2454: potentiale-estimaterne. Preview faldt før igennem til den
      // generiske /api-blok og fik `{ ok: true }` på denne POST, så hver
      // potentiale-celle stod tom — inklusive de ti flader landing 1 lægger om.
      // Samme seed som Playwright-fixturen bruger, så de to mocks ikke kan vise
      // hver sit. Skal stå FØR scouting-central-routeren, som ellers ville
      // returnere null for pathen og lade den falde videre.
      if (method === "POST" && /\/api\/scouting\/estimates$/.test(url)) {
        let ids = [];
        if (init && init.body) { try { ids = JSON.parse(init.body).riderIds ?? []; } catch { ids = []; } }
        const estimates = {};
        for (const id of ids) {
          if (previewPotentialEstimateEnabled()) estimates[id] = previewEstimate(id, SEED_SCOUT_ESTIMATES[id]);
          else if (SEED_SCOUT_ESTIMATES[id]) estimates[id] = SEED_SCOUT_ESTIMATES[id];
        }
        return jsonResponse({ teamId: TEST_TEAM.id, maxLevel: 3, estimates });
      }


      // #6181: saelgers laaste salg (tomt som standard; ?lockedSales=on viser to).
      if (method === "GET" && /\/api\/me\/locked-sales$/.test(url)) return jsonResponse(previewLockedSalesPayload());

      // #6855: Kontrakter-fanens quote + batch-forlængelse.
      if (/\/api\/riders\/extend-contracts/.test(url)) {
        let body = null;
        if (init && typeof init.body === "string") { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = contractsBatchMockRoute(method, new URL(url, window.location.origin).pathname, body);
        if (res) return jsonResponse(res.body, res.status);
      }

      // Statefuld Scouting-central-mock (#2244/#2644): rout /api/scouting/* +
      // POST /api/riders/names FØR de generiske /api-blokke, så start/annullér
      // muterer state og gennemklikket er ægte. Returnerer null for uhåndterede
      // paths → falder videre som før.
      if (/\/api\/(scouting\/|riders\/names)/.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = scoutingMockRoute(method, u.pathname, body);
        // #9065: tændt estimat-visning henter niveauet her, som i prod.
        if (res && method === "GET" && u.pathname.endsWith("/api/scouting/me") && previewPotentialEstimateEnabled()) {
          return jsonResponse({ ...res.body, ownRidersLearnOnly: previewOwnRidersLearnOnly(), levels: { ...previewScoutLevels(SEED_SCOUT_ESTIMATES), ...res.body.levels } }, res.status);
        }
        if (res) return jsonResponse(res.body, res.status);
      }

      // #2819: onboarding-kortet + trænings-fladen. Rout FØR den generiske /api-
      // blok, så preview viser den ÆGTE onboarding-respons (4 trin, "Show me how"
      // klikbar) og en rigtig trænings-roster at hænge tour-ankrene på. Bevidst
      // KUN her og ikke i mockHandlers: Playwright-fixtures deler den fil, og et
      // synligt onboarding-kort ville flytte dashboard-snapshots (samme lagdeling
      // som scouting-mocken ovenfor).
      if (method === "GET" && /\/api\/me\/onboarding-progress$/.test(url)) {
        return jsonResponse(SEED_ONBOARDING_PROGRESS);
      }
      if (method === "GET" && /\/api\/training\/me$/.test(url)) {
        seedPreviewWeekBlocks(SEED_TRAINING); // #9173
        const receipt = trainingReceiptMock(SEED_TRAINING, new URLSearchParams(window.location.search).get("receipt"));
        if (receipt) return jsonResponse(receipt);
        // #4629: ?raceDays=1 fjerner dayClose, så Program-gitteret kan ses som
        // med training_tick_per_race_day off (kun "Hele dagen").
        if (previewSingleRaceDay()) {
          const { dayClose: _dayClose, ...singleDay } = SEED_TRAINING;
          return jsonResponse(singleDay);
        }
        // #9435: ?midnight=1 svarer som backenden med afregning kl. 24 (ventetallet 24).
        if (previewMidnightSettlementEnabled() && SEED_TRAINING.dayClose) {
          return jsonResponse({ ...SEED_TRAINING, dayClose: { ...SEED_TRAINING.dayClose, opensAtHour: 24 } });
        }
        return jsonResponse(SEED_TRAINING);
      }
      // #4629: Program-fanen (katalog, tildeling, celle-rettelse), statefuld.
      if (/\/api\/training\/programs/.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = trainingProgramsMockRoute(method, u.pathname, body, SEED_TRAINING);
        if (res) return jsonResponse(res.body, res.status);
      }
      // #6000: traeningsgrupper (beta), statefuld. ?groups=off = Plan-fanen foer #6000.
      if (/\/api\/training\/groups/.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = trainingGroupsMockRoute(method, u.pathname, body, SEED_TRAINING, PREVIEW_TRAINING_PROGRAMS);
        if (res) return jsonResponse(res.body, res.status);
      }
      // #4847: "Train now" (preview-override af stadie-flaget; ?trainNow=off|locked).
      if (/\/api\/training\/train-now$/.test(url)) {
        const res = trainNowPreviewRoute(method);
        if (res) return jsonResponse(res.body, res.status);
      }
      // #4854/#5620: traethedsgraensen (beta), statefuld.
      if (/\/api\/training\/fatigue-rules/.test(url)) {
        const u = new URL(url, window.location.origin);
        let body = null;
        if (method !== "GET" && init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = trainingFatigueRulesMockRoute(method, u.pathname, body);
        if (res) return jsonResponse(res.body, res.status);
      }
      // #9173: rytterens faste valg, statefuldt som i spillet (før svarede preview ok uden at gemme).
      if (method !== "GET" && /\/api\/training\/[^/?]+\/?$/.test(url)) {
        let body = null;
        if (init && init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
        const res = trainingPlanMockRoute(method, new URL(url, window.location.origin).pathname, body, SEED_TRAINING);
        if (res) return jsonResponse(res.body, res.status);
      }

      // #4030/#4246 · taktik-ordre-kortet (TacticsCard). BEVIDST kun her og
      // ikke i mockHandlers.js (samme lagdeling som onboarding-mocken ovenfor):
      // Playwright-fixtures deler mockHandlers, og kortet er dev/preview-gated,
      // saa et svar dér ville flytte eksisterende race-snapshots.
      //
      // Kortet er ejerens eneste vej til at SE kaeden foer v4-flippet, jf.
      // "ejeren skal kunne teste paa preview"-reglen.
      // #4613: svaret vaelges paa loebets id, saa Taktik-fanen kan ses i alle
      // fire tilstande (kommende, midt i afviklingen, endagsloeb, afsluttet).
      // Ukendt id falder tilbage til etapeloebet midt i afviklingen.
      const teamOrdersMatch = url.match(/\/api\/races\/([^/?]+)\/team-orders(?:\?|$)/);
      if (method === "GET" && teamOrdersMatch) {
        const raceId = decodeURIComponent(teamOrdersMatch[1]);
        const body = SEED_TEAM_ORDERS_BY_RACE[raceId] ?? SEED_TEAM_ORDERS;
        const planned = stagePlanPreviewActive() ? withStagePlanPreview(body) : body; // #7003: ?stagePlan=1
        const attacks = planned !== body && longAttackPreviewActive() ? withLongAttackPreview(planned, raceId) : planned; // #8828: ?longAttack=1
        const breakaway = breakawayRulesPreviewActive() ? { ...attacks, breakaway_hold_6912: true } : attacks; // #6912: ?breakawayRules=1
        const late = planned !== body ? withOwnLateAttackPreview(breakaway, raceId) : breakaway; // #7884: ?ownLateAttack=1
        const orders = captainRulesPreviewActive() ? { ...late, helper_if_captain_dropped_5574: true, captain_bunch_sprint_9895: true } : late; // ?captainRules=1
        return jsonResponse(lockWarningPreviewActive() ? lockWarningTeamOrders(orders, raceId) : orders); // #7866: ?lockWarning=1
      }
      if (method === "GET" && stagePlanPreviewActive() && /\/api\/races\/race-live-1\/timeline\?stage=2(?:&|$)/.test(url)) {
        return jsonResponse(stagePlanPreviewTimeline()); // #7003
      }
      // #7861: etape 2 i race-live-1 har en rigtig løbshistorie, så løbsfilmen kan ses.
      const film7861 = method === "GET" ? (attackStory8045Timeline(url) ?? film7861Timeline(url)) : null; // #8045 foerst (?attackStoryStage=1)
      if (film7861) return jsonResponse(film7861);
      if (method === "PUT" && /\/api\/races\/[^/]+\/team-orders\/[0-9]+$/.test(url)) {
        return jsonResponse({ ok: true });
      }
      // Navnene paa kortets ryttere kommer fra scoutingMock's /api/riders/names.

      // [epic #4592 del 3] "Tilmeld dig næste sæson" (#452) — dashboard-kortet.
      // Bevidst KUN her og ikke i mockHandlers.js (samme lagdeling som
      // onboarding-/dev-transition-mocken lige ovenfor): Playwright-fixtures
      // deler mockHandlers via frontend/tests/e2e/fixtures.js, og et synligt
      // kort her ville flytte de eksisterende dashboard-snapshots. `enabled:
      // true, eligible: true` er et BEVIDST preview-override af den ægte
      // fail-safe off-default (season_signup_enabled i app_config er 'off' i
      // prod), så ejeren kan se og gennemklikke kortet på preview FØR flaget
      // nogensinde flippes (docs' "ejeren skal kunne teste på preview"-regel).
      // #5519: se previewYouthSquadsEnabled ovenfor. Kun her (ikke i
      // mockHandlers.js), så Playwright-snapshots beholder dagens visning.
      if (method === "GET" && /\/api\/display-flags$/.test(url)) {
        return jsonResponse({
          youth_squad_pages: previewYouthSquadsEnabled(), // #5519
        });
      }
      // #5519: trup-sidernes rytter-id'er. 409 når kontakten er slået fra med
      // ?youthSquads=off, præcis som serveren svarer med flaget slukket.
      if (method === "GET" && /\/api\/youth-squads$/.test(url)) {
        const seatState = previewSeatState(window.location.search, localStorage); // #8931
        return previewYouthSquadsEnabled()
          ? jsonResponse(seatState ? previewSeatSquads(seatState) : previewYouthSquadsPayload())
          : jsonResponse({ error: "youth_squad_pages_disabled" }, 409);
      }
      // #8931: fanen "Deltag". Slukket, medmindre ?youthSeat=<tilstand> er valgt.
      const youthSeat = url.match(/\/api\/youth-seat(?:\/(u23|junior)|\?squad=(u23|junior))/);
      if (youthSeat) {
        const state = previewSeatState(window.location.search, localStorage);
        const squad = youthSeat[1] || youthSeat[2];
        if (method !== "GET") return state ? jsonResponse(previewSeatAnswer(squad, method, state)) : jsonResponse({ error: "youth_join_closed" }, 409);
        return jsonResponse(state ? { available: true, ...previewYouthSeat(squad, state) } : { available: false });
      }
      if (method === "GET" && /\/api\/season\/signup-status$/.test(url)) {
        return jsonResponse({
          enabled: true,
          // Forbliver true efter signup: server-siden nulstiller aldrig
          // eligible ved tilmelding (kun signed_up ændrer sig) — kortets
          // bekræftelses-tilstand skal kunne SES efter klik, ikke forsvinde.
          eligible: true,
          parked: false,
          signed_up: previewSeasonSignupSignedUp,
          next_season_number: ACTIVE_SEASON.number + 1,
        });
      }
      if (method === "POST" && /\/api\/season\/signup$/.test(url)) {
        previewSeasonSignupSignedUp = true;
        return jsonResponse({
          ok: true,
          signed_up: true,
          next_season_signup_at: new Date().toISOString(),
          next_season_number: ACTIVE_SEASON.number + 1,
        });
      }

      // #9116 · Gemte filtre på kontoen, i hukommelsen (samme regler som
      // backenden: Pro til at gemme/flytte, loft 10, unikke navne).
      if (/\/api\/me\/saved-filters(\/|$)/.test(url)) {
        let previewSavedFilters = readPreviewSavedFilters();
        const list = previewSavedFilters;
        if (method === "GET") return jsonResponse({ available: true, filters: list });
        if (method === "DELETE") {
          const id = decodeURIComponent(url.split("/api/me/saved-filters/")[1] || "");
          const before = list.length;
          previewSavedFilters = list.filter((f) => f.id !== id);
          writePreviewSavedFilters(previewSavedFilters);
          return jsonResponse({ ok: true, deleted: previewSavedFilters.length < before });
        }
        if (method === "POST") {
          if (!mockProEnabled()) return jsonResponse({ error: "Pro required", errorCode: "pro_required" }, 403);
          const body = JSON.parse(String(init?.body || "{}"));
          const add = (name, filters, clientId) => {
            if (clientId && list.some((f) => f.client_id === clientId)) return "already";
            if (previewSavedFilters.some((f) => f.name.toLowerCase() === name.toLowerCase())) return "duplicate_name";
            if (previewSavedFilters.length >= 10) return "over_limit";
            const item = { id: `00000000-0000-4000-8000-${String(Date.now() + previewSavedFilters.length).slice(-12).padStart(12, "0")}`, name, filters, client_id: clientId ?? null, created_at: new Date().toISOString() };
            previewSavedFilters = [item, ...previewSavedFilters];
            writePreviewSavedFilters(previewSavedFilters);
            return item;
          };
          if (/\/import$/.test(url)) {
            const results = (body.items || []).map((it) => {
              const r = add(String(it.name || "").trim(), it.filters || {}, it.client_id);
              return { client_id: it.client_id, status: typeof r === "string" ? r : "imported" };
            });
            return jsonResponse({ ok: true, results });
          }
          const r = add(String(body.name || "").trim(), body.filters || {}, null);
          if (r === "duplicate_name") return jsonResponse({ errorCode: "saved_filter_duplicate" }, 409);
          if (r === "over_limit") return jsonResponse({ errorCode: "saved_filters_limit" }, 422);
          return jsonResponse({ ok: true, item: r }, 201);
        }
      }

      // #4649 · Pro v1.1-ruter. Ny funktionalitet (ingen eksisterende preview/
      // e2e-forløb rammer disse paths), styret af SAMME cz_mock_pro-flag som
      // subscriptions-mocken ovenfor, så et skærmbillede af BEGGE tilstande
      // (Pro og fri) kan tages ved blot at sætte flaget før reload.
      if (method === "GET" && /\/api\/pro\/rider-history\//.test(url)) {
        if (!mockProEnabled()) {
          return jsonResponse({ error: "Pro required", errorCode: "pro_required" }, 403);
        }
        return jsonResponse({
          abilityCeiling: 99,
          seasons: [
            { season_number: 1, abilities: { climbing: 52, tempo: 55, punch: 48, sprint: 40, acceleration: 44, flat: 50, time_trial: 47, endurance: 58, durability: 53, recovery: 51, aggression: 45, tactics: 42, descending: 49, cobblestone: 38, positioning: 46 } },
            { season_number: 2, abilities: { climbing: 61, tempo: 60, punch: 53, sprint: 43, acceleration: 47, flat: 54, time_trial: 52, endurance: 63, durability: 57, recovery: 54, aggression: 47, tactics: 46, descending: 52, cobblestone: 40, positioning: 49 } },
            { season_number: 3, abilities: { climbing: 68, tempo: 64, punch: 57, sprint: 45, acceleration: 49, flat: 57, time_trial: 55, endurance: 67, durability: 60, recovery: 56, aggression: 48, tactics: 49, descending: 54, cobblestone: 41, positioning: 51 } },
          ],
        });
      }
      // Offentligt (uafhaengigt af cz_mock_pro) — samme seat-tal som RPC-listen ovenfor.
      if (method === "GET" && /\/api\/billing\/founder-seats$/.test(url)) {
        return jsonResponse({ taken: 2, cap: 50 });
      }

      // #4519: board-request-preview-mock — "nuværende plan → foreslået plan"
      // uden en rigtig backend, så BoardRequestPanel's Accept/Behold-flow kan
      // klikkes igennem og skærmbilledes i preview. Hardkodet outcome (samme
      // mønster som season/signup ovenfor) — ikke en genimplementering af
      // resolveBoardRequest, kun en troværdig demo-payload.
      if (method === "POST" && /\/api\/board\/request\/preview$/.test(url)) {
        let body = null;
        try { body = init && init.body ? JSON.parse(init.body) : null; } catch { body = null; }
        const requestType = body?.request_type || "more_youth_focus";
        const isYouth = requestType === "more_youth_focus";
        return jsonResponse({
          ok: true,
          request_result: {
            outcome: "approved",
            title: isYouth ? "The board embraces the youth pivot" : "The board reviews your request",
            request_label: isYouth ? "More youth focus" : requestType,
            request_label_key: `requestDefs.${requestType}.label`,
            summary: isYouth
              ? "The board agrees to shift the plan toward developing young talent."
              : "The board adjusts the plan.",
            tradeoff_summary: isYouth
              ? "The U25 identity goal becomes more central to the active plan."
              : "",
          },
          board_changes: {
            focus_before: "star_signing",
            focus_after: isYouth ? "youth_development" : "star_signing",
            goal_changes: isYouth
              ? [{
                kind: "replaced",
                before_label: "Sign at least 1 marquee star rider",
                after_label: "Give 2 U25 riders their debut this season",
              }]
              : [],
          },
        });
      }

      // #5013: abonnement pr. forum-kategori — den ENESTE ikke-GET-rute her
      // der skal flytte tilstand, saa til/fra faktisk kan klikkes igennem i
      // preview og e2e (ulaest-prikkerne afledes af valget i mockHandlers).
      if (method === "PUT" && /\/api\/forum\/category-mutes$/.test(url)) {
        let body = null;
        try { body = init && init.body ? JSON.parse(init.body) : null; } catch { body = null; }
        return jsonResponse(setForumCategoryMuteMock(body?.category, body?.muted));
      }

      // #4943 · Admin-fladen med spørgeskema-resultater. Rout FØR den generiske
      // /api-blok, som ellers ville svare {} og efterlade siden i sin
      // tomme tilstand.
      if (/\/api\/admin\/surveys\/[^/]+\/results/.test(url)) {
        const parsed = new URL(url, window.location.origin);
        return jsonResponse(buildMockSurveyResults(parsed.searchParams.get("segment")));
      }

      // #5259 · Beta-adgang (spiller + admin + stadie-tavlen). Statefuld, og
      // routet FØR den generiske /api-blok, som ellers ville svare {} på GET og
      // { ok: true } på POST — og så ville tavlen stå tom og opt-in-kortet
      // aldrig skifte tilstand ved et klik.
      {
        const betaResponse = betaAccessMockRoute(url, method, init) ?? seasonChangePreviewRoute(url, method) ?? spoilerShieldPreviewRoute(url, method, init); // #9785: ?seasonChange=on · #8388: ?spoilerShield=on
        if (betaResponse) return betaResponse;
      }

      // Express-API (/api/...).
      if (/\/api\//.test(url)) {
        if (method !== "GET") return jsonResponse({ ok: true });
        const parsed = new URL(url, window.location.origin);
        // #7535: planlaegningssiden har sit eget seed og foelger ikke Train now-/luksushjaelper-tilstandene.
        if (isWorkbenchPreview() && /\/api\/races\/(selection\/season|[^/]+\/selection)$/.test(parsed.pathname)) {
          return jsonResponse(apiResponse(parsed.pathname, parsed.search));
        }
        // #6139: udtagelsen foelger Train now-tilstanden (?trainNow=locked eller et tryk).
        if (/\/api\/races\/[^/]+\/selection$/.test(parsed.pathname)) {
          const selection = trainNowSelectionPreview(apiResponse(parsed.pathname, parsed.search));
          return jsonResponse(luxuryHelperPreviewActive() ? withLuxuryHelperSelection(selection) : selection); // #5982: ?luxuryHelper=1
        }
        // #6383: dagsboardet og saesonmatrixen foelger samme Train now-tilstand.
        if (parsed.pathname.endsWith("/api/races/distribution")) {
          // #6740: ?raceStart=injured|dns (skadet rytter / stillede ikke op).
          return jsonResponse(raceStartBoardPreview(trainNowBoardPreview(apiResponse(parsed.pathname, parsed.search))));
        }
        if (parsed.pathname.endsWith("/api/races/selection/season")) {
          const season = trainNowSeasonPreview(apiResponse(parsed.pathname, parsed.search));
          return jsonResponse(luxuryHelperPreviewActive() ? withSeasonRoles(season) : season); // #7239: ?luxuryHelper=1
        }
        // #5982: ?luxuryHelper=1 goer "rider-96" til luksushjaelper i etape-rollerne.
        if (luxuryHelperPreviewActive() && /\/api\/races\/[^/]+\/stage-roles$/.test(parsed.pathname)) {
          return jsonResponse(withLuxuryHelperStageRoles(apiResponse(parsed.pathname, parsed.search)));
        }
        // #7866: ?lockWarning=1 fjerner kaptajnen og etape 3's undtagelser i race-live-1.
        const stageRoles7866 = lockWarningPreviewActive() ? parsed.pathname.match(/\/api\/races\/([^/]+)\/stage-roles$/) : null;
        if (stageRoles7866) {
          return jsonResponse(lockWarningStageRoles(apiResponse(parsed.pathname, parsed.search), decodeURIComponent(stageRoles7866[1])));
        }
        return jsonResponse(apiResponse(parsed.pathname, parsed.search));
      }
    } catch (err) {
      // Aldrig kaste fra interceptoren — fald tilbage til ægte fetch.
      console.warn("[preview-mock] umatchet/fejlet request, falder tilbage:", url, err);
    }

    // Alt andet (Vite-assets, HMR, WebSocket-upgrades) → ægte fetch.
    return realFetch(input, init);
  };
  // #7801 rest-byg: ?fatigueNow=on|unknown viser fladerne med kontakten taendt (uden param: uaendret).
  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const method = ((init && init.method) || (typeof input !== "string" && input && input.method) || "GET").toUpperCase();
    // #7947: ?xp=1 viser evnelinjerne som "x / y XP" (opfundne tal).
    // #7928: ?sponsor7928=1 viser bestyrelsens tillæg på sponsorpengene (opfundne tal).
    // #9205: ?raceCancelled=1 viser et aflyst loeb i kalender, loebsside, ungdomsloeb og indbakke.
    const base = withSponsor7928Preview(url, method, await withXpLinesPreview(url, method, await withFatigueNowPreview(url, method, await mockFetch(input, init))));
    return withRaceCancelled9205Preview(url, method, await base, TEST_USER.id);
  };

  console.info("[preview-mock] aktiv — seed-data serveres lokalt, prod røres ikke.");
}
