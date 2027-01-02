// #7982: freeze_train_now_date_entries slår dagens etaper op én gang for hele holdet.
// Trykkets træning afhænger af frysningen gennem instant_entry_snapshot og instant_game_days.
// Derfor køres den gamle udgave (2026-11-09-7737) og den nye på præcis samme data i PostgreSQL 17
// (PGlite), og svar, fejl og hver låserække skal være ens. Den gamle udgave er facit.
// PGlite har én forbindelse: samtidige tryk prøves ikke her.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const file = async (name) => (await readFile(new URL(`../../database/${name}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const NEW = "2027-01-02-7982-freeze-lookup-once.sql";
const OLD = "2026-11-09-7737-train-now-instant.sql";
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = id(1), OTHER_TEAM = id(2), SEASON = id(900), OTHER_SEASON = id(901), NOW = "2026-11-09T06:00:00Z";
const DATES = ["2026-11-09", "2026-10-25", "2027-03-28"]; // almindelig dag, 25 timer, 23 timer
const ROSTER = Array.from({ length: 8 }, (_, i) => id(11 + i)), STRANGER = id(99);

let db, oldFreeze, newFreeze;
before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL("./__fixtures__/trainingHeldSchema.sql", import.meta.url), "utf8"));
  for (const name of ["2026-09-29-5928-training-condition-date.sql", "2026-09-29-5928-training-condition-partial.sql", "2026-09-29-5928-training-condition-recovery.sql", "2026-09-29-5928-training-condition-initialization.sql"]) await db.exec(await file(name));
  await db.exec("ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid(); ALTER TABLE app_config ADD COLUMN description text");
  for (const name of ["2026-09-30-5860-shared-race-day-recovery.sql", "2026-10-10-6439-training-follows-rider.sql", "2026-10-01-traen-nu-locks.sql"]) await db.exec(await file(name));
  await db.exec("CREATE TABLE race_entries(race_id uuid,rider_id uuid,team_id uuid,race_role text,PRIMARY KEY(race_id,rider_id))");
  for (const name of ["2026-10-25-6461-train-now-whole-day.sql", OLD, "2026-11-10-7737-train-now-bonus.sql", "2026-11-10-7737-train-now-instant-beta.sql"]) await db.exec(await file(name));
  oldFreeze = (await file(OLD)).match(/CREATE OR REPLACE FUNCTION public\.freeze_train_now_date_entries[\s\S]*?\n\$\$;/)[0];
  newFreeze = await file(NEW);
  await db.exec([...ROSTER, STRANGER].map((r) => `INSERT INTO riders VALUES('${r}','${TEAM}');`).join(""));
});
after(() => db.close());

const lit = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : typeof v === "object" ? `'${JSON.stringify(v)}'::jsonb` : `'${v}'`);
const insert = (table, row) => db.exec(`INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.values(row).map(lit).join(",")})`);
const scalar = async (sql) => Object.values((await db.query(sql)).rows[0])[0];

async function seed({ date = DATES[0], locks = ROSTER, stages = [], entries = [], loads = [], results = [], incidents = [], frozen = {} }) {
  await db.exec("DELETE FROM training_train_now_locks; DELETE FROM training_date_work; DELETE FROM race_entries; DELETE FROM race_stage_schedule; DELETE FROM race_simulation_runs; DELETE FROM training_race_loads; DELETE FROM race_results; DELETE FROM race_incidents; DELETE FROM races;");
  await db.exec(`INSERT INTO training_date_work(team_id,season_id,tick_date,game_days,expected_rider_ids,opening_conditions,deadline_at,status,created_at,updated_at)
    VALUES('${TEAM}','${SEASON}','${date}','{41,42,43,44,45}','{${ROSTER}}','{}','${NOW}','partial','${NOW}','${NOW}')`);
  const races = new Set();
  for (const s of stages) {
    if (!races.has(s.race)) await insert("races", { id: s.race, season_id: s.season ?? SEASON, race_type: s.type ?? "stage_race", stages_completed: s.completed ?? 0, finalize_state: s.finalizing ? { step: 1 } : null });
    races.add(s.race);
    await insert("race_stage_schedule", { race_id: s.race, stage_number: s.stage, game_day: s.day, scheduled_at: s.at });
    if (s.list !== undefined) await db.exec(`INSERT INTO race_simulation_runs(race_id,stage_number,entrant_snapshot) VALUES('${s.race}',${s.stage},${s.list === null ? "NULL" : `'${JSON.stringify(s.list)}'::jsonb`})`);
  }
  for (const [race_id, rider_id] of entries) await insert("race_entries", { race_id, rider_id, team_id: TEAM });
  // Løbsdagen er kun unik pr. rytter her; frysningen læser den ikke.
  for (const [i, [race_id, stage_number, rider_id]] of loads.entries()) await insert("training_race_loads", { race_id, stage_number, rider_id, season_id: SEASON, game_day: i + 1, tick_date: date, load: 1 });
  for (const [race_id, stage_number, rider_id, result_type] of results) await insert("race_results", { race_id, stage_number, rider_id, result_type });
  for (const [race_id, stage_number, rider_id, outcome] of incidents) await insert("race_incidents", { race_id, stage_number, rider_id, outcome });
  for (const rider of locks) await insert("training_train_now_locks", { rider_id: rider, tick_date: date, season_id: SEASON, team_id: TEAM, instant_at: NOW, instant_entry_snapshot: frozen[rider] ?? null });
}

// Kører frysningen med én udgave og ruller alt tilbage, så den anden får samme udgangspunkt.
async function run(definition, { date = DATES[0], riders = ROSTER, now = NOW, team = TEAM, twice = false }) {
  await db.exec(definition);
  await db.exec("BEGIN");
  try {
    const before = Number(await scalar("SELECT COALESCE(seq_scan,0)+COALESCE(idx_scan,0) FROM pg_stat_xact_user_tables WHERE relname='race_stage_schedule'"));
    const call = () => db.query("SELECT freeze_train_now_date_entries($1,$2,$3,$4::uuid[],$5) AS r", [team, SEASON, date, riders, now]);
    const answer = (await call()).rows[0].r;
    if (twice) { await db.exec("DELETE FROM race_entries; DELETE FROM race_simulation_runs"); assert.deepEqual((await call()).rows[0].r, answer); }
    const scans = Number(await scalar("SELECT COALESCE(seq_scan,0)+COALESCE(idx_scan,0) FROM pg_stat_xact_user_tables WHERE relname='race_stage_schedule'")) - before;
    const rows = (await db.query("SELECT to_jsonb(l) AS row FROM training_train_now_locks l ORDER BY rider_id")).rows.map((x) => x.row);
    // Låsene er en del af reglen: hold- og rytternøgler, og at en urørt (frosset) række også er låst.
    const keys = (await db.query("SELECT classid::text,objid::text,mode FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() ORDER BY 1,2")).rows;
    const held = (await db.query("SELECT rider_id,xmax::text=pg_current_xact_id()::text AS held FROM training_train_now_locks ORDER BY rider_id")).rows;
    return { same: { answer, rows, keys, held }, scans };
  } catch (error) {
    return { same: { raised: error.message } };
  } finally { await db.exec("ROLLBACK"); }
}
async function bothGive(options = {}) {
  const expected = await run(oldFreeze, options), actual = await run(newFreeze, options);
  assert.deepEqual(actual.same, expected.same);
  return actual.same;
}
const slotsOf = (result, rider) => result.answer.find((x) => x.rider_id === rider).slots.map((s) => `${Number(s.raceId.slice(-4))}/${s.stageNumber}`);

const [A, B, C, D, E] = ROSTER, R = (n) => id(800 + n), NOON = "2026-11-09T12:00:00Z";

test("dagens etaper læses én gang, uanset hvor mange ryttere der trykkes for", async () => {
  await seed({ stages: [{ race: R(1), stage: 1, day: 41, at: NOON, list: ROSTER }] });
  const one = await run(newFreeze, { riders: [A] }), all = await run(newFreeze, { riders: ROSTER });
  assert.equal(one.scans, 1);
  assert.equal(all.scans, 1);
});

test("startlisten bestemmer, når den er gyldig; ellers bestemmer udtagelsen", async () => {
  const bad = [undefined, null, {}, "x", 7, [""], [null], [3], [{}], [{ rider_id: "" }], [{ rider_id: 5 }], [A, null], [[A]]];
  await seed({
    stages: [
      { race: R(1), stage: 1, day: 41, at: NOON, list: [A, { rider_id: B }, A, { rider_id: A, name: "x" }, "not-a-uuid"] },
      { race: R(2), stage: 1, day: 42, at: NOON, list: [] },
      ...bad.map((list, i) => ({ race: R(10 + i), stage: 1, day: 43, at: NOON, list })),
    ],
    entries: [[R(1), C], [R(2), C], ...bad.map((_, i) => [R(10 + i), D])],
  });
  const result = await bothGive();
  assert.deepEqual(slotsOf(result, A), ["801/1"]);
  assert.deepEqual(slotsOf(result, B), ["801/1"]);
  assert.deepEqual(slotsOf(result, C), []);
  assert.equal(slotsOf(result, D).length, bad.length);
});

test("en afgjort etape med skrevet belastning er ikke en åben plads", async () => {
  const at = NOON, list = [A, B, C, D];
  await seed({
    stages: [
      { race: R(1), stage: 1, day: 41, at, list, completed: 1 }, { race: R(2), stage: 1, day: 42, at, list, completed: 1, finalizing: true },
      { race: R(3), stage: 1, day: 43, at, list }, { race: R(4), stage: 1, day: 44, at, list, type: "single" }, { race: R(5), stage: 1, day: 45, at, list },
    ],
    loads: [1, 2, 3, 4, 5].flatMap((n) => [[R(n), 1, A], [R(n), 1, B]]),
    results: [[R(3), 1, A, "stage"], [R(3), 1, B, "gc"], [R(4), 1, A, "gc"], [R(3), 1, C, "stage"]],
    incidents: [[R(5), 1, A, "abandon"], [R(5), 1, B, "time_loss"], [R(5), 1, C, "abandon"]],
  });
  const result = await bothGive();
  assert.deepEqual(slotsOf(result, A), ["802/1"]);
  assert.deepEqual(slotsOf(result, B), ["802/1", "803/1", "804/1", "805/1"]);
  assert.equal(slotsOf(result, C).length, 5);
});

test("datoen er det danske døgn, også når uret stilles", async () => {
  const edges = { "2026-11-09": ["2026-11-08T23:00:00Z", "2026-11-09T23:00:00Z"], "2026-10-25": ["2026-10-24T22:00:00Z", "2026-10-25T23:00:00Z"], "2027-03-28": ["2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z"] };
  for (const date of DATES) {
    const [from, to] = edges[date].map((t) => Date.parse(t));
    const times = [from - 1, from, to - 1, to].map((t) => new Date(t).toISOString());
    await seed({ date, stages: [...times.map((at, i) => ({ race: R(1 + i), stage: 1, day: 41 + i, at, list: [A] })), { race: R(9), stage: 1, day: 41, at: times[1], list: [A], season: OTHER_SEASON }] });
    assert.deepEqual(slotsOf(await bothGive({ date }), A), ["802/1", "803/1"], date);
  }
});

test("et nyt tryk ændrer aldrig en frosset rytter", async () => {
  const kept = { raceIds: [], slots: [{ raceId: R(7), stageNumber: 3, gameDay: 42 }] };
  await seed({ stages: [{ race: R(1), stage: 1, day: 41, at: NOON, list: ROSTER }], frozen: { [A]: kept } });
  const result = await bothGive({ twice: true });
  assert.deepEqual(slotsOf(result, A), ["807/3"]);
  assert.equal(result.held.find((x) => x.rider_id === A).held, true);
  assert.equal(result.keys.length, 1 + ROSTER.length);
  assert.deepEqual(slotsOf(result, B), ["801/1"]);
});

test("frysningen gemmer også udtagelser for et andet hold og løb andre dage", async () => {
  await seed({ stages: [{ race: R(1), stage: 1, day: 41, at: NOON }, { race: R(2), stage: 1, day: 42, at: "2026-11-12T12:00:00Z" }], entries: [[R(2), A]] });
  await insert("race_entries", { race_id: R(1), rider_id: A, team_id: OTHER_TEAM });
  const result = await bothGive();
  assert.deepEqual(result.rows.find((x) => x.rider_id === A).instant_entry_snapshot.raceIds, [R(1), R(2)]);
  assert.deepEqual(slotsOf(result, A), ["801/1"]);
});

test("en lås fra et andet hold eller en anden sæson tæller ikke", async () => {
  for (const change of [`team_id='${OTHER_TEAM}'`, `season_id='${OTHER_SEASON}'`]) {
    await seed({});
    await db.exec(`UPDATE training_train_now_locks SET ${change} WHERE rider_id='${B}'`);
    assert.match((await bothGive()).raised, /Registered press rider required/);
  }
});

test("samme fejl: ukendt rytter, manglende lås, manglende tid, tomt og dobbelt udvalg", async () => {
  await seed({ locks: ROSTER.slice(0, 4), stages: [{ race: R(1), stage: 1, day: 41, at: NOON, list: ROSTER }] });
  assert.match((await bothGive({ riders: [A, STRANGER] })).raised, /Registered date roster required/);
  assert.match((await bothGive({ riders: [A, E] })).raised, /Registered press rider required/);
  assert.match((await bothGive({ now: null })).raised, /Registered date roster required/);
  assert.match((await bothGive({ riders: null })).raised, /Registered date roster required/);
  assert.match((await bothGive({ team: OTHER_TEAM })).raised, /no rows/);
  assert.match((await bothGive({ riders: [A, null] })).raised, /Registered press rider required/);
  assert.deepEqual((await bothGive({ riders: [] })).answer, []);
  assert.equal((await bothGive({ riders: [B, A, B] })).answer.length, 2);
});

test("tilfældige dage: gammel og ny udgave er ens felt for felt", async () => {
  let state = 7982;
  const rnd = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  let slots = 0;
  for (let round = 0; round < 60; round++) {
    const date = pick(DATES), start = Date.parse(`${date}T00:00:00Z`) - 4 * 3600e3;
    const entries = [], loads = [], results = [], incidents = [], stages = [];
    for (let n = 1; n <= 6; n++) {
      const race = R(n), season = rnd() < 0.1 ? OTHER_SEASON : SEASON, type = pick(["single", "stage_race"]), completed = Math.floor(rnd() * 3), finalizing = rnd() < 0.3;
      for (const rider of ROSTER) if (rnd() < 0.4) entries.push([race, rider]);
      for (let stage = 1; stage <= 2; stage++) {
        const some = ROSTER.filter(() => rnd() < 0.5).map((r) => (rnd() < 0.5 ? r : { rider_id: r }));
        stages.push({ race, stage, season, type, completed, finalizing, day: 41 + Math.floor(rnd() * 5), at: new Date(start + Math.floor(rnd() * 32) * 3600e3).toISOString(), list: pick([undefined, null, some, some, some, [...some, null], { a: 1 }]) });
        for (const rider of ROSTER) {
          if (rnd() < 0.5) loads.push([race, stage, rider]);
          if (rnd() < 0.3) results.push([race, stage, rider, pick(["stage", "gc", "points"])]);
          if (rnd() < 0.2) incidents.push([race, stage, rider, pick(["abandon", "time_loss"])]);
        }
      }
    }
    await seed({ date, stages, entries, loads, results, incidents });
    const result = await bothGive({ date, riders: ROSTER.filter(() => rnd() < 0.8) });
    slots += result.answer.reduce((sum, x) => sum + x.slots.length, 0);
  }
  assert.ok(slots > 200, `kun ${slots} åbne pladser prøvet`);
});

test("kun serveren må kalde funktionen", async () => {
  await db.exec(newFreeze);
  const may = (role) => scalar(`SELECT has_function_privilege('${role}','freeze_train_now_date_entries(uuid,uuid,date,uuid[],timestamptz)','EXECUTE')`);
  assert.deepEqual([await may("anon"), await may("authenticated"), await may("service_role")], [false, false, true]);
  assert.equal(await scalar("SELECT prosecdef FROM pg_proc WHERE proname='freeze_train_now_date_entries'"), false);
});
