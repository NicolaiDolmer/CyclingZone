import { apiUrl } from "./apiBase.ts";

const TIMEOUT_MS = 5000;

/**
 * Er holdnavnet optaget? Kun en hjælp, før kontoen oprettes: kan der ikke svares, går oprettelsen videre,
 * og serveren afgør det, når holdet laves.
 */
export async function isTeamNameTaken(name: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(apiUrl(`/api/public/team-name?${new URLSearchParams({ name })}`), { signal: abort.signal });
    if (!res.ok) return false;
    return ((await res.json()) as { taken?: unknown } | null)?.taken === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
