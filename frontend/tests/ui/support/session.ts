// #9085 · En indlogget spiller i prøverne.
//
// Bruges sådan, øverst i en prøvefil (vi.mock løftes op over importerne):
//   vi.mock("../../src/lib/supabase.ts", async (original) =>
//     (await import("./support/session.ts")).signedIn(await original()));
//
// Kun sessionen byttes ud. Selve klienten (`supabase.from(...)`) er den rigtige
// og taler med DB-adressen fra vitest.config.ts, som MSW svarer for. Nogle
// hooks spørger klienten direkte (`supabase.auth.getSession()`), andre går gennem
// modulets hjælpere; begge veje giver samme session.
export const TEST_USER_ID = "user-1";
export const TEST_TOKEN = "test-access-token";

type AuthLike = { auth: { getSession: () => Promise<unknown> } };

export function signedIn<T extends { supabase: unknown }>(original: T): T {
  const session = { access_token: TEST_TOKEN, user: { id: TEST_USER_ID } };
  const getSession = async () => ({ data: { session }, error: null });
  (original.supabase as AuthLike).auth.getSession = getSession;
  return {
    ...original,
    getSession,
    authHeaders: async ({ json = true }: { json?: boolean } = {}) =>
      json
        ? { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" }
        : { Authorization: `Bearer ${TEST_TOKEN}` },
  };
}
