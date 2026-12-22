// #5115: which teams have chosen their own look or country. One request per page load, shared by every
// list that shows a team mark (same idea as useFounderTeams.js). Teams that are not in the answer have
// not chosen; resolveLivery() derives their look from the team id, so nothing is missing.
//
// Call refreshTeamIdentities() after a save, so the player's own team changes everywhere at once.

import { useSyncExternalStore } from "react";
import { apiFetch } from "./apiFetch.ts";
import { authHeaders, supabase } from "./supabase.js";
import { createTeamIdentityStore, parseTeamIdentities, type TeamIdentities } from "./teamIdentityStore.ts";
import { resolveLivery } from "./teamIdentity.ts";

async function load(): Promise<TeamIdentities> {
  const headers = await authHeaders({ json: false });
  if (!headers) throw new Error("team identities: not signed in"); // asked again after sign-in
  const res = await apiFetch("/api/teams/identities", { headers });
  if (!res.ok) throw new Error(`team identities: ${res.status}`);
  return parseTeamIdentities(res.data);
}

const store = createTeamIdentityStore(load);
export const refreshTeamIdentities = store.refresh;

// Signing in or out does not reload the page, and the switch can be open for one player only (beta).
let viewer: string | null | undefined;
supabase.auth.onAuthStateChange((_event, session) => {
  const next = session?.user?.id ?? null;
  if (viewer !== undefined && viewer !== next) store.reset();
  viewer = next;
});

export function useTeamIdentities(): TeamIdentities {
  return useSyncExternalStore(store.subscribe, store.get);
}

/** The look to draw for one team, or null while marks are off or loading. */
export function useTeamLivery(teamId: string | null | undefined, teamName: string | null | undefined) {
  const { enabled, byTeam } = useTeamIdentities();
  if (!enabled || !teamId || !teamName) return null;
  return resolveLivery(teamId, teamName, byTeam.get(teamId)?.livery);
}
