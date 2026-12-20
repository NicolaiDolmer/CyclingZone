// #8784 · Linket fra en push om en auktion. Rene funktioner; hooken bor i auctionDeepLink.ts.
//
// /auctions?auction=<id> åbner auktionen, og &bid=1 ("Byd igen") åbner budfeltet.
// Backendens auctionUrl (pushService.js) skriver linket. Det afgiver ALDRIG et bud.
const AUCTION_ID = /^[\w-]{1,64}$/;

export interface AuctionLink { id: string; bid: boolean }

/** Læser linket af adressen. Et ukendt eller skævt id giver null (siden åbner som normalt). */
export function readAuctionLink(params: URLSearchParams): AuctionLink | null {
  const id = params.get("auction");
  if (!id || !AUCTION_ID.test(id)) return null;
  return { id, bid: params.get("bid") === "1" };
}

/** Adressen uden linket, så opdatering og tilbage ikke åbner arket igen. Fanen (?tab=) bevares. */
export function stripAuctionLink(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete("auction");
  next.delete("bid");
  return next;
}
