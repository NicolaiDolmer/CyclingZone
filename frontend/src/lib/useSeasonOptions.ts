// #8419 · Saesonvaelgeren maa ikke forsvinde, fordi formplanen fejler. Normalt kommer saesonerne fra formplanens
// svar; mangler de, hentes de fra kalenderen, som den gamle Saeson brugte. Intet ekstra kald, naar alt virker.
import { useEffect, useState } from "react";
import { authHeaders } from "./supabase";
import { apiFetch } from "./apiFetch.ts";
import type { SeasonOption } from "../components/planning/seasonMatrixLenses.ts";

export function useSeasonOptions(fromPlanner: SeasonOption[] | null | undefined, plannerLoading: boolean): SeasonOption[] {
  const [fallback, setFallback] = useState<SeasonOption[]>([]);
  const missing = !plannerLoading && !fromPlanner?.length && !fallback.length;
  useEffect(() => {
    if (!missing) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const headers = await authHeaders();
        if (!headers) return;
        const res = (await apiFetch(`${import.meta.env.VITE_API_URL}/api/races/calendar`, { headers })) as { ok: boolean; data?: any };
        if (!cancelled && res.ok && Array.isArray(res.data?.availableSeasons)) setFallback(res.data.availableSeasons);
      } catch {
        // catch-ok: uden svaret mangler kun vaelgeren; selve saesonen viser sin egen fejl
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [missing]);
  return fromPlanner?.length ? fromPlanner : fallback;
}
