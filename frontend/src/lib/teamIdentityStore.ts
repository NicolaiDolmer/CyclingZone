// #5115: the shared answer behind teamIdentities.ts, kept free of React and Supabase so it can be
// tested on its own.

export type TeamIdentity = { livery: unknown; country: string | null };
export type TeamIdentities = { enabled: boolean; loading: boolean; failed?: true; byTeam: ReadonlyMap<string, TeamIdentity> };

const LOADING: TeamIdentities = { enabled: false, loading: true, byTeam: new Map() };
const UNAVAILABLE: TeamIdentities = { enabled: false, loading: false, byTeam: new Map() };

/** Reads the answer from GET /api/teams/identities. Anything unexpected means "do not show marks". */
export function parseTeamIdentities(body: unknown): TeamIdentities {
  const { enabled, teams } = (body ?? {}) as { enabled?: unknown; teams?: unknown };
  if (enabled !== true || !Array.isArray(teams)) return UNAVAILABLE;
  return {
    enabled: true,
    loading: false,
    byTeam: new Map(teams.map((t) => [t.team_id, { livery: t.livery ?? null, country: t.country ?? null }])),
  };
}

/** Loads on the first subscriber and keeps the last good answer when a refresh fails. */
export function createTeamIdentityStore(read: () => Promise<TeamIdentities>) {
  let state = LOADING;
  let latest = 0;
  let started = false;
  const listeners = new Set<() => void>();
  const set = (next: TeamIdentities) => {
    state = next;
    listeners.forEach((listener) => listener());
  };

  async function refresh(): Promise<void> {
    started = true;
    const request = ++latest;
    try {
      const next = await read();
      if (request === latest) set(next); // an older, slower answer must not undo a save
    } catch {
      // best-effort: marks are decoration. Lists work without them, and the next page tries again.
      if (request !== latest) return;
      started = false;
      if (state.loading) set({ ...UNAVAILABLE, failed: true });
    }
  }

  return {
    refresh,
    /** Another player, or nobody, is signed in: the last answer is not theirs. */
    reset() {
      latest++;
      started = false;
      set(LOADING);
      if (listeners.size) void refresh();
    },
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!started) void refresh();
      return () => { listeners.delete(listener); };
    },
  };
}
