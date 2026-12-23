import { useQuery } from "@tanstack/react-query";
import { fetchPlayerFeatureFlags } from "../lib/playerFeatureFlags.js";
import { nextStatusCheck } from "../lib/seasonChangeView.ts";
import { readFailurePresentation } from "./apiQuery.ts";
import { viewerKey } from "./queryRuntime.ts";
import {
  parseSeasonChangePage, parseSeasonChangeStatus, statusBehindFlag, type SeasonChangePage, type SeasonChangeStatus,
} from "./seasonChange.ts";
import { apiRead, useDataScope } from "./useDataScope.ts";

// #9785: kontakten (off | beta | on), evalueret af serveren for den enkelte spiller.
const FLAG = "season_change_page_9785";
// Linjen til siden ændrer sig kun, når skiftet flyttes, går i gang eller er færdigt.
const STATUS_STALE_MS = 5 * 60_000;

/** Linjen på forsiden og i Kalender. Slukket kontakt og intet skifte giver null: ingen linje. En fejl ændrer intet.
 * Er kontakten slukket, spørges serveren slet ikke. */
export function useSeasonChangeStatus(): { status: SeasonChangeStatus | null; settled: boolean } {
  const { runtime, scope } = useDataScope();
  const viewerId = scope.viewerId;
  const queryKey = viewerKey(scope, "season-change:status");
  const query = useQuery({
    queryKey,
    enabled: scope.ready && viewerId !== null,
    staleTime: STATUS_STALE_MS,
    queryFn: async (context): Promise<SeasonChangeStatus | null> => {
      const flags: Record<string, boolean | undefined> = await fetchPlayerFeatureFlags();
      return statusBehindFlag(flags[FLAG], runtime.client.getQueryData<SeasonChangeStatus | null>(queryKey) ?? null,
        () => apiRead(runtime, scope, "/api/season-change/status", parseSeasonChangeStatus)(context));
    },
    refetchInterval: (current) => nextStatusCheck(current.state.data, Date.now()),
  }, runtime.client);
  return { status: query.data ?? null, settled: scope.ready && (viewerId === null || query.status !== "pending") };
}

/** Siden selv. Serveren kender kontakten, så et svar uden skifte er altid et rigtigt svar og aldrig en skjult fejl. */
export function useSeasonChangePage() {
  const { runtime, scope } = useDataScope();
  const query = useQuery<SeasonChangePage | null>({
    queryKey: viewerKey(scope, "season-change:page"),
    enabled: scope.ready && scope.viewerId !== null,
    queryFn: apiRead(runtime, scope, "/api/season-change", parseSeasonChangePage),
    refetchInterval: (current) => nextStatusCheck(current.state.data, Date.now()),
  }, runtime.client);
  const hasData = query.data !== undefined;
  const failure = readFailurePresentation(query.error, hasData);
  return {
    page: query.data ?? null,
    loading: !hasData && (query.isPending || query.isFetching),
    failed: failure === "error" || failure === "waiting",
    reload: () => { void query.refetch(); },
  };
}
