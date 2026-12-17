// #9085 · En indlogget spiller i prøverne.
//
// Bruges sådan, øverst i en prøvefil (vi.mock løftes op over importerne):
//   vi.mock("../../src/lib/supabase.ts", async (original) =>
//     (await import("./support/session.ts")).signedIn(await original()));
//
// Kun sessionen byttes ud. Selve klienten (`supabase.from(...)`) er den rigtige
// og taler med DB-adressen fra vitest.config.ts, som MSW svarer for.
export const TEST_USER_ID = "user-1";
export const TEST_TOKEN = "test-access-token";

export function signedIn<T extends object>(original: T): T {
  const session = { access_token: TEST_TOKEN, user: { id: TEST_USER_ID } };
  return {
    ...original,
    getSession: async () => ({ data: { session }, error: null }),
    authHeaders: async ({ json = true }: { json?: boolean } = {}) =>
      json
        ? { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" }
        : { Authorization: `Bearer ${TEST_TOKEN}` },
  };
}
