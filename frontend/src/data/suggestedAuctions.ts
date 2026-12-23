// #9447: hvilke auktioner den tomme ønskeliste viser, og hvornår listen hentes igen.
export interface SuggestedRider {
  id: string;
  firstname: string | null;
  lastname: string | null;
  birthdate: string | null;
  nationality_code: string | null;
  primary_type: string | null;
  secondary_type: string | null;
}

export interface SuggestedAuction {
  id: string;
  current_price: number | null;
  current_bidder_id: string | null;
  calculated_end: string;
  rider: SuggestedRider | null;
}

export interface SuggestedAuctions {
  auctions: SuggestedAuction[];
  total: number;
}

// setTimeout kan højst vente 24 dage.
const MAX_WAIT_MS = 2_000_000_000;

/** Listen uden de auktioner, hvis tid er gået. */
export function dropEnded(current: SuggestedAuctions, now: number): SuggestedAuctions {
  const auctions = current.auctions.filter((a) => new Date(a.calculated_end).getTime() > now);
  return { auctions, total: Math.max(0, current.total - (current.auctions.length - auctions.length)) };
}

/** Ventetid til den første auktion i listen slutter; `null`, når listen er tom. */
export function msToNextEnd(auctions: readonly SuggestedAuction[], now: number): number | null {
  if (auctions.length === 0) return null;
  const next = Math.min(...auctions.map((a) => new Date(a.calculated_end).getTime()));
  return Math.min(Math.max(0, next - now), MAX_WAIT_MS);
}
