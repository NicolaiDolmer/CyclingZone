// #9514 · Kontakterne calm_inbox_9514 og season_digest_9514 (off | beta | on): ens
// beskeder og sæsonskiftets beskeder samles i Indbakken. Svaret evalueres
// server-side (GET /api/feature-flags). Fejl eller manglende svar = som i dag.
// Der huskes intet på enheden: indtil serveren har svaret, vises listen som på
// main, så et forældet "tændt" aldrig kan samle, markere eller slette flere
// beskeder end main (kontrol 5).
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";
import { digestOptionsFromFlags, type InboxDigestOptions } from "./inboxDigests.ts";

// Ældre udgaver af grenen gemte svaret her; nøglen ryddes, så intet bliver liggende.
const LEGACY_CACHE_KEY = "cz_inbox_digests_9514";

export function useInboxDigestOptions(): { options: InboxDigestOptions; settled: boolean } {
  const [state, setState] = useState<{ options: InboxDigestOptions; settled: boolean }>(() => ({ options: {}, settled: false }));
  useEffect(() => {
    let alive = true;
    try {
      globalThis.localStorage?.removeItem(LEGACY_CACHE_KEY);
    } catch {
      // catch-ok: uden lager er der intet at rydde
    }
    void fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (alive) setState({ options: digestOptionsFromFlags(flags), settled: true });
    });
    return () => { alive = false; };
  }, []);
  return state;
}
