// #9164: loeb, etapeprofiler og tider skrives i hver sin omgang uden faelles transaktion. Proeven
// skriver ungdommens saeson 7-kalender til en aegte database, afbryder den efter HVER skrivning og
// midt i en skrivning, koerer den igen og kraever samme kalender som uden afbrydelse.
// Vejen er den, buildSeasonCalendar gaar: gates, toerkoersel, runSquadCalendar.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runOfflineSeasonGates } from "../scripts/dev/seasonCalendarGatesOffline.mjs";
import { countRaceDependencies, runSquadCalendar, scopeRacesToSquad, seasonUuid } from "../scripts/buildSeasonCalendar.js";
import { evaluateCalendarReplacementGate, evaluateSeasonCalendarWriteGate } from "./seasonCalendarGate.js";
import { fetchAllRows } from "./supabasePagination.js";
import { toStageProfileRow } from "./raceStageProfileGenerator.js";
import { materializeTierCalendars } from "./tierCalendarMaterializer.js";
import { calendarClient, MINI_EDITION_MIGRATIONS, openCalendarDb } from "./__fixtures__/youthCalendarDb9164.js";
import { source } from "./__fixtures__/trainingRaceSlot9248Schema.js";

const catalogFixture = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "racePoolCatalog.prod.json"), "utf8"));
const NOW = "2026-12-24T12:00:00Z";
const SEASON = seasonUuid(7);
const GROUPS = 6;
const FIRST_GROUP = { junior: 900, u23: 950 };
const EXPECTED = { junior: { races: 8, stages: 17 }, u23: { races: 9, stages: 27 } };
const SQUADS = ["junior", "u23"];
const CALENDAR_TABLES = ["races", "race_stage_profiles", "race_stage_schedule"];
const PLAN_ARGS = {
  seasonNumber: 7, seasonStartDate: "2026-12-27", from: new Date("2026-12-27T12:00:00Z"), realDays: 27, raceDayTarget: 135,
  seasonTransitionAt: new Date("2026-12-26T16:00:00Z"), seasonLastRaceDay: "2027-01-23",
};
const snapshotDir = mkdtempSync(join(tmpdir(), "cz-9164-"));

/** Saeson 7 som den staar foer ungdomskalenderen: aegte seniorkalender, mini-katalog og grupper. */
async function seasonBeforeYouth(t) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(NOW) });
  const db = await openCalendarDb(t, { now: NOW });
  const client = calendarClient(db);
  const insert = async (table, rows) => {
    const { error } = await client.from(table).insert(rows);
    assert.equal(error, null, `${table}: ${error?.message}`);
  };
  await db.exec("DELETE FROM public.league_divisions");
  await insert("league_divisions", catalogFixture.pools.map((p) => ({ id: p.id, tier: p.tier, pool_index: p.id, label: p.label, retired_at: p.retired_at ?? null, squad: "senior" })));
  for (const squad of SQUADS) {
    await insert("league_divisions", Array.from({ length: GROUPS }, (_, i) => ({ id: FIRST_GROUP[squad] + i, tier: 1, pool_index: i, label: `${squad} ${i}`, squad })));
  }
  await insert("race_pool", catalogFixture.catalog.map((c) => ({ ...c, squad: "senior" })));
  for (const name of MINI_EDITION_MIGRATIONS) await db.exec(await source(name));
  await insert("seasons", [{ id: SEASON, number: 7, status: "upcoming", start_date: PLAN_ARGS.seasonStartDate }]);

  const senior = await runOfflineSeasonGates({ seasonNumber: 7, firstDay: "2026-12-28", lastDay: PLAN_ARGS.seasonLastRaceDay });
  for (const tier of senior.plan.planTiers) {
    for (const pool of tier.pools) {
      const { data: races, error } = await client.from("races").insert(pool.raceRows.map((r) => ({
        season_id: SEASON, league_division_id: pool.leagueDivisionId, pool_race_id: r.pool_race_id, name: r.name, race_class: r.race_class,
        race_type: r.race_type, stages: r.stages, status: "scheduled", game_day_start: r.game_day_start, scheduled_for: r.scheduled_for, squad: "senior",
      }))).select("id, pool_race_id");
      assert.equal(error, null, error?.message);
      const idOf = new Map(races.map((r) => [r.pool_race_id, r.id]));
      await insert("race_stage_profiles", pool.raceRows.flatMap((r) => tier.profilesByPoolRaceId.get(r.pool_race_id).map((p) => toStageProfileRow(idOf.get(r.pool_race_id), p))));
      await insert("race_stage_schedule", pool.stageRows.map((s) => ({ race_id: idOf.get(s.pool_race_id), stage_number: s.stage_number, scheduled_at: s.scheduled_at, game_day: s.game_day })));
    }
  }
  return db;
}

/** Samme raekkefoelge som buildSeasonCalendar --squad: laes, doem, toerkoer, skriv. */
async function build(db, squad, { cutAfterWrite = null, replaceExisting = false } = {}) {
  const supabase = calendarClient(db, { cutAfterWrite });
  const exitBefore = process.exitCode;
  /** @type {string[]} */
  const errors = [];
  try {
    const { data: seasonRow } = await supabase.from("seasons").select("id, number, status, start_date").eq("id", SEASON).maybeSingle();
    const existingRaces = await fetchAllRows(() => scopeRacesToSquad(supabase.from("races").select("id, name, league_division_id, status").eq("season_id", SEASON), squad).order("id"));
    const dependentCounts = await countRaceDependencies({ supabase, raceIds: existingRaces.map((r) => r.id) });
    const replacement = evaluateCalendarReplacementGate({ existingRaceCount: existingRaces.length, dependentCounts });
    const { seasonNumber, ...planArgs } = PLAN_ARGS;
    const plan = await materializeTierCalendars({ supabase, seasonId: SEASON, seasonNumber, ...planArgs, squad, dryRun: true });
    const result = await runSquadCalendar({
      supabase, squad, seasonId: SEASON, seasonNumber, seasonRow, writeGate: evaluateSeasonCalendarWriteGate({ seasonRow }), replacement, existingRaces,
      apply: true, replaceExisting, snapshotDir, firstDay: "2026-12-28", window: { derived: false }, plan, materializeArgs: PLAN_ARGS,
      log: () => {}, logError: (/** @type {string} */ line) => errors.push(line),
    });
    return { ...result, exitCode: process.exitCode ?? 0, errors, writes: supabase.writes, crashed: null };
  } catch (/** @type {any} */ error) {
    return { applied: false, exitCode: 1, errors, writes: supabase.writes, crashed: error.message };
  } finally {
    process.exitCode = exitBefore;
  }
}

/** Alle raekker for de naevnte trupper. `ids: false` fjerner det, databasen selv finder paa. */
async function calendarOf(db, squads, { ids = false } = {}) {
  const drop = ids ? "" : " - 'id' - 'race_id' - 'created_at' - 'generated_at'";
  const { rows } = await db.query(`
    SELECT r.league_division_id AS pool, r.pool_race_id AS race, to_jsonb(r)${drop} AS row,
      (SELECT coalesce(jsonb_agg(to_jsonb(p)${drop} ORDER BY p.stage_number), '[]') FROM public.race_stage_profiles p WHERE p.race_id = r.id) AS profiles,
      (SELECT coalesce(jsonb_agg(to_jsonb(s)${drop} ORDER BY s.stage_number), '[]') FROM public.race_stage_schedule s WHERE s.race_id = r.id) AS schedule
    FROM public.races r WHERE r.season_id = $1 AND r.squad = ANY($2) ORDER BY 1, 2, r.id`, [SEASON, squads]);
  return rows;
}
const raceDays = async (db) => (await db.query("SELECT race_days_total, race_days_completed FROM public.seasons WHERE id = $1", [SEASON])).rows[0];
const clear = (db, squad) => db.query("DELETE FROM public.races WHERE season_id = $1 AND squad = $2", [SEASON, squad]);

function assertWhole(rows, squad) {
  assert.equal(rows.length, EXPECTED[squad].races * GROUPS);
  assert.equal(new Set(rows.map((r) => `${r.pool}:${r.race}`)).size, rows.length, `${squad}: samme loeb to gange i en gruppe`);
  const stageNumbers = (list) => list.map((s) => s.stage_number);
  for (const r of rows) {
    const every = Array.from({ length: r.row.stages }, (_, i) => i + 1);
    assert.deepEqual([stageNumbers(r.profiles), stageNumbers(r.schedule)], [every, every], `${squad} ${r.pool} ${r.row.name}`);
  }
  assert.equal(rows.reduce((n, r) => n + r.schedule.length, 0), EXPECTED[squad].stages * GROUPS);
}

test("ungdomskalenderen kan afbrydes efter hver skrivning og skrives igen til samme resultat", { timeout: 600000 }, async (t) => {
  const db = await seasonBeforeYouth(t);
  const seniorBefore = await calendarOf(db, ["senior"], { ids: true });
  assert.ok(seniorBefore.length > 100 && seniorBefore.every((r) => r.schedule.length === r.row.stages), "seniorkalenderen er hel");

  for (const squad of SQUADS) {
    const other = SQUADS.filter((s) => s !== squad);
    const untouchedBefore = await calendarOf(db, ["senior", ...other], { ids: true });
    const clean = await build(db, squad);
    assert.deepEqual([clean.applied, clean.exitCode, clean.crashed, clean.errors], [true, 0, null, []], squad);
    const wanted = await calendarOf(db, [squad]);
    const wantedDays = await raceDays(db);
    assertWhole(wanted, squad);
    const perGroup = CALENDAR_TABLES.map((table) => `insert ${table}`);
    assert.deepEqual(clean.writes, [...Array.from({ length: GROUPS }, () => perGroup).flat(), "update seasons"], "skrivningerne, der kan afbrydes imellem");

    const same = async (label) => {
      const rows = await calendarOf(db, [squad]);
      assertWhole(rows, squad);
      assert.deepEqual(rows, wanted, `${squad} ${label}: ikke samme kalender som uden afbrydelse`);
      assert.deepEqual(await raceDays(db), wantedDays, `${squad} ${label}: seasons`);
      assert.deepEqual(await calendarOf(db, ["senior", ...other], { ids: true }), untouchedBefore, `${squad} ${label}: en anden kalender er roert`);
    };

    await t.test(`${squad}: afbrudt efter hver af de ${clean.writes.length - 1} kalender-skrivninger`, async () => {
      for (let n = 1; n < clean.writes.length; n += 1) {
        await clear(db, squad);
        const cut = await build(db, squad, { cutAfterWrite: n });
        assert.match(cut.crashed ?? "", /afbrudt efter insert/, `${squad} ${n}`);
        const partial = await calendarOf(db, [squad]);
        assert.ok(partial.length > 0 && partial.length <= wanted.length);

        // Uden --replace-existing: et tydeligt stop, og intet skrives.
        const blocked = await build(db, squad);
        assert.deepEqual([blocked.applied, blocked.exitCode, blocked.writes], [false, 1, []], `${squad} ${n}`);
        assert.match(blocked.errors.join("\n"), /har allerede \d+ (junior|u23)-løb.*--replace-existing/s);
        assert.deepEqual(await calendarOf(db, [squad]), partial, `${squad} ${n}: stoppet aendrede noget`);

        const resumed = await build(db, squad, { replaceExisting: true });
        assert.deepEqual([resumed.applied, resumed.exitCode, resumed.crashed], [true, 0, null], `${squad} ${n}`);
        await same(`efter skrivning ${n} (${clean.writes[n - 1]})`);
      }
    });

    await t.test(`${squad}: afbrudt midt i en skrivning, i hver tabel`, async () => {
      for (const table of CALENDAR_TABLES) {
        await clear(db, squad);
        // Raekke 60 (loeb: raekke 20) afvises af databasen: en senere gruppe er halvt skrevet.
        await db.exec(`CREATE SEQUENCE public.cut_9164;
          CREATE FUNCTION public.cut_9164() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            IF nextval('public.cut_9164') = ${table === "races" ? 20 : 60} THEN RAISE EXCEPTION 'afbrudt midt i ${table}'; END IF; RETURN NEW; END $$;
          CREATE TRIGGER cut_9164 BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.cut_9164();`);
        const cut = await build(db, squad);
        await db.exec(`DROP TRIGGER cut_9164 ON public.${table}; DROP FUNCTION public.cut_9164(); DROP SEQUENCE public.cut_9164;`);
        assert.match(cut.crashed ?? "", new RegExp(`${table} insert .*afbrudt midt i ${table}`), `${squad} ${table}`);
        const partial = await calendarOf(db, [squad]);
        assert.ok(partial.length > 0 && partial.length < wanted.length, `${squad} ${table}: afbrudt midt i forloebet`);
        const resumed = await build(db, squad, { replaceExisting: true });
        assert.deepEqual([resumed.applied, resumed.exitCode], [true, 0], `${squad} ${table}`);
        await same(`midt i ${table}`);
      }
    });

    await t.test(`${squad}: genoptagelsen kan selv afbrydes, ogsaa mens den gamle kalender slettes`, async () => {
      const replaced = await build(db, squad, { replaceExisting: true });
      const deletes = replaced.writes.filter((w) => w.startsWith("delete"));
      assert.deepEqual(deletes, ["delete race_stage_schedule", "delete race_stage_profiles", "delete races"]);
      for (let n = 1; n <= deletes.length + 2; n += 1) {
        const cut = await build(db, squad, { replaceExisting: true, cutAfterWrite: n });
        assert.match(cut.crashed ?? "", /afbrudt efter/, `${squad} ${n}`);
        const resumed = await build(db, squad, { replaceExisting: true });
        assert.deepEqual([resumed.applied, resumed.exitCode, resumed.crashed], [true, 0, null], `${squad} ${n}`);
        await same(`genoptagelse afbrudt efter ${replaced.writes[n - 1]}`);
      }
    });
  }
  assert.deepEqual(await calendarOf(db, ["senior"], { ids: true }), seniorBefore, "seniorkalenderen er uroert");
  assert.ok(readdirSync(snapshotDir).some((f) => f.includes("season7-u23")), "den gamle kalender er gemt, foer den slettes");
});
