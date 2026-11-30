// #8933 (owner decision 30/11): the Train now warning only names races the press can cost.
//
// The press's own re-check (trainNow.js, loadTrainNowShortRaces) lists every race below
// the start floor. A race in a youth squad where the team cannot reach the floor at all
// (fewer than MIN_RACE_ENTRIES race-eligible riders in the squad) is not started whatever
// the press does, so Train now must not take the blame for it.
//
// This is a READ-ONLY check for the training page: it runs on the page's status read (when
// the page opens and again right before a press). It never runs inside the press, so the
// press stays bit-identical (#7982 safety net: the press's reads before its first write are
// fixed). The page sends the races found here with its yes; the press accepts them as it
// accepts any confirmed race.
//
// The rule is the shared one from #8935 (youthSeatPlan.js): the same count decides seats,
// race entries and the engine's floor, so screen, entries and engine say the same thing.
import { raceSquadOf } from "./riderEligibility.js";
import { YOUTH_SEAT_SQUADS, isStartableCount, loadStartableYouthCounts } from "./youthSeatPlan.js";

/**
 * PURE: split the short races into the ones the press can cost (`shortRaces`) and the
 * ones the squad can never field (`cannotStartRaceIds`). Senior races and races without a
 * known count stay warned about (fail toward the warning).
 * @param {{ shortRaces: Array<{id:string, startsShort?:boolean}>, squadByRace: Map<string,string>, counts: {u23:number, junior:number} | null }} args
 */
export function splitShortRacesByStartFloor({ shortRaces, squadByRace, counts }) {
  const keep = [];
  const cannotStartRaceIds = [];
  for (const race of shortRaces ?? []) {
    const squad = squadByRace.get(race.id);
    const youth = YOUTH_SEAT_SQUADS.includes(squad);
    // Rule B (#6740): a team that had the floor and lost it to injuries still starts short
    // (`startsShort`); that warning stays, the race is not "never started".
    if (youth && counts && !race.startsShort && !isStartableCount(counts[squad] ?? 0)) cannotStartRaceIds.push(race.id);
    else keep.push(race);
  }
  return { shortRaces: keep, cannotStartRaceIds };
}

/**
 * Best-effort for the page: a failed read keeps every warning (never hides one by error).
 * Reads nothing when no short race is in a youth squad.
 * @returns {Promise<{ shortRaces: any[], cannotStartRaceIds: string[] }>}
 */
export async function loadTrainNowStartFloor({ supabase, team, shortRaces, tickDate, loadCounts = loadStartableYouthCounts }) {
  const unchanged = { shortRaces: shortRaces ?? [], cannotStartRaceIds: [] };
  if (!shortRaces?.length || !team?.id) return unchanged;
  try {
    // pagination-safe: only today's short races for one team (a handful of ids).
    const { data, error } = await supabase.from("races").select("id, squad").in("id", shortRaces.map((race) => race.id));
    if (error) throw new Error(`start floor races: ${error.message ?? error}`);
    const squadByRace = new Map((data ?? []).map((race) => [race.id, raceSquadOf(race)]));
    if (![...squadByRace.values()].some((squad) => YOUTH_SEAT_SQUADS.includes(squad))) return unchanged;
    const map = await loadCounts({ supabase, teamIds: [team.id], todayStr: tickDate });
    const counts = map.get(team.id) ?? { u23: 0, junior: 0 };
    return splitShortRacesByStartFloor({ shortRaces, squadByRace, counts });
  } catch {
    // best-effort: the warning only decorates the button; keep it rather than hide it.
    return unchanged;
  }
}
