// #8719 (Sentry CYCLINGZONE-BQ, ejer-beslutning 30/11, design A): hoejst
// dato-kontraktens antal traeningsdage pr. kalenderdato.
//
// S6's kalender har flere loebsdage end datoer x kontrakten, saa de foerste datoer baerer
// én loebsdag for meget. Traeningens dato-RPC'er kraever praecis kontrakten, saa baade
// aftenens sweep og "Traen nu" fejlede for alle menneskehold. Reglen bor ÉT sted
// (`gameDaySpansByDivision`), som baade sweepen (loadDayCloseSpans) og knappen
// (trainNowDateContext) gaar igennem: de FOERSTE loebsdage springes over, de seneste
// beholdes, og en loebsdag MED en etape springes aldrig tavst over.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  gameDaySpansByDivision, loadDayCloseSpans, NO_PRIOR_GAME_DAY,
  MAX_TRAINING_DAYS_PER_DATE, TrainingDateSpanError,
} from "./trainingDayCloseTrigger.js";
import { TRAINING_RACE_DAY_CONFIG } from "./trainingRaceDayTick.js";
import { bridgeGameDays } from "./trainingDateReadiness.js";

const div = new Map([["r1", "d1"], ["r2", "d1"], ["ru", "du"]]);
const stagesOn = (raceId, days) => days.map((game_day) => ({ race_id: raceId, game_day }));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("#8719 dato-loftet i gameDaySpansByDivision", () => {
  it("loftet ER dato-kontrakten (samme kilde som traeningens loebsdage pr. dato)", () => {
    assert.equal(MAX_TRAINING_DAYS_PER_DATE, TRAINING_RACE_DAY_CONFIG.raceDaysPerDate);
  });

  it("saesonens foerste dato med én loebsdag for meget: den tomme foerste springes over", () => {
    // Som S6 30/11: ingen loebsdag foer i dag, etaper paa loebsdag 1.. og loebsdag 0 tom.
    const n = MAX_TRAINING_DAYS_PER_DATE;
    const out = gameDaySpansByDivision(stagesOn("r1", range(1, n)), div, new Map([["d1", NO_PRIOR_GAME_DAY]])).get("d1");
    assert.deepEqual(out.gameDays, range(1, n), "de seneste loebsdage beholdes");
    assert.deepEqual(out.perDateSkippedGameDays, [0], "datoens foerste loebsdag springes over");
    assert.deepEqual(out.skippedGameDays, [], "ops-loftet er ikke involveret");
  });

  it("#9935: ny division med sit eneste loeb paa saesonens sidste dato faar samme fem dage som de andre", () => {
    // S6 26/12: division aabnet 25/12, eneste etape paa loebsdag 138, aksen slutter paa 139.
    const spans = gameDaySpansByDivision(
      [...stagesOn("r1", [135, 136, 138]), ...stagesOn("ru", [138])], div,
      new Map([["d1", 134], ["du", NO_PRIOR_GAME_DAY]]), { axisEndByDivision: new Map([["d1", 139], ["du", 139]]) },
    );
    assert.deepEqual(spans.get("d1").gameDays, range(135, 139));
    assert.deepEqual(spans.get("du").gameDays, range(135, 139));
    assert.deepEqual(spans.get("du").droppedExtensionGameDays, []);
    assert.deepEqual(spans.get("du").perDateSkippedGameDays, range(0, 134));
  });

  it("#9935: vinduet flyttes aldrig forbi en etape i dag eller ud paa en akse, der ikke passer", () => {
    const at = (days, axisEnd) => gameDaySpansByDivision(stagesOn("ru", days), div,
      new Map([["du", NO_PRIOR_GAME_DAY]]), { axisEndByDivision: new Map([["du", axisEnd]]) }).get("du").gameDays;
    assert.deepEqual(at([134, 138], 139), range(134, 138), "etapen paa 134 beholdes");
    assert.deepEqual(at([128], 139), range(124, 128), "aksen er for lang: uaendret");
    assert.deepEqual(at([133], 139), range(129, 133), "saesonen fortsaetter: uaendret");
  });

  it("en senere dato med én loebsdag for meget (hul foran dagens etaper)", () => {
    // Som S6 1/12: sidste loebsdag foer i dag er n, i dag etaper paa n+2..2n+1.
    const n = MAX_TRAINING_DAYS_PER_DATE;
    const out = gameDaySpansByDivision(stagesOn("r1", range(n + 2, 2 * n + 1)), div, new Map([["d1", n]])).get("d1");
    assert.equal(out.gameDays.length, n);
    assert.deepEqual(out.gameDays, range(n + 2, 2 * n + 1));
    assert.deepEqual(out.perDateSkippedGameDays, [n + 1]);
  });

  it("etaper kun paa nogle af de seneste dage: hullet beholdes op til loftet", () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    // prior 10, i dag etaper paa 13 og 10+n+1 => spaendet 11..10+n+1 (n+1 dage).
    const last = 10 + n + 1;
    const out = gameDaySpansByDivision(
      [...stagesOn("r1", [13]), ...stagesOn("r2", [last])], div, new Map([["d1", 10]]),
    ).get("d1");
    assert.deepEqual(out.gameDays, range(12, last));
    assert.deepEqual(out.perDateSkippedGameDays, [11]);
  });

  it("en dato der allerede passer kontrakten er uroert", () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    const out = gameDaySpansByDivision(stagesOn("r1", range(n, 2 * n - 1)), div, new Map([["d1", n - 1]])).get("d1");
    assert.deepEqual(out.gameDays, range(n, 2 * n - 1));
    assert.deepEqual(out.perDateSkippedGameDays, []);
    assert.deepEqual(out.skippedGameDays, []);
    assert.deepEqual(out.droppedExtensionGameDays, []);
  });

  it("et kortere spaend (fx en ungdomsdivision) er uroert", () => {
    const out = gameDaySpansByDivision(stagesOn("ru", [3, 4]), div, new Map([["du", 1]])).get("du");
    assert.deepEqual(out.gameDays, [2, 3, 4]);
    assert.deepEqual(out.perDateSkippedGameDays, []);
  });

  it("en loebsdag der skulle springes over HAR en etape: fejler hoejt, aldrig et tavst drop", () => {
    // Etaper paa ALLE datoens loebsdage, én flere end kontrakten.
    const n = MAX_TRAINING_DAYS_PER_DATE;
    assert.throws(
      () => gameDaySpansByDivision(stagesOn("r1", range(0, n)), div, new Map([["d1", NO_PRIOR_GAME_DAY]])),
      (err) => {
        assert.ok(err instanceof TrainingDateSpanError);
        assert.equal(err.code, "TRAINING_DATE_SPAN_STAGE_DROPPED");
        assert.equal(err.divisionId, "d1");
        assert.deepEqual(err.droppedGameDays, [0]);
        assert.deepEqual(err.stagedGameDays, [0]);
        return true;
      },
    );
  });

  it("etapen paa den foerste dag tilhoerer en ANDEN division: kun egne etaper taeller", () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    const rows = [...stagesOn("r1", range(1, n)), ...stagesOn("ru", [0])];
    const out = gameDaySpansByDivision(rows, div, new Map([["d1", NO_PRIOR_GAME_DAY], ["du", NO_PRIOR_GAME_DAY]]));
    assert.deepEqual(out.get("d1").gameDays, range(1, n));
    assert.deepEqual(out.get("du").gameDays, [0]);
  });

  it("ukendt tidligere loebsdag (fail-safe) med for mange egne etapedage fejler ogsaa hoejt", () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    assert.throws(
      () => gameDaySpansByDivision(stagesOn("r1", range(20, 20 + n)), div, new Map([["d1", null]])),
      TrainingDateSpanError,
    );
  });

  it("forlaengelsen paa sidste loebsdato taeller under dato-loftet (alt-eller-intet)", () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    // Spaendet + forlaengelsen = praecis kontrakten: tages med.
    const fits = gameDaySpansByDivision(
      stagesOn("r1", [100, 101]), div, new Map([["d1", 99]]),
      { axisEndByDivision: new Map([["d1", 99 + n]]) },
    ).get("d1");
    assert.deepEqual(fits.gameDays, range(100, 99 + n));
    assert.deepEqual(fits.droppedExtensionGameDays, []);
    // Én over kontrakten: forlaengelsen droppes helt og synligt, dagens egne beholdes.
    const over = gameDaySpansByDivision(
      stagesOn("r1", [100, 101]), div, new Map([["d1", 99]]),
      { axisEndByDivision: new Map([["d1", 100 + n]]) },
    ).get("d1");
    assert.deepEqual(over.gameDays, [100, 101]);
    assert.deepEqual(over.droppedExtensionGameDays, range(102, 100 + n));
  });

  it("intet spaend kommer nogensinde over kontrakten med default-indstillingerne", () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    for (let prior = -1; prior < 30; prior += 1) {
      const out = gameDaySpansByDivision(stagesOn("r1", [40]), div, new Map([["d1", prior]])).get("d1");
      assert.ok(out.gameDays.length <= n, `prior ${prior}`);
      assert.equal(out.gameDays.at(-1), 40, "dagens hoejeste loebsdag er altid med");
    }
  });
});

describe("#8719 sweepens loader (loadDayCloseSpans) giver samme spaend og samme fejl", () => {
  // Bounded stand-in for de to per-divisions-opslag: `lt` = foer i dag, `gte` = efter i dag.
  function supabaseWith({ priorMax = null, laterExists = true } = {}) {
    return {
      from() {
        const state = { before: false };
        const builder = {
          select: () => builder, in: () => builder, order: () => builder,
          lt: () => { state.before = true; return builder; },
          gte: () => builder,
          limit: () => builder,
          then(resolve) {
            if (state.before) return resolve({ data: priorMax === null ? [] : [{ game_day: priorMax }], error: null });
            return resolve({ data: laterExists ? [{ game_day: 999 }] : [], error: null });
          },
        };
        return builder;
      },
    };
  }
  const raceRows = [{ id: "r1", league_division_id: "d1" }];
  const dayStart = new Date("2026-11-30T23:00:00Z");
  const dayEnd = new Date("2026-12-01T23:00:00Z");

  it("en dato med én loebsdag for meget: de seneste loebsdage, som den rene funktion", async () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    const spans = await loadDayCloseSpans({
      supabase: supabaseWith({ priorMax: n }), raceRows, todaysStages: stagesOn("r1", range(n + 2, 2 * n + 1)),
      dayStart, dayEnd, raceDaysPerSeason: () => null,
    });
    assert.deepEqual(spans.get("d1").gameDays, range(n + 2, 2 * n + 1));
    assert.deepEqual(spans.get("d1").perDateSkippedGameDays, [n + 1]);
  });

  it("en loebsdag med etape der skulle springes over: loaderen kaster (sweepen fejler hoejt)", async () => {
    const n = MAX_TRAINING_DAYS_PER_DATE;
    await assert.rejects(
      loadDayCloseSpans({
        supabase: supabaseWith({ priorMax: null }), raceRows, todaysStages: stagesOn("r1", range(0, n)),
        dayStart, dayEnd, raceDaysPerSeason: () => null,
      }),
      TrainingDateSpanError,
    );
  });
});

describe("#8719 brodatoer (#7282) er uroerte", () => {
  it("en brodato foer saesonens foerste dato faar stadig sine broloebsdage", () => {
    const days = bridgeGameDays({ tickDate: "2026-11-29", firstRaceDate: "2026-11-30", previousEndDate: "2026-11-28" });
    assert.equal(days.length, MAX_TRAINING_DAYS_PER_DATE);
    assert.equal(days.at(-1), -1, "broen slutter lige foer loebsdag 0");
  });
});
