// #4025 · Et holds posteringer i én sæson, hentet i sider. Et svar, der er skåret af ved
// 1.000 rækker, ville give en forkert løn og sum uden nogen fejl.
import { readAll } from "./readAll.ts";

/** Begge prognoser skal også finde hold uden for første side af stillingen. */
export function loadForecastStandings(supabase: any, seasonId: string) {
  return readAll<{ team_id: string; division: number; rank_in_division: number; total_points: number }>(() => supabase
    .from("season_standings")
    .select("id, team_id, division, rank_in_division, total_points")
    .eq("season_id", seasonId));
}

/** Nyeste først. `types` begrænser til bestemte posttyper; `seasonId` null = alle sæsoner. */
export async function loadTeamTransactions({ supabase, teamId, seasonId, columns, types }: {
  supabase: any; teamId: string; seasonId: string | null; columns: string; types?: string[];
}): Promise<any[]> {
  // id altid med: så kan sidedelingen genkende en postering, der kommer igen på næste side.
  const select = /(^|,)\s*(id|\*)\s*(,|$)/.test(columns) ? columns : `id, ${columns}`;
  const rows = await readAll(() => {
    let query = supabase.from("finance_transactions").select(select).eq("team_id", teamId);
    if (seasonId) query = query.eq("season_id", seasonId);
    if (types) query = query.in("type", types);
    return query;
  });
  // Rapporten viser nyeste først. Behold id-rækkefølgen ved ens tidspunkter.
  // Rene summer henter ikke created_at og behøver ingen sortering.
  if (rows[0]?.created_at != null) {
    rows.sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
  }
  return rows;
}
