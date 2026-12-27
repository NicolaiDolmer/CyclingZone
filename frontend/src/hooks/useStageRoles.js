// useStageRoles — GET /api/races/:raceId/stage-roles for løbssidens faner (#4613).
//
// Overblik-fanen (hvad er stadig åbent?) og Hold-fanen (hvem kører, med hvilken
// rolle) læser samme svar. Én hook i stedet for to næsten-ens fetch-blokke, med
// den samme tre-tilstands-kontrakt resten af fladerne bruger:
//
//   null   henter endnu
//   false  hentningen fejlede — vis en fejl + prøv igen, ALDRIG en tom tilstand
//          der ligner "intet sat" (#2849's silent-degradation-fund)
//   objekt svaret
//
// Fanerne er monteret én ad gangen, så det er ét kald pr. fane-skift, ikke to
// samtidige.

import { useState, useEffect, useCallback, useRef } from "react";
import { authHeaders } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej

const API = import.meta.env.VITE_API_URL;

export function useStageRoles(raceId, { skip = false } = {}) {
  const [data, setData] = useState(/** @type {any} */ (null));

  // Svaret, eller false når det ikke kunne hentes (dækker også limited/unauthorized/networkError).
  const read = useCallback(async () => {
    try {
      const headers = await authHeaders({ json: false });
      if (!headers) return false;
      const res = await apiFetch(`${API}/api/races/${raceId}/stage-roles`, { headers });
      return res.ok ? res.data : false;
    } catch {
      return false;
    }
  }, [raceId]);

  const load = useCallback(async () => { setData(await read()); }, [read]);

  // #9951: stille genhentning efter et gem (roller eller udtagelse). Det kendte svar står,
  // indtil der kommer et nyt; en fejl rører intet. Et svar til et andet løb kasseres.
  const raceRef = useRef(raceId);
  useEffect(() => { raceRef.current = raceId; }, [raceId]);
  const refresh = useCallback(async () => {
    const next = await read();
    if (next && raceRef.current === raceId) setData(next);
  }, [raceId, read]);

  useEffect(() => {
    if (skip) return;
    setData(null);
    load();
  }, [skip, load]);

  return { data, reload: load, refresh };
}
