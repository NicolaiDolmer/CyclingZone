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
  team: { id: string; transfer_frozen?: boolean | null; is_frozen?: boolean | null; debt_breach_streak?: number | null };
}): Promise<LoanBlock | null> {
  const market = await getMarketPauseState(supabase);
  if (isMarketBlocked(market.level)) return { code: "error.loanMarketPaused", params: {} };
  if (team.transfer_frozen) return { code: frozenReason(team), params: {} };
  const gate = await evaluateTeamLoanGate(team.id, supabase, now);
  if (gate.allowed) return null;
  const { code, params } = buildLoanGateError(gate) as unknown as LoanBlock;
  return { code, params };
}

// Sæsonskiftet lukker kun for nye lån af én grund (economyEngine.processTeamSeasonPayroll):
// gæld over loftet, uden skiftets bogførte lånerente. Udækket løn spærrer aldrig et hold (#9670).
// Det ophæves ved et skifte, hvor gælden er på eller under loftet.
function frozenReason(team: { is_frozen?: boolean | null; debt_breach_streak?: number | null }): string {
  // #9670: et hold på pause fra en administrator må heller ikke handle, så det får aldrig teksten om køb og salg.
  if (team.is_frozen) return "error.loanTeamFrozen";
  if ((team.debt_breach_streak ?? 0) >= 1) return "error.loanTeamFrozenDebt";
  return "error.loanTeamFrozen";
}

/** Med en spærring er det højeste lån 0. Nulstillingslån og gamle nødlån kan aldrig tages af spilleren. */
export function applyLoanBlock<C extends LoanConfig>(configs: C[], block: LoanBlock | null): C[] {
  return configs.map((config) => {
    const open = PLAYER_LOAN_TYPES.has(config.loan_type ?? "") && !block;
    return open ? config : { ...config, max_principal: 0, max_fee: 0, max_total_debt: null };
  });
}
