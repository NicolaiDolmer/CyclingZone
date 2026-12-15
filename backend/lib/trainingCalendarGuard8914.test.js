// #8914 (ejer-beslutninger 30/11, punkt 3+4): kalendervagten for traeningens
// dato-kontrakt og det daglige varsel for morgendagens traeningsdato.
//
// Vagten genbruger `gameDaySpansByDivision` (samme regel som sweepen, "Traen nu" og
// prognosen); testene her doemmer den mod S6's rigtige kalender (fixture med aliaser) og
// mod smaa syntetiske kalendere, der rammer hver brud-type.
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import {
  checkTrainingCalendarFit, checkFixedSeasonTrainingCalendar, guardDivisionsFromPools, guardDivisionsFromGoldenSnapshot,
  trainingDateContractApplies, TRAINING_DATE_CONTRACT_FIRST_SEASON,
  formatTrainingCalendarBreaches,
} from "./trainingCalendarGuard8914.js";
import {
  MAX_TRAINING_DAYS_PER_DATE, resolveDayCloseStatus, makeLoggedDayCloseSpanLoader, dryRunTomorrowTrainingDate,
  gameDaySpansByDivision, NO_PRIOR_GAME_DAY, runTrainingDayCloseSweep, TrainingDateSpanError,
  __resetDayCloseStatusCaptureForTests, __resetTrainingDayCloseStateForTests,
  DAY_CLOSE_STATUS_CAPTURE_INTERVAL_MS,
} from "./trainingDayCloseTrigger.js";
import { s6GuardDivisions, S6_RACE_DAYS_PER_SEASON } from "./__fixtures__/s6TrainingCalendar8914.js";
import { evaluateTrainingFit, runGoldenDiff } from "../scripts/dev/calendarGoldenDiff.mjs";

const N = MAX_TRAINING_DAYS_PER_DATE;
const dateAt = (i) => new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10);

/** En kalender hvor hver dato baerer praecis kontrakten, med etaper paa datoens sidste loebsdag. */
function fittingDivision(id, dates, { exact = true } = {}) {
  return {
    divisionId: id, requireTrainingEveryDate: exact,
    dates: Array.from({ length: dates }, (_, i) => ({ date: dateAt(i), gameDays: [i * N + N - 1] })),
  };
}

describe("#8914 vagten mod S6's kalender", () => {
  it("S6 giver 0 brud efter design A (#8915)", () => {
    const result = checkTrainingCalendarFit({ divisions: s6GuardDivisions(), raceDaysPerSeason: S6_RACE_DAYS_PER_SEASON });
    assert.deepEqual(result.breaches, [], formatTrainingCalendarBreaches(result).join("\n"));
    assert.equal(result.ok, true);
  });

  it("P3: alle seniorpuljer i S6 har 135 unikke træningsløbsdage", () => {
    for (const division of s6GuardDivisions().filter((entry) => entry.requireTrainingEveryDate)) {
      let prior = NO_PRIOR_GAME_DAY;
      const ticked = [];
      for (const [index, date] of division.dates.entries()) {
        const stages = date.gameDays.map((game_day) => ({ race_id: "r", game_day }));
        const span = gameDaySpansByDivision(stages, new Map([["r", division.divisionId]]),
          new Map([[division.divisionId, prior]]), {
            axisEndByDivision: index === division.dates.length - 1
              ? new Map([[division.divisionId, S6_RACE_DAYS_PER_SEASON - 1]]) : null,
          }).get(division.divisionId);
        assert.equal(span.gameDays.length, 5);
        ticked.push(...span.gameDays);
        prior = Math.max(...date.gameDays);
      }
      assert.equal(ticked.length, 135);
      assert.equal(new Set(ticked).size, 135);
    }
  });

  it("design A's spring i S6 ligger kun paa saesonens foerste datoer og kun i senioren med én pr. dato", () => {
    const result = checkTrainingCalendarFit({ divisions: s6GuardDivisions(), raceDaysPerSeason: S6_RACE_DAYS_PER_SEASON });
    const senior = result.perDateSkippedGameDays.filter((s) => s.divisionId.startsWith("senior"));
    assert.ok(senior.length > 0, "praemissen: S6 har spring");
    const firstDates = new Set(result.dates.slice(0, 5));
    for (const s of senior) {
      assert.ok(firstDates.has(s.date), `${s.divisionId} ${s.date}: spring uden for 30/11-4/12`);
      assert.equal(s.gameDays.length, 1, `${s.divisionId} ${s.date}: én loebsdag pr. aften`);
    }
  });

  it("uden saesonmaalet mangler sidste dato sin forlaengelse, og vagten siger det", () => {
    const result = checkTrainingCalendarFit({ divisions: s6GuardDivisions(), raceDaysPerSeason: null });
    assert.equal(result.ok, false);
    const last = result.dates.at(-1);
    assert.ok(result.breaches.every((b) => b.code === "cardinality" && b.date === last), formatTrainingCalendarBreaches(result).join("\n"));
  });
});

describe("#8914 brud-typerne", () => {
  it("en kalender der passer kontrakten paa hver dato er groen", () => {
    const result = checkTrainingCalendarFit({ divisions: [fittingDivision("A", 4)], raceDaysPerSeason: 4 * N });
    assert.equal(result.ok, true);
    assert.deepEqual(result.perDateSkippedGameDays, []);
  });

  it("stage_day_dropped: datoens etaper spaender over mere end kontrakten", () => {
    const division = fittingDivision("A", 3);
    // Dato 2: etaper baade paa datoens foerste OG en loebsdag ud over kontrakten.
    division.dates[1].gameDays = [N, 2 * N];
    const result = checkTrainingCalendarFit({ divisions: [division], raceDaysPerSeason: 3 * N });
    const breach = result.breaches.find((b) => b.code === "stage_day_dropped");
    assert.ok(breach, formatTrainingCalendarBreaches(result).join("\n"));
    assert.equal(breach.date, dateAt(1));
  });

  it("stage_day_dropped gaelder ogsaa ungdomsgrupper (sweepen kaster for hele bestanden)", () => {
    const youth = fittingDivision("U", 3, { exact: false });
    youth.dates[1].gameDays = [N, 2 * N];
    const result = checkTrainingCalendarFit({ divisions: [youth] });
    assert.deepEqual(result.breaches.map((b) => b.code), ["stage_day_dropped"]);
  });

  it("cardinality: en dato med faerre loebsdage end kontrakten", () => {
    const division = fittingDivision("A", 3);
    division.dates[1].gameDays = [2 * N - 2]; // datoen slutter én loebsdag foer -> kort spaend
    const result = checkTrainingCalendarFit({ divisions: [division], raceDaysPerSeason: 3 * N });
    assert.ok(result.breaches.some((b) => b.code === "cardinality" && b.date === dateAt(1)));
  });

  it("no_span: en seniorpulje uden etape paa en saesondato; en ungdomsgruppe maa godt", () => {
    const senior = fittingDivision("A", 3);
    senior.dates.splice(1, 1);
    const youth = fittingDivision("U", 3, { exact: false });
    youth.dates.splice(1, 1);
    const result = checkTrainingCalendarFit({ divisions: [senior, youth], raceDaysPerSeason: 3 * N });
    assert.deepEqual(result.breaches.filter((b) => b.code === "no_span").map((b) => [b.divisionId, b.date]), [["A", dateAt(1)]]);
    assert.ok(result.breaches.every((b) => b.divisionId === "A"));
  });

  it("standard-loftet er dato-kontrakten (samme konstant som sweepen)", () => {
    const division = fittingDivision("A", 2);
    const viaDefault = checkTrainingCalendarFit({ divisions: [division], raceDaysPerSeason: 2 * N });
    const explicit = checkTrainingCalendarFit({ divisions: [division], raceDaysPerSeason: 2 * N, maxPerDate: N });
    assert.deepEqual(viaDefault, explicit);
  });
});

describe("#8914 adaptere", () => {
  it("guardDivisionsFromPools bruger den DANSKE dato af scheduled_at", () => {
    const [division] = guardDivisionsFromPools([{
      leagueDivisionId: 7,
      stageRows: [
        { scheduled_at: "2026-11-30T23:30:00Z", game_day: 4 }, // 00:30 dansk tid 1/12
        { scheduled_at: "2026-11-30T12:00:00Z", game_day: 3 },
      ],
    }]);
    assert.equal(division.divisionId, "7");
    assert.deepEqual(division.dates.sort((a, b) => a.date.localeCompare(b.date)),
      [{ date: "2026-11-30", gameDays: [3] }, { date: "2026-12-01", gameDays: [4] }]);
  });

  it("guardDivisionsFromGoldenSnapshot laeser game_day pr. dato pr. tier", () => {
    const divisions = guardDivisionsFromGoldenSnapshot({ tiers: [{ tier: 2, dage: [{ dato: "2026-08-28", etaper: [{ game_day: 0 }, { game_day: 1 }] }] }] });
    assert.deepEqual(divisions, [{ divisionId: "D2", requireTrainingEveryDate: true, dates: [{ date: "2026-08-28", gameDays: [0, 1] }] }]);
  });

  it("kontrakten doemmes fra S6; aeldre eller ukendte saesoner ikke", () => {
    assert.equal(TRAINING_DATE_CONTRACT_FIRST_SEASON, 6);
    assert.equal(trainingDateContractApplies(6), true);
    assert.equal(trainingDateContractApplies(7), true);
    assert.equal(trainingDateContractApplies(5), false);
    assert.equal(trainingDateContractApplies(null), false);
  });
});

describe("#8914 calendarGoldenDiff: traenings-sektionen", () => {
  const snapshot = {
    genereret: { firstDay: dateAt(0), lastDay: dateAt(1), realDays: 2 },
    tiers: [{ tier: 1, løb: 2, etaper: 2, dage: [
      { dato: dateAt(0), etaper: [{ løb: "A", etapenummer: 1, game_day: 0 }] },
      { dato: dateAt(1), etaper: [{ løb: "B", etapenummer: 1, game_day: 1 }] },
    ] }],
  };

  it("en saeson uden eget maal (den gyldne S3) maales, men doemmes ikke", () => {
    const trainingFit = evaluateTrainingFit({ seasonNumber: null, ny: snapshot });
    assert.equal(trainingFit.judged, false);
    assert.equal(trainingFit.result.ok, false, "praemissen: kalenderen passer ikke kontrakten");
    const { exitCode, rapport } = runGoldenDiff({ gylden: snapshot, ny: snapshot, trainingFit });
    assert.equal(exitCode, 0);
    assert.match(rapport, /maalt, ikke doemt/);
  });

  it("--season med eget maal DOEMMER: brud giver exit 1", () => {
    const trainingFit = evaluateTrainingFit({ seasonNumber: 6, ny: snapshot });
    assert.equal(trainingFit.judged, true);
    const { exitCode, rapport } = runGoldenDiff({ gylden: snapshot, ny: snapshot, trainingFit });
    assert.equal(exitCode, 1);
    assert.match(rapport, /ROED/);
  });

  it("kalenderdiff med S7-aksen 135 doemmes, S4/S5 maales kun", () => {
    const s7 = evaluateTrainingFit({ seasonNumber: 7, ny: snapshot });
    assert.equal(s7.raceDaysPerSeason, 135);
    assert.equal(s7.judged, true);
    assert.equal(runGoldenDiff({ gylden: snapshot, ny: snapshot, trainingFit: s7 }).exitCode, 1);
    for (const seasonNumber of [4, 5]) {
      const fit = evaluateTrainingFit({ seasonNumber, ny: snapshot });
      assert.equal(fit.judged, false, `S${seasonNumber} doemmes ikke`);
      assert.equal(runGoldenDiff({ gylden: snapshot, ny: snapshot, trainingFit: fit }).exitCode, 0);
    }
  });
});

// ─── Et lille in-memory PostgREST til dry-runnet og status-opslaget ───────────
function fakeSupabase(tables) {
  return {
    from(table) {
      const filters = [];
      let order = null;
      let limit = null;
      let offset = 0;
      let join = false;
      const raceById = () => new Map((tables.races ?? []).map((r) => [r.id, r]));
      const valueOf = (row, col) => {
        if (col.startsWith("races.")) return raceById().get(row.race_id)?.[col.slice(6)];
        return row[col];
      };
      const run = () => {
        let rows = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
        if (order) rows = [...rows].sort((a, b) => (order.asc ? 1 : -1) * (typeof a[order.col] === "number" ? a[order.col] - b[order.col] : String(a[order.col]).localeCompare(String(b[order.col]))));
        if (limit != null) rows = rows.slice(offset, offset + limit);
        if (join) rows = rows.map((row) => ({ ...row, races: { ...raceById().get(row.race_id) } }));
        return { data: rows, error: null };
      };
      const builder = {
        select(cols) { join = String(cols).includes("races!inner"); return builder; },
        eq(col, v) { filters.push((row) => valueOf(row, col) === v); return builder; },
        gte(col, v) { filters.push((row) => Date.parse(valueOf(row, col)) >= Date.parse(v)); return builder; },
        lt(col, v) { filters.push((row) => Date.parse(valueOf(row, col)) < Date.parse(v)); return builder; },
        in(col, vs) { const set = new Set(vs); filters.push((row) => set.has(valueOf(row, col))); return builder; },
        order(col, { ascending = true } = {}) { order = { col, asc: ascending }; return builder; },
        limit(n) { limit = n; return builder; },
        range(from, to) { offset = from; limit = to - from + 1; return builder; },
        // withSeniorSquadScope: "squad IS NULL OR squad = senior".
        or(expr) { assert.match(expr, /squad/); filters.push((row) => row.squad == null || row.squad === "senior"); return builder; },
        async maybeSingle() { const { data } = run(); return { data: data[0] ?? null, error: null }; },
        then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
      };
      return builder;
    },
  };
}

/** S6-fixturen som DB-raekker: ét loeb pr. (pulje, loebsdag), etapen kl. 12 dansk tid. */
function s6Tables({ mutate = null } = {}) {
  const divisions = s6GuardDivisions();
  const dates = divisions[0].dates.map((d) => d.date); // foer en evt. mutation
  if (mutate) mutate(divisions);
  const races = [];
  const stages = [];
  const league_divisions = [];
  divisions.forEach((d, i) => {
    const id = i + 1;
    league_divisions.push({ id, squad: d.requireTrainingEveryDate ? "senior" : "u23" });
    for (const { date, gameDays } of d.dates) {
      for (const gd of gameDays) {
        const raceId = `r-${id}-${gd}`;
        races.push({ id: raceId, season_id: "s6", league_division_id: id, stages_completed: 1, finalize_state: null });
        stages.push({ race_id: raceId, stage_number: 1, game_day: gd, scheduled_at: `${date}T11:00:00Z` });
      }
    }
  });
  return { seasons: [{ id: "s6", number: 6, status: "active" }], races, race_stage_schedule: stages, league_divisions, dates };
}

const dayBefore = (date) => new Date(Date.parse(`${date}T11:00:00Z`) - 24 * 3600 * 1000);

describe("#8914 dagligt varsel: dryRunTomorrowTrainingDate", () => {
  it("hver S6-dato proevet dagen foer giver 0 brud for alle divisioner", async () => {
    const tables = s6Tables();
    const supabase = fakeSupabase(tables);
    for (const date of tables.dates) {
      const result = await dryRunTomorrowTrainingDate({ supabase, now: dayBefore(date) });
      assert.equal(result.tickDate, date);
      assert.equal(result.ran, true);
      assert.deepEqual(result.breaches, [], `${date}: ${result.breaches.map((b) => b.message).join(" | ")}`);
      assert.ok(result.divisionsChecked > 0);
    }
  });

  it("skriver intet: kun laesninger (fake'en har ingen skrive-metoder)", async () => {
    const tables = s6Tables();
    const result = await dryRunTomorrowTrainingDate({ supabase: fakeSupabase(tables), now: dayBefore(tables.dates[0]) });
    assert.equal(result.ran, true);
  });

  it("en dato der vil kaste i sweepen giver stage_day_dropped", async () => {
    const tables = s6Tables({
      mutate: (divisions) => { divisions[0].dates[2].gameDays = [divisions[0].dates[1].gameDays.at(-1) + 1, ...divisions[0].dates[2].gameDays]; },
    });
    const result = await dryRunTomorrowTrainingDate({ supabase: fakeSupabase(tables), now: dayBefore(tables.dates[2]) });
    assert.deepEqual(result.breaches.map((b) => b.code), ["stage_day_dropped"]);
  });

  it("en seniorpulje uden etape i morgen giver no_span", async () => {
    const tables = s6Tables({ mutate: (divisions) => { divisions[0].dates.splice(3, 1); } });
    const result = await dryRunTomorrowTrainingDate({ supabase: fakeSupabase(tables), now: dayBefore(tables.dates[3]) });
    assert.deepEqual(result.breaches.map((b) => [b.divisionId, b.code]), [["1", "no_span"]]);
  });

  it("en dato midt i saesonen, hvor ALLE divisioner mangler etaper, giver no_span for hver seniorpulje", async () => {
    const tables = s6Tables({ mutate: (divisions) => { for (const d of divisions) d.dates.splice(3, 1); } });
    const seniorIds = tables.league_divisions.filter((d) => d.squad === "senior").map((d) => String(d.id)).sort();
    const result = await dryRunTomorrowTrainingDate({ supabase: fakeSupabase(tables), now: dayBefore(tables.dates[3]) });
    assert.equal(result.ran, true);
    assert.equal(result.skipped, undefined, "midt i saesonen er datoen ikke sund");
    assert.equal(result.divisionsChecked, seniorIds.length);
    assert.deepEqual(result.breaches.map((b) => [b.divisionId, b.code]), seniorIds.map((id) => [id, "no_span"]));
  });

  it("en dato uden etaper foer eller efter saesonen er et defineret skip, ikke et brud", async () => {
    const tables = s6Tables();
    const after = new Date(Date.parse(`${tables.dates.at(-1)}T11:00:00Z`));
    const before = new Date(Date.parse(`${tables.dates[0]}T11:00:00Z`) - 2 * 24 * 3600 * 1000);
    for (const now of [after, before]) {
      const result = await dryRunTomorrowTrainingDate({ supabase: fakeSupabase(tables), now });
      assert.equal(result.skipped, "no_stages_tomorrow", result.tickDate);
      assert.deepEqual(result.breaches, []);
    }
  });

  it("ingen aktiv saeson = defineret skip", async () => {
    const result = await dryRunTomorrowTrainingDate({ supabase: fakeSupabase({ seasons: [] }), now: new Date("2026-11-29T11:00:00Z") });
    assert.equal(result.ran, false);
    assert.equal(result.skipped, "no_active_season");
  });
});

describe("#8914 Fables fund i trainingDayCloseTrigger.js", () => {
  beforeEach(() => {
    __resetDayCloseStatusCaptureForTests();
    __resetTrainingDayCloseStateForTests();
  });

  it("resolveDayCloseStatus sender en TrainingDateSpanError til Sentry (droslet) og svarer fail-safe", async () => {
    const tables = s6Tables({
      mutate: (divisions) => { divisions[0].dates[2].gameDays = [divisions[0].dates[1].gameDays.at(-1) + 1, ...divisions[0].dates[2].gameDays]; },
    });
    const captured = [];
    const capture = (err, ctx) => captured.push({ err, ctx });
    const args = { supabase: fakeSupabase(tables), seasonId: "s6", now: new Date(`${tables.dates[2]}T19:00:00Z`), divisionId: 1, seasonNumber: 6, captureExceptionFn: capture };
    const first = await resolveDayCloseStatus(args);
    const second = await resolveDayCloseStatus(args);
    assert.equal(first.closed, false);
    assert.equal(first.reason, "exception");
    assert.equal(second.reason, "exception");
    assert.equal(captured.length, 1, "samme fejl captures én gang pr. interval");
    assert.equal(captured[0].err.code, "TRAINING_DATE_SPAN_STAGE_DROPPED");
    assert.equal(captured[0].ctx.tags.area, "training-day-close-status");
  });

  it("P2: aftensweep standser ved et tabt etapeslot og drosler samme Sentry-fejl", async () => {
    const captured = [];
    const args = {
      supabase: fakeSupabase({ app_config: [
        { key: "training_condition_per_date", value: true },
        { key: "training_tick_per_race_day", value: true },
        { key: "daily_training_enabled", value: true },
      ] }),
      now: new Date("2026-12-04T20:00:00Z"),
      runNormalized: async () => {
        throw new TrainingDateSpanError({ divisionId: "d2", droppedGameDays: [23], stagedGameDays: [23] });
      },
      captureExceptionFn: (err) => captured.push(err),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(runTrainingDayCloseSweep(args), TrainingDateSpanError);
    }
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0].stagedGameDays, [23]);
  });

  it("drosslingen foelger det injicerede ur: ny capture foerst naar intervallet er udloebet", async () => {
    const tables = s6Tables({
      mutate: (divisions) => { divisions[0].dates[2].gameDays = [divisions[0].dates[1].gameDays.at(-1) + 1, ...divisions[0].dates[2].gameDays]; },
    });
    const captured = [];
    const t0 = Date.parse(`${tables.dates[2]}T19:00:00Z`);
    const at = (ms) => resolveDayCloseStatus({
      supabase: fakeSupabase(tables), seasonId: "s6", now: new Date(ms), divisionId: 1, seasonNumber: 6,
      captureExceptionFn: (err) => captured.push(err),
    });
    await at(t0);
    await at(t0 + DAY_CLOSE_STATUS_CAPTURE_INTERVAL_MS - 1);
    assert.equal(captured.length, 1, "inden for intervallet: ingen ny capture");
    await at(t0 + DAY_CLOSE_STATUS_CAPTURE_INTERVAL_MS);
    assert.equal(captured.length, 2, "intervallet udloebet: ny capture");
    await at(t0 + DAY_CLOSE_STATUS_CAPTURE_INTERVAL_MS + 1);
    assert.equal(captured.length, 2, "nyt interval regnes fra seneste capture");
  });

  it("P1: dato-loftet beholder løbsdag 24–28 og logger kun seniorspring som info", async () => {
    const info = [], warnings = [];
    const logger = { info: (line) => info.push(line), warn: (line) => warnings.push(line) };
    const raceRows = [
      { id: "senior", league_division_id: "d2", squad: "senior" },
      { id: "junior", league_division_id: "j1", squad: "junior" },
    ];
    const spans = gameDaySpansByDivision([
      { race_id: "senior", game_day: 28 }, { race_id: "junior", game_day: 28 },
    ], new Map([["senior", "d2"], ["junior", "j1"]]), new Map([["d2", 22], ["j1", 21]]));
    const claims = new Set();
    const supabase = { rpc: async (name, args) => {
      assert.equal(name, "claim_training_date_cap_log");
      const key = JSON.stringify(args);
      const data = !claims.has(key);
      claims.add(key);
      return { data, error: null };
    } };
    const load = makeLoggedDayCloseSpanLoader({ logger, load: async () => spans });
    const args = { supabase, raceRows, dayStart: new Date("2026-12-03T23:00:00Z") };
    assert.equal(await load(args), spans);
    await load(args);
    assert.deepEqual(spans.get("d2").gameDays, [24, 25, 26, 27, 28]);
    assert.deepEqual(spans.get("d2").perDateSkippedGameDays, [23]);
    assert.equal(warnings.length, 0);
    assert.equal(info.length, 1);
    assert.match(info[0], /d2:23/);
    assert.doesNotMatch(info[0], /j1/);
  });
});

it("S9/S10 generation cases (#9302): the S7 training calendar rejects the wrong day or slot count", () => {
  const raceDates = Array.from({ length: 27 }, (_, offset) =>
    new Date(Date.UTC(2026, 11, 28 + offset, 12)).toISOString().slice(0, 10));
  const senior = {
    divisionId: "D1",
    raceDaysPerDate: raceDates.map(() => 5),
    dates: raceDates.map((date, offset) => ({ date, gameDays: [offset * 5 + 4] })),
  };
  const junior = {
    divisionId: "junior",
    requireTrainingEveryDate: false,
    dates: [{ date: raceDates[0], gameDays: [0] }],
  };
  const args = { seasonStartDate: "2026-12-27", seasonNumber: 7 };
  const goodResult = checkFixedSeasonTrainingCalendar({ ...args, divisions: [senior, junior] });
  assert.equal(goodResult.ok, true);
  assert.equal(goodResult.dates.length, 28);
  assert.deepEqual(checkFixedSeasonTrainingCalendar({ ...args, divisions: [senior, junior] }), goodResult);

  for (const count of [4, 6]) {
    const changed = structuredClone(senior);
    changed.raceDaysPerDate[3] = count;
    const { ok, breaches } = checkFixedSeasonTrainingCalendar({ ...args, divisions: [changed, junior] });
    assert.equal(ok, false);
    assert.ok(breaches.some(b => b.divisionId === "D1" && b.date === raceDates[3] && b.count === count));
  }
  for (const [wrongDate, gameDays] of [["2026-12-27", [0]], ["2027-01-24", [135]], [raceDates[1], [4]]]) {
    const changed = { ...junior, dates: [...junior.dates, { date: wrongDate, gameDays }] };
    assert.ok(checkFixedSeasonTrainingCalendar({ ...args, divisions: [senior, changed] }).breaches.some(
      b => b.divisionId === "junior" && b.date === wrongDate,
    ));
  }
  assert.equal(checkFixedSeasonTrainingCalendar({ ...args, seasonStartDate: "2026-12-28", divisions: [senior, junior] }).ok, false);
  assert.ok(checkFixedSeasonTrainingCalendar({ ...args, divisions: [{ ...senior, dates: senior.dates.slice(1) }, junior] }).breaches.some(
    b => b.divisionId === "D1" && b.date === raceDates[0] && b.count === 0,
  ));
});

it("S9 (#9302): a sixth actual stage position fails even when game days share a slot", () => {
  const result = checkFixedSeasonTrainingCalendar({
    seasonStartDate: "2026-12-27", seasonNumber: 7,
    divisions: [{
      divisionId: "junior/j1", requireTrainingEveryDate: false,
      dates: [{ date: "2026-12-28", gameDays: [0, 1, 2, 3, 4, 4] }],
    }],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.breaches.map(({ divisionId, date, code, count }) => ({ divisionId, date, code, count })), [
    { divisionId: "junior/j1", date: "2026-12-28", code: "too_many_stage_positions", count: 6 },
  ]);
});
