// #5115: what the "Team look" page reads and saves.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../lib/apiFetch.ts";
import { supabase } from "../lib/supabase.ts";
import type { KitSponsors } from "../components/teamArt/TeamArt.tsx";
import { rowsAround, type LookDraft, type OwnIdentity } from "../lib/teamLook.ts";
import { refreshTeamIdentities } from "../lib/teamIdentities.ts";
import { parseApiResult, record } from "./apiQuery.ts";
import { publicKey } from "./queryKeys.ts";
import { privateKey, viewerKey } from "./queryRuntime.ts";
import { scopedHeaders, useDataScope } from "./useDataScope.ts";

export type TeamLookAnswer = { identity: OwnIdentity; sponsors: KitSponsors };
export type StandingRow = { team_id: string; name: string; points: number };

const URL = "/api/teams/my/identity";

async function readStandings(poolId: number, signal: AbortSignal): Promise<StandingRow[]> {
  const season = await supabase.from("seasons").select("id").eq("status", "active").abortSignal(signal).maybeSingle();
  if (season.error) throw season.error;
  if (!season.data) return [];
  const teams = await supabase.from("teams").select("id, name").eq("league_division_id", poolId)
    .eq("is_test_account", false).eq("is_frozen", false).order("name").limit(100).abortSignal(signal);
  if (teams.error) throw teams.error;
  const { data, error } = await supabase.from("season_standings").select("team_id, total_points, penalty_points")
    .eq("season_id", season.data.id).in("team_id", teams.data.map((team) => team.id)).limit(100).abortSignal(signal);
  if (error) throw error;
  // The same order as the standings page: penalty points taken off, a team without a row has 0, and
  // teams with the same points stand by name.
  const points = new Map(data.map((row) => [row.team_id, (row.total_points ?? 0) - (row.penalty_points ?? 0)]));
  return teams.data.map((team) => ({ team_id: team.id, name: team.name, points: points.get(team.id) ?? 0 }))
    .sort((a, b) => b.points - a.points);
}

async function readCountries(): Promise<string[]> {
  const { data, error } = await supabase.from("countries").select("iso2").eq("is_active", true).limit(400);
  if (error) throw error;
  return data.map((row) => row.iso2);
}

/** `enabled` is the switch: nothing is asked for while the page is closed. */
export function useTeamLookData(enabled: boolean) {
  const { runtime, scope, team, ready } = useDataScope();
  const lookKey = viewerKey(scope, "team-look");
  const look = useQuery({
    queryKey: lookKey,
    enabled: enabled && scope.ready && scope.viewerId !== null,
    refetchOnMount: "always", // the team can have a new name
    queryFn: async (): Promise<TeamLookAnswer> => {
      const headers = await scopedHeaders(runtime, scope, false);
      return parseApiResult(await apiFetch(URL, { headers }), (body) => {
        const { identity, sponsors } = record(body);
        return { identity: record(identity) as unknown as OwnIdentity, sponsors: record(sponsors) as KitSponsors };
      });
    },
  }, runtime.client);

  const poolId = team?.league_division_id ?? null;
  const standings = useQuery({
    queryKey: privateKey(scope, "team-look:standings", poolId),
    enabled: enabled && ready && poolId !== null,
    queryFn: ({ signal }) => readStandings(poolId as number, signal),
  }, runtime.client);
  const countries = useQuery({ queryKey: publicKey("countries"), enabled, queryFn: readCountries, staleTime: Infinity }, runtime.client);

  /** Saves the changes. Returns null when it went well, else the server's answer for resolveApiError. */
  async function save(change: Partial<LookDraft>): Promise<null | Record<string, unknown>> {
    const headers = await scopedHeaders(runtime, scope);
    // An answer that is already on its way holds the old look and must not land on top of the new one.
    await runtime.client.cancelQueries({ queryKey: lookKey });
    const res = await apiFetch(URL, { method: "PUT", headers, body: JSON.stringify({ ...change, version: look.data?.identity.version }) });
    if (!res.ok) {
      // Changed in another tab: fetch what is there now, so the next save is made on top of it.
      if (res.status === 409) await look.refetch();
      return (res.data ?? {}) as Record<string, unknown>;
    }
    const { identity } = record(res.data);
    runtime.client.setQueryData<TeamLookAnswer>(lookKey, (old) => old && { ...old, identity: identity as OwnIdentity });
    void refreshTeamIdentities();
    return null;
  }

  return {
    answer: look.data ?? null,
    error: look.error,
    reload: () => { void look.refetch(); },
    division: team?.division ?? null,
    neighbours: team ? rowsAround(standings.data ?? [], team.id) : [],
    countries: countries.data ?? [],
    countriesFailed: countries.isError,
    reloadCountries: () => { void countries.refetch(); },
    save,
  };
}
