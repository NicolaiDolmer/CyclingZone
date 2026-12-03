// #8967 · comebackPlacement: hjemvendte (bedste division, egne ryttere, 16-reglen)
// og nye managers (kun Division 3/4, færrest menneskehold).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  returningStartTier,
  pickReturningPool,
  pickNewManagerPool,
  summarizePools,
  COMEBACK_BOTTOM_TIER,
  RETURNING_HUMAN_STEP_DOWN,
  RETURNING_D1_MIN_OWN_RIDERS,
} from "./comebackPlacement.js";
import { POOL_TARGET_SIZE } from "./economyConstants.js";

// Pyramide 1/2/2/2. Hver pulje fyldes til 24: `humans[poolId]` menneskehold, resten AI.
const POOLS = [
  { id: 1, tier: 1, pool_index: 0, label: "1A" },
  { id: 2, tier: 2, pool_index: 0, label: "2A" },
  { id: 3, tier: 2, pool_index: 1, label: "2B" },
  { id: 4, tier: 3, pool_index: 0, label: "3A" },
  { id: 5, tier: 3, pool_index: 1, label: "3B" },
  { id: 6, tier: 4, pool_index: 0, label: "4A" },
  { id: 7, tier: 4, pool_index: 1, label: "4B" },
];

function team(poolId, i, overrides = {}) {
  return {
    id: `${overrides.is_ai ? "ai" : "h"}-${poolId}-${i}`,
    league_division_id: poolId,
    is_ai: false,
    is_bank: false,
    is_test_account: false,
    is_frozen: false,
    retired_at: null,
    pending_removal_at: null,
    ...overrides,
  };
}

function world({ humans = {}, size = {}, pools = POOLS, extraTeams = [] } = {}) {
  const teams = [];
  for (const pool of pools) {
    const h = humans[pool.id] ?? 0;
    const total = size[pool.id] ?? POOL_TARGET_SIZE;
    for (let i = 0; i < h; i += 1) teams.push(team(pool.id, i));
    for (let i = h; i < total; i += 1) teams.push(team(pool.id, i, { is_ai: true }));
  }
  return { pools, teams: [...teams, ...extraTeams] };
}

const OWN_OK = RETURNING_D1_MIN_OWN_RIDERS; // 6
const OWN_LOW = RETURNING_D1_MIN_OWN_RIDERS - 1; // 5

// ---------------------------------------------------------------- startdivision

test("returningStartTier: bedste division 1-4, mindst Division 3, uden historik Division 3", () => {
  assert.equal(returningStartTier({ bestDivision: 1, ownSeniorRiders: OWN_OK }).tier, 1);
  assert.equal(returningStartTier({ bestDivision: 2, ownSeniorRiders: OWN_OK }).tier, 2);
  assert.equal(returningStartTier({ bestDivision: 3, ownSeniorRiders: OWN_OK }).tier, 3);
  assert.equal(returningStartTier({ bestDivision: 4, ownSeniorRiders: OWN_OK }).tier, 3);
  assert.equal(returningStartTier({ bestDivision: null, ownSeniorRiders: OWN_OK }).tier, 3);
  assert.equal(returningStartTier({ bestDivision: 9, ownSeniorRiders: OWN_OK }).tier, 3, "ukendt lav division klemmes til gulvet");
});

test("returningStartTier: under 6 egne ryttere aldrig Division 1", () => {
  assert.deepEqual(returningStartTier({ bestDivision: 1, ownSeniorRiders: OWN_LOW }), { tier: 2, cappedFromD1: true });
  assert.deepEqual(returningStartTier({ bestDivision: 1, ownSeniorRiders: 0 }), { tier: 2, cappedFromD1: true });
  assert.deepEqual(returningStartTier({ bestDivision: 1, ownSeniorRiders: OWN_OK }), { tier: 1, cappedFromD1: false });
  // Loftet rammer kun Division 1.
  assert.deepEqual(returningStartTier({ bestDivision: 2, ownSeniorRiders: 0 }), { tier: 2, cappedFromD1: false });
  assert.deepEqual(returningStartTier({ bestDivision: 3, ownSeniorRiders: 0 }), { tier: 3, cappedFromD1: false });
});

// ---------------------------------------------------------------- hjemvendte: under 16

test("pickReturningPool: under 16 menneskehold lander holdet i sin bedste division (1-4)", () => {
  const w = world({ humans: { 1: 15, 2: 15, 3: 10, 4: 3, 5: 1, 6: 10, 7: 9 } });
  assert.equal(pickReturningPool({ bestDivision: 1, ownSeniorRiders: OWN_OK, ...w }).poolId, 1);
  const d2 = pickReturningPool({ bestDivision: 2, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([d2.tier, d2.poolId, d2.reason], [2, 3, "target"], "færrest menneskehold i Division 2: 2B");
  const d3 = pickReturningPool({ bestDivision: 3, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([d3.tier, d3.poolId], [3, 5]);
  const d4 = pickReturningPool({ bestDivision: 4, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([d4.tier, d4.poolId], [3, 5], "bedste division 4 → mindst Division 3");
});

test("pickReturningPool: under 6 egne ryttere og bedste division 1 → Division 2", () => {
  const w = world({ humans: { 1: 10, 2: 5, 3: 8 } });
  const p = pickReturningPool({ bestDivision: 1, ownSeniorRiders: OWN_LOW, ...w });
  assert.deepEqual([p.tier, p.poolId, p.cappedFromD1], [2, 2, true]);
});

// ---------------------------------------------------------------- hjemvendte: 16-reglen

test("pickReturningPool: 16 menneskehold i målgruppen → én lavere, også med 6+ egne ryttere", () => {
  const w = world({ humans: { 1: RETURNING_HUMAN_STEP_DOWN, 2: 12, 3: 10 } });
  const p = pickReturningPool({ bestDivision: 1, ownSeniorRiders: 20, ...w });
  assert.deepEqual([p.tier, p.poolId, p.reason, p.steppedDownForHumans], [2, 3, "human_step_down", true]);
});

test("pickReturningPool: 15 menneskehold i målgruppen → bliver", () => {
  const w = world({ humans: { 1: RETURNING_HUMAN_STEP_DOWN - 1 } });
  const p = pickReturningPool({ bestDivision: 1, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([p.tier, p.reason], [1, "target"]);
});

test("pickReturningPool: 16-reglen ser kun på målgruppen (færrest menneskehold i divisionen)", () => {
  const w = world({ humans: { 2: 20, 3: 15 } });
  const p = pickReturningPool({ bestDivision: 2, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([p.tier, p.poolId], [2, 3], "2B har 15 → ingen nedrykning");
});

test("pickReturningPool: under 6 egne ryttere + 16 i Division 2 → Division 3", () => {
  const w = world({ humans: { 2: 16, 3: 17 } });
  const p = pickReturningPool({ bestDivision: 1, ownSeniorRiders: OWN_LOW, ...w });
  assert.deepEqual([p.tier, p.cappedFromD1, p.steppedDownForHumans], [3, true, true]);
});

test("pickReturningPool: 16-reglen går aldrig under Division 3", () => {
  const w = world({ humans: { 4: 20, 5: 18 } });
  const p = pickReturningPool({ bestDivision: 3, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([p.tier, p.poolId, p.reason], [3, 5, "target"]);
});

test("pickReturningPool: 16-reglen tager højst ét trin", () => {
  const w = world({ humans: { 1: 16, 2: 16, 3: 16 } });
  const p = pickReturningPool({ bestDivision: 1, ownSeniorRiders: OWN_OK, ...w });
  assert.equal(p.tier, 2, "Division 1 fuld af mennesker → 2, selvom Division 2 også har 16");
});

// ---------------------------------------------------------------- hjemvendte: ingen plads

test("pickReturningPool: ingen plads i divisionen → én ned (som før #8967)", () => {
  const w = world({ humans: { 1: 24 } }); // Division 1: 24 mennesker, ingen AI
  const p = pickReturningPool({ bestDivision: 1, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([p.tier, p.reason], [2, "no_room_step_down"]);
});

test("pickReturningPool: ingen plads fra Division 3 og ned → bundens mindst fyldte gruppe", () => {
  const w = world({ humans: { 4: 24, 5: 24, 6: 24, 7: 24 } });
  const p = pickReturningPool({ bestDivision: 3, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([p.tier, p.reason], [COMEBACK_BOTTOM_TIER, "bottom_fallback"]);
});

test("pickReturningPool: en Division 3-gruppe uden mennesker og uden AI har plads og vælges", () => {
  const w = world({ humans: { 4: 3 }, size: { 5: 0 } });
  const p = pickReturningPool({ bestDivision: 3, ownSeniorRiders: OWN_OK, ...w });
  assert.deepEqual([p.poolId, p.humans, p.aiSlots], [5, 0, 0]);
});

test("pickReturningPool: pensionerede puljer og ungdomspuljer er aldrig et mål", () => {
  const pools = [
    ...POOLS,
    { id: 30, tier: 3, pool_index: 2, label: "3C", retired_at: "2026-09-27T00:00:00Z" },
    { id: 31, tier: 3, pool_index: 0, label: "U23", squad: "u23" },
  ];
  const w = world({ pools, humans: { 4: 2, 5: 2 }, size: { 30: 0, 31: 0 } });
  const p = pickReturningPool({ bestDivision: 3, ownSeniorRiders: OWN_OK, ...w });
  assert.ok([4, 5].includes(p.poolId));
});

test("pickReturningPool: et AI-hold der allerede er lovet væk, tæller ikke som computerplads", () => {
  const pools = [{ id: 9, tier: 3, pool_index: 0 }];
  const teams = [
    ...Array.from({ length: 23 }, (_, i) => team(9, i)),
    team(9, 99, { is_ai: true, pending_removal_at: "2026-12-01T00:00:00Z" }),
    team(9, 98, { is_ai: true }),
  ];
  const [s] = summarizePools({ pools, teams });
  assert.deepEqual([s.humans, s.aiSlots, s.occupancy, s.hasRoom], [23, 1, 24, true]);
});

test("pickReturningPool: ingen seniorpuljer → null", () => {
  assert.equal(pickReturningPool({ bestDivision: 3, pools: [], teams: [] }), null);
});

// ---------------------------------------------------------------- nye managers

test("pickNewManagerPool: gruppen med færrest menneskehold i Division 3 eller 4, aldrig 1 eller 2", () => {
  const w = world({ humans: { 1: 0, 2: 0, 3: 0, 4: 3, 5: 1, 6: 10, 7: 9 } });
  const p = pickNewManagerPool(w);
  assert.deepEqual([p.tier, p.poolId], [3, 5]);
});

test("pickNewManagerPool: Division 4 vinder, når den har færre menneskehold", () => {
  const w = world({ humans: { 4: 5, 5: 4, 6: 2, 7: 3 } });
  assert.deepEqual([pickNewManagerPool(w).tier, pickNewManagerPool(w).poolId], [4, 6]);
});

test("pickNewManagerPool: Division 3 og 4 lige → Division 3", () => {
  const w = world({ humans: { 4: 2, 5: 2, 6: 2, 7: 2 } });
  assert.deepEqual([pickNewManagerPool(w).tier, pickNewManagerPool(w).poolId], [3, 4]);
});

test("pickNewManagerPool: tomme Division 1/2-grupper er aldrig et mål", () => {
  const w = world({ humans: { 4: 9, 5: 9, 6: 9, 7: 9 }, size: { 1: 0, 2: 0, 3: 0 } });
  assert.ok([3, 4].includes(pickNewManagerPool(w).tier));
});

test("pickNewManagerPool: AI, test, frosne og banken tæller ikke som menneskehold", () => {
  const w = world({ humans: { 4: 1, 5: 2, 6: 9, 7: 9 } });
  // 3A får to "falske" menneskehold oveni; den har stadig færrest rigtige.
  w.teams.push(
    team(4, 50, { is_test_account: true }),
    team(4, 51, { is_frozen: true }),
    team(4, 52, { is_bank: true }),
  );
  assert.equal(pickNewManagerPool(w).poolId, 4);
});

test("pickNewManagerPool: ingen plads i Division 3/4 → mindst fyldte Division 4-gruppe", () => {
  const w = world({ humans: { 4: 24, 5: 24, 6: 24, 7: 24 } });
  const p = pickNewManagerPool(w);
  assert.deepEqual([p.tier, p.reason], [4, "bottom_fallback"]);
});

test("pickNewManagerPool: ingen puljer → null", () => {
  assert.equal(pickNewManagerPool({ pools: [], teams: [] }), null);
});
