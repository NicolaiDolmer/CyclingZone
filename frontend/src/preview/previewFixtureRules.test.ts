// #9253 / #9289 (ejer "Ja" 8/12): spillets regler mod ALLE preview-mocks og fixtures med
// traeningsfelter. Fejler med fil · rytter · dato · regel: besked, saa en umulig mock aldrig
// naar et wireframe, et preview-billede eller en spiller. Reglerne og deres kilder staar i
// previewFixtureRules.ts. Ny mock med loebsdage/felter? Tilfoej den her.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkForecastFields, checkInjuryAxes, checkRacingCount, checkRiderDate, formatViolation,
  injuredSlotsOn, type SlotActivity, type Violation,
} from "./previewFixtureRules.ts";

const report = (violations: Violation[]) => violations.map(formatViolation).join("\n");
const assertClean = (violations: Violation[]) => assert.equal(report(violations), "", `\n${report(violations)}`);

// --- Validatoren selv: hver fejl fra #9253 skal fanges --------------------------------------

const ctx = { file: "test", rider: "r1", date: "2026-11-15" };
const day = (slot: number, a: Partial<SlotActivity>): SlotActivity => ({ game_day: slot, intensity: "hard", focus: "tempo", ...a });

test("fanger boost-XP paa et hvilepas (#9253 fund 1)", () => {
  const v = checkRiderDate(ctx, [0, 1, 2, 3, 4].map((s) => day(s, s === 0 ? { intensity: "rest", focus: null, xp: { climbing: 126 } } : {})));
  assert.deepEqual(v.map((x) => x.rule), ["hvile-giver-intet"]);
  assert.match(formatViolation(v[0]), /test · r1 · 2026-11-15 · hvile-giver-intet: loebsdag 0 er hvile men giver XP \(climbing 126\)/);
});

test("fanger en loebsrytter der hviler alle andre loebsdage (#9253 fund 2, #9248)", () => {
  const acts = [0, 1, 2, 3, 4].map((s) => day(s, s === 2 ? { race_day: true, intensity: "race" } : { intensity: "rest", focus: null }));
  assert.deepEqual(checkRiderDate(ctx, acts).map((x) => x.rule), ["loebsrytter-traener"]);
  // Er hvilen rytterens egen plan, er det lovligt.
  assert.deepEqual(checkRiderDate(ctx, acts, { plannedRestSlots: [0, 1, 3, 4] }), []);
});

test("fanger en skadet rytter der traener (#9253 fund 3)", () => {
  const acts = [0, 1, 2, 3, 4].map((s) => day(s, { intensity: "normal", focus: "tempo" }));
  assert.equal(checkRiderDate(ctx, acts, { injuredSlots: [0, 1, 2, 3, 4] }).filter((x) => x.rule === "skadet-hviler").length, 5);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], restSlots: [] }, [0, 1]).map((x) => x.rule), ["skadet-hviler", "skadet-hviler"]);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], restSlots: [0, 1] }, [0, 1]), []);
  // Dagsprognosen (#9339): de skadede felter skal staa i injuredSlots, og kun de skadede.
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], injuredSlots: [0, 1] }, [0, 1], "injuredSlots"), []);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], injuredSlots: [0] }, [0, 1], "injuredSlots").map((x) => x.rule), ["skadet-hviler"]);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], injuredSlots: [0, 1, 2] }, [0, 1], "injuredSlots").map((x) => x.rule), ["skadet-hviler"]);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], injuredSlots: [7] }, [], "injuredSlots").map((x) => x.rule), ["prognose-felter", "skadet-hviler"]);
  // Kun loebs-tjekket (null): et loeb paa et skadet felt fanges stadig.
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [], restSlots: [] }, [0, 1], null), []);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [1], restSlots: [] }, [0, 1], null).map((x) => x.rule), ["skadet-hviler"]);
});

test("fanger et loebstal der ikke passer (#9253 fund 4)", () => {
  assert.deepEqual(checkRacingCount(ctx, 2, ["a", "b", "c"]).map((x) => x.rule), ["loebstal-passer"]);
  assert.deepEqual(checkRacingCount(ctx, 2, ["a", "b"]), []);
});

test("fanger loeb og traening paa samme loebsdag og forkert antal loebsdage", () => {
  const acts = [0, 1, 2, 3].map((s) => day(s, s === 1 ? { race_day: true, intensity: "normal" } : {}));
  assert.deepEqual(checkRiderDate(ctx, acts).map((x) => x.rule).sort(), ["fem-pas", "loeb-eller-traening"]);
  assert.deepEqual(checkForecastFields(ctx, { raceSlots: [2], restSlots: [2, 5] }).map((x) => x.rule), ["prognose-felter", "prognose-felter"]);
});

test("fanger skadeakser der ikke passer sammen", () => {
  const today = new Date("2026-12-08T12:00:00Z");
  assert.deepEqual(checkInjuryAxes(ctx, { injured_until: "2026-12-11", injury_race_days_left: 2 }, today).map((x) => x.rule), ["skadeakser-passer"]);
  assert.deepEqual(checkInjuryAxes(ctx, { injured_until: "2026-12-09", injury_race_days_left: 7 }, today), []);
  assert.deepEqual(injuredSlotsOn({ injured_until: "2026-12-09", injury_race_days_left: 7 }, today, 1), [0, 1]);
});

// --- Mockene ---------------------------------------------------------------------------------

test("xpReportFixture.ts (?xpreport=on) foelger spillets regler", async () => {
  const { buildXpReportFixture } = await import("../components/training/reportXp/xpReportFixture.ts");
  const out: Violation[] = [];
  for (const receipt of buildXpReportFixture().receipts) {
    for (const rider of receipt.report.riders) {
      out.push(...checkRiderDate(
        { file: "xpReportFixture.ts", rider: `${rider.rider_id} ${rider.name}`, date: receipt.tick_date },
        rider.activities as SlotActivity[], { riderRaceDay: rider.race_day },
      ));
    }
  }
  assertClean(out);
});

test("trainingReceiptMock.ts (?receipt=complete|pending|reconciliation) foelger spillets regler", async () => {
  const { trainingReceiptMock } = await import("./trainingReceiptMock.ts");
  const out: Violation[] = [];
  for (const mode of ["complete", "pending", "reconciliation"]) {
    const seed = trainingReceiptMock({}, mode) as { todayRuns: Array<{ tick_date: string; report: { riders: Array<SlotActivity & { rider_id: string; name: string }> } }> };
    const byRider = new Map<string, Array<SlotActivity & { name: string }>>();
    for (const run of seed.todayRuns) for (const r of run.report.riders) byRider.set(r.rider_id, [...(byRider.get(r.rider_id) ?? []), r]);
    for (const [id, acts] of byRider) {
      out.push(...checkRiderDate({ file: `trainingReceiptMock.ts (${mode})`, rider: `${id} ${acts[0].name}`, date: seed.todayRuns[0].tick_date },
        acts, { expectFullDate: mode !== "pending" }));
    }
  }
  assertClean(out);
});

type Condition = Record<string, unknown>;
type Seed = { condition: Record<string, Condition>; racingToday?: Record<string, unknown> };
type ForecastRider = { raceSlots?: number[]; restSlots?: number[]; injuredSlots?: number[] };
type WeekDay = { date: string; available: boolean; races: Array<{ ownRiders?: number }>; riders?: Record<string, ForecastRider>; today?: { riders: Record<string, ForecastRider> } };

async function checkTrainingPreview(label: string, search: string): Promise<Violation[]> {
  const g = globalThis as Record<string, unknown>;
  g.window = { location: { search } };
  const store = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  try {
    const { SEED_TRAINING } = await import("./seedData.js");
    if (search.includes("trainingR5=1")) (await import("../components/training/r5/todayR5PreviewSeed.ts")).seedTodayR5Preview();
    const { trainingProgramsMockRoute } = await import("./trainingProgramsMock.js");
    const seed = SEED_TRAINING as unknown as Seed;
    const file = `trainingProgramsMock.js + ${label}`;
    const today = new Date();
    const date = today.toISOString().slice(0, 10);
    const out: Violation[] = [];
    const forecast = trainingProgramsMockRoute("GET", "/api/training/programs/forecast", null, seed)?.body as { riders: Record<string, ForecastRider> };
    const week = trainingProgramsMockRoute("GET", "/api/training/programs/forecast/week", null, seed)?.body as { days: WeekDay[] };
    for (const [id, cond] of Object.entries(seed.condition)) {
      out.push(...checkInjuryAxes({ file, rider: id, date }, cond, today));
      out.push(...checkForecastFields({ file, rider: id, date }, forecast.riders[id] ?? {}, injuredSlotsOn(cond, today), "injuredSlots"));
    }
    const racers = Object.entries(forecast.riders).filter(([, r]) => (r.raceSlots ?? []).length > 0).map(([id]) => id);
    out.push(...checkRacingCount({ file, rider: "(holdet)", date }, Object.keys(seed.racingToday ?? {}).length, racers));
    week.days.forEach((d, offset) => {
      if (!d.available) return;
      const riders = offset === 0 ? d.today?.riders ?? {} : d.riders ?? {};
      const withRace = Object.entries(riders).filter(([, r]) => (r.raceSlots ?? []).length > 0).map(([id]) => id);
      out.push(...checkRacingCount({ file: `${file} (uge)`, rider: "(holdet)", date: d.date }, d.races.reduce((n, r) => n + (r.ownRiders ?? 0), 0), withRace));
      for (const [id, r] of Object.entries(riders)) {
        out.push(...checkForecastFields({ file: `${file} (uge)`, rider: id, date: d.date }, r, injuredSlotsOn(seed.condition[id], today, offset), offset > 0 ? "restSlots" : null));
      }
    });
    return out;
  } finally {
    delete g.window;
    delete g.localStorage;
  }
}

// Seedet muteres af ?trainingR5=1 (flere ryttere), saa standard-seedet tjekkes foerst.
test("preview I dag (standard-seed) foelger spillets regler", async () => {
  assertClean(await checkTrainingPreview("standard-seed", "?trainingWeek=on"));
});

test("preview I dag (?trainingR5=1) foelger spillets regler", async () => {
  assertClean(await checkTrainingPreview("?trainingR5=1", "?trainingR5=1&trainingWeek=on"));
});

test("e2e fixtures/8548-rotation-days.ts foelger prognosens regler", async () => {
  const { ROTATION_DAYS } = await import("../../tests/e2e/fixtures/8548-rotation-days.ts");
  assertClean(ROTATION_DAYS.flatMap((d: ForecastRider, i: number) => checkForecastFields({ file: "8548-rotation-days.ts", rider: "e2e-rytter", date: `dag ${i}` }, d)));
});

// #9253 fund 3, rettet i produktet (#9323/#9339): dagsprognosen sender en skadet rytters felter som
// `injuredSlots` for alle ryttere, saa I dag (TodayR5 -> dayFields) viser dem som skadede.
test("I dag viser en skadet rytters felter som skadede (injuredSlots, #9339)", async () => {
  const g = globalThis as Record<string, unknown>;
  g.window = { location: { search: "?trainingR5=1" } };
  g.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  try {
    const { SEED_TRAINING } = await import("./seedData.js");
    (await import("../components/training/r5/todayR5PreviewSeed.ts")).seedTodayR5Preview();
    const { trainingProgramsMockRoute } = await import("./trainingProgramsMock.js");
    const seed = SEED_TRAINING as unknown as Seed;
    const today = new Date();
    const forecast = trainingProgramsMockRoute("GET", "/api/training/programs/forecast", null, seed)?.body as { riders: Record<string, ForecastRider> };
    assertClean(Object.entries(seed.condition).flatMap(([id, cond]) =>
      checkForecastFields({ file: "I dag (dagsprognose)", rider: id, date: today.toISOString().slice(0, 10) }, forecast.riders[id] ?? {}, injuredSlotsOn(cond, today), "injuredSlots")));
  } finally {
    delete g.window;
    delete g.localStorage;
  }
});
