import { retryMaintenance } from "./retryMaintenance.js";

const DAY_MS = 86_400_000;

export const GROWTH_SNAPSHOT_WALL_CLOCK = {
  timeZone: "UTC",
  hour: 0,
  minute: 5,
  repeatHourly: true,
};

export function growthSnapshotDates(now) {
  return {
    today: now.toISOString().slice(0, 10),
    yesterday: new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10),
  };
}

export function unfinishedGrowthSnapshotDates(rows, firstDate, today) {
  const generatedByDate = new Map(rows.map(row => [row.snapshot_date, row.generated_at]));
  const unfinished = [];
  const todayMs = Date.parse(today);
  for (let day = Date.parse(firstDate); day < todayMs; day += DAY_MS) {
    const date = new Date(day).toISOString().slice(0, 10);
    if (!(Date.parse(generatedByDate.get(date)) >= day + DAY_MS)) unfinished.push(date);
  }
  return unfinished;
}

export async function runGrowthSnapshotTick({ supabase, now, sleepFn }) {
  const { today, yesterday } = growthSnapshotDates(now);
  // A failure computing one date must not suppress the other date's update.
  const results = await Promise.allSettled([
    retryMaintenance(() => supabase.rpc("refresh_growth_snapshot_utc", {
      p_snapshot_date: yesterday,
      p_finalize: true,
    }), sleepFn),
    retryMaintenance(() => supabase.rpc("refresh_growth_snapshot_utc", {
      p_snapshot_date: today,
      p_finalize: false,
    }), sleepFn),
  ]);

  const failures = results.flatMap(result => result.status === "rejected" ? [result.reason.message] : []);
  if (failures.length) throw new Error(failures.join("; "));
}
