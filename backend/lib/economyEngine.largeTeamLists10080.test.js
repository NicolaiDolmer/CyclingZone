// #10080: løn og sæsonslut skal virke, når managerholdene er for mange til ét .in().
// Kører den rigtige Supabase-klient mod en lokal server, der sender adressen tilbage som
// PostgREST gør (testUtils/echoPostgrest.js). Uden opdelingen fejler de med "fetch failed".
import assert from "node:assert/strict";
import test from "node:test";
import { defaultRunSeasonPayroll, loadHumanSeasonEndTeams, updateStandings } from "./economyEngine.js";
import { startEchoPostgrest, swapTeamsAfterFirstRead, testUuid } from "./testUtils/echoPostgrest.js";

const SEASON_ID = testUuid("5", 1);
const MAX_URL = 12_000;

// Hold n har tre ryttere og én bestyrelse. Hver løn er sin egen, så en rytter, der mangler,
// er dobbelt eller ligger på et forkert hold, ændrer beløbet. Rytter-id'erne er spredt, så
// databasens id-orden ikke følger holdenes.
function league(teamCount) {
  const teams = Array.from({ length: teamCount }, (_, n) => ({
    id: testUuid("a", n), user_id: testUuid("b", n), name: `Hold ${n}`, division: 4, league_division_id: null,
    is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, balance: 1_000_000, parked_at: null,
  }));
  const riders = teams.flatMap((team, n) => [0, 1, 2].map((k) => ({
    id: testUuid("c", ((n * 3 + k) * 7919) % 1_000_003), team_id: team.id, salary: 1000 + n * 3 + k, is_academy: false, is_retired: false,
  })));
  const board_profiles = teams.map((team, n) => ({ id: testUuid("d", (n * 7919) % 1_000_003), team_id: team.id, plan_type: "1yr" }));
  return { teams, riders, board_profiles };
}

const balanceRpc = { increment_balance_with_audit: () => 0 };
const salaries = (log) => log.writes
  .filter((w) => w.target === "increment_balance_with_audit" && w.args.p_finance_payload.type === "salary")
  .map((w) => ({ team: w.args.p_team_id, delta: w.args.p_delta, amount: w.args.p_finance_payload.amount }));

test("sæsonslut: 520 hold får hver deres egne ryttere og bestyrelse, sorteret på id", async (t) => {
  const db = league(520);
  const { supabase, log } = await startEchoPostgrest(t, db);
  const teams = await loadHumanSeasonEndTeams(supabase, { abilitiesOn: false });

  const byId = (a, b) => (a.id < b.id ? -1 : 1);
  assert.deepEqual(teams, db.teams.map((team) => ({
    ...team,
    riders: db.riders.filter((r) => r.team_id === team.id).sort(byId),
    board_profiles: db.board_profiles.filter((b) => b.team_id === team.id),
  })));
  assert.ok(log.longestUrl < MAX_URL, `længste adresse er ${log.longestUrl} tegn`);
});

test("løn: de første 40 hold får samme beløb alene som blandt 520 hold", async (t) => {
  t.mock.method(console, "log", () => {});
  const small = await startEchoPostgrest(t, league(40), { rpc: balanceRpc });
  const large = await startEchoPostgrest(t, league(520), { rpc: balanceRpc });
  await defaultRunSeasonPayroll(small.supabase, SEASON_ID, {});
  const { summary } = await defaultRunSeasonPayroll(large.supabase, SEASON_ID, {});

  const expected = (count) => Array.from({ length: count }, (_, n) => {
    const amount = -(3 * (1000 + n * 3) + 3);
    return { team: testUuid("a", n), delta: amount, amount };
  });
  assert.deepEqual(salaries(small.log), expected(40));
  assert.deepEqual(salaries(large.log), expected(520));
  assert.equal(summary.teams_processed, 520);
  assert.ok(large.log.longestUrl < MAX_URL, `længste adresse er ${large.log.longestUrl} tegn`);
});

// Ryttere læses side for side, bestyrelser i bidder af hold: begge fejler i den sidste del.
const LAST_PART = {
  riders: (query) => query.has("id"),
  board_profiles: (query) => String(query.get("team_id")).includes(testUuid("a", 519)),
};
for (const table of ["riders", "board_profiles"]) {
  test(`fejler den sidste del af ${table}, stopper lønnen, før noget hold er betalt`, async (t) => {
    const { supabase, log } = await startEchoPostgrest(t, league(520), {
      rpc: balanceRpc,
      fail: (path, query) => path === table && LAST_PART[table](query),
    });
    await assert.rejects(defaultRunSeasonPayroll(supabase, SEASON_ID, {}), new RegExp(`for season end: test failure on ${table}`));
    assert.deepEqual(log.writes, []);
  });
}

test("løn: en rytter, der skifter hold under læsningen, betales præcis én gang", async (t) => {
  t.mock.method(console, "log", () => {});
  const db = league(520);
  // Sidste holds ryttere får de højeste id'er, så de to hold, der bytter, ligger på hver sin side.
  db.riders.slice(-3).forEach((rider, k) => { rider.id = testUuid("c", 2_000_000 + k); });
  const before = db.riders.map((rider) => rider.id).sort();
  const { supabase } = await startEchoPostgrest(t, db, { rpc: balanceRpc, afterRead: swapTeamsAfterFirstRead(db) });
  const teams = await loadHumanSeasonEndTeams(supabase, { abilitiesOn: false });
  assert.deepEqual(teams.flatMap((team) => team.riders.map((rider) => rider.id)).sort(), before);
  // Begge hold havde tre ryttere før og efter byttet: ingen må få den andens trup oveni.
  assert.deepEqual([...new Set(teams.map((team) => team.riders.length))], [3]);
});

test("løn: skifter ryttere hold ved hver eneste læsning, stopper lønnen, før noget hold er betalt", async (t) => {
  t.mock.method(console, "log", () => {});
  let moves = 0;
  const db = league(520);
  const { supabase, log } = await startEchoPostgrest(t, db, { rpc: balanceRpc, afterRead: (table) => {
    if (table === "riders") db.riders[0].team_id = db.teams[(moves += 1) % 520].id;
  } });
  await assert.rejects(defaultRunSeasonPayroll(supabase, SEASON_ID, {}), /Could not load riders for season end: .*skiftede hold/);
  assert.deepEqual(log.writes, []);
});

test("stillingen: strafpoint læses for alle 520 hold, når databasens egen beregning mangler", async (t) => {
  const { teams } = league(520);
  const penalised = teams[450].id;
  const { supabase, log } = await startEchoPostgrest(t, {
    teams,
    season_standings: teams.map((team, n) => ({
      id: testUuid("e", n), season_id: SEASON_ID, team_id: team.id, penalty_points: team.id === penalised ? 50 : 0,
    })),
  });
  await updateStandings(SEASON_ID, null, { supabase });

  const rows = log.writes.filter((w) => w.target.startsWith("season_standings")).flatMap((w) => w.args);
  assert.equal(rows.length, 520);
  assert.equal(rows.find((row) => row.team_id === penalised).rank_in_division, 520);
  assert.ok(log.longestUrl < MAX_URL, `længste adresse er ${log.longestUrl} tegn`);
});
