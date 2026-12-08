// Unit-tests for raceCalendar.js — ren read-model uden I/O.
// Kører med: node --test backend/lib/raceCalendar.test.js
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCalendarModel,
  buildGameDayDateMap,
  toCopenhagenISODate,
  splitISODate,
  calendarTerrainBucket,
  dominantProfileType,
  dominantCalendarBucket,
  tierToDivision,
  buildDivisionTree,
  toCalendarWireEntry,
} from "./raceCalendar.js";
import { selectionSizeForRace } from "./raceAutopick.js";

// ── toCopenhagenISODate / game_day → dato ────────────────────────────────────

test("toCopenhagenISODate projicerer UTC til Europe/Copenhagen-kalenderdag (sommertid)", () => {
  // 2026-06-28T06:00:00Z = CEST (UTC+2) → samme dato.
  assert.equal(toCopenhagenISODate(Date.parse("2026-06-28T06:00:00Z")), "2026-06-28");
  // 2026-06-27T23:30:00Z = 2026-06-28 01:30 CEST → ruller til NÆSTE dag i CET.
  assert.equal(toCopenhagenISODate(Date.parse("2026-06-27T23:30:00Z")), "2026-06-28");
});

test("buildGameDayDateMap mapper game_day til tidligste CET-dato", () => {
  const rows = [
    { race_id: "a", stage_number: 1, scheduled_at: "2026-06-28T08:00:00Z", game_day: 0 },
    { race_id: "a", stage_number: 2, scheduled_at: "2026-06-28T06:00:00Z", game_day: 0 },
    { race_id: "b", stage_number: 1, scheduled_at: "2026-06-29T06:00:00Z", game_day: 1 },
  ];
  const map = buildGameDayDateMap(rows);
  assert.equal(map.get(0), "2026-06-28");
  assert.equal(map.get(1), "2026-06-29");
});

test("buildGameDayDateMap ignorerer rækker uden game_day eller ugyldig timestamp", () => {
  const rows = [
    { race_id: "a", scheduled_at: "2026-06-28T06:00:00Z", game_day: null },
    { race_id: "b", scheduled_at: "not-a-date", game_day: 5 },
    { race_id: "c", scheduled_at: "2026-06-30T06:00:00Z", game_day: 2 },
  ];
  const map = buildGameDayDateMap(rows);
  assert.equal(map.size, 1);
  assert.equal(map.get(2), "2026-06-30");
});

test("splitISODate parser uden TZ-skred", () => {
  assert.deepEqual(splitISODate("2026-07-12"), { year: 2026, month: 7, day: 12 });
  assert.equal(splitISODate("garbage"), null);
  assert.equal(splitISODate(null), null);
});

// ── terræn-buckets ───────────────────────────────────────────────────────────

test("calendarTerrainBucket folder 9 profile_types til 6 viste buckets", () => {
  assert.equal(calendarTerrainBucket("flat"), "sprint");
  assert.equal(calendarTerrainBucket("rolling"), "sprint");
  // Brosten har egen bucket/glyf (#2605 — var tidligere umulig at skelne fra sprint).
  assert.equal(calendarTerrainBucket("cobbles"), "cobbles");
  assert.equal(calendarTerrainBucket("hilly"), "hilly");
  assert.equal(calendarTerrainBucket("classic"), "hilly");
  assert.equal(calendarTerrainBucket("mountain"), "mountain");
  assert.equal(calendarTerrainBucket("high_mountain"), "mountain");
  assert.equal(calendarTerrainBucket("itt"), "itt");
  // ttt = holdstart har egen bucket/glyf (skelnes fra enkeltstart, #1953).
  assert.equal(calendarTerrainBucket("ttt"), "ttt");
  assert.equal(calendarTerrainBucket("unknown"), "sprint"); // fallback
});

test("dominantCalendarBucket vælger hyppigste bucket med stabil tiebreak", () => {
  assert.equal(dominantCalendarBucket(["flat", "flat", "mountain"]), "sprint");
  assert.equal(dominantCalendarBucket(["mountain", "high_mountain", "flat"]), "mountain");
  // Tie sprint(1) vs mountain(1) → bucket-rækkefølge sprint vinder.
  assert.equal(dominantCalendarBucket(["flat", "mountain"]), "sprint");
  // Enkeltstart og holdstart er nu distinkte buckets (#1953).
  assert.equal(dominantCalendarBucket(["itt"]), "itt");
  assert.equal(dominantCalendarBucket(["ttt"]), "ttt");
  // Brosten er nu en distinkt bucket (#2605): flertal af brosten-etaper dominerer,
  // og tie cobbles(1) vs hilly(1) → bucket-rækkefølge cobbles vinder (før sprint/hilly).
  assert.equal(dominantCalendarBucket(["cobbles", "cobbles", "hilly"]), "cobbles");
  assert.equal(dominantCalendarBucket(["cobbles", "hilly"]), "cobbles");
  assert.equal(dominantCalendarBucket([]), null);
  assert.equal(dominantCalendarBucket(null), null);
});

// ── division-træ ─────────────────────────────────────────────────────────────

test("tierToDivision returnerer tier som divisionsnummer", () => {
  assert.equal(tierToDivision(1), 1);
  assert.equal(tierToDivision(4), 4);
  assert.equal(tierToDivision(null), null);
});

test("buildDivisionTree grupperer puljer pr. tier, sorteret", () => {
  const divisions = [
    { id: 3, tier: 2, pool_index: 1, label: "Division 2 — B" },
    { id: 1, tier: 1, pool_index: 0, label: "Division 1" },
    { id: 2, tier: 2, pool_index: 0, label: "Division 2 — A" },
  ];
  const tree = buildDivisionTree(divisions);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].division, 1);
  assert.equal(tree[1].division, 2);
  assert.deepEqual(tree[1].pools.map((p) => p.label), ["Division 2 — A", "Division 2 — B"]);
});

// ── buildCalendarModel (integration af de rene transforms) ───────────────────

const DIVISIONS = [
  { id: 1, tier: 1, pool_index: 0, label: "Division 1" },
  { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" },
  { id: 5, tier: 3, pool_index: 1, label: "Division 3 — B" },
];

function sampleInput(overrides = {}) {
  return {
    races: [
      { id: "r-single", name: "Grand Prix de Namur", race_type: "single", race_class: "ProSeries", stages: 1, status: "scheduled", league_division_id: 4, game_day_start: 0 },
      { id: "r-stage", name: "Tour des Hauts Plateaux", race_type: "stage_race", race_class: "WorldTour", stages: 8, status: "scheduled", league_division_id: 5, game_day_start: 2 },
    ],
    scheduleRows: [
      { race_id: "r-single", stage_number: 1, scheduled_at: "2026-06-28T06:00:00Z", game_day: 0 },
      { race_id: "r-stage", stage_number: 1, scheduled_at: "2026-06-30T06:00:00Z", game_day: 2 },
      { race_id: "r-stage", stage_number: 5, scheduled_at: "2026-07-01T06:00:00Z", game_day: 3 },
    ],
    profileRows: [
      { race_id: "r-single", stage_number: 1, profile_type: "flat" },
      { race_id: "r-stage", stage_number: 1, profile_type: "mountain" },
      { race_id: "r-stage", stage_number: 2, profile_type: "high_mountain" },
      { race_id: "r-stage", stage_number: 3, profile_type: "flat" },
    ],
    divisions: DIVISIONS,
    teamDivisionId: 4,
    teamEntryRaceIds: new Set(["r-single"]),
    teamLeaderRaceIds: new Set(["r-single"]),
    // #6959: fast "nu" foer alle schedule-raekker, saa lineupFrozen ikke afhaenger af kalenderen.
    now: new Date("2026-06-01T00:00:00Z"),
    ...overrides,
  };
}

test("buildCalendarModel placerer løb på game_day-startdato og beriger entry", () => {
  const { entries } = buildCalendarModel(sampleInput());
  assert.equal(entries.length, 2);

  const single = entries.find((e) => e.id === "r-single");
  assert.equal(single.date, "2026-06-28");
  assert.equal(single.gameDayStart, 0);
  assert.equal(single.gameDayEnd, 0);
  assert.equal(single.stages, 1);
  assert.equal(single.division, 3, "tier 3 → Division 3");
  assert.equal(single.poolLabel, "Division 3 — A");
  assert.equal(single.terrain, "sprint");
  assert.equal(single.isMine, true, "team pool 4 == race pool 4");
  assert.equal(single.leaderSet, true);
  assert.equal(single.entered, true);
});

test("buildCalendarModel udleder dominerende terræn + start/slut-dag for etapeløb", () => {
  const { entries } = buildCalendarModel(sampleInput());
  const stage = entries.find((e) => e.id === "r-stage");
  assert.equal(stage.gameDayStart, 2);
  assert.equal(stage.gameDayEnd, 3);
  assert.equal(stage.date, "2026-06-30");
  assert.equal(stage.stages, 8);
  // mountain(1) + high_mountain(1)=mountain(2) vs flat(1)=sprint → mountain dominerer.
  assert.equal(stage.terrain, "mountain");
  assert.equal(stage.isMine, false, "team pool 4 != race pool 5");
  assert.equal(stage.leaderSet, false);
});

test("buildCalendarModel: stageSchedule giver per-etape dato+tid+terræn fra scheduled_at", () => {
  const { entries } = buildCalendarModel(sampleInput());
  const stage = entries.find((e) => e.id === "r-stage");
  assert.equal(stage.stageSchedule.length, 2, "to scheduled etaper");
  assert.deepEqual(stage.stageSchedule[0], { stage: 1, date: "2026-06-30", time: "08:00", terrain: "mountain", profileType: "mountain" });
  assert.deepEqual(stage.stageSchedule[1], { stage: 5, date: "2026-07-01", time: "08:00", terrain: null, profileType: null });
  const single = entries.find((e) => e.id === "r-single");
  assert.deepEqual(single.stageSchedule, [{ stage: 1, date: "2026-06-28", time: "08:00", terrain: "sprint", profileType: "flat" }]);
});

test("#6683 buildCalendarModel: terrainProfile er løbets dominerende profile_type (ikon), stageSchedule bærer etapens egen", () => {
  const { entries } = buildCalendarModel(sampleInput());
  assert.equal(entries.find((e) => e.id === "r-single").terrainProfile, "flat");
  // mountain(1) + high_mountain(1) = mountain-bucket dominerer; tie → første etape.
  assert.equal(entries.find((e) => e.id === "r-stage").terrainProfile, "mountain");
  assert.equal(dominantProfileType([]), null);
  assert.equal(dominantProfileType(["flat", "high_mountain", "high_mountain"]), "high_mountain");
  assert.equal(dominantProfileType(["rolling", "rolling", "hilly"]), "rolling", "rolling foldes til sprint-bucketen men beholder sin egen type");
});

test("#6683 calendarTerrainBucket: medium_mountain → mountain, itt_hilly → itt (faldt før stille til sprint)", () => {
  assert.equal(calendarTerrainBucket("medium_mountain"), "mountain");
  assert.equal(calendarTerrainBucket("itt_hilly"), "itt");
});

test("buildCalendarModel: isMine=false når holdet ingen pulje har", () => {
  const { entries } = buildCalendarModel(sampleInput({ teamDivisionId: null }));
  assert.ok(entries.every((e) => e.isMine === false));
});

// #5405: kalender-ruten sender teamDivisionId=null for en sæson hvis division
// endnu ikke er afgjort ('upcoming'). Kontrakten er at markeringen forsvinder
// HELT — også for løb hvor holdet har gamle entries liggende: entered/leaderSet
// beskriver holdets egne data og er stadig sande, men isMine er en påstand om
// hvilken pulje holdet kommer til at køre i, og den påstand har vi ikke.
test("#5405: teamDivisionId=null fjerner isMine på hvert løb, også hvor holdet har entries", () => {
  const { entries } = buildCalendarModel(sampleInput({ teamDivisionId: null }));
  const single = entries.find((e) => e.id === "r-single");
  assert.equal(single.isMine, false, "ingen 'mit holds løb'-markering uden en kendt pulje");
  assert.equal(single.entered, true, "holdets egne entries er stadig et faktum og må ikke tabes");
  assert.equal(single.leaderSet, true);
  assert.ok(entries.every((e) => toCalendarWireEntry(e).isMine === false), "wire-formatet bærer den samme sandhed");
});

test("buildCalendarModel springer løb uden schedule OG uden game_day_start over", () => {
  const input = sampleInput();
  input.races.push({ id: "r-ghost", name: "Phantom", race_type: "single", stages: 1, status: "scheduled", league_division_id: 4, game_day_start: null });
  const { entries } = buildCalendarModel(input);
  assert.ok(!entries.some((e) => e.id === "r-ghost"), "ghost-løb uden dag skal udelades");
});

test("buildCalendarModel falder tilbage til game_day_start når schedule mangler", () => {
  const input = sampleInput();
  input.races.push({ id: "r-noSched", name: "No Schedule Yet", race_type: "single", stages: 1, status: "scheduled", league_division_id: 4, game_day_start: 1 });
  const { entries } = buildCalendarModel(input);
  const e = entries.find((x) => x.id === "r-noSched");
  assert.ok(e, "skal medtages via game_day_start");
  assert.equal(e.gameDayStart, 1);
  assert.equal(e.date, null, "ingen schedule → ingen CET-dato (frontend håndterer)");
});

test("buildCalendarModel sorterer entries efter dag, division, pulje, navn", () => {
  const { entries } = buildCalendarModel(sampleInput());
  for (let i = 1; i < entries.length; i++) {
    assert.ok(entries[i - 1].gameDayStart <= entries[i].gameDayStart, "stigende game_day");
  }
});

test("buildCalendarModel returnerer division-træ + dag-liste", () => {
  const { divisions, days } = buildCalendarModel(sampleInput());
  assert.equal(divisions.length, 2, "tier 1 + tier 3");
  assert.deepEqual(days.map((d) => d.gameDay), [0, 2, 3]);
});

// ── #3470: restGameDays (GT-hviledage) ───────────────────────────────────────

test("#3470 buildCalendarModel: GT med huller i game_days afleder restGameDays (huller i [gameDayStart,gameDayEnd])", () => {
  const input = sampleInput();
  // r-stage får et EKSTRA scheduleRow på game_day 6 (springer 4 og 5 over — to hviledage).
  input.scheduleRows.push({ race_id: "r-stage", stage_number: 6, scheduled_at: "2026-07-04T06:00:00Z", game_day: 6 });
  input.profileRows.push({ race_id: "r-stage", stage_number: 6, profile_type: "flat" });
  const { entries } = buildCalendarModel(input);
  const stage = entries.find((e) => e.id === "r-stage");
  assert.equal(stage.gameDayStart, 2);
  assert.equal(stage.gameDayEnd, 6);
  assert.deepEqual(stage.restGameDays, [4, 5], "hullerne i [2,6] uden en etape");
});

test("#3470 buildCalendarModel: løb UDEN huller (r-single, r-stage i sampleInput()) får INGEN restGameDays-felt", () => {
  const { entries } = buildCalendarModel(sampleInput());
  for (const e of entries) assert.ok(!("restGameDays" in e), `${e.id} skal ikke have restGameDays uden huller`);
});

test("#3470 toCalendarWireEntry: restGameDays medtages KUN når entry'en har den (wire-trimning)", () => {
  const withHoles = sampleInput();
  withHoles.scheduleRows.push({ race_id: "r-stage", stage_number: 6, scheduled_at: "2026-07-04T06:00:00Z", game_day: 6 });
  withHoles.profileRows.push({ race_id: "r-stage", stage_number: 6, profile_type: "flat" });
  const stageWithHoles = buildCalendarModel(withHoles).entries.find((e) => e.id === "r-stage");
  const wireWithHoles = toCalendarWireEntry(stageWithHoles);
  assert.deepEqual(wireWithHoles.restGameDays, [4, 5]);

  const stageNoHoles = buildCalendarModel(sampleInput()).entries.find((e) => e.id === "r-stage");
  const wireNoHoles = toCalendarWireEntry(stageNoHoles);
  assert.ok(!("restGameDays" in wireNoHoles), "intet restGameDays-felt når løbet ikke har huller");
});

// ── toCalendarWireEntry (#2861 payload-trim) ─────────────────────────────────

test("toCalendarWireEntry bevarer PRÆCIS de felter kalender-fladen renderer", () => {
  const [entry] = buildCalendarModel(sampleInput()).entries;
  const wire = toCalendarWireEntry(entry);
  assert.deepEqual(
    Object.keys(wire).sort(),
    ["date", "division", "entered", "gameDayEnd", "gameDayStart", "id", "isMine", "leaderSet", "name", "poolId", "poolLabel", "raceClass", "raceType", "stageSchedule", "stages", "terrain"],
    "wire-formatet er kontrakten mod frontend/src/lib/calendarGrid.js (expandStageEvents) + SeasonView (#1146: raceClass/entered)",
  );
  for (const key of Object.keys(wire)) {
    assert.deepEqual(wire[key], entry[key], `${key} skal videreføres uændret fra read-modellen`);
  }
});

test("toCalendarWireEntry dropper de felter ingen kalender-klient læser (#2861)", () => {
  const [entry] = buildCalendarModel(sampleInput()).entries;
  const wire = toCalendarWireEntry(entry);
  // Felterne findes STADIG i read-modellen (peak-plans-board'et bruger dem) — de
  // sendes bare ikke til kalenderen, hvor de kostede 67-73 kB rå JSON pr. load.
  // poolId er UNDTAGET fra denne liste siden #2756 (pulje-vælgeren skal filtrere på den);
  // raceClass + entered UNDTAGET siden #1146 (Z1 Season-visningen læser dem);
  // gameDayStart/gameDayEnd UNDTAGET siden #6514 (GT-konflikt i game_days).
  for (const dead of ["status", "poolIndex", "terrainStages"]) {
    assert.ok(dead in entry, `${dead} skal stadig findes i den fulde read-model`);
    assert.ok(!(dead in wire), `${dead} må ikke sendes til kalender-klienten`);
  }
});

test("#7533 lineupShort: udtagelse under startgulvet markeres, kun sendt paa wire naar true", () => {
  const { entries } = buildCalendarModel(sampleInput({ teamShortRaceIds: new Set(["r-single"]) }));
  const single = entries.find((e) => e.id === "r-single");
  const stage = entries.find((e) => e.id === "r-stage");
  assert.equal(single.lineupShort, true);
  assert.equal(toCalendarWireEntry(single).lineupShort, true);
  assert.ok(!("lineupShort" in toCalendarWireEntry(stage)));
});

test("#7561 lineupCount/fieldSize: feltstørrelsen kommer fra selectionSizeForRace og sendes kun når der er plads til flere", () => {
  const input = sampleInput({
    teamEntryRaceIds: new Set(["r-single", "r-stage"]),
    teamEntryCounts: new Map([["r-single", 6], ["r-stage", 6]]),
  });
  const { entries } = buildCalendarModel(input);
  const single = entries.find((e) => e.id === "r-single"); // ProSeries: felt 6, fuldt
  const stage = entries.find((e) => e.id === "r-stage"); // WorldTour-klasse uden egen nøgle: default-felt
  assert.equal(single.fieldSize, selectionSizeForRace({ race_class: "ProSeries" }).max);
  assert.equal(stage.fieldSize, selectionSizeForRace({ race_class: "WorldTour" }).max);
  const wireSingle = toCalendarWireEntry(single);
  assert.ok(!("lineupCount" in wireSingle) && !("fieldSize" in wireSingle), "fuldt felt sender ingen tal");
  const wireStage = toCalendarWireEntry(stage);
  assert.equal(wireStage.lineupCount, 6);
  assert.equal(wireStage.fieldSize, stage.fieldSize);
  // Uden udtagelse sendes intet.
  const none = buildCalendarModel(sampleInput()).entries.find((e) => e.id === "r-stage");
  assert.ok(!("lineupCount" in toCalendarWireEntry(none)));
});

test("#6514 withdrawn: afmeldt loeb markeres, kun sendt paa wire naar true", () => {
  const { entries } = buildCalendarModel(sampleInput({ teamWithdrawnRaceIds: new Set(["r-single"]) }));
  const single = entries.find((e) => e.id === "r-single");
  const stage = entries.find((e) => e.id === "r-stage");
  assert.equal(single.withdrawn, true);
  assert.equal(toCalendarWireEntry(single).withdrawn, true);
  assert.ok(!("withdrawn" in toCalendarWireEntry(stage)));
});

test("#6514 lineupFrozen: afviklet eller igangvaerende loeb er laast, kun sendt paa wire naar true", () => {
  const input = sampleInput();
  input.races[0] = { ...input.races[0], status: "completed" };
  input.races[1] = { ...input.races[1], stages_completed: 2 };
  const [done, running] = buildCalendarModel(input).entries.sort((a, b) => a.id.localeCompare(b.id)).reverse();
  assert.equal(done.lineupFrozen, true);
  assert.equal(running.lineupFrozen, true);
  assert.equal(toCalendarWireEntry(done).lineupFrozen, true);
  const open = buildCalendarModel(sampleInput()).entries[0];
  assert.equal(open.lineupFrozen, false);
  assert.ok(!("lineupFrozen" in toCalendarWireEntry(open)), "intet felt naar udtagelsen er aaben");
});

test("#6959 lineupFrozen: etape 1's start passeret (pause, ingen koert etape) laaser udtagelsen som taktikken", () => {
  const after = buildCalendarModel(sampleInput({ now: new Date("2026-06-28T06:00:01Z") })).entries;
  assert.equal(after.find((e) => e.id === "r-single").lineupFrozen, true);
  assert.equal(after.find((e) => e.id === "r-stage").lineupFrozen, false, "et andet loebs start er ikke passeret");
  const before = buildCalendarModel(sampleInput({ now: new Date("2026-06-28T05:59:59Z") })).entries;
  assert.equal(before.find((e) => e.id === "r-single").lineupFrozen, false);
});

test("#9205 cancelled: aflyst loeb markeres, kun sendt paa wire naar sandt", () => {
  const input = sampleInput();
  input.races = input.races.map((r) => (r.id === "r-single"
    ? { ...r, status: "completed", cancelled_at: "2026-12-04T14:20:30Z" } : r));
  const { entries } = buildCalendarModel(input);
  const single = entries.find((e) => e.id === "r-single");
  const stage = entries.find((e) => e.id === "r-stage");
  assert.equal(single.cancelled, true);
  assert.equal(toCalendarWireEntry(single).cancelled, true);
  assert.ok(!("cancelled" in toCalendarWireEntry(stage)));
});
