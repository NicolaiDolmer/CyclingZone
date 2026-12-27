// #9951 · Data til taktikknappen på løbssiden: hvilke etaper har en gemt plan, og kan
// holdet stadig vælge ryttere. Ukendt (henter eller fejlede) er aldrig "intet gemt".
import { useEffect, useState } from "react";
import { authHeaders } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts";
import { fetchTeamOrders } from "../lib/tacticsOrdersAdapter.js";
import { canPickRidersFrom, v6SavedStages } from "../components/race/v6/racePageV6Model.ts";

const API = import.meta.env.VITE_API_URL;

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

/** Kun spurgt, når holdet ingen ryttere har i et løb der ikke er startet. Ukendt = false. */
export function useCanPickRiders(raceId: string | null | undefined, enabled: boolean): boolean {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !raceId) return undefined;
    let alive = true;
    (async () => {
      const headers = await authHeaders({ json: false });
      if (!headers) return;
      const res = await apiFetch(`${API}/api/races/${raceId}/selection`, { headers });
      if (alive) setOpen(res.ok && canPickRidersFrom(res.data) ? raceId : null);
    })().catch(() => { /* catch-ok: uden svar ingen knap */ });
    return () => { alive = false; };
  }, [raceId, enabled]);
  return enabled && open === raceId;
}
