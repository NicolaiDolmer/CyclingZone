import { fillComebackSquad, readComebackSquadReceipt } from "./comebackSquad.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";

export async function readDashboardComeback({ supabase, team, now, canFill }) {
  if (team.parked_at != null || team.is_ai || !(team.comeback_at || team.comeback_season_id)) return null;
  const season = await loadSingleActiveSeason(supabase, {
    select: "id, number, start_date",
    tag: "dashboard-comeback",
  });
  const activeComeback = season != null && (
    team.comeback_season_id === season.id || team.comeback_board_season_number === season.number
  );
  const since = team.comeback_at ?? (activeComeback ? season.start_date : null);
  if (!since) return null;

  const comebackSeasonNumber = team.comeback_board_season_number ?? (activeComeback ? season.number : null);
  const receipt = comebackSeasonNumber == null ? null
    : await readComebackSquadReceipt(supabase, team.id, comebackSeasonNumber);
  const sameComeback = receipt && (
    receipt.comeback_at === team.comeback_at
    || (receipt.comeback_at && team.comeback_at && Date.parse(receipt.comeback_at) === Date.parse(team.comeback_at))
  );
  const squad = sameComeback ? { added: receipt.added, seniorCount: receipt.senior_count }
    : activeComeback && canFill ? await fillComebackSquad({ supabase, team, season, returnedAt: since }) : null;

  const { data: results, error: resultError } = await supabase.from("race_results")
    .select("id, race:races!inner(status)").eq("team_id", team.id)
    .gte("imported_at", since).eq("race.status", "completed").limit(1);
  if (resultError) throw new Error("comeback race result: " + resultError.message);
  const filledNow = !sameComeback && Boolean(squad?.added);
  if (results?.length) return { completed: true, filledNow };

  let nextRace = null;
  if (season && team.league_division_id != null) {
    const { data, error } = await supabase.from("race_stage_schedule")
      .select("scheduled_at, race:races!inner(id,name,status,season_id,league_division_id)")
      .eq("stage_number", 1).eq("race.season_id", season.id)
      .eq("race.league_division_id", team.league_division_id)
      .neq("race.status", "completed").gte("scheduled_at", now.toISOString())
      .order("scheduled_at").limit(1).maybeSingle();
    if (error) throw new Error("comeback race schedule: " + error.message);
    if (data?.race) nextRace = { id: data.race.id, name: data.race.name, startsAt: data.scheduled_at };
  }
  return { division: team.division, squad, nextRace, filledNow };
}
