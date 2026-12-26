// #9895 (KUN s5_profiles_v3, SLUKKET): hvornaar en klassementskaptajn spurter i feltets flade massespurt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHookCtx } from "../testUtils/makeHookCtx.ts";
import { RACE_V4_TUNING } from "../tuning.ts";
import { finaleHook } from "../finale.ts";
import type { AbilityKey, EngineState, Entrant, GcContext, RaceGroup, RiderRole, RiderState, RouteV2, Segment, TeamOrder } from "../types.ts";
import { buildStageOrderPlan } from "../orders/teamOrdersAdapter.ts";
import { captainBunchSprint9895On, captainFinishFromEffort9895, captainFinishFromTask9895, captainFinishOrderFromRow9895 } from "./captainSprint9895.ts";

const KEYS: AbilityKey[] = ["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression", "tactics"];
const abilities = (over: Partial<Record<AbilityKey, number>>) => ({ ...Object.fromEntries(KEYS.map((k) => [k, 50])), ...over }) as Record<AbilityKey, number>;
const rider = (id: string, team_id: string, role: RiderRole, over: Partial<Record<AbilityKey, number>> = {}): Entrant => ({ rider_id: id, team_id, abilities: abilities(over), role, effort: "normal", condition: 1 });
const fast = (v: number) => ({ sprint: v, acceleration: v, positioning: v });

/** Hurtig, men klatring er hans staerkeste side: kun reglen om en chance kan lade ham spurte. */
const FAST_CLIMBER = { ...fast(95), climbing: 97 };
/** Spurt er hans staerkeste side, men han er langt fra feltets hurtigste. */
const SLOW_SPRINTER = { ...fast(52), climbing: 40, time_trial: 40, punch: 40, cobblestone: 40 };

type Scene = { captain: Partial<Record<AbilityKey, number>>; mate?: RiderRole; mateElsewhere?: boolean; tasks?: Record<string, string>; orders?: TeamOrder[]; on?: boolean; gc?: GcContext | null; behindBreak?: boolean };

const RIVALS = 40;
/** Kaptajnens plads (0 = foerst) i et felt, hvor feltets hurtigste er en anden end ham. */
function captainPlace(scene: Scene): number {
  const { on = true, gc = standings([]) } = scene;
  const entrants: Record<string, Entrant> = { cap: rider("cap", "A", "captain", scene.captain), mate: rider("mate", "A", scene.mate ?? "helper", fast(60)), esc: rider("esc", "E", "hunter") };
  for (let i = 0; i < RIVALS; i++) entrants[`r${String(i).padStart(2, "0")}`] = rider(`r${String(i).padStart(2, "0")}`, `T${i}`, i === 0 ? "sprint_captain" : "helper", { ...fast(i === 0 ? 85 : 78 - i), climbing: 90 - i });
  const ids = Object.keys(entrants);
  const riders = Object.fromEntries(ids.map((id) => [id, { rider_id: id, group_id: "peloton-0", cp: 0.5, wprimeMax: 1, wprime: 1, dayform: 0, seconds_over_cp: 0, work_norm: 0, incidents: 0, status: "racing", time_seconds: 0 } as RiderState]));
  const away = scene.mateElsewhere ? ["mate"] : [];
  const field = ids.filter((id) => !away.includes(id) && !(scene.behindBreak && id === "esc"));
  const groups: RaceGroup[] = [
    ...(scene.behindBreak ? [{ id: "break-0", kind: "breakaway", origin: "breakaway", rider_ids: ["esc"], gap_seconds: 0, cohesion: 1 } as RaceGroup] : []),
    { id: "peloton-0", kind: "peloton", rider_ids: field, gap_seconds: scene.behindBreak ? 600 : 0, cohesion: 1 },
    ...(away.length ? [{ id: "tail-0", kind: "chase", rider_ids: away, gap_seconds: 900, cohesion: 1 } as RaceGroup] : []),
  ];
  const state: EngineState = { km: 140, groups, riders, virtual_gc: Object.fromEntries(ids.map((id) => [id, 0])) };
  const segment = { kind: "flat", from_km: 140, to_km: 150 } as Segment;
  const route = { distance_km: 150, profile_type: "flat", finale_type: "flat_sprint", segments: [segment], weather: { kind: "sun", wind_exposure: 0.1 }, waypoints: [] } as unknown as RouteV2;
  const ctx = {
    ...makeHookCtx({ segment, route, entrants, tuning: RACE_V4_TUNING, seed: "9895-finale", orders: scene.orders ?? [] }),
    gcContext: gc, s5ProfilesV3: true as const,
    ...(on ? { captainBunchSprint9895: { tasks: (scene.tasks ?? {}) as never } } : {}),
  };
  const order = finaleHook(state, ctx).state.finish_order ?? [];
  assert.equal(order.length, ids.length, "ingen rytter tabes");
  return order.indexOf("cap") - (scene.behindBreak ? 1 : 0);
}

/** Klassementet: `front` ligger forrest med store huller; alle andre langt efter. */
function standings(front: string[]): GcContext {
  const rest = Array.from({ length: RIVALS }, (_, i) => `r${String(i).padStart(2, "0")}`);
  const order = [...front, ...rest.filter((id) => !front.includes(id)), ...["cap", "mate", "esc"].filter((id) => !front.includes(id))];
  return { status: "standings", stage_number: 5, leader_id: order[0], stages_remaining: 0, threat_model: "s5", race_gc_stages: [1, 2, 3, 4, 5].map((n) => ({ stage_number: n, profile_type: "mountain", demand: { climbing: 1 } })), standings: order.map((rider_id, i) => ({ rider_id, rank: i + 1, gap_seconds: i * 60 })) } as unknown as GcContext;
}
const SPRINTS = 3; // blandt de allerforreste
const ROLLS = 20; // bag spurtens front (#2757)

test("#9895 slukket: kaptajnen ruller i maal som i dag, ogsaa med ordre", () => {
  assert.ok(captainPlace({ captain: FAST_CLIMBER, on: false }) >= ROLLS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, on: false, tasks: { cap: "ride_for_result" } }) >= ROLLS);
});

test("#9895 trin 1: spillerens opgave de sidste km afgoer det, i begge retninger", () => {
  const slow = { climbing: 90 };
  const slowRolls = captainPlace({ captain: slow });
  assert.ok(slowRolls >= ROLLS, "uden ordre ruller han");
  // En langsom kaptajn med ordre spurter: hans plads er hans egen score, ikke indrulningens.
  assert.ok(captainPlace({ captain: { ...FAST_CLIMBER }, mate: "sprint_captain", tasks: { cap: "ride_for_result" } }) < SPRINTS, "ordren slaar holdets Sprinter");
  assert.ok(captainPlace({ captain: FAST_CLIMBER, gc: standings(["cap"]), tasks: { cap: "attack" } }) < SPRINTS, "ordren slaar klassementet");
  assert.ok(captainPlace({ captain: FAST_CLIMBER, tasks: { cap: "ride_in" } }) >= ROLLS, "ride_in: han ruller, selv om han har en chance");
  assert.ok(captainPlace({ captain: FAST_CLIMBER, tasks: { cap: "stay_sheltered" } }) < SPRINTS, "en opgave uden mening om spurten lader reglen afgoere det");
});

test("#9895 trin 1: uden etapeplan taeller spillerens gemte indsats", () => {
  const order = (choice: "sprint" | "roll"): TeamOrder[] => [{ team_id: "A", kind: "captain_finish_9895", params: { riders: [{ rider_id: "cap", finish: choice }] } }];
  assert.ok(captainPlace({ captain: FAST_CLIMBER, gc: standings(["cap"]), orders: order("sprint") }) < SPRINTS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, orders: order("roll") }) >= ROLLS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, gc: standings(["cap"]), orders: order("sprint").map((o) => ({ ...o, team_id: "T1" })) }) >= ROLLS, "et andet holds ordre styrer ham ikke");
  assert.ok(captainPlace({ captain: FAST_CLIMBER, orders: order("roll"), tasks: { cap: "ride_for_result" } }) < SPRINTS, "etapeplanen vinder over den gamle indsats");
});

test("#9895 trin 2: sidder holdets Sprinter i spurten, ruller kaptajnen; er han sat, spurter kaptajnen", () => {
  assert.ok(captainPlace({ captain: FAST_CLIMBER, mate: "sprint_captain" }) >= ROLLS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, mate: "sprint_captain", mateElsewhere: true }) < SPRINTS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, mate: "helper" }) < SPRINTS, "en hjaelper stopper ham ikke");
});

test("#9895 trin 3: er spurt hans staerkeste side, spurter han, ogsaa som klassementsfavorit og uden en chance", () => {
  const spurter = { ...fast(95), climbing: 60 };
  assert.ok(captainPlace({ captain: spurter, gc: standings(["cap"]) }) < SPRINTS);
  // Langsom sprinter: han ruller ikke, saa hans plads er den samme som med en ordre om at spurte.
  assert.equal(captainPlace({ captain: SLOW_SPRINTER }), captainPlace({ captain: SLOW_SPRINTER, tasks: { cap: "ride_for_result" } }));
  assert.notEqual(captainPlace({ captain: SLOW_SPRINTER }), captainPlace({ captain: SLOW_SPRINTER, on: false }));
});

test("#9895 trin 4 og 5: blandt de hurtigste spurter han, medmindre han koerer med om klassementet; ellers ruller han", () => {
  assert.ok(captainPlace({ captain: FAST_CLIMBER }) < SPRINTS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, gc: standings(["cap"]) }) >= ROLLS, "klassementsfavorit");
  const middling = { ...fast(70), climbing: 97 };
  assert.equal(captainPlace({ captain: middling }), captainPlace({ captain: middling, on: false }), "uden en chance: praecis som i dag");
});

test("#9895 trin 4: kan klassementsfavoritterne ikke regnes ud, ruller han som i dag", () => {
  const gc = { ...(standings([]) as object), race_gc_stages: undefined } as unknown as GcContext;
  assert.ok(captainPlace({ captain: FAST_CLIMBER, gc }) >= ROLLS);
});

test("#9895: samme svar i feltet bag et overlevende udbrud", () => {
  assert.ok(captainPlace({ captain: FAST_CLIMBER, behindBreak: true }) < SPRINTS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, behindBreak: true, on: false }) >= ROLLS);
  assert.ok(captainPlace({ captain: FAST_CLIMBER, behindBreak: true, mate: "sprint_captain" }) >= ROLLS);
});

test("#9895: et endagsloeb er uaendret", () => {
  const gc = { status: "one_day" } as GcContext;
  for (const captain of [FAST_CLIMBER, SLOW_SPRINTER]) for (const tasks of [{}, { cap: "ride_in" }] as Array<Record<string, string>>) {
    assert.equal(captainPlace({ captain, gc, tasks }), captainPlace({ captain, gc, tasks, on: false }));
  }
});

test("#9895: opgave og indsats oversat til en mening om spurten", () => {
  assert.deepEqual(["ride_for_result", "attack", "ride_in", "grupetto", "stay_sheltered", "follow_moves", "breakaway"].map((t) => captainFinishFromTask9895(t as never)), ["sprint", "sprint", "roll", "roll", null, null, null]);
  assert.deepEqual(["all_out", "save", "grupetto", "normal", "protect", undefined].map((e) => captainFinishFromEffort9895(e)), ["sprint", "roll", "roll", null, null, null]);
});

test("#9895: kun spillerens egen gemte raekke uden etapeplan bliver en ordre", () => {
  const riders = [{ rider_id: "a", effort: "all_out" }, { rider_id: "b", effort: "save" }, { rider_id: "c", effort: "normal" }, { rider_id: "d", effort: "save", plan: [{ task: "stay_sheltered" }] }, null, { effort: "save" }];
  assert.deepEqual(captainFinishOrderFromRow9895("t", { riders })?.params, { riders: [{ rider_id: "a", finish: "sprint" }, { rider_id: "b", finish: "roll" }] });
  assert.equal(captainFinishOrderFromRow9895("t", { riders: [{ rider_id: "c", effort: "normal" }] }), null);
  assert.equal(captainFinishOrderFromRow9895("t", undefined), null);
});

test("#9895 adapteren: ordren findes kun med kontakten", () => {
  const plan = (on: boolean) => buildStageOrderPlan({
    rows: [{ team_id: "t", stage_number: 1, riders: [{ rider_id: "a", effort: "save" }] }], stageNumber: 1,
    roster: [{ team_id: "t", rider_id: "a", role: "captain" }],
    context: { route: { profile_type: "flat", finale_type: "flat_sprint" }, rules_revision: "s5_profiles_v3", ...(on ? { captain_bunch_sprint_9895: true } : {}) } as never,
  }).orders;
  const extra = plan(true).filter((o) => o.kind === "captain_finish_9895");
  assert.equal(extra.length, 1);
  assert.equal(JSON.stringify(plan(true).filter((o) => o.kind !== "captain_finish_9895")), JSON.stringify(plan(false)));
});

test("#9895: kontakten kraever praecis true og s5_profiles_v3", () => {
  assert.equal(captainBunchSprint9895On({ captain_bunch_sprint_9895: true, rules_revision: "s5_profiles_v3" } as never), true);
  assert.equal(captainBunchSprint9895On({ captain_bunch_sprint_9895: true, rules_revision: "s5_profiles_v2" } as never), false);
  for (const v of [undefined, null, false, "on"]) assert.equal(captainBunchSprint9895On({ captain_bunch_sprint_9895: v, rules_revision: "s5_profiles_v3" } as never), false);
});
