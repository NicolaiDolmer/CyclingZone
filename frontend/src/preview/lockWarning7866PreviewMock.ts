// #7866 preview (VITE_PREVIEW_MOCK only, tree-shaken from prod): the owner sees the warning before
// the lock on a Vercel preview without prod data.
//   ?lockWarning=1  stage 3 of race-live-1 ("Settimana Preview") locks in 28 min, the team has no
//                   saved plan for it and no captain. The race page shows the warning in the deadline
//                   line, and Dashboard's "Next moves" gets the item on top.
// Without the parameter nothing changes (fixtures and snapshots are untouched).

const RACE_ID = "race-live-1";
const OPEN_STAGE = 3;
const LOCKS_IN_MS = 28 * 60 * 1000;

type Row = Record<string, unknown>;

export function lockWarningPreviewActive(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("lockWarning") === "1";
  } catch {
    return false;
  }
}

/** The open stage locks in 28 min; the later stages follow one day apart. Rounded to the minute. */
function lockAtMs(stage: number, nowMs = Date.now()): number {
  const base = Math.floor((nowMs + LOCKS_IN_MS) / 60_000) * 60_000;
  return base + (stage - OPEN_STAGE) * 86_400_000;
}

/** race_stage_schedule rows: race-live-1 from stage 3 gets the new times; the day filter is honoured. */
export function lockWarningSchedule(rows: Row[], requestUrl: string): Row[] {
  const shifted = rows.map((r) => (r.race_id === RACE_ID && Number(r.stage_number) >= OPEN_STAGE
    ? { ...r, scheduled_at: new Date(lockAtMs(Number(r.stage_number))).toISOString() }
    : r));
  // Dashboard's "today" query asks for one day (scheduled_at=gte.X&scheduled_at=lt.Y).
  const search = decodeURIComponent(new URL(requestUrl, "http://x").search);
  const gte = search.match(/scheduled_at=gte\.([^&]+)/)?.[1];
  const lt = search.match(/scheduled_at=lt\.([^&]+)/)?.[1];
  if (!gte && !lt) return shifted;
  const from = gte ? Date.parse(gte) : -Infinity;
  const to = lt ? Date.parse(lt) : Infinity;
  return shifted.filter((r) => {
    const at = Date.parse(String(r.scheduled_at));
    return at >= from && at < to;
  });
}

/** stage-roles for race-live-1: no captain and no stage 3 exceptions. */
export function lockWarningStageRoles(body: Row, raceId: string): Row {
  if (raceId !== RACE_ID) return body;
  const riders = (body.riders as Row[] | undefined ?? []).map((r) => (r.race_role === "captain" ? { ...r, race_role: "free_role" } : r));
  const overrides = (body.overrides as Row[] | undefined ?? []).filter((o) => o.stage_number !== OPEN_STAGE);
  return { ...body, riders, overrides };
}

/** team-orders for race-live-1: stage 3 is not saved, and the stage times match the schedule. */
export function lockWarningTeamOrders(body: Row, raceId: string): Row {
  if (raceId !== RACE_ID) return body;
  const stages = (body.stages as Row[] | undefined ?? []).map((s) => (Number(s.stage_number) >= OPEN_STAGE
    ? { ...s, scheduled_at: new Date(lockAtMs(Number(s.stage_number))).toISOString() }
    : s));
  const orders = (body.orders as Row[] | undefined ?? []).filter((o) => o.stage_number !== OPEN_STAGE);
  const savedStageNumbers = (body.savedStageNumbers as number[] | undefined)?.filter((n) => n !== OPEN_STAGE);
  return { ...body, stages, orders, ...(savedStageNumbers ? { savedStageNumbers } : {}) };
}
