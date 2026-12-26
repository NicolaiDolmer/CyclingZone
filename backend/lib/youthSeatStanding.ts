// #8931 "Deltag": et hold, der får plads midt i sæsonen, skal stå i gruppens stilling med det samme.
//
// Hele stillingen regnes ud efter hvert ungdomsløb (recompute_youth_season_standings). Her rettes kun
// de to hold, byttet handler om, så ingen andre hold får andre point eller en anden placering:
//   - det nye hold kommer ind i gruppen uden placering. Den kommer med næste løb.
//   - computerholdet går ud af gruppen, men beholder sine resultater, som udregningen også gør det.
//
// Hver skrivning er sin egen lille transaktion på én række. Så kan den ikke låse sammen med
// udregningen, og den overskriver aldrig et tal, udregningen har sat i mellemtiden.
import type { YouthSquad } from "./youthSeasonGroups8931.ts";

type Supabase = { from: (table: string) => any };
interface StandingId { id: string; league_division_id: number | null }
const TABLE = "youth_season_standings";
const DUPLICATE = "23505";

async function run<T>(query: PromiseLike<{ data: T; error: { code?: string; message?: string } | null }>, allowed?: string): Promise<T> {
  const { data, error } = await query;
  if (error && error.code !== allowed) throw new Error(`${TABLE}: ${error.message ?? error}`);
  return data;
}

export async function showSeatInStandings(supabase: Supabase, { teamId, squad, seasonId, groupId, replacedAiTeamId }: {
  teamId: string; squad: YouthSquad; seasonId: string; groupId: number; replacedAiTeamId?: string | null;
}): Promise<void> {
  const rows = () => supabase.from(TABLE).select("id, league_division_id").eq("season_id", seasonId).eq("squad", squad);
  const own = await run<StandingId | null>(rows().eq("team_id", teamId).maybeSingle());
  if (!own) {
    // Før truppens første løb i sæsonen er der ingen stilling at stå i.
    if ((await run<StandingId[]>(rows().limit(1))).length === 0) return;
    // Findes rækken nu, har udregningen lige sat holdet ind.
    await run(supabase.from(TABLE).insert({ season_id: seasonId, squad, league_division_id: groupId, team_id: teamId }), DUPLICATE);
  } else if (own.league_division_id !== groupId) {
    const move = supabase.from(TABLE).update({ league_division_id: groupId, rank_in_pool: null }).eq("id", own.id);
    await run(own.league_division_id == null ? move.is("league_division_id", null) : move.eq("league_division_id", own.league_division_id));
  }
  if (replacedAiTeamId) {
    await run(supabase.from(TABLE).update({ league_division_id: null, rank_in_pool: null })
      .eq("season_id", seasonId).eq("squad", squad).eq("team_id", replacedAiTeamId).eq("league_division_id", groupId));
  }
}
