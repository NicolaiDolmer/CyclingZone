// #8875 · Kontakten auctions_cross_season_8875 (binært: kun "on"). Reglerne og rundvisningen på
// Finanser skifter tekst med den. null = svaret er ikke kommet endnu. Fejl = off, som i dag.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";

export const AUCTIONS_CROSS_SEASON_FLAG_KEY = "auctions_cross_season_8875";

export function useAuctionsCrossSeason(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (alive) setEnabled(flags?.[AUCTIONS_CROSS_SEASON_FLAG_KEY] === true);
    });
    return () => { alive = false; };
  }, []);
  return enabled;
}
