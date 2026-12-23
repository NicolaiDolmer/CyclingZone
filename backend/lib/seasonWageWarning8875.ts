// #8875: the message before the season change to a team that cannot cover its new wages (owner
// 22/12: no emergency loan at the change, the balance may go below zero, and the team is told
// first). The numbers are the same ones the finance page shows as "after the season change".
// Sent only while auctions_cross_season_8875 is on, at most once per team and season; the receipt
// and the message are written in one transaction (deliver_season_wage_warning_8875).
import { isAuctionsCrossSeasonOn } from "./auctionSeasonChange8875.ts";
import { copenhagenDateString, copenhagenHour, formatCopenhagenDateTime } from "./copenhagenTime.js";
import { DEBT_CEILING_BY_DIVISION, NEGATIVE_BALANCE_INTEREST_RATE } from "./economyConstants.js";
import { buildKeyedNotification } from "./notificationKeys.js";
import { readAll } from "./readAll.ts";
import { buildSeasonSwitchSettlement, loadSeasonSwitchState, type SeasonSwitchState } from "./seasonSwitchState.ts";
import {
  assessPlannedTransition, copenhagenDaysUntil, readTransitionContext, REMINDER_FROM_HOUR, REMINDER_UNTIL_HOUR,
} from "./seasonTransitionReminder7250.js";

type Db = any;
export type WageShortage = { balance: number; income: number; wages: number; bids: number; missing: number };

/** Two days before and on the day itself. Never the day in between (owner 17/12: nothing on 25/12). */
export const WARNING_DAYS = Object.freeze([2, 0]);
/** The afternoon run reaches a team that has bought or been outbid since the morning. */
const AFTERNOON_HOUR = 14;

/** Which run is due? null = none. Two runs a day, each repeated until it has gone through without errors. */
export function warningRunAt({ plannedAt, now }: { plannedAt: Date; now: Date }): string | null {
  const hour = copenhagenHour(now);
  if (now.getTime() >= plannedAt.getTime() || hour < REMINDER_FROM_HOUR || hour >= REMINDER_UNTIL_HOUR) return null;
  if (!WARNING_DAYS.includes(copenhagenDaysUntil(plannedAt, now))) return null;
  return `${copenhagenDateString(now)}:${hour < AFTERNOON_HOUR ? "am" : "pm"}`;
}

/**
 * Balance + income at the change - wages - the team's own leading bids. null = the team can pay.
 * Throws when the numbers are not known: a guess must never reach a player.
 */
export function wageShortage(settlement: ReturnType<typeof buildSeasonSwitchSettlement>, bids: number): WageShortage | null {
  const steps: Array<{ key: string; amount: number | null; balance_after: number }> = settlement.steps;
  const at = steps.findIndex((step) => step.key === "salary");
  if (at < 0 || settlement.starting_balance === null) throw new Error("the season change's numbers are not known");
  const balance = settlement.starting_balance;
  const wages = Math.abs(steps[at].amount ?? 0);
  const missing = bids - steps[at].balance_after;
  return missing > 0 ? { balance, income: steps[at].balance_after + wages - balance, wages, bids, missing } : null;
}

/**
 * Is the team's debt over its division's limit? Same rule as the season change (economyEngine): active
 * loans, over and not at. Then the board stops it from buying, also with money in the bank.
 */
function isOverDebtLimit({ team, loans }: SeasonSwitchState): boolean {
  const limit = (DEBT_CEILING_BY_DIVISION as Record<number, number>)[team.division] ?? null;
  return limit !== null && loans.reduce((sum, loan) => sum + Number(loan.amount_remaining), 0) > limit;
}

/** Keys and numbers. The text lives in backendMessages (en/da/es/fr/nl). */
export function buildWageWarning(shortage: WageShortage, plannedAt: Date, overDebtLimit = false) {
  const { bids, missing } = shortage;
  const messageCode = bids === 0 ? "message" : missing > bids ? "messageWithBids" : "messageBidsOnly";
  return buildKeyedNotification({
    titleCode: "notif.seasonWageWarning.title",
    titleParams: { missing },
    messageCode: `notif.seasonWageWarning.${messageCode}${overDebtLimit ? "DebtLimit" : ""}`,
    messageParams: {
      ...shortage, interestRate: Math.round(NEGATIVE_BALANCE_INTEREST_RATE * 100),
      changeDate: copenhagenDateString(plannedAt), changeTime: String(formatCopenhagenDateTime(plannedAt)).slice(11),
    },
  });
}

async function loadLeadingBids(supabase: Db): Promise<Map<string, number>> {
  const rows: Array<{ current_bidder_id: string; current_price: number }> = await readAll(() => supabase.from("auctions")
    .select("id, current_bidder_id, current_price").in("status", ["active", "extended"]).not("current_bidder_id", "is", null));
  const bids = new Map<string, number>();
  for (const row of rows) bids.set(row.current_bidder_id, (bids.get(row.current_bidder_id) ?? 0) + Number(row.current_price));
  return bids;
}

/** Every team that is short right now, and the teams whose numbers could not be worked out. */
export async function findShortTeams(supabase: Db) {
  const [teams, bids] = await Promise.all([
    readAll<{ id: string }>(() => supabase.from("teams").select("id")
      .eq("is_ai", false).eq("is_bank", false).eq("is_frozen", false).eq("is_test_account", false)
      .is("parked_at", null).not("user_id", "is", null)),
    loadLeadingBids(supabase),
  ]);
  const short: Array<{ teamId: string; shortage: WageShortage; overDebtLimit: boolean }> = [];
  const errors: string[] = [];
  for (const { id } of teams) {
    try {
      const state = await loadSeasonSwitchState({ supabase, teamId: id });
      if (!state) continue; // the team was deleted in between
      const shortage = wageShortage(buildSeasonSwitchSettlement(state), bids.get(id) ?? 0);
      if (shortage) short.push({ teamId: id, shortage, overDebtLimit: isOverDebtLimit(state) });
    } catch (error) {
      // best-effort: one team's error does not stop the others; the caller reports every one of them.
      errors.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { teams: teams.length, short, errors };
}

let finishedRun: string | null = null;

/** One tick. `errors` are teams that got no answer; the run is repeated on the next tick. */
export async function runSeasonWageWarning({ supabase, now = new Date() }: { supabase: Db; now?: Date }) {
  const skipped = (reason: string) => ({ ran: false as const, reason });
  const hour = copenhagenHour(now);
  if (hour < REMINDER_FROM_HOUR || hour >= REMINDER_UNTIL_HOUR) return skipped("outside_hours");
  if (!(await isAuctionsCrossSeasonOn(supabase))) return skipped("switched_off");
  const { season, raw, lastStageAt } = await readTransitionContext(supabase);
  const date = assessPlannedTransition({ raw, lastStageAt, now });
  // The reminder (#7250) already raises the alarm about a missing or wrong date.
  if (!season || !date.ok || !date.plannedAt) return skipped("no_date");
  const run = warningRunAt({ plannedAt: date.plannedAt, now });
  if (!run) return skipped("not_due");
  if (run === finishedRun) return skipped("already_run");

  const { teams, short, errors } = await findShortTeams(supabase);
  let delivered = 0;
  for (const { teamId, shortage, overDebtLimit } of short) {
    const { title, message, metadata } = buildWageWarning(shortage, date.plannedAt, overDebtLimit);
    const { data, error } = await supabase.rpc("deliver_season_wage_warning_8875", {
      p_season_id: season.id, p_team_id: teamId, p_title: title, p_message: message, p_metadata: metadata,
    });
    if (error) errors.push(`${teamId}: ${error.message}`);
    else if (data === "switched_off") return { ran: true as const, teams, short: short.length, delivered, errors };
    else if (data === "delivered") delivered += 1;
  }
  if (errors.length === 0) finishedRun = run;
  return { ran: true as const, teams, short: short.length, delivered, errors };
}
