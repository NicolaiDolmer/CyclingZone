// #8875: must this rider's auction end before the season change? The question a bid asks, apart from
// auctionSeasonChange8875.ts, because auctionEngine.js imports it and the frontend's type check follows
// auctionEngine.js. So nothing here may import the season engine, express or the Supabase package.
import { readAllIn } from "./readAll.ts";
import { RETIREMENT_NOTICE_COLUMNS } from "./retirementNotice.js";
import { SEASON_RIDER_COLUMNS, willRetireAtSeasonStart } from "./seasonStartRetirement.ts";

export const AUCTIONS_CROSS_SEASON_FLAG = "auctions_cross_season_8875";

// The Supabase client is untyped in the backend (same convention as the rest of the core).
export type Db = any;

/** Throws on a read error; every caller has its own safe answer to that. */
export async function isAuctionsCrossSeasonOn(supabase: Db): Promise<boolean> {
  const { data, error } = await supabase.from("app_config")
    .select("value").eq("key", AUCTIONS_CROSS_SEASON_FLAG).maybeSingle();
  if (error) throw new Error(`auctionSeasonChange8875: flag lookup failed: ${error.message}`);
  return data?.value === true || data?.value === "on";
}

/** Which of these riders the engine retires when `seasonNumber` starts. The engine's own rule. */
export async function retiringAmong(supabase: Db, riderIds: string[], seasonNumber: number): Promise<Set<string>> {
  if (riderIds.length === 0) return new Set();
  const riders: any[] = await readAllIn([...new Set(riderIds)], "id", () => supabase.from("riders")
    .select(`${SEASON_RIDER_COLUMNS}, ${RETIREMENT_NOTICE_COLUMNS}`));
  const found = new Set(riders.map((rider) => rider.id));
  const missing = riderIds.filter((id) => !found.has(id));
  if (missing.length > 0) throw new Error(`auctionSeasonChange8875: riders not found: ${missing.length}`);
  return new Set(riders.filter((rider) => willRetireAtSeasonStart(rider, seasonNumber)).map((rider) => rider.id));
}

/** "rider_retires": the rider retires at the change. "season_change": the old rule, for everyone. */
export type SeasonChangeLimit = "rider_retires" | "season_change" | null;

/**
 * Why must this rider's auction end before the season change? null = it may cross. Ask only when
 * the end would cross. With the switch off, or when the answer cannot be read, the old rule holds.
 */
export async function seasonChangeLimit(supabase: Db, riderId: string): Promise<SeasonChangeLimit> {
  try {
    if (!(await isAuctionsCrossSeasonOn(supabase))) return "season_change";
    const { data: season, error } = await supabase.from("seasons").select("number").eq("status", "active").maybeSingle();
    if (error || !Number.isInteger(season?.number)) throw new Error(error?.message ?? "no active season");
    return (await retiringAmong(supabase, [riderId], season.number + 1)).has(riderId) ? "rider_retires" : null;
  } catch (error) {
    console.error("auctionSeasonChange8875: the rider's auction may not cross the change:", error instanceof Error ? error.message : error);
    return "season_change";
  }
}

/** The 400 body for an end that is too late. `boundaryText` is locale-neutral ("26/12 17:00"). */
export function seasonChangeLimitBody(limit: Exclude<SeasonChangeLimit, null>, boundaryText: string) {
  return limit === "rider_retires"
    ? { error: `The rider retires at the season change, so the auction must end before ${boundaryText}`,
      errorCode: "auction_rider_retires_at_season_change", errorParams: { boundaryAt: boundaryText } }
    : { error: `Auctions can't end after the season change (${boundaryText})`,
      errorCode: "auction_end_crosses_season_transition", errorParams: { boundaryAt: boundaryText } };
}
