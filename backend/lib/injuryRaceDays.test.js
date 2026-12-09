// #5462 — skadesvarighed paa LOEBSDAGS-aksen. Ren matematik + kalenderopslaget.
import test from "node:test";
import assert from "node:assert/strict";

import {
  injuryEndGameDay, injuryRaceDaysAfterRun, injuryRaceDaysLeft, isInjuredOnRaceDay, resolveInjuryEndDates,
  loadTeamDivisionId, conservativeInjuryEndDate, resolveIncidentInjuryEndDate,
} from "./injuryRaceDays.js";
import { SEASON_RACE_DATES, SEASON_RACE_DAYS_DEFAULT, resolveSeasonWindow } from "./calendarStartDate.js";
import { SEASON_RACE_DAY_TARGET } from "./calendarRaceDayTargets.js";

const SEASON_ID = "season-1";

// ── injuryEndGameDay ─────────────────────────────────────────────────────────

test("injuryEndGameDay: duration is the number of subsequent lost training ticks", () => {
  assert.equal(injuryEndGameDay({ gameDay: 12, days: 3, seasonNumber: 4 }), 27);
  assert.equal(injuryEndGameDay({ gameDay: 0, days: 1, seasonNumber: 4 }), 5);
  assert.equal(injuryEndGameDay({ gameDay: 0, days: 5, seasonNumber: 4 }), 25);
  assert.equal(injuryEndGameDay({ gameDay: 12, days: 3, raceDays: 84, calendarDates: 28 }), 21, 'a different axis must not use a hardcoded multiplier');
  assert.equal(injuryEndGameDay({ gameDay: 12, days: 3, raceDays: 140, calendarDates: 35 }), 24);
  assert.equal(injuryEndGameDay({ gameDay: 12, days: 3, seasonNumber: 99 }), null, 'unknown axis must not invent race days');
});

// ── #7412: S5 havde ingen akse ───────────────────────────────────────────────

test("#7412 injuryEndGameDay: S5 har en akse (5 loebsdage pr. dato), ikke null", () => {
  assert.equal(injuryEndGameDay({ gameDay: 12, days: 3, seasonNumber: 5 }), 27);
  assert.equal(injuryEndGameDay({ gameDay: 0, days: 1, seasonNumber: 5 }), 5);
});

// VAGTEN: en saeson der faar et loebsdagsmaal uden sit vindue i SEASON_RACE_DATES, ville
// give hver skade null og falde tavst tilbage til kalenderdage (S5's fejl). S6 skal fejle her.
test("#7412 VAGT: hver saeson med et loebsdagsmaal har et vindue og en heltals-taethed", () => {
  const seasons = Object.keys(SEASON_RACE_DAY_TARGET).map(Number);
  assert.ok(seasons.includes(5), "praemis: S5 har et maal");
  for (const n of seasons) {
    const dates = SEASON_RACE_DATES[n];
    assert.ok(Number.isInteger(dates) && dates > 0, `saeson ${n}: SEASON_RACE_DATES mangler (calendarStartDate.js)`);
    const density = SEASON_RACE_DAY_TARGET[n] / dates;
    // #5841: S6 (140/27) er ikke et heltal; varigheden rundes op i injuryEndGameDay.
    assert.ok(Number.isFinite(density) && density >= 1, `saeson ${n}: ${SEASON_RACE_DAY_TARGET[n]}/${dates} giver under een loebsdag pr. dato`);
    assert.notEqual(injuryEndGameDay({ gameDay: 0, days: 1, seasonNumber: n }), null, `saeson ${n}: skader faar ingen loebsdag`);
  }
});

test("#7412 VAGT: SEASON_RACE_DATES modsiger aldrig et ejer-valgt build-default, og S5's vindue er §2-lovligt", () => {
  for (const [n, days] of Object.entries(SEASON_RACE_DAYS_DEFAULT)) {
    assert.equal(SEASON_RACE_DATES[n], days, `saeson ${n}: to forskellige laengder`);
  }
  const s5 = resolveSeasonWindow({ firstRaceDay: "2026-10-28", raceDays: SEASON_RACE_DATES[5], seasonNumber: 5 });
  assert.equal(s5.lastRaceDay, "2026-11-28", "S5 slutter loerdag 28/11 (#5833)");
});

test('delayed finalization never shortens the calendar fallback', () => {
  assert.equal(conservativeInjuryEndDate('2026-10-05', '2026-10-02'), '2026-10-05');
  assert.equal(conservativeInjuryEndDate('2026-10-02', '2026-10-05'), '2026-10-05');
  assert.equal(conservativeInjuryEndDate('2026-10-05', null), '2026-10-05');
});

test('missing crash-date lookup also leaves the date fallback authoritative', () => {
  const row = resolveIncidentInjuryEndDate({ injured_until: '2026-10-05',
    injury_end_game_day: 9, injury_season_id: SEASON_ID, injury_race_days_left: 5 }, null);
  assert.equal(row.injured_until, '2026-10-05');
  assert.equal(row.injury_end_game_day, null);
  assert.equal(row.injury_race_days_left, null);
});

test('a completed injury-day session is followed by exactly the scaled number of lost ticks', () => {
  for (const days of [1, 3, 5]) {
    const endGameDay = injuryEndGameDay({ gameDay: 12, days, seasonNumber: 4 });
    const condition = { injury_end_game_day: endGameDay, injury_season_id: SEASON_ID, injured_until: '2026-10-30' };
    let missed = 0;
    for (let gameDay = 13; gameDay <= endGameDay + 1; gameDay++) {
      if (isInjuredOnRaceDay({ condition, seasonId: SEASON_ID, gameDay, tickDate: '2026-10-01' })) missed++;
    }
    assert.equal(missed, days * 5);
  }
});

test("injuryEndGameDay: uden en brugbar akse eller varighed → null (kald-stedet falder tilbage)", () => {
  assert.equal(injuryEndGameDay({ gameDay: null, days: 3 }), null);
  assert.equal(injuryEndGameDay({ gameDay: -1, days: 3 }), null, "negativ loebsdag findes ikke");
  assert.equal(injuryEndGameDay({ gameDay: 1.5, days: 3 }), null, "loebsdage er hele tal");
  assert.equal(injuryEndGameDay({ gameDay: 12, days: 0 }), null);
  assert.equal(injuryEndGameDay({}), null);
});

// ── injuryRaceDaysLeft ───────────────────────────────────────────────────────

test("injuryRaceDaysLeft: tæller INKLUSIV den indevaerende loebsdag (#1672-semantikken)", () => {
  const endGameDay = injuryEndGameDay({ gameDay: 12, days: 3, seasonNumber: 4 });
  assert.equal(injuryRaceDaysLeft({ endGameDay, currentGameDay: 12 }), 16);
  assert.equal(injuryRaceDaysLeft({ endGameDay, currentGameDay: 13 }), 15);
  assert.equal(injuryRaceDaysLeft({ endGameDay, currentGameDay: 27 }), 1, "sidste skadede loebsdag = 1, ikke 0");
  assert.equal(injuryRaceDaysLeft({ endGameDay, currentGameDay: 28 }), 0, "rask loebsdagen efter");
});

test("injuryRaceDaysLeft: manglende tal giver 0, aldrig NaN", () => {
  assert.equal(injuryRaceDaysLeft({ endGameDay: null, currentGameDay: 3 }), 0);
  assert.equal(injuryRaceDaysLeft({ endGameDay: 5, currentGameDay: null }), 0);
  assert.equal(injuryRaceDaysLeft({}), 0);
});

// ── isInjuredOnRaceDay ───────────────────────────────────────────────────────

test("isInjuredOnRaceDay: loebsdagen vinder naar den findes og saesonen passer", () => {
  const cond = { injured_until: "2026-06-30", injury_end_game_day: 15, injury_season_id: SEASON_ID };
  assert.equal(isInjuredOnRaceDay({ condition: cond, seasonId: SEASON_ID, gameDay: 15, tickDate: "2026-06-12" }), true);
  assert.equal(
    isInjuredOnRaceDay({ condition: cond, seasonId: SEASON_ID, gameDay: 16, tickDate: "2026-06-12" }),
    false,
    "rask paa loebsdag 16 selv om datoen stadig ligger i fremtiden — det er hele beslutningen",
  );
});

test("isInjuredOnRaceDay: uden loebsdags-felter falder den tilbage til dato-sammenligningen (overgangs-reglen)", () => {
  const gammel = { injured_until: "2026-06-15", injury_end_game_day: null, injury_season_id: null };
  assert.equal(isInjuredOnRaceDay({ condition: gammel, seasonId: SEASON_ID, gameDay: 99, tickDate: "2026-06-12" }), true);
  assert.equal(isInjuredOnRaceDay({ condition: gammel, seasonId: SEASON_ID, gameDay: 99, tickDate: "2026-06-16" }), false);
});

test("isInjuredOnRaceDay: en loebsdag fra en ANDEN saeson bruges aldrig — datoen svarer i stedet", () => {
  const cond = { injured_until: "2026-06-15", injury_end_game_day: 3, injury_season_id: "season-0" };
  assert.equal(
    isInjuredOnRaceDay({ condition: cond, seasonId: SEASON_ID, gameDay: 99, tickDate: "2026-06-12" }),
    true,
    "game_day nulstilles hver saeson; en akse fra i fjor maa ikke raskmelde en skade",
  );
});

test("isInjuredOnRaceDay: ingen skade → false", () => {
  assert.equal(isInjuredOnRaceDay({ condition: null, seasonId: SEASON_ID, gameDay: 1, tickDate: "2026-06-12" }), false);
  assert.equal(isInjuredOnRaceDay({ condition: {}, seasonId: SEASON_ID, gameDay: 1, tickDate: "2026-06-12" }), false);
});

// ── resolveInjuryEndDates ────────────────────────────────────────────────────

// Minimal PostgREST-agtig mock: kun de kald resolveInjuryEndDates faktisk bruger.
function mockSupabase({ races = [], stages = [], racesError = null, stagesError = null, throwOn = null } = {}) {
  return {
    from(table) {
      if (throwOn === table) throw new Error("boom");
      const q = {
        _gte: null,
        select() { return q; },
        eq() { return q; },
        in() { return q; },
        gte(_col, val) { q._gte = Number(val); return q; },
        order() { return q; },
        maybeSingle: async () => ({ data: races[0] ?? null, error: racesError }),
        then(resolve) {
          if (table === "races") return resolve({ data: races, error: racesError });
          const rows = stages
            .filter((s) => (q._gte == null ? true : Number(s.game_day) >= q._gte))
            .slice()
            .sort((a, b) => a.game_day - b.game_day || String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
          return resolve({ data: rows, error: stagesError });
        },
      };
      return q;
    },
  };
}

const STAGES = [
  { game_day: 12, scheduled_at: "2026-06-12T09:00:00Z" },
  { game_day: 12, scheduled_at: "2026-06-12T15:00:00Z" },
  { game_day: 14, scheduled_at: "2026-06-12T19:00:00Z" },
  { game_day: 17, scheduled_at: "2026-06-13T11:00:00Z" },
];

test("resolveInjuryEndDates: slaar datoen op paa den lagrede loebsdag (aldrig udledt af scheduled_at)", async () => {
  const supabase = mockSupabase({ races: [{ id: "race-1" }], stages: STAGES });
  const map = await resolveInjuryEndDates({ supabase, seasonId: SEASON_ID, divisionId: 1, endGameDays: [14] });
  assert.equal(map.get(14), "2026-06-12", "loebsdag 14 ligger sent paa den 12. — samme kalenderdato som loebsdag 12");
});

test("resolveInjuryEndDates: en TOM loebsdag runder OP til naeste loebsdag med en etape (aldrig ned)", async () => {
  const supabase = mockSupabase({ races: [{ id: "race-1" }], stages: STAGES });
  const map = await resolveInjuryEndDates({ supabase, seasonId: SEASON_ID, divisionId: 1, endGameDays: [15] });
  assert.equal(
    map.get(15), "2026-06-13",
    "loebsdag 15 og 16 er rene traeningsdage uden raekke; 17 er den foerste med en etape — konservativ retning",
  );
});

test("resolveInjuryEndDates: flere slut-loebsdage besvares i ÉT opslag", async () => {
  const supabase = mockSupabase({ races: [{ id: "race-1" }], stages: STAGES });
  const map = await resolveInjuryEndDates({ supabase, seasonId: SEASON_ID, divisionId: 1, endGameDays: [12, 14, 17] });
  assert.equal(map.get(12), "2026-06-12");
  assert.equal(map.get(14), "2026-06-12");
  assert.equal(map.get(17), "2026-06-13");
});

test("resolveInjuryEndDates: loebsdag efter sidste etape → null (kald-stedet beholder kalenderdags-fallbacken)", async () => {
  const supabase = mockSupabase({ races: [{ id: "race-1" }], stages: STAGES });
  const map = await resolveInjuryEndDates({ supabase, seasonId: SEASON_ID, divisionId: 1, endGameDays: [99] });
  assert.equal(map.get(99), null);
});

test("resolveInjuryEndDates: fail-safe — DB-fejl, kast, manglende division og tom kalender giver alle null", async () => {
  const cases = [
    mockSupabase({ races: [{ id: "race-1" }], stages: STAGES, stagesError: { message: "nope" } }),
    mockSupabase({ racesError: { message: "nope" } }),
    mockSupabase({ races: [], stages: [] }),
    mockSupabase({ races: [{ id: "race-1" }], stages: STAGES, throwOn: "race_stage_schedule" }),
  ];
  for (const supabase of cases) {
    const map = await resolveInjuryEndDates({ supabase, seasonId: SEASON_ID, divisionId: 1, endGameDays: [14] });
    assert.equal(map.get(14), null);
  }
  const udenDivision = await resolveInjuryEndDates({
    supabase: mockSupabase({ races: [{ id: "race-1" }], stages: STAGES }),
    seasonId: SEASON_ID, divisionId: null, endGameDays: [14],
  });
  assert.equal(udenDivision.get(14), null, "de 4 AI-hold uden division har ingen akse — et defineret svar, ikke et kast");
});

test("loadTeamDivisionId: fail-safe null ved fejl og ved manglende hold", async () => {
  assert.equal(await loadTeamDivisionId({ supabase: null, teamId: "t1" }), null);
  assert.equal(await loadTeamDivisionId({ supabase: mockSupabase({ races: [] }), teamId: null }), null);
  assert.equal(
    await loadTeamDivisionId({ supabase: mockSupabase({ races: [{ league_division_id: 3 }] }), teamId: "t1" }),
    3,
  );
});

// #9339 (A2): maerket "Skadet: N loebsdage tilbage" skrives lige efter en koert loebsdag.
test("#9339 injuryRaceDaysAfterRun = antal kommende loebsdage, hvor isInjuredOnRaceDay er sand", () => {
  const SEASON = "season-9339";
  for (const end of [38, 40, 41, 42, 45, 60]) {
    for (const lastRun of [36, 39, 40, 41, 42]) {
      const condition = { injury_end_game_day: end, injury_season_id: SEASON, injured_until: "2099-01-01" };
      const upcoming = Array.from({ length: 80 }, (_, i) => lastRun + 1 + i)
        .filter((gameDay) => isInjuredOnRaceDay({ condition, seasonId: SEASON, gameDay, tickDate: "2026-12-08" })).length;
      assert.equal(injuryRaceDaysAfterRun({ endGameDay: end, lastRunGameDay: lastRun }), upcoming, `end ${end}, koert ${lastRun}`);
    }
  }
});
test("#9339 maerket: en dag for meget og en rask rytter (de to prod-fund)", () => {
  // Skadet pas 1-2 i dag (loebsdag 41-42), sidst koert 40: 2 dage tilbage, ikke 3.
  assert.equal(injuryRaceDaysAfterRun({ endGameDay: 42, lastRunGameDay: 40 }), 2);
  assert.equal(injuryRaceDaysLeft({ endGameDay: 42, currentGameDay: 40 }), 3, "den gamle skrivning talte den koerte dag med");
  // Sidste skadede loebsdag er koert: rask fra naeste loebsdag, maerket skjules (0), ikke "1 tilbage".
  assert.equal(injuryRaceDaysAfterRun({ endGameDay: 40, lastRunGameDay: 40 }), 0);
  assert.equal(injuryRaceDaysAfterRun({ endGameDay: 40, lastRunGameDay: null }), 0, "ukendt koert dag giver aldrig et opfundet tal");
});
