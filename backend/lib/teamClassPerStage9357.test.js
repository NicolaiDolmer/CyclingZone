// #9357: det samlede holdklassement i et etapeloeb efter UCI 2.6.016: paa hver etape taeller
// holdets tre bedste tider paa netop den etape, og etapernes summer laegges sammen.
// Proeverne er skrevet foer koden og daekker byggeopgavens liste: forskellige ryttere taeller paa
// forskellige etaper, en udgaaet rytters koerte etaper taeller, hold under tre ryger ud,
// bonussekunder taeller ikke, alle trin ved lige tid (#5952), hele loebet = etape for etape,
// uden stempel og i endagsloeb er output uaendret, og et loeb i gang skifter aldrig regel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  accumulateStageRows,
  dailyTeamPlacesFromStageRows,
  filterCompletedEntrants,
  rankByCumTimeAsc,
  teamClassification,
  teamClassificationTime,
  teamGeneralClassification,
} from "./raceClassifications.js";
import { buildRaceResults, buildStageRowsAccumulated } from "./raceRunner.js";
import { ABILITY_KEYS } from "./raceSimulator.js";
import { DEMAND_VECTORS } from "./raceStageProfileGenerator.js";
import { ENGINE_VERSION_V4 } from "./raceEngineV4Bridge.js";
import {
  TEAM_CLASS_PER_STAGE_9357_FLAG_KEY,
  isTeamClassPerStage9357Enabled,
  resolveTeamClassPerStage9357,
} from "./teamClassPerStage9357Flag.js";
import { findStageFlag, isStageFlagKey } from "./stageFlagCatalog.js";
import { FRESH_FLAG_KEYS } from "./featureStage.js";

const COLUMN = "team_class_per_stage_9357";

const row = (stage, rider, rank, gap = "+0:00", bonus = null) => ({
  stage_number: stage, result_type: "stage", rider_id: rider, team_id: rider[0].toUpperCase(), rank, finish_time: gap, bonus_seconds: bonus,
});

/** Den gamle regel, som raceRunner kalder den: de tre bedste SAMLEDE tider blandt dem der koerte alt. */
function oldRule(stageRows, revision = "official_times_v3") {
  const acc = accumulateStageRows({ stageRows });
  const riders = [...new Map(stageRows.map((r) => [r.rider_id, { rider_id: r.rider_id, team_id: r.team_id }])).values()];
  const classified = filterCompletedEntrants(riders, acc.stagesByRider, acc.stageNumbers);
  const gc = rankByCumTimeAsc(classified, acc.cumTime, acc.posSum);
  return teamClassification(classified, teamClassificationTime(acc, revision), {
    mode: "overall", placeByRider: new Map(gc.map((g) => [g.rider_id, g.rank])), dailyPlacesByTeam: dailyTeamPlacesFromStageRows(stageRows),
  });
}

/** GC'en som raceRunner regner den (kun ryttere der har koert alle etaper). */
function gcOf(stageRows) {
  const acc = accumulateStageRows({ stageRows });
  const riders = [...new Map(stageRows.map((r) => [r.rider_id, { rider_id: r.rider_id, team_id: r.team_id }])).values()];
  return rankByCumTimeAsc(filterCompletedEntrants(riders, acc.stagesByRider, acc.stageNumbers), acc.cumTime, acc.posSum);
}

const newRule = (stageRows) => teamGeneralClassification({ stageRows, gc: gcOf(stageRows) });

// ── Reglen ───────────────────────────────────────────────────────────────────

test("#9357: forskellige ryttere taeller paa forskellige etaper, og vinderen skifter i forhold til den gamle regel", () => {
  const stageRows = [
    // Etape 1: A's a1-a3 foran, a4 taber 5 min. B samlet 10 s efter.
    row(1, "a1", 1), row(1, "a2", 2), row(1, "a3", 3), row(1, "a4", 8, "+5:00"),
    row(1, "b1", 4, "+0:10"), row(1, "b2", 5, "+0:10"), row(1, "b3", 6, "+0:10"), row(1, "b4", 7, "+0:10"),
    // Etape 2: nu er det a1 der taber 5 min, og a2-a4 der er foran.
    row(2, "a2", 1), row(2, "a3", 2), row(2, "a4", 3), row(2, "a1", 8, "+5:00"),
    row(2, "b1", 4, "+0:10"), row(2, "b2", 5, "+0:10"), row(2, "b3", 6, "+0:10"), row(2, "b4", 7, "+0:10"),
  ];
  // Gammel regel: A's tre bedste samlede tider er 0 + 0 + 300 = 300 mod B's 3 x 20 = 60.
  assert.deepEqual(oldRule(stageRows).map((t) => [t.team_id, t.time]), [["B", 60], ["A", 300]]);
  // Ny regel: A har 0 paa hver etape (tre forskellige ryttere), B har 30 + 30.
  assert.deepEqual(newRule(stageRows), [{ team_id: "A", time: 0, rank: 1 }, { team_id: "B", time: 60, rank: 2 }]);
});

test("#9357: en udgaaet rytters koerte etaper taeller med i holdets tid", () => {
  const stageRows = [
    // Etape 1: a4 er blandt A's tre bedste, og udgaar derefter.
    row(1, "a1", 1), row(1, "a2", 2), row(1, "a4", 3), row(1, "a3", 8, "+2:00"),
    row(1, "b1", 4, "+0:20"), row(1, "b2", 5, "+0:20"), row(1, "b3", 6, "+0:20"),
    // Etape 2: A har praecis tre tilbage.
    row(2, "a1", 4, "+0:10"), row(2, "a2", 5, "+0:10"), row(2, "a3", 6, "+0:10"),
    row(2, "b1", 1), row(2, "b2", 2), row(2, "b3", 3),
  ];
  // A: etape 1 = 0 (a1, a2, a4), etape 2 = 30. B: 60 + 0.
  assert.deepEqual(newRule(stageRows).map((t) => [t.team_id, t.time]), [["A", 30], ["B", 60]]);
  // Den gamle regel taber a4's etape 1 og tvinger a3's 2:00 ind i summen.
  assert.deepEqual(oldRule(stageRows).map((t) => [t.team_id, t.time]), [["B", 60], ["A", 150]]);
});

test("#9357: et hold med under tre ryttere paa en etape rangeres ikke, heller ikke paa senere etaper", () => {
  const stageRows = [
    row(1, "a1", 1), row(1, "a2", 2), row(1, "a3", 3),
    row(1, "b1", 4, "+1:00"), row(1, "b2", 5, "+1:00"), row(1, "b3", 6, "+1:00"),
    // Etape 2: A er nede paa to ryttere.
    row(2, "a1", 1), row(2, "a2", 2),
    row(2, "b1", 3, "+1:00"), row(2, "b2", 4, "+1:00"), row(2, "b3", 5, "+1:00"),
  ];
  assert.deepEqual(newRule(stageRows), [{ team_id: "B", time: 360, rank: 1 }]);
  // Efter etape 1 alene staar A stadig foerst.
  assert.deepEqual(newRule(stageRows.filter((r) => r.stage_number === 1)).map((t) => t.team_id), ["A", "B"]);
});

test("#9357: bonussekunder paavirker ikke holdets tid, uanset loebets revision", () => {
  const base = [
    row(1, "a1", 1), row(1, "a2", 2, "+0:05"), row(1, "a3", 3, "+0:05"),
    row(1, "b1", 4, "+0:03"), row(1, "b2", 5, "+0:03"), row(1, "b3", 6, "+0:03"),
  ];
  const withBonus = base.map((r) => (r.rider_id === "a1" ? { ...r, bonus_seconds: 10 } : { ...r, bonus_seconds: 0 }));
  assert.deepEqual(newRule(withBonus), newRule(base));
  assert.deepEqual(newRule(withBonus).map((t) => [t.team_id, t.time]), [["B", 9], ["A", 10]]);
});

test("#9357: lige tid afgoeres som i dag (#5952): dagssejre, saa andenpladser, saa bedste rytter i GC, saa team_id", () => {
  // Trin 1: flest 1.-pladser i etapernes holdklassement. A vinder etape 1 og 2 med 1 s, B vinder etape 3 med 2 s.
  const dayWins = [
    row(1, "a1", 1), row(1, "a2", 2), row(1, "a3", 3), row(1, "b1", 4, "+0:01"), row(1, "b2", 5), row(1, "b3", 6),
    row(2, "a1", 1), row(2, "a2", 2), row(2, "a3", 3), row(2, "b1", 4, "+0:01"), row(2, "b2", 5), row(2, "b3", 6),
    row(3, "b1", 1), row(3, "b2", 2), row(3, "b3", 3), row(3, "a1", 4, "+0:02"), row(3, "a2", 5), row(3, "a3", 6),
  ];
  assert.deepEqual(newRule(dayWins), [{ team_id: "A", time: 2, rank: 1 }, { team_id: "B", time: 2, rank: 2 }]);

  // Trin 2: lige mange 1.-pladser, saa flest 2.-pladser. Tre hold, alle med samme samlede tid.
  // Etape 1: C, D, E. Etape 2: D, C, E. Etape 3: E, D, C. -> D har en sejr og to andenpladser.
  // Alle koerer i samme tid, saa etapens holdresultat afgoeres af placeringerne (rækkefoelgen i `order`).
  const mk = (stage, order) => order.flatMap((t, i) => [1, 2, 3].map((n) => row(stage, `${t}${n}`, i * 3 + n)));
  const seconds = [...mk(1, ["c", "d", "e"]), ...mk(2, ["d", "c", "e"]), ...mk(3, ["e", "d", "c"])];
  const ranked = newRule(seconds);
  assert.deepEqual(ranked.map((t) => t.time), [0, 0, 0]);
  assert.deepEqual(ranked.map((t) => t.team_id), ["D", "C", "E"]);

  // Trin 3: helt ens dagsplaceringer -> holdets bedste rytter i det samlede klassement.
  const sameDays = [
    row(1, "a1", 2), row(1, "a2", 3), row(1, "a3", 6), row(1, "b1", 1), row(1, "b2", 4), row(1, "b3", 5),
    row(2, "b1", 2), row(2, "b2", 3), row(2, "b3", 6), row(2, "a1", 1), row(2, "a2", 4), row(2, "a3", 5),
  ];
  // Etape 1: lige tid, A's placeringssum 11 mod B's 10 -> B vinder dagen. Etape 2 omvendt. GC: a1 og b1 har
  // begge placeringssum 3; rider_id afgoer -> a1 er nr. 1, saa A er foran.
  assert.equal(gcOf(sameDays)[0].rider_id, "a1");
  assert.deepEqual(newRule(sameDays).map((t) => t.team_id), ["A", "B"]);
  // Uden GC-placeringer er team_id den sidste, deterministiske udvej.
  assert.deepEqual(teamGeneralClassification({ stageRows: sameDays }).map((t) => t.team_id), ["A", "B"]);
  const swapped = sameDays.map((r) => ({ ...r, team_id: r.team_id === "A" ? "Z" : r.team_id }));
  assert.deepEqual(teamGeneralClassification({ stageRows: swapped }).map((t) => t.team_id), ["B", "Z"]);
});

test("#9357: tomt input, raekker uden hold og uparsebare tider kaster aldrig", () => {
  assert.deepEqual(teamGeneralClassification({ stageRows: [] }), []);
  assert.deepEqual(teamGeneralClassification({}), []);
  const rows = [
    { ...row(1, "a1", 1), team_id: null }, row(1, "b1", 2, null), row(1, "b2", 3, "DNF"), row(1, "b3", 4),
  ];
  assert.deepEqual(teamGeneralClassification({ stageRows: rows }), [{ team_id: "B", time: 0, rank: 1 }]);
});

test("#9357: dagens hold pr. etape (dailyTeamPlacesFromStageRows) er uaendret", () => {
  const stageRows = [
    row(1, "a1", 1), row(1, "a2", 2), row(1, "a3", 3), row(1, "b1", 4), row(1, "b2", 5), row(1, "b3", 6),
    row(2, "a1", 4, "+0:10"), row(2, "a2", 5, "+0:10"), row(2, "a3", 6, "+0:10"), row(2, "b1", 1), row(2, "b2", 2), row(2, "b3", 3),
  ];
  const counts = dailyTeamPlacesFromStageRows(stageRows);
  assert.deepEqual(counts.get("A"), [1, 1]);
  assert.deepEqual(counts.get("B"), [1, 1]);
});

// ── raceRunner: de fire kald for etapeloeb ──────────────────────────────────

const abil = (seed) => Object.fromEntries(ABILITY_KEYS.map((k, i) => [k, 35 + ((seed * 13 + i * 7) % 55)]));
const ENTRANTS = Array.from({ length: 12 }, (_, i) => ({
  rider_id: `r${String(i).padStart(2, "0")}`, team_id: i < 6 ? "A" : "B", team_name: i < 6 ? "Team A" : "Team B",
  rider_name: `Rider ${i}`, is_u25: false, abilities: abil(i), fatigue: 0,
}));
const STAGE_RACE = { id: "race-9357", race_type: "stage_race", race_class: "ProSeries", season_id: "s1", stages: 3 };
const mkStage = (n) => ({
  stage_number: n, profile_type: "flat", finale_type: "bunch_sprint", demand_vector: DEMAND_VECTORS.flat, distance_km: 180,
  climbs: [], sprints: [], race_id: STAGE_RACE.id, id: `sp-${n}`,
});
const STAGES = [mkStage(1), mkStage(2), mkStage(3)];

// Tider pr. etape og rytter (sekunder efter etapevinderen). Hold A: r00-r05, hold B: r06-r11.
// A's tre bedste skifter fra etape til etape, og hver A-rytter har en daarlig dag; B koerer jaevnt.
const GAPS = {
  1: { r00: 0, r01: 0, r02: 0, r03: 240, r04: 240, r05: 240 },
  2: { r03: 0, r04: 0, r05: 0, r00: 240, r01: 240, r02: 240 },
  3: { r00: 0, r03: 0, r01: 5, r02: 300, r04: 300, r05: 300 },
};
const gapFor = (stageNumber, riderId) => GAPS[stageNumber][riderId] ?? 20;
const spyEngine = {
  version: ENGINE_VERSION_V4,
  simulateStage: (args) => ({
    ranked: [...args.entrants]
      .map((e) => ({ rider_id: e.rider_id, team_id: e.team_id, stageGap: gapFor(args.stageNumber, e.rider_id), components: {} }))
      .sort((a, b) => a.stageGap - b.stageGap || a.rider_id.localeCompare(b.rider_id))
      .map((r, i) => ({ ...r, rank: i + 1 })),
    incidents: [], passages: null, timeline: null,
  }),
};
const teamRowsOf = (rows) => rows
  .filter((r) => r.result_type === "team" || r.result_type === "team_day")
  .map((r) => `${r.stage_number}:${r.result_type}:${r.rank}:${r.team_id}`)
  .sort();
const wholeRace = (extra = {}) => buildRaceResults({
  race: STAGE_RACE, stages: STAGES, entrants: ENTRANTS, pointsLookup: {}, v3: true, v4Engine: spyEngine, rulesRevision: "official_times_v3", ...extra,
});
function stageByStage(extra = {}) {
  const all = [];
  let prior = [];
  for (let stageIndex = 0; stageIndex < STAGES.length; stageIndex += 1) {
    const { resultRows } = buildStageRowsAccumulated({
      race: STAGE_RACE, stagesSorted: STAGES, stageIndex, entrants: ENTRANTS, pointsLookup: {}, priorStageRows: prior, v3: true,
      v4Engine: spyEngine, rulesRevision: "official_times_v3", ...extra,
    });
    all.push(...resultRows);
    prior = [...prior, ...resultRows.filter((r) => r.result_type === "stage")];
  }
  return all;
}

test("#9357 raceRunner: med stemplet vinder holdet med de tre bedste pr. etape; uden stemplet er output uaendret", () => {
  const off = wholeRace();
  const explicitOff = wholeRace({ teamClassPerStage: false });
  const on = wholeRace({ teamClassPerStage: true });
  assert.deepEqual(explicitOff.resultRows, off.resultRows, "slukket = bit-identisk med i dag");
  const winner = (rows) => rows.filter((r) => r.result_type === "team").sort((a, b) => a.rank - b.rank)[0]?.team_id;
  // Gammel regel: A's bedste samlede tider er r00 240, r03 240, r01 245 = 725 mod B's 3 x 60 = 180.
  assert.equal(winner(off.resultRows), "B");
  // Ny regel: A har 0 + 0 + 5 = 5 mod B's 180.
  assert.equal(winner(on.resultRows), "A");
  // Kun holdklassementets raekker flytter sig; alle andre raekker er uaendrede.
  const notTeam = (rows) => rows.filter((r) => r.result_type !== "team" && r.result_type !== "team_day");
  assert.deepEqual(notTeam(on.resultRows), notTeam(off.resultRows));
});

test("#9357 raceRunner: hele loebet paa én gang og etape for etape giver samme holdklassement, efter hver etape", () => {
  for (const teamClassPerStage of [true, false]) {
    const whole = teamRowsOf(wholeRace({ teamClassPerStage }).resultRows);
    const staged = teamRowsOf(stageByStage({ teamClassPerStage }));
    assert.ok(whole.length >= 6, "to hold paa tre etaper");
    assert.deepEqual(staged, whole, `teamClassPerStage=${teamClassPerStage}`);
  }
});

test("#9357 raceRunner: endagsloeb er uaendret, ogsaa hvis stemplet skulle vaere sat", () => {
  const oneDay = { id: "race-9357-oneday", race_type: "single", race_class: "ProSeries", season_id: "s1", stages: 1 };
  const args = { race: oneDay, stages: [mkStage(1)], entrants: ENTRANTS, pointsLookup: {}, v3: true, v4Engine: spyEngine, rulesRevision: "official_times_v3" };
  const off = buildRaceResults(args);
  const on = buildRaceResults({ ...args, teamClassPerStage: true });
  assert.ok(off.resultRows.some((r) => r.result_type === "team"));
  assert.deepEqual(on.resultRows, off.resultRows);
});

// ── Kontakten og startstemplet ──────────────────────────────────────────────

function configStub(value) {
  return {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: value === undefined ? null : { value }, error: null }) }) }) }),
  };
}

/** Et races-bord i hukommelsen: stemplet, stages_completed og hvad der blev skrevet. */
function racesStub({ stamp = null, stagesCompleted = 0, missingColumn = false, readError = null } = {}) {
  const record = { [COLUMN]: stamp, stages_completed: stagesCompleted };
  const writes = [];
  let reads = 0;
  return {
    record,
    writes,
    get reads() { return reads; },
    from(table) {
      assert.equal(table, "races");
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              reads += 1;
              if (missingColumn) return { data: null, error: { code: "42703", message: `column races.${COLUMN} does not exist` } };
              if (readError) return { data: null, error: readError };
              return { data: { ...record }, error: null };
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
              if (record[COLUMN] === null && record.stages_completed === 0) Object.assign(record, patch);
              resolve({ error: null });
            },
          };
          return chain;
        },
      };
    },
  };
}

const RACE = { id: "race-9357-bind", race_type: "stage_race", stages_completed: 0 };
const on = async () => true;
const off = async () => false;
const readOn = async () => "on";
const readStop = async () => "stop";

test("#9357 kontakt: noeglen, kataloget og frisk laesning; kun 'on' taender", async () => {
  assert.equal(TEAM_CLASS_PER_STAGE_9357_FLAG_KEY, COLUMN);
  assert.equal(await isTeamClassPerStage9357Enabled(configStub("on")), true);
  for (const v of [undefined, "off", "beta", "stop", true]) assert.equal(await isTeamClassPerStage9357Enabled(configStub(v)), false, String(v));
  assert.equal(isStageFlagKey(COLUMN), true);
  assert.equal(findStageFlag(COLUMN).area, "race-engine");
  assert.equal(FRESH_FLAG_KEYS.has(COLUMN), true, "aendrer loebsresultater: laeses friskt");
});

test("#9357 migrationen: kolonnen og app_config 'off', additiv og idempotent", () => {
  const sql = readFileSync(new URL("../../database/2026-12-16-9357-team-class-per-stage.sql", import.meta.url), "utf8");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS team_class_per_stage_9357 boolean/);
  assert.match(sql, /'team_class_per_stage_9357',\s*'"off"'::jsonb/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.doesNotMatch(sql, /\bDROP\b|\bDELETE\b|\bUPDATE\b|\bTRUNCATE\b/i);
});

test("#9357 stempel: taendt kontakt stempler et ikke-startet etapeloeb ved foerste etape", async () => {
  const db = racesStub();
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: true, checkEnabled: on }), true);
  assert.equal(db.record[COLUMN], true);
  assert.equal(db.writes.length, 1);
  assert.deepEqual(db.writes[0].filters, [["eq", "id", RACE.id], ["is", COLUMN, null], ["eq", "stages_completed", 0]]);
});

test("#9357 stempel: slukket kontakt stempler intet, og loebet koerer paa den gamle regel", async () => {
  const db = racesStub();
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: true, checkEnabled: off }), false);
  assert.equal(db.writes.length, 0);
  // Opslagsfejl paa kontakten = slukket; aldrig taendt ved en fejl.
  const failing = async () => { throw new Error("app_config nede"); };
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: true, checkEnabled: failing }), false);
  assert.equal(db.writes.length, 0);
});

test("#9357 stempel: et loeb i gang skifter aldrig regel, selv om kontakten taendes midt i loebet", async () => {
  // Etape 2 og frem: ikke foerste etape -> intet stempel, gammel regel.
  const later = racesStub({ stagesCompleted: 1 });
  assert.equal(await resolveTeamClassPerStage9357({ supabase: later, race: { ...RACE, stages_completed: 1 }, firstStageClaim: false, checkEnabled: on }), false);
  assert.equal(later.writes.length, 0);
  // Selv et fejlagtigt "foerste etape"-signal kan ikke stemple et startet loeb (DB'ens stages_completed afgoer).
  const started = racesStub({ stagesCompleted: 2 });
  assert.equal(await resolveTeamClassPerStage9357({ supabase: started, race: RACE, firstStageClaim: true, checkEnabled: on }), false);
  assert.equal(started.writes.length, 0);
  assert.equal(started.record[COLUMN], null);
});

test("#9357 stempel: et stemplet loeb koerer faerdigt paa den nye regel, ogsaa naar kontakten er slukket", async () => {
  const db = racesStub({ stamp: true, stagesCompleted: 3 });
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: false, checkEnabled: off, readStage: async () => "off" }), true);
  // Genkoersel af etape 1 efter stemplet (retry): stadig ny regel, ingen ny skrivning.
  const retry = racesStub({ stamp: true, stagesCompleted: 0 });
  assert.equal(await resolveTeamClassPerStage9357({ supabase: retry, race: RACE, firstStageClaim: true, checkEnabled: off, readStage: async () => "off" }), true);
  assert.equal(retry.writes.length, 0);
  // Opslagsfejl paa noedstoppet maa aldrig aendre et loeb i gang.
  const failingStage = async () => { throw new Error("nede"); };
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: false, checkEnabled: off, readStage: failingStage }), true);
});

test("#9357 stempel: 'stop' er ejerens noedstop for stemplede loeb", async () => {
  const db = racesStub({ stamp: true, stagesCompleted: 2 });
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: false, checkEnabled: off, readStage: readStop }), false);
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: false, checkEnabled: off, readStage: readOn }), true);
});

test("#9357 stempel: manglende kolonne (migrationen er ikke koert) giver den gamle regel og ingen skrivning", async () => {
  const db = racesStub({ missingColumn: true });
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: true, checkEnabled: on }), false);
  assert.equal(db.writes.length, 0);
});

test("#9357 stempel: andre DB-fejl kaster, saa etapen venter i stedet for at koere paa den forkerte regel", async () => {
  const db = racesStub({ readError: { code: "57014", message: "statement timeout" } });
  await assert.rejects(resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: false, checkEnabled: on }), /team_class_per_stage_9357/);
});

test("#9357 stempel: endagsloeb laeser og stempler intet", async () => {
  const db = racesStub();
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: { ...RACE, race_type: "single" }, firstStageClaim: true, checkEnabled: on }), false);
  assert.equal(db.reads, 0);
  assert.equal(db.writes.length, 0);
});

test("#9357 stempel: dryRun skriver aldrig, men viser den regel loebet ville faa", async () => {
  const db = racesStub();
  assert.equal(await resolveTeamClassPerStage9357({ supabase: db, race: RACE, firstStageClaim: true, dryRun: true, checkEnabled: on }), true);
  assert.equal(db.writes.length, 0);
  assert.equal(db.record[COLUMN], null);
});
