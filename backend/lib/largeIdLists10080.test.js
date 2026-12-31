// #10080: de øvrige steder, hvor listen af hold eller managere vokser med spillet.
// Hver prøve kører 520 hold gennem den rigtige Supabase-klient mod en server, der sender
// adressen tilbage (testUtils/echoPostgrest.js). Med ét samlet .in() fejler opslaget.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { processBoardAutoAcceptCron } from "./boardAutoAccept.js";
import { processMandateAutoAcceptCron } from "./boardMandateAutoAccept.js";
import { processMidSeasonReviewCron } from "./boardMidSeason.js";
import { processBoardWeekendFinalization } from "./boardWeekendFinalization.js";
import { ACTIVE_PLAYER_THRESHOLDS } from "./boardNegotiationThresholds.js";
import { startSequentialNegotiation } from "./boardSequentialNegotiation.js";
import { runDiscordRaceDigestSweep } from "./discordRaceDigestSweep.js";
import { runEmailRaceDigestSweep } from "./emailRaceDigestSweep.js";
import { betaTeamIds2176 } from "./marketBeta2176.ts";
import { pickLatestTeamRace } from "./myTeamLatestResult.js";
import { runOwnershipInvariantWatch } from "./ownershipInvariantWatch.ts";
import { readAllIn } from "./readAll.ts";
import { readRidersOnTeams } from "./readRidersOnTeams.ts";
import { flushDeferredTransfersForRace } from "./stageRaceTransferDefer.js";
import { loadOptedOutKeys, optOutKey } from "./youthRaceOptOut.ts";
import { fetchAllRows, fetchAllRowsChunkedIn, SUPABASE_IN_CHUNK_SIZE } from "./supabasePagination.js";
import { enforceTeamSquadCompliance } from "./squadEnforcement.js";
import { startEchoPostgrest, swapTeamsAfterFirstRead, testUuid } from "./testUtils/echoPostgrest.js";

const COUNT = 520;
const LAST = COUNT - 1;
const SEASON_ID = testUuid("5", 1);
const NOW = new Date("2027-01-10T19:30:00Z"); // 20.30 dansk tid: begge resuméer er åbne
const range = (count, make) => Array.from({ length: count }, (_, n) => make(n));
const teamId = (n) => testUuid("a", n);
const userId = (n) => testUuid("b", n);

const teams = range(COUNT, (n) => ({
  id: teamId(n), user_id: userId(n), name: `Hold ${n}`, division: 4, league_division_id: 7, balance: 0, sponsor_income: 0,
  is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, parked_at: null,
  season_1_identity_basis: "x", team_dna_key: "x", created_at: "2026-01-01T00:00:00Z",
}));
const activeSeason = { id: SEASON_ID, number: 4, status: "active", race_days_completed: 40, race_days_total: 60 };

function quiet(t) {
  for (const method of ["log", "warn", "error"]) t.mock.method(console, method, () => {});
}
const shortUrls = (log) => assert.ok(log.longestUrl < 12_000, `længste adresse er ${log.longestUrl} tegn`);

test("bestyrelsens weekend: hvert hold får sine egne ryttere og sin egen gæld", async (t) => {
  quiet(t);
  const seen = new Map();
  const { supabase, log } = await startEchoPostgrest(t, {
    teams,
    season_standings: teams.map((team, n) => ({ id: testUuid("e", n), season_id: SEASON_ID, team_id: team.id, division: 4, league_division_id: 7, team })),
    board_profiles: teams.map((team, n) => ({ id: testUuid("d", n), team_id: team.id, plan_type: "1yr", negotiation_status: "completed", is_baseline: false, satisfaction: 50, current_goals: [] })),
    riders: range(COUNT * 3, (n) => ({ id: testUuid("c", n), team_id: teamId(n % COUNT), salary: n })),
    loans: teams.map((team, n) => ({ id: testUuid("f", n), team_id: team.id, status: "active", amount_remaining: 1000 + n })),
  });
  await processBoardWeekendFinalization({
    supabase, season: activeSeason, previousRaceDaysCompleted: 39, now: NOW,
    deps: {
      loadGoalContext: async () => ({}),
      isBoardTestModeActive: async () => false,
      computeWeekendUpdate: ({ team, context }) => {
        seen.set(team.id, { salaries: team.riders.map((r) => r.salary), debt: context.activeDebt });
        return null;
      },
    },
  });
  assert.deepEqual([...seen], teams.map((team, n) => [team.id, { salaries: [n, n + COUNT, n + 2 * COUNT], debt: 1000 + n }]));
  shortUrls(log);
});

test("bestyrelsens weekend: en rytter, der skifter hold under læsningen, tælles præcis én gang", async (t) => {
  quiet(t);
  const seen = [];
  const riders = range(COUNT * 3, (n) => ({ id: testUuid("c", n), team_id: teamId(n % COUNT), salary: n }));
  const { supabase } = await startEchoPostgrest(t, {
    teams, riders,
    season_standings: teams.map((team, n) => ({ id: testUuid("e", n), season_id: SEASON_ID, team_id: team.id, division: 4, league_division_id: 7, team })),
    board_profiles: teams.map((team, n) => ({ id: testUuid("d", n), team_id: team.id, plan_type: "1yr", negotiation_status: "completed", is_baseline: false, satisfaction: 50, current_goals: [] })),
  }, { afterRead: swapTeamsAfterFirstRead({ teams, riders }) });
  await processBoardWeekendFinalization({
    supabase, season: activeSeason, previousRaceDaysCompleted: 39, now: NOW,
    deps: {
      loadGoalContext: async () => ({}),
      isBoardTestModeActive: async () => false,
      computeWeekendUpdate: ({ team }) => { seen.push(...team.riders.map((r) => r.id)); return null; },
    },
  });
  assert.deepEqual(seen.sort(), riders.map((r) => r.id));
});

test("halvsæson-tjekket når alle hold", async (t) => {
  quiet(t);
  const { supabase, log } = await startEchoPostgrest(t, { seasons: [activeSeason], teams });
  const summary = await processMidSeasonReviewCron({ supabase, notifyUser: async () => {}, now: NOW });
  assert.equal(summary.teams_checked, COUNT);
  assert.equal(summary.errors, 0);
  shortUrls(log);
});

test("bestyrelsens automatiske accept kender last_seen for alle managere", async (t) => {
  quiet(t);
  const { supabase, log } = await startEchoPostgrest(t, {
    seasons: [activeSeason], teams, users: teams.map((team) => ({ id: team.user_id, last_seen: NOW.toISOString() })),
  });
  await processBoardAutoAcceptCron({ supabase, notifyUser: async () => {}, now: NOW });
  const degraded = console.error.mock.calls.filter((call) => String(call.arguments[0]).includes("last_seen"));
  assert.deepEqual(degraded, []);
  assert.equal(log.reads.filter((table) => table === "users").length, 6);
  shortUrls(log);
});

test("årsmødet: aktive managere får den lange frist, også når de er mange", async (t) => {
  quiet(t);
  const { supabase, log } = await startEchoPostgrest(t, {
    app_config: [{ key: "board_mandate_model_enabled", value: "on" }],
    seasons: [activeSeason], teams,
    users: teams.map((team) => ({ id: team.user_id, last_seen: NOW.toISOString() })),
    board_mandates: teams.map((team, n) => ({ id: testUuid("d", n), team_id: team.id, season_id: SEASON_ID, season_number: 4, status: "proposed", proposed_at: null, auto_accept_deadline: null })),
  });
  const summary = await processMandateAutoAcceptCron({ supabase, notifyUser: async () => {}, now: NOW });
  const deadlines = log.writes.filter((w) => w.method === "PATCH" && w.target.startsWith("board_mandates")).map((w) => w.args.auto_accept_deadline);
  assert.equal(summary.mandates_checked, COUNT);
  assert.equal(deadlines.length, COUNT);
  const days = new Set(deadlines.map((d) => (Date.parse(d) - NOW.getTime()) / 86_400_000));
  assert.deepEqual([...days], [ACTIVE_PLAYER_THRESHOLDS.AUTO_ACCEPT]);
  shortUrls(log);
});

test("mail-resuméet når alle fraværende managere", async (t) => {
  quiet(t);
  const mailed = [];
  const { supabase, log } = await startEchoPostgrest(t, {
    teams,
    users: teams.map((team) => ({ id: team.user_id, email: "x@example.test", last_seen: "2027-01-01T00:00:00Z", email_prefs: null, consent_preferences: { email_marketing: true }, language: "en" })),
    // Sidste manager har allerede fået to og skal springes over.
    email_log: range(2, (n) => ({ id: testUuid("e", n), user_id: userId(LAST), email_type: "race_digest", created_at: "2027-01-05T00:00:00Z" })),
  });
  await runEmailRaceDigestSweep({
    supabase, now: NOW, readStage: async () => "on", unsubSecret: "test-secret", recordRun: async () => {},
    fetchResultsSince: async () => [{ rank: 1, rider_name: "R", race_id: "1", race: { id: "1", name: "Løb" } }],
    send: async (mail) => { mailed.push(mail.userId); return { sent: true }; },
  });
  assert.deepEqual(mailed, range(LAST, userId));
  shortUrls(log);
});

test("Discord-resuméet når alle managere og sender aldrig to gange", async (t) => {
  quiet(t);
  const sent = [];
  const { supabase, log } = await startEchoPostgrest(t, {
    users: teams.map((team) => ({ id: team.user_id, discord_id: "1", discord_dm_enabled: true })),
    discord_race_digest_log: [{ id: testUuid("e", 1), user_id: userId(LAST), digest_date: "2027-01-10" }],
  });
  await runDiscordRaceDigestSweep({
    supabase, now: NOW, isPlayerDmEnabled: async () => true,
    fetchRows: async () => teams.map((team) => ({ race_id: "1", stage_number: null, result_type: "gc", team: { user_id: team.user_id }, race: { id: "1", name: "Løb" } })),
    fetchRaceNarrative: async () => null, fetchStageNarrative: async () => null,
    sendDigestDM: async (args) => { sent.push(args.userId); return { sent: true }; },
    logDigestSent: async () => {},
  });
  assert.deepEqual(sent.sort(), range(LAST, userId));
  shortUrls(log);
});

test("ejerskabs-vagten finder kun de hold, der mangler bestyrelse", async (t) => {
  quiet(t);
  const { supabase, log } = await startEchoPostgrest(t, {
    seasons: [activeSeason], teams,
    team_board_members: range(LAST * 5, (n) => ({ id: testUuid("e", n), team_id: teamId(Math.floor(n / 5)) })),
  });
  const { findings } = await runOwnershipInvariantWatch({ supabase, now: NOW, captureExceptionFn: () => {}, sleepFn: async () => {} });
  assert.equal(findings.teamsMissingBoardMembers, 1);
  shortUrls(log);
});

test("beta-hold: samme svar for få og mange hold", async (t) => {
  const { supabase, log } = await startEchoPostgrest(t, {
    teams, users: teams.map((team, n) => ({ id: team.user_id, role: "user", is_beta_tester: n % 2 === 0 })),
  });
  const ids = teams.map((team) => team.id);
  const few = await betaTeamIds2176(supabase, ids.slice(0, 40));
  const many = await betaTeamIds2176(supabase, ids);
  assert.deepEqual([...few], range(20, (n) => teamId(n * 2)));
  assert.deepEqual([...many], range(COUNT / 2, (n) => teamId(n * 2)));
  shortUrls(log);
});

// Ruterne ligger inde i api.js og kan ikke importeres enkeltvis; de skæres ud og køres.
async function callRoute(path, supabase, { req = {}, context = {} } = {}) {
  const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  const start = api.indexOf(`router.get("${path}"`);
  const next = api.indexOf("\nrouter.", start + 1);
  assert.ok(start > 0 && next > start, `${path} findes i api.js`);
  const source = api.slice(start, next);
  const end = Math.max(source.lastIndexOf("\n});"), source.lastIndexOf("\n}));"));
  let handler;
  runInNewContext(source.slice(0, source.indexOf(";", end) + 1), {
    router: { get: (_path, ...rest) => { handler = rest.at(-1); } },
    requireAuth() {}, requireAdmin() {}, cached: (_options, route) => route, CACHE_TTL: {},
    captureApiRouteError() {}, captureException() {}, console,
    withSeniorSquadScope: (build) => build((query) => query),
    supabase, fetchAllRows, fetchAllRowsChunkedIn, readAllIn, SUPABASE_IN_CHUNK_SIZE, pickLatestTeamRace, ...context,
  });
  const reply = { status: 200, body: undefined };
  const res = { status(code) { reply.status = code; return res; }, json(body) { reply.body = JSON.parse(JSON.stringify(body)); return res; } };
  await handler({ query: {}, ...req }, res);
  return reply;
}

test("admin: gæld vises for alle hold, og en læsefejl bliver aldrig til gæld 0", async (t) => {
  const db = {
    teams, loan_config: [{ division: 4, debt_ceiling: 5 }],
    loans: teams.map((team, n) => ({ id: testUuid("f", n), team_id: team.id, status: "active", amount_remaining: n })),
  };
  const ok = await startEchoPostgrest(t, db);
  const { status, body } = await callRoute("/admin/economy-overview", ok.supabase, { context: { computeDebtRatio: () => 0, computeSustainabilityTier: () => "ok" } });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(Object.fromEntries(body.teams.map((x) => [x.id, x.total_debt])), Object.fromEntries(teams.map((team, n) => [team.id, n])));
  shortUrls(ok.log);

  const broken = await startEchoPostgrest(t, db, { fail: (table) => table === "loans" });
  assert.equal((await callRoute("/admin/economy-overview", broken.supabase)).status, 500);
});

test("admin: budgivere tælles for alle auktioner, og en læsefejl bliver aldrig til 0", async (t) => {
  const db = {
    auctions: range(COUNT, (n) => ({ id: testUuid("d", n), status: "active", calculated_end: "2027-01-11" })),
    auction_bids: range(COUNT * 3, (n) => ({ id: testUuid("e", n), auction_id: testUuid("d", n % COUNT), team_id: teamId(n % 2) })),
  };
  const ok = await startEchoPostgrest(t, db);
  const { body } = await callRoute("/admin/auctions/active", ok.supabase);
  assert.equal(body.auctions.length, COUNT);
  assert.equal(body.auctions.every((auction) => auction.unique_bidder_count === 1), true); // COUNT er lige: samme hold hver gang
  shortUrls(ok.log);

  const broken = await startEchoPostgrest(t, db, { fail: (table) => table === "auction_bids" });
  assert.equal((await callRoute("/admin/auctions/active", broken.supabase)).status, 500);
});

test("dashboard: de fem seneste løb er de samme, når sæsonen har mange løb", async (t) => {
  const races = range(COUNT, (n) => ({ id: testUuid("d", n), name: `Løb ${n}`, race_type: "one_day", stages: 1, season_id: SEASON_ID, status: "completed", league_division_id: 7 }));
  const { supabase, log } = await startEchoPostgrest(t, {
    seasons: [activeSeason], races,
    // Alle har samme tidspunkt, så rækkefølgen kun kan komme fra rækkernes id: sidste løb først.
    race_results: races.map((race, n) => ({ id: testUuid("e", LAST - n), race_id: race.id, rider_id: "r", result_type: "gc", rank: 1, stage_number: 1, imported_at: "2027-01-09T00:00:00Z", rider: { firstname: "A", lastname: "B" } })),
  });
  const { body } = await callRoute("/dashboard/recent-results", supabase, { req: { team: { id: teamId(0), league_division_id: 7 } } });
  assert.deepEqual(body.races.map((race) => race.name), [LAST, LAST - 1, LAST - 2, LAST - 3, LAST - 4].map((n) => `Løb ${n}`));
  shortUrls(log);
});

test("sæson 1-slut: holdets identitet bygger på alle dets ryttere", async (t) => {
  quiet(t);
  const fresh = teams.map((team) => ({ ...team, season_1_identity_basis: null }));
  const riders = range(COUNT * 3, (n) => ({ id: testUuid("c", n), team_id: teamId(n % COUNT), nationality_code: n % COUNT === LAST ? "FR" : "DK" }));
  const basis = async (list) => {
    const { supabase, log } = await startEchoPostgrest(t, { teams: list, riders });
    await startSequentialNegotiation({ supabase });
    shortUrls({ longestUrl: log.longestUrl });
    const deletes = log.writes.filter((w) => w.target.startsWith("board_profiles?"));
    assert.equal(deletes.length, Math.ceil(list.length / SUPABASE_IN_CHUNK_SIZE));
    for (const { target } of deletes) assert.ok(target.length < 12_000, `sletningens adresse er ${target.length} tegn`);
    return new Map(log.writes.filter((w) => w.target.startsWith("teams?")).map((w) => [w.target.slice(-36), w.args.season_1_identity_basis]));
  };
  const all = await basis(fresh);
  const alone = await basis([fresh[0], fresh[LAST]]);
  assert.equal(all.size, COUNT);
  for (const n of [0, LAST]) assert.deepEqual(all.get(teamId(n)), alone.get(teamId(n)));
  assert.notDeepEqual(all.get(teamId(0)), all.get(teamId(LAST)));
});

test("sæson 1-slut: en rytter, der skifter hold under læsningen, tælles præcis én gang", async (t) => {
  quiet(t);
  const fresh = teams.map((team) => ({ ...team, season_1_identity_basis: null }));
  // Sidste hold har flere ryttere, så et tab den ene vej ikke skjuler en dublet den anden.
  const riders = range(COUNT * 3 + 4, (n) => ({ id: testUuid("c", n), team_id: teamId(n < COUNT * 3 ? n % COUNT : LAST), nationality_code: "DK" }));
  const { supabase, log } = await startEchoPostgrest(t, { teams: fresh, riders }, { afterRead: swapTeamsAfterFirstRead({ teams, riders }) });
  await startSequentialNegotiation({ supabase });
  const counts = log.writes.filter((w) => w.target.startsWith("teams?")).map((w) => w.args.season_1_identity_basis.rider_count);
  assert.equal(counts.length, COUNT);
  assert.equal(counts.reduce((sum, count) => sum + count, 0), riders.length);
});

test("trupper: få hold læses i ét kald, uden alle andre holds ryttere", async (t) => {
  const riders = range(COUNT * 5, (n) => ({ id: testUuid("c", n), team_id: teamId(n % COUNT) }));
  const { supabase, log } = await startEchoPostgrest(t, { riders });
  const own = await readRidersOnTeams(supabase, [teamId(LAST)], "id, team_id");
  assert.deepEqual(own, riders.filter((rider) => rider.team_id === teamId(LAST)));
  assert.equal(log.reads.length, 1);
});

test("etapeløb: et parkeret holdskifte findes, også når feltet har 500 ryttere", async (t) => {
  quiet(t);
  const field = range(500, (n) => testUuid("c", n));
  const { supabase, log } = await startEchoPostgrest(t, {
    race_entries: field.map((id) => ({ race_id: testUuid("d", 1), rider_id: id })),
    riders: field.map((id, n) => ({ id, team_id: teamId(0), pending_team_id: n === 499 ? teamId(1) : null, squad: "senior", firstname: "R", lastname: "R" })),
  });
  await flushDeferredTransfersForRace(supabase, { id: testUuid("d", 1), race_type: "stage_race", name: "Løb" });
  const moved = log.writes.filter((w) => w.method === "PATCH" && w.target.startsWith("riders?") && w.args.team_id === teamId(1));
  assert.equal(moved.length, 1);
  assert.match(moved[0].target, new RegExp(field[499]));
  shortUrls(log);
});

test("ungdomsløb: \"Train only\" læses for 500 hold på én gang", async (t) => {
  const ids = range(500, teamId);
  const { supabase, log } = await startEchoPostgrest(t, {
    team_youth_race_opt_outs: [0, 250, 499, 510].map((n) => ({ team_id: teamId(n), squad: "u23" })),
  });
  assert.deepEqual([...await loadOptedOutKeys(supabase, { teamIds: ids })], [0, 250, 499].map((n) => optOutKey(teamId(n), "u23")));
  assert.equal((await loadOptedOutKeys(supabase)).size, 4);
  shortUrls(log);

  const broken = await startEchoPostgrest(t, {}, { fail: (_table, query) => String(query.get("team_id")).includes(teamId(499)) });
  await assert.rejects(loadOptedOutKeys(broken.supabase, { teamIds: ids }), /team_youth_race_opt_outs: test failure/);
});

test("automatisk køb: ved ens pris vælges altid den samme rytter, uanset hvilken bid han ligger i", async (t) => {
  quiet(t);
  const buyer = { ...teams[0], id: testUuid("9", 1), balance: 1_000_000 };
  const aiTeams = teams.map((team) => ({ ...team, user_id: null, is_ai: true }));
  // Alle koster det samme. De laveste id'er ligger i sidste bid.
  const cheapest = range(COUNT, (n) => ({ id: testUuid("c", LAST - n), team_id: teamId(n), is_retired: false, is_academy: false, squad: "senior", firstname: "R", lastname: `${LAST - n}`, salary: 1, contract_end_season: null, market_value: 1000 }));
  for (const riders of [cheapest, [...cheapest].reverse()]) {
    const { supabase, log } = await startEchoPostgrest(t, { teams: [buyer, ...aiTeams], riders, seasons: [activeSeason] }, { rpc: { increment_balance_with_audit: () => 0 } });
    await enforceTeamSquadCompliance({ supabase, teamId: buyer.id, seasonId: SEASON_ID, limitsOverride: { min: 3, max: 10 }, now: NOW });
    const bought = log.writes.filter((w) => w.args?.p_finance_payload?.type === "auto_squad_purchase").map((w) => w.args.p_finance_payload.description.split(" ").at(-1));
    assert.deepEqual(bought, ["0", "1", "2"]);
  }
});

test("automatisk køb: de billigste AI-ryttere findes på tværs af alle AI-hold", async (t) => {
  quiet(t);
  const buyer = { ...teams[0], id: testUuid("9", 1), balance: 1_000_000 };
  const aiTeams = teams.map((team) => ({ ...team, user_id: null, is_ai: true }));
  const riders = aiTeams.map((team, n) => ({ id: testUuid("c", n), team_id: team.id, is_retired: false, is_academy: false, squad: "senior", firstname: "R", lastname: `${n}`, salary: 1, contract_end_season: null, market_value: 50_000 + n }));
  // De billigste ligger i hver sin bid, og en rytter uden værdi er aldrig billigst.
  const cheap = [510, 250, 30];
  cheap.forEach((n, i) => { riders[n].market_value = 1000 + i; });
  riders[100].market_value = null;
  const { supabase, log } = await startEchoPostgrest(t, { teams: [buyer, ...aiTeams], riders, seasons: [activeSeason] }, { rpc: { increment_balance_with_audit: () => 0 } });
  await enforceTeamSquadCompliance({ supabase, teamId: buyer.id, seasonId: SEASON_ID, limitsOverride: { min: 3, max: 10 }, now: NOW });
  const bought = log.writes.filter((w) => w.args?.p_finance_payload?.type === "auto_squad_purchase").map((w) => w.args.p_finance_payload.description.split(" ").at(-1));
  assert.deepEqual(bought, cheap.map(String));
  shortUrls(log);
});
