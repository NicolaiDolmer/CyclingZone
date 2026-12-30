// #7865 · Løbssiden v6 trin 2a: planen mod det der skete (opdigtede preview-data, ingen spillerdata).
import test from "node:test";
import assert from "node:assert/strict";
import type { AttackFact } from "../AttackStory8045.tsx";
import { legsFromRaw, planVsActual, type PlanVsActualInput } from "./planVsActualModel.ts";

const names: Record<string, string> = { a: "Rider A", b: "Rider B", c: "Rider C", d: "Rider D", x: "Rival X" };

function input(over: Partial<PlanVsActualInput> = {}): PlanVsActualInput {
  return {
    orders: {
      riders: [{ rider_id: "a", race_role: "helper" }, { rider_id: "b", race_role: "captain" }, { rider_id: "c", race_role: "free_role" }, { rider_id: "d", race_role: "helper" }],
      orders: [{
        stage_number: 2,
        riders: [
          { rider_id: "a", plan: [{ task: "breakaway" }, { task: "ride_for_result", from: { at: "dropped" } }] },
          { rider_id: "b", plan: [{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }] },
          { rider_id: "c", effort: "normal" },
          { rider_id: "d", plan: [{ task: "stay_sheltered" }, { task: "tempo", from: { at: "final_km" } }, { task: "ride_in", from: { at: "dropped" } }] },
        ],
      }],
    },
    stageRoles: null,
    stageNumber: 2,
    riderIds: ["a", "b", "c", "d"],
    nameOf: (id) => names[id] ?? null,
    timelineVersion: 2,
    climbs: [{ crest_km: 150, length_km: 8, name: "Col Test" }],
    events: [
      { km: 0, type: "stage_start", params: { distance_km: 150, field_count: 40 } },
      { km: 12, type: "breakaway_formed", params: { group_id: "breakaway-1", rider_ids: ["a", "x"] } },
      { km: 120, type: "stage_plan_leg", params: { rider_id: "a", leg: 1, task: "ride_for_result", reason: "caught" } },
      { km: 140, type: "stage_plan_leg", params: { rider_id: "b", leg: 1, task: "attack", reason: "final_km" } },
      { km: 140, type: "stage_plan_leg", params: { rider_id: "d", leg: 1, task: "tempo", reason: "final_km" } },
      { km: 150, type: "all_out_gain", params: { rider_id: "b", task: "attack" } },
      { km: 150, type: "all_out_cracked", params: { rider_id: "x" } },
      { km: 150, type: "finish", params: { top: [{ rank: 1, rider_id: "b" }, { rank: 6, rider_id: "a" }] } },
    ],
    rankOf: (id) => ({ a: 6, b: 1 } as Record<string, number>)[id] ?? null,
    ...over,
  };
}

const byId = (rows: ReturnType<typeof planVsActual>) => new Map(rows.map((r) => [r.riderId, r]));

test("kaptajnen staar foerst; kun de egne ryttere, der koerte etapen", () => {
  const rows = planVsActual(input({ riderIds: ["a", "b"] }));
  assert.deepEqual(rows.map((r) => r.riderId), ["b", "a"]);
  assert.ok(!rows.some((r) => r.riderId === "x"), "en rival kommer aldrig med");
});

test("udbruddet der blev hentet: set i udbruddet, og trinnet slutter hvor han blev hentet", () => {
  const a = byId(planVsActual(input())).get("a")!;
  assert.equal(a.planned, true);
  assert.equal(a.steps[0].task, "breakaway");
  assert.equal(a.steps[0].mark, "seen");
  assert.deepEqual(a.steps[0].lines.map((l) => l.key), ["stagePlan.recap.outcome.inBreak"]);
  assert.deepEqual(a.steps[0].end, { reason: "caught", km: 120, komIndex: null });
  // Andet trin: placeringen er en kendsgerning, ingen dom.
  assert.equal(a.steps[1].mark, "fact");
  assert.deepEqual(a.steps[1].lines[0], { key: "stagePlan.recap.outcome.rank", params: { rank: 6 } });
  assert.deepEqual(a.steps[1].from, { at: "dropped" });
  assert.equal(a.steps[1].previousTask, "breakaway");
});

test("angreb paa en topankomst staar som to linjer i rigtig raekkefoelge, aldrig som interval (valg 14)", () => {
  const b = byId(planVsActual(input())).get("b")!;
  const attack = b.steps[1];
  assert.equal(attack.task, "attack");
  assert.deepEqual(attack.lines.map((l) => l.key), [
    "racePageV6.tacticsAfter.line.attackFootNamed",
    "racePageV6.tacticsAfter.line.attackHeld",
  ]);
  assert.deepEqual(attack.lines[0].params, { climb: "Col Test" });
  assert.equal(attack.lines[0].km, 142, "foden: toppen minus stigningens laengde");
  assert.equal(attack.lines[1].km, 150);
  assert.ok((attack.lines[0].km as number) < (attack.lines[1].km as number));
  assert.equal(attack.mark, "seen");
  for (const line of attack.lines) assert.ok(!("km_span" in line), "ingen interval");
});

const fact = { rider_id: "b", result: "held" as const, km: 150, top_km: 150, start_km: 144.2, tried: false, climb_name: "Col Test" };
const told = (over: Partial<AttackFact>, events = input().events) => byId(planVsActual(input({ events, attackFacts: [{ ...fact, ...over }] }))).get("b")!.steps[1];
const rows = (step: ReturnType<typeof told>) => step.lines.map((l) => [l.key.split(".").pop(), l.km]);
const crackedLog = input().events.map((e) => (e.type === "all_out_gain" ? { ...e, type: "all_out_cracked" } : e));

test("#8045: taktikfanen siger det samme om angrebet som filmen, og starten står, hvor han kørte", () => {
  assert.deepEqual([rows(told({})), told({}).mark], [[["attackOnNamed", 144.2], ["attackHeld", 150]], "seen"]);
  assert.deepEqual(rows(told({ start_km: null })), [["attackHeld", 150]], "filmen viser ingen start, så siger fanen den heller ikke");
  assert.deepEqual([rows(told({ result: "failed", km: 144.2, tried: true })), told({ result: "failed" }).mark], [[["attackFailedNamed", 144.2]], "differs"]);
  assert.deepEqual([rows(told({ result: "partly" })), told({ result: "partly" }).mark], [[["attackOnNamed", 144.2], ["attackPartly", 150]], "differs"]);
  assert.deepEqual([rows(told({ result: "caught", km: 148 })), told({ result: "caught" }).mark], [[["attackOnNamed", 144.2], ["attackCaught", 148]], "differs"]);
  assert.deepEqual(rows(told({ result: "dropped", tried: true }, crackedLog)), [["attackFailedNamed", 144.2], ["attackCracked", 150]]);
  assert.deepEqual(rows(told({ result: "cracked" }, crackedLog)), [["attackOnNamed", 144.2], ["attackCrackedOnly", 150]], "loggen viser ikke, at han blev sat");
  assert.deepEqual(rows(told({ result: "cracked", top_km: 146.4, log_km: 150 }, crackedLog)), [["attackOnNamed", 144.2], ["attackCrackedOnly", 150]], "knækket har sit eget sted, men er det samme angreb");
  assert.deepEqual(rows(told({ climb_name: null })), [["attackOn", 144.2], ["attackHeld", 150]]);
  assert.ok(!rows(told({ result: "unknown", start_km: null })).some(([key]) => String(key).startsWith("attack")), "filmen tier, så fanen påstår intet");
  assert.deepEqual([rows(told({ result: "unknown" })), told({ result: "unknown" }).mark], [[["attackOnNamed", 144.2]], "fact"], "filmen viser angrebet, men ikke hvordan det endte");
  for (const other of [{ rider_id: "x" }, { top_km: 90 }]) assert.deepEqual(rows(told({ ...other, result: "failed" })), [["attackFootNamed", 142], ["attackHeld", 150]], "kun hans eget angreb på den stigning");
});

test("#8045: en rytter uden plan får kun de linjer, filmen også har", () => {
  const events = input().events.map((e) => (e.type === "all_out_gain" ? { ...e, params: { rider_id: "c" } } : e));
  const day = (attackFacts?: AttackFact[]) => byId(planVsActual(input({ events, attackFacts }))).get("c")!.dayLines.map((l) => l.key.split(".").pop());
  assert.deepEqual(day(), ["attackFootNamed", "attackHeld"], "slukket som før");
  assert.deepEqual(day([{ ...fact, rider_id: "c", start_km: null, result: "unknown" }]), []);
  assert.deepEqual(day([{ ...fact, rider_id: "c", result: "unknown" }]), ["attackOnNamed"], "angrebet er vist, men ikke hvordan det endte");
});

test("et angreb der knaekker er gult, ikke en samlet dom over dagen", () => {
  const events = input().events.map((e) => (e.type === "all_out_gain" ? { ...e, type: "all_out_cracked" } : e));
  const b = byId(planVsActual(input({ events }))).get("b")!;
  assert.equal(b.steps[1].mark, "differs");
  assert.equal(b.steps[1].lines.at(-1)?.key, "racePageV6.tacticsAfter.line.attackCracked");
  assert.ok(!("verdict" in b), "ingen samlet dom");
});

test("et trin uden haendelse i optegnelsen er 'ikke set', aldrig 'mislykket'", () => {
  const d = byId(planVsActual(input())).get("d")!;
  // Ingen gruppe-gab i optegnelsen: filmen kan ikke sige noget om at sidde i ly eller koere tempo.
  assert.equal(d.steps[0].mark, "not_seen");
  assert.equal(d.steps[1].mark, "not_seen");
  assert.deepEqual(d.steps[0].lines, []);
  // Tredje trin blev aldrig naaet: det er en kendsgerning, ikke en fiasko.
  assert.equal(d.steps[2].mark, "not_reached");
  for (const step of d.steps) assert.notEqual(step.mark, "differs");
});

test("uden gemt plan: ingen opdigtet plan, kun hvad optegnelsen viser for dagen", () => {
  const c = byId(planVsActual(input())).get("c")!;
  assert.equal(c.planned, false);
  assert.deepEqual(c.steps, []);
  assert.deepEqual(c.dayLines, []);
});

test("udbrudsforsoeg uden plan: optegnelsen navngiver ham, saa linjen staar", () => {
  const events = [...input().events, { km: 8, type: "breakaway_attempt", params: { rider_ids: ["c"] } }];
  const c = byId(planVsActual(input({ events }))).get("c")!;
  assert.deepEqual(c.dayLines.map((l) => l.key), ["stagePlan.recap.outcome.failed"]);
});

test("ukendte ordrer eller ingen ryttere giver intet", () => {
  assert.deepEqual(planVsActual(input({ orders: null })), []);
  assert.deepEqual(planVsActual(input({ orders: { riders: [], orders: [] }, riderIds: [] })), []);
});

test("uden etapens resultat bruges holdets udtagelse fra ordre-svaret", () => {
  const rows = planVsActual(input({ riderIds: [] }));
  assert.deepEqual(rows.map((r) => r.riderId).sort(), ["a", "b", "c", "d"]);
});

// PR #8173-review: samme krydstjek som Taktik-fanens opsummering (kontakten stage_plan_dropped_front_7635).
// Giro-moenstret fra StagePlanModel.test.ts: et nedkoerselsangreb faa sekunder foran, "a" i feltet hele dagen.
const DESCENT_INPUT = (crossCheck?: boolean) => input({
  orders: {
    riders: [{ rider_id: "a", race_role: "captain" }],
    orders: [{ stage_number: 2, riders: [{ rider_id: "a", plan: [
      { task: "follow_moves" },
      { task: "attack", from: { at: "kom", kom_index: 1 } },
      { task: "ride_for_result", from: { at: "dropped" } },
    ] }] }],
  },
  riderIds: ["a"],
  climbs: null,
  events: [
    { type: "stage_start", km: 0, params: { field_count: 8 } },
    { type: "finale_attack", km: 60, params: { direction: "descent", rider_ids: ["x", "y", "z"], group_id: "breakaway-2000", gained_seconds: 6 } },
    { type: "gap_update", km: 60, params: { group_id: "peloton-0", gap_seconds: 6 } },
    { type: "stage_plan_leg", km: 60, params: { rider_id: "a", leg: 2, task: "ride_for_result", reason: "dropped" } },
    { type: "group_merged", km: 64, params: { group_id: "breakaway-2000", into_group_id: "peloton-0", rider_ids: ["x", "y", "z"] } },
  ],
  rankOf: () => null,
  ...(crossCheck === undefined ? {} : { crossCheck }),
});

test("krydstjekket taendt: filmen har ham i feltet, saa intet 'sat' og intet skjult skift-punkt", () => {
  const a = planVsActual(DESCENT_INPUT(true))[0];
  assert.deepEqual(a.steps.map((s) => s.end?.reason ?? null), [null, null, "finish"]);
  assert.equal(a.steps[1].mark, "not_reached");
  assert.equal(a.steps[2].from, null, "skiftet 'sat af' filmen ikke viser staar ikke som udloeser");
});

test("krydstjekket slukket: som Taktik-fanen i dag (ogsaa naar filmen modsiger det)", () => {
  for (const off of [undefined, false]) {
    const a = planVsActual(DESCENT_INPUT(off))[0];
    assert.deepEqual(a.steps.map((s) => s.end?.reason ?? null), ["dropped", null, "finish"]);
    assert.deepEqual(a.steps[2].from, { at: "dropped" });
  }
});

test("en kaede med en ukendt opgave er ingen plan", () => {
  assert.equal(legsFromRaw([{ task: "breakaway" }, { task: "teleport" }]), null);
  assert.equal(legsFromRaw([]), null);
  assert.equal(legsFromRaw(null), null);
  assert.deepEqual(legsFromRaw([{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }]), [
    { task: "stay_sheltered" },
    { task: "attack", from: { at: "final_km" } },
  ]);
});

test("#5574: hjælperen kørte sit eget løb fra km 128; planens opgave slutter dér, og resten dømmes ikke", () => {
  const events = [...input().events.filter((e) => e.params?.rider_id !== "d"),
    { km: 60, type: "stage_plan_leg", params: { rider_id: "d", leg: 1, task: "tempo", reason: "final_km" } },
    { km: 127.6, type: "helper_own_race", params: { rider_id: "d", captain_id: "b", phase: "on", reason: "dropped" } }];
  const d = byId(planVsActual(input({ events, rankOf: (id) => (id === "d" ? 14 : null) }))).get("d")!;
  assert.deepEqual(d.ownRace, [{ key: "racePageV6.tacticsAfter.ownRace.dropped", params: { km: 128, name: "—", plan: "yes", lead: "captain" } }, { key: "stagePlan.recap.outcome.rank", params: { rank: 14 } }]);
  assert.equal(d.steps[1].end, null, "tempoet varede ikke til mål");
  assert.equal(d.steps[2].mark, "not_reached");
  // Uden for tidsgrænsen: det står på hans eget løb i stedet for en placering.
  const late = byId(planVsActual(input({ events: [...events, { km: 170, type: "outside_time_limit", params: { rider_ids: ["d"] } }], rankOf: (id) => (id === "d" ? 114 : null) }))).get("d")!;
  assert.deepEqual(late.ownRace.map((l) => l.key), ["racePageV6.tacticsAfter.ownRace.dropped", "stagePlan.recap.outcome.outOfTime"]);
});

test("#5574: en hjælper uden plan får også linjen, og uden hændelsen er der ingen", () => {
  const orders = { ...input().orders!, orders: [{ stage_number: 2, riders: [{ rider_id: "d", effort: "normal", if_captain_dropped: "own_race" }] }] };
  const none = { km: 150, type: "helper_own_race", params: { rider_id: "d", captain_id: "b", phase: "none", reason: "captain_not_dropped" } };
  const d = byId(planVsActual(input({ orders, events: [...input().events, none] }))).get("d")!;
  assert.equal(d.planned, false);
  assert.deepEqual(d.ownRace.map((l) => l.key), ["racePageV6.tacticsAfter.ownRace.notDropped"]);
  assert.equal(d.ownRace[0].params?.plan, "no", "uden en plan siger linjen intet om planen");
  assert.ok(planVsActual(input()).every((r) => r.ownRace.length === 0));
});
