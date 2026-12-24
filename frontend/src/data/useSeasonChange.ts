import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchPlayerFeatureFlags } from "../lib/playerFeatureFlags.js";
import { readSeasonChangeHint, writeSeasonChangeHint } from "../lib/seasonChangeHint.ts";
import { nextStatusCheck } from "../lib/seasonChangeView.ts";
import { readFailurePresentation } from "./apiQuery.ts";
import { viewerKey } from "./queryRuntime.ts";
import {
  parseSeasonChangePage, parseSeasonChangeStatus, statusBehindFlag, type SeasonChangePage, type SeasonChangeStatus,
} from "./seasonChange.ts";
import { apiRead, useViewerScope } from "./useDataScope.ts";

// #9785: kontakten (off | beta | on), evalueret af serveren for den enkelte spiller.
const FLAG = "season_change_page_9785";
// Linjen til siden ændrer sig kun, når skiftet flyttes, går i gang eller er færdigt.
const STATUS_STALE_MS = 5 * 60_000;

/** Linjen på forsiden og i Kalender. Slukket kontakt og intet skifte giver null: ingen linje. En fejl lader det
 * gamle svar stå. Er kontakten slukket, spørges serveren slet ikke. `expected` er det huskede skifte, mens svaret
 * hentes: kun til at holde plads med, aldrig til at vise. */
export function useSeasonChangeStatus(): { status: SeasonChangeStatus | null; settled: boolean; expected: SeasonChangeStatus | null } {
  const { runtime, scope } = useViewerScope();
  const viewerId = scope.viewerId;
  const query = useQuery({
    queryKey: viewerKey(scope, "season-change:status"),
    enabled: scope.ready && viewerId !== null,
    staleTime: STATUS_STALE_MS,
    queryFn: async (context): Promise<SeasonChangeStatus | null> => {
      const flags: Record<string, boolean | undefined> = await fetchPlayerFeatureFlags();
      return statusBehindFlag(flags[FLAG], () => apiRead(runtime, scope, "/api/season-change/status", parseSeasonChangeStatus)(context));
    },
    refetchInterval: (current) => nextStatusCheck(current.state.data, Date.now()),
  }, runtime.client);
  const answer = query.data;
  useEffect(() => {
    if (viewerId !== null && answer !== undefined) writeSeasonChangeHint(viewerId, answer);
  }, [viewerId, answer]);
  const [openedAt] = useState(() => Date.now());
  const hint = useMemo(() => readSeasonChangeHint(viewerId, openedAt), [viewerId, openedAt]);
  const settled = scope.ready && (viewerId === null || query.status !== "pending");
  return { status: answer ?? null, settled, expected: settled ? null : hint };
}

/** Siden selv. Serveren kender kontakten, så et svar uden skifte er altid et rigtigt svar og aldrig en skjult fejl. */
export function useSeasonChangePage() {
  const { runtime, scope } = useViewerScope();
  const query = useQuery<SeasonChangePage | null>({
    queryKey: viewerKey(scope, "season-change:page"),
    enabled: scope.ready && scope.viewerId !== null,
    // Mange opslag på serveren: hent igen, når spilleren kommer tilbage fra fx Kontrakter, men ikke hver gang fanen får fokus.
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: apiRead(runtime, scope, "/api/season-change", parseSeasonChangePage),
    refetchInterval: (current) => nextStatusCheck(current.state.data, Date.now()),
  }, runtime.client);
  const hasData = query.data !== undefined;
  const failure = readFailurePresentation(query.error, hasData);
  return {
    page: query.data ?? null,
    loading: !hasData && (query.isPending || query.isFetching),
    failed: failure === "error" || failure === "waiting",
    reloading: query.isFetching,
    reload: () => { void query.refetch(); },
  };
}
