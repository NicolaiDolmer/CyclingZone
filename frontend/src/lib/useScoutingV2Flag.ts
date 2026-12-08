// #9119 · Kontakten til den nye spejderside (app_config-noeglen scouting_v2_9119, off|beta|on).
// Slukket (standard, under hentning og ved fejl): /scouting ser ud som foer.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";

export const SCOUTING_V2_FLAG_KEY = "scouting_v2_9119";

export function useScoutingV2Flag(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchPlayerFeatureFlags().then((all: Record<string, boolean> | null | undefined) => {
      if (!cancelled) setEnabled(all?.[SCOUTING_V2_FLAG_KEY] === true);
    }).catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);
  return enabled;
}
