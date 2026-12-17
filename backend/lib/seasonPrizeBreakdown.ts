// #4025 · Præmieopdelingen pr. løb til Økonomis præmieliste, i samme form som
// dashboardets (buildPrizeBreakdown). Ét opslag for alle sæsonens løb, aldrig ét pr. løb.
import { buildPrizeBreakdown } from "./myTeamLatestResult.js";
import { fetchAllRows } from "./supabasePagination.js";

type PrizeRow = { race_id?: string | null };

/** Map race_id → opdeling. Løb uden præmierækker er ikke med. */
export function buildPrizeBreakdownsByRace(resultRows: PrizeRow[] | null | undefined) {
  const byRace = new Map<string, PrizeRow[]>();
  for (const row of resultRows ?? []) {
    if (!row?.race_id) continue;
    const list = byRace.get(row.race_id);
    if (list) list.push(row);
    else byRace.set(row.race_id, [row]);
  }
  return new Map([...byRace].map(([raceId, myRows]) => [raceId, buildPrizeBreakdown({ myRows })]));
}

/**
 * Kun rækker med præmie hentes: et hold har tusindvis af resultatrækker pr. sæson,
 * men kun få hundrede med præmie. race_id-listen holder opslaget på sæsonens egne løb.
 */
export async function loadSeasonPrizeBreakdowns({ supabase, teamId, raceIds }: {
  supabase: any; teamId: string; raceIds: string[];
}) {
  const ids = [...new Set(raceIds)];
  if (ids.length === 0) return buildPrizeBreakdownsByRace([]);
  const rows = await fetchAllRows(() => supabase
    .from("race_results")
    .select("id, race_id, result_type, stage_number, rank, points_earned, prize_money, rider_id, rider_name")
    .eq("team_id", teamId)
    .in("race_id", ids)
    .gt("prize_money", 0)
    .order("id", { ascending: true }));
  return buildPrizeBreakdownsByRace(rows);
}
