// #3316: et hold må aldrig stå uden løbspenge en hel sæson, fordi det valgte sponsor midt i
// skiftet eller vendte tilbage fra frys. Prøverne kører den rigtige kode for valg, fornyelse
// og udbetaling hele vejen; kun præmier og rejser er skåret fra.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as contractsService from "./sponsorContractsService.js";
import { runAutoPrizeSweep } from "./autoPrizeSweep.js";
import { clearRaceResultsSnapshots } from "./raceResultsSnapshotCache.js";
import { createSeasonStartMemoryDb } from "./testdb/createSeasonStartMemoryDb.ts";

const { acceptOfferImmediately, expireAndRenewContracts } = contractsService;

beforeEach(() => clearRaceResultsSnapshots());

const TEAM = "team-a";
// Fast ur (AGENTS regel 16): aftaler begynder NOW, løb køres før eller efter.
const NOW = new Date("2026-12-26T17:30:00Z");
const BEFORE = "2026-12-26T17:29:00.000Z";
const AFTER = "2026-12-26T17:31:00.000Z";
const flags = { is_ai: false, is_bank: false, is_frozen: false, is_test_account: false };

function world({ activeSeason = 7, teams = [{}], contracts = [] } = {}) {
  return createSeasonStartMemoryDb({
    seasons: [5, 6, 7, 8].map((number) => ({
      id: `season-${number}`, number, start_date: "2026-12-26",
      status: number === activeSeason ? "active" : number < activeSeason ? "completed" : "upcoming",
    })),
    teams: teams.map((team) => ({
      id: TEAM, name: "Test", user_id: null, balance: 0, division: 3, league_division_id: 30, parked_at: null, ...flags, ...team,
    })),
    sponsor_contracts: contracts.map((contract, i) => ({
      id: `old-${i}`, team_id: TEAM, status: "active", sponsor_name: "Gammel sponsor", variant: "racing",
      length_seasons: 1, start_season: 6, expires_after_season: 6, guaranteed_base: 100_000, per_race_day_rate: 777,
      guaranteed_fraction: 0.5, race_day_share: 0.58, bonus_clauses: [], results_bonus_paid: 0, activated_at: null,
      ...contract,
    })),
    league_divisions: [{ id: 30, tier: 3, squad: "senior" }],
    season_standings: [], races: [], race_results: [], finance_transactions: [], notifications: [],
  });
}

function openSeason(memory, number) {
  for (const season of memory.db.seasons) {
    season.status = season.number === number ? "active" : season.number < number ? "completed" : "upcoming";
  }
}

let clock = 0;
function rideRace(memory, { season = 7, teamId = TEAM, stages = 1, importedAt = AFTER } = {}) {
  clock += 1;
  const id = `race-${clock}`;
  memory.db.races.push({ id, name: id, stages, status: "completed", squad: "senior", season_id: `season-${season}`, league_division_id: 30 });
  memory.db.race_results.push({
    id: `result-${clock}`, race_id: id, team_id: teamId, rank: 9, result_type: "stage",
    imported_at: importedAt,
  });
  return id;
}

const sweep = (supabase, extra = {}) => runAutoPrizeSweep({
  supabase, isEnabled: async () => true, now: NOW, payFn: async () => ({}), travelStaffFn: async () => ({}), ...extra,
});

const active = (memory, teamId = TEAM) => memory.db.sponsor_contracts.filter((c) => c.team_id === teamId && c.status === "active");
const raceMoney = (memory, teamId = TEAM) => memory.db.finance_transactions
  .filter((t) => t.team_id === teamId && t.type === "sponsor_race_day");

// ── Forløb 1: hold uden sponsor vælger midt i skiftet ───────────────────────

test("#3316 et hold uden sponsor, der vælger en etårig aftale midt i skiftet, får løbspenge i den nye sæson", async () => {
  const memory = world({ activeSeason: 6 });
  // Skiftet har hentet sin holdliste, før holdet kom til, og fornyer derfor ikke dette hold.
  await expireAndRenewContracts({ supabase: memory, newSeasonNumber: 7, teamIds: [] });
  await acceptOfferImmediately({ supabase: memory, teamId: TEAM, seasonNumber: 6, variant: "racing", now: NOW });
  openSeason(memory, 7);

  await sweep(memory);
  rideRace(memory, { stages: 3 });
  await sweep(memory);
  await sweep(memory);

  const [contract, ...more] = active(memory);
  assert.equal(more.length, 0, "højst én aktiv aftale");
  assert.equal(contract.start_season, 7);
  assert.equal(contract.expires_after_season, 7);
  assert.equal(contract.activated_at, NOW.toISOString(), "gælder fra kørslens eget ur");
  assert.equal(contract.variant, "safe", "samme standardaftale som ethvert hold uden nyt valg");
  assert.ok(contract.per_race_day_rate > 0);
  assert.deepEqual(raceMoney(memory).map((t) => t.amount), [3 * contract.per_race_day_rate], "betalt præcis én gang");
  assert.equal(memory.db.sponsor_contracts.find((c) => c.start_season === 6).status, "expired");
  assert.equal(memory.db.teams[0].balance, 3 * contract.per_race_day_rate, "eftertjekket udbetaler ingen penge i sig selv");
});

test("#3316 en flerårig aftale valgt midt i skiftet gælder stadig og bliver ikke skiftet ud", async () => {
  const memory = world({ activeSeason: 6 });
  const chosen = await acceptOfferImmediately({ supabase: memory, teamId: TEAM, seasonNumber: 6, variant: "loyal", now: NOW });
  openSeason(memory, 7);
  await sweep(memory);
  assert.deepEqual(active(memory).map((c) => c.id), [chosen.id]);
});

// ── Forløb 2: frosset hold vender tilbage ───────────────────────────────────

test("#3316 et frosset hold med en gammel aftale får løbspenge, når det er vendt tilbage, men ikke bagud", async () => {
  const memory = world({ teams: [{ is_frozen: true }], contracts: [{ start_season: 3, expires_after_season: 5 }] });
  rideRace(memory, { importedAt: BEFORE });
  await sweep(memory);
  assert.equal(active(memory)[0].id, "old-0", "et frosset hold røres ikke");
  assert.deepEqual(raceMoney(memory), []);

  memory.db.teams[0].is_frozen = false;
  await sweep(memory);
  const raceId = rideRace(memory);
  await sweep(memory);

  const [contract] = active(memory);
  assert.equal(contract.start_season, 7);
  assert.deepEqual(raceMoney(memory).map((t) => t.race_id), [raceId], "kun løbet efter tilbagekomsten");
});

test("#3316 et frosset hold helt uden aftale får en, når det tøs op", async () => {
  const memory = world();
  await contractsService.ensureSponsorForReturningTeam({ supabase: memory, teamId: TEAM, now: NOW });
  rideRace(memory);
  await sweep(memory);
  assert.equal(active(memory).length, 1);
  assert.equal(active(memory)[0].start_season, 7);
  assert.equal(raceMoney(memory).length, 1);
});

test("#3316 et optøet hold beholder en aftale, der stadig gælder, og dens brugte loft", async () => {
  const memory = world({ contracts: [{ expires_after_season: 7, results_bonus_paid: 4_000 }] });
  await contractsService.ensureSponsorForReturningTeam({ supabase: memory, teamId: TEAM, now: NOW });
  assert.deepEqual(active(memory).map((c) => [c.id, c.results_bonus_paid]), [["old-0", 4_000]]);
});

test("#3316 optøning uden åben sæson gør intet og vælter ikke", async () => {
  const memory = world({ activeSeason: 99, contracts: [{}] });
  await contractsService.ensureSponsorForReturningTeam({ supabase: memory, teamId: TEAM, now: NOW });
  assert.equal(active(memory)[0].id, "old-0");
});

// ── Værn ────────────────────────────────────────────────────────────────────

test("#3316 holdets eget valg for sæsonen vinder over standardaftalen", async () => {
  const memory = world({ contracts: [{}, { status: "pending", variant: "loyal", start_season: 7, expires_after_season: 9, guaranteed_fraction: 0.78, race_day_share: 0.18 }] });
  await sweep(memory);
  assert.deepEqual(active(memory).map((c) => [c.id, c.variant]), [["old-1", "loyal"]]);
});

test("#3316 mens skiftet fornyer, blander eftertjekket sig ikke", async () => {
  const memory = world({
    activeSeason: 6,
    teams: [{}, { id: "team-b" }],
    contracts: [{ start_season: 5, expires_after_season: 5 }, { team_id: "team-b", start_season: 7, expires_after_season: 7 }],
  });
  await sweep(memory);
  assert.deepEqual(active(memory).map((c) => c.id), ["old-0"]);
});

test("#3316 et hold uden aftale vælger stadig selv; eftertjekket tager ikke valget", async () => {
  const memory = world();
  await sweep(memory);
  assert.equal(memory.db.sponsor_contracts.length, 0);
});

test("#3316 testkonti får ingen aftale af eftertjekket", async () => {
  const memory = world({ teams: [{ is_test_account: true }], contracts: [{}] });
  await sweep(memory);
  assert.equal(active(memory)[0].id, "old-0");
});

test("#3316 fejler fornyelsen flere gange for ét hold, får det sin aftale bagefter, og de andre får deres penge", async () => {
  const memory = world({
    teams: [{}, { id: "team-b" }],
    contracts: [{}, { team_id: "team-b", start_season: 7, expires_after_season: 7 }],
  });
  rideRace(memory, { teamId: "team-b" });
  let broken = true;
  const flaky = {
    rpc: memory.rpc,
    from(table) {
      const query = memory.from(table);
      if (table !== "sponsor_contracts") return query;
      const insert = query.insert;
      query.insert = (values) => {
        if (broken) throw new Error("database nede");
        return insert(values);
      };
      return query;
    },
  };
  await sweep(flaky);
  assert.equal(raceMoney(memory, "team-b").length, 1);
  await sweep(flaky);

  broken = false;
  await sweep(flaky);
  assert.equal(active(memory)[0].start_season, 7);
});

test("#3316 et frosset hold med kun udløbne aftaler røres ikke, før det er optøet", async () => {
  const memory = world({ teams: [{ is_frozen: true }], contracts: [{ status: "expired", start_season: 5, expires_after_season: 5 }] });
  await sweep(memory);
  assert.equal(active(memory).length, 0);
  memory.db.teams[0].is_frozen = false;
  await sweep(memory);
  assert.equal(active(memory)[0].start_season, 7);
});

test("#3316 skiftet er mellem udløb og ny aftale: eftertjekket giver ikke en aftale for den gamle sæson", async () => {
  const memory = world({
    activeSeason: 6,
    contracts: [{ status: "expired", start_season: 5, expires_after_season: 5 }, { status: "expired" }],
  });
  await sweep(memory);
  assert.equal(active(memory).length, 0);
});
