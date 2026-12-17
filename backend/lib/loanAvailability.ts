// #4025 · Kan holdet selv tage et lån lige nu? Samme spærringer som POST /finance/loans,
// så GET ikke lover et beløb, der bliver afvist.
import { evaluateTeamLoanGate, buildLoanGateError } from "./loanEngine.js";
import { getMarketPauseState, isMarketBlocked } from "./marketPause.js";

export type LoanBlock = { code: string; params: Record<string, unknown> };

type LoanConfig = { loan_type?: string; max_principal?: number | null; max_fee?: number | null; max_total_debt?: number | null };

const PLAYER_LOAN_TYPES = new Set(["short", "long"]);

/** Årsagen til, at et nyt lån ville blive afvist, eller null. Rækkefølgen er rutens egen. */
export async function loadLoanBlock({ supabase, team }: {
  supabase: any; team: { id: string; transfer_frozen?: boolean | null };
}): Promise<LoanBlock | null> {
  const market = await getMarketPauseState(supabase);
  if (isMarketBlocked(market.level)) return { code: "error.loanMarketPaused", params: {} };
  if (team.transfer_frozen) return { code: "error.loanTeamFrozen", params: {} };
  const gate = await evaluateTeamLoanGate(team.id, supabase);
  if (gate.allowed) return null;
  const { code, params } = buildLoanGateError(gate) as unknown as LoanBlock;
  return { code, params };
}

/** Med en spærring er det højeste lån 0. Nødlån og nulstillingslån kan aldrig tages af spilleren. */
export function applyLoanBlock<C extends LoanConfig>(configs: C[], block: LoanBlock | null): C[] {
  return configs.map((config) => {
    const open = PLAYER_LOAN_TYPES.has(config.loan_type ?? "") && !block;
    return open ? config : { ...config, max_principal: 0, max_fee: 0, max_total_debt: null };
  });
}
