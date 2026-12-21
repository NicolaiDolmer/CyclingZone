import { readAll, type PagedQuery } from "./readAll.ts";

type Season = { number: number; start_date: string | null; end_date: string | null };
export type Period = { number: number; from: string; until: string | null };

// TRANSFER_MARKET_RULES #7285. Use half-open UTC ranges so the final day
// belongs to the old season and the break belongs to the upcoming season.
export function auctionPeriods(seasons: Season[]): Period[] {
  const ordered = seasons.filter((s): s is Season & {start_date: string} => !!s.start_date && s.number > 0)
    .sort((a,b) => a.start_date.localeCompare(b.start_date) || a.number-b.number);
  const periods: Period[] = [];
  let from = ordered[0]?.start_date;
  for (const [index, season] of ordered.entries()) {
    const next = ordered[index+1];
    if (season.start_date === season.end_date && next?.start_date === season.start_date) continue;
    const until = next && season.end_date
      ? new Date(Date.parse(season.end_date) + 86400000).toISOString().slice(0,10)
      : null;
    periods.push({number: season.number, from: from + "T00:00:00.000Z", until: until && until + "T00:00:00.000Z"});
    if (!until) break;
    from = until;
  }
  return periods;
}

type PriceRow = { current_price: number | null; seller_team_id?: string | null; current_bidder_id?: string | null };
export async function loadHistoryTotals(teamId: string, won: () => PagedQuery, sold: () => PagedQuery) {
  const [purchases, sales] = await Promise.all([readAll<PriceRow>(won), readAll<PriceRow>(sold)]);
  return {
    wins: purchases.length,
    sales: sales.length,
    spent: purchases.reduce((sum, a) => a.seller_team_id === teamId ? sum : sum + (a.current_price ?? 0), 0),
    earned: sales.reduce((sum, a) => a.current_bidder_id === teamId ? sum : sum + (a.current_price ?? 0), 0),
  };
}
