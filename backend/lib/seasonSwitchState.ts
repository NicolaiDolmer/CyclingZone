// #8966 · Alt, hvad "balancen efter skiftet" og sæsonprognosen skal vide om ét hold.
// Kun læsning. Samme kilder og samme regler som sæsonskiftet selv
// (expireAndRenewContracts, processSeasonStart og lønkørslen).
import { isAcademyDriftEnabled } from "./academyDriftFlag.ts";
import { isBoardTestModeActive } from "./boardTestMode.js";
import { computeFrozenSalary } from "./contractSeed.js";
import { isEconomyNoUpkeepEnabled } from "./economyNoUpkeepFlag.ts";
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { isParkedTeam } from "./managerParking.js";
import { loadTeamRetiringRiderIds } from "./riderProgressionEngine.js";
import { leavesBeforeWages, simulateSeasonStartCash, type SeasonStartCashInput } from "./seasonStartCash.ts";
import { captureException } from "./sentry.js";
import {
  contractCoversSeason,
  getActiveContract,
  getDefaultRenewOffer,
  getPendingContract,
  pendingAppliesToSeason,
} from "./sponsorContractsService.js";
import { getActiveStageRaceByRider, loadRiderIdsWaitingForRelease } from "./stageRaceTransferDefer.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { fetchAllRows } from "./supabasePagination.js";
import { isUpkeepPerRaceDayEnabled } from "./upkeepPerRaceDayFlag.ts";
import { isDailyWageMode, readWageDeductionMode } from "./wageDeductionConfig.js";

type Client = any;

type Contract = {
  sponsor_name?: string | null;
  guaranteed_base?: number | string | null;
  per_race_day_rate?: number | string | null;
  start_season?: number | null;
  expires_after_season?: number | null;
  signed_division?: number | null;
  bonus_clauses?: Array<{ type?: string; amount?: number | string | null }> | null;
};

/** Den sikre aftale for næste sæson. `unavailable` = opslaget fejlede, så tallet kendes ikke. */
export type DefaultContractLookup = { contract: Contract | null; unavailable: boolean };

const NOT_NEEDED: DefaultContractLookup = { contract: null, unavailable: false };

/**
 * #7928 · Den sikre aftale, holdet får, hvis det ikke vælger sponsor. Samme pris og samme
 * division som sæsonskiftets egen fornyelse. Fejler opslaget, er svaret "kendes ikke",
 * aldrig et andet tal.
 */
export async function loadDefaultContract({ supabase, teamId, newSeasonNumber, priceDivision }: {
  supabase: Client; teamId: string; newSeasonNumber: number; priceDivision: number | null;
}): Promise<DefaultContractLookup> {
  try {
    const safe = await getDefaultRenewOffer({ supabase, teamId, newSeasonNumber, priceDivision } as unknown as Parameters<typeof getDefaultRenewOffer>[0]);
    if (!safe || !Number.isFinite(Number(safe.guaranteedBase))) {
      throw new Error("Default sponsor offer has no guaranteed base");
    }
    return {
      unavailable: false,
      contract: {
        sponsor_name: safe.sponsorName ?? null,
        guaranteed_base: Number(safe.guaranteedBase),
        per_race_day_rate: Number(safe.perRaceDayRate) || 0,
        start_season: newSeasonNumber,
        expires_after_season: newSeasonNumber + (Number(safe.lengthSeasons) || 1) - 1,
        signed_division: priceDivision,
      },
    };
  } catch (err) {
    captureException(err);
    return { contract: null, unavailable: true };
  }
}

/**
 * Den sikre aftale til prognosen. Hentes kun, når en af sæsonerne ikke er dækket af den
 * aktive aftale eller managerens valg.
 */
export async function loadForecastDefaultContract({
  supabase, team, currentSeasonNumber, seasonsAhead = 1, activeContract, pendingContract, standing,
}: {
  supabase: Client;
  team: { id: string; division?: number | null };
  currentSeasonNumber: number | null;
  seasonsAhead?: number;
  activeContract: Contract | null;
  pendingContract: Contract | null;
  standing: { division?: number | null } | null | undefined;
}): Promise<DefaultContractLookup> {
  if (!Number.isInteger(currentSeasonNumber)) return NOT_NEEDED;
  const nextSeason = currentSeasonNumber! + 1;
  const lastSeason = currentSeasonNumber! + seasonsAhead;
  const pending = pendingAppliesToSeason(pendingContract, nextSeason) ? pendingContract : null;
  const covering = contractCoversSeason(activeContract, nextSeason) ? activeContract : pending;
  if (contractCoversSeason(covering, lastSeason)) return NOT_NEEDED;
  return loadDefaultContract({
    supabase, teamId: team.id, newSeasonNumber: nextSeason, priceDivision: standing?.division ?? team.division ?? null,
  });
}

/**
 * #4025 · Ryttere der går på pension ved det næste skifte. Fejler opslaget, lønnes alle
 * ligesom i lønkørslen (#4153), og fejlen sendes til Sentry.
 */
export async function loadForecastRetiringRiderIds({ supabase, teamId, currentSeasonNumber }: {
  supabase: Client; teamId: string; currentSeasonNumber: number | null;
}): Promise<Set<unknown>> {
  if (!Number.isInteger(currentSeasonNumber)) return new Set();
  try {
    return await loadTeamRetiringRiderIds({ supabase, teamId, seasonNumber: currentSeasonNumber! + 1 });
  } catch (err) {
    captureException(err);
    return new Set();
  }
}

async function rows(query: PromiseLike<{ data: unknown; error: unknown }>) {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as any[];
}

// Hele sæsonens stilling i sider: et afskåret svar kunne udelade holdets egen række.
async function loadStandings(supabase: Client, seasonId: string) {
  const standings = await fetchAllRows(() => supabase
    .from("season_standings")
    .select("team_id, division, rank_in_division, total_points")
    .eq("season_id", seasonId)
    .order("id", { ascending: true }));
  return standings as Array<{ team_id: string; division: number | null; rank_in_division: number | null; total_points: number | null }>;
}

/** Holdets nuværende tilstand, hentet samlet. Null, hvis holdet eller den aktive sæson ikke findes. */
export async function loadSeasonSwitchState({ supabase, teamId }: { supabase: Client; teamId: string }) {
  const byTeam = (table: string, columns: string) => supabase.from(table).select(columns).eq("team_id", teamId);
  const [
    [team], season, riders, loans, boards, pullouts, facilities, staff,
    activeContract, pendingContract, boardTestMode, facilitiesStage, academyDriftEnabled,
    upkeepPerRaceDay, noUpkeep, wageMode, waitingReleaseRiderIds,
  ] = await Promise.all([
    rows(supabase.from("teams").select("id, division, balance, sponsor_income, parked_at, debt_breach_streak").eq("id", teamId)),
    // Står to sæsoner aktive midt i et skifte, gælder den nyeste (#2743).
    loadSingleActiveSeason(supabase, { select: "id, number", tag: "season-switch-state" }),
    // pagination-safe: one team's own roster, bounded by squad cap (<40)
    rows(byTeam("riders", "id, firstname, lastname, salary, prize_earnings_bonus, current_production_value, contract_end_season, pending_team_id, is_academy")
      .or("is_retired.is.null,is_retired.eq.false")),
    rows(byTeam("loans", "amount_remaining, interest_rate").eq("status", "active")),
    rows(byTeam("board_profiles", "budget_modifier, negotiation_status")),
    rows(byTeam("board_consequences", "severity").eq("layer", 5).eq("status", "active")),
    rows(byTeam("team_facilities", "track, tier")),
    rows(byTeam("team_staff", "salary").eq("status", "active")),
    getActiveContract({ supabase, teamId }),
    getPendingContract({ supabase, teamId }),
    isBoardTestModeActive(supabase),
    readFlagStage(supabase, "facilities_enabled"),
    isAcademyDriftEnabled(supabase, { engineWrite: true }),
    isUpkeepPerRaceDayEnabled(supabase),
    isEconomyNoUpkeepEnabled(supabase),
    readWageDeductionMode(supabase),
    loadRiderIdsWaitingForRelease(supabase),
  ]);
  if (!team) return null;

  const currentSeasonNumber: number | null = season?.number ?? null;
  const expired = Number.isInteger(currentSeasonNumber)
    ? riders.filter((rider) => leavesBeforeWages(rider, currentSeasonNumber!)).map((rider) => rider.id)
    : [];
  const [loanConfigs, standings, retiringRiderIds, racing] = await Promise.all([
    // pagination-safe: one division's loan types, three rows
    rows(supabase.from("loan_config").select("loan_type, origination_fee_pct, debt_ceiling").eq("division", team.division)),
    season ? loadStandings(supabase, season.id) : [],
    loadForecastRetiringRiderIds({ supabase, teamId, currentSeasonNumber }),
    getActiveStageRaceByRider(supabase, expired),
  ]);
  const standing = standings.find((row) => row.team_id === teamId) ?? null;
  const defaultContract = await loadForecastDefaultContract({
    supabase, team, currentSeasonNumber, activeContract, pendingContract, standing,
  });

  return {
    team, season: season ?? null, currentSeasonNumber, riders, loans, loanConfigs, boards, facilities, staff, standings, standing,
    activeContract, pendingContract, defaultContract, boardTestMode, academyDriftEnabled, upkeepPerRaceDay, noUpkeep,
    retiringRiderIds, waitingReleaseRiderIds, stillRacingRiderIds: new Set(racing.keys()),
    facilitiesEnabled: evaluateFlagStage(facilitiesStage),
    dailyWages: isDailyWageMode(wageMode),
    pulloutFactor: pullouts.length > 0 ? Math.min(...pullouts.map((row) => (row.severity || 1000) / 1000)) : 1,
  };
}

export type SeasonSwitchState = NonNullable<Awaited<ReturnType<typeof loadSeasonSwitchState>>>;

/**
 * Balancen, hvis skiftet var lige nu. `complete` er kun true, når hele regnestykket kendes;
 * ellers må tallet ikke vises. Er sponsoren ukendt, er `ending_balance` null.
 */
export function buildSeasonSwitchSettlement(state: SeasonSwitchState) {
  const { team, currentSeasonNumber, defaultContract } = state;
  // null-saldo = ukendt, aldrig 0 (#8966).
  const startingBalance = team.balance == null ? null : Number(team.balance);
  const unknown = {
    starting_balance: startingBalance, ending_balance: null, complete: false, steps: [],
    expiring_contracts: { count: 0, extension_salary: 0 },
  };
  if (currentSeasonNumber === null || startingBalance === null) return unknown;
  const nextSeason = currentSeasonNumber + 1;

  let contract: Contract | null = defaultContract.contract;
  let contractSource: SeasonStartCashInput["contractSource"] = "default";
  if (contractCoversSeason(state.activeContract, nextSeason)) {
    [contract, contractSource] = [state.activeContract, "locked"];
  } else if (pendingAppliesToSeason(state.pendingContract, nextSeason)) {
    [contract, contractSource] = [state.pendingContract, "pending"];
  }
  // Et parkeret hold får ingen sponsor (seasonStartCash), så en manglende aftale gør
  // ikke balancen ukendt for det. Kun signeringsbonussen bruger kontrakten, og den
  // kræver en ventende kontrakt, som så er kendt.
  if (!contract && !isParkedTeam(team)) return unknown;

  const { expiringRiders, ...settlement } = simulateSeasonStartCash({
    ...state, contract: contract as Contract, contractSource, endingSeasonNumber: currentSeasonNumber, lastSeasonStanding: state.standing,
  });
  return {
    ...settlement,
    // Ryttere, hvis kontrakt udløber ved skiftet, og hvad det koster i løn at forlænge dem alle.
    expiring_contracts: {
      count: expiringRiders.length,
      extension_salary: expiringRiders.reduce((sum: number, rider) => sum + computeFrozenSalary(rider as Parameters<typeof computeFrozenSalary>[0]), 0),
    },
  };
}
