// #9951 · Kan holdet stadig udtage ryttere til løbet? Taktikknappen må ikke føre til et låst panel.
//
// Løbssiden er ikke flyttet til Query endnu (docs/FRONTEND_DATA_RULES.md), så hooken holder selv
// svaret; kaldet bor her, så siden ikke selv henter.
import { useEffect, useState } from "react";
import { authHeaders } from "../lib/supabase.ts";
import { apiFetch } from "../lib/apiFetch.ts";
import { canPickRidersFrom } from "../components/race/v6/racePageV6Model.ts";

/** Kun spurgt, når holdet mangler ryttere i et løb der ikke er startet (lacksRiders). Ukendt = false. */
export function useCanPickRiders(raceId: string | null | undefined, enabled: boolean): boolean {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !raceId) return undefined;
    let alive = true;
    (async () => {
      const headers = await authHeaders({ json: false });
      if (!headers) return;
      const res = await apiFetch(`/api/races/${raceId}/selection`, { headers }, { source: "race-can-pick-riders" });
      if (alive) setOpen(res.ok && canPickRidersFrom(res.data) ? raceId : null);
    })().catch(() => { /* catch-ok: uden svar ingen knap */ });
    // Bliver der spurgt igen, gælder det gamle svar ikke: ingen knap, før det nye er her.
    return () => { alive = false; setOpen(null); };
  }, [raceId, enabled]);
  return enabled && open === raceId;
}
