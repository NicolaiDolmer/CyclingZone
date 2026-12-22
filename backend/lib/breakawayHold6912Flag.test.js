// #6912: kontakten (app_config breakaway_hold_6912) for udbrudsreglerne paa bjerg, med startstempel.
//
// Kun "on" taender; raceRunner sender kontakten til broen KUN under s5_profiles_v3 (og senere) og
// KUN for et loeb, der blev stemplet ved sin foerste etape. Vaerdien er med i run-identiteten
// (input_checksum) og i motor-argumenterne, saa #1857-genafspilningen genskaber den.
//
// Slukket = bit-identisk med merge-basen FOER kontakten: __fixtures__/raceRunner6912FlagOff.json
// er skrevet af merge-basens kode (sourceCommit i filen) med de samme scenarier
// (__fixtures__/raceRunner6912Scenarios.js) og genereres aldrig med den nye kode. Kun hashes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { BREAKAWAY_HOLD_6912_FLAG_KEY, bindBreakawayHold6912, evaluateBreakawayHold6912Flag, isBreakawayHold6912Enabled, withStanceChoice6912 } from "./breakawayHold6912Flag.js";
import { resolveRaceEngineV4, v4BreakawayHold6912Arg } from "./raceRunner.js";
import { ENGINE_VERSION_V4, loadRaceEngineV4 } from "./raceEngineV4Bridge.js";
import { findStageFlag, isStageFlagKey } from "./stageFlagCatalog.js";
import { buildSnapshotRows, decodeSnapshot, replayEngineInput } from "./engineInputSnapshot1857.js";
import { OFF_DIGEST_CASES_6912, RACE_6912, SIDE_FLAGS_6912, computeOffDigests6912, digests6912, stageByStage6912, wholeRace6912 } from "./__fixtures__/raceRunner6912Scenarios.js";

const FROZEN = JSON.parse(readFileSync(new URL("./__fixtures__/raceRunner6912FlagOff.json", import.meta.url), "utf8"));
const COLUMN = "breakaway_hold_6912";

function configStub(value) {
  const seen = [];
  return {
    seen,
    from(table) {
      return {
        select: () => ({
          eq: (col, key) => {
            seen.push([table, col, key]);
            return { maybeSingle: async () => ({ data: value === undefined ? null : { value }, error: null }) };
          },
        }),
      };
    },
  };
}

/** Et races-bord i hukommelsen: stemplet, stages_completed og hvad der blev skrevet. */
function racesStub({ stamp = null, stagesCompleted = 0, missingColumn = false, readError = null } = {}) {
  const row = { [COLUMN]: stamp, stages_completed: stagesCompleted };
  const writes = [];
  return {
    row,
    writes,
    from(table) {
      assert.equal(table, "races");
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (missingColumn) return { data: null, error: { code: "42703", message: `column races.${COLUMN} does not exist` } };
              if (readError) return { data: null, error: readError };
              return { data: { ...row }, error: null };
            },
          }),
        }),
        update: (patch) => {
          const filters = [];
          const chain = {
            eq: (col, val) => { filters.push(["eq", col, val]); return chain; },
            is: (col, val) => { filters.push(["is", col, val]); return chain; },
            then: (resolve) => {
              writes.push({ patch, filters });
              if (row[COLUMN] === null && row.stages_completed === 0) Object.assign(row, patch);
              resolve({ error: null });
            },
          };
          return chain;
        },
      };
    },
  };
}

const RACE = { id: "race-6912-bind", stages_completed: 0 };
const ENGINE = Object.freeze({ version: ENGINE_VERSION_V4, simulateStage: () => ({}) });
const readOn = async () => "on";
const readStop = async () => "stop";
const readOff = async () => "off";

// ── Flaget ───────────────────────────────────────────────────

test("#6912 flag: kun den eksakte streng 'on' taender", () => {
  assert.equal(BREAKAWAY_HOLD_6912_FLAG_KEY, "breakaway_hold_6912");
  assert.equal(evaluateBreakawayHold6912Flag("on"), true);
  for (const v of ["off", "beta", "stop", true, false, null, undefined, "ON", 1, "true"]) {
    assert.equal(evaluateBreakawayHold6912Flag(v), false, `${JSON.stringify(v)} er slukket`);
  }
});

test("#6912 flag: app_config-opslaget, fail-safe slukket ved fravaer", async () => {
  const on = configStub("on");
  assert.equal(await isBreakawayHold6912Enabled(on), true);
  assert.deepEqual(on.seen, [["app_config", "key", "breakaway_hold_6912"]]);
  assert.equal(await isBreakawayHold6912Enabled(configStub(undefined)), false, "raekken mangler");
  assert.equal(await isBreakawayHold6912Enabled(configStub("beta")), false);
});

test("#6912 flag: staar i flag-kataloget", () => {
  assert.equal(isStageFlagKey("breakaway_hold_6912"), true);
  assert.equal(findStageFlag("breakaway_hold_6912").area, "race-engine");
});

test("#6912 resolveRaceEngineV4: slukket = samme motor-objekt, fejl = slukket, taendt = markering", async () => {
  const engine = { version: ENGINE_VERSION_V4, simulateStage: () => ({}) };
  const base = {
    supabase: {}, race: RACE_6912, checkV4Enabled: async () => true, loadEngine: async () => engine, loadOrders: async () => [],
    checkFormPeaksEnabled: async () => true, checkDayForm6649Enabled: async () => false, checkQueenStageGap7236Enabled: async () => false,
    checkStagePlanDroppedFront7635Enabled: async () => false, checkDescentRegroupCap7644Enabled: async () => false, checkSplitAttackCause7640Enabled: async () => false,
    checkLetGoOrder7557Enabled: async () => false, checkDayWords7725Enabled: async () => false, checkIttNoDayRoll7726Enabled: async () => false,
    checkTeamChase7730Enabled: async () => false, checkTimeLimitFatigue7715Enabled: async () => false, checkJerseyHunt7855Enabled: async () => false, checkHillySelection8799Enabled: async () => false,
  };
  const off = await resolveRaceEngineV4({ ...base, checkBreakawayHold6912Enabled: async () => false });
  assert.equal(off.v4Engine, engine, "slukket: intet wrapper-lag, ingen markering");
  const failed = await resolveRaceEngineV4({ ...base, checkBreakawayHold6912Enabled: async () => { throw new Error("db"); } });
  assert.equal(failed.v4Engine, engine, "fejl i opslaget = slukket, motoren koerer stadig");
  const on = await resolveRaceEngineV4({ ...base, checkBreakawayHold6912Enabled: async () => true });
  assert.equal(on.v4Engine.breakawayHold6912, true);
  assert.equal("breakawayHold6912" in engine, false, "den indlaeste motor muteres aldrig");
  const all = await resolveRaceEngineV4({ ...base, checkLetGoOrder7557Enabled: async () => true, checkJerseyHunt7855Enabled: async () => true, checkBreakawayHold6912Enabled: async () => true });
  assert.equal(all.v4Engine.letGoOrder7557, true, "de andre kontakter bevares");
  assert.equal(all.v4Engine.jerseyHunt7855, true);
  assert.equal(all.v4Engine.breakawayHold6912, true);
});

test("#6912 v4BreakawayHold6912Arg: kun markering OG s5_profiles_v3 eller nyere", () => {
  const on = { breakawayHold6912: true };
  assert.deepEqual(v4BreakawayHold6912Arg(on, "s5_profiles_v3"), { breakawayHold6912: true });
  for (const rev of ["legacy", "orders_gc_v1", "s5_profiles_v1", "s5_profiles_v2", undefined, null]) {
    assert.deepEqual(v4BreakawayHold6912Arg(on, rev), {}, `revision ${rev}`);
  }
  assert.deepEqual(v4BreakawayHold6912Arg({}, "s5_profiles_v3"), {});
  assert.deepEqual(v4BreakawayHold6912Arg({ breakawayHold6912: "on" }, "s5_profiles_v3"), {}, "kun boolean true");
  assert.deepEqual(v4BreakawayHold6912Arg(null, "s5_profiles_v3"), {});
});

// ── Startstemplet ──────────────────────────────────────────────

test("#6912 stempel: et nyt loeb stemples ved foerste etape og faar reglen", async () => {
  const db = racesStub();
  const bound = await bindBreakawayHold6912({ supabase: db, race: RACE, v4Engine: { ...ENGINE, breakawayHold6912: true }, rulesRevision: "s5_profiles_v3", firstStageClaim: true, readStage: readOn });
  assert.equal(bound.breakawayHold6912, true);
  assert.equal(db.row[COLUMN], true);
  assert.equal(db.writes.length, 1);
});

test("#6912 stempel: taendt midt i et etapeloeb = gamle regler, intet skrives", async () => {
  const db = racesStub({ stagesCompleted: 2 });
  const bound = await bindBreakawayHold6912({ supabase: db, race: { ...RACE, stages_completed: 2 }, v4Engine: { ...ENGINE, breakawayHold6912: true }, rulesRevision: "s5_profiles_v3", firstStageClaim: true, readStage: readOn });
  assert.equal("breakawayHold6912" in bound, false);
  assert.equal(db.writes.length, 0);
  const notFirst = await bindBreakawayHold6912({ supabase: racesStub(), race: RACE, v4Engine: { ...ENGINE, breakawayHold6912: true }, rulesRevision: "s5_profiles_v3", firstStageClaim: false, readStage: readOn });
  assert.equal("breakawayHold6912" in notFirst, false, "kun foerste claim stempler");
});

test("#6912 stempel: et stemplet loeb koerer faerdigt med reglen, ogsaa slukket; 'stop' er noedstoppet", async () => {
  const kept = await bindBreakawayHold6912({ supabase: racesStub({ stamp: true, stagesCompleted: 1 }), race: RACE, v4Engine: ENGINE, rulesRevision: "s5_profiles_v3", firstStageClaim: false, readStage: readOff });
  assert.equal(kept.breakawayHold6912, true, "slukket kontakt fjerner ikke reglen fra et stemplet loeb");
  const lookupFails = await bindBreakawayHold6912({ supabase: racesStub({ stamp: true, stagesCompleted: 1 }), race: RACE, v4Engine: ENGINE, rulesRevision: "s5_profiles_v3", firstStageClaim: false, readStage: async () => { throw new Error("db"); } });
  assert.equal(lookupFails.breakawayHold6912, true, "en opslagsfejl aendrer aldrig et loeb i gang");
  const stopped = await bindBreakawayHold6912({ supabase: racesStub({ stamp: true, stagesCompleted: 1 }), race: RACE, v4Engine: ENGINE, rulesRevision: "s5_profiles_v3", firstStageClaim: false, readStage: readStop });
  assert.equal(stopped, ENGINE, "noedstop: motoren uden reglen");
});

test("#6912 stempel: kanter (aeldre revision, manglende kolonne, DB-fejl, dryRun, ingen motor)", async () => {
  const v2 = await bindBreakawayHold6912({ supabase: { from: () => { throw new Error("intet DB-kald under v2"); } }, race: RACE, v4Engine: { ...ENGINE, breakawayHold6912: true }, rulesRevision: "s5_profiles_v2", firstStageClaim: true });
  assert.equal("breakawayHold6912" in v2, false);
  const missing = await bindBreakawayHold6912({ supabase: racesStub({ missingColumn: true }), race: RACE, v4Engine: { ...ENGINE, breakawayHold6912: true }, rulesRevision: "s5_profiles_v3", firstStageClaim: true });
  assert.equal("breakawayHold6912" in missing, false, "migrationen ikke applied = ikke stemplet");
  const missingOff = await bindBreakawayHold6912({ supabase: racesStub({ missingColumn: true }), race: RACE, v4Engine: ENGINE, rulesRevision: "s5_profiles_v3", firstStageClaim: true });
  assert.equal(missingOff, ENGINE);
  await assert.rejects(() => bindBreakawayHold6912({ supabase: racesStub({ readError: { code: "57014", message: "timeout" } }), race: RACE, v4Engine: ENGINE, rulesRevision: "s5_profiles_v3", firstStageClaim: true }), /breakaway_hold_6912/);
  const db = racesStub();
  const dry = await bindBreakawayHold6912({ supabase: db, race: RACE, v4Engine: { ...ENGINE, breakawayHold6912: true }, rulesRevision: "s5_profiles_v3", firstStageClaim: true, dryRun: true });
  assert.equal(dry.breakawayHold6912, true);
  assert.equal(db.writes.length, 0, "dryRun skriver aldrig");
  assert.equal(await bindBreakawayHold6912({ supabase: db, race: RACE, v4Engine: null, rulesRevision: "s5_profiles_v3", firstStageClaim: true }), null);
  const offUnstamped = await bindBreakawayHold6912({ supabase: db, race: RACE, v4Engine: ENGINE, rulesRevision: "s5_profiles_v3", firstStageClaim: true });
  assert.equal(offUnstamped, ENGINE, "slukket og ikke stemplet: samme objekt, intet skrives");
  assert.equal(db.writes.length, 0);
});

// ── Slukket = bit-identisk med merge-basen ─────────────────────

test("#6912 slukket: den frosne fixture er fra merge-basen og daekker praecis scenarierne", () => {
  assert.match(FROZEN.sourceCommit, /^[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(FROZEN).filter((k) => k !== "sourceCommit" && k !== "note"), OFF_DIGEST_CASES_6912.map((c) => c.key));
});

test("#6912 slukket: checksum, motor-argumenter, output, tidslinje og resultat er bit-identiske med merge-basen, baade udeladt og false", async () => {
  for (const marks of [{}, { breakawayHold6912: false }]) {
    const now = await computeOffDigests6912(marks);
    for (const c of OFF_DIGEST_CASES_6912) assert.deepEqual(now[c.key], FROZEN[c.key], `${c.key} ${JSON.stringify(marks)}`);
  }
});

// ── Taendt ─────────────────────────────────────────────────────

const ON = { ...SIDE_FLAGS_6912, breakawayHold6912: true };

test("#6912 taendt: bjergetaperne flytter, flad og kuperet er uaendrede, og genafspilningen genskaber etapen", async () => {
  const engine = await loadRaceEngineV4();
  const on = wholeRace6912({ ...engine, ...ON }, "s5_profiles_v3");
  const digests = await digests6912(on);
  const frozen = FROZEN["wholeRace:s5_profiles_v3:sideFlags"];
  assert.equal(digests.timelineSha256[0], frozen.timelineSha256[0], "flad: reglerne gaelder ikke");
  assert.ok([1, 2].some((i) => digests.timelineSha256[i] !== frozen.timelineSha256[i]), "bjerg: mindst én etape flytter");
  assert.ok(digests.inputChecksums.every((h, i) => h !== frozen.inputChecksums[i]), "kontakten staar i run-identiteten paa hver etape");
  const rows = await buildSnapshotRows({ raceId: RACE_6912.id, recorder: on.recorder });
  for (const row of rows) {
    const replay = await replayEngineInput(decodeSnapshot(row));
    assert.equal(replay.outputSha256, row.output_sha256, `etape ${row.stage_number}`);
  }
  const stage = await digests6912(stageByStage6912({ ...engine, ...ON }, "s5_profiles_v3", 2));
  assert.notDeepEqual(stage.outputSha256, FROZEN["stageByStage:s5_profiles_v3:stage3"].outputSha256, "etape for etape: samme ledning");
});

test("#6912 taendt: under s5_profiles_v2 goer kontakten intet", async () => {
  const engine = await loadRaceEngineV4();
  assert.deepEqual(await digests6912(wholeRace6912({ ...engine, breakawayHold6912: true }, "s5_profiles_v2")), FROZEN["wholeRace:s5_profiles_v2"]);
});

// ── Managerens eget valg ───────────────────────────────────────

const ROWS = [{ team_id: "A", stage_number: 1, breakaway_stance: "neutral", riders: [] }, { team_id: "B", stage_number: 1, breakaway_stance: "chase", riders: [] }];
const choiceDb = (result) => {
  const reads = [];
  return { reads, from: (table) => ({ select: (columns) => ({ eq: async (column, value) => { reads.push([table, columns, column, value]); if (result instanceof Error) throw result; return result; } }) }) };
};

test("#6912 eget valg: hentes kun for et loeb med reglerne, ellers samme liste og intet opslag", async () => {
  const db = choiceDb({ data: [], error: null });
  for (const v4Engine of [ENGINE, null, { ...ENGINE, breakawayHold6912: false }]) assert.equal(await withStanceChoice6912({ supabase: db, race: RACE, v4Engine, teamOrderRows: ROWS }), ROWS);
  assert.equal(await withStanceChoice6912({ supabase: db, race: RACE, v4Engine: { ...ENGINE, breakawayHold6912: true }, teamOrderRows: [] }).then((r) => r.length), 0);
  assert.equal(db.reads.length, 0);
});

test("#6912 eget valg: kun et rigtigt svar laegges paa; mangler kolonnen eller fejler opslaget, staar ordrerne som de er", async () => {
  const v4Engine = { ...ENGINE, breakawayHold6912: true };
  const db = choiceDb({ data: [{ team_id: "A", stage_number: 1, stance_chosen_by_manager: true }, { team_id: "B", stage_number: 1, stance_chosen_by_manager: null }], error: null });
  assert.deepEqual(await withStanceChoice6912({ supabase: db, race: RACE, v4Engine, teamOrderRows: ROWS }), [{ ...ROWS[0], stance_chosen_by_manager: true }, ROWS[1]]);
  assert.deepEqual(db.reads[0].slice(2), ["race_id", RACE.id]);
  const log = console.error;
  console.error = () => {};
  try {
    for (const failure of [{ data: null, error: { code: "42703", message: "column does not exist" } }, new Error("net")]) {
      assert.equal(await withStanceChoice6912({ supabase: choiceDb(failure), race: RACE, v4Engine, teamOrderRows: ROWS }), ROWS);
    }
  } finally { console.error = log; }
});
