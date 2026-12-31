// #9447 · Kontakten empty_states_9447 (off | beta | on) for de nye tomme sider
// (ejer 22/12, Fælles 5): rigtigt indhold, ellers én rolig linje med grå knap.
// Svaret evalueres server-side (GET /api/feature-flags). Fejl eller manglende
// svar = off, så siderne ser ud som i dag.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";
import { FLAG_WAIT_CAP_MS } from "./tanstackTableEngine.ts";

export const EMPTY_STATES_FLAG_KEY = "empty_states_9447";

/** `null`, indtil serveren har svaret (en tom side må ikke blinke gammel udgave
 *  først), dog højst FLAG_WAIT_CAP_MS: et hængende kald må ikke holde siden tom. */
export function useEmptyStatesEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const cap = setTimeout(() => setEnabled((current) => current ?? false), FLAG_WAIT_CAP_MS);
    void fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (alive) setEnabled(flags?.[EMPTY_STATES_FLAG_KEY] === true);
    });
    return () => { alive = false; clearTimeout(cap); };
  }, []);
  return enabled;
}
