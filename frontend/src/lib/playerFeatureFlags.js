// #4948 · Klient til GET /api/feature-flags: det globale, allowlistede svar paa
// "er denne funktion taendt for mig?" (backend/api/featureFlagsApi.js).
//
// Virker ogsaa uden login (/help er offentlig): uden session sendes kaldet
// uden Authorization-header og besvares som for en anonym spiller. Med session
// sendes tokenet, saa en beta-tester ogsaa ser beta-stadiet.
//
// Aldrig blokerende og aldrig kastende: ethvert fejlsvar giver {} = alt off,
// samme fail-safe som serverens evaluateFlagStage.
import { readPlayerFeatureFlags } from "./featureFlagRequests.ts";
import { authHeaders } from "./supabase";

/** @returns {Promise<Record<string, boolean>>} */
export async function fetchPlayerFeatureFlags() {
  return (await fetchKnownPlayerFeatureFlags()) ?? {};
}

/**
 * Som ovenfor, men null, naar kontakterne ikke kunne laeses: "ukendt" er ikke det samme som "slukket" (#8419).
 * @returns {Promise<Record<string, boolean> | null>}
 */
export async function fetchKnownPlayerFeatureFlags() {
  try {
    return await readPlayerFeatureFlags((await authHeaders({ json: false })) ?? {});
  } catch {
    // catch-ok: uden svar er kontakterne ukendte; kalderen vaelger, hvad det betyder.
    return null;
  }
}
