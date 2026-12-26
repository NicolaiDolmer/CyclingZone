// #8931 "Deltag": et hold, der får plads midt i sæsonen, skal stå i gruppens stilling med det samme.
//
// Hele stillingen regnes ud efter hvert ungdomsløb (recompute_youth_season_standings). Her rettes kun
// de to hold, byttet handler om, så ingen andre hold får andre point eller en anden placering:
//   - det nye hold kommer ind i gruppen uden placering. Den kommer med næste løb.
//   - computerholdet går ud af gruppen, men beholder sine resultater, som udregningen også gør det.
//
// Hver skrivning er sin egen lille transaktion på én række. Så kan den ikke låse sammen med
// udregningen, og den overskriver aldrig et tal, udregningen har sat i mellemtiden.
import { readAll, readAllIn } from "./readAll.ts";
import { youthSeatColumn } from "./youthSeatPlan.js";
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

/**
 * Ret de hold, et bytte i sæsonen handlede om, når deres gruppe i stillingen ikke er den, de har plads i.
 * Det sker, når udregningen læste holdene før byttet og skrev bagefter. Rækken læses FØR holdets plads og
 * ændres kun, hvis gruppen stadig er den læste, så et bytte eller en udregning imens aldrig overskrives.
 */
export async function repairSeatStandings(supabase: Supabase, { seasonId }: { seasonId: string }): Promise<number> {
  const swaps = await readAll<{ team_id: string; squad: YouthSquad; replaced_ai_team_id: string | null }>(() => supabase
    .from("youth_seat_requests").select("id, team_id, squad, replaced_ai_team_id").eq("season_id", seasonId).eq("status", "accepted"));
  if (swaps.length === 0) return 0;
  const swapped = new Set(swaps.flatMap((s) => [s.team_id, s.replaced_ai_team_id].filter(Boolean).map((id) => `${id}|${s.squad}`)));
  const ids = [...swapped].map((key) => key.split("|")[0]);
  const rows = (await readAllIn<StandingId & { team_id: string; squad: YouthSquad }>(ids, "team_id",
    () => supabase.from(TABLE).select("id, team_id, squad, league_division_id").eq("season_id", seasonId)))
    .filter((r) => swapped.has(`${r.team_id}|${r.squad}`));
  const teams = await readAllIn<{ id: string } & Record<string, unknown>>(ids, "id",
    () => supabase.from("teams").select("id, u23_league_division_id, junior_league_division_id, league_division_id, retired_at"));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  let repaired = 0;
  for (const row of rows) {
    const team = teamById.get(row.team_id);
    if (!team) continue;
    const seat = (team[youthSeatColumn(row.squad)] ?? null) as number | null;
    if (seat === row.league_division_id) continue;
    const fix = supabase.from(TABLE).update({ league_division_id: seat, rank_in_pool: null }).eq("id", row.id);
    await run(row.league_division_id == null ? fix.is("league_division_id", null) : fix.eq("league_division_id", row.league_division_id));
    repaired += 1;
  }
  // Holdet mangler helt: truppens første løb blev regnet ud, mens pladsen blev givet, eller indsættelsen fejlede.
  // Kun hold, udregningen selv tager med; ellers ville hvert løb fjerne rækken igen.
  const shown = new Set(rows.map((r) => `${r.team_id}|${r.squad}`));
  const started = new Map<YouthSquad, boolean>();
  for (const { team_id: teamId, squad } of swaps) {
    const team = teamById.get(teamId);
    const seat = (team?.[youthSeatColumn(squad)] ?? null) as number | null;
    if (!team || seat == null || team.league_division_id == null || team.retired_at != null || shown.has(`${teamId}|${squad}`)) continue;
    if (!started.has(squad)) {
      started.set(squad, (await run<unknown[]>(supabase.from(TABLE).select("id").eq("season_id", seasonId).eq("squad", squad).limit(1))).length > 0);
    }
    if (!started.get(squad)) continue;
    await showSeatInStandings(supabase, { teamId, squad, seasonId, groupId: seat });
    repaired += 1;
  }
  return repaired;
}
