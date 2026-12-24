import { DataError, record, rows, type DataRecord } from "./apiQuery.ts";

// #9785: svaret fra GET /api/season-change. Serveren (backend/lib/seasonChangePage9785.ts) afgør, hvad der er
// sandt; her læses det kun. Mangler eller fejler et felt, er svaret en fejl, aldrig et gæt.

export type YouthSquad = "junior" | "u23";
export interface SeasonChangeStatus {
  started: boolean;
  changeAt: string;
  fromSeason: number;
  toSeason: number;
}
export type SeasonChangeTodo =
  | { key: "contracts"; count: number }
  | { key: "youth_riders"; squad: YouthSquad; riders: number; needed: number }
  | { key: "youth_train_only"; squad: YouthSquad }
  | { key: "wages"; missing: number; emergency_loan: boolean; with_bids: boolean };
export interface SeasonChangeTimeline {
  train_now: boolean;
  divisions: boolean;
  form_target: number | null;
  fatigue_reset: boolean;
  injuries_cleared: boolean;
  wages_paid: boolean;
  auctions_continue: boolean;
  midnight_training: boolean;
  /** YYYY-MM-DD */
  race_free_day: string | null;
  youth_groups_ready: boolean;
  first_race_at: string | null;
  first_junior_race_at: string | null;
}
export interface SeasonChangePage extends SeasonChangeStatus {
  /** null = holdets tal kunne ikke hentes; [] = der er intet at nå. */
  todo: SeasonChangeTodo[] | null;
  /** false = noget af holdets tal kunne ikke hentes, og listen kan mangle en linje. */
  todoComplete: boolean;
  timeline: SeasonChangeTimeline;
}

function flag(source: DataRecord, key: string): boolean {
  const value = source[key];
  if (typeof value !== "boolean") throw new DataError("invalid");
  return value;
}
function count(source: DataRecord, key: string): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new DataError("invalid");
  return value;
}
function time(source: DataRecord, key: string): string {
  const value = source[key];
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new DataError("invalid");
  return value;
}
const orNull = <T>(source: DataRecord, key: string, read: (source: DataRecord, key: string) => T): T | null =>
  source[key] === null ? null : read(source, key);
function squad(source: DataRecord): YouthSquad {
  if (source.squad !== "junior" && source.squad !== "u23") throw new DataError("invalid");
  return source.squad;
}

function parseTodo(source: DataRecord): SeasonChangeTodo | null {
  switch (source.key) {
    case "contracts": return { key: "contracts", count: count(source, "count") };
    case "youth_riders": return { key: "youth_riders", squad: squad(source), riders: count(source, "riders"), needed: count(source, "needed") };
    case "youth_train_only": return { key: "youth_train_only", squad: squad(source) };
    case "wages": return { key: "wages", missing: count(source, "missing"), emergency_loan: flag(source, "emergency_loan"), with_bids: flag(source, "with_bids") };
    // En nyere server kan have en linje, denne udgave ikke kender.
    default: return null;
  }
}

function parseTimeline(source: DataRecord): SeasonChangeTimeline {
  return {
    train_now: flag(source, "train_now"),
    divisions: flag(source, "divisions"),
    form_target: orNull(source, "form_target", count),
    fatigue_reset: flag(source, "fatigue_reset"),
    injuries_cleared: flag(source, "injuries_cleared"),
    wages_paid: flag(source, "wages_paid"),
    auctions_continue: flag(source, "auctions_continue"),
    midnight_training: flag(source, "midnight_training"),
    race_free_day: orNull(source, "race_free_day", time),
    youth_groups_ready: flag(source, "youth_groups_ready"),
    first_race_at: orNull(source, "first_race_at", time),
    first_junior_race_at: orNull(source, "first_junior_race_at", time),
  };
}

/** null = der er intet skifte at vise (eller kontakten er slukket). */
export function parseSeasonChangeStatus(value: unknown): SeasonChangeStatus | null {
  const source = record(value);
  if (!flag(source, "visible")) return null;
  return {
    started: flag(source, "started"),
    changeAt: time(source, "change_at"),
    fromSeason: count(source, "from_season"),
    toSeason: count(source, "to_season"),
  };
}

/** Kontakten er undefined, når den ikke kunne læses. Det er en fejl og ikke "slukket": så bliver det gamle svar
 * stående, og linjen forsvinder ikke midt i skiftet. */
export async function statusBehindFlag(
  flag: boolean | undefined, read: () => Promise<SeasonChangeStatus | null>,
): Promise<SeasonChangeStatus | null> {
  if (flag === undefined) throw new DataError("http");
  return flag ? read() : null;
}

export function parseSeasonChangePage(value: unknown): SeasonChangePage | null {
  const status = parseSeasonChangeStatus(value);
  if (!status) return null;
  const source = record(value);
  return {
    ...status,
    todo: source.todo === null ? null : rows(source.todo).map(parseTodo).filter((item) => item !== null),
    todoComplete: flag(source, "todo_complete"),
    timeline: parseTimeline(record(source.timeline)),
  };
}
