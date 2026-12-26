// #5574 og #9895: reglerne virker ogsaa i selve loebet, ikke kun i deres egne funktioner. Hver proeve
// daekker ledninger i segmentLoop.ts: tages en ledning ud, fejler proeven.
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MECHANIC_HOOKS, runSegmentLoop } from "./segmentLoop.ts";
import { finaleHook } from "./finale.ts";
import { splitGroup } from "./groups.ts";
import { frozenField } from "./testUtils/oldRevisionDigests6199.ts";
import { RACE_V4_TUNING } from "./tuning.ts";
import { STAGE_PLAN_ORDER_KIND } from "../../stagePlanEngine.ts";
import { TASK_EFFORT, type StagePlanLeg } from "../../stagePlan.ts";
import { LEADOUT_ORDER_KIND } from "./mechanics/leadout.ts";
import { OWN_RACE_5574_EVENT, OWN_RACE_5574_ORDER_KIND } from "./mechanics/helperOwnRace5574.ts";
import type { EngineState, SegmentHookContext, StageInput, TeamOrder } from "./types.ts";

const FIELD = frozenField().slice(0, 18);
const TEAM = String(FIELD[0]!.team_id);
const [CAP, H1, H2] = FIELD.filter((e) => String(e.team_id) === TEAM).map((e) => e.rider_id) as [string, string, string];
const LAST = 11;

/** 12 stykker a 10 km (er etapen laengere, ender den paa en lang nedkoersel). Holdet har sprinttog, evt. etapeplaner, og H1 har faaet ordren. */
function input(opts: { rule?: boolean; captainRule?: boolean; plan?: StagePlanLeg[]; captainPlan?: StagePlanLeg[]; stageKm?: number } = {}): StageInput {
  const plans = [...(opts.plan ? [{ rider_id: H1, legs: opts.plan }] : []), ...(opts.captainPlan ? [{ rider_id: CAP, legs: opts.captainPlan }] : [])];
  const orders = [
    { team_id: TEAM, kind: LEADOUT_ORDER_KIND, params: { leadout_rider_ids: [H1, H2] } },
    { team_id: TEAM, kind: OWN_RACE_5574_ORDER_KIND, params: { riders: [H1] } },
    ...(plans.length ? [{ team_id: TEAM, kind: STAGE_PLAN_ORDER_KIND, params: { riders: plans } }] : []),
  ];
  return {
    startlist: FIELD.map((e) => ({ ...e, role: e.rider_id === CAP ? "captain" : String(e.team_id) === TEAM ? "helper" : e.role, effort: "normal" })),
    orders, seed: "5574-loop", tuning: RACE_V4_TUNING, rules_revision: "s5_profiles_v3",
    ...(opts.rule ? { helper_if_captain_dropped_5574: true } : {}),
    ...(opts.captainRule ? { captain_bunch_sprint_9895: true } : {}),
    route: {
      distance_km: opts.stageKm ?? 120, profile_type: "flat", finale_type: "flat_sprint", weather: { kind: "sun", wind_exposure: 0 },
      segments: Array.from({ length: LAST + 1 }, (_, i) => ({ kind: i === LAST && opts.stageKm ? "descent" : "flat", from_km: i * 10, to_km: i === LAST ? opts.stageKm ?? 120 : (i + 1) * 10 })),
      waypoints: [{ kind: "finish", index: 0, name: "C", km: opts.stageKm ?? 120 }],
    },
  } as unknown as StageInput;
}

type Seen = { entrants: SegmentHookContext["entrants"]; orders: readonly TeamOrder[]; tasks: Record<string, unknown> };
const picture = (ctx: SegmentHookContext): Seen => ({ entrants: ctx.entrants, orders: ctx.orders, tasks: { ...(ctx as { stagePlanTasks?: Record<string, unknown> }).stagePlanTasks } });

/** Kaptajnen ryger bagud i stykke `dropAt` og bliver der. `seen[i]` er det, holdspillet faar i stykke i. */
function ride(stage: StageInput, over: { dropAt?: number; incidents?: (state: EngineState, index: number) => EngineState } = {}) {
  const seen: Seen[] = [];
  let finale: (Seen & { captain9895?: unknown }) | undefined;
  const loop = runSegmentLoop(stage, {
    ...DEFAULT_MECHANIC_HOOKS,
    teamPlay(state, ctx) {
      seen[ctx.segmentIndex] = picture(ctx);
      if (ctx.segmentIndex !== (over.dropAt ?? 0)) return { state, events: [] };
      const main = state.groups.find((g) => g.rider_ids.includes(CAP))!;
      return { state: { ...state, groups: splitGroup(state.groups, main.id, [CAP], { id: "bag", kind: "chase", gapSecondsDelta: 120 }) }, events: [] };
    },
    ...(over.incidents ? { incidents: (state: EngineState, ctx: SegmentHookContext) => ({ state: over.incidents!(state, ctx.segmentIndex), events: [] }) } : {}),
    finale(state, ctx) {
      finale = { ...picture(ctx), captain9895: (ctx as { captainBunchSprint9895?: unknown }).captainBunchSprint9895 };
      return finaleHook(state, ctx);
    },
  });
  return { loop, seen, finale: finale!, own: loop.timeline.filter((e) => e.type === OWN_RACE_5574_EVENT) };
}

const trainOf = (seen: Seen) => seen.orders.find((o) => o.kind === LEADOUT_ORDER_KIND)!.params!["leadout_rider_ids"];

test("#5574 i loebet: startliste, opgave og sprinttog foelger hans eget loeb, og ingen andre roeres", () => {
  const { seen, own, finale } = ride(input({ rule: true }));
  assert.deepEqual(own.map((e) => [e.params["rider_id"], e.params["phase"], e.params["reason"]]), [[H1, "on", "dropped"]]);
  const from = own[0]!.km / 10;
  for (const [i, s] of seen.entries()) {
    const on = i >= from;
    assert.equal(s.entrants[H1]!.role, on ? "free_role" : "helper", `stykke ${i}`);
    assert.equal(s.tasks[H1], on ? "ride_for_result" : undefined, `stykke ${i}`);
    assert.deepEqual(trainOf(s), on ? [H2] : [H1, H2], `stykke ${i}`);
    assert.equal(s.entrants[H2]!.role, "helper");
  }
  assert.equal(finale.entrants[H1]!.role, "free_role", "ogsaa i finalen");
  assert.deepEqual(trainOf(finale), [H2]);
});

test("#5574 i loebet: uden kontakten er den gemte ordre uden virkning", () => {
  const { seen, own } = ride(input());
  assert.deepEqual(own, []);
  assert.ok(seen.every((s) => s.entrants[H1]!.role === "helper" && s.tasks[H1] === undefined));
});

test("#5574 i loebet: etapeplanen staar stille imens, og indsatsen er hans eget loebs", () => {
  const plan: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
  const rodeIn = (r: ReturnType<typeof ride>) => r.loop.timeline.some((e) => e.type === "stage_plan_leg" && e.params["rider_id"] === H1 && e.params["task"] === "ride_in");
  const without = ride(input({ plan }));
  assert.equal(rodeIn(without), true, "planen skifter ellers i de sidste km");
  const withRule = ride(input({ rule: true, plan }));
  assert.equal(rodeIn(withRule), false);
  assert.equal(withRule.seen[LAST]!.tasks[H1], "ride_for_result");
  assert.equal(withRule.finale.entrants[H1]!.role, "free_role");
  const own = TASK_EFFORT.ride_for_result;
  assert.equal(withRule.loop.state.stage_plan_efforts?.[H1], own, "juryens indsats");
  assert.equal(withRule.loop.state.stage_plan_load_efforts?.[H1], own, "traethedens indsats");
  assert.notEqual(without.loop.state.stage_plan_efforts?.[H1], own);
});

test("#5574 i loebet: skifter en holdkammerats plan paa det sidste stykke, koerer han stadig sit eget loeb i finalen", () => {
  // En nedkoersel deles ikke ved de sidste km (#7383), saa kaptajnens skift sker foerst ved maalet (#7333).
  const captainPlan: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
  const { finale, loop } = ride(input({ rule: true, captainPlan, stageKm: 135 }));
  assert.ok(loop.timeline.some((e) => e.type === "stage_plan_leg" && e.params["rider_id"] === CAP && e.params["at_finish"] === true));
  assert.equal(finale.entrants[H1]!.role, "free_role");
});

test("#5574 i loebet: ordren hviler, naar en hjaelper sad hos kaptajnen lige foer hans uheld", () => {
  // Uheldet saetter ham i stykke 2; hjaelperne sad i hans gruppe, da stykket begyndte.
  const crash = (state: EngineState, index: number): EngineState => {
    if (index !== 2) return state;
    const main = state.groups.find((g) => g.rider_ids.includes(CAP))!;
    return { ...state, groups: splitGroup(state.groups, main.id, [CAP], { id: "bag", kind: "chase", gapSecondsDelta: 120 }), incident_chasers: { [CAP]: "assisted" } };
  };
  const { own } = ride(input({ rule: true }), { dropAt: -1, incidents: crash });
  const on = own.find((e) => e.params["phase"] === "on");
  assert.ok(own.length > 0);
  assert.ok(!on || on.params["reason"] === "dropped_earlier", JSON.stringify(own.map((e) => [e.km, e.params])));
});

test("#5574 i loebet: var han allerede alene, da uheldet kom, hviler ordren ikke", () => {
  const chasing = (state: EngineState, index: number): EngineState => (index === 2 ? { ...state, incident_chasers: { [CAP]: "assisted" } } : state);
  const { own } = ride(input({ rule: true }), { dropAt: 2, incidents: chasing });
  assert.deepEqual(own.map((e) => [e.params["phase"], e.params["reason"]]), [["on", "dropped"]]);
});

test("#9895 i loebet: finalen faar opgaverne efter det sidste planskift, og kun med kontakten", () => {
  const captainPlan: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];
  const on = ride(input({ captainRule: true, captainPlan })).finale.captain9895 as { tasks: Record<string, unknown> };
  assert.equal(on.tasks[CAP], "ride_for_result");
  assert.equal(ride(input({ captainPlan })).finale.captain9895, undefined);
});
