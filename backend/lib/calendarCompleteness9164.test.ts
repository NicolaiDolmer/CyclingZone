import test from "node:test";
import assert from "node:assert/strict";
import { formatShortfalls } from "./calendarCompleteness9164.ts";
import { writableCalendarSupabase } from "./testUtils/writableCalendarSupabase.js";

process.env.SUPABASE_URL ??= "http://localhost";
process.env.SUPABASE_SERVICE_KEY ??= "test";
const { postVerify, runSquadCalendar } = await import("../scripts/buildSeasonCalendar.js");

type Row = Record<string, unknown>;
const GROUPS = [901, 902];
const RACES = [{ name: "Endagsløb", stages: 1 }, { name: "Etapeløb", stages: 4 }];
const NOW = new Date("2026-12-23T12:00:00Z");
const LATER = "2026-12-28T12:00:00Z";
const planTiers = [{
  tier: 1, raceCount: 2, calendarViolations: [], weeklyRaceStarts: [1, 1], racesPerWeek: { min: 1, max: 2 }, racingDates: 5, realDays: 28,
  raceDayAxisLength: 140, trainingGameDayCount: 126,
  pools: GROUPS.map((id) => ({ leagueDivisionId: id, raceRows: RACES })),
}];
const plan = { tiers: [{ tier: 1, calendarViolations: [], coverageMeasurements: [] }], planTiers };

/** Det en skrivning efterlader. `spoil` fjerner noget, som en afbrudt skrivning kunne have manglet. */
function writtenRows(squad: string, spoil: (state: Record<string, Row[]>) => void) {
  const state: Record<string, Row[]> = { races: [], race_stage_profiles: [], race_stage_schedule: [] };
  for (const group of GROUPS) for (const race of RACES) {
    const id = `${group}-${race.name}`;
    state.races.push({ id, ...race, league_division_id: group, season_id: "s7", squad });
    for (let stage = 1; stage <= race.stages; stage += 1) {
      state.race_stage_profiles.push({ race_id: id, stage_number: stage });
      state.race_stage_schedule.push({ race_id: id, stage_number: stage, scheduled_at: LATER });
    }
  }
  spoil(state);
  return state;
}

async function apply(spoil: (state: Record<string, Row[]>) => void) {
  const saved = process.exitCode;
  const supabase = writableCalendarSupabase({ races: [{ id: "senior", season_id: "s7", squad: "senior" }] });
  const errors: string[] = [];
  try {
    await runSquadCalendar({
      supabase, squad: "junior", seasonId: "s7", seasonNumber: 7, seasonRow: { status: "upcoming" }, writeGate: { allowed: true, code: "upcoming" },
      replacement: { mode: "fresh" }, existingRaces: [], apply: true, replaceExisting: false, snapshotDir: null, firstDay: "2026-12-28", now: NOW,
      window: { derived: false }, plan, materializeArgs: {}, log: () => {}, logError: (line: string) => { errors.push(line); },
      materialize: async () => {
        for (const [table, rows] of Object.entries(writtenRows("junior", spoil))) await supabase.from(table).insert(rows);
        // Tallene, skrivningen selv melder, ser rigtige ud. Kun databasen kan vise, hvad der mangler.
        return { racesInserted: 4, stageProfiles: 10, stageSchedules: 10 };
      },
    } as unknown as Parameters<typeof runSquadCalendar>[0]);
    return { exitCode: process.exitCode, errors: errors.join("\n") };
  } finally { process.exitCode = saved; }
}

const drop = (table: string, index: number) => (state: Record<string, Row[]>) => { state[table].splice(index, 1); };

test("en hel kalender giver exitkode 0 og ingen fejl", async () => {
  assert.deepEqual(await apply(() => {}), { exitCode: 0, errors: "" });
});

for (const [what, spoil, expected] of [
  ["en profil mangler", drop("race_stage_profiles", 2), /gruppe 901, Etapeløb: profil mangler på etape 2$/m],
  ["en tid mangler", drop("race_stage_schedule", 0), /gruppe 901, Endagsløb: tid mangler på etape 1$/m],
  ["en tid er tom", (s: Record<string, Row[]>) => { s.race_stage_schedule[9].scheduled_at = null; }, /gruppe 902, Etapeløb: tid mangler på etape 4$/m],
  ["et løb mangler", (s: Record<string, Row[]>) => {
    const gone = s.races.pop()?.id;
    for (const table of ["race_stage_profiles", "race_stage_schedule"]) s[table] = s[table].filter((r) => r.race_id !== gone);
  }, /gruppe 902: 1 løb i databasen, 2 i planen$/m],
  ["en gruppe mangler helt", (s: Record<string, Row[]>) => { s.races = s.races.filter((r) => r.league_division_id !== 902); }, /gruppe 902: 0 løb i databasen, 2 i planen$/m],
  ["et løb er skrevet to gange", (s: Record<string, Row[]>) => {
    s.races.push({ ...s.races[0], id: "dublet" });
    for (const table of ["race_stage_profiles", "race_stage_schedule"]) s[table].push({ ...s[table][0], race_id: "dublet" });
  }, /gruppe 901: 3 løb i databasen, 2 i planen$/m],
] as Array<[string, (state: Record<string, Row[]>) => void, RegExp]>) {
  test(`${what}: exitkode 1, og manglen er nævnt`, async () => {
    const { exitCode, errors } = await apply(spoil);
    assert.equal(exitCode, 1);
    assert.match(errors, /IKKE skrevet færdig/);
    assert.match(errors, expected);
  });
}

test("seniorens skrivning dømmes af samme kontrol", async () => {
  const supabase = writableCalendarSupabase(writtenRows("senior", drop("race_stage_profiles", 0)));
  const result = await postVerify({ supabase, seasonId: "s7", now: NOW, planTiers });
  assert.deepEqual(result.shortfalls, ["gruppe 901, Endagsløb: profil mangler på etape 1"]);
  assert.equal(result.profileCount, 9);
  assert.equal(result.pastStages, 0);
  // Etaper, der allerede er kørt, tælles efter det ur, der sendes med, ikke maskinens.
  const later = await postVerify({ supabase, seasonId: "s7", now: new Date(LATER), planTiers });
  assert.equal(later.pastStages, 10);
});

test("lange lister forkortes, men antallet står der", () => {
  const lines = formatShortfalls(Array.from({ length: 25 }, (_, i) => `mangel ${i}`));
  assert.match(lines[0], /25 mangler/);
  assert.equal(lines.at(-1), "   · og 5 mere");
});
