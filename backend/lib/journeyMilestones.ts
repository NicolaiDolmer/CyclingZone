// #9081 · server-milepaele i kerne-rejsen, som klienten ikke kan maale sikkert:
//   • `first_auction_won`  = foerste auktion med status 'completed', hvor
//     current_bidder_id er brugerens menneskehold (tidspunkt = actual_end).
//   • `first_lineup_set`   = foerste vellykkede manuelle gem af en udtagelse
//     (PUT /races/:id/selection eller bulk), registreret i selve gemmet
//     (recordFirstLineupSet, tidspunkt = gemmets tidspunkt).
//
// Hvorfor server-side: auktionen afgoeres af cron, mens manageren ofte er offline,
// og en udtagelse gemmes af API'et uden en entydig klient-handling. En klient-event
// ville tabe netop de spillere, tragten skal maale, og en adblocker kan skjule den.
//
// Hvorfor udtagelsen IKKE afledes af race_entries (Codex P2 paa #9273): raekkerne er
// foranderlige. replace_race_selection sletter og genindsaetter ved hvert gem, og
// "Ryd" sletter dem. En sweep ville se den tidligste OVERLEVENDE udtagelse, ikke den
// foerste, og helt tabe en udtagelse der ryddes foer naeste tick. Auktioner er
// derimod uforanderlige efter 'completed', saa de kan sweepes.
//
// Kontrakt (samme som first_race_with_own_squad i posthogServer.ts):
//   • Postgres er sandheden og de-dup'en: én user_milestones-raekke pr. bruger og
//     milepael (PRIMARY KEY (user_id, milestone)). Insert er ON CONFLICT DO NOTHING
//     og returnerer kun de raekker, dette kald skrev, saa PostHog faar én kopi.
//   • ALDRIG i player_events (retention-RPC'erne taeller dem som aktivitet).
//   • Kun brugere oprettet inden for CANDIDATE_WINDOW_DAYS (30 = tragtens
//     konverteringsvindue). Ingen backfill af veteraner: de er ikke i tragten, og
//     faste opslag pr. tick holder sweepen billig (indeks paa current_bidder_id).
//   • PostHog faar det rigtige tidspunkt (actual_end / gemmets tid), ikke sweepens.
//   • Aktiv afvisning (consent_preferences.analytics === false) sendes aldrig.
//     ConsentProvider skubber altid en nyere lokal afvisning til DB (consentSync.ts),
//     saa serveren ikke sender noget, klienten ikke selv ville sende.
//   • Interne brugere (admin, som klientens isInternalPosthogUser) sendes aldrig;
//     testhold er ude via isHumanTeam.
//   • At-most-once: raekken skrives FOER PostHog-kaldet. Fejler kaldet, sendes
//     milepaelen ikke igen (samme kontrakt som first_race_with_own_squad).
//   • Kaster aldrig: fejl rapporteres til Sentry og sweepen returnerer en optaelling.

import { captureException } from "./sentry.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import {
  USER_MILESTONES_TABLE,
  captureServerEvent,
  getPosthogProjectKey,
  hasDeclinedAnalytics,
  isHumanTeam,
  isInternalServerUser,
  type FetchLike,
} from "./posthogServer.ts";

export const FIRST_AUCTION_WON_EVENT = "first_auction_won";
export const FIRST_LINEUP_SET_EVENT = "first_lineup_set";
export const JOURNEY_MILESTONES = [FIRST_AUCTION_WON_EVENT, FIRST_LINEUP_SET_EVENT] as const;
export type JourneyMilestone = (typeof JOURNEY_MILESTONES)[number];
/** Kun milepaele med uforanderlig kilde sweepes; first_lineup_set skrives i gemmet. */
export const SWEEP_MILESTONES = [FIRST_AUCTION_WON_EVENT] as const;

export const CANDIDATE_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205"]);

type PgError = { message?: string; code?: string } | null | undefined;
type Result<T> = { data: T | null; error: PgError };
type Supabase = { from: (table: string) => any };
type ErrorReporter = (err: unknown, context: Record<string, unknown>) => void;

type UserRow = { id: string; created_at?: string | null; consent_preferences?: unknown; role?: string | null };
type TeamRow = { id: string; user_id: string | null; is_ai?: boolean | null; is_bank?: boolean | null; is_test_account?: boolean | null };
type AuctionRow = { id: string; current_bidder_id: string; actual_end: string | null; current_price?: number | null; is_youth?: boolean | null };

export type MilestoneHit = {
  userId: string;
  teamId: string;
  milestone: JourneyMilestone;
  occurredAt: string;
  data: Record<string, unknown>;
};

function isMissingTable(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && MISSING_TABLE_CODES.has(code);
}

function timeOf(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : NaN;
}

function daysSince(createdAt: string | null | undefined, occurredMs: number): number | null {
  const created = timeOf(createdAt);
  return Number.isFinite(created) ? Math.max(0, Math.floor((occurredMs - created) / DAY_MS)) : null;
}

/** Tidligste raekke pr. noegle (ugyldige tidspunkter springes over; lige tider: laveste id). */
export function earliestBy<T>(rows: T[], keyOf: (row: T) => string, timeOfRow: (row: T) => string | null | undefined, idOf: (row: T) => string): Map<string, T> {
  const best = new Map<string, T>();
  for (const row of rows) {
    const t = timeOf(timeOfRow(row));
    if (!Number.isFinite(t)) continue;
    const key = keyOf(row);
    const current = best.get(key);
    if (!current) {
      best.set(key, row);
      continue;
    }
    const ct = timeOf(timeOfRow(current));
    if (t < ct || (t === ct && idOf(row) < idOf(current))) best.set(key, row);
  }
  return best;
}

/**
 * Ren udvaelgelse: hvilke milepaele er naaet, men endnu ikke skrevet? Én bruger
 * med flere hold faar den tidligste haendelse paa tvaers af holdene.
 */
export function selectJourneyHits({
  teams,
  existing,
  auctions,
  usersById,
  now,
}: {
  teams: TeamRow[];
  existing: Array<{ user_id: string; milestone: string }>;
  auctions: AuctionRow[];
  usersById: Map<string, UserRow>;
  now: Date;
}): MilestoneHit[] {
  const done = new Set(existing.map((r) => `${r.user_id}|${r.milestone}`));
  const userByTeam = new Map<string, string>();
  for (const team of teams) if (isHumanTeam(team)) userByTeam.set(String(team.id), String(team.user_id));

  const daysSinceSignup = (userId: string, occurredMs: number) => daysSince(usersById.get(userId)?.created_at, occurredMs);

  const hits: MilestoneHit[] = [];
  const firstWin = earliestBy(
    auctions.filter((a) => userByTeam.has(String(a.current_bidder_id))),
    (a) => userByTeam.get(String(a.current_bidder_id)) as string,
    (a) => a.actual_end,
    (a) => String(a.id),
  );
  for (const [userId, a] of firstWin) {
    if (done.has(`${userId}|${FIRST_AUCTION_WON_EVENT}`)) continue;
    const occurredMs = timeOf(a.actual_end);
    if (occurredMs > now.getTime()) continue;
    hits.push({
      userId,
      teamId: String(a.current_bidder_id),
      milestone: FIRST_AUCTION_WON_EVENT,
      occurredAt: new Date(occurredMs).toISOString(),
      data: {
        auction_id: a.id,
        price: a.current_price ?? null,
        is_youth: a.is_youth === true,
        days_since_signup: daysSinceSignup(userId, occurredMs),
        source: "server",
      },
    });
  }

  return hits.sort((a, b) => (a.userId + a.milestone).localeCompare(b.userId + b.milestone));
}

export type JourneySweepArgs = {
  supabase: Supabase;
  now?: Date;
  apiKey?: string | null;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  reportError?: ErrorReporter;
};

export type JourneySweepResult = { candidates: number; recorded: number; sent: number; skipped?: string };

/** Én sweep: find nye milepaele for nye brugere, skriv dem, send kopien. Kaster aldrig. */
export async function runJourneyMilestoneSweep(args: JourneySweepArgs): Promise<JourneySweepResult> {
  const reportError: ErrorReporter = args.reportError ?? captureException;
  const report = (err: unknown, stage: string) => {
    try {
      reportError(err, { tags: { cron: "journey-milestones", stage } });
    } catch {
      // best-effort: fejl-rapporteringen maa heller ikke kaste.
    }
  };

  try {
    const { supabase } = args;
    const now = args.now ?? new Date();
    const since = new Date(now.getTime() - CANDIDATE_WINDOW_DAYS * DAY_MS).toISOString();

    // Alle opslag pagineres (PostgREST stopper tavst ved 1000 raekker, #3331) og
    // har en stabil .order(), saa offset-sider ikke springer raekker over.
    const users = (await fetchAllRows(() =>
      supabase.from("users").select("id, created_at, consent_preferences, role").gte("created_at", since).order("id"),
    )) as UserRow[];
    if (!users.length) return { candidates: 0, recorded: 0, sent: 0, skipped: "no_new_users" };
    const usersById = new Map(users.map((u) => [String(u.id), u]));
    const userIds = [...usersById.keys()].sort();

    const existing = (await fetchAllRowsChunkedIn(userIds, (ids: string[]) =>
      supabase
        .from(USER_MILESTONES_TABLE)
        .select("user_id, milestone")
        .in("user_id", ids)
        .in("milestone", [...SWEEP_MILESTONES])
        .order("user_id")
        .order("milestone"),
    )) as Array<{ user_id: string; milestone: string }>;
    const doneCount = new Map<string, number>();
    for (const r of existing) doneCount.set(String(r.user_id), (doneCount.get(String(r.user_id)) ?? 0) + 1);
    const pendingUserIds = userIds.filter((id) => (doneCount.get(id) ?? 0) < SWEEP_MILESTONES.length);
    if (!pendingUserIds.length) return { candidates: 0, recorded: 0, sent: 0, skipped: "already_recorded" };

    const teams = ((await fetchAllRowsChunkedIn(pendingUserIds, (ids: string[]) =>
      supabase.from("teams").select("id, user_id, is_ai, is_bank, is_test_account").in("user_id", ids).order("id"),
    )) as TeamRow[]).filter(isHumanTeam);
    const teamIds = teams.map((t) => String(t.id)).sort();
    if (!teamIds.length) return { candidates: 0, recorded: 0, sent: 0, skipped: "no_human_teams" };

    const auctions = (await fetchAllRowsChunkedIn(teamIds, (ids: string[]) =>
      supabase
        .from("auctions")
        .select("id, current_bidder_id, actual_end, current_price, is_youth")
        .in("current_bidder_id", ids)
        .eq("status", "completed")
        .order("id"),
    )) as AuctionRow[];

    const hits = selectJourneyHits({ teams, existing, auctions, usersById, now });
    if (!hits.length) return { candidates: 0, recorded: 0, sent: 0 };
    return await recordAndSend({ supabase, hits, usersById, args, report });
  } catch (err) {
    if (isMissingTable(err)) return { candidates: 0, recorded: 0, sent: 0, skipped: "table_missing" };
    report(err, "sweep");
    return { candidates: 0, recorded: 0, sent: 0, skipped: "error" };
  }
}

/** Faelles: skriv raekkerne (de-dup i Postgres), send kun de nyskrevne. Kaster videre. */
async function recordAndSend({
  supabase,
  hits,
  usersById,
  args,
  report,
}: {
  supabase: Supabase;
  hits: MilestoneHit[];
  usersById: Map<string, UserRow>;
  args: { apiKey?: string | null; fetchImpl?: FetchLike; timeoutMs?: number };
  report: (err: unknown, stage: string) => void;
}): Promise<JourneySweepResult> {
    const rows = hits.map((h) => ({ user_id: h.userId, milestone: h.milestone, team_id: h.teamId, data: { ...h.data, occurred_at: h.occurredAt } }));
    const { data: written, error: insertError } = (await supabase
      .from(USER_MILESTONES_TABLE)
      .upsert(rows, { onConflict: "user_id,milestone", ignoreDuplicates: true })
      .select("user_id, milestone")) as Result<Array<{ user_id: string; milestone: string }>>;
    if (insertError) {
      if (isMissingTable(insertError)) return { candidates: hits.length, recorded: 0, sent: 0, skipped: "table_missing" };
      report(new Error(`${USER_MILESTONES_TABLE} journey insert failed: ${insertError.message ?? "unknown error"}`), "insert");
      return { candidates: hits.length, recorded: 0, sent: 0, skipped: "insert_failed" };
    }
    const writtenKeys = new Set((written ?? []).map((r) => `${r.user_id}|${r.milestone}`));
    const recorded = hits.filter((h) => writtenKeys.has(`${h.userId}|${h.milestone}`));
    if (!recorded.length) return { candidates: hits.length, recorded: 0, sent: 0, skipped: "already_recorded" };

    const apiKey = args.apiKey === undefined ? getPosthogProjectKey() : args.apiKey;
    if (!apiKey) return { candidates: hits.length, recorded: recorded.length, sent: 0, skipped: "no_posthog_key" };

    const eligible = recorded.filter((h) => {
      const user = usersById.get(h.userId);
      return !hasDeclinedAnalytics(user?.consent_preferences) && !isInternalServerUser(user);
    });
    const outcomes = await Promise.all(
      eligible.map((h) =>
        captureServerEvent(
          { event: h.milestone, distinctId: h.userId, timestamp: h.occurredAt, properties: { ...h.data, team_id: h.teamId } },
          {
            apiKey,
            fetchImpl: args.fetchImpl,
            timeoutMs: args.timeoutMs,
            onError: (err) => console.warn(`  ⚠️  PostHog ${h.milestone} capture failed: ${(err as Error)?.message ?? err}`),
          },
        ),
      ),
    );
    return { candidates: hits.length, recorded: recorded.length, sent: outcomes.filter(Boolean).length };
}

export type LineupArgs = {
  supabase: Supabase;
  userId: string;
  team: TeamRow | null | undefined;
  raceId: string;
  now?: Date;
  apiKey?: string | null;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  reportError?: ErrorReporter;
};

/**
 * `first_lineup_set` i selve gemmet: kaldes efter en vellykket manuel udtagelse.
 * Samme kontrakt som sweepen (vindue, menneskehold, afvisning, admin, at-most-once,
 * de-dup via user_milestones). Kaster aldrig: et gem maa aldrig blive en 500 her.
 */
export async function recordFirstLineupSet(args: LineupArgs): Promise<JourneySweepResult> {
  const reportError: ErrorReporter = args.reportError ?? captureException;
  const report = (err: unknown, stage: string) => {
    try {
      reportError(err, { tags: { milestone: FIRST_LINEUP_SET_EVENT, stage } });
    } catch {
      // best-effort
    }
  };
  try {
    const { supabase, team } = args;
    if (!args.userId || !isHumanTeam(team) || String(team?.user_id) !== String(args.userId)) {
      return { candidates: 0, recorded: 0, sent: 0, skipped: "not_human_team" };
    }
    const now = args.now ?? new Date();
    const { data: user, error } = (await supabase
      .from("users")
      .select("id, created_at, consent_preferences, role")
      .eq("id", args.userId)
      .maybeSingle()) as Result<UserRow>;
    if (error) {
      report(new Error(`users lookup failed: ${error.message ?? "unknown error"}`), "user");
      return { candidates: 0, recorded: 0, sent: 0, skipped: "user_lookup_failed" };
    }
    const createdMs = timeOf(user?.created_at);
    if (!user || !Number.isFinite(createdMs) || createdMs < now.getTime() - CANDIDATE_WINDOW_DAYS * DAY_MS) {
      return { candidates: 0, recorded: 0, sent: 0, skipped: "outside_window" };
    }
    const occurredMs = now.getTime();
    const hit: MilestoneHit = {
      userId: String(args.userId),
      teamId: String(team!.id),
      milestone: FIRST_LINEUP_SET_EVENT,
      occurredAt: new Date(occurredMs).toISOString(),
      data: { race_id: args.raceId, days_since_signup: daysSince(user.created_at, occurredMs), source: "server" },
    };
    return await recordAndSend({ supabase, hits: [hit], usersById: new Map([[hit.userId, user]]), args, report });
  } catch (err) {
    if (isMissingTable(err)) return { candidates: 0, recorded: 0, sent: 0, skipped: "table_missing" };
    report(err, "lineup");
    return { candidates: 0, recorded: 0, sent: 0, skipped: "error" };
  }
}
