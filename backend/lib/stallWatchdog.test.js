import test from "node:test";
import assert from "node:assert/strict";

import {
  evaluateStallFindings,
  processStallWatchdog,
  fetchWatchdogState,
  findingKey,
  STALL_WATCHDOG_DEFAULT_THRESHOLDS,
} from "./stallWatchdog.js";

const NOW = new Date("2026-07-03T15:00:00Z");
const hoursAgo = (h) => new Date(NOW.getTime() - h * 60 * 60 * 1000).toISOString();

// ── (a) finalization-stall ────────────────────────────────────────────────────

test("(a) alle etaper kørt men ikke completed, sidste resultat >2t → finalize-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    finalizeCandidates: [{ id: "r1", name: "Tour X" }],
    lastResultByRace: { r1: hoursAgo(3) },
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].type, "finalize");
  assert.equal(findings[0].raceId, "r1");
  assert.equal(findings[0].ageHours, 3);
});

test("(a) sidste resultat <2t → ingen finding (finalisering kan stadig nå det)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    finalizeCandidates: [{ id: "r1", name: "Tour X" }],
    lastResultByRace: { r1: hoursAgo(1) },
  });
  assert.equal(findings.length, 0);
});

test("(a) ingen race_results trods stages_completed>=stages → finding (anomali)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    finalizeCandidates: [{ id: "r1", name: "Tour X" }],
    lastResultByRace: { r1: null },
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ageHours, null);
  assert.match(findings[0].detail, /ingen race_results/);
});

// ── (b) etape-stall (PRÆCIS, pr. løb) + (b2) etape-gennemløb (info) — #2251 ────

// Fælles: standings sat = results (lag 0) så check (d) ikke også fyrer.
const standingsFresh = (h) => ({ maxStandingsUpdated: hoursAgo(h), maxResultsImported: hoursAgo(h) });

test("(b) forfalden etape m. startfelt uden resultater → PRÆCIS stage-finding pr. løb (uanset globalt resultsAge)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 3, scheduled_at: hoursAgo(5), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(0.1), // globalt FRISK — men denne etape er stadig hængt
  });
  const stageFindings = findings.filter((f) => f.type === "stage");
  assert.equal(stageFindings.length, 1, "#2251: fyrer uafhængigt af det globale resultsAge-signal");
  assert.equal(stageFindings[0].raceId, "r2");
  assert.equal(stageFindings[0].raceName, "Vuelta Y");
  assert.equal(stageFindings[0].stageNumber, 3);
  assert.match(stageFindings[0].detail, /Etape 3/);
});

test("(b) kun tomme spøgelsesløb (has_entries=false) → INGEN stage-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "ghost", race_name: "Empty", stage_number: 1, scheduled_at: hoursAgo(100), has_results: false, has_entries: false },
    ],
    standings: standingsFresh(9),
  });
  assert.equal(findings.filter((f) => f.type === "stage").length, 0);
});

test("(b) etape MED resultater → INGEN stage-finding for den etape", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(5), has_results: true, has_entries: true },
    ],
    standings: standingsFresh(9),
  });
  assert.equal(findings.filter((f) => f.type === "stage").length, 0);
});

test("(b) ingen forfalden kø → INGEN stage-finding", () => {
  const findings = evaluateStallFindings({ now: NOW, dueStages: [], standings: standingsFresh(10) });
  assert.equal(findings.filter((f) => f.type === "stage").length, 0);
});

test("(b) to forskellige løb i køen → to separate stage-findings (ikke aggregeret)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(5), has_results: false, has_entries: true },
      { race_id: "r5", race_name: "Giro Z", stage_number: 2, scheduled_at: hoursAgo(6), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(9),
  });
  const stageFindings = findings.filter((f) => f.type === "stage");
  assert.equal(stageFindings.length, 2);
  assert.deepEqual(stageFindings.map((f) => f.raceId).sort(), ["r2", "r5"]);
});

// #2251: ALARMEN (b) kræver stageAlarmHours (4t), ikke stageHours (2t). En løbsdags-
// klynge (empirisk 22 etaper 18:00 dansk) drænes sundt over 1-2t og krydser kortvarigt
// 2t — det gav før eskalerende Discord/Sentry-støj (CYCLINGZONE-2G) uden ét ægte hang.
test("(b) forfalden 2-4t (normal klynge-dræning) → INGEN stage-ALARM (#2251)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(3), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(0.1), // scheduleren producerer stadig → sund dræning
  });
  assert.equal(findings.filter((f) => f.type === "stage").length, 0, "3t < stageAlarmHours(4) → ingen alarm");
});

test("(b) forfalden lige over 4t → stage-ALARM fyrer (ægte enkelt-løbs-hang, #2251)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(4.5), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(0.1),
  });
  assert.equal(findings.filter((f) => f.type === "stage").length, 1, "4.5t > stageAlarmHours(4) → alarm");
});

test("(b2) globalt gennemløbs-signal: kø + ingen resultater NOGET sted i >2t → INFO-finding (ikke error)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(5), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(4), // sidste resultat 4t siden → scheduler producerer intet
  });
  const throughput = findings.filter((f) => f.type === "stage_throughput");
  assert.equal(throughput.length, 1);
  assert.equal(throughput[0].level, "info", "#2251: globalt throughput-signal er INFO, ikke error");
  assert.equal(throughput[0].queuedCount, 1);
  assert.match(throughput[0].detail, /Vuelta Y/);
});

test("(b2) globalt gennemløbs-signal springes over når resultater er friske (<2t) — normal kø-catch-up", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(103), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(0.4), // sidste resultat 24 min siden → normal kø-catch-up
  });
  assert.equal(findings.filter((f) => f.type === "stage_throughput").length, 0);
  // Den PRÆCISE stage-finding fyrer stadig for den enkelte hængende etape.
  assert.equal(findings.filter((f) => f.type === "stage").length, 1);
});

test("(b2) kun tomme spøgelsesløb → INGEN gennemløbs-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    dueStages: [
      { race_id: "ghost", race_name: "Empty", stage_number: 1, scheduled_at: hoursAgo(100), has_results: false, has_entries: false },
    ],
    standings: standingsFresh(9),
  });
  assert.equal(findings.filter((f) => f.type === "stage_throughput").length, 0);
});

// ── (c) prize-payout-stall ────────────────────────────────────────────────────

test("(c) completed + prize NULL >1t + auto-prize TÆNDT → prize-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    autoPrizeEnabled: true,
    prizeCandidates: [{ id: "r3", name: "Race Z" }],
    lastResultByRace: { r3: hoursAgo(2) },
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].type, "prize");
});

test("(c) auto-prize SLUKKET → ingen prize-finding (manuel betaling forventet)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    autoPrizeEnabled: false,
    prizeCandidates: [{ id: "r3", name: "Race Z" }],
    lastResultByRace: { r3: hoursAgo(9) },
  });
  assert.equal(findings.length, 0);
});

test("(c) completed <1t siden sidste resultat → ingen finding (sweep'en får tid)", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    autoPrizeEnabled: true,
    prizeCandidates: [{ id: "r3", name: "Race Z" }],
    lastResultByRace: { r3: hoursAgo(0.5) },
  });
  assert.equal(findings.length, 0);
});

// ── (d) standings-lag ─────────────────────────────────────────────────────────

test("(d) standings >1t bag results → standings-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: hoursAgo(3), maxResultsImported: hoursAgo(1) },
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].type, "standings");
  assert.equal(findings[0].ageHours, 2);
});

test("(d) standings opdateret EFTER results (normal) → ingen finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: hoursAgo(0.5), maxResultsImported: hoursAgo(1) },
  });
  assert.equal(findings.length, 0);
});

test("(d) standings aldrig opdateret men results gamle → finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: null, maxResultsImported: hoursAgo(4) },
  });
  assert.equal(findings.length, 1);
  assert.match(findings[0].detail, /aldrig opdateret/);
});

test("(d) ingen results overhovedet → ingen finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: null, maxResultsImported: null },
  });
  assert.equal(findings.length, 0);
});

// ── (e) matview-refresh-stall (#2196 Del 2) ───────────────────────────────────

test('#5692: clean durable work suppresses timestamp-only ranking lag', () => {
  const findings = evaluateStallFindings({ now: NOW,
    standings: { maxStandingsUpdated: hoursAgo(0.05), maxResultsImported: hoursAgo(0.1) },
    matviewHeartbeat: hoursAgo(1), rankingWork: { pending: false, pendingAgeMs: 0 } });
  assert.equal(findings.filter(f => f.type === 'matview').length, 0);
});

test('#5692: old pending work alarms even for a historical/ownership event without a new result timestamp', () => {
  const findings = evaluateStallFindings({ now: NOW, rankingWork: { pending: true, pendingAgeMs: 300_001 } });
  assert.equal(findings.filter(f => f.type === 'matview').length, 1);
});

test("(e) heartbeat >30min bag friske results → matview-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    // resultater 6 min gamle, sidste matview-refresh 60 min gammel → lag 54 min
    standings: { maxStandingsUpdated: hoursAgo(0.05), maxResultsImported: hoursAgo(0.1) },
    matviewHeartbeat: hoursAgo(1),
  });
  const mv = findings.filter((f) => f.type === "matview");
  assert.equal(mv.length, 1);
  assert.equal(mv[0].ageHours, 0.9);
  assert.match(mv[0].detail, /refresh_ranking_matviews/);
});

test("(e) heartbeat friskt (lag <30min) → ingen matview-finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: hoursAgo(0.1), maxResultsImported: hoursAgo(0.1) },
    matviewHeartbeat: hoursAgo(0.2), // 12 min → lag ~6 min
  });
  assert.equal(findings.filter((f) => f.type === "matview").length, 0);
});

test("(e) heartbeat mangler (tabel ikke applied endnu) trods friske results → ingen finding", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: hoursAgo(0.1), maxResultsImported: hoursAgo(0.1) },
    matviewHeartbeat: null, // deploy FØR migration → spring (e) over, ingen false alarm
  });
  assert.equal(findings.filter((f) => f.type === "matview").length, 0);
});

test("(e) ingen results overhovedet → ingen matview-finding trods gammelt heartbeat", () => {
  const findings = evaluateStallFindings({
    now: NOW,
    standings: { maxStandingsUpdated: null, maxResultsImported: null },
    matviewHeartbeat: hoursAgo(10),
  });
  assert.equal(findings.filter((f) => f.type === "matview").length, 0);
});

test("clean baseline (alt tomt) → 0 findings", () => {
  assert.equal(evaluateStallFindings({ now: NOW }).length, 0);
});

// ── findingKey / dedup ────────────────────────────────────────────────────────

test("findingKey — finalize/prize/stage (#2251: nu pr.-løb) race-scoped; standings/stage_throughput/matview sæson-globalt", () => {
  assert.equal(findingKey({ type: "finalize", raceId: "r1" }, NOW), "finalize:r1:2026-07-03");
  assert.equal(findingKey({ type: "prize", raceId: "r9" }, NOW), "prize:r9:2026-07-03");
  assert.equal(findingKey({ type: "stage", raceId: "r2" }, NOW), "stage:r2:2026-07-03");
  assert.equal(findingKey({ type: "standings" }, NOW), "standings:2026-07-03");
  assert.equal(findingKey({ type: "stage_throughput" }, NOW), "stage_throughput:2026-07-03");
  assert.equal(findingKey({ type: "matview" }, NOW), "matview:2026-07-03");
});

// ── processStallWatchdog orchestrator (injiceret fetchStateFn) ─────────────────

function fakeState(overrides = {}) {
  return {
    seasonId: "s1",
    finalizeCandidates: [],
    prizeCandidates: [],
    lastResultByRace: {},
    dueStages: [],
    standings: { maxStandingsUpdated: null, maxResultsImported: null },
    matviewHeartbeat: null,
    ...overrides,
  };
}

test("processStallWatchdog — no active season → skip, ingen alarm", async () => {
  const result = await processStallWatchdog({
    supabase: { from() {} },
    now: NOW,
    fetchStateFn: async () => ({ seasonId: null }),
    sendWebhookFn: async () => { throw new Error("må ikke kaldes"); },
    getOpsWebhookFn: async () => "https://x/ops",
    captureExceptionFn: () => { throw new Error("må ikke kaldes"); },
  });
  assert.equal(result.alerted, false);
  assert.equal(result.skipped, "no_active_season");
});

test("processStallWatchdog — findings → ét Discord-embed + Sentry pr. type", async () => {
  const webhookCalls = [];
  const sentryCalls = [];
  const result = await processStallWatchdog({
    supabase: { from() {} },
    now: NOW,
    autoPrizeEnabled: true,
    fetchStateFn: async () =>
      fakeState({
        finalizeCandidates: [{ id: "r1", name: "Tour X" }],
        prizeCandidates: [{ id: "r3", name: "Race Z" }],
        lastResultByRace: { r1: hoursAgo(3), r3: hoursAgo(4) },
      }),
    sendWebhookFn: async (url, payload) => webhookCalls.push({ url, payload }),
    getOpsWebhookFn: async () => "https://x/ops",
    captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }),
  });
  assert.equal(result.alerted, true);
  assert.equal(result.newFindings.length, 2);
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].url, "https://x/ops");
  assert.equal(webhookCalls[0].payload.embeds[0].fields.length, 2);
  // finalize + prize = 2 distinkte typer → 2 Sentry-captures
  assert.equal(sentryCalls.length, 2);
  assert.deepEqual(sentryCalls[0].ctx.tags, { cron: "stall-watchdog", check: "finalize" });
});

test("processStallWatchdog — dedup: samme stall alarmerer ikke to gange samme dag", async () => {
  const webhookCalls = [];
  const seenKeys = new Set();
  const state = fakeState({
    finalizeCandidates: [{ id: "r1", name: "Tour X" }],
    lastResultByRace: { r1: hoursAgo(5) },
  });
  const opts = {
    supabase: { from() {} },
    now: NOW,
    seenKeys,
    fetchStateFn: async () => state,
    sendWebhookFn: async (url, payload) => webhookCalls.push({ url, payload }),
    getOpsWebhookFn: async () => "https://x/ops",
    captureExceptionFn: () => {},
  };
  const first = await processStallWatchdog(opts);
  const second = await processStallWatchdog(opts);
  assert.equal(first.alerted, true);
  assert.equal(second.alerted, false);
  assert.equal(webhookCalls.length, 1); // kun første tick alarmerede
});

test("processStallWatchdog — bruger default-thresholds når ikke override", () => {
  assert.equal(STALL_WATCHDOG_DEFAULT_THRESHOLDS.finalizeHours, 2);
  assert.equal(STALL_WATCHDOG_DEFAULT_THRESHOLDS.prizeHours, 1);
});

// ── #2251: info-niveau (stage_throughput) logges men alarmerer ALDRIG Discord/Sentry ──

test("processStallWatchdog — info-finding (stage_throughput) logges, men fylder IKKE Discord/Sentry; præcis stage-finding gør", async () => {
  const webhookCalls = [];
  const sentryCalls = [];
  const result = await processStallWatchdog({
    supabase: { from() {} },
    now: NOW,
    fetchStateFn: async () =>
      fakeState({
        dueStages: [
          { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(5), has_results: false, has_entries: true },
        ],
        standings: standingsFresh(4), // trigger'er BÅDE (b) præcis + (b2) info
      }),
    sendWebhookFn: async (url, payload) => webhookCalls.push({ url, payload }),
    getOpsWebhookFn: async () => "https://x/ops",
    captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }),
  });
  assert.equal(result.alerted, true);
  assert.equal(result.newFindings.length, 1, "kun den PRÆCISE stage-finding tæller som alert");
  assert.equal(result.newFindings[0].type, "stage");
  assert.equal(result.infoFindings.length, 1);
  assert.equal(result.infoFindings[0].type, "stage_throughput");
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].payload.embeds[0].fields.length, 1, "kun alert-findings i Discord-embed — info udelades");
  assert.equal(sentryCalls.length, 1);
  assert.deepEqual(sentryCalls[0].ctx.tags, { cron: "stall-watchdog", check: "stage" });
});

test("processStallWatchdog — dedup gælder OGSÅ info-findings (samme dag alarmerer/logger ikke to gange)", async () => {
  const seenKeys = new Set();
  const state = fakeState({
    dueStages: [
      { race_id: "r2", race_name: "Vuelta Y", stage_number: 1, scheduled_at: hoursAgo(5), has_results: false, has_entries: true },
    ],
    standings: standingsFresh(4),
  });
  const opts = {
    supabase: { from() {} },
    now: NOW,
    seenKeys,
    fetchStateFn: async () => state,
    sendWebhookFn: async () => {},
    getOpsWebhookFn: async () => "https://x/ops",
    captureExceptionFn: () => {},
  };
  const first = await processStallWatchdog(opts);
  const second = await processStallWatchdog(opts);
  assert.equal(first.infoFindings.length, 1);
  assert.equal(second.infoFindings.length, 0, "info-finding dedup'es ligesom alert-findings");
  assert.equal(second.newFindings.length, 0);
  assert.equal(second.alerted, false);
});

// ── fetchWatchdogState: PostgREST-paginering (#2430) ──────────────────────────
// Regression: race_results-loadet brugte en rå .in() uden .range(). PostgREST
// returnerer maks 1000 rækker pr. select og trunkerer TAVST, så etaper hvis
// resultater lå bag række 1000 så resultat-løse ud → FALSKE etape-stall-alarmer
// (prod 15-16/7: 7.277 rækker for 5 forfaldne løb → 5 spøgelses-alarmer/3t).
// Mocken håndhæver cap'en: en select uden .range() giver maks PAGE rækker.

const PAGE = 1000;

function resultSummaries(raceIds, results) {
  return raceIds.map(race_id => {
    const rows = results.filter(row => row.race_id === race_id);
    const dates = rows.map(row => row.imported_at).filter(Boolean).sort((a, b) => new Date(a) - new Date(b));
    return {
      race_id, last_imported_at: dates.at(-1) ?? null,
      has_prize: rows.some(row => (row.prize_money ?? 0) > 0),
      stage_numbers: [...new Set(rows.map(row => row.stage_number ?? null))],
    };
  });
}

// Realistisk load: 8 kørte etaper à ~190 ryttere = 1.520 rækker for ÉT løb. Sorteret
// på id rummer de første 1000 kun etape 1-5 → etape 6-8 ser resultat-løse ud for en
// ikke-pagineret læsning, præcis som i prod (7.277 rækker for 5 forfaldne løb).
function makeWatchdogSupabase({ raceId = "r1", stageNumbers = [1, 2, 3, 4, 5, 6, 7, 8], scheduledStages = null, rowsPerStage = 190 } = {}) {
  const schedule = scheduledStages ?? stageNumbers;
  const results = [];
  for (const stage_number of stageNumbers) {
    for (let i = 0; i < rowsPerStage; i++) {
      results.push({
        id: `${String(stage_number).padStart(2, "0")}-${String(i).padStart(5, "0")}`,
        race_id: raceId,
        stage_number,
        imported_at: hoursAgo(1),
      });
    }
  }
  results.sort((a, b) => (a.id < b.id ? -1 : 1)); // spejler .order("id")
  const entries = [{ id: "e1", race_id: raceId }];

  const page = (rows, from, to) => rows.slice(from, to + 1);

  const builder = (rows, single = null) => {
    const api = {
      select: () => api,
      eq: () => api,
      neq: () => api,
      gt: () => api,
      lt: () => api,
      in: () => api,
      order: () => api,
      limit: () => api,
      range: (from, to) => Promise.resolve({ data: page(rows, from, to), error: null }),
      maybeSingle: () => Promise.resolve({ data: single, error: null }),
      // Await UDEN .range() → PostgREST's tavse cap.
      then: (res, rej) => Promise.resolve({ data: rows.slice(0, PAGE), error: null }).then(res, rej),
    };
    return api;
  };

  return {
    async rpc(name, { p_race_ids }) {
      if (name === 'get_ranking_refresh_work_state') return { data: { pending: false, pending_age_ms: 0, last_completed_at: hoursAgo(1) }, error: null };
      assert.equal(name, 'stall_watchdog_result_summary');
      return { data: resultSummaries(p_race_ids, results), error: null };
    },
    from(table) {
      if (table === "seasons") return builder([], { id: "s1" });
      if (table === "schema_migrations") return builder([], { filename: 'database/2026-10-07-6102-watchdog-result-summary.sql' });
      if (table === "races") return builder([{ id: raceId, name: "Giro X", stages: 21, stages_completed: 2 }]);
      if (table === "race_stage_schedule") {
        return builder(
          schedule.map((stage_number) => ({
            race_id: raceId,
            stage_number,
            scheduled_at: hoursAgo(6),
            races: { name: "Giro X", status: "scheduled", season_id: "s1" },
          }))
        );
      }
      if (table === "race_results") return builder(results, { imported_at: hoursAgo(1) });
      if (table === "race_entries") return builder(entries);
      if (table === "season_standings") return builder([], { updated_at: hoursAgo(1) });
      if (table === "matview_refresh_heartbeat") return builder([], { refreshed_at: hoursAgo(1) });
      throw new Error(`unexpected table ${table}`);
    },
  };
}

test("fetchWatchdogState: SQL-summary bevarer etaper bag den gamle PostgREST-cap (#2430/#6102)", async () => {
  const supabase = makeWatchdogSupabase();
  const state = await fetchWatchdogState({ supabase, now: NOW });

  assert.equal(state.dueStages.length, 8);
  for (const s of state.dueStages) {
    assert.equal(s.has_results, true, `etape ${s.stage_number} har resultater i DB og må ikke se tom ud`);
  }

  // Kernen: uden paginering blev etape 6-8 (rækker >1000) trunkeret væk → falske alarmer.
  const findings = evaluateStallFindings({ now: NOW, ...state });
  assert.deepEqual(
    findings.filter((f) => f.type === "stage"),
    [],
    "ingen etape-stall når alle forfaldne etaper faktisk har resultater"
  );
});

test('watchdog alarm boundaries are strictly greater than the configured duration with injected now', () => {
  for (const delta of [-1, 0, 1]) {
    const timestamp = hours => new Date(NOW.getTime() - hours * 3_600_000 - delta).toISOString();
    const findings = evaluateStallFindings({
      now: NOW, autoPrizeEnabled: true,
      finalizeCandidates: [{ id: 'f' }], prizeCandidates: [{ id: 'p' }],
      lastResultByRace: { f: timestamp(2), p: timestamp(1) },
      dueStages: [{ race_id: 's', stage_number: 1, scheduled_at: timestamp(4), has_entries: true, has_results: false }],
      standings: { maxResultsImported: NOW.toISOString(), maxStandingsUpdated: timestamp(1) },
      matviewHeartbeat: timestamp(0.5),
    });
    assert.deepEqual(findings.map(finding => finding.type), delta > 0 ? ['finalize', 'stage', 'prize', 'standings', 'matview'] : []);
  }
});

test('fetchWatchdogState: candidate result metadata uses bounded RPC, never rider-row pagination (#6102)', async () => {
  const supabase = makeWatchdogSupabase({ rowsPerStage: 1000 });
  let bulkReads = 0;
  let rpcCalls = 0;
  let returnedRows = 0;
  const from = supabase.from.bind(supabase);
  supabase.from = table => {
    const builder = from(table);
    const select = builder.select;
    builder.select = (columns, ...args) => {
      if (table === 'race_results' && columns.includes('race_id')) bulkReads++;
      return select(columns, ...args);
    };
    return builder;
  };
  const rpc = supabase.rpc.bind(supabase);
  supabase.rpc = async (...args) => {
    const response = await rpc(...args);
    if (args[0] === 'stall_watchdog_result_summary') { rpcCalls++; returnedRows += response.data.length; }
    return response;
  };
  const state = await fetchWatchdogState({ supabase, now: NOW });
  assert.ok(state.dueStages.every(stage => stage.has_results));
  assert.equal(bulkReads, 0, '8,000 rider rows must stay inside SQL');
  assert.equal(rpcCalls, 1);
  assert.equal(returnedRows, 1, 'one summary per candidate race');
});

test('fetchWatchdogState: an unapplied migration cannot invoke the new summary RPC', async () => {
  const supabase = makeWatchdogSupabase();
  const from = supabase.from.bind(supabase);
  supabase.from = table => {
    if (table !== 'schema_migrations') return from(table);
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
    return query;
  };
  let rpcCalls = 0;
  const rpc = supabase.rpc.bind(supabase);
  supabase.rpc = (...args) => { rpcCalls++; return rpc(...args); };
  await assert.rejects(fetchWatchdogState({ supabase, now: NOW }), /migration not verified/);
  assert.equal(rpcCalls, 0);
});

test("fetchWatchdogState: en etape UDEN resultater giver stadig en ægte stall-alarm (#2430 må ikke maskere hangs)", async () => {
  // Etape 9 er planlagt og forfalden, men har intet i race_results → skal stadig fyre.
  const supabase = makeWatchdogSupabase({ scheduledStages: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
  const state = await fetchWatchdogState({ supabase, now: NOW });
  const findings = evaluateStallFindings({ now: NOW, ...state });
  const stageFindings = findings.filter((f) => f.type === "stage");
  assert.equal(stageFindings.length, 1, "kun den reelt resultat-løse etape alarmerer");
  assert.equal(stageFindings[0].stageNumber, 9);
});

// ── (#2536) fantom-kolonne-guard ──────────────────────────────────────────────
// race_entries har composite PK (race_id, rider_id) og INGEN id-kolonne — at
// selecte eller .order()'e på "id" giver 42703 og vælter hele watchdog-kørslen
// (Sentry CYCLINGZONE-34, andet call-site end #2516). Mock-supabasen validerer
// ikke kolonnenavne, så guarden er en source-scan (samme mønster som #2517).
test("stallWatchdog: race_entries må ikke referere fantom-kolonnen id (#2536)", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./stallWatchdog.js", import.meta.url), "utf8");
  assert.ok(
    !/["']race_entries["']\s*,\s*["'][^"']*\bid\b[^"']*["']/.test(src),
    "race_entries-kald må ikke selecte en bar id-kolonne (kolonnen findes ikke — brug PK-kolonnerne race_id,rider_id)"
  );
  assert.match(
    src,
    /["']race_entries["']\s*,\s*["']race_id,rider_id["']\s*,\s*\w+\s*,\s*\[\s*["']race_id["']\s*,\s*["']rider_id["']\s*\]/,
    "race_entries-kaldet skal bruge PK-kolonnerne som select + total orden (orderCols)"
  );
});

// ── (c) nul-præmie-løb (CYCLINGZONE-2G, S4 løbsdag 1) ─────────────────────────
// Ungdomsløb har ingen præmiepenge (YOUTH_RULES §7). Præmiemotoren springer
// løb uden præmie-rækker over, så prize_paid_at forbliver NULL. Det må ikke
// alarmere som prize-stall; et løb helt uden resultater skal stadig alarmere.
function makePrizeSupabase({ results, calls = [] }) {
  // #6184 · race_results-builderen respekterer eq/gt/order/limit, fordi stall-
  // vagten nu laver LIMIT 1-opslag pr. løb i stedet for at hente alle rækker.
  const builder = (rows, single = null, table = null) => {
    const filters = [];
    let lim = null;
    let desc = null;
    const shaped = () => {
      let out = rows.filter((r) => filters.every((f) => f(r)));
      if (desc) out = [...out].sort((a, b) => String(b[desc] ?? "").localeCompare(String(a[desc] ?? "")));
      return lim == null ? out : out.slice(0, lim);
    };
    const api = {
      select: () => api,
      eq: (col, val) => { if (table === "race_results") filters.push((r) => r[col] === val); return api; },
      neq: () => api,
      gt: (col, val) => { if (table === "race_results") filters.push((r) => (r[col] ?? 0) > val); return api; },
      lt: () => api,
      is: () => api,
      in: () => api,
      order: (col, opts = {}) => { if (opts.ascending === false) desc = col; return api; },
      limit: (n) => { lim = n; return api; },
      range: (from, to) => Promise.resolve({ data: shaped().slice(from, to + 1), error: null }),
      maybeSingle: () => Promise.resolve({ data: single, error: null }),
      then: (res, rej) => { if (table) calls.push(table); return Promise.resolve({ data: shaped(), error: null }).then(res, rej); },
    };
    return api;
  };
  let racesCall = 0;
  return {
    async rpc(name, { p_race_ids }) {
      if (name === 'get_ranking_refresh_work_state') return { data: { pending: false, pending_age_ms: 0, last_completed_at: hoursAgo(1) }, error: null };
      assert.equal(name, 'stall_watchdog_result_summary');
      return { data: resultSummaries(p_race_ids, results), error: null };
    },
    from(table) {
      if (table === "seasons") return builder([], { id: "s1" });
      if (table === "schema_migrations") return builder([], { filename: 'database/2026-10-07-6102-watchdog-result-summary.sql' });
      if (table === "races") {
        racesCall += 1;
        // 1. kald = ikke-completede (finalize), 2. kald = completed + prize NULL
        return builder(racesCall === 1 ? [] : [
          { id: "youth", name: "U23-løb" },
          { id: "senior", name: "Seniorløb" },
          { id: "empty", name: "Tomt løb" },
        ]);
      }
      if (table === "race_results") return builder(results, { imported_at: hoursAgo(3) }, "race_results");
      if (table === "race_stage_schedule") return builder([]);
      if (table === "race_entries") return builder([]);
      if (table === "season_standings") return builder([], { updated_at: hoursAgo(3) });
      if (table === "matview_refresh_heartbeat") return builder([], { refreshed_at: hoursAgo(1) });
      throw new Error(`unexpected table ${table}`);
    },
  };
}

test("fetchWatchdogState: completed løb uden præmie-rækker (ungdomsløb) er IKKE et prize-stall (CYCLINGZONE-2G)", async () => {
  const supabase = makePrizeSupabase({
    results: [
      { id: "1", race_id: "youth", imported_at: hoursAgo(3), prize_money: 0 },
      { id: "2", race_id: "youth", imported_at: hoursAgo(3), prize_money: null },
      { id: "3", race_id: "senior", imported_at: hoursAgo(3), prize_money: 0 },
      { id: "4", race_id: "senior", imported_at: hoursAgo(3), prize_money: 5000 },
    ],
  });
  const state = await fetchWatchdogState({ supabase, now: NOW, autoPrizeEnabled: true });
  assert.deepEqual(state.prizeCandidates.map((r) => r.id).sort(), ["empty", "senior"]);

  const prizeFindings = evaluateStallFindings({ now: NOW, ...state, autoPrizeEnabled: true })
    .filter((f) => f.type === "prize");
  assert.deepEqual(prizeFindings.map((f) => f.raceId).sort(), ["empty", "senior"],
    "seniorløb med ubetalt præmie + løb helt uden resultater alarmerer stadig; ungdomsløbet gør ikke");
});

test("#6184/#6102: seneste imported_at bevares med kandidatopsummering uden resultat-række-load", async () => {
  const calls = [];
  const supabase = makePrizeSupabase({
    calls,
    results: [
      { id: "1", race_id: "senior", imported_at: hoursAgo(9), prize_money: 0 },
      { id: "2", race_id: "senior", imported_at: hoursAgo(2), prize_money: 5000 },
      { id: "3", race_id: "senior", imported_at: hoursAgo(5), prize_money: 0 },
    ],
  });
  const state = await fetchWatchdogState({ supabase, now: NOW, autoPrizeEnabled: true });
  assert.equal(state.lastResultByRace.senior, hoursAgo(2), "nyeste tidspunkt vinder, uanset række-rækkefølge");
  assert.equal(state.lastResultByRace.empty, null);
  // Kandidatoplysninger kommer fra SQL-summary; det globale LIMIT 1 læses separat.
  assert.equal(calls.filter((t) => t === "race_results").length, 0);
});

// #7664: vagtens holdevindue for ranglisten foelger kontakten. Slukket = som i
// dag (5 min); taendt og sund koe = 5 min + de 15 min, den fulde genberegning
// samler aendringer i, mens ranglisterne laeser skyggetabellerne.
test("fetchWatchdogState: ranglistens holdevindue gaelder kun, naar kontakten er taendt (#7664)", async () => {
  const { __resetRankingReadCacheForTests, LEGACY_HOLD_MS_7664 } = await import("./rankingRead7664.js");
  const { clearFlagStageCache } = await import("./featureStage.js");
  const on = { ranking_shadow_decoupled_6765: "on", ranking_shadow_enabled: "on" };
  const cases = [
    // [kontakter, ventende alder i min, forventet hold, forventet alarm]
    [{}, 10, 0, true],
    [{ ranking_shadow_decoupled_6765: "on", ranking_shadow_enabled: "off" }, 10, 0, true],
    [on, 10, LEGACY_HOLD_MS_7664, false],
    [on, 21, LEGACY_HOLD_MS_7664, true],
    // Genopbygning ikke faerdig: laeserne er paa matviews, ingen hold, normal 5-min-graense.
    [on, 10, 0, true, false],
    [on, 4, 0, false, false],
  ];
  for (const [flags, pendingMin, hold, alarm, rebuildDone = true] of cases) {
    __resetRankingReadCacheForTests();
    clearFlagStageCache();
    const supabase = makeWatchdogSupabase();
    const from = supabase.from.bind(supabase);
    supabase.from = (table) => {
      if (table !== "app_config") return from(table);
      let key = null;
      const query = { select: () => query, eq: (_c, value) => { key = value; return query; },
        maybeSingle: async () => ({ data: key in flags ? { value: flags[key] } : null, error: null }) };
      return query;
    };
    const rpc = supabase.rpc.bind(supabase);
    supabase.rpc = async (name, args = {}) => {
      if (name === "get_ranking_refresh_work_state") return { data: { pending: true, pending_age_ms: pendingMin * 60_000, last_completed_at: hoursAgo(1) }, error: null };
      if (name === "get_ranking_shadow_read_ready") return { data: { ready: rebuildDone }, error: null };
      if (name === "get_ranking_shadow_metrics") return { data: { queue_length: 0, oldest_age_s: null }, error: null };
      return rpc(name, args);
    };
    const state = await fetchWatchdogState({ supabase, now: NOW });
    assert.equal(state.rankingHoldMs, hold, JSON.stringify(flags));
    const findings = evaluateStallFindings({ now: NOW, ...state }).filter((f) => f.type === "matview");
    assert.equal(findings.length > 0, alarm, `${JSON.stringify(flags)} ${pendingMin} min`);
  }
});

// #6765 PR 1 (dommens punkt 6): med reservens vagt taendt maa reserven vente
// op til et doegn, mens skyggen serverer, uden en daglig alarm. Staar
// laeserne paa reserven (skyggen ulaeselig), gaelder den normale 5-min-graense.
test("fetchWatchdogState: reservens vagt giver reserven et doegns graense, kun mens skyggen serverer (#6765)", async () => {
  const { __resetRankingReadCacheForTests, LEGACY_HOLD_MS_7664, RESERVE_STALL_HOLD_MS_6765 } = await import("./rankingRead7664.js");
  const { clearFlagStageCache } = await import("./featureStage.js");
  const on = { ranking_shadow_decoupled_6765: "on", ranking_shadow_enabled: "on", ranking_reserve_guard_6765: "on" };
  const day = 24 * 60;
  const cases = [
    // [kontakter, ventende alder i min, laesefejl-hold, forventet hold, forventet alarm]
    [on, day, false, RESERVE_STALL_HOLD_MS_6765, false],
    [on, 37 * 60, false, RESERVE_STALL_HOLD_MS_6765, true],
    // Et varigt laesefejl-signal: laeserne er paa reserven, normal graense.
    [on, 10, true, 0, true],
    // Vagten slukket: som #7664.
    [{ ...on, ranking_reserve_guard_6765: "off" }, day, false, LEGACY_HOLD_MS_7664, true],
  ];
  for (const [flags, pendingMin, readFailureHold, hold, alarm] of cases) {
    __resetRankingReadCacheForTests();
    clearFlagStageCache();
    const supabase = makeWatchdogSupabase();
    const from = supabase.from.bind(supabase);
    supabase.from = (table) => {
      if (table !== "app_config") return from(table);
      let key = null;
      const query = { select: () => query, eq: (_c, value) => { key = value; return query; },
        maybeSingle: async () => ({ data: key in flags ? { value: flags[key] } : null, error: null }) };
      return query;
    };
    const rpc = supabase.rpc.bind(supabase);
    supabase.rpc = async (name, args = {}) => {
      if (name === "get_ranking_refresh_work_state") return { data: { pending: true, pending_age_ms: pendingMin * 60_000, last_completed_at: hoursAgo(1) }, error: null };
      if (name === "get_ranking_reserve_state_6765") return { data: { legacy_pending: true, legacy_pending_age_ms: pendingMin * 60_000, read_failure_hold: readFailureHold }, error: null };
      if (name === "get_ranking_shadow_read_ready") return { data: { ready: true }, error: null };
      if (name === "get_ranking_shadow_metrics") return { data: { queue_length: 0, oldest_age_s: null }, error: null };
      return rpc(name, args);
    };
    const label = `${JSON.stringify(flags)} ${pendingMin} min hold=${readFailureHold}`;
    const state = await fetchWatchdogState({ supabase, now: NOW });
    assert.equal(state.rankingHoldMs, hold, label);
    const findings = evaluateStallFindings({ now: NOW, ...state }).filter((f) => f.type === "matview");
    assert.equal(findings.length > 0, alarm, label);
    if (alarm && hold === RESERVE_STALL_HOLD_MS_6765) assert.match(findings[0].detail, /reserve/);
  }
});
