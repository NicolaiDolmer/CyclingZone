// #1146 sæsonmatrix — B4: routes forward-guard/contract-tests for
// GET /api/races/selection/season. api.js er ikke unit-testbar direkte (kræver
// live Supabase-client) — dette mønster (kildetekst-scan) spejler
// scoutAssignments.routes.test.js + raceSelectionBulk.routes.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { teamDivisionKnownForSeason } from "../lib/plannerBoard.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const apiSource = readFileSync(resolve(__dirname, "./api.js"), "utf8");

function routeBlock(needle, len = 4000) {
  const idx = apiSource.indexOf(needle);
  assert.ok(idx !== -1, `${needle} skal findes`);
  if (needle === 'router.get("/races/selection/season"') return apiSource.slice(idx, apiSource.indexOf("\n});", idx));
  return apiSource.slice(idx, idx + len);
}

test("GET /api/races/selection/season er registreret + kræver auth + team", () => {
  const block = routeBlock('router.get("/races/selection/season"', 800);
  assert.match(block, /requireAuth/, "skal kræve auth");
  assert.match(block, /No team found/, "skal kræve et hold");
});

test("gates på isRaceEngineV2Enabled og svarer enabled:false når slukket", () => {
  const block = routeBlock('router.get("/races/selection/season"', 1200);
  assert.match(block, /isRaceEngineV2Enabled\(/, "skal respektere kill-switchen");
  assert.match(block, /enabled:\s*false/, "skal svare enabled:false når flaget er off");
});

// HARD INVARIANT (#1146 kontrakt-punkt 2): display-tal kommer KUN fra
// raceGameDaySpan (game_day/game_day_end-semantikken). bindingWindow/
// raceBindingWindow må ALDRIG bruges til at udlede løbsdags-tal i dette svar —
// den falder tilbage til CET-ordinaler (~20000) hvis game_day mangler.
test("bruger raceGameDaySpan til løbsdags-spænd, ALDRIG raceBindingWindow, i selection/season", () => {
  const block = routeBlock('router.get("/races/selection/season"', 6000);
  assert.match(block, /raceGameDaySpan\(rows\)/, "display skal komme fra raceGameDaySpan");
  assert.doesNotMatch(block, /raceBindingWindow/, "raceBindingWindow må ikke bruges til display her");
});

test("et løb uden gyldig game_day-spænd springes over (span==null → continue)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 6000);
  assert.match(block, /if \(!span\) continue;/);
});

test("kun egen-pulje-løb (ownPoolId) indgår i races-listen", () => {
  const block = routeBlock('router.get("/races/selection/season"', 6000);
  assert.match(block, /league_division_id === ownPoolId/);
});

test("restGameDays regnes som huller i spændet (GT-hviledage, #3470/#4217)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 6000);
  assert.match(block, /restGameDays/);
  assert.match(block, /!scheduledDays\.has\(gd\)/);
});

test("trupstørrelse pr. løb kommer fra selectionSizeForRace (samme klasser som autopick)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 6000);
  assert.match(block, /selectionSizeForRace\(race\)/);
  assert.match(block, /sizeMin/);
  assert.match(block, /sizeMax/);
});

test("#6207: rute-matchen kommer fra motoren (routeMatch.js), samme vektor som peak-plans/board", () => {
  const block = routeBlock('router.get("/races/selection/season"', 8000);
  assert.match(block, /buildRouteMatch\(\{ race: ownRaceRowById\.get\(race\.id\), stages: profByRace\.get\(race\.id\) \|\| \[\] \}\)/);
  assert.match(block, /race\.demandVector = rm\.raceVector/);
  assert.match(block, /fetchAllStageProfiles\(db, ownRaceIds, ROUTE_MATCH_STAGE_COLUMNS\)/);
  const board = routeBlock('router.get("/peak-plans/board"', 30000);
  assert.match(board, /demandVector: routeVectorByRace\.get\(e\.id\) \|\| null/);
});

test("#7239: loebene bærer rolesAllowed fra samme v3-gate som udtagelsespanelet", () => {
  const block = routeBlock('router.get("/races/selection/season"', 8000);
  assert.match(block, /rolesAllowed: raceAllowsCoCaptain\(race\)/);
});

test("entries returnerer rider_id + race_role pr. løb (fetchTeamRaceEntriesWithRider)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 9000);
  assert.match(block, /fetchTeamRaceEntriesWithRider\(db, req\.team\.id, ownRaceIds\)/);
});

test("dayDates dækker ALLE puljers schedule (buildGameDayDateMap på allRaceIds, ikke kun egen pulje)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 3000);
  assert.match(block, /fetchAllScheduleRowsWithGameDay\(db, allRaceIds\)/);
  assert.match(block, /buildGameDayDateMap\(scheduleRows\)/);
});

test("#6383: svaret bærer Train now-låsen pr. løb (kun holdets ryttere, aldrig i en anden sæsons read-only-visning)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 12000);
  assert.match(block, /loadTrainNowLocksForRaces\(\{\s*supabase: db, raceIds: lockableRaceIds, riderIds, teamId: req\.team\.id, withRejoin: true,?\s*\}\)/);
  assert.match(block, /lockedRidersForSelection\(/, "#9499: matrixen følger udtagelsens undtagelse");
  assert.match(block, /readOnly \|\| !riderIds\.length \? \[\]/, "read-only og tomt hold slår ikke låsen op");
  assert.match(block, /^\s*trainNowLockByRace,$/m, "låsen skal med i svaret");
  // Distribution-kolonnen bærer samme lås som udtagelsespanelet (ctx.trainNowLock).
  const dist = routeBlock('router.get("/races/distribution"', 20000);
  assert.match(dist, /trainNowLock: ctx\.trainNowLock,/);
});

test("?season_number= giver read-only browsing af en ikke-aktiv sæson (samme mønster som kalenderen #4102)", () => {
  const block = routeBlock('router.get("/races/selection/season"', 2200);
  assert.match(block, /season_number/);
  assert.match(block, /readOnly/);
});

test("fetchTeamRaceEntriesWithRider filtrerer på team_id og chunker via selectInChunks (#1307-mønster)", () => {
  const idx = apiSource.indexOf("async function fetchTeamRaceEntriesWithRider");
  assert.ok(idx !== -1, "helperen skal findes");
  const block = apiSource.slice(idx, idx + 700);
  assert.match(block, /selectInChunks\(/);
  assert.match(block, /q\.eq\("team_id", teamId\)/);
});

// #8419: en tidligere saeson viste loebene fra holdets NUVAERENDE division. Hjaelperne klippes ud af api.js
// og koeres mod en falsk klient, saa selve svaret proeves og ikke kun kildeteksten.
function seasonPoolResolver(standings, reads = []) {
  const cut = (name) => {
    const start = apiSource.indexOf(`async function ${name}(`);
    assert.ok(start !== -1, `${name} skal findes`);
    return apiSource.slice(start, apiSource.indexOf("\n}", start) + 2);
  };
  const supabase = {
    from(table) {
      const where = {};
      const query = {
        select: () => query,
        eq: (column, value) => { where[column] = value; return query; },
        maybeSingle: async () => {
          reads.push(table);
          assert.equal(table, "season_standings");
          const row = standings.find((r) => r.season_id === where.season_id && r.team_id === where.team_id);
          return { data: row ?? null, error: null };
        },
      };
      return query;
    },
  };
  return new Function("supabase", "teamDivisionKnownForSeason",
    `${cut("resolveTeamDivisionForSeason")}\n${cut("resolveSeasonMatrixPoolId")}\nreturn resolveSeasonMatrixPoolId;`,
  )(supabase, teamDivisionKnownForSeason);
}

const STANDINGS = [
  { season_id: "s5", team_id: "promoted", league_division_id: 4 },
  { season_id: "s5", team_id: "relegated", league_division_id: 1 },
  { season_id: "s5", team_id: "same", league_division_id: 2 },
  { season_id: "s4", team_id: "newcomer", league_division_id: null },
];
const PAST = { id: "s5", number: 5, status: "completed" };

for (const [teamId, now, expected, why] of [
  ["promoted", 2, 4, "rykket op: den lavere division, holdet koerte i"],
  ["relegated", 2, 1, "rykket ned: den hoejere division, holdet koerte i"],
  ["same", 2, 2, "uaendret division"],
  ["newcomer", 2, null, "nyt hold uden slutstilling: ingen division, aldrig den nuvaerende"],
]) {
  test(`#8419: en tidligere saesons loeb foelger divisionen dengang (${why})`, async () => {
    const resolve = seasonPoolResolver(STANDINGS);
    assert.equal(await resolve({ team: { id: teamId, league_division_id: now }, season: PAST }), expected);
  });
}

test("#8419: den aktuelle og den kommende saeson bruger stadig holdets nuvaerende division, uden ekstra opslag", async () => {
  const reads = [];
  const resolve = seasonPoolResolver(STANDINGS, reads);
  const team = { id: "relegated", league_division_id: 2 };
  assert.equal(await resolve({ team, season: { id: "s6", status: "active" } }), 2);
  assert.equal(await resolve({ team, season: { id: "s7", status: "upcoming" } }), 2);
  assert.equal(await resolve({ team: { id: "x", league_division_id: null }, season: { id: "s6", status: "active" } }), null);
  assert.deepEqual(reads, []);
});

test("#8419: ruten henter saesonens status og bruger saesonens division", () => {
  const block = routeBlock('router.get("/races/selection/season"', 3000);
  assert.match(block, /from\("seasons"\)\.select\("id, number, status"\)/);
  assert.match(block, /const poolRead = startPageRead\(\(\) => resolveSeasonMatrixPoolId\(\{ team: req\.team, season, db \}\)\);/);
  assert.match(block, /const ownPoolId = await poolRead;/);
});

test("#8419: loeb fra foer registreringen faar stillede ikke op fra startfeltet, i begge lister", () => {
  const block = routeBlock('router.get("/races/selection/season"', 13000);
  assert.match(block, /seasonDidNotStartIds\(\{/);
  assert.match(block, /loadTeamsInStartedField\(\{ supabase: db, raceIds, teamId: req\.team\.id \}\)/);
  assert.match(block, /withdrawnRaceIds\.add\(raceId\);\s*didNotStartRaceIds\.push\(raceId\);/);
});
