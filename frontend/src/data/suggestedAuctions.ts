// #9447: hvilke auktioner den tomme ønskeliste foreslår, og hvornår den næste slutter.
export interface SuggestedRider {
  id: string;
  firstname: string | null;
  lastname: string | null;
  birthdate: string | null;
  nationality_code: string | null;
  primary_type: string | null;
  secondary_type: string | null;
  team_id: string | null;
}

export interface SuggestedAuction {
  id: string;
  current_price: number | null;
  current_bidder_id: string | null;
  calculated_end: string;
  rider: SuggestedRider | null;
}

// setTimeout kan højst vente 24 dage.
const MAX_WAIT_MS = 2_000_000_000;

/** Auktioner, der stadig kører, uden spillerens egne ryttere. Det går på rytterens hold:
 *  på en fri rytter er `seller_team_id` den, der startede auktionen, og ikke en ejer. */
export function suggestable(auctions: readonly SuggestedAuction[], myTeamId: string | null, now: number): SuggestedAuction[] {
  return auctions.filter((a) => a.rider && (!myTeamId || a.rider.team_id !== myTeamId) && new Date(a.calculated_end).getTime() > now);
}

/** Ventetid til den første auktion i listen slutter; `null`, når listen er tom. */
export function msToNextEnd(auctions: readonly SuggestedAuction[], now: number): number | null {
  if (auctions.length === 0) return null;
  const next = Math.min(...auctions.map((a) => new Date(a.calculated_end).getTime()));
  return Math.min(Math.max(0, next - now), MAX_WAIT_MS);
}
