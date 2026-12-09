import { resolveFixedCalendarAnchor } from "./calendarStartDate.js";
import { applyHumanTeamFilter } from "./humanTeamFilter.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { checkFixedSeasonTrainingCalendar, formatTrainingCalendarBreaches, guardDivisionsFromPools } from "./trainingCalendarGuard8914.js";
import { MAX_TRAINING_DAYS_PER_DATE } from "./trainingDateSpans.js";
import { captureException } from "./sentry.js";

/** Validate the persisted calendar of the manager pools about to enter the season. */
export async function assertStoredSeasonTrainingCalendar({ supabase, season }) {
  const { from, raceDays } = resolveFixedCalendarAnchor({ seasonNumber: season.number, seasonStartDate: season.start_date });
  const raceDates = Array.from({ length: raceDays }, (_, index) =>
    new Date(from.getTime() + (index + 1) * 86_400_000).toISOString().slice(0, 10));
  const [teams, races] = await Promise.all([
    fetchAllRows(() => applyHumanTeamFilter(supabase.from("teams")
      .select("id,league_division_id,u23_league_division_id,junior_league_division_id"))
      .not("user_id", "is", null).is("parked_at", null).order("id")),
    // squad-scope-ok: the activation guard validates all participating squads.
    fetchAllRows(() => supabase.from("races").select("id,league_division_id")
      .eq("season_id", season.id).order("id")),
  ]);

  const pools = new Map();
  for (const team of teams) {
    for (const [squad, poolId] of [["senior", team.league_division_id], ["u23", team.u23_league_division_id], ["junior", team.junior_league_division_id]]) {
      if (poolId != null) pools.set(poolId, { leagueDivisionId: poolId, squad, stageRows: [] });
    }
  }
  const poolByRace = new Map(races.filter(race => pools.has(race.league_division_id))
    .map(race => [race.id, pools.get(race.league_division_id)]));
  const rows = await fetchAllRowsChunkedIn([...poolByRace.keys()], ids => supabase.from("race_stage_schedule")
    .select("race_id,stage_number,scheduled_at,game_day").in("race_id", ids).order("race_id").order("stage_number"));
  for (const row of rows) poolByRace.get(row.race_id).stageRows.push(row);

  const divisions = [...pools.values()].flatMap(pool => {
    const senior = pool.squad === "senior";
    return guardDivisionsFromPools([pool], { requireTrainingEveryDate: senior, validateGameDay: true }).map(division => {
      const maxima = new Map(division.dates.map(({ date, gameDays }) => [date, Math.max(...gameDays.filter(Number.isInteger))]));
      let previousMaximum = -1;
      const raceDaysPerDate = senior ? raceDates.map((date, index) => {
        const actualMax = maxima.get(date);
        if (!Number.isFinite(actualMax)) return 0;
        // The last date can end with empty training slots that have no stage row.
        const end = index === raceDays - 1 ? Math.max(actualMax, raceDays * MAX_TRAINING_DAYS_PER_DATE - 1) : actualMax;
        const count = end - previousMaximum;
        previousMaximum = end;
        return count;
      }) : [];
      return { ...division, divisionId: `${pool.squad}/${division.divisionId}`, raceDaysPerDate };
    });
  });
  const fit = checkFixedSeasonTrainingCalendar({ seasonStartDate: season.start_date, seasonNumber: season.number, divisions });
  if (!fit.ok) {
    const error = Object.assign(new Error(`season calendar activation refused (#9302): ${formatTrainingCalendarBreaches(fit).join(" · ")}`),
      { code: "training_calendar_invalid" });
    captureException(error, { tags: { flow: "season-transition", stage: "training-calendar-fit" }, extra: { seasonId: season.id, breachCount: fit.breaches.length } });
    throw error;
  }
}
