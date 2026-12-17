// #4025 · Et holds posteringer i én sæson, hentet i sider. Et svar, der er skåret af ved
// 1.000 rækker, ville give en forkert løn og sum uden nogen fejl.
import { fetchAllRows } from "./supabasePagination.js";

/** Nyeste først. `types` begrænser til bestemte posttyper; `seasonId` null = alle sæsoner. */
export async function loadTeamTransactions({ supabase, teamId, seasonId, columns, types }: {
  supabase: any; teamId: string; seasonId: string | null; columns: string; types?: string[];
}): Promise<any[]> {
  // id altid med: så kan sidedelingen genkende en postering, der kommer igen på næste side.
  const select = /(^|,)\s*(id|\*)\s*(,|$)/.test(columns) ? columns : `id, ${columns}`;
  return fetchAllRows(() => {
    let query = supabase.from("finance_transactions").select(select).eq("team_id", teamId);
    if (seasonId) query = query.eq("season_id", seasonId);
    if (types) query = query.in("type", types);
    return query.order("created_at", { ascending: false }).order("id", { ascending: true });
  }, undefined, { dedupeKey: "id" });
}
