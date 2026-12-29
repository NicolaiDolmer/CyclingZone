// #6912 + #7884 (KUN kontakterne, SLUKKET): hele loeb med den sene jagt og prisen for angreb, frosset. Fanger enhver aendring
// af reglerne, som de navngivne proever ikke rammer. Runde proevetal, ikke spillets, saa en kalibrering flytter den ikke.
// Er aendringen meningen: koer med UPDATE_GOLDEN_6912=1, og skriv i PR'en hvorfor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { simulateStageV4 } from "../index.ts";
import { LATE_TEST_6912, TEAMS_6912, holdStageInput6912 } from "../testUtils/holdField6912.ts";
import { frozenField, frozenStages } from "../testUtils/oldRevisionDigests6199.ts";
import { contexts8828, humanRows8828, runStage8828 } from "../testUtils/longAttack7884Golden.ts";
import { legacyOrderFromPlan, type StagePlanLeg } from "../../../stagePlan.ts";
import { lateCatchForRace, type LateCatchTuning } from "./lateCatch6912.ts";
import type { StageInput, StageOutput } from "../types.ts";

const FILE = new URL("../../../__fixtures__/lateCatch6912Golden.json", import.meta.url);
const late: LateCatchTuning = {
  ...LATE_TEST_6912, climbLoss: 2, roomLoss: 0.5, freshLoss: 1, freshClimbing: 100, dangerSeconds: 200, floorPerKm: { flat: 5 },
  maxClosePerKm: 12, startByKeyWeek: { flat: 200, mountain: 200 },
};
type Segment = StageInput["route"]["segments"][number];
/** En lang stigning med korte stykker nedad: et angreb varer over flere stykker, og feltet naar at dele sig undervejs. */
function steps(segments: readonly Segment[]): Segment[] {
  return segments.flatMap((s) => {
    if (s.kind !== "climb" || s.to_km - s.from_km < 5) return [s];
    const at = (share: number) => Math.round((s.from_km + (s.to_km - s.from_km) * share) * 10) / 10;
    return [{ ...s, to_km: at(0.3) }, { kind: "descent", from_km: at(0.3), to_km: at(0.45), technicality: 1 } as Segment, { ...s, from_km: at(0.45), to_km: at(0.7) }, { ...s, from_km: at(0.7) }];
  });
}

/** Saa svag en jagt paa angreb, at angriberen holder sig foran over flere stykker. */
const softChase: LateCatchTuning = { ...late, attackChase: { secondsPerKm: 0.5, climbShare: 0.5, fullForce: 2 } };
const digest = (o: StageOutput) => createHash("sha256").update(JSON.stringify([o.results, o.groupSnapshots, o.timeline])).digest("hex").slice(0, 16);
const jag = (n: number) => TEAMS_6912.slice(0, n).map((team_id) => ({ team_id, breakaway_stance: "chase" as const, riders: [] }));
// Som feltet, lidt hurtigere, uden ekstra kraefter (kun hvilen mangler), og meget hurtigere uden at loebe toer.
const ENERGY = [["som-feltet", { gain: 0, cap: 0.2, drain: 1 }], ["hurtigere", { gain: 0.05, cap: 0.2, drain: 1 }], ["intet-ekstra", { gain: -0.9, cap: 0.2, drain: 1 }], ["billigt", { gain: 0.02, cap: 1, drain: 0.02 }]] as const;
const demand = (stages: number) => Array.from({ length: stages }, (_, i) => ({ stage_number: i + 1, profile_type: "mountain", demand: { climbing: 1 } }));

function run(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const profileType of ["flat", "hilly", "mountain", "high_mountain"] as const) for (const seed of ["g0", "g1", "g2", "g3"]) for (const teams of [0, 2, 10]) for (const danger of [false, true]) for (const stages of [7, 21]) {
    const input = holdStageInput6912({ seed, profileType, rows: jag(teams), late }), gc = input.gc_context as Extract<NonNullable<StageInput["gc_context"]>, { status: "standings" }>;
    // Farligt: alle ligger taet, saa en rytter i udbruddet kan vinde loebet.
    const standings = danger ? gc.standings.map((s, i) => ({ ...s, gap_seconds: i * 5 })) : gc.standings;
    out[`${profileType}:${seed}:jag${teams}:${danger ? "farligt" : "ufarligt"}:${stages}`] = digest(simulateStageV4({ ...input, gc_context: { ...gc, standings, race_gc_stages: demand(stages) } as StageInput["gc_context"] }));
  }
  // Hold med en automatisk jagt paa bjerg: kun dem med en grund koerer.
  for (const profileType of ["mountain", "high_mountain"] as const) for (const seed of ["g2", "g3", "g5", "g7", "g10"]) {
    const input = holdStageInput6912({ seed, profileType, late }), gc = input.gc_context as Extract<NonNullable<StageInput["gc_context"]>, { status: "standings" }>;
    const orders = input.orders.map((o) => (o.kind === "team_tactics" ? { ...o, params: { ...o.params, breakaway_stance: "chase" } } : o)) as StageInput["orders"];
    out[`automatisk:${profileType}:${seed}`] = digest(simulateStageV4({ ...input, orders, gc_context: { ...gc, standings: gc.standings.map((s, i) => ({ ...s, gap_seconds: i * 40 })), race_gc_stages: demand(21) } as StageInput["gc_context"] }));
  }
  // Sprinterholdenes jagt til sidst (#7730), en foerer i udbruddet, og hold paa Jag, hvor alle sparer sig.
  for (const profileType of ["flat", "hilly", "mountain"] as const) for (const seed of ["g0", "g1", "g2", "g3", "g4", "g5"]) for (const kind of ["sprint", "sprint-jag", "leder", "sparer"] as const) {
    const input = holdStageInput6912({ seed, profileType, rows: jag(kind === "sprint" || kind === "leder" ? 0 : 5), late }), gc = input.gc_context as Extract<NonNullable<StageInput["gc_context"]>, { status: "standings" }>;
    const standings = kind === "leder" ? [...gc.standings].reverse().map((s, i) => ({ ...s, rank: i + 1, gap_seconds: i * 40 })) : gc.standings;
    const startlist = kind === "sparer" ? input.startlist.map((r) => (TEAMS_6912.slice(0, 5).includes(r.team_id as string) ? { ...r, effort: "save" as const } : r)) : input.startlist;
    out[`${kind}:${profileType}:${seed}`] = digest(simulateStageV4({ ...input, startlist, team_chase_7730: true, gc_context: { ...gc, standings, leader_id: standings[0].rider_id, race_gc_stages: demand(21) } as StageInput["gc_context"] }));
  }
  const row = frozenStages().find((r) => r.profile_type === "mountain" && r.stage_number === 14)!, stage = { ...row, segments: steps(row.segments as Segment[]) } as typeof row;
  const off: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];
  contexts8828(frozenField().map((r) => r.rider_id).sort()).forEach((ctx, n) => {
    for (const kom_index of [0, 2, 4]) for (const attacker of ["t0r0", "t1r0", "t2r0"]) for (const [name, energy] of ENERGY) {
      const team = String(frozenField().find((r) => r.rider_id === attacker)!.team_id), rows = humanRows8828({});
      const plan = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index } as never }, { task: "ride_for_result", from: { at: "final_km" } }] as StagePlanLeg[];
      rows.set(team, [{ rider_id: attacker, ...legacyOrderFromPlan(off), plan, plan_no_long_attack: off, long_attack_route_7884: "fp" }]);
      out[`angreb:${n}:${kom_index}:${attacker}:${name}`] = digest(runStage8828(stage, "g", ctx, rows, true, { late_catch_6912: softChase, attack_energy_7884: energy }));
    }
  });
  return out;
}

test("hele loeb med den sene jagt og prisen for angreb er som frosset", () => {
  const now = run();
  if (process.env["UPDATE_GOLDEN_6912"] === "1") writeFileSync(FILE, `${JSON.stringify(now, null, 1)}\n`);
  assert.deepEqual(now, JSON.parse(readFileSync(FILE, "utf8")));
});

test("korte etapeloeb bruger deres egne maal", () => {
  assert.equal(lateCatchForRace(late, 7).startByKey?.["flat"], 200);
  assert.equal(lateCatchForRace(late, 21), late);
  assert.equal(lateCatchForRace(late, undefined), late);
});
