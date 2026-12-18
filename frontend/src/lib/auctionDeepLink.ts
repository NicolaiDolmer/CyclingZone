// #8784 · En push om en auktion åbner netop den auktion.
//
// Linket åbner arket på auktionssiden, og bid=1 sætter markøren i budfeltet.
// Linket afgiver ALDRIG et bud.
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useFinishedAuction, type AuctionView } from "../data/auctionData.ts";
import { readAuctionLink, stripAuctionLink } from "./auctionLink.ts";

/**
 * Åbner arket for auktionen i adressen. Er den ikke længere på listen over aktive,
 * returneres den som afsluttet auktion (uden budfelt), ellers null.
 */
export function useAuctionDeepLink({ auctions, loading, openId, onOpen }: {
  auctions: AuctionView[];
  loading: boolean;
  openId: string | null;
  onOpen: (id: string, bid: boolean) => void;
}): AuctionView | null {
  const [searchParams, setSearchParams] = useSearchParams();
  const [linkedId, setLinkedId] = useState<string | null>(null);
  const onOpenRef = useRef(onOpen);
  useEffect(() => { onOpenRef.current = onOpen; });
  useEffect(() => {
    if (!searchParams.has("auction")) return;
    const link = readAuctionLink(searchParams);
    if (link) {
      setLinkedId(link.id);
      onOpenRef.current(link.id, link.bid);
    }
    setSearchParams(stripAuctionLink(searchParams), { replace: true });
  }, [searchParams, setSearchParams]);

  const offList = !loading && linkedId !== null && openId === linkedId && !auctions.some((a) => a.id === linkedId);
  return useFinishedAuction(offList ? linkedId : null);
}
