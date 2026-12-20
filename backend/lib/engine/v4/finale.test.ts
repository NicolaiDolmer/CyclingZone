// backend/lib/engine/v4/finale.test.ts
// Race Engine v4 F2 (#4030): M4 kontrakt-tests + property-test for finale.ts.
// SSOT: docs/superpowers/specs/2026-08-21-race-engine-v4-f2-core-design.md §4,
// mor-spec 2026-08-20-race-engine-v4-intra-stage-design.md §3.2/§4 M4.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";

import {
  bunchCatchWindowSeconds,
  computeFinaleAbilityScore,
  effortFinaleTerm,
  finaleHook,
  isBunchCatchRoute,
  isBunchSizedChaseGroup,
} from "./finale.ts";
import { makeHookCtx } from "./testUtils/makeHookCtx.ts";
import { DEFAULT_MECHANIC_HOOKS, runSegmentLoop } from "./segmentLoop.ts";
import { EFFORT_GAIN_EXTRA_TUNING, FINALE_EXTRA_TUNING, RACE_V4_TUNING } from "./tuning.ts";
import type {
  AbilityKey,
  EffortLevel,
  Entrant,
  EngineState,
  FinaleType,
  RaceGroup,
  RiderState,
  RouteV2,
  Segment,
  SegmentHookContext,
  SegmentKind,
  StageInput,
} from "./types.ts";

// ── Faelles fixtures (samme moenster som groups.test.ts) ──────────────────────

const ABILITY_KEYS: AbilityKey[] = [
  "climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch",
  "endurance", "recovery", "durability", "descending", "cobblestone",
  "positioning", "aggression", "tactics",
];

function abilities(overrides: Partial<Record<AbilityKey, number>> = {}): Record<AbilityKey, number> {
  const out = {} as Record<AbilityKey, number>;
  for (const key of ABILITY_KEYS) out[key] = overrides[key] ?? 50;
  return out;
}

function makeEntrant(riderId: string, ab: Record<AbilityKey, number>): Entrant {
  return { rider_id: riderId, abilities: ab, role: "free_role", effort: "normal", condition: 1 };
}

function makeRiderState(riderId: string, groupId: string, args: Partial<RiderState> = {}): RiderState {
  return {
    rider_id: riderId,
    group_id: groupId,
    cp: 0.5,
    wprimeMax: 1,
    wprime: 1,
    dayform: 0,
    seconds_over_cp: 0,
    work_norm: 0,
    incidents: 0,
    status: "racing",
    time_seconds: 0,
    ...args,
  };
}

const FINALE_SEGMENT: Segment = { kind: "flat", from_km: 149, to_km: 150 };

function makeCtx(args: {
  entrants: Record<string, Entrant>;
  finaleType?: FinaleType | null;
  profileType?: RouteV2["profile_type"];
  segment?: Segment;
  seed?: string;
}): SegmentHookContext {
  const segment = args.segment ?? FINALE_SEGMENT;
  const route: RouteV2 = {
    distance_km: 150,
    profile_type: args.profileType ?? "hilly",
    finale_type: args.finaleType ?? null,
    segments: [segment],
    weather: { kind: "sun", wind_exposure: 0.1 },
    waypoints: [],
  };
  // #4949: ctx spejler segmentLoop.ts's noegling (segment-noeglet rngFor).
  return makeHookCtx({
    segment,
    segmentIndex: 0,
    route,
    entrants: args.entrants,
    tuning: RACE_V4_TUNING,
    seed: args.seed ?? "finale-test-seed",
  });
}

function buildState(groups: RaceGroup[], riders: Record<string, RiderState>): EngineState {
  return { km: 149, groups, riders, virtual_gc: Object.fromEntries(Object.keys(riders).map((id) => [id, 0])) };
}

// ── Kontrakt-test 1: forspring + reserve ⇒ sejr, medmindre indhentet ──────────

test("finaleHook: solo-forspring med W'-reserve overlever svag/traet jagtgruppe og vinder", () => {
  const soloAbilities = abilities({ tempo: 99, endurance: 99, durability: 99 });
  const chaseAbilities = abilities({ tempo: 1, endurance: 1, aggression: 1 });

  const entrants: Record<string, Entrant> = { solo1: makeEntrant("solo1", soloAbilities) };
  const chaseIds = ["c1", "c2", "c3"];
  for (const id of chaseIds) entrants[id] = makeEntrant(id, chaseAbilities);

  const riders: Record<string, RiderState> = {
    solo1: makeRiderState("solo1", "solo-lead", { wprime: 1, wprimeMax: 1 }), // fuld reserve
    ...Object.fromEntries(chaseIds.map((id) => [id, makeRiderState(id, "peloton-0", { wprime: 0.1, wprimeMax: 1 })])),
  };

  const groups: RaceGroup[] = [
    { id: "solo-lead", kind: "solo", rider_ids: ["solo1"], gap_seconds: 0, cohesion: 1 },
    { id: "peloton-0", kind: "peloton", rider_ids: chaseIds, gap_seconds: 30, cohesion: 1 },
  ];

  const state = buildState(groups, riders);
  const ctx = makeCtx({ entrants, finaleType: "punch", segment: { kind: "flat", from_km: 149, to_km: 150 } });

  const result = finaleHook(state, ctx);

  const winnerGroup = result.state.groups.find((g) => g.rider_ids.includes("solo1"))!;
  assert.equal(winnerGroup.gap_seconds, 0, "forspringsrytteren skal stadig staa forrest (gap 0)");
  assert.equal(winnerGroup.rider_ids.length, 1, "chasegruppen maa IKKE vaere smeltet ind i vinderens gruppe");

  const chaseGroup = result.state.groups.find((g) => chaseIds.every((id) => g.rider_ids.includes(id)));
  assert.ok(chaseGroup, "chasegruppen skal stadig eksistere som selvstaendig gruppe (ikke indhentet)");
  assert.ok(chaseGroup!.gap_seconds >= RACE_V4_TUNING.groups.mergeThresholdSeconds, "chasegruppens gap skal vaere over merge-taerskel (reelt tabt tid)");

  // #5577: en solosejr er ingen spurt — filmen skrev "taet mellem X og
  // forfoelgerne" her. Afgoerelsen baeres nu af et finale_attack med rytteren.
  assert.equal(result.events.find((e) => e.type === "sprint_decided"), undefined, "ingen sprint_decided ved en solosejr");
  const decided = result.events.find((e) => e.params.kind === "stage_decided")!;
  assert.equal(decided.type, "finale_attack");
  assert.equal(decided.params.rider_id, "solo1");
  assert.equal(decided.params.win_type, "solo_win");

  const attackEvent = result.events.find((e) => e.type === "finale_attack");
  assert.ok(attackEvent, "finale_attack skal emitteres naar et forspring baeres helt i maal");
});

test("finaleHook: staerk/frisk jagtgruppe indhenter svagt/traet forspring (maalbar mekanik)", () => {
  const soloAbilities = abilities({ tempo: 1, endurance: 1, durability: 1 });
  const chaseAbilities = abilities({ tempo: 99, endurance: 99, aggression: 99 });

  const entrants: Record<string, Entrant> = { solo1: makeEntrant("solo1", soloAbilities) };
  const chaseIds = ["c1", "c2"];
  for (const id of chaseIds) entrants[id] = makeEntrant(id, chaseAbilities);

  const riders: Record<string, RiderState> = {
    solo1: makeRiderState("solo1", "solo-lead", { wprime: 0.1, wprimeMax: 1 }),
    ...Object.fromEntries(chaseIds.map((id) => [id, makeRiderState(id, "chase-1", { wprime: 1, wprimeMax: 1 })])),
  };

  const groups: RaceGroup[] = [
    { id: "solo-lead", kind: "solo", rider_ids: ["solo1"], gap_seconds: 0, cohesion: 1 },
    { id: "chase-1", kind: "chase", rider_ids: chaseIds, gap_seconds: 5, cohesion: 1 },
  ];

  const state = buildState(groups, riders);
  const ctx = makeCtx({ entrants, segment: { kind: "flat", from_km: 145, to_km: 150 } });

  const result = finaleHook(state, ctx);

  // Indhentning bevises ved at solo1 IKKE laengere er den ryttere man finder i
  // fronten (gap 0) — den friske/staerke jagtgruppe overhaler ham i placerings-
  // opgoeret, i stedet for at solo1 blot beholder et uroert "reelt" forspring.
  const frontGroup = result.state.groups.find((g) => g.gap_seconds === 0)!;
  assert.ok(frontGroup, "der skal vaere en frontgruppe med gap 0");
  assert.ok(!frontGroup.rider_ids.includes("solo1"), "solo1 skal vaere overhalet, ikke staa forrest efter indhentning");
  assert.ok(chaseIds.every((id) => frontGroup.rider_ids.includes(id)), "den staerke jagtgruppe skal ligge forrest efter indhentning");

  const allContenderIds = result.state.groups.flatMap((g) => g.rider_ids);
  assert.deepEqual(new Set(allContenderIds), new Set(["solo1", "c1", "c2"]), "alle tre ryttere skal indgaa i placerings-opgoeret");

  // Ingen gruppe maa bevare det oprindelige uroerte 5s-forspring — det er netop
  // det den maalbare mekanik lukkede.
  assert.ok(!result.state.groups.some((g) => g.gap_seconds === 5), "det oprindelige urørte forspring maa ikke overleve");
});

// ── Kontrakt-test 2: punch-evne rangkorrelerer med placering (finale_type punch) ─

test("finaleHook: placering foelger 1:1 den punch-vaegtede evne ved finale_type 'punch'", () => {
  const riderIds = Array.from({ length: 15 }, (_, i) => `p${i}`);
  const entrants: Record<string, Entrant> = {};
  const riders: Record<string, RiderState> = {};
  for (let i = 0; i < riderIds.length; i++) {
    const skill = 5 + i * 6; // unikke, stigende vaerdier 5..89
    entrants[riderIds[i]] = makeEntrant(
      riderIds[i],
      abilities({ punch: skill, acceleration: skill, climbing: skill, tactics: skill }),
    );
    // identisk reserve for alle -> reserve-bidraget kan ikke forstyrre korrelationen
    riders[riderIds[i]] = makeRiderState(riderIds[i], "peloton-0", { wprime: 0.6, wprimeMax: 1 });
  }

  const groups: RaceGroup[] = [{ id: "peloton-0", kind: "peloton", rider_ids: riderIds, gap_seconds: 0, cohesion: 1 }];
  const state = buildState(groups, riders);
  const ctx = makeCtx({ entrants, finaleType: "punch" });

  const result = finaleHook(state, ctx);

  const orderedByGap = [...result.state.groups]
    .sort((a, b) => a.gap_seconds - b.gap_seconds)
    .flatMap((g) => g.rider_ids);
  const expectedOrder = [...riderIds].reverse(); // hoejeste skill (p14) foerst

  assert.deepEqual(orderedByGap, expectedOrder, "raekkefoelgen skal matche punch-evnen praecis (ingen ties i denne fixture)");
});

// ── Kontrakt-test 3: gruppe-tids-invarianten holdes (fuld segment-loop) ────────

const SEGMENT_KINDS: SegmentKind[] = ["flat", "rolling", "climb", "descent", "cobbles"];
const FINALE_TYPES: (FinaleType | null)[] = [null, "bunch_sprint", "reduced_sprint", "punch", "breakaway", "descent", "long_climb", "solo_tt"];

function buildLastSegment(kind: SegmentKind, fromKm: number, toKm: number): Segment {
  switch (kind) {
    case "climb":
      return { kind, from_km: fromKm, to_km: toKm, category: "2", avg_gradient: 6, top_elevation_m: 900 };
    case "descent":
      return { kind, from_km: fromKm, to_km: toKm, technicality: 2 };
    case "cobbles":
      return { kind, from_km: fromKm, to_km: toKm, sector_name: "Test Sector", stars: 3 };
    default:
      return { kind, from_km: fromKm, to_km: toKm };
  }
}

function buildStartlist(count: number, matrix: Record<AbilityKey, number>[]): Entrant[] {
  return Array.from({ length: count }, (_, i) => ({
    rider_id: `r${i}`,
    abilities: matrix[i],
    role: "free_role" as const,
    effort: "normal" as const,
    condition: 1,
  }));
}

const abilitiesArb: fc.Arbitrary<Record<AbilityKey, number>> = fc
  .array(fc.integer({ min: 0, max: 99 }), { minLength: ABILITY_KEYS.length, maxLength: ABILITY_KEYS.length })
  .map((values) => {
    const out = {} as Record<AbilityKey, number>;
    ABILITY_KEYS.forEach((key, i) => (out[key] = values[i]));
    return out;
  });

const stageInputArb: fc.Arbitrary<StageInput> = fc
  .tuple(
    fc.integer({ min: 4, max: 24 }),
    fc.constantFrom(...SEGMENT_KINDS),
    fc.integer({ min: 1, max: 15 }),
    fc.constantFrom(...FINALE_TYPES),
    fc.string({ minLength: 1, maxLength: 16 }),
  )
  .chain(([count, lastKind, lastLen, finaleType, seed]) =>
    fc.array(abilitiesArb, { minLength: count, maxLength: count }).map((matrix) => {
      const lastSegment = buildLastSegment(lastKind, 10, 10 + lastLen);
      const route: RouteV2 = {
        distance_km: 10 + lastLen,
        profile_type: "hilly",
        finale_type: finaleType,
        segments: [{ kind: "flat", from_km: 0, to_km: 10 }, lastSegment],
        weather: { kind: "sun", wind_exposure: 0.2 },
        waypoints: [],
      };
      const input: StageInput = {
        route,
        startlist: buildStartlist(count, matrix),
        orders: [],
        seed,
        tuning: RACE_V4_TUNING,
      };
      return input;
    }),
  );

test("finaleHook: gruppe-tids-invarianten holdes gennem hele segment-loopet (fast-check, 200 runs)", async () => {
  await fc.assert(
    fc.property(stageInputArb, (input) => {
      const { state } = runSegmentLoop(input, {
        climbSelection: DEFAULT_MECHANIC_HOOKS.climbSelection,
        descent: DEFAULT_MECHANIC_HOOKS.descent,
        finale: finaleHook,
        breakaway: DEFAULT_MECHANIC_HOOKS.breakaway,
      });
      const timeByGroup = new Map<string, number>();
      for (const rider of Object.values(state.riders)) {
        const existing = timeByGroup.get(rider.group_id);
        if (existing === undefined) {
          timeByGroup.set(rider.group_id, rider.time_seconds);
        } else {
          assert.equal(rider.time_seconds, existing, `rider ${rider.rider_id} i gruppe ${rider.group_id} afviger fra gruppens tid`);
        }
      }
    }),
    { numRuns: 200 },
  );
});

test("finaleHook: determinisme - samme input giver byte-identisk hook-output", () => {
  const entrants: Record<string, Entrant> = {
    a: makeEntrant("a", abilities({ punch: 70 })),
    b: makeEntrant("b", abilities({ punch: 40 })),
  };
  const riders: Record<string, RiderState> = {
    a: makeRiderState("a", "peloton-0", { wprime: 0.7, wprimeMax: 1 }),
    b: makeRiderState("b", "peloton-0", { wprime: 0.7, wprimeMax: 1 }),
  };
  const groups: RaceGroup[] = [{ id: "peloton-0", kind: "peloton", rider_ids: ["a", "b"], gap_seconds: 0, cohesion: 1 }];
  const state = buildState(groups, riders);
  const ctx = makeCtx({ entrants, finaleType: "punch" });

  const r1 = finaleHook(state, ctx);
  const r2 = finaleHook(state, ctx);
  assert.deepEqual(r1, r2);
});

// ── Property-test: monotoni i finale-score paa den testede evne (fast-check, 200 runs) ─

const PUNCH_DEMAND = RACE_V4_TUNING.finale.demandVectorByFinaleType.punch!;
const DEMAND_KEYS = Object.keys(PUNCH_DEMAND) as AbilityKey[];

test("computeFinaleAbilityScore: monotont ikke-faldende i enhver enkelt evne i demandVector (fast-check, 200 runs)", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom(...DEMAND_KEYS),
      fc.integer({ min: 0, max: 99 }),
      fc.integer({ min: 0, max: 99 }),
      (key, baseValue, delta) => {
        const lower = baseValue;
        const higher = Math.min(99, baseValue + delta);
        const baseAbilities = abilities();
        const abilitiesLow = { ...baseAbilities, [key]: lower };
        const abilitiesHigh = { ...baseAbilities, [key]: higher };

        const scoreLow = computeFinaleAbilityScore(abilitiesLow, 0.5, PUNCH_DEMAND, 0.15);
        const scoreHigh = computeFinaleAbilityScore(abilitiesHigh, 0.5, PUNCH_DEMAND, 0.15);

        assert.ok(scoreHigh >= scoreLow - 1e-9, `score faldt da ${key} steg fra ${lower} til ${higher}: ${scoreLow} -> ${scoreHigh}`);
      },
    ),
    { numRuns: 200 },
  );
});

// ── #4914: feltets antals-fordel i massefinalen ──────────────────────────────

test("bunchCatchWindowSeconds: 0 uden antals-fordel, fuldt vindue ved referenceforholdet, monotont derimellem", async () => {
  assert.equal(bunchCatchWindowSeconds(10, 10, 120, 2), 0, "lige store grupper => ingen antals-fordel");
  assert.equal(bunchCatchWindowSeconds(5, 10, 120, 2), 0, "faerre jagende end flygtende => ingen antals-fordel");
  assert.equal(bunchCatchWindowSeconds(20, 10, 120, 2), 120, "referenceforholdet giver det fulde vindue");
  assert.equal(bunchCatchWindowSeconds(200, 10, 120, 2), 120, "vinduet er clampet — vokser aldrig ud over loftet");
  assert.equal(bunchCatchWindowSeconds(0, 10, 120, 2), 0);
  assert.equal(bunchCatchWindowSeconds(10, 0, 120, 2), 0);

  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 400 }),
      fc.integer({ min: 1, max: 400 }),
      fc.integer({ min: 1, max: 200 }),
      (chaseLow, extra, defenders) => {
        const lower = bunchCatchWindowSeconds(chaseLow, defenders, 120, 2);
        const higher = bunchCatchWindowSeconds(chaseLow + extra, defenders, 120, 2);
        // Flere jagende maa ALDRIG give et mindre vindue (styrke-neutralitet:
        // leddet giver feltet dets antal, det traekker aldrig fra fronten).
        assert.ok(higher >= lower - 1e-9);
      },
    ),
    { numRuns: 200 },
  );
});

test("isBunchCatchRoute: kun massefinale paa flad/rullende profil", () => {
  assert.equal(isBunchCatchRoute({ finale_type: "bunch_sprint", profile_type: "flat" }), true);
  assert.equal(isBunchCatchRoute({ finale_type: "reduced_sprint", profile_type: "rolling" }), true);
  assert.equal(isBunchCatchRoute({ finale_type: null, profile_type: "flat" }), true, "uklassificeret flad rute falder tilbage paa profilen");
  assert.equal(isBunchCatchRoute({ finale_type: "reduced_sprint", profile_type: "hilly" }), false, "kuperet massespurt er selektiv");
  assert.equal(isBunchCatchRoute({ finale_type: "reduced_sprint", profile_type: "cobbles" }), false, "brosten er selektiv");
  assert.equal(isBunchCatchRoute({ finale_type: "long_climb", profile_type: "high_mountain" }), false);
  assert.equal(isBunchCatchRoute({ finale_type: "breakaway", profile_type: "flat" }), false, "flad udbrudsfinale er ikke et samlet feltopgoer");
});

/**
 * Fixture til antals-testene: et lille, STAERKT udbrud i front og en stor,
 * SVAG peloton bagude. Jagt-formlen alene lukker intet hul her (chasePower <
 * leadDefend => netClosingPower clampet til 0) — kun antals-vinduet kan.
 */
function buildBreakVsPelotonState(gapSeconds: number) {
  const breakIds = ["b1", "b2", "b3"];
  const pelotonIds = Array.from({ length: 30 }, (_, i) => `p${i}`);
  const entrants: Record<string, Entrant> = {};
  for (const id of breakIds) entrants[id] = makeEntrant(id, abilities({ tempo: 99, endurance: 99, durability: 99, sprint: 99 }));
  for (const id of pelotonIds) entrants[id] = makeEntrant(id, abilities({ tempo: 1, endurance: 1, aggression: 1, sprint: 1 }));

  const riders: Record<string, RiderState> = {
    ...Object.fromEntries(breakIds.map((id) => [id, makeRiderState(id, "breakaway-0", { wprime: 1, wprimeMax: 1 })])),
    ...Object.fromEntries(pelotonIds.map((id) => [id, makeRiderState(id, "peloton-0", { wprime: 0.1, wprimeMax: 1 })])),
  };

  const groups: RaceGroup[] = [
    { id: "breakaway-0", kind: "breakaway", rider_ids: breakIds, gap_seconds: 0, cohesion: 1 },
    { id: "peloton-0", kind: "peloton", rider_ids: pelotonIds, gap_seconds: gapSeconds, cohesion: 1 },
  ];
  return { entrants, riders, groups, breakIds, pelotonIds };
}

test("finaleHook (#4914): feltet henter et lille udbrud inden for antals-vinduet paa en flad massefinale", () => {
  const gap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds / 2;
  const { entrants, riders, groups, breakIds, pelotonIds } = buildBreakVsPelotonState(gap);

  const result = finaleHook(buildState(groups, riders), makeCtx({
    entrants,
    finaleType: "bunch_sprint",
    profileType: "flat",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  assert.equal(result.state.groups.length, 1, "hele feltet skal ankomme som ÉN klump");
  const bunch = result.state.groups[0];
  assert.equal(bunch.gap_seconds, 0);
  assert.equal(bunch.rider_ids.length, breakIds.length + pelotonIds.length, "ingen rytter maa falde ud af opgoerelsen");
  // #5577: hele feltet i maal sammen paa en massefinale ER en massespurt.
  const sprintDecided = result.events.find((e) => e.type === "sprint_decided")!;
  assert.equal(sprintDecided.params.win_type, "sprint_win");
  assert.equal(result.events.filter((e) => typeof e.params.win_type === "string").length, 1, "finalen afgoer etapen praecis én gang");
});

test("finaleHook (#4914): samme felt paa en SELEKTIV finale beholder udbruddets forspring", () => {
  const gap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds / 2;
  const { entrants, riders, groups, breakIds } = buildBreakVsPelotonState(gap);

  const result = finaleHook(buildState(groups, riders), makeCtx({
    entrants,
    finaleType: "punch",
    profileType: "hilly",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  const winnerGroup = result.state.groups.find((g) => g.rider_ids.some((id) => breakIds.includes(id)))!;
  assert.ok(winnerGroup.rider_ids.every((id) => breakIds.includes(id)), "peloton'en maa IKKE smelte ind paa en selektiv finale");
  const chase = result.state.groups.find((g) => g.rider_ids.includes("p0"))!;
  assert.ok(chase.gap_seconds > RACE_V4_TUNING.groups.mergeThresholdSeconds, "peloton'en taber reel tid");
  // #5577: udbruddet holder paa en selektiv finale = taet finish. De tre
  // udbrydere er ens og deler vindertier, saa ingen navngives som angriber.
  const decided = result.events.find((e) => e.params.kind === "stage_decided")!;
  assert.equal(decided.params.win_type, "close_win");
  assert.ok(breakIds.includes(String(decided.params.winner_rider_id)));
});

test("finaleHook (#5577): to ryttere med lige score deler vindertier paa en selektiv finale — ingen navngives som angriber", () => {
  const twin = abilities({ tempo: 80, endurance: 80, durability: 80, sprint: 80, acceleration: 80, climbing: 80, punch: 80 });
  const entrants: Record<string, Entrant> = { t1: makeEntrant("t1", twin), t2: makeEntrant("t2", twin) };
  const riders: Record<string, RiderState> = {
    t1: makeRiderState("t1", "front-0", { wprime: 1, wprimeMax: 1 }),
    t2: makeRiderState("t2", "front-0", { wprime: 1, wprimeMax: 1 }),
  };
  const groups: RaceGroup[] = [{ id: "front-0", kind: "peloton", rider_ids: ["t1", "t2"], gap_seconds: 0, cohesion: 1 }];

  const result = finaleHook(buildState(groups, riders), makeCtx({
    entrants,
    finaleType: "punch",
    profileType: "hilly",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  const winnerGroup = result.state.groups.find((g) => g.rider_ids.includes("t1"))!;
  assert.deepEqual([...winnerGroup.rider_ids].sort(), ["t1", "t2"], "lige score => samme tier");
  const decided = result.events.find((e) => e.params.kind === "stage_decided")!;
  assert.equal(decided.params.win_type, "close_win");
  assert.equal(decided.params.rider_id, undefined, "ingen koerte fra den anden");
  assert.ok(["t1", "t2"].includes(String(decided.params.winner_rider_id)));
});

test("finaleHook (#4914): et stort nok forspring koerer stadig hjem paa fladt (styrke straffes ikke)", () => {
  const gap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds * 2;
  const { entrants, riders, groups, breakIds } = buildBreakVsPelotonState(gap);

  const result = finaleHook(buildState(groups, riders), makeCtx({
    entrants,
    finaleType: "bunch_sprint",
    profileType: "flat",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  const winnerGroup = result.state.groups.find((g) => g.rider_ids.some((id) => breakIds.includes(id)))!;
  assert.ok(winnerGroup.rider_ids.every((id) => breakIds.includes(id)), "udbruddet skal vinde naar hullet er stoerre end vinduet");
  // #5577: et 3-mands udbrud der holder hjem er ingen massespurt, selv paa en
  // massefinale-rute: taet finish, og filmen navngiver ingen "angriber".
  assert.equal(result.events.find((e) => e.type === "sprint_decided"), undefined);
  const decided = result.events.find((e) => e.params.kind === "stage_decided")!;
  assert.equal(decided.params.win_type, "close_win");
  assert.equal(decided.params.rider_id, undefined);
  assert.ok(breakIds.includes(String(decided.params.winner_rider_id)));
});

test("isBunchSizedChaseGroup: andel af feltet med absolut gulv — navnet paa gruppen er irrelevant", async () => {
  const { bunchCatchMinFieldFraction: frac, bunchCatchMinRiders: floor } = FINALE_EXTRA_TUNING;
  assert.equal(isBunchSizedChaseGroup(3, 4, frac, floor), false, "3 mand er aldrig feltet — det absolutte gulv bider i et lille felt");
  assert.equal(isBunchSizedChaseGroup(1, 180, frac, floor), false);
  assert.equal(isBunchSizedChaseGroup(6, 180, frac, floor), false, "6 af 180 er langt under andelen");
  assert.equal(isBunchSizedChaseGroup(113, 180, frac, floor), true, "en 113-mands klump ER feltet, uanset at splitKindFor kalder den gruppetto");
  assert.equal(isBunchSizedChaseGroup(0, 180, frac, floor), false);
  assert.equal(isBunchSizedChaseGroup(50, 0, frac, floor), false, "uden et felt findes der ingen andel");
  // Monotoni: flere ryttere maa aldrig fjerne en gruppes status som "feltet".
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 400 }), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 1, max: 400 }), (count, extra, field) => {
      if (isBunchSizedChaseGroup(count, field, frac, floor)) {
        assert.equal(isBunchSizedChaseGroup(count + extra, field, frac, floor), true);
      }
    }),
    { numRuns: 200 },
  );
});

test("finaleHook (#4914): en STOR jagtgruppe med et andet kind end peloton faar vinduet (splitKindFor doeber feltet 'gruppetto')", () => {
  // Regression for gate-valget: `splitKindFor` (climbSelection.ts/cobbles.ts)
  // kalder ETHVERT fler-rytter-split fra en peloton "gruppetto", uanset om det
  // er 3 eller 113 mand. En kind-baseret gate laeser derfor feltet som en
  // gruppetto og fjerner vinduet — maalt fald i felt-sammenhaeng 88,5 -> 69,3 %.
  const gap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds / 2;
  const { entrants, riders, groups, breakIds, pelotonIds } = buildBreakVsPelotonState(gap);
  const asGruppetto: RaceGroup[] = groups.map((g) => (g.kind === "peloton" ? { ...g, kind: "gruppetto" as const } : g));

  const result = finaleHook(buildState(asGruppetto, riders), makeCtx({
    entrants,
    finaleType: "bunch_sprint",
    profileType: "flat",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  assert.equal(result.state.groups.length, 1, "feltet henter udbruddet uanset hvad gruppen HEDDER");
  assert.equal(result.state.groups[0].rider_ids.length, breakIds.length + pelotonIds.length);
});

test("finaleHook (#4914): en LILLE jagtgruppe der hedder 'peloton' faar ALDRIG vinduet", () => {
  // Spejlvendingen af testen ovenfor: kind-gaten slap netop denne igennem
  // (maalt: en 6-mands 'peloton' mod 5 forsvarere fik vinduet). Stoerrelses-
  // gaten lukker den.
  const leaderIds = ["l1", "l2"];
  const chaseIds = ["p1", "p2", "p3", "p4", "p5"];
  const entrants: Record<string, Entrant> = {
    ...Object.fromEntries(leaderIds.map((id) => [id, makeEntrant(id, abilities({ tempo: 99, endurance: 99, durability: 99, sprint: 99 }))])),
    ...Object.fromEntries(chaseIds.map((id) => [id, makeEntrant(id, abilities({ tempo: 1, endurance: 1, aggression: 1, sprint: 1 }))])),
  };
  const riders: Record<string, RiderState> = {
    ...Object.fromEntries(leaderIds.map((id) => [id, makeRiderState(id, "breakaway-0", { wprime: 1, wprimeMax: 1 })])),
    ...Object.fromEntries(chaseIds.map((id) => [id, makeRiderState(id, "peloton-0", { wprime: 0.1, wprimeMax: 1 })])),
  };
  const gap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds / 2;
  const groups: RaceGroup[] = [
    { id: "breakaway-0", kind: "breakaway", rider_ids: leaderIds, gap_seconds: 0, cohesion: 1 },
    { id: "peloton-0", kind: "peloton", rider_ids: chaseIds, gap_seconds: gap, cohesion: 1 },
  ];

  const result = finaleHook(buildState(groups, riders), makeCtx({
    entrants,
    finaleType: "bunch_sprint",
    profileType: "flat",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  assert.equal(result.state.groups.length, 2, "5 mand er ikke feltet — navnet 'peloton' giver ingen antals-fordel");
  const chaseSurvivor = result.state.groups.find((g) => g.rider_ids.includes("p1"))!;
  assert.ok(chaseSurvivor.gap_seconds > RACE_V4_TUNING.groups.mergeThresholdSeconds);
});

test("finaleHook (#4914): en lille jagtgruppe faar ALDRIG antals-bonussen, selv naar den matematisk naar referenceforholdet (code-review-fund)", () => {
  // 3 svage "chase"-ryttere mod en solo-leder: ratio 3/1 = 3 >= referenceRatio
  // (2), saa en gruppe der ER feltet ville faa det FULDE 120s-vindue med samme
  // stoerrelsesforhold. En 3-mands gruppe er ikke feltet og skal derfor IKKE
  // nyde antals-fordelen.
  const leaderId = ["solo-leader"];
  const chaseIds = ["c1", "c2", "c3"];
  const entrants: Record<string, Entrant> = {
    "solo-leader": makeEntrant("solo-leader", abilities({ tempo: 99, endurance: 99, durability: 99, sprint: 99 })),
    ...Object.fromEntries(chaseIds.map((id) => [id, makeEntrant(id, abilities({ tempo: 1, endurance: 1, aggression: 1, sprint: 1 }))])),
  };
  const riders: Record<string, RiderState> = {
    "solo-leader": makeRiderState("solo-leader", "solo-0", { wprime: 1, wprimeMax: 1 }),
    ...Object.fromEntries(chaseIds.map((id) => [id, makeRiderState(id, "chase-0", { wprime: 0.1, wprimeMax: 1 })])),
  };
  const gap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds / 2; // langt under svag jagt-evnes egen lukning, men inden for et hypotetisk antals-vindue
  const groups: RaceGroup[] = [
    { id: "solo-0", kind: "solo", rider_ids: leaderId, gap_seconds: 0, cohesion: 1 },
    { id: "chase-0", kind: "chase", rider_ids: chaseIds, gap_seconds: gap, cohesion: 1 },
  ];

  const result = finaleHook(buildState(groups, riders), makeCtx({
    entrants,
    finaleType: "bunch_sprint",
    profileType: "flat",
    segment: { kind: "flat", from_km: 149, to_km: 150 },
  }));

  assert.equal(result.state.groups.length, 2, "chase-gruppen maa IKKE smelte sammen med solo-lederen");
  const chaseSurvivor = result.state.groups.find((g) => g.rider_ids.includes("c1"))!;
  assert.ok(
    chaseSurvivor.gap_seconds > RACE_V4_TUNING.groups.mergeThresholdSeconds,
    "chase-gruppen skal beholde et reelt gap — den er ikke feltet og faar ikke antals-bonussen",
  );
});

// ── #5812: feltets forspring flytter med naar det henter et udbrud ───────────
// caughtBunchShiftSeconds i finaleHook: henter FELTET et udbrud paa en
// massefinale, maales grupperne bag feltet mod feltet (ikke mod udbruddet).

const WEAK_CHASE = { tempo: 1, endurance: 1, aggression: 1, sprint: 1 } as const;

/** Lille, svag gruppe der ikke selv kan lukke noget hul (netClosingPower = 0). */
function addWeakTrailingGroup(
  base: { entrants: Record<string, Entrant>; riders: Record<string, RiderState>; groups: RaceGroup[] },
  groupId: string,
  count: number,
  gapSeconds: number,
) {
  const ids = Array.from({ length: count }, (_, i) => `${groupId}-r${i}`);
  for (const id of ids) {
    base.entrants[id] = makeEntrant(id, abilities(WEAK_CHASE));
    base.riders[id] = makeRiderState(id, groupId, { wprime: 0.1, wprimeMax: 1 });
  }
  base.groups.push({ id: groupId, kind: "chase", rider_ids: ids, gap_seconds: gapSeconds, cohesion: 1 });
  return ids;
}

const FLAT_MASS_FINISH = { finaleType: "bunch_sprint" as const, profileType: "flat" as const };

test("finaleHook (#5812): en gruppe lige bag et felt der henter et udbrud ender i placeringsgruppen", () => {
  // Udbrud (3, staerkt) paa 0, felt (30, svagt) paa 60 s — hentes KUN via
  // antals-vinduet. En lille gruppe haenger 1 s efter feltet (61 s efter
  // udbruddet). Maalt mod udbruddet (61 s) overlever den; maalt mod feltet
  // (1 s < mergeThresholdSeconds) er den med i klumpen.
  const pelotonGap = 60;
  const base = buildBreakVsPelotonState(pelotonGap);
  const trailingIds = addWeakTrailingGroup(base, "chase-0", 5, pelotonGap + 1);
  assert.ok(
    !isBunchSizedChaseGroup(trailingIds.length, 38, FINALE_EXTRA_TUNING.bunchCatchMinFieldFraction, FINALE_EXTRA_TUNING.bunchCatchMinRiders),
    "forudsaetning: haleklumpen er IKKE selv feltet, saa kun forskydningen kan hente den",
  );

  const result = finaleHook(buildState(base.groups, base.riders), makeCtx({ entrants: base.entrants, ...FLAT_MASS_FINISH }));

  assert.equal(result.state.groups.length, 1, "haleklumpen skal vaere hentet sammen med feltet");
  const bunch = result.state.groups[0];
  assert.equal(bunch.id, "finale-bunch-0");
  assert.equal(bunch.gap_seconds, 0);
  for (const id of [...base.breakIds, ...base.pelotonIds, ...trailingIds]) {
    assert.ok(bunch.rider_ids.includes(id), `${id} skal vaere i placeringsgruppen`);
  }
  // Gruppeskiftet staar i tidslinjen (invariant #4971).
  const merged = result.events.find((e) => e.type === "group_merged" && e.params.group_id === "chase-0");
  assert.ok(merged, "haleklumpens gruppeskift skal udsendes");
  assert.equal(merged!.params.into_group_id, "finale-bunch-0");
});

test("finaleHook (#5812): kun den FOERSTE felt-store indhentning forskyder — en anden hentet klump krediterer ikke den naeste", () => {
  // Udbrud (3) paa 0, felt A (30) paa 60 s, felt B (80) paa 110 s, lille
  // haleklump (5) paa 111 s. A henter udbruddet => forskydning 60 s. B hentes
  // af antals-vinduet (80 mod 33 forsvarere), men fronten er nu feltet, saa B
  // maa IKKE laegge sin egen lukning (50 s) oven i forskydningen. Haleklumpen
  // maales derfor 111 - 60 = 51 s bag — og ville vaere hentet (1 s) hvis
  // forskydningen akkumulerede over B.
  const base = buildBreakVsPelotonState(60);
  const bunchBIds = addWeakTrailingGroup(base, "peloton-1", 80, 110);
  const trailingIds = addWeakTrailingGroup(base, "chase-0", 5, 111);

  const result = finaleHook(buildState(base.groups, base.riders), makeCtx({ entrants: base.entrants, ...FLAT_MASS_FINISH }));

  const bunch = result.state.groups.find((g) => g.id === "finale-bunch-0")!;
  for (const id of [...base.breakIds, ...base.pelotonIds, ...bunchBIds]) {
    assert.ok(bunch.rider_ids.includes(id), `${id} skal vaere i placeringsgruppen (begge felter henter udbruddet)`);
  }
  const trailing = result.state.groups.find((g) => g.id === "chase-0");
  assert.ok(trailing, "haleklumpen maa IKKE hentes paa en akkumuleret forskydning");
  assert.deepEqual([...trailing!.rider_ids].sort(), [...trailingIds].sort());
  assert.equal(trailing!.gap_seconds, 51, "gappet maales mod feltet (111 - 60), ikke mod 111 - 110");
});

test("finaleHook (#5812): en SELEKTIV finale forskyder aldrig — samme indhentning paa en flad massefinale goer", () => {
  // Svagt, traet udbrud (3) paa 0; staerkt, friskt felt (30) paa 50 s, som
  // jagt-formlen selv lukker (~58 s paa 1 km) uanset rute. Lille, svag
  // haleklump 1 s efter feltet.
  const breakIds = ["b1", "b2", "b3"];
  const pelotonIds = Array.from({ length: 30 }, (_, i) => `p${i}`);
  const build = () => {
    const entrants: Record<string, Entrant> = {};
    const riders: Record<string, RiderState> = {};
    for (const id of breakIds) {
      entrants[id] = makeEntrant(id, abilities({ tempo: 1, endurance: 1, durability: 1 }));
      riders[id] = makeRiderState(id, "breakaway-0", { wprime: 0.1, wprimeMax: 1 });
    }
    for (const id of pelotonIds) {
      entrants[id] = makeEntrant(id, abilities({ tempo: 99, endurance: 99, aggression: 99 }));
      riders[id] = makeRiderState(id, "peloton-0", { wprime: 1, wprimeMax: 1 });
    }
    const groups: RaceGroup[] = [
      { id: "breakaway-0", kind: "breakaway", rider_ids: breakIds, gap_seconds: 0, cohesion: 1 },
      { id: "peloton-0", kind: "peloton", rider_ids: pelotonIds, gap_seconds: 50, cohesion: 1 },
    ];
    const base = { entrants, riders, groups };
    const trailingIds = addWeakTrailingGroup(base, "chase-0", 5, 51);
    return { ...base, trailingIds };
  };

  const selective = build();
  const selectiveResult = finaleHook(buildState(selective.groups, selective.riders), makeCtx({
    entrants: selective.entrants,
    finaleType: "punch",
    profileType: "hilly",
  }));
  const survivor = selectiveResult.state.groups.find((g) => g.id === "chase-0");
  assert.ok(survivor, "paa en selektiv finale maales haleklumpen mod fronten som altid");
  assert.equal(survivor!.gap_seconds, 51, "ingen forskydning: gappet er uroert");
  assert.equal(
    selectiveResult.events.some((e) => e.type === "group_merged" && e.params.group_id === "chase-0"),
    false,
    "en gruppe der ikke hentes udsender intet gruppeskift",
  );

  // Kontrol: praecis samme loeb paa en flad massefinale forskyder, saa
  // haleklumpen er med i klumpen. Det isolerer rute-gaten som eneste forskel.
  const mass = build();
  const massResult = finaleHook(buildState(mass.groups, mass.riders), makeCtx({ entrants: mass.entrants, ...FLAT_MASS_FINISH }));
  assert.equal(massResult.state.groups.find((g) => g.id === "chase-0"), undefined);
  const bunch = massResult.state.groups.find((g) => g.id === "finale-bunch-0")!;
  for (const id of mass.trailingIds) assert.ok(bunch.rider_ids.includes(id));
});

// ── #5812 kontrakt (review-opfoelgning #5813): forskydningens stoerrelse ────
// De tre tests ovenfor viser AT en haleklump hentes. Disse laaser HVOR MEGET
// der flyttes: praecis feltets eget forspring, ikke udbruddets.

test("finaleHook (#5812 kontrakt): en gruppe 20 s efter feltet ender 20 s efter feltets sluttid — ikke maalt mod udbruddet", () => {
  const pelotonGap = 60;
  const base = buildBreakVsPelotonState(pelotonGap);
  addWeakTrailingGroup(base, "chase-0", 5, pelotonGap + 20);

  const result = finaleHook(buildState(base.groups, base.riders), makeCtx({ entrants: base.entrants, ...FLAT_MASS_FINISH }));

  const bunch = result.state.groups.find((g) => g.id === "finale-bunch-0")!;
  assert.equal(bunch.gap_seconds, 0, "feltet har hentet udbruddet og kommer i maal paa vindertiden");
  for (const id of [...base.breakIds, ...base.pelotonIds]) assert.ok(bunch.rider_ids.includes(id));
  const trailing = result.state.groups.find((g) => g.id === "chase-0");
  assert.ok(trailing, "20 s er over merge-taersklen: gruppen er stadig sin egen");
  assert.equal(trailing!.gap_seconds, 20, "20 s efter feltet, ikke 80 s efter udbruddets forspring");
  const survived = result.events.find((e) => e.type === "finale_attack" && e.params.kind === "gap_survived");
  assert.equal(survived?.params.gap_seconds, 20);
});

test("finaleHook (#5812 kontrakt): haleklumpens slut-gap er dens afstand til feltet, uanset feltets forspring paa udbruddet", () => {
  // Feltets forspring (pelotonGap) varieres inden for antals-vinduet; haleklumpens
  // afstand TIL FELTET (behind) er det eneste der maa bestemme dens slut-gap.
  for (const pelotonGap of [30, 60, 100]) {
    for (const behind of [5, 20, 45]) {
      const base = buildBreakVsPelotonState(pelotonGap);
      addWeakTrailingGroup(base, "chase-0", 5, pelotonGap + behind);
      const result = finaleHook(buildState(base.groups, base.riders), makeCtx({ entrants: base.entrants, ...FLAT_MASS_FINISH }));
      const trailing = result.state.groups.find((g) => g.id === "chase-0");
      assert.equal(trailing?.gap_seconds, behind, `felt ${pelotonGap} s efter udbruddet, gruppe ${behind} s efter feltet`);
    }
  }
});

test("finaleHook (#5812 kontrakt): holder udbruddet, flyttes intet — gruppen bag feltet beholder sit fulde gap", () => {
  // Hullet er stoerre end antals-vinduet: feltet henter IKKE udbruddet, saa der
  // er intet felt-forspring at flytte.
  const pelotonGap = FINALE_EXTRA_TUNING.bunchCatchMaxSeconds * 2;
  const base = buildBreakVsPelotonState(pelotonGap);
  addWeakTrailingGroup(base, "chase-0", 5, pelotonGap + 20);

  const result = finaleHook(buildState(base.groups, base.riders), makeCtx({ entrants: base.entrants, ...FLAT_MASS_FINISH }));

  const winner = result.state.groups.find((g) => g.rider_ids.includes("b1"))!;
  assert.ok(winner.rider_ids.every((id) => base.breakIds.includes(id)), "udbruddet vinder alene");
  assert.equal(result.state.groups.find((g) => g.id === "peloton-0")?.gap_seconds, pelotonGap);
  assert.equal(result.state.groups.find((g) => g.id === "chase-0")?.gap_seconds, pelotonGap + 20, "ingen forskydning");
  assert.equal(
    result.events.some((e) => e.type === "group_merged" && (e.params.group_id === "peloton-0" || e.params.group_id === "chase-0")),
    false,
    "grupper der ikke hentes udsender intet gruppeskift",
  );
});

test("finaleHook (#5812 kontrakt): massefinale paa KUPERET (reduced_sprint) forskyder ikke — antals-gaten er flad/rullende", () => {
  // isMassFinishRoute er sand (reduced_sprint), men isBunchCatchRoute er falsk
  // paa hilly. Et staerkt felt henter et svagt udbrud via jagt-formlen alene,
  // og haleklumpen maales stadig mod fronten: 51 s, ikke 1 s.
  const breakIds = ["b1", "b2", "b3"];
  const pelotonIds = Array.from({ length: 30 }, (_, i) => `p${i}`);
  const entrants: Record<string, Entrant> = {};
  const riders: Record<string, RiderState> = {};
  for (const id of breakIds) {
    entrants[id] = makeEntrant(id, abilities({ tempo: 1, endurance: 1, durability: 1 }));
    riders[id] = makeRiderState(id, "breakaway-0", { wprime: 0.1, wprimeMax: 1 });
  }
  for (const id of pelotonIds) {
    entrants[id] = makeEntrant(id, abilities({ tempo: 99, endurance: 99, aggression: 99 }));
    riders[id] = makeRiderState(id, "peloton-0", { wprime: 1, wprimeMax: 1 });
  }
  const base = {
    entrants,
    riders,
    groups: [
      { id: "breakaway-0", kind: "breakaway", rider_ids: breakIds, gap_seconds: 0, cohesion: 1 },
      { id: "peloton-0", kind: "peloton", rider_ids: pelotonIds, gap_seconds: 50, cohesion: 1 },
    ] as RaceGroup[],
  };
  addWeakTrailingGroup(base, "chase-0", 5, 51);

  const result = finaleHook(buildState(base.groups, base.riders), makeCtx({
    entrants: base.entrants,
    finaleType: "reduced_sprint",
    profileType: "hilly",
  }));

  const bunch = result.state.groups.find((g) => g.id === "finale-bunch-0")!;
  for (const id of [...breakIds, ...pelotonIds]) assert.ok(bunch.rider_ids.includes(id), "feltet henter udbruddet paa egne ben");
  assert.equal(result.state.groups.find((g) => g.id === "chase-0")?.gap_seconds, 51, "ingen forskydning uden for flad/rullende");
});

test("finaleHook (#5812 kontrakt, invariant #4971): hver samlet gruppe udsender group_merged ind i placeringsgruppen", () => {
  const pelotonGap = 60;
  const base = buildBreakVsPelotonState(pelotonGap);
  const trailingIds = addWeakTrailingGroup(base, "chase-0", 5, pelotonGap + 1);

  const result = finaleHook(buildState(base.groups, base.riders), makeCtx({ entrants: base.entrants, ...FLAT_MASS_FINISH }));

  const merges = result.events.filter((e) => e.type === "group_merged");
  const expected: Record<string, string[]> = {
    "breakaway-0": base.breakIds,
    "peloton-0": base.pelotonIds,
    "chase-0": trailingIds,
  };
  for (const [groupId, ids] of Object.entries(expected)) {
    const ev = merges.find((e) => e.params.group_id === groupId);
    assert.ok(ev, `${groupId} skal udsende group_merged`);
    assert.equal(ev!.params.into_group_id, "finale-bunch-0");
    assert.deepEqual([...(ev!.params.rider_ids as string[])].sort(), [...ids].sort(), `${groupId}: alle ryttere flytter`);
    assert.equal(ev!.km, 150, "paa maalstregen");
  }
  assert.equal(merges.length, 3, "praecis én per samlet gruppe (én placeringsgruppe paa en massefinale)");
});

test("computeFinaleAbilityScore: monotont ikke-faldende i W'-reserve", async () => {
  await fc.assert(
    fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (r1, r2) => {
      const [lower, higher] = r1 <= r2 ? [r1, r2] : [r2, r1];
      const ab = abilities();
      const scoreLow = computeFinaleAbilityScore(ab, lower, PUNCH_DEMAND, 0.15);
      const scoreHigh = computeFinaleAbilityScore(ab, higher, PUNCH_DEMAND, 0.15);
      assert.ok(scoreHigh >= scoreLow - 1e-9);
    }),
    { numRuns: 200 },
  );
});

test("computeFinaleAbilityScore: dagsform-bidraget clampes foer vaegtning", () => {
  const ab = abilities();
  const neutral = computeFinaleAbilityScore(ab, 0.5, PUNCH_DEMAND, 0.15, "normal", 0, 5, 0.1);
  const high = computeFinaleAbilityScore(ab, 0.5, PUNCH_DEMAND, 0.15, "normal", 99, 5, 0.1);
  const atHighClamp = computeFinaleAbilityScore(ab, 0.5, PUNCH_DEMAND, 0.15, "normal", 0.1, 5, 0.1);
  const low = computeFinaleAbilityScore(ab, 0.5, PUNCH_DEMAND, 0.15, "normal", -99, 5, 0.1);
  const atLowClamp = computeFinaleAbilityScore(ab, 0.5, PUNCH_DEMAND, 0.15, "normal", -0.1, 5, 0.1);

  assert.equal(high, atHighClamp);
  assert.equal(low, atLowClamp);
  assert.ok(high > neutral);
  assert.ok(low < neutral);
});

test("computeFinaleAbilityScore: grupetto faar intet dagsformbidrag", () => {
  const ab = abilities();
  const low = computeFinaleAbilityScore(ab, 0, PUNCH_DEMAND, 0.15, "grupetto", -0.1, 5, 0.1);
  const high = computeFinaleAbilityScore(ab, 0, PUNCH_DEMAND, 0.15, "grupetto", 0.1, 5, 0.1);
  const neutral = computeFinaleAbilityScore(ab, 0, PUNCH_DEMAND, 0.15, "grupetto", 0, 5, 0.1);
  assert.equal(low, neutral);
  assert.equal(high, neutral);
});

test("finaleHook: condition-beskyttelsen maa ikke vende en reel reservefordel", () => {
  const ab = abilities();
  const entrants: Record<string, Entrant> = {
    "a-high": { ...makeEntrant("a-high", ab), condition: 1 },
    "z-low": { ...makeEntrant("z-low", ab), condition: 0.25 },
  };
  const riders = {
    "a-high": makeRiderState("a-high", "front", { wprime: 0, dayform: 0 }),
    "z-low": makeRiderState("z-low", "front", { wprime: 1, dayform: 0 }),
  };
  const state = buildState([{ id: "front", kind: "peloton", rider_ids: ["a-high", "z-low"], gap_seconds: 0, cohesion: 1 }], riders);
  const result = finaleHook(state, makeCtx({ entrants, finaleType: "punch" }));
  assert.ok(result.state.finish_order!.indexOf("z-low") < result.state.finish_order!.indexOf("a-high"));
});

test("finaleHook: en overlevende gruppe bevarer condition-ordenen trods forskellig dagsform", () => {
  const leadAb = abilities({ tempo: 99, endurance: 99, durability: 99 });
  const chaseAb = abilities({ tempo: 1, endurance: 1, durability: 1 });
  const entrants: Record<string, Entrant> = {
    lead: makeEntrant("lead", leadAb),
    "a-low": { ...makeEntrant("a-low", chaseAb), condition: 0.25 },
    "z-high": { ...makeEntrant("z-high", chaseAb), condition: 1 },
  };
  const riders = {
    lead: makeRiderState("lead", "lead", { wprime: 1 }),
    "a-low": makeRiderState("a-low", "chase", { wprime: 0.6, dayform: 0.1 }),
    "z-high": makeRiderState("z-high", "chase", { wprime: 0.8, dayform: -0.1 }),
  };
  const state = buildState([
    { id: "lead", kind: "solo", rider_ids: ["lead"], gap_seconds: 0, cohesion: 1 },
    { id: "chase", kind: "peloton", rider_ids: ["a-low", "z-high"], gap_seconds: 30, cohesion: 1 },
  ], riders);
  const result = finaleHook(state, makeCtx({ entrants, finaleType: "punch" }));
  assert.ok(result.state.groups.some((group) => group.id === "chase"), "jagtgruppen skal overleve som egen gruppe");
  assert.ok(result.state.finish_order!.indexOf("z-high") < result.state.finish_order!.indexOf("a-low"));
});

// ── #5580 (M1 punkt 2): indsatsens led i placerings-opgoeret ──────────────────

const EFFORT_LADDER: EffortLevel[] = ["grupetto", "save", "normal", "protect", "all_out"];

test("#5580 effortFinaleTerm: normal og manglende effort er praecis 0 (fixtures og ITT bit-uaendrede)", () => {
  for (const reserve of [0, 0.3, 1]) {
    assert.equal(effortFinaleTerm("normal", reserve), 0);
    assert.equal(effortFinaleTerm(undefined, reserve), 0);
  }
  const ab = abilities({ punch: 70 });
  assert.equal(
    computeFinaleAbilityScore(ab, 0.4, PUNCH_DEMAND, 0.15, "normal"),
    computeFinaleAbilityScore(ab, 0.4, PUNCH_DEMAND, 0.15),
  );
});

test("#5580 tabellerne: push er ikke-faldende op ad trappen, knaek er 0 paa de lave trin, og scoren forbliver monoton i reserven", () => {
  const { finalePush, finaleCrack } = EFFORT_GAIN_EXTRA_TUNING;
  for (let i = 1; i < EFFORT_LADDER.length; i++) {
    const hi = EFFORT_LADDER[i]!;
    const lo = EFFORT_LADDER[i - 1]!;
    assert.ok(finalePush[hi] >= finalePush[lo], `push: ${hi} < ${lo}`);
    assert.ok(finaleCrack[hi] >= finaleCrack[lo], `knaek: ${hi} < ${lo}`);
  }
  assert.equal(finalePush.normal, 0);
  assert.equal(finaleCrack.normal, 0);
  for (const effort of EFFORT_LADDER) {
    assert.ok(finaleCrack[effort] >= 0, `${effort}: knaek-leddet maa aldrig vaere en bonus`);
    assert.ok(
      FINALE_EXTRA_TUNING.wprimeReserveWeight + finalePush[effort] + finaleCrack[effort] >= 0,
      `${effort}: scoren skal vaere monotont ikke-faldende i reserven`,
    );
  }
});

test("#5580 computeFinaleAbilityScore: monotont ikke-faldende i reserven paa ALLE fem trin (fast-check, 200 runs)", async () => {
  await fc.assert(
    fc.property(
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.constantFrom(...EFFORT_LADDER),
      (r1, r2, effort) => {
        const [lower, higher] = r1 <= r2 ? [r1, r2] : [r2, r1];
        const ab = abilities();
        const low = computeFinaleAbilityScore(ab, lower, PUNCH_DEMAND, FINALE_EXTRA_TUNING.wprimeReserveWeight, effort);
        const high = computeFinaleAbilityScore(ab, higher, PUNCH_DEMAND, FINALE_EXTRA_TUNING.wprimeReserveWeight, effort);
        assert.ok(high >= low - 1e-9);
      },
    ),
    { numRuns: 200, seed: 5580 },
  );
});

test("#5580 pris og gevinst: med fuld reserve koeber all_out placering, med tom reserve knaekker han og taber mest", () => {
  const full = EFFORT_LADDER.map((e) => effortFinaleTerm(e, 1));
  for (let i = 1; i < full.length; i++) assert.ok(full[i]! >= full[i - 1]!, `fuld reserve: ${EFFORT_LADDER[i]} under ${EFFORT_LADDER[i - 1]}`);
  assert.ok(effortFinaleTerm("all_out", 1) > 0 && effortFinaleTerm("protect", 1) > 0);
  assert.ok(effortFinaleTerm("save", 1) < 0, "save presser ikke i finalen");
  assert.ok(effortFinaleTerm("all_out", 0) < effortFinaleTerm("protect", 0), "tom reserve: all_out taber mest");
  assert.ok(effortFinaleTerm("protect", 0) < effortFinaleTerm("normal", 0));
});

function twinsInFrontGroup(effortA: EffortLevel, reserveA: number, reserveB: number) {
  const entrants: Record<string, Entrant> = {};
  const riders: Record<string, RiderState> = {};
  const ids = ["twinA", "twinB", "f1", "f2", "f3"];
  for (const id of ids) {
    entrants[id] = makeEntrant(id, abilities({ punch: id.startsWith("twin") ? 60 : 40 }));
    riders[id] = makeRiderState(id, "peloton-0", { wprime: 0.6, wprimeMax: 1 });
  }
  entrants.twinA = { ...entrants.twinA!, effort: effortA };
  riders.twinA = makeRiderState("twinA", "peloton-0", { wprime: reserveA, wprimeMax: 1 });
  riders.twinB = makeRiderState("twinB", "peloton-0", { wprime: reserveB, wprimeMax: 1 });
  const groups: RaceGroup[] = [{ id: "peloton-0", kind: "peloton", rider_ids: ids, gap_seconds: 0, cohesion: 1 }];
  const result = finaleHook(buildState(groups, riders), makeCtx({ entrants, finaleType: "punch" }));
  return [...result.state.groups].sort((a, b) => a.gap_seconds - b.gap_seconds).flatMap((g) => g.rider_ids);
}

test("#5580 finaleHook: all_out med reserve slaar sin normal-tvilling med SAMME reserve; tom reserve paa all_out taber til en tom normal-tvilling", () => {
  const withReserve = twinsInFrontGroup("all_out", 0.8, 0.8);
  assert.ok(withReserve.indexOf("twinA") < withReserve.indexOf("twinB"), "all_out med reserve skal koebe pladsen");
  const empty = twinsInFrontGroup("all_out", 0, 0);
  assert.ok(empty.indexOf("twinA") > empty.indexOf("twinB"), "all_out med tom reserve skal knaekke og tabe pladsen");
  const save = twinsInFrontGroup("save", 0.8, 0.8);
  assert.ok(save.indexOf("twinA") > save.indexOf("twinB"), "save presser ikke i finalen");
});
