// #8875: can the team pay its new wages at the season change? Read only: nothing here writes, and
// the game never sends these numbers in a message (owner 23/12). They are the same ones the finance
// page shows as "after the season change", plus the bids the team leads with.
import { DEBT_CEILING_BY_DIVISION } from "./economyConstants.js";
import { readAll } from "./readAll.ts";
import { buildSeasonSwitchSettlement, loadSeasonSwitchState, type SeasonSwitchState } from "./seasonSwitchState.ts";

type Db = any;
export type SeasonChangeMoney = {
  balance: number;
  /** Sponsor money at the change. */
  sponsor: number;
  /** Everything else before the wages: signing bonus, parachute money and the division adjustment. */
  otherIncome: number;
  wages: number;
  /** What the team's own leading bids will cost, if it wins them all. */
  bids: number;
  /** What is short after the wages and the bids. 0 = the team can pay. */
  missing: number;
};

/** Throws when the numbers are not known: a guess must never reach a player. */
export function seasonChangeMoney(settlement: ReturnType<typeof buildSeasonSwitchSettlement>, bids: number): SeasonChangeMoney {
  const steps: Array<{ key: string; amount: number | null; balance_after: number }> = settlement.steps;
  const amount = (key: string) => steps.find((step) => step.key === key)?.amount ?? 0;
  const salary = steps.find((step) => step.key === "salary");
  if (!salary || settlement.starting_balance === null) throw new Error("the season change's numbers are not known");
  const balance = settlement.starting_balance;
  const wages = Math.abs(salary.amount ?? 0);
  // While the switch is off the old emergency loan is still a step. It is not income.
  const afterWages = salary.balance_after - amount("emergency_loan");
  const sponsor = amount("sponsor");
  return { balance, sponsor, otherIncome: afterWages + wages - balance - sponsor, wages, bids, missing: Math.max(0, bids - afterWages) };
}

/**
 * Is the team's debt over its division's limit? Same rule as the season change (economyEngine): active
 * loans, over and not at. Then the board stops it from buying, also with money in the bank.
 */
function isOverDebtLimit({ team, loans }: SeasonSwitchState): boolean {
  const limit = (DEBT_CEILING_BY_DIVISION as Record<number, number>)[team.division] ?? null;
  return limit !== null && loans.reduce((sum, loan) => sum + Number(loan.amount_remaining), 0) > limit;
}

/** What the team pays if it wins every auction it leads right now. */
export async function leadingBids(supabase: Db, teamId: string): Promise<number> {
  const leading = await readAll<{ current_price: number }>(() => supabase.from("auctions").select("id, current_price")
    .in("status", ["active", "extended"]).eq("current_bidder_id", teamId));
  return leading.reduce((sum, row) => sum + Number(row.current_price), 0);
}

/** One team's numbers, if the season changed right now. null = no such team. */
export async function readSeasonChangeMoney(supabase: Db, teamId: string): Promise<(SeasonChangeMoney & { overDebtLimit: boolean }) | null> {
  const [state, bids] = await Promise.all([loadSeasonSwitchState({ supabase, teamId }), leadingBids(supabase, teamId)]);
  if (!state) return null;
  return { ...seasonChangeMoney(buildSeasonSwitchSettlement(state), bids), overDebtLimit: isOverDebtLimit(state) };
}
