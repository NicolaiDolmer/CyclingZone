// #8875: what the season change waits for in the auctions. A file of its own because it needs the
// change's own code, which must stay out of the auction engine (the pages' type check follows that).
import { type Db, isAuctionsCrossSeasonOn, OPEN_STATUSES, retiringAmong } from "./auctionSeasonChange8875.ts";
import { readAll } from "./readAll.ts";

/**
 * What the season change still waits for in the auctions. Off: every open auction, as before.
 * On: auctions that should have closed before the change, riders who retire, and settlements
 * that have begun and not finished. All other auctions wait for the change instead.
 */
export async function countAuctionsBlockingSeasonChange({ supabase, seasonId }: { supabase: Db; seasonId: string }): Promise<number> {
  if (!(await isAuctionsCrossSeasonOn(supabase))) {
    const { count, error } = await supabase.from("auctions").select("id", { count: "exact", head: true }).in("status", OPEN_STATUSES);
    if (error) throw error;
    return count ?? 0;
  }
  const open: Array<{ id: string; rider_id: string; calculated_end: string }> = await readAll(() =>
    supabase.from("auctions").select("id, rider_id, calculated_end").in("status", OPEN_STATUSES));
  if (open.length === 0) return 0;
  const { data: season, error } = await supabase.from("seasons").select("number").eq("id", seasonId).maybeSingle();
  if (error || !Number.isInteger(season?.number)) throw new Error(`auctionSeasonChange8875: season lookup failed: ${error?.message ?? "not found"}`);
  const { readPlannedCutoverAt } = await import("./seasonCutoverStart9435.js");
  const [changeAt, retiring, marks] = await Promise.all([
    readPlannedCutoverAt(supabase),
    retiringAmong(supabase, open.map((auction) => auction.rider_id), season.number + 1),
    readAll<{ auction_id: string }>(() => supabase.from("auction_settlement_marks_8875").select("auction_id"), { key: "auction_id" }),
  ]);
  const settling = new Set(marks.map((mark) => mark.auction_id));
  return open.filter((auction) => settling.has(auction.id) || retiring.has(auction.rider_id)
    || !changeAt || Date.parse(auction.calculated_end) < changeAt.getTime()).length;
}
