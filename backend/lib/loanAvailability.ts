// #4025 · Kan holdet selv tage et lån lige nu? Samme spærringer som POST /finance/loans,
// så GET ikke lover et beløb, der bliver afvist.
import { evaluateTeamLoanGate, buildLoanGateError } from "./loanEngine.js";
import { getMarketPauseState, isMarketBlocked } from "./marketPause.js";

export type LoanBlock = { code: string; params: Record<string, unknown> };

type LoanConfig = { loan_type?: string; max_principal?: number | null; max_fee?: number | null; max_total_debt?: number | null };

const PLAYER_LOAN_TYPES = new Set(["short", "long"]);

/** Årsagen til, at et nyt lån ville blive afvist, eller null. Rækkefølgen er rutens egen. */
export async function loadLoanBlock({ supabase, team, now }: {
  supabase: any;
  /** Uret for kontoens alder: ruten giver væguret, prøverne et fast ur (regel 16). */
  now: Date;
  team: { id: string; transfer_frozen?: boolean | null; debt_breach_streak?: number | null; emergency_loan_streak?: number | null };
}): Promise<LoanBlock | null> {
  const market = await getMarketPauseState(supabase);
  if (isMarketBlocked(market.level)) return { code: "error.loanMarketPaused", params: {} };
  if (team.transfer_frozen) return { code: frozenReason(team), params: {} };
  const gate = await evaluateTeamLoanGate(team.id, supabase, now);
  if (gate.allowed) return null;
  const { code, params } = buildLoanGateError(gate) as unknown as LoanBlock;
  return { code, params };
}

// Sæsonskiftet fryser af to grunde (economyEngine): gæld over loftet ved skiftet
// (debt_breach_streak), eller en saldo for lav til lønnen ved to skifter i træk
// (emergency_loan_streak tæller underskuddet, også når loftet forhindrer nødlånet).
// Begge ophæves først ved et senere skifte. Gælden står først, fordi manageren selv
// kan gøre noget ved den.
const EMERGENCY_LOAN_ESCALATION_STREAK = 2;
function frozenReason(team: { debt_breach_streak?: number | null; emergency_loan_streak?: number | null }): string {
  if ((team.debt_breach_streak ?? 0) >= 1) return "error.loanTeamFrozenDebt";
  if ((team.emergency_loan_streak ?? 0) >= EMERGENCY_LOAN_ESCALATION_STREAK) return "error.loanTeamFrozenEmergency";
  return "error.loanTeamFrozen";
}

/** Med en spærring er det højeste lån 0. Nødlån og nulstillingslån kan aldrig tages af spilleren. */
export function applyLoanBlock<C extends LoanConfig>(configs: C[], block: LoanBlock | null): C[] {
  return configs.map((config) => {
    const open = PLAYER_LOAN_TYPES.has(config.loan_type ?? "") && !block;
    return open ? config : { ...config, max_principal: 0, max_fee: 0, max_total_debt: null };
  });
}
