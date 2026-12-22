import test from "node:test";
import assert from "node:assert/strict";
import { SALARY_RATE_PRODUCTION } from "./economyConstants.js";

import { promote, demote, moveRider, demoteSalary, resolveDemoteSalary, hasCompleteContract, handleMoveSquadRequest, moveSquadErrorStatus } from "./academyTransfer.js";
import { computeFrozenSalary, computeContractEndSeason, CONTRACT } from "./contractSeed.js";
import { ACADEMY } from "./academyFlag.ts";
import { SQUAD_CAPS, SQUAD_MAX_AGE } from "./squads.js";

const CONTRACT_NOTICE_NOW = new Date("2026-10-26T12:00:00Z");

// ─── Mock-supabase ─────────────────────────────────────────────────────────────
// promote bruger: riders (maybeSingle load + update), academy_graduation
// (maybeSingle load + update), getMarketState (injiceret). demote bruger: riders
// (maybeSingle load), rpc("demote_rider_to_academy"). notify injiceres som spy.

// #3620: mocken PROJEKTERER fixturen ned til de kolonner kalderen faktisk
// SELECT'er — som PostgREST gør. Før returnerede den hele fixturen uanset
// kolonne-liste, og DERFOR kunne #2881-regressionstesten stå grøn i et helt år
// mens produktionens SELECT manglede contract_end_season: testen fodrede
// contractOnAcquirePatch et felt som prod aldrig hentede. En mock der ignorerer
// kolonne-listen kan ikke bevise en SELECT-kontrakt — den beviser kun logikken
// oven på et objekt ingen rute nogensinde bygger.
// En kolonne der er SELECT'et men mangler i fixturen bliver `null` (= NULL i DB),
// ikke `undefined` — det er forskellen guarden i contractOnAcquirePatch lever af.
function projectSelect(row, columns) {
  if (!row) return row;
  const wanted = String(columns ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  if (wanted.length === 0 || wanted.includes("*")) return row;
  const out = {};
  for (const col of wanted) out[col] = col in row ? row[col] : null;
  return out;
}

function makeSupabase(cfg = {}) {
  const rec = { riderUpdates: [], gradUpdates: [], gradSelects: [], rpcCalls: [], riderSelects: [], squadCounts: [], auctionFilters: [] };
  const supabase = {
    from(table) {
      if (table === "riders") {
        return {
          // #5432: demote() tæller IKKE længere selv (RPC'en tæller under låsen).
          // Head+count-grenen bliver stående som vagt: rec.squadCounts SKAL
          // forblive tom, så en genindført JS-tælling uden for låsen fanges af
          // testen "ingen JS-tælling" nedenfor.
          select(columns, opts) {
            rec.riderSelects.push(columns);
            const filters = [];
            const api = {
              eq(col, val) { filters.push([col, val]); return api; },
              maybeSingle() {
                return Promise.resolve({
                  data: cfg.riderError ? null : projectSelect(cfg.rider ?? null, columns),
                  error: cfg.riderError ?? null,
                });
              },
              then(resolve, reject) {
                if (!opts?.head) return Promise.reject(new Error("uventet await paa riders.select uden head")).then(resolve, reject);
                const squad = filters.find(([col]) => col === "squad")?.[1];
                rec.squadCounts.push({ filters: [...filters] });
                return Promise.resolve({
                  count: cfg.squadCounts?.[squad] ?? 0,
                  error: cfg.squadCountError ?? null,
                }).then(resolve, reject);
              },
            };
            return api;
          },
          update(payload) {
            // Kædbar builder: promote() skriver .eq(id); resultatet afgives
            // først når der awaites.
            const builder = {
              eq() { return builder; },
              then(resolve, reject) {
                rec.riderUpdates.push(payload);
                return Promise.resolve({ error: cfg.riderUpdateError ?? null }).then(resolve, reject);
              },
            };
            return builder;
          },
        };
      }
      if (table === "academy_graduation") {
        // #4484: opslaget scoper nu på status='pending' + order/limit, og
        // opdateringen rammer ÉN række på dens id (før: team_id+rider_id, som
        // ville stemple begge sæsoners rækker for en rytter med akademi-ophold
        // over to sæsoner). gradSelects bevarer filter-sporet så testene kan
        // låse scopet fast.
        const rows = cfg.gradRows ?? (cfg.gradRow ? [cfg.gradRow] : []);
        return {
          select() {
            const filters = [];
            let desc = false, cap = Infinity;
            const api = {
              eq(col, val) { rec.gradSelects.push([col, val]); filters.push([col, val]); return api; },
              order(col, opts) { desc = opts?.ascending === false; return api; },
              limit(n) { cap = n; return api; },
              maybeSingle() {
                let matched = rows.filter((r) => filters.every(([col, val]) => !(col in r) || r[col] === val));
                if (desc) matched = [...matched].reverse();
                matched = matched.slice(0, cap);
                if (matched.length > 1) {
                  return Promise.resolve({ data: null, error: { code: "PGRST116", message: "multiple rows returned" } });
                }
                return Promise.resolve({ data: matched[0] ?? null, error: null });
              },
            };
            return api;
          },
          update(payload) {
            return {
              eq(col, val) { rec.gradUpdates.push({ ...payload, __eq: [col, val] }); return Promise.resolve({ error: null }); },
            };
          },
        };
      }
      if (table === "auctions") {
        // #5432: moveRider slår en aktiv auktion op (rider_id + status IN active/extended).
        const api = {
          select() { return api; },
          eq(col, val) { rec.auctionFilters.push([col, val]); return api; },
          in(col, vals) { rec.auctionFilters.push([col, vals]); return api; },
          limit() { return Promise.resolve({ data: cfg.activeAuctions ?? [], error: null }); },
        };
        return api;
      }
      if (table === "race_entries") {
        // #3805: demote() slår countOngoingRaceEntries op EFTER selve RPC'en —
        // default [] (racesOngoing=0), overstyr via cfg.raceEntries i tests der
        // skal dække den igangværende-løb-sag.
        return {
          select() {
            const api = {
              eq() { return api; },
              gt() { return api; },
              then(resolve, reject) {
                return Promise.resolve({ data: cfg.raceEntries ?? [], error: null }).then(resolve, reject);
              },
            };
            return api;
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc(fn, args) {
      rec.rpcCalls.push({ fn, args });
      const data = cfg.rpcResults && fn in cfg.rpcResults ? cfg.rpcResults[fn] : (cfg.rpcResult ?? null);
      return Promise.resolve({ data, error: cfg.rpcError ?? null });
    },
  };
  return { supabase, rec };
}

function spyNotify() {
  const calls = [];
  const fn = async (payload) => { calls.push(payload); return { delivered: true }; };
  fn.calls = calls;
  return fn;
}

const ACADEMY_RIDER = {
  id: "r1", team_id: "t1", firstname: "Up", lastname: "Coming",
  is_academy: true, base_value: 100000, prize_earnings_bonus: 0, salary: 670,
};
// #2881: akademi-rytter uden nogen kontrakt endnu (salary == null) — skal
// stadig få en frisk standard-kontrakt ved promote.
const CONTRACTLESS_ACADEMY_RIDER = {
  id: "r3", team_id: "t1", firstname: "Fresh", lastname: "Intake",
  is_academy: true, base_value: 50000, prize_earnings_bonus: 0,
  current_production_value: 20_000, salary: null,
};
// #2881: akademi-rytter der bærer en OVERLEVET senior-kontrakt (fx fra før et
// akademi-ophold, sæson 1 med 3 sæsoners restløbetid) — promote må IKKE røre
// disse felter.
const ACADEMY_RIDER_WITH_SURVIVING_CONTRACT = {
  id: "r4", team_id: "t1", firstname: "Old", lastname: "Contract",
  is_academy: true, base_value: 200000, prize_earnings_bonus: 0,
  current_production_value: 80_000, salary: 12_000,
  contract_length: 3, contract_end_season: 3,
};
const SENIOR_U23 = {
  id: "r2", team_id: "t1", firstname: "Young", lastname: "Senior",
  is_academy: false, current_production_value: 50_000, birthdate: "2005-06-15", salary: 3350,
};
// #3620: U23-senior manageren har FORLÆNGET (udløb sæson 5, aktiv sæson 2) —
// præcis den rytter spillerne rapporterede kom ud af akademiet med udløb i
// sæson 4. Demote må ikke røre termen.
const SENIOR_U23_WITH_EXTENDED_CONTRACT = {
  id: "r5", team_id: "t1", firstname: "Extended", lastname: "Senior",
  is_academy: false, current_production_value: 50_000, birthdate: "2005-06-15",
  salary: 9_000, contract_length: 3, contract_end_season: 5,
};

// ─── demoteSalary helper ──────────────────────────────────────────────────────
// #2594: demoteSalary er nu en ren delegation til computeFrozenSalary —
// current_production_value × den globale sats (ikke længere ACADEMY.SALARY_RATE
// × base_value).

test("demoteSalary: computeFrozenSalary-delegation (current_production_value × den globale sats, gulvet på 1)", () => {
  assert.equal(demoteSalary({ current_production_value: 50_000 }), Math.round(50_000 * SALARY_RATE_PRODUCTION));
  assert.equal(demoteSalary({ current_production_value: null }), Math.max(1, Math.round(1000 * SALARY_RATE_PRODUCTION))); // fallback 1000
  assert.equal(demoteSalary({ current_production_value: 1 }), 1, "round(1 × satsen)=0 → gulvet til 1");
});

// ─── promote ──────────────────────────────────────────────────────────────────

test("promote: is_academy=false + kontraktløs rytter (salary==null) får standard-kontrakt; notify", async () => {
  const { supabase, rec } = makeSupabase({ rider: CONTRACTLESS_ACADEMY_RIDER, gradRow: null });
  const notify = spyNotify();
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, division: 3 });
  const res = await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r3", seasonNumber: 1, getMarketState, notify });

  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.equal(rec.riderUpdates[0].salary, computeFrozenSalary({ ...CONTRACTLESS_ACADEMY_RIDER, division: 3 }));
  assert.equal(rec.riderUpdates[0].contract_length, CONTRACT.DEFAULT_ACQUIRE_LENGTH);
  assert.equal(rec.riderUpdates[0].contract_end_season, computeContractEndSeason(1, CONTRACT.DEFAULT_ACQUIRE_LENGTH));
  assert.equal(notify.calls.length, 1);
  assert.equal(notify.calls[0].type, "academy_promoted");
  assert.equal(res.salary, computeFrozenSalary({ ...CONTRACTLESS_ACADEMY_RIDER, division: 3 }));
});

// #2881 regression: promote() overskrev UBETINGET en eksisterende kontrakt
// (3 resterende sæsoner → 2, ny løn) — brød #1309-invarianten ("eksisterende
// kontrakt arves uændret — regenerér ALDRIG"). Låser fast at en akademi-rytter
// der allerede har kontraktfelter (overlevet fra før akademi-opholdet) IKKE
// får sin løn/længde/udløbssæson rørt ved promote — kun is_academy flipper.
test("promote: #2881 — eksisterende kontrakt (3 sæsoner) overlever UÆNDRET, kun is_academy flipper", async () => {
  const { supabase, rec } = makeSupabase({ rider: ACADEMY_RIDER_WITH_SURVIVING_CONTRACT, gradRow: null });
  const notify = spyNotify();
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, division: 2 });
  const res = await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r4", seasonNumber: 1, getMarketState, notify });

  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates.length, 1);
  // #4619: squad skrives sammen med is_academy (is_academy er afledt af squad).
  assert.deepEqual(rec.riderUpdates[0], { squad: "senior", is_academy: false }, "salary/contract_length/contract_end_season slet ikke i patchen");
  assert.equal(res.salary, ACADEMY_RIDER_WITH_SURVIVING_CONTRACT.salary, "returneret løn = den overlevede kontraktløn, ikke en ny beregning");
});

// #3620 regression: #2881-testen ovenfor stod grøn mens prod var i stykker, fordi
// mocken ignorerede kolonne-listen. Nu projekteres fixturen, så testen ovenfor
// KUN kan passere hvis SELECTen faktisk henter contract_end_season. Denne test
// låser kolonne-kontrakten eksplicit fast, så et fremtidigt trim af listen fejler
// med en læsbar besked i stedet for som en tavs kontrakt-regenerering i prod.
test("promote: #3620 — SELECTen henter kontrakt-kolonnerne (ellers regenererer guarden i blinde)", async () => {
  const { supabase, rec } = makeSupabase({ rider: ACADEMY_RIDER_WITH_SURVIVING_CONTRACT, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, division: 2 });
  await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r4", seasonNumber: 2, getMarketState, notify: spyNotify() });

  assert.equal(rec.riderSelects.length, 1);
  assert.match(rec.riderSelects[0], /\bcontract_end_season\b/);
  assert.match(rec.riderSelects[0], /\bcontract_length\b/);
  assert.match(rec.riderSelects[0], /\bsalary\b/);
});

test("promote: resolver pending academy_graduation-row til 'promoted'", async () => {
  const { supabase, rec } = makeSupabase({ rider: ACADEMY_RIDER, gradRow: { id: "g1", status: "pending" } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() });
  assert.equal(rec.gradUpdates.length, 1, "pending grad-row blev resolved");
  assert.equal(rec.gradUpdates[0].status, "promoted");
  assert.ok(rec.gradUpdates[0].resolved_at, "resolved_at sat");
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g1"], "#4484: opdaterer på række-id, ikke team_id+rider_id");
});

// #4484: en rytter med akademi-ophold over to sæsoner har to grad-rækker
// (UNIQUE(rider_id, season_id)). Før scopede opslaget kun på team_id+rider_id →
// PostgREST svarede med fejl + data=null → promote sprang oprydningen stille
// over og efterlod en pending række som sweepet siden hen låste sig fast på.
test("promote: #4484 — to grad-rækker over to sæsoner → kun den pending resolves", async () => {
  const { supabase, rec } = makeSupabase({
    rider: ACADEMY_RIDER,
    gradRows: [
      { id: "g-s2", team_id: "t1", rider_id: "r1", status: "sold", created_at: "2026-07-26T19:30:44Z" },
      { id: "g-s3", team_id: "t1", rider_id: "r1", status: "pending", created_at: "2026-08-23T18:32:01Z" },
    ],
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(rec.gradUpdates.length, 1, "kun ÉN række rørt");
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g-s3"], "den pending række fra i år");
});

test("promote: ingen grad-row → ingen grad-update (men promote lykkes)", async () => {
  const { supabase, rec } = makeSupabase({ rider: ACADEMY_RIDER, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const res = await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.equal(rec.gradUpdates.length, 0);
});

// #5903: POST /api/academy/promote kalder promote() direkte (uden om moveRider),
// så promote() selv skal rydde rytterens kommende U23-/juniorløb.
test("#5903 promote: rydder entries i kommende ungdomsløb efter trup-skiftet", async () => {
  const { supabase, rec } = makeSupabase({ rider: ACADEMY_RIDER, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const calls = [];
  const clearEntriesOutsideSquad = async (_sb, args) => {
    calls.push({ ...args, riderUpdatesSoFar: rec.riderUpdates.length });
    return { cleared: 2 };
  };
  const res = await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify(), clearEntriesOutsideSquad });
  assert.deepEqual(calls, [{ riderId: "r1", squad: "senior", label: "academy_promote", riderUpdatesSoFar: 1 }], "oprydning EFTER squad='senior' er skrevet");
  assert.equal(res.offSquadEntriesCleared, 2);
});

test("#5903 promote: standard-oprydningen sletter rytterens entry i et kommende U23-løb", async () => {
  const deletes = [];
  const { supabase } = makeSupabase({
    rider: ACADEMY_RIDER, gradRow: null,
    raceEntries: [
      { race_id: "race-u23", races: { squad: "u23", status: "scheduled", stages_completed: 0 } },
      { race_id: "race-senior", races: { squad: "senior", status: "scheduled", stages_completed: 0 } },
    ],
  });
  const from = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const api = from(table);
    if (table !== "race_entries") return api;
    return {
      ...api,
      delete() {
        const del = { filters: [] };
        deletes.push(del);
        const chain = {
          eq(col, val) { del.filters.push(["eq", col, val]); return chain; },
          in(col, vals) { del.filters.push(["in", col, vals]); return Promise.resolve({ error: null }); },
        };
        return chain;
      },
    };
  };
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const res = await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() });
  assert.equal(deletes.length, 1);
  assert.deepEqual(deletes[0].filters, [["eq", "rider_id", "r1"], ["in", "race_id", ["race-u23"]]]);
  assert.equal(res.offSquadEntriesCleared, 1);
});

test("#5903 promote: fejl i oprydningen gør ikke en gennemført promovering til en fejl", async () => {
  const { supabase } = makeSupabase({ rider: ACADEMY_RIDER, gradRow: null });
  supabase.from = ((from) => (table) => {
    if (table === "race_entries") return { select() { return { eq() { return Promise.resolve({ data: null, error: { message: "boom" } }); } }; } };
    return from(table);
  })(supabase.from.bind(supabase));
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const origErr = console.error;
  console.error = () => {};
  try {
    const res = await promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() });
    assert.equal(res.action, "promoted");
    assert.equal(res.offSquadEntriesCleared, undefined);
  } finally {
    console.error = origErr;
  }
});

test("#5903 moveRider → senior: promote() rydder ikke selv (moveRider rydder én gang)", async () => {
  const { supabase } = makeSupabase({
    rider: JUNIOR_ACADEMY, gradRow: null,
    raceEntries: [{ race_id: "race-jr", races: { squad: "junior", status: "scheduled", stages_completed: 0 } }],
  });
  const tables = [];
  const from = supabase.from.bind(supabase);
  supabase.from = (table) => { tables.push(table); return from(table); };
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const calls = [];
  await moveRider(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "j1", targetSquad: "senior", seasonNumber: 2, getMarketState,
    notify: spyNotify(), ridersInActiveStageRace: noStageRace,
    clearEntriesOutsideSquad: async (_sb, args) => { calls.push(args); return { cleared: 0 }; },
  });
  assert.equal(calls.length, 1);
  assert.ok(!tables.includes("race_entries"), "promote() må ikke scanne race_entries når moveRider ejer oprydningen");
});

test("promote: pending departures never open a place in a full senior squad", async () => {
  const { supabase } = makeSupabase({ rider: ACADEMY_RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, rider_count: 31, future_count: 29 });
  await assert.rejects(
    () => promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() }),
    /squad_cap_violation/,
  );
});

test("promote: afviser ukendt rytter (rider_not_found)", async () => {
  const { supabase } = makeSupabase({ rider: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 5 });
  await assert.rejects(
    () => promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "rX", seasonNumber: 1, getMarketState, notify: spyNotify() }),
    /rider_not_found/,
  );
});

test("promote: afviser rytter på andet hold (not_owned)", async () => {
  const { supabase } = makeSupabase({ rider: { ...ACADEMY_RIDER, team_id: "OTHER" } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 5 });
  await assert.rejects(
    () => promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() }),
    /not_owned/,
  );
});

test("promote: afviser senior-rytter (not_academy)", async () => {
  const { supabase } = makeSupabase({ rider: { ...ACADEMY_RIDER, is_academy: false } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 5 });
  await assert.rejects(
    () => promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() }),
    /not_academy/,
  );
});

test("promote: kaster ved rider-update-fejl", async () => {
  const { supabase } = makeSupabase({ rider: ACADEMY_RIDER, riderUpdateError: { message: "boom" } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 5 });
  await assert.rejects(
    () => promote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() }),
    /boom/,
  );
});

// ─── demote ──────────────────────────────────────────────────────────────────

test("demote: kalder RPC med korrekt løn + sæson-år + kontrakt; notify; returnerer racesCleared", async () => {
  // #3989: satsen er global, så lønnen er 50_000 × SALARY_RATE_PRODUCTION.
  const expectedSalary = demoteSalary({ current_production_value: 50_000, division: 3 });
  const { supabase, rec } = makeSupabase({
    rider: SENIOR_U23,
    rpcResult: { ok: true, new_salary: expectedSalary, rows_deleted: 3 },
  });
  const notify = spyNotify();
  // seasonNumber 1 → p_season_start_year = 2026 + 0 = 2026
  const res = await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 1, notify });

  assert.equal(rec.rpcCalls.length, 1);
  assert.equal(rec.rpcCalls[0].fn, "demote_rider_to_academy");
  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_team_id, "t1");
  assert.equal(a.p_rider_id, "r2");
  assert.equal(a.p_new_salary, expectedSalary);
  assert.equal(a.p_season_start_year, 2026);
  assert.equal(a.p_contract_length, ACADEMY.CONTRACT_LENGTH);
  assert.equal(a.p_contract_end, computeContractEndSeason(1, ACADEMY.CONTRACT_LENGTH));

  assert.equal(res.action, "demoted");
  assert.equal(res.riderId, "r2");
  assert.equal(res.newSalary, expectedSalary);
  assert.equal(res.racesCleared, 3);
  assert.equal(res.racesOngoing, 0, "ingen igangværende løb konfigureret i denne fixture");
  assert.equal(notify.calls.length, 1);
  assert.equal(notify.calls[0].type, "academy_demoted");
});

// #3805 regression: rytteren rapporterede faldt ud af et IGANGVÆRENDE løb
// (races.status='scheduled' AND stages_completed>0) mens dialogen kun talte
// "kommende løb ryddet" (0, fordi RPC'en bevidst ikke rører igangværende
// entries). demote() skal nu selv rapportere racesOngoing > 0 for netop denne
// sag, så kalderen (notification/UI) aldrig kan gentage underrapporteringen.
test("demote: #3805 — racesOngoing tæller igangværende løb (entries IKKE slettet af RPC'en)", async () => {
  const { supabase } = makeSupabase({
    rider: SENIOR_U23,
    rpcResult: { ok: true, new_salary: 7_405, rows_deleted: 0 }, // ingen fremtidige løb ryddet
    raceEntries: [
      { race_id: "race-ongoing-1", races: { status: "scheduled", stages_completed: 2 } },
    ],
  });
  const res = await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 1, notify: spyNotify() });

  assert.equal(res.racesCleared, 0, "RPC'en rørte ingen fremtidige entries");
  assert.equal(res.racesOngoing, 1, "rytteren falder alligevel ud af det igangværende løb");
});

// ─── #3784 regression: preview (dialog) og udførelse må ALDRIG kunne divergere ──
//
// Root cause (verificeret i backend/routes/api.js's nye GET
// /riders/:id/academy-demote-quote): dialogen brugte tidligere en frontend-
// JS-kopi af løn-formlen (marketValues.projectYouthSalary) fodret med
// rytter-objektet fra siden der åbnede dialogen. RiderStatsPage.jsx's SELECT
// hentede ALDRIG current_production_value, så formlen faldt tilbage til
// BASE_VALUE_FALLBACK (1000) og viste 1000×satsen — mens
// selve flyttet (demote() → demoteSalary(), denne fil) regnede på rytterens
// FAKTISKE current_production_value og landede på 5.191 (rapporteret i #3784).
// Fixet fjerner den frontend-JS-kopi: quote-routen kalder NU demoteSalary()
// direkte, samme funktion som demote() selv bruger. Denne test låser at de to
// altid regner det SAMME for samme input — og dokumenterer eksplicit hvor galt
// det gik med den gamle (manglende-data) formel.
test("demote: #3784 — demoteSalary() (bruges af BÅDE quote-preview og selve demote()) giver samme tal for samme rytter-data", () => {
  // Beløbet i #3784 (5.191) hørte til den daværende per-division-sats. Testen
  // låser INVARIANTEN, ikke det historiske tal: preview og udførelse skal regne
  // det samme, og resultatet skal komme fra rytterens faktiske produktion.
  const rider = { current_production_value: 16_032 };
  const previewSalary = demoteSalary(rider); // det quote-routen nu viser i dialogen
  const executedSalary = demoteSalary(rider); // det demote() rent faktisk skriver til DB'en
  assert.equal(previewSalary, executedSalary, "preview og udførelse SKAL bruge samme funktion/input");
  assert.equal(executedSalary, Math.round(16_032 * SALARY_RATE_PRODUCTION));
});

test("demote: #3784 — den GAMLE frontend-formel (manglende current_production_value) reproducerer den rapporterede bug (324 ≠ 5.191)", () => {
  // Dokumentation af selve bug'en: RiderStatsPage.jsx's rider-objekt manglede
  // current_production_value, så `Number(undefined) > 0` er false og formlen
  // faldt tilbage til BASE_VALUE_FALLBACK (1000) — uanset rytterens faktiske
  // produktion. Denne test beviser hvorfor "samme formel, forkert data" stadig
  // er en bug, og hvorfor fixet må hente data server-side (ikke bare stole på
  // at frontend-objektet har feltet).
  const riderMissingField = {}; // current_production_value slet ikke SELECT'et
  const buggyPreviewSalary = demoteSalary(riderMissingField);
  assert.equal(
    buggyPreviewSalary, Math.max(1, Math.round(1000 * SALARY_RATE_PRODUCTION)),
    "manglende felt → BASE_VALUE_FALLBACK (1000) × satsen, uanset rytterens faktiske produktion",
  );

  const rider = { current_production_value: 16_032 };
  const actualSalary = demoteSalary(rider);
  assert.equal(actualSalary, Math.round(16_032 * SALARY_RATE_PRODUCTION));
  assert.notEqual(buggyPreviewSalary, actualSalary, "netop divergensen #3784 rapporterede");
});

// #3620 regression: demote skrev UBETINGET en frisk akademi-kontrakt forankret i
// den aktuelle sæson. En rytter forlænget til sæson 5, demoted i sæson 2, kom ud
// med udløb sæson 4 (2 + 3 - 1) — rapporteret i prod 10/8. Kontrakt-termen skal
// arves uændret (#4589: lønnen ligeså — se testen nedenfor).
test("demote: #3620 — eksisterende kontrakt-term arves uændret (sæson 5 forbliver sæson 5)", async () => {
  const { supabase, rec } = makeSupabase({
    rider: SENIOR_U23_WITH_EXTENDED_CONTRACT,
    rpcResult: { ok: true, new_salary: 7_405, rows_deleted: 0 },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", seasonNumber: 2, notify: spyNotify() });

  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_contract_end, 5, "udløbssæsonen må ikke rykkes frem af et akademi-ophold");
  assert.equal(a.p_contract_length, 3);
  assert.notEqual(
    a.p_contract_end,
    computeContractEndSeason(2, ACADEMY.CONTRACT_LENGTH),
    "må IKKE forankres i den aktuelle sæson (det var netop bug'en)",
  );
});

// ─── #4589 regression: demote må IKKE genberegne lønnen for en rytter der ────
// allerede har en komplet kontrakt — samme invariant som #3620 låste for
// kontrakt-TERMEN, nu for selve LØNNEN. Rapporteret af 3 spillere 1/9: en ung
// rytter blev handlet og placeret i akademiet, lønnen steg 17k → 22k, fordi
// demote() ubetinget kørte demoteSalary() (current_production_value × 0.35)
// i stedet for at arve den frosne kontraktløn.
test("demote: #4589 — eksisterende kontrakt-løn arves UÆNDRET (ingen genberegning ved akademi-flytning)", async () => {
  const { supabase, rec } = makeSupabase({
    rider: SENIOR_U23_WITH_EXTENDED_CONTRACT, // salary: 9_000, current_production_value: 50_000
    rpcResult: { ok: true, new_salary: 9_000, rows_deleted: 0 },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", seasonNumber: 2, notify: spyNotify() });

  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_new_salary, 9_000, "den EKSISTERENDE frosne løn skal bruges uændret");
  assert.notEqual(
    a.p_new_salary,
    demoteSalary(SENIOR_U23_WITH_EXTENDED_CONTRACT),
    "må IKKE genberegnes mod current_production_value × SALARY_RATE_PRODUCTION (det var netop #4589-bug'en)",
  );
});

// Modstykket til ovenstående: en rytter UDEN komplet kontrakt (fx en fri
// akademi-intake-kandidat) skal stadig få en frisk akademi-løn beregnet —
// create-if-missing, præcis som contractOnAcquirePatch og #3620.
test("demote: #4589 — kontraktløs rytter får stadig en frisk akademi-løn beregnet", async () => {
  const contractless = { ...SENIOR_U23, salary: null, contract_length: null, contract_end_season: null };
  const { supabase, rec } = makeSupabase({
    rider: contractless,
    rpcResult: { ok: true, new_salary: demoteSalary(contractless), rows_deleted: 0 },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 2, notify: spyNotify() });

  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_new_salary, demoteSalary(contractless));
});

// resolveDemoteSalary er delt af demote() OG GET /riders/:id/academy-demote-quote
// (api.js) — samme #3784-lektie: preview og udførelse må aldrig kunne
// bruge to forskellige regler.
test("resolveDemoteSalary: #4589 — arver eksisterende løn uændret; kun kontraktløs rytter får ny beregning", () => {
  assert.equal(
    resolveDemoteSalary(SENIOR_U23_WITH_EXTENDED_CONTRACT),
    SENIOR_U23_WITH_EXTENDED_CONTRACT.salary,
    "komplet kontrakt → uændret",
  );
  const contractless = { current_production_value: 20_000, salary: null };
  assert.equal(
    resolveDemoteSalary(contractless),
    demoteSalary(contractless),
    "kontraktløs → frisk beregning",
  );
});

// CodeRabbit (PR #4973, trivial): resolveDemoteSalary og demote() delte
// tidligere den samme betingelse som TO uafhængige udtryk. hasCompleteContract
// er nu det ene fælles udtryk for #1309/#2881/#4589-invarianten — lås dens
// grænseværdier fast direkte, uafhængigt af begge kaldere.
test("hasCompleteContract: kræver salary + contract_end_season + contract_length ALLE ikke-null", () => {
  assert.equal(hasCompleteContract(SENIOR_U23_WITH_EXTENDED_CONTRACT), true, "alle tre felter sat");
  assert.equal(hasCompleteContract({ salary: 9000, contract_end_season: 5, contract_length: null }), false, "mangler contract_length");
  assert.equal(hasCompleteContract({ salary: 9000, contract_end_season: null, contract_length: 3 }), false, "mangler contract_end_season");
  assert.equal(hasCompleteContract({ salary: null, contract_end_season: 5, contract_length: 3 }), false, "mangler salary");
  assert.equal(hasCompleteContract(undefined), false, "rider selv undefined → false (optional chaining)");
  assert.equal(hasCompleteContract({}), false, "tomt objekt → alle felter undefined");
});

// Modstykket: en kontraktløs rytter (ingen komplet kontrakt) skal stadig få
// akademi-aftalen — create-if-missing, præcis som contractOnAcquirePatch.
test("demote: #3620 — kontraktløs rytter får stadig akademi-aftalen (create-if-missing)", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...SENIOR_U23, salary: null },
    rpcResult: { ok: true, new_salary: 161, rows_deleted: 0 },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 2, notify: spyNotify() });

  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_contract_length, ACADEMY.CONTRACT_LENGTH);
  assert.equal(a.p_contract_end, computeContractEndSeason(2, ACADEMY.CONTRACT_LENGTH));
});

// Promote/demote skal være hinandens inverse på kontrakt-termen: en tur ned og op
// igen må hverken forkorte ELLER forlænge kontrakten (ellers er demote+promote et
// gratis forlængelses-loop uden om #3143-loftet).
test("demote → promote: #3620 — rundturen efterlader kontrakt-termen urørt", async () => {
  const down = makeSupabase({
    rider: SENIOR_U23_WITH_EXTENDED_CONTRACT,
    rpcResult: { ok: true, new_salary: 7_405, rows_deleted: 0 },
  });
  await demote(down.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", seasonNumber: 2, notify: spyNotify() });
  const afterDemote = down.rec.rpcCalls[0].args;

  const up = makeSupabase({
    rider: {
      ...SENIOR_U23_WITH_EXTENDED_CONTRACT,
      is_academy: true,
      salary: afterDemote.p_new_salary,
      contract_length: afterDemote.p_contract_length,
      contract_end_season: afterDemote.p_contract_end,
    },
    gradRow: null,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, division: 3 });
  await promote(up.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", seasonNumber: 2, getMarketState, notify: spyNotify() });

  assert.deepEqual(
    up.rec.riderUpdates[0],
    { squad: "senior", is_academy: false },
    "promote må ikke røre kontraktfelterne på vej op igen",
  );
  assert.equal(afterDemote.p_contract_end, SENIOR_U23_WITH_EXTENDED_CONTRACT.contract_end_season);
});

test("demote: p_season_start_year følger seasonNumber (sæson 3 → 2028)", async () => {
  const { supabase, rec } = makeSupabase({
    rider: SENIOR_U23,
    rpcResult: { ok: true, new_salary: 5000, rows_deleted: 0 },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 3, notify: spyNotify() });
  assert.equal(rec.rpcCalls[0].args.p_season_start_year, 2028);
});

test("demote: ukendt rytter → rider_not_found (ingen RPC)", async () => {
  const { supabase, rec } = makeSupabase({ rider: null });
  await assert.rejects(
    () => demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "rX", seasonNumber: 1, notify: spyNotify() }),
    /rider_not_found/,
  );
  assert.equal(rec.rpcCalls.length, 0);
});

test("demote: maper RPC ok=false-koder til named errors", async () => {
  const cases = [
    ["not_owned", /not_owned/],
    ["already_academy", /already_academy/],
    ["not_u23", /not_u23/],
    ["rider_on_market", /rider_on_market/],
    // #5917: RPC'en returnerer ikke længere rider_listed, men den gamle krop kan
    // stadig svare med den i deploy-vinduet før auto-migrate applier — koden bliver.
    ["rider_listed", /rider_listed/],
    ["academy_full", /academy_full/],
    ["too_old_for_squad", /too_old_for_squad/],
    ["invalid_squad", /invalid_squad/],
  ];
  for (const [code, re] of cases) {
    const { supabase } = makeSupabase({ rider: SENIOR_U23, rpcResult: { ok: false, code } });
    await assert.rejects(
      () => demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 1, notify: spyNotify() }),
      re,
      `kode ${code} skal kaste`,
    );
  }
});

test("demote: RPC-transportfejl kastes", async () => {
  const { supabase } = makeSupabase({ rider: SENIOR_U23, rpcError: { message: "db down" } });
  await assert.rejects(
    () => demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 1, notify: spyNotify() }),
    /db down/,
  );
});

test("demote: ok=false uden notify (ingen falsk demote-notifikation)", async () => {
  const { supabase } = makeSupabase({ rider: SENIOR_U23, rpcResult: { ok: false, code: "not_u23" } });
  const notify = spyNotify();
  await assert.rejects(() => demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 1, notify }));
  assert.equal(notify.calls.length, 0, "ingen notifikation ved afvist demote");
});

// ─── #5432: loftet pr. MÅL-TRUP håndhæves af RPC'en, med tallene fra squads.js ──
// Før (#4619 slice 1) talte demote() selv truppen i JS uden for låsen og skrev
// squad bagefter i en separat UPDATE, mens RPC'en stadig havde sin flade cap.
// Nu tæller RPC'en pr. mål-trup under advisory-låsen og skriver squad sammen med
// is_academy. JS-sidens eneste opgave er at vælge truppen og sende loftet med.
// Saesonalder i saeson 2 = 2027 − fødselsår: SENIOR_U23 (2005) → 22 → u23.

const JUNIOR_AGE_SENIOR = { ...SENIOR_U23, id: "r7", birthdate: "2010-06-15" }; // 17 i saeson 2

test("#5432 demote: sender mål-truppen, dens loft og aldersloft fra squads.js — ingen JS-tælling", async () => {
  const { supabase, rec } = makeSupabase({
    rider: SENIOR_U23,
    rpcResult: { ok: true, new_salary: 5000, rows_deleted: 0, squad: "u23", squad_count: 9 },
  });
  const res = await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 2, notify: spyNotify() });
  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_squad, "u23");
  assert.equal(a.p_squad_cap, SQUAD_CAPS.u23);
  assert.equal(a.p_squad_max_age, SQUAD_MAX_AGE.u23);
  assert.equal(rec.squadCounts.length, 0, "ingen tælling uden for låsen");
  assert.equal(res.squad, "u23");
});

test("#5432 demote: squad skrives af RPC'en — ingen separat UPDATE bagefter", async () => {
  const { supabase, rec } = makeSupabase({
    rider: SENIOR_U23,
    rpcResult: { ok: true, new_salary: 5000, rows_deleted: 0, squad: "u23" },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 2, notify: spyNotify() });
  assert.deepEqual(rec.riderUpdates, []);
});

test("#5432 demote: en 17-årig sendes til junior med junior-loftet", async () => {
  const { supabase, rec } = makeSupabase({
    rider: JUNIOR_AGE_SENIOR,
    rpcResult: { ok: true, new_salary: 5000, rows_deleted: 0, squad: "junior" },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r7", seasonNumber: 2, notify: spyNotify() });
  const a = rec.rpcCalls[0].args;
  assert.equal(a.p_squad, "junior");
  assert.equal(a.p_squad_cap, SQUAD_CAPS.junior);
  assert.equal(a.p_squad_max_age, SQUAD_MAX_AGE.junior);
});

test("#5432 demote: for gammel eller ukendt alder → U23 sendes, så RPC'ens aldersgate afviser (not_u23)", async () => {
  for (const birthdate of ["1998-01-01", null]) {
    const { supabase, rec } = makeSupabase({
      rider: { ...SENIOR_U23, birthdate },
      rpcResult: { ok: false, code: "not_u23" },
    });
    await assert.rejects(
      () => demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 2, notify: spyNotify() }),
      /not_u23/,
    );
    assert.equal(rec.rpcCalls[0].args.p_squad, "u23", `birthdate=${birthdate}`);
  }
});

test("#5432 demote: fuld mål-trup fra RPC'en → academy_full (koden frontend læser), ingen notify", async () => {
  const { supabase } = makeSupabase({ rider: SENIOR_U23, rpcResult: { ok: false, code: "academy_full" } });
  const notify = spyNotify();
  await assert.rejects(
    () => demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", seasonNumber: 2, notify }),
    /academy_full/,
  );
  assert.equal(notify.calls.length, 0);
});

test("#5432 demote: targetSquad styrer truppen; 'senior' er ikke en nedrykning (invalid_squad, intet RPC-kald)", async () => {
  const { supabase, rec } = makeSupabase({
    rider: JUNIOR_AGE_SENIOR,
    rpcResult: { ok: true, new_salary: 5000, rows_deleted: 0 },
  });
  await demote(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r7", seasonNumber: 2, targetSquad: "u23", notify: spyNotify() });
  assert.equal(rec.rpcCalls[0].args.p_squad, "u23", "manageren valgte U23 til en 17-årig");

  const bad = makeSupabase({ rider: JUNIOR_AGE_SENIOR, rpcResult: { ok: true } });
  await assert.rejects(
    () => demote(bad.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r7", seasonNumber: 2, targetSquad: "senior", notify: spyNotify() }),
    /invalid_squad/,
  );
  assert.equal(bad.rec.rpcCalls.length, 0);
});

// ─── #5432: moveRider (junior ↔ U23 ↔ senior) ────────────────────────────────

const JUNIOR_ACADEMY = { id: "j1", team_id: "t1", firstname: "Jun", lastname: "Ior", is_academy: true, squad: "junior", birthdate: "2010-06-15", salary: 900, contract_length: 1, contract_end_season: 2 };
const U23_ACADEMY_20 = { id: "u1", team_id: "t1", firstname: "Un", lastname: "Der", is_academy: true, squad: "u23", birthdate: "2007-06-15", salary: 900, contract_length: 1, contract_end_season: 2 };
const noStageRace = async () => [];

test("moveRider: ukendt mål-trup → invalid_squad før noget opslag", async () => {
  const { supabase, rec } = makeSupabase({ rider: JUNIOR_ACADEMY });
  await assert.rejects(
    () => moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "u25", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /invalid_squad/,
  );
  assert.equal(rec.riderSelects.length, 0);
});

test("moveRider: rider_not_found / not_owned", async () => {
  const none = makeSupabase({ rider: null });
  await assert.rejects(
    () => moveRider(none.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "x", targetSquad: "u23", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /rider_not_found/,
  );
  const foreign = makeSupabase({ rider: { ...JUNIOR_ACADEMY, team_id: "OTHER" } });
  await assert.rejects(
    () => moveRider(foreign.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "u23", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /not_owned/,
  );
});

test("moveRider: samme trup → same_squad, også for en akademirytter uden trup (før backfill)", async () => {
  const same = makeSupabase({ rider: JUNIOR_ACADEMY });
  await assert.rejects(
    () => moveRider(same.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "junior", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /same_squad/,
  );
  const unbackfilled = makeSupabase({ rider: { ...JUNIOR_ACADEMY, squad: "senior" } });
  await assert.rejects(
    () => moveRider(unbackfilled.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "junior", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /same_squad/,
    "effectiveSquad udleder junior af alderen",
  );
});

test("moveRider: NEDAD kun inden for aldersloftet — en 20-årig kan ikke til junior", async () => {
  const fromU23 = makeSupabase({ rider: U23_ACADEMY_20 });
  await assert.rejects(
    () => moveRider(fromU23.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "u1", targetSquad: "junior", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /too_old_for_squad/,
  );
  assert.equal(fromU23.rec.rpcCalls.length, 0);

  const fromSenior = makeSupabase({ rider: { ...SENIOR_U23, squad: "senior" } }); // 22
  await assert.rejects(
    () => moveRider(fromSenior.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", targetSquad: "junior", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /too_old_for_squad/,
  );
  assert.equal(fromSenior.rec.rpcCalls.length, 0);
});

test("moveRider: aktiv auktion → rider_on_market; aktivt etapeløb → rider_in_stage_race (ingen skrivning)", async () => {
  const onMarket = makeSupabase({ rider: JUNIOR_ACADEMY, activeAuctions: [{ id: "a1" }] });
  await assert.rejects(
    () => moveRider(onMarket.supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "u23", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
    /rider_on_market/,
  );
  assert.deepEqual(onMarket.rec.auctionFilters, [["rider_id", "j1"], ["status", ["active", "extended"]]]);
  assert.equal(onMarket.rec.rpcCalls.length, 0);

  const racing = makeSupabase({ rider: JUNIOR_ACADEMY });
  const seen = [];
  await assert.rejects(
    () => moveRider(racing.supabase, { now: CONTRACT_NOTICE_NOW,
      teamId: "t1", riderId: "j1", targetSquad: "senior", seasonNumber: 2,
      ridersInActiveStageRace: async (_s, ids) => { seen.push(ids); return ["j1"]; },
    }),
    /rider_in_stage_race/,
  );
  assert.deepEqual(seen, [["j1"]]);
  assert.equal(racing.rec.riderUpdates.length, 0, "promote blev aldrig kaldt");
});

test("moveRider: junior → U23 går gennem move_academy_rider_squad med U23-loftet; ventende junior→U23-overgang resolves", async () => {
  const { supabase, rec } = makeSupabase({
    rider: JUNIOR_ACADEMY,
    gradRow: { id: "g1", status: "pending", to_squad: "u23" },
    rpcResults: { move_academy_rider_squad: { ok: true, squad: "u23", squad_count: 5 } },
  });
  const now = new Date("2026-09-24T10:00:00Z");
  const res = await moveRider(supabase, { teamId: "t1", riderId: "j1", targetSquad: "u23", seasonNumber: 2, now, ridersInActiveStageRace: noStageRace });

  assert.deepEqual(rec.rpcCalls, [{
    fn: "move_academy_rider_squad",
    args: { p_team_id: "t1", p_rider_id: "j1", p_squad: "u23", p_squad_cap: SQUAD_CAPS.u23 },
  }]);
  assert.deepEqual(res, { riderId: "j1", action: "moved", from: "junior", to: "u23", squadCount: 5 });
  assert.equal(rec.gradUpdates.length, 1);
  assert.equal(rec.gradUpdates[0].status, "promoted");
  assert.equal(rec.gradUpdates[0].resolved_at, now.toISOString());
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g1"]);
});

test("moveRider: en ventende overgang mod en ANDEN trup røres ikke", async () => {
  const { supabase, rec } = makeSupabase({
    rider: JUNIOR_ACADEMY,
    gradRow: { id: "g2", status: "pending", to_squad: "senior" },
    rpcResults: { move_academy_rider_squad: { ok: true, squad: "u23", squad_count: 1 } },
  });
  await moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "u23", seasonNumber: 2, ridersInActiveStageRace: noStageRace });
  assert.equal(rec.gradUpdates.length, 0);
});

test("moveRider: U23 → junior for en 17-årig (inden for aldersloftet) — ingen grad-oprydning på vej ned", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...JUNIOR_ACADEMY, squad: "u23" },
    gradRow: { id: "g3", status: "pending", to_squad: "junior" },
    rpcResults: { move_academy_rider_squad: { ok: true, squad: "junior", squad_count: 3 } },
  });
  const res = await moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "junior", seasonNumber: 2, ridersInActiveStageRace: noStageRace });
  assert.equal(rec.rpcCalls[0].args.p_squad, "junior");
  assert.equal(rec.rpcCalls[0].args.p_squad_cap, SQUAD_CAPS.junior);
  assert.equal(res.action, "moved");
  assert.equal(rec.gradUpdates.length, 0);
});

test("moveRider: RPC-afvisninger (squad_full, rider_in_stage_race) kastes som navngivne fejl", async () => {
  for (const code of ["squad_full", "rider_in_stage_race", "rider_on_market", "not_academy"]) {
    const { supabase } = makeSupabase({
      rider: JUNIOR_ACADEMY,
      rpcResults: { move_academy_rider_squad: { ok: false, code } },
    });
    await assert.rejects(
      () => moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "u23", seasonNumber: 2, ridersInActiveStageRace: noStageRace }),
      new RegExp(code),
    );
  }
});

test("moveRider: senior → U23 delegerer til demote() med den valgte trup", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...SENIOR_U23, squad: "senior" },
    rpcResults: { demote_rider_to_academy: { ok: true, new_salary: 3350, rows_deleted: 1, squad: "u23" } },
  });
  const res = await moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", targetSquad: "u23", seasonNumber: 2, notify: spyNotify(), ridersInActiveStageRace: noStageRace });
  assert.equal(rec.rpcCalls[0].fn, "demote_rider_to_academy");
  assert.equal(rec.rpcCalls[0].args.p_squad, "u23");
  assert.equal(res.action, "demoted");
  assert.equal(res.from, "senior");
  assert.equal(res.to, "u23");
});

test("#5917 moveRider: ingen sti slår transfer_listings op — en listet rytter flyttes, og listingen røres ikke", async () => {
  const cases = [
    { rider: { ...SENIOR_U23, squad: "senior" }, target: "u23", fn: "demote_rider_to_academy", rpc: { ok: true, new_salary: 3350, rows_deleted: 0, squad: "u23" } },
    { rider: { ...JUNIOR_ACADEMY }, target: "u23", fn: "move_academy_rider_squad", rpc: { ok: true, squad: "u23", squad_count: 1 } },
  ];
  for (const { rider, target, fn, rpc } of cases) {
    const { supabase } = makeSupabase({ rider, gradRow: null, rpcResults: { [fn]: rpc } });
    const tables = [];
    const from = supabase.from.bind(supabase);
    supabase.from = (table) => { tables.push(table); return from(table); };
    const res = await moveRider(supabase, { now: CONTRACT_NOTICE_NOW,
      teamId: "t1", riderId: rider.id, targetSquad: target, seasonNumber: 2,
      notify: spyNotify(), ridersInActiveStageRace: noStageRace,
      clearEntriesOutsideSquad: async () => ({ cleared: 0 }),
    });
    assert.equal(res.to, target, fn);
    assert.ok(!tables.includes("transfer_listings"), `${fn}: transfer_listings må hverken læses eller skrives`);
  }
});

test("moveRider: senior → junior for en 17-årig sender junior-loftet", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...JUNIOR_AGE_SENIOR, squad: "senior" },
    rpcResults: { demote_rider_to_academy: { ok: true, new_salary: 3350, rows_deleted: 0, squad: "junior" } },
  });
  await moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r7", targetSquad: "junior", seasonNumber: 2, notify: spyNotify(), ridersInActiveStageRace: noStageRace });
  assert.equal(rec.rpcCalls[0].args.p_squad, "junior");
  assert.equal(rec.rpcCalls[0].args.p_squad_cap, SQUAD_CAPS.junior);
});

test("moveRider: fuld mål-trup giver ÉN kode på tværs af stierne (demote academy_full → squad_full)", async () => {
  const { supabase } = makeSupabase({
    rider: { ...SENIOR_U23, squad: "senior" },
    rpcResults: { demote_rider_to_academy: { ok: false, code: "academy_full" } },
  });
  await assert.rejects(
    () => moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r2", targetSquad: "u23", seasonNumber: 2, notify: spyNotify(), ridersInActiveStageRace: noStageRace }),
    (err) => err.message === "squad_full" && err.cause?.message === "academy_full",
  );
});

test("moveRider: OPAD frit — en 17-årig junior kan rykkes direkte til senior via promote()", async () => {
  const { supabase, rec } = makeSupabase({ rider: JUNIOR_ACADEMY, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const res = await moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "j1", targetSquad: "senior", seasonNumber: 2, getMarketState, notify: spyNotify(), ridersInActiveStageRace: noStageRace });
  assert.equal(res.action, "promoted");
  assert.equal(res.from, "junior");
  assert.equal(res.to, "senior");
  assert.equal(rec.riderUpdates[0].squad, "senior");
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.equal(rec.rpcCalls.length, 0);
});

test("moveRider: fuld seniortrup (promote squad_cap_violation) → squad_full", async () => {
  const { supabase } = makeSupabase({ rider: U23_ACADEMY_20 });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30 });
  await assert.rejects(
    () => moveRider(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "u1", targetSquad: "senior", seasonNumber: 2, getMarketState, notify: spyNotify(), ridersInActiveStageRace: noStageRace }),
    /squad_full/,
  );
});

// ─── #5748: POST /api/riders/:id/squad (handleMoveSquadRequest) ─────────────
// Route-kontrakten køres mod den ÆGTE moveRider() og samme mock-supabase som
// ovenfor, så testene beviser hele kæden body → moveRider → RPC-argumenter.

const moveDeps = { ridersInActiveStageRace: noStageRace, notify: spyNotify() };

test("#5748 route: 17-årig senior → u23 lander i u23 (opad fra hans naturlige junior-trup)", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...JUNIOR_AGE_SENIOR, squad: "senior" },
    rpcResults: { demote_rider_to_academy: { ok: true, new_salary: 3350, rows_deleted: 0, squad: "u23" } },
  });
  const out = await handleMoveSquadRequest(supabase, {
    teamId: "t1", riderId: "r7", body: { squad: "u23" }, seasonNumber: 2, moveDeps,
  });
  assert.equal(out.status, 200);
  assert.equal(out.body.to, "u23");
  assert.equal(out.body.from, "senior");
  assert.equal(rec.rpcCalls[0].fn, "demote_rider_to_academy");
  assert.equal(rec.rpcCalls[0].args.p_squad, "u23", "det VALGTE mål, ikke sæsonalderens junior");
  assert.equal(rec.rpcCalls[0].args.p_squad_cap, SQUAD_CAPS.u23);
  assert.equal(rec.rpcCalls[0].args.p_squad_max_age, SQUAD_MAX_AGE.u23);
});

test("#5748 route: 19-årig → junior = 409 too_old_for_squad (ingen skrivning)", async () => {
  const nineteen = { ...SENIOR_U23, id: "r9", squad: "senior", birthdate: "2008-06-15" }; // 19 i sæson 2
  const { supabase, rec } = makeSupabase({ rider: nineteen });
  const out = await handleMoveSquadRequest(supabase, {
    teamId: "t1", riderId: "r9", body: { squad: "junior" }, seasonNumber: 2, moveDeps,
  });
  assert.deepEqual(out, { status: 409, body: { error: "too_old_for_squad", errorCode: "too_old_for_squad" } });
  assert.equal(rec.rpcCalls.length, 0);
  assert.equal(rec.riderUpdates.length, 0);
});

test("#5748 route: 24-årig senior kan kun være senior — begge ungdomstrupper = 409 too_old_for_squad", async () => {
  const veteran = { ...SENIOR_U23, id: "r24", squad: "senior", birthdate: "2003-06-15" }; // 24 i sæson 2
  for (const squad of ["u23", "junior"]) {
    const { supabase, rec } = makeSupabase({ rider: veteran });
    const out = await handleMoveSquadRequest(supabase, {
      teamId: "t1", riderId: "r24", body: { squad }, seasonNumber: 2, moveDeps,
    });
    assert.equal(out.status, 409, squad);
    assert.equal(out.body.errorCode, "too_old_for_squad", squad);
    assert.equal(rec.rpcCalls.length, 0, squad);
  }
});

test("#5748 route: samme trup = 409 same_squad", async () => {
  const { supabase } = makeSupabase({ rider: JUNIOR_ACADEMY });
  const out = await handleMoveSquadRequest(supabase, {
    teamId: "t1", riderId: "j1", body: { squad: "junior" }, seasonNumber: 2, moveDeps,
  });
  assert.deepEqual(out, { status: 409, body: { error: "same_squad", errorCode: "same_squad" } });
});

test("#5748 route: ugyldig eller manglende squad = 400 invalid_squad før noget opslag", async () => {
  for (const body of [{ squad: "u25" }, { squad: "" }, {}, null, { squad: ["u23"] }]) {
    const { supabase, rec } = makeSupabase({ rider: JUNIOR_ACADEMY });
    const out = await handleMoveSquadRequest(supabase, {
      teamId: "t1", riderId: "j1", body, seasonNumber: 2, moveDeps,
    });
    assert.deepEqual(out, { status: 400, body: { error: "invalid_squad", errorCode: "invalid_squad" } }, JSON.stringify(body));
    assert.equal(rec.riderSelects.length, 0);
  }
});

test("#5748 route: junior → senior går gennem promote() og svarer 200", async () => {
  const { supabase, rec } = makeSupabase({ rider: JUNIOR_ACADEMY, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const out = await handleMoveSquadRequest(supabase, {
    teamId: "t1", riderId: "j1", body: { squad: "senior" }, seasonNumber: 2,
    moveDeps: { ...moveDeps, getMarketState },
  });
  assert.equal(out.status, 200);
  assert.equal(out.body.action, "promoted");
  assert.equal(rec.riderUpdates[0].squad, "senior");
});

test("#5748 route: statuskoder for moveRiders fejlkontrakt", async () => {
  const cases = [
    ["not_owned", 403], ["rider_not_found", 404],
    ["squad_full", 409], ["rider_on_market", 409], ["rider_listed", 409],
    ["rider_in_stage_race", 409], ["not_academy", 409], ["already_academy", 409],
  ];
  for (const [code, status] of cases) {
    const move = async () => { throw new Error(code); };
    const out = await handleMoveSquadRequest({}, { teamId: "t1", riderId: "x", body: { squad: "u23" }, seasonNumber: 2, move, lockedIssue: async () => null });
    assert.equal(out.status, status, code);
    assert.deepEqual(out.body, { error: code, errorCode: code });
  }
  assert.equal(moveSquadErrorStatus("invalid_squad"), 400);
  assert.equal(moveSquadErrorStatus("move rpc: connection reset"), null);
});

test("#5748 route: en uventet fejl kastes videre (routen svarer 500 + Sentry)", async () => {
  const boom = new Error("move rpc: connection reset");
  await assert.rejects(
    () => handleMoveSquadRequest({}, {
      teamId: "t1", riderId: "x", body: { squad: "u23" }, seasonNumber: 2,
      move: async () => { throw boom; }, lockedIssue: async () => null,
    }),
    (err) => err === boom,
  );
});

// #4582 — academy-demote-quote sender `keepsContract: hasCompleteContract(rider)`
// til bekraeftelses-dialogen, som saa lover spilleren "samme loen, samme laengde".
// Flaget SKAL derfor betyde praecis "loennen genberegnes ikke". Er de to ude af
// trit, lover dialogen en arv der ikke sker, eller fortier en der goer.
// (Flyttet hertil fra frontend/src/lib/academyDemoteContract.test.js: en
// frontend-test kan ikke importere denne fil, fordi sentry.js kraever
// @sentry/node, som frontend-build-jobbet i CI ikke installerer.)
const KEEPS_CONTRACT_SHAPES = [
  { label: "komplet kontrakt", rider: { salary: 17000, contract_length: 3, contract_end_season: 5, current_production_value: 63000 } },
  { label: "loen sat, udloeb null", rider: { salary: 17000, contract_length: 3, contract_end_season: null, current_production_value: 63000 } },
  { label: "loen sat, laengde null", rider: { salary: 17000, contract_length: null, contract_end_season: 5, current_production_value: 63000 } },
  { label: "reelt kontraktloes", rider: { salary: null, contract_length: null, contract_end_season: null, current_production_value: 63000 } },
  { label: "loen 0 (gratis-kontrakt)", rider: { salary: 0, contract_length: 3, contract_end_season: 5, current_production_value: 63000 } },
];

for (const { label, rider } of KEEPS_CONTRACT_SHAPES) {
  test(`#4582 keepsContract betyder praecis "ingen genberegning": ${label}`, () => {
    if (hasCompleteContract(rider)) {
      assert.equal(resolveDemoteSalary(rider), rider.salary, `${label}: flaget siger arv, men loennen blev aendret`);
    } else {
      assert.equal(resolveDemoteSalary(rider), demoteSalary(rider), `${label}: flaget siger ny beregning, men loennen blev arvet`);
    }
  });
}

test("#4582 den rapporterede 17k->22k-sag: arven forhindrer stigningen", () => {
  const rider = { salary: 17000, contract_length: 3, contract_end_season: 5, current_production_value: 63000 };
  assert.ok(demoteSalary(rider) > rider.salary, "fixturen skal reproducere situationen hvor genberegning ville HAEVE loennen");
  assert.equal(resolveDemoteSalary(rider), 17000);
  assert.equal(hasCompleteContract(rider), true, "dialogen skal kunne sige at kontrakten foelger med");
});

// #5843 (ejer-regel 28/9): flytningen rydder rytterens kommende løb i den gamle
// trup. promote() og junior↔U23-RPC'en gjorde det ikke, så auto-udtagelser blev
// hængende (prod 28/9: seniorer i U23-løb).
test("#5843 moveRider: rydder entries uden for mål-truppen efter en gennemført flytning", async () => {
  const { supabase } = makeSupabase({ rider: JUNIOR_ACADEMY, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const calls = [];
  const clearEntriesOutsideSquad = async (_sb, args) => { calls.push(args); return { cleared: 2 }; };
  const res = await moveRider(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "j1", targetSquad: "senior", seasonNumber: 2, getMarketState,
    notify: spyNotify(), ridersInActiveStageRace: noStageRace, clearEntriesOutsideSquad,
  });
  assert.deepEqual(calls, [{ riderId: "j1", squad: "senior" }]);
  assert.equal(res.offSquadEntriesCleared, 2);
  assert.equal(res.to, "senior");
});

test("#5843 moveRider: en afvist flytning rydder intet", async () => {
  const { supabase } = makeSupabase({ rider: U23_ACADEMY_20 });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30 });
  const calls = [];
  await assert.rejects(
    () => moveRider(supabase, { now: CONTRACT_NOTICE_NOW,
      teamId: "t1", riderId: "u1", targetSquad: "senior", seasonNumber: 2, getMarketState,
      notify: spyNotify(), ridersInActiveStageRace: noStageRace,
      clearEntriesOutsideSquad: async (_sb, args) => { calls.push(args); return { cleared: 0 }; },
    }),
    /squad_full/,
  );
  assert.equal(calls.length, 0);
});

test("#5843 moveRider: fejl i oprydningen gør ikke en gennemført flytning til en fejl", async () => {
  const { supabase } = makeSupabase({ rider: JUNIOR_ACADEMY, gradRow: null });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10 });
  const res = await moveRider(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "j1", targetSquad: "senior", seasonNumber: 2, getMarketState,
    notify: spyNotify(), ridersInActiveStageRace: noStageRace,
    clearEntriesOutsideSquad: async () => { throw new Error("boom"); },
  });
  assert.equal(res.action, "promoted");
});

test("#9499 route: en låst rytter i dagens løb flyttes ikke, og intet skrives", async () => {
  const { supabase, rec } = makeSupabase({ rider: JUNIOR_ACADEMY });
  const body = { errorCode: "rider_locked_for_race_move", errorParams: { race: "Tour du Léman", time: "15:00" } };
  let moved = false;
  const out = await handleMoveSquadRequest(supabase, {
    teamId: "t1", riderId: "j1", body: { squad: "u23" }, seasonNumber: 2,
    lockedIssue: async () => ({ status: 409, body }), move: async () => { moved = true; },
  });
  assert.deepEqual(out, { status: 409, body });
  assert.equal(moved, false);
  assert.equal(rec.rpcCalls.length, 0);
});
