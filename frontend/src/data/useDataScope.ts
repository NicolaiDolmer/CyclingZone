import { useEffect, useSyncExternalStore } from "react";
import { useQuery, notifyManager } from "@tanstack/react-query";
import { supabase } from "../lib/supabase.ts";
import { createDataRuntime, createServerDataRuntime, frameScheduler, viewerKey, type DataRuntime, type DataScope } from "./queryRuntime.ts";
import { DataError } from "./apiQuery.ts";
import { installTransferListingsQueryOwner } from "./transferListingsOwner.ts";
import { createApiRead } from "./apiRead.ts";

// #6494: one lazily created browser runtime shared by every migrated page. It is only
// created when a migrated page renders, so the public landing/prerender graph never loads
// Query. On the server each call gets its own runtime, so private data is never shared.
// That runtime arms no GC timers, so the prerender process can exit (#9389).
let browserRuntime: DataRuntime | undefined;

export function appRuntime(): DataRuntime {
  if (typeof window === "undefined") return createServerDataRuntime();
  if (browserRuntime) return browserRuntime;
  const runtime = createDataRuntime();
  browserRuntime = runtime;
  // #6494: deliver observer updates once per frame. A page with many resources (the Dashboard
  // has ~25) otherwise re-renders once per answer as they land in separate ticks; measured on a
  // throttled mobile profile that doubled main-thread blocking. One pending flush coalesces
  // every batch; a timer backs up the frame so a hidden tab (no frames) keeps loading.
  if (typeof window.requestAnimationFrame === "function") notifyManager.setScheduler(frameScheduler());
  // Kept mounted for the app's lifetime so focus/reconnect refresh keeps working between pages.
  runtime.client.mount();
  installTransferListingsQueryOwner(runtime, () => scopedHeaders(runtime, runtime.scope(), false));
  let authEvent = 0;
  supabase.auth.onAuthStateChange((_event, session) => {
    authEvent += 1;
    runtime.setViewer(session?.user?.id ?? null);
  });
  const initialEvent = authEvent;
  void supabase.auth.getSession().then(({ data }) => {
    if (initialEvent === authEvent) runtime.setViewer(data.session?.user?.id ?? null);
  });
  return runtime;
}

/** The scope without the team read, for resources that only need the viewer. Mounting `useDataScope` can refetch
 * the shared team, and until that lands every balance surface shows the raw balance (#8357, #9785). */
export function useViewerScope() {
  const runtime = appRuntime();
  return { runtime, scope: useSyncExternalStore(runtime.subscribe, runtime.scope, runtime.scope) };
}

/** Viewer/team scope for migrated pages. Renders inside DataProvider; the client is also
 * passed explicitly so a hook never silently binds to a different QueryClient.
 * `refetchTeamOnMount: false` reuses a known team instead of refetching a stale one (#9447). */
export function useDataScope({ refetchTeamOnMount = true }: { refetchTeamOnMount?: boolean } = {}) {
  const { runtime, scope } = useViewerScope();
  const viewerId = scope.viewerId;
  const team = useQuery({
    queryKey: viewerKey(scope, "team"),
    enabled: scope.ready && viewerId !== null,
    refetchOnMount: refetchTeamOnMount,
    queryFn: async ({ signal }) => {
      const revision = await runtime.beforeRead(signal);
      const { data, error } = await supabase.from("teams").select("*").eq("user_id", viewerId ?? "").abortSignal(signal).maybeSingle();
      if (error) throw error;
      runtime.assertReadCurrent(scope, revision);
      return data;
    },
  }, runtime.client);
  useEffect(() => {
    if (team.data !== undefined) runtime.setTeam(team.data?.id ?? null);
  }, [runtime, team.data]);
  return {
    runtime,
    scope,
    team: team.data && scope.teamId === team.data.id ? team.data : null,
    ready: scope.ready && team.data !== undefined && scope.teamId === (team.data?.id ?? null),
    // Still loading until the scope carries the fetched team: between the team answer and the
    // setTeam effect `ready` is false, and a page must not read that frame as "settled, no data".
    bootstrapLoading: !scope.ready || (viewerId !== null && (team.isPending
      || (team.data !== undefined && scope.teamId !== (team.data?.id ?? null)))),
    error: team.error,
    teamRefreshing: team.fetchStatus !== "idle",
  };
}

export async function scopedHeaders(runtime: DataRuntime, captured: DataScope, json = true): Promise<Record<string, string>> {
  runtime.assertCurrent(captured);
  const { data } = await supabase.auth.getSession();
  runtime.assertCurrent(captured);
  const session = data.session;
  if (!session?.access_token || session.user.id !== captured.viewerId) throw new DataError("unauthorized", 401);
  return json ? { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" } : { Authorization: `Bearer ${session.access_token}` };
}

/** #6494: fælles queryFn for backend-læsninger (auth for den fangede viewer, afbrydelse,
 * skrivebarriere). Se apiRead.ts. */
export const apiRead = createApiRead({ headers: (runtime, captured) => scopedHeaders(runtime, captured, false) });

export function invalidateScope(runtime: DataRuntime, scope: DataScope) {
  runtime.assertCurrent(scope);
  return runtime.resync(scope);
}
