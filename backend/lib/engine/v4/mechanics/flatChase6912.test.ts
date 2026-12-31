// #6912: syntetiske hook-scenarier, ingen kalibrerede balancevaerdier.
import test from "node:test";
import assert from "node:assert/strict";
import { breakawayHook, crewForce6912 } from "./breakaway.ts";
import { makeHookCtx } from "../testUtils/makeHookCtx.ts";
import { BREAKAWAY_EXTRA_TUNING, RACE_V4_TUNING } from "../tuning.ts";
import { s5V3RealisticLeadCeilingSeconds } from "./breakawayV3_6804.ts";
import { OWN_STANCE_6912_PARAM } from "./breakawayHold6912.ts";
import { TEAM_TACTICS_ORDER_KIND } from "./breakaway.ts";
import { LATE_TEST_6912 } from "../testUtils/holdField6912.ts";
import { longAttackGroupId7884 } from "./longAttack7884.ts";
import type { EngineState, Entrant, ProfileType, RaceGroup, RiderState, RouteV2 } from "../types.ts";

function fixture(profile: ProfileType = "flat", { intermediate = false, ownAhead = false, helpers = true } = {}) {
  const ceiling = s5V3RealisticLeadCeilingSeconds(profile, true);
  const groups: RaceGroup[] = [
    { id: "escape", kind: "breakaway", origin: "breakaway", rider_ids: ["e1", "e2"], gap_seconds: 0, cohesion: 1 },
    ...(intermediate ? [{ id: "solo", kind: "solo", rider_ids: ["solo"], gap_seconds: ceiling / 2, cohesion: 1 } as RaceGroup] : []),
    { id: "field", kind: "peloton", rider_ids: ["spr", ...(helpers ? ["h1", "h2", "h3", "h4"] : []), "other"], gap_seconds: ceiling * 2, cohesion: 1 },
  ];
  const entrants: Record<string, Entrant> = {};
  const riders: Record<string, RiderState> = {};
  for (const g of groups) for (const id of g.rider_ids) {
    const isBreak = g.id === "escape";
    const team = id === "spr" || id.startsWith("h") || (ownAhead && id === "e1") ? "sprint-team" : g.id;
    entrants[id] = { rider_id: id, team_id: team, role: id === "spr" ? "sprint_captain" : "helper", effort: "normal", condition: 1,
      abilities: { sprint: id === "spr" ? 90 : isBreak ? 5 : 10, flat: isBreak ? 80 : 50, tempo: isBreak ? 80 : 50, endurance: isBreak ? 80 : 50, climbing: 20, time_trial: 20 } } as Entrant;
    riders[id] = { rider_id: id, group_id: g.id, cp: .5, wprimeMax: .4, wprime: .4, dayform: 0, seconds_over_cp: 0, work_norm: 0, incidents: 0, status: "racing", time_seconds: 0 };
  }
  const route: RouteV2 = { distance_km: 200, profile_type: profile, finale_type: "bunch_sprint", segments: [{ kind: "flat", from_km: 0, to_km: 5 }, { kind: "flat", from_km: 120, to_km: 125 }], weather: { kind: "sun", wind_exposure: 0 }, waypoints: [] };
  const state: EngineState = { km: 120, groups, riders, virtual_gc: {} };
  const ctx: Parameters<typeof breakawayHook>[1] = { ...makeHookCtx({ segment: route.segments[1], segmentIndex: 1, route, entrants, tuning: RACE_V4_TUNING }), rulesRevision: "orders_gc_v1", ordersGcV3: true, s5ProfilesV1: true, s5ProfilesV2: true, s5ProfilesV3: true,
    gcContext: { status: "first_stage", stage_number: 1 } as const, sharedGroupTime: { entryGroups: groups, timeModelGeneration: 3 as const } };
  return { state, ctx, ceiling, entrants };
}

for (const profile of ["flat", "rolling"] as const) test(`#6912 ${profile}: interesserede sprinterhold holder terraen-forspring paa snoren uden GC`, () => {
  const { state, ctx, ceiling } = fixture(profile);
  const result = breakawayHook(state, ctx);
  const gap = result.state.groups.find(g => g.id === "field")!.gap_seconds - result.state.groups.find(g => g.id === "escape")!.gap_seconds;
  assert.ok(gap <= ceiling, "feltet skal overtage jagten paa det faktiske hul");
  assert.ok(result.state.riders.h1.team_cp_factor! < (state.riders.h1.team_cp_factor ?? 1), "hjaelperne betaler jagten");
  assert.equal(result.state.riders.spr.team_cp_factor, state.riders.spr.team_cp_factor, "sprintkaptajnen skaanes");
  assert.deepEqual(state, fixture(profile).state, "input er immutabelt");
});

test("#6912: en solo foran feltet skjuler ikke sprinterholdets jagt", () => {
  const { state, ctx, ceiling } = fixture("flat", { intermediate: true });
  const result = breakawayHook(state, ctx);
  assert.ok(result.state.groups.find(g => g.id === "field")!.gap_seconds <= ceiling, "selve feltet skal jage, ikke kun soloen");
});

test("#6912: egne foran og manglende hjaelpere giver ikke gratis sprint-jagt", () => {
  for (const options of [{ ownAhead: true }, { helpers: false }]) {
    const { state, ctx } = fixture("flat", options);
    const result = breakawayHook(state, ctx);
    assert.equal(result.state.riders.spr.team_cp_factor, state.riders.spr.team_cp_factor);
    if (options.ownAhead) assert.equal(result.state.riders.h1.team_cp_factor, state.riders.h1.team_cp_factor);
  }
});

function splitField({ allOut = false, descent = false, gc = false } = {}) {
  const f = fixture();
  const field = f.state.groups.find(g => g.id === "field")!;
  const middle: RaceGroup = { id: "middle", kind: "chase", rider_ids: ["h3", "h4"], gap_seconds: f.ceiling / 2, cohesion: 1 };
  field.rider_ids = field.rider_ids.filter(id => !middle.rider_ids.includes(id));
  f.state.groups.push(middle);
  for (const id of middle.rider_ids) f.state.riders[id].group_id = "middle";
  if (allOut) for (const id of ["h1", "h2", "h3", "h4", "other"]) f.entrants[id] = { ...f.entrants[id], effort: "all_out" };
  if (descent) {
    f.ctx.segment = { kind: "descent", from_km: 120, to_km: 125, technicality: 1 };
    f.ctx.route = { ...f.ctx.route, segments: [f.ctx.route.segments[0], f.ctx.segment] };
    f.state.finish_descent_regroup = { field: { topGapSeconds: f.ceiling * 2, closedSeconds: Number.MAX_SAFE_INTEGER }, middle: { topGapSeconds: f.ceiling / 2, closedSeconds: Number.MAX_SAFE_INTEGER } };
  }
  if (gc) {
    middle.gap_seconds = f.ceiling * 2;
    field.gap_seconds = f.ceiling * 4;
    for (const id of ["x1", "x2", "x3", "x4"]) {
      f.entrants[id] = { ...f.entrants.h1, rider_id: id };
      f.state.riders[id] = { ...f.state.riders.h1, rider_id: id };
      field.rider_ids.push(id);
    }
    f.entrants.h3 = { ...f.entrants.h3, role: "captain" };
    f.ctx.gcContext = { status: "standings", stage_number: 2, leader_id: "h3", standings: ["h3", "e1", "e2", "spr", "h4", "h1", "h2", "other"].map((id, i) => ({ rider_id: id, rank: i + 1, gap_seconds: i })) };
  }
  f.ctx.sharedGroupTime = { ...f.ctx.sharedGroupTime!, entryGroups: f.state.groups };
  return f;
}

test("#6912 review: begge jagtgrupper respekterer opbrugt nedkoerselsbog", () => {
  const { state, ctx } = splitField({ descent: true });
  const result = breakawayHook(state, ctx);
  assert.equal(result.state.groups.find(g => g.id === "field")!.gap_seconds, state.groups.find(g => g.id === "field")!.gap_seconds);
  assert.deepEqual(result.state.finish_descent_regroup, state.finish_descent_regroup);
});

test("#6912 review: et bageste felt med all_out-hjaelpere faar ikke gratis snor-kontrol", () => {
  const { state, ctx, ceiling } = splitField({ allOut: true });
  const result = breakawayHook(state, ctx);
  assert.ok(result.state.groups.find(g => g.id === "field")!.gap_seconds > ceiling);
  assert.equal(result.state.riders.h1.team_cp_factor, state.riders.h1.team_cp_factor);
});

test("#6912 review: feltets jagt erstatter ikke mellemgruppens klassementsjagt", () => {
  const { state, ctx } = splitField({ gc: true });
  const result = breakawayHook(state, ctx);
  assert.ok(result.state.groups.find(g => g.id === "middle")!.gap_seconds < state.groups.find(g => g.id === "middle")!.gap_seconds);
  assert.ok(result.state.riders.h4.team_cp_factor! < (state.riders.h4.team_cp_factor ?? 1));
});

test("#6912: filmen navngiver den foerste reelle indhentning, ikke blot det stoerste felt", () => {
  const { state, ctx } = splitField();
  state.groups.find(g => g.id === "middle")!.gap_seconds = 1;
  const entrants = ctx.entrants as Record<string, Entrant>;
  for (const id of ["h3", "h4"]) entrants[id] = { ...entrants[id], abilities: { ...entrants[id].abilities, sprint: 100, tempo: 100, endurance: 100 } };
  ctx.segment = { kind: "flat", from_km: ctx.route.distance_km - BREAKAWAY_EXTRA_TUNING.chaseFloorFinalKm - 5, to_km: ctx.route.distance_km };
  ctx.route = { ...ctx.route, finale_type: "breakaway", segments: [ctx.route.segments[0], ctx.segment] };
  ctx.rngForStage = () => () => 0.99;
  const result = breakawayHook(state, ctx);
  const caught = result.events.find(e => e.type === "breakaway_caught");
  assert.equal(caught?.params.chase_group_id, "middle");
  assert.ok(Number(caught?.params.exact_km) < ctx.segment.to_km);
});

test("#6912: feltets indhentning skjules ikke af en sammenlaegning inde i udbruddet", () => {
  const { state, ctx } = splitField();
  state.groups.find(g => g.id === "middle")!.origin = "breakaway";
  state.groups.find(g => g.id === "middle")!.gap_seconds = 0;
  ctx.segment = { kind: "flat", from_km: 195, to_km: 200 };
  ctx.route = { ...ctx.route, finale_type: "breakaway", segments: [ctx.route.segments[0], ctx.segment] };
  ctx.rngForStage = () => () => 0.99;
  const result = breakawayHook(state, ctx);
  assert.equal(result.events.find(e => e.type === "breakaway_caught")?.params.chase_group_id, "field");
});

test("#6912 review: flere jagtgrupper opkraever kun udbruddets arbejde een gang", () => {
  const one = fixture();
  const two = fixture("flat", { intermediate: true });
  const first = breakawayHook(one.state, one.ctx);
  const second = breakawayHook(two.state, two.ctx);
  for (const id of ["e1", "e2"]) assert.equal(second.state.riders[id].team_cp_factor, first.state.riders[id].team_cp_factor);
});

for (const profile of ["flat", "rolling"] as const) test(`#6912 ${profile}: endagsloeb med reel sprintkaptajn kontrollerer samme faktiske hul`, () => {
  const { state, ctx, ceiling } = fixture(profile);
  ctx.gcContext = { status: "one_day" };
  const result = breakawayHook(state, ctx);
  assert.ok(result.state.groups.find(g => g.id === "field")!.gap_seconds <= ceiling);
  assert.ok(result.state.riders.h1.team_cp_factor! < (state.riders.h1.team_cp_factor ?? 1));
});

test("#6912: filmen forklarer terraenets overskridelse uden jagt-interesse", () => {
  const { state, ctx, ceiling, entrants } = fixture("flat", { ownAhead: true });
  for (const id of state.groups.find(g => g.id === "field")!.rider_ids) entrants[id] = { ...entrants[id], team_id: "sprint-team" };
  ctx.sharedGroupTime = { ...ctx.sharedGroupTime!, entryGroups: state.groups.map(g => g.id === "field" ? { ...g, gap_seconds: ceiling } : g) };
  state.groups.find(g => g.id === "field")!.gap_seconds = ceiling + 1;
  ctx.segment = { kind: "climb", from_km: 120, to_km: 125, category: "4", avg_gradient: 4, top_elevation_m: 100 };
  ctx.route = { ...ctx.route, segments: [ctx.route.segments[0], ctx.segment] };
  const result = breakawayHook(state, ctx);
  assert.ok(result.events.some(e => e.type === "breakaway_unchased" && e.params.group_id === "escape"), "terraenets hul over snoren skal forklares, selv om lad-gaa-fasen er slut");
});

test("#6912: mellemgruppens manglende interesse skjuler ikke feltets jagt", () => {
  const { state, ctx, ceiling, entrants } = fixture("flat", { intermediate: true });
  entrants.solo = { ...entrants.solo, team_id: entrants.e1.team_id };
  ctx.sharedGroupTime = { ...ctx.sharedGroupTime!, entryGroups: state.groups.map(g => ({ ...g, gap_seconds: g.id === "escape" ? 0 : ceiling })) };
  state.groups.find(g => g.id === "solo")!.gap_seconds = ceiling + 1;
  state.groups.find(g => g.id === "field")!.gap_seconds = ceiling * 2;
  ctx.segment = { kind: "descent", from_km: 120, to_km: 125, technicality: 1 };
  ctx.route = { ...ctx.route, segments: [ctx.route.segments[0], ctx.segment] };
  state.finish_descent_regroup = {
    field: { topGapSeconds: ceiling * 2, closedSeconds: Number.MAX_SAFE_INTEGER },
    solo: { topGapSeconds: ceiling + 1, closedSeconds: Number.MAX_SAFE_INTEGER },
  };
  const result = breakawayHook(state, ctx);
  assert.ok(result.state.riders.h1.team_cp_factor! < (state.riders.h1.team_cp_factor ?? 1), "feltets hjaelper udfoerer jagtarbejde");
  assert.equal(result.events.some(e => e.type === "breakaway_unchased" && e.params.group_id === "escape"), false, "mellemgruppen maa ikke erklaere hele udbruddet ujaget");
});

// ── Udbruddet holdes paa afstand (lateCatch6912.ts, KUN kontakten) ──────────

/** Er holdets hjaelpere brugt paa stykket? */
const helpersPaid = (state: EngineState, ctx: ReturnType<typeof fixture>["ctx"], id = "h1") => (breakawayHook(state, ctx).state.riders[id].team_cp_factor ?? 1) < (state.riders[id].team_cp_factor ?? 1);
const gapOfField = (state: EngineState) => state.groups.find((g) => g.id === "field")!.gap_seconds;

test("#6912 sen jagt: en egen rytter i en gruppe mellem udbruddet og feltet stopper ogsaa holdet (ejer 23/12: nej, aldrig)", () => {
  const rival = fixture("flat", { intermediate: true }), own = fixture("flat", { intermediate: true });
  own.entrants.solo.team_id = "sprint-team";
  for (const f of [rival, own]) f.ctx.lateCatch6912 = LATE_TEST_6912;
  assert.equal(helpersPaid(rival.state, rival.ctx), true, "ellers jager sprinterholdet");
  assert.equal(helpersPaid(own.state, own.ctx), false);
});

test("#6912 sen jagt: uden en ordre jager kun et hold, der kan vinde paa dagens afslutning (ejer 28/12: kun hold med en grund)", () => {
  const build = (own: boolean) => {
    const f = fixture(), { state, ctx, entrants } = f;
    const add = (id: string, team_id: string, sprint: number) => { entrants[id] = { ...entrants.h1, rider_id: id, team_id, abilities: { ...entrants.h1.abilities, sprint } }; state.riders[id] = { ...state.riders.h1, rider_id: id }; state.groups.at(-1)!.rider_ids.push(id); };
    for (let n = 0; n < 20; n += 1) add(`s${n}`, `rival-${n}`, 60);
    for (const id of ["o1", "o2"]) add(id, "no-sprinter", 5);
    ctx.lateCatch6912 = LATE_TEST_6912;
    ctx.orders = ["sprint-team", "no-sprinter"].map((team_id) => ({ team_id, kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: "chase", riders: [], ...(own ? { [OWN_STANCE_6912_PARAM]: true } : {}) } })) as unknown as typeof ctx.orders;
    return f;
  };
  const computer = build(false), manager = build(true);
  assert.equal(helpersPaid(computer.state, computer.ctx), true, "sprinterholdet har en grund");
  assert.equal(helpersPaid(computer.state, computer.ctx, "o1"), false, "holdet har ingen, der kan spurte");
  assert.equal(helpersPaid(manager.state, manager.ctx, "o1"), true, "managerens Jag gaelder altid");
});

/** Et angreb fra et valgt sted, 40 sekunder foran feltet. */
function attackOn(attackerTeam: string, late = true) {
  const f = fixture("hilly");
  const { state, ctx, entrants } = f, id = longAttackGroupId7884("solo", 1);
  state.groups = [{ id, kind: "solo", rider_ids: ["solo"], gap_seconds: 0, cohesion: 1 }, { ...state.groups.at(-1)!, gap_seconds: 40 }];
  entrants.solo = { ...entrants.h1, rider_id: "solo", team_id: attackerTeam }; state.riders.solo = { ...state.riders.h1, rider_id: "solo", group_id: id };
  ctx.sharedGroupTime = { ...ctx.sharedGroupTime!, entryGroups: state.groups };
  if (late) ctx.lateCatch6912 = LATE_TEST_6912;
  return f;
}

test("#6912 + #7884: et hold med en grund jager et angreb, aldrig sin egen rytter, og hjaelperne betaler", () => {
  const rival = attackOn("rival"), own = attackOn("sprint-team"), off = attackOn("rival", false);
  assert.ok(gapOfField(breakawayHook(rival.state, rival.ctx).state) < 40);
  assert.equal(helpersPaid(rival.state, rival.ctx), true);
  assert.equal(helpersPaid(own.state, own.ctx), false);
  assert.equal(helpersPaid(own.state, own.ctx, "other"), true, "et andet hold jager");
  assert.equal(gapOfField(breakawayHook(off.state, off.ctx).state), 40, "slukket: ingen jagt");
});

/** Et ekstra hold uden en rytter, der kan vinde paa dagens afslutning, og med den ordre, manageren har givet. */
function withPlainTeam(f: ReturnType<typeof attackOn>, stance: "chase" | "neutral" | "let_go", own = true) {
  const { state, ctx, entrants } = f, field = state.groups.at(-1)!;
  const add = (id: string, team_id: string, punch: number) => { entrants[id] = { ...entrants.h1, rider_id: id, team_id, abilities: { ...entrants.h1.abilities, punch, sprint: punch } }; state.riders[id] = { ...state.riders.h1, rider_id: id, group_id: field.id }; field.rider_ids.push(id); };
  for (let n = 0; n < 20; n += 1) add(`s${n}`, `rival-${n}`, 60);
  for (const id of ["o1", "o2"]) add(id, "plain", 5);
  ctx.orders = [{ team_id: "plain", kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: stance, riders: [], ...(own ? { [OWN_STANCE_6912_PARAM]: true } : {}) } }] as unknown as typeof ctx.orders;
  return f;
}

test("#6912 + #7884: managerens Jag gaelder ogsaa et angreb fra et valgt sted, Lad gaa er et nej, og uden en grund staar holdet stille", () => {
  const paid = (f: ReturnType<typeof attackOn>) => helpersPaid(f.state, f.ctx, "o1");
  assert.equal(paid(withPlainTeam(attackOn("rival"), "chase")), true, "Jag vinder over holdets egen vurdering");
  assert.equal(paid(withPlainTeam(attackOn("rival"), "neutral")), false, "ingen grund");
  assert.equal(paid(withPlainTeam(attackOn("rival"), "chase", false)), false, "en automatisk jagt kraever en grund");
  assert.equal(paid(withPlainTeam(attackOn("plain"), "chase")), false, "aldrig mod egen rytter");
  const letGo = attackOn("rival");
  letGo.ctx.orders = [{ team_id: "sprint-team", kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: "let_go", riders: [], [OWN_STANCE_6912_PARAM]: true } }] as unknown as typeof letGo.ctx.orders;
  assert.equal(helpersPaid(letGo.state, letGo.ctx), false, "Lad gaa gaelder, ogsaa for et hold med en grund");
});

test("#6912 + #7884: en truet samlet placering er en grund til at jage et angreb, men ikke paa en nedkoersel", () => {
  const plain = (gap: number, stance: "neutral" | "let_go" = "neutral") => {
    const f = withPlainTeam(attackOn("rival"), stance);
    f.ctx.gcContext = standings({ o1: 0, solo: gap, spr: 60, other: 90 });
    f.entrants.o1.role = "captain"; // klassementsrytteren; o2 er hjaelperen
    return f;
  };
  assert.equal(helpersPaid(plain(20).state, plain(20).ctx, "o2"), true, "angriberen er taet paa i det samlede");
  assert.equal(helpersPaid(plain(9000).state, plain(9000).ctx, "o2"), false, "angriberen er ufarlig");
  assert.equal(helpersPaid(plain(20, "let_go").state, plain(20, "let_go").ctx, "o2"), false, "Lad gaa er et nej");
  const down = attackOn("rival");
  down.ctx.segment = { ...down.ctx.segment, kind: "descent" } as typeof down.ctx.segment;
  assert.equal(gapOfField(breakawayHook(down.state, down.ctx).state), 40);
});

/** Klassementet med sekunderne efter foereren; alle andre er en time efter. */
function standings(gaps: Record<string, number>) {
  const rows = Object.entries(gaps).sort((a, b) => a[1] - b[1]);
  return { status: "standings", stage_number: 9, leader_id: rows[0][0], threat_model: "s5", stages_remaining: 5, race_gc_stages: Array.from({ length: 14 }, (_, i) => ({ stage_number: i + 1, profile_type: "mountain", demand: { climbing: 1 } })), standings: rows.map(([rider_id, gap_seconds], i) => ({ rider_id, rank: i + 1, gap_seconds })) } as unknown as ReturnType<typeof fixture>["ctx"]["gcContext"];
}

/** Holdet "leader" har foereren og to hjaelpere og ingen chance paa etapen. Rytteren e1 i udbruddet er `gap` efter i loebet. */
function leaderTeam(gap: number, stance: "neutral" | "let_go" = "neutral", ownBetween = false) {
  const f = fixture("flat", { intermediate: true }), { state, ctx, entrants } = f, field = state.groups.at(-1)!;
  for (let n = 0; n < 20; n += 1) { const id = `s${n}`; entrants[id] = { ...entrants.spr, rider_id: id, team_id: `rival-${n}`, role: "free_role" }; state.riders[id] = { ...state.riders.h1, rider_id: id }; field.rider_ids.push(id); }
  for (const id of ["l1", "l2", "l3"]) { entrants[id] = { ...entrants.h1, rider_id: id, team_id: "leader", role: id === "l1" ? "captain" : "helper" }; state.riders[id] = { ...state.riders.h1, rider_id: id }; field.rider_ids.push(id); }
  if (ownBetween) entrants.solo.team_id = "leader";
  ctx.lateCatch6912 = LATE_TEST_6912;
  ctx.gcContext = standings({ l1: 0, e1: gap, spr: 60, other: 90 });
  ctx.orders = [{ team_id: "leader", kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: stance, riders: [], [OWN_STANCE_6912_PARAM]: true } }] as unknown as typeof ctx.orders;
  return f;
}

test("#6912 sen jagt: foererens hold forsvarer sejren mod en farlig rytter og betaler, men aldrig mod en egen rytter og aldrig med Lad gaa", () => {
  const paid = (f: ReturnType<typeof fixture>) => ["l2", "l3"].some((id) => helpersPaid(f.state, f.ctx, id));
  assert.equal(paid(leaderTeam(30)), true, "e1 kan vinde loebet");
  assert.equal(paid(leaderTeam(9000)), false, "ufarligt udbrud, og ingen paa holdet kan vinde etapen");
  assert.equal(paid(leaderTeam(30, "neutral", true)), false, "en egen rytter er foran (ejer 23/12: nej, aldrig)");
  assert.equal(paid(leaderTeam(30, "let_go")), false, "Lad gaa er managerens nej");
});

test("#6912 sen jagt: er holdets egen rytter sat af og naesten hentet, gaelder kun managerens egen ordre igen (ejer 5/10)", () => {
  const behind = (seconds: number, ordered: boolean) => {
    const f = fixture("flat", { intermediate: true }), field = f.state.groups.at(-1)!;
    f.entrants.solo.team_id = "sprint-team";
    f.state.groups = f.state.groups.map((g) => (g.id === "solo" ? { ...g, gap_seconds: field.gap_seconds - seconds } : g));
    f.ctx.sharedGroupTime = { ...f.ctx.sharedGroupTime!, entryGroups: f.state.groups };
    f.ctx.lateCatch6912 = LATE_TEST_6912;
    if (ordered) f.ctx.orders = [{ team_id: "sprint-team", kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: "chase", riders: [], [OWN_STANCE_6912_PARAM]: true } }] as unknown as typeof f.ctx.orders;
    return helpersPaid(f.state, f.ctx);
  };
  const near = LATE_TEST_6912.nearlyCaughtSeconds;
  assert.equal(behind(near - 5, true), true, "naesten hentet: ordren gaelder");
  assert.equal(behind(near + 5, true), false, "endnu ikke naesten hentet");
  assert.equal(behind(near - 5, false), false, "uden en ordre jager holdet aldrig med en egen rytter foran");
});

test("#6912 sen jagt: er hullet lille nok, koster det kun holdet paa Jag, der koerer forrest", () => {
  const small = (stance: "chase" | "neutral") => {
    const f = fixture("flat");
    f.state.groups = f.state.groups.map((g) => (g.id === "field" ? { ...g, gap_seconds: 60 } : g));
    f.ctx.sharedGroupTime = { ...f.ctx.sharedGroupTime!, entryGroups: f.state.groups };
    f.ctx.lateCatch6912 = LATE_TEST_6912;
    f.ctx.orders = [{ team_id: "sprint-team", kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: stance, riders: [], [OWN_STANCE_6912_PARAM]: true } }] as unknown as typeof f.ctx.orders;
    return f;
  };
  assert.equal(helpersPaid(small("neutral").state, small("neutral").ctx), false, "feltet ruller, og ingen betaler");
  assert.equal(helpersPaid(small("chase").state, small("chase").ctx), true, "Jag koster hele vejen");
});

test("#6912 sen jagt: feltet slaar ikke af, naar en favorit er koert fra det, eller naar loebets bedste er i udbruddet", () => {
  const gapAfter = (soloGap: number, breakGap: number) => {
    const f = fixture("flat", { intermediate: true });
    f.state.groups = f.state.groups.map((g) => ({ ...g, gap_seconds: g.id === "field" ? 60 : g.id === "solo" ? 30 : 0 }));
    f.ctx.sharedGroupTime = { ...f.ctx.sharedGroupTime!, entryGroups: f.state.groups };
    f.ctx.lateCatch6912 = LATE_TEST_6912;
    f.ctx.gcContext = standings({ spr: 100, other: 120, h1: 140, solo: soloGap, e1: breakGap, e2: 9000 });
    return gapOfField(breakawayHook(f.state, f.ctx).state);
  };
  const free = gapAfter(9000, 9000);
  assert.ok(free > 60, "ingen farlige foran: feltet slaar af");
  assert.ok(gapAfter(105, 9000) < free, "en favorit er koert fra feltet");
  assert.ok(gapAfter(9000, 0) < free, "loebets bedste er i udbruddet");
});

test("#6912 + #7884: feltet slaar ikke af, mens en rytter er koert fra det paa et valgt sted (ejer 31/12)", () => {
  // Samme stykke, samme ufarlige rytter 30 sekunder foran feltet. Forskellen er kun, om han selv har angrebet.
  const after = (attacks: boolean) => {
    const f = fixture("flat", { intermediate: true }), id = attacks ? longAttackGroupId7884("solo", 1) : "solo";
    f.state.groups = f.state.groups.map((g) => ({ ...g, id: g.id === "solo" ? id : g.id, gap_seconds: g.id === "field" ? 60 : g.id === "solo" ? 30 : 0 }));
    f.state.riders.solo = { ...f.state.riders.solo, group_id: id };
    f.ctx.sharedGroupTime = { ...f.ctx.sharedGroupTime!, entryGroups: f.state.groups };
    f.ctx.lateCatch6912 = LATE_TEST_6912;
    f.ctx.gcContext = standings({ spr: 100, other: 120, h1: 140, solo: 9000, e1: 9000, e2: 9000 });
    const { state } = breakawayHook(f.state, f.ctx);
    return { field: gapOfField(state), lead: gapOfField(state) - state.groups.find((g) => g.rider_ids.includes("solo"))!.gap_seconds };
  };
  const dropped = after(false), attacker = after(true);
  assert.ok(dropped.field > 60, "ingen har angrebet: feltet slaar af");
  assert.ok(attacker.field <= 60, `feltet slaar af under angrebet: ${attacker.field}`);
  assert.ok(attacker.lead <= 30, `angriberen faar tid foraeret: ${attacker.lead}`);
});

test("#6912 + #7884: angriberen huskes, naar hans gruppe skifter navn, men kun saa laenge han er foran feltet", () => {
  const ride = (between: "foran" | "i feltet") => {
    const f = fixture("flat", { intermediate: true }), id = longAttackGroupId7884("solo", 1);
    f.ctx.lateCatch6912 = LATE_TEST_6912;
    f.ctx.gcContext = standings({ spr: 100, other: 120, h1: 140, solo: 9000, e1: 9000, e2: 9000 });
    const drive = (state: EngineState, rows: Array<[string, number]>, soloId: string) => {
      const base = new Map(f.state.groups.map((g) => [g.id, g]));
      const groups = rows.map(([key, gap_seconds]) => ({ ...base.get(key)!, id: key === "solo" ? soloId : key, gap_seconds, ...(key === "field" && !rows.some(([k]) => k === "solo") ? { rider_ids: [...base.get("field")!.rider_ids, "solo"] } : {}) }));
      return breakawayHook({ ...state, groups }, { ...f.ctx, sharedGroupTime: { ...f.ctx.sharedGroupTime!, entryGroups: groups } }).state;
    };
    const first = drive(f.state, [["escape", 0], ["solo", 30], ["field", 60]], id);
    const second = between === "foran" ? first : drive(first, [["escape", 0], ["field", 60]], id);
    return gapOfField(drive(second, [["escape", 0], ["solo", 30], ["field", 60]], "solo"));
  };
  assert.ok(ride("foran") <= 60, "gruppen hedder noget nyt, men det er stadig ham, der er koert fra feltet");
  assert.ok(ride("i feltet") > 60, "han har vaeret tilbage i feltet: angrebet er slut");
});

test("#6912 + #7884: arver en gruppe angrebets navn, er det stadig kun ham, der angreb, der taeller", () => {
  // Feltet har hentet angriberen (h1) og beholdt gruppens navn. Bagefter koerer solo, som aldrig har angrebet, vaek fra det.
  const named = longAttackGroupId7884("h1", 1);
  const ride = (fieldNow: string) => {
    const f = fixture("flat", { intermediate: true }), field = f.state.groups.at(-1)!;
    f.ctx.lateCatch6912 = LATE_TEST_6912;
    f.ctx.gcContext = standings({ spr: 100, other: 120, h1: 140, solo: 9000, e1: 9000, e2: 9000 });
    const together: RaceGroup[] = [f.state.groups[0], { ...field, id: named, rider_ids: [...field.rider_ids, "solo"], gap_seconds: 60 }];
    const first = breakawayHook({ ...f.state, groups: together }, { ...f.ctx, sharedGroupTime: { ...f.ctx.sharedGroupTime!, entryGroups: together } }).state;
    const apart = [f.state.groups[0], { ...f.state.groups[1], gap_seconds: 30 }, { ...field, id: fieldNow, gap_seconds: 60 }];
    return gapOfField({ ...f.state, groups: breakawayHook({ ...first, groups: apart }, { ...f.ctx, sharedGroupTime: { ...f.ctx.sharedGroupTime!, entryGroups: together } }).state.groups.map((g) => (g.id === fieldNow ? { ...g, id: "field" } : g)) });
  };
  assert.ok(ride(named) > 60, "feltet hedder stadig som angrebet");
  assert.ok(ride("nyt") > 60, "feltet hedder noget nyt");
});

/** Feltet henter angriberen `solo` og beholder gruppens navn. Bagefter skilles de igen paa almindelig vej. */
function caughtThenApart(startsWith: string) {
  const f = fixture("flat", { intermediate: true }), field = f.state.groups.at(-1)!, solo = f.state.groups[1], id = longAttackGroupId7884("solo", 1);
  f.ctx.lateCatch6912 = LATE_TEST_6912;
  f.ctx.gcContext = standings({ spr: 100, other: 120, h1: 140, solo: 9000, e1: 9000, e2: 9000 });
  const ride = (state: EngineState, groups: RaceGroup[], entry = groups) => breakawayHook({ ...state, groups }, { ...f.ctx, sharedGroupTime: { ...f.ctx.sharedGroupTime!, entryGroups: entry } }).state;
  const together = [f.state.groups[0], { ...field, id: startsWith, rider_ids: [...field.rider_ids, "solo"], gap_seconds: 60 }];
  const attack = ride(f.state, [f.state.groups[0], { ...solo, id, gap_seconds: 30 }, { ...field, gap_seconds: 60 }]);
  const caught = ride(attack, together);
  return { f, field, solo, id, ride, together, attack, caught };
}

test("#6912 + #7884: er angriberen hentet, er angrebet slut, ogsaa naar gruppen stadig hedder som angrebet (Codex 10083)", () => {
  for (const [soloNow, fieldNow] of [["attack", "nyt"], ["nyt", "attack"]]) {
    const c = caughtThenApart(longAttackGroupId7884("solo", 1)), name = (x: string, other: string) => (x === "attack" ? c.id : other);
    const apart = [c.f.state.groups[0], { ...c.solo, id: name(soloNow, "solo-2"), gap_seconds: 30 }, { ...c.field, id: name(fieldNow, "field"), gap_seconds: 60 }];
    const gap = (s: EngineState) => s.groups.find((g) => g.rider_ids.includes("spr"))!.gap_seconds;
    assert.ok(gap(c.ride(c.attack, apart)) <= 60, "blev han aldrig hentet, slaar feltet ikke af");
    assert.ok(gap(c.ride(c.caught, apart, c.together)) > 60, `${soloNow}/${fieldNow}: han blev hentet, saa feltet slaar af`);
  }
});

test("#6912 + #7884: motoren husker, om angrebet er i gang eller hentet, ud fra stillingen og fra stykkets begyndelse", () => {
  const c = caughtThenApart(longAttackGroupId7884("solo", 1)), { f } = c, [escape] = f.state.groups;
  const group = (id: string, gap_seconds: number, ...rider_ids: string[]): RaceGroup => ({ id, kind: "chase", rider_ids, gap_seconds, cohesion: 1 });
  const status = (standing: Record<string, number>, groups: RaceGroup[], entry = groups) => { f.ctx.gcContext = standings(standing); return c.ride({ ...f.state, s5_last_break_rider_ids: ["e1", "e2"], long_attacks_6912: { solo: "open" } }, groups, entry).long_attacks_6912?.solo; };
  const leads = { solo: 0, spr: 10, h1: 20 };
  const apart = [escape, group(c.id, 30, "solo"), group("p1", 40, "spr"), group("p2", 50, "h1"), group("felt", 90, "h2", "h3", "h4", "other")];
  assert.equal(status(leads, apart), "open", "han er selv favorit og koerer alene: ingen har hentet ham");
  const bridged = [group("escape", 0, "e2"), group(c.id, 30, "solo", "e1"), ...apart.slice(2)];
  assert.equal(status(leads, bridged), "open", "han har kun naaet en rytter, der sad i dagens udbrud");
  assert.equal(status(leads, [escape, group(c.id, 30, "solo", "spr", "h1"), apart.at(-1)!]), "over", "favoritterne i loebet har hentet ham, og resten sidder bagved");
  const chased = [escape, group(c.id, 30, "solo"), group("felt", 60, "spr", "h1", "h2", "h3", "h4", "other")];
  assert.equal(status(leads, chased), "open");
  assert.equal(status(leads, chased, [escape, group("felt", 60, "solo", "spr", "h1", "h2", "h3", "h4", "other")]), "over", "feltet hentede ham i stykket foer");
});

test("#6912 + #7884: en hentet angriber, der skilles fra feltet igen, jages ikke som et angreb", () => {
  const c = caughtThenApart(longAttackGroupId7884("solo", 1)), { f } = c;
  f.entrants.solo = { ...f.entrants.solo, team_id: "rival" };
  // Uden dagens udbrud er det kun jagten paa selve angrebet, der kan koste noget.
  const apart = [{ ...c.solo, id: c.id, gap_seconds: 0 }, { ...c.field, gap_seconds: 40 }];
  const paid = (state: EngineState) => c.ride({ ...state, riders: f.state.riders }, apart).riders.h1.team_cp_factor !== f.state.riders.h1.team_cp_factor;
  assert.equal(paid(c.attack), true, "angrebet jages");
  assert.equal(paid(c.caught), false, "angrebet er slut");
});

test("#6912 + #7884: holdets rytter, som feltet henter paa samme stykke, taeller stadig som foran", () => {
  const f = fixture("flat"), { state, ctx, entrants, ceiling } = f, field = state.groups.at(-1)!, id = longAttackGroupId7884("solo", 1);
  entrants.solo = { ...entrants.h1, rider_id: "solo", team_id: "rival" }; state.riders.solo = { ...state.riders.h1, rider_id: "solo", group_id: id };
  entrants.b1 = { ...entrants.h1, rider_id: "b1", team_id: "sprint-team" }; state.riders.b1 = { ...state.riders.h1, rider_id: "b1" };
  const ahead: RaceGroup = { id: "b", kind: "chase", rider_ids: ["b1"], gap_seconds: ceiling * 1.9, cohesion: 1 };
  state.groups = [state.groups[0], { id, kind: "solo", rider_ids: ["solo"], gap_seconds: 1, cohesion: 1 }, ahead, field];
  ctx.lateCatch6912 = LATE_TEST_6912;
  ctx.sharedGroupTime = { ...ctx.sharedGroupTime!, entryGroups: state.groups };
  assert.equal(helpersPaid(state, ctx), false);
});

test("#6912 + #7884: en egen rytter, der selv har angrebet, er ikke sat af; Jag jager ham aldrig", () => {
  // Rytteren er faa sekunder foran feltet, og de forreste er langt vaek. Kun hvis han er sat af, gaelder Jag igen.
  const paid = (attacking: boolean, front: "escape" | "attack", caught = false) => {
    const f = fixture("flat"), { state, ctx, entrants } = f, field = state.groups.at(-1)!, near = LATE_TEST_6912.nearlyCaughtSeconds - 5;
    for (const [id, team] of [["b1", "sprint-team"], ["r1", "rival"]]) { entrants[id] = { ...entrants.h1, rider_id: id, team_id: team }; state.riders[id] = { ...state.riders.h1, rider_id: id }; }
    const own: RaceGroup = { id: attacking ? longAttackGroupId7884("b1", 1) : "b", kind: "solo", rider_ids: ["b1"], gap_seconds: field.gap_seconds - near, cohesion: 1 };
    const rival: RaceGroup = { id: longAttackGroupId7884("r1", 1), kind: "solo", rider_ids: ["r1"], gap_seconds: 0, cohesion: 1 };
    state.groups = [front === "escape" ? state.groups[0] : rival, own, field];
    ctx.sharedGroupTime = { ...ctx.sharedGroupTime!, entryGroups: state.groups };
    ctx.lateCatch6912 = LATE_TEST_6912;
    ctx.orders = [{ team_id: "sprint-team", kind: TEAM_TACTICS_ORDER_KIND, params: { breakaway_stance: "chase", riders: [], [OWN_STANCE_6912_PARAM]: true } }] as unknown as typeof ctx.orders;
    return helpersPaid(caught ? { ...state, long_attacks_6912: { b1: "over", r1: "open" } } : state, ctx);
  };
  for (const front of ["escape", "attack"] as const) {
    assert.equal(paid(true, front, true), true, `er angrebet hentet, taeller navnet ikke (${front})`);
    assert.equal(paid(true, front), false, `angriber selv (${front})`);
    assert.equal(paid(false, front), true, `sat af og naesten hentet (${front})`);
  }
});

/** Paa en stigning paa bjerg: et udbrud, en gruppe imellem og favoritternes felt langt bagefter. Kun ét hold vil vinde her. */
function mountainFixture(betweenTeam: string) {
  const groups: RaceGroup[] = [
    { id: "escape", kind: "breakaway", origin: "breakaway", rider_ids: ["e1", "e2"], gap_seconds: 0, cohesion: 1 },
    { id: "between", kind: "solo", rider_ids: ["m1"], gap_seconds: 500, cohesion: 1 },
    { id: "field", kind: "peloton", rider_ids: ["star", "h1", "h2", "h3", "h4"], gap_seconds: 2400, cohesion: 1 },
  ];
  const entrants: Record<string, Entrant> = {}, riders: Record<string, RiderState> = {};
  for (const g of groups) for (const id of g.rider_ids) {
    const climbing = id === "star" ? 95 : id.startsWith("h") ? 70 : 20;
    entrants[id] = { rider_id: id, team_id: id === "star" || id.startsWith("h") ? "climb-team" : id === "m1" ? betweenTeam : g.id, role: id === "star" ? "captain" : "helper", effort: "normal", condition: 1,
      abilities: { sprint: 10, flat: 50, tempo: 50, endurance: 60, climbing, punch: climbing, time_trial: 20 } } as Entrant;
    riders[id] = { rider_id: id, group_id: g.id, cp: .5, wprimeMax: .4, wprime: .4, dayform: 0, seconds_over_cp: 0, work_norm: 0, incidents: 0, status: "racing", time_seconds: 0 };
  }
  const route: RouteV2 = { distance_km: 180, profile_type: "mountain", finale_type: "long_climb", weather: { kind: "sun", wind_exposure: 0 }, waypoints: [],
    segments: [{ kind: "flat", from_km: 0, to_km: 100 }, { kind: "climb", from_km: 100, to_km: 112, avg_gradient: 7 }, { kind: "flat", from_km: 112, to_km: 180 }] as RouteV2["segments"] };
  const base = fixture("mountain").ctx, tight = { ...LATE_TEST_6912, capSeconds: 3000, startSeconds: 3000 };
  const ctx = { ...base, ...makeHookCtx({ segment: route.segments[1], segmentIndex: 1, route, entrants, tuning: RACE_V4_TUNING }), lateCatch6912: tight, sharedGroupTime: { entryGroups: groups, timeModelGeneration: 3 as const } } as Parameters<typeof breakawayHook>[1];
  return { state: { km: 100, groups, riders, virtual_gc: {} } as EngineState, ctx };
}

test("#6912 bjerg: har holdet en rytter i en gruppe mellem udbruddet og feltet, jager det ikke fra feltet (ejer 23/12: nej, aldrig)", () => {
  const fieldAfter = (team: string) => {
    const { state, ctx } = mountainFixture(team), out = breakawayHook(state, ctx).state, at = (id: string) => out.groups.find((g) => g.id === id)!.gap_seconds;
    return { gap: at("field") - at("escape"), helper: out.riders["h1"], fresh: state.riders["h1"] };
  };
  const other = fieldAfter("another-team"), own = fieldAfter("climb-team");
  assert.ok(other.gap < own.gap - 60, `en andens rytter imellem: ${other.gap}, egen rytter imellem: ${own.gap}`);
  assert.notDeepEqual(other.helper, other.fresh, "naar de jager, koster det");
  assert.deepEqual(own.helper, own.fresh, "naar de ikke jager, koster det intet");
});

test("#6912: kraften i en jagt foelger, hvor mange hjaelpere der koerer, hvor friske og hvor staerke de er (ejer 28/12)", () => {
  const force = (n: number, fresh = 1, engine = 50) => {
    const ids = Array.from({ length: n }, (_, i) => `h${i}`), riders = Object.fromEntries(ids.map((id) => [id, { team_cp_factor: fresh }])) as unknown as EngineState["riders"];
    return crewForce6912({ crews: new Map([["a", ids], ["uden-hjaelpere", []]]), workOf: () => 1, riders, power: { engineOf: () => engine, fieldEngine: 50 }, tuning: LATE_TEST_6912 });
  };
  assert.ok(force(1) < force(2) && force(2) < force(4), "flere hjaelpere");
  assert.ok(force(2, 0.5) < force(2), "traette hjaelpere");
  assert.ok(force(2, 1, 40) < force(2) && force(2) < force(2, 1, 60), "svage og staerke hjaelpere");
  assert.equal(force(0), 0);
});

/** Foer jagten begynder, paa et fladt stykke af en bjergetape: en farlig rytter er foran, og kun foererens hold lukker ned. */
function dangerFixture(helpers: { count: number; flat: number; fresh: number }) {
  const ids = Array.from({ length: helpers.count }, (_, i) => `h${i + 1}`), { ctx: base } = mountainFixture("another-team");
  const groups: RaceGroup[] = [
    { id: "escape", kind: "breakaway", origin: "breakaway", rider_ids: ["e1", "e2"], gap_seconds: 0, cohesion: 1 },
    { id: "field", kind: "peloton", rider_ids: ["leader", ...ids], gap_seconds: 700, cohesion: 1 },
  ];
  const entrants: Record<string, Entrant> = {}, riders: Record<string, RiderState> = {};
  for (const g of groups) for (const id of g.rider_ids) {
    const helper = ids.includes(id), flat = helper ? helpers.flat : 50;
    entrants[id] = { rider_id: id, team_id: g.id, role: id === "leader" ? "captain" : "helper", effort: "normal", condition: 1, abilities: { sprint: 10, flat, tempo: flat, endurance: flat, climbing: 50, punch: 10, time_trial: flat } } as Entrant;
    riders[id] = { rider_id: id, group_id: g.id, cp: .5, wprimeMax: .4, wprime: .4, dayform: 0, seconds_over_cp: 0, work_norm: 0, incidents: 0, status: "racing", time_seconds: 0, ...(helper ? { team_cp_factor: helpers.fresh } : {}) } as RiderState;
  }
  const segment = { kind: "flat", from_km: 40, to_km: 50 } as const, route = { ...base.route, segments: [{ kind: "flat", from_km: 0, to_km: 40 }, segment, { kind: "climb", from_km: 50, to_km: 60, avg_gradient: 6 }, { kind: "flat", from_km: 60, to_km: 180 }] } as RouteV2;
  const standings = ["leader", "e1", "e2", ...ids].map((rider_id, i) => ({ rider_id, rank: i + 1, gap_seconds: i === 1 ? 60 : i * 900 }));
  const ctx = { ...base, ...makeHookCtx({ segment, segmentIndex: 1, route, entrants, tuning: RACE_V4_TUNING }), lateCatch6912: { ...LATE_TEST_6912, controlPerKm: 20 },
    gcContext: { status: "standings", stage_number: 5, leader_id: "leader", threat_model: "s5", stages_remaining: 8, standings, race_gc_stages: Array.from({ length: 12 }, (_, i) => ({ stage_number: i + 1, profile_type: "mountain", demand: { climbing: 1 } })) }, sharedGroupTime: { entryGroups: groups, timeModelGeneration: 3 as const } } as unknown as Parameters<typeof breakawayHook>[1];
  const out = breakawayHook({ km: 40, groups, riders, virtual_gc: {} } as EngineState, ctx).state, at = (id: string) => out.groups.find((g) => g.id === id)!.gap_seconds;
  return at("field") - at("escape");
}

test("#6912: favoritholdenes jagt foer den sene jagt foelger hjaelpernes kraefter, ikke kun hvor mange hold der koerer", () => {
  const average = dangerFixture({ count: 3, flat: 50, fresh: 1 });
  const tired = dangerFixture({ count: 3, flat: 50, fresh: 0.3 }), strong = dangerFixture({ count: 3, flat: 70, fresh: 1 }), alone = dangerFixture({ count: 1, flat: 50, fresh: 1 });
  assert.ok(tired > average + 1, `traette hjaelpere: ${tired}, friske: ${average}`);
  assert.ok(strong < average - 1, `staerke hjaelpere: ${strong}, almindelige: ${average}`);
  assert.ok(alone > average + 1, `en hjaelper: ${alone}, tre: ${average}`);
});
