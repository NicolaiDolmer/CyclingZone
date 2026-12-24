// #9447 · Læser kontakten titles_tabcounts_9447 for viewer. Serveren evaluerer
// off|beta|on (GET /api/feature-flags); under hentningen og ved fejl er den slukket.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { readPlayerFeatureFlags } from "./featureFlagRequests.ts";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";
import { TITLES_TABCOUNTS_FLAG_KEY, menuEntryFor } from "./titlesTabCounts.ts";

export function useTitlesTabCounts(): boolean {
  // peek(): et allerede hentet svar gælder fra første billede ved sideskift.
  const [on, setOn] = useState(() => readPlayerFeatureFlags.peek()?.[TITLES_TABCOUNTS_FLAG_KEY] === true);
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (alive) setOn(flags?.[TITLES_TABCOUNTS_FLAG_KEY] === true);
    });
    return () => { alive = false; };
  }, []);
  return on;
}

/** Menuens ord for den aktuelle side, eller null (slukket, eller siden beholder sit navn). */
export function useMenuHeading(): { title: string; keepTitle: boolean } | null {
  const on = useTitlesTabCounts();
  const { pathname, search } = useLocation();
  const { t } = useTranslation("common");
  if (!on) return null;
  const entry = menuEntryFor(pathname, search);
  return entry ? { title: t(`nav.item.${entry.key}`), keepTitle: entry.keepTitle } : null;
}
