// #9447 / #9690: hvordan en AFSLUTTET auktion endte, set fra mit hold.
//
// Reglen står kun her og bruges af Auktionshistorik og Aktivitet > Historik.
// En afsluttet auktion afgøres af vinderen (current_bidder_id) og sælgeren
// (seller_team_id), aldrig af hvor rytteren står i dag. Rytteren flytter videre
// efter hammerslaget (købt, fyret, solgt igen), så "rytteren står stadig hos
// sælgeren" (som de aktive auktioners fører-logik i lib/auctionLogic.js bruger)
// siger intet om historikken.

/** De felter på en afsluttet auktion, reglen læser. */
export interface AuctionOutcomeFields {
  seller_team_id?: string | null;
  current_bidder_id?: string | null;
  is_guaranteed_sale?: boolean | null;
}
type Auction = AuctionOutcomeFields | null | undefined;
type TeamId = string | null | undefined;

// #244: intern handel = jeg er BÅDE sælger og vinder.
export function isSelfPurchase(auction: Auction, teamId: TeamId): boolean {
  if (!auction?.current_bidder_id || !teamId) return false;
  return auction.current_bidder_id === teamId && auction.seller_team_id === teamId;
}

// Købt: mit hold vandt en andens auktion.
export function isMyPurchase(auction: Auction, teamId: TeamId): boolean {
  return Boolean(teamId) && auction?.current_bidder_id === teamId && auction?.seller_team_id !== teamId;
}

// Solgt: jeg var sælger, og et andet hold vandt.
export function isMySale(auction: Auction, teamId: TeamId): boolean {
  return Boolean(teamId) && auction?.seller_team_id === teamId
    && Boolean(auction?.current_bidder_id) && auction?.current_bidder_id !== teamId;
}

// Garanteret salg: min auktion endte uden bud, og banken købte rytteren til den
// garanterede pris (backend/lib/auctionFinalization.js). Der er ingen vinder på
// auktionen, men det er et salg (som i backend/lib/teamTransferHistory.js).
export function isMyGuaranteedSale(auction: Auction, teamId: TeamId): boolean {
  return Boolean(teamId) && auction?.seller_team_id === teamId
    && !auction?.current_bidder_id && Boolean(auction?.is_guaranteed_sale);
}
