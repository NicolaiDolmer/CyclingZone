import { test } from "node:test";
import assert from "node:assert/strict";

import { runStageScheduler, MAX_STAGES_PER_DAY, dailyStageCapFor, loadDailyStageCap } from "./stageScheduler.js";

// Mock-supabase med tabel-specifikke svar via en resolver-funktion. Hver from(table)
// returnerer en kæde-bygger der ved .then() resolver canned[table] (efter at have
// registreret de anvendte filtre, så tests kan inspicere queries).
function makeSupabase(tables = {}) {
  function from(table) {
    const state = { table, eqs: [], ltes: [], gtes: [], neqs: [], opts: null };
    const b = {
      select(_cols, opts) { state.opts = opts || null; return b; },
      eq(c, v) { state.eqs.push([c, v]); return b; },
      neq(c, v) { state.neqs.push([c, v]); return b; },
      lte(c, v) { state.ltes.push([c, v]); return b; },
      gte(c, v) { state.gtes.push([c, v]); return b; },
      lt(c, v) { state.ltes.push([c, v]); return b; },
      gt(c, v) { state.gtes.push([c, v]); return b; },
      in() { return b; },
      order() { return b; },
      limit() { return b; },
      // fetchAllRows-forbrugere (emptyPoolPolicy.js): sidevis udsnit.
      range(from, to) {
        const rows = resolve(table, state);
        return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
      },
      maybeSingle() {
        const rows = resolve(table, state);
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      },
      then(res, rej) {
        const rows = resolve(table, state);
        // head:true count-queries (raceActiveGuard-detektion) → returnér { count }.
        if (state.opts?.head) return Promise.resolve({ count: rows.length, data: null, error: null }).then(res, rej);
        return Promise.resolve({ data: rows, error: null }).then(res, rej);
      },
    };
    return b;
  }
  function resolve(table, state) {
    const src = tables[table];
    if (typeof src === "function") return src(state) || [];
    let rows = src || [];
    // Kun for races: honorér .neq/.gt-filtrene, så raceActiveGuard-detektionens
    // .neq('status','completed').gt('stages_completed',0) rammer korrekt (ellers ser
    // den stages_completed=0-løb og fejl-alarmerer i tests der ikke handler om detektion).
    // Scopet til races for ikke at forstyrre race_simulation_runs' created_at-.gte-cap-tælling.
    if (table === "races") {
      for (const [c, v] of state.neqs) rows = rows.filter((r) => r[c] !== v);
      for (const [c, v] of state.gtes) rows = rows.filter((r) => (r[c] ?? 0) > v);
    }
    return rows;
  }
  return { from };
}

const NOW = new Date("2026-06-21T13:00:00Z"); // efter 12:30 CEST-slot (10:30Z)

// Default flag-states: stage_scheduler ON, race_engine_v2 ON.
const ENABLED = async () => true;

test("flag OFF → skip uden side-effekter", async () => {
  let ran = 0;
  const r = await runStageScheduler({
    supabase: makeSupabase(),
    now: NOW,
    isStageSchedulerEnabled: async () => false,
    isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; },
  });
  assert.equal(r.skipped, "flag_off");
  assert.equal(ran, 0);
});

test("race_engine_v2 OFF → skip (ekstra lag)", async () => {
  let ran = 0;
  const r = await runStageScheduler({
    supabase: makeSupabase(),
    now: NOW,
    isStageSchedulerEnabled: ENABLED,
    isRaceEngineV2Enabled: async () => false,
    runStageFn: async () => { ran++; },
  });
  assert.equal(r.skipped, "engine_off");
  assert.equal(ran, 0);
});

test("daglig cap: >= MAX_STAGES_PER_DAY etaper kørt i dag → skip", async () => {
  let ran = 0;
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    // countStagesDoneToday: MAX_STAGES_PER_DAY scheduler-runs siden midnat CET → cap nået.
    race_simulation_runs: Array.from({ length: MAX_STAGES_PER_DAY }, (_, i) => ({ id: i + 1 })),
  });
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; },
  });
  assert.equal(r.skipped, "daily_cap_reached");
  assert.equal(ran, 0);
});

test("daglig cap > 5: per-division-cadence afvikler mange etaper/dag (op til MAX_STAGES_PER_DAY)", async () => {
  // 6 forskellige løb, hver med en forfalden etape 1. Med det gamle globale cap=5 ville kun
  // 5 køre — den hævede cap (tæt-pakket 2/dag × op til 15 puljer) lader alle 6 afvikles.
  assert.ok(MAX_STAGES_PER_DAY > 5, "cap skal dække per-division-cadencen, ikke det gamle globale 5");
  const races = Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, season_id: "s1", name: `Race ${i}`, stages: 1, stages_completed: 0, status: "scheduled" }));
  const schedule = races.map((r) => ({ race_id: r.id, stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }));
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    race_stage_schedule: () => schedule,
  });
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => ({}),
  });
  assert.equal(r.ran, 6, "alle 6 due løb afvikles (cap > 5)");
});

test("FIX 4: daglig cap tæller KUN source='scheduler'-runs (admin-fuld-sim-runs ignoreres)", async () => {
  // DB indeholder 5 race_simulation_runs siden midnat, men kun 1 er scheduler-drevet
  // (de øvrige 4 er en admin-fuld-sim af et 5-etapers løb, source=NULL). Cap'en må KUN
  // tælle scheduler-runen → budget = 5 - 1 = 4, så et due løb afvikles (ikke cap-blokeret).
  let capQueryFilteredSource = false;
  const races = [{ id: "rA", season_id: "s1", name: "Alfa", stages: 1, stages_completed: 0, status: "scheduled" }];
  const schedule = [{ race_id: "rA", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: (state) => {
      // countStagesDoneToday SKAL filtrere på source='scheduler'.
      if (state.eqs.some(([c, v]) => c === "source" && v === "scheduler")) {
        capQueryFilteredSource = true;
        return [{ id: "sched1" }]; // kun 1 scheduler-run i dag
      }
      // Uden source-filter ville det være alle 5 (det FORKERTE pre-FIX-tal).
      return [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
    },
    races,
    race_stage_schedule: () => schedule,
  });
  let ran = 0;
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; return {}; },
  });
  assert.ok(capQueryFilteredSource, "cap-query skal filtrere på source='scheduler'");
  assert.equal(ran, 1, "med kun 1 scheduler-run i dag er der budget tilbage → due løb afvikles");
  assert.equal(r.ran, 1);
});

test("forfaldne etaper: kører næste etape for hvert due løb (scheduled_at <= now AND stage_number = stages_completed+1)", async () => {
  // To løb hvis næste etape er forfalden.
  const races = [
    { id: "rA", season_id: "s1", name: "Alfa", stages: 3, stages_completed: 0, status: "scheduled" },
    { id: "rB", season_id: "s1", name: "Beta", stages: 2, stages_completed: 1, status: "scheduled" },
  ];
  const schedule = [
    { race_id: "rA", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }, // forfalden (næste for rA: stages_completed+1=1)
    { race_id: "rB", stage_number: 2, scheduled_at: "2026-06-21T12:00:00Z" }, // forfalden (næste for rB: 2)
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    // rB er igangværende (stages_completed=1) → giv den entries så #2074-detektionen
    // ikke fejl-alarmerer i en test der ikke handler om detektion.
    race_entries: [{ race_id: "rB" }],
    race_stage_schedule: (state) => {
      // Returnér kun forfaldne rækker (scheduled_at <= now) — simulerer DB-filteret.
      const lteNow = state.ltes.some(([c]) => c === "scheduled_at");
      return lteNow ? schedule : schedule;
    },
  });
  const ranIndexes = [];
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async ({ raceId, stageIndex }) => { ranIndexes.push({ raceId, stageIndex }); return { stageNumber: stageIndex + 1 }; },
  });
  assert.equal(r.ran, 2, "begge due løb skal køre én etape");
  // stageIndex = stages_completed.
  assert.deepEqual(
    ranIndexes.sort((a, b) => a.raceId.localeCompare(b.raceId)),
    [{ raceId: "rA", stageIndex: 0 }, { raceId: "rB", stageIndex: 1 }],
  );
});

test("kun forfaldne etaper for NÆSTE etape afvikles (skip hvis schedule-rækken ikke matcher stages_completed+1)", async () => {
  const races = [
    { id: "rA", season_id: "s1", name: "Alfa", stages: 3, stages_completed: 1, status: "scheduled" },
  ];
  // Schedule har KUN etape 1 forfalden — men rA's næste etape er 2. Ingen due-match → skip.
  const schedule = [{ race_id: "rA", stage_number: 1, scheduled_at: "2026-06-20T10:30:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    // rA er igangværende (stages_completed=1) → entries så #2074-detektionen ikke fejl-alarmerer.
    race_entries: [{ race_id: "rA" }],
    race_stage_schedule: () => schedule,
  });
  let ran = 0;
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; },
  });
  assert.equal(ran, 0, "ingen due-match → ingen afvikling");
  assert.equal(r.ran, 0);
});

test("awaiting-time: etape hvis scheduled_at > now afvikles ikke", async () => {
  const races = [{ id: "rA", season_id: "s1", name: "Alfa", stages: 3, stages_completed: 0, status: "scheduled" }];
  // Etape 1 ligger i fremtiden → DB-filteret (scheduled_at <= now) ville udelukke den.
  const schedule = [{ race_id: "rA", stage_number: 1, scheduled_at: "2026-06-21T18:00:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    // Simulér DB's scheduled_at <= now-filter: returnér tom hvis now < scheduled_at.
    race_stage_schedule: (state) => {
      const nowIso = state.ltes.find(([c]) => c === "scheduled_at")?.[1];
      return schedule.filter((s) => new Date(s.scheduled_at) <= new Date(nowIso));
    },
  });
  let ran = 0;
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; },
  });
  assert.equal(ran, 0, "fremtidig etape må ikke afvikles");
  assert.equal(r.ran, 0);
  assert.equal(r.skipped, "no_due_stages");
});

test("daglig cap respekteres MIDT i kørsel: kører kun op til resterende budget (incl. allerede kørte i dag)", async () => {
  // (MAX_STAGES_PER_DAY - 1) kørt i dag → kun 1 plads tilbage; 3 due løb → kun 1 afvikles.
  const races = [
    { id: "rA", season_id: "s1", name: "Alfa", stages: 1, stages_completed: 0, status: "scheduled" },
    { id: "rB", season_id: "s1", name: "Beta", stages: 1, stages_completed: 0, status: "scheduled" },
    { id: "rC", season_id: "s1", name: "Charlie", stages: 1, stages_completed: 0, status: "scheduled" },
  ];
  const schedule = [
    { race_id: "rA", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
    { race_id: "rB", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
    { race_id: "rC", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    // MAX_STAGES_PER_DAY - 1 kørt i dag → 1 plads tilbage.
    race_simulation_runs: Array.from({ length: MAX_STAGES_PER_DAY - 1 }, (_, i) => ({ id: i + 1 })),
    races,
    race_stage_schedule: () => schedule,
  });
  let ran = 0;
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; return {}; },
  });
  assert.equal(ran, 1, "kun 1 plads tilbage under daglig cap");
  assert.equal(r.ran, 1);
});

test("ingen aktiv sæson → skip", async () => {
  const supabase = makeSupabase({ seasons: [] });
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { throw new Error("burde ikke kaldes"); },
  });
  assert.equal(r.skipped, "no_active_season");
});

// #2743: en delvist fejlet sæson-transition (S2→active FØR S1→completed,
// seasonTransition.js) kan efterlade 2 rækker med status='active'. Det gamle
// .eq("status","active").maybeSingle() KASTEDE hårdt her og dræbte scheduleren hvert
// tick. Nu skal den fortsætte med nyeste sæson og alarmere separat (activeSeasonLookup.js).
test("#2743: to aktive sæsoner → kaster IKKE, kører videre med nyeste + alarmerer via captureExceptionFn", async () => {
  const supabase = makeSupabase({ seasons: [{ id: "s2" }, { id: "s1" }], races: [], race_simulation_runs: [] });
  const captured = [];
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { throw new Error("burde ikke kaldes (ingen due løb)"); },
    captureExceptionFn: (err, ctx) => captured.push({ err, ctx }),
  });
  assert.equal(r.ran, 0);
  assert.equal(r.errors, 0);
  const alarm = captured.find((c) => /Flere aktive sæsoner fundet/.test(c.err.message));
  assert.ok(alarm, "forventede en fler-aktiv-alarm");
  assert.match(alarm.err.message, /\(2\)/);
  assert.equal(alarm.ctx.tags.cron, "stage-scheduler");
});

test("én løbs-fejl isolerer ikke de andre (per-løb try/catch)", async () => {
  const races = [
    { id: "rA", season_id: "s1", name: "Alfa", stages: 1, stages_completed: 0, status: "scheduled" },
    { id: "rB", season_id: "s1", name: "Beta", stages: 1, stages_completed: 0, status: "scheduled" },
  ];
  const schedule = [
    { race_id: "rA", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
    { race_id: "rB", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    race_stage_schedule: () => schedule,
  });
  let ok = 0;
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async ({ raceId }) => {
      if (raceId === "rA") throw new Error("rA boom");
      ok++; return {};
    },
  });
  assert.equal(ok, 1, "rB skal køre selvom rA fejlede");
  assert.equal(r.errors, 1);
  assert.equal(r.ran, 1);
});

// ── P0 2/7: puljer uden hold + finalization-recovery ─────────────────────────

test("P0 2/7: due løb i pulje uden hold springes over (ingen 'No start list'-forsøg)", async () => {
  const races = [
    { id: "rTom", season_id: "s1", name: "Div4-løb", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 9 },
    { id: "rOk", season_id: "s1", name: "Div1-løb", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 1 },
  ];
  const schedule = [
    { race_id: "rTom", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
    { race_id: "rOk", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    race_stage_schedule: () => schedule,
    teams: [{ league_division_id: 1 }, { league_division_id: 1 }], // pulje 9 = 0 hold
  });
  const started = [];
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async ({ raceId }) => { started.push(raceId); },
  });
  assert.deepEqual(started, ["rOk"], "kun løbet i puljen MED hold afvikles");
  assert.equal(r.ran, 1);
  assert.equal(r.errors, 0, "tom pulje er et skip, ikke en fejl");
});

test("S4 28/9: U23-/juniorløb i en ungdomspulje er IKKE en tom pulje", async () => {
  const races = [
    { id: "rSen", season_id: "s1", name: "Seniorløb", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 1 },
    { id: "rU23", season_id: "s1", name: "U23-løb", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 16 },
    { id: "rJun", season_id: "s1", name: "Juniorløb", stages: 4, stages_completed: 0, status: "scheduled", league_division_id: 26 },
    { id: "rTom", season_id: "s1", name: "Tom ungdomspulje", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 99 },
  ];
  const schedule = races.map((r) => ({ race_id: r.id, stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }));
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    race_stage_schedule: () => schedule,
    teams: [{ league_division_id: 1, u23_league_division_id: 16, junior_league_division_id: 26 }],
  });
  const started = [];
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async ({ raceId }) => { started.push(raceId); },
  });
  assert.deepEqual(started, ["rSen", "rU23", "rJun"], "ungdomsløb afvikles; kun den reelt tomme pulje springes over");
  assert.equal(r.errors, 0);
});

test("P0 2/7: finalization-pending løb (alle etaper kørt, ikke completed) genoptages uden stage-budget", async () => {
  const races = [
    { id: "rStuck", season_id: "s1", name: "Fastlåst", stages: 5, stages_completed: 5, status: "scheduled", league_division_id: 1 },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    // rStuck er igangværende (stages_completed=5) → entries så #2074-detektionen ikke fejl-alarmerer.
    race_entries: [{ race_id: "rStuck" }],
    race_stage_schedule: () => [], // intet due slot — recovery må IKKE afhænge af schedule
    teams: [{ league_division_id: 1 }],
  });
  const calls = [];
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async (args) => { calls.push(args); },
  });
  assert.equal(calls.length, 1, "recovery-løbet skal genoptages");
  assert.equal(calls[0].raceId, "rStuck");
  assert.equal(calls[0].stageIndex, 4, "final-etapens index (stages-1)");
  assert.equal(calls[0].recovery, true);
  assert.equal(r.recovered, 1);
  assert.equal(r.ran, 0);
});

// ── #2251: graceful skip + struktureret log-dedup for "No start list"-fejl ──────

test("#2251: gentagne 'No start list'-fejl for SAMME løb dedupes (log + Sentry) pr. dag, men skipper stille videre", async () => {
  const races = [
    { id: "rGhost", season_id: "s1", name: "Tyndt felt", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 9 },
    { id: "rOk", season_id: "s1", name: "Sundt løb", stages: 1, stages_completed: 0, status: "scheduled" },
  ];
  const schedule = [
    { race_id: "rGhost", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
    { race_id: "rOk", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    race_stage_schedule: () => schedule,
  });
  const seenKeys = new Map();
  const sentryCalls = [];
  const originalConsoleError = console.error;
  const logLines = [];
  console.error = (line) => logLines.push(line);
  try {
    let okRuns = 0;
    const runStageFn = async ({ raceId }) => {
      if (raceId === "rGhost") throw new Error(`No start list for race rGhost`);
      okRuns++; return {};
    };
    const r1 = await runStageScheduler({
      supabase, now: NOW,
      isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
      seenKeys,
      captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }),
      runStageFn,
    });
    // Tick 2 — samme dag, samme løb, samme fejl (simulerer næste 5-min cron-tick).
    const r2 = await runStageScheduler({
      supabase, now: NOW,
      isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
      seenKeys,
      captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }),
      runStageFn,
    });
    assert.equal(r1.errors, 1);
    assert.equal(r2.errors, 1, "fejlen tælles stadig hvert tick (errors er tick-lokal, ikke deduped)");
    assert.equal(okRuns, 2, "rOk afvikles begge ticks — rGhost's fejl blokerer ikke andre løb (skip + fortsæt)");
    assert.equal(sentryCalls.length, 1, "Sentry-capture dedup'es pr. (løb,dag) — kun tick 1 sender");
    const ghostLogLines = logLines.filter((l) => l.includes("rGhost"));
    assert.equal(ghostLogLines.length, 1, "struktureret fejl-log dedup'es pr. (løb,dag) — kun tick 1 logger");
  } finally {
    console.error = originalConsoleError;
  }
});

test("#2251: struktureret fejl-log er valid JSON med race-id, division og fejlbesked", async () => {
  const races = [
    { id: "rGhost", season_id: "s1", name: "Tyndt felt", stages: 1, stages_completed: 0, status: "scheduled", league_division_id: 9 },
  ];
  const schedule = [{ race_id: "rGhost", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }], race_simulation_runs: [], races, race_stage_schedule: () => schedule,
  });
  const originalConsoleError = console.error;
  let logged = null;
  console.error = (line) => { logged = line; };
  try {
    await runStageScheduler({
      supabase, now: NOW,
      isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
      captureExceptionFn: () => {},
      runStageFn: async () => { throw new Error("No start list for race rGhost"); },
    });
  } finally {
    console.error = originalConsoleError;
  }
  const parsed = JSON.parse(logged);
  assert.equal(parsed.event, "stage_scheduler_race_failed");
  assert.equal(parsed.raceId, "rGhost");
  assert.equal(parsed.leagueDivisionId, 9);
  assert.match(parsed.error, /No start list/);
});

test("#2251: ny dag nulstiller dedup — samme løb kan logge/alarmere igen efter midnat", async () => {
  const races = [{ id: "rGhost", season_id: "s1", name: "Tyndt felt", stages: 1, stages_completed: 0, status: "scheduled" }];
  const schedule = [{ race_id: "rGhost", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }], race_simulation_runs: [], races, race_stage_schedule: () => schedule,
  });
  const seenKeys = new Map();
  const sentryCalls = [];
  const runStageFn = async () => { throw new Error("No start list for race rGhost"); };
  await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    seenKeys, captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }), runStageFn,
  });
  const NEXT_DAY = new Date("2026-06-22T13:00:00Z");
  await runStageScheduler({
    supabase, now: NEXT_DAY,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    seenKeys, captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }), runStageFn,
  });
  assert.equal(sentryCalls.length, 2, "ny dag = ny dedup-nøgle → alarmerer igen");
});

test("#2389: vedvarende fejl eskalerer efter 3 timer med escalated-tag — og kun ÉN gang", async () => {
  const races = [{ id: "rGhost", season_id: "s1", name: "Tyndt felt", stages: 1, stages_completed: 0, status: "scheduled" }];
  const schedule = [{ race_id: "rGhost", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }], race_simulation_runs: [], races, race_stage_schedule: () => schedule,
  });
  const seenKeys = new Map();
  const sentryCalls = [];
  const runStageFn = async () => { throw new Error("No start list for race rGhost"); };
  const tick = (now) => runStageScheduler({
    supabase, now,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    seenKeys, captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }), runStageFn,
  });
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    await tick(NOW); // 13:00 — første capture
    await tick(new Date("2026-06-21T14:00:00Z")); // +1t — dedupet, INGEN ny capture
    assert.equal(sentryCalls.length, 1, "under eskaleringstærsklen → stadig dedupet");
    await tick(new Date("2026-06-21T16:05:00Z")); // +3t5m — eskalering fyrer
    assert.equal(sentryCalls.length, 2, "≥3 timer vedvarende fejl → NY capture");
    assert.equal(sentryCalls[1].ctx.tags.escalated, "true", "eskalerings-capture bærer escalated-tag");
    await tick(new Date("2026-06-21T17:00:00Z")); // +4t — eskaleret én gang, tavs igen
    assert.equal(sentryCalls.length, 2, "eskalering fyrer kun ÉN gang pr. (løb,dag)");
  } finally {
    console.error = originalConsoleError;
  }
});

// ── #4026: benign 409 (claim/stale-tick) = info-skip, ikke fejl ─────────────────

test("#4026: benign 409 fra runStageFn → ingen Sentry, ingen error-log, taelles som benignSkips", async () => {
  const races = [
    { id: "rClaimed", season_id: "s1", name: "Claimet", stages: 1, stages_completed: 0, status: "scheduled" },
    { id: "rOk", season_id: "s1", name: "Sundt loeb", stages: 1, stages_completed: 0, status: "scheduled" },
  ];
  const schedule = [
    { race_id: "rClaimed", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
    { race_id: "rOk", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }], race_simulation_runs: [], races, race_stage_schedule: () => schedule,
  });
  const sentryCalls = [];
  const errorLines = [];
  const infoLines = [];
  const originalError = console.error;
  const originalLog = console.log;
  console.error = (l) => errorLines.push(l);
  console.log = (l) => infoLines.push(l);
  try {
    let okRuns = 0;
    const r = await runStageScheduler({
      supabase, now: NOW,
      isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
      captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }),
      runStageFn: async ({ raceId }) => {
        if (raceId === "rClaimed") {
          const e = new Error("Stage 1 already claimed by anden-instans — skipping");
          e.status = 409;
          e.benign = true;
          throw e;
        }
        okRuns++; return {};
      },
    });
    assert.equal(okRuns, 1, "rOk skal koere selvom rClaimed blev skippet");
    assert.equal(r.errors, 0, "benign skip er IKKE en fejl");
    assert.equal(r.benignSkips, 1, "skippet taelles synligt i resultatet");
    assert.equal(sentryCalls.length, 0, "ingen Sentry-capture for benign skip");
    assert.equal(errorLines.filter((l) => String(l).includes("rClaimed")).length, 0, "ingen error-log for benign skip");
    const skipLine = infoLines.map(String).find((l) => l.includes("stage_scheduler_race_skipped"));
    assert.ok(skipLine, "skippet skal info-logges struktureret");
    const parsed = JSON.parse(skipLine);
    assert.equal(parsed.raceId, "rClaimed");
    assert.match(parsed.reason, /anden-instans/, "reason baerer claimed_by → zombie-instans synlig i Railway-loggen");
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
});

test("#4026: ikke-benign 409 captures stadig som fejl (kun claim/stale-tick er stoejfri)", async () => {
  const races = [{ id: "rBad", season_id: "s1", name: "Reelt problem", stages: 1, stages_completed: 0, status: "scheduled" }];
  const schedule = [{ race_id: "rBad", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }], race_simulation_runs: [], races, race_stage_schedule: () => schedule,
  });
  const sentryCalls = [];
  const originalError = console.error;
  console.error = () => {};
  try {
    const r = await runStageScheduler({
      supabase, now: NOW,
      isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
      captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }),
      runStageFn: async () => {
        const e = new Error("Partial stage profiles (1/3) — run backfillRaceStageProfiles before simulation");
        e.status = 409; // IKKE benign — reel konfigurationsfejl
        throw e;
      },
    });
    assert.equal(r.errors, 1, "ikke-benign 409 er stadig en fejl");
    assert.equal(sentryCalls.length, 1, "ikke-benign 409 captures stadig");
  } finally {
    console.error = originalError;
  }
});

// ── #6764: daglig cap følger dagens planlagte kalender ─────────────────────────

// race_stage_schedule-resolver: HEAD-count-queryen (cap'et) ser `planned` rækker for
// i dag, due-queryen ser `due`. Registrerer count-queryens filtre til inspektion.
function scheduleResolver({ planned, due, seen = {} }) {
  return (state) => {
    if (state.opts?.head) {
      seen.countOpts = state.opts;
      seen.gtes = state.gtes;
      seen.ltes = state.ltes;
      return Array.from({ length: planned }, (_, i) => ({ race_id: `p${i}` }));
    }
    return due;
  };
}

function manyDueRaces(n) {
  const races = Array.from({ length: n }, (_, i) => ({ id: `r${i}`, season_id: "s1", name: `Race ${i}`, stages: 1, stages_completed: 0, status: "scheduled" }));
  const schedule = races.map((r) => ({ race_id: r.id, stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z" }));
  return { races, schedule };
}

// Supabase hvor KUN count-queryen på race_stage_schedule fejler (resten som makeSupabase).
function withFailingPlannedCount(base, message = "statement timeout") {
  return {
    from(table) {
      const b = base.from(table);
      if (table !== "race_stage_schedule") return b;
      const originalSelect = b.select;
      b.select = (cols, opts) => {
        if (!opts?.head) return originalSelect(cols, opts);
        const failing = {
          gte() { return failing; },
          lt() { return failing; },
          then(res, rej) { return Promise.resolve({ count: null, data: null, error: { message } }).then(res, rej); },
        };
        return failing;
      };
      return b;
    },
  };
}

test("#6764 dailyStageCapFor: gulv 62, ellers planlagt × 1,5 rundet op", () => {
  assert.equal(dailyStageCapFor(0), MAX_STAGES_PER_DAY);
  assert.equal(dailyStageCapFor(41), MAX_STAGES_PER_DAY, "fuld seniorpyramide alene holder sig under gulvet");
  assert.ok(dailyStageCapFor(57) >= 86, "57 planlagte etaper → cap ≥ 86");
  assert.equal(dailyStageCapFor(237), 356);
  assert.equal(dailyStageCapFor(Number.NaN), MAX_STAGES_PER_DAY);
  assert.equal(dailyStageCapFor(-5), MAX_STAGES_PER_DAY);
});

test("#6764 loadDailyStageCap: én HEAD-count på race_stage_schedule over det danske døgn", async () => {
  const seen = {};
  const supabase = makeSupabase({ race_stage_schedule: scheduleResolver({ planned: 57, due: [], seen }) });
  const r = await loadDailyStageCap({ supabase, now: NOW });
  assert.ok(r.cap >= 86, `cap ${r.cap} skal være ≥ 86 ved 57 planlagte`);
  assert.equal(r.plannedToday, 57);
  assert.equal(r.fallback, false);
  assert.deepEqual(seen.countOpts, { count: "exact", head: true }, "billig count, ingen rækker");
  // 21/6 er CEST: døgnet er [20/6 22:00Z, 21/6 22:00Z).
  assert.deepEqual(seen.gtes, [["scheduled_at", "2026-06-20T22:00:00.000Z"]]);
  assert.deepEqual(seen.ltes, [["scheduled_at", "2026-06-21T22:00:00.000Z"]]);
});

test("#6764 loadDailyStageCap: døgnet er 25 t på DST-skiftedagen (CEST → CET)", async () => {
  const seen = {};
  const supabase = makeSupabase({ race_stage_schedule: scheduleResolver({ planned: 1, due: [], seen }) });
  await loadDailyStageCap({ supabase, now: new Date("2026-10-25T12:00:00Z") });
  assert.deepEqual(seen.gtes, [["scheduled_at", "2026-10-24T22:00:00.000Z"]]);
  assert.deepEqual(seen.ltes, [["scheduled_at", "2026-10-25T23:00:00.000Z"]]);
});

test("#6764: 57 planlagte og 62 allerede kørt → scheduleren fortsætter (gammelt cap ville stoppe)", async () => {
  const { races, schedule } = manyDueRaces(3);
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: Array.from({ length: MAX_STAGES_PER_DAY }, (_, i) => ({ id: i + 1 })),
    races,
    race_stage_schedule: scheduleResolver({ planned: 57, due: schedule }),
  });
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => ({}),
  });
  assert.equal(r.skipped, undefined, "ikke daily_cap_reached");
  assert.equal(r.ran, 3);
  assert.ok(r.dailyCap >= 86);
});

test("#6764: 237 planlagte etaper → alle 237 kan køre samme dag", async () => {
  const { races, schedule } = manyDueRaces(237);
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: [],
    races,
    race_stage_schedule: scheduleResolver({ planned: 237, due: schedule }),
  });
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => ({}),
  });
  assert.equal(r.ran, 237, "ingen etape klippes af cap'et");
});

test("#6764: runaway-værnet består — cap'et er endeligt og bundet til kalenderen", async () => {
  // 57 planlagte → cap 86. Er der allerede kørt 85, er der KUN én plads tilbage, uanset
  // hvor mange due løb en løbsk tilstand måtte præsentere.
  const { races, schedule } = manyDueRaces(10);
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: Array.from({ length: dailyStageCapFor(57) - 1 }, (_, i) => ({ id: i + 1 })),
    races,
    race_stage_schedule: scheduleResolver({ planned: 57, due: schedule }),
  });
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => ({}),
  });
  assert.equal(r.ran, 1);
});

test("#6764: runaway-værnet holder over PostgRESTs 1000-rækkeloft (doneToday er en HEAD-count)", async () => {
  // 800 planlagte → cap 1200. 1200 kørt i dag, men en almindelig select ville kun se 1000
  // (rækkeloftet) og tro der var 200 pladser tilbage. HEAD-count ser det rigtige tal.
  const { races, schedule } = manyDueRaces(3);
  const runs = Array.from({ length: 1200 }, (_, i) => ({ id: i + 1 }));
  let countQueryUsed = false;
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: (state) => {
      if (state.opts?.head) { countQueryUsed = true; return runs; }
      return runs.slice(0, 1000); // PostgREST-afkortning
    },
    races,
    race_stage_schedule: scheduleResolver({ planned: 800, due: schedule }),
  });
  let ran = 0;
  const r = await runStageScheduler({
    supabase, now: NOW,
    isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async () => { ran++; },
  });
  assert.equal(countQueryUsed, true, "doneToday tælles med HEAD-count");
  assert.equal(r.dailyCap, 1200);
  assert.equal(r.skipped, "daily_cap_reached");
  assert.equal(ran, 0);
});

test("#6764: count-fejl → fallback 62, logget + capturet (én capture pr. døgn)", async () => {
  const base = makeSupabase({ race_stage_schedule: scheduleResolver({ planned: 500, due: [] }) });
  const supabase = withFailingPlannedCount(base);
  const sentryCalls = [];
  const errors = [];
  const originalError = console.error;
  console.error = (line) => errors.push(String(line));
  try {
    const seenKeys = new Map();
    const a = await loadDailyStageCap({ supabase, now: NOW, seenKeys, captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }) });
    const b = await loadDailyStageCap({ supabase, now: NOW, seenKeys, captureExceptionFn: (err, ctx) => sentryCalls.push({ err, ctx }) });
    assert.equal(a.cap, 62);
    assert.equal(a.fallback, true);
    assert.equal(b.cap, 62);
    assert.equal(errors.filter((l) => l.includes("stage_scheduler_planned_count_failed")).length, 2, "logges hvert tick");
    assert.equal(sentryCalls.length, 1, "captures én gang pr. døgn");
    assert.match(sentryCalls[0].err.message, /statement timeout/);
    assert.equal(sentryCalls[0].ctx.tags.check, "planned-stage-count");
  } finally {
    console.error = originalError;
  }
});

test("#6764: count-fejl i et tick → scheduleren bruger 62 og stopper ved det gamle loft", async () => {
  const { races, schedule } = manyDueRaces(3);
  const base = makeSupabase({
    seasons: [{ id: "s1" }],
    race_simulation_runs: Array.from({ length: MAX_STAGES_PER_DAY }, (_, i) => ({ id: i + 1 })),
    races,
    race_stage_schedule: scheduleResolver({ planned: 57, due: schedule }),
  });
  const originalError = console.error;
  console.error = () => {};
  try {
    let ran = 0;
    const r = await runStageScheduler({
      supabase: withFailingPlannedCount(base), now: NOW,
      isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
      captureExceptionFn: () => {},
      runStageFn: async () => { ran++; },
    });
    assert.equal(r.skipped, "daily_cap_reached");
    assert.equal(r.dailyCap, 62);
    assert.equal(ran, 0);
  } finally {
    console.error = originalError;
  }
});

// ── #9231: et løb holdt til ejer-gennemgang prøves aldrig igen hvert tick ─────────
test("#9231: holdt løb (condition_recovery_hold) springes over i due-, recovery- og genoptagelseslisten", async () => {
  const hold = { reason: "stage_date_settled", requires_review: true };
  const races = [
    { id: "rHeldDue", season_id: "s1", name: "Holdt due", stages: 3, stages_completed: 1, status: "scheduled", league_division_id: 1,
      finalize_state: { stage_index: 1, stage_number: 2, done: [], condition_recovery_hold: hold } },
    { id: "rHeldResume", season_id: "s1", name: "Holdt resume", stages: 3, stages_completed: 1, status: "scheduled", league_division_id: 1,
      finalize_state: { stage_index: 0, stage_number: 1, done: ["write", "standings", "enrichment"], condition_recovery_hold: hold } },
    { id: "rHeldFinal", season_id: "s1", name: "Holdt final", stages: 1, stages_completed: 1, status: "scheduled", league_division_id: 1,
      finalize_state: { stage_index: 0, stage_number: 1, done: ["write"], condition_recovery_hold: hold } },
    { id: "rOk", season_id: "s1", name: "Normal", stages: 3, stages_completed: 0, status: "scheduled", league_division_id: 1 },
  ];
  const supabase = makeSupabase({
    seasons: [{ id: "s1" }], race_simulation_runs: [], races,
    race_entries: races.map((r) => ({ race_id: r.id })),
    race_stage_schedule: () => [
      { race_id: "rHeldDue", stage_number: 2, scheduled_at: "2026-06-21T10:30:00Z", races: { status: "scheduled" } },
      { race_id: "rOk", stage_number: 1, scheduled_at: "2026-06-21T10:30:00Z", races: { status: "scheduled" } },
    ],
    teams: [{ league_division_id: 1 }],
  });
  const calls = [];
  const r = await runStageScheduler({
    supabase, now: NOW, isStageSchedulerEnabled: ENABLED, isRaceEngineV2Enabled: ENABLED,
    runStageFn: async (args) => { calls.push(args.raceId); },
  });
  assert.deepEqual(calls, ["rOk"]);
  assert.equal(r.errors, 0, "et holdt løb er ikke en fejl hvert tick");
});
