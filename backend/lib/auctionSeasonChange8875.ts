// #8875: auctions run across the season change (owner 22/12). The only exception is a rider
// who retires at the change. The database holds the pause and the settlement markers
// (database/2026-12-23-8875-auctions-across-season-change.sql); this module is the backend's
// side, behind the same switch: app_config auctions_cross_season_8875. Off = the old rules.
import { randomUUID } from "node:crypto";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";

export const AUCTIONS_CROSS_SEASON_FLAG = "auctions_cross_season_8875";
export const AUCTIONS_PAUSED_CODE = "auctions_paused_season_change";
export const SETTLEMENT_BUSY_CODE = "auction_settlement_busy";
const OPEN_STATUSES = ["active", "extended"];
const NO_SUCH_FUNCTION = new Set<string | undefined>(["PGRST202", "42883"]);
/** How long a server may believe that the switch is off before it asks again on a bid. */
const OFF_CACHE_MS = 30_000;

// The Supabase client is untyped in the backend (same convention as the rest of the core).
type Db = any;
type DbError = { code?: string; message?: string } | null | undefined;

/** Throws on a read error; every caller has its own safe answer to that. */
export async function isAuctionsCrossSeasonOn(supabase: Db): Promise<boolean> {
  const { data, error } = await supabase.from("app_config")
    .select("value").eq("key", AUCTIONS_CROSS_SEASON_FLAG).maybeSingle();
  if (error) throw new Error(`auctionSeasonChange8875: flag lookup failed: ${error.message}`);
  return data?.value === true || data?.value === "on";
}

/** Which of these riders the engine retires when `seasonNumber` starts. The engine's own rule. */
async function retiringAmong(supabase: Db, riderIds: string[], seasonNumber: number): Promise<Set<string>> {
  if (riderIds.length === 0) return new Set();
  // Dynamic: keeps the season engine out of the auction code's static graph (and the frontend's type check).
  const [{ SEASON_RIDER_COLUMNS, willRetireAtSeasonStart }, { RETIREMENT_NOTICE_COLUMNS }] = await Promise.all([
    import("./riderProgressionEngine.js"), import("./retirementNotice.js"),
  ]);
  const riders: any[] = await fetchAllRowsChunkedIn([...new Set(riderIds)], (chunk: string[]) => supabase.from("riders")
    .select(`${SEASON_RIDER_COLUMNS}, ${RETIREMENT_NOTICE_COLUMNS}`).in("id", chunk).order("id"));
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
  const open: Array<{ id: string; rider_id: string; calculated_end: string }> = await fetchAllRows(() =>
    supabase.from("auctions").select("id, rider_id, calculated_end").in("status", OPEN_STATUSES).order("id"));
  if (open.length === 0) return 0;
  const { data: season, error } = await supabase.from("seasons").select("number").eq("id", seasonId).maybeSingle();
  if (error || !Number.isInteger(season?.number)) throw new Error(`auctionSeasonChange8875: season lookup failed: ${error?.message ?? "not found"}`);
  const { readPlannedCutoverAt } = await import("./seasonCutoverStart9435.js");
  const [changeAt, retiring, marks] = await Promise.all([
    readPlannedCutoverAt(supabase),
    retiringAmong(supabase, open.map((auction) => auction.rider_id), season.number + 1),
    fetchAllRows(() => supabase.from("auction_settlement_marks_8875").select("auction_id").order("auction_id")),
  ]);
  const settling = new Set(marks.map((mark: { auction_id: string }) => mark.auction_id));
  return open.filter((auction) => settling.has(auction.id) || retiring.has(auction.rider_id)
    || !changeAt || Date.parse(auction.calculated_end) < changeAt.getTime()).length;
}

/** The database refused an auction, bid or autobid because the season is changing right now. */
export const isAuctionsPausedError = (error: DbError): boolean => String(error?.message ?? "").includes(AUCTIONS_PAUSED_CODE);

export const AUCTIONS_PAUSED_RESPONSE = Object.freeze({
  status: 409,
  body: Object.freeze({
    error: "The season is changing. Bidding opens again when the new season is ready.",
    errorCode: AUCTIONS_PAUSED_CODE,
  }),
});

/**
 * Settles one auction under a marker, so the season change never starts between its payments and
 * no auction is settled while the season changes. A settlement that throws keeps the marker: the
 * change waits until the next run has finished it.
 */
export async function settleOutsideSeasonChange<T>(
  supabase: Db, auctionId: string, settle: () => Promise<T>,
): Promise<T | { ok: false; code: string; auction_id: string }> {
  const token = randomUUID();
  const { data: state, error } = await supabase.rpc("begin_auction_settlement_8875", { p_auction_id: auctionId, p_token: token });
  // Before the migration there is no pause and no marker: settle as always.
  if (error && !NO_SUCH_FUNCTION.has(error.code)) throw new Error(`auctionSeasonChange8875: settlement could not begin: ${error.message}`);
  if (state === "paused") return { ok: false, code: AUCTIONS_PAUSED_CODE, auction_id: auctionId };
  if (state === "busy") return { ok: false, code: SETTLEMENT_BUSY_CODE, auction_id: auctionId };
  if (state !== "claimed") return settle();
  const end = async (failed: boolean) => {
    const { error: endError } = await supabase.rpc("end_auction_settlement_8875", { p_auction_id: auctionId, p_token: token, p_failed: failed });
    // The marker runs out by itself, and a closed auction never holds the change back.
    if (endError) console.error(`auctionSeasonChange8875: marker for ${auctionId} was not removed:`, endError.message);
  };
  try {
    const result = await settle();
    await end(false);
    return result;
  } catch (settleError) {
    await end(true);
    throw settleError;
  }
}

/**
 * Express middleware for the routes that write bids, autobids and auctions. A bid is several
 * writes; the marker keeps the season change from starting between them. While the season
 * changes, the player gets one fixed answer. If the marker cannot be written the request goes on:
 * the database still refuses every write in the pause.
 */
export function outsideSeasonChange(supabase: Db, { clock = () => Date.now() }: { clock?: () => number } = {}) {
  let offUntil = 0;
  return async (_req: any, res: any, next: () => void) => {
    if (clock() < offUntil) return next();
    const token = randomUUID();
    const { data: state, error } = await supabase.rpc("begin_auction_write_8875", { p_token: token });
    if (error && !NO_SUCH_FUNCTION.has(error.code)) console.error("auctionSeasonChange8875: bid marker failed:", error.message);
    if (state === "paused") return res.status(AUCTIONS_PAUSED_RESPONSE.status).json(AUCTIONS_PAUSED_RESPONSE.body);
    if (state === "open") {
      res.once("finish", async () => {
        const { error: endError } = await supabase.rpc("end_auction_write_8875", { p_token: token });
        if (endError) console.error("auctionSeasonChange8875: bid marker was not removed:", endError.message);
      });
    } else if (state === "off" || NO_SUCH_FUNCTION.has(error?.code)) {
      offUntil = clock() + OFF_CACHE_MS;
    }
    return next();
  };
}
