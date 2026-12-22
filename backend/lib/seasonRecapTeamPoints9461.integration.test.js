// #9461 · get_season_recap: point pr. løb og præmier på holdet, rytteren kørte for.
// Kørt mod en ægte Postgres-motor (PGlite) med de committede migrationer.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";

import { createTestDb, readMigration, RESULT_AGGREGATE_SCHEMA_FILES } from "./testdb/createTestDb.js";
import { sanitizeForPglite } from "./testdb/sanitizeForPglite.js";

const OLD_FILE = "2026-12-19-9056-season-recap-race-first.sql";
const NEW_FILE = "2026-12-22-9461-season-recap-points-by-result-team.sql";

let db;
before(async () => {
  db = await createTestDb({ files: [...RESULT_AGGREGATE_SCHEMA_FILES, "2026-09-26-5390-season-recap-classic-wins.sql", OLD_FILE] });
});
after(async () => {
  if (db) await db.close();
});

const id = async (sql, params) => (await db.query(sql, params)).rows[0].id;
const recap = async (season) => (await db.query("SELECT public.get_season_recap($1) AS r", [season])).rows[0].r;

test("#9461: point og præmier følger holdet på resultatet, og resten af svaret er uændret", async () => {
  const season = await id("INSERT INTO seasons (number, status) VALUES (1, 'active') RETURNING id");
  const pool = await id("INSERT INTO league_divisions (tier, pool_index, label) VALUES (1, 0, 'Pulje 1') RETURNING id");
  const team = (name, ai) =>
    id("INSERT INTO teams (name, is_ai, division, league_division_id) VALUES ($1, $2, 1, $3) RETURNING id", [name, ai, pool]);
  const seller = await team("Sælger", false);
  const buyer = await team("Køber", false);
  const ai = await team("AI-holdet", true);
  const rider = (last, t) =>
    id("INSERT INTO riders (firstname, lastname, team_id, nationality_code, squad, is_academy) VALUES ('R', $1, $2, 'DK', 'senior', false) RETURNING id", [last, t]);
  const own = await rider("Egen", seller);
  const sold = await rider("Solgt", buyer); // kørte for sælgeren, står nu hos køberen
  const toAi = await rider("TilAi", ai); // kørte for sælgeren, står nu på et AI-hold
  const aiRider = await rider("Ai", ai);
  const race = (name, squad) =>
    id("INSERT INTO races (season_id, name, race_type, stages, status, squad, league_division_id) VALUES ($1, $2, 'single', 1, 'completed', $3, $4) RETURNING id", [season, name, squad, pool]);
  const senior = await race("Klassiker", "senior");
  const youth = await race("U23-løb", "u23");
  for (const [r, type, rank, rid, t, points, prize] of [
    [senior, "gc", 1, sold, seller, 50, 500],
    [senior, "gc", 2, own, seller, 30, 300],
    [senior, "gc", 3, toAi, seller, 10, 100],
    [senior, "gc", 4, aiRider, ai, 8, 80],
    [senior, "team", 1, null, seller, 5, 200],
    [senior, "stage", 1, own, seller, 0, 0],
    [youth, "gc", 1, own, seller, 99, 999],
  ]) {
    await db.query(
      "INSERT INTO race_results (race_id, stage_number, result_type, rank, rider_id, team_id, points_earned, prize_money, imported_at) VALUES ($1, 1, $2, $3, $4, $5, $6, $7, '2026-12-22T12:00:00Z')",
      [r, type, rank, rid, t, points, prize],
    );
  }

  const old = await recap(season);
  assert.deepEqual(old.team_race_prize[senior], { [seller]: 300, [buyer]: 500 }, "fejlen: køberen fik sælgerens præmie");

  const sql = sanitizeForPglite(readMigration(NEW_FILE));
  await db.exec(sql);
  await db.exec(sql); // auto-migrate må gerne køre den igen
  const now = await recap(season);

  assert.deepEqual(now.team_race_prize, { [senior]: { [seller]: 1100 } });
  assert.deepEqual(now.team_race_points, { [senior]: { [seller]: 95 } });
  const rest = ({ team_race_prize: _p, team_race_points: _q, ...r }) => r;
  assert.deepEqual(rest(now), rest(old));
  assert.ok(now.stage_kings.length > 0 && now.classic_kings.length > 0, "de uændrede nøgler er ikke tomme");
});
