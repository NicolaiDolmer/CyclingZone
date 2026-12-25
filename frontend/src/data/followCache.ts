// #9447: stjernen på den tomme ønskeliste retter auktionssidens ønskeliste i samme cache.
import { privateKey, type DataRuntime } from "./queryRuntime.ts";

/** `viewerId` er den konto, der trykkede. Er der skiftet konto, mens trykket blev gemt,
 *  røres den nye kontos ønskeliste ikke. */
export function applyFollow({ client, scope }: DataRuntime, viewerId: string | null, riderId: string, follow: boolean) {
  if (scope().viewerId !== viewerId) return;
  // Ret stjernen, og markér listen forældet. En hentning, der allerede er i gang, kan have
  // læst ønskelisten før trykket, så den begyndes forfra.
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
}
