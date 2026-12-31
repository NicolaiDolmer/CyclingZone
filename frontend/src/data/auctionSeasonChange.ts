import { useQuery } from "@tanstack/react-query";
import { nextPauseCheckMs, parseAuctionSeasonChange, type AuctionSeasonChange } from "../lib/auctionSeasonChange.ts";
import type { RetirementStatus } from "../lib/retirementNotice.ts";
import { privateKey } from "./queryRuntime.ts";
import { apiRead, useDataScope } from "./useDataScope.ts";

/**
 * #8875: are the auctions paused while the season changes? One read shared by every place that
 * shows an auction. null = switch off, not read yet or the read failed: the page looks as always,
 * and the server still refuses a bid in the pause with the same words.
 */
export function useAuctionSeasonChange(): AuctionSeasonChange | null {
  const { runtime, scope, ready } = useDataScope();
  return useQuery<AuctionSeasonChange | null>({
    queryKey: privateKey(scope, "auctions:season-change"),
    enabled: ready,
    refetchInterval: (query) => nextPauseCheckMs(query.state.data ?? null, Date.now()),
    queryFn: apiRead(runtime, scope, "/api/auctions/window", parseAuctionSeasonChange),
  }, runtime.client).data ?? null;
}

/** #8875: for a rider who retires at the season change, the time his auction must end before. */
export function useRiderAuctionMustEndBefore(riderId: string, enabled: boolean): string | null {
  const { runtime, scope, ready } = useDataScope();
  return useQuery<string | null>({
    queryKey: privateKey(scope, "riders:auction-must-end-before", riderId),
    enabled: ready && enabled,
    queryFn: apiRead(runtime, scope, `/api/riders/${riderId}/retirement-status`,
      (body) => (body as RetirementStatus | null)?.auction_must_end_before ?? null),
  }, runtime.client).data ?? null;
}
