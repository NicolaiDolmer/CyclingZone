// #8875: what the pages need to know about auctions and the season change. Read only, and only for
// display: the refusals themselves live in the database and in auctionSeasonChange8875.ts.
// Everything is null while the switch auctions_cross_season_8875 is off, so the answers are as before.
import { isAuctionsCrossSeasonOn, seasonChangeLimit } from "./auctionSeasonChange8875.ts";
import { fetchSeasonTransitionBoundary } from "./seasonTransitionBoundary.js";

// The Supabase client is untyped in the backend (same convention as the rest of the core).
type Db = any;

export type AuctionSeasonState = { paused: boolean; change_at: string | null; season: number | null };

function readFailed(error: unknown): null {
  console.error("auctionSeasonState8875:", error instanceof Error ? error.message : error);
  return null;
}

/** Are the auctions paused right now, and when does the season change? A failed read is null. */
export async function auctionSeasonState(supabase: Db, now = new Date()): Promise<AuctionSeasonState | null> {
  try {
    if (!(await isAuctionsCrossSeasonOn(supabase))) return null;
    const [boundary, pause] = await Promise.all([
      fetchSeasonTransitionBoundary(supabase, { now }),
      supabase.from("season_auction_pauses_8875").select("from_season_id").is("ended_at", null).limit(1),
    ]);
    if (pause.error) throw new Error(pause.error.message);
    const from_season_id: string | undefined = pause.data[0]?.from_season_id;
    const state = { paused: Boolean(from_season_id), change_at: boundary?.toISOString() ?? null, season: null };
    if (!from_season_id) return state;
    const { data: from, error } = await supabase.from("seasons").select("number").eq("id", from_season_id).maybeSingle();
    if (error) throw new Error(error.message);
    return { ...state, season: Number.isInteger(from?.number) ? from.number + 1 : null };
  } catch (error) {
    return readFailed(error);
  }
}

/** The time this rider's auction must end before, because he retires at the change. null = no limit. */
export async function riderAuctionMustEndBefore(supabase: Db, riderId: string, now = new Date()): Promise<string | null> {
  try {
    if (!(await isAuctionsCrossSeasonOn(supabase))) return null;
    const boundary = await fetchSeasonTransitionBoundary(supabase, { now });
    if (!boundary) return null;
    return (await seasonChangeLimit(supabase, riderId)) === "rider_retires" ? boundary.toISOString() : null;
  } catch (error) {
    return readFailed(error);
  }
}
