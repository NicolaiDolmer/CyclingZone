// #9205 preview (VITE_PREVIEW_MOCK only, tree-shaken from prod): the owner sees a race that no
// team could start, without prod data.
//   ?raceCancelled=1       after #9205: the race is cancelled
//     - calendar: "Giro Veneto" (cal-3) has the cancelled chip
//     - race page: "Giro di Preview" (race-done-2) is cancelled, no stage ridden, no results
//     - youth races: a U23 group with "Preview U23 Tour" cancelled (Results tab)
//     - inbox: the "Race cancelled" message on top, built like backend/lib/raceCancellation.js
//   ?raceCancelled=missed  #9231: the same races cancelled because they could not be ridden on
//                          their date (late field after the training date was settled)
//   ?raceCancelled=before  the same races as they stood before #9205: never started, never
//                          closed (status scheduled), no message
// Without the param every response is unchanged.

import { TEST_TEAM } from "./seedData.js";

const RACE_ID = "race-done-2";
const RACE_NAME = "Giro di Preview";
const CALENDAR_ID = "cal-3";
const CANCELLED_AT = "2026-05-10T13:00:05.000Z";
// The race page asks these tables for the race's results and story; a race that never ran has none.
const EMPTY_FOR_RACE = ["race_results", "race_incidents", "race_stage_moments", "race_stage_passages", "rider_career_events"];
const YOUTH_POOL = 924;
const YOUTH_STUCK = "prev-9205-u23-cancelled";

type Mode = "after" | "missed" | "before" | null;
type Row = Record<string, unknown>;

export function raceCancelledPreviewMode(): Mode {
  try {
    const v = new URLSearchParams(window.location.search).get("raceCancelled");
    return v === "1" ? "after" : v === "missed" ? "missed" : v === "before" ? "before" : null;
  } catch {
    return null;
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function tableOf(pathname: string): string | null {
  const m = /\/rest\/v1\/([^/?]+)$/.exec(pathname);
  return m ? m[1] : null;
}

export function raceCancelledNotification(userId: string, missed = false): Row {
  if (missed) {
    return {
      id: "prev-9231-cancelled", user_id: userId, type: "selection_warning", related_id: RACE_ID, is_read: false,
      created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      title: "Race cancelled",
      message: `${RACE_NAME} was cancelled: it could not be ridden on its date. Your riders train as normal instead.`,
      metadata: {
        raceId: RACE_ID, titleCode: "notif.raceCancelledMissedDate.title", titleParams: {},
        messageCode: "notif.raceCancelledMissedDate.message", messageParams: { race: RACE_NAME },
      },
    };
  }
  return {
    id: "prev-9205-cancelled", user_id: userId, type: "selection_warning", related_id: RACE_ID, is_read: false,
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    title: "Race cancelled",
    message: `${RACE_NAME} was cancelled: no team was able to start. Your riders train as normal instead.`,
    metadata: {
      raceId: RACE_ID, titleCode: "notif.raceCancelledNoField.title", titleParams: {},
      messageCode: "notif.raceCancelledNoField.message", messageParams: { race: RACE_NAME },
    },
  };
}

/** A small U23 group: one race nobody could start and one that was ridden. */
function youthRaces(mode: Exclude<Mode, null>): Row[] {
  const stuck = mode === "before"
    ? { status: "scheduled", stages_completed: 0, cancelled_at: null, cancel_reason: null }
    : { status: "completed", stages_completed: 0, cancelled_at: CANCELLED_AT, cancel_reason: mode === "missed" ? "missed_date" : "no_field" };
  return [
    { id: YOUTH_STUCK, name: "Preview U23 Tour", race_type: "stage_race", stages: 3, ...stuck },
    { id: "prev-9205-u23-done", name: "Ronde van Preview U23", race_type: "single", stages: 1, stages_completed: 1, status: "completed", cancelled_at: null },
  ];
}

const YOUTH_SCHEDULE: Row[] = [
  { race_id: YOUTH_STUCK, stage_number: 1, scheduled_at: "2026-07-08T13:00:00.000Z" },
  { race_id: YOUTH_STUCK, stage_number: 2, scheduled_at: "2026-07-09T13:00:00.000Z" },
  { race_id: YOUTH_STUCK, stage_number: 3, scheduled_at: "2026-07-10T13:00:00.000Z" },
  { race_id: "prev-9205-u23-done", stage_number: 1, scheduled_at: "2026-07-03T13:00:00.000Z" },
];

export async function withRaceCancelled9205Preview(url: string, method: string, response: Response, userId: string): Promise<Response> {
  const mode = raceCancelledPreviewMode();
  if (!mode || method !== "GET" || !response) return response;
  let u: URL;
  try { u = new URL(url, window.location.origin); } catch { return response; }
  let body: unknown;
  try { body = await response.clone().json(); } catch { return response; }

  if (u.pathname.endsWith("/api/races/calendar")) {
    if (mode === "before" || !body || typeof body !== "object" || !Array.isArray((body as { entries?: Row[] }).entries)) return response;
    const b = body as { entries: Row[] };
    return json({ ...b, entries: b.entries.map((e) => (e.id === CALENDAR_ID ? { ...e, cancelled: true } : e)) });
  }

  const table = tableOf(u.pathname);
  if (!table) return response;
  const select = u.searchParams.get("select") ?? "";
  const forRace = u.search.includes(`eq.${RACE_ID}`);
  const one = (row: Row | null) => (Array.isArray(body) ? (row ? [row] : []) : row);

  // The youth races tab: give the preview team a U23 group.
  if (table === "teams" && select.includes("u23_league_division_id")) {
    const team = { ...(Array.isArray(body) ? (body[0] as Row | undefined) : (body as Row | null)) ?? { id: TEST_TEAM.id, league_division_id: TEST_TEAM.league_division_id }, u23_league_division_id: YOUTH_POOL };
    return json(Array.isArray(body) ? [team] : team);
  }
  if (table === "races" && u.searchParams.get("league_division_id") === `eq.${YOUTH_POOL}`) return json(youthRaces(mode));
  if (table === "race_stage_schedule" && u.search.includes("prev-9205-u23")) return json(YOUTH_SCHEDULE);

  if (table === "races" && forRace) {
    if (select.includes("cancelled_at")) {
      return json(one(mode === "before" ? { cancelled_at: null, cancel_reason: null } : { cancelled_at: CANCELLED_AT, cancel_reason: mode === "missed" ? "missed_date" : "no_field" }));
    }
    // The race never ran: no stage completed. Before #9205 it also never closed.
    const patch = mode === "before" ? { stages_completed: 0, status: "scheduled" } : { stages_completed: 0 };
    const fix = (r: unknown) => (r && typeof r === "object" ? { ...(r as Row), ...patch } : r);
    return json(Array.isArray(body) ? body.map(fix) : fix(body));
  }

  if (forRace && EMPTY_FOR_RACE.includes(table)) return json(Array.isArray(body) ? [] : null);

  if (mode !== "before" && table === "notifications" && Array.isArray(body)) return json([raceCancelledNotification(userId, mode === "missed"), ...(body as Row[])]);

  return response;
}
