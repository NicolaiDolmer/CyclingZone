import { useEffect, useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { supabase } from "../lib/supabase.ts";
import { fetchReservedBalance, resolveBalanceDisplay } from "../lib/availableBalance.js";
import { viewerKey, type DataRuntime, type DataScope } from "./queryRuntime.ts";
import type { AuctionRecovery } from "./auctionRealtime.ts";
import { MARKET_RESERVATION_RESOURCE as RESERVATION, queryKeys } from "./queryKeys.ts";
import { appRuntime, useDataScope } from "./useDataScope.ts";

/** Reads a live refresh must re-run beside the team, so available never pairs a new
 * balance with an old reservation (the dashboard used to read both in one module). */
export const MARKET_BALANCE_RESOURCES: ReadonlySet<string> = new Set([RESERVATION]);
// #8357: how long a surface may show a skeleton while the reservation loads. After this
// the raw balance is shown, so the number never stays hidden behind a slow read.
export const RESERVED_WAIT_MS = 4000;

export type MarketBalance = NonNullable<ReturnType<typeof resolveBalanceDisplay>>;

function reservationOptions(runtime: DataRuntime, scope: DataScope) {
  const teamId = scope.teamId;
  return {
    queryKey: queryKeys.market.reservation(scope),
    async queryFn({ signal }: { signal: AbortSignal }) {
      if (!teamId) throw new Error("Market balance has no team");
      const revision = await runtime.beforeRead(signal);
      const result = await fetchReservedBalance(supabase, teamId, signal);
      runtime.assertReadCurrent(scope, revision);
      return result;
    },
  };
}

export async function readFreshReservation(runtime: DataRuntime, scope: DataScope) {
  const options = reservationOptions(runtime, scope);
  await runtime.client.cancelQueries({ queryKey: options.queryKey, exact: true });
  runtime.assertCurrent(scope);
  await runtime.client.fetchQuery({ ...options, staleTime: 0 });
}

export function useAuctionRecovery(runtime: DataRuntime, scope: DataScope): AuctionRecovery {
  return useQuery<AuctionRecovery>({
    queryKey: queryKeys.market.auctionRecovery(scope),
    queryFn: skipToken,
  }, runtime.client).data ?? false;
}

/**
 * #8357: the one balance every surface shows (sidebar, dashboard, auctions). The raw
 * balance always comes from the shared team query, so two surfaces can never show two
 * different numbers. `fallbackBalance` is only used before the shared team has loaded.
 */
export function useMarketBalance(fallbackBalance?: number | null): MarketBalance | null {
  const { runtime, scope, team, ready, error: teamError, teamRefreshing } = useDataScope();
  const { queryKey: reservationKey, queryFn } = reservationOptions(runtime, scope);
  const reservation = useQuery({
    queryKey: reservationKey,
    queryFn,
    enabled: ready && Boolean(team?.id),
  }, runtime.client);
  const recovery = useAuctionRecovery(runtime, scope);
  const failed = reservation.isError;
  const waiting = reservation.data === undefined && !failed;
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!waiting) { setTimedOut(false); return undefined; }
    const timer = setTimeout(() => setTimedOut(true), RESERVED_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const balance = team?.balance ?? fallbackBalance ?? null;
  // Settlement can release a reservation before the team read confirms payment.
  // A bid or automatic-bid change invalidates the reservation; its cached amount is
  // old until the refetch lands, so it must not be shown as available meanwhile.
  const reservationUnconfirmed = reservation.isFetching
    && runtime.client.getQueryState(reservationKey)?.isInvalidated === true;
  const balanceUnconfirmed = !team || teamRefreshing || Boolean(teamError) || reservationUnconfirmed;
  if (typeof recovery === "object") return resolveBalanceDisplay(recovery.balance, recovery.reserved);
  return resolveBalanceDisplay(balance, reservation.data ?? null, { failed, timedOut, balanceUnconfirmed });
}

/**
 * #9181: whether the form of the balance is final. The raw balance is shown while the
 * leading bids are read, and it may still turn into "available" plus a locked line.
 */
export function useMarketBalanceSettled(shown: MarketBalance | null): boolean {
  const { runtime, scope } = useDataScope();
  // Reads along only. The real queryFn stays: the last rendered observer sets the query's options,
  // and without it the refetch after a bid fails and the menu shows the raw balance.
  const reservation = useQuery({ ...reservationOptions(runtime, scope), enabled: false }, runtime.client);
  if (!shown || shown.mode === "pending") return false;
  return shown.mode === "available" || reservation.data === 0 || reservation.isError;
}

export function refreshMarketBalance(): void {
  const runtime = appRuntime();
  const scope = runtime.scope();
  if (!scope.ready || scope.viewerId == null) return;
  // The player's own bid makes the held balance old, so show the reads it triggers instead.
  const recoveryKey = queryKeys.market.auctionRecovery(scope);
  if (runtime.client.getQueryData<AuctionRecovery>(recoveryKey)) runtime.client.setQueryData<AuctionRecovery>(recoveryKey, true);
  void runtime.client.invalidateQueries({ queryKey: viewerKey(scope, "team"), exact: true });
  void runtime.client.invalidateQueries({ queryKey: queryKeys.market.reservation(scope), exact: true });
}
