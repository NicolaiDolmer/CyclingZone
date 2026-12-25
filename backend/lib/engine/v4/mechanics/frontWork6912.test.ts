// #6912: hvem der koerer forrest paa en bjergetape, hvad alle faar at vide om det, og hvad det koster dagen
// efter (frontWork6912.ts). Syntetiske felter, ingen balance-tal: maalingerne staar privat.
import test from "node:test";
import assert from "node:assert/strict";
import { mergeFrontWork6912, noteFrontWork6912, pulledKm6912, type FrontWork6912 } from "./frontWork6912.ts";
import { closeHold6912, type HoldState6912 } from "./breakawayHold6912.ts";
import { finalClimbStartIndex } from "./mountainSelection.ts";
import { stretch6912 } from "../testUtils/holdStretch6912.ts";
import { NO_FRONT_CHASE_6912, TEAMS_6912, holdEvents6912, holdStageInput6912, runHoldStage6912, type HoldRunOptions } from "../testUtils/holdField6912.ts";
import { simulateStageV4 } from "../index.ts";
import type { StageOutput, TimelineEvent } from "../types.ts";
import { stageWorkExposure as stageWorkExposureJs, workExposureMultiplier as workExposureMultiplierJs } from "../../../raceFatigue.js";
import { workMultiplierV2 as workMultiplierV2Js } from "../../../conditionModelV2.js";
import { effortFatigueMultiplier as effortFatigueMultiplierJs } from "../../../raceRoles.js";

// JS med JSDoc-typer; kun formen vi bruger.
type Exposure = { front: number; shelter: number; pull6912?: number };
const exposureOf = stageWorkExposureJs as unknown as (output: unknown, profileType: string | null) => Map<string, Exposure>;
const loadV1 = workExposureMultiplierJs as unknown as (exposure: unknown, options: Record<string, unknown>) => number;
const loadV2 = workMultiplierV2Js as unknown as (exposure: unknown, options: Record<string, unknown>) => number;
const effortLoad = effortFatigueMultiplierJs as unknown as (effort: string, options: Record<string, unknown>) => number;

const jag = (...ids: string[]) => ids.map((team_id) => ({ team_id, breakaway_stance: "chase" as const, riders: [] }));
const SEEDS = ["s0", "s1", "s2", "s3", "s4", "s5"];

type ChaseParams = { phase: "start" | "end"; group_id: string; team_id: string; rider_ids?: string[]; from_km: number; to_km?: number; gap_before_seconds: number; gap_after_seconds?: number; front_km?: Record<string, number> };
const chaseEvents = (output: StageOutput) => output.timeline.events.filter((e) => e.type === "front_chase_6912") as unknown as Array<{ km: number; params: ChaseParams }>;
const frontKmOf = (output: StageOutput) => [...chaseEvents(output), ...holdEvents6912(output)].flatMap((e) => Object.entries((e.params as { front_km?: Record<string, number> }).front_km ?? {}));

/** Et hold der ikke har en rytter i udbruddet, sat paa Jag. */
function chased(options: HoldRunOptions) {
  const input = holdStageInput6912(options), teamOf = new Map(input.startlist.map((r) => [r.rider_id, r.team_id as string]));
  const without = runHoldStage6912(options);
  const ahead = new Set(without.timeline.events.filter((e) => e.type === "breakaway_formed").flatMap((e) => (e.params!.rider_ids as string[]).map((id) => teamOf.get(id)!)));
  const team = TEAMS_6912.filter((id) => !ahead.has(id))[0];
  const footKm = input.route.segments[finalClimbStartIndex(input.route.segments)].from_km;
  return { team, teamOf, footKm, without, output: runHoldStage6912({ ...options, rows: jag(team) }) };
}

// ── Haendelsen ──────────────────────────────────────────────────────────────

test("#6912 haendelse: et hold der jager, melder hvor det begynder og slutter, med hvem, og hvad forspringet var", () => {
  for (const seed of SEEDS) {
    const { team, teamOf, footKm, output } = chased({ seed });
    const mine = chaseEvents(output).filter((e) => e.params.team_id === team), starts = mine.filter((e) => e.params.phase === "start"), ends = mine.filter((e) => e.params.phase === "end");
    assert.ok(starts.length > 0, `${seed}: ellers proever testen intet`);
    assert.equal(starts.length, ends.length, `${seed}: hver start har en slutning`);
    for (const [i, { km, params: s }] of starts.entries()) {
      const e = ends[i].params;
      assert.equal(km, s.from_km);
      assert.equal(ends[i].km, e.to_km);
      assert.ok(s.rider_ids!.length > 0 && s.rider_ids!.every((id) => teamOf.get(id) === team), `${seed}: kun holdets egne`);
      assert.ok(e.from_km === s.from_km && e.gap_before_seconds === s.gap_before_seconds, `${seed}: samme stykke`);
      assert.ok(e.to_km! > e.from_km && e.to_km! <= footKm + 0.01, `${seed}: slutter senest ved foden af den sidste stigning`);
      assert.ok(e.gap_after_seconds! >= 0);
    }
  }
});

test("#6912 haendelse: forspringet ved starten er det, holdets ryttere har dér, ogsaa naar grupper er delt, samlet og har skiftet navn", () => {
  let checked = 0;
  for (const profileType of ["mountain", "high_mountain"] as const) for (const oneDay of [false, true]) for (const seed of SEEDS) {
    const output = runHoldStage6912({ seed, profileType, oneDay, distanceKm: 230, rows: jag(...TEAMS_6912) });
    for (const { params: s } of chaseEvents(output).filter((e) => e.params.phase === "start")) {
      const there = output.groupSnapshots!.find((q) => Math.abs(q.km - s.from_km) < 0.01);
      if (!there) continue; // udbruddet blev dannet midt i stykket
      const riding = (g: { rider_ids: readonly string[] }) => g.rider_ids.filter((id) => s.rider_ids!.includes(id)).length;
      const gap = [...there.groups].sort((a, b) => riding(b) - riding(a))[0].gap_seconds - Math.min(...there.groups.map((g) => g.gap_seconds));
      assert.ok(Math.abs(s.gap_before_seconds - gap) < 0.02, `${profileType}${oneDay ? ", endagsloeb" : ""}, ${seed}, km ${s.from_km}: ${s.gap_before_seconds} mod ${gap}`);
      checked++;
    }
  }
  assert.ok(checked > 0, "ellers proever testen intet");
});

test("#6912 haendelse: begynder jagten midt i et stykke, er forspringet det, alle kan se dér", () => {
  const start = stretch6912({ from: 30, gap: 400, stances: { A: "chase" } }).events.find((e) => e.type === "front_chase_6912")!.params as unknown as ChaseParams;
  assert.ok(start.from_km > 30 && start.from_km < 40, "ellers proever testen intet");
  // Koerer ingen forrest, faar udbruddet lige meget plads hele stykket igennem, saa forspringet kan laeses ved hver kilometer.
  const perKm = (stretch6912({ from: 30, gap: 400, parts: { ownChase: false } }).gap - 400) / 10;
  assert.ok(perKm > 0);
  assert.ok(Math.abs(start.gap_before_seconds - (400 + perKm * (start.from_km - 30))) < 0.5, `${start.gap_before_seconds} ved km ${start.from_km}`);
});

test("#6912 haendelse: siger kun det, alle kan se paa vejen, og det samme med og uden en ordre (ejer 21/12: andres ordrer er skjulte)", () => {
  const visible = new Set(["phase", "group_id", "team_id", "rider_ids", "from_km", "to_km", "gap_before_seconds", "gap_after_seconds", "front_km", "exact_km", "exact_time"]);
  const fields = (output: StageOutput) => new Set(chaseEvents(output).flatMap((e) => Object.keys(e.params)));
  const ordered = fields(runHoldStage6912({ seed: "s0", rows: jag(...TEAMS_6912) }));
  for (const oneDay of [false, true]) {
    const alone = fields(runHoldStage6912({ seed: "s0", oneDay }));
    assert.ok(ordered.size > 0 && alone.size > 0, "ellers proever testen intet");
    assert.deepEqual([...alone].sort(), [...ordered].sort(), "en ordre kan ikke ses paa haendelsen");
  }
  for (const key of ordered) assert.ok(visible.has(key), key);
});

test("#6912 haendelse: ingen, naar ingen koerer forrest, og heller ikke om et hold paa Jag, der ikke kunne", () => {
  const { team, output } = chased({ seed: "s1" });
  assert.ok(chaseEvents(output).some((e) => e.params.team_id === team), "ellers proever testen intet");
  const input = holdStageInput6912({ seed: "s1", rows: jag(team) });
  const saving = (saves: (teamId: string) => boolean) => chaseEvents(simulateStageV4({ ...input, startlist: input.startlist.map((r) => (saves(r.team_id as string) ? { ...r, effort: "save" as const } : r)) }));
  assert.ok(saving((id) => id === team).every((e) => e.params.team_id !== team), "holdet skal spare sig: det er ikke forrest paa vejen");
  assert.deepEqual(saving(() => true), [], "alle skal spare sig: der er intet at se paa vejen");
  assert.deepEqual(chaseEvents(runHoldStage6912({ seed: "s1", hold: NO_FRONT_CHASE_6912 })), [], "uden reglen koerer ingen forrest");
});

// ── Hver kilometer taeller én gang ──────────────────────────────────────────

const team = (id: string) => id[0];
const work = (km: number, ...ids: string[]): FrontWork6912 => ({ groupId: "peloton-0", km, byRider: new Map(ids.map((id) => [id, 0.5])) });
type Piece = { from: number; to: number; chasing?: string[]; work?: FrontWork6912[]; group?: string };
/** Flere stykker efter hinanden, og til sidst er etapen slut. `holder` = holdet der holder afstanden hele vejen. */
function pieces(list: Piece[], holder: string | null = null) {
  const first = list[0], span = { team_id: holder, group_id: "breakaway-0", reason: "leader" as const, from_km: first.from, gap_before: 0, last_km: list.at(-1)!.to, last_gap: 0 };
  let state: HoldState6912 = { span: holder ? span : null, tired_team_ids: [] }; const events: TimelineEvent[] = [];
  for (const p of list) {
    const noted: { state: HoldState6912; events: TimelineEvent[] } = noteFrontWork6912({ state, front: p.work ? { breakawayId: p.group ?? "breakaway-0", chasingTeamIds: p.chasing ?? [], work: p.work, fromKm: p.from, gapBeforeOf: () => 600 - p.from, gapAfter: 600 - p.to } : null, toKm: p.to, teamOf: team });
    state = noted.state; events.push(...noted.events);
  }
  const closed = closeHold6912(state);
  assert.deepEqual(closeHold6912(closed.state).events, [], "og aldrig igen");
  return [...events, ...closed.events].map((e) => ({ type: e.type as string, ...(e.params as unknown as ChaseParams) }));
}

test("#6912 haendelse: stykker i traek er ét arbejde, ogsaa naar udbruddet deler sig; en pause er et nyt", () => {
  const spans = (...list: Piece[]) => pieces(list).filter((e) => e.phase === "end").map((e) => [e.team_id, e.from_km, e.to_km, e.gap_before_seconds, e.gap_after_seconds]);
  const a = (from: number, to: number, group?: string): Piece => ({ from, to, chasing: ["A"], work: [work(to - from, "A2", "A3")], group });
  assert.deepEqual(spans(a(20, 30), a(30, 42)), [["A", 20, 42, 580, 558]]);
  assert.deepEqual(spans(a(20, 30), { from: 30, to: 40 }, a(40, 50)), [["A", 20, 30, 580, 570], ["A", 40, 50, 560, 550]], "en pause");
  assert.deepEqual(spans(a(20, 30), a(30, 40, "breakaway-9")), [["A", 20, 40, 580, 560]], "nogle af udbryderne koerer fra resten: holdet har ikke sluppet foeringen");
  assert.deepEqual(pieces([a(20, 30), a(30, 40, "breakaway-9")]).map((e) => e.group_id), ["breakaway-0", "breakaway-9"], "de forreste, da jagten begyndte, og da den sluttede");
  assert.deepEqual(spans(a(20, 30), { from: 30, to: 40, chasing: ["B"], work: [work(10, "B2")] }).map((s) => s[0]), ["A", "B"], "et andet hold tager over");
  const two = pieces([{ from: 20, to: 30, chasing: ["B", "A"], work: [work(10, "A2", "B2", "A3")] }]).filter((e) => e.phase === "start");
  assert.deepEqual(two.map((e) => [e.team_id, e.rider_ids]), [["A", ["A2", "A3"]], ["B", ["B2"]]], "to hold: hver sine ryttere");
});

test("#6912 haendelse: i hele motoren er det stadig den samme jagt, naar udbruddet deler sig undervejs", () => {
  let split = 0;
  for (const seed of ["s0", "s7"]) {
    const events = chaseEvents(runHoldStage6912({ seed, oneDay: true, breakers: 4, rows: jag(...TEAMS_6912) })).map((e) => e.params), starts = events.filter((e) => e.phase === "start");
    for (const e of events.filter((q) => q.phase === "end")) {
      assert.ok(!starts.some((s) => s.team_id === e.team_id && s.from_km === e.to_km), `${seed}: ${e.team_id} slipper og begynder igen ved ${e.to_km} km`);
      if (starts.some((s) => s.team_id === e.team_id && s.from_km === e.from_km && s.group_id !== e.group_id)) split++;
    }
  }
  assert.ok(split > 0, "ellers proever testen intet");
});

test("#6912 pris: hver kilometer staar i én haendelse, ogsaa naar holdet baade jager og holder afstanden", () => {
  const ends = pieces([
    { from: 20, to: 30, chasing: ["A"], work: [work(10, "A2", "A3")] },
    { from: 30, to: 42, chasing: ["A", "B"], work: [work(12, "A2", "B2")] },
    { from: 42, to: 50, work: [work(8, "B2", "B3")] },
  ], "B").filter((e) => e.phase === "end").map((e) => [e.type, e.team_id, e.front_km]);
  assert.deepEqual(ends, [["front_chase_6912", "A", { A2: 22, A3: 10 }], ["front_chase_6912", "B", { B2: 12 }], ["breakaway_hold_6912", "B", { B2: 8, B3: 8 }]]);
  assert.equal(pieces([{ from: 20, to: 30 }], "B").at(-1)!.front_km, undefined, "ingen koerte: feltet er udeladt");
});

test("#6912 pris: baerer ét hold begge opgaver, er kilometrene de samme som i loebet: det haardeste af de to", () => {
  const merged = mergeFrontWork6912(work(10, "A2", "A3"), work(10, "A3", "A4"));
  assert.equal(merged.length, 1);
  assert.deepEqual(pieces([{ from: 20, to: 30, chasing: ["A"], work: merged }], "A").filter((e) => e.phase === "end").map((e) => e.front_km), [undefined, { A2: 10, A3: 10, A4: 10 }]);
});

test("#6912 gennem motoren: ingen rytter faar flere kilometer, end hans hold var forrest", () => {
  let held = 0;
  // Uden ordrer (ét hold gaar selv i gang), med alle hold paa Jag, og hvor holdene kun holder afstanden.
  for (const seed of SEEDS) for (const o of [{}, { rows: jag(...TEAMS_6912) }, { hold: NO_FRONT_CHASE_6912 }]) {
    const output = runHoldStage6912({ seed, ...o }), teamOf = new Map(holdStageInput6912({ seed }).startlist.map((r) => [r.rider_id, r.team_id as string]));
    const ends = [...chaseEvents(output), ...holdEvents6912(output)].map((e) => e.params as unknown as ChaseParams).filter((p) => p.phase === "end" && p.team_id);
    const km = new Map<string, number>();
    for (const [id, n] of frontKmOf(output)) km.set(id, (km.get(id) ?? 0) + n);
    for (const [id, n] of km) {
      const spans = ends.filter((p) => p.team_id === teamOf.get(id)).map((p) => [p.from_km, p.to_km!] as const).sort((a, b) => a[0] - b[0]);
      let covered = 0, until = 0;
      for (const [from, to] of spans) { covered += Math.max(0, to - Math.max(from, until)); until = Math.max(until, to); }
      assert.ok(n > 0 && n <= covered + 0.05, `${seed}: ${id} fik ${n} km af holdets ${covered}`);
    }
    held += holdEvents6912(output).filter((e) => (e.params as unknown as ChaseParams).front_km).length;
    for (const e of holdEvents6912(output)) if (e.params.team_id === null) assert.equal((e.params as unknown as ChaseParams).front_km, undefined, "intet hold, ingen kilometer");
  }
  assert.ok(held > 0, "ellers proever testen ikke holdreglen");
});

// ── Dagen efter ─────────────────────────────────────────────────────────────

test("#6912 dagen efter: rytternes andel af etapen forrest laeses fra haendelserne, og ingen andre faar feltet", () => {
  for (const seed of SEEDS) {
    const { output } = chased({ seed });
    const km = new Map<string, number>(), exposure = exposureOf(output, "mountain"), distanceKm = output.groupSnapshots!.at(-1)!.km;
    for (const [id, n] of frontKmOf(output)) km.set(id, (km.get(id) ?? 0) + n); // begge slags haendelser
    assert.ok(km.size > 0, `${seed}: ellers proever testen intet`);
    for (const [id, n] of km) assert.ok(Math.abs(exposure.get(id)!.pull6912! - n / distanceKm) < 0.002, `${seed}: ${id}`);
    for (const [id, e] of exposure) if (!km.has(id)) assert.ok(!("pull6912" in e), `${seed}: ${id} koerte aldrig forrest`);
  }
  const off = runHoldStage6912({ seed: "s0", hold: false });
  assert.ok([...exposureOf(off, "mountain").values()].every((e) => !("pull6912" in e)), "slukket: samme form som foer");
  assert.equal(pulledKm6912(undefined).size, 0);
});

test("#6912 dagen efter: jo laengere en hjaelper koerer forrest, jo mere traet er han; en hel dag koster mere end Hård og mindre end en dag i udbrud", () => {
  const options = { profileType: "mountain" };
  for (const load of [loadV1, loadV2]) {
    const at = (pull6912?: number) => load({ front: 0, shelter: 0, ...(pull6912 === undefined ? {} : { pull6912 }) }, options);
    assert.equal(at(), 1);
    assert.ok(at(0.3) > 1 && at(0.6) > at(0.3) && at(1) > at(0.6));
    const hard = effortLoad("protect", options);
    assert.ok(at(1) > hard && at(1) < load({ front: 1, shelter: 0 }, options));
    assert.ok(load({ front: 0, shelter: 0.3, pull6912: 0.6 }, options) < at(0.6), "slutter han i grupettoen, faar han stadig rabatten");
    assert.equal(load({ front: 0, shelter: 0, pull6912: 1 }, { profileType: "itt" }), 1);
  }
});
