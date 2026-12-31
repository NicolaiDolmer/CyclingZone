// #9951 · Data til taktikknappen på løbssiden: hvilke etaper har en gemt plan.
// Ukendt (henter eller fejlede) er aldrig "intet gemt".
import { useEffect, useState } from "react";
import { fetchTeamOrders } from "../lib/tacticsOrdersAdapter.js";
import { v6SavedStages } from "../components/race/v6/racePageV6Model.ts";

/** #7865 (valg 21): etaper med en gemt plan (team-orders), hentet igen når `refreshKey` skifter. null = ukendt. */
export function useSavedStages(raceId: string | null, enabled: boolean, refreshKey: string): Set<number> | null {
  const [saved, setSaved] = useState<{ raceId: string; stages: Set<number> } | null>(null);
  useEffect(() => {
    if (!enabled || !raceId) return undefined;
    let alive = true;
    fetchTeamOrders({ raceId })
      .then((ctx) => {
        const stages = v6SavedStages(ctx);
        if (alive && stages) setSaved({ raceId, stages });
      })
      .catch(() => { /* catch-ok: ukendt tilstand = intet ord i cellen og neutral knap, aldrig et gæt */ });
    return () => { alive = false; };
  }, [raceId, enabled, refreshKey]);
  return enabled && saved && saved.raceId === raceId ? saved.stages : null;
}
