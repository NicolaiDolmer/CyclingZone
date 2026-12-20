// backend/lib/engine/v4/mechanics/climbSelection.test.ts
// Kontrakt- + property-tests for M2 (klatre-selektion), designdoc §4 punkt 3
// + monotoni-afsnittet, §7 (min. 4 properties, 200 runs, seeded).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";

import {
  climbSelectionHook,
  climbSeverity01,
  effortClimbScoreFactor,
  effortClimbScorePenalty,
  wprimeDepletionForcesSplit,
} from "./climbSelection.ts";
import { CLIMB_SELECTION_EXTRA_TUNING, EFFORT_GAIN_EXTRA_TUNING, ORDERS_GC_V1_CLIMB_GAIN_TUNING, RACE_V4_TUNING } from "../tuning.ts";
import { makeHookCtx } from "../testUtils/makeHookCtx.ts";
import type {
  AbilityKey,
  EffortLevel,
  ClimbSegment,
  EngineState,
  Entrant,
  FlatSegment,
  RaceGroup,
  RiderState,
  RouteV2,
  Segment,
  SegmentHookContext,
} from "../types.ts";

// ── fixtures ─────────────────────────────────────────────────────────────

function abilities(overrides: Partial<Record<AbilityKey, number>> = {}): Record<AbilityKey, number> {
  return {
    climbing: 50, time_trial: 50, flat: 50, tempo: 50, sprint: 50, acceleration: 50,
    punch: 50, endurance: 50, recovery: 50, durability: 50, descending: 50,
    cobblestone: 50, positioning: 50, aggression: 50, tactics: 50,
    ...overrides,
  };
}

function entrant(riderId: string, overrides: Partial<Record<AbilityKey, number>> = {}): Entrant {
  return { rider_id: riderId, abilities: abilities(overrides), role: "free_role", effort: "normal", condition: 1 };
}

function makeRiderState(riderId: string, overrides: Partial<RiderState> = {}): RiderState {
  return {
    rider_id: riderId,
    group_id: "peloton-0",
    cp: 0.5,
    wprimeMax: 0.4,
    wprime: 0.4,
    dayform: 0,
    seconds_over_cp: 0,
    work_norm: 0,
    incidents: 0,
    status: "racing",
    time_seconds: 0,
    ...overrides,
  };
}

function climbSegment(overrides: Partial<ClimbSegment> = {}): ClimbSegment {
  return { kind: "climb", from_km: 50, to_km: 58, category: "1", avg_gradient: 7, top_elevation_m: 1200, ...overrides };
}

function routeFor(segments: Segment[]): RouteV2 {
  return {
    distance_km: 100,
    profile_type: "mountain",
    finale_type: "long_climb",
    segments,
    weather: { kind: "sun", wind_exposure: 0.1 },
    waypoints: [],
  };
}

function makeState(
  entrants: Entrant[],
  riderOverrides: Record<string, Partial<RiderState>> = {},
  groups?: RaceGroup[],
): EngineState {
  const riders: Record<string, RiderState> = {};
  for (const e of entrants) riders[e.rider_id] = makeRiderState(e.rider_id, riderOverrides[e.rider_id]);
  return {
    km: 50,
    groups: groups ?? [
      { id: "peloton-0", kind: "peloton", rider_ids: entrants.map((e) => e.rider_id), gap_seconds: 0, cohesion: 1 },
    ],
    riders,
    virtual_gc: Object.fromEntries(entrants.map((e) => [e.rider_id, 0])),
  };
}

function makeCtx(entrants: Entrant[], segment: Segment, seed = "climb-seed", segmentIndex = 0): SegmentHookContext {
  const entrantsById: Record<string, Entrant> = {};
  for (const e of entrants) entrantsById[e.rider_id] = e;
  // #4949: ctx spejler segmentLoop.ts's noegling (segment-noeglet rngFor).
  return makeHookCtx({
    segment,
    segmentIndex,
    route: routeFor([segment]),
    entrants: entrantsById,
    tuning: RACE_V4_TUNING,
    seed,
  });
}

function splitRiderIdsFrom(state: EngineState): Set<string> {
  return new Set(state.groups.filter((g) => g.id !== "peloton-0").flatMap((g) => g.rider_ids));
}

// ── kontrakt-tests ───────────────────────────────────────────────────────

test("selektion sker ved W'=0: rytter med wprime=0 splitter altid bagud", () => {
  const entrants = [entrant("a"), entrant("b"), entrant("c")];
  // Kort/moderat segment: deficit-vejen alene ville ikke udloese split for
  // ryttere med identisk klatre-evne — kun wprime=0 skal drive selektionen her.
  // #5813: stigningen skal have en vis alvor, foer en tom reserve tvinger af.
  const segment = climbSegment({ avg_gradient: 6, from_km: 0, to_km: 3 });
  const state = makeState(entrants, { c: { wprime: 0 } });
  const ctx = makeCtx(entrants, segment);

  const result = climbSelectionHook(state, ctx);

  const source = result.state.groups.find((g) => g.id === "peloton-0")!;
  const split = result.state.groups.find((g) => g.id !== "peloton-0");
  assert.ok(split, "der skal opstaa en ny gruppe");
  assert.ok(split!.rider_ids.includes("c"), "rytteren med wprime=0 skal vaere splittet bagud");
  assert.ok(!split!.rider_ids.includes("a") && !split!.rider_ids.includes("b"), "kun c skal splitte");
  assert.ok(!source.rider_ids.includes("c"));
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].type, "peloton_splits");
  assert.equal(result.events[0].params.cause, "wprime_depleted");
  assert.equal(result.events[0].params.source_group_id, "peloton-0");
  assert.deepEqual(result.events[0].params.rider_ids, ["c"]);
});

test("stærkere klatrer aldrig droppet før svagere ved samme energi (fast-check, 200 runs)", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 99 }),
      fc.integer({ min: 0, max: 99 }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 3, max: 12, noNaN: true }),
      fc.double({ min: 1, max: 20, noNaN: true }),
      fc.string({ minLength: 1, maxLength: 10 }),
      (climbA, climbB, energyFrac, gradient, length, seed) => {
        fc.pre(climbA !== climbB);
        const weakId = climbA < climbB ? "a" : "b";
        const strongId = climbA < climbB ? "b" : "a";

        const entrants = [entrant("a", { climbing: climbA }), entrant("b", { climbing: climbB })];
        const wprimeMax = 0.4;
        const wprime = wprimeMax * energyFrac;
        const state = makeState(entrants, {
          a: { wprimeMax, wprime },
          b: { wprimeMax, wprime },
        });
        const segment = climbSegment({ avg_gradient: gradient, from_km: 0, to_km: length });
        const ctx = makeCtx(entrants, segment, seed);

        const result = climbSelectionHook(state, ctx);
        const split = splitRiderIdsFrom(result.state);

        assert.ok(
          !(split.has(strongId) && !split.has(weakId)),
          `${strongId} (staerkest, climb=${Math.max(climbA, climbB)}) splittede mens ${weakId} (svagest) forblev, samme energifraktion=${energyFrac}`,
        );
      },
    ),
    { numRuns: 200, seed: 4030 },
  );
});

test("gradient-monotoni: stejlere/laengere segment giver samme eller mere selektion (samme felt/seed)", () => {
  // a: svag klatrer (skal splitte paa BEGGE); d: moderat klatrer (skal kun
  // splitte paa det stejle segment); b/c: gruppens referenceklatrere (splitter aldrig).
  const entrants = [
    entrant("a", { climbing: 10 }),
    entrant("b", { climbing: 90 }),
    entrant("c", { climbing: 90 }),
    entrant("d", { climbing: 70 }),
  ];
  const state = makeState(entrants);

  const mild = climbSegment({ avg_gradient: 3, from_km: 0, to_km: 4 });
  const steep = climbSegment({ avg_gradient: 15, from_km: 0, to_km: 8 });

  const mildResult = climbSelectionHook(state, makeCtx(entrants, mild));
  const steepResult = climbSelectionHook(state, makeCtx(entrants, steep));

  const mildSplit = splitRiderIdsFrom(mildResult.state);
  const steepSplit = splitRiderIdsFrom(steepResult.state);

  for (const id of mildSplit) {
    assert.ok(steepSplit.has(id), `${id} splittede paa det milde segment men ikke paa det stejle`);
  }
  assert.ok(steepSplit.has("d"), "d (moderat klatrer) skal splitte paa det stejle/lange segment");
  assert.ok(!mildSplit.has("d"), "d skal IKKE splitte paa det milde/korte segment");
  assert.ok(!steepSplit.has("b") && !steepSplit.has("c"), "referenceklatrerne splitter aldrig fra sig selv");
});

test("ingen split naar alle ryttere er identiske (intet deficit, fuld energi)", () => {
  const entrants = [entrant("a"), entrant("b"), entrant("c")];
  const state = makeState(entrants);
  const segment = climbSegment({ avg_gradient: 6, from_km: 0, to_km: 5 });

  const result = climbSelectionHook(state, makeCtx(entrants, segment));

  assert.equal(result.state.groups.length, 1);
  assert.equal(result.events.length, 0);
});

test("ikke-climb-segment: hooken er en ren no-op", () => {
  const entrants = [entrant("a"), entrant("b")];
  const state = makeState(entrants);
  const flatSegment: FlatSegment = { kind: "flat", from_km: 0, to_km: 5 };
  const ctx = makeCtx(entrants, flatSegment);

  const result = climbSelectionHook(state, ctx);

  assert.equal(result.state, state, "state-referencen skal vaere uaendret (identitet, ingen kopi)");
  assert.deepEqual(result.events, []);
});

test("fog-gate-sanity: peloton_splits-params indeholder ingen raa fysiologi-noegler", () => {
  const FORBIDDEN_PARAM_KEYS = new Set(["cp", "wprime", "wprimemax", "dayform", "jour_sans", "components", "score", "noise", "deficit"]);
  const entrants = [entrant("a", { climbing: 5 }), entrant("b", { climbing: 95 }), entrant("c", { climbing: 95 })];
  const state = makeState(entrants);
  const segment = climbSegment({ avg_gradient: 10, from_km: 0, to_km: 12 });

  const result = climbSelectionHook(state, makeCtx(entrants, segment));

  assert.ok(result.events.length > 0, "test-fixturen skal reelt producere mindst ét split");
  for (const event of result.events) {
    for (const key of Object.keys(event.params)) {
      assert.ok(!FORBIDDEN_PARAM_KEYS.has(key.toLowerCase()), `event ${event.type} laekker raa noegle: ${key}`);
    }
  }
});

test("determinisme: samme (state, ctx) -> byte-identisk output ved gentagne kald", () => {
  const entrants = [entrant("a", { climbing: 20 }), entrant("b", { climbing: 85 }), entrant("c", { climbing: 60 })];
  const state = makeState(entrants);
  const segment = climbSegment({ avg_gradient: 8, from_km: 0, to_km: 10 });
  const ctx = makeCtx(entrants, segment, "determinism-seed");

  const first = climbSelectionHook(state, ctx);
  const second = climbSelectionHook(state, ctx);

  assert.deepEqual(first, second);
  assert.deepEqual(state.groups, [
    { id: "peloton-0", kind: "peloton", rider_ids: ["a", "b", "c"], gap_seconds: 0, cohesion: 1 },
  ], "input-state maa aldrig muteres");
});

// ── property-test: monotoni-garantien over tilfaeldige felter ──────────────
// (§7: min. 4 properties, 200 runs, seeded — dette er kernens generelle
// monotoni-invariant paa vilkaarligt sammensatte felter, ikke kun to ryttere.)

test("monotoni-garanti over tilfaeldige felter (fast-check, 200 runs, seeded)", async () => {
  const fieldArb = fc.array(
    fc.record({ climbing: fc.integer({ min: 0, max: 99 }), wprimeFrac: fc.double({ min: 0, max: 1, noNaN: true }) }),
    { minLength: 2, maxLength: 8 },
  );

  await fc.assert(
    fc.property(
      fieldArb,
      fc.double({ min: 2, max: 15, noNaN: true }),
      fc.double({ min: 1, max: 20, noNaN: true }),
      fc.string({ minLength: 1, maxLength: 12 }),
      (field, gradient, length, seed) => {
        const entrants = field.map((f, i) => entrant(`r${i}`, { climbing: f.climbing }));
        const wprimeMax = 0.4;
        const overrides: Record<string, Partial<RiderState>> = {};
        field.forEach((f, i) => {
          overrides[`r${i}`] = { wprimeMax, wprime: wprimeMax * f.wprimeFrac };
        });
        const state = makeState(entrants, overrides);
        const segment = climbSegment({ avg_gradient: gradient, from_km: 0, to_km: length });

        const result = climbSelectionHook(state, makeCtx(entrants, segment, seed));
        const split = splitRiderIdsFrom(result.state);

        // For hvert par med IDENTISK energi-fraktion: en staerkere klatrer maa
        // aldrig vaere splittet mens en svagere (samme par) forbliver i gruppen.
        for (let i = 0; i < field.length; i++) {
          for (let j = 0; j < field.length; j++) {
            if (i === j) continue;
            if (field[i].wprimeFrac !== field[j].wprimeFrac) continue;
            if (field[i].climbing <= field[j].climbing) continue;
            const strongerSplit = split.has(`r${i}`);
            const weakerSplit = split.has(`r${j}`);
            assert.ok(
              !(strongerSplit && !weakerSplit),
              `r${i} (climb=${field[i].climbing}) splittede mens r${j} (climb=${field[j].climbing}) forblev, samme energi=${field[i].wprimeFrac}`,
            );
          }
        }
      },
    ),
    { numRuns: 200, seed: 4030 },
  );
});

// ── #4604: alvors-skalering + wprimeMax=0-guarden ────────────────────────

test("#4604 climbSeverity01: 0 uden stigning, monotont voksende, clampet til 1", () => {
  assert.equal(climbSeverity01(0, 10), 0, "0 % gradient => ingen selektions-alvor");
  assert.equal(climbSeverity01(7, 0), 0, "0 km laengde => ingen selektions-alvor");
  assert.ok(
    climbSeverity01(5, 2) < climbSeverity01(7, 5),
    "stejlere OG laengere stigning skal have hoejere alvor",
  );
  assert.ok(climbSeverity01(5, 2) < climbSeverity01(5, 6), "laengere stigning, samme gradient => hoejere alvor");
  assert.ok(climbSeverity01(4, 3) < climbSeverity01(9, 3), "stejlere stigning, samme laengde => hoejere alvor");
  assert.equal(climbSeverity01(30, 40), 1, "ekstrem stigning clampes til 1");
});

test("#4604 energi-leddet er alvors-skaleret: en smaabakke shredder ikke et udmattet felt", () => {
  // 12 ryttere med IDENTISK klatre-evne (deficit-vejen er derfor doed) og en
  // reserve der er koert helt i bund — praecis situationen sent paa en flad
  // etape. FOER fixet oversteg energi-leddet alene splitThreshold uanset
  // stigningens stoerrelse, saa hele feltet blev shellet paa den foerste bakke.
  const ids = Array.from({ length: 12 }, (_, i) => `r${i}`);
  const entrants = ids.map((id) => entrant(id, { climbing: 50 }));
  // wprime lige OVER 0, saa den wprime-tvungne (fysiologisk absolutte) gren
  // ikke er den der maales — det er score-vejen der testes her.
  const overrides = Object.fromEntries(ids.map((id) => [id, { wprime: 0.001, wprimeMax: 0.4 }]));

  const tinyHill = climbSegment({ from_km: 50, to_km: 52, avg_gradient: 3, category: "4" });
  const hcClimb = climbSegment({ from_km: 50, to_km: 62, avg_gradient: 9, category: "HC" });

  const tinyOut = climbSelectionHook(makeState(entrants, overrides), makeCtx(entrants, tinyHill));
  const hcOut = climbSelectionHook(makeState(entrants, overrides), makeCtx(entrants, hcClimb));

  const tinySplit = splitRiderIdsFrom(tinyOut.state).size;
  const hcSplit = splitRiderIdsFrom(hcOut.state).size;

  assert.equal(tinySplit, 0, "en 2 km/3 %-bakke maa ikke splitte et felt med identisk klatre-evne");
  assert.ok(hcSplit > 0, "en 12 km/9 %-klatring SKAL kunne selektere det samme felt");
});

test("#4604 wprimeMax=0 goer en rytter maksimalt saarbar, ikke immun", () => {
  // Rytteren uden anaerob kapacitet (punch=acceleration=sprint=0) skal splitte
  // FOER en normal rytter med samme klatre-evne og fuld reserve. FOER fixet
  // returnerede energyDeficit01 0 ("helt frisk") for ham, saa han overlevede
  // hver eneste udvaelgelse og vandt massespurter med sprint-evne 0.
  const zero = entrant("zero", { punch: 0, acceleration: 0, sprint: 0, climbing: 50 });
  const normal = [entrant("n1", { climbing: 50 }), entrant("n2", { climbing: 50 }), entrant("n3", { climbing: 99 })];
  const entrants = [zero, ...normal];
  const overrides: Record<string, Partial<RiderState>> = {
    zero: { wprime: 0.0001, wprimeMax: 0 },
    n1: { wprime: 0.4, wprimeMax: 0.4 },
    n2: { wprime: 0.4, wprimeMax: 0.4 },
    n3: { wprime: 0.4, wprimeMax: 0.4 },
  };
  const segment = climbSegment({ from_km: 50, to_km: 60, avg_gradient: 8, category: "1" });
  const out = climbSelectionHook(makeState(entrants, overrides), makeCtx(entrants, segment));
  const split = splitRiderIdsFrom(out.state);

  assert.ok(split.has("zero"), "rytteren uden anaerob kapacitet skal selekteres bagud");
  assert.ok(!split.has("n3"), "gruppens staerkeste klatrer med fuld reserve skal blive i front");
});

// ── #5580 (M1 punkt 1): indsatsens gevinst paa stigningen ──────────────────

const LADDER: EffortLevel[] = ["grupetto", "save", "normal", "protect", "all_out"];

test("#5580 effortClimbScoreFactor: normal og manglende effort er praecis 1 (bit-uaendret)", () => {
  for (const reserve of [0, 0.25, 0.5, 1]) {
    assert.equal(effortClimbScoreFactor("normal", reserve), 1);
    assert.equal(effortClimbScoreFactor(undefined, reserve), 1);
  }
});

test("#5580 effortClimbScoreFactor: tom reserve giver intet led paa noget trin (han knaekker, gevinsten er betalt med reserven)", () => {
  for (const effort of LADDER) assert.equal(effortClimbScoreFactor(effort, 0), 1, effort);
});

test("#5580 relief-tabellen: normal er 0, og trappen er ikke-faldende (grupetto <= save <= normal <= protect <= all_out)", () => {
  const relief = EFFORT_GAIN_EXTRA_TUNING.climbScoreRelief;
  assert.equal(relief.normal, 0);
  for (let i = 1; i < LADDER.length; i++) {
    assert.ok(relief[LADDER[i]!] >= relief[LADDER[i - 1]!], `${LADDER[i]} < ${LADDER[i - 1]}`);
  }
  assert.ok(relief.all_out > relief.normal && relief.protect > relief.normal, "de to hoeje trin skal koebe noget");
  assert.ok(relief.save < relief.normal, "save skal give slip tidligere");
});

test("#5580 effortClimbScoreFactor: ikke-stigende op ad trappen og aldrig negativ, for enhver reserve (fast-check, 200 runs)", async () => {
  await fc.assert(
    fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (reserve) => {
      const factors = LADDER.map((e) => effortClimbScoreFactor(e, reserve));
      for (let i = 1; i < factors.length; i++) {
        assert.ok(factors[i]! <= factors[i - 1]!, `${LADDER[i]} har stoerre faktor end ${LADDER[i - 1]} ved reserve ${reserve}`);
      }
      for (const f of factors) assert.ok(f >= 0);
    }),
    { numRuns: 200, seed: 5580 },
  );
});

test("#5580 effortClimbScorePenalty: kun de lave trin, aldrig negativ, ikke-stigende op ad trappen", async () => {
  const penalty = EFFORT_GAIN_EXTRA_TUNING.climbScorePenalty;
  assert.equal(penalty.normal, 0);
  assert.equal(penalty.protect, 0);
  assert.equal(penalty.all_out, 0);
  assert.ok(penalty.save > 0 && penalty.grupetto >= penalty.save, "save og grupetto skal give slip tidligere");
  await fc.assert(
    fc.property(
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      (severity, deficit) => {
        const values = LADDER.map((e) => effortClimbScorePenalty(e, severity, deficit));
        for (let i = 1; i < values.length; i++) {
          assert.ok(values[i]! <= values[i - 1]!, `${LADDER[i]} straffes mere end ${LADDER[i - 1]}`);
        }
        for (const v of values) assert.ok(v >= 0);
        assert.equal(effortClimbScorePenalty("normal", severity, deficit), 0);
      },
    ),
    { numRuns: 200, seed: 5580 },
  );
});

test("#5580 effortClimbScorePenalty: 0 uden stigning og 0 for gruppens bedste klatrer, ikke-faldende i underskuddet", () => {
  assert.equal(effortClimbScorePenalty("save", 0, 0.5), 0, "ingen stigning, ingen udvaelgelse");
  assert.equal(effortClimbScorePenalty("save", 1, 0), 0, "den staerkeste i gruppen kan ikke give slip fra svagere");
  let prev = -1;
  for (const deficit of [0, 0.02, 0.05, 0.1, 0.3, 1]) {
    const v = effortClimbScorePenalty("grupetto", 0.8, deficit);
    assert.ok(v >= prev, `ikke-faldende i underskuddet (${deficit})`);
    prev = v;
  }
  assert.equal(effortClimbScorePenalty(undefined, 1, 1), 0);
});

/**
 * Felt til trappe-testen: to staerke klatrere (gruppens reference) + én
 * "kantrytter" med lavere klatre-evne og en halvt braendt reserve. Kun
 * kantrytterens indsats varieres; hans rider_id er den samme i alle varianter,
 * saa stoej-rullet er identisk og forskellen er indsatsen alene.
 */
function edgeRiderSplit(effort: EffortLevel, seed: string, wprimeFraction = 0.6): boolean {
  const entrants = [
    entrant("lead-a", { climbing: 80 }),
    entrant("lead-b", { climbing: 80 }),
    { ...entrant("edge", { climbing: 40 }), effort },
  ];
  const state = makeState(entrants, { edge: { wprimeMax: 0.4, wprime: 0.4 * wprimeFraction } });
  const segment = climbSegment({ avg_gradient: 5, from_km: 0, to_km: 4 });
  const out = climbSelectionHook(state, makeCtx(entrants, segment, seed));
  return splitRiderIdsFrom(out.state).has("edge");
}

test("#5580 MONOTONI pr. trin (100 seeds): P(sat) er ikke-stigende op ad trappen ved samme evne og samme reserve", () => {
  const seeds = Array.from({ length: 100 }, (_, i) => `ladder-${i}`);
  const splitCount = new Map<EffortLevel, number>(LADDER.map((e) => [e, 0]));
  for (const seed of seeds) {
    const splits = LADDER.map((e) => edgeRiderSplit(e, seed));
    // Pr. seed: er rytteren sat paa et hoejere trin, er han ogsaa sat paa alle lavere.
    for (let i = 1; i < splits.length; i++) {
      assert.ok(!(splits[i] && !splits[i - 1]), `${seed}: sat paa ${LADDER[i]} men ikke paa ${LADDER[i - 1]}`);
    }
    LADDER.forEach((e, i) => splitCount.set(e, splitCount.get(e)! + (splits[i] ? 1 : 0)));
  }
  assert.ok(
    splitCount.get("all_out")! < splitCount.get("normal")!,
    "all_out skal koebe position: kantrytteren skal sidde fast oftere end paa normal",
  );
  assert.ok(splitCount.get("save")! > splitCount.get("normal")!, "save skal give slip oftere end normal");
});

// ── #6079 (ejer 2/10, beslutning D, KUN orders_gc_v1) ────────────────────────

test("#6079 orders_gc_v1-tabellerne aendrer kun save, og trappen holder", () => {
  const legacy = EFFORT_GAIN_EXTRA_TUNING;
  const gc = ORDERS_GC_V1_CLIMB_GAIN_TUNING;
  for (const effort of LADDER) {
    if (effort === "save") continue;
    assert.equal(gc.climbScoreRelief[effort], legacy.climbScoreRelief[effort], effort);
    assert.equal(gc.climbScorePenalty[effort], legacy.climbScorePenalty[effort], effort);
  }
  // Mindre tab for save end legacy, men stadig et tab mod normal.
  assert.ok(gc.climbScoreRelief.save > legacy.climbScoreRelief.save);
  assert.ok(gc.climbScoreRelief.save < 0);
  assert.ok(gc.climbScorePenalty.save < legacy.climbScorePenalty.save);
  assert.ok(gc.climbScorePenalty.save > 0);
  for (let i = 1; i < LADDER.length; i++) {
    assert.ok(gc.climbScoreRelief[LADDER[i]!] >= gc.climbScoreRelief[LADDER[i - 1]!], `relief ${LADDER[i]}`);
    assert.ok(gc.climbScorePenalty[LADDER[i]!] <= gc.climbScorePenalty[LADDER[i - 1]!], `penalty ${LADDER[i]}`);
  }
});

function edgeRiderSplitRev(effort: EffortLevel, seed: string, rulesRevision: "legacy" | "orders_gc_v1"): boolean {
  const entrants = [
    entrant("lead-a", { climbing: 80 }),
    entrant("lead-b", { climbing: 80 }),
    { ...entrant("edge", { climbing: 40 }), effort },
  ];
  const state = makeState(entrants, { edge: { wprimeMax: 0.4, wprime: 0.4 * 0.6 } });
  const segment = climbSegment({ avg_gradient: 5, from_km: 0, to_km: 4 });
  const ctx: SegmentHookContext = { ...makeCtx(entrants, segment, seed), rulesRevision };
  const out = climbSelectionHook(state, ctx);
  return splitRiderIdsFrom(out.state).has("edge");
}

test("#6079 MONOTONI under orders_gc_v1 (100 seeds): trappen vender ikke, save giver stadig slip oftere end normal, men ikke oftere end i legacy", () => {
  const seeds = Array.from({ length: 100 }, (_, i) => `ladder-${i}`);
  let saveGc = 0;
  let saveLegacy = 0;
  let normalGc = 0;
  for (const seed of seeds) {
    const splits = LADDER.map((e) => edgeRiderSplitRev(e, seed, "orders_gc_v1"));
    for (let i = 1; i < splits.length; i++) {
      assert.ok(!(splits[i] && !splits[i - 1]), `${seed}: sat paa ${LADDER[i]} men ikke paa ${LADDER[i - 1]}`);
    }
    if (splits[LADDER.indexOf("save")]) saveGc += 1;
    if (splits[LADDER.indexOf("normal")]) normalGc += 1;
    const legacySave = edgeRiderSplitRev("save", seed, "legacy");
    if (legacySave) saveLegacy += 1;
    // Legacy-revisionen er bit-identisk med en ctx uden revision.
    assert.equal(legacySave, edgeRiderSplit("save", seed));
  }
  assert.ok(saveGc > normalGc, "save skal stadig give slip oftere end normal");
  assert.ok(saveGc <= saveLegacy, "save maa ikke give slip oftere end i legacy");
});

test("#5813: en tom reserve tvinger kun rytteren af paa en stigning af en vis alvor", () => {
  const min = CLIMB_SELECTION_EXTRA_TUNING.wprimeForcedMinSeverity;
  assert.equal(wprimeDepletionForcesSplit(0, min), true, "paa taersklen: tvunget af");
  assert.equal(wprimeDepletionForcesSplit(0, 1), true, "HC-stigning: tvunget af");
  assert.equal(wprimeDepletionForcesSplit(0, min / 2), false, "et lille bump: haenger paa");
  assert.equal(wprimeDepletionForcesSplit(0.01, 1), false, "reserve tilbage: aldrig tvunget af");
  assert.equal(wprimeDepletionForcesSplit(0, Number.NaN), false, "ukendt alvor: ingen tvangs-split");
  // Monoton i alvor: kan en rytter tvinges af paa en bakke, kan han ogsaa paa en haardere.
  let forcedOnce = false;
  for (let i = 0; i <= 20; i++) {
    const forced = wprimeDepletionForcesSplit(0, i / 20);
    if (forcedOnce) assert.equal(forced, true, `alvor ${i / 20}: tvangs-splittet forsvandt paa en haardere stigning`);
    forcedOnce ||= forced;
  }
});

test("#5813: en udkoert rytter haenger paa over et lille bump (ingen split); paa en rigtig stigning saettes han af", () => {
  const entrants = [entrant("a"), entrant("b"), entrant("c")];
  const state = makeState(entrants, { c: { wprime: 0 } });
  // 1,1 km paa 5 %: under taersklen.
  const bump = climbSegment({ avg_gradient: 5, from_km: 0, to_km: 1.1 });
  assert.ok(climbSeverity01(5, 1.1) < CLIMB_SELECTION_EXTRA_TUNING.wprimeForcedMinSeverity);
  const onBump = climbSelectionHook(state, makeCtx(entrants, bump));
  assert.ok(!splitRiderIdsFrom(onBump.state).has("c"), "c skal haenge paa over bumpet");
  assert.equal(onBump.events.length, 0);
  // 3 km paa 6 %: over taersklen.
  const climb = climbSegment({ avg_gradient: 6, from_km: 0, to_km: 3 });
  const onClimb = climbSelectionHook(state, makeCtx(entrants, climb));
  assert.ok(splitRiderIdsFrom(onClimb.state).has("c"), "c skal saettes af paa stigningen");
});

test("#5580 knaek: med tom reserve koeber all_out intet (W'=0 er stadig fysiologisk absolut)", () => {
  for (const seed of ["crack-1", "crack-2", "crack-3"]) {
    assert.equal(edgeRiderSplit("all_out", seed, 0), true, `${seed}: all_out med tom reserve skal knaekke`);
    assert.equal(edgeRiderSplit("normal", seed, 0), true, `${seed}: kontrol`);
  }
});
