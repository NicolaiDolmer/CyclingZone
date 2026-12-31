import test from "node:test";
import assert from "node:assert/strict";

import { generateAndAllocateAiTeams, clearAllAiTeams, prepareExtraPoolAiTeams, reconcileAiTeamsForPool, __testables } from "./aiTeamGenerator.js";
import { POOL_TARGET_SIZE, MAX_DIVISION } from "./economyConstants.js";
import { AI_SQUAD, AI_TIER_STAT_WINDOWS, AI_TIER_VALUE_CAP } from "./starterSquadAllocator.js";
import { STAT_KEYS } from "./fictionalRiderGenerator.js";
import { developRiderSeasonV2, oldestAgeSafeFromRetirement } from "./riderProgression.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { deriveNewRiderRows } from "./backfillCores.js";
import { isBornFromPriors, deriveBirthAbilities, birthAbilityKeys, statLevelToAbility } from "./riderBirthPriors.js";

// #1688 — AI-fill-generator. Politik (frosset):
//   tier 1 OG tier 2-puljer  → fyld ALTID med AI op til POOL_TARGET_SIZE (24).
//   tier 3-puljer            → fyld med AI KUN i puljer med >=1 ægte manager.
//   tier 4-puljer (#5642)    → fyld ALTID (som tier 1/2); pensionerede puljer → 0.
// Idempotent (re-run top-up'er kun). Reconcile fjerner overskuds-AI så
// pulje-størrelse <= target og ægte managere aldrig fortrænges; en tier-3/4-pulje
// der mister sin sidste manager tømmes for AI.

// ── Rich mock-supabase: in-memory state, eq/in/neq-filtre, insert().select(),
//    update, delete. Modellerer kun det aiTeamGenerator rører. ──────────────────
function makeSupabase(initial = {}) {
  let idSeq = 1;
  const state = {
    teams: [],
    riders: [],
    league_divisions: [],
    ...JSON.parse(JSON.stringify(initial)),
  };

  function from(table) {
    if (!state[table]) state[table] = [];
    const rows = () => state[table];
    const filters = [];
    // #5517: .or("squad.is.null,squad.eq.senior") — puljernes senior-scope
    // (squads.withSeniorSquadScope). Samme mini-grammatik som tierCalendarMaterializer-
    // testens mock; enhver anden operator fælder højlydt i stedet for at matche alt.
    function matchOrCond(row, cond) {
      const [col, op, ...rest] = String(cond).split(".");
      const raw = rest.join(".");
      if (op === "is") return (row[col] ?? null) === (raw === "null" ? null : raw);
      if (op === "eq") return row[col] === raw;
      throw new Error(`mock-supabase: uunderstøttet .or()-operator "${op}" i "${cond}"`);
    }
    function matches(row) {
      return filters.every((f) => {
        if (f.t === "or") return f.conds.some((cond) => matchOrCond(row, cond));
        if (f.t === "eq") return row[f.c] === f.v;
        if (f.t === "neq") return row[f.c] !== f.v;
        if (f.t === "in") return f.v.includes(row[f.c]);
        if (f.t === "gt") return (row[f.c] ?? 0) > f.v;
        if (f.t === "gte") return (row[f.c] ?? "") >= f.v;
        if (f.t === "is") return f.v === null ? row[f.c] == null : row[f.c] === f.v;
        return true;
      });
    }
    const builder = {
      select() { return builder; },
      eq(c, v) { filters.push({ t: "eq", c, v }); return builder; },
      neq(c, v) { filters.push({ t: "neq", c, v }); return builder; },
      in(c, v) { filters.push({ t: "in", c, v }); return builder; },
      gt(c, v) { filters.push({ t: "gt", c, v }); return builder; },
      gte(c, v) { filters.push({ t: "gte", c, v }); return builder; },
      is(c, v) { filters.push({ t: "is", c, v }); return builder; },
      or(expr) { filters.push({ t: "or", conds: String(expr).split(",") }); return builder; },
      order() { return builder; },
      // fetchAllRows-paginering (supabasePagination.js): én side rummer alt i denne
      // in-memory mock; from=0 → alle matchende rækker, ellers tom (loopet stopper).
      range(from) {
        const data = from === 0 ? rows().filter(matches) : [];
        return Promise.resolve({ data, error: null });
      },
      // notifyUser's dedup-lookup (notificationService.js) chains .limit(1) after
      // select/eq/gte/order — #2524 wiring surfaces this via notifyAndClearWatchlistForRiders.
      limit(n) {
        const result = Promise.resolve({ data: rows().filter(matches).slice(0, n), error: null });
        return Object.assign(result, { maybeSingle: () => result.then(({ data }) => ({ data: data[0] ?? null, error: null })) });
      },
      // #2594: backfillCores.activeSeasonNumber slår aktiv sæson op via
      // .select("number").eq("status","active").maybeSingle() (deriveForRiderIds
      // kaldes nu inde fra defaultAllocateSquadForTeam). Ingen seeded "seasons"-
      // række i denne mock → fallback til sæson 1 (samme som andre __testables-tests).
      maybeSingle() {
        const match = rows().filter(matches)[0] ?? null;
        return Promise.resolve({ data: match, error: null });
      },
      insert(payload) {
        const arr = Array.isArray(payload) ? payload : [payload];
        const inserted = arr.map((r) => ({ id: `${table}-${idSeq++}`, ...r }));
        rows().push(...inserted.map((r) => JSON.parse(JSON.stringify(r))));
        const ins = {
          select() {
            return Promise.resolve({ data: inserted.map((r) => ({ id: r.id })), error: null });
          },
          then(res, rej) { return Promise.resolve({ data: null, error: null }).then(res, rej); },
        };
        return ins;
      },
      // deriveForRiderIds (backfillCores) upsert'er physiology/abilities på rider_id.
      // Minimal upsert: erstat på onConflict-nøgle, ellers append. Returnerer {error:null}.
      upsert(payload, opts = {}) {
        const arr = Array.isArray(payload) ? payload : [payload];
        const key = opts.onConflict;
        for (const r of arr) {
          const clone = JSON.parse(JSON.stringify(r));
          const existing = key ? rows().find((row) => row[key] === clone[key]) : null;
          if (existing) Object.assign(existing, clone);
          else rows().push(clone);
        }
        return Promise.resolve({ data: null, error: null });
      },
      update(payload) {
        const upd = {
          eq(c, v) { filters.push({ t: "eq", c, v }); return upd; },
          in(c, v) { filters.push({ t: "in", c, v }); return upd; },
          is(c, v) { filters.push({ t: "is", c, v }); return upd; },
          then(res, rej) {
            for (const row of rows()) if (matches(row)) Object.assign(row, JSON.parse(JSON.stringify(payload)));
            return Promise.resolve({ data: null, error: null }).then(res, rej);
          },
        };
        return upd;
      },
      delete() {
        const del = {
          eq(c, v) { filters.push({ t: "eq", c, v }); return del; },
          in(c, v) { filters.push({ t: "in", c, v }); return del; },
          // #2524: notifyAndClearWatchlistForRiders chains .select("id") onto its
          // rider_watchlist-delete for a deleted-row count.
          select() {
            const removed = rows().filter(matches);
            state[table] = rows().filter((row) => !matches(row));
            return Promise.resolve({ data: removed.map((r) => ({ id: r.id })), error: null });
          },
          then(res, rej) {
            state[table] = rows().filter((row) => !matches(row));
            return Promise.resolve({ data: null, error: null }).then(res, rej);
          },
        };
        return del;
      },
      then(res, rej) {
        return Promise.resolve({ data: rows().filter(matches), error: null }).then(res, rej);
      },
    };
    return builder;
  }

  return { from, state };
}

// 15 pulje-rækker (tier1×1, tier2×2, tier3×4, tier4×8) i S4-formen (#5642, pyramide
// 1/2/4/4): D4 E-H (pool_index 4-7) står stadig i league_divisions, men er pensioneret.
const S4_RETIRED_AT = "2026-09-27T20:00:00Z";
function seedPools() {
  const pools = [];
  let id = 1;
  const layout = [[1, 1], [2, 2], [3, 4], [4, 8]];
  for (const [tier, n] of layout) {
    for (let i = 0; i < n; i++) {
      pools.push({
        id: id++, tier, pool_index: i, label: `Division ${tier} — ${String.fromCharCode(65 + i)}`,
        retired_at: tier === 4 && i >= 4 ? S4_RETIRED_AT : null,
      });
    }
  }
  return pools;
}

function poolByTierIndex(pools, tier, index) {
  return pools.find((p) => p.tier === tier && p.pool_index === index);
}

// Injicérbar squad-allokering: skriv 8 dummy-ryttere pr. AI-hold (ingen derive-kæde).
// Holder testen DB-fri og deterministisk; den ægte generator bruges i prod-stien.
function fakeAllocateSquad(supabase, teamId) {
  const riders = Array.from({ length: 8 }, () => ({ team_id: teamId, base_value: 7000, pcm_id: null }));
  return supabase.from("riders").insert(riders).select();
}

const DEPS = { allocateSquadForTeam: fakeAllocateSquad };

function countTeamsInPool(state, poolId, { ai } = {}) {
  return state.teams.filter((t) =>
    t.league_division_id === poolId && (ai === undefined || Boolean(t.is_ai) === ai),
  ).length;
}

test("tier 1 + tier 2-puljer fyldes ALTID til target, selv uden ægte managere", async () => {
  const pools = seedPools();
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  const t1 = poolByTierIndex(pools, 1, 0);
  const t2a = poolByTierIndex(pools, 2, 0);
  const t2b = poolByTierIndex(pools, 2, 1);
  assert.equal(countTeamsInPool(supabase.state, t1.id), POOL_TARGET_SIZE, "tier 1 fyldt til target");
  assert.equal(countTeamsInPool(supabase.state, t2a.id), POOL_TARGET_SIZE, "tier 2-A fyldt til target");
  assert.equal(countTeamsInPool(supabase.state, t2b.id), POOL_TARGET_SIZE, "tier 2-B fyldt til target");
  // Alle indsatte hold er AI.
  assert.equal(countTeamsInPool(supabase.state, t1.id, { ai: false }), 0, "ingen ægte hold opfundet");
});

test("tier 3-puljer UDEN ægte manager fyldes IKKE", async () => {
  const pools = seedPools();
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  const t3a = poolByTierIndex(pools, 3, 0);
  assert.equal(countTeamsInPool(supabase.state, t3a.id), 0, "tom tier-3-pulje må ikke fyldes");
});

test("#5642 aktive tier 4-puljer (D4 A-D) fyldes ALTID til target, også uden ægte managere", async () => {
  const pools = seedPools();
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  for (let i = 0; i < 4; i++) {
    const pool = poolByTierIndex(pools, 4, i);
    assert.equal(countTeamsInPool(supabase.state, pool.id, { ai: true }), POOL_TARGET_SIZE, `${pool.label} fyldt med AI`);
  }
});

test("#5642 pensionerede puljer (D4 E-H) får ALDRIG AI, og eksisterende AI i dem er overskud", async () => {
  const pools = seedPools();
  const t4e = poolByTierIndex(pools, 4, 4);
  const t4h = poolByTierIndex(pools, 4, 7);
  const supabase = makeSupabase({
    league_divisions: pools,
    teams: [
      // Et ægte hold i en pensioneret pulje må ikke gøre den "levende" igen.
      { id: "mgr-e", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 4, league_division_id: t4e.id },
      { id: "ai-h", name: "AI H", is_ai: true, is_bank: false, division: 4, league_division_id: t4h.id },
    ],
    riders: [],
  });

  const summary = await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  for (let i = 4; i < 8; i++) {
    const pool = poolByTierIndex(pools, 4, i);
    const row = summary.pools.find((p) => p.pool_id === pool.id);
    assert.equal(row.target_ai, 0, `${pool.label}: mål 0`);
  }
  // Ingen nye AI-hold i E-H. Selve nedlæggelsen af overskuddet går gennem
  // retire_ai_pool_team (flag-gated, dækket i SQL-testene), så her låses kun deltaet.
  assert.equal(countTeamsInPool(supabase.state, t4e.id, { ai: true }), 0, "E: ingen AI oprettet");
  assert.equal(summary.pools.find((p) => p.pool_id === t4h.id).delta, -1, "H: det ene AI-hold er overskud");
  assert.equal(countTeamsInPool(supabase.state, t4e.id, { ai: false }), 1, "ægte hold røres aldrig");
});

test("#5642 targetAiCountForPool: pensioneret → 0 for alle tiers; tier 4 aktiv fylder; tier 3 kræver manager", () => {
  const { targetAiCountForPool } = __testables;
  for (const tier of [1, 2, 3, 4]) {
    assert.equal(targetAiCountForPool(tier, 5, 5, { retired: true }), 0, `tier ${tier} pensioneret`);
  }
  assert.equal(targetAiCountForPool(4, 0, 0), POOL_TARGET_SIZE, "tier 4 uden managere");
  assert.equal(targetAiCountForPool(4, 3, 4), POOL_TARGET_SIZE - 4, "tier 4: frosne/test-hold optager også en plads");
  assert.equal(targetAiCountForPool(3, 0, 0), 0, "tier 3 uden managere (uændret)");
  assert.equal(targetAiCountForPool(3, 1, 1), POOL_TARGET_SIZE - 1, "tier 3 med én manager (uændret)");
});

test("#5642 reconcileAiTeamsForPool: pensioneret pulje → target 0; auto-migrate-vinduet (42703 på retired_at) = aktiv", async () => {
  const pools = seedPools();
  const t4f = poolByTierIndex(pools, 4, 5);
  const supabase = makeSupabase({
    league_divisions: pools,
    teams: [{ id: "ai-f", name: "AI F", is_ai: true, is_bank: false, division: 4, league_division_id: t4f.id }],
    riders: [],
  });
  const retired = await reconcileAiTeamsForPool({ supabase, poolId: t4f.id, seed: 2026, deps: DEPS });
  assert.equal(retired.targetAi, 0);

  // Før migrationen er applied: select med retired_at svarer 42703 → én læsning til
  // uden kolonnen, og puljen behandles som aktiv (tier 4 → fyld).
  const t4a = poolByTierIndex(pools, 4, 0);
  const selects = [];
  const preMigration = {
    from(table) {
      if (table !== "league_divisions") return supabase.from(table);
      const q = {
        select(cols) { selects.push(cols); q.cols = cols; return q; },
        eq() { return q; },
        then(res, rej) {
          const out = String(q.cols).includes("retired_at")
            ? { data: null, error: { code: "42703", message: "column league_divisions.retired_at does not exist" } }
            : { data: [{ id: t4a.id, tier: 4, pool_index: 0, label: t4a.label }], error: null };
          return Promise.resolve(out).then(res, rej);
        },
      };
      return q;
    },
  };
  const active = await reconcileAiTeamsForPool({ supabase: preMigration, poolId: t4a.id, seed: 2026, deps: DEPS });
  assert.equal(active.targetAi, POOL_TARGET_SIZE);
  assert.equal(selects.length, 2, "præcis ét fallback-kald");
});

test("tier 3 + tier 4-pulje MED ægte manager fyldes til target (managere medregnes)", async () => {
  const pools = seedPools();
  const t3a = poolByTierIndex(pools, 3, 0);
  const t4a = poolByTierIndex(pools, 4, 0);
  const supabase = makeSupabase({
    league_divisions: pools,
    teams: [
      { id: "mgr-3", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 3, league_division_id: t3a.id },
      { id: "mgr-4a", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 4, league_division_id: t4a.id },
      { id: "mgr-4b", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 4, league_division_id: t4a.id },
    ],
    riders: [],
  });

  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  assert.equal(countTeamsInPool(supabase.state, t3a.id), POOL_TARGET_SIZE, "tier-3-pulje med manager fyldt til target");
  assert.equal(countTeamsInPool(supabase.state, t4a.id), POOL_TARGET_SIZE, "tier-4-pulje med 2 managere fyldt til target");
  // 1 manager + 23 AI i t3a; 2 managere + 22 AI i t4a.
  assert.equal(countTeamsInPool(supabase.state, t3a.id, { ai: true }), POOL_TARGET_SIZE - 1);
  assert.equal(countTeamsInPool(supabase.state, t4a.id, { ai: true }), POOL_TARGET_SIZE - 2);
  // Ægte managere røres aldrig.
  assert.equal(countTeamsInPool(supabase.state, t3a.id, { ai: false }), 1);
  assert.equal(countTeamsInPool(supabase.state, t4a.id, { ai: false }), 2);
});

test("idempotent: re-run top-up'er ikke forbi target (ingen duplikering)", async () => {
  const pools = seedPools();
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });
  const afterFirst = supabase.state.teams.length;
  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });
  const afterSecond = supabase.state.teams.length;

  assert.equal(afterSecond, afterFirst, "re-run må ikke skabe nye hold når puljerne er fulde");
  const t1 = poolByTierIndex(pools, 1, 0);
  assert.equal(countTeamsInPool(supabase.state, t1.id), POOL_TARGET_SIZE, "stadig præcis target efter re-run");
});





test("AI-hold får is_ai=true, division=pool.tier og pulje-id; navn har intet AI-præfiks", async () => {
  const pools = seedPools();
  const t1 = poolByTierIndex(pools, 1, 0);
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  const aiTeams = supabase.state.teams.filter((t) => t.league_division_id === t1.id);
  assert.ok(aiTeams.length > 0);
  for (const t of aiTeams) {
    assert.equal(t.is_ai, true, "is_ai=true");
    assert.equal(t.division, 1, "division = pool.tier");
    assert.equal(t.league_division_id, t1.id, "league_division_id = pool.id");
    assert.ok(typeof t.name === "string" && t.name.length > 0, "navn sat");
    // #1775: identifikation sker via is_ai, aldrig via navnet — holdnavnet må
    // ikke starte med "AI" (badget i UI'en er den skelnelige markør).
    assert.ok(!t.name.startsWith("AI "), `navn har intet AI-præfiks: ${t.name}`);
  }
});

test("determinisme: samme seed → samme AI-holdnavne", async () => {
  const pools = seedPools();
  const a = makeSupabase({ league_divisions: seedPools(), teams: [], riders: [] });
  const b = makeSupabase({ league_divisions: seedPools(), teams: [], riders: [] });
  void pools;

  await generateAndAllocateAiTeams({ supabase: a, seed: 4242, deps: DEPS });
  await generateAndAllocateAiTeams({ supabase: b, seed: 4242, deps: DEPS });

  const namesA = a.state.teams.map((t) => t.name).sort();
  const namesB = b.state.teams.map((t) => t.name).sort();
  assert.deepEqual(namesA, namesB, "samme seed → samme navne");
});

test("returnerer et opsummerings-objekt med created/removed pr. kørsel", async () => {
  const pools = seedPools();
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  const summary = await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });

  assert.ok(summary && typeof summary === "object");
  assert.ok(Number.isInteger(summary.created), "summary.created er et heltal");
  assert.ok(Number.isInteger(summary.removed), "summary.removed er et heltal");
  // tier1 (1×24) + tier2 (2×24) + aktive tier 4 A-D (4×24, #5642) = 168 AI-hold ved
  // tom start; tier 3 tom, pensionerede D4 E-H tomme.
  assert.equal(summary.created, POOL_TARGET_SIZE * 7, "1 tier-1 + 2 tier-2 + 4 aktive tier-4-puljer fyldt");
  assert.equal(summary.removed, 0);
  void MAX_DIVISION;
});

// clearAllAiTeams (#1688): bevidst engangs-wipe FØR AI-fyld i relaunchen, så et phantom
// AI-hold (fx prod's "AI" i div 1 med 0 ryttere) ikke overlever. Sletter is_ai-hold +
// deres ryttere; rører aldrig ægte hold.
test("clearAllAiTeams sletter alle AI-hold + deres ryttere; rører ikke ægte hold", async () => {
  const supabase = makeSupabase({
    teams: [
      { id: "ai-1", is_ai: true, league_division_id: 1 },
      { id: "ai-2", is_ai: true, league_division_id: 2 },
      { id: "mgr-1", is_ai: false, league_division_id: 1 },
    ],
    riders: [
      { id: "r-ai1", team_id: "ai-1" },
      { id: "r-ai2", team_id: "ai-2" },
      { id: "r-mgr", team_id: "mgr-1" },
    ],
  });

  const res = await clearAllAiTeams(supabase);

  assert.equal(res.teams, 2, "2 AI-hold slettet");
  assert.deepEqual(supabase.state.teams.map((t) => t.id), ["mgr-1"], "kun ægte hold tilbage");
  assert.deepEqual(supabase.state.riders.map((r) => r.id), ["r-mgr"], "AI-ryttere slettet, ægte rytter bevaret");
});

test("clearAllAiTeams er no-op uden AI-hold", async () => {
  const supabase = makeSupabase({ teams: [{ id: "mgr-1", is_ai: false }], riders: [] });

  const res = await clearAllAiTeams(supabase);

  assert.equal(res.teams, 0);
  assert.deepEqual(supabase.state.teams.map((t) => t.id), ["mgr-1"]);
});

test('relaunch wipe preserves retired teams and their detached rider history',async()=>{
  const supabase=makeSupabase({teams:[
    {id:'archived',is_ai:true,retired_at:'2026-09-01T12:00:00Z'},
    {id:'active',is_ai:true,retired_at:null},
  ],riders:[{id:'old-rider',team_id:null,is_retired:true},{id:'active-rider',team_id:'active'}],
  transfer_offers:[{id:'history',seller_team_id:'archived',rider_id:'old-rider',status:'accepted'}]});
  const result=await clearAllAiTeams(supabase);
  assert.equal(result.teams,1);
  assert.deepEqual(supabase.state.teams.map(t=>t.id),['archived']);
  assert.deepEqual(supabase.state.riders.map(r=>r.id),['old-rider']);
  assert.equal(supabase.state.transfer_offers.length,1);
});

test('relaunch wipe refuses unresolved offer references before deleting any candidate',async()=>{
  const supabase=makeSupabase({teams:[{id:'clean',is_ai:true},{id:'referenced',is_ai:true}],
    riders:[{id:'clean-rider',team_id:'clean'},{id:'referenced-rider',team_id:'referenced'}],
    transfer_offers:[{id:'history',seller_team_id:'referenced',status:'withdrawn'}]});
  await assert.rejects(clearAllAiTeams(supabase),/transfer offers/);
  assert.equal(supabase.state.teams.length,2);
  assert.equal(supabase.state.riders.length,2);
});

// ── #1739 · reconcileAiTeamsForPool: trim AI når et nyt ægte hold rykker ind ────
// Bug'en: trim-logikken (generateAndAllocateAiTeams) kørte KUN ved relaunch, så et
// nyt hold midt i sæsonen efterlod AI-feltet urørt og puljen voksede forbi target.
// reconcileAiTeamsForPool afgrænser delta-logikken til én pulje, så holdoprettelses-
// stien kan trimme uden at scanne hele pyramiden.



// ── #4233 · transfer_offers-FK blokerer trim ──────────────────────────────────
// Sentry CYCLINGZONE-4W, prod 25/8: `transfer_offers.rider_id -> riders` er NO ACTION,
// saa `delete from riders` blev afvist og HELE reconcilen kastede. Trimmen valgte
// kandidater i id-orden UDEN at vide hvilke der var blokerede — og maalt i prod 27/8
// var de to foerste AI-hold i D4-A netop de blokerede, mens 16 trimbare laa lige bagved.
// Puljen stod derfor paa 25 hold mod #2377's krav om praecis 24.





test("#1739 reconcileAiTeamsForPool: første manager i tom entry-pulje top-up'er feltet", async () => {
  // En tom tier-3-pulje fyldes IKKE af generatoren (politik), men når den FØRSTE
  // manager rykker ind skal feltet fyldes op til target (managere medregnes).
  const pools = seedPools();
  const t3b = poolByTierIndex(pools, 3, 1);
  const supabase = makeSupabase({
    league_divisions: pools,
    teams: [
      { id: "lone-mgr", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 3, league_division_id: t3b.id },
    ],
    riders: [],
  });

  const summary = await reconcileAiTeamsForPool({ supabase, poolId: t3b.id, seed: 2026, deps: DEPS });

  assert.equal(summary.created, POOL_TARGET_SIZE - 1, "feltet fyldt op til target (1 manager + 23 AI)");
  assert.equal(summary.removed, 0);
  assert.equal(countTeamsInPool(supabase.state, t3b.id), POOL_TARGET_SIZE, "pulje på target");
  assert.equal(countTeamsInPool(supabase.state, t3b.id, { ai: false }), 1, "manageren bevaret");
});

test("#1739 reconcileAiTeamsForPool: idempotent — no-op når puljen allerede er på target", async () => {
  const pools = seedPools();
  const t3a = poolByTierIndex(pools, 3, 0);
  const supabase = makeSupabase({
    league_divisions: pools,
    teams: [
      { id: "mgr", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 3, league_division_id: t3a.id },
    ],
    riders: [],
  });

  await reconcileAiTeamsForPool({ supabase, poolId: t3a.id, seed: 2026, deps: DEPS });
  const afterFirst = countTeamsInPool(supabase.state, t3a.id);
  const summary = await reconcileAiTeamsForPool({ supabase, poolId: t3a.id, seed: 2026, deps: DEPS });

  assert.equal(summary.created, 0, "re-run skaber intet");
  assert.equal(summary.removed, 0, "re-run fjerner intet");
  assert.equal(countTeamsInPool(supabase.state, t3a.id), afterFirst, "pulje uændret");
  assert.equal(afterFirst, POOL_TARGET_SIZE);
});

test("#1739 reconcileAiTeamsForPool: ukendt/null pulje er no-op (ingen kast)", async () => {
  const pools = seedPools();
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  const missing = await reconcileAiTeamsForPool({ supabase, poolId: 9999, seed: 2026, deps: DEPS });
  assert.equal(missing.created, 0);
  assert.equal(missing.removed, 0);
  assert.equal(missing.tier, null, "ukendt pulje → tier null, ingen handling");
});

// ── #2269 · removeAiTeams må ikke vælge et AI-hold hvis ryttere har entries i et
// IGANGVÆRENDE løb (låst felt) — DB-guarden fra #2074 blokerer hard delete og trimmen
// fejlede så hver gang for puljen (Sentry CYCLINGZONE-20, 15 events / 15 signups).
// Fix: spring låste hold over (næste kandidat i id-orden), og trim færre hvis alle er
// låst (deferred til næste reconcile) i stedet for at kaste. ────────────────────────

// Retirement regressions now exercise the real SQL in aiPoolRetirement.integration.test.js.
// Lås et hold: giv én af dets ryttere en entry i et igangværende løb.
function lockTeamInInflightRace(state, teamId, raceId) {
  if (!state.races) state.races = [];
  if (!state.race_entries) state.race_entries = [];
  if (!state.races.some((r) => r.id === raceId)) {
    state.races.push({ id: raceId, status: "scheduled", stages_completed: 2 });
  }
  const rider = state.riders.find((r) => r.team_id === teamId);
  state.race_entries.push({ rider_id: rider.id, race_id: raceId });
}





// ── #2187 · removeAiTeams markerer udskudte hold pending_removal_at, så en heal-
// sweep kan fuldføre trimmet uden at afvente et nyt signup i SAMME pulje (rod-
// årsagen til at Division 4 B/C blev hængende på 26 hold i stedet for 24). ────────







// ── #2389 · removeAiTeams må ikke slette et hold med UUDBETALTE præmier — sletningen
// kolliderer ellers med auto-prize-sweepen (P0002 midt i payout-ticket) og standings-
// recalc (FK-fejl) (Sentry CYCLINGZONE-26/2E/2F). Samme udskudt-trim-mekanik som
// inflight-guarden; auto-prize sweeper hvert 5. minut, så blokeringen er kortvarig. ──







// ── #2407 Fejl 1 · removeAiTeams må kun markere det FAKTISKE underskud
// (count - toRemove.length) pending_removal_at — ikke hvert blokeret hold loopet
// passerer. Prod 12-15/7: næsten alle AI-hold var præmie-/inflight-blokeret, så
// HELE puljen blev markeret (65 hold i pulje 9/10/11, kun 5 reelt overskud) →
// heal-sweepen ville have tømt puljerne mod 4/4/4. ────────────────────────────────





// ── #1847 · AI-hold-churn må ikke efterlade visningsdøde race_results: rider_id/
// team_id er ON DELETE SET NULL (historik skal overleve churn), så rækker der
// mangler navne-snapshottet skal backfilles FØR rytterne/holdet slettes. Prod-
// evidens 16/7: 4.100 rytter-rækker med rider_id=NULL, alle fra slettede AI-hold —
// display-sikre alene fordi insert-stierne populerede navnene. ────────────────────





// ── #2524 · rider_watchlist har ingen FK-cascade — sletning af en AI-holds
// ryttere (deleteAiTeamById/removeAiTeams/clearAllAiTeams) må notificere +
// rydde enhver ønskeliste-række for netop de ryttere, ikke kun senior-/
// ungdomsauktion-stien i auctionFinalization. ────────────────────────────────



test("#2524 clearAllAiTeams: rydder + notificerer rider_watchlist på tværs af batches", async () => {
  const supabase = makeSupabase({
    teams: [
      { id: "ai-1", name: "AI One", is_ai: true, league_division_id: 1 },
      { id: "ai-2", name: "AI Two", is_ai: true, league_division_id: 1 },
    ],
    riders: [
      { id: "rid-1", team_id: "ai-1", firstname: "First", lastname: "Rytter" },
      { id: "rid-2", team_id: "ai-2", firstname: "Second", lastname: "Rytter" },
    ],
    rider_watchlist: [
      { id: "wl-1", user_id: "user-1", rider_id: "rid-1" },
      { id: "wl-2", user_id: "user-2", rider_id: "rid-2" },
    ],
    notifications: [],
  });

  const res = await clearAllAiTeams(supabase);

  assert.equal(res.teams, 2);
  assert.equal(supabase.state.rider_watchlist.length, 0, "begge watchlist-rækker ryddet");
  assert.equal(supabase.state.notifications.length, 2, "begge watchers notificeret");
});

// ── #2086 · rytter-sletning/-mutation skal blokeres/udskydes mens rytteren er i
// et IGANGVÆRENDE løb — defense-in-depth mod #2074-DB-triggeren for de to
// hard-delete-stier der (modsat removeAiTeams, #2269) IKKE allerede pre-tjekker
// inflight-status: deleteAiTeamById (heal-sweep-retryen) og clearAllAiTeams
// (relaunchens engangs-wipe). ──────────────────────────────────────────────────





test("#2086 clearAllAiTeams: hold med rytter i igangværende løb undlades (ikke slettet) og resten af batchen fuldføres", async () => {
  const supabase = makeSupabase({
    teams: [
      { id: "ai-racing", name: "AI Racing CC", is_ai: true, league_division_id: 1 },
      { id: "ai-safe", name: "AI Safe CC", is_ai: true, league_division_id: 1 },
    ],
    riders: [
      { id: "rid-racing", team_id: "ai-racing", firstname: "Racing", lastname: "Rytter" },
      { id: "rid-safe", team_id: "ai-safe", firstname: "Safe", lastname: "Rytter" },
    ],
  });
  lockTeamInInflightRace(supabase.state, "ai-racing", "race-inflight-1");

  const res = await clearAllAiTeams(supabase);

  assert.equal(res.teams, 1, "kun det sikre hold talt som slettet");
  assert.equal(res.deferred, 1, "det racende hold talt som udskudt");
  assert.ok(supabase.state.teams.some((t) => t.id === "ai-racing"), "det racende hold er IKKE slettet");
  const team = supabase.state.teams.find((t) => t.id === "ai-racing");
  assert.ok(team.pending_removal_at, "det racende hold er markeret pending_removal_at");
  assert.ok(supabase.state.riders.some((r) => r.id === "rid-racing"), "den racende rytter er bevaret");
  assert.ok(!supabase.state.teams.some((t) => t.id === "ai-safe"), "det sikre hold ER slettet");
  assert.ok(!supabase.state.riders.some((r) => r.id === "rid-safe"), "den sikre rytter ER slettet");
});

// ── 2026-06-30 · defaultAllocateSquadForTeam: 24-trup, divisions-kvalitet via
// AI_TIER_FRACTIONS (tier 1/2) eller clamp-vindue (tier 3/4). #2065-postmortem:
// v1 klampede ALLE stats i ét smalt vindue for alle tiers → urealistisk alsidige
// (og dermed grotesk overprissatte) ryttere. Denne test guarder MOD den regression
// ved at kræve reel spredning mellem en rytters stærkeste og svageste evne. ──────
test("defaultAllocateSquadForTeam giver nye AI-hold en AI_SQUAD.TOTAL_SIZE-trup (24) med REALISTISK specialisering for tier 1", async () => {
  const pools = seedPools();
  const t1 = poolByTierIndex(pools, 1, 0);
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  const teamId = "ai-prod-1";
  const insertedIds = await __testables.defaultAllocateSquadForTeam(
    supabase, teamId, { pool: t1, baseSeed: 2026, ordinal: 0 },
  );

  assert.equal(insertedIds.length, AI_SQUAD.TOTAL_SIZE, "TOTAL_SIZE (24) ryttere indsat");
  const teamRiders = supabase.state.riders.filter((r) => r.team_id === teamId);
  assert.equal(teamRiders.length, AI_SQUAD.TOTAL_SIZE, "24 ryttere har team_id sat");

  // #2065-regressionsvagt: en uniformt klampet rytter har næsten ingen spredning
  // mellem stats (v1-bug'en, ~5-8 point, ALLE ryttere). Den ægte arketype-generator
  // (selv domestique-tieren, som dominerer tier-1-blandingen efter v2-fixet) giver
  // hver rytter et speciale (boost) + dæmpede off-type-stats (damp) → mærkbart
  // bredere spredning for langt de fleste. Tærsklen er bevidst lav (10, ikke 15) og
  // kravet 50% (ikke 80%) — den skal fange REGRESSION til uniform clamping, ikke
  // håndhæve en præcis statistisk fordeling.
  //
  // #5269: målingen ligger nu i EVNE-rummet. En nyfødt rytter har ingen stat_*
  // at måle spredning over — han fødes direkte som evner — så vagten ville
  // ellers være blevet tavs præcis dér hvor den skal bide. Tærsklen (10) er
  // uændret: evne- og stat-rummet er den samme lineære skala, blot strakt med
  // faktor 98/35, så en spredning der før krævede ~3,6 stat-point nu kræver 10
  // evne-point — altså et STRENGERE krav, ikke et løsere.
  const spreads = teamRiders.map((r, i) => {
    const row = { ...r, id: r.id ?? `ai-spread-${i}` };
    const vals = isBornFromPriors(row)
      ? birthAbilityKeys().map((k) => deriveBirthAbilities(row, { age: 27 })[k])
      : STAT_KEYS.map((k) => row[k]);
    return Math.max(...vals) - Math.min(...vals);
  });
  const wideSpread = spreads.filter((s) => s >= 10).length;
  assert.ok(wideSpread >= teamRiders.length * 0.5,
    `mindst 50% af ryttere skal have realistisk stat-spredning (≥10) — fik ${wideSpread}/${teamRiders.length}`);

  // #2065-regressionsvagt (kerneincidentet): INGEN rytter må overstige
  // AI_TIER_VALUE_CAP — det var det der gik galt (8,16 mio CZ$ for én "AI-bænk"-
  // rytter). generateAiRiderBatchWithCap garanterer dette ved at forkaste/rerulle.
  for (const r of teamRiders) {
    assert.ok(r.base_value <= AI_TIER_VALUE_CAP[1],
      `${r.firstname} ${r.lastname}: base_value ${r.base_value} overstiger loftet ${AI_TIER_VALUE_CAP[1]}`);
  }

  // 2026-07-01-regressionsvagt: generateFictionalRiders' GUARANTEED-nationalitets-
  // liste (["CN","JP","KR","CO","DZ","ER"]) sikrer repræsentation i EN STOR pulje —
  // men kaldt med count=1 ad gangen bliver "garantien" til HELE resultatet (den
  // forreste nation vinder hver gang). Ramte prod: alle 300 division-1-ryttere
  // fik nationality_code="CN". Kræv mindst 3 DISTINKTE nationer i en 24-trup.
  const distinctNationalities = new Set(teamRiders.map((r) => r.nationality_code));
  assert.ok(distinctNationalities.size >= 3,
    `truppen skal have mindst 3 distinkte nationaliteter — fik ${distinctNationalities.size} (${[...distinctNationalities]})`);

  // 2026-07-01-regressionsvagt (ejer-ønske): ryttertype-klassifikatorens catch-
  // all-skævhed (#1378/#2014) gjorde 249/300 division-1-ryttere til "sprinter" i
  // det oprindelige forsøg. typeShareCap i generateAiRiderBatchWithCap skal give
  // reel variation — kræv mindst 3 distinkte primær-typer i en 24-trup.
  const distinctTypes = new Set(teamRiders.map((r) => r.primary_type));
  assert.ok(distinctTypes.size >= 3,
    `truppen skal have mindst 3 distinkte ryttertyper — fik ${distinctTypes.size} (${[...distinctTypes]})`);
});

// Division 4 (strukturel bund, pre-aktivering) skal stadig give en spilbar, men
// svag, AI-trup — samme TOTAL_SIZE (24), men tier-4-vinduet (lavest i pyramiden).
test("defaultAllocateSquadForTeam bruger tier-4-vinduet for en tier-4-pulje", async () => {
  const pools = seedPools();
  const t4 = poolByTierIndex(pools, 4, 0);
  const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });

  const teamId = "ai-prod-tier4";
  const insertedIds = await __testables.defaultAllocateSquadForTeam(
    supabase, teamId, { pool: t4, baseSeed: 2026, ordinal: 0 },
  );

  assert.equal(insertedIds.length, AI_SQUAD.TOTAL_SIZE, "TOTAL_SIZE (24) ryttere indsat");
  const teamRiders = supabase.state.riders.filter((r) => r.team_id === teamId);
  const { core, tail } = AI_TIER_STAT_WINDOWS[4];
  const lo = Math.min(core.lo, tail.lo);
  const hi = Math.max(core.hi, tail.hi);
  // #5269: vinduet er oversat til et PERSISTERET evne-loft (archetype_draw.birth.cap),
  // fordi en nyfødt rytter ikke har stat_* at klemme. Loftet skal både findes og
  // ligge inden for tier-4-vinduets evne-billede — ellers er division-realismen
  // (tier 4 svagere end tier 3) tavst forsvundet.
  const abilityHi = Math.round(statLevelToAbility(hi));
  for (const r of teamRiders) {
    if (isBornFromPriors(r)) {
      const cap = r.archetype_draw?.birth?.cap;
      assert.ok(Number.isInteger(cap), "tier-4-rytter mangler sit persisterede evne-loft");
      assert.ok(cap <= abilityHi, `evne-loft ${cap} over tier-4-vinduets ${abilityHi}`);
      const abilities = deriveBirthAbilities({ ...r, id: r.id ?? "ai-t4" }, { age: 27 });
      for (const k of birthAbilityKeys()) {
        assert.ok(abilities[k] <= cap, `${k}=${abilities[k]} over det persisterede loft ${cap}`);
      }
      continue;
    }
    for (const k of STAT_KEYS) {
      assert.ok(r[k] >= lo && r[k] <= hi, `${k}=${r[k]} skal være i [${lo},${hi}]`);
    }
  }
  // Sanity: tier-4-vinduet skal være strengt svagere end tier-3's (division-realisme).
  const t3Window = AI_TIER_STAT_WINDOWS[3];
  assert.ok(core.hi < t3Window.core.hi, "tier-4 kerne-loft skal være under tier-3's");
});

// ── #9808 · Nye computerryttere får alder efter den sæson, de skal køre i ──────
const ACTIVE_S6 = [{ id: "s6", number: 6, status: "active" }];
async function newAiSquads({ tier, openingSeasonNumber, seasons = ACTIVE_S6, teams = 6 }) {
  const pool = poolByTierIndex(seedPools(), tier, 0);
  const supabase = makeSupabase({ league_divisions: seedPools(), seasons });
  for (let ordinal = 0; ordinal < teams; ordinal++) {
    await __testables.defaultAllocateSquadForTeam(supabase, `ai-${ordinal}`, { pool, baseSeed: 9808, ordinal, openingSeasonNumber });
  }
  return supabase.state;
}
const agesIn = (riders, season) => riders.map((r) => ageForSeason(r.birthdate, season));

test("#9808 ingen nye computerryttere går på pension i det skifte, de bliver lavet i", async () => {
  for (const tier of [1, 2, 3, 4]) {
    const { riders, rider_derived_abilities: abilities } = await newAiSquads({ tier, openingSeasonNumber: 7 });
    const byRider = new Map(abilities.map((a) => [a.rider_id, a]));
    const ages = agesIn(riders, 7);
    assert.ok(Math.min(...ages) >= 18 && Math.max(...ages) <= oldestAgeSafeFromRetirement(), `D${tier}: ${Math.min(...ages)}-${Math.max(...ages)}`);
    assert.ok(ages.some((a) => a <= 23) && ages.some((a) => a >= 30), `D${tier} har både unge og erfarne`);
    // Skiftets egen regel, ikke kun et aldersinterval. 50 id'er pr. rytter, så rullet ikke er held.
    for (const [i, r] of riders.entries()) for (let roll = 0; roll < 50; roll++) {
      const { retirement } = developRiderSeasonV2({ ...r, id: `${r.id}-${roll}`, age: ages[i] }, byRider.get(r.id), 7, {});
      assert.equal(retirement.retire, false, `D${tier}: ${ages[i]} år`);
    }
  }
});

test("#9808 værdi, type og loft regnes af alderen i den sæson, rytteren skal køre i", async () => {
  for (const tier of [1, 2]) {
    const { riders, rider_derived_abilities: abilities } = await newAiSquads({ tier, openingSeasonNumber: 7 });
    for (const r of riders) assert.ok(r.base_value > 0 && r.base_value <= AI_TIER_VALUE_CAP[tier], `D${tier}: ${r.base_value}`);
    const { riderUpdates, abilities: expected } = await deriveNewRiderRows(makeSupabase(), riders, { seasonNumber: 7, now: "2026-12-26T16:00:00Z" });
    for (const [i, r] of riders.entries()) {
      assert.deepEqual([r.base_value, r.current_production_value, r.primary_type], [riderUpdates[i].base_value, riderUpdates[i].current_production_value, riderUpdates[i].primary_type]);
      assert.deepEqual(abilities.find((a) => a.rider_id === r.id).ability_caps, expected[i].ability_caps);
    }
  }
});

test("#9808 midt i en sæson bruges den aktive sæson, og uden en sæson bruges sæson 1", async () => {
  const running = agesIn((await newAiSquads({ tier: 3 })).riders, 6);
  assert.ok(Math.min(...running) >= 18 && Math.max(...running) <= 39 && running.some((a) => a <= 22));
  const relaunch = agesIn((await newAiSquads({ tier: 3, seasons: [] })).riders, 1);
  assert.deepEqual(relaunch, running);
});

test("#9808 sæsonnummeret når frem gennem begge indgange", async () => {
  const seen = [];
  const deps = { allocateSquadForTeam: async (_s, _t, opts) => { seen.push(opts.openingSeasonNumber); } };
  const supabase = makeSupabase({ league_divisions: seedPools() });
  await reconcileAiTeamsForPool({ supabase, poolId: 1, openingSeasonNumber: 7, deps });
  assert.deepEqual([...new Set(seen)], [7]);
  seen.length = 0;
  await generateAndAllocateAiTeams({ supabase, openingSeasonNumber: 1, deps });
  assert.deepEqual([...new Set(seen)], [1]);
  seen.length = 0;
  supabase.state.teams = [];
  await reconcileAiTeamsForPool({ supabase, poolId: 1, deps });
  assert.deepEqual([...new Set(seen)], [null]);
});

test("#5517: en ungdomspulje i league_divisions får ALDRIG AI-hold (kun seniorpuljer allokeres)", async () => {
  // Efter A2 kan league_divisions rumme U23-/juniorpuljer med samme tier 1-4 som
  // seniorerne. En tier 1-ungdomspulje ville ellers blive fyldt til target, præcis som
  // seniorernes tier 1 (se første test i filen).
  const run = async (youthSquad) => {
    const pools = [...seedPools(), { id: 101, tier: 1, pool_index: 0, label: "U23 Division 1", squad: youthSquad }];
    const supabase = makeSupabase({ league_divisions: pools, teams: [], riders: [] });
    const summary = await generateAndAllocateAiTeams({ supabase, seed: 2026, deps: DEPS });
    return { supabase, summary };
  };

  const youth = await run("u23");
  const control = await run("senior");

  assert.equal(countTeamsInPool(youth.supabase.state, 101), 0, "ingen AI-hold i ungdomspuljen");
  assert.ok(!youth.summary.pools.some((p) => p.pool_id === 101), "ungdomspuljen optræder ikke i opsummeringen");
  assert.ok(control.summary.pools.some((p) => p.pool_id === 101), "kontrol: som seniorpulje står den i opsummeringen");
  assert.equal(countTeamsInPool(youth.supabase.state, 1), POOL_TARGET_SIZE, "seniorernes tier 1 fyldes uændret");
  assert.equal(countTeamsInPool(control.supabase.state, 101), POOL_TARGET_SIZE, "kontrol: mærket 'senior' ville den blive fyldt");
});

test("#9307 prepares startable AI rosters for an extra pool without writing", async () => {
  const supabase = makeSupabase();
  const candidateSquads = await prepareExtraPoolAiTeams(supabase, {
    tier: 3,
    seasonNumber: 6,
    seed: 9307,
    now: "2026-12-08T12:00:00Z",
    derive: async (_supabase, riders) => ({
      profiles: riders.map(({ id }) => ({ rider_id: id })),
      abilities: riders.map(({ id }) => ({ rider_id: id })),
      riderUpdates: riders.map(({ id }) => ({ id, base_value: 100, current_production_value: 100 })),
    }),
  });
  assert.equal(candidateSquads.length, POOL_TARGET_SIZE - 1);
  assert.equal(new Set(candidateSquads.map(({ name }) => name)).size, candidateSquads.length);
  const births = candidateSquads.flatMap(({ births }) => births);
  assert.equal(births.length, candidateSquads.length * AI_SQUAD.TOTAL_SIZE);
  assert.equal(new Set(births.map(({ rider }) => rider.id)).size, births.length);
  for (const { rider, profile, abilities } of births) {
    assert.equal(profile.rider_id, rider.id);
    assert.equal(abilities.rider_id, rider.id);
    assert.equal(rider.base_value, 100);
  }
  assert.deepEqual(supabase.state.teams, []);
  assert.deepEqual(supabase.state.riders, []);
});
