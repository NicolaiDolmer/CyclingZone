// #9514 · Kontakten calm_inbox_9514 (off | beta | on): ens beskeder samles i
// Indbakken. Svaret evalueres server-side (GET /api/feature-flags). Fejl eller
// manglende svar = som i dag. Det sidst kendte svar huskes på enheden, så listen
// ikke først vises spredt og så samles; serverens svar vinder altid.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";
import { CALM_INBOX_FLAG_KEY, digestOptionsFromFlags, type InboxDigestOptions } from "./inboxDigests.ts";

const CACHE_KEY = "cz_inbox_digests_9514";

function readCached(): InboxDigestOptions {
  try {
    return digestOptionsFromFlags(JSON.parse(globalThis.localStorage?.getItem(CACHE_KEY) ?? "null"));
  } catch {
    return {}; // catch-ok: uden lager vises listen som i dag, til svaret er hentet
  }
}

function writeCached(flags: Record<string, unknown>): void {
  try {
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify({ [CALM_INBOX_FLAG_KEY]: flags[CALM_INBOX_FLAG_KEY] === true }));
  } catch {
    // catch-ok: kun en bekvemmelighed
  }
}

// `settled` er sand, når serverens svar er kommet. Indtil da er det gemte svar
// kun til visning: en handling, der rammer flere beskeder end på main (fx at
// markere en samlet linje som læst), må først ske, når serveren har svaret.
export function useInboxDigestOptions(): { options: InboxDigestOptions; settled: boolean } {
  const [state, setState] = useState(() => ({ options: readCached(), settled: false }));
  useEffect(() => {
    let alive = true;
    void fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      writeCached(flags);
      if (alive) setState({ options: digestOptionsFromFlags(flags), settled: true });
    });
    return () => { alive = false; };
  }, []);
  return state;
}
