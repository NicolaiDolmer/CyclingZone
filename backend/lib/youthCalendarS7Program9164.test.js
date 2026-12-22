// #9164: ungdommens faste loebsprogram fra saeson 7 (ejer 16/12). Aldrig to forskellige
// ungdomsloeb paa samme dato i samme trup, maalt over hele loebets periode. Etapeloeb paa datoer
// i traek inden for seniorloebets datoer. Et manglende loeb eller et overlap stopper, foer noget skrives.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runOfflineSeasonGates } from "../scripts/dev/seasonCalendarGatesOffline.mjs";
import { formatSquadPlanReport } from "../scripts/buildSeasonCalendar.js";
import { YOUTH_RACE_PROGRAM_FROM_S7, youthRaceProgramForSeason } from "./calendarTierCaps.js";
import { buildTierMaterializationPlan, materializeTierCalendars } from "./tierCalendarMaterializer.js";
import { writableCalendarSupabase } from "./testUtils/writableCalendarSupabase.js";
import {
  buildMiniEditionRow, detectYouthProgramViolations, measureYouthCalendar, miniEditionExternalId,
  seniorAnchorsFromPlan, seniorAnchorsFromRows, stagesPerDate, withMiniEditionRoutes,
} from "./youthMiniEditions7471.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const youthFx = JSON.parse(readFileSync(join(FIX, "youthMiniEditions7471.json"), "utf8"));
const seniorCatalog = JSON.parse(readFileSync(join(FIX, "racePoolCatalog.prod.json"), "utf8")).catalog;
const SQUADS = ["junior", "u23"];
const EXPECTED = { junior: { races: 8, stages: 17, dates: 17 }, u23: { races: 9, stages: 27, dates: 18 } };
const TRANSITION = new Date("2026-12-26T16:00:00Z");
const LAST_DAY = "2027-01-23";

const cph = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" }).format(new Date(iso));
const miniRows = (squad) => youthFx.catalog.map((c) => ({ ...buildMiniEditionRow(c, squad), retired_at: null }));
const groupsOf = (squad, n = 3) => Array.from({ length: n }, (_, i) => ({ id: 900 + i, tier: 1, pool_index: i, label: `${squad} ${i}`, squad, retired_at: null }));

/** @type {any[]} */
let anchors = [];
before(async () => {
  const senior = await runOfflineSeasonGates({ seasonNumber: 7, firstDay: "2026-12-28", lastDay: LAST_DAY });
  anchors = seniorAnchorsFromPlan({ tierPlan: senior.plan.planTiers.find((t) => t.tier === 1), catalog: seniorCatalog });
}, { timeout: 300000 });

function planFor(squad, { seasonNumber = 7, seniorAnchors = anchors, catalog = miniRows(squad) } = {}) {
  const { tierPlans } = buildTierMaterializationPlan({
    pools: groupsOf(squad), catalog: withMiniEditionRoutes(catalog), from: new Date("2026-12-27T12:00:00Z"), realDays: 27,
    raceDayTarget: 135, squad, seasonNumber, miniEditionAnchors: seniorAnchors, seasonTransitionAt: TRANSITION, seasonLastRaceDay: LAST_DAY,
  });
  return tierPlans[0];
}

const s5Anchors = () => seniorAnchorsFromRows({
  races: youthFx.s5Division1.races, schedule: youthFx.s5Division1.schedule,
  externalIdByPoolRace: new Map(youthFx.catalog.map((c) => [c.id, c.external_id])),
});
/** Saeson 6's regler paa den gemte seniorkalender: de overlappede, og rapporten sagde 0. */
const oldRulesPlan = (squad) => buildTierMaterializationPlan({
  pools: groupsOf(squad), catalog: withMiniEditionRoutes(miniRows(squad)), from: new Date("2026-10-27T12:00:00Z"),
  realDays: youthFx.s5Division1.days, raceDayTarget: 140, squad, seasonNumber: 6, miniEditionAnchors: s5Anchors(),
  seasonTransitionAt: null, seasonLastRaceDay: null,
}).tierPlans[0];

const race = (id, ...stages) => ({
  raceRows: [{ pool_race_id: id, name: id }],
  stageRows: stages.map(([date, gameDay, clock = "12:00"], i) => ({ pool_race_id: id, stage_number: i + 1, scheduled_at: `${date}T${clock}:00Z`, game_day: gameDay })),
});
const calendar = (...races) => ({ raceRows: races.flatMap((r) => r.raceRows), stageRows: races.flatMap((r) => r.stageRows) });

test("S7-programmet: ejerens antal loeb, etaper og datoer, nul faelles datoer og nul huller", () => {
  for (const squad of SQUADS) {
    const plan = planFor(squad);
    assert.deepEqual(plan.calendarViolations, [], squad);
    for (const pool of plan.pools) {
      const m = measureYouthCalendar(pool);
      assert.deepEqual({ races: m.raceCount, stages: m.stageCount, dates: m.racingDates }, EXPECTED[squad], squad);
      assert.deepEqual([m.overlaps, m.gaps, m.outOfOrder, m.noRest, m.overlapDays], [[], [], [], [], 0], squad);
    }
    const sig = (pool) => JSON.stringify(pool.stageRows);
    assert.equal(new Set(plan.pools.map(sig)).size, 1, `${squad}: alle grupper koerer samme kalender`);
  }
});

test("S7: hver etape ligger paa en af seniorloebets egne datoer og loebsdage, Grand Tours paa fire datoer i traek", () => {
  for (const squad of SQUADS) {
    const pool = planFor(squad).pools[0];
    const externalIds = new Map(miniRows(squad).map((r) => [r.id, r.external_id]));
    for (const entry of YOUTH_RACE_PROGRAM_FROM_S7[squad]) {
      const row = pool.raceRows.find((r) => externalIds.get(r.pool_race_id) === miniEditionExternalId(entry.externalId, squad));
      const senior = anchors.find((a) => a.external_id === entry.externalId);
      const stages = pool.stageRows.filter((s) => s.pool_race_id === row.pool_race_id);
      const dates = [...new Set(stages.map((s) => cph(s.scheduled_at)))];
      const seniorDates = new Set(senior.stages.map((s) => cph(s.scheduled_at)));
      const seniorGameDays = new Set(senior.stages.map((s) => s.game_day));
      assert.equal(stages.length, entry.stages, entry.name);
      assert.equal(dates.length, entry.dates, entry.name);
      assert.ok(dates.every((d) => seniorDates.has(d)), `${entry.name}: datoer uden for seniorloebet`);
      assert.ok(stages.every((s) => seniorGameDays.has(s.game_day)), `${entry.name}: loebsdage uden for seniorloebet`);
      assert.equal(new Set(stages.map((s) => s.game_day)).size, stages.length, `${entry.name}: to etaper paa samme loebsdag`);
    }
  }
  assert.deepEqual(stagesPerDate(7, 4), [2, 2, 2, 1]);
  assert.deepEqual(stagesPerDate(4, 4), [1, 1, 1, 1]);
});

test("Den gamle udvaelgelse har overlap, og maalingen siger det nu (foer stod der altid 0)", () => {
  for (const squad of SQUADS) {
    const plan = oldRulesPlan(squad);
    assert.ok(plan.overlapDays > 0, `${squad}: overlapDays skal maales, ikke skrives som 0`);
    assert.ok(plan.maxOverlap > 1, squad);
    assert.deepEqual(plan.calendarViolations, [], `${squad}: saeson 6 stoppes ikke af de nye regler`);
    const externalIds = new Map(miniRows(squad).map((r) => [r.id, r.external_id]));
    const asS7 = detectYouthProgramViolations({ squad, seasonNumber: 7, ...plan.pools[0], externalIdOf: (id) => externalIds.get(id) });
    assert.ok(asS7.some((v) => v.includes("two youth races share dates")), `${squad}: samme kalender er et stop i saeson 7`);
  }
});

test("Maalingen: hele perioden taeller, ogsaa datoer uden etape og samme slut- og startdato", () => {
  const tour = race("tour", ["2027-01-10", 10], ["2027-01-11", 15], ["2027-01-13", 25]);
  const inTheGap = measureYouthCalendar(calendar(tour, race("one-day", ["2027-01-12", 20])));
  assert.equal(inTheGap.overlaps.length, 1, "endagsloeb paa en dato, hvor etapeloebet holder pause");
  assert.equal(inTheGap.gaps.length, 1);
  assert.equal(inTheGap.overlapDays, 1);
  const sameEnd = measureYouthCalendar(calendar(tour, race("next", ["2027-01-13", 27])));
  assert.equal(sameEnd.overlaps.length, 1, "samme dato, forskellige loebsdage");
  const sameRace = measureYouthCalendar(calendar(race("double", ["2027-01-10", 10, "10:00"], ["2027-01-10", 13, "16:00"], ["2027-01-11", 15])));
  assert.deepEqual([sameRace.overlaps, sameRace.gaps, sameRace.overlapDays], [[], [], 0], "to etaper af samme loeb samme dag er tilladt");
  const nextDay = measureYouthCalendar(calendar(race("a", ["2027-01-10", 10], ["2027-01-11", 15]), race("b", ["2027-01-12", 20])));
  assert.deepEqual([nextDay.overlaps.length, nextDay.noRest.length], [0, 1], "dagen efter er tilladt, men vises");
  // 23:30 UTC er naeste dato i Danmark.
  const danishDate = measureYouthCalendar(calendar(race("late", ["2027-01-10", 10, "23:30"]), race("b", ["2027-01-11", 15])));
  assert.equal(danishDate.overlaps.length, 1, "datoen er dansk tid");
});

test("S7: et uundgaaeligt overlap bliver et stop og aldrig flyttet uden for seniorloebets datoer", () => {
  const valencia = anchors.find((a) => a.external_id === "cz4270-wta-valencia");
  const giro = anchors.find((a) => a.external_id === "d2045415269bc5a8");
  const days = [...new Set(giro.stages.map((s) => cph(s.scheduled_at)))].sort();
  const midStage = giro.stages.find((s) => cph(s.scheduled_at) === days[Math.floor(days.length / 2)]);
  const moved = anchors.map((a) => (a === valencia ? { ...a, stages: [{ ...a.stages[0], scheduled_at: midStage.scheduled_at, game_day: midStage.game_day }] } : a));
  const plan = planFor("u23", { seniorAnchors: moved });
  assert.ok(plan.calendarViolations.some((v) => v.includes("two youth races share dates") && v.includes("Valencia")), plan.calendarViolations.join("\n"));
  assert.ok(plan.overlapDays > 0);
});

test("S7: et manglende loeb er et stop, ikke en udskiftning", () => {
  for (const squad of SQUADS) {
    const noSenior = planFor(squad, { seniorAnchors: anchors.filter((a) => a.external_id !== "2492f98e221c8b6f") });
    assert.ok(noSenior.calendarViolations.some((v) => v.includes("L'Enfer du Nord")), squad);
    assert.equal(noSenior.raceCount, EXPECTED[squad].races - 1);
    const noMini = planFor(squad, { catalog: miniRows(squad).filter((r) => r.external_id !== miniEditionExternalId("93008619a50faeeb", squad)) });
    assert.ok(noMini.calendarViolations.some((v) => v.includes("Vuelta Ibérica")), squad);
  }
});

test("Ryttertype-undtagelsen gaelder kun ungdom i saeson 7, og manglen vises", () => {
  assert.equal(youthRaceProgramForSeason("senior", 7), null);
  assert.equal(youthRaceProgramForSeason("u23", 6), null);
  assert.equal(youthRaceProgramForSeason("u23", null), null);
  for (const squad of SQUADS) {
    const s7 = planFor(squad), s8 = planFor(squad, { seasonNumber: 8 });
    assert.ok(s7.ruleExemptions.length > 0 && s7.ruleExemptions.every((v) => v.includes("rider type")), squad);
    assert.deepEqual(s8.ruleExemptions, []);
    assert.deepEqual(s8.calendarViolations.filter((v) => v.includes("rider type")), s7.ruleExemptions, `${squad}: saeson 8 stopper igen`);
    const report = formatSquadPlanReport({ squad, plan: { planTiers: [s7] } }).join("\n");
    assert.match(report, new RegExp(`${EXPECTED[squad].stages} etaper på ${EXPECTED[squad].dates} datoer · 0 datoer med to løb \\(0 løbspar\\) · 0 etapeløb med huller`));
    assert.match(report, /undtaget i sæson 7/);
  }
});

function applyArgs(squad, { seniorMiniAnchors = anchors, race_pool = miniRows(squad) } = {}) {
  const sb = writableCalendarSupabase({
    league_divisions: groupsOf(squad), teams: [], race_pool, races: [], race_stage_profiles: [], race_stage_schedule: [], seasons: [],
  });
  return { sb, args: {
    supabase: sb, seasonId: "00000000-0000-0000-0000-000000000007", seasonNumber: 7, seasonStartDate: "2026-12-27",
    from: new Date("2026-12-27T12:00:00Z"), baseSeed: 1, realDays: 27, raceDayTarget: 135,
    seasonTransitionAt: TRANSITION, seasonLastRaceDay: LAST_DAY, squad, seniorMiniAnchors,
  } };
}

test("S7-skrivning: alle grupper faar programmet, og de skrevne raekker har nul faelles datoer", { timeout: 300000 }, async () => {
  for (const squad of SQUADS) {
    const { sb, args } = applyArgs(squad);
    const dry = await materializeTierCalendars({ ...args, dryRun: true });
    assert.equal(sb.state.races.length, 0, "en toerkoersel skriver intet");
    assert.deepEqual(dry.trainingCalendarFit?.breaches ?? [], []);
    await materializeTierCalendars({ ...args, dryRun: false });
    for (const group of groupsOf(squad)) {
      const races = sb.state.races.filter((r) => r.league_division_id === group.id);
      const ids = new Set(races.map((r) => r.id));
      const m = measureYouthCalendar({
        raceRows: races.map((r) => ({ pool_race_id: r.id, name: r.name })),
        stageRows: sb.state.race_stage_schedule.filter((s) => ids.has(s.race_id)).map((s) => ({ ...s, pool_race_id: s.race_id })),
      });
      assert.deepEqual({ races: m.raceCount, stages: m.stageCount, dates: m.racingDates }, EXPECTED[squad], `${squad} ${group.id}`);
      assert.deepEqual([m.overlaps, m.gaps], [[], []]);
    }
  }
});

test("S7-skrivning: et manglende loeb eller et manglende mini-katalog stopper foer den foerste raekke", { timeout: 300000 }, async () => {
  const oldCatalog = JSON.parse(readFileSync(join(FIX, "racePoolCatalog.youth.json"), "utf8")).catalog;
  for (const squad of SQUADS) {
    const cases = [
      applyArgs(squad, { seniorMiniAnchors: anchors.filter((a) => a.external_id !== "2492f98e221c8b6f") }),
      applyArgs(squad, { race_pool: oldCatalog.filter((r) => r.squad === squad).map((r) => ({ ...r, retired_at: null })) }),
    ];
    for (const { sb, args } of cases) {
      await assert.rejects(materializeTierCalendars({ ...args, dryRun: false }), /apply refused/);
      for (const table of ["races", "race_stage_profiles", "race_stage_schedule"]) assert.equal(sb.state[table].length, 0, `${squad}: ${table} skal vaere tom`);
    }
  }
});
