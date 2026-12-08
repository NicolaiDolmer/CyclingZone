// Balance-drift-vagt (#2414) — I/O-adapter + cron-entrypoint.
//
// Natligt job: beregner GÅRSDAGENS (UTC-kalenderdag) dominans/varians-metrikker
// fra ÆGTE prod-resultater (race_results + race_simulation_runs +
// race_simulation_rider_scores + race_incidents), klassificerer dem mod de
// kanoniske bånd (balanceDriftMetrics.js — kopieret fra simulateSeasonDryRun.js's
// DOMINANCE_TARGETS + raceDryRunOracles.js's DEFAULT_INCIDENT_TARGETS), persisterer
// én række i race_balance_drift_daily (admin-tabellen/trenden læser DERFRA — ingen
// genberegning nødvendig ved side-load) og sender en Discord-alarm hvis et bånd har
// været rødt i 3+ på hinanden følgende dage (#2397: ingen alarm på enkeltdage).
//
// READ-ONLY mod prod: INGEN insert/update/delete på race_results/race_simulation_*/
// race_incidents — kun SELECT. Den eneste skrivning er upsert til den NYE
// race_balance_drift_daily-tabel (dette jobs egen tilstand).
//
// Ren beregning (computeDayMetrics/classifyDay/findConsecutiveBreaches) er adskilt
// i balanceDriftMetrics.js så kernen er 100% unit-testbar uden supabase-mock
// (samme mønster som stallWatchdog.js's evaluateStallFindings/fetchWatchdogState-split).

import { fetchAllRows, fetchAllRowsKeyset } from "./supabasePagination.js";
import {
  computeDayMetrics,
  classifyDay,
  findConsecutiveBreaches,
  evaluateBreachAlert,
  foldRiderWindowRows,
  computeTierBreakdown,
  computeShare4PlusRaceSnapshot,
  poolClusterCorrectedShare4Plus,
  classifyTierBreakdown,
  computeV4DayMetrics,
  classifyV4Day,
  findConsecutiveV4Breaches,
  formatBreachAlert,
  ENGINE_SERIES_V4,
  BALANCE_DRIFT_TUNING,
} from "./balanceDriftMetrics.js";
import { withOpsMention } from "./opsWebhook.js";
import { markOwnerAlert } from "./ownerAlertRouting.js";
import { shouldAlertOnChange } from "./opsAlertDedupe.js";
import { ENGINE_VERSION_V4 } from "./raceEngineV4Bridge.js";

const ENGINE_VERSION_V3 = 2; // #2414: race_simulation_runs.engine_version=2 er den DB-interne værdi for "race v3" (flippet 12/7 — se seneste engine_version-skift i prod).
//
// #5516: v4 har nu sin EGEN serie (fetchV4DayInputs nedenfor → metrics.v4 /
// statuses.v4). Det ændrer intet ved v3-serien herunder: dens filter forbliver
// engine_version=2, og de to serier blandes aldrig. Begrundelsen nedenfor for
// hvorfor v3-serien ikke må tage engine_version=4 med gælder uændret.
//
// BEVIDST v3-ONLY (#3855, løbsmotor v4): filteret udvides IKKE til engine_version=4.
// Vagten folder race_simulation_rider_scores.components (terrain/team/work_cost/
// dayform/...) til dominans- og varians-metrikker, og v4 producerer INGEN
// score-komponenter — raceRunner udelader derfor bevidst riderScores for v4-runs.
// Tog vi 4 med i filteret, ville hver v4-etape blive en run UDEN scores:
// observations tomme, båndene ville se grønne ud fordi der intet er at måle.
// Det er værre end at måle på færre løb.
//
// KONSEKVENS (løst af #5516, vej b): den dag race_engine_v4 er ON for alle løb,
// ser v3-serien ingenting — men v4-serien (fetchV4DayInputs) måler de samme
// dominans-/DNF-metrikker direkte fra race_results + evner + race_incidents.
//
// #4879 (bro-paritet, 6/9): v4 SKRIVER nu race_incidents — uheldstrappen
// (#2944) og tidsgrænsen (#2582). Uheldsraten nedenfor forbliver alligevel
// v3-only, og det er tilsigtet: `incidentsByStage` filtreres på `stageKeySet`,
// som udelukkende bygges af dagens engine_version=2-runs. En v4-etape har
// ingen run i det sæt, så dens incident-rækker tælles aldrig med. Uden det
// filter ville v4's uheld blive lagt oven i et v3-etapetal og forskyde båndet
// uden at nogen kunne se hvorfra. v4's uheld tælles i stedet i v4-serien
// (#5516), filtreret på v4-runsenes egne etaper.
const ROLLING_WINDOW_DAYS = 14;
const BALANCE_DRIFT_ALERT_KEY = "balance-drift-breach"; // #2730: nøgle i ops_alert_state for edge-triggered dedup

function dayBoundsUtc(dateStr) {
  const start = `${dateStr}T00:00:00.000Z`;
  const endDate = new Date(Date.parse(start) + 86_400_000);
  return { start, end: endDate.toISOString() };
}

function toDateStr(d) {
  return d.toISOString().slice(0, 10);
}

/**
 * Hent alle rå rækker for ÉN UTC-kalenderdag og fold dem til computeDayMetrics()-
 * inputtet. Ren I/O — ingen klassifikation/bånd-logik her.
 *
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {string} dateStr  YYYY-MM-DD (UTC-kalenderdag)
 * @returns {Promise<Parameters<typeof computeDayMetrics>[0]>}
 */
export async function fetchDayInputs(supabase, dateStr) {
  const { start, end } = dayBoundsUtc(dateStr);

  const runs = await fetchAllRows(() =>
    supabase
      .from("race_simulation_runs")
      .select("id, race_id, stage_number, entrant_snapshot, created_at")
      .eq("engine_version", ENGINE_VERSION_V3)
      .gte("created_at", start)
      .lt("created_at", end)
      .order("id")
  );

  if (runs.length === 0) {
    // #4232: feltnavnene her SKAL matche normal-grenens return nederst i
    // funktionen. Den tomme gren hed feltet `incidentObservations`, mens
    // runBalanceDriftWatch læser `inputs.incidentObservationsInput` — på hver
    // løbsfri dag (sæsonpause) blev det `undefined.map()`, og vagten crashede
    // FØR computeDayMetrics, så dagens række aldrig blev skrevet.
    return {
      observations: [], incidentObservationsInput: [],
      winsByRider: new Map(), startsByRider: new Map(),
      jourSansHits: 0, riderStageCount: 0, breakawayWins: 0, breakawayEligibleStages: 0,
      skippedNullRiderRows: 0,
    };
  }

  const runIds = runs.map((r) => r.id);
  const runById = new Map(runs.map((r) => [r.id, r]));
  const stageKeySet = new Set(runs.map((r) => `${r.race_id}:${r.stage_number}`));
  const raceIds = [...new Set(runs.map((r) => r.race_id))];

  const scores = await fetchAllRows(() =>
    supabase
      .from("race_simulation_rider_scores")
      .select("run_id, rider_id, rank, components")
      .in("run_id", runIds)
      .order("run_id")
  );

  // team_id kommer fra race_results (ikke persisteret i rider_scores) — hentet
  // for de samme (race_id, stage_number)-par som dagens runs, resultattype 'stage'.
  const dayResults = await fetchAllRows(() =>
    supabase
      .from("race_results")
      .select("race_id, stage_number, rider_id, team_id, rank, in_breakaway")
      .eq("result_type", "stage")
      .in("race_id", raceIds)
      .order("race_id")
  );

  // #2557: tier pr. etape, så dagens metrikker også kan brydes ned pr. tier.
  // Aggregatet skjulte i 3 uger at tier 3 var for forudsigelig mens tier 1/2/4
  // var for tilfældig — se computeTierBreakdown()'s header. races.league_division_id
  // → league_divisions.tier; ukendt/NULL ⇒ tier null (grupperes som "unknown",
  // aldrig gættet).
  const raceRows = await fetchAllRows(() =>
    supabase.from("races").select("id, league_division_id").in("id", raceIds).order("id")
  );
  const divisionRows = await fetchAllRows(() =>
    supabase.from("league_divisions").select("id, tier").order("id")
  );
  const tierByPoolId = new Map((divisionRows || []).map((d) => [d.id, d.tier]));
  const tierByRaceId = new Map(
    (raceRows || []).map((r) => [r.id, tierByPoolId.get(r.league_division_id) ?? null])
  );

  const teamByKey = new Map(); // `${race_id}:${stage_number}:${rider_id}` -> team_id|null
  const winnerBreakawayByStage = new Map(); // `${race_id}:${stage_number}` -> boolean (rank=1 in_breakaway)
  for (const r of dayResults) {
    const stageKey = `${r.race_id}:${r.stage_number}`;
    if (!stageKeySet.has(stageKey)) continue; // #1844-agtig sikkerhed: kun dagens etaper
    teamByKey.set(`${stageKey}:${r.rider_id}`, r.team_id ?? null);
    if (r.rank === 1) winnerBreakawayByStage.set(stageKey, !!r.in_breakaway);
  }

  // ── observations (favorit-win/podium/hold-koncentration) ──────────────────
  const scoresByRun = new Map();
  for (const s of scores) {
    if (!scoresByRun.has(s.run_id)) scoresByRun.set(s.run_id, []);
    scoresByRun.get(s.run_id).push(s);
  }

  const observations = [];
  let jourSansHits = 0;
  let riderStageCount = 0;
  for (const [runId, runScores] of scoresByRun.entries()) {
    const run = runById.get(runId);
    if (!run) continue;
    const stageKey = `${run.race_id}:${run.stage_number}`;
    const ranked = runScores.map((s) => ({
      rider_id: s.rider_id,
      rank: s.rank,
      team_id: teamByKey.get(`${stageKey}:${s.rider_id}`) ?? null,
      components: s.components || {},
    }));
    // observeRace importeres bevidst IKKE her — vi bygger kun input-formatet;
    // balanceDriftWatchOrchestrate (nedenfor) kalder den pure lib.
    observations.push({
      ranked,
      terrain: undefined,
      __stageKey: stageKey,
      tier: tierByRaceId.get(run.race_id) ?? null, // #2557
      raceId: run.race_id, // #2557 afsnit 5b — klynge-enhed til cluster-korrigeret SE
    });

    for (const s of runScores) {
      riderStageCount++;
      const jourSans = s.components?.jour_sans;
      if (typeof jourSans === "number" && jourSans < 0) jourSansHits++;
    }
  }

  // ── incidents ────────────────────────────────────────────────────────────
  const incidents = await fetchAllRows(() =>
    supabase
      .from("race_incidents")
      .select("race_id, stage_number, outcome")
      .in("race_id", raceIds)
      .order("race_id")
  );
  const incidentsByStage = new Map();
  for (const i of incidents) {
    const stageKey = `${i.race_id}:${i.stage_number}`;
    if (!stageKeySet.has(stageKey)) continue;
    if (!incidentsByStage.has(stageKey)) incidentsByStage.set(stageKey, []);
    incidentsByStage.get(stageKey).push(i);
  }

  const incidentObservationsInput = [];
  for (const run of runs) {
    const stageKey = `${run.race_id}:${run.stage_number}`;
    const fieldSize = Array.isArray(run.entrant_snapshot) ? run.entrant_snapshot.length : 0;
    incidentObservationsInput.push({
      incidents: incidentsByStage.get(stageKey) || [],
      fieldSize,
    });
  }

  // ── breakaway-sejre ─────────────────────────────────────────────────────
  let breakawayWins = 0;
  let breakawayEligibleStages = 0;
  for (const stageKey of stageKeySet) {
    if (!winnerBreakawayByStage.has(stageKey)) continue;
    breakawayEligibleStages++;
    if (winnerBreakawayByStage.get(stageKey)) breakawayWins++;
  }

  // ── 14-dages rullende win-rate pr. rytter (maxRiderWinRate) ────────────────
  const windowStart = new Date(Date.parse(start) - (ROLLING_WINDOW_DAYS - 1) * 86_400_000).toISOString();
  // #4010: keyset-pagineret på `id`, ikke offset-pagineret på `rider_id`.
  //
  // To ting var galt. `rider_id` er ikke unik, så offset-paginering over den kan
  // tabe eller duplikere rækker på tværs af sidegrænser (samme fejlklasse som
  // sponsorRaceDayIncome.js:42 advarer imod). Og offsettet gjorde gennemløbet
  // kvadratisk: målt plan for ÉN side af 1000 rækker var 376.260 buffere og
  // 427 ms, hvilket over 65 sider blev til 594 s DB-tid og 3,3 TB
  // buffer-trafik i døgnet — 11,4 % af al eksekveringstid på databasen.
  //
  // `id` er UUID, unik og NOT NULL, så den er et gyldigt keyset-anker.
  // foldRiderWindowRows tæller pr. rytter og er rækkefølge-uafhængig, så det
  // ændrede sorteringsanker påvirker ikke resultatet.
  //
  // Indekset der gør sidefiltret billigt:
  // database/2026-08-20-race-results-stage-window-index.sql
  const windowRows = await fetchAllRowsKeyset(
    (after) => {
      let q = supabase
        .from("race_results")
        .select("id, rider_id, rank")
        .eq("result_type", "stage")
        .gte("imported_at", windowStart)
        .lt("imported_at", end)
        .order("id", { ascending: true });
      if (after) q = q.gt("id", after);
      return q;
    },
    { keyColumn: "id" },
  );
  // #2731: NULL-rider_id-værnet ligger i den pure lib (unit-testbar uden
  // supabase-mock, samme mønster som resten af filen).
  const { winsByRider, startsByRider, skippedNullRiderRows } = foldRiderWindowRows(windowRows);

  return {
    observations,
    incidentObservationsInput,
    winsByRider,
    startsByRider,
    jourSansHits,
    riderStageCount,
    breakawayWins,
    breakawayEligibleStages,
    skippedNullRiderRows,
  };
}

// ── #5516: v4-serien ─────────────────────────────────────────────────────────
//
// Modulerne indlæses DYNAMISK og KUN når dagen har mindst én v4-run: v4-kernen
// er TypeScript (Node 24's type-stripping), og favorit-definitionen bor i
// harnessets observeStageV4 (backend/scripts/lib/headToHeadObservers.js — den
// SAMME funktion headToHeadAnchors.scoreDominance bruger til favorite_win_rate-
// ankeret). En dag uden v4-runs loader derfor ikke ét v4-modul, præcis som
// raceEngineV4Bridge.loadRaceEngineV4 aldrig loader noget med flaget slukket.
const V4_SERIES_MODULE_URLS = Object.freeze({
  observers: new URL("../scripts/lib/headToHeadObservers.js", import.meta.url).href,
  tuning: new URL("./engine/v4/tuning.ts", import.meta.url).href,
  entrants: new URL("./engine/v4/adapters/entrantAdapter.ts", import.meta.url).href,
  abilities: new URL("./abilityRegistry.js", import.meta.url).href,
});

// PostgREST .in() lægger id-listen i URL'en; en dags v4-felt kan være flere
// tusinde ryttere. Samme chunk-størrelse som raceRunner.selectInChunks.
const IN_CHUNK_SIZE = 200;

async function loadV4SeriesModules(importModule) {
  const [observers, tuning, entrants, abilities] = await Promise.all([
    importModule(V4_SERIES_MODULE_URLS.observers),
    importModule(V4_SERIES_MODULE_URLS.tuning),
    importModule(V4_SERIES_MODULE_URLS.entrants),
    importModule(V4_SERIES_MODULE_URLS.abilities),
  ]);
  return {
    observeStageV4: observers.observeStageV4,
    tuning: tuning.RACE_V4_TUNING,
    entrantFromAbilitiesRow: entrants.entrantFromAbilitiesRow,
    abilityKeys: abilities.REGISTRY_ABILITY_KEYS,
  };
}

async function fetchInChunks(supabase, table, columns, inColumn, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + IN_CHUNK_SIZE);
    out.push(...await fetchAllRows(() =>
      supabase.from(table).select(columns).in(inColumn, chunk).order(inColumn)
    ));
  }
  return out;
}

const stageKeyOf = (raceId, stageNumber) => `${raceId}:${stageNumber || 1}`;

/**
 * #5516 — hent ÉN UTC-kalenderdags v4-runs (engine_version=4) og byg v4-seriens
 * observationer. Returnerer `null` når dagen ingen v4-runs har — kalderen
 * skriver så ingen v4-nøgle, og rækken er bit-identisk med før.
 *
 * Kilderne er det v4 rent faktisk persisterer: race_results (placering + hold),
 * rider_derived_abilities (evner → favorit), race_stage_profiles (finale_type →
 * favorittens demand-vektor) og race_incidents (DNF). Ingen skrivning.
 *
 * STARTFELTET pr. etape = etapens resultatrækker + de ryttere der udgik PÅ
 * etapen (race_incidents med outcome='abandon'). En udgået rytter får ingen
 * resultatrække (broen udelader ham, #4879), men han startede — og i motoren/
 * harnesset står han sidst i resultatlisten og kan stadig være favorit. Uden
 * ham ville en favorit der styrtede ud blive erstattet af næstbedste finisher,
 * og favorit-raten ville pege opad. Tidsgrænse-ryttere (kind='time_limit')
 * placeres før de udgåede, som i motorens egen rækkefølge.
 *
 * Forbehold: evnerne er rytterens NUVÆRENDE rider_derived_abilities (der findes
 * intet evne-snapshot pr. etape). Vagten kører for i går, så forskellen er
 * højst ét døgns træning.
 *
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {string} dateStr  YYYY-MM-DD (UTC-kalenderdag)
 * @param {{importModule?: (href:string) => Promise<any>}} [opts]
 * @returns {Promise<null | {
 *   observations: Array<object>,
 *   incidentObservationsInput: Array<{incidents:Array, fieldSize:number}>,
 *   timeLimitObservationsInput: Array<{incidents:Array, fieldSize:number}>,
 *   stages: number,
 * }>}
 */
export async function fetchV4DayInputs(supabase, dateStr, { importModule = (href) => import(href) } = {}) {
  const { start, end } = dayBoundsUtc(dateStr);

  const runs = await fetchAllRows(() =>
    supabase
      .from("race_simulation_runs")
      .select("id, race_id, stage_number, entrant_snapshot, created_at")
      .eq("engine_version", ENGINE_VERSION_V4)
      .gte("created_at", start)
      .lt("created_at", end)
      .order("id")
  );
  if (runs.length === 0) return null;

  // Én run pr. etape. persistRuns er idempotent pr. (race_id, stage_number),
  // men skulle der alligevel ligge to, må de ikke tælle etapen to gange —
  // resultaterne findes kun én gang. Seneste created_at vinder (id som tie-break).
  const runByStage = new Map();
  for (const run of runs) {
    const key = stageKeyOf(run.race_id, run.stage_number);
    const prev = runByStage.get(key);
    const newer = !prev
      || String(run.created_at) > String(prev.created_at)
      || (String(run.created_at) === String(prev.created_at) && String(run.id) > String(prev.id));
    if (newer) runByStage.set(key, run);
  }
  const stageKeys = [...runByStage.keys()].sort();
  const raceIds = [...new Set(runs.map((r) => r.race_id))];
  const stageNumbers = [...new Set(runs.map((r) => r.stage_number || 1))];

  const modules = await loadV4SeriesModules(importModule);

  // Ikke filtreret på stage_number i SQL: en endagsløbs-række med NULL
  // stage_number skal nå frem til stageKeyOf's `|| 1` (samme regel som
  // profilerne nedenfor). Etape-filtret sker i hukommelsen på runByStage.
  const dayResults = await fetchAllRows(() =>
    supabase
      .from("race_results")
      .select("id, race_id, stage_number, rider_id, team_id, rank")
      .eq("result_type", "stage")
      .in("race_id", raceIds)
      .order("id")
  );
  const incidents = await fetchAllRows(() =>
    supabase
      .from("race_incidents")
      .select("id, race_id, stage_number, rider_id, kind, outcome")
      .in("race_id", raceIds)
      .in("stage_number", stageNumbers)
      .order("id")
  );
  // Ikke filtreret på stage_number: et endagsløbs profil kan bære NULL, som
  // raceRunner læser som etape 1 (samme `|| 1` som stageKeyOf).
  const profiles = await fetchAllRows(() =>
    supabase
      .from("race_stage_profiles")
      .select("id, race_id, stage_number, profile_type, finale_type")
      .in("race_id", raceIds)
      .order("id")
  );

  const resultsByStage = new Map();
  for (const r of dayResults) {
    const key = stageKeyOf(r.race_id, r.stage_number);
    if (!runByStage.has(key) || r.rider_id == null) continue;
    if (!resultsByStage.has(key)) resultsByStage.set(key, []);
    resultsByStage.get(key).push(r);
  }
  const incidentsByStage = new Map();
  for (const i of incidents) {
    const key = stageKeyOf(i.race_id, i.stage_number);
    if (!runByStage.has(key)) continue;
    if (!incidentsByStage.has(key)) incidentsByStage.set(key, []);
    incidentsByStage.get(key).push(i);
  }
  const profileByStage = new Map(profiles.map((p) => [stageKeyOf(p.race_id, p.stage_number), p]));

  // Startfeltet pr. etape (se funktionens header).
  const fieldByStage = new Map();
  const riderIds = new Set();
  for (const key of stageKeys) {
    const finishers = [...(resultsByStage.get(key) || [])].sort((a, b) => a.rank - b.rank);
    if (finishers.length === 0) continue; // ingen resultater ⇒ intet at observere
    const finisherIds = new Set(finishers.map((r) => r.rider_id));
    const outOfRace = (incidentsByStage.get(key) || [])
      .filter((i) => i.outcome === "abandon" && i.rider_id != null && !finisherIds.has(i.rider_id));
    const timeLimitIds = [...new Set(outOfRace.filter((i) => i.kind === "time_limit").map((i) => i.rider_id))].sort();
    const abandonedIds = [...new Set(outOfRace.filter((i) => i.kind !== "time_limit").map((i) => i.rider_id))]
      .filter((id) => !timeLimitIds.includes(id))
      .sort();
    let nextRank = Math.max(...finishers.map((r) => r.rank)) + 1;
    const results = [
      ...finishers.map((r) => ({ rider_id: r.rider_id, rank: r.rank })),
      ...[...timeLimitIds, ...abandonedIds].map((riderId) => ({ rider_id: riderId, rank: nextRank++ })),
    ];
    for (const r of results) riderIds.add(r.rider_id);
    fieldByStage.set(key, {
      results,
      teamByRider: new Map(finishers.map((r) => [r.rider_id, r.team_id ?? null])),
    });
  }

  const abilityRows = await fetchInChunks(
    supabase,
    "rider_derived_abilities",
    ["rider_id", ...modules.abilityKeys].join(", "),
    "rider_id",
    [...riderIds].sort(),
  );
  const abilityRowByRider = new Map(abilityRows.map((a) => [a.rider_id, a]));

  const observations = [];
  for (const key of stageKeys) {
    const field = fieldByStage.get(key);
    if (!field) continue;
    const run = runByStage.get(key);
    const profile = profileByStage.get(key);
    // Kun .abilities læses af observeStageV4 — samme Entrant-normalisering
    // (entrantAdapter) som motoren og harnesset, ingen parallel evne-skala.
    const entrants = {};
    for (const r of field.results) {
      const row = abilityRowByRider.get(r.rider_id);
      if (row) entrants[r.rider_id] = modules.entrantFromAbilitiesRow(row, { riderId: r.rider_id });
    }
    observations.push(modules.observeStageV4({
      results: field.results,
      entrants,
      teamByRider: field.teamByRider,
      route: { finale_type: profile?.finale_type ?? null },
      tuning: modules.tuning,
      raceId: run.race_id,
      terrain: profile?.profile_type ?? undefined,
    }));
  }

  const incidentObservationsInput = [];
  const timeLimitObservationsInput = [];
  for (const key of stageKeys) {
    const run = runByStage.get(key);
    const fieldSize = Array.isArray(run.entrant_snapshot) ? run.entrant_snapshot.length : 0;
    const stageIncidents = incidentsByStage.get(key) || [];
    incidentObservationsInput.push({ incidents: stageIncidents.filter((i) => i.kind !== "time_limit"), fieldSize });
    timeLimitObservationsInput.push({ incidents: stageIncidents.filter((i) => i.kind === "time_limit"), fieldSize });
  }

  return { observations, incidentObservationsInput, timeLimitObservationsInput, stages: stageKeys.length };
}

/**
 * Kør ÉN nats balance-drift-vagt: beregn i går, persistér, tjek 3-dages-alarm.
 * Read-only mod prod bortset fra upsert i race_balance_drift_daily.
 *
 * @param {object} args
 * @param {import("@supabase/supabase-js").SupabaseClient} args.supabase
 * @param {Date} [args.now]
 * @param {(url:string, payload:object) => Promise<any>} [args.sendWebhookFn]
 * @param {() => Promise<string|null>} [args.getOpsWebhookFn]
 * @param {(err:Error, ctx:object) => void} [args.captureExceptionFn]
 * @param {(href:string) => Promise<any>} [args.importModule]  #5516: v4-seriens modul-loader (tests)
 * @returns {Promise<{date:string, metrics:object, statuses:object, breaches:Array}>}
 */
export async function runBalanceDriftWatch({
  supabase,
  now = new Date(),
  sendWebhookFn,
  getOpsWebhookFn,
  captureExceptionFn,
  importModule,
} = {}) {
  // "I går" (UTC) — dagen jobbet kører for er altid FÆRDIG-simuleret ved 24h-tick.
  const targetDate = toDateStr(new Date(now.getTime() - 86_400_000));

  const inputs = await fetchDayInputs(supabase, targetDate);

  // #5516: v4-serien. Fejler den (fx et v4-modul der ikke kan loades), må den
  // ALDRIG tage v3-vagten med sig: fejlen rapporteres, og dagen skrives uden
  // v4-nøgle — præcis som en dag uden v4-runs. Hullet bryder en v4-streak i
  // stedet for at opfinde en værdi.
  let v4Inputs = null;
  try {
    v4Inputs = await fetchV4DayInputs(supabase, targetDate, importModule ? { importModule } : {});
  } catch (err) {
    captureExceptionFn?.(new Error(`balance-drift v4-serie: ${err?.message ?? err}`), {
      tags: { cron: "balance-drift-watch", engine: ENGINE_SERIES_V4 },
      extra: { targetDate },
    });
  }

  // observeRace importeres her (ikke i fetchDayInputs) for at holde I/O-funktionen
  // fri af den pure lib's beslutningslogik-overflade — kosmetisk adskillelse,
  // begge lever i samme fil da de deler samme kald-kontekst.
  const { observeRace, observeIncidents } = await import("./raceDominanceMetrics.js");
  // #2557: bær `tier` med over på observationen så nedbrydningen kan grupperes.
  // observeRace ignorerer ukendte felter, så tier'en påvirker ikke aggregatet.
  const observations = inputs.observations.map((o) => ({
    ...observeRace({ ranked: o.ranked, terrain: o.terrain, raceId: o.raceId ?? null }),
    tier: o.tier ?? null,
  }));
  const incidentObservations = inputs.incidentObservationsInput.map((o) => observeIncidents(o));

  const metrics = computeDayMetrics({
    observations,
    incidentObservations,
    winsByRider: inputs.winsByRider,
    startsByRider: inputs.startsByRider,
    jourSansHits: inputs.jourSansHits,
    riderStageCount: inputs.riderStageCount,
    breakawayWins: inputs.breakawayWins,
    breakawayEligibleStages: inputs.breakawayEligibleStages,
  });
  // #2731: pooling af dags-raterne kræver de seneste PERSISTEREDE rækker FØR
  // klassifikationen (ingen ekstra prod-læsning — dette kald erstatter det
  // tidligere post-upsert-fetch, som kun hentede `statuses`). Fejler den, falder
  // klassifikationen tilbage til ren dags-linse og streaken springes over.
  const { data: priorRows, error: fetchErr } = await supabase
    .from("race_balance_drift_daily")
    .select("metric_date, metrics, statuses")
    .lt("metric_date", targetDate)
    .order("metric_date", { ascending: false })
    .limit(ROLLING_WINDOW_DAYS);
  if (fetchErr) {
    captureExceptionFn?.(new Error(`race_balance_drift_daily fetch: ${fetchErr.message}`), {
      tags: { cron: "balance-drift-watch" },
    });
  }
  const priorHistory = (priorRows || []).map((r) => ({
    date: r.metric_date,
    metrics: r.metrics || {},
    statuses: r.statuses || {},
  }));
  // Dagens række først — poolDailyRate sorterer selv, men historikken SKAL
  // indeholde i dag for at vinduet er POOL_WINDOW_DAYS langt og ikke -1.
  const history = [{ date: targetDate, metrics }, ...priorHistory];

  const statuses = classifyDay(metrics, { recentRows: history });

  // #2557: report-only nedbrydning. classifyDay itererer kun BALANCE_DRIFT_BANDS,
  // så en ekstra nøgle i metrics ændrer hverken status, alarm eller admin-tabellen
  // (BalanceDriftWatchSection renderer fra sin egen METRIC_LABELS-allowlist).
  metrics.byTier = computeTierBreakdown(observations);
  // #2557/#3250-opfølgning (spor B1, del B): klassificér nedbrydningen mod de
  // samme kanoniske bånd. Persisteres under statuses.byTier — SAMME jsonb-
  // kolonne der allerede skrives nedenfor, ingen skema-ændring, ingen ekstra
  // prod-læsning. IKKE koblet til 3-dages-Discord-alarmen i denne PR (se
  // findConsecutiveTierBreaches()'s header i balanceDriftMetrics.js) —
  // forespørgelsesbar via GET /api/admin/balance-drift (tierBreaches).
  statuses.byTier = classifyTierBreakdown(metrics.byTier);

  // #2557 afsnit 5b: dagens pr.-løb share4Plus-snapshot (klynge-enheden), plus
  // et ALTID beregnet, POOLET klynge-korrigeret estimat over de seneste
  // POOL_WINDOW_DAYS rækker (history indeholder allerede dagens egen `metrics`
  // ved reference, så snapshot'et lige over er med i puljen). Begge er
  // report-only — se poolClusterCorrectedShare4Plus' header for hvorfor denne
  // PR ikke ændrer classifyDay/alarmen.
  metrics.share4PlusByRace = computeShare4PlusRaceSnapshot(observations);
  metrics.share4PlusClusterSe = poolClusterCorrectedShare4Plus(history, BALANCE_DRIFT_TUNING.POOL_WINDOW_DAYS);

  // #5516: v4-serien under sin EGEN under-nøgle — kun på dage med v4-runs, så
  // en dag uden v4 persisterer præcis samme række som før. Nøglen tilføjes
  // efter v3-felterne; ingen v3-beregning ovenfor kan se den (de læser kun
  // navngivne rod-felter). Pooling i robust-mode læser kun `metrics.v4`.
  if (v4Inputs) {
    metrics[ENGINE_SERIES_V4] = computeV4DayMetrics({
      observations: v4Inputs.observations,
      incidentObservations: v4Inputs.incidentObservationsInput.map((o) => observeIncidents(o)),
      timeLimitObservations: v4Inputs.timeLimitObservationsInput.map((o) => observeIncidents(o)),
    });
    statuses[ENGINE_SERIES_V4] = classifyV4Day(metrics[ENGINE_SERIES_V4], { recentRows: history });
  }

  const { error: upsertError } = await supabase
    .from("race_balance_drift_daily")
    .upsert({ metric_date: targetDate, metrics, statuses, computed_at: new Date().toISOString() }, { onConflict: "metric_date" });
  if (upsertError) {
    captureExceptionFn?.(new Error(`race_balance_drift_daily upsert: ${upsertError.message}`), {
      tags: { cron: "balance-drift-watch" },
      extra: { targetDate },
    });
    // Uden en persisteret række i dag kan 3-dages-vinduet ikke evalueres pålideligt
    // (ville se ud som et hul → nulstiller streaks) — stop her i stedet for at
    // risikere en falsk "streak brudt"-tavshed.
    return { date: targetDate, metrics, statuses, breaches: [] };
  }

  // Uden historik kan 3-dages-vinduet ikke evalueres pålideligt (et hul ville se
  // ud som en brudt streak) — stop her frem for at risikere falsk tavshed.
  if (fetchErr) {
    return { date: targetDate, metrics, statuses, breaches: [] };
  }

  // #2731: når robust-mode er ON re-klassificeres de historiske rækker under
  // SAMME estimator som i dag, så streaken ikke blander to linser lige efter et
  // flag-flip. Rækker fra før denne kode mangler `maxRiderWinRateLb`; da falder
  // classifyDay tilbage til dags-værdien — streaken kan altså holde et gammelt
  // rødt maxRiderWinRate i op til 3 dage efter flippet. Bevidst: den fejler mod
  // at alarmere, ikke mod at tie.
  const rows = [
    { date: targetDate, statuses },
    ...priorHistory.map((r) => ({
      date: r.date,
      statuses: BALANCE_DRIFT_TUNING.ROBUST_ESTIMATORS
        ? classifyDay(r.metrics, { recentRows: history.filter((h) => h.date <= r.date) })
        : r.statuses,
    })),
  ];
  const v3Breaches = findConsecutiveBreaches(rows, { minConsecutiveDays: 3 });

  // #5516: v4-seriens egen streak, på `statuses.v4`. Samme robust-regel som
  // ovenfor: re-klassificér historikken under dagens estimator, men kun rækker
  // der faktisk har en v4-serie (resten har ingen `statuses.v4` og bryder
  // streaken). Uden v4-data nogen steder er listen tom ⇒ alarmen er uændret.
  const v4Rows = [
    { date: targetDate, statuses },
    ...priorHistory.map((r) => ({
      date: r.date,
      statuses: BALANCE_DRIFT_TUNING.ROBUST_ESTIMATORS && r.metrics?.[ENGINE_SERIES_V4]
        ? {
          [ENGINE_SERIES_V4]: classifyV4Day(r.metrics[ENGINE_SERIES_V4], {
            recentRows: history.filter((h) => h.date <= r.date),
          }),
        }
        : r.statuses,
    })),
  ];
  const breaches = [...v3Breaches, ...findConsecutiveV4Breaches(v4Rows, { minConsecutiveDays: 3 })];

  // #2730: edge-triggered dedup — alarmér KUN når brud-sættet ÆNDRER sig, så en
  // boot-/restart-kørsel (24h-timeren nulstilles ved hver deploy) ikke re-spammer
  // Discord med et uændret vedvarende brud. Sidst-alarmerede signatur ligger i
  // ops_alert_state (persisteret, restart-robust), ikke in-memory (rod-årsagen).
  //
  // #2738: selve read/upsert-dansen er flyttet til den delte opsAlertDedupe.js
  // (#4752/#4754) — evaluateBreachAlert() bruges her KUN til at bygge den rene
  // signatur (dens `prevSignature`-arg er irrelevant for det, se dens header),
  // ikke til changed-afgørelsen, som hjælperen nu selv træffer mod den
  // persisterede state. alertOnReadError:false bevarer denne vagts oprindelige
  // fail-safe-STILLE semantik ved en ops_alert_state-læsefejl (se den fjernede
  // kommentar: "kan vi ikke afgøre om bruddet er nyt, vær stille frem for at
  // risikere gen-spam") — IKKE hjælperens egen default (fail-open).
  const { signature } = evaluateBreachAlert(breaches);
  const { alert: changed } = await shouldAlertOnChange({
    supabase,
    alertKey: BALANCE_DRIFT_ALERT_KEY,
    signature,
    now: new Date(),
    captureExceptionFn,
    alertOnReadError: false,
  });

  // "changed" alene er ikke nok: bruddet kan være RYDDET (signature=""), hvilket
  // ændrer state (og skal persisteres) men ikke er alarmværdigt i sig selv —
  // samme skel som evaluateBreachAlert's egen `shouldAlert` traf før migreringen.
  const shouldAlert = changed && signature !== "";

  if (shouldAlert) {
    const url = getOpsWebhookFn ? await getOpsWebhookFn() : null;
    if (url && sendWebhookFn) {
      // #5516: teksten nævner motorversionen (formatBreachAlert). Kun v3-brud
      // ⇒ byte for byte den tekst vagten sendte før v4-serien fandtes.
      const alertText = formatBreachAlert({ breaches, metrics, targetDate });
      // #9031: penge der ikke stemmer = data i fare, så denne pinger ejeren.
      const payload = markOwnerAlert(withOpsMention({
        embeds: [
          {
            title: alertText.title,
            description: alertText.description,
            color: 0xf39c12,
            fields: alertText.fields,
            timestamp: new Date().toISOString(),
          },
        ],
      }));
      await sendWebhookFn(url, payload);
    }
  }

  return { date: targetDate, metrics, statuses, breaches };
}
