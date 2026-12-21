import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildRaceResults,
  buildStageRowsAccumulated,
  loadEntrantsForRace,
  simulateRace,
  simulateStageByIndex,
  deriveIsU25FromBirthdate,
  restDaysBeforeEachStage,
} from "./raceRunner.js";
import { isRaceEngineV2Enabled, isRaceEngineV3ScoringEnabled } from "./raceEngineFlag.js";
import { PRIZE_PER_POINT } from "./economyConstants.js";
import { ABILITY_KEYS, stableSeed } from "./raceSimulator.js";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { DEMAND_VECTORS } from "./raceStageProfileGenerator.js";
import { ageForSeason } from "./riderSeasonAge.js";

const ALLOWED_RESULT_TYPES = new Set([
  "stage", "gc", "points", "mountain", "young", "team",
  "leader", "mountain_day", "points_day", "young_day", "team_day",
]);

function abil(overrides = {}) {
  const a = {};
  for (const k of ABILITY_KEYS) a[k] = 50;
  return Object.assign(a, overrides);
}
function entrant(id, team_id, overrides = {}, is_u25 = false) {
  return { rider_id: id, team_id, rider_name: id, is_u25, abilities: abil(overrides) };
}

// 8 ryttere på 2 hold; én udtalt klatrer, én udtalt sprinter, 2 U25.
const ENTRANTS = [
  entrant("climber", "A", { climbing: 96, endurance: 92, recovery: 84, punch: 72 }, true),
  entrant("sprinter", "A", { sprint: 96, acceleration: 92, positioning: 88 }, false),
  entrant("a3", "A", { endurance: 60, climbing: 55 }, false),
  entrant("a4", "A", { sprint: 60, positioning: 58 }, false),
  entrant("b1", "B", { climbing: 70, endurance: 68 }, false),
  entrant("b2", "B", { sprint: 72, acceleration: 66 }, true),
  entrant("b3", "B", { punch: 64, climbing: 50 }, false),
  entrant("b4", "B", { endurance: 55, recovery: 52 }, false),
];

// #4295 (ejer-beslutning 27/8): et hold skal have MINDST 6 ryttere i feltet for at stille
// op, håndhævet i loadEntrantsForRace. ENTRANTS ovenfor (4+4) er beholdt uændret som den
// RENE buildRaceResults-fixtur — den funktion kender ikke gulvet og skal blive ved med at
// regne på præcis de 8. Motor-stierne (loadEntrantsForRace/simulateRace) går derimod
// gennem gulvet, så deres DB-mock skal bære et lovligt felt: 6 pr. hold.
const FIELD_ENTRANTS = [
  ...ENTRANTS,
  entrant("a5", "A", { endurance: 58, climbing: 48 }, false),
  entrant("a6", "A", { punch: 56, positioning: 50 }, false),
  entrant("b5", "B", { endurance: 57, recovery: 49 }, false),
  entrant("b6", "B", { sprint: 51, acceleration: 47 }, false),
];
// De tre canned-tabeller et felt kræver, afledt af én entrant-liste (holder fixturerne
// i sync: rider_id, team_id og abilities kan ikke drive fra hinanden).
function cannedField(entrants = FIELD_ENTRANTS) {
  return {
    race_entries: entrants.map((e) => ({ rider_id: e.rider_id, team_id: e.team_id })),
    riders: entrants.map((e) => ({ id: e.rider_id, team_id: e.team_id, firstname: e.rider_id, lastname: "", is_u25: e.is_u25 })),
    rider_derived_abilities: entrants.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
  };
}

// #4295: mange mocks nedenfor handler om NOGET ANDET end antal (berigelse, skade-filter,
// condition-merge, snapshot-frysning) og blev skrevet med 1-3 ryttere. Gulvet ville skubbe
// hele holdet ud af feltet og gøre dem grønne af den forkerte grund. `padToFloor` lægger
// anonyme fyld-ryttere ind til holdet når gulvet, uden at røre det testen faktisk måler;
// `padRoster` gør det samme for en TRUP uden entries (auto-fyld-stien), hvor assistenten
// selv skal kunne finde 6 kandidater.
function padToFloor(canned, teamId, prefix = "pad", to = MIN_RACE_ENTRIES) {
  const have = (canned.race_entries || []).filter((e) => e.team_id === teamId).length;
  const ids = Array.from({ length: Math.max(0, to - have) }, (_, i) => `${prefix}${i + 1}`);
  return {
    ...canned,
    race_entries: [...(canned.race_entries || []), ...ids.map((id) => ({ rider_id: id, team_id: teamId }))],
    riders: [...(canned.riders || []), ...ids.map((id) => ({ id, team_id: teamId, firstname: id, lastname: "", is_u25: false }))],
    rider_derived_abilities: [...(canned.rider_derived_abilities || []), ...ids.map((id) => ({ rider_id: id, ...abil() }))],
  };
}
function padRoster(canned, teamId, prefix = "pad", to = MIN_RACE_ENTRIES) {
  const have = (canned.riders || []).filter((r) => r.team_id === teamId).length;
  const ids = Array.from({ length: Math.max(0, to - have) }, (_, i) => `${prefix}${i + 1}`);
  return {
    ...canned,
    riders: [...(canned.riders || []), ...ids.map((id) => ({ id, team_id: teamId, firstname: id, lastname: "", is_u25: false }))],
    rider_derived_abilities: [...(canned.rider_derived_abilities || []), ...ids.map((id) => ({ rider_id: id, ...abil() }))],
  };
}

const STAGE_RACE = { id: "race-stage-1", race_type: "stage_race", race_class: "ProSeries", season_id: "s1" };
const STAGES_3 = [
  { stage_number: 1, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat },
  { stage_number: 2, profile_type: "mountain", demand_vector: DEMAND_VECTORS.mountain },
  { stage_number: 3, profile_type: "high_mountain", demand_vector: DEMAND_VECTORS.high_mountain },
];

// #3470: game_day-sekvens for et 21-etapers GT med 1 hviledag (game_day-hul) EFTER hver
// etape i `restPositions` (1-indekseret, samme form som grandTourRestDayPositions).
function gtGameDaysWithRest(restPositions) {
  const gds = [];
  let gd = 0;
  for (let stage = 1; stage <= 21; stage++) {
    gds.push(gd);
    gd += 1;
    if (restPositions.includes(stage)) gd += 1; // hviledag = spring ét game_day over
  }
  return gds;
}
// 21×flat (load 10/etape, #1021-hybrid) — bevidst den LETTESTE profil: high_mountain
// (load 20) mætter feltet til fatigue-loftet (100) inden for 5-6 etaper uanset hviledage,
// hvilket ville skjule effekten bag et fælles loft i begge scenarier. flat holder feltet
// under loftet længe nok til at hviledagenes restitution er MÅLBAR (samme valg som
// raceFatigue.test.js's tilsvarende harness-test). game_day attacheret KUN når `gds` er
// givet (mirrorer attachStageGameDays' .game_day-mutation); udeladt → restDaysBeforeEachStage
// giver alt-0 (bit-identisk fallback, samme kontrakt som #3469's fraction-frie fallback).
function stages21WithGameDays(gds) {
  return Array.from({ length: 21 }, (_, i) => ({
    stage_number: i + 1, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat,
    ...(gds ? { game_day: gds[i] } : {}),
  }));
}
// Realistisk-formet pointLookup (kun nogle ranks scorer, som race_points).
const POINTS = {
  "stage__1": 43, "stage__2": 30, "stage__3": 20,
  "gc__1": 160, "gc__2": 120, "gc__3": 100,
  "points__1": 40, "mountain__1": 40, "young__1": 40, "team__1": 50, "team__2": 30,
  "leader__1": 10, "points_day__1": 5, "mountain_day__1": 5, "young_day__1": 5,
};

function rowsBy(rows, type) {
  return rows.filter((r) => r.result_type === type);
}

// ── buildRaceResults (ren kerne) ──────────────────────────────────────────────
test("alle emitterede result_types er blandt de 10 tilladte", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  for (const r of resultRows) assert.ok(ALLOWED_RESULT_TYPES.has(r.result_type), `ugyldig type ${r.result_type}`);
});

test("etapeløb: emission — stage hver etape, FULDE dag-klassementer mellem (#2081), fulde trøjer til sidst", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const N = ENTRANTS.length; // 8
  // 'stage' for alle ryttere på hver af de 3 etaper.
  assert.equal(rowsBy(resultRows, "stage").length, N * 3);
  // #2081: FULDE løbende klassementer på de 2 mellem-etaper (rank 1..N pr. etape).
  for (const t of ["leader", "points_day", "mountain_day"]) {
    const rows = rowsBy(resultRows, t);
    assert.equal(rows.length, N * 2, `${t} forventet ${N * 2} (fuldt felt × 2 mellem-etaper)`);
    for (const stage of [1, 2]) {
      const ranks = rows.filter((r) => r.stage_number === stage).map((r) => r.rank).sort((a, b) => a - b);
      assert.deepEqual(ranks, [1, 2, 3, 4, 5, 6, 7, 8], `${t} etape ${stage}: rank 1..N`);
    }
  }
  assert.equal(rowsBy(resultRows, "young_day").length, 2 * 2); // 2 U25 × 2 mellem-etaper
  // Payout-neutralitet: kun rank 1 af dag-typerne har race_points-opslag → rank 2+ = 0 point.
  for (const t of ["leader", "points_day", "mountain_day", "young_day"]) {
    for (const r of rowsBy(resultRows, t).filter((row) => row.rank > 1)) {
      assert.equal(r.points_earned, 0, `${t} rank ${r.rank} skal have 0 point`);
      assert.equal(r.prize_money, 0, `${t} rank ${r.rank} skal have 0 præmie`);
    }
  }
  // INGEN 'team'-rækker på mellem-etaper (race_points har team__1 → ville udbetale
  // pr. etape under rederiveSeasonRacePoints). Hold-stilling undervejs deriveres på læsetidspunkt.
  assert.ok(rowsBy(resultRows, "team").every((r) => r.stage_number === 3), "team-rækker kun på slut-etapen");
  // Ingen gc på mellem-etaper — kun fuld gc på slut-etapen.
  assert.equal(rowsBy(resultRows, "gc").length, N);
  assert.equal(rowsBy(resultRows, "points").length, N);
  assert.equal(rowsBy(resultRows, "mountain").length, N);
  assert.equal(rowsBy(resultRows, "young").length, 2); // 2 U25
  assert.equal(rowsBy(resultRows, "team").length, 2);  // 2 hold
});

test("etapeløb: team_day emitteres på mellem-etaper (#2081), ikke på slut-etapen", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const teamDay = rowsBy(resultRows, "team_day");
  assert.equal(teamDay.length, 2 * 2, "2 hold × 2 mellem-etaper");
  for (const stage of [1, 2]) {
    const ranks = teamDay.filter((r) => r.stage_number === stage).map((r) => r.rank).sort();
    assert.deepEqual(ranks, [1, 2]);
  }
  // Payout-neutral: POINTS-lookup har intet team_day__N-opslag → altid 0.
  for (const r of teamDay) {
    assert.equal(r.points_earned, 0);
    assert.equal(r.prize_money, 0);
  }
  assert.ok(rowsBy(resultRows, "team_day").every((r) => r.stage_number !== 3), "ingen team_day på slut-etapen");
  // Slut-etapens 'team'-rækker er uændrede (2 hold).
  assert.equal(rowsBy(resultRows, "team").length, 2);
});

test("countback: efter en flad etape leder etapevinderen GC (ikke alfabetisk)", () => {
  // Flad stage 1 → feltet deler tid (gap 0); GC-tie brydes på etapeplacering →
  // 'leader'-trøjen efter stage 1 skal være selve etapevinderen.
  const stages = [
    { stage_number: 1, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat },
    { stage_number: 2, profile_type: "mountain", demand_vector: DEMAND_VECTORS.mountain },
  ];
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages, entrants: ENTRANTS, pointsLookup: POINTS });
  const stage1Winner = resultRows.find((r) => r.result_type === "stage" && r.stage_number === 1 && r.rank === 1);
  const leader1 = resultRows.find((r) => r.result_type === "leader" && r.stage_number === 1);
  assert.equal(leader1.rider_id, stage1Winner.rider_id);
});

test("GC = kumulativ tid: klatreren vinder et bjerg-tungt løb", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const gc1 = rowsBy(resultRows, "gc").find((r) => r.rank === 1);
  assert.equal(gc1.rider_id, "climber");
});

test("young-rækker indeholder kun U25 og rangeres 1..M", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const young = rowsBy(resultRows, "young");
  const u25 = new Set(ENTRANTS.filter((e) => e.is_u25).map((e) => e.rider_id));
  assert.ok(young.every((r) => u25.has(r.rider_id)), "ikke-U25 i young");
  assert.deepEqual(young.map((r) => r.rank).sort((a, b) => a - b), [1, 2]);
});

test("hold-rækker: 2 hold, rank 1..2, rider_id null + team_id sat", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const team = rowsBy(resultRows, "team");
  assert.deepEqual(team.map((r) => r.rank).sort((a, b) => a - b), [1, 2]);
  assert.ok(team.every((r) => r.rider_id === null && r.team_id));
});

test("points_earned/prize_money udledes af (result_type, rank) via lookup", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const gc1 = rowsBy(resultRows, "gc").find((r) => r.rank === 1);
  assert.equal(gc1.points_earned, 160);
  assert.equal(gc1.prize_money, 160 * PRIZE_PER_POINT);
  const gcLast = rowsBy(resultRows, "gc").find((r) => r.rank === 8);
  assert.equal(gcLast.points_earned, 0); // rank 8 ikke seedet → 0
});

// #5956: en etape uden bjergpoint (flad enkeltstart) maa aldrig udbetale bjerg-trojepraemie.
test("#5956: bjerg-trojepraemie kraever bjergpoint — flad enkeltstart giver 0 point til rank 1", () => {
  const flatStages = [
    { stage_number: 1, profile_type: "itt", demand_vector: DEMAND_VECTORS.itt ?? DEMAND_VECTORS.flat },
    { stage_number: 2, profile_type: "flat", demand_vector: DEMAND_VECTORS.flat },
    { stage_number: 3, profile_type: "itt", demand_vector: DEMAND_VECTORS.itt ?? DEMAND_VECTORS.flat },
  ];
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: flatStages, entrants: ENTRANTS, pointsLookup: POINTS });
  // Raekkerne findes stadig (fuldt klassement, #2081) — men uden praemie, fordi ingen har bjergpoint.
  assert.equal(rowsBy(resultRows, "mountain_day").length, ENTRANTS.length * 2);
  for (const r of rowsBy(resultRows, "mountain_day")) assert.equal(r.points_earned, 0, `mountain_day rank ${r.rank}`);
  for (const r of rowsBy(resultRows, "mountain")) assert.equal(r.points_earned, 0, `mountain rank ${r.rank}`);
  // Kontrol: med bjergetaper scorer klatrerne, og rank 1 beholder sit trojepoint.
  const withMountains = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS }).resultRows;
  assert.equal(rowsBy(withMountains, "mountain_day").find((r) => r.stage_number === 2 && r.rank === 1).points_earned, 5);
  assert.equal(rowsBy(withMountains, "mountain").find((r) => r.rank === 1).points_earned, 40);
});

test("finish_time: sat på stage+gc+leader (display), null på øvrige trøjer/hold", () => {
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  for (const r of rowsBy(resultRows, "stage")) assert.match(r.finish_time, /^\+\d+:\d{2}$/);
  for (const r of rowsBy(resultRows, "gc")) assert.match(r.finish_time, /^\+\d+:\d{2}$/);
  // #2081: leader-rækker (løbende GC) bærer gap til display.
  for (const r of rowsBy(resultRows, "leader")) assert.match(r.finish_time, /^\+\d+:\d{2}$/);
  for (const t of ["points", "mountain", "young", "team", "points_day", "mountain_day", "young_day"]) {
    for (const r of rowsBy(resultRows, t)) assert.equal(r.finish_time, null);
  }
  // GC-leder har +0:00 — også undervejs.
  assert.equal(rowsBy(resultRows, "gc").find((r) => r.rank === 1).finish_time, "+0:00");
  assert.equal(rowsBy(resultRows, "leader").find((r) => r.rank === 1 && r.stage_number === 1).finish_time, "+0:00");
});

test("determinisme: samme input → identiske resultRows + runs", () => {
  const a = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const b = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  assert.deepEqual(a.resultRows, b.resultRows);
  assert.deepEqual(a.runs, b.runs);
});

test("træthed akkumulerer over etaper: finalFatigue afspejler entering sidste etape (#1021-hybrid)", () => {
  const { finalFatigue } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  // STAGES_3 = flat(10), mountain(18), high_mountain(20). Frisk rytter (ingen condition):
  // entering sidste etape (idx 2) = 0 + load(flat=10) + load(mountain=18) = 28.
  for (const e of ENTRANTS) assert.equal(finalFatigue[e.rider_id], 28);
});

test("akkumulering bevarer determinisme: finalFatigue identisk på tværs af kald", () => {
  const a = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const b = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  assert.deepEqual(a.finalFatigue, b.finalFatigue);
});

// ── #3470: GT-hviledage — fatigue-forløb over 21 etaper MED vs UDEN game_day-huller ──

test("restDaysBeforeEachStage: udleder GT_REST_DAY_PATTERN[3]-huller (efter etape 6/12/18) fra .game_day", () => {
  const stages = stages21WithGameDays(gtGameDaysWithRest([6, 12, 18]));
  const gaps = restDaysBeforeEachStage(stages);
  assert.equal(gaps.length, 21);
  assert.equal(gaps[0], 0, "ingen hviledag før første etape");
  // Hviledag ligger FØR etape 7/13/19 (0-indekseret 6/12/18).
  assert.equal(gaps[6], 1, "1 hviledag før etape 7 (efter etape 6)");
  assert.equal(gaps[12], 1, "1 hviledag før etape 13 (efter etape 12)");
  assert.equal(gaps[18], 1, "1 hviledag før etape 19 (efter etape 18)");
  for (let i = 0; i < gaps.length; i++) if (![6, 12, 18].includes(i)) assert.equal(gaps[i], 0, `etape ${i + 1}: uventet hviledag`);
});

test("restDaysBeforeEachStage: uden .game_day (ikke attacheret) → alt 0 (bit-identisk med før #3470)", () => {
  const gaps = restDaysBeforeEachStage(stages21WithGameDays(null));
  assert.deepEqual(gaps, new Array(21).fill(0));
});

test("#3470 buildRaceResults: GT med game_day-huller (3 hviledage efter etape 6/12/18) giver MARKANT lavere finalFatigue end uden huller — samme rytterfelt/seed", () => {
  const stagesWithRest = stages21WithGameDays(gtGameDaysWithRest([6, 12, 18]));
  const stagesWithoutRest = stages21WithGameDays(null); // ingen .game_day → 0 hviledage (fallback)
  const gtRace = { id: "gt-race", race_type: "stage_race", race_class: "GiroVuelta", season_id: "s1" };

  const withRest = buildRaceResults({ race: gtRace, stages: stagesWithRest, entrants: ENTRANTS, pointsLookup: POINTS });
  const withoutRest = buildRaceResults({ race: gtRace, stages: stagesWithoutRest, entrants: ENTRANTS, pointsLookup: POINTS });

  // Determinisme: SAMME entrants/pointsLookup — kun game_day-hullerne adskiller de to kald.
  // UDEN hviledage mætter hele feltet trætheds-loftet (100) inden sidste etape (21×flat-load
  // uden restitution overskrider 100 langt før etape 21). MED hviledage er feltet ALDRIG
  // mættet ved sidste etape — den kategoriske forskel (loft vs. luft tilbage) ER den
  // mærkbare effekt ejeren efterspurgte (#3470 punkt 5).
  for (const e of ENTRANTS) {
    const before = withoutRest.finalFatigue[e.rider_id];
    const after = withRest.finalFatigue[e.rider_id];
    assert.equal(before, 100, `${e.rider_id}: uden hviledage skal feltet være mættet ved sidste etape`);
    assert.ok(after < 100, `${e.rider_id}: med hviledage skal feltet IKKE være mættet ved sidste etape (${after})`);
    assert.ok(before - after >= 10, `${e.rider_id}: effekten skal være mærkbar (delta ${before - after} < 10)`);
  }
  // Rapportér den faktiske delta for det repræsentative feltmedlem (climber, recovery 84).
  const climberBefore = withoutRest.finalFatigue.climber;
  const climberAfter = withRest.finalFatigue.climber;
  assert.ok(Number.isFinite(climberBefore) && Number.isFinite(climberAfter));
});

test("runs: én pr. etape med seed + entrant-snapshot", () => {
  const { runs } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  assert.equal(runs.length, 3);
  for (const r of runs) {
    assert.ok(Number.isInteger(r.seed));
    assert.equal(r.entrant_snapshot.length, ENTRANTS.length);
    assert.equal(r.engine_version, 1);
  }
});

// ── Race v3 S3 (#2034): input_checksum + stageRoleOverrides ──────────────────

test("checksum: v3=true, stageRoleOverrides udeladt vs. tom Map → SAMME checksum (bagudkompatibel)", () => {
  const a = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: true });
  const b = buildRaceResults({
    race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: true,
    stageRoleOverrides: new Map(),
  });
  assert.deepEqual(a.runs.map((r) => r.input_checksum), b.runs.map((r) => r.input_checksum));
});

test("checksum: v3=true + IKKE-tomme overrides → ANDEN checksum end uden overrides", () => {
  const overrides = new Map([[1, new Map([["climber", { race_role: "helper", effort: "protect" }]])]]);
  const without = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: true });
  const withOv = buildRaceResults({
    race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: true, stageRoleOverrides: overrides,
  });
  assert.notEqual(without.runs[0].input_checksum, withOv.runs[0].input_checksum);
});

test("checksum: v3=false + IKKE-tomme overrides → checksum UÆNDRET (overrides ignoreres helt)", () => {
  const overrides = new Map([[1, new Map([["climber", { race_role: "helper", effort: "protect" }]])]]);
  const without = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: false });
  const withOv = buildRaceResults({
    race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: false, stageRoleOverrides: overrides,
  });
  assert.equal(without.runs[0].input_checksum, withOv.runs[0].input_checksum);
});

test("checksum: samme overrides → deterministisk (samme checksum på tværs af kald)", () => {
  const overrides = new Map([[2, new Map([["b1", { race_role: "hunter", effort: "save" }]])]]);
  const a = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: true, stageRoleOverrides: overrides });
  const b = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, v3: true, stageRoleOverrides: overrides });
  assert.deepEqual(a.runs.map((r) => r.input_checksum), b.runs.map((r) => r.input_checksum));
});

// ── #5223: dublet sprint_captain i rolle-sammenfletningen ────────────────────
//
// Sentry CYCLINGZONE-5Z kom fra stage-scheduler-stien (runStageSchedulerCron →
// simulateStageByIndex → buildStageRowsAccumulated). Kontrakten her: et
// DUBLET-input (basis-sprint_captain på A + etape-override sprint_captain på B)
// skal give PRÆCIS samme udfald som det allerede rene input, hvor A's basisrolle
// er 'helper'. Holder den, kan motoren pr. konstruktion ikke se to indehavere.

// A = basis-sprint_captain, B (sprinter) får etape-overriden på etape 1.
const DUP_ENTRANTS = ENTRANTS.map((e) => (e.rider_id === "climber" ? { ...e, race_role: "sprint_captain" } : { ...e, race_role: "helper" }));
const CLEAN_ENTRANTS = DUP_ENTRANTS.map((e) => (e.rider_id === "climber" ? { ...e, race_role: "helper" } : e));
const SC_OVERRIDE = new Map([[1, new Map([["sprinter", { race_role: "sprint_captain", effort: "normal" }]])]]);

test("#5223 buildStageRowsAccumulated: basis-sprint_captain + etape-override på en anden rytter → samme udfald som rent input (ingen dublet)", () => {
  const args = { race: STAGE_RACE, stagesSorted: STAGES_3, stageIndex: 0, pointsLookup: POINTS, priorStageRows: [], v3: true, stageRoleOverrides: SC_OVERRIDE };
  const dup = buildStageRowsAccumulated({ ...args, entrants: DUP_ENTRANTS.map((e) => ({ ...e, fatigue: 0 })) });
  const clean = buildStageRowsAccumulated({ ...args, entrants: CLEAN_ENTRANTS.map((e) => ({ ...e, fatigue: 0 })) });
  assert.deepEqual(dup, clean, "dublet-inputtet må ikke kunne skelnes fra det rene input");
});

test("#5223 buildRaceResults: samme garanti på hele-løbs-stien (etape 1, hvor overriden ligger)", () => {
  const args = { race: STAGE_RACE, stages: STAGES_3, pointsLookup: POINTS, v3: true, stageRoleOverrides: SC_OVERRIDE };
  const dup = buildRaceResults({ ...args, entrants: DUP_ENTRANTS });
  const clean = buildRaceResults({ ...args, entrants: CLEAN_ENTRANTS });
  const stage1 = (out) => out.resultRows.filter((r) => r.result_type === "stage" && r.stage_number === 1);
  // KUN etape 1: på etape 2-3 har DUP_ENTRANTS ingen override, så climber ER
  // holdets sprint_captain dér — de to input er da reelt forskellige, og et
  // afvigende udfald er korrekt (basisrollen gælder når etapen ingen override har).
  assert.equal(dup.runs[0].input_checksum, clean.runs[0].input_checksum);
  assert.deepEqual(stage1(dup), stage1(clean));
});

test("#5223: etape-rollen gælder KUN sin egen etape — basisrollen er intakt på etape 2", () => {
  // Overriden ligger på etape 1. På etape 2 skal climber igen være holdets
  // sprint_captain (ingen degradering lækker videre).
  const args = { race: STAGE_RACE, stagesSorted: STAGES_3, pointsLookup: POINTS, priorStageRows: [], v3: true, stageRoleOverrides: SC_OVERRIDE };
  const entrants = DUP_ENTRANTS.map((e) => ({ ...e, fatigue: 0 }));
  const withDup = buildStageRowsAccumulated({ ...args, stageIndex: 1, entrants });
  const noOverride = buildStageRowsAccumulated({ ...args, stageIndex: 1, entrants, stageRoleOverrides: new Map() });
  assert.deepEqual(withDup.resultRows, noOverride.resultRows, "etape 2 er upåvirket af etape 1's override");
});

test("endagsløb: kun gc(all) + team — ingen stage/dag-ledere", () => {
  const single = { id: "race-single-1", race_type: "single", race_class: "ProSeries", season_id: "s1" };
  const stages = [{ stage_number: 1, profile_type: "hilly", demand_vector: DEMAND_VECTORS.hilly }];
  const { resultRows } = buildRaceResults({ race: single, stages, entrants: ENTRANTS, pointsLookup: POINTS });
  const types = new Set(resultRows.map((r) => r.result_type));
  assert.deepEqual([...types].sort(), ["gc", "team"]);
  assert.equal(rowsBy(resultRows, "gc").length, ENTRANTS.length);
  assert.equal(rowsBy(resultRows, "team").length, 2);
});

test("guards: kaster ved manglende stages/entrants/race.id", () => {
  assert.throws(() => buildRaceResults({ race: STAGE_RACE, stages: [], entrants: ENTRANTS }), /stage profiles/);
  assert.throws(() => buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: [] }), /entrants/);
  assert.throws(() => buildRaceResults({ race: {}, stages: STAGES_3, entrants: ENTRANTS }), /race\.id/);
});

// #1993: team_name-snapshot på løbstidspunktet. Entrants beriges med team_name i
// loadEntrantsForRace; buildRaceResults skal kopiere det ud på hver resultatrække
// (både indiv- og hold-rækker), og falde til null når entranten mangler navnet.
test("#1993 buildRaceResults snapshots team_name from entrant onto every result row", () => {
  const teamNameByTeam = { A: "Team Alpha", B: "Team Bravo" };
  const namedEntrants = ENTRANTS.map((e) => ({ ...e, team_name: teamNameByTeam[e.team_id] }));
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: namedEntrants, pointsLookup: POINTS });

  // Individual rows carry the snapshot of their rider's team name.
  for (const r of resultRows.filter((row) => row.rider_id)) {
    assert.equal(r.team_name, teamNameByTeam[r.team_id], `indiv-række for ${r.rider_id} mangler korrekt team_name`);
  }
  // Team rows (rider_id null) also carry the snapshot for their team.
  for (const r of resultRows.filter((row) => row.result_type === "team")) {
    assert.equal(r.team_name, teamNameByTeam[r.team_id], `hold-række for ${r.team_id} mangler korrekt team_name`);
  }
});

test("#1993 buildRaceResults sets team_name null when entrant lacks it", () => {
  // Entrants WITHOUT team_name (as legacy/un-enriched entrants would be).
  const { resultRows } = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  for (const r of resultRows) {
    assert.equal(r.team_name, null, `række ${r.result_type}/${r.rider_id ?? r.team_id} burde have team_name null`);
  }
});

// ── Mock-supabase ─────────────────────────────────────────────────────────────
function makeSupabase(canned = {}) {
  const writes = [];
  const rpcCalls = [];
  function from(table) {
    let appConfigKey = null; // #6984: app_config-flag slås op på nøglen, ikke "første række"
    const b = {
      select() { return b; },
      eq(c, v) { if (table === "app_config" && c === "key") appConfigKey = v; return b; },
      in() { return b; },
      or() { return b; },
      is() { return b; },
      order() { return b; },
      gte() { return b; },
      // #5675: loadStartFieldRiderIds' .order().limit(1) — samme "returnér b, lad
      // b's egen then() afgøre svaret"-mønster som select/eq/order ovenfor.
      limit() { return b; },
      // #2962 · fillMissingTeamEntries' teams-select pagineres nu via fetchAllRows
      // (.order("id").range()) — mocken slicer den cannede tabel som en enkelt side.
      range(from, to) { return Promise.resolve({ data: (canned[table] || []).slice(from, to + 1), error: null }); },
      maybeSingle() {
        // Kun fixtures MED nøgler slås op på nøglen; ældre fixtures uden `key` (én række
        // til ét flag) får første række som før.
        const rows = canned[table] || [];
        if (table === "app_config" && appConfigKey != null && rows.some((row) => row.key != null)) {
          return Promise.resolve({ data: rows.find((row) => row.key === appConfigKey) ?? null, error: null });
        }
        return Promise.resolve({ data: (canned[table] || [])[0] ?? null, error: null });
      },
      insert(rows) { writes.push({ table, op: "insert", rows }); return Promise.resolve({ error: null }); },
      // #3193-test: matview_refresh_heartbeat-upsert (refreshRankingMatviewsSafe).
      upsert(obj) { writes.push({ table, op: "upsert", obj }); return Promise.resolve({ error: null }); },
      update(obj) {
        const rec = { table, op: "update", obj, eqs: [] };
        writes.push(rec);
        // #5955: bindRaceRulesRevision's betingede UPDATE bruger .is(kolonne, null).
        const u = { eq(c, v) { rec.eqs.push([c, v]); return u; }, is(c, v) { rec.eqs.push([c, v]); return u; }, in() { return u; }, then(r) { return Promise.resolve({ error: null }).then(r); } };
        return u;
      },
      delete() {
        const rec = { table, op: "delete", eqs: [], ins: [] };
        writes.push(rec);
        const d = { eq(c, v) { rec.eqs.push([c, v]); return d; }, in(c, v) { rec.ins.push([c, v]); return d; }, then(r) { return Promise.resolve({ error: null }).then(r); } };
        return d;
      },
      then(resolve, reject) { return Promise.resolve({ data: canned[table] || [], error: null }).then(resolve, reject); },
    };
    return b;
  }
  // #3193-test: refreshRankingMatviewsSafe kalder supabase.rpc("refresh_*_mv") —
  // tracket her så ordre kan verificeres mod DI-callbacks (notifyDiscord m.fl.).
  function rpc(name, args) {
    rpcCalls.push({ name, args });
    return Promise.resolve({ error: null });
  }
  return { from, rpc, __writes: writes, __rpcCalls: rpcCalls };
}

// ── Flag ──────────────────────────────────────────────────────────────────────
test("flag: true KUN når app_config.value === true; ellers false", async () => {
  assert.equal(await isRaceEngineV2Enabled(makeSupabase({ app_config: [{ value: true }] })), true);
  assert.equal(await isRaceEngineV2Enabled(makeSupabase({ app_config: [{ value: false }] })), false);
  assert.equal(await isRaceEngineV2Enabled(makeSupabase({ app_config: [] })), false);
  assert.equal(await isRaceEngineV2Enabled(null), false);
});

test("flag: DB-fejl → false (fail-safe)", async () => {
  const errMock = { from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle() { return Promise.resolve({ data: null, error: { message: "boom" } }); } }) };
  assert.equal(await isRaceEngineV2Enabled(errMock), false);
});

test("flag: beta-stage kun for beta-testere", async () => {
  assert.equal(await isRaceEngineV2Enabled(makeSupabase({ app_config: [{ value: "beta" }] }), { isBetaTester: true }), true);
  assert.equal(await isRaceEngineV2Enabled(makeSupabase({ app_config: [{ value: "beta" }] })), false);
});

// ── #2352 (Race v3 S1): race_engine_v3_scoring kill-switch ────────────────────
test("v3-flag: true KUN når app_config.value === true|'on'; ellers false (default off)", async () => {
  assert.equal(await isRaceEngineV3ScoringEnabled(makeSupabase({ app_config: [{ value: true }] })), true);
  assert.equal(await isRaceEngineV3ScoringEnabled(makeSupabase({ app_config: [{ value: "on" }] })), true);
  assert.equal(await isRaceEngineV3ScoringEnabled(makeSupabase({ app_config: [{ value: "off" }] })), false);
  assert.equal(await isRaceEngineV3ScoringEnabled(makeSupabase({ app_config: [] })), false, "manglende række → off (fail-safe)");
  assert.equal(await isRaceEngineV3ScoringEnabled(null), false);
});

// ── loadEntrantsForRace ───────────────────────────────────────────────────────
test("loadEntrantsForRace: beriger entries med navn, is_u25 + abilities", async () => {
  const supabase = makeSupabase(padToFloor({
    race_entries: [{ rider_id: "r1", team_id: "T1" }, { rider_id: "r2", team_id: "T1" }],
    riders: [
      { id: "r1", team_id: "T1", firstname: "Anna", lastname: "Berg", is_u25: true },
      { id: "r2", team_id: "T1", firstname: "Bo", lastname: "Dahl", is_u25: false },
    ],
    rider_derived_abilities: [
      { rider_id: "r1", ...abil({ climbing: 80 }) },
      { rider_id: "r2", ...abil({ sprint: 80 }) },
    ],
  }, "T1"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  assert.equal(entrants.length, MIN_RACE_ENTRIES);
  const r1 = entrants.find((e) => e.rider_id === "r1");
  assert.equal(r1.rider_name, "Anna Berg");
  assert.equal(r1.is_u25, true);
  assert.equal(r1.team_id, "T1");
  assert.equal(r1.abilities.climbing, 80);
});

// #5571: AI-holdets markering følger med på entrant, så løbsmotor v4 kan give
// KUN AI-hold M14's taktik. Et menneskehold får aldrig feltet.
test("loadEntrantsForRace: markerer AI-holdets ryttere (team_is_ai), aldrig et menneskeholds", async () => {
  const supabase = makeSupabase({
    ...padToFloor(padToFloor({
      race_entries: [{ rider_id: "r1", team_id: "T1" }, { rider_id: "r2", team_id: "T2" }],
      riders: [
        { id: "r1", team_id: "T1", firstname: "Anna", lastname: "Berg", is_u25: false },
        { id: "r2", team_id: "T2", firstname: "Bo", lastname: "Dahl", is_u25: false },
      ],
      rider_derived_abilities: [
        { rider_id: "r1", ...abil({ climbing: 80 }) },
        { rider_id: "r2", ...abil({ sprint: 80 }) },
      ],
    }, "T1", "padA"), "T2", "padB"),
    teams: [
      { id: "T1", name: "Hold A", is_ai: true },
      { id: "T2", name: "Hold B", is_ai: false },
    ],
  });
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  const aiRiders = entrants.filter((e) => e.team_id === "T1");
  const humanRiders = entrants.filter((e) => e.team_id === "T2");
  assert.ok(aiRiders.length > 0 && humanRiders.length > 0);
  assert.ok(aiRiders.every((e) => e.team_is_ai === true));
  assert.ok(humanRiders.every((e) => e.team_is_ai === undefined));
  assert.equal(aiRiders[0].team_name, "Hold A");
});

// #4357: Postgres garanterer ingen rækkefølge uden ORDER BY — regressionstest der
// fælder hvis nogen fjerner .order()-kaldet på race_entries-forespørgslen. Bygger
// sin egen mock (i stedet for makeSupabase, hvis order() er et no-op) netop for at
// KUNNE se hvilke kolonner der blev bedt om order på.
test("loadEntrantsForRace: race_entries-forespørgslen har eksplicit ORDER BY (team_id, rider_id)", async () => {
  const orderCalls = [];
  const rows = padToFloor({
    race_entries: [{ rider_id: "r1", team_id: "T1" }, { rider_id: "r2", team_id: "T1" }],
    riders: [
      { id: "r1", team_id: "T1", firstname: "Anna", lastname: "Berg", is_u25: false },
      { id: "r2", team_id: "T1", firstname: "Bo", lastname: "Dahl", is_u25: false },
    ],
    rider_derived_abilities: [
      { rider_id: "r1", ...abil() },
      { rider_id: "r2", ...abil() },
    ],
  }, "T1");
  function from(table) {
    const b = {
      select() { return b; },
      eq() { return b; },
      in() { return b; },
      or() { return b; },
      is() { return b; },
      order(col, opts) {
        if (table === "race_entries") orderCalls.push([col, opts]);
        return b;
      },
      gte() { return b; },
      range(from, to) { return Promise.resolve({ data: (rows[table] || []).slice(from, to + 1), error: null }); },
      maybeSingle() { return Promise.resolve({ data: (rows[table] || [])[0] ?? null, error: null }); },
      then(resolve, reject) { return Promise.resolve({ data: rows[table] || [], error: null }).then(resolve, reject); },
    };
    return b;
  }
  const supabase = { from, rpc: () => Promise.resolve({ error: null }) };
  await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  assert.deepEqual(orderCalls, [
    ["team_id", { ascending: true }],
    ["rider_id", { ascending: true }],
  ]);
});

// ── U25 sæson-derivering (#109/#2073), UCI-reglen (ejer-beslutning 2/9-2026) ──
// Den lagrede riders.is_u25 er statisk (DEFAULT FALSE) og re-deriveres aldrig →
// 16-18-årige oprettet uden flag manglede i ungdomsklassementet. U25 udledes nu
// sæson-korrekt fra birthdate: fødselsår ≥ sæsonens år - 25 (25-årige tæller
// stadig med, matcher UCIs hvide trøje). Tidligere konvention var "> ... - 25",
// dvs. sæson-alder < 25.
test("deriveIsU25FromBirthdate: fødselsår ≥ referenceår-25 ⇔ U25", () => {
  assert.equal(deriveIsU25FromBirthdate("2010-06-15", 2026), true);  // 16
  assert.equal(deriveIsU25FromBirthdate("2002-01-01", 2026), true);  // 24
  assert.equal(deriveIsU25FromBirthdate("2001-01-01", 2026), true);  // 25 (boundary, UCI-reglen)
  assert.equal(deriveIsU25FromBirthdate("2000-06-15", 2026), false); // 26 (boundary)
  assert.equal(deriveIsU25FromBirthdate("1990-01-01", 2026), false); // 36
});

test("deriveIsU25FromBirthdate: sæson-drevet — samme rytter skifter ved sæsonskift", () => {
  assert.equal(deriveIsU25FromBirthdate("2001-06-15", 2026), true);  // 25 (stadig U25 under UCI-reglen)
  assert.equal(deriveIsU25FromBirthdate("2001-06-15", 2027), false); // 26
});

test("deriveIsU25FromBirthdate: robust ved manglende birthdate/referenceår", () => {
  assert.equal(deriveIsU25FromBirthdate(null, 2026), false);
  assert.equal(deriveIsU25FromBirthdate(undefined, 2026), false);
  assert.equal(deriveIsU25FromBirthdate("2010-06-15", null), false);
  assert.equal(deriveIsU25FromBirthdate("2010-06-15", NaN), false);
});

// Kernefix #2073: en 16-årig med det STALE is_u25=false skal alligevel være U25 i
// startfeltet, fordi motoren udleder fra birthdate + sæsonens referenceår.
test("loadEntrantsForRace: is_u25 sæson-afledt fra birthdate (overstyrer stale flag)", async () => {
  const supabase = makeSupabase(padToFloor({
    // #4485: referenceåret læses fra seasons.number (SSOT-formlen), ikke start_date.
    // number: 1 → referenceår 2026 (LAUNCH_REFERENCE_YEAR), samme forventning som før.
    seasons: [{ number: 1 }],
    race_entries: [{ rider_id: "young", team_id: "T1" }, { rider_id: "old", team_id: "T1" }],
    riders: [
      // Stale flag=false men 16 år (født 2010) → skal blive U25 via birthdate.
      { id: "young", team_id: "T1", firstname: "Jiho", lastname: "Cho", is_u25: false, birthdate: "2010-06-15" },
      // Stale flag=true men 36 år (født 1990) → skal blive IKKE-U25 via birthdate.
      { id: "old", team_id: "T1", firstname: "Old", lastname: "Guard", is_u25: true, birthdate: "1990-06-15" },
    ],
    rider_derived_abilities: [
      { rider_id: "young", ...abil() },
      { rider_id: "old", ...abil() },
    ],
  }, "T1"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x", season_id: "s1" } });
  assert.equal(entrants.find((e) => e.rider_id === "young").is_u25, true, "16-årig med stale flag=false skal være U25");
  assert.equal(entrants.find((e) => e.rider_id === "old").is_u25, false, "36-årig med stale flag=true må ikke være U25");
});

// Degraderende: kan sæson-referenceåret ikke læses (intet seasons-row), falder vi
// tilbage til det lagrede is_u25-flag frem for at blokere finalization.
test("loadEntrantsForRace: falder tilbage til lagret is_u25 når sæson-år mangler", async () => {
  const supabase = makeSupabase(padToFloor({
    // Ingen seasons-canned → maybeSingle giver null → fallback til lagret flag.
    race_entries: [{ rider_id: "r1", team_id: "T1" }],
    riders: [{ id: "r1", team_id: "T1", firstname: "Anna", lastname: "Berg", is_u25: true, birthdate: "1990-06-15" }],
    rider_derived_abilities: [{ rider_id: "r1", ...abil() }],
  }, "T1"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x", season_id: "s1" } });
  // Trods 36 år bevares det lagrede flag=true, fordi sæson-året ikke kunne læses.
  assert.equal(entrants.find((e) => e.rider_id === "r1").is_u25, true);
});

// #4485 forward-guard: raceRunner-U25-gaten skal bruge SAMME referenceår som SSOT'ens
// ageForSeason, ikke seasons.start_date (wall-clock-tidspunktet for sæsonskiftet). En
// rytter født 2002 er 26 år i sæson 3 (ageForSeason) — han må ALDRIG kunne stå i
// ungdomsklassementet, uanset hvornår på kalenderåret sæson 3 rent faktisk startede.
test("#4485 loadEntrantsForRace: U25-gate matcher ageForSeason for sæson 3 (ikke 26-årig i ungdomsklassementet)", async () => {
  const bornYear2002 = "2002-06-15"; // ageForSeason(., 3) = 2026 + 2 - 2002 = 26
  assert.equal(ageForSeason(bornYear2002, 3), 26, "test-forudsætning: rytteren er 26 i sæson 3");

  const supabase = makeSupabase(padToFloor({
    // start_date sat til wall-clock-tidspunktet for skiftet (kalenderåret 2026, som i
    // prod) — hvis loadSeasonReferenceYear stadig læste dette år ville rytteren fejlagtigt
    // blive U25 (2002 > 2026-25=2001). number: 3 er sæson-SSOT'en og skal vinde.
    seasons: [{ id: "s3", number: 3, start_date: "2026-08-30" }],
    race_entries: [{ rider_id: "r26", team_id: "T1" }],
    riders: [{ id: "r26", team_id: "T1", firstname: "Kaito", lastname: "Yoshida", is_u25: false, birthdate: bornYear2002 }],
    rider_derived_abilities: [{ rider_id: "r26", ...abil() }],
  }, "T1"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x", season_id: "s3" } });
  assert.equal(entrants.find((e) => e.rider_id === "r26").is_u25, false,
    "26-årig (sæson-alder) må ikke stå i ungdomsklassementet, selvom seasons.start_date stadig er kalenderåret 2026");
});

// #1993: entrants beriges med team_name (holdets navn på løbstidspunktet) så
// buildRaceResults kan snapshotte det. Navnet hentes fra teams, ikke fra rytteren.
test("#1993 loadEntrantsForRace: beriger entrants med team_name fra teams", async () => {
  const supabase = makeSupabase(padToFloor(padToFloor({
    race_entries: [{ rider_id: "r1", team_id: "T1" }, { rider_id: "r2", team_id: "T2" }],
    riders: [
      { id: "r1", team_id: "T1", firstname: "Anna", lastname: "Berg", is_u25: false },
      { id: "r2", team_id: "T2", firstname: "Bo", lastname: "Dahl", is_u25: false },
    ],
    rider_derived_abilities: [
      { rider_id: "r1", ...abil() },
      { rider_id: "r2", ...abil() },
    ],
    teams: [
      { id: "T1", name: "Team Alpha" },
      { id: "T2", name: "Team Bravo" },
    ],
  }, "T1", "padA"), "T2", "padB"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  const r1 = entrants.find((e) => e.rider_id === "r1");
  const r2 = entrants.find((e) => e.rider_id === "r2");
  assert.equal(r1.team_name, "Team Alpha");
  assert.equal(r2.team_name, "Team Bravo");
});

// #1993 / #1844 regression: motoren binder hver entrants team_id til
// race_entries-SNAPSHOT'et (teamByRider bygges fra `entries`, raceRunner.js), så
// en re-run efter et rytter-salg bevarer det oprindelige team_id og historikken
// ikke flytter stille. Beviset her: race_entries siger T_SNAPSHOT, og entranten
// bærer netop T_SNAPSHOT — og team_name slås op ud fra DET (frosne) team_id, ikke
// rytterens nuværende hold. (Ghost-eligibility-filteret kræver at rytter-rækken
// matcher entry'ens team_id for at overleve, så de holdes konsistente her; selve
// snapshot-bindingen vises ved at output-team_id === race_entries-værdien.)
test("#1993/#1844 loadEntrantsForRace: entrant.team_id + team_name kommer fra race_entries-snapshot", async () => {
  const supabase = makeSupabase(padToFloor({
    race_entries: [{ rider_id: "r1", team_id: "T_SNAPSHOT" }],
    riders: [{ id: "r1", team_id: "T_SNAPSHOT", firstname: "Frozen", lastname: "Rider", is_u25: false }],
    rider_derived_abilities: [{ rider_id: "r1", ...abil() }],
    teams: [{ id: "T_SNAPSHOT", name: "Snapshot Squad" }],
  }, "T_SNAPSHOT"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  const r1 = entrants.find((e) => e.rider_id === "r1");
  // Snapshot vinder: team_id frosset til race_entries-værdien.
  assert.equal(r1.team_id, "T_SNAPSHOT");
  // team_name slås op ud fra det frosne team_id (teams.name), ikke nogen rider-felt.
  assert.equal(r1.team_name, "Snapshot Squad");
});

test('#4753 late auto-fill never reintroduces a draining AI team',async()=>{
  const supabase=makeSupabase(padRoster({race_entries:[],
    app_config:[{key:'ai_team_retire_enabled',value:'on'},{key:'ai_pool_retirement_v2_enabled',value:'on'}],
    teams:[{id:'T1',is_ai:true,is_frozen:false,is_test_account:false,pending_removal_at:'2026-09-09T12:00:00Z'}],
    riders:[{id:'r1',team_id:'T1',firstname:'A',lastname:'A',is_u25:false}],
    rider_derived_abilities:[{rider_id:'r1',...abil()}],
  },'T1'));
  const entrants=await loadEntrantsForRace({supabase,race:{id:'race-x'}});
  assert.equal(entrants.length,0);
  assert.ok(!supabase.__writes.some(w=>w.table==='race_entries' && w.op==='insert'));
});

// #4959: TOCTOU mod filteret ovenfor. Bliver et hold markeret til nedlæggelse i vinduet
// mellem hold-læsningen og selve skrivningen, afviser DB-guarden (trg_ai_drain_entries)
// HELE insert-batchen. Før denne rettelse kastede løbsstartens autofyld, så ét drænende
// hold kunne tømme startfeltet for alle andre hold i løbet.
test('#4959 loebsstart-autofyld: et hold markeret midt i skrivningen stopper ikke de oevrige hold', async () => {
  const canned = padRoster(padRoster({
    race_entries: [],
    app_config: [{ key: 'ai_team_retire_enabled', value: 'on' }, { key: 'ai_pool_retirement_v2_enabled', value: 'on' }],
    teams: [
      { id: 'T1', is_ai: true, is_frozen: false, is_test_account: false, pending_removal_at: null },
      { id: 'T2', is_ai: true, is_frozen: false, is_test_account: false, pending_removal_at: null },
    ],
    riders: [], rider_derived_abilities: [],
  }, 'T1', 'a'), 'T2', 'b');
  const supabase = makeSupabase(canned);

  const baseFrom = supabase.from;
  let rejected = false;
  supabase.from = (table) => {
    const b = baseFrom(table);
    if (table !== 'race_entries') return b;
    const insert = b.insert;
    b.insert = (rows) => {
      if (rejected) return insert(rows);
      rejected = true;
      // Markeringen lander præcis nu — genlæsningen nedenfor ser den, holdlæsningen gjorde ikke.
      canned.teams[0].pending_removal_at = '2026-09-11T09:00:00Z';
      return Promise.resolve({ error: { code: '23514', message: 'AI team is draining: no new obligations' } });
    };
    return b;
  };

  const entrants = await loadEntrantsForRace({ supabase, race: { id: 'race-x' } });

  assert.ok(entrants.length > 0, 'de oevrige hold staar stadig paa startlisten');
  assert.ok(!entrants.some((e) => e.team_id === 'T1'), 'det draenende hold kom ikke med');
  const inserts = supabase.__writes.filter((w) => w.table === 'race_entries' && w.op === 'insert');
  assert.equal(inserts.length, 1, 'praecis een skrivning lykkedes (den foerste blev afvist af guarden)');
  assert.ok(inserts[0].rows.every((r) => r.team_id === 'T2'));
});

test('#4959 loebsstart-autofyld: en afvisning der IKKE skyldes et draenende hold og IKKE en reelt pensioneret rytter slugges ikke', async () => {
  const canned = padRoster({
    race_entries: [],
    app_config: [{ key: 'ai_team_retire_enabled', value: 'on' }, { key: 'ai_pool_retirement_v2_enabled', value: 'on' }],
    teams: [{ id: 'T2', is_ai: true, is_frozen: false, is_test_account: false, pending_removal_at: null }],
    riders: [], rider_derived_abilities: [],
  }, 'T2', 'b');
  const supabase = makeSupabase(canned);
  const baseFrom = supabase.from;
  supabase.from = (table) => {
    const b = baseFrom(table);
    if (table !== 'race_entries') return b;
    // Guardens rytter-gren-tekst, men genlaesningen (dropRetiredRiderRows) finder INGEN
    // reelt pensioneret rytter i batchen (fixturens riders har alle is_retired: falsy) -
    // der er intet at filtrere fra, saa signalet skal bevares.
    b.insert = () => Promise.resolve({ error: { code: '23514', message: 'AI rider is retired: no new obligations' } });
    return b;
  };
  await assert.rejects(
    () => loadEntrantsForRace({ supabase, race: { id: 'race-x' } }),
    /AI rider is retired/,
  );
});

// #5146: samme TOCTOU-klasse som #4959 ovenfor, men guardens ANDEN gren — en AI-rytter
// blev pensioneret i vinduet mellem rytter-udvælgelsen og selve skrivningen. Før denne
// rettelse aborterede det HELE insert-batchen (se testen ovenfor), og løbsstartens
// autofyld væltede for ALLE hold i løbet — ikke kun det hold den pensionerede rytter
// hørte til.
test('#5146 loebsstart-autofyld: en rytter pensioneret midt i skrivningen stopper ikke resten af feltet', async () => {
  // T1 padded til 7 (ikke gulvets 6): dropper vi ÉN pensioneret rytter fra T1, skal
  // holdet stadig naa gulvet og blive paa startlisten - kun den ene raekke skal mangle.
  // T2 (uroert, floer=6) beviser at et helt ANDET hold slet ikke paavirkes.
  const canned = padRoster(padRoster({
    race_entries: [],
    app_config: [{ key: 'ai_team_retire_enabled', value: 'on' }, { key: 'ai_pool_retirement_v2_enabled', value: 'on' }],
    teams: [
      { id: 'T1', is_ai: true, is_frozen: false, is_test_account: false, pending_removal_at: null },
      { id: 'T2', is_ai: true, is_frozen: false, is_test_account: false, pending_removal_at: null },
    ],
    riders: [], rider_derived_abilities: [],
  }, 'T1', 'a', 7), 'T2', 'b');
  const supabase = makeSupabase(canned);

  const baseFrom = supabase.from;
  let rejected = false;
  supabase.from = (table) => {
    const b = baseFrom(table);
    if (table !== 'race_entries') return b;
    const insert = b.insert;
    b.insert = (rows) => {
      if (rejected) return insert(rows);
      rejected = true;
      // Rytteren pensioneres praecis nu — genlaesningen nedenfor (dropRetiredRiderRows)
      // ser det, rytter-udvaelgelsen ovenfor gjorde ikke.
      const retiredRider = canned.riders.find((r) => r.id === 'a1');
      retiredRider.is_retired = true;
      return Promise.resolve({ error: { code: '23514', message: 'AI rider is retired: no new obligations' } });
    };
    return b;
  };

  const entrants = await loadEntrantsForRace({ supabase, race: { id: 'race-x' } });

  assert.ok(entrants.some((e) => e.team_id === 'T1'), 'holdet med den pensionerede rytter naaede stadig gulvet');
  assert.ok(entrants.some((e) => e.team_id === 'T2'), 'det uroerte hold staar stadig paa startlisten');
  // makeSupabase-mocken respekterer ikke .in()-id-filtre (selectInChunks faar altid HELE
  // den cannede tabel) — en droppet rytter kan derfor stadig dukke op i entrants med
  // team_id: null (teamByRider kender ham ikke), men aldrig bundet til sit gamle hold.
  const a1Entrant = entrants.find((e) => e.rider_id === 'a1');
  assert.ok(!a1Entrant || a1Entrant.team_id !== 'T1', 'den pensionerede rytter blev ikke skrevet ind i T1s felt');
  const inserts = supabase.__writes.filter((w) => w.table === 'race_entries' && w.op === 'insert');
  assert.equal(inserts.length, 1, 'praecis een skrivning lykkedes (den foerste blev afvist af guarden)');
  assert.ok(inserts[0].rows.every((r) => r.rider_id !== 'a1'), 'den skrevne batch udelader den pensionerede rytter');
});

test("loadEntrantsForRace: tomt felt → auto-fill skriver race_entries", async () => {
  // #4295: assistenten skal kunne finde mindst 6 kandidater, ellers stiller holdet
  // ikke op og der er ikke noget at auto-fylde — derfor en trup på gulvet, ikke én rytter.
  const supabase = makeSupabase(padRoster({
    race_entries: [], // tomt → auto-fill
    teams: [{ id: "T1", is_test_account: false, is_frozen: false }, { id: "T2", is_test_account: false, is_frozen: true }],
    riders: [{ id: "r1", team_id: "T1", firstname: "A", lastname: "A", is_u25: false }],
    rider_derived_abilities: [{ rider_id: "r1", ...abil() }],
  }, "T1"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  const inserted = supabase.__writes.find((w) => w.table === "race_entries" && w.op === "insert");
  assert.ok(inserted, "auto-fill skrev ikke race_entries");
  assert.ok(entrants.length >= MIN_RACE_ENTRIES);
});

// ── loadEntrantsForRace: condition-merge (B2 #1306) ──────────────────────────
test("loadEntrantsForRace: form/fatigue merges fra rider_condition når rækker findes", async () => {
  const supabase = makeSupabase(padToFloor({
    race_entries: [{ rider_id: "r1", team_id: "T1" }, { rider_id: "r2", team_id: "T1" }],
    riders: [
      { id: "r1", team_id: "T1", firstname: "Anna", lastname: "Berg", is_u25: false },
      { id: "r2", team_id: "T1", firstname: "Bo", lastname: "Dahl", is_u25: false },
    ],
    rider_derived_abilities: [
      { rider_id: "r1", ...abil() },
      { rider_id: "r2", ...abil() },
    ],
    rider_condition: [
      { rider_id: "r1", form: 8, fatigue: 30 },
      // r2 har ingen condition-række
    ],
  }, "T1"));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-x" } });
  const r1 = entrants.find((e) => e.rider_id === "r1");
  const r2 = entrants.find((e) => e.rider_id === "r2");
  // r1 får form/fatigue merged.
  assert.equal(r1.form, 8);
  assert.equal(r1.fatigue, 30);
  // r2 mangler condition-række → form/fatigue sættes IKKE (undefined → neutral i simulatoren).
  assert.equal(r2.form, undefined);
  assert.equal(r2.fatigue, undefined);
});

// ── loadEntrantsForRace: skadede MANAGER-udtagne entries (#3896) ────────────────────
// Root-cause-bug: fillMissingTeamEntries (auto-fyld) og raceEntryGenerator (auto-pick-
// sweep) udelukkede allerede skadede kandidater (#2637/#1306) — men committede
// race_entries fra en MANAGER-udtagelse blev aldrig krydset mod skadesstatus i selve
// motoren. En rytter udtaget rask og siden skadet FØR løbsstart kunne derfor stadig stå
// i startfeltet og score (Cooper Bennett, Discord 17/8). Denne test dækker gapet: en
// manager-udtaget, aktivt skadet rytter skal IKKE med i entrants, mens en rytter med
// udløbet skade (eller ingen condition-række) stadig skal med.
test("loadEntrantsForRace: skadet MANAGER-udtaget entry ekskluderes fra startfeltet; udløbet skade/ingen condition består", async () => {
  // #4295: gulvet måles EFTER skade-filteret, så holdet padder til 7 — trækkes den
  // skadede fra, står der præcis 6 tilbage og holdet stiller stadig op. Dermed beviser
  // testen eksklusionen og ikke bare at holdet røg ud af feltet.
  const supabase = makeSupabase(padToFloor({
    race_entries: [
      { rider_id: "r-hurt", team_id: "T1" },
      { rider_id: "r-expired", team_id: "T1" },
      { rider_id: "r-none", team_id: "T1" },
    ],
    riders: [
      { id: "r-hurt", team_id: "T1", firstname: "Cooper", lastname: "Bennett", is_u25: false },
      { id: "r-expired", team_id: "T1", firstname: "B", lastname: "B", is_u25: false },
      { id: "r-none", team_id: "T1", firstname: "C", lastname: "C", is_u25: false },
    ],
    rider_derived_abilities: [
      // r-hurt mangler abilities bevidst (mocken filtrerer ikke .in() server-side —
      // spejler konventionen i fillMissingTeamEntries-testen nedenfor): er
      // ekskluderet af skade-filteret FØR entrants bygges, så testen ikke skal
      // afhænge af den senere abilities-guard for at bevise eksklusionen.
      { rider_id: "r-expired", ...abil() },
      { rider_id: "r-none", ...abil() },
    ],
    rider_condition: [
      { rider_id: "r-hurt", injured_until: "2099-01-01" }, // langt i fremtiden → altid skadet
      { rider_id: "r-expired", injured_until: "2020-01-01" }, // langt i fortiden → udløbet
      // r-none har bevidst ingen condition-række
    ],
  }, "T1", "pad", MIN_RACE_ENTRIES + 1));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-injured" } });
  const ids = entrants.map((e) => e.rider_id);
  assert.ok(!ids.includes("r-hurt"), "skadet manager-udtaget rytter må ikke stå i startfeltet");
  assert.ok(ids.includes("r-expired"), "udløbet skade skal stadig med");
  assert.ok(ids.includes("r-none"), "rytter uden condition-række skal stadig med");
});

// ── fillMissingTeamEntries: skadefilter (B2 #1306) ───────────────────────────────────
test("fillMissingTeamEntries: skadede ryttere (injured_until >= i dag) udelukkes fra auto-entry; udløbet skade + ingen condition inkluderes", async () => {
  // Mocken returnerer rider_condition ufiltreret (gte simuleres ikke) — vi lægger
  // kun den aktive skade i canned for at simulere DB's gte-filter. r-injured udelades
  // fra rider_derived_abilities så auto-fill-eksklusionen er den eneste guard der
  // testes (ingen abilities-fallback der ville skjule eventuel fejl i eksklusionen).
  // #4295: assistenten skal nå gulvet med de RASKE ryttere, ellers stiller holdet ikke
  // op og der auto-fyldes intet. Trup på 7 → den skadede trukket fra giver præcis 6.
  const supabase = makeSupabase(padRoster({
    race_entries: [], // tomt → auto-fill
    teams: [{ id: "T1", is_test_account: false, is_frozen: false }],
    riders: [
      { id: "r-injured", team_id: "T1" },
      { id: "r-expired", team_id: "T1" },
      { id: "r-none",    team_id: "T1" },
    ],
    rider_derived_abilities: [
      // r-injured mangler abilities bevidst: er ekskluderet af injury-filter
      // → bør aldrig nå enrichment-loop. Test ville stadig grønne via ab-guard,
      // men det ville skjule en regressi i injury-eksklusionen.
      { rider_id: "r-expired", ...abil() },
      { rider_id: "r-none",    ...abil() },
    ],
    // Kun r-injured returneres fra gte-query (simulerer DB-filter med >= i dag).
    rider_condition: [{ rider_id: "r-injured" }],
  }, "T1", "pad", MIN_RACE_ENTRIES + 1));
  const entrants = await loadEntrantsForRace({ supabase, race: { id: "race-y" } });
  const ids = entrants.map((e) => e.rider_id);
  // Skadet rytter (returneret af gte-query) udelukkes fra auto-fill → ikke i startfeltet.
  assert.ok(!ids.includes("r-injured"), "skadet rytter må ikke auto-fyldes");
  // Rytter med udløbet skade (ikke i gte-resultatet) inkluderes.
  assert.ok(ids.includes("r-expired"), "rytter med udløbet skade skal med");
  // Rytter uden condition-række (ikke i gte-resultatet) inkluderes.
  assert.ok(ids.includes("r-none"), "rytter uden condition skal med");
});

// ── simulateRace (I/O-orchestrator, smoke) ────────────────────────────────────
test("simulateRace: bygger rækker, sender stageNumbers til applyRaceResults (atomisk delete+insert, #3022), sætter completed", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
  });
  let appliedRows = null;
  let appliedStageNumbers = null;
  const report = await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows, stageNumbers }) => {
      appliedRows = resultRows;
      appliedStageNumbers = stageNumbers;
      return { rowsImported: resultRows.length };
    },
    recomputeRaceDays: async () => {},
  });
  assert.ok(appliedRows && appliedRows.length > 0, "applyRaceResults fik ingen rækker");
  assert.equal(report.stages, 3);
  // #3022: delete+insert sker nu ATOMISK inde i applyRaceResults (via
  // apply_race_results_batch-RPC'en når stageNumbers er sat) — ikke længere et
  // separat .from("race_results").delete()-kald her i orchestratoren. Beviset
  // for at rigtige etaper sendes med er stageNumbers-argumentet.
  assert.deepEqual(
    [...new Set(appliedStageNumbers)].sort(),
    [1, 2, 3],
    "stageNumbers skal dække alle 3 etaper løbet faktisk producerede rækker for",
  );
  // status=completed sat.
  const upd = supabase.__writes.find((w) => w.table === "races" && w.op === "update");
  assert.equal(upd.obj.status, "completed");
  // run-snapshot persisteret.
  assert.ok(supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert"));
});

// ── #2898/#3022: fejlhåndtering på race_results-skrivning + races.status=completed
// Injicerer en Supabase-fejl på ÉT specifikt (table, op)-par oven på makeSupabase's
// normale happy-path (uden at røre den delte mock — andre tests skal forblive
// upåvirkede). #3022 flyttede race_results' delete-then-insert IND i
// applyRaceResults (atomisk via apply_race_results_batch-RPC'en, sat i
// raceRunner.js gennem stageNumbers) — der er derfor ikke længere et separat
// .from("race_results").delete()-kald HER i orchestratoren at injicere en fejl
// på; den regressionsbeskyttelse dækkes nu af de dedikerede RPC-tests
// (stageResultRpc.test.js + raceResultsEngine.test.js + PGlite-integrationstesten
// backend/lib/testdb/raceResultsEntrantUnique.integration.test.js). Testene
// nedenfor beviser i stedet at simulateRace propagerer en applyRaceResults-fejl
// synligt og IKKE sætter status=completed på en afbrudt afvikling.
function withInjectedError(canned, table, op, message) {
  const base = makeSupabase(canned);
  const originalFrom = base.from;
  base.from = (t) => {
    const b = originalFrom(t);
    if (t !== table) return b;
    if (op === "delete") {
      const originalDelete = b.delete.bind(b);
      b.delete = (...args) => {
        const d = originalDelete(...args);
        d.then = (r) => Promise.resolve({ error: { message } }).then(r);
        return d;
      };
    } else if (op === "update") {
      const originalUpdate = b.update.bind(b);
      b.update = (...args) => {
        const u = originalUpdate(...args);
        u.then = (r) => Promise.resolve({ error: { message } }).then(r);
        return u;
      };
    }
    return b;
  };
  return base;
}

function simulateRaceCanned() {
  return {
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
  };
}

test("#3022 simulateRace: applyRaceResults (atomisk delete+insert) fejler → afbrydes synligt, status IKKE sat til completed", async () => {
  // Modellerer at apply_race_results_batch-RPC'en fejler (fx en rullet-tilbage
  // transaktion pga. race_results_entrant_unique) — den ægte ROLLBACK-garanti er
  // bevist mod en rigtig Postgres-motor i
  // backend/lib/testdb/raceResultsEntrantUnique.integration.test.js; her testes
  // KUN at simulateRace propagerer fejlen og ikke fortsætter til status-flippet.
  const supabase = makeSupabase(simulateRaceCanned());
  await assert.rejects(
    () => simulateRace({
      supabase,
      race: STAGE_RACE,
      applyRaceResults: async () => {
        throw new Error("apply_race_results_batch failed: statement timeout");
      },
      recomputeRaceDays: async () => {},
    }),
    /apply_race_results_batch failed/,
  );
  const statusUpd = supabase.__writes.find((w) => w.table === "races" && w.op === "update");
  assert.equal(statusUpd, undefined, "status må ikke sættes til completed når afviklingen er afbrudt af en fejlet resultat-skrivning");
});

test("#2898 simulateRace: races.status=completed update-fejl → synlig fejl (ingen tavs succes)", async () => {
  const supabase = withInjectedError(simulateRaceCanned(), "races", "update", "connection reset by peer");
  let applyRaceResultsCalled = false;
  await assert.rejects(
    () => simulateRace({
      supabase,
      race: STAGE_RACE,
      applyRaceResults: async ({ resultRows }) => {
        applyRaceResultsCalled = true;
        return { rowsImported: resultRows.length };
      },
      recomputeRaceDays: async () => {},
    }),
    /Failed to mark race .* as completed/,
  );
  // Resultaterne ER allerede skrevet (applyRaceResults' atomiske delete+insert
  // kørte færdigt FØR update-kaldet der fejler) — kun status-flippet fejler, men
  // det skal stadig kastes synligt, ikke sluges tavst, for at recovery-logikken
  // (der læner sig på status='completed') ikke ser en falsk "ikke afviklet"-tilstand.
  assert.equal(applyRaceResultsCalled, true, "applyRaceResults skulle være kørt færdig før status-update-fejlen opstod");
});

// ── #2974: samme utjekkede delete-mønster i persist-laget ────────────────────
// persistRuns/persistIncidents/persistPassages brugte alle det samme
// delete-then-insert uden fejltjek som #2898 fixede for race_results. Fejler
// deletet tavst, kører insertet ALLIGEVEL og lægger de nye rækker oven på de
// gamle → dublerede snapshots/hændelser/passager for samme (race_id, stage).
test("#2974 simulateRace: race_simulation_runs delete-fejl → abort FØR insert (ingen dublerede run-snapshots)", async () => {
  const supabase = withInjectedError(simulateRaceCanned(), "race_simulation_runs", "delete", "statement timeout");
  await assert.rejects(
    () => simulateRace({
      supabase,
      race: STAGE_RACE,
      applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
      recomputeRaceDays: async () => {},
    }),
    /race_simulation_runs delete failed/,
    "et fejlet delete skal kastes synligt, så retry-laget (#2878) kan gribe det — ikke sluges tavst",
  );
  const insert = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert");
  assert.equal(
    insert,
    undefined,
    "insert MÅ IKKE køre efter en fejlet delete — ville lægge et dublet run-snapshot oven på det gamle",
  );
});

test("#2974 simulateRace: happy path skriver stadig run-snapshot (fejltjekket ændrer ikke normal-adfærd)", async () => {
  const supabase = makeSupabase(simulateRaceCanned());
  await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => {},
  });
  const del = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "delete");
  const insert = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert");
  assert.ok(del, "delete skal stadig køre (idempotens-mønsteret er uændret)");
  assert.ok(insert, "insert skal stadig køre når deletet lykkedes");
});

// #2352 (Race v3 S1): checkV3Enabled=false (default-mock) → INGEN
// race_simulation_rider_scores-skrivning, race_simulation_runs uden client-side id.
test("simulateRace: v3=false (kill-switch off) — ingen race_simulation_rider_scores skrives", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
  });
  await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => {},
    checkV3Enabled: async () => false,
  });
  assert.ok(!supabase.__writes.find((w) => w.table === "race_simulation_rider_scores"), "v3=false må ikke skrive rider_scores");
  const runsInsert = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert");
  for (const row of runsInsert.rows) {
    assert.equal(row.engine_version, 1);
    assert.equal(row.id, undefined, "v3=false: intet client-side id — DB-default bevares");
  }
});

// #2352: checkV3Enabled=true → race_simulation_rider_scores skrives med run_id
// der matcher det EKSPLICITTE client-side id på race_simulation_runs-rækkerne
// (§11.3 — ingen select-roundtrip nødvendig).
test("simulateRace: v3=true — race_simulation_rider_scores persisteres, run_id matcher runs-insert, engine_version=2", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
  });
  await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => {},
    checkV3Enabled: async () => true,
  });
  const runsInsert = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert");
  assert.ok(runsInsert, "race_simulation_runs blev ikke skrevet");
  const runIds = new Set();
  for (const row of runsInsert.rows) {
    assert.equal(row.engine_version, 2, "v3=true → ENGINE_VERSION_V3");
    assert.ok(typeof row.id === "string" && row.id.length > 0, "v3=true: client-side UUID forventet");
    runIds.add(row.id);
  }
  assert.equal(runIds.size, runsInsert.rows.length, "hvert run skal have sit EGET unikke id");

  const scoresInsert = supabase.__writes.find((w) => w.table === "race_simulation_rider_scores" && w.op === "insert");
  assert.ok(scoresInsert, "race_simulation_rider_scores blev ikke skrevet");
  assert.ok(scoresInsert.rows.length > 0);
  for (const row of scoresInsert.rows) {
    assert.ok(runIds.has(row.run_id), `rider_score.run_id ${row.run_id} matcher ikke noget runs-insert-id`);
    assert.ok(typeof row.rider_id === "string");
    assert.ok(Number.isInteger(row.rank) && row.rank >= 1);
    assert.ok(row.components && typeof row.components === "object");
  }
});

// #2351: Race v3 salt — provably-fair seed-salt på resultat-seeds. Uden env sat
// forbliver adfærden identisk til før (ingen salt_version-nøgle på insert-rows,
// legacy-kompatibelt med prod FØR migrationen er applied). Med salt-env sat
// stempler runs deres salt_version og seedet afviger fra det usaltede seed.
const SALT_ENV_KEYS = ["RACE_ENGINE_SEED_SALT", "RACE_ENGINE_SEED_SALT_VERSION"];
function clearSaltEnv() {
  for (const k of SALT_ENV_KEYS) delete process.env[k];
}

test("#2351 simulateRace: uden salt-env har race_simulation_runs-insert IKKE salt_version-nøglen", async () => {
  clearSaltEnv();
  try {
    const supabase = makeSupabase({
      race_stage_profiles: STAGES_3,
      ...cannedField(),
      race_points: [],
    });
    await simulateRace({
      supabase,
      race: STAGE_RACE,
      applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
      recomputeRaceDays: async () => {},
    });
    const insert = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert");
    assert.ok(insert, "race_simulation_runs blev ikke skrevet");
    for (const row of insert.rows) {
      assert.ok(!("salt_version" in row), "salt_version-nøgle må IKKE være til stede uden salt-env (prod-kompatibilitet før migration)");
    }
  } finally {
    clearSaltEnv();
  }
});

test("#2351 simulateRace: med salt-env sat har rows salt_version=1 og seedet afviger fra usaltet seed", async () => {
  clearSaltEnv();
  try {
    process.env.RACE_ENGINE_SEED_SALT = "test-salt-for-raceRunner";
    const supabase = makeSupabase({
      race_stage_profiles: STAGES_3,
      ...cannedField(),
      race_points: [],
    });
    await simulateRace({
      supabase,
      race: STAGE_RACE,
      applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
      recomputeRaceDays: async () => {},
    });
    const insert = supabase.__writes.find((w) => w.table === "race_simulation_runs" && w.op === "insert");
    assert.ok(insert, "race_simulation_runs blev ikke skrevet");
    assert.ok(insert.rows.length > 0);
    for (const row of insert.rows) {
      assert.equal(row.salt_version, 1);
      const unsaltedSeed = stableSeed(`${STAGE_RACE.id}:${row.stage_number}`);
      assert.notEqual(row.seed, unsaltedSeed, `etape ${row.stage_number}: saltet seed skal afvige fra usaltet seed`);
    }
  } finally {
    clearSaltEnv();
  }
});

// #1187 · Board-weekend-wiring: simulateRace kalder processBoardWeekend med
// race-days FØR (checkpoint-udgangspunkt) og EFTER (ny værdi fra recompute).
test("simulateRace: kalder processBoardWeekend med prev/ny race-days (#1187)", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
    seasons: [{ id: STAGE_RACE.season_id, number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  });
  const boardCalls = [];
  await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async (args) => { boardCalls.push(args); return { boards_updated: 1 }; },
  });
  assert.equal(boardCalls.length, 1, "processBoardWeekend skal kaldes når sæsonen findes");
  assert.equal(boardCalls[0].previousRaceDaysCompleted, 9);
  assert.equal(boardCalls[0].season.race_days_completed, 12, "ny værdi fra recompute");
  assert.equal(boardCalls[0].season.id, STAGE_RACE.season_id);
  // #1451 · race-kontekst til event-loggen.
  assert.equal(boardCalls[0].race.id, STAGE_RACE.id);
});

// #5692 supersedes the synchronous #3193 snapshot-order contract: saved results
// and notifications publish immediately; global views drain in the background.
test("simulateRace: publishes results before background global ranking refresh (#5692)", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-10-06T12:00:00Z") });
  const supabase = makeSupabase({ race_stage_profiles: STAGES_3, ...cannedField(), race_points: [] });
  const order = [];
  const originalRpc = supabase.rpc;
  supabase.rpc = (name, args) => {
    order.push(`rpc:${name}`);
    if (name === "get_ranking_refresh_work_state") return Promise.resolve({ data: { pending: true, pending_age_ms: 0, last_completed_at: null }, error: null });
    if (name === "claim_ranking_refresh_work") return Promise.resolve({ data: { status: "claimed", token: args.p_token, target_version: "1" }, error: null });
    if (["renew_ranking_refresh_work", "finish_ranking_refresh_work"].includes(name)) return Promise.resolve({ data: true, error: null });
    return originalRpc(name, args);
  };
  const report = await simulateRace({
    supabase, race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => { order.push("applyRaceResults"); return { rowsImported: resultRows.length }; },
    recomputeRaceDays: async () => { order.push("recomputeRaceDays"); return 1; },
    notifyDiscord: async () => { order.push("notifyDiscord"); },
    notifyInApp: async () => { order.push("notifyInApp"); },
  });
  assert.ok(report.rowsImported > 0);
  assert.deepEqual(order, ["rpc:find_spent_race_days", "applyRaceResults", "recomputeRaceDays", "notifyDiscord", "notifyInApp"]);
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order.filter(value => value.startsWith("rpc:refresh_")), [
    "rpc:refresh_rider_rankings_mv", "rpc:refresh_team_standings_ext_mv", "rpc:refresh_team_race_points_mv",
    "rpc:refresh_global_rank_mv", "rpc:refresh_youth_rider_rankings_mv",
  ]);
  assert.ok(order.indexOf("rpc:finish_ranking_refresh_work") > order.indexOf("notifyInApp"));
});

test("simulateRace: processBoardWeekend-fejl vælter ikke afviklingen (#1187)", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
    seasons: [{ id: STAGE_RACE.season_id, number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  });
  const report = await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 12,
    processBoardWeekend: async () => { throw new Error("board boom"); },
  });
  assert.ok(report.rowsImported > 0, "afviklingen skal fuldføre selv om board-wiring fejler");
});

// ── simulateRace dryRun (#1102) ───────────────────────────────────────────────
test("simulateRace dryRun: returnerer preview uden DB-writes", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
    seasons: [{ id: STAGE_RACE.season_id, number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  });
  const result = await simulateRace({
    supabase,
    race: STAGE_RACE,
    dryRun: true,
    applyRaceResults: async () => { throw new Error("må ikke kaldes i dryRun"); },
    recomputeRaceDays: async () => { throw new Error("må ikke kaldes i dryRun"); },
    processBoardWeekend: async () => { throw new Error("må ikke kaldes i dryRun"); },
  });
  // Korrekt preview-form.
  assert.equal(result.dryRun, true);
  assert.ok(result.rows > 0, "rows skal være > 0");
  assert.ok(Array.isArray(result.stageWinners) && result.stageWinners.length === 3, "3 etapevindere");
  assert.ok(Array.isArray(result.gcPodium) && result.gcPodium.length === 3, "3 gc-podium");
  assert.equal(result.gcPodium[0].rank, 1);
  // NULPUNKT: ingen muterende DB-operationer (delete/insert/update).
  const mutating = supabase.__writes.filter((w) => ["insert", "update", "delete"].includes(w.op));
  assert.equal(mutating.length, 0, `dryRun må ikke skrive til DB — fandt: ${JSON.stringify(mutating)}`);
});

test("simulateRace dryRun: tomt startfelt auto-fills i hukommelse uden insert (#1102)", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    race_entries: [], // tomt → auto-fill-sti
    teams: [
      { id: "T1", is_test_account: false, is_frozen: false },
      { id: "T2", is_test_account: false, is_frozen: false },
    ],
    riders: FIELD_ENTRANTS.map((e) => ({ id: e.rider_id, team_id: e.rider_id.startsWith("b") ? "T2" : "T1", firstname: e.rider_id, lastname: "", is_u25: e.is_u25 })),
    rider_derived_abilities: FIELD_ENTRANTS.map((e) => ({ rider_id: e.rider_id, ...e.abilities })),
    race_points: [],
  });
  const result = await simulateRace({
    supabase,
    race: STAGE_RACE,
    dryRun: true,
    applyRaceResults: async () => { throw new Error("må ikke kaldes i dryRun"); },
    recomputeRaceDays: async () => { throw new Error("må ikke kaldes i dryRun"); },
  });
  assert.equal(result.dryRun, true);
  assert.ok(result.rows > 0, "rows skal være > 0 selv med auto-fill");
  // NULPUNKT: ingen race_entries insert — hverken auto-fill eller andet.
  const inserts = supabase.__writes.filter((w) => w.table === "race_entries" && w.op === "insert");
  assert.equal(inserts.length, 0, "dryRun må ikke indsætte i race_entries");
  // Ingen muterende operationer overhovedet.
  const mutating = supabase.__writes.filter((w) => ["insert", "update", "delete"].includes(w.op));
  assert.equal(mutating.length, 0, `dryRun-auto-fill må ikke skrive til DB — fandt: ${JSON.stringify(mutating)}`);
});

// ── simulateRace race fatigue (#1306 B3) ─────────────────────────────────────

test("simulateRace: dryRun=true → applyFatigue kaldes IKKE", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
  });
  let fatigueCalls = 0;
  const result = await simulateRace({
    supabase,
    race: STAGE_RACE,
    dryRun: true,
    applyRaceResults: async () => { throw new Error("må ikke kaldes i dryRun"); },
    recomputeRaceDays: async () => { throw new Error("må ikke kaldes i dryRun"); },
    applyFatigue: async () => { fatigueCalls++; return { updated: 0 }; },
  });
  assert.equal(result.dryRun, true);
  assert.equal(fatigueCalls, 0, "applyFatigue må ikke kaldes ved dryRun=true");
});

test("simulateRace: persisted run → applyFatigue kaldt én gang pr. etape med korrekt profileType", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
    seasons: [{ id: STAGE_RACE.season_id, number: 2, status: "active", race_days_completed: 5, race_days_total: 60 }],
  });
  const fatigueCalls = [];
  await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 8,
    applyFatigue: async ({ riderIds, profileType }) => {
      fatigueCalls.push({ riderIds: riderIds.slice().sort(), profileType });
      return { updated: riderIds.length };
    },
  });
  // Ét kald pr. etape (3 etaper i STAGES_3).
  assert.equal(fatigueCalls.length, STAGES_3.length, `forventet ${STAGES_3.length} fatigue-kald, fik ${fatigueCalls.length}`);
  // Profile-typer matcher STAGES_3 i rækkefølge.
  const expectedProfiles = STAGES_3.map((s) => s.profile_type);
  assert.deepEqual(fatigueCalls.map((c) => c.profileType), expectedProfiles);
  // Alle entrant-ryttere er med i hvert kald.
  const expectedIds = FIELD_ENTRANTS.map((e) => e.rider_id).sort();
  for (const call of fatigueCalls) {
    assert.deepEqual(call.riderIds, expectedIds, "riderIds matcher ikke entrants");
  }
});

test("simulateRace: applyFatigue-fejl vælter ikke afviklingen (#1306)", async () => {
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3,
    ...cannedField(),
    race_points: [],
  });
  const report = await simulateRace({
    supabase,
    race: STAGE_RACE,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 8,
    applyFatigue: async () => { throw new Error("fatigue boom"); },
  });
  assert.ok(report.rowsImported > 0, "finalization skal fuldføre selv om applyFatigue kaster");
});

// ── #5645 (Y4): præmievagt ved kilden ────────────────────────────────────────
// Ungdomsløb (races.squad = u23/junior) udbetaler ingen præmiepenge i v1. Point er
// sportsdata og uændrede; kun prize_money nulstilles. Senior: bit-identisk.
test("#5645 buildRaceResults: seniorløb (squad 'senior' eller udeladt) er bit-identisk", () => {
  const base = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  const senior = buildRaceResults({ race: { ...STAGE_RACE, squad: "senior" }, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  assert.deepEqual(senior.resultRows, base.resultRows);
  const paid = base.resultRows.filter((r) => r.prize_money > 0);
  assert.ok(paid.length > 0, "fixture giver præmier i et seniorløb");
  for (const r of paid) assert.equal(r.prize_money, r.points_earned * PRIZE_PER_POINT);
});

for (const squad of ["u23", "junior"]) {
  test(`#5645 buildRaceResults: ${squad}-løb giver prize_money = 0 på hver række, point uændrede`, () => {
    const base = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
    const youth = buildRaceResults({ race: { ...STAGE_RACE, squad }, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
    // #7031: ungdomsløb har intet ungdomsklassement; sammenlign uden det.
    const baseRows = base.resultRows.filter((r) => r.result_type !== "young" && r.result_type !== "young_day");
    assert.equal(youth.resultRows.length, baseRows.length);
    for (const r of youth.resultRows) assert.equal(r.prize_money, 0, `${r.result_type} rank ${r.rank} bar en præmie`);
    assert.deepEqual(
      youth.resultRows.map((r) => r.points_earned),
      baseRows.map((r) => r.points_earned),
      "point er uændrede",
    );
  });
}

test("#5645 buildStageRowsAccumulated: u23-løb giver prize_money = 0 (etape-for-etape-stien)", () => {
  const stagesSorted = [...STAGES_3].sort((a, b) => a.stage_number - b.stage_number);
  const { resultRows } = buildStageRowsAccumulated({
    race: { ...STAGE_RACE, squad: "u23" }, stagesSorted, stageIndex: 0, entrants: ENTRANTS, pointsLookup: POINTS,
  });
  assert.ok(resultRows.length > 0);
  assert.ok(resultRows.some((r) => r.points_earned > 0), "fixture giver point");
  for (const r of resultRows) assert.equal(r.prize_money, 0);
});

// ── #5675 (Y7-opfølgning): raceRunner kalder refreshYouthStandings efter et ────
// ungdomsløbs etape, samme sted som seniorstillingen (updateStandings) opdateres.
// riderEligibility.isEligibleRider kræver rider.squad === race.squad for et
// ungdomsløb (#5645/#5647) — canned riders skal derfor bære truppen, ellers
// filtreres hele feltet væk og simulateStageByIndex kaster "No start list".
function cannedForStage(race, extra = {}) {
  const field = cannedField();
  const squad = race.squad && race.squad !== "senior" ? race.squad : undefined;
  return makeSupabase({
    race_stage_profiles: STAGES_3,
    ...field,
    // #6964: alder afgør ungdomsløb — sæson 2 (referenceår 2027): fødselsdato inden for truppens grænse.
    riders: squad ? field.riders.map((r) => ({ ...r, squad, birthdate: squad === "junior" ? "2010-01-01" : "2006-01-01" })) : field.riders,
    race_points: [],
    races: [{ id: race.id, ...race }],
    seasons: [{ id: race.season_id, number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
    ...extra,
  });
}
import { decodeSnapshot } from "./engineInputSnapshot1857.js";

for (const reason of ["spent", "settled"]) test("#9667: a released " + reason + " captain no longer blocks the normal role", async () => {
  const race = { ...STAGE_RACE, id: "released", season_id: "season", race_class: "ProSeries", stages_completed: 0 };
  const data = cannedField();
  data.race_entries = data.race_entries.filter(e => e.team_id === "B");
  data.race_entries.push({ rider_id: "out", team_id: "A", race_role: "captain" });
  data.riders.push({ id: "out", team_id: "A" });
  data.teams = ["A", "B"].map(id => ({ id, is_ai: false, is_frozen: false }));
  const supabase = cannedForStage(race, data);
  supabase.rpc = async name => ({ data: name === "find_spent_race_days" && reason === "spent"
    ? [{ rider_id: "out", game_day: 1, race_id: "previous" }] : [], error: null });
  await loadEntrantsForRace({ supabase, race, today: "2026-10-28",
    loadSettledRiderIds: async () => new Set(reason === "settled" ? ["out"] : []) });
  const supplement = supabase.__writes.find(w => w.table === "race_entries" && w.op === "insert");
  assert.equal(supplement.rows.filter(e => e.team_id === "A" && e.race_role === "captain").length, 1);
  assert.ok(!supplement.rows.some(e => e.start_rescue_role));
});

test("#9667: later injury cannot promote a helper if the original also started", async () => {
  const race = { ...STAGE_RACE, stages_completed: 1 };
  const data = cannedField();
  const [starter, original] = data.race_entries.filter(e => e.team_id === "A");
  Object.assign(starter, { race_role: "helper", start_rescue_role: "captain" });
  original.race_role = "captain";
  data.rider_condition = [{ rider_id: original.rider_id, injured_until: "2999-01-01" }];
  const supabase = cannedForStage(race, data);
  const field = await loadEntrantsForRace({ supabase, race, today: "2026-10-28", allowAutofill: false,
    readStartField: async () => ({ stage_number: 1, entrant_snapshot: data.race_entries.map(e => e.rider_id) }) });
  assert.equal(field.find(e => e.rider_id === starter.rider_id)?.race_role, "helper");
});

test("#9667: spent injured captain, interrupted start, retry and next stage", async () => {
  const race = { ...STAGE_RACE, id: "rescue", season_id: "season", race_class: "ProSeries", stages_completed: 0 };
  const data = cannedField();
  data.race_entries = data.race_entries.filter(e => e.team_id === "B");
  const original = { rider_id: "out", team_id: "A", race_role: "captain" };
  data.race_entries.push(original);
  data.riders.push({ id: "out", team_id: "A", firstname: "Original", lastname: "" });
  data.teams = ["A", "B"].map(id => ({ id, is_ai: false, is_frozen: false }));
  data.rider_condition = [{ rider_id: "out", injured_until: "2999-01-01" }];
  const now = new Date("2026-10-28T15:00:00Z");
  const commits = [];
  const attempt = async stageIndex => {
    const supabase = cannedForStage(race, data);
    const from = supabase.from;
    supabase.from = table => {
      const q = from(table);
      q.lt = q.lte = q.neq = q.not = () => q;
      if (table === "race_entries") q.insert = async rows => {
        if (rows.some(e => e.team_id === "A" && e.race_role === "captain")) throw Error("uq_race_entries_captain");
        data.race_entries.push(...structuredClone(rows));
        throw Error("stop after supplement");
      };
      return q;
    };
    supabase.rpc = async name => ({ data: name === "find_spent_race_days"
      ? [{ rider_id: "out", game_day: 1, race_id: "previous" }] : null, error: null });
    const result = await simulateStageByIndex({ supabase, race: { ...race, stages_completed: stageIndex }, now,
      stageIndex, ...STAGE_DEPS, applyStageResult: async (_, p) => {
        commits.push(p.stageNumber);
        assert.ok(!p.resultRows.some(r => r.rider_id === "out"));
        data.race_results = p.resultRows;
        return { lockWon: true, rowsImported: p.resultRows.length };
      } });
    const run = supabase.__writes.find(w => w.table === "race_simulation_runs" && w.op === "insert");
    assert.ok(run);
    const input = supabase.__writes.find(w => w.table === "race_stage_engine_inputs" && w.op === "upsert");
    const actual = decodeSnapshot(input.obj.find(row => row.stage_number === stageIndex + 1)).args.entrants;
    assert.equal(actual.find(e => e.rider_id === rescue.rider_id)?.race_role, "captain");
    if (!stageIndex) data.race_simulation_runs = run.rows;
    const field = await loadEntrantsForRace({ supabase, race, allowAutofill: false,
      persist: false, today: "2026-10-28", startField: stageIndex ? run.rows[0].entrant_snapshot : null });
    assert.equal(field.find(e => e.rider_id === rescue.rider_id)?.race_role, "captain");
    return result;
  };
  await assert.rejects(attempt(0), /stop after supplement/);
  const rescue = data.race_entries.find(e => e.start_rescue_role === "captain");
  assert.ok(rescue);
  assert.equal((await attempt(0)).entrants, 12);
  assert.equal(data.race_simulation_runs[0].entrant_snapshot.length, 12);
  data.rider_condition = [];
  assert.equal((await attempt(1)).entrants, 12);
  assert.deepEqual(commits, [1, 2]);
  assert.equal(original.race_role, "captain");
  assert.equal(data.race_entries.length, 13);
});

const STAGE_DEPS = {
  recomputeRaceDays: async () => 12,
  processBoardWeekend: async () => ({}),
  applyFatigue: async () => ({ updated: 0 }),
  updateStandings: async () => {},
  // Bypasser den generiske rpc()-mock (der ikke kender apply_stage_result's
  // jsonb-svarform og derfor ville tabe låsen) — samme mønster som
  // raceRunnerStage.test.js's captureStageResult().
  applyStageResult: async (_client, { resultRows }) => ({ lockWon: true, rowsImported: resultRows.length }),
};

test("#5675 simulateStageByIndex: ungdomsløb (squad u23) kalder refreshYouthStandings med løbet, samme sted som seniorstillingen", async () => {
  const race = { ...STAGE_RACE, id: "race-y23-1", squad: "u23" };
  const supabase = cannedForStage(race);
  const calls = [];
  await simulateStageByIndex({
    supabase, race, stageIndex: 0, // første (og for et 3-etapers løb ikke-final) etape
    ...STAGE_DEPS,
    refreshYouthStandings: async (args) => { calls.push(args); return { status: "updated" }; },
  });
  assert.equal(calls.length, 1, "refreshYouthStandings skal kaldes præcis én gang for et ungdomsløb");
  assert.equal(calls[0].race.id, race.id, "kaldet skal bære løbet (id/season_id/squad)");
  assert.equal(calls[0].race.squad, "u23");
  assert.equal(calls[0].race.season_id, race.season_id);
});

test("#5675 simulateStageByIndex: seniorløb kalder ALDRIG refreshYouthStandings", async () => {
  const race = { ...STAGE_RACE, id: "race-senior-5675", squad: "senior" };
  const supabase = cannedForStage(race);
  let called = false;
  await simulateStageByIndex({
    supabase, race, stageIndex: 0,
    ...STAGE_DEPS,
    refreshYouthStandings: async () => { called = true; return { status: "updated" }; },
  });
  assert.equal(called, false, "refreshYouthStandings må ikke kaldes for et seniorløb");
});

test("#5675 simulateStageByIndex: fejl i refreshYouthStandings logges, men stopper ikke finaliseringen", async () => {
  const race = { ...STAGE_RACE, id: "race-y-junior-5675", squad: "junior" };
  const supabase = cannedForStage(race);
  const result = await simulateStageByIndex({
    supabase, race, stageIndex: 0,
    ...STAGE_DEPS,
    refreshYouthStandings: async () => { throw new Error("youth standings boom"); },
  });
  // Finaliseringen fuldførte (run-snapshot persisteret) selvom refresh kastede.
  assert.ok(
    supabase.__writes.some((w) => w.table === "race_simulation_runs" && w.op === "insert"),
    "finaliseringen skal fortsætte forbi en fejlet youth-standings-refresh",
  );
  assert.equal(result.skipped, undefined, "et fejlet refresh må ikke rapporteres som skip");
});

// ── #5675 (CodeRabbit-fund): simulateRace — heldags-/endagsløbs-stien kalder ──
// IKKE simulateStageByIndex, og har derfor sit eget refreshYouthStandings-kald
// (se raceRunner.js lige efter applyRaceResults). Samme tre garantier som
// stage-stien ovenfor, bevist her mod den anden funktion.
test("#5675 simulateRace: ungdomsløb (squad u23) kalder refreshYouthStandings med løbet, efter applyRaceResults", async () => {
  const race = { ...STAGE_RACE, id: "race-y23-whole-5675", squad: "u23" };
  const supabase = cannedForStage(race);
  const calls = [];
  await simulateRace({
    supabase, race,
    applyRaceResults: async ({ resultRows }) => { calls.push("applyRaceResults"); return { rowsImported: resultRows.length }; },
    recomputeRaceDays: async () => 1,
    refreshYouthStandings: async (args) => { calls.push(args); return { status: "updated" }; },
  });
  assert.equal(calls[0], "applyRaceResults", "refreshYouthStandings skal ske EFTER applyRaceResults");
  assert.equal(calls.length, 2, "refreshYouthStandings skal kaldes præcis én gang for et ungdomsløb");
  assert.equal(calls[1].race.id, race.id, "kaldet skal bære løbet (id/season_id/squad)");
  assert.equal(calls[1].race.squad, "u23");
});

test("#5675 simulateRace: seniorløb kalder ALDRIG refreshYouthStandings", async () => {
  const race = { ...STAGE_RACE, id: "race-senior-whole-5675", squad: "senior" };
  const supabase = cannedForStage(race);
  let called = false;
  await simulateRace({
    supabase, race,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 1,
    refreshYouthStandings: async () => { called = true; return { status: "updated" }; },
  });
  assert.equal(called, false, "refreshYouthStandings må ikke kaldes for et seniorløb");
});

test("#5675 simulateRace: fejl i refreshYouthStandings logges, men stopper ikke afviklingen", async () => {
  const race = { ...STAGE_RACE, id: "race-y-junior-whole-5675", squad: "junior" };
  const supabase = cannedForStage(race);
  const report = await simulateRace({
    supabase, race,
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 1,
    refreshYouthStandings: async () => { throw new Error("youth standings boom"); },
  });
  // status=completed sat selvom refresh kastede.
  const upd = supabase.__writes.find((w) => w.table === "races" && w.op === "update");
  assert.equal(upd.obj.status, "completed", "afviklingen skal fuldføre forbi en fejlet youth-standings-refresh");
  assert.equal(report.stages, 3);
});

test("race-day training owns recovery in full-race prediction and persistence", async () => {
  const stages = STAGES_3.map((s, i) => ({ ...s, game_day: i * 5 + 1 }));
  const expected = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS, trainingOwnsRecovery: true });
  const withGaps = buildRaceResults({ race: STAGE_RACE, stages, entrants: ENTRANTS, pointsLookup: POINTS, trainingOwnsRecovery: true });
  assert.deepEqual(withGaps.resultRows, expected.resultRows);
  const supabase = makeSupabase({
    race_stage_profiles: stages,
    ...cannedField(),
    race_points: [],
    app_config: [{ key: "training_tick_per_race_day", value: "on" }, { key: "training_condition_per_date", value: "on" }],
    race_stage_schedule:stages.map(stage=>({race_id:STAGE_RACE.id,stage_number:stage.stage_number,game_day:stage.game_day,scheduled_at:'2026-09-29T09:00:00Z'})),
    seasons: [{ id: STAGE_RACE.season_id, number: 2, status: "active", race_days_completed: 5, race_days_total: 60 }],
  });
  let recoveryCalls = 0;
  await simulateRace({ supabase, race: STAGE_RACE,
    loadStageGameDays: async () => new Map(stages.map(s => [s.stage_number, s.game_day])),
    applyRaceResults: async ({ resultRows }) => ({ rowsImported: resultRows.length }),
    recomputeRaceDays: async () => 8,
    applyFatigue: async () => ({ updated: 0 }),
    applyGrandTourRestDayFatigue: async () => { recoveryCalls++; },
  });
  assert.equal(recoveryCalls, 0);
});

test('normalized single-race ledger failure precedes results and completion; retry commits once',async()=>{
  const supabase=makeSupabase({race_stage_profiles:[STAGES_3[0]],...cannedField(),app_config:[{key:'training_condition_per_date',value:'on'},{key:'training_tick_per_race_day',value:'on'}],race_points:[]});
  const race={...STAGE_RACE,id:'single-ledger-retry',race_type:'single',stages:1,status:'scheduled'};
  let attempts=0,resultWrites=0;
  const keys=new Set();
  const args={supabase,race,checkV3Enabled:async()=>false,checkV4Enabled:async()=>false,
    applyFatigue:async({raceId,stageNumber,riderIds})=>{attempts++;if(attempts===1)throw new Error('ledger offline');for(const id of riderIds)keys.add(`${raceId}:${stageNumber}:${id}`);},
    applyRaceResults:async({resultRows})=>{resultWrites++;return {rowsImported:resultRows.length};},recomputeRaceDays:async()=>1};
  await assert.rejects(simulateRace(args),/ledger offline/);
  assert.equal(resultWrites,0);
  assert.equal(supabase.__writes.some(row=>row.table==='race_simulation_runs'&&row.op==='delete'),false,'normalized snapshots are never deleted before retry');
  assert.equal(supabase.__writes.some(row=>row.table==='races'&&row.obj?.status==='completed'),false);
  await simulateRace(args);
  assert.equal(resultWrites,1);
  assert.equal(keys.size,FIELD_ENTRANTS.length);
  assert.equal(attempts,2);
});

test('normal normalized full-race execution rejects multiple canonical dates before writes',async()=>{
  const supabase=makeSupabase({race_stage_profiles:STAGES_3,...cannedField(),app_config:[{key:'training_condition_per_date',value:'on'},{key:'training_tick_per_race_day',value:'on'}],race_points:[],race_stage_schedule:STAGES_3.map((stage,index)=>({race_id:STAGE_RACE.id,stage_number:stage.stage_number,game_day:index,scheduled_at:index===2?'2026-09-30T09:00:00Z':'2026-09-29T09:00:00Z'}))});
  await assert.rejects(simulateRace({supabase,race:STAGE_RACE,checkV3Enabled:async()=>false,checkV4Enabled:async()=>false,applyFatigue:async()=>({updated:0}),applyRaceResults:async()=>({rowsImported:0}),recomputeRaceDays:async()=>1}),/single canonical date/);
  assert.equal(supabase.__writes.length,0);
});

test('#6984: condition_model_v2 rejects multi-stage full simulation before writes (stage by stage only)',async()=>{
  const sched=STAGES_3.map((stage,index)=>({race_id:STAGE_RACE.id,stage_number:stage.stage_number,game_day:index,scheduled_at:'2026-11-01T09:00:00Z'}));
  const flags=[{key:'training_condition_per_date',value:'on'},{key:'training_tick_per_race_day',value:'on'},{key:'condition_model_v2',value:'on'}];
  const supabase=makeSupabase({race_stage_profiles:STAGES_3,...cannedField(),app_config:flags,race_points:[],race_stage_schedule:sched});
  let resultWrites=0;
  await assert.rejects(simulateRace({supabase,race:STAGE_RACE,checkV3Enabled:async()=>false,checkV4Enabled:async()=>false,applyFatigue:async()=>({updated:0}),applyRaceResults:async()=>{resultWrites++;return {rowsImported:0};},recomputeRaceDays:async()=>1}),/condition_model_v2: multi-stage full simulation/);
  assert.equal(resultWrites,0);
  assert.equal(supabase.__writes.some(row=>row.table==='race_simulation_runs'),false);
});

// #7031 (ejer 21/10): intet ungdomsklassement i U23- og juniorløb. Seniorløb uændrede,
// og resten af resultatet (etaper, GC, point, bjerg, hold) er byte-identisk.
test("#7031 buildRaceResults: U23/junior skriver hverken young eller young_day; resten er uændret", () => {
  // prize_money er 0 i ungdomsløb (#5645), så den sammenlignes ikke her.
  const strip = (rows) => rows.filter((r) => r.result_type !== "young" && r.result_type !== "young_day").map(({ prize_money: _prize, ...r }) => r);
  const senior = buildRaceResults({ race: STAGE_RACE, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
  assert.ok(rowsBy(senior.resultRows, "young_day").length > 0, "seniorløb har stadig ungdomsklassementet");
  assert.ok(rowsBy(senior.resultRows, "young").length > 0);
  for (const squad of ["u23", "junior"]) {
    const youth = buildRaceResults({ race: { ...STAGE_RACE, squad }, stages: STAGES_3, entrants: ENTRANTS, pointsLookup: POINTS });
    assert.equal(rowsBy(youth.resultRows, "young").length, 0, `${squad}: ingen young`);
    assert.equal(rowsBy(youth.resultRows, "young_day").length, 0, `${squad}: ingen young_day`);
    assert.deepEqual(youth.resultRows.map(({ prize_money: _prize, ...r }) => r), strip(senior.resultRows), `${squad}: alt andet byte-identisk`);
  }
});

test("#7031 buildStageRowsAccumulated: etape-for-etape-stien følger samme regel", () => {
  const args = { stagesSorted: STAGES_3, stageIndex: 0, pointsLookup: POINTS, priorStageRows: [], entrants: ENTRANTS.map((e) => ({ ...e, fatigue: 0 })) };
  const senior = buildStageRowsAccumulated({ ...args, race: STAGE_RACE });
  const youth = buildStageRowsAccumulated({ ...args, race: { ...STAGE_RACE, squad: "junior" } });
  assert.ok(rowsBy(senior.resultRows, "young_day").length > 0);
  assert.equal(rowsBy(youth.resultRows, "young_day").length, 0);
  const noPrize = (rows) => rows.map(({ prize_money: _prize, ...r }) => r);
  assert.deepEqual(noPrize(youth.resultRows), noPrize(senior.resultRows.filter((r) => r.result_type !== "young_day")));
});

// ── #9205 / #6490: intet felt ved første start → løbet aflyses varigt ──────────
// Junior-løb med senior-ryttere: riderEligibility filtrerer hele feltet væk (se
// #5675-noten ovenfor), præcis prod-formen 4/12 (alle hold under feltgulvet).
// AGENTS rule 16: the #9205 stage calls run on a fixed clock, never the wall-clock default.
const NOW_9205 = new Date("2026-12-04T14:21:00Z");
function emptyFieldRace(id) {
  const race = { ...STAGE_RACE, id, squad: "junior" };
  const supabase = makeSupabase({
    race_stage_profiles: STAGES_3, ...cannedField(), race_points: [],
    races: [{ id: race.id, ...race }],
    seasons: [{ id: race.season_id, number: 2, status: "active", race_days_completed: 9, race_days_total: 60 }],
  });
  return { race, supabase };
}

test("#9205 simulateStageByIndex: tomt felt ved etape 1 aflyser løbet i stedet for at kaste", async () => {
  const { race, supabase } = emptyFieldRace("race-empty-9205-a");
  const calls = [];
  const result = await simulateStageByIndex({
    supabase, race, stageIndex: 0, now: NOW_9205, ...STAGE_DEPS,
    cancelEmptyRace: async (args) => { calls.push(args.race.id); return true; },
  });
  assert.deepEqual(calls, [race.id]);
  assert.equal(result.cancelled, true);
  assert.equal(result.rowsImported, 0);
  assert.ok(!supabase.__writes.some((w) => w.table === "race_simulation_runs"), "ingen etape-kørsel skrives for et aflyst løb");
});

test("#9205 simulateStageByIndex: afviser RPC'en aflysningen, kastes 'No start list' som før", async () => {
  const { race, supabase } = emptyFieldRace("race-empty-9205-b");
  await assert.rejects(
    simulateStageByIndex({ supabase, race, stageIndex: 0, now: NOW_9205, ...STAGE_DEPS, cancelEmptyRace: async () => false }),
    /No start list for race race-empty-9205-b/,
  );
});

test("#9205 simulateStageByIndex: dry-run aflyser aldrig", async () => {
  const { race, supabase } = emptyFieldRace("race-empty-9205-c");
  let called = false;
  await assert.rejects(
    simulateStageByIndex({ supabase, race, stageIndex: 0, now: NOW_9205, dryRun: true, ...STAGE_DEPS, cancelEmptyRace: async () => { called = true; return true; } }),
    /No start list/,
  );
  assert.equal(called, false);
});

test("#9205 simulateRace: tomt felt aflyser hele løbet; ingen resultater skrives", async () => {
  const { race, supabase } = emptyFieldRace("race-empty-9205-d");
  let applied = false;
  const report = await simulateRace({
    supabase, race,
    applyRaceResults: async () => { applied = true; return { rowsImported: 0 }; },
    recomputeRaceDays: async () => 1,
    cancelEmptyRace: async () => true,
  });
  assert.equal(report.cancelled, true);
  assert.equal(applied, false);
});
