// #8118 · Bestyrelsens hukommelse ved sæsonslut må kun se TIDLIGERE sæsoner.
//
// Sæsonslut evaluerer holdets planer én ad gangen og skriver hver plans snapshot,
// før næste plan evalueres. Den gamle læsning (`team_id`, nyeste 3) tog derfor
// en søsterplans snapshot fra SAMME sæson med som "historik". Prod 19/12: et
// nyt hold med 5/5 mål nået faldt 79 → 78 i tillid ved S5-slut, fordi
// 5-årsplanens S5-snapshot (4/6) trak 1-årsplanens dom ned. Weekend-kørslerne,
// som så 0 snapshots, havde regnet 1 point højere.
//
// Bevist mod ægte Postgres (PGlite, AGENTS regel 43): filteret er SQL, ikke JS.
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { loadSeasonEndRecentSnapshots } from "./boardGoalContext.js";
import { evaluateBoardSeason } from "./boardEvaluation.js";

const TEAM = "00000000-0000-4000-8000-0000000000aa";
const OTHER_TEAM = "00000000-0000-4000-8000-0000000000bb";
const S = (n) => `00000000-0000-4000-8000-00000000000${n}`;

async function fixture(t, rows) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE board_plan_snapshots (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      team_id uuid, board_id text, season_id uuid, season_number integer,
      goals_met integer, goals_total integer, satisfaction_delta integer,
      created_at timestamptz
    );
  `);
  for (const r of rows) {
    await db.query(
      `INSERT INTO board_plan_snapshots (team_id, board_id, season_id, season_number, goals_met, goals_total, satisfaction_delta, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [r.team_id ?? TEAM, r.board_id, S(r.season), r.season, r.goals_met, r.goals_total, r.satisfaction_delta, r.created_at],
    );
  }
  return { db, client: createPgFixtureClient(db) };
}

// Holdet fra prod-sagen, anonymiseret: alle fem 1-årsmål nået, ny i sæson 5.
const board1yr = {
  satisfaction: 50,
  plan_type: "1yr",
  focus: "balanced",
  current_goals: [
    { type: "min_riders", target: 10 },
    { type: "stage_wins", target: 2 },
    { type: "no_outstanding_debt", target: 0 },
    { type: "top_n_finish", target: 6 },
    { type: "relative_rank", target: 3 },
  ],
};
const team = { id: TEAM, division: 3, sponsor_income: 240000, riders: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}` })) };
const standing = { team_id: TEAM, division: 3, rank_in_division: 6, stage_wins: 7, gc_wins: 0 };
const ctx = (recentSnapshots) => ({
  planDuration: 1, seasonsCompleted: 1, isFinalSeason: true,
  activeLoanCount: 0, activeDebt: 0, balance: 438000, hasSeasonData: true,
  cumulativeStats: { stageWins: 7, gcWins: 0 },
  divisionManagerCount: 20, divisionTeamCount: 26,
  recentSnapshots,
});

test("#8118 · sæsonslut læser ikke en søsterplans snapshot fra samme sæson", async (t) => {
  const { db, client } = await fixture(t, [
    // 5-årsplanens S5-snapshot, skrevet sekundet før 1-årsplanen evalueres.
    { board_id: "5yr", season: 5, goals_met: 4, goals_total: 6, satisfaction_delta: 27, created_at: "2026-11-28T18:18:00Z" },
  ]);

  const { data, error } = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(5) });
  assert.equal(error, null);
  assert.deepEqual(data, [], "et nyt hold har ingen historik ved sin første sæsonslut");

  // Den gamle læsning (uden sæsonfilter) fik søsterplanens række med.
  const legacy = (await db.query(
    "SELECT goals_met, goals_total, satisfaction_delta FROM board_plan_snapshots WHERE team_id=$1 ORDER BY created_at DESC LIMIT 3",
    [TEAM],
  )).rows;
  assert.equal(legacy.length, 1);

  // Spillervendt effekt: med alle mål nået trak den lånte række dommen ned.
  const weekendLike = evaluateBoardSeason({ board: board1yr, standing, team, context: ctx([]) });
  const seasonEndNow = evaluateBoardSeason({ board: board1yr, standing, team, context: ctx(data) });
  const seasonEndLegacy = evaluateBoardSeason({ board: board1yr, standing, team, context: ctx(legacy) });
  assert.equal(weekendLike.goalsMet, 5);
  assert.equal(seasonEndNow.feedback.satisfaction_delta, weekendLike.feedback.satisfaction_delta,
    "sæsonslut og weekend regner samme målniveau");
  assert.ok(seasonEndLegacy.feedback.satisfaction_delta < weekendLike.feedback.satisfaction_delta,
    `fejlen: ${seasonEndLegacy.feedback.satisfaction_delta} < ${weekendLike.feedback.satisfaction_delta}`);
});

test("#8118 · historikken er de 3 nyeste snapshots fra tidligere sæsoner, uanset plan", async (t) => {
  const { client } = await fixture(t, [
    { board_id: "1yr-a", season: 2, goals_met: 1, goals_total: 4, satisfaction_delta: -5, created_at: "2026-08-23T18:00:00Z" },
    { board_id: "1yr-b", season: 3, goals_met: 2, goals_total: 4, satisfaction_delta: 1, created_at: "2026-09-27T18:00:00Z" },
    { board_id: "5yr", season: 3, goals_met: 3, goals_total: 6, satisfaction_delta: 2, created_at: "2026-09-27T18:00:01Z" },
    { board_id: "1yr-c", season: 4, goals_met: 4, goals_total: 4, satisfaction_delta: 9, created_at: "2026-10-25T18:00:00Z" },
    { board_id: "5yr", season: 5, goals_met: 6, goals_total: 6, satisfaction_delta: 20, created_at: "2026-11-28T18:00:00Z" },
    { board_id: "3yr", season: 5, goals_met: 0, goals_total: 5, satisfaction_delta: -20, created_at: "2026-11-28T18:00:01Z" },
    { team_id: OTHER_TEAM, board_id: "x", season: 4, goals_met: 0, goals_total: 1, satisfaction_delta: -9, created_at: "2026-10-25T18:00:02Z" },
  ]);

  const { data } = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(5) });
  assert.deepEqual(data.map((r) => r.satisfaction_delta), [9, 2, 1], "S4, S3 (5yr), S3 (1yr); aldrig S5, aldrig andre hold");

  // Genkørsel af samme sæsonslut giver samme historik, også efter planens egen række er skrevet.
  const again = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(5) });
  assert.deepEqual(again.data, data);
});
