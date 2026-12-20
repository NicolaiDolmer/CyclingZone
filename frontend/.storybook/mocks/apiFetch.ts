// Storybook-attrap for src/lib/apiFetch.ts (#9329).
// Kataloget må aldrig tale med den rigtige server: tabellens kolonnevalg
// (/api/me/ui-prefs) svares her, og alt andet findes ikke.
import type { ApiFetchResult } from "../../src/lib/apiFetch.ts";

export async function apiFetch(path: string): Promise<ApiFetchResult> {
  const known = path === "/api/me/ui-prefs";
  return { ok: known, status: known ? 200 : 404, data: known ? { prefs: {}, available: true } : null } as unknown as ApiFetchResult;
}
