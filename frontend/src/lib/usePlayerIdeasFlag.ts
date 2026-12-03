// #6923 · Kontakten til spillernes roadmap-idéer (app_config-noeglen player_ideas_6923, off|beta|on).
//
// Serveren evaluerer off|beta|on mod viewerens beta-status (GET /api/feature-flags). Standard er
// slukket: uden raekke, ved fejl og under hentningen vises hverken formular, foelg eller detaljer,
// og der kaldes ingen idé-RPC'er. Databasen haandhaever samme raekke selv (community_ideas.intake_stage),
// saa en klient der springer kontakten over, kan stadig ikke indsende.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";

export const PLAYER_IDEAS_FLAG_KEY = "player_ideas_6923";

/** @returns true kun naar kontakten er taendt for denne spiller; false under hentning og ved fejl. */
export function usePlayerIdeasFlag(): boolean {
  return usePlayerIdeasFlagState() === true;
}

/** @returns null under hentning, ellers om kontakten er taendt (fejl = slukket). */
export function usePlayerIdeasFlagState(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchPlayerFeatureFlags().then((all: Record<string, boolean> | null | undefined) => {
      if (!cancelled) setEnabled(all?.[PLAYER_IDEAS_FLAG_KEY] === true);
    }).catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);
  return enabled;
}
