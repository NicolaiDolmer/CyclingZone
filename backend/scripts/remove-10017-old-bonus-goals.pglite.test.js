import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

import { pgSupabase } from "../lib/testdb/pgSupabase.ts";
import { applyRemovals, onlyApproved, planRemovals, restoreRemovals } from "./remove-10017-old-bonus-goals.js";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00+00:00";
const PLAN = [{ type: "min_riders", target: 9 }];
const bonus = (extra = {}) => ({ type: "signature_rider", target: 1, source: "bonus_offer", baseline: 0, ...extra });
const OLD = [bonus({ bonus_offer_id: id(13) }), bonus({ bonus_offer_id: id(10) }), bonus()];
const CURRENT = bonus({ bonus_offer_id: id(17), season_number: 7 });

async function world(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE seasons (id uuid PRIMARY KEY, number int, status text);
    CREATE TABLE board_consequences (id uuid PRIMARY KEY, expires_at_season_id uuid);
    CREATE TABLE board_mandates (id uuid PRIMARY KEY, team_id uuid, season_number int, status text, goals jsonb, updated_at timestamptz);
    CREATE TABLE board_profiles (id uuid PRIMARY KEY, team_id uuid, plan_type text, plan_start_season_number int, negotiation_status text, current_goals jsonb, satisfaction int, updated_at timestamptz);
    INSERT INTO seasons VALUES ('${id(3)}', 3, 'completed'), ('${id(7)}', 7, 'active');
    INSERT INTO board_consequences VALUES ('${id(13)}', '${id(3)}'), ('${id(10)}', NULL), ('${id(17)}', '${id(7)}'), ('${id(18)}', '${id(7)}');
  `);
  const mandate = (n, team, season, status, goals) => db.query("INSERT INTO board_mandates VALUES ($1,$2,$3,$4,$5,$6)", [id(n), id(team), season, status, JSON.stringify(goals), AT]);
  // jsonb-tekst eller jsonb-liste: begge former findes i driften.
  const plan = (n, team, season, status, goals, asText) => db.query("INSERT INTO board_profiles VALUES ($1,$2,'1yr',$3,$4,$5,60,$6)", [id(n), id(team), season, status, JSON.stringify(asText ? JSON.stringify(goals) : goals), AT]);
  await mandate(101, 1, 7, "active", [...PLAN, ...OLD, CURRENT]);
  await plan(201, 1, 7, "completed", [...PLAN, ...OLD, CURRENT], true);
  await mandate(102, 2, 7, "active", [...PLAN, OLD[0], bonus({ bonus_offer_id: id(18) })]);
  await plan(202, 2, 7, "completed", [...PLAN, OLD[0]], false);
  // Røres ikke: kun rigtige mål, historik, et ventende forslag og en ældre plan.
  await mandate(103, 3, 7, "active", [...PLAN, CURRENT]);
  await plan(203, 3, 7, "completed", [...PLAN, CURRENT], true);
  await mandate(104, 1, 3, "completed", [...PLAN, OLD[0]]);
  await mandate(105, 4, 7, "proposed", PLAN);
  await plan(205, 4, 7, "pending", [...PLAN, ...OLD], true);
  await plan(206, 2, 5, "completed", [...PLAN, ...OLD], true);
  return { db, supabase: pgSupabase(db) };
}

const snapshot = async (db) => ({
  mandates: (await db.query("SELECT * FROM board_mandates ORDER BY id")).rows,
  plans: (await db.query("SELECT * FROM board_profiles ORDER BY id")).rows,
});
const goalsOf = (row) => { const raw = row.goals ?? row.current_goals; return typeof raw === "string" ? JSON.parse(raw) : raw; };
const withoutLock = (snap) => ({ ...snap, mandates: snap.mandates.map(({ updated_at: _lock, ...row }) => row) });

async function withBackup(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cz-10017-"));
  const file = join(dir, "backup.json");
  try { await fn(file); } finally { try { unlinkSync(file); } catch { /* ikke skrevet */ } rmdirSync(dir); }
}

test("#10017 tørkørslen finder kun de gamle mål på den aktive sæsons planer og skriver intet", async (t) => {
  const { db, supabase } = await world(t);
  const before = await snapshot(db);
  const { seasonNumber, changes } = await planRemovals(supabase);
  assert.equal(seasonNumber, 7);
  assert.deepEqual(changes.map((c) => c.id).sort(), [id(101), id(102), id(201), id(202)]);
  assert.deepEqual(changes.find((c) => c.id === id(101)).removed.map((g) => g.offer_season), [3, null, null]);
  assert.deepEqual(await snapshot(db), before);
});

test("#10017 oprydningen fjerner de gamle, beholder sæsonens egne og kan rulles helt tilbage", async (t) => {
  const { db, supabase } = await world(t);
  const before = await snapshot(db);
  const { changes } = await planRemovals(supabase);
  await withBackup(async (backupFile) => {
    const result = await applyRemovals({ supabase, changes, backupFile });
    assert.deepEqual([result.cleaned.length, result.changedMeanwhile, result.leftAfter], [4, [], 0]);
    const after = await snapshot(db);
    const row = (list, n) => list.find((r) => r.id === id(n));
    assert.deepEqual(goalsOf(row(after.mandates, 101)), [...PLAN, CURRENT]);
    assert.deepEqual(goalsOf(row(after.mandates, 102)), [...PLAN, bonus({ bonus_offer_id: id(18), season_number: 7 })], "sæsonens eget mål får sit stempel");
    assert.equal(typeof row(after.plans, 201).current_goals, "string", "samme form som før");
    assert.deepEqual(goalsOf(row(after.plans, 201)), [...PLAN, CURRENT]);
    for (const n of [103, 104, 105]) assert.deepEqual(row(after.mandates, n), row(before.mandates, n));
    for (const n of [203, 205, 206]) assert.deepEqual(row(after.plans, n), row(before.plans, n));
    assert.deepEqual(after.plans.map((p) => [p.satisfaction, p.updated_at]), before.plans.map((p) => [p.satisfaction, p.updated_at]));
    await assert.rejects(applyRemovals({ supabase, changes, backupFile }), /EEXIST/);

    assert.equal((await restoreRemovals({ supabase, backupFile })).restored.length, 4);
    assert.deepEqual(withoutLock(await snapshot(db)), withoutLock(before));
  });
});

test("#10017 ændrer en række sig imens, røres den ikke, og nye rækker kræver ejerens ja", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planRemovals(supabase);
  await db.query("UPDATE board_mandates SET goals = goals || $1::jsonb WHERE id = $2", [JSON.stringify([bonus({ season_number: 7, bonus_offer_id: id(19) })]), id(101)]);
  const fresh = await planRemovals(supabase);
  assert.deepEqual(onlyApproved(fresh.changes, changes).notApproved.map((c) => c.id), [id(101)]);
  await withBackup(async (backupFile) => {
    const result = await applyRemovals({ supabase, changes, backupFile });
    assert.deepEqual(result.changedMeanwhile, [`board_mandates:${id(101)}`]);
  });
  const { rows } = await db.query("SELECT goals FROM board_mandates WHERE id = $1", [id(101)]);
  assert.equal(rows[0].goals.length, 6);
});

test("#10017 springes en plan over, tælles den som tilbage, og næste kørsel tager den", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planRemovals(supabase);
  await db.query("UPDATE board_profiles SET current_goals = current_goals || $1::jsonb WHERE id = $2", [JSON.stringify([bonus({ season_number: 7, bonus_offer_id: id(19) })]), id(202)]);
  await withBackup(async (backupFile) => {
    const result = await applyRemovals({ supabase, changes, backupFile });
    assert.deepEqual([result.changedMeanwhile, result.leftAfter], [[`board_profiles:${id(202)}`], 1]);
  });
  const again = await planRemovals(supabase);
  assert.deepEqual(again.changes.map((c) => c.id), [id(202)]);
  await withBackup(async (backupFile) => assert.equal((await applyRemovals({ supabase, changes: again.changes, backupFile })).leftAfter, 0));
});

test("#10017 er sæsonen lukket imens, røres hverken historikken eller den næste plan", async (t) => {
  const { db, supabase } = await world(t);
  const { changes } = await planRemovals(supabase);
  await withBackup(async (backupFile) => {
    await db.exec("UPDATE board_mandates SET status = 'completed'; UPDATE board_profiles SET plan_start_season_number = 8");
    const before = await snapshot(db);
    assert.equal((await applyRemovals({ supabase, changes, backupFile })).changedMeanwhile.length, 4);
    assert.deepEqual(await snapshot(db), before);
  });
});

test("#10017 scriptet stopper, når to sæsoner er aktive", async (t) => {
  const { db, supabase } = await world(t);
  await db.exec("UPDATE seasons SET status = 'active'");
  await assert.rejects(planRemovals(supabase), /præcis én sæson/);
});
