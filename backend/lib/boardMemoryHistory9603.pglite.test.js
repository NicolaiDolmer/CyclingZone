// #9603 · Prognose, weekend og sæsonslut-dom ser SAMME historik.
//
// Bestyrelsens hukommelse (`applyBoardMemory`) trækker dommen mod holdets seneste
// snapshots. #8118/#9601 gav sæsonslut-dommen én definition: holdets 3 nyeste
// snapshots fra TIDLIGERE sæsoner, på tværs af planer. Prognosen (/board/status)
// læste i stedet kun planens egne snapshots (board_id), og /board/request læste
// pr. board_id uden sæsonfilter. Et hold med en ny 1-årsplan ved siden af en
// løbende 5-årsplan så derfor en prognose uden historik, mens dommen bagefter
// regnede med 5-årsplanens sæsoner. Weekend-kørslen så tidligere sæsoner, men
// kun fordi der ikke skrives snapshots midt i en sæson.
//
// Bevist mod ægte Postgres (PGlite, AGENTS regel 43): loaderen er SQL, og
// weekend-tvillingen (`pickBoardMemorySnapshots`) skal give det samme på samme
// rækker. Weekend-delen kører den rigtige processBoardWeekendFinalization.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { loadSeasonEndRecentSnapshots, pickBoardMemorySnapshots, buildBoardEvalContext } from "./boardGoalContext.js";
import { evaluateBoardSeason } from "./boardEvaluation.js";
import { computeWeekendSatisfactionUpdate } from "./boardWeekendUpdate.js";
import { processBoardWeekendFinalization } from "./boardWeekendFinalization.js";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const apiSource = readFileSync(join(__dirname, "../routes/api.js"), "utf8");
const weekendSource = readFileSync(join(__dirname, "./boardWeekendFinalization.js"), "utf8");

const TEAM = "00000000-0000-4000-8000-0000000000aa";
const OTHER_TEAM = "00000000-0000-4000-8000-0000000000bb";
const S = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const CURRENT_SEASON = 6;

// Holdet: 5-årsplan siden S2 med svage sæsoner, 3-årsplan siden S4, og en NY
// 1-årsplan i S6 uden egne snapshots endnu. S6-rækken for 3-årsplanen er en
// søsterplans række fra den igangværende sæson (fx en genkørsel), som ingen vej
// må regne med. To rækker deler created_at, så andennøglen (id) er i spil.
const ROWS = [
  { id: "a01", board_id: "5yr", season: 2, season_within_plan: 1, goals_met: 1, goals_total: 6, satisfaction_delta: -8, created_at: "2026-08-23T18:00:00+00:00" },
  { id: "a02", board_id: "5yr", season: 3, season_within_plan: 2, goals_met: 1, goals_total: 6, satisfaction_delta: -7, created_at: "2026-09-27T18:00:00+00:00" },
  { id: "a03", board_id: "5yr", season: 4, season_within_plan: 3, goals_met: 2, goals_total: 6, satisfaction_delta: -6, created_at: "2026-10-25T18:00:00+00:00" },
  { id: "a04", board_id: "3yr", season: 4, season_within_plan: 1, goals_met: 0, goals_total: 5, satisfaction_delta: -10, created_at: "2026-10-25T18:00:00+00:00" },
  { id: "a05", board_id: "5yr", season: 5, season_within_plan: 4, goals_met: 1, goals_total: 6, satisfaction_delta: -9, created_at: "2026-11-28T18:00:00+00:00" },
  { id: "a06", board_id: "3yr", season: 5, season_within_plan: 2, goals_met: 1, goals_total: 5, satisfaction_delta: -8, created_at: "2026-11-28T18:00:01+00:00" },
  { id: "a07", board_id: "3yr", season: 6, season_within_plan: 3, goals_met: 5, goals_total: 5, satisfaction_delta: 20, created_at: "2026-12-26T18:00:00+00:00" },
  { id: "b01", team_id: OTHER_TEAM, board_id: "x", season: 5, season_within_plan: 1, goals_met: 5, goals_total: 5, satisfaction_delta: 20, created_at: "2026-11-28T18:00:02+00:00" },
];

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE board_plan_snapshots (
      id text PRIMARY KEY,
      team_id uuid NOT NULL, board_id text NOT NULL, season_id uuid NOT NULL,
      season_number integer NOT NULL, season_within_plan integer NOT NULL,
      goals_met integer NOT NULL, goals_total integer NOT NULL, satisfaction_delta integer,
      created_at timestamptz
    );
  `);
  for (const r of ROWS) {
    await db.query(
      `INSERT INTO board_plan_snapshots (id, team_id, board_id, season_id, season_number, season_within_plan, goals_met, goals_total, satisfaction_delta, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [r.id, r.team_id ?? TEAM, r.board_id, S(r.season), r.season, r.season_within_plan, r.goals_met, r.goals_total, r.satisfaction_delta, r.created_at],
    );
  }
  // Rækkerne som PostgREST leverer dem (created_at som ISO-streng), til weekend-vejen.
  const rows = (await db.query(
    `SELECT id, team_id, board_id, season_id, season_number, season_within_plan, goals_met, goals_total, satisfaction_delta,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"') AS created_at
       FROM board_plan_snapshots ORDER BY id`,
  )).rows;
  return { db, client: createPgFixtureClient(db), rows };
}

// Den nye 1-årsplan, alle fem mål nået: hukommelsen er det eneste, der flytter tallet.
const board1yr = {
  id: "1yr",
  team_id: TEAM,
  satisfaction: 50,
  season_start_satisfaction: 50,
  plan_type: "1yr",
  focus: "balanced",
  seasons_completed: 0,
  plan_start_season_number: CURRENT_SEASON,
  cumulative_stage_wins: 0,
  cumulative_gc_wins: 0,
  plan_start_sponsor_income: 240000,
  current_goals: [
    { type: "min_riders", target: 10 },
    { type: "stage_wins", target: 2 },
    { type: "no_outstanding_debt", target: 0 },
    { type: "top_n_finish", target: 6 },
    { type: "relative_rank", target: 3 },
  ],
};
const team = { id: TEAM, division: 3, sponsor_income: 240000, balance: 438000, riders: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}` })) };
const standing = { team_id: TEAM, division: 3, rank_in_division: 6, stage_wins: 7, gc_wins: 0 };
const goalContext = { divisionManagerCount: 20, divisionTeamCount: 26 };

/** Samme kontekst-bygger som alle tre veje (#2469); kun historikken varierer. */
function evalContext(recentSnapshots) {
  return buildBoardEvalContext({
    board: board1yr, standing, activeLoanCount: 0, balance: team.balance, activeDebt: 0,
    currentSponsorIncome: team.sponsor_income, recentSnapshots, goalContext, seasonNumber: CURRENT_SEASON,
  });
}

/** Prognosen på /board/status: target fra den read-only weekend-mekanik. */
function forecastTarget(recentSnapshots) {
  return computeWeekendSatisfactionUpdate({
    board: board1yr, standing, team, context: evalContext(recentSnapshots),
    seasonStartSatisfaction: board1yr.season_start_satisfaction,
  }).targetSatisfaction;
}

/** Sæsonslut-dommen: evaluateBoardSeason fra sæson-start-ankeret (#1187). */
function verdict(recentSnapshots) {
  return evaluateBoardSeason({
    board: { ...board1yr, satisfaction: board1yr.season_start_satisfaction },
    standing, team, context: evalContext(recentSnapshots),
  }).newSatisfaction;
}

test("#9603 · SQL-loaderen og weekend-tvillingen vælger de samme rækker på samme data", async (t) => {
  const { client, rows } = await fixture(t);
  const { data, error } = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(CURRENT_SEASON) });
  assert.equal(error, null);
  assert.deepEqual(
    data.map((r) => r.satisfaction_delta),
    [-8, -9, -10],
    "S5 (3yr), S5 (5yr), S4 hvor to rækker deler created_at: id DESC vælger a04; aldrig S6, aldrig andre hold",
  );
  assert.deepEqual(pickBoardMemorySnapshots(rows, { teamId: TEAM, seasonId: S(CURRENT_SEASON) }), data);

  // Uden sæsonfilter (ingen aktiv sæson) er de også ens.
  const all = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: null });
  assert.deepEqual(pickBoardMemorySnapshots(rows, { teamId: TEAM, seasonId: null }), all.data);

  // Hver tænkelig sæson som "igangværende": stadig ens.
  for (const n of [2, 3, 4, 5, 6, 7]) {
    const sql = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(n) });
    assert.deepEqual(pickBoardMemorySnapshots(rows, { teamId: TEAM, seasonId: S(n) }), sql.data, `sæson ${n}`);
  }
});

test("#9603 · weekend-kørslen sender præcis dommens historik videre til motoren", async (t) => {
  const { client, rows } = await fixture(t);
  const { data: verdictHistory } = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(CURRENT_SEASON) });

  const state = {
    teams: [{
      id: TEAM, user_id: "user-1", name: "Hukommelse FC", division: 3, sponsor_income: team.sponsor_income,
      season_1_identity_basis: null, team_dna_key: null, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false,
    }],
    board_profiles: [{ ...board1yr, negotiation_status: "completed", is_baseline: false, budget_modifier: 1.0, season_start_anchor_season_id: null }],
    season_standings: [{ ...standing, season_id: S(CURRENT_SEASON), total_points: 120, team: { is_ai: false } }],
    riders: [],
    loans: [],
    board_plan_snapshots: rows,
    board_satisfaction_events: [],
  };
  const seen = [];
  const summary = await processBoardWeekendFinalization({
    supabase: createFakeSupabase(state),
    season: { id: S(CURRENT_SEASON), number: CURRENT_SEASON, status: "active", race_days_completed: 12, race_days_total: 60 },
    previousRaceDaysCompleted: 6,
    // AGENTS regel 16: fast ur, aldrig produktionens `new Date()`-default.
    now: new Date("2026-12-20T12:00:00.000Z"),
    deps: {
      bulkWrites: false,
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => goalContext,
      evaluateAndApplyConsequences: async () => ({ applied: [], skipped: [] }),
      notifyTeamOwner: async () => ({ delivered: true }),
      computeWeekendUpdate: (args) => {
        seen.push(args.context.recentSnapshots);
        return computeWeekendSatisfactionUpdate(args);
      },
    },
  });
  assert.equal(summary.errors, 0);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], verdictHistory, "weekend = dom: samme tre rækker, samme rækkefølge");
});

test("#9603 · prognose, weekend og dom giver samme tal for en ny plan ved siden af en løbende", async (t) => {
  const { client, db } = await fixture(t);
  const { data: shared } = await loadSeasonEndRecentSnapshots(client, { teamId: TEAM, seasonId: S(CURRENT_SEASON) });

  // Efter rettelsen: alle tre veje bruger `shared`.
  assert.equal(forecastTarget(shared), verdict(shared), "prognosens target = sæsonslut-dommen");

  // Før rettelsen læste prognosen planens egne snapshots i plan-cyklussen
  // (`boardSnapshots.slice(-3).reverse()`): for den nye plan ingenting.
  const legacyStatus = (await db.query(
    `SELECT goals_met, goals_total, satisfaction_delta FROM board_plan_snapshots
      WHERE board_id = $1 AND season_number >= $2 ORDER BY season_within_plan`,
    [board1yr.id, board1yr.plan_start_season_number],
  )).rows.slice(-3).reverse();
  assert.deepEqual(legacyStatus, []);
  assert.ok(
    forecastTarget(legacyStatus) > verdict(shared),
    `fejlen: prognosen viste ${forecastTarget(legacyStatus)}, dommen blev ${verdict(shared)}`,
  );
});

test("#9603 · /board/status og /board/request læser hukommelsen via den delte loader", () => {
  const status = apiSource.slice(apiSource.indexOf('router.get("/board/status"'));
  const statusBlock = status.slice(0, status.indexOf("\nrouter."));
  assert.match(
    statusBlock,
    /loadSeasonEndRecentSnapshots\(supabase, \{\s*teamId,\s*seasonId: activeSeason\?\.id \?\? null,\s*\}\)/,
    "/board/status skal læse holdets hukommelse med den aktive sæson udelukket",
  );
  assert.match(statusBlock, /recentSnapshots: boardMemorySnapshots,/);
  assert.doesNotMatch(statusBlock, /recentSnapshots: boardSnapshots/, "planens egne snapshots er ikke hukommelsen");

  const request = apiSource.slice(apiSource.indexOf("async function computeBoardRequestOutcome"));
  const requestBlock = request.slice(0, request.indexOf("\n}\n"));
  assert.match(requestBlock, /loadSeasonEndRecentSnapshots\(supabase, \{ teamId, seasonId: activeSeason\.id \}\)/);
  assert.doesNotMatch(
    requestBlock,
    /from\("board_plan_snapshots"\)[\s\S]{0,120}\.eq\("board_id", board\.id\)/,
    "/board/request må ikke læse hukommelsen pr. board_id",
  );
});

test("#9603 · weekend-kørslen filtrerer den igangværende sæson i koden, ikke kun via timing", () => {
  assert.match(
    weekendSource,
    /pickBoardMemorySnapshots\(\s*snapshotRowsByTeam\.get\(team\.id\) \|\| \[\],\s*\{ teamId: team\.id, seasonId: currentSeasonId \},?\s*\)/,
  );
});
