// #9390: an auction with a winner can never fall (owner 16/12). The database
// holds the rules (database/2026-12-20-9390-auction-no-fall.sql); this module
// is the backend's side of them, behind the same switch: app_config
// auction_no_fall_9390. Off = nothing here runs.
export const AUCTION_NO_FALL_FLAG = "auction_no_fall_9390";
export const RIDER_ON_AUCTION_CODE = "rider_on_auction_9390";
export const FROZEN_START_CODE = "team_transfer_frozen_9390";

// The Supabase client is untyped in the backend (same convention as the rest of the core).
type Db = any;

export interface FinalizationClaim {
  claimed: boolean;
  status: string | null;
  reservation_squad?: string | null;
}

interface DbError {
  code?: string;
  message?: string;
}

export function isAuctionNoFallValueOn(value: unknown): boolean {
  return value === true || value === "on";
}

// Read fresh: the triggers read the same row on every write.
export async function isAuctionNoFall9390On(supabase: Db): Promise<boolean> {
  const { data, error } = await supabase.from("app_config")
    .select("value").eq("key", AUCTION_NO_FALL_FLAG).maybeSingle();
  if (error) throw new Error(`auctionNoFall9390: flag lookup failed: ${error.message}`);
  return isAuctionNoFallValueOn(data?.value);
}

/**
 * Locks the auction row (a bid in flight finishes first), freezes its end and
 * returns { claimed, status, reservation_squad }. A bid that gets the lock
 * afterwards is refused by the database.
 */
export async function claimAuctionFinalization9390(supabase: Db, auctionId: string): Promise<FinalizationClaim> {
  const { data, error } = await supabase.rpc("claim_auction_finalization_9390", { p_auction_id: auctionId });
  if (error) throw new Error(`auctionNoFall9390: claim failed: ${error.message}`);
  return data || { claimed: false, status: null, reservation_squad: null };
}

/** Pays waiting fixed expenses for the given teams. Never throws: the cron settles the rest. */
export async function settleDeferredCharges9390(
  supabase: Db,
  teamIds: ReadonlyArray<string | null | undefined>,
  { onError = () => {} }: { onError?: (failure: { teamId: string; error: DbError }) => void } = {},
): Promise<number> {
  let paid = 0;
  for (const teamId of [...new Set(teamIds.filter((id): id is string => Boolean(id)))]) {
    const { data, error } = await supabase.rpc("settle_deferred_charges_9390", { p_team_id: teamId });
    if (error) onError({ teamId, error });
    else paid += Number(data) || 0;
  }
  return paid;
}

export async function settleAllDeferredCharges9390(supabase: Db): Promise<number> {
  const { data, error } = await supabase.rpc("settle_all_deferred_charges_9390");
  if (error) throw new Error(`auctionNoFall9390: settle failed: ${error.message}`);
  return Number(data) || 0;
}

/** "rider_on_auction_9390" | "team_transfer_frozen_9390" | null. */
export function auctionNoFallCode(error: DbError | null | undefined): string | null {
  if (!error || error.code !== "P0001") return null;
  const msg = String(error.message || "");
  if (msg.includes(RIDER_ON_AUCTION_CODE)) return RIDER_ON_AUCTION_CODE;
  if (msg.includes(FROZEN_START_CODE)) return FROZEN_START_CODE;
  return null;
}
