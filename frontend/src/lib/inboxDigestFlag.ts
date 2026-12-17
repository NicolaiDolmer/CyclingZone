// #9514 · Kontakterne calm_inbox_9514 og season_digest_9514 (off | beta | on): ens
// beskeder og sæsonskiftets beskeder samles i Indbakken. Svaret evalueres server-side (GET /api/feature-flags). Fejl eller
// manglende svar = som i dag. Det sidst kendte svar huskes på enheden, så listen
// ikke først vises spredt og så samles; serverens svar vinder altid.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";
import { CALM_INBOX_FLAG_KEY, SEASON_DIGEST_FLAG_KEY, digestOptionsFromFlags, type InboxDigestOptions } from "./inboxDigests.ts";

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
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(
      [CALM_INBOX_FLAG_KEY, SEASON_DIGEST_FLAG_KEY].map((key) => [key, flags[key] === true]),
    )));
  } catch {
    // catch-ok: kun en bekvemmelighed
  }
}

export function useInboxDigestOptions(): InboxDigestOptions {
  const [options, setOptions] = useState(readCached);
  useEffect(() => {
    let alive = true;
    void fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      writeCached(flags);
      if (alive) setOptions(digestOptionsFromFlags(flags));
    });
    return () => { alive = false; };
  }, []);
  return options;
}
