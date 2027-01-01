// #6912: feltet holder dagens udbrud paa afstand og henter det sent (lateCatch6912.ts). Runde proevetal, ikke spillets.
import test from "node:test";
import assert from "node:assert/strict";
import { breakForce, breakRoomSeconds, capClosing, catchPlaceKm, finishCatchPlaces6912, chaseForce, easeField, floorCap, followField, holdKm, lateCatchForRace, lateCatchStartKm, oneDayLeash6912For, oneDayLeashShare6912, lateCatchTarget, paidShare, roomCeiling, tightened, type LateCatchTuning } from "./lateCatch6912.ts";
import { LATE_TEST_6912 } from "../testUtils/holdField6912.ts";
import { finaleHook } from "../finale.ts";
import { makeHookCtx } from "../testUtils/makeHookCtx.ts";
import { RACE_V4_TUNING } from "../tuning.ts";
import type { EngineState, Entrant, RaceGroup, RouteV2, Segment, SegmentHookContext, StageInput } from "../types.ts";

const T: LateCatchTuning = LATE_TEST_6912;
const ROUTE = { distance_km: 180, profile_type: "hilly", finale_type: "flat_sprint", segments: [{ index: 0, kind: "flat", from_km: 0, to_km: 180, avg_gradient: 0 }] } as unknown as RouteV2;
const CLIMB_FINISH = { ...ROUTE, profile_type: "mountain", segments: [{ index: 0, kind: "flat", from_km: 0, to_km: 165, avg_gradient: 0 }, { index: 1, kind: "climb", from_km: 165, to_km: 180, avg_gradient: 8 }] } as unknown as RouteV2;
const group = (id: string, gap_seconds: number, rider_ids: string[], kind: RaceGroup["kind"] = "peloton"): RaceGroup => ({ id, kind, gap_seconds, rider_ids, cohesion: 1, ...(kind === "breakaway" ? { origin: "breakaway" } : {}) }) as RaceGroup;
const gapIn = (groups: readonly RaceGroup[], id: string) => groups.find((g) => g.id === id)!.gap_seconds;

/** Hullet efter et stykke, hvor jagten har bragt det fra `before` til `gap`. */
function ease(gap: number, before: number, over: Partial<Parameters<typeof easeField>[0]> = {}) {
  const at = (seconds: number) => [group("b", 0, ["x"], "breakaway"), group("f", seconds, ["y", "z"]), group("bag", seconds + 100, ["q"])];
  const groups = at(gap), r = easeField({ groups, entry: at(before), front: groups[0], field: groups[1], route: ROUTE, fromKm: 80, toKm: 100, tolerated: null, ...over }, T);
  return { gap: gapIn(r.groups, "f") - gapIn(r.groups, "b"), behind: gapIn(r.groups, "bag") - gapIn(r.groups, "f"), eased: r.eased };
}

test("maalet falder jaevnt mod det sted, hvor jagten begynder, og er vaek bagefter", () => {
  assert.equal(lateCatchStartKm(ROUTE, T), 160);
  assert.equal(lateCatchTarget(ROUTE, 20, null, T), 400);
  assert.equal(lateCatchTarget(ROUTE, 110, null, T), 320);
  assert.equal(lateCatchTarget(ROUTE, 160, null, T), 120);
  assert.equal(lateCatchTarget(ROUTE, 161, null, T), null);
});

test("paa bjerg begynder jagten foer finalestigningens fod", () => {
  assert.equal(lateCatchStartKm(CLIMB_FINISH, T), 145);
  assert.ok(lateCatchTarget(CLIMB_FINISH, 145, null, { ...T, climbLoss: 1 })! > lateCatchTarget(CLIMB_FINISH, 145, null, T)!, "det, udbruddet taber paa stigningen, laegges til");
});

test("en farlig rytter faar mindre plads og jages tidligere", () => {
  assert.equal(lateCatchTarget(ROUTE, 100, 90, T), 90);
  assert.equal(lateCatchTarget(ROUTE, 100, 10, T), 60, "aldrig under gulvet");
  assert.equal(lateCatchTarget(ROUTE, 155, 90, T), null);
  assert.equal(roomCeiling(ROUTE, 170, 90, T), 90);
  assert.equal(roomCeiling(ROUTE, 170, 0, T), 30);
});

test("feltet slaar af op til maalet, og alle bag det slaar af med det", () => {
  assert.deepEqual(ease(200, 300), { gap: 360, behind: 100, eased: 160 });
  assert.equal(ease(100, 100).gap, 300, "hullet vokser kun saa hurtigt, feltet kan slaa af");
  assert.equal(ease(420, 420).eased, 0, "er hullet stort nok, sker intet");
});

test("begynder jagten midt i stykket, faar de sidste kilometer den almindelige jagt; bagefter goer reglen intet", () => {
  assert.equal(ease(0, 100, { fromKm: 150, toKm: 170 }).gap, 70, "120 sekunder, naar jagten begynder, minus halvdelen af de 100, jagten hentede");
  assert.equal(ease(50, 200, { fromKm: 162, toKm: 175 }).eased, 0);
  assert.equal(holdKm(ROUTE, 100, 120, null, T), 20);
  assert.equal(holdKm(ROUTE, 150, 170, null, T), 10);
  assert.equal(holdKm(ROUTE, 162, 175, null, T), 0);
});

test("pladsen er den farligste rytters fremskrevne afstand til den bedste uden for udbruddet", () => {
  const finals = new Map([["a", 20], ["b", 300], ["c", 90]]);
  assert.equal(breakRoomSeconds(finals, ["b", "c"]), 70);
  assert.equal(breakRoomSeconds(finals, ["a"]), 0);
  assert.equal(breakRoomSeconds(new Map(), ["a"]), null);
});

test("jagt, der er givet tilbage, er gratis foer jagten og koster fuldt bagefter", () => {
  assert.equal(paidShare(100, 40, 1), 0.6);
  assert.equal(paidShare(100, 140, 1), 0);
  assert.equal(paidShare(0, 0, 1), 1);
  assert.equal(paidShare(100, 140, 0.25), 0.75);
});

test("Jag goer forspringet mindre efter kraften, aldrig under gulvet og aldrig stoerre", () => {
  assert.equal(tightened(260, 0, T), 260);
  assert.equal(tightened(260, 0.5, T), 195);
  assert.equal(tightened(260, 1, T), 130);
  assert.equal(tightened(260, 3, T), 130);
  assert.equal(tightened(80, 1, T), 60);
  assert.equal(tightened(40, 1, T), 40);
  assert.equal(tightened(null, 1, T), null);
});

test("ejer 28/12: tre i udbrud er lettere at hente end fjorten, og staerke er svaerere end svage", () => {
  const riders = (n: number, engine = 60) => Array.from({ length: n }, () => engine);
  assert.ok(breakForce(riders(3), 60, T) < breakForce(riders(14), 60, T));
  assert.ok(breakForce(riders(14), 60, T) < (14 / 3) * breakForce(riders(3), 60, T), "de deler vinden, saa kraften vokser ikke i takt med antallet");
  assert.ok(breakForce(riders(5, 70), 60, T) > breakForce(riders(5, 50), 60, T));
  assert.equal(breakForce(riders(5), 60, T), 1);
  assert.equal(breakForce([], 60, T), 0.5, "ingen arbejder");
});

test("ejer 28/12: gode og friske hjaelpere betyder noget; et hold alene kan ikke blive ubegraenset staerkt", () => {
  assert.equal(chaseForce(new Map([["a", 4]]), 4, T), 1);
  assert.equal(chaseForce(new Map([["a", 4], ["b", 2]]), 4, T), 1.5);
  assert.equal(chaseForce(new Map([["a", 40]]), 4, T), 1.5);
});

test("sprinterholdene henter hurtigere, jo flere de er, og langsommere mod et staerkt udbrud", () => {
  const cap = (pull: number, force: number, profile: "flat" | "hilly" = "flat") => floorCap({ pull, floorKm: 20, profile, breakForce: force }, { ...T, floorPerKm: { flat: 5 } });
  assert.equal(cap(40, 1), 2 * cap(10, 1));
  assert.equal(cap(10, 2), cap(10, 1) / 2);
  assert.equal(cap(0, 1), 0);
  assert.equal(cap(10, 1, "hilly"), Infinity, "kun hvor der er en graense");
});

const climbs = (...before: number[]) => {
  const segments: Segment[] = [];
  let km = 0;
  for (const [i, length] of [...before, 10].entries()) {
    segments.push({ kind: "flat", from_km: km, to_km: km + 20 } as Segment, { kind: "climb", from_km: km + 20, to_km: km + 20 + length, avg_gradient: i === before.length ? 8 : 5 } as Segment);
    km += 20 + length;
  }
  return { distance_km: km, profile_type: "high_mountain", finale_type: "long_climb", segments } as unknown as RouteV2;
};

test("ejer 31/12: i et stort etapeloeb faar udbruddet mere plads, naar der er klatret meget foer den sidste stigning, og mindre, naar der er klatret lidt", () => {
  const t = { ...T, climbBeforeByKey: { "high_mountain:long_climb": { seconds: 100, mid: 0.5, full: 100 } } }, at = (route: RouteV2, tuning: LateCatchTuning) => lateCatchTarget(route, lateCatchStartKm(route, tuning), null, tuning)!;
  const change = (...before: number[]) => at(climbs(...before), t) - at(climbs(...before), T);
  assert.deepEqual([change(), change(10), change(10, 10), change(20, 20)], [-50, 0, 50, 50], "under, paa og over midten, og aldrig mere end fuldt");
  for (const other of [{ profile_type: "mountain" }, { finale_type: "descent" }]) {
    const route = { ...climbs(10, 10), ...other } as RouteV2;
    assert.equal(at(route, t), at(route, T), JSON.stringify(other));
  }
  assert.equal(lateCatchForRace(t, 7).climbBeforeByKey, undefined, "ikke i korte etapeloeb");
  assert.equal(lateCatchForRace(t, 21), t);
});

test("ejer 31/12: i et endagsloeb for senior i bjergene faar udbruddet kortere snor, naar der er lidt at klatre foer den sidste stigning", () => {
  const leash = { share: 0.5, full: 100 }, t = { ...T, oneDayLeash: leash };
  assert.deepEqual([climbs(), climbs(10), climbs(10, 10), climbs(20, 20)].map((r) => oneDayLeashShare6912(r, leash)), [0.5, 0.75, 1, 1]);
  assert.equal(oneDayLeashShare6912(ROUTE, leash), 0.5, "ingen stigning er ogsaa lidt at klatre");
  const on = (over: Record<string, unknown> = {}, route: Record<string, unknown> = {}) =>
    oneDayLeash6912For({ rules_revision: "s5_profiles_v3", gc_context: { status: "one_day" }, route: { ...climbs(10), ...route }, late_catch_6912: t, ...over } as unknown as StageInput);
  assert.deepEqual(on(), { oneDayLeash6912: 0.75 });
  assert.deepEqual(on({}, { profile_type: "mountain" }), { oneDayLeash6912: 0.75 });
  for (const over of [{ squad: "u23" }, { squad: "junior" }, { gc_context: { status: "standings" } }, { gc_context: undefined }, { rules_revision: "s5_profiles_v2" }, { late_catch_6912: null }, { late_catch_6912: T }]) assert.deepEqual(on(over), {}, JSON.stringify(over));
  for (const profile_type of ["hilly", "medium_mountain", "cobbles", "flat"]) assert.deepEqual(on({}, { profile_type }), {}, profile_type);
});

test("korte etapeloeb har egne maal, et stort etapeloeb og et ukendt antal etaper har ikke", () => {
  const t = { ...T, startByKey: { flat: 100, hilly: 90 }, startByKeyWeek: { flat: 50 } };
  assert.deepEqual(lateCatchForRace(t, 7).startByKey, { flat: 50, hilly: 90 });
  assert.equal(lateCatchForRace(t, 21), t);
  assert.equal(lateCatchForRace(t, undefined), t);
});

test("grupperne bag feltet foelger med, naar feltet jager, men faar ikke baade egen og feltets fremgang", () => {
  const before = [group("b", 0, ["x"], "breakaway"), group("f", 200, ["y"]), group("bag", 300, ["q"])], after = [before[0], { ...before[1], gap_seconds: 150 }, before[2]];
  assert.equal(gapIn(followField({ before, after, entry: before, fieldId: "f", eased: 0 }), "bag"), 250);
  const slower = [before[0], before[1], group("bag", 330, ["q"])]; // den hentede selv 30 sekunder i stykket
  assert.equal(gapIn(followField({ before, after, entry: slower, fieldId: "f", eased: 0 }), "bag"), 280);
  assert.equal(followField({ before, after: before, entry: before, fieldId: "f", eased: 0 }), before, "ingen jagt, ingen aendring");
});

test("ingen gruppe henter mere, end der kan koeres; det, den selv har hentet, roeres ikke", () => {
  const entry = [group("f", 400, ["y"])], closed = (was: number, now: number, km = 4) => gapIn(capClosing({ before: [group("f", was, ["y"])], after: [group("f", now, ["y"])], entry, km }, T), "f");
  assert.equal(closed(400, 100), 300);
  assert.equal(closed(400, 350), 350);
  assert.equal(closed(250, 240), 250, "egen fart havde allerede hentet mere end loftet");
});

function splitFinish(from: number, backGap: number, between = 0) {
  const field = Array.from({ length: 60 }, (_, i) => `f${i}`), segment = { kind: "flat", from_km: from, to_km: 180 } as const;
  const groups: RaceGroup[] = [
    { id: "front", kind: "breakaway", origin: "breakaway", rider_ids: ["a"], gap_seconds: 0, cohesion: 1 },
    { id: "back", kind: "breakaway", origin: "breakaway", rider_ids: ["b"], gap_seconds: backGap, cohesion: 1 },
    ...(between ? [{ id: "between", kind: "solo", rider_ids: ["m"], gap_seconds: 25, cohesion: 1 } as RaceGroup] : []),
    { id: "field", kind: "peloton", rider_ids: field, gap_seconds: 60, cohesion: 1 },
  ];
  const ids = groups.flatMap((g) => g.rider_ids), of = <X>(make: (id: string) => X) => Object.fromEntries(ids.map((id) => [id, make(id)]));
  const abilities = Object.fromEntries(["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression", "tactics"].map((k) => [k, 50]));
  const strong = Object.fromEntries(Object.keys(abilities).map((k) => [k, between]));
  const route = { distance_km: 180, profile_type: "flat", finale_type: "flat_sprint", segments: [segment], weather: { kind: "sun", wind_exposure: 0 }, waypoints: [] } as unknown as RouteV2;
  const moves = (gap: number) => ({ fromKm: from, toKm: 180, entryGap: gap, ownPaceGap: gap, letGoKm: 0, growth: 0, closing: 0, hold: null, chasers: field });
  const state = {
    km: from, groups, virtual_gc: of(() => 0), finish_catch_6912: { front: moves(60), back: moves(60 - backGap) },
    riders: of((id) => ({ rider_id: id, group_id: groups.find((g) => g.rider_ids.includes(id))!.id, cp: 0.5, wprimeMax: 1, wprime: 1, dayform: 0, seconds_over_cp: 0, work_norm: 0, incidents: 0, status: "racing", time_seconds: 0 })),
  } as unknown as EngineState;
  const base = makeHookCtx({ segment: segment as unknown as Segment, segmentIndex: 0, route, entrants: of((id) => ({ rider_id: id, abilities: id === "m" ? strong : abilities, role: "free_role", effort: "normal", condition: 1 })) as unknown as Record<string, Entrant>, tuning: RACE_V4_TUNING, seed: "delt" });
  const ctx = { ...base, ordersGcV3: true, s5ProfilesV1: true, sharedGroupTime: { entryGroups: groups, timeModelGeneration: 3 }, lateCatch6912: T } as unknown as SegmentHookContext;
  return finaleHook(state, ctx).state;
}

test("er udbruddet delt i afslutningen, faar begge dele et sted, og den bagerste hentes foerst", () => {
  const after = splitFinish(160, 20), places = after.finish_catch_km_6912!;
  assert.equal(after.finish_catch_6912, undefined, "mellemregningen er brugt op");
  assert.deepEqual(Object.keys(places).sort(), ["back", "front"]);
  assert.ok(places.back < places.front && places.front < 180, JSON.stringify(places));
});

test("naar en rytter imellem udbruddet foer feltet, er stedet stadig der, hvor feltet kom (Codex 10083)", () => {
  // Rytteren imellem er med i afslutningen, men stedet foelger feltets egen indhentning: den samme som uden ham.
  const alone = splitFinish(160, 20).finish_catch_km_6912!;
  assert.ok(alone.front < 180);
  for (const ability of [55, 90]) {
    const after = splitFinish(160, 20, ability).finish_catch_km_6912!;
    assert.ok(Math.abs(after.front - alone.front) < 1 && Math.abs(after.back - alone.back) < 1, JSON.stringify({ ability, alone, after }));
  }
});

test("var feltet allerede foran udbruddet, da stykket begyndte, er stedet dér, og et felt, der intet henter, giver intet sted", () => {
  const groups = [{ id: "front", kind: "breakaway", rider_ids: ["a"], gap_seconds: 7, cohesion: 1 }, { id: "field", kind: "peloton", rider_ids: ["f"], gap_seconds: 0, cohesion: 1 }] as RaceGroup[];
  const move = (gap: number) => ({ front: { fromKm: 155, toKm: 165, entryGap: gap, ownPaceGap: gap, letGoKm: 0, growth: 0, closing: 0, hold: null, chasers: ["f"] } });
  assert.deepEqual(finishCatchPlaces6912(move(-7), groups, new Map(), T), { front: 155 });
  assert.deepEqual(finishCatchPlaces6912(move(0), groups, new Map(), T), { front: 155 });
  assert.equal(finishCatchPlaces6912(move(20), groups, new Map([["field", 0]]), T), null);
});

test("naar feltet kun den bagerste del af udbruddet, faar den stadig sit sted", () => {
  const after = splitFinish(179, 57);
  assert.ok(after.groups.some((g) => g.rider_ids.includes("b") && g.rider_ids.includes("f0")) && !after.groups.some((g) => g.rider_ids.includes("a") && g.rider_ids.includes("f0")), JSON.stringify(after.groups.map((g) => [g.rider_ids.length, g.gap_seconds])));
  assert.ok((after.finish_catch_km_6912?.back ?? 180) < 180, JSON.stringify(after.finish_catch_km_6912));
});

test("stedet for hentningen foelger den fart, der koeres: aldrig foer feltet kan vaere der, og aldrig efter stykket", () => {
  const place = (over: Partial<Parameters<typeof catchPlaceKm>[0]> = {}) => catchPlaceKm({ fromKm: 100, toKm: 120, entryGap: 250, ownPaceGap: 250, letGoKm: 0, growth: 0, closing: 900, hold: null, ...over }, T);
  assert.equal(place(), 110, "250 sekunder med hoejst 25 pr. km, selv om jagten har kraft til mere");
  assert.equal(place({ closing: 250 }), 120, "raekker kraften lige til, sker det sidst i stykket");
  assert.equal(place({ entryGap: 100, ownPaceGap: 100, closing: 400 }), 105);
  assert.equal(place({ entryGap: 100, ownPaceGap: 100, closing: 400, letGoKm: 10, growth: 50 }), 116, "foerst vokser hullet til 150, saa hentes hoejst 25 pr. km");
  assert.equal(place({ hold: { km: 110, gap: 100 }, closing: 400 }), 115, "feltet holder afstanden til km 110: 100 sekunder med 20 pr. km");
  assert.equal(place({ entryGap: 400, ownPaceGap: -200, closing: 0 }), 113.33, "udbruddet gaar selv i staa paa en stigning");
  assert.equal(place({ entryGap: 400, ownPaceGap: 400, hold: { km: 110, gap: 50 }, closing: 900 }), 116, "langt over maalet: feltet kan ikke vaere nede ved maalet paa ti kilometer");
});
