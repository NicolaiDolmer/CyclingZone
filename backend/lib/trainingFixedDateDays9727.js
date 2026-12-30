// #9727 (owner 22/12): a team in a new pool trains from the date the pool is created, also
// before the pool's first race.
//
// The date's race days were read off the pool's own stages, so a pool without a stage on the
// date had none, and neither "Train now" nor the midnight run trained its teams. From season 7
// every date owns five fixed race day numbers (first race date = 0-4, the next = 5-9), the same
// in every pool (checkFixedSeasonTrainingCalendar). This module gives a senior pool those five
// whenever its own stages do not already give them:
//   - no stage on the date (before the pool's first race, or a gap where the races that had
//     already started were not copied to it);
//   - its first race date, where the span would otherwise reach back into the days before,
//     which the team has now trained.
// A pool whose stages already give a full date is untouched and costs no extra read.
//
// Only from the pool's creation: the sweep walks every date of the season, and a team that moved
// into the pool must not get the dates before the pool existed.
//
// The database asks the same question before it lets a team start the next date:
// public.training_pool_has_fixed_date (2026-12-28-9727). Change both together.

import { RACE_DATES_WITH_SUNDAY_TRANSITION, resolveFixedCalendarAnchor, SUNDAY_TRANSITION_FROM_SEASON } from "./calendarStartDate.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { isSeniorSquadRow, withSeniorSquadScope } from "./squads.js";
import { MAX_TRAINING_DAYS_PER_DATE } from "./trainingDateSpans.js";

const DAY_MS = 86_400_000;
const LAST_DATE_FIRST_DAY = (RACE_DATES_WITH_SUNDAY_TRANSITION - 1) * MAX_TRAINING_DAYS_PER_DATE;
const noonMs = (date) => Date.parse(`${date}T12:00:00Z`);

/**
 * PURE: the date's five fixed race days, or null outside the season's race dates and before
 * season 7 (whose calendars do not follow the fixed numbering).
 */
export function fixedDateGameDays({ seasonNumber, seasonStartDate, tickDate }) {
  if (!(Number(seasonNumber) >= SUNDAY_TRANSITION_FROM_SEASON) || !seasonStartDate) return null;
  const window = resolveFixedCalendarAnchor({ seasonNumber: Number(seasonNumber), seasonStartDate: String(seasonStartDate).slice(0, 10) });
  if (tickDate > window.lastRaceDay) return null;
  const index = Math.round((noonMs(tickDate) - noonMs(window.firstRaceDay)) / DAY_MS);
  if (!(index >= 0)) return null;
  return Array.from({ length: MAX_TRAINING_DAYS_PER_DATE }, (_, i) => index * MAX_TRAINING_DAYS_PER_DATE + i);
}

/** PURE: do these race days already fill one date's fixed slots? */
export function fillsOneDate(gameDays) {
  return gameDays?.length === MAX_TRAINING_DAYS_PER_DATE
    && gameDays[0] % MAX_TRAINING_DAYS_PER_DATE === 0
    && gameDays.every((day, i) => day === gameDays[0] + i);
}

async function must(query, label) {
  const { data, error } = await query;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data ?? [];
}

export async function loadSeasonFixedAnchor(supabase, season) {
  if (season?.number != null && season?.start_date !== undefined) return { seasonNumber: season.number, seasonStartDate: season.start_date };
  if (season?.number != null && !(Number(season.number) >= SUNDAY_TRANSITION_FROM_SEASON)) return { seasonNumber: season.number, seasonStartDate: null };
  const { data: row, error } = await supabase.from("seasons").select("number,start_date").eq("id", season.id).maybeSingle();
  if (error) throw new Error(`season anchor: ${error.message}`);
  return { seasonNumber: row?.number ?? null, seasonStartDate: row?.start_date ?? null };
}

/**
 * The date's race days per pool, with the fixed five where the pool's own stages do not give
 * them. One truth for the midnight run, "Train now", the page's status and the daily warning.
 *
 * @param {object} args
 * @param {{id: string, number?: number, start_date?: string}} args.season
 * @param {string} args.tickDate  Danish date
 * @param {Array<object>} args.races  the season's races (id, league_division_id, squad). With
 *   created_at on the rows the pool's creation date costs no read of its own.
 * @param {Array<object>} [args.teams]  the date's teams (league_division_id)
 * @param {Iterable|null} [args.divisionIds]  limit to these pools; default: every senior pool
 *   with races or teams
 * @param {Array<object>} args.stages  the date's stages (race_id, game_day)
 * @param {Map<any, number[]>} args.gameDaysByDivision  from the stages; not mutated
 * @returns {Promise<Map<any, number[]>>}
 */
export async function withFixedDateGameDays({
  supabase, season, tickDate, races, teams = [], divisionIds = null, stages, gameDaysByDivision,
}) {
  if (season?.number != null && !(Number(season.number) >= SUNDAY_TRANSITION_FROM_SEASON)) return gameDaysByDivision;
  const pools = new Set(divisionIds ?? [
    ...races.filter(isSeniorSquadRow).map((race) => race.league_division_id),
    ...teams.map((team) => team.league_division_id),
  ]);
  pools.delete(null); pools.delete(undefined);
  const open = [...pools].filter((id) => !fillsOneDate(gameDaysByDivision.get(id)));
  // The last date always goes on: its pool without races is known only to league_divisions. After
  // the cutover its team already stands in another pool, so neither races nor teams name it.
  if (!open.length && ![...gameDaysByDivision.values()].some((own) => own?.[0] === LAST_DATE_FIRST_DAY)) return gameDaysByDivision;

  const anchor = await loadSeasonFixedAnchor(supabase, season);
  const days = fixedDateGameDays({ ...anchor, tickDate });
  if (!days) return gameDaysByDivision;

  const divisionByRace = new Map(races.map((race) => [race.id, race.league_division_id]));
  // A stage outside the date's own numbers is a broken calendar: keep the old answer, which the
  // date registration refuses and the daily warning reports.
  const misplaced = new Set(stages.filter((stage) => !days.includes(Number(stage.game_day))).map((stage) => divisionByRace.get(stage.race_id)));
  const withRaces = new Set(divisionByRace.values());
  const out = new Map(gameDaysByDivision);
  await Promise.all(open.filter((id) => withRaces.has(id) && !misplaced.has(id)).map(async (id) => {
    const known = races.filter((race) => race.league_division_id === id).map((race) => race.created_at);
    const [first] = known.every(Boolean) ? [{ created_at: known.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) }] : await must(supabase.from("races").select("created_at").eq("season_id", season.id).eq("league_division_id", id)
      .order("created_at", { ascending: true }).limit(1), "pool creation date");
    if (first?.created_at && copenhagenDateString(new Date(first.created_at)) <= tickDate) out.set(id, days);
  }));
  // A pool created on the season's last race date has no races at all (nothing was left to copy).
  const { lastRaceDay } = resolveFixedCalendarAnchor({ ...anchor, seasonStartDate: String(anchor.seasonStartDate).slice(0, 10) });
  if (tickDate === lastRaceDay) {
    const extra = await must(withSeniorSquadScope((senior) =>
      senior(supabase.from("league_divisions").select("id")).eq("overflow_season_id", season.id)), "extra pools");
    for (const { id } of extra) if (!withRaces.has(id) && (!divisionIds || pools.has(id))) out.set(id, days);
  }
  return out;
}
