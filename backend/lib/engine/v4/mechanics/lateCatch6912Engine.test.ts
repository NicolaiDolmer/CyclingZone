// #6912 gennem hele motoren: udbruddet holdes paa afstand og hentes sent. Syntetisk felt og runde proevetal; maalingerne staar privat.
import test from "node:test";
import assert from "node:assert/strict";
import { LATE_TEST_6912, TEAMS_6912, holdStageInput6912, runHoldStage6912, type HoldRunOptions } from "../testUtils/holdField6912.ts";
import { lateCatchForRace, lateCatchOf, lateCatchStartKm, type LateCatchTuning } from "./lateCatch6912.ts";
import { stageInputForRulesRevision } from "../s5Profiles.ts";
import { LATE_CATCH_6912_TUNING } from "../tuning.ts";
import { simulateStageV4 } from "../index.ts";
import type { StageOutput } from "../types.ts";

const SEEDS = ["s0", "s1", "s2", "s3", "s4", "s5"], PROFILES = ["flat", "hilly", "mountain"] as const;
const late = LATE_TEST_6912, jag = (...ids: string[]) => ids.map((team_id) => ({ team_id, breakaway_stance: "chase" as const, riders: [] }));
const TEAM_OF = new Map(holdStageInput6912({ seed: "s0" }).startlist.map((r) => [r.rider_id, r.team_id as string]));
const snapshots = (o: StageOutput) => (o as unknown as { groupSnapshots: Array<{ km: number; groups: Array<{ rider_ids: string[]; gap_seconds: number }> }> }).groupSnapshots;
const chases = (o: StageOutput) => o.timeline.events.filter((e) => e.type === "front_chase_6912") as unknown as Array<{ km: number; params: { phase: string; team_id: string; from_km: number; to_km?: number; front_km?: Record<string, number> } }>;
const breakTeams = (o: StageOutput) => new Set(o.timeline.events.filter((e) => e.type === "breakaway_formed").flatMap((e) => (e.params!.rider_ids as string[]).map((id) => TEAM_OF.get(id)!)));
/** Afstanden fra de forreste til den stoerste gruppe efter hvert stykke. */
const fieldGaps = (o: StageOutput) => snapshots(o).map(({ km, groups }) => ({ km, gap: [...groups].sort((a, b) => b.rider_ids.length - a.rider_ids.length)[0].gap_seconds - Math.min(...groups.map((g) => g.gap_seconds)) }));
const pulledKm = (o: StageOutput, team: string) => chases(o).flatMap((e) => Object.entries(e.params.front_km ?? {})).filter(([id]) => TEAM_OF.get(id) === team).reduce((sum, [, km]) => sum + km, 0);
const both = (options: HoldRunOptions) => ({ without: runHoldStage6912(options), withRule: runHoldStage6912({ ...options, late }) });

test("slukket er motoren uaendret, taendt er den deterministisk og flytter loebet", () => {
  let moved = 0;
  for (const profileType of PROFILES) for (const seed of SEEDS) {
    const { without, withRule } = both({ seed, profileType });
    assert.deepEqual(simulateStageV4({ ...holdStageInput6912({ seed, profileType }), late_catch_6912: null }), without);
    assert.deepEqual(runHoldStage6912({ seed, profileType, late }), withRule);
    moved += JSON.stringify(without.results) === JSON.stringify(withRule.results) ? 0 : 1;
  }
  assert.ok(moved > 0);
});

test("kun s5_profiles_v3, kun de valgte profiler, og endagsloeb er som uden kontakterne (ejer 28/12)", () => {
  for (const seed of SEEDS) {
    assert.deepEqual(runHoldStage6912({ seed, revision: "s5_profiles_v2", late }), runHoldStage6912({ seed, revision: "s5_profiles_v2" }));
    const none = { ...late, profiles: ["cobbles"] as const };
    assert.deepEqual(runHoldStage6912({ seed, late: none }), runHoldStage6912({ seed }));
    assert.deepEqual(runHoldStage6912({ seed, oneDay: true, late }).results, runHoldStage6912({ seed, oneDay: true, hold: false }).results);
  }
});

test("ejer 31/12: i seniorens endagsloeb i bjergene faar udbruddet kortere snor; ungdom og etapeloeb er uaendret", () => {
  const leash = { ...late, oneDayLeash: { share: 0.3, full: 1000 } }, most = (o: StageOutput) => Math.max(0, ...fieldGaps(o).map((x) => x.gap));
  let shorter = 0;
  for (const profileType of ["mountain", "high_mountain"] as const) for (const seed of SEEDS) {
    const at = (over: Partial<HoldRunOptions>) => runHoldStage6912({ seed, profileType, oneDay: true, ...over });
    const before = most(at({ late })), after = most(at({ late: leash }));
    assert.ok(after <= before, `${profileType} ${seed}: ${after} mod ${before}`);
    shorter += after < before ? 1 : 0;
    for (const over of [{ squad: "u23" }, { squad: "junior" }, { oneDay: false }] as const) assert.deepEqual(at({ ...over, late: leash }), at({ ...over, late }), JSON.stringify(over));
  }
  assert.ok(shorter > 0);
  assert.deepEqual(runHoldStage6912({ seed: "s0", profileType: "hilly", oneDay: true, late: leash }), runHoldStage6912({ seed: "s0", profileType: "hilly", oneDay: true, late }));
  // Et mellembjerg med maal paa toppen koeres som bjerg i motoren, men er ikke et bjerg for denne regel.
  for (const finale_type of ["long_climb", "breakaway"] as const) for (const seed of SEEDS) {
    const at = (rules: typeof late) => { const input = holdStageInput6912({ seed, profileType: "mountain", oneDay: true, late: rules }); return simulateStageV4({ ...input, route: { ...input.route, profile_type: "medium_mountain", finale_type } }); };
    assert.deepEqual(at(leash), at(late), `mellembjerg ${finale_type} ${seed}`);
  }
});

test("har holdet en egen rytter i udbruddet, goer Jag ingen forskel (ejer 23/12: nej, aldrig)", () => {
  for (const profileType of PROFILES) for (const seed of SEEDS) {
    const calm = runHoldStage6912({ seed, profileType, late });
    for (const team of [...breakTeams(calm)].slice(0, 2)) assert.deepEqual(runHoldStage6912({ seed, profileType, rows: jag(team), late }).results, calm.results, `${profileType} ${seed} ${team}`);
  }
});

test("et hold paa Jag holder forspringet mindre, og hjaelperne koerer forrest, til jagten begynder", () => {
  for (const profileType of ["hilly", "mountain"] as const) for (const seed of SEEDS) {
    const calm = runHoldStage6912({ seed, profileType, late }), ahead = breakTeams(calm), team = TEAMS_6912.find((id) => !ahead.has(id))!;
    const chased = runHoldStage6912({ seed, profileType, rows: jag(team), late }), chaseFromKm = lateCatchStartKm(holdStageInput6912({ seed, profileType }).route, late);
    const middle = (o: StageOutput) => fieldGaps(o).filter((x) => x.km > chaseFromKm / 2 && x.km <= chaseFromKm).map((x) => x.gap);
    const sum = (gaps: number[]) => gaps.reduce((a, b) => a + b, 0);
    assert.ok(sum(middle(chased)) < sum(middle(calm)), `${profileType} ${seed}`);
    if (profileType === "mountain") assert.ok(pulledKm(chased, team) > chaseFromKm / 2, `${seed}: ${pulledKm(chased, team)} km forrest`); // haendelsen findes kun paa bjerg
  }
});

test("er hullet mindre end maalet foer jagten, slaar feltet af, saa udbruddet hentes senere", () => {
  let grew = 0;
  for (const profileType of ["flat", "hilly"] as const) for (const seed of SEEDS) {
    const patient = { ...late, startSeconds: 350 }, chaseFromKm = lateCatchStartKm(holdStageInput6912({ seed, profileType }).route, patient);
    const gapAt = (t: typeof late) => fieldGaps(runHoldStage6912({ seed, profileType, late: t })).filter((x) => x.km <= chaseFromKm).at(-1)!.gap;
    const eases = gapAt(patient), never = gapAt({ ...patient, easePerKm: 0 });
    assert.ok(eases >= never - 1, `${profileType} ${seed}`);
    if (eases > never + 5) grew += 1;
  }
  assert.ok(grew > 0);
});

test("udbruddet faar aldrig mere forspring, end loftet giver plads til, foer jagten begynder", () => {
  for (const profileType of PROFILES) for (const seed of SEEDS) {
    const o = runHoldStage6912({ seed, profileType, late });
    const { route, startlist } = holdStageInput6912({ seed, profileType }), chaseFromKm = lateCatchStartKm(route, late, true);
    const captains = new Set(startlist.filter((r) => r.role === "captain").map((r) => r.rider_id));
    for (const s of snapshots(o).filter((x) => x.km <= chaseFromKm)) {
      const front = Math.min(...s.groups.map((g) => g.gap_seconds)), favourites = s.groups.filter((g) => g.rider_ids.some((id) => captains.has(id))).sort((a, b) => b.rider_ids.length - a.rider_ids.length)[0];
      if (favourites) assert.ok(favourites.gap_seconds - front <= late.capSeconds + 60, `${profileType} ${seed} km ${s.km}: ${favourites.gap_seconds - front}`);
    }
  }
});

test("motorens egne tal: true er konstanten, og en etape med egne graenser arver aldrig ugeloebenes", () => {
  const { route } = holdStageInput6912({ seed: "s0", profileType: "mountain" });
  const of = (profile_type: "medium_mountain" | "mountain") => lateCatchOf(stageInputForRulesRevision({ ...holdStageInput6912({ seed: "s0", profileType: "mountain" }), route: { ...route, profile_type, finale_type: "long_climb" }, late_catch_6912: true }))!;
  assert.equal(of("mountain"), LATE_CATCH_6912_TUNING);
  const start = (t: LateCatchTuning, stages: number) => { const race = lateCatchForRace(t, stages); return race.startByKey?.["mountain"] ?? race.startSeconds; };
  assert.equal(start(of("medium_mountain"), 7), start(of("medium_mountain"), 21));
  assert.notEqual(start(of("mountain"), 7), start(of("mountain"), 21));
  assert.ok(LATE_CATCH_6912_TUNING.oneDayLeash && LATE_CATCH_6912_TUNING.climbBeforeByKey?.["high_mountain:long_climb"], "ejerens to regler fra 31/12 er i motorens egne tal");
  assert.equal(of("medium_mountain").oneDayLeash, undefined);
});

/** Hentningerne af dagens udbrud med hullet, da stykket begyndte. */
function catches(o: StageOutput) {
  const snaps = snapshots(o) as unknown as Array<{ km: number; groups: Array<{ id: string; rider_ids: string[]; gap_seconds: number }> }>;
  return o.timeline.events.filter((e) => e.type === "breakaway_caught" && String(e.params!.group_id).startsWith("breakaway-")).flatMap((e) => {
    const ids = new Set(e.params!.rider_ids as string[]), before = snaps.filter((s) => s.km < e.km - 0.01).at(-1);
    const own = before?.groups.find((g) => g.rider_ids.some((id) => ids.has(id))), field = before && [...before.groups].sort((a, b) => b.rider_ids.length - a.rider_ids.length)[0];
    return before && own && field && own !== field ? [{ from: before.km, to: e.km, at: e.params!.exact_km as number, gap: field.gap_seconds - own.gap_seconds, finish: e.km >= snaps.at(-1)!.km - 0.01 }] : [];
  });
}

test("udbruddet hentes der, hvor feltet kan vaere, ogsaa naar det sker i afslutningen", () => {
  let seen = 0, atFinish = 0, onLine = 0;
  for (const profileType of PROFILES) for (const seed of SEEDS) for (const rows of [[], jag(...TEAMS_6912.slice(0, 5))]) {
    const out = runHoldStage6912({ seed, profileType, rows, late });
    assert.equal(JSON.stringify(out.timeline).includes("finish_catch"), false, "mellemregningen staar aldrig i en haendelse");
    for (const c of catches(out)) {
      seen += 1;
      assert.ok(c.at >= c.from - 0.01 && c.at <= c.to + 0.01);
      if (profileType === "flat") assert.ok(c.at >= c.from + c.gap / late.maxClosePerKm - 0.02, `${profileType} ${seed}: ${JSON.stringify(c)}`);
      if (c.finish) { atFinish += 1; if (c.at >= c.to - 0.01) onLine += 1; }
    }
  }
  assert.ok(seen > 5 && atFinish > 2, `${seen} ${atFinish}`);
  assert.ok(onLine < atFinish / 2, `${onLine} af ${atFinish} staar paa maalstregen`);
});

test("begynder jagten midt i et stykke, hentes udbruddet aldrig foer det sted, og er det delt, hentes den bagerste del ikke efter den forreste", () => {
  let held = 0;
  for (const profileType of ["flat", "hilly"] as const) for (const seed of [...SEEDS, "s6", "s7", "s8", "s9"]) for (const catchKm of [3, 4]) {
    const options = { seed, profileType, distanceKm: profileType === "flat" ? 180 : 190, late: { ...late, catchKm, startSeconds: 60 } }, start = lateCatchStartKm(holdStageInput6912(options).route, options.late);
    const found = catches(runHoldStage6912(options)).filter((c) => c.finish);
    if (profileType === "flat") for (const c of found) if (c.from < start - 1) { held += 1; assert.ok(c.at >= start + Math.min(60, c.gap) / late.maxClosePerKm - 0.05, `${seed}: hentet km ${c.at}, jagten begynder km ${start}`); }
    const byGap = [...found].sort((a, b) => a.gap - b.gap);
    for (let i = 1; i < byGap.length; i += 1) if (byGap[i].gap > byGap[i - 1].gap + 1) assert.ok(byGap[i - 1].at <= byGap[i].at, `${profileType} ${seed}: ${JSON.stringify(byGap)}`);
  }
  assert.ok(held > 3);
});
