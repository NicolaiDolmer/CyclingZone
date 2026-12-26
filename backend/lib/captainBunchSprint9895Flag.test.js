// #9895: kontakten (app_config captain_bunch_sprint_9895) for kaptajnen i etapeloebets massespurt,
// med startstempel. Slukket = bit-identisk: samme frosne fixture som #6912 (skrevet af koden foer
// begge kontakter, aldrig genereret igen).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { captainBunchSprint9895Rule as rule } from "./captainBunchSprint9895Flag.js";
import { resolveRaceEngineV4 } from "./raceRunner.js";
import { ENGINE_VERSION_V4, loadRaceEngineV4 } from "./raceEngineV4Bridge.js";
import { findStageFlag } from "./stageFlagCatalog.js";
import { buildSnapshotRows, decodeSnapshot, replayEngineInput } from "./engineInputSnapshot1857.js";
import { OFF_DIGEST_CASES_6912, RACE_6912, SIDE_FLAGS_6912, computeOffDigests6912, digests6912, entrants6912, stageByStage6912, wholeRace6912 } from "./__fixtures__/raceRunner6912Scenarios.js";
import { racesStub } from "./__fixtures__/raceStampStub.js";

const FROZEN = JSON.parse(readFileSync(new URL("./__fixtures__/raceRunner6912FlagOff.json", import.meta.url), "utf8"));
const KEY = "captain_bunch_sprint_9895";
const RACE = { id: "race-9895", stages_completed: 0, race_type: "stage_race" };
const ENGINE = Object.freeze({ version: ENGINE_VERSION_V4, simulateStage: () => ({}) });
const PROPOSED = { ...ENGINE, captainBunchSprint9895: true };
const V3 = "s5_profiles_v3";
const stub = (opts) => racesStub(KEY, opts);
const bind = (over) => rule.bind({ supabase: stub(), race: RACE, v4Engine: PROPOSED, rulesRevision: V3, firstStageClaim: true, readStage: async () => "on", ...over });

test("#9895 kontakt: kun den eksakte streng 'on' taender, og den staar i kataloget", async () => {
  assert.equal(rule.key, KEY);
  assert.equal(rule.evaluate("on"), true);
  for (const v of ["off", "beta", "stop", true, false, null, undefined, "ON", 1, "true"]) assert.equal(rule.evaluate(v), false, JSON.stringify(v));
  assert.equal(findStageFlag(KEY).area, "race-engine");
});

test("#9895 motor: slukket = samme motor-objekt, fejl = slukket, taendt = markering", async () => {
  const off = async () => false;
  const checks = Object.fromEntries(["DayForm6649", "QueenStageGap7236", "StagePlanDroppedFront7635", "DescentRegroupCap7644", "SplitAttackCause7640", "LetGoOrder7557", "DayWords7725", "IttNoDayRoll7726", "TeamChase7730", "TimeLimitFatigue7715", "JerseyHunt7855", "HillySelection8799", "LongAttack7884", "BreakawayHold6912"].map((n) => [`check${n}Enabled`, off]));
  const base = { supabase: {}, race: RACE, checkV4Enabled: async () => true, loadEngine: async () => ENGINE, loadOrders: async () => [], checkFormPeaksEnabled: async () => true, ...checks };
  const run = async (check) => (await resolveRaceEngineV4({ ...base, checkCaptainBunchSprint9895Enabled: check })).v4Engine;
  assert.equal(await run(off), ENGINE);
  assert.equal(await run(async () => { throw new Error("db"); }), ENGINE);
  assert.equal((await run(async () => true)).captainBunchSprint9895, true);
  assert.equal("captainBunchSprint9895" in ENGINE, false);
});

test("#9895 motor-argument: kun markering OG s5_profiles_v3", () => {
  assert.deepEqual(rule.engineArg(PROPOSED, V3), { captainBunchSprint9895: true });
  for (const rev of ["legacy", "s5_profiles_v2", undefined, null]) assert.deepEqual(rule.engineArg(PROPOSED, rev), {});
  for (const engine of [{}, null, { captainBunchSprint9895: "on" }]) assert.deepEqual(rule.engineArg(engine, V3), {});
});

test("#9895 stempel: et nyt etapeloeb stemples ved foerste etape; et loeb i gang og et endagsloeb goer ikke", async () => {
  const db = stub();
  assert.equal((await bind({ supabase: db })).captainBunchSprint9895, true);
  assert.equal(db.row[KEY], true);
  for (const [supabase, over] of [
    [stub({ stagesCompleted: 2 }), { race: { ...RACE, stages_completed: 2 } }],
    [stub(), { firstStageClaim: false }],
    [stub(), { race: { ...RACE, race_type: "single" } }],
    [stub(), { rulesRevision: "s5_profiles_v2" }],
    [stub({ missingColumn: true }), {}],
  ]) {
    assert.equal("captainBunchSprint9895" in await bind({ supabase, ...over }), false, JSON.stringify(over));
    assert.equal(supabase.writes.length, 0);
  }
  const dry = stub();
  assert.equal((await bind({ supabase: dry, dryRun: true })).captainBunchSprint9895, true);
  assert.equal(dry.writes.length, 0);
  await assert.rejects(() => bind({ supabase: stub({ readError: { code: "57014", message: "timeout" } }) }), new RegExp(KEY));
  assert.equal(await bind({ v4Engine: null }), null);
  assert.equal(await bind({ v4Engine: ENGINE }), ENGINE, "slukket og ikke stemplet: samme objekt");
});

test("#9895 stempel: et stemplet loeb koerer faerdigt, ogsaa slukket; kun 'stop' fjerner reglen", async () => {
  const run = (readStage) => bind({ supabase: stub({ stamp: true, stagesCompleted: 1 }), v4Engine: ENGINE, firstStageClaim: false, readStage });
  assert.equal((await run(async () => "off")).captainBunchSprint9895, true);
  assert.equal((await run(async () => { throw new Error("db"); })).captainBunchSprint9895, true);
  assert.equal(await run(async () => "stop"), ENGINE);
});

test("#9895 siden: loeftet staar i praecis de loeb, motoren koerer med reglen, og siden skriver aldrig", async () => {
  for (const value of ["on", "off", "stop", null, "fejl"]) for (const stamp of [null, true]) for (const stagesCompleted of [0, 2]) for (const missingColumn of [false, true]) for (const race_type of ["stage_race", "single"]) {
    const readStage = async () => { if (value === "fejl") throw new Error("db"); return value; };
    const race = { ...RACE, race_type, stages_completed: stagesCompleted };
    const opts = { stamp, stagesCompleted, missingColumn };
    const db = stub(opts);
    const shown = await rule.openForRace({ supabase: db, race, readStage });
    const bound = await rule.bind({ supabase: stub(opts), race, v4Engine: rule.evaluate(value) ? PROPOSED : ENGINE, rulesRevision: V3, firstStageClaim: stagesCompleted === 0, readStage });
    assert.equal(shown, bound.captainBunchSprint9895 === true, JSON.stringify({ value, race_type, ...opts }));
    assert.equal(db.writes.length, 0);
  }
  assert.equal(await rule.openForRace({ supabase: stub({ stamp: true, readError: { code: "57014", message: "timeout" } }), race: RACE, readStage: async () => "on" }), false);
});

test("#9895 slukket: bit-identisk med den frosne fixture, baade udeladt og false", async () => {
  for (const marks of [{}, { captainBunchSprint9895: false }]) {
    const now = await computeOffDigests6912(marks);
    for (const c of OFF_DIGEST_CASES_6912) assert.deepEqual(now[c.key], FROZEN[c.key], `${c.key} ${JSON.stringify(marks)}`);
  }
});

test("#9895 taendt: spillerens ordre naar motoren ad begge stier, og genafspilningen genskaber etapen", async () => {
  const engine = await loadRaceEngineV4();
  const captain = entrants6912().find((e) => e.race_role === "captain");
  const rows = [{ team_id: String(captain.team_id), race_id: RACE_6912.id, stage_number: 1, breakaway_stance: "neutral", riders: [{ rider_id: String(captain.rider_id), effort: "save", try_break: false, leadout: false, plan: [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }] }] }];
  const place = (run) => run.outputs[0].ranked.find((r) => String(r.rider_id) === String(captain.rider_id)).rank;
  const runs = (on) => [wholeRace6912({ ...engine, ...SIDE_FLAGS_6912, ...(on ? { captainBunchSprint9895: true } : {}) }, V3, rows), stageByStage6912({ ...engine, ...SIDE_FLAGS_6912, ...(on ? { captainBunchSprint9895: true } : {}) }, V3, 0, rows)];
  const [off, on] = [runs(false), runs(true)];
  for (const i of [0, 1]) {
    assert.notEqual(place(on[i]), place(off[i]), "ordren flytter ham");
    assert.notEqual((await digests6912(on[i])).inputChecksums[0], (await digests6912(off[i])).inputChecksums[0], "kontakten staar i run-identiteten");
    for (const row of await buildSnapshotRows({ raceId: RACE_6912.id, recorder: on[i].recorder })) {
      assert.equal((await replayEngineInput(decodeSnapshot(row))).outputSha256, row.output_sha256, `etape ${row.stage_number}`);
    }
  }
  assert.deepEqual(await digests6912(wholeRace6912({ ...engine, captainBunchSprint9895: true }, "s5_profiles_v2")), FROZEN["wholeRace:s5_profiles_v2"], "aeldre revision: intet");
});
