// Prøvehold til sæsonskiftets penge (#8966). Hvert hold dækker én regel i
// processSeasonStart/lønkørslen. Tallene er opdigtede, og alt kører i hukommelsen.
import { createSeasonStartMemoryDb, type Tables } from "./createSeasonStartMemoryDb.ts";

// Aldrig en rigtig database, heller ikke hvis miljøet har en adresse.
process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY = "test-service-key";

export const ENDING_SEASON = 6;
export const NEXT_SEASON_ID = "season-7";
export const NOW = new Date("2026-12-20T12:00:00Z");

type Row = Record<string, unknown>;
type TeamSpec = {
  team?: Row;
  standing?: Row | null;
  riders?: Row[];
  loans?: Row[];
  contract?: Row;
  pending?: Row;
  boards?: number[];
  pullout?: number;
  staff?: number[];
  facilities?: Array<[string, number]>;
};

const YOUNG = "2001-03-01";
const OLD = "1970-03-01";
const rider = (salary: number, extra: Row = {}): Row => ({ salary, ...extra });

export const TEAM_SPECS: Record<string, TeamSpec> = {
  plain: { riders: [rider(60_000), rider(45_000)] },
  locked: { contract: { expires_after_season: 8, guaranteed_base: 310_000 }, riders: [rider(90_000)] },
  signing: {
    pending: { guaranteed_base: 250_000, signed_division: 3, bonus_clauses: [{ type: "signing", amount: 40_000 }] },
    riders: [rider(70_000)],
  },
  promoted: {
    team: { division: 2 },
    standing: { division: 3 },
    contract: { expires_after_season: 8, guaranteed_base: 330_000, signed_division: 3 },
    boards: [1.1, 1.2, 0.95],
    riders: [rider(120_000)],
  },
  promotedDefault: { team: { division: 2 }, standing: { division: 3 }, riders: [rider(80_000)] },
  relegated: { team: { division: 3 }, standing: { division: 2 }, riders: [rider(150_000)] },
  relegatedToBottom: { team: { division: 4 }, standing: { division: 3 }, riders: [rider(50_000)] },
  pullout: { pullout: 900, boards: [1.15], riders: [rider(30_000)] },
  expiring: {
    riders: [
      rider(55_000),
      rider(200_000, { contract_end_season: ENDING_SEASON }),
      rider(35_000, { contract_end_season: ENDING_SEASON, squad: "u23", is_academy: true }),
      rider(25_000, { contract_end_season: ENDING_SEASON, pending_team_id: "team-plain" }),
      rider(15_000, { contract_end_season: ENDING_SEASON, racing: true }),
      rider(5_000, { contract_end_season: null }),
    ],
  },
  retiring: {
    riders: [rider(65_000), rider(95_000, { birthdate: OLD }), rider(11_000, { birthdate: OLD, noAbilities: true })],
  },
  waitingRelease: { riders: [rider(40_000), rider(33_000, { waitingRelease: true })] },
  emergency: { team: { balance: 0 }, riders: [rider(400_000), rider(90_000)] },
  emergencyClamped: {
    team: { balance: 10_000 },
    loans: [{ amount_remaining: 520_003, interest_rate: 0.1 }],
    riders: [rider(600_000)],
  },
  emergencyNoHeadroom: {
    team: { balance: -50_000 },
    loans: [{ amount_remaining: 590_000, interest_rate: 0.08 }],
    riders: [rider(500_000)],
    staff: [20_000],
  },
  negativeNoWages: { team: { balance: -900_000 }, riders: [] },
  loans: {
    loans: [
      { amount_remaining: 100_001, interest_rate: 0.1 },
      { amount_remaining: 33_333, interest_rate: 0.15 },
    ],
    riders: [rider(20_000)],
  },
  parked: { team: { parked_at: "2026-12-01T00:00:00Z", balance: 30_000 }, riders: [rider(45_000)] },
  parkedSigning: {
    team: { parked_at: "2026-12-01T00:00:00Z" },
    pending: { guaranteed_base: 250_000, signed_division: 3, bonus_clauses: [{ type: "signing", amount: 25_000 }] },
    riders: [rider(10_000)],
  },
  staffed: {
    team: { division: 1 },
    standing: { division: 1 },
    staff: [18_000, 27_500],
    facilities: [["training", 2], ["medical", 1]],
    riders: [
      rider(210_000),
      rider(0, { is_academy: true, squad: "u23" }),
      rider(4_000, { is_academy: true, squad: "junior" }),
    ],
  },
  newTeam: { standing: null, team: { balance: 800_000 }, riders: [rider(12_000)] },
};

const LIVE_FLAGS = {
  facilities_enabled: "on",
  academy_drift_enabled: "on",
  upkeep_per_race_day: "on",
  economy_no_upkeep_v1: "on",
};

export const FLAG_SETS: Record<string, Row> = {
  live: LIVE_FLAGS,
  upkeepAtStart: { ...LIVE_FLAGS, upkeep_per_race_day: "off", economy_no_upkeep_v1: "off" },
  noDrift: {
    facilities_enabled: "off",
    academy_drift_enabled: "off",
    upkeep_per_race_day: "off",
    economy_no_upkeep_v1: "off",
  },
  dailyWage: { ...LIVE_FLAGS, wage_deduction_mode: "daily" },
  boardTest: { ...LIVE_FLAGS, board_test_mode: true },
};

const DEBT_CEILING: Record<number, number> = { 1: 1_200_000, 2: 900_000, 3: 600_000, 4: 400_000 };

export function buildSeasonStartTables(flags: Row): Tables {
  const db: Tables = {
    seasons: [4, 5, 6, 7].map((number) => ({
      id: `season-${number}`,
      number,
      status: number === ENDING_SEASON ? "active" : number > ENDING_SEASON ? "upcoming" : "completed",
      race_days_total: 60,
      start_date: "2026-11-01",
    })),
    teams: [], riders: [], rider_derived_abilities: [], loans: [], sponsor_contracts: [],
    board_profiles: [], board_consequences: [], season_standings: [], finance_transactions: [],
    team_staff: [], team_facilities: [], notifications: [], pending_rider_releases: [],
    race_entries: [], race_withdrawals: [], transfer_listings: [], academy_graduation: [],
    races: [{ id: "stage-race", race_type: "stage_race", status: "active", stages_completed: 3, season_id: "season-6" }],
    transfer_windows: [{ id: "w", created_at: "2026-12-01", board_test_mode: flags.board_test_mode === true }],
    league_divisions: [1, 2, 3, 4].map((tier) => ({ id: tier * 10, tier, squad: "senior" })),
    app_config: Object.entries(flags)
      .filter(([key]) => key !== "board_test_mode")
      .map(([key, value]) => ({ key, value })),
    loan_config: [1, 2, 3, 4].flatMap((division) => [
      { division, loan_type: "short", origination_fee_pct: 0.03, interest_rate_pct: 0.1, seasons: 1, debt_ceiling: DEBT_CEILING[division] },
      { division, loan_type: "long", origination_fee_pct: 0.05, interest_rate_pct: 0.08, seasons: 3, debt_ceiling: DEBT_CEILING[division] },
      { division, loan_type: "emergency", origination_fee_pct: 0.1, interest_rate_pct: 0.15, seasons: 1, debt_ceiling: DEBT_CEILING[division] },
    ]),
  };

  Object.entries(TEAM_SPECS).forEach(([key, spec], index) => {
    const id = `team-${key}`;
    const division = (spec.team?.division as number) ?? 3;
    db.teams.push({
      id, name: key, user_id: `user-${key}`, balance: 200_000, division, league_division_id: division * 10,
      sponsor_income: 240_000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false,
      parked_at: null, transfer_frozen: false, debt_breach_streak: 0, emergency_loan_streak: 0, ...spec.team,
    });

    if (spec.standing !== null) {
      for (const [season, points] of [[5, 90], [6, 120]]) {
        db.season_standings.push({
          id: `st-${season}-${key}`, season_id: `season-${season}`, team_id: id, division,
          league_division_id: division * 10, rank_in_division: (index % 8) + 1, total_points: points + index * 11,
          ...spec.standing,
        });
      }
    }

    (spec.riders ?? []).forEach((extra, n) => {
      const { racing, waitingRelease, noAbilities, ...fields } = extra;
      const riderId = `rider-${key}-${n}`;
      db.riders.push({
        id: riderId, firstname: "Test", lastname: `${key}${n}`, team_id: id, ai_team_id: null, pending_team_id: null,
        squad: "senior", is_academy: false, is_retired: false, contract_end_season: 9, birthdate: YOUNG,
        primary_type: "climber", potentiale: 4, market_value: 100_000, current_production_value: 100_000,
        retirement_notice_season: null, retirement_notice_after_season: null, retirement_notice_given_at: null,
        ...fields,
      });
      if (!noAbilities) db.rider_derived_abilities.push({ rider_id: riderId, climbing: 50 });
      if (racing) db.race_entries.push({ race_id: "stage-race", rider_id: riderId, team_id: id });
      if (waitingRelease) {
        db.pending_rider_releases.push({ id: `rel-${riderId}`, rider_id: riderId, team_id: id, status: "pending" });
      }
    });

    (spec.loans ?? []).forEach((loan, n) => db.loans.push({
      id: `loan-${key}-${n}`, team_id: id, loan_type: "short", status: "active", seasons_remaining: 2,
      accrued_interest: 0, season_id: "season-5", last_interest_season_id: null, created_at: `2026-11-0${n + 1}`,
      ...loan,
    }));

    const contract = {
      team_id: id, sponsor_name: "Test Sponsor", per_race_day_rate: 1_000, length_seasons: 1,
      guaranteed_fraction: 0.5, race_day_share: 0.5, bonus_clauses: [], results_bonus_paid: 0,
    };
    db.sponsor_contracts.push({
      ...contract, id: `sc-${key}`, status: "active", variant: "safe", start_season: 5, expires_after_season: 6,
      guaranteed_base: 280_000, signed_division: division, ...spec.contract,
    });
    if (spec.pending) {
      db.sponsor_contracts.push({
        ...contract, id: `sp-${key}`, status: "pending", variant: "results", start_season: 7, expires_after_season: 7,
        ...spec.pending,
      });
    }

    ["5yr", "3yr", "1yr"].forEach((planType, n) => db.board_profiles.push({
      id: `bp-${key}-${n}`, team_id: id, plan_type: planType,
      negotiation_status: spec.boards?.[n] === undefined ? "pending" : "completed",
      budget_modifier: spec.boards?.[n] ?? 1.3,
    }));
    if (spec.pullout) {
      db.board_consequences.push({ id: `bc-${key}`, team_id: id, layer: 5, status: "active", severity: spec.pullout });
    }
    (spec.staff ?? []).forEach((salary, n) =>
      db.team_staff.push({ id: `staff-${key}-${n}`, team_id: id, salary, status: "active" }));
    (spec.facilities ?? []).forEach(([track, tier]) =>
      db.team_facilities.push({ id: `fac-${key}-${track}`, team_id: id, track, tier }));
  });
  return db;
}

export type TeamLedger = Record<string, { balance: number; rows: unknown[][] }>;

/** Kører skiftets pengefaser i motorens rækkefølge. Returnerer bogføring og saldo pr. hold. */
export async function runEngineSeasonStart(flags: Row, { contracts = true, change = (_db: Tables) => {} } = {}) {
  const tables = buildSeasonStartTables(flags);
  change(tables);
  const memory = createSeasonStartMemoryDb(tables);
  const { expireAndRenewContracts } = await import("../sponsorContractsService.js");
  const { releaseExpiredContractRiders } = await import("../contractExpiryRelease.js");
  const { processSeasonStart } = await import("../economyEngine.js");
  if (contracts) {
    await expireAndRenewContracts({
      supabase: memory,
      newSeasonNumber: ENDING_SEASON + 1,
      teamIds: memory.db.teams.map((team) => team.id as string),
    });
  } else {
    memory.db.sponsor_contracts.length = 0;
  }
  await releaseExpiredContractRiders({
    supabase: memory,
    seasonNumber: ENDING_SEASON,
    notify: async () => ({ delivered: true }),
    now: NOW,
  } as unknown as Parameters<typeof releaseExpiredContractRiders>[0]);
  const result = await processSeasonStart(NEXT_SEASON_ID, {
    supabase: memory,
    now: NOW,
    developRidersForSeason: async () => null,
  });
  const ledger: TeamLedger = Object.fromEntries(memory.db.teams.map((team) => [team.name as string, {
    balance: team.balance as number,
    rows: memory.db.finance_transactions
      .filter((row) => row.team_id === team.id)
      .map((row) => [row.type, row.amount]),
  }]));
  return { ledger, result, db: memory.db };
}
