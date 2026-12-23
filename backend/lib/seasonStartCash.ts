// #8966 · Pengene ved sæsonskiftet, regnet ét sted. Motoren (economyEngine) og
// visningen "balancen efter skiftet" (seasonSwitchPreview) bruger de samme
// funktioner, så de to tal ikke kan glide fra hinanden. Ren regning, ingen database.
import { resolveDivisionAdjustment } from "./divisionAdjustment.js";
import {
  DEBT_CEILING_BY_DIVISION,
  INITIAL_BALANCE,
  NEGATIVE_BALANCE_INTEREST_RATE,
  PARACHUTE_FACTOR,
  SEASON1_SKIP_SPONSOR_IF_STARTING_CAPITAL,
  SPONSOR_INCOME_BY_DIVISION,
  UPKEEP_BEFORE_FIRST_RACE_ENABLED,
  UPKEEP_BY_DIVISION,
} from "./economyConstants.js";
import { ACADEMY } from "./academyFlag.ts";
import { getFacilityUpkeepTotal } from "./facilityEngine.js";
import { previewEmergencyLoan } from "./loanEngine.js";
import { isParkedTeam } from "./managerParking.js";
import { contractSigningBonus } from "./sponsorContractsService.js";
import { computeBoardBaseModifier, computeSponsorForSeason, resolveSponsorPayout } from "./sponsorEngine.js";

type NumberByDivision = Readonly<Partial<Record<number, number>>>;

type CashTeam = {
  division?: number | null;
  balance?: number | null;
  sponsor_income?: number | null;
  parked_at?: string | null;
  debt_breach_streak?: number | null;
};
type CashStanding = { division?: number | null; total_points?: number | null; rank_in_division?: number | null };
type CashContract = {
  guaranteed_base?: number | string | null;
  signed_division?: number | null;
  bonus_clauses?: Array<{ type?: string; amount?: number | string | null }> | null;
};
type CashBoard = { negotiation_status?: string | null; budget_modifier?: number | null };
type CashLoan = { amount_remaining?: number | null; interest_rate?: number | null };
export type CashRider = {
  id?: unknown;
  salary?: number | null;
  contract_end_season?: number | null;
  pending_team_id?: string | null;
  is_academy?: boolean | null;
};

/** Faldskærm ved nedrykning fra division 1 eller 2 (#1980). */
export function parachutePayout(oldDivision: number | null | undefined, newDivision: number | null | undefined): number {
  if (!Number.isInteger(oldDivision) || !Number.isInteger(newDivision)) return 0;
  if (newDivision! <= oldDivision! || (oldDivision !== 1 && oldDivision !== 2)) return 0;
  const base = SPONSOR_INCOME_BY_DIVISION as NumberByDivision;
  return Math.round(PARACHUTE_FACTOR * ((base[oldDivision!] ?? 0) - (base[newDivision!] ?? 0)));
}

/** Sponsor, faldskærm og divisionstillæg for ét hold. Kald den ikke for parkerede hold (#4592). */
export function resolveSeasonStartIncome({
  team, seasonNumber, contract, lastSeasonStanding, divisionStandings, boards, pulloutFactor, boardTestMode,
}: {
  team: CashTeam;
  seasonNumber: number | null;
  contract: CashContract | null;
  lastSeasonStanding: CashStanding | null;
  divisionStandings: CashStanding[];
  boards: CashBoard[];
  pulloutFactor: number;
  boardTestMode: boolean;
}) {
  const breakdown = computeSponsorForSeason({
    seasonNumber, team, lastSeasonStanding, divisionStandings, activeContract: contract,
  } as unknown as Parameters<typeof computeSponsorForSeason>[0]);
  const { modifier, payout } = resolveSponsorPayout({
    grossSponsor: breakdown.gross_sponsor,
    activeContract: contract,
    baseModifier: computeBoardBaseModifier(boards as never[]),
    pulloutFactor,
    boardTestMode,
  } as unknown as Parameters<typeof resolveSponsorPayout>[0]);
  // #1678: i sæson 1 får et hold med urørt startkapital ikke også sponsor.
  const skipSponsor = SEASON1_SKIP_SPONSOR_IF_STARTING_CAPITAL
    && seasonNumber === 1
    && Number(team.balance) === INITIAL_BALANCE;
  const oldDivision = lastSeasonStanding?.division ?? null;
  return {
    breakdown,
    modifier,
    sponsorPayout: payout,
    skipSponsor,
    oldDivision,
    newDivision: team.division,
    parachute: parachutePayout(oldDivision, team.division),
    divisionAdjustment: resolveDivisionAdjustment({
      team, contract, seasonNumber, modifier,
    } as unknown as Parameters<typeof resolveDivisionAdjustment>[0]),
  };
}

/** #4153/#9258 · Ryttere der lønnes: alle undtagen dem, der stopper eller forlader holdet i skiftet. */
export function ridersOnSeasonPayroll<R extends CashRider>(riders: R[], excludedIds: ReadonlySet<unknown>): R[] {
  return riders.filter((rider) => !excludedIds.has(rider.id));
}

export function sumSeasonWages(riders: CashRider[]): number {
  return riders.reduce((sum, rider) => sum + (rider.salary || 0), 0);
}

/**
 * Forlader rytteren holdet, før lønnen trækkes? Samme grænse som
 * contractExpiryRelease: udløbet kontrakt, medmindre han allerede er solgt og
 * venter på holdskiftet. Kører han et etapeløb, venter frigivelsen, men lønnen
 * trækkes heller ikke.
 */
export function leavesBeforeWages(rider: CashRider, endingSeasonNumber: number): boolean {
  return rider.contract_end_season != null
    && rider.contract_end_season <= endingSeasonNumber
    && !rider.pending_team_id;
}

export function negativeBalanceInterest(balance: number): number {
  return balance < 0 ? Math.round(Math.abs(balance) * NEGATIVE_BALANCE_INTEREST_RATE) : 0;
}

export function academyDriftCharge({ count, enabled, noUpkeep }: { count: number; enabled: boolean; noUpkeep: boolean }): number {
  return enabled && !noUpkeep && count > 0 ? count * ACADEMY.DRIFT_PER_SEASON : 0;
}

/** Upkeep trukket ved selve skiftet (0 i sæson 1, pr. løbsdag, eller når upkeep er fjernet). */
export function seasonStartUpkeep({ division, seasonNumber, upkeepPerRaceDay, noUpkeep }: {
  division: number | null | undefined; seasonNumber: number | null; upkeepPerRaceDay: boolean; noUpkeep: boolean;
}): number {
  const deferred = !UPKEEP_BEFORE_FIRST_RACE_ENABLED && seasonNumber === 1;
  if (deferred || upkeepPerRaceDay || noUpkeep) return 0;
  return (UPKEEP_BY_DIVISION as NumberByDivision)[division as number] || 0;
}

export type SeasonStartCashInput = {
  team: CashTeam;
  endingSeasonNumber: number;
  contract: CashContract;
  contractSource: "locked" | "pending" | "default";
  lastSeasonStanding: CashStanding | null;
  boards: CashBoard[];
  pulloutFactor: number;
  boardTestMode: boolean;
  riders: CashRider[];
  retiringRiderIds: ReadonlySet<unknown>;
  waitingReleaseRiderIds: ReadonlySet<unknown>;
  /** Ryttere med udløbet kontrakt, der kører et etapeløb færdigt: de bliver på holdet over skiftet. */
  stillRacingRiderIds: ReadonlySet<unknown>;
  loans: CashLoan[];
  loanConfigs: Parameters<typeof previewEmergencyLoan>[0]["configs"];
  facilities: Array<{ track?: string; tier: number }>;
  staff: Array<{ salary?: number | null }>;
  dailyWages: boolean;
  facilitiesEnabled: boolean;
  academyDriftEnabled: boolean;
  upkeepPerRaceDay: boolean;
  noUpkeep: boolean;
  /** #8875: intet nødlån ved skiftet; mangler der penge til lønnen, går balancen under nul. */
  noEmergencyLoan: boolean;
};

export type SeasonStartCashStep = {
  key: string;
  amount: number | null;
  balance_after: number;
  cash?: boolean;
  base?: number;
  variable?: number;
};

/**
 * "Hvis skiftet var lige nu": motorens pengeskridt i motorens rækkefølge for ét hold.
 * Divisionen er holdets nuværende; op- og nedrykning gættes ikke. `complete` er
 * false, når holdet står til tvangssalg, fordi provenuet ikke regnes her.
 */
export function simulateSeasonStartCash(input: SeasonStartCashInput) {
  const { team, contract, endingSeasonNumber, noUpkeep } = input;
  const seasonNumber = endingSeasonNumber + 1;
  const startingBalance = Number(team.balance) || 0;
  let running = startingBalance;
  const steps: SeasonStartCashStep[] = [{ key: "books_close", amount: null, balance_after: running }];
  const apply = (key: string, amount: number, extra: Partial<SeasonStartCashStep> = {}, always = false) => {
    if (amount === 0 && !always) return;
    running += amount;
    steps.push({ key, amount, balance_after: running, ...extra });
  };

  // Bonussen falder ved aktiveringen, før sponsorbeløbet, også til parkerede hold.
  if (input.contractSource === "pending") apply("signing_bonus", contractSigningBonus(contract));
  if (isParkedTeam(team)) {
    apply("sponsor", 0, { base: 0, variable: 0 }, true);
  } else {
    const income = resolveSeasonStartIncome({
      team, seasonNumber, contract, lastSeasonStanding: input.lastSeasonStanding, divisionStandings: [],
      boards: input.boards, pulloutFactor: input.pulloutFactor, boardTestMode: input.boardTestMode,
    });
    const sponsor = income.skipSponsor ? 0 : income.sponsorPayout;
    apply("sponsor", sponsor, { base: sponsor, variable: 0 }, true);
    apply("parachute", income.parachute);
    apply("division_adjustment", income.divisionAdjustment.payout);
  }

  // Renten lægges oven i gælden og rører ikke balancen (#4023).
  const debtBefore = input.loans.reduce((sum, loan) => sum + (loan.amount_remaining || 0), 0);
  const loanInterest = input.loans.reduce(
    (sum, loan) => sum + Math.round((loan.amount_remaining || 0) * (loan.interest_rate || 0)), 0);
  if (loanInterest !== 0) steps.push({ key: "loan_interest", amount: -loanInterest, balance_after: running, cash: false });

  const staying = input.riders.filter((rider) => !leavesBeforeWages(rider, endingSeasonNumber));
  const paid = ridersOnSeasonPayroll(staying, new Set([...input.retiringRiderIds, ...input.waitingReleaseRiderIds]));
  const wages = input.dailyWages ? 0 : sumSeasonWages(paid);
  let debt = debtBefore;
  if (wages > 0 && wages > running && !input.noEmergencyLoan) {
    const loan = previewEmergencyLoan({
      configs: input.loanConfigs, currentDebt: debtBefore + loanInterest, amountNeeded: wages - running,
    });
    if (loan) {
      apply("emergency_loan", loan.principal);
      debt += loan.principal + loan.fee;
    }
  }
  apply("salary", -wages || 0, {}, true);

  const debtCeiling = (DEBT_CEILING_BY_DIVISION as NumberByDivision)[team.division as number] ?? null;
  const forcedSaleDue = debtCeiling !== null && debt > debtCeiling && (team.debt_breach_streak || 0) >= 1;

  apply("negative_balance_interest", -negativeBalanceInterest(running) || 0);
  // Frigivelsen venter på et etapeløb eller en ventende frigivelse, så rytteren står stadig
  // på holdet, når driften tælles (contractExpiryRelease).
  const onTeamAtDrift = input.riders.filter((rider) => !leavesBeforeWages(rider, endingSeasonNumber)
    || input.stillRacingRiderIds.has(rider.id) || input.waitingReleaseRiderIds.has(rider.id));
  apply("academy_drift", -academyDriftCharge({
    count: onTeamAtDrift.filter((rider) => rider.is_academy === true).length, enabled: input.academyDriftEnabled, noUpkeep,
  }) || 0);
  apply("upkeep", -seasonStartUpkeep({
    division: team.division, seasonNumber, upkeepPerRaceDay: input.upkeepPerRaceDay, noUpkeep,
  }) || 0);
  if (input.facilitiesEnabled) {
    const facilities = input.facilities as Parameters<typeof getFacilityUpkeepTotal>[0];
    if (!noUpkeep) apply("facility_upkeep", -getFacilityUpkeepTotal(facilities) || 0);
    apply("staff_salary", -sumSeasonWages(input.staff) || 0);
  }
  steps.push({ key: "start_s3", amount: null, balance_after: running });

  return {
    starting_balance: startingBalance,
    ending_balance: running,
    complete: !forcedSaleDue,
    steps,
    // Kun dem, der kan forlænges: ikke den, der stopper, og ikke den, hvis frigivelse venter.
    expiringRiders: input.riders.filter((rider) => leavesBeforeWages(rider, endingSeasonNumber)
      && !input.retiringRiderIds.has(rider.id) && !input.waitingReleaseRiderIds.has(rider.id)),
  };
}
