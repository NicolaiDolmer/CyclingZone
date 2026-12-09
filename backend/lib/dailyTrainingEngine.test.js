import { runTrainNow } from "./trainNow.js";
import { createTrainNowRouter } from "../routes/trainNow.js";
import test from "node:test";
import assert from "node:assert/strict";

import {
  runTeamTrainingDay, stageMatchesCanonicalLoad,
  LEGACY_RESERVATION_STAGE_LOADING, LEGACY_RESERVATION_STAGE_WRITING, STALE_LEGACY_RESERVATION_MS,
  isTrainingReservationHeldError, isReclaimableLegacyReservation, isHeldRaceDayReservation,
} from "./dailyTrainingEngine.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { applyDailyTick } from "./dailyTraining.js";
import { conditionMultiplier, nextFatigue, injuryRisk, rollInjury, RACE_DAY_ENGINE_RECOVERY_CONFIG } from "./riderCondition.js";
import { RACE_DAY_ENGINE_FLAG_KEY } from "./raceDayEngineFlag.js";
import { RACE_DAY_DEVELOPMENT_FLAG_KEY } from "./raceDayDevelopmentFlag.js";
import { TRAINING_TICK_PER_RACE_DAY_FLAG_KEY } from "./trainingTickRaceDayFlag.js";
import { raceDaySeedKey } from "./trainingRaceDayTick.js";
import { buildCapsForRider } from "./riderProgression.js";
import { incidentInjuryUpsertRows } from './raceRunner.js';
import { resolveIncidentInjuryEndDate } from './injuryRaceDays.js';
import { programWeekDaysFor, setProgramCell, stripProgramFromWeekDays } from "./trainingPrograms.js";
import { TRAINING_PROGRAMS_FLAG_KEY } from "./trainingProgramsFlag.js";
import { findManualOverlapConflicts, raceBindingWindow } from "./raceBinding.js";
import { applyJsonArrowProjection } from "./__fixtures__/postgrestJsonProjection.js";

// ── In-memory Supabase-mock ───────────────────────────────────────────────────
// Understøtter: select/eq/in/update/insert/upsert/delete — de operationer engine'n bruger.
// insert returnerer { error: { code: "23505" } } for 2. kald på UNIQUE-nøgle
// med simuleret unique-violation.
// opts.injectRidersError = "message" → riders-select returnerer error med den besked.
// opts.deleteCalls = [] → array der samler { table, filters } for hvert .delete()-kald.
function createMockSupabase(state, opts = {}) {
  // opts.injectUniqueViolation = true → første INSERT på training_day_runs fejler 23505

  function builder(table, op = "select", filters = [], patch = null, inList = null) {
    const matchRow = (rawRow) => {
      // #6759: PostgREST-JSON-sti ("report->>stage") slaas op i kolonnens objekt.
      const row = new Proxy(rawRow, { get: (target, col) => {
        if (typeof col !== "string" || !col.includes("->>")) return target[col];
        const [base, key] = col.split("->>");
        const value = target[base]?.[key];
        return value == null ? value : String(value);
      } });
      if (filters.some(([col, val, fop]) => {
        // #4846: order/limit rejser med i filter-listen som "meta" — de filtrerer ikke.
        if (fop === "meta") return false;
        if (fop === "gte") return !(row[col] >= val);
        if (fop === "lt") return !(row[col] < val);
        if (fop === "lte") return !(row[col] <= val);
        // #4850 C2: etape-opslaget bruger TO .in()-filtre paa samme query
        // (race_id + rider_id), saa .in() rejser nu med i filter-listen.
        if (fop === "in") return !val.includes(row[col]);
        return row[col] !== val;
      })) return false;
      if (inList && !inList[1].includes(row[inList[0]])) return false;
      return true;
    };

    const obj = {
      select(cols) {
        // Vi ignorerer kolonne-selektionen og returnerer alle felter (mock).
        // #6759: .update()/.delete() efterfulgt af .select() returnerer de ramte raekker.
        if (op === "update" || op === "delete") return builder(table, op, [...filters, ["__returning", true, "meta"]], patch, inList);
        // #6490: JSON-projektioner (alias:kolonne->noegle) gives dog som PostgREST.
        return builder(table, "select", [...filters, ["__cols", cols, "meta"]], patch, inList);
      },
      eq(col, val) {
        const nf = [...filters, [col, val, "eq"]];
        // Accumulate filters — flush happens on .then() / Promise resolution.
        return builder(table, op, nf, patch, inList);
      },
      is(col, val) {
        // #1895: .is("rider_id", null) — samme filter-semantik som .eq() her (row[col] !== val).
        const nf = [...filters, [col, val, "eq"]];
        return builder(table, op, nf, patch, inList);
      },
      // #3459 D1: race-day-lookuppet filtrerer imported_at med et halvåbent interval.
      gte(col, val) {
        return builder(table, op, [...filters, [col, val, "gte"]], patch, inList);
      },
      lt(col, val) {
        return builder(table, op, [...filters, [col, val, "lt"]], patch, inList);
      },
      in(col, vals) {
        return builder(table, op, [...filters, [col, vals, "in"]], patch, inList);
      },
      lte(col, val) {
        return builder(table, op, [...filters, [col, val, "lte"]], patch, inList);
      },
      // #4846: resolveTeamRaceDay bruger .order("game_day", {ascending:false}).limit(1).
      order(col, opts = {}) {
        return builder(table, op, [...filters, ["__order", { col, ascending: opts.ascending !== false }, "meta"]], patch, inList);
      },
      limit(n) {
        return builder(table, op, [...filters, ["__limit", n, "meta"]], patch, inList);
      },
      // #7382: fetchAllRows paginerer med .range(from, to).
      range(from, to) {
        return builder(table, op, [...filters, ["__range", [from, to], "meta"]], patch, inList);
      },
      async maybeSingle() {
        const result = await new Promise((resolve) => obj.then(resolve));
        const rows = result.data ?? [];
        return { data: rows[0] ?? null, error: result.error };
      },
      // #7086: notifyTeamOwner slaar holdets ejer op med .single().
      async single() { return obj.maybeSingle(); },
      update(p) { return builder(table, "update", filters, p, inList); },
      delete() {
        return builder(table, "delete", filters, patch, inList);
      },
      insert(row) {
        state[table] ??= [];
        // Unique-violation simulation for training_day_runs.
        if (table === "training_day_runs" && opts.injectUniqueViolation) {
          opts.injectUniqueViolation = false; // kun én gang
          return Promise.resolve({ error: { code: "23505", message: "duplicate key" } });
        }
        // #4846/#4847: spejler de TO partielle unikke indexe fra migrationerne.
        //   game_day IS NULL     → UNIQUE (team_id, tick_date)
        //   game_day IS NOT NULL → UNIQUE (team_id, season_id, COALESCE(squad,'senior'), game_day)
        // En raekke med game_day kolliderer ALDRIG med en raekke uden (og omvendt),
        // praecis som partielle indexe opfoerer sig i Postgres. COALESCE'en spejles
        // ogsaa her: en manglende squad ER 'senior' i noeglen.
        const r = Array.isArray(row) ? row[0] : row;
        const hasGameDay = r.game_day !== null && r.game_day !== undefined;
        const squadOf = (x) => x.squad ?? "senior";
        const exists = state[table].some((x) => {
          const xHasGameDay = x.game_day !== null && x.game_day !== undefined;
          if (hasGameDay !== xHasGameDay) return false;
          return hasGameDay
            ? x.team_id === r.team_id && x.season_id === r.season_id
              && squadOf(x) === squadOf(r) && x.game_day === r.game_day
            : x.team_id === r.team_id && x.tick_date === r.tick_date;
        });
        if (exists) {
          return Promise.resolve({ error: { code: "23505", message: "duplicate key" } });
        }
        state[table].push({ id: `run-${Date.now()}`, ...r });
        return Promise.resolve({ error: null });
      },
      upsert(rows, upsertOpts = {}) {
        // Best-effort-test: simulér fejl på historik-upserten (må ikke kaste).
        if (table === "rider_derived_ability_history" && opts.injectHistoryError) {
          return Promise.resolve({ error: { message: "history boom" } });
        }
        state[table] ??= [];
        const conflict = (upsertOpts.onConflict || "").split(",").map((s) => s.trim()).filter(Boolean);
        for (const r of (Array.isArray(rows) ? rows : [rows])) {
          const idx = conflict.length
            ? state[table].findIndex((x) => conflict.every((c) => x[c] === r[c]))
            : -1;
          if (idx >= 0) {
            if (!upsertOpts.ignoreDuplicates) Object.assign(state[table][idx], r);
          } else {
            state[table].push({ ...r });
          }
        }
        return Promise.resolve({ error: null });
      },
      then(resolve) {
        // Await-støtte: flush pending operation på .then().
        state[table] ??= [];
        let result;
        const returning = filters.some((f) => f[0] === "__returning");
        if (op === "update") {
          const hit = state[table].filter(matchRow);
          for (const row of hit) Object.assign(row, patch);
          result = returning ? { data: hit, error: null } : { error: null };
        } else if (op === "delete") {
          if (opts.deleteCalls) opts.deleteCalls.push({ table, filters: [...filters] });
          const hit = state[table].filter(matchRow);
          state[table] = state[table].filter((row) => !matchRow(row));
          result = returning ? { data: hit, error: null } : { error: null };
        } else {
          // select — injicér fejl hvis opts.injectRidersError matcher dette bord
          if (opts.injectRidersError && table === "riders") {
            result = { data: null, error: { message: opts.injectRidersError } };
          } else if (opts.injectRaceResultsError && table === "race_results") {
            // #3459 D1 fail-safe-test: race_results-lookuppet fejler.
            result = { data: null, error: { message: opts.injectRaceResultsError } };
          } else if (opts.injectRaceEntryDaysError && table === "race_entry_days") {
            // #4847: bindings-opslaget fejler. Modsat de to ovenfor er dette IKKE
            // en best-effort-berigelse — motoren skal KASTE, ikke gaette.
            result = { data: null, error: { message: opts.injectRaceEntryDaysError } };
          } else if (opts.injectRaceStageProfilesError && table === "race_stage_profiles") {
            // #3459 D2 fail-safe-test: race_stage_profiles-lookuppet (profil-typen) fejler.
            result = { data: null, error: { message: opts.injectRaceStageProfilesError } };
          } else {
            let rows = state[table].filter(matchRow);
            const ord = filters.find((f) => f[2] === "meta" && f[0] === "__order")?.[1];
            const lim = filters.find((f) => f[2] === "meta" && f[0] === "__limit")?.[1];
            if (ord) {
              rows = [...rows].sort((a, b) => (ord.ascending
                ? Number(a[ord.col]) - Number(b[ord.col])
                : Number(b[ord.col]) - Number(a[ord.col])));
            }
            if (Number.isFinite(lim)) rows = rows.slice(0, lim);
            const rng = filters.find((f) => f[2] === "meta" && f[0] === "__range")?.[1];
            if (rng) rows = rows.slice(rng[0], rng[1] + 1);
            rows = applyJsonArrowProjection(rows, filters.find((f) => f[2] === "meta" && f[0] === "__cols")?.[1]);
            result = { data: rows, error: null };
          }
        }
        return Promise.resolve(result).then(resolve);
      },
    };

    // Gør builder thenable så `await supabase.from(...).select(...)...` virker.
    obj[Symbol.toStringTag] = "MockBuilder";
    return obj;
  }

  return {
    async rpc(name, args) {
      if (name.startsWith('try_') && opts.missingWrapper) return {error:{code:'PGRST202',message:`Could not find the function public.${name}`}};
      if(name==='register_training_date_work' || name==='try_register_training_date_work') {
        if (name.startsWith('try_') && opts.heldRegistration) return {data:{held:true},error:null};
        state.training_date_work??=[];
        let work=state.training_date_work.find(row=>row.team_id===args.p_team_id&&row.season_id===args.p_season_id&&row.tick_date===args.p_tick_date);
        if(!work){work={team_id:args.p_team_id,season_id:args.p_season_id,tick_date:args.p_tick_date,game_days:args.p_game_days,expected_rider_ids:args.p_expected_rider_ids,deadline_at:args.p_deadline_at,status:'pending',quarantined_rider_ids:[],opening_conditions:Object.fromEntries((state.rider_condition??[]).filter(row=>args.p_expected_rider_ids.includes(row.rider_id)).map(row=>[row.rider_id,structuredClone(row)]))};state.training_date_work.push(work);}
        // #7489: lets a test release a rider right after registration.
        opts.afterRegister?.(state);
        return {data:work,error:null};
      }
      if(name==='depart_training_date_riders') {
        if(opts.departMissing) return {data:null,error:{code:'PGRST202',message:'Could not find the function public.depart_training_date_riders'}};
        // Mirrors the RPC's server-side check: only riders with team_id null now.
        const work=state.training_date_work.find(row=>row.team_id===args.p_team_id&&row.season_id===args.p_season_id&&row.tick_date===args.p_tick_date);
        const ids=args.p_rider_ids.filter(id=>!work.quarantined_rider_ids.includes(id)&&state.riders.some(row=>row.id===id&&row.team_id==null));
        if(!ids.length||opts.departRefuses) return {data:{departed_rider_ids:[],work_status:work.status},error:null};
        work.quarantined_rider_ids=[...work.quarantined_rider_ids,...ids];
        work.departure_evidence=[...(work.departure_evidence??[]),...ids.map(id=>({rider_id:id,kind:'departed',reason:'left_team',at:args.p_now}))];
        return {data:{departed_rider_ids:ids,work_status:work.status,work},error:null};
      }
      if(name==='quarantine_training_date_riders') {
        const work=state.training_date_work.find(row=>row.team_id===args.p_team_id&&row.season_id===args.p_season_id&&row.tick_date===args.p_tick_date);
        work.quarantined_rider_ids=[...new Set([...work.quarantined_rider_ids,...args.p_rider_ids])];
        work.status='needs_reconciliation';
        return {data:{work,work_status:work.status,quarantined_rider_ids:args.p_rider_ids},error:null};
      }
      assert.ok(['commit_training_date_tick','try_commit_training_date_tick'].includes(name));
      if (name.startsWith('try_') && opts.heldCommit) return {data:{held:true},error:null};
      if (opts.failDateCommit) { opts.failDateCommit = false; return { error: { message: 'atomic commit failed' } }; }
      for (const item of args.p_abilities) Object.assign(state.rider_derived_abilities.find(row => row.rider_id === item.riderId), item.patch);
      for (const item of args.p_conditions) Object.assign(state.rider_condition.find(row => row.rider_id === item.rider_id), item);
      state.rider_training_scores ??= [];
      state.rider_training_scores.push(...args.p_scores);
      state.training_rider_ticks??=[];
      for(const report of args.p_report.riders) if(!state.training_rider_ticks.some(row=>row.rider_id===report.rider_id&&row.season_id===args.p_season_id&&row.game_day===args.p_game_day)) state.training_rider_ticks.push({rider_id:report.rider_id,season_id:args.p_season_id,game_day:args.p_game_day,tick_date:args.p_tick_date,team_id:args.p_team_id,report});
      const report={...args.p_report,riders:state.training_rider_ticks.filter(row=>row.team_id===args.p_team_id&&row.season_id===args.p_season_id&&row.game_day===args.p_game_day).map(row=>row.report)};
      let aggregate=state.training_day_runs.find(row=>row.team_id===args.p_team_id&&row.season_id===args.p_season_id&&row.game_day===args.p_game_day);
      if(aggregate) aggregate.report=report;
      else state.training_day_runs.push({ team_id: args.p_team_id, season_id: args.p_season_id, squad: args.p_squad, game_day: args.p_game_day, tick_date: args.p_tick_date, report });
      return { data: { already_ran: false,report }, error: null };
    },
    from(table) {
      state[table] ??= [];
      return builder(table);
    },
  };
}

// ── Basis-data helpers ────────────────────────────────────────────────────────
const TEAM_ID = "team-abc";
const SEASON_ID = "season-1";
const SEASON_NUMBER = 1;

function makeRider(overrides = {}) {
  return {
    id: "r1",
    team_id: TEAM_ID,
    primary_type: "climber",
    potentiale: 4,
    birthdate: "2003-01-01",   // sæson 1 (2026) → alder 23
    firstname: "Test",
    lastname: "Rytter",
    is_retired: false,
    ...overrides,
  };
}

const BASE_ABILITIES = Object.fromEntries(
  VISIBLE_ABILITIES.map((k) => [k, 50])
);

function makeAbilityRow(riderId = "r1", extra = {}) {
  return { rider_id: riderId, ...BASE_ABILITIES, ability_caps: null, ability_progress: null, ...extra };
}

function makeCondition(riderId = "r1", extra = {}) {
  return { rider_id: riderId, form: 50, fatigue: 10, injured_until: null, injury_cause: null, ...extra };
}

function seedState(opts = {}) {
  const {
    riders = [makeRider()],
    abilities = [makeAbilityRow()],
    conditions = [makeCondition()],
    plans = [],
  } = opts;
  return {
    riders,
    rider_derived_abilities: abilities,
    rider_condition: conditions,
    training_plans: plans,
    training_day_runs: [],
  };
}

const NOW = new Date("2026-06-12T10:00:00+02:00"); // dansk tid

// ── Test 1: Happy path (manager) ──────────────────────────────────────────────
test("happy path (manager): tick kører, rapport + DB-skriv korrekt", async () => {
  const state = seedState();
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal(result.alreadyRan, false);
  assert.equal(result.tickDate, "2026-06-12");
  assert.ok(result.report, "rapport returneret");
  assert.equal(result.report.executed_by, "manager");
  assert.equal(result.report.bonus_applied, true);
  assert.equal(result.report.riders.length, 1, "én rytter i rapporten");

  const rr = result.report.riders[0];
  assert.equal(rr.rider_id, "r1");
  assert.ok(typeof rr.score === "number", "score er et tal");
  assert.ok(typeof rr.fatigue === "number", "fatigue tilstede");
  assert.ok(typeof rr.form === "number", "form tilstede");

  // training_day_runs-row skal eksistere med rapporten.
  const runRow = state.training_day_runs.find((r) => r.team_id === TEAM_ID);
  assert.ok(runRow, "run-row skrevet til DB");
  assert.equal(runRow.report.tick_date, "2026-06-12");

  // rider_condition skal være upserted.
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  assert.ok(cond, "condition upserted");
  assert.ok(typeof cond.fatigue === "number");
});

// ── Test 2: Idempotens — 23505 → alreadyRan, ingen videre writes ──────────────
test("idempotens: 23505 unique-violation → alreadyRan=true, ingen ability/condition-skriv", async () => {
  const state = seedState();
  const supabase = createMockSupabase(state, { injectUniqueViolation: true });

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal(result.alreadyRan, true);
  assert.equal(result.tickDate, "2026-06-12");
  assert.equal(result.report, undefined, "ingen rapport ved alreadyRan");

  // Condition skal IKKE være ændret.
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  // Den originale form var 50 — ingen upsert → stadig 50 (upsert-listen var tom/aldrig eksekveret).
  assert.equal(cond?.form, 50, "condition uændret — intet tick eksekveret");

  // Ingen ability-ændringer.
  const ab = state.rider_derived_abilities.find((a) => a.rider_id === "r1");
  for (const k of VISIBLE_ABILITIES) {
    assert.equal(ab[k], 50, `ability ${k} uændret`);
  }
});

// ── Test 3: Skadet rytter — ingen gains, træthed falder (hvile) ──────────────
test("skadet rytter: ingen gains, træthed falder, rapport marker injured=true", async () => {
  const futureDate = "2026-06-15"; // injured_until > tickDate → stadig skadet
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, injured_until: futureDate })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "endurance", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "assistant", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.injured, true, "rapport markerer skadet");
  assert.deepEqual(rr.gains, {}, "ingen ability-gains for skadet rytter");
  assert.equal(rr.score, 0, "score = 0 for skadet rytter");
  assert.equal(rr.intensity, "rest", "intensitet tvunget til rest for skadet rytter");
  assert.equal(result.report.bonus_applied, false, "assistant-run: bonus_applied=false");

  // Træthed bør falde (hvile-load er negativ).
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  assert.ok(cond.fatigue < 30, `træthed faldt fra 30 til ${cond.fatigue}`);
});

// ── Test 4: Caps lazy-init — null caps bygges og persisteres ──────────────────
test("caps lazy-init: null ability_caps bygges, persisteres, og giver vækst", async () => {
  // Ung rytter med potentiale 5 og null caps — skal initialisere og give gains.
  const state = seedState({
    riders: [makeRider({ id: "r2", potentiale: 5, birthdate: "2005-01-01" })], // 21 år, vækstfase
    abilities: [makeAbilityRow("r2", { climbing: 40, ability_caps: null })],
    conditions: [makeCondition("r2", { fatigue: 10, form: 50 })],
    plans: [{ rider_id: "r2", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal(result.alreadyRan, false);
  const ab = state.rider_derived_abilities.find((a) => a.rider_id === "r2");

  // Caps skal være initialiseret i DB.
  assert.ok(ab.ability_caps && typeof ab.ability_caps === "object", "ability_caps initialiseret i DB");
  assert.ok(ab.ability_caps.climbing > 40, `climbing-cap (${ab.ability_caps.climbing}) > baseline (40)`);

  // Ability_progress skal være skrevet.
  assert.ok(ab.ability_progress !== null, "ability_progress skrevet");

  // Scorer positiv (der er vækst at hente med 21 år, pot=5, climbing=40).
  const rr = result.report.riders[0];
  assert.ok(rr.score > 0, `score > 0 (var ${rr.score}) — caps-init gav progress`);
});

// ── Test 5: Rytter uden abilities-row springes stille over ───────────────────
test("rytter uden abilities-row springes stille over, rapport er tom", async () => {
  const state = seedState({
    abilities: [], // ingen abilities-rækker
    conditions: [makeCondition()],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "assistant", now: NOW,
  });

  assert.equal(result.alreadyRan, false);
  assert.equal(result.report.riders.length, 0, "ingen ryttere i rapporten — alle sprunget over");
});

// ── Test 6: Akademirytter MED abilities-row trænes (#1478 bug #3) ─────────────
// Rod-årsagen til bug #3 var at akademiryttere blev oprettet UDEN en
// rider_derived_abilities-række og derfor sprunget over her (Test 5). Fixet
// (deriveForRiderIds ved intake) giver dem en abilities-række. Denne test
// forward-guard'er at en akademirytter MED abilities faktisk får et tick.
test("akademirytter med abilities-row trænes (ikke sprunget over) — #1478 bug #3", async () => {
  const state = seedState({
    riders: [makeRider({ id: "ar1", is_academy: true, potentiale: 5, birthdate: "2007-01-01" })], // 19 år, vækstfase
    abilities: [makeAbilityRow("ar1", { climbing: 45, ability_caps: null })],
    conditions: [makeCondition("ar1", { fatigue: 10, form: 50 })],
    plans: [{ rider_id: "ar1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal(result.alreadyRan, false);
  assert.equal(result.report.riders.length, 1, "akademirytter optræder i rapporten (ikke sprunget over)");
  const rr = result.report.riders[0];
  assert.equal(rr.rider_id, "ar1");
  assert.ok(rr.score > 0, `akademirytter får et tick med progress (score=${rr.score})`);
});

// ── #2437: MIDLERTIDIG interim (ejer-godkendt 15/7) — sæson-loftet fra #2082/#1938
// er fjernet igen (rate-kollaps, se blok-kommentaren i dailyTrainingEngine.js).
// tickCaps = livstidsloftet for ALLE ryttere; akademi-alder dæmpes i stedet via
// ACADEMY.INTERIM_RATE_MULT (1/3). Testene nedenfor erstatter de gamle
// sæson-loft-tests (#2082/#1938), som nu tester adfærd der er fjernet.
//
// #2471: livstidsloftet er ikke længere den PERSISTEREDE ability_caps-værdi —
// motoren genberegner det hver tick via buildCapsForRider. Referencerne herunder
// beregner derfor loftet samme vej. Seeden beholder bevidst et forkert persisteret
// loft (alle 90), så testen samtidig beviser at den værdi IKKE længere styrer ticket.
test("akademi-alder (18): tickCaps=genberegnet livstidsloft, ÉN model — ingen dags-cap, ingen rate-daempning (#3709 trin 5)", async () => {
  const riderAbilities = { ...BASE_ABILITIES, climbing: 40 };
  const staleCaps = Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 90]));
  const rider = makeRider({ id: "ar4", is_academy: true, potentiale: 4, birthdate: "2008-01-01" }); // 18 år
  const state = seedState({
    riders: [rider],
    abilities: [makeAbilityRow("ar4", { ...riderAbilities, ability_caps: staleCaps })],
    conditions: [makeCondition("ar4")],
    plans: [{ rider_id: "ar4", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  // Reference: SAMME lavniveau-funktion (applyDailyTick) med de parametre motoren
  // skal sende — tickCaps = det GENBEREGNEDE livstidsloft (IKKE et sæson-loft, og
  // IKKE den stale persisterede værdi), academyRateMult=1/3.
  // #3591: alderen sendes eksplicit, præcis som motoren gør (dailyTrainingEngine.js:314
  // kalder buildCapsForRider(abilities, { ...rider, age }, ...)). Referencen skal
  // bruge SAMME kaldform som det den er reference for — ellers måler den noget andet.
  const lifetimeCaps = buildCapsForRider(riderAbilities, { ...rider, age: 18 }, rider.primary_type, rider.secondary_type);
  const expected = applyDailyTick({
    riderId: "ar4", dateStr: "2026-06-12", age: 18,
    abilities: riderAbilities, caps: lifetimeCaps, progress: {},
    program: { focus: "vo2max", intensity: "hard" },
    conditionMult: conditionMultiplier({ form: 50, fatigue: 10 }),
    bonus: true, potentiale: 4,
    // #3709 trin 5: hverken hardDailyCap eller academyRateMult sendes laengere.
    // Akademi-alder og senior koerer den SAMME model; forskellen er youthMultiplier,
    // som dailyAbilityDelta selv ganger ind ud fra alderen.
    staff: null, facilityTier: 0, riderLevel: "u23",
    primaryType: rider.primary_type, secondaryType: rider.secondary_type,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.score, expected.score, "score bit-identisk med direkte beregning (tickCaps=genberegnet livstidsloft, én model)");
  assert.deepEqual(rr.gains, expected.gains, "gains bit-identisk med direkte beregning");

  const ab = state.rider_derived_abilities.find((a) => a.rider_id === "ar4");
  assert.deepEqual(ab.ability_caps, lifetimeCaps, "#2471: det stale persisterede loft (90) er overskrevet med det genberegnede");
  assert.equal(ab.season_budget_baseline, undefined, "intet sæson-loft skrives længere (#2437)");
  assert.equal(ab.season_budget_season, undefined, "intet sæson-loft skrives længere (#2437)");
});

test("voksen (25 aar): samme model som akademiet — motoren sender anlaegget, ingen akademi-knapper (#3709 trin 5)", async () => {
  const riderAbilities = { ...BASE_ABILITIES, climbing: 40 };
  const staleCaps = Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 90]));
  const rider = makeRider({ id: "adult1", potentiale: 4, birthdate: "2001-01-01" }); // 25 år
  const state = seedState({
    riders: [rider],
    abilities: [makeAbilityRow("adult1", { ...riderAbilities, ability_caps: staleCaps })],
    conditions: [makeCondition("adult1")],
    plans: [{ rider_id: "adult1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  // Reference UDEN akademi-knapper overhovedet — efter #3709 trin 5 findes de ikke
  // laengere for NOGEN alder, saa denne reference og akademi-testens reference er nu
  // den SAMME kaldform. Det er praecis beslutning 13: én model.
  // riderLevel="u23": riderLevelBand(age=25) (#2529: <26 = u23).
  // #2471: caps = det genberegnede loft (samme formel for voksne som for ungdom).
  // #3591: samme kaldform som motoren — alderen eksplicit med (jf. testen ovenfor).
  // #3709 trin 4: anlaegget sendes med, saa rolle-raten kan slaas op pr. evne.
  const lifetimeCaps = buildCapsForRider(riderAbilities, { ...rider, age: 25 }, rider.primary_type, rider.secondary_type);
  const expected = applyDailyTick({
    riderId: "adult1", dateStr: "2026-06-12", age: 25,
    abilities: riderAbilities, caps: lifetimeCaps, progress: {},
    program: { focus: "vo2max", intensity: "hard" },
    conditionMult: conditionMultiplier({ form: 50, fatigue: 10 }),
    bonus: true, potentiale: 4, hardDailyCap: undefined,
    staff: null, facilityTier: 0, riderLevel: "u23",
    primaryType: rider.primary_type, secondaryType: rider.secondary_type,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.score, expected.score, "voksen-score bit-identisk med rate-mult-fri beregning (#2437 rører ikke voksne)");
  assert.deepEqual(rr.gains, expected.gains);

  const ab = state.rider_derived_abilities.find((a) => a.rider_id === "adult1");
  assert.equal(ab.season_budget_baseline, undefined, "ingen sæson-budget for voksne (uændret, #2437)");
});

test("akademi-alder: hård dags-cap (+1) gælder stadig efter fjernelse af sæson-loftet (#2437)", async () => {
  const state = seedState({
    riders: [makeRider({ id: "ar5", is_academy: true, potentiale: 6, birthdate: "2009-01-01" })], // 17 år
    abilities: [makeAbilityRow("ar5", {
      climbing: 1,
      ability_caps: { ...Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 90])), climbing: 99 },
    })],
    conditions: [makeCondition("ar5")],
    plans: [{ rider_id: "ar5", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.gains.climbing, 1, "maks +1/dag selv med stort gap + pot6 + bonus (#2082/#1938-sikkerhedsnettet uændret)");
});

test("akademi-alder: væksten mætter IKKE længere ved et sæson-loft — fortsætter forbi den gamle ~31-grænse over flere dage", async () => {
  // Samme scenarie som den tidligere #2082/#1938-sæson-loft-test (gap=70, pot6, 17 år):
  // frac for alder 17 var 0.16 → gammelt sæson-loft = 20 + 70×0.16 = 31.2. Interim-
  // modellen har INTET sæson-loft, så climbing skal vokse forbi det gamle loft (men
  // stadig langt under livstids-loftet 90 efter kun 90 dage, jf. rate/3-dæmpningen).
  const state = seedState({
    riders: [makeRider({ id: "ar6", is_academy: true, potentiale: 6, birthdate: "2009-01-01" })], // 17 år
    abilities: [makeAbilityRow("ar6", { climbing: 20, ability_caps: { climbing: 90 } })], // gap=70
    conditions: [makeCondition("ar6")],
    plans: [{ rider_id: "ar6", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  for (let d = 0; d < 90; d++) {
    const now = new Date(NOW.getTime() + d * 24 * 60 * 60 * 1000);
    await runTeamTrainingDay({ supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER, executedBy: "manager", now });
  }
  const ab = state.rider_derived_abilities.find((a) => a.rider_id === "ar6");
  assert.ok(ab.climbing > 32, `climbing (${ab.climbing}) skal vokse FORBI det gamle sæson-loft (~31.2) — intet loft længere`);
  assert.ok(ab.climbing < 90, `climbing (${ab.climbing}) skal stadig være under livstids-loftet 90 efter kun 90 dage`);
  assert.equal(ab.season_budget_baseline, undefined, "intet sæson-loft-felt skrives (#2437)");
});

// ── Test 6: to på hinanden følgende runs (2. kald → alreadyRan via state) ────
test("to kald i træk: 2. kald detekterer eksisterende run-row → alreadyRan", async () => {
  const state = seedState();
  const supabase = createMockSupabase(state);

  const r1 = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });
  assert.equal(r1.alreadyRan, false);

  const r2 = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "assistant", now: NOW,
  });
  assert.equal(r2.alreadyRan, true, "2. kald returnerer alreadyRan=true");
});

// ── Test 8: Phase 1-fejl → reservation slettes → retry mulig ─────────────────
test("phase1-fejl (riders-load): reservation slettes, funktion kaster, retry ville lykkes", async () => {
  const deleteCalls = [];
  const state = seedState();
  const supabase = createMockSupabase(state, {
    injectRidersError: "connection timeout",
    deleteCalls,
  });

  // Funktionen skal kaste (original fejl videresendes).
  await assert.rejects(
    () => runTeamTrainingDay({
      supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
      executedBy: "manager", now: NOW,
    }),
    /riders load: connection timeout/,
    "original fejl propageres til caller"
  );

  // Reservationen skal være slettet (ét delete-kald på training_day_runs med korrekte filtre).
  const tdrDeletes = deleteCalls.filter((c) => c.table === "training_day_runs");
  assert.equal(tdrDeletes.length, 1, "ét delete-kald på training_day_runs");
  const delFilters = Object.fromEntries(tdrDeletes[0].filters);
  assert.equal(delFilters.team_id, TEAM_ID, "delete filtrerer på team_id");
  assert.equal(delFilters.tick_date, "2026-06-12", "delete filtrerer på tick_date");

  // Ingen rækker i training_day_runs (slettet efter fejl).
  assert.equal(state.training_day_runs.length, 0, "reservation fjernet fra state — retry ville lykkes");
});

// ── Test 7: rapport indeholder alle påkrævede felter ─────────────────────────
test("rapport-form: alle påkrævede top-level + pr-rytter-felter til stede", async () => {
  const state = seedState();
  const supabase = createMockSupabase(state);

  const { report } = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  // Top-level
  assert.ok(Array.isArray(report.riders));
  assert.equal(typeof report.bonus_applied, "boolean");
  assert.equal(typeof report.executed_by, "string");
  assert.equal(typeof report.tick_date, "string");

  // Per-rytter
  const rr = report.riders[0];
  for (const field of ["rider_id", "name", "score", "gains", "gains_detail", "status", "form", "fatigue", "fatigue_delta", "injured", "injury_days", "focus", "intensity"]) {
    assert.ok(field in rr, `rapport mangler felt: ${field}`);
  }
});

// ── Test 9: Rytter ved loft — ingen ability-write, condition opdateres stadig ──
test("rytter ved loft: ingen ability-ændringer, kun condition opdateres", async () => {
  const highAbilities = Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 80]));
  const caps80 = Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 80]));
  const state = seedState({
    abilities: [makeAbilityRow("r1", { ...highAbilities, ability_caps: caps80, ability_progress: null })],
    conditions: [makeCondition("r1", { fatigue: 5 })],
  });
  const supabase = createMockSupabase(state);

  await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const ab = state.rider_derived_abilities.find((a) => a.rider_id === "r1");
  for (const k of VISIBLE_ABILITIES) {
    assert.equal(ab[k], 80, `ability ${k} må ikke stige over loftet`);
  }
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  assert.ok(cond && typeof cond.fatigue === "number", "condition upserted selv ved cap");
});

// ── Test 10: gains_detail giver faktisk tal-spring pr. gevinst (#1305 polish) ──
test("rapport-række inkluderer gains_detail med from/to pr. gevinst", async () => {
  // Rytter med climbing-progress 0.999 + vo2max/hard → climbing rammer +1 i dag.
  const state = seedState({
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.ok(rr.gains.climbing >= 1, "climbing fik mindst +1");
  assert.ok(rr.gains_detail, "gains_detail tilstede");
  const jump = rr.gains_detail.climbing;
  assert.ok(jump, "climbing-spring tilstede");
  assert.equal(jump.from, 50, "from = pre-tick værdi");
  assert.equal(jump.to, 50 + rr.gains.climbing, "to = pre-tick + gevinst");
  // Kun evner med gevinst er i gains_detail.
  const positiveGains = Object.keys(rr.gains).filter((k) => rr.gains[k] > 0).length;
  assert.equal(Object.keys(rr.gains_detail).length, positiveGains, "gains_detail dækker netop de positive gevinster");
});

// ── Test 11: #2000 — gevinst-dag snapshotter den fulde evnevektor til historik ──
test("ability-history: en tick m. gevinst skriver én daily_training-snapshot m. fuld vektor", async () => {
  const state = seedState({
    // climbing-progress 0.999 → ét vo2max/hard-tick tipper climbing +1 (samme trick som Test 10).
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.ok(rr.gains.climbing >= 1, "forudsætning: rytteren fik en gevinst");

  const hist = state.rider_derived_ability_history ?? [];
  assert.equal(hist.length, 1, "præcis én historik-række for den ene rytter m. gevinst");
  const row = hist[0];
  assert.equal(row.rider_id, "r1");
  assert.equal(row.source, "daily_training");
  assert.equal(row.snapshot_date, "2026-06-12");
  assert.equal(row.season_number, SEASON_NUMBER);
  // Fuld 15-evne-vektor, post-tick (climbing = pre 50 + gevinst).
  for (const k of VISIBLE_ABILITIES) {
    assert.equal(typeof row.abilities[k], "number", `abilities.${k} er et tal`);
  }
  assert.equal(row.abilities.climbing, 50 + rr.gains.climbing, "snapshot = post-tick værdi");
});

// ── Test 12: #2000 — flad dag (ingen gevinst) giver INGEN historik-række ────────
test("ability-history: en flad dag (skadet rytter, ingen gevinst) skriver ingen snapshot", async () => {
  const state = seedState({
    conditions: [makeCondition("r1", { injured_until: "2026-06-20" })], // skadet → no gains
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state);

  await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal((state.rider_derived_ability_history ?? []).length, 0, "ingen historik på en flad dag");
});

// ── Test 13: #2000 — historik-fejl er best-effort (kaster ikke, dagen committer) ─
test("ability-history: en upsert-fejl kaster ikke — træningsdagen committes alligevel", async () => {
  const state = seedState({
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  const supabase = createMockSupabase(state, { injectHistoryError: true });

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  // Trænings-dagen er committet trods historik-fejlen (best-effort).
  assert.equal(result.alreadyRan, false);
  assert.ok(result.report, "rapport returneret trods historik-fejl");
  const runRow = state.training_day_runs.find((r) => r.team_id === TEAM_ID);
  assert.ok(runRow?.report?.tick_date, "training_day_runs committet");
  assert.equal((state.rider_derived_ability_history ?? []).length, 0, "historik ikke skrevet (fejlen blev slugt)");
});

// ── #1895 PR 1: ugentlig træningsrytme på holdniveau ──────────────────────────
// NOW = 2026-06-12T10:00+02:00 → Copenhagen-dato "2026-06-12" → fredag ("fri").
// #2438-fix: holdrytmen er kun DEFAULT for ryttere UDEN egen eksplicit plan —
// se de to tests nedenfor for den opdaterede kontrakt (rider uden plan følger
// rytmen; rider MED egen plan overtrumfer den).
test("ugerytme: rytter UDEN egen plan følger holdets rytme (fredag='rest')", async () => {
  const state = seedState(); // ingen training_plans-row for r1 → intet eksplicit override
  state.training_week_plans = [{
    team_id: TEAM_ID, rider_id: null,
    days: { mon: { intensity: "hard" }, tue: { intensity: "hard" }, wed: { intensity: "hard" },
      thu: { intensity: "hard" }, fri: { intensity: "rest" }, sat: { intensity: "hard" }, sun: { intensity: "rest" } },
  }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.intensity, "rest", "uden egen plan er holdrytmen (rest) DEFAULT for rytteren");
  assert.deepEqual(rr.gains, {}, "rest → ingen ability-gains i dag");
});

// #2438 — regressionstest for selve bug-rapporten: manager satte holdrytme=hard
// (alle dage), men en enkelt rytter havde sin EGEN plan sat til "rest". Rytteren
// trænede alligevel hard, fordi holdrytmen dengang ubetinget slog rytterens egen
// plan. Kontrakten nu: en individuel rytter-indstilling overtrumfer rutinen.
test("ugerytme: #2438 — rytter MED egen eksplicit plan ('rest') overtrumfer holdrytmen ('hard')", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "rest" }],
  });
  state.training_week_plans = [{
    team_id: TEAM_ID, rider_id: null,
    days: { mon: { intensity: "hard" }, tue: { intensity: "hard" }, wed: { intensity: "hard" },
      thu: { intensity: "hard" }, fri: { intensity: "hard" }, sat: { intensity: "hard" }, sun: { intensity: "hard" } },
  }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.intensity, "rest", "rytterens EGEN plan (rest) vinder over holdrytmen (hard) — #2438");
  assert.equal(rr.focus, "vo2max", "fokus er UÆNDRET af ugerytmen — bor kun i training_plans");
  assert.deepEqual(rr.gains, {}, "rest → ingen ability-gains i dag");
});

test("ugerytme: hold UDEN rytme-row → uændret adfærd (regressions-guard, bit-identisk med i dag)", async () => {
  const withPlan = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  }); // ingen training_week_plans-row
  const resultWithoutRhythm = await runTeamTrainingDay({
    supabase: createMockSupabase(withPlan), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  assert.equal(resultWithoutRhythm.report.riders[0].intensity, "hard", "uden holdrytme følger dagen stadig plan-intensiteten uændret");

  // Samme scenarie med en flad "normal hver dag"-rytme, men rytteren har nu
  // INGEN egen plan (falder til DEFAULT_PROGRAM) — så rytmen ER default for
  // rytteren, og "normal" gælder.
  const withFlatRhythm = seedState(); // ingen training_plans-row
  withFlatRhythm.training_week_plans = [{
    team_id: TEAM_ID, rider_id: null,
    days: { mon: { intensity: "normal" }, tue: { intensity: "normal" }, wed: { intensity: "normal" },
      thu: { intensity: "normal" }, fri: { intensity: "normal" }, sat: { intensity: "normal" }, sun: { intensity: "normal" } },
  }];
  const resultFlat = await runTeamTrainingDay({
    supabase: createMockSupabase(withFlatRhythm), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  assert.equal(resultFlat.report.riders[0].intensity, "normal", "uden egen plan gælder holdrytmen (normal) som default");

  // #2438 — HAR rytteren derimod sin egen eksplicitte plan ('hard'), vinder DEN
  // over den flade rytme ('normal'), selvom rytmen ER sat for dagen.
  const withOwnPlanOverFlatRhythm = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  withOwnPlanOverFlatRhythm.training_week_plans = withFlatRhythm.training_week_plans;
  const resultOwnPlanWins = await runTeamTrainingDay({
    supabase: createMockSupabase(withOwnPlanOverFlatRhythm), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  assert.equal(resultOwnPlanWins.report.riders[0].intensity, "hard", "#2438 — rytterens egen plan (hard) vinder over holdrytmen (normal)");
});

test("ugerytme: bonus_applied følger stadig UDELUKKENDE executedBy (rytmen rører den ikke)", async () => {
  const state = seedState();
  state.training_week_plans = [{
    team_id: TEAM_ID, rider_id: null,
    days: { mon: { intensity: "hard" }, tue: { intensity: "hard" }, wed: { intensity: "hard" },
      thu: { intensity: "hard" }, fri: { intensity: "hard" }, sat: { intensity: "hard" }, sun: { intensity: "hard" } },
  }];
  const managerResult = await runTeamTrainingDay({
    supabase: createMockSupabase(state), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  assert.equal(managerResult.report.bonus_applied, true);

  const state2 = seedState();
  state2.training_week_plans = state.training_week_plans;
  const assistantResult = await runTeamTrainingDay({
    supabase: createMockSupabase(state2), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "assistant", now: NOW,
  });
  assert.equal(assistantResult.report.bonus_applied, false);
});

// ── #1895 PR 2: rytter-pr-dag-override (rider_id sat i training_week_plans) ────
// #2438: r2 har bevidst INGEN egen training_plans-row her — testen viser at
// holdrytmen kun er default for en rytter der HVERKEN har en individuel
// ugeplan-override ELLER sin egen eksplicitte plan. Havde r2 en egen plan
// ("hard"), ville DEN nu vinde over rytmen (se testen umiddelbart derefter).
test("rytter-override: r1's egen override vinder over holdets ugerytme", async () => {
  const state = seedState({
    riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })],
    abilities: [makeAbilityRow("r1"), makeAbilityRow("r2")],
    plans: [
      { rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" },
    ],
  });
  state.training_week_plans = [
    // Holdets rytme: fredag = "normal".
    { team_id: TEAM_ID, rider_id: null, days: {
      mon: { intensity: "normal" }, tue: { intensity: "normal" }, wed: { intensity: "normal" },
      thu: { intensity: "normal" }, fri: { intensity: "normal" }, sat: { intensity: "normal" }, sun: { intensity: "normal" },
    } },
    // r1's egen override: fredag = "rest" — skal vinde over BÅDE holdrytmen OG plan-intensiteten.
    { team_id: TEAM_ID, rider_id: "r1", days: {
      mon: { intensity: "hard" }, tue: { intensity: "hard" }, wed: { intensity: "hard" },
      thu: { intensity: "hard" }, fri: { intensity: "rest" }, sat: { intensity: "hard" }, sun: { intensity: "hard" },
    } },
  ];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const r1Row = result.report.riders.find((r) => r.rider_id === "r1");
  const r2Row = result.report.riders.find((r) => r.rider_id === "r2");
  assert.equal(r1Row.intensity, "rest", "r1's egen override (rest) vinder over holdrytmen (normal)");
  assert.equal(r2Row.intensity, "normal", "r2 uden override OG uden egen plan falder tilbage til holdets ugerytme");
  assert.equal(r1Row.focus, "vo2max", "fokus er UÆNDRET af rytter-override — bor kun i training_plans");
});

test("rytter-override: uden holdrytme falder rytteren tilbage til holdets/sæson-intensitet uændret (regression)", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  }); // ingen training_week_plans-rows overhovedet
  const result = await runTeamTrainingDay({
    supabase: createMockSupabase(state), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  assert.equal(result.report.riders[0].intensity, "hard", "ingen override/rytme → uændret plan-intensitet");
});

// ── Plan B (#1441): trænings-facilitet + chef wired ind i tick'et ──────────────
test("Plan B: trænings-facilitet + chef løfter dags-score; uden club-data = bit-identisk baseline", async () => {
  // Baseline: intet club-data (team_facilities/team_staff findes ikke) → neutral kontekst.
  const baseState = seedState();
  const baseResult = await runTeamTrainingDay({
    supabase: createMockSupabase(baseState), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  const baseScore = baseResult.report.riders[0].score;
  assert.ok(baseScore > 0, "baseline-tick giver positiv score");

  // Med t5-træningscenter + aktiv chef (ability-række persisteret, fysisk-stærk).
  const clubState = seedState();
  clubState.team_facilities = [{ team_id: TEAM_ID, track: "training", tier: 5 }];
  clubState.team_staff = [{ id: "st-1", team_id: TEAM_ID, role: "training", status: "active", tier: 5, name: "Karel Novotny" }];
  clubState.staff_derived_abilities = [{ staff_id: "st-1", overall: 90, dimensions: { physical: 95, mental: 60, technical: 60 }, levels: { u23: 90, senior: 70 } }];
  const clubResult = await runTeamTrainingDay({
    supabase: createMockSupabase(clubState), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  const clubScore = clubResult.report.riders[0].score;

  // Facilitets-magnituden (1 + effectiveBonus ≈ 1.16 ved t5/overall-90) + u23-match (#2529)
  // skal give en STRENGT højere dags-score end baseline (samme rytter/dato/noise-seed).
  assert.ok(clubScore > baseScore, `club-score ${clubScore} skal være > baseline ${baseScore}`);

  // Et hold m. tier 0 + ingen chef (rækker findes men er neutrale) = præcis baseline.
  const zeroState = seedState();
  zeroState.team_facilities = [{ team_id: TEAM_ID, track: "training", tier: 0 }];
  zeroState.team_staff = [];
  const zeroResult = await runTeamTrainingDay({
    supabase: createMockSupabase(zeroState), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });
  assert.equal(zeroResult.report.riders[0].score, baseScore, "tier 0 → bit-identisk med baseline");
});

// #6596: et kort Supabase-502 paa facilitets-opslaget maa ALDRIG afregne holdet uden
// bonus. Tick'et skal kaste, reservationen slettes, og intet er skrevet, saa naeste
// sweep tager holdet igen og faar bonussen med.
test("#6596: 502 paa team_facilities → tick kaster, reservation slettet, ingen afregning uden bonus", async () => {
  const deleteCalls = [];
  const state = seedState();
  state.team_facilities = [{ team_id: TEAM_ID, track: "training", tier: 5 }];
  const abilitiesBefore = structuredClone(state.rider_derived_abilities);
  const conditionsBefore = structuredClone(state.rider_condition);
  const base = createMockSupabase(state, { deleteCalls });
  const html502 = "<!DOCTYPE html><html><head><title>supabase.co | 502: Bad gateway</title></head><body>cf-error-details</body></html>";
  const gateway502 = { data: null, error: { message: html502 }, status: 502 };
  const failing = { select: () => failing, eq: () => failing, then: (resolve) => Promise.resolve(gateway502).then(resolve) };
  const supabase = { ...base, from: (table) => (table === "team_facilities" ? failing : base.from(table)) };

  await assert.rejects(
    () => runTeamTrainingDay({
      supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
      executedBy: "assistant", now: NOW,
    }),
    (err) => err.retryable === true && /502 Bad gateway/.test(err.message) && !/<html/i.test(err.message)
      // #6798: en forbigaaende gateway-fejl er IKKE "traening i gang" (Train now: 500 + Sentry).
      && !isTrainingReservationHeldError(err),
  );
  assert.equal(deleteCalls.filter((c) => c.table === "training_day_runs").length, 1, "reservationen slettes");
  assert.equal(state.training_day_runs.length, 0, "ingen run-raekke: naeste sweep tager holdet igen");
  assert.deepEqual(state.rider_derived_abilities, abilitiesBefore, "ingen ability-writes uden bonus");
  assert.deepEqual(state.rider_condition, conditionsBefore, "ingen condition-writes");

  // Naeste sweep (gatewayen er oppe igen) kan afregne holdet, nu med facilitets-
  // konteksten indlaest (bonus-effekten selv daekkes af Plan B-testen ovenfor).
  const retry = await runTeamTrainingDay({
    supabase: base, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "assistant", now: NOW,
  });
  assert.equal(retry.alreadyRan, false);
  assert.equal(state.training_day_runs.length, 1);
});

// #6596 (Codex-fund): sletningen af reservationen rammer typisk samme nedbrud.
// Den proeves igen, saa holdet ikke staar med en pending-raekke resten af dagen.
test("#6596: fejlet oprydning af reservationen proeves igen, indtil den lykkes", async () => {
  const deleteCalls = [];
  const state = seedState();
  state.team_facilities = [{ team_id: TEAM_ID, track: "training", tier: 5 }];
  const base = createMockSupabase(state, { deleteCalls });
  const gateway502 = { data: null, error: { message: "Bad gateway" }, status: 502 };
  const failing = { select: () => failing, eq: () => failing, then: (resolve) => Promise.resolve(gateway502).then(resolve) };
  let failedDeletes = 0;
  const failingDelete = { eq: () => failingDelete, then: (resolve) => { failedDeletes += 1; return Promise.resolve({ error: { message: "Bad gateway" } }).then(resolve); } };
  const supabase = {
    ...base,
    from: (table) => {
      if (table === "team_facilities") return failing;
      if (table === "training_day_runs" && failedDeletes < 2) {
        const q = base.from(table);
        return new Proxy(q, { get: (target, prop) => (prop === "delete" ? () => failingDelete : target[prop]) });
      }
      return base.from(table);
    },
  };
  await assert.rejects(() => runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "assistant", now: NOW,
  }), (err) => err.retryable === true);
  assert.equal(failedDeletes, 2, "to fejlede sletninger");
  assert.equal(deleteCalls.filter((c) => c.table === "training_day_runs").length, 1, "tredje forsoeg sletter");
  assert.equal(state.training_day_runs.length, 0, "ingen efterladt reservation");
});

// ── #6759: forældet pending-reservation paa den gamle kalenderdags-sti ─────────
const minutesAfter = (date, minutes) => new Date(date.getTime() + minutes * 60 * 1000);
function seedLegacyRun(state, { stage, createdAt, report } = {}) {
  state.training_day_runs.push({
    id: "run-stale", team_id: TEAM_ID, tick_date: "2026-06-12", executed_by: "assistant", bonus_applied: false,
    created_at: createdAt.toISOString(),
    report: report ?? { pending: true, stage, token: "token-of-a-dead-run" },
  });
}
const runLegacy = (supabase, now) => runTeamTrainingDay({
  supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER, executedBy: "assistant", now,
});

test("#6759: reservationen baerer stadie + token; afregningen erstatter den med rapporten", async () => {
  const state = seedState();
  const reportsSeen = [];
  const base = createMockSupabase(state);
  const supabase = { ...base, from: (table) => {
    if (table === "riders") reportsSeen.push(structuredClone(state.training_day_runs[0]?.report));
    return base.from(table);
  } };
  const result = await runLegacy(supabase, NOW);
  assert.equal(result.alreadyRan, false);
  assert.equal(reportsSeen[0].stage, LEGACY_RESERVATION_STAGE_LOADING, "phase 1 koerer under 'loading'");
  assert.equal(typeof reportsSeen[0].token, "string");
  assert.equal(state.training_day_runs.length, 1);
  assert.equal(state.training_day_runs[0].report.stage, undefined, "afregnet raekke har intet stadie");
  assert.equal(state.training_day_runs[0].report.pending, undefined);
});

test("#6759: haengende 'loading'-reservation aeldre end taerskelen → holdet afregnes én gang", async () => {
  const deleteCalls = [];
  const state = seedState();
  seedLegacyRun(state, { stage: LEGACY_RESERVATION_STAGE_LOADING, createdAt: NOW });
  const later = new Date(NOW.getTime() + STALE_LEGACY_RESERVATION_MS + 60 * 1000);
  const supabase = createMockSupabase(state, { deleteCalls });

  const first = await runLegacy(supabase, later);
  assert.equal(first.alreadyRan, false, "forældet reservation frigives, holdet afregnes");
  assert.equal(first.report.riders.length, 1);
  assert.equal(state.training_day_runs.length, 1, "én raekke for (hold, dato)");
  assert.equal(state.training_day_runs[0].report.tick_date, "2026-06-12");
  const releases = deleteCalls.filter((c) => c.table === "training_day_runs");
  assert.equal(releases.length, 1, "én betinget sletning");
  const filters = Object.fromEntries(releases[0].filters.filter((f) => f[2] !== "meta").map((f) => [f[0], [f[1], f[2]]]));
  assert.deepEqual(filters["report->>stage"], [LEGACY_RESERVATION_STAGE_LOADING, "eq"]);
  assert.equal(filters.created_at[1], "lt", "kun raekker aeldre end taerskelen");
  const conditionAfter = structuredClone(state.rider_condition);
  const abilitiesAfter = structuredClone(state.rider_derived_abilities);

  const second = await runLegacy(supabase, minutesAfter(later, 1));
  assert.equal(second.alreadyRan, true, "naeste koersel ser den afregnede raekke");
  assert.deepEqual(state.rider_condition, conditionAfter, "ingen dobbelt-afregning (condition)");
  assert.deepEqual(state.rider_derived_abilities, abilitiesAfter, "ingen dobbelt-afregning (evner)");
});

test("#6759: frisk 'loading'-reservation → springes over med retryable fejl, intet skrevet, raekken staar", async () => {
  const state = seedState();
  seedLegacyRun(state, { stage: LEGACY_RESERVATION_STAGE_LOADING, createdAt: NOW });
  const snapshot = () => structuredClone({ runs: state.training_day_runs, abilities: state.rider_derived_abilities, conditions: state.rider_condition });
  const before = snapshot();
  await assert.rejects(() => runLegacy(createMockSupabase(state), minutesAfter(NOW, 1)),
    (err) => err.retryable === true && /held by an unfinished run/.test(err.message)
      && isTrainingReservationHeldError(err)); // #6798: Train now svarer 409 training_in_progress
  assert.deepEqual(snapshot(), before, "intet roert: hverken reservation, evner eller condition");
});

test("#6798: isTrainingReservationHeldError kraever baade retryable og reservations-koden", () => {
  assert.equal(isTrainingReservationHeldError(null), false);
  assert.equal(isTrainingReservationHeldError(new Error("boom")), false);
  assert.equal(isTrainingReservationHeldError(Object.assign(new Error("gateway"), { retryable: true })), false);
  assert.equal(isTrainingReservationHeldError(Object.assign(new Error("x"), { code: "training_reservation_held" })), false);
  assert.equal(isTrainingReservationHeldError(Object.assign(new Error("x"), { retryable: true, code: "training_reservation_held" })), true);
});

test("#6798: isReclaimableLegacyReservation laeser det smalle sweep-format (stage-kolonne, ingen report)", () => {
  const old = new Date(NOW.getTime() - STALE_LEGACY_RESERVATION_MS - 1000).toISOString();
  assert.equal(isReclaimableLegacyReservation({ stage: LEGACY_RESERVATION_STAGE_LOADING, created_at: old }, NOW), true);
  assert.equal(isReclaimableLegacyReservation({ stage: LEGACY_RESERVATION_STAGE_LOADING, created_at: NOW.toISOString() }, NOW), false);
  assert.equal(isReclaimableLegacyReservation({ stage: LEGACY_RESERVATION_STAGE_WRITING, created_at: old }, NOW), false);
  assert.equal(isReclaimableLegacyReservation({ stage: null, created_at: old }, NOW), false, "afregnet raekke: report->>stage er null");
});

test("#6759: afregnet run, 'writing' og gammelt format frigives aldrig, uanset alder", async () => {
  const old = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
  for (const seed of [
    { report: { riders: [], bonus_applied: false, executed_by: "assistant", tick_date: "2026-06-12", game_day: null } },
    { stage: LEGACY_RESERVATION_STAGE_WRITING },
    { report: { pending: true } },
  ]) {
    const deleteCalls = [];
    const state = seedState();
    seedLegacyRun(state, { ...seed, createdAt: old });
    const snapshot = () => structuredClone({ runs: state.training_day_runs, abilities: state.rider_derived_abilities, conditions: state.rider_condition });
  const before = snapshot();
    const result = await runLegacy(createMockSupabase(state, { deleteCalls }), NOW);
    assert.equal(result.alreadyRan, true, `alreadyRan for ${JSON.stringify(seed)}`);
    assert.equal(deleteCalls.length, 0, "ingen sletning");
    assert.deepEqual(snapshot(), before, "intet roert");
  }
});

test("#6759: issue-scenariet — sletningen fejler 3 gange, holdet afregnes ved en senere koersel, én gang", async () => {
  const state = seedState();
  state.team_facilities = [{ team_id: TEAM_ID, track: "training", tier: 5 }];
  const base = createMockSupabase(state);
  const gateway502 = { data: null, error: { message: "Bad gateway" }, status: 502 };
  const failing = { select: () => failing, eq: () => failing, then: (resolve) => Promise.resolve(gateway502).then(resolve) };
  const failingDelete = { eq: () => failingDelete, then: (resolve) => Promise.resolve({ error: { message: "Bad gateway" } }).then(resolve) };
  const outage = { ...base, from: (table) => {
    if (table === "team_facilities") return failing;
    if (table === "training_day_runs") {
      const q = base.from(table);
      return new Proxy(q, { get: (target, prop) => (prop === "delete" ? () => failingDelete : target[prop]) });
    }
    return base.from(table);
  } };
  await assert.rejects(() => runLegacy(outage, NOW), (err) => err.retryable === true);
  assert.equal(state.training_day_runs.length, 1, "reservationen blev staaende under nedbruddet");
  assert.equal(state.training_day_runs[0].report.stage, LEGACY_RESERVATION_STAGE_LOADING);
  state.training_day_runs[0].created_at = NOW.toISOString(); // databasens DEFAULT now()

  await assert.rejects(() => runLegacy(base, minutesAfter(NOW, 1)), (err) => err.retryable === true,
    "inden for taerskelen: ikke afregnet, sweepen taeller en fejl og proever igen");
  const settled = await runLegacy(base, new Date(NOW.getTime() + STALE_LEGACY_RESERVATION_MS + 1000));
  assert.equal(settled.alreadyRan, false, "efter taerskelen: holdet afregnes");
  const again = await runLegacy(base, new Date(NOW.getTime() + 2 * STALE_LEGACY_RESERVATION_MS));
  assert.equal(again.alreadyRan, true, "og aldrig igen");
  assert.equal(state.training_day_runs.length, 1);
});

test("#6759: taber koerslen frigivelsen eller det nye INSERT til en samtidig koersel → retryable, ikke alreadyRan", async () => {
  const later = new Date(NOW.getTime() + STALE_LEGACY_RESERVATION_MS + 60 * 1000);
  // a) Den anden koersel sletter raekken mellem vores opslag og vores sletning.
  {
    const state = seedState();
    seedLegacyRun(state, { stage: LEGACY_RESERVATION_STAGE_LOADING, createdAt: NOW });
    const base = createMockSupabase(state);
    const supabase = { ...base, from: (table) => {
      const q = base.from(table);
      if (table !== "training_day_runs") return q;
      return new Proxy(q, { get: (target, prop) => (prop === "delete" ? () => {
        state.training_day_runs = []; // vinderen kom foerst
        return target.delete();
      } : target[prop]) });
    } };
    await assert.rejects(() => runLegacy(supabase, later), (err) => err.retryable === true && /held by an unfinished run/.test(err.message));
  }
  // b) Vi frigiver, men vinderen naar at reservere foer vores nye INSERT.
  {
    const state = seedState();
    seedLegacyRun(state, { stage: LEGACY_RESERVATION_STAGE_LOADING, createdAt: NOW });
    const winner = { id: "run-winner", team_id: TEAM_ID, tick_date: "2026-06-12", created_at: later.toISOString(),
      report: { pending: true, stage: LEGACY_RESERVATION_STAGE_LOADING, token: "token-of-the-winner" } };
    const base = createMockSupabase(state);
    let inserts = 0;
    const supabase = { ...base, from: (table) => {
      const q = base.from(table);
      if (table !== "training_day_runs") return q;
      return new Proxy(q, { get: (target, prop) => (prop === "insert" ? (row) => {
        inserts += 1;
        if (inserts === 2) state.training_day_runs.push(structuredClone(winner));
        return target.insert(row);
      } : target[prop]) });
    } };
    await assert.rejects(() => runLegacy(supabase, later), (err) => err.retryable === true);
    assert.deepEqual(state.training_day_runs, [winner], "vinderens reservation staar uroert");
  }
});

test("#6759: tom trup — en overtaget koersel overskriver ikke den nye ejers raekke", async () => {
  const state = seedState({ riders: [], abilities: [], conditions: [] });
  const base = createMockSupabase(state);
  const newOwner = { pending: true, stage: LEGACY_RESERVATION_STAGE_LOADING, token: "token-of-the-new-owner" };
  const supabase = { ...base, from: (table) => {
    if (table === "riders") state.training_day_runs[0].report = { ...newOwner };
    return base.from(table);
  } };
  await assert.rejects(() => runLegacy(supabase, NOW), /reservation no longer held/);
  assert.equal(state.training_day_runs.length, 1);
  assert.deepEqual(state.training_day_runs[0].report, newOwner, "den nye ejers raekke er uroert");

  // Uden overtagelse afregnes den tomme trup som foer.
  const fresh = seedState({ riders: [], abilities: [], conditions: [] });
  const result = await runLegacy(createMockSupabase(fresh), NOW);
  assert.equal(result.alreadyRan, false);
  assert.equal(fresh.training_day_runs[0].report.riders.length, 0);
  assert.equal(fresh.training_day_runs[0].report.stage, undefined);
});

test("#6759: en overtaget koersel skriver intet og sletter ikke den nye ejers reservation", async () => {
  const state = seedState();
  const before = structuredClone({ abilities: state.rider_derived_abilities, conditions: state.rider_condition });
  const base = createMockSupabase(state);
  const newOwner = { pending: true, stage: LEGACY_RESERVATION_STAGE_LOADING, token: "token-of-the-new-owner" };
  const supabase = { ...base, from: (table) => {
    // Midt i phase 1 frigiver en anden koersel reservationen og reserverer forfra.
    if (table === "riders") state.training_day_runs[0].report = { ...newOwner };
    return base.from(table);
  } };
  await assert.rejects(() => runLegacy(supabase, NOW), /reservation no longer held/);
  assert.equal(state.training_day_runs.length, 1, "den nye ejers raekke staar");
  assert.deepEqual(state.training_day_runs[0].report, newOwner, "og er uroert");
  assert.deepEqual({ abilities: state.rider_derived_abilities, conditions: state.rider_condition }, before, "intet skrevet");
});

// ── #3459 fase 2a: løbsdags-motoren (D1 løbsdags-gate + D3 recovery-konstanter) ──
// NOW = 2026-06-12T10:00+02:00 → tickDate "2026-06-12" i dansk tid.
const IMPORTED_AT_TODAY = "2026-06-12T08:00:00Z"; // 10:00 CEST — inde i tickDate's danske døgn
const IMPORTED_AT_YESTERDAY = "2026-06-11T08:00:00Z"; // udenfor tickDate's danske døgn

// #4277: motoren læser nu TO uafhængige flag. Denne helper tænder begge, så de
// eksisterende D1/D2/D3-tests bliver ved med at måle den "fuldt tændte" adfærd de
// blev skrevet til. Selve splittet dækkes af sit eget test-afsnit nedenfor.
function seedFlagOn(state, value = "on") {
  state.app_config = [
    { key: RACE_DAY_ENGINE_FLAG_KEY, value },
    { key: RACE_DAY_DEVELOPMENT_FLAG_KEY, value },
  ];
}

// #4277: kun ÉT af de to flag tændt — de fire kombinationer skal kunne stå frit.
function seedFlags(state, { engine = null, development = null } = {}) {
  state.app_config = [
    ...(engine == null ? [] : [{ key: RACE_DAY_ENGINE_FLAG_KEY, value: engine }]),
    ...(development == null ? [] : [{ key: RACE_DAY_DEVELOPMENT_FLAG_KEY, value: development }]),
  ];
}

test("D1+D2 (flag on): racede rytteren i dag → race-udvikling (IKKE 0), plan urørt, load=0 (ikke rest -14)", async () => {
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", imported_at: IMPORTED_AT_TODAY }];
  const plansSnapshot = JSON.parse(JSON.stringify(state.training_plans));
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  // #3459 D2 (implementering): raced dage giver IKKE længere score=0 — raceRedaget
  // "det erstattede pas" bliver til race-udvikling i stedet (applyRaceDevelopmentTick),
  // omdirigeret til løbsprofilens relevante evner. Testen hed oprindeligt "intet
  // tick" fra D1-alene-fasen (før D2 landede på samme branch) — opdateret her.
  assert.ok(rr.score > 0, `løbsdag giver race-udvikling, ikke 0 (var ${rr.score})`);
  assert.equal(rr.intensity, "race", "rapporten markerer dagen som løbsdag");
  assert.equal(rr.race_day, true, "rapport-feltet race_day markerer løbsdagen");
  assert.equal(rr.injured, false, "løbsdag er ikke det samme som skade");

  // G5-invariant: managerens PLAN (training_plans) er ALDRIG rørt af motoren.
  assert.deepEqual(state.training_plans, plansSnapshot, "training_plans uændret efter en løbsdag");

  // D1: load=0 på løbsdage — IKKE rest-intensitetens -14. Krydstjek mod den ægte
  // nextFatigue-formel med "race" (ukendt DAILY_TRAINING_CONFIG.fatigueLoad-nøgle
  // → 0) og D3's flag-on-recovery-pakke.
  const expectedFatigue = nextFatigue({
    fatigue: 30, intensity: "race", recoveryAbility: 50, ...RACE_DAY_ENGINE_RECOVERY_CONFIG,
  });
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  assert.equal(cond.fatigue, expectedFatigue, `løbsdags-træthed skal matche nextFatigue(load=0, D3-pakke): ${expectedFatigue}`);
});

test("D1 (flag on): rytter der IKKE racede i dag træner normalt (kun de racende springes over)", async () => {
  const state = seedState({
    riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })],
    abilities: [makeAbilityRow("r1"), makeAbilityRow("r2", { ability_progress: { climbing: 0.999 } })],
    conditions: [makeCondition("r1"), makeCondition("r2")],
    plans: [
      { rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" },
      { rider_id: "r2", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" },
    ],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", imported_at: IMPORTED_AT_TODAY }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const r1 = result.report.riders.find((r) => r.rider_id === "r1");
  const r2 = result.report.riders.find((r) => r.rider_id === "r2");
  assert.equal(r1.race_day, true, "r1 racede — løbsdags-gate aktiv");
  assert.deepEqual(r1.gains, {}, "r1 (racede) får ingen gains");
  assert.equal(r2.race_day, false, "r2 racede ikke — normal træningsdag");
  assert.ok(r2.gains.climbing >= 1, "r2 (ikke racede) trænede normalt og fik en gevinst");
});

test("D1: race_results uden for tickDate's danske døgn tæller IKKE som løbsdag", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", imported_at: IMPORTED_AT_YESTERDAY }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.race_day, false, "gårsdagens løb tæller ikke som i dags løbsdag");
  assert.ok(rr.gains.climbing >= 1, "rytteren trænede normalt i dag");
});

test("D1 fail-safe: race-results-lookup fejler → tom mængde antaget (ingen løbsdag), dagen fejler IKKE", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedFlagOn(state);
  const supabase = createMockSupabase(state, { injectRaceResultsError: "connection timeout" });

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal(result.alreadyRan, false, "en fejlet best-effort-berigelse vælter ikke træningsdagen");
  const rr = result.report.riders[0];
  assert.equal(rr.race_day, false, "fail-safe: ingen løbsdag antaget ved query-fejl");
  assert.ok(rr.gains.climbing >= 1, "rytteren trænede normalt trods fail-safe");
});

test("D1 (flag off, default): et race_results-hit i dag ændrer INTET — bit-identisk med før #3459", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  // Intet app_config-seed → flag off (fail-safe default).
  state.race_results = [{ rider_id: "r1", result_type: "stage", imported_at: IMPORTED_AT_TODAY }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.race_day, false, "flag off → løbsdags-gaten er slet ikke aktiv");
  assert.equal(rr.intensity, "hard", "intensiteten er den ægte plan-intensitet, ikke 'race'");
  assert.ok(rr.gains.climbing >= 1, "rytteren trænede normalt (bit-identisk med før #3459)");
});

// ── #4277: splittet mellem motor-flag (D3) og udviklings-flag (D1+D2) ─────────
//
// Ejer-beslutning 26/8: løbsdags-udviklingen slukkes for S3 og genindføres til
// S4, MENS recovery-konstanterne (D3) og AI-pariteten (D4) bliver on. Før
// splittet gatede ét flag alle fire, så "sluk udviklingen" ville have rullet
// træthedsmedianen tilbage fra 57 til 67 for hele populationen. Disse to tests
// er den egentlige regressionsspærre mod at koblingen sniger sig ind igen.

test("#4277: motor on + udvikling off → racende rytter træner NORMALT, men beholder D3's recovery-pakke", async () => {
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedFlags(state, { engine: "on", development: "off" });
  state.race_results = [{ rider_id: "r1", result_type: "stage", imported_at: IMPORTED_AT_TODAY }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  // D1+D2 er slukket: præcis S2-adfærd for løbsdage.
  assert.equal(rr.race_day, false, "udvikling off → løbsdags-gaten er ikke aktiv");
  assert.equal(rr.intensity, "hard", "rytteren kører sit planlagte pas, ikke 'race'");
  assert.ok(rr.gains.climbing >= 1, "rytteren trænede normalt trods løb samme dag (S2-adfærd)");

  // D3 er STADIG tændt: trætheden skal følge 4.5/0.15-pakken med det ÆGTE
  // trænings-load ("hard"), ikke løbsdagens load=0 og ikke de gamle 4/0.13.
  const expectedFatigue = nextFatigue({
    fatigue: 30, intensity: "hard", recoveryAbility: 50, ...RACE_DAY_ENGINE_RECOVERY_CONFIG,
  });
  const staleFatigue = nextFatigue({ fatigue: 30, intensity: "hard", recoveryAbility: 50 });
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  assert.equal(cond.fatigue, expectedFatigue, "D3-pakken gælder stadig når kun udviklingen er slukket");
  assert.notEqual(expectedFatigue, staleFatigue, "testen er kun meningsfuld hvis de to pakker faktisk giver forskellige tal");
});

test("#4277: motor off + udvikling on → race-udvikling sker, men UDEN D3's recovery-pakke", async () => {
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedFlags(state, { engine: "off", development: "on" });
  state.race_results = [{ rider_id: "r1", result_type: "stage", imported_at: IMPORTED_AT_TODAY }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.race_day, true, "udvikling on → løbsdagen registreres uanset motor-flagget");
  assert.ok(rr.score > 0, `løbet udvikler rytteren (var ${rr.score})`);

  // Motor-flagget er off → CONDITION_CONFIG's status quo, ikke 4.5/0.15.
  const expectedFatigue = nextFatigue({ fatigue: 30, intensity: "race", recoveryAbility: 50 });
  const cond = state.rider_condition.find((c) => c.rider_id === "r1");
  assert.equal(cond.fatigue, expectedFatigue, "uden motor-flagget bruges de gamle recovery-konstanter");
});

// ── #3459 D2: race-udviklings-tick (søster-funktion applyRaceDevelopmentTick) ──

test("D2 (flag on): kendt løbsprofil → KUN profilens relevante evner får progress (aldrig trænings-fokussets evner)", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "sprint", intensity: "hard" }],
    // sprint-fokus (sprint/acceleration) rører IKKE mountain-profilens evner
    // (climbing/endurance/durability) — så et gevinst-hit dér beviser at
    // udviklingen kommer fra RACE_PROFILE_ABILITY_MAP, ikke det (ikke-kørte)
    // trænings-fokus. Baseline-abilities (50, rigeligt gap til de genberegnede
    // livstidslofter) så der reelt ER budget at omfordele.
    abilities: [makeAbilityRow("r1")],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  state.race_stage_profiles = [{ race_id: "race-1", stage_number: 1, profile_type: "mountain" }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.race_day, true);
  assert.ok(rr.score > 0, "race-udvikling gav en positiv score");
  // gains_detail viser KUN mountain-evner hvis en +1 blev krydset — sprint/
  // acceleration (dagens plan-fokus, IKKE relevant for mountain) må ALDRIG stå i
  // gains_detail på en løbsdag.
  for (const ability of Object.keys(rr.gains_detail)) {
    assert.ok(["climbing", "endurance", "durability", "recovery"].includes(ability),
      `${ability} er uden for mountain-profilens evneliste — burde ikke have fået en gevinst`);
  }
  assert.equal(rr.gains.sprint, undefined, "sprint (plan-fokus) må IKKE få gevinst på en løbsdag");
  assert.equal(rr.gains.acceleration, undefined, "acceleration (plan-fokus) må IKKE få gevinst på en løbsdag");
});

test("D2: racet rytter får ALDRIG både trænings-tick OG race-udvikling samme dag (gensidigt udelukkende)", async () => {
  const state = seedState({
    riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })],
    abilities: [makeAbilityRow("r1"), makeAbilityRow("r2", { ability_progress: { climbing: 0.999 } })],
    conditions: [makeCondition("r1"), makeCondition("r2")],
    plans: [
      { rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" },
      { rider_id: "r2", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" },
    ],
  });
  seedFlagOn(state);
  // Kun r1 racede i dag. Mountain-profilen (climbing/endurance/durability) matcher
  // klatrer-rytterens (default primary_type) faktiske vækst-caps — en flad profil
  // ville lægge budgettet på evner UDEN gap for denne rytter-type (klippet til 0
  // ved cap-tjekket) og gøre testen ufølsom for det den faktisk skal bevise.
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  state.race_stage_profiles = [{ race_id: "race-1", stage_number: 1, profile_type: "mountain" }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const r1 = result.report.riders.find((r) => r.rider_id === "r1");
  const r2 = result.report.riders.find((r) => r.rider_id === "r2");
  assert.equal(r1.race_day, true, "r1 racede");
  assert.ok(r1.score > 0, "r1 fik race-udvikling");
  // r1's gevinster må UDELUKKENDE komme fra mountain-profilen (climbing/endurance/
  // durability) — INGEN andre VISIBLE_ABILITIES må stige. Det ville kun kunne ske
  // hvis r1 fik BÅDE trænings-tick OG race-udvikling samme dag.
  for (const ability of Object.keys(r1.gains)) {
    assert.ok(["climbing", "endurance", "durability"].includes(ability),
      `${ability} er uden for mountain-profilen — r1 fik uventet en gevinst uden for race-udviklingens evneliste`);
  }
  assert.equal(r2.race_day, false, "r2 racede ikke — normal træningsdag");
  assert.ok(r2.gains.climbing >= 1, "r2 (vo2max-fokus, ikke racede) fik en normal trænings-gevinst i climbing");
});

test("D2: ukendt/manglende race_stage_profiles-række → 'rolling'-fallback (udvikling anvendes stadig)", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "sprint", intensity: "hard" }],
    abilities: [makeAbilityRow("r1")],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-ukendt", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  // Ingen matchende race_stage_profiles-række for race-ukendt/1.
  state.race_stage_profiles = [];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.race_day, true);
  assert.ok(rr.score > 0, "manglende profil-række falder tilbage til 'rolling' — udvikling sker stadig, ikke 0");
});

test("D2 fail-safe: race_stage_profiles-lookup fejler → 'rolling'-fallback, dagen fejler IKKE", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "sprint", intensity: "hard" }],
    abilities: [makeAbilityRow("r1")],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  const supabase = createMockSupabase(state, { injectRaceStageProfilesError: "connection timeout" });

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.equal(result.alreadyRan, false, "en fejlet profil-berigelse vælter ikke træningsdagen");
  const rr = result.report.riders[0];
  assert.equal(rr.race_day, true);
  assert.ok(rr.score > 0, "fail-safe: 'rolling'-fallback bruges, udvikling sker stadig");
});

test("D2 (flag off): et race_stage_profiles-hit ændrer INTET — race-udvikling er slet ikke aktiv uden flagget", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  // Intet app_config-seed → flag off.
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  state.race_stage_profiles = [{ race_id: "race-1", stage_number: 1, profile_type: "mountain" }];
  const supabase = createMockSupabase(state);

  const result = await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  const rr = result.report.riders[0];
  assert.equal(rr.race_day, false, "flag off → hverken D1- eller D2-gaten er aktiv");
  assert.ok(rr.gains.climbing >= 1, "rytteren trænede normalt (bit-identisk med før #3459), IKKE mountain-profilens evner");
});

test("D2: G5-invariant — training_plans er ALDRIG rørt på en race-udviklings-dag", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "sprint", intensity: "hard" }],
    abilities: [makeAbilityRow("r1")],
  });
  seedFlagOn(state);
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  state.race_stage_profiles = [{ race_id: "race-1", stage_number: 1, profile_type: "itt" }];
  const plansSnapshot = JSON.parse(JSON.stringify(state.training_plans));
  const supabase = createMockSupabase(state);

  await runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
    executedBy: "manager", now: NOW,
  });

  assert.deepEqual(state.training_plans, plansSnapshot, "training_plans uændret efter en race-udviklings-dag");
});

test("D3: recoveryFraction/base følger flagget — on giver mærkbart anderledes træthed end off (samme input)", async () => {
  const onState = seedState({ conditions: [makeCondition("r1", { fatigue: 50, form: 50 })] });
  seedFlagOn(onState);
  const onResult = await runTeamTrainingDay({
    supabase: createMockSupabase(onState), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });

  const offState = seedState({ conditions: [makeCondition("r1", { fatigue: 50, form: 50 })] });
  const offResult = await runTeamTrainingDay({
    supabase: createMockSupabase(offState), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW,
  });

  const onFatigue = onResult.report.riders[0].fatigue;
  const offFatigue = offResult.report.riders[0].fatigue;
  assert.notEqual(onFatigue, offFatigue, "D3-pakken (base 4.5/frac 0.15) skal give et andet resultat end status quo (base 4/frac 0.13)");
  assert.ok(onFatigue < offFatigue, "flag on giver MERE recovery (lavere sluttræthed) end flag off ved samme input");
});

// ── #4846 fase B2: tick pr. løbsdag ───────────────────────────────────────────
// Flaget flytter selve MUTEXEN fra (team_id, tick_date) til
// (team_id, season_id, game_day). Testene nedenfor måler netop den grænse:
// nøglen, seedet, budget-deleren, +1-loftet og historikken — og at flag off er
// bit-identisk med kalenderdags-ticket.

const DIVISION_ID = "div-1";

// Kalender-state der gør holdets løbsdag opslåelig. Etape 1 er STARTET (06:00Z <
// NOW = 08:00Z), etape 2 ligger i fremtiden og må derfor ikke vælges.
function seedRaceDayTick(state, { gameDay = 12, divisionId = DIVISION_ID, value = "on" } = {}) {
  state.app_config = [
    ...(state.app_config ?? []),
    { key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value },
  ];
  state.teams = [{ id: TEAM_ID, league_division_id: divisionId }];
  state.races = [{ id: "race-1", season_id: SEASON_ID, league_division_id: divisionId }];
  state.race_stage_schedule = [
    { race_id: "race-1", stage_number: 1, game_day: gameDay, scheduled_at: "2026-06-12T06:00:00Z" },
    { race_id: "race-1", stage_number: 2, game_day: gameDay + 5, scheduled_at: "2026-06-30T06:00:00Z" },
  ];
}

function runDay(state, extra = {}) {
  return runTeamTrainingDay({
    supabase: createMockSupabase(state), teamId: TEAM_ID, seasonId: SEASON_ID,
    seasonNumber: SEASON_NUMBER, executedBy: "manager", now: NOW, eligibleRiderIds:state.riders.map(rider=>rider.id), ...extra,
  });
}

test("#4846 (flag on): reservationen nøgles på (team_id, season_id, game_day) — tick_date bevares", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });

  const result = await runDay(state);

  assert.equal(result.alreadyRan, false);
  assert.equal(result.gameDay, 12, "motoren rapporterer løbsdagen");
  assert.equal(result.report.game_day, 12, "rapporten bærer løbsdagen");
  assert.equal(state.training_day_runs.length, 1);
  const row = state.training_day_runs[0];
  assert.equal(row.game_day, 12);
  assert.equal(row.season_id, SEASON_ID);
  assert.equal(row.tick_date, "2026-06-12", "tick_date fjernes ALDRIG — hele historik-fladen læser på den");
});

test("#4846 (flag on): andet tick på SAMME løbsdag rammer mutexen → alreadyRan", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });

  const first = await runDay(state);
  const second = await runDay(state);

  assert.equal(first.alreadyRan, false);
  assert.equal(second.alreadyRan, true, "løbsdags-nøglen forhindrer dobbelt-tick samme løbsdag");
  assert.equal(second.gameDay, 12);
  assert.equal(state.training_day_runs.length, 1, "kun ÉN række pr. (hold, sæson, løbsdag)");
});

// ── #6827: holdt reservation paa loebsdags-stien ──────────────────────────────
function seedRaceDayRun(state, { gameDay = 12, createdAt = NOW, report = { pending: true } } = {}) {
  state.training_day_runs.push({
    id: `run-held-${gameDay}`, team_id: TEAM_ID, season_id: SEASON_ID, squad: "senior", game_day: gameDay,
    tick_date: "2026-06-12", executed_by: "assistant", bonus_applied: false,
    created_at: createdAt.toISOString(), report,
  });
}
const raceDaySnapshot = (state) => structuredClone({
  runs: state.training_day_runs, abilities: state.rider_derived_abilities, conditions: state.rider_condition,
});

test("#6827 (flag on): frisk pending loebsdags-raekke (en sweep er i gang) → retryable held-fejl, intet skrevet", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });
  seedRaceDayRun(state, { gameDay: 12, createdAt: NOW });
  const before = raceDaySnapshot(state);
  await assert.rejects(() => runDay(state, { gameDay: 12, now: minutesAfter(NOW, 1) }),
    (err) => isTrainingReservationHeldError(err) && /held by an unfinished run/.test(err.message));
  assert.deepEqual(raceDaySnapshot(state), before, "hverken reservation, evner eller condition roert");
});

test("#6827 (flag on): afregnet loebsdags-raekke → stadig alreadyRan, intet skrevet", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });
  seedRaceDayRun(state, { gameDay: 12, createdAt: NOW, report: { riders: [], game_day: 12, tick_date: "2026-06-12" } });
  const before = raceDaySnapshot(state);
  const result = await runDay(state, { gameDay: 12, now: minutesAfter(NOW, 1) });
  assert.equal(result.alreadyRan, true);
  assert.equal(result.gameDay, 12);
  assert.deepEqual(raceDaySnapshot(state), before);
});

test("#6827 (flag on): forældet pending loebsdags-raekke → alreadyRan som foer (blokeret dag, ingen overtagelse)", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });
  seedRaceDayRun(state, { gameDay: 12, createdAt: NOW });
  const before = raceDaySnapshot(state);
  const later = new Date(NOW.getTime() + STALE_LEGACY_RESERVATION_MS + 60 * 1000);
  const result = await runDay(state, { gameDay: 12, now: later });
  assert.equal(result.alreadyRan, true);
  assert.deepEqual(raceDaySnapshot(state), before, "raekken staar; intet slettet eller skrevet");
});

test("#6827 (flag on): 23505 men raekken er frigivet imens → retryable held-fejl, ikke alreadyRan", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });
  const supabase = createMockSupabase(state, { injectUniqueViolation: true });
  await assert.rejects(() => runTeamTrainingDay({
    supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER, executedBy: "manager",
    now: NOW, gameDay: 12, eligibleRiderIds: state.riders.map((rider) => rider.id),
  }), (err) => isTrainingReservationHeldError(err));
  assert.equal(state.training_day_runs.length, 0);
});

test("#6827: isHeldRaceDayReservation laeser det smalle format (pending som tekst) og report-formatet", () => {
  const fresh = NOW.toISOString();
  const old = new Date(NOW.getTime() - STALE_LEGACY_RESERVATION_MS - 1000).toISOString();
  assert.equal(isHeldRaceDayReservation({ pending: "true", created_at: fresh }, NOW), true);
  assert.equal(isHeldRaceDayReservation({ report: { pending: true }, created_at: fresh }, NOW), true);
  assert.equal(isHeldRaceDayReservation({ pending: "true", created_at: null }, NOW), true, "ukendt alder = levende");
  assert.equal(isHeldRaceDayReservation({ pending: "true", created_at: old }, NOW), false, "forældet");
  assert.equal(isHeldRaceDayReservation({ pending: null, created_at: fresh }, NOW), false, "afregnet");
  assert.equal(isHeldRaceDayReservation({ report: { riders: [] }, created_at: fresh }, NOW), false, "afregnet");
});

test("#4846 (flag on): to forskellige løbsdage på SAMME kalenderdato kører begge", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });

  // gameDay sendes eksplicit — samme sæm fase B4's udløser bruger.
  const first = await runDay(state, { gameDay: 12 });
  const second = await runDay(state, { gameDay: 13 });

  assert.equal(first.alreadyRan, false);
  assert.equal(second.alreadyRan, false, "den gamle (team_id, tick_date)-nøgle må IKKE blokere løbsdag 13");
  assert.equal(state.training_day_runs.length, 2);
  assert.deepEqual(
    state.training_day_runs.map((r) => r.tick_date),
    ["2026-06-12", "2026-06-12"],
    "begge rækker ligger på samme kalenderdato — det er hele pointen",
  );
});

// ── #4847: trup-aksen i nøglen ───────────────────────────────────────────────
test("#4847 (flag on): reservationen bærer squad, default 'senior'", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });

  const result = await runDay(state);

  assert.equal(result.squad, "senior", "motoren rapporterer truppen");
  assert.equal(state.training_day_runs[0].squad, "senior",
    "uden squad i nøglen kolliderer #4620's U23-akse med senior på samme game_day");
});

test("#4847 (flag on): motoren AFVISER en ikke-senior trup indtil rytter-udvælgelsen er trup-scopet", async () => {
  // Nøglen er klar til #4620's tre akser (migrationen), men rytter-queryet vælger
  // stadig HELE holdet. Et 'u23'-tick ville derfor træne hele truppen én gang til
  // under en anden nøgle — dobbelt-kredit, ikke en U23-session. Grænsen er dét der
  // gør det sikkert at have nøglen liggende før #4620 lander.
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });

  const senior = await runDay(state, { squad: "senior" });
  assert.equal(senior.alreadyRan, false);
  assert.equal(senior.squad, "senior");

  await assert.rejects(
    () => runDay(state, { squad: "u23" }),
    /squad 'u23' not supported yet/,
    "en trup uden verificeret medlemskab må ALDRIG kunne åbne en ny nøgle",
  );
  assert.equal(state.training_day_runs.length, 1, "afvisningen må ikke efterlade en reservation");
});

test("#4847 (flag on): ingen manager-bonus på løbsdags-stien", async () => {
  // Ejer 15/9 (§13.3 beslutning 3): knappen giver ingen fordel, kun utålmodighed.
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12 });

  const result = await runDay(state, { executedBy: "manager" });

  assert.equal(result.report.bonus_applied, false,
    "de 25 % er væk når løbsdagen er tick-enheden (beslutning 2, 6/9)");
  assert.equal(state.training_day_runs[0].bonus_applied, false);
});

test("#4846 (flag on): støj-seedet følger løbsdagen, ikke datoen (A3)", async () => {
  const dayA = seedState();
  seedRaceDayTick(dayA, { gameDay: 12 });
  const dayB = seedState();
  seedRaceDayTick(dayB, { gameDay: 13 });

  const a = await runDay(dayA, { gameDay: 12 });
  const b = await runDay(dayB, { gameDay: 13 });

  // #4851: rapportens `score` er afrundet til 2 decimaler og er derfor en for
  // grov proxy for seedet — to forskellige støj-udfald kan lande på samme
  // afrundede tal. Vi sammenligner i stedet den PERSISTEREDE fremdrift, som er
  // rå floats, og kræver at MINDST én evne adskiller sig.
  const progressA = a.report.riders[0];
  const progressB = b.report.riders[0];
  assert.ok(
    progressA.score !== progressB.score
      || JSON.stringify(progressA.gains) !== JSON.stringify(progressB.gains)
      || dayA.rider_derived_abilities.some((row, i) => JSON.stringify(row.ability_progress)
        !== JSON.stringify(dayB.rider_derived_abilities[i]?.ability_progress)),
    "to løbsdage samme kalenderdato må ikke give identisk udfald (seed = sæson + løbsdag)",
  );
  assert.ok(a.report.riders[0].score >= 0 && b.report.riders[0].score >= 0);
  assert.equal(raceDaySeedKey({ seasonId: SEASON_ID, gameDay: 12 }), `${SEASON_ID}#gd12`);
});

test("#4846 (flag on): +1-loftet pr. evne gælder pr. løbsdag (#4801)", async () => {
  // ability_progress > 1 er kunstigt hoejt, men det er praecis den bar-loop
  // hardDailyCap findes for at klippe: uden loft giver den 2 point paa én dag.
  const fatProgress = Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 1.9]));

  const offState = seedState({ abilities: [makeAbilityRow("r1", { ability_progress: fatProgress })] });
  const off = await runDay(offState);

  const onState = seedState({ abilities: [makeAbilityRow("r1", { ability_progress: fatProgress })] });
  seedRaceDayTick(onState, { gameDay: 12 });
  const on = await runDay(onState);

  const maxGain = (r) => Math.max(0, ...Object.values(r.report.riders[0].gains));
  // #6210-flaget slukket (default): kalenderdags-stien er uaendret (bit-identisk med foer #7075).
  assert.ok(maxGain(off) >= 2, `uden loft skal mindst én evne stige 2+ (var ${maxGain(off)})`);
  assert.equal(maxGain(on), 1, "med løbsdags-ticket er loftet +1 pr. evne pr. løbsdag");

  // #6210-flaget taendt: kalenderdags-stien faar ogsaa dato-loftet, og det klippede point baeres videre.
  const capState = seedState({ abilities: [makeAbilityRow("r1", { ability_progress: fatProgress })] });
  capState.app_config = [...(capState.app_config ?? []), { key: "ability_cap_per_date_enabled", value: "on" }];
  const capped = await runDay(capState);
  assert.equal(maxGain(capped), 1, "kalenderdags-stien er klippet til +1 pr. evne pr. dato (#6210, flag on)");
  assert.ok(Object.values(capped.report.riders[0].gains_deferred_by_date_cap ?? {}).some((n) => n > 0), "det klippede point baeres videre, ikke tabt");
});

test("#4846 (flag on): historik-snapshot skrives pr. løbsdag uden tavs kassering", async () => {
  // Historik skrives kun de ticks hvor rytteren FAKTISK faar en hel evne-gevinst,
  // saa progress saettes taet paa 1 foer hver af de to loebsdage.
  // #6210: maks +1 pr. evne pr. DATO, saa de to loebsdage samme dato poppe i hver
  // sin halvdel af evnerne (ellers klipper dato-loftet loebsdag 13's point).
  const half = Math.ceil(VISIBLE_ABILITIES.length / 2);
  const nearlyThere = (keys) => Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, keys.includes(k) ? 0.9999 : 0]));
  const state = seedState({ abilities: [makeAbilityRow("r1", { ability_progress: nearlyThere(VISIBLE_ABILITIES.slice(0, half)) })] });
  seedRaceDayTick(state, { gameDay: 12 });

  await runDay(state, { gameDay: 12 });
  state.rider_derived_abilities[0].ability_progress = nearlyThere(VISIBLE_ABILITIES.slice(half));
  await runDay(state, { gameDay: 13 });

  const rows = state.rider_ability_race_day_history ?? [];
  assert.equal(rows.length, 2, "ét snapshot pr. løbsdag — ikke ét pr. kalenderdato");
  assert.deepEqual(rows.map((r) => r.game_day).sort((a, b) => a - b), [12, 13]);
  assert.ok(rows.every((r) => r.season_id === SEASON_ID && r.source === "daily_training"));
  // Den gamle kalenderdags-tabel er UÆNDRET: ét punkt pr. dato (ignoreDuplicates),
  // fordi hele værditrend-/rating-læsesiden hænger på den nøgle. Løbsdag 13's
  // snapshot ville dér blive TAVST kasseret — præcis den fejlklasse spec §3.2
  // beskriver, og grunden til at søsterbordet findes.
  assert.equal((state.rider_derived_ability_history ?? []).length, 1);
});

test("#4846 (flag on): G7 — managerens program muteres aldrig", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  const snapshot = JSON.parse(JSON.stringify(state.training_plans));

  await runDay(state);

  assert.deepEqual(state.training_plans, snapshot, "training_plans urørt på løbsdags-ticket");
});

test("#4846 (flag on) fail-safe: hold uden division falder tilbage til kalenderdags-nøglen", async () => {
  const state = seedState();
  seedRaceDayTick(state, { gameDay: 12, divisionId: null });

  const result = await runDay(state);

  assert.equal(result.alreadyRan, false);
  assert.equal(result.gameDay, null, "ingen løbsdags-akse → ingen løbsdags-nøgle");
  const row = state.training_day_runs[0];
  assert.equal(row.game_day, undefined, "game_day skrives IKKE — rækken hører under den gamle nøgle");
  assert.equal(row.tick_date, "2026-06-12");
  assert.ok(result.report.riders[0].score > 0, "holdet udvikler sig stadig — ingen stille stopper");
});

test("#4846 (flag off, default): hverken season_id eller game_day skrives — bit-identisk", async () => {
  const state = seedState();
  // Kalender-state findes, men flaget er slukket.
  seedRaceDayTick(state, { gameDay: 12, value: "off" });

  const result = await runDay(state);

  assert.equal(result.gameDay, null);
  assert.equal(result.report.game_day, null);
  const row = state.training_day_runs[0];
  assert.equal(row.game_day, undefined);
  assert.equal(row.season_id, undefined);
  assert.equal((state.rider_ability_race_day_history ?? []).length, 0, "løbsdags-historikken røres ikke når flaget er off");
});


// ── #4847: ejerens realisme-regler 2 + 3 (18/9) ──────────────────────────────
//
// Ejeren gennemgik 18/9 denne PR mod sin egen laaste regel (#5267-kommentaren
// samme aften) og fandt to brud. Testene herunder er de to fund, hver for sig.
//
//   Regel 2 — "Paa en loebsdag koerer rytteren ét loeb ELLER traener. Aldrig
//              begge." Detektionen hang paa `race_day_development_enabled`, som
//              er dormant. Med kun `training_tick_per_race_day` taendt var
//              racedRiderIds derfor ALTID tom, og en rytter der koerte loeb fik
//              en traeningsdag ovenpaa.
//   Regel 3 — "Et etapeloeb binder rytteren fra foerste til sidste etape."
//              Detektionen laeste dagens etaperesultater, ikke rytterens
//              binding, saa en GT-hviledag faldt igennem til en normal
//              traeningsdag.
//
// Kilden er nu `race_entry_days`, som siden #4217 baerer HELE spaendet
// min(game_day)..max(game_day) pr. udtagelse — GT-hviledagene inklusive.

/** Bind `riderId` paa `gameDay` — praecis den raekke race_entry_days_rebuild skriver. */
function seedBinding(state, { riderId = "r1", gameDay = 12, raceId = "race-1" } = {}) {
  state.race_entry_days = [
    ...(state.race_entry_days ?? []),
    { race_id: raceId, rider_id: riderId, season_id: SEASON_ID, game_day: gameDay, team_id: TEAM_ID },
  ];
}

test("#9204 rollback-stien (dato-bogen slukket): et bundet felt uden resultat er hvile, som foer", async () => {
  // Uden dato-bogen ved motoren kun "koerte" fra race_results. En rytter der udgaar uden
  // skade har ingen resultatraekke, saa bindingen er stadig hvile her (Opus-dommer 5/12).
  // Prod-stien (dato-bogen taendt) traener efter planen: se seedThreeSquadsDate9204-testene.
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 40, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedFlagOn(state, "on");           // udviklingen ER taendt — det er ikke dét der redder os
  seedRaceDayTick(state, { gameDay: 12 });
  seedBinding(state, { gameDay: 12 });
  // Ingen state.race_results: han kaempede ikke i dag, han hvilede.

  const result = await runDay(state, { gameDay: 12 });

  const rr = result.report.riders[0];
  assert.equal(rr.bound_race_day, true, "rytteren ER bundet paa loebsdag 12");
  assert.equal(rr.race_day, false, "han koerte ingen etape — det er ikke en udviklings-loebsdag");
  assert.equal(rr.intensity, "rest", "rollback-stien: bindingen uden resultat er hvile");
  assert.equal((state.rider_training_scores ?? []).length, 0, "hvile giver ingen score-raekke");
});

test("#4847 regel 2: en rytter der KOERTE loeb faar INGEN traening — ogsaa naar udviklings-flaget er slukket", async () => {
  // Dette er praecis ejerens andet fund: med kun training_tick_per_race_day
  // taendt var racedRiderIds tom, og rytteren fik loeb OG traening samme loebsdag.
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlags(state, { engine: "on", development: "off" }); // udviklingen DORMANT
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedBinding(state, { gameDay: 12 });
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];

  const result = await runDay(state, { gameDay: 12 });

  const rr = result.report.riders[0];
  assert.equal(rr.bound_race_day, true);
  assert.equal(rr.race_day, false, "udviklingen er slukket — han faar ingen race-udviklings-dag");
  assert.deepEqual(rr.gains, {}, "og han faar HELLER INGEN traening: loeb ELLER traening, aldrig begge");
  // ... men fladen skal stadig kunne vise "loeb" paa den dag. Uden raekken blev
  // der et hul praecis paa de dage hvor der skete mest (spec par. 4.4).
  const scores = state.rider_training_scores ?? [];
  assert.equal(scores.length, 1);
  assert.equal(scores[0].was_race_day, true);
  assert.equal(scores[0].score, null, "et loeb har ingen traeningsscore");
  assert.equal(scores[0].game_day, 12);
});

// ── #5267 A (ejer-valg 28/9): frie loebsdage paa en etape-dato er traening ─────
// Et etapeloeb binder stadig fra foerste til sidste etape. Men paa en DATO hvor
// rytteren koerer en etape, er datoens andre loebsdage traening. Kun hele datoer
// uden etape inde i spaendet er hvile.
function seedStageRaceDate() {
  const s = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedFlagOn(s, "on");
  seedRaceDayTick(s, { gameDay: 12 }); // race-1: etape 1 paa loebsdag 12, etape 2 paa 17
  for (const gd of [12, 13, 14, 15, 16, 17]) seedBinding(s, { gameDay: gd });
  s.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  return s;
}

test("#9204 rollback-stien: en fri loebsdag paa en etape-dato er hvile (bindingen, uden dato-bogen)", async () => {
  const state = seedStageRaceDate();
  const result = await runDay(state, { gameDay: 13, dateGameDays: [10, 11, 12, 13, 14] });
  const rr = result.report.riders[0];
  assert.equal(rr.bound_race_day, true, "han er stadig bundet til loebet");
  assert.equal(rr.race_day, false, "han koerte ikke paa loebsdag 13");
  assert.equal(rr.intensity, "rest", "rollback-stien: bindingen er hvile");
});

// #9204 (ejer 5/12): en hel dato uden etape inde i etapeloebet er en almindelig
// traeningsdag efter planen. Erstatter #5267 A's "kun hele datoer uden etape er hvile".
test("#9204 rollback-stien: hel dato uden etape inde i etapeloebet er hvile", async () => {
  const state = seedStageRaceDate();
  const result = await runDay(state, { gameDay: 15, dateGameDays: [15, 16] });
  const rr = result.report.riders[0];
  assert.equal(rr.bound_race_day, true, "han er stadig bundet til loebet");
  assert.equal(rr.race_day, false);
  assert.equal(rr.intensity, "rest", "rollback-stien: bindingen er hvile");
});

test("#9204 rollback-stien: uden datoens loebsdage (dateGameDays null) er en bundet rytter uden etape hvile", async () => {
  const state = seedStageRaceDate();
  const result = await runDay(state, { gameDay: 13 });
  assert.equal(result.report.riders[0].intensity, "rest");
});

// ── #9204: én regel for senior, U23 og junior paa dato-stien (sweepens live-sti) ──
// Spillerrapport 5/12: juniorernes etapeloeb (4 etaper over 6 datoer) gav tvungen
// hvile paa datoerne uden etape, mens senior og U23 (en etape hver dato) traenede
// paa deres frie felter. Reglen er nu ens: kun et felt, hvor rytteren faktisk koerer
// (etaperesultat eller loebsbelastning i bogen), er loeb. Alle andre felter, ogsaa
// GT-hviledagens felt og en hel dato uden etape, er traening efter planen.
const DAYS_9204 = [20, 21, 22, 23, 24];
function seedThreeSquadsDate9204({ development = "on" } = {}) {
  const ids = ["r-sen", "r-u23", "r-jun"];
  const state = seedState({
    riders: [
      makeRider({ id: "r-sen", birthdate: "2000-01-01" }),
      makeRider({ id: "r-u23", birthdate: "2005-01-01" }),
      makeRider({ id: "r-jun", birthdate: "2008-01-01" }),
    ],
    abilities: ids.map((id) => makeAbilityRow(id)),
    conditions: ids.map((id) => makeCondition(id, { fatigue: 30, form: 50 })),
    plans: ids.map((id) => ({ rider_id: id, team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" })),
  });
  seedRaceDayTick(state, { gameDay: 20 });
  state.app_config = state.app_config.filter((row) => row.key !== RACE_DAY_DEVELOPMENT_FLAG_KEY);
  state.app_config.push(
    { key: RACE_DAY_ENGINE_FLAG_KEY, value: "on" },
    { key: RACE_DAY_DEVELOPMENT_FLAG_KEY, value: development },
    { key: "training_condition_per_date", value: "on" },
  );
  state.teams = [{ id: TEAM_ID, league_division_id: "div-sen", u23_league_division_id: "div-u23", junior_league_division_id: "div-jun" }];
  state.races = [
    { id: "race-sen", season_id: SEASON_ID, league_division_id: "div-sen", race_type: "stage_race" },
    { id: "race-u23", season_id: SEASON_ID, league_division_id: "div-u23", race_type: "stage_race" },
    { id: "race-jun", season_id: SEASON_ID, league_division_id: "div-jun", race_type: "stage_race" },
  ];
  // Senior: GT-etape paa felt 22 (datoens andre felter er GT-hviledagens felter).
  // U23: etape paa felt 21. Junior: etaper paa 18 og 27, ingen paa denne dato.
  state.race_stage_schedule = [
    { race_id: "race-sen", stage_number: 5, game_day: 22, scheduled_at: "2026-06-12T08:00:00Z" },
    { race_id: "race-u23", stage_number: 3, game_day: 21, scheduled_at: "2026-06-12T07:00:00Z" },
    { race_id: "race-jun", stage_number: 1, game_day: 18, scheduled_at: "2026-06-11T07:00:00Z" },
    { race_id: "race-jun", stage_number: 2, game_day: 27, scheduled_at: "2026-06-13T07:00:00Z" },
  ];
  for (const gd of [15, 16, 17, 18, 19, ...DAYS_9204, 25, 26, 27, 28, 29, 30]) {
    seedBinding(state, { riderId: "r-sen", gameDay: gd, raceId: "race-sen" });
    seedBinding(state, { riderId: "r-u23", gameDay: gd, raceId: "race-u23" });
    if (gd >= 18 && gd <= 27) seedBinding(state, { riderId: "r-jun", gameDay: gd, raceId: "race-jun" });
  }
  state.race_results = [
    { rider_id: "r-sen", race_id: "race-sen", stage_number: 5, result_type: "stage", imported_at: IMPORTED_AT_TODAY },
    { rider_id: "r-u23", race_id: "race-u23", stage_number: 3, result_type: "stage", imported_at: IMPORTED_AT_TODAY },
  ];
  state.race_stage_profiles = [
    { race_id: "race-sen", stage_number: 5, profile_type: "mountain" },
    { race_id: "race-u23", stage_number: 3, profile_type: "rolling" },
  ];
  state.training_race_loads = [
    { rider_id: "r-sen", race_id: "race-sen", stage_number: 5, game_day: 22, season_id: SEASON_ID, tick_date: "2026-06-12", load: 14, consumed_at: null },
    { rider_id: "r-u23", race_id: "race-u23", stage_number: 3, game_day: 21, season_id: SEASON_ID, tick_date: "2026-06-12", load: 11, consumed_at: null },
  ];
  return state;
}
async function runDate9204(state) {
  const byDay = new Map();
  for (const gameDay of DAYS_9204) {
    const result = await runDay(state, { gameDay, dateGameDays: DAYS_9204, executedBy: "assistant" });
    byDay.set(gameDay, Object.fromEntries(result.report.riders.map((rr) => [rr.rider_id, rr])));
  }
  return byDay;
}
const intensities9204 = (byDay, riderId) => DAYS_9204.map((day) => byDay.get(day)[riderId].intensity);

test("P6: junior bundet til et etapeloeb uden etape paa datoen traener alle fem felter", async () => {
  const windowByRace = new Map([
    ["junior-tour", raceBindingWindow([
      { game_day: 27, scheduled_at: "2026-12-04T14:20:00Z" },
      { game_day: 37, scheduled_at: "2026-12-06T14:20:00Z" },
    ])],
    ["other-race", raceBindingWindow([{ game_day: 31, scheduled_at: "2026-12-05T14:20:00Z" }])],
  ]);
  assert.deepEqual(findManualOverlapConflicts({
    windowByRace,
    entries: ["junior-tour", "other-race"].map(race_id => ({ race_id, rider_id: "r-jun" })),
  }), [{ rider_id: "r-jun", keepRaceId: "junior-tour", dropRaceId: "other-race" }]);
  const state = seedThreeSquadsDate9204();
  const byDay = await runDate9204(state);
  assert.deepEqual(intensities9204(byDay, "r-jun"), ["hard", "hard", "hard", "hard", "hard"], "ingen tvungen hvile");
  assert.ok(DAYS_9204.every((day) => byDay.get(day)["r-jun"].bound_race_day === true), "bindingen til loebet er uaendret");
  assert.ok(DAYS_9204.every((day) => Object.keys(byDay.get(day)["r-jun"].gains ?? {}).length > 0 || byDay.get(day)["r-jun"].intensity === "hard"));
  const scores = (state.rider_training_scores ?? []).filter((row) => row.rider_id === "r-jun");
  assert.equal(scores.length, 5, "fem rigtige traeningsfelter giver fem score-raekker");
  assert.ok(scores.every((row) => row.was_race_day === false));
});

test("P5: senior paa en GT-dato koerer sit felt og traener GT-hviledagens fire felter", async () => {
  const state = seedThreeSquadsDate9204();
  const byDay = await runDate9204(state);
  assert.deepEqual(intensities9204(byDay, "r-sen"), ["hard", "hard", "race", "hard", "hard"]);
  assert.equal(byDay.get(22)["r-sen"].race_day, true);
  const trainingDays = (state.rider_training_scores ?? []).filter((row) => row.rider_id === "r-sen" && !row.was_race_day);
  assert.deepEqual(trainingDays.map((row) => row.game_day), DAYS_9204.filter((day) => day !== 22));
});

test("#9204: U23 koerer sit felt og traener resten, samme regel som senior og junior", async () => {
  const state = seedThreeSquadsDate9204();
  const byDay = await runDate9204(state);
  assert.deepEqual(intensities9204(byDay, "r-u23"), ["hard", "race", "hard", "hard", "hard"]);
});

test("#9204: loeb ELLER traening bevares, ogsaa med loebsudviklingen slukket", async () => {
  const state = seedThreeSquadsDate9204({ development: "off" });
  const byDay = await runDate9204(state);
  // Med udviklingen slukket er loebsfeltet stadig loeb (belastningen fra bogen), aldrig traening.
  assert.deepEqual(intensities9204(byDay, "r-sen"), ["hard", "hard", "race", "hard", "hard"]);
  assert.deepEqual(byDay.get(22)["r-sen"].gains ?? {}, {}, "ingen traeningsgevinst paa loebsfeltet");
  assert.deepEqual(intensities9204(byDay, "r-jun"), ["hard", "hard", "hard", "hard", "hard"]);
});

test("#4847 regel 2: en FRI rytter paa samme loebsdag traener helt normalt", async () => {
  // Negativ-kontrol: rettelsen maa ikke slukke for traeningen bredt. Samme
  // opsaetning som ovenfor, men uden en race_entry_days-raekke.
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlags(state, { engine: "on", development: "off" });
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  // Ingen binding: han er ikke udtaget til noget paa loebsdag 12.

  const result = await runDay(state, { gameDay: 12 });

  const rr = result.report.riders[0];
  assert.equal(rr.bound_race_day, false);
  assert.equal(rr.intensity, "hard", "programmets intensitet staar uroert");
  assert.equal((state.rider_training_scores ?? []).length, 1, "en rigtig traeningsdag giver en score-raekke");
});

test("#4847 regel 2: bindingen er noeglet paa LOEBSDAGEN, ikke paa kalenderdatoen", async () => {
  // To loebsdage deler samme danske kalenderdato. Rytteren koerte paa loebsdag 12.
  // race_results (kalenderdags-noeglet) ville sige "racede i dag" paa BEGGE ticks;
  // bindingen siger korrekt kun loebsdag 12. Uden skaeringen fik han en
  // udviklings-dag paa loebsdag 13 han aldrig koerte for.
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedBinding(state, { gameDay: 12 });
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];

  const onRaceDay = await runDay(state, { gameDay: 12 });
  const onTrainingDay = await runDay(state, { gameDay: 13 });

  assert.equal(onRaceDay.report.riders[0].race_day, true, "loebsdag 12: han koerte");
  assert.equal(onTrainingDay.report.riders[0].race_day, false,
    "loebsdag 13 er en anden loebsdag — samme dato, men han koerte ikke DEN dag");
  assert.equal(onTrainingDay.report.riders[0].bound_race_day, false);
  assert.equal(onTrainingDay.report.riders[0].intensity, "hard", "loebsdag 13 er en almindelig traeningsdag for ham");
});

test("#4847: en FEJLET bindings-opslag KASTER — vi gaetter aldrig paa 'loeb ELLER traening'", async () => {
  // Modsat loebsdags-BERIGELSEN (race_results), som er best-effort. Her ville et
  // gaet enten give traening oven i et loeb eller tage dagen fra hele truppen.
  // Tick'et er idempotent og sweepens dags-claim saettes kun ved failed === 0,
  // saa den rigtige adfaerd er at fejle holdet og lade naeste tick proeve igen.
  const state = seedState();
  seedFlagOn(state, "on");
  seedRaceDayTick(state, { gameDay: 12 });

  await assert.rejects(
    () => runTeamTrainingDay({
      supabase: createMockSupabase(state, { injectRaceEntryDaysError: "entry days boom" }),
      teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
      executedBy: "assistant", now: NOW, gameDay: 12,
    }),
    /race-day binding load/,
  );
  assert.equal(
    (state.training_day_runs ?? []).length, 0,
    "Phase 1-fejlen sletter reservationen, saa naeste tick kan proeve samme loebsdag igen",
  );
});

test("#4847 (flag off): bindingen slaas ALDRIG op — den gamle sti er bit-identisk", async () => {
  // Flag off maa ikke koste et eneste ekstra DB-kald, og en race_entry_days-raekke
  // maa ikke kunne paavirke kalenderdags-stien.
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  seedRaceDayTick(state, { gameDay: 12, value: "off" });
  seedBinding(state, { gameDay: 12 });

  const result = await runDay(state);

  const rr = result.report.riders[0];
  assert.equal(result.gameDay, null, "den gamle kalenderdags-sti");
  assert.equal(rr.bound_race_day, false, "ingen binding uden en loebsdag at binde paa");
  assert.equal(rr.intensity, "hard", "rytteren traener praecis som i dag");
  assert.equal((state.rider_training_scores ?? []).length, 1);
});

// ── #5462: skadesvarighed i LOEBSDAGE (ejer-laast 15/9, §13.3 pkt. 7) ────────
//
// Skriver 1 af 2 (traeningsskaden). Skriver 2 (styrt i loeb) og udtagelses-gaten
// maales i injuryRaceDaysWriters.test.js; den rene akse-matematik i
// injuryRaceDays.test.js.

// S4-formen: flere loebsdage pr. KALENDERDATO (CALENDAR_RULES §1e-b). Det er
// praecis dét der goer forskellen paa de to akser maalbar — loebsdag 13 og 14
// ligger paa SAMME dato som loebsdag 12.
const INJURY_DATE_BY_GAME_DAY = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [
  12 + i, new Date(Date.UTC(2026, 5, 12 + Math.floor(i / 5))).toISOString().slice(0, 10),
]));

function seedInjuryCalendar(state) {
  state.race_stage_schedule = Object.entries(INJURY_DATE_BY_GAME_DAY).map(([gd, date]) => ({
    race_id: "race-1", stage_number: Number(gd) - 11, game_day: Number(gd),
    scheduled_at: `${date}T${Number(gd) === 12 ? '06' : '09'}:00:00Z`,
  }));
}

// Find et rytter-id der FAKTISK ruller en skade paa det givne seed-scope.
// Bevidst SOEGT frem for hardkodet: skade-rullet er en hash af (rytter, scope),
// og et hardkodet id ville vaere en tavs no-op-test den dag scopet aendres.
function findInjuringRider(seedScope, fatigue = 95) {
  const risk = injuryRisk({ intensity: "hard", fatigue });
  assert.ok(risk > 0, "testen forudsaetter en reel skaderisiko ved hard + hoej traethed");
  for (let i = 1; i <= 500; i++) {
    const id = `inj-${i}`;
    const roll = rollInjury({ riderId: id, dateStr: seedScope, risk });
    if (roll.injured) return { id, days: roll.days };
  }
  throw new Error("fandt intet rytter-id der ruller en skade — juster soegningen");
}

function seedInjuryRider(id, extraCondition = {}) {
  return seedState({
    riders: [makeRider({ id })],
    abilities: [makeAbilityRow(id)],
    conditions: [makeCondition(id, { fatigue: 95, form: 50, ...extraCondition })],
    plans: [{ rider_id: id, team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
}

test("#5462 (flag on): en ny traeningsskade varer akse-skalerede LOEBSDAGE, og injured_until er slut-loebsdagens dato", async () => {
  const { id, days } = findInjuringRider(raceDaySeedKey({ seasonId: SEASON_ID, gameDay: 12 }));
  const state = seedInjuryRider(id);
  seedRaceDayTick(state, { gameDay: 12 });
  seedInjuryCalendar(state);

  const result = await runDay(state, { seasonNumber: 4 });

  assert.equal(result.report.riders[0].injury_days, days, "rapporten baerer stadig varigheden");
  const cond = state.rider_condition.find((c) => c.rider_id === id);
  assert.equal(cond.injury_end_game_day, 12 + days * 5, "slut-loebsdag = start + skaleret varighed");
  assert.equal(cond.injury_season_id, SEASON_ID, "aksen er saeson-relativ og kan ikke baere betydningen alene");
  assert.equal(cond.injury_race_days_left, days * 5, "#9339: resten taeller de kommende loebsdage, ikke den koerte (A2)");
  assert.equal(cond.injury_cause, "training_overload");
  assert.equal(
    cond.injured_until, INJURY_DATE_BY_GAME_DAY[12 + days * 5],
    "injured_until er UDLEDT af slut-loebsdagen — gaten og alle flader laeser derfor det samme felt",
  );
});

test("#5462 (flag off): BIT-IDENTISK — kalenderdato, og ingen af de tre loebsdags-kolonner skrives", async () => {
  // Kalenderstiens seed er tick-DATOEN, ikke loebsdagen.
  const { id, days } = findInjuringRider("2026-06-12");
  const state = seedInjuryRider(id);
  seedRaceDayTick(state, { gameDay: 12, value: "off" });
  seedInjuryCalendar(state);

  await runDay(state);

  const cond = state.rider_condition.find((c) => c.rider_id === id);
  const forventet = new Date(Date.UTC(2026, 5, 12 + days)).toISOString().slice(0, 10);
  assert.equal(cond.injured_until, forventet, "tickDate + N KALENDERDAGE, praecis som foer #5462");
  for (const kolonne of ["injury_end_game_day", "injury_season_id", "injury_race_days_left"]) {
    assert.ok(!(kolonne in cond), `${kolonne} maa ikke findes i payloaden naar flaget er off`);
  }
});

test("#7086: en ny traeningsskade giver ÉN indbakkebesked til ejeren, aldrig igen ved genkoersel", async () => {
  const { id, days } = findInjuringRider("2026-06-12");
  const state = seedInjuryRider(id);
  seedRaceDayTick(state, { gameDay: 12, value: "off" });
  seedInjuryCalendar(state);
  state.teams = [{ id: TEAM_ID, user_id: "user-owner" }];

  const first = await runDay(state);
  const again = await runDay(state);

  assert.equal(first.alreadyRan, false);
  assert.equal(again.alreadyRan, true, "reservationen stopper genkoerslen");
  assert.equal(state.notifications.length, 1, "én besked, ingen ved genkoersel");
  const n = state.notifications[0];
  // #7412: foerste raske dag = dagen efter sidste skadedag.
  const fitAgain = new Date(Date.UTC(2026, 5, 12 + days + 1)).toISOString().slice(0, 10);
  assert.equal(n.user_id, "user-owner");
  assert.equal(n.type, "selection_warning");
  assert.equal(n.related_id, id);
  assert.equal(n.metadata.messageCode, "notif.riderInjured.training");
  assert.equal(n.metadata.riderId, id);
  assert.equal(n.message, `Test Rytter was injured in training and is fit again on ${Number(fitAgain.slice(8))}/${Number(fitAgain.slice(5, 7))}.`);
});

test("#7086 (dato-modellen): skaden afregnes paa datoens sidste loebsdag og giver ÉN besked, ogsaa ved genkoersel", async () => {
  const risk = injuryRisk({ intensity: 'hard', fatigue: 99 });
  const riderId = Array.from({ length: 1000 }, (_, i) => `injury-date-${i}`).find((rid) => rollInjury({ riderId: rid, dateStr: '2026-06-12', risk }).injured);
  const state = seedState({ riders: [makeRider({ id: riderId })], abilities: [makeAbilityRow(riderId)], conditions: [makeCondition(riderId, { fatigue: 99 })], plans: [{ rider_id: riderId, team_id: TEAM_ID, season_id: SEASON_ID, focus: 'climbing', intensity: 'hard' }] });
  seedRaceDayTick(state, { gameDay: 1 });
  state.app_config.push({ key: 'training_condition_per_date', value: 'on' });
  state.teams = [{ id: TEAM_ID, user_id: "user-owner" }];
  let notificationInserts = 0;
  const base = createMockSupabase(state);
  const supabase = { ...base, from(table) { const b = base.from(table); if (table !== "notifications") return b; return { ...b, select: b.select, insert: (row) => { notificationInserts += 1; return b.insert(row); } }; } };
  for (const gameDay of [1, 2, 3, 4]) await runDay(state, { gameDay, dateGameDays: [1, 2, 3, 4, 5], seasonNumber: 4, supabase });
  assert.equal(notificationInserts, 0, "ingen besked foer datoen er afregnet");
  await runDay(state, { gameDay: 5, dateGameDays: [1, 2, 3, 4, 5], seasonNumber: 4, supabase });
  assert.equal(notificationInserts, 1);
  assert.equal(state.notifications[0].related_id, riderId);
  const again = await runDay(state, { gameDay: 5, dateGameDays: [1, 2, 3, 4, 5], seasonNumber: 4, supabase });
  assert.equal(again.alreadyRan, true);
  assert.equal(notificationInserts, 1, "genkoerslen proever ikke engang at sende igen");
});

test("#7086: en igangvaerende skade giver ingen besked", async () => {
  const state = seedState({ conditions: [makeCondition("r1", { fatigue: 30, injured_until: "2026-06-15" })] });
  state.teams = [{ id: TEAM_ID, user_id: "user-owner" }];
  await runDay(state);
  assert.equal((state.notifications ?? []).length, 0);
});

test("#5462 (flag on): raskmeldingen foelger LOEBSDAGEN, ikke datoen", async () => {
  // Slut-loebsdagen er passeret (11 < 12), men datoen ligger langt ude i fremtiden.
  // Paa dato-aksen ville rytteren stadig vaere skadet; paa loebsdags-aksen er han rask.
  const state = seedInjuryRider("r-healed", {
    fatigue: 20,
    injured_until: "2026-06-30",
    injury_end_game_day: 11,
    injury_season_id: SEASON_ID,
    injury_race_days_left: 1,
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedInjuryCalendar(state);

  const result = await runDay(state);

  assert.equal(result.report.riders[0].injured, false, "\"tilbage om N loebsdage\" betyder praecis dét");
  const cond = state.rider_condition.find((c) => c.rider_id === "r-healed");
  assert.equal(cond.injured_until, null);
  assert.equal(cond.injury_end_game_day, null);
  assert.equal(cond.injury_season_id, null);
  assert.equal(cond.injury_race_days_left, null);
});

test('#5462 delayed crash date survives the next training tick beyond the old axis endpoint', async () => {
  const [crash] = incidentInjuryUpsertRows({ incidents: [{ rider_id: 'fixture-delayed', kind: 'crash',
    outcome: 'abandon', injury_days: 1, stage_number: 1 }], todayStr: '2026-06-12',
    gameDayByStage: new Map([[1, 0]]), seasonId: SEASON_ID, seasonNumber: 4, raceDayInjuries: true });
  const protectedCondition = resolveIncidentInjuryEndDate(crash, '2026-06-10');
  const state = seedInjuryRider('fixture-delayed', { fatigue: 20, ...protectedCondition });
  seedRaceDayTick(state, { gameDay: 12 });
  seedInjuryCalendar(state);
  const result = await runDay(state, { seasonNumber: 4, gameDay: 12 });
  const condition = state.rider_condition.find(c => c.rider_id === 'fixture-delayed');
  assert.equal(result.report.riders[0].injured, true);
  assert.equal(condition.injured_until, '2026-06-13');
  assert.equal(condition.injury_end_game_day, null);
  assert.equal(condition.injury_race_days_left, null);
});

test('#5462 rollover keeps the date fallback and clears the previous season axis', async () => {
  const state = seedInjuryRider('fixture-rollover', { fatigue: 20, injured_until: '2026-06-15',
    injury_end_game_day: 145, injury_season_id: 'previous-season', injury_race_days_left: 20 });
  seedRaceDayTick(state, { gameDay: 0 });
  state.race_stage_schedule.push({ race_id: 'race-1', stage_number: 2, game_day: 145, scheduled_at: '2026-07-10T09:00:00Z' });
  const result = await runDay(state, { seasonNumber: 5, gameDay: 0 });
  assert.equal(result.report.riders[0].injured, true);
  const condition = state.rider_condition.find(c => c.rider_id === 'fixture-rollover');
  assert.equal(condition.injured_until, '2026-06-15');
  assert.equal(condition.injury_end_game_day, null);
  assert.equal(condition.injury_season_id, null);
  assert.equal(condition.injury_race_days_left, null);
});

test("#5462 overgangen: en skade fra FOER flippet loeber faerdig paa KALENDERDAGE", async () => {
  // Ingen af de tre loebsdags-kolonner er sat (migrationen skriver dem ikke).
  // Skaden maa ikke skifte betydning tavst, saa datoen bliver ved med at gaelde.
  const state = seedInjuryRider("r-legacy", { fatigue: 20, injured_until: "2026-06-15" });
  seedRaceDayTick(state, { gameDay: 12 });
  seedInjuryCalendar(state);

  const result = await runDay(state);

  assert.equal(result.report.riders[0].injured, true, "stadig skadet — datoen ligger i fremtiden");
  const cond = state.rider_condition.find((c) => c.rider_id === "r-legacy");
  assert.equal(cond.injured_until, "2026-06-15", "datoen roeres ikke af flippet");
  assert.equal(cond.injury_end_game_day, null, "en gammel skade faar ikke en opfundet loebsdag");
});

// ── #4850 spor C2: loebsdags-udbytte variant A + praecist etape-opslag ────────
//
// Ejer 24/9: "etapens profil [...] i et fast tempo svarende til et 'mellem'-
// traeningspas, under reglen maks +1 pr. evne pr. dag. Planen er IKKE input."
// Kilden til "koerte han i dag" er nu race_results ⋈ race_stage_schedule paa
// loebsdagen (raceDayStageLookup.js), ikke bindingen — se risiko 1 nedenfor.

import { RACE_DAY_FOCUS } from "./raceDayYield.js";

/** Rytteren koerte `stageNumber` i `raceId`; etapen ligger paa `gameDay` med `profile`. */
function seedRodeStage(state, { riderId = "r1", raceId = "race-1", stageNumber = 1, gameDay = 12, profile = "mountain" } = {}) {
  state.race_stage_schedule = [
    ...(state.race_stage_schedule ?? []).filter((s) => !(s.race_id === raceId && s.stage_number === stageNumber)),
    { race_id: raceId, stage_number: stageNumber, game_day: gameDay, scheduled_at: "2026-06-12T06:00:00Z" },
  ];
  if (!(state.races ?? []).some((r) => r.id === raceId)) {
    state.races = [...(state.races ?? []), { id: raceId, season_id: SEASON_ID, league_division_id: DIVISION_ID }];
  }
  state.race_results = [
    ...(state.race_results ?? []),
    { rider_id: riderId, result_type: "stage", race_id: raceId, stage_number: stageNumber, imported_at: IMPORTED_AT_TODAY },
  ];
  state.race_stage_profiles = [
    ...(state.race_stage_profiles ?? []),
    { race_id: raceId, stage_number: stageNumber, profile_type: profile },
  ];
}

const REST_PLAN = { rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "sprint", intensity: "rest" };

test("#4850 C2 risiko 1: et AFSLUTTET loeb (bindingen slettet) giver ALDRIG almindelig traening oven i loebet", async () => {
  // race_entry_days_rebuild fjerner bindingen ved status `completed`, og sweepen
  // koerer efter dagens sidste finalisering. Foer C2 hang "koerte i dag" paa
  // bindingen: uden raekken var rytteren "fri" og fik sit haarde pas oven i loebet.
  for (const development of ["off", "on"]) {
    const state = seedState({
      conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
      plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
      abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999, sprint: 0.999 } })],
    });
    seedRaceDayTick(state, { gameDay: 12 });
    seedFlags(state, { engine: "on", development });
    state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
    seedRodeStage(state, { gameDay: 12, profile: "mountain" });
    assert.equal(state.race_entry_days, undefined, "ingen binding: loebet er afsluttet");

    const result = await runDay(state, { gameDay: 12 });
    const rr = result.report.riders[0];

    assert.equal(rr.bound_race_day, true, `[${development}] at koere loebet binder ham, ogsaa uden bindings-raekke`);
    assert.notEqual(rr.intensity, "hard", `[${development}] planens haarde pas koerer IKKE oven i loebet`);
    assert.equal(rr.gains.sprint, undefined, `[${development}] plan-fokus (sprint) faar ingen +1 fra et bjergloeb`);
    if (development === "off") {
      assert.equal(rr.race_day, false);
      assert.equal(rr.intensity, "rest", "udviklingen slukket: hvile, som i dag");
      assert.deepEqual(rr.gains, {}, "ingen gevinst overhovedet");
    } else {
      assert.equal(rr.race_day, true);
      assert.equal(rr.intensity, "race");
      assert.equal(rr.gains.climbing, 1, "bjergetapen giver klatring");
    }
  }
});

test("#4850 C2 (flag off): race_day_development_enabled off = INGEN aendring — hvile paa loebsdagen, score-raekke 'loeb'", async () => {
  const state = seedState({
    conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlags(state, { engine: "on", development: "off" });
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedBinding(state, { gameDay: 12 });
  seedRodeStage(state, { gameDay: 12, profile: "mountain" });
  const abilitiesBefore = JSON.parse(JSON.stringify(state.rider_derived_abilities));

  const result = await runDay(state, { gameDay: 12 });
  const rr = result.report.riders[0];

  assert.equal(rr.race_day, false);
  assert.equal(rr.intensity, "rest");
  assert.deepEqual(rr.gains, {});
  assert.deepEqual(
    state.rider_derived_abilities.map(({ ability_caps: _c, ...rest }) => rest),
    abilitiesBefore.map(({ ability_caps: _c, ...rest }) => rest),
    "evner og fremdrift er uroerte (kun caps genberegnes, som altid)",
  );
  const scores = state.rider_training_scores ?? [];
  assert.equal(scores.length, 1);
  assert.equal(scores[0].was_race_day, true);
  assert.equal(scores[0].score, null);
  assert.equal((state.rider_ability_race_day_history ?? []).length, 0, "ingen udviklings-snapshot uden udvikling");
});

test("#4850 C2: en racer med HVILE-plan udvikler sig alligevel (planen er ikke input)", async () => {
  const state = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedBinding(state, { gameDay: 12 });
  seedRodeStage(state, { gameDay: 12, profile: "mountain" });

  const result = await runDay(state, { gameDay: 12 });
  const rr = result.report.riders[0];

  assert.equal(rr.race_day, true);
  assert.equal(rr.gains.climbing, 1, "hvile-planen gav 0 foer (TRAINING_RULES §6.2); nu giver bjergetapen klatring");
  assert.ok(rr.score > 0, "loebsdagen har et udbytte");
  assert.equal(rr.focus_source, "plan", "rapportens plan-felter roeres ikke");
  const row = state.rider_derived_abilities[0];
  assert.equal(row.climbing, 51);
  assert.ok(row.ability_progress.endurance > 0, "de oevrige profil-evner faar fremdrift");
});

test("#4850 C2: bjergetape traener klatring, rullende etape traener tempo — og profilen foelger LOEBSDAGEN, ikke datoen", async () => {
  // To loebsdage samme kalenderdato: bjerg paa 12, rullende paa 13. Den gamle
  // kalenderdags-noegle lod "sidste raekke vinde" for begge ticks. (Rytteren er
  // klatrer: spurt-evnerne ligger paa deres loft og kan ikke bruges som maaler,
  // derfor tempo.)
  const state = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999, tempo: 0.5 } })],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedRodeStage(state, { raceId: "race-1", stageNumber: 1, gameDay: 12, profile: "mountain" });
  seedRodeStage(state, { raceId: "race-2", stageNumber: 1, gameDay: 13, profile: "rolling" });

  const mountainDay = await runDay(state, { gameDay: 12 });
  const m = mountainDay.report.riders[0];
  assert.equal(m.race_day, true);
  assert.equal(m.gains.climbing, 1, "loebsdag 12: klatring");
  assert.equal(m.gains.tempo, undefined, "loebsdag 12: tempo er off-fokus (0,35) og krydser ikke 1");
  const after12 = { ...state.rider_derived_abilities[0].ability_progress };
  assert.ok(after12.tempo > 0.5 && after12.tempo < 0.999, "off-fokus gav tempo lidt fremdrift (S1: mellem-pas med off-fokus)");

  const rollingDay = await runDay(state, { gameDay: 13 });
  const r = rollingDay.report.riders[0];
  assert.equal(r.race_day, true, "loebsdag 13 er ogsaa en loebsdag for ham (race-2)");
  assert.equal(r.gains.climbing, undefined, "loebsdag 13: ikke klatring");
  const after13 = state.rider_derived_abilities[0].ability_progress;
  const tempoDelta = after13.tempo - after12.tempo;
  const climbingDelta = after13.climbing - after12.climbing;
  assert.ok(tempoDelta > climbingDelta, `loebsdag 13: tempo (fokus, ${tempoDelta.toFixed(3)}) vokser mere end klatring (off-fokus, ${climbingDelta.toFixed(3)})`);
  assert.ok(climbingDelta > 0 && climbingDelta < tempoDelta * 0.5, "klatring faar kun off-fokus-andelen");
});

test("#4850 C2: aldrig +2 i samme evne paa én loebsdag, og overskuddet baeres videre (ikke klippet)", async () => {
  const state = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 2.4 } })],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedRodeStage(state, { gameDay: 12, profile: "mountain" });

  const result = await runDay(state, { gameDay: 12 });
  const rr = result.report.riders[0];
  assert.equal(rr.gains.climbing, 1, "loftet: praecis +1");
  const progress = state.rider_derived_abilities[0].ability_progress.climbing;
  assert.ok(progress >= 1.4, `resten (${progress}) baeres videre til naeste loebsdag i stedet for at klippes til 0,999`);
});

test("#4850 C2: den gamle kalenderdags-sti (tick pr. loebsdag off) faar OGSAA +1-loftet paa loebs-grenen", async () => {
  // Ikke en prod-tilstand (begge flag flippes sammen 28/9), men reglen "aldrig +2
  // samme dag" gaelder loebs-grenen uanset tick-enhed (spec punkt 6).
  const state = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 2.4 } })],
  });
  seedFlagOn(state, "on");
  state.race_results = [{ rider_id: "r1", result_type: "stage", race_id: "race-1", stage_number: 1, imported_at: IMPORTED_AT_TODAY }];
  state.race_stage_profiles = [{ race_id: "race-1", stage_number: 1, profile_type: "mountain" }];

  const result = await runDay(state);
  assert.equal(result.gameDay, null, "kalenderdags-stien");
  const rr = result.report.riders[0];
  assert.equal(rr.race_day, true);
  assert.equal(rr.gains.climbing, 1, "+1, ikke +2");
});

test("#4850 C2: skadet racer faar intet tick, og en bundet rytter uden etape hviler (rollback-stien, #9204)", async () => {
  const state = seedState({
    riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })],
    abilities: [
      makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } }),
      makeAbilityRow("r2", { ability_progress: { climbing: 0.999 } }),
    ],
    conditions: [makeCondition("r1", { injured_until: "2026-06-20" }), makeCondition("r2")],
    plans: [REST_PLAN, { ...REST_PLAN, rider_id: "r2", intensity: "hard" }],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedRodeStage(state, { riderId: "r1", gameDay: 12, profile: "mountain" }); // skadet, men med et resultat
  seedBinding(state, { riderId: "r2", gameDay: 12 });                          // bundet, koerte ikke

  const result = await runDay(state, { gameDay: 12 });
  const r1 = result.report.riders.find((r) => r.rider_id === "r1");
  const r2 = result.report.riders.find((r) => r.rider_id === "r2");
  assert.equal(r1.injured, true);
  assert.equal(r1.race_day, false, "skaden har forrang");
  assert.deepEqual(r1.gains, {});
  assert.equal(r2.bound_race_day, true);
  assert.equal(r2.race_day, false);
  assert.equal(r2.intensity, "rest", "#9204 rollback-stien: bindingen uden resultat er hvile");
});

test("#4850 C2: udviklings-loebsdagen skrives som source 'race_development' med session 'race_day'", async () => {
  const state = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedRodeStage(state, { gameDay: 12, profile: "mountain" });

  await runDay(state, { gameDay: 12 });

  const hist = state.rider_ability_race_day_history ?? [];
  assert.equal(hist.length, 1);
  assert.equal(hist[0].source, "race_development", "UI og maalinger kan skelne loebsdag fra traeningsdag");
  assert.equal(hist[0].game_day, 12);
  const scores = state.rider_training_scores ?? [];
  assert.equal(scores.length, 1);
  assert.equal(scores[0].was_race_day, true);
  assert.equal(scores[0].score, null, "fladen viser 'loeb', ikke et tal (spec par. 4.4)");
  assert.equal(scores[0].session, RACE_DAY_FOCUS);
  assert.equal(scores[0].day_type, "training", "et mellem-pas, ikke en haandvaerksdag");
});

test("#4850 C2: ukendt profil falder til 'rolling' (udvikling anvendes stadig), og en fejlet profil-query er best-effort", async () => {
  const state = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { tempo: 0.999 } })],
  });
  seedRaceDayTick(state, { gameDay: 12 });
  seedFlagOn(state, "on");
  state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedRodeStage(state, { gameDay: 12, profile: "mountain" });
  state.race_stage_profiles = []; // ingen profil-raekke

  const result = await runDay(state, { gameDay: 12 });
  assert.equal(result.report.riders[0].gains.tempo, 1, "rolling: punch/tempo/endurance");

  const state2 = seedState({
    plans: [REST_PLAN],
    abilities: [makeAbilityRow("r1", { ability_progress: { tempo: 0.999 } })],
  });
  seedRaceDayTick(state2, { gameDay: 12 });
  seedFlagOn(state2, "on");
  state2.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
  seedRodeStage(state2, { gameDay: 12, profile: "mountain" });
  const result2 = await runTeamTrainingDay({
    supabase: createMockSupabase(state2, { injectRaceStageProfilesError: "profiles boom" }),
    teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER, executedBy: "assistant", now: NOW, gameDay: 12,
  });
  assert.equal(result2.alreadyRan, false, "dagen vaeltes ikke af en fejlet berigelse");
  assert.equal(result2.report.riders[0].race_day, true);
  assert.equal(result2.report.riders[0].gains.tempo, 1, "fallback rolling");
});

test("#4850 C2: et FEJLET etape-opslag KASTER paa loebsdags-aksen — vi gaetter aldrig paa 'loeb ELLER traening'", async () => {
  // Samme kontrakt som bindingen (#4847). Paa den gamle kalenderdags-sti er
  // race_results-opslaget stadig best-effort (test "D1 fail-safe" ovenfor).
  const state = seedState();
  seedFlagOn(state, "on");
  seedRaceDayTick(state, { gameDay: 12 });

  await assert.rejects(
    () => runTeamTrainingDay({
      supabase: createMockSupabase(state, { injectRaceResultsError: "results boom" }),
      teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
      executedBy: "assistant", now: NOW, gameDay: 12,
    }),
    /race-day stage lookup/,
  );
  assert.equal((state.training_day_runs ?? []).length, 0, "reservationen slettes, naeste sweep proever igen");
});

test("#4850 C2 (tick pr. loebsdag off): bit-identisk — etape-opslaget koerer aldrig, og udvikling off aendrer intet", async () => {
  const state = seedState({
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
    abilities: [makeAbilityRow("r1", { ability_progress: { climbing: 0.999 } })],
  });
  seedRaceDayTick(state, { gameDay: 12, value: "off" });
  // Udviklingen off (ingen app_config-raekke = fail-safe off).
  seedRodeStage(state, { gameDay: 12, profile: "mountain" });

  const result = await runDay(state);
  assert.equal(result.gameDay, null);
  const rr = result.report.riders[0];
  assert.equal(rr.race_day, false);
  assert.equal(rr.bound_race_day, false);
  assert.equal(rr.intensity, "hard", "rytteren traener praecis som i dag");
  assert.ok(rr.gains.climbing >= 1);
});

// ── #4629: traeningsprogrammer pr. loebsdag (beta 26/9) ───────────────────────
// NOW er en fredag (Europe/Copenhagen). "Sprinter"-programmets fredag = sprint.
const OWNER_ID = "user-owner";

function seedProgramFlag(state, { value = "on", ownerBeta = false } = {}) {
  state.app_config = [...(state.app_config ?? []), { key: TRAINING_PROGRAMS_FLAG_KEY, value }];
  // Motoren slaar holdets ejer op i beta-stadiet. Bevar en evt. division fra
  // seedRaceDayTick.
  const existing = (state.teams ?? []).find((t) => t.id === TEAM_ID) ?? { id: TEAM_ID };
  state.teams = [{ ...existing, user_id: OWNER_ID }];
  state.users = [{ id: OWNER_ID, role: "manager", is_beta_tester: ownerBeta }];
}

function seedRiderProgram(state, { riderId = "r1", programKey = "sprinter", days = null } = {}) {
  state.training_week_plans = [
    ...(state.training_week_plans ?? []),
    { id: `wp-${riderId}`, team_id: TEAM_ID, rider_id: riderId, days: days ?? programWeekDaysFor(programKey) },
  ];
}

const HARD_PLAN = { rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" };

test("#4629 flag OFF = bit-identisk: en programraekke laeses som den gamle ugerytme (intensitet), fokus uroert", async () => {
  // A: programraekken (session + afledt intensitet), flaget findes ikke (fail-safe off).
  const withProgram = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(withProgram);
  // B: SAMME raekke uden programfelterne — praecis det den gamle sti ser.
  const legacyOnly = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(legacyOnly, { days: stripProgramFromWeekDays(programWeekDaysFor("sprinter")) });

  const a = (await runDay(withProgram)).report.riders[0];
  const b = (await runDay(legacyOnly)).report.riders[0];
  assert.equal(a.focus, "vo2max", "flag off: programmets session saetter IKKE fokus");
  assert.equal(a.focus, b.focus);
  assert.equal(a.intensity, b.intensity);
  assert.deepEqual(a.gains, b.gains, "samme udbytte som den gamle sti, bit for bit");
  assert.equal((withProgram.users ?? []).length, 0, "intet ejer-opslag naar flaget er off");
});

test("#4629 flag off-stadie ('off') = samme som intet flag, ogsaa med programdata", async () => {
  const state = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(state);
  seedProgramFlag(state, { value: "off", ownerBeta: true });
  const rr = (await runDay(state)).report.riders[0];
  assert.equal(rr.focus, "vo2max");
});

test("#4629 flag ON: rytterens programcelle saetter sessionen (fokus + intensitet) — lag 1 vinder over egen plan", async () => {
  const state = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(state);
  seedProgramFlag(state, { value: "on" });
  const rr = (await runDay(state)).report.riders[0];
  assert.equal(rr.focus, "sprint", "fredag i Sprinter = sprint");
  assert.equal(rr.intensity, "hard");
});

test("#4629 flag BETA: kun hold hvis ejer er beta-tester laeser programceller", async () => {
  const notBeta = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(notBeta);
  seedProgramFlag(notBeta, { value: "beta", ownerBeta: false });
  assert.equal((await runDay(notBeta)).report.riders[0].focus, "vo2max", "ikke-beta: dagens adfaerd");

  const beta = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(beta);
  seedProgramFlag(beta, { value: "beta", ownerBeta: true });
  assert.equal((await runDay(beta)).report.riders[0].focus, "sprint", "beta-ejer: programmet koerer");
});

test("#4629 hvile/restitution i programmet: hvile bevarer fokus, restitution bruger restitutions-noeglen", async () => {
  const rest = seedState({ plans: [HARD_PLAN] });
  const restDays = setProgramCell(programWeekDaysFor("sprinter"), { weekday: "fri", session: "rest" });
  seedRiderProgram(rest, { days: restDays });
  seedProgramFlag(rest);
  const r1 = (await runDay(rest)).report.riders[0];
  assert.equal(r1.intensity, "rest");
  assert.equal(r1.focus, "vo2max", "hvile bevarer rytterens fokus (REST_FOCUS_FALLBACK-reglen)");
  assert.deepEqual(r1.gains, {});

  const rec = seedState({ plans: [HARD_PLAN] });
  seedRiderProgram(rec, { days: setProgramCell(programWeekDaysFor("sprinter"), { weekday: "fri", session: "recovery" }) });
  seedProgramFlag(rec);
  const r2 = (await runDay(rec)).report.riders[0];
  assert.equal(r2.intensity, "recovery");
  assert.equal(r2.focus, "restitution");
});

test("#4629 override vinder: gitterets celle rammer SAMME loebsdag i motoren (plads paa datoen, ikke modulo 5)", async () => {
  // Datoen baerer loebsdag 8-12 (prod-aksen ligger ikke paa modulo-5-graenser).
  // Manageren retter "Loebsdag 3" i gitteret = kolonne 3 = slot 2 = loebsdag 10.
  // Modulo 5 ville have lagt loebsdag 10 paa slot 0 og loebsdag 12 paa slot 2.
  const dateGameDays = [8, 9, 10, 11, 12];
  const days = setProgramCell(programWeekDaysFor("sprinter"), { weekday: "fri", slotIndex: 2, session: "technique" });
  const tick = async (gameDay) => {
    const state = seedState({ plans: [HARD_PLAN] });
    seedRaceDayTick(state, { gameDay });
    seedRiderProgram(state, { days });
    seedProgramFlag(state);
    return (await runDay(state, { gameDay, dateGameDays })).report.riders[0];
  };

  const rr = await tick(10);
  assert.equal(rr.focus, "technique", "loebsdag 10 = tredje loebsdag paa datoen = cellens override");
  assert.equal(rr.intensity, "easy");

  for (const gameDay of [8, 9, 11, 12]) {
    assert.equal((await tick(gameDay)).focus, "sprint", `loebsdag ${gameDay} har ingen override: ugedagens session`);
  }
});

test("#4629 uden datoens loebsdage (kalenderdags-fallback) er slottet 0", async () => {
  const days = setProgramCell(programWeekDaysFor("sprinter"), { weekday: "fri", slotIndex: 0, session: "technique" });
  const state = seedState({ plans: [HARD_PLAN] });
  seedRaceDayTick(state, { gameDay: 12 });
  seedRiderProgram(state, { days });
  seedProgramFlag(state);
  const rr = (await runDay(state, { gameDay: 12 })).report.riders[0];
  assert.equal(rr.focus, "technique", "ingen liste: slot 0 (\"I dag\"), aldrig 12 % 5");
});

test("#4629 override vinder: rytterens egen programraekke slaar holdets programraekke", async () => {
  const state = seedState({ riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })], abilities: [makeAbilityRow("r1"), makeAbilityRow("r2")] });
  state.training_week_plans = [
    { id: "wp-team", team_id: TEAM_ID, rider_id: null, days: programWeekDaysFor("time_trial") },
  ];
  seedRiderProgram(state, { riderId: "r1", programKey: "sprinter" });
  seedProgramFlag(state);
  const riders = (await runDay(state)).report.riders;
  assert.equal(riders.find((r) => r.rider_id === "r1").focus, "sprint", "r1: egen raekke (lag 1)");
  // TT-specialist fredag = endurance; r2 har ingen egen plan → holdets raekke (lag 3).
  assert.equal(riders.find((r) => r.rider_id === "r2").focus, "endurance");
});

test("#4629 loeb er loeb: en rytter der koerte paa loebsdagen springer programmets session over", async () => {
  // #9204: kun et felt han KOERER er loeb; bundet uden etape traener (testet ved #9204 ovenfor).
  // Udviklingen er slukket her, saa loebsfeltet giver hvile, aldrig programmets session.
  const state = seedState({ plans: [HARD_PLAN] });
  seedRaceDayTick(state, { gameDay: 12 });
  seedBinding(state, { gameDay: 12 });
  seedRodeStage(state, { gameDay: 12 });
  seedRiderProgram(state);
  seedProgramFlag(state);
  const rr = (await runDay(state, { gameDay: 12 })).report.riders[0];
  assert.equal(rr.bound_race_day, true);
  assert.equal(rr.intensity, "rest", "loeb = ingen programsession");
  assert.deepEqual(rr.gains, {});
});

for (const executedBy of ["manager", "assistant"]) {
  test(`confirmed DNS resumes the program in ${executedBy} tick and cannot duplicate credit`, async () => {
    const state = seedStageRaceDate();
    state.race_results = [];
    state.race_simulation_runs = [{ race_id: "race-1", stage_number: 1, entrant_snapshot: ["other-rider"] }];
    state.app_config.push({ key: 'training_condition_per_date', value: 'on' });
    for (const gameDay of [10, 11, 12]) await runDay(state, { gameDay, executedBy, dateGameDays: [10, 11, 12, 13, 14] });
    const result = await runDay(state, { gameDay: 13, executedBy, dateGameDays: [10, 11, 12, 13, 14] });
    assert.equal(result.report.riders[0].bound_race_day, false);
    assert.equal(result.report.riders[0].intensity, "hard");
    const count = state.rider_training_scores.length;
    const repeated = await runDay(state, { gameDay: 13, executedBy, dateGameDays: [10, 11, 12, 13, 14] });
    assert.equal(repeated.alreadyRan, true);
    assert.equal(state.rider_training_scores.length, count);
  });
}

test("confirmed DNS still respects an active injury", async () => {
  const state = seedStageRaceDate();
  state.race_results = [];
  state.race_simulation_runs = [{ race_id: "race-1", stage_number: 1, entrant_snapshot: ["other-rider"] }];
  state.rider_condition[0].injured_until = "2026-12-31";
  const result = await runDay(state, { gameDay: 13, dateGameDays: [10, 11, 12, 13, 14] });
  assert.equal(result.report.riders[0].intensity, "rest");
});

test("normal abandon without ranked result does not block teammates or become DNS", async () => {
  const state = seedState({
    riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })],
    abilities: [makeAbilityRow("r1"), makeAbilityRow("r2")],
    conditions: [makeCondition("r1"), makeCondition("r2")],
  });
  seedFlagOn(state, "on");
  seedRaceDayTick(state, { gameDay: 12 });
  seedBinding(state, { riderId: "r1", gameDay: 12 });
  state.race_simulation_runs = [{ race_id: "race-1", stage_number: 1, entrant_snapshot: ["r1", "r2"] }];
  state.race_results = [{ rider_id: "r2", result_type: "stage", race_id: "race-1", stage_number: 1 }];
  const result = await runDay(state, { gameDay: 12 });
  assert.equal(result.report.riders.length, 2);
  const abandoned = result.report.riders.find(r => r.rider_id === "r1");
  const finisher = result.report.riders.find(r => r.rider_id === "r2");
  assert.equal(abandoned.bound_race_day, true, "actual starter must not become DNS");
  assert.equal(abandoned.race_day, false, "no invented full race development for DNF");
  assert.equal(finisher.race_day, true, "teammate keeps their race development");
});

for (const executedBy of ['manager', 'assistant']) {
  test(`date settlement freezes five ability ticks and writes condition once (${executedBy})`, async () => {
    const state = seedState({ conditions: [makeCondition('r1', { fatigue: 60, form: 50 })], plans: [{ rider_id: 'r1', team_id: TEAM_ID, season_id: SEASON_ID, focus: 'climbing', intensity: 'hard' }] });
    seedRaceDayTick(state, { gameDay: 1 });
    state.app_config.push({ key: 'training_condition_per_date', value: 'on' });
    state.app_config.push({ key: RACE_DAY_ENGINE_FLAG_KEY, value: 'on' });
    const dateGameDays = [1,2,3,4,5];
    for (const gameDay of dateGameDays) {
      const result = await runDay(state, { gameDay, executedBy, dateGameDays });
      assert.equal(result.report.condition_settled, gameDay === 5);
      if (gameDay < 5) assert.equal(state.rider_condition[0].fatigue,60);
    }
    assert.equal(state.rider_condition[0].fatigue, nextFatigue({ fatigue:60, intensity:'hard', recoveryAbility:50, ...RACE_DAY_ENGINE_RECOVERY_CONFIG }));
    assert.equal(state.rider_condition[0].form,53);
    assert.equal(state.training_day_runs.length,5);
  });
}

test('date tick rejects out-of-order and incomplete settlement without writes', async () => {
  const state = seedState(); seedRaceDayTick(state, { gameDay: 1 });
  state.app_config.push({ key: 'training_condition_per_date', value: 'on' });
  await assert.rejects(runDay(state, { gameDay:2, dateGameDays:[1,2,3,4,5] }), /earlier game days/);
  await assert.rejects(runDay(state, { gameDay:1, dateGameDays:[1] }), /complete five/);
  assert.equal(state.training_day_runs.length,0);
});

test('flag off keeps DNS binding until safe daily condition rollout', async () => {
  const state = seedStageRaceDate(); state.race_results = [];
  state.race_simulation_runs = [{ race_id:'race-1', stage_number:1, entrant_snapshot:['other-rider'] }];
  const result = await runDay(state, { gameDay:13, dateGameDays:[10,11,12,13,14] });
  assert.equal(result.report.riders[0].bound_race_day,true);
  // #9204: without the date ledger the binding still means rest (rollback path).
  assert.equal(result.report.riders[0].intensity,'rest');
});

test('failed atomic date tick can be retried after restart without partial ability gain', async () => {
  const state = seedState(); seedRaceDayTick(state, {gameDay:1});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  const options = {failDateCommit:true};
  const abilities = structuredClone(state.rider_derived_abilities);
  await assert.rejects(runDay(state,{gameDay:1,dateGameDays:[1,2,3,4,5],supabase:createMockSupabase(state,options)}),/atomic commit failed/);
  assert.deepEqual(state.rider_derived_abilities,abilities);
  assert.equal(state.training_day_runs.length,0);
  const result=await runDay(state,{gameDay:1,dateGameDays:[1,2,3,4,5]});
  assert.equal(result.alreadyRan,false);
  assert.equal(state.training_day_runs.length,1);
});

test('training injury is date-seeded once after all five hard sessions', async () => {
  const risk = injuryRisk({intensity:'hard',fatigue:99});
  const riderId = Array.from({length:1000},(_,i)=>`injury-date-${i}`).find(id => rollInjury({riderId:id,dateStr:'2026-06-12',risk}).injured);
  assert.ok(riderId);
  const expected = rollInjury({riderId,dateStr:'2026-06-12',risk});
  const state = seedState({riders:[makeRider({id:riderId})],abilities:[makeAbilityRow(riderId)],conditions:[makeCondition(riderId,{fatigue:99})],plans:[{rider_id:riderId,team_id:TEAM_ID,season_id:SEASON_ID,focus:'climbing',intensity:'hard'}]});
  seedRaceDayTick(state,{gameDay:1});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  for(const gameDay of [1,2,3,4]) {
    await runDay(state,{gameDay,dateGameDays:[1,2,3,4,5],seasonNumber:4});
    assert.equal(state.rider_condition[0].injured_until,null);
  }
  const result = await runDay(state,{gameDay:5,dateGameDays:[1,2,3,4,5],seasonNumber:4});
  assert.equal(result.report.riders[0].injury_days,expected.days);
  assert.equal(state.rider_condition[0].injury_cause,'training_overload');
  assert.ok(state.rider_condition[0].injury_end_game_day > 5);
  const snapshot = structuredClone(state.rider_condition);
  await runDay(state,{gameDay:5,dateGameDays:[1,2,3,4,5],seasonNumber:4});
  assert.deepEqual(state.rider_condition,snapshot);
});

test('race-day flag read error performs no legacy or date writes', async () => {
  const state = seedState();
  seedRaceDayTick(state,{gameDay:1});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  const before = structuredClone(state);
  const underlying = createMockSupabase(state);
  const supabase = {
    ...underlying,
    from(table) {
      if(table !== 'app_config') return underlying.from(table);
      let key;
      return {select(){return this;},eq(_column,value){key=value;return this;},async maybeSingle(){
        if(key === TRAINING_TICK_PER_RACE_DAY_FLAG_KEY) return {data:null,error:{message:'temporary flag outage'}};
        return {data:state.app_config.find(row=>row.key===key) ?? null,error:null};
      }};
    },
  };
  await assert.rejects(runDay(state,{supabase,gameDay:1,dateGameDays:[1,2,3,4,5]}),/temporary flag outage/);
  assert.deepEqual(state,before,'failed ownership lookup cannot reserve or mutate any game state');
});

test('five hard sessions preserve legacy recovery when race-day engine is off', async () => {
  const state = seedState({ conditions: [makeCondition('r1', { fatigue: 60, form: 50 })], plans: [{ rider_id: 'r1', team_id: TEAM_ID, season_id: SEASON_ID, focus: 'climbing', intensity: 'hard' }] });
  seedRaceDayTick(state, { gameDay: 1 });
  state.app_config.push({key:'training_condition_per_date',value:'on'},{key:RACE_DAY_ENGINE_FLAG_KEY,value:'off'});
  for (const gameDay of [1,2,3,4,5]) await runDay(state,{gameDay,dateGameDays:[1,2,3,4,5]});
  assert.equal(state.rider_condition[0].fatigue,nextFatigue({fatigue:60,intensity:'hard',recoveryAbility:50}));
});

for(const development of ['on','off']) {
  test(`five recorded races average total load independently of development ${development}`,async()=>{
    const state=seedState({conditions:[makeCondition('r1',{fatigue:40,form:50})]});
    seedFlagOn(state); seedRaceDayTick(state,{gameDay:1});
    state.app_config=state.app_config.filter(row=>row.key!==RACE_DAY_DEVELOPMENT_FLAG_KEY);
    state.app_config.push({key:RACE_DAY_DEVELOPMENT_FLAG_KEY,value:development},{key:'training_condition_per_date',value:'on'},{key:RACE_DAY_ENGINE_FLAG_KEY,value:'on'});
    const days=[1,2,3,4,5];
    state.race_stage_schedule=days.map(day=>({race_id:'race-1',stage_number:day,game_day:day,scheduled_at:'2026-06-12T06:00:00Z'}));
    state.race_results=days.map(day=>({rider_id:'r1',race_id:'race-1',stage_number:day,result_type:'stage'}));
    state.race_stage_profiles=days.map(day=>({race_id:'race-1',stage_number:day,profile_type:'rolling'}));
    state.training_race_loads=days.map(day=>({rider_id:'r1',race_id:'race-1',stage_number:day,game_day:day,season_id:SEASON_ID,tick_date:'2026-06-12',load:12,consumed_at:null}));
    for(const gameDay of days){
      const result=await runDay(state,{gameDay,dateGameDays:days});
      assert.equal(result.report.riders[0].intensity,'race');
      if(gameDay<5) assert.equal(state.rider_condition[0].fatigue,40);
    }
    assert.equal(state.rider_condition[0].fatigue,nextFatigue({fatigue:40,intensity:'race',raceLoad:12,recoveryAbility:50,...RACE_DAY_ENGINE_RECOVERY_CONFIG}));
  });
}

test('known race without load ledger rejects partial-date activation before writes',async()=>{
  const state=seedStageRaceDate();
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  await assert.rejects(runDay(state,{gameDay:12,dateGameDays:[12,13,14,15,16]}),/Missing recorded race load/);
  assert.equal(state.training_day_runs.length,0);
});

// #6009: en rytter med etaperesultat i TO loeb paa samme loebsdag. Etape-opslaget
// vaelger den foerste (her dubletten); ledgeren har én kanonisk raekke + et
// godkendt alias. Datoen skal afregnes paa den kanoniske belastning, ikke kaste.
function seedDoubleBookedDate(state,{withAlias=true}={}){
  seedFlagOn(state); seedRaceDayTick(state,{gameDay:1});
  state.app_config.push({key:'training_condition_per_date',value:'on'},{key:RACE_DAY_ENGINE_FLAG_KEY,value:'on'});
  const days=[1,2,3,4,5];
  state.races.push({id:'race-2',season_id:SEASON_ID,league_division_id:DIVISION_ID});
  state.race_stage_schedule=[
    ...days.map(day=>({race_id:'race-1',stage_number:day,game_day:day,scheduled_at:'2026-06-12T06:00:00Z'})),
    {race_id:'race-2',stage_number:1,game_day:2,scheduled_at:'2026-06-12T06:00:00Z'},
  ];
  // Dubletten (race-2) staar FOERST, saa opslaget vaelger den: praecis prod-tilfaeldet.
  state.race_results=[
    {rider_id:'r1',race_id:'race-2',stage_number:1,result_type:'stage'},
    ...days.map(day=>({rider_id:'r1',race_id:'race-1',stage_number:day,result_type:'stage'})),
  ];
  state.race_stage_profiles=[...days.map(day=>({race_id:'race-1',stage_number:day,profile_type:'rolling'})),{race_id:'race-2',stage_number:1,profile_type:'rolling'}];
  state.training_race_loads=[
    ...days.map(day=>({rider_id:'r1',race_id:'race-1',stage_number:day,game_day:day,season_id:SEASON_ID,tick_date:'2026-06-12',load:12,consumed_at:null,duplicate_of_race_id:null,duplicate_of_stage_number:null})),
    ...(withAlias?[{rider_id:'r1',race_id:'race-2',stage_number:1,game_day:2,season_id:SEASON_ID,tick_date:'2026-06-12',load:30,consumed_at:null,duplicate_of_race_id:'race-1',duplicate_of_stage_number:2}]:[]),
  ];
  return days;
}

test('#6009 double race-day: settles on the canonical load when the lookup picks the approved alias',async()=>{
  const state=seedState({conditions:[makeCondition('r1',{fatigue:40,form:50})]});
  const days=seedDoubleBookedDate(state);
  for(const gameDay of days){
    const result=await runDay(state,{gameDay,dateGameDays:days});
    assert.equal(result.report.riders[0].intensity,'race');
  }
  // Kun de kanoniske belastninger (12 pr. loebsdag) taeller; aliassets 30 indgaar ikke.
  assert.equal(state.rider_condition[0].fatigue,nextFatigue({fatigue:40,intensity:'race',raceLoad:12,recoveryAbility:50,...RACE_DAY_ENGINE_RECOVERY_CONFIG}));
});

test('#6009 double race-day without an approved alias still refuses to settle',async()=>{
  const state=seedState({conditions:[makeCondition('r1',{fatigue:40,form:50})]});
  const days=seedDoubleBookedDate(state,{withAlias:false});
  await runDay(state,{gameDay:1,dateGameDays:days});
  await assert.rejects(runDay(state,{gameDay:2,dateGameDays:days}),/Missing recorded race load/);
});

test('#6009 stageMatchesCanonicalLoad: canonical, approved alias, foreign alias',()=>{
  const canonical={rider_id:'r1',race_id:'A',stage_number:5,game_day:12};
  const alias={rider_id:'r1',race_id:'B',stage_number:1,game_day:12,duplicate_of_race_id:'A',duplicate_of_stage_number:5};
  assert.equal(stageMatchesCanonicalLoad({raceId:'A',stageNumber:5},canonical,[canonical,alias]),true);
  assert.equal(stageMatchesCanonicalLoad({raceId:'B',stageNumber:1},canonical,[canonical,alias]),true);
  assert.equal(stageMatchesCanonicalLoad({raceId:'B',stageNumber:1},canonical,[canonical]),false);
  assert.equal(stageMatchesCanonicalLoad({raceId:'B',stageNumber:1},canonical,[canonical,{...alias,duplicate_of_stage_number:4}]),false);
  assert.equal(stageMatchesCanonicalLoad({raceId:'C',stageNumber:1},canonical,[canonical,alias]),false);
  assert.equal(stageMatchesCanonicalLoad(undefined,canonical,[canonical]),false);
});

test('date settlement rejects race loads for a rider with missing ability state',async()=>{
  const state=seedState({abilities:[]});
  seedRaceDayTick(state,{gameDay:5});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  state.training_race_loads=[{rider_id:'r1',race_id:'race-1',stage_number:1,game_day:5,season_id:SEASON_ID,tick_date:'2026-06-12',load:12,consumed_at:null}];
  state.training_day_runs=[1,2,3,4].map(game_day=>({team_id:TEAM_ID,season_id:SEASON_ID,squad:'senior',game_day,tick_date:'2026-06-12',report:{condition_per_date:true,riders:[]}}));
  state.training_rider_ticks=[1,2,3,4].map(game_day=>({rider_id:'r1',team_id:TEAM_ID,season_id:SEASON_ID,game_day,tick_date:'2026-06-12',report:{rider_id:'r1',game_day,intensity:'normal',condition_before_date:{form:50,fatigue:10}}}));
  await assert.rejects(runDay(state,{gameDay:5,dateGameDays:[1,2,3,4,5]}),/without a condition settlement/);
  assert.equal(state.training_day_runs.length,4);
  assert.equal(state.training_race_loads[0].consumed_at,null);
});

test('inconsistent condition flags prevent legacy training fallback writes',async()=>{
  const state=seedState();seedRaceDayTick(state,{gameDay:0,value:'off'});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  const before=structuredClone(state);
  await assert.rejects(runDay(state,{gameDay:0,dateGameDays:[0,1,2,3,4]}),/requires training_tick_per_race_day/);
  assert.deepEqual(state,before);
});

test('partial date trains only eligible riders and merges later deadline receipts without replay',async()=>{
  const state=seedState({riders:[makeRider({id:'r1'}),makeRider({id:'r2'})],abilities:[makeAbilityRow('r1'),makeAbilityRow('r2')],conditions:[makeCondition('r1'),makeCondition('r2')]});
  seedRaceDayTick(state,{gameDay:0});state.app_config.push({key:'training_condition_per_date',value:'on'});
  const dateGameDays=[0,1,2,3,4];
  for(const gameDay of dateGameDays){
    const result=await runDay(state,{gameDay,dateGameDays,eligibleRiderIds:['r1']});
    assert.deepEqual(result.report.riders.map(row=>row.rider_id),['r1']);
  }
  const r1Before=structuredClone(state.rider_derived_abilities.find(row=>row.rider_id==='r1'));
  for(const gameDay of dateGameDays) await runDay(state,{gameDay,dateGameDays,eligibleRiderIds:['r2'],tickDateOverride:'2026-06-12',now:new Date('2026-06-13T00:00:00Z'),deadlineReached:true,unresolvedSlotsByRider:{r2:[{raceId:'late-race',stageNumber:1,gameDay:1}]}});
  assert.deepEqual(state.rider_derived_abilities.find(row=>row.rider_id==='r1'),r1Before);
  assert.equal(state.training_rider_ticks.length,10);
  assert.equal(state.training_rider_ticks.find(row=>row.rider_id==='r2'&&row.game_day===1).report.intensity,'unknown_pending');
  assert.equal(state.training_day_runs.find(row=>row.game_day===4).report.riders.length,2);
});

test('deadline keeps unresolved result evidence even when its race load is already recorded',async()=>{
  const state=seedState();seedRaceDayTick(state,{gameDay:0});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  state.training_race_loads=[{rider_id:'r1',race_id:'race-1',stage_number:1,game_day:0,season_id:SEASON_ID,tick_date:'2026-06-12',load:12,consumed_at:null}];
  let result;
  for(const gameDay of [0,1,2,3,4]) result=await runDay(state,{gameDay,dateGameDays:[0,1,2,3,4],tickDateOverride:'2026-06-12',now:new Date('2026-06-13T00:00:00Z'),deadlineReached:true,unresolvedSlotsByRider:{r1:[{raceId:'race-1',stageNumber:1,gameDay:0}]}});
  assert.equal(result.report.riders[0].settlement_status,'needs_reconciliation');
  assert.deepEqual(result.report.riders[0].missing_evidence,[{raceId:'race-1',stageNumber:1,gameDay:0}]);
  assert.equal(state.training_rider_ticks.find(row=>row.game_day===0).report.intensity,'race');
  assert.deepEqual(state.training_rider_ticks.find(row=>row.game_day===0).report.gains,{});
});

test('pending same-date injury uses current injury with registered fatigue and gives no injured growth',async()=>{
  const state=seedState();seedRaceDayTick(state,{gameDay:0});state.app_config.push({key:'training_condition_per_date',value:'on'});
  await runDay(state,{gameDay:0,dateGameDays:[0,1,2,3,4],eligibleRiderIds:[]});
  state.rider_condition[0].injured_until='2026-06-14';state.rider_condition[0].injury_cause='race_crash';
  for(const gameDay of [0,1,2,3,4]) await runDay(state,{gameDay,dateGameDays:[0,1,2,3,4]});
  assert.equal(state.rider_condition[0].injury_cause,'race_crash');
  assert.equal(state.rider_derived_abilities[0].ability_progress,null);
  const report=state.training_rider_ticks[0].report;
  assert.equal(report.condition_before_date.injury_cause,null);assert.equal(report.condition_observed.injury_cause,'race_crash');
});

test('daily recovery freezes its opening ability when training crosses a recovery progress boundary',async()=>{
  const state=seedState({abilities:[makeAbilityRow('r1',{recovery:8,ability_progress:{recovery:0.999999}})],conditions:[makeCondition('r1',{fatigue:11,form:50})],plans:[{rider_id:'r1',team_id:TEAM_ID,season_id:SEASON_ID,focus:'endurance',intensity:'hard'}]});
  seedRaceDayTick(state,{gameDay:0});state.app_config.push({key:'training_condition_per_date',value:'on'},{key:RACE_DAY_ENGINE_FLAG_KEY,value:'on'});
  for(const gameDay of [0,1,2,3,4]) await runDay(state,{gameDay,dateGameDays:[0,1,2,3,4]});
  assert.ok(state.rider_derived_abilities[0].recovery>8,'fixture crosses a real recovery progress boundary');
  assert.equal(state.rider_condition[0].fatigue,nextFatigue({fatigue:11,intensity:'hard',recoveryAbility:8,...RACE_DAY_ENGINE_RECOVERY_CONFIG}));
});

test('normalized engine requires an explicit ready-rider list before any writes',async()=>{
  const state=seedState();seedRaceDayTick(state,{gameDay:0});state.app_config.push({key:'training_condition_per_date',value:'on'});
  const before=structuredClone(state);
  await assert.rejects(runDay(state,{gameDay:0,dateGameDays:[0,1,2,3,4],eligibleRiderIds:null}),/explicit ready-rider list/);
  assert.deepEqual(state,before);
});

// ── #4847 "Train now" (design 29/9, invariants I1 + I4) ─────────────────────
// The press runs THIS engine for the date's race days except the final one; the
// evening sweep settles the rest. Same inputs at 06:00 and 20:30 must give the
// same riders, the same growth and the same single condition update.
function trainNowFixture() {
  const state = seedState({
    riders: [makeRider({ id: 'r1' }), makeRider({ id: 'r2', primary_type: 'sprinter' })],
    abilities: [makeAbilityRow('r1', { ability_progress: { climbing: 0.4 } }), makeAbilityRow('r2')],
    conditions: [makeCondition('r1', { fatigue: 64, form: 48 }), makeCondition('r2', { fatigue: 12, form: 55 })],
    plans: [
      { rider_id: 'r1', team_id: TEAM_ID, season_id: SEASON_ID, focus: 'climbing', intensity: 'hard' },
      { rider_id: 'r2', team_id: TEAM_ID, season_id: SEASON_ID, focus: 'sprint', intensity: 'normal' },
    ],
  });
  seedRaceDayTick(state, { gameDay: 1 });
  state.app_config.push({ key: 'training_condition_per_date', value: 'on' }, { key: RACE_DAY_ENGINE_FLAG_KEY, value: 'on' });
  return state;
}
const TRAIN_NOW_MORNING = new Date('2026-06-12T06:00:00+02:00');
const TRAIN_NOW_EVENING = new Date('2026-06-12T20:30:00+02:00');
const TRAIN_NOW_DAYS = [1, 2, 3, 4, 5];
const withoutClock = (rows) => rows.map(({ updated_at: _u, created_at: _c, ...row }) => row);

test('#4847 I1: a press at 06:00 gives the bit-identical result of the automatic evening settlement', async () => {
  const pressed = trainNowFixture();
  const automatic = trainNowFixture();
  for (const gameDay of TRAIN_NOW_DAYS.slice(0, -1)) {
    await runDay(pressed, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
  }
  await runDay(pressed, { gameDay: 5, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  for (const gameDay of TRAIN_NOW_DAYS) {
    await runDay(automatic, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  }
  assert.deepEqual(pressed.rider_derived_abilities, automatic.rider_derived_abilities, 'same growth');
  assert.deepEqual(withoutClock(pressed.rider_condition), withoutClock(automatic.rider_condition), 'same fatigue/form');
  assert.deepEqual(pressed.rider_training_scores, automatic.rider_training_scores, 'same session scores');
  assert.deepEqual(
    pressed.training_rider_ticks.map((row) => row.report),
    automatic.training_rider_ticks.map((row) => row.report),
    'same per-rider receipts',
  );
  for (const run of pressed.training_day_runs) assert.notEqual(run.report.bonus_applied, true, 'no bonus');
});

test('#4847 I4: the press writes no fatigue/form; only the evening settlement does, once', async () => {
  const state = trainNowFixture();
  const opening = withoutClock(structuredClone(state.rider_condition));
  for (const gameDay of TRAIN_NOW_DAYS.slice(0, -1)) {
    const result = await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
    assert.equal(result.report.condition_settled, false);
  }
  assert.deepEqual(withoutClock(state.rider_condition), opening, 'condition untouched after the press');
  assert.ok(state.rider_derived_abilities.some((row) => row.ability_progress), 'growth is visible right after the press');
  await runDay(state, { gameDay: 5, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  assert.notDeepEqual(withoutClock(state.rider_condition), opening, 'the evening settles condition');
});

test('#4847 I2: press retry and the evening sweep never credit a race day twice', async () => {
  const state = trainNowFixture();
  for (const gameDay of TRAIN_NOW_DAYS.slice(0, -1)) {
    await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
  }
  const afterPress = structuredClone(state.rider_derived_abilities);
  for (const gameDay of TRAIN_NOW_DAYS.slice(0, -1)) {
    const retry = await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
    assert.equal(retry.alreadyRan, true);
  }
  assert.deepEqual(state.rider_derived_abilities, afterPress, 'double press changes nothing');
  for (const gameDay of TRAIN_NOW_DAYS) {
    await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  }
  const receipts = state.training_rider_ticks.map((row) => `${row.rider_id}:${row.game_day}`);
  assert.equal(new Set(receipts).size, receipts.length, 'one receipt per rider + race day');
  assert.equal(receipts.length, 10);
});

test('legacy engine with normalized flag off never reads date work or condition load snapshots',async()=>{
  for(const tickFlag of ['off','on']) {
    const state=seedState();seedRaceDayTick(state,{gameDay:0,value:tickFlag});state.app_config.push({key:'training_condition_per_date',value:'off'});
    const base=createMockSupabase(state),tables=[],columns=[];
    const supabase={...base,from(table){
      tables.push(table);assert.notEqual(table,'training_date_work');
      const query=base.from(table),select=query.select.bind(query);
      query.select=(value,...rest)=>{columns.push(value);assert.doesNotMatch(value??'',/condition_load_snapshot/);return select(value,...rest);};
      return query;
    }};
    const result=await runDay(state,{supabase,gameDay:0,dateGameDays:[0,1,2,3,4]});
    assert.equal(result.alreadyRan,false);assert.equal(state.training_day_runs.length,1);
    assert.ok(tables.includes('rider_derived_abilities'));assert.ok(columns.length>0);
  }
});

// ── #4854/#5620: spillerens egne regler (traethedsgraense + dagen efter en etape) ──
function seedFatigueRuleDate({ fatigue = 60, rule = {}, plan = 'hard' } = {}) {
  const state = seedState({
    conditions: [makeCondition('r1', { fatigue, form: 50 })],
    plans: [{ rider_id: 'r1', team_id: TEAM_ID, season_id: SEASON_ID, focus: 'threshold', intensity: plan }],
  });
  seedRaceDayTick(state, { gameDay: 0 });
  state.app_config.push({ key: 'training_condition_per_date', value: 'on' }, { key: 'training_fatigue_rules', value: 'on' });
  state.team_training_rules = rule == null ? [] : [{
    team_id: TEAM_ID, rider_id: null, fatigue_threshold: 40, fallback: 'rest', recovery_after_stage: false, ...rule,
  }];
  return state;
}

test('#4854: over graensen koerer hele datoen erstatnings-passet, planen roeres ikke, dagen stemples', async () => {
  const state = seedFatigueRuleDate({ fatigue: 60 });
  const planBefore = structuredClone(state.training_plans);
  for (const gameDay of [0, 1, 2, 3, 4]) {
    const result = await runDay(state, { gameDay, dateGameDays: [0, 1, 2, 3, 4] });
    const row = result.report.riders[0];
    assert.equal(row.intensity, 'rest', `loebsdag ${gameDay}`);
    assert.deepEqual(row.gains, {});
    assert.equal(row.fatigue_rule.kind, 'fatigue');
    assert.equal(row.fatigue_rule.fallback, 'rest');
    assert.equal(row.fatigue_rule.from_intensity, 'hard');
  }
  assert.deepEqual(state.training_plans, planBefore, 'G5: reglen retter aldrig planen');
});

test('#4854: under graensen = programmet koerer som valgt (retur til program), intet stempel', async () => {
  const state = seedFatigueRuleDate({ fatigue: 20 });
  const result = await runDay(state, { gameDay: 0, dateGameDays: [0, 1, 2, 3, 4] });
  assert.equal(result.report.riders[0].intensity, 'hard');
  assert.equal(result.report.riders[0].fatigue_rule, null);
});

test('#4854 G7: hold uden regel = rapporten er uaendret (intet fatigue_rule-felt)', async () => {
  const state = seedFatigueRuleDate({ fatigue: 90, rule: null });
  const result = await runDay(state, { gameDay: 0, dateGameDays: [0, 1, 2, 3, 4] });
  assert.equal(result.report.riders[0].intensity, 'hard');
  assert.equal('fatigue_rule' in result.report.riders[0], false);
});

test('#4854: flaget slukket = reglen ignoreres af motoren', async () => {
  const state = seedFatigueRuleDate({ fatigue: 90 });
  state.app_config = state.app_config.map((row) => row.key === 'training_fatigue_rules' ? { ...row, value: 'off' } : row);
  const result = await runDay(state, { gameDay: 0, dateGameDays: [0, 1, 2, 3, 4] });
  assert.equal(result.report.riders[0].intensity, 'hard');
});

test('#5620: dagen efter en etape er kun foerste felt restitution', async () => {
  const state = seedFatigueRuleDate({ fatigue: 10, rule: { fatigue_threshold: null, fallback: null, recovery_after_stage: true } });
  state.training_race_loads = [{ rider_id: 'r1', race_id: 'race-0', stage_number: 3, game_day: -1, season_id: SEASON_ID, tick_date: '2026-06-11', load: 12, consumed_at: new Date().toISOString() }];
  const intensities = [];
  for (const gameDay of [0, 1, 2, 3, 4]) {
    const result = await runDay(state, { gameDay, dateGameDays: [0, 1, 2, 3, 4] });
    intensities.push(result.report.riders[0].intensity);
    if (gameDay === 0) assert.equal(result.report.riders[0].fatigue_rule.kind, 'after_stage');
  }
  assert.deepEqual(intensities, ['recovery', 'hard', 'hard', 'hard', 'hard']);
});

for (const heldAt of ['heldRegistration', 'heldCommit']) {
  test(`#6839 normalized manager reports held at ${heldAt} without training writes`, async () => {
    const state = seedState(); seedRaceDayTick(state, {gameDay:1});
    state.app_config.push({key:'training_condition_per_date',value:'on'});
    const abilities = structuredClone(state.rider_derived_abilities);
    await assert.rejects(runDay(state, {gameDay:1,dateGameDays:[1,2,3,4,5],
      supabase:createMockSupabase(state,{[heldAt]:true})}), error => error.code === 'training_reservation_held');
    assert.deepEqual(state.rider_derived_abilities, abilities);
    assert.equal(state.training_day_runs.length, 0);
  });
}

for (const heldAt of ['heldRegistration', 'heldCommit', null, 'missingWrapper']) {
  test(`#6839 actual Train now router + normalized engine: ${heldAt ?? 'free'}`, async () => {
    const state=seedState();seedRaceDayTick(state,{gameDay:1});
    state.app_config.push({key:'training_condition_per_date',value:'on'},{key:'training_train_now',value:'on'});
    const supabase=createMockSupabase(state,heldAt ? {[heldAt]:true} : {});
    const team={id:TEAM_ID,league_division_id:'division-1'};
    const context={teams:[team],riders:state.riders,races:[],stages:[],runs:[],entries:[],results:[],incidents:[],loads:[],
      candidateRiderIdsByRace:new Map(),gameDaysByDivision:new Map([['division-1',[1,2,3,4,5]]])};
    let captured=0;
    const router=createTrainNowRouter({supabase,requireAuth:()=>{},isViewerBetaTester:async()=>false,
      loadActiveSeason:async()=>({id:SEASON_ID,number:SEASON_NUMBER}),loadDaySpans:async()=>new Map(),
      captureExceptionFn:()=>{captured++;},
      run:args=>runTrainNow({...args,now:NOW,loadContext:async()=>context,loadShortRaces:async()=>[]})});
    const handler=router.stack.find(layer=>layer.route?.methods.post).route.stack.at(-1).handle;
    let status=200,body;
    const res={status(code){status=code;return res;},json(value){body=value;return res;}};
    await handler({team,body:{}},res);
    const held = heldAt && heldAt !== 'missingWrapper';
    assert.equal(status,held ? 409 : 200,JSON.stringify(body));
    assert.equal(captured,0);
    if(held){assert.equal(body.error,'training_in_progress');assert.deepEqual(body.settledGameDays,[]);assert.equal(state.training_day_runs.length,0);}
    else {assert.deepEqual(body.settledGameDays,[1,2,3,4,5]);assert.equal(state.training_day_runs.length,5);}
  });
}

// ── #6641 variant B: loebsdagens intention som udbytte-modifikator ──────────────
test("#6641 variant B: intentionen skalerer loebsdagens udbytte (kontakten fjernet, krav 5)", async () => {
  const progressAfter = async ({ effort }) => {
    const state = seedState({
      conditions: [makeCondition("r1", { fatigue: 30, form: 50 })],
      plans: [REST_PLAN],
      abilities: [makeAbilityRow("r1", { ability_progress: {} })],
    });
    seedRaceDayTick(state, { gameDay: 12 });
    seedFlags(state, { engine: "on", development: "on" });
    state.app_config.push({ key: TRAINING_TICK_PER_RACE_DAY_FLAG_KEY, value: "on" });
    seedRodeStage(state, { gameDay: 12, profile: "mountain" });
    state.race_stage_roles = effort ? [{ race_id: "race-1", stage_number: 1, rider_id: "r1", race_role: "helper", effort }] : [];
    const result = await runDay(state, { gameDay: 12 });
    assert.equal(result.report.riders[0].race_day, true);
    return Number(state.rider_derived_abilities[0].ability_progress?.climbing ?? 0) + Number(result.report.riders[0].gains?.climbing ?? 0);
  };
  const none = await progressAfter({ effort: null });
  // Trappen virker; normal og intet valg er variant A.
  const allOut = await progressAfter({ effort: "all_out" });
  const grupetto = await progressAfter({ effort: "grupetto" });
  assert.equal(await progressAfter({ effort: "normal" }), none);
  assert.ok(allOut > none, `all_out ${allOut} skal give mere end ${none}`);
  assert.ok(grupetto < none, `grupetto ${grupetto} skal give mindre end ${none}`);
});

// ── #6461 B phase 1: the press settles the whole known date ─────────────────
// Same engine, same inputs: a whole-date press at 06:00 equals the evening run (I1),
// one condition settlement, and the evening afterwards finds nothing left (I2).
test('#6461 B I1: whole-date press (five race days at 06:00) is bit-identical to the evening settlement', async () => {
  const pressed = trainNowFixture();
  const automatic = trainNowFixture();
  for (const gameDay of TRAIN_NOW_DAYS) {
    await runDay(pressed, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
    await runDay(automatic, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  }
  assert.deepEqual(pressed.rider_derived_abilities, automatic.rider_derived_abilities, 'same growth');
  assert.deepEqual(withoutClock(pressed.rider_condition), withoutClock(automatic.rider_condition), 'same fatigue/form');
  assert.deepEqual(pressed.rider_training_scores, automatic.rider_training_scores, 'same session scores');
  const receipts = (state) => state.training_rider_ticks.map(({ report: { condition_observed: observed, ...report } }) => ({ ...report, observed: withoutClock([observed])[0] }));
  assert.deepEqual(receipts(pressed), receipts(automatic), 'same receipts (clock aside)');
});

test('#6461 B I2: double press and the evening run after a whole-date press change nothing', async () => {
  const state = trainNowFixture();
  for (const gameDay of TRAIN_NOW_DAYS) await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
  const after = structuredClone({ a: state.rider_derived_abilities, c: withoutClock(state.rider_condition) });
  for (const gameDay of TRAIN_NOW_DAYS) {
    assert.equal((await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING })).alreadyRan, true);
    assert.equal((await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING })).alreadyRan, true);
  }
  assert.deepEqual({ a: state.rider_derived_abilities, c: withoutClock(state.rider_condition) }, after);
  assert.equal(state.training_rider_ticks.length, 10);
});

test('#6461 B: a race rider with an open slot gets nothing at the press (no growth before his race); the free rider gets the whole date', async () => {
  const open = { r1: [{ raceId: 'race-x', stageNumber: 1, gameDay: 3 }] };
  const state = trainNowFixture();
  const abilitiesBefore = structuredClone(state.rider_derived_abilities.find((row) => row.rider_id === 'r1'));
  for (const gameDay of TRAIN_NOW_DAYS) await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING, eligibleRiderIds: ['r2'], unresolvedSlotsByRider: open });
  assert.deepEqual(state.training_rider_ticks.filter((row) => row.rider_id === 'r1'), [], 'race rider waits');
  assert.deepEqual(state.rider_derived_abilities.find((row) => row.rider_id === 'r1'), abilitiesBefore, 'no ability write before his race');
  assert.deepEqual(state.training_rider_ticks.filter((row) => row.rider_id === 'r2').map((row) => row.game_day), TRAIN_NOW_DAYS);
});

// ── #6461 B loopholes: train + undo, double development, rider bought mid-day ──
const pressWholeDate = async (state, extra = {}) => {
  for (const gameDay of TRAIN_NOW_DAYS) await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING, ...extra });
};
const snapshot = (state) => structuredClone({ a: state.rider_derived_abilities, c: withoutClock(state.rider_condition), s: state.rider_training_scores, n: state.training_rider_ticks.length });

test('#6461 B loophole train + undo: changing the plan after a whole-date press and pressing again changes nothing', async () => {
  const state = trainNowFixture();
  await pressWholeDate(state);
  const after = snapshot(state);
  // "Undo": the manager swaps both riders to another focus and intensity, then presses again.
  for (const plan of state.training_plans) Object.assign(plan, { focus: 'endurance', intensity: 'easy' });
  await pressWholeDate(state);
  for (const gameDay of TRAIN_NOW_DAYS) await runDay(state, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  assert.deepEqual(snapshot(state), after);
});

test('#6461 B loophole double development: old press (four days), flag flipped on, B press, evening = one evening settlement', async () => {
  const mixed = trainNowFixture();
  const automatic = trainNowFixture();
  for (const gameDay of TRAIN_NOW_DAYS.slice(0, -1)) await runDay(mixed, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING });
  await pressWholeDate(mixed); // the B press after the flip: days 1-4 are alreadyRan, day 5 settles once
  for (const gameDay of TRAIN_NOW_DAYS) await runDay(mixed, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  for (const gameDay of TRAIN_NOW_DAYS) await runDay(automatic, { gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'assistant', now: TRAIN_NOW_EVENING });
  assert.deepEqual(mixed.rider_derived_abilities, automatic.rider_derived_abilities, 'growth once');
  assert.deepEqual(withoutClock(mixed.rider_condition), withoutClock(automatic.rider_condition), 'condition once');
  assert.deepEqual(mixed.rider_training_scores, automatic.rider_training_scores, 'session scores once');
  assert.equal(mixed.training_rider_ticks.length, 10);
});

test('#6461 B loophole rider bought mid-day: the buyer running the date gives the rider no second development', async () => {
  const state = trainNowFixture();
  await pressWholeDate(state);
  const after = snapshot(state);
  // r1 is sold after the seller's whole-date press; the buyer settles its own date.
  state.riders.find((row) => row.id === 'r1').team_id = 'team-buyer';
  state.training_plans.push({ rider_id: 'r1', team_id: 'team-buyer', season_id: SEASON_ID, focus: 'sprint', intensity: 'hard' });
  for (const gameDay of TRAIN_NOW_DAYS) {
    await runDay(state, { teamId: 'team-buyer', gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING, eligibleRiderIds: ['r1'] });
  }
  assert.deepEqual(snapshot(state), after);
  assert.ok(state.training_rider_ticks.filter((row) => row.rider_id === 'r1').every((row) => row.team_id === TEAM_ID), 'receipts stay with the seller');
  // Control: without the seller's press the buyer's run does develop him (the test is not vacuous).
  const control = trainNowFixture();
  control.riders.find((row) => row.id === 'r1').team_id = 'team-buyer';
  for (const gameDay of TRAIN_NOW_DAYS) {
    await runDay(control, { teamId: 'team-buyer', gameDay, dateGameDays: TRAIN_NOW_DAYS, executedBy: 'manager', now: TRAIN_NOW_MORNING, eligibleRiderIds: ['r1'] });
  }
  assert.equal(control.training_rider_ticks.filter((row) => row.rider_id === 'r1' && row.team_id === 'team-buyer').length, 5);
});

// ── #3564 kurve B: kald-stedet ───────────────────────────────────────────────
// Syntetiske testparams (ikke kalibreringen, hard rule 17). Testen laaser kun
// koblingen: flag off eller manglende params = dagens model, on + params = kurven.
const CURVE_B_TEST_PARAMS = Object.freeze({
  rate: 10, levelExponent: 2, capExponent: 0.5,
  load: { fromAge: 16, fullAge: 24, floor: 0.5 },
  potentialCeiling: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
});

// #7390: `params` ligger i den lukkede tabel private_config (eneste kilde).
// `retiredEnv` saetter den fjernede Railway-variabel, saa testen kan vise at den ignoreres.
async function runCurveBDay({ flag = null, params = undefined, retiredEnv = undefined } = {}) {
  const state = seedState({
    abilities: [makeAbilityRow("r1", { ability_caps: Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 80])) })],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  if (flag != null) state.app_config = [{ key: "development_curve_b", value: flag }];
  if (params !== undefined) state.private_config = [{ key: "development_curve_b_params", value: params }];
  const prev = process.env.DEVELOPMENT_CURVE_B_PARAMS;
  if (retiredEnv === undefined) delete process.env.DEVELOPMENT_CURVE_B_PARAMS;
  else process.env.DEVELOPMENT_CURVE_B_PARAMS = retiredEnv;
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    await runTeamTrainingDay({
      supabase: createMockSupabase(state), teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER,
      executedBy: "manager", now: NOW,
    });
  } finally {
    console.warn = warn;
    if (prev === undefined) delete process.env.DEVELOPMENT_CURVE_B_PARAMS;
    else process.env.DEVELOPMENT_CURVE_B_PARAMS = prev;
  }
  const row = state.rider_derived_abilities.find((r) => r.rider_id === "r1");
  return { row: JSON.parse(JSON.stringify(row)), warnings };
}

test("#3564 kald-sted: flag off = dagens model, ogsaa med params i private_config", async () => {
  const today = await runCurveBDay();
  const offWithParams = await runCurveBDay({ flag: "off", params: CURVE_B_TEST_PARAMS });
  assert.deepEqual(offWithParams.row, today.row);
});

test("#3564 kald-sted: flag on uden params = dagens model + advarsel uden tal", async () => {
  const today = await runCurveBDay();
  const onNoParams = await runCurveBDay({ flag: "on" });
  assert.deepEqual(onNoParams.row, today.row);
  assert.ok(onNoParams.warnings.some((w) => w.includes("[curve-b]")), "advarsel i loggen");
  assert.ok(!onNoParams.warnings.some((w) => w.includes("levelExponent")), "advarslen viser aldrig params");
});

test("#3564 kald-sted: flag on + gyldige params sender kurven ind i tick'et", async () => {
  const today = await runCurveBDay();
  const curve = await runCurveBDay({ flag: "on", params: CURVE_B_TEST_PARAMS });
  assert.notDeepEqual(curve.row.ability_progress, today.row.ability_progress, "kurven aendrer fremdriften");
});

// ── #7382 blød overgang: motoren tager eet oejebliksbillede og stempler dagens dato ──
// Evnerne staar over det bloede loft (syntetiske params), saa overgangen kan ses.
const CURVE_B_IGNITED_KEY_7382 = "development_curve_b_ignited_at";
const CURVE_B_MEMBERS_7382 = "development_curve_b_transition_members";
const HIGH_7382 = () => ({ ...Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 85])), ability_caps: Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 80])) });
const MANAGER_TEAM_7382 = { id: TEAM_ID, user_id: "u1", is_ai: false, is_bank: false, is_test_account: false };
// fail: "stamp" (noeglens laesning), "members" (medlemslaesning) eller "snapshot" (taendingens atomare skrivning).
// Taendingens database-funktion efterlignes her: under laasen raekker + stempel, eller intet hvis stemplet staar der.
function igniteRpc7382(state, args, { configUpserts, touched }) {
  state[CURVE_B_MEMBERS_7382] ??= [];
  const existing = state.app_config.find((r) => r.key === CURVE_B_IGNITED_KEY_7382);
  if (existing) return { data: existing.value, error: null };
  const rows = args.p_members.filter((m) => state.riders.some((r) => r.id === m.rider_id)
    && !state[CURVE_B_MEMBERS_7382].some((x) => x.rider_id === m.rider_id && x.ignited_on === args.p_ignited_on));
  state[CURVE_B_MEMBERS_7382].push(...rows.map((m) => ({ rider_id: m.rider_id, ignited_on: args.p_ignited_on, abilities: m.abilities })));
  touched.push(`${CURVE_B_MEMBERS_7382}:upsert`);
  state.app_config.push({ key: CURVE_B_IGNITED_KEY_7382, value: args.p_ignited_on });
  configUpserts.push(CURVE_B_IGNITED_KEY_7382);
  return { data: args.p_ignited_on, error: null };
}
async function runCurveBDay7382({ flag, params, ignitedAt, members, conditionPerDate = false, fail = null, prep = null, runArgs = {}, now = NOW }) {
  const state = seedState({
    abilities: [makeAbilityRow("r1", HIGH_7382())],
    plans: [{ rider_id: "r1", team_id: TEAM_ID, season_id: SEASON_ID, focus: "vo2max", intensity: "hard" }],
  });
  state.app_config = [{ key: "development_curve_b", value: flag }];
  if (ignitedAt) state.app_config.push({ key: CURVE_B_IGNITED_KEY_7382, value: ignitedAt });
  if (members) state[CURVE_B_MEMBERS_7382] = members.map((m) => ({ ...m }));
  if (conditionPerDate) {
    seedRaceDayTick(state, { gameDay: 1 });
    state.app_config.push({ key: "training_condition_per_date", value: "on" });
  }
  // Holdet er et managerhold (seedRaceDayTick saetter sin egen holdraekke; felterne flettes ind).
  state.teams = [{ ...(state.teams?.find((t) => t.id === TEAM_ID) ?? {}), ...MANAGER_TEAM_7382 }];
  prep?.(state);
  const underlying = createMockSupabase(state);
  const configKeys = [];
  const configUpserts = [];
  const touched = [];
  const supabase = { ...underlying,
    async rpc(name, args) {
      if (name !== "ignite_development_curve_b_transition") return underlying.rpc(name, args);
      if (fail === "snapshot") return { data: null, error: { message: "billede nede" } };
      return igniteRpc7382(state, args, { configUpserts, touched });
    },
    from(table) {
    const b = underlying.from(table);
    if (table === CURVE_B_MEMBERS_7382) {
      touched.push(table);
      if (fail === "members") return { ...b, select: () => ({ eq: () => ({ in: async () => ({ data: null, error: { message: "members nede" } }) }) }) };
      return b;
    }
    if (table !== "app_config") return b;
    return { ...b,
      select(...a) {
        const s = b.select(...a);
        return { ...s, eq(col, val) {
          configKeys.push(val);
          if (fail === "stamp" && val === CURVE_B_IGNITED_KEY_7382) return { maybeSingle: async () => ({ data: null, error: { message: "stempel nede" } }) };
          return s.eq(col, val);
        } };
      },
      upsert(rows, o) { const keys = [rows].flat().map((r) => r.key); configKeys.push(...keys); configUpserts.push(...keys); return b.upsert(rows, o); },
    };
  } };
  // #7390: params kun i den lukkede tabel private_config.
  if (params !== undefined) state.private_config = [{ key: "development_curve_b_params", value: params }];
  const warn = console.warn;
  console.warn = () => {};
  let result = null;
  try {
    result = await runTeamTrainingDay({ supabase, teamId: TEAM_ID, seasonId: SEASON_ID, seasonNumber: SEASON_NUMBER, executedBy: "manager", now,
      ...(conditionPerDate ? { gameDay: 1, dateGameDays: [1, 2, 3, 4, 5], eligibleRiderIds: ["r1"] } : {}), ...runArgs });
  } finally {
    console.warn = warn;
  }
  const stamp = state.app_config.find((r) => r.key === CURVE_B_IGNITED_KEY_7382)?.value ?? null;
  const row = state.rider_derived_abilities.find((r) => r.rider_id === "r1");
  return { progress: JSON.parse(JSON.stringify(row.ability_progress)), stamp, configKeys, configUpserts, touched,
    members: state[CURVE_B_MEMBERS_7382] ?? null, report: result?.report ?? null };
}

test("#7382 kald-sted: kurve B aktiv stempler dagens dato og giver dag 0 max(kurve B, gammel) = den gamle models fremdrift", async () => {
  const first = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS });
  assert.equal(first.stamp, "2026-06-12", "dagens danske dato stemples");
  const old = await runCurveBDay7382({ flag: "off", params: CURVE_B_TEST_PARAMS });
  const full = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: "2026-05-01" });
  assert.equal(full.stamp, "2026-05-01", "et eksisterende stempel overskrives aldrig");
  assert.notDeepEqual(full.progress, first.progress, "kontrol: overgangen aendrer noget (testen er ikke tom)");
  assert.deepEqual(first.progress, old.progress, "dag 0 over loftet = den gamle models fremdrift (den er hurtigst her)");
});

test("#7382 kald-sted: en efterslaebs-koersel for en gammel dato stempler DAGENS dato, ikke tick-datoen", async () => {
  const backlog = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, runArgs: { tickDateOverride: "2026-06-09" } });
  assert.equal(backlog.stamp, "2026-06-12", "vinduet starter i dag, ikke paa efterslaebets dato");
  assert.ok(backlog.members.every((m) => m.ignited_on === "2026-06-12"));
  const old = await runCurveBDay7382({ flag: "off", params: CURVE_B_TEST_PARAMS, runArgs: { tickDateOverride: "2026-06-09" } });
  assert.deepEqual(backlog.progress, old.progress, "dato foer taendingen: vaegt 0");
});

test("#7382 kald-sted: flag off slaar ikke noeglen op, tager intet billede og stempler intet", async () => {
  const off = await runCurveBDay7382({ flag: "off", params: CURVE_B_TEST_PARAMS });
  assert.equal(off.stamp, null);
  assert.ok(!off.configKeys.includes(CURVE_B_IGNITED_KEY_7382), "intet opslag af noeglen");
  assert.ok(off.configKeys.includes("development_curve_b"), "kontrol: spionen ser app_config-opslag");
  assert.deepEqual(off.touched, []);
  assert.equal(off.members, null);
});

test("#7382 kald-sted: flag on uden gyldige params stempler intet (kurven koerer ikke)", async () => {
  const noParams = await runCurveBDay7382({ flag: "on" });
  assert.equal(noParams.stamp, null);
  assert.ok(!noParams.configKeys.includes(CURVE_B_IGNITED_KEY_7382));
  assert.deepEqual(noParams.touched, [], "intet opslag af medlemmerne");
});

test("#7382 kald-sted: oejebliksbilledet tages een gang: managerholdets ryttere, ikke AI-hold eller pensionerede", async () => {
  const otherTeams = (state) => {
    state.teams.push({ id: "team-ai", user_id: "u-ai", is_ai: true, is_bank: false, is_test_account: false });
    state.riders.push(makeRider({ id: "r-ai", team_id: "team-ai" }), makeRider({ id: "r-old", is_retired: true }), makeRider({ id: "r2", team_id: TEAM_ID }));
    state.rider_derived_abilities.push(makeAbilityRow("r-ai", HIGH_7382()), makeAbilityRow("r-old", HIGH_7382()), makeAbilityRow("r2", HIGH_7382()));
  };
  const first = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, prep: otherTeams });
  assert.deepEqual(first.members.map((m) => m.rider_id).sort(), ["r1", "r2"], "hele managerholdets trup, ogsaa uden tick i koerslen");
  assert.ok(first.members.every((m) => m.abilities.length > 0 && m.abilities.every((a) => VISIBLE_ABILITIES.includes(a))));
  assert.deepEqual(first.configUpserts, [CURVE_B_IGNITED_KEY_7382], "stemplet skrives en gang");
  assert.equal(first.touched.filter((t) => t.endsWith(":upsert")).length, 1, "billede og stempel i eet atomart kald");
  const again = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: "2026-06-12", members: first.members, prep: otherTeams });
  assert.ok(!again.touched.some((t) => t.endsWith(":upsert")), "stemplet staar der: intet nyt billede");
  assert.deepEqual(again.members, first.members);
});

test("#7382 kald-sted: inde i vinduet giver kun en raekke blandingen; en tilkommen rytter uden raekke faar kurve B", async () => {
  const full = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: "2026-05-01" });
  const old = await runCurveBDay7382({ flag: "off", params: CURVE_B_TEST_PARAMS });
  const day7 = { flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: "2026-06-05" };
  const newcomer = await runCurveBDay7382({ ...day7, members: [{ rider_id: "r-other", ignited_on: "2026-06-05", abilities: [...VISIBLE_ABILITIES] }] });
  assert.deepEqual(newcomer.progress, full.progress, "ingen raekke: kurve B hele vejen, ingen maaling senere");
  assert.equal(newcomer.members.length, 1, "intet maales inde i vinduet");
  const empty = await runCurveBDay7382({ ...day7, members: [{ rider_id: "r1", ignited_on: "2026-06-05", abilities: [] }] });
  assert.deepEqual(empty.progress, full.progress, "tom raekke (krydsede loftet senere): kurve B");
  const locked = await runCurveBDay7382({ ...day7, members: [{ rider_id: "r1", ignited_on: "2026-06-05", abilities: [...VISIBLE_ABILITIES] }] });
  assert.notDeepEqual(locked.progress, full.progress, "med raekken: blandingen");
  assert.notDeepEqual(locked.progress, old.progress, "dag 7: ikke laengere den gamle models fulde fart");
  for (const r of [newcomer, empty, locked]) {
    assert.deepEqual(r.configUpserts, [], "noeglen staar der: intet stempel-upsert");
    assert.ok(!r.touched.some((t) => t.endsWith(":upsert")), "intet billede");
  }
});

test("#7382 kald-sted: efter vinduet hverken stempel-skrivning eller medlemsopslag", async () => {
  const after = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: "2026-05-01" });
  assert.deepEqual(after.configUpserts, []);
  assert.deepEqual(after.touched, []);
});

test("#7382 kald-sted: en skadet rytter kommer med i billedet og faar overgangen senere i vinduet", async () => {
  const injured = (state) => { state.rider_condition = [makeCondition("r1", { injured_until: "2026-06-13" })]; };
  const day0 = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, prep: injured });
  assert.deepEqual(day0.report.riders[0].gains, {}, "kontrol: ingen gevinst paa taendingsdagen");
  assert.equal(day0.members?.length, 1, "rytteren er med alligevel");
  const later = { flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: day0.stamp, now: new Date("2026-06-19T10:00:00+02:00") };
  const withRow = await runCurveBDay7382({ ...later, members: day0.members });
  const fullLater = await runCurveBDay7382({ ...later, ignitedAt: "2026-05-01" });
  assert.notDeepEqual(withRow.progress, fullLater.progress, "med raekken: overgangen senere i vinduet");
});

// Fejl i billedet: intet stempel, saa naeste koersel proever igen. Mutationsvagt: motoren skal
// sende strict: conditionPerDate videre til stempel, billede og medlemslaesning.
for (const [fail, ignitedAt, message] of [
  ["stamp", undefined, /stempel nede/],
  ["snapshot", undefined, /billede nede/],
  ["members", "2026-06-05", /members nede/],
]) {
  test(`#7382 kald-sted: ${fail}-fejl kaster paa dato-stien (strict), men ikke paa den gamle sti`, async () => {
    const args = { flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt, fail };
    await assert.rejects(runCurveBDay7382({ ...args, conditionPerDate: true }), message);
    const loose = await runCurveBDay7382(args);
    assert.ok(loose.progress, "uden strict koerer dagen videre (kurve B fuldt)");
    if (!ignitedAt) assert.equal(loose.stamp, null, "intet stempel uden et helt billede");
  });
}

test("#7382 kald-sted: et fejlet billede efterlader intet stempel, og naeste koersel tager det", async () => {
  const failed = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, fail: "snapshot" });
  const full = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS, ignitedAt: "2026-05-01" });
  assert.equal(failed.stamp, null);
  assert.deepEqual(failed.configUpserts, [], "stemplet skrives aldrig efter et fejlet billede");
  assert.deepEqual(failed.progress, full.progress, "koerslen faar kurve B fuldt");
  const retry = await runCurveBDay7382({ flag: "on", params: CURVE_B_TEST_PARAMS });
  assert.equal(retry.stamp, "2026-06-12");
  assert.equal(retry.members.length, 1);
});

test("#7390 kald-sted: den fjernede Railway-variabel taender aldrig kurven; kun private_config goer", async () => {
  const today = await runCurveBDay();
  const fromTable = await runCurveBDay({ flag: "on", params: CURVE_B_TEST_PARAMS });
  const envOnly = await runCurveBDay({ flag: "on", retiredEnv: JSON.stringify(CURVE_B_TEST_PARAMS) });
  assert.notDeepEqual(fromTable.row.ability_progress, today.row.ability_progress, "kurven aendrer fremdriften");
  const fellBack = (w) => w.includes("[curve-b]") && w.includes("development_curve_b_params") && w.includes("dagens model");
  assert.ok(!fromTable.warnings.some(fellBack), "ingen fald-tilbage-advarsel naar tabellen bruges");
  assert.deepEqual(envOnly.row, today.row, "variablen alene = dagens model");
  assert.ok(envOnly.warnings.some(fellBack), "faldet til dagens model logges, aldrig tavst");
});

test("#7390 kald-sted: flag off med params i private_config = dagens model", async () => {
  const today = await runCurveBDay();
  const off = await runCurveBDay({ flag: "off", params: CURVE_B_TEST_PARAMS });
  assert.deepEqual(off.row, today.row);
});

// ── #7489: rytter frigivet mens aftentræningen kører ──────────────────────────
// Sweepen kalder motoren én gang pr. løbsdag med sweepens start-tid som `now`.
// En frigivelse midt i sweepen skal ikke give en karantæne-alarm.
const DATE_DAYS_7489 = [1, 2, 3, 4, 5];
function seedReleaseDate7489() {
  const state = seedState({
    riders: [makeRider({ id: "r1" }), makeRider({ id: "r2" })],
    abilities: [makeAbilityRow("r1"), makeAbilityRow("r2")],
    conditions: [makeCondition("r1"), makeCondition("r2")],
  });
  seedRaceDayTick(state, { gameDay: 1 });
  state.app_config.push({ key: "training_condition_per_date", value: "on" });
  return state;
}
async function runDate7489(state, gameDay, opts = {}) {
  const supabase = createMockSupabase(state, opts);
  const calls = [];
  const rpc = supabase.rpc.bind(supabase);
  supabase.rpc = (name, args) => { calls.push({ name, args }); return rpc(name, args); };
  const result = await runDay(state, { supabase, gameDay, executedBy: "assistant", dateGameDays: DATE_DAYS_7489 });
  return { result, calls };
}
const ticksOf7489 = (state, riderId) => (state.training_rider_ticks ?? []).filter((row) => row.rider_id === riderId).map((row) => row.game_day);
const release7489 = (state, riderId) => { state.riders.find((row) => row.id === riderId).team_id = null; };

test("#7489: rytter frigivet mellem dato-åbning og tjek → ingen karantæne, ingen needs_reconciliation", async () => {
  const state = seedReleaseDate7489();
  for (const day of [1, 2]) await runDate7489(state, day);
  release7489(state, "r2");
  const calls = [];
  for (const day of [3, 4, 5]) calls.push(...(await runDate7489(state, day)).calls);

  assert.ok(!calls.some((c) => c.name === "quarantine_training_date_riders"), "ingen karantæne-alarm");
  const departs = calls.filter((c) => c.name === "depart_training_date_riders");
  assert.equal(departs.length, 1, "frigivet én gang, derefter står han i datoens udtagne liste");
  assert.deepEqual(departs[0].args.p_rider_ids, ["r2"]);
  const work = state.training_date_work[0];
  assert.notEqual(work.status, "needs_reconciliation");
  assert.deepEqual(work.quarantined_rider_ids, ["r2"], "datoens ejerskabs-semantik er uændret (#6504)");
  assert.deepEqual(work.departure_evidence.map((e) => e.rider_id), ["r2"]);
  assert.deepEqual(ticksOf7489(state, "r2"), [1, 2], "den frigivne rytter får ingen træning efter frigivelsen");
  assert.deepEqual(ticksOf7489(state, "r1"), DATE_DAYS_7489, "holdkammeraten træner hele datoen");
});

test("#7489: truppen genlæses efter registreringen, så en frigivelse lige før tjekket ses", async () => {
  const state = seedReleaseDate7489();
  const { calls } = await runDate7489(state, 1, { afterRegister: (s) => release7489(s, "r2") });
  assert.deepEqual(state.training_date_work[0].expected_rider_ids, ["r1", "r2"], "datoen åbnede med begge");
  assert.deepEqual(calls.find((c) => c.name === "depart_training_date_riders")?.args.p_rider_ids, ["r2"]);
  assert.ok(!calls.some((c) => c.name === "quarantine_training_date_riders"));
  assert.deepEqual(ticksOf7489(state, "r2"), [], "ingen træning på en forældet trup-læsning");
  assert.deepEqual(ticksOf7489(state, "r1"), [1]);
});

test("#7489: reelt usikker rytter (mangler åbnings-tilstand) karantænesættes som før", async () => {
  const state = seedReleaseDate7489();
  state.rider_condition = state.rider_condition.filter((row) => row.rider_id !== "r2");
  const { calls } = await runDate7489(state, 1);
  const quarantine = calls.filter((c) => c.name === "quarantine_training_date_riders");
  assert.equal(quarantine.length, 1);
  assert.deepEqual(quarantine[0].args.p_rider_ids, ["r2"]);
  assert.equal(quarantine[0].args.p_reason, "unsafe_roster_or_missing_opening");
  assert.ok(!calls.some((c) => c.name === "depart_training_date_riders"), "en rytter på holdet frigives ikke");
  assert.equal(state.training_date_work[0].status, "needs_reconciliation", "alarmen bevares");
});

test("#7489: frigivet rytter på et testhold bevarer alarmen (#6504-kontrakten)", async () => {
  const state = seedReleaseDate7489();
  state.teams[0].is_test_account = true;
  await runDate7489(state, 1);
  release7489(state, "r2");
  const { calls } = await runDate7489(state, 2);
  assert.ok(!calls.some((c) => c.name === "depart_training_date_riders"));
  assert.deepEqual(calls.find((c) => c.name === "quarantine_training_date_riders")?.args.p_rider_ids, ["r2"]);
  assert.equal(state.training_date_work[0].status, "needs_reconciliation");
});

test("#7489: afviser RPC'en frigivelsen (server-side tjek), karantænesættes rytteren som før", async () => {
  const state = seedReleaseDate7489();
  await runDate7489(state, 1);
  release7489(state, "r2");
  const { calls } = await runDate7489(state, 2, { departRefuses: true });
  assert.deepEqual(calls.find((c) => c.name === "depart_training_date_riders")?.args.p_rider_ids, ["r2"]);
  assert.deepEqual(calls.find((c) => c.name === "quarantine_training_date_riders")?.args.p_rider_ids, ["r2"]);
  assert.deepEqual(ticksOf7489(state, "r2"), [1]);
});

test("#7489: mangler depart-RPC'en (deploy-vindue), karantænesættes som før og holdkammeraten træner", async () => {
  const state = seedReleaseDate7489();
  await runDate7489(state, 1);
  release7489(state, "r2");
  const { calls } = await runDate7489(state, 2, { departMissing: true });
  assert.deepEqual(calls.find((c) => c.name === "quarantine_training_date_riders")?.args.p_rider_ids, ["r2"]);
  assert.deepEqual(ticksOf7489(state, "r1"), [1, 2]);
  assert.deepEqual(ticksOf7489(state, "r2"), [1]);
});

test('#9031 queues a rejected race-slot commit for ops while leaving the team retryable', async () => {
  const state = seedState();
  seedRaceDayTick(state, {gameDay:1});
  state.app_config.push({key:'training_condition_per_date',value:'on'});
  const supabase = createMockSupabase(state);
  const rpc = supabase.rpc.bind(supabase);
  const alarms = [];
  let reason = 'training_race_slot_reserved: rider r1';
  supabase.rpc = async (name, args) => {
    if (name === 'enqueue_training_race_slot_alarm') {
      alarms.push(args);
      return {data:null,error:null};
    }
    if (name === 'try_commit_training_date_tick') {
      return {data:null,error:{code:reason.startsWith('training_') ? '23514' : '55P03',message:reason}};
    }
    return rpc(name,args);
  };
  const args = {gameDay:1,dateGameDays:[1,2,3,4,5],supabase};
  await assert.rejects(runDay(state,args), {code:'training_reservation_held'});
  assert.equal(alarms.length,1);
  assert.equal(alarms[0].p_team_id,TEAM_ID);
  assert.equal(alarms[0].p_game_day,1);
  assert.equal(state.training_day_runs.length,0);
  reason = 'selection_save_busy: race day 1 is settling';
  await assert.rejects(runDay(state,args), {code:'training_reservation_held'});
  assert.equal(alarms.length,1,'ordinary lock contention does not ping the owner');
});
