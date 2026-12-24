// #9447: data til den tomme ønskeliste (auktionerne lige nu + stjernen).
import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { privateKey } from "./queryRuntime.ts";
import { dropEnded, msToNextEnd, type SuggestedAuction, type SuggestedAuctions } from "./suggestedAuctions.ts";
import { appRuntime } from "./useDataScope.ts";

// Et kald, der fejler, prøves igen efter et halvt minut.
const RETRY_MS = 30_000;

/** Spillerens hold; `null` = har intet, `undefined` = kunne ikke hentes. Bevidst ikke
 *  `useDataScope`: den henter holdet igen og får saldoen i menuen til at blinke. */
async function fetchOwnTeamId(userId: string): Promise<string | null | undefined> {
  const known = appRuntime().scope();
  if (known.viewerId === userId && known.teamId) return known.teamId;
  const { data, error } = await supabase.from("teams").select("id").eq("user_id", userId).maybeSingle();
  return error ? undefined : data?.id ?? null;
}

async function fetchSuggestions(userId: string, limit: number): Promise<SuggestedAuctions | null> {
  const ownTeamId = await fetchOwnTeamId(userId);
  if (ownTeamId === undefined) return null;
  let query = supabase
    .from("auctions")
    .select(
      "id, current_price, current_bidder_id, calculated_end, rider:rider_id!inner(id, firstname, lastname, birthdate, nationality_code, primary_type, secondary_type)",
      { count: "exact" },
    )
    .in("status", ["active", "extended"])
    .gt("calculated_end", new Date().toISOString());
  // Egne ryttere er ikke et forslag. Filteret ligger i databasen, så antallet passer.
  // Det går på rytterens hold: på en fri rytter er `seller_team_id` den, der startede
  // auktionen, og ikke en ejer.
  if (ownTeamId) query = query.or(`team_id.is.null,team_id.neq.${ownTeamId}`, { referencedTable: "rider" });
  const { data, count, error } = await query
    .order("calculated_end", { ascending: true })
    .limit(limit);
  if (error) return null;
  const auctions = ((data ?? []) as unknown as SuggestedAuction[]).filter((a) => a.rider);
  return { auctions, total: count ?? auctions.length };
}

/** `null`, indtil der er svaret. Fejler det første kald, er listen tom (siden viser
 *  den rolige linje). Når en auktion slutter, falder den ud, og listen hentes igen:
 *  næste auktion rykker op, og en forlænget auktion kommer tilbage med sin nye tid. */
export function useSuggestedAuctions(userId: string, limit: number): SuggestedAuctions | null {
  const [result, setResult] = useState<SuggestedAuctions | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown: SuggestedAuctions = { auctions: [], total: 0 };
    const show = (next: SuggestedAuctions) => { shown = next; setResult(next); };
    const load = async () => {
      const fresh = await fetchSuggestions(userId, limit);
      if (!alive) return;
      show(fresh ?? dropEnded(shown, Date.now()));
      const wait = msToNextEnd(shown.auctions, Date.now());
      if (!fresh) timer = setTimeout(refresh, wait === null ? RETRY_MS : Math.min(wait, RETRY_MS));
      else if (wait !== null) timer = setTimeout(refresh, wait);
    };
    const refresh = () => {
      show(dropEnded(shown, Date.now()));
      void load();
    };
    void load();
    return () => { alive = false; clearTimeout(timer); };
  }, [userId, limit]);
  return result;
}

/** Tilføj eller fjern fra ønskelisten; returnerer fejlbeskeden, ellers null. */
export async function setFollowing(userId: string, riderId: string, follow: boolean): Promise<string | null> {
  const { error } = follow
    ? await supabase.from("rider_watchlist").insert({ user_id: userId, rider_id: riderId })
    : await supabase.from("rider_watchlist").delete().eq("user_id", userId).eq("rider_id", riderId);
  if (error) return error.message;
  // Auktionssiden har stjernen i sin cache: markér den forældet, så den hentes igen.
  const runtime = appRuntime();
  void runtime.client.invalidateQueries({ queryKey: privateKey(runtime.scope(), "auctions"), exact: true });
  return null;
}
