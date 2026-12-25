// #9447: data til den tomme ønskeliste (auktionerne lige nu + stjernen).
import { useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { privateKey } from "./queryRuntime.ts";
import { useAuctionData, useAuctionEvents } from "./auctionData.ts";
import { msToNextEnd, suggestable, type SuggestedAuction } from "./suggestedAuctions.ts";
import { appRuntime } from "./useDataScope.ts";

// Sikkerhedsnet under live-kanalen: også når den har været væk, eller en hentning fejlede.
const REFRESH_MS = 30_000;
// Holdet hentes ikke igen, bare fordi forslagene vises: så blinker saldoen i menuen.
const SCOPE = { refetchTeamOnMount: false, freshOnMount: true };
const ignore = () => {};

function refetchAuctions() {
  const runtime = appRuntime();
  void runtime.client.invalidateQueries({ queryKey: privateKey(runtime.scope(), "auctions"), exact: true }, { cancelRefetch: false });
}

/** Samme auktioner og samme live-opdatering som siden Auktioner, så buddene ikke kan være
 *  uenige. `null`, indtil der er svaret; fejler det første kald, er listen tom (siden
 *  viser den rolige linje). En auktion falder ud, når den slutter, og kommer tilbage,
 *  hvis den er forlænget. */
export function useSuggestedAuctions(): SuggestedAuction[] | null {
  const { auctions, myTeamId, loading, loadAll, realtime } = useAuctionData(SCOPE);
  useAuctionEvents(realtime, ignore, ignore, SCOPE);
  const [result, setResult] = useState<SuggestedAuction[] | null>(null);
  const [ended, setEnded] = useState(0);

  useEffect(() => {
    if (loading) return;
    const now = Date.now();
    const next = suggestable(auctions as unknown as SuggestedAuction[], myTeamId, now);
    setResult(next);
    const wait = msToNextEnd(next, now);
    if (wait === null) return;
    const timer = setTimeout(() => { setEnded((n) => n + 1); refetchAuctions(); }, wait);
    return () => clearTimeout(timer);
  }, [auctions, myTeamId, loading, ended]);

  const refresh = useRef(refetchAuctions);
  // Kun auktionerne; mangler holdet, hentes det hele, for uden hold hentes ingen auktioner.
  useEffect(() => { refresh.current = myTeamId ? refetchAuctions : () => void loadAll(); });
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) refresh.current(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  return result;
}

/** Tilføj eller fjern fra ønskelisten; returnerer fejlbeskeden, ellers null. */
export async function setFollowing(userId: string, riderId: string, follow: boolean): Promise<string | null> {
  const { error } = follow
    ? await supabase.from("rider_watchlist").insert({ user_id: userId, rider_id: riderId })
    : await supabase.from("rider_watchlist").delete().eq("user_id", userId).eq("rider_id", riderId);
  if (error) return error.message;
  // Auktionssiden har stjernen i samme cache. Ret den dér, og markér den forældet. En hentning,
  // der allerede er i gang, kan have læst ønskelisten før trykket, så den begyndes forfra.
  const { client, scope } = appRuntime();
  const queryKey = privateKey(scope(), "auctions");
  client.setQueryData<{ watchlist: Set<string> }>(queryKey, (previous) => {
    if (!previous) return previous;
    const watchlist = new Set(previous.watchlist);
    if (follow) watchlist.add(riderId);
    else watchlist.delete(riderId);
    return { ...previous, watchlist };
  }, { updatedAt: client.getQueryState(queryKey)?.dataUpdatedAt });
  const reading = client.getQueryState(queryKey)?.fetchStatus === "fetching";
  void client.invalidateQueries({ queryKey, exact: true, refetchType: reading ? "active" : "none" });
  return null;
}
