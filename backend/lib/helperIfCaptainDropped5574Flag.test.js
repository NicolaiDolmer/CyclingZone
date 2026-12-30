// #5574: kontakten (app_config helper_if_captain_dropped_5574) for "Hvis kaptajnen er sat",
// med startstempel. Slukket = bit-identisk: samme frosne fixture som #6912 (skrevet af koden foer
// kontakterne, aldrig genereret igen).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { helperIfCaptainDropped5574Rule as rule } from "./helperIfCaptainDropped5574Flag.js";
import { resolveRaceEngineV4 } from "./raceRunner.js";
import { ENGINE_VERSION_V4, loadRaceEngineV4 } from "./raceEngineV4Bridge.js";
import { findStageFlag } from "./stageFlagCatalog.js";
import { buildSnapshotRows, decodeSnapshot, replayEngineInput } from "./engineInputSnapshot1857.js";
import { OFF_DIGEST_CASES_6912, RACE_6912, SIDE_FLAGS_6912, computeOffDigests6912, digests6912, entrants6912, stageByStage6912, wholeRace6912 } from "./__fixtures__/raceRunner6912Scenarios.js";
import { racesStub } from "./__fixtures__/raceStampStub.js";

const FROZEN = JSON.parse(readFileSync(new URL("./__fixtures__/raceRunner6912FlagOff.json", import.meta.url), "utf8"));
const KEY = "helper_if_captain_dropped_5574";
const RACE = { id: "race-5574", stages_completed: 0, race_type: "stage_race" };
const ENGINE = Object.freeze({ version: ENGINE_VERSION_V4, simulateStage: () => ({}) });
const PROPOSED = { ...ENGINE, helperIfCaptainDropped5574: true };
const V3 = "s5_profiles_v3";
const stub = (opts) => racesStub(KEY, opts);
const bind = (over) => rule.bind({ supabase: stub(), race: RACE, v4Engine: PROPOSED, rulesRevision: V3, firstStageClaim: true, readStage: async () => "on", ...over });

test("#5574 kontakt: kun den eksakte streng 'on' taender, og den staar i kataloget", async () => {
  assert.equal(rule.key, KEY);
  assert.equal(rule.evaluate("on"), true);
  for (const v of ["off", "beta", "stop", true, false, null, undefined, "ON", 1, "true"]) assert.equal(rule.evaluate(v), false, JSON.stringify(v));
  assert.equal(findStageFlag(KEY).area, "race-engine");
});

test("#5574 motor: slukket = samme motor-objekt, fejl = slukket, taendt = markering", async () => {
  const off = async () => false;
  const checks = Object.fromEntries(["DayForm6649", "QueenStageGap7236", "StagePlanDroppedFront7635", "DescentRegroupCap7644", "SplitAttackCause7640", "LetGoOrder7557", "DayWords7725", "IttNoDayRoll7726", "TeamChase7730", "TimeLimitFatigue7715", "JerseyHunt7855", "HillySelection8799", "LongAttack7884", "BreakawayHold6912", "CaptainBunchSprint9895"].map((n) => [`check${n}Enabled`, off]));
  const base = { supabase: {}, race: RACE, checkV4Enabled: async () => true, loadEngine: async () => ENGINE, loadOrders: async () => [], checkFormPeaksEnabled: async () => true, ...checks };
  const run = async (check) => (await resolveRaceEngineV4({ ...base, checkHelperIfCaptainDropped5574Enabled: check })).v4Engine;
  assert.equal(await run(off), ENGINE);
  assert.equal(await run(async () => { throw new Error("db"); }), ENGINE);
  assert.equal((await run(async () => true)).helperIfCaptainDropped5574, true);
  assert.equal("helperIfCaptainDropped5574" in ENGINE, false);
});

test("#5574 motor-argument: kun markering OG s5_profiles_v3", () => {
  assert.deepEqual(rule.engineArg(PROPOSED, V3), { helperIfCaptainDropped5574: true });
  for (const rev of ["legacy", "s5_profiles_v2", undefined, null]) assert.deepEqual(rule.engineArg(PROPOSED, rev), {});
  for (const engine of [{}, null, { helperIfCaptainDropped5574: "on" }]) assert.deepEqual(rule.engineArg(engine, V3), {});
});

test("#5574 stempel: et nyt loeb stemples ved foerste etape, ogsaa et endagsloeb; et loeb i gang goer ikke", async () => {
  const db = stub();
  assert.equal((await bind({ supabase: db })).helperIfCaptainDropped5574, true);
  assert.equal(db.row[KEY], true);
  for (const [supabase, over] of [
    [stub({ stagesCompleted: 2 }), { race: { ...RACE, stages_completed: 2 } }],
    [stub(), { firstStageClaim: false }],
    [stub(), { rulesRevision: "s5_profiles_v2" }],
    [stub({ missingColumn: true }), {}],
  ]) {
    assert.equal("helperIfCaptainDropped5574" in await bind({ supabase, ...over }), false, JSON.stringify(over));
    assert.equal(supabase.writes.length, 0);
  }
  assert.equal((await bind({ race: { ...RACE, race_type: "single" } })).helperIfCaptainDropped5574, true, "endagsloeb");
  const dry = stub();
  assert.equal((await bind({ supabase: dry, dryRun: true })).helperIfCaptainDropped5574, true);
  assert.equal(dry.writes.length, 0);
  await assert.rejects(() => bind({ supabase: stub({ readError: { code: "57014", message: "timeout" } }) }), new RegExp(KEY));
  assert.equal(await bind({ v4Engine: null }), null);
  assert.equal(await bind({ v4Engine: ENGINE }), ENGINE, "slukket og ikke stemplet: samme objekt");
});

test("#5574 stempel: et stemplet loeb koerer faerdigt, ogsaa slukket; kun 'stop' fjerner reglen", async () => {
  const run = (readStage) => bind({ supabase: stub({ stamp: true, stagesCompleted: 1 }), v4Engine: ENGINE, firstStageClaim: false, readStage });
  assert.equal((await run(async () => "off")).helperIfCaptainDropped5574, true);
  assert.equal((await run(async () => { throw new Error("db"); })).helperIfCaptainDropped5574, true);
  assert.equal(await run(async () => "stop"), ENGINE);
});

test("#5574 siden: loeftet staar i praecis de loeb, motoren koerer med reglen, og siden skriver aldrig", async () => {
  for (const value of ["on", "off", "stop", null, "fejl"]) for (const stamp of [null, true]) for (const stagesCompleted of [0, 2]) for (const missingColumn of [false, true]) for (const race_type of ["stage_race", "single"]) {
    const readStage = async () => { if (value === "fejl") throw new Error("db"); return value; };
    const race = { ...RACE, race_type, stages_completed: stagesCompleted };
    const opts = { stamp, stagesCompleted, missingColumn };
    const db = stub(opts);
    const shown = await rule.openForRace({ supabase: db, race, readStage });
    const bound = await rule.bind({ supabase: stub(opts), race, v4Engine: rule.evaluate(value) ? PROPOSED : ENGINE, rulesRevision: V3, firstStageClaim: stagesCompleted === 0, readStage });
    assert.equal(shown, bound.helperIfCaptainDropped5574 === true, JSON.stringify({ value, race_type, ...opts }));
    assert.equal(db.writes.length, 0);
  }
  assert.equal(await rule.openForRace({ supabase: stub({ stamp: true, readError: { code: "57014", message: "timeout" } }), race: RACE, readStage: async () => "on" }), false);
});

test("#5574 slukket: bit-identisk med den frosne fixture, baade udeladt og false", async () => {
  for (const marks of [{}, { helperIfCaptainDropped5574: false }]) {
    const now = await computeOffDigests6912(marks);
    for (const c of OFF_DIGEST_CASES_6912) assert.deepEqual(now[c.key], FROZEN[c.key], `${c.key} ${JSON.stringify(marks)}`);
  }
});

/** Samme felt, men holdenes ryttere uden rolle er hjaelpere, saa ordren har nogen at gaelde for. */
const field = () => entrants6912().map((e) => (e.race_role ? e : { ...e, race_role: "helper" }));

/** Hvert holds hjaelpere faar ordren (raekkerne ellers som i #6912-scenariet: ingen plan). */
const ownRaceRows = () => {
  const helpers = new Map();
  for (const e of field()) if (e.race_role === "helper") helpers.set(String(e.team_id), [...(helpers.get(String(e.team_id)) ?? []), String(e.rider_id)]);
  return [1, 2, 3, 4].flatMap((stage_number) => [...helpers].map(([team_id, ids]) => ({
    team_id, race_id: RACE_6912.id, stage_number, breakaway_stance: "neutral",
    riders: ids.map((rider_id) => ({ rider_id, effort: "normal", try_break: false, leadout: false, if_captain_dropped: "own_race" })),
  })));
};
const withFlag = (engine, on) => ({ ...engine, ...SIDE_FLAGS_6912, ...(on ? { helperIfCaptainDropped5574: true } : {}) });
const ownEvents = (run) => run.outputs.flatMap((o) => o.timeline.events.filter((e) => e.type === "helper_own_race"));

test("#5574 taendt uden ordren: samme resultat og samme tidslinje; kun run-identiteten siger, at loebet foelger reglen", async () => {
  const engine = await loadRaceEngineV4();
  const [off, on] = await Promise.all([false, true].map((flag) => digests6912(wholeRace6912(withFlag(engine, flag), V3, undefined, field()))));
  assert.notDeepEqual(on.inputChecksums, off.inputChecksums);
  for (const key of ["outputSha256", "timelineSha256", "resultSha256"]) assert.deepEqual(on[key], off[key], key);
});

test("#5574 slukket med ordren gemt: feltet naar aldrig motoren", async () => {
  const engine = await loadRaceEngineV4();
  const rows = ownRaceRows();
  const plain = rows.map((row) => ({ ...row, riders: row.riders.map(({ if_captain_dropped: _field, ...r }) => r) }));
  const [a, b] = await Promise.all([rows, plain].map((r) => digests6912(wholeRace6912(withFlag(engine, false), V3, r, field()))));
  for (const key of ["outputSha256", "timelineSha256", "resultSha256"]) assert.deepEqual(a[key], b[key], key);
  assert.equal(ownEvents(wholeRace6912(withFlag(engine, false), V3, rows, field())).length, 0);
});

test("#5574 taendt: ordren virker ad begge stier, siger altid hvorfor, og genafspilningen genskaber etapen", async () => {
  const engine = await loadRaceEngineV4();
  const rows = ownRaceRows();
  const whole = wholeRace6912(withFlag(engine, true), V3, rows, field());
  assert.ok(ownEvents(whole).some((e) => e.params.phase === "on"), "mindst én kaptajn bliver sat i scenariet");
  for (const run of [whole, stageByStage6912(withFlag(engine, true), V3, 2, rows, field())]) {
    for (const out of run.outputs) {
      const seen = new Set(out.timeline.events.filter((e) => e.type === "helper_own_race").map((e) => e.params.rider_id));
      const abandoned = new Set(out.timeline.events.filter((e) => e.type === "incident" && e.params.outcome === "abandoned").map((e) => e.params.rider_id));
      for (const id of rows[0].riders.map((r) => r.rider_id)) assert.ok(seen.has(id) || abandoned.has(id), `${id} har en linje`);
    }
    for (const row of await buildSnapshotRows({ raceId: RACE_6912.id, recorder: run.recorder })) {
      assert.equal((await replayEngineInput(decodeSnapshot(row))).outputSha256, row.output_sha256, `etape ${row.stage_number}`);
    }
  }
  const plain = wholeRace6912(withFlag(engine, false), V3, rows, field());
  assert.notDeepEqual((await digests6912(whole)).outputSha256, (await digests6912(plain)).outputSha256);
  const oldRev = [true, false].map((on) => digests6912(wholeRace6912({ ...engine, ...(on ? { helperIfCaptainDropped5574: true } : {}) }, "s5_profiles_v2", rows, field())));
  assert.deepEqual(await oldRev[0], await oldRev[1], "aeldre revision: intet");
});
