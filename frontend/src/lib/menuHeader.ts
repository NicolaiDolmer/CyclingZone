// #9181: menuens top (saldo, division, låste salg, Pro) kommer i flere svar. Indtil de er her,
// holder menuen pladsen fri i den form, toppen havde sidst for samme spiller, så menupunkterne
// ikke rykker under musen eller fingeren. Kun formen huskes, aldrig beløb.
import { useEffect, useState } from "react";
import { useMarketBalanceSettled, type MarketBalance } from "../data/marketBalance.ts";
import { useLockedSalesStatus } from "../components/finance/LockedSaleEscrows.tsx";
import { readMenuHeader, writeMenuHeader } from "./menuHeaderShape.ts";
import { useSubscription } from "./useSubscription";

export interface MenuHeaderInput {
  viewerId?: string;
  team: { id: string; division?: number | null } | null;
  balance: number | null;
  marketBalance: MarketBalance | null;
}

/** Det, toppen viser nu, og for hver linje om pladsen skal holdes fri. */
export function useMenuHeader({ viewerId, team, balance, marketBalance }: MenuHeaderInput) {
  const subscription = useSubscription(team?.id);
  const sales = useLockedSalesStatus(balance);
  // Læses én gang: formen må ikke skifte, mens menuen er på skærmen.
  const [shape] = useState(() => readMenuHeader(viewerId));

  const mode = useMarketBalanceSettled(marketBalance) && marketBalance?.mode !== "pending" ? marketBalance?.mode ?? null : null;
  const digits = mode === "available" ? String(Math.abs(Math.round(marketBalance?.value ?? 0))).length : null;
  const division = team ? team.division != null : null;
  const proKnown = Boolean(team) && !subscription.loading && !subscription.error;
  const pro = subscription.isFounder ? "founder" : subscription.isPro ? "pro" : null;
  const hasSales = sales.data.total > 0;
  useEffect(() => {
    if (!viewerId) return;
    writeMenuHeader(viewerId, {
      ...(mode && { mode }),
      ...(digits !== null && { digits }),
      ...(division !== null && { division }),
      ...(proKnown && { pro }),
      ...(sales.known && { sales: hasSales }),
    });
  }, [viewerId, mode, digits, division, proKnown, pro, sales.known, hasSales]);

  const reserve = Boolean(viewerId);
  return {
    pro,
    salesTotal: sales.data.total,
    /** Formen, saldoens linjer skal holde fri, eller null når saldoen er endelig. */
    reservedBalance: reserve && !mode ? shape.mode : null,
    reservedDigits: shape.digits,
    reservedDivision: reserve && division === null && shape.division,
    reservedSales: reserve && !sales.known && !hasSales && shape.sales,
    reservedPro: reserve && !proKnown && !pro ? shape.pro : null,
  };
}

export type MenuHeader = ReturnType<typeof useMenuHeader>;
