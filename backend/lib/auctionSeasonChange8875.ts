// #8875: auctions run across the season change (owner 22/12). The only exception is a rider
// who retires at the change. The database holds the pause and the settlement markers
// (database/2026-12-23-8875-auctions-across-season-change.sql); this module is the backend's
// side, behind the same switch: app_config auctions_cross_season_8875. Off = the old rules.
import { randomUUID } from "node:crypto";
import { contractOnAcquirePatch } from "./contractSeed.js";
import { type Db, isAuctionsCrossSeasonOn } from "./auctionSeasonLimit8875.ts";
import { readAll, readAllIn } from "./readAll.ts";

export * from "./auctionSeasonLimit8875.ts";

export const AUCTIONS_PAUSED_CODE = "auctions_paused_season_change";
export const SETTLEMENT_BUSY_CODE = "auction_settlement_busy";
/** The auction had ended when the run read its list, and has got more time since. */
export const AUCTION_END_MOVED_CODE = "auction_end_moved";
export const OPEN_STATUSES = ["active", "extended"];
const NO_SUCH_FUNCTION = new Set<string | undefined>(["PGRST202", "42883"]);
/** How long a server may believe that the switch is off before it asks again on a bid. */
const OFF_CACHE_MS = 30_000;

type DbError = { code?: string; message?: string } | null | undefined;

/**
 * Which of these riders are on an open auction the season change must leave alone: not released
 * for an expired contract, not paid salary, not sold by force. Off: none. Throws on a read error.
 */
export async function ridersOnCrossingAuctions(supabase: Db, riderIds: string[]): Promise<Set<string>> {
  if (riderIds.length === 0 || !(await isAuctionsCrossSeasonOn(supabase))) return new Set();
  return openAmong(supabase, riderIds);
}

async function openAmong(supabase: Db, riderIds: string[]): Promise<Set<string>> {
  const rows: Array<{ rider_id: string }> = await readAllIn([...new Set(riderIds)], "rider_id",
    () => supabase.from("auctions").select("id, rider_id").in("status", OPEN_STATUSES));
  return new Set(rows.map((row) => row.rider_id));
}

/** Set free, on an open auction, or no longer as the caller read him (sold, moved, extended). */
type ReleaseStatus = "released" | "on_auction" | "changed";
export interface CrossingRelease {
  isOnAuction: (riderId: string) => Promise<boolean>;
  release: (rider: { id: string; team_id: string }, seasonNumber: number) => Promise<{ status: ReleaseStatus | null; error: DbError }>;
}

/**
 * For the loop that releases riders one by one while managers trade: a rider who is set free during
 * an open auction costs the buyer money the seller never gets. `isOnAuction` asks again for each
 * rider, right before his turn. `release` is the check and the release in one step in the database,
 * so a new auction in the same moment is either seen or refused. Off: null, release as before.
 */
export async function crossingRelease(supabase: Db, riderIds: string[]): Promise<CrossingRelease | null> {
  if (riderIds.length === 0 || !(await isAuctionsCrossSeasonOn(supabase))) return null;
  const first = await openAmong(supabase, riderIds);
  return {
    isOnAuction: async (riderId) => first.has(riderId) || (await openAmong(supabase, [riderId])).has(riderId),
    release: async (rider, seasonNumber) => {
      const { data, error } = await supabase.rpc("release_expired_rider_8875", {
        p_rider_id: rider.id, p_team_id: rider.team_id, p_season_number: seasonNumber });
      if (!error && !["released", "on_auction", "changed"].includes(data)) throw new Error(`auctionSeasonChange8875: unknown release status: ${data}`);
      return { status: error ? null : data, error };
    },
  };
}

/** The rider was set free between the request's own check and the insert. The database refused the auction. */
export const isRiderLeftTeamError = (error: DbError): boolean => String(error?.message ?? "").includes("rider_left_team_8875");

/** Did the rider's contract run out before this season? */
const contractRanOut = (rider: any, seasonNumber: number): boolean =>
  rider?.contract_end_season != null && Number(rider.contract_end_season) < seasonNumber;

/**
 * Riders whose contract ran out at the change while they were on auction. The seller cannot extend
 * it: he pays no wages for them, and the winner gives a new contract. Off: none. Throws on a read error.
 */
export function expiredOnAuction(supabase: Db, riders: any[], seasonNumber: number): Promise<Set<string>> {
  return ridersOnCrossingAuctions(supabase, riders.filter((rider) => contractRanOut(rider, seasonNumber)).map((rider) => rider.id));
}

export const EXPIRED_ON_AUCTION_CODE = "rider_on_auction_contract_expired";
export const EXPIRED_ON_AUCTION_RESPONSE = {
  error: "The rider's contract ran out while the rider was on auction, so it can't be extended", errorCode: EXPIRED_ON_AUCTION_CODE,
};

/**
 * What open auctions change in the payroll of the season that starts (owner 22/12):
 * `notForSale`: riders on auction are not sold by force. `unpaid`: his contract ran out, so he has
 * no wages for the new season; without the auction he would have been released already.
 * `noEmergencyLoan`: a team that cannot pay the wages goes below zero instead.
 * Read once, before any money moves. Throws on a read error: wages are booked once per season.
 */
export async function loadAuctionPayrollRules(supabase: Db, seasonNumber: number): Promise<{
  noEmergencyLoan: boolean; notForSale: Set<string>; unpaid: Set<string>;
}> {
  if (!(await isAuctionsCrossSeasonOn(supabase))) return { noEmergencyLoan: false, notForSale: new Set(), unpaid: new Set() };
  const open = await readAll<{ rider_id: string }>(() => supabase.from("auctions").select("id, rider_id").in("status", OPEN_STATUSES));
  const notForSale = new Set(open.map((auction) => auction.rider_id));
  const riders = await readAllIn<{ id: string; contract_end_season: number | null }>([...notForSale], "id",
    () => supabase.from("riders").select("id, contract_end_season"));
  return { noEmergencyLoan: true, notForSale, unpaid: new Set(riders.filter((rider) => contractRanOut(rider, seasonNumber)).map((rider) => rider.id)) };
}

/**
 * The winner's contract. A contract that ran out while the rider was on auction is not taken over:
 * he gets a new one, as a free agent would. Every other contract is inherited as before.
 */
export function auctionContractPatch(rider: any, seasonNumber: number) {
  return contractOnAcquirePatch(contractRanOut(rider, seasonNumber) ? { ...rider, salary: null, contract_end_season: null } : rider, seasonNumber);
}

/**
 * May this winner pay although the balance is too small? Only for a lead the team held, at this
 * price, when the season change started: the salary at the change may have taken the money.
 */
export async function leadHeldThroughSeasonChange(supabase: Db, auctionId: string, teamId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("auction_lead_held_8875", { p_auction_id: auctionId, p_team_id: teamId });
  if (error && !NO_SUCH_FUNCTION.has(error.code)) throw new Error(`auctionSeasonChange8875: lead lookup failed: ${error.message}`);
  return data === true;
}

const RELEASE_SWEEP_MS = 10 * 60_000;
let lastReleaseSweep = Number.NEGATIVE_INFINITY;

/** Riders who were on auction when `fromSeason` ended, each with the teams that had put him up. */
async function sellersOverTheChange(supabase: Db, fromSeason: number): Promise<Map<string, Set<string>>> {
  const sellers = new Map<string, Set<string>>();
  const { data: from, error } = await supabase.from("seasons").select("id").eq("number", fromSeason).maybeSingle();
  if (error) throw new Error(`auctionSeasonChange8875: season lookup failed: ${error.message}`);
  if (!from) return sellers;
  const { data: pauses, error: pauseError } = await supabase.from("season_auction_pauses_8875")
    .select("started_at").eq("from_season_id", from.id).limit(1); // the primary key: one or none
  if (pauseError) throw new Error(`auctionSeasonChange8875: pause lookup failed: ${pauseError.message}`);
  const pause = pauses?.[0];
  if (!pause) return sellers;
  const rows: Array<{ rider_id: string; seller_team_id: string }> = await readAll(() => supabase.from("auctions")
    .select("id, rider_id, seller_team_id").not("seller_team_id", "is", null)
    .lt("created_at", pause.started_at).gte("calculated_end", pause.started_at));
  for (const row of rows) sellers.set(row.rider_id, (sellers.get(row.rider_id) ?? new Set()).add(row.seller_team_id));
  return sellers;
}

/**
 * A rider whose contract ran out at the change, and who was not sold, is free once his auction has
 * closed. The change's own release does it, one more time, but only for riders who were on auction
 * over the change and are still with the manager who put them up. Everyone else with an old contract
 * keeps his team until the next change, as today: a computer team's rider who moved up to the senior
 * squad, and a rider delivered to his buyer. It may run any number of times, and it still leaves
 * riders on open auctions alone. After every tick that closed something, and every ten minutes in
 * case a server died in between.
 */
export async function releaseExpiredAfterAuctions(
  supabase: Db, { closed, now = new Date(), release }: { closed: boolean; now?: Date; release?: (args: any) => Promise<any> },
) {
  if (!closed && now.getTime() - lastReleaseSweep < RELEASE_SWEEP_MS) return null;
  if (!(await isAuctionsCrossSeasonOn(supabase))) return null;
  // During the change the old season is still the active one, so this finds nobody then.
  const { data: season, error } = await supabase.from("seasons").select("number").eq("status", "active").maybeSingle();
  if (error) throw new Error(`auctionSeasonChange8875: active season lookup failed: ${error.message}`);
  if (!Number.isInteger(season?.number)) return null;
  const sellers = await sellersOverTheChange(supabase, season.number - 1);
  const engine = await import("./contractExpiryRelease.js");
  const stats = await (release ?? engine.releaseExpiredContractRiders)({
    supabase, seasonNumber: season.number - 1, now,
    fetchExpiredContractRiders: async (args: { supabase: Db; seasonNumber: number }) => sellers.size === 0 ? []
      : (await engine.defaultFetchExpiredContractRiders(args)).filter((rider) => !rider.team?.is_ai && sellers.get(rider.id)?.has(rider.team_id)),
  });
  lastReleaseSweep = now.getTime();
  return stats;
}

/** The database refused an auction, bid or autobid because the season is changing right now. */
export const isAuctionsPausedError = (error: DbError): boolean => String(error?.message ?? "").includes(AUCTIONS_PAUSED_CODE);

/** The neutral text every page already has in five languages; the code is older than this use of it. */
const SERVER_ERROR_BODY = Object.freeze({ error: "The server returned an error. Try again shortly", errorCode: "team_lookup_failed" });

export const AUCTIONS_PAUSED_RESPONSE = Object.freeze({
  status: 409,
  body: Object.freeze({
    error: "The season is changing. Bidding opens again when the new season is ready.",
    errorCode: AUCTIONS_PAUSED_CODE,
  }),
});

async function endsAfter(supabase: Db, auctionId: string, time: Date): Promise<boolean> {
  const { data, error } = await supabase.from("auctions").select("calculated_end").eq("id", auctionId).maybeSingle();
  if (error) throw new Error(`auctionSeasonChange8875: the auction's end could not be read: ${error.message}`);
  return data != null && new Date(data.calculated_end).getTime() > time.getTime();
}

/**
 * Settles one auction under a marker, so the season change never starts between its payments and
 * no auction is settled while the season changes. A settlement that throws keeps the marker: the
 * change waits until the next run has finished it.
 *
 * `endedBy` is for the run through the ended auctions: the time it read its list with. The season may
 * have opened since and given the auction more time, so its end is read again under the marker, where
 * the opening can no longer move it. Same time as the list, so the next run takes what this one leaves.
 * An admin who settles one auction may do it before its end, and passes no time.
 */
export async function settleOutsideSeasonChange<T>(
  supabase: Db, auctionId: string, settle: () => Promise<T>, { endedBy }: { endedBy?: Date } = {},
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
    if (endError) console.error("auctionSeasonChange8875: marker was not removed:", auctionId, endError.message);
  };
  try {
    const moved = endedBy ? await endsAfter(supabase, auctionId, endedBy) : false;
    const result = moved ? { ok: false as const, code: AUCTION_END_MOVED_CODE, auction_id: auctionId } : await settle();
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
 * changes, the player gets one fixed answer. If the marker cannot be written the bid is refused: the
 * change could start between its writes, and the leader it saves would not be the one who leads. With
 * the switch off nothing can pause, so the request goes on as always.
 */
export function outsideSeasonChange(supabase: Db, { clock = () => Date.now() }: { clock?: () => number } = {}) {
  let offUntil = 0;
  return async (_req: any, res: any, next: () => void) => {
    if (clock() < offUntil) return next();
    const token = randomUUID();
    const { data: state, error } = await supabase.rpc("begin_auction_write_8875", { p_token: token });
    if (error && !NO_SUCH_FUNCTION.has(error.code)) {
      console.error("auctionSeasonChange8875: bid marker failed:", error.message);
      const on = await isAuctionsCrossSeasonOn(supabase).catch(() => true);
      return on ? res.status(503).json(SERVER_ERROR_BODY) : next();
    }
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
