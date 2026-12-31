// #4147 — beviser at en afbrydelse EFTER hvert enkelt afslutnings-trin bliver gjort
// færdig af næste tick, uden at noget trin får dobbelt effekt.
//
// Metoden: `writeFinalizeStateFn` er både markerings-skriveren OG crash-injektoren.
// Den persisterer markeringen FØRST og kaster derefter — præcis rækkefølgen ved et
// SIGKILL lige efter et trins commit, som er det farligste tidspunkt at dø på (trinnet
// ER kørt, markeringen ER skrevet, men resten af kæden nåede aldrig at starte).
// Derefter køres samme etape igen mod den samme markerings-butik, og vi tæller hvor
// mange gange hvert sideeffekt-bærende kald skete i ALT på tværs af de to kørsler.

import { test } from "node:test";
import assert from "node:assert/strict";

import { simulateStageByIndex } from "./raceRunner.js";
import { ABILITY_KEYS } from "./raceSimulator.js";
import { DEMAND_VECTORS } from "./raceStageProfileGenerator.js";

// #9231: etapen kører på sin egen dato (fristen for 2026-11-02 er 3/11 02:00 dansk tid).
const STAGE_DAY_NOW = new Date("2026-11-02T14:00:00Z");

function abil() {
  const a = {};
  for (const k of ABILITY_KEYS) a[k] = 50;
  return a;
}
function entrant(id, team_id) {
  return { rider_id: id, team_id, rider_name: id, is_u25: false, abilities: abil() };
}
const ENTRANTS = [
  ...["a1", "a2", "a3", "a4", "a5", "a6"].map((id) => entrant(id, "A")),
  ...["b1", "b2", "b3", "b4", "b5", "b6"].map((id) => entrant(id, "B")),
];
const STAGES_2 = [
  { stage_number: 1, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat },
  { stage_number: 2, profile_type: "mountain", demand_vector: DEMAND_VECTORS.mountain },
];

const FILTERED_IN = new Set(["training_condition_settlements.rider_id", "riders.id", "rider_derived_abilities.rider_id"]);
function makeSupabase(canned, racesRowRef) {
  const writes = [];
  function rpc(name, params) {
    if(name==='persist_training_condition_run') {
      canned.race_simulation_runs??=[];
      if(!canned.race_simulation_runs.some(row=>row.stage_number===params.p_run.stage_number)) canned.race_simulation_runs.push(structuredClone(params.p_run));
      return Promise.resolve({data:{already_saved:false},error:null});
    }
    if (name === "apply_stage_result") {
      return Promise.resolve({ data: { lock_won: true, rows_imported: params.p_result_rows?.length ?? 0 }, error: null });
    }
    return Promise.resolve({ data: null, error: null });
  }
  function from(table) {
    let rows = table === "races" ? [racesRowRef] : canned[table] || [];
    const b = {
      // #9231: feltets egne ryttere: afregninger og rytterdata filtreres på id.
      select() { return b; }, eq() { return b; }, or() { return b; },
      in(col, ids) { if (FILTERED_IN.has(`${table}.${col}`)) rows = rows.filter((r) => ids.includes(r[col])); return b; },
      is() { return b; }, not() { return b; }, gt() { return b; }, order() { return b; },
      limit() { return b; }, range() { return b; }, gte() { return b; }, lt() { return b; },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
      insert(r) {
        writes.push({ table, op: "insert", rows: r });
        if(table==='race_simulation_runs' && r.some(row=>row.condition_load_snapshot)) canned[table]=structuredClone(r);
        return Promise.resolve({ error: null });
      },
      upsert(r) { writes.push({ table, op: "upsert", rows: r }); return Promise.resolve({ error: null }); },
      update(obj) {
        writes.push({ table, op: "update", obj });
        if (table === "races") Object.assign(racesRowRef, obj);
        const u = {
          eq() { return u; }, in() { return u; }, is() { return u; },
          select() { return Promise.resolve({ data: [{ id: racesRowRef.id }], error: null }); },
          then(res) { return Promise.resolve({ error: null }).then(res); },
        };
        return u;
      },
      delete() {
        const w = { table, op: "delete", filters: {} };
        writes.push(w);
        const d = { eq(c, v) { w.filters[c] = v; return d; }, in(c, v) { w.filters[c] = v; return d; }, then(res) { return Promise.resolve({ error: null }).then(res); } };
        return d;
      },
      then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); },
    };
    return b;
  }
  return { from, rpc, __writes: writes, __canned: canned };
}

/**
 * Ét fuldt scenarie: kør etapen, dø efter `crashAfterStep`, kør den igen.
 * Returnerer tællerne for de sideeffekt-bærende kald summeret over BEGGE kørsler.
 */
async function runWithCrashAfter(crashAfterStep, { stageIndex = 1, stages = STAGES_2, normalized = false, failLoadOnce = false, omitStarterOnResume = false, settlements = [], extraDeps = {}, loadError = 'ledger offline' } = {}) {
  const racesRow = {
    id: "race-1", season_id: "s1", name: "Test GP", race_type: "stage_race",
    race_class: "ProSeries", stages: stages.length, stages_completed: stageIndex, status: "scheduled",
  };
  const canned = {
    ...(normalized ? {app_config:[{key:'training_condition_per_date',value:'on'}],
      // #9231: etapens dato læses før første skrivning; ingen afregning endnu.
      race_stage_schedule:[{race_id:'race-1',stage_number:stageIndex+1,game_day:stageIndex+1,scheduled_at:'2026-11-02T13:00:00Z'}],
      training_condition_settlements:settlements} : {}),
    race_stage_profiles: stages,
    race_entries: ENTRANTS.map((e) => ({ rider_id: e.rider_id, team_id: e.team_id })),
    riders: ENTRANTS.map((e) => ({ id: e.rider_id, team_id: e.team_id, firstname: e.rider_id, lastname: "", is_u25: false, birthdate: "1995-01-01" })),
    rider_derived_abilities: ENTRANTS.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
    race_points: [],
    seasons: [{ id: "s1", number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  };

  // Markerings-butikken lever på tværs af de to kørsler — som DB'en gør i prod.
  const store = { finalize_state: null, finalize_updated_at: null };
  const counts = { applyStageResult: 0, fatigue: 0, restDay: 0, notifyDiscord: 0, notifyInApp: 0, board: 0, standings: 0, matview: 0 };
  let crashed = false;
  const fatigueFields=[];

  const deps = {
    ...(normalized ? {checkV3Enabled:async()=>false,checkV4Enabled:async()=>false} : {}),
    checkFinalizeResumable: async () => true,
    readFinalizeStateFn: async () => ({ ...store }),
    writeFinalizeStateFn: async (_sb, _id, state, { now = new Date() } = {}) => {
      store.finalize_state = state;
      store.finalize_updated_at = state ? now.toISOString() : null;
      // Crash-injektor: markeringen ER landet, og så dør processen.
      const done = state?.done ?? [];
      if (!crashed && crashAfterStep && done[done.length - 1] === crashAfterStep) {
        crashed = true;
        throw new Error(`SIMULERET SIGKILL efter trin '${crashAfterStep}'`);
      }
      return true;
    },
    applyStageResult: async (_c, { resultRows }) => { counts.applyStageResult++; return { lockWon: true, rowsImported: resultRows.length }; },
    ensureSeasonStandings: async () => { counts.standings++; },
    updateStandings: async () => {},
    recomputeRaceDays: async () => { counts.board++; return 12; },
    processBoardWeekend: async () => ({}),
    applyFatigue: async ({raceId,stageNumber,riderIds,loadSnapshot}) => {
      counts.fatigue++;
      fatigueFields.push({riderIds:[...riderIds],loadSnapshot:structuredClone(loadSnapshot)});
      if(normalized) {assert.equal(raceId,racesRow.id);assert.equal(stageNumber,stageIndex+1);}
      if(failLoadOnce && counts.fatigue===1) throw new Error(loadError);
    },
    applyGrandTourRestDayFatigue: async () => { counts.restDay++; },
    notifyDiscord: async () => { counts.notifyDiscord++; },
    notifyInApp: async () => { counts.notifyInApp++; },
    notifyStageInApp: async () => { counts.notifyInApp++; },
    ...extraDeps,
  };

  const supabase = makeSupabase(canned, racesRow);
  let firstError = null;
  try {
    await simulateStageByIndex({ supabase, race: { ...racesRow }, stageIndex, now: STAGE_DAY_NOW, ...deps });
  } catch (err) {
    firstError = err;
  }
  const firstDone = [...(store.finalize_state?.done ?? [])];
  if(omitStarterOnResume) canned.riders=canned.riders.filter(row=>row.id!==ENTRANTS[0].rider_id);

  // ── Næste cron-tick: samme etape tages op igen med den markering der overlevede.
  const supabase2 = makeSupabase(canned, racesRow);
  const second = await simulateStageByIndex({ supabase: supabase2, race: { ...racesRow }, stageIndex, now: STAGE_DAY_NOW, ...deps });

  return { counts, store, racesRow, firstError, second, firstDone, fatigueFields };
}

test('normalized race ledger failure retries without replaying results or marking fatigue done',async()=>{
  const result=await runWithCrashAfter(null,{normalized:true,failLoadOnce:true});
  assert.match(result.firstError?.message??'',/ledger offline/);
  assert.equal(result.firstDone.includes('fatigue'),false);
  assert.equal(result.counts.fatigue,2);
  assert.equal(result.counts.applyStageResult,1);
  assert.equal(result.store.finalize_state,null);
});

test('ledger retry preserves original stage starters and effort when current entrant loader omits a rider',async()=>{
  const result=await runWithCrashAfter(null,{normalized:true,failLoadOnce:true,omitStarterOnResume:true});
  assert.equal(result.fatigueFields.length,2);
  assert.deepEqual(result.fatigueFields[1],result.fatigueFields[0]);
  assert.equal(result.fatigueFields[1].riderIds.includes(ENTRANTS[0].rider_id),true);
});

const FINAL_STAGE_STEPS = ["write", "standings", "matview", "enrichment", "fatigue", "board", "notify", "status-flush"];

for (const step of FINAL_STAGE_STEPS) {
  test(`#4147 afbrudt EFTER '${step}' på final-etapen → næste tick gør løbet færdigt uden dobbelt effekt`, async () => {
    const { counts, store, racesRow, firstError } = await runWithCrashAfter(step);

    assert.ok(firstError, "første kørsel skulle være afbrudt");
    assert.match(firstError.message, /SIMULERET SIGKILL/);

    // Løbet ER færdigt efter genoptagelsen.
    assert.equal(racesRow.status, "completed", "status blev aldrig flippet efter genoptagelsen");
    // Markeringen er ryddet — ingen igangværende afslutning tilbage.
    assert.equal(store.finalize_state, null, "markeringen blev ikke ryddet efter fuld afslutning");

    // Ingen dobbelt effekt på de trin der ikke tåler gentagelse.
    assert.equal(counts.applyStageResult, 1, "result-write kørte ikke præcis én gang");
    assert.equal(counts.fatigue, 1, "trætheds-skrivningen kørte ikke præcis én gang");
    assert.equal(counts.notifyDiscord, 1, "Discord-embed blev sendt et forkert antal gange");
    assert.equal(counts.notifyInApp, 1, "in-app-notifikationen blev sendt et forkert antal gange");
  });
}

test("#4147 afbrudt EFTER 'write' på en MELLEM-etape → berigelsen bliver gjort færdig (klassen med 34 tabte etaper)", async () => {
  const stages = [
    { stage_number: 1, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat },
    { stage_number: 2, profile_type: "hilly", demand_vector: DEMAND_VECTORS.hilly },
    { stage_number: 3, profile_type: "mountain", demand_vector: DEMAND_VECTORS.mountain },
  ];
  const { counts, store, racesRow, firstError } = await runWithCrashAfter("write", { stageIndex: 1, stages });

  assert.ok(firstError, "første kørsel skulle være afbrudt");
  // Mellem-etape: løbet er IKKE færdigt, men afslutningen af etapen er det.
  assert.equal(racesRow.status, "scheduled");
  assert.equal(store.finalize_state, null, "mellem-etapens markering blev ikke ryddet");
  assert.equal(counts.applyStageResult, 1, "result-write må ikke køre igen — rækkerne er skrevet");
  assert.equal(counts.fatigue, 1);
  assert.equal(counts.notifyInApp, 1, "etape-notifikationen blev sendt et forkert antal gange");
  // Mellem-etaper rører hverken board eller matview.
  assert.equal(counts.board, 0);
});

test("#4147 flaget OFF → ingen markering skrives overhovedet (adfærd som før)", async () => {
  const racesRow = {
    id: "race-off", season_id: "s1", name: "Flag Off", race_type: "stage_race",
    race_class: "ProSeries", stages: 2, stages_completed: 1, status: "scheduled",
  };
  const canned = {
    race_stage_profiles: STAGES_2,
    race_entries: ENTRANTS.map((e) => ({ rider_id: e.rider_id, team_id: e.team_id })),
    riders: ENTRANTS.map((e) => ({ id: e.rider_id, team_id: e.team_id, firstname: e.rider_id, lastname: "", is_u25: false, birthdate: "1995-01-01" })),
    rider_derived_abilities: ENTRANTS.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
    race_points: [],
    seasons: [{ id: "s1", number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  };
  let stateWrites = 0;
  let stateReads = 0;
  const supabase = makeSupabase(canned, racesRow);
  await simulateStageByIndex({
    supabase, race: { ...racesRow }, stageIndex: 1,
    checkFinalizeResumable: async () => false,
    readFinalizeStateFn: async () => { stateReads++; return null; },
    writeFinalizeStateFn: async () => { stateWrites++; return true; },
    applyStageResult: async (_c, { resultRows }) => ({ lockWon: true, rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async () => ({}),
    applyFatigue: async () => {},
  });
  assert.equal(stateReads, 0, "flaget OFF må ikke læse markeringen");
  assert.equal(stateWrites, 0, "flaget OFF må ikke skrive markeringen");
  assert.equal(racesRow.status, "completed", "den normale sti skal stadig afslutte løbet");
});

test("#4147 markering tilbage på et allerede completed løb (crash mellem status-flush og rydning) → ryddes, ingen gen-afvikling", async () => {
  const racesRow = {
    id: "race-done", season_id: "s1", name: "Done", race_type: "stage_race",
    race_class: "ProSeries", stages: 2, stages_completed: 2, status: "completed",
  };
  const canned = {
    race_stage_profiles: STAGES_2,
    race_entries: ENTRANTS.map((e) => ({ rider_id: e.rider_id, team_id: e.team_id })),
    riders: ENTRANTS.map((e) => ({ id: e.rider_id, team_id: e.team_id, firstname: e.rider_id, lastname: "", is_u25: false, birthdate: "1995-01-01" })),
    rider_derived_abilities: ENTRANTS.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
    race_points: [],
    seasons: [{ id: "s1", number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  };
  const store = {
    finalize_state: { stage_index: 1, stage_number: 2, final: true, started_at: null, done: FINAL_STAGE_STEPS },
    finalize_updated_at: "2026-09-04T18:00:00.000Z",
  };
  let applyCalls = 0;
  const res = await simulateStageByIndex({
    supabase: makeSupabase(canned, racesRow), race: { ...racesRow }, stageIndex: 1,
    checkFinalizeResumable: async () => true,
    readFinalizeStateFn: async () => ({ ...store }),
    writeFinalizeStateFn: async (_sb, _id, state) => { store.finalize_state = state; return true; },
    applyStageResult: async () => { applyCalls++; return { lockWon: true, rowsImported: 0 }; },
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async () => ({}),
    applyFatigue: async () => {},
  });
  assert.equal(applyCalls, 0, "et færdigt løb må ALDRIG gen-afvikles");
  assert.equal(store.finalize_state, null, "den efterladte markering blev ikke ryddet");
  assert.equal(res.alreadyComplete, true);
});

// ── #9231 (ejer 6/12): en etape køres aldrig, efter at dens træningsdato er afregnet ──
// Prod 5/12: et junior-etapeløb fik sit felt for sent; én startende havde allerede en
// færdig afregning for etapens dato, og træthedstrinnet fejlede hvert femte minut.
async function freshStage({ stageIndex, settlements, entrants = ENTRANTS, profiles = STAGES_2, scheduledAt = "2026-12-04T14:20:00Z" }) {
  const racesRow = {
    id: "race-1", season_id: "s1", name: "Junior GP", race_type: "stage_race",
    race_class: "ProSeries", stages: profiles.length, stages_completed: stageIndex, status: "scheduled",
  };
  const canned = {
    app_config: [{ key: "training_condition_per_date", value: "on" }],
    race_stage_schedule: [{ race_id: "race-1", stage_number: stageIndex + 1, game_day: 27, scheduled_at: scheduledAt }],
    training_condition_settlements: settlements,
    race_stage_profiles: profiles,
    race_entries: entrants.map((e) => ({ rider_id: e.rider_id, team_id: e.team_id })),
    riders: entrants.map((e) => ({ id: e.rider_id, team_id: e.team_id, firstname: e.rider_id, lastname: "", is_u25: false, birthdate: "1995-01-01" })),
    rider_derived_abilities: entrants.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
    race_points: [],
    seasons: [{ id: "s1", number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  };
  const calls = { applyStageResult: 0, fatigue: 0, cancel: [], hold: [], guard: [] };
  const deps = {
    checkV3Enabled: async () => false, checkV4Enabled: async () => false,
    checkFinalizeResumable: async () => true,
    readFinalizeStateFn: async () => ({ finalize_state: null }),
    writeFinalizeStateFn: async () => true,
    applyStageResult: async (_c, { resultRows }) => { calls.applyStageResult++; supabase.__writes.push({ op: "apply" }); return { lockWon: true, rowsImported: resultRows.length }; },
    ensureSeasonStandings: async () => {}, updateStandings: async () => {},
    recomputeRaceDays: async () => 12, processBoardWeekend: async () => ({}),
    applyFatigue: async () => { calls.fatigue++; },
    applyGrandTourRestDayFatigue: async () => {}, notifyDiscord: async () => {}, notifyInApp: async () => {}, notifyStageInApp: async () => {},
    cancelMissedDate: async ({ race }) => { calls.cancel.push(race.id); return true; },
    holdSettledDate: async (args) => { calls.hold.push({ stageNumber: args.stageNumber, tickDate: args.tickDate, settled: args.settled }); return true; },
  };
  const supabase = makeSupabase(canned, racesRow);
  const run = (extra = {}) => simulateStageByIndex({ supabase, race: { ...racesRow }, stageIndex, now: new Date("2026-12-04T15:00:00Z"), ...deps, ...extra });
  return { calls, run, supabase };
}

test("#9231 etape 1: en udtaget med afregnet dato tages ud, gulvet afgør resten, løbet køres", async () => {
  // a1 er afregnet færdig: hold A har 5 tilbage (under gulvet, ingen åben rytter at fylde op
  // med) og stiller ikke op; hold B kører. Vagten aflyser aldrig hele løbet.
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "a1", status: "complete" }] });
  const result = await f.run();
  assert.notEqual(result.cancelled, true);
  assert.equal(f.calls.applyStageResult, 1);
  assert.equal(f.calls.cancel.length + f.calls.hold.length, 0);
  const run = f.supabase.__writes.find((w) => w.table === "race_simulation_runs");
  const starters = JSON.stringify(run?.rows ?? []);
  assert.ok(!starters.includes('"a1"'), "den afregnede rytter starter ikke");
  // Hold A stiller ikke op og beholder sine rækker (frigives som "stillede ikke op", #6740).
  assert.equal(f.supabase.__writes.filter((w) => w.table === "race_entries" && w.op === "delete").length, 0);
});

test("#9231 etape 1 (dommer M1): en afregnet rytter på et hold, der starter, slettes lige før skrivningen", async () => {
  const entrants = [...ENTRANTS, entrant("b7", "B")];
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "b1", status: "complete" }], entrants });
  const result = await f.run();
  assert.notEqual(result.cancelled, true);
  const ops = f.supabase.__writes.map((w) => (w.table === "race_entries" && w.op === "delete" ? "delete" : w.op));
  const del = f.supabase.__writes.filter((w) => w.table === "race_entries" && w.op === "delete");
  assert.equal(del.length, 1);
  assert.deepEqual(del[0].filters, { race_id: "race-1", rider_id: ["b1"] });
  assert.equal(ops.indexOf("delete") + 1, ops.indexOf("apply"), "sletningen sker lige før etapens skrivning");
});

test("#9231 (Codex P1 #9244) en afregnet kaptajns rolle frigives før opfyldningen, så rolle-indekset ikke afviser", async () => {
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "b1", status: "complete" }] });
  f.supabase.__canned.race_entries = f.supabase.__canned.race_entries.map((r) => ({ ...r, race_role: r.rider_id === "b1" || r.rider_id === "a1" ? "captain" : "helper" }));
  await f.run();
  const roleUpdates = f.supabase.__writes.filter((w) => w.table === "race_entries" && w.op === "update");
  assert.deepEqual(roleUpdates.map((w) => w.obj), [{ race_role: "helper" }], "kun den afregnede leder sættes til hjælper, én gang");
  const ops = f.supabase.__writes.map((w) => (w.table === "race_entries" ? `${w.op}` : w.op));
  assert.ok(ops.indexOf("update") < ops.indexOf("apply"));
});

test("#9231 (Codex P1 #9244) ingen afregnede ledere: ingen rolle-skrivning", async () => {
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "b1", status: "complete" }] });
  await f.run();
  assert.equal(f.supabase.__writes.filter((w) => w.table === "race_entries" && w.op === "update").length, 0);
});

test("P8: en afregnet rytter sender feltet under gulvet, så etapen aflyses", async () => {
  const entrants = ENTRANTS.filter((entry) => entry.team_id === "A");
  assert.equal(entrants.length, 6);
  for (const now of ["2026-12-05T00:50:00Z", "2026-12-05T10:00:00Z"]) {
    const f = await freshStage({ stageIndex: 0, entrants, settlements: [{ rider_id: "a1", status: "complete" }] });
    const result = await f.run({ now: new Date(now) });
    assert.equal(result.cancelled, true);
    assert.equal(result.cancelReason, "missed_date");
    assert.deepEqual(f.calls.cancel, ["race-1"]);
    assert.equal(f.calls.applyStageResult, 0);
    assert.equal(f.calls.fatigue, 0);
    assert.equal(f.calls.hold.length, 0);
  }
});

test("#9231 etape 1: afregnes en startende efter at feltet blev bygget, venter etapen stille (ingen hold, ingen aflysning)", async () => {
  const f = await freshStage({ stageIndex: 0 });
  const err = await f.run({ stageDateGuard: async () => ({ tickDate: "2026-12-04", settled: 1, missing: 0, closing: false, overdue: false }) }).catch((e) => e);
  assert.match(err.message, /next try takes them out/);
  assert.equal(err.benign, true);
  assert.equal(err.status, 409);
  assert.equal(f.calls.applyStageResult + f.calls.cancel.length + f.calls.hold.length, 0);
});

test("#9231 etape 1 (dommer M1): et forsøg, der venter, sletter intet, så næste forsøg ser det samme felt", async () => {
  const entrants = [...ENTRANTS, entrant("b7", "B")];
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "a1", status: "complete" }, { rider_id: "b1", status: "complete" }], entrants });
  const err = await f.run({ stageDateGuard: async () => ({ tickDate: "2026-12-04", settled: 1, missing: 0, closing: false, overdue: false }) }).catch((e) => e);
  assert.equal(err.status, 409);
  assert.equal(f.supabase.__writes.filter((w) => w.table === "race_entries" && w.op === "delete").length, 0);
  assert.equal(f.supabase.__canned.race_entries.length, entrants.length, "hold A står stadig med sine rækker og får sin besked ved næste forsøg");
});

test("#9231 senere etape med afregnet dato: løbet holdes (ingen aflysning midt i løbet), intet skrives", async () => {
  const f = await freshStage({ stageIndex: 1, settlements: [{ rider_id: "b2", status: "complete" }, { rider_id: "b3", status: "complete" }] });
  await assert.rejects(f.run(), /stage 2: date 2026-12-04 already settled for 2 starter\(s\)/);
  assert.equal(f.calls.cancel.length, 0);
  assert.deepEqual(f.calls.hold, [{ stageNumber: 2, tickDate: "2026-12-04", settled: 2 }]);
  assert.equal(f.calls.applyStageResult, 0);
  assert.equal(f.calls.fatigue, 0);
});

test("#9231 kun afregninger der venter på afstemning: etapen køres som normalt", async () => {
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "a1", status: "needs_reconciliation" }] });
  const result = await f.run();
  assert.notEqual(result.cancelled, true);
  assert.equal(f.calls.applyStageResult, 1);
  assert.equal(f.calls.cancel.length + f.calls.hold.length, 0);
});

test("#9231 inden for 15 min af fristen: etape 1 venter på datoens afregning, senere etaper holdes", async () => {
  // Fristen for 4/12 er 5/12 02:00 dansk tid = 01:00Z. 00:50Z ligger inden for marginen.
  const closing = new Date("2026-12-05T00:50:00Z");
  const waiting = await freshStage({ stageIndex: 0 });
  waiting.supabase.__canned.training_date_work = [{ team_id: "A", expected_rider_ids: ["a1", "a2"] }];
  const err = await waiting.run({ now: closing }).catch((e) => e);
  assert.match(err.message, /waiting for the date close/);
  assert.equal(err.benign, true, "en forventet ventetid larmer ikke");
  assert.equal(waiting.calls.applyStageResult + waiting.calls.cancel.length + waiting.calls.hold.length, 0);
  // Kører afregningen ikke inden for 2 timer efter fristen, er det en systemfejl.
  const overdue = await freshStage({ stageIndex: 0 });
  overdue.supabase.__canned.training_date_work = [{ team_id: "A", expected_rider_ids: ["a1"] }];
  const late = await overdue.run({ now: new Date("2026-12-05T03:10:00Z") }).catch((e) => e);
  assert.match(late.message, /overdue/);
  assert.notEqual(late.benign, true);
  // Ryttere, datoen ikke forventer at afregne (AI-hold), holder ikke etapen tilbage.
  const aiOnly = await freshStage({ stageIndex: 0 });
  await aiOnly.run({ now: closing });
  assert.equal(aiOnly.calls.applyStageResult, 1);
  // Alle startende afregnet til afstemning: belastningen tages imod, etapen køres.
  const reconciled = await freshStage({ stageIndex: 0, settlements: ENTRANTS.map((e) => ({ rider_id: e.rider_id, status: "needs_reconciliation" })) });
  reconciled.supabase.__canned.training_date_work = [{ team_id: "A", expected_rider_ids: ["a1"] }];
  await reconciled.run({ now: closing });
  assert.equal(reconciled.calls.applyStageResult, 1);
  const later = await freshStage({ stageIndex: 1 });
  await assert.rejects(later.run({ now: closing }), /closes for settlement; race held/);
  assert.deepEqual(later.calls.hold, [{ stageNumber: 2, tickDate: "2026-12-04", settled: 0 }]);
  assert.equal(later.calls.applyStageResult, 0);
  const early = await freshStage({ stageIndex: 0 });
  await early.run({ now: new Date("2026-12-05T00:40:00Z") });
  assert.equal(early.calls.applyStageResult, 1, "før marginen køres etapen som normalt");
});

// ── #9248 (ejer 6/12: "alarm + Claude frigiver") ──
const RELEASED = (stageNumber, tickDate) => async () => ({ finalize_state: { condition_recovery_release: { stage_number: stageNumber, tick_date: tickDate, released_at: "2026-12-06T10:00:00Z" } } });
const AFTER_DEADLINE = new Date("2026-12-06T10:05:00Z");

test("#9248 frigivet etape efter datoen: alle afregnet til afstemning, etapen køres én gang", async () => {
  const f = await freshStage({ stageIndex: 1, settlements: ENTRANTS.map((e) => ({ rider_id: e.rider_id, status: "needs_reconciliation" })) });
  await f.run({ now: AFTER_DEADLINE, readFinalizeStateFn: RELEASED(2, "2026-12-04") });
  assert.equal(f.calls.applyStageResult, 1);
  assert.equal(f.calls.hold.length, 0);
});

test("#9248 uden frigivelse holdes en senere etape efter datoen stadig (intet køres automatisk)", async () => {
  const f = await freshStage({ stageIndex: 1, settlements: ENTRANTS.map((e) => ({ rider_id: e.rider_id, status: "needs_reconciliation" })) });
  await assert.rejects(f.run({ now: AFTER_DEADLINE }), /race held/);
  assert.equal(f.calls.applyStageResult, 0);
  assert.equal(f.calls.hold.length, 1);
});

test("#9248 frigivelsen gælder kun netop den etape og dato, og aldrig med en færdig afregning", async () => {
  const reconciled = ENTRANTS.map((e) => ({ rider_id: e.rider_id, status: "needs_reconciliation" }));
  const otherDate = await freshStage({ stageIndex: 1, settlements: reconciled });
  await assert.rejects(otherDate.run({ now: AFTER_DEADLINE, readFinalizeStateFn: RELEASED(2, "2026-12-03") }), /race held/);
  const otherStage = await freshStage({ stageIndex: 1, settlements: reconciled });
  await assert.rejects(otherStage.run({ now: AFTER_DEADLINE, readFinalizeStateFn: RELEASED(3, "2026-12-04") }), /race held/);
  const final = await freshStage({ stageIndex: 1, settlements: [...reconciled.slice(1), { rider_id: ENTRANTS[0].rider_id, status: "complete" }] });
  await assert.rejects(final.run({ now: AFTER_DEADLINE, readFinalizeStateFn: RELEASED(2, "2026-12-04") }), /already settled for 1 starter/);
  for (const f of [otherDate, otherStage, final]) assert.equal(f.calls.applyStageResult, 0);
});

test("#9248 frigivet, men en forventet startende er ikke afregnet endnu: holdes igen", async () => {
  const f = await freshStage({ stageIndex: 1, settlements: ENTRANTS.slice(1).map((e) => ({ rider_id: e.rider_id, status: "needs_reconciliation" })) });
  f.supabase.__canned.training_date_work = [{ team_id: ENTRANTS[0].team_id, expected_rider_ids: [ENTRANTS[0].rider_id] }];
  await assert.rejects(f.run({ now: AFTER_DEADLINE, readFinalizeStateFn: RELEASED(2, "2026-12-04") }), /race held/);
  assert.equal(f.calls.applyStageResult, 0);
});

// Krav d (dirigent 7/12): flere danske datoer. Etape 2 ligger 4/12, etape 3 ligger 5/12.
test("#9248 krav d: en frigivelse for etape 2 den 4/12 åbner aldrig etape 3 den 5/12", async () => {
  const STAGES_3 = [...STAGES_2, { stage_number: 3, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat }];
  const reconciled = ENTRANTS.map((e) => ({ rider_id: e.rider_id, status: "needs_reconciliation" }));
  // Etape 2 (4/12) er frigivet og køres. Motorens næste tilstand bærer ikke markeringen med.
  const stage2 = await freshStage({ stageIndex: 1, settlements: reconciled, profiles: STAGES_3 });
  const states = [];
  await stage2.run({ now: AFTER_DEADLINE, readFinalizeStateFn: RELEASED(2, "2026-12-04"), writeFinalizeStateFn: async (args) => { states.push(args); return true; } });
  assert.equal(stage2.calls.applyStageResult, 1);
  assert.ok(states.length > 0, "motoren skrev sin finaliseringstilstand");
  assert.ok(states.every((x) => !JSON.stringify(x).includes("condition_recovery_release")), "frigivelsen forsvinder ved næste trin");
  // Etape 3 (5/12) efter sin frist: også hvis 4/12-markeringen mod forventning stod tilbage, holdes løbet.
  const stage3 = await freshStage({ stageIndex: 2, settlements: reconciled, profiles: STAGES_3, scheduledAt: "2026-12-05T14:20:00Z" });
  await assert.rejects(stage3.run({ now: new Date("2026-12-06T10:05:00Z"), readFinalizeStateFn: RELEASED(2, "2026-12-04") }), /date 2026-12-05 closes for settlement; race held/);
  assert.equal(stage3.calls.applyStageResult, 0);
  assert.deepEqual(stage3.calls.hold, [{ stageNumber: 3, tickDate: "2026-12-05", settled: 0 }]);
  // Og en markering for etape 3, men dato 4/12, åbner heller ikke 5/12.
  const wrongDate = await freshStage({ stageIndex: 2, settlements: reconciled, profiles: STAGES_3, scheduledAt: "2026-12-05T14:20:00Z" });
  await assert.rejects(wrongDate.run({ now: new Date("2026-12-06T10:05:00Z"), readFinalizeStateFn: RELEASED(3, "2026-12-04") }), /race held/);
  assert.equal(wrongDate.calls.applyStageResult, 0);
  // Kun en frigivelse for netop (etape 3, 5/12) kører den.
  const right = await freshStage({ stageIndex: 2, settlements: reconciled, profiles: STAGES_3, scheduledAt: "2026-12-05T14:20:00Z" });
  await right.run({ now: new Date("2026-12-06T10:05:00Z"), readFinalizeStateFn: RELEASED(3, "2026-12-05") });
  assert.equal(right.calls.applyStageResult, 1);
});

test("#9231 dry-run tjekker aldrig og aflyser aldrig", async () => {
  const f = await freshStage({ stageIndex: 0, settlements: [{ rider_id: "a1", status: "complete" }] });
  let guarded = false;
  await f.run({ dryRun: true, stageDateGuard: async () => { guarded = true; return { tickDate: "x", settled: 9 }; } });
  assert.equal(guarded, false);
  assert.equal(f.calls.cancel.length, 0);
});

test("#9231 allerede skrevet etape, hvis belastning afvises efter afregningen: løbet holdes én gang og kaster", async () => {
  const holds = [];
  const result = await runWithCrashAfter(null, {
    normalized: true, failLoadOnce: true, loadError: "Race load arrived after date settlement",
    extraDeps: { holdSettledDate: async (args) => { holds.push({ stageNumber: args.stageNumber }); return true; } },
  }).catch((err) => ({ err }));
  // Første kørsel: write sker, fatigue afvises → holdet sættes. (Harnessens andet tick
  // lykkes, fordi den falske ledger kun fejler første gang; i prod stopper scheduleren der.)
  assert.deepEqual(holds, [{ stageNumber: 2 }]);
  assert.match(result.firstError?.message ?? "", /after date settlement/);
  assert.equal(result.firstDone.includes("fatigue"), false, "fatigue markeres ikke som kørt");
  assert.equal(result.counts.applyStageResult, 1, "resultater skrives aldrig igen");
});

test("Sentry CYCLINGZONE-BV: fatigue-holdet får dato og antal fra datovagten; fejler opslaget, holdes løbet alligevel", async () => {
  const holds = [];
  const hold = async (args) => { holds.push({ tickDate: args.tickDate, settled: args.settled }); return true; };
  let guardCalls = 0;
  await runWithCrashAfter(null, {
    normalized: true, failLoadOnce: true, loadError: "Race load arrived after date settlement",
    // Første opslag er tjekket før skrivning (datoen åben); det næste er fatigue-holdets.
    extraDeps: { holdSettledDate: hold, stageDateGuard: async () => ({ tickDate: "2026-12-05", settled: guardCalls++ === 0 ? 0 : 3, missing: 0, closing: false }) },
  }).catch(() => {});
  assert.deepEqual(holds, [{ tickDate: "2026-12-05", settled: 3 }]);
  holds.length = 0;
  guardCalls = 0;
  await runWithCrashAfter(null, {
    normalized: true, failLoadOnce: true, loadError: "Race load arrived after date settlement",
    extraDeps: { holdSettledDate: hold, stageDateGuard: async () => {
      if (guardCalls++ === 0) return { tickDate: "2026-12-05", settled: 0, missing: 0, closing: false };
      throw new Error("lookup down");
    } },
  }).catch(() => {});
  assert.deepEqual(holds, [{ tickDate: null, settled: null }]);
});

test("#9231 en anden ledger-fejl holder ikke løbet (det kan lykkes ved næste forsøg)", async () => {
  const holds = [];
  await runWithCrashAfter(null, { normalized: true, failLoadOnce: true,
    extraDeps: { holdSettledDate: async () => { holds.push(1); return true; } } });
  assert.equal(holds.length, 0);
});

// ── #9684: etapen med sin egen lås. Samme afslutning, men hver skrivning går gennem låsen. ──
const lostClaim = () => Object.assign(new Error("Stage ownership changed"), { status: 409, benign: true, stageClaimLost: true });

/** En lås, der skriver ned, hvad den bliver bedt om. `fail(action, state)` kan kaste. */
function recordingClaim({ fail = () => {} } = {}) {
  const log = [];
  const call = async (action, detail) => { log.push([action, detail]); fail(action, detail); return true; };
  return {
    log,
    renew: () => call("renew"),
    checkpoint: (state) => call("checkpoint", state && [...(state.done ?? []), ...(state.condition_recovery_hold ? ["hold"] : [])]),
    complete: (total) => call("complete", total),
    cancel: (action) => () => call(action).then(() => "cancelled"),
    resultClient: { through: "claim" },
  };
}

async function runWithClaim(claim, extraDeps = {}) {
  const used = [], unfenced = [];
  const result = await runWithCrashAfter(null, { extraDeps: {
    stageClaim: claim,
    applyStageResult: async (client, { resultRows }) => { used.push(client); return { lockWon: true, rowsImported: resultRows.length }; },
    writeFinalizeStateFn: async (...args) => { unfenced.push(args); return true; },
    ...extraDeps,
  } }).catch((error) => ({ error }));
  return { ...result, used, unfenced };
}

test("#9684: resultat, markeringer og afslutning går gennem låsen, i samme rækkefølge som uden", async () => {
  const claim = recordingClaim();
  const { firstError, used, unfenced, racesRow } = await runWithClaim(claim);
  assert.equal(firstError, null);
  assert.equal(used[0], claim.resultClient);
  assert.deepEqual(unfenced, [], "ingen markering uden om låsen");
  assert.equal(racesRow.status, "scheduled", "ingen status uden om låsen");
  const first = claim.log.slice(0, claim.log.findIndex(([action, state]) => action === "checkpoint" && state === null) + 1);
  const marks = first.filter(([action]) => action === "checkpoint").map(([, state]) => state?.at(-1) ?? null);
  assert.deepEqual(marks, [...FINAL_STAGE_STEPS, null]);
  assert.deepEqual(first.filter(([action]) => action === "complete"), [["complete", 2]]);
  const at = (action, step) => first.findIndex(([a, state]) => a === action && (!step || state?.at(-1) === step));
  assert.ok(at("checkpoint", "notify") < at("complete") && at("complete") < at("checkpoint", "status-flush"));
});

test("#9684: en netværksfejl på markeringen efter beskeden sender den ikke igen og standser ikke etapen", async () => {
  let failed = 0, sent = 0;
  const claim = recordingClaim({ fail: (action, state) => {
    if (action === "checkpoint" && state?.at(-1) === "notify" && failed === 0) { failed = 1; throw new Error("fetch failed"); }
  } });
  const { firstError } = await runWithClaim(claim, { notifyDiscord: async () => { sent += 1; } });
  assert.equal(firstError, null);
  assert.equal(failed, 1);
  assert.equal(sent, 2, "harnessen kører etapen to gange, så én besked pr. kørsel");
  assert.ok(claim.log.some(([action, state]) => action === "checkpoint" && state?.includes("notify") && state.at(-1) === "status-flush"), "næste markering bærer trinnet med");
});

test("#9684: et tabt ejerskab standser etapen dér, hvor det opdages", async () => {
  for (const step of ["write", "enrichment", "notify"]) {
    const claim = recordingClaim({ fail: (action, state) => { if (action === "checkpoint" && state?.at(-1) === step) throw lostClaim(); } });
    const { error, firstError } = await runWithClaim(claim);
    assert.equal((error ?? firstError).stageClaimLost, true, step);
    assert.equal(claim.log.some(([action]) => action === "complete"), false, step);
  }
  const mismatch = recordingClaim({ fail: (action) => { if (action === "checkpoint") throw Object.assign(new Error("Stage progress mismatch"), { code: "P9686" }); } });
  assert.equal((await runWithClaim(mismatch)).error.code, "P9686", "fremdrift, der ikke passer, skal ses");
});

test("#9684: datospærren og aflysningen skriver gennem låsen", async () => {
  const held = await freshStage({ stageIndex: 1, settlements: [{ rider_id: "b2", status: "complete" }] });
  const claim = recordingClaim();
  await assert.rejects(held.run({ stageClaim: claim, holdSettledDate: undefined }), /race held/);
  assert.deepEqual(claim.log.at(-1), ["checkpoint", ["hold"]]);
  assert.equal(held.supabase.__writes.some((w) => w.table === "races" && w.op === "update"), false);

  const entrants = ENTRANTS.slice(0, 1);
  const empty = await freshStage({ stageIndex: 0, entrants, settlements: [{ rider_id: "a1", status: "complete" }] });
  const other = recordingClaim();
  assert.equal((await empty.run({ stageClaim: other, cancelMissedDate: undefined })).cancelReason, "missed_date");
  assert.ok(other.log.some(([action]) => action === "cancel_race_missed_date"));
  const noField = await freshStage({ stageIndex: 0, entrants: [], settlements: [] });
  const third = recordingClaim();
  assert.equal((await noField.run({ stageClaim: third, cancelEmptyRace: undefined })).cancelled, true);
  assert.ok(third.log.some(([action]) => action === "cancel_race_without_field"));
});
