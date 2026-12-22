// #8875: auctions run across the season change. While the season changes they are paused, and a
// rider who retires at the change can only be auctioned before it. Pure rules for the pages; the
// server decides and says so in GET /api/auctions/window and GET /api/riders/:id/retirement-status.
// Both fields are missing while the switch is off, and then every page looks as before.
import { GAME_TIMEZONE, utcToGameWallClock } from "./auctionEndTime.js";

const MINUTE = 60_000;

export interface AuctionSeasonChange {
  /** No bids, autobids or new auctions can be made right now. */
  paused: boolean;
  /** When the season changes, or null when that is not known. */
  changeAt: number | null;
  /** The season that opens, for the pause text. */
  season: number | null;
}

export function parseAuctionSeasonChange(body: unknown): AuctionSeasonChange | null {
  const raw = (body as { season_change?: unknown } | null)?.season_change as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object") return null;
  const changeAt = typeof raw.change_at === "string" ? Date.parse(raw.change_at) : Number.NaN;
  return {
    paused: raw.paused === true,
    changeAt: Number.isFinite(changeAt) ? changeAt : null,
    season: Number.isInteger(raw.season) ? raw.season as number : null,
  };
}

/** How long an open page waits before it asks again: often around the change, otherwise rarely. */
export function nextPauseCheckMs(change: AuctionSeasonChange | null, nowMs: number): number {
  if (change?.paused) return MINUTE / 6;
  if (!change || change.changeAt == null) return 30 * MINUTE;
  const untilChange = change.changeAt - nowMs;
  if (untilChange > 0) return Math.min(untilChange + 1000, 30 * MINUTE);
  return untilChange > -120 * MINUTE ? MINUTE / 2 : 30 * MINUTE;
}

export type RetireeAuctionLimit = {
  /** False: no auction can finish before the season changes, so there is nothing to start. */
  possible: boolean;
  /** The last end time the server accepts, in the game's own clock ("2026-12-26T16:59"). */
  latestEndWall: string;
  mustEndBefore: Date;
};

/**
 * A rider who retires at the change. null: the rule does not touch an auction started now,
 * because even the longest one is over before the change.
 */
export function retireeAuctionLimit(
  mustEndBefore: string | null | undefined, { minHours, maxHours = 48 }: { minHours: number; maxHours?: number }, now = new Date(),
): RetireeAuctionLimit | null {
  const nowMs = now.getTime();
  const end = mustEndBefore ? new Date(mustEndBefore) : null;
  if (!end || Number.isNaN(end.getTime()) || nowMs + maxHours * 60 * MINUTE < end.getTime()) return null;
  return {
    possible: nowMs + minHours * 60 * MINUTE < end.getTime(),
    latestEndWall: utcToGameWallClock(new Date(end.getTime() - MINUTE)),
    mustEndBefore: end,
  };
}

/** "26/12 17:00": the same words as the server's own refusal (seasonChangeLimitBody). */
export function gameBoundaryText(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: GAME_TIMEZONE, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date).replace(",", "");
}

/** Day and time in the game's own clock, for "before Saturday 17:00". */
export function gameDayAndTime(date: Date, language: string): { day: string; time: string } {
  const text = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(language.startsWith("da") ? "da-DK" : "en-GB", { timeZone: GAME_TIMEZONE, ...options }).format(date);
  return { day: text({ weekday: "long" }), time: text({ hour: "2-digit", minute: "2-digit", hour12: false }) };
}
