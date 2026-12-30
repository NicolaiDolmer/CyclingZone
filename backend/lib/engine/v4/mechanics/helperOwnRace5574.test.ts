// #5574: "Hvis kaptajnen er sat: koer dit eget loeb" (mechanics/helperOwnRace5574.ts). Én proeve pr. regel.
import test from "node:test";
import assert from "node:assert/strict";
import {
  HELPER_OWN_RACE_5574_TUNING as T,
  OWN_RACE_5574_EVENT,
  advanceOwnRace5574,
  createOwnRace5574,
  finishOwnRace5574,
  noteBeforeIncidents5574,
  ownRaceEfforts5574,
  ownRaceEntrants5574,
  ownRaceOrderFromRow5574,
  ownRaceOrders5574,
  ownRacePaused5574,
  ownRaceTasks5574,
} from "./helperOwnRace5574.ts";
import type { EngineState, Entrant, RaceGroup, RouteV2, Segment, TeamOrder } from "../types.ts";

const GAP = T.minGapSeconds + 10;
const DISTANCE = 100;
/** Stykket er lige saa langt som reglens laengde, saa proeven kan taelle graenser. */
const STEP = T.holdKm;

type Row = { id: string; role: Entrant["role"]; team?: string; luxury?: true };
const TEAM: Row[] = [{ id: "cap", role: "captain" }, { id: "h1", role: "helper" }, { id: "h2", role: "helper" }];

function rig(rows: Row[] = TEAM, opts: { orders?: string[]; profile?: string } = {}) {
  const entrants = Object.fromEntries(rows.map((r) => [r.id, {
    rider_id: r.id, team_id: r.team ?? "t1", role: r.role, effort: "protect", ...(r.luxury ? { luxury_helper: true } : {}),
  } as unknown as Entrant]));
  const route = { distance_km: DISTANCE, profile_type: opts.profile ?? "mountain", waypoints: [], segments: [] } as unknown as RouteV2;
  const order = ownRaceOrderFromRow5574("t1", { riders: (opts.orders ?? ["h1"]).map((rider_id) => ({ rider_id, if_captain_dropped: "own_race" })) });
  const rt = createOwnRace5574(order ? [order] : [], route, entrants);
  let index = 0;
  const out: string[] = [];
  const events: Array<{ km: number; phase: unknown; reason: unknown; rider: unknown; leader?: unknown }> = [];
  let chasers: Record<string, "alone" | "assisted"> | undefined;
  const state = (groups: Array<[number, string[], Partial<RaceGroup>?]>): EngineState => ({
    groups: groups.map(([gap, ids, over], i) => ({ id: ids.includes("front") ? "main" : `g-${ids.join("-")}-${i}`, kind: "peloton", rider_ids: ids, gap_seconds: gap, cohesion: 1, ...over })),
    riders: Object.fromEntries(rows.map((r) => [r.id, { rider_id: r.id, status: out.includes(r.id) ? "abandoned" : "racing" }])),
    ...(chasers ? { incident_chasers: chasers } : {}),
  } as unknown as EngineState);
  return {
    rt: rt!, entrants, out, events, state,
    chase: (c: typeof chasers) => { chasers = c; },
    note: (groups: Parameters<typeof state>[0]) => noteBeforeIncidents5574(rt!, state(groups)),
    /** Naeste graense med dette gruppebillede. Returnerer dem, der koerer eget loeb. */
    at(groups: Parameters<typeof state>[0], times = 1): string[] {
      for (let i = 0; i < times; i++) {
        const segment = { from_km: index * STEP, to_km: (index + 1) * STEP, kind: "climb" } as Segment;
        events.push(...advanceOwnRace5574(rt!, { state: state(groups), segment, segmentIndex: index }).map((e) => ({ km: e.km, phase: e.params.phase, reason: e.params.reason, rider: e.params.rider_id, ...(e.params.leader_id ? { leader: e.params.leader_id } : {}) })));
        index += 1;
      }
      return [...ownRacePaused5574(rt!)].sort();
    },
    skipTo(km: number) { index = km / STEP; },
    finish: (groups: Parameters<typeof state>[0]) => finishOwnRace5574(rt!, state(groups), DISTANCE).map((e) => ({ type: e.type, km: e.km, phase: e.params.phase, reason: e.params.reason })),
  };
}

const together: Array<[number, string[]]> = [[0, ["front", "cap", "h1", "h2"]]];
const dropped: Array<[number, string[]]> = [[0, ["front", "h1", "h2"]], [GAP, ["cap"]]];

test("#5574 uden ordren findes reglen ikke; med den gaelder den kun Hjaelper og Luksushjaelper paa eget hold", () => {
  assert.equal(ownRaceOrderFromRow5574("t1", { riders: [{ rider_id: "h1", effort: "save" }] }), null);
  assert.equal(ownRaceOrderFromRow5574("t1", { riders: [{ rider_id: "h1", if_captain_dropped: "andet" }] }), null);
  assert.equal(ownRaceOrderFromRow5574("t1", undefined), null);
  const rows: Row[] = [...TEAM, { id: "lux", role: "helper", luxury: true }, { id: "hu", role: "hunter" }, { id: "fr", role: "free_role" }, { id: "x", role: "helper", team: "t2" }];
  const { rt } = rig(rows, { orders: ["h1", "lux", "hu", "fr", "cap", "x", "findes-ikke"] });
  assert.deepEqual(rt.helpers.map((h) => h.riderId), ["h1", "lux"]);
  const time = { distance_km: 30, profile_type: "itt", waypoints: [], segments: [] } as unknown as RouteV2;
  const order = ownRaceOrderFromRow5574("t1", { riders: [{ rider_id: "h1", if_captain_dropped: "own_race" }] })!;
  assert.equal(createOwnRace5574([order], time, rig().entrants), null, "enkeltstart");
  assert.equal(createOwnRace5574([], time, rig().entrants), null);
});

test("#5574 regel 1: kaptajnen er sat, naar han er i en gruppe bag hjaelperens, og straks, naar han er udgaaet", () => {
  const r = rig();
  assert.deepEqual(r.at(together, 2), []);
  assert.deepEqual(r.at(dropped, 2), ["h1"], "kun ham med ordren");
  assert.deepEqual(r.events, [{ km: 15, phase: "on", reason: "dropped", rider: "h1" }]);
  const gone = rig();
  gone.at(together, 2);
  gone.out.push("cap");
  assert.deepEqual(gone.at(together), ["h1"]);
  assert.equal(gone.events[0].reason, "captain_out");
});

test("#5574 regel 2: et kort hul udloeser den ikke, og et lille hul taeller ikke", () => {
  assert.ok(T.holdKm > 0);
  const short = rig();
  short.at(together, 2);
  assert.deepEqual(short.at(dropped), [], "hullet er lige set");
  assert.deepEqual(short.at(together), [], "og det lukkede igen");
  assert.deepEqual(short.at(dropped), [], "saa det taeller forfra");
  assert.deepEqual(short.at(dropped), ["h1"]);
  const small = rig();
  small.at(together, 2);
  assert.deepEqual(small.at([[0, ["front", "h1", "h2"]], [T.minGapSeconds - 1, ["cap"]]], 5), []);
});

test("#5574 regel 3: er kaptajnen foran, er hjaelperen selv sat, eller er hjaelperen i udbrud, sker der intet", () => {
  const behind = rig();
  behind.at(together, 2);
  assert.deepEqual(behind.at([[0, ["front", "cap"]], [GAP, ["h1", "h2"]]], 4), []);
  const escape = rig();
  escape.at([[-GAP, ["h1"], { kind: "breakaway", origin: "breakaway" }], [0, ["front", "cap", "h2"]]], 5);
  assert.deepEqual([...ownRacePaused5574(escape.rt)], [], "kaptajnen sidder i feltet, han er ikke sat");
  const attack = rig();
  attack.at(together, 2);
  assert.deepEqual(attack.at([[0, ["h1"], { id: "angreb", kind: "solo" }], [GAP, ["front", "cap", "h2"]]], 4), [], "han angreb selv fra feltet");
});

test("#5574 regel 3: hentes hjaelperen fra udbruddet, mens kaptajnen er sat, gaelder ordren fra da af", () => {
  const r = rig();
  r.at([[0, ["h1"], { id: "brk", kind: "breakaway", origin: "breakaway" }], [GAP, ["front", "h2"]], [3 * GAP, ["cap"]]], 4);
  assert.deepEqual([...ownRacePaused5574(r.rt)], []);
  assert.deepEqual(r.at([[0, ["front", "h1", "h2"]], [2 * GAP, ["cap"]]]), ["h1"]);
});

test("#5574 regel 4: en delt kaptajn i gruppen hjaelpes foerst; Sprinteren kun paa en flad etape", () => {
  const co = rig([...TEAM, { id: "co", role: "co_captain" }]);
  co.at([[0, ["front", "cap", "h1", "co"]]], 2);
  assert.deepEqual(co.at([[0, ["front", "h1", "co"]], [GAP, ["cap"]]], 4), []);
  assert.deepEqual(co.at([[0, ["front", "h1"]], [GAP, ["cap", "co"]]]), ["h1"], "ingen af dem er i gruppen: eget loeb med det samme");
  assert.deepEqual(co.at([[0, ["front", "h1", "co"]], [GAP, ["cap"]]]), [], "den delte kaptajn kom tilbage");
  assert.deepEqual(co.events.map((e) => [e.phase, e.reason]), [["on", "dropped"], ["off", "other_leader"]]);
  for (const [profile, expected] of [["flat", []], ["mountain", ["h1"]]] as const) {
    const s = rig([...TEAM, { id: "spr", role: "sprint_captain" }], { profile });
    s.at([[0, ["front", "cap", "h1", "spr"]]], 2);
    assert.deepEqual(s.at([[0, ["front", "h1", "spr"]], [GAP, ["cap"]]], 3), expected, profile);
  }
  const only = rig([{ id: "spr", role: "sprint_captain" }, { id: "h1", role: "helper" }], { profile: "flat" });
  only.at([[0, ["front", "spr", "h1"]]], 2);
  assert.deepEqual(only.at([[0, ["front", "h1"]], [GAP, ["spr"]]], 2), ["h1"], "et hold uden kaptajn koerer for Sprinteren");
});

const crash = (gap: number): Array<[number, string[]]> => [[0, ["front", "h1", "h2"]], [gap, ["cap"]]];

test("#5574 regel 5: efter et uheld hviler ordren, saa laenge kaptajnen jager og hullet ikke vokser", () => {
  const r = rig();
  r.at(together, 2);
  r.note(together);
  r.chase({ cap: "assisted" });
  assert.deepEqual(r.at(crash(GAP), 6), [], "lige stort hul er stadig jagt");
  assert.deepEqual(r.at(crash(GAP - 5), 2), [], "og et mindre");
  r.chase({});
  assert.deepEqual(r.at(crash(GAP)), ["h1"], "listen er tom: han naaede en gruppe, men er stadig sat");
});

test("#5574 regel 5: hullet er vokset i to stykker i traek", () => {
  const r = rig();
  r.at(together, 2);
  r.note(together);
  r.chase({ cap: "assisted" });
  assert.deepEqual(r.at(crash(100)), []);
  assert.deepEqual(r.at(crash(120)), [], "ét stykke");
  assert.deepEqual(r.at(crash(120)), [], "afbrudt: taeller forfra");
  assert.deepEqual(r.at(crash(140)), []);
  assert.deepEqual(r.at(crash(160)), ["h1"]);
});

test("#5574 regel 5: den hviler aldrig til maal", () => {
  const r = rig();
  r.skipTo(70);
  r.at(together);
  r.note(together);
  r.chase({ cap: "assisted" });
  assert.deepEqual(r.at(crash(GAP), 3), [], "km 75, 80 og 85");
  assert.deepEqual(r.at(crash(GAP)), ["h1"], "km 90: sidste graense mindst 10 km foer maal");
});

test("#5574 regel 5: udgaar han, gaelder ordren straks, ogsaa mens han stod som jagende", () => {
  const r = rig();
  r.at(together, 2);
  r.note(together);
  r.chase({ cap: "assisted" });
  r.at(crash(GAP));
  r.out.push("cap");
  assert.deepEqual(r.at([[0, ["front", "h1", "h2"]]]), ["h1"]);
});

test("#5574 regel 5: var ingen hjaelper fra hans eget hold i gruppen ved uheldet, venter ordren kun paa regel 2", () => {
  const rows: Row[] = [...TEAM, { id: "frem", role: "helper", team: "t2" }];
  const r = rig(rows);
  const apart: Array<[number, string[]]> = [[0, ["front", "h1", "h2"]], [5, ["cap", "frem"]]];
  r.at(together, 2);
  r.at(apart);
  r.note(apart);
  r.chase({ cap: "assisted" }); // motoren taeller enhver hjaelper fra ethvert hold
  assert.deepEqual(r.at(crash(GAP)), []);
  assert.deepEqual(r.at(crash(GAP)), ["h1"]);
});

test("#5574 regel 6: kommer kaptajnen tilbage i gruppen, fortsaetter planen, og et nyt hul taeller forfra", () => {
  const r = rig();
  r.at(together, 2);
  assert.deepEqual(r.at(dropped, 2), ["h1"]);
  assert.deepEqual(r.at([[0, ["front", "h1", "h2"]], [3, ["cap"]]]), ["h1"], "han er taet paa, men ikke tilbage");
  assert.deepEqual(r.at(together), []);
  assert.deepEqual(r.events.map((e) => [e.km, e.phase, e.reason]), [[15, "on", "dropped"], [25, "off", "captain_back"]]);
  assert.deepEqual(r.at(dropped), []);
  assert.deepEqual(r.at(dropped), ["h1"]);
});

test("#5574 linjen efter etapen navngiver den leder, der blev hjulpet i stedet, og kalder aldrig et udbrud for sent", () => {
  const rows: Row[] = [...TEAM, { id: "co", role: "co_captain" }];
  const withCo: Array<[number, string[]]> = [[0, ["front", "h1", "co"]], [GAP, ["cap"]]];
  const raw = (r: ReturnType<typeof rig>, groups: Array<[number, string[], Partial<RaceGroup>?]>) => finishOwnRace5574(r.rt, r.state(groups), DISTANCE).map((e) => e.params);
  const never = rig(rows);
  never.at(together);
  never.at(withCo, 3);
  assert.deepEqual(raw(never, withCo), [{ rider_id: "h1", captain_id: "cap", phase: "none", reason: "other_leader", leader_id: "co" }]);
  const stopped = rig(rows);
  stopped.at(dropped, 4);
  stopped.at(withCo);
  assert.deepEqual(stopped.events.map((e) => [e.phase, e.leader]), [["on", undefined], ["off", "co"]]);
  // Han sad selv foran: linjen siger det, og paastaar hverken at kaptajnen blev sat eller ikke.
  const ahead: Array<[number, string[], Partial<RaceGroup>?]> = [[0, ["h1"], { kind: "breakaway" }], [GAP, ["front", "cap"]]];
  const away = rig();
  away.at(ahead, 4);
  assert.deepEqual(raw(away, ahead).map((p) => p.reason), ["helper_away"]);
  // Udgik kaptajnen paa det sidste stykke, siger linjen det.
  const late = rig();
  late.at(together, 4);
  late.out.push("cap");
  assert.deepEqual(late.finish([[0, ["front", "h1", "h2"]]]).map((e) => e.reason), ["captain_out_late"]);
  // Udgik eller blev kaptajnen sat for laenge siden, mens hjaelperen var foran, var det ikke for taet paa maal.
  for (const out of [true, false]) {
    const early = rig();
    const front: Array<[number, string[], Partial<RaceGroup>?]> = out ? [[0, ["h1"], { kind: "breakaway" }], [GAP, ["front", "h2"]]] : [[0, ["h1"], { kind: "breakaway" }], [GAP, ["front", "h2"]], [2 * GAP, ["cap"]]];
    early.at(ahead, 2);
    if (out) early.out.push("cap");
    early.at(front, 4);
    assert.deepEqual(raw(early, out ? [[0, ["front", "h1", "h2"]]] : dropped).map((p) => p.reason), ["helper_away"], out ? "udgaaet" : "sat");
  }
});

test("#5574 grunden er den samme, uanset hvor laenge kaptajnen har vaeret sat: km er der, hvor hans eget loeb begyndte", () => {
  const reasons = (r: ReturnType<typeof rig>) => r.events.map((e) => [e.phase, e.reason]);
  const direct = rig();
  direct.at(together, 2);
  direct.at(dropped, 3);
  assert.deepEqual(reasons(direct), [["on", "dropped"]]);
  // Kaptajnen var sat laenge foer, hjaelperen blev hentet fra udbruddet.
  const caught = rig();
  caught.at([[0, ["h1"], { kind: "breakaway" }], [GAP, ["front", "h2"]], [2 * GAP, ["cap"]]], 6);
  caught.at(dropped, 2);
  assert.deepEqual(reasons(caught), [["on", "dropped"]]);
  // Ordren hvilede, mens kaptajnen jagtede tilbage.
  const chased = rig();
  chased.at(together, 2);
  chased.note(together);
  chased.chase({ cap: "alone" });
  chased.at(dropped, 3);
  for (const more of [20, 40]) chased.at([[0, ["front", "h1", "h2"]], [GAP + more, ["cap"]]]);
  assert.deepEqual(reasons(chased), [["on", "dropped"]]);
  // Kom kaptajnen tilbage i mellemtiden, taeller et nyt hul forfra.
  caught.at(together);
  caught.at(dropped, 3);
  assert.deepEqual(reasons(caught).slice(1), [["off", "captain_back"], ["on", "dropped"]]);
});

test("#5574 falder han selv bag kaptajnen, er det ikke kaptajnen, der kom tilbage", () => {
  const r = rig();
  r.at(together, 2);
  r.at(dropped, 2);
  assert.deepEqual(r.at([[0, ["front", "cap", "h2"]], [GAP, ["h1"]]]), []);
  assert.deepEqual(r.events.map((e) => [e.phase, e.reason]), [["on", "dropped"], ["off", "helper_dropped"]]);
});

test("#5574 er Sprinteren holdets eneste leder, siger haendelsen det", () => {
  const rows: Row[] = [{ id: "spr", role: "sprint_captain" }, { id: "h1", role: "helper" }];
  const last = (r: ReturnType<typeof rig>, ids: string[]) => finishOwnRace5574(r.rt, r.state([[0, ["front", ...ids]]]), DISTANCE)[0].params;
  assert.deepEqual(last(rig(rows), ["h1", "spr"]), { rider_id: "h1", captain_id: "spr", leader_role: "sprint_captain", phase: "none", reason: "captain_not_dropped" });
  assert.equal("leader_role" in last(rig(), ["h1", "cap"]), false, "en kaptajn siges ikke saerskilt");
});

test("#5574 regel 4: luksushjaelperen arbejder for den delte kaptajn, mens han hjaelper ham", () => {
  const rows: Row[] = [...TEAM, { id: "co", role: "co_captain" }, { id: "lux", role: "helper", luxury: true }];
  const r = rig(rows, { orders: ["lux"] });
  const isShortcut = () => ownRaceEntrants5574(r.rt, r.entrants)["lux"].luxury_helper === true;
  r.at([[0, ["front", "lux", "co", "cap"]]], 2);
  assert.equal(isShortcut(), true, "kaptajnen er med: hans genvej er som foer");
  assert.deepEqual(r.at([[0, ["front", "lux", "co"]], [GAP, ["cap"]]], 3), []);
  assert.equal(isShortcut(), false, "ellers ser holdspillet ham som en fri rolle, der ikke hjaelper nogen");
  assert.equal(ownRaceEntrants5574(r.rt, r.entrants)["lux"].role, "helper");
  r.at([[0, ["front", "lux", "co", "cap"]]]);
  assert.equal(isShortcut(), true);
});

test("#5574 virkning: fri rolle og Koer for resultatet overalt, ogsaa for en hjaelper uden plan; andre roeres ikke", () => {
  const r = rig([...TEAM, { id: "lux", role: "helper", luxury: true }], { orders: ["h1", "lux"] });
  const before = r.entrants;
  assert.equal(ownRaceEntrants5574(r.rt, before), before, "intet skift: samme objekt");
  assert.equal(ownRaceTasks5574(r.rt, undefined), undefined);
  const orders: TeamOrder[] = [{ team_id: "t1", kind: "leadout", params: { captain_rider_id: "cap", leadout_rider_ids: ["h1", "h2"] } }];
  assert.equal(ownRaceOrders5574(r.rt, orders), orders);
  r.at([[0, ["front", "cap", "h1", "h2", "lux"]]], 2);
  r.at([[0, ["front", "h1", "h2", "lux"]], [GAP, ["cap"]]], 2);
  const after = ownRaceEntrants5574(r.rt, before);
  for (const id of ["h1", "lux"]) assert.deepEqual([after[id].role, after[id].effort, after[id].luxury_helper], ["free_role", "normal", undefined], id);
  assert.equal(after.h2, before.h2);
  assert.equal(after.cap, before.cap);
  assert.equal(before.h1.role, "helper", "input muteres ikke");
  assert.deepEqual(ownRaceTasks5574(r.rt, { h1: "tempo", h2: "tempo" }), { h1: "ride_for_result", h2: "tempo", lux: "ride_for_result" });
  assert.deepEqual(ownRaceTasks5574(r.rt, undefined), { h1: "ride_for_result", lux: "ride_for_result" });
  assert.deepEqual(ownRaceOrders5574(r.rt, orders)[0].params?.["leadout_rider_ids"], ["h2"], "han traekker ikke spurten op for en anden");
  assert.deepEqual(orders[0].params?.["leadout_rider_ids"], ["h1", "h2"]);
});

test("#5574 traethed: arbejdet, han har gjort, refunderes ikke, og eget loeb er aldrig billigere", () => {
  const r = rig(TEAM, { orders: ["h1", "h2"] });
  r.entrants.h2 = { ...r.entrants.h2, effort: "save" } as Entrant;
  assert.equal(ownRaceEfforts5574(r.rt, r.entrants, { final: undefined, load: undefined }), null, "aldrig i gang: intet at aendre");
  r.at(together, 2);
  r.at(dropped, 2);
  assert.deepEqual(ownRaceEfforts5574(r.rt, r.entrants, { final: { h1: "protect" }, load: { h1: "protect" } }), {
    final: { h1: "normal", h2: "normal" }, load: { h1: "protect", h2: "normal" },
  });
  r.at(together);
  assert.deepEqual(ownRaceEfforts5574(r.rt, r.entrants, { final: { h1: "grupetto" }, load: { h1: "save" } }), {
    final: { h1: "grupetto", h2: "save" }, load: { h1: "normal", h2: "normal" },
  }, "planen fortsatte: maalindsatsen er planens");
});

test("#5574 efter etapen: siden kan altid sige, om ordren gik i gang, og hvorfor ikke", () => {
  const none = (rows: Row[], steps: (r: ReturnType<typeof rig>) => void, last: Array<[number, string[]]>) => {
    const r = rig(rows);
    steps(r);
    const events = r.finish(last);
    assert.ok(events.every((e) => e.type === OWN_RACE_5574_EVENT && e.km === DISTANCE && e.phase === "none"));
    return events.map((e) => e.reason);
  };
  assert.deepEqual(none(TEAM, (r) => r.at(together, 3), together), ["captain_not_dropped"]);
  assert.deepEqual(none(TEAM, (r) => r.at(together, 3), [[0, ["front", "cap"]], [GAP, ["h1", "h2"]]]), ["helper_dropped"]);
  assert.deepEqual(none(TEAM, (r) => r.at(together, 3), dropped), ["too_late"]);
  assert.deepEqual(none([...TEAM, { id: "co", role: "co_captain" }], (r) => { r.at(together, 2); r.at([[0, ["front", "h1", "co"]], [GAP, ["cap"]]], 3); }, dropped), ["other_leader"]);
  assert.deepEqual(none(TEAM, (r) => { r.at(together, 2); r.note(together); r.chase({ cap: "alone" }); r.at(crash(GAP), 3); }, dropped), ["captain_chasing"]);
  assert.deepEqual(none(TEAM.slice(1), (r) => r.at([[0, ["front", "h1"]]], 3), [[0, ["front", "h1"]]]), ["no_captain"]);
  const on = rig();
  on.at(together, 2);
  on.at(dropped, 2);
  assert.deepEqual(on.finish(dropped), [], "den gik i gang: linjen er skiftet selv");
  const outHelper = rig();
  outHelper.at(together, 2);
  outHelper.out.push("h1");
  assert.deepEqual(outHelper.finish(together), [], "han udgik selv: det siger siden allerede");
});
