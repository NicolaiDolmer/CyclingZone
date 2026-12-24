// #4025 · Kan holdet selv tage et lån lige nu? Samme spærringer som POST /finance/loans,
// så GET ikke lover et beløb, der bliver afvist.
import { evaluateTeamLoanGate, buildLoanGateError } from "./loanEngine.js";
import { isAuctionsCrossSeasonOn } from "./auctionSeasonLimit8875.ts";
import { getMarketPauseState, isMarketBlocked } from "./marketPause.js";

export type LoanBlock = { code: string; params: Record<string, unknown> };

type LoanConfig = { loan_type?: string; max_principal?: number | null; max_fee?: number | null; max_total_debt?: number | null };

const PLAYER_LOAN_TYPES = new Set(["short", "long"]);

/** Årsagen til, at et nyt lån ville blive afvist, eller null. Rækkefølgen er rutens egen. */
export async function loadLoanBlock({ supabase, team, now }: {
  supabase: any;
  /** Uret for kontoens alder: ruten giver væguret, prøverne et fast ur (regel 16). */
  now: Date;
  team: { id: string; transfer_frozen?: boolean | null; is_frozen?: boolean | null; debt_breach_streak?: number | null; emergency_loan_streak?: number | null };
}): Promise<LoanBlock | null> {
  const market = await getMarketPauseState(supabase);
  if (isMarketBlocked(market.level)) return { code: "error.loanMarketPaused", params: {} };
  if (team.transfer_frozen) {
    const code = frozenReason(team);
    // #8875: med kontakten tændt spærrer lønmangel aldrig et hold, så teksten nævner kun gælden.
    // Kontakten vælger kun ordlyden: kan den ikke læses, vises den fulde tekst, og lånesiden virker stadig.
    const debtOnly = code === "error.loanTeamFrozenDebt"
      && await isAuctionsCrossSeasonOn(supabase).catch(() => false); /* swallow-ok: vælger kun en tekst */
    return { code: debtOnly ? "error.loanTeamFrozenDebtOnly" : code, params: {} };
  }
  const gate = await evaluateTeamLoanGate(team.id, supabase, now);
  if (gate.allowed) return null;
  const { code, params } = buildLoanGateError(gate) as unknown as LoanBlock;
  return { code, params };
}

// Sæsonskiftet fryser af to grunde (economyEngine.processTeamSeasonPayroll):
// gæld over loftet uden skiftets bogførte lånerente (debt_breach_streak), eller
// lønmangel ved to skifter i træk (emergency_loan_streak tæller manglen, også når
// loftet forhindrer nødlånet; daglig løn eller ingen løn nulstiller den).
// Frysningen ophæves kun i gældsgrenen: gælden på eller under loftet ved skiftet,
// og ingen lønmangel ved både dette og forrige skifte. Gælden står først, fordi
// manageren selv kan gøre noget ved den.
const EMERGENCY_LOAN_ESCALATION_STREAK = 2;
function frozenReason(team: { is_frozen?: boolean | null; debt_breach_streak?: number | null; emergency_loan_streak?: number | null }): string {
  // #9670: et hold på pause fra en administrator må heller ikke handle, så det får aldrig teksten om køb og salg.
  if (team.is_frozen) return "error.loanTeamFrozen";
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
