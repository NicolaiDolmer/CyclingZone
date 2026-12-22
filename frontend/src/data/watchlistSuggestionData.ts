// #9447: data til den tomme ønskeliste (auktionerne lige nu + stjernen).
import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { privateKey } from "./queryRuntime.ts";
import { appRuntime } from "./useDataScope.ts";

export interface SuggestedRider {
  id: string;
  firstname: string | null;
  lastname: string | null;
  birthdate: string | null;
  nationality_code: string | null;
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

/** `null`, indtil der er svaret. En fejl giver en tom liste (siden viser den rolige linje). */
export function useSuggestedAuctions(limit: number): SuggestedAuctions | null {
  const [result, setResult] = useState<SuggestedAuctions | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data, count, error } = await supabase
        .from("auctions")
        .select(
          "id, current_price, current_bidder_id, calculated_end, rider:rider_id(id, firstname, lastname, birthdate, nationality_code)",
          { count: "exact" },
        )
        .in("status", ["active", "extended"])
        .gt("calculated_end", new Date().toISOString())
        .order("calculated_end", { ascending: true })
        .limit(limit);
      if (!alive) return;
      const auctions = error ? [] : ((data ?? []) as unknown as SuggestedAuction[]).filter((a) => a.rider);
      setResult({ auctions, total: count ?? auctions.length });
    })();
    return () => { alive = false; };
  }, [limit]);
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
