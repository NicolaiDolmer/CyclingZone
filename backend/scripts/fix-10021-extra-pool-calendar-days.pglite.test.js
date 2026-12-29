import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

import { pgSupabase } from "../lib/testdb/pgSupabase.ts";
import { applyFixes, onlyApproved, planFixes, restoreFixes } from "./fix-10021-extra-pool-calendar-days.js";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (day) => `2026-12-${28 + day}T12:00:00+00:00`;

async function world(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE seasons (id uuid PRIMARY KEY, number int, status text, race_days_total int, race_days_completed int);
    CREATE TABLE league_divisions (id int PRIMARY KEY, overflow_season_id uuid);
    CREATE TABLE races (id uuid PRIMARY KEY, name text, season_id uuid, league_division_id int, pool_race_id uuid, scheduled_for timestamptz, game_day_start int, status text);
    INSERT INTO seasons VALUES ('${id(6)}', 6, 'completed', 4, 4), ('${id(7)}', 7, 'active', 6, 1);
    INSERT INTO league_divisions VALUES (1, NULL), (2, NULL), (3, '${id(6)}'), (4, '${id(7)}');
  `);
  const race = (n, season, pool, source, day, gameDay, status = "scheduled") => db.query(
    "INSERT INTO races VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [id(n), `Race ${source}`, id(season), pool, id(source), at(day), gameDay, status]);
  for (const pool of [1, 2]) for (let day = 0; day < 4; day += 1) await race(pool * 100 + day, 7, pool, 50 + day, day, day, day === 0 ? "completed" : "scheduled");
  // Den ekstra pulje: to løb med etapens løbsdag, ét der tilfældigvis er rigtigt.
  await race(401, 7, 4, 51, 1, 8);
  await race(402, 7, 4, 52, 2, 2);
  await race(403, 7, 4, 53, 3, 18);
  // En ekstra pulje fra en afsluttet sæson er historik.
  await race(301, 6, 3, 51, 1, 8, "completed");
  return { db, supabase: pgSupabase(db) };
}

const snapshot = async (db) => ({
  races: (await db.query("SELECT * FROM races ORDER BY id")).rows,
  seasons: (await db.query("SELECT * FROM seasons ORDER BY id")).rows,
});

async function withBackup(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cz-10021-"));
  const file = join(dir, "backup.json");
  try { await fn(file); } finally { try { unlinkSync(file); } catch { /* ikke skrevet */ } rmdirSync(dir); }
}

test("#10021 tørkørslen finder kun de forkerte dage i den aktive sæsons ekstra pulje og skriver intet", async (t) => {
  const { db, supabase } = await world(t);
  const before = await snapshot(db);
  const plan = await planFixes(supabase);
  assert.deepEqual(plan.changes.map(({ id: raceId, before: from, after }) => [raceId, from, after]).sort(), [[id(401), 8, 1], [id(403), 18, 3]]);
  assert.deepEqual(plan.raceDays.before, { total: 6, completed: 1 });
  assert.deepEqual(plan.raceDays.after, { total: 4, completed: 1 });
  assert.deepEqual(await snapshot(db), before);
});

test("#10021 kørslen retter dagene og sæsonens tal, og tilbagerulningen giver alt tilbage", async (t) => {
  const { db, supabase } = await world(t);
  const before = await snapshot(db);
  const { changes } = await planFixes(supabase);
  await withBackup(async (backupFile) => {
    const result = await applyFixes({ supabase, changes, backupFile });
    assert.equal(result.changed.length, 2);
    assert.deepEqual(result.changedMeanwhile, []);
    assert.equal(result.leftAfter, 0);
    assert.deepEqual(result.raceDays, { total: 4, completed: 1 });
    const after = await snapshot(db);
    assert.deepEqual(after.races.map(({ game_day_start: _day, ...row }) => row), before.races.map(({ game_day_start: _day, ...row }) => row));
    await assert.rejects(() => applyFixes({ supabase, changes, backupFile }), /EEXIST/);
    await restoreFixes({ supabase, backupFile });
    assert.deepEqual(await snapshot(db), before);
  });
});

test("#10021 et løb, der er flyttet imens, røres ikke", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  await db.query("UPDATE races SET scheduled_for = $1 WHERE id = $2", [at(2), id(401)]);
  await withBackup(async (backupFile) => {
    await assert.rejects(() => applyFixes({ supabase, changes, backupFile }), /mulige kalenderdage/);
  });
  const { rows } = await db.query("SELECT game_day_start FROM races WHERE id = $1", [id(401)]);
  assert.deepEqual(rows, [{ game_day_start: 8 }]);
});

test("#10021 kun rækker, der er præcis som godkendt, må ændres; uden kilde stopper scriptet", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  const { approved, notApproved } = onlyApproved(changes, [changes[0], { ...changes[1], after: 99 }]);
  assert.deepEqual([approved.length, notApproved.length], [1, 1]);
  await db.query("DELETE FROM races WHERE league_division_id IN (1, 2) AND pool_race_id = $1", [id(53)]);
  await assert.rejects(() => planFixes(supabase), /0 mulige kalenderdage/);
});

test("#10021 fejlede genoptællingen, retter en ny kørsel uden ændringer sæsonens tal", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  for (const change of changes) await db.query("UPDATE races SET game_day_start = $1 WHERE id = $2", [change.after, change.id]);
  assert.deepEqual((await planFixes(supabase)).changes, []);
  await withBackup(async (backupFile) => {
    assert.deepEqual((await applyFixes({ supabase, changes: [], backupFile })).raceDays, { total: 4, completed: 1 });
  });
});

test("#10021 scriptet stopper, hvis midten ellers blev sprunget over (bestyrelsens midtvejstjek)", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  // To dage kørt: den rigtige midte (2 af 4) er nået, den oppustede (3 af 6) er ikke.
  await db.query("UPDATE races SET status = 'completed' WHERE season_id = $1 AND game_day_start = 1", [id(7)]);
  const before = await snapshot(db);
  await withBackup(async (backupFile) => {
    await assert.rejects(() => applyFixes({ supabase, changes, backupFile }), /midtvejstjek/);
  });
  assert.deepEqual(await snapshot(db), before);
});

test("#10021 scriptet stopper også, hvis midten ellers blev krydset to gange", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  // Gemt som nået (3 af 6), men den rigtige midte er ikke nået (1 af 4).
  await db.query("UPDATE seasons SET race_days_completed = 3 WHERE id = $1", [id(7)]);
  const before = await snapshot(db);
  await withBackup(async (backupFile) => {
    await assert.rejects(() => applyFixes({ supabase, changes, backupFile }), /midtvejstjek/);
  });
  assert.deepEqual(await snapshot(db), before);
});

test("#10021 tilbagerulning stopper, når den flytter midten", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  await withBackup(async (backupFile) => {
    await applyFixes({ supabase, changes, backupFile });
    // To dage kørt: 2 af 4 er nået; rullet tilbage ville det være 2 af 6.
    await db.query("UPDATE races SET status = 'completed' WHERE season_id = $1 AND game_day_start = 1 AND league_division_id <> 4", [id(7)]);
    await db.query("UPDATE seasons SET race_days_completed = 2 WHERE id = $1", [id(7)]);
    const reached = await snapshot(db);
    await assert.rejects(() => restoreFixes({ supabase, backupFile }), /midtvejstjek/);
    assert.deepEqual(await snapshot(db), reached);
  });
});

test("#10021 tilbagerulning tæller kopiens sæson, også når et kildeløb er flyttet", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planFixes(supabase);
  await withBackup(async (backupFile) => {
    await applyFixes({ supabase, changes, backupFile });
    await db.query("UPDATE races SET scheduled_for = scheduled_for + interval '1 hour' WHERE season_id = $1 AND league_division_id <> 4", [id(7)]);
    await restoreFixes({ supabase, backupFile });
  });
  const { rows } = await db.query("SELECT race_days_total FROM seasons WHERE id = $1", [id(7)]);
  assert.equal(rows[0].race_days_total, 6);
});
